import { readFile, mkdir, chmod } from "node:fs/promises";
import path from "node:path";
import { publishResponse } from "./read-payload.mjs";

const levels = ["off", "minimal", "low", "medium", "high"];
const protocols = ["openai-completions", "openai-responses", "google-generative-ai"];
const validModel = id => typeof id === "string" && /^[\w./:@+-]{1,180}$/.test(id);
const fail = text => ({ ok: false, text });

async function read(file, fallback) {
  try { return JSON.parse(await readFile(file, "utf8")); }
  catch (e) {
    if (e.code === "ENOENT") return fallback;
    throw e;
  }
}

function endpoint(value) {
  let url;
  try { url = new URL(value); } catch { return null; }
  if (url.username || url.password || url.search || url.hash) return null;
  if (url.protocol !== "https:" && !(url.protocol === "http:" &&
    ["localhost","127.0.0.1","[::1]"].includes(url.hostname))) return null;
  return url.href.replace(/\/+$/, "");
}

async function discover(base, key, api) {
  try {
    const res = await fetch(base + "/models", {
      redirect: "error", signal: AbortSignal.timeout(9000),
      headers: api === "google-generative-ai"
        ? { "x-goog-api-key": key }
        : { Authorization: "Bearer " + key },
    });
    if (!res.ok) return fail("获取失败，请检查地址和密钥。");
    const payload = await res.json();
    const rows = api === "google-generative-ai"
      ? (Array.isArray(payload.models) ? payload.models : []).map(m => ({
          id: typeof m.name === "string" ? m.name.replace(/^models\//, "") : "",
        }))
      : (Array.isArray(payload.data) ? payload.data : []);
    const ids = rows.map(m => m.id).filter(validModel);
    return ids.length ? { ok: true, catalog: [...new Set(ids)].sort() } : fail("没有可用模型。");
  } catch { return fail("无法读取模型目录，也可以手动添加模型。"); }
}

// Only return public fields. Never resolve Pi's shell or environment key syntax here.
export async function preferences(dir, request, privateDir) {
  await mkdir(privateDir, { recursive: true, mode: 0o700 });
  await chmod(privateDir, 0o700);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const modelsPath = path.join(dir, "models.json");
  const prefsPath = path.join(dir, "settings.json");
  const config = await read(modelsPath, {});
  const prefs = await read(prefsPath, {});
  const providers = config.providers ??= {};
  const { action, provider, model, level } = request;
  const existing = Object.hasOwn(providers, provider) ? providers[provider] : null;
  let restart = false;
  if (action === "provider" || action === "catalog") {
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(provider || "") || provider in Object.prototype) {
      return fail("名称仅支持英文、数字、下划线和短横线。");
    }
    if (request.create ? existing : !existing) return fail("提供商名称已占用或配置已变化。");
    const base = endpoint(request.baseUrl);
    if (!base) return fail("请填写 HTTPS 或本机 API 地址，不含查询参数。");
    if (!protocols.includes(request.api)) return fail("暂不支持此协议。");
    const typed = request.apiKey?.trim();
    if (typed && (/\s/.test(typed) || typed.length > 4096 || typed.startsWith("!"))) return fail("密钥格式无效。");
    if (existing && base !== endpoint(existing.baseUrl)) {
      // Do not migrate headers, key references or other credentials to a new origin.
      return fail("请用新名称添加提供商并重新输入密钥，以免向其他地址发送旧凭据。");
    }
    const apiKey = typed || existing?.apiKey;
    if (!apiKey) return fail("请填写 API 密钥。");
    if (action === "catalog") {
      if (typeof apiKey !== "string" || apiKey.startsWith("!") || Object.hasOwn(process.env, apiKey)) {
        return fail("请单独输入用于查询的密钥。");
      }
      return discover(base, apiKey, request.api);
    }
    const list = request.models;
    if (!Array.isArray(list) || !list.length || !list.every(m => validModel(m.id)) ||
        new Set(list.map(m => m.id)).size !== list.length) return fail("请填写有效且不重复的模型 ID。");
    if (prefs.defaultProvider === provider && !list.some(m => m.id === prefs.defaultModel)) {
      return fail("请先在通用设置中切换当前模型。");
    }
    const models = list.map(m => {
      const prev = existing?.models?.find(old => old.id === m.id);
      return { ...prev, id: m.id, name: m.name?.trim() || m.id, reasoning: m.reasoning === true };
    });
    providers[provider] = { ...existing, apiKey, baseUrl: base, api: request.api, models };
    await publishResponse(modelsPath, config);
    restart = true;
    if (!prefs.defaultProvider) {
      Object.assign(prefs, {defaultProvider: provider, defaultModel: models[0].id, defaultThinkingLevel: "off"});
      await publishResponse(prefsPath, prefs);
    }
  } else if (action === "save") {
    const choice = existing?.models?.find(m => m.id === model);
    if (!choice || !levels.includes(level) || (!choice.reasoning && level !== "off")) {
      return fail("请核对模型和思考强度。");
    }
    Object.assign(prefs, {defaultProvider: provider, defaultModel: model, defaultThinkingLevel: level});
    await publishResponse(prefsPath, prefs);
  } else if (action !== "load") return fail("设置操作无效。");

  const entries = Object.entries(providers).map(([id, p]) => ({
    id, api: p.api ?? protocols[0], baseUrl: endpoint(p.baseUrl) ?? "",
    configured: Boolean(p.apiKey), models: (p.models ?? []).map(m => ({
      id: m.id, name: m.name || m.id, reasoning: m.reasoning === true,
    })),
  }));
  const models = entries.flatMap(p => p.models.map(m => ({...m, provider: p.id})));
  const choice = models.find(m => m.provider === prefs.defaultProvider && m.id === prefs.defaultModel) ?? models[0];
  return { ok: true, providers: entries, models, model: choice?.id, provider: choice?.provider, levels,
    level: choice?.reasoning ? prefs.defaultThinkingLevel ?? "off" : "off", restart };
}
