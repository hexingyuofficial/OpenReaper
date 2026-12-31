#!/usr/bin/env node

import path from "node:path";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import {
  Alpha3_2C1CallContextError,
  createAlpha3_2C1CallContextManager,
} from "./alpha3-2c1-call-context-v1.mjs";
import {
  composeAlpha3_2B3RuntimeDoctorReadiness,
} from "./alpha3-2b3-runtime-doctor-readiness-v1.mjs";
import {
  openAlpha3_2DProjectIndexRuntime,
} from "./alpha3-2d-project-index-runtime-v1.mjs";
import {
  CALL_TEMPLATE_INTERNAL_RECIPE_UNDO,
  CALL_TEMPLATE_INTERNAL_DISPATCH_TIMEOUT,
  CALL_TEMPLATE_RUNTIME_CURRENT_PRODUCT_LIVE_TEMPLATE_IDS,
  createCallTemplateRuntime,
} from "./call-template-runtime-v1.mjs";
import { createDiscoveryCatalog } from "./discovery-menu-v1.mjs";
import { createGetStateArtifactRuntime } from "./get-state-runtime-v1.mjs";
import { createAudioBatchArtifactWriter } from "./audio-batch-artifact-writer-v1.mjs";
import {
  createLiveBridgeExecutorFromEnv,
  LIVE_BRIDGE_LIVENESS_STATUS,
} from "./live-bridge-executor-v1.mjs";
import {
  attachAlpha3_3B1AgentContextProductMetadata,
} from "./alpha3-3-b1-agent-context-macro-guide-v1.mjs";
import {
  createAlpha34BDiscoveryManualProjection,
  createAlpha345OfficialRecipeManual,
} from "./alpha3-4-b-discovery-manual-v1.mjs";
import {
  createOpenReaperMcpInitializationInstructions,
  OPENREAPER_PUBLIC_TOOL_IDS,
} from "./openreaper-agent-start-here-v1.mjs";
import {
  executableRevisionDiscoveryProjection,
  hashExecutableRecipeContent,
  normalizeExecutableRecipeTargetSet,
} from "../../core/src/executable-recipe-contract-v1.mjs";
import { createExecutableRecipeProductCatalog } from "./executable-recipe-product-catalog-v1.mjs";
import {
  CALL_RECIPE_CHECKPOINT_PROOF_CONTRACT,
  createAuthoritativeRuntimeFactsProvider,
  createCallRecipeRuntime,
} from "./call-recipe-runtime-v1.mjs";
import {
  FOUNDATION_BRIDGE_CONTRACT,
  normalizeFoundationBridgeRequest,
  validateFoundationBridgeResult,
} from "../../core/src/foundation-bridge-v1.mjs";
import { EXECUTION_DEADLINE_MAX_MS } from "../../core/src/execution-deadline-v1.mjs";
import {
  createExecutableRecipeRevisionStore,
} from "../../core/src/executable-recipe-revision-store-v1.mjs";
import { restartOpenReaperBridge } from "./bridge-restart-v1.mjs";
import {
  ALPHA3_45_OFFICIAL_EXECUTABLE_RECIPE_IDS,
  createAlpha345CombinedExecutableRecipeStore,
  seedAlpha345OfficialExecutableRecipeRevisions,
} from "./alpha3-45-official-executable-recipes-v1.mjs";

const PACKAGE_METADATA_PATH = process.env.OPENREAPER_MCP_PACKAGE_ROOT
  ? path.join(process.env.OPENREAPER_MCP_PACKAGE_ROOT, "package.json")
  : path.join(path.dirname(fileURLToPath(import.meta.url)), "../../../package.json");
const PACKAGE_METADATA = JSON.parse(readFileSync(PACKAGE_METADATA_PATH, "utf8"));
const KERNEL = "openreaper-mcp kernel";
const VERSION = PACKAGE_METADATA.version;
const TOOL_SURFACE = OPENREAPER_PUBLIC_TOOL_IDS;
export const CALL_RECIPE_STAGE_BUDGET = Object.freeze({
  max_response_bytes: 65_536,
  max_inline_value_bytes: 8_192,
  max_items: 100,
});
export const CALL_RECIPE_STAGE_DISPATCH_TIMEOUT_MS = 300_000;

