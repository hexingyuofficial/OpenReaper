import { describe, it, expect, afterEach, vi } from "vitest";
import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  OPENREAPER_PING_TOOL_NAME,
  TOOL_NAMES,
  createOpenReaperExtension,
} from "../../../packages/pi-extension-openreaper/openreaper-extension.mjs";
import {
  denyAudioAssetFileMutation,
  executeCallTemplate,
  executeGetState,
  executeListTemplates,
  executePing,
} from "../../../packages/pi-extension-openreaper/tools.mjs";
import {
  resetMcpKernelCache,
  setBridgeClientForTests,
} from "../../../packages/pi-extension-openreaper/kernel.mjs";
import {
  installStudioPiExtension,
  resolveStudioPiExtensionFlags,
  studioPiExtensionEntryPath,
} from "../lib/pi/extension.mjs";
import { installStudioWorkspaceContract } from "../lib/pi/studio-contract.mjs";
import { repoRootFromStudio } from "../lib/paths.mjs";
import { buildPiStartPlan } from "../lib/pi.mjs";
import { resolveStudioPiLayout } from "../lib/pi/private-layout.mjs";

afterEach(() => {
  vi.unstubAllEnvs();
  setBridgeClientForTests(null);
  resetMcpKernelCache();
});

describe("OpenReaper Pi extension tools", () => {
  it("registers ping, get_state, list_*, and call_template", async () => {
    const tools = [];
    await createOpenReaperExtension({
      registerTool(def) {
        tools.push(def);
      },
    });
    expect(tools.map((t) => t.name).sort()).toEqual(
      [
        TOOL_NAMES.callTemplate,
        TOOL_NAMES.getState,
        TOOL_NAMES.listRecipes,
        TOOL_NAMES.listTemplates,
        TOOL_NAMES.ping,
      ].sort(),
    );
    expect(OPENREAPER_PING_TOOL_NAME).toBe("openreaper_ping");
  });

  it("exposes template execution in scoped online Lab only", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "or-lab-tools-"));
    const runtime = path.join(dir, "runtime", "lab-test");
    await mkdir(runtime, { recursive: true });
    vi.stubEnv("OPENREAPER_STUDIO_SCOPE_FILE", path.join(runtime, "scope.json"));
    vi.stubEnv("LAB_ROOT", dir);
    vi.stubEnv("LAB_RUN", runtime);
    vi.stubEnv("LAB_ALLOW_TEMPLATES", "0");
    vi.stubEnv("OPENREAPER_STUDIO_LAB_UNSCOPED", "0");
    try {
      const register = async () => {
        const tools = [];
        await createOpenReaperExtension({ registerTool: (tool) => tools.push(tool.name) });
        return tools;
      };
      expect(await register()).not.toContain(TOOL_NAMES.callTemplate);
      expect(await register()).toContain("openreaper_propose_edit");

      vi.stubEnv("LAB_ALLOW_TEMPLATES", "1");
      vi.stubEnv("OPENREAPER_STUDIO_LAB_UNSCOPED", "1");
      expect(await register()).toContain(TOOL_NAMES.callTemplate);

      vi.stubEnv("LAB_RUN", path.join(dir, "outside", "lab-test"));
      expect(await register()).not.toContain(TOOL_NAMES.callTemplate);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("ping fails clearly when the Bridge is down", async () => {
    setBridgeClientForTests({
      client: {
        send: async () => ({
          ok: false,
          error: {
            code: "BRIDGE_NOT_RUNNING",
            message: "No response from REAPER bridge within 50ms.",
            recoverable: true,
          },
        }),
      },
      kernel: {
        ping: async (client, timeoutMs) => client.send("ping", {}, { timeoutMs }),
      },
      registry: {},
    });
    const result = await executePing("1", {}, { timeoutMs: 50 });
    const payload = JSON.parse(result.content[0].text);
    expect(payload.ok).toBe(false);
    expect(payload.error.code).toBe("BRIDGE_NOT_RUNNING");
  });

  it("ping returns Bridge payload when the queue answers", async () => {
    setBridgeClientForTests({
      client: {},
      kernel: {
        ping: async () => ({
          ok: true,
          result: { bridge: "connected", reaper_version: "7.0" },
        }),
      },
      registry: {},
    });
    const result = await executePing();
    const payload = JSON.parse(result.content[0].text);
    expect(payload.ok).toBe(true);
    expect(payload.result.bridge).toBe("connected");
  });

  it("get_state fails clearly when the Bridge is down", async () => {
    setBridgeClientForTests({
      client: {
        send: async () => ({
          ok: false,
          error: {
            code: "BRIDGE_NOT_RUNNING",
            message: "No response from REAPER bridge within 50ms.",
            recoverable: true,
          },
        }),
      },
      kernel: {
        getState: async (client, params, timeoutMs) =>
          client.send("get_state", params, { timeoutMs }),
      },
      registry: {},
    });
    const result = await executeGetState("1", { scope: "project" }, { timeoutMs: 50 });
    const payload = JSON.parse(result.content[0].text);
    expect(payload.ok).toBe(false);
    expect(payload.error.code).toBe("BRIDGE_NOT_RUNNING");
  });

  it("list_templates uses the in-process kernel registry (no Bridge, no mcp.json)", async () => {
    const result = await executeListTemplates();
    const payload = JSON.parse(result.content[0].text);
    expect(payload.ok, payload.error?.message).toBe(true);
    expect(Array.isArray(payload.result.templates)).toBe(true);
    expect(payload.result.templates.length).toBeGreaterThan(0);
    expect(payload.result.templates.some((t) => t.id === "macro.media.place_assets")).toBe(true);
  });

  it("refuses rename/move of original audio asset files", async () => {
    expect(
      denyAudioAssetFileMutation({
        name: "media_import",
        params: { rename_source: true, path: "/audio/take.wav" },
      })?.error.code,
    ).toBe("PERMISSION_DENIED");
    const result = await executeCallTemplate("1", {
      name: "media_import",
      params: { move_source: "/tmp/a.wav" },
    });
    const payload = JSON.parse(result.content[0].text);
    expect(payload.ok).toBe(false);
    expect(payload.error.code).toBe("PERMISSION_DENIED");
  });

  it("keeps project scope in Studio while allowing template calls only in an isolated Lab run", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "or-lab-scope-"));
    const runtime = path.join(dir, "runtime", "lab-test");
    const scopeFile = path.join(dir, "scope.json");
    await mkdir(runtime, { recursive: true });
    const sent = [];
    setBridgeClientForTests({
      client: {
        async send(kind, params, options, name) {
          sent.push({ kind, params, options, name });
          return { ok: true, result: { template: params?.name } };
        },
      },
      kernel: {
        async callTemplate(client, _registry, params) {
          return client.send("template", params);
        },
        async getState(client, params) {
          return client.send("get_state", params);
        },
      },
      registry: {},
    });
    vi.stubEnv("OPENREAPER_STUDIO_SCOPE_FILE", scopeFile);
    vi.stubEnv("LAB_ROOT", dir);
    vi.stubEnv("LAB_RUN", runtime);
    vi.stubEnv("LAB_ALLOW_TEMPLATES", "0");
    vi.stubEnv("OPENREAPER_STUDIO_LAB_UNSCOPED", "0");
    try {
      await writeFile(scopeFile, JSON.stringify({ project: "project-a", turn: "turn-a" }));
      const request = { name: "track_create", params: { name: "Lab track" } };
      const denied = JSON.parse((await executeCallTemplate("1", request)).content[0].text);
      expect(denied.ok).toBe(false);
      expect(sent).toHaveLength(0);

      vi.stubEnv("LAB_ALLOW_TEMPLATES", "1");
      vi.stubEnv("OPENREAPER_STUDIO_LAB_UNSCOPED", "1");
      const scoped = JSON.parse((await executeCallTemplate("2", request)).content[0].text);
      expect(scoped.ok).toBe(true);
      expect(sent[0]).toMatchObject({ kind: "template" });
      expect(sent[0].options?.studioProject).toBeUndefined();

      const state = JSON.parse((await executeGetState("2", { scope: "project" })).content[0].text);
      expect(state.ok).toBe(true);
      expect(sent[1]).toMatchObject({ kind: "get_state", options: {} });

      await rm(scopeFile);
      const unscoped = JSON.parse((await executeCallTemplate("3", request)).content[0].text);
      expect(unscoped.ok).toBe(true);
      expect(sent[2].options?.studioProject).toBeUndefined();

      vi.stubEnv("LAB_RUN", path.join(dir, "outside", "lab-test"));
      const outside = JSON.parse((await executeCallTemplate("4", request)).content[0].text);
      expect(outside.ok).toBe(false);
      expect(sent).toHaveLength(3);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("Pi flags never use --no-tools", () => {
  it("resolveStudioPiExtensionFlags omits --no-tools", () => {
    const flags = resolveStudioPiExtensionFlags({ repoRoot: repoRootFromStudio(), env: {} });
    expect(flags.exists).toBe(true);
    expect(flags.noBuiltinTools).toBe(true);
    expect(flags.args).toContain("--no-builtin-tools");
    expect(flags.args).not.toContain("--no-tools");
    expect(flags.args).not.toContain("-nt");
    expect(flags.args).toContain("--extension");
    expect(flags.entry).toBe(studioPiExtensionEntryPath());
  });

  it("strips --no-tools from OPENREAPER_STUDIO_PI_ARGS extras", () => {
    const layout = resolveStudioPiLayout({
      homeDir: "/Users/test",
      installRoot: "/Users/test/.openreaper/current",
      env: {},
    });
    const plan = buildPiStartPlan({
      piExecutable: "/usr/local/bin/pi",
      env: { OPENREAPER_STUDIO_PI_ARGS: "--no-tools --foo" },
      layout,
    });
    expect(plan.args).toContain("--no-builtin-tools");
    expect(plan.args).toContain("--foo");
    expect(plan.args).not.toContain("--no-tools");
    expect(plan.args).not.toContain("-nt");
  });
});

describe("Studio contract + no mcp.json writes", () => {
  it("installs the Studio contract with the generated Core capability index and preserves user edits", async () => {
    const tmp = await mkdtemp(path.join(os.tmpdir(), "or-contract-"));
    const workspaceDir = path.join(tmp, "workspace");
    try {
      const first = await installStudioWorkspaceContract({
        workspaceDir,
        repoRoot: repoRootFromStudio(),
      });
      expect(first.installed).toBe(true);
      expect(first.copied).toEqual(["AGENTS.md"]);
      const agents = await readFile(first.agentsDest, "utf8");
      expect(agents).toMatch(/openreaper_get_state/);
      expect(agents).toMatch(/reaper\/packs/);
      expect(agents).toMatch(/不重命名、移动或删除原音频/);
      expect(agents.length).toBeLessThan(16_384);
      expect((agents.match(/template\.[^=\s|]+=/g) ?? []).length).toBe(243);
      expect(agents).not.toMatch(/sk-|api[_-]?key/i);
      await writeFile(first.agentsDest, "user edited\n", "utf8");
      const second = await installStudioWorkspaceContract({
        workspaceDir,
        repoRoot: repoRootFromStudio(),
      });
      expect(second.skippedExisting).toBe(true);
      expect(await readFile(first.agentsDest, "utf8")).toBe("user edited\n");
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });

  it("installStudioPiExtension does not write mcp.json", async () => {
    const tmp = await mkdtemp(path.join(os.tmpdir(), "or-ext-mcp-"));
    const agentDir = path.join(tmp, "agent");
    try {
      const installed = await installStudioPiExtension({
        agentDir,
        repoRoot: repoRootFromStudio(),
      });
      expect(installed.installed).toBe(true);
      expect(existsSync(path.join(agentDir, "mcp.json"))).toBe(false);
      expect(existsSync(path.join(installed.destDir, "tools.mjs"))).toBe(true);
      expect(existsSync(path.join(installed.destDir, "kernel.mjs"))).toBe(true);
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });

  it("start-steps never writes mcp.json", async () => {
    const source = await readFile(
      path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "lib", "orchestration", "start-steps.mjs"),
      "utf8",
    );
    expect(source).toMatch(/installStudioWorkspaceContract/);
    expect(source).not.toMatch(/writeFile\([^)]*mcp\.json/);
    expect(source).not.toMatch(/mcpServers/);
  });

  it("kernel loader never imports mcp-server stdio index", async () => {
    const kernel = await readFile(
      path.join(repoRootFromStudio(), "packages", "pi-extension-openreaper", "kernel.mjs"),
      "utf8",
    );
    expect(kernel).toMatch(/file-queue/);
    expect(kernel).not.toMatch(/import\([^)]*mcp-server\/(?:src|dist)\/index/);
    expect(kernel).not.toMatch(/streetlight-mcp/);
    expect(kernel).not.toMatch(/mcp\.json/);
  });
});
