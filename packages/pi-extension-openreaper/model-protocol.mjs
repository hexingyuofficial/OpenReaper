// Provider-neutral requests shared by Studio settings and the audio adapter.
export const MODEL_PROTOCOLS = ["openai-completions", "openai-responses", "google-generative-ai"];
export const AUDIO_PROTOCOLS = [...MODEL_PROTOCOLS];
export const VIDEO_PROTOCOLS = ["openai-completions", "openai-responses"];

// Responses Astra rejects none/minimal; honor higher explicit levels.
export function minimumThinking(id) {
  return /(?:^|[./_-])astra(?:$|[./_-])/i.test(id) ? "low" : "off";
}

export function thinkingLevel(id, level = "off") {
  return minimumThinking(id) === "low" && ["off", "none", "minimal"].includes(level) ? "low" : level;
}

export function modelBaseUrl(value, api) {
  let url;
  try { url = new URL(value); } catch { return null; }
  if (url.username || url.password || url.search || url.hash) return null;
  if (url.protocol !== "https:" && !(url.protocol === "http:" &&
      ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) return null;
  let pathname = url.pathname.replace(/\/+$/, "");
  const suffix = api === "google-generative-ai" ? /\/models$/ : /\/(?:chat\/completions|responses)$/;
  pathname = pathname.replace(suffix, "");
  if (!pathname) pathname = api === "google-generative-ai" ? "/v1beta" : "/v1";
  if (api === "google-generative-ai") pathname = pathname.replace(/\/v1\/beta$/, "/v1beta");
  url.pathname = pathname;
  return url.href.replace(/\/+$/, "");
}

export function modelCredential(value, env = process.env) {
  if (typeof value !== "string" || !value || value.startsWith("!")) return null;
  // Match Pi's environment references without running shell key commands.
  const variable = value.match(/^\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?$/)?.[1];
  return variable ? env[variable] || null : env[value] || value;
}

const failure = (code, message, extra = {}) => ({ ok: false, error: { code, message, ...extra } });

export async function requestModel({ api, baseUrl, apiKey, model, headers, question, audio, signal,
  timeoutMs = 60_000 }, fetchImpl = globalThis.fetch) {
  const base = modelBaseUrl(baseUrl, api);
  if (!base || !MODEL_PROTOCOLS.includes(api) || !apiKey || !model) {
    return failure("MODEL_NOT_CONFIGURED", "请核对协议、API 地址、密钥和模型。");
  }
  if (audio && !AUDIO_PROTOCOLS.includes(api)) {
    return failure("AUDIO_PROTOCOL_UNSUPPORTED", "请使用支持音频输入的模型和协议。");
  }
  const prompt = String(question || "请简短描述这段音频的声音与节奏，只描述能够听到的内容。无法判断时说明不确定。").slice(0, 3000);
  const requestHeaders = { ...headers, "Content-Type": "application/json" };
  let endpoint, body;
  if (api === "google-generative-ai") {
    endpoint = `${base}/models/${encodeURIComponent(model.replace(/^models\//, ""))}:generateContent`;
    requestHeaders["x-goog-api-key"] = apiKey;
    body = { contents: [{ role: "user", parts: [{ text: prompt },
      ...(audio ? [{ inlineData: { mimeType: "audio/wav", data: audio } }] : [])] }],
    generationConfig: { maxOutputTokens: 2048 } };
  } else {
    requestHeaders.Authorization = `Bearer ${apiKey}`;
    if (api === "openai-responses") {
      endpoint = `${base}/responses`;
      body = { model, ...(minimumThinking(model) === "low" ? { reasoning: { effort: "low" } } : {}), input: audio ? [{ role: "user", content: [
        { type: "input_audio", audio_url: `data:audio/wav;base64,${audio}` },
        { type: "input_text", text: prompt },
      ] }] : prompt, store: false, max_output_tokens: 2048 };
    } else {
      endpoint = `${base}/chat/completions`;
      body = { model, messages: [{ role: "user", content: audio
        ? [{ type: "text", text: prompt }, { type: "input_audio", input_audio: { data: audio, format: "wav" } }]
        : prompt }], stream: false };
    }
  }
  const started = Date.now();
  try {
    const timeout = AbortSignal.timeout(timeoutMs);
    const response = await fetchImpl(endpoint, { method: "POST", headers: requestHeaders,
      body: JSON.stringify(body), redirect: "error", signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    if (!response.ok) {
      // Upstream errors can echo request data. Never return raw bodies or keys.
      await response.body?.cancel();
      return failure("MODEL_HTTP_ERROR", `模型服务返回 HTTP ${response.status}。`, { http_status: response.status });
    }
    const payload = await response.json();
    let text;
    if (api === "google-generative-ai") {
      text = payload.candidates?.[0]?.content?.parts?.filter(p => !p.thought).map(p => p.text || "").join("");
    } else if (api === "openai-responses") {
      text = payload.output_text || payload.output?.filter(o => o.type === "message")
        .flatMap(o => o.content || []).filter(c => c.type === "output_text").map(c => c.text).join("");
    } else {
      const message = payload.choices?.[0]?.message;
      text = typeof message?.content === "string" ? message.content : message?.audio?.transcript;
    }
    if (!text?.trim()) return failure("MODEL_EMPTY_RESPONSE", "模型没有返回文字结果，尚未通过测试。");
    return { ok: true, text: text.trim(), elapsed_ms: Date.now() - started };
  } catch {
    return failure(signal?.aborted ? "MODEL_CANCELLED" : "MODEL_REQUEST_FAILED",
      signal?.aborted ? "请求已取消。" : "模型请求未完成，请检查服务连接或稍后重试。");
  }
}

export async function describeAudio(options, fetchImpl) {
  const question = options.question || "请简短描述这段音频的声音与前后变化。";
  const result = await requestModel({ ...options, question: `${question}\n请先确认是否实际收到可分析的音频。只返回 JSON，格式为 {"audio_received":true或false,"description":"听到的内容或无法听音的原因"}。未收到音频时必须为 false，不要根据问题猜测声音。` }, fetchImpl);
  if (!result.ok) return result;
  try {
    const parsed = JSON.parse(result.text.replace(/^```(?:json)?\s*|\s*```$/g, ""));
    if (typeof parsed.audio_received === "boolean" && typeof parsed.description === "string" && parsed.description.trim()) {
      if (!parsed.audio_received) return { ok: false,
        error: { code: "AUDIO_NOT_RECEIVED", message: parsed.description.trim() } };
      return { ...result, text: parsed.description.trim(), model_reported_audio_received: true };
    }
  } catch { /* Preserve useful prose while leaving receipt unconfirmed. */ }
  return { ...result, model_reported_audio_received: null };
}

export async function requestVideo({ api, baseUrl, apiKey, model, headers, question, video,
  videoMimeType = "video/mp4", signal, timeoutMs = 90_000 }, fetchImpl = globalThis.fetch) {
  const base = modelBaseUrl(baseUrl, api);
  if (!base || !VIDEO_PROTOCOLS.includes(api) || !apiKey || !model || typeof video !== "string" || !video) {
    return failure("VIDEO_MODEL_NOT_CONFIGURED", "请核对视频模型协议、API 地址、密钥和模型。默认只使用视频帧兜底。");
  }
  const prompt = String(question || "请描述这段视频中可观察到的画面、时间变化和不确定之处。只描述实际看到的内容。").slice(0, 3000);
  const requestHeaders = { ...headers, Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" };
  const dataUrl = `data:${videoMimeType};base64,${video}`;
  let endpoint;
  let body;
  if (api === "openai-responses") {
    endpoint = `${base}/responses`;
    body = { model, input: [{ role: "user", content: [
      { type: "input_text", text: prompt },
      { type: "input_video", video_url: dataUrl },
    ] }], store: false, max_output_tokens: 2048 };
  } else {
    endpoint = `${base}/chat/completions`;
    body = { model, messages: [{ role: "user", content: [
      { type: "text", text: prompt },
      { type: "video_url", video_url: { url: dataUrl } },
    ] }], stream: false };
  }
  const started = Date.now();
  try {
    const timeout = AbortSignal.timeout(timeoutMs);
    const response = await fetchImpl(endpoint, { method: "POST", headers: requestHeaders,
      body: JSON.stringify(body), redirect: "error", signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    if (!response.ok) {
      let detail = "";
      try {
        const payload = await response.json();
        if (typeof payload?.error?.message === "string") {
          detail = payload.error.message.replace(/\s+/gu, " ").replace(/sk-[A-Za-z0-9_-]{12,}/gu, "[redacted]").slice(0, 240);
        }
      } catch { await response.body?.cancel().catch(() => {}); }
      return failure("VIDEO_MODEL_HTTP_ERROR",
        `视频模型服务返回 HTTP ${response.status}${detail ? `：${detail}` : "。"}`, { http_status: response.status });
    }
    const payload = await response.json();
    const text = api === "openai-responses"
      ? payload.output_text || payload.output?.filter(o => o.type === "message")
        .flatMap(o => o.content || []).filter(c => c.type === "output_text").map(c => c.text).join("")
      : payload.choices?.[0]?.message?.content;
    if (!text || typeof text !== "string" || !text.trim()) return failure("VIDEO_MODEL_EMPTY_RESPONSE", "视频模型没有返回文字结果。");
    return { ok: true, text: text.trim(), elapsed_ms: Date.now() - started };
  } catch {
    return failure(signal?.aborted ? "VIDEO_MODEL_CANCELLED" : "VIDEO_MODEL_REQUEST_FAILED",
      signal?.aborted ? "视频请求已取消。" : "视频模型请求未完成，将回退到视频帧。");
  }
}

export async function describeVideo(options, fetchImpl) {
  const prompt = `${options.question || "请简短描述视频中的画面和变化。"}\n请先确认是否实际收到视频。只返回 JSON，格式为 {"video_received":true或false,"description":"看到的内容或无法看视频的原因"}。未收到视频时必须为 false，不要根据问题猜测。`;
  const result = await requestVideo({ ...options, question: prompt }, fetchImpl);
  if (!result.ok) return result;
  try {
    const parsed = JSON.parse(result.text.replace(/^```(?:json)?\s*|\s*```$/g, ""));
    if (typeof parsed.video_received === "boolean" && typeof parsed.description === "string" && parsed.description.trim()) {
      if (!parsed.video_received) return failure("VIDEO_NOT_RECEIVED", parsed.description.trim());
      return { ...result, text: parsed.description.trim(), model_reported_video_received: true };
    }
  } catch { /* Preserve useful prose while leaving receipt unconfirmed. */ }
  return { ...result, model_reported_video_received: null };
}

// Low tone, a pause, then a higher tone. The question does not reveal this
// sequence, so the user can check the description against known audio.
// Generated in memory, with no recording or temporary file.
export function audioProbe() {
  const frames = 25600, sampleRate = 16000;
  const wav = Buffer.alloc(44 + frames * 2);
  wav.write("RIFF"); wav.writeUInt32LE(wav.length - 8, 4); wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(sampleRate, 24); wav.writeUInt32LE(sampleRate * 2, 28);
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write("data", 36);
  wav.writeUInt32LE(frames * 2, 40);
  for (let i = 0; i < frames; i++) {
    const seconds = i / sampleRate;
    const value = seconds >= 0.6 && seconds < 0.9 ? 0
      : Math.round(8000 * Math.sin(2 * Math.PI * (seconds < 0.6 ? 330 : 660) * seconds));
    wav.writeInt16LE(value, 44 + i * 2);
  }
  return wav.toString("base64");
}
