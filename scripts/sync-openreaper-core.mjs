#!/usr/bin/env node

import { cp, lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const checkout = path.resolve(
  process.env.OPENREAPER_CORE_CHECKOUT ?? path.join(repoRoot, "..", "openreaper-core"),
);
const vendorParent = path.join(repoRoot, "vendor");
const vendorRoot = path.join(vendorParent, "openreaper-core");
const sourcePaths = [
  "package.json",
  "packages/core/src",
  "packages/mcp-server/src",
  "docs/AGENT_START_HERE.md",
  "reaper/bridge",
  "reaper/actions",
  "recipes",
];

function git(...args) {
  return execFileSync("git", ["-C", checkout, ...args], { encoding: "utf8" }).trim();
}

async function ensureNoSymlinks(root) {
  const entries = await readTree(root);
  for (const entry of entries) {
    const info = await lstat(entry);
    if (info.isSymbolicLink()) throw new Error(`Refusing to sync symlink: ${entry}`);
  }
}

async function readTree(root) {
  const output = execFileSync("find", [root, "-print"], { encoding: "utf8" }).trim();
  return output ? output.split("\n") : [];
}

async function main() {
  const isGit = execFileSync("git", ["-C", checkout, "rev-parse", "--is-inside-work-tree"], {
    encoding: "utf8",
  }).trim();
  if (isGit !== "true") throw new Error(`Core checkout is not a Git worktree: ${checkout}`);

  const commit = git("rev-parse", "HEAD");
  const branch = process.env.OPENREAPER_CORE_REF
    || git("branch", "--show-current")
    || git("for-each-ref", "--contains", "HEAD", "--format=%(refname:short)", "refs/remotes")
      .split("\n").find((value) => value.trim())
    || git("show", "-s", "--format=%D", "HEAD")
    || "(detached)";
  const source = { repository: "https://github.com/hexingyuofficial/OpenReaper.git", branch, commit };

  await mkdir(vendorParent, { recursive: true });
  const staging = await mkdtemp(path.join(vendorParent, ".openreaper-core-sync-"));
  for (const relative of sourcePaths) {
    const from = path.join(checkout, relative);
    try { await lstat(from); } catch { throw new Error(`Core checkout is missing ${relative}: ${from}`); }
    const to = path.join(staging, relative);
    await mkdir(path.dirname(to), { recursive: true });
    await cp(from, to, { recursive: true, force: true, verbatimSymlinks: true });
  }

  await ensureNoSymlinks(staging);
  const catalogModule = path.join(staging, "packages/core/src/template-catalog-fixtures-v1.mjs");
  const catalog = await import(`${pathToFileUrl(catalogModule)}?sync=${Date.now()}`);
  const groups = [
    catalog.createTemplateCatalogWave1aTemplates,
    catalog.createTemplateCatalogWave2aTemplates,
    catalog.createTemplateCatalogWave3bTemplates,
    catalog.createTemplateCatalogCriticalFillTemplates,
    catalog.createTemplateCatalogP1Templates,
    catalog.createTemplateCatalogAlpha3C3Templates,
    catalog.createTemplateCatalogAlpha3_3LifecycleAtomTemplates,
  ];
  const templates = groups.flatMap((create) => create());
  const packCounts = {};
  for (const template of templates) packCounts[template.pack] = (packCounts[template.pack] ?? 0) + 1;
  const manifest = {
    contract: "openreaper.core.sync.v1",
    source,
    synced_at: new Date().toISOString(),
    template_count: templates.length,
    pack_counts: packCounts,
    source_paths: sourcePaths,
    sync_policy: "replace-vendor-after-validation",
  };
  await writeFile(path.join(staging, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  const previous = `${vendorRoot}.previous-${process.pid}`;
  let movedPrevious = false;
  try {
    try {
      await lstat(vendorRoot);
      await rename(vendorRoot, previous);
      movedPrevious = true;
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
    await rename(staging, vendorRoot);
    if (movedPrevious) await rm(previous, { recursive: true, force: true });
  } catch (error) {
    if (movedPrevious) {
      try { await rename(previous, vendorRoot); } catch {}
    }
    await rm(staging, { recursive: true, force: true });
    throw error;
  }
  await syncStudioAgentCapabilityIndex(templates);
  process.stdout.write(
    `synced OpenReaper core ${commit.slice(0, 12)} (${templates.length} templates) from ${branch}\n`,
  );
}

async function syncStudioAgentCapabilityIndex(templates) {
  const agentPath = path.join(repoRoot, "packaging", "studio", "AGENTS.md");
  let text;
  try {
    text = await readFile(agentPath, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") return;
    throw error;
  }
  const markerMatch = text.match(/\n## 全部能力索引（Core \d+）\n/u);
  const marker = `\n## 全部能力索引（Core ${templates.length}）\n`;
  const start = markerMatch?.index ?? -1;
  const base = start >= 0 ? text.slice(0, start).trimEnd() : text.trimEnd();
  const rows = templates.map((template) => `${template.id}=${template.title}`);
  const section = `${marker}\nCore 每次同步自动生成此索引。需要原子能力时按用户原话搜索；命中后用 \`openreaper_list_templates({surface:"catalog",ids:["..."],fields:["id","inputSchema","examples"]})\` 展开。已覆盖的 Macro 优先。\n${rows.join(" | ")}\n`;
  await writeFile(agentPath, `${base}${section}`, "utf8");
}

function pathToFileUrl(file) {
  const normalized = file.split(path.sep).join("/");
  return `file://${normalized.startsWith("/") ? "" : "/"}${normalized}`;
}

main().catch((error) => {
  process.stderr.write(`${error?.stack ?? error}\n`);
  process.exitCode = 1;
});
