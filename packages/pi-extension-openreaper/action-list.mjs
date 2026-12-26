import { randomUUID } from "node:crypto";
import { link, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

export const searchActions = "openreaper_search_actions";
export const runAction = "openreaper_run_action";
export const forgeTool = "openreaper_forge";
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
    const patch = operation === "forge" ? args : undefined;
    if (patch) {
      if (patch.action==="artwork" && (!patch.id || patch.artwork===undefined)) throw Error("请选择插件和图片 ID。");
      if (!["list","open","create","artwork"].includes(patch.action)) throw Error("请选择 Forge 操作。");
      if (patch.action === "create" && (!patch.track || !patch.name || !patch.knobs?.length)) throw Error("请提供目标轨、插件名和旋钮。");
    } else if (operation === "theme") {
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
    const expires = Math.floor(Date.now()/1000) + (operation === "run" || file || ["create","artwork"].includes(patch?.action) ? 180 : 10);
    await writeFile(temp, JSON.stringify({ id, operation, section, command, file, query, cursor, expires, patch,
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

const unit = {type:"number", minimum:0, maximum:1};
const index = {type:"integer", minimum:1, maximum:8};
const rows = (maxItems,required,properties) => ({
  type:"array",maxItems,items:{type:"object",additionalProperties:false,required,properties}
});
export function registerActionList(pi) {
  pi.registerTool({
    name:forgeTool, label:"Forge · 生成乐器和效果器",
    description:"Forge creates a plugin from the requested sound design. The model may write DSP and @gfx, draw Web panels, add spectrum or waveform views, XY and hand-drawn controls, particles, granular or slicing helpers, use native Cockos FX, combine routes in a Container, or invent another supported implementation. These are capability examples, never a limitation. If the current schema is insufficient, write a new bounded JSFX/Lua/Web helper and explain what is missing before using it. 808, synth, supersaw, lead and bass are examples only. artwork by id replaces the banner. For instruments use track=new; effects use an exact track:guid:{...} or new. Knobs are 1-based. Creating inserts FX; never repeat an uncertain write.",
    parameters:{type:"object",additionalProperties:false,required:["action"],properties:{
      action:{type:"string",enum:["list","open","create","artwork"]}, id:{type:"string"},artwork:{type:"string",pattern:"^([0-9a-f]{32})?$"},
      name:{type:"string"}, track:{type:"string"}, accent:{type:"string"},
      instrument:{type:"string",minLength:1,maxLength:40}, tone:index, spread:index, decay:index, punch:index,
      knobs:rows(8,["label","value"],{label:{type:"string"},value:unit,cc:{type:"integer",minimum:0,maximum:119},channel:{type:"integer",minimum:1,maximum:16}}),
      stages:rows(8,["type"],{type:{type:"string",enum:["drive","lowpass","tilt","tremolo","delay","gain"]},knob:index,amount:unit,min:unit,max:unit,
        ms:{type:"number",minimum:5,maximum:1500},feedback:{type:"number",minimum:0,maximum:0.9},hz:{type:"number",minimum:0.1,maximum:30}}),
      native:rows(4,["name"],{hidden:{type:"boolean"},label:{type:"string",maxLength:24},name:{type:"string",enum:["ReaPitch","ReaEQ","ReaVerbate","ReaDelay","ReaComp"]},param:{type:"integer",minimum:0},value:unit}),
    }},
    execute:(_id,args,signal)=>actionRequest("forge",args,signal),
  });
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
