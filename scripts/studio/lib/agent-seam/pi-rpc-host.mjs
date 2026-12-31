import { randomUUID } from "node:crypto";
import { conversationScope, createConversations } from "./conversations.mjs";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { readFile, lstat, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  PiJsonlRpcClient,
  attachJsonlReader,
  formatStudioPromptMessage,
} from "./pi-jsonl.mjs";
import { withBuiltinCommandFallback } from "./pi-command-hints.mjs";
import { watchReaperPeer } from "../orchestration/steward.mjs";
import { executeListTemplates } from "../../../../packages/pi-extension-openreaper/tools.mjs";
import { normalizeContextChips } from "../contracts/context-chip.mjs";
import { STUDIO_TURN_TIMEOUT_MS } from "./timeouts.mjs";

const redactFailureText = value => String(value)
    .replace(/\b(?:sk|AIza)[-_][A-Za-z0-9_-]{16,}\b/giu, "[密钥已隐藏]")
    .replace(/\bBearer\s+[^\s,;]+/giu, "Bearer [密钥已隐藏]")
    .replace(/\/Users\/[^/\s]+/gu, "~")
    .replace(/[\r\n\t]+/gu, " ");

export function describePromptFailure(error) {
  if (error?.cause?.code?.startsWith?.("MODEL_") && error.cause.text) {
    const { code, text } = error.cause;
    return { code, detail: text, diagnostic: text, text };
  }
  const detail = redactFailureText(error?.message ?? error ?? "unknown failure").slice(0, 360);
  const diagnostic = redactFailureText(error?.stack ?? detail).slice(0, 1200);
  const code = /Responses stream ended before a terminal response event/iu.test(detail)
    ? "MODEL_STREAM_INTERRUPTED"
    : /timed? out|timeout/iu.test(detail)
      ? "REQUEST_TIMEOUT"
      : /scope|project binding|ENOENT/iu.test(detail)
        ? "PROJECT_CONTEXT_UNAVAILABLE"
        : "AGENT_REQUEST_FAILED";
  const text = code === "MODEL_STREAM_INTERRUPTED"
    ? "模型连接在回复完成前中断。没有自动重发；请确认工程状态后再试。"
    : code === "REQUEST_TIMEOUT"
      ? `Agent 在 ${Math.round(STUDIO_TURN_TIMEOUT_MS / 60_000)} 分钟内没有完成。没有自动重发；请先核对工程状态。`
      : code === "PROJECT_CONTEXT_UNAVAILABLE"
        ? "本轮的工程上下文已失效，当前操作没有确认完成。请重新发送前先核对工程状态。"
        : "Agent 请求没有完成；没有自动重发。请检查下面的错误详情并核对工程状态。";
  return { code, detail, diagnostic, text: `${text}\n${detail}` };
}