async function main() {
  const callContext = createAlpha3_2C1CallContextManager({ env: process.env });
  const liveBridge = createLiveBridgeExecutorFromEnv(process.env);
  const projectIndexBinding = await createConfiguredProjectIndexBinding({
    env: process.env,
    callContext,
  });
  const projectIndexRuntime = projectIndexBinding?.runtime ?? null;
  const artifactRuntime = process.env.OPENREAPER_ARTIFACT_ROOT
    ? createGetStateArtifactRuntime({ artifactRoot: process.env.OPENREAPER_ARTIFACT_ROOT })
    : null;
  const artifactWriter = process.env.OPENREAPER_ARTIFACT_ROOT
    ? createAudioBatchArtifactWriter({ artifactRoot: process.env.OPENREAPER_ARTIFACT_ROOT })
    : null;
  const runtime = createCallTemplateRuntime({
    managedRenderRoot: process.env.OPENREAPER_LIVE_SMOKE_RENDER_ROOT,
    projectIndexRuntime,
    artifactWriter,
    projectIndexArtifactReader: artifactRuntime
      ? ({ artifact_ref }) => artifactRuntime.get_state({
          scope: "artifact",
          artifact_ref,
          view: "payload",
          budget: { max_response_bytes: 1_048_576 },
        })
      : null,
    live: liveBridge.configured
      ? {
          opted_in: true,
          executor: liveBridge.executor,
          executor_config: liveBridge.config,
          allowed_template_ids: CALL_TEMPLATE_RUNTIME_CURRENT_PRODUCT_LIVE_TEMPLATE_IDS,
          evidence: { route: "openreaper_mcp_stdio" },
        }
      : { opted_in: false },
  });
  // call_recipe is always registered; bound store/catalog come from env when configured.
  const callRecipeBinding = createStdioCallRecipeRuntime({
    env: process.env,
    callTemplateRuntime: runtime,
    artifactRuntime,
    callContext,
    liveBridge,
  });
  const boundCallRecipeRuntime = callRecipeBinding?.runtime ?? null;
  const initializationInstructions = createOpenReaperMcpInitializationInstructions({
    package_root: process.env.OPENREAPER_MCP_PACKAGE_ROOT,
  });

  process.stderr.write(
    `[openreaper-mcp] ${KERNEL}\n` +
      `[openreaper-mcp] tools=${TOOL_SURFACE.join(",")}\n` +
      `[openreaper-mcp] live_bridge_configured=${liveBridge.configured}\n` +
      `[openreaper-mcp] project_index=${projectIndexRuntime?.status?.().lifecycle ?? "not_configured"}\n`,
  );

  const server = new McpServer({
    name: "openreaper",
    version: VERSION,
  }, {
    instructions: initializationInstructions,
  });

  server.tool(
    "ping",
    "Diagnose MCP and Bridge connectivity. Returns Bridge identity, readiness, and the safest next step.",
    {},
    async () => {
      let authoritativeIdentity;
      let authoritative;
      try {
        authoritative = await resolveAuthoritativeBridgeIdentity({
          callContext,
          liveBridge,
          returnProbe: true,
        });
        authoritativeIdentity = authoritative.identity;
        await projectIndexBinding?.activate(authoritativeIdentity);
      } catch (error) {
        if (!(error instanceof Alpha3_2C1CallContextError)) throw error;
        return jsonToolResult({
          ok: false,
          contract: "openreaper.ping.v1",
          error: {
            source: "stdio_context",
            code: error.code,
            message: error.message,
            recoverable: true,
            details: error.details,
          },
        }, true);
      }
      return callContext.runWithIdentity(authoritativeIdentity, async () => {
        const runtimeReadiness = await composeAlpha3_2B3RuntimeDoctorReadiness({
          liveBridge,
          rawProbe: authoritative.probe,
          env: {
            ...process.env,
            OPENREAPER_LIVE_BRIDGE_OWNER: authoritativeIdentity.owner,
            OPENREAPER_LIVE_BRIDGE_GENERATION: String(authoritativeIdentity.generation),
          },
        });
        return jsonToolResult({
        ok: true,
        product: "OpenReaper",
        version: VERSION,
        tools: [...TOOL_SURFACE],
        runtime_readiness: compactRuntimeReadiness(runtimeReadiness),
        live_bridge: runtimeReadiness.bridge,
        authoritative_bridge_identity: authoritativeIdentity,
        project_index: compactProjectIndexStatus(projectIndexRuntime?.status?.()),
        next_action: pingNextAction(runtimeReadiness.bridge),
        });
      });
    },
  );

  server.tool(
    "restart_bridge",
    "Recover the local OpenReaper Bridge when ping reports it is unavailable. This may start the installed OpenReaper runtime/REAPER process. It is safe to call when already healthy and confirms recovery with a fresh Bridge heartbeat.",
    {},
    async () => {
      const result = await restartOpenReaperBridge({ env: process.env });
      return jsonToolResult(result, result?.ok === false);
    },
  );

  server.tool(
    "list_templates",
    "Discover executable Macros or exact Template manuals. Expand one exact id before execution; check its capability and safety constraints.",
    {
      surface: z.enum(["executable", "catalog"]).optional(),
      ids: z.array(z.string()).optional(),
      fields: z.array(z.string()).optional(),
      query: z.string().optional(),
      tags: z.array(z.string()).optional(),
      pack: z.string().optional(),
      lifecycle: z.string().optional(),
      risk: z.string().optional(),
      entity_kind: z.string().optional(),
      limit: z.number().int().positive().optional(),
      cursor: z.string().optional().nullable(),
    },
    async (request) => jsonToolResult(compactPublicTemplateDiscoveryResponse(
      attachExecutableRecipeDependencyFacts(
        runtime.list_templates(request ?? {}),
        callRecipeBinding?.catalog,
        request?.ids,
      ),
    )),
  );

  server.tool(
    "list_recipes",
    "Discover or inspect saved Recipes by exact id. Runs use the complete stored revision identity.",
    {
      ids: z.array(z.string()).optional(),
      fields: z.array(z.string()).optional(),
      query: z.string().optional(),
      tags: z.array(z.string()).optional(),
      pack: z.string().optional(),
      lifecycle: z.string().optional(),
      risk: z.string().optional(),
      limit: z.number().int().positive().optional(),
      cursor: z.string().optional().nullable(),
    },
    async (request) => {
      try {
        const loaded = loadStdioExecutableRecipeDiscovery(callRecipeBinding);
        const recipeDiscovery = createDiscoveryCatalog({ recipes: loaded.recipes });
        const response = attachAlpha3_3B1AgentContextProductMetadata(
          recipeDiscovery.list_recipes(request ?? {}),
        );
        const manual = createAlpha34BDiscoveryManualProjection({
          query: request?.query ?? null,
          requested_recipe_ids: request?.ids ?? [],
        });
        return jsonToolResult({
          ...response,
          unavailable_revision_count: loaded.unavailable_revision_count,
          unavailable_revisions: loaded.unavailable_revisions,
          unavailable_revisions_truncated: loaded.unavailable_revisions_truncated,
          product_surface: {
            ...(response.product_surface ?? {}),
            recipe_productization: manual.recipe_productization,
            direct_template_fallback: manual.direct_template_fallback,
          },
        });
      } catch (error) {
        return jsonToolResult({
          ok: false,
          contract: "discovery.menu.v1",
          error: {
            code: "RECIPE_DISCOVERY_UNAVAILABLE",
            message: error?.message ?? "Saved executable recipe discovery failed.",
            recoverable: true,
          },
        }, true);
      }
    },
  );

  server.tool(
    "call_template",
    "Execute one accepted Template or executable Macro. Check capability first; never replay a write when its previous outcome is unknown.",
    {
      id: z.string().optional(),
      name: z.string().optional(),
      input: z.record(z.unknown()).optional(),
      params: z.record(z.unknown()).optional(),
      refs: z.union([z.array(z.unknown()), z.record(z.unknown())]).optional(),
      context: z.record(z.unknown()).optional(),
      budget: z.record(z.unknown()).optional(),
      idempotency_key: z.string().optional(),
      deadline_ms: z.number().int().positive().max(EXECUTION_DEADLINE_MAX_MS).optional(),
    },
    async (request, extra) => {
      try {
        const called = await callTemplateWithAuthoritativeIdentity({
          request: request ?? {},
          signal: extra?.signal,
          callContext,
          runtime,
          liveBridge,
          projectIndexBinding,
        });
        const audio = request?.id === "template.analysis.listen_recent_audio"
          ? called?.result?.audio_content
          : null;
        if (audio?.format === "wav" && typeof audio.data === "string") {
          let analysis = null;
          if (request?.input?.analysis === "ai") {
            analysis = await analyzeRecentAudioWithConfiguredService(audio.data);
          }
          return recentAudioToolResult(called, analysis);
        }
        return jsonToolResult(called, !called?.ok && isHardToolError(called));
      } catch (error) {
        if (!(error instanceof Alpha3_2C1CallContextError)) throw error;
        return jsonToolResult(callContextErrorResult(request, error), true);
      }
    },
  );

  server.tool(
    "get_state",
    `Read bounded OpenReaper state. Alpha package supports artifact reads when OPENREAPER_ARTIFACT_ROOT is configured. Use cursor/budget recovery and artifact get_state when public responses truncate; see docs/AGENT_START_HERE.md.`,
    {
      scope: z.string().optional(),
      artifact_ref: z.string().optional(),
      view: z.enum(["summary", "payload"]).optional(),
      budget: z.record(z.unknown()).optional(),
    },
    async (request) => {
      if (request?.scope === "artifact" && artifactRuntime) {
        return jsonToolResult(await artifactRuntime.get_state(request));
      }
      return jsonToolResult({
        ok: false,
        contract: "get_state.runtime.v1",
        error: {
          code: request?.scope === "artifact"
            ? "ARTIFACT_ROOT_NOT_CONFIGURED"
            : "SCOPE_NOT_BOUND_IN_ALPHA_STDIO",
          message: request?.scope === "artifact"
            ? "Artifact reads require OPENREAPER_ARTIFACT_ROOT in the MCP server environment."
            : "This alpha stdio server reserves get_state for bounded artifact reads; inspect live project state with executable macro.project.inspect or macro.project.query through call_template.",
          recoverable: true,
        },
        user_reminder: "Use call_template with macro.project.inspect or macro.project.query for live project state; use get_state with scope=artifact only for artifact refs. Truncation is not knowledge loss: follow cursor/budget/artifact recovery in docs/AGENT_START_HERE.md.",
      }, true);
    },
  );

  server.tool(
    "call_recipe",
    "Validate, manage, run, or resume a saved Recipe revision. Runs require complete stored identity; evidence pages are bounded.",
    {
      operation: z.enum([
        "validate",
        "save",
        "list",
        "get",
        "delete",
        "run",
        "resume",
      ]),
      draft: z.record(z.unknown()).optional(),
      revision: z.union([
        z.number().int().positive(),
        z.record(z.unknown()),
      ]).optional(),
      input: z.record(z.unknown()).optional(),
      inputs: z.record(z.unknown()).optional(),
      filter: z.record(z.unknown()).optional(),
      recipe_id: z.string().optional(),
      version: z.string().optional(),
      revision_number: z.number().int().positive().optional(),
      content_hash: z.string().optional(),
      validation_result_id: z.string().optional(),
      identity: z.record(z.unknown()).optional(),
      confirm: z.boolean().optional(),
      confirmation: z.boolean().optional(),
      run_id: z.string().optional(),
      checkpoint_id: z.string().optional(),
      evidence_ref: z.string().optional(),
      limit: z.number().int().positive().optional(),
      cursor: z.string().optional().nullable(),
      budget: z.record(z.unknown()).optional(),
      deadline_ms: z.number().int().positive().max(EXECUTION_DEADLINE_MAX_MS).optional(),
      relative_path: z.string().optional(),
      saved_at: z.string().optional(),
    },
    async (request, extra) => {
      if (!boundCallRecipeRuntime) {
        return jsonToolResult({
          ok: false,
          contract: "call_recipe.runtime.v1",
          operation: request?.operation ?? null,
          error: {
            code: "STORE_ERROR",
            message: "call_recipe requires a bound executable recipe store (OPENREAPER_EXECUTABLE_RECIPE_ROOT + catalog).",
            recoverable: true,
          },
        }, true);
      }
      const liveOperation = request?.operation === "run" || request?.operation === "resume";
      const authoritativeIdentity = liveOperation
        ? await resolveAuthoritativeBridgeIdentity({ callContext, liveBridge })
        : null;
      if (authoritativeIdentity) await projectIndexBinding?.activate(authoritativeIdentity);
      const result = liveOperation
        ? await callContext.runWithIdentity(
            authoritativeIdentity,
            () => boundCallRecipeRuntime.call_recipe(request ?? {}, { signal: extra?.signal }),
          )
        : await boundCallRecipeRuntime.call_recipe(request ?? {}, { signal: extra?.signal });
      return jsonToolResult(result, result?.ok === false);
    },
  );

  const transport = new StdioServerTransport();
  const previousOnClose = transport.onclose;
  transport.onclose = () => {
    try { projectIndexBinding?.close?.(); } catch {}
    previousOnClose?.();
  };
  process.once("beforeExit", () => {
    try { projectIndexBinding?.close?.(); } catch {}
  });
  await server.connect(transport);
  process.stderr.write("[openreaper-mcp] stdio server ready\n");
}

