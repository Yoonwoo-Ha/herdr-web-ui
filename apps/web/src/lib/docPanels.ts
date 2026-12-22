/**
 * The documents a pane shows beside it, inside its tab's layout: files, repository diffs and pages the pane's PC
 * serves on its localhost, as the tabs of one panel that stands right of the pane (Settings > Chat > Open files >
 * Beside the pane). The panel is this browser's own, as the pane's lens is: it is kept under the pane's ID behind the
 * herdr fence (lib/paneLifetime.ts), so it comes back after a reload or a reconnect and goes with the herdr that gave
 * the ID out. It holds no terminal and starts none: closing it, or its pane closing, ends nothing in the other.
 *
 * The record is versioned: one a newer Ovis wrote is neither drawn nor written over. A record that holds a page is
 * written as version 2, which an Ovis from before a page was a document reads as a newer one's: it knows no such tab,
 * and its next write would take the page out for every window of this browser.
 *
 * A panel holds MAX_DOC_TABS tabs. One more takes out the tab looked at longest ago, never one with text nobody saved
 * (`unsaved`): where every tab has some, the row grows. `seen`, the order of looking, is a help alone: an Ovis that
 * does not know it leaves it out of what it writes, and the row's own order then stands for it.
 */
import { browserPanelUrl } from "../../../../packages/protocol/browser-panel.ts";
import { paneStorageId, type Machine } from "../../../../packages/protocol/machines.ts";
import type { HerdrPane, RepoBranchComparison, RepoDiffScope } from "../../../../packages/protocol/protocol.ts";
import { carryDiffNotes, hasDiffNote } from "./diffNoteDrafts.ts";
import { hasDraft } from "./fileDrafts.ts";
import { fileLineTarget } from "./filePaths.ts";
import { PANE_DOCS_PREFIX, paneLifetimes, paneStateKey } from "./paneLifetime.ts";
import { REPO_DIFF_SCOPES } from "./repoDiff.ts";

/** The newest record this release reads, and what it writes a panel that holds a page as. */
export const DOC_PANEL_VERSION = 2;
/** What a panel without a page is written as: every release reads it. */
const PAGELESS_VERSION = 1;
export const MAX_DOC_TABS = 8;
export const MIN_DOC_RATIO = 0.2;
export const MAX_DOC_RATIO = 0.8;
export const DOC_RATIO_STEP = 0.05;
const DEFAULT_RATIO = 0.5;

/** `from`: the spelling it was first asked for by, once the PC named the file by its full path. */
export interface FileDocument { kind: "file"; path: string; from?: string }
/**
 * `terminal`: the terminal of the pane it was opened from, the only one that takes its line notes. `origin`: that pane's
 * ID, once it closed and the diff went beside another: its notes are still kept under it and go to no other agent.
 */
export interface DiffDocument {
  kind: "diff";
  directory: string | null;
  scope: RepoDiffScope;
  base: string | null;
  head: string | null;
  comparison: RepoBranchComparison | null;
  path: string;
  oldPath: string | null;
  terminal?: string;
  origin?: string;
}
/**
 * A page the pane's own PC serves on its localhost, or any page a paired PC's own Ovis keeps beside that pane
 * (lib/browserPanels.ts), by the address that PC knows it by (`pageAddress`, lib/webPanel.ts).
 * Where it stands is this browser's to keep, as for every document; that the pane's tab holds the page is the server's
 * (packages/protocol/browser-panel.ts). `panelId` is the panel the server keeps it as, once it does: the page stands
 * here for as long as the server keeps that panel, and a window with no record of it places it from what the server
 * keeps (lib/useBrowserPanel.ts).
 */
export interface WebDocument { kind: "web"; url: string; panelId?: string }
export type PanelDocument = FileDocument | DiffDocument | WebDocument;

export interface DocTab { id: string; doc: PanelDocument }

/** Kept only while it has a tab: closing the last one leaves no panel and no record. */
export interface DocPanel {
  tabs: readonly DocTab[];
  active: string;
  /** the tabs that were in front, by id, the last one last */
  seen: readonly string[];
  /** the pane's share of the cell the two stand in */
  ratio: number;
  /** the tab and terminal of the pane it stands beside, as last seen in a roster */
  tabId: string | null;
  terminalId: string | null;
}

export type ParsedDocPanel = { state: "none" } | { state: "newer" } | { state: "ok"; panel: DocPanel };

/** One pane's record as another window wrote it: what the browser's `storage` event says of the write. */
export interface OutsideWrite { key: string; before: string | null; after: string | null }
/** A document another window took out of the panel beside `paneId`, which no panel of that pane's tab holds any more. */
export interface LeftDocument { machineId: string; paneId: string; tabId: string; doc: PanelDocument }
/**
 * A page a pane's panel holds: the tab it is (`id`), the tab its record last saw the pane in, and whether this window
 * asked for it and has not heard the server keep it since (`open`, `kept`).
 */
