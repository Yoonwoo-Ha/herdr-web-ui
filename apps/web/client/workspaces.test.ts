import { expect, it } from "bun:test";
import type { Workspace } from "../../../packages/wire/v1.ts";

// it belongs to a browser: what it reads of one while it loads
Object.assign(globalThis, { matchMedia: globalThis.matchMedia ?? (() => ({ matches: false })) });
Object.defineProperty(navigator, "language", { value: "en", configurable: true });
const { branchNote, nameOf, pinnedFirst, tagOf, treeOf } = await import("./workspaces.ts"), { closesAlone } = await import("./screens/closes-alone.ts");

const on = (name: string, repo?: string, linked = false, branch?: string): Workspace => ({ kind: "workspace", id: name, name, panes: [], tabs: [], branch, ...repo ? { repo: { id: repo, linked } } : {} });

it("hangs each worktree under the nearest workspace on its main checkout before it, else the first, else nowhere", () => {
  // one that merely stands in the same folder is not where they were made from
  const from = { ...on("one", "a"), repo: { id: "a", linked: false, told: true as const } };
  expect(treeOf([from, on("shell", "a"), on("w", "a", true)]).map(({ workspace, under }) => [workspace.name, ...under.map(({ name }) => name)])).toEqual([["one", "w"], ["shell"]]);
  // one in a folder below, of which nobody tells, is no such one
  const at = (one: Workspace, folder: string): Workspace => ({ ...one, folder }), all = [at(from, "/a"), at(on("below", "a"), "/a/src"), at(on("shell", "a"), "/a"), on("w", "a", true)];
  expect(treeOf(all).map(({ workspace, under }) => [workspace.name, ...under.map(({ name }) => name)])).toEqual([["one"], ["below", "w"], ["shell"]]);
  const tree = treeOf([on("early", "a", true), on("a1", "a"), on("alone", "b", true), on("w1", "a", true), on("daily"), on("a2", "a"), on("w2", "a", true)]);
  expect(tree.map(({ workspace, under }) => [workspace.name, ...under.map(({ name }) => name)])).toEqual([["a1", "early", "w1"], ["alone"], ["daily"], ["a2", "w2"]]);
});

it("lets a workspace close alone unless herdr knows of worktrees that would go with it", () => {
  const known = (one: Workspace): Workspace => ({ ...one, repo: { ...one.repo!, told: true } }), main = known(on("main", "a")), tree = known(on("w", "a", true));
  expect(closesAlone(main, [main, tree], "herdr")).toBe(false);
  expect(closesAlone(main, [main, tree], "herdr-core")).toBe(true);
  // a shell that merely stands in the same folder does not count for herdr
  expect(closesAlone(main, [main, tree, on("shell", "a")], "herdr")).toBe(false);
  expect(closesAlone(main, [main, tree, known(on("again", "a"))], "herdr")).toBe(true);
  expect(closesAlone(main, [main, on("w", "a", true), known(on("other", "b", true))], "herdr")).toBe(true);
});

it("puts what is pinned first, a workspace with its worktrees and a pinned worktree by itself", () => {
  const tree = pinnedFirst(treeOf([on("shop", "a"), on("w1", "a", true), on("w2", "a", true), on("daily"), on("notes")]), ["notes", "w2", "gone", "daily"]);
  expect(tree.map(({ workspace, under }) => [workspace.name, ...under.map(({ name }) => name)])).toEqual([["notes"], ["w2"], ["daily"], ["shop", "w1"]]);
});

it("names a worktree without what was added to its name, and its branch only where that says more", () => {
  const said = (...given: Parameters<typeof on>) => { const workspace = on(...given); return [nameOf(workspace), branchNote(workspace)]; };
  expect(said("worktree-brave-valley-7fc6", "a", true, "worktree/brave-valley-7fc6")).toEqual(["brave-valley", null]);
  expect(said("worktree-brave-valley-7fc6", "a", false, "main")).toEqual(["worktree-brave-valley-7fc6", null]);
  expect(said("Applications", "a", true, "feat/company-applications")).toEqual(["Applications", "company-applications"]);
  expect(said("retry", "a", true, "fix/retry")).toEqual(["retry", null]);
});

it("gives each workspace id a stable theme tag colour", () => {
  expect(tagOf("ovis")).toBe(tagOf("ovis"));
  expect(tagOf("ovis")).toMatch(/^var\(--(?:s-(?:type|meta|string|number)|tag-[0-3])\)$/);
});