export function recentAudioToolResult(called, audioAnalysis = null) {
  const audio = called?.result?.audio_content;
  if (audio?.format !== "wav" || typeof audio.data !== "string") return null;
  const publicResult = structuredClone(called);
  delete publicResult.result.audio_content;
  if (audioAnalysis !== null) publicResult.audio_analysis = audioAnalysis;
  return {
    content: [
      { type: "text", text: `${JSON.stringify(publicResult)}\n` },
      { type: "audio", data: audio.data, mimeType: "audio/wav" },
    ],
  };
}

async function analyzeRecentAudioWithConfiguredService(wavBase64) {
  const apiKey = process.env.OPENREAPER_AUDIO_ANALYSIS_API_KEY;
  if (!apiKey) {
    return {
      ok: false,
      code: "AUDIO_ANALYSIS_NOT_CONFIGURED",
      message: "Set OPENREAPER_AUDIO_ANALYSIS_API_KEY to enable optional remote audio understanding; the clip was not sent.",
    };
  }
  const endpoint = process.env.OPENREAPER_AUDIO_ANALYSIS_ENDPOINT ?? "https://api.openai.com/v1/chat/completions";
  const model = process.env.OPENREAPER_AUDIO_ANALYSIS_MODEL ?? "gpt-4o-audio-preview";
  let response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({
        model,
        messages: [{
          role: "user",
          content: [
            { type: "text", text: "Listen to this short stereo excerpt from a REAPER Master mix. Give concise musical/audio feedback: balance, tone, dynamics, stereo image, artifacts, and one useful next step. State uncertainty; do not infer genre or intent without evidence." },
            { type: "input_audio", input_audio: { data: wavBase64, format: "wav" } },
          ],
        }],
      }),
      signal: AbortSignal.timeout(30_000),
    });
  } catch (error) {
    return { ok: false, code: "AUDIO_ANALYSIS_REQUEST_FAILED", message: String(error?.message ?? error).slice(0, 240) };
  }
  if (!response.ok) {
    return { ok: false, code: "AUDIO_ANALYSIS_SERVICE_ERROR", status: response.status, message: (await response.text()).slice(0, 400) };
  }
  let payload;
  try {
    payload = await response.json();
  } catch (error) {
    return { ok: false, code: "AUDIO_ANALYSIS_RESPONSE_INVALID", message: String(error?.message ?? error).slice(0, 240) };
  }
  const text = typeof payload.choices?.[0]?.message?.content === "string"
    ? payload.choices[0].message.content
    : "";
  return { ok: text.length > 0, model, feedback: text || null };
}

export function attachExecutableRecipeDependencyFacts(response, catalog, requestedIds = []) {
  if (!response || !catalog || !Array.isArray(requestedIds) || requestedIds.length === 0) return response;
  const guide = response.product_surface?.agent_context_macro_guide;
  const expansions = guide?.requested_expansions?.items;
  if (!Array.isArray(expansions)) return response;
  return {
    ...response,
    product_surface: {
      ...response.product_surface,
      agent_context_macro_guide: {
        ...guide,
        requested_expansions: {
          ...guide.requested_expansions,
          items: expansions.map((entry) => {
            const dependency = catalog.getMacro?.(entry.id);
            return dependency ? {
              ...entry,
              executable_recipe_dependency: {
                kind: "macro",
                id: dependency.id,
                version: dependency.version,
                risk: dependency.risk,
                descriptor_hash: dependency.descriptor_hash,
                capabilities: [...dependency.capabilities],
              },
            } : entry;
          }),
        },
      },
    },
  };
}

const PUBLIC_TEMPLATE_PRODUCT_SURFACE_KEYS = Object.freeze([
  "contract",
  "surface",
  "detail_level",
  "expanded_via",
  "agent_context_macro_guide",
  "macro_first_routing",
  "fast_path_calls",
  "item_schema",
  "workflow_rhythm",
  "startup_preflight",
  "blocker_guidance",
]);

export function compactPublicTemplateDiscoveryResponse(response) {
  if (!response || typeof response !== "object" || Array.isArray(response)) return response;
  const surface = response.product_surface;
  if (!surface || typeof surface !== "object" || Array.isArray(surface)) return response;

  const productSurface = {};
  for (const key of PUBLIC_TEMPLATE_PRODUCT_SURFACE_KEYS) {
    if (Object.hasOwn(surface, key)) productSurface[key] = surface[key];
  }
  productSurface.projection = "agent_compact_v1";
  if (isNamesOnlyDiscovery(response)) {
    return {
      ...response,
      items: Array.isArray(response.items)
        ? response.items.map((item) => pickNameFields(item))
        : response.items,
      product_surface: {
        contract: surface.contract,
        surface: surface.surface,
        detail_level: "names_only",
        projection: "agent_names_v1",
      },
    };
  }
  productSurface.expanded_detail_fields = response.mode === "ids"
    ? ["agent_context_macro_guide.requested_expansions"]
    : [];

  if (surface.agent_context_macro_guide) {
    productSurface.agent_context_macro_guide = response.mode === "ids"
      ? compactExactMacroGuide(surface.agent_context_macro_guide)
      : compactMenuMacroGuide(surface.agent_context_macro_guide);
  }

  return {
    ...response,
    product_surface: productSurface,
  };
}

function pickNameFields(item) {
  if (!item || typeof item !== "object" || Array.isArray(item)) return item;
  return Object.fromEntries(["id", "title", "pack", "entity_kind"]
    .filter((field) => Object.hasOwn(item, field))
    .map((field) => [field, item[field]]));
}

function isNamesOnlyDiscovery(response) {
  const fields = response?.applied?.fields;
  if (!Array.isArray(fields) || fields.length === 0) return false;
  return fields.every((field) => ["id", "title", "pack", "entity_kind"].includes(field));
}

function compactMenuMacroGuide(guide) {
  if (!guide || typeof guide !== "object" || Array.isArray(guide)) return guide;
  const menu = guide.macro_menu;
  return {
    contract: guide.contract,
    version: guide.version,
    phase: guide.phase,
    tool_surface: guide.tool_surface,
    macro_menu: menu && typeof menu === "object"
      ? {
        compact: menu.compact,
        flat: menu.flat,
        final_target_count: menu.final_target_count,
        visible_executable_count: menu.visible_executable_count,
        macro_ids: menu.macro_ids,
        rows: Array.isArray(menu.rows)
          ? menu.rows.map((row) => ({
            id: row.id,
            purpose: typeof row.purpose === "string" ? row.purpose.slice(0, 320) : row.purpose,
            risk: row.risk,
            implementation_status: row.implementation_status,
            expand: row.expand,
          }))
          : menu.rows,
      }
      : menu,
    direct_template_fallback: guide.direct_template_fallback,
    safety_boundary: guide.safety_boundary,
  };
}

function compactExactMacroGuide(guide) {
  if (!guide || typeof guide !== "object" || Array.isArray(guide)) return guide;
  const {
    contract,
    version,
    phase,
    tool_surface,
    requested_expansions,
    direct_template_fallback,
    safety_boundary,
  } = guide;
  return {
    contract,
    version,
    phase,
    tool_surface,
    requested_expansions: compactRequestedExpansions(requested_expansions),
    direct_template_fallback,
    safety_boundary,
  };
}

// Exact Macro expansion is an agent manual, not a documentation dump. Keep
// the fields needed to construct a first call and verify its result while
// dropping long rollout, blocker, audit, and repeated policy prose. This
// keeps a few exact expansions within a small model context budget.
function compactRequestedExpansions(expansions) {
  if (!expansions || typeof expansions !== "object" || Array.isArray(expansions)) return expansions;
  return {
    contract: expansions.contract,
    version: expansions.version,
    mode: expansions.mode,
    requested_ids: expansions.requested_ids,
    missing_ids: expansions.missing_ids,
    items: Array.isArray(expansions.items)
      ? expansions.items.map(compactRequestedExpansionItem)
      : expansions.items,
  };
}

