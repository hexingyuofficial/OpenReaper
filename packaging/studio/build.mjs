import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, copyFile, cp, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import assert from "node:assert/strict";

const repo = path.resolve(import.meta.dirname,"../..");
const sourceCore = path.resolve(process.env.OPENREAPER_CORE_CHECKOUT || path.join(repo,"../openreaper-core"));
const run = (cwd,cmd,...args) => execFileSync(cmd,args,{cwd,encoding:"utf8"});
assert.equal(process.platform+"-"+process.arch,"darwin-arm64");
const manifest = JSON.parse(await readFile(path.join(repo,"vendor/openreaper-core/manifest.json")));
assert.equal(run(sourceCore,"git","rev-parse","HEAD").trim(),manifest.source.commit,"请先 npm run core:sync");
run(repo,process.execPath,"scripts/verify-openreaper-core.mjs");
const dist = path.join(repo,"dist");
await mkdir(dist,{recursive:true});
const tmp = await mkdtemp(path.join(dist,".studio-"));
const root = path.join(tmp,"out","OpenReaper-alpha");
const app = path.join(root,"studio");
const target = process.argv[2] ?? "macos";
assert.ok(["macos","windows"].includes(target), "Expected macos or windows");
const windows = target === "windows";
const platform = windows ? "Windows-x64" : "macOS-arm64";
const archive = "OpenReaper-Studio-0.3.0-rc.1-"+platform+".zip";
const assetDir = path.resolve(process.env.STUDIO_ASSETS || path.join(dist,".studio-assets"));
const copy = async (src,dst) => {
  await mkdir(path.dirname(dst),{recursive:true});
  await copyFile(src,dst);
};
try {
  console.log("Building Core",manifest.source.commit);
  // Keep the sibling checkout untouched. Stage the Studio render fix in an
  // isolated Core tree, verify the generated Lua and retain dirty provenance.
  const core = path.join(tmp,"core");
  run(repo,"git","clone","--quiet","--local","--no-checkout",sourceCore,core);
  run(core,"git","checkout","--quiet","--detach",manifest.source.commit);
  for (const rel of ["packages/mcp-server/src/alpha3-2e-render-targets-v1.mjs",
    "reaper/bridge/openreaper-live-bridge.lua",
    "reaper/bridge/src/handlers/render/d31_render_targets_route.lua"]) {
    await copy(path.join(repo,"vendor/openreaper-core",rel),path.join(core,rel));
  }
  run(core,process.execPath,"scripts/build-live-bridge.mjs","--check");
  run(core,process.execPath,"scripts/package-openreaper-alpha.mjs","--platform",target,
    "--out-dir",path.dirname(root),"--allow-dirty","--skip-smoke","--skip-zip");
  const runtime = path.join(import.meta.dirname,"runtime");
  await cp(runtime,app,{recursive:true,filter:f=>path.basename(f)!=="node_modules"});
  run(app,"npm","ci","--omit=dev","--ignore-scripts","--no-bin-links","--no-audit","--no-fund",
    ...(windows ? ["--os=win32","--cpu=x64"] : []));
  // Include both tracked files and new working-tree files so local trial builds
  // exercise the exact feature set being developed, without requiring a commit.
  const files = run(repo,"git","ls-files","-z","--cached","--others","--exclude-standard","--","packages/pi-extension-openreaper",
    "reaper/packs/core/lib/json.lua","scripts/studio/lib","scripts/studio/reaper","scripts/studio/studio-pi-*.mjs",
    "packaging/studio/AGENTS.md","packaging/studio/workspace","vendor/openreaper-core").split("\0").filter(Boolean);
  // A trial build may include uncommitted features, but it must never absorb
  // test fixtures or a developer's local model/image preferences.
  for (const file of files) {
    assert.ok(!/(^|\/)__tests__(\/|$)/.test(file),`Test files cannot ship: ${file}`);
    assert.ok(!/(^|\/)(?:models\.json|auth\.json|\.env(?:\..*)?|forge-image\.json|settings\.json|.*\.(?:pem|key|rpp))$/.test(file),`Local preferences cannot ship: ${file}`);
  }
  for (const file of files) {
    if (file.endsWith(".DS_Store")) continue;
    const src = path.join(repo,file);
    if (/^vendor\/openreaper-core\/(packages|reaper)\//.test(file))
      assert.ok((await readFile(src)).equals(await readFile(path.join(core,file.slice("vendor/openreaper-core/".length)))),file);
    await copy(src,path.join(app,file));
  }
  const bin = path.join(root,"bin");
  const nodeRoot = process.env.STUDIO_NODE_ROOT || path.join(os.homedir(),".openreaper/labs/toolchain-node-24.14.0");
  const assets = windows ? [
    [path.join(assetDir,"node.exe"),path.join(bin,"node.exe"),"63c259c81e5d472b5f11c8d506070130cb04a1ecf84b80377a34ed6ec9048088"],
    [path.join(assetDir,"ffmpeg.exe"),path.join(bin,"ffmpeg.exe"),"04e1307997530f9cf2fe35cba2ca7e8875ca91da02f89d6c7243df819c94ad00"],
    [path.join(assetDir,"reaper_reawebapi-x64.dll"),path.join(app,"reaper_reawebapi-x64.dll"),"c675ca0ee5ed8d97385cdcba5e44766c77211b5b3efcb62c49f940c6c00ed52c"],
  ] : [
    [path.join(nodeRoot,"bin/node"),path.join(bin,"node"),"20a18709f0154d668f1bd6f6ea8c2a7ae001447b4b2c339732f22e57a8767a55"],
    [process.env.STUDIO_FFMPEG || path.join(assetDir,"ffmpeg"),path.join(bin,"ffmpeg"),"591260c945d0eef150e3bf82b0ef988bd36a9cecc18ff05d6679617159f0a95e"],
    [process.env.STUDIO_REAWEBAPI || path.join(os.homedir(),"Library/Application Support/REAPER/UserPlugins/reaper_reawebapi-arm64.dylib"),
      path.join(app,"reaper_reawebapi-arm64.dylib"),"7d7eb2d8d8134f3dd1989190a8650378894a9baf5b760471ba8f1d024c1a58fc"],
  ];
  for(const [src,dst,hash] of assets) {
    await copy(src,dst);
    assert.equal(createHash("sha256").update(await readFile(dst)).digest("hex"),hash,src);
    await chmod(dst,0o755);
  }
  await copy(path.join(nodeRoot,"LICENSE"),path.join(app,"NODE-LICENSE"));
  await cp(path.join(import.meta.dirname,"licenses"),path.join(root,"licenses"),{recursive:true});
  const desktop = windows ? "agent-desktop-win32-x64.exe" : "agent-desktop-darwin-arm64";
  const desktopTarget = path.join(bin,windows ? "agent-desktop.exe" : "agent-desktop");
  await copy(path.join(app,"node_modules/agent-desktop/bin",desktop),desktopTarget);
  await chmod(desktopTarget,0o755);
  await rm(path.join(app,"node_modules/agent-desktop/bin"),{recursive:true});
  if (windows) {
    await copy(path.join(import.meta.dirname,"install.cmd"),path.join(root,"install.cmd"));
    for (const name of ["openreaper-mcp.ps1","openreaper-doctor.ps1"]) {
      const file = path.join(bin,name);
      const body = await readFile(file,"utf8");
      await writeFile(file,body.replace('$ErrorActionPreference = "Stop"',
        '$&\n$env:OPENREAPER_NODE_PATH = Join-Path $PSScriptRoot "node.exe"'));
    }
  } else {
    await writeFile(path.join(bin,"pi"),'#!/bin/zsh\nexec "${0:A:h}/node" "${0:A:h}/../studio/node_modules/@earendil-works/pi-coding-agent/dist/cli.js" "$@"\n',{mode:0o755});
    for(const name of ["openreaper-start","openreaper-mcp","openreaper-doctor"]) {
      const file=path.join(bin,name);
      const body=await readFile(file,"utf8");
      await writeFile(file,body.replace("\n",'\nexport PATH="${0:A:h}:$PATH"\n'));
    }
    await copy(path.join(import.meta.dirname,"install.command"),path.join(root,"install.command"));
    await chmod(path.join(root,"install.command"),0o755);
  }
  for(const name of ["install.mjs","verify.mjs"]) await copy(path.join(import.meta.dirname,name),path.join(app,name));
  await rename(path.join(root,"README.txt"),path.join(root,"README-Core.txt"));
  await copy(path.join(import.meta.dirname,"README.txt"),path.join(root,"README.txt"));
  await rename(root,path.join(tmp,"OpenReaper Studio"));
  run(tmp,"/usr/bin/zip","-qry",archive,"OpenReaper Studio");
  run(tmp,"/usr/bin/unzip","-q",archive,"-d","check");
  const check=path.join(tmp,"check/OpenReaper Studio");
  assert.ok((await readFile(path.join(check,"vendor/openreaper-kernel/reaper/bridge/openreaper-live-bridge.lua")))
    .equals(await readFile(path.join(check,"studio/vendor/openreaper-core/reaper/bridge/openreaper-live-bridge.lua"))));
  if (windows) console.log("Run bin\\node.exe studio\\verify.mjs on Windows x64 before distribution.");
  else execFileSync(path.join(check,"bin/node"),[path.join(check,"studio/verify.mjs")],{stdio:"inherit",timeout:90000});
  await rename(path.join(tmp,archive),path.join(dist,archive));
  console.log(path.join(dist,archive));
} finally { await rm(tmp,{recursive:true,force:true}); }