export interface PlacedPage { machineId: string; paneId: string; tabId: string | null; id: string; doc: WebDocument; asked: boolean }

type Anchor = Pick<HerdrPane, "pane_id" | "tab_id" | "terminal_id">;

const NONE: ParsedDocPanel = Object.freeze({ state: "none" });
const NEWER: ParsedDocPanel = Object.freeze({ state: "newer" });

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const textOrNull = (value: unknown): string | null | undefined => value === null ? null : typeof value === "string" ? value : undefined;

export const clampDocRatio = (ratio: number): number => Math.round(Math.min(MAX_DOC_RATIO, Math.max(MIN_DOC_RATIO, ratio)) * 1000) / 1000;

function comparisonOf(value: unknown): RepoBranchComparison | null | undefined {
  if (value === null || value === undefined) return null;
  if (!isRecord(value)) return undefined;
  const { repository_root: root, head_oid: head, base_oid: base, merge_base_oid: merge } = value;
  if (typeof root !== "string" || typeof head !== "string" || typeof base !== "string" || typeof merge !== "string") return undefined;
  return { repository_root: root, head_oid: head, base_oid: base, merge_base_oid: merge };
}

function documentOf(record: Record<string, unknown>): PanelDocument | null {
  if (record["kind"] === "file") {
    const path = record["path"];
    if (typeof path !== "string" || path === "") return null;
    return { kind: "file", path, ...(typeof record["from"] === "string" && record["from"] !== "" ? { from: record["from"] } : {}) };
  }
  if (record["kind"] === "web") {
    const url = typeof record["url"] === "string" ? browserPanelUrl(record["url"]) : null;
    const panelId = record["panel_id"];
    return url === null ? null : { kind: "web", url, ...(typeof panelId === "string" && panelId !== "" ? { panelId } : {}) };
  }
  if (record["kind"] !== "diff") return null;
  const scope = REPO_DIFF_SCOPES.find((known) => known === record["scope"]);
  const path = record["path"];
  const directory = textOrNull(record["directory"]), base = textOrNull(record["base"]), head = textOrNull(record["head"]), oldPath = textOrNull(record["old_path"]);
  const comparison = comparisonOf(record["comparison"]);
  if (scope === undefined || typeof path !== "string" || path === "" || directory === undefined || base === undefined || head === undefined || oldPath === undefined || comparison === undefined) return null;
  return { kind: "diff", directory, scope, base, head, comparison, path, oldPath, ...(typeof record["terminal"] === "string" && record["terminal"] !== "" ? { terminal: record["terminal"] } : {}), ...(typeof record["origin"] === "string" && record["origin"] !== "" ? { origin: record["origin"] } : {}) };
}

export function parseDocPanel(raw: string | null): ParsedDocPanel {
  if (raw === null) return NONE;
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return NONE; }
  if (!isRecord(value) || typeof value["v"] !== "number" || value["v"] < 1) return NONE;
  if (value["v"] > DOC_PANEL_VERSION) return NEWER;
  const tabs: DocTab[] = [];
  const ids = new Set<string>();
  for (const entry of Array.isArray(value["tabs"]) ? value["tabs"] : []) {
    if (!isRecord(entry) || typeof entry["id"] !== "string" || entry["id"] === "" || ids.has(entry["id"])) continue;
    const doc = documentOf(entry);
    if (doc === null) continue;
    ids.add(entry["id"]);
    tabs.push({ id: entry["id"], doc });
  }
  const first = tabs[0];
  if (first === undefined) return NONE;
  const active = tabs.find((tab) => tab.id === value["active"])?.id ?? first.id;
  const ratio = typeof value["ratio"] === "number" && Number.isFinite(value["ratio"]) ? clampDocRatio(value["ratio"]) : DEFAULT_RATIO;
  const seen = (Array.isArray(value["seen"]) ? value["seen"] : []).filter((id): id is string => typeof id === "string" && ids.has(id) && id !== active);
  return { state: "ok", panel: {
    tabs, active, ratio, seen: [...new Set(seen), active],
    tabId: typeof value["tab_id"] === "string" ? value["tab_id"] : null,
    terminalId: typeof value["terminal_id"] === "string" && value["terminal_id"] !== "" ? value["terminal_id"] : null,
  } };
}

function tabRecord(tab: DocTab): Record<string, unknown> {
  const { doc } = tab;
  const own = doc.kind === "file"
    ? { kind: doc.kind, path: doc.path, ...(doc.from === undefined ? {} : { from: doc.from }) }
    : doc.kind === "web" ? { kind: doc.kind, url: doc.url, ...(doc.panelId === undefined ? {} : { panel_id: doc.panelId }) }
    : { kind: doc.kind, directory: doc.directory, scope: doc.scope, base: doc.base, head: doc.head, comparison: doc.comparison, path: doc.path, old_path: doc.oldPath, ...(doc.terminal === undefined ? {} : { terminal: doc.terminal }), ...(doc.origin === undefined ? {} : { origin: doc.origin }) };
  return { id: tab.id, ...own };
}

