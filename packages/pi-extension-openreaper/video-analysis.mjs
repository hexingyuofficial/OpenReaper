import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { describeVideo } from "./model-protocol.mjs";

function modelCredential(value, env = process.env) {
  if (typeof value !== "string" || !value || value.startsWith("!")) return null;
  const variable = value.match(/^\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?$/)?.[1];
  return variable ? env[variable] || null : env[value] || value;
}

async function loadModel(agentDir = process.env.PI_CODING_AGENT_DIR) {
  if (!agentDir) return null;
  try {
    const [models, settings] = await Promise.all(["models.json", "settings.json"].map(name =>
      readFile(path.join(agentDir, name), "utf8").then(JSON.parse)));
    const providerId = settings.defaultProvider;
    const modelId = settings.defaultModel;
    const provider = models.providers?.[providerId];
    const model = provider?.models?.find(entry => entry.id === modelId);
    if (!provider || !model) return null;
    return { api: model.api || provider.api, baseUrl: model.baseUrl || provider.baseUrl,
      apiKey: modelCredential(model.apiKey || provider.apiKey), model: model.id,
      headers: { ...provider.headers, ...model.headers }, input: model.input || [] };
  } catch { return null; }
}

export async function analyzeCapturedVideo({ filePath, question, agentDir, signal, fetchImpl, forceNative = false } = {}) {
  const model = await loadModel(agentDir);
  if (!model) return { ok: false, error: { code: "VIDEO_MODEL_NOT_CONFIGURED", message: "未配置可用的视频模型。" } };
  // A model's name is not proof that its configured provider accepts video.
  // Auto mode trusts explicit capability metadata; users can still force a
  // one-off API check with analysis=native or OPENREAPER_VIDEO_NATIVE=1.
  if (!forceNative && !model.input.includes("video") && process.env.OPENREAPER_VIDEO_NATIVE !== "1") {
    return { ok: false, error: { code: "VIDEO_NATIVE_UNAVAILABLE", message: "当前模型声明只支持图片，已使用帧序列兜底。" } };
  }
  const info = await stat(filePath).catch(() => null);
  if (!info?.isFile()) return { ok: false, error: { code: "VIDEO_FILE_UNREADABLE", message: "视频文件不可读。" } };
  if (info.size > 32 * 1024 * 1024) return { ok: false, error: { code: "VIDEO_TOO_LARGE", message: "视频超过 32 MiB 原生请求限制，已保留帧序列兜底。" } };
  const video = (await readFile(filePath)).toString("base64");
  const mime = /\.webm$/iu.test(filePath) ? "video/webm" : "video/mp4";
  const result = await describeVideo({ ...model, video, videoMimeType: mime, question, signal,
    timeoutMs: 20_000 }, fetchImpl);
  return result.ok ? { ...result, transport: "native_video" } : result;
}
