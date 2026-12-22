import { mkdir, readFile, writeFile, rename, rm } from "node:fs/promises";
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
  let indexLoaded = false;
  const indexPath = agentDir ? path.join(agentDir, "studio-conversations.json") : null;

  // Pi's RPC process is short lived across Studio restarts. Keep the
  // project/thread to Pi session mapping beside the private agent settings so
  // reopening a project resumes the same conversation instead of creating a
  // fresh session. This file contains paths only; credentials stay elsewhere.
  async function loadIndex() {
    if (indexLoaded) return;
    indexLoaded = true;
    if (!indexPath) return;
    try {
      const parsed = JSON.parse(await readFile(indexPath, "utf8"));
      if (!parsed || parsed.version !== 1 || !parsed.sessions || typeof parsed.sessions !== "object") return;
      for (const [key, sessionPath] of Object.entries(parsed.sessions)) {
        if (typeof key === "string" && key.length <= 180 && typeof sessionPath === "string" && sessionPath) {
          files.set(key, sessionPath);
        }
      }
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
  }

  async function saveIndex() {
    if (!indexPath) return;
    await mkdir(path.dirname(indexPath), { recursive: true, mode: 0o700 });
    const temp = `${indexPath}.tmp.${process.pid}`;
    await writeFile(temp, `${JSON.stringify({ version: 1, sessions: Object.fromEntries(files) }, null, 2)}\n`, {
      encoding: "utf8", mode: 0o600,
    });
    await rename(temp, indexPath);
  }
  async function command(type, args = {}) {
    const reply = await client.sendCommand({ type, ...args }, { timeoutMs: 12000 });
    if (!reply?.success || reply.data?.cancelled) throw new Error("Pi session operation failed: " + type);
    return reply.data;
  }
  async function activate(scope) {
    await loadIndex();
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
      await saveIndex();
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

  const run = async function run(scope, task) {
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

  return run;
}
