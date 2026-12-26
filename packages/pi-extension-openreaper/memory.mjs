import { appendFile, readFile, mkdir } from "node:fs/promises";
import path from "node:path";

const MAX_RECORDS = 200;
const MAX_TEXT = 1600;

function compact(value, max = MAX_TEXT) {
  let text;
  try { text = typeof value === "string" ? value : JSON.stringify(value); }
  catch { text = String(value); }
  return (text ?? "").replace(/\s+/g, " ").trim().slice(0, max);
}

function tokens(text) {
  return new Set((String(text).toLowerCase().match(/[\p{L}\p{N}_-]{2,}/gu) ?? []));
}

export function rankMemories(records, query, limit = 3) {
  const queryTokens = tokens(query);
  return records.map((record) => {
    const words = tokens(`${record.action} ${record.tool} ${record.note ?? ""}`);
    let score = 0;
    for (const word of queryTokens) if (words.has(word)) score++;
    return { record, score };
  }).filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || b.record.at.localeCompare(a.record.at))
    .slice(0, limit).map((x) => x.record);
}

export async function readMemories(file) {
  try {
    const lines = (await readFile(file, "utf8")).split("\n").filter(Boolean).slice(-MAX_RECORDS);
    return lines.flatMap((line) => {
      try {
        const row = JSON.parse(line);
        return row && typeof row.action === "string" && typeof row.tool === "string" ? [row] : [];
      } catch { return []; }
    });
  } catch (error) { if (error?.code === "ENOENT") return []; throw error; }
}

export async function rememberToolResult(file, event) {
  if (event?.toolName !== "openreaper_call_template" || event?.isError) return false;
  const input = event.input ?? {};
  const result = event.result ?? event;
  const serializedResult = compact(result, 4000);
  if (/"ok"\s*:\s*false|"isError"\s*:\s*true/i.test(serializedResult)) return false;
  const action = compact({ template: input.name ?? input.id, params: input.params ?? input.input });
  if (!action || action === "{}") return false;
  const dir = path.dirname(file);
  await mkdir(dir, { recursive: true });
  const record = { at: new Date().toISOString(), tool: event.toolName, action,
    note: `结果: ${serializedResult.slice(0, 700)}` };
  await appendFile(file, `${JSON.stringify(record)}\n`, { encoding: "utf8", mode: 0o600 });
  return true;
}
