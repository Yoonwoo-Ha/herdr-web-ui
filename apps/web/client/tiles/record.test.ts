import { expect, test } from "bun:test";
import { panesIn } from "../../../../packages/wire/shape.ts";
import type { Open } from "../box/open.ts";
import { putRight, type There } from "./aim.ts";
import { around, TAB } from "./around.ts";
import { back, keyOf, shared, shown, without1 } from "./record.ts";

// what the settings read of a browser while they load
Object.assign(globalThis, { matchMedia: globalThis.matchMedia ?? (() => ({ matches: false })) });
const { agentAt, put, SHOWN } = await import("../box/open.ts"), { change } = await import("../box/change.ts");

const names = (all: readonly Open[]): string[] => all.map(keyOf), shape = (all: readonly Open[], seen = names(all)) => around(all[0]?.around, seen), ids = (all: readonly Open[], seen?: string[]): string[] => panesIn(shape(all, seen));
/** Lets go of one there, or has it shown by the menu, where all but those `hidden` are on the screen. */
const add = (all: readonly Open[], key: string, to: There | null = null, hidden: readonly string[] = []): readonly Open[] => shown(all, { key, run: "1" }, to, names(all).filter((one) => !hidden.includes(one)));
const id = (all: readonly Open[], key: string): number => all.find((box) => keyOf(box) === key)!.id;

test("each of them has the whole shape, and so it is there whichever of them goes", () => {
  const all = add(add(add([], "|a", { at: TAB, side: "left" }), "|b", { at: TAB, side: "right" }), "/pc/mini|w1:p2", { at: "|b", side: "down" });
  expect(ids(all)).toEqual(["|a", TAB, "|b", "/pc/mini|w1:p2"]);
  expect(new Set(all.map(({ around }) => JSON.stringify(around))).size).toBe(1);
  expect(agentAt(all[2]!.at)).toEqual({ address: "/pc/mini", pane: "w1:p2" });
  expect(ids(without1(all, id(all, "|a")))).toEqual([TAB, "|b", "/pc/mini|w1:p2"]);
  expect(without1(add([], "|a"), 1)).toEqual([]);
  // the line stays where it was drawn, also as one of them goes
  const drawn = shared(all, ["|b", "/pc/mini|w1:p2"], 0.7);
  expect(JSON.stringify(shape(without1(drawn, id(drawn, "|a"))))).toContain('"share":0.7');
});

test("what takes the place of one can be gone back from, and one that is elsewhere by now, or no more, is passed over", () => {
  const two = add(add([], "|a", { at: TAB, side: "left" }), "|b", { at: TAB, side: "right" }), next = add(add(two, "|c", { at: "|b", side: null }), "|d", { at: "|c", side: null });
  expect([ids(next), next.map(({ was }) => was.length)]).toEqual([["|a", TAB, "|d"], [0, 2]]);
  const once = back(next, id(next, "|d"), () => true);
  expect([ids(once), ids(back(once, id(once, "|c"), () => true))]).toEqual([["|a", TAB, "|c"], ["|a", TAB, "|b"]]);
  expect(ids(back(next, id(next, "|d"), (was) => keyOf(was) !== "|c"))).toEqual(["|a", TAB, "|b"]);
  const elsewhere = add(next, "|c", { at: TAB, side: "down" });
  expect(ids(back(elsewhere, id(elsewhere, "|d"), () => true))).toEqual(["|a", TAB, "|c", "|b"]);
  // nothing is left to go back to
  expect(back(next, id(next, "|d"), () => false).find((box) => keyOf(box) === "|d")!.was).toEqual([]);
});

test("one that is shown already goes to its new place with the way back that it had, and changes places with another one", () => {
  const two = add(add(add([], "|a", { at: TAB, side: "left" }), "|b", { at: TAB, side: "right" }), "|c", { at: "|b", side: null }), moved = add(two, "|c", { at: "|a", side: "up" });
  expect([ids(moved), moved.find((box) => keyOf(box) === "|c")!.was.length]).toEqual([["|c", "|a", TAB], 1]);
  const traded = add(two, "|c", { at: "|a", side: null });
  expect([ids(traded), traded.length, traded.map(({ was }) => was.length).sort((a, b) => a - b)]).toEqual([["|c", TAB, "|a"], 2, [0, 1]]);
});

test("three are shown at most: the menu puts a fourth in the place of the last, and one that is not seen now leaves for it", () => {
  const three = add(add(add([], "|a"), "|b"), "|c");
  expect(shape(three)).toEqual(["|a", "|b", "|c"].reduce(putRight, around(null, [])));
  const four = add(three, "|d");
  expect([ids(four), four.at(-1)!.was.map(keyOf)]).toEqual([[TAB, "|a", "|b", "|d"], ["|c"]]);
  // the tab in front has `a` itself, or its PC is away
  expect(ids(add(three, "|d", null, ["|a"]))).toEqual([TAB, "|b", "|c", "|d"]);
  expect(ids(add(three.slice(0, 2), "|d", null, ["|a"]))).toEqual([TAB, "|a", "|b", "|d"]);
  expect(ids(add(three, "|b", { at: TAB, side: "left" }, ["|a"]))).toEqual(["|b", TAB, "|a", "|c"]);
});

