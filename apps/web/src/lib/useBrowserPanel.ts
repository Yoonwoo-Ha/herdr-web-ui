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
 *
 * Where Open files is In a split, a wide window places the page in the tab of the pane it was opened from instead, as
 * a tab of that pane's own panel (lib/docPanels.ts), and each such page is a panel of its own here (`placed`). The
 * layout says where the page stands: it is with its tab whichever tab is in front, closing its tab there lets the
 * pane's tab go of it, and other windows of this browser draw it as they draw every change of the layout. Whether it
 * stands is the server's to say. The layout knows each page as the panel the server keeps it as (`panelId`), and only
 * a page opened in this window is asked of the server: one the layout brings, from this browser's storage or from
 * another of its windows, is kept already or not at all, and asking again would bring back a page another device
 * closed. The window's own panel does what a window does once, whatever it shows: it reads the server's panels,
 * places the ones a tab holds that this browser's layout does not show yet, takes out of the layout what the server
 * keeps no longer, tells the server what the layout let go of, and takes a page another window closed for closed,
 * whichever of the two the server hears of first.
 *
 * A paired PC's own Ovis keeps the panels its agents open there (lib/browserPanels.ts). The window's own panel reads
 * each such PC's list when it connects and places its panels beside their panes as it places the server's; it never
 * shows one in its own place. Such a page is framed by no window: the agent's browser on that PC draws it while an
 * agent drives it (`keeper`, components/BrowserPanelSlot.tsx), and closing it lets go of it on that PC.
 */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { isLoopbackHost, type BrowserPanel } from "../../../../packages/protocol/browser-panel.ts";
import { LOCAL_MACHINE, pairedPc, type Machine } from "../../../../packages/protocol/machines.ts";
import type { HerdrPane } from "../../../../packages/protocol/protocol.ts";
import { browserPanels, panelFailure, type BrowserPanelStore, type PanelFailure, type ShownPanel } from "./browserPanels.ts";
import { docPanels, type DocPanels } from "./docPanels.ts";
import { pageAddress, panelUrl, pcPageOf, siteOf, webPage as pageFor } from "./webPanel.ts";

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
  /** `kind`: a paired PC's own Ovis keeps its panels (lib/browserPanels.ts); a row without one is not such a PC */
  machines: readonly (Pick<Machine, "id" | "state" | "snapshot"> & Partial<Pick<Machine, "kind">>)[];
  /** the selected pane and its PC: the tab in front */
  machineId: string;
  pane: Pick<HerdrPane, "pane_id" | "tab_id"> | null;
  open: (uri: string, shiftKey: boolean, machineId: string, reopening?: boolean) => boolean;
  close: (replace?: boolean) => void;
  /**
   * The page stands in the panel of `pane`'s own tab (lib/docPanels.ts), not in the window's one place: `pane` and
   * `machineId` are the pane it stands beside and that pane's PC, whichever pane is in front.
   */
  placed?: boolean;
  /** a placed page: the panel the layout knows it as, once the server kept it */
  panelId?: string | undefined;
  /**
   * Puts the panel `tabId` holds where this window's layout places pages, where it does: true once it stands there,
   * and it is then not shown in the window's own place. Asked of the window's own panel only.
   */
  place?: ((panel: BrowserPanel, tabId: string) => boolean) | undefined;
  panels?: BrowserPanelStore;
  layout?: Pick<DocPanels, "onLeft" | "onOutside" | "holds" | "asked" | "kept" | "pages" | "dropped">;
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
  /**
   * The paired PC whose own Ovis keeps the panel (lib/browserPanels.ts): its control is asked of that PC, and no window
   * frames its page, a localhost page of that PC included (`remote` is null). Null for a panel the server keeps.
   */
  keeper: string | null;
  /** that PC is connected now: its control is read only then (components/BrowserPanelSlot.tsx) */
  keeperLive: boolean;
  /** Asks the server again where the page is framed: after a refusal another try can end, and with every reload. */
  reload: () => void;
}

/** Whether `tabId` holds the panel beside a pane of its own, as an agent placed it (packages/protocol/browser-panel.ts). */
const besidePane = (panel: BrowserPanel, tabId: string): boolean => panel.owners.some((owner) => owner.tab_id === tabId && owner.placement === "pane");

/** What the server said of where another PC's page is framed, for the page and the try it was asked for. */
type Answer = { page: string; tries: number } & ({ frame: string } | { failure: PanelFailure });

