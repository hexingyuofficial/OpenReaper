-- Only the UI can commit an edit. Neither the model nor the transport supplies object IDs.
local M = {}
local ops = {
  track_gain_db = { "track", "D_VOL", "轨道增益", -24, 12 },
  item_gain_db = { "item", "D_VOL", "片段增益", -24, 12 },
  item_pitch = { "item", "D_PITCH", "片段音高", -24, 24 },
  fade_in_ms = { "item", "D_FADEINLEN", "淡入", 0, 60000 },
  fade_out_ms = { "item", "D_FADEOUTLEN", "淡出", 0, 60000 },
}

function M.undo(job)
  local project=reaper.EnumProjects(-1,"")
  if job.used or not job.undo_label or project~=job.project or reaper.GetPlayState() & 4 ~= 0
    or reaper.GetProjectStateChangeCount(project)~=job.revision
    or reaper.Undo_CanUndo2(project)~=job.undo_label then
    return false,"工程或撤销记录有变化，未执行撤销。"
  end
  job.used=true
  if reaper.Undo_DoUndo2(project)==0 then return false,"当前无法撤销。" end
  if reaper.Undo_CanRedo2(project)~=job.undo_label then return false,"请核对工程，撤销结果未能确认。" end
  return true,"已撤销："..job.undo_label
end

function M.plan(job, edit)
  local op, value = ops[edit.operation], edit.value
  if not op or edit.turn~=job.turn or type(value)~="number" or value~=value or value<op[4] or value>op[5] then
    return nil, "操作超出支持范围。"
  end
  local targets
  for _,chip in ipairs(job.snapshot) do
    if chip.kind=="time" or chip.kind=="midi_notes" or chip.kind=="marker" or chip.kind=="region" then
      return nil, "请只引用要修改的完整轨道或片段。"
    end
    if chip.kind==op[1] then targets=chip.data.targets end
  end
  if not targets or #targets==0 or #targets>128 then return nil,"请选择 1 至 128 个对应对象。" end
  local names={}
  for i,t in ipairs(targets) do
    if op[1]=="track" and (not t.number or t.number<1) then return nil,"暂不支持修改主控轨。" end
    local prefix=t.number and ("#"..t.number.." ") or ("@"..string.format("%.3fs ",t.position))
    names[i]=prefix..(t.name or tostring(i))
  end
  local unit=op[2]=="D_VOL" and " dB" or (op[2]=="D_PITCH" and " 半音" or " ms")
  local label=op[3].." "..value..unit
  return { project=job.project, op=op, value=value, targets=targets,
    label=label, summary=label.." · "..#targets.." 个对象\n"..table.concat(names,"、") }
end

function M.apply(plan)
  local project = reaper.EnumProjects(-1,"")
  if plan.used or project~=plan.project then
    return false,"工程已切换，请重新发送。"
  end
  if reaper.GetPlayState() & 4 ~= 0 then return false,"录音中，未执行。" end
  local track = plan.op[1]=="track"
  local field = plan.op[2]
  local get = track and reaper.GetMediaTrackInfo_Value or reaper.GetMediaItemInfo_Value
  local set = track and reaper.SetMediaTrackInfo_Value or reaper.SetMediaItemInfo_Value
  local count = track and reaper.CountTracks or reaper.CountMediaItems
  local at = track and reaper.GetTrack or reaper.GetMediaItem
  local byid,changes={},{}
  for i=0,count(project)-1 do
    local obj=at(project,i)
    local guid
    if track then guid=reaper.GetTrackGUID(obj)
    else guid=select(2,reaper.GetSetMediaItemInfo_String(obj,"GUID","",false)) end
    if byid[guid] then return false,"标识重复，未执行。" end
    byid[guid]=obj
  end
  for _,t in ipairs(plan.targets) do
    local obj=byid[t.guid]
    if not obj then return false,"目标已失效。" end
    byid[t.guid]=nil
    if not track and (get(obj,"D_POSITION")~=t.position or get(obj,"D_LENGTH")~=t.length
      or reaper.GetTrackGUID(reaper.GetMediaItemTrack(obj))~=t.track or get(obj,"C_LOCK")~=0) then
      return false,"片段已改变或锁定。"
    end
    local take,old,new
    if field=="D_PITCH" then
      take=reaper.GetActiveTake(obj)
      if not take then return false,"片段没有可调音高的素材。" end
      old=reaper.GetMediaItemTakeInfo_Value(take,field)
      new=plan.value
    else
      old=get(obj,field)
      new=field=="D_VOL" and old*10^(plan.value/20) or plan.value/1000
    end
    if (field~="D_VOL" and field~="D_PITCH" and new>t.length) or (field=="D_VOL" and (new<=0 or new>4)) then
      return false,"时长或增益超出范围。"
    end
    changes[#changes+1]={obj=obj,take=take,old=old,new=new}
  end
  plan.used=true
  reaper.Undo_BeginBlock2(project)
  local ok=pcall(function()
    for _,v in ipairs(changes) do
      if v.take then
        assert(reaper.SetMediaItemTakeInfo_Value(v.take,field,v.new))
        assert(math.abs(reaper.GetMediaItemTakeInfo_Value(v.take,field)-v.new)<0.00001)
      else
        assert(set(v.obj,field,v.new))
        assert(math.abs(get(v.obj,field)-v.new)<0.00001)
      end
    end
  end)
  local restored=true
  if not ok then
    for _,v in ipairs(changes) do
      if not pcall(function()
        if v.take then
          assert(reaper.SetMediaItemTakeInfo_Value(v.take,field,v.old))
          assert(reaper.GetMediaItemTakeInfo_Value(v.take,field)==v.old)
        else
          assert(set(v.obj,field,v.old))
          assert(get(v.obj,field)==v.old)
        end
      end) then restored=false end
    end
  end
  reaper.Undo_EndBlock2(project,"OpenReaper · "..plan.label,track and 1 or 4)
  reaper.UpdateArrange()
  if not ok then return false,restored and "操作失败，已还原。" or "操作失败，请检查工程并撤销。" end
  return true,"已应用 "..plan.label.."，共 "..#changes.." 个对象。可在 REAPER 一次撤销。"
end

return M
