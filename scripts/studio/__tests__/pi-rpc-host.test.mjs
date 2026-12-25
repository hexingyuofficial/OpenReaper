import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { describePromptFailure, startPiRpcHost } from "../lib/agent-seam/pi-rpc-host.mjs";
import { cancelPrompt, streamPrompt } from "../lib/agent-seam/stream.mjs";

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

function fakePi(sessionDir, { finishPrompt = true } = {}) {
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
        } else if(command.type==="get_state") respond(command,{sessionFile:child.sessionFile,model:null});
        else if(command.type==="prompt") {
          child.prompts.push(command.message);
          respond(command);
          if(finishPrompt) {
            child.stdout.write(JSON.stringify({type:"message_update",assistantMessageEvent:{type:"text_delta",delta:"Test reply"}})+"\n");
            child.stdout.write(JSON.stringify({type:"message_end",message:{role:"assistant",stopReason:"stop"}})+"\n");
            child.stdout.write(JSON.stringify({type:"agent_end",willRetry:false})+"\n");
          }
        } else if(command.type==="get_last_assistant_text") respond(command,{text:"Test reply"});
        else if(command.type==="abort") {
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
  it("streams a reply and persists the private Pi session mapping",async()=>{
    const {host,child,agent,sessions}=await startHost();
    const path=join(sessions,'测试 #1.wav');
    const file={kind:"file",label:"测试 #1.wav",data:{path,bytes:"no-file-content"}};
    await expect(streamPrompt(host.promptUrl,{scope:scopes,message:"hello",chips:[file,file]},async()=>{}))
      .resolves.toMatchObject({ok:true,text:"Test reply",mode:"http_rpc"});
    const indexPath=join(agent,"studio-conversations.json");
    const index=JSON.parse(await readFile(indexPath,"utf8"));
    const sessionFile=index.sessions["thread:thread-a"];
    expect(sessionFile.startsWith(sessions+"/")).toBe(true);
    await expect(stat(sessionFile)).resolves.toBeTruthy();
    expect(child.calls).toEqual(["new_session","get_state","prompt","get_last_assistant_text"]);
    expect(child.prompts[0]).toContain(JSON.stringify({project:"Studio-LAB.RPP",window:"project-a",conversation:"thread-a"}));
    expect(child.prompts[0]).toContain("切换工程不会切换这条对话");
    expect(child.prompts[0].split(JSON.stringify(path))).toHaveLength(2);
    expect(child.prompts[0]).not.toContain("no-file-content");
  });

  it("stops only the active scoped prompt and returns its partial answer",async()=>{
    const {host,child}=await startHost({finishPrompt:false});
    const reply=streamPrompt(host.promptUrl,{scope:scopes,message:"long reply"},async()=>{});
    for(let i=0;i<100&&!child.calls.includes("prompt");i++) await new Promise(resolve=>setTimeout(resolve,5));
    expect(child.calls).toContain("prompt");
    await expect(cancelPrompt(host.promptUrl,scopes)).resolves.toMatchObject({ok:true,cancelled:true});
    await expect(reply).resolves.toMatchObject({ok:false,cancelled:true,text:"回复已停止。"});
    expect(child.calls).toContain("clear_queue");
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
});