export function serializeDocPanel(panel: DocPanel): string {
  const v = panel.tabs.some((tab) => tab.doc.kind === "web") ? DOC_PANEL_VERSION : PAGELESS_VERSION;
  return JSON.stringify({ v, ratio: panel.ratio, active: panel.active, seen: panel.seen, tab_id: panel.tabId, terminal_id: panel.terminalId, tabs: panel.tabs.map(tabRecord) });
}

const stem = (path: string): string => fileLineTarget(path).path;
const lineOf = (path: string): string => path.slice(stem(path).length);

const sameChange = (open: PanelDocument, asked: PanelDocument): boolean =>
  open.kind === "diff" && asked.kind === "diff" && open.scope === asked.scope && open.base === asked.base && open.head === asked.head && open.directory === asked.directory && open.path === asked.path;

/** Whether two tabs would show the same document: one file whatever line it is asked at, one comparison of one path with the notes of one pane, one page whichever panel the server keeps it as. */
export function sameDocument(open: PanelDocument, asked: PanelDocument): boolean {
  if (open.kind === "file") return asked.kind === "file" && (stem(open.path) === stem(asked.path) || (open.from !== undefined && stem(open.from) === stem(asked.path)));
  if (open.kind === "web") return asked.kind === "web" && open.url === asked.url;
  return asked.kind === "diff" && open.origin === asked.origin && sameChange(open, asked);
}

/** Whether a tab holds text nobody saved. */
type Unsaved = (doc: PanelDocument) => boolean;

/** The panel with that tab in front, the one looked at last. */
const inFront = (panel: DocPanel, id: string): DocPanel => ({ ...panel, active: id, seen: [...panel.seen.filter((other) => other !== id), id] });

/** The panel at MAX_DOC_TABS tabs, or as near to it as the tabs in front and with unsaved text allow. */
function trimmed(panel: DocPanel, unsaved: Unsaved): DocPanel {
  if (panel.tabs.length <= MAX_DOC_TABS) return panel;
  const goes = new Set(panel.tabs
    .filter((tab) => tab.id !== panel.active && !unsaved(tab.doc))
    .sort((one, other) => panel.seen.indexOf(one.id) - panel.seen.indexOf(other.id))
    .slice(0, panel.tabs.length - MAX_DOC_TABS)
    .map((tab) => tab.id));
  return { ...panel, tabs: panel.tabs.filter((tab) => !goes.has(tab.id)), seen: panel.seen.filter((id) => !goes.has(id)) };
}

/**
 * The panel with `doc` open and in front. A document it already holds comes to the front, at the line now asked for;
 * a page it holds stays the panel the server keeps it as, and a file with unsaved text stays as its editor shows it.
 * Any other takes a tab of its own, and may push one out (`trimmed`).
 *
 * A file found only by the spelling its tab was first asked for by keeps that tab but is asked for again: the pane's
 * folder may have changed since, and the same spelling may name another file there. A tab with unsaved text is not
 * asked again for that: the file takes a tab of its own, which goes if the PC says it is the same one (`withLocated`).
 */
export function withDocument(panel: DocPanel | null, doc: PanelDocument, anchor: Anchor, newId: () => string, unsaved: Unsaved): DocPanel {
  const current: DocPanel = panel ?? { tabs: [], active: "", seen: [], ratio: DEFAULT_RATIO, tabId: anchor.tab_id, terminalId: anchor.terminal_id || null };
  const named = (tab: DocTab): boolean => tab.doc.kind === "file" && doc.kind === "file" && stem(tab.doc.path) === stem(doc.path);
  const open = current.tabs.find(named) ?? current.tabs.find((tab) => sameDocument(tab.doc, doc) && !(tab.doc.kind === "file" && unsaved(tab.doc)));
  if (open) {
    const shown: PanelDocument = open.doc.kind === "web" || (open.doc.kind === "file" && unsaved(open.doc)) ? open.doc
      : open.doc.kind === "file" && doc.kind === "file" && named(open) ? { ...open.doc, path: `${stem(open.doc.path)}${lineOf(doc.path)}` } : doc;
    return inFront({ ...current, tabs: current.tabs.map((tab) => tab === open ? { ...tab, doc: shown } : tab) }, open.id);
  }
  const made: DocTab = { id: newId(), doc };
  return trimmed(inFront({ ...current, tabs: [...current.tabs, made] }, made.id), unsaved);
}

