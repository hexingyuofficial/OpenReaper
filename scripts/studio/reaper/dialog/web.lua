-- Studio WebView
local M = {}
local dir = debug.getinfo(1, "S").source:match("^@(.+)/[^/]+$")
local json = dofile(dir.."/json.lua")
local context = dofile(dir.."/context_chip.lua")
local bridge = dofile(dir.."/agent_bridge.lua")
local chats = dofile(dir.."/conversations.lua")
local face = dofile(dir.."/ui_face.lua")
local window = dofile(dir.."/web_window.lua")
local preferences = dofile(dir.."/preferences.lua")
local skin = dofile(dir.."/studio_skin.lua")
local forge = dofile(dir.."/forge.lua")

local function css_color(packed)
  return string.format("#%02x%02x%02x", (packed>>24)&255,(packed>>16)&255,(packed>>8)&255)
end

local function short(value, limit)
  value=tostring(value or "")
  if #value<=limit then return value end
  local cut=utf8.offset(value,limit)
  return cut and value:sub(1,cut-1).."…" or value
end

local function step_copy(steps)
  local result={}
  for _,s in ipairs(type(steps)=="table" and steps or {}) do
    if type(s)=="table" then result[#result+1]={id=s.id,kind=s.kind,name=s.name,target=s.target,
      text=s.text,duration_ms=s.duration_ms,complete=s.complete,failed=s.failed}
    end
  end
  return result
end

local edits = dofile(dir.."/selection_edit.lua")
local markdown = dofile(dir.."/markdown.lua")

local function change_settings(state, request)
  local q=state.book.quick
  if q.job then return end
  q.notice,q.catalog,q.error=nil,nil,nil
  q.job,q.error=bridge.preferences(state.config,request)
  q.saving=q.job~=nil and request.action~="load"
end

