import { modelFailure } from "./model-failure.mjs";
import { readFile, mkdir, chmod } from "node:fs/promises";
import path from "node:path";
import { publishResponse } from "./read-payload.mjs";
import { minimumThinking, thinkingLevel, AUDIO_PROTOCOLS, MODEL_PROTOCOLS, modelBaseUrl, modelCredential, requestModel, describeAudio, audioProbe } from "../../../../packages/pi-extension-openreaper/model-protocol.mjs";

const levels = ["off", "minimal", "low", "medium", "high"];
const protocols = MODEL_PROTOCOLS;
const validModel = id => typeof id === "string" && /^[\w./:@+-]{1,180}$/.test(id);
const fail = text => ({ ok: false, text });
const savePolicies = ["ask", "save", "skip"];
const languages = ["zh-CN", "en"];
const busyModes = ["queue", "interrupt"];
const validSize = n => Number.isInteger(n) && n >= 12 && n <= 22;

async function read(file, fallback) {
  try { return JSON.parse(await readFile(file, "utf8")); }
  catch (e) {
    if (e.code === "ENOENT") return fallback;
    throw e;
  }
}

// Retry only the failed model turn; never resubmit a Studio prompt or its tools.
export async function configureStudioRetries(agentDir) {
  const file = path.join(agentDir, "settings.json");
  const settings = await read(file, {});
  if (!settings || typeof settings !== "object" || Array.isArray(settings))
    throw new Error("Invalid Studio settings.json");
  const retry = settings.retry;
  if (retry?.enabled === true && retry.maxRetries === 5 && retry.provider?.maxRetries === 0) return;
  settings.retry = { ...retry, enabled: true, maxRetries: 5,
    provider: { ...retry?.provider, maxRetries: 0 } };
  await mkdir(agentDir, { recursive: true });
  await publishResponse(file, settings);
}

