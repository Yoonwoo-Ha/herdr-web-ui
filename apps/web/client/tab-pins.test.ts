import { afterAll, beforeEach, expect, it, spyOn } from "bun:test";
import { preferencesConflict } from "../../../packages/wire/preferences.ts";
import type { Entity, Pane, Shape, Tab, Workspace } from "../../../packages/wire/v1.ts";
import type { PcView } from "./pc.ts";

const store = new Map<string, string>(), before = { ...globalThis } as Record<string, unknown>, events = new EventTarget();
const given = {
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  localStorage: { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => void store.set(key, value), removeItem: (key: string) => void store.delete(key) },
  CSS: { supports: () => true }, navigator: { language: "en-US", userAgent: "Bun", platform: "Linux x86_64", maxTouchPoints: 0 }, location: { href: "http://127.0.0.1/next/", pathname: "/next/", hash: "", search: "", origin: "http://127.0.0.1", protocol: "http:" },
  document: { documentElement: { dataset: {}, style: { setProperty() {}, removeProperty() {} } }, body: {}, querySelector: () => null, addEventListener() {} }, getComputedStyle: () => ({ fontFamily: "", getPropertyValue: () => "" }), window: globalThis,
  addEventListener: events.addEventListener.bind(events), removeEventListener: events.removeEventListener.bind(events), dispatchEvent: events.dispatchEvent.bind(events),
};
Object.assign(globalThis, given);
const { isPinned, keysIn, mayPin, met, pinsOf, rowOf } = await import("./tab-pins.ts"), { forget, MOST_PINS, pinsWith, pinTab } = await import("./tab-pins-edit.ts"), { all } = await import("./settings.ts");
await (await import("./words.ts")).learn();
afterAll(() => { for (const key of Object.keys(given)) if (key in before) Object.assign(globalThis, { [key]: before[key] }); else Reflect.deleteProperty(globalThis, key); });

/** What the PC keeps, and what others do between a reading here and the change made from it. */
const pc = { revision: 1, settings: {} as Record<string, unknown>, puts: 0, meanwhile: [] as (() => void)[] };
const fetched = spyOn(globalThis, "fetch");
beforeEach(() => {
  store.clear();
  met.clear();
  for (const key of Object.keys(all)) delete all[key];
  Object.assign(pc, { revision: 1, settings: {}, puts: 0, meanwhile: [] });
  fetched.mockImplementation((async (_url: string, init?: RequestInit) => {
    if (init?.method !== "PUT") return Response.json({ revision: pc.revision, settings: pc.settings });
    pc.meanwhile.shift()?.();
    const { settings, expected_revision } = JSON.parse(init.body as string) as { settings: Record<string, unknown>; expected_revision: number };
    if (expected_revision !== pc.revision) return Response.json(preferencesConflict({ revision: pc.revision, settings: pc.settings }), { status: 409 });
    pc.puts++; pc.revision++;
    Object.assign(pc.settings, settings);
    return Response.json({ revision: pc.revision, settings: pc.settings });
  }) as unknown as typeof fetch);
});
afterAll(() => fetched.mockRestore());

const pane = (id: string, term: string | undefined): Pane => ({ kind: "pane", id, agent: null, status: "idle", title: id, folder: "/", ...term !== undefined && { term } });
const tab = (id: string, ...panes: string[]): Tab => ({ kind: "tab", id, name: null, alone: null, shape: panes.map((pane): Shape => ({ pane })).reduce((first, second) => ({ split: "right", share: 0.5, first, second })) });
const home: Workspace = { kind: "workspace", id: "w1", name: "shop", panes: ["p1", "p2", "p3", "p4"], tabs: ["t1", "t2", "t3"] }, tabs = [tab("t1", "p1"), tab("t2", "p2", "p3"), tab("t3", "p4")] as const;
const view = (address: string, terms: readonly (string | undefined)[] = ["term_1", "term_2", "term_3", "term_4"], watch = false): PcView => ({ address, id: address === "" ? null : address.slice(4), name: "", connection: "live", watch, entities: new Map<string, Entity>([
  ["pc", { kind: "pc", name: "", runtime: "herdr", version: "1", problem: null, workspaces: ["w1"] }], ["workspace:w1", home], ...tabs.map((one) => [`tab:${one.id}`, one] as const), ...terms.map((term, at) => [`pane:p${at + 1}`, pane(`p${at + 1}`, term)] as const),
]) }) as unknown as PcView;
const row = (on: PcView): string => rowOf(on, home).map(({ id }) => id).join();

