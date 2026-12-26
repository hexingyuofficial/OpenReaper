import { readFile, stat } from "node:fs/promises";
import { execFile, spawn } from "node:child_process";
import path from "node:path";
import { findFfmpeg } from "./media-frames.mjs";

export const DSP_ANALYSIS_CONTRACT = "openreaper.dsp_analysis.v1";
export const DSP_ANALYSIS_SAMPLE_RATE = 48_000;
export const DSP_ANALYSIS_MAX_SECONDS = 120;
const MAX_DECODE_BYTES = 96 * 1024 * 1024;
const EPSILON = 1e-12;

function db(value) {
  return 20 * Math.log10(Math.max(EPSILON, value));
}

function finite(value, fallback = 0) {
  return Number.isFinite(value) ? value : fallback;
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

// Reuse twiddle factors across the thousands of windows in a song.
const FFT_SIZE = 1024;
const fftCos = Float64Array.from({ length: FFT_SIZE / 2 }, (_, i) => Math.cos(-2 * Math.PI * i / FFT_SIZE));
const fftSin = Float64Array.from({ length: FFT_SIZE / 2 }, (_, i) => Math.sin(-2 * Math.PI * i / FFT_SIZE));

function spectrum(samples, sampleRate, channels, frameCount, aggregate, selectedChannel = null) {
  const n = FFT_SIZE;
  if (frameCount < n) return { centroid_hz: null, dominant_frequency_hz: null, bands_db: {} };
  const windows = Math.min(24, Math.max(1, Math.floor(frameCount / n)));
  const hop = Math.max(1, Math.floor((frameCount - n) / Math.max(1, windows - 1)));
  const sums = new Float64Array(n / 2);
  const hann = Float64Array.from({ length: n }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (n - 1)));
  const bitReversed = new Uint16Array(n);
  for (let i = 0; i < n; i += 1) {
    let value = i;
    let reversed = 0;
    for (let bit = 0; bit < 10; bit += 1) { reversed = (reversed << 1) | (value & 1); value >>>= 1; }
    bitReversed[i] = reversed;
  }
  const real = new Float64Array(n);
  const imag = new Float64Array(n);
  for (let window = 0; window < windows; window += 1) {
    const start = Math.min(frameCount - n, window * hop);
    for (let channel = selectedChannel ?? 0; channel < (selectedChannel == null ? channels : selectedChannel + 1); channel += 1) {
      for (let i = 0; i < n; i += 1) {
        const value = (samples[(start + i) * channels + channel] ?? 0) * hann[i];
        real[bitReversed[i]] = value;
        imag[bitReversed[i]] = 0;
      }
      for (let size = 2; size <= n; size *= 2) {
        const half = size / 2;
        for (let base = 0; base < n; base += size) {
          for (let offset = 0; offset < half; offset += 1) {
            const index = offset * n / size;
            const wr = fftCos[index];
            const wi = fftSin[index];
            const even = base + offset;
            const odd = even + half;
            const tr = wr * real[odd] - wi * imag[odd];
            const ti = wr * imag[odd] + wi * real[odd];
            real[odd] = real[even] - tr;
            imag[odd] = imag[even] - ti;
            real[even] += tr;
            imag[even] += ti;
          }
        }
      }
      for (let bin = 1; bin < n / 2; bin += 1) {
        const magnitude = Math.sqrt(real[bin] * real[bin] + imag[bin] * imag[bin]) / (selectedChannel == null ? channels : 1);
        sums[bin] += magnitude;
      }
    }
  }
  if (aggregate) {
    aggregate.windows += windows;
    for (let i = 1; i < sums.length; i++) aggregate.sums[i] += sums[i];
  }
  return summarizeSpectrum(sums, windows, sampleRate);
}

