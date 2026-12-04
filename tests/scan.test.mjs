import assert from "node:assert/strict";
import { test } from "node:test";
import { check, makeVault } from "./helpers.mjs";

function scan(files, opts = "{}", setup = "") {
  const vault = makeVault(files);
  return check(vault, `${setup}\nreturn agenda.scan(VAULT, ${opts})`).res;
}

const texts = (tasks) => tasks.map((t) => t.text);

test("parses all six states and hides done ones by default", () => {
  const files = {
    "a.md": [
      "- [ ] todo #task",
      "- [/] doing #task",
      "- [h] waiting #task",
      "- [b] blocked #task",
      "- [x] done #task",
      "- [-] cancelled #task",
      "",
    ].join("\n"),
  };
  assert.deepEqual(
    scan(files).map((t) => t.state),
    [" ", "/", "h", "b"],
  );
  assert.deepEqual(
    scan(files, "{ show_done = true }").map((t) => t.state),
    [" ", "/", "h", "b", "x", "-"],
  );
});

test("returns path, rel, folder, lnum, exact line and text without the #task token", () => {
  const vault = makeVault({ "notes/n.md": "# N\n\n* [ ] Write spec (me) #task #kms 📅 2026-12-10 [[ctx]]\n" });
  const [task] = check(vault, "return agenda.scan(VAULT, {})").res;
  assert.deepEqual(task, {
    path: `${vault}/notes/n.md`,
    rel: "notes/n.md",
    folder: "notes/",
    lnum: 3,
    line: "* [ ] Write spec (me) #task #kms 📅 2026-12-10 [[ctx]]",
    state: " ",
    text: "Write spec (me) #kms 📅 2026-12-10 [[ctx]]",
  });
});

test("only exact #task tokens count, escaped \\#task included", () => {
  const tasks = scan({
    "a.md": [
      "- [ ] plain checklist",
      "- [ ] plural #tasks",
      "- [ ] nested #task/x",
      "- [ ] longer #tasky",
      "- [ ] case #Task",
      "- [ ] glued foo#task",
      "- [ ] escaped \\#task",
      "+ [ ] #task first",
      "- [?] unknown #task",
      "- [ ]no space #task",
      "",
    ].join("\n"),
  });
  assert.deepEqual(texts(tasks), ["escaped", "first"]);
});

test("marked sub-tasks count on their own, unmarked children do not", () => {
  const tasks = scan({
    "a.md": ["- [ ] parent #task", "  - [ ] child", "  - [/] marked child #task", "    - [x] done child", ""].join("\n"),
  });
  assert.deepEqual(texts(tasks), ["parent", "marked child"]);
});

test("scans every folder except hidden ones by default", () => {
  const files = {
    "keep.md": "- [ ] keep #task\n",
    "archive/a.md": "- [ ] archive #task\n",
    "own/o.md": "- [ ] own dir #task\n",
    ".pi/n.md": "- [ ] pi #task\n",
    ".git/n.md": "- [ ] git #task\n",
    ".obsidian/n.md": "- [ ] obsidian #task\n",
    "notes/x.txt": "- [ ] not markdown #task\n",
  };
  assert.deepEqual(texts(scan(files)), ["keep", "archive", "own dir"]);
});

test("exclude_dirs is configurable through setup", () => {
  const files = {
    "own/a.md": "- [ ] own #task\n",
    "archive/a.md": "- [ ] archive #task\n",
    "work/b.md": "- [ ] work #task\n",
    "work/sub/c.md": "- [ ] sub #task\n",
    "deep/own/d.md": "- [ ] nested own dir is kept #task\n",
  };
  const setup = 'agenda.setup({ exclude_dirs = { "own", "archive/", "work/sub/" } })';
  assert.deepEqual(texts(scan(files, "{}", setup)), ["nested own dir is kept", "work"]);
});

test("ignores frontmatter and fenced code", () => {
  const tasks = scan({
    "a.md": [
      "---",
      "title: x",
      "- [ ] in frontmatter #task",
      "---",
      "```md",
      "- [ ] in backticks #task",
      "```",
      "~~~",
      "- [ ] in tildes #task",
      "```",
      "- [ ] still in tildes #task",
      "~~~",
      "- [ ] real #task",
      "",
    ].join("\n"),
  });
  assert.deepEqual(texts(tasks), ["real"]);
});

test("skips notes tagged own in frontmatter tags or org_tags", () => {
  const tasks = scan({
    "a.md": "---\ntags: [work, own]\n---\n- [ ] a #task\n",
    "b.md": "---\ntags:\n  - work\n  - own\n---\n- [ ] b #task\n",
    "c.md": "---\norg_tags: own\n---\n- [ ] c #task\n",
    "d.md": "---\ntags: [owner]\naliases:\n  - own\n---\n- [ ] d #task\n",
  });
  assert.deepEqual(texts(tasks), ["d"]);
});

test("skips #own tasks and #own sections until the next heading of the same or higher level", () => {
  const tasks = scan({
    "a.md": [
      "# Work",
      "- [ ] w1 #task",
      "- [ ] personal #task #own",
      "- [ ] escaped personal #task \\#own",
      "## Home #own",
      "- [ ] h1 #task",
      "### Garden",
      "- [ ] h2 #task",
      "## Team",
      "- [ ] w2 #task",
      "## Errands",
      "- [ ] before tag line #task",
      "#own #life",
      "- [ ] after tag line #task",
      "# Back",
      "- [ ] w3 #task",
      "",
    ].join("\n"),
    "b.md": "\\#own\n- [ ] whole note #task\n# H\n- [ ] still own #task\n",
  });
  assert.deepEqual(texts(tasks), ["w1", "w2", "w3"]);
});

test("sorts by folder, then note path, then line; root notes go under ./", () => {
  const tasks = scan({
    "zeta/b.md": "- [ ] zb #task\n",
    "alpha/b.md": "- [ ] ab2 #task\n- [ ] ab3 #task\n",
    "alpha/a.md": "- [ ] aa #task\n",
    "todo.md": "- [ ] root #task\n",
  });
  assert.deepEqual(
    tasks.map((t) => [t.folder, t.rel, t.text]),
    [
      ["./", "todo.md", "root"],
      ["alpha/", "alpha/a.md", "aa"],
      ["alpha/", "alpha/b.md", "ab2"],
      ["alpha/", "alpha/b.md", "ab3"],
      ["zeta/", "zeta/b.md", "zb"],
    ],
  );
});
