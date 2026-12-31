-- One persistent Agent with multiple chats. Each turn carries the active
-- project as context; project switching never selects another chat.
local M = {}
local section = "OpenReaper.Studio"
local global_key = "agent:conversations"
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

local function saved_steps(steps)
  if type(steps)~="table" then return nil end
  local rows,first,text_budget={},math.max(1,#steps-159),3000
  for i=first,#steps do
    local step=steps[i]
    if type(step)=="table" and (step.kind=="thinking" or step.kind=="compaction" or step.kind=="tool" or step.kind=="text") then
      local text
      if step.kind=="text" and text_budget>0 then
        text=truncate_text(step.text,text_budget)
        text_budget=math.max(0,text_budget-#text)
      end
      rows[#rows+1]={id=truncate_text(step.id,48),kind=step.kind,
        target=type(step.target)=="string" and truncate_text(step.target,160) or nil,
        name=step.kind=="tool" and truncate_text(step.name,100) or nil,
        text=step.kind=="text" and text or nil,
        duration_ms=tonumber(step.duration_ms),complete=step.complete==true,failed=step.failed==true}
    end
  end
  return #rows>0 and rows or nil
end

local function restored_tab(book, saved)
  local messages = {}
  if type(saved.messages) == "table" then
    for _, message in ipairs(saved.messages) do
      if type(message) == "table" then
        messages[#messages + 1] = {
          question = tostring(message.question or ""),
          text = tostring(message.text or ""),
          failure = type(message.failure)=="string" and truncate_text(message.failure, 1500) or nil,
          elapsed = tonumber(message.elapsed),
          tools = type(message.tools) == "table" and message.tools or nil,
          steps = saved_steps(message.steps),
          attachments = type(message.attachments) == "table" and message.attachments or {},
        }
      end
    end
  end
  local tab = {
    input = "", chips = {}, status = "", last_reply = "", commands = {},
    messages = messages,
    thread = type(saved.thread) == "string" and saved.thread or guid(),
    title = type(saved.title) == "string" and saved.title ~= "" and saved.title or nil,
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
            failure = type(message.failure)=="string" and truncate_text(message.failure, 1500) or nil,
            elapsed = tonumber(message.elapsed),
            tools = type(message.tools) == "table" and message.tools or nil,
            steps = saved_steps(message.steps),
            attachments = type(message.attachments) == "table" and message.attachments or {},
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
  -- Chats belong to the persistent Studio Agent, not to the active project.
  reaper.SetExtState(section, global_key, payload, true)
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
  if not tab or tab.pending or (tab.queue and #tab.queue>0) then return false end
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

function M.delete(book, thread)
  if not book or type(thread)~="string" then return false end
  local index
  for i,tab in ipairs(book.tabs) do
    if tab.thread==thread and tab.archived then index=i;break end
  end
  if not index then return false end
  table.remove(book.tabs,index)
  if book.selected==index then book.selected=nil
  elseif book.selected and book.selected>index then book.selected=book.selected-1 end
  if not book.selected or not book.tabs[book.selected] or book.tabs[book.selected].closed or book.tabs[book.selected].archived then
    book.selected=nil
    for i,candidate in ipairs(book.tabs) do
      if not candidate.closed and not candidate.archived then book.selected=i;break end
    end
  end
  if not book.selected then M.new(book) else M.persist(book) end
  return true
end

function M.current(root)
  local project, path = reaper.EnumProjects(-1, "")
  local project_key_value = project_key(project, path)
  -- An unsaved ReaProject string looks like "userdata: 0x…". Keep it
  -- local for legacy lookup; RPC accepts only opaque identifier characters.
  root.project_bindings = root.project_bindings or {}
  local project_id = project_key_value:match("^project:(.+)$")
  project_id = project_id and ("project_" .. project_id)
    or root.project_bindings[project] or ("project_slot_" .. guid())
  local book = root.book
  root.migrated_project_books = root.migrated_project_books or {}
  if not book then
    book = restore_book(global_key, reaper.GetExtState(section, global_key))
    if #book.tabs == 0 then
      -- First launch after upgrading: adopt the active project's saved chats.
      local legacy = restore_book(project_key_value, reaper.GetExtState(section, project_key_value))
      if #legacy.tabs > 0 then book = legacy; book.key = global_key end
    end
    root.migrated_project_books[project_key_value] = true
    root.book = book
    if #book.tabs == 0 then M.new(book) else M.persist(book) end
  elseif not root.migrated_project_books[project_key_value] then
    -- Migrate other project-local chat books lazily as their projects are
    -- opened. Keep the old data until the global save succeeds.
    local legacy_raw = reaper.GetExtState(section, project_key_value)
    if legacy_raw ~= "" and legacy_raw:sub(1, 1) == "{" then
      local legacy = restore_book(project_key_value, legacy_raw)
      local known = {}
      for _, tab in ipairs(book.tabs) do known[tab.thread] = true end
      local migrated = false
      for _, tab in ipairs(legacy.tabs) do
        if not known[tab.thread] then
          tab.book = book
          book.tabs[#book.tabs + 1] = tab
          known[tab.thread] = true
          migrated = true
        end
      end
      if migrated then M.persist(book) end
    end
    root.migrated_project_books[project_key_value] = true
  end
  -- The bridge scope is the current project, while the chat and Pi session
  -- remain global. The project token is opaque and contains no local path.
  reaper.SetExtState(section, "project:" .. tostring(project), project_id, false)
  root.project_bindings[project] = project_id
  book.project, book.project_id = project, project_id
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
  root.permissions = root.permissions or { config = root.config }
  tab.permissions = root.permissions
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
    root.project_bindings = root.project_bindings or {}
    for p in pairs(root.project_bindings) do
      if not open[p] then
        reaper.DeleteExtState(section, "project:" .. tostring(p), false)
        root.project_bindings[p] = nil
      end
    end
  end
  root.permissions = root.permissions or { config = root.config }
  local active=false
  -- Tabs are global now. Always drain the old turn, even after its project
  -- has become inactive, or the composer can stay locked indefinitely.
  for _, tab in ipairs(root.book and root.book.tabs or {}) do
    if tab.pending or tab.commands_job or tab.clipboard_job then ui.poll_jobs(tab, bridge) end
    if tab.queue and #tab.queue>0 then ui.drain_queue(tab,bridge) end
    if tab.pending then active=true end
  end
  ui.poll_permissions(root.permissions, bridge, active)
  if root.permissions.status then
    root.book.tabs[root.book.selected].status=root.permissions.status
    root.permissions.status=nil
  end
end

function M.scope(tab)
  return { project = tab.book.project_id, name = tab.book.name, thread = tab.thread, turn = guid() }
end

return M
