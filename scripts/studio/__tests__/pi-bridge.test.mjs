import { describe, it, expect } from "vitest";
import { sendStudioPrompt } from "../lib/pi-bridge.mjs";

describe("sendStudioPrompt", () => {
  it("rejects empty messages", async () => {
    const result = await sendStudioPrompt({ message: "  " }, null);
    expect(result.ok).toBe(false);
  });

  it("returns mock mode when Pi was not started", async () => {
    const result = await sendStudioPrompt(
      { message: "hello", chips: [{ kind: "track", label: "Track 1" }] },
      { pi: { mode: "absent" } },
    );
    expect(result.ok).toBe(true);
    expect(result.mode).toBe("mock");
    expect(result.text).toContain("hello");
    expect(result.text).toContain("Track 1");
  });

  it("returns mock when Studio started Pi but RPC URL is not configured", async () => {
    const result = await sendStudioPrompt(
      { message: "mix bus", chips: [] },
      { pi: { mode: "started", pid: 4242 } },
    );
    expect(result.mode).toBe("mock");
    expect(result.text).toContain("Personal ~/.pi is never used");
  });

  it("uses http_rpc when OPENREAPER_STUDIO_PI_RPC_URL responds", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => ({
      ok: true,
      json: async () => ({ text: "from private pi" }),
    });
    const result = await sendStudioPrompt(
      { message: "hello", chips: [] },
      { pi: { mode: "started", rpcPromptUrl: "http://127.0.0.1:9/prompt" } },
      { OPENREAPER_STUDIO_PI_RPC_URL: "http://127.0.0.1:9/prompt" },
    );
    globalThis.fetch = originalFetch;
    expect(result.mode).toBe("http_rpc");
    expect(result.text).toBe("from private pi");
  });
});

describe("REAPER background requests", () => {
  it("publishes complete JSON and keeps the prompt reply out of the host log", async () => {
    const { execFile } = await import("node:child_process");
    const { promisify } = await import("node:util");
    const { mkdtemp, writeFile, readFile, readdir, rm } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { fileURLToPath } = await import("node:url");
    const dir = await mkdtemp(join(tmpdir(), "studio 异步 "));
    const run = (cli, ...args) => promisify(execFile)(process.execPath,
      [fileURLToPath(new URL("../" + cli, import.meta.url)), ...args],
      { cwd: dir, env: { HOME: dir, USERPROFILE: dir } });
    try {
      const req = join(dir, "1.request.json");
      const commands = join(dir, "2.response.json");
      await writeFile(req, JSON.stringify({ message: '第一行\n"第二行"' }));
      const results = await Promise.all([
        run("studio-pi-send.mjs", req, "--quiet"),
        run("studio-pi-commands.mjs", "--response-file", commands),
      ]);
      expect(results.every(({ stdout }) => stdout === "")).toBe(true);
      expect(JSON.parse(await readFile(join(dir, "1.response.json"), "utf8")).text)
        .toContain('第一行\n"第二行"');
      expect(JSON.parse(await readFile(commands, "utf8")).commands.length).toBeGreaterThan(0);
      expect((await readdir(dir)).filter((f) => f.includes(".tmp."))).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
