/**
 * The browser panels this server keeps (packages/protocol/browser-panel.ts): which tabs hold which page of which PC.
 * A panel is opened from a pane and belongs to that pane's tab. It lasts until its last owner lets go, or goes with
 * its tab, and is written to `browser-panels.json`, so a reconnect, a reload and a restart of this server find it.
 *
 * Nothing runs for a panel on this PC but one thing: a page of an SSH PC is reached through a port this server
 * forwards to that PC's loopback (apps/host/services/machines/port-forward.ts), opened when a window asks where to
 * frame the page and ended once no panel shows that port. A page of this PC needs nothing, and a site is drawn only
 * by the agent's browser while an agent drives it (browser-control.ts).
 *
 * Every change of what is kept is told to whoever listens (`subscribe`): the windows hear it as a `browser-panels`
 * machine event, so a page an agent opens with no window asking shows in every window.
 */
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import {
  AGENT_PROFILE, BROWSER_PANEL_ID, BROWSER_REFUSALS, MAX_PANELS_PER_PC, VIEWER_PROFILE, browserPanelPort, browserPanelUrl, forwardedPanelUrl,
  isLocalhostPage, ownersLeft, type BrowserPanel, type BrowserPanelDisplay, type BrowserPanelOwner, type BrowserPanelPlacement, type BrowserRefusal,
} from "../../../../packages/protocol/browser-panel.ts";
import { LOCAL_MACHINE, type Machine } from "../../../../packages/protocol/machines.ts";
import type { SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { isJsonObject } from "../../platform/http.ts";
import { damagedCopy, readStateDocument, writeStateDocument } from "../../platform/state-document.ts";
import { MachineForwardError } from "../machines/port-forward.ts";

export const BROWSER_PANELS_FILE = "browser-panels.json";
/**
 * The file's version: 2 once it holds a site (`runs_in: pc`) or an owner's `placement`, which a reader of version 1
 * would drop; 1 otherwise, which every release reads. A file of a newer version is kept as it is and never written.
 */
const FILE_VERSION = 2;
const PLAIN_VERSION = 1;
const FORWARD_BIND = "127.0.0.1";
/**
 * How long a tab found only in a read taken now is held against this PC's kept roster, which may still be one read
 * before that tab was made. Until a roster shows the tab, or this long has passed, its absence proves nothing.
 */
export const ROSTER_LAG_MS = 15_000;

const OTHER_REFUSALS = {
  machine_not_found: { status: 404, message: "PC not found" },
  pane_not_found: { status: 404, message: "This pane is closed." },
  owner_only: { status: 403, message: "Only the owner, from a device signed in or paired to drive this PC, can open a port of an SSH PC." },
  machine_offline: { status: 503, message: "This PC is disconnected" },
} as const;
export type PanelRefusal = BrowserRefusal | keyof typeof OTHER_REFUSALS;

/** Why a port did not open, as a panel says it; any other reason is `browser_forward_failed`. */
const FORWARD_REFUSALS: Partial<Record<MachineForwardError["code"], PanelRefusal>> = {
  machine_not_found: "machine_not_found", machine_offline: "machine_offline", forward_not_ssh: "browser_pc_unsupported", forward_full: "browser_panels_full",
};

export class BrowserPanelRefused extends Error {
  readonly status: number;
  constructor(readonly code: PanelRefusal) {
    const { status, message } = { ...BROWSER_REFUSALS, ...OTHER_REFUSALS }[code];
    super(message);
    this.status = status;
  }
}

export interface PanelViewer {
  /** it runs on this PC: its request came over this PC's loopback, with no proxy before it */
  here: boolean;
  relay: boolean;
  /** it may have this server open a port of an SSH PC, as POST /api/machines/<id>/forward does */
  owner: boolean;
}

export interface OpenPanel {
  machineId: string;
  paneId: string;
  url: string;
  profile?: string | undefined;
  placement?: BrowserPanelPlacement | undefined;
}

export interface BrowserPanelsOptions {
  stateDir: string;
  machines(): readonly Machine[];
  /** this PC's roster read now, for a pane the kept one does not show yet */
  localSnapshot?: (() => Promise<SessionSnapshot>) | undefined;
  forward(machineId: string, remotePort: number, bind: string, signal: AbortSignal): Promise<number>;
  release(machineId: string, remotePort: number, bind: string): Promise<unknown>;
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
  /** set while an owner is held for having been read ahead: the rosters are asked again then, whether or not one changes */
  private recheck: ReturnType<typeof setTimeout> | undefined;
  private readonly path: string;
  private readonly now: () => number;
  private readonly newId: () => string;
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

  private held(id: string): KeptPanel {
    const panel = this.panels.get(id);
    if (panel === undefined) throw new BrowserPanelRefused("browser_panel_closed");
    return panel;
  }

  get(id: string): BrowserPanel {
    return shown(this.held(id));
  }

  /** The pane's tab as its PC's roster shows it; `ahead` where only a read taken now does, which the kept roster is still behind. */
  private async owner(machine: Machine, paneId: string): Promise<{ owner: KeptOwner; ahead: boolean }> {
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

  /** Ends what this keeps waiting, with the server. */
  stop(): void {
    clearTimeout(this.recheck);
    this.recheck = undefined;
  }

  /**
   * The panel showing `url` for the pane's tab: the one already open for that page with this tab among its owners, or
   * a new one. A localhost page is the pane's own PC's; a site opens on this PC alone, whose agent browser draws it.
   * Every refusal leaves what is kept as it was.
   */
  async open({ machineId, paneId, url: given, profile, placement }: OpenPanel): Promise<BrowserPanel> {
    const url = browserPanelUrl(given);
    if (url === null) throw new BrowserPanelRefused("browser_not_web");
    const drawn = drawnBy(url);
    if (profile !== undefined && profile !== drawn.profile) throw new BrowserPanelRefused("browser_profile_not_shared");
    const machine = this.options.machines().find((candidate) => candidate.id === machineId);
    if (machine === undefined) throw new BrowserPanelRefused("machine_not_found");
    if (machine.kind !== "local" && machine.kind !== "ssh") throw new BrowserPanelRefused("browser_pc_unsupported");
    if (drawn.runs_in === "pc" && machine.kind !== "local") throw new BrowserPanelRefused("browser_wrong_pc");
    if (machine.kind === "ssh" && machine.state !== "connected") throw new BrowserPanelRefused("machine_offline");
    const found = await this.owner(machine, paneId);
    const { ahead } = found;
    const owner: KeptOwner = { ...found.owner, ...(placement === undefined ? {} : { placement }) };
    let panel = [...this.panels.values()].find((kept) => kept.machine_id === machineId && kept.url === url);
    if (panel === undefined) {
      if (this.list(machineId).length >= MAX_PANELS_PER_PC) throw new BrowserPanelRefused("browser_panels_full");
      panel = { id: this.newId(), machine_id: machineId, url, ...drawn, owners: [], opened_at: this.now() };
      this.panels.set(panel.id, panel);
    }
    this.listed.add(machineId);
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

  /** Where `viewer` frames the panel's page; for a page of an SSH PC, the port this server forwards to it, opened here. */
  async display(id: string, viewer: PanelViewer, signal: AbortSignal): Promise<BrowserPanelDisplay> {
    const panel = this.held(id);
    if (viewer.relay) throw new BrowserPanelRefused("browser_relay_unsupported");
    if (panel.machine_id === LOCAL_MACHINE) return { url: panel.url };
    if (!viewer.here) throw new BrowserPanelRefused("browser_viewer_elsewhere");
    if (!viewer.owner) throw new BrowserPanelRefused("owner_only");
    let port: number;
    try { port = await this.options.forward(panel.machine_id, browserPanelPort(panel.url), FORWARD_BIND, signal); }
    catch (error) {
      if (!(error instanceof MachineForwardError) || error.code === "forward_cancelled") throw error;
      throw new BrowserPanelRefused(FORWARD_REFUSALS[error.code] ?? "browser_forward_failed");
    }
    // closed while its port was being opened: nothing shows that port now, so it is ended again
    if (!this.panels.has(id)) {
      await this.letGo([panel]);
      throw new BrowserPanelRefused("browser_panel_closed");
    }
    return { url: forwardedPanelUrl(panel.url, FORWARD_BIND, port) };
  }

  /**
   * Lets go of the panel for `tabId`, or for every tab without one. Null once no tab holds it: the panel is gone, and
   * the port forwarded for it has ended by the time this answers, one still being opened included, unless another
   * panel shows the same port or a request asked for it too.
   */
  async close(id: string, tabId?: string): Promise<BrowserPanel | null> {
    const panel = this.held(id);
    const owners = tabId === undefined ? [] : panel.owners.filter((owner) => owner.tab_id !== tabId);
    if (owners.length === panel.owners.length) return shown(panel);
    const left = this.keep(panel, owners);
    this.changed();
    if (left) return shown(panel);
    await this.letGo([panel]);
    return null;
  }

  /** Gives the panel the owners it has left; false once it has none and is gone. */
  private keep(panel: KeptPanel, owners: KeptOwner[]): boolean {
    for (const owner of panel.owners) if (!owners.some((kept) => kept.tab_id === owner.tab_id)) this.ahead.delete(`${panel.id}\n${owner.tab_id}`);
    panel.owners = owners;
    if (owners.length > 0) return true;
    this.panels.delete(panel.id);
    return false;
  }

  /** Ends the forward of each panel just removed whose port no kept panel of its PC shows; a failure is logged, not thrown. */
  private async letGo(removed: readonly KeptPanel[]): Promise<void> {
    const ending = new Map<string, Promise<unknown>>();
    for (const panel of removed) {
      if (panel.machine_id === LOCAL_MACHINE) continue;
      const port = browserPanelPort(panel.url);
      const key = `${panel.machine_id}\n${port}`;
      if (ending.has(key) || [...this.panels.values()].some((kept) => kept.machine_id === panel.machine_id && browserPanelPort(kept.url) === port)) continue;
      ending.set(key, this.options.release(panel.machine_id, port, FORWARD_BIND).catch((error: unknown) => {
        console.warn(`Could not end the port forward of a closed browser panel: ${error instanceof Error ? error.message : String(error)}`);
      }));
    }
    await Promise.all(ending.values());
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
    const removed: KeptPanel[] = [];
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
      if (owners.length === panel.owners.length && owners.every((owner, at) => sameOwner(owner, panel.owners[at]!))) continue;
      changed = true;
      if (!this.keep(panel, owners)) removed.push(panel);
    }
    if (!changed) return;
    this.changed();
    void this.letGo(removed);
  }
}
