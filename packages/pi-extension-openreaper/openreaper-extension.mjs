/**
 * Native OpenReaper Studio tools for private Pi (`registerTool`).
 *
 * Loaded with `pi --no-extensions --extension <this file>`.
 * Talks to the REAPER Bridge via the kernel file queue — not MCP stdio,
 * not mcp.json.
 *
 * Permissions: may read other .rpp; may create projects / import-place audio;
 * MUST NOT rename or move original audio asset files.
 */

import {
  TOOL_NAMES,
  executePing,
  executeRestartBridge,
  executeGetState,
  executeFindMedia,
  executeListTemplates,
  executeListRecipes,
  executeCallTemplate,
  executeDspAnalysis,
  executeSilentExport,
  executeCaptureVideoFrames,
  proposeEdit,
  requestUndo,
} from "./tools.mjs";
import { readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { getBridgeClient } from "./kernel.mjs";
import { registerStudioWebTools } from "./web-extension.mjs";
import { registerImage } from "./forge-image.mjs";
import { midiImport, registerActionList, searchActions, runAction, themeTool, forgeTool } from "./action-list.mjs";
import { registerComputerUseTools } from "./computer-use.mjs";
import { registerOpenReaperSystemPrompt } from "./system-prompt.mjs";

export { TOOL_NAMES };
export const OPENREAPER_PING_TOOL_NAME = TOOL_NAMES.ping;

const REQUIRED_DISCOVERY_TOOLS = Object.freeze([
  TOOL_NAMES.ping,
  ...(!process.env.LAB_ROOT ? [TOOL_NAMES.restartBridge] : []),
  TOOL_NAMES.getState,
  TOOL_NAMES.listTemplates,
  TOOL_NAMES.listRecipes,
  TOOL_NAMES.callTemplate,
  TOOL_NAMES.dspAnalysis,
  TOOL_NAMES.silentExport,
  TOOL_NAMES.findMedia,
  TOOL_NAMES.videoFrames,
  "search",
  "fetch",
]);

export function inspectOpenReaperToolRegistration(toolNames, { studioScope = false } = {}) {
  const discovered = new Set((Array.isArray(toolNames) ? toolNames : [])
    .filter((name) => typeof name === "string"));
  const required = studioScope
    ? [...REQUIRED_DISCOVERY_TOOLS, TOOL_NAMES.undo, "openreaper_propose_edit"]
    : [...REQUIRED_DISCOVERY_TOOLS];
  const missing = required.filter((name) => !discovered.has(name));
  const computerUseCount = [...discovered].filter((name) => name.startsWith("openreaper_computer_")).length;
  return {
    ok: missing.length === 0,
    requiredCount: required.length,
    discoveredCount: discovered.size,
    computerUseCount,
    missing,
  };
}

const EMPTY_OBJECT_SCHEMA = {
  type: "object",
  properties: {},
  additionalProperties: false,
};

async function typebox() {
  try {
    const mod = await import("typebox");
    return mod.Type ?? mod.default?.Type ?? null;
  } catch {
    return null;
  }
}

async function schemas() {
  const Type = await typebox();
  if (Type?.Object && Type?.String && Type?.Number && Type?.Optional) {
    return {
      // Some lightweight models emit a harmless placeholder for an empty
      // tool call. Accept it so a benign schema mismatch does not consume a
      // whole turn before the real Bridge probe.
      ping: Type.Object({ _placeholder: Type.Optional(Type.String()) }),
      getState: Type.Object({
        scope: Type.Optional(Type.String()),
        limit: Type.Optional(Type.Number()),
        include: Type.Optional(Type.Array(Type.String())),
        artifact_ref: Type.Optional(Type.String()),
        view: Type.Optional(Type.String()),
      }),
      list: Type.Object({
        surface: Type.Optional(Type.String()),
        query: Type.Optional(Type.String()),
        pack: Type.Optional(Type.String()),
        ids: Type.Optional(Type.Array(Type.String())),
        fields: Type.Optional(Type.Array(Type.String())),
        tags: Type.Optional(Type.Array(Type.String())),
        lifecycle: Type.Optional(Type.String()),
        risk: Type.Optional(Type.String()),
        entity_kind: Type.Optional(Type.String()),
        limit: Type.Optional(Type.Number()),
        cursor: Type.Optional(Type.String()),
      }),
      callTemplate: Type.Object({
        name: Type.Optional(Type.String()),
        id: Type.Optional(Type.String()),
        params: Type.Optional(Type.Object({}, { additionalProperties: true })),
        input: Type.Optional(Type.Object({}, { additionalProperties: true })),
        refs: Type.Optional(Type.Object({}, { additionalProperties: true })),
        context: Type.Optional(Type.Object({}, { additionalProperties: true })),
        budget: Type.Optional(Type.Object({}, { additionalProperties: true })),
        idempotency_key: Type.Optional(Type.String()),
        listening_question: Type.Optional(Type.String()),
      }),
      dspAnalysis: Type.Object({
        full_song: Type.Optional(Type.Boolean({ description: "整首歌 / full song: scan entire file, Take or single Media Explorer asset locally." })),
        channel_detail: Type.Optional(Type.Boolean({ description: "Per-channel RMS, peak and frequency bands when the source decoder preserves channels." })),
        track_refs: Type.Optional(Type.Array(Type.String())),
        folder_ref: Type.Optional(Type.String()),
        page: Type.Optional(Type.Number()),
        page_size: Type.Optional(Type.Number()),
        query: Type.Optional(Type.String()),
        cursor: Type.Optional(Type.String()),
        file_ref: Type.Optional(Type.String()),
        preview: Type.Optional(Type.Boolean()),
        listen: Type.Optional(Type.Boolean()),
        listening_question: Type.Optional(Type.String()),
        bpm: Type.Optional(Type.Number()),
        audio_plot: Type.Optional(Type.Boolean()),
        source: Type.Optional(Type.String()),
        file_path: Type.Optional(Type.String()),
        seconds: Type.Optional(Type.Number()),
        offset_seconds: Type.Optional(Type.Number()),
        take_ref: Type.Optional(Type.String()),
        item_refs: Type.Optional(Type.Array(Type.String())),
        profile: Type.Optional(Type.String()),
        start_seconds: Type.Optional(Type.Number()),
        end_seconds: Type.Optional(Type.Number()),
        max_seconds: Type.Optional(Type.Number()),
        limit: Type.Optional(Type.Number()),
      }),
      silentExport: Type.Object({
        target_kind: Type.Optional(Type.String()), target_binding: Type.Optional(Type.Object({}, { additionalProperties: true })),
        refs: Type.Optional(Type.Array(Type.String())), region_refs: Type.Optional(Type.Array(Type.String())),
        item_refs: Type.Optional(Type.Array(Type.String())), track_refs: Type.Optional(Type.Array(Type.String())),
        output_basename: Type.Optional(Type.String()), collision_policy: Type.Optional(Type.String()),
        sample_rate_hz: Type.Optional(Type.Number()), channel_count: Type.Optional(Type.Number()),
        wav_bit_depth: Type.Optional(Type.Number()), max_targets: Type.Optional(Type.Number()),
      }),
      videoFrames: Type.Object({
        attachment_path: Type.Optional(Type.String()),
        time_base: Type.Optional(Type.String()),
        take_ref: Type.Optional(Type.String()),
        times_seconds: Type.Optional(Type.Array(Type.Number())),
        start_seconds: Type.Optional(Type.Number()),
        end_seconds: Type.Optional(Type.Number()),
        sample_count: Type.Optional(Type.Number()),
        layout: Type.Optional(Type.String()),
        bpm: Type.Optional(Type.Number()),
        audio_plot: Type.Optional(Type.Boolean()),
        audio_layout: Type.Optional(Type.String()),
        interval_seconds: Type.Optional(Type.Number()),
        page: Type.Optional(Type.Number()),
        page_count: Type.Optional(Type.Number()),
        detail_indices: Type.Optional(Type.Array(Type.Number())),
        analysis: Type.Optional(Type.String()),
        question: Type.Optional(Type.String()),
      }),
    };
  }
  return {
    ping: {
      type: "object",
      properties: { _placeholder: { type: "string" } },
      additionalProperties: false,
    },
    getState: {
      type: "object",
      properties: {
        scope: { type: "string" },
        limit: { type: "number" },
        include: { type: "array", items: { type: "string" } },
        artifact_ref: { type: "string" },
        view: { type: "string" },
      },
      additionalProperties: false,
    },
    list: {
      type: "object",
      properties: {
        surface: { type: "string", enum: ["catalog", "executable"] },
        query: { type: "string" },
        pack: { type: "string" },
        ids: { type: "array", items: { type: "string" } },
        fields: { type: "array", items: { type: "string" } },
        tags: { type: "array", items: { type: "string" } },
        lifecycle: { type: "string" },
        risk: { type: "string" },
        entity_kind: { type: "string" },
        limit: { type: "number" },
        cursor: { type: "string" },
      },
      additionalProperties: false,
    },
    callTemplate: {
      type: "object",
      properties: {
        name: { type: "string" },
        id: { type: "string" },
        params: { type: "object" },
        input: { type: "object" },
        refs: { type: "object" },
        context: { type: "object" },
        budget: { type: "object" },
        idempotency_key: { type: "string" },
        listening_question: { type: "string" },
      },
      additionalProperties: false,
    },
    dspAnalysis: {
      type: "object",
      properties: {
        full_song: { type: "boolean", description: "整首歌 / full song: scan entire file, Take or single Media Explorer asset locally." },
        channel_detail: { type: "boolean", description: "Per-channel RMS, peak and frequency bands when the source decoder preserves channels." },
        bpm: { type: "number", exclusiveMinimum: 0, maximum: 1000 },
        audio_plot: { type: "boolean" },
        track_refs: { type: "array", items: { type: "string" } },
        folder_ref: { type: "string" },
        page: { type: "integer", minimum: 1 },
        page_size: { type: "integer", minimum: 1, maximum: 12 },
        query: { type: "string" },
        cursor: { type: "string" },
        file_ref: { type: "string" },
        preview: { type: "boolean" },
        listen: { type: "boolean" },
        listening_question: { type: "string" },
        source: { type: "string", enum: ["mix", "media_explorer", "take", "recent_master", "midi_playback", "file", "items", "track"] },
        file_path: { type: "string" },
        seconds: { type: "number", minimum: 0.25, maximum: 3 },
        offset_seconds: { type: "number", minimum: 0, maximum: 29.75 },
        take_ref: { type: "string" },
        item_refs: { type: "array", items: { type: "string" }, maxItems: 128 },
        profile: { type: "string", enum: ["quick", "audio", "timing", "full"] },
        start_seconds: { type: "number", minimum: 0 },
        end_seconds: { type: "number", minimum: 0 },
        max_seconds: { type: "number", minimum: 0.25, maximum: 120 },
        limit: { type: "number", minimum: 1, maximum: 128 },
      },
      additionalProperties: false,
    },
    silentExport: {
      type: "object", additionalProperties: false,
      properties: {
        target_kind: { type: "string" }, target_binding: { type: "object" }, refs: { type: "array", items: { type: "string" } },
        region_refs: { type: "array", items: { type: "string" } }, item_refs: { type: "array", items: { type: "string" } },
        track_refs: { type: "array", items: { type: "string" } }, output_basename: { type: "string" }, collision_policy: { type: "string" },
        sample_rate_hz: { type: "number" }, channel_count: { type: "number" }, wav_bit_depth: { type: "number" }, max_targets: { type: "number" },
      },
    },
    videoFrames: {
      type: "object",
      properties: {
        attachment_path: { type: "string", maxLength: 4096 },
        time_base: { type: "string", enum: ["timeline", "source"] },
        take_ref: { type: "string", maxLength: 512 },
        times_seconds: { type: "array", items: { type: "number", minimum: 0, maximum: 86400 }, minItems: 1, maxItems: 20 },
        start_seconds: { type: "number", minimum: 0, maximum: 86400 },
        end_seconds: { type: "number", minimum: 0, maximum: 86400 },
        sample_count: { type: "integer", minimum: 1, maximum: 144 },
        layout: { type: "string", enum: ["sheet", "separate", "sheet_with_details", "dense"] },
        bpm: { type: "number", exclusiveMinimum: 0, maximum: 1000 },
        audio_plot: { type: "boolean" },
        audio_layout: { type: "string", enum: ["combined", "separate", "audio_only"] },
        interval_seconds: { type: "number", exclusiveMinimum: 0 },
        page: { type: "integer", minimum: 1 },
        page_count: { type: "integer", minimum: 1, maximum: 3 },
        detail_indices: { type: "array", items: { type: "integer", minimum: 1, maximum: 20 }, maxItems: 4 },
        analysis: { type: "string", enum: ["frames", "auto", "native"] },
        question: { type: "string", maxLength: 3000 },
      },
      additionalProperties: false,
    },
  };
}

export async function createOpenReaperExtension(pi) {
  registerOpenReaperSystemPrompt(pi);
  const s = await schemas();
  pi.registerTool({
    name: TOOL_NAMES.ping,
    label: "OpenReaper Ping",
    description:
      "Ping the OpenReaper Bridge inside REAPER (file queue). Fails clearly if REAPER/Bridge is down. Not MCP stdio.",
    parameters: s.ping,
    execute: executePing,
  });
  if (!process.env.LAB_ROOT) pi.registerTool({
    name: TOOL_NAMES.restartBridge,
    label: "恢复 REAPER 连接",
    description: "When the Bridge is unavailable, call once to reconnect and verify its heartbeat. Retry the read after success. Never repeat an uncertain write.",
    parameters: EMPTY_OBJECT_SCHEMA,
    execute: executeRestartBridge,
  });
  try {
    await registerComputerUseTools(pi);
  } catch (error) {
    console.warn(`[OpenReaper] agent-desktop Computer Use unavailable: ${error.message}`);
  }
  pi.registerTool({
    name: TOOL_NAMES.getState,
    label: "OpenReaper Get State",
    description:
      "Read one scope: selection, project, tracks, items, regions, or artifact. Use include only as [\"fx\"] with tracks. artifact also needs artifact_ref and may use view summary or payload. Do not use include items or view with other scopes. Fails if Bridge is down.",
    parameters: s.getState,
    execute: executeGetState,
  });
  pi.registerTool({
    name: TOOL_NAMES.listTemplates,
    label: "OpenReaper List Templates",
    description: "Exact ids return schemas, required refs and examples. Default menu: Macros. Search atomic templates with surface:catalog. No Bridge round-trip.",
    parameters: s.list,
    execute: executeListTemplates,
  });
  pi.registerTool({
    name: TOOL_NAMES.listRecipes,
    label: "OpenReaper List Recipes",
    description: "List workflow guides. Pass ids for steps; execute each with call_template and verify the result.",
    parameters: s.list,
    execute: executeListRecipes,
  });
  const hasStudioScope = Boolean(process.env.OPENREAPER_STUDIO_SCOPE_FILE);
  if (hasStudioScope) {
    if (!process.env.LAB_ROOT) { registerActionList(pi); registerImage(pi); }
    pi.registerTool({
      name: TOOL_NAMES.undo, label: "撤销上一步",
      description: "Explicit undo only. Request one native REAPER undo. The panel will verify and report the actual result.",
      parameters: EMPTY_OBJECT_SCHEMA, execute: requestUndo,
    });
    pi.registerTool({
      name: "openreaper_propose_edit",
      label: "Studio 选区编辑方案",
      description: "Propose one edit on explicitly selected tracks/items. Gain is relative dB, item_pitch is an absolute take offset in semitones, and fades are durations in milliseconds. Local confirmation required. Never assume it ran.",
      parameters: {
        type: "object", required: ["operation", "value"], additionalProperties: false,
        properties: {
          operation: { type: "string", enum: ["track_gain_db", "item_gain_db", "item_pitch", "fade_in_ms", "fade_out_ms"] },
          value: { type: "number" },
        },
      },
      execute: proposeEdit,
    });
  }
  pi.registerTool({
    name: TOOL_NAMES.callTemplate,
    label: "OpenReaper Call Template",
    description:
      "Run any registered OpenReaper Core template against the current REAPER project. Templates include reads, imports, editing, MIDI, FX, routing, automation, analysis, and rendering; use the exact id and schema from openreaper_list_templates. Studio binds calls to the current project. Import .mid via template.media.import_file_to_track or template.media.import_files_batch with exact file:path: and track:guid: refs. Verify result.summary.items note_count. Never switch projects, create a replacement RPP, or launch the import dialog as a fallback. Original source audio files are never renamed, moved, or deleted. Use template.analysis.listen_recent_audio only when the user asks to hear recent Master audio. Audio service errors do not mean the REAPER Bridge is down.",
    parameters: s.callTemplate,
    execute: async (id,args,signal)=>{
      if(hasStudioScope&&!process.env.LAB_ROOT){
        const midi=await midiImport(args,signal);
        if(midi)return midi;
      }
      return executeCallTemplate(id,args,signal);
    },
  });
  pi.registerTool({
    name: TOOL_NAMES.dspAnalysis,
    label: "OpenReaper DSP Analysis",
    description: "Local DSP, independent of listening. 整首歌/全曲/full song: full_song=true with source=file + absolute file_path (including rendered master), take + take_ref, or media_explorer + file_ref. No time limits/preview parameters in this mode. Returns integrated LUFS, LRA, peak, RMS, stereo correlation, bands and timed sections. channel_detail=true opts into per-channel levels/bands when source channels are preserved; full-song decoding is currently stereo. audio_plot=true for one overview; omit full_song for detailed windows up to 120s. source=mix: one timeline-aligned waveform/spectrogram sheet with estimated static levels (LUFS/RMS/peak), Audio-only rows exclude FX and buses. MIDI tracks use temporary REAPER renders when stopped; inspect output_state per window. All tracks or track_refs / folder_ref descendants. page from 1, page_size 1–12 (6 default). media_explorer: query library with query and cursor, or one file_ref from search. Only on explicit user request for that file: preview=true plays locally, listen=true sends up to 3s to configured listening model with listening_question. Plots show seconds and elapsed beats (quarter notes); pass bpm for source tempo, otherwise project tempo reference. mix/library start_seconds/end_seconds default 0–10, max 120s; audio_plot=false for numbers only. Existing sources: file (file_path), take (take_ref, project seconds), recent_master/midi_playback (seconds, offset_seconds) support audio_plot=true; items/track measure selected Items or item_refs via Core.",
    parameters: s.dspAnalysis,
    execute: executeDspAnalysis,
  });
  pi.registerTool({
    name: TOOL_NAMES.silentExport,
    label: "静默导出音频",
    description: "将当前工程中明确指定的轨道、项目范围或绑定目标静默导出为托管 WAV；不打开 REAPER Render 窗口，不切换或保存工程。适合 Agent 在分析前获取真实插件输出。",
    parameters: s.silentExport,
    execute: executeSilentExport,
  });
  pi.registerTool({
    name: TOOL_NAMES.findMedia,
    label: "定位工程媒体",
    description: "Find audio/video dropped directly into REAPER. Active file Takes, selected Items first on first page; project seconds, track, path and take_ref for capture_video_frames or analyze_dsp. Optional query matches filename or Take name. Continue with next_cursor even for empty pages; deduplicate by item_ref. Timeline order does not imply import order.",
    parameters: {
      type: "object", additionalProperties: false,
      properties: {
        query: { type: "string", maxLength: 512 },
        kind: { type: "string", enum: ["all", "audio", "video"] },
        cursor: { type: "integer", minimum: 0 },
      },
    },
    execute: executeFindMedia,
  });
  pi.registerTool({
    name: TOOL_NAMES.videoFrames,
    label: "OpenReaper Video Frames",
    description: "Read video directly from a REAPER Take or current attachment. By default, if native video analysis is unavailable, sample 10 frames across the clip and return one timestamp-mapped contact sheet. To inspect a short event, pass start_seconds/end_seconds and sample_count (1–20); for a Take these are project timeline seconds unless time_base=source. Use analysis=frames to force frame inspection. layout=sheet returns one compact overview, separate returns full-size sampled frames, and sheet_with_details returns the overview plus full-size frames chosen by 1-based detail_indices (up to 4). dense: 100 cells per sheet (up to 144), interval_seconds for paging. audio_plot adds waveform and spectrum.",
    parameters: s.videoFrames,
    execute: executeCaptureVideoFrames,
  });
  registerStudioWebTools(pi);

  // Pi built-ins intentionally run as the current macOS user. Studio exposes
  // three explicit policies; workspace mode is a path gate plus no shell,
  // while ask mode confirms changes and unknown operations in the panel.
  if (typeof pi.on === "function" && typeof pi.getAllTools === "function" && typeof pi.setActiveTools === "function") {
    const agentDir = process.env.PI_CODING_AGENT_DIR;
    const workspaceRoot = await realpath(process.cwd()).catch(() => path.resolve(process.cwd()));
    const fileTools = new Set(["read", "edit", "write", "grep", "find", "ls"]);
    const safeAskTools = new Set([
      "read", "grep", "find", "ls", "search", "fetch",
      TOOL_NAMES.ping, TOOL_NAMES.getState, TOOL_NAMES.listTemplates,
      TOOL_NAMES.listRecipes, TOOL_NAMES.findMedia, TOOL_NAMES.videoFrames,
      TOOL_NAMES.dspAnalysis,
      // Proposals are inert until the panel confirms the exact selected edits.
      "openreaper_propose_edit",
    ]);
    async function readOnlyCall({ toolName, input }) {
      if (safeAskTools.has(toolName)) return true;
      const id = input?.id || input?.name;
      if (toolName !== TOOL_NAMES.callTemplate || typeof id !== "string" || !id) return false;
      // Consult the same local registry as executeCallTemplate. A name or a
      // caller-supplied risk field cannot establish that an operation is a read.
      try {
        const { kernel, registry } = await getBridgeClient();
        if (kernel.mode !== "practical") return registry.get(id)?.risk === "read";
        const catalog = await kernel.listTemplates({ ids: [id] });
        const row = catalog.result?.templates?.find(t => t.id === id);
        return catalog.ok && row?.risk === "read" && !row.needs_confirmation;
      } catch {
        return false;
      }
    }
    const safeWorkspacePath = async (raw) => {
      if (typeof raw !== "string" || !raw.trim()) return false;
      const target = path.resolve(workspaceRoot, raw);
      if (target !== workspaceRoot && !target.startsWith(workspaceRoot + path.sep)) return false;
      let probe = target;
      while (true) {
        try {
          const actual = await realpath(probe);
          return actual === workspaceRoot || actual.startsWith(workspaceRoot + path.sep);
        } catch (error) {
          if (error?.code !== "ENOENT" && error?.code !== "ENOTDIR") return false;
          const parent = path.dirname(probe);
          if (parent === probe) return false;
          probe = parent;
        }
      }
    };
    const getMode = async () => {
      if (!agentDir) return "full";
      try {
        const settings = JSON.parse(await readFile(path.join(agentDir, "settings.json"), "utf8"));
        return ["full", "workspace", "ask"].includes(settings.openreaperPermissionMode)
          ? settings.openreaperPermissionMode : "full";
      } catch { return "full"; }
    };
    const activateTools = async () => {
      const all = pi.getAllTools().map((tool) => tool.name);
      const mode = await getMode();
      pi.setActiveTools(mode === "workspace" ? all.filter((name) => name !== "bash") : all);
    };
    // Pi action methods become available only after the extension is bound.
    pi.on("session_start", async () => {
      await activateTools();
      const names = (pi.getActiveTools?.() ?? pi.getAllTools().map(t => t.name));
      const report = inspectOpenReaperToolRegistration(names, {studioScope:hasStudioScope});
      if (!report.ok) console.warn("[OpenReaper] missing tools: " + report.missing.join(", "));
    });
    pi.on("turn_start", activateTools);
    pi.on("tool_call", async (event, ctx) => {
      const mode = await getMode();
      // Action confirmation lives in REAPER, after resolving the real command name.
      if (event.toolName === searchActions || event.toolName === runAction || event.toolName === themeTool || event.toolName === forgeTool) return;
      if (mode === "full") return;
      if (mode === "ask" && await readOnlyCall(event)) return;
      if (mode === "workspace") {
        if (event.toolName === "bash") return { block: true, reason: "工作区模式禁用 Shell；如需完整本机访问，请在设置切换权限模式。" };
        if (event.toolName===TOOL_NAMES.callTemplate) {
          const refs=event.input?.refs;
          for (const file of [refs?.source_file_ref,...(Array.isArray(refs?.source_file_refs)?refs.source_file_refs:[])]) {
            const ref=typeof file==="string"?file:file?.ref;
            if (/^file:path:.*\.midi?$/i.test(ref) && !(await safeWorkspacePath(ref.slice(10)))) {
              return {block:true,reason:"工作区模式只能从 Studio 工作区导入 MIDI。"};
            }
          }
        }
        if (fileTools.has(event.toolName)) {
          const target = event.input?.path;
          if (target !== undefined && !(await safeWorkspacePath(target))) {
            return { block: true, reason: "工作区模式只允许访问 Studio 工作区内的文件。" };
          }
        }
        return;
      }
      const detail = JSON.stringify(event.input ?? {}).slice(0, 420);
      const allowed = await ctx.ui.confirm("允许 Agent 调用工具？", `${event.toolName}\n${detail}`);
      if (!allowed) return { block: true, reason: "用户拒绝了这次工具调用。" };
    });
  }
}

export default createOpenReaperExtension;
