local function module_paths()
  local entry = debug.getinfo(1, "S").source:match("^@(.+)$")
  local dir = entry:match("^(.*)/")
  local paths = dofile(dir .. "/paths.lua")
  return paths, dofile(dir .. "/json.lua")
end

local paths, json = module_paths()

local M = {}

function M.read_face_config()
  local file = io.open(paths.face_config_path(), "r")
  if not file then
    return {}
  end
  local content = file:read("*a")
  file:close()
  local ok, config = pcall(json.decode, content)
  if not ok or type(config) ~= "table" then return {} end
  for _, key in ipairs({"nodeCommand", "piBridgeScript", "piCommandsScript"}) do
    if type(config[key]) == "string" then config[key] = config[key]:gsub("\\", "/") end
  end
  return config
end

function M.consume_open_on_load_flag()
  local flag_path = paths.open_on_load_path()
  local file = io.open(flag_path, "r")
  if not file then
    return false
  end
  file:close()
  os.remove(flag_path)
  return true
end

return M