function summarizeSpectrum(sums, windows, sampleRate) {
  const n = sums.length * 2;
  const bands = [
    [20, 60, "sub"], [60, 250, "bass"], [250, 500, "low_mid"],
    [500, 2_000, "mid"], [2_000, 4_000, "high_mid"],
    [4_000, 8_000, "presence"], [8_000, 20_000, "air"],
  ];
  let totalMagnitude = 0, weightedFrequency = 0;
  for (let i = 1; i < sums.length; i++) {
    totalMagnitude += sums[i];
    weightedFrequency += sums[i] * i * sampleRate / n;
  }
  let dominantBin = 1;
  for (let bin = 2; bin < sums.length; bin += 1) {
    if (sums[bin] > sums[dominantBin]) dominantBin = bin;
  }
  const bandDb = {};
  for (const [low, high, name] of bands) {
    let magnitude = 0;
    for (let bin = 1; bin < sums.length; bin += 1) {
      const frequency = bin * sampleRate / n;
      if (frequency >= low && frequency < high) magnitude += sums[bin];
    }
    bandDb[name] = Number(db(magnitude / Math.max(1, windows * n)).toFixed(2));
  }
  return {
    centroid_hz: totalMagnitude > EPSILON ? Number((weightedFrequency / totalMagnitude).toFixed(2)) : null,
    dominant_frequency_hz: totalMagnitude > EPSILON ? Number((dominantBin * sampleRate / n).toFixed(2)) : null,
    bands_db: bandDb,
  };
}

