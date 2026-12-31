import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { getPracticalKernel, resetPracticalKernel } from "./practical-kernel.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const mcpRoot = path.resolve(here, "..", "mcp-server");

// Keep imports relative so Vite and Node resolve Unicode checkout paths identically.
function kernelSpecifier(srcRel, distRel) {
  const rel = existsSync(path.join(mcpRoot, distRel)) ? distRel : srcRel;
  return `../mcp-server/${rel}`;
}

let cached = null;
let clientCache = null;

function assembleKernel(mods) {
  const [
    queueMod,
    pingMod,
    getStateMod,
    callTemplateMod,
    listTemplatesMod,
    listRecipesMod,
    templatesMod,
    coreMod,
  ] = mods;
  return {
    FileQueueClient: queueMod.FileQueueClient,
    resolveQueueDir: queueMod.resolveQueueDir,
    ping: pingMod.ping,
    getState: getStateMod.getState,
    callTemplate: callTemplateMod.callTemplate,
    listTemplates: listTemplatesMod.listTemplates,
    listRecipes: listRecipesMod.listRecipes,
    registerEnabledTemplates: templatesMod.registerEnabledTemplates,
    CapabilityRegistry: coreMod.CapabilityRegistry,
    parseEnabledPacks: coreMod.parseEnabledPacks,
  };
}

/**
 * Literal specifiers so Vitest can transform TypeScript. Plain Node uses
 * this only when `dist/` is missing (then tools fail clearly).
 */
async function loadKernelFromSrc() {
  return assembleKernel(
    await Promise.all([
      import("../mcp-server/src/transport/file-queue.ts"),
      import("../mcp-server/src/tools/ping.ts"),
      import("../mcp-server/src/tools/get-state.ts"),
      import("../mcp-server/src/tools/call-template.ts"),
      import("../mcp-server/src/tools/list-templates.ts"),
      import("../mcp-server/src/tools/list-recipes.ts"),
      import("../mcp-server/src/templates/index.ts"),
      import("@streetlight/core"),
    ]),
  );
}

async function loadKernelFromDist() {
  return assembleKernel(
    await Promise.all([
      import(kernelSpecifier("src/transport/file-queue.ts", "dist/transport/file-queue.js")),
      import(kernelSpecifier("src/tools/ping.ts", "dist/tools/ping.js")),
      import(kernelSpecifier("src/tools/get-state.ts", "dist/tools/get-state.js")),
      import(kernelSpecifier("src/tools/call-template.ts", "dist/tools/call-template.js")),
      import(kernelSpecifier("src/tools/list-templates.ts", "dist/tools/list-templates.js")),
      import(kernelSpecifier("src/tools/list-recipes.ts", "dist/tools/list-recipes.js")),
      import(kernelSpecifier("src/templates/index.ts", "dist/templates/index.js")),
      import("@streetlight/core"),
    ]),
  );
}

/**
 * Load kernel file-queue + tools from dist (product) or src (vitest / TS-capable runtimes).
 * Never starts MCP stdio (`packages/mcp-server/src/index.ts` is not imported).
 */
export async function loadMcpKernel() {
  if (cached) {
    return cached;
  }
  if (process.env.OPENREAPER_USE_LEGACY_CORE !== "1") {
    cached = await getPracticalKernel({ env: process.env });
    return cached;
  }
  const distPing = path.join(mcpRoot, "dist", "tools", "ping.js");
  try {
    cached = existsSync(distPing) ? await loadKernelFromDist() : await loadKernelFromSrc();
    return cached;
  } catch (error) {
    cached = null;
    throw error;
  }
}

/** Test-only: drop the cached kernel (and any injected client). */
export function resetMcpKernelCache() {
  cached = null;
  clientCache = null;
  resetPracticalKernel();
}

export async function getBridgeClient({ env = process.env } = {}) {
  if (clientCache) {
    return clientCache;
  }
  const kernel = await loadMcpKernel();
  if (process.env.OPENREAPER_USE_LEGACY_CORE !== "1") {
    clientCache = { kernel, registry: {}, client: null, queueDir: kernel.liveBridge?.config?.transport_dir ?? null };
    return clientCache;
  }
  const queueDir = kernel.resolveQueueDir(env);
  const registry = new kernel.CapabilityRegistry();
  kernel.registerEnabledTemplates(
    registry,
    kernel.parseEnabledPacks(env.STREETLIGHT_ENABLED_PACKS),
  );
  let client = null;
  clientCache = {
    kernel,
    registry,
    queueDir,
    async getClient() {
      if (!client) {
        client = new kernel.FileQueueClient({ queueDir });
        await client.init();
      }
      return client;
    },
  };
  return clientCache;
}

export function setBridgeClientForTests(value) {
  clientCache = value;
}
