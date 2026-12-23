-- Dockable REAPER sidebar. Leave the host theme and other dockers alone.

local function load_sibling(name)
  local entry = debug.getinfo(1, "S").source:match("^@(.+)$")
  local dir = entry:match("^(.*)/")
  return dofile(dir .. "/" .. name .. ".lua")
end

local studio_skin = load_sibling("studio_skin")
local pills = load_sibling("selection_pills")
local chats = load_sibling("conversations")
local markdown = load_sibling("markdown")
local settings = load_sibling("preferences")
local edits = load_sibling("selection_edit")

local M = {}

function M.slash_query(input)
  if not input or input == "" then
    return nil
  end
  local slash = input:match("^(/%S*)")
  if slash then
    return slash:sub(2):lower()
  end
  return nil
end

function M.filter_commands(commands, query)
  local filtered = {}
  if not query or query == "" then
    for _, cmd in ipairs(commands or {}) do
      table.insert(filtered, cmd)
    end
    return filtered
  end
  for _, cmd in ipairs(commands or {}) do
    local name = (cmd.name or ""):lower()
    if name:find(query, 1, true) == 1 then
      table.insert(filtered, cmd)
    end
  end
  return filtered
end

-- REAPER docker indices are zero-based. ReaImGui encodes them as bitwise complements.
function M.right_dock()
  if not reaper.DockGetPosition then return nil end
  for index = 15, 0, -1 do
    if reaper.DockGetPosition(index) == 3 then return ~index end
  end
end

local function prepare_window(state, ctx, layout)
  -- Constraints are applied every frame so a dock splitter can be dragged
  -- freely while still preventing a width that cannot render the composer.
  reaper.ImGui_SetNextWindowSizeConstraints(
    ctx, layout.min_width, layout.min_height, layout.max_width, layout.max_height
  )
  if state.layout_initialized then return end
  state.layout_initialized = true
  -- Migrate the original fixed floating bar once, then respect saved user placement.
  if not reaper.HasExtState("OpenReaper.Studio", "sidebar_v1") then
    state.initial_dock = M.right_dock()
    if state.initial_dock then reaper.ImGui_SetNextWindowDockID(ctx, state.initial_dock) end
  end
  -- Set the first size after the dock target.  ReaImGui otherwise lets a
  -- stale narrow dock slot (for example 59 px) win over this initial size.
  reaper.ImGui_SetNextWindowSize(ctx, layout.width, layout.height, reaper.ImGui_Cond_FirstUseEver())
end

local waveform = { 2, 4, 8, 4, 6, 13, 18, 10, 4, 7, 14, 8, 5, 3, 2 }
local function welcome(ctx, state, colors, height)
  local width = reaper.ImGui_GetContentRegionAvail(ctx)
  local line = reaper.ImGui_GetTextLineHeight(ctx)
  if height < 6*line or width < 148 then
    reaper.ImGui_TextWrapped(ctx, "选中轨道或片段，然后直接提问。")
    return
  end
  local dl = reaper.ImGui_GetWindowDrawList(ctx)
  local x, y = reaper.ImGui_GetCursorScreenPos(ctx)
  local center = x + width/2
  local top = math.max(0, (height - 6*line - 60) * 0.42)
  for i, h in ipairs(waveform) do
    local xx = center + (i-8)*4
    local yy = y + top + 18
    reaper.ImGui_DrawList_AddRectFilled(dl, xx-1.25, yy-h, xx+1.25, yy+h, colors.accent, 1.25)
  end
  reaper.ImGui_Dummy(ctx, 1, top + 42)
  local function centered(text, color)
    reaper.ImGui_SetCursorPosX(ctx, math.max(0, (width-reaper.ImGui_CalcTextSize(ctx,text))/2))
    reaper.ImGui_TextColored(ctx, color, text)
  end
  local selected = #state.chips > 0
  centered(selected and "从选区开始" or "从工程开始", colors.text)
  if height < 8*line + 60 then return end
  centered(selected and "已引用下方选区" or "选中轨道或片段即可引用", colors.text_muted)
  reaper.ImGui_Spacing(ctx)
  local question = selected and "我选中了什么？" or "工程里有哪些轨道？"
  local w = reaper.ImGui_CalcTextSize(ctx,question) + 26
  if w < width and state.input == "" then
    reaper.ImGui_SetCursorPosX(ctx, (width-w)/2)
    if reaper.ImGui_Button(ctx,question,w) then state.input = question end
  end
end

