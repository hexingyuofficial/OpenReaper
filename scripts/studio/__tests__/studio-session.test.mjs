import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, rm, readFile, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { preferences } from "../lib/agent-seam/preferences.mjs";
import { presets } from "../lib/agent-seam/presets.mjs";
import { conversationScope, createConversations } from "../lib/agent-seam/conversations.mjs";
import { cancelPrompt, streamPrompt } from "../lib/agent-seam/stream.mjs";
import { proposeEdit } from "../../../packages/pi-extension-openreaper/tools.mjs";

let dir;
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "studio-test-")); });
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await rm(dir, { recursive: true, force: true });
});

describe("private Studio configuration", () => {
  const update = {
    action: "provider", create: true, provider: "company", baseUrl: "https://gateway.invalid/v1",
    api: "openai-completions", apiKey: "sample-credential", models: [{id:"alpha", reasoning:true}, {id:"beta"}],
  };
  const run = args => preferences(dir,args,join(dir,"private"));
  it("saves General and Forge independently before configuring a chat provider", async () => {
    const file = join(dir,"settings.json");
    await writeFile(file, JSON.stringify({ unrelated: 42 }));
    expect(await run({action:"load"})).toMatchObject({chatFontSize:14, language:"zh-CN", busyMode:"queue", forgeSavePolicy:"ask"});
    const general = {permissionMode:"workspace", language:"en", chatFontSize:17, busyMode:"interrupt"};
    expect((await run({action:"general", ...general})).ok).toBe(true);
    expect((await run({action:"forge", forgeSavePolicy:"skip"})).ok).toBe(true);
    expect((await run({action:"general", ...general, chatFontSize:100})).ok).toBe(false);
    expect((await run({action:"forge", forgeSavePolicy:"invalid"})).ok).toBe(false);
    expect(await run({action:"load"})).toMatchObject({...general, forgeSavePolicy:"skip", providers:[]});
    expect(JSON.parse(await readFile(file, "utf8")).unrelated).toBe(42);
  });
  it("keeps an independent image key tied to the saved catalog address", async () => {
    const baseUrl = "https://images.invalid/v1";
    const fetch = vi.fn(async () => Response.json({data:[{id:"art"}]}));
    vi.stubGlobal("fetch",fetch);
    await run({action:"image", baseUrl, apiKey:"image-key", model:"art"});
    expect((await run({action:"image_catalog", baseUrl:update.baseUrl})).ok).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
    expect(await run({action:"image_catalog", baseUrl})).toEqual({ok:true, catalog:["art"]});
    expect(fetch.mock.calls[0][0]).toBe(baseUrl + "/models");
  });
  it("opens only the installed workspace instructions and real skill files", async () => {
    const file = join(dir, "skills", "studio", "SKILL.md"), open = vi.fn();
    await mkdir(join(dir, "skills", "studio"), {recursive:true});
    await writeFile(file, "Example");
    await writeFile(join(dir, "AGENTS.md"), "Studio instructions");
    await symlink(join(dir, "skills", "studio"), join(dir, "skills", "linked"), "junction");
    expect((await presets(dir)).presets).toEqual({hasAgents:true, hasSkills:true, names:["studio"]});
    for (const target of ["agents","skills","skill:studio","skill:linked","../AGENTS.md"]) await presets(dir, target, open);
    expect(open.mock.calls).toEqual([[join(dir,"AGENTS.md"),false], [join(dir,"skills"),true], [file,false]]);
  });
  it("diagnoses the saved model rather than the first model without forwarding project data", async () => {
    await run(update);
    await writeFile(join(dir,"settings.json"),JSON.stringify({defaultProvider:"company",defaultModel:"beta"}));
    const fetch = vi.fn(async () => Response.json({choices:[{message:{content:"OK"}}]}));
    vi.stubGlobal("fetch",fetch);
    const result = await run({action:"diagnose",scope:{name:"private.rpp"}});
    expect(result).toMatchObject({ok:true,tested:true});
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toMatchObject({model:"beta",messages:[{role:"user",content:"只回复 OK。"}]});
    expect(fetch.mock.calls[0][1].body).not.toContain("private.rpp");
    expect(JSON.stringify(result)).not.toContain(update.apiKey);
  });
  it("keeps Computer Use enabled by default and persists the explicit off switch", async () => {
    expect((await run({action:"load"})).computerUseEnabled).toBe(true);
    expect((await run({action:"computer_use",enabled:false})).computerUseEnabled).toBe(false);
    expect((await run({action:"computer_use",enabled:true})).computerUseEnabled).toBe(true);
  });
  it("creates private files, keeps secrets out of responses and preserves model metadata", async () => {
    expect((await run({action:"load"})).providers).toEqual([]);
    const result=await run(update);
    expect(result.providers[0].configured).toBe(true);
    expect(JSON.stringify(result)).not.toContain(update.apiKey);
    const file=join(dir,"models.json");
    if (process.platform!=="win32") {
      expect((await stat(file)).mode & 0o777).toBe(0o600);
      expect((await stat(join(dir,"private"))).mode & 0o777).toBe(0o700);
    }
    const cfg=JSON.parse(await readFile(file,"utf8"));
    cfg.providers.company.models[0].contextWindow=32000;
    await writeFile(file,JSON.stringify(cfg));
    await run({...update,create:false,apiKey:""});
    const p=JSON.parse(await readFile(file,"utf8")).providers.company;
    expect(p.apiKey).toBe(update.apiKey);
    expect(p.models[0].contextWindow).toBe(32000);
    const saved=await run({...update,create:false,apiKey:"new-test-credential"});
    expect(saved.restart).toBe(true);
    expect(JSON.stringify(saved)).not.toContain("new-test-credential");
    expect(JSON.parse(await readFile(file,"utf8")).providers.company.apiKey).toBe("new-test-credential");
  });
  it("rejects unsafe credentials and prevents reusing a key on another endpoint", async () => {
    const fetch=vi.fn();
    vi.stubGlobal("fetch",fetch);
    expect((await run({...update,apiKey:"!command"})).ok).toBe(false);
    expect((await run({...update,baseUrl:"http://gateway.invalid"})).ok).toBe(false);
    await run(update);
    expect((await run(update)).ok).toBe(false);
    for (const action of ["catalog","provider"]) {
      expect((await run({...update,action,create:false,apiKey:"",baseUrl:"https://other.invalid"})).ok).toBe(false);
    }
    expect(fetch).not.toHaveBeenCalled();
  });
  it("removes an unused provider but protects the active chat and listening providers", async () => {
    await run(update);
    await run({...update,provider:"spare",create:true,baseUrl:"https://spare.invalid/v1"});
    expect(await run({action:"remove_provider",provider:"company"})).toMatchObject({ok:false});
    expect(await run({action:"remove_provider",provider:"spare"})).toMatchObject({ok:true,restart:true});
    expect((await run({action:"load"})).providers.map(p=>p.id)).toEqual(["company"]);
    await run({action:"save",provider:"company",model:"beta",level:"off",audio:{provider:"company",model:"beta"}});
    expect(await run({action:"remove_provider",provider:"company"})).toMatchObject({ok:false});
  });
  it("defaults to full access and persists explicit permission choices", async () => {
    expect((await run({action:"load"})).permissionMode).toBe("full");
    expect((await run({action:"permission",permissionMode:"workspace"})).permissionMode).toBe("workspace");
    expect((await run({action:"permission",permissionMode:"ask"})).permissionMode).toBe("ask");
    expect((await run({action:"permission",permissionMode:"invalid"})).ok).toBe(false);
    expect((await run({action:"load"})).permissionMode).toBe("ask");
  });
  it("filters discovered model IDs, forbids redirects and validates reasoning", async () => {
    const fetch=vi.fn(async () => Response.json({data:[{id:"one"},{id:"one"},{id:"\n"}]}));
    vi.stubGlobal("fetch",fetch);
    await run(update);
    expect((await run({...update,action:"catalog",create:false,apiKey:""})).catalog).toEqual(["one"]);
    expect(fetch.mock.calls[0][1].redirect).toBe("error");
    const prefs={action:"save",provider:"company",level:"medium"};
    expect((await run({...prefs,model:"beta"})).ok).toBe(false);
    expect(await run({...prefs,model:"alpha",permissionMode:"ask"})).toMatchObject({level:"medium",permissionMode:"ask"});
    expect((await run({...prefs,model:"alpha",level:"low",permissionMode:"invalid"})).ok).toBe(false);
    expect(await run({action:"load"})).toMatchObject({level:"medium",permissionMode:"ask"});
  });
  it("raises models that reject none/off to their minimum reasoning level", async () => {
    const astra = { ...update, models: [{ id: "gpt-6.3-astra" }] };
    expect(await run(astra)).toMatchObject({ level: "low", model: "gpt-6.3-astra" });
    expect(await run({ action: "save", provider: "company", model: "gpt-6.3-astra", level: "off" }))
      .toMatchObject({ level: "low" });
    expect(JSON.parse(await readFile(join(dir, "settings.json"), "utf8")).defaultThinkingLevel).toBe("low");
  });
  it("discovers native Gemini models with the Google API key header", async () => {
    const fetch=vi.fn(async () => Response.json({models:[
      {name:"models/gemini-3.8-flash"}, {name:"models/gemini-3.8-flash"}, {name:"models/invalid model"},
    ]}));
    vi.stubGlobal("fetch",fetch);
    const gemini={...update,provider:"gemini-test",baseUrl:"https://gemini.invalid/v1beta",
      api:"google-generative-ai",models:[{id:"gemini-3.8-flash"}]};
    const result=await run({...gemini,action:"catalog"});
    expect(result.catalog).toEqual(["gemini-3.8-flash"]);
    expect(fetch.mock.calls[0][0]).toBe("https://gemini.invalid/v1beta/models");
    expect(fetch.mock.calls[0][1].headers).toEqual({"x-goog-api-key":"sample-credential"});
    expect((await run(gemini)).providers[0].api).toBe("google-generative-ai");
  });
});

