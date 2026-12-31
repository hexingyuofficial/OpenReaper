import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { describePromptFailure, startPiRpcHost } from "../lib/agent-seam/pi-rpc-host.mjs";
import { cancelPrompt, steerPrompt, streamPrompt } from "../lib/agent-seam/stream.mjs";
import { testPanel } from "../lib/orchestration/panel-runtime.mjs";

const scopes = { project:"project-a", thread:"thread-a", turn:"turn-a", name:"Studio-LAB.RPP" };
it("reports model-stream, expired project scope and timeout failures without leaking credentials", () => {
  expect(describePromptFailure(new Error("OpenAI Responses stream ended before a terminal response event")))
    .toMatchObject({ code:"MODEL_STREAM_INTERRUPTED" });
  expect(describePromptFailure(new Error("ENOENT: no such file, open /Users/private/scope.json")))
    .toMatchObject({ code:"PROJECT_CONTEXT_UNAVAILABLE" });
  const result=describePromptFailure(new Error("Request failed Bearer sk" + "-secret_1234567890abcdef"));
  expect(result.code).toBe("AGENT_REQUEST_FAILED");
  expect(result.text).not.toContain("sk-secret");
  expect(result.text).not.toContain("/Users/private");
  expect(result.text).toContain("没有自动重发");
});
let root;
let hosts=[];

afterEach(async()=>{
  for(const host of hosts.splice(0)) {
    const closed=new Promise(resolve=>host.server.once("close",resolve));
    host.shutdown("test");
    await closed;
  }
  if(root) await rm(root,{recursive:true,force:true});
});

function fakePi(sessionDir, { finishPrompt = true, failure, events = [] } = {}) {
  const child=new EventEmitter();
  child.pid=99999;
  child.stdin=new PassThrough();
  child.stdout=new PassThrough();
  child.stderr=new PassThrough();
  child.calls=[];
  child.prompts=[];
  child.sessionFile=null;
  let sessionNumber=0;
  const respond=(command,data={})=>child.stdout.write(JSON.stringify({
    type:"response",id:command.id,command:command.type,success:true,data,
  })+"\n");
  child.stdin.on("data",chunk=>{
    for(const line of String(chunk).split("\n")) {
      if(!line) continue;
      const command=JSON.parse(line);
      child.calls.push(command.type);
      void (async()=>{
        if(command.type==="new_session") {
          child.sessionFile=join(sessionDir,`session-${++sessionNumber}.jsonl`);
          await writeFile(child.sessionFile,"session",{mode:0o600});
          respond(command,{cancelled:false});
        } else if(command.type==="get_state") respond(command,{sessionFile:child.sessionFile,model:null,
          isStreaming:!!child.streaming,isCompacting:!!child.compacting});
        else if(command.type==="steer") { child.steer=command; respond(command); }
        else if(command.type==="prompt") {
          child.prompts.push(command.message);
          child.images = command.images;
          respond(command);
          for (const event of events) child.stdout.write(JSON.stringify(event)+"\n");
          if(finishPrompt) {
            child.stdout.write(JSON.stringify({type:"message_start",message:{role:"assistant"}})+"\n");
            child.stdout.write(JSON.stringify({type:"message_update",assistantMessageEvent:{type:"thinking_start"}})+"\n");
            child.stdout.write(JSON.stringify({type:"message_update",assistantMessageEvent:{type:"thinking_delta",delta:"private thought"}})+"\n");
            child.stdout.write(JSON.stringify({type:"tool_execution_start",toolCallId:"step-tool",toolName:"openreaper_call_template",args:{id:"template.tracks.list_tracks"}})+"\n");
            child.stdout.write(JSON.stringify({type:"tool_execution_end",toolCallId:"step-tool",isError:false,result:{ok:true}})+"\n");
            child.stdout.write(JSON.stringify({type:"message_update",assistantMessageEvent:{type:"text_start"}})+"\n");
            child.stdout.write(JSON.stringify({type:"message_update",assistantMessageEvent:{type:"text_delta",delta:"Test reply"}})+"\n");
            child.stdout.write(JSON.stringify({type:"message_end",message:{role:"assistant",stopReason:"stop",...failure}})+"\n");
            child.stdout.write(JSON.stringify({type:"agent_end",willRetry:false})+"\n");
          }
        } else if(command.type==="get_last_assistant_text") respond(command,{text:"Test reply"});
        else if(command.type==="abort") {
          child.streaming=false;
          respond(command);
          child.stdout.write(JSON.stringify({type:"message_end",message:{role:"assistant",stopReason:"aborted"}})+"\n");
          child.stdout.write(JSON.stringify({type:"agent_end",willRetry:false})+"\n");
        } else respond(command,{});
      })();
    }
  });
  child.kill=()=>{ child.stdin.end();child.stdout.end();child.stderr.end();return true; };
  return child;
}

