-- One context and many project-local chats. No paths are sent to the model.
local M = {}
local section = "OpenReaper.Studio"
local function guid() return (reaper.genGuid():gsub("[{}]", "")) end

local function project_key(project, path)
  if not path or path == "" then return "slot:" .. tostring(project) end
  -- A stable, short key lets a saved project recover its book after REAPER
  -- restarts. Do not put the user's path in ExtState keys or send it to Pi.
  local left, right = 2166136261, 5381
  for i = 1, #path do
    local byte = path:byte(i)
    left = ((left ~ byte) * 16777619) & 0xffffffff
    right = ((right ~ byte) * 33 + i) & 0xffffffff
  end
  return "project:" .. string.format("%08x%08x", left, right)
end

local function load_json()
  local entry = debug.getinfo(1, "S").source:match("^@(.+)$")
  local dir = entry and entry:match("^(.*)/")
  return dir and dofile(dir .. "/json.lua") or nil
end

local json = load_json()

local function truncate_text(value, limit)
  value = tostring(value or "")
  if #value <= limit then return value end
  value = value:sub(1, limit)
  while utf8 and utf8.len and not utf8.len(value) and #value > 0 do
    value = value:sub(1, -2)
  end
  return value
end

local function restored_tab(book, saved)
  local messages = {}
  if type(saved.messages) == "table" then
    for _, message in ipairs(saved.messages) do
      if type(message) == "table" then
        messages[#messages + 1] = {
          question = tostring(message.question or ""),
          text = tostring(message.text or ""),
          elapsed = tonumber(message.elapsed),
        }
      end
    end
  end
  local tab = {
    input = "", chips = {}, status = "", last_reply = "", commands = {},
    messages = messages,
    thread = type(saved.thread) == "string" and saved.thread or guid(),
    title = type(saved.title) == "string" and saved.title or nil,
    book = book, open = saved.closed ~= true and saved.archived ~= true,
    closed = saved.closed == true or saved.archived == true,
    archived = saved.archived == true, running = true,
  }
  return tab
end

