#!/usr/bin/env node

import { access, lstat, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = path.resolve(process.env.OPENREAPER_CORE_ROOT ?? path.join(repoRoot, "vendor", "openreaper-core"));
const manifestPath = path.join(root, "manifest.json");
const required = [
  manifestPath,
  path.join(root, "packages/core/src/template-catalog-fixtures-v1.mjs"),
  path.join(root, "packages/mcp-server/src/openreaper-mcp-stdio.mjs"),
  path.join(root, "docs/AGENT_START_HERE.md"),
  path.join(root, "reaper/bridge/openreaper-live-bridge.lua"),
];

for (const file of required) await access(file);
const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
if (manifest.contract !== "openreaper.core.sync.v1") throw new Error("Unexpected core manifest contract");
if (!Number.isInteger(manifest.template_count) || manifest.template_count < 1) throw new Error("Core manifest has no templates");

const catalog = await import(`${pathToFileURL(required[1]).href}?verify=${Date.now()}`);
const groups = [
  catalog.createTemplateCatalogWave1aTemplates,
  catalog.createTemplateCatalogWave2aTemplates,
  catalog.createTemplateCatalogWave3bTemplates,
  catalog.createTemplateCatalogCriticalFillTemplates,
  catalog.createTemplateCatalogP1Templates,
  catalog.createTemplateCatalogAlpha3C3Templates,
  catalog.createTemplateCatalogAlpha3_3LifecycleAtomTemplates,
];
const count = groups.flatMap((create) => create()).length;
if (count !== manifest.template_count) throw new Error(`Template count mismatch: manifest=${manifest.template_count}, catalog=${count}`);

const output = (await import("node:child_process")).execFileSync("find", [root, "-type", "l"], { encoding: "utf8" }).trim();
if (output) throw new Error(`Core vendor contains symlinks:\n${output}`);
process.stdout.write(`verified OpenReaper core ${manifest.source?.commit?.slice(0, 12) ?? "unknown"} (${count} templates)\n`);