function compactRequestedExpansionItem(item) {
  if (!item || typeof item !== "object" || Array.isArray(item)) return item;
  const manual = item.action_manual;
  const firstTry = item.first_try_execution_guide;
  return {
    id: item.id,
    implementation_status: item.implementation_status,
    runnable: item.runnable,
    action_manual: manual && typeof manual === "object"
      ? pickDefined(manual, {
        when_to_use: firstEntries(manual.when_to_use, 3),
        input_shape: manual.input_shape,
        examples: firstEntries(manual.examples, 2),
        dry_run_shape: manual.dry_run_shape,
      })
      : manual,
    first_try_execution_guide: firstTry && typeof firstTry === "object"
      ? pickDefined(firstTry, {
        accepted_modes: firstTry.accepted_modes,
        public_fields: firstTry.public_fields,
        inputs: firstTry.inputs,
        fields: firstTry.fields,
        preview_or_dry_run_mandatory: firstTry.preview_or_dry_run_mandatory,
        selector_or_ref_requirements: firstTry.selector_or_ref_requirements,
        dry_run: firstTry.dry_run,
      })
      : firstTry,
  };
}

function firstEntries(value, limit) {
  return Array.isArray(value) ? value.slice(0, limit) : value;
}

function pickDefined(source, fields) {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
}


export async function createConfiguredProjectIndexBinding({
  env,
  callContext,
  openRuntime = openConfiguredProjectIndexRuntime,
}) {
  const stateRoot = env.OPENREAPER_PROJECT_INDEX_STATE_ROOT;
  if (typeof stateRoot !== "string" || stateRoot === "") return null;
  const initialIdentity = callContext.identity;
  const initial = await openRuntime({
    env,
    identity: initialIdentity,
    logicalSessionFallback: callContext?.contract,
  });
  if (initial?.ok !== true || !initial.adapter) {
    return Object.freeze({
      runtime: initial,
      activate: async () => initial,
      close: (input = {}) => initial?.close?.(input),
    });
  }

  const runtimes = new Map([[bridgeIdentityKey(initialIdentity), initial]]);
  const opening = new Map();
  let closed = false;
  const runtimeForCurrentScope = () => {
    const identity = callContext.currentIdentity();
    const runtime = runtimes.get(bridgeIdentityKey(identity));
    if (!runtime) throw new Error(`Project Index generation ${identity.generation} was not activated for this call.`);
    return runtime;
  };
  const adapterProxy = createIdentityScopedDelegate(() => runtimeForCurrentScope().adapter);
  const runtimeProxy = createIdentityScopedDelegate(runtimeForCurrentScope, {
    adapter: adapterProxy,
  });

  return Object.freeze({
    runtime: runtimeProxy,
    async activate(identity) {
      if (closed) throw new Error("Project Index generation binding is closed.");
      const key = bridgeIdentityKey(identity);
      if (runtimes.has(key)) return runtimes.get(key);
      if (!opening.has(key)) {
        opening.set(key, (async () => {
          const candidate = await openRuntime({
            env,
            identity,
            logicalSessionFallback: callContext?.contract,
          });
          if (candidate?.ok !== true || !candidate.adapter) {
            try { candidate?.close?.(); } catch {}
            const error = new Alpha3_2C1CallContextError(
              "CALL_TEMPLATE_PROJECT_INDEX_GENERATION_ACTIVATION_FAILED",
              "The Project Index could not bind to the authoritative Bridge generation.",
              { owner: identity.owner, generation: identity.generation },
            );
            throw error;
          }
          runtimes.set(key, candidate);
          return candidate;
        })().finally(() => opening.delete(key)));
      }
      return opening.get(key);
    },
    close(input = {}) {
      closed = true;
      const statuses = [];
      for (const runtime of new Set(runtimes.values())) {
        try { statuses.push(runtime.close?.(input)); } catch {}
      }
      runtimes.clear();
      return statuses;
    },
  });
}

async function openConfiguredProjectIndexRuntime({ env, identity, logicalSessionFallback }) {
  const stateRoot = env.OPENREAPER_PROJECT_INDEX_STATE_ROOT;
  const projectPath = typeof env.OPENREAPER_CURRENT_PROJECT_PATH === "string" && env.OPENREAPER_CURRENT_PROJECT_PATH
    ? env.OPENREAPER_CURRENT_PROJECT_PATH
    : undefined;
  const projectRef = projectPath
    ? undefined
    : typeof env.OPENREAPER_CURRENT_PROJECT_REF === "string" && env.OPENREAPER_CURRENT_PROJECT_REF
      ? env.OPENREAPER_CURRENT_PROJECT_REF
      : "project:current";
  return openAlpha3_2DProjectIndexRuntime({
    stateRoot,
    projectPath,
    projectRef,
    bridgeOwner: identity.owner,
    bridgeGeneration: identity.generation,
    logicalSessionKey: env.OPENREAPER_PROJECT_INDEX_LOGICAL_SESSION_KEY
      ?? env.OPENREAPER_MCP_PACKAGE_ROOT
      ?? logicalSessionFallback
      ?? "openreaper-stdio",
    reservedRoots: [
      env.OPENREAPER_LIVE_BRIDGE_TRANSPORT_DIR,
      env.OPENREAPER_ARTIFACT_ROOT,
      env.OPENREAPER_LIVE_SMOKE_RENDER_ROOT,
    ].filter((value) => typeof value === "string" && value !== ""),
  });
}

function bridgeIdentityKey(identity) {
  if (
    !identity
    || typeof identity.owner !== "string"
    || identity.owner === ""
    || !Number.isSafeInteger(identity.generation)
    || identity.generation < 1
  ) {
    throw new Alpha3_2C1CallContextError(
      "CALL_TEMPLATE_BRIDGE_IDENTITY_INVALID",
      "A valid authoritative Bridge identity is required for Project Index activation.",
    );
  }
  return `${identity.owner}\u0000${identity.generation}`;
}

function createIdentityScopedDelegate(resolveTarget, overrides = {}) {
  const methodCache = new Map();
  const hasOverride = (property) => Object.prototype.hasOwnProperty.call(overrides, property);
  return new Proxy({}, {
    get(_target, property) {
      if (hasOverride(property)) return overrides[property];
      const value = resolveTarget()?.[property];
      if (typeof value !== "function") return value;
      if (!methodCache.has(property)) {
        methodCache.set(property, (...args) => {
          const current = resolveTarget();
          return current[property](...args);
        });
      }
      return methodCache.get(property);
    },
    has(_target, property) {
      return hasOverride(property) || property in resolveTarget();
    },
    ownKeys() {
      return [...new Set([...Reflect.ownKeys(resolveTarget()), ...Reflect.ownKeys(overrides)])];
    },
    getOwnPropertyDescriptor(_target, property) {
      if (!hasOverride(property) && !(property in resolveTarget())) return undefined;
      return { configurable: true, enumerable: true };
    },
  });
}

function normalizeCallTemplateToolRequest(request, context) {
  const { name: _name, params: _params, context: _callerContext, ...rest } = request;
  return {
    ...rest,
    id: request.id ?? request.name,
    input: request.input ?? request.params ?? {},
    context,
  };
}

export async function resolveAuthoritativeBridgeIdentity({ callContext, liveBridge, forceFresh = false, returnProbe = false }) {
  const installed = callContext?.identity;
  if (!installed || liveBridge?.configured !== true || typeof liveBridge?.executor?.probeLiveness !== "function") {
    return returnProbe ? Object.freeze({ identity: installed, probe: null }) : installed;
  }
  const probeMethod = forceFresh !== true && typeof liveBridge.executor.probeLeasedLiveness === "function"
    ? liveBridge.executor.probeLeasedLiveness
    : liveBridge.executor.probeLiveness;
  const probe = await probeMethod.call(liveBridge.executor, { expectedOwner: installed.owner });
  if (probe?.status === LIVE_BRIDGE_LIVENESS_STATUS.OWNER_MISMATCH) {
    throw new Alpha3_2C1CallContextError(
      "CALL_TEMPLATE_BRIDGE_OWNER_MISMATCH",
      "The live Bridge owner does not match this OpenReaper installation.",
      { expected: installed.owner, observed: probe?.heartbeat?.observed?.active_owner ?? null },
    );
  }
  const observed = probe?.heartbeat?.observed;
  if (
    probe?.status === LIVE_BRIDGE_LIVENESS_STATUS.READY
    && observed?.active_owner === installed.owner
    && Number.isSafeInteger(observed?.active_generation)
    && observed.active_generation >= 1
  ) {
    const identity = Object.freeze({ owner: observed.active_owner, generation: observed.active_generation });
    return returnProbe ? Object.freeze({ identity, probe }) : identity;
  }
  return returnProbe ? Object.freeze({ identity: installed, probe }) : installed;
}

