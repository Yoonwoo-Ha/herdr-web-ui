/**
 * The browser panels the server keeps (packages/protocol/browser-panel.ts), as this window last read them, and the
 * requests that open, show and close one. The server's list is the truth: a panel belongs to a tab there, so a
 * reload, another window and a restart of the server all find it. What this window changes itself it applies at
 * once, so a tab that just let go of its panel is not shown it again while the server is told.
 *
 * The web panel shows one page (lib/useWebPanel.ts). `shown` says which of the server's panels that page is, once
 * the server keeps it: closing the page then lets its tab go of the panel, and a page the server does not keep
 * (it could not be asked, or this device only watches) is a page of this window alone, as every page was before.
 *
 * A page that stands in a pane's own panel instead (lib/docPanels.ts) is kept the same way, for that pane's tab, and
 * is no `shown` of the window's: there may be several, each its pane's. The layout knows such a page as the panel the
 * server keeps it as, so its tab lets go of that panel when the layout shows the page no longer (`letGo`), and where
 * another window of this browser closed it, its tab's hold ends here at once too (`endedElsewhere`).
 *
 * A paired PC (relay, address: packages/protocol/machines.ts pairedPc) runs its own Ovis, which keeps the panels its
 * agents open beside its panes; the server keeps none for it. Each such PC's list is read through the server
 * (`trackPcs`, `refreshPc`) and kept apart from the server's own: a panel's ID names a panel of the Ovis that keeps it
 * alone, so every request about a panel goes to the list of the PC whose page it is. Such a panel is only ever placed
 * beside a pane (lib/useBrowserPanel.ts), and this window never asks that PC to open one.
 */
import { ApiError, routeMissing } from "@ovis/sdk/host";
import { isBrowserRefusal, pcPanels, type BrowserPanel, type BrowserRefusal } from "../../../../packages/protocol/browser-panel.ts";
import { host } from "./host.ts";

const OTHER_FAILURES = ["pane_not_found", "machine_not_found", "machine_offline", "owner_only", "read_only"] as const;
/**
 * Why a panel is not shown: the server's refusal by its code, `unoffered` for a server without the routes (an
 * older Ovis), `unanswered` for a request that got no answer of these, and `pc_page` for a page a paired PC serves on
 * its own localhost, which only the agent's browser there draws for this window.
 */
export type PanelFailure = BrowserRefusal | (typeof OTHER_FAILURES)[number] | "unoffered" | "unanswered" | "pc_page";

export function panelFailure(error: unknown): PanelFailure {
  if (routeMissing(error)) return "unoffered";
  const code = error instanceof ApiError ? error.code : null;
  if (isBrowserRefusal(code)) return code;
  return OTHER_FAILURES.find((known) => known === code) ?? "unanswered";
}

/** The page the web panel shows, by its key there (lib/webPanel.ts), as the panel the server keeps for `tabId`. */
export interface ShownPanel { page: string; machineId: string; panelId: string; tabId: string }

type Requests = Pick<typeof host.browser, "list" | "open" | "display" | "close">;
/** what this window asks of a paired PC's own panels: its list, a close, and the control a placed page shows (lib/useBrowserControl.ts) */
export type PcRequests = Pick<typeof host.browser, "list" | "close" | "controlState" | "input" | "handBack">;

/** `panels` with `tabId` holding that panel no longer; a panel no tab holds is gone. */
const lessTab = (panels: readonly BrowserPanel[], panelId: string, tabId: string): BrowserPanel[] => panels.flatMap((panel) => {
  if (panel.id !== panelId) return [panel];
  const owners = panel.owners.filter((owner) => owner.tab_id !== tabId);
  return owners.length === 0 ? [] : [{ ...panel, owners }];
});
const holdKey = (panelId: string, tabId: string): string => `${panelId}\n${tabId}`;

/** One Ovis's panels as this window last read them: the server's own (`pc` null), or a paired PC's own Ovis's. */
class Kept<R extends Pick<Requests, "list" | "close">> {
  panels: readonly BrowserPanel[] = [];
  offer: boolean | null = null;
  /** counts what this window opened and closed, and what another window did (`readAgain`): a list read before one of them is read again, not applied */
  edits = 0;
  /** how many lists that Ovis answered that were taken */
  listed = 0;
  /**
   * The holds another window of this browser ended by closing a page in the layout (`endedElsewhere`), by panel and
   * tab. The server may answer a list before it has heard of that close, so such a hold is taken out of every list
   * read, and of what the server answers an open with, until a list shows it no longer.
   */
  readonly ended = new Set<string>();
  reading: Promise<void> | null = null;
  /** this window reads the list, whether or not a read was answered yet: a change told is read again */
  requested = false;
  /** the closes still on their way: a list the server reads before one of them takes effect still holds what was let go */
  readonly leaving = new Set<Promise<void>>();

