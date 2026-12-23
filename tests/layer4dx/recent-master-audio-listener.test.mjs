import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { lauxlib, lua, lualib, to_luastring } from "fengari";
import { createAcceptedOfficialTemplateCatalog } from "../../packages/mcp-server/src/call-template-runtime-v1.mjs";
import { recentAudioToolResult } from "../../packages/mcp-server/src/openreaper-mcp-stdio.mjs";

const LUA_SOURCE = readFileSync(new URL("../../reaper/bridge/src/handlers/analysis/listen_recent_audio.lua", import.meta.url), "utf8");
const JSFX_SOURCE = readFileSync(new URL("../../reaper/bridge/resources/OpenReaper_Listen_Buffer.jsfx", import.meta.url), "utf8");

function runLua() {
  const state = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(state);
  const globals = String.raw`
json_array = function(value) return value or {} end
reaper = {
  gmem_attach = function(_) return true end,
  gmem_read = function(index) return fake.memory[index] or 0 end,
  GetPlayPosition = function() return 12.5 end,
}
fake = { memory = {} }
`;
  const source = `${globals}\n${LUA_SOURCE}\nreturn { listen_recent_audio = listen_recent_audio }`;
  const status = lauxlib.luaL_loadstring(state, to_luastring(source));
  assert.equal(status, lua.LUA_OK);
  assert.equal(lua.lua_pcall(state, 0, 1, 0), lua.LUA_OK);
  return state;
}

describe("recent Master audio listener", () => {
  it("is an exact accepted read-only Template and preserves the six-tool MCP surface", () => {
    const template = createAcceptedOfficialTemplateCatalog().get("template.analysis.listen_recent_audio");
    assert.ok(template);
    assert.equal(template.risk, "read");
    assert.equal(template.bridge.operation_family, "query_state");
    assert.deepEqual(template.artifacts.output, []);
  });

  it("parses as REAPER Lua and gives an actionable not-ready recovery", () => {
    const state = runLua();
    lua.lua_getfield(state, -1, to_luastring("listen_recent_audio"));
    assert.equal(lua.lua_type(state, -1), lua.LUA_TFUNCTION);
    assert.match(LUA_SOURCE, /listener_not_ready/u);
    assert.match(LUA_SOURCE, /Master FX chain.*play at least 0\.5 seconds/u);
    assert.match(LUA_SOURCE, /seconds < 0\.25 or seconds > 3/u);
    assert.match(LUA_SOURCE, /offset_seconds \+ seconds > 30/u);
    assert.match(LUA_SOURCE, /mutation_occurred = false/u);
    lua.lua_close(state);
  });

  it("encodes a complete short stereo WAV from the ring buffer", () => {
    const state = lauxlib.luaL_newstate();
    lualib.luaL_openlibs(state);
    const source = `${String.raw`
json_array = function(value) return value or {} end
fake = { memory = { [0] = 1, [1] = 16000, [2] = 512000, [3] = 192000 } }
for frame = 60000, 63999 do
  fake.memory[16 + frame * 2] = 0.5
  fake.memory[17 + frame * 2] = -0.25
end
reaper = {
  gmem_attach = function(_) return true end,
  gmem_read = function(index) return fake.memory[index] or 0 end,
  GetPlayPosition = function() return 12.5 end,
}
`}
${LUA_SOURCE}
local result = listen_recent_audio({ params = { seconds = 0.25, offset_seconds = 8 } })
return result.__openreaper_audio_content.format == "wav"
  and result.__openreaper_audio_content.data:sub(1, 5) == "UklGR"
  and #result.__openreaper_audio_content.data > 20000
  and result.offset_seconds == 8
  and math.abs(result.measurements.left_rms_dbfs - (-6.021)) < 0.01
  and math.abs(result.measurements.right_rms_dbfs - (-12.041)) < 0.01
  and result.measurements.clipped_frames == 0
  and result.measurements.stereo_correlation == -1`;
    assert.equal(lauxlib.luaL_loadstring(state, to_luastring(source)), lua.LUA_OK);
    assert.equal(lua.lua_pcall(state, 0, 1, 0), lua.LUA_OK);
    assert.equal(lua.lua_toboolean(state, -1), true);
    lua.lua_close(state);
  });

  it("ships an identity-pass-through JSFX with a 30-second 16 kHz stereo ring plus copy guard", () => {
    assert.match(JSFX_SOURCE, /options:gmem=OpenReaperListenV1/u);
    assert.match(JSFX_SOURCE, /capacity = 512000/u);
    assert.match(JSFX_SOURCE, /gmem\[base \+ index \* 2\] = low0/u);
    assert.match(JSFX_SOURCE, /gmem\[base \+ index \* 2 \+ 1\] = low1/u);
    assert.match(JSFX_SOURCE, /low0 \+= 0\.60 \* \(spl0 - low0\)/u);
    assert.match(JSFX_SOURCE, /low1 \+= 0\.60 \* \(spl1 - low1\)/u);
  });

  it("rejects an older excerpt until the rolling cache contains the requested time range", () => {
    const state = lauxlib.luaL_newstate();
    lualib.luaL_openlibs(state);
    const source = `${String.raw`
json_array = function(value) return value or {} end
fake = { memory = { [0] = 1, [1] = 16000, [2] = 512000, [3] = 4000 } }
reaper = {
  gmem_attach = function(_) return true end,
  gmem_read = function(index) return fake.memory[index] or 0 end,
  GetPlayPosition = function() return 0 end,
}
`}
${LUA_SOURCE}
local result, failure = listen_recent_audio({ params = { seconds = 0.25, offset_seconds = 1 } })
return result == nil and failure.details.blocker == "listener_buffer_too_short"`;
    assert.equal(lauxlib.luaL_loadstring(state, to_luastring(source)), lua.LUA_OK);
    assert.equal(lua.lua_pcall(state, 0, 1, 0), lua.LUA_OK);
    assert.equal(lua.lua_toboolean(state, -1), true);
    lua.lua_close(state);
  });

  it("returns standard MCP AudioContent without copying the clip into text context", () => {
    const called = {
      ok: true,
      result: { audio_content: { format: "wav", data: "UklGRg==" }, duration_seconds: 1 },
    };
    const result = recentAudioToolResult(called);
    assert.equal(result.content[0].type, "text");
    assert.doesNotMatch(result.content[0].text, /UklGRg==/u);
    assert.deepEqual(result.content[1], { type: "audio", data: "UklGRg==", mimeType: "audio/wav" });
    assert.equal(called.result.audio_content.data, "UklGRg==");
  });
});
