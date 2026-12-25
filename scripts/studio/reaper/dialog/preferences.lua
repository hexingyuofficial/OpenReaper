local M = {}
local entry = debug.getinfo(1, "S").source:match("^@(.+)$")
local dir = entry and entry:match("^(.*)/")
local scope = dofile(dir .. "/ui_scope.lua")
local size_or = scope.size
local fit = dofile(dir .. "/selection_pills.lua").fit
local conversations = dir and dofile(dir .. "/conversations.lua") or nil
local levels = { off="关闭", minimal="最低", low="低", medium="中", high="高", xhigh="很高", max="最高" }
local protocols = {
  ["openai-completions"]="OpenAI Chat Completions",
  ["openai-responses"]="OpenAI Responses",
  ["google-generative-ai"]="Google Gemini (原生)",
}

local function request(state, bridge, action)
  local d = state.settings
  local data = {action=action}
  if action=="save" then
    data.provider, data.model, data.level = d.provider, d.model, d.level
    data.audio = d.audio or false
  elseif action=="test_audio" then
    data.audio = d.audio
  elseif action=="permission" then
    data.permissionMode = d.permissionMode or "full"
  elseif d.editor then
    local e=d.editor
    data.provider, data.baseUrl, data.api = e.id,e.baseUrl,e.api
    data.create, data.apiKey, data.models = e.create,e.key,e.models
  end
  d.action,d.notice=action,nil
  d.job,d.error=bridge.preferences(state.config,data)
end

local function poll(state,bridge)
  local d=state.settings
  if not d.job then return d end
  local result=bridge.poll(d.job)
  if not result then return d end
  d.job=nil
  if not result.ok then
    d.error=result.text or "配置读写失败。"
  elseif result.tested~=nil then
    d.notice=result.text
  elseif result.catalog then
    d.editor.catalog=result.catalog
    d.notice="已获取 "..#result.catalog.." 个模型，请选择要添加的模型。"
  else
    -- The modal edits a draft, so cancelling must not change the footer.
    state.book.quick = {value={models=result.models,provider=result.provider,
      model=result.model,level=result.level,levels=result.levels}}
    result.page=d.page
    if d.action~="load" then
      result.notice=result.restart and "提供商已保存，请重启 Agent 后使用。" or "已保存，下次发送生效。"
    end
    state.settings,d=result,result
  end
  return d
end

local function field(ctx,label,t,key,hint,password)
  reaper.ImGui_Text(ctx,label)
  reaper.ImGui_SetNextItemWidth(ctx,-1)
  local changed,v=reaper.ImGui_InputTextWithHint(ctx,"##"..key,hint,t[key] or "",
    password and reaper.ImGui_InputTextFlags_Password() or 0)
  if changed then t[key]=v end
end

local function primary(ctx,text,colors)
  local style <close> = scope.style(ctx)
  style:color(reaper.ImGui_Col_Button(),colors.text)
  style:color(reaper.ImGui_Col_ButtonHovered(),colors.accent)
  style:color(reaper.ImGui_Col_ButtonActive(),colors.text_muted)
  style:color(reaper.ImGui_Col_Text(),colors.window_bg)
  return reaper.ImGui_Button(ctx,text,70)
end

local function gear_button(ctx,colors)
  local size=30
  local clicked=reaper.ImGui_InvisibleButton(ctx,"##studio-settings",size,size)
  local x,y=reaper.ImGui_GetItemRectMin(ctx)
  local hover=reaper.ImGui_IsItemHovered(ctx)
  local color=hover and colors.accent or colors.text_muted
  local cx,cy=x+size/2,y+size/2
  local dl=reaper.ImGui_GetWindowDrawList(ctx)
  reaper.ImGui_DrawList_AddCircle(dl,cx,cy,6,color,12,1.4)
  reaper.ImGui_DrawList_AddCircleFilled(dl,cx,cy,2,color,8)
  for i=0,7 do
    local angle=i*math.pi/4
    reaper.ImGui_DrawList_AddLine(dl,cx+math.cos(angle)*8,cy+math.sin(angle)*8,
      cx+math.cos(angle)*10,cy+math.sin(angle)*10,color,1.6)
  end
  if hover then reaper.ImGui_SetTooltip(ctx,"设置") end
  return clicked
end

