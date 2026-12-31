import { existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { repoRootFromStudio } from "../paths.mjs";

const previousAgentHashes = new Set([
  "ad63c38e1c812ff6ef16acab4b9e898de2a9483cc65f90defae514b15d11a2cc",
  "6fac361a2daee3e421db39d305a8bb33de138afb34cf6a48c642bf85cf9a41da",
  "1b8dfd6615bda9238f22b88973f1f7e6138b281740d0e6f0a1714ff8d4bf29be",
  "500bd3615da5bdf2a2bc6fc58eb21502d47609a5d5ba24a84ee9f56d4682cf8c",
  "8470a5206d471c29271d29e82f05a40a002eff62f1f8dab81422895e02dde124",
  "2771dcba91ff24af3fb18754944aadb4c617b4741ee9d1ac7344b40f6277f79b",
  "84efde4cb22a6a6ae763db4219e63093cb414c6e30ccb281998a5c8b9ca65c5f",
  "b49a435f259008a19bf24cc2111694587d02a8b700984caf0631bed432c1f847",
  "dc8e118300505baa3a874f2ed131d3697e0295c7dde2420d76448103312b8734",
  "53c034870f05a8e6807be85fd690da86e0fbdef971d1575035a12666ce5bb578",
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
 * Seed the user-editable Pi workspace with personal agent preferences.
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
  const seedFiles = [
    "MEMORY.md",
    "memories/mixing.md",
    "memories/sound_design.md",
    "memories/plugins.md",
    "memories/libraries.md",
    "skills/theme-designer/SKILL.md",
    "skills/theme-designer/recolor.mjs",
    "skills/skill-creator/SKILL.md", "skills/plugin-designer/SKILL.md",
  ];
  for (const relative of seedFiles) {
    const source = path.join(studioContractTemplateDir(repoRoot), "workspace", relative);
    const destination = path.join(workspaceDir, relative);
    if (!existsSync(source)) continue;
    // Replace only the previous blank index, never a user's notes.
    if (existsSync(destination) && !(relative === "MEMORY.md" &&
      await hashFile(destination) === "8fe51a3c7310c437fdd28d5acd1e40eadd890e00b6c8be5129d751bad9ffd0dd")) continue;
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
