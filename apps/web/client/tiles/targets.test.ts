import { expect, test } from "bun:test";
import type { Entity, Pane, Shape, Tab, Workspace } from "../../../../packages/wire/v1.ts";
import type { PcView } from "../pc.ts";

Object.assign(globalThis, { matchMedia: globalThis.matchMedia ?? (() => ({ matches: false })) });
const { drop, neighbour, puts } = await import("./targets.ts"), { sideAt } = await import("./carry.ts");

const leaf = (pane: string): Shape => ({ pane }), row = (first: Shape, second: Shape, share = .5): Shape => ({ split: "right", share, first, second }), column = (first: Shape, second: Shape, share = .5): Shape => ({ split: "down", share, first, second });
const pane = (id: string, folder = "/shop"): Pane => ({ kind: "pane", id, agent: null, status: "idle", title: id.toUpperCase(), folder });
const tab = (id: string, shape: Shape, more: Partial<Tab> = {}): Tab => ({ kind: "tab", id, name: null, shape, alone: null, ...more });
const space = (id: string, tabs: string[], panes: string[], more: Partial<Workspace> = {}): Workspace => ({ kind: "workspace", id, name: id, tabs, panes, folder: `/${id}`, ...more });
/** shop: a alone, b beside c, and d in front of (e over f); till: g alone. */
function world(more: Partial<Record<string, Entity>> = {}): PcView {
  const all: Entity[] = [{ kind: "pc", name: "PC", runtime: "herdr", version: "1", run: "r1", problem: null, workspaces: ["shop", "till", "rest"], puts: true },
    space("shop", ["ta", "tb", "td"], ["a", "b", "c", "d", "e", "f"]), space("till", ["tg"], ["g"]), space("rest", ["th"], ["h"], { loose: true }),
    tab("ta", leaf("a")), tab("tb", row(leaf("b"), leaf("c"), .3)), tab("td", row(leaf("d"), column(leaf("e"), leaf("f")))), tab("tg", leaf("g")), tab("th", leaf("h")), ...["a", "b", "c", "d", "e", "f", "h"].map((id) => pane(id)), pane("g", "/till")] as Entity[];
  const entities = new Map(all.map((one) => [`${one.kind}:${"id" in one ? one.id : ""}`.replace("pc:", "pc"), one]));
  for (const [key, one] of Object.entries(more)) if (one) entities.set(key, one);
  return { address: "", id: null, name: "PC", connection: "live", entities, watch: false } as unknown as PcView;
}
const held = (pc: PcView, id: string, all = false) => {
  const its = [...pc.entities.values()], one = its.find((one): one is Tab => one.kind === "tab" && JSON.stringify(one.shape).includes(`"${id}"`))!;
  return { pc, all, tab: one, pane: pc.entities.get(`pane:${id}`) as Pane, workspace: its.find((space): space is Workspace => space.kind === "workspace" && space.tabs.includes(one.id))! };
};

test("a pane goes to a side of another one, says what was seen, and knows the way back only where that is exact", () => {
  const pc = world();
  expect(drop(held(pc, "b"), { on: "pane", pane: "g", at: "up" })).toEqual({ asks: { do: "put", pane: "b", beside: "g", side: "up", from: "tb", in: "tg", run: "r1" }, says: "Above G", also: ["Moves on all your devices"], back: { do: "put", pane: "b", beside: "c", side: "left", share: .3, in: "tb" } });
  // that shared its split with two, so nothing says how it stood
  expect(drop(held(pc, "d"), { on: "pane", pane: "g", at: "left" })).toMatchObject({ back: null });
  expect(drop(held(pc, "f"), { on: "pane", pane: "d", at: "left" })).toMatchObject({ asks: { from: "td", in: "td" }, back: { beside: "e", side: "down", share: .5 } });
  expect(neighbour(column(leaf("x"), leaf("y"), .3), "y")).toEqual({ beside: "x", side: "down", share: .7 });
  // one that is alone in its tab had that to itself, before the next one
  expect(drop(held(pc, "a"), { on: "pane", pane: "b", at: "right" })).toMatchObject({ back: { do: "own_tab", workspace: "shop", before: "tb" } });
  // its workspace goes with it, and that is said before: nothing leads back into that
  expect(drop(held(pc, "g"), { on: "pane", pane: "a", at: "right" })).toMatchObject({ also: ["Moves on all your devices", "till has nothing else in it and leaves the list. Its folder stays."], back: null });
  expect(drop(held(pc, "g"), { on: "row", address: "", workspace: "shop" })).toMatchObject({ back: null });
});

test("in the middle of its own tab two change places, and what stands there already goes nowhere", () => {
  const pc = world();
  expect(drop(held(pc, "b"), { on: "pane", pane: "c", at: "middle" })).toMatchObject({ asks: { do: "swap", pane: "b", with: "c" }, back: { do: "swap", pane: "b", with: "c" } });
  for (const at of ["left", "middle"] as const) expect(drop(held(pc, "b"), { on: "pane", pane: "b", at })).toBeNull();
  expect(drop(held(pc, "b"), { on: "pane", pane: "c", at: "left" })).toBeNull();
  expect(drop(held(pc, "d", true), { on: "pane", pane: "e", at: "left" })).toBeNull();
  expect(drop(held(pc, "b"), { on: "tab", tab: "tb" })).toBeNull();
  expect(drop(held(pc, "a"), { on: "between", workspace: "shop", before: null })).toBeNull();
});

