-- Bootstraps the Studio dialog loop (single instance).

local function load_sibling(name)
  local entry = debug.getinfo(1, "S").source:match("^@(.+)$")
  local dir = entry:match("^(.*)/")
  return dofile(dir .. "/" .. name .. ".lua")
end

local runtime_config = load_sibling("runtime_config")
local context_chip = load_sibling("context_chip")
local agent_bridge = load_sibling("agent_bridge")
local ui_face = load_sibling("ui_face")

local conversations = load_sibling("conversations")
local M = {}

function M.start()
  if not reaper.ImGui_CreateContext then
    return false, "ReaImGui missing"
  end

  if OpenReaperStudioDialog and OpenReaperStudioDialog.running then
    OpenReaperStudioDialog.focus = true
    return true
  end

  local root = {
    ctx = reaper.ImGui_CreateContext("OpenReaper Studio", reaper.ImGui_ConfigFlags_DockingEnable()),
    project_bindings = {}, config = runtime_config.read_face_config(),
  }
  -- ReaImGui 0.10 sizes fonts per push. Attach only once, before the first frame.
  if reaper.ImGui_CreateFont and reaper.ImGui_FontFlags_Bold and reaper.ImGui_Attach then
    local ok, fonts = pcall(function()
      local regular = reaper.ImGui_CreateFont("PingFang SC")
      local bold = reaper.ImGui_CreateFont("PingFang SC", reaper.ImGui_FontFlags_Bold())
      reaper.ImGui_Attach(root.ctx,regular)
      reaper.ImGui_Attach(root.ctx,bold)
      return {regular=regular,bold=bold}
    end)
    if ok then root.fonts=fonts end
  end
  runtime_config.consume_open_on_load_flag()
  local state = conversations.current(root)
  OpenReaperStudioDialog = state

  local function frame()
    if not state.render_fault then
      conversations.poll(root, ui_face, agent_bridge)
      state = conversations.current(root)
      OpenReaperStudioDialog = state
    end
    state.layout_initialized = root.layout_initialized
    state.fonts = root.fonts
    ui_face.draw(state, root.ctx, context_chip, agent_bridge)
    root.layout_initialized = state.layout_initialized
  end

  local function loop()
    if not state.open then
      state.running = false
      OpenReaperStudioDialog = nil
      return
    end
    local ok, err = xpcall(frame, debug.traceback)
    if not ok then
      -- Redraw once on the next tick. Never replay a prompt or an edit.
      if root.last_loop_error then state.render_fault = true end
      local detail = tostring(err)
      if detail ~= root.last_loop_error and reaper.ShowConsoleMsg then
        pcall(reaper.ShowConsoleMsg, "[OpenReaper Agent] UI frame failed:\n" .. detail .. "\n")
      end
      root.last_loop_error = detail
    else
      root.last_loop_error = nil
    end
    reaper.defer(loop)
  end

  reaper.defer(loop)
  return true
end

return M