export async function callTemplateWithAuthoritativeIdentity({ request, signal, callContext, runtime, liveBridge, projectIndexBinding = null }) {
  let attempt = 0;
  while (attempt < 2) {
    const identity = await resolveAuthoritativeBridgeIdentity({
      callContext,
      liveBridge,
      forceFresh: attempt > 0,
    });
    await projectIndexBinding?.activate(identity);
    const called = await callContext.runWithIdentity(identity, async () => {
      const context = callContext.allocate(request?.context);
      const incoming = request?.id === "template.analysis.listen_recent_audio"
        ? {
            ...request,
            budget: {
              ...(request?.budget ?? {}),
              max_response_bytes: Math.max(420_000, request?.budget?.max_response_bytes ?? 0),
              max_inline_value_bytes: Math.max(400_000, request?.budget?.max_inline_value_bytes ?? 0),
            },
          }
        : request ?? {};
      const normalized = normalizeCallTemplateToolRequest(incoming, context);
      return runtime.call_template(normalized, { signal });
    });
    if (attempt === 0 && isZeroWriteGenerationMismatch(called)) {
      attempt += 1;
      continue;
    }
    return called;
  }
  throw new Error("unreachable authoritative Bridge retry state");
}

export function isZeroWriteGenerationMismatch(value) {
  const seen = new Set();
  return visit(value);

  function visit(current) {
    if (!current || typeof current !== "object" || seen.has(current)) return false;
    seen.add(current);
    const children = Object.values(current);
    const directMismatch = children.includes("bridge_generation_mismatch");
    const directZeroWrite = current.zero_write === true;
    if (directMismatch && contains(current, (key, child) => key === "zero_write" && child === true)) return true;
    if (directZeroWrite && contains(current, (_key, child) => child === "bridge_generation_mismatch")) return true;
    return children.some((child) => visit(child));
  }

  function contains(root, predicate) {
    const pending = [root];
    const visited = new Set();
    while (pending.length > 0) {
      const current = pending.pop();
      if (!current || typeof current !== "object" || visited.has(current)) continue;
      visited.add(current);
      for (const [key, child] of Object.entries(current)) {
        if (predicate(key, child)) return true;
        if (child && typeof child === "object") pending.push(child);
      }
    }
    return false;
  }
}

function callContextErrorResult(request, error) {
  return {
    ok: false,
    contract: "call_template.runtime.v1",
    id: typeof request?.id === "string" ? request.id : null,
    error: {
      source: "stdio_context",
      code: error.code,
      message: error.message,
      recoverable: true,
      details: error.details,
    },
  };
}

function jsonToolResult(value, isError = false) {
  return {
    content: [
      {
        type: "text",
        text: `${JSON.stringify(value)}\n`,
      },
    ],
    isError,
  };
}

function pingNextAction(bridge) {
  const steps = {
    bridge_ready: "Bridge is ready; continue with normal discovery and execution.",
    bridge_config_absent: "Install or repair the managed OpenReaper Bridge configuration, then reconnect the MCP server.",
    bridge_transport_absent: "Start REAPER normally and confirm the installed OpenReaper startup hook is present; then run ping again.",
    bridge_action_not_running: "In the existing REAPER instance, run 'OpenReaper: Start MCP bridge', then run ping again. Do not start a duplicate REAPER.",
    bridge_loop_unresponsive: "Read the current project state before retrying any write; if REAPER is responsive, restart only the Bridge in that same instance.",
    owner_generation_mismatch: "Reconnect to the active Bridge generation and read current project state before retrying a write.",
    bridge_probe_input_invalid: "Repair the managed session identity configuration, then reconnect.",
    bridge_heartbeat_invalid: "Check the Bridge heartbeat and its owning REAPER instance; do not replay a write whose result may be unknown.",
    transport_permission_error: "Repair permissions on the managed OpenReaper transport directory, then reconnect.",
  };
  return {
    code: bridge?.diagnosis ?? "bridge_heartbeat_invalid",
    instruction: steps[bridge?.diagnosis] ?? steps.bridge_heartbeat_invalid,
  };
}

function compactProjectIndexStatus(status) {
  if (!status) return { lifecycle: "not_configured", rows_available: false };
  return {
    lifecycle: status.lifecycle ?? "unknown",
    rows_available: status.rows_available === true,
    ...(typeof status.project_ref === "string" ? { project_ref: status.project_ref } : {}),
    ...(typeof status.bridge_owner === "string" ? { bridge_owner: status.bridge_owner } : {}),
    ...(Number.isSafeInteger(status.bridge_generation) ? { bridge_generation: status.bridge_generation } : {}),
  };
}

function compactRuntimeReadiness(readiness) {
  return {
    contract: readiness.contract,
    mcp_reachability: { status: readiness.mcp_reachability.status },
    bridge: {
      status: readiness.bridge.status,
      ready: readiness.bridge.ready === true,
      diagnosis: readiness.bridge.diagnosis,
    },
    render_root: {
      status: readiness.render_root.status,
      ready: readiness.render_root.ready === true,
      configured: readiness.render_root.configured === true,
    },
    request_response: {
      status: readiness.request_response.status,
      ready: readiness.request_response.ready === true,
      template_id: readiness.request_response.template_id,
    },
    safety: {
      read_only: readiness.safety.read_only === true,
      dispatch_performed: readiness.safety.dispatch_performed === true,
      direct_bridge_request_created: readiness.safety.direct_bridge_request_created === true,
      reaper_started: readiness.safety.reaper_started === true,
      render_root_created: readiness.safety.render_root_created === true,
    },
  };
}

function isHardToolError(result) {
  const code = result?.error?.code ?? result?.error_code;
  return code === "CALL_TEMPLATE_RAW_EXECUTION_REJECTED";
}

export function createStdioCallRecipeRuntime({ env, callTemplateRuntime, artifactRuntime, callContext, liveBridge }) {
  const root = typeof env.OPENREAPER_EXECUTABLE_RECIPE_ROOT === "string"
    ? env.OPENREAPER_EXECUTABLE_RECIPE_ROOT.trim()
    : "";
  if (!root) return null;
  let catalog;
  try {
    catalog = createExecutableRecipeProductCatalog();
  } catch {
    return null;
  }
  try {
    const source = env.OPENREAPER_EXECUTABLE_RECIPE_SOURCE || "user";
    const userStore = createExecutableRecipeRevisionStore({
      root,
      source,
      catalog,
      officialRecipeIds: ALPHA3_45_OFFICIAL_EXECUTABLE_RECIPE_IDS,
    });
    const officialRoot = typeof env.OPENREAPER_OFFICIAL_EXECUTABLE_RECIPE_ROOT === "string"
      && env.OPENREAPER_OFFICIAL_EXECUTABLE_RECIPE_ROOT.trim() !== ""
      ? env.OPENREAPER_OFFICIAL_EXECUTABLE_RECIPE_ROOT.trim()
      : `${root}.official`;
    const officialStore = createExecutableRecipeRevisionStore({
      root: officialRoot,
      source: "official",
      catalog,
    });
    if (userStore.root === officialStore.root) return null;
    seedAlpha345OfficialExecutableRecipeRevisions(officialStore, { catalog });
    const store = createAlpha345CombinedExecutableRecipeStore({ userStore, officialStore, catalog });
    const dispatchers = createStdioRecipeDispatchers({
      callTemplateRuntime,
      artifactRuntime,
      callContext,
    });
    const undoController = createStdioRecipeUndoController({ liveBridge, callContext });
    const targetSetHydrators = createStdioRecipeTargetSetHydrators({
      callTemplateRuntime,
      callContext,
    });
    const runtime = createCallRecipeRuntime({
      store,
      catalog,
      dispatchers,
      undoController,
      runHydrator: targetSetHydrators.runHydrator,
      stageInputHydrator: targetSetHydrators.stageInputHydrator,
      runtimeFactsProvider: createAuthoritativeRuntimeFactsProvider({
        catalog,
        projectInventoryProvider: () => readFreshOpenProjectInventory({
          callTemplateRuntime,
          callContext,
        }),
        bridgeLivenessProvider: async () => {
          if (typeof liveBridge?.executor?.probeLiveness !== "function") {
            throw new Error("Live Bridge liveness probe is not configured.");
          }
          return liveBridge.executor.probeLiveness();
        },
        riskGrantProvider: createConfiguredRiskGrantProvider(env),
        checkpointEvidenceProvider: createStoredCheckpointEvidenceProvider({ store, catalog }),
      }),
    });
    return Object.freeze({ runtime, catalog });
  } catch {
    return null;
  }
}

