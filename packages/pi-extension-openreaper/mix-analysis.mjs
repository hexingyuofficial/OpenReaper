import { execFile } from "node:child_process";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { beatAxis, decodeWithFfmpeg, DSP_ANALYSIS_SAMPLE_RATE as SR } from "./dsp-analysis.mjs";
import { findFfmpeg } from "./media-frames.mjs";
import { analyzeCapturedAudio } from "./listen.mjs";

function ffmpeg(input, args) {
  const bin = findFfmpeg();
  if (!bin) throw Error("多轨分析需要 FFmpeg。");
  return new Promise((resolve, reject) => {
    const child = execFile(bin, ["-hide_banner", "-nostats", ...args],
      { encoding: "buffer", timeout: 30000, maxBuffer: 4000000 }, (err, stdout, stderr) => {
        if (err) reject(Error(stderr.toString().slice(-240) || "FFmpeg 分析失败。"));
        else resolve({ data: stdout, log: stderr.toString() });
      });
    child.stdin.on("error", reject);
    child.stdin.end(input);
  });
}

const raw = ["-f", "f32le", "-ar", String(SR), "-ac", "2", "-i", "pipe:0"];
const jpeg = ["-frames:v", "1", "-q:v", "3", "-f", "image2pipe", "-vcodec", "mjpeg", "pipe:1"];
const asBuffer = samples => Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength);
const db = value => value > 0 ? Number((20 * Math.log10(value)).toFixed(2)) : null;

// Each row uses the same scale and the same timeline, including empty regions.
// Preserve float headroom for measurements; only the display clips at full scale.
async function measure(samples, row, start, plot, axis) {
  let peak = 0, sum = 0, first = -1;
  for (let i = 0; i < samples.length; i++) {
    const a = Math.abs(samples[i]);
    if (first < 0 && a > 0.001) first = Math.floor(i / 2);
    peak = Math.max(peak, a);
    sum += a * a;
  }
  row.output_state = row.status === "missing" ? "unreadable"
    : row.status === "empty" || (row.status === "muted" && !row.used) ? "not_generated"
    : !Number.isFinite(peak) ? "unreadable" : peak > 0 ? "audible" : "silent";
  row.peak_dbfs = db(peak);
  row.rms_dbfs = db(Math.sqrt(sum / samples.length));
  row.first_above_minus60_seconds = first < 0 ? null : start + first / SR;
  const input = asBuffer(samples);
  const meter = await ffmpeg(input, [...raw, "-af", "ebur128=framelog=verbose", "-f", "null", "-"]);
  const loudness = meter.log.match(/Integrated loudness:\s*I:\s*(-?[\d.]+) LUFS/);
  row.integrated_lufs = loudness && Number(loudness[1]) > -70 ? Number(loudness[1]) : null;
  if (!plot) return;
  const duration = samples.length / (2 * SR);
  const shift = Math.round(960 * 256 / SR / duration);
  const label = (text, x, y, size = 14) =>
    `drawtext=text='${text}':x=${x}:y=${y}:fontsize=${size}:fontcolor=white`;
  // Only pass plain characters to drawtext. Full names and refs stay in the
  // structured result even if the installed FFmpeg font lacks their glyphs.
  const name = String(row.name ?? "").replace(/[^\p{L}\p{N} ._-]/gu, " ").slice(0, 16).trim();
  const overlays = [
    "pad=1184:186:164:0:color=0x101827",
    label(`#${row.row}  ${row.status.toUpperCase()}`, 8, 10, 15),
    ...(name ? [label(name, 8, 27, 12)] : []),
    label(`${row.integrated_lufs ?? "--"} LUFS`, 8, 46),
    label(`${row.rms_dbfs ?? "--"} RMS`, 8, 65),
    label(`${row.peak_dbfs ?? "--"} PK`, 8, 90),
    label("seconds", 8, 141), label("beat (QN)", 8, 162),
    label("24k", 1132, 44), label("3k", 1132, 83), label("0 Hz", 1132, 124),
  ];
  for (let i = 0; i <= 8; i++) {
    const x = 164 + i * 120;
    const beat = axis.at(start + duration * i / 8);
    overlays.push(label(beat?.toFixed(2) ?? "--", `${x}-tw/2`, 162));
    overlays.push(`drawbox=x=${x}:y=0:w=1:h=136:color=white@0.3:t=fill`,
      label((start + duration * i / 8).toFixed(3), `${x}-tw/2`, 141));
  }
  const graph = [
    "[0:a]asplit[w][s]",
    "[w]showwavespic=s=960x40:colors=0x5de4ea:scale=sqrt:filter=peak:draw=full,format=rgb24[wave]",
    `[s]apad=pad_len=256,showspectrumpic=s=${960 + shift}x256:legend=0:color=magma:scale=log:drange=90,format=rgb24,crop=960:256:${shift}:0,split[hi][lo]`,
    // Give the bottom 3 kHz more space than a linear 0–24 kHz strip.
    "[hi]crop=960:224:0:0,scale=960:48[upper]",
    "[lo]crop=960:32:0:224,scale=960:48[lower]",
    "[upper][lower]vstack[spec]",
    "[wave][spec]vstack," + overlays.join(","),
  ].join(";");
  const rendered = await ffmpeg(input, [...raw, "-filter_complex", graph, ...jpeg]);
  return rendered.data;
}

