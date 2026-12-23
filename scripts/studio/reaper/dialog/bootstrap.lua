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
    project_bindings = {}, orphans = {}, config = runtime_config.read_face_config(),
  }
  runtime_config.consume_open_on_load_flag()
  local state = conversations.current(root)
  OpenReaperStudioDialog = state

  local function loop()
    if not state.open then
      state.running = false
      OpenReaperStudioDialog = nil
      return
    end
    conversations.poll(root, ui_face, agent_bridge)
    state = conversations.current(root)
    OpenReaperStudioDialog = state
    state.layout_initialized = root.layout_initialized
    ui_face.draw(state, root.ctx, context_chip, agent_bridge)
    root.layout_initialized = state.layout_initialized
    reaper.defer(loop)
  end

  reaper.defer(loop)
  return true
end

return M
