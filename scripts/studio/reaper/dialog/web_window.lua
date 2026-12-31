-- ReaWebAPI exposes a boolean docking switch. REAPER stores the Docker
-- location by the plugin's per-window identifier (ReaWebAPI 0.3.10.19).
local dir = debug.getinfo(1, "S").source:match("^@(.+)/[^/]+$")
local json = dofile(dir.."/json.lua")
local function read(path)
  local f=io.open(path,"rb")
  if not f then return end
  local raw=f:read("*a")
  f:close()
  local ok,v=pcall(json.decode,raw)
  if ok and type(v)=="table" then return v end
end

local root=dir.."/web/"
local function placement()
  local id=read(root..".reawebapi/identity.json")
  if not id or not tostring(id.appId):match("^app%-[%w%-]+$") then return end
  local folder=reaper.GetResourcePath().."/ReaWebAPI/Apps/"..id.appId.."/WindowState"
  reaper.EnumerateFiles(folder,-1)
  for i=0,31 do
    local name=reaper.EnumerateFiles(folder,i)
    if not name then break end
    if name:match("%-0%.json$") then
      local path=folder.."/"..name
      local v=read(path)
      if v and v.schema==1 and v.entry=="index.html" then return v,"ReaWebAPI:"..name:sub(1,-6) end
    end
  end
end

local function right_slot()
  if os.getenv("LAB_ROOT") and reaper.DockGetPosition(14)==3 then return 14 end
  for i=15,0,-1 do
    if reaper.DockGetPosition(i)==3 then return i end
  end
end

return function(callback)
  local function open(hidden)
    local id=reaper.ReaWeb_OpenEx(root.."index.html",json.encode({instanceKey="openreaper-studio",hidden=hidden}))
    assert(id>0,"ReaWebAPI: "..tostring(reaper.ReaWeb_GetLastError()))
    return id
  end
  local function show(record,key,fresh)
    local slot=record and record.dockId
    local dock=key and (fresh or os.getenv("LAB_ROOT")) and right_slot()
    if dock then
      reaper.Dock_UpdateDockID(key,dock)
      slot=dock
    end
    local id=open(false)
    -- Preserve the saved Docker slot even when the window was temporarily
    -- floated; OpenReaper Studio is intended to live in REAPER's Docker.
    if slot and not reaper.ReaWeb_IsDocked(id) then reaper.ReaWeb_SetDocked(id,true) end
    callback(id,slot)
  end
  local record,key=placement()
  if record then return show(record,key,false) end
  local first=open(true)
  local deadline=reaper.time_precise()+10
  local function init()
    if not reaper.ReaWeb_IsReady(first) and reaper.time_precise()<deadline then return reaper.defer(init) end
    reaper.ReaWeb_Close(first)
    -- A closed hidden instance can still own slot 0 while WebKit tears down.
    -- Let the host publish its placement before reopening the same instance.
    local closed=reaper.time_precise()
    local function restore()
      local elapsed=reaper.time_precise()-closed
      if elapsed<0.5 then return reaper.defer(restore) end
      local saved,target=placement()
      if not saved and elapsed<3 then return reaper.defer(restore) end
      show(saved,target,true)
    end
    reaper.defer(restore)
  end
  reaper.defer(init)
end
