-- Prefer a system Chinese font so CJK text does not fall back to mixed faces.
-- ReaImGui 0.10 loads family names or font files and applies sizes at PushFont.
local M = {}

local candidates = {
  -- macOS ships this simplified-Chinese face even when PingFang is unavailable.
  "/System/Library/Fonts/Hiragino Sans GB.ttc",
  "/System/Library/Fonts/PingFang.ttc",
  "/System/Library/Fonts/Supplemental/PingFang.ttc",
  -- Windows and Linux fallbacks for installations that run Studio outside macOS.
  "C:/Windows/Fonts/msyh.ttc",
  "C:/Windows/Fonts/simsun.ttc",
  "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
  "/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc",
  "/usr/share/fonts/truetype/wqy/wqy-microhei.ttc",
  -- Family-name fallbacks let CoreText/fontconfig resolve managed system fonts.
  "Hiragino Sans GB",
  "PingFang SC",
  "Microsoft YaHei",
  "Noto Sans CJK SC",
  "sans-serif",
}

local function load_attached(ctx, flags, only_source)
  if not reaper.ImGui_CreateFont or not reaper.ImGui_Attach then return nil end
  local sources = only_source and {only_source} or candidates
  for _, source in ipairs(sources) do
    local ok, font
    if flags == nil then
      ok, font = pcall(reaper.ImGui_CreateFont, source)
    else
      ok, font = pcall(reaper.ImGui_CreateFont, source, flags)
    end
    if ok and font then
      local attached = pcall(reaper.ImGui_Attach, ctx, font)
      if attached then return font, source end
    end
  end
end

function M.attach(ctx)
  local regular, source = load_attached(ctx)
  if not regular then return nil end
  local bold_flags = reaper.ImGui_FontFlags_Bold and reaper.ImGui_FontFlags_Bold() or nil
  local bold = bold_flags and load_attached(ctx, bold_flags, source) or nil
  -- Keep a working CJK font if the platform cannot synthesize the bold face.
  return {regular=regular, bold=bold or regular}
end

return M
