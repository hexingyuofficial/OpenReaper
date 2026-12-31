import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const VIDEO_EXTENSIONS = new Set([".avi", ".m4v", ".mkv", ".mov", ".mp4", ".mpeg", ".mpg", ".webm", ".wmv"]);
const MAX_FRAME_BYTES = 1_500_000;
const MAX_VIDEO_FRAMES = 20;
const MAX_DENSE_FRAMES = 144;

export function isVideoFile(filePath, sourceType = "") {
  return VIDEO_EXTENSIONS.has(path.extname(String(filePath ?? "")).toLowerCase()) ||
    /^(?:video|mov|mp4|avi|mpeg|webm)$/iu.test(String(sourceType ?? ""));
}

export function findFfmpeg(env = process.env) {
  const candidates = [
    env.OPENREAPER_FFMPEG,
    ...(env.PATH ?? "").split(path.delimiter).map((dir) => path.join(dir, process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg")),
    "/opt/homebrew/bin/ffmpeg",
    "/usr/local/bin/ffmpeg",
    "/usr/bin/ffmpeg",
  ].filter(Boolean);
  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

// Attachments have no REAPER source summary. Read container metadata without
// requiring a separate ffprobe install or decoding the entire clip.
export function videoDuration(file, ffmpeg = findFfmpeg()) {
  if (!ffmpeg || !path.isAbsolute(file)) return undefined;
  return new Promise(resolve => {
    // The container may include a longer audio tail. Inspect only the last
    // video packets (stream copy); B-frames can be out of presentation order.
    execFile(ffmpeg, ["-nostdin", "-hide_banner", "-protocol_whitelist", "file,pipe",
      "-copyts", "-start_at_zero", "-sseof", "-2", "-i", file, "-map", "0:v:0", "-c", "copy",
      "-f", "framecrc", "-"], { timeout: 5000, maxBuffer: 262144 }, (error, stdout, stderr) => {
      const tb = stdout.match(/^#tb 0: (\d+)\/(\d+)/m);
      if (!error && tb) {
        let last = 0;
        for (const packet of stdout.matchAll(/^0,\s*-?\d+,\s*(-?\d+),\s*(\d+),/gm)) {
          last = Math.max(last, Number(packet[1]) + Number(packet[2]));
        }
        if (last > 0) return resolve(last * Number(tb[1]) / Number(tb[2]));
      }
      const parts = stderr.match(/^\s*Duration: (\d+):(\d+):([\d.]+)/m);
      resolve(parts ? Number(parts[1]) * 3600 + Number(parts[2]) * 60 + Number(parts[3]) : undefined);
    });
  });
}

export async function extractVideoFrames(filePath, timesSeconds, { tiny = false, ffmpeg = findFfmpeg(), timeoutMs = 16000 } = {}) {
  if (!ffmpeg) throw new Error("未找到 FFmpeg，无法读取视频画面。");
  if (typeof filePath !== "string" || !path.isAbsolute(filePath) || !existsSync(filePath)) {
    throw new Error("视频素材路径无效或文件已离线。");
  }
  const times = Array.isArray(timesSeconds) ? timesSeconds : [timesSeconds ?? 0];
  if (times.length < 1 || times.length > (tiny ? MAX_DENSE_FRAMES : MAX_VIDEO_FRAMES) || times.some((time) => !Number.isFinite(time) || time < 0 || time > 86400)) {
    throw new Error(`取帧时间必须是 1 到 ${MAX_VIDEO_FRAMES} 个有效的秒数。`);
  }
  const extractOne = seconds => new Promise((resolve, reject) => {
    const args = ["-hide_banner", "-loglevel", "error", "-nostdin", "-ss", String(seconds),
      "-protocol_whitelist", "file,pipe", "-i", filePath, "-frames:v", "1", "-vf", tiny ? "scale=96:54:force_original_aspect_ratio=decrease" : "scale=960:540:force_original_aspect_ratio=decrease",
      "-f", "image2pipe", "-vcodec", "mjpeg", "pipe:1"];
    let child;
    try {
      child = spawn(ffmpeg, args, { stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) {
      reject(new Error(`无法启动 FFmpeg：${error.message}`));
      return;
    }
    const stdout = [];
    const stderr = [];
    let length = 0;
    let settled = false;
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(new Error("视频取帧超时。"));
    }, timeoutMs);
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(value);
    };
    child.stdout.on("data", (chunk) => {
      length += chunk.length;
      if (length > MAX_FRAME_BYTES) {
        child.kill("SIGKILL");
        finish(new Error("视频帧超过单帧大小限制。"));
        return;
      }
      stdout.push(chunk);
    });
    child.stderr.on("data", (chunk) => {
      if (Buffer.concat(stderr).length < 4096) stderr.push(chunk);
    });
    child.on("error", (error) => finish(new Error(`FFmpeg 启动失败：${error.message}`)));
    child.on("close", (code) => {
      if (code !== 0 || length === 0) {
        const detail = Buffer.concat(stderr).toString("utf8").trim().slice(0, 360);
        finish(new Error(detail || `该时间点没有可读取的视频帧（${seconds}s）。`));
      } else finish(null, { seconds, data: Buffer.concat(stdout) });
    });
  });
  const frames = [];
  // Bound decoder fan-out even for long, sparsely sampled overviews.
  for (let offset = 0; offset < times.length; offset += 4) {
    frames.push(...await Promise.all(times.slice(offset, offset + 4).map(extractOne)));
  }
  return frames;
}

export function sampleVideoTimes(startSeconds, endSeconds, count) {
  if (!Number.isFinite(startSeconds) || !Number.isFinite(endSeconds) || endSeconds <= startSeconds ||
      !Number.isInteger(count) || count < 1 || count > MAX_VIDEO_FRAMES) {
    throw new Error(`视频区间无效；帧数必须是 1 到 ${MAX_VIDEO_FRAMES}。`);
  }
  const span = endSeconds - startSeconds;
  // Sample cell centers to avoid asking FFmpeg for a frame exactly at the
  // exclusive end of an item or source range.
  return Array.from({ length: count }, (_, index) => startSeconds + span * (index + 0.5) / count);
}

export async function createVideoContactSheet(filePath, frames, { audioJpeg, denseRange, ffmpeg = findFfmpeg(), timeoutMs = 16000 } = {}) {
  if (!ffmpeg) throw new Error("未找到 FFmpeg，无法拼接视频缩略图。");
  const dense = Boolean(denseRange);
  const limit = dense ? MAX_DENSE_FRAMES : MAX_VIDEO_FRAMES;
  if (!Array.isArray(frames) || frames.length < 1 || frames.length > limit ||
      (!dense && frames.some(frame => !Buffer.isBuffer(frame.data) || frame.data.length === 0))) {
    throw new Error(`拼图帧数必须是 1 到 ${MAX_VIDEO_FRAMES} 张有效图片。`);
  }
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "openreaper-video-sheet-"));
  try {
    let input, sampling = [];
    // Sparse scans seek to each center rather than decoding hours of footage.
    const sparse = dense && (denseRange.duration > 120 || denseRange.step > 2 || denseRange.wraps);
    if (dense && !sparse) {
      // Decode once. fps with nearest-rounded boundaries samples the frame
      // covering each cell center, repeating frames for low-rate sources.
      const { start, duration, step } = denseRange;
      if (!path.isAbsolute(filePath) || !existsSync(filePath) || !Number.isFinite(start) || start < 0 ||
          !Number.isFinite(duration) || duration <= 0 || !Number.isFinite(step) || step <= 0) throw new Error("密集拼图区间无效。");
      input = ["-ss", String(start), "-t", String(duration), "-protocol_whitelist", "file,pipe", "-i", filePath];
      // Stretch only the final partial cell to one step; keep earlier centers fixed.
      const tail = (frames.length - 1) * step;
      const remainder = duration - tail;
      if (remainder > 0 && remainder < step - 1e-8) {
        sampling.push(`setpts='if(gt(T,${tail}),(${tail}+(T-${tail})*${step / remainder})/TB,PTS)'`);
      }
      sampling.push(`fps=fps=${1 / step}:start_time=0:round=near:eof_action=pass`, `trim=end_frame=${frames.length}`);
    } else {
      const images = sparse ? await extractVideoFrames(filePath, frames.map(f => f.seconds),
        { tiny: true, ffmpeg, timeoutMs }) : frames;
      for (let index = 0; index < images.length; index += 1) {
        await writeFile(path.join(tempDir, `frame-${String(index + 1).padStart(3, "0")}.jpg`), images[index].data);
      }
      input = ["-framerate", "1", "-start_number", "1", "-i", path.join(tempDir, "frame-%03d.jpg")];
    }
    const columns = dense ? Math.ceil(Math.sqrt(frames.length)) :
      audioJpeg && frames.length === 10 ? 5 : Math.min(5, Math.ceil(Math.sqrt(frames.length)));
    const rows = Math.ceil(frames.length / columns);
    const tile = `${columns}x${rows}`;
    const filter = [
      ...sampling,
      dense ? "scale=96:54:force_original_aspect_ratio=decrease" : "scale=256:144:force_original_aspect_ratio=decrease",
      dense ? "pad=96:72:(ow-iw)/2:(54-ih)/2:0x101827" : "pad=256:144:(ow-iw)/2:(oh-ih)/2:black",
      ...frames.map((frame, i) => {
        const time = (frame.labelSeconds ?? frame.seconds).toFixed(3);
        return dense
          ? `drawtext=text='${i + 1}  ${time}':enable='eq(n,${i})':x=(w-tw)/2:y=56:fontsize=${time.length > 8 ? 10 : 12}:fontcolor=white`
          : `drawtext=text='${i + 1}   ${time}s':enable='eq(n,${i})':x=6:y=6:fontsize=16:fontcolor=white:box=1:boxcolor=black@0.75`;
      }),
      `tile=${tile}:nb_frames=${frames.length}:padding=3:margin=3:color=black`,
    ].join(",");
    let filters = ["-vf", filter];
    if (audioJpeg) {
      const audioPath = path.join(tempDir, "plot.jpg");
      await writeFile(audioPath, audioJpeg);
      const width = Math.max(1080, 2 * Math.ceil((columns * (dense ? 99 : 259) + 3) / 2));
      filters = ["-i", audioPath, "-filter_complex",
        `[0:v]${filter},pad=${width}:ceil(ih/2)*2:(ow-iw)/2:0[grid];` +
        `[1:v]scale=${width}:-2[plot];[grid][plot]vstack=inputs=2:shortest=1`];
    }
    const args = ["-hide_banner", "-loglevel", "error", "-nostdin", ...input, ...filters, "-frames:v", "1",
      "-q:v", dense ? "2" : "4", "-f", "image2pipe", "-vcodec", "mjpeg", "pipe:1"];
    return await new Promise((resolve, reject) => {
      let child;
      try { child = spawn(ffmpeg, args, { stdio: ["ignore", "pipe", "pipe"] }); }
      catch (error) { reject(new Error(`无法启动 FFmpeg 拼图：${error.message}`)); return; }
      const stdout = [], stderr = [];
      let length = 0, settled = false;
      const finish = (error, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) reject(error); else resolve(value);
      };
      const timer = setTimeout(() => { child.kill("SIGKILL"); finish(new Error("视频缩略图拼接超时。")); }, timeoutMs);
      child.stdout.on("data", chunk => { length += chunk.length; stdout.push(chunk); });
      child.stderr.on("data", chunk => { if (Buffer.concat(stderr).length < 4096) stderr.push(chunk); });
      child.on("error", error => finish(new Error(`FFmpeg 拼图启动失败：${error.message}`)));
      child.on("close", code => {
        if (code !== 0 || length === 0) {
          const detail = Buffer.concat(stderr).toString("utf8").trim().slice(0, 360);
          finish(new Error(detail || "FFmpeg 没有生成视频缩略图。"));
        } else finish(null, { data: Buffer.concat(stdout), columns, rows });
      });
    });
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}
