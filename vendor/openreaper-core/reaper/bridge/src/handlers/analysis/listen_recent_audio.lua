-- Read a bounded recent Master-output ring supplied by the pass-through JSFX.

local LISTEN_GMEM_NAME = "OpenReaperListenV1"
local LISTEN_RATE = 16000
local LISTEN_CAPACITY_FRAMES = 96000
local LISTEN_RING_BASE = 16

local function listen_u16le(value)
  return string.char(value % 256, math.floor(value / 256) % 256)
end

local function listen_u32le(value)
  return string.char(value % 256, math.floor(value / 256) % 256, math.floor(value / 65536) % 256, math.floor(value / 16777216) % 256)
end

local function listen_base64(bytes)
  local alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
  local output = {}
  for index = 1, #bytes, 3 do
    local a, b, c = bytes:byte(index, index + 2)
    local packed = a * 65536 + (b or 0) * 256 + (c or 0)
    local i1 = math.floor(packed / 262144) % 64 + 1
    local i2 = math.floor(packed / 4096) % 64 + 1
    local i3 = math.floor(packed / 64) % 64 + 1
    local i4 = packed % 64 + 1
    output[#output + 1] = alphabet:sub(i1, i1)
    output[#output + 1] = alphabet:sub(i2, i2)
    output[#output + 1] = b and alphabet:sub(i3, i3) or "="
    output[#output + 1] = c and alphabet:sub(i4, i4) or "="
  end
  return table.concat(output)
end

local function listen_float_to_pcm(value)
  value = type(value) == "number" and value or 0
  value = math.max(-1, math.min(1, value))
  local pcm = value < 0 and math.floor(value * 32768) or math.floor(value * 32767)
  if pcm < 0 then pcm = pcm + 65536 end
  return listen_u16le(pcm)
end

local function listen_failure(code, message, details)
  return nil, { code = code, message = message, recoverable = true, details = details or {} }
end

local function listen_recent_audio(request)
  local params = type(request.params) == "table" and request.params or {}
  local seconds = tonumber(params.seconds or 2)
  if not seconds or seconds ~= seconds or seconds < 0.25 or seconds > 3 then
    return listen_failure("PARAMS_INVALID", "seconds must be between 0.25 and 3.", { zero_write = true, field = "seconds" })
  end
  if not reaper or type(reaper.gmem_attach) ~= "function" or type(reaper.gmem_read) ~= "function" then
    return listen_failure("INTERNAL_ERROR", "This REAPER version does not expose the shared-memory API required for recent audio listening.", { blocker = "reaper_gmem_unavailable" })
  end
  local ok_attach = pcall(reaper.gmem_attach, LISTEN_GMEM_NAME)
  if not ok_attach then
    return listen_failure("COMMAND_FAILED", "Could not attach to the OpenReaper Master audio buffer.", { blocker = "listener_gmem_attach_failed", next_action = "Add OpenReaper: Listen Buffer to the Master FX chain, then play audio and retry." })
  end
  local ok_meta, version = pcall(reaper.gmem_read, 0)
  local ok_rate, rate = pcall(reaper.gmem_read, 1)
  local ok_capacity, capacity = pcall(reaper.gmem_read, 2)
  local ok_total, total = pcall(reaper.gmem_read, 3)
  if not ok_meta or version ~= 1 or not ok_rate or rate ~= LISTEN_RATE or not ok_capacity or capacity ~= LISTEN_CAPACITY_FRAMES or not ok_total or total < 1 then
    return listen_failure("COMMAND_FAILED", "The OpenReaper Master audio listener is not installed or has not received playback yet.", { blocker = "listener_not_ready", next_action = "Add OpenReaper: Listen Buffer to the end of the Master FX chain, enable it, play at least 0.5 seconds, and retry." })
  end
  local frames = math.min(math.floor(seconds * LISTEN_RATE), LISTEN_CAPACITY_FRAMES, math.floor(total))
  if frames < math.floor(0.25 * LISTEN_RATE) then
    return listen_failure("COMMAND_FAILED", "The recent audio buffer is shorter than the minimum listen window.", { blocker = "listener_buffer_too_short", available_frames = frames, required_frames = math.floor(0.25 * LISTEN_RATE), next_action = "Keep REAPER playing for at least 0.5 seconds, then retry." })
  end
  local first = (math.floor(total) - frames) % LISTEN_CAPACITY_FRAMES
  local pcm = {}
  for offset = 0, frames - 1 do
    local frame = (first + offset) % LISTEN_CAPACITY_FRAMES
    local ok_left, left = pcall(reaper.gmem_read, LISTEN_RING_BASE + frame * 2)
    local ok_right, right = pcall(reaper.gmem_read, LISTEN_RING_BASE + frame * 2 + 1)
    if not ok_left or not ok_right then
      return listen_failure("COMMAND_FAILED", "The Master audio buffer could not be read safely.", { blocker = "listener_buffer_read_failed" })
    end
    pcm[#pcm + 1] = listen_float_to_pcm(left)
    pcm[#pcm + 1] = listen_float_to_pcm(right)
  end
  local pcm_bytes = table.concat(pcm)
  local data_bytes = #pcm_bytes
  local wav = "RIFF" .. listen_u32le(36 + data_bytes) .. "WAVEfmt " .. listen_u32le(16) .. listen_u16le(1) .. listen_u16le(2) .. listen_u32le(LISTEN_RATE) .. listen_u32le(LISTEN_RATE * 4) .. listen_u16le(4) .. listen_u16le(16) .. "data" .. listen_u32le(data_bytes) .. pcm_bytes
  local ok_after, total_after = pcall(reaper.gmem_read, 3)
  if not ok_after or total_after < total or total_after - total > LISTEN_CAPACITY_FRAMES - frames then
    return listen_failure("COMMAND_FAILED", "The Master listener restarted while the capture was being read.", { blocker = "listener_generation_changed", next_action = "Retry once; no REAPER state was changed." })
  end
  local ok_position, position = pcall(reaper.GetPlayPosition)
  return {
    __openreaper_audio_content = { format = "wav", data = listen_base64(wav) },
    sample_rate = LISTEN_RATE,
    channels = 2,
    duration_seconds = frames / LISTEN_RATE,
    playback_position_seconds = ok_position and position or nil,
    mutation_occurred = false,
    verification = { listener_ready = true, capture_complete = true, master_chain_unchanged = true },
  }
end
