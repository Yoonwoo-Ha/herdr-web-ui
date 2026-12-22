import { describe, expect, it } from "bun:test";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import type { HerdrPane, SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { readDiffLineDraft, readDiffTargetDraft, writeDiffLineDraft, writeDiffTargetDraft } from "./diffNoteDrafts.ts";
import { DocPanels, MAX_DOC_TABS, parseDocPanel, serializeDocPanel, type DiffDocument, type PanelDocument } from "./docPanels.ts";

const KEY = "ovis:pane-docs:p1";
const file = (path: string): PanelDocument => ({ kind: "file", path });
const web = (url: string): PanelDocument => ({ kind: "web", url });
/** what a tab shows, by its path or, for a page, its address */
const shownAs = (doc: PanelDocument): string => doc.kind === "web" ? doc.url : doc.path;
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

/** `edited`: the paths of the documents that hold text nobody saved. */
function store(seed: Record<string, string> = {}, generation: string | null = "L1", refused: readonly string[] = [], edited: ReadonlySet<string> = new Set(), ids = "tab") {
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
    newId: () => `${ids}${++made}`,
    unsaved: (_machineId, _paneId, doc) => edited.has(shownAs(doc)),
  });
  return { panels, kept, raw: (key = KEY) => kept.get(key) ?? null, record: (key = KEY) => JSON.parse(kept.get(key) ?? "null") as Record<string, unknown> | null };
}

const names = (panels: DocPanels, of: HerdrPane = pane("p1")): string[] => (panels.of("local", of)?.tabs ?? []).map((tab) => shownAs(tab.doc));
const front = (panels: DocPanels, of: HerdrPane = pane("p1")): string | undefined => {
  const panel = panels.of("local", of);
  const tab = panel?.tabs.find((candidate) => candidate.id === panel.active);
  return tab && shownAs(tab.doc);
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
    const newer = JSON.stringify({ v: 3, layout: { rows: [] } });
    const { panels, raw } = store({ [KEY]: newer });
    expect(panels.of("local", pane("p1"))).toBeNull();
    expect(panels.open("local", pane("p1"), file("/r/a.md"))).toBe(false);
    panels.close("local", pane("p1"));
    expect(raw()).toBe(newer);
  });

  it("reads back what it wrote, a diff's comparison included", () => {
    const { panels, raw } = store();
    const compared = diff("src/app.ts", { scope: "branch", base: "main", comparison: { repository_root: "/r", head_oid: "h", base_oid: "b", merge_base_oid: "m" }, oldPath: "src/old.ts" });
    panels.open("local", pane("p1"), compared);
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
  it("gives every document a tab of its own, in the order they were opened", () => {
    const { panels } = store();
    panels.open("local", pane("p1"), file("docs/a.md"));
    panels.open("local", pane("p1"), file("docs/b.md"));
    panels.open("local", pane("p1"), diff("src/app.ts"));
    expect(names(panels)).toEqual(["docs/a.md", "docs/b.md", "src/app.ts"]);
    expect(front(panels)).toBe("src/app.ts");
  });

  it("opens beside a tab an older Ovis kept for the next file, and leaves that tab its file", () => {
    const { panels, record } = store({ [KEY]: JSON.stringify({ v: 1, ratio: 0.5, active: "a", tabs: [{ id: "a", kind: "file", path: "docs/a.md", reused: true }] }) });
    panels.open("local", pane("p1"), file("docs/b.md"));
    expect(names(panels)).toEqual(["docs/a.md", "docs/b.md"]);
    expect(JSON.stringify(record())).not.toContain("reused");
  });

  it("brings a document it already holds to the front, at the line now asked for", () => {
    const { panels } = store();
    panels.open("local", pane("p1"), file("src/app.ts"));
    panels.open("local", pane("p1"), file("notes.txt"));
    panels.open("local", pane("p1"), file("src/app.ts:60"));
    expect(names(panels)).toEqual(["src/app.ts:60", "notes.txt"]);
    expect(front(panels)).toBe("src/app.ts:60");
  });

  it("drops the tab looked at longest ago past the most it holds", () => {
    const { panels } = store();
    for (let index = 0; index <= MAX_DOC_TABS; index++) panels.open("local", pane("p1"), file(`f${index}.md`));
    expect(names(panels)).toEqual(Array.from({ length: MAX_DOC_TABS }, (_, index) => `f${index + 1}.md`));
    panels.activate("local", pane("p1"), panels.of("local", pane("p1"))!.tabs[0]!.id);
    panels.open("local", pane("p1"), file("next.md"));
    expect(names(panels)).toEqual(["f1.md", ...Array.from({ length: MAX_DOC_TABS - 2 }, (_, index) => `f${index + 3}.md`), "next.md"]);
  });

  it("names the terminal a diff was opened from", () => {
    const { panels } = store();
    panels.open("local", pane("p1"), diff("src/app.ts"));
    expect(panels.of("local", pane("p1"))!.tabs[0]!.doc).toMatchObject({ kind: "diff", terminal: "p1:term" });
  });
});

