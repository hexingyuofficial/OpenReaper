import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { preferences } from "../lib/agent-seam/preferences.mjs";
import { conversationScope, createConversations } from "../lib/agent-seam/conversations.mjs";
import { streamPrompt } from "../lib/agent-seam/stream.mjs";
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
  it("filters discovered model IDs, forbids redirects and validates reasoning", async () => {
    const fetch=vi.fn(async () => Response.json({data:[{id:"one"},{id:"one"},{id:"\n"}]}));
    vi.stubGlobal("fetch",fetch);
    await run(update);
    expect((await run({...update,action:"catalog",create:false,apiKey:""})).catalog).toEqual(["one"]);
    expect(fetch.mock.calls[0][1].redirect).toBe("error");
    const prefs={action:"save",provider:"company",level:"medium"};
    expect((await run({...prefs,model:"beta"})).ok).toBe(false);
    expect((await run({...prefs,model:"alpha"})).level).toBe("medium");
  });
});

describe("project and tab isolation", () => {
  const a={project:"A",thread:"first",turn:"t1"};
  it("rejects invalid scope and keeps the project display name on one line", () => {
    expect(() => conversationScope({...a,thread:"../B"})).toThrow();
    expect(conversationScope({...a,name:"test\nfile"}).name).toBe("test file");
  });
  it("resumes only the exact pair and cleans up scope on errors", async () => {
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
    expect((await run({...a,project:"B"},request)).sessionFile).toBe("session-2");
    expect((await run({...a,thread:"second"},request)).sessionFile).toBe("session-3");
    expect((await run(a,request)).sessionFile).toBe("session-1");
    await expect(run(a,async()=>{ throw Error("offline"); })).rejects.toThrow("offline");
    await expect(stat(file)).rejects.toMatchObject({code:"ENOENT"});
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
    expect(progress).toHaveBeenCalledWith({turn:"t1",text:"混音"});
    vi.stubGlobal("fetch",async()=>new Response('{"type":"start"}\n'));
    await expect(streamPrompt(url,payload,progress)).rejects.toThrow("final response");
  });
});
