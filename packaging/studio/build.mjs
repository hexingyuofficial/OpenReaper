import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, copyFile, cp, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import assert from "node:assert/strict";

const repo = path.resolve(import.meta.dirname,"../..");
const core = path.resolve(process.env.OPENREAPER_CORE_CHECKOUT || path.join(repo,"../openreaper-core"));
const run = (cwd,cmd,...args) => execFileSync(cmd,args,{cwd,encoding:"utf8"});
assert.equal(process.platform+"-"+process.arch,"darwin-arm64");
const manifest = JSON.parse(await readFile(path.join(repo,"vendor/openreaper-core/manifest.json")));
assert.equal(run(core,"git","rev-parse","HEAD").trim(),manifest.source.commit,"请先 npm run core:sync");
run(repo,process.execPath,"scripts/verify-openreaper-core.mjs");
const dist = path.join(repo,"dist");
await mkdir(dist,{recursive:true});
const tmp = await mkdtemp(path.join(dist,".studio-"));
const root = path.join(tmp,"OpenReaper-alpha");
const app = path.join(root,"studio");
const archive = "OpenReaper-Studio-macOS-arm64.zip";
const copy = async (src,dst) => {
  await mkdir(path.dirname(dst),{recursive:true});
  await copyFile(src,dst);
};
try {
  console.log("Building Core",manifest.source.commit);
  run(core,process.execPath,"scripts/package-openreaper-alpha.mjs","--out-dir",tmp,"--skip-smoke","--skip-zip");
  const runtime = path.join(import.meta.dirname,"runtime");
  await cp(runtime,app,{recursive:true,filter:f=>path.basename(f)!=="node_modules"});
  run(app,"npm","ci","--omit=dev","--ignore-scripts","--no-bin-links","--no-audit","--no-fund");
  // Include both tracked files and new working-tree files so local trial builds
  // exercise the exact feature set being developed, without requiring a commit.
  const files = run(repo,"git","ls-files","-z","--cached","--others","--exclude-standard","--","packages/pi-extension-openreaper",
    "reaper/packs/core/lib/json.lua","scripts/studio/lib","scripts/studio/reaper","scripts/studio/studio-pi-*.mjs",
    "packaging/studio/AGENTS.md","packaging/studio/workspace","vendor/openreaper-core").split("\0").filter(Boolean);
  // A trial build may include uncommitted features, but it must never absorb
  // test fixtures or a developer's local model/image preferences.
  for (const file of files) {
    assert.ok(!/(^|\/)__tests__(\/|$)/.test(file),`Test files cannot ship: ${file}`);
    assert.ok(!/(^|\/)(?:models\.json|forge-image\.json)$/.test(file),`Local preferences cannot ship: ${file}`);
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
  const assets = [
    [path.join(nodeRoot,"bin/node"),path.join(bin,"node"),"20a18709f0154d668f1bd6f6ea8c2a7ae001447b4b2c339732f22e57a8767a55"],
    [process.env.STUDIO_FFMPEG || path.join(os.homedir(),".local/bin/ffmpeg"),path.join(bin,"ffmpeg"),"a90e3db6a3fd35f6074b013f948b1aa45b31c6375489d39e572bea3f18336584"],
    [process.env.STUDIO_REAWEBAPI || path.join(os.homedir(),"Library/Application Support/REAPER/UserPlugins/reaper_reawebapi-arm64.dylib"),
      path.join(app,"reaper_reawebapi-arm64.dylib"),"7d7eb2d8d8134f3dd1989190a8650378894a9baf5b760471ba8f1d024c1a58fc"],
  ];
  for(const [src,dst,hash] of assets) {
    await copy(src,dst);
    assert.equal(createHash("sha256").update(await readFile(dst)).digest("hex"),hash,src);
    await chmod(dst,0o755);
  }
  await copy(path.join(nodeRoot,"LICENSE"),path.join(app,"NODE-LICENSE"));
  await copy(path.join(app,"node_modules/agent-desktop/bin/agent-desktop-darwin-arm64"),path.join(bin,"agent-desktop"));
  await chmod(path.join(bin,"agent-desktop"),0o755);
  await rm(path.join(app,"node_modules/agent-desktop/bin"),{recursive:true});
  await writeFile(path.join(bin,"pi"),'#!/bin/zsh\nexec "${0:A:h}/node" "${0:A:h}/../studio/node_modules/@earendil-works/pi-coding-agent/dist/cli.js" "$@"\n',{mode:0o755});
  for(const name of ["openreaper-start","openreaper-mcp","openreaper-doctor"]) {
    const file=path.join(bin,name);
    const body=await readFile(file,"utf8");
    await writeFile(file,body.replace("\n",'\nexport PATH="${0:A:h}:$PATH"\n'));
  }
  for(const name of ["install.mjs","verify.mjs"]) await copy(path.join(import.meta.dirname,name),path.join(app,name));
  await copy(path.join(import.meta.dirname,"install.command"),path.join(root,"install.command"));
  await chmod(path.join(root,"install.command"),0o755);
  await rename(path.join(root,"README.txt"),path.join(root,"README-Core.txt"));
  await copy(path.join(import.meta.dirname,"README.txt"),path.join(root,"README.txt"));
  await rename(root,path.join(tmp,"OpenReaper Studio"));
  run(tmp,"/usr/bin/zip","-qry",archive,"OpenReaper Studio");
  run(tmp,"/usr/bin/unzip","-q",archive,"-d","check");
  const check=path.join(tmp,"check/OpenReaper Studio");
  execFileSync(path.join(check,"bin/node"),[path.join(check,"studio/verify.mjs")],{stdio:"inherit",timeout:90000});
  await rename(path.join(tmp,archive),path.join(dist,archive));
  console.log(path.join(dist,archive));
} finally { await rm(tmp,{recursive:true,force:true}); }