function selectTracks(tracks, params) {
  let rows = tracks;
  if (params.folder_ref) {
    const index = tracks.findIndex(t => t.track_ref === params.folder_ref);
    let depth = tracks[index]?.folder_depth;
    if (!(depth > 0)) throw Error("未找到指定文件夹轨道。");
    rows = [];
    for (const track of tracks.slice(index + 1)) {
      rows.push(track);
      depth += track.folder_depth;
      if (depth <= 0) break;
    }
  }
  if (params.track_refs?.length) {
    const wanted = new Set(params.track_refs);
    rows = rows.filter(t => wanted.has(t.track_ref));
    if (rows.length !== wanted.size) throw Error("有轨道不在所选范围内，请刷新轨道引用。");
  }
  return rows;
}

async function mixItem(samples, item, take, track, start, end) {
  if (item.reverse || item.play_all_takes || !take?.filename || take.offline || !(take.playrate > 0))
    throw Error("不支持反向、多 Take 同播或不可用的音源。");
  const pos = item.position_seconds, stop = pos + item.length_seconds;
  const from = Math.max(start, pos), to = Math.min(end, stop);
  const rate = take.playrate;
  let offset = take.start_offset_seconds + (from - pos) * rate;
  let span = (to - from) * rate;
  const loop = take.loop_source && take.length_seconds > 0;
  if (loop) offset %= take.length_seconds;
  const wraps = loop && offset + span > take.length_seconds + 1e-6;
  if (wraps) span = take.length_seconds;
  if (span > 120 || !(offset >= 0)) throw Error("源读取范围超过限制，请缩短区间。");
  const pcm = await decodeWithFfmpeg(take.filename, { startSeconds: wraps ? 0 : offset, maxSeconds: span });
  const gain = (track.volume ?? 1) * 10 ** (((item.volume_db ?? 0) + (item.take_volume_db ?? 0)) / 20);
  const frames = pcm.samples.length / 2;
  const begin = Math.round((from - start) * SR);
  for (let i = begin; i < Math.round((to - start) * SR); i++) {
    const t = start + i / SR;
    const source = Math.floor((i - begin) * rate + (wraps ? offset * SR : 0));
    if (!wraps && source >= frames) break;
    const j = (source % frames) * 2;
    const fade = Math.max(0, Math.min(1, item.fade_in_seconds ? (t - pos) / item.fade_in_seconds : 1,
      item.fade_out_seconds ? (stop - t) / item.fade_out_seconds : 1));
    samples[2 * i] += gain * fade * pcm.samples[j];
    samples[2 * i + 1] += gain * fade * pcm.samples[j + 1];
  }
}

