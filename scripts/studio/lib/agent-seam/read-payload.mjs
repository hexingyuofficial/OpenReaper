import { readFile, rename, writeFile } from "node:fs/promises";

export async function readPromptPayload(filePath) {
  const raw = await readFile(filePath, "utf8");
  return JSON.parse(raw);
}

// A deferred ReaScript can start polling before the child has finished writing.
export async function publishResponse(target, result) {
  const temp = target + ".tmp." + process.pid;
  await writeFile(temp, JSON.stringify(result) + "\n", { mode: 0o600, flag: "wx" });
  await rename(temp, target);
}
