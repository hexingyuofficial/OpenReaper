import { cp, copyFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { ensureFaceStartupHook } from "./hook.mjs";
import { repoRootFromStudio, resolveStudioDialogSources } from "../paths.mjs";

export function faceInstallLayout(reaperResourceRoot) {
  const openReaperDir = path.join(reaperResourceRoot, "Scripts", "OpenReaper");
  return {
    openReaperDir,
    entryScriptPath: path.join(openReaperDir, "openreaper_studio_dialog.lua"),
    moduleDir: path.join(openReaperDir, "studio", "dialog"),
    startupLuaPath: path.join(reaperResourceRoot, "Scripts", "__startup.lua"),
  };
}

/**
 * Copy the dialog entry + module tree into REAPER resource path and ensure __startup hook.
 * `repoRoot` may be the git checkout, the Studio package dir, or omitted.
 */
export async function installFaceBundle({ reaperResourceRoot, repoRoot } = {}) {
  const layout = faceInstallLayout(reaperResourceRoot);
  await mkdir(layout.openReaperDir, { recursive: true });
  await mkdir(layout.moduleDir, { recursive: true });

  const { entrySource, moduleSource } = resolveStudioDialogSources(repoRoot);

  await cp(entrySource, layout.entryScriptPath);
  await cp(moduleSource, layout.moduleDir, { recursive: true });

  await cp(
    path.join(repoRootFromStudio(), "reaper/packs/core/lib/json.lua"),
    path.join(layout.moduleDir, "json.lua"),
  );

  // Keep the Master listener available on every machine that starts Studio.
  // REAPER does not discover JSFX from the repository; it scans the user's
  // resource-path Effects directory. The listener is still inserted only by
  // the user or an explicit test harness.
  const listenBufferSource = path.join(
    repoRootFromStudio(),
    "vendor/openreaper-core/reaper/bridge/resources/OpenReaper_Listen_Buffer.jsfx",
  );
  const effectsDir = path.join(reaperResourceRoot, "Effects");
  const listenBufferPath = path.join(effectsDir, "OpenReaper_Listen_Buffer.jsfx");
  await mkdir(effectsDir, { recursive: true });
  await copyFile(listenBufferSource, listenBufferPath);

  const hookResult = await ensureFaceStartupHook({
    startupLuaPath: layout.startupLuaPath,
    faceScriptPath: layout.entryScriptPath,
  });

  return { ...layout, listenBufferPath, ...hookResult };
}
