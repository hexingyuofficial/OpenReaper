// Preserve the original zip resources and theme text encoding byte-for-byte.
import { execFileSync } from "node:child_process";
import { constants, copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import assert from "node:assert/strict";

const [source, output, spec] = process.argv.slice(2);
assert(source && output && spec, 'Usage: node recolor.mjs SOURCE OUTPUT \'{"col_cursor":"#FFBE65"}\'');
const ext = extname(source).toLowerCase();
assert([".reaperthemezip", ".reapertheme"].includes(ext) && extname(output).toLowerCase() === ext,
  "Source and output must use the same REAPER theme format");
const colors = JSON.parse(spec);
assert(colors && typeof colors === "object" && Object.keys(colors).length, "Specify at least one color");
const zip = ext === ".reaperthemezip";
const tmp = mkdtempSync(join(tmpdir(), "studio-theme-"));
const archive = join(tmp, "copy.zip");
const unzip = (...args) => execFileSync("/usr/bin/unzip", args, {maxBuffer: 8*1024*1024});
try {
  let entry = "copy.ReaperTheme";
  if (zip) {
    copyFileSync(source, archive);
    const names = unzip("-Z1", archive).toString().split("\n").filter(n => /^[^/]+\.reapertheme$/i.test(n));
    assert(names.length === 1 && !/^[.-]|[?*\[\]\\\r\n]/.test(names[0]), "Expected one unambiguous root theme");
    entry = names[0];
  }
  const file = join(tmp, entry);
  let text = (zip ? unzip("-p", archive, entry) : readFileSync(source)).toString("latin1");
  let inColors = false;
  const changed = new Set();
  for (const [key, value] of Object.entries(colors)) {
    assert(/^[a-zA-Z][a-zA-Z0-9_]*$/.test(key) && typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value), "Expected color key and #RRGGBB");
  }
  text = text.replace(/[^\r\n]+/g, line => {
    if (line.trim().startsWith("[")) inColors = line.trim().toLowerCase() === "[color theme]";
    const pair = inColors && line.match(/^([\w]+)=(\d+)\s*$/);
    if (!pair || !Object.hasOwn(colors,pair[1])) return line;
    const [, key, previous] = pair;
    assert(!changed.has(key) && Number(previous) <= 0xffffff && /^(col_|midi_|tcp_|mcp_)/.test(key),
      "Ambiguous or unsupported color: " + key);
    changed.add(key);
    const hex = colors[key].slice(1);
    return key + "=" + parseInt(hex.slice(4) + hex.slice(2,4) + hex.slice(0,2),16);
  });
  for (const key of Object.keys(colors)) assert(changed.has(key), "Missing plain color: " + key);
  writeFileSync(file, text, {encoding:"latin1", flag:"wx"});
  if (zip) {
    execFileSync("/usr/bin/zip", ["-q",archive,entry], {cwd:tmp});
    unzip("-tq",archive);
    assert.equal(unzip("-p",archive,entry).toString("latin1"),text);
  }
  copyFileSync(zip ? archive : file, output, constants.COPYFILE_EXCL);
  console.log(JSON.stringify({output:resolve(output), colors}));
} finally {
  rmSync(tmp,{recursive:true,force:true});
}
