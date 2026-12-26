import { describe, it, expect } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { rankMemories, readMemories, rememberToolResult } from "../packages/pi-extension-openreaper/memory.mjs";

describe("OpenReaper operation memory", () => {
  it("stores successful calls and recalls matching actions", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "openreaper-memory-"));
    const file = path.join(dir, "memory.jsonl");
    try {
      expect(await rememberToolResult(file, { toolName: "openreaper_call_template",
        input: { name: "item_pitch", params: { semitones: 3 } }, result: { ok: true, changed: 1 } })).toBe(true);
      const rows = await readMemories(file);
      expect(rows).toHaveLength(1);
      expect(rankMemories(rows, "item_pitch semitones", 3)).toHaveLength(1);
      expect((await readFile(file, "utf8")).trim().split("\n")).toHaveLength(1);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it("skips unrelated tools and failed operations", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "openreaper-memory-"));
    const file = path.join(dir, "memory.jsonl");
    try {
      expect(await rememberToolResult(file, { toolName: "openreaper_ping", result: { ok: true } })).toBe(false);
      expect(await rememberToolResult(file, { toolName: "openreaper_call_template", input: { name: "x" }, result: { ok: false } })).toBe(false);
      expect(await readMemories(file)).toEqual([]);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
});
