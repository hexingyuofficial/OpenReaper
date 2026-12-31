import { existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { readFile, rename, rm } from "node:fs/promises";
import path from "node:path";
import { repoRootFromStudio, resolveInstallRoot, studioStatePath } from "../paths.mjs";
import { inspectEngineTransport } from "../engine/bridge-liveness.mjs";
import { readStudioState, writeStudioState } from "../state.mjs";
import { readFaceConfig, writeFaceConfig } from "../face/runtime-config.mjs";
import { conversationScope } from "../agent-seam/conversations.mjs";
import { launchPrivatePiRpcHost, probePiRpcHealth, resolvePiRpcHostScript, studioPiRpcEndpointPath } from "./pi-rpc-lifecycle.mjs";

async function check(url) {
  if (!/^http:\/\/127\.0\.0\.1:\d+\/prompt$/.test(url)) return null;
  try {
    const res = await fetch(url.replace(/prompt$/, "check"), {
      redirect: "error", signal: AbortSignal.timeout(9500),
    });
    return res.ok ? await res.json() : null;
  } catch { return null; }
}

export async function testPanel(url, scope) {
  try {
    if (!conversationScope(scope)) throw new Error();
  } catch { return { ok: false, text: "工程或会话标识无效，请重新打开面板。" }; }
  const status = await check(url);
  return status?.ok ? { ok: true } : { ok: false, text: "Pi 未响应，请重启面板与 Pi。" };
}

// An endpoint can outlive its process. Never signal a reused PID.
function ownedHost(pid, file) {
  if (process.platform === "win32") return false; // host watches endpoint replacement
  if (!Number.isSafeInteger(pid) || pid <= 1) return false;
  try {
    const cmd = execFileSync("ps", ["-ww", "-p", String(pid), "-o", "command="], { encoding: "utf8" }).trim();
    const prefix = " " + resolvePiRpcHostScript(repoRootFromStudio()) + " --endpoint-file " + file;
    const at = cmd.indexOf(prefix);
    return at > 0 && /^(?:\.next-\d+)?$/.test(cmd.slice(at + prefix.length));
  } catch { return false; }
}

export async function restartPanel(homeDir, { onlyIfOffline = false } = {}) {
  const state = await readStudioState(studioStatePath(homeDir));
  const face = await readFaceConfig(homeDir);
  const file = studioPiRpcEndpointPath(homeDir);
  if (!face || !state?.pi || process.env.LAB_ROOT || process.env.OPENREAPER_STUDIO_PI_RPC_URL)
    return { ok: false, text: "当前使用外部或独立环境，请从原启动器重启。" };
  const old = await readFile(file, "utf8").then(JSON.parse).catch(() => null);
  if (onlyIfOffline && /^http:\/\/127\.0\.0\.1:\d+\/prompt$/.test(face.piRpcUrl) &&
      await probePiRpcHealth(face.piRpcUrl.replace(/prompt$/, "health"))) return { ok: true };
  if ((await check(old?.promptUrl))?.busy) return { ok: false, text: "请等待当前回复结束后再重启。" };
  const next = file + ".next-" + process.pid;
  let rpc;
  try {
    const env = { ...process.env, PATH: [path.dirname(process.execPath), process.env.PATH].join(path.delimiter) };
    if (process.platform === "win32") {
      const bundled = path.join(path.dirname(process.execPath), "agent-desktop.exe");
      if (existsSync(bundled)) env.OPENREAPER_AGENT_DESKTOP_BIN = bundled;
      const parent = execFileSync("tasklist.exe", ["/FI", "PID eq " + process.ppid, "/FO", "CSV", "/NH"],
        {encoding:"utf8", windowsHide:true});
      if (/^"reaper\.exe",/i.test(parent.trim())) env.OPENREAPER_STUDIO_REAPER_PID = String(process.ppid);
    }
    if (state.pi.command) env.OPENREAPER_STUDIO_PI_BIN = state.pi.command;
    if (state.pi.cwd) env.OPENREAPER_STUDIO_PI_CWD = state.pi.cwd;
    if (state.pi.privateRoot) env.OPENREAPER_STUDIO_PI_ROOT = state.pi.privateRoot;
    // A previous development launch may have recorded a helper-only staging
    // directory. Prefer a complete installation when that launch failed.
    const installed = resolveInstallRoot(env, homeDir);
    const installRoot = env.OPENREAPER_INSTALL_ROOT || (state.engineDegraded && installed) || state.installRoot || installed;
    if (installRoot) {
      env.OPENREAPER_INSTALL_ROOT = installRoot;
      const probe = await inspectEngineTransport({ installRoot, transportDir: env.OPENREAPER_LIVE_BRIDGE_TRANSPORT_DIR });
      state.engineProbe = probe;
      state.engineDegraded = face.engineDegraded = !probe.heartbeatReady;
      state.installRoot = installRoot;
    }
    if (process.platform === "darwin" && process.ppid > 1 &&
        /\/REAPER$/.test(execFileSync("ps", ["-p", String(process.ppid), "-o", "comm="], { encoding:"utf8" }).trim()))
      env.OPENREAPER_STUDIO_REAPER_PID = String(process.ppid);
    rpc = await launchPrivatePiRpcHost({ homeDir, env, repoRoot: repoRootFromStudio(),
      nodeCommand: process.execPath, endpointFile: next });
    // Cold Windows startup can spend the first RPC window loading extensions.
    // Retry only the read-only readiness probe, never a user request.
    const attempts = process.platform === "win32" ? 3 : 1;
    for (let i=0; i<attempts; i++) {
      if ((await check(rpc.promptUrl))?.ok) break;
      if (i===attempts-1) throw new Error("Pi unavailable");
    }
    await writeStudioState(studioStatePath(homeDir), { ...state, pi: { ...state.pi,
      mode: "started", healthy: true, reused: false, hostPid: rpc.hostPid, pid: rpc.piPid, endpointFile: file, rpcPromptUrl: rpc.promptUrl,
      rpcCommandsUrl: rpc.commandsUrl, rpcHealthUrl: rpc.healthUrl } });
    try {
      await writeFaceConfig(homeDir, { ...face, piPid: rpc.piPid, piRpcUrl: rpc.promptUrl, piCommandsUrl: rpc.commandsUrl });
      await rename(next, file);
    } catch (error) {
      await writeStudioState(studioStatePath(homeDir), state);
      await writeFaceConfig(homeDir, face);
      throw error;
    }
  } catch {
    if (rpc && !rpc.reused && ownedHost(rpc.hostPid, next)) process.kill(rpc.hostPid, "SIGTERM");
    return { ok: false, text: "Pi 启动失败，请检查本机 Pi 安装后重试。" };
  } finally { await rm(next, { force: true }); }
  if (ownedHost(old?.hostPid, file)) {
    try { process.kill(old.hostPid, "SIGTERM"); } catch { /* already stopped */ }
  }
  return { ok: true, tested: true, restarted: true, text: "面板与 Pi 已重启。" };
}
