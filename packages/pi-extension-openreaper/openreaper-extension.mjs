/**
 * Native OpenReaper Studio tools for private Pi (`registerTool`).
 *
 * Loaded with `pi --no-builtin-tools --no-extensions --extension <this file>`.
 * Talks to the REAPER Bridge via the kernel file queue — not MCP stdio,
 * not mcp.json.
 *
 * Permissions: may read other .rpp; may create projects / import-place audio;
 * MUST NOT rename or move original audio asset files.
 */

import {
  TOOL_NAMES,
  executePing,
  executeGetState,
  executeListTemplates,
  executeListRecipes,
  executeCallTemplate,
  executeCaptureVideoFrames,
  proposeEdit,
  requestUndo,
} from "./tools.mjs";

export { TOOL_NAMES };
export const OPENREAPER_PING_TOOL_NAME = TOOL_NAMES.ping;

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
  };
}

export async function createOpenReaperExtension(pi) {
  const s = await schemas();
  pi.registerTool({
    name: TOOL_NAMES.ping,
    label: "OpenReaper Ping",
    description:
      "Ping the OpenReaper Bridge inside REAPER (file queue). Fails clearly if REAPER/Bridge is down. Not MCP stdio.",
    parameters: s.ping,
    execute: executePing,
  });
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
      "Run any registered OpenReaper Core template against the current REAPER project. Templates include reads, imports, editing, MIDI, FX, routing, automation, analysis, and rendering; use the exact id and schema from openreaper_list_templates. Studio binds calls to the current project. Original source audio files are never renamed, moved, or deleted. Use template.analysis.listen_recent_audio only when the user asks to hear recent Master audio. Audio service errors do not mean the REAPER Bridge is down.",
    parameters: s.callTemplate,
    execute: executeCallTemplate,
  });
  pi.registerTool({
    name: TOOL_NAMES.videoFrames,
    label: "OpenReaper Video Frames",
    description: "Vision only. Read 1–4 JPEG frames in memory. Use take_ref from the selected clip or read_item_summary with project seconds, or attachment_path from this message with source seconds. Requires FFmpeg.",
    parameters: {
      type: "object", additionalProperties: false,
      properties: {
        attachment_path: { type:"string", maxLength:4096 },
        time_base: { type:"string", enum:["timeline","source"] },
        take_ref: { type: "string", description:"Use empty string for attachments.", maxLength: 512 },
        times_seconds: { type: "array", items: { type: "number", minimum: 0, maximum: 86400 }, minItems: 1, maxItems: 4 },
      },
    },
    execute: executeCaptureVideoFrames,
  });
}

export default createOpenReaperExtension;
