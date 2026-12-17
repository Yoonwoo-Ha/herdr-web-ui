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
 */
import { ApiError, routeMissing } from "@ovis/sdk/host";
import { isBrowserRefusal, type BrowserPanel, type BrowserRefusal } from "../../../../packages/protocol/browser-panel.ts";
import { host } from "./host.ts";

const OTHER_FAILURES = ["pane_not_found", "machine_not_found", "machine_offline", "owner_only", "read_only"] as const;
/**
 * Why a panel is not shown: the server's refusal by its code, `unoffered` for a server without the routes (an
 * older Ovis), or `unanswered` for a request that got no answer of these.
 */
export type PanelFailure = BrowserRefusal | (typeof OTHER_FAILURES)[number] | "unoffered" | "unanswered";

export function panelFailure(error: unknown): PanelFailure {
  if (routeMissing(error)) return "unoffered";
  const code = error instanceof ApiError ? error.code : null;
  if (isBrowserRefusal(code)) return code;
  return OTHER_FAILURES.find((known) => known === code) ?? "unanswered";
}

/** The page the web panel shows, by its key there (lib/webPanel.ts), as the panel the server keeps for `tabId`. */
export interface ShownPanel { page: string; machineId: string; panelId: string; tabId: string }

type Requests = Pick<typeof host.browser, "list" | "open" | "display" | "close">;

/** `panels` with `tabId` holding that panel no longer; a panel no tab holds is gone. */
const lessTab = (panels: readonly BrowserPanel[], panelId: string, tabId: string): BrowserPanel[] => panels.flatMap((panel) => {
  if (panel.id !== panelId) return [panel];
  const owners = panel.owners.filter((owner) => owner.tab_id !== tabId);
  return owners.length === 0 ? [] : [{ ...panel, owners }];
});
const holdKey = (panelId: string, tabId: string): string => `${panelId}\n${tabId}`;

export class BrowserPanelStore {
  private panels: readonly BrowserPanel[] = [];
  private offer: boolean | null = null;
  private showing: ShownPanel | null = null;
  private version = 0;
  /** counts what this window opened and closed, and what another window did (`readAgain`): a list read before one of them is read again, not applied */
  private edits = 0;
  /** how many lists the server answered that were taken */
  private listed = 0;
  /**
   * The holds another window of this browser ended by closing a page in the layout (`endedElsewhere`), by panel and
   * tab. The server may answer a list before it has heard of that close, so such a hold is taken out of every list
   * read, and of what the server answers an open with, until a list shows it no longer.
   */
  private readonly ended = new Set<string>();
  private reading: Promise<void> | null = null;
  private readonly keeping = new Map<string, Promise<ShownPanel | null>>();
  /** the closes still on their way: a list the server reads before one of them takes effect still holds what was let go */
  private readonly leaving = new Set<Promise<void>>();
  private readonly listeners = new Set<() => void>();

  constructor(private readonly requests: Requests = host.browser) {}

  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  snapshot = (): number => this.version;

  private changed(): void {
    this.version += 1;
    for (const listener of [...this.listeners]) listener();
  }

  /** null until the server answered; false where it keeps no panels (an older Ovis, a server that manages no PCs). */
  offered(): boolean | null { return this.offer; }
  list(): readonly BrowserPanel[] { return this.panels; }
  shown(): ShownPanel | null { return this.showing; }
  shownAs(page: string | null): ShownPanel | null { return this.showing !== null && this.showing.page === page ? this.showing : null; }
  /** Whether the server's list, as last read, still has that panel held by that tab. */
  keeps({ panelId, tabId }: Pick<ShownPanel, "panelId" | "tabId">): boolean {
    return this.panels.some((panel) => panel.id === panelId && panel.owners.some((owner) => owner.tab_id === tabId));
  }
  /**
   * How many lists were read from the server so far. Only one read after a panel was learned of some other way (the
   * layout names it, lib/docPanels.ts) says whether the server still keeps that panel.
   */
  reads(): number { return this.listed; }

  /** The panels `tabId` holds on that PC, the one opened last at the end. */
  forTab(machineId: string, tabId: string): BrowserPanel[] {
    return this.panels.filter((panel) => panel.machine_id === machineId && panel.owners.some((owner) => owner.tab_id === tabId)).sort((a, b) => a.opened_at - b.opened_at);
  }

