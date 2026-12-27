local dir=debug.getinfo(1,"S").source:match("^@(.+/)")
local json=dofile(dir.."json.lua")
local rack=dofile(dir.."forge/rack.lua")
local r=reaper
local M={prepare=rack.prepare,savePolicy="ask"}
local active,native
local presets={
  bass={track="new",instrument="808",name="Sub Rosa",accent="#fe8047",decay=1,punch=2,
    knobs={{label="Decay",value=.56},{label="Punch",value=.36},{label="Drive",value=.32},{label="Tone",value=.85}},
    stages={{type="drive",knob=3},{type="lowpass",knob=4}}},
  dirt={track="new",name="Ember",accent="#f0be65",knobs={{label="Heat",value=.24}},
    stages={{type="drive",knob=1},{type="lowpass",knob=1,min=1,max=.74}}},
}
local function selectRack(state,list,id)
  state.list={}
  if not id then
    for _,rec in ipairs(list) do
      if rec.controls[1].child then id=rec.id;break end
    end
  end
  state.rec,state.update,state.snapshot=nil,nil,nil
  for _,rec in ipairs(list) do
    state.list[#state.list+1]={id=rec.id,name=rec.name,track=rec.track_name}
    if rec.id==id or not id and not state.rec then
      state.rec=rec
      state.update,state.snapshot=rack.connect(rec)
    end
  end
  state.last=""
end

local function message(s,m)
  local op=m.action
  if op=="ready" then s.last="";s.artwork=nil;return end
  if op=="select" or op=="refresh" then
    selectRack(s,rack.list(),m.id)
  elseif op=="preset" then
    local policy=M.savePolicy=="ask" and m.saveChoice or M.savePolicy
    return M.apply(rack.prepare(assert(presets[m.name])),policy).warning
  elseif s.rec and m.id==s.rec.id then
    s.update(op,m.index,m.value,m.channel)
    if op=="show" then native=s.rec.id end
  end
end
local function tick(s)
  if active~=s then return end
  if not s or not r.ReaWeb_IsOpen(s.window) then active=nil;return end
  local project,path=r.EnumProjects(-1,"")
  if project~=s.project or path~=s.path then
    r.defer(s.tick);return
  end
  local now=r.time_precise()
  if now>=(s.next or 0) then
    s.next=now+0.025
    local raw=r.ReaWeb_Receive(s.window)
    while raw and raw~="" do
      local _,notice=pcall(function() return message(s,json.decode(raw)) end)
      s.error=notice and tostring(notice) or nil
      raw=r.ReaWeb_Receive(s.window)
    end
    if r.ReaWeb_IsReady(s.window) then
      local rec=s.rec
      local ok,rows=pcall(function() return s.snapshot and s.snapshot() or {} end)
      local data=json.encode({list=s.list,id=rec and rec.id,spec=rec and rec.spec,controls=ok and rows or {},savePolicy=M.savePolicy,
        error=not ok and "轨道或效果器已变化，请刷新。" or s.error})
      if data~=s.last then r.ReaWeb_Send(s.window,data);s.last=data end
      local id=rec and rec.spec.artwork
      if id and id~=s.artwork then
        r.ReaWeb_Send(s.window,json.encode({artwork=id,jpeg=rack.readArt(id) or false}))
      end
      s.artwork=id
    end
  end
  r.defer(s.tick)
end
function M.open(id,list)
  list=list or rack.list()
  if id then
    local found=false
    for _,rec in ipairs(list) do if rec.id==id then found=true;break end end
    assert(found,"当前工程中找不到这个插件。")
  end
  local project,path=r.EnumProjects(-1,"")
  if active and r.ReaWeb_IsOpen(active.window) then
    active.project,active.path=project,path
    selectRack(active,list,id)
    r.ReaWeb_Focus(active.window)
    return
  end
  local window=r.ReaWeb_OpenEx(dir.."forge/index.html",json.encode({instanceKey="openreaper-forge"}))
  assert(window>0,"无法打开 Forge："..tostring(r.ReaWeb_GetLastError()))
  local s={window=window,project=project,path=path}
  active=s
  selectRack(s,list,id)
  s.tick=function() tick(s) end
  r.atexit(function() if active==s and r.ReaWeb_IsOpen(window) then r.ReaWeb_Close(window) end end)
  r.defer(s.tick)
end

local known,previous,path,revision,nextScan,lastFocus={},nil,nil,nil,0
local function scan(project,file,changed,now)
  local list=rack.list()
  local ids,added,preferred={},nil,nil
  local selected=r.GetSelectedTrack(0,0)
  local ref=selected and "track:guid:"..r.GetTrackGUID(selected)
  for _,rec in ipairs(list) do
    ids[rec.id]=true
    if not known[rec.id] then added=added or rec.id end
    if rec.track_ref==ref then preferred=preferred or rec.id end
  end
  local current=active and active.rec and active.rec.id
  if changed or added or (current and not ids[current]) then
    if #list>0 then
      local id=changed and (preferred or list[1].id) or added or preferred or list[1].id
      if changed or id~=current then M.open(id,list) end
    elseif active and r.ReaWeb_IsOpen(active.window) then
      r.ReaWeb_Close(active.window)
      active=nil
    end
  end
  known,previous,path,revision,nextScan=ids,project,file,r.GetProjectStateChangeCount(project),now+0.8
end

-- REAPER can reuse a project pointer when loading a different file in place.
function M.poll(now)
  local project,file=r.EnumProjects(-1,"")
  local rev=r.GetProjectStateChangeCount(project)
  local changed=project~=previous or file~=path or (revision and rev<revision)
  if changed or (now>=nextScan and rev~=revision) then
    if changed then native,lastFocus=nil,nil end
    scan(project,file,changed,now)
  end
  if not r.GetTouchedOrFocusedFX then return end
  local focused,n,item,_,fx,flags=r.GetTouchedOrFocusedFX(1)
  if not focused or n<0 or item>=0 or fx<0 or (fx & 0x3000000)~=0 or (flags & 1)~=0 then
    lastFocus=nil
    return
  end
  local track=r.GetTrack(0,n)
  if not track or not r.TrackFX_GetOpen(track,fx) then lastFocus=nil;return end
  local guid=r.TrackFX_GetFXGUID(track,fx)
  if native==guid then native=nil;lastFocus=guid;return end
  if lastFocus==guid or not known[guid] then return end
  M.open(guid)
  lastFocus=guid
  if r.TrackFX_GetFloatingWindow(track,fx) then r.TrackFX_Show(track,fx,2)
  elseif r.TrackFX_GetChainVisible(track)==fx then r.TrackFX_Show(track,fx,0) end
end
function M.list()
  local rows=rack.list()
  for _,row in ipairs(rows) do
    local ok,values=pcall(function() local _,snapshot=rack.connect(row);return snapshot() end)
    if ok then row.values=values else row.unavailable=true end
  end
  return {ok=true,racks=rows}
end
function M.apply(plan,policy)
  assert(policy=="save" or policy=="skip","请选择是否保存插件。")
  local rec=rack.create(plan)
  local saved,warning
  if policy=="save" then
    local ok,result=pcall(rack.save,rec,"bundle")
    if ok then saved=result else warning="插件已生成，资源保存失败："..tostring(result) end
  end
  local opened,why=pcall(M.open,rec.id)
  return {ok=true,rack=rec,editor_open=opened,save_policy=policy,saved=saved,
    save_prompt=false,warning=warning or not opened and tostring(why) or nil}
end
return M
