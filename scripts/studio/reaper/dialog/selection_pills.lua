-- Size by rendered glyphs so wide names and Chinese text wrap like the host.
local M = {}
local gap = 6
local dir = debug.getinfo(1, "S").source:match("^@(.+)/[^/]+$")
local size_or = dofile(dir .. "/ui_scope.lua").size

local function label_for(chip)
  local targets = chip.data.targets or {}
  if chip.kind == "item" and #targets == 1 then
    local name = targets[1].name
    if name and name ~= "" then return (targets[1].source_type=="VIDEO" and "视频 · " or "")..name end
    return targets[1].midi and "MIDI 片段" or "音频片段"
  end
  if chip.kind == "time" then return ("%.2f–%.2f s"):format(chip.data.start, chip.data["end"]) end
  return chip.label
end

local function fit(ctx, text, budget)
  text = text:gsub("[%z\1-\31\127]", " ")
  budget = size_or(budget,0)
  local size = utf8.len(text)
  if not size then return "…" end
  if size <= 64 and size_or(reaper.ImGui_CalcTextSize(ctx, text),0) <= budget then return text end
  local low, high = 0, math.min(64, size)
  while low < high do
    local mid = math.ceil((low + high) / 2)
    local candidate = text:sub(1, utf8.offset(text, mid + 1) - 1) .. "…"
    if size_or(reaper.ImGui_CalcTextSize(ctx, candidate),0) <= budget then low = mid else high = mid - 1 end
  end
  return text:sub(1, utf8.offset(text, low + 1) - 1) .. "…"
end

M.fit = fit

function M.layout(ctx, chips, width)
  local h = math.ceil(size_or(reaper.ImGui_GetTextLineHeight(ctx),16) + 11)
  width = math.max(1,size_or(width,1))
  local limit = width
  if #chips > 1 and width >= 2 * (2 * h + 35) + gap then limit = math.floor((width - gap) / 2) end
  local result = { rows = 0, height = 0, h = h }
  local used = 0
  for i, chip in ipairs(chips) do
    local label = fit(ctx, label_for(chip) or chip.label, math.max(0, limit - 2 * h))
    local w = math.max(1, math.min(limit, math.ceil(size_or(reaper.ImGui_CalcTextSize(ctx, label),0) + 2 * h)))
    local join = used > 0 and used + gap + w <= width
    if not join then
      result.rows = result.rows + 1
      used = 0
    end
    result[i] = { label = label, width = w, join = join }
    used = used + (join and gap or 0) + w
  end
  result.height = result.rows * (h + gap)
  return result
end

local peaks = {2,4,6,3,2}
local function icon(dl, chip, x, y, c)
  if chip.kind == "file" then
    reaper.ImGui_DrawList_AddRect(dl, x-5, y-7, x+5, y+7, c, 1.5)
    for i=0,1 do reaper.ImGui_DrawList_AddLine(dl,x-2,y+3*i,x+2,y+3*i,c) end
  elseif chip.kind == "time" then
    reaper.ImGui_DrawList_AddCircle(dl, x, y, 5, c, 16, 1.4)
    reaper.ImGui_DrawList_AddLine(dl, x, y, x, y-3, c, 1.4)
    reaper.ImGui_DrawList_AddLine(dl, x, y, x+2, y+1, c, 1.4)
  elseif chip.kind == "track" then
    for i = -1, 1 do
      local xx = x + i*4
      reaper.ImGui_DrawList_AddLine(dl, xx, y-5, xx, y+5, c)
      reaper.ImGui_DrawList_AddCircleFilled(dl, xx, y + (i == 0 and -2 or 2), 1.8, c)
    end
  elseif chip.kind == "midi_notes" or (chip.data.targets and chip.data.targets[1] and chip.data.targets[1].midi) then
    for i = -1, 1 do
      reaper.ImGui_DrawList_AddRectFilled(dl, x-3+i*3, y-1-i*3, x+3+i*3, y+1-i*3, c)
    end
  else
    for i = -2, 2 do
      local h = peaks[i+3]
      reaper.ImGui_DrawList_AddLine(dl, x+i*2.5, y-h, x+i*2.5, y+h, c, 1.5)
    end
  end
end

local function details(chip)
  if chip.kind == "file" then return "视觉模型可读取图片和视频帧\n" .. chip.data.path end
  local rows = {chip.label}
  local targets = chip.data.targets or {}
  if #targets > 1 then
    for i = 1, math.min(12, #targets) do
      local t = targets[i]
      rows[#rows+1] = t.name or ("MIDI %d · 力度 %d"):format(t.pitch, t.velocity)
    end
    if #targets > 12 then rows[#rows+1] = "还有 " .. (#targets - 12) .. " 个" end
  end
  return table.concat(rows, "\n")
end

function M.draw(ctx, state, layout, chip_mod, colors)
  local dl = reaper.ImGui_GetWindowDrawList(ctx)
  local h = layout.h
  for i, spec in ipairs(layout) do
    local chip = state.chips[i]
    if spec.join then reaper.ImGui_SameLine(ctx, 0, gap) end
    local clicked = reaper.ImGui_InvisibleButton(ctx, "##reference"..i, spec.width, h)
    local x, y = reaper.ImGui_GetItemRectMin(ctx)
    local r, cy = x + spec.width, y + h/2
    local hover = reaper.ImGui_IsItemHovered(ctx)
    local close = hover and size_or(reaper.ImGui_GetMousePos(ctx),-math.huge) >= r - h
    local ink = hover and colors.chip_hover_text or colors.chip_text
    reaper.ImGui_DrawList_AddRectFilled(dl, x, y, r, y+h, hover and colors.chip_hover or colors.chip, h/2)
    reaper.ImGui_DrawList_AddRect(dl, x, y, r, y+h, colors.outline, h/2)
    if spec.width >= 2*h then
      icon(dl, chip, x+h/2+1, cy, ink)
      reaper.ImGui_DrawList_AddText(dl, x+h, math.floor(cy-size_or(reaper.ImGui_GetTextLineHeight(ctx),16)/2), ink, spec.label)
    end
    local cx = r-h/2
    if close then reaper.ImGui_DrawList_AddCircleFilled(dl, cx, cy, 8, colors.outline) end
    reaper.ImGui_DrawList_AddLine(dl, cx-3, cy-3, cx+3, cy+3, ink, 1.5)
    reaper.ImGui_DrawList_AddLine(dl, cx-3, cy+3, cx+3, cy-3, ink, 1.5)
    if hover then reaper.ImGui_SetTooltip(ctx, close and (chip.kind == "file" and "移除附件" or "移除引用，保留工程选区") or details(chip)) end
    if clicked and close then chip_mod.dismiss(state, i) end
  end
end

return M