async function audition(samples, params, signal) {
  const clip = samples.subarray(0, SR * 2 * 3);
  const { data } = await ffmpeg(asBuffer(clip), [...raw, "-ar", "24000", "-c:a", "pcm_s16le", "-f", "wav", "pipe:1"]);
  // A pipe is nonseekable, so finalize the WAV length fields for the receiver.
  const dataChunk = data.indexOf("data", 36);
  if (dataChunk < 0) throw Error("试听 WAV 无效。");
  data.writeUInt32LE(data.length - 8, 4);
  data.writeUInt32LE(data.length - dataChunk - 8, dataChunk + 4);
  const result = { seconds: clip.length / (2 * SR) };
  if (params.preview === true) {
    const dir = await mkdtemp(path.join(os.tmpdir(), "openreaper-preview-"));
    try {
      const file = path.join(dir, "preview.wav");
      await writeFile(file, data, { mode: 0o600 });
      if (process.platform === "win32") {
        await promisify(execFile)("powershell.exe", ["-NoProfile","-NonInteractive","-Command",
          "$ErrorActionPreference='Stop'; (New-Object System.Media.SoundPlayer $env:OR_PREVIEW).PlaySync()"],
          {env:{...process.env,OR_PREVIEW:file},windowsHide:true,timeout:8000,signal});
      } else await promisify(execFile)("/usr/bin/afplay", [file], { timeout: 8000, signal });
      result.local_playback = "completed";
    } catch { result.local_playback = "unavailable"; }
    finally { await rm(dir, { recursive: true, force: true }); }
  }
  if (params.listen === true) {
    const heard = await analyzeCapturedAudio({ ok: true, result: {
      audio_content: { format: "wav", data: data.toString("base64") },
    } }, { question: params.listening_question, signal });
    result.listening = heard.ok ? heard.result.listening : { heard_audio: false, error: heard.error };
  }
  return result;
}

