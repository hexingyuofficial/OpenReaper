import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { findFfmpeg } from "./media-frames.mjs";
import { modelBaseUrl, modelCredential } from "./model-protocol.mjs";

const maxBytes = 16 * 1024 * 1024;
const idPattern = /^[a-f0-9]{32}$/;
const assets = path.join(os.homedir(), ".openreaper/studio/private/forge-art");

async function generate(prompt, agentDir, signal) {
  if (typeof prompt !== "string" || !prompt.trim() || prompt.length > 4000) throw Error("请提供画面描述。");
  const config = await readFile(path.join(agentDir, "forge-image.json"), "utf8")
    .then(JSON.parse, () => ({}));
  const { baseUrl, model, provider } = config;
  let apiKey = config.apiKey;
  if (provider) {
    const {providers} = JSON.parse(await readFile(path.join(agentDir,"models.json"),"utf8"));
    const p = providers?.[provider];
    if (!p || modelBaseUrl(p.baseUrl,p.api)!==baseUrl || p.api==="google-generative-ai")
      throw Error("生图提供商或地址已变化，请重新保存生图配置。");
    apiKey = modelCredential(p.apiKey);
  }
  if (!apiKey || !model || modelBaseUrl(baseUrl) !== baseUrl) throw Error("请在设置 → 模型 → 生图选择提供商或配置独立 API。");
  const timeout = AbortSignal.timeout(210000);
  const response = await fetch(baseUrl + "/images/generations", {
    method: "POST", redirect: "error", signal: signal ? AbortSignal.any([signal,timeout]) : timeout,
    headers: { Authorization: "Bearer " + apiKey, "Content-Type": "application/json" },
    body: JSON.stringify({ model, prompt, n: 1, size: "1536x1024" }),
  });
  if (!response.ok) {
    await response.body?.cancel();
    const reason = ({401:"检查密钥",403:"检查权限",404:"检查 API 地址和模型",429:"检查额度或请求频率"})[response.status];
    throw Error("生图服务 HTTP " + response.status + " · " + (reason || "请检查上游服务"));
  }
  const chunks = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.length;
    if (length > 24 * 1024 * 1024) throw Error("生图响应过大。");
    chunks.push(chunk);
  }
  const encoded = JSON.parse(Buffer.concat(chunks).toString()).data?.[0]?.b64_json;
  if (typeof encoded !== "string") throw Error("服务商没有返回 data[0].b64_json，请使用兼容的图片接口。");
  return Buffer.from(encoded, "base64");
}

async function source(args, folder, scopeFile, cwd) {
  if (idPattern.test(args.artwork || "")) {
    return Buffer.from(await readFile(path.join(folder, args.artwork + ".b64"), "ascii"), "base64");
  }
  if (!args.file) throw Error("需要图片 ID、本轮图片附件或工作区图片。");
  const file = await realpath(path.resolve(cwd,args.file));
  const root = await realpath(cwd);
  if (!file.startsWith(root + path.sep)) {
    const scope = JSON.parse(await readFile(scopeFile, "utf8"));
    const allowed = await Promise.all((scope.attachments || []).map(p => realpath(p).catch(()=>null)));
    if (!allowed.includes(file)) throw Error("仅可处理本轮附件或工作区图片。");
  }
  const info = await stat(file);
  if (!info.isFile() || info.size > maxBytes) throw Error("需要 16 MB 以内的图片。");
  return readFile(file);
}

