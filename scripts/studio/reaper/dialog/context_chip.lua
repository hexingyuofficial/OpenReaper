-- Context chip model + attach providers (extension point: add to PROVIDERS).

local M = {}

M.CHIP_CONTRACT = "openreaper.studio.context_chip.v1"

function M.new_chip(kind, label, data)
  return {
    contract = M.CHIP_CONTRACT,
    kind = kind,
    label = label,
    data = data or {},
  }
end

local function format_time(seconds)
  return string.format("%.2fs", seconds)
end

local PROVIDERS = {
  time = {
    menu_label = "Time selection",
    attach = function()
      local start_pos, end_pos = reaper.GetSet_LoopTimeRange2(0, false, false, 0, 0, false)
      if end_pos <= start_pos then
        return nil, "No time selection — drag a range on the timeline first."
      end
      return M.new_chip(
        "time",
        string.format("Time %s–%s", format_time(start_pos), format_time(end_pos)),
        { start = start_pos, ["end"] = end_pos }
      ), nil
    end,
  },
  region = {
    menu_label = "播放位置所在的区域",
    attach = function()
      local play_pos = reaper.GetPlayPosition()
      local count = reaper.CountProjectMarkers(0)
      for i = 0, count - 1 do
        local _, is_region, start_pos, end_pos, name, index = reaper.EnumProjectMarkers(i)
        if is_region and play_pos >= start_pos and play_pos <= end_pos then
          return M.new_chip(
            "region",
            string.format("Region %d: %s", index, name ~= "" and name or "(unnamed)"),
            { index = index, start = start_pos, ["end"] = end_pos, name = name }
          ), nil
        end
      end
      return nil, "播放位置不在区域内。"
    end,
  },
  marker = {
    menu_label = "离播放位置最近的标记",
    attach = function()
      local play_pos = reaper.GetPlayPosition()
      local count = reaper.CountProjectMarkers(0)
      local best_idx = -1
      local best_dist = math.huge
      local best_name = ""
      local best_pos = 0.0
      for i = 0, count - 1 do
        local _, is_region, pos, _, name, index = reaper.EnumProjectMarkers(i)
        if not is_region then
          local dist = math.abs(pos - play_pos)
          if dist < best_dist then
            best_dist = dist
            best_idx = index
            best_name = name
            best_pos = pos
          end
        end
      end
      if best_idx < 0 then
        return nil, "工程中没有标记。"
      end
      return M.new_chip(
        "marker",
        string.format(
          "Marker %d: %s @ %s",
          best_idx,
          best_name ~= "" and best_name or "(unnamed)",
          format_time(best_pos)
        ),
        { index = best_idx, position = best_pos, name = best_name }
      ), nil
    end,
  },
}

function M.provider_menu()
  local items = {}
  for kind, provider in pairs(PROVIDERS) do
    if kind ~= "time" then table.insert(items, { kind = kind, label = provider.menu_label }) end
  end
  table.sort(items, function(a, b) return a.label < b.label end)
  return items
end

function M.attach(kind)
  local provider = PROVIDERS[kind]
  if not provider then
    return nil, "Unknown chip provider."
  end
  return provider.attach()
end

