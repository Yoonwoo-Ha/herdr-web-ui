import { expect, it } from "bun:test";
import { panesIn } from "../protocol/shape.ts";
import type { Change } from "../protocol/v1.ts";
import { arrange } from "./core.ts";
import { changeCore, type Seen } from "./core-change.ts";
import { ownLayout } from "./core-layout.ts";
import { Refusal } from "./ask.ts";
import { GONE, MOVED, PART } from "./herdr-put.ts";

/** herdr-core in memory: `a` and `b` in one tab of shop, `c` in till, and `d` in none. A label on one of `refuses` is not taken. */
function pc() {
  const labels = (space: string, tab: string) => ({ "ovis.workspace": space, "herdr.space": space, "herdr.tab": tab });
  const terminals = Object.entries({ a: labels("shop", "1"), b: labels("shop", "1"), c: labels("till", "2"), d: {} }).map(([address, labels]) => ({ address, state: "live", cwd: "/", labels: labels as Record<string, string>, records: {} }));
  const it = { document: { value: undefined as unknown, version: 0 }, refuses: [] as string[], ends: [] as string[], /** Called before the next write, and before the next label. */ meanwhile: undefined as (() => void) | undefined, labels: undefined as (() => void) | undefined, /** Called with each terminal that has its label. */ after: undefined as ((terminal: string) => void) | undefined };
  const look = async (): Promise<Seen> => { return { ...arrange(structuredClone(terminals), null, ownLayout(it.document.value)), terminals: structuredClone(terminals), byApp: false, document: it.document }; };
  const tell = (pane: string, space: string, tab: string): void => { Object.assign(terminals.find(({ address }) => address === pane)!.labels, labels(space, tab)); it.document = { ...it.document, version: it.document.version + 1 }; };
  const ask = async (method: string, params: object): Promise<unknown> => {
    const { terminal, labels, value } = params as { terminal: string; labels: Record<string, string>; value: unknown };
    if (method === "doc.set") { it.meanwhile?.(); it.meanwhile = undefined; if ((params as { version: number }).version !== it.document.version) throw new Refusal("somebody wrote it", "conflict"); }
    if (method === "terminal.label") { it.labels?.(); it.labels = undefined; }
    if (method === "doc.set") it.document = { value, version: it.document.version + 1 };
    if (method === "terminal.label") { if (it.ends.includes(terminal)) terminals.splice(terminals.findIndex(({ address }) => address === terminal), 1); if (it.ends.includes(terminal) || it.refuses.includes(terminal)) throw new Error("refused"); Object.assign(terminals.find(({ address }) => address === terminal)!.labels, labels); it.after?.(terminal); }
    return {};
  };
  const tabOf = async (pane: string) => (await look()).tabs.find(({ shape }) => panesIn(shape).includes(pane))!;
  return Object.assign(it, { look, tabOf, tell, change: (change: Change) => changeCore(ask, look, async () => ({}), change).then(() => null, (error: Error) => error.message) });
}

it("says so where only a part of a tab went, and that nothing did where that is so", async () => {
  for (const wanted of ["put", "own_tab"] as const) for (const [refuses, says] of [[["b"], PART], [["a", "b"], "refused"], [[], null]] as const) {
    const here = pc(), from = (await here.tabOf("a")).id, to = (await here.tabOf("c")).id;
    here.refuses = [...refuses];
    expect(await here.change(wanted === "put" ? { do: "put", pane: "a", all: true, beside: "c", side: "left", from, in: to } : { do: "own_tab", pane: "a", all: true, workspace: "till", before: null, from })).toBe(says);
    // each is somewhere, and where nothing went it stands as it did
    expect((await here.look()).tabs.flatMap(({ shape }) => panesIn(shape)).sort()).toEqual(["a", "b", "c", "d"]);
    if (says === "refused") expect((await here.tabOf("a")).shape).toEqual((await here.tabOf("b")).shape);
  }
});

it("does not say that one went which ended meanwhile, but does of the others of its tab", async () => {
  for (const [ends, says] of [[["a", "b"], GONE], [["b"], null]] as const) {
    const here = pc(), from = (await here.tabOf("a")).id;
    here.ends = [...ends];
    expect(await here.change({ do: "own_tab", pane: "a", all: true, workspace: "till", before: null, from })).toBe(says);
  }
});

