import { afterEach, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { paneCommands } from "../panes/command-catalog.ts";
import { commandSendFrom } from "../panes/command-sends.ts";
import type { CommandForm, HerdrPane } from "../../../packages/protocol/protocol.ts";
import { source } from "./agy.ts";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function temp(): string {
  const root = mkdtempSync(join(tmpdir(), "agy-skills-"));
  roots.push(root);
  return root;
}
function put(path: string, content: string): void {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, content);
}
function skill(path: string, fields = ""): void {
  put(join(path, "SKILL.md"), `---\ndescription: Probe skill. More detail.\n${fields}---\nProbe body\n`);
}

it("discovers each agy root with nearest-project precedence and no undocumented global root", () => {
  const home = temp(), repo = join(home, "repo"), cwd = join(repo, "sub");
  put(join(repo, ".git"), "gitdir: fixture");
  for (const prefix of [".agents", ".agent", "_agents", "_agent"]) skill(join(repo, prefix, "skills", prefix.slice(1)));
  skill(join(repo, ".agents", "skills", "collision"));
  skill(join(cwd, ".agents", "skills", "collision"));
  skill(join(home, ".gemini", "config", "skills", "personal"));
  skill(join(home, ".gemini", "config", "skills", "collision"));
  skill(join(home, ".gemini", "config", "plugins", "sample", "skills", "plugin-skill"));
  skill(join(home, ".gemini", "antigravity-cli", "builtin", "skills", "bundled-skill"));
  skill(join(home, ".gemini", "antigravity-cli", "skills", "wrong-global"));
  skill(join(home, ".agents", "skills", "outside-repo"));
  const commands = paneCommands("agy", cwd, home).filter(({ source }) => source === "skill");
  expect(commands.map(({ name, origin }) => [name, origin])).toEqual([
    ["agent", "project"], ["agents", "project"], ["collision", "project"],
    ["personal", "user"], ["plugin-skill", "plugin"],
  ]);
  expect(commands.find(({ name }) => name === "personal")).toMatchObject({
    id: join(home, ".gemini", "config", "skills", "personal", "SKILL.md"),
    provenance: { transport: "scan", verified: false },
  });
});

it("requires descriptions, skips disabled skills, and scans only one level by default", () => {
  const home = temp(), root = join(home, ".gemini", "config", "skills");
  skill(join(root, "enabled"), "name: renamed\n");
  skill(join(root, "disabled"), "disable-slash-command: true\n");
  skill(join(root, "group", "nested"));
  put(join(root, "missing", "SKILL.md"), "---\nname: missing\n---\nBody\n");
  put(join(root, "blank", "SKILL.md"), '---\ndescription: " "\n---\n');
  const commands = paneCommands("agy", null, home).filter(({ source }) => source === "skill");
  expect(commands.map(({ name }) => name)).toEqual(["renamed"]);
});

it("loads nested include_only registrations with path resolution and excludes", () => {
  const home = temp(), repo = join(home, "repo"), cwd = join(repo, "sub");
  put(join(repo, ".git"), "gitdir: fixture");
  mkdirSync(cwd, { recursive: true });
  skill(join(repo, "shared", "category", "nested"));
  skill(join(repo, "shared", "category", "excluded"));
  skill(join(home, "extra", "home-skill"));
  skill(join(home, "absolute", "absolute-skill"));
  put(join(repo, ".agents", "skills.json"), JSON.stringify({ entries: [
    { path: "shared", include_only: ["category/nested", "category/excluded"], exclude: ["category/excluded"] },
    { path: "~/extra" }, { path: join(home, "absolute") },
  ] }));
  const commands = paneCommands("agy", cwd, home).filter(({ source }) => source === "skill");
  expect(commands.map(({ name, origin }) => [name, origin])).toEqual([
    ["absolute-skill", "project"], ["home-skill", "project"], ["nested", "project"],
  ]);
});

it("offers only bundled skills loaded by the CLI", () => {
  const home = temp(), bundled = join(home, ".gemini", "antigravity-cli", "builtin", "skills");
  for (const name of ["agy-customizations", "plugin", "kept"]) skill(join(bundled, name));
  const commands = paneCommands("agy", null, home);
  expect(commands.filter(({ name }) => name === "agy-customizations").map(({ source }) => source)).toEqual(["builtin"]);
  expect(commands.filter(({ source }) => source === "skill").map(({ name }) => name)).toEqual([]);
});

