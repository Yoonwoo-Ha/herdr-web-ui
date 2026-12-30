import { expect, it } from "bun:test";
import type { Pane, Tab, Workspace } from "../wire/v1.ts";
import { TreeCalled } from "./tree-called.ts";

const folder = "/trees/worktree-clear-valley-41ab";
const tree = (more: Partial<Workspace> = {}): Workspace => ({ kind: "workspace", id: "w", name: "worktree-clear-valley-41ab", panes: ["a", "b"], tabs: ["t", "u"], folder, repo: { id: "r", linked: true }, ...more });
const pane = (id: string, title: string, more: Partial<Pane> = {}): Pane => ({ kind: "pane", id, agent: { id: "claude", name: "Claude Code" }, status: "idle", title, folder, ...more });
const tab = (id: string, name: string | null, shown: string): Tab => ({ kind: "tab", id, name, shape: { pane: shown }, alone: null });
const called = (panes: Pane[], one = tree(), tabs: Tab[] = [], names = new TreeCalled(), given: string[] = []): string => names.of([one], panes, tabs, new Set(given))[0]!.name;

it("calls a worktree with a proposed name as its first conversation, and shortens a long one", () => {
  expect(called([pane("a", "로그인 오류 고쳐줘"), pane("b", "Other work")])).toBe("로그인 오류 고쳐줘");
  expect(called([pane("a", "zsh", { agent: null }), pane("b", "Fix\n the login")])).toBe("Fix the login");
  expect(called([pane("a", "Rearrange authentication everywhere, then test it")])).toBe("Rearrange authentication everywhere,…");
  expect(Array.from(called([pane("a", "가".repeat(90))]))).toHaveLength(40);
});

it("leaves a name that somebody gave, and what is no worktree", () => {
  const panes = [pane("a", "Fix the login")];
  for (const name of ["till", "worktree-fix-login-error-41ab", "feat-clear-valley-41ab"]) expect(called(panes, tree({ name }))).toBe(name);
  // also one that looks as if it was proposed, for the folder has another
  expect(called(panes, tree({ name: "worktree-login-fix-2026" }))).toBe("worktree-login-fix-2026");
  expect(called(panes, tree({ folder: `${folder}/packages`, checkout: folder }))).toBe("Fix the login");
  expect(called(panes, tree({ repo: { id: "r", linked: false } }))).toBe("worktree-clear-valley-41ab");
  expect(called(panes, tree({ repo: undefined }))).toBe("worktree-clear-valley-41ab");
});

it("waits until something was said, which a command, the folder and a name by hand are not", () => {
  for (const title of ["worktree-clear-valley-41ab", "Claude Code", "claude", "/effort", ""]) expect(called([pane("a", title)])).toBe("worktree-clear-valley-41ab");
  // a terminal of herdr-core may have a name that is no label of Ovis
  expect(called([pane("a", "Reviewer")], tree(), [], new TreeCalled(), ["a"])).toBe("worktree-clear-valley-41ab");
  expect(called([pane("a", "Logs")], tree(), [tab("t", "Logs", "a")])).toBe("worktree-clear-valley-41ab");
  // beside such a name the conversation has its own
  expect(called([pane("a", "Main", { named: true, topic: "Fix the login" })], tree(), [], new TreeCalled(), ["a"])).toBe("Fix the login");
});

it("follows the next conversation, and keeps the last name once the agent is closed, until somebody gives another one", () => {
  const names = new TreeCalled(), now = (panes: Pane[], one = tree()): string => called(panes, one, [], names);
  expect(now([pane("a", "Fix the login")])).toBe("Fix the login");
  expect(now([pane("a", "Fix the cart")])).toBe("Fix the cart");
  expect(now([])).toBe("Fix the cart");
  expect(now([], tree({ name: "till" }))).toBe("till");
  expect(now([])).toBe("worktree-clear-valley-41ab");
});
