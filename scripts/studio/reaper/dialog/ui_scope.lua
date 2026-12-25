-- REAPER 7 uses Lua 5.4. A <close> guard unwinds on return and on Lua errors,
-- before the outer defer loop handles the fault.
local M = {}
local guard = { __close = function(self) self.finish(self.ctx) end }

function M.on_exit(ctx, finish)
  return setmetatable({ctx=ctx, finish=finish}, guard)
end

function M.font(ctx, fonts, kind, size)
  if not fonts or not fonts[kind] then return nil end
  reaper.ImGui_PushFont(ctx, fonts[kind], size)
  return M.on_exit(ctx, reaper.ImGui_PopFont)
end

function M.child(ctx, name, width, height, flags, draw)
  -- Unlike Dear ImGui in C++, ReaImGui already calls EndChild when clipped.
  if not reaper.ImGui_BeginChild(ctx, name, width, height, flags) then return false end
  local child <close> = M.on_exit(ctx, reaper.ImGui_EndChild)
  draw()
  return true
end

local Style = {}
Style.__index = Style

function M.style(ctx)
  return setmetatable({ctx=ctx, colors=0, vars=0}, Style)
end

function Style:color(id, value)
  reaper.ImGui_PushStyleColor(self.ctx, id, value)
  self.colors = self.colors + 1
end

function Style:var(id, ...)
  reaper.ImGui_PushStyleVar(self.ctx, id, ...)
  self.vars = self.vars + 1
end

function Style:__close()
  if self.vars > 0 then reaper.ImGui_PopStyleVar(self.ctx, self.vars) end
  if self.colors > 0 then reaper.ImGui_PopStyleColor(self.ctx, self.colors) end
end

function M.size(value, fallback)
  if type(value) == "number" and value == value then return value end
  return fallback
end

return M
