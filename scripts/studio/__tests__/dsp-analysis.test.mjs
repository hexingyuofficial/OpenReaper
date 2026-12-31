import { describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { analyzeAudioFile, analyzePcm, parseWav } from "../../../packages/pi-extension-openreaper/dsp-analysis.mjs";
import { requestVideo, describeVideo } from "../../../packages/pi-extension-openreaper/model-protocol.mjs";
import { analyzeCapturedVideo } from "../../../packages/pi-extension-openreaper/video-analysis.mjs";
import { findFfmpeg } from "../../../packages/pi-extension-openreaper/media-frames.mjs";
import { createOpenReaperExtension } from "../../../packages/pi-extension-openreaper/openreaper-extension.mjs";
import { executeDspAnalysis } from "../../../packages/pi-extension-openreaper/tools.mjs";
import { resetMcpKernelCache, setBridgeClientForTests } from "../../../packages/pi-extension-openreaper/kernel.mjs";

function wav16(samples, sampleRate = 48000, channels = 1) {
  const frames = samples.length / channels;
  const out = Buffer.alloc(44 + samples.length * 2);
  out.write("RIFF"); out.writeUInt32LE(out.length - 8, 4); out.write("WAVEfmt ", 8);
  out.writeUInt32LE(16, 16); out.writeUInt16LE(1, 20); out.writeUInt16LE(channels, 22);
  out.writeUInt32LE(sampleRate, 24); out.writeUInt32LE(sampleRate * channels * 2, 28);
  out.writeUInt16LE(channels * 2, 32); out.writeUInt16LE(16, 34); out.write("data", 36);
  out.writeUInt32LE(samples.length * 2, 40);
  samples.forEach((sample, index) => out.writeInt16LE(Math.round(sample * 32767), 44 + index * 2));
  return out;
}

describe("OpenReaper DSP analysis", () => {
  it.runIf(findFfmpeg())("discovers and scans beyond 120s via the registered tool, including a trimmed Take", async () => {
    const tools = [];
    await createOpenReaperExtension({ registerTool: tool => tools.push(tool) });
    const dsp = tools.find(t => t.description?.includes("full_song=true"));
    expect(dsp.name).toBe("openreaper_analyze_dsp");
    const dir = await mkdtemp(path.join(os.tmpdir(), "song-"));
    try {
      const filename = path.join(dir, "tail.wav");
      const samples = new Float32Array(123.125 * 8000 * 2);
      for (let i = 121 * 8000; i < samples.length / 2; i++) {
        samples[i*2] = 0.5 * Math.sin(i * Math.PI / 4);
        samples[i*2+1] = -samples[i*2];
      }
      await writeFile(filename, wav16(samples, 8000, 2));
      const params = { source: "file", file_path: filename, full_song: true, bpm: 120, audio_plot: true };
      const reply = await dsp.execute("song", params);
      const { result } = JSON.parse(reply.content[0].text);
      expect(result, reply.content[0].text).toMatchObject({ duration_seconds: 123.125,
        metrics: { stereo_correlation: -1 }, audio_plot: { end_seconds: 123.125, beat_axis: { bpm: 120 } } });
      expect(result.metrics.peak_seconds).toBeGreaterThan(120);
      expect(result.metrics.peak_dbfs).toBeCloseTo(-6, 0);
      expect(result.metrics.integrated_lufs).toBeGreaterThan(-20);
      expect(result.metrics.lra_lu).toBeGreaterThanOrEqual(0);
      expect(result.metrics.dominant_frequency_hz).toBeCloseTo(984.38, 1);
      expect(result.segments.length).toBeLessThanOrEqual(24);
      expect(result.segments.at(-1).end_seconds).toBe(123.125);
      expect(reply.content[1]?.mimeType).toBe("image/jpeg");
      const asset = await dsp.execute("asset", { source: "media_explorer", file_ref: "file:path:" + filename, full_song: true });
      expect(JSON.parse(asset.content[0].text).result.metrics).toEqual(result.metrics);
      setBridgeClientForTests({ kernel: { mode: "practical", async callTemplate() {
        return { ok: true, result: { summary: { filename, playrate: 2, item_position_seconds: 11,
          item_length_seconds: 1, start_offset_seconds: 120, loop_source: false } } };
      } } });
      const take = await dsp.execute("take", { source: "take", take_ref: "take:guid:{A}", full_song: true });
      const trimmed = JSON.parse(take.content[0].text).result;
      expect(trimmed).toMatchObject({ start_seconds: 11, end_seconds: 12, time_base: "timeline" });
      expect(trimmed.metrics.peak_seconds).toBeCloseTo(11.5, 1);
      for (const invalid of [{ source: "recent_master" }, { start_seconds: 1 }, { listen: true }]) {
        expect((await dsp.execute("invalid", { ...params, ...invalid })).details.isError).toBe(true);
      }
    } finally {
      setBridgeClientForTests(null);
      resetMcpKernelCache();
      await rm(dir, { recursive: true, force: true });
    }
  }, 20000);

  it("keeps an opt-in per-channel detail path for multichannel WAV sources", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "openreaper-channel-"));
    try {
      const samples = new Float32Array(48000 * 4);
      for (let frame = 0; frame < 48000; frame++) {
        samples[frame*4] = .5 * Math.sin(2 * Math.PI * 1000 * frame / 48000);
        samples[frame*4+1] = .25 * Math.sin(2 * Math.PI * 2000 * frame / 48000);
        samples[frame*4+2] = .125 * Math.sin(2 * Math.PI * 500 * frame / 48000);
      }
      const file = path.join(dir, "surround.wav");
      await writeFile(file, wav16(samples, 48000, 4));
      const response = await executeDspAnalysis("channels", {
        source: "file", file_path: file, channel_detail: true,
      });
      const { result } = JSON.parse(response.content[0].text);
      expect(result.channels).toBe(4);
      expect(result.channel_detail).toHaveLength(4);
      expect(result.channel_detail.map(channel => channel.label)).toEqual(["CH1", "CH2", "CH3", "CH4"]);
      expect(result.channel_detail[0].rms_dbfs).toBeCloseTo(-9.03, 1);
      expect(result.channel_detail[1].peak_dbfs).toBeCloseTo(-12.04, 1);
      expect(result.channel_detail[2].dominant_frequency_hz).toBeCloseTo(515.63, 1);
      expect(result.channel_detail[3].dominant_frequency_hz).toBeNull();
      expect(result.metrics.rms_dbfs).toBeCloseTo(-13.87, 1);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it("measures a sine, stereo relation, and bounded loudness segments", () => {
    const samples = new Float32Array(48000 * 2);
    for (let frame = 0; frame < 48000; frame += 1) {
      const value = 0.5 * Math.sin(2 * Math.PI * 1000 * frame / 48000);
      samples[frame * 2] = value;
      samples[frame * 2 + 1] = value;
    }
    const result = analyzePcm(samples, { sampleRate: 48000, channels: 2, source: "fixture" });
    expect(result.metrics.rms_dbfs).toBeCloseTo(-9.03, 1);
    expect(result.metrics.peak_dbfs).toBeCloseTo(-6.02, 1);
    expect(result.metrics.dominant_frequency_hz).toBeCloseTo(984.38, 1);
    expect(result.metrics.stereo_correlation).toBe(1);
    expect(result.segments).toHaveLength(1);
  });

  it("preserves level and spectrum for phase-inverted stereo", () => {
    const samples = new Float32Array(48000 * 2);
    for (let frame = 0; frame < 48000; frame += 1) {
      const value = 0.5 * Math.sin(2 * Math.PI * 1000 * frame / 48000);
      samples[frame * 2] = value;
      samples[frame * 2 + 1] = -value;
    }
    const result = analyzePcm(samples, { sampleRate: 48000, channels: 2, source: "phase-inverted-fixture" });
    expect(result.metrics.rms_dbfs).toBeCloseTo(-9.03, 1);
    expect(result.metrics.left_rms_dbfs).toBeCloseTo(-9.03, 1);
    expect(result.metrics.right_rms_dbfs).toBeCloseTo(-9.03, 1);
    expect(result.metrics.peak_dbfs).toBeCloseTo(-6.02, 1);
    expect(result.metrics.dominant_frequency_hz).toBeCloseTo(984.38, 1);
    expect(result.metrics.stereo_correlation).toBe(-1);
    expect(result.segments[0].rms_dbfs).toBeCloseTo(-9.03, 1);
  });

  it("parses PCM WAV and limits file analysis to the requested duration", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "openreaper-dsp-"));
    try {
      const samples = new Float32Array(48000);
      samples.fill(0.25);
      const file = path.join(dir, "clip.wav");
      await writeFile(file, wav16(samples));
      const parsed = parseWav(await readFile(file), "clip", 0.5);
      expect(parsed.samples).toHaveLength(24000);
      const result = await analyzeAudioFile(file, { maxSeconds: 0.5 });
      expect(result.duration_seconds).toBe(0.5);
      expect(result.metrics.rms_dbfs).toBeCloseTo(-12.04, 1);
      const changing = new Float32Array(48000);
      changing.fill(0.25, 0, 24000);
      changing.fill(0.5, 24000);
      const windowFile = path.join(dir, "window.wav");
      await writeFile(windowFile, wav16(changing));
      const windowed = await analyzeAudioFile(windowFile, { startSeconds: 0.5, maxSeconds: 0.25 });
      expect(windowed.duration_seconds).toBe(0.25);
      expect(windowed.metrics.rms_dbfs).toBeCloseTo(-6.02, 1);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it("analyzes a captured recent-master WAV and removes the embedded audio payload", async () => {
    const samples = new Float32Array(48000 * 2);
    for (let frame = 0; frame < 48000; frame += 1) {
      const value = 0.5 * Math.sin(2 * Math.PI * 1000 * frame / 48000);
      samples[frame * 2] = value;
      samples[frame * 2 + 1] = -value;
    }
    const calls = [];
    const wav = wav16(samples, 48000, 2);
    setBridgeClientForTests({ kernel: { mode: "practical", async callTemplate(request) {
      calls.push(request);
      return { ok: true, result: { summary: { duration_seconds: 1 }, audio_content: {
        format: "wav", data: wav.toString("base64"),
      } } };
    } } });
    try {
      const response = await executeDspAnalysis("dsp", { source: "recent_master", seconds: 1 });
      const payload = JSON.parse(response.content[0].text);
      expect(payload.ok).toBe(true);
      expect(payload.result.audio_content).toBeUndefined();
      expect(payload.result.dsp.metrics.rms_dbfs).toBeCloseTo(-9.03, 1);
      expect(payload.result.dsp.metrics.dominant_frequency_hz).toBeCloseTo(984.38, 1);
      expect(payload.result.dsp.metrics.stereo_correlation).toBe(-1);
      expect(calls[0]).toMatchObject({ id: "template.analysis.listen_recent_audio",
        params: { seconds: 1, offset_seconds: 0 } });
    } finally {
      setBridgeClientForTests(null);
      resetMcpKernelCache();
    }
  });

  it.runIf(findFfmpeg())("plots a trimmed, sped-up Take in project time and cache audio in relative time", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "openreaper-plot-"));
    try {
      const filename = path.join(dir, "take.wav");
      const samples = new Float32Array(48000);
      samples.fill(0.5, 24000, 33600);
      const wav = wav16(samples);
      await writeFile(filename, wav);
      setBridgeClientForTests({ kernel: { mode: "practical", async callTemplate(request) {
        if (request.id === "template.media.read_take_source") return { ok: true, result: { summary: {
          filename, item_position_seconds: 10, item_length_seconds: 2, start_offset_seconds: 0.25,
          playrate: 2, loop_source: true, length_seconds: 1,
        } } };
        return { ok: true, result: { audio_content: { format: "wav", data: wav.toString("base64") } } };
      } } });
      const params = { source: "take", take_ref: "take:guid:{A}", audio_plot: true, start_seconds: 10.125 };
      const take = await executeDspAnalysis("dsp", { ...params, end_seconds: 10.225 });
      const { result } = JSON.parse(take.content[0].text);
      expect(result.audio_plot).toMatchObject({ time_base: "timeline", start_seconds: 10.125, source_playrate: 2 });
      expect(result.audio_plot.end_seconds).toBeCloseTo(10.225, 4);
      expect(result.metrics.rms_dbfs).toBeCloseTo(-6.02, 1);
      expect(take.content[1]?.mimeType).toBe("image/jpeg");
      const loop = await executeDspAnalysis("dsp", { ...params, end_seconds: 10.5 });
      expect(JSON.parse(loop.content[0].text).error.message).toContain("循环边界");
      const cache = await executeDspAnalysis("dsp", { source: "recent_master", seconds: 1, offset_seconds: 2, audio_plot: true });
      expect(JSON.parse(cache.content[0].text).result.audio_plot).toMatchObject({
        time_base: "cache", start_seconds: -3, end_seconds: -2,
      });
      expect(cache.content[1]?.mimeType).toBe("image/jpeg");
      expect(cache.content[0].text).not.toContain("audio_content");
    } finally {
      setBridgeClientForTests(null);
      resetMcpKernelCache();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("routes selected or exact Item analysis through the read-only Core Macro", async () => {
    const calls = [];
    setBridgeClientForTests({ kernel: { mode: "practical", async callTemplate(request) {
      calls.push(request);
      return { ok: true, result: { summary: { profile: request.params.profile } } };
    } } });
    try {
      const response = await executeDspAnalysis("dsp", { source: "track", item_refs: ["item:guid:{A}"],
        start_seconds: 1, end_seconds: 3 });
      expect(JSON.parse(response.content[0].text).ok).toBe(true);
      expect(calls[0]).toMatchObject({
        id: "macro.items.analyze", name: "macro.items.analyze",
        params: { profile: "full", target: "selected", target_refs: ["item:guid:{A}"],
          range: { start_seconds: 1, end_seconds: 3 }, channel_policy: "combined" },
      });
    } finally {
      setBridgeClientForTests(null);
      resetMcpKernelCache();
    }
  });
});

describe("native video request adapter", () => {
  const base = { api: "openai-completions", baseUrl: "https://gateway.invalid/v1", apiKey: "secret",
    model: "openai/gpt-6.3-astra", video: "AQID", question: "describe" };

  it("sends a video_url using the OpenAI compatible Chat Completions shape", async () => {
    const fetch = vi.fn(async () => Response.json({ choices: [{ message: { content:
      '{"video_received":true,"description":"A person enters the room."}' } }] }));
    const result = await describeVideo(base, fetch);
    expect(result).toMatchObject({ ok: true, model_reported_video_received: true, text: "A person enters the room." });
    const [url, options] = fetch.mock.calls[0];
    expect(url).toBe("https://gateway.invalid/v1/chat/completions");
    expect(JSON.parse(options.body).messages[0].content[1]).toEqual({
      type: "video_url", video_url: { url: "data:video/mp4;base64,AQID" },
    });
  });

  it("supports Responses input_video and reports unsupported protocol errors", async () => {
    const fetch = vi.fn(async () => Response.json({ output_text: "{\"video_received\":false,\"description\":\"No video.\"}" }));
    const result = await describeVideo({ ...base, api: "openai-responses" }, fetch);
    expect(result.error.code).toBe("VIDEO_NOT_RECEIVED");
    expect(JSON.parse(fetch.mock.calls[0][1].body).input[0].content[1]).toEqual({
      type: "input_video", video_url: "data:video/mp4;base64,AQID",
    });
    expect(await requestVideo({ ...base, api: "google-generative-ai" })).toMatchObject({
      ok: false, error: { code: "VIDEO_MODEL_NOT_CONFIGURED" },
    });
  });

  it("preserves a bounded provider error hint for native-video diagnostics", async () => {
    const fetch = vi.fn(async () => Response.json({ error: {
      message: "Invalid value: input_video is unsupported by this endpoint.",
    } }, { status: 400 }));
    const result = await requestVideo({ ...base, api: "openai-responses" }, fetch);
    expect(result).toMatchObject({ ok: false, error: {
      code: "VIDEO_MODEL_HTTP_ERROR", http_status: 400,
      message: "视频模型服务返回 HTTP 400：Invalid value: input_video is unsupported by this endpoint.",
    } });
  });
});

describe("native video capability selection", () => {
  it("does not infer video API support from the Astra model name alone", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "openreaper-video-capability-"));
    const previous = process.env.OPENREAPER_VIDEO_NATIVE;
    delete process.env.OPENREAPER_VIDEO_NATIVE;
    try {
      await writeFile(path.join(dir, "models.json"), JSON.stringify({ providers: { test: {
        api: "openai-responses", baseUrl: "https://gateway.invalid/v1", apiKey: "test-key",
        models: [{ id: "gpt-6.3-astra", input: ["text", "image"] }],
      } } }));
      await writeFile(path.join(dir, "settings.json"), JSON.stringify({ defaultProvider: "test", defaultModel: "gpt-6.3-astra" }));
      const fetch = vi.fn();
      const result = await analyzeCapturedVideo({ filePath: "/tmp/missing-video.mp4", agentDir: dir, fetchImpl: fetch });
      expect(result.error.code).toBe("VIDEO_NATIVE_UNAVAILABLE");
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      if (previous === undefined) delete process.env.OPENREAPER_VIDEO_NATIVE;
      else process.env.OPENREAPER_VIDEO_NATIVE = previous;
      await rm(dir, { recursive: true, force: true });
    }
  });
});
