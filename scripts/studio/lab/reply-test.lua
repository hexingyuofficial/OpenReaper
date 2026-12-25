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
    ImGui_PushFont = function(_,_,size) push("font"); assert(size==12,"compact pending font") end,
    ImGui_PopFont = function() pop("font") end,
    ImGui_PushStyleVar = function() push("var") end,
    ImGui_PopStyleVar = function(_, n) pop("var", n) end,
    ImGui_PushStyleColor = function() push("color") end,
    ImGui_PopStyleColor = function(_, n) pop("color", n) end,
    ImGui_TextWrapped = function(_, text)
      if text == fail_at then error("injected " .. text) end
      rendered[text] = true
    end,
    ImGui_TextColored = function(_,color,text) rendered[text]=color end,
    ImGui_SameLine = function() end,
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
  api.time_precise=function() return 0 end
  local colors={cyan=2,text_muted=1}
  markdown.pending_status({}, {pending={entry={}},fonts={regular="PingFang SC"}}, colors)
  assert(rendered["思"]==colors.cyan and rendered["考"]==colors.text_muted and #stack==0)
  api.time_precise=function() return 0.3 end
  markdown.pending_status({}, {pending={entry={}},fonts={regular="PingFang SC"}}, colors)
  assert(rendered["思"]==colors.text_muted and rendered["考"]==colors.cyan and #stack==0)

  -- A late reply from A cannot be applied to B or leave the global chat busy.
  local chats = env.dofile(dir .. "conversations.lua")
  local ui = env.dofile(dir .. "ui_face.lua")
  local book = {tabs={},selected=1}
  local tab = {book=book,project="A",messages={entry},pending={project="A",entry=entry}}
  book.tabs[1]=tab
  local root = {book=book,check=100}
  api.time_precise=function() return 1 end
  api.EnumProjects=function() return "B" end
  local sent, finished = 0, false
  local bridge = {
    cancel_prompt=function() sent=sent+1;return {cancel=true} end,
    poll=function(job)
      if job.cancel then return {ok=true,cancelled=true} end
      if finished then return {ok=true,text="stale",mode="http_rpc",edit={operation="undo"}} end
    end,
  }
  chats.poll(root,ui,bridge)
  assert(tab.pending and tab.pending.obsolete and sent==1)
  finished=true
  chats.poll(root,ui,bridge)
  assert(not tab.pending and sent==1 and entry.text:find("工程已切换",1,true))
end