  constructor(readonly requests: R, readonly pc: string | null) {}

  /**
   * `read` without the holds another window ended. Only a list the server answered retires one (`read`): what this
   * window keeps is filtered already, and says nothing of what the server has heard.
   */
  withoutEnded(read: readonly BrowserPanel[]): readonly BrowserPanel[] {
    let panels = read;
    for (const key of this.ended) {
      const [panelId, tabId] = key.split("\n") as [string, string];
      panels = lessTab(panels, panelId, tabId);
    }
    return panels;
  }

  keeps(panelId: string, tabId: string): boolean {
    return this.panels.some((panel) => panel.id === panelId && panel.owners.some((owner) => owner.tab_id === tabId));
  }
}

export class BrowserPanelStore {
  private readonly own: Kept<Requests>;
  /** the paired PCs whose own Ovis keeps their panels, by machine ID (`trackPcs`) */
  private readonly pcs = new Map<string, Kept<PcRequests>>();
  /**
   * The paired PCs the roster named no longer: a late word about one of their panels (another window's close, a page
   * the layout let go of) names no panel of the server's, whatever its ID, and is let be until the roster names that
   * PC again.
   */
  private readonly gone = new Set<string>();
  private readonly nowhere = new Kept<Pick<Requests, "list" | "close">>({
    list: () => Promise.reject(new Error("no PC keeps these panels")), close: () => Promise.reject(new Error("no PC keeps these panels")),
  }, null);
  private showing: ShownPanel | null = null;
  private version = 0;
  private readonly keeping = new Map<string, Promise<ShownPanel | null>>();
  private readonly listeners = new Set<() => void>();

  constructor(requests: Requests = host.browser, private readonly pcRequests: (machineId: string) => PcRequests = host.pcBrowser) {
    this.own = new Kept(requests, null);
  }

  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  snapshot = (): number => this.version;

  private changed(): void {
    this.version += 1;
    for (const listener of [...this.listeners]) listener();
  }

  /**
   * The list that holds `machineId`'s panels: that PC's own where it keeps them itself, none for a paired PC the roster
   * named no longer (`gone`), else the server's.
   */
  private keeper(machineId: string | undefined): Kept<Pick<Requests, "list" | "close">> {
    if (machineId === undefined) return this.own;
    return this.pcs.get(machineId) ?? (this.gone.has(machineId) ? this.nowhere : this.own);
  }

  /**
   * null until it answered; false where it keeps no panels (an older Ovis, a server that manages no PCs). The server's
   * own, or that of the Ovis that keeps `machineId`'s panels.
   */
  offered(machineId?: string): boolean | null { return this.keeper(machineId).offer; }
  /** The server's own list, or the list that holds `machineId`'s panels (which may hold other PCs' too). */
  list(machineId?: string): readonly BrowserPanel[] { return this.keeper(machineId).panels; }
  /** Every panel this window knows of: the server's own, then each paired PC's. */
  all(): readonly BrowserPanel[] { return [this.own, ...this.pcs.values()].flatMap((kept) => kept.panels); }
  /** Whether `machineId` is a paired PC whose own Ovis keeps its panels (`trackPcs`). */
  keptByPc(machineId: string): boolean { return this.pcs.has(machineId); }
  /** What the control of a panel of `machineId` is asked of: that PC's own Ovis, through the server; null for the server's own. */
  pcRequestsOf(machineId: string): PcRequests | null { return this.pcs.get(machineId)?.requests ?? null; }
  shown(): ShownPanel | null { return this.showing; }
  shownAs(page: string | null): ShownPanel | null { return this.showing !== null && this.showing.page === page ? this.showing : null; }
  /** Whether the list, as last read, still has that panel held by that tab: the server's, or that PC's own (`machineId`). */
  keeps({ machineId, panelId, tabId }: Pick<ShownPanel, "panelId" | "tabId"> & { machineId?: string }): boolean {
    return this.keeper(machineId).keeps(panelId, tabId);
  }
  /**
   * How many lists were read from the server, or the PC that keeps `machineId`'s panels, so far. Only one read after a
   * panel was learned of some other way (the layout names it, lib/docPanels.ts) says whether it still keeps that panel.
   */
  reads(machineId?: string): number { return this.keeper(machineId).listed; }

  /** The panels `tabId` holds on that PC, the one opened last at the end. */
  forTab(machineId: string, tabId: string): BrowserPanel[] {
    return this.keeper(machineId).panels.filter((panel) => panel.machine_id === machineId && panel.owners.some((owner) => owner.tab_id === tabId)).sort((a, b) => a.opened_at - b.opened_at);
  }

