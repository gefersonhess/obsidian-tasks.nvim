local M = {}

local uv = vim.uv or vim.loop
local api = vim.api

local OPEN = { [" "] = true, ["/"] = true, h = true, b = true }
local DONE = { x = true, ["-"] = true }
local NEXT_OPEN = { [" "] = "/", ["/"] = "h", h = "b", b = " " }
local SEARCH_RADIUS = 20
local BUF_NAME = "notes://agenda"

local config = {
  vault = nil,
  exclude_dirs = {},
}

local state = { vault = nil, show_done = false, buf = nil, prev_win = nil, rows = {} }

local function has_tag(line, tag)
  return (" " .. line .. " "):find("%s\\?#" .. tag .. "%s") ~= nil
end

local function is_tag_only(line)
  if not line:find("%S") then
    return false
  end
  for word in line:gmatch("%S+") do
    if not word:match("^\\?#[^#]") then
      return false
    end
  end
  return true
end

local function display_text(rest)
  local text = (" " .. rest .. " "):gsub("%s\\?#task%f[%s]", " ")
  return vim.trim((text:gsub("%s%s+", " ")))
end

local function frontmatter_is_own(lines)
  local key
  for _, line in ipairs(lines) do
    local k, value = line:match("^([%w_%-]+):%s*(.*)$")
    if k then
      key = k
    else
      value = line:match("^%s*%-%s*(.*)$")
    end
    if value and (key == "tags" or key == "org_tags") then
      for token in value:gmatch("[^%s,%[%]'\":#]+") do
        if token == "own" then
          return true
        end
      end
    end
  end
  return false
end

local function strip_cr(line)
  return (line:gsub("\r$", ""))
end

local function scan_note(path, rel, show_done, tasks)
  local file = io.open(path, "rb")
  if not file then
    return
  end
  local lines = vim.split(file:read("*a"), "\n", { plain = true })
  file:close()
  for i, line in ipairs(lines) do
    lines[i] = strip_cr(line)
  end

  local skip, headings = {}, {}
  if lines[1] == "---" then
    for i = 2, #lines do
      if lines[i] == "---" or lines[i] == "..." then
        if frontmatter_is_own(vim.list_slice(lines, 2, i - 1)) then
          return
        end
        for j = 1, i do
          skip[j] = true
        end
        break
      end
    end
  end

  -- Keyed by heading line number; 0 stands for the text before the first heading.
  local own_section = {}
  local fence, section = nil, 0
  for i, line in ipairs(lines) do
    if not skip[i] then
      local marker = line:match("^%s*(```+)") or line:match("^%s*(~~~+)")
      if fence then
        skip[i] = true
        if marker and marker:sub(1, 1) == fence:sub(1, 1) and #marker >= #fence and line:match("^%s*[`~]+%s*$") then
          fence = nil
        end
      elseif marker then
        skip[i] = true
        fence = marker
      else
        local hashes = line:match("^(#+)%s")
        if hashes and #hashes <= 6 then
          headings[i] = #hashes
          section = i
          own_section[i] = has_tag(line, "own") or nil
        elseif is_tag_only(line) and has_tag(line, "own") then
          own_section[section] = true
        end
      end
    end
  end

  local own_level = own_section[0] and 0 or nil
  local folder = rel:match("^(.*)/[^/]*$")
  folder = folder and folder .. "/" or "./"
  for i, line in ipairs(lines) do
    local level = headings[i]
    if level then
      if own_level and level <= own_level then
        own_level = nil
      end
      if not own_level and own_section[i] then
        own_level = level
      end
    elseif not skip[i] and not own_level then
      local char, rest = line:match("^%s*[-*+] %[(.)%] (.*)$")
      if
        char
        and (OPEN[char] or (show_done and DONE[char]))
        and has_tag(line, "task")
        and not has_tag(line, "own")
      then
        tasks[#tasks + 1] = {
          path = path,
          rel = rel,
          folder = folder,
          lnum = i,
          line = line,
          state = char,
          text = display_text(rest),
        }
      end
    end
  end
end

local function walk(root, rel_dir, excluded, on_note)
  local handle = uv.fs_scandir(rel_dir == "" and root or root .. "/" .. rel_dir)
  if not handle then
    return
  end
  while true do
    local name, kind = uv.fs_scandir_next(handle)
    if not name then
      break
    end
    local rel = rel_dir == "" and name or rel_dir .. "/" .. name
    local full = root .. "/" .. rel
    if kind == "link" then
      local stat = uv.fs_stat(full)
      kind = stat and stat.type == "file" and "file" or nil
    end
    if kind == "directory" then
      if name:sub(1, 1) ~= "." and not excluded[rel] then
        walk(root, rel, excluded, on_note)
      end
    elseif kind == "file" and name:match("%.md$") then
      on_note(full, rel)
    end
  end