local function general(ctx,d,colors,state,bridge)
  reaper.ImGui_Text(ctx,"通用设置")
  reaper.ImGui_Separator(ctx)
  if not d.model then reaper.ImGui_TextWrapped(ctx,"请先在模型页添加提供商。") return end
  reaper.ImGui_Text(ctx,"默认模型")
  reaper.ImGui_SetNextItemWidth(ctx,-1)
  if reaper.ImGui_BeginCombo(ctx,"##model",d.provider.." / "..d.model) then
    local combo <close> = scope.on_exit(ctx,reaper.ImGui_EndCombo)
    for i,m in ipairs(d.models) do
      if reaper.ImGui_Selectable(ctx,m.provider.." / "..m.id.."##"..i,d.model==m.id and d.provider==m.provider) then
        d.model,d.provider,d.notice=m.id,m.provider,nil
        if not m.reasoning then d.level="off" end
        if m.minimum=="low" and (d.level=="off" or d.level=="minimal") then d.level="low" end
      end
    end
  end
  local thinking=false
  for _,m in ipairs(d.models) do
    if d.model==m.id and d.provider==m.provider then thinking=m.reasoning; d.minimum=m.minimum end
  end
  reaper.ImGui_Text(ctx,"思考强度")
  reaper.ImGui_SetNextItemWidth(ctx,-1)
  if reaper.ImGui_BeginCombo(ctx,"##thinking",levels[d.level] or d.level) then
    local combo <close> = scope.on_exit(ctx,reaper.ImGui_EndCombo)
    for _,v in ipairs(d.levels) do
      if (thinking or v=="off") and not (d.minimum=="low" and (v=="off" or v=="minimal")) and reaper.ImGui_Selectable(ctx,levels[v] or v,d.level==v) then d.level,d.notice=v,nil end
    end
  end
  reaper.ImGui_TextColored(ctx,colors.text_muted,"实际支持的强度由所选模型决定。")
  reaper.ImGui_Spacing(ctx)
  reaper.ImGui_Text(ctx,"听音模型")
  reaper.ImGui_SetNextItemWidth(ctx,-1)
  local audio_name=d.audio and (d.audio.provider.." / "..d.audio.model) or "未启用"
  if reaper.ImGui_BeginCombo(ctx,"##audio-model",audio_name) then
    local combo <close> = scope.on_exit(ctx,reaper.ImGui_EndCombo)
    if reaper.ImGui_Selectable(ctx,"未启用",not d.audio) then d.audio,d.notice=nil,nil end
    for i,m in ipairs(d.models) do
      if m.audioProtocol and reaper.ImGui_Selectable(ctx,m.provider.." / "..m.id.."##audio"..i,
          d.audio and d.audio.model==m.id and d.audio.provider==m.provider or false) then
        d.audio,d.notice={provider=m.provider,model=m.id},nil
      end
    end
  end
  reaper.ImGui_TextWrapped(ctx,"请选择支持音频输入的模型。仅在你要求听音时发送片段，聊天模型可单独选择。")
  if d.audio and reaper.ImGui_Button(ctx,"测试听音连接") then request(state,bridge,"test_audio") end
end

local permission_modes = {
  {id="full", label="完全访问", description="允许 Agent 使用 Shell，并按当前 macOS 用户权限读写本机文件。没有系统沙箱。"},
  {id="workspace", label="工作区访问", description="允许读写 Studio 工作区、联网搜索和操作 REAPER；禁用 Shell，并阻止工作区外的文件访问。"},
  {id="ask", label="每次询问", description="每次调用工具前在面板确认。你拒绝后本次调用会停止。"},
}

local function permission_page(ctx,d,colors)
  reaper.ImGui_Text(ctx,"Agent 权限")
  reaper.ImGui_TextColored(ctx,colors.text_muted,"权限会在下一轮对话开始时生效。")
  reaper.ImGui_Separator(ctx)
  local current=d.permissionMode or "full"
  local label="完全访问"
  for _,mode in ipairs(permission_modes) do if current==mode.id then label=mode.label end end
  reaper.ImGui_Text(ctx,"访问模式")
  reaper.ImGui_SetNextItemWidth(ctx,-1)
  if reaper.ImGui_BeginCombo(ctx,"##permission-mode",label) then
    local combo <close> = scope.on_exit(ctx,reaper.ImGui_EndCombo)
    for _,mode in ipairs(permission_modes) do
      if reaper.ImGui_Selectable(ctx,mode.label,current==mode.id) then d.permissionMode=mode.id end
    end
  end
  for _,mode in ipairs(permission_modes) do
    if (d.permissionMode or "full")==mode.id then
      reaper.ImGui_TextWrapped(ctx,mode.description)
      if mode.id=="full" then
        reaper.ImGui_TextColored(ctx,colors.text_muted,"Agent 可执行命令、安装依赖和联网。只在你信任当前模型与提示词时使用。")
      elseif mode.id=="workspace" then
        reaper.ImGui_TextColored(ctx,colors.text_muted,"OpenReaper 对工程的音频、MIDI、FX 等操作仍可用。")
      end
    end
  end