function render(ffmpeg, input, filter, signal) {
  const format = input.subarray(0,8).toString("hex")==="89504e470d0a1a0a" ? "png_pipe" :
    input[0]===255 && input[1]===216 ? "jpeg_pipe" :
    input.toString("ascii",8,12)==="WEBP" ? "webp_pipe" : null;
  if (!format || input.length>maxBytes) throw Error("仅支持 16 MB 以内的 PNG、JPEG 或 WebP。");
  return new Promise((resolve,reject) => {
    const child = execFile(ffmpeg, ["-v","error","-max_pixels","33554432","-f",format,"-i","pipe:0",
      "-vf",filter,"-frames:v","1","-c:v","mjpeg","-q:v","3","-f","image2pipe","pipe:1"],
      { encoding:"buffer", timeout:15000, signal, maxBuffer:1500000 }, (error,out) => {
        if (error || !out.length) reject(Error("图片处理失败，请检查图片格式或缩小尺寸。"));
        else resolve(out.toString("base64"));
      });
    child.stdin.on("error",()=>{}); // Early decoder exit is reported by execFile.
    child.stdin.end(input);
  });
}

const dimension = { type:"integer", minimum:64, maximum:2048 };
const tone = { type:"number", minimum:0, maximum:2 };
const properties = {
  action:{type:"string",enum:["generate","edit"]}, prompt:{type:"string",maxLength:4000},
  file:{type:"string"}, artwork:{type:"string",pattern:idPattern.source},
  width:dimension,height:dimension,fit:{type:"string",enum:["cover","contain"]},
  brightness:{type:"number",minimum:-1,maximum:1},contrast:tone,saturation:tone,
  flip:{type:"boolean"},preview:{type:"boolean"},
};
export async function makeArtwork(args, signal, {
  folder=assets, agentDir=process.env.PI_CODING_AGENT_DIR, scopeFile=process.env.OPENREAPER_STUDIO_SCOPE_FILE,
  cwd=process.cwd(), ffmpeg=findFfmpeg(),
}={}) {
  if (!ffmpeg) throw Error("找不到 FFmpeg。");
  for (const [k,p] of Object.entries(properties)) {
    const v=args[k];
    if (v===undefined || p.minimum===undefined) continue;
    if (!Number.isFinite(v) || v<p.minimum || v>p.maximum || (p.type==="integer" && !Number.isInteger(v))) throw Error("图片参数超出范围：" + k);
  }
  const { width=1440,height=380,brightness=0,contrast=1,saturation=1 }=args;
  const size=width+":"+height;
  const filter = (args.fit==="contain"
    ? "scale="+size+":force_original_aspect_ratio=decrease,pad="+size+":(ow-iw)/2:(oh-ih)/2"
    : "scale="+size+":force_original_aspect_ratio=increase,crop="+size) +
    (args.flip?",hflip":"") + ",eq=brightness="+brightness+":contrast="+contrast+":saturation="+saturation;
  const input = args.action==="generate" ? await generate(args.prompt,agentDir,signal) : await source(args,folder,scopeFile,cwd);
  const data = await render(ffmpeg,input,filter,signal);
  const artwork=randomUUID().replaceAll("-","");
  await mkdir(folder,{recursive:true,mode:0o700});
  await writeFile(path.join(folder,artwork+".b64"),data,{mode:0o600,flag:"wx"});
  return { artwork,width,height,preview:args.preview ? data : undefined };
}

export function registerImage(pi) {
  pi.registerTool({
    name:"openreaper_image",label:"Forge · 图片工坊",
    description:"Generate artwork via the configured Images API (only when requested), or edit a workspace file, current attachment or previous artwork ID locally. Default 1440x380 center crop; contain pads, flip mirrors horizontally. Brightness 0, contrast and saturation 1 are neutral. Pass returned artwork to openreaper_forge. Optional preview for vision.",
    parameters:{type:"object",additionalProperties:false,required:["action"],properties},
    async execute(_id,args,signal) {
      try {
        const {preview,...result}=await makeArtwork(args,signal);
        const content=[{type:"text",text:JSON.stringify(result)}];
        if (preview) content.push({type:"image",mimeType:"image/jpeg",data:preview});
        return {content};
      } catch (e) {
        const message = e instanceof SyntaxError ? "生图接口未返回有效 JSON。" : e.message;
        return {isError:true,content:[{type:"text",text:message}]};
      }
    },
  });
}
