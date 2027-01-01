/**
 * The browser panels this server keeps (packages/protocol/browser-panel.ts): which tabs hold which page of which PC.
 * A panel is opened from a pane and belongs to that pane's tab. It lasts until its last owner lets go, or goes with
 * its tab, and is written to `browser-panels.json`, so a reconnect, a reload and a restart of this server find it.
 *
 * Nothing runs for a panel on this PC: the window frames a localhost page itself, and a site is drawn only by the
 * agent's browser while an agent drives it (browser-control.ts).
 *
 * Every change of what is kept is told to whoever listens (`subscribe`): the windows hear it as a `browser-panels`
 * machine event, so a page an agent opens with no window asking shows in every window.
 */
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import {
  AGENT_PROFILE, BROWSER_PANEL_ID, BROWSER_REFUSALS, MAX_PANELS_PER_PC, VIEWER_PROFILE, browserPanelUrl,
  isLocalhostPage, ownersLeft, type BrowserPanel, type BrowserPanelDisplay, type BrowserPanelOwner, type BrowserPanelPlacement, type BrowserRefusal,
} from "../../../../packages/protocol/browser-panel.ts";
import { LOCAL_MACHINE, type Machine } from "../../../../packages/protocol/machines.ts";
import type { HerdrPane, SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { isJsonObject } from "../../platform/http.ts";
import { damagedCopy, readStateDocument, writeStateDocument } from "../../platform/state-document.ts";

export const BROWSER_PANELS_FILE = "browser-panels.json";
/**
 * The file's version: 2 once it holds a site (`runs_in: pc`) or an owner's `placement`, which a reader of version 1
 * would drop; 1 otherwise, which every release reads. A file of a newer version is kept as it is and never written.
 */
const FILE_VERSION = 2;
const PLAIN_VERSION = 1;
/**
 * How long a tab found only in a read taken now is held against this PC's kept roster, which may still be one read
 * before that tab was made. Until a roster shows the tab, or this long has passed, its absence proves nothing.
 */
export const ROSTER_LAG_MS = 15_000;
/** So long nobody has used a page whose place another one may have. */
export const PLACE_MS = 10 * 60_000;

const OTHER_REFUSALS = {
  machine_not_found: { status: 404, message: "PC not found" },
  pane_not_found: { status: 404, message: "This pane is closed." },
} as const;
export type PanelRefusal = BrowserRefusal | keyof typeof OTHER_REFUSALS;

export class BrowserPanelRefused extends Error {
  readonly status: number;
  /** `message`: what is so in this case, where that says more than the code does. */
  constructor(readonly code: PanelRefusal, message?: string, options?: ErrorOptions) {
    const refusal = { ...BROWSER_REFUSALS, ...OTHER_REFUSALS }[code];
    super(message ?? refusal.message, options);
    this.status = refusal.status;
  }
}

export interface OpenPanel {
  machineId: string;
  paneId: string;
  url: string;
  profile?: string | undefined;
  placement?: BrowserPanelPlacement | undefined;
  /** the pane whose agent asked for it, wherever it is put; none where a person did at a window */
  agentPane?: string | undefined;
  /** the ID (`reserve`) of a page that is open already: a panel of its own, whatever others show that address */
  id?: string | undefined;
}

/** The pages of the panels, by who has them open (browser-control.ts). */
export interface PanelPages {
  /** the terminal of the agent that drives that one */
  drivenFrom(id: string): string | undefined;
  /** for how many ms nobody has used it: 0 for one that somebody has, Infinity where none is open */
  unusedFor(id: string): number;
}

export interface BrowserPanelsOptions {
  stateDir: string;
  machines(): readonly Machine[];
  /** this PC's roster read now, for a pane the kept one does not show yet */
  localSnapshot?: (() => Promise<SessionSnapshot>) | undefined;
  now?: (() => number) | undefined;
  newId?: (() => string) | undefined;
}

/** An owner with the herdr its pane was read under (`herdr_lifetime`): under another one its IDs name other tabs. */
type KeptOwner = BrowserPanelOwner & { herdr_lifetime?: string };
type KeptPanel = Omit<BrowserPanel, "owners"> & { owners: KeptOwner[] };

const text = (value: unknown): value is string => typeof value === "string" && value !== "";

function ownerOf(value: unknown): KeptOwner | null {
  if (!isJsonObject(value) || !text(value["tab_id"]) || !text(value["pane_id"])) return null;
  return {
    tab_id: value["tab_id"], pane_id: value["pane_id"],
    ...(text(value["terminal_id"]) ? { terminal_id: value["terminal_id"] } : {}), ...(text(value["herdr_lifetime"]) ? { herdr_lifetime: value["herdr_lifetime"] } : {}),
    ...(value["placement"] === "pane" ? { placement: "pane" } : {}),
  };
}

/** Where a page is drawn and in whose profile: a localhost page by the window that shows it, a site by the agent's browser. */
const drawnBy = (url: string): Pick<BrowserPanel, "runs_in" | "profile"> =>
  isLocalhostPage(url) ? { runs_in: "viewer", profile: VIEWER_PROFILE } : { runs_in: "pc", profile: AGENT_PROFILE };

function keptPanel(value: unknown): KeptPanel | null {
  if (!isJsonObject(value) || typeof value["id"] !== "string" || !BROWSER_PANEL_ID.test(value["id"]) || !text(value["machine_id"])) return null;
  if (typeof value["opened_at"] !== "number" || !Number.isFinite(value["opened_at"])) return null;
  const url = typeof value["url"] === "string" ? browserPanelUrl(value["url"]) : null;
  if (url === null) return null;
  const drawn = drawnBy(url);
  if (value["runs_in"] !== drawn.runs_in || value["profile"] !== drawn.profile) return null;
  const owners = Array.isArray(value["owners"]) ? value["owners"].map(ownerOf) : [];
  if (owners.length === 0 || owners.includes(null)) return null;
  return { id: value["id"], machine_id: value["machine_id"], url, ...drawn, owners: owners as KeptOwner[], opened_at: value["opened_at"] };
}

const shown = (panel: KeptPanel): BrowserPanel => ({ ...panel, owners: panel.owners.map(({ herdr_lifetime: _lifetime, ...owner }) => owner) });
const sameOwner = (a: KeptOwner, b: KeptOwner): boolean =>
  a.tab_id === b.tab_id && a.pane_id === b.pane_id && a.terminal_id === b.terminal_id && a.herdr_lifetime === b.herdr_lifetime && a.placement === b.placement;

export class BrowserPanels {
  private readonly panels = new Map<string, KeptPanel>();
  /** the owners read ahead of this PC's kept roster, by panel and tab, each with when it was read (ROSTER_LAG_MS) */
  private readonly ahead = new Map<string, number>();
  /** by the terminal of an agent's pane on this PC, which agent it was and the panel it opened last since this server started, with the tab it was put into */
  private readonly byAgents = new Map<string, { agent: string | undefined; id: string; tab: string; at: number; hasTerminal: boolean; herdr_lifetime?: string; own?: boolean }>();
  /** when each panel was asked for last, since this server started */
  private readonly asked = new Map<string, number>();
  /** which agent pane opened a placed page for each panel owner, separate from the agent's latest-page record above */
  private readonly byPlacement = new Map<string, { terminal: string; hasTerminal: boolean; herdr_lifetime?: string }>();
  /** set while an owner is held for having been read ahead: the rosters are asked again then, whether or not one changes */
  private recheck: ReturnType<typeof setTimeout> | undefined;
  private readonly path: string;
  private readonly now: () => number;
  private readonly newId: () => string;
  /** the IDs of this PC's pages that no list names yet (`reserve`): each has its place among those it keeps */
  private readonly reserved = new Set<string>();
  /** the file is one this release must not write: a newer Ovis's, or one it cannot read */
  private readOnly = false;
  private damaged = false;
  /** the last save failed: what is kept differs from the file until a later one goes through */
  private unsaved = false;
  /**
   * The PCs a list has shown since this server started. A list without one of them says it was removed; a PC none
   * has shown yet is one this server has not found yet (herdr's own PCs are read after it starts), not a removed one.
   */
  private readonly listed = new Set<string>();
  private readonly listeners = new Set<() => void>();
  /** set by who opens them */
  pages: PanelPages | undefined;

  constructor(private readonly options: BrowserPanelsOptions) {
    this.path = join(options.stateDir, BROWSER_PANELS_FILE);
    this.now = options.now ?? Date.now;
    this.newId = options.newId ?? (() => `bp_${randomBytes(12).toString("hex")}`);
    this.load();
  }

  private load(): void {
    let read: ReturnType<typeof readStateDocument>;
    try { read = readStateDocument(this.path); } catch (error) {
      this.readOnly = true;
      console.error(`Cannot read ${this.path} (${(error as NodeJS.ErrnoException).code ?? "error"}); browser panels start empty and are not saved until it can be read`);
      return;
    }
    if (read.kind === "missing") return;
    const document = read.kind === "json" && isJsonObject(read.value) ? read.value : null;
    const version = document?.["v"];
    if (typeof version === "number" && version > FILE_VERSION) {
      this.readOnly = true;
      console.error(`${this.path} was written by a newer Ovis; browser panels start empty here and that file is left as it is`);
      return;
    }
    const rows = (version === FILE_VERSION || version === PLAIN_VERSION) && Array.isArray(document?.["panels"]) ? document["panels"] as unknown[] : null;
    this.damaged = rows === null;
    for (const row of rows ?? []) {
      const panel = keptPanel(row);
      if (panel === null || this.panels.has(panel.id)) this.damaged = true;
      else this.panels.set(panel.id, panel);
    }
    if (this.damaged) console.error(`${this.path} is not a list of browser panels; the next change keeps it as ${damagedCopy(this.path)}`);
  }

  /** What is kept changed: whoever listens hears it, and the file is written. */
  private changed(): void {
    for (const listener of [...this.listeners]) listener();
    this.save();
  }

  private save(): void {
    if (this.readOnly) return;
    try {
      const panels = [...this.panels.values()];
      const newer = panels.some((panel) => panel.runs_in === "pc" || panel.owners.some((owner) => owner.placement !== undefined));
      writeStateDocument(this.path, JSON.stringify({ v: newer ? FILE_VERSION : PLAIN_VERSION, panels }), this.damaged);
      this.damaged = false;
      this.unsaved = false;
    } catch (error) {
      this.unsaved = true;
      console.warn(`Could not save ${this.path}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  list(machineId?: string): BrowserPanel[] {
    return [...this.panels.values()].filter((panel) => machineId === undefined || panel.machine_id === machineId).map(shown);
  }

  /** Calls `listener` after each change of what is kept, until the function it returns is called. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  /** The page the pane's agent opened last, as long as the tab it was put into holds it, and that agent is there. */
  openedByAgent(paneId: string): { url: string; at: number } | undefined {
    const opened = this.byAgents.size === 0 ? undefined : this.agentIn(paneId), last = opened && this.byAgents.get(opened.terminal);
    const panel = last && this.panels.get(last.id);
    return last && !last.own && last.agent === opened.agent && panel?.owners.some(({ tab_id }) => tab_id === last.tab) ? { url: panel.url, at: last.at } : undefined;
  }
  /** Whether another agent than the one in that terminal has the page of that panel, or asks to have it in the person's own Chrome. */
  private isAnothers(id: string, terminal: string): boolean {
    const [driven, ...asks] = [this.pages?.drivenFrom(id), ...[...this.byAgents].filter(([, last]) => last.own && last.id === id).map(([by]) => by)];
    return (driven !== undefined && driven !== terminal) || asks.some((by) => by !== terminal);
  }
  /** That agent asks for the page in the person's own Chrome, or no more: there it is open only while it is driven. */
  asksOwn(id: string, { terminal_id, pane_id }: { readonly terminal_id?: string | undefined; readonly pane_id: string }, own: boolean): void {
    const last = this.byAgents.get(terminal_id || pane_id);
    if (last?.id === id) last.own = own;
  }

  /** The agent pane that opened this panel for `paneId`, when the named pane is only its placement shell. */
  async agentPaneFor(panelId: string, paneId: string): Promise<string | undefined> {
    const panel = this.panels.get(panelId);
    if (panel === undefined) return undefined;
    const snapshot = await this.currentSnapshot();
    const requested = snapshot?.panes.find(({ pane_id }) => pane_id === paneId);
    const owner = panel.owners.find(({ pane_id }) => pane_id === paneId);
    if (requested === undefined || owner === undefined || (requested.agent ?? undefined) !== undefined || !this.sameOwnerRoster(owner, requested, snapshot)) return undefined;
    return this.openerOf(panelId, snapshot, owner.tab_id)?.pane.pane_id;
  }

  /** What an agent put this page into, known by terminal ID or by pane ID within the same herdr lifetime. */
  private openerOf(panelId: string, snapshot: SessionSnapshot | null | undefined, ownerTab?: string): { opened: { tab: string; hasTerminal: boolean; herdr_lifetime?: string }; pane: HerdrPane } | undefined {
    const records = [...this.byPlacement.entries()]
      .filter(([key]) => key.startsWith(`${panelId}\n`) && (ownerTab === undefined || key === `${panelId}\n${ownerTab}`))
      .map(([, opening]) => opening);
    for (const opening of records) {
      const pane = snapshot?.panes.find((candidate) => (candidate.terminal_id || candidate.pane_id) === opening.terminal);
      if (pane === undefined) continue;
      if (!opening.hasTerminal && (opening.herdr_lifetime === undefined || opening.herdr_lifetime !== snapshot?.herdr_lifetime)) continue;
      return { opened: { tab: pane.tab_id, hasTerminal: opening.hasTerminal, ...(opening.herdr_lifetime === undefined ? {} : { herdr_lifetime: opening.herdr_lifetime }) }, pane };
    }
    // A panel opened before per-owner records existed can still use the latest agent record.
    for (const [terminal, opened] of this.byAgents) {
      const pane = opened.id === panelId ? snapshot?.panes.find((candidate) => (candidate.terminal_id || candidate.pane_id) === terminal) : undefined;
      if (pane !== undefined && (opened.hasTerminal || (opened.herdr_lifetime !== undefined && opened.herdr_lifetime === snapshot?.herdr_lifetime))) return { opened, pane };
    }
    return undefined;
  }

  private async currentSnapshot(): Promise<SessionSnapshot | null | undefined> {
    const cached = this.local();
    if (!this.options.localSnapshot) return cached;
    return this.options.localSnapshot().catch(() => cached);
  }

  private sameOwnerRoster(owner: KeptOwner, pane: HerdrPane, snapshot: SessionSnapshot | null | undefined): boolean {
    if (owner.terminal_id !== undefined && owner.terminal_id !== "") return owner.terminal_id === pane.terminal_id;
    return owner.herdr_lifetime !== undefined && owner.herdr_lifetime === snapshot?.herdr_lifetime;
  }

  private placementKey(panelId: string, tabId: string): string { return `${panelId}\n${tabId}`; }

  private forgetPlacement(panelId: string): void {
    for (const key of this.byPlacement.keys()) if (key.startsWith(`${panelId}\n`)) this.byPlacement.delete(key);
  }

  private local(): SessionSnapshot | null | undefined {
    return this.options.machines().find(({ id }) => id === LOCAL_MACHINE)?.snapshot;
  }

  /** A pane of this PC as its roster shows it now: another one may get its id later, but not its terminal. */
  private agentIn(paneId: string, snapshot = this.local()): { terminal: string; agent: string | undefined; hasTerminal: boolean } | undefined {
    const pane = snapshot?.panes.find(({ pane_id }) => pane_id === paneId);
    return pane && { terminal: pane.terminal_id || paneId, agent: pane.agent ?? undefined, hasTerminal: pane.terminal_id !== undefined && pane.terminal_id !== "" };
  }

  private held(id: string): KeptPanel {
    const panel = this.panels.get(id);
    if (panel === undefined) throw new BrowserPanelRefused("browser_panel_closed");
    return panel;
  }

  get(id: string): BrowserPanel {
    return shown(this.held(id));
  }

  /** The pane's tab as its PC's roster shows it; `ahead` where only a read taken now does, which the kept roster is still behind. */
  private async owner(machine: Machine, paneId: string): Promise<{ owner: KeptOwner; ahead: boolean; snapshot: SessionSnapshot }> {
    let snapshot = machine.snapshot;
    let pane = snapshot?.panes.find((candidate) => candidate.pane_id === paneId);
    let ahead = false;
    if (pane === undefined && machine.id === LOCAL_MACHINE && this.options.localSnapshot) {
      snapshot = await this.options.localSnapshot();
      pane = snapshot.panes.find((candidate) => candidate.pane_id === paneId);
      ahead = true;
    }
    if (pane === undefined || snapshot === null) throw new BrowserPanelRefused("pane_not_found");
    return {
      ahead,
      snapshot,
      owner: {
        tab_id: pane.tab_id, pane_id: pane.pane_id,
        ...(pane.terminal_id ? { terminal_id: pane.terminal_id } : {}), ...(snapshot.herdr_lifetime === undefined ? {} : { herdr_lifetime: snapshot.herdr_lifetime }),
      },
    };
  }

  /** Asks the rosters again in `ms`, unless that is asked already: the one asking then asks for whatever is still held. */
  private checkIn(ms: number): void {
    if (this.recheck !== undefined) return;
    this.recheck = setTimeout(() => {
      this.recheck = undefined;
      this.observe(this.options.machines());
    }, ms);
    this.recheck.unref();
  }

  /** Finds a place for one page more. Where this PC has as many as it keeps, that is the place of the one that nobody has used for the longest time. */
  private makesPlace(): void {
    const all = this.list(LOCAL_MACHINE), now = this.now();
    if (all.length + this.reserved.size < MAX_PANELS_PER_PC) return;
    const [oldest] = all.map(({ id, opened_at }) => ({ id, unused: Math.min(this.pages?.unusedFor(id) ?? 0, now - (this.asked.get(id) ?? opened_at)) })).sort((a, b) => b.unused - a.unused);
    if (!oldest || oldest.unused < PLACE_MS) throw new BrowserPanelRefused("browser_panels_full");
    this.close(oldest.id);
  }

  /** A place for a page of this PC that no list is to name yet, by the ID its panel will have: `open` takes it, or `release` gives it up. */
  reserve(): string {
    this.makesPlace();
    const id = this.newId();
    this.reserved.add(id);
    return id;
  }

  /** The same for one that has its ID already, from the server before this one too; false where no place is left. */
  keeps(id: string): boolean {
    if (!this.reserved.has(id) && this.list(LOCAL_MACHINE).length + this.reserved.size >= MAX_PANELS_PER_PC) return false;
    this.reserved.add(id);
    return true;
  }

  release(id: string): void {
    this.reserved.delete(id);
  }

  /** Ends what this keeps waiting, with the server. */
  stop(): void {
    clearTimeout(this.recheck);
    this.recheck = undefined;
  }

  /**
   * The panel showing `url` for the pane's tab: the one already open for that page with this tab among its owners, or
   * a new one, also where another agent has that page. A localhost page is the pane's own PC's; a site opens on this PC alone, whose agent browser draws it.
   * Every refusal leaves what is kept as it was.
   */
  async open({ machineId, paneId, url: given, profile, placement, agentPane, id }: OpenPanel): Promise<BrowserPanel> {
    const url = browserPanelUrl(given);
    if (url === null) throw new BrowserPanelRefused("browser_not_web");
    const drawn = drawnBy(url);
    if (profile !== undefined && profile !== drawn.profile) throw new BrowserPanelRefused("browser_profile_not_shared");
    const machine = this.options.machines().find((candidate) => candidate.id === machineId);
    if (machine === undefined) throw new BrowserPanelRefused("machine_not_found");
    if (machine.kind !== "local") throw new BrowserPanelRefused("browser_pc_unsupported");
    const found = await this.owner(machine, paneId);
    const { ahead } = found;
    const owner: KeptOwner = { ...found.owner, ...(placement === undefined ? {} : { placement }) };
    let by = agentPane === undefined ? undefined : this.agentIn(agentPane, found.snapshot);
    let openerSnapshot = found.snapshot;
    if (agentPane !== undefined && by === undefined && machine.id === LOCAL_MACHINE && this.options.localSnapshot) {
      openerSnapshot = await this.options.localSnapshot().catch(() => found.snapshot);
      by = this.agentIn(agentPane, openerSnapshot);
    }
    const those = [...this.panels.values()].filter((kept) => id === undefined ? kept.machine_id === machineId && kept.url === url && !(by && this.isAnothers(kept.id, by.terminal)) : kept.id === id);
    // of two, the one that this agent had opened
    const its = by && this.byAgents.get(by.terminal)?.id;
    let panel = those.find((kept) => kept.id === its) ?? those[0];
    if (panel === undefined) {
      if (id === undefined) this.makesPlace();
      panel = { id: id ?? this.newId(), machine_id: machineId, url, ...drawn, owners: [], opened_at: this.now() };
      this.panels.set(panel.id, panel);
      this.release(panel.id);
    }
    this.asked.set(panel.id, this.now());
    this.listed.add(machineId);
    if (by) {
      const lifetime = openerSnapshot?.herdr_lifetime;
      this.byAgents.set(by.terminal, { agent: by.agent, id: panel.id, tab: owner.tab_id, at: this.now(), hasTerminal: by.hasTerminal, ...(lifetime === undefined ? {} : { herdr_lifetime: lifetime }) });
      if (placement === "pane") this.byPlacement.set(this.placementKey(panel.id, owner.tab_id), { terminal: by.terminal, hasTerminal: by.hasTerminal, ...(lifetime === undefined ? {} : { herdr_lifetime: lifetime }) });
    }
    const held = panel.owners.find((kept) => kept.tab_id === owner.tab_id);
    if (held === undefined || !sameOwner(held, owner)) {
      panel.owners = [...panel.owners.filter((kept) => kept !== held), owner];
      this.changed();
    } else if (this.unsaved) this.save();
    if (ahead) {
      this.ahead.set(`${panel.id}\n${owner.tab_id}`, this.now());
      this.checkIn(ROSTER_LAG_MS);
    } else this.ahead.delete(`${panel.id}\n${owner.tab_id}`);
    return shown(panel);
  }

  /** Where a window frames the panel's page. */
  display(id: string, viewer: { relay: boolean }): BrowserPanelDisplay {
    const panel = this.held(id);
    if (viewer.relay) throw new BrowserPanelRefused("browser_relay_unsupported");
    if (panel.machine_id !== LOCAL_MACHINE) throw new BrowserPanelRefused("machine_not_found");
    return { url: panel.url };
  }

  /** Lets go of the panel for `tabId`, or for every tab without one. Null once no tab holds it: the panel is gone. */
  close(id: string, tabId?: string): BrowserPanel | null {
    const panel = this.held(id);
    const owners = tabId === undefined ? [] : panel.owners.filter((owner) => owner.tab_id !== tabId);
    if (owners.length === panel.owners.length) return shown(panel);
    const left = this.keep(panel, owners);
    this.changed();
    return left ? shown(panel) : null;
  }

  /** Gives the panel the owners it has left; false once it has none and is gone. */
  private keep(panel: KeptPanel, owners: KeptOwner[]): boolean {
    for (const owner of panel.owners) if (!owners.some((kept) => kept.tab_id === owner.tab_id)) this.ahead.delete(`${panel.id}\n${owner.tab_id}`);
    panel.owners = owners;
    if (owners.length > 0) return true;
    this.panels.delete(panel.id);
    this.asked.delete(panel.id);
    this.forgetPlacement(panel.id);
    return false;
  }

  /** The owner as `snapshot` shows it now (ownersLeft); itself while it was read ahead of a roster that does not show it yet; or none. */
  private ownerNow(panel: KeptPanel, owner: KeptOwner, snapshot: SessionSnapshot): KeptOwner | undefined {
    const key = `${panel.id}\n${owner.tab_id}`;
    const [left] = ownersLeft([owner], owner.herdr_lifetime, { lifetime: snapshot.herdr_lifetime, panes: snapshot.panes });
    if (left !== undefined) {
      this.ahead.delete(key);
      return { ...left, ...(owner.herdr_lifetime === undefined ? {} : { herdr_lifetime: owner.herdr_lifetime }) };
    }
    const read = this.ahead.get(key);
    const wait = read === undefined ? 0 : read + ROSTER_LAG_MS - this.now();
    if (wait <= 0) {
      this.ahead.delete(key);
      return undefined;
    }
    this.checkIn(wait);
    return owner;
  }

  /**
   * Each panel checked against its PC's roster: an owner whose tab is gone lets go, one whose pane moved follows it,
   * and a panel no tab holds is gone, as is one whose PC was removed. A PC that is not connected, has no roster yet,
   * or was never listed since this server started proves nothing and moves none.
   */
  observe(machines: readonly Machine[]): void {
    for (const machine of machines) this.listed.add(machine.id);
    if (this.panels.size === 0) return;
    const rosters = new Map(machines.map((machine) => [machine.id, machine]));
    let changed = false;
    for (const panel of [...this.panels.values()]) {
      const machine = rosters.get(panel.machine_id);
      const snapshot = machine?.state === "connected" ? machine.snapshot : null;
      if (machine === undefined ? !this.listed.has(panel.machine_id) : snapshot === null) continue;
      const owners: KeptOwner[] = [];
      for (const owner of snapshot ? panel.owners : []) {
        const now = this.ownerNow(panel, owner, snapshot!);
        if (now !== undefined && !owners.some((kept) => kept.tab_id === now.tab_id)) owners.push(now);
      }
      const opener = owners.length === 0 ? this.openerOf(panel.id, snapshot) : undefined;
      if (opener) {
        const { tab_id, pane_id, terminal_id } = opener.pane;
        opener.opened.tab = tab_id;
        const terminal = terminal_id || pane_id;
        const latest = this.byAgents.get(terminal);
        if (latest) latest.tab = tab_id;
        owners.push({ tab_id, pane_id, ...(terminal_id ? { terminal_id } : {}), ...(snapshot?.herdr_lifetime === undefined ? {} : { herdr_lifetime: snapshot.herdr_lifetime }), placement: "pane" });
      }
      if (owners.length === panel.owners.length && owners.every((owner, at) => sameOwner(owner, panel.owners[at]!))) continue;
      changed = true;
      this.keep(panel, owners);
    }
    if (changed) this.changed();
  }
}