test("what an earlier page put there stands at the right as it did, and gets its place with the next change", () => {
  const box = (key: string, id: number): Open => ({ pane: "w1:p1", at: `agent/${encodeURIComponent(key)}`, run: "1", id, was: [], nth: id } as Open), old = [box("|a", 1), box("|b", 2)];
  expect(ids(old)).toEqual([TAB, "|a", "|b"]);
  expect(ids(add(old, "|c", { at: TAB, side: "left" }))).toEqual(["|c", TAB, "|a", "|b"]);
  expect(ids(without1(old, 1))).toEqual([TAB, "|b"]);
});

/** Each page reads what is written down as it is loaded. */
let pages = 0;
/** What one browser keeps: for all of its windows, and for each window by itself. */
function browser() {
  const has = ["localStorage", "sessionStorage"].map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const), local = new Map<string, string>();
  const gives = (name: string, kept: Map<string, string>): void => { Object.defineProperty(globalThis, name, { configurable: true, value: { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value); }, removeItem: (key: string) => { kept.delete(key); } } }); };
  return {
    local,
    /** A page that is loaded in this window. */
    page: async (session: Map<string, string>): Promise<{ show: (how: (all: readonly Open[]) => readonly Open[]) => void; now: () => string[] }> => {
      gives("localStorage", local);
      gives("sessionStorage", session);
      const its = await import(`../box/open.ts?window ${pages += 1}`) as typeof import("../box/open.ts");
      let all = its.boxesOf(SHOWN);
      return { show: (how) => { gives("sessionStorage", session); put(SHOWN, all); change(SHOWN, (now) => all = how(now)); }, now: () => names(all) };
    },
    leave: () => { for (const [name, had] of has) if (had) Object.defineProperty(globalThis, name, had); else Reflect.deleteProperty(globalThis, name); },
  };
}
const AGENTS = "ovis:next-boxes-agents";

test("they are written down by themselves, and the files beside a pane do not change with them", async () => {
  const { local, page, leave } = browser();
  try {
    const { show } = await page(new Map());
    change("w", () => [{ pane: "p", at: "file/a", id: 1, was: [] }]);
    const files = local.get("ovis:next-boxes");
    show((all) => add(all, "|a", { at: TAB, side: "down" }));
    expect(local.get("ovis:next-boxes")).toBe(files);
    expect(JSON.parse(local.get(AGENTS)!)).toMatchObject([[SHOWN, [{ id: 1, at: "agent/%7Ca", run: "1", around: { split: "down", first: { pane: TAB }, second: { pane: "|a" } } }]]]);
  } finally { leave(); }
});

test("each window has its own, also when it is loaded again, and a new one begins with what was shown last", async () => {
  const { page, leave } = browser(), first = new Map<string, string>(), second = new Map<string, string>();
  try {
    const one = await page(first);
    expect(one.now()).toEqual([]);
    one.show((all) => add(all, "|a"));
    const two = await page(second);
    expect(two.now()).toEqual(["|a"]);
    two.show((all) => add(all, "|b"));
    expect(one.now()).toEqual(["|a"]);
    expect((await page(first)).now()).toEqual(["|a"]);
    expect((await page(second)).now()).toEqual(["|a", "|b"]);
    expect((await page(new Map())).now()).toEqual(["|a", "|b"]);
    // also one that has changed nothing yet
    const third = new Map<string, string>();
    expect((await page(third)).now()).toEqual(["|a", "|b"]);
    two.show((all) => add(all, "|c"));
    expect((await page(third)).now()).toEqual(["|a", "|b"]);
    // nothing is what was shown last too
    two.show((all) => all.reduce((left, { id }) => without1(left, id), all));
    expect([(await page(second)).now(), (await page(new Map())).now(), (await page(first)).now()]).toEqual([[], [], ["|a"]]);
  } finally { leave(); }
});

test("what an earlier page wrote down by workspace is shown once, and stands there for that page; a kind that nobody here knows stays too", async () => {
  const { local, page, leave } = browser(), box = (at: string, id: number) => ({ pane: "", at, id, was: [], run: "1" }), old = [["|x", [box("agent/%7Cz", 1)]], ["|y", [box("agent/%7Ca", 1), box("desktop/1", 2)]]];
  local.set(AGENTS, JSON.stringify(old));
  try {
    const { show } = await page(new Map());
    show((all) => add(all, "|b"));
    const [x, y, [name, now]] = JSON.parse(local.get(AGENTS)!) as [string, Open[]][] as [unknown, unknown, [string, Open[]]];
    expect([x, y]).toEqual(old);
    expect([name, now.map(({ at }) => at)]).toEqual([SHOWN, ["agent/%7Ca", "desktop/1", "agent/%7Cb"]]);
    show((all) => without1(without1(all, 1), 3));
    // what the earlier page writes later is its own
    local.set(AGENTS, JSON.stringify([...(JSON.parse(local.get(AGENTS)!) as [string, unknown][]).filter(([key]) => key !== "|x"), ["|x", [box("agent/%7Cq", 1)]]]));
    expect((await page(new Map())).now()).toHaveLength(1);
    // however many there are
    const many = Array.from({ length: 50 }, (_, i) => [`|w${i}`, [box("agent/%7Ca", 1)]]);
    local.set(AGENTS, JSON.stringify(many));
    show((all) => add(all, "|c"));
    expect((JSON.parse(local.get(AGENTS)!) as unknown[]).slice(0, 50)).toEqual(many);
    // and nothing of it comes again once nothing is shown any more
    show(() => []);
    expect((await page(new Map())).now()).toEqual([]);
  } finally { leave(); }
});