describe("a tab with text nobody saved", () => {
  const eight = Array.from({ length: MAX_DOC_TABS }, (_, index) => `/r/f${index}.md`);
  const opened = (paths: readonly string[], edited: Set<string>, seed: Record<string, string> = {}) => {
    const kept = store(seed, "L1", [], edited);
    for (const path of paths) kept.panels.open("local", pane("p1"), file(path));
    return kept;
  };

  it("stays when a ninth file opens, and the one looked at longest ago without any goes", () => {
    const { panels } = opened(eight, new Set(["/r/f0.md"]));
    panels.open("local", pane("p1"), file("/r/ninth.md"));
    expect(names(panels)).toEqual(["/r/f0.md", ...eight.slice(2), "/r/ninth.md"]);
    expect(front(panels)).toBe("/r/ninth.md");
  });

  it("stays with every other one when all have some: the row grows, and only what has none goes from it", () => {
    const edited = new Set(eight);
    const { panels } = opened(eight, edited);
    panels.open("local", pane("p1"), file("/r/ninth.md"));
    expect(names(panels)).toEqual([...eight, "/r/ninth.md"]);
    panels.open("local", pane("p1"), diff("src/app.ts"));
    expect(names(panels)).toEqual([...eight, "src/app.ts"]);
    edited.delete("/r/f3.md");
    edited.delete("/r/f5.md");
    panels.open("local", pane("p1"), file("/r/tenth.md"));
    expect(names(panels)).toEqual([...eight.filter((path) => path !== "/r/f3.md" && path !== "/r/f5.md"), "src/app.ts", "/r/tenth.md"]);
  });

  it("keeps the order of looking and a row that grew over a reload", () => {
    const first = opened(eight, new Set());
    first.panels.activate("local", pane("p1"), first.panels.of("local", pane("p1"))!.tabs[0]!.id);
    const again = store({ [KEY]: first.raw()! });
    again.panels.open("local", pane("p1"), file("/r/ninth.md"));
    expect(names(again.panels)).toEqual(["/r/f0.md", ...eight.slice(2), "/r/ninth.md"]);

    const grown = opened([...eight, "/r/ninth.md"], new Set(eight));
    expect(names(store({ [KEY]: grown.raw()! }).panels)).toEqual([...eight, "/r/ninth.md"]);
  });

  it("goes by the row's order where an older Ovis kept no order of looking", () => {
    const tabs = eight.map((path, index) => ({ id: `t${index}`, kind: "file", path }));
    const { panels } = store({ [KEY]: JSON.stringify({ v: 1, ratio: 0.5, active: "t0", tabs }) });
    panels.open("local", pane("p1"), file("/r/ninth.md"));
    expect(names(panels)).toEqual(["/r/f0.md", ...eight.slice(2), "/r/ninth.md"]);
  });

  it("is a page's and a change's too: a page goes by when it was looked at, a change with a note being written stays", () => {
    const { panels } = opened([], new Set(["src/app.ts"]));
    panels.open("local", pane("p1"), diff("src/app.ts"));
    panels.open("local", pane("p1"), web("http://localhost:5173/app"));
    for (const path of eight.slice(1)) panels.open("local", pane("p1"), file(path));
    expect(names(panels)).toEqual(["src/app.ts", ...eight.slice(1)]);
  });

  it("stays when the documents of a pane that closed join its panel", () => {
    const { panels } = opened(eight.slice(0, 5), new Set(["/r/g0.md"]));
    for (let index = 0; index < 5; index++) panels.open("local", pane("p2"), file(`/r/g${index}.md`));
    panels.observe([roster([pane("p2")])]);
    expect(names(panels, pane("p2"))).toEqual(["/r/g0.md", "/r/g1.md", "/r/g2.md", "/r/g3.md", "/r/g4.md", "/r/f2.md", "/r/f3.md", "/r/f4.md"]);
  });

  it("keeps its file when the pane, in another folder since, opens the same name there", () => {
    const { panels } = opened(["src/app.ts"], new Set(["/r/src/app.ts"]));
    const of = () => panels.of("local", pane("p1"))!;
    panels.located("local", pane("p1"), of().active, "/r/src/app.ts");
    panels.open("local", pane("p1"), file("src/app.ts:60"));
    panels.open("local", pane("p1"), file("src/app.ts:61"));
    expect(names(panels)).toEqual(["/r/src/app.ts", "src/app.ts:61"]);
    panels.located("local", pane("p1"), of().active, "/other/src/app.ts");
    expect(names(panels)).toEqual(["/r/src/app.ts", "/other/src/app.ts:61"]);
  });

  it("is one tab again once the PC says the name asked for is the same file", () => {
    const { panels } = opened(["src/app.ts"], new Set(["/r/src/app.ts"]));
    const of = () => panels.of("local", pane("p1"))!;
    panels.located("local", pane("p1"), of().active, "/r/src/app.ts");
    panels.open("local", pane("p1"), file("notes.txt"));
    panels.open("local", pane("p1"), file("src/app.ts:60"));
    panels.located("local", pane("p1"), of().active, "/r/src/app.ts");
    expect(names(panels)).toEqual(["/r/src/app.ts", "notes.txt"]);
    expect(front(panels)).toBe("/r/src/app.ts");
  });

  it("comes back where it stood when another window opened a file over it, and not when that window closed it", () => {
    const { panels, kept, raw } = opened(eight, new Set(["/r/f0.md"]));
    const before = raw()!;
    const other = store({ [KEY]: before }, "L1", [], new Set(), "other");
    other.panels.open("local", pane("p1"), file("/r/ninth.md"));
    kept.set(KEY, other.raw()!);
    const heard: string[] = [];
    panels.onOutside((left) => { heard.push(...left.map((one) => shownAs(one.doc))); });
    panels.outside({ key: KEY, before, after: other.raw() });
    expect(names(panels)).toEqual([...eight, "/r/ninth.md"]);
    expect(front(panels)).toBe("/r/ninth.md");
    expect(heard).toEqual([]);

    const now = raw()!;
    const closer = store({ [KEY]: now });
    closer.panels.closeTab("local", pane("p1"), closer.panels.of("local", pane("p1"))!.tabs[0]!.id);
    kept.set(KEY, closer.raw()!);
    panels.outside({ key: KEY, before: now, after: closer.raw() });
    expect(names(panels)).toEqual([...eight.slice(1), "/r/ninth.md"]);
  });

  it("comes back into what the other window wrote last: a file opened or closed there since the write now told of stays so", () => {
    const { panels, kept, raw } = opened(eight, new Set(["/r/f0.md", "/r/f5.md"]));
    const before = raw()!;
    const other = store({ [KEY]: before }, "L1", [], new Set(), "other");
    other.panels.open("local", pane("p1"), file("/r/ninth.md"));
    const first = other.raw()!;
    other.panels.open("local", pane("p1"), file("/r/tenth.md"));
    const second = other.raw()!;
    other.panels.closeTab("local", pane("p1"), other.panels.of("local", pane("p1"))!.tabs.find((tab) => shownAs(tab.doc) === "/r/f5.md")!.id);
    kept.set(KEY, other.raw()!);
    const writes = [{ before, after: first }, { before: first, after: second }, { before: second, after: other.raw() }];
    for (const write of writes) panels.outside({ key: KEY, ...write });
    expect(names(panels)).toEqual(["/r/f0.md", "/r/f2.md", "/r/f3.md", "/r/f4.md", "/r/f6.md", "/r/f7.md", "/r/ninth.md", "/r/tenth.md"]);
    expect(front(panels)).toBe("/r/tenth.md");
  });
});

