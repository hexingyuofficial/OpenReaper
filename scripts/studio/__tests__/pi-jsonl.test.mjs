import { describe, it, expect } from "vitest";
import { parsePromptRequest } from "../lib/contracts/prompt.mjs";
import { resolve } from "node:path";
import { PassThrough } from "node:stream";
import { STUDIO_HTTP_TIMEOUT_MS, STUDIO_REAPER_TIMEOUT_SECONDS, STUDIO_TURN_TIMEOUT_MS } from "../lib/agent-seam/timeouts.mjs";
import {
  drainJsonlBuffer,
  formatStudioPromptMessage,
  isAgentSettledEvent,
  PiJsonlRpcClient,
} from "../lib/agent-seam/pi-jsonl.mjs";

describe("drainJsonlBuffer", () => {
  it("splits on LF only and strips CR", () => {
    const first = drainJsonlBuffer('{"a":1}\r\n{"b":');
    expect(first.lines).toEqual(['{"a":1}']);
    expect(first.buffer).toBe('{"b":');
    const second = drainJsonlBuffer("2}\n", first.buffer);
    expect(second.lines).toEqual(['{"b":2}']);
    expect(second.buffer).toBe("");
  });
});

describe("Studio file attachment context", () => {
  it("passes a local path as context without claiming that audio was uploaded", () => {
    const path = resolve("混音 #1", 'rough "mix".wav');
    const file = { kind: "file", label: "rough.wav", data: { path, content: "forbidden" } };
    const request = parsePromptRequest({ message: "请听一下", chips: [
      file, file, { kind: "file", label: "bad", data: { path: "relative" } },
      { kind: "track", label: "Lead", data: { targets: [{ guid: "abc" }] } },
    ] });
    const prompt = formatStudioPromptMessage(request.message, request.chips);
    const context = JSON.parse(prompt.split("\n").find(line => line.startsWith("[{")));
    expect(context).toHaveLength(2);
    expect(context[0]).toEqual({ kind: "file", label: file.label, path });
    expect(context[1].selected_target_binding.refs).toEqual(["track:guid:abc"]);
    expect(prompt).not.toContain("forbidden");
    expect(prompt).toContain("不代表文件内容已上传或模型已听到");
    expect(prompt).toContain("请听一下");
  });
});

describe("isAgentSettledEvent", () => {
  it("treats agent_end with willRetry !== true as settle (Pi 0.79)", () => {
    expect(isAgentSettledEvent({ type: "agent_end" })).toBe(true);
    expect(isAgentSettledEvent({ type: "agent_end", willRetry: false })).toBe(true);
    expect(isAgentSettledEvent({ type: "agent_end", willRetry: true })).toBe(false);
    expect(isAgentSettledEvent({ type: "agent_settled" })).toBe(true);
    expect(isAgentSettledEvent({ type: "agent_start" })).toBe(false);
  });
});

it("keeps the Pi, HTTP and REAPER turn limits aligned for long tool chains", () => {
  expect(STUDIO_TURN_TIMEOUT_MS).toBe(7_200_000);
  expect(STUDIO_HTTP_TIMEOUT_MS).toBeGreaterThan(STUDIO_TURN_TIMEOUT_MS);
  expect(STUDIO_REAPER_TIMEOUT_SECONDS).toBeGreaterThan(7_200);
});