it("does nothing with a pane that somebody took away since, wherever that is seen", async () => {
  const at = async (here: ReturnType<typeof pc>, pane: string) => (await here.look()).workspaces.find(({ panes }) => panes.includes(pane))!.id;
  // within its tab, as the document is written
  const here = pc(), tab = (await here.tabOf("a")).id;
  here.meanwhile = () => { here.tell("b", "till", "2"); };
  expect(await here.change({ do: "put", pane: "b", beside: "a", side: "left", from: tab, in: tab })).toBe(MOVED);
  expect([(await here.tabOf("a")).shape, await at(here, "b")]).toEqual([{ pane: "a" }, "till"]);
  // and as its label is refused
  const other = pc();
  other.refuses = ["c"];
  other.labels = () => { other.tell("c", "third", "9"); };
  expect(await other.change({ do: "own_tab", pane: "c", workspace: "shop", before: null, from: (await other.tabOf("c")).id })).toBe(MOVED);
  expect(await at(other, "c")).toBe("third");
});

it("says of one that somebody took on once it was there that only a part went, and gives a share again that somebody else wrote over", async () => {
  const here = pc();
  here.after = (terminal) => { if (terminal === "b") here.tell("a", "third", "9"); };
  expect(await here.change({ do: "own_tab", pane: "a", all: true, workspace: "till", before: null, from: (await here.tabOf("a")).id })).toBe(PART);
  const other = pc(), tab = (await other.tabOf("a")).id;
  other.after = () => { other.document = { value: JSON.parse(JSON.stringify(other.document.value).replace(":0.3", ":0.6")) as unknown, version: other.document.version + 1 }; };
  expect(await other.change({ do: "put", pane: "c", beside: "a", side: "left", share: .3, from: (await other.tabOf("c")).id, in: tab })).toBeNull();
  expect(JSON.stringify((await other.tabOf("a")).shape)).toContain('"share":0.3');
});

it("looks once more who is there after it has put the order right", async () => {
  const here = pc();
  here.labels = () => { here.document = { value: undefined, version: here.document.version + 1 }; here.meanwhile = () => { here.tell("a", "third", "9"); }; };
  expect(await here.change({ do: "own_tab", pane: "a", all: true, workspace: "till", before: null, from: (await here.tabOf("a")).id })).toBe(PART);
});

it("does not say that a tab went to another workspace where it was to stand before itself", async () => {
  const here = pc(), from = (await here.tabOf("a")).id;
  expect(await here.change({ do: "own_tab", pane: "a", all: true, workspace: "till", before: from, from })).toBe("There is no such tab any more");
});

it("gives a tab its place also where somebody wrote the document before anything was in it, and a pane that stands there another share", async () => {
  const here = pc(), tab = (await here.tabOf("a")).id;
  here.labels = () => { here.document = { value: undefined, version: here.document.version + 1 }; };
  expect(await here.change({ do: "own_tab", pane: "b", all: true, workspace: "till", before: null, from: tab })).toBeNull();
  const { workspaces, tabs } = await here.look();
  expect(workspaces.find(({ id }) => id === "till")!.tabs.map((id) => panesIn(tabs.find((one) => one.id === id)!.shape).join("|"))).toEqual(["c", "a|b"]);
  const now = (await here.tabOf("a")).id;
  expect(await here.change({ do: "put", pane: "b", beside: "a", side: "right", share: .3, from: now, in: now })).toBeNull();
  expect((await here.tabOf("a")).shape).toMatchObject({ split: "right", share: .7 });
});

it("keeps the place of a terminal that was in no tab", async () => {
  const here = pc(), before = (await here.tabOf("c")).id;
  expect(await here.change({ do: "own_tab", pane: "d", workspace: "till", before, from: (await here.tabOf("d")).id })).toBeNull();
  const { workspaces, tabs } = await here.look();
  expect(workspaces.find(({ id }) => id === "till")!.tabs.map((id) => panesIn(tabs.find((tab) => tab.id === id)!.shape).join())).toEqual(["d", "c"]);
  expect((await here.tabOf("d")).fixed).toBeUndefined();
});

it("keeps no terminal to the other terminals that got a tab in a workspace since", async () => {
  for (const wanted of ["put", "own_tab"] as const) {
    const here = pc(), to = (await here.tabOf("c")).id;
    expect(await here.change({ do: "to_workspace", pane: "d", workspace: "hc-other" })).toBeNull();
    const apart = async () => (await here.look()).terminals.find(({ address }) => address === "d")!.labels["ovis.other"], from = (await here.tabOf("d")).id;
    expect(await apart()).toBe("1");
    expect(await here.change(wanted === "put" ? { do: "put", pane: "d", beside: "c", side: "right", from, in: to } : { do: "own_tab", pane: "d", workspace: "till", before: null, from })).toBeNull();
    expect(await apart()).toBe("");
  }
});
