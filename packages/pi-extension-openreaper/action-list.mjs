import { randomUUID } from "node:crypto";
import { link, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

export const searchActions = "openreaper_search_actions";
export const runAction = "openreaper_run_action";
export const themeTool = "openreaper_theme";
const runnable = ["main", "midi_editor", "midi_event_list"];
const sections = [...runnable, "media_explorer", "crossfade_editor"];
const result = data => ({ content: [{ type: "text", text: JSON.stringify(data) }], isError: !data.ok });

// One outstanding request per live turn. The panel claims the exact request
// before dispatch. Neither a cancelled call nor a late reply may be replayed.
export async function actionRequest(operation, args, signal, {
  scopeFile = process.env.OPENREAPER_STUDIO_SCOPE_FILE,
  dir = path.join(os.homedir(), ".openreaper/studio/private"),
} = {}) {
  const id = randomUUID();
  const base = path.join(dir, id);
  const temp = base + ".tmp", reply = base + ".result", waiting = reply + ".waiting";
  let request, published = false;
  try {
    const scope = JSON.parse(await readFile(scopeFile, "utf8"));
    if (!scope.project || !scope.thread || !/^[\w-]{1,80}$/.test(scope.turn || "")) throw Error("请从当前 Studio 对话调用。");
    const { section = "main", command, file, query = "", cursor = 0 } = args;
    if (operation === "theme") {
      if (file !== undefined && (typeof file !== "string" || !/^[^./\\][^/\\]*\.ReaperTheme(?:Zip)?$/i.test(file)))
        throw Error("请使用已安装主题的完整文件名，不含路径。");
    } else if (operation === "run") {
      if (!runnable.includes(section) || !((Number.isSafeInteger(command) && command > 0 && command <= 2147483647)
        || (typeof command === "string" && /^_?[a-zA-Z0-9_-]{1,255}$/.test(command))))
        throw Error("请使用可执行分区和准确的命令 ID。");
    } else if (operation !== "search" || !sections.includes(section) || typeof query !== "string" ||
        query.length > 200 || !Number.isSafeInteger(cursor) || cursor < 0 || cursor > 1000000) {
      throw Error("无效的 Action List 查询。");
    }
    await mkdir(dir, { recursive: true, mode: 0o700 });
    request = path.join(dir, "action-" + scope.turn + ".json");
    const expires = Math.floor(Date.now()/1000) + (operation === "run" || file ? 180 : 10);
    await writeFile(temp, JSON.stringify({ id, operation, section, command, file, query, cursor, expires,
      turn:scope.turn, project:scope.project, thread:scope.thread }), { flag:"wx", mode:0o600 });
    signal?.throwIfAborted();
    await link(temp, request);
    published = true;
    const startupDeadline = Date.now()+6500;
    let acknowledged = false;
    while (Date.now() < expires * 1000) {
      await delay(80, undefined, {signal});
      try { return result(JSON.parse(await readFile(reply,"utf8"))); }
      catch (e) { if (e.code !== "ENOENT") throw e; }
      if (!acknowledged && Date.now() >= startupDeadline) {
        acknowledged = await readFile(waiting,"utf8").then(text=>text===id,()=>false);
        if (!acknowledged) throw Error("未收到面板回应，请重新打开 Studio 并检查 REAPER 是否有弹窗。结果未知，不要自动重试。");
      }
    }
    throw Error("面板未返回结果，请检查 Studio 面板和 REAPER 状态。执行结果未知，不要自动重试。");
  } catch (e) {
    return result({ ok:false, message:e.code === "EEXIST" ? "请等待上一条面板操作 完成后再调用。" : e.message });
  } finally {
    if (published) {
      const current = await readFile(request,"utf8").then(JSON.parse).catch(()=>null);
      if (current?.id === id) await rm(request,{force:true});
    }
    await Promise.all([temp,reply,waiting].map(f=>rm(f,{force:true})));
  }
}

export function registerActionList(pi) {
  pi.registerTool({
    name:themeTool, label:"REAPER 主题",
    description:"Read the current REAPER skin, key colors, ColorThemes folder and installed theme filenames with {}. Only when requested, pass file exactly as listed to switch the global REAPER theme. Returns previous and verified current theme. Restore by switching to the previous installed file.",
    parameters:{type:"object",additionalProperties:false,properties:{file:{type:"string"}}},
    execute:(_id,args,signal)=>actionRequest("theme",args,signal),
  });
  pi.registerTool({
    name: searchActions, label:"查找 REAPER 动作",
    description:"Search the installed REAPER Action List by words, command ID or named ID. Empty query browses; page with next_cursor. Defaults to main. Prefer named_command for custom actions, scripts and SWS.",
    parameters:{type:"object", additionalProperties:false, properties:{
      section:{type:"string",enum:sections}, query:{type:"string",maxLength:200}, cursor:{type:"integer",minimum:0}
    }},
    execute:(_id,args,signal)=>actionRequest("search",args,signal),
  });
  pi.registerTool({
    name:runAction, label:"执行 REAPER 动作",
    description:"Run ONE installed Action List command in the active project or MIDI editor. Use an exact ID from openreaper_search_actions or supplied by the user. Default section main. Resolve ambiguity first. Studio handles approval. Dispatch is not proof of effect: verify, never retry uncertain writes.",
    parameters:{type:"object", additionalProperties:false, required:["command"], properties:{
      section:{type:"string",enum:runnable}, command:{anyOf:[{type:"integer",minimum:1},{type:"string"}]}
    }},
    execute:(_id,args,signal)=>actionRequest("run",args,signal),
  });
}
