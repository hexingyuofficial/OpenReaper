local dir=debug.getinfo(1,"S").source:match("^@(.+/)")
local json=dofile(dir.."json.lua")
local rack=dofile(dir.."forge/rack.lua")
local scope=dofile(dir.."forge/scope.lua")
local r=reaper
local M={library=rack.library,prepare=rack.prepare,savePolicy="ask"}
local active,native
local presets={
  bass={track="new",instrument="808",name="Sub Rosa",accent="#fe8047",decay=1,punch=2,
    knobs={{label="Decay",value=.56},{label="Punch",value=.36},{label="Drive",value=.32},{label="Tone",value=.85}},
    stages={{type="drive",knob=3},{type="lowpass",knob=4}}},
  dirt={track="new",name="Ember",accent="#f0be65",knobs={{label="Heat",value=.24}},
    stages={{type="drive",knob=1},{type="lowpass",knob=1,min=1,max=.74}}},
}
local function selectRack(state,list,id)
  local old=state.rec and state.rec.id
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
  if not state.rec or old~=state.rec.id then scope.stop(state) end
  local spec=state.rec and state.rec.spec
  state.view=nil
  if spec then
    local nodes={}
    for i,n in ipairs(spec.graph and spec.graph.nodes or spec.stages or {}) do nodes[i]={type=n.type} end
    state.view={instrument=spec.instrument,name=spec.name,accent=spec.accent,artwork=spec.artwork,
      panel=spec.panel,stages=nodes,native=spec.native}
  end
  state.last=""
end

local function hideNative(track,fx,rec,project)
  if not track then return end
  if project and r.ValidatePtr2 and not r.ValidatePtr2(project,track,"MediaTrack*") then return end
  if fx and fx>=0 then pcall(r.TrackFX_Show,track,fx,2) end
  local visible=r.TrackFX_GetChainVisible and r.TrackFX_GetChainVisible(track)
  if visible and visible>=0 then
    local top
    if rec then
      for i=0,r.TrackFX_GetCount(track)-1 do
        if r.TrackFX_GetFXGUID(track,i)==rec.id then top=i;break end
      end
    end
    pcall(r.TrackFX_Show,track,top or fx or visible,0)
  end
end

local function message(s,m)
  local op=m.action
  if op=="ready" then scope.stop(s);s.last="";s.artwork=nil;return end
  if op=="scope" and s.rec and m.id==s.rec.id then scope.start(s,m);return end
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
  if not s or not r.ReaWeb_IsOpen(s.window) then
    if s then scope.stop(s) end
    if s and s.native then hideNative(s.native.track,s.native.fx,s.native.rec,s.project) end
    if active==s then active=nil end
    return
  end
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
      local data=json.encode({list=s.list,id=rec and rec.id,spec=s.view,controls=ok and rows or {},savePolicy=M.savePolicy,
        error=not ok and "轨道或效果器已变化，请刷新。" or s.error})
      if data~=s.last then r.ReaWeb_Send(s.window,data);s.last=data end
      if ok and s.scope then
        local frame=scope.tick(s)
        if frame then r.ReaWeb_Send(s.window,json.encode(frame)) end
      end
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
  if not focused or n<0 or item>=0 or fx<0 or (flags & 1)~=0 then
    lastFocus=nil
    return
  end
  local track=r.GetTrack(0,n)
  if not track or not r.TrackFX_GetOpen(track,fx) then lastFocus=nil;return end
  local guid=r.TrackFX_GetFXGUID(track,fx)
  local list=rack.list()
  local owner=known[guid] and guid or nil
  if not owner then
    for _,rec in ipairs(list) do
      for _,control in ipairs(rec.controls) do
        if control.source==guid then owner=rec.id;break end
      end
      if owner then break end
    end
  end
  if not owner then lastFocus=nil;return end
  if native==owner then native=nil;lastFocus=owner;return end
  if lastFocus==owner then return end
  M.open(owner,list)
  local rec
  for _,row in ipairs(list) do if row.id==owner then rec=row;break end end
  if active then active.native={track=track,fx=fx,rec=rec} end
  lastFocus=owner
  hideNative(track,fx,rec,project)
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
