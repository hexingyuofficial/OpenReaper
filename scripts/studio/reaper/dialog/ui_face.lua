-- Dockable REAPER sidebar. Leave the host theme and other dockers alone.

local function load_sibling(name)
  local entry = debug.getinfo(1, "S").source:match("^@(.+)$")
  local dir = entry:match("^(.*)/")
  return dofile(dir .. "/" .. name .. ".lua")
end

local studio_skin = load_sibling("studio_skin")
local chips_api = load_sibling("context_chip")
local pills = load_sibling("selection_pills")
local chats = load_sibling("conversations")
local markdown = load_sibling("markdown")
local settings = load_sibling("preferences")
local edits = load_sibling("selection_edit")

local scope = load_sibling("ui_scope")
local size_or = scope.size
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
  local placement = os.getenv("LAB_ROOT") and "agent_sidebar_v1" or "sidebar_v1"
  if not reaper.HasExtState("OpenReaper.Studio", placement) then
    state.initial_dock = M.right_dock()
    if state.initial_dock then reaper.ImGui_SetNextWindowDockID(ctx, state.initial_dock) end
  end
  -- Set the first size after the dock target.  ReaImGui otherwise lets a
  -- stale narrow dock slot (for example 59 px) win over this initial size.
  reaper.ImGui_SetNextWindowSize(ctx, layout.width, layout.height, reaper.ImGui_Cond_FirstUseEver())
end

function M.poll_permissions(state,agent_bridge)
  local now=reaper.time_precise()
  if state.permission_reply_job then
    local result=agent_bridge.poll(state.permission_reply_job)
    if result then
      state.permission_reply_job=nil
      state.permission_prompt=nil
      state.permission_popup_id=nil
      state.permission_next_poll=now+0.5
      if not result.ok then state.status=result.text or "权限选择未送达。" end
    end
    return
  end
  if state.permission_poll_job then
    local result=agent_bridge.poll(state.permission_poll_job)
    if result then
      state.permission_poll_job=nil
      if result.ok and type(result.pending)=="table" then
        if state.permission_prompt and state.permission_prompt.id~=result.pending.id then state.permission_popup_id=nil end
        state.permission_prompt=result.pending
      elseif result.ok then
        state.permission_prompt=nil
        state.permission_popup_id=nil
      end
      state.permission_next_poll=now+0.5
    end
    return
  end
  if now<(state.permission_next_poll or 0) then return end
  state.permission_next_poll=now+0.5
  state.permission_poll_job=agent_bridge.permission(state.config,{action="poll"})
end

function M.draw_permission(ctx,state,agent_bridge,colors)
  local pending=state.permission_prompt
  if not pending or type(pending.id)~="string" then return end
  if state.permission_popup_id~=pending.id then
    state.permission_popup_id=pending.id
    reaper.ImGui_OpenPopup(ctx,"Agent 权限请求##"..pending.id)
  end
  local viewport=reaper.ImGui_GetMainViewport and reaper.ImGui_GetMainViewport(ctx)
  if viewport then
    local cx,cy=reaper.ImGui_Viewport_GetCenter(viewport)
    reaper.ImGui_SetNextWindowPos(ctx,cx,cy,reaper.ImGui_Cond_Appearing(),0.5,0.5)
  end
  reaper.ImGui_SetNextWindowSizeConstraints(ctx,360,150,760,520)
  if not reaper.ImGui_BeginPopupModal(ctx,"Agent 权限请求##"..pending.id,nil,reaper.ImGui_WindowFlags_NoCollapse()) then return end
  local popup <close> = scope.on_exit(ctx,reaper.ImGui_EndPopup)
  reaper.ImGui_Text(ctx,pending.title or "允许 Agent 调用工具？")
  reaper.ImGui_Separator(ctx)
  reaper.ImGui_TextWrapped(ctx,pending.message or "Agent 请求调用一个工具。")
  reaper.ImGui_Spacing(ctx)
  if reaper.ImGui_Button(ctx,"拒绝",100) then
    state.permission_reply_job=agent_bridge.permission(state.config,{action="respond",id=pending.id,confirmed=false})
  end
  reaper.ImGui_SameLine(ctx)
  if reaper.ImGui_Button(ctx,"允许本次",120) then
    state.permission_reply_job=agent_bridge.permission(state.config,{action="respond",id=pending.id,confirmed=true})
  end
