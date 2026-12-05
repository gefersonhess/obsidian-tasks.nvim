import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { check, makeVault } from "./helpers.mjs";

const SAMPLE = {
  "todo.md": "- [ ] root task #task\n",
  "drafts/a.md": "# A\n- [ ] draft one #task\n- [x] draft done #task\n",
  "notes/kms.md": "intro\n- [ ] Drain deadline #task ⏫\n- [b] Add polling #task\n- [ ] plain checklist\n",
};

test("renders a folded, read-only agenda grouped by folder and note", () => {
  const vault = makeVault(SAMPLE);
  const { res } = check(
    vault,
    `
agenda.open(VAULT)
local groups = {}
for i, l in ipairs(lines()) do
  if l:find("▾", 1, true) then groups[#groups + 1] = { l, vim.fn.foldclosed(i) } end
end
local folder = row_of("notes/ (2)")
keys(folder .. "Gzo")
local write_ok = pcall(vim.cmd.write)
return {
  name = vim.api.nvim_buf_get_name(0),
  lines = lines(),
  groups = groups,
  note_closed_inside_open_folder = vim.fn.foldclosed(folder + 1) == folder + 1,
  foldtext = vim.fn.foldtextresult(folder + 1),
  modifiable = vim.bo.modifiable,
  buftype = vim.bo.buftype,
  filetype = vim.bo.filetype,
  write_ok = write_ok,
}`,
  );
  assert.equal(res.name, "notes://agenda");
  assert.deepEqual(res.lines, [
    "Tasks — 4 open · done hidden    ? help",
    "▾ ./ (1)",
    "  ▾ todo.md (1)",
    "      [ ] root task",
    "▾ drafts/ (1)",
    "  ▾ a.md (1)",
    "      [ ] draft one",
    "▾ notes/ (2)",
    "  ▾ kms.md (2)",
    "      [ ] Drain deadline ⏫",
    "      [b] Add polling",
  ]);
  for (const [line, closed] of res.groups) assert.notEqual(closed, -1, `${line} should start folded`);
  assert.equal(res.note_closed_inside_open_folder, true);
  assert.equal(res.foldtext, "  ▸ kms.md (2)");
  assert.equal(res.modifiable, false);
  assert.equal(res.buftype, "nofile");
  assert.equal(res.filetype, "notesagenda");
  assert.equal(res.write_ok, false);
});

test("d shows and hides done and cancelled tasks", () => {
  const vault = makeVault({ ...SAMPLE, "drafts/b.md": "- [-] dropped #task\n" });
  const { res } = check(
    vault,
    `
agenda.open(VAULT)
keys("d")
local shown = lines()
keys("d")
return { shown = shown, hidden = lines() }`,
  );
  assert.equal(res.shown[0], "Tasks — 4 open · done shown    ? help");
  assert.ok(res.shown.includes("      [x] draft done"));
  assert.ok(res.shown.includes("      [-] dropped"));
  assert.ok(res.shown.includes("▾ drafts/ (3)"));
  assert.equal(res.hidden[0], "Tasks — 4 open · done hidden    ? help");
  assert.ok(!res.hidden.some((l) => l.includes("[x]") || l.includes("[-]")));
});

function act(files, rel, rowText, script) {
  const vault = makeVault(files);
  const { res, notes } = check(
    vault,
    `
local path = VAULT .. "/${rel}"
agenda.open(VAULT)
keys("zR")
local function on(text) vim.api.nvim_win_set_cursor(0, { row_of(text), 0 }) end
on(${JSON.stringify(rowText)})
${script}`,
  );
  return { res, notes, disk: readFileSync(join(vault, rel), "utf8"), vault };
}

test("t completes an open task and reopens a done one, changing only the checkbox", () => {
  const files = { "n.md": "# N\n- [/] ship it #task ⏫ 📅 2026-12-10\n- [x] old #task\n" };
  let r = act(files, "n.md", "ship it", 'keys("t")');
  assert.equal(r.disk, "# N\n- [x] ship it #task ⏫ 📅 2026-12-10\n- [x] old #task\n");

  r = act(files, "n.md", "ship it", 'keys("d")\non("old")\nkeys("t")\nreturn lines()');
  assert.equal(r.disk, "# N\n- [/] ship it #task ⏫ 📅 2026-12-10\n- [ ] old #task\n");
  assert.ok(r.res.includes("      [ ] old"));
});

