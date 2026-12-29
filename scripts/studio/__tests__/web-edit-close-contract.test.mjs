import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const root = new URL("../reaper/dialog/", import.meta.url);
const app = readFileSync(new URL("web/app.js", root), "utf8");
const web = readFileSync(new URL("web.lua", root), "utf8");
const quickOpen = readFileSync(new URL("quick_open.lua", root), "utf8");

describe("Studio WebView edit and close behavior", () => {
  it("provides native text undo and handles macOS edit shortcuts in the WebView", () => {
    expect(app).toMatch(/data-edit="undo">撤销 <kbd>⌘Z<\/kbd>/);
    expect(app).toMatch(/if \(key==='z' && control\)/);
    expect(app).toMatch(/editUndo\(control,event\.shiftKey\)/);
    expect(app).toMatch(/if \(key==='v' && control\)/);
    expect(app).toMatch(/if \(key==='c' \|\| key==='x'\)/);
    expect(app).toMatch(/key==='a'/);
  });

  it("keeps a manually closed panel closed until the user invokes its open action", () => {
    expect(web).toMatch(/GetExtState\("OpenReaper\.Studio","web-user-closed"\)=="1" then return end/);
    expect(web).toMatch(/SetExtState\("OpenReaper\.Studio","web-user-closed","1",true\)/);
    expect(web).toMatch(/if not reaper\.ReaWeb_IsOpen\(id\) then\s+reaper\.SetExtState\("OpenReaper\.Studio","web-user-closed","1",true\)/);
    expect(quickOpen).toMatch(/SetExtState\("OpenReaper\.Studio","web-user-closed","0",true\)/);
  });
});
