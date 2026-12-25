import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { extractVideoFrames, isVideoFile } from "./media-frames.mjs";
import { studioProject } from "./practical-kernel.mjs";
import { getBridgeClient } from "./kernel.mjs";
import { analyzeCapturedAudio } from "./listen.mjs";

export const TOOL_NAMES = Object.freeze({
  ping: "openreaper_ping",
  getState: "openreaper_get_state",
  listTemplates: "openreaper_list_templates",
  listRecipes: "openreaper_list_recipes",
  callTemplate: "openreaper_call_template",
  undo: "openreaper_undo",
  videoFrames: "openreaper_capture_video_frames",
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
  for (const key of AUDIO_ASSET_MUTATION_KEYS) {
    if (input?.params?.[key] || input?.input?.[key]) {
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
    content: [{ type: "text", text: JSON.stringify(payload) }],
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
        if (kind !== "ping" && kind !== "get_state" && kind !== "template") {
          throw new Error("Unsupported OpenReaper operation");
        }
        const scopedOptions = { ...options, studioProject: scope.project };
        return client.send(kind, params, scopedOptions, name);
      },
    };
    return await studioProject.run(scope.project, () => run({ ...ctx, client: scoped, scope }));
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

export async function executeListRecipes(_id, params = {}) {
  return withBridge(async ({ kernel }) => {
    return fromKernelResult(await kernel.listRecipes(params));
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
      name: params.id || params.name,
      params: Object.keys(params.input ?? {}).length ? params.input : params.params ?? {},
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

export async function executeCaptureVideoFrames(_id, params = {}) {
  const failure = message => toolResult({ ok:false, error:{code:"VIDEO_FRAME_FAILED", message, recoverable:true} }, {isError:true});
  try {
    const scopeFile = process.env.OPENREAPER_STUDIO_SCOPE_FILE;
    const scope = scopeFile ? JSON.parse(await readFile(scopeFile, "utf8")) : null;
    if (scope && !scope.vision) return failure("当前模型不能看图。请切换到支持视觉的模型。");
    // Some Responses proxies make every optional field mandatory. Ignore
    // placeholders, but never allow an arbitrary path or two valid sources.
    const take_ref = /^(?:take:)?guid:/u.test(params.take_ref) ? params.take_ref : null;
    const attached = scope?.attachments?.includes(params.attachment_path);
    if (Boolean(take_ref) === Boolean(attached)) return failure("请指定一个视频 Take 或本轮附件。");
    let file = params.attachment_path, source;
    if (take_ref) {
      const reply = await executeCallTemplate("video-source", {
        id:"template.media.read_take_source", input:{}, refs:{take_ref},
      });
      const payload = JSON.parse(reply.content[0].text);
      if (!payload.ok) return reply;
      source = payload.result?.summary ?? payload.result?.data ?? payload.result;
      file = source?.filename;
      if (source?.offline) return failure("视频素材已离线。");
    }
    if (!isVideoFile(file, source?.source_type)) return failure("请选择可读的视频素材。");
    const timeline = Boolean(take_ref && params.time_base !== "source");
    const times = params.times_seconds ?? [timeline ? source?.item_position_seconds : 0];
    const positions = timeline ? times.map(t => sourceTime(source, t)) : times;
    const frames = await extractVideoFrames(file, positions);
    return {
      content: [
        { type:"text", text:JSON.stringify({ok:true, take_ref, frames:frames.map((f,i) => ({
          index:i+1, source_seconds:f.seconds, timeline_seconds:timeline ? times[i] : undefined,
        }))}) },
        ...frames.map(f => ({type:"image", data:f.data.toString("base64"), mimeType:"image/jpeg"})),
      ],
      details:{source:"openreaper-studio-video-frames"},
    };
  } catch (error) { return failure(error.message); }
}

export function sourceTime(source, seconds) {
  const { item_position_seconds:start, item_length_seconds:length, start_offset_seconds:offset, playrate } = source;
  if (![seconds,start,length,offset,playrate].every(Number.isFinite) || playrate <= 0)
    throw new Error("时间映射不完整，请指定源文件秒数和 time_base:source。");
  if (seconds < start || seconds >= start + length) throw new Error("取帧时间超出片段范围。");
  const t = offset + (seconds - start) * playrate;
  return source.loop_source && source.length_seconds > 0 ? t % source.length_seconds : t;
}

// Stage one native undo. Only the panel can verify the captured stack top
// and perform the operation after a successful, non-cancelled turn.
export async function requestUndo() {
  const file = process.env.OPENREAPER_STUDIO_SCOPE_FILE;
  try {
    const { turn, undo } = JSON.parse(await readFile(file,"utf8"));
    if (!turn || !undo) throw Error();
    await writeFile(file+".edit",JSON.stringify({turn,operation:"undo"}),{mode:0o600,flag:"wx"});
    return toolResult({ok:true,status:"pending_panel_readback"});
  } catch {
    return toolResult({ok:false,message:"请在面板单独发送“撤销上一步”，并确认有可撤销记录。"}, {isError:true});
  }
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
