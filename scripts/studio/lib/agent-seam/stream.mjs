import { conversationScope } from "./conversations.mjs";
import { parsePromptRequest } from "../contracts/prompt.mjs";
import { STUDIO_HTTP_TIMEOUT_MS } from "./timeouts.mjs";

export async function streamPrompt(url, raw, onProgress) {
  if (!/^http:\/\/127\.0\.0\.1:\d+\/prompt$/.test(url)) throw new Error("Studio is offline");
  const scope = conversationScope(raw.scope);
  const request = parsePromptRequest(raw);
  if (!scope || !request) throw new Error("Missing project or prompt");
  const res = await fetch(url, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(STUDIO_HTTP_TIMEOUT_MS),
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...request, scope, stream: true }),
  });
  if (!res.ok || !res.body) {
    const failure = await res.json().catch(() => null);
    return { ok: false, code: failure?.code, text: `本机 Pi 服务返回 HTTP ${res.status}：${failure?.text || "请求失败。"}` };
  }
  let buffer = "", text = "", steps = [], next = 0;
  for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
    buffer += chunk;
    let split;
    while ((split = buffer.indexOf("\n")) >= 0) {
      const event = JSON.parse(buffer.slice(0, split));
      buffer = buffer.slice(split + 1);
      if (event.type === "error") return { ok: false, code: event.code, text: event.text, partial: text, steps };
      if (event.type === "cancelled") return { ok: false, cancelled: true, text: event.text, steps, partial: text };
      if (event.type === "done") return { ...event, mode: "http_rpc" };
      if (event.type === "steps") {
        steps = Array.isArray(event.steps) ? event.steps : steps;
        await onProgress({ text, turn: scope.turn, steps });
        continue;
      }
      if (event.type === "tool") {
        await onProgress({ text, turn:scope.turn, tool:event.name, steps });
        continue;
      }
      if (event.type !== "delta" || typeof event.text !== "string") continue;
      text += event.text;
      if (typeof event.step_id === "string") {
        const textStep = steps.find((step) => step?.id === event.step_id && step?.kind === "text");
        if (textStep) textStep.text = (typeof textStep.text === "string" ? textStep.text : "") + event.text;
      }
      if (Date.now() >= next) {
        await onProgress({ text, turn: scope.turn, steps });
        next = Date.now() + 65;
      }
    }
  }
  throw new Error("Studio stream ended without a final response");
}

async function postConversationControl(url, route, rawScope, extra = {}) {
  if (!/^http:\/\/127\.0\.0\.1:\d+\/prompt$/.test(url)) {
    return { ok: false, text: "Studio is offline" };
  }
  let scope;
  try { scope = conversationScope(rawScope); }
  catch { return { ok: false, text: "Invalid conversation" }; }
  try {
    const res = await fetch(url.replace(/\/prompt$/, route), {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(15000),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...extra, scope }),
    });
    const result = await res.json();
    if (!res.ok) return { ok: false, uncertain: result.uncertain, text: result.text || "Studio control request failed" };
    return result;
  } catch {
    return { ok: false, uncertain: route === "/steer", text: "Studio connection failed" };
  }
}

export function steerPrompt(url, scope, item) {
  return postConversationControl(url, "/steer", scope, { item });
}

export function cancelPrompt(url, scope) {
  return postConversationControl(url, "/cancel", scope);
}

export async function pendingPermission(url) {
  if (!/^http:\/\/127\.0\.0\.1:\d+\/prompt$/.test(url)) return { ok: false, text: "Studio is offline" };
  try {
    const res = await fetch(url.replace(/\/prompt$/, "/permissions/pending"), {
      redirect: "error", signal: AbortSignal.timeout(5000),
    });
    return await res.json();
  } catch { return { ok: false, text: "Studio connection failed" }; }
}

export async function respondPermission(url, id, confirmed) {
  if (!/^http:\/\/127\.0\.0\.1:\d+\/prompt$/.test(url)) return { ok: false, text: "Studio is offline" };
  try {
    const res = await fetch(url.replace(/\/prompt$/, "/permissions/respond"), {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(5000),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, confirmed }),
    });
    return await res.json();
  } catch { return { ok: false, text: "Studio connection failed" }; }
}
