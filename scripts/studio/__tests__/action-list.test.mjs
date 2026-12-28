import { expect, it } from "vitest";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { actionRequest, midiExtent, midiImport } from "../../../packages/pi-extension-openreaper/action-list.mjs";

it("binds dispatch to the active conversation, rejects overlap and removes cancelled commands", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "studio-actions-"));
  const scopeFile = path.join(dir,"scope");
  const scope = { project:"project_a", thread:"chat", turn:"turn_a" };
  const controller = new AbortController();
  const run = command => actionRequest("run",{command},controller.signal,{dir,scopeFile});
  try {
    await writeFile(scopeFile,JSON.stringify(scope));
    expect((await run("Go to start of project")).isError).toBe(true);
    const pending = run("_SWS_TEST");
    const request = path.join(dir,"action-turn_a.json");
    await expect.poll(async () => readFile(request,"utf8").then(JSON.parse).catch(()=>null))
      .toMatchObject({...scope,command:"_SWS_TEST",section:"main"});
    expect((await run(40042)).isError).toBe(true);
    expect(JSON.parse(await readFile(request,"utf8")).command).toBe("_SWS_TEST");
    controller.abort();
    expect((await pending).isError).toBe(true);
    expect(await readdir(dir)).toEqual(["scope"]);
  } finally {
    controller.abort();
    await rm(dir,{recursive:true,force:true});
  }
});

it("counts running status, zero velocity offs, expression and the silent tail of an SMF", async () => {
  const events=[0,144,60,110,120,60,0,0,176,11,64,0,1,100,0,224,0,64,0,208,64,0x8e,8,255,47,0];
  const data=Buffer.from([...Buffer.from("MThd"),0,0,0,6,0,0,0,1,1,224,...Buffer.from("MTrk"),0,0,0,events.length,...events]);
  expect(midiExtent(data)).toEqual({notes:1,expression:4,duration:4});
  expect(()=>midiExtent(data.subarray(0,-1))).toThrow();
  const dir=await mkdtemp(path.join(tmpdir(),"studio-midi-"));
  const file=path.join(dir,"fixture.mid"),scopeFile=path.join(dir,"scope");
  const refs={source_file_ref:"file:path:"+file,track_ref:"track:guid:{AAAA}"};
  const args={id:"template.media.import_file_to_track",refs};
  const controller=new AbortController();
  try {
    await writeFile(scopeFile,JSON.stringify({turn:"m",thread:"test",project:"current"}));
    await writeFile(file,data);
    const send=input=>midiImport({...args,input},controller.signal,{dir,scopeFile});
    expect((await send({dry_run:true})).isError).toBe(true);
    expect(await midiImport({...args,refs:{...refs,source_file_ref:"file:path:/track.wav"}})).toBeNull();
    const pending=send({position_seconds:1.5});
    const request=path.join(dir,"action-m.json");
    await expect.poll(()=>readFile(request,"utf8").then(JSON.parse).catch(()=>null))
      .toMatchObject({operation:"midi",midi:{rows:[{notes:1,expression:4,position:1.5,duration:4}]}});
    controller.abort();
    expect((await pending).isError).toBe(true);
    expect(await readdir(dir)).not.toContain("action-m.json");
  } finally {
    controller.abort();
    await rm(dir,{recursive:true,force:true});
  }
});
