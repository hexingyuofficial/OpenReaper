import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const defaultCoreRoot = path.resolve(here, "..", "..", "vendor", "openreaper-core");

let modulesPromise;
let runtimePromise;

const LEGACY_TEMPLATE_ALIASES = Object.freeze({
  item_pitch: "template.items.set_take_pitch",
  track_create: "template.tracks.create_track",
  media_import: "template.media.import_file_to_track",
  track_rename: "template.tracks.rename_track",
  item_move: "template.items.move_item",
  item_trim: "template.items.trim_item",
  item_fade: "template.items.set_item_fades",
  region_create: "template.project.create_region",
  render_region: "template.render.render_region_wav",
});

function coreRoot(env = process.env) {
  return path.resolve(env.OPENREAPER_CORE_ROOT ?? defaultCoreRoot);
}

async function loadModules(env = process.env) {
  if (!modulesPromise) {
    const root = coreRoot(env);
    // Keep absolute filesystem paths here. Vitest and Node both resolve these
    // correctly when the checkout path contains spaces; a hand-built file://
    // URL makes Vite treat the encoded directory name as literal text.
    const src = (relative) => path.join(root, "packages", "mcp-server", "src", relative);
    const core = (relative) => path.join(root, "packages", "core", "src", relative);
    modulesPromise = Promise.all([
      import(src("call-template-runtime-v1.mjs")),
      import(src("openreaper-mcp-stdio.mjs")),
      import(src("live-bridge-executor-v1.mjs")),
      import(src("get-state-runtime-v1.mjs")),
      import(src("audio-batch-artifact-writer-v1.mjs")),
      import(src("alpha3-2c1-call-context-v1.mjs")),
      import(src("alpha3-2b3-runtime-doctor-readiness-v1.mjs")),
      import(core("foundation-bridge-v1.mjs")),
    ]).then(([runtime, stdio, liveBridge, artifact, audio, callContext, doctor, foundation]) => ({
      runtime,
      stdio,
      liveBridge,
      artifact,
      audio,
      callContext,
      doctor,
      foundation,
    }));
  }
  return modulesPromise;
}

async function createRuntime(env = process.env) {
  const modules = await loadModules(env);
  const liveBridge = modules.liveBridge.createLiveBridgeExecutorFromEnv(env, {
    bridgeScriptPath: env.OPENREAPER_LIVE_BRIDGE_SCRIPT_PATH
      ?? path.join(coreRoot(env), "reaper", "bridge", "openreaper-live-bridge.lua"),
  });
  const callContext = modules.callContext.createAlpha3_2C1CallContextManager({ env });
  const projectIndexBinding = await modules.stdio.createConfiguredProjectIndexBinding({ env, callContext });
  const artifactRuntime = env.OPENREAPER_ARTIFACT_ROOT
    ? modules.artifact.createGetStateArtifactRuntime({ artifactRoot: env.OPENREAPER_ARTIFACT_ROOT })
    : null;
  const artifactWriter = env.OPENREAPER_ARTIFACT_ROOT
    ? modules.audio.createAudioBatchArtifactWriter({ artifactRoot: env.OPENREAPER_ARTIFACT_ROOT })
    : null;
  const runtime = modules.runtime.createCallTemplateRuntime({
    projectIndexRuntime: projectIndexBinding?.runtime ?? null,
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
          allowed_template_ids: modules.runtime.CALL_TEMPLATE_RUNTIME_CURRENT_PRODUCT_LIVE_TEMPLATE_IDS,
          evidence: { route: "openreaper_studio" },
        }
      : { opted_in: false },
  });
  return Object.freeze({ modules, liveBridge, callContext, runtime, artifactRuntime, projectIndexBinding });
}

export async function getPracticalKernel({ env = process.env } = {}) {
  if (!runtimePromise) runtimePromise = createRuntime(env);
  const state = await runtimePromise;
  return createKernelFacade(state, env);
}