const endpoint = modelBaseUrl;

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
  const imagePath = path.join(dir, "forge-image.json");
  let image = await read(imagePath, {});
  const custom = image.provider ? image.custom : image;
  const imageModels = { ...image.models };
  if (image.provider) imageModels[image.provider] = image.model;
  const config = await read(modelsPath, {});
  const prefs = await read(prefsPath, {});
  const providers = config.providers ??= {};
  const { action, provider, model, level } = request;
  const existing = Object.hasOwn(providers, provider) ? providers[provider] : null;
  let restart = false;
  let removed = false;
  if (action === "general") {
    const { permissionMode, language, chatFontSize, busyMode } = request;
    if (!["full", "workspace", "ask"].includes(permissionMode) || !languages.includes(language) ||
        !validSize(chatFontSize) || !busyModes.includes(busyMode)) return fail("请核对通用设置。");
    Object.assign(prefs, { openreaperPermissionMode: permissionMode, openreaperLanguage: language,
      openreaperChatFontSize: chatFontSize, openreaperBusyMode: busyMode });
    await publishResponse(prefsPath, prefs);
  } else if (action === "forge") {
    if (!savePolicies.includes(request.forgeSavePolicy)) return fail("请选择保存方式。");
    prefs.forgeSavePolicy = request.forgeSavePolicy;
    await publishResponse(prefsPath, prefs);
  } else if (action === "audio") {
    if (request.audio !== false && !audioChoice(providers, request.audio)) return fail("请核对听音模型和协议。");
    prefs.openreaperAudio = request.audio || null;
    await publishResponse(prefsPath, prefs);
  } else if (action === "image_catalog") {
    const base = endpoint(request.baseUrl)?.replace(/\/images\/generations$/, "");
    const key = request.apiKey?.trim() || (base && base === custom?.baseUrl && custom.apiKey);
    if (!base || !key || !/^[!-~]{1,4096}$/.test(key)) return fail("请填写生图密钥，更换地址时需要重新输入。");
    return discover(base, key, "openai-completions");
  } else if (action === "image") {
    if (request.clear === true) image = {};
    else if (provider) {
      const baseUrl = existing && endpoint(existing.baseUrl, existing.api);
      if (!baseUrl || !modelCredential(existing.apiKey) || existing.api === "google-generative-ai")
        return fail("请选择已有的 OpenAI 兼容提供商。");
      if (!validModel(model)) return fail("请填写有效的生图模型 ID。");
      imageModels[provider] = model;
      image = { provider, baseUrl, model, models: imageModels,
        custom: custom?.apiKey ? { baseUrl: custom.baseUrl, model: custom.model, apiKey: custom.apiKey } : undefined };
    }
    else {
      const baseUrl = endpoint(request.baseUrl)?.replace(/\/images\/generations$/, "");
      if (!baseUrl || !validModel(model)) return fail("请填写 HTTPS 或本机 API 地址和有效的生图模型 ID。");
      const apiKey = request.apiKey?.trim() || (baseUrl === custom?.baseUrl && custom.apiKey);
      if (!apiKey || !/^[!-~]{1,4096}$/.test(apiKey)) return fail("请填写生图密钥，更换地址时需要重新输入。");
      image = { baseUrl, model, apiKey, models: imageModels };
    }
    await publishResponse(imagePath, image);
  } else if (action === "provider" || action === "catalog" || action === "test") {
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(provider || "") || provider in Object.prototype) {
      return fail("名称仅支持英文、数字、下划线和短横线。");
    }
    if (request.create ? existing : !existing) return fail("提供商名称已占用或配置已变化。");
    const base = endpoint(request.baseUrl, request.api);
    if (!base) return fail("请填写 HTTPS 或本机 API 地址，不含查询参数。");
    if (!protocols.includes(request.api)) return fail("暂不支持此协议。");
    const typed = request.apiKey?.trim();
    if (typed && (/\s/.test(typed) || typed.length > 4096 || typed.startsWith("!"))) return fail("密钥格式无效。");
    if (existing && base !== endpoint(existing.baseUrl, existing.api)) {
      // Do not migrate headers, key references or other credentials to a new origin.
      return fail("请用新名称添加提供商并重新输入密钥，以免向其他地址发送旧凭据。");
    }
    const apiKey = typed || existing?.apiKey;
    if (!apiKey) return fail("请填写 API 密钥。");
    if (action === "test") {
      const testModel = request.models?.[0]?.id;
      if (!validModel(testModel)) return fail("请先添加一个模型，再测试连接。");
      const result = await requestModel({ api: request.api, baseUrl: base, apiKey: modelCredential(apiKey),
        model: testModel, question: "只回复 OK。", timeoutMs: 60_000 });
      return result.ok ? { ok: true, tested: true, text: "模型请求已通过。", elapsed_ms: result.elapsed_ms }
        : fail(result.error.http_status ? modelFailure({ provider, model: testModel, status: result.error.http_status }).text : result.error.message);
    }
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
      return fail("请先切换对话模型。");
    }
    if (prefs.openreaperAudio?.provider === provider &&
        (!list.some(m => m.id === prefs.openreaperAudio.model) || !AUDIO_PROTOCOLS.includes(request.api))) {
      return fail("请先更换或关闭听音模型。");
    }
    const models = list.map(m => {
      const prev = existing?.models?.find(old => old.id === m.id);
      const vision = m.vision ?? prev?.input?.includes("image") ?? /astra|gemini|gpt-4o|gpt-[56]/i.test(m.id);
      return { ...prev, id: m.id, name: m.name?.trim() || m.id,
        input: vision ? ["text","image"] : ["text"],
        reasoning: m.reasoning === true || minimumThinking(m.id) === "low" };
    });
    providers[provider] = { ...existing, apiKey, baseUrl: base, api: request.api, models };
    await publishResponse(modelsPath, config);
    restart = true;
    if (!prefs.defaultProvider) {
      Object.assign(prefs, {defaultProvider: provider, defaultModel: models[0].id, defaultThinkingLevel: minimumThinking(models[0].id)});
      await publishResponse(prefsPath, prefs);
    }
  } else if (action === "remove_provider") {
    if (typeof provider !== "string" || !Object.hasOwn(providers, provider)) return fail("模型提供商不存在或配置已变化。");
    if (image.provider === provider) return fail("请先清除或切换生图配置。");
    if (prefs.defaultProvider === provider) return fail("请先切换对话模型，再删除当前提供商。");
    if (prefs.openreaperAudio?.provider === provider) return fail("请先关闭或切换听音模型，再删除此提供商。");
    if (Object.hasOwn(imageModels, provider)) {
      delete imageModels[provider];
      await publishResponse(imagePath, { ...image, models: imageModels });
    }
    delete providers[provider];
    await publishResponse(modelsPath, config);
    restart = true; removed = true;
  } else if (action === "save") {
    const choice = existing?.models?.find(m => m.id === model);
    if (!choice || !levels.includes(level) || (!choice.reasoning && minimumThinking(model) === "off" && level !== "off")) {
      return fail("请核对模型和思考强度。");
    }
    if (request.permissionMode !== undefined && !["full", "workspace", "ask"].includes(request.permissionMode)) {
      return fail("请选择有效的 Agent 权限模式。");
    }
    if (Object.hasOwn(request, "audio")) {
      if (request.audio && !audioChoice(providers, request.audio)) return fail("请核对听音模型和协议。");
      prefs.openreaperAudio = request.audio || null;
    }
    Object.assign(prefs, {defaultProvider: provider, defaultModel: model, defaultThinkingLevel: thinkingLevel(model, level)});
    if (savePolicies.includes(request.forgeSavePolicy)) prefs.forgeSavePolicy=request.forgeSavePolicy;
    if (request.permissionMode !== undefined) prefs.openreaperPermissionMode = request.permissionMode;
    await publishResponse(prefsPath, prefs);
  } else if (action === "permission") {
    if (!["full", "workspace", "ask"].includes(request.permissionMode)) return fail("请选择有效的 Agent 权限模式。");
    prefs.openreaperPermissionMode = request.permissionMode;
    await publishResponse(prefsPath, prefs);
  } else if (action === "computer_use") {
    prefs.openreaperComputerUse = { enabled: request.enabled === true };
    await publishResponse(prefsPath, prefs);
  } else if (action === "test_audio") {
    const selected = audioChoice(providers, request.audio);
    if (!selected) return fail("请先选择支持音频输入的听音模型。");
    const { p, m } = selected;
    const result = await describeAudio({ api: m.api || p.api, baseUrl: m.baseUrl || p.baseUrl,
      apiKey: modelCredential(p.apiKey), model: m.id, headers: { ...p.headers, ...m.headers },
      audio: audioProbe(), question: "请简短描述这段音频实际的声音和前后变化，不要猜测来源。" });
    return result.ok ? { ok: true, tested: result.model_reported_audio_received === true,
      text: (result.model_reported_audio_received ? "模型确认收到音频。" : "模型已返回，但未确认收到音频。") + result.text,
      elapsed_ms: result.elapsed_ms }
      : fail(result.error.message);
  } else if (action !== "load" && action !== "diagnose") return fail("设置操作无效。");

  const entries = Object.entries(providers).map(([id, p]) => ({
    id, imageModel: image.models?.[id] ?? (image.provider === id ? image.model : undefined), api: p.api ?? protocols[0], baseUrl: endpoint(p.baseUrl, p.api) ?? "",
    configured: Boolean(p.apiKey), models: (p.models ?? []).map(m => ({
      id: m.id, name: m.name || m.id, reasoning: m.reasoning === true || minimumThinking(m.id) === "low",
      vision: m.input?.includes("image") ?? false, minimum: minimumThinking(m.id),
      audioProtocol: AUDIO_PROTOCOLS.includes(m.api || p.api),
    })),
  }));
  const models = entries.flatMap(p => p.models.map(m => ({...m, provider: p.id})));
  const choice = models.find(m => m.provider === prefs.defaultProvider && m.id === prefs.defaultModel) ?? models[0];
  if (action === "diagnose") {
    if (!choice) return fail("Pi 正常，请先配置对话模型。");
    const p = providers[choice.provider], m = p.models.find(item => item.id === choice.id);
    const result = await requestModel({ api: m.api || p.api, baseUrl: m.baseUrl || p.baseUrl,
      model: m.id, apiKey: modelCredential(p.apiKey), headers: { ...p.headers, ...m.headers },
      question: "只回复 OK。", timeoutMs: 60000 });
    return result.ok ? { ok: true, tested: true, text: `工程上下文、Pi 和 ${m.id} 测试通过（${result.elapsed_ms} ms）。` }
      : fail("Pi 正常，模型测试失败：" + (result.error.http_status
        ? modelFailure({ provider: choice.provider, model: m.id, status: result.error.http_status }).text : result.error.message));
  }
  const savedCustom = image.provider ? image.custom : image;
  return { ok: true, image: {
    ...(image.provider && savedCustom?.apiKey ? { custom: { baseUrl: savedCustom.baseUrl, model: savedCustom.model } } : {}),
    configured: Boolean(image.apiKey || image.provider), provider:image.provider, model: image.model, baseUrl: image.baseUrl },
    forgeSavePolicy: savePolicies.includes(prefs.forgeSavePolicy) ? prefs.forgeSavePolicy : "ask",
    language: languages.includes(prefs.openreaperLanguage) ? prefs.openreaperLanguage : "zh-CN",
    busyMode: busyModes.includes(prefs.openreaperBusyMode) ? prefs.openreaperBusyMode : "queue",
    chatFontSize: validSize(prefs.openreaperChatFontSize) ? prefs.openreaperChatFontSize : 14,
    imageSaved: action === "image" || undefined, providers: entries, models, model: choice?.id, provider: choice?.provider, levels, removed,
    level: choice?.reasoning ? thinkingLevel(choice.id, prefs.defaultThinkingLevel) : "off", restart,
    audio: audioChoice(providers, prefs.openreaperAudio) ? prefs.openreaperAudio : false,
    permissionMode: ["full", "workspace", "ask"].includes(prefs.openreaperPermissionMode)
      ? prefs.openreaperPermissionMode : "full",
    computerUseEnabled: prefs.openreaperComputerUse?.enabled !== false };
}

function audioChoice(providers, choice) {
  const p = choice && Object.hasOwn(providers, choice.provider) && providers[choice.provider];
  const m = p?.models?.find(m => m.id === choice.model);
  return m && AUDIO_PROTOCOLS.includes(m.api || p.api) ? { p, m } : null;
}
