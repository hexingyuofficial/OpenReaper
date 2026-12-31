import { readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { createVideoContactSheet, extractVideoFrames, isVideoFile, sampleVideoTimes, videoDuration } from "./media-frames.mjs";
import { studioProject } from "./practical-kernel.mjs";
import { getBridgeClient } from "./kernel.mjs";
import { analyzeCapturedAudio } from "./listen.mjs";
import { analyzeSong, beatAxis, analyzePcm, parseWav, readAudioFile, audioPlot, decodeWithFfmpeg } from "./dsp-analysis.mjs";
import { analyzeComparison } from "./mix-analysis.mjs";
import { analyzeCapturedVideo } from "./video-analysis.mjs";

export const TOOL_NAMES = Object.freeze({
  ping: "openreaper_ping",
  restartBridge: "restart_bridge",
  getState: "openreaper_get_state",
  listTemplates: "openreaper_list_templates",
  listRecipes: "openreaper_list_recipes",
  callTemplate: "openreaper_call_template",
  undo: "openreaper_undo",
  findMedia: "openreaper_find_media",
  videoFrames: "openreaper_capture_video_frames",
  dspAnalysis: "openreaper_analyze_dsp",
  silentExport: "openreaper_silent_export",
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

export async function executeRestartBridge() {
  // Recovery must not depend on a live project scope or working queue.
  const { restartOpenReaperBridge } = await import("../../vendor/openreaper-core/packages/mcp-server/src/bridge-restart-v1.mjs");
  return fromKernelResult(await restartOpenReaperBridge());
}

export async function executeGetState(_id, params = {}, options = {}) {
  return withBridge(async ({ client, kernel }) => {
    const result = isPractical(kernel)
      ? await kernel.getState(params ?? {})
      : await kernel.getState(client, params ?? {}, options.timeoutMs ?? 5000);
    return fromKernelResult(result);
  });
}

// Item and Take cursors are independent (one Item can contain many Takes).
// Join by identity and resolve any missing active Take directly by Item ref.
export async function executeFindMedia(_id, params = {}, signal) {
  return withBridge(async ({ client, registry, kernel }) => {
    const read = async (id, input, refs = {}) => {
      signal?.throwIfAborted?.();
      const request = { id, name: id, input, params: input, refs,
        budget: { max_items: 128, max_inline_value_bytes: 262144, max_response_bytes: 524288 } };
      return isPractical(kernel) ? kernel.callTemplate(request) : kernel.callTemplate(client, registry, request);
    };
    const cursor = params.cursor ?? 0;
    const query = (params.query ?? "").trim().normalize().toLowerCase();
    const overview = "template.project.read_track_item_overview";
    const reply = await read(overview, {
      item_cursor: cursor, max_items: 32, max_tracks: 32, include_track_items: false,
      include_selected_items: cursor === 0, max_selected_items: 8,
      include_takes: true, take_cursor: cursor, max_takes: 48,
    });
    if (!reply.ok) return fromKernelResult(reply);
    const page = reply.result.summary ?? reply.result.data ?? reply.result;
    const tracks = new Map(page.tracks.map(t => [t.track_ref, t]));
    const takes = new Map(page.takes.filter(t => t.active).map(t => [t.item_ref, t]));
    const seen = new Set();
    const matches = [];
    let next = page.next_item_cursor == null ? null : Number(page.next_item_cursor);
    for (const item of [...(page.selected_items ?? []), ...page.items]) {
      if (seen.has(item.item_ref)) continue;
      seen.add(item.item_ref);
      const file = item.active_take_source_path;
      if (!file) continue;
      const filename = item.active_take_source_basename || path.basename(file);
      const kind = isVideoFile(file, item.active_take_source_kind) ? "video" : "audio";
      if (params.kind && params.kind !== "all" && params.kind !== kind) continue;
      if (query && ![filename, item.active_take_name].some(v => v?.normalize().toLowerCase().includes(query))) continue;
      if (matches.length === 12) {
        next = item.index;
        break;
      }
      let takeRef = takes.get(item.item_ref)?.take_ref;
      if (!takeRef) {
        const detail = await read("template.items.read_item_summary", { include_take_summary: true }, { item_ref: item.item_ref });
        if (!detail.ok) return fromKernelResult(detail);
        const info = detail.result.summary ?? detail.result.data ?? detail.result;
        if (info.active_take_source_path === file) takeRef = info.active_take_ref;
      }
      matches.push({ kind, filename, source_path: file, selected: item.selected,
        track_ref: item.track_ref, item_ref: item.item_ref, take_ref: takeRef ?? null,
        position_seconds: item.position_seconds, end_seconds: item.position_seconds + item.length_seconds });
    }
    let trackCursor = Number(page.next_track_cursor);
    for (let n = 0; n < 8 && Number.isInteger(trackCursor) && matches.some(m => !tracks.has(m.track_ref)); n++) {
      const more = await read(overview, { track_cursor: trackCursor, max_tracks: 32,
        include_track_items: false, include_selected_items: false, max_items: 1 });
      if (!more.ok) return fromKernelResult(more);
      const rows = more.result.summary ?? more.result.data ?? more.result;
      for (const t of rows.tracks) tracks.set(t.track_ref, t);
      trackCursor = Number(rows.next_track_cursor);
    }
    for (const match of matches) {
      const track = tracks.get(match.track_ref);
      match.track_name = track?.name ?? null;
      match.track_number = track ? track.index + 1 : null;
    }
    return toolResult({ ok: true, matches, next_cursor: next, incomplete: page.item_coverage_status === "incomplete" });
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
    if (request.name === "template.analysis.listen_recent_audio" && options.rawAudio !== true) {
      const heard = await analyzeCapturedAudio(result, {
        question: params.listening_question,
        signal: options instanceof AbortSignal ? options : options.signal,
      });
      return fromKernelResult(heard);
    }
    return fromKernelResult(result);
  });
}

async function readAnalysisData(id, input, refs = {}) {
  const reply = await executeCallTemplate("dsp-read", { id, input, refs });
  const payload = JSON.parse(reply.content[0].text);
  if (!payload.ok) throw Error(payload.error?.message ?? payload.blockers?.[0]?.message ?? id);
  const result = payload.result;
  return id.startsWith("macro.") ? result.data : result.summary ?? result.data ?? result;
}

async function renderMidiTrackForAnalysis(trackRef, startSeconds, endSeconds, signal) {
  signal?.throwIfAborted();
  const renderInput = {
      target_kind: "explicit_tracks",
      refs: [trackRef],
      format: "wav",
      output_policy: "openreaper_managed_render_root",
      collision_policy: "fail_if_exists",
      sample_rate_hz: 48000,
      channel_count: 2,
      wav_bit_depth: 24,
      max_targets: 1,
      output_basename: `openreaper_midi_analysis_${process.pid}_${Date.now()}`,
  };
  const preview = await executeCallTemplate("dsp-midi-render-preview", {
    id: "macro.render.targets",
    input: { ...renderInput, dry_run: true },
  }, { timeoutMs: 60_000 });
  const previewPayload = JSON.parse(preview.content?.[0]?.text ?? "{}");
  if (!previewPayload.ok) throw Error(previewPayload.error?.message
    ?? previewPayload.blockers?.[0]?.message ?? "MIDI 轨渲染预检失败。");
  signal?.throwIfAborted();
  const transport = await readAnalysisData("template.transport.read_state", {});
  if (transport.play_state !== "stopped") throw Error("请停止播放或录音后再分析 MIDI 轨。");
  signal?.throwIfAborted();
  const reply = await executeCallTemplate("dsp-midi-render", {
    id: "macro.render.targets",
    input: { ...renderInput, dry_run: false },
  }, { timeoutMs: 300_000 });
  const payload = JSON.parse(reply.content?.[0]?.text ?? "{}");
  if (!payload.ok) throw Error(payload.error?.message ?? payload.blockers?.[0]?.message ?? "MIDI 轨渲染失败。");
  const result = payload.result?.data ?? payload.result?.summary ?? payload.result;
  const output = result?.outputs?.[0];
  const root = result?.managed_render_root;
  if (!output?.absolute_path || !path.isAbsolute(output.absolute_path)
      || !root || !path.isAbsolute(root)
      || path.resolve(output.absolute_path) !== path.resolve(root, renderInput.output_basename + ".wav")) {
    throw Error("REAPER 没有返回可安全清理的 MIDI 渲染文件。");
  }
  try {
    signal?.throwIfAborted();
    return await decodeWithFfmpeg(output.absolute_path, {
      startSeconds,
      maxSeconds: endSeconds - startSeconds,
    });
  } finally {
    await rm(output.absolute_path, { force: true });
  }
}

export async function executeDspAnalysis(_id, params = {}, options = {}) {
  const source = params.source ?? "recent_master";
  try {
    if (params.full_song) {
      if (!["file", "take", "media_explorer"].includes(source))
        throw Error("全曲分析请用 file、take 或单个 media_explorer 素材。整首母带请提供导出文件。");
      if (["start_seconds", "end_seconds", "max_seconds", "seconds", "offset_seconds", "query", "cursor"].some(k => params[k] != null)
          || params.preview || params.listen) throw Error("全曲分析请勿同时指定区间、搜索或试听。");
      if (source === "media_explorer" && !params.file_ref?.startsWith("file:path:"))
        throw Error("全曲分析需要单个素材 file_ref。");
    }
    if (source === "mix" || (source === "media_explorer" && !params.full_song)) {
      const scope = process.env.OPENREAPER_STUDIO_SCOPE_FILE;
      const vision = !scope || Boolean(JSON.parse(await readFile(scope, "utf8")).vision);
      const signal = options instanceof AbortSignal ? options : options.signal;
      const { result, image } = await analyzeComparison(params, readAnalysisData, vision, signal,
        renderMidiTrackForAnalysis);
      const reply = toolResult({ ok: true, contract: "openreaper.dsp_analysis.v1", result });
      if (image) reply.content.push(image);
      return reply;
    }
    const respond = async (payload, pcm, start, rate, base) => {
      if (!params.audio_plot) return toolResult(payload);
      const axis = await beatAxis(readAnalysisData, params.bpm, base === "timeline");
      const plot = await audioPlot(pcm, start, rate, base, axis);
      payload.result.audio_plot = plot.info;
      const reply = toolResult(payload);
      reply.content.push(plot.image);
      return reply;
    };
    if (source === "file" || source === "take" || source === "media_explorer") {
      let file = source === "media_explorer" ? params.file_ref.slice(10) : params.file_path;
      let start = params.start_seconds ?? 0, rate = 1;
      let offset = start, end = params.end_seconds;
      if (source === "take") {
        const reply = await executeCallTemplate("dsp-source", {
          id:"template.media.read_take_source", input:{}, refs:{take_ref:params.take_ref},
        });
        const payload = JSON.parse(reply.content[0].text);
        if (!payload.ok) return reply;
        const take = payload.result.summary ?? payload.result;
        if (params.full_song && take.loop_source) throw Error("循环 Take 暂不支持全曲分析；请提供已渲染音频文件。");
        file = take.filename;
        start = params.start_seconds ?? take.item_position_seconds;
        rate = take.playrate;
        offset = sourceTime(take,start);
        const limit = take.item_position_seconds + take.item_length_seconds;
        end ??= limit;
        if (end > limit) throw Error("音频区间超出片段范围。");
        if (take.loop_source && offset + (end-start)*rate > take.length_seconds + 1e-6)
          throw Error("请分段读取，不要跨越循环边界。");
      }
      if (end != null && !(end > start)) throw Error("音频区间无效。");
      if (params.full_song) {
        const timeline = source === "take";
        const axis = params.audio_plot ? await beatAxis(readAnalysisData, params.bpm, timeline) : null;
        const { result, image } = await analyzeSong(file, { offset, start, rate, timeline, axis,
          length: timeline ? (end-start)*rate : null, signal: options instanceof AbortSignal ? options : options.signal });
        const reply = toolResult({ ok: true, contract: result.contract, result });
        if (image) reply.content.push(image);
        return reply;
      }
      const maxSeconds = Math.min(params.max_seconds ?? 120, end == null ? 120 : (end-start)*rate);
      const pcm = await readAudioFile(file, { startSeconds:offset, maxSeconds });
      return await respond({ok:true,contract:"openreaper.dsp_analysis.v1",result:analyzePcm(pcm.samples,{...pcm,channelDetail:params.channel_detail})},
        pcm,start,rate,source === "take" ? "timeline" : "source");
    }
    if (source === "items" || source === "track") {
      const targetRefs = Array.isArray(params.item_refs) ? params.item_refs : undefined;
      const input = {
        profile: params.profile ?? "full",
        target: "selected",
        ...(targetRefs?.length ? { target_refs: targetRefs } : {}),
        ...(params.start_seconds !== undefined || params.end_seconds !== undefined
          ? { range: { start_seconds: params.start_seconds ?? 0, end_seconds: params.end_seconds } } : {}),
        limit: params.limit ?? 32,
        channel_policy: "combined",
        output: "compact",
      };
      const result = await executeCallTemplate("dsp-items", {
        id: "macro.items.analyze", input,
      }, options);
      return result;
    }
    if (!["recent_master", "midi_playback"].includes(source)) {
      throw new Error("source 必须是 recent_master、midi_playback、file、take、mix、media_explorer、items 或 track。");
    }
    const seconds = Number(params.seconds ?? 2);
    const offsetSeconds = Number(params.offset_seconds ?? 0);
    const capture = await executeCallTemplate("dsp-recent", {
      id: "template.analysis.listen_recent_audio",
      input: { seconds, offset_seconds: offsetSeconds },
    }, { ...options, rawAudio: true });
    const payload = JSON.parse(capture.content?.[0]?.text ?? "{}");
    if (!payload.ok) return capture;
    const audio = payload.result?.audio_content;
    if (!audio?.data || audio.format !== "wav") throw new Error("Bridge 没有返回可分析的 WAV。");
    const bytes = Buffer.from(audio.data, "base64");
    const wav = parseWav(bytes, source);
    if (!wav) {
      // The Bridge listener always emits PCM WAV; keep the error typed if a future
      // listener changes its encoding instead of silently guessing.
      throw new Error("Bridge WAV 格式无法解析。");
    }
    const dsp = analyzePcm(wav.samples, wav);
    const result = structuredClone(payload);
    delete result.result.audio_content;
    result.result.dsp = dsp;
    result.result.source = source;
    if (source === "midi_playback" && params.take_ref) {
      const midi = await executeCallTemplate("dsp-midi", {
        id: "template.midi.read_take_event_counts", refs: { take_ref: params.take_ref }, input: {},
      }, options);
      try { result.result.midi = JSON.parse(midi.content?.[0]?.text ?? "{}").result ?? null; } catch { result.result.midi = null; }
    }
    return await respond(result,wav,-offsetSeconds-seconds,1,"cache");
  } catch (error) {
    return toolResult({ ok: false, contract: "openreaper.dsp_analysis.v1",
      error: { code: "DSP_ANALYSIS_FAILED", message: String(error?.message ?? error).slice(0, 360), recoverable: true } }, { isError: true });
  }
}

/** Render a bounded target to the managed root without opening REAPER's Render dialog. */
export async function executeSilentExport(_id, params = {}, options = {}) {
  const input = {
    target_kind: params.target_kind,
    ...(params.target_binding ? { target_binding: params.target_binding } : {}),
    ...(params.refs ? { refs: params.refs } : {}),
    ...(params.region_refs ? { region_refs: params.region_refs } : {}),
    ...(params.item_refs ? { item_refs: params.item_refs } : {}),
    ...(params.track_refs ? { track_refs: params.track_refs } : {}),
    format: "wav",
    output_policy: "openreaper_managed_render_root",
    collision_policy: params.collision_policy ?? "fail_if_exists",
    sample_rate_hz: params.sample_rate_hz ?? 48000,
    channel_count: params.channel_count ?? 2,
    wav_bit_depth: params.wav_bit_depth ?? 24,
    max_targets: params.max_targets ?? 1,
    output_basename: params.output_basename ?? `openreaper_silent_export_${process.pid}_${Date.now()}`,
    dry_run: false,
    compact_response: true,
  };
  if (!input.target_kind && !input.target_binding) {
    return toolResult({ ok: false, error: { code: "RENDER_TARGET_REQUIRED", message: "silent_export 需要 target_kind 或 target_binding。", recoverable: false } }, { isError: true });
  }
  return executeCallTemplate("silent-export", { id: "macro.render.targets", input }, { timeoutMs: options.timeoutMs ?? 300_000 });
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
    const hasExplicitSamples = Array.isArray(params.times_seconds) || params.start_seconds !== undefined ||
      params.end_seconds !== undefined || params.sample_count !== undefined || params.layout !== undefined ||
      params.detail_indices !== undefined || params.audio_plot || params.audio_layout || params.interval_seconds !== undefined;
    let nativeFailure = null;
    const analysisMode = params.analysis ?? "auto";
    if (analysisMode === "native" && hasExplicitSamples) {
      return failure("原生视频分析不支持指定区间或密集帧数量；请使用 analysis:frames。 ");
    }
    if (analysisMode === "native" || (analysisMode === "auto" && !hasExplicitSamples)) {
      const native = await analyzeCapturedVideo({ filePath: file, question: params.question,
        signal: params.signal, forceNative: analysisMode === "native" });
      if (native.ok) {
        return {
          content: [{ type: "text", text: JSON.stringify({ ok: true, take_ref, analysis: native }) }],
          details: { source: "openreaper-studio-video-native" },
        };
      }
      nativeFailure = native.error ?? { code: "VIDEO_NATIVE_FAILED", message: "原生视频请求失败。" };
      if (analysisMode === "native") return failure(nativeFailure.message);
    }
    const timeline = Boolean(take_ref && params.time_base !== "source");
    const duration = timeline ? source?.item_length_seconds : source?.length_seconds ?? await videoDuration(file);
    const itemStart = timeline ? source?.item_position_seconds : 0;
    const hasRange = params.start_seconds !== undefined || params.end_seconds !== undefined;
    if (Array.isArray(params.times_seconds) && (hasRange || params.sample_count !== undefined)) {
      return failure("times_seconds 和 start_seconds/end_seconds/sample_count 不能同时使用。");
    }
    const start = params.start_seconds ?? itemStart;
    const end = params.end_seconds ?? (duration > 0 ? itemStart + duration : undefined);
    const position = t => timeline ? sourceTime(source, t) : t;
    const rate = timeline ? source.playrate : 1;
    const image = sheet => ({ type:"image", data:sheet.data.toString("base64"), mimeType:"image/jpeg" });
    const plot = async (a, b) => {
      if (!params.audio_plot && !params.audio_layout) return {};
      try {
        if (!(b > a) || (b-a)*rate > 120 || (timeline && source.loop_source))
          throw Error("请选择不超过 120 秒的非循环音频区间。");
        const pcm = await readAudioFile(file, { startSeconds:position(a), maxSeconds:(b-a)*rate });
        const axis = await beatAxis(readAnalysisData, params.bpm, timeline);
        return await audioPlot(pcm, a, rate, timeline ? "timeline" : "source", axis);
      } catch (error) { return {info:{unavailable:error.message}}; }
    };
    if (params.layout === "dense" || params.interval_seconds !== undefined) {
      const size = params.sample_count ?? 100, page = params.page ?? 1, count = params.page_count ?? 1;
      const step = params.interval_seconds ?? (end-start)/size;
      const span = step*size;
      const total = params.interval_seconds == null ? 1 : Math.ceil((end-start)/span);
      if (!(end > start) || !(step > 0) || !Number.isSafeInteger(total) || params.times_seconds ||
          ![page,count,size].every(Number.isInteger) || page < 1 || page > total ||
          count < 1 || count > 3 || size < 1 || size > 144) return failure("密集扫片区间或分页参数无效。");
      const pages = [], images = [];
      for (let n=page; n<=Math.min(total,page+count-1); n++) {
        const a = start + (n-1)*span, b = Math.min(end,a+span);
        const cells = Math.min(size, Math.ceil((b-a)/step));
        const samples = Array.from({length:cells}, (_,i) => ({
          seconds:position((a+i*step+Math.min(b,a+(i+1)*step))/2),
        }));
        const audio = await plot(a,b);
        const sheet = await createVideoContactSheet(file, samples, {
          denseRange:{start:position(a),duration:(b-a)*rate,step:step*rate,wraps:timeline && source.loop_source},
          audioJpeg:audio.image && Buffer.from(audio.image.data,"base64"),
        });
        images.push(image(sheet));
        pages.push({page:n,count:cells,start_seconds:a,end_seconds:b,columns:sheet.columns,rows:sheet.rows,audio_plot:audio.info});
      }
      const info = {ok:true,sampling:params.interval_seconds ? "interval":"overview",pages,total_pages:total,
        next_page:page+count<=total ? page+count:null,max_request_seconds:3*span};
      return {content:[{type:"text",text:JSON.stringify(info)},...images],details:{source:"openreaper-studio-video-dense"}};
    }
    const audio = await plot(start,end);
    if (params.audio_layout === "audio_only") {
      if (!audio.image) return failure(audio.info.unavailable);
      return {content:[{type:"text",text:JSON.stringify({ok:true,frames:[],layout:"audio_only",audio_plot:audio.info})},audio.image]};
    }
    const times = params.times_seconds ?? (end == null && !hasRange && !params.sample_count
      ? [itemStart] : sampleVideoTimes(start,end,params.sample_count ?? 10));
    const positions = times.map(position);
    const frames = await extractVideoFrames(file, positions);
    const layout = params.layout ?? "sheet";
    if (!["sheet", "separate", "sheet_with_details"].includes(layout)) {
      return failure("layout 必须是 sheet、separate 或 sheet_with_details。");
    }
    const detailIndices = params.detail_indices ?? [];
    if (!Array.isArray(detailIndices) || detailIndices.length > 4 ||
        detailIndices.some(index => !Number.isInteger(index) || index < 1 || index > frames.length)) {
      return failure("detail_indices 只能指定 1 到 4 个有效帧序号。");
    }
    if (layout !== "sheet_with_details" && detailIndices.length > 0) {
      return failure("detail_indices 需要配合 layout:sheet_with_details 使用。");
    }
    const combine = audio.image && params.audio_layout !== "separate" && layout !== "separate";
    const sheet = layout !== "separate" ? await createVideoContactSheet(file, frames, {
      audioJpeg:combine ? Buffer.from(audio.image.data,"base64") : undefined,
    }) : null;
    return {
      content: [
        { type:"text", text:JSON.stringify({ok:true, take_ref, ...(nativeFailure ? { video_analysis: { ok: false, ...nativeFailure, fallback: "frames" } } : {}),
          layout, audio_plot:audio.info, marker_hint:"For precise markers re-read the event at higher resolution.", ...(sheet ? { sheet: { columns:sheet.columns, rows:sheet.rows, order:"left-to-right, top-to-bottom; frame labels start at 1" } } : {}),
          frames:frames.map((f,i) => ({ index:i+1, sheet_label:i+1, source_seconds:f.seconds,
            timeline_seconds:timeline ? times[i] : undefined }))}) },
        ...(sheet ? [{type:"image", data:sheet.data.toString("base64"), mimeType:"image/jpeg"}] : []),
        ...(audio.image && !combine ? [audio.image] : []),
        ...(layout === "separate" ? frames.map(f => ({type:"image", data:f.data.toString("base64"), mimeType:"image/jpeg"})) :
          detailIndices.map(index => ({type:"image", data:frames[index - 1].data.toString("base64"), mimeType:"image/jpeg"}))),
      ],
      details:{source:sheet ? "openreaper-studio-video-contact-sheet" : "openreaper-studio-video-frames"},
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