end

local function editor(ctx,d,state,bridge,colors)
  local e=d.editor
  reaper.ImGui_Text(ctx,e.create and "添加模型提供商" or e.id)
  field(ctx,"API 密钥",e,"key",e.configured and "已配置 — 输入新值可替换" or "输入 API 密钥",true)
  reaper.ImGui_Separator(ctx)
  reaper.ImGui_SetNextItemOpen(ctx,true,reaper.ImGui_Cond_Once())
  if reaper.ImGui_CollapsingHeader(ctx,"自定义设置") then
    if e.create then
      field(ctx,"提供商名称",e,"id","英文、数字、下划线或短横线")
      field(ctx,"API 地址",e,"baseUrl","https://example.com 或含版本路径的地址")
    else
      reaper.ImGui_TextColored(ctx,colors.text_muted,"API 地址 · 更换地址请另建提供商")
      reaper.ImGui_TextWrapped(ctx,e.baseUrl)
    end
    reaper.ImGui_Text(ctx,"API 协议")
    reaper.ImGui_SetNextItemWidth(ctx,-1)
    if reaper.ImGui_BeginCombo(ctx,"##protocol",protocols[e.api] or e.api) then
      local combo <close> = scope.on_exit(ctx,reaper.ImGui_EndCombo)
      for id,label in pairs(protocols) do
        if reaper.ImGui_Selectable(ctx,label,e.api==id) then e.api=id end
      end
    end
  end
  reaper.ImGui_Separator(ctx)
  reaper.ImGui_AlignTextToFramePadding(ctx)
  reaper.ImGui_Text(ctx,"模型目录")
  reaper.ImGui_SameLine(ctx)
  if reaper.ImGui_Button(ctx,"获取可用模型") then request(state,bridge,"catalog") end
  reaper.ImGui_SameLine(ctx)
  if reaper.ImGui_Button(ctx,"测试连接") then request(state,bridge,"test") end
  if e.catalog then
    reaper.ImGui_SetNextItemWidth(ctx,-1)
    if reaper.ImGui_BeginCombo(ctx,"##catalog","选择要添加的模型…") then
      local combo <close> = scope.on_exit(ctx,reaper.ImGui_EndCombo)
      local known={}
      for _,m in ipairs(e.models) do known[m.id]=true end
      for _,id in ipairs(e.catalog) do
        if not known[id] and reaper.ImGui_Selectable(ctx,id) then
          e.models[#e.models+1]={id=id,name=id,reasoning=false}
        end
      end
    end
  end
  local remove
  for i,m in ipairs(e.models) do
    reaper.ImGui_PushID(ctx,i)
    local model_id <close> = scope.on_exit(ctx,reaper.ImGui_PopID)
    local w=math.max(80,(size_or(reaper.ImGui_GetContentRegionAvail(ctx),0)-174)/2)
    reaper.ImGui_SetNextItemWidth(ctx,w)
    local _,id=reaper.ImGui_InputTextWithHint(ctx,"##id","模型 ID",m.id)
    m.id=id
    reaper.ImGui_SameLine(ctx)
    reaper.ImGui_SetNextItemWidth(ctx,w)
    local _,name=reaper.ImGui_InputTextWithHint(ctx,"##name","显示名",m.name)
    m.name=name
    reaper.ImGui_SameLine(ctx)
    local _,thinking=reaper.ImGui_Checkbox(ctx,"思考",m.reasoning)
    m.reasoning=thinking
    reaper.ImGui_SameLine(ctx)
    if m.vision==nil then m.vision=id:lower():find("astra")~=nil or id:lower():find("gemini")~=nil or id:lower():find("gpt%-[456]")~=nil end
    _,m.vision=reaper.ImGui_Checkbox(ctx,"视觉",m.vision)
    reaper.ImGui_SameLine(ctx)
    if reaper.ImGui_Button(ctx,"×") then remove=i end
  end
  if remove then table.remove(e.models,remove) end
  if reaper.ImGui_Button(ctx,"+ 添加模型") then e.models[#e.models+1]={id="",name="",reasoning=false} end
end

local function providers(ctx,d,colors)
  reaper.ImGui_Text(ctx,"模型")
  reaper.ImGui_TextColored(ctx,colors.text_muted,"配置提供商的 API 密钥，在通用设置中选择模型。")
  reaper.ImGui_Spacing(ctx)
  for i,p in ipairs(d.providers) do
    scope.child(ctx,"##provider"..i,0,size_or(reaper.ImGui_GetFrameHeight(ctx),24)+26,
      reaper.ImGui_ChildFlags_Borders(),function()
      reaper.ImGui_AlignTextToFramePadding(ctx)
      reaper.ImGui_Text(ctx,p.id)
      reaper.ImGui_SameLine(ctx)
      reaper.ImGui_TextColored(ctx,p.configured and 0x38c878ff or colors.text_muted,p.configured and "● 已配置" or "○ 未配置")
      reaper.ImGui_SameLine(ctx,size_or(reaper.ImGui_GetWindowSize(ctx),0)-76)
      if reaper.ImGui_Button(ctx,"编辑",56) then
        local models={}
        for j,m in ipairs(p.models) do models[j]={id=m.id,name=m.name,reasoning=m.reasoning,vision=m.vision} end
        d.editor={id=p.id,api=p.api,baseUrl=p.baseUrl,configured=p.configured,key="",models=models}
        d.notice,d.error=nil,nil
      end
    end)
  end
  if reaper.ImGui_Button(ctx,"+ 添加模型提供商",-1,36) then
    d.editor={id="",key="",api="openai-completions",baseUrl="",models={},create=true}
    d.notice,d.error=nil,nil
  end
end

local function archives(ctx,state,colors)
  reaper.ImGui_Text(ctx,"已归档对话")
  reaper.ImGui_TextWrapped(ctx,"归档内容和 Pi 会话都会保留。恢复后会重新出现在对话标签中。")
  reaper.ImGui_Separator(ctx)
  local found=false
  for i,tab in ipairs(state.book.tabs) do
    if tab.archived then
      found=true
      local question=tab.title or (tab.messages[1] and tab.messages[1].question) or "新对话"
      reaper.ImGui_TextWrapped(ctx,question)
      reaper.ImGui_SameLine(ctx,math.max(0,size_or(reaper.ImGui_GetWindowSize(ctx),0)-82))
      if reaper.ImGui_Button(ctx,"恢复##archive"..i,70) and conversations and conversations.restore(state.book,tab.thread) then
        state.settings=nil
        reaper.ImGui_CloseCurrentPopup(ctx)
        return true
      end
      reaper.ImGui_Separator(ctx)
    end
  end
  if not found then reaper.ImGui_TextColored(ctx,colors.text_muted,"这里还没有归档的对话。") end
  return false
end

-- Preferences are global. A change is committed only after the helper replies.
local function change(state,bridge,choice)
  local q=state.book.quick
  q.job,q.error=bridge.preferences(state.config,choice)
  q.saving=choice.action=="save" and q.job~=nil
  if q.error then state.status=q.error end
end

function M.switching(state)
  return state.book.quick and state.book.quick.saving
end

function M.update(state,bridge)
  local q=state.book.quick
  if not q then
    state.book.quick={}
    change(state,bridge,{action="load"})
    return
  end
  if not q.job then return end
  local result=bridge.poll(q.job)
  if not result then return end
  q.job,q.saving=nil,false
  if result.ok then
    q.value,q.error=result,nil
  else
    q.error=result.text or "模型设置失败，请重试。"
    state.status=q.error
  end
end

function M.quick_model(ctx,state,bridge,colors)
  local q=state.book.quick
  local v=q.value or {}
  local active
  for _,m in ipairs(v.models or {}) do
    if m.provider==v.provider and m.id==v.model then active=m; break end
  end
  local label=active and (active.name or active.id) or "选择模型"
  if q.job then label=q.saving and "切换中…" or "载入中…" end
  local reasoning=active and active.reasoning
  local w=size_or(reaper.ImGui_GetContentRegionAvail(ctx),0)
  local width=math.max(42,math.min(190,w-(reasoning and 96 or 0)))
  label=fit(ctx,label,math.max(1,width-36))
  reaper.ImGui_SetNextItemWidth(ctx,width)
  if reaper.ImGui_BeginCombo(ctx,"##quick-model",label) then
    local combo <close> = scope.on_exit(ctx,reaper.ImGui_EndCombo)
    if not q.job then
      for i,m in ipairs(v.models or {}) do
        local name=(m.name or m.id).." · "..m.provider
        if reaper.ImGui_Selectable(ctx,name.."##quick"..i,m==active) and m~=active then
          change(state,bridge,{action="save",provider=m.provider,model=m.id,
            level=m.reasoning and (v.level or "off") or "off"})
        end
        if reaper.ImGui_IsItemHovered(ctx) then reaper.ImGui_SetTooltip(ctx,m.id) end
      end
      if q.error and reaper.ImGui_Selectable(ctx,"重新读取") then change(state,bridge,{action="load"}) end
      if reaper.ImGui_Selectable(ctx,"管理模型…") then state.open_models=true end
    end
  end
  if reaper.ImGui_IsItemHovered(ctx) then
    reaper.ImGui_SetTooltip(ctx,q.error or (active and active.provider.." / "..active.id or "切换对话模型"))
  end
  if reasoning then
    reaper.ImGui_SameLine(ctx)
    reaper.ImGui_SetNextItemWidth(ctx,90)
    if reaper.ImGui_BeginCombo(ctx,"##quick-thinking","思考 "..(levels[v.level] or "关闭")) then
      local combo <close> = scope.on_exit(ctx,reaper.ImGui_EndCombo)
      for _,level in ipairs(v.levels) do
        if not (active.minimum=="low" and (level=="off" or level=="minimal")) and reaper.ImGui_Selectable(ctx,levels[level] or level,level==v.level) and level~=v.level and not q.job then
          change(state,bridge,{action="save",provider=v.provider,model=v.model,level=level})
        end
      end
    end
  end
end

function M.draw(ctx,state,bridge)
  if gear_button(ctx,state.palette) then state.open_models=true end
  if state.open_models and not state.book.quick.job then
    state.open_models=nil
    state.settings={page="模型"}
    request(state,bridge,"load")
    reaper.ImGui_OpenPopup(ctx,"设置")
  end
  if not state.settings then return end
  local d=poll(state,bridge)
  local colors=state.palette
  -- Settings is a modal workspace. Keep its first appearance centered in the
  -- REAPER viewport instead of inheriting the sidebar's right-dock position.
  local viewport = reaper.ImGui_GetMainViewport and reaper.ImGui_GetMainViewport(ctx)
  if not viewport then viewport = reaper.ImGui_GetWindowViewport(ctx) end
  if viewport then
    local cx,cy=reaper.ImGui_Viewport_GetCenter(viewport)
    reaper.ImGui_SetNextWindowPos(ctx,cx,cy,reaper.ImGui_Cond_Appearing(),0.5,0.5)
  end
  reaper.ImGui_SetNextWindowSizeConstraints(ctx,560,370,1200,1000)
  reaper.ImGui_SetNextWindowSize(ctx,650,500,reaper.ImGui_Cond_Appearing())
  if not reaper.ImGui_BeginPopupModal(ctx,"设置",nil,reaper.ImGui_WindowFlags_NoCollapse()) then
    if not d.job then state.settings=nil end
    return
  end
  local popup <close> = scope.on_exit(ctx,reaper.ImGui_EndPopup)
  scope.child(ctx,"##sections",122,-70,nil,function()
    local disabled = d.editor or d.job
    if disabled then reaper.ImGui_BeginDisabled(ctx) end
    local section_guard <close> = disabled and scope.on_exit(ctx,reaper.ImGui_EndDisabled)
    for _,page in ipairs({"通用设置","Agent 权限","模型","对话归档"}) do
      if reaper.ImGui_Selectable(ctx,page,d.page==page,0,0,30) and not disabled then
        d.page,d.error,d.notice=page,nil,nil
      end
    end
  end)
  reaper.ImGui_SameLine(ctx)
  local section=d.editor and "edit" or d.page
  scope.child(ctx,"##options"..section,0,-70,nil,function()
    if d.job then reaper.ImGui_Text(ctx,"处理中…")
    elseif d.editor then editor(ctx,d,state,bridge,colors)
    elseif d.page=="对话归档" then archives(ctx,state,colors)
    elseif d.page=="Agent 权限" then permission_page(ctx,d,colors)
    elseif d.providers and d.page=="模型" then providers(ctx,d,colors)
    elseif d.providers then general(ctx,d,colors,state,bridge) end
  end)
  reaper.ImGui_Separator(ctx)
  if d.error or d.notice then reaper.ImGui_TextWrapped(ctx,d.error or d.notice) end
  if not d.job then
    local save=d.editor or (d.page=="通用设置" and d.model) or d.page=="Agent 权限"
    reaper.ImGui_SetCursorPosX(ctx,math.max(12,size_or(reaper.ImGui_GetWindowSize(ctx),0)-(save and 162 or 86)))
    if reaper.ImGui_Button(ctx,d.editor and "取消" or "关闭",70) then
      if d.editor then d.editor,d.notice,d.error=nil,nil,nil
      else state.settings=nil;reaper.ImGui_CloseCurrentPopup(ctx) end
    end
    if save then
      reaper.ImGui_SameLine(ctx)
      if primary(ctx,"保存",colors) then
        request(state,bridge,d.editor and "provider" or d.page=="Agent 权限" and "permission" or "save")
      end
    end
  end
end

return M