test("s cycles open states and does nothing on done tasks", () => {
  const files = { "n.md": "- [ ] cycle #task\n- [x] done #task" };
  const { res, disk } = act(
    files,
    "n.md",
    "cycle",
    `
local seen = {}
for _ = 1, 4 do
  keys("s")
  seen[#seen + 1] = vim.fn.readfile(path)[1]
end
keys("d")
on("done")
keys("s")
return seen`,
  );
  assert.deepEqual(res, ["- [/] cycle #task", "- [h] cycle #task", "- [b] cycle #task", "- [ ] cycle #task"]);
  assert.equal(disk, "- [ ] cycle #task\n- [x] done #task", "final newline state is preserved");
});

test("keeps the cursor on the task and restores which folds were open", () => {
  const vault = makeVault(SAMPLE);
  const { res } = check(
    vault,
    `
agenda.open(VAULT)
keys(row_of("notes/") .. "Gzo")
keys(row_of("kms.md") .. "Gzo")
vim.api.nvim_win_set_cursor(0, { row_of("Add polling"), 0 })
keys("s")
local row = vim.api.nvim_win_get_cursor(0)[1]
return {
  cursor_line = lines()[row],
  task_visible = vim.fn.foldclosed(row) == -1,
  drafts_closed = vim.fn.foldclosed(row_of("drafts/")) ~= -1,
}`,
  );
  assert.deepEqual(res, { cursor_line: "      [ ] Add polling", task_visible: true, drafts_closed: true });
});

test("finds a task that moved and refuses changed or duplicated tasks", () => {
  const files = { "n.md": "- [ ] target #task\n" };
  let r = act(
    files,
    "n.md",
    "target",
    'vim.fn.writefile({ "new 1", "new 2", "- [ ] target #task", "" }, path, "b")\nkeys("t")',
  );
  assert.equal(r.disk, "new 1\nnew 2\n- [x] target #task\n");

  r = act(files, "n.md", "target", 'vim.fn.writefile({ "- [ ] target edited #task", "" }, path, "b")\nkeys("t")\nreturn lines()');
  assert.equal(r.disk, "- [ ] target edited #task\n");
  assert.deepEqual(r.notes, ["Agenda: task changed in n.md; press r to refresh"]);
  assert.ok(r.res.includes("      [ ] target edited"), "rescanned after refusing");

  r = act(files, "n.md", "target", 'vim.fn.writefile({ "x", "- [ ] target #task", "- [ ] target #task", "" }, path, "b")\nkeys("t")');
  assert.equal(r.disk, "x\n- [ ] target #task\n- [ ] target #task\n");
  assert.deepEqual(r.notes, ["Agenda: task changed in n.md; press r to refresh"]);
});

test("writes through a loaded buffer and never saves over unsaved edits", () => {
  const files = { "n.md": "- [ ] one #task\nbody\n" };
  const modified = act(
    files,
    "n.md",
    "] one",
    `
local agenda_win = vim.api.nvim_get_current_win()
vim.cmd("split " .. path)
local buf = vim.api.nvim_get_current_buf()
vim.api.nvim_buf_set_lines(buf, 1, 2, false, { "unsaved edit" })
vim.api.nvim_set_current_win(agenda_win)
on("] one")
keys("t")
return { buf = vim.api.nvim_buf_get_lines(buf, 0, -1, false), modified = vim.bo[buf].modified }`,
  );
  assert.deepEqual(modified.res, { buf: ["- [x] one #task", "unsaved edit"], modified: true });
  assert.equal(modified.disk, "- [ ] one #task\nbody\n");

  const clean = act(
    files,
    "n.md",
    "] one",
    `
local agenda_win = vim.api.nvim_get_current_win()
vim.cmd("split " .. path)
local buf = vim.api.nvim_get_current_buf()
vim.api.nvim_set_current_win(agenda_win)
on("] one")
keys("t")
return vim.bo[buf].modified`,
  );
  assert.equal(clean.res, false);
  assert.equal(clean.disk, "- [x] one #task\nbody\n");
});

test("Enter opens the source note at the task line in the previous window", () => {
  const vault = makeVault(SAMPLE);
  const { res } = check(
    vault,
    `
local origin = vim.api.nvim_get_current_win()
agenda.open(VAULT)
keys("zR")
vim.api.nvim_win_set_cursor(0, { row_of("Add polling"), 0 })
keys("<CR>")
return {
  same_window = vim.api.nvim_get_current_win() == origin,
  name = vim.api.nvim_buf_get_name(0),
  line = vim.api.nvim_win_get_cursor(0)[1],
  windows = #vim.api.nvim_list_wins(),
}`,
  );
  assert.deepEqual(res, { same_window: true, name: `${vault}/notes/kms.md`, line: 3, windows: 2 });
});

