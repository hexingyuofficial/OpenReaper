-- Preserve the exact source for copying and export. No HTML or links are executed.
local M = {}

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
    elseif line:match("^#+%s") then blocks[#blocks+1]={"heading",line:gsub("^#+%s+","")}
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
  reaper.ImGui_PushStyleColor(ctx,reaper.ImGui_Col_Text(),color)
  reaper.ImGui_TextWrapped(ctx,line)
  reaper.ImGui_PopStyleColor(ctx)
end

local function grid(ctx,rows,c)
  local flags=reaper.ImGui_TableFlags_BordersInnerH() | reaper.ImGui_TableFlags_RowBg()
    | reaper.ImGui_TableFlags_SizingStretchSame() | reaper.ImGui_TableFlags_NoSavedSettings()
  local cols=#rows[1]
  local width=reaper.ImGui_GetContentRegionAvail(ctx)
  local inner=math.max(width,cols*92)
  if inner>width then flags=flags | reaper.ImGui_TableFlags_ScrollX() end
  reaper.ImGui_PushStyleColor(ctx,reaper.ImGui_Col_TableRowBgAlt(),c.muted_fill)
  reaper.ImGui_PushStyleColor(ctx,reaper.ImGui_Col_TableBorderLight(),c.border)
  local h=inner>width and math.min(230,48+#rows*48) or 0
  if reaper.ImGui_BeginTable(ctx,"##grid",cols,flags,0,h,inner) then
    for i,row in ipairs(rows) do
      reaper.ImGui_TableNextRow(ctx)
      for j=1,cols do
        reaper.ImGui_TableNextColumn(ctx)
        rich(ctx,row[j] or "",i==1 and c.accent or c.text,c)
      end
    end
    reaper.ImGui_EndTable(ctx)
  end
  reaper.ImGui_PopStyleColor(ctx,2)
end

local function show(ctx,message,colors)
  if message.parsed~=message.text then
    message.blocks,message.parsed=M.blocks(message.text),message.text
  end
  for index,block in ipairs(message.blocks) do
    local kind,line=block[1],block[2]
    reaper.ImGui_PushID(ctx,index)
    if kind=="rule" then reaper.ImGui_Separator(ctx)
    elseif kind=="table" then grid(ctx,line,colors)
    elseif kind=="code" then
      reaper.ImGui_PushStyleColor(ctx,reaper.ImGui_Col_ChildBg(),colors.frame_bg)
      local flags=reaper.ImGui_ChildFlags_Borders() | reaper.ImGui_ChildFlags_AutoResizeY()
      if reaper.ImGui_BeginChild(ctx,"##code",0,0,flags) then
        reaper.ImGui_TextColored(ctx,colors.text_muted,block[3])
        reaper.ImGui_SameLine(ctx)
        if reaper.ImGui_SmallButton(ctx,"复制代码") then reaper.ImGui_SetClipboardText(ctx,line) end
        reaper.ImGui_Separator(ctx)
        reaper.ImGui_TextWrapped(ctx,line)
        reaper.ImGui_EndChild(ctx)
      end
      reaper.ImGui_PopStyleColor(ctx)
    else
      local color=kind=="heading" and colors.accent or (kind=="quote" and colors.text_muted or colors.text)
      rich(ctx,line,color,colors)
      if kind=="heading" then reaper.ImGui_Separator(ctx) end
    end
    reaper.ImGui_PopID(ctx)
  end
end
function M.history(ctx,state,colors)
  local near_end=reaper.ImGui_GetScrollMaxY(ctx)-reaper.ImGui_GetScrollY(ctx)<32
  for i,entry in ipairs(state.messages) do
    if i>1 then reaper.ImGui_Separator(ctx) end
    reaper.ImGui_TextColored(ctx,colors.text_muted,"你")
    reaper.ImGui_TextWrapped(ctx,entry.question)
    reaper.ImGui_Spacing(ctx)
    reaper.ImGui_TextColored(ctx,colors.accent,"Studio")
    if entry.text~="" then
      reaper.ImGui_SameLine(ctx)
      if reaper.ImGui_SmallButton(ctx,"复制 MD##"..i) then reaper.ImGui_SetClipboardText(ctx,entry.text) end
      reaper.ImGui_PushID(ctx,i)
      show(ctx,entry,colors)
      reaper.ImGui_PopID(ctx)
    end
  end
  if state.pending then
    local dots=string.rep("·",1+math.floor(reaper.time_precise()*3)%3)
    reaper.ImGui_TextColored(ctx,colors.accent,"生成中 "..dots)
  end
  if state.status~="" then reaper.ImGui_TextWrapped(ctx,state.status) end
  if state.scroll then
    if near_end or state.just_sent then reaper.ImGui_SetScrollHereY(ctx,1) end
    state.just_sent=nil
    state.scroll=false
  end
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
    ok=ok and file:write("## 你\n\n",entry.question,"\n\n## Studio\n\n",entry.text,"\n\n")
  end
  local closed=file:close()
  state.status=ok and closed and ("已保存到 "..path) or "文档保存失败。"
  state.scroll=true
end

return M
