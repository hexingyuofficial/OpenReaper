import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { getBridgeClient } from "./kernel.mjs";
import { analyzeCapturedAudio } from "./listen.mjs";

export const TOOL_NAMES = Object.freeze({
  ping: "openreaper_ping",
  getState: "openreaper_get_state",
  listTemplates: "openreaper_list_templates",
  listRecipes: "openreaper_list_recipes",
  callTemplate: "openreaper_call_template",
});

const AUDIO_ASSET_MUTATION_KEYS = [
  "rename_source",
  "move_source",
  "delete_source",
  "source_rename",
  "source_move",
  "rename_file",
  "move_file",
];

export function denyAudioAssetFileMutation(input) {
  const params =
    (input?.params ?? input?.input) && typeof (input?.params ?? input?.input) === "object" && !Array.isArray(input?.params ?? input?.input)
      ? (input.params ?? input.input)
      : {};
  for (const key of AUDIO_ASSET_MUTATION_KEYS) {
    if (params[key]) {
      return {
        ok: false,
        error: {
          code: "PERMISSION_DENIED",
          message:
            "OpenReaper Studio must not rename or move original audio asset files.",
          recoverable: false,
        },
      };
    }
  }
  return null;
}

function toolResult(payload, { isError = false } = {}) {
  return {
    content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
    details: { source: "openreaper-pi-extension" },
    ...(isError ? { details: { source: "openreaper-pi-extension", isError: true } } : {}),
  };
}

function fromKernelResult(result) {
  const isError = result?.ok === false;
  return toolResult(result, { isError });
}

export function labTemplatesEnabled() {
  const { LAB_ALLOW_TEMPLATES, OPENREAPER_STUDIO_LAB_UNSCOPED, LAB_ROOT, LAB_RUN } = process.env;
  if (LAB_ALLOW_TEMPLATES !== "1" || OPENREAPER_STUDIO_LAB_UNSCOPED !== "1" || !LAB_ROOT || !LAB_RUN) {
    return false;
  }
  const runtime = path.join(path.resolve(LAB_ROOT), "runtime") + path.sep;
  return path.resolve(LAB_RUN).startsWith(runtime);
}

async function withBridge(run) {
  try {
    const ctx = await getBridgeClient();
    const client =
      ctx.client ?? (typeof ctx.getClient === "function" ? await ctx.getClient() : null);
    const file = process.env.OPENREAPER_STUDIO_SCOPE_FILE;
    if (!file) return await run({ ...ctx, client });
    const labTemplates = labTemplatesEnabled();
    let scopeText;
    try {
      scopeText = await readFile(file, "utf8");
    } catch (error) {
      if (error?.code === "ENOENT" && labTemplates) return await run({ ...ctx, client });
      throw error;
    }
    const scope = JSON.parse(scopeText);
    if (!scope.project || !scope.turn) throw new Error("Studio project unavailable");
    const scoped = {
      send(kind, params, options, name) {
        if (kind !== "ping" && kind !== "get_state" && !(labTemplates && kind === "template")) {
          throw new Error("Edit needs Studio confirmation");
        }
        const scopedOptions = labTemplates
          ? options
          : { ...options, studioProject: scope.project };
        return client.send(kind, params, scopedOptions, name);
      },
    };
    return await run({ ...ctx, client: scoped });
  } catch (error) {
    const message = String(error?.message ?? error);
    const bridgeDown =
      /BRIDGE_NOT_RUNNING|ENOENT|queue|timeout/i.test(message) &&
      !/kernel failed to load/i.test(message);
    return toolResult(
      {
        ok: false,
        error: {
          code: bridgeDown ? "BRIDGE_NOT_RUNNING" : "INTERNAL_ERROR",
          message: bridgeDown
            ? `OpenReaper Bridge is down: ${message}`
            : `OpenReaper kernel failed to load: ${message}`,
          recoverable: true,
        },
      },
      { isError: true },
    );
  }
}

function isPractical(kernel) {
  return kernel?.mode === "practical" || kernel?.contract === "openreaper.studio.practical-kernel.v1";
}

export async function executePing(_id, _params, options = {}) {
  return withBridge(async ({ client, kernel }) => {
    const result = isPractical(kernel)
      ? await kernel.ping()
      : await kernel.ping(client, options.timeoutMs ?? 5000);
    return fromKernelResult(result);
  });
}

export async function executeGetState(_id, params = {}, options = {}) {
  return withBridge(async ({ client, kernel }) => {
    const result = isPractical(kernel)
      ? await kernel.getState(params ?? {})
      : await kernel.getState(client, params ?? {}, options.timeoutMs ?? 5000);
    return fromKernelResult(result);
  });
}

export async function executeListTemplates(_id, params = {}) {
  return withBridge(async ({ registry, kernel }) => {
    const result = isPractical(kernel)
      ? await kernel.listTemplates(params ?? {})
      : await kernel.listTemplates(registry, params ?? {});
    return fromKernelResult(result);
  });
}

export async function executeListRecipes() {
  return withBridge(async ({ kernel }) => {
    return fromKernelResult(await kernel.listRecipes());
  });
}

export async function executeCallTemplate(_id, params = {}, options = {}) {
  const denied = denyAudioAssetFileMutation(params);
  if (denied) {
    return fromKernelResult(denied);
  }
  return withBridge(async ({ client, registry, kernel }) => {
    const request = {
      ...params,
      name: params.name ?? params.id,
      params: params.params ?? params.input ?? {},
    };
    const result = isPractical(kernel)
      ? await kernel.callTemplate(request, options.timeoutMs)
      : await kernel.callTemplate(client, registry, request, options.timeoutMs);
    if (request.name === "template.analysis.listen_recent_audio") {
      const heard = await analyzeCapturedAudio(result, {
        question: params.listening_question,
        signal: options instanceof AbortSignal ? options : options.signal,
      });
      return fromKernelResult(heard);
    }
    return fromKernelResult(result);
  });
}

// A proposal never writes to REAPER. Targets come from the frozen local selection.
export async function proposeEdit(_id, params) {
  const file = process.env.OPENREAPER_STUDIO_SCOPE_FILE;
  try {
    const { turn } = JSON.parse(await readFile(file, "utf8"));
    const { operation, value } = params;
    const ranges = {
      track_gain_db: [-24, 12], item_gain_db: [-24, 12], item_pitch: [-24, 24],
      fade_in_ms: [0, 60000], fade_out_ms: [0, 60000],
    };
    const range = Object.hasOwn(ranges, operation) && ranges[operation];
    if (!turn || !range || !Number.isFinite(value) || value < range[0] || value > range[1]) {
      throw new Error("Invalid edit");
    }
    await writeFile(file + ".edit", JSON.stringify({ turn, operation, value }), { mode: 0o600, flag: "wx" });
    return toolResult({ ok: true, status: "pending_local_confirmation", operation, value });
  } catch {
    return toolResult({ ok: false, message: "Only one bounded edit per active Studio request." }, { isError: true });
  }
}
