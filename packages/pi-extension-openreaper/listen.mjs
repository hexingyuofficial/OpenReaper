import { readFile } from "node:fs/promises";
import path from "node:path";
import { modelCredential, describeAudio } from "./model-protocol.mjs";

// Pi currently accepts text/image tool results. Keep the WAV out of its JSONL
// history and send it directly to the configured audio-capable service.
export async function analyzeCapturedAudio(capture, { agentDir = process.env.PI_CODING_AGENT_DIR,
  question, signal, fetchImpl } = {}) {
  if (!capture?.ok) return capture;
  const { audio_content: audio, ...result } = capture.result || {};
  const publicResult = { ...capture, result };
  const fail = (code, message) => ({ ...publicResult, ok: false,
    error: { code, message, capture_succeeded: true, heard_audio: false } });
  if (audio?.format !== "wav" || typeof audio.data !== "string" || !audio.data) {
    return fail("AUDIO_CAPTURE_INVALID", "没有取得可听的音频，仅可参考本地测量结果。");
  }
  let models, settings;
  try {
    [models, settings] = await Promise.all(["models.json", "settings.json"]
      .map(name => readFile(path.join(agentDir, name), "utf8").then(JSON.parse)));
  } catch {
    return fail("AUDIO_MODEL_NOT_CONFIGURED", "请在设置中选择听音模型。目前仅完成本地测量，尚未听音。");
  }
  const choice = settings.openreaperAudio;
  const provider = choice && models.providers?.[choice.provider];
  const model = provider?.models?.find(m => m.id === choice.model);
  if (!model) return fail("AUDIO_MODEL_NOT_CONFIGURED", "请在设置中选择听音模型。目前仅完成本地测量，尚未听音。");
  const heard = await describeAudio({ api: model.api || provider.api, baseUrl: model.baseUrl || provider.baseUrl,
    apiKey: modelCredential(provider.apiKey), model: model.id, headers: { ...provider.headers, ...model.headers },
    audio: audio.data, question, signal }, fetchImpl);
  if (!heard.ok) return { ...publicResult, ok: false, error: { ...heard.error,
    message: `${heard.error.message}本地测量仍可用，请勿声称已听到音频，也无需重连 REAPER。`,
    capture_succeeded: true, heard_audio: false } };
  return { ...publicResult, result: { ...result,
    listening: { heard_audio: heard.model_reported_audio_received, provider: choice.provider, model: model.id,
      receipt_basis: "model_report",
      text: heard.text, elapsed_ms: heard.elapsed_ms } } };
}
