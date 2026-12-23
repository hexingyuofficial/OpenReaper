-- Only delivered as a startup argument to the Lab instance, never installed globally.
local run = os.getenv("LAB_RUN")
if not run or not os.getenv("LAB_ROOT") then return end
local home = assert(os.getenv("HOME"))
local root = assert(os.getenv("LAB_ROOT"))
local transport = os.getenv("OPENREAPER_LIVE_BRIDGE_TRANSPORT_DIR")
local bridge_script = os.getenv("OPENREAPER_LIVE_BRIDGE_SCRIPT_PATH")
local function mark(name, value)
  local f = assert(io.open(run .. "/" .. name .. ".tmp", "w"))
  f:write(value or "ok")
  f:close()
  assert(os.rename(run .. "/" .. name .. ".tmp", run .. "/" .. name))
end
local last_audio
local function check()
  local runtime_prefix = root .. "/runtime/"
  if run:sub(1, #runtime_prefix) ~= runtime_prefix or home ~= run .. "/home" or
    reaper.GetResourcePath() ~= root .. "/profile" or
    reaper.get_ini_file():lower() ~= (root .. "/profile/REAPER.ini"):lower() then return "profile" end
  if transport ~= run .. "/transport" then return "transport" end
  if not bridge_script or bridge_script == "" then return "bridge_script" end
  local _, project = reaper.EnumProjects(-1, "")
  if project ~= run .. "/Studio-LAB.RPP" and project ~= run .. "/Studio-B.RPP" then return "project" end
  local info = {}
  for _, id in ipairs({"IDENT_IN", "IDENT_OUT"}) do
    local ok, value = reaper.GetAudioDeviceInfo(id)
    value = tostring(value or "")
    info[#info+1] = id .. "=" .. (ok and value or "(unavailable)")
  end
  local summary = table.concat(info, "\n")
  if reaper.time_precise and summary ~= last_audio then
    last_audio = summary
    mark("audio", summary)
  end
  -- Device selection belongs to the musician. The manual lab never triggers playback.
  if not reaper.ImGui_CreateContext then return "ReaImGui" end
end
local function initialize()
  if not reaper.file_exists(run .. "/active") then return end
  local reason = check()
  if reason then mark("blocked", reason) return end
  local project = reaper.EnumProjects(-1, "")
  local cycle = os.getenv("LAB_CYCLE") == "1"
  local defer = reaper.defer
  local stopped = false
  local next_probe, last_view = 0, nil
  local function probe()
    local now = reaper.time_precise()
    if now < next_probe then return end
    next_probe = now + 0.5
    local reason = check()
    if reason then error(reason) end
    local dialog = OpenReaperStudioDialog
    if not dialog and last_view then
      if last_view ~= "closed" then mark("panel", "closed") last_view = "closed" end
    elseif dialog and dialog.next_scan then
      local view = {"guarded", dialog.open and "open" or "closed"}
      if dialog.dock_id then
        local dock = dialog.dock_id
        view[#view+1] = "dock="..dock
        view[#view+1] = "position="..(dock<0 and reaper.DockGetPosition(~dock) or "float")
        view[#view+1] = "mixerSlot="..reaper.DockGetPosition(0)
        view[#view+1] = math.floor(dialog.width).."x"..math.floor(dialog.height)
      end
      if dialog.palette and dialog.pill_rows then
        local c=dialog.palette
        view[#view+1]=("theme=%s paper=%08x ink=%08x accent=%08x field=%08x rows=%d"):format(
          reaper.GetLastColorThemeFile():match("[^/]+$") or "?", c.window_bg,c.text,c.accent,c.frame_bg,dialog.pill_rows)
      end
      if dialog.pending then view[#view+1] = "pending" end
      if dialog.input ~= "" then view[#view+1] = "draft" end
      for _, c in ipairs(dialog.chips or {}) do
        view[#view+1] = c.kind .. "=" .. tostring(#(c.data.targets or {}))
      end
      local summary = table.concat(view, " ")
      if last_view ~= summary then mark("panel", summary) last_view = summary end
    end
  end
  local function guard(fn)
    defer(function()
      if stopped then return end
      local active, path = reaper.EnumProjects(-1, "")
      if (path ~= run .. "/Studio-LAB.RPP" and path ~= run .. "/Studio-B.RPP") or not reaper.file_exists(run .. "/active") then
        stopped = true
        mark("blocked", "project_or_session_changed")
        return
      end
      local ok, err = pcall(probe)
      if ok then ok, err = pcall(fn) end
      if not ok then
        stopped = true
        mark("blocked", "Lua: " .. tostring(err):sub(1,400))
      end
    end)
  end
  -- This ReaScript has its own Lua state. Guard each deferred tick of both modules.
  reaper.defer = guard
  mark("ready", reaper.GetAppVersion())
  local function start()
    if not reaper.file_exists(run .. "/allow") then guard(start) return end
    local err = check()
    if err then mark("blocked", err) return end
    _G.STREETLIGHT_READ_ONLY = os.getenv("LAB_ALLOW_TEMPLATES") ~= "1"
    reaper.ShowConsoleMsg = function(line)
      local f = assert(io.open(run .. "/bridge.log", "a"))
      f:write(line)
      f:close()
    end
    dofile(assert(bridge_script))
    dofile(root .. "/profile/Scripts/OpenReaper/openreaper_studio_dialog.lua")
    mark("loaded")
    if cycle then
      local function tick()
        if not reaper.file_exists(run .. "/finish") then guard(tick) return end
        local active, path = reaper.EnumProjects(-1, "")
        local dialog = OpenReaperStudioDialog
        if active ~= project or path ~= run .. "/Studio-LAB.RPP" or reaper.EnumProjects(1, "")
          or reaper.GetPlayState() ~= 0 or reaper.IsProjectDirty(project) ~= 0
          or not dialog or dialog.pending or dialog.input ~= "" or dialog.settings then
          mark("blocked", "实验窗口有变化，保留窗口。")
          return
        end
        mark("clean-exit")
        reaper.Main_OnCommand(40004,0)
      end
      guard(tick)
    end
  end
  guard(start)
end
initialize()
