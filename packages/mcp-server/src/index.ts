#!/usr/bin/env node

/**
 * Production MCP entry point.
 *
 * Studio and external MCP callers must use the same practical OpenReaper core.
 * The core is vendored by `npm run core:sync`; keeping this entry point as a
 * small process handoff means the complete stdio surface (including recipes,
 * project index and risk policy) stays owned by that core instead of being
 * duplicated in the Studio shell.
 */
import { spawn } from "node:child_process";
import { access } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../../..");
const coreRoot = path.resolve(process.env.OPENREAPER_CORE_ROOT ?? path.join(repoRoot, "vendor", "openreaper-core"));
const entry = path.join(coreRoot, "packages", "mcp-server", "src", "openreaper-mcp-stdio.mjs");

try {
  await access(entry);
} catch {
  process.stderr.write(`[openreaper-mcp] practical core is missing: ${entry}\n`);
  process.stderr.write("[openreaper-mcp] run `npm run core:sync` after preparing the core checkout.\n");
  process.exit(1);
}

const child = spawn(process.execPath, [entry], {
  cwd: repoRoot,
  env: process.env,
  stdio: "inherit",
});

const forwardSignal = (signal: NodeJS.Signals) => child.kill(signal);
process.once("SIGINT", () => forwardSignal("SIGINT"));
process.once("SIGTERM", () => forwardSignal("SIGTERM"));
child.once("error", (error) => {
  process.stderr.write(`[openreaper-mcp] failed to start practical core: ${error.message}\n`);
  process.exitCode = 1;
});
child.once("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exitCode = code ?? 1;
});
