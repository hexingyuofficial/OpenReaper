-- Theme colors are native RGB in REAPER and packed RRGGBBAA in ReaImGui.
-- Keep the sidebar comfortable at its smallest size while leaving the right
-- dock splitter free to resize it.  The max values only protect the layout
-- from an accidental full-screen drag; normal dock resizing remains native.
local M = {
  layout = {
    title = "OpenReaper Studio", width = 340, height = 560,
    min_width = 280, min_height = 360, max_width = 1400, max_height = 1400,
  },
}

-- The legacy launch helper recognizes its original window title.
if os.getenv("LAB_ROOT") then M.layout.title = "Open Reaper Agent" end

local function read(key, fallback)
  local value = reaper.GetThemeColor(key, 0)
  if not value or value == -1 then return fallback end
  local r, g, b = reaper.ColorFromNative(value & 0xffffff)
  return (r << 24) | (g << 16) | (b << 8) | 255
end

local function mix(a, b, t)
  local result = 255
  for shift = 8, 24, 8 do
    local x, y = (a >> shift) & 255, (b >> shift) & 255
    result = result | (math.floor(x + (y - x) * t + 0.5) << shift)
  end
  return result
end

local function linear(channel)
  local x = (channel & 255) / 255
  if x <= 0.04045 then return x / 12.92 end
  return ((x + 0.055) / 1.055) ^ 2.4
end

local function luminance(c)
  return 0.2126 * linear(c >> 24) + 0.7152 * linear(c >> 16) + 0.0722 * linear(c >> 8)
end

local function readable(ink, paper, minimum)
  local bg = luminance(paper)
  local target = bg > 0.179 and 0x000000ff or 0xffffffff
  for i = 0, 20 do
    local color = mix(ink, target, i / 20)
    local fg = luminance(color)
    if (math.max(bg, fg) + 0.05) / (math.min(bg, fg) + 0.05) >= minimum then return color end
  end
  return target
end

-- Each large surface gets one vote. A light media list or dialog can coexist
-- with a dark arrange view. Retain the palette of the median-brightness area.
local surfaces = {
  "col_main_bg2", "col_mixerbg", "col_tracklistbg", "col_arrangebg",
  "col_tr1_bg", "col_tr2_bg", "col_tl_bg", "docker_bg", "col_main_bg", "genlist_bg",
}

local function workspace_color(samples)
  if #samples == 0 then return 0x303030ff end
  table.sort(samples, function(a, b) return luminance(a) < luminance(b) end)
  local mid = (#samples + 1) / 2
  return mix(samples[math.floor(mid)], samples[math.ceil(mid)], 0.5)
end

-- Also pick up edits to the active theme without requiring a change of file.
function M.refresh()
  local now = reaper.time_precise()
  if M.colors and now < M.next_check then return M.colors end
  M.next_check = now + 0.35
  local samples = {}
  for _, name in ipairs(surfaces) do
    local color = read(name)
    if color then samples[#samples + 1] = color end
  end
  local fg = read("genlist_fg", read("col_main_text", 0xe0e0e0ff))
  local chrome_text = read("col_main_text2", fg)
  local selection = read("genlist_selbg", fg)
  local input = read("col_main_editbk")
  -- Mixer background is the user's main reference surface in REAPER.  The
  -- previous median across arrange and mixer surfaces made a black Mixer
  -- produce a visibly gray Studio panel, especially with dark custom themes.
  local mixer = read("col_mixerbg")
  local key = table.concat(samples, "/") .. ":" .. table.concat({mixer or 0, fg, chrome_text, selection, input or 0}, "/")
  if M.key == key then return M.colors end
  M.key = key
  local paper = mixer or workspace_color(samples)
  local level = luminance(paper)
  local function distance(color) return math.abs(luminance(color) - level) end
  local ink = readable(distance(fg) > distance(chrome_text) and fg or chrome_text, paper, 7)
  local accent = readable(selection, paper, 4.5)
  -- Ignore contrasting dialog backgrounds. A dark panel needs a dark composer too.
  local field = paper
  if input and distance(input) < 0.12 then field = mix(paper, input, 0.55) end
  -- Keep dark themes dark.  A small lift still separates input fields from
  -- the panel without turning a black Mixer into a gray rectangle.
  field = mix(field, 0xffffffff, level > 0.35 and 0.32 or 0.025)
  if level > 0.86 then field = mix(paper, ink, 0.055) end
  local chip = mix(field, accent, 0.16)
  local hover = mix(chip, accent, 0.10)
  M.colors = {
    window_bg = paper, child_bg = paper, frame_bg = field,
    text = ink, text_muted = readable(mix(paper, ink, 0.65), paper, 4.5),
    accent = accent, on_accent = readable(paper, accent, 4.5),
    field_text = readable(ink, field, 4.5), hint = readable(mix(field, ink, 0.64), field, 4.5),
    chip = chip, chip_hover = hover, chip_text = readable(ink, chip, 4.5),
    chip_hover_text = readable(ink, hover, 4.5), outline = mix(chip, accent, 0.32),
    palette_row = mix(paper, accent, 0.12), palette_row_hover = mix(paper, accent, 0.22),
    border = mix(paper, ink, 0.19), muted_fill = mix(paper, ink, 0.08),
  }
  return M.colors
end

local styles = {
  WindowBg="window_bg", ChildBg="child_bg", PopupBg="window_bg", Text="text",
  TextDisabled="text_muted", Border="border", Separator="border", FrameBg="frame_bg",
  FrameBgHovered="frame_bg", FrameBgActive="frame_bg", Button="muted_fill",
  ButtonHovered="palette_row", ButtonActive="palette_row_hover", Header="palette_row",
  HeaderHovered="palette_row_hover", HeaderActive="palette_row_hover",
  ScrollbarBg="window_bg", ScrollbarGrab="border", ScrollbarGrabHovered="text_muted",
  ScrollbarGrabActive="accent", TextSelectedBg="chip_hover",
}
function M.push_window_style(ctx)
  local colors = M.refresh()
  local n = 0
  for id, key in pairs(styles) do
    reaper.ImGui_PushStyleColor(ctx, reaper["ImGui_Col_" .. id](), colors[key])
    n = n + 1
  end
  reaper.ImGui_PushStyleVar(ctx, reaper.ImGui_StyleVar_WindowPadding(), 12, 12)
  reaper.ImGui_PushStyleVar(ctx, reaper.ImGui_StyleVar_FramePadding(), 8, 6)
  reaper.ImGui_PushStyleVar(ctx, reaper.ImGui_StyleVar_FrameRounding(), 7)
  reaper.ImGui_PushStyleVar(ctx, reaper.ImGui_StyleVar_ItemSpacing(), 6, 6)
  reaper.ImGui_PushStyleVar(ctx, reaper.ImGui_StyleVar_ChildRounding(), 10)
  return n
end

function M.pop_window_style(ctx, n)
  reaper.ImGui_PopStyleVar(ctx, 5)
  reaper.ImGui_PopStyleColor(ctx, n)
end

return M
