import os from "node:os";
import path from "node:path";
import { existsSync } from "node:fs";
import { lstat, readFile, stat } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const CONTRACT = "openreaper.bridge_liveness.v1";
const MAX_AGE_MS = 35_000;

function startCommand(installRoot, platform) {
  if (platform === "win32") {
    const script = path.join(installRoot, "bin", "openreaper-start.ps1");
    return existsSync(script) ? {
      command: "powershell.exe",
      args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script],
      cwd: installRoot,
    } : null;
  }
  for (const command of [path.join(installRoot, "bin/openreaper-start"), path.join(installRoot, "bin/openreaper-start.sh"), path.join(installRoot, "openreaper-start.sh")]) {
    if (existsSync(command)) return { command, args: [], cwd: installRoot };
  }
  return null;
}

async function heartbeatReady(transportDir, now = Date.now()) {
  if (!transportDir) return false;
  const file = path.join(transportDir, "openreaper-bridge-liveness-v1.json");
  try {
    const [text, info] = await Promise.all([readFile(file, "utf8"), stat(file)]);
    const heartbeat = JSON.parse(text);
    const age = now - Number(heartbeat.refreshed_at_unix_s) * 1_000;
    return heartbeat.contract === CONTRACT && Number.isSafeInteger(heartbeat.sequence) && heartbeat.sequence > 0 &&
      Number.isSafeInteger(heartbeat.refreshed_at_unix_s) && age >= -1_000 && age <= MAX_AGE_MS && now - info.mtimeMs <= MAX_AGE_MS;
  } catch { return false; }
}

function installRootFrom(env, homeDir) {
  const candidates = [env.OPENREAPER_INSTALL_ROOT, env.OPENREAPER_MCP_PACKAGE_ROOT, path.join(homeDir, ".openreaper/current")];
  for (const value of candidates) {
    if (!value) continue;
    const root = path.resolve(value);
    if (startCommand(root, process.platform)) return root;
  }
  return null;
}

/** Restart the installed local runtime if its Bridge heartbeat is stale. */
export async function restartOpenReaperBridge({ env = process.env, now = Date.now(), run = execFileAsync, platform = process.platform, homeDir = os.homedir(), wait = ms => new Promise(resolve => setTimeout(resolve, ms)) } = {}) {
  const installRoot = installRootFrom(env, homeDir);
  if (!installRoot) return { ok: false, error: { code: "START_HELPER_NOT_FOUND", message: "找不到 OpenReaper 启动程序，请检查本机安装。", recoverable: true } };
  const transportDir = env.OPENREAPER_LIVE_BRIDGE_TRANSPORT_DIR || path.join(installRoot, "session/transport");
  if (await heartbeatReady(transportDir, now)) return { ok: true, already_running: true, message: "OpenReaper Bridge 已经在线。" };
  let start = startCommand(installRoot, platform);
  try {
    // A normal macOS launch has no inherited Bridge environment. Send only
    // the installed launcher to a single existing REAPER, never a project.
    const launcher = path.join(installRoot, "bin/openreaper-start-mcp-bridge.lua");
    if (platform === "darwin" && transportDir === path.join(installRoot, "session/transport") &&
        (await lstat(launcher).catch(() => null))?.isFile()) {
      const binary = "/Applications/REAPER.app/Contents/MacOS/REAPER";
      const { stdout } = await run("/bin/ps", ["-ax", "-o", "comm="], {timeout: 2000});
      const running = stdout.split("\n").map(s => s.trim()).filter(s => s.endsWith("/Contents/MacOS/REAPER"));
      if (running.length > 1) throw new Error("有多个 REAPER 实例，无法确定要恢复哪一个。");
      if (running[0] === binary) start = { command: binary, args: ["-nonewinst", launcher], cwd: installRoot };
    }
    await run(start.command, start.args, {
      cwd: start.cwd,
      env: { ...env, OPENREAPER_STARTUP_BUDGET_MS: "30000" },
      timeout: 35_000,
      maxBuffer: 256 * 1024,
    });
  } catch (error) {
    if (!(await heartbeatReady(transportDir))) {
      const detail = String(error?.stderr || error?.message || "启动失败").trim().slice(-1000);
      return { ok: false, error: { code: "BRIDGE_RESTART_FAILED", message: `启动 OpenReaper Bridge 失败：${detail}`, recoverable: true } };
    }
  }
  const deadline = Date.now() + 5_000;
  while (!(await heartbeatReady(transportDir)) && Date.now() < deadline) await wait(200);
  if (!(await heartbeatReady(transportDir))) return { ok: false, error: { code: "BRIDGE_NOT_READY", message: "已尝试启动 OpenReaper，但 Bridge 心跳仍未就绪。请检查 REAPER 是否正在启动及本机启动日志。", recoverable: true } };
  return { ok: true, restarted: true, message: "OpenReaper Bridge 已恢复并通过心跳检查。" };
}
