-- Agent seam from REAPER face → Node CLI (studio-pi-send / studio-pi-commands).

local dir = debug.getinfo(1, "S").source:match("^@(.+)/[^/]+$")
local paths = dofile(dir .. "/paths.lua")
local json = dofile(dir .. "/json.lua")
local M = {}

function M.build_request_json(message, chips, scope, context)
  return json.encode({
    contract = "openreaper.studio.prompt_request.v1",
    message = message,
    scope = scope,
    chips = chips,
    context = context,
  })
end

function M.resolve_commands_cli(config)
  if config.piCommandsScript and config.piCommandsScript ~= "" then
    return config.piCommandsScript
  end
  if config.piBridgeScript and config.piBridgeScript ~= "" then
    return (config.piBridgeScript:gsub("studio%-pi%-send%.mjs$", "studio-pi-commands.mjs"))
  end
  return nil
end

-- Launch without waiting. REAPER must keep running the bridge while Pi queries it.
local function launch(config, script, payload, private, fast)
  if not config.nodeCommand or not script then return nil, "Studio 尚未连接。" end
  local dir = private and (paths.studio_dir() .. "/private") or paths.prompt_dir()
  reaper.RecursiveCreateDirectory(dir, 0)
  local base = dir .. "/" .. reaper.genGuid():gsub("[{}]", "")
  local response = base .. ".response.json"
  local request = payload and (base .. ".request.json")
  local args
  if request then
    local file = io.open(request, "w")
    if not file then return nil, "无法保存请求。" end
    local written = file:write(payload)
    local closed = file:close()
    if not written or not closed then
      os.remove(request)
      return nil, "无法保存请求。"
    end
    args = string.format("%q --quiet", request)
  else
    args = string.format("--response-file %q", response)
  end
  local cmd = string.format("%q %q %s", config.nodeCommand, script, args)
  if not reaper.ExecProcess(cmd, -2) then
    if request then os.remove(request) end
    return nil, "无法启动 Studio 后台进程。"
  end
  return { path = response, partial = base .. ".partial.json", request = request, deadline = reaper.time_precise() + (payload and not private and not fast and 7230 or 15) }
end

function M.fetch_commands(config)
  return launch(config, M.resolve_commands_cli(config))
end

function M.send_prompt(config, message, chips, scope, context)
  return launch(config, config.piBridgeScript, M.build_request_json(message, chips, scope, context))
end

function M.paste_clipboard_image(config)
  local script = config.piBridgeScript and config.piBridgeScript:gsub("studio%-pi%-send%.mjs$", "studio-pi-clipboard-image.mjs")
  if not script or script == config.piBridgeScript then return nil, "剪贴板图片暂不可用。" end
  return launch(config, script, json.encode({ contract="openreaper.studio.clipboard_image.v1" }), false, true)
end

local function build_control_json(action, scope)
  return json.encode({ contract = "openreaper.studio.conversation_control.v1", action = action, scope = scope })
end

function M.steer_prompt(config, scope, item)
  return launch(config, config.piBridgeScript, json.encode({
    contract="openreaper.studio.conversation_control.v1", action="steer", scope=scope,
    item={scope=item.scope,message=item.message,chips=item.chips,context=item.ambient}
  }), false, true)
end

function M.cancel_prompt(config, scope)
  return launch(config, config.piBridgeScript, build_control_json("cancel", scope), false, true)
end

function M.permission(config, payload)
  payload.contract = "openreaper.studio.permission_control.v1"
  return launch(config, config.piBridgeScript, json.encode(payload), false, true)
end

function M.preferences(config, payload)
  payload.contract = "openreaper.studio.preferences.v1"
  local job,err=launch(config, config.piBridgeScript, json.encode(payload), true)
  if job and (payload.startup or payload.action=="test" or payload.action=="test_audio" or payload.action=="diagnose" or payload.action=="restart") then
    job.deadline=reaper.time_precise()+80
    job.settings=true
  end
  return job,err
end

function M.poll(job)
  local now = reaper.time_precise()
  if now < (job.next_poll or 0) then return nil end
  job.next_poll = now + 0.08
  local file = io.open(job.path, "r")
  if not file then
    local stream = io.open(job.partial, "r")
    if stream then
      local bytes = stream:read("*a")
      stream:close()
      if bytes ~= job.previous then
        job.previous = bytes
        local ok, chunk = pcall(json.decode, bytes)
        if ok and chunk.turn == job.turn then job.delta,job.tool,job.steps = chunk.text,chunk.tool,chunk.steps end
      end
    end
    if now < job.deadline then return nil end
    if job.request then os.remove(job.request) end
    os.remove(job.partial)
    if job.settings then return {ok=false,text="操作超时，请稍后重试。"} end
    return { ok = false, code = "REQUEST_TIMEOUT", text = "等待后台回复超时。请先核对工程结果，再决定是否重试；原请求不会自动重发。" }
  end
  local raw = file:read("*a")
  file:close()
  os.remove(job.path)
  os.remove(job.partial)
  if job.request then os.remove(job.request) end
  local ok, result = pcall(json.decode, raw)
  if ok and type(result) == "table" and type(result.ok) == "boolean" then return result end
  return { ok = false, text = "无法读取后台回复。" }
end

return M
