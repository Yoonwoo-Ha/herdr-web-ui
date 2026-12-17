import { describe, expect, it } from "bun:test";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import type { HerdrPane, SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { DocPanels, MAX_DOC_TABS, parseDocPanel, serializeDocPanel, type DiffDocument, type PanelDocument } from "./docPanels.ts";

const KEY = "ovis:pane-docs:p1";
const file = (path: string): PanelDocument => ({ kind: "file", path });
const diff = (path: string, over: Partial<DiffDocument> = {}): DiffDocument => ({ kind: "diff", directory: "/r", scope: "workspace", base: null, head: null, comparison: null, path, oldPath: null, ...over });
const pane = (id: string, tab = "t1", terminal = `${id}:term`): HerdrPane =>
  ({ pane_id: id, workspace_id: "w1", tab_id: tab, terminal_id: terminal, revision: 1, focused: false, agent_status: "idle" }) as HerdrPane;

function roster(panes: readonly HerdrPane[], over: Partial<Machine> = {}, lifetime: string | undefined = "L1"): Pick<Machine, "id" | "state" | "snapshot"> {
  const tabs = [...new Set(panes.map((item) => item.tab_id))];
  const snapshot = {
    panes, herdr_lifetime: lifetime,
    layouts: tabs.map((tab) => ({ tab_id: tab, focused_pane_id: panes.find((item) => item.tab_id === tab)!.pane_id })),
  } as unknown as SessionSnapshot;
  return { id: "local", state: "connected", snapshot, ...over } as Pick<Machine, "id" | "state" | "snapshot">;
}

function store(seed: Record<string, string> = {}, generation: string | null = "L1", refused: readonly string[] = []) {
  const kept = new Map(Object.entries(seed));
  let made = 0;
  const panels = new DocPanels({
    storage: {
      getItem: (key) => kept.get(key) ?? null,
      setItem: (key, value) => { if (refused.includes(key)) throw new Error("QuotaExceededError"); kept.set(key, value); },
      removeItem: (key) => { kept.delete(key); },
    },
    generation: () => generation,
    storedKeys: () => [...kept.keys()],
    newId: () => `tab${++made}`,
  });
  return { panels, kept, raw: (key = KEY) => kept.get(key) ?? null, record: (key = KEY) => JSON.parse(kept.get(key) ?? "null") as Record<string, unknown> | null };
}

const names = (panels: DocPanels, of: HerdrPane = pane("p1")): string[] => (panels.of("local", of)?.tabs ?? []).map((tab) => tab.doc.path);
const front = (panels: DocPanels, of: HerdrPane = pane("p1")): string | undefined => {
  const panel = panels.of("local", of);
  return panel?.tabs.find((tab) => tab.id === panel.active)?.doc.path;
};

describe("a stored document panel", () => {
  it.each([
    ["no record", null],
    ["text that is not JSON", "{"],
    ["a list", "[]"],
    ["a record with no version", JSON.stringify({ tabs: [{ id: "a", kind: "file", path: "/r/a.md" }] })],
    ["a record with no tab", JSON.stringify({ v: 1, tabs: [] })],
    ["tabs that name no document", JSON.stringify({ v: 1, tabs: [{ id: "a", kind: "file" }, { kind: "file", path: "/r/a.md" }, "x", null] })],
    ["a tab of a kind it does not know, though it carries a change's fields", JSON.stringify({ v: 1, tabs: [{ id: "a", kind: "browser", directory: "/r", scope: "workspace", base: null, head: null, comparison: null, path: "src/app.ts", old_path: null }] })],
  ])("reads %s as no panel", (_what, raw) => {
    expect(parseDocPanel(raw)).toEqual({ state: "none" });
  });

  it("is neither drawn nor written over when a newer Ovis wrote it", () => {
    const newer = JSON.stringify({ v: 2, layout: { rows: [] } });
    const { panels, raw } = store({ [KEY]: newer });
    expect(panels.of("local", pane("p1"))).toBeNull();
    expect(panels.open("local", pane("p1"), file("/r/a.md"), false)).toBe(false);
    panels.close("local", pane("p1"));
    expect(raw()).toBe(newer);
  });

  it("reads back what it wrote, a diff's comparison included", () => {
    const { panels, raw } = store();
    const compared = diff("src/app.ts", { scope: "branch", base: "main", comparison: { repository_root: "/r", head_oid: "h", base_oid: "b", merge_base_oid: "m" }, oldPath: "src/old.ts" });
    panels.open("local", pane("p1"), compared, false);
    const parsed = parseDocPanel(raw());
    expect(parsed.state).toBe("ok");
    if (parsed.state !== "ok") return;
    expect(parsed.panel.tabs[0]!.doc).toEqual({ ...compared, terminal: "p1:term" });
    expect(serializeDocPanel(parsed.panel)).toBe(raw()!);
  });

  it("holds a ratio a hand-edited record put out of bounds to the bounds", () => {
    const parsed = parseDocPanel(JSON.stringify({ v: 1, ratio: 7, tabs: [{ id: "a", kind: "file", path: "/r/a.md" }] }));
    expect(parsed.state === "ok" && parsed.panel.ratio).toBe(0.8);
  });
});

describe("where a document opens", () => {
  it("gives a file opened from the pane the tab of the last one opened that way", () => {
    const { panels } = store();
    panels.open("local", pane("p1"), file("docs/a.md"), true);
    panels.open("local", pane("p1"), file("docs/b.md"), true);
    expect(names(panels)).toEqual(["docs/b.md"]);
    expect(panels.of("local", pane("p1"))!.tabs[0]!.reused).toBe(true);
  });

  it("gives one opened from the app's lists a tab of its own, which a later open from the pane leaves alone", () => {
    const { panels } = store();
    panels.open("local", pane("p1"), file("docs/a.md"), true);
    panels.open("local", pane("p1"), diff("src/app.ts"), false);
    panels.open("local", pane("p1"), file("notes.txt"), false);
    panels.open("local", pane("p1"), file("docs/c.md"), true);
    expect(names(panels)).toEqual(["docs/c.md", "src/app.ts", "notes.txt"]);
    expect(front(panels)).toBe("docs/c.md");
  });

  it("brings a document it already holds to the front, at the line now asked for, and keeps it once the app's lists opened it", () => {
    const { panels } = store();
    panels.open("local", pane("p1"), file("src/app.ts"), true);
    panels.open("local", pane("p1"), file("notes.txt"), false);
    panels.open("local", pane("p1"), file("src/app.ts:60"), false);
    expect(names(panels)).toEqual(["src/app.ts:60", "notes.txt"]);
    expect(front(panels)).toBe("src/app.ts:60");
    panels.open("local", pane("p1"), file("docs/other.md"), true);
    expect(names(panels)).toEqual(["src/app.ts:60", "notes.txt", "docs/other.md"]);
  });

  it("drops the oldest tab not in front past the most it holds", () => {
    const { panels } = store();
    for (let index = 0; index <= MAX_DOC_TABS; index++) panels.open("local", pane("p1"), file(`f${index}.md`), false);
    expect(names(panels)).toEqual(Array.from({ length: MAX_DOC_TABS }, (_, index) => `f${index + 1}.md`));
  });

  it("names the terminal a diff was opened from", () => {
    const { panels } = store();
    panels.open("local", pane("p1"), diff("src/app.ts"), false);
    expect(panels.of("local", pane("p1"))!.tabs[0]!.doc).toMatchObject({ kind: "diff", terminal: "p1:term" });
  });
});

describe("closing", () => {
  it("puts the neighbour of the closed tab in front and takes the record away with the last tab", () => {
    const { panels, raw } = store();
    for (const name of ["a.md", "b.md", "c.md"]) panels.open("local", pane("p1"), file(name), false);
    const [a, b, c] = panels.of("local", pane("p1"))!.tabs.map((tab) => tab.id) as [string, string, string];
    panels.closeTab("local", pane("p1"), c);
    expect(front(panels)).toBe("b.md");
    panels.activate("local", pane("p1"), a);
    panels.closeTab("local", pane("p1"), a);
    expect(front(panels)).toBe("b.md");
    panels.closeTab("local", pane("p1"), b);
    expect(panels.of("local", pane("p1"))).toBeNull();
    expect(raw()).toBeNull();
  });
});

describe("the path a file is kept under", () => {
  it("becomes the full path the PC named, so a reload does not read it from wherever the pane then is", () => {
    const { panels, record } = store();
    panels.open("local", pane("p1"), file("docs/a.md#L6"), true);
    const tab = panels.of("local", pane("p1"))!.tabs[0]!.id;
    panels.located("local", pane("p1"), tab, "/r/docs/a.md");
    expect((record()!["tabs"] as unknown[])[0]).toEqual({ id: tab, kind: "file", path: "/r/docs/a.md#L6", from: "docs/a.md#L6", reused: true });
  });

  it("answers to the spelling it was first asked for by with the same tab, and asks for that spelling again: the pane's folder may have changed", () => {
    const { panels } = store();
    panels.open("local", pane("p1"), file("docs/a.md"), false);
    const tab = panels.of("local", pane("p1"))!.tabs[0]!.id;
    panels.located("local", pane("p1"), tab, "/r/docs/a.md");
    panels.open("local", pane("p1"), file("docs/a.md:12"), false);
    expect(panels.of("local", pane("p1"))!.tabs.map((held) => [held.id, held.doc])).toEqual([[tab, { kind: "file", path: "docs/a.md:12" }]]);
    panels.located("local", pane("p1"), tab, "/other/docs/a.md");
    expect(names(panels)).toEqual(["/other/docs/a.md:12"]);
  });

  it("keeps the full path, and the first spelling, when it is asked for by the full path again", () => {
    const { panels } = store();
    panels.open("local", pane("p1"), file("docs/a.md"), false);
    const tab = panels.of("local", pane("p1"))!.tabs[0]!.id;
    panels.located("local", pane("p1"), tab, "/r/docs/a.md");
    panels.open("local", pane("p1"), file("/r/docs/a.md#L3"), false);
    expect(panels.of("local", pane("p1"))!.tabs.map((held) => [held.id, held.doc])).toEqual([[tab, { kind: "file", path: "/r/docs/a.md#L3", from: "docs/a.md" }]]);
  });
});

describe("a panel and the pane it stands beside", () => {
  it("is not drawn beside another terminal that was given the pane's ID", () => {
    const { panels } = store();
    panels.open("local", pane("p1"), file("a.md"), false);
    expect(panels.of("local", pane("p1", "t1", "other:term"))).toBeNull();
    expect(panels.of("local", pane("p1", "t1", ""))).not.toBeNull();
  });

  it("goes with a pane herdr moved under a new ID", () => {
    const { panels, raw } = store();
    panels.open("local", pane("p1"), file("a.md"), false);
    panels.moved("local", "p1", "p9");
    expect(raw()).toBeNull();
    expect(names(panels, pane("p9", "t1", "p1:term"))).toEqual(["a.md"]);
  });

  it("follows its terminal to the ID a roster shows it under", () => {
    const { panels } = store();
    panels.open("local", pane("p1"), file("a.md"), false);
    panels.observe([roster([pane("p7", "t4", "p1:term"), pane("p2")])]);
    expect(names(panels, pane("p7", "t4", "p1:term"))).toEqual(["a.md"]);
    expect(panels.of("local", pane("p2"))).toBeNull();
  });

  it("moves beside another pane of its tab when its pane closes, joining the documents already there", () => {
    const { panels } = store();
    panels.open("local", pane("p1"), file("a.md"), false);
    panels.open("local", pane("p1"), file("shared.md"), false);
    panels.open("local", pane("p2"), file("shared.md"), false);
    panels.observe([roster([pane("p2"), pane("p3", "t2")])]);
    expect(names(panels, pane("p2"))).toEqual(["shared.md", "a.md"]);
    expect(panels.of("local", pane("p3", "t2"))).toBeNull();
  });

  it("leaves the record where it was when storage refuses the one it would move to", () => {
    const moved = store({}, "L1", ["ovis:pane-docs:p9"]);
    moved.panels.open("local", pane("p1"), file("a.md"), false);
    moved.panels.moved("local", "p1", "p9");
    expect(moved.record("ovis:pane-docs:p1")).not.toBeNull();

    const closed = store({}, "L1", ["ovis:pane-docs:p2"]);
    closed.panels.open("local", pane("p1"), file("a.md"), false);
    closed.panels.observe([roster([pane("p2")])]);
    expect(closed.record("ovis:pane-docs:p1")).not.toBeNull();
    expect(names(closed.panels, pane("p2"))).toEqual(["a.md"]);
  });

  it("goes when the last pane of its tab closes", () => {
    const { panels, raw } = store();
    panels.open("local", pane("p1"), file("a.md"), false);
    panels.observe([roster([pane("p3", "t2")])]);
    expect(raw()).toBeNull();
    expect(panels.of("local", pane("p3", "t2"))).toBeNull();
  });

  it("finds after a reload the panel of a pane that closed while the page was away", () => {
    const { panels: before, kept } = store();
    before.open("local", pane("p1"), file("a.md"), false);
    const { panels } = store(Object.fromEntries(kept));
    panels.observe([roster([pane("p2")])]);
    expect(names(panels, pane("p2"))).toEqual(["a.md"]);
  });

  it.each([
    ["a PC that is not connected", roster([pane("p2")], { state: "disconnected" })],
    ["a PC with no roster", { id: "local", state: "connected", snapshot: null } as Pick<Machine, "id" | "state" | "snapshot">],
    ["a roster of another herdr", roster([pane("p2")], {}, "L0")],
  ])("is left where it is by %s, which proves nothing", (_what, machine) => {
    const { panels } = store();
    panels.open("local", pane("p1"), file("a.md"), false);
    panels.observe([machine]);
    expect(names(panels)).toEqual(["a.md"]);
  });

  it("keeps the tab and terminal of its pane as the roster last showed them", () => {
    const { panels, record } = store();
    panels.open("local", pane("p1", "t1", ""), file("a.md"), false);
    expect(record()).toMatchObject({ tab_id: "t1", terminal_id: null });
    panels.observe([roster([pane("p1", "t5")])]);
    expect(record()).toMatchObject({ tab_id: "t5", terminal_id: "p1:term" });
  });
});

describe("subscribers", () => {
  it("hear every change, and a read after another window's write sees it", () => {
    const { panels, kept } = store();
    let heard = 0;
    const stop = panels.subscribe(() => { heard += 1; });
    panels.open("local", pane("p1"), file("a.md"), false);
    expect(heard).toBe(1);
    kept.set(KEY, JSON.stringify({ v: 1, tabs: [{ id: "x", kind: "file", path: "/r/other.md" }] }));
    expect(names(panels)).toEqual(["a.md"]);
    panels.invalidate();
    expect(heard).toBe(2);
    expect(names(panels)).toEqual(["/r/other.md"]);
    stop();
    panels.invalidate();
    expect(heard).toBe(2);
  });

  it("hear nothing of a PC none of whose panels was read", () => {
    const { panels } = store();
    let heard = 0;
    panels.subscribe(() => { heard += 1; });
    panels.invalidate();
    panels.of("other-pc", pane("p1"));
    panels.invalidate("local");
    expect(heard).toBe(0);
    panels.invalidate("other-pc");
    expect(heard).toBe(1);
  });
});
