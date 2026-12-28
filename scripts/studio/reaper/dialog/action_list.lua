-- Keep Action List dispatch on the REAPER UI thread. Only live Studio turns
-- are polled. Never execute action text, script paths or unregistered IDs.
local dir=debug.getinfo(1,"S").source:match("^@(.+)/[^/]+$")
local json=dofile(dir.."/json.lua")
local forge=dofile(dir.."/forge.lua")
local themes=dofile(dir.."/themes.lua")
local private=dofile(dir.."/paths.lua").studio_dir().."/private/"
local M={forge=forge}
local sections={main=0,midi_editor=32060,midi_event_list=32061,crossfade_editor=32062,media_explorer=32063}
local labels={main="主窗口",midi_editor="MIDI 编辑器",midi_event_list="MIDI 事件列表"}

local function named(id)
  local s=reaper.ReverseNamedCommandLookup(id)
  if s and s~="" then return s:sub(1,1)=="_" and s or "_"..s end
end

local function search(r,section)
  local rows,terms={},{}
  for word in r.query:lower():gmatch("%S+") do terms[#terms+1]=word end
  local i=r.cursor
  local result={ok=true,section=r.section,items=rows}
  while i<r.cursor+20000 do
    local id,name=reaper.kbd_enumerateActions(section,i)
    if not id or id<=0 then return result end
    local token=named(id)
    local text=(id.." "..(name or "").." "..(token or "")):lower()
    local hit=true
    for _,term in ipairs(terms) do if not text:find(term,1,true) then hit=false; break end end
    if hit then
      if #rows>=20 then break end
      rows[#rows+1]={command_id=id,named_command=token,display_name=name}
    end
    i=i+1
  end
  result.next_cursor=i
  return result
end

local function resolve(r,section)
  assert(labels[r.section],"该分区只支持查询。")
  local id=tonumber(r.command)
  if not id then
    local token=r.command
    assert(type(token)=="string" and token:match("^[%w_-]+$"),"无效命令名。")
    id=reaper.NamedCommandLookup(token:sub(1,1)=="_" and token or "_"..token)
  end
  assert(id and id>0 and id<=2147483647 and math.tointeger(id),"找不到动作。")
  local name=reaper.kbd_getTextFromCmd(id,section)
  assert(name and name:find("%S"),"该分区未安装这个动作。")
  local editor,take
  if r.section~="main" then
    editor=reaper.MIDIEditor_GetActive()
    assert(editor and reaper.MIDIEditor_GetMode(editor)==(r.section=="midi_editor" and 0 or 1),"请先打开对应的 MIDI 编辑器。")
    take=reaper.MIDIEditor_GetTake(editor)
    assert(take and reaper.ValidatePtr2(0,take,"MediaItem_Take*"),"MIDI 编辑器不属于当前工程。")
  end
  return {id=id,name=name,token=named(id),editor=editor,take=take}
end

local function finish(job,a,reply)
  job.action=nil
  local f=io.open(a.reply..".tmp","w")
  if f then
    f:write(json.encode(reply))
    f:close()
    os.rename(a.reply..".tmp",a.reply)
  end
end

local function handle(tab,job,a,answer)
  local r=a.r
  assert(r.turn==job.turn and r.thread==tab.thread and r.project==tab.book.project_id
    and job.project==reaper.EnumProjects(-1,"") and not job.obsolete and not job.cancel_job
    and not job.cancel_requested and not job.finished_result,"工程已切换或本轮已停止。")
  assert(os.time()<r.expires,"动作请求已过期。")
  if r.operation=="midi" then
    local waiting=assert(io.open(a.reply..".waiting","w"))
    waiting:write(r.id)
    waiting:close()
    assert(os.remove(a.file),"MIDI 导入已取消。")
    a.claimed=true
    return dofile(dir.."/midi_import.lua").apply(r.midi)
  end
  local plugin=r.operation=="forge"
  if plugin and r.patch.action=="create_graph_v1" then
    assert(r.patch.graph and r.patch.compiled,"缺少 Forge 节点图或编译结果。")
    r.patch.action="create"
  end
  if plugin and r.patch.action=="library" then return forge.library() end
  if plugin and r.patch.action=="recall" then return forge.library(assert(r.patch.id)) end
  if plugin and r.patch.action=="list" then return forge.list() end
  if plugin and r.patch.action=="open" then
    forge.open(r.patch.id)
    return {ok=true,editor_open=true}
  end
  if plugin then assert(r.patch.action=="create" or r.patch.action=="artwork" or r.patch.action=="panel","未知 Forge 操作。") end
  local theme=r.operation=="theme"
  if theme and r.file==nil then return themes.read() end
  local section
  if not plugin and not theme then section=assert(reaper.SectionFromUniqueID(assert(sections[r.section])),"找不到动作分区。") end
  if r.operation=="search" then return search(r,section) end
  assert(plugin or theme or r.operation=="run","未知动作请求。")
  if answer==false or (type(answer)=="table" and answer.confirmed==false) then return {ok=false,message="用户拒绝本次操作，不要重试。"} end
  local target=plugin and forge.prepare(r.patch) or theme and themes.resolve(r.file) or resolve(r,section)
  if a.target then
    local old=a.target
    assert((answer==true or (plugin and type(answer)=="table" and answer.confirmed==true))
      and old.id==target.id and old.token==target.token and old.name==target.name
      and old.track==target.track and old.previous==target.previous and old.editor==target.editor and old.take==target.take and a.revision==reaper.GetProjectStateChangeCount(job.project),
      "主题、动作或工程已变化，请重新确认。")
  else
    local q=tab.book.quick
    a.policy=plugin and (q and q.value and q.value.forgeSavePolicy or "ask")
    if a.policy=="ask" or not (q and not q.job and q.value and q.value.permissionMode=="full") then
      local waiting=assert(io.open(a.reply..".waiting","w"))
      waiting:write(r.id)
      waiting:close()
      a.target=target
      a.revision=reaper.GetProjectStateChangeCount(job.project)
      a.prompt=plugin and {id=r.id,title=target.edit and (target.message:find("界面",1,true) and "更新插件界面？" or "更新插件贴图？") or "生成 Forge 插件？",
        message=target.name.."\n"..target.message,actionList=true,forge=true,artwork=target.edit~=nil,save=a.policy=="ask"}
        or theme and {id=r.id,title="切换 REAPER 主题？",message=target.previous.."\n→ "..target.name
        .."\n所有工程都会使用新主题。",actionList=true,theme=true} or {id=r.id,title="执行 REAPER 动作？",message=target.name.."\n"..labels[r.section].." · "
        ..(target.token and (target.token.." · ") or "")..target.id.."\n部分动作无法撤销。",actionList=true}
      return
    end
  end
  -- Removing the request is the claim: a cancelled request must never run.
  assert(os.remove(a.file),"动作已取消。")
  a.claimed=true
  if plugin then
    if a.policy=="ask" then
      a.policy=answer.saveChoice
      if answer.noRemind then tab.remember_policy=a.policy end
    end
    return forge.apply(target,a.policy)
  end
  if theme then return themes.apply(target) end
  if target.editor then
    assert(reaper.MIDIEditor_OnCommand(target.editor,target.id),"MIDI 编辑器未接受动作。")
  else
    reaper.Main_OnCommandEx(target.id,0,job.project)
  end
  return {ok=true,status="dispatched",section=r.section,command_id=target.id,display_name=target.name,
    named_command=target.token}
end

function M.poll(tab,answer)
  local job=tab.pending
  local now=reaper.time_precise()
  if not job or not job.turn or (answer==nil and now<(job.next_action_poll or 0)) then return end
  job.next_action_poll=now+0.12
  local file=private.."action-"..job.turn..".json"
  local f=io.open(file,"r")
  if not f then job.action=nil; return end
  local raw=f:read("*a")
  f:close()
  local ok,r=pcall(json.decode,raw)
  if not ok or type(r)~="table" or type(r.id)~="string" or not r.id:match("^[a-f0-9-]+$") then return end
  local a=job.action
  if a and a.raw~=raw then job.action=nil; return end
  if a and answer==nil and os.time()<r.expires and r.project==tab.book.project_id and not job.obsolete and not job.cancel_job and not job.cancel_requested then return end
  if not a and answer~=nil then return end
  a=a or {r=r,raw=raw,file=file,reply=private..r.id..".result"}
  job.action=a
  local success,reply=pcall(handle,tab,job,a,answer)
  if not success then reply={ok=false,message=tostring(reply):gsub("^.-:%d+: ","")} end
  if reply then
    if not a.claimed then os.remove(file) end
    finish(job,a,reply)
  end
end

return M
