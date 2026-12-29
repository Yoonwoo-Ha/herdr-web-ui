import { expect, it } from "bun:test";
import { type Entity, keyOf, type Pane } from "../../../packages/wire/v1.ts";
import type { PcView } from "./pc.ts";

// it belongs to a browser: what it reads of one while it loads
Object.assign(globalThis, { matchMedia: globalThis.matchMedia ?? (() => ({ matches: false })), localStorage: globalThis.localStorage ?? { getItem: () => null, setItem: () => {}, removeItem: () => {} }, location: globalThis.location ?? new URL("http://localhost/next/"), innerWidth: 1280 });
Object.defineProperty(navigator, "language", { value: "en", configurable: true });
const { besideOf, inNeed, lastLooked, Pcs, waitingAfter } = await import("./pcs.ts");
await (await import("./words.ts")).learn();

/** Each workspace with its tabs, and each tab with its panes side by side: `{ shop: ["a b", "c"] }`. An agent runs in each. */
function pc(address: string, id: string | null, all: Record<string, string[]>, panes: Record<string, Partial<Pane>> = {}, more: Partial<PcView> = {}): PcView {
  const entities: Entity[] = [{ kind: "pc", name: address, runtime: "herdr", version: "1", problem: null, workspaces: Object.keys(all) }];
  for (const [name, tabs] of Object.entries(all)) {
    entities.push({ kind: "workspace", id: name, name, panes: tabs.flatMap((tab) => tab.split(" ")), tabs: tabs.map((_, at) => `${name}:${at}`) });
    tabs.forEach((tab, at) => {
      const [first, second] = tab.split(" ");
      entities.push({ kind: "tab", id: `${name}:${at}`, name: null, alone: null, shape: second ? { split: "right", share: .5, first: { pane: first! }, second: { pane: second } } : { pane: first! } });
      for (const one of tab.split(" ")) entities.push({ kind: "pane", id: one, title: one, status: "working", agent: { id: "claude", name: "Claude" }, folder: "/", ...panes[one] });
    });
  }
  return { id, address, name: address, connection: "live", brief: false, seen: 1, watch: false, entities: new Map(entities.map((one) => [keyOf(one), one])), ...more };
}

it("leads from a pane that ended to the one beside it, else to the next tab, else to the one before, and never out of its workspace", () => {
  const was = pc("", null, { shop: ["a", "b c", "d"], other: ["x"] }), beside = (ended: string, now: Record<string, string[]>): string | undefined => besideOf(was, pc("", null, now), ended);
  expect(beside("b", { shop: ["a", "c", "d"], other: ["x"] })).toBe("c");
  expect(beside("b", { shop: ["a", "d"], other: ["x"] })).toBe("d");
  expect(beside("d", { shop: ["a", "b c"], other: ["x"] })).toBe("b");
  // one that has come since, where none of those is left
  expect(beside("a", { shop: ["new"], other: ["x"] })).toBe("new");
  expect(beside("a", { other: ["x"] })).toBeUndefined();
});

it("goes on with one that does not stand on the screen already where nothing was looked at before, and with that only where there is no other", () => {
  const next = (all: Record<string, string[]>): string | undefined => lastLooked([pc("", null, all, { t: { agent: null } })], true, true, (key) => key === "|b");
  expect(next({ shop: ["b", "c"] })).toMatch(/\/pane\/c(\/|$)/);
  expect(next({ shop: ["b", "t"] })).toMatch(/\/pane\/t(\/|$)/);
  expect(next({ shop: ["b"] })).toMatch(/\/pane\/b(\/|$)/);
});

it("goes round the agents that wait from where somebody is, and past those that nobody is to answer", () => {
  const asks = { status: "blocked" as const }, own = pc("", null, { shop: ["a b", "c"] }, { a: asks, b: { status: "idle", asks: 1 }, c: { ...asks, agent: null } }), far = pc("/pc/far", "far", { yard: ["y", "z"] }, { y: asks }), all = [own, far];
  const after = (place: string | undefined, of = all): string[] => waitingAfter(of, place).map((link) => /pane\/([^/]+)/.exec(link)![1]!);
  expect(after(undefined)).toEqual(["a", "b", "y"]);
  expect(after("|a")).toEqual(["b", "y"]);
  expect(after("|b")).toEqual(["y", "a"]);
  expect(after("/pc/far|z")).toEqual(["a", "b", "y"]);
  // a PC that does not answer asks nobody now
  expect(after(undefined, [own, { ...far, connection: "lost" }])).toEqual(["a", "b"]);
});