describe("a note being written on a diff", () => {
  const line = (at: number) => ({ side: "new" as const, line: at, kind: "addition" as const, oldLine: null, newLine: at, text: "x" });
  const on = (paneId: string, path: string) => ({ ...diff(path), machineId: "local", paneId });
  const write = (paneId: string, path: string, text: string, at = 4): void => {
    const writing = { line: line(at), quote: `${path}:${at}` };
    writeDiffLineDraft(on(paneId, path), writing, text);
    writeDiffTargetDraft(on(paneId, path), { writing, text, open: true });
  };
  /** Panels that ask the notes themselves, over storage two windows can share. */
  const window = (kept: Map<string, string>): DocPanels => new DocPanels({
    storage: { getItem: (key) => kept.get(key) ?? null, setItem: (key, value) => { kept.set(key, value); }, removeItem: (key) => { kept.delete(key); } },
    generation: () => "L1", storedKeys: () => [...kept.keys()],
  });
  /** Each test has a diff of its own: the notes live as long as the page. */
  const beside = (panels: DocPanels, path: string): void => {
    panels.open("local", pane("p1"), diff(path));
    panels.open("local", pane("p1"), file("/r/last.md"));
    for (let index = 0; index < MAX_DOC_TABS; index++) panels.open("local", pane("p2"), file(`/r/g${index}.md`));
  };

  const note = (paneId: string, path: string): string | undefined => readDiffTargetDraft(on(paneId, path))?.text;
  /** the diffs beside the pane: where the note of each is kept, and the terminal that alone may take it */
  const diffs = (panels: DocPanels, of: HerdrPane): (string | undefined)[][] => panels.of("local", of)!.tabs.flatMap(({ doc }) => doc.kind === "diff" ? [[doc.path, doc.origin, doc.terminal]] : []);

  it("stays under the pane it was written beside when that closes, and its diff goes into a full panel past a tab without text", () => {
    const panels = window(new Map());
    beside(panels, "closes.ts");
    write("p1", "closes.ts", "why this?");
    panels.observe([roster([pane("p2")])]);
    expect(diffs(panels, pane("p2"))).toEqual([["closes.ts", "p1", "p1:term"]]);
    expect(names(panels, pane("p2"))).toHaveLength(MAX_DOC_TABS);
    expect([note("p1", "closes.ts"), note("p2", "closes.ts")]).toEqual(["why this?", undefined]);
    // and on: the pane it stands beside closes too, after a reload
    panels.observe([roster([pane("p2"), pane("p3")])]);
    panels.observe([roster([pane("p3")])]);
    expect(diffs(panels, pane("p3"))).toEqual([["closes.ts", "p1", "p1:term"]]);
  });

  it("is never joined with the note another agent's pane has on the same diff: each keeps a tab of its own", () => {
    const panels = window(new Map());
    for (const path of ["same.ts", "plain.ts"]) for (const id of ["p1", "p2"]) panels.open("local", pane(id), diff(path));
    write("p1", "same.ts", "from p1");
    write("p2", "same.ts", "from p2");
    panels.observe([roster([pane("p2")])]);
    // the diff without a note is one tab, as a file both had is
    expect(diffs(panels, pane("p2"))).toEqual([["same.ts", undefined, "p2:term"], ["plain.ts", undefined, "p2:term"], ["same.ts", "p1", "p1:term"]]);
    expect([note("p1", "same.ts"), note("p2", "same.ts")]).toEqual(["from p1", "from p2"]);
  });

  it("is not taken over by the same diff opened anew beside the other pane, while its tab is there or after", () => {
    const panels = window(new Map());
    panels.open("local", pane("p1"), diff("anew.ts"));
    write("p1", "anew.ts", "why thirty?");
    panels.observe([roster([pane("p2")])]);
    const moved = panels.of("local", pane("p2"))!.active;
    panels.open("local", pane("p2"), diff("anew.ts"));
    expect(diffs(panels, pane("p2"))).toEqual([["anew.ts", "p1", "p1:term"], ["anew.ts", undefined, "p2:term"]]);
    panels.closeTab("local", pane("p2"), moved);
    panels.open("local", pane("p2"), diff("anew.ts"));
    expect(diffs(panels, pane("p2"))).toEqual([["anew.ts", undefined, "p2:term"]]);
    expect(note("p2", "anew.ts")).toBeUndefined();
  });

  it("stays where it is when a pane whose panel holds no diff, or that has none, closes or moves", () => {
    const panels = window(new Map());
    panels.open("local", pane("p1"), web("http://localhost:5173/"));
    write("p1", "popup.ts", "for agent A");
    write("p4", "popup.ts", "for agent D");
    panels.observe([roster([pane("p2")])]);
    panels.moved("local", "p4", "p9");
    expect(["p1", "p2", "p4", "p9"].map((id) => note(id, "popup.ts"))).toEqual(["for agent A", undefined, "for agent D", undefined]);
  });

  it("goes with a pane herdr moved under a new ID", () => {
    const panels = window(new Map());
    panels.open("local", pane("p1"), diff("moves.ts"));
    write("p1", "moves.ts", "why this?");
    panels.moved("local", "p1", "p9");
    expect(readDiffTargetDraft(on("p9", "moves.ts"))?.text).toBe("why this?");
  });

  it("goes with its terminal to the ID a roster shows it under", () => {
    const panels = window(new Map());
    panels.open("local", pane("p1"), diff("follows.ts"));
    write("p1", "follows.ts", "why this?");
    const now = pane("p7", "t4", "p1:term");
    panels.observe([roster([now, pane("p2")])]);
    expect(diffs(panels, now)).toEqual([["follows.ts", undefined, "p1:term"]]);
    expect([note("p7", "follows.ts"), note("p1", "follows.ts")]).toEqual(["why this?", undefined]);
    expect(readDiffLineDraft(on("p7", "follows.ts"), line(4))?.text).toBe("why this?");
  });

  it("stays in reach when another window, which knows nothing of it, moved the panel first", () => {
    const kept = new Map<string, string>();
    const panels = window(kept);
    beside(panels, "elsewhere.ts");
    const [was, had] = [kept.get("ovis:pane-docs:p1")!, kept.get("ovis:pane-docs:p2")!];
    window(kept).observe([roster([pane("p2")])]);
    write("p1", "elsewhere.ts", "why this?");
    panels.outside({ key: "ovis:pane-docs:p2", before: had, after: kept.get("ovis:pane-docs:p2")! });
    panels.outside({ key: KEY, before: was, after: null });
    panels.observe([roster([pane("p1"), pane("p2")])]);
    expect(names(panels, pane("p2"))).not.toContain("elsewhere.ts");
    panels.observe([roster([pane("p2")])]);
    expect(diffs(panels, pane("p2"))).toEqual([["elsewhere.ts", "p1", "p1:term"]]);
    expect(note("p1", "elsewhere.ts")).toBe("why this?");
  });
});