export function createStdioRecipeTargetSetHydrators({ callTemplateRuntime, callContext } = {}) {
  const runHydrator = async (context) => {
    const declarations = context?.revision?.draft?.target_sets;
    if (!Array.isArray(declarations) || declarations.length === 0) {
      return { ok: true, inputs: context?.inputs ?? {}, context: null };
    }
    if (context.operation === "resume" && validRetainedRecipeTargetSets(context.retained, declarations)) {
      return { ok: true, inputs: context.inputs ?? {}, context: context.retained };
    }
    if (typeof callTemplateRuntime?.call_template !== "function" || typeof callContext?.allocate !== "function") {
      return recipeTargetSetFailure("RECIPE_TARGET_SET_RUNTIME_UNAVAILABLE", "Recipe target sets require the live OpenReaper query runtime.");
    }
    const resolvedSets = [];
    for (const declaration of declarations) {
      const normalized = normalizeExecutableRecipeTargetSet(declaration);
      if (!normalized.ok) {
        return recipeTargetSetFailure("RECIPE_TARGET_SET_INVALID", normalized.errors.join(" "), { target_set_id: declaration?.id ?? null });
      }
      if (normalized.binding.domain === "time_range") {
        return recipeTargetSetFailure(
          "RECIPE_TARGET_SET_DOMAIN_CONSTRAINT_ONLY",
          "time_range is a constraint source, not a Recipe object target set; bind it through an item, Take, or Automation target constraint.",
          { target_set_id: normalized.id, domain: normalized.binding.domain },
        );
      }
      const queryEntity = ["envelopes", "automation_items", "points"].includes(normalized.binding.domain)
        ? "automation"
        : normalized.binding.domain;
      const query = await callTemplateRuntime.call_template({
        id: "macro.project.query",
        input: {
          entity: queryEntity,
          target_binding: normalized.binding,
          limit: 100,
        },
        context: callContext.allocate(),
        budget: CALL_RECIPE_STAGE_BUDGET,
      });
      const targetSet = query?.result?.data?.target_set;
      const memberRefs = query?.result?.canonical_refs;
      if (query?.ok !== true || !isRecipeResolvedTargetSet(targetSet, memberRefs, normalized.binding.domain)) {
        return recipeTargetSetFailure(
          query?.error?.code ?? "RECIPE_TARGET_SET_RESOLVE_FAILED",
          query?.error?.message ?? `Recipe target set ${normalized.id} could not be resolved completely before Undo.`,
          { target_set_id: normalized.id, zero_write: true },
        );
      }
      resolvedSets.push({
        id: normalized.id,
        domain: normalized.binding.domain,
        count: memberRefs.length,
        member_refs: memberRefs,
        fingerprint: targetSet.fingerprint,
        explicit_binding: {
          bind_at: "execution",
          domain: normalized.binding.domain,
          selector: "explicit_refs",
          refs: memberRefs,
          aggregation: normalized.binding.aggregation,
          cardinality: { minimum: memberRefs.length, maximum: memberRefs.length },
        },
      });
    }
    return {
      ok: true,
      inputs: context.inputs ?? {},
      context: {
        contract: "call_recipe.target_sets.v1",
        resolved_at: "run_start",
        target_sets: resolvedSets,
      },
    };
  };

  const stageInputHydrator = async (context) => {
    const targetSetId = context?.stage?.target_set_id;
    if (typeof targetSetId !== "string") {
      return { ok: true, inputs: context?.inputs ?? {}, refs: context?.refs ?? null };
    }
    const targetSet = context?.run_hydration?.target_sets?.find((row) => row?.id === targetSetId);
    if (!targetSet || !isRecipeResolvedTargetSet(targetSet, targetSet.member_refs, targetSet.domain)) {
      return recipeTargetSetFailure("RECIPE_TARGET_SET_RETAINED_INVALID", `Recipe stage ${context.stage.id} has no valid frozen target set ${targetSetId}.`, { stage_id: context.stage.id, target_set_id: targetSetId });
    }
    if (Object.hasOwn(context.inputs ?? {}, "target_binding")) {
      return recipeTargetSetFailure("RECIPE_TARGET_SET_INPUT_CONFLICT", `Recipe stage ${context.stage.id} cannot bind both target_set_id and an input target_binding.`, { stage_id: context.stage.id, target_set_id: targetSetId });
    }
    return {
      ok: true,
      inputs: { ...(context.inputs ?? {}), target_binding: targetSet.explicit_binding },
      refs: context.refs ?? null,
    };
  };

  return Object.freeze({ runHydrator, stageInputHydrator });
}

function validRetainedRecipeTargetSets(retained, declarations) {
  if (retained?.contract !== "call_recipe.target_sets.v1" || !Array.isArray(retained.target_sets)) return false;
  if (retained.target_sets.length !== declarations.length) return false;
  const ids = new Set(declarations.map((row) => row.id));
  return retained.target_sets.every((row) => ids.has(row.id) && isRecipeResolvedTargetSet(row, row.member_refs, row.domain));
}

function isRecipeResolvedTargetSet(targetSet, memberRefs, domain) {
  if (!targetSet || typeof targetSet.fingerprint !== "string" || !targetSet.fingerprint.startsWith("target-set:")) return false;
  if (!Array.isArray(memberRefs) || memberRefs.length < 1 || memberRefs.length > 100 || new Set(memberRefs).size !== memberRefs.length) return false;
  if (domain === "items") return memberRefs.every((ref) => typeof ref === "string" && ref.startsWith("item:"));
  if (domain === "tracks") return memberRefs.every((ref) => typeof ref === "string" && ref.startsWith("track:"));
  if (domain === "takes") return memberRefs.every((ref) => typeof ref === "string" && ref.startsWith("take:"));
  if (domain === "envelopes") return memberRefs.every((ref) => typeof ref === "string" && ref.startsWith("envelope:"));
  if (domain === "automation_items") return memberRefs.every((ref) => typeof ref === "string" && ref.startsWith("automation-item:"));
  if (domain === "points") return memberRefs.every((ref) => typeof ref === "string" && ref.startsWith("automation-point:"));
  return false;
}

function recipeTargetSetFailure(code, message, details = {}) {
  return {
    ok: false,
    message,
    details: { code, zero_write: true, ...details },
  };
}

function createStdioRecipeDispatchers({ callTemplateRuntime, artifactRuntime, callContext }) {
  const callTemplateStage = async ({ stage, inputs, refs, recipe_undo, signal, deadline, performance }) => {
    if (typeof callTemplateRuntime?.call_template !== "function" || typeof callContext?.allocate !== "function") {
      throw new Error("Recipe Macro/Template stage runtime is not configured.");
    }
    const request = {
      id: stage.dependency?.id,
      input: inputs,
      ...(refs == null ? {} : { refs }),
      context: callContext.allocate(),
      budget: CALL_RECIPE_STAGE_BUDGET,
    };
    request[CALL_TEMPLATE_INTERNAL_DISPATCH_TIMEOUT] = CALL_RECIPE_STAGE_DISPATCH_TIMEOUT_MS;
    if (recipe_undo?.suppress_child_undo === true) {
      request[CALL_TEMPLATE_INTERNAL_RECIPE_UNDO] = recipe_undo;
    }
    return callTemplateRuntime.call_template(request, {
      signal,
      deadline,
      performance,
      dispatchTimeoutMs: CALL_RECIPE_STAGE_DISPATCH_TIMEOUT_MS,
    });
  };
  return {
    macro: callTemplateStage,
    template: callTemplateStage,
    get_state: typeof artifactRuntime?.get_state === "function"
      ? async ({ inputs, signal, deadline, performance }) => artifactRuntime.get_state({
          ...inputs,
          budget: { max_response_bytes: CALL_RECIPE_STAGE_BUDGET.max_response_bytes },
        }, { signal, deadline, performance })
      : null,
    checkpoint: async ({ stage, revision }) => {
      const declaration = revision.draft?.checkpoints?.find((item) => (
        item.id === stage.checkpoint && item.after_stage === stage.id
      ));
      if (!declaration) throw new Error("Recipe checkpoint declaration is unavailable.");
      return {
        contract: CALL_RECIPE_CHECKPOINT_PROOF_CONTRACT,
        ok: true,
        verified: true,
        checkpoint_id: declaration.id,
        stage_id: stage.id,
        evidence_id: declaration.evidence_id,
        resume_identity: declaration.resume_identity,
        recipe_id: revision.recipe_id,
        version: revision.version,
        revision: revision.revision,
        content_hash: revision.content_hash,
        summary: "Server-owned executable recipe checkpoint proof.",
        outputs: {},
      };
    },
  };
}