  /**
   * The paired PCs, by machine ID, whose own Ovis keeps their panels, as the roster names them now, and every PC it
   * names (`listed`). One named for the first time is read on `refreshPc`; one no longer named takes what was read of
   * it along, and is no PC whose panels the server keeps either until the roster names it again.
   */
  trackPcs(ids: Iterable<string>, listed: Iterable<string> = []): void {
    const named = new Set(ids);
    for (const id of listed) this.gone.delete(id);
    let moved = false;
    for (const id of [...this.pcs.keys()]) {
      if (named.has(id)) continue;
      this.pcs.delete(id);
      this.gone.add(id);
      moved = true;
    }
    for (const id of named) {
      this.gone.delete(id);
      if (this.pcs.has(id)) continue;
      this.pcs.set(id, new Kept(this.pcRequests(id), id));
      moved = true;
    }
    // a page that stands beside a pane of a PC named now is that PC's own panel from here on (lib/useBrowserPanel.ts)
    if (moved) this.changed();
  }

  /**
   * Reads the server's list, one read at a time, once every close this window sent has been answered: a list is taken
   * only where nothing was let go while it was read. A read that fails otherwise leaves what was read before.
   */
  refresh(): Promise<void> {
    return this.read(this.own);
  }

  /** Reads the list a paired PC's own Ovis keeps (`trackPcs`), as `refresh` reads the server's; nothing for another PC. */
  refreshPc(machineId: string): Promise<void> {
    const kept = this.pcs.get(machineId);
    return kept === undefined ? Promise.resolve() : this.read(kept);
  }

  private read(kept: Kept<Pick<Requests, "list" | "close">>): Promise<void> {
    kept.requested = true;
    kept.reading ??= (async () => {
      try {
        for (;;) {
          while (kept.leaving.size > 0) await Promise.all(kept.leaving);
          const edits = kept.edits;
          let panels: unknown;
          try { panels = await kept.requests.list(); } catch (error) {
            if (routeMissing(error) && this.current(kept)) { kept.offer = false; kept.panels = []; this.changed(); return; }
            // a change told while this read was on its way is read again: the read that went unanswered said nothing of it
            if (edits !== kept.edits && this.current(kept)) continue;
            return;
          }
          if (edits !== kept.edits || kept.leaving.size > 0) continue;
          // a PC the roster names no longer: what was read of it is gone with it
          if (!this.current(kept)) return;
          kept.offer = Array.isArray(panels);
          const listed = Array.isArray(panels) ? panels as BrowserPanel[] : [];
          // a paired PC names its own pages `local`, and the panels it keeps for PCs of its own are not this window's
          const read = kept.pc === null ? listed : pcPanels(kept.pc, listed);
          // the server's own word: a hold its list shows no longer was closed there, and what ended it in another window is past
          for (const key of [...kept.ended]) if (!read.some((panel) => panel.owners.some((owner) => holdKey(panel.id, owner.tab_id) === key))) kept.ended.delete(key);
          kept.panels = kept.withoutEnded(read);
          kept.listed += 1;
          this.changed();
          return;
        }
      } finally {
        // free as the read ends, not a turn later: whoever hears of this list and asks for one read after it (`readAgain`) starts that read
        kept.reading = null;
      }
    })();
    return kept.reading;
  }

  private current(kept: Kept<Pick<Requests, "list" | "close">>): boolean {
    return kept.pc === null || this.pcs.get(kept.pc) === kept;
  }

  /**
   * The server says its list changed (a `browser-panels` machine event): an agent opened or closed a page with no
   * window asking. A window that reads the list, or is reading it now, reads it again: a read on its way may have been
   * answered before the change. One that never read it (it only watches) has none to.
   */
  changedOnServer(): void {
    this.changedIn(this.own);
  }

  /** A paired PC says its own panels changed (its `browser-panels` frame, heard through the server): as `changedOnServer`. */
  changedOnPc(machineId: string): void {
    const kept = this.pcs.get(machineId);
    if (kept !== undefined) this.changedIn(kept);
  }

  /**
   * The server's stream of what its PCs say opened anew: a paired PC's word sent while it was down was lost, so every
   * paired PC's list this window reads is read again.
   */
  changedOnPcs(): void {
    for (const kept of this.pcs.values()) this.changedIn(kept);
  }

  /** Read again where this window reads the list, a read that went unanswered included; never where it keeps none. */
  private changedIn(kept: Kept<Pick<Requests, "list" | "close">>): void {
    if (kept.offer === true || (kept.requested && kept.offer !== false)) {
      kept.edits += 1;
      void this.read(kept);
    }
  }