it("reads the pins today's Ovis keeps, and has those tabs first, each half as the PC has it", () => {
  const desk = view(""), mini = view("/pc/mini");
  expect([pinsOf(desk, tabs[1]), pinsOf(mini, tabs[0])]).toEqual([["local||term_2", "local||term_3"], ["mini||term_1"]]);
  expect(row(desk)).toBe("t1,t2,t3");
  // one terminal of it is enough, and a pin of another PC is none here
  all["pinnedTabs"] = ["local||term_4", "local||term_3", "mini||term_1", 7];
  expect([row(desk), row(mini)]).toEqual(["t2,t3,t1", "t1,t2,t3"]);
  // on a PC that is too old to say which terminal it is, today's Ovis keeps the tab, and no terminal's pin is taken for its own
  const old = view("/pc/old", [undefined, undefined, undefined, undefined]);
  expect([pinsOf(old, tabs[1]), isPinned(old, tabs[1]), mayPin(old, tabs[1])]).toEqual([["old|t2|"], false, false]);
  all["pinnedTabs"] = ["old|t2|", "old||term_1"];
  expect([row(old), isPinned(old, tabs[1]), row(view("/pc/old"))]).toEqual(["t2,t1,t3", true, "t1,t2,t3"]);
  expect(keysIn({ pinnedTabs: "local||term_1" })).toEqual([]);
});

it("pins a tab beside what another device pinned meanwhile, and takes the pin away with all its keys", async () => {
  const desk = view("");
  pc.settings = { pinnedTabs: ["mini||term_9"] };
  pc.meanwhile = [() => { pc.revision++; pc.settings["pinnedTabs"] = ["mini||term_9", "local||term_1"]; }];
  expect(await pinTab(desk, desk, tabs[1], true)).toBeNull();
  expect(pc.settings["pinnedTabs"]).toEqual(["mini||term_9", "local||term_1", "local||term_2", "local||term_3"]);
  expect(row(desk)).toBe("t1,t2,t3");
  expect(isPinned(desk, tabs[2])).toBe(false);
  // today's Ovis finds them on this device where it looks for them
  expect(JSON.parse(store.get("ovis:pinned-tabs")!)).toEqual(pc.settings["pinnedTabs"]);
  // what is so already is not written again
  const { puts } = pc;
  expect(await pinTab(desk, desk, tabs[1], true)).toBeNull();
  expect(pc.puts).toBe(puts);
  expect(await pinTab(desk, desk, tabs[1], false)).toBeNull();
  expect(pc.settings["pinnedTabs"]).toEqual(["mini||term_9", "local||term_1"]);
  expect(await forget(desk, ["local||term_1"])).toBeNull();
  expect(pc.settings["pinnedTabs"]).toEqual(["mini||term_9"]);
  // the PC of the page keeps those of another one too, and a device that only watches it changes none
  expect(await pinTab(desk, view("/pc/mini"), tabs[2], true)).toBeNull();
  expect(pc.settings["pinnedTabs"]).toEqual(["mini||term_9", "mini||term_4"]);
  expect(await pinTab(view("", [], true), desk, tabs[0], true)).not.toBeNull();
});

it("takes away a pin that is kept by the tab, and lets go of none of another tab there", async () => {
  const desk = view(""), old = view("/pc/old", [undefined, undefined, undefined, undefined]);
  pc.settings = { pinnedTabs: ["old|t1|", "old|t2|"] };
  all["pinnedTabs"] = ["old|t1|", "old|t2|"];
  expect(row(old)).toBe("t1,t2,t3");
  expect(await pinTab(desk, old, tabs[1], false)).toBeNull();
  expect(pc.settings["pinnedTabs"]).toEqual(["old|t1|"]);
  expect(await forget(desk, pinsOf(old, tabs[0]))).toBeNull();
  expect(pc.settings["pinnedTabs"]).toEqual([]);
});

it("keeps the pin of a tab that came while the PC was asked", async () => {
  const desk = view("");
  // another device pins it, and this page shows it, before the answer is here
  pc.meanwhile = [() => { pc.revision++; pc.settings["pinnedTabs"] = ["local||term_new"]; met.add("local||term_new"); }];
  expect(await pinTab(desk, desk, tabs[0], true)).toBeNull();
  expect(pc.settings["pinnedTabs"]).toEqual(["local||term_new", "local||term_1"]);
});

it("lets go of a pin whose terminal it has seen go, and of no other; past the most of them first of one nobody answers to", () => {
  met.add("local||gone");
  expect(pinsWith(["local||gone", "local||new", "mini||gone", "local||term_1"], ["local||term_2"], true, "local|", new Set(["local||term_1", "local||term_2"]))).toEqual(["local||new", "mini||gone", "local||term_1", "local||term_2"]);
  const many = ["mini||a", ...Array.from({ length: MOST_PINS - 2 }, (_, at) => `local||t${at}`), "local||lost"], live = new Set(many.slice(1, -1));
  const next = pinsWith(many, ["local||mine"], true, "local|", live);
  expect([next.length, next.includes("mini||a"), next.includes("local||t0"), next.includes("local||lost"), next.at(-1)]).toEqual([MOST_PINS, true, true, false, "local||mine"]);
});