export function createStdioRecipeUndoController({ liveBridge, callContext }) {
  const dispatch = liveBridge?.executor?.dispatch;
  const allocate = callContext?.allocate;
  const transactionTimeoutMs = 60_000;
  const activeHandles = new Set();

  async function send(operation, request, { retry = 0 } = {}) {
    if (typeof dispatch !== "function" || typeof allocate !== "function") {
      throw new Error("Live Bridge Recipe Undo transaction is not configured.");
    }
    const context = allocate.call(callContext);
    const handle = operation === "begin"
      ? `${request.run_id}:attempt:${request.attempt}`
      : request.handle;
    const bridgeRequest = normalizeFoundationBridgeRequest({
      contract: FOUNDATION_BRIDGE_CONTRACT,
      id: recipeUndoBridgeRequestId(context, operation),
      created_at: context.created_at,
      client: { id: context.client_id, session_id: context.session_id },
      bridge: {
        expected_owner: context.expected_owner,
        expected_generation: context.expected_generation,
      },
      operation: { family: "run_command", name: "recipe.undo.transaction" },
      pack: { id: "core", capability: "recipe.undo.transaction", risk: "write" },
      params: {
        action: operation,
        transaction_id: handle,
        project_ref: request.project_ref,
        label: request.label,
        ...(operation === "end" ? { mutation_truth: request.mutation_truth } : {}),
        ...(operation === "end" ? { disposition: request.disposition } : {}),
      },
      refs: [],
      undo: { mode: "required", label: request.label, flags: ["recipe_transaction_control"] },
      verification: {
        mode: "required",
        checks: ["recipe_transaction_state", "active_project_identity"],
      },
      artifacts: { allow: false },
      budget: { max_response_bytes: 16_384, max_items: 8, max_inline_value_bytes: 2_048 },
      idempotency_key: `recipe-undo:${operation}:${handle}${retry > 0 ? `:retry:${retry}` : ""}`,
      timeout_ms: transactionTimeoutMs,
    });
    const result = await dispatch.call(liveBridge.executor, bridgeRequest);
    validateFoundationBridgeResult(result);
    const summary = result?.result?.summary;
    if (result.ok !== true) {
      throw recipeUndoControllerError(result, {
        operation,
        handle,
        projectRef: request.project_ref,
        expectedOwner: context.expected_owner,
        expectedGeneration: context.expected_generation,
      });
    }
    if (summary?.transaction_id !== handle || summary?.project_ref !== request.project_ref) {
      const error = new Error(`Recipe Undo ${operation} returned no exact transaction proof.`);
      error.code = "VERIFY_FAILED";
      error.outcome = "unknown";
      error.reconciliation_required = operation !== "end";
      error.handle = handle;
      throw error;
    }
    return { result, summary, handle };
  }

  async function reconcileNotRun(error, request) {
    const active = error?.details?.active_transaction;
    if (!provenNotRunRecipeUndoConflict(error, request, activeHandles)) throw error;
    try {
      const reconciled = await send("reconcile_not_run", {
        handle: active.transaction_id,
        project_ref: active.project_ref,
        label: active.label,
      });
      if (reconciled.summary.closed !== true || reconciled.summary.verified !== true) {
        const reconcileError = new Error("Recipe Undo reconcile_not_run returned no exact close proof.");
        reconcileError.code = "VERIFY_FAILED";
        reconcileError.outcome = "unknown";
        reconcileError.reconciliation_required = true;
        reconcileError.handle = active.transaction_id;
        throw reconcileError;
      }
      return reconciled;
    } catch (reconcileError) {
      reconcileError.reconciliation_required = true;
      reconcileError.outcome = "unknown";
      reconcileError.handle ??= active.transaction_id;
      throw reconcileError;
    }
  }

  return Object.freeze({
    async begin(request) {
      let opened;
      const evidenceRefs = [];
      try {
        opened = await send("begin", request);
      } catch (error) {
        const reconciled = await reconcileNotRun(error, request);
        evidenceRefs.push(`bridge:${reconciled.result.id}`);
        opened = await send("begin", request, { retry: 1 });
      }
      const { result, summary, handle } = opened;
      activeHandles.add(handle);
      return {
        ok: summary.opened === true && summary.verified === true,
        opened: summary.opened === true,
        handle,
        project_ref: request.project_ref,
        evidence_refs: [...evidenceRefs, `bridge:${result.id}`],
      };
    },
    async end(request) {
      const { result, summary, handle } = await send("end", request);
      activeHandles.delete(handle);
      return {
        ok: summary.closed === true && summary.verified === true,
        closed: summary.closed === true,
        verified: summary.verified === true,
        handle,
        project_ref: request.project_ref,
        rollback_attempted: summary.rollback_attempted === true,
        rollback_proven: summary.rollback_proven === true,
        evidence_refs: [`bridge:${result.id}`],
      };
    },
  });
}

function recipeUndoControllerError(result, {
  operation,
  handle,
  projectRef,
  expectedOwner,
  expectedGeneration,
}) {
  const error = new Error(result?.error?.message ?? `Recipe Undo ${operation} failed.`);
  error.code = result?.error?.code ?? "INTERNAL_ERROR";
  error.details = result?.error?.details ?? {};
  error.outcome = result?.error?.details?.outcome
    ?? (error.code === "BRIDGE_TIMEOUT" ? "unknown" : null);
  error.reconciliation_required = error.outcome === "unknown"
    || error.code === "QUEUE_CONFLICT"
    || operation === "reconcile_not_run";
  error.handle = handle;
  error.project_ref = projectRef;
  error.bridge = result?.bridge ?? null;
  error.expected_owner = expectedOwner;
  error.expected_generation = expectedGeneration;
  return error;
}

function provenNotRunRecipeUndoConflict(error, request, activeHandles = new Set()) {
  const active = error?.details?.active_transaction;
  return error?.code === "QUEUE_CONFLICT"
    && error?.details?.outcome === "not_run"
    && active != null
    && typeof active === "object"
    && typeof active.transaction_id === "string"
    && active.transaction_id !== ""
    && active.project_ref === request.project_ref
    && typeof active.label === "string"
    && active.label !== ""
    && active.owner === error?.bridge?.owner
    && active.generation === error?.bridge?.generation
    && active.owner === error?.expected_owner
    && active.generation === error?.expected_generation
    && active.active_project_matches === true
    && active.mutation_may_have_happened === false
    && active.close_outcome_unknown !== true
    && !activeHandles.has(active.transaction_id);
}

function recipeUndoBridgeRequestId(context, operation) {
  const session = String(context.session_id).replace(/[^A-Za-z0-9_]/gu, "_").slice(-48);
  return `cmd_recipe_undo_${operation}_${context.request_sequence}_${session}`;
}

function createConfiguredRiskGrantProvider(env) {
  let policy = null;
  try {
    policy = JSON.parse(env.OPENREAPER_EXECUTABLE_RECIPE_RISK_GRANTS_JSON ?? "null");
  } catch {}
  return async ({ identity, declared_risk_grants }) => {
    let grants = Array.isArray(policy) ? policy : null;
    if (policy && !Array.isArray(policy) && typeof policy === "object") {
      const exactKey = `${identity.recipe_id}@${identity.version}#${identity.revision}:${identity.content_hash}`;
      grants = policy[exactKey]
        ?? policy[identity.content_hash]
        ?? policy[identity.recipe_id]
        ?? policy.default
        ?? null;
    }
    if (
      !Array.isArray(grants)
      || grants.length === 0
      || grants.some((item) => typeof item !== "string" || item.length === 0)
    ) {
      throw new Error("Server-owned executable recipe risk grants are not configured for this revision.");
    }
    if (
      !Array.isArray(declared_risk_grants)
      || declared_risk_grants.length === 0
      || declared_risk_grants.some((item) => typeof item !== "string" || !grants.includes(item))
    ) {
      throw new Error("Executable recipe requests risk grants outside the server-owned policy.");
    }
    return [...new Set(declared_risk_grants)];
  };
}

