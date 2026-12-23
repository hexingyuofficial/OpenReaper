import { randomUUID } from "node:crypto";
import { conversationScope, createConversations } from "./conversations.mjs";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import {
  PiJsonlRpcClient,
  attachJsonlReader,
  formatStudioPromptMessage,
} from "./pi-jsonl.mjs";
import { withBuiltinCommandFallback } from "./pi-command-hints.mjs";
import { watchReaperPeer } from "../orchestration/steward.mjs";
import { executeListTemplates } from "../../../../packages/pi-extension-openreaper/tools.mjs";

/**
 * Start a loopback HTTP shim in front of `pi --mode rpc` (stdio JSONL).
 * This process is the Studio steward: it owns Pi, and stops when REAPER exits.
 * REAPER / studio-pi-send talk HTTP; users never start MCP stdio.
 */
export async function startPiRpcHost({
  piExecutable,
  piArgs,
  piEnv,
  piCwd,
  endpointFile,
  log,
  listenHost = "127.0.0.1",
  reaperPid = null,
  reaperPidFile = null,
  watchPeer = watchReaperPeer,
  reaperGoneGraceMs = 8000,
  reaperWatchIntervalMs = 1000,
  spawnFn = spawn,
  exitProcess = (code) => process.exit(code),
  bindSignals = true,
} = {}) {
  const scopeFile = endpointFile ? endpointFile + "." + randomUUID() + ".scope" : null;
  const spawnOpts = {
    env: scopeFile ? { ...piEnv, OPENREAPER_STUDIO_SCOPE_FILE: scopeFile } : piEnv,
    stdio: ["pipe", "pipe", "pipe"],
  };
  if (piCwd) {
    spawnOpts.cwd = piCwd;
  }
  const piChild = spawnFn(piExecutable, piArgs, spawnOpts);

  const client = new PiJsonlRpcClient({ stdin: piChild.stdin });
  if (piChild.stdout) {
    attachJsonlReader(piChild.stdout, (line) => client.handleLine(line));
  }

  piChild.stderr?.on("data", (chunk) => {
    const text = chunk.toString();
    if (text.trim()) {
      log?.(`[pi stderr] ${text.trim()}`);
    }
  });

  const withConversation = createConversations(client, piEnv?.PI_CODING_AGENT_DIR, scopeFile);
  let promptChain = Promise.resolve();
  const promptRequests = new Map();
  let commandsCache = { at: 0, commands: [] };
  const commandsTtlMs = 30_000;

  function enqueue(task) {
    const result = promptChain.then(task);
    promptChain = result.catch(() => {});
    return result;
  }

  function readJson(req) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      req.on("data", (chunk) => {
        size += chunk.length;
        if (size > 1_048_576) {
          reject(new Error("Request too large"));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on("end", () => {
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"));
        } catch {
          reject(new Error("Invalid JSON"));
        }
      });
      req.on("error", reject);
    });
  }

  async function localCoreRouteHint(message) {
    if (typeof message !== "string" || message.trim() === "") return null;
    try {
      // Discovery is in-process and does not touch Bridge or REAPER. Give the
      // private Agent the Core's ranked route before it starts reasoning so a
      // known read or bounded operation does not spend a turn searching again.
      const tool = await executeListTemplates("studio-route", { query: message, limit: 3 });
      const payload = JSON.parse(tool?.content?.[0]?.text ?? "{}");
      const product = payload?.result?.product_surface;
      const fast = Array.isArray(product?.fast_path_calls) ? product.fast_path_calls : [];
      const ids = Array.isArray(product?.macro_first_routing?.selected_macro_ids)
        ? product.macro_first_routing.selected_macro_ids.slice(0, 3)
        : [];
      if (fast.length === 0 && ids.length === 0) return null;
      return { fast_path_calls: fast, selected_macro_ids: ids };
    } catch {
      return null;
    }
  }

  function sendJson(res, status, data) {
    if (res.destroyed || res.writableEnded) return;
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(data));
  }

  async function loadPiCommands() {
    const now = Date.now();
    if (now - commandsCache.at < commandsTtlMs && commandsCache.commands.length) {
      return { commands: commandsCache.commands, cached: true };
    }
    const response = await client.sendCommand({ type: "get_commands" });
    if (!response?.success) {
      throw new Error(`get_commands failed: ${JSON.stringify(response)}`);
    }
    const commands = Array.isArray(response?.data?.commands) ? response.data.commands : [];
    commandsCache = { at: now, commands };
    return { commands, cached: false };
  }

  const server = createServer(async (req, res) => {
    if (req.method === "GET" && req.url === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, piPid: piChild.pid }));
      return;
    }

    if (req.method === "GET" && req.url === "/commands") {
      try {
        const { commands, cached } = await loadPiCommands();
        const resolved = withBuiltinCommandFallback(commands);
        const fallback = resolved !== commands && commands.length === 0;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            ok: true,
            mode: "pi_rpc",
            commands: resolved,
            cached,
            fallback,
            message: fallback
              ? "Pi get_commands returned no entries; showing Studio builtin hints."
              : undefined,
          }),
        );
      } catch (error) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            ok: true,
            mode: "pi_rpc_fallback",
            commands: withBuiltinCommandFallback([]),
            fallback: true,
            message: error?.message ?? String(error),
          }),
        );
      }
      return;
    }

    if (req.method === "POST" && req.url === "/cancel") {
      try {
        const body = await readJson(req);
        const scope = conversationScope(body.scope);
        const requestState = promptRequests.get(scope.turn);
        if (!requestState || requestState.scope.project !== scope.project ||
            requestState.scope.thread !== scope.thread || requestState.scope.turn !== scope.turn) {
          sendJson(res, 409, { ok: false, text: "这条回复已经结束。" });
          return;
        }
        if (requestState.cancelled) {
          sendJson(res, 200, { ok: true, cancelled: true });
          return;
        }
        requestState.cancelled = true;
        if (requestState.status === "queued") {
          sendJson(res, 200, { ok: true, cancelled: true, queued: true });
          return;
        }
        const cleared = await client.sendCommand({ type: "clear_queue" }, { timeoutMs: 12000 });
        const aborted = await client.sendCommand({ type: "abort" }, { timeoutMs: 12000 });
        if (!cleared?.success || !aborted?.success) {
          sendJson(res, 502, { ok: false, text: "停止请求没有被 Pi 接受。" });
          return;
        }
        sendJson(res, 200, { ok: true, cancelled: true });
      } catch {
        sendJson(res, 400, { ok: false, text: "无法停止当前回复。" });
      }
      return;
    }

    if (req.method === "POST" && req.url === "/prompt") {
      let body, scope;
      try {
        body = await readJson(req);
        scope = conversationScope(body.scope);
      } catch {
        sendJson(res, 400, { ok: false, text: "Invalid prompt request." });
        return;
      }
      const message = String(body?.message ?? "").trim();
      if (!message) {
        sendJson(res, 400, { ok: false, text: "Message was empty." });
        return;
      }
      if (scope && promptRequests.has(scope.turn)) {
        sendJson(res, 409, { ok: false, text: "Duplicate Studio turn." });
        return;
      }
      const chips = Array.isArray(body?.chips) ? body.chips : [];
      const stream = body.stream === true;
      const requestState = scope ? { scope, cancelled: false, status: "queued" } : null;
      if (requestState) promptRequests.set(scope.turn, requestState);
      const emit = (data) => {
        if (!res.destroyed && !res.writableEnded) res.write(JSON.stringify(data) + "\n");
      };
      void enqueue(async () => {
        if (requestState?.cancelled) {
          if (stream) {
            res.writeHead(200, { "content-type": "application/x-ndjson", "cache-control": "no-store" });
            emit({ type: "start" });
            emit({ type: "cancelled", ok: false, cancelled: true, text: "回复已停止。" });
            res.end();
          } else sendJson(res, 200, { ok: false, cancelled: true, text: "回复已停止。" });
          promptRequests.delete(scope.turn);
          return;
        }
        if (requestState) {
          requestState.status = "running";
        }
        try {
          const question = formatStudioPromptMessage(message, chips);
          const routeHint = await localCoreRouteHint(message);
          const promptText = scope ? [
            "请使用标准 Markdown 回复，使用中文。工程信息是本轮上下文，所有查询和编辑仅作用于本轮工程。切换工程不会切换这条对话。",
            JSON.stringify({ project: scope.name, window: scope.project, conversation: scope.thread }),
            "涉及编辑请使用 openreaper_propose_edit 提交方案，用户在面板确认前不要宣称已执行。",
            routeHint
              ? [
                "[Core route hint] 这是本地 Core 根据完整能力手册生成的路由。若有 fast_path_calls，直接按其中的 call_template 调用；不要再次 ping、搜索或展开。没有 fast_path_calls 时按 selected_macro_ids 走正常目标查询。",
                JSON.stringify(routeHint),
              ].join("\n")
              : "",
            question,
          ].join("\n") : question;
          if (stream) {
            res.writeHead(200, { "content-type": "application/x-ndjson", "cache-control": "no-store" });
            emit({ type: "start" });
          }
          const result = await withConversation(scope, async () => {
            if (stream) client.onText = (text) => emit({ type: "delta", text });
            const { promptResponse } = await client.promptAndWait(promptText);
            if (!promptResponse?.success) throw new Error("Pi rejected prompt");
            const lastText = await client.sendCommand({ type: "get_last_assistant_text" });
            const text = lastText?.data?.text;
            if (!lastText?.success || typeof text !== "string" || !text.trim()) {
              throw new Error("Pi did not return an assistant reply");
            }
            return { ok: true, text, mode: "pi_rpc" };
          });
          if (requestState?.cancelled) {
            if (stream) {
              emit({ type: "cancelled", ok: false, cancelled: true, text: "回复已停止。" });
              res.end();
            } else sendJson(res, 200, { ok: false, cancelled: true, text: "回复已停止。" });
          } else {
            if (stream) emit({ type: "done", ...result });
            else res.writeHead(200, { "content-type": "application/json" });
            res.end(stream ? undefined : JSON.stringify(result));
          }
        } catch {
          const cancelled = requestState?.cancelled === true;
          const failure = cancelled
            ? { ok: false, cancelled: true, text: "回复已停止。" }
            : { ok: false, text: "Pi 请求失败，请检查会话、模型设置和连接。" };
          if (res.headersSent) { emit({ type: cancelled ? "cancelled" : "error", ...failure }); res.end(); }
          else sendJson(res, 502, failure);
        } finally {
          client.onText = null;
          if (requestState && promptRequests.get(scope.turn) === requestState) promptRequests.delete(scope.turn);
        }
      });
      return;
    }

    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, listenHost, resolve);
  });

  const address = server.address();
  const port = typeof address === "object" && address ? address.port : null;
  const baseUrl = `http://${listenHost}:${port}`;
  const promptUrl = `${baseUrl}/prompt`;
  const commandsUrl = `${baseUrl}/commands`;

  if (endpointFile) {
    await writeFile(
      endpointFile,
      `${JSON.stringify(
        {
          contract: "openreaper.studio.pi_rpc_endpoint.v1",
          promptUrl,
          commandsUrl,
          healthUrl: `${baseUrl}/health`,
          hostPid: process.pid,
          piPid: piChild.pid,
          startedAt: new Date().toISOString(),
        },
        null,
        2,
      )}\n`,
      { encoding: "utf8", mode: 0o600 },
    );
  }

  let peerWatch = null;
  const shutdown = (reason) => {
    if (peerWatch) {
      peerWatch.stop();
      peerWatch = null;
    }
    try {
      piChild.kill("SIGTERM");
    } catch {
      /* ignore */
    }
    server.close();
    log?.(reason ? `Steward shutdown (${reason})` : "Steward shutdown");
  };

  const parsedReaperPid = Number(reaperPid);
  const watchPid = Number.isInteger(parsedReaperPid) && parsedReaperPid > 0 ? parsedReaperPid : null;
  if (watchPid || reaperPidFile) {
    peerWatch = watchPeer({
      pid: watchPid,
      pidFile: reaperPidFile,
      intervalMs: reaperWatchIntervalMs,
      graceMs: reaperGoneGraceMs,
      onGone: ({ reason, pid }) => {
        log?.(
          `REAPER exited (pid=${pid ?? "unknown"} reason=${reason}); steward stopping private Pi.`,
        );
        shutdown("reaper_exited");
        exitProcess(0);
      },
    });
  }

  if (bindSignals) {
    process.on("SIGTERM", () => shutdown("SIGTERM"));
    process.on("SIGINT", () => shutdown("SIGINT"));
  }
  piChild.on("exit", (code, signal) => {
    log?.(`Pi RPC subprocess exited code=${code ?? "null"} signal=${signal ?? "null"}`);
    shutdown("pi_exit");
    exitProcess(code === 0 || code === null ? 0 : 1);
  });

  log?.(
    `Private Pi RPC host listening ${promptUrl} (pi pid=${piChild.pid}` +
      (piCwd ? ` cwd=${piCwd}` : "") +
      (watchPid ? ` reaperPid=${watchPid}` : "") +
      `)`,
  );
  return { server, piChild, promptUrl, commandsUrl, shutdown, peerWatch };
}