function createKernelFacade(state, env) {
  const { modules, liveBridge, callContext, runtime } = state;
  return Object.freeze({
    mode: "practical",
    contract: "openreaper.studio.practical-kernel.v1",
    coreRoot: coreRoot(env),
    runtime,
    liveBridge,
    async ping() {
      let probe;
      try {
        probe = await liveBridge.executor?.probeLiveness?.();
      } catch (error) {
        return bridgeError(error);
      }
      if (!liveBridge.configured || probe?.status !== modules.liveBridge.LIVE_BRIDGE_LIVENESS_STATUS.READY) {
        return {
          ok: false,
          error: {
            code: "BRIDGE_NOT_RUNNING",
            message: bridgeStatusMessage(liveBridge, probe),
            recoverable: true,
            details: { status: probe?.status ?? liveBridge.reason ?? "not_configured" },
          },
        };
      }
      if (probe?.heartbeat?.observed) {
        await state.projectIndexBinding?.activate({
          owner: probe.heartbeat.observed.active_owner,
          generation: probe.heartbeat.observed.active_generation,
        });
      }
      return {
        ok: true,
        result: {
          bridge: "connected",
          reaper_version: probe.heartbeat?.observed?.reaper_version ?? "unknown",
          contract: "foundation.bridge.v1",
          owner: probe.heartbeat?.observed?.active_owner ?? null,
          generation: probe.heartbeat?.observed?.active_generation ?? null,
        },
      };
    },
    async listTemplates(request = {}, maybeRequest = {}) {
      if (request && typeof request.list === "function") request = maybeRequest;
      const response = await listAllTemplates(runtime, request);
      const compacted = typeof modules.stdio.compactPublicTemplateDiscoveryResponse === "function"
        ? modules.stdio.compactPublicTemplateDiscoveryResponse(response)
        : response;
      return {
        ok: true,
        result: {
          templates: compacted.items ?? [],
          count: compacted.items?.length ?? 0,
          page: compacted.page,
          product_surface: compacted.product_surface,
          source: "openreaper-core",
        },
      };
    },
    async listRecipes() {
      return {
        ok: true,
        contract: "list_recipes.runtime.v1",
        recipes: [],
        warnings: [{ code: "RECIPES_USE_CORE_RUNTIME", message: "Recipe execution is provided by the OpenReaper core runtime." }],
      };
    },
    async callTemplate(input = {}, timeoutMs) {
      try {
        const requested = input.name ?? input.id;
        const canonical = LEGACY_TEMPLATE_ALIASES[requested] ?? requested;
        const request = {
          id: canonical,
          name: canonical,
          input: input.params ?? input.input ?? {},
          refs: normalizeRefs(input.refs ?? {}),
          budget: input.budget,
          context: input.context,
          idempotency_key: input.idempotency_key,
          deadline_ms: Number.isInteger(timeoutMs) && timeoutMs > 0 ? timeoutMs : undefined,
        };
        const response = await modules.stdio.callTemplateWithAuthoritativeIdentity({
          request,
          callContext,
          runtime,
          liveBridge,
          projectIndexBinding: state.projectIndexBinding,
        });
        if (requested !== canonical && response?.ok) {
          return { ...response, compatibility: { requested_id: requested, canonical_id: canonical } };
        }
        return response;
      } catch (error) {
        return bridgeError(error);
      }
    },
    async getState(input = {}) {
      const scope = input.scope ?? "selection";
      if (scope === "artifact") {
        if (!state.artifactRuntime) {
          return { ok: false, error: { code: "SCOPE_NOT_IMPLEMENTED", message: "Artifact storage is not configured for this Studio process.", recoverable: true } };
        }
        return state.artifactRuntime.get_state(input);
      }
      const entity = ({ project: "status", tracks: "tracks", selection: "selected_context", regions: "markers_regions", items: "items" })[scope];
      if (!entity) {
        return { ok: false, error: { code: "PARAMS_INVALID", message: `Unknown Studio state scope: ${scope}`, recoverable: true } };
      }
      const result = await this.callTemplate({
        name: "macro.project.query",
        params: { entity, limit: input.limit ?? 50, refresh_policy: "if_stale", hydrate_refs: true },
      }, 15_000);
      return normalizeStateResult(scope, result);
    },
  });
}

function normalizeRefs(refs) {
  if (Array.isArray(refs)) return refs.map((ref) => normalizeRefValue(ref, "ref"));
  if (!refs || typeof refs !== "object") return refs;
  return Object.fromEntries(Object.entries(refs).map(([key, value]) => [
    key,
    Array.isArray(value)
      ? value.map((entry) => normalizeRefValue(entry, key))
      : normalizeRefValue(value, key),
  ]));
}

