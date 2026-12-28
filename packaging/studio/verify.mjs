// Exercise the extracted distribution, never the developer profile.
import { execFileSync, spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile, rm, access, readdir } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
const home = await mkdtemp(path.join(os.tmpdir(),"studio clean "));
const root = path.join(home,".openreaper/current");
const bin = path.join(root,"bin");
const app = path.join(root,"studio");
const env = { HOME:home, PATH:bin+":/usr/bin:/bin:/usr/sbin:/sbin", LANG:"en_US.UTF-8", TMPDIR:os.tmpdir() };
const run = (cmd,...args) => execFileSync(cmd,args,{env,cwd:home,encoding:"utf8",timeout:60000});
let hostPid;
try {
  run(process.execPath,path.join(import.meta.dirname,"install.mjs"),"--isolated-check");
  const resource = path.join(home,"Library/Application Support/REAPER");
  await access(path.join(home,".openreaper/studio/workspace/MEMORY.md"));
  await access(path.join(root,"bin/openreaper-start-mcp-bridge.lua"));
  await access(path.join(root,"vendor/openreaper-kernel/packages/mcp-server/src/bridge-restart-v1.mjs"));
  const dialog = path.join(resource,"Scripts/OpenReaper/studio/dialog");
  for (const f of ["midi_import.lua","forge.lua","forge/dsp.lua","forge/rack.lua","forge/index.html","forge/app.js","forge/style.css","web/app.js","web/index.html","web/style.css","web_window.lua","web.lua","json.lua"])
    await access(path.join(dialog,f));
  for(const name of await readdir(dialog)) if(name.endsWith(".lua"))
    assert.doesNotMatch(await readFile(path.join(dialog,name),"utf8"),/ImGui_/);
  await access(path.join(resource,"UserPlugins/reaper_reawebapi-arm64.dylib"));
  await access(path.join(resource,"Effects/OpenReaper_Listen_Buffer.jsfx"));
  assert.equal(run("pi","--version").trim(),"0.79.2");
  run("ffmpeg","-version");
  const toolsFile = path.join(home,"tools.json");
  const inspector = path.join(home,"check.mjs");
  await writeFile(inspector, 'import fs from "node:fs";export default pi=>pi.on("session_start",()=>{fs.writeFileSync(process.env.TOOLS_FILE, JSON.stringify(pi.getActiveTools()))})');
  const extension = path.join(app,"packages/pi-extension-openreaper/openreaper-extension.mjs");
  const pi = spawn("pi",["--mode","rpc","--no-extensions","--extension",extension,"--extension",inspector],
    {env:{...env,OPENREAPER_STUDIO_REPO_ROOT:app,OPENREAPER_STUDIO_SCOPE_FILE:path.join(home,"scope"),
      PI_CODING_AGENT_DIR:path.join(home,".openreaper/studio/pi/agent"),TOOLS_FILE:toolsFile},cwd:home,stdio:["pipe","ignore","inherit"]});
  try {
    for(let i=0;i<100 && pi.exitCode===null;i++) {
      if(await access(toolsFile).then(()=>true,()=>false)) break;
      await delay(150);
    }
    const names=JSON.parse(await readFile(toolsFile));
    for(const name of ["openreaper_midi","openreaper_image","openreaper_forge","openreaper_theme","openreaper_search_actions","openreaper_run_action","openreaper_computer_desktop_screenshot","restart_bridge","openreaper_ping","openreaper_get_state","openreaper_call_template",
      "openreaper_find_media","openreaper_capture_video_frames","openreaper_analyze_dsp","openreaper_computer_desktop_snapshot",
      "openreaper_list_recipes","openreaper_list_templates","openreaper_undo","openreaper_propose_edit","search","fetch","read"])
      assert.ok(names.includes(name),"missing Pi tool: "+name+"; "+names.join(","));
    console.log("Pi active tools:", names.join(", "));
  } finally { pi.kill(); }
  const profile = path.join(home,".openreaper/studio");
  const config = JSON.parse(await readFile(path.join(profile,"face-config-v1.json")));
  assert.equal(config.nodeCommand,path.join(bin,"node"));
  const request = path.join(profile,"private/startup.request.json");
  await mkdir(path.dirname(request),{recursive:true,mode:0o700});
  await writeFile(request,JSON.stringify({contract:"openreaper.studio.preferences.v1",action:"load",startup:true}));
  execFileSync(config.nodeCommand,[config.piBridgeScript,request,"--quiet"],{
    env:{...env,PATH:"/usr/bin:/bin:/usr/sbin:/sbin"},cwd:home,timeout:20000});
  const info=JSON.parse(await readFile(path.join(profile,"pi-rpc-endpoint-v1.json")));
  hostPid=info.hostPid;
  assert.equal(JSON.parse(await readFile(path.join(profile,"face-config-v1.json"))).piRpcUrl,info.promptUrl);
  const check=await fetch(info.promptUrl.replace(/prompt$/,"check"),{signal:AbortSignal.timeout(12000)});
  assert.equal((await check.json()).ok,true);
  const response = await fetch(info.commandsUrl,{signal:AbortSignal.timeout(10000)});
  const skills = (await response.json()).commands.filter(c=>c.source==="skill").map(c=>c.name).sort();
  assert.deepEqual(skills,["skill:plugin-designer","skill:skill-creator","skill:theme-designer"]);
  console.log("Isolated Studio + Pi RPC: OK", skills);
} finally {
  if (Number.isSafeInteger(hostPid) && hostPid>1) {
    try { process.kill(hostPid,"SIGTERM"); } catch {}
    for (let i=0;i<30;i++) {
      try { process.kill(hostPid,0); } catch { break; }
      await delay(100);
    }
  }
  await rm(home,{recursive:true,force:true});
}