-- The panel only references files. Never open, copy or decode their contents.
function M.add_file(state, path, options)
  options = options or {}
  if type(path) ~= "string" or #path > 4096 or not utf8.len(path) or path:find("[%z\1-\31\127]") then
    return false, "文件路径无效。"
  end
  local normalized = path
  if package.config:sub(1,1) == "\\" then normalized = path:gsub("\\", "/") end
  local name = normalized:match("([^/]+)$")
  if not name or not (normalized:sub(1,1) == "/" or normalized:match("^%a:/"))
      or not reaper.file_exists(path) then
    return false, "请添加有效的本机文件。"
  end
  local count = 0
  for _, chip in ipairs(state.manual) do
    if chip.kind == "file" then
      if chip.data.path == path then return true end
      count = count + 1
    end
  end
  if count >= 16 then return false, "每条消息最多添加 16 个文件。" end
  local chip = M.new_chip("file", options.label or name, { path = path, temporary = options.temporary == true })
  state.manual[#state.manual + 1] = chip
  state.next_scan = nil
  return true
end

function M.ambient(project)
  project = project or reaper.EnumProjects(-1, "")
  local cursor = reaper.GetCursorPositionEx and reaper.GetCursorPositionEx(project) or reaper.GetCursorPosition()
  local play_state = reaper.GetPlayStateEx and reaper.GetPlayStateEx(project) or reaper.GetPlayState()
  local context = { edit_cursor_seconds = cursor, play_state = play_state, undo_label = reaper.Undo_CanUndo2(project) }
  local left, right = reaper.GetSet_LoopTimeRange2(project,false,false,0,0,false)
  local function overlaps(a,b) return right>left and a<=right and b>=left end
  if (play_state & 3) ~= 0 then context.playback_seconds = reaper.GetPlayPosition() end
  local marker_rows, regions = {}, {}
  local region_count = 0
  local count = reaper.CountProjectMarkers(project)
  for i = 0, count - 1 do
    local _, is_region, pos, finish, name, index
    if reaper.EnumProjectMarkers3 then
      _, is_region, pos, finish, name, index = reaper.EnumProjectMarkers3(project, i)
    else
      _, is_region, pos, finish, name, index = reaper.EnumProjectMarkers(i)
    end
    if is_region then
      local at_cursor = cursor >= pos and cursor <= finish
      local at_play = context.playback_seconds and context.playback_seconds >= pos and context.playback_seconds <= finish
      if (at_cursor or at_play or overlaps(pos,finish)) and region_count < 4 then
        regions[#regions + 1] = { index = index, name = name, start_seconds = pos, end_seconds = finish }
        region_count = region_count + 1
      end
    else
      marker_rows[#marker_rows + 1] = { index = index, name = name, seconds = pos,
        distance = math.min(overlaps(pos,pos) and 0.001 or math.huge, math.abs(pos - cursor), context.playback_seconds and math.abs(pos - context.playback_seconds) or math.huge) }
    end
  end
  table.sort(marker_rows, function(a, b) return a.distance < b.distance end)
  context.markers = {}
  for i = 1, math.min(6, #marker_rows) do
    local marker = marker_rows[i]
    context.markers[i] = { index = marker.index, name = marker.name, seconds = marker.seconds }
  end
  context.regions = regions
  return context
end

-- Follow only explicit selections. The snapshot is descriptive, never write authority.
local function collect()
  local chips, tracks, items = {}, {}, {}
  local project = reaper.EnumProjects(-1, "")
  local revision = reaper.GetProjectStateChangeCount(project)
  local function add(kind, label, data)
    data.revision = revision
    chips[#chips + 1] = M.new_chip(kind, label, data)
  end
  for i = 0, reaper.CountSelectedTracks2(project, true) - 1 do
    local track = reaper.GetSelectedTrack2(project, i, true)
    local _, name = reaper.GetTrackName(track)
    tracks[#tracks + 1] = {
      guid = reaper.GetTrackGUID(track), name = name,
      number = math.floor(reaper.GetMediaTrackInfo_Value(track, "IP_TRACKNUMBER")),
    }
  end
  if #tracks > 0 then
    local t = tracks[1]
    add("track", #tracks == 1 and (t.number .. " · " .. t.name) or (#tracks .. " 条轨道"),
      { targets = tracks })
  end
  for i = 0, reaper.CountSelectedMediaItems(project) - 1 do
    local item = reaper.GetSelectedMediaItem(project, i)
    local take = reaper.GetActiveTake(item)
    local _, guid = reaper.GetSetMediaItemInfo_String(item, "GUID", "", false)
    local source = take and reaper.GetMediaItemTake_Source(take)
    local source_type = source and reaper.GetMediaSourceType(source, "") or ""
    local _,take_guid
    if take then _,take_guid=reaper.GetSetMediaItemTakeInfo_String(take,"GUID","",false) end
    items[#items + 1] = {
      source_type=source_type, take_guid=take_guid,
      take_pitch_semitones=take and reaper.GetMediaItemTakeInfo_Value(take,"D_PITCH") or nil,
      start_offset_seconds=take and reaper.GetMediaItemTakeInfo_Value(take,"D_STARTOFFS"),
      playrate=take and reaper.GetMediaItemTakeInfo_Value(take,"D_PLAYRATE"),
      guid = guid, name = take and reaper.GetTakeName(take) or "空片段",
      midi = take and reaper.TakeIsMIDI(take) or false,
      position = reaper.GetMediaItemInfo_Value(item, "D_POSITION"),
      length = reaper.GetMediaItemInfo_Value(item, "D_LENGTH"),
      track = reaper.GetTrackGUID(reaper.GetMediaItemTrack(item)),
    }
  end
  if #items > 0 then
    local item = items[1]
    local prefix = item.midi and "MIDI · " or (item.source_type=="VIDEO" and "视频 · " or "Item · ")
    add("item", #items == 1 and (prefix .. item.name) or (#items .. " 个片段"), { targets = items })
  end
  local time = PROVIDERS.time.attach()
  if time then add("time", time.label, time.data) end
  local editor = reaper.MIDIEditor_GetActive()
  local take = editor and reaper.MIDIEditor_GetTake(editor)
  if take and reaper.ValidatePtr2(project, take, "MediaItem_Take*") and reaper.TakeIsMIDI(take) then
    local notes, index = {}, -1
    while true do
      index = reaper.MIDI_EnumSelNotes(take, index)
      if index < 0 then break end
      local ok, selected, _, start, finish, channel, pitch, velocity = reaper.MIDI_GetNote(take, index)
      if ok and selected then
        notes[#notes + 1] = { index = index, start = start, finish = finish,
          channel = channel, pitch = pitch, velocity = velocity }
      end
    end
    if #notes > 0 then
      local _, guid = reaper.GetSetMediaItemTakeInfo_String(take, "GUID", "", false)
      local _, hash = reaper.MIDI_GetHash(take, true, "")
      add("midi_notes", #notes .. " 个音符", { take = guid, hash = hash, targets = notes })
    end
  end
  return project, chips
end

local function signature(chip)
  local data = chip.data
  local parts = { chip.kind, data.take or "", data.hash or "", data.start or "", data["end"] or "" }
  for _, value in ipairs(data.targets or {}) do
    parts[#parts + 1] = value.guid or value.index
  end
  return table.concat(parts, "|")
end

function M.follow(state, force)
  local now = reaper.time_precise()
  if not force and state.book and state.project == state.book.project and now < (state.next_scan or 0) then return true end
  state.next_scan = now + 0.15
  local project, current = collect()
  local changed = state.project and state.project ~= project
  if changed then
    state.manual, state.excluded, state.last_reply, state.last_message, state.plan = {}, {}, "", nil, nil
    state.status = "已切换工程，请核对引用。"
  end
  state.project = project
  state.manual = state.manual or {}
  state.excluded = state.excluded or {}
  local visible, keys = {}, {}
  for _, chip in ipairs(current) do
    local key = signature(chip)
    keys[chip.kind] = key
    if state.excluded[chip.kind] ~= key then visible[#visible + 1] = chip end
  end
  for kind, key in pairs(state.excluded) do
    if keys[kind] ~= key then state.excluded[kind] = nil end
  end
  for _, chip in ipairs(state.manual) do visible[#visible + 1] = chip end
  state.chips = visible
  return not changed
end

function M.dismiss(state, index)
  local chip = state.chips[index]
  if not chip then return end
  state.next_scan = nil
  for i, entry in ipairs(state.manual) do
    if entry == chip then
      if chip.kind == "file" and chip.data.temporary then os.remove(chip.data.path) end
      table.remove(state.manual, i)
      return
    end
  end
  state.excluded[chip.kind] = signature(chip)
end

return M