/** The panel without the tab, its neighbour in front when the closed one was; null once that was the last tab. */
export function withoutTab(panel: DocPanel, tabId: string): DocPanel | null {
  const at = panel.tabs.findIndex((tab) => tab.id === tabId);
  if (at < 0) return panel;
  const tabs = panel.tabs.filter((tab) => tab.id !== tabId);
  if (tabs.length === 0) return null;
  const left = { ...panel, tabs, seen: panel.seen.filter((id) => id !== tabId) };
  return panel.active === tabId ? inFront(left, (tabs[at] ?? tabs[at - 1])?.id ?? "") : left;
}

/**
 * The tab's file under the full path the PC named it by, at the line it was asked at; `from` keeps the first spelling.
 * A file another tab with unsaved text shows already is that tab's, which takes this one's place in front.
 */
export function withLocated(panel: DocPanel, tabId: string, located: string, unsaved: Unsaved): DocPanel {
  const tab = panel.tabs.find((candidate) => candidate.id === tabId);
  if (!tab || tab.doc.kind !== "file" || located === "" || stem(tab.doc.path) === located) return panel;
  const same = panel.tabs.find((candidate) => candidate.doc.kind === "file" && stem(candidate.doc.path) === located && unsaved(candidate.doc));
  if (same) return withoutTab(panel.active === tabId ? inFront(panel, same.id) : panel, tabId) ?? panel;
  const doc: FileDocument = { kind: "file", path: `${located}${lineOf(tab.doc.path)}`, from: tab.doc.from ?? tab.doc.path };
  return { ...panel, tabs: panel.tabs.map((candidate) => candidate === tab ? { ...tab, doc } : candidate) };
}

/** The panel of a pane that closed, for beside another: its diffs keep the ID their notes are under. */
const leaving = (panel: DocPanel, paneId: string): DocPanel => ({ ...panel, tabs: panel.tabs.map((tab) => tab.doc.kind === "diff" ? { ...tab, doc: { ...tab.doc, origin: tab.doc.origin ?? paneId } } : tab) });

/** `from` joined to the panel its heir has already: a document both hold stays once, as the heir has it, but for a diff with a note of its own. */
function merged(into: DocPanel | null, from: DocPanel, anchor: Anchor, unsaved: Unsaved): DocPanel {
  if (into === null) return { ...from, tabId: anchor.tab_id, terminalId: anchor.terminal_id || null };
  const added = from.tabs.filter((tab) => !into.tabs.some((held) => sameDocument(held.doc, tab.doc) || (sameChange(held.doc, tab.doc) && !unsaved(tab.doc))));
  const joined = new Set(added.map((tab) => tab.id));
  return trimmed({ ...into, tabs: [...into.tabs, ...added], seen: [...from.seen.filter((id) => joined.has(id)), ...into.seen] }, unsaved);
}

type KeyStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export interface DocPanelsOptions {
  storage?: KeyStorage;
  generation?: (machineId: string) => string | null | undefined;
  storedKeys?: () => string[];
  newId?: () => string;
  /** whether the document holds text typed beside that pane which nobody saved */
  unsaved?: (machineId: string, paneId: string, doc: PanelDocument) => boolean;
}

/** What the file editor and a diff's note say of their own text; a page's PC says nothing of what stands in it. */
function unsavedText(machineId: string, paneId: string, doc: PanelDocument): boolean {
  if (doc.kind === "file") return hasDraft(machineId, stem(doc.path));
  return doc.kind === "diff" && hasDiffNote({ ...doc, machineId, paneId: doc.origin ?? paneId });
}

function localKeys(): string[] {
  const keys: string[] = [];
  try {
    const storage = window.localStorage;
    for (let index = 0; index < storage.length; index++) {
      const key = storage.key(index);
      if (key !== null) keys.push(key);
    }
  } catch {}
  return keys;
}

export class DocPanels {
  private readonly storage: KeyStorage;
  private readonly generation: (machineId: string) => string | null | undefined;
  private readonly storedKeys: () => string[];
  private readonly newId: () => string;
  private readonly unsaved: NonNullable<DocPanelsOptions["unsaved"]>;
  private readonly cache = new Map<string, { raw: string | null; parsed: ParsedDocPanel }>();
  private readonly held = new Map<string, Set<string>>();
  private readonly scanned = new Map<string, string | null>();
  private readonly listeners = new Set<() => void>();
  private readonly leavers = new Set<(machineId: string, pane: Anchor, doc: PanelDocument) => void>();
  private readonly outsiders = new Set<(left: readonly LeftDocument[]) => void>();
  /** the tabs of the pages opened in this window (`open`) that the server was not yet heard to keep (`kept`) */
  private readonly wanted = new Set<string>();
  /** the panels another window took away that held text typed in this one (`miss`), by the key each stood under */
  private readonly missed = new Map<string, DocPanel>();
  private version = 0;

