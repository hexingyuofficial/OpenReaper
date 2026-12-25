-- Preserve the exact source for copying and export. No HTML or links are executed.
local M = {}

local dir = debug.getinfo(1, "S").source:match("^@(.+)/[^/]+$")
local scope = dofile(dir .. "/ui_scope.lua")
local size_or = scope.size
local fit = dofile(dir .. "/selection_pills.lua").fit

local function cells(line)
  if not line or not line:find("|",1,true) then return end
  local values={}
  line=line:gsub("^%s*|",""):gsub("|%s*$",""):gsub("\\|","\1")
  for value in (line.."|"):gmatch("(.-)|") do
    values[#values+1]=value:match("^%s*(.-)%s*$"):gsub("\1","|")
  end
  if #values>0 and #values<=16 then return values end
end

local function table_header(line,next_line)
  local header,rule=cells(line),cells(next_line)
  if not header or not rule or #header~=#rule then return end
  for _,v in ipairs(rule) do if not v:match("^:?%-+:?$") then return end end
  return header
end

function M.blocks(text)
  local blocks,lines={},{}
  for line in (text.."\n"):gmatch("([^\n]*)\n") do lines[#lines+1]=line:gsub("\r$","") end
  local i=1
  while i<=#lines do
    local line=lines[i]
    local fence=line:match("^%s*(```+)") or line:match("^%s*(~~~+)")
    local head=table_header(line,lines[i+1])
    if fence then
      local code={}
      i=i+1
      while i<=#lines and not lines[i]:match("^%s*"..fence..fence:sub(1,1).."*%s*$") do
        code[#code+1]=lines[i]
        i=i+1
      end
      blocks[#blocks+1]={"code",table.concat(code,"\n"),line:match("([%w_+#.-]+)%s*$") or "代码"}
    elseif head then
      local rows={head}
      i=i+2
      while i<=#lines do
        local row=cells(lines[i])
        if not row then break end
        rows[#rows+1]=row
        i=i+1
      end
      blocks[#blocks+1]={"table",rows}
      i=i-1
    elseif line:match("^#+%s") then blocks[#blocks+1]={"heading",(line:gsub("^#+%s+","")),#line:match("^#+")}
    elseif line:match("^%s*%d+[.)]%s") then blocks[#blocks+1]={"bullet",line}
    elseif line:match("^%s*[-+*]%s") then blocks[#blocks+1]={"bullet",line:gsub("^%s*[-+*]%s+","• ")}
    elseif line:match("^>%s*") then blocks[#blocks+1]={"quote",line:gsub("^>%s*","│ ")}
    elseif line:match("^%s*%-%-%-+%s*$") then blocks[#blocks+1]={"rule",""}
    else blocks[#blocks+1]={"text",line} end
    i=i+1
  end
  return blocks
end

local function rich(ctx,line,color,colors)
  if line=="" then reaper.ImGui_Spacing(ctx) return end
  if line:match("^%*%*.-%*%*$") or line:match("^`[^`]+`$") then color=colors.accent end
  line=line:gsub("%*%*(.-)%*%*","%1"):gsub("`([^`]+)`","%1")
  local style <close> = scope.style(ctx)
  style:color(reaper.ImGui_Col_Text(),color)
  reaper.ImGui_TextWrapped(ctx,line)
end

local function grid(ctx,rows,c)
  local flags=reaper.ImGui_TableFlags_BordersInnerH() | reaper.ImGui_TableFlags_RowBg()
    | reaper.ImGui_TableFlags_SizingStretchSame() | reaper.ImGui_TableFlags_NoSavedSettings()
  local cols=#rows[1]
  local width=size_or(reaper.ImGui_GetContentRegionAvail(ctx),0)
  local inner=math.max(width,cols*92)
  if inner>width then flags=flags | reaper.ImGui_TableFlags_ScrollX() end
  local style <close> = scope.style(ctx)
  style:color(reaper.ImGui_Col_TableRowBgAlt(),c.muted_fill)
  style:color(reaper.ImGui_Col_TableBorderLight(),c.border)
  local h=inner>width and math.min(230,48+#rows*48) or 0
  if reaper.ImGui_BeginTable(ctx,"##grid",cols,flags,0,h,inner) then
    local grid_scope <close> = scope.on_exit(ctx,reaper.ImGui_EndTable)
    for i,row in ipairs(rows) do
      reaper.ImGui_TableNextRow(ctx)
      for j=1,cols do
        reaper.ImGui_TableNextColumn(ctx)
        rich(ctx,row[j] or "",i==1 and c.accent or c.text,c)
      end
    end
  end
end

local function show(ctx,message,colors,fonts)
  if message.parsed~=message.text then
    message.blocks,message.parsed=M.blocks(message.text),message.text
  end
  for index,block in ipairs(message.blocks) do
    local kind,line=block[1],block[2]
    reaper.ImGui_PushID(ctx,index)
    local block_id <close> = scope.on_exit(ctx,reaper.ImGui_PopID)
    if kind=="rule" then reaper.ImGui_Separator(ctx)
    elseif kind=="table" then grid(ctx,line,colors)
    elseif kind=="code" then
      local style <close> = scope.style(ctx)
      style:color(reaper.ImGui_Col_ChildBg(),colors.frame_bg)
      local flags=reaper.ImGui_ChildFlags_Borders() | reaper.ImGui_ChildFlags_AutoResizeY()
      scope.child(ctx,"##code",0,0,flags,function()
        reaper.ImGui_TextColored(ctx,colors.text_muted,block[3])
        reaper.ImGui_SameLine(ctx)
        if reaper.ImGui_SmallButton(ctx,"复制代码") then reaper.ImGui_SetClipboardText(ctx,line) end
        reaper.ImGui_Separator(ctx)
        reaper.ImGui_TextWrapped(ctx,line)
      end)
    else
      local heading=kind=="heading"
      local emphasis=line:match("^%*%*.-%*%*$")
      local size=heading and (block[3]==1 and 20 or block[3]==2 and 18 or 16) or 16
      local face <close> = scope.font(ctx,fonts,(heading or emphasis) and "bold" or "regular",size)
      if heading and index>1 then reaper.ImGui_Spacing(ctx) end
      if kind=="bullet" or kind=="quote" then
        reaper.ImGui_SetCursorPosX(ctx,size_or(reaper.ImGui_GetCursorPosX(ctx),0)+10)
      end
      rich(ctx,line,kind=="quote" and colors.cyan or colors.text,colors)
      if heading then reaper.ImGui_Spacing(ctx) end
    end
  end
end

local function icon_button(ctx,id,kind,colors)
  local size=kind=="settings" and 30 or 22
  local clicked=reaper.ImGui_InvisibleButton(ctx,"##"..id,size,size)
  local x,y=reaper.ImGui_GetItemRectMin(ctx)
  local hover=reaper.ImGui_IsItemHovered(ctx)
  local color=hover and colors.accent or colors.text_muted
  local dl=reaper.ImGui_GetWindowDrawList(ctx)
  local function line(x1,y1,x2,y2)
    reaper.ImGui_DrawList_AddLine(dl,x+x1,y+y1,x+x2,y+y2,color,1.35)
  end
  if kind=="settings" then
    local cx,cy=size/2,size/2
    reaper.ImGui_DrawList_AddCircle(dl,x+cx,y+cy,6,color,12,1.4)
    reaper.ImGui_DrawList_AddCircleFilled(dl,x+cx,y+cy,2,color,8)
    for i=0,7 do
      local a=i*math.pi/4
      reaper.ImGui_DrawList_AddLine(dl,x+cx+math.cos(a)*8,y+cy+math.sin(a)*8,
        x+cx+math.cos(a)*10,y+cy+math.sin(a)*10,color,1.6)
    end
  elseif kind=="archive" then
    line(4,6,18,6);line(5,7,5,18);line(17,7,17,18);line(5,18,17,18)
    line(8,12,14,12);line(11,9,11,15);line(9,13,11,15);line(13,13,11,15)
  else
    line(8,5,16,5);line(16,5,16,15);line(16,15,8,15);line(8,15,8,5)
    line(5,8,13,8);line(13,8,13,18);line(13,18,5,18);line(5,18,5,8)
  end
  return clicked,hover
end

local function user_bubble(ctx,entry,index,colors,fonts)
  local avail=size_or(reaper.ImGui_GetContentRegionAvail(ctx),0)
  local attachment_line=""
  if type(entry.attachments)=="table" and #entry.attachments>0 then
    local names={}
    for _,name in ipairs(entry.attachments) do
      if type(name)=="string" then names[#names+1]=name end
    end
    if #names>0 then attachment_line="附件 · "..table.concat(names,"、") end
  end
  -- CalcTextSize can return width, height, nil, nil. Never expand its
  -- optional results into a variadic comparison such as math.max.
  local question_width=size_or(reaper.ImGui_CalcTextSize(ctx,entry.question or ""),0)
  local attachment_width=size_or(reaper.ImGui_CalcTextSize(ctx,attachment_line),0)
  local text_width=math.max(question_width,attachment_width)
  local bubble=math.min(avail,math.max(30,math.min(avail*0.86,text_width+22)))
  local origin=size_or(reaper.ImGui_GetCursorPosX(ctx),0)
  reaper.ImGui_SetCursorPosX(ctx,origin+math.max(0,avail-bubble))
  do
    local style <close> = scope.style(ctx)
    style:color(reaper.ImGui_Col_ChildBg(),colors.chip)
    style:color(reaper.ImGui_Col_Border(),colors.border)
    style:var(reaper.ImGui_StyleVar_WindowPadding(),10,7)
    local flags=reaper.ImGui_ChildFlags_Borders() | reaper.ImGui_ChildFlags_AutoResizeY()
    scope.child(ctx,"##user-bubble"..index,bubble,0,flags,function()
      local body <close> = scope.font(ctx,fonts,"regular",15)
      if attachment_line~="" then
        local attachment_style <close> = scope.style(ctx)
        attachment_style:color(reaper.ImGui_Col_Text(),colors.chip_text)
        reaper.ImGui_TextWrapped(ctx,fit(ctx,attachment_line,math.max(1,bubble-22)))
        if reaper.ImGui_IsItemHovered(ctx) then reaper.ImGui_SetTooltip(ctx,attachment_line) end
        reaper.ImGui_Spacing(ctx)
      end
      reaper.ImGui_TextWrapped(ctx,entry.question or "")
    end)
  end
  reaper.ImGui_SetCursorPosX(ctx,origin+math.max(0,avail-24))
  local clicked,hover=icon_button(ctx,"copy-user"..index,"copy",colors)
  if hover then reaper.ImGui_SetTooltip(ctx,"复制消息") end
  if clicked then reaper.ImGui_SetClipboardText(ctx,entry.question or "") end
end

local function duration(seconds)
  seconds=math.max(0,math.floor((seconds or 0)+0.5))
  if seconds<60 then return "用时 "..seconds.." 秒" end
  local minutes=math.floor(seconds/60)
  local remainder=seconds%60
  return "用时 "..minutes.." 分"..(remainder>0 and (" "..remainder.." 秒") or "")
end

local function step_duration(ms)
  if type(ms)~="number" then return "进行中" end
  return ms>=1000 and (string.format("%.1f 秒",ms/1000)) or (math.max(0,math.floor(ms)).." 毫秒")
end

local function draw_step(ctx,step,index,colors,fonts)
  reaper.ImGui_PushID(ctx,tostring(step.id or index))
  local row_id <close> = scope.on_exit(ctx,reaper.ImGui_PopID)
  local label <close> = scope.font(ctx,fonts,"regular",12)
  local is_tool=step.kind=="tool"
  local prefix=is_tool and ">_" or "*"
  local title=is_tool and ("命令 · "..tostring(step.name or "工具")) or "思考"
  local elapsed=step.complete and step.duration_ms or nil
  local state=step.failed and " · 失败" or step.complete and " · 完成" or " · 进行中"
  local color=step.failed and colors.lilac or is_tool and colors.cyan or colors.text_muted
  local row=fit(ctx,title.." · "..step_duration(elapsed)..state,
    math.max(0,size_or(reaper.ImGui_GetContentRegionAvail(ctx),0)-18))
  reaper.ImGui_TextColored(ctx,color,prefix)
  reaper.ImGui_SameLine(ctx,0,6)
  local step_style <close> = scope.style(ctx)
  step_style:color(reaper.ImGui_Col_Text(),colors.text_muted)
  local clicked=reaper.ImGui_SmallButton(ctx,row.."##toggle")
  if clicked then step.expanded=not step.expanded end
  if reaper.ImGui_IsItemHovered(ctx) then reaper.ImGui_SetTooltip(ctx,is_tool and tostring(step.name or "") or "思考状态") end
  if step.expanded then
    reaper.ImGui_Indent(ctx,14)
    if is_tool then
      reaper.ImGui_TextColored(ctx,colors.text_muted,
        "已调用 "..tostring(step.name or "REAPER 工具")..(step.failed and "，未能确认完成。" or (step.complete and "，已返回结果。" or "，正在执行。")))
    else
      reaper.ImGui_TextColored(ctx,colors.text_muted,
        "正在梳理你的要求和工程上下文。模型内部推理不显示；工具调用和结果状态会逐项列出。")
    end
    reaper.ImGui_Unindent(ctx,14)
  end
end

local function draw_timeline(ctx,entry,colors,fonts)
  local steps=type(entry.steps)=="table" and entry.steps or {}
  local has_text_segments=false
  if #steps==0 and type(entry.tools)=="table" then
    for i,tool in ipairs(entry.tools) do
      draw_step(ctx,{id="legacy-"..i,kind="tool",name=tool.name,complete=true,
        failed=tool.failed,duration_ms=tool.ms},i,colors,fonts)
    end
  else
    for i,step in ipairs(steps) do
      if step.kind=="text" then
        has_text_segments=true
        if type(step.text)=="string" and step.text~="" then show(ctx,step,colors,fonts) end
      else
        draw_step(ctx,step,i,colors,fonts)
      end
    end
  end
  return has_text_segments
end

M.icon_button=icon_button

function M.history(ctx,state,colors)
  local body <close> = scope.font(ctx,state.fonts,"regular",16)
  local spacing <close> = scope.style(ctx)
  spacing:var(reaper.ImGui_StyleVar_ItemSpacing(),7,8)
  local scroll_max=size_or(reaper.ImGui_GetScrollMaxY(ctx),0)
  local scroll_y=size_or(reaper.ImGui_GetScrollY(ctx),0)
  local near_end=scroll_max-scroll_y<32
  for i,entry in ipairs(state.messages) do
    if i>1 then reaper.ImGui_Separator(ctx) end
    user_bubble(ctx,entry,i,colors,state.fonts)
    reaper.ImGui_Spacing(ctx)
    local has_text_segments=draw_timeline(ctx,entry,colors,state.fonts)
    if #(entry.steps or {})>0 then reaper.ImGui_Spacing(ctx) end
    if entry.text~="" then
      if not has_text_segments then
        do
          reaper.ImGui_PushID(ctx,i)
          local message_id <close> = scope.on_exit(ctx,reaper.ImGui_PopID)
          show(ctx,entry,colors,state.fonts)
        end
      end
      local origin=size_or(reaper.ImGui_GetCursorPosX(ctx),0)
      local width=size_or(reaper.ImGui_GetContentRegionAvail(ctx),0)
      reaper.ImGui_SetCursorPosX(ctx,origin+math.max(0,width-24))
      local clicked,hover=icon_button(ctx,"copy-reply"..i,"copy",colors)
      if hover then reaper.ImGui_SetTooltip(ctx,"复制回复") end
      if clicked then reaper.ImGui_SetClipboardText(ctx,entry.text) end
    end
    if entry.elapsed then
      local meta <close> = scope.font(ctx,state.fonts,"regular",12)
      reaper.ImGui_TextColored(ctx,colors.text_muted,duration(entry.elapsed))
    end
  end
  if state.pending then M.pending_status(ctx,state,colors) end
  if state.status~="" then reaper.ImGui_TextWrapped(ctx,state.status) end
  if state.scroll then
    if near_end or state.just_sent then reaper.ImGui_SetScrollHereY(ctx,1) end
    state.just_sent=nil
    state.scroll=false
  end
end

function M.pending_status(ctx,state,colors)
  local label <close> = scope.font(ctx,state.fonts,"regular",11)
  local dots=string.rep(".",math.floor(reaper.time_precise()*2)%4)
  reaper.ImGui_TextColored(ctx,colors.text_muted,"思考中"..dots)
end

function M.export(state)
  if #state.messages==0 then return end
  local dir=os.getenv("HOME").."/.openreaper/studio/markdown"
  reaper.RecursiveCreateDirectory(dir,0)
  local path=dir.."/"..state.thread.."-"..reaper.genGuid():gsub("[{}]","")..".md"
  local file=io.open(path,"w")
  if not file then state.status="文档保存失败。" return end
  local ok=file:write("# ",state.book.name,"\n\n")
  for _,entry in ipairs(state.messages) do
    ok=ok and file:write("## 你\n\n",entry.question,
      entry.attachments and #entry.attachments>0 and ("\n\n附件："..table.concat(entry.attachments,"、")) or "","\n\n## Agent\n\n",entry.text,"\n\n")
  end
  local closed=file:close()
  state.status=ok and closed and ("已保存到 "..path) or "文档保存失败。"
  state.scroll=true
end

return M
