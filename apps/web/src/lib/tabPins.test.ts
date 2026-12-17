import { describe, expect, it } from "bun:test";
import { MAX_TAB_PINS, pinnedFirst, pinnedTabIds, sanitizeTabPins, tabPinKey, toggleTabPin, withoutTabPins } from "./tabPins.ts";

const pane = (tab_id: string, terminal_id: string) => ({ tab_id, terminal_id });
const pinned = (keys: readonly string[], machineId: string, panes: readonly { tab_id: string; terminal_id?: string }[]): string[] => [...pinnedTabIds(keys, machineId, panes)].sort();

describe("a pinned tab's key", () => {
  it("tells a PC and a terminal apart whatever characters their ids hold", () => {
    expect(tabPinKey("local", pane("t", "a|b"))).not.toBe(tabPinKey("local|a", pane("t", "b")));
    expect(tabPinKey("pc:1", pane("t", "term"))).not.toBe(tabPinKey("pc", pane("t", "1:term")));
  });

  it("names the terminal and not the tab, so the tab's id may change", () => {
    expect(tabPinKey("local", pane("w1:t2", "term"))).toBe(tabPinKey("local", pane("w2:t5", "term")));
    expect(tabPinKey("local", pane("w1:t2", "term"))).not.toBe(tabPinKey("local", pane("w1:t2", "other")));
  });

  it("names the tab for a pane that names no terminal, apart from any terminal's key", () => {
    expect(tabPinKey("local", pane("t1", ""))).toBe(tabPinKey("local", { tab_id: "t1" }));
    expect(tabPinKey("local", pane("t1", ""))).not.toBe(tabPinKey("local", pane("t2", "")));
    expect(tabPinKey("local", pane("t1", ""))).not.toBe(tabPinKey("local", pane("other", "t1")));
  });
});

describe("which tabs are pinned", () => {
  const panes = [pane("t1", "term-1"), pane("t2", "term-2"), pane("t3", "term-3")];

  it("pins a tab on its own PC only", () => {
    const keys = toggleTabPin([], "local", "t2", panes);
    expect(pinned(keys, "local", panes)).toEqual(["t2"]);
    expect(pinned(keys, "desk", panes)).toEqual([]);
  });

  it("unpins with a second toggle", () => {
    const keys = toggleTabPin(toggleTabPin([], "local", "t2", panes), "local", "t2", panes);
    expect(keys).toEqual([]);
  });

  it("gives a new tab that takes a closed tab's id no pin", () => {
    const keys = toggleTabPin([], "local", "t3", panes);
    const reused = [pane("t1", "term-1"), pane("t3", "term-9")];
    expect(pinned(keys, "local", reused)).toEqual([]);
  });

  it("keeps the pin of a tab that another workspace took under a new id, whoever moved it", () => {
    const keys = toggleTabPin([], "local", "t1", panes);
    expect(pinned(keys, "local", [pane("w2:t5", "term-1"), pane("t2", "term-2"), pane("t3", "term-3")])).toEqual(["w2:t5"]);
  });

  it("keeps a split tab pinned while any pane it was pinned with is left", () => {
    const split = [pane("t1", "term-1"), pane("t1", "term-2"), pane("t2", "term-3")];
    const keys = toggleTabPin([], "local", "t1", split);
    expect(pinned(keys, "local", [pane("t1", "term-2"), pane("t2", "term-3")])).toEqual(["t1"]);
    expect(pinned(keys, "local", [pane("t1", "term-1"), pane("t1", "term-7"), pane("t2", "term-3")])).toEqual(["t1"]);
    expect(pinned(keys, "local", [pane("t1", "term-7"), pane("t2", "term-3")])).toEqual([]);
  });

  it("unpins every pane's key of a split tab at once, and a pane that came to it pinned too", () => {
    const split = [pane("t1", "term-1"), pane("t1", "term-2")];
    expect(toggleTabPin(toggleTabPin([], "local", "t1", split), "local", "t1", split)).toEqual([]);
    const joined = [pane("t2", "term-1"), pane("t2", "term-3")];
    const keys = toggleTabPin([], "local", "t1", [pane("t1", "term-1")]);
    expect(pinned(keys, "local", joined)).toEqual(["t2"]);
    expect(toggleTabPin(keys, "local", "t2", joined)).toEqual([]);
  });

  it("pins by the tab alone where its panes name no terminal", () => {
    const unnamed = [pane("t1", ""), pane("t2", "")];
    const keys = toggleTabPin([], "local", "t1", unnamed);
    expect(pinned(keys, "local", unnamed)).toEqual(["t1"]);
    expect(pinned(keys, "local", [{ tab_id: "t1" }, { tab_id: "t2" }])).toEqual(["t1"]);
    expect(toggleTabPin(keys, "local", "t1", unnamed)).toEqual([]);
  });

  it("drops, at a toggle, the keys of this PC's tabs that this page saw and sees no more, and keeps another PC's", () => {
    const other = toggleTabPin([], "desk", "t9", [pane("t9", "term-9")]);
    const before = toggleTabPin(toggleTabPin(other, "local", "t1", panes), "local", "t3", panes);
    const seen = new Set([...panes.map((entry) => tabPinKey("local", entry)), tabPinKey("desk", pane("t9", "term-9"))]);
    const after = toggleTabPin(before, "local", "t2", [pane("t1", "term-1"), pane("t2", "term-2")], seen);
    expect(pinned(after, "local", panes)).toEqual(["t1", "t2"]);
    expect(pinned(after, "desk", [pane("t9", "term-9")])).toEqual(["t9"]);
    expect(after).toHaveLength(3);
  });

  it("keeps, at a toggle, a pin another device made for a tab this page has not been told of yet", () => {
    const theirs = tabPinKey("local", pane("t4", "term-4"));
    const seen = new Set(panes.map((entry) => tabPinKey("local", entry)));
    const after = toggleTabPin([theirs], "local", "t2", panes, seen);
    expect(after).toContain(theirs);
    expect(pinned(after, "local", [...panes, pane("t4", "term-4")])).toEqual(["t2", "t4"]);
    expect(toggleTabPin(after, "local", "t2", panes, seen)).toEqual([theirs]);
  });

  it("past the limit, lets the keys no pane here answers to go before a tab that is still pinned", () => {
    const long = pane("t1", "term-1");
    const unseen = Array.from({ length: MAX_TAB_PINS }, (_, index) => tabPinKey("local", pane(`gone-${index}`, `gone-term-${index}`)));
    const keys = toggleTabPin([tabPinKey("local", long), ...unseen], "local", "t2", panes);
    expect(keys).toHaveLength(MAX_TAB_PINS);
    expect(pinned(keys, "local", panes)).toEqual(["t1", "t2"]);
    expect(keys).not.toContain(unseen[0]!);
    expect(keys).toContain(unseen[MAX_TAB_PINS - 1]!);
  });

  it("keeps the newest pins when a toggle would pass the limit", () => {
    const many = Array.from({ length: MAX_TAB_PINS + 5 }, (_, index) => pane(`t${index}`, `term-${index}`));
    let keys: string[] = [];
    for (const entry of many) keys = toggleTabPin(keys, "local", entry.tab_id, many);
    expect(keys).toHaveLength(MAX_TAB_PINS);
    expect(pinnedTabIds(keys, "local", many).has(`t${MAX_TAB_PINS + 4}`)).toBe(true);
    expect(pinnedTabIds(keys, "local", many).has("t0")).toBe(false);
  });
});

