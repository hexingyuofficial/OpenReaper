import { describe, expect, it } from "vitest";
import { shouldCloseComputerUseAtAgentEnd } from "../../../packages/pi-extension-openreaper/computer-use.mjs";

describe("Computer Use process lifetime", () => {
  it("closes the MCP child after one-shot Pi print runs", () => {
    expect(shouldCloseComputerUseAtAgentEnd(["node", "pi", "-p", "hello"])).toBe(true);
    expect(shouldCloseComputerUseAtAgentEnd(["node", "pi", "--print", "hello"])).toBe(true);
  });

  it("keeps the MCP child alive for persistent Studio RPC", () => {
    expect(shouldCloseComputerUseAtAgentEnd(["node", "pi", "--mode", "rpc"])).toBe(false);
  });
});