  constructor({ storage = paneLifetimes.paneStorage, generation = (machineId) => paneLifetimes.generation(machineId), storedKeys = localKeys, newId = () => crypto.randomUUID(), unsaved = unsavedText }: DocPanelsOptions = {}) {
    this.storage = storage;
    this.generation = generation;
    this.storedKeys = storedKeys;
    this.newId = newId;
    this.unsaved = unsaved;
  }

  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  snapshot = (): number => this.version;

  /**
   * Hears of each document an edit made in this window took out of a pane's panel: one closed, or one another document
   * pushed out. A panel that went with its pane or its herdr, or that another window changed, takes none out.
   */
  onLeft = (listener: (machineId: string, pane: Anchor, doc: PanelDocument) => void): (() => void) => { this.leavers.add(listener); return () => { this.leavers.delete(listener); }; };

  /**
   * Hears of a write another window made to a panel, once what is kept was read again for it (`outside`), with the
   * documents that write took out of a tab's panels.
   */
  onOutside = (listener: (left: readonly LeftDocument[]) => void): (() => void) => { this.outsiders.add(listener); return () => { this.outsiders.delete(listener); }; };

  /**
   * Another window of this browser wrote a panel, as the browser's `storage` event says: what is kept is read again,
   * so this window draws it at once, and whoever keeps something beside the panels is told what that write closed.
   * A write of which the event says nothing more (the storage was cleared) names no document. That window knows
   * nothing of the text typed in this one: a tab of such text that made room there comes back where it stood.
   */
  outside = (write?: OutsideWrite): void => {
    this.invalidate();
    if (write !== undefined) { this.restore(write); this.miss(write); }
    const left = write === undefined ? [] : this.leftBy(write);
    for (const listener of [...this.outsiders]) listener(left);
  };

  private restore({ key, before, after }: OutsideWrite): void {
    const owner = paneStateKey(key), was = parseDocPanel(before), now = parseDocPanel(after);
    if (owner === null || was.state !== "ok" || now.state !== "ok") return;
    // only a write that brought a tab made room for it; one that took a tab away alone is a person's close
    if (now.panel.tabs.every((tab) => was.panel.tabs.some((held) => held.id === tab.id))) return;
    // that window may have written again since: the tab goes back into what stands there now
    const here = this.load(owner.machineId, owner.paneId);
    if (here.state !== "ok") return;
    const tabs = [...here.panel.tabs];
    was.panel.tabs.forEach((tab, at) => {
      if (![...now.panel.tabs, ...tabs].some((held) => sameDocument(held.doc, tab.doc)) && this.unsaved(owner.machineId, owner.paneId, tab.doc)) tabs.splice(at, 0, tab);
    });
    if (tabs.length > here.panel.tabs.length) this.store(owner.machineId, owner.paneId, { ...here.panel, tabs });
  }

  /**
   * Another window took a panel away, maybe because its pane closed and its documents went beside another. That window
   * knows nothing of the text typed on them in this one: the next roster without the pane says where it goes (`observe`).
   */
  private miss({ key, before, after }: OutsideWrite): void {
    const owner = paneStateKey(key), was = parseDocPanel(before);
    if (owner === null || was.state !== "ok" || parseDocPanel(after).state !== "none") return;
    if (!was.panel.tabs.some((tab) => this.unsaved(owner.machineId, owner.paneId, tab.doc))) return;
    this.missed.set(this.key(owner.machineId, owner.paneId), was.panel);
    this.hold(owner.machineId, owner.paneId);
  }

  private leftBy({ key, before, after }: OutsideWrite): LeftDocument[] {
    const owner = paneStateKey(key);
    if (owner === null) return [];
    const now = parseDocPanel(after);
    if (now.state === "ok") this.hold(owner.machineId, owner.paneId);
    const was = parseDocPanel(before);
    if (was.state !== "ok" || now.state === "newer") return [];
    const { tabId } = was.panel;
    if (tabId === null) return [];
    const kept = now.state === "ok" ? now.panel.tabs : [];
    return was.panel.tabs
      .filter((tab) => !kept.some((held) => sameDocument(held.doc, tab.doc)) && !this.holds(owner.machineId, tabId, tab.doc))
      .map((tab) => ({ machineId: owner.machineId, paneId: owner.paneId, tabId, doc: tab.doc }));
  }

  /**
   * What is kept may read differently now: a PC's herdr was replaced or proven (lib/paneLifetime.ts), or another window
   * wrote. Subscribers hear of it only where a panel was read, so a page that draws none is not drawn again.
   */
  invalidate = (machineId?: string): void => {
    const read = this.cache.size;
    if (machineId === undefined) this.cache.clear();
    else {
      for (const key of [...this.cache.keys()]) if (paneStateKey(key)?.machineId === machineId) this.cache.delete(key);
      // another herdr gives the same IDs to other panes
      for (const key of [...this.missed.keys()]) if (paneStateKey(key)?.machineId === machineId) this.missed.delete(key);
    }
    if (this.cache.size !== read) this.changed();
  };