end

local waveform = { 2, 4, 8, 4, 6, 13, 18, 10, 4, 7, 14, 8, 5, 3, 2 }
local function welcome(ctx, state, colors, height)
  local width = size_or(reaper.ImGui_GetContentRegionAvail(ctx),0)
  local line = math.max(1,size_or(reaper.ImGui_GetTextLineHeight(ctx),16))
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
    reaper.ImGui_DrawList_AddRectFilled(dl, xx-1.25, yy-h, xx+1.25, yy+h, i<8 and colors.cyan or colors.lilac, 1.25)
  end
  reaper.ImGui_Dummy(ctx, 1, top + 42)
  local function centered(text, color)
    reaper.ImGui_SetCursorPosX(ctx, math.max(0, (width-size_or(reaper.ImGui_CalcTextSize(ctx,text),0))/2))
    reaper.ImGui_TextColored(ctx, color, text)
  end
  local selected = false
  for _,chip in ipairs(state.chips) do if chip.kind~="file" then selected=true;break end end
  centered(math.floor(reaper.time_precise()*2)%9==0 and "( - . - )" or "( ^ . ^ )",colors.cyan)
  centered(selected and "从选区开始" or "从工程开始", colors.text)
  if height < 8*line + 60 then return end
  centered(selected and "已引用下方选区" or "选中轨道或片段即可引用", colors.text_muted)
  reaper.ImGui_Spacing(ctx)
  local question = selected and "我选中了什么？" or "工程里有哪些轨道？"
  local w = size_or(reaper.ImGui_CalcTextSize(ctx,question),0) + 26
  if w < width and state.input == "" then
    reaper.ImGui_SetCursorPosX(ctx, (width-w)/2)
    if reaper.ImGui_Button(ctx,question,w) then state.input = question end
  end
end

local function accept_dropped_files(ctx,state,chip_mod)
  if not reaper.ImGui_BeginDragDropTarget(ctx) then return end
  local target <close> = scope.on_exit(ctx,reaper.ImGui_EndDragDropTarget)
  local accepted,count = reaper.ImGui_AcceptDragDropPayloadFiles(ctx)
  if accepted then
    local warning
    count=math.max(0,size_or(count,0))
    for i=0,math.min(count,16)-1 do
      local valid,path = reaper.ImGui_GetDragDropPayloadFile(ctx,i)
      local ok,err = chip_mod.add_file(state,valid and path)
      if not ok then warning=err end
    end
    state.status = warning or (count>16 and "只添加前 16 个文件。" or "")
  end
end