export async function analyzeComparison(params, read, vision, signal, renderMidiTrack = null) {
  const library = params.source === "media_explorer";
  const start = params.start_seconds ?? 0, end = params.end_seconds ?? start + 10;
  const size = params.page_size ?? 6, page = params.page ?? 1;
  if (![start, end].every(Number.isFinite) || start < 0 || end > 86400 || end - start < 0.05 || end - start > 120)
    throw Error("请指定 0.05–120 秒的有效区间。");
  if (!Number.isInteger(size) || size < 1 || size > 12 || !Number.isInteger(page) || page < 1)
    throw Error("page 从 1 开始，page_size 为 1–12。");
  const auditionRequested = params.preview === true || params.listen === true;
  if (auditionRequested && (!library || !params.file_ref || params.query))
    throw Error("试听或听感分析请指定一个 Media Explorer 搜索结果 file_ref。");
  let targets, pagination, truncated;
  if (library && params.query) {
    if (params.file_ref || page !== 1) throw Error("搜索用 cursor 翻页，单个素材请只传 file_ref。");
    const search = await read("macro.media.place_assets", {
      mode: "search_library", query: params.query, page_size: size, ...(params.cursor ? { cursor: params.cursor } : {}),
    });
    targets = search.results;
    pagination = search.page;
  } else if (library) {
    if (!params.file_ref?.startsWith("file:path:") || !path.isAbsolute(params.file_ref.slice(10)))
      throw Error("请提供 Media Explorer 查询 query 或结果 file_ref。");
    targets = [{ path: params.file_ref.slice(10), file_ref: params.file_ref }];
    pagination = { total: 1 };
  } else {
    const mixer = await read("template.tracks.read_mixer_controls", { limit: 513 });
    const tracks = selectTracks(mixer.tracks, params);
    truncated = mixer.truncated;
    const total = Math.ceil(tracks.length / size);
    if (page > total) throw Error(`当前范围有 ${tracks.length} 条轨道，共 ${total} 页。`);
    targets = tracks.slice((page - 1) * size, page * size);
    pagination = { total: tracks.length, total_pages: total, page, next_page: page < total ? page + 1 : null };
  }
  const rows = [], strips = [];
  const plot = vision && params.audio_plot !== false;
  const axis = await beatAxis(read, params.bpm, !library);
  let budget = 64;
  for (const target of targets) {
    signal?.throwIfAborted();
    const row = { row: rows.length + 1, name: library ? path.basename(target.path) : target.name,
      track_ref: target.track_ref, file_ref: target.file_ref, status: "empty" };
    const samples = new Float32Array(Math.round((end - start) * SR) * 2);
    if (library) {
      try {
        if (target.available === false || !path.isAbsolute(target.path) || !(await stat(target.path)).isFile()) throw Error("素材离线。");
        const pcm = await decodeWithFfmpeg(target.path, { startSeconds: start, maxSeconds: end - start });
        const clip = pcm.samples.subarray(0, samples.length);
        samples.set(clip);
        row.duration_seconds = clip.length / (2 * SR);
        row.status = "asset";
        if (auditionRequested) {
          try { row.audition = await audition(clip, params, signal); }
          catch (error) { row.audition = { heard_audio: false, error: error.message.slice(0, 160) }; }
        }
      } catch (error) { row.status = "missing"; row.reason = error.message.slice(0, 160); }
    } else {
      row.fader_linear = target.volume;
      row.muted = target.muted;
      const list = await read("template.items.list_items_on_track", { limit: 128, include_take_summary: true },
        { track_ref: target.track_ref });
      row.items_truncated = Boolean(list.truncated);
      row.used = 0;
      row.skipped = 0;
      row.midi_items = 0;
      for (const item of list.items) {
        if (item.muted || item.position_seconds >= end || item.position_seconds + item.length_seconds <= start) continue;
        signal?.throwIfAborted();
        try {
          if (!item.active_take_ref) throw Error("无活动 Take。");
          if (budget-- <= 0) throw Error("本页超过 64 个素材，请缩短时间或减少每页轨道数。");
          const take = await read("template.media.read_take_source", {}, { take_ref: item.active_take_ref });
          if (String(take.source_type ?? "").toUpperCase().includes("MIDI")) {
            row.midi_items++;
            continue;
          }
          await mixItem(samples, item, take, target, start, end);
          row.used++;
        } catch (error) { row.skipped++; row.reason ??= error.message.slice(0, 160); }
      }
      if (row.midi_items > 0) {
        try {
          if (typeof renderMidiTrack !== "function") throw Error("MIDI 轨静默渲染不可用。");
          const rendered = await renderMidiTrack(target.track_ref, start, end, signal);
          const count = Math.min(rendered.samples.length, samples.length);
          if (!count) throw Error("渲染文件没有可读采样。");
          // The stem includes audio items on hybrid tracks as well.
          samples.fill(0);
          samples.set(rendered.samples.subarray(0, count));
          row.used += row.midi_items;
          row.rendered_midi = true;
          row.status = "rendered";
        } catch (error) {
          signal?.throwIfAborted();
          samples.fill(0);
          row.status = "missing";
          row.reason = error.message.slice(0, 160);
        }
      } else {
        row.status = row.skipped || row.items_truncated ? (row.used ? "partial" : "missing")
          : row.muted ? "muted" : row.used ? "track" : "empty";
      }
    }
    const strip = await measure(samples, row, start, plot, axis);
    if (row.status === "missing") row.integrated_lufs = row.peak_dbfs = row.rms_dbfs = null;
    if (strip) strips.push(strip);
    rows.push(row);
  }
  const result = { beat_axis: axis.info, source: params.source, start_seconds: start, end_seconds: end, pagination, tracks_truncated: truncated,
    basis: library ? "Source seconds, short files zero-padded to common window. Preview/listen uses up to 3 actual seconds."
      : "Audio-only rows use active Takes, static item/take/fader gains and linear fades. MIDI rows use REAPER-rendered track output. Muted tracks shown in isolation. Static audio rows omit plugins, sends, folder sums, automation, pan and pitch preservation. Partial/missing rows are not final mix levels.",
    units: "Integrated LUFS, RMS and sample peak dBFS. LUFS may be null below gate. output_state measures this window only; audible means nonzero peak. Rows in order, matched scales.", rows };
  if (!vision && params.audio_plot !== false) result.plot_unavailable = "当前模型不能看图。";
  if (!strips.length) return { result };
  const sheet = await ffmpeg(Buffer.concat(strips), ["-f", "mjpeg", "-i", "pipe:0",
    "-vf", `tile=1x${strips.length}:nb_frames=${strips.length}:padding=2`, ...jpeg]);
  return { result, image: { type: "image", mimeType: "image/jpeg", data: sheet.data.toString("base64") } };
}
