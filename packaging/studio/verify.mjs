// Exercise the extracted distribution, never the developer profile.
import { execFileSync, spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile, rm, access, readdir } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";
import os from "node:os";
import { pathToFileURL } from "node:url";
import path from "node:path";
const home = await mkdtemp(path.join(os.tmpdir(),"studio clean "));
const root = path.join(home,".openreaper/current");
const bin = path.join(root,"bin");
const app = path.join(root,"studio");
const windows = process.platform === "win32";
const system = process.env.SystemRoot;
const systemPath = windows ? [path.join(system,"System32"),system,path.join(system,"System32/WindowsPowerShell/v1.0")].join(";") : "/usr/bin:/bin:/usr/sbin:/sbin";
const env = { HOME:home, PATH:bin+path.delimiter+systemPath, LANG:"en_US.UTF-8", TMPDIR:os.tmpdir(),
  ...(windows ? {SystemRoot:system, USERPROFILE:home, APPDATA:path.join(home,"Roaming"), LOCALAPPDATA:path.join(home,"Local"),
    TEMP:os.tmpdir(), TMP:os.tmpdir(), ComSpec:process.env.ComSpec, PATHEXT:process.env.PATHEXT,
    OPENREAPER_AGENT_DESKTOP_BIN:path.join(bin,"agent-desktop.exe")} : {}) };
