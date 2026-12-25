import path from "node:path";

/** @typedef {"file"|"time"|"track"|"item"|"midi_notes"|"region"|"marker"} ContextChipKind */

export const CONTEXT_CHIP_KINDS = Object.freeze([
  "time",
  "track",
  "item",
  "midi_notes",
  "region",
  "marker",
  "file",
]);

/**
 * Minimal chip shape exchanged between the ReaImGui face and the agent seam.
 * `data` is REAPER-specific; keep it JSON-serializable.
 */
export function normalizeContextChip(raw) {
  if (!raw || typeof raw !== "object") {
    return null;
  }
  const kind = String(raw.kind ?? "");
  if (!CONTEXT_CHIP_KINDS.includes(kind)) {
    return null;
  }
  const label = String(raw.label ?? "").trim();
  if (!label) {
    return null;
  }
  if (kind === "file") {
    const location = raw.data?.path;
    if (typeof location !== "string" || !path.isAbsolute(location) ||
        /[\x00-\x1f\x7f]/.test(location) || Buffer.byteLength(location) > 4096) return null;
    return { kind, label, data: { path: location, ...(raw.data?.temporary === true ? { temporary: true } : {}) } };
  }
  return {
    kind,
    label,
    data: raw.data && typeof raw.data === "object" ? raw.data : {},
  };
}

export function normalizeContextChips(list) {
  if (!Array.isArray(list)) {
    return [];
  }
  const out = [];
  const files = new Set();
  for (const entry of list) {
    const chip = normalizeContextChip(entry);
    if (chip?.kind === "file") {
      if (files.has(chip.data.path)) continue;
      files.add(chip.data.path);
    }
    if (chip) {
      out.push(chip);
    }
  }
  return out;
}