test(":NotesAgenda uses the configured vault before the current buffer's vault", () => {
  const configured = makeVault({ "a.md": "- [ ] configured #task\n" });
  const other = makeVault({ "b.md": "- [ ] other #task\n" });
  const elsewhere = mkdtempSync(join(tmpdir(), "agenda-cwd-"));
  const { res } = check(
    configured,
    `
vim.cmd.edit(${JSON.stringify(`${other}/b.md`)})
vim.cmd("NotesAgenda")
local walked = lines()
vim.cmd("only")
agenda.setup({ vault = ${JSON.stringify(configured)} })
vim.cmd.edit(${JSON.stringify(`${other}/b.md`)})
vim.cmd("NotesAgenda")
return { walked = walked[#walked], configured = lines()[#lines()] }`,
    { cwd: elsewhere },
  );
  assert.deepEqual(res, { walked: "      [ ] other", configured: "      [ ] configured" });
});

test("warns when no vault can be found", () => {
  const elsewhere = mkdtempSync(join(tmpdir(), "agenda-cwd-"));
  writeFileSync(join(elsewhere, "x.md"), "");
  const { res, notes } = check(elsewhere, 'vim.cmd.edit("x.md")\nvim.cmd("NotesAgenda")\nreturn #vim.api.nvim_list_wins()', {
    cwd: elsewhere,
  });
  assert.equal(res, 1);
  assert.equal(notes.length, 1);
  assert.match(notes[0], /^Agenda: no vault found/);
});

test("q closes the agenda window", () => {
  const vault = makeVault(SAMPLE);
  const { res } = check(vault, 'agenda.open(VAULT)\nkeys("q")\nreturn { #vim.api.nvim_list_wins(), vim.bo.filetype }');
  assert.deepEqual(res, [1, ""]);
});

test("e edits the source note in a floating window at the task line", () => {
  const vault = makeVault(SAMPLE);
  const { res } = check(
    vault,
    `
local agenda_buf = vim.api.nvim_get_current_buf()
agenda.open(VAULT)
local agenda_win = vim.api.nvim_get_current_win()
keys("zR")
vim.api.nvim_win_set_cursor(0, { row_of("Add polling"), 0 })
keys("e")
local float = vim.api.nvim_get_current_win()
return {
  relative = vim.api.nvim_win_get_config(float).relative,
  name = vim.api.nvim_buf_get_name(0),
  line = vim.api.nvim_win_get_cursor(0)[1],
  buftype = vim.bo.buftype,
  modifiable = vim.bo.modifiable,
  wrap = vim.wo.wrap,
  global_wrap = vim.go.wrap,
  agenda_visible = vim.api.nvim_win_is_valid(agenda_win) and vim.bo[vim.api.nvim_win_get_buf(agenda_win)].modifiable == false,
}`,
  );
  assert.deepEqual(res, {
    relative: "editor",
    name: `${vault}/notes/kms.md`,
    line: 3,
    buftype: "",
    modifiable: true,
    wrap: true,
    global_wrap: true,
    agenda_visible: true,
  });
});

test("saving or closing the floating note refreshes the agenda", () => {
  const vault = makeVault(SAMPLE);
  const { res } = check(
    vault,
    `
agenda.open(VAULT)
local agenda_win = vim.api.nvim_get_current_win()
keys("zR")
vim.api.nvim_win_set_cursor(0, { row_of("Add polling"), 0 })
keys("e")
local note = vim.api.nvim_get_current_buf()
vim.api.nvim_set_current_line("- [b] Add webhooks #task")
vim.cmd("write")
local after_save = vim.api.nvim_buf_get_lines(vim.api.nvim_win_get_buf(agenda_win), 0, -1, false)
vim.fn.writefile({ "- [/] new from disk #task" }, VAULT .. "/todo.md")
keys("q")
return {
  after_save = after_save,
  after_close = lines(),
  back_in_agenda = vim.api.nvim_get_current_win() == agenda_win,
  windows = #vim.api.nvim_list_wins(),
  note_q = vim.api.nvim_buf_call(note, function() return vim.fn.maparg("q", "n") end),
}`,
  );
  assert.ok(res.after_save.includes("      [b] Add webhooks"));
  assert.ok(res.after_close.includes("      [/] new from disk"));
  assert.equal(res.back_in_agenda, true);
  assert.equal(res.windows, 2);
  assert.equal(res.note_q, "", "q is not left mapped in the note");
});
