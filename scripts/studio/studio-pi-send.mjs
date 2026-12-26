#!/usr/bin/env node
/**
 * Agent seam CLI — invoked from REAPER (ExecProcess) with a prompt request JSON file.
 * Keep this thin; logic lives in lib/agent-seam/ and lib/contracts/.
 */

import { unlink } from "node:fs/promises";
import { cancelPrompt, pendingPermission, respondPermission, streamPrompt } from "./lib/agent-seam/stream.mjs";
import { preferences } from "./lib/agent-seam/preferences.mjs";
import { resolveInstallRoot } from "./lib/paths.mjs";
import { resolveStudioPiLayout } from "./lib/pi/private-layout.mjs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { realpathSync } from "node:fs";
import { publishResponse, readPromptPayload } from "./lib/agent-seam/read-payload.mjs";
import { sendStudioPrompt } from "./lib/agent-seam/send-prompt.mjs";
import { readFaceConfig } from "./lib/face/runtime-config.mjs";
import { studioStatePath } from "./lib/paths.mjs";
import { readStudioState } from "./lib/state.mjs";

async function main() {
  const requestPath = process.argv[2];
  if (!requestPath) {
    process.stderr.write("Usage: studio-pi-send.mjs <request.json>\n");
    process.exit(2);
  }
  const payload = await readPromptPayload(requestPath);
  const homeDir = os.homedir();
  if (payload.contract === "openreaper.studio.preferences.v1") {
    const privateDir = path.join(homeDir, ".openreaper", "studio", "private");
    if (path.dirname(requestPath) !== privateDir) throw new Error("Unexpected configuration path");
    await unlink(requestPath);
    if (payload.action === "load" && payload.startup && !process.env.LAB_ROOT && !process.env.OPENREAPER_STUDIO_PI_RPC_URL) {
      const { restartPanel } = await import("./lib/orchestration/panel-runtime.mjs");
      await restartPanel(homeDir, { onlyIfOffline: true });
    }
    if (payload.action === "restart" || payload.action === "diagnose") {
      const { restartPanel, testPanel } = await import("./lib/orchestration/panel-runtime.mjs");
      const url = process.env.OPENREAPER_STUDIO_PI_RPC_URL || (await readFaceConfig(homeDir))?.piRpcUrl;
      const result = payload.action === "restart" ? await restartPanel(homeDir) : await testPanel(url, payload.scope);
      if (!result.ok || payload.action === "restart") {
        await publishResponse(requestPath.replace(/\.request\.json$/, ".response.json"), result);
        return;
      }
    }
    const { agentDir } = resolveStudioPiLayout({ homeDir, installRoot: resolveInstallRoot(process.env, homeDir) });
    const result = await preferences(agentDir, payload, privateDir);
    await publishResponse(requestPath.replace(/\.request\.json$/, ".response.json"), result);
    return;
  }
  const state = await readStudioState(studioStatePath(homeDir));
  const faceConfig = await readFaceConfig(homeDir);
  const env = { ...process.env };
  const rpcUrl =
    env.OPENREAPER_STUDIO_PI_RPC_URL?.trim() ||
    faceConfig?.piRpcUrl?.trim() ||
    state?.pi?.rpcPromptUrl?.trim() ||
    "";
  if (rpcUrl) {
    env.OPENREAPER_STUDIO_PI_RPC_URL = rpcUrl;
  }
  let result;
  if (payload.contract === "openreaper.studio.permission_control.v1") {
    if (payload.action === "poll") result = await pendingPermission(rpcUrl);
    else if (payload.action === "respond") result = await respondPermission(rpcUrl, payload.id, payload.confirmed === true);
    else result = { ok: false, text: "Unknown permission operation." };
  } else if (payload.contract === "openreaper.studio.conversation_control.v1") {
    if (payload.action === "cancel") result = await cancelPrompt(rpcUrl, payload.scope);
    else result = { ok: false, text: "Unknown conversation operation." };
  } else if (payload.scope) {
    result = await streamPrompt(rpcUrl, payload, (progress) =>
      publishResponse(requestPath.replace(/\.request\.json$/, ".partial.json"), progress));
  } else {
    result = await sendStudioPrompt(payload, state, env);
  }
  const responsePath = requestPath.replace(/\.request\.json$/, ".response.json");
  const outPath =
    responsePath === requestPath ? `${requestPath}.response.json` : responsePath;
  await publishResponse(outPath, result);
  if (process.argv[3] !== "--quiet") process.stdout.write(`${JSON.stringify(result)}\n`);
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(async (error) => {
    const request = process.argv[2];
    if (process.argv[3] === "--quiet" && request?.endsWith(".request.json")) {
      const localError = {
        "Invalid Studio conversation": "工程或会话标识无效，请重新打开面板。",
        "Studio is offline": "尚未连接本机 Pi 服务，请在通用设置中重启面板与 Pi。",
        "fetch failed": "无法连接本机 Pi 服务，请在通用设置中重启面板与 Pi。",
        "terminated": "面板与本机 Pi 的连接中断，请核对工程状态后重试。",
        "Studio stream ended without a final response": "本机 Pi 在回复完成前断开，请核对工程状态后重试。",
      };
      await publishResponse(request.replace(/\.request\.json$/, ".response.json"), {
        ok: false, text: localError[error.message] || (error.name === "TimeoutError"
          ? "等待本机 Pi 响应超时，请先核对工程状态。"
          : "后台请求失败，请到设置 → 通用 → 一键测试检查连接。"),
      }).catch(() => {});
      process.exitCode = 1;
      return;
    }
    process.stderr.write(`${error?.stack ?? error}\n`);
    process.exit(1);
  });
}

export { main };