  /**
   * Reads the server's list, one read at a time, once every close this window sent has been answered: a list is taken
   * only where nothing was let go while it was read. A read that fails otherwise leaves what was read before.
   */
  refresh(): Promise<void> {
    this.reading ??= (async () => {
      try {
        for (;;) {
          while (this.leaving.size > 0) await Promise.all(this.leaving);
          const edits = this.edits;
          let panels: unknown;
          try { panels = await this.requests.list(); } catch (error) {
            if (routeMissing(error)) { this.offer = false; this.panels = []; this.changed(); }
            return;
          }
          if (edits !== this.edits || this.leaving.size > 0) continue;
          this.offer = Array.isArray(panels);
          const read = Array.isArray(panels) ? panels as BrowserPanel[] : [];
          // the server's own word: a hold its list shows no longer was closed there, and what ended it in another window is past
          for (const key of [...this.ended]) if (!read.some((panel) => panel.owners.some((owner) => holdKey(panel.id, owner.tab_id) === key))) this.ended.delete(key);
          this.panels = this.withoutEnded(read);
          this.listed += 1;
          this.changed();
          return;
        }
      } finally {
        // free as the read ends, not a turn later: whoever hears of this list and asks for one read after it (`readAgain`) starts that read
        this.reading = null;
      }
    })();
    return this.reading;
  }

  /**
   * The server says its list changed (a `browser-panels` machine event): an agent opened or closed a page with no
   * window asking. A window that reads the list, or is reading it now, reads it again: a read on its way may have been
   * answered before the change. One that never read it (it only watches) has none to.
   */
  changedOnServer(): void {
    if (this.offer === true || this.reading !== null) void this.readAgain();
  }

  /** Reads the list anew for a change another window made: a read already on its way started before it, and is not applied. */
  readAgain(): Promise<void> {
    this.edits += 1;
    return this.refresh();
  }

  /**
   * `read` without the holds another window ended. Only a list the server answered retires one (`refresh`): what this
   * window keeps is filtered already, and says nothing of what the server has heard.
   */
  private withoutEnded(read: readonly BrowserPanel[]): readonly BrowserPanel[] {
    let panels = read;
    for (const key of this.ended) {
      const [panelId, tabId] = key.split("\n") as [string, string];
      panels = lessTab(panels, panelId, tabId);
    }
    return panels;
  }

  /**
   * Another window of this browser closed the page the layout knew as that panel (lib/docPanels.ts): `tabId` holds it
   * no longer in this window either, at once, whatever a list the server answers before it has heard of that close
   * still says.
   */
  endedElsewhere(panelId: string, tabId: string): void {
    this.ended.add(holdKey(panelId, tabId));
    this.edits += 1;
    if (!this.keeps({ panelId, tabId })) return;
    this.panels = lessTab(this.panels, panelId, tabId);
    this.changed();
  }

  /**
   * The layout shows that panel's page for `tabId` again after another window had closed it: that close is past, and
   * the lists read from now on are taken as the server answers them.
   */
  reopened(panelId: string, tabId: string): void {
    this.ended.delete(holdKey(panelId, tabId));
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
      asked = this.requests.open({ machine_id: machineId, pane_id: paneId, url: address }).then((panel) => {
        this.edits += 1;
        this.offer = true;
        const tabId = panel.owners.find((owner) => owner.pane_id === paneId)?.tab_id ?? panel.owners.at(-1)?.tab_id;
        const mine = tabId !== undefined && wanted(tabId);
        // the tab holds the page again, by this window's own asking: what ended that hold in another window is past
        if (mine) this.ended.delete(holdKey(panel.id, tabId));
        this.panels = this.withoutEnded([...this.panels.filter((kept) => kept.id !== panel.id), panel]);
        if (tabId === undefined) { this.changed(); return null; }
        if (!mine) { this.letGo(panel.id, tabId); return null; }
        const shown: ShownPanel = { page, machineId, panelId: panel.id, tabId };
        if (placed) this.changed();
        else this.show(shown);
        return shown;
      }, (error: unknown) => {
        if (routeMissing(error) && this.offer !== false) { this.offer = false; this.changed(); }
        throw error;
      }).finally(() => { this.keeping.delete(key); });
      this.keeping.set(key, asked);
    }
    return asked;
  }

  /** Where this window frames the panel's page, as the server says; for a page of an SSH PC it opens the port then. */
  async display(panelId: string): Promise<string> {
    return (await this.requests.display(panelId)).url;
  }

  /**
   * The tab lets go of the panel, in what this window keeps at once and then on the server. A server that could not
   * be told still holds it: the list is read again, and the panel shows again with it.
   */
  letGo(panelId: string, tabId: string): void {
    this.edits += 1;
    this.panels = lessTab(this.panels, panelId, tabId);
    this.changed();
    const left: Promise<void> = this.requests.close(panelId, tabId).then(() => true, (error: unknown) => panelFailure(error) === "browser_panel_closed").then((gone) => {
      this.leaving.delete(left);
      if (!gone) void this.refresh();
    });
    this.leaving.add(left);
  }

  /** The tab lets go of the panel `page` was shown as; nothing for a page the server never kept. */
  letGoShown(page: string | null): void {
    const shown = this.shownAs(page);
    if (shown === null) return;
    this.showing = null;
    this.letGo(shown.panelId, shown.tabId);
  }
}

export const browserPanels = new BrowserPanelStore();