local function snapshot(state)
  local tabs,archived={},{}
  for i,t in ipairs(state.book.tabs or {}) do
    local tab={index=i,thread=t.thread,title=short(t.title or (t.messages[1] and t.messages[1].question) or "新对话",120),
      archived=t.archived==true,closed=t.closed==true,selected=t==state,waiting=face.permission_for(t)~=nil}
    if t.archived then archived[#archived+1]=tab else tabs[#tabs+1]=tab end
  end
  local messages={}
  for _,m in ipairs(state.messages or {}) do
    messages[#messages+1]={question=m.question,text=m.text,failure=m.failure,elapsed=m.elapsed,attachments=m.attachments,
      steps=step_copy(m.steps),tools=m.tools}
  end
  local chips={}
  for _,c in ipairs(state.chips or {}) do
    chips[#chips+1]={kind=c.kind,label=c.label,path=c.kind=="file" and c.data.path or nil}
  end
  local q=state.book.quick or {}
  local config=q.value
  local prompt=face.permission_for(state)
  if state.plan then
    prompt={id=state.plan.turn,title="应用到当前工程？",message=state.plan.summary,edit=true}
  end
  local p=skin.refresh()
  local colors={bg=css_color(p.window_bg),ink=css_color(p.text),muted=css_color(p.text_muted),
    panel=css_color(p.muted_fill),fieldText=css_color(p.field_text),hint=css_color(p.hint),
    chipText=css_color(p.chip_text),accent=css_color(p.accent),onAccent=css_color(p.on_accent),
    field=css_color(p.frame_bg),line=css_color(p.border),chip=css_color(p.chip)}
  return {contract="openreaper.studio.web_state.v1",tabs=tabs,selected=state.book.selected,
    thread=state.thread,title=state.title or "新对话",messages=messages,chips=chips,input=state.input or "",
    pending=state.pending~=nil,status=state.status or "",colors=colors,
    settingsData=config and {providers=config.providers,models=config.models,model=config.model,provider=config.provider,level=config.level,forgeSavePolicy=config.forgeSavePolicy,
      levels=config.levels,permissionMode=config.permissionMode,audio=config.audio,image=config.image,computerUseEnabled=config.computerUseEnabled},
    settingsBusy=q.job~=nil,settingsError=q.error,settingsNotice=q.notice,settingsCatalog=q.catalog,reload=q.reload,
    saving=q.saving==true,pasting=state.clipboard_job~=nil,
    archived=archived,permissionPrompt=prompt}
end

function M.start()
  local root={config=dofile(dir.."/runtime_config.lua").read_face_config()}
  local state=chats.current(root)
  OpenReaperStudioDialog=state
  local id,dock,ready
  local restoredProject
  window(function(value, dock_id) id,dock=value,dock_id end)
  local last=""
  local nextForgeFocus=0
  local function loop()
    if not id then reaper.defer(loop); return end
    if not reaper.ReaWeb_IsOpen(id) then OpenReaperStudioDialog=nil; return end
    state=chats.current(root)
    if ready and reaper.time_precise()>=nextForgeFocus then
      nextForgeFocus=reaper.time_precise()+0.12
      pcall(forge.followFocus)
    end
    local currentProject=reaper.EnumProjects(-1,"")
    if ready and currentProject~=restoredProject then
      restoredProject=currentProject
      pcall(forge.restore)
    end
    chats.poll(root,face,bridge)
    preferences.update(state,bridge)
    context.follow(state)
    local msg=reaper.ReaWeb_Receive(id)
    while msg and msg~="" do
      local ok,p=pcall(json.decode,msg)
      if ok and type(p)=="table" then
        if p.action=="ready" then
          state.book.quick.reload=nil
          last=""
          ready=true
          -- Enable native routing; editable controls retain WebKit ownership.
          if reaper.ReaWeb_SetShortcutRouting then
            pcall(reaper.ReaWeb_SetShortcutRouting,id,true)
          end
          if reaper.ReaWeb_Focus then pcall(reaper.ReaWeb_Focus,id) end
        elseif p.action=="dismiss" and type(p.index)=="number" then context.dismiss(state,p.index)
        elseif p.action=="send" and not state.pending and not state.plan then
          state.input=tostring(p.message or "")
          face.submit_prompt(state,bridge)
        elseif p.action=="cancel" and state.pending and not state.pending.cancel_job and not state.pending.cancel_requested then
          state.pending.cancel_job,state.status=bridge.cancel_prompt(state.config,state.pending.scope)
          if state.pending.cancel_job then state.status="正在停止回复…" end
        elseif p.action=="new" then chats.new(state.book)
        elseif p.action=="select" and type(p.index)=="number" then
          local tab=state.book.tabs[p.index]
          if tab and not tab.archived and not tab.closed then state.book.selected=p.index; chats.persist(state.book) end
        elseif p.action=="restore" then chats.restore(state.book,p.thread)
        elseif p.action=="delete-archive" and type(p.thread)=="string" then chats.delete(state.book,p.thread)
        elseif p.action=="archive-current" and not state.plan then chats.archive(state.book,state.thread)
        elseif p.action=="archive" and type(p.thread)=="string" and not state.plan then chats.archive(state.book,p.thread)
        elseif p.action=="forge" then
          local success,err=pcall(face.openForge)
          if not success then state.status=tostring(err) end
        elseif p.action=="export" then markdown.export(state)
        elseif p.action=="paste" and not state.clipboard_job then
          state.clipboard_job,state.status=bridge.paste_clipboard_image(state.config)
        elseif p.action=="attach" and type(p.path)=="string" then
          local _,err=context.add_file(state,p.path)
          state.status=err or ""
        elseif p.action=="reference" then
          if p.kind=="restore" then state.excluded={}; state.status=""
          else
            local chip,err=context.attach(p.kind)
            if chip then state.manual[#state.manual+1]=chip end
            state.status=err or ""
          end
          state.next_scan=nil
        elseif p.action=="diagnose" then change_settings(state,{action="diagnose",scope=chats.scope(state)})
        elseif p.action=="restart" then
          local busy=false
          for _,tab in ipairs(state.book.tabs) do
            if tab.pending or tab.clipboard_job or tab.plan then busy=true end
          end
          if busy then state.book.quick.error="请先完成或停止其他对话中的任务。"
          else change_settings(state,{action="restart"}) end
        elseif p.action=="settings-open" then change_settings(state,{action="load"})
        elseif p.action=="image-save" then
          change_settings(state,{action="image",provider=p.provider,baseUrl=p.baseUrl,model=p.model,apiKey=p.apiKey,clear=p.clear})
        elseif p.action=="settings-save" and type(p.provider)=="string" and type(p.model)=="string" then
          change_settings(state,{action="save",provider=p.provider,model=p.model,level=p.level or "off",
            audio=p.audio,permissionMode=p.permissionMode,forgeSavePolicy=p.forgeSavePolicy})
        elseif p.action=="provider-save" and type(p.provider)=="string" then
          change_settings(state,{action="provider",provider=p.provider,baseUrl=p.baseUrl,api=p.api,
            create=p.create==true,apiKey=p.apiKey,models=p.models})
        elseif p.action=="provider-catalog" and type(p.provider)=="string" then
          change_settings(state,{action="catalog",provider=p.provider,baseUrl=p.baseUrl,api=p.api,
            create=p.create==true,apiKey=p.apiKey,models=p.models})
        elseif p.action=="provider-test" and type(p.provider)=="string" then
          change_settings(state,{action="test",provider=p.provider,baseUrl=p.baseUrl,api=p.api,
            create=p.create==true,apiKey=p.apiKey,models=p.models})
        elseif p.action=="provider-remove" and type(p.provider)=="string" then
          change_settings(state,{action="remove_provider",provider=p.provider})
        elseif p.action=="permission-save" and type(p.mode)=="string" then
          change_settings(state,{action="permission",permissionMode=p.mode})
        elseif p.action=="permission-respond" and type(p.id)=="string" then
          if state.plan and state.plan.turn==p.id then
            if p.confirmed==true then
              local _,notice=edits.apply(state.plan)
              local entry=state.messages[#state.messages]
              entry.text=entry.text.."\n\n> "..notice
              state.status=notice
              chats.persist(state.book)
            else state.status="已取消。" end
            state.plan=nil
          else face.respond_permission(state,bridge,p.id,p.confirmed,p.saveChoice,p.noRemind) end
        elseif p.action=="choose-file" then
          local ok,path=reaper.GetUserFileNameForRead("","添加附件","")
          if ok then
            local _,err=context.add_file(state,path)
            state.status=err or ""
          end
        elseif p.action=="close" then reaper.ReaWeb_Close(id); return end
      end
      state=chats.current(root)
      context.follow(state)
      msg=reaper.ReaWeb_Receive(id)
    end
    state.web_ready=ready
    state.web_dock_id=ready and reaper.ReaWeb_IsDocked(id) and dock or nil
    OpenReaperStudioDialog=state
    local encoded=json.encode(snapshot(state))
    if encoded~=last and reaper.ReaWeb_IsReady(id) then
      reaper.ReaWeb_Send(id,encoded)
      last=encoded
    end
    reaper.defer(loop)
  end
  reaper.defer(loop)
end

return M
