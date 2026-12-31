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
  if not reaper.ReaWeb_OpenEx then return "ReaWebAPI" end
end
local function initialize()
  if not reaper.file_exists(run .. "/active") then return end
  local reason = check()
  if reason then mark("blocked", reason) return end
  local project = reaper.EnumProjects(-1, "")
  local cycle = os.getenv("LAB_CYCLE") == "1"
  if cycle then
    -- The host locale must not turn UTF-8 bytes into escaped controls in history.
    local json = dofile(root .. "/profile/Scripts/OpenReaper/studio/dialog/json.lua")
    local sample = "例 子#1.wav\t中文提问\n\1"
    local saved = json.encode({attachments = {sample}})
    if not utf8.len(saved) or saved:find("[%z\1-\31]") or json.decode(saved).attachments[1] ~= sample then
      mark("blocked", "attachment_history_encoding")
      return
    end
  end
  local defer = reaper.defer
  local stopped = false
  local web_grace_until = reaper.time_precise() + 15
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
    elseif dialog and dialog.next_scan and dialog.web_ready then
      local view = {"guarded", dialog.open and "open" or "closed"}
      if dialog.web_dock_id then
        view[#view+1] = "dock="..dialog.web_dock_id
        view[#view+1] = "position="..reaper.DockGetPosition(dialog.web_dock_id)
      elseif dialog.dock_id then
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
        if (not path or path == "") and reaper.file_exists(run .. "/active") and reaper.time_precise() < web_grace_until then
          guard(fn)
          return
        end
        stopped = true
        mark("blocked", "project_or_session_changed")
        return
      end
      local ok, err = xpcall(probe, debug.traceback)
      if ok then ok, err = xpcall(fn, debug.traceback) end
      if not ok then
        stopped = true
        mark("blocked", "Lua: " .. tostring(err):sub(1,2000))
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
    local listener_enabled = cycle or os.getenv("LAB_ALLOW_TEMPLATES") == "1"
    if listener_enabled then
      if cycle then reaper.Undo_BeginBlock2(project) end
      local master = reaper.GetMasterTrack(project)
      local fx = reaper.TrackFX_AddByName(master, "JS: OpenReaper: Listen Buffer", false, -1)
      if fx < 0 then mark("blocked", "listener_jsfx_not_found") return end
      if cycle then
        local face = assert(OpenReaperStudioDialog)
        face.messages={{question="试一下",elapsed=3,tools={{name="template.project.read_summary",ms=51}},
          text="# 工程\n## 独立检查\n- 列表\n> 选区\n|轨道|值|\n|---|---|\n|A|2|\n```lua\nexample\n```"}}
        local track = reaper.GetTrack(project, 0)
        if not track then mark("blocked", "audio_test_track_missing") return end
        reaper.SetOnlyTrackSelected(track)
        reaper.InsertMedia(run .. "/Tone-440Hz.wav", 0)
        -- InsertMedia can leave the edit cursor at the new item's end on a
        -- fresh profile. Seek to the known start before starting the probe so
        -- the synthetic tone actually traverses the Master listener.
        if reaper.SetEditCurPos2 then
          reaper.SetEditCurPos2(project, 0, false, true)
        else
          reaper.SetEditCurPos(0, false, true)
        end
        reaper.Undo_EndBlock2(project, "OpenReaper Lab synthetic audio probe", -1)
        -- Only the disposable generated fixture is saved; the later playback
        -- and capture verification itself remains read-only.
        reaper.Main_SaveProject(project, false)
        if reaper.IsProjectDirty(project) ~= 0 then
          mark("blocked", "synthetic_lab_fixture_save_failed")
          return
        end
        reaper.OnPlayButton()
        mark("listener", "installed-and-playing")
      else
        mark("listener", "installed-ready-for-user-playback")
      end
    end
    mark("loaded")
    if cycle then
      local function tick()
        if not reaper.file_exists(run .. "/finish") then guard(tick) return end
        if OpenReaperStudioDialog and OpenReaperStudioDialog.render_fault then mark("blocked","render_fault") return end
        if reaper.GetPlayState() ~= 0 then reaper.OnStopButton() end
        local active, path = reaper.EnumProjects(-1, "")
        local next_project = reaper.EnumProjects(1, "")
        local dialog = OpenReaperStudioDialog
        local status = (active == project and "active_ok" or "active_changed") ..
          " path=" .. tostring(path) .. " next=" .. tostring(next_project) ..
          " play=" .. tostring(reaper.GetPlayState()) ..
          " dirty=" .. tostring(reaper.IsProjectDirty(project)) ..
          " dialog=" .. tostring(dialog ~= nil) ..
          " pending=" .. tostring(dialog and dialog.pending) ..
          " input=" .. tostring(dialog and dialog.input) ..
          " settings=" .. tostring(dialog and dialog.settings)
        if active ~= project or path ~= run .. "/Studio-LAB.RPP" or next_project
          or reaper.GetPlayState() ~= 0 or reaper.IsProjectDirty(project) ~= 0
          or not dialog or dialog.pending or dialog.input ~= "" or dialog.settings then
          mark("blocked", "实验窗口有变化，保留窗口。 " .. status)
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