async function startHost(options={}) {
  root=await mkdtemp(join(tmpdir(),"studio-rpc-host-"));
  const sessions=join(root,"sessions"),agent=join(root,"agent");
  await Promise.all([mkdir(sessions,{recursive:true}),mkdir(agent,{recursive:true})]);
  const child=fakePi(sessions,options);
  const host=await startPiRpcHost({
    piExecutable:"fake-pi",piArgs:[],piEnv:{PI_CODING_AGENT_DIR:agent,PI_CODING_AGENT_SESSION_DIR:sessions},
    endpointFile:join(root,"endpoint.json"),spawnFn:()=>child,bindSignals:false,exitProcess:()=>{},
  });
  hosts.push(host);
  return {host,child,agent,sessions};
}

describe("Studio private conversation lifecycle",()=>{
  it.each([true,false])("forwards image bytes only to a vision model (%s)",async vision=>{
    const {host,child,agent}=await startHost();
    const image=join(root,"test.png");
    const data="iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
    await writeFile(image,Buffer.from(data,"base64"));
    await writeFile(join(agent,"settings.json"),JSON.stringify({defaultProvider:"local",defaultModel:"test"}));
    await writeFile(join(agent,"models.json"),JSON.stringify({providers:{local:{models:[{id:"test",input:vision?["text","image"]:["text"]}]}}}));
    const result=await streamPrompt(host.promptUrl,{scope:scopes,message:"看附件",chips:[{kind:"file",label:"test.png",data:{path:image}}]},async()=>{});
    expect(result.ok).toBe(true);
    expect(child.images ?? []).toEqual(vision?[{type:"image",mimeType:"image/png",data}]:[]);
  });

  it.each([
    ["503 Service Unavailable", "HTTP 503", "网关"],
    ["429 insufficient_quota", "HTTP 429", "额度不足"],
    ["401 Invalid API key", "HTTP 401", "鉴权"],
    ["fetch failed", "无法连接", "网络"],
  ])("keeps partial text and safe model diagnostics for %s", async (error, status, reason) => {
    const {host}=await startHost({failure:{stopReason:"error",provider:"demo",model:"chat",
      errorMessage:error + " Bearer private-token request=private-content"}});
    const result=await streamPrompt(host.promptUrl,{scope:scopes,message:"hello"},async()=>{});
    expect(result).toMatchObject({ok:false,partial:"Test reply"});
    expect(result.text).toContain("demo / chat");
    expect(result.text).toContain(status);
    expect(result.text).toContain(reason);
    expect(JSON.stringify(result)).not.toContain("private-");
  });

  it("checks unsaved project scope and Pi responsiveness without creating a conversation",async()=>{
    const {host,child}=await startHost();
    expect((await testPanel(host.promptUrl,{...scopes,project:"project_slot_userdata: 0x123"})).ok).toBe(false);
    expect((await testPanel(host.promptUrl,{...scopes,project:"project_slot_123-456"})).ok).toBe(true);
    expect(child.calls).toEqual(["get_state"]);
  });
  it("keeps narration separate and reports compression and safe tool targets", async () => {
    const {host}=await startHost({events:[
      {type:"message_update",assistantMessageEvent:{type:"text_delta",delta:"checking"}},
      {type:"message_end",message:{role:"assistant",stopReason:"toolUse"}},
      {type:"tool_execution_start",toolName:"edit",toolCallId:"edit",args:{path:"/private/sample.lua",newText:"private content"}},
      {type:"tool_execution_end",toolCallId:"edit",isError:true},
      {type:"tool_execution_start",toolName:"bash",toolCallId:"cmd",args:{command:"python3 script.py --token private"}},
      {type:"tool_execution_end",toolCallId:"cmd"},
      {type:"compaction_start",reason:"threshold"},
      {type:"compaction_end",aborted:false,result:{summary:"private summary"}},
    ]});
    const progress=[];
    const result=await streamPrompt(host.promptUrl,{scope:scopes,message:"hello"},async e=>progress.push(e));
    expect(result.text).toBe("Test reply");
    expect(result.steps.slice(0,4)).toMatchObject([
      {kind:"text",text:"checking"}, {kind:"tool",target:"sample.lua",failed:true},
      {kind:"tool",target:"python3"}, {kind:"compaction",complete:true,failed:false},
    ]);
    expect(progress.some(e=>e.steps?.some(s=>s.kind==="compaction"&&!s.complete))).toBe(true);
    expect(JSON.stringify(progress)).not.toContain("private");
  });

  it("streams a reply and persists the private Pi session mapping",async()=>{
    const {host,child,agent,sessions}=await startHost();
    const path=join(sessions,'测试 #1.wav');
    const file={kind:"file",label:"测试 #1.wav",data:{path,bytes:"no-file-content"}};
    const progress=[];
    const result=await streamPrompt(host.promptUrl,{scope:scopes,message:"hello",chips:[file,file]},async event=>progress.push(event));
    expect(result).toMatchObject({ok:true,text:"Test reply",mode:"http_rpc",steps:[
      {kind:"thinking",complete:true},
      {kind:"tool",name:"template.tracks.list_tracks",complete:true,failed:false},
      {kind:"text",text:"Test reply",complete:true},
    ]});
    expect(JSON.stringify(progress)).not.toContain("private thought");
    expect(progress.at(-1).steps).toEqual(result.steps);
    const indexPath=join(agent,"studio-conversations.json");
    const index=JSON.parse(await readFile(indexPath,"utf8"));
    const sessionFile=index.sessions["thread:thread-a"];
    expect(sessionFile.startsWith(sessions+"/")).toBe(true);
    await expect(stat(sessionFile)).resolves.toBeTruthy();
    expect(child.calls).toEqual(["new_session","get_state","prompt","get_state","get_last_assistant_text"]);
    expect(child.prompts[0]).toContain(JSON.stringify({active_project:"Studio-LAB.RPP"}));
    expect(child.prompts[0]).toContain("对话不绑定工程，切换工程不会切换对话");
    expect(child.prompts[0].split(JSON.stringify(path))).toHaveLength(2);
    expect(child.prompts[0]).not.toContain("no-file-content");
  });

  it("keeps the current answer and queues the next turn through post-run compaction",async()=>{
    const {host,child}=await startHost({finishPrompt:false});
    const send = event => child.stdout.write(JSON.stringify(event)+"\n");
    const finish = text => {
      send({type:"message_update",assistantMessageEvent:{type:"text_delta",delta:text}});
      send({type:"message_end",message:{role:"assistant",stopReason:"stop",
        content:[{type:"thinking",thinking:"private"},{type:"text",text}]}});
      send({type:"agent_end",willRetry:false});
    };
    const first=streamPrompt(host.promptUrl,{scope:scopes,message:"first"},async()=>{});
    await vi.waitFor(()=>expect(child.prompts).toHaveLength(1));
    finish("写入完成");
    await new Promise(resolve=>setTimeout(resolve,5));
    send({type:"compaction_start"});
    const second=streamPrompt(host.promptUrl,{scope:{...scopes,turn:"turn-b"},message:"second"},async()=>{});
    await new Promise(resolve=>setTimeout(resolve,100));
    expect(child.prompts).toHaveLength(1);
    send({type:"compaction_end",result:{summary:"private"}});
    await expect(first).resolves.toMatchObject({ok:true,text:"写入完成",steps:[
      {kind:"compaction",complete:true,failed:false},{kind:"text",text:"写入完成"}]});
    await vi.waitFor(()=>expect(child.prompts).toHaveLength(2));
    finish("第二轮");
    send({type:"agent_settled"});
    await expect(second).resolves.toMatchObject({ok:true,text:"第二轮"});
    expect(child.calls).not.toContain("get_last_assistant_text");
  });

  it("keeps explicit skill invocation first without losing the project or task",async()=>{
    const {host,child}=await startHost();
    await streamPrompt(host.promptUrl,{scope:scopes,message:"/skill:theme-designer 做一个浅色副本"},async()=>{});
    expect(child.prompts[0]).toMatch(/^\/skill:theme-designer /);
    expect(child.prompts[0]).toContain("Studio-LAB.RPP");
    expect(child.prompts[0]).toContain("做一个浅色副本");
    expect(child.prompts[0]).not.toContain("[Core route hint]");
  });

  it("steers a streaming turn once without aborting or starting a second prompt",async()=>{
    const {host,child}=await startHost({finishPrompt:false});
    const reply=streamPrompt(host.promptUrl,{scope:scopes,message:"first"},async()=>{});
    await vi.waitFor(()=>expect(child.calls).toContain("prompt"),{timeout:4000});
    const item={scope:{...scopes,turn:"turn-b"},message:"修改节奏"};
    const steer=()=>steerPrompt(host.promptUrl,scopes,item);
    for (const field of ["thread","project","turn"]) {
      expect(await steerPrompt(host.promptUrl,{...scopes,[field]:"different"},item)).toMatchObject({ok:false});
    }
    child.streaming=true;
    child.compacting=true;
    expect(await steer()).toMatchObject({ok:false});
    expect(child.calls).not.toContain("steer");
    child.compacting=false;
    expect(await steer()).toMatchObject({ok:true,steered:true});
    expect(await steer()).toMatchObject({ok:true,steered:true});
    expect(child.steer.message).toBe(item.message);
    expect(child.calls.filter(x=>["steer","abort","prompt"].includes(x))).toEqual(["prompt","steer"]);
    await cancelPrompt(host.promptUrl,scopes);
    await reply;
    expect(await steer()).toMatchObject({ok:false});
  });

  it("stops only the active scoped prompt and returns its partial answer",async()=>{
    const {host,child}=await startHost({finishPrompt:false});
    const reply=streamPrompt(host.promptUrl,{scope:scopes,message:"long reply"},async()=>{});
    for(let i=0;i<100&&!child.calls.includes("prompt");i++) await new Promise(resolve=>setTimeout(resolve,5));
    expect(child.calls).toContain("prompt");
    await expect(cancelPrompt(host.promptUrl,scopes)).resolves.toMatchObject({ok:true,cancelled:true});
    await expect(reply).resolves.toMatchObject({ok:false,cancelled:true,text:"回复已停止。"});
    expect(child.calls).not.toContain("clear_queue");
    expect(child.calls).toContain("abort");
  });
  it("can cancel a queued conversation without aborting the active conversation",async()=>{
    const {host,child}=await startHost({finishPrompt:false});
    const first=streamPrompt(host.promptUrl,{scope:scopes,message:"first"},async()=>{});
    for(let i=0;i<100&&!child.calls.includes("prompt");i++) await new Promise(resolve=>setTimeout(resolve,5));
    const secondScope={...scopes,thread:"thread-b",turn:"turn-b"};
    const second=streamPrompt(host.promptUrl,{scope:secondScope,message:"second"},async()=>{});
    await new Promise(resolve=>setTimeout(resolve,10));
    await expect(cancelPrompt(host.promptUrl,secondScope)).resolves.toMatchObject({ok:true,cancelled:true,queued:true});
    await expect(cancelPrompt(host.promptUrl,scopes)).resolves.toMatchObject({ok:true,cancelled:true});
    await expect(first).resolves.toMatchObject({cancelled:true});
    await expect(second).resolves.toMatchObject({cancelled:true});
    expect(child.calls.filter(call=>call==="prompt")).toHaveLength(1);
  });

  it("binds approval cards to their originating turn and clears them on stop", async () => {
    const {host,child} = await startHost({finishPrompt:false});
    const reply = streamPrompt(host.promptUrl,{scope:scopes,message:"edit"},async()=>{});
    for (let i=0; i<100 && !child.calls.includes("prompt"); i++) await new Promise(resolve=>setTimeout(resolve,5));
    child.stdout.write(JSON.stringify({type:"extension_ui_request",id:"edit-1",method:"confirm"})+"\n");
    const pending = async () => (await (await fetch(host.promptUrl.replace(/\/prompt$/, "/permissions/pending"))).json()).pending;
    await vi.waitFor(async () => expect(await pending()).toMatchObject({thread:scopes.thread,turn:scopes.turn}));
    expect(await cancelPrompt(host.promptUrl,scopes)).toMatchObject({cancelled:true});
    expect(await reply).toMatchObject({cancelled:true});
    expect(await pending()).toBeNull();
    expect(child.calls).toContain("extension_ui_response");
  });

  it("surfaces and answers Pi tool approvals through the local panel endpoints",async()=>{
    const {host,child}=await startHost();
    child.stdout.write(JSON.stringify({type:"extension_ui_request",id:"approval-1",method:"confirm",
      title:"允许 Agent 调用工具？",message:"bash\\npwd"})+"\n");
    child.stdout.write(JSON.stringify({type:"extension_ui_request",id:"approval-2",method:"confirm",
      title:"允许第二个调用？",message:"read\\nfile"})+"\n");
    const pendingUrl=host.promptUrl.replace(/\/prompt$/,"/permissions/pending");
    let pending;
    for(let i=0;i<100;i++) {
      pending=await (await fetch(pendingUrl)).json();
      if(pending.pending) break;
      await new Promise(resolve=>setTimeout(resolve,5));
    }
    expect(pending).toMatchObject({ok:true,pending:{id:"approval-1",title:"允许 Agent 调用工具？"},
      queue:[{id:"approval-1"},{id:"approval-2"}]});
    const response=await fetch(host.promptUrl.replace(/\/prompt$/,"/permissions/respond"),{
      method:"POST",headers:{"content-type":"application/json"},
      body:JSON.stringify({id:"approval-1",confirmed:false}),
    });
    expect(await response.json()).toMatchObject({ok:true,responded:true});
    for(let i=0;i<100&&!child.calls.filter(call=>call==="extension_ui_response").length;i++) await new Promise(resolve=>setTimeout(resolve,5));
    const secondResponse=await fetch(host.promptUrl.replace(/\/prompt$/,"/permissions/respond"),{
      method:"POST",headers:{"content-type":"application/json"},
      body:JSON.stringify({id:"approval-2",confirmed:true}),
    });
    expect(await secondResponse.json()).toMatchObject({ok:true,responded:true});
    expect(child.stdin).toBeTruthy();
    expect(child.calls).toContain("extension_ui_response");
  });
});