function normalizeRefValue(value, key) {
  if (typeof value !== "string") return value;
  const kind = key.replace(/_ref$/u, "") || inferRefKind(value);
  // Studio chips historically showed `guid:...`; accept that compact form
  // while sending the core's canonical `track:guid:...` / `item:guid:...`.
  const compactGuid = value.match(/^guid:(.+)$/u);
  const canonical = compactGuid && kind !== "object"
    ? `${kind}:guid:${compactGuid[1]}`
    : value;
  const identity = refIdentity(canonical);
  if (!identity) return value;
  return { kind, ref: canonical, identity };
}

function inferRefKind(ref) {
  return ref.match(/^(track|item|take|fx|send|file|project):/u)?.[1] ?? "object";
}

function refIdentity(ref) {
  const guid = ref.match(/^(?:track|item|take|fx|send):guid:(.+)$/u);
  if (guid) return { scheme: "guid", value: guid[1] };
  const pathRef = ref.match(/^file:path:(.+)$/u);
  if (pathRef) return { scheme: "path", value: pathRef[1] };
  if (ref === "project:current") return { scheme: "current", value: "current" };
  return null;
}

async function listAllTemplates(runtime, request = {}) {
  const exactIds = Array.isArray(request.ids) && request.ids.length > 0;
  const requestedLimit = Number.isInteger(request.limit) && request.limit > 0
    ? Math.min(request.limit, 100)
    : 25;
  const menuFields = request.fields ?? (request.surface === "catalog"
    ? undefined
    : ["id", "title", "summary", "pack", "risk"]);
  const first = {
    // Agents should see the executable Macro menu first. Keep its rows small;
    // exact ids still return full schemas, and catalog is the explicit atomic
    // discovery surface.
    surface: request.surface ?? "executable",
    query: request.query,
    pack: request.pack,
    ids: request.ids,
    fields: menuFields,
    tags: request.tags,
    lifecycle: request.lifecycle,
    risk: request.risk,
    entity_kind: request.entity_kind,
    ...(exactIds ? {} : { limit: requestedLimit }),
  };
  if (exactIds) return runtime.list_templates(first);
  const items = [];
  let cursor = null;
  let page;
  do {
    page = runtime.list_templates({ ...first, cursor });
    if (!page?.ok && page?.ok !== undefined) return page;
    items.push(...(page?.items ?? []));
    cursor = page?.page?.next_cursor ?? null;
  } while (cursor && items.length < requestedLimit);
  const bounded = items.slice(0, requestedLimit);
  return {
    ...page,
    items: bounded,
    page: {
      ...(page?.page ?? {}),
      limit: requestedLimit,
      next_cursor: items.length >= requestedLimit ? cursor : null,
      has_more: Boolean(cursor && items.length >= requestedLimit),
    },
    total: bounded.length,
  };
}

function normalizeStateResult(scope, result) {
  if (!result?.ok) return result;
  const data = result.result?.data ?? result.result?.result?.data ?? {};
  const entity = ({ project: "status", tracks: "tracks", selection: "selected_context", regions: "markers_regions", items: "items" })[scope];
  const scoped = data?.scopes?.[entity] ?? data;
  const rows = scoped?.rows ?? result.result?.rows ?? result.result?.data?.rows ?? [];
  const items = Array.isArray(rows) ? rows : [];
  if (scope === "tracks") return { ok: true, result: { tracks: { items, count: items.length }, source: "openreaper-core" } };
  if (scope === "items") return { ok: true, result: { items: { items, count: items.length }, source: "openreaper-core" } };
  if (scope === "regions") return { ok: true, result: { regions: { items, count: items.length }, source: "openreaper-core" } };
  if (scope === "selection") return { ok: true, result: { selection: { items, count: items.length }, source: "openreaper-core" } };
  return { ok: true, result: { project: data?.project ?? result.result ?? {}, source: "openreaper-core" } };
}

function bridgeError(error) {
  const message = String(error?.message ?? error);
  return {
    ok: false,
    error: {
      code: /bridge|heartbeat|transport|reaper/i.test(message) ? "BRIDGE_NOT_RUNNING" : "INTERNAL_ERROR",
      message,
      recoverable: true,
    },
  };
}

function bridgeStatusMessage(liveBridge, probe) {
  if (!liveBridge.configured) return "OpenReaper core Bridge is not configured for this process.";
  return `OpenReaper core Bridge is not ready (${probe?.status ?? "unknown"}).`;
}

export function resetPracticalKernel() {
  modulesPromise = undefined;
  runtimePromise = undefined;
}
