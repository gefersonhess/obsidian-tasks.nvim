# obsidian-tasks.nvim

A read-only, Org-agenda-style task view for a Markdown notes vault in Neovim.

`:NotesAgenda` opens a generated list of every open task in the vault, grouped by folder and
then by note, folded by default. You act on a task from the list; the change goes to the task's
source note and the list refreshes. The agenda buffer itself is never edited or saved.

No dependencies. It works alongside `obsidian.nvim` but does not need it.

## Install and configure

With lazy.nvim:

```lua
{
  "gefersonhess/obsidian-tasks.nvim",
  cmd = "NotesAgenda",
  opts = {
    vault = "~/notes/org",
    exclude_dirs = { "own", "archive", "templates", "wiki", "assets" },
  },
}
```

`setup()` is optional. Options:

| Option | Default | Meaning |
|---|---|---|
| `vault` | `nil` | Vault folder. When set, it always wins. |
| `exclude_dirs` | `{}` | Folders to skip, as paths relative to the vault root (`"archive"` skips `archive/` but not `notes/archive/`). Hidden folders such as `.git/` and `.obsidian/` are always skipped. |

Without `vault`, the agenda walks up from the current file to the folder that holds `.obsidian/`,
then falls back to the active `obsidian.nvim` workspace. If none is found it warns and stops.
`:NotesAgenda {dir}` opens the agenda for one folder without changing the config.

### Map `\a` in notes

The plugin sets no mappings outside the agenda. To get `\a` only in notes, add one line to the
`enter_note` callback you already have in your `obsidian.nvim` config:

```lua
callbacks = {
  enter_note = function()
    -- your existing note mappings
    vim.keymap.set("n", "<localleader>a", "<cmd>NotesAgenda<cr>", { buffer = true, desc = "Notes agenda" })
  end,
},
```

Or map it globally: `vim.keymap.set("n", "<localleader>a", "<cmd>NotesAgenda<cr>")`.

## What counts as a task

A line is a task when it is a list item with a one-character checkbox and the exact tag `#task`
(or `\#task`). `#tasks`, `#task/x` and `#Task` do not count. Ordinary checklists are ignored.

```markdown
- [ ] Description (owner) #task #tag ⏫ 📅 2026-12-10 [[link-to-context]]
```

| Checkbox | State | Shown |
|---|---|---|
| `[ ]` | todo | yes |
| `[/]` | in progress | yes |
| `[h]` | waiting | yes |
| `[b]` | blocked | yes |
| `[x]` | done | with `d` |
| `[-]` | cancelled | with `d` |

Skipped:

- folders in `exclude_dirs` and hidden folders;
- YAML frontmatter and fenced code blocks;
- notes whose frontmatter `tags` or `org_tags` contain `own`;
- sections under a heading tagged `#own`, or that contain a line of only tags including `#own`,
  up to the next heading of the same or higher level;
- task lines tagged `#own`.

Rows show the task without its `#task` tag. The note keeps it.

## Keys in the agenda

| Key | Action |
|---|---|
| `Enter` | Open the note at the task, in the window you came from (toggles the fold on group rows) |
| `e` | Edit the note in a floating window, cursor on the task. `q` closes it; saving or closing refreshes the agenda |
| `t` | Mark an open task done; reopen a done or cancelled one |
| `s` | Cycle `[ ]` → `[/]` → `[h]` → `[b]` → `[ ]` (does nothing on done tasks) |
| `d` | Show or hide done and cancelled tasks |
| `r` | Rescan |
| `za` `zo` `zc` `zR` `zM` | Folds |
| `q` | Close |
| `?` | Key list |

## How changes are written

Only the checkbox character changes. Before writing, the task is found again in its note: at the
same line if it still matches, otherwise by an exact match within 20 lines. If the line changed or
appears twice, nothing is written and you get `Agenda: task changed in <note>; press r to refresh`.

If the note is open in a buffer, the change goes into that buffer. The buffer is saved only if it
had no unsaved edits before. Otherwise the file is rewritten on disk, keeping its final newline.

## Tests

Requires Node.js 18+ and `nvim` on `PATH`. Each test builds a throwaway vault in a temp folder.

```sh
node --test tests/*.test.mjs
```
