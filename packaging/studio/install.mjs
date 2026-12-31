import { copyFile, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const homeDir = os.homedir();
const root = path.join(homeDir, ".openreaper/current");
const app = path.join(root, "studio");
const windows = process.platform === "win32";
const resource = windows ? path.join(process.env.APPDATA, "REAPER") : path.join(homeDir, "Library/Application Support/REAPER");
const nodeCommand = path.join(root, windows ? "bin/node.exe" : "bin/node");
const piCommand = windows ? path.join(app,"node_modules/@earendil-works/pi-coding-agent/dist/cli.js") : path.join(root,"bin/pi");
const packageRoot = path.resolve(import.meta.dirname, "..");
if (root === packageRoot) throw Error("请从解压目录运行安装器。");
const load = file => import(pathToFileURL(path.join(app, "scripts/studio/lib", file)));
const running = windows
  ? /"reaper\.exe"/i.test(execFileSync("tasklist.exe", ["/FI","IMAGENAME eq reaper.exe","/FO","CSV","/NH"], {encoding:"utf8"}))
  : execFileSync("/bin/ps", ["-ax", "-o", "comm="], {encoding:"utf8"}).includes("/Contents/MacOS/REAPER");
if (running && !process.argv.includes("--isolated-check"))
  throw Error("请保存工程并退出 REAPER 后再安装。");
if (process.argv.includes("--isolated-check") && (!homeDir.startsWith(os.tmpdir()+path.sep) || !resource.startsWith(homeDir+path.sep)))
  throw Error("验证必须使用临时用户目录。");
execFileSync(process.execPath, [path.join(packageRoot,"installer/install-openreaper.mjs"),
  "--skip-client-config","--reaper-resource-root",resource], {stdio:["ignore","ignore","inherit"]});
const plugin = windows ? "reaper_reawebapi-x64.dll" : "reaper_reawebapi-arm64.dylib";
const plugins = path.join(resource, "UserPlugins");
await mkdir(plugins, {recursive:true});
const target = path.join(plugins,plugin);
await copyFile(path.join(app,plugin),target+".next");
await rename(target+".next",target);
const {installFaceBundle} = await load("face/install.mjs");
const {writeFaceConfig} = await load("face/runtime-config.mjs");
const {resolveStudioPiLayout} = await load("pi/private-layout.mjs");
const {installStudioWorkspaceContract} = await load("pi/studio-contract.mjs");
const {emptyStudioState,writeStudioState} = await load("state.mjs");
const {studioStatePath} = await load("paths.mjs");
const face = await installFaceBundle({reaperResourceRoot:resource,repoRoot:app});
// Windows Lua's getenv uses the legacy code page, even on UTF-8 REAPER.
if (windows) await writeFile(path.join(face.moduleDir,"studio-home.txt"),homeDir.replaceAll("\\","/"),"utf8");
for (const file of ["bootstrap.lua","selection_pills.lua","ui_scope.lua","ui_fonts.lua"])
  await rm(path.join(face.moduleDir,file),{force:true});
const layout = resolveStudioPiLayout({homeDir,env:{}});
for (const dir of [layout.agentDir,layout.sessionsDir,layout.workspaceDir])
  await mkdir(dir,{recursive:true,mode:0o700});
await installStudioWorkspaceContract({workspaceDir:layout.workspaceDir,repoRoot:app});
const bridge = path.join(app,"scripts/studio/studio-pi-send.mjs");
const state = emptyStudioState();
state.installRoot=root;
state.face={installed:true,...face,piBridgeScript:bridge};
state.pi={mode:"pending", command:piCommand, privateRoot:layout.piRoot,
  cwd:layout.workspaceDir,agentDir:layout.agentDir,
  extensionEntry:path.join(app,"packages/pi-extension-openreaper/openreaper-extension.mjs")};
await writeStudioState(studioStatePath(homeDir),state);
await writeFaceConfig(homeDir,{nodeCommand,repoRoot:app,piBridgeScript:bridge,
  piCommandsScript:path.join(app,"scripts/studio/studio-pi-commands.mjs"),piMode:"rpc_background",piPrivateAgentDir:layout.agentDir});
console.log("OpenReaper Studio 安装完成。打开 REAPER 后在 OpenReaper 菜单里配置模型。");
