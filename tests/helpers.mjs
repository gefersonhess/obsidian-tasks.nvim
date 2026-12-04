import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");

export function makeVault(files) {
  const root = mkdtempSync(join(tmpdir(), "agenda-vault-"));
  mkdirSync(join(root, ".obsidian"));
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), body);
  }
  return root;
}

// Runs `body` as Lua inside headless Neovim with the plugin on the runtimepath.
// The body sees VAULT, agenda, keys(), lines(), row_of(), notes, and its return value is JSON-decoded.
export function check(vault, body, { cwd = vault } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "agenda-script-"));
  const script = join(dir, "test.lua");
  writeFileSync(
    script,
    `
vim.opt.rtp:prepend(${JSON.stringify(repo)})
vim.cmd.runtime("plugin/obsidian-tasks.lua")
VAULT = ${JSON.stringify(vault)}
agenda = require("obsidian-tasks")
notes = {}
vim.notify = function(msg) notes[#notes + 1] = msg end
function keys(k)
  vim.api.nvim_feedkeys(vim.api.nvim_replace_termcodes(k, true, false, true), "x", false)
end
function lines() return vim.api.nvim_buf_get_lines(0, 0, -1, false) end
function row_of(text)
  for i, l in ipairs(lines()) do
    if l:find(text, 1, true) then return i end
  end
  error("no row containing " .. text)
end
local ok, res = xpcall(function()
${body}
end, debug.traceback)
io.stdout:write(vim.json.encode({ ok = ok, res = res == nil and vim.NIL or res, notes = notes }))
vim.cmd("qa!")
`,
  );
  const out = execFileSync("nvim", ["--headless", "--noplugin", "-u", "NONE", "-i", "NONE", "-n", "-l", script], {
    cwd,
    encoding: "utf8",
  });
  const result = JSON.parse(out);
  if (!result.ok) throw new Error(result.res);
  return result;
}
