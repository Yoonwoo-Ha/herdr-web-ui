/**
 * What makes the page in the web panel a browser panel (lib/browserPanels.ts, packages/protocol/browser-panel.ts).
 *
 * A page opened from a pane is kept by the server as the panel of that pane's tab. On a wide window the panel
 * follows its tab: it leaves the window when another tab comes in front and is back when its own does, and a
 * window that connects, reloads or opens anew shows the panel the tab in front already has. A narrow window's popup
 * is its own to open and close. Closing the page, in its header or with Back, lets the tab go of the panel, on a wide
 * window as in a popup: Back closes the page as it always did, and the tab does not show it again. A panel its tab let go of in
 * another window leaves this one when the server's panels are next read: on a reconnect, and when a tab goes.
 * A page of this PC is drawn first and the server told once its frame has loaded, so keeping it costs its first
 * display nothing.
 *
 * A page of another PC is not an address this window can frame: the server names where it is framed (a port it
 * forwards to that PC), and until it has, or when it will not, the panel says so in the page's place. A device that
 * only watches has the server keep nothing: its pages are this window's alone, as every page was before.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { isLoopbackHost } from "../../../../packages/protocol/browser-panel.ts";
import { LOCAL_MACHINE, type Machine } from "../../../../packages/protocol/machines.ts";
import type { HerdrPane } from "../../../../packages/protocol/protocol.ts";
import { browserPanels, panelFailure, type BrowserPanelStore, type PanelFailure, type ShownPanel } from "./browserPanels.ts";
import { ownAddress, panelUrl, pcPageOf, webPage as pageFor } from "./webPanel.ts";

export interface BrowserPanelOptions {
  /** what the web panel shows (lib/useWebPanel.ts) */
  page: string | null;
  /** a docked file has the panel's place */
  hidden: boolean;
  /** the page's frame has loaded */
  drawn: boolean;
  docked: boolean;
  watching: boolean;
  /** the connection to the server is up: its panels are read again each time it comes back */
  live: boolean;
  machines: readonly Pick<Machine, "id" | "state" | "snapshot">[];
  /** the selected pane and its PC: the tab in front */
  machineId: string;
  pane: Pick<HerdrPane, "pane_id" | "tab_id"> | null;
  open: (uri: string, shiftKey: boolean, machineId: string, reopening?: boolean) => boolean;
  close: (replace?: boolean) => void;
  panels?: BrowserPanelStore;
}

export interface BrowserPanelState {
  /** the PC that serves the page, and the page as that PC names it */
  servedBy: string;
  address: string;
  /** the server's panel the page is, once it keeps it */
  held: ShownPanel | null;
  /**
   * For a page of another PC: where this window frames it, or why it does not (`failure`); both null while the
   * server is asked. Null for a page of this PC, which is framed as it stands.
   */
  remote: { frame: string | null; failure: PanelFailure | null } | null;
  /** Asks the server again where the page is framed: after a refusal another try can end, and with every reload. */
  reload: () => void;
}

/** What the server said of where another PC's page is framed, for the page and the try it was asked for. */
type Answer = { page: string; tries: number } & ({ frame: string } | { failure: PanelFailure });

