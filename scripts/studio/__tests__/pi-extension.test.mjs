import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  OPENREAPER_PING_TOOL_NAME,
  TOOL_NAMES,
  createOpenReaperExtension,
  inspectOpenReaperToolRegistration,
} from "../../../packages/pi-extension-openreaper/openreaper-extension.mjs";
import {
  denyAudioAssetFileMutation,
  sourceTime,
  executeCallTemplate,
  executeFindMedia,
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
import { rankAlpha3_3B1MacroIntents } from "../../../vendor/openreaper-core/packages/mcp-server/src/alpha3-3-b1-agent-context-macro-guide-v1.mjs";
import { OPENREAPER_SYSTEM_PROMPT } from "../../../packages/pi-extension-openreaper/system-prompt.mjs";

// A developer's running MCP session must never bind offline tests to live REAPER.
beforeEach(() => {
  for (const key of Object.keys(process.env)) {
    if (key.startsWith("OPENREAPER_")) vi.stubEnv(key, undefined);
  }
});

afterEach(() => {
  vi.unstubAllEnvs();
  setBridgeClientForTests(null);
  resetMcpKernelCache();
});

describe("OpenReaper Pi extension tools", () => {
  it("adds operational guidance in Pi's system prompt without prescribing user communication style", async () => {
    const hooks = {};
    await createOpenReaperExtension({ registerTool() {}, on(name, fn) { hooks[name] = fn; } });
    expect(hooks.before_agent_start).toBeTypeOf("function");
    const result = await hooks.before_agent_start({ systemPrompt: "Pi base prompt" });
    expect(result.systemPrompt).toContain("Pi base prompt");
    expect(result.systemPrompt).toContain("openreaper_call_template");
    expect(result.systemPrompt).toContain("macro.render.targets");
    expect(result.systemPrompt).toContain("Do not bypass its confirmation");
    expect(result.systemPrompt).not.toMatch(/用中文|briefly|language|tone|response style/i);
  });

  it("exposes restart_bridge in Studio sessions without requiring a working project or queue", async () => {
    vi.stubEnv("OPENREAPER_STUDIO_SCOPE_FILE", "/missing/studio.scope");
    vi.stubEnv("LAB_ROOT", "");
    const tools = [];
    await createOpenReaperExtension({ registerTool: tool => tools.push(tool), on() {} });
    for(const name of ["restart_bridge","openreaper_image","openreaper_forge"])
      expect(tools.find(tool => tool.name === name)?.execute).toBeTypeOf("function");
    vi.stubEnv("LAB_ROOT", "/isolated/lab");
    const lab = [];
    await createOpenReaperExtension({ registerTool: tool => lab.push(tool.name), on() {} });
    for(const name of ["restart_bridge","openreaper_image","openreaper_forge"]) expect(lab).not.toContain(name);
  });
  it("registers ping, get_state, list_*, and call_template", async () => {
    vi.stubEnv("OPENREAPER_STUDIO_SCOPE_FILE", "");
    const tools = [];
    await createOpenReaperExtension({
      registerTool(def) {
        tools.push(def);
      },
    });
    const names = tools.map((t) => t.name).sort();
    expect(names).toEqual(
      expect.arrayContaining([
        "fetch",
        TOOL_NAMES.callTemplate,
        TOOL_NAMES.getState,
        TOOL_NAMES.listRecipes,
        TOOL_NAMES.listTemplates,
        TOOL_NAMES.ping,
        "search",
        TOOL_NAMES.dspAnalysis,
        TOOL_NAMES.findMedia,
        TOOL_NAMES.videoFrames,
        TOOL_NAMES.silentExport,
      ]),
    );
    expect(names).toContain("openreaper_computer_desktop_snapshot");
    expect(OPENREAPER_PING_TOOL_NAME).toBe("openreaper_ping");
    expect(tools.map((t) => t.name)).toEqual(expect.arrayContaining(["search", "fetch"]));
    expect(new Set(names).size).toBe(names.length);
    expect(inspectOpenReaperToolRegistration(names)).toMatchObject({
      ok: true,
      requiredCount: 12,
      missing: [],
    });
  });

  it("diagnoses missing runtime tools and includes Studio-scoped tools in the required set", () => {
    const report = inspectOpenReaperToolRegistration([
      TOOL_NAMES.ping,
      TOOL_NAMES.restartBridge,
      TOOL_NAMES.getState,
      TOOL_NAMES.listTemplates,
      TOOL_NAMES.listRecipes,
      TOOL_NAMES.callTemplate,
      TOOL_NAMES.dspAnalysis,
      TOOL_NAMES.findMedia,
      TOOL_NAMES.videoFrames,
      "search",
      "fetch",
    ], { studioScope: true });
    expect(report).toMatchObject({
      ok: false,
      requiredCount: 14,
      missing: [TOOL_NAMES.silentExport, TOOL_NAMES.undo, "openreaper_propose_edit"],
    });
  });

  it("routes common short Chinese media-library phrases to the asset Macro", () => {
    for (const query of ["音效库", "帮我在素材库找个冲击音", "打开 REAPER 媒体浏览器搜音效"]) {
      expect(rankAlpha3_3B1MacroIntents(query)).toContain("macro.media.place_assets");
    }
  });

  it("enforces the selected Pi permission mode", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "or-permission-"));
    await writeFile(path.join(dir, "settings.json"), JSON.stringify({ openreaperPermissionMode: "workspace" }));
    vi.stubEnv("PI_CODING_AGENT_DIR", dir);
    const handlers = {};
    const active = [];
    const tools = [];
    const pi = {
      registerTool(tool) { tools.push(tool); },
      on(name, fn) { handlers[name] = fn; },
      getAllTools() { return [...tools, ...["read", "bash", "edit", "write", "grep", "find", "ls"].map(name => ({name}))]; },
      setActiveTools(names) { active.splice(0, active.length, ...names); },
    };
    try {
      await createOpenReaperExtension(pi);
      await handlers.session_start();
      expect(active).toContain("search");
      expect(active).toContain("openreaper_analyze_dsp");
      const dsp = tools.find(t => t.name === "openreaper_analyze_dsp");
      expect(dsp.parameters.properties.full_song.type).toBe("boolean");
      expect(dsp.parameters.properties.channel_detail.type).toBe("boolean");
      expect(dsp.description).toContain("全曲");
      await handlers.turn_start();
      expect(active).toContain(dsp.name);
      expect(active).not.toContain("bash");
      const deniedShell = await handlers.tool_call({ toolName: "bash", input: { command: "pwd" } }, { ui: {} });
      expect(deniedShell).toMatchObject({ block: true });
      const deniedFile = await handlers.tool_call({ toolName: "write", input: { path: "/etc/openreaper-test", content: "x" } }, { ui: {} });
      expect(deniedFile).toMatchObject({ block: true });
      const deniedAsk = await handlers.tool_call({ toolName: "read", input: { path: "README.md" } }, { ui: { confirm: async () => false } });
      // Workspace mode permits paths inside the work tree.
      expect(deniedAsk).toBeUndefined();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("only asks for changes, shell and unclassified tools in ask mode", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "or-ask-"));
    vi.stubEnv("OPENREAPER_STUDIO_SCOPE_FILE", "");
    vi.stubEnv("PI_CODING_AGENT_DIR", dir);
    const handlers = {};
    const registered = [];
    const confirm = vi.fn(async () => false);
    const rows = [
      {id:"template.project.read_summary",risk:"read",needs_confirmation:false},
      {id:"template.analysis.listen_recent_audio",risk:"read",needs_confirmation:false},
      {id:"template.tracks.rename_track",risk:"write",needs_confirmation:true},
      {id:"template.project.read_confirm",risk:"read",needs_confirmation:true},
    ];
    setBridgeClientForTests({ kernel: { mode:"practical", async listTemplates({ids}) {
      return {ok:true,result:{templates:rows.filter(t => ids.includes(t.id))}};
    } } });
    const call = (toolName, input = {}) => handlers.tool_call({ toolName, input }, { ui: { confirm } });
    try {
      await writeFile(path.join(dir, "settings.json"), JSON.stringify({ openreaperPermissionMode: "ask" }));
      await createOpenReaperExtension({
        registerTool(tool) { registered.push(tool); },
        on(name, fn) { handlers[name] = fn; },
        getAllTools: () => [...registered, ...["read", "bash", "edit", "write", "grep", "find", "ls"].map(name => ({ name }))],
        setActiveTools() {},
      });
      for (const name of ["read", "grep", "find", "ls", "search", "fetch", TOOL_NAMES.getState,
        TOOL_NAMES.ping, TOOL_NAMES.videoFrames, TOOL_NAMES.listTemplates, TOOL_NAMES.listRecipes, "openreaper_propose_edit"]) {
        expect(await call(name)).toBeUndefined();
      }
      expect(await call(TOOL_NAMES.callTemplate, { id: "template.project.read_summary" })).toBeUndefined();
      expect(await call(TOOL_NAMES.callTemplate, { name: "template.analysis.listen_recent_audio" })).toBeUndefined();
      expect(confirm).not.toHaveBeenCalled();
      for (const id of ["template.tracks.rename_track", "template.project.read_unregistered", "template.project.read_confirm"]) {
        expect(await call(TOOL_NAMES.callTemplate, { id, risk: "read" })).toMatchObject({ block: true });
      }
      for (const name of ["bash", "edit", "write", TOOL_NAMES.undo, "unknown"]) {
        expect(await call(name)).toMatchObject({ block: true });
      }
      expect(confirm).toHaveBeenCalledTimes(8);
      confirm.mockResolvedValueOnce(true);
      expect(await call("write")).toBeUndefined();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("keeps the offline Lab read-only and registers the full preview", async () => {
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
        const { default: lab } = await import("../lab/readonly.mjs");
        await lab({ registerTool: (tool) => tools.push(tool.name) });
        return tools;
      };
      expect(await register()).not.toContain(TOOL_NAMES.callTemplate);
      expect(await register()).toContain("openreaper_propose_edit");

      vi.stubEnv("LAB_ALLOW_TEMPLATES", "1");
      vi.stubEnv("OPENREAPER_STUDIO_LAB_UNSCOPED", "1");
      expect(await register()).toContain(TOOL_NAMES.callTemplate);

      expect(await register()).toContain(TOOL_NAMES.videoFrames);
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

  it("locates selected video outside the page, duplicates and active audio Takes by Item identity", async () => {
    const clip = (id, file, position, selected = false) => ({
      item_ref: id, track_ref: "track:a", selected, position_seconds: position, length_seconds: 3.5,
      active_take_source_path: "/media/" + file, active_take_source_basename: file,
    });
    const selected = clip("item:b", "镜头.MOV", 12, true);
    const callTemplate = vi.fn(async ({ id, input, refs }) => {
      if (id === "template.items.read_item_summary") {
        expect(refs.item_ref).toBe("item:b");
        return { ok: true, result: { summary: { active_take_ref: "take:b", active_take_source_path: "/media/镜头.MOV" } } };
      }
      expect(id).toBe("template.project.read_track_item_overview");
      return { ok: true, result: { summary: {
        tracks: [{ track_ref: "track:a", name: "画面", index: 2 }],
        selected_items: input.include_selected_items ? [selected] : [],
        items: input.item_cursor ? [clip("item:c", "Music.wav", 7)] : [clip("item:a", "镜头.MOV", 0)],
        takes: [{ active: true, item_ref: "item:c", take_ref: "take:c" },
          { active: true, item_ref: "item:a", take_ref: "take:a" },
          { active: false, item_ref: "item:a", take_ref: "take:old" }],
        next_item_cursor: input.item_cursor ? undefined : "32",
      } } };
    });
    setBridgeClientForTests({ kernel: { mode: "practical", callTemplate } });
    const find = async args => JSON.parse((await executeFindMedia("find", args)).content[0].text);
    expect(await find({ kind: "video", query: "镜头.mov" })).toMatchObject({
      ok: true, next_cursor: 32, matches: [
        { selected: true, track_name: "画面", track_number: 3, position_seconds: 12, end_seconds: 15.5,
          source_path: "/media/镜头.MOV", take_ref: "take:b" },
        { item_ref: "item:a", take_ref: "take:a", position_seconds: 0 },
      ],
    });
    expect(await find({ kind: "audio" })).toMatchObject({ matches: [], next_cursor: 32 });
    expect(await find({ kind: "audio", cursor: 32 })).toMatchObject({
      matches: [{ take_ref: "take:c", filename: "Music.wav" }], next_cursor: null,
    });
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
    const ids = ["template.project.read_summary","template.tracks.rename_track"];
    const info = await executeListTemplates("policy", {ids});
    expect(JSON.parse(info.content[0].text).result.templates).toEqual(expect.arrayContaining([
      expect.objectContaining({id:ids[0],risk:"read",needs_confirmation:false}),
      expect.objectContaining({id:ids[1],risk:"write",needs_confirmation:true}),
    ]));
  }, 15000);

  it("expands the complete core menu and all recipe steps without live edits", async () => {
    const { getPracticalKernel } = await import("../../../packages/pi-extension-openreaper/practical-kernel.mjs");
    const { CALL_TEMPLATE_RUNTIME_CURRENT_PRODUCT_LIVE_TEMPLATE_IDS: ids } =
      await import("../../../vendor/openreaper-core/packages/mcp-server/src/call-template-runtime-v1.mjs");
    const kernel = await getPracticalKernel();
    const menu = (await kernel.listTemplates()).result.templates;
    expect(menu).toHaveLength(15);
    const all = [...ids, ...menu.map(t => t.id)];
    const expanded = new Map();
    for (let i = 0; i < all.length; i += 10) {
      const page = await kernel.listTemplates({ ids: all.slice(i, i + 10) });
      for (const item of page.result.templates) expanded.set(item.id, item);
    }
    expect([...expanded.keys()].sort()).toEqual(all.sort());
    expect([...expanded.values()].filter(t => !t.inputSchema).map(t => t.id)).toEqual([]);
    const pitch = await kernel.listTemplates({
      ids: ["template.items.set_take_pitch"], fields: ["refs", "outputSummaryShape"],
    });
    expect(pitch.result.templates[0].required_refs[0].name).toBe("item_ref");
    const recipes = (await kernel.listRecipes()).recipes;
    const guides = (await kernel.listRecipes({ ids: recipes.map(r => r.id) })).recipes;
    expect(guides).toHaveLength(21);
    for (const guide of guides) expect(guide.steps.length).toBeGreaterThan(0);
  }, 60000);

  it("maps a trimmed, sped-up looping video to source time and excludes the item end", () => {
    const source = { item_position_seconds: 20, item_length_seconds: 4, start_offset_seconds: 1,
      playrate: 2, length_seconds: 4, loop_source: true };
    expect(sourceTime(source, 20.5)).toBe(2);
    expect(sourceTime(source, 22)).toBe(1);
    expect(() => sourceTime(source, 24)).toThrow(/范围/);
    expect(() => sourceTime(source, 19)).toThrow(/范围/);
  });

  it("refuses rename/move of original audio asset files", async () => {
    expect(denyAudioAssetFileMutation({ params: {}, input: { move_file: true } })?.error.code)
      .toBe("PERMISSION_DENIED");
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

  it("binds Studio calls to the active project and only allows missing scope in the isolated Lab", async () => {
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

      const scoped = JSON.parse((await executeCallTemplate("2", request)).content[0].text);
      expect(scoped.ok).toBe(true);
      expect(sent[0]).toMatchObject({ kind: "template" });
      expect(sent[0].options?.studioProject).toBe("project-a");

      const state = JSON.parse((await executeGetState("2", { scope: "project" })).content[0].text);
      expect(state.ok).toBe(true);
      expect(sent[1]).toMatchObject({ kind: "get_state", options: {studioProject:"project-a"} });

      await rm(scopeFile);
      expect(JSON.parse((await executeCallTemplate("missing", request)).content[0].text).ok).toBe(false);
      vi.stubEnv("LAB_ALLOW_TEMPLATES", "1");
      vi.stubEnv("OPENREAPER_STUDIO_LAB_UNSCOPED", "1");
      const unscoped = JSON.parse((await executeCallTemplate("3", request)).content[0].text);
      expect(unscoped.ok).toBe(true);
      expect(sent[2].options?.studioProject).toBeUndefined();

      await writeFile(scopeFile, JSON.stringify({ project: "project-b", turn: "turn-b" }));
      await executeCallTemplate("bound-lab", request);
      expect(sent[3].options?.studioProject).toBe("project-b");
      await rm(scopeFile);
      vi.stubEnv("LAB_RUN", path.join(dir, "outside", "lab-test"));
      const outside = JSON.parse((await executeCallTemplate("4", request)).content[0].text);
      expect(outside.ok).toBe(false);
      expect(sent).toHaveLength(4);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("Pi permission-aware flags", () => {
  it("enables built-in tools while loading only Studio extensions", () => {
    const flags = resolveStudioPiExtensionFlags({ repoRoot: repoRootFromStudio(), env: {} });
    expect(flags.exists).toBe(true);
    expect(flags.noBuiltinTools).toBe(false);
    expect(flags.args).not.toContain("--no-builtin-tools");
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
    expect(plan.args).not.toContain("--no-builtin-tools");
    expect(plan.args).toContain("--foo");
    expect(plan.args).not.toContain("--no-tools");
    expect(plan.args).not.toContain("-nt");
  });
});

describe("Studio contract + no mcp.json writes", () => {
  it("installs the concise Studio contract and preserves user edits", async () => {
    const tmp = await mkdtemp(path.join(os.tmpdir(), "or-contract-"));
    const workspaceDir = path.join(tmp, "workspace");
    try {
      const first = await installStudioWorkspaceContract({
        workspaceDir,
        repoRoot: repoRootFromStudio(),
      });
      expect(first.installed).toBe(true);
      expect(first.copied).toEqual([
        "AGENTS.md", "MEMORY.md", "memories/mixing.md", "memories/sound_design.md",
        "memories/plugins.md", "memories/libraries.md",
        "skills/theme-designer/SKILL.md", "skills/theme-designer/recolor.mjs", "skills/skill-creator/SKILL.md", "skills/plugin-designer/SKILL.md",
      ]);
      const agents = await readFile(first.agentsDest, "utf8");
      expect(agents).toMatch(/personal preferences/);
      expect(agents).toMatch(/built into Studio/);
      expect(agents).not.toMatch(/openreaper_get_state|macro\.render\.targets/);
      expect(await readFile(path.join(workspaceDir, "MEMORY.md"), "utf8")).toMatch(/长期记忆/);
      expect(await readFile(path.join(workspaceDir, "memories/mixing.md"), "utf8")).toMatch(/混音与审美/);
      expect(agents.length).toBeLessThan(16_384);
      expect(agents).not.toMatch(/全部能力索引|template\.project\.read_summary=/);
      expect(agents.length).toBeLessThan(400);
      expect(agents).not.toMatch(/sk-|api[_-]?key/i);
      await writeFile(first.agentsDest, "user edited\n", "utf8");
      await writeFile(path.join(workspaceDir, "MEMORY.md"), "user memory\n", "utf8");
      const skill = path.join(workspaceDir, "skills/theme-designer/SKILL.md");
      await writeFile(skill, "custom skill");
      const second = await installStudioWorkspaceContract({
        workspaceDir,
        repoRoot: repoRootFromStudio(),
      });
      expect(second.skippedExisting).toBe(true);
      expect(await readFile(skill,"utf8")).toBe("custom skill");
      expect(await readFile(first.agentsDest, "utf8")).toBe("user edited\n");
      expect(await readFile(path.join(workspaceDir, "MEMORY.md"), "utf8")).toBe("user memory\n");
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
      expect(existsSync(path.join(installed.destDir, "dsp-analysis.mjs"))).toBe(true);
      expect(existsSync(path.join(installed.destDir, "video-analysis.mjs"))).toBe(true);
      expect(existsSync(path.join(installed.destDir, "action-list.mjs"))).toBe(true);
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