describe("a page among a pane's documents", () => {
  const PAGE = "http://localhost:5173/app";

  it("is kept by the address its PC knows it by, and read back", () => {
    const { panels, raw, record } = store();
    panels.open("local", pane("p1"), web(PAGE));
    expect((record()!["tabs"] as unknown[])[0]).toEqual({ id: "tab1", kind: "web", url: PAGE });
    const parsed = parseDocPanel(raw());
    expect(parsed.state === "ok" && parsed.panel.tabs[0]!.doc).toEqual({ kind: "web", url: PAGE });
  });

  it("is a site's page as well as a PC's own, by the address it is kept at", () => {
    const parsed = parseDocPanel(JSON.stringify({ v: 2, tabs: [{ id: "a", kind: "web", url: "https://example.com/", panel_id: "bp_site" }] }));
    expect(parsed.state === "ok" && parsed.panel.tabs[0]!.doc).toEqual({ kind: "web", url: "https://example.com/", panelId: "bp_site" });
  });

  it.each([
    ["no web address", "file:///etc/passwd"],
    ["an address with a sign-in in it", "http://me:secret@localhost:5173/"],
    ["no address", 5173],
  ])("is no document where a record names %s", (_what, url) => {
    expect(parseDocPanel(JSON.stringify({ v: 1, tabs: [{ id: "a", kind: "web", url }] }))).toEqual({ state: "none" });
  });

  it("takes a tab of its own, and comes to the front when asked for again", () => {
    const { panels } = store();
    panels.open("local", pane("p1"), file("docs/a.md"));
    panels.open("local", pane("p1"), web(PAGE));
    panels.open("local", pane("p1"), file("docs/b.md"));
    expect(names(panels)).toEqual(["docs/a.md", PAGE, "docs/b.md"]);
    expect(front(panels)).toBe("docs/b.md");
    panels.open("local", pane("p1"), web(PAGE));
    expect(names(panels)).toEqual(["docs/a.md", PAGE, "docs/b.md"]);
    expect(front(panels)).toBe(PAGE);
    panels.open("local", pane("p1"), web("http://localhost:5173/other"));
    expect(names(panels)).toEqual(["docs/a.md", PAGE, "docs/b.md", "http://localhost:5173/other"]);
  });

  it("is added beside a pane once, in front where the pane had no panel, and leaves what is in front there where it had the page", () => {
    const { panels } = store();
    expect(panels.add("local", pane("p1"), web(PAGE))).toBe(true);
    expect(front(panels)).toBe(PAGE);
    panels.open("local", pane("p1"), file("docs/a.md"));
    expect(panels.add("local", pane("p1"), web(PAGE))).toBe(true);
    expect(names(panels)).toEqual([PAGE, "docs/a.md"]);
    expect(front(panels)).toBe("docs/a.md");
  });

  it("is not added to a record a newer Ovis wrote", () => {
    const newer = JSON.stringify({ v: 3, layout: { rows: [] } });
    const { panels, raw } = store({ [KEY]: newer });
    expect(panels.add("local", pane("p1"), web(PAGE))).toBe(false);
    expect(raw()).toBe(newer);
  });

  it("is written in a record an Ovis from before pages takes for a newer one's, while a panel without a page stays one every Ovis reads", () => {
    const { panels, record } = store();
    panels.open("local", pane("p1"), file("docs/a.md"));
    expect(record()!["v"]).toBe(1);
    panels.open("local", pane("p1"), web(PAGE));
    expect(record()!["v"]).toBe(2);
    panels.closeTab("local", pane("p1"), panels.of("local", pane("p1"))!.tabs[1]!.id);
    expect(record()!["v"]).toBe(1);
  });

  it("is asked for in the window that opened it until the server is heard to keep it, and is known by that panel from then on, a reload included", () => {
    const { panels, raw, record } = store();
    panels.add("local", pane("p1"), web("http://localhost:3000/"));
    panels.open("local", pane("p1"), web(PAGE));
    expect(panels.asked("local", "p1", PAGE)).toBe(true);
    expect(panels.asked("local", "p1", "http://localhost:3000/")).toBe(false);
    panels.kept("local", "p1", "t1", PAGE, "bp_page");
    expect(panels.asked("local", "p1", PAGE)).toBe(false);
    expect((record()!["tabs"] as unknown[])[1]).toEqual({ id: "tab2", kind: "web", url: PAGE, panel_id: "bp_page" });
    const parsed = parseDocPanel(raw());
    expect(parsed.state === "ok" && parsed.panel.tabs[1]!.doc).toEqual({ kind: "web", url: PAGE, panelId: "bp_page" });
  });

  it("stays the panel it is when asked for again, and is asked for anew", () => {
    const { panels } = store();
    panels.open("local", pane("p1"), web(PAGE));
    panels.kept("local", "p1", "t1", PAGE, "bp_page");
    panels.open("local", pane("p1"), file("docs/a.md"));
    panels.open("local", pane("p1"), web(PAGE));
    expect(front(panels)).toBe(PAGE);
    expect(panels.of("local", pane("p1"))!.tabs[0]!.doc).toEqual({ kind: "web", url: PAGE, panelId: "bp_page" });
    expect(panels.asked("local", "p1", PAGE)).toBe(true);
  });

  it("is known by the server's panel in every panel of that tab that holds it, and in the asking pane's whichever tab its record names", () => {
    const { panels } = store();
    const known = (of: HerdrPane): string | undefined => {
      const doc = panels.of("local", of)?.tabs[0]?.doc;
      return doc?.kind === "web" ? doc.panelId : undefined;
    };
    panels.open("local", pane("p1"), web(PAGE));
    panels.open("local", pane("p2"), web(PAGE));
    panels.open("local", pane("p3", "t2"), web(PAGE));
    panels.open("local", pane("p4", "t7"), web(PAGE));
    panels.kept("local", "p4", "t1", PAGE, "bp_page");
    expect([known(pane("p1")), known(pane("p2")), known(pane("p3", "t2")), known(pane("p4", "t7"))]).toEqual(["bp_page", "bp_page", undefined, "bp_page"]);
    expect([panels.asked("local", "p1", PAGE), panels.asked("local", "p3", PAGE), panels.asked("local", "p4", PAGE)]).toEqual([false, true, false]);
  });

  it("added for the panel the server keeps, takes that panel where it stood with none, and stays the panel it is known by", () => {
    const { panels } = store();
    panels.open("local", pane("p1"), web(PAGE));
    expect(panels.add("local", pane("p1"), { kind: "web", url: PAGE, panelId: "bp_first" })).toBe(true);
    expect(panels.add("local", pane("p1"), { kind: "web", url: PAGE, panelId: "bp_other" })).toBe(true);
    expect(panels.of("local", pane("p1"))!.tabs.map((tab) => tab.doc)).toEqual([{ kind: "web", url: PAGE, panelId: "bp_first" }]);
  });

  it("leaves its pane's panel when the server keeps it no longer, with nobody told to let go of it", () => {
    const { panels, raw } = store();
    const left: string[] = [];
    panels.onLeft((_machineId, _from, doc) => { left.push(shownAs(doc)); });
    panels.add("local", pane("p1"), { kind: "web", url: PAGE, panelId: "bp_page" });
    panels.open("local", pane("p1"), file("docs/a.md"));
    panels.add("local", pane("p2"), { kind: "web", url: PAGE, panelId: "bp_page" });
    for (const found of panels.pages()) panels.dropped("local", found.paneId, found.id);
    expect(names(panels)).toEqual(["docs/a.md"]);
    expect(raw("ovis:pane-docs:p2")).toBeNull();
    expect(left).toEqual([]);
  });

  it("is found among the pages of every panel that was read, or that a reload left in storage, with the tab its pane was last seen in", () => {
    const { panels } = store({ "ovis:pane-docs:p2": JSON.stringify({ v: 2, tab_id: "t2", tabs: [{ id: "x", kind: "web", url: PAGE, panel_id: "bp_two" }, { id: "y", kind: "file", path: "a.md" }] }) });
    panels.open("local", pane("p1"), web("http://localhost:3000/"));
    const found = (): string[] => panels.pages().map((stands) => `${stands.paneId} ${stands.tabId} ${stands.doc.url} ${stands.doc.panelId} ${stands.asked}`);
    expect(found()).toEqual(["p1 t1 http://localhost:3000/ undefined true"]);
    panels.observe([roster([pane("p1"), pane("p2", "t2")])]);
    expect(found()).toEqual(["p1 t1 http://localhost:3000/ undefined true", `p2 t2 ${PAGE} bp_two false`]);
  });
});

