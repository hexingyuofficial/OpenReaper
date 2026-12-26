// Provider responses can echo headers, prompts and attachments. Extract known
// signals only; never put the raw response in chat history or diagnostics.
export function modelFailure({ provider, model, errorMessage, stopReason, status }) {
  const raw = typeof errorMessage === "string" ? errorMessage : "";
  const http = Number(status || raw.match(/(?:^\s*|\bHTTP(?:\/\d\.\d)?\s+|\bstatus(?: code)?["':=\s]+)([45]\d\d)\b/i)?.[1]);
  const label = [provider, model].filter(v => typeof v === "string" && /^[\w.:/-]{1,128}$/.test(v)).join(" / ");
  const prefix = (label || "对话模型") + (http ? " · HTTP " + http : "");
  let code = "MODEL_REQUEST_FAILED", reason;
  if (stopReason === "aborted") reason = "模型请求已中止。";
  else if (/no api key|missing api key/i.test(raw)) reason = "未找到 API 密钥，请检查模型设置。";
  else if (http === 401 || /invalid[_ ]api[_ ]key/i.test(raw)) reason = "上游鉴权失败，请核对 API 密钥。";
  else if (http === 403) reason = "上游拒绝访问，请核对模型权限和访问限制。";
  else if (http === 402 || /insufficient[_ ](?:quota|balance|credits)|exceeded your current quota|余额不足/i.test(raw))
    reason = "上游提示余额或额度不足，请检查供应商账户。";
  else if (http === 429 || /rate[_ ]limit/i.test(raw)) reason = "上游限制了请求频率或额度，请稍后重试或检查配额。";
  else if (http === 404 || /model[_ ]not[_ ]found/i.test(raw)) reason = "上游找不到模型或接口，请核对模型 ID 和 API 地址。";
  else if (http === 413) reason = "上游拒绝了过大的请求，请减小附件或缩短对话。";
  else if (http === 504 || http === 408) reason = "上游请求超时，请稍后再试。";
  else if (http >= 500 || /overloaded_error/i.test(raw)) reason = "上游供应商或网关出现故障，请稍后再试或切换供应商。";
  else if (/context_length_exceeded|maximum context length|too many tokens/i.test(raw)) reason = "超出模型上下文长度，请缩短输入或新建对话。";
  else if (/unsupported.*(?:image|video|audio)|(?:image|video|audio).*not supported/i.test(raw)) reason = "模型或接口不支持该媒体类型，请检查模型和附件。";
  else if (http) reason = "上游拒绝了请求，请核对 API 协议、参数和附件。";
  else if (/stream ended before a terminal|ECONNRESET|terminated/i.test(raw)) {
    code = "MODEL_STREAM_INTERRUPTED";
    reason = "模型连接在回复完成前中断，可能是网络或上游服务异常。";
  } else if (/timeout|timed out/i.test(raw)) reason = "等待模型响应超时，请检查网络或上游服务。";
  else if (/fetch failed|connection error|ENOTFOUND|ECONNREFUSED/i.test(raw)) reason = "无法连接模型服务，请检查网络和 API 地址。";
  else reason = "模型请求失败，未收到可识别的错误原因。请在通用设置中运行一键测试。";
  return { code, text: prefix + "： " + reason };
}
