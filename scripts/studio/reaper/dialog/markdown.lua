local M = {}

local function attachment_names(entry)
  local names={}
  for _,file in ipairs(entry.attachments or {}) do
    local label=type(file)=="table" and file.label or file
    if type(label)=="string" then names[#names+1]=label end
  end
  return table.concat(names,"、")
end

function M.export(state)
  if #state.messages==0 then return end
  local dir=dofile(debug.getinfo(1,"S").source:match("^@(.+/)").."paths.lua").studio_dir().."/markdown"
  reaper.RecursiveCreateDirectory(dir,0)
  local path=dir.."/"..state.thread.."-"..reaper.genGuid():gsub("[{}]","")..".md"
  local file=io.open(path,"w")
  if not file then state.status="文档保存失败。" return end
  local ok=file:write("# ",state.book.name,"\n\n")
  for _,entry in ipairs(state.messages) do
    ok=ok and file:write("## 你\n\n",entry.question,
      entry.attachments and #entry.attachments>0 and ("\n\n附件："..attachment_names(entry)) or "","\n\n## Agent\n\n",entry.text,"\n\n")
  end
  local closed=file:close()
  state.status=ok and closed and ("已保存到 "..path) or "文档保存失败。"
  state.scroll=true
end

return M
