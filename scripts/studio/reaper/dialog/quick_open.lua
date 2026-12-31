-- A short-lived REAPER action: focus the existing panel, or launch the
-- separate deferred action so this shortcut can be used again immediately.
local r=reaper
-- Explicit user invocation is the opt-in to show the panel again.
r.SetExtState("OpenReaper.Studio","web-user-closed","0",true)
local id=tonumber(r.GetExtState("OpenReaper.Studio","web-window"))
if id and r.ReaWeb_IsOpen(id) then
  r.ReaWeb_Focus(id)
  return
end
local dir=debug.getinfo(1,"S").source:gsub("\\","/"):match("^@(.+)/[^/]+$")
local entry=dir:match("^(.*)/studio/dialog$").."/openreaper_studio_dialog.lua"
local cmd=r.AddRemoveReaScript(true,0,entry,true)
if cmd and cmd>0 then r.Main_OnCommand(cmd,0) end