  private changed(): void {
    this.version += 1;
    for (const listener of [...this.listeners]) listener();
  }

  private key(machineId: string, paneId: string): string {
    return `${PANE_DOCS_PREFIX}${paneStorageId(machineId, paneId)}`;
  }

  private load(machineId: string, paneId: string): ParsedDocPanel {
    const key = this.key(machineId, paneId);
    const hit = this.cache.get(key);
    if (hit !== undefined) return hit.parsed;
    let raw: string | null = null;
    try { raw = this.storage.getItem(key); } catch {}
    const parsed = parseDocPanel(raw);
    this.cache.set(key, { raw, parsed });
    if (parsed.state !== "none") this.hold(machineId, paneId);
    return parsed;
  }

  private hold(machineId: string, paneId: string): void {
    const panes = this.held.get(machineId) ?? new Set<string>();
    panes.add(paneId);
    this.held.set(machineId, panes);
  }

  /** false where storage refused the write: the page then shows the panel for as long as it lives, and a reload does not. */
  private store(machineId: string, paneId: string, panel: DocPanel | null): boolean {
    const key = this.key(machineId, paneId);
    const raw = panel === null ? null : serializeDocPanel(panel);
    let written = true;
    try {
      if (raw === null) this.storage.removeItem(key);
      else this.storage.setItem(key, raw);
    } catch { written = false; }
    this.cache.set(key, { raw, parsed: panel === null ? NONE : { state: "ok", panel } });
    if (panel === null) this.held.get(machineId)?.delete(paneId);
    else this.hold(machineId, paneId);
    this.changed();
    return written;
  }

  /** The panel drawn beside the pane, or null: none kept, none this release reads, or one kept for another terminal that had this ID. */
  of(machineId: string, pane: Pick<HerdrPane, "pane_id" | "terminal_id">): DocPanel | null {
    const parsed = this.load(machineId, pane.pane_id);
    if (parsed.state !== "ok") return null;
    const { terminalId } = parsed.panel;
    return terminalId !== null && pane.terminal_id !== "" && terminalId !== pane.terminal_id ? null : parsed.panel;
  }

  /** Whether a panel beside some pane of `tabId` holds `doc`, by the tab each record last saw its pane in. */
  holds(machineId: string, tabId: string, doc: PanelDocument): boolean {
    for (const paneId of this.held.get(machineId) ?? []) {
      const parsed = this.load(machineId, paneId);
      if (parsed.state === "ok" && parsed.panel.tabId === tabId && parsed.panel.tabs.some((tab) => sameDocument(tab.doc, doc))) return true;
    }
    return false;
  }

  private edit(machineId: string, pane: Anchor, change: (panel: DocPanel | null) => DocPanel | null): boolean {
    const parsed = this.load(machineId, pane.pane_id);
    if (parsed.state === "newer") return false;
    const before = parsed.state === "ok" && (parsed.panel.terminalId === null || pane.terminal_id === "" || parsed.panel.terminalId === pane.terminal_id) ? parsed.panel : null;
    const after = change(before);
    if (after === before) return true;
    this.store(machineId, pane.pane_id, after);
    for (const tab of before?.tabs ?? []) {
      if (after?.tabs.some((kept) => sameDocument(kept.doc, tab.doc))) continue;
      for (const listener of [...this.leavers]) listener(machineId, pane, tab.doc);
    }
    return true;
  }

  /**
   * false where the pane's record is a newer Ovis's: nothing is written, and the caller opens the document elsewhere.
   * A page opened this way was asked for in this window (`asked`): only such a page is the server told to keep.
   */
  open(machineId: string, pane: Anchor, doc: PanelDocument): boolean {
    const asked: PanelDocument = doc.kind === "diff" && pane.terminal_id !== "" ? { ...doc, terminal: pane.terminal_id } : doc;
    return this.edit(machineId, pane, (panel) => {
      const opened = withDocument(panel, asked, pane, this.newId, (held) => this.unsaved(machineId, pane.pane_id, held));
      if (doc.kind === "web") this.wanted.add(opened.active);
      return opened;
    });
  }

  /**
   * `doc` beside the pane as `open` puts one there, unless the panel holds it already: what is in front there then
   * stays in front. For a document nobody asked for in this window, such as the page the server keeps for the pane's
   * tab: one that stood there unkept is that panel from now on, and one the layout knows as a panel stays that panel.
   */
  add(machineId: string, pane: Anchor, doc: PanelDocument): boolean {
    return this.edit(machineId, pane, (panel) => {
      const open = panel?.tabs.find((tab) => sameDocument(tab.doc, doc));
      if (panel === null || open === undefined) return withDocument(panel, doc, pane, this.newId, (held) => this.unsaved(machineId, pane.pane_id, held));
      if (open.doc.kind !== "web" || doc.kind !== "web" || open.doc.panelId !== undefined || doc.panelId === undefined) return panel;
      return { ...panel, tabs: panel.tabs.map((tab) => tab === open ? { ...tab, doc } : tab) };
    });
  }