describe("the documents an edit takes out of a panel", () => {
  const heard = (panels: DocPanels): string[] => {
    const left: string[] = [];
    panels.onLeft((machineId, from, doc) => { left.push(`${machineId} ${from.pane_id} ${from.tab_id} ${shownAs(doc)}`); });
    return left;
  };

  it("are told: a tab closed, one pushed out past the most, and each tab of a panel closed whole", () => {
    const { panels } = store();
    const left = heard(panels);
    panels.open("local", pane("p1"), web("http://localhost:5173/"));
    panels.open("local", pane("p1"), file("b.md"));
    expect(left).toEqual([]);
    panels.closeTab("local", pane("p1"), panels.of("local", pane("p1"))!.tabs[0]!.id);
    expect(left).toEqual(["local p1 t1 http://localhost:5173/"]);
    for (let index = 0; index < MAX_DOC_TABS; index++) panels.open("local", pane("p1"), file(`f${index}.md`));
    expect(left).toEqual(["local p1 t1 http://localhost:5173/", "local p1 t1 b.md"]);
    left.length = 0;
    panels.close("local", pane("p1"));
    expect(left).toEqual(Array.from({ length: MAX_DOC_TABS }, (_, index) => `local p1 t1 f${index}.md`));
  });

  it("names the tab its pane is in now, not the one the record last saw", () => {
    const { panels } = store();
    const left = heard(panels);
    panels.open("local", pane("p1"), web("http://localhost:5173/"));
    panels.close("local", pane("p1", "t7"));
    expect(left).toEqual(["local p1 t7 http://localhost:5173/"]);
  });

  it("are none where a document only stays, moves with its pane, or was taken out in another window", () => {
    const { panels, kept } = store();
    const left = heard(panels);
    panels.open("local", pane("p1"), web("http://localhost:5173/"));
    panels.open("local", pane("p1"), file("src/app.ts"));
    panels.open("local", pane("p1"), file("src/app.ts:60"));
    panels.located("local", pane("p1"), panels.of("local", pane("p1"))!.tabs[1]!.id, "/r/src/app.ts");
    panels.resize("local", pane("p1"), 0.3);
    panels.moved("local", "p1", "p9");
    panels.observe([roster([pane("p2"), pane("p3", "t2")])]);
    expect(names(panels, pane("p2"))).toEqual(["http://localhost:5173/", "/r/src/app.ts:60"]);
    kept.delete("ovis:pane-docs:p2");
    panels.outside();
    expect(panels.of("local", pane("p2"))).toBeNull();
    expect(left).toEqual([]);
  });

  it("leave the tab holding a document for as long as a panel beside another of its panes holds it", () => {
    const { panels } = store();
    const page = web("http://localhost:5173/");
    panels.open("local", pane("p1"), page);
    panels.open("local", pane("p2"), page);
    panels.open("local", pane("p3", "t2"), file("a.md"));
    expect(panels.holds("local", "t1", page)).toBe(true);
    expect(panels.holds("local", "t2", page)).toBe(false);
    expect(panels.holds("other-pc", "t1", page)).toBe(false);
    panels.close("local", pane("p1"));
    expect(panels.holds("local", "t1", page)).toBe(true);
    panels.close("local", pane("p2"));
    expect(panels.holds("local", "t1", page)).toBe(false);
  });

  it("are told to no one who stopped listening", () => {
    const { panels } = store();
    const left: string[] = [];
    const stop = panels.onLeft((_machineId, _from, doc) => { left.push(shownAs(doc)); });
    panels.open("local", pane("p1"), file("a.md"));
    stop();
    panels.close("local", pane("p1"));
    expect(left).toEqual([]);
  });
});