local function composer(ctx, state, chip_mod, agent_bridge, colors, input_height)
  M.draw_attach_menu(state, ctx, chip_mod)
  reaper.ImGui_SameLine(ctx)
  local side = size_or(reaper.ImGui_GetFrameHeight(ctx),24)
  local enter
  do
    local input_style <close> = scope.style(ctx)
    input_style:color(reaper.ImGui_Col_Text(), colors.field_text)
    input_style:color(reaper.ImGui_Col_TextDisabled(), colors.hint)
    local flags = reaper.ImGui_InputTextFlags_NoHorizontalScroll
      and reaper.ImGui_InputTextFlags_NoHorizontalScroll() or 0
    local enter_key = reaper.ImGui_IsKeyPressed(ctx,reaper.ImGui_Key_Enter(),false)
    local mods = reaper.ImGui_GetKeyMods(ctx)
    local ctrl = (mods & reaper.ImGui_Mod_Ctrl()) ~= 0
    local shift = (mods & reaper.ImGui_Mod_Shift()) ~= 0
    local was_active = state.input_active == true
    local submit_key = was_active and enter_key and not shift
    if submit_key then
      if reaper.ImGui_InputTextFlags_EnterReturnsTrue then
        flags = flags | reaper.ImGui_InputTextFlags_EnterReturnsTrue()
      end
    end
    local submitted, text = reaper.ImGui_InputTextMultiline(ctx,"##studio_prompt",state.input,-side-6,input_height,flags)
    state.input = text
    local active = reaper.ImGui_IsItemActive(ctx) or reaper.ImGui_IsItemDeactivated(ctx)
    state.input_active = reaper.ImGui_IsItemActive(ctx)
    -- Let the widget distinguish a real submit from an IME composition commit.
    enter = submit_key and submitted and active
    if active and ctrl and reaper.ImGui_IsKeyPressed(ctx,reaper.ImGui_Key_V(),false) and not state.clipboard_job then
      state.clipboard_job = agent_bridge.paste_clipboard_image(state.config)
    end
    if not active and state.input=="" then
      local x,y = reaper.ImGui_GetItemRectMin(ctx)
      local w = size_or(reaper.ImGui_GetItemRectSize(ctx),0)
      local help = w>=206 and "Enter 发送 · Shift+Enter 换行" or "Enter 发送"
      reaper.ImGui_DrawList_AddText(reaper.ImGui_GetWindowDrawList(ctx),x+6,y+4,colors.hint,help)
    end
    accept_dropped_files(ctx,state,chip_mod)
  end
  reaper.ImGui_SameLine(ctx)
  local has_file = false
  for _,chip in ipairs(state.manual) do
    if chip.kind=="file" then has_file=true; break end
  end
  local ready = not state.clipboard_job and not state.pending and not settings.switching(state) and (state.input:find("%S") or has_file)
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
  if hover then reaper.ImGui_SetTooltip(ctx, state.pending and "停止回复" or "发送 · Enter（Shift+Enter 换行）") end
  if state.pending and send and not state.pending.cancel_job then
    local job,err=agent_bridge.cancel_prompt(state.config,state.pending.scope)
    if job then state.pending.cancel_job=job;state.status="正在停止回复…"
    else state.status=err or "无法停止回复。" end
  elseif not state.pending and (send or enter) and ready and chip_mod.follow(state, true) then
    M.submit_prompt(state, agent_bridge)
  end
  settings.quick_model(ctx,state,agent_bridge,colors)
end

local function short(text,n)
  text=text:gsub("[%z\1-\31\127#]"," ")
  local cut=utf8.offset(text,n+1)
  return cut and (text:sub(1,cut-1).."…") or text
end

function M.input_height(ctx,text,width,frame_height,line_height)
  text=type(text)=="string" and text or ""
  width=math.max(1,size_or(width,1))
  line_height=math.max(1,size_or(line_height,16))
  frame_height=math.max(line_height,size_or(frame_height,line_height))
  -- ReaImGui's first optional numeric arguments are output refs; wrap width is
  -- the sixth argument. Passing width third silently measured a single line.
  local _,measured=reaper.ImGui_CalcTextSize(ctx,text~="" and text or " ",0,0,false,width)
  measured=size_or(measured,line_height)
  local visual=math.max(1,math.ceil(measured/line_height))
  local _,explicit=text:gsub("\n","")
  local rows=math.max(visual,explicit+1)
  return frame_height+math.min(5,rows-1)*line_height
end

