-- Web panel conversation jobs, permissions and prompt submission.
local function load_sibling(name)
  local entry = debug.getinfo(1, "S").source:match("^@(.+)$")
  local dir = entry:match("^(.*)/")
  return dofile(dir .. "/" .. name .. ".lua")
end

local chips_api = load_sibling("context_chip")
local chats = load_sibling("conversations")
local settings = load_sibling("preferences")
local actions = load_sibling("action_list")
local edits = load_sibling("selection_edit")
local M = { forge = actions.forge }

function M.poll_permissions(state,agent_bridge,active)
  local now=reaper.time_precise()
  if state.permission_reply_job then
    local result=agent_bridge.poll(state.permission_reply_job)
    if result then
      if not result.ok then state.answered_id=nil end
      state.permission_reply_job=nil
      state.permission_prompt=nil
      state.permission_next_poll=0
      if not result.ok then state.status=result.text or "权限选择未送达。" end
    end
    return
  end
  if state.permission_poll_job then
    local result=agent_bridge.poll(state.permission_poll_job)
    if result then
      state.permission_poll_job=nil
      -- JSON null can decode to a sentinel table. Only display a real request.
      local pending=result.pending
      if result.ok and active and type(pending)=="table" and type(pending.id)=="string"
          and pending.id~="" and pending.id~=state.answered_id then
        state.permission_prompt=pending
      elseif result.ok or not active then
        state.permission_prompt=nil
      end
      state.permission_next_poll=now+0.5
    end
    return
  end
  if not active then
    state.permission_prompt,state.permission_next_poll,state.answered_id=nil,nil,nil
    return
  end
  if now<(state.permission_next_poll or 0) then return end
  state.permission_next_poll=now+0.5
  state.permission_poll_job=agent_bridge.permission(state.config,{action="poll"})
end

function M.permission_for(tab)
  local permissions=tab.permissions
  local pending=permissions and permissions.permission_prompt
  if not tab.pending or tab.pending.cancel_job or tab.pending.cancel_requested or tab.pending.obsolete then return end
  if tab.pending.action then return tab.pending.action.prompt end
  if not pending then return end
  if pending.thread and pending.thread~=tab.thread then return end
  if pending.turn and pending.turn~=tab.pending.turn then return end
  return pending
end

function M.respond_permission(tab,bridge,id,confirmed,saveChoice,noRemind)
  local state=tab.permissions
  local pending=M.permission_for(tab)
  if not pending or pending.id~=id then return end
  if pending.actionList then actions.poll(tab, pending.save and {confirmed=confirmed==true,saveChoice=saveChoice,noRemind=noRemind} or confirmed==true); return end
  if state.permission_reply_job then return end
  local job,err=bridge.permission(state.config,{action="respond",id=id,confirmed=confirmed==true})
  if not job then tab.status=err or "权限选择未送达。" return end
  state.permission_reply_job,state.answered_id,state.permission_prompt=job,id,nil
end

function M.refresh_commands(state, agent_bridge)
  state.commands_attempted = true
  local job, err = agent_bridge.fetch_commands(state.config)
  state.commands_job = job
  state.commands_status = err or "正在加载命令…"
end

local function merge_steps(previous,incoming)
  local old={}
  for _,step in ipairs(type(previous)=="table" and previous or {}) do
    if type(step)=="table" and type(step.id)=="string" then old[step.id]=step end
  end
  local merged={}
  for i,step in ipairs(type(incoming)=="table" and incoming or {}) do
    if type(step)=="table" and (step.kind=="thinking" or step.kind=="compaction" or step.kind=="tool" or step.kind=="text") then
      local prior=type(step.id)=="string" and old[step.id]
      merged[i]={id=step.id,kind=step.kind,name=type(step.name)=="string" and step.name or nil,
        target=type(step.target)=="string" and step.target or nil,
        start_ms=tonumber(step.start_ms),duration_ms=tonumber(step.duration_ms),
        text=step.kind=="text" and type(step.text)=="string" and step.text or nil,
        complete=step.complete==true,failed=step.failed==true,expanded=prior and prior.expanded==true or false}
    end
  end
  return merged
end

M.merge_steps=merge_steps

function M.steer(state,bridge,id,turn)
  local job=state.pending
  if not job or job.turn~=turn or job.obsolete or job.cancel_job or job.cancel_requested
      or job.finished_result or job.project~=reaper.EnumProjects(-1,"") then
    state.status="任务已变化，未插队。"
    return
  end
  if job.steer_job then return end
  for _,item in ipairs(state.queue or {}) do
    if item.scope.turn==id and not item.stale and item.project==job.project
        and item.scope.project==job.scope.project and item.scope.thread==job.scope.thread then
      for _,file in ipairs(item.attachments) do
        if not reaper.file_exists(file.path) then state.status="附件已失效："..file.label; return end
      end
      local control,err=bridge.steer_prompt(state.config,job.scope,item)
      if not control then state.status=err; return end
      job.steer_job,job.steer_item,item.sending=control,item,true
      state.status=""
      return
    end
  end
