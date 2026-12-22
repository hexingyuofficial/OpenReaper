import { readFile, writeFile, rm } from "node:fs/promises";
import path from "node:path";

const validId = (s) => typeof s === "string" && /^[a-zA-Z0-9_-]{1,80}$/.test(s);

export function conversationScope(raw) {
  if (raw == null) return null;
  if (!validId(raw.project) || !validId(raw.thread) || !validId(raw.turn)) {
    throw new Error("Invalid Studio conversation");
  }
  return {
    project: raw.project, thread: raw.thread, turn: raw.turn,
    name: String(raw.name || "未命名工程").replace(/[\x00-\x1f]/g, " ").slice(0, 128),
  };
}

// Use one RPC child. Switch only inside the host's serialized prompt queue.
export function createConversations(client, agentDir, scopeFile) {
  const files = new Map();
  let current = null;
  async function command(type, args = {}) {
    const reply = await client.sendCommand({ type, ...args }, { timeoutMs: 12000 });
    if (!reply?.success || reply.data?.cancelled) throw new Error("Pi session operation failed: " + type);
    return reply.data;
  }
  async function activate(scope) {
    const key = scope ? scope.project + "/" + scope.thread : "legacy";
    if (current !== key) {
      const saved = files.get(key);
      current = null;
      if (saved) await command("switch_session", { sessionPath: saved });
      else await command("new_session");
      const state = await command("get_state");
      if (!state?.sessionFile || (saved && saved !== state.sessionFile)) {
        throw new Error("Pi session isolation unavailable");
      }
      files.set(key, state.sessionFile);
      current = key;
    }
    if (agentDir) {
      let prefs;
      try { prefs = JSON.parse(await readFile(path.join(agentDir, "settings.json"), "utf8")); }
      catch (e) { if (e.code !== "ENOENT") throw e; }
      if (prefs?.defaultProvider && prefs.defaultModel) {
        const state = await command("get_state");
        if (state.model?.id !== prefs.defaultModel || state.model?.provider !== prefs.defaultProvider) {
          await command("set_model", { provider: prefs.defaultProvider, modelId: prefs.defaultModel });
        }
        if (prefs.defaultThinkingLevel && (state.thinkingLevel !== prefs.defaultThinkingLevel ||
            state.model?.id !== prefs.defaultModel)) {
          await command("set_thinking_level", { level: prefs.defaultThinkingLevel });
        }
      }
    }
  }

  return async function run(scope, task) {
    if (!scope && !current) return task();
    await activate(scope);
    if (!scope) return task();
    if (!scopeFile) throw new Error("Missing project binding");
    const proposal = scopeFile + ".edit";
    await rm(proposal, { force: true });
    await writeFile(scopeFile, JSON.stringify(scope), { mode: 0o600 });
    try {
      const result = await task();
      let edit;
      try { edit = JSON.parse(await readFile(proposal, "utf8")); }
      catch (e) { if (e.code !== "ENOENT") throw e; }
      if (edit?.turn === scope.turn) result.edit = edit;
      return result;
    } finally {
      await Promise.all([scopeFile, proposal].map(file => rm(file, { force: true })));
    }
  };
}