it("lists the Chat-usable 1.5.30 builtins and omits terminal-only screens and retired names", () => {
  const commands = paneCommands("agy", null, temp());
  expect(source.pin).toBe("1.5.30");
  expect(commands.map(({ name }) => name).sort()).toEqual([
    "add-dir", "agy-customizations", "antigravity-guide", "boost", "branch", "browser",
    "btw", "clear", "compact", "copy", "effort", "exit", "fork", "goal", "grill-me",
    "learn", "model", "new", "open", "plan", "plugin", "plugins", "quit", "remote-control", "rename", "resume",
    "schedule", "skills", "statusline", "swarm", "teamwork", "title",
  ].sort());
  expect(commands.every(({ source }) => source === "builtin")).toBeTrue();
  expect(commands.filter(({ chatPaletteHidden }) => chatPaletteHidden)).toEqual([]);
  // Chat picks these two commands' argument in the pane's model switch
  expect(commands.flatMap(({ name, picker }) => picker ? [[name, picker]] : [])).toEqual([["effort", "effort"], ["model", "model"]]);
  for (const name of ["fast", "planning", "teamwork-preview", "config", "settings", "permissions", "agents", "hooks", "mcp", "voice", "record",
    "keybindings", "usage", "quota", "credits", "context", "changelog", "artifact", "diff", "help", "tasks", "rewind", "undo",
    "feedback", "logout", "codesearch", "cs", "search", "switch", "conversation"]) {
    expect(source.builtins).not.toContain(name);
  }
});

it("gives each builtin its typed forms, with no bare form where a bare send opens a TUI surface", () => {
  const forms = new Map(paneCommands("agy", null, temp()).map(({ name, forms }) => [name, forms]));
  const bare: CommandForm[] = [{ match: "bare", interaction: "unknown" }], other: CommandForm[] = [{ match: "other", interaction: "unknown" }];
  for (const name of ["clear", "new", "exit", "quit", "resume"]) expect(forms.get(name)).toEqual(bare);
  for (const name of ["agy-customizations", "antigravity-guide", "compact", "copy", "fork", "branch", "grill-me", "learn", "plan",
    "remote-control", "title"]) expect(forms.get(name)).toEqual([...bare, ...other]);
  for (const name of ["add-dir", "boost", "browser", "btw", "effort", "goal", "model", "open", "rename", "schedule", "swarm", "teamwork"]) {
    expect(forms.get(name)).toEqual(other);
  }
  const subs = (...names: string[]): CommandForm[] => names.map((sub) => ({ match: { sub }, interaction: "unknown" }));
  for (const name of ["plugin", "plugins"]) expect(forms.get(name)).toEqual(subs("install", "uninstall", "enable", "disable", "list"));
  expect(forms.get("skills")).toEqual(subs("reload"));
  expect(forms.get("statusline")).toEqual(subs("on", "off", "enable", "disable", "reset"));
});

it("lists only the bundled skills loaded by Antigravity CLI", () => {
  const home = temp(), bundled = join(home, ".gemini", "antigravity-cli", "builtin", "skills");
  for (const name of [
    "agy-customizations", "antigravity-guide", "automation", "browser", "browser-agent",
    "code-review", "creative-writing", "data-analysis", "design",
  ]) skill(join(bundled, name));
  for (const name of ["agy-customizations", "antigravity-guide"]) skill(join(home, ".gemini", "config", "skills", name));
  const commands = paneCommands("agy", null, home);
  expect(commands.filter(({ source }) => source === "builtin").map(({ name }) => name)).toEqual(expect.arrayContaining([
    "agy-customizations", "antigravity-guide",
  ]));
  expect(commands.filter(({ source, origin }) => source === "skill" && origin === "bundled").map(({ name }) => name)).toEqual([]);
});

it("marks a bare send of a command that opens a TUI panel terminal-required, and its argument form not", () => {
  const commands = paneCommands("agy", null, temp());
  const pane = { pane_id: "p", terminal_id: "p", workspace_id: "w", tab_id: "t", agent: "agy", agent_status: "idle", focused: false, revision: 0 } as HerdrPane;
  for (const text of ["/model", "/skills", "/effort", "/plugin", "/btw"]) expect(commandSendFrom(pane, "agy", commands, text)?.terminalRequired).toBeTrue();
  for (const text of ["/model gemini-flash summarize this", "/skills reload", "/plan", "/plan add a cache", "/compact"]) {
    expect(commandSendFrom(pane, "agy", commands, text)?.terminalRequired).toBeUndefined();
  }
});

it("lists a skill reached through a symlinked alias root once, identified by its real file", () => {
  const home = temp(), config = join(home, ".gemini", "config");
  skill(join(config, "skills", "aliased"));
  mkdirSync(join(config, "plugins", "mirror"), { recursive: true });
  symlinkSync(join(config, "skills"), join(config, "plugins", "mirror", "skills"), "dir");
  const rows = paneCommands("agy", null, home).filter(({ name }) => name === "aliased");
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ origin: "user", id: realpathSync(join(config, "skills", "aliased", "SKILL.md")) });
});