export function analyzePcm(samples, { sampleRate, channels, source = "unknown", maxSegments = 120, channelDetail = false } = {}) {
  if (!(samples instanceof Float32Array) || !Number.isInteger(sampleRate) || sampleRate <= 0 ||
      !Number.isInteger(channels) || channels < 1) throw new Error("DSP samples are invalid.");
  const frameCount = Math.floor(samples.length / channels);
  if (!frameCount) throw new Error("音频没有可分析的采样帧。");
  let sum = 0;
  let sumLeft = 0;
  let sumRight = 0;
  let cross = 0;
  let peak = 0;
  let truePeak = 0;
  const previous = new Float64Array(channels);
  let clippedFrames = 0;
  let silentFrames = 0;
  let dc = 0;
  let min = Infinity;
  let max = -Infinity;
  const segments = [];
  const segmentFrames = Math.max(1, Math.floor(sampleRate));
  for (let frame = 0; frame < frameCount; frame += 1) {
    const left = clamp(finite(samples[frame * channels]), -1, 1);
    const right = channels > 1 ? clamp(finite(samples[frame * channels + 1]), -1, 1) : left;
    let mono = 0;
    let framePower = 0;
    let abs = 0;
    for (let channel = 0; channel < channels; channel += 1) {
      const value = clamp(finite(samples[frame * channels + channel]), -1, 1);
      const magnitude = Math.abs(value);
      mono += value / channels;
      framePower += value * value / channels;
      abs = Math.max(abs, magnitude);
      truePeak = Math.max(truePeak, magnitude, Math.abs((value + previous[channel]) * 0.5));
      previous[channel] = value;
    }
    sumLeft += left * left;
    sumRight += right * right;
    cross += left * right;
    sum += framePower;
    dc += mono;
    peak = Math.max(peak, abs);
    min = Math.min(min, mono);
    max = Math.max(max, mono);
    if (abs >= 0.999) clippedFrames += 1;
    if (abs < 0.001) silentFrames += 1;
    if ((frame + 1) % segmentFrames === 0 || frame === frameCount - 1) {
      const segmentStart = frame - ((frame % segmentFrames));
      const count = frame - segmentStart + 1;
      let segmentSum = 0;
      let segmentPeak = 0;
      for (let i = segmentStart; i <= frame; i += 1) {
        let framePower = 0;
        for (let channel = 0; channel < channels; channel += 1) {
          const value = clamp(finite(samples[i * channels + channel]), -1, 1);
          framePower += value * value / channels;
          segmentPeak = Math.max(segmentPeak, Math.abs(value));
        }
        segmentSum += framePower;
      }
      if (segments.length < maxSegments) segments.push({
        start_seconds: Number((segmentStart / sampleRate).toFixed(3)),
        end_seconds: Number(((frame + 1) / sampleRate).toFixed(3)),
        rms_dbfs: Number(db(Math.sqrt(segmentSum / count)).toFixed(2)),
        peak_dbfs: Number(db(segmentPeak).toFixed(2)),
      });
    }
  }
  const rms = Math.sqrt(sum / frameCount);
  const rmsLeft = Math.sqrt(sumLeft / frameCount);
  const rmsRight = Math.sqrt(sumRight / frameCount);
  const correlationDenominator = Math.sqrt(sumLeft * sumRight);
  const correlation = correlationDenominator > EPSILON ? clamp(cross / correlationDenominator, -1, 1) : 0;
  const duration = frameCount / sampleRate;
  const spectrumFacts = spectrum(samples, sampleRate, channels, frameCount);
  const perChannel = channelDetail ? Array.from({ length: channels }, (_, channel) => {
    let power = 0, channelPeak = 0;
    for (let frame = 0; frame < frameCount; frame++) {
      const value = clamp(finite(samples[frame * channels + channel]), -1, 1);
      power += value * value;
      channelPeak = Math.max(channelPeak, Math.abs(value));
    }
    return { channel: channel + 1, label: channels === 2 ? (channel === 0 ? "L" : "R") : `CH${channel + 1}`,
      rms_dbfs: Number(db(Math.sqrt(power / frameCount)).toFixed(2)),
      peak_dbfs: Number(db(channelPeak).toFixed(2)),
      ...spectrum(samples, sampleRate, channels, frameCount, undefined, channel) };
  }) : undefined;
  const levels = segments.map(segment => segment.rms_dbfs).sort((a, b) => a - b);
  const lowLevel = levels[Math.floor((levels.length - 1) * 0.1)] ?? db(rms);
  const highLevel = levels[Math.floor((levels.length - 1) * 0.95)] ?? db(rms);
  return {
    contract: DSP_ANALYSIS_CONTRACT,
    source,
    sample_rate: sampleRate,
    channels,
    ...(perChannel ? { channel_detail: perChannel } : {}),
    duration_seconds: Number(duration.toFixed(3)),
    frames: frameCount,
    measurement_basis: "RMS and spectrum use channel-averaged power; stereo correlation uses the first two channels; true peak is a linear-interpolation approximation",
    metrics: {
      rms_dbfs: Number(db(rms).toFixed(2)),
      left_rms_dbfs: Number(db(rmsLeft).toFixed(2)),
      right_rms_dbfs: Number(db(rmsRight).toFixed(2)),
      peak_dbfs: Number(db(peak).toFixed(2)),
      true_peak_dbfs_approx: Number(db(truePeak).toFixed(2)),
      crest_factor_db: Number((db(peak) - db(rms)).toFixed(2)),
      dynamic_range_db: Number((highLevel - lowLevel).toFixed(2)),
      dc_offset: Number((dc / frameCount).toFixed(6)),
      min_sample: Number(min.toFixed(6)),
      max_sample: Number(max.toFixed(6)),
      clipped_frames: clippedFrames,
      clipped_ratio: Number((clippedFrames / frameCount).toFixed(6)),
      silence_ratio: Number((silentFrames / frameCount).toFixed(6)),
      stereo_correlation: Number(correlation.toFixed(4)),
      ...spectrumFacts,
    },
    segments,
    segments_truncated: Math.ceil(frameCount / segmentFrames) > segments.length,
  };
}