function M.persist(book)
  if not book or not json then return end
  local tabs = {}
  local live_rank, live_count = {}, 0
  for i, tab in ipairs(book.tabs or {}) do
    if not tab.archived then
      live_count = live_count + 1
      live_rank[i] = live_count
    end
  end
  local first_live = math.max(1, live_count - 23)
  local selected = 1
  for i, tab in ipairs(book.tabs or {}) do
    -- Keep the recent non-archived history, the selected tab, and every
    -- archived entry. Archiving must not make a conversation disappear from
    -- the restore list when newer chats are created.
    if tab.archived or (live_rank[i] and live_rank[i] >= first_live) or i == book.selected then
      local title = truncate_text(tab.title or (tab.messages[1] and tab.messages[1].question), 300)
      local messages = {}
      local first_message = math.max(1, #(tab.messages or {}) - 7)
      for j = first_message, #(tab.messages or {}) do
        local message = tab.messages[j]
        if type(message) == "table" then
          messages[#messages + 1] = {
            question = truncate_text(message.question, 1000),
            text = truncate_text(message.text, 3000),
          elapsed = tonumber(message.elapsed),
          }
        end
      end
      tabs[#tabs + 1] = {
        thread = tab.thread, title = title, closed = tab.closed == true,
        archived = tab.archived == true, messages = messages,
      }
      if i == book.selected then selected = #tabs end
    end
  end
  local payload = json.encode({ version = 1, id = book.id, selected = selected, tabs = tabs })
  -- Persist across REAPER restarts so reopening a project restores its tabs.
  reaper.SetExtState(section, book.key, payload, true)
end

local function restore_book(key, saved)
  local parsed
  if json and saved:sub(1, 1) == "{" then pcall(function() parsed = json.decode(saved) end) end
  if type(parsed) ~= "table" or parsed.version ~= 1 then
    return { id = saved ~= "" and saved or guid(), tabs = {}, key = key }
  end
  local book = { id = type(parsed.id) == "string" and parsed.id or guid(), tabs = {}, key = key }
  for _, tab in ipairs(type(parsed.tabs) == "table" and parsed.tabs or {}) do
    if type(tab) == "table" then
      local restored = restored_tab(book, tab)
      if #restored.messages == 0 and type(tab.title) == "string" and tab.title ~= "" then
        restored.messages[1] = { question = tab.title, text = "（这段对话的完整内容在 Pi 会话中保留。）" }
      end
      book.tabs[#book.tabs + 1] = restored
    end
  end
  book.selected = tonumber(parsed.selected) or 1
  return book
end

function M.new(book)
  local tab = {
    input = "", chips = {}, status = "", last_reply = "", commands = {},
    messages = {}, thread = guid(), book = book, open = true, closed = false, archived = false, running = true,
  }
  book.tabs[#book.tabs+1] = tab
  book.selected = #book.tabs
  M.persist(book)
  return tab
end

function M.archive(book, thread)
  if not book or type(thread)~="string" then return false end
  local index,tab
  for i,candidate in ipairs(book.tabs) do
    if candidate.thread==thread then index,tab=i,candidate;break end
  end
  if not tab or tab.pending then return false end
  tab.archived,tab.closed=true,true
  if book.selected==index then book.selected=nil end
  if not book.selected or not book.tabs[book.selected] or book.tabs[book.selected].closed or book.tabs[book.selected].archived then
    book.selected=nil
    for i,candidate in ipairs(book.tabs) do
      if not candidate.closed and not candidate.archived then book.selected=i;break end
    end
  end
  if not book.selected then M.new(book) end
  M.persist(book)
  return true
end

function M.restore(book, thread)
  if not book or type(thread)~="string" then return false end
  for i,tab in ipairs(book.tabs) do
    if tab.thread==thread and tab.archived then
      tab.archived,tab.closed,tab.open=false,false,true
      book.selected=i
      M.persist(book)
      return true
    end
  end
  return false
end

function M.current(root)
  local project, path = reaper.EnumProjects(-1, "")
  local key = project_key(project, path)
  local book = root.books[project]
  if not book then
    local saved = reaper.GetExtState(section, key)
    book = restore_book(key, saved)
    root.books[project] = book
    if #book.tabs == 0 then M.new(book) end
  elseif book.key ~= key then
    -- Save As or moving a project changes the path-derived key. Move the
    -- current book with the open project and prevent the old path from later
    -- claiming the same Pi threads as a separate project.
    reaper.DeleteExtState(section, book.key, true)
    book.key = key
    M.persist(book)
  end
  -- Bridge commands carry book.id as their project binding. Mirror it under
  -- the active REAPER project pointer so the Bridge can reject stale scopes
  -- without confusing this stable id with the path-hashed persistence key.
  reaper.SetExtState(section, "project:" .. tostring(project), book.id, false)
  book.name = (path or ""):match("([^/\\]+)$") or "未命名工程"
  if not book.selected or book.selected < 1 or book.selected > #book.tabs or
        book.tabs[book.selected].closed or book.tabs[book.selected].archived then
    book.selected = nil
    for i, candidate in ipairs(book.tabs) do
      if not candidate.closed and not candidate.archived then book.selected = i; break end
    end
    if not book.selected then M.new(book) end
    M.persist(book)
  end
  local tab = book.tabs[book.selected] or M.new(book)
  tab.config, tab.ctx = root.config, root.ctx
  return tab
end

function M.poll(root, ui, bridge)
  local now = reaper.time_precise()
  if now >= (root.check or 0) then
    root.check = now + 0.5
    local open, i = {}, 0
    while true do
      local p = reaper.EnumProjects(i, "")
      if not p then break end
      open[p], i = true, i + 1
    end
    for p, book in pairs(root.books) do
      if not open[p] then
        root.books[p] = nil
        reaper.DeleteExtState(section, "project:" .. tostring(p), false)
        for _, tab in ipairs(book.tabs) do
          if tab.pending or tab.commands_job then
            if tab.pending then tab.pending.obsolete = true end
            root.orphans[#root.orphans+1] = tab
          end
        end
      end
    end
  end
  for _, book in pairs(root.books) do
    for _, tab in ipairs(book.tabs) do
      if tab.pending or tab.commands_job then ui.poll_jobs(tab, bridge) end
    end
  end
  for i=#root.orphans,1,-1 do
    local tab = root.orphans[i]
    ui.poll_jobs(tab, bridge)
    if not tab.pending and not tab.commands_job then table.remove(root.orphans,i) end
  end
end

function M.scope(tab)
  return { project = tab.book.id, name = tab.book.name, thread = tab.thread, turn = guid() }
end

return M
