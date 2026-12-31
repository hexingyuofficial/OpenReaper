import {compileGraph,guide} from "./forge-graph.mjs";
import { randomUUID } from "node:crypto";
import { link, mkdir, stat, readFile, rm, writeFile } from "node:fs/promises";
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
    if (operation==="midi") {
      if(!args.rows?.length)throw Error("缺少 MIDI。");
    } else if (patch) {
      if (patch.action==="artwork" && (!patch.id || patch.artwork===undefined)) throw Error("请选择插件和图片 ID。");
      if (patch.action==="panel" && (!patch.id || typeof patch.panel!=="string")) throw Error("请选择插件并提供新的面板 HTML。");
      if (!["library","recall","list","open","create","artwork","panel"].includes(patch.action)) throw Error("请选择 Forge 操作。");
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
    const expires = Math.floor(Date.now()/1000) + (operation === "run" || operation==="midi" || file || ["create","artwork","panel"].includes(patch?.action) ? 180 : 10);
    // Old panels accept "create" but silently discard graph DSP. Use a verb
    // they reject before showing a prompt or creating a track.
    const graphCreate = patch?.action==="create" && !!patch.graph;
    const wirePatch = graphCreate ? {...patch,action:"create_graph_v1"} : patch;
    await writeFile(temp, JSON.stringify({ id, operation, section, command, file, query, cursor, expires, patch:wirePatch,midi:operation==="midi"?args:undefined,
      turn:scope.turn, project:scope.project, thread:scope.thread }), { flag:"wx", mode:0o600 });
    signal?.throwIfAborted();
    await link(temp, request);
    published = true;
    const startupDeadline = Date.now()+6500;
    let acknowledged = false;
    while (Date.now() < expires * 1000) {
      await delay(80, undefined, {signal});
      try {
        const response=JSON.parse(await readFile(reply,"utf8"));
        if(graphCreate && response.message==="未知 Forge 操作。")
          throw Error("当前面板不支持 Forge 节点图。请更新并重启 Studio，勿改用通用振荡器。");
        if(graphCreate && response.ok && response.rack?.engine!=="graph_v1")
          throw Error("无法确认节点图已写入。请核对现有插件，勿重复创建。");
        return result(response);
      }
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
const index = {type:"integer", minimum:1, maximum:64};
const rows = (maxItems,required,properties) => ({
  type:"array",maxItems,items:{type:"object",additionalProperties:false,required,properties}
});
export function registerActionList(pi) {
  const byte={type:"integer",minimum:0,maximum:127};
  const beat={type:"number",minimum:0};
  const channel={type:"integer",minimum:1,maximum:16};
  pi.registerTool({
    name:"openreaper_midi",label:"按拍写入 MIDI",
    description:"Create a new MIDI clip on an exact current track. All beats are quarter notes, project start_beat is zero-based, event beats relative to clip. Repeat the entire length_beats pattern. Specify expected_notes (total after repeats) to guard counts. Notes and/or expression, including CC1 mod wheel, CC11 expression, CC64 pedal, CC74, bend (0–16383, center 8192), channel or poly pressure. Use multiple points for curves. Read back counts; never blindly retry.",
    parameters:{type:"object",additionalProperties:false,required:["track_ref","start_beat","length_beats"],properties:{
      track_ref:{type:"string",pattern:"^track:guid:"},name:{type:"string",maxLength:100},
      start_beat:beat,length_beats:{type:"number",exclusiveMinimum:0},repeats:{type:"integer",minimum:1,maximum:1024},
      expected_notes:{type:"integer",minimum:0},
      notes:rows(32768,["beat","length","pitch","velocity"],{beat,length:{type:"number",exclusiveMinimum:0},pitch:byte,velocity:{...byte,minimum:1},channel}),
      expression:rows(32768,["beat","type","value"],{beat,type:{type:"string",enum:["cc","bend","pressure","poly_pressure"]},cc:byte,pitch:byte,channel,value:{type:"integer",minimum:0,maximum:16383}})
    }},
    execute:(_id,args,signal)=>actionRequest("midi",{rows:[{...args,track:args.track_ref}]},signal)
  });
  pi.registerTool({
    name:forgeTool, label:"Forge · 生成乐器和效果器",
    description:"Design original instruments, FX and interactive panels. Use guide for the graph language, custom math, feedback, image + HTML panel API and working examples; validate a graph locally before create. Invent new connections and visuals, examples are not a menu. library lists saved patches; recall by id to remix. Instruments need track=new. list reads live instances; panel replaces only an existing instance’s HTML by id, preserving DSP and automation; open shows it. Never retry uncertain writes.",
    parameters:{type:"object",additionalProperties:false,required:["action"],properties:{
      action:{type:"string",enum:["guide","validate","library","recall","list","open","create","artwork","panel"]}, id:{type:"string"},artwork:{type:"string",pattern:"^([0-9a-f]{32})?$"},
      name:{type:"string"}, track:{type:"string"}, accent:{type:"string"},
      instrument:{type:"string",minLength:1,maxLength:40}, tone:index, spread:index, decay:index, punch:index,
      panel:{type:"string",maxLength:65536,description:"Self-contained sandboxed HTML/CSS/JS using window.forge"},
      graph:{type:"object",required:["nodes"],additionalProperties:false,properties:{
        nodes:{type:"array",minItems:1,items:{type:"object",required:["id","type"],properties:{id:{type:"string"},type:{type:"string"}},additionalProperties:true}},
        voices:{type:"integer",minimum:1,maximum:128},legato:{type:"boolean"},glide:{},gain:{},amp:{type:"string"},output:{type:"string"}
      }},
      knobs:rows(64,["label","value"],{label:{type:"string"},value:unit,cc:{type:"integer",minimum:0,maximum:119},channel:{type:"integer",minimum:1,maximum:16}}),
      stages:rows(8,["type"],{type:{type:"string",enum:["drive","lowpass","tilt","tremolo","delay","gain"]},knob:index,amount:unit,min:unit,max:unit,
        ms:{type:"number",minimum:5,maximum:1500},feedback:{type:"number",minimum:0,maximum:0.9},hz:{type:"number",minimum:0.1,maximum:30}}),
      native:rows(4,["name"],{hidden:{type:"boolean"},label:{type:"string",maxLength:24},name:{type:"string",enum:["ReaPitch","ReaEQ","ReaVerbate","ReaDelay","ReaComp"]},param:{type:"integer",minimum:0},value:unit}),
    }},
    execute:async(_id,args,signal)=>{
      try {
        if(args.action==="guide")return result({ok:true,...guide});
        const patch={...args};
        delete patch.compiled;
        if(args.graph || args.action==="validate"){
          if(args.stages?.length)throw Error("Use graph nodes instead of stages.");
          if(!args.knobs?.length || args.knobs.length>(args.instrument?63:64))throw Error("Use 1–63 instrument or 1–64 effect knobs.");
          patch.compiled=compileGraph(args);
          if(args.action==="validate")return result({ok:true,nodes:args.graph.nodes.length,files:patch.compiled.files});
        }
        return await actionRequest("forge",patch,signal);
      } catch(e){return result({ok:false,message:e.message})}
    },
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

// REAPER trims silent bars after the last note. Read the SMF end tick and
// count note-ons independently; REAPER still decodes all events itself.
export function midiExtent(data) {
  const invalid = () => { throw Error("MIDI 文件结构无效或不支持，请检查源文件。"); };
  if (data.length<14 || data.readUInt32BE(4)<6 || data.toString("ascii",0,4)!=="MThd" || data.readUInt16BE(8)>1) invalid();
  const division=data.readUInt16BE(12), tracks=data.readUInt16BE(10);
  if (!division || division>=32768 || !tracks) invalid();
  let i=8+data.readUInt32BE(4), notes=0, ticks=0, expression=0;
  for(let n=0;n<tracks;n++){
    if(i+8>data.length||data.toString("ascii",i,i+4)!=="MTrk")invalid();
    const end=i+8+data.readUInt32BE(i+4);
    if(end>data.length)invalid();
    i+=8;
    let status=0,tick=0;
    const vlq=()=>{
      let v=0;
      for(let j=0;j<4&&i<end;j++){
        const b=data[i++];v=v*128+(b&127);
        if(b<128)return v;
      }
      invalid();
    };
    while(i<end){
      tick+=vlq();
      if(i>=end)invalid();
      if(data[i]>=128)status=data[i++];
      if(status===255||status===240||status===247){
        if(status===255)i++;
        const size=vlq();i+=size;status=0;
      }else{
        if(status<128||status>=240)invalid();
        const kind=status>>4;
        if(kind>=10)expression++;
        if(kind===9&&data[i+1]>0)notes++;
        i+=kind===12||kind===13?1:2;
      }
      if(i>end)invalid();
    }
    ticks=Math.max(ticks,tick);
  }
  return {notes,expression,duration:ticks/division};
}

export async function midiImport(params,signal,options){
  const id=params.id||params.name;
  const batch=id==="template.media.import_files_batch";
  if(!batch&&id!=="template.media.import_file_to_track")return null;
  const refs=params.refs??{},input=Object.keys(params.input??{}).length?params.input:params.params??{};
  const ref=x=>typeof x==="string"?x:x?.ref;
  const files=batch?refs.source_file_refs:[refs.source_file_ref];
  if(!Array.isArray(files)||!files.some(x=>/\.midi?$/i.test(ref(x))))return null;
  try{
    const tracks=batch?refs.track_refs:[refs.track_ref];
    const spec=batch?input.batch:[input];
    if(!Array.isArray(spec)||!Array.isArray(tracks)||spec.length!==files.length||tracks.length!==files.length||files.length>128)
      throw Error("每个 MIDI 文件需要一个对应的轨道和位置。");
    const unknown=(obj,keys)=>Object.keys(obj).some(k=>!keys.includes(k));
    if((batch&&unknown(input,["batch","preserve_selection"]))||spec.some(r=>unknown(r,batch?["id","position_seconds"]:["position_seconds","preserve_selection"]))
       ||(params.input&&Object.keys(params.params??{}).length)||Object.keys(params.context??{}).length
       ||params.dry_run||input.dry_run||params.idempotency_key)throw Error("MIDI 导入不支持该执行模式，未写入。");
    const absoluteMidi=process.platform==="win32" ? /^file:path:[a-z]:[\\/].*\.midi?$/i : /^file:path:\/.*\.midi?$/i;
    const rows=[];
    for(const [i,row] of spec.entries()){
      const file=ref(files[i]),track=ref(tracks[i]),position=row.position_seconds??0;
      if(!absoluteMidi.test(file)||!/^track:guid:\{[\da-f-]+\}$/i.test(track)
        ||!Number.isFinite(position)||position<0||row.start_percent!=null||row.end_percent!=null)
        throw Error("请单独导入完整 MIDI 文件，指定精确轨道 GUID 和非负起点。");
      const info=await stat(file.slice(10));
      if(!info.isFile()||info.size>32*1024*1024)throw Error("需要 32 MiB 以内的 MIDI 文件。");
      const extent=midiExtent(await readFile(file.slice(10)));
      rows.push({id:row.id,file:process.platform==="win32"?file.replaceAll("\\","/"):file,track,position,...extent});
    }
    return await actionRequest("midi",{rows,preserve:input.preserve_selection!==false},signal,options);
  }catch(e){return result({ok:false,message:e.message+" 请保留当前工程。"})}
}