export function parseWav(buffer, source, maxSeconds = DSP_ANALYSIS_MAX_SECONDS, startSeconds = 0) {
  if (buffer.length < 44 || buffer.toString("ascii", 0, 4) !== "RIFF" || buffer.toString("ascii", 8, 12) !== "WAVE") return null;
  let offset = 12;
  let format = null;
  let dataStart = -1;
  let dataSize = 0;
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString("ascii", offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    offset += 8;
    if (id === "fmt " && size >= 16 && offset + size <= buffer.length) {
      format = { tag: buffer.readUInt16LE(offset), channels: buffer.readUInt16LE(offset + 2),
        sampleRate: buffer.readUInt32LE(offset + 4), bits: buffer.readUInt16LE(offset + 14), blockAlign: buffer.readUInt16LE(offset + 12) };
    } else if (id === "data") {
      dataStart = offset;
      dataSize = Math.min(size, buffer.length - offset);
      break;
    }
    offset += size + (size % 2);
  }
  if (!format || dataStart < 0 || ![1, 3].includes(format.tag) || format.channels < 1 || format.channels > 8) return null;
  const bytesPerSample = format.bits / 8;
  if (![1, 2, 3, 4].includes(bytesPerSample) || format.blockAlign < bytesPerSample * format.channels) return null;
  const totalFrames = Math.floor(dataSize / format.blockAlign);
  const firstFrame = Math.min(totalFrames, Math.floor(format.sampleRate * clamp(startSeconds, 0, 86_400)));
  const frames = Math.min(totalFrames - firstFrame, Math.floor(format.sampleRate * maxSeconds));
  const samples = new Float32Array(frames * format.channels);
  for (let frame = 0; frame < frames; frame += 1) {
    for (let channel = 0; channel < format.channels; channel += 1) {
      const position = dataStart + (firstFrame + frame) * format.blockAlign + channel * bytesPerSample;
      let value;
      if (format.tag === 3 && bytesPerSample === 4) value = buffer.readFloatLE(position);
      else if (bytesPerSample === 1) value = (buffer[position] - 128) / 128;
      else if (bytesPerSample === 2) value = buffer.readInt16LE(position) / 32768;
      else if (bytesPerSample === 3) {
        let integer = buffer[position] | (buffer[position + 1] << 8) | (buffer[position + 2] << 16);
        if (integer & 0x800000) integer |= 0xff000000;
        value = integer / 8388608;
      } else value = buffer.readInt32LE(position) / 2147483648;
      samples[frame * format.channels + channel] = clamp(finite(value), -1, 1);
    }
  }
  return { samples, sampleRate: format.sampleRate, channels: format.channels, source };
}

export function decodeWithFfmpeg(filePath, { maxSeconds = DSP_ANALYSIS_MAX_SECONDS, startSeconds = 0,
  ffmpeg = findFfmpeg(), timeoutMs = 30_000 } = {}) {
  if (!ffmpeg) throw new Error("未找到 FFmpeg，无法解码该音频文件。");
  return new Promise((resolve, reject) => {
    const args = ["-hide_banner", "-loglevel", "error", "-nostdin",
      ...(startSeconds > 0 ? ["-ss", String(startSeconds)] : []), "-protocol_whitelist", "file,pipe", "-i", filePath, "-t", String(maxSeconds),
      "-map", "0:a:0", "-af", "aresample=first_pts=0", "-ac", "2", "-ar", String(DSP_ANALYSIS_SAMPLE_RATE), "-f", "f32le", "pipe:1"];
    let child;
    try { child = spawn(ffmpeg, args, { stdio: ["ignore", "pipe", "pipe"] }); }
    catch (error) { reject(new Error(`无法启动 FFmpeg：${error.message}`)); return; }
    const chunks = [];
    const stderr = [];
    let bytes = 0;
    let settled = false;
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(new Error("音频解码超时。"));
    }, timeoutMs);
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      error ? reject(error) : resolve(value);
    };
    child.stdout.on("data", chunk => {
      bytes += chunk.length;
      if (bytes > MAX_DECODE_BYTES) { child.kill("SIGKILL"); finish(new Error("音频分析输入超过 120 秒限制。")); return; }
      chunks.push(chunk);
    });
    child.stderr.on("data", chunk => { if (Buffer.concat(stderr).length < 4096) stderr.push(chunk); });
    child.on("error", error => finish(new Error(`FFmpeg 启动失败：${error.message}`)));
    child.on("close", code => {
      if (code !== 0 || bytes < 8) {
        const detail = Buffer.concat(stderr).toString("utf8").trim().slice(0, 360);
        finish(new Error(detail || "FFmpeg 无法读取该音频文件。"));
        return;
      }
      const raw = Buffer.concat(chunks);
      const samples = new Float32Array(Math.floor(raw.length / 4));
      for (let i = 0; i < samples.length; i += 1) samples[i] = raw.readFloatLE(i * 4);
      finish(null, { samples, sampleRate: DSP_ANALYSIS_SAMPLE_RATE, channels: 2, source: filePath });
    });
  });
}