test("all of a tab goes as it stands, and one that has joined another has no way back", () => {
  const pc = world();
  expect(drop(held(pc, "d", true), { on: "pane", pane: "g", at: "down" })).toMatchObject({ asks: { do: "put", pane: "d", all: true, side: "down" }, back: null });
  expect(drop(held(pc, "d", true), { on: "row", address: "", workspace: "till" })).toMatchObject({ asks: { do: "own_tab", all: true, workspace: "till", before: null }, says: "A tab of its own in till", also: ["It keeps working in shop"], back: { do: "own_tab", all: true, workspace: "shop", before: null } });
});

test("onto a tab, between two, and onto a row of the list", () => {
  const pc = world();
  expect(drop(held(pc, "b"), { on: "tab", tab: "ta" })).toMatchObject({ asks: { do: "put", beside: "a", side: "right", in: "ta" }, says: "Right of A, in this tab" });
  expect(drop(held(pc, "b"), { on: "between", workspace: "shop", before: "ta" })).toMatchObject({ asks: { do: "own_tab", workspace: "shop", before: "ta" }, says: "A tab of its own", also: [], back: { do: "put", in: "tb" } });
  expect(drop(held(pc, "b"), { on: "row", address: "", workspace: "shop" })).toMatchObject({ asks: { do: "own_tab", before: null } });
  expect(drop(held(pc, "a"), { on: "row", address: "", workspace: "shop" })).toBeNull();
  // that is no workspace: one terminal goes there, and never a tab of several
  expect(drop(held(pc, "a"), { on: "row", address: "", workspace: "rest" })).toMatchObject({ asks: { do: "to_workspace", pane: "a", workspace: "rest" }, back: { do: "own_tab", workspace: "shop", before: "tb" } });
  expect(drop(held(pc, "b"), { on: "row", address: "", workspace: "rest" })).toMatchObject({ asks: { do: "to_workspace", pane: "b" }, back: { do: "put", beside: "c", in: "tb" } });
  expect(drop(held(pc, "d", true), { on: "row", address: "", workspace: "rest" })).toBeNull();
  expect(drop(held(pc, "h"), { on: "row", address: "", workspace: "rest" })).toBeNull();
});

test("nothing goes to another PC, nor where the Herdr app arranges a tab, and an older PC or a device that watches moves none", () => {
  const pc = world({ "tab:tg": tab("tg", leaf("g"), { fixed: true }) });
  expect(drop(held(pc, "a"), { on: "row", address: "/pc/mini", workspace: "till" })).toEqual({ not: "A running program stays on its PC" });
  for (const id of ["a", "g"]) expect(drop(held(pc, id), { on: "pane", pane: id === "a" ? "g" : "a", at: "left" })).toEqual({ not: "The Herdr app arranges this tab" });
  expect([puts(pc), puts({ ...pc, watch: true }), puts({ ...pc, connection: "lost" } as PcView), puts(world({ pc: { ...pc.entities.get("pc"), puts: undefined } as Entity }))]).toEqual([true, false, false, false]);
});

test("no place there is ends a program", () => {
  const pc = world(), panes = ["a", "b", "c", "d", "e", "f", "g", "h"], verbs = new Set<string>();
  for (const id of panes) for (const all of [false, true]) {
    const wheres = [...panes.flatMap((pane) => (["left", "right", "up", "down", "middle"] as const).map((at) => ({ on: "pane" as const, pane, at }))), ...["ta", "tb", "td", "tg"].map((tab) => ({ on: "tab" as const, tab })), ...["shop", "till", "rest"].flatMap((workspace) => [{ on: "row" as const, address: "", workspace }, { on: "between" as const, workspace, before: null }])];
    for (const where of wheres) { const it = drop(held(pc, id, all), where); if (it && "asks" in it) verbs.add(it.asks.do); }
  }
  expect([...verbs].sort()).toEqual(["own_tab", "put", "swap", "to_workspace"]);
});

test("the outer quarter of a pane is its side, its middle a place only where two change, and too small a half is none", () => {
  const box = { left: 100, top: 50, width: 800, height: 400 } as DOMRect, at = (u: number, v: number, middle = false, was?: string) => sideAt(box, 100 + 800 * u, 50 + 400 * v, middle, was);
  expect([at(.1, .5), at(.9, .5), at(.5, .1), at(.5, .9), at(.5, .5, true), at(.4, .5)]).toEqual(["left", "right", "up", "down", "middle", "left"]);
  // a hand is never quite still
  expect([at(.27, .5, true), at(.27, .5, true, "left")]).toEqual(["middle", "left"]);
  const small = { left: 0, top: 0, width: 400, height: 200 } as DOMRect;
  expect([sideAt(small, 10, 100, false), sideAt(small, 10, 100, true)]).toEqual([undefined, "middle"]);
  expect(sideAt({ left: 0, top: 0, width: 400, height: 600 } as DOMRect, 10, 100, false)).toBe("up");
});
