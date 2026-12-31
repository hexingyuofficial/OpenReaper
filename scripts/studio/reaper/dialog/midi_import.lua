-- MIDI sources report quarter notes, not seconds. Do not use InsertMedia:
-- it depends on selection and may prompt for track or tempo import.
local r=reaper
local M={}
local function resolve(ref)
  for i=0,r.CountTracks(0)-1 do
    local t=r.GetTrack(0,i)
    if "track:guid:"..r.GetTrackGUID(t)==ref then return t end
  end
  error("目标 MIDI 轨道不存在，请重新读取当前工程。")
end

local function integer(x,min,max)
  assert(math.tointeger(x) and x>=min and x<=max,"MIDI 数值超出范围。")
  return x
end

local function pattern(row,s)
  local beats=row.length_beats
  local n=integer(row.repeats or 1,1,1024)
  local notes,points=row.notes or {},row.expression or {}
  local count=(#notes+#points)*n
  assert(count>0 and count<=65536,"请提供 1–65536 个音符或表情事件（含重复）。")
  assert(row.start_beat>=0 and beats>0 and row.start_beat+n*beats<1e7,"起点或节奏长度无效。")
  assert(not row.expected_notes or row.expected_notes==#notes*n,"预计音符数与节奏不符，未写入。")
  row.position=r.TimeMap2_QNToTime(0,row.start_beat)
  row.duration=beats*n
  s.duration=r.TimeMap2_QNToTime(0,row.start_beat+row.duration)-row.position
  s.notes,s.points={},{}
  for _,note in ipairs(notes) do
    assert(note.beat>=0 and note.length>0 and note.beat+note.length<=beats+1e-9,"音符超出节奏长度。")
    table.insert(s.notes,{note.beat,note.beat+note.length,integer(note.channel or 1,1,16)-1,
      integer(note.pitch,0,127),integer(note.velocity,1,127)})
  end
  for _,p in ipairs(points) do
    assert(p.beat>=0 and p.beat<beats,"表情事件超出节奏长度。")
    local kind=assert(({cc=176,bend=224,pressure=208,poly_pressure=160})[p.type],"未知表情类型。")
    local a,b=integer(p.value,0,kind==224 and 16383 or 127),0
    if kind==224 then a,b=a&127,a>>7
    elseif kind==176 then a,b=integer(p.cc,0,127),a
    elseif kind==160 then a,b=integer(p.pitch,0,127),a end
    table.insert(s.points,{p.beat,kind,integer(p.channel or 1,1,16)-1,a,b})
  end
  row.notes,row.expression=#notes*n,#points*n
end

local function write(s,take)
  local row=s.row
  for j=0,(row.repeats or 1)-1 do
    local qn=row.start_beat+j*row.length_beats
    local function tick(offset) return math.floor(r.MIDI_GetPPQPosFromProjQN(take,qn+offset)+0.5) end
    for _,e in ipairs(s.notes) do
      local a,b=tick(e[1]),tick(e[2])
      assert(b>a and r.MIDI_InsertNote(take,false,false,a,b,e[3],e[4],e[5],true),"无法写入音符，请检查音符长度。")
    end
    for _,e in ipairs(s.points) do
      assert(r.MIDI_InsertCC(take,false,false,tick(e[1]),e[2],e[3],e[4],e[5],true),"无法写入表情。")
    end
  end
  r.MIDI_Sort(take)
end

local function prepare(rows,sources)
  assert(#rows>0 and #rows<=128,"MIDI 导入需要 1–128 个片段。")
  for i,row in ipairs(rows) do
    local t=resolve(row.track)
    if not row.file then
      sources[i]={track=t,row=row}
      pattern(row,sources[i])
    else
      local absolute=r.GetOS():match("^Win") and "^file:path:(%a:/.*)$" or "^file:path:(/.*)$"
      local path=assert(row.file:match(absolute),"请提供 MIDI 文件绝对路径。")
      assert(path:lower():match("%.midi?$") and r.file_exists(path),"找不到 MIDI 文件："..path)
      local src=assert(r.PCM_Source_CreateFromFile(path),"无法解码 MIDI："..path)
      sources[i]={src=src,track=t,row=row}
      local length,beats=r.GetMediaSourceLength(src)
      assert(beats and length>0 and r.GetMediaSourceType(src,""):match("^MIDI"),"不是有效的 MIDI 音源："..path)
      local start=row.position
      assert(start>=0 and start<math.huge,"MIDI 起点无效。")
      local qn=r.TimeMap2_timeToQN(0,start)
      local finish=r.TimeMap2_QNToTime(0,qn+math.max(length,row.duration or 0))
      assert(finish>start and finish<math.huge,"MIDI 长度无效。")
      sources[i].duration=finish-start
    end
  end
end

local function insert(s,created)
  local row=s.row
  local item
  if s.src then item=r.AddMediaItemToTrack(s.track)
  else item=r.CreateNewMIDIItemInProj(s.track,row.start_beat,row.start_beat+row.duration,true) end
  assert(item,"无法新建 MIDI 片段。")
  created[#created+1]={item=item,track=s.track}
  r.SetMediaItemInfo_Value(item,"B_LOOPSRC",0)
  local take
  if s.src then
    take=assert(r.AddTakeToMediaItem(item),"无法新建 MIDI Take。")
    assert(r.SetMediaItemTake_Source(take,s.src),"无法关联 MIDI 音源。")
    s.src=nil -- owned by take
    r.SetMediaItemInfo_Value(item,"D_POSITION",row.position)
    r.SetMediaItemInfo_Value(item,"D_LENGTH",s.duration)
  else
    take=assert(r.GetActiveTake(item),"无法读取新 MIDI Take。")
    write(s,take)
  end
  r.GetSetMediaItemTakeInfo_String(take,"P_NAME",row.file and row.file:match("([^/]+)$") or row.name or "MIDI",true)
  r.UpdateItemInProject(item)
  local ok,notes,cc,text=r.MIDI_CountEvts(take)
  assert(ok and ok~=0 and r.TakeIsMIDI(take) and notes+cc+text>0,"MIDI 事件回读为空。")
  assert(not row.notes or notes==row.notes,"MIDI 音符数不符："..notes.." / "..tostring(row.notes))
  local controllers,counts,total={},{},0
  for i=0,cc-1 do
    local valid,_,_,_,kind,_,num=r.MIDI_GetCC(take,i)
    assert(valid,"无法回读表情。")
    if kind==176 then
      local key="cc"..num
      controllers[key]=(controllers[key] or 0)+1
      total=total+1
    end
    counts[kind]=(counts[kind] or 0)+1
  end
  assert(not row.expression or cc==row.expression,"MIDI 表情事件数不符："..cc.." / "..tostring(row.expression))
  assert(r.GetMediaItemTrack(item)==s.track and r.GetActiveTake(item)==take
    and math.abs(r.GetMediaItemInfo_Value(item,"D_POSITION")-row.position)<0.00001
    and math.abs(r.GetMediaItemInfo_Value(item,"D_LENGTH")-s.duration)<0.00001,"MIDI 轨道或时间回读失败。")
  local _,ig=r.GetSetMediaItemInfo_String(item,"GUID","",false)
  local _,tg=r.GetSetMediaItemTakeInfo_String(take,"GUID","",false)
  assert(ig and ig~="" and tg and tg~="","无法读取 MIDI 标识。")
  return {id=row.id,track_ref=row.track,source_file_ref=row.file,item_ref="item:guid:"..ig,
    take_ref="take:guid:"..tg,note_count=notes,cc_count=total,controllers=controllers,
    expression_count=cc,bend_count=counts[224] or 0,pressure_count=counts[208] or 0,
    poly_pressure_count=counts[160] or 0,length_beats=row.duration,position_seconds=row.position,length_seconds=s.duration}
end

function M.apply(request)
  assert(r.GetPlayState() & 4 == 0,"录音中不能导入 MIDI。")
  local sources,created,items,refs={},{},{},{}
  local begun=false
  local ok,err=pcall(function()
    prepare(request.rows,sources)
    r.Undo_BeginBlock2(0)
    begun=true
    for i,s in ipairs(sources) do
      items[i]=insert(s,created)
      refs[i]=items[i].item_ref
    end
    if request.preserve==false then
      r.SelectAllMediaItems(0,false)
      for _,c in ipairs(created) do r.SetMediaItemSelected(c.item,true) end
    end
  end)
  for _,s in ipairs(sources) do if s.src then r.PCM_Source_Destroy(s.src) end end
  if begun then
    if not ok then
      for _,c in ipairs(created) do r.DeleteTrackMediaItem(c.track,c.item) end
    end
    r.Undo_EndBlock2(0,"OpenReaper: 导入 MIDI",-1)
    r.UpdateArrange()
  end
  if not ok then error(tostring(err).." 请核对当前轨道，不要另建工程。") end
  local summary={item_count=#items,imported_item_refs=refs,items=items,note_count=0,cc_count=0,expression_count=0}
  for _,item in ipairs(items) do
    for _,key in ipairs({"note_count","cc_count","expression_count"}) do summary[key]=summary[key]+item[key] end
  end
  return {ok=true,result={summary=summary,readback=items}}
end
return M