it("leads to the chat where Ovis itself asks something for an agent, and there from the terminal of that very pane too, before all others", () => {
  const { entities, ...own } = pc("", null, { shop: ["a", "b"], other: ["c"] }, { a: { status: "blocked" }, b: { status: "blocked" }, c: { status: "blocked" } });
  const asks = (pane: string, tool: string): [string, Entity] => [`question:${pane}`, { kind: "question", id: pane, pane, asked: 1, text: "", about: null, options: [], many: false, write: false, tool }], all = [{ ...own, entities: new Map([...entities, asks("b", "my Chrome"), asks("c", "Bash")]) }];
  const after = (pane: string, face: string): string[] => waitingAfter(all, `|${pane}`, face).map((link) => link.replace(/^.*\/pane\//, ""));
  expect(after("a", "terminal")).toEqual(["b", "c/terminal"]);
  expect(after("b", "terminal")).toEqual(["b", "c/terminal", "a/terminal"]);
  expect(after("b", "")).toEqual(["c/terminal", "a/terminal"]);
  // what a program asks stands on its screen
  expect(after("c", "terminal")).toEqual(["a/terminal", "b"]);
});

it("leads to those whose turn failed after all that ask, and as often as the title counts them", () => {
  const own = pc("", null, { shop: ["a", "b", "c", "d"] }, { a: { status: "done", failed: true }, b: { status: "blocked" }, c: { status: "blocked", failed: true }, d: { status: "idle", failed: true, agent: null } });
  const after = waitingAfter([own], undefined).map((link) => /pane\/([^/]+)/.exec(link)![1]!);
  expect(after).toEqual(["b", "c", "a"]);
  expect(after).toHaveLength(inNeed([own]));
});

it("counts for the title who asks and whose turn failed, but no terminal without an agent and none of a PC that is away", () => {
  const own = pc("", null, { shop: ["a", "b", "c", "d"] }, { a: { status: "blocked" }, b: { status: "done", failed: true }, c: { status: "blocked", agent: null } }), far = pc("/pc/far", "far", { yard: ["y"] }, { y: { status: "blocked" } });
  expect([inNeed([own]), inNeed([own, far]), inNeed([own, { ...far, connection: "lost" }]), inNeed([own, { ...far, connection: "lost", brief: true }])]).toEqual([2, 3, 2, 3]);
});

it("holds much that comes at once from those that draw it, while who hears of each change sees how it stands by now", async () => {
  const had = { window: globalThis.window, document: globalThis.document, fetch: globalThis.fetch }, turns = new Map<string, () => void>();
  // no PC is there, and each turn of the connection is told
  Object.assign(globalThis, { window: { addEventListener: (what: string, turn: () => void) => { turns.set(what, turn); } }, document: { hidden: false, addEventListener: () => {} }, fetch: () => new Promise(() => {}) });
  try {
    const pcs = new Pcs(new Map()), seen = { drawn: 0, each: 0 }, done = Promise.withResolvers<void>();
    // what was told as it was made is over
    await new Promise((resolve) => { setTimeout(resolve); });
    pcs.subscribe(() => { seen.drawn += 1; if (seen.drawn === 4) done.resolve(); });
    pcs.each(() => { seen.each += 1; });
    for (let i = 0; i < 3; i += 1) turns.get("offline")!();
    const drawn = pcs.views();
    for (let i = 0; i < 5; i += 1) turns.get("offline")!();
    expect(seen).toEqual({ drawn: 3, each: 8 });
    expect([pcs.views() === drawn, pcs.latest() === drawn]).toEqual([true, false]);
    await done.promise;
    expect(pcs.latest()).toBe(pcs.views());
  } finally { Object.assign(globalThis, had); }
});