local function header(ctx,state,bridge,colors)
  local book = state.book
  local w = size_or(reaper.ImGui_GetContentRegionAvail(ctx),0)
  local left = size_or(reaper.ImGui_GetCursorPosX(ctx),0)
  reaper.ImGui_AlignTextToFramePadding(ctx)
  reaper.ImGui_TextColored(ctx,colors.text_muted,"OpenReaper Agent")
  reaper.ImGui_SameLine(ctx,left+math.max(1,w-30))
  settings.draw(ctx,state,bridge)
  if book.notice then
    reaper.ImGui_TextWrapped(ctx,book.notice)
    book.notice=nil
  end

  local visible,active={},1
  for i,tab in ipairs(book.tabs) do
    if not tab.closed and not tab.archived then
      visible[#visible+1]=i
      if i==book.selected then active=#visible end
    end
  end
  local area=math.max(1,w-66)
  local slots=math.max(1,math.min(#visible,math.floor((area+3)/67)))
  local first=math.max(1,math.min(active-math.floor(slots/2),#visible-slots+1))
  local unit=math.min(148,math.max(1,math.floor((area+3)/slots)-3))
  local dl=reaper.ImGui_GetWindowDrawList(ctx)
  local x,y=reaper.ImGui_GetCursorScreenPos(ctx)
  local h=math.max(26,size_or(reaper.ImGui_GetFrameHeight(ctx),26))
  reaper.ImGui_DrawList_AddRectFilled(dl,x,y,x+w,y+h,colors.muted_fill,6)
  for j=first,first+slots-1 do
    local i=visible[j]
    local tab=book.tabs[i]
    local current=i==book.selected
    local question=tab.title or (tab.messages[1] and tab.messages[1].question) or "新对话"
    local tx,ty=reaper.ImGui_GetCursorScreenPos(ctx)
    local close_w=math.min(22,math.floor(unit/3))
    local selected=reaper.ImGui_InvisibleButton(ctx,"##tab"..i,math.max(1,unit-close_w),h)
    local hover=reaper.ImGui_IsItemHovered(ctx)
    if selected then book.selected=i; chats.persist(book) end
    if current or hover then
      local bg=current and colors.child_bg or colors.palette_row
      reaper.ImGui_DrawList_AddRectFilled(dl,tx,ty+1,tx+unit,ty+h,bg,6)
      reaper.ImGui_DrawList_AddRectFilled(dl,tx,ty+h-7,tx+unit,ty+h,bg)
    end
    if current then
      reaper.ImGui_DrawList_AddLine(dl,tx+6,ty+1,tx+unit-6,ty+1,colors.accent,2)
    end
    local title=pills.fit(ctx,question,math.max(1,unit-close_w-10))
    reaper.ImGui_DrawList_AddText(dl,tx+7,ty+math.floor((h-size_or(reaper.ImGui_GetTextLineHeight(ctx),16))/2),
      current and colors.text or colors.text_muted,title)
    if hover then reaper.ImGui_SetTooltip(ctx,question.." · 右键重命名") end
    if reaper.ImGui_BeginPopupContextItem(ctx,"rename-tab"..i) then
      local popup <close> = scope.on_exit(ctx,reaper.ImGui_EndPopup)
      if reaper.ImGui_IsWindowAppearing(ctx) then tab.rename_value=question end
      local changed,value=reaper.ImGui_InputTextWithHint(ctx,"##rename-tab"..i,"对话名称",tab.rename_value)
      if changed then tab.rename_value=value end
      if reaper.ImGui_Button(ctx,"保存名称##rename-save"..i) then
        local name=(tab.rename_value or ""):match("^%s*(.-)%s*$")
        tab.title=name~="" and short(name,64) or nil
        tab.rename_value=nil
        chats.persist(book)
        reaper.ImGui_CloseCurrentPopup(ctx)
      end
    end
    reaper.ImGui_SameLine(ctx,0,0)
    if reaper.ImGui_InvisibleButton(ctx,"##close"..i,math.max(1,close_w),h) then
      tab.closed=true
      if current then
        book.selected=visible[j-1] or visible[j+1]
        if not book.selected then chats.new(book) end
      end
      chats.persist(book)
    end
    local over=reaper.ImGui_IsItemHovered(ctx)
    if over then reaper.ImGui_SetTooltip(ctx,"收起页签，可从历史恢复") end
    local cx,cy=tx+unit-close_w/2,ty+h/2
    local ink=over and colors.accent or colors.text_muted
    reaper.ImGui_DrawList_AddLine(dl,cx-3,cy-3,cx+3,cy+3,ink,1.4)
    reaper.ImGui_DrawList_AddLine(dl,cx-3,cy+3,cx+3,cy-3,ink,1.4)
    reaper.ImGui_SameLine(ctx,0,3)
  end
  if reaper.ImGui_Button(ctx,"+##new",24) then chats.new(book) end
  if reaper.ImGui_IsItemHovered(ctx) then reaper.ImGui_SetTooltip(ctx,"新对话") end
  reaper.ImGui_SameLine(ctx)
  if reaper.ImGui_Button(ctx,"…##history",30) then reaper.ImGui_OpenPopup(ctx,"对话历史") end
  if reaper.ImGui_BeginPopup(ctx,"对话历史") then
    local popup <close> = scope.on_exit(ctx,reaper.ImGui_EndPopup)
    local listed,archived=false,false
    for i,tab in ipairs(book.tabs) do
      if not tab.archived then
        listed=true
        local question=tab.title or (tab.messages[1] and tab.messages[1].question)
        local label=(question and short(question,22) or "新对话")..(tab.closed and "（已收起）" or "")
        if reaper.ImGui_Selectable(ctx,i.." · "..label.."##history"..i,i==book.selected) then book.selected,tab.closed,tab.open=i,false,true; chats.persist(book) end
        reaper.ImGui_SameLine(ctx)
        if tab.pending then reaper.ImGui_BeginDisabled(ctx) end
        local disabled <close> = tab.pending and scope.on_exit(ctx,reaper.ImGui_EndDisabled)
        local clicked,hover=markdown.icon_button(ctx,"archive-history"..i,"archive",colors)
        if hover then reaper.ImGui_SetTooltip(ctx,"归档") end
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
  end
end

function M.draw(state, ctx, chip_mod, agent_bridge)
  local skin = studio_skin
  local style <close> = scope.style(ctx)
  skin.push_window_style(style)
  state.palette = skin.colors
  prepare_window(state, ctx, skin.layout)
  local flags = reaper.ImGui_WindowFlags_NoCollapse() | reaper.ImGui_WindowFlags_NoFocusOnAppearing()
  local visible, open = reaper.ImGui_Begin(ctx, skin.layout.title, true, flags)
  state.open = open
  if not visible then return end
  local window <close> = scope.on_exit(ctx,reaper.ImGui_End)
  -- Use the same CJK-capable face throughout the window, including the
  -- composer and settings controls, so text never jumps between font fallbacks.
  local base_font <close> = scope.font(ctx,state.fonts,"regular",15)
  if state.render_fault then
    reaper.ImGui_TextWrapped(ctx,"对话暂时无法显示。重试只会刷新面板，不会重新发送消息。")
    if reaper.ImGui_Button(ctx,"重试面板") then state.render_fault=nil end
    return
  end

  state.dock_id = reaper.ImGui_GetWindowDockID(ctx)
  local window_width,window_height = reaper.ImGui_GetWindowSize(ctx)
  state.width,state.height = size_or(window_width,0),size_or(window_height,0)
  if state.initial_dock and state.dock_id == state.initial_dock then
    reaper.SetExtState("OpenReaper.Studio", os.getenv("LAB_ROOT") and "agent_sidebar_v1" or "sidebar_v1", "1", true)
    state.initial_dock = nil
  end

  chip_mod.follow(state)
  local slash_query = M.slash_query(state.input)
  local show_palette = slash_query ~= nil
  if not show_palette then state.commands_attempted = false end
  if show_palette and not state.commands_attempted and not state.commands_job and #state.commands == 0 then
    M.refresh_commands(state, agent_bridge)
  end
  settings.update(state,agent_bridge)
  header(ctx,state,agent_bridge,skin.colors)
  if state.book.tabs[state.book.selected]~=state then return end
  M.draw_permission(ctx,state.permissions or state,agent_bridge,skin.colors)

  local width,available = reaper.ImGui_GetContentRegionAvail(ctx)
  width,available = size_or(width,0),size_or(available,0)
  local padding = 9
  local layout = pills.layout(ctx,state.chips,math.max(1,width-padding*2-2))
  state.pill_rows = size_or(layout.rows,0)
  local line = math.max(1,size_or(reaper.ImGui_GetTextLineHeight(ctx),16))
  local layout_height = size_or(layout.height,0)
  local pill_height = math.min(layout_height,3*(size_or(layout.h,16)+6))
  local frame_height = math.max(1,size_or(reaper.ImGui_GetFrameHeight(ctx),24))
  -- Account for child padding, both buttons and SameLine spacing. This is the
  -- actual width left by InputTextMultiline's negative-width reservation.
  local input_width=math.max(1,width-2*padding-frame_height*2-14)
  local input_height=M.input_height(ctx,state.input,input_width,frame_height,line)
  local box_height = pill_height + frame_height + input_height + 6 + 2*padding + 2
  local reserve = box_height + 8
  if show_palette then reserve = reserve + line + 114 end
  local height = math.max(line,available-reserve)
  reaper.ImGui_PushID(ctx,state.thread)
  local thread_id <close> = scope.on_exit(ctx,reaper.ImGui_PopID)
  do
    -- Leave a reading margin even in the compact right dock.
    local reply_style <close> = scope.style(ctx)
    reply_style:var(reaper.ImGui_StyleVar_WindowPadding(),16,8)
    local reply_visible = scope.child(ctx,"##studio_reply",0,height,nil,function()
      if #state.messages==0 and state.status=="" and not show_palette then welcome(ctx,state,skin.colors,height) end
      markdown.history(ctx,state,skin.colors)
      if state.plan then
        reaper.ImGui_TextWrapped(ctx,state.plan.summary)
        if reaper.ImGui_Button(ctx,"确认应用") then
          local _,notice=edits.apply(state.plan)
          state.status,state.plan=notice,nil
          state.messages[#state.messages].text=state.messages[#state.messages].text.."\n\n> "..notice
          state.status=""
        end
        reaper.ImGui_SameLine(ctx)
        if reaper.ImGui_Button(ctx,"取消") then state.plan=nil;state.status="已取消。" end
      end
    end)
    if reply_visible then accept_dropped_files(ctx,state,chip_mod) end
  end
  if show_palette then M.draw_slash_palette(state,ctx,slash_query,skin) end
  do
    local composer_style <close> = scope.style(ctx)
    composer_style:color(reaper.ImGui_Col_ChildBg(),skin.colors.frame_bg)
    composer_style:var(reaper.ImGui_StyleVar_WindowPadding(),padding,padding)
    local composer_visible = scope.child(ctx,"##composer",0,box_height,reaper.ImGui_ChildFlags_Borders(),function()
      if layout_height > pill_height then
        scope.child(ctx,"##attachments",0,pill_height-6,nil,function()
          local narrow_width=size_or(reaper.ImGui_GetContentRegionAvail(ctx),1)-18
          local narrow=pills.layout(ctx,state.chips,math.max(1,narrow_width))
          pills.draw(ctx,state,narrow,chip_mod,skin.colors)
        end)
      else
        pills.draw(ctx,state,layout,chip_mod,skin.colors)
      end
      composer(ctx,state,chip_mod,agent_bridge,skin.colors,input_height)
    end)
    if composer_visible then accept_dropped_files(ctx,state,chip_mod) end
  end
end

function M.refresh_commands(state, agent_bridge)
  state.commands_attempted = true
  local job, err = agent_bridge.fetch_commands(state.config)
  state.commands_job = job
  state.commands_status = err or "正在加载命令…"
end

local function merge_steps(previous,incoming)
  local old={}
  for _,step in ipairs(type(previous)=="table" and previous or {}) do
    if type(step)=="table" and type(step.id)=="string" then old[step.id]=step end
  end
  local merged={}
  for i,step in ipairs(type(incoming)=="table" and incoming or {}) do
    if type(step)=="table" and (step.kind=="thinking" or step.kind=="tool" or step.kind=="text") then
      local prior=type(step.id)=="string" and old[step.id]
      merged[i]={id=step.id,kind=step.kind,name=type(step.name)=="string" and step.name:sub(1,100) or nil,
        start_ms=tonumber(step.start_ms),duration_ms=tonumber(step.duration_ms),
        text=step.kind=="text" and type(step.text)=="string" and step.text or nil,
        complete=step.complete==true,failed=step.failed==true,expanded=prior and prior.expanded==true or false}
    end
  end
  return merged
end

M.merge_steps=merge_steps

function M.poll_jobs(state, agent_bridge)
  local commands = state.commands_job and agent_bridge.poll(state.commands_job)
  if commands then
    state.commands_job = nil
    state.commands = commands.commands or {}
    state.commands_status = commands.message or commands.text or ""
  end
  local clip = state.clipboard_job and agent_bridge.poll(state.clipboard_job)
  if clip then
    state.clipboard_job=nil
    local warning=clip.text
    for _,file in ipairs(clip.files or {}) do
      local ok,err=chips_api.add_file(state,file.path,file)
      if not ok then warning=err end
    end
    if warning or clip.files then state.status=warning or "" end
  end
  local job = state.pending
  if not job then return end
  if not job.obsolete and job.project ~= reaper.EnumProjects(-1,"") then
    job.obsolete = true
    if not job.cancel_job and not job.cancel_requested then
      job.cancel_job = agent_bridge.cancel_prompt(state.config, job.scope)
    end
  end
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
  if job.entry and not job.obsolete then
    if job.delta then job.entry.text, state.scroll = job.delta,true end
    if type(job.steps)=="table" then job.entry.steps=merge_steps(job.entry.steps,job.steps) end
    job.entry.tool=job.tool
  end
  if not result or job.cancel_job then return end
  state.pending = nil
  if job.obsolete then
    job.entry.tool,job.entry.text=nil,"工程已切换，本轮已停止。请核对原工程的操作结果。"
    chats.persist(state.book)
    return
  end
  job.entry.tools = result.timing and result.timing.tools
  if type(result.steps)=="table" then job.entry.steps=merge_steps(job.entry.steps,result.steps) end
  job.entry.tool=nil
  job.entry.elapsed = math.max(0,reaper.time_precise()-(job.started or reaper.time_precise()))
  local function restore_draft()
    if state.input~="" or state.project~=reaper.EnumProjects(-1,"") then return end
    for _,chip in ipairs(state.manual) do if chip.kind=="file" then return end end
    state.input=job.message
    for _,chip in ipairs(job.snapshot) do
      if chip.kind=="file" then state.manual[#state.manual+1]=chip end
    end
    state.next_scan=nil
  end
  if result.cancelled or job.cancel_requested then
    if result.ok and result.mode=="http_rpc" then
      state.last_reply=result.text
      job.entry.text=result.text
    elseif job.delta then
      job.entry.text=job.delta
    end
    job.delta=nil
    state.status="已停止回复。"
    restore_draft()
  elseif result.ok and result.mode == "http_rpc" and type(result.text) == "string" then
    state.last_reply = result.text
    job.entry.text, state.scroll = result.text,true
    job.delta=nil
    state.status = ""
    if result.edit and result.edit.operation=="undo" and result.edit.turn==job.turn then
      local ok,notice=edits.undo(job)
      job.entry.text,state.last_reply=notice,notice
    elseif result.edit then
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
    restore_draft()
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
  scope.child(ctx,"##slash_palette",0,96,1,function()
    if #filtered == 0 then
      reaper.ImGui_TextColored(ctx, skin.colors.text_muted, "输入关键词筛选命令")
    else
      local max_rows = 6
      for i = 1, math.min(#filtered, max_rows) do
        local cmd = filtered[i]
        local label = "/" .. (cmd.name or "?")
        local desc = cmd.description or ""
        local row_style <close> = scope.style(ctx)
        row_style:color(reaper.ImGui_Col_Header(), skin.colors.palette_row)
        row_style:color(reaper.ImGui_Col_HeaderHovered(), skin.colors.palette_row_hover)
        if reaper.ImGui_Selectable(ctx, label .. "  " .. desc .. "##slash" .. tostring(i)) then
          state.input = "/" .. (cmd.name or "")
          state.status = ""
        end
      end
      if #filtered > max_rows then
        reaper.ImGui_TextColored(ctx, skin.colors.text_muted, string.format("+%d more…", #filtered - max_rows))
      end
    end
  end)
end

function M.submit_prompt(state, agent_bridge)
  local message = state.input:match("^%s*(.-)%s*$")
  if state.pending or settings.switching(state) then return end
  if state.project~=reaper.EnumProjects(-1,"") then state.status="工程已切换，请重新发送。" return end
  local scope = chats.scope(state)
  local chips,attachments,kept={},{},{}
  for _,chip in ipairs(state.chips) do
    if chip.kind=="file" then
      if not reaper.file_exists(chip.data.path) then
        state.status="附件已失效，请移除或重新选择："..chip.label
        return
      end
      attachments[#attachments+1]=chip.label
    else
      kept[#kept+1]=chip
    end
    chips[#chips+1]=chip
  end
  if message=="" and #attachments==0 then state.status="请先输入消息或添加附件。" return end
  if message=="" then message="请检查我附上的文件。" end
  local ambient=chips_api.ambient(state.project)
  local job, err = agent_bridge.send_prompt(state.config, message, chips, scope, ambient)
  if not job then state.status = err return end
  job.project, job.message, job.turn, job.scope = state.project, message, scope.turn, scope
  job.undo_label=ambient.undo_label
  job.revision=reaper.GetProjectStateChangeCount(state.project)
  job.started = reaper.time_precise()
  job.snapshot = chips
  job.entry = {question=message,text="",attachments=attachments,steps={}}
  if not state.title or state.title=="" then state.title=message end
  state.messages[#state.messages+1] = job.entry
  chats.persist(state.book)
  state.plan, state.scroll, state.just_sent = nil,true,true
  state.pending = job
  state.last_message, state.last_reply = message, ""
  state.status = ""
  state.input = ""
  state.chips,state.next_scan=kept,nil
  for i=#state.manual,1,-1 do
    if state.manual[i].kind=="file" then table.remove(state.manual,i) end
  end
end

function M.draw_attach_menu(state, ctx, chip_mod)
  local button_size=size_or(reaper.ImGui_GetFrameHeight(ctx),24)
  if reaper.ImGui_Button(ctx, "+##attach", button_size) then
    local ok,path=reaper.GetUserFileNameForRead("","添加本机文件","")
    if ok then
      local _,err=chip_mod.add_file(state,path)
      state.status=err or ""
    end
  end
  if reaper.ImGui_IsItemHovered(ctx) then reaper.ImGui_SetTooltip(ctx, "添加文件 · 右键添加工程引用") end
  if reaper.ImGui_BeginPopupContextItem(ctx,"studio_attach_ctx") then
    local popup <close> = scope.on_exit(ctx,reaper.ImGui_EndPopup)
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
          state.status = err or "无法添加引用。"
        end
      end
    end
  end
end

return M
