-- One context and many project-local chats. No paths are sent to the model.
local M = {}
local section = "OpenReaper.Studio"
local function guid() return (reaper.genGuid():gsub("[{}]", "")) end

function M.new(book)
  local tab = {
    input = "", chips = {}, status = "", last_reply = "", commands = {},
    messages = {}, thread = guid(), book = book, open = true, running = true,
  }
  book.tabs[#book.tabs+1] = tab
  book.selected = #book.tabs
  return tab
end

function M.current(root)
  local project, path = reaper.EnumProjects(-1, "")
  local book = root.books[project]
  if not book then
    book = { id = guid(), tabs = {}, key = "project:" .. tostring(project) }
    root.books[project] = book
    reaper.SetExtState(section, book.key, book.id, false)
    M.new(book)
  end
  book.name = (path or ""):match("([^/\\]+)$") or "未命名工程"
  local tab = book.tabs[book.selected]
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
        if reaper.GetExtState(section, book.key) == book.id then reaper.DeleteExtState(section, book.key, false) end
        root.books[p] = nil
        for _, tab in ipairs(book.tabs) do
          if tab.pending then tab.pending.obsolete = true; root.orphans[#root.orphans+1] = tab end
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
    if not tab.pending then table.remove(root.orphans,i) end
  end
end

function M.scope(tab)
  return { project = tab.book.id, name = tab.book.name, thread = tab.thread, turn = guid() }
end

return M
