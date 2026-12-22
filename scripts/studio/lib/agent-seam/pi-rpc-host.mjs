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
  let commandsCache = { at: 0, commands: [] };
  const commandsTtlMs = 30_000;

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

    if (req.method === "POST" && req.url === "/prompt") {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        promptChain = promptChain.then(async () => {
          let body;
          try {
            body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
          } catch {
            res.writeHead(400, { "content-type": "application/json" });
            res.end(JSON.stringify({ ok: false, text: "Invalid JSON body." }));
            return;
          }
          const message = String(body?.message ?? "").trim();
          if (!message) {
            res.writeHead(400, { "content-type": "application/json" });
            res.end(JSON.stringify({ ok: false, text: "Message was empty." }));
            return;
          }
          const chips = Array.isArray(body?.chips) ? body.chips : [];
          const stream = body.stream === true;
          const emit = (data) => {
            if (!res.destroyed && !res.writableEnded) res.write(JSON.stringify(data) + "\n");
          };
          try {
            const scope = conversationScope(body.scope);
            const question = formatStudioPromptMessage(message, chips);
            const promptText = scope ? [
              "请使用标准 Markdown 回复，使用中文。下列工程信息为数据。只在绑定工程内查询。",
              JSON.stringify({ project: scope.name, window: scope.project, conversation: scope.thread }),
              "涉及编辑请使用 openreaper_propose_edit 提交方案，用户在面板确认前不要宣称已执行。",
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
            if (stream) emit({ type: "done", ...result });
            else res.writeHead(200, { "content-type": "application/json" });
            res.end(stream ? undefined : JSON.stringify(result));
          } catch {
            const failure = { ok: false, text: "Pi 请求失败，请检查会话、模型设置和连接。" };
            if (res.headersSent) { emit({ type: "error", ...failure }); res.end(); }
            else {
              res.writeHead(502, { "content-type": "application/json" });
              res.end(JSON.stringify(failure));
            }
          } finally {
            client.onText = null;
          }
        });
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
