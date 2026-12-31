import { afterEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { beatAxis, parseWav } from "../../../packages/pi-extension-openreaper/dsp-analysis.mjs";
import { findFfmpeg } from "../../../packages/pi-extension-openreaper/media-frames.mjs";
import { executeDspAnalysis } from "../../../packages/pi-extension-openreaper/tools.mjs";
import { setBridgeClientForTests, resetMcpKernelCache } from "../../../packages/pi-extension-openreaper/kernel.mjs";

import { analyzeComparison } from "../../../packages/pi-extension-openreaper/mix-analysis.mjs";

it("renders each MIDI track once and distinguishes quiet output, silence, failure and no items", async () => {
  const tracks = ["quiet","silent","broken","empty"].map(track_ref => ({ track_ref }));
  const read = async (id, input, refs) => {
    if (id.includes("mixer")) return { tracks };
    if (id.includes("list_items")) return { items: refs.track_ref === "empty" ? [] :
      [1,2].map(i => ({ position_seconds:0, length_seconds:1, active_take_ref:String(i) })) };
    return { source_type:"MIDI" };
  };
  const render = vi.fn(async ref => {
    if (ref === "broken") throw Error("bad WAV");
    return { samples: Float32Array.of(ref === "quiet" ? 0.00001 : 0, 0) };
  });
  const { result } = await analyzeComparison({source:"mix", bpm:120, end_seconds:0.1}, read, false, null, render);
  expect(render).toHaveBeenCalledTimes(3);
  expect(result.rows.map(row => row.output_state)).toEqual(["audible","silent","unreadable","not_generated"]);
  expect(result.rows[0].peak_dbfs).toBe(-100);
});

let dir;
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  setBridgeClientForTests(null);
  resetMcpKernelCache();
  if (dir) await rm(dir, { recursive: true, force: true });
});

async function fixture() {
  dir = await mkdtemp(path.join(os.tmpdir(), "studio-comparison-"));
  const file = path.join(dir, "tone.wav");
  execFileSync(findFfmpeg(), ["-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=4", file]);
  return file;
}

it("integrates tempo ramps and never extrapolates a truncated map", async () => {
  const axis = await beatAxis(async () => ({ effective: [{ bpm: 120 }], truncated: true,
    tempo_markers: [{ time_seconds: 0, bpm: 120, linear_tempo: true }, { time_seconds: 2, bpm: 60 }] }), null, true);
  expect(axis.at(1)).toBe(1.75);
  expect(axis.at(2)).toBe(3);
  expect(axis.at(3)).toBeNull();
});

describe.runIf(findFfmpeg())("mix and library comparisons", () => {
  it("paginates nested folder descendants, aligns starts and preserves relative levels", async () => {
    const file = await fixture();
    const tracks = [1, 0, 1, -2, 0].map((folder_depth, i) => ({
      track_ref: "track:guid:" + i, name: "T" + i, folder_depth, volume: i === 3 ? 0.5 : 1,
    }));
    setBridgeClientForTests({ kernel: { mode: "practical", async callTemplate({ id, refs }) {
      let summary;
      if (id === "template.tracks.read_mixer_controls") summary = { tracks };
      if (id === "template.items.list_items_on_track") summary = { items: refs.track_ref === tracks[2].track_ref ? [] : [{
        position_seconds: refs.track_ref === tracks[1].track_ref ? 5 : 5.5, length_seconds: 1, active_take_ref: "take:guid:1",
      }] };
      if (id === "template.media.read_take_source") summary = { filename: file, start_offset_seconds: 0, playrate: 1 };
      if (id === "template.project.read_tempo_map") summary = { effective: [{ bpm: 120 }], tempo_markers: [] };
      return { ok: true, result: { summary } };
    } } });
    const params = { source: "mix", folder_ref: tracks[0].track_ref, start_seconds: 5, end_seconds: 7 };
    const reply = await executeDspAnalysis("test", params);
    const { result } = JSON.parse(reply.content[0].text);
    expect(result.rows.map(r => r.name)).toEqual(["T1", "T2", "T3"]);
    const [a, empty, b] = result.rows;
    expect(empty.status).toBe("empty");
    expect(b.first_above_minus60_seconds).toBeCloseTo(5.5, 3);
    expect(a.peak_dbfs - b.peak_dbfs).toBeCloseTo(6.02, 1);
    expect(a.integrated_lufs - b.integrated_lufs).toBeCloseTo(6, 0);
    expect(result.beat_axis.bpm).toBe(120);
    expect(reply.content[1].mimeType).toBe("image/jpeg");
    const second = await executeDspAnalysis("test", { ...params, page: 2, page_size: 2, audio_plot: false });
    expect(JSON.parse(second.content[0].text).result).toMatchObject({ pagination: { total: 3, next_page: null }, rows: [{ name: "T3" }] });
    expect(second.content).toHaveLength(1);
  });

  it("uses library search without uploading, then sends only the requested preview to the listening model", async () => {
    const file = await fixture();
    const file_ref = "file:path:" + file;
    const fetch = vi.fn(async () => Response.json({ choices: [{ message: {
      content: '{"audio_received":true,"description":"tone"}',
    } }] }));
    vi.stubGlobal("fetch", fetch);
    vi.stubEnv("PI_CODING_AGENT_DIR", dir);
    await writeFile(path.join(dir, "models.json"), JSON.stringify({ providers: { test: {
      api: "openai-completions", apiKey: "fixture", baseUrl: "https://test.invalid/v1", models: [{ id: "audio" }],
    } } }));
    await writeFile(path.join(dir, "settings.json"), JSON.stringify({ openreaperAudio: { provider: "test", model: "audio" } }));
    setBridgeClientForTests({ kernel: { mode: "practical", async callTemplate(request) {
      expect(request).toMatchObject({ id: "macro.media.place_assets", params: { mode: "search_library", query: "tone" } });
      return { ok: true, result: { data: { results: [{ path: file, file_ref }], page: { next_cursor: "next" } } } };
    } } });
    const params = { source: "media_explorer", bpm: 120, audio_plot: false };
    const search = await executeDspAnalysis("test", { ...params, query: "tone" });
    expect(JSON.parse(search.content[0].text).result.pagination.next_cursor).toBe("next");
    expect(fetch).not.toHaveBeenCalled();
    const heard = await executeDspAnalysis("test", { ...params, start_seconds: 0.5, file_ref, listen: true });
    expect(JSON.parse(heard.content[0].text).result.rows[0].audition.listening.heard_audio).toBe(true);
    const data = JSON.parse(fetch.mock.calls[0][1].body).messages[0].content[1].input_audio.data;
    expect(heard.content[0].text).not.toContain(data);
    const wav = parseWav(Buffer.from(data, "base64"));
    expect(wav.samples.length / wav.sampleRate / wav.channels).toBe(3);
  });
});