export async function readAudioFile(filePath, options = {}) {
  if (typeof filePath !== "string" || !path.isAbsolute(filePath)) throw new Error("音频文件必须是绝对路径。");
  const info = await stat(filePath).catch(() => null);
  if (!info?.isFile()) throw new Error("音频文件不存在或不可读。");
  const source = path.basename(filePath);
  const maxSeconds = Number.isFinite(options.maxSeconds) ? clamp(options.maxSeconds, 1 / DSP_ANALYSIS_SAMPLE_RATE, DSP_ANALYSIS_MAX_SECONDS) : DSP_ANALYSIS_MAX_SECONDS;
  const startSeconds = Number.isFinite(options.startSeconds) ? clamp(options.startSeconds, 0, 86_400) : 0;
  // Only the in-memory WAV parser reads the entire file. Seek larger media with FFmpeg.
  if (info.size <= 512 * 1024 * 1024 && path.extname(filePath).toLowerCase() === ".wav") {
    const wav = parseWav(await readFile(filePath), source, maxSeconds, startSeconds);
    if (wav) return wav;
  }
  return decodeWithFfmpeg(filePath, { ...options, maxSeconds, startSeconds });
}

export async function analyzeAudioFile(filePath, options = {}) {
  const decoded = await readAudioFile(filePath, options);
  return analyzePcm(decoded.samples, decoded);
}

// Beat numbers are elapsed quarter notes, not bar numbers. A source file
// without tempo metadata can be compared against a supplied/reference BPM.
export async function beatAxis(read, bpm, timeline) {
  if (bpm != null && (!Number.isFinite(bpm) || bpm <= 0 || bpm > 1000)) throw Error("BPM 无效。");
  const fixed = (value, basis) => ({
    info: { unit: "beat (quarter note)", basis, bpm: value },
    at: seconds => seconds * value / 60,
  });
  if (bpm != null) return fixed(bpm, "specified");
  let map;
  try { map = await read("template.project.read_tempo_map", { limit: 50, effective_at_seconds: [0] }); }
  catch { /* Local files remain readable without a running project. */ }
  const markers = map?.tempo_markers ?? [];
  const initial = map?.effective?.[0]?.bpm ?? (markers[0]?.time_seconds === 0 ? markers[0].bpm : null);
  const unavailable = { info: { basis: "unavailable; supply bpm" }, at: () => null };
  if (!(initial > 0)) return unavailable;
  if (!timeline) return fixed(initial, "project BPM at zero, reference only; not detected asset tempo");
  if (!markers.length && !map.truncated) return fixed(initial, "project");
  const points = [{ time_seconds: 0, bpm: initial }, ...markers];
  return {
    info: { unit: "beat (quarter note)", basis: "project tempo map", truncated: Boolean(map.truncated) },
    at(seconds) {
      let beats = 0;
      for (const [i, point] of points.entries()) {
        if (seconds <= point.time_seconds) break;
        const next = points[i + 1];
        if (point.bpm <= 0 || (!next && map.truncated)) return null;
        const span = (next?.time_seconds ?? seconds) - point.time_seconds;
        if (span < 0) return null;
        if (!span) continue;
        const dt = Math.min(seconds - point.time_seconds, span);
        const change = point.linear_tempo && next ? (next.bpm - point.bpm) * dt / span : 0;
        beats += dt * (point.bpm + change / 2) / 60;
      }
      return beats;
    },
  };
}

