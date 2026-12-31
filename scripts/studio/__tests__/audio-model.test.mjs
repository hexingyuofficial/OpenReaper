import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { modelBaseUrl, requestModel, describeAudio, audioProbe } from "../../../packages/pi-extension-openreaper/model-protocol.mjs";
import { analyzeCapturedAudio } from "../../../packages/pi-extension-openreaper/listen.mjs";
import { preferences } from "../lib/agent-seam/preferences.mjs";

let dir;
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "studio-audio-")); });
afterEach(async () => { vi.unstubAllGlobals(); await rm(dir, { recursive: true, force: true }); });
const provider = { api: "google-generative-ai", baseUrl: "https://gateway.invalid/v1beta",
  apiKey: "test-private-key", models: [{ id: "test-model" }] };
const audio = audioProbe();
const capture = { ok: true, result: { audio_content: { format: "wav", data: audio },
  summary: { duration_seconds: 1.6, measurements: { peak_dbfs: -12 } } } };
const answer = () => Response.json({ candidates: [{ content: { parts: [
  { thought: true, text: "private reasoning" }, { text: "持续的单音。" },
] } }] });
const audioAnswer = () => Response.json({ candidates: [{ content: { parts: [{ text:
  JSON.stringify({ audio_received: true, description: "持续的单音。" }) }] } }] });

describe("protocol-based model configuration", () => {
  it("accepts gateway roots, versioned proxy paths and pasted completion URLs", () => {
    expect(modelBaseUrl("https://gateway.invalid", "google-generative-ai")).toBe("https://gateway.invalid/v1beta");
    expect(modelBaseUrl("https://gateway.invalid/v1/beta/", "google-generative-ai")).toBe("https://gateway.invalid/v1beta");
    expect(modelBaseUrl("https://gateway.invalid/v1/chat/completions", "openai-completions")).toBe("https://gateway.invalid/v1");
    expect(modelBaseUrl("https://gateway.invalid/proxy/google/v1beta", "google-generative-ai"))
      .toBe("https://gateway.invalid/proxy/google/v1beta");
    expect(modelBaseUrl("https://secret@gateway.invalid")).toBeNull();
    expect(modelBaseUrl("https://gateway.invalid/?key=secret")).toBeNull();
  });

  it("persists an independent audio model and tests actual generation without saving credentials twice", async () => {
    const run = args => preferences(dir, args, join(dir, "private"));
    const add = { action: "provider", create: true, provider: "native", ...provider };
    const fetch = vi.fn(audioAnswer); vi.stubGlobal("fetch", fetch);
    expect((await run(add)).audio).toBe(false);
    const choice = { provider: "native", model: "test-model" };
    expect((await run({ action: "save", provider: "native", model: "test-model", level: "off", audio: choice })).audio)
      .toEqual(choice);
    expect((await run({ action: "test_audio", audio: choice })).tested).toBe(true);
    expect(JSON.parse(fetch.mock.calls[0][1].body).contents[0].parts[1].inlineData.mimeType).toBe("audio/wav");
    expect((await run({ ...add, action: "test", create: false })).tested).toBe(true);
    expect(JSON.stringify(JSON.parse(await readFile(join(dir, "settings.json"), "utf8"))))
      .not.toContain(provider.apiKey);
    expect((await run({ action: "save", provider: "native", model: "test-model", level: "off", audio: false })).audio)
      .toBe(false);
  });
});

