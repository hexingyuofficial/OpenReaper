-- Offline Lab regression: use the installed renderer with a private ReaImGui
-- stub. No chat, model, REAPER state or real graphics context is modified.
return function(dir)
  local stack, clipped, fail_at, missing, rendered
  local function push(kind) stack[#stack+1] = kind end
  local function pop(kind, count)
    for i=1,count or 1 do assert(table.remove(stack) == kind, "unbalanced " .. kind) end
  end
  local api = {
    ImGui_CalcTextSize = function(_, text)
      if missing then return nil, nil end
      -- Raw ReaScript bindings return the optional outputs too.
      return #text * 8, 15, nil, nil
    end,
    ImGui_GetContentRegionAvail = function() if not missing then return 320, 240 end end,
    ImGui_GetItemRectMin = function() return 0, 0 end,
    ImGui_BeginChild = function(_, name)
      if clipped then return false end
      push("child")
      return true
    end,
    ImGui_EndChild = function() pop("child") end,
    ImGui_BeginTable = function() push("table"); return true end,
    ImGui_EndTable = function() pop("table") end,
    ImGui_PushID = function() push("id") end,
    ImGui_PopID = function() pop("id") end,
    ImGui_PushStyleVar = function() push("var") end,
    ImGui_PopStyleVar = function(_, n) pop("var", n) end,
    ImGui_PushStyleColor = function() push("color") end,
    ImGui_PopStyleColor = function(_, n) pop("color", n) end,
    ImGui_TextWrapped = function(_, text)
      if text == fail_at then error("injected " .. text) end
      rendered[text] = true
    end,
  }
  setmetatable(api, {__index=function(_, k)
    if k:find("Flags_") then return function() return 1 end end
    return function() end
  end})
  local env = setmetatable({reaper=api}, {__index=_G})
  function env.dofile(path) return assert(loadfile(path, "t", env))() end
  local markdown = env.dofile(dir .. "markdown.lua")
  local entry = {question="question", text="reply\n|track|db|\n|---|---|\n|Vocal|2|\n```lua\ncode\n```"}
  local function frame(fault)
    stack, rendered, fail_at = {}, {}, fault
    local ok, err = pcall(markdown.history, {}, {messages={entry},status=""}, {})
    assert(#stack == 0, "leaked scope: " .. table.concat(stack, "/"))
    if fault then assert(not ok and tostring(err):find("injected " .. fault,1,true), tostring(err))
    else assert(ok, err) end
  end
  frame()
  assert(rendered.question and rendered.reply and rendered.Vocal and rendered.code)
  clipped = true
  frame()
  assert(not rendered.question and not rendered.code and rendered.reply)
  clipped, missing = false, true
  entry.attachments = {"sample.wav"}
  for _, text in ipairs({"question", "reply", "Vocal", "code"}) do frame(text) end
  frame()
  assert(rendered.code and rendered.Vocal)
end