describe("a pin that leaves with its tab", () => {
  const panes = [pane("t1", "term-1"), pane("t2", "term-2")];

  it("leaves with the panes of the tab that closes, on its own PC only", () => {
    const keys = toggleTabPin(toggleTabPin([], "local", "t1", panes), "local", "t2", panes);
    expect(pinned(withoutTabPins(keys, "local", [pane("t1", "term-1")]), "local", panes)).toEqual(["t2"]);
    expect(withoutTabPins(keys, "desk", [pane("t1", "term-1")])).toEqual(keys);
    expect(withoutTabPins(keys, "local", [])).toEqual(keys);
  });
});

describe("the row with pinned tabs first", () => {
  const tabs = ["t1", "t2", "t3", "t4"].map((tab_id) => ({ tab_id }));
  const ids = (row: readonly { tab_id: string }[]): string[] => row.map((tab) => tab.tab_id);

  it("draws the pinned tabs first, each group in the order it had", () => {
    expect(ids(pinnedFirst(tabs, new Set(["t4", "t2"])))).toEqual(["t2", "t4", "t1", "t3"]);
    expect(ids(pinnedFirst(tabs, new Set()))).toEqual(["t1", "t2", "t3", "t4"]);
    expect(ids(pinnedFirst(tabs, new Set(["t1", "t2", "t3", "t4"])))).toEqual(["t1", "t2", "t3", "t4"]);
  });
});

describe("the pins a stored setting holds", () => {
  it("keeps well-formed keys once each, and nothing else", () => {
    const byTerminal = tabPinKey("local", pane("t1", "term-1"));
    const byTab = tabPinKey("desk", pane("t2", ""));
    expect(sanitizeTabPins([byTerminal, byTerminal, 3, "", "no-separators", "a|b", "|t|", "||x", "pc||", "pc|tab|term", "pc|a|b|c", byTab])).toEqual([byTerminal, byTab]);
    expect(sanitizeTabPins("not a list")).toEqual([]);
    expect(sanitizeTabPins(undefined)).toEqual([]);
  });

  it("keeps the newest keys of a list past the limit", () => {
    const keys = Array.from({ length: MAX_TAB_PINS + 3 }, (_, index) => tabPinKey("local", pane("t", `term-${index}`)));
    expect(sanitizeTabPins(keys)).toEqual(keys.slice(3));
  });
});