describe("native audio requests", () => {
  it("sends WAV to Gemini as inlineData and omits thought parts", async () => {
    const fetch = vi.fn(answer);
    const result = await requestModel({ ...provider, model: "test-model", audio, question: "听到什么？" }, fetch);
    expect(result).toMatchObject({ ok: true, text: "持续的单音。" });
    const [url, options] = fetch.mock.calls[0];
    expect(url).toBe("https://gateway.invalid/v1beta/models/test-model:generateContent");
    expect(url).not.toContain(provider.apiKey);
    expect(options.headers["x-goog-api-key"]).toBe(provider.apiKey);
    expect(options.redirect).toBe("error");
    expect(JSON.parse(options.body).contents[0].parts).toEqual([
      { text: "听到什么？" }, { inlineData: { mimeType: "audio/wav", data: audio } },
    ]);
    const wav = Buffer.from(audio, "base64");
    expect(wav.toString("ascii", 0, 4)).toBe("RIFF");
    expect(wav.readUInt32LE(40)).toBe(wav.length - 44);
  });

  it("uses the distinct official audio formats for Chat Completions and Responses", async () => {
    const fetch = vi.fn(async () => Response.json({ choices: [{ message: { content: "单音。" } }] }));
    expect((await requestModel({ ...provider, api: "openai-completions", baseUrl: "https://gateway.invalid",
      model: "any-audio-model", audio }, fetch)).ok).toBe(true);
    const [url, options] = fetch.mock.calls[0];
    expect(url).toBe("https://gateway.invalid/v1/chat/completions");
    expect(JSON.parse(options.body).messages[0].content[1]).toEqual({ type: "input_audio", input_audio: { data: audio, format: "wav" } });
    fetch.mockImplementation(async () => Response.json({ output: [{ type: "message", content: [{ type: "output_text", text: "OK" }] }] }));
    expect((await requestModel({ ...provider, api: "openai-responses", baseUrl: "https://gateway.invalid",
      model: "any-audio-model", audio, question: "实际听到什么？" }, fetch)).ok).toBe(true);
    const [responsesUrl, responsesOptions] = fetch.mock.calls[1];
    expect(responsesUrl).toBe("https://gateway.invalid/v1/responses");
    expect(JSON.parse(responsesOptions.body)).toMatchObject({ store: false, input: [{ role: "user", content: [
      { type: "input_audio", audio_url: `data:audio/wav;base64,${audio}` },
      { type: "input_text", text: "实际听到什么？" },
    ] }] });
    expect(await requestModel({ ...provider, api: "openai-responses", model: "any-model", question: "test" }, fetch))
      .toMatchObject({ ok: true, text: "OK" });
  });

  it("does not retry failures, echo upstream secrets or treat an empty answer as listening", async () => {
    const fetch = vi.fn(async () => new Response(provider.apiKey + audio, { status: 502 }));
    const result = await requestModel({ ...provider, model: "test-model", audio }, fetch);
    expect(result).toMatchObject({ ok: false, error: { http_status: 502 } });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(result)).not.toContain(provider.apiKey);
    expect(JSON.stringify(result)).not.toContain(audio);
    fetch.mockImplementation(async () => Response.json({ candidates: [{ content: { parts: [{ thought: true, text: "hmm" }] } }] }));
    expect((await requestModel({ ...provider, model: "test-model", audio }, fetch)).error.code).toBe("MODEL_EMPTY_RESPONSE");
  });

  it("passes cancellation through and keeps network failures distinct from Bridge failures", async () => {
    const controller = new AbortController(); controller.abort();
    const fetch = vi.fn(async (_url, opts) => { opts.signal.throwIfAborted(); });
    expect((await requestModel({ ...provider, model: "test-model", audio, signal: controller.signal }, fetch)).error.code)
      .toBe("MODEL_CANCELLED");
  });

  it("distinguishes a model denial or unconfirmed prose from receipt of audio", async () => {
    const denied = await describeAudio({ ...provider, model: "test-model", audio }, async () => Response.json({
      candidates: [{ content: { parts: [{ text: '{"audio_received":false,"description":"未收到音频。"}' }] } }],
    }));
    expect(denied).toMatchObject({ ok: false, error: { code: "AUDIO_NOT_RECEIVED", message: "未收到音频。" } });
    expect(await describeAudio({ ...provider, model: "test-model", audio }, answer))
      .toMatchObject({ ok: true, model_reported_audio_received: null });
  });
});

describe("Studio recent-audio adapter", () => {
  async function configure() {
    await writeFile(join(dir, "models.json"), JSON.stringify({ providers: { native: provider } }));
    await writeFile(join(dir, "settings.json"), JSON.stringify({ openreaperAudio: { provider: "native", model: "test-model" } }));
  }

  it("keeps the WAV out of Agent history on success and creates no audio or log file", async () => {
    await configure();
    const before = await readdir(dir);
    const result = await analyzeCapturedAudio(capture, { agentDir: dir, fetchImpl: audioAnswer });
    expect(result).toMatchObject({ ok: true, result: { listening: { heard_audio: true, text: "持续的单音。" } } });
    expect(result.result.summary).toEqual(capture.result.summary);
    expect(JSON.stringify(result)).not.toContain(audio);
    expect(capture.result.audio_content.data).toBe(audio);
    expect(await readdir(dir)).toEqual(before);
  });

  it("retains measurements on unavailable audio service without claiming it heard", async () => {
    await configure();
    const result = await analyzeCapturedAudio(capture, { agentDir: dir,
      fetchImpl: async () => new Response("bad gateway", { status: 502 }) });
    expect(result).toMatchObject({ ok: false, error: { http_status: 502, capture_succeeded: true, heard_audio: false } });
    expect(result.result.summary.measurements.peak_dbfs).toBe(-12);
    expect(JSON.stringify(result)).not.toContain(audio);
    const missing = await analyzeCapturedAudio(capture, { agentDir: join(dir, "missing") });
    expect(missing.error.code).toBe("AUDIO_MODEL_NOT_CONFIGURED");
    expect(JSON.stringify(missing)).not.toContain(audio);
  });
});
