-- OpenReaper Studio — dialog entry (installed to REAPER Scripts/OpenReaper/).
-- Modules live alongside under studio/dialog/ (copied by studio-start).

if not reaper then
  return
end

local function script_dir()
  local info = debug.getinfo(1, "S")
  local source = (info.source or ""):gsub("\\","/")
  local path = source:match("^@(.+)$")
  if not path then
    return nil
  end
  return path:match("^(.*)/")
end

local dir = script_dir()
if not dir then
  reaper.ShowConsoleMsg("[OpenReaper Studio] Could not resolve script directory.\n")
  return
end

-- Studio ships one face: the WebView implementation. Release packages include
-- ReaWebAPI, so a missing WebView runtime is an installation error.
if not (reaper.ReaWeb_OpenEx and reaper.ReaWeb_IsReady and reaper.ReaWeb_Receive
    and reaper.ReaWeb_Send and reaper.ReaWeb_Close) then
  local message = "OpenReaper Studio needs ReaWebAPI for its WebView interface."
  reaper.ShowConsoleMsg("[OpenReaper Studio] " .. message .. "\n")
  if reaper.MB then reaper.MB(message, "OpenReaper Studio", 0) end
  return
end

dofile(dir .. "/studio/dialog/web.lua").start()
