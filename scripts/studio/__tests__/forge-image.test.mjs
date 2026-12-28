import { expect, it } from "vitest";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { preferences } from "../lib/agent-seam/preferences.mjs";
import { makeArtwork } from "../../../packages/pi-extension-openreaper/forge-image.mjs";
import { findFfmpeg } from "../../../packages/pi-extension-openreaper/media-frames.mjs";

it.skipIf(!findFfmpeg())("keeps image credentials private, crops generated artwork and edits it offline", async () => {
  const agentDir = await mkdtemp(join(tmpdir(),"forge-test-"));
  const run = request => preferences(agentDir,request,join(agentDir,"private"));
  const opts = {agentDir,folder:join(agentDir,"art")};
  const calls = [];
  const server = createServer(async (req,res) => {
    let body="";
    for await (const chunk of req) body+=chunk;
    calls.push([req.url,req.headers.authorization,JSON.parse(body)]);
    res.end(JSON.stringify({data:[{b64_json:"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="}]}));
  });
  try {
    server.listen(0,"127.0.0.1");
    await once(server,"listening");
    const baseUrl="http://127.0.0.1:"+server.address().port+"/v1";
    const config={action:"image",baseUrl,model:"demo-image"};
    const saved=await run({...config,apiKey:"image-test-only"});
    expect(saved.image.configured).toBe(true);
    expect(JSON.stringify([saved,await run({action:"load"})])).not.toContain("image-test-only");
    expect((await stat(join(agentDir,"forge-image.json"))).mode & 0o077).toBe(0);
    expect((await run({...config,baseUrl:"https://other.invalid/v1"})).ok).toBe(false);
    const provider={action:"provider",provider:"shared",create:true,api:"openai-responses",
      baseUrl,models:[{id:"chat-model"}],apiKey:"shared-test-key"};
    expect((await run(provider)).ok).toBe(true);
    expect((await run({action:"image",provider:"shared",model:"demo-image",baseUrl:"https://other.invalid"})).image)
      .toMatchObject({configured:true,provider:"shared",model:"demo-image",baseUrl,custom:{baseUrl,model:"demo-image"}});
    const restored = await run({...config,model:"custom-art"});
    expect(restored.providers.find(p=>p.id==="shared").imageModel).toBe("demo-image");
    expect(restored.image.model).toBe("custom-art");
    const switched = await run({action:"image",provider:"shared",model:"demo-image"});
    expect(switched.image.custom.model).toBe("custom-art");
    expect(JSON.stringify(switched)).not.toContain("image-test-only");
    expect(await readFile(join(agentDir,"forge-image.json"),"utf8")).not.toContain("shared-test-key");
    expect((await run({...provider,create:false,apiKey:"rotated-key"})).ok).toBe(true);
    const a=await makeArtwork({action:"generate",prompt:"orbit",preview:true},undefined,opts);
    expect(a.preview.startsWith("/9j/")).toBe(true);
    expect((await run({action:"image",clear:true})).image.configured).toBe(false);
    const b=await makeArtwork({action:"edit",artwork:a.artwork,fit:"contain",flip:true,width:640,height:360,saturation:0},undefined,opts);
    expect(b.artwork).not.toBe(a.artwork);
    expect(calls).toEqual([["/v1/images/generations","Bearer rotated-key",{model:"demo-image",n:1,prompt:"orbit",size:"1536x1024"}]]);
    await expect(makeArtwork({action:"generate",prompt:"x"},undefined,opts)).rejects.toThrow("配置");
    await expect(makeArtwork({action:"edit",artwork:"../other"},undefined,opts)).rejects.toThrow("图片");
  } finally {
    server.close();
    await rm(agentDir,{recursive:true,force:true});
  }
});
