import { expect, test } from "bun:test";
import type { Open } from "./open.ts";

// what the settings read of a browser while they load
Object.assign(globalThis, { matchMedia: globalThis.matchMedia ?? (() => ({ matches: false })) });
Object.defineProperty(navigator, "language", { value: "en", configurable: true });
const { withBack, withNext } = await import("./back.ts");
const { agentAt, change, frontOf, placeOf, tabsIn, withOpen } = await import("./open.ts"), { withAgent } = await import("./with-agent.ts"), { canReopen, close, reopen } = await import("./closed.ts");

const at = (name: string) => ({ pane: "p", at: `file/${name}` });
const shown = (all: readonly Open[]) => all.map((box) => box.at);

test("each file has a tab of its own, and the one looked at last is in sight", () => {
  const front = (all: readonly Open[]) => frontOf(all)?.at;
  let all = withOpen(withOpen([], at("a")), at("b"));
  expect([shown(all), front(all)]).toEqual([["file/a", "file/b"], "file/b"]);
  expect(withOpen(all, at("b"))).toBe(all);
  all = withOpen(all, at("a"));
  expect([shown(all), front(all)]).toEqual([["file/a", "file/b"], "file/a"]);
  // once it is closed the one before it comes
  expect(front(all.filter((box) => box.at !== "file/a"))).toBe("file/b");

  // another line of a file is no other file, and one can go back to the first; whoever writes in it is left alone
  const line = withOpen(all, at("a%23L12"));
  expect(shown(line)).toEqual(["file/a%23L12", "file/b"]);
  expect(shown(withBack(line, 1))).toEqual(["file/a", "file/b"]);
  expect(withOpen(all, at("a%23L12"), { busy: [1] })).toBe(all);

  // nor are lines written in another way, but `a:12` with a line of its own is a file of that name
  expect(shown(withOpen(all, at("a%3A3-9")))).toEqual(["file/a%3A3-9", "file/b"]);
  expect(shown(withOpen(all, at("a%3A3%23L1")))).toEqual(["file/a", "file/b", "file/a%3A3%23L1"]);

  // one that is pinned stands alone, and keeps what it shows
  const pinned = all.map((box) => ({ ...box, pinned: box.at === "file/a" }));
  expect([shown(tabsIn(pinned)), front(pinned)]).toEqual([["file/b"], "file/b"]);
  expect(shown(withOpen(pinned, at("a%23L12")))).toEqual(["file/a", "file/b", "file/a%23L12"]);

  // the same list a folder on, and the other face of it, stay in their box
  expect(shown(withOpen(all, at("c"), { from: 2, within: true }))).toEqual(["file/a", "file/c"]);
  expect(withOpen(all, { pane: "p", at: "changes" }, { from: 2, instead: true })[1]).toMatchObject({ at: "changes", was: [] });
  expect(shown(withOpen(all, at("c"), { from: 2 }))).toEqual(["file/a", "file/b", "file/c"]);
});

test("the ninth tab takes the place of the one looked at longest ago, and never of one that is being written in", () => {
  const eight = "abcdefgh".split("").reduce<readonly Open[]>((all, name) => withOpen(all, at(name)), []), looked = withOpen(eight, at("a"));
  expect(shown(withOpen(looked, at("i")))).toEqual("acdefghi".split("").map((name) => `file/${name}`));
  expect(shown(withOpen(looked, at("i"), { busy: [2] }))).toEqual("abdefghi".split("").map((name) => `file/${name}`));
});

test("three agents stand beside a pane at most, each once, and beside the pane where one was put last", () => {
  const names = (all: readonly Open[]) => all.map((box) => agentAt(box.at)?.pane), put = (all: readonly Open[], name: string, pane = "p") => withAgent(all, `|${name}`, pane);
  const three = ["a", "b", "c"].reduce<readonly Open[]>((all, name) => put(all, name), []);
  expect(names(put(three, "d"))).toEqual(["a", "b", "d"]);
  expect(put(three, "b", "q").map(({ pane }) => pane)).toEqual(["p", "p", "q"]);
  const pinned = three.map((box) => ({ ...box, pinned: true }));
  expect(put(pinned, "d")).toBe(pinned);
  // back leads to none that has another box by now
  const again = put(put(three, "d").filter((box) => agentAt(box.at)?.pane !== "b"), "c");
  expect(names(withBack(again, 3))).toEqual(["a", "d", "c"]);
  expect(names(withBack(put(three, "d"), 3, () => false))).toEqual(["a", "b", "d"]);
  expect(agentAt(withAgent([], "/pc/mini|w1:p2", "p")[0]!.at)).toEqual({ address: "/pc/mini", pane: "w1:p2" });
});

test("an agent keeps its place among the boxes over a reload, also once one before it was closed", async () => {
  const kept = new Map<string, string>(), stores = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value); }, removeItem: (key: string) => { kept.delete(key); } } });
  try {
    change("w", () => [{ ...at("a"), id: 1, was: [] }, ...withAgent([], "|b", "p").map((box) => ({ ...box, id: 2 })), { ...at("c"), id: 3, was: [] }]);
    change("w", (all) => all.filter(({ id }) => id !== 1));
    expect(JSON.parse(kept.get("ovis:next-boxes-agents")!)).toMatchObject([["w", [{ nth: 0 }]]]);
  } finally { if (stores) Object.defineProperty(globalThis, "localStorage", stores); else Reflect.deleteProperty(globalThis, "localStorage"); }
});