describe("global Agent chats with per-turn project scope", () => {
  const a={project:"A",thread:"first",turn:"t1"};
  it("rejects invalid scope and keeps the project display name on one line", () => {
    expect(() => conversationScope({...a,thread:"../B"})).toThrow();
    expect(conversationScope({...a,name:"test\nfile"}).name).toBe("test file");
  });
  it("keeps one Pi chat across project switches and cleans up the current project scope", async () => {
    const file=join(dir,"scope");
    let n=0, sessionFile;
    const client={sendCommand: async cmd => {
      if (cmd.type==="new_session") sessionFile="session-"+(++n);
      if (cmd.type==="switch_session") sessionFile=cmd.sessionPath;
      return { success:true,data:{sessionFile} };
    }};
    const run=createConversations(client,dir,file);
    const request=async () => ({sessionFile,scope:JSON.parse(await readFile(file,"utf8"))});
    expect((await run(a,request)).sessionFile).toBe("session-1");
    const switched=await run({...a,project:"B",name:"工程 B"},request);
    expect(switched.sessionFile).toBe("session-1");
    expect(switched.scope).toMatchObject({project:"B",name:"工程 B",thread:"first"});
    expect((await run({...a,thread:"second"},request)).sessionFile).toBe("session-2");
    expect((await run(a,request)).sessionFile).toBe("session-1");
    await expect(run(a,async()=>{ throw Error("offline"); })).rejects.toThrow("offline");
    await expect(stat(file)).rejects.toMatchObject({code:"ENOENT"});
  });
  it("sets the lowest supported reasoning level when the saved Astra preference is off", async () => {
    const scopeFile = join(dir, "scope"), calls = [];
    await writeFile(join(dir, "settings.json"), JSON.stringify({ defaultProvider: "suixiang",
      defaultModel: "gpt-6.3-astra", defaultThinkingLevel: "off" }));
    const client = { sendCommand: async command => {
      calls.push(command);
      if (command.type === "new_session") return { success: true, data: { sessionFile: "astra-session" } };
      if (command.type === "get_state") return { success: true, data: { sessionFile: "astra-session",
        model: { id: "gpt-6.3-astra", provider: "suixiang" }, thinkingLevel: "off" } };
      return { success: true, data: {} };
    } };
    const run = createConversations(client, dir, scopeFile);
    await run(a, async () => ({ ok: true }));
    expect(calls).toContainEqual({ type: "set_thinking_level", level: "low" });
  });
  it("resumes global chat sessions across a Studio RPC restart", async () => {
    const file=join(dir,"scope"), calls=[];
    let sessionFile, sessionNumber=0;
    const client={sendCommand: async cmd => {
      calls.push(cmd.type);
      if (cmd.type==="new_session") sessionFile=`session-${++sessionNumber}`;
      if (cmd.type==="switch_session") sessionFile=cmd.sessionPath;
      return { success:true,data:{sessionFile} };
    }};
    const first=createConversations(client,dir,file);
    await first(a,async()=>({ok:true}));
    await first({...a,project:"B",name:"工程 B"},async()=>({ok:true}));
    await first({...a,thread:"second"},async()=>({ok:true}));
    const second=createConversations(client,dir,file);
    const reply=await second(a,async()=>({sessionFile}));
    expect(reply.sessionFile).toBe("session-1");
    expect(calls).toEqual([
      "new_session","get_state","new_session","get_state","switch_session","get_state",
    ]);
    const index=JSON.parse(await readFile(join(dir,"studio-conversations.json"),"utf8"));
    expect(index.sessions["thread:first"]).toBe("session-1");
    expect(index.sessions["thread:second"]).toBe("session-2");
  });
  it("migrates a stored project/thread Pi session to the global chat key", async () => {
    const indexPath=join(dir,"studio-conversations.json"),calls=[];
    await writeFile(indexPath,JSON.stringify({version:1,sessions:{"A/first":"legacy-session"}}));
    let sessionFile;
    const client={sendCommand:async cmd=>{
      calls.push(cmd.type);
      if(cmd.type==="switch_session") sessionFile=cmd.sessionPath;
      return {success:true,data:{sessionFile}};
    }};
    const run=createConversations(client,dir,join(dir,"scope"));
    await expect(run(a,async()=>({sessionFile}))).resolves.toMatchObject({sessionFile:"legacy-session"});
    expect(calls).toEqual(["switch_session","get_state"]);
    const index=JSON.parse(await readFile(indexPath,"utf8"));
    expect(index.sessions).toEqual({"thread:first":"legacy-session"});
  });
  it("permits only one bounded proposal tied to the active turn", async () => {
    const file=join(dir,"scope");
    vi.stubEnv("OPENREAPER_STUDIO_SCOPE_FILE",file);
    const edit={operation:"track_gain_db",value:-3};
    const run=createConversations({sendCommand:async()=>({success:true,data:{sessionFile:"s"}})},dir,file);
    const reply=await run(a,async()=>{
      expect((await proposeEdit("",{...edit,value:999})).details.isError).toBe(true);
      expect((await proposeEdit("",edit)).details.isError).toBeUndefined();
      expect((await proposeEdit("",edit)).details.isError).toBe(true);
      return {ok:true};
    });
    expect(reply.edit).toEqual({...edit,turn:a.turn});
    await expect(stat(file+".edit")).rejects.toMatchObject({code:"ENOENT"});
  });
  it("accepts a bounded selected-item pitch proposal and rejects an unsafe range", async () => {
    const file=join(dir,"pitch-scope");
    await writeFile(file,JSON.stringify(a));
    vi.stubEnv("OPENREAPER_STUDIO_SCOPE_FILE",file);
    expect((await proposeEdit("",{operation:"item_pitch",value:-12})).details.isError).toBeUndefined();
    expect(JSON.parse(await readFile(file+".edit","utf8"))).toMatchObject({turn:a.turn,operation:"item_pitch",value:-12});
    expect((await proposeEdit("",{operation:"item_pitch",value:25})).details.isError).toBe(true);
  });
  it("decodes split UTF-8 and requires a complete final response", async () => {
    const url="http://127.0.0.1:1/prompt";
    const payload={scope:a,message:"你好"};
    const body=Buffer.from('{"type":"delta","text":"混音"}\n{"type":"done","ok":true,"text":"# 混音"}\n');
    vi.stubGlobal("fetch",async()=>new Response(new ReadableStream({start(controller){
      for (const b of body) controller.enqueue(Uint8Array.of(b));
      controller.close();
    }})));
    const progress=vi.fn();
    expect((await streamPrompt(url,payload,progress)).text).toBe("# 混音");
    expect(progress).toHaveBeenCalledWith({turn:"t1",text:"混音",steps:[]});
    vi.stubGlobal("fetch",async()=>new Response('{"type":"start"}\n'));
    await expect(streamPrompt(url,payload,progress)).rejects.toThrow("final response");
    vi.stubGlobal("fetch",async()=>new Response('{"type":"error","code":"MODEL_STREAM_INTERRUPTED","text":"流已中断"}\n'));
    await expect(streamPrompt(url,payload,progress)).resolves.toMatchObject({ok:false,code:"MODEL_STREAM_INTERRUPTED"});
  });
  it("preserves a long streamed answer and recognizes an explicit cancellation event", async () => {
    const url="http://127.0.0.1:1/prompt", full="混音建议".repeat(5000);
    const wire=Buffer.from(JSON.stringify({type:"done",ok:true,text:full})+"\n");
    vi.stubGlobal("fetch",async()=>new Response(new ReadableStream({start(controller){
      for(let i=0;i<wire.length;i+=37) controller.enqueue(wire.subarray(i,i+37));
      controller.close();
    }})));
    await expect(streamPrompt(url,{scope:a,message:"long"},async()=>{})).resolves.toMatchObject({text:full});
    vi.stubGlobal("fetch",async()=>new Response('{"type":"cancelled","ok":false,"cancelled":true,"text":"回复已停止。"}\n'));
    await expect(streamPrompt(url,{scope:a,message:"stop"},async()=>{})).resolves.toMatchObject({
      ok:false,cancelled:true,text:"回复已停止。",
    });
  });
  it("sends cancel controls only to the loopback conversation endpoint", async () => {
    const fetch=vi.fn(async()=>Response.json({ok:true,cancelled:true}));
    vi.stubGlobal("fetch",fetch);
    await expect(cancelPrompt("http://127.0.0.1:44/prompt",a)).resolves.toMatchObject({ok:true});
    expect(fetch.mock.calls.map(([url])=>url)).toEqual([
      "http://127.0.0.1:44/cancel",
    ]);
    await expect(cancelPrompt("http://example.com/prompt",a)).resolves.toMatchObject({ok:false});
  });
});
