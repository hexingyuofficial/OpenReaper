local here=debug.getinfo(1,"S").source:match("^@(.+/)")
local dsp=dofile(here.."dsp.lua")
local json=dofile(here.."../json.lua")
local r=reaper
local M={}
local namespace="OpenReaper.Forge.v1"
local native={ReaPitch=5, ReaEQ=4, ReaVerbate=2, ReaDelay=0, ReaComp=0}
local function integer(v,lo,hi)
  assert(type(v)=="number" and math.tointeger(v) and v>=lo and v<=hi,"无效编号。")
  return v
end
local function named(track,slot,key)
  local ok,val=r.TrackFX_GetNamedConfigParm(track,slot,key)
  return ok and val or ""
end
local function learn(track,slot,index,cc,channel)
  local prefix="param."..index..".learn."
  local function set(k,v)
    assert(r.TrackFX_SetNamedConfigParm(track,slot,prefix..k,tostring(v)),"MIDI 映射失败。")
  end
  integer(cc,-1,119)
  local status=cc<0 and 0 or 175+integer(channel or 1,1,16)
  set("midi1",status)
  set("midi2",math.max(0,cc))
  set("mode",0)
  set("flags",1)
  assert((tonumber(named(track,slot,prefix.."midi1")) or 0)==status,"MIDI 映射未生效。")
end

local function trackFor(ref)
  if ref=="new" then return end
  assert(type(ref)=="string" and ref:match("^track:guid:"),"请指定轨道引用或 new。")
  for i=0,r.CountTracks(0)-1 do
    local track=r.GetTrack(0,i)
    if ref=="track:guid:"..r.GetTrackGUID(track) then return track end
  end
  error("目标轨道已失效。")
end

local artDir=dofile(here.."../paths.lua").studio_dir().."/private/forge-art/"
function M.readArt(id)
  if type(id)~="string" or #id~=32 or not id:match("^[0-9a-f]+$") then return end
  local f=io.open(artDir..id..".b64","rb")
  if not f then return end
  local data=f:read(2000001)
  f:close()
  if data and #data<=2000000 and data:sub(1,4)=="/9j/" and not data:find("[^%w+/=]") then return data end
end