// Use the same decoded window for measurements and both panels. Keep channels
// separate through the transforms so inverted stereo doesn't disappear.
export async function audioPlot({ samples, sampleRate, channels }, start, rate = 1, timeBase = "source", axis) {
  const ffmpeg = findFfmpeg();
  if (!ffmpeg) throw new Error("生成音频图需要 FFmpeg。");
  const frames = Math.floor(samples.length / channels);
  if (!frames || !Number.isFinite(start) || !(rate > 0)) throw new Error("音频绘图区间无效。");
  const duration = frames / sampleRate / rate;
  const width = Math.min(960, frames);
  const overlay = plotAxes(start, duration, axis, `${timeBase} seconds    |    peak envelope    /    source spectrum (Hz)`);
  for (let i = 0; i <= 4; i++) {
    const y = 376 - i * 64;
    overlay.push(`drawtext=text='${Math.round(sampleRate * i / 8)}':x=58-tw:y=${y}-th/2:fontsize=15:fontcolor=white`,
      `drawbox=x=64:y=${y}:w=960:h=1:color=white@0.18:t=fill`);
  }
  const shift = Math.round(960 * 256 / frames);
  if (shift > 960) throw new Error("频谱窗口过短，请扩大音频区间。");
  const graph = [
    "[0:a]asplit[w][s]",
    `[w]showwavespic=s=${width}x88:colors=0x5de4ea:scale=sqrt:filter=peak:draw=full,scale=960:88,format=rgb24[wave]`,
    // FFmpeg centers the 512-sample Hann window half a window late.
    // Shift just the spectrum left, retaining the original envelope for timing.
    `[s]apad=pad_len=256,showspectrumpic=s=${960 + shift}x256:legend=0:color=magma:scale=log:drange=90,format=rgb24,crop=960:256:${shift}:0[spec]`,
    "[wave][spec]vstack," + overlay.join(","),
  ].join(";");
  const data = await new Promise((resolve, reject) => {
    const child = execFile(ffmpeg, ["-hide_banner", "-loglevel", "error", "-f", "f32le",
      "-ar", String(sampleRate), "-ac", String(channels), "-i", "pipe:0", "-filter_complex", graph,
      "-frames:v", "1", "-q:v", "3", "-f", "image2pipe", "-vcodec", "mjpeg", "pipe:1"],
    { encoding: "buffer", timeout: 16000, maxBuffer: 1500000 }, (error, stdout, stderr) => {
      if (error || !stdout.length) reject(new Error(stderr.toString().slice(0, 240) || "无法生成音频图。"));
      else resolve(stdout);
    });
    child.stdin.on("error", reject);
    child.stdin.end(Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength));
  });
  return {
    info: { beat_axis: axis?.info, time_base: timeBase, start_seconds: start, end_seconds: start + duration, source_playrate: rate },
    image: { type: "image", data: data.toString("base64"), mimeType: "image/jpeg" },
  };
}

function plotAxes(start, duration, axis, title) {
  const overlay = [
    "pad=1080:436:64:32:color=0x101827",
    `drawtext=text='${title}':x=64:y=7:fontsize=16:fontcolor=white`,
  ];
  for (let i = 0; i <= 8; i++) {
    const x = 64 + i * 120;
    const beat = axis?.at(start + duration * i / 8);
    overlay.push(`drawtext=text='${beat?.toFixed(2) ?? "--"} beat':x=${x}-tw/2:y=409:fontsize=14:fontcolor=0x5de4ea`);
    overlay.push(`drawbox=x=${x}:y=32:w=1:h=344:color=white@0.3:t=fill`,
      `drawtext=text='${(start + duration * i / 8).toFixed(3)}':x=${x}-tw/2:y=386:fontsize=16:fontcolor=white`);
  }
  return overlay;
}

