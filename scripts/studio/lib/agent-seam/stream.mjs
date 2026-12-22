import { conversationScope } from "./conversations.mjs";
import { parsePromptRequest } from "../contracts/prompt.mjs";

export async function streamPrompt(url, raw, onProgress) {
  if (!/^http:\/\/127\.0\.0\.1:\d+\/prompt$/.test(url)) throw new Error("Studio is offline");
  const scope = conversationScope(raw.scope);
  const request = parsePromptRequest(raw);
  if (!scope || !request) throw new Error("Missing project or prompt");
  const res = await fetch(url, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(315000),
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...request, scope, stream: true }),
  });
  if (!res.ok || !res.body) throw new Error("Studio connection failed");
  let buffer = "", text = "", next = 0;
  for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
    buffer += chunk;
    let split;
    while ((split = buffer.indexOf("\n")) >= 0) {
      const event = JSON.parse(buffer.slice(0, split));
      buffer = buffer.slice(split + 1);
      if (event.type === "error") return { ok: false, text: event.text };
      if (event.type === "done") return { ...event, mode: "http_rpc" };
      if (event.type !== "delta" || typeof event.text !== "string") continue;
      text += event.text;
      if (Date.now() >= next) {
        await onProgress({ text, turn: scope.turn });
        next = Date.now() + 65;
      }
    }
  }
  throw new Error("Studio stream ended without a final response");
}
