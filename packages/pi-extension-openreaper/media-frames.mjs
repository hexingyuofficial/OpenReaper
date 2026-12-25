import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

const VIDEO_EXTENSIONS = new Set([".avi", ".m4v", ".mkv", ".mov", ".mp4", ".mpeg", ".mpg", ".webm", ".wmv"]);
const MAX_FRAME_BYTES = 1_500_000;

export function isVideoFile(filePath, sourceType = "") {
  return VIDEO_EXTENSIONS.has(path.extname(String(filePath ?? "")).toLowerCase()) ||
    /^(?:video|mov|mp4|avi|mpeg|webm)$/iu.test(String(sourceType ?? ""));
}

export function findFfmpeg(env = process.env) {
  const candidates = [
    env.OPENREAPER_FFMPEG,
    ...(env.PATH ?? "").split(path.delimiter).map((dir) => path.join(dir, "ffmpeg")),
    "/opt/homebrew/bin/ffmpeg",
    "/usr/local/bin/ffmpeg",
    "/usr/bin/ffmpeg",
  ].filter(Boolean);
  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

export async function extractVideoFrames(filePath, timesSeconds, { ffmpeg = findFfmpeg(), timeoutMs = 16000 } = {}) {
  if (!ffmpeg) throw new Error("未找到 FFmpeg，无法读取视频画面。");
  if (typeof filePath !== "string" || !path.isAbsolute(filePath) || !existsSync(filePath)) {
    throw new Error("视频素材路径无效或文件已离线。");
  }
  const times = Array.isArray(timesSeconds) ? timesSeconds : [timesSeconds ?? 0];
  if (times.length < 1 || times.length > 4 || times.some((time) => !Number.isFinite(time) || time < 0 || time > 86400)) {
    throw new Error("取帧时间必须是 1 到 4 个有效的秒数。");
  }
  return Promise.all(times.map((seconds) => new Promise((resolve, reject) => {
    const args = ["-hide_banner", "-loglevel", "error", "-nostdin", "-ss", String(seconds),
      "-protocol_whitelist", "file,pipe", "-i", filePath, "-frames:v", "1", "-vf", "scale=960:540:force_original_aspect_ratio=decrease",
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
  })));
}
