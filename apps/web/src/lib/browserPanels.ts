/**
 * The browser panels the server keeps (packages/protocol/browser-panel.ts), as this window last read them, and the
 * requests that open, show and close one. The server's list is the truth: a panel belongs to a tab there, so a
 * reload, another window and a restart of the server all find it. What this window changes itself it applies at
 * once, so a tab that just let go of its panel is not shown it again while the server is told.
 *
 * The web panel shows one page (lib/useWebPanel.ts). `shown` says which of the server's panels that page is, once
 * the server keeps it: closing the page then lets its tab go of the panel, and a page the server does not keep
 * (it could not be asked, or this device only watches) is a page of this window alone, as every page was before.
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

export class BrowserPanelStore {
  private panels: readonly BrowserPanel[] = [];
  private offer: boolean | null = null;
  private showing: ShownPanel | null = null;
  private version = 0;
  /** counts what this window opened and closed: a list read before one of them is read again, not applied */
  private edits = 0;
  private reading: Promise<void> | null = null;
  private readonly keeping = new Map<string, Promise<void>>();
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
  keeps({ panelId, tabId }: ShownPanel): boolean {
    return this.panels.some((panel) => panel.id === panelId && panel.owners.some((owner) => owner.tab_id === tabId));
  }

  /** The panel `tabId` holds, the one opened last where it holds several. */
  forTab(machineId: string, tabId: string): BrowserPanel | undefined {
    let found: BrowserPanel | undefined;
    for (const panel of this.panels) {
      if (panel.machine_id !== machineId || !panel.owners.some((owner) => owner.tab_id === tabId)) continue;
      if (found === undefined || panel.opened_at >= found.opened_at) found = panel;
    }
    return found;
  }

  /**
   * Reads the server's list, one read at a time, once every close this window sent has been answered: a list is taken
   * only where nothing was let go while it was read. A read that fails otherwise leaves what was read before.
   */
  refresh(): Promise<void> {
    this.reading ??= (async () => {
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
        this.panels = Array.isArray(panels) ? panels as BrowserPanel[] : [];
        this.changed();
        return;
      }
    })().finally(() => { this.reading = null; });
    return this.reading;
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
   * Has the server keep `page` as the panel of the tab `paneId` is in, and takes it as what this window shows.
   * `wanted` is asked once the server answered: a page closed or replaced meanwhile is let go of again. One
   * request for a page and a pane at a time; the server's refusal rejects.
   */
  keep(page: string, machineId: string, paneId: string, address: string, wanted: () => boolean): Promise<void> {
    const key = `${machineId}\n${paneId}\n${page}`;
    let asked = this.keeping.get(key);
    if (asked === undefined) {
      asked = this.requests.open({ machine_id: machineId, pane_id: paneId, url: address }).then((panel) => {
        this.edits += 1;
        this.offer = true;
        this.panels = [...this.panels.filter((kept) => kept.id !== panel.id), panel];
        const tabId = panel.owners.find((owner) => owner.pane_id === paneId)?.tab_id ?? panel.owners.at(-1)?.tab_id;
        if (tabId === undefined) { this.changed(); return; }
        if (wanted()) this.show({ page, machineId, panelId: panel.id, tabId });
        else this.letGo(panel.id, tabId);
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
    this.panels = this.panels.flatMap((panel) => {
      if (panel.id !== panelId) return [panel];
      const owners = panel.owners.filter((owner) => owner.tab_id !== tabId);
      return owners.length === 0 ? [] : [{ ...panel, owners }];
    });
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
