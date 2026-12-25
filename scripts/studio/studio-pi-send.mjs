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

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(async (error) => {
    const request = process.argv[2];
    if (process.argv[3] === "--quiet" && request?.endsWith(".request.json")) {
      await publishResponse(request.replace(/\.request\.json$/, ".response.json"), {
        ok: false, text: "后台请求失败，请先核对工程状态。",
      }).catch(() => {});
      process.exitCode = 1;
      return;
    }
    process.stderr.write(`${error?.stack ?? error}\n`);
    process.exit(1);
  });
}

export { main };