// Keep only a short target, never shell arguments, file contents or reasoning.
function toolTarget(name, args = {}) {
  if (name === "bash") {
    const program = args?.command?.trim?.().split(/[\s;|&]/)[0];
    const bin = path.basename(program || "");
    return /^[a-z][a-z0-9_.+-]{0,40}$/i.test(bin) ? bin : undefined;
  }
  const file = args?.path ?? args?.file_path ?? args?.attachment_path;
  if (typeof file === "string") return path.basename(file.split(/[?#]/)[0]).slice(0, 100);
  if (name === "openreaper_midi") return (args.name||"片段")+" · 第 "+(args.start_beat+1)+" 拍";
  if (name === "template.media.import_file_to_track") {
    const ref=args.refs?.source_file_ref;
    return path.basename(String(ref?.ref??ref??"")).slice(0,100);
  }
  if (name === "template.media.import_files_batch") return (args.input?.batch?.length??args.params?.batch?.length??"多个")+" 个片段";
  if (name === "macro.automation.apply") return (args.input?.dry_run??args.params?.dry_run)===false?"写入":"预演";
  if (name === "openreaper_image") return args?.action==="generate" ? "生成贴图" : "处理贴图";
  if (name === "openreaper_forge") return (args.action==="validate"?"检查配方 · ":args.action==="create"?"生成 · ":"")+(args?.name || ({list:"读取插件",open:"打开面板",artwork:"更换贴图",guide:"查看连接示例",recall:"读取配方",library:"查看资源库"})[args?.action] || "");
  if (name === "openreaper_theme") return args?.file ? path.basename(String(args.file)) : "读取主题";
  if (name === "openreaper_run_action") return String(args?.command ?? "").slice(0,80);
  if (["openreaper_search_actions","openreaper_list_templates"].includes(name) && typeof args?.query === "string")
    return args.query.replace(/[\r\n]/g, " ").slice(0, 64);
}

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
    windowsHide: true,
    env: scopeFile ? { ...piEnv, OPENREAPER_STUDIO_SCOPE_FILE: scopeFile } : piEnv,
    stdio: ["pipe", "pipe", "pipe"],
  };
  if (piCwd) {
    spawnOpts.cwd = piCwd;
  }
  const piChild = spawnFn(piExecutable, piArgs, spawnOpts);
  const pendingApprovals = new Map();
  let activeScope;
  let verifyIdle = false;
  function dismissApprovals(turn) {
    for (const [id, approval] of pendingApprovals) {
      if (approval.turn !== turn) continue;
      pendingApprovals.delete(id);
      client.writeCommand({ type: "extension_ui_response", id, confirmed: false });
    }
  }
  const client = new PiJsonlRpcClient({
    stdin: piChild.stdin,
    onExtensionUiRequest(request) {
      if (request.method !== "confirm") return false;
      const approval = {
        id: request.id,
        title: String(request.title ?? "允许工具调用？").slice(0, 120),
        message: String(request.message ?? "").slice(0, 900),
        thread: activeScope?.thread,
        turn: activeScope?.turn,
      };
      pendingApprovals.set(approval.id, approval);
      log?.(`[permission] approval requested: ${approval.title}`);
      return true;
    },
  });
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

  async function visionEnabled() {
    const dir = piEnv?.PI_CODING_AGENT_DIR;
    if (!dir) return false;
    try {
      const prefs = JSON.parse(await readFile(path.join(dir, "settings.json"), "utf8"));
      const models = JSON.parse(await readFile(path.join(dir, "models.json"), "utf8"));
      const provider = models.providers?.[prefs.defaultProvider];
      return provider?.models?.find(m => m.id === prefs.defaultModel)?.input?.includes("image") === true;
    } catch { return false; }
  }

  async function promptImages(chips) {
    const images = [];
    let budget = 12_000_000;
    for (const chip of chips) {
      if (chip.kind !== "file" || images.length >= 8) continue;
      const file = chip.data.path;
      if (!/\.(png|jpe?g|webp)$/i.test(file)) continue;
      try {
        const info = await lstat(file);
        if (!info.isFile() || info.size > Math.min(budget, 6_000_000)) continue;
        const bytes = await readFile(file);
        const magic = bytes.subarray(0, 8).toString("hex");
        const mimeType = magic === "89504e470d0a1a0a" ? "image/png" :
          magic.startsWith("ffd8ff") ? "image/jpeg" :
          magic.startsWith("52494646") && bytes.toString("ascii",8,12) === "WEBP" ? "image/webp" : null;
        if (!mimeType || bytes.length !== info.size) continue;
        images.push({ type: "image", data: bytes.toString("base64"), mimeType });
        chip.data.imageIndex = images.length;
        budget -= bytes.length;
      } catch { /* Deliver the path only if the image is unavailable. */ }
    }
    return images;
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
    if (req.method === "GET" && req.url === "/check") {
      try {
        const reply = await client.sendCommand({ type: "get_state" }, { timeoutMs: 8000 });
        sendJson(res, 200, { ok: !!reply?.success, busy: promptRequests.size > 0 || !!reply?.data?.isStreaming || !!reply?.data?.isCompacting });
      } catch {
        sendJson(res, 503, { ok: false });
      }
      return;
    }
    if (req.method === "GET" && req.url === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, piPid: piChild.pid }));
      return;
    }

    if (req.method === "GET" && req.url === "/permissions/pending") {
      const pending = [...pendingApprovals.values()].slice(0, 20);
      sendJson(res, 200, { ok: true, pending: pending[0] ?? null, queue: pending });
      return;
    }

    if (req.method === "POST" && req.url === "/permissions/respond") {
      try {
        const body = await readJson(req);
        if (!pendingApprovals.has(body.id) || typeof body.confirmed !== "boolean") {
          sendJson(res, 409, { ok: false, text: "这条权限请求已经结束。" });
          return;
        }
        client.writeCommand({ type: "extension_ui_response", id: body.id, confirmed: body.confirmed });
        pendingApprovals.delete(body.id);
        sendJson(res, 200, { ok: true, responded: true });
      } catch {
        sendJson(res, 400, { ok: false, text: "无法提交权限选择。" });
      }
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

    // Steering must bypass the serialized prompt queue while its owner is streaming.
    if (req.method === "POST" && req.url === "/steer") {
      let sent = false;
      try {
        const { scope: raw, item } = await readJson(req);
        const scope = conversationScope(raw);
        const source = conversationScope(item?.scope);
        const current = promptRequests.get(scope?.turn);
        const message = typeof item?.message === "string" && item.message.trim();
        if (!message || !source || !current || source.turn === scope.turn ||
            source.project !== scope.project || source.thread !== scope.thread ||
            current.scope.project !== scope.project || current.scope.thread !== scope.thread) {
          return sendJson(res, 409, { ok:false, text:"会话或任务已变化，未插队。" });
        }
        const active = () => activeScope === current.scope && !current.cancelled && current.status === "prompting";
        const unavailable = () => sendJson(res, 409, { ok:false, text:"当前任务暂时无法接收，消息仍在队列中。" });
        if (!active()) return unavailable();
        current.steered ??= new Set();
        const accepted = () => sendJson(res, 200, { ok:true, steered:true });
        if (current.steered.has(source.turn)) return accepted();
        const chips = normalizeContextChips(item.chips);
        const images = current.scope.vision ? await promptImages(chips) : [];
        const question = formatStudioPromptMessage(message, chips, item.context);
        const state = await client.sendCommand({type:"get_state"}, {timeoutMs:3500});
        if (!active() || !state.success || !state.data?.isStreaming || state.data.isCompacting) return unavailable();
        if (current.steered.has(source.turn)) return accepted();
        if (current.steering) return unavailable();
        current.steering = true;
        try {
          sent = true;
          const reply = await client.sendCommand({type:"steer", message:question, images}, {timeoutMs:5000});
          if (!reply?.success) return unavailable();
          current.steered.add(source.turn);
          return accepted();
        } finally {
          current.steering = false;
        }
      } catch {
        return sendJson(res, 502, {ok:false, uncertain:sent, text:sent ? "未收到插队确认，请核对后再发送。" : "插队失败，消息仍在队列中。"});
      }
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
        // Studio queues turns itself. Pi 0.79 ignores clear_queue entirely.
        const queued = requestState.status === "queued";
        requestState.cancelled = true;
        if (requestState.status === "prompting") {
          dismissApprovals(scope.turn);
          try {
            const aborted = await client.sendCommand({ type: "abort" }, { timeoutMs: 12000 });
            if (!aborted?.success) throw new Error("abort rejected");
          } catch {
            requestState.cancelled = false;
            sendJson(res, 502, { ok: false, text: "Pi 未确认停止，请重试并核对工程状态。" });
            return;
          }
        }
        sendJson(res, 200, { ok: true, cancelled: true, queued });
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
      const chips = normalizeContextChips(body.chips);
      const startedAt = performance.now();
      const ambient = body?.context && typeof body.context === "object" && !Array.isArray(body.context) ? body.context : null;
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
          activeScope = scope;
        }
        try {

          // A timed-out RPC may still own the session. Never switch its project
          // binding or replay the interrupted prompt while Pi is streaming.
          if (verifyIdle) {
            const status = await client.sendCommand({type:"get_state"}, {timeoutMs:8000});
            if (!status?.success || status.data?.isStreaming !== false || status.data?.isCompacting)
              throw Error("上一轮仍在运行或状态未知，未发送新请求。请等待完成后再继续。");
            verifyIdle = false;
          }
          const routeStarted = performance.now();
          // Pi expands /skill:name only at byte zero, before the project context.
          const skill = scope && message.match(/^\s*(\/skill:[a-z0-9-]+)(?:\s+|$)/);
          const requestText = skill ? message.slice(skill[0].length) : message;
          const routeHint = skill ? null : await localCoreRouteHint(message);
          const routeMs = Math.round(performance.now() - routeStarted);
          const attachmentStarted = performance.now();
          const vision = Boolean(scope && await visionEnabled());
          const images = vision ? await promptImages(chips) : [];
          if (scope) {
            scope.vision = vision;
            scope.undo = Boolean(ambient?.undo_label &&
              /^(?:(?:请|帮我|麻烦|把|一下)\s*)*(?:撤销|撤消|撤回|undo)\s*(?:一下|上一步|上一次|刚才的)?(?:操作|修改)?[吧哈。！？!.\s]*$/iu.test(message.trim()));
            scope.attachments = chips.filter(c => c.kind === "file").map(c => c.data.path);
          }
          const attachmentMs = Math.round(performance.now() - attachmentStarted);
          const question = formatStudioPromptMessage(requestText, chips, ambient);
          const promptText = scope ? (skill ? skill[1] + " " : "") + [
            "请使用标准 Markdown 回复，使用中文。当前 REAPER 前台工程只作为本轮上下文；对话不绑定工程，切换工程不会切换对话。所有查询和编辑仅作用于本轮工程。",
            JSON.stringify({ active_project: scope.name }),
            "可用 openreaper_call_template 直接执行明确要求的局部操作。删除、覆盖或目标不明确先确认。仅预览用提案。",
            "按四分音符拍写音符和表情用 openreaper_midi。已有 .mid 用 template.media.import_file_to_track 或 template.media.import_files_batch，核对返回的实际音符数和控制器。自动化 dry_run 仅预演。写入异常先回读，不得自行另建、另存或切换工程，也不要打开导入对话框替代。",
            "工程里已拖入的视频或音频，缺少 Take 时先用 openreaper_find_media 定位，不先索要路径。优先匹配本轮指定对象、文件名或选中片段；多处匹配无法区分时按轨道和时间询问。用 take_ref 抽帧或做 DSP（source=take）。",
            vision ? "当前模型可读图片，按需要取视频帧。" : "当前模型仅文本，可导入媒体、做本地分析，不能看图。",
            scope.undo ? "本轮只调用 openreaper_undo 一次，面板核对后显示结果。" : "",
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
            let firstTokenAt = null, firstTextAt = null;
            const tools = [], steps = [], running = new Map();
            const toolCounts = { started: 0, finished: 0 };
            if (requestState?.cancelled) return { cancelled:true };
            let thinkingStep = null, textStep = null, finalStep = null, compression = null, serial = 0;
            const addStep = step => {
              step.id = "step-" + (++serial);
              if (steps.length >= 160) steps.shift();
              steps.push(step);
              return step;
            };
            const publishSteps = () => {
              if (stream) emit({ type: "steps", steps: steps.map(step => ({ ...step })) });
            };
            const startThinking = now => {
              if (thinkingStep) return;
              thinkingStep = { kind: "thinking",
                start_ms: Math.round(now - startedAt), complete: false };
              addStep(thinkingStep);
              publishSteps();
            };
            const finishThinking = now => {
              if (!thinkingStep) return;
              thinkingStep.duration_ms = Math.max(0, Math.round(now - startedAt) - thinkingStep.start_ms);
              thinkingStep.complete = true;
              thinkingStep = null;
              publishSteps();
            };
            client.onText = (text) => {
              firstTextAt ??= performance.now();
              if (!textStep) {
                textStep = { kind:"text", text:"",
                  start_ms:Math.round(performance.now() - startedAt), complete:true };
                addStep(textStep);
                publishSteps();
              }
              if (textStep) textStep.text += text;
              if (stream) emit({ type: "delta", text, step_id:textStep?.id });
            };
            client.onEvent = (event) => {
              const now = performance.now();
              const assistantEvent = event.assistantMessageEvent?.type;
              if ((event.type === "message_update" && /^(text|thinking|toolcall)_(delta|start)$/.test(event.assistantMessageEvent?.type)) ||
                  event.type === "tool_execution_start" || (event.type === "message_end" && event.message?.role === "assistant")) {
                firstTokenAt ??= now;
              }
              if (event.type === "message_start" && event.message?.role === "assistant") {
                textStep = null;
                startThinking(now);
              }
              if (event.type === "message_update" && /^(thinking)_(delta|start)$/.test(assistantEvent ?? "")) startThinking(now);
              if (event.type === "message_update" && /^(text|toolcall)_(delta|start)$/.test(assistantEvent ?? "")) finishThinking(now);
              if (event.type === "compaction_start" || event.type === "auto_compaction_start") {
                finishThinking(now);
                compression = addStep({ kind:"compaction", start_ms:Math.round(now - startedAt), complete:false });
                publishSteps();
              }
              if (event.type === "compaction_end" || event.type === "auto_compaction_end") {
                compression ??= addStep({ kind:"compaction", start_ms:Math.round(now - startedAt) });
                compression.complete = true;
                compression.failed = !!(event.aborted || event.errorMessage || event.error);
                compression.duration_ms = Math.max(0, Math.round(now - startedAt) - compression.start_ms);
                compression = null;
                publishSteps();
              }
              if (event.type === "message_end" && event.message?.role === "assistant") {
                finishThinking(now);
                finalStep = event.message.stopReason === "stop" ? textStep : null;
                textStep = null;
              }
              if (event.type === "tool_execution_start") {
                finishThinking(now);
                textStep = null;
                toolCounts.started++;
                const name = event.toolName === "openreaper_call_template" ? event.args?.id ?? event.args?.name : event.toolName;
                const entry = { name: String(name || "tool").slice(0,100), start_ms: Math.round(now - startedAt) };
                tools.push(entry);
                running.set(event.toolCallId, entry);
                entry.step_id = addStep({ kind:"tool", name:entry.name, target:toolTarget(entry.name,event.args),
                  start_ms:entry.start_ms, complete:false }).id;
                if (stream) emit({type:"tool", name:entry.name});
                publishSteps();
              }
              if (event.type === "tool_execution_end") {
                toolCounts.finished++;
                const entry = running.get(event.toolCallId);
                if (entry) {
                  entry.ms = Math.round(now - startedAt) - entry.start_ms;
                  entry.failed = Boolean(event.isError || event.result?.details?.isError || event.result?.details?.ok === false);
                  const view = steps.find(step => step.id === entry.step_id);
                  if (view) {
                    view.duration_ms = Math.max(0, Math.round(now - startedAt) - view.start_ms);
                    view.complete = true;
                    view.failed = entry.failed;
                    if (!entry.failed && (entry.name==="openreaper_midi" || entry.name.startsWith("template.media.import_file"))) {
                      try {
                        const summary=JSON.parse(event.result.content[0].text).result.summary;
                        if (Number.isInteger(summary.note_count)) view.target=summary.item_count+" 个片段 · "+summary.note_count+" 个音符 · "+summary.cc_count+" 个 CC";
                      } catch { /* Non-MIDI import */ }
                    }
                  }
                  publishSteps();
                  running.delete(event.toolCallId);
                }
              }
            };
            if (requestState) requestState.status = "prompting";
            const { promptResponse, text: finalText } = await client.promptAndWait(promptText, { images });
            if (requestState) requestState.status = "finishing";
            if (requestState?.cancelled) return { cancelled:true };
            if (!promptResponse?.success) {
              if (/already processing|compact|busy/i.test(promptResponse?.error ?? ""))
                throw new Error("Pi 正在处理上一轮或压缩上下文，本条未发送。请等处理结束后再试。");
              throw new Error("Pi 拒绝了本轮请求，请检查会话状态和模型设置。");
            }
            let text = finalText;
            if (!text?.trim()) {
              const lastText = await client.sendCommand({ type: "get_last_assistant_text" });
              if (lastText?.success) text = lastText.data?.text;
            }
            if (typeof text !== "string" || !text.trim()) {
              throw new Error("本轮没有可显示的最终回复。请先核对上方已执行的操作。");
            }
            // Pi's last message is the answer; earlier narration belongs to the timeline.
            if (finalStep && steps.includes(finalStep)) {
              steps.splice(steps.indexOf(finalStep), 1);
              finalStep.text = text;
              steps.push(finalStep);
            } else if (steps.at(-1)?.kind === "text") steps.at(-1).text = text;
            else addStep({kind:"text", text, complete:true});
            return { ok: true, text, mode: "pi_rpc", steps, timing: {
              route_ms: routeMs, route: routeHint?.selected_macro_ids ?? [], tools,
              first_text_ms: firstTextAt === null ? null : Math.round(firstTextAt - startedAt),
              attachment_ms: attachmentMs,
              first_token_ms: firstTokenAt === null ? null : Math.round(firstTokenAt - startedAt),
              total_ms: Math.round(performance.now() - startedAt),
              image_count: images.length,
              tool_calls_started: toolCounts.started,
              tool_calls_finished: toolCounts.finished,
            } };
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
        } catch (error) {
          const cancelled = requestState?.cancelled === true;
          const failureInfo = describePromptFailure(error);
          if (failureInfo.code === "REQUEST_TIMEOUT") verifyIdle = true;
          if (!cancelled) {
            log?.(`[Studio request failed turn=${scope?.turn ?? "unscoped"} code=${failureInfo.code}] ${failureInfo.diagnostic}`);
          }
          const failure = cancelled
            ? { ok: false, cancelled: true, text: "回复已停止。" }
            : { ok: false, code: failureInfo.code, text: failureInfo.text };
          if (res.headersSent) { emit({ type: cancelled ? "cancelled" : "error", ...failure }); res.end(); }
          else sendJson(res, 502, failure);
        } finally {
          activeScope = undefined;
          if (scope) dismissApprovals(scope.turn);
          client.onText = null;
          client.onEvent = null;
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
  // On Windows a forced SIGTERM leaves Pi behind. A staged host retires its
  // own child once a replacement has taken over the published endpoint.
  let publicationWatch;
  const shutdown = (reason) => {
    clearInterval(publicationWatch);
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

  if (process.platform === "win32" && endpointFile && /\.next-\d+$/.test(endpointFile)) {
    const published = endpointFile.replace(/\.next-\d+$/, "");
    let checking = false;
    publicationWatch = setInterval(async () => {
      if (checking) return;
      checking = true;
      try {
        if (await lstat(endpointFile).catch(e => { if (e.code !== "ENOENT") throw e; })) return;
        const current = JSON.parse(await readFile(published, "utf8"));
        if (current.hostPid !== process.pid || current.promptUrl !== promptUrl) shutdown("replaced");
      } catch { /* Retry a transient file lock on the next tick. */ }
      finally { checking = false; }
    }, 2000);
    publicationWatch.unref();
  }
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