test("a page takes the place of the page before it, and one that is pinned keeps its own", () => {
  const page = (name: string) => ({ pane: "p", at: `web/${name}` }), one = withOpen(withOpen([], at("a")), page("x"));
  expect(shown(withOpen(one, page("y")))).toEqual(["file/a", "web/y"]);
  expect(shown(withBack(withOpen(one, page("y")), 2))).toEqual(["file/a", "web/x"]);
  expect(shown(withOpen(one.map((box) => ({ ...box, pinned: true })), page("y")))).toEqual(["file/a", "web/x", "web/y"]);
});

test("a box that was opened by a short name goes on to the file, and one that was there already stays the only one", () => {
  const short = at("x%2Fb;b"), real = "file/x%2Fsrc%2Fb", found = (all: readonly Open[], box = all.at(-1)!) => withNext(all, box, real, true), first = found(withOpen([], short));
  expect(shown(first)).toEqual([real]);
  // it hears that a short name was pressed again
  const again = withOpen(first, at("x%2Fsrc%2Fb;src%2Fb"));
  expect([shown(again), withOpen(again, at("x%2Fsrc%2Fb;src%2Fb")) === again]).toEqual([[`${real};src%2Fb`], true]);
  expect(withOpen(first, at("x%2Fsrc%2Fb"))).toBe(first);
  // pressed once more: the tab of the short name goes, and the file's is in sight
  const two = withOpen(first, at("c")), both = found(withOpen(two, short));
  expect([shown(both), frontOf(both)?.at]).toEqual([[real, "file/c"], real]);
  // where somebody went on to another tab meanwhile, that one stays in sight
  const gone = withOpen(withOpen(two, short), at("c"));
  const late = withNext(gone, gone.find((box) => box.at === "file/x%2Fb;b")!, real, true);
  expect([shown(late), frontOf(late)?.at]).toEqual([[real, "file/c"], "file/c"]);
  // in a box that is pinned
  const pinned = first.map((box) => ({ ...box, pinned: true }));
  expect(found(withOpen(pinned, short))).toEqual(pinned);
  // what it finds once something else was opened in its place changes nothing there
  const opened = withOpen(first, short), other = withOpen(opened, { pane: "p", at: "changes" }, { from: 2, instead: true });
  expect([found(other, opened[1]), withNext(other, opened[1]!, real)]).toEqual([other, other]);
});

test("only the address of a box is one", () => {
  expect(placeOf("/pc/mini/pane/w1%3Ap2/file/src%2Fa.ts")).toEqual({ pc: "/pc/mini", pane: "w1:p2", at: "file/src%2Fa.ts" });
  expect(placeOf("/pane/p/changes")).toEqual({ pc: "", pane: "p", at: "changes" });
  expect(placeOf("/pane/p/terminal")).toBeNull();
});

test("what was closed last comes back first, but for that of a pane that is gone, and nothing twice", () => {
  const w = "reopen|w", boxes = (): readonly Open[] => { let all: readonly Open[] = []; change(w, (now) => { all = now; return now; }); return all; }, shut = (name: string): void => close(w, boxes().find((box) => box.at === `file/${name}`)!.id);
  for (const name of ["a.md", "b.md", "c.md"]) change(w, (all) => withOpen(all, at(name)));
  change(w, (all) => withOpen(all, { pane: "gone", at: "file/d.md" }));
  for (const name of ["a.md", "c.md", "d.md"]) shut(name);
  expect(shown(boxes())).toEqual(["file/b.md"]);
  reopen(w, (pane) => pane === "p");
  expect([shown(boxes()), canReopen(w)]).toEqual([["file/b.md", "file/c.md"], true]);
  reopen(w, () => true);
  expect([shown(boxes()), canReopen(w)]).toEqual([["file/b.md", "file/c.md", "file/a.md"], false]);
  reopen(w, () => true);
  expect(boxes()).toHaveLength(3);
});

test("one that somebody has opened since is passed over, and one that is being edited keeps its place", () => {
  const w = "reopen|busy", boxes = (): readonly Open[] => { let all: readonly Open[] = []; change(w, (now) => { all = now; return now; }); return all; }, shut = (name: string): void => close(w, boxes().find((box) => box.at === `file/${name}`)!.id);
  for (const name of ["a.md", "b.md"]) change(w, (all) => withOpen(all, at(name)));
  shut("a.md"); shut("b.md");
  change(w, (all) => withOpen(all, at("b.md")));
  expect(reopen(w, () => true)).toBe("p");
  expect(shown(boxes())).toEqual(["file/b.md", "file/a.md"]);
  // eight stand there at most, and the oldest of them is being written in
  shut("a.md");
  for (let i = 0; i < 7; i++) change(w, (all) => withOpen(all, at(`${i}.md`)));
  const written = boxes().find((box) => box.at === "file/b.md")!.id;
  reopen(w, () => true, [written]);
  expect([shown(boxes()).includes("file/b.md"), shown(boxes()).includes("file/a.md"), boxes().length]).toEqual([true, true, 8]);
});
