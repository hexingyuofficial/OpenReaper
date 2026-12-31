import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import path from "node:path";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";

let child = null;
let requestId = 0;
const pending = new Map();
let startup = null;
let exitHookInstalled = false;
const EXPOSED_TOOLS = new Set([
  "desktop_snapshot", "desktop_find", "desktop_screenshot", "desktop_list_windows",
  "desktop_list_apps", "desktop_click", "desktop_double_click", "desktop_right_click",
  "desktop_type", "desktop_set_value", "desktop_focus", "desktop_scroll",
  "desktop_press", "desktop_wait",
]);

export function shouldCloseComputerUseAtAgentEnd(argv = process.argv) {
  return argv.includes("--print") || argv.includes("-p");
}

function executable() {
  const configured = process.env.OPENREAPER_AGENT_DESKTOP_BIN?.trim();
  if (configured) return configured;
  const root = process.env.OPENREAPER_STUDIO_REPO_ROOT || path.resolve(import.meta.dirname, "../..");
  if (root) {
    const local = path.join(root, "node_modules", ".bin", process.platform === "win32" ? "agent-desktop.cmd" : "agent-desktop");
    if (existsSync(local)) return local;
  }
  return process.platform === "win32" ? "agent-desktop.cmd" : "agent-desktop";
}

function ensureClient() {
  if (startup) return startup;
  startup = new Promise((resolve, reject) => {
    const bin = executable();
    child = spawn(bin, ["mcp"], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true, shell: process.platform === "win32" && bin.endsWith(".cmd") });
    let stderr = "";
    child.stderr.on("data", chunk => { stderr = (stderr + chunk.toString()).slice(-4000); });
    child.once("error", error => { startup = null; reject(new Error(`Cannot start agent-desktop MCP: ${error.message}`)); });
    child.once("exit", code => {
      const error = new Error(`agent-desktop MCP exited (${code ?? "unknown"})${stderr ? `: ${stderr.trim().slice(-1000)}` : ""}`);
      for (const wait of pending.values()) wait.reject(error);
      pending.clear(); child = null; startup = null;
    });
    const lines = createInterface({ input: child.stdout });
    lines.on("line", line => {
      let message;
      try { message = JSON.parse(line); } catch { return; }
      const wait = pending.get(message.id);
      if (!wait) return;
      pending.delete(message.id);
      if (message.error) wait.reject(new Error(message.error.message || "MCP error"));
      else wait.resolve(message.result);
    });
    const send = (method, params = {}) => new Promise((res, rej) => {
      const id = ++requestId;
      const timer = setTimeout(() => { pending.delete(id); rej(new Error(`agent-desktop MCP ${method} timed out`)); }, 30000);
      pending.set(id, { resolve: value => { clearTimeout(timer); res(value); }, reject: error => { clearTimeout(timer); rej(error); } });
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
    child.once("spawn", async () => {
      try {
        await send("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "OpenReaper Pi", version: "1" } });
        child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized", params: {} }) + "\n");
        resolve(await send("tools/list"));
      } catch (error) { reject(error); }
    });
  });
  return startup;
}

function schemaOrEmpty(value) {
  return value && value.type === "object" ? value : { type: "object", properties: {}, additionalProperties: false };
}

async function isEnabled() {
  if (process.env.OPENREAPER_STUDIO_COMPUTER_USE === "0") return false;
  const settingsDir = process.env.PI_CODING_AGENT_DIR;
  if (!settingsDir) return true;
  try {
    const settings = JSON.parse(await readFile(path.join(settingsDir, "settings.json"), "utf8"));
    return settings.openreaperComputerUse?.enabled !== false;
  } catch (error) {
    if (error.code === "ENOENT") return true;
    throw error;
  }
}

export async function registerComputerUseTools(pi) {
  if (process.env.OPENREAPER_STUDIO_COMPUTER_USE === "0") return [];
  if (!exitHookInstalled) {
    process.once("exit", () => child?.kill());
    exitHookInstalled = true;
  }
  // A print-mode Pi run should finish once its answer is complete. The
  // persistent MCP child otherwise keeps the Node event loop alive after the
  // one-shot agent has emitted agent_end. Studio's RPC host deliberately keeps
  // the child alive across turns.
  if (typeof pi?.on === "function" && shouldCloseComputerUseAtAgentEnd()) {
    pi.on("agent_end", () => {
      const active = child;
      child = null;
      startup = null;
      active?.kill();
    });
  }
  const result = await ensureClient();
  for (const tool of result.tools || []) {
    if (!EXPOSED_TOOLS.has(tool.name)) continue;
    const originalName = tool.name;
    pi.registerTool({
      name: `openreaper_computer_${originalName}`,
      label: `Computer ${originalName.replaceAll("_", " ")}`,
      description: originalName === "desktop_screenshot"
        ? "Inspect REAPER visually: use app=REAPER, optionally window_id from desktop_list_windows for an FX window. Omit output_path to return a PNG to a vision model. For text-only models use desktop_snapshot."
        : `${tool.description || originalName}. Use this only when REAPER's native OpenReaper tools cannot complete the desktop task.`,
      parameters: schemaOrEmpty(tool.inputSchema),
      async execute(_id, args) {
        if (!(await isEnabled())) {
          return { content: [{ type: "text", text: "Computer Use 已在 Studio 设置中关闭。" }], isError: true };
        }
        try {
          if (originalName === "desktop_screenshot" && !args?.output_path && process.env.OPENREAPER_STUDIO_SCOPE_FILE) {
            const scope = JSON.parse(await readFile(process.env.OPENREAPER_STUDIO_SCOPE_FILE, "utf8"));
            if (!scope.vision) return { isError:true, content:[{type:"text",text:"当前模型不能看图。请切换到视觉模型，或用 desktop_snapshot 读取界面控件。"}] };
            if (!args?.app && !args?.window_id && args?.screen == null) args = { ...args, app:"REAPER" };
          }
          const reply = await new Promise((resolve, reject) => {
            const id = ++requestId;
            const timer = setTimeout(() => { pending.delete(id); reject(new Error("agent-desktop MCP tool timed out")); }, 60000);
            pending.set(id, { resolve: value => { clearTimeout(timer); resolve(value); }, reject: error => { clearTimeout(timer); reject(error); } });
            child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name: originalName, arguments: args } }) + "\n");
          });
          return { content: reply.content || [{ type: "text", text: JSON.stringify(reply.structuredContent ?? reply) }], isError: reply.isError === true };
        } catch (error) {
          return { content: [{ type: "text", text: `Computer Use 失败：${error.message}` }], isError: true };
        }
      },
    });
  }
  return result.tools?.map(tool => tool.name) || [];
}

export function resetComputerUseForTests() {
  child?.kill(); child = null; startup = null; pending.clear();
}
