import { execFile } from "node:child_process";
import { lstat, readdir } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
async function openLocal(file, folder) {
  if (process.platform === "darwin") return run("/usr/bin/open", folder ? [file] : ["-t", file]);
  if (process.platform === "win32") return run(folder ? "explorer.exe" : "notepad.exe", [file]);
  return run("xdg-open", [file]);
}

// Only open Studio's own Markdown files. The WebView never supplies a path.
export async function presets(workspace, target, open = openLocal) {
  const agents = path.join(workspace, "AGENTS.md");
  const skills = path.join(workspace, "skills");
  const stat = file => lstat(file).catch(() => null);
  const hasAgents = Boolean((await stat(agents))?.isFile());
  const hasSkills = Boolean((await stat(skills))?.isDirectory());
  const entries = hasSkills ? await readdir(skills, { withFileTypes: true }) : [];
  const files = new Map();
  if (hasAgents) files.set("agents", agents);
  if (hasSkills) files.set("skills", skills);
  const names = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const file = path.join(skills, entry.name, "SKILL.md");
    if (!(await stat(file))?.isFile()) continue;
    names.push(entry.name);
    files.set("skill:" + entry.name, file);
  }
  if (target !== undefined) {
    if (!files.has(target)) return { ok: false, text: "找不到对应的配置文件。" };
    try { await open(files.get(target), target === "skills"); }
    catch { return { ok: false, text: "无法打开配置文件。" }; }
  }
  return { ok: true, presets: { hasAgents, hasSkills, names: names.sort() } };
}
