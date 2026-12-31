-- Studio runtime paths (read by all dialog modules).

local M = {}

function M.home_dir()
  if package.config:sub(1,1) == "\\" then
    -- REAPER paths are UTF-8; Lua getenv may return local code-page bytes.
    local dir = debug.getinfo(1,"S").source:gsub("\\","/"):match("^@(.+/)")
    local file = dir and io.open(dir.."studio-home.txt","rb")
    if file then
      local home = file:read("*a")
      file:close()
      if home and home:match("^%a:/") and utf8.len(home) then return home end
    end
    local home = assert(os.getenv("USERPROFILE"), "USERPROFILE missing")
    assert(utf8.len(home), "Reinstall Studio to update the Windows profile path")
    return (home:gsub("\\","/"))
  end
  return os.getenv("HOME") or ""
end

function M.studio_dir()
  return M.home_dir() .. "/.openreaper/studio"
end

function M.face_config_path()
  return M.studio_dir() .. "/face-config-v1.json"
end

function M.open_on_load_path()
  return M.studio_dir() .. "/open-face-on-load"
end

function M.prompt_dir()
  return M.studio_dir() .. "/prompts"
end

function M.module_dir(entry_script_path)
  local dir = entry_script_path:match("^(.*)/[^/]+$")
  if not dir then
    return nil
  end
  return dir .. "/studio/dialog"
end

return M