  /**
   * Reads the list anew for a change another window made: a read already on its way started before it, and is not
   * applied. The server's own, or that of the PC that keeps `machineId`'s panels.
   */
  readAgain(machineId?: string): Promise<void> {
    const kept = this.keeper(machineId);
    if (kept === this.nowhere) return Promise.resolve();
    kept.edits += 1;
    return this.read(kept);
  }

  /**
   * Another window of this browser closed the page the layout knew as that panel (lib/docPanels.ts): `tabId` holds it
   * no longer in this window either, at once, whatever a list the server answers before it has heard of that close
   * still says. `machineId`: the PC whose page it is, which names the list it is in.
   */
  endedElsewhere(panelId: string, tabId: string, machineId?: string): void {
    const kept = this.keeper(machineId);
    if (kept === this.nowhere) return;
    kept.ended.add(holdKey(panelId, tabId));
    kept.edits += 1;
    if (!kept.keeps(panelId, tabId)) return;
    kept.panels = lessTab(kept.panels, panelId, tabId);
    this.changed();
  }

  /**
   * The layout shows that panel's page for `tabId` again after another window had closed it: that close is past, and
   * the lists read from now on are taken as the server answers them.
   */
  reopened(panelId: string, tabId: string, machineId?: string): void {
    this.keeper(machineId).ended.delete(holdKey(panelId, tabId));
  }

  show(shown: ShownPanel): void {
    this.showing = shown;
    this.changed();
  }

  /** The window no longer shows that panel; it stays its tab's on the server. */
  forget(): void {
    if (this.showing === null) return;
    this.showing = null;
    this.changed();
  }

  /**
   * Has the server keep `page` as the panel of the tab `paneId` is in, and takes it as what this window shows; a
   * page `placed` in that pane's own panel is not the window's to show, and is only answered with.
   * `wanted` is asked once the server answered, with the tab it keeps the page for: a page closed or replaced
   * meanwhile is let go of again. One request for a page and a pane at a time; the server's refusal rejects.
   */
  keep(page: string, machineId: string, paneId: string, address: string, wanted: (tabId: string) => boolean, placed = false): Promise<ShownPanel | null> {
    const key = `${machineId}\n${paneId}\n${page}`;
    let asked = this.keeping.get(key);
    if (asked === undefined) {
      const own = this.own;
      asked = own.requests.open({ machine_id: machineId, pane_id: paneId, url: address }).then((panel) => {
        own.edits += 1;
        own.offer = true;
        const tabId = panel.owners.find((owner) => owner.pane_id === paneId)?.tab_id ?? panel.owners.at(-1)?.tab_id;
        const mine = tabId !== undefined && wanted(tabId);
        // the tab holds the page again, by this window's own asking: what ended that hold in another window is past
        if (mine) own.ended.delete(holdKey(panel.id, tabId));
        own.panels = own.withoutEnded([...own.panels.filter((kept) => kept.id !== panel.id), panel]);
        if (tabId === undefined) { this.changed(); return null; }
        if (!mine) { this.letGo(panel.id, tabId); return null; }
        const shown: ShownPanel = { page, machineId, panelId: panel.id, tabId };
        if (placed) this.changed();
        else this.show(shown);
        return shown;
      }, (error: unknown) => {
        if (routeMissing(error) && own.offer !== false) { own.offer = false; this.changed(); }
        throw error;
      }).finally(() => { this.keeping.delete(key); });
      this.keeping.set(key, asked);
    }
    return asked;
  }

  /** Where this window frames the panel's page, as the server says; for a page of an SSH PC it opens the port then. */
  async display(panelId: string): Promise<string> {
    return (await this.own.requests.display(panelId)).url;
  }

  /**
   * The tab lets go of the panel, in what this window keeps at once and then on the server, or on the PC whose own
   * Ovis keeps it (`machineId`, the PC whose page it is). One that could not be told still holds it: the list is read
   * again, and the panel shows again with it.
   */
  letGo(panelId: string, tabId: string, machineId?: string): void {
    const kept = this.keeper(machineId);
    if (kept === this.nowhere) return;
    kept.edits += 1;
    kept.panels = lessTab(kept.panels, panelId, tabId);
    this.changed();
    const left: Promise<void> = kept.requests.close(panelId, tabId).then(() => true, (error: unknown) => panelFailure(error) === "browser_panel_closed").then((gone) => {
      kept.leaving.delete(left);
      if (!gone) void this.read(kept);
    });
    kept.leaving.add(left);
  }

  /** The tab lets go of the panel `page` was shown as; nothing for a page the server never kept. */
  letGoShown(page: string | null): void {
    const shown = this.shownAs(page);
    if (shown === null) return;
    this.showing = null;
    this.letGo(shown.panelId, shown.tabId, shown.machineId);
  }
}

export const browserPanels = new BrowserPanelStore();
