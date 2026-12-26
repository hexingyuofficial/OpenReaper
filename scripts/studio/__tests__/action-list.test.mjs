import { expect, it } from "vitest";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { actionRequest } from "../../../packages/pi-extension-openreaper/action-list.mjs";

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