const node = path.join(bin,windows ? "node.exe" : "node");
const piCommand = windows ? node : path.join(bin,"pi");
const piArgs = windows ? [path.join(app,"node_modules/@earendil-works/pi-coding-agent/dist/cli.js")] : [];
const run = (cmd,...args) => execFileSync(cmd,args,{env,cwd:home,encoding:"utf8",timeout:180000});
let hostPid, piPid;
try {
  run(process.execPath,path.join(import.meta.dirname,"install.mjs"),"--isolated-check");
  const resource = path.join(home,windows ? "Roaming/REAPER" : "Library/Application Support/REAPER");
  await access(path.join(home,".openreaper/studio/workspace/MEMORY.md"));
  const productPrompt = await readFile(path.join(app,"packages/pi-extension-openreaper/system-prompt.mjs"),"utf8");
  assert.match(productPrompt,/registerOpenReaperSystemPrompt/);
  assert.match(productPrompt,/before_agent_start/);
  assert.doesNotMatch(productPrompt,/用中文简短说明|briefly explain the result/i);
  await access(path.join(root,"bin/openreaper-start-mcp-bridge.lua"));
  await access(path.join(root,"vendor/openreaper-kernel/packages/mcp-server/src/bridge-restart-v1.mjs"));
  const dialog = path.join(resource,"Scripts/OpenReaper/studio/dialog");
  if (windows) assert.equal(await readFile(path.join(dialog,"studio-home.txt"),"utf8"),home.replaceAll("\\","/"));
  for (const f of ["midi_import.lua","forge.lua","forge/dsp.lua","forge/scope.lua","forge/rack.lua","forge/index.html","forge/app.js","forge/style.css","web/app.js","web/settings.js","web/fonts/DepartureMono-Regular.woff2","web/index.html","web/style.css","web_window.lua","web.lua","json.lua"])
    await access(path.join(dialog,f));
  for(const name of await readdir(dialog)) if(name.endsWith(".lua"))
    assert.doesNotMatch(await readFile(path.join(dialog,name),"utf8"),/ImGui_/);
  await access(path.join(resource,windows ? "UserPlugins/reaper_reawebapi-x64.dll" : "UserPlugins/reaper_reawebapi-arm64.dylib"));
  await access(path.join(resource,"Effects/OpenReaper_Listen_Buffer.jsfx"));
  assert.equal(run(piCommand,...piArgs,"--version").trim(),"0.79.2");
  const ffmpeg = path.join(bin,windows ? "ffmpeg.exe" : "ffmpeg");
  assert.doesNotMatch(run(ffmpeg,"-version"), /--enable-nonfree/);
  const frame = path.join(home,"frame.png");
  run(ffmpeg,"-loglevel","error","-f","lavfi","-i","color=blue:s=64x64","-frames:v","1",frame);
  assert.equal((await readFile(frame)).toString("ascii",1,4),"PNG");
  const load = file => import(pathToFileURL(path.join(app,"packages/pi-extension-openreaper",file)));
  const { extractVideoFrames, findFfmpeg } = await load("media-frames.mjs");
  const { analyzeAudioFile } = await load("dsp-analysis.mjs");
  assert.equal(findFfmpeg(env),ffmpeg);
  const video = path.join(home,"视频 test.mp4");
  const wave = path.join(home,"音频 test.wav");
  run(ffmpeg,"-loglevel","error","-f","lavfi","-i","color=red:s=64x64:d=1","-c:v","mpeg4",video);
  const [sample] = await extractVideoFrames(video,[0.25],{ffmpeg});
  assert.equal(sample.data.readUInt16BE(0),0xffd8);
  run(ffmpeg,"-loglevel","error","-f","lavfi","-i","sine=frequency=440:duration=1",wave);
  const {metrics} = await analyzeAudioFile(wave);
  assert.ok(Math.abs(metrics.dominant_frequency_hz-440)<30);
  console.log("Video frame + DSP OK:",metrics.dominant_frequency_hz,"Hz");
  const { getPracticalKernel } = await load("practical-kernel.mjs");
  const kernel = await getPracticalKernel({env});
  const catalog = await kernel.listTemplates({surface:"catalog",limit:1});
  const recipes = await kernel.listRecipes();
  assert.ok(catalog.ok && catalog.result.count && recipes.ok && recipes.total);
  console.log("Core catalog + recipes OK:", recipes.total);
  const toolsFile = path.join(home,"tools.json");
  const inspector = path.join(home,"check.mjs");
  await writeFile(inspector, 'import fs from "node:fs";export default pi=>pi.on("session_start",()=>{fs.writeFileSync(process.env.TOOLS_FILE, JSON.stringify(pi.getActiveTools()))})');
  const extension = path.join(app,"packages/pi-extension-openreaper/openreaper-extension.mjs");
  const pi = spawn(piCommand,[...piArgs,"--mode","rpc","--no-extensions","--extension",extension,"--extension",inspector],
    {env:{...env,OPENREAPER_STUDIO_REPO_ROOT:app,OPENREAPER_STUDIO_SCOPE_FILE:path.join(home,"scope"),
      PI_CODING_AGENT_DIR:path.join(home,".openreaper/studio/pi/agent"),TOOLS_FILE:toolsFile},cwd:home,stdio:["pipe","ignore","inherit"]});
  try {
    for(let i=0;i<100 && pi.exitCode===null;i++) {
      if(await access(toolsFile).then(()=>true,()=>false)) break;
      await delay(150);
    }
    const names=JSON.parse(await readFile(toolsFile));
    for(const name of ["openreaper_midi","openreaper_image","openreaper_forge","openreaper_theme","openreaper_search_actions","openreaper_run_action","openreaper_computer_desktop_screenshot","restart_bridge","openreaper_ping","openreaper_get_state","openreaper_call_template",
      "openreaper_find_media","openreaper_capture_video_frames","openreaper_analyze_dsp","openreaper_silent_export","openreaper_computer_desktop_snapshot",
      "openreaper_list_recipes","openreaper_list_templates","openreaper_undo","openreaper_propose_edit","search","fetch","read"])
      assert.ok(names.includes(name),"missing Pi tool: "+name+"; "+names.join(","));
    console.log("Pi active tools:", names.join(", "));
  } finally { pi.kill(); }
  const profile = path.join(home,".openreaper/studio");
  const config = JSON.parse(await readFile(path.join(profile,"face-config-v1.json")));
  assert.equal(config.nodeCommand,node);
  const request = path.join(profile,"private/startup.request.json");
  await mkdir(path.dirname(request),{recursive:true,mode:0o700});
  await writeFile(request,JSON.stringify({contract:"openreaper.studio.preferences.v1",action:"load",startup:true}));
  execFileSync(config.nodeCommand,[config.piBridgeScript,request.replaceAll("\\","/"),"--quiet"],{
    env:{...env,PATH:systemPath},cwd:home,timeout:45000});
  const info=JSON.parse(await readFile(path.join(profile,"pi-rpc-endpoint-v1.json")));
  hostPid=info.hostPid;
  piPid=info.piPid;
  assert.equal(JSON.parse(await readFile(path.join(profile,"face-config-v1.json"))).piRpcUrl,info.promptUrl);
  const check=await fetch(info.promptUrl.replace(/prompt$/,"check"),{signal:AbortSignal.timeout(12000)});
  assert.equal((await check.json()).ok,true);
  const response = await fetch(info.commandsUrl,{signal:AbortSignal.timeout(10000)});
  const skills = (await response.json()).commands.filter(c=>c.source==="skill").map(c=>c.name).sort();
  assert.deepEqual(skills,["skill:plugin-designer","skill:skill-creator","skill:theme-designer"]);
  console.log("Isolated Studio + Pi RPC: OK", skills);
  if (windows) {
    const oldPid = hostPid;
    await writeFile(request,JSON.stringify({contract:"openreaper.studio.preferences.v1",action:"restart"}));
    run(node,config.piBridgeScript,request,"--quiet");
    const fresh = JSON.parse(await readFile(path.join(profile,"pi-rpc-endpoint-v1.json")));
    hostPid=fresh.hostPid;
    piPid=fresh.piPid;
    assert.notEqual(hostPid,oldPid);
    const alive = () => { try { process.kill(oldPid,0); return true; } catch { return false; } };
    for(let i=0;i<50 && alive();i++) await delay(100);
    assert.ok(!alive(),"orphaned Windows RPC host after restart");
    console.log("Windows Pi restart: OK");
  }
} finally {
  if (Number.isSafeInteger(hostPid) && hostPid>1) {
    if (windows && piPid>1) try { process.kill(piPid); } catch {}
    try { process.kill(hostPid,"SIGTERM"); } catch {}
    for (let i=0;i<30;i++) {
      if (windows && piPid>1) try { process.kill(piPid); } catch {}
    try { process.kill(hostPid,0); } catch { break; }
      await delay(100);
    }
  }
  await rm(home,{recursive:true,force:true,maxRetries:5});
}
