// Run only for an explicit paste into the composer. Never change the pasteboard.
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstat, mkdir, readdir, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { publishResponse, readPromptPayload } from "./lib/agent-seam/read-payload.mjs";

const paste = String.raw`
ObjC.import("AppKit")
function run() {
  const board = $.NSPasteboard.generalPasteboard;
  const items = board.pasteboardItems;
  const files = [];
  for (let i=0; i<Math.min(16, Number(items.count)); ++i) {
    const value = items.objectAtIndex(i).stringForType("public.file-url");
    if (!value.js) continue;
    const url = $.NSURL.URLWithString(value);
    if (url.isFileURL) files.push({path:ObjC.unwrap(url.path)});
  }
  if (files.length) return JSON.stringify({files});
  const type = board.availableTypeFromArray(["public.png","public.tiff"]);
  if (!type.js) return "{}";
  let data = board.dataForType(type);
  if (type.js !== $.NSPasteboardTypePNG.js) {
    const bitmap = $.NSBitmapImageRep.imageRepWithData(data);
    data = bitmap.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, {});
  }
  if (!data.length || data.length > 6000000) return JSON.stringify({text:"请粘贴小于 6 MB 的截图。"});
  return JSON.stringify({png:ObjC.unwrap(data.base64EncodedStringWithOptions(0))});
}`;

const windowsPaste = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new()
Add-Type -AssemblyName System.Windows.Forms
$board = [Windows.Forms.Clipboard]
if ($board::ContainsFileDropList()) {
  $files = @($board::GetFileDropList() | Select-Object -First 16 | ForEach-Object { @{path=$_} })
  @{files=$files} | ConvertTo-Json -Compress -Depth 4
} elseif ($board::ContainsImage()) {
  $picture = $board::GetImage()
  $stream = [IO.MemoryStream]::new()
  try {
    $picture.Save($stream,[Drawing.Imaging.ImageFormat]::Png)
    if ($stream.Length -gt 6000000) { throw 'Image too large' }
    @{png=[Convert]::ToBase64String($stream.ToArray())} | ConvertTo-Json -Compress
  } finally { $picture.Dispose(); $stream.Dispose() }
} else { '{}' }`;

async function saveImage(bytes) {
  const base = process.env.LAB_ROOT || path.join(os.homedir(), ".openreaper/studio");
  const dir = path.join(base, "clipboard");
  await mkdir(dir, { recursive:true, mode:0o700 });
  const info = await lstat(dir);
  if (!info.isDirectory() || (process.platform !== "win32" && ((info.mode & 0o077) || info.uid !== process.getuid()))) throw Error();
  const list = [];
  for (const name of await readdir(dir)) {
    if (!/^paste-[a-f0-9-]{36}\.png$/.test(name)) continue;
    const file = path.join(dir,name);
    const stat = await lstat(file).catch(() => null);
    if (stat?.isFile()) list.push({file, time:stat.mtimeMs});
  }
  list.sort((a,b) => b.time - a.time);
  for (const [index, item] of list.entries()) {
    if (index >= 23 || Date.now() - item.time > 86400000) await unlink(item.file).catch(() => {});
  }
  const file = path.join(dir, "paste-" + randomUUID() + ".png");
  await writeFile(file,bytes,{flag:"wx",mode:0o600});
  return {path:file, label:"截图 · " + path.basename(file).slice(6,12), temporary:true};
}

async function readPaste(request) {
  if (!["darwin","win32"].includes(process.platform) || (await readPromptPayload(request)).contract !== "openreaper.studio.clipboard_image.v1")
    return {ok:false};
  const [command, args] = process.platform === "win32"
    ? ["powershell.exe",["-NoProfile","-NonInteractive","-STA","-Command",windowsPaste]]
    : ["/usr/bin/osascript",["-l","JavaScript","-e",paste]];
  const { stdout } = await promisify(execFile)(command,args,
    {timeout:9000, maxBuffer:8500000, windowsHide:true});
  const result = JSON.parse(stdout);
  if (result.png) return {ok:true, files:[await saveImage(Buffer.from(result.png,"base64"))]};
  return {ok:!result.text, ...result};
}

const request = process.argv[2];
if (request?.endsWith(".request.json")) {
  const result = await readPaste(request).catch(() => ({ok:false, text:"无法粘贴附件，请改用拖放。"}));
  await publishResponse(request.replace(/\.request\.json$/, ".response.json"),result);
}
