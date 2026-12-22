import { StringDecoder } from "node:string_decoder";

/**
 * Split Pi RPC stdout into JSONL records (LF only; strip optional CR).
 * @param {string} chunk
 * @param {string} buffer
 * @returns {{ lines: string[], buffer: string }}
 */
export function drainJsonlBuffer(chunk, buffer = "") {
  let combined = buffer + chunk;
  const lines = [];
  while (true) {
    const newlineIndex = combined.indexOf("\n");
    if (newlineIndex === -1) {
      break;
    }
    let line = combined.slice(0, newlineIndex);
    combined = combined.slice(newlineIndex + 1);
    if (line.endsWith("\r")) {
      line = line.slice(0, -1);
    }
    if (line.length > 0) {
      lines.push(line);
    }
  }
  return { lines, buffer: combined };
}

export function attachJsonlReader(stream, onLine) {
  const decoder = new StringDecoder("utf8");
  let buffer = "";

  stream.on("data", (chunk) => {
    const text = typeof chunk === "string" ? chunk : decoder.write(chunk);
    const drained = drainJsonlBuffer(text, buffer);
    buffer = drained.buffer;
    for (const line of drained.lines) {
      onLine(line);
    }
  });

  stream.on("end", () => {
    const tail = decoder.end();
    if (tail) {
      const drained = drainJsonlBuffer(tail, buffer);
      buffer = drained.buffer;
      for (const line of drained.lines) {
        onLine(line);
      }
    }
    if (buffer.length > 0) {
      const line = buffer.endsWith("\r") ? buffer.slice(0, -1) : buffer;
      if (line.length > 0) {
        onLine(line);
      }
      buffer = "";
    }
  });
}

let requestCounter = 0;

export function nextRpcRequestId(prefix = "or-studio") {
  requestCounter += 1;
  return `${prefix}-${Date.now()}-${requestCounter}`;
}

/**
 * Minimal Pi RPC client over piped stdin/stdout (one in-flight command).
 *
 * Studio host MUST answer extension_ui_request dialogs or Pi blocks forever
 * (ctx.hasUI=true in RPC). We auto-cancel dialogs so chat Send cannot hang.
 */
export class PiJsonlRpcClient {
  constructor({ stdin, pendingSettled, log, autoCancelExtensionUi = true }) {
    this.stdin = stdin;
    this.pendingSettled = pendingSettled ?? (() => {});
    this.log = log ?? (() => {});
    this.autoCancelExtensionUi = autoCancelExtensionUi;
    this.waiters = new Map();
    this.settledResolvers = [];
    /** @type {number} */
    this.settledGeneration = 0;
    this.lastEventTypes = [];
  }

  handleLine(line) {
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      return;
    }

    const type = parsed?.type;
    if (type) {
      this.lastEventTypes.push(type);
      if (this.lastEventTypes.length > 40) {
        this.lastEventTypes.shift();
      }
    }

    if (type === "response" && parsed.id && this.waiters.has(parsed.id)) {
      const resolve = this.waiters.get(parsed.id);
      this.waiters.delete(parsed.id);
      resolve(parsed);
      return;
    }

    // @earendil-works/pi 0.79.x emits agent_end; upstream docs also mention agent_settled.
    // Treat either as "turn finished" so Studio /prompt does not hang forever.
    if (type === "agent_settled" || (type === "agent_end" && parsed?.willRetry !== true)) {
      this.settledGeneration += 1;
      for (const resolve of this.settledResolvers.splice(0)) {
        resolve();
      }
      this.pendingSettled();
      return;
    }

    // Headless Studio: never leave Pi blocked on extension UI dialogs.
    if (type === "extension_ui_request" && parsed?.id) {
      const method = String(parsed.method ?? "");
      const dialogMethods = new Set(["select", "confirm", "input", "editor"]);
      if (!dialogMethods.has(method)) {
        // fire-and-forget (notify/setStatus/…) — no response required
        return;
      }
      if (!this.autoCancelExtensionUi) {
        this.log?.(
          `WARN extension_ui_request id=${parsed.id} method=${method} ignored (autoCancel disabled)`,
        );
        return;
      }
      const response = { type: "extension_ui_response", id: parsed.id, cancelled: true };
      this.log?.(
        `Auto-cancelled extension_ui_request method=${method} title=${JSON.stringify(parsed.title ?? "")}`,
      );
      try {
        this.writeCommand(response);
      } catch (error) {
        this.log?.(`Failed to answer extension_ui_request: ${error?.message ?? error}`);
      }
    }
  }

  writeCommand(command) {
    const payload = `${JSON.stringify(command)}\n`;
    this.stdin.write(payload);
  }

  sendCommand(command, { timeoutMs = 120_000 } = {}) {
    const id = command.id ?? nextRpcRequestId();
    const withId = { ...command, id };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters.delete(id);
        const recent = this.lastEventTypes.slice(-12).join(",");
        reject(
          new Error(
            `Pi RPC command timed out (${command.type}); recentEvents=[${recent}]`,
          ),
        );
      }, timeoutMs);
      this.waiters.set(id, (response) => {
        clearTimeout(timer);
        resolve(response);
      });
      try {
        this.writeCommand(withId);
      } catch (error) {
        clearTimeout(timer);
        this.waiters.delete(id);
        reject(error);
      }
    });
  }

  /**
   * Wait until agent_settled. If a settle already happened at/after `sinceGeneration`,
   * resolve immediately (avoids race when settle arrives before waiter is registered).
   */
  waitForAgentSettled(timeoutMs = 120_000, { sinceGeneration = null } = {}) {
    const baseline =
      sinceGeneration == null ? this.settledGeneration : Number(sinceGeneration);
    if (this.settledGeneration > baseline) {
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const index = this.settledResolvers.indexOf(onSettle);
        if (index >= 0) {
          this.settledResolvers.splice(index, 1);
        }
        const recent = this.lastEventTypes.slice(-12).join(",");
        reject(
          new Error(
            `Timed out waiting for Pi agent_settled; recentEvents=[${recent}]`,
          ),
        );
      }, timeoutMs);
      const onSettle = () => {
        clearTimeout(timer);
        resolve();
      };
      this.settledResolvers.push(onSettle);
    });
  }

  /**
   * Accept a prompt then wait for agent_settled (settled waiter armed first).
   */
  async promptAndWait(message, { promptTimeoutMs = 30_000, settleTimeoutMs = 90_000 } = {}) {
    const sinceGeneration = this.settledGeneration;
    const settledPromise = this.waitForAgentSettled(settleTimeoutMs, { sinceGeneration });
    const promptResponse = await this.sendCommand(
      { type: "prompt", message },
      { timeoutMs: promptTimeoutMs },
    );
    if (!promptResponse?.success) {
      // still drain settle if any
      settledPromise.catch(() => {});
      return { promptResponse, settled: false };
    }
    await settledPromise;
    return { promptResponse, settled: true };
  }
}

export function formatStudioPromptMessage(message, chips = []) {
  if (!chips.length) {
    return message;
  }
  const lines = chips.map((chip) => `- [${chip.kind ?? "context"}] ${chip.label ?? ""}`);
  return `[OpenReaper Studio context]\n${lines.join("\n")}\n\n${message}`;
}