export function useBrowserPanel({ page, hidden, drawn, docked, watching, live, machines, machineId, pane, open, close, panels = browserPanels }: BrowserPanelOptions): BrowserPanelState | null {
  const version = useSyncExternalStore(panels.subscribe, panels.snapshot, panels.snapshot);
  const shownPage = useRef(page);
  shownPage.current = page;
  const act = useRef({ open, close });
  act.current = { open, close };
  const [tries, setTries] = useState(0);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const pc = page === null ? null : pcPageOf(page);
  const servedBy = pc?.machineId ?? LOCAL_MACHINE;
  const address = page === null ? null : pc?.address ?? ownAddress(page);
  const frontTab = pane?.tab_id ?? null;
  const frontPane = pane?.pane_id ?? null;
  // the pane in front when the page came to be shown: the one it was opened from, whose tab it is kept for, whichever
  // tab is in front by the time the server is told
  const opener = useRef<{ page: string; machineId: string; paneId: string } | null>(null);
  if (opener.current !== null && opener.current.page !== page) opener.current = null;
  if (page !== null && opener.current === null && frontPane !== null) opener.current = { page, machineId, paneId: frontPane };
  const openedFrom = opener.current;
  const held = panels.shownAs(page);
  const heldPanel = held?.panelId ?? null;

  useEffect(() => {
    if (live && !watching) void panels.refresh();
  }, [panels, live, watching]);

  // a panel whose tab a roster no longer shows is gone on the server too (it goes with its tab): its list is read
  // again, once for each such set of tabs
  const gone = useRef("");
  useEffect(() => {
    if (watching) return;
    const missing = panels.list().flatMap((panel) => {
      const roster = machines.find((machine) => machine.id === panel.machine_id);
      if (roster === undefined) return [`${panel.id}:`];
      const panes = roster.state === "connected" ? roster.snapshot?.panes : undefined;
      if (panes === undefined) return [];
      return panel.owners.filter((owner) => !panes.some((candidate) => candidate.tab_id === owner.tab_id)).map((owner) => `${panel.id}:${owner.tab_id}`);
    }).join(" ");
    if (missing === gone.current) return;
    gone.current = missing;
    if (missing !== "") void panels.refresh();
  }, [panels, machines, version, watching]);

  useEffect(() => {
    if (watching) return;
    const showing = panels.shown();
    if (showing !== null && showing.page !== page) {
      // its page left without being closed here: Back closed it, a popup or the docked page, so its tab lets go. Kept,
      // the tab in front would show it again at once and Back could never close a wide window's page
      panels.letGoShown(showing.page);
      return;
    }
    // the server keeps it no longer: its tab let go of it in another window, or went. It leaves this window too,
    // unless the server stopped keeping panels at all (an older Ovis in its place): the page is then this window's own
    if (showing !== null && !panels.keeps(showing)) {
      panels.forget();
      if (panels.offered() !== false) act.current.close(true);
      return;
    }
    // another tab came in front: the panel stays its own tab's and leaves this window. No tab in front (a roster
    // still being read) moves nothing
    if (docked && showing !== null && frontTab !== null && (showing.machineId !== machineId || showing.tabId !== frontTab)) {
      panels.forget();
      act.current.close(true);
      return;
    }
    if (page === null) {
      if (!docked || hidden || frontTab === null) return;
      const panel = panels.forTab(machineId, frontTab);
      const key = panel === undefined ? null : pageFor(panel.url, panel.machine_id, window.location, true);
      // shown whatever Web links is set to (`reopening`): that setting says where a link opens, and this page is the tab's already
      if (panel === undefined || key === null || !act.current.open(panel.url, false, panel.machine_id, true)) return;
      panels.show({ page: key, machineId: panel.machine_id, panelId: panel.id, tabId: frontTab });
      return;
    }
    if (showing !== null || address === null || openedFrom === null || openedFrom.machineId !== servedBy || panels.offered() === false) return;
    // this PC's page is framed as it stands: the server hears of it after the page is there, not before
    if (servedBy === LOCAL_MACHINE && !drawn) return;
    panels.keep(page, servedBy, openedFrom.paneId, address, () => shownPage.current === page).catch((error: unknown) => {
      // a page of this PC shows all the same, as this window's alone; another PC's has nowhere to be framed
      if (servedBy !== LOCAL_MACHINE && shownPage.current === page) setAnswer({ page, tries, failure: panelFailure(error) });
    });
  }, [panels, page, address, servedBy, docked, hidden, drawn, watching, machineId, frontTab, openedFrom, tries, version]);

  const reachable = machines.find((machine) => machine.id === servedBy)?.state === "connected";
  // asked again when its PC or this window's own connection comes back: what failed while either was away is tried anew
  useEffect(() => {
    if (page === null || servedBy === LOCAL_MACHINE || heldPanel === null || !live) return;
    let asked = true;
    panels.display(heldPanel).then((url) => {
      if (!asked) return;
      // the port is forwarded on the loopback of the PC that runs the server: a window anywhere else has no such port,
      // whatever was answered
      const frame = isLoopbackHost(window.location.hostname) ? panelUrl(url, window.location) : null;
      setAnswer(frame === null ? { page, tries, failure: "browser_viewer_elsewhere" } : { page, tries, frame });
    }, (error: unknown) => {
      if (asked) setAnswer({ page, tries, failure: panelFailure(error) });
    });
    return () => { asked = false; };
  }, [panels, page, servedBy, heldPanel, tries, reachable, live]);

  if (page === null || address === null) return null;
  const reload = (): void => setTries((count) => count + 1);
  if (pc === null) return { servedBy, address, held, remote: null, reload };
  const said = answer !== null && answer.page === page && answer.tries === tries ? answer : null;
  // nothing the server could keep it for: this device only watches, the server keeps no panels, or the pane it was
  // opened from is another PC's
  const failure: PanelFailure | null = watching ? "read_only"
    : said !== null && "failure" in said ? said.failure
    : held !== null ? null
    : panels.offered() === false ? "unoffered"
    : openedFrom !== null && openedFrom.machineId !== servedBy ? "pane_not_found"
    : null;
  return { servedBy, address, held, remote: { frame: failure === null && said !== null && "frame" in said ? said.frame : null, failure }, reload };
}