local function composer(ctx, state, chip_mod, agent_bridge, colors)
  M.draw_attach_menu(state, ctx, chip_mod)
  reaper.ImGui_SameLine(ctx)
  local side = reaper.ImGui_GetFrameHeight(ctx)
  reaper.ImGui_SetNextItemWidth(ctx, -side-6)
  reaper.ImGui_PushStyleColor(ctx, reaper.ImGui_Col_Text(), colors.field_text)
  reaper.ImGui_PushStyleColor(ctx, reaper.ImGui_Col_TextDisabled(), colors.hint)
  local changed, text = reaper.ImGui_InputTextWithHint(ctx, "##studio_prompt", "输入消息或 / 命令", state.input)
  if changed then state.input = text end
  local enter = (reaper.ImGui_IsItemActive(ctx) or reaper.ImGui_IsItemDeactivated(ctx))
    and reaper.ImGui_IsKeyPressed(ctx,reaper.ImGui_Key_Enter(),false)
  reaper.ImGui_PopStyleColor(ctx, 2)
  reaper.ImGui_SameLine(ctx)
  local ready = not state.pending and state.input:find("%S")
  local send = reaper.ImGui_InvisibleButton(ctx, state.pending and "##stop" or "##send", side, side)
  local x, y = reaper.ImGui_GetItemRectMin(ctx)
  local cx, cy = x + side/2, y + side/2
  local dl = reaper.ImGui_GetWindowDrawList(ctx)
  local ink = ready and colors.on_accent or colors.text_muted
  local hover = reaper.ImGui_IsItemHovered(ctx)
  reaper.ImGui_DrawList_AddCircleFilled(dl, cx, cy, side/2, ready and colors.accent or colors.muted_fill)
  if state.pending then
    reaper.ImGui_DrawList_AddRectFilled(dl,cx-4,cy-4,cx+4,cy+4,ink,1)
  else
    reaper.ImGui_DrawList_AddLine(dl, cx, cy-5, cx, cy+6, ink, 1.8)
    reaper.ImGui_DrawList_AddLine(dl, cx-5, cy, cx, cy-5, ink, 1.8)
    reaper.ImGui_DrawList_AddLine(dl, cx+5, cy, cx, cy-5, ink, 1.8)
  end
  if hover then reaper.ImGui_SetTooltip(ctx, state.pending and "停止回复" or "发送") end
  if state.pending and send and not state.pending.cancel_job then
    local job,err=agent_bridge.cancel_prompt(state.config,state.pending.scope)
    if job then state.pending.cancel_job=job;state.status="正在停止回复…"
    else state.status=err or "无法停止回复。" end
  elseif not state.pending and (send or enter) and ready and chip_mod.follow(state, true) then
    M.submit_prompt(state, agent_bridge)
  end
end

local function short(text,n)
  text=text:gsub("[%c#]"," ")
  local cut=utf8.offset(text,n+1)
  return cut and (text:sub(1,cut-1).."…") or text
end