end

local function poll_steer(state,bridge,job)
  local result=bridge.poll(job.steer_job)
  if not result then return end
  local item=job.steer_item
  job.steer_job,job.steer_item,item.sending=nil,nil,nil
  if result.ok and result.steered then
    for i,row in ipairs(state.queue) do
      if row==item then table.remove(state.queue,i);break end
    end
    job.entry.question=job.entry.question.."\n\n补充："..item.message
    for _,file in ipairs(item.attachments) do table.insert(job.entry.attachments,file) end
    chats.persist(state.book)
    state.scroll,state.status=true,"已发送给当前智能体。"
  elseif result.uncertain or result.code=="REQUEST_TIMEOUT" or result.text=="无法读取后台回复。" then
    item.uncertain=true
    state.status="未收到插队确认，请核对后再发送。"
  else
    state.status=result.text or "插队失败，消息仍在队列中。"
  end
end

function M.poll_jobs(state, agent_bridge)
  local commands = state.commands_job and agent_bridge.poll(state.commands_job)
  if commands then
    state.commands_job = nil
    state.commands = commands.commands or {}
    state.commands_status = commands.message or commands.text or ""
  end
  local clip = state.clipboard_job and agent_bridge.poll(state.clipboard_job)
  if clip then
    state.clipboard_job=nil
    local warning=clip.text
    for _,file in ipairs(clip.files or {}) do
      local ok,err=chips_api.add_file(state,file.path,file)
      if not ok then warning=err end
    end
    if warning or clip.files then state.status=warning or "" end
  end
  local job = state.pending
  if not job then return end
  if not job.obsolete and job.project ~= reaper.EnumProjects(-1,"") then
    job.obsolete = true
    if not job.cancel_job and not job.cancel_requested then
      job.cancel_job = agent_bridge.cancel_prompt(state.config, job.scope)
    end
  end
  if job.steer_job then poll_steer(state,agent_bridge,job) end
  local cancelled=job.cancel_job and agent_bridge.poll(job.cancel_job)
  if cancelled then
    job.cancel_job=nil
    if cancelled.ok and cancelled.cancelled then job.cancel_requested=true
    else
      job.cancel_error=cancelled.text or "无法停止回复。"
      state.status=job.cancel_error
    end
  end
  local result = job.finished_result or agent_bridge.poll(job)
  if result then job.finished_result=result end
  if job.entry then
    if job.delta then job.entry.text, state.scroll = job.delta,true end
    if type(job.steps)=="table" and #job.steps>0 then job.entry.steps=merge_steps(job.entry.steps,job.steps) end
    job.entry.tool=job.tool
  end
  if not result and not job.obsolete and not job.cancel_job and not job.cancel_requested then actions.poll(state) end
  if not result or job.cancel_job or job.steer_job then return end
  state.pending = nil
  job.entry.tools = result.timing and result.timing.tools
  if type(result.steps)=="table" and #result.steps>0 then job.entry.steps=merge_steps(job.entry.steps,result.steps) end
  job.entry.tool=nil
  job.entry.elapsed = math.max(0,reaper.time_precise()-(job.started or reaper.time_precise()))
  local function restore_draft()
    if job.interrupted or (state.queue and #state.queue>0) then return end
    if state.input~="" or state.project~=reaper.EnumProjects(-1,"") then return end
    for _,chip in ipairs(state.manual) do if chip.kind=="file" then return end end
    state.input=job.message
    for _,chip in ipairs(job.snapshot) do
      if chip.kind=="file" then state.manual[#state.manual+1]=chip end
    end
    state.next_scan=nil
  end
  if job.obsolete then
    -- Never apply an edit to a newly focused project. Keep the original turn visible.
    job.entry.text=result.ok and result.text or result.partial or job.delta or ""
    job.entry.failure=result.ok and "工程已切换，以上为原工程的回复，未在新工程应用操作。"
      or result.cancelled and "工程已切换，本轮已停止。请核对原工程的操作结果。"
      or ("工程已切换。"..(result.text or "请核对原工程的操作结果。"))
    state.status=""
  elseif result.cancelled or job.cancel_requested then
    if result.ok and not result.cancelled and result.mode=="http_rpc" then
      state.last_reply=result.text
      job.entry.text=result.text
    else
      job.entry.text=result.partial or job.delta or ""
      job.entry.failure="已停止回复。"
      if not job.entry.steps or #job.entry.steps==0 then
        if job.tool then job.entry.steps={{kind="tool",name=job.tool,complete=false}} end
      end
    end
    job.delta=nil
    state.status=""
    state.scroll=true
  elseif result.ok and result.mode == "http_rpc" and type(result.text) == "string" then
    state.last_reply = result.text
    job.entry.text, state.scroll = result.text,true
    job.delta=nil
    state.status = ""
    if result.edit and result.edit.operation=="undo" and result.edit.turn==job.turn then
      local ok,notice=edits.undo(job)
      job.entry.text,state.last_reply=notice,notice
    elseif result.edit then
      local plan,err=edits.plan(job,result.edit)
      if plan then plan.turn=job.turn end
      state.plan,state.status=plan,err or ""
    end
  else
    job.entry.text = result.partial or job.delta or ""
    job.delta=nil
    if result.mode == "mock" then
      state.status = "Pi 未连接。"
    elseif result.mode == "pi_rpc_fallback_mock" then
      state.status = "模型暂时没有回复，请稍后再试。"
    else
      state.status = result.text or "发送失败。"
    end
    job.entry.failure = state.status
    state.status = ""
    state.scroll = true
    restore_draft()
  end
  chats.persist(state.book)
end

local function start_turn(state, bridge, item)
  for _,file in ipairs(item.attachments) do
    if not reaper.file_exists(file.path) then return false,"附件已失效："..file.label end
  end
  local job,err=bridge.send_prompt(state.config,item.message,item.chips,item.scope,item.ambient)
  if not job then return false,err or "发送失败。" end
  job.project,job.message,job.turn,job.scope=item.project,item.message,item.scope.turn,item.scope
  job.undo_label,job.revision=item.ambient.undo_label,item.revision
  job.started,job.snapshot=reaper.time_precise(),item.chips
  job.entry={question=item.message,text="",attachments=item.attachments,steps={}}
  if not state.title or state.title=="" then state.title=item.message end
  state.messages[#state.messages+1]=job.entry
  chats.persist(state.book)
  state.scroll,state.just_sent,state.pending=true,true,job
  state.last_message,state.last_reply,state.status=item.message,"",""
  return true
end

function M.cancel(state,bridge)
  local job=state.pending
  if not job or job.cancel_job or job.cancel_requested then return end
  job.cancel_job,state.status=bridge.cancel_prompt(state.config,job.scope)
  if job.cancel_job then state.status="正在停止回复…" end
end

function M.drain_queue(state,bridge)
  local queue=state.queue
  -- A queued request must never move to a new project, even if the user
  -- switches back before cancellation of the previous turn completes.
  for _,item in ipairs(queue) do
    if item.project~=state.book.project or item.scope.project~=state.book.project_id then item.stale=true end
  end
  if state.pending or state.plan or settings.switching(state) then return end
  while #queue>0 do
    local item=table.remove(queue,1)
    local sent,why
    if item.uncertain then why="未收到插队确认，未自动重发。请核对后再发送。"
    elseif item.stale then why="已切换工程，排队消息未发送。请核对引用后重新发送。"
    else sent,why=start_turn(state,bridge,item) end
    if sent then return end
    state.messages[#state.messages+1]={question=item.message,text="",attachments=item.attachments,failure=why}
    chats.persist(state.book)
  end
end

function M.submit_prompt(state,bridge)
  local message=state.input:match("^%s*(.-)%s*$")
  if state.plan or settings.switching(state) then return end
  if state.project~=reaper.EnumProjects(-1,"") then state.status="工程已切换，请重新发送。" return end
  local chips,attachments,kept={},{},{}
  for _,chip in ipairs(state.chips) do
    if chip.kind=="file" then
      if not reaper.file_exists(chip.data.path) then
        state.status="附件已失效，请移除或重新选择："..chip.label
        return
      end
      attachments[#attachments+1]={label=chip.label,path=chip.data.path}
    else kept[#kept+1]=chip end
    chips[#chips+1]=chip
  end
  if message=="" and #attachments==0 then state.status="请先输入消息或添加附件。" return end
  if message=="" then message="请检查我附上的文件。" end
  local item={project=state.project,scope=chats.scope(state),message=message,
    chips=chips,attachments=attachments,ambient=chips_api.ambient(state.project),
    revision=reaper.GetProjectStateChangeCount(state.project)}
  local queue=state.queue or {}
  if state.pending or #queue>0 then
    state.queue=queue
    local prefs=state.book.quick.value
    local interrupt=state.pending and prefs and prefs.busyMode=="interrupt" and not state.pending.obsolete
    if interrupt and not state.pending.interrupted then
      table.insert(queue,1,item)
      state.pending.interrupted=true
      M.cancel(state,bridge)
    else queue[#queue+1]=item end
  else
    local sent,why=start_turn(state,bridge,item)
    if not sent then state.status=why; return end
  end
  state.input=""
  state.chips,state.next_scan=kept,nil
  for i=#state.manual,1,-1 do
    if state.manual[i].kind=="file" then table.remove(state.manual,i) end
  end
end

return M