  /** Whether the page beside the pane was asked for in this window (`open`) and the server was not heard to keep it since (`kept`). */
  asked(machineId: string, paneId: string, url: string): boolean {
    const parsed = this.load(machineId, paneId);
    return parsed.state === "ok" && parsed.panel.tabs.some((tab) => tab.doc.kind === "web" && tab.doc.url === url && this.wanted.has(tab.id));
  }

  /**
   * The server keeps `url` for `tabId` as that panel, as it answered what this window asked for the page beside
   * `paneId`: that pane's panel, and every panel beside a pane of that tab that holds the page, knows it as that panel
   * from now on, and the page is asked for no longer.
   */
  kept(machineId: string, paneId: string, tabId: string, url: string, panelId: string): void {
    for (const beside of [...this.held.get(machineId) ?? []]) {
      const parsed = this.load(machineId, beside);
      if (parsed.state !== "ok" || (beside !== paneId && parsed.panel.tabId !== tabId)) continue;
      const tabs = parsed.panel.tabs.map((tab): DocTab => {
        if (tab.doc.kind !== "web" || tab.doc.url !== url) return tab;
        this.wanted.delete(tab.id);
        return tab.doc.panelId === panelId ? tab : { ...tab, doc: { ...tab.doc, panelId } };
      });
      if (tabs.some((tab, at) => tab !== parsed.panel.tabs[at])) this.store(machineId, beside, { ...parsed.panel, tabs });
    }
  }

  /** Every page a pane's panel holds, of the PCs whose panels were read or found in storage (`observe`). */
  pages(): PlacedPage[] {
    const found: PlacedPage[] = [];
    for (const [machineId, panes] of this.held) {
      for (const paneId of panes) {
        const parsed = this.load(machineId, paneId);
        if (parsed.state !== "ok") continue;
        for (const tab of parsed.panel.tabs) if (tab.doc.kind === "web") found.push({ machineId, paneId, tabId: parsed.panel.tabId, id: tab.id, doc: tab.doc, asked: this.wanted.has(tab.id) });
      }
    }
    return found;
  }

  /**
   * The page in that tab leaves the pane's panel because the server keeps it no longer. No edit of this window took it
   * out, so nobody is told to let go of it (`onLeft`): there is nothing left to let go of.
   */
  dropped(machineId: string, paneId: string, id: string): void {
    const parsed = this.load(machineId, paneId);
    if (parsed.state !== "ok") return;
    const left = withoutTab(parsed.panel, id);
    if (left !== parsed.panel) this.store(machineId, paneId, left);
  }

  closeTab(machineId: string, pane: Anchor, tabId: string): void {
    this.edit(machineId, pane, (panel) => panel && withoutTab(panel, tabId));
  }

  close(machineId: string, pane: Anchor): void {
    this.edit(machineId, pane, () => null);
  }

  activate(machineId: string, pane: Anchor, tabId: string): void {
    this.edit(machineId, pane, (panel) => panel === null || panel.active === tabId || !panel.tabs.some((tab) => tab.id === tabId) ? panel : inFront(panel, tabId));
  }

  resize(machineId: string, pane: Anchor, ratio: number): void {
    const next = clampDocRatio(ratio);
    this.edit(machineId, pane, (panel) => panel === null || panel.ratio === next ? panel : { ...panel, ratio: next });
  }

  located(machineId: string, pane: Anchor, tabId: string, path: string): void {
    this.edit(machineId, pane, (panel) => panel && withLocated(panel, tabId, path, (held) => this.unsaved(machineId, pane.pane_id, held)));
  }

  /**
   * herdr moved the pane under a new ID (lib/paneMove.ts): its panel goes with it. A panel the new ID holds already is
   * that pane's own and stays; the old one then joins it at the next roster (observe). The record under the old ID goes
   * only once the one under the new ID is written, so a write storage refuses loses nothing a reload would find.
   * The notes being written on its diffs are kept by the pane's ID too, and go along (`carry`).
   */
  moved(machineId: string, from: string, to: string): void {
    const kept = this.load(machineId, from);
    if (kept.state !== "ok" || this.load(machineId, to).state !== "none") return;
    this.carry(machineId, kept.panel, from, to);
    if (this.store(machineId, to, kept.panel)) this.store(machineId, from, null);
  }

  private carry(machineId: string, panel: DocPanel, from: string, to: string): void {
    for (const { doc } of panel.tabs) if (doc.kind === "diff" && doc.origin === undefined) carryDiffNotes({ ...doc, machineId, paneId: from }, to);
  }

