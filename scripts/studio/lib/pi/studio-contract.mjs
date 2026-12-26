import { existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { repoRootFromStudio } from "../paths.mjs";

const previousAgentHashes = new Set([
  "1b8dfd6615bda9238f22b88973f1f7e6138b281740d0e6f0a1714ff8d4bf29be",
  "500bd3615da5bdf2a2bc6fc58eb21502d47609a5d5ba24a84ee9f56d4682cf8c",
  "8470a5206d471c29271d29e82f05a40a002eff62f1f8dab81422895e02dde124",
  "2771dcba91ff24af3fb18754944aadb4c617b4741ee9d1ac7344b40f6277f79b",
  "84efde4cb22a6a6ae763db4219e63093cb414c6e30ccb281998a5c8b9ca65c5f",
  "b49a435f259008a19bf24cc2111694587d02a8b700984caf0631bed432c1f847",
]);
const previousSystemHash = "f4b9d4cc4e54c0c44ea6776ebb2c01581361949063add0cf99e9bef5ecc823b0";

async function hashFile(file) {
  return createHash("sha256").update(await readFile(file)).digest("hex");
}

export function studioContractTemplateDir(repoRoot = repoRootFromStudio()) {
  return path.join(repoRoot, "packaging", "studio");
}

export function studioAgentsTemplatePath(repoRoot = repoRootFromStudio()) {
  return path.join(studioContractTemplateDir(repoRoot), "AGENTS.md");
}

/**
 * Copy the single Studio agent contract into the Pi workspace if missing.
 * Never overwrites user-edited copies. Never writes secrets.
 */
export async function installStudioWorkspaceContract({
  workspaceDir,
  repoRoot = repoRootFromStudio(),
} = {}) {
  if (!workspaceDir) {
    return { installed: false, reason: "missing_workspace" };
  }
  const agentsSrc = studioAgentsTemplatePath(repoRoot);
  if (!existsSync(agentsSrc)) return { installed: false, reason: "missing_template", agentsSrc };
  await mkdir(workspaceDir, { recursive: true });
  const agentsDest = path.join(workspaceDir, "AGENTS.md");
  const copied = [];
  if (!existsSync(agentsDest)) {
    await copyFile(agentsSrc, agentsDest);
    copied.push("AGENTS.md");
  } else if (previousAgentHashes.has(await hashFile(agentsDest))) {
    await copyFile(agentsSrc, agentsDest);
    copied.push("AGENTS.md (updated)");
  }
  const memoryFiles = [
    "MEMORY.md",
    "memories/mixing.md",
    "memories/sound_design.md",
    "memories/plugins.md",
    "memories/libraries.md",
  ];
  for (const relative of memoryFiles) {
    const source = path.join(studioContractTemplateDir(repoRoot), "workspace", relative);
    const destination = path.join(workspaceDir, relative);
    if (!existsSync(source) || existsSync(destination)) continue;
    await mkdir(path.dirname(destination), { recursive: true });
    await copyFile(source, destination);
    copied.push(relative);
  }
  const previousSystem = path.join(workspaceDir, ".pi", "SYSTEM.md");
  if (existsSync(previousSystem) && await hashFile(previousSystem) === previousSystemHash) {
    await rm(previousSystem);
    copied.push("removed duplicate SYSTEM.md");
  }
  return {
    installed: true,
    copied,
    agentsDest,
    skippedExisting: copied.length === 0,
  };
}