export function useBrowserPanel({ page, hidden, drawn, docked, watching, live, machines, machineId, pane, open, close, placed = false, panelId, place, panels = browserPanels, layout = docPanels }: BrowserPanelOptions): BrowserPanelState | null {
  const version = useSyncExternalStore(panels.subscribe, panels.snapshot, panels.snapshot);
  const shownPage = useRef(page);
  shownPage.current = page;
  const act = useRef({ open, close, place });
  act.current = { open, close, place };
  const [tries, setTries] = useState(0);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const pc = page === null ? null : pcPageOf(page);
  const servedBy = pc?.machineId ?? LOCAL_MACHINE;
  const address = page === null ? null : pageAddress(page);
  const frontTab = pane?.tab_id ?? null;
  const frontPane = pane?.pane_id ?? null;
  // the pane in front when the page came to be shown: the one it was opened from, whose tab it is kept for, whichever
  // tab is in front by the time the server is told
  const opener = useRef<{ page: string; machineId: string; paneId: string } | null>(null);
  if (opener.current !== null && opener.current.page !== page) opener.current = null;
  if (page !== null && opener.current === null && frontPane !== null) opener.current = { page, machineId, paneId: frontPane };
  const openedFrom = opener.current;
  // a placed page is the panel the layout knows it as, held by the tab its pane is in: the store's `shown` is the
  // window's one place, and several placed pages may be drawn at once
  const placedAs = useMemo<ShownPanel | null>(
    () => placed && page !== null && panelId !== undefined && frontTab !== null ? { page, machineId: servedBy, panelId, tabId: frontTab } : null,
    [placed, page, servedBy, panelId, frontTab],
  );
  const held = placed ? placedAs : panels.shownAs(page);
  const heldPanel = held?.panelId ?? null;
  // opened in this window, and not yet heard to be kept: only such a placed page is asked of the server
  const asked = placed && address !== null && frontPane !== null && layout.asked(servedBy, frontPane, address);
  // the paired PCs, whose own Ovis keeps their panels, as the roster names them, and those connected now: each one's
  // list is read when it connects, as the server's is on every connect of this window
  const pairedIds = machines.flatMap(({ id, kind }) => kind !== undefined && pairedPc({ kind }) ? [id] : []).sort();
  const paired = pairedIds.join("\n");
  const pairedLive = machines.filter((machine) => pairedIds.includes(machine.id) && machine.state === "connected").map((machine) => machine.id).sort().join("\n");
  const listed = machines.map((machine) => machine.id).sort().join("\n");
  // the PCs any roster named since this window started: one named no more was removed, one never named may be still unread
  const seen = useRef(new Set<string>());
  for (const machine of machines) seen.current.add(machine.id);
  // a placed page the layout knows as a panel of a paired PC is that PC's own Ovis's, which the server neither keeps nor
  // frames, whatever this window asked for meanwhile (that PC's link opened again in its pane). A page no panel is
  // known of is the server's to answer, as before. A page of a PC no roster named yet waits for it (`known`)
  const keeper = placed && pc !== null && panelId !== undefined && (pairedIds.includes(servedBy) || panels.keptByPc(servedBy)) ? servedBy : null;
  const known = servedBy === LOCAL_MACHINE || machines.some((machine) => machine.id === servedBy);
  useEffect(() => {
    if (!placed) panels.trackPcs(paired === "" ? [] : paired.split("\n"), listed === "" ? [] : listed.split("\n"));
  }, [panels, paired, listed, placed]);
  // that PC's panel is had already: the link opened again asks nothing of the server, and the layout knows the page as that panel
  useEffect(() => {
    if (keeper !== null && asked && frontPane !== null && frontTab !== null && address !== null && panelId !== undefined) layout.kept(keeper, frontPane, frontTab, address, panelId);
  }, [layout, keeper, asked, frontPane, frontTab, address, panelId]);

  // read on every connect; a change on the server (an agent opened a page) is read again as the server tells it
  // (lib/useMachineRoster.ts)
  useEffect(() => {
    if (live && !watching && !placed) void panels.refresh();
  }, [panels, live, watching, placed]);
  useEffect(() => {
    if (!live || watching || placed || pairedLive === "") return;
    for (const id of pairedLive.split("\n")) void panels.refreshPc(id);
  }, [panels, live, watching, placed, pairedLive, paired]);

  // a page an edit made here took out of a pane's panel: that pane's tab lets go of the panel the server keeps it as,
  // unless the page still stands beside another pane of that tab, which holds it once for both. A page the server
  // was never heard to keep has nothing to let go of: one it is still asked to keep is let go of when it answers
  useEffect(() => {
    if (placed) return;
    return layout.onLeft((servedOn, from, doc) => {
      if (doc.kind === "web" && doc.panelId !== undefined && !layout.holds(servedOn, from.tab_id, doc)) panels.letGo(doc.panelId, from.tab_id, servedOn);
    });
  }, [panels, layout, placed]);

  // another window of this browser closed a page in the layout: its tab holds that panel no longer here either, at
  // once and whatever the server answers next, which may be read before it has heard of that close. The list is then read again
  useEffect(() => {
    if (placed) return;
    return layout.onOutside((left) => {
      // the lists to read again: the server's (undefined), or a paired PC's own, by the PC whose page it was
      const closed = new Set<string | undefined>();
      for (const { machineId: servedOn, tabId, doc } of left) {
        if (doc.kind !== "web" || doc.panelId === undefined) continue;
        panels.endedElsewhere(doc.panelId, tabId, servedOn);
        closed.add(panels.keptByPc(servedOn) ? servedOn : undefined);
      }
      if (live && !watching) for (const keeper of closed) void panels.readAgain(keeper);
    });
  }, [panels, layout, placed, watching, live]);

  // a panel whose tab a roster no longer shows is gone on the server too (it goes with its tab): its list is read
  // again, once for each such set of tabs; a paired PC's panel, that PC's own list
  const gone = useRef("");
  useEffect(() => {
    if (watching || placed) return;
    const stale = new Set<string | undefined>();
    const missing = panels.all().flatMap((panel) => {
      const roster = machines.find((machine) => machine.id === panel.machine_id);
      const keeper = panels.keptByPc(panel.machine_id) ? panel.machine_id : undefined;
      if (roster === undefined) { stale.add(keeper); return [`${panel.machine_id}/${panel.id}:`]; }
      const panes = roster.state === "connected" ? roster.snapshot?.panes : undefined;
      if (panes === undefined) return [];
      const left = panel.owners.filter((owner) => !panes.some((candidate) => candidate.tab_id === owner.tab_id)).map((owner) => `${panel.machine_id}/${panel.id}:${owner.tab_id}`);
      if (left.length > 0) stale.add(keeper);
      return left;
    }).join(" ");
    if (missing === gone.current) return;
    gone.current = missing;
    for (const keeper of stale) void (keeper === undefined ? panels.refresh() : panels.refreshPc(keeper));
  }, [panels, machines, version, watching, placed]);

  // A page the layout knows as a panel the server keeps no longer leaves the layout: its tab let go of it on another
  // device, or went. Only a list read after the page was found missing says so: the layout may know of a panel before
  // this window's list does, where another window of this browser had it kept a moment ago. A page still asked for is
  // the server's to answer, and one no panel is known of is this browser's own: both stay. A pane that changed tabs
  // took its page along, whichever of the two this window hears of first: the panel is still held for that pane
  // The list that says so is the one that keeps the page's panel: the server's, or a paired PC's own, each once read
  const doubted = useRef<ReadonlyMap<string, number>>(new Map());
  useEffect(() => {
    if (placed || watching || !live) return;
    const missing = new Map<string, number>();
    // the lists to read again: the server's (undefined), or a paired PC's own
    const ask = new Set<string | undefined>();
    for (const stands of layout.pages()) {
      const { panelId } = stands.doc;
      if (panelId === undefined || stands.asked) continue;
      const keeper = panels.keptByPc(stands.machineId) ? stands.machineId : undefined;
      const key = `${stands.machineId}\n${stands.id}\n${panelId}`;
      const since = doubted.current.get(key);
      // a list not read yet says nothing, nor one of a PC no roster named yet, which may be one that keeps its own: what
      // was found missing before waits for it. A PC a roster named and names no more was removed: the server's list,
      // which keeps nothing of it, says its pages are gone
      const unknown = stands.machineId !== LOCAL_MACHINE && !seen.current.has(stands.machineId);
      if (unknown || panels.offered(keeper) !== true) { if (since !== undefined) missing.set(key, since); continue; }
      const read = panels.reads(keeper);
      if (panels.list(keeper).some((panel) => panel.id === panelId && panel.owners.some((owner) => owner.tab_id === stands.tabId || owner.pane_id === stands.paneId))) continue;
      if (since !== undefined && read > since) { layout.dropped(stands.machineId, stands.paneId, stands.id); continue; }
      missing.set(key, since ?? read);
      if (since !== undefined) continue;
      // the layout shows again what another window had closed: that close is past, and the list is taken as it is answered
      if (stands.tabId !== null) panels.reopened(panelId, stands.tabId, keeper);
      ask.add(keeper);
    }
    doubted.current = missing;
    for (const keeper of ask) void panels.readAgain(keeper);
  }, [panels, layout, machines, frontTab, version, watching, live, placed]);

  useEffect(() => {
    if (watching) return;
    const showing = placed ? null : panels.shown();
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
    // Each page the tab in front holds stands in its pane's own panel where the layout places pages, whatever the
    // window's own place shows. One an agent placed beside a pane waits for that pane, which this window's roster may
    // show only after the list, rather than taking the window's place meanwhile. A paired PC's own panel stands only
    // beside a pane: the window's own place shows pages the server keeps
    const unplaced = placed || !docked || frontTab === null ? [] : panels.forTab(machineId, frontTab)
      .filter((kept) => act.current.place?.(kept, frontTab) !== true && !besidePane(kept, frontTab) && !panels.keptByPc(kept.machine_id));
    if (page === null) {
      if (placed || !docked || hidden || frontTab === null) return;
      // The one opened last of those placed nowhere is shown in the window's free place, whatever Web links is set to
      // (`reopening`): that setting says where a link opens, and this page is the tab's already
      const panel = unplaced.at(-1);
      const key = panel === undefined ? null : pageFor(panel.url, panel.machine_id, window.location, true);
      if (panel === undefined || key === null || !act.current.open(panel.url, false, panel.machine_id, true)) return;
      panels.show({ page: key, machineId: panel.machine_id, panelId: panel.id, tabId: frontTab });
      return;
    }
    if (showing !== null || address === null || openedFrom === null || openedFrom.machineId !== servedBy || panels.offered() === false) return;
    // a placed page the layout brought is kept already, or not at all: the server is asked for none of them from here
    if (placed && (!asked || keeper !== null)) return;
    // this PC's page is framed as it stands: the server hears of it after the page is there, not before. A site is
    // framed by no window, and is the server's to keep at once
    if (servedBy === LOCAL_MACHINE && !drawn && siteOf(page) === null) return;
    // a placed page is wanted for as long as its pane's panel, or another of that tab, holds it; the layout then knows
    // it as that panel, and it is asked for no longer
    const beside = openedFrom.paneId;
    const wanted = placed ? (tabId: string): boolean => layout.asked(servedBy, beside, address) || layout.holds(servedBy, tabId, { kind: "web", url: address }) : (): boolean => shownPage.current === page;
    panels.keep(page, servedBy, beside, address, wanted, placed).then((shown) => {
      if (placed && shown !== null) layout.kept(servedBy, beside, shown.tabId, address, shown.panelId);
    }, (error: unknown) => {
      // a page of this PC shows all the same, as this window's alone; another PC's has nowhere to be framed
      if (servedBy !== LOCAL_MACHINE && shownPage.current === page) setAnswer({ page, tries, failure: panelFailure(error) });
    });
  }, [panels, layout, page, address, servedBy, docked, hidden, drawn, watching, machineId, frontTab, openedFrom, tries, version, placed, asked, keeper]);

  // a page placed beside a pane the roster did not show yet is placed once it does; so is a paired PC's own panel,
  // which stands nowhere else
  useEffect(() => {
    if (placed || !docked || frontTab === null) return;
    for (const kept of panels.forTab(machineId, frontTab)) if (besidePane(kept, frontTab) || panels.keptByPc(kept.machine_id)) act.current.place?.(kept, frontTab);
  }, [panels, version, machines, placed, docked, machineId, frontTab]);

  const reachable = machines.find((machine) => machine.id === servedBy)?.state === "connected";
  // asked again when its PC or this window's own connection comes back: what failed while either was away is tried anew
  useEffect(() => {
    if (page === null || servedBy === LOCAL_MACHINE || heldPanel === null || !live || keeper !== null || !known) return;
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
  }, [panels, page, servedBy, heldPanel, tries, reachable, live, keeper, known]);

  if (page === null || address === null) return null;
  const reload = (): void => setTries((count) => count + 1);
  const keeperLive = keeper !== null && machines.find((machine) => machine.id === keeper)?.state === "connected";
  if (pc === null || keeper !== null) return { servedBy, address, held, remote: null, keeper, keeperLive, reload };
  const said = answer !== null && answer.page === page && answer.tries === tries ? answer : null;
  // nothing the server could keep it for: this device only watches, the server keeps no panels, or the pane it was
  // opened from is another PC's. And a placed page no panel is known of, which nobody here asked for: it was closed
  const failure: PanelFailure | null = watching ? "read_only"
    : said !== null && "failure" in said ? said.failure
    : held !== null ? null
    : panels.offered() === false ? "unoffered"
    : openedFrom !== null && openedFrom.machineId !== servedBy ? "pane_not_found"
    : placed && !asked ? "browser_panel_closed"
    : null;
  return { servedBy, address, held, remote: { frame: failure === null && said !== null && "frame" in said ? said.frame : null, failure }, keeper, keeperLive, reload };
}