function createStoredCheckpointEvidenceProvider({ store, catalog }) {
  return async ({ identity }) => {
    const loaded = store.get({
      recipe_id: identity.recipe_id,
      version: identity.version,
      revision: identity.revision,
      content_hash: identity.content_hash,
    });
    const revision = loaded.payload ?? loaded;
    const contentHash = hashExecutableRecipeContent(revision.draft, { catalog });
    return (revision.draft?.checkpoints ?? []).map((checkpoint) => ({
      checkpoint_id: checkpoint.id,
      evidence_id: checkpoint.evidence_id,
      resume_identity: checkpoint.resume_identity,
      recipe_id: revision.recipe_id,
      version: revision.version,
      revision: revision.revision,
      content_hash: contentHash,
    }));
  };
}

export async function readFreshOpenProjectInventory({ callTemplateRuntime, callContext }) {
  if (typeof callTemplateRuntime?.call_template !== "function" || typeof callContext?.allocate !== "function") {
    throw new Error("Native project inventory runtime is not configured.");
  }
  const projects = [];
  const projectRefs = new Set();
  let cursor = "0";
  let declaredTotal = null;
  for (let pageIndex = 0; pageIndex < 64; pageIndex += 1) {
    const execution = await callTemplateRuntime.call_template({
      id: "template.project.list_open_projects",
      input: { cursor, limit: 100 },
      context: callContext.allocate(),
      budget: {
        max_response_bytes: 65_536,
        max_inline_value_bytes: 8_192,
        max_items: 100,
      },
    });
    if (execution?.ok !== true) {
      throw new Error(`Native open-project inventory failed: ${execution?.error?.code ?? "unknown"}.`);
    }
    if (
      execution.contract !== "template.execution.v1"
      || execution.template?.id !== "template.project.list_open_projects"
      || execution.verification?.status !== "passed"
    ) {
      throw new Error("Native open-project inventory lacked the exact verified Template execution identity.");
    }
    const page = execution.result?.summary;
    if (!page || typeof page !== "object" || !Array.isArray(page.projects)) {
      throw new Error("Native open-project inventory returned no canonical project rows.");
    }
    if (
      page.readback_status !== "passed"
      || page.live_materialization !== "native_enum_projects_verified"
    ) {
      throw new Error("Native open-project inventory lacked native EnumProjects readback proof.");
    }
    if (
      !Number.isInteger(page.total_count)
      || page.total_count < 1
      || !Number.isInteger(page.returned_count)
      || page.returned_count !== page.projects.length
      || page.returned_count > page.total_count
      || String(page.cursor) !== cursor
      || (declaredTotal !== null && page.total_count !== declaredTotal)
    ) {
      throw new Error("Native open-project inventory page counts or cursor are contradictory.");
    }
    for (const project of page.projects) {
      const projectRef = project?.project_ref;
      if (!isCanonicalProjectRef(projectRef) || projectRefs.has(projectRef)) {
        throw new Error("Native open-project inventory contains an invalid or duplicate project ref.");
      }
      projectRefs.add(projectRef);
    }
    declaredTotal = page.total_count;
    projects.push(...page.projects);
    if (page.coverage_status === "complete") {
      if (projects.length !== declaredTotal || page.next_cursor != null) {
        throw new Error("Native open-project terminal page is incomplete.");
      }
      if (projects.filter((project) => project?.active === true).length !== 1) {
        throw new Error("Native open-project inventory must contain exactly one active project.");
      }
      return {
        projects,
        total_count: declaredTotal,
        returned_count: projects.length,
        coverage_status: "complete",
      };
    }
    if (
      page.coverage_status !== "paged"
      || typeof page.next_cursor !== "string"
      || !/^\d+$/u.test(page.next_cursor)
      || Number(page.next_cursor) !== projects.length
      || page.next_cursor === cursor
    ) {
      throw new Error("Native open-project inventory pagination did not advance exactly.");
    }
    cursor = page.next_cursor;
  }
  throw new Error("Native open-project inventory exceeded the bounded 64-page hydration limit.");
}

function isCanonicalProjectRef(value) {
  if (typeof value !== "string" || /[\u0000-\u001f\u007f]/u.test(value)) return false;
  return ["project:path:", "project:tab:"].some((prefix) => (
    value.startsWith(prefix) && value.length > prefix.length
  ));
}

function loadStdioExecutableRecipeDiscovery(binding) {
  if (!binding?.runtime?.store) {
    return {
      recipes: [],
      unavailable_revision_count: 0,
      unavailable_revisions: [],
      unavailable_revisions_truncated: false,
    };
  }
  const listed = binding.runtime.store.list();
  const latestByRecipeId = new Map();
  for (const item of listed.items ?? []) {
    const revision = item.payload ?? item;
    const previous = latestByRecipeId.get(revision.recipe_id);
    const executableIdentity = {
      recipe_id: revision.recipe_id,
      version: revision.version,
      revision: revision.revision,
      content_hash: revision.content_hash,
      validation_result_id: revision.validation_result_id,
    };
    if (
      previous
      && compareExecutableRecipeDiscoveryIdentity(previous.executable_identity, executableIdentity) >= 0
    ) continue;
    const manual = item.source === "official"
      ? createAlpha345OfficialRecipeManual(revision.recipe_id)
      : null;
    latestByRecipeId.set(revision.recipe_id, {
      ...executableRevisionDiscoveryProjection(revision, { catalog: binding.catalog }),
      ...createExecutableRecipeDiscoveryDetails(revision, manual),
      kind: "recipe",
      executable: true,
      source: item.source ?? "user",
      executable_identity: executableIdentity,
    });
  }
  return {
    recipes: [...latestByRecipeId.values()].sort((left, right) => left.id.localeCompare(right.id)),
    unavailable_revision_count: listed.unavailable_count ?? 0,
    unavailable_revisions: (listed.unavailable_items ?? []).slice(0, 8).map((item) => ({
      recipe_id: item.recipe_id,
      version: item.version,
      revision: item.revision,
      content_hash: item.content_hash,
      validation_result_id: item.validation_result_id,
      source: item.source ?? "user",
      lifecycle: "stale",
      executable: false,
      error: {
        code: "REVISION_STALE",
        reason: item.reason ?? "dependency_catalog_drift",
        drift: item.drift ?? [],
        zero_write: true,
        revalidation_required: true,
      },
    })),
    unavailable_revisions_truncated: listed.unavailable_truncated === true,
  };
}

function createExecutableRecipeDiscoveryDetails(revision, manual = null) {
  return {
    steps: revision.draft.stages.map((stage) => ({
      id: stage.id,
      kind: stage.kind,
      dependency: stage.dependency,
      inputs: stage.inputs,
      outputs: stage.outputs,
      risk: stage.risk,
      checkpoint: stage.checkpoint,
    })),
    assertions: {
      required_inputs: manual?.required_inputs
        ?? revision.draft.inputs.filter((input) => input.required === true).map((input) => input.id),
      required_outputs: revision.draft.outputs.filter((output) => output.required === true).map((output) => output.id),
      preflight: revision.draft.preflight,
      safety: manual?.safety ?? "Run only the exact saved immutable revision after fresh trust and whole-graph preflight pass.",
      undo: manual?.undo ?? "Use the returned whole-Recipe Undo and recovery truth; never infer rollback from stage success.",
    },
    recovery: manual?.recovery
      ?? "Follow the returned evidence and exact next_call. Resume only when resume_safe is true; never replay completed or unverified stages.",
  };
}

function compareExecutableRecipeDiscoveryIdentity(left, right) {
  if (left.revision !== right.revision) return left.revision < right.revision ? -1 : 1;
  for (const field of ["version", "content_hash", "validation_result_id"]) {
    if (left[field] === right[field]) continue;
    return left[field] < right[field] ? -1 : 1;
  }
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main().catch((error) => {
    process.stderr.write(`[openreaper-mcp] fatal: ${error?.stack ?? error}\n`);
    process.exit(1);
  });
}