// A continuous EBU meter preserves gating across block boundaries. Only a
// quarter second of stereo PCM and compact plot statistics are retained.
export async function analyzeSong(file, { offset, length, start, rate, timeline, axis, signal }) {
  const ffmpeg = findFfmpeg();
  if (!ffmpeg) throw Error("全曲分析需要 FFmpeg。");
  if (!file || !path.isAbsolute(file) || !(await stat(file)).isFile() || !(offset >= 0))
    throw Error("请提供可读的本地音频文件及有效起点。");
  const sr = DSP_ANALYSIS_SAMPLE_RATE;
  const args = ["-nostdin", "-hide_banner", "-nostats", "-xerror", "-protocol_whitelist", "file,pipe",
    ...(offset ? ["-ss", String(offset)] : []), "-i", file, "-map", "0:a:0",
    "-af", [length != null && `atrim=duration=${length}`, "aformat=sample_rates=48000:channel_layouts=stereo",
      "ebur128=framelog=verbose"].filter(Boolean).join(","), "-f", "f32le", "pipe:1"];
  const blocks = [];
  const fft = { windows: 0, sums: new Float64Array(FFT_SIZE / 2) };
  let left = 0, right = 0, cross = 0, peak = 0, peakFrame = 0, frames = 0, clipped = 0;
  const buffer = Buffer.alloc(sr * 8 / 4);
  function measure(bytes) {
    const samples = new Float32Array(buffer.buffer, buffer.byteOffset, bytes / 4);
    let power = 0, max = 0;
    for (let i = 0; i < samples.length; i += 2) {
      const l = samples[i], r = samples[i+1];
      left += l*l;
      right += r*r;
      cross += l*r;
      power += (l*l + r*r) / 2;
      const level = Math.max(Math.abs(l), Math.abs(r));
      if (level >= 1) clipped++;
      if (level > peak) { peak = level; peakFrame = frames + i/2; }
      max = Math.max(max, level);
    }
    const count = bytes / 8;
    const bands = spectrum(samples, sr, 2, count, fft).bands_db;
    blocks.push({ power, max, count, bands: Object.values(bands) });
    frames += count;
  }
  const child = spawn(ffmpeg, args, { signal, stdio: ["ignore","pipe","pipe"] });
  let log = "", used = 0;
  const timeout = setTimeout(() => child.kill("SIGKILL"), 180_000);
  timeout.unref?.();
  const abort = () => child.kill("SIGKILL");
  signal?.addEventListener("abort", abort, { once: true });
  child.stderr.on("data", chunk => { log = (log + chunk).slice(-4096); });
  child.stdout.on("data", chunk => {
    for (let pos = 0; pos < chunk.length;) {
      const n = chunk.copy(buffer, used, pos);
      pos += n;
      used += n;
      if (used === buffer.length) { measure(used); used = 0; }
    }
  });
  const code = await new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", resolve);
  }).finally(() => {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", abort);
  });
  if (code !== 0 || used % 8) throw Error(code === null ? "全曲分析超时或中止。" : "全曲解码失败：" + log.slice(-240));
  if (used) measure(used);
  if (!frames || !Number.isFinite(left + right)) throw Error("没有有效音频帧。");
  if (length != null && frames / sr < length - 0.01) throw Error("音频源不足以覆盖整个 Take。");
  const integrated = log.match(/Integrated loudness:\s*I:\s*(-?[\d.]+) LUFS/);
  const lra = log.match(/LRA:\s*([\d.]+) LU/);
  if (!integrated || !lra) throw Error("未取得全曲 EBU R128 测量结果。");
  const time = frame => Number((start + frame / sr / rate).toFixed(6));
  const level = value => Number(db(value).toFixed(2));
  const segments = [];
  const step = Math.ceil(blocks.length / 24);
  let cursor = 0;
  for (let i = 0; i < blocks.length; i += step) {
    const begin = cursor;
    let power = 0, max = 0;
    for (const block of blocks.slice(i, i + step)) {
      power += block.power;
      max = Math.max(max, block.max);
      cursor += block.count;
    }
    segments.push({ start_seconds: time(begin), end_seconds: time(cursor),
      rms_dbfs: level(Math.sqrt(power / (cursor - begin))), peak_dbfs: level(max) });
  }
  const base = timeline ? "timeline" : "source";
  const result = {
    contract: DSP_ANALYSIS_CONTRACT, full_song: true, source: path.basename(file), time_base: base,
    start_seconds: start, end_seconds: time(frames), duration_seconds: frames / sr / rate,
    source_playrate: rate, sample_rate: sr, channels: 2, frames,
    measurement_basis: "48 kHz stereo source at original speed, no FX or faders; sample peak, sampled FFT bands. Null LUFS below gate.",
    metrics: { integrated_lufs: +integrated[1] > -70 ? +integrated[1] : null, lra_lu: +lra[1],
      rms_dbfs: level(Math.sqrt((left + right) / (2 * frames))), peak_dbfs: level(peak),
      peak_seconds: peak ? time(peakFrame) : null, clipped_frames: clipped,
      stereo_correlation: left && right ? Number((cross / Math.sqrt(left * right)).toFixed(4)) : null,
      ...summarizeSpectrum(fft.sums, fft.windows, sr) },
    segments, segments_truncated: false,
  };
  if (!axis) return { result };
  const image = await songPlot(ffmpeg, blocks, result, axis);
  result.audio_plot = { beat_axis: axis.info, time_base: base, start_seconds: start, end_seconds: time(frames) };
  return { result, image };
}

