import { buildPromptRequest } from "../contracts/prompt.mjs";
import { sendStudioPrompt } from "./send-prompt.mjs";

/**
 * One adapter per live session. Translate provider events into monotonically
 * numbered local turns, starting at 1. readContext is a synchronous local
 * snapshot { projectId, chips } supplied by the host, never by the model.
 * Only a final user transcript can enter the normal Studio prompt path.
 * A provider's tool-call JSON is not a REAPER command.
 */
export function createLiveInput({ readContext, submit = sendStudioPrompt }) {
  if (typeof readContext !== "function" || typeof submit !== "function") {
    throw new TypeError("Live input requires local context and a prompt handler");
  }
  let active = null;
  let last = 0;
  let closed = false;
  let pending = false;

  return async function accept(event) {
    if (closed) return { status: "closed" };
    if (event?.type === "close") {
      closed = true;
      active = null;
      return { status: "closed" };
    }
    const id = event?.turn;
    if (!Number.isSafeInteger(id) || id <= 0) return { status: "invalid" };
    if (event.type === "start") {
      if (id <= last) return { status: "stale" };
      last = id;
      active = null;
      if (pending) return { status: "busy" };
      const context = readContext();
      if (!context?.projectId || !Array.isArray(context.chips)) return { status: "no_project" };
      active = { id, projectId: context.projectId, chips: structuredClone(context.chips) };
      return { status: "listening" };
    }
    if (id !== active?.id) return { status: "stale" };
    if (event.type === "partial") return { status: "preview" };
    if (event.type === "cancel") {
      active = null;
      return { status: "cancelled" };
    }
    if (event.type !== "final") return { status: "unsupported" };
    const turn = active;
    active = null;
    if (typeof event.text !== "string" || !event.text.trim()) return { status: "invalid" };
    if (readContext()?.projectId !== turn.projectId) return { status: "project_changed" };
    pending = true;
    try {
      const result = await submit(buildPromptRequest(event.text, turn.chips));
      if (closed || readContext()?.projectId !== turn.projectId) return { status: "stale" };
      return { status: "submitted", result };
    } finally {
      pending = false;
    }
  };
}
