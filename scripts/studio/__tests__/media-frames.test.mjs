import { afterEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createVideoContactSheet, extractVideoFrames, findFfmpeg, sampleVideoTimes } from "../../../packages/pi-extension-openreaper/media-frames.mjs";
import { executeCaptureVideoFrames } from "../../../packages/pi-extension-openreaper/tools.mjs";

afterEach(() => vi.unstubAllEnvs());

describe("video frame sampling", () => {
  it("samples frame centers across a requested range and validates density", () => {
    expect(sampleVideoTimes(10, 12, 4)).toEqual([10.25, 10.75, 11.25, 11.75]);
    expect(() => sampleVideoTimes(10, 10, 4)).toThrow(/区间无效/);
    expect(() => sampleVideoTimes(0, 2, 21)).toThrow(/1 到 20/);
  });

  it.runIf(findFfmpeg())("extracts multiple frames and makes one ordered contact sheet", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "openreaper-video-test-"));
    try {
      const file = path.join(dir, "sample.mp4");
      execFileSync(findFfmpeg(), ["-y", "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i",
        "testsrc=size=128x96:rate=8:duration=3", "-pix_fmt", "yuv420p", file]);
      const frames = await extractVideoFrames(file, [0.2, 0.8, 1.4, 2.2]);
      const sheet = await createVideoContactSheet(file, frames);
      expect(frames).toHaveLength(4);
      expect(sheet).toMatchObject({ columns: 2, rows: 2 });
      expect(sheet.data.subarray(0, 2).toString("hex")).toBe("ffd8");
      expect(sheet.data.length).toBeGreaterThan(1000);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 30000);

  it.runIf(findFfmpeg())("returns an aligned audio plot alongside a video sheet without calling native video", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "openreaper-av-"));
    try {
      const file = path.join(dir, "sample.mp4");
      const scope = path.join(dir, "scope.json");
      execFileSync(findFfmpeg(), ["-y", "-loglevel", "error", "-f", "lavfi", "-i",
        "testsrc=size=128x96:rate=24:duration=2", "-f", "lavfi", "-i", "sine=frequency=6000:duration=2",
        "-pix_fmt", "yuv420p", file]);
      await writeFile(scope, JSON.stringify({ vision: true, attachments: [file] }));
      vi.stubEnv("OPENREAPER_STUDIO_SCOPE_FILE", scope);
      const result = await executeCaptureVideoFrames("test", { attachment_path: file,
        start_seconds: 0.5, end_seconds: 1.5, sample_count: 4, audio_layout: "separate" });
      expect(JSON.parse(result.content[0].text)).toMatchObject({ ok: true,
        audio_plot: { time_base: "source", start_seconds: 0.5, end_seconds: 1.5 },
        marker_hint: expect.stringContaining("re-read") });
      expect(result.content.map(part => part.type)).toEqual(["text", "image", "image"]);
      const overview = await executeCaptureVideoFrames("test", { attachment_path: file, audio_plot: true });
      expect(JSON.parse(overview.content[0].text).frames).toHaveLength(10);
      expect(overview.content.map(part => part.type)).toEqual(["text", "image"]);
      const only = await executeCaptureVideoFrames("test", { attachment_path: file, audio_layout: "audio_only" });
      expect(JSON.parse(only.content[0].text)).toMatchObject({ frames: [], layout: "audio_only" });
      expect(only.content[1].mimeType).toBe("image/jpeg");
      const height = part => {
        const jpeg = Buffer.from(part.data, "base64");
        return jpeg.readUInt16BE(jpeg.indexOf(Buffer.from([0xff, 0xc0])) + 5);
      };
      expect(height(overview.content[1])).toBeGreaterThan(height(only.content[1]) + 280);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it.runIf(findFfmpeg())("supports a 100-cell overview, fixed intervals and bounded multi-page reads", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "openreaper-dense-"));
    try {
      const file = path.join(dir, "clip.mp4");
      const scope = path.join(dir, "scope.json");
      execFileSync(findFfmpeg(), ["-loglevel", "error", "-f", "lavfi", "-i",
        "testsrc2=size=128x72:rate=12:duration=80.1", "-f", "lavfi", "-i", "sine=duration=81", file]);
      await writeFile(scope, JSON.stringify({ vision: true, attachments: [file] }));
      vi.stubEnv("OPENREAPER_STUDIO_SCOPE_FILE", scope);
      const read = async params => {
        const response = await executeCaptureVideoFrames("test", { attachment_path: file, ...params });
        return { ...JSON.parse(response.content[0].text), images: response.content.slice(1) };
      };
      const overview = await read({ layout: "dense" });
      expect(overview).toMatchObject({ sampling: "overview", total_pages: 1,
        pages: [{ count: 100, columns: 10, rows: 10 }], next_page: null });
      expect(overview.images).toHaveLength(1);
      const pages = await read({ interval_seconds: 0.25, page_count: 3 });
      expect(pages).toMatchObject({ total_pages: 4, max_request_seconds: 75, next_page: 4 });
      expect(pages.images).toHaveLength(3);
      expect(pages.pages.map(p => [p.start_seconds, p.end_seconds])).toEqual([[0, 25], [25, 50], [50, 75]]);
      const tail = await read({ interval_seconds: 0.25, page: 4, page_count: 3, audio_plot: true });
      expect(tail).toMatchObject({ pages: [{ count: 21, start_seconds: 75, audio_plot: { start_seconds: 75 } }], next_page: null });
      expect(tail.images).toHaveLength(1);
      const half = await read({ interval_seconds: 0.5, page: 2 });
      expect(half).toMatchObject({ max_request_seconds: 150, pages: [{ start_seconds: 50 }] });
      expect((await read({ interval_seconds: 0.5, page_count: 4 })).ok).toBe(false);
      expect((await read({ interval_seconds: 0.5, page: 3 })).ok).toBe(false);
    } finally { await rm(dir, { recursive: true, force: true }); }
  }, 30000);

  it.runIf(findFfmpeg())("lets the agent return a contact sheet plus selected full-size detail frames", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "openreaper-video-tool-test-"));
    try {
      const file = path.join(dir, "sample.mp4");
      const scopeFile = path.join(dir, "scope.json");
      execFileSync(findFfmpeg(), ["-y", "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i",
        "testsrc=size=128x96:rate=8:duration=3", "-pix_fmt", "yuv420p", file]);
      await writeFile(scopeFile, JSON.stringify({ vision: true, attachments: [file] }));
      vi.stubEnv("OPENREAPER_STUDIO_SCOPE_FILE", scopeFile);
      const result = await executeCaptureVideoFrames("test", { attachment_path: file, analysis: "frames",
        start_seconds: 0, end_seconds: 2, sample_count: 4, audio_plot: true, layout: "sheet_with_details", detail_indices: [2] });
      const payload = JSON.parse(result.content[0].text);
      expect(payload).toMatchObject({ ok: true, layout: "sheet_with_details", sheet: { columns: 2, rows: 2 } });
      expect(payload.audio_plot.unavailable).toBeTruthy();
      expect(payload.frames.map(frame => frame.sheet_label)).toEqual([1, 2, 3, 4]);
      expect(payload.frames.map(frame => frame.source_seconds)).toEqual([0.25, 0.75, 1.25, 1.75]);
      expect(result.content.filter(item => item.type === "image")).toHaveLength(2);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 30000);
});