// Render the complete envelope and seven FFT bands without feeding a whole
// song to FFmpeg's picture filters (which buffer their input).
async function songPlot(ffmpeg, blocks, result, axis) {
  const pixels = Buffer.alloc(960 * 344 * 3);
  const filters = plotAxes(result.start_seconds, result.duration_seconds, axis,
    `${result.time_base} seconds    |    peak envelope    /    FFT bands (Hz)    |    brighter = stronger`);
  const labels = ["20-60", "60-250", "250-500", "500-2k", "2-4k", "4-8k", "8-20k"];
  labels.forEach((label, i) => filters.push(
    `drawtext=text='${label}':x=60-tw:y=${Math.round(376 - (i + 0.5)*256/7)}-th/2:fontsize=12:fontcolor=white`));
  const span = result.frames / (result.sample_rate / 4) / 960;
  for (let x = 0; x < 960; x++) {
    const strengths = new Float64Array(7);
    let height = 0;
    for (let i = Math.floor(x * span); i < Math.min(blocks.length, (x+1)*span); i++) {
      const block = blocks[i];
      height = Math.max(height, 43 * Math.sqrt(block.max));
      block.bands.forEach((value, j) => { strengths[j] = Math.max(strengths[j], clamp((value + 90)/90, 0, 1)); });
    }
    for (let y = 0; y < 344; y++) {
      const k = (960*y + x)*3;
      if (y < 88) {
        if (Math.abs(y - 43.5) <= height) pixels.writeUIntBE(0x5de4ea, k, 3);
      } else {
        const v = strengths[Math.floor((343-y)*7/256)];
        pixels[k] = 255*v;
        pixels[k+1] = 210*v*v;
        pixels[k+2] = 32 + 180*v*(1-v);
      }
    }
  }
  const data = await new Promise((resolve, reject) => {
    const child = execFile(ffmpeg, ["-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "rgb24",
      "-s", "960x344", "-i", "pipe:0", "-vf", filters.join(","), "-frames:v", "1",
      "-q:v", "3", "-f", "image2pipe", "-vcodec", "mjpeg", "pipe:1"],
    { encoding: "buffer", timeout: 16000 }, (error, stdout) => error ? reject(error) : resolve(stdout));
    child.stdin.on("error", reject);
    child.stdin.end(pixels);
  });
  return { type: "image", data: data.toString("base64"), mimeType: "image/jpeg" };
}
