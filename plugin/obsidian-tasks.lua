if vim.g.loaded_obsidian_tasks then
  return
end
vim.g.loaded_obsidian_tasks = true

vim.api.nvim_create_user_command("NotesAgenda", function(cmd)
  require("obsidian-tasks").open(cmd.args ~= "" and cmd.args or nil)
end, { nargs = "?", complete = "dir", desc = "Open the notes agenda" })