  /** The panels a reload left in storage for this PC, found once per herdr it is drawn under. */
  private scan(machineId: string): void {
    const generation = this.generation(machineId) ?? null;
    if (this.scanned.has(machineId) && this.scanned.get(machineId) === generation) return;
    this.scanned.set(machineId, generation);
    for (const key of this.storedKeys()) {
      if (!key.startsWith(PANE_DOCS_PREFIX)) continue;
      const owner = paneStateKey(key);
      if (owner?.machineId === machineId) this.hold(machineId, owner.paneId);
    }
  }

  /**
   * Each PC's panels checked against its roster, as it is read: a panel whose pane closed, or whose ID another
   * terminal took, goes to the pane its terminal moved to, else beside another pane of the tab it stood in, else away
   * with the tab. A roster that proves nothing (a PC not connected, or drawn under another herdr) moves none.
   */
  observe(machines: readonly Pick<Machine, "id" | "state" | "snapshot">[]): void {
    for (const machine of machines) {
      const snapshot = machine.snapshot;
      if (machine.state !== "connected" || snapshot === null) continue;
      if (snapshot.herdr_lifetime !== undefined && snapshot.herdr_lifetime !== this.generation(machine.id)) continue;
      this.scan(machine.id);
      const live = new Map(snapshot.panes.map((pane) => [pane.pane_id, pane]));
      for (const paneId of [...this.held.get(machine.id) ?? []]) {
        const parsed = this.load(machine.id, paneId);
        const key = this.key(machine.id, paneId);
        if (parsed.state !== "none") this.missed.delete(key);
        const panel = parsed.state === "ok" ? parsed.panel : this.missed.get(key);
        if (panel === undefined) { if (parsed.state === "none") this.held.get(machine.id)?.delete(paneId); continue; }
        const pane = live.get(paneId);
        if (pane && (panel.terminalId === null || pane.terminal_id === "" || panel.terminalId === pane.terminal_id)) {
          const terminalId = pane.terminal_id || panel.terminalId;
          if (parsed.state === "ok" && (panel.tabId !== pane.tab_id || panel.terminalId !== terminalId)) this.store(machine.id, paneId, { ...panel, tabId: pane.tab_id, terminalId });
          continue;
        }
        this.missed.delete(key);
        const focused = snapshot.layouts.find((layout) => layout.tab_id === panel.tabId)?.focused_pane_id;
        const heir = (panel.terminalId === null ? undefined : snapshot.panes.find((candidate) => candidate.terminal_id === panel.terminalId))
          ?? snapshot.panes.find((candidate) => candidate.tab_id === panel.tabId && candidate.pane_id === focused && candidate.pane_id !== paneId)
          ?? snapshot.panes.find((candidate) => candidate.tab_id === panel.tabId && candidate.pane_id !== paneId);
        const there = heir === undefined ? undefined : this.load(machine.id, heir.pane_id);
        if (heir === undefined || there === undefined || there.state === "newer") {
          this.store(machine.id, paneId, null);
          continue;
        }
        const own = there.state === "ok" && (there.panel.terminalId === null || heir.terminal_id === "" || there.panel.terminalId === heir.terminal_id) ? there.panel : null;
        // before the tabs are counted, which asks for each note where it is kept from now on
        const same = panel.terminalId !== null && heir.terminal_id === panel.terminalId;
        if (same) this.carry(machine.id, panel, paneId, heir.pane_id);
        const moving = same ? panel : leaving(panel, paneId);
        const unsaved: Unsaved = (doc) => this.unsaved(machine.id, heir.pane_id, doc);
        // what another window moved already it moved with its own answer to what stays: only unsaved text is added to that
        const left = parsed.state === "ok" ? moving : moving.tabs.filter((tab) => !unsaved(tab.doc)).reduce<DocPanel | null>((kept, tab) => kept && withoutTab(kept, tab.id), moving);
        if (left === null) { this.held.get(machine.id)?.delete(paneId); continue; }
        // storage refused the heir's record: this page shows the documents beside the heir, the record stays under the old
        // ID for a reload to find, and the move is not tried again on every roster
        if (this.store(machine.id, heir.pane_id, merged(own, left, heir, unsaved))) this.store(machine.id, paneId, null);
        else this.held.get(machine.id)?.delete(paneId);
      }
    }
  }
}

export const docPanels = new DocPanels();
paneLifetimes.onRetire(docPanels.invalidate);
if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key === null) docPanels.outside();
    else if (event.key.startsWith(PANE_DOCS_PREFIX)) docPanels.outside({ key: event.key, before: event.oldValue, after: event.newValue });
    else if (event.key.startsWith("ovis:pane-lifetime:")) docPanels.invalidate();
  });
}