end

function M.scan(vault_root, opts)
  local show_done = opts and opts.show_done or false
  local root = vault_root:gsub("/+$", "")
  local excluded = {}
  for _, dir in ipairs(config.exclude_dirs) do
    excluded[dir:gsub("^/+", ""):gsub("/+$", "")] = true
  end
  local tasks = {}
  walk(root, "", excluded, function(path, rel)
    scan_note(path, rel, show_done, tasks)
  end)
  table.sort(tasks, function(a, b)
    if a.folder ~= b.folder then
      return a.folder < b.folder
    end
    if a.rel ~= b.rel then
      return a.rel < b.rel
    end
    return a.lnum < b.lnum
  end)
  return tasks
end

local function build(tasks)
  local open_count = 0
  for _, task in ipairs(tasks) do
    if OPEN[task.state] then
      open_count = open_count + 1
    end
  end
  local lines = {
    ("Tasks — %d open · done %s    ? help"):format(open_count, state.show_done and "shown" or "hidden"),
  }
  local rows, note_folds, folder_folds = {}, {}, {}
  local function add(line, item)
    lines[#lines + 1] = line
    rows[#lines] = item
  end
  local function count(key, from)
    local n = 0
    while tasks[from + n] and tasks[from + n][key] == tasks[from][key] do
      n = n + 1
    end
    return n
  end

  local folder_start, note_start
  for i, task in ipairs(tasks) do
    local prev, next = tasks[i - 1], tasks[i + 1]
    if not prev or prev.folder ~= task.folder then
      add(("▾ %s (%d)"):format(task.folder, count("folder", i)), { kind = "folder", key = task.folder })
      folder_start = #lines
    end
    if not prev or prev.rel ~= task.rel then
      add(("  ▾ %s (%d)"):format(vim.fs.basename(task.rel), count("rel", i)), { kind = "note", key = task.rel })
      note_start = #lines
    end
    add(("      [%s] %s"):format(task.state, task.text), {
      kind = "task",
      key = task.path .. ":" .. task.lnum,
      note = task.rel,
      folder = task.folder,
      task = task,
    })
    if not next or next.rel ~= task.rel then
      note_folds[#note_folds + 1] = { note_start, #lines }
    end
    if not next or next.folder ~= task.folder then
      folder_folds[#folder_folds + 1] = { folder_start, #lines }
    end
  end
  return lines, rows, note_folds, folder_folds
end

local function agenda_win()
  if not (state.buf and api.nvim_buf_is_valid(state.buf)) then
    return nil
  end
  for _, win in ipairs(api.nvim_tabpage_list_wins(0)) do
    if api.nvim_win_get_buf(win) == state.buf then
      return win
    end
  end
end

local function row_under_cursor(win)
  local row = api.nvim_win_get_cursor(win)[1]
  local closed = api.nvim_win_call(win, function()
    return vim.fn.foldclosed(row)
  end)
  return closed ~= -1 and closed or row
end

local function render(keep_view)
  local win = agenda_win()
  if not win then
    return
  end
  local open_groups, cursor_item = {}, nil
  if keep_view then
    cursor_item = state.rows[row_under_cursor(win)]
    api.nvim_win_call(win, function()
      for row, item in pairs(state.rows) do
        if item.kind ~= "task" and vim.fn.foldclosed(row) == -1 then
          open_groups[item.kind .. item.key] = true
        end
      end
    end)
  end

  local lines, rows, note_folds, folder_folds = build(M.scan(state.vault, { show_done = state.show_done }))
  state.rows = rows
  api.nvim_win_call(win, function()
    vim.cmd("normal! zE")
  end)
  vim.bo[state.buf].modifiable = true
  api.nvim_buf_set_lines(state.buf, 0, -1, false, lines)
  vim.bo[state.buf].modifiable = false
  vim.bo[state.buf].modified = false

  local target, best = 1, 0
  if cursor_item then
    for row, item in pairs(rows) do
      local rank = (item.kind == cursor_item.kind and item.key == cursor_item.key) and 3
        or (item.kind == "note" and item.key == cursor_item.note) and 2
        or (item.kind == "folder" and item.key == cursor_item.folder) and 1
        or 0
      if rank > best then
        target, best = row, rank
      end
    end
  end

  api.nvim_win_call(win, function()
    for _, range in ipairs(note_folds) do
      vim.cmd(("%d,%dfold"):format(range[1], range[2]))
    end
    for _, range in ipairs(folder_folds) do
      vim.cmd(("%d,%dfold"):format(range[1], range[2]))
    end
    vim.cmd("normal! zM")
    if keep_view then
      vim.cmd("normal! zR")
      for _, list in ipairs({ note_folds, folder_folds }) do
        for _, range in ipairs(list) do
          local item = rows[range[1]]
          if not open_groups[item.kind .. item.key] then
            vim.cmd(("%dfoldclose"):format(range[1]))
          end
        end
      end
    end
    api.nvim_win_set_cursor(win, { target, 0 })
  end)
end

local function notify(msg, level)
  vim.notify(msg, level or vim.log.levels.INFO)
end

local function loaded_buf(path)
  local real = uv.fs_realpath(path) or path
  for _, buf in ipairs(api.nvim_list_bufs()) do
    local name = api.nvim_buf_get_name(buf)
    if api.nvim_buf_is_loaded(buf) and name ~= "" and (uv.fs_realpath(name) or name) == real then
      return buf
    end
  end
end

local function locate(lines, task)
  if lines[task.lnum] and strip_cr(lines[task.lnum]) == task.line then
    return task.lnum
  end
  local found
  for i = math.max(1, task.lnum - SEARCH_RADIUS), math.min(#lines, task.lnum + SEARCH_RADIUS) do
    if strip_cr(lines[i]) == task.line then
      if found then
        return nil
      end
      found = i
    end
  end
  return found
end

local function with_state(line, char)
  local prefix = line:match("^%s*[-*+] %[")
  return prefix .. char .. line:sub(#prefix + 2)
end

local function write_state(task, char)
  local buf = loaded_buf(task.path)
  local lines = buf and api.nvim_buf_get_lines(buf, 0, -1, false) or vim.fn.readfile(task.path, "b")
  local lnum = locate(lines, task)
  if not lnum then
    notify(("Agenda: task changed in %s; press r to refresh"):format(task.rel), vim.log.levels.WARN)
    return
  end
  local new_line = with_state(lines[lnum], char)
  if buf then
    local was_modified = vim.bo[buf].modified
    api.nvim_buf_set_lines(buf, lnum - 1, lnum, false, { new_line })
    if not was_modified then
      api.nvim_buf_call(buf, function()
        vim.cmd("silent noautocmd lockmarks write")
      end)
    end
  else
    lines[lnum] = new_line
    vim.fn.writefile(lines, task.path, "b")
  end
end

local function task_under_cursor()
  local item = state.rows[row_under_cursor(0)]
  return item and item.kind == "task" and item.task or nil
end

local function change(next_state)
  local task = task_under_cursor()
  if not task then
    return
  end
  local char = next_state(task.state)
  if char then
    write_state(task, char)
  end
  render(true)
end

local function toggle(current)
  return OPEN[current] and "x" or " "
end

local function cycle(current)
  return NEXT_OPEN[current]
end

local function jump()
  local task = task_under_cursor()
  if not task then
    vim.cmd("normal! za")
    return
  end
  local target = state.prev_win
  if not (target and api.nvim_win_is_valid(target)) or target == api.nvim_get_current_win() then
    vim.cmd("aboveleft split")
    target = api.nvim_get_current_win()
    state.prev_win = target
  end
  api.nvim_set_current_win(target)
  vim.cmd("edit " .. vim.fn.fnameescape(task.path))
  api.nvim_win_set_cursor(target, { math.min(task.lnum, api.nvim_buf_line_count(0)), 0 })
  vim.cmd("normal! zv")
end

local function edit_in_float()
  local task = task_under_cursor()
  if not task then
    return
  end
  local buf = loaded_buf(task.path) or vim.fn.bufadd(task.path)
  local width = math.floor(vim.o.columns * 0.8)
  local height = math.floor(vim.o.lines * 0.8)
  local win = api.nvim_open_win(buf, true, {
    relative = "editor",
    width = width,
    height = height,
    row = math.floor((vim.o.lines - height) / 2),
    col = math.floor((vim.o.columns - width) / 2),
    border = "rounded",
    title = " " .. task.rel .. " ",
    title_pos = "center",
  })
  vim.bo[buf].buflisted = true
  local lnum = locate(api.nvim_buf_get_lines(buf, 0, -1, false), task) or task.lnum
  api.nvim_win_set_cursor(win, { math.min(lnum, api.nvim_buf_line_count(buf)), 0 })
  vim.cmd("normal! zv")
  vim.keymap.set("n", "q", "<cmd>close<cr>", { buffer = buf, nowait = true, desc = "Agenda: close note" })

  local group = api.nvim_create_augroup("ObsidianTasksFloat", { clear = true })
  api.nvim_create_autocmd("BufWritePost", {
    group = group,
    buffer = buf,
    callback = function()
      render(true)
    end,
  })
  api.nvim_create_autocmd("WinClosed", {
    group = group,
    pattern = tostring(win),
    once = true,
    callback = function()
      api.nvim_del_augroup_by_id(group)
      pcall(vim.keymap.del, "n", "q", { buffer = buf })
      render(true)
    end,
  })
end

local function close()
  if #api.nvim_tabpage_list_wins(0) > 1 then
    api.nvim_win_close(0, false)
  else
    vim.cmd("enew")
  end
end

local HELP = {
  "Agenda keys:",
  "  <CR>  open the task in its note",
  "  e     edit the note in a floating window",
  "  t     toggle done",
  "  s     cycle [ ] → [/] → [h] → [b]",
  "  d     show or hide done and cancelled",
  "  r     rescan",
  "  za zo zc zR zM  folds",
  "  q     close",
}

local function ensure_buf()
  if state.buf and api.nvim_buf_is_valid(state.buf) then
    return state.buf
  end
  local buf = api.nvim_create_buf(false, true)
  api.nvim_buf_set_name(buf, BUF_NAME)
  vim.bo[buf].buftype = "nofile"
  vim.bo[buf].bufhidden = "hide"
  vim.bo[buf].swapfile = false
  vim.bo[buf].modifiable = false
  vim.bo[buf].filetype = "notesagenda"

  local function map(lhs, fn, desc)
    vim.keymap.set("n", lhs, fn, { buffer = buf, nowait = true, silent = true, desc = desc })
  end
  map("<CR>", jump, "Agenda: open task")
  map("e", edit_in_float, "Agenda: edit note in a float")
  map("t", function()
    change(toggle)
  end, "Agenda: toggle done")
  map("s", function()
    change(cycle)
  end, "Agenda: cycle state")
  map("d", function()
    state.show_done = not state.show_done
    render(true)
  end, "Agenda: show or hide done")
  map("r", function()
    render(true)
  end, "Agenda: rescan")
  map("q", close, "Agenda: close")
  map("?", function()
    notify(table.concat(HELP, "\n"))
  end, "Agenda: help")

  state.buf = buf
  return buf
end

local function normalize(dir)
  local expanded = vim.fn.fnamemodify(vim.fn.expand(dir), ":p")
  return uv.fs_realpath(expanded) or expanded:gsub("/+$", "")
end

local function obsidian_root()
  local global = rawget(_G, "Obsidian")
  if type(global) == "table" and global.dir then
    return tostring(global.dir)
  end
  local ok, obsidian = pcall(require, "obsidian")
  if ok and type(obsidian) == "table" and type(obsidian.get_client) == "function" then
    local got, client = pcall(obsidian.get_client)
    if got and client and client.dir then
      return tostring(client.dir)
    end
  end
end

local function resolve_vault(explicit)
  local dir = explicit or config.vault
  if dir then
    return normalize(dir)
  end
  local name = api.nvim_buf_get_name(0)
  if name ~= "" and vim.bo.buftype == "" then
    local found = vim.fs.find(".obsidian", { upward = true, type = "directory", path = vim.fs.dirname(name) })[1]
    if found then
      return normalize(vim.fs.dirname(found))
    end
  end
  if state.vault then
    return state.vault
  end
  local root = obsidian_root()
  return root and normalize(root)
end

function M.setup(opts)
  config = vim.tbl_extend("force", config, opts or {})
end

function M.open(vault_root)
  local vault = resolve_vault(vault_root)
  if not (vault and vim.fn.isdirectory(vault) == 1) then
    notify(
      ("Agenda: no vault found%s; set vault in setup() or open a note inside a vault"):format(
        vault and (": " .. vault) or ""
      ),
      vim.log.levels.WARN
    )
    return
  end
  state.vault = vault
  local buf = ensure_buf()
  local win = agenda_win()
  local current = api.nvim_get_current_win()
  if not win then
    state.prev_win = current
    vim.cmd("botright split")
    win = api.nvim_get_current_win()
    api.nvim_win_set_buf(win, buf)
  elseif win ~= current then
    state.prev_win = current
    api.nvim_set_current_win(win)
  end
  local wo = vim.opt_local
  wo.foldmethod = "manual"
  wo.foldenable = true
  wo.foldtext = [[substitute(getline(v:foldstart), '▾', '▸', '')]]
  wo.fillchars = "fold: "
  wo.foldcolumn = "0"
  wo.number = false
  wo.relativenumber = false
  wo.wrap = false
  wo.cursorline = true
  render(false)
end

return M
