import { describe, it, expect } from "vitest";
import { normalizeContextChips, CONTEXT_CHIP_KINDS } from "../lib/contracts/context-chip.mjs";
import {
  buildPromptRequest,
  parsePromptRequest,
  PROMPT_REQUEST_CONTRACT,
} from "../lib/contracts/prompt.mjs";

describe("context-chip contract", () => {
  it("accepts known kinds and rejects unknown", () => {
    expect(CONTEXT_CHIP_KINDS).toContain("track");
    const chips = normalizeContextChips([
      { kind: "track", label: "Track 1", data: { number: 1 } },
      { kind: "invalid", label: "nope" },
    ]);
    expect(chips).toHaveLength(1);
    expect(chips[0].kind).toBe("track");
  });
});

describe("prompt contract", () => {
  it("round-trips a minimal request", () => {
    const req = buildPromptRequest("hello", [{ kind: "time", label: "Time 0–1s" }]);
    expect(req.contract).toBe(PROMPT_REQUEST_CONTRACT);
    const parsed = parsePromptRequest(req);
    expect(parsed?.message).toBe("hello");
    expect(parsed?.chips).toHaveLength(1);
  });
});

describe("live input", () => {
  async function session(submit) {
    const { createLiveInput } = await import("../lib/agent-seam/live-input.mjs");
    const context = { projectId: "lab", chips: [
      { kind: "track", label: "Voice", data: { targets: [{ guid: "A" }] } },
    ] };
    const accept = createLiveInput({ readContext: () => context, submit });
    return { accept, context };
  }

  it("uses the local selection at speech start exactly once, ignoring provider targets", async () => {
    const sent = [];
    const { accept, context } = await session((request) => sent.push(request));
    await accept({ type: "start", turn: 1 });
    context.chips[0].data.targets[0].guid = "B";
    await accept({ type: "partial", turn: 1, text: "这条" });
    await accept({ type: "tool_call", turn: 1, name: "track_rename" });
    expect(sent).toHaveLength(0);
    const final = { type: "final", turn: 1, text: "这条叫什么？", chips: [] };
    await accept(final);
    await accept(final);
    expect(sent).toHaveLength(1);
    expect(sent[0].contract).toBe(PROMPT_REQUEST_CONTRACT);
    expect(sent[0].chips[0].data.targets[0].guid).toBe("A");
  });

  it("drops interrupted speech, stale projects and late transcripts after close", async () => {
    const sent = [];
    const { accept, context } = await session((request) => sent.push(request));
    await accept({ type: "start", turn: 1 });
    await accept({ type: "cancel", turn: 1 });
    await accept({ type: "final", turn: 1, text: "old" });
    await accept({ type: "start", turn: 2 });
    context.projectId = "other";
    expect((await accept({ type: "final", turn: 2, text: "old" })).status).toBe("project_changed");
    await accept({ type: "start", turn: 3 });
    await accept({ type: "close" });
    await accept({ type: "final", turn: 3, text: "late" });
    expect(sent).toHaveLength(0);
  });

  it("never queues a second turn or shows late responses after disconnect", async () => {
    let finish;
    const { accept } = await session(() => new Promise((resolve) => { finish = resolve; }));
    await accept({ type: "start", turn: 1 });
    const first = accept({ type: "final", turn: 1, text: "hello" });
    expect((await accept({ type: "start", turn: 2 })).status).toBe("busy");
    await accept({ type: "close" });
    finish("old result");
    expect(await first).toEqual({ status: "stale" });
  });
});