describe("closing", () => {
  it("puts the neighbour of the closed tab in front and takes the record away with the last tab", () => {
    const { panels, raw } = store();
    for (const name of ["a.md", "b.md", "c.md"]) panels.open("local", pane("p1"), file(name));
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
    panels.open("local", pane("p1"), file("docs/a.md#L6"));
    const tab = panels.of("local", pane("p1"))!.tabs[0]!.id;
    panels.located("local", pane("p1"), tab, "/r/docs/a.md");
    expect((record()!["tabs"] as unknown[])[0]).toEqual({ id: tab, kind: "file", path: "/r/docs/a.md#L6", from: "docs/a.md#L6" });
  });

  it("answers to the spelling it was first asked for by with the same tab, and asks for that spelling again: the pane's folder may have changed", () => {
    const { panels } = store();
    panels.open("local", pane("p1"), file("docs/a.md"));
    const tab = panels.of("local", pane("p1"))!.tabs[0]!.id;
    panels.located("local", pane("p1"), tab, "/r/docs/a.md");
    panels.open("local", pane("p1"), file("docs/a.md:12"));
    expect(panels.of("local", pane("p1"))!.tabs.map((held) => [held.id, held.doc])).toEqual([[tab, { kind: "file", path: "docs/a.md:12" }]]);
    panels.located("local", pane("p1"), tab, "/other/docs/a.md");
    expect(names(panels)).toEqual(["/other/docs/a.md:12"]);
  });

  it("keeps the full path, and the first spelling, when it is asked for by the full path again", () => {
    const { panels } = store();
    panels.open("local", pane("p1"), file("docs/a.md"));
    const tab = panels.of("local", pane("p1"))!.tabs[0]!.id;
    panels.located("local", pane("p1"), tab, "/r/docs/a.md");
    panels.open("local", pane("p1"), file("/r/docs/a.md#L3"));
    expect(panels.of("local", pane("p1"))!.tabs.map((held) => [held.id, held.doc])).toEqual([[tab, { kind: "file", path: "/r/docs/a.md#L3", from: "docs/a.md" }]]);
  });
});