local function header(ctx,state,bridge,colors)
  local book = state.book
  local w = reaper.ImGui_GetContentRegionAvail(ctx)
  local visible,active={},1
  for i,tab in ipairs(book.tabs) do
    if not tab.closed and not tab.archived then
      visible[#visible+1]=i
      if i==book.selected then active=#visible end
    end
  end
  local slots=math.min(#visible,math.max(1,math.floor((w-70)/96)))
  local first=math.max(1,math.min(active,#visible-slots+1))
  local unit=math.max(50,math.floor((w-70)/slots)-6)
  for j=first,first+slots-1 do
    local i=visible[j]
    local tab=book.tabs[i]
    local current=i==book.selected
    local width=unit-(current and 29 or 0)
    local question=tab.title or (tab.messages[1] and tab.messages[1].question)
    local title=question and short(question,math.max(1,math.floor((width-24)/15))) or "新对话"
    reaper.ImGui_PushStyleColor(ctx,reaper.ImGui_Col_Button(),current and colors.chip or colors.window_bg)
    if reaper.ImGui_Button(ctx,title.."###tab"..i,width) then book.selected=i; chats.persist(book) end
    reaper.ImGui_PopStyleColor(ctx)
    if reaper.ImGui_IsItemHovered(ctx) then reaper.ImGui_SetTooltip(ctx,question or title) end
    reaper.ImGui_SameLine(ctx)
    if current then
      if reaper.ImGui_Button(ctx,"×##close",23) then
        tab.closed=true
        book.selected=visible[j-1] or visible[j+1]
        if not book.selected then chats.new(book) end
        chats.persist(book)
      end
      if reaper.ImGui_IsItemHovered(ctx) then reaper.ImGui_SetTooltip(ctx,"收起标签，可在历史中恢复") end
      reaper.ImGui_SameLine(ctx)
    end
  end
  if reaper.ImGui_Button(ctx,"+##new",28) then chats.new(book) end
  if reaper.ImGui_IsItemHovered(ctx) then reaper.ImGui_SetTooltip(ctx,"新对话") end
  reaper.ImGui_SameLine(ctx)
  if reaper.ImGui_Button(ctx,"…##history",30) then reaper.ImGui_OpenPopup(ctx,"对话历史") end
  if reaper.ImGui_BeginPopup(ctx,"对话历史") then
    local listed,archived=false,false
    for i,tab in ipairs(book.tabs) do
      if not tab.archived then
        listed=true
        local question=tab.title or (tab.messages[1] and tab.messages[1].question)
        local label=(question and short(question,22) or "新对话")..(tab.closed and "（已收起）" or "")
        if reaper.ImGui_Selectable(ctx,i.." · "..label.."##history"..i,i==book.selected) then book.selected,tab.closed=i,false; chats.persist(book) end
        reaper.ImGui_SameLine(ctx)
        if tab.pending then reaper.ImGui_BeginDisabled(ctx) end
        local clicked,hover=markdown.icon_button(ctx,"archive-history"..i,"archive",colors)
        if hover then reaper.ImGui_SetTooltip(ctx,"归档") end
        if tab.pending then reaper.ImGui_EndDisabled(ctx) end
        if clicked and not tab.pending and chats.archive(book,tab.thread) then
          reaper.ImGui_CloseCurrentPopup(ctx)
        end
      elseif tab.archived then
        archived=true
      end
    end
    if not listed then reaper.ImGui_TextWrapped(ctx,"没有可归档的对话。已归档内容可在设置中恢复。") end
    if archived then
      reaper.ImGui_Separator(ctx)
      if reaper.ImGui_CollapsingHeader(ctx,"已归档") then
        for i,tab in ipairs(book.tabs) do
          if tab.archived then
            local question=tab.title or (tab.messages[1] and tab.messages[1].question)
            local label=question and short(question,28) or "新对话"
            if reaper.ImGui_Selectable(ctx,label.."##archived-history"..i,false) then
              chats.restore(book,tab.thread)
              reaper.ImGui_CloseCurrentPopup(ctx)
            end
          end
        end
      end
    end
    if not state.pending and #state.messages>0 and reaper.ImGui_Selectable(ctx,"导出 Markdown") then markdown.export(state) end
    reaper.ImGui_EndPopup(ctx)
  end
  reaper.ImGui_AlignTextToFramePadding(ctx)
  reaper.ImGui_TextColored(ctx,colors.text_muted,short(book.name,math.max(4,math.floor((w-82)/15))).." · "..book.id:sub(1,4))
  if reaper.ImGui_IsItemHovered(ctx) then reaper.ImGui_SetTooltip(ctx,book.name) end
  if book.notice then
    reaper.ImGui_TextColored(ctx,colors.text_muted,book.notice)
    book.notice=nil
  end
  reaper.ImGui_SameLine(ctx,math.max(0,state.width-68))
  settings.draw(ctx,state,bridge)
end

function M.draw(state, ctx, chip_mod, agent_bridge)
  chip_mod.follow(state)
  M.poll_jobs(state, agent_bridge)
  local skin = studio_skin
  local slash_query = M.slash_query(state.input)
  local show_palette = slash_query ~= nil
  if not show_palette then state.commands_attempted = false end
  if show_palette and not state.commands_attempted and not state.commands_job and #state.commands == 0 then
    M.refresh_commands(state, agent_bridge)
  end
  local count = skin.push_window_style(ctx)
  state.palette = skin.colors
  prepare_window(state, ctx, skin.layout)
  local flags = reaper.ImGui_WindowFlags_NoCollapse() | reaper.ImGui_WindowFlags_NoFocusOnAppearing()
  local visible, open = reaper.ImGui_Begin(ctx, skin.layout.title, true, flags)
  state.open = open
  if not visible then skin.pop_window_style(ctx, count) return end

  state.dock_id = reaper.ImGui_GetWindowDockID(ctx)
  state.width, state.height = reaper.ImGui_GetWindowSize(ctx)
  if state.initial_dock and state.dock_id == state.initial_dock then
    reaper.SetExtState("OpenReaper.Studio", "sidebar_v1", "1", true)
    state.initial_dock = nil
  end

  header(ctx,state,agent_bridge,skin.colors)
  if state.book.tabs[state.book.selected]~=state then
    skin.pop_window_style(ctx,count)
    reaper.ImGui_End(ctx)
    return
  end
  reaper.ImGui_PushID(ctx,state.thread)
  reaper.ImGui_Separator(ctx)
  local width, available = reaper.ImGui_GetContentRegionAvail(ctx)
  local padding = 9
  local layout = pills.layout(ctx, state.chips, math.max(1, width - padding*2 - 2))
  state.pill_rows = layout.rows
  local line = reaper.ImGui_GetTextLineHeight(ctx)
  local box_height = layout.height + reaper.ImGui_GetFrameHeight(ctx) + 2*padding + 2
  local reserve = box_height + 8
  if show_palette then reserve = reserve + line + 114 end
  local height = math.max(line, available - reserve)
  -- Keep conversation text away from the child edges.  The outer window
  -- padding is intentionally compact for a dock, so give the reading area
  -- its own small horizontal margin instead of letting wrapped lines touch
  -- the border at narrow widths.
  local reply_padding = 16
  reaper.ImGui_PushStyleVar(ctx, reaper.ImGui_StyleVar_WindowPadding(), reply_padding, 8)
  if reaper.ImGui_BeginChild(ctx, "##studio_reply", 0, height) then
    if #state.messages==0 and state.status=="" and not show_palette then welcome(ctx,state,skin.colors,height) end
    markdown.history(ctx,state,skin.colors)
    if state.plan then
      reaper.ImGui_TextWrapped(ctx,state.plan.summary)
      if reaper.ImGui_Button(ctx,"确认应用") then
        local _,notice=edits.apply(state.plan)
        state.status, state.plan = notice,nil
        state.messages[#state.messages].text=state.messages[#state.messages].text.."\n\n> "..notice
        state.status=""
      end
      reaper.ImGui_SameLine(ctx)
      if reaper.ImGui_Button(ctx,"取消") then state.plan=nil;state.status="已取消。" end
    end
    reaper.ImGui_EndChild(ctx)
  end
  reaper.ImGui_PopStyleVar(ctx)
  if show_palette then M.draw_slash_palette(state, ctx, slash_query, skin) end
  reaper.ImGui_PushStyleColor(ctx, reaper.ImGui_Col_ChildBg(), skin.colors.frame_bg)
  reaper.ImGui_PushStyleVar(ctx, reaper.ImGui_StyleVar_WindowPadding(), padding, padding)
  if reaper.ImGui_BeginChild(ctx, "##composer", 0, box_height, reaper.ImGui_ChildFlags_Borders()) then
    pills.draw(ctx, state, layout, chip_mod, skin.colors)
    composer(ctx, state, chip_mod, agent_bridge, skin.colors)
    reaper.ImGui_EndChild(ctx)
  end
  reaper.ImGui_PopStyleVar(ctx)
  reaper.ImGui_PopStyleColor(ctx)
  reaper.ImGui_PopID(ctx)
  skin.pop_window_style(ctx, count)
  reaper.ImGui_End(ctx)
end

function M.refresh_commands(state, agent_bridge)
  state.commands_attempted = true
  local job, err = agent_bridge.fetch_commands(state.config)
  state.commands_job = job
  state.commands_status = err or "正在加载命令…"
end

function M.poll_jobs(state, agent_bridge)
  local commands = state.commands_job and agent_bridge.poll(state.commands_job)
  if commands then
    state.commands_job = nil
    state.commands = commands.commands or {}
    state.commands_status = commands.message or commands.text or ""
  end
  local job = state.pending
  if not job then return end
  if job.project ~= state.project then job.obsolete = true end
  local cancelled=job.cancel_job and agent_bridge.poll(job.cancel_job)
  if cancelled then
    job.cancel_job=nil
    if cancelled.ok and cancelled.cancelled then job.cancel_requested=true
    else
      job.cancel_error=cancelled.text or "无法停止回复。"
      state.status=job.cancel_error
    end
  end
  local result = job.finished_result or agent_bridge.poll(job)
  if result then job.finished_result=result end
  if job.delta and job.entry and not job.obsolete then
    job.entry.text, state.scroll = job.delta,true
  end
  if not result or job.cancel_job then return end
  state.pending = nil
  if job.obsolete then return end
  job.entry.elapsed = math.max(0,reaper.time_precise()-(job.started or reaper.time_precise()))
  if result.cancelled or job.cancel_requested then
    if result.ok and result.mode=="http_rpc" then
      state.last_reply=result.text
      job.entry.text=result.text
    elseif job.delta then
      job.entry.text=job.delta
    end
    job.delta=nil
    state.status="已停止回复。"
    if state.input=="" then state.input=job.message end
  elseif result.ok and result.mode == "http_rpc" and type(result.text) == "string" then
    state.last_reply = result.text
    job.entry.text, state.scroll = result.text,true
    job.delta=nil
    state.status = ""
    if result.edit then
      local plan,err=edits.plan(job,result.edit)
      state.plan,state.status=plan,err or ""
    end
  else
    job.entry.text = job.delta and (job.delta .. "\n\n回复未完成，原文已保留。") or "回复未完成。"
    job.delta=nil
    if result.mode == "mock" then
      state.status = "Pi 未连接。"
    elseif result.mode == "pi_rpc_fallback_mock" then
      state.status = "模型暂时没有回复，请稍后再试。"
    else
      state.status = result.text or "发送失败。"
    end
    if state.input == "" then state.input = job.message end
  end
  chats.persist(state.book)
end

function M.draw_slash_palette(state, ctx, slash_query, skin)
  reaper.ImGui_Spacing(ctx)
  reaper.ImGui_TextColored(ctx, skin.colors.text_muted, "快捷命令")
  if state.commands_status and state.commands_status ~= "" then
    reaper.ImGui_SameLine(ctx)
    reaper.ImGui_Text(ctx, "— " .. state.commands_status)
  end
  local filtered = M.filter_commands(state.commands, slash_query)
  if not reaper.ImGui_BeginChild(ctx, "##slash_palette", 0, 96, 1) then return end
  if #filtered == 0 then
    reaper.ImGui_TextColored(ctx, skin.colors.text_muted, "输入关键词筛选命令")
  else
    local max_rows = 6
    for i = 1, math.min(#filtered, max_rows) do
      local cmd = filtered[i]
      local label = "/" .. (cmd.name or "?")
      local desc = cmd.description or ""
      reaper.ImGui_PushStyleColor(ctx, reaper.ImGui_Col_Header(), skin.colors.palette_row)
      reaper.ImGui_PushStyleColor(ctx, reaper.ImGui_Col_HeaderHovered(), skin.colors.palette_row_hover)
      if reaper.ImGui_Selectable(ctx, label .. "  " .. desc .. "##slash" .. tostring(i)) then
        state.input = "/" .. (cmd.name or "")
        state.status = ""
      end
      reaper.ImGui_PopStyleColor(ctx, 2)
    end
    if #filtered > max_rows then
      reaper.ImGui_TextColored(ctx, skin.colors.text_muted, string.format("+%d more…", #filtered - max_rows))
    end
  end
  reaper.ImGui_EndChild(ctx)
end

function M.submit_prompt(state, agent_bridge)
  local message = state.input:match("^%s*(.-)%s*$")
  if message == "" then
    state.status = "请先输入消息或命令。"
    return
  end
  if state.pending then return end
  if state.project~=reaper.EnumProjects(-1,"") then state.status="工程已切换，请重新发送。" return end
  local scope = chats.scope(state)
  local job, err = agent_bridge.send_prompt(state.config, message, state.chips, scope)
  if not job then state.status = err return end
  job.project, job.message, job.turn, job.scope = state.project, message, scope.turn, scope
  job.started = reaper.time_precise()
  job.snapshot = state.chips
  job.entry = {question=message,text=""}
  if not state.title then state.title=message end
  state.messages[#state.messages+1] = job.entry
  chats.persist(state.book)
  state.plan, state.scroll, state.just_sent = nil,true,true
  state.pending = job
  state.last_message, state.last_reply = message, ""
  state.status = ""
  state.input = ""
end

function M.draw_attach_menu(state, ctx, chip_mod)
  if reaper.ImGui_Button(ctx, "+", reaper.ImGui_GetFrameHeight(ctx)) then
    reaper.ImGui_OpenPopup(ctx, "studio_attach_ctx")
  end
  if reaper.ImGui_IsItemHovered(ctx) then reaper.ImGui_SetTooltip(ctx, "添加或恢复引用") end
  if reaper.ImGui_BeginPopup(ctx, "studio_attach_ctx") then
    if next(state.excluded) and reaper.ImGui_Selectable(ctx, "恢复选区引用") then
      state.excluded = {}
    end
    for _, item in ipairs(chip_mod.provider_menu()) do
      if reaper.ImGui_Selectable(ctx, item.label) then
        local chip, err = chip_mod.attach(item.kind)
        if chip then
          table.insert(state.manual, chip)
          state.status = ""
        else
          state.status = err or "Could not attach context."
        end
      end
    end
    reaper.ImGui_EndPopup(ctx)
  end
end

return M
