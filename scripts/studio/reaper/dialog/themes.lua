-- REAPER reports a virtual .ReaperTheme path for .ReaperThemeZip files.
local M={}
local folder=reaper.GetResourcePath().."/ColorThemes"
local function theme_key(file)
  return file:lower():gsub("%.reaperthemezip$",".reapertheme")
end

local function files()
  reaper.EnumerateFiles(folder,-1)
  local result={}
  local i=0
  while true do
    local file=reaper.EnumerateFiles(folder,i)
    if not file then break end
    local lower=file:lower()
    if file:sub(1,1)~="." and (lower:match("%.reapertheme$") or lower:match("%.reaperthemezip$")) then
      result[#result+1]=file
    end
    i=i+1
  end
  table.sort(result)
  return result
end

local function current(list)
  local path=reaper.GetLastColorThemeFile()
  for _,file in ipairs(list) do
    if path==folder.."/"..file then return file end
  end
  for _,file in ipairs(list) do
    if theme_key(path)==theme_key(folder.."/"..file) then return file end
  end
  return path
end

function M.read()
  local list=files()
  local colors={}
  for _,key in ipairs({"col_main_bg2","col_main_text2","col_arrangebg","col_tr1_bg","col_tr2_bg",
      "col_gridlines","col_cursor","col_mi_bg","col_mi_bg2"}) do
    local color=reaper.GetThemeColor(key,0)
    if color~=-1 then colors[key]=string.format("#%02X%02X%02X",reaper.ColorFromNative(color)) end
  end
  return {ok=true,current=current(list),installed=list,colors=colors,folder=folder}
end

function M.resolve(file)
  local list=files()
  for _,candidate in ipairs(list) do
    if candidate==file then
      local old=current(list)
      return {name=candidate,id=folder.."/"..candidate,previous=old}
    end
  end
  error("主题不在已安装列表中，请先读取主题并使用完整文件名。")
end

function M.apply(target)
  assert(reaper.GetPlayState() & 4 == 0,"正在录音，未切换主题。")
  reaper.OpenColorThemeFile(target.id)
  local state=M.read()
  state.previous=target.previous
  if state.current~=target.name then
    state.ok=false
    state.message="REAPER 未切换到指定主题，请检查文件。"
  end
  return state
end
return M