function M.prepare(spec)
  assert(type(spec)=="table","请提供 Forge 配置。")
  if spec.artwork=="" then spec.artwork=nil end
  if spec.artwork then assert(M.readArt(spec.artwork),"找不到 Forge 图片。") end
  if spec.action=="artwork" then
    for _,rec in ipairs(M.list()) do
      if rec.id==spec.id then
        return {edit=rec,id=rec.id,name=rec.name,artwork=spec.artwork,
          message=spec.artwork and "更新面板背景" or "恢复默认面板"}
      end
    end
    error("当前工程中找不到这个插件。")
  end
  if spec.action=="panel" then
    assert(type(spec.panel)=="string" and #spec.panel<=262144,"面板过大。")
    for _,rec in ipairs(M.list()) do
      if rec.id==spec.id then
        return {edit=rec,id=rec.id,name=rec.name,panel=spec.panel,
          message="仅更新自定义界面；DSP、参数映射和自动化保持不变。"}
      end
    end
    error("当前工程中找不到这个插件。")
  end
  if spec.panel then assert(type(spec.panel)=="string" and #spec.panel<=262144,"面板过大。") end
  for _,n in ipairs(spec.graph and spec.graph.nodes or {}) do
    if n.file then
      assert(r.file_exists(r.GetResourcePath().."/Data/"..n.file),"找不到 REAPER/Data/"..n.file)
    end
  end
  local script=dsp.compile(spec)
  if spec.graph then
    local dspBody=spec.compiled and spec.compiled.sample
    assert(type(dspBody)=="string" and #dspBody>0 and script:find(dspBody,1,true),
      "Forge 引擎版本不匹配，节点图未编入 JSFX。")
  end
  local clean={}
  for k,v in pairs(spec) do if k~="compiled" then clean[k]=v end end
  spec=clean
  local track=trackFor(spec.track)
  if spec.instrument then assert(not track,"乐器需要新建 MIDI 轨道。") end
  assert(not spec.accent or spec.accent:match("^#%x%x%x%x%x%x$"),"请使用 #RRGGBB。")
  local chain=spec.native or {}
  assert(#chain<=4,"最多串接四个 REAPER 原生效果器。")
  local names={spec.name}
  for _,fx in ipairs(chain) do
    assert(native[fx.name],"不支持此原生效果器。")
    if fx.label then dsp.title(fx.label) end
    if fx.param then integer(fx.param,0,255) end
    if fx.value then assert(fx.value>=0 and fx.value<=1,"原生参数范围为 0–1。") end
    names[#names+1]=fx.name
  end
  for _,knob in ipairs(spec.knobs) do
    if knob.cc then integer(knob.cc,0,119);integer(knob.channel or 1,1,16) end
  end
  local target=spec.instrument and "新建 MIDI 轨道，开启所有 MIDI 输入、录音预备和监听" or "新建轨道"
  if track then target="追加到 "..select(2,r.GetTrackName(track)) end
  return {id=spec.track,name=table.concat(names," → "),message=target,spec=spec,script=script,track=track}
end

-- Resolve by FX GUID, never assume that an old slot still owns a control.
local function slotOf(track,guid)
  for i=0,r.TrackFX_GetCount(track)-1 do
    if r.TrackFX_GetFXGUID(track,i)==guid then return i end
  end
end
-- Direct JSFX inserts and copies have fresh GUIDs, without project metadata.
-- Build a transient panel from live parameters; discovery must not dirty the project.
local function direct(t,i,guid)
  local file=named(t,i,"fx_ident")
  if not file:match("^OpenReaper/.+%.jsfx$") or file=="OpenReaper/Listen Buffer.jsfx" then return end
  local name=select(2,r.TrackFX_GetFXName(t,i,"")):gsub("^JS: ",""):gsub("^Forge / ","")
  local spec={name=name,knobs={},stages={{type="JSFX"}}}
  local controls={}
  for p=0,r.TrackFX_GetNumParams(t,i)-1 do
    local _,ident=r.TrackFX_GetParamIdent(t,i,p,"")
    local ok,label=r.TrackFX_GetParamName(t,i,p,"")
    if ok and label~="" and not ident:find(":") and not (label=="Audition" and file:match("^OpenReaper/Forge/")) then
      local value=r.TrackFX_GetParamNormalized(t,i,p)
      controls[#controls+1]={guid=guid,ident=file,param=p,label=label,initial=value,native=true}
      spec.knobs[#spec.knobs+1]={label=label,value=value}
    end
  end
  if #controls>0 then return {name=name,version=1,spec=spec,controls=controls,file=file} end
end
function M.list()
  local list={}
  for n=0,r.CountTracks(0)-1 do
    local t=r.GetTrack(0,n)
    for i=0,r.TrackFX_GetCount(t)-1 do
      local guid=r.TrackFX_GetFXGUID(t,i)
      local found,raw=r.GetProjExtState(0,namespace,guid)
      local rec
      if found>0 then
        local ok,data=pcall(json.decode,raw)
        if ok and type(data)=="table" and data.version==1 and type(data.spec)=="table"
          and type(data.controls)=="table" and data.controls[1] then rec=data end
      end
      rec=rec or direct(t,i,guid)
      if rec then
        rec.track_ref="track:guid:"..r.GetTrackGUID(t)
        rec.track_name=select(2,r.GetTrackName(t))
        rec.id=guid
        list[#list+1]=rec
      end
    end
  end
  return list
end

function M.connect(rec)
  local track=trackFor(rec.track_ref)
  local project=r.EnumProjects(-1,"")
  local function resolve(index)
    assert(project==r.EnumProjects(-1,"") and r.ValidatePtr2(project,track,"MediaTrack*"),"工程或轨道已变化。")
    local control=assert(rec.controls[index],"旋钮不存在。")
    local slot=assert(slotOf(track,control.guid),"效果器已移除。")
    assert(named(track,slot,"fx_ident")==control.ident and r.TrackFX_GetEnabled(track,slot)~=nil,"效果器已变化。")
    if control.child then
      local sub=tonumber(named(track,slot,"container_item."..control.child))
      assert(sub and r.TrackFX_GetFXGUID(track,sub)==control.source and
        tonumber(named(track,slot,"container_map.get."..sub.."."..control.input))==control.param,"内部参数映射已变化。")
      return slot,control.param,sub
    end
    return slot,control.param
  end
  local function update(action,i,v,channel)
    local slot,param,sub=resolve(i)
    if action=="set" then
      assert(type(v)=="number" and v>=0 and v<=1)
      assert(r.TrackFX_SetParamNormalized(track,slot,param,v),"写入参数失败。")
    elseif action=="end" then
      r.TrackFX_EndParamEdit(track,slot,param)
    elseif action=="envelope" then
      assert(r.GetFXEnvelope(track,slot,param,true),"没有可用包络。")
      r.TrackList_AdjustWindows(false)
    elseif action=="cc" then
      learn(track,slot,param,v,channel)
    elseif action=="audition" and rec.spec.instrument then
      slot=sub or slot
      r.TrackFX_SetParam(track,slot,#rec.spec.knobs,integer(v,24,60)+1)
      r.TrackFX_EndParamEdit(track,slot,#rec.spec.knobs)
    elseif action=="show" then
      r.TrackFX_Show(track,slot,3)
    end
  end
  local function snapshot()
    local rows={}
    for i,c in ipairs(rec.controls) do
      local slot,param,sub=resolve(i)
      local prefix="param."..param..".learn."
      local status=tonumber(named(track,slot,prefix.."midi1")) or 0
      local val=r.TrackFX_GetParamNormalized(track,slot,param)
      rows[i]={label=c.label,value=val,initial=c.initial,unit=(c.guid~=rec.id or c.native) and select(2,r.TrackFX_GetFormattedParamValue(track,sub or slot,c.input or param)) or nil,
        cc=status>=176 and status<=191 and tonumber(named(track,slot,prefix.."midi2")) or nil,channel=status>=176 and status<=191 and status-175 or 1,
        envelope=r.GetFXEnvelope(track,slot,param,false)~=nil}
    end
    return rows
  end
  return update,snapshot
end

function M.create(plan)
  assert(r.GetPlayState() & 4 == 0,"请在录音结束后生成插件。")
  if plan.edit then
    local rec=plan.edit
    if plan.panel~=nil then rec.spec.panel=plan.panel
    else rec.spec.artwork=plan.artwork end
    assert(r.SetProjExtState(0,namespace,rec.id,json.encode(rec))>0)
    r.MarkProjectDirty(0)
    return rec
  end
  local spec,track=plan.spec,plan.track
  local base=r.GetResourcePath().."/Effects/"
  r.RecursiveCreateDirectory(base.."OpenReaper/Forge",0)
  local file="OpenReaper/Forge/"..r.genGuid():gsub("[{}]","")..".jsfx"
  local path=base..file
  local script=dsp.withScope(plan.script,file)
  local out=assert(io.open(path,"wb"),"无法创建 JSFX。")
  local wrote=out:write(script)
  if not out:close() or not wrote then os.remove(path);error("写入 JSFX 失败。") end
  local check=io.open(path,"rb")
  local actual=check and check:read("*a")
  if check then check:close() end
  if actual~=script then os.remove(path);error("JSFX 落盘回读不一致，已停止创建。") end
  local start=track and r.TrackFX_GetCount(track) or 0
  local rec={name=spec.name,version=1,engine=spec.graph and "graph_v1" or "classic",spec=spec,instrument=spec.instrument,controls={},file=file}
  local function add()
    if not track then
      local n=r.CountTracks(0)
      r.InsertTrackAtIndex(n,false)
      track=assert(r.GetTrack(0,n))
      r.GetSetMediaTrackInfo_String(track,"P_NAME",spec.name,true)
    end
    local slot=r.TrackFX_AddByName(track,"Container",false,-1)
    local ident=named(track,slot,"fx_ident")
    assert(slot==start and ident=="__builtin_container","需要支持 FX Container 的 REAPER 7。")
    assert(r.TrackFX_SetNamedConfigParm(track,slot,"renamed_name",spec.name))
    rec.id=r.TrackFX_GetFXGUID(track,slot)
    rec.track_ref="track:guid:"..r.GetTrackGUID(track)
    rec.track_name=select(2,r.GetTrackName(track))
    local function insert(index,fx)
      -- Add directly inside the container. AddByName returns the ordinal, not the nested address.
      local address=0x2000000+slot+1+(index+1)*(r.TrackFX_GetCount(track)+1)
      assert(r.TrackFX_AddByName(track,fx,false,-1000-address)>=0,"缺少 "..fx)
      local child=assert(tonumber(named(track,slot,"container_item."..index)),"无法创建内部效果器。")
      r.TrackFX_Show(track,child,2)
      return child
    end
    local function expose(index,child,p,label,initial)
      local param=assert(tonumber(named(track,slot,"container_map.add."..child.."."..p)),"参数映射失败。")
      rec.controls[#rec.controls+1]={guid=rec.id,ident=ident,param=param,label=label,initial=initial,
        child=index,source=r.TrackFX_GetFXGUID(track,child),input=p,native=index>0}
      return param
    end
    local js=insert(0,"JS:"..file)
    assert(named(track,js,"fx_ident")==file,"JSFX 未正确加载。")
    for i,k in ipairs(spec.knobs) do
      local ok,label=r.TrackFX_GetParamName(track,js,i-1)
      assert(ok and label==k.label,"JSFX 参数校验失败。")
      local param=expose(0,js,i-1,label,k.value)
      if k.cc then learn(track,slot,param,k.cc,k.channel) end
    end
    for i,fx in ipairs(spec.native or {}) do
      local j=insert(i,"VST: "..fx.name.." (Cockos)")
      assert(named(track,j,"fx_ident"):lower():find(fx.name:lower(),1,true),"原生效果器不匹配。")
      local p=fx.param or native[fx.name]
      assert(p<r.TrackFX_GetNumParams(track,j)-3,"原生参数不存在。")
      local _,label=r.TrackFX_GetParamName(track,j,p)
      if fx.value then
        assert(r.TrackFX_SetParamNormalized(track,j,p,fx.value))
        r.TrackFX_EndParamEdit(track,j,p)
      end
      if not fx.hidden then
        expose(i,j,p,fx.label or label,r.TrackFX_GetParamNormalized(track,j,p))
      end
    end
    r.TrackFX_Show(track,slot,2)
    if spec.instrument then
      r.SetMediaTrackInfo_Value(track,"I_RECINPUT",4096+63*32)
      r.SetMediaTrackInfo_Value(track,"I_RECMON",1)
      r.SetMediaTrackInfo_Value(track,"I_RECARM",1)
    end
    assert(r.SetProjExtState(0,namespace,rec.id,json.encode(rec))>0)
  end
  r.Undo_BeginBlock2(0)
  local ok,why=pcall(add)
  if not ok then
    if plan.track then
      for i=r.TrackFX_GetCount(track)-1,start,-1 do r.TrackFX_Delete(track,i) end
    elseif track then r.DeleteTrack(track) end
    os.remove(path)
  end
  r.Undo_EndBlock2(0,"Forge · "..spec.name,-1)
  r.TrackList_AdjustWindows(false)
  r.UpdateArrange()
  if not ok then error(why) end
  return rec
end

function M.library(id)
  local root=r.GetResourcePath().."/Effects/OpenReaper/Forge/Saved"
  local i,items=0,{}
  r.EnumerateFiles(root,-1)
  while true do
    local file=r.EnumerateFiles(root,i)
    if not file then break end
    if file:match("%.json$") then
      if not id then items[#items+1]=file
      elseif id==file then
        local f=assert(io.open(root.."/"..file,"rb"))
        local raw=f:read("*a");f:close()
        local spec=assert(json.decode(raw).record.spec)
        spec.compiled=nil -- legacy saves may contain stale generated DSP
        spec.track="new";spec.action="create"
        return {ok=true,patch=spec}
      end
    end
    i=i+1
  end
  assert(not id,"未找到已保存的插件。")
  return {ok=true,items=items}
end
function M.save(rec, kind)
  assert(rec and rec.id,"插件实例无效。")
  local track=trackFor(rec.track_ref); assert(track,"插件轨道已失效。")
  local root=r.GetResourcePath().."/Effects/OpenReaper/Forge/Saved"
  r.RecursiveCreateDirectory(root,0)
  local safe=(rec.name or "Forge"):gsub("[^%w%._%-]+","_"):sub(1,48)
  local base=root.."/"..safe.."-"..rec.id:gsub("[^%w]",""):sub(-8)
  local file=assert(io.open(base..".json","wb")); file:write(json.encode({version=1,kind=kind or "bundle",record=rec})); file:close()
  local _,chunk=r.GetTrackStateChunk(track,"",false)
  if chunk then local out=assert(io.open(base..".RTrackTemplate","wb"));out:write(chunk);out:close() end
  local fx=chunk and chunk:match("(<FXCHAIN[%s%S]+)")
  if fx then local out=assert(io.open(base..".RfxChain","wb"));out:write(fx,"\n");out:close() end
  local art=rec.spec and rec.spec.artwork and M.readArt(rec.spec.artwork)
  if art then local out=assert(io.open(base..".jpg.b64","wb"));out:write(art);out:close() end
  return {path=base..".json",chain=fx and base..".RfxChain" or nil,template=chunk and base..".RTrackTemplate" or nil,artwork=art and base..".jpg.b64" or nil}
end
return M