describe("a panel and the pane it stands beside", () => {
  it("is not drawn beside another terminal that was given the pane's ID", () => {
    const { panels } = store();
    panels.open("local", pane("p1"), file("a.md"));
    expect(panels.of("local", pane("p1", "t1", "other:term"))).toBeNull();
    expect(panels.of("local", pane("p1", "t1", ""))).not.toBeNull();
  });

  it("goes with a pane herdr moved under a new ID", () => {
    const { panels, raw } = store();
    panels.open("local", pane("p1"), file("a.md"));
    panels.moved("local", "p1", "p9");
    expect(raw()).toBeNull();
    expect(names(panels, pane("p9", "t1", "p1:term"))).toEqual(["a.md"]);
  });

  it("follows its terminal to the ID a roster shows it under", () => {
    const { panels } = store();
    panels.open("local", pane("p1"), file("a.md"));
    panels.observe([roster([pane("p7", "t4", "p1:term"), pane("p2")])]);
    expect(names(panels, pane("p7", "t4", "p1:term"))).toEqual(["a.md"]);
    expect(panels.of("local", pane("p2"))).toBeNull();
  });

  it("moves beside another pane of its tab when its pane closes, joining the documents already there", () => {
    const { panels } = store();
    panels.open("local", pane("p1"), file("a.md"));
    panels.open("local", pane("p1"), file("shared.md"));
    panels.open("local", pane("p2"), file("shared.md"));
    panels.observe([roster([pane("p2"), pane("p3", "t2")])]);
    expect(names(panels, pane("p2"))).toEqual(["shared.md", "a.md"]);
    expect(panels.of("local", pane("p3", "t2"))).toBeNull();
  });

  it("leaves the record where it was when storage refuses the one it would move to", () => {
    const moved = store({}, "L1", ["ovis:pane-docs:p9"]);
    moved.panels.open("local", pane("p1"), file("a.md"));
    moved.panels.moved("local", "p1", "p9");
    expect(moved.record("ovis:pane-docs:p1")).not.toBeNull();

    const closed = store({}, "L1", ["ovis:pane-docs:p2"]);
    closed.panels.open("local", pane("p1"), file("a.md"));
    closed.panels.observe([roster([pane("p2")])]);
    expect(closed.record("ovis:pane-docs:p1")).not.toBeNull();
    expect(names(closed.panels, pane("p2"))).toEqual(["a.md"]);
  });

  it("goes when the last pane of its tab closes", () => {
    const { panels, raw } = store();
    panels.open("local", pane("p1"), file("a.md"));
    panels.observe([roster([pane("p3", "t2")])]);
    expect(raw()).toBeNull();
    expect(panels.of("local", pane("p3", "t2"))).toBeNull();
  });

  it("finds after a reload the panel of a pane that closed while the page was away", () => {
    const { panels: before, kept } = store();
    before.open("local", pane("p1"), file("a.md"));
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
    panels.open("local", pane("p1"), file("a.md"));
    panels.observe([machine]);
    expect(names(panels)).toEqual(["a.md"]);
  });

  it("keeps the tab and terminal of its pane as the roster last showed them", () => {
    const { panels, record } = store();
    panels.open("local", pane("p1", "t1", ""), file("a.md"));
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
    panels.open("local", pane("p1"), file("a.md"));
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

  it("draw what another window wrote at once, and those who keep something beside the panels are told what the write closed", () => {
    const { panels, kept } = store();
    let drawn = 0;
    const told: string[][] = [];
    panels.subscribe(() => { drawn += 1; });
    const stop = panels.onOutside((left) => { told.push(left.map((gone) => `${gone.machineId} ${gone.paneId} ${gone.tabId} ${shownAs(gone.doc)}`)); });
    panels.open("local", pane("p1"), web("http://localhost:5173/"));
    panels.open("local", pane("p1"), file("a.md"));
    const before = kept.get(KEY)!;
    const after = JSON.stringify({ v: 1, tab_id: "t1", tabs: [{ id: "x", kind: "file", path: "a.md" }, { id: "y", kind: "file", path: "b.md" }] });
    kept.set(KEY, after);
    panels.outside({ key: KEY, before, after });
    expect(drawn).toBe(3);
    expect(told).toEqual([["local p1 t1 http://localhost:5173/"]]);
    expect(names(panels)).toEqual(["a.md", "b.md"]);

    kept.delete(KEY);
    panels.outside({ key: KEY, before: after, after: null });
    expect(told[1]).toEqual(["local p1 t1 a.md", "local p1 t1 b.md"]);
    stop();
    panels.outside();
    expect(told).toHaveLength(2);
  });

  it.each([
    ["a write that only adds a document", JSON.stringify({ v: 1, tab_id: "t1", tabs: [{ id: "a", kind: "web", url: "http://localhost:5173/" }] }), JSON.stringify({ v: 1, tab_id: "t1", tabs: [{ id: "a", kind: "web", url: "http://localhost:5173/" }, { id: "b", kind: "file", path: "a.md" }] })],
    ["a record that was not there before", null, JSON.stringify({ v: 1, tab_id: "t1", tabs: [{ id: "a", kind: "web", url: "http://localhost:5173/" }] })],
    ["a record a newer Ovis wrote over it", JSON.stringify({ v: 1, tab_id: "t1", tabs: [{ id: "a", kind: "web", url: "http://localhost:5173/" }] }), JSON.stringify({ v: 3, layout: {} })],
    ["a record that names no tab for its pane", JSON.stringify({ v: 1, tabs: [{ id: "a", kind: "web", url: "http://localhost:5173/" }] }), null],
  ])("are told of no closed document by %s", (_what, before, after) => {
    const { panels, kept } = store();
    const told: number[] = [];
    panels.onOutside((left) => { told.push(left.length); });
    if (after !== null) kept.set(KEY, after);
    panels.outside({ key: KEY, before, after });
    panels.outside({ key: "ovis:settings", before: "{}", after: null });
    expect(told).toEqual([0, 0]);
  });

  it("are not told of a document another window closed beside one pane while a panel beside another pane of that tab holds it", () => {
    const { panels, kept } = store();
    const told: string[] = [];
    panels.onOutside((left) => { told.push(...left.map((gone) => `${gone.paneId} ${shownAs(gone.doc)}`)); });
    const page = web("http://localhost:5173/");
    panels.open("local", pane("p1"), page);
    panels.open("local", pane("p2"), page);
    const before = kept.get(KEY)!;
    kept.delete(KEY);
    panels.outside({ key: KEY, before, after: null });
    expect(told).toEqual([]);
    const other = kept.get("ovis:pane-docs:p2")!;
    kept.delete("ovis:pane-docs:p2");
    panels.outside({ key: "ovis:pane-docs:p2", before: other, after: null });
    expect(told).toEqual(["p2 http://localhost:5173/"]);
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