describe("PiJsonlRpcClient settle + extension UI", () => {
  it("agent_end resolves waitForAgentSettled", async () => {
    const stdin = new PassThrough();
    const client = new PiJsonlRpcClient({ stdin });
    const waiting = client.waitForAgentSettled(1000);
    client.handleLine(JSON.stringify({ type: "agent_end", willRetry: false }));
    await expect(waiting).resolves.toBeUndefined();
  });

  it("does not settle on agent_end while willRetry is true", async () => {
    const stdin = new PassThrough();
    const client = new PiJsonlRpcClient({ stdin });
    let settled = false;
    const waiting = client.waitForAgentSettled(80).then(
      () => {
        settled = true;
      },
      () => {
        /* timeout expected */
      },
    );
    client.handleLine(JSON.stringify({ type: "agent_end", willRetry: true }));
    await waiting;
    expect(settled).toBe(false);
  });

  it("promptAndWait arms settle before prompt so a fast agent_end is not missed", async () => {
    const stdin = new PassThrough();
    const written = [];
    let client;
    stdin.write = (chunk) => {
      written.push(String(chunk));
      const command = JSON.parse(String(chunk).trim());
      queueMicrotask(() => {
        client.handleLine(
          JSON.stringify({ type: "response", id: command.id, success: true, command: "prompt" }),
        );
        client.handleLine(JSON.stringify({ type: "agent_end", willRetry: false }));
      });
      return true;
    };
    client = new PiJsonlRpcClient({ stdin });
    const result = await client.promptAndWait("hello", { timeoutMs: 1000, settleTimeoutMs: 1000 });
    expect(result.promptResponse.success).toBe(true);
    expect(written[0]).toContain('"type":"prompt"');
  });

  it("auto-cancels extension_ui_request dialog methods so RPC cannot block on UI", () => {
    const stdin = new PassThrough();
    const written = [];
    stdin.write = (chunk) => {
      written.push(String(chunk));
      return true;
    };
    const client = new PiJsonlRpcClient({ stdin });
    client.handleLine(
      JSON.stringify({
        type: "extension_ui_request",
        id: "uuid-confirm",
        method: "confirm",
        title: "Allow?",
      }),
    );
    expect(written).toHaveLength(1);
    expect(JSON.parse(written[0])).toEqual({
      type: "extension_ui_response",
      id: "uuid-confirm",
      cancelled: true,
    });
  });

  it("hands extension confirmations to the Studio approval UI without auto-cancelling", () => {
    const stdin = new PassThrough();
    const written = [];
    stdin.write = (chunk) => { written.push(String(chunk)); return true; };
    const requests = [];
    const client = new PiJsonlRpcClient({ stdin, onExtensionUiRequest: (request) => { requests.push(request); return true; } });
    client.handleLine(JSON.stringify({ type:"extension_ui_request", id:"confirm-1", method:"confirm", title:"Allow?" }));
    expect(requests).toHaveLength(1);
    expect(written).toHaveLength(0);
    client.writeCommand({ type:"extension_ui_response", id:"confirm-1", confirmed:true });
    expect(JSON.parse(written[0])).toMatchObject({ type:"extension_ui_response", id:"confirm-1", confirmed:true });
  });
});

it("reports recent RPC event types on timeout without copying prompt content", async () => {
  const client = new PiJsonlRpcClient({ stdin: new PassThrough() });
  client.handleLine(JSON.stringify({ type: "message_start", text: "private prompt" }));
  client.handleLine(JSON.stringify({ type: "agent_end", willRetry: true }));
  await expect(client.waitForAgentSettled(10)).rejects.toThrow(
    /^Timed out waiting for Pi agent_settled\/agent_end; recentEvents=\[message_start,agent_end\]$/,
  );
});

it("waits for overflow compaction to resume instead of reporting the first error", async () => {
  const client = new PiJsonlRpcClient({ stdin: new PassThrough() });
  const emit = event => client.handleLine(JSON.stringify(event));
  client.sendCommand = async () => ({success:true});
  const result = client.promptAndWait("resume", {settleTimeoutMs:1500});
  emit({type:"message_end",message:{role:"assistant",stopReason:"error"}});
  emit({type:"agent_end",willRetry:false});
  emit({type:"compaction_start"});
  emit({type:"compaction_end",willRetry:true});
  await new Promise(resolve=>setTimeout(resolve,75));
  emit({type:"agent_start"});
  emit({type:"message_end",message:{role:"assistant",stopReason:"stop",content:[{type:"text",text:"continued"}]}});
  emit({type:"agent_end",willRetry:false});
  await expect(result).resolves.toMatchObject({text:"continued"});
});

it("releases the legacy turn when retry backoff is cancelled", async () => {
  const client = new PiJsonlRpcClient({ stdin: new PassThrough() });
  client.sendCommand = async () => ({success:true});
  const result = client.promptAndWait("cancel", {settleTimeoutMs:1000});
  for (const event of [
    {type:"message_end",message:{role:"assistant",stopReason:"error"}},
    {type:"agent_end",willRetry:true}, {type:"auto_retry_start"},
    {type:"auto_retry_end",success:false,finalError:"Retry cancelled"},
  ]) client.handleLine(JSON.stringify(event));
  await expect(result).rejects.toThrow(/did not complete/);
});

it("reports final model errors and accepts a successful retry", async () => {
  const client = new PiJsonlRpcClient({ stdin: new PassThrough() });
  for (const retry of [false, true]) {
    client.sendCommand = async () => {
      for (const stopReason of retry ? ["error", "stop"] : ["error"]) {
        client.handleLine(JSON.stringify({
          type: "message_end", message: { role: "assistant", stopReason },
        }));
      }
      client.handleLine(JSON.stringify({ type: "agent_end", willRetry: false }));
      return { success: true };
    };
    const result = client.promptAndWait("hello");
    if (retry) await expect(result).resolves.toMatchObject({ promptResponse: { success: true } });
    else await expect(result).rejects.toThrow(/did not complete/);
  }
});
