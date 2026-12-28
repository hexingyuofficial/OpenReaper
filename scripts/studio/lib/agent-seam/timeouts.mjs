// Keep long creative/tool turns alive for up to two hours. Cancellation remains
// explicit through /cancel; this is a safety ceiling, not a retry trigger.
export const STUDIO_TURN_TIMEOUT_MS = 2 * 60 * 60 * 1000;
export const STUDIO_HTTP_TIMEOUT_MS = STUDIO_TURN_TIMEOUT_MS + 15 * 1000;
export const STUDIO_REAPER_TIMEOUT_SECONDS = Math.ceil(STUDIO_HTTP_TIMEOUT_MS / 1000) + 15;
