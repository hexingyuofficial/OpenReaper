import { describe, expect, it } from "vitest";
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../..");

async function readRepoFile(relPath) {
  return fs.readFile(path.join(repoRoot, relPath), "utf8");
}

describe("MCP server public tool wiring", () => {
  it("hands the public MCP entry point to the practical core", async () => {
    const index = await readRepoFile("packages/mcp-server/src/index.ts");
    expect(index).toMatch(/openreaper-mcp-stdio\.mjs/);
    expect(index).toMatch(/spawn\(process\.execPath/);
    expect(index).toMatch(/OPENREAPER_CORE_ROOT/);
  });

  it("does not duplicate a second legacy tool registry", async () => {
    const index = await readRepoFile("packages/mcp-server/src/index.ts");
    expect(index).not.toMatch(/registerEnabledTemplates/);
    expect(index).not.toMatch(/streetlight-mcp/);
  });

  it("keeps the practical core as the single call_template owner", async () => {
    const index = await readRepoFile("packages/mcp-server/src/index.ts");
    expect(index).toMatch(/stdio surface/);
    expect(index).toMatch(/complete stdio surface/);
    expect(index).toMatch(/openreaper-mcp-stdio/);
  });
});
