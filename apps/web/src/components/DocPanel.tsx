/**
 * What a document panel holds (lib/docPanels.ts): a row of tabs, one per file, diff or page, and the viewer of each tab
 * opened so far. PaneCanvas draws the panel's frame beside its pane and sizes it; the viewers are the app's own file
 * and diff viewers and its browser panel, drawn without a frame of their own.
 *
 * A tab opened once stays mounted while another is in front, so coming back to it finds its place; one never in front
 * since the page loaded reads nothing. A tab that takes another file (the pane's next file reuses it) draws a viewer
 * of its own for that file: what the last one had read says nothing of this one. A file tab asks the PC about its file again when the window comes back or the
 * PC reconnects, and reads it again only when the answer turned (a file gone, refused, or back): a file that merely
 * changed waits for Reload, so reading is not thrown back to the top.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { FileDiff, Globe, RotateCw, X } from "lucide-react";

import type { HerdrPane } from "../../../../packages/protocol/protocol.ts";
import { paneStorageId } from "../../../../packages/protocol/machines.ts";
import { noteBlock, noteBlockWord } from "../lib/diffLineNotes.ts";
import { docPanels, type DiffDocument, type DocPanel as Panel, type DocTab, type FileDocument, type WebDocument } from "../lib/docPanels.ts";
import { fileFailure } from "../lib/fileFailure.ts";
import { fileLineTarget, pathParts } from "../lib/filePaths.ts";
import { useT } from "../lib/i18n.ts";
import { useMachineApi, useMachineId } from "../lib/machineContext.tsx";
import { paneInput } from "../lib/paneCanvas.ts";
import { usePaneObserving } from "../lib/paneObserving.ts";
import type { RepoDiffTarget } from "../lib/repoDiff.ts";
import { pageLabel, shownAddress } from "../lib/webPanel.ts";
import { wheelSideways } from "../lib/wheelSideways.ts";
import { BrowserPanelNotice } from "./BrowserPanelFacts.tsx";
import { FileGlyph } from "./FileGlyph.tsx";
import { LazySurface } from "./LazySurface.tsx";
import { FileViewer, RepoDiffViewer } from "./lazyViewers.ts";
import { displayPaneTitle } from "./SidebarParts.tsx";
import { cn } from "./ui/cn.ts";
import { UiTabs, UiTabsList, UiTabsPanel, UiTabsTab } from "./ui/Tabs.tsx";
import { WebPanelTabContext } from "./WebPanel.tsx";

export interface DocPanelProps {
  pane: HerdrPane;
  panel: Panel;
  /** false while the pane's tab is kept behind another: its viewers keep their place and take no keys */
  shown: boolean;
  /** this browser drives the PC, so a text file can be edited (FileViewer `editable`) */
  editable: boolean;
  /** this device only watches: a diff takes no note from it */
  watching: boolean;
  reachable: boolean;
  machineName: string;
  /** a file asked for from inside the panel (a link in a document, a diff's Open file): it goes where Open files sends one opened from the pane */
  onOpenFile: (path: string) => void;
  /** a tab's file is no text after all (a picture, a PDF, a folder named like one): it is shown in a popup, where such files go */
  onPopup: (path: string) => void;
  /**
   * What stands in a tab that shows a page of the pane's PC: the browser panel of the pane's tab
   * (components/BrowserPanelSlot.tsx), or nothing for an address this window cannot frame, which the tab then says
   * in the page's place. `close` takes the tab out of the panel. `inView`: the tab is the panel's front one and the
   * panel is shown; a page stays mounted behind another tab, but a paired PC's frames are read only while it is in view.
   */
  renderPage?: ((doc: WebDocument, close: () => void, inView: boolean) => ReactNode) | undefined;
}

const HEAD_BUTTON = "icon-button doc-panel-action flex-none w-[var(--pointer-target)] h-[var(--pointer-target)] rounded-sm text-inherit [&_svg]:w-[var(--icon-size-sm)] [&_svg]:h-[var(--icon-size-sm)] pointer-coarse:w-[var(--touch-target)] pointer-coarse:h-[var(--touch-target)]";

/** Over the tab primitive's own look (ui/Tabs.tsx), which is a settings row's: a tab here is a name in the panel's title row. */
const TAB_CLASS = "doc-panel-tab [&.doc-panel-tab]:flex [&.doc-panel-tab]:flex-auto [&.doc-panel-tab]:justify-start [&.doc-panel-tab]:gap-[var(--space-1)] [&.doc-panel-tab]:min-w-0 [&.doc-panel-tab]:h-full [&.doc-panel-tab]:px-[var(--space-1)] [&.doc-panel-tab]:rounded-sm [&.doc-panel-tab]:text-[length:inherit] [&.doc-panel-tab]:text-inherit [&.doc-panel-tab]:font-[var(--fw-regular)] [&.doc-panel-tab]:hover:bg-transparent [&.doc-panel-tab]:hover:text-inherit [&.doc-panel-tab]:aria-selected:bg-transparent [&.doc-panel-tab]:aria-selected:text-inherit [&.doc-panel-tab]:aria-selected:font-[var(--fw-selected)] [&.doc-panel-tab]:focus-visible:outline-offset-[var(--ring-inset-offset)]";

const nameOf = ({ doc }: DocTab, machineId: string): string => {
  if (doc.kind === "web") return pageLabel(shownAddress(doc.url, machineId, window.location));
  const { stem, extension } = pathParts(fileLineTarget(doc.path).path);
  return `${stem}${extension}`;
};

/** A page's tab: the panel's own Reload reaches the page through `reloads` (components/WebPanel.tsx). */
function PageTab({ reloads, children }: { reloads: number; children: ReactNode }) {
  const place = useMemo(() => ({ reloads }), [reloads]);
  return <WebPanelTabContext.Provider value={place}>{children}</WebPanelTabContext.Provider>;
}

interface FileTabProps { pane: HerdrPane; tab: DocTab; doc: FileDocument; shown: boolean; editable: boolean; reachable: boolean; revision: number; onReload: () => void; onClose: () => void; onOpenFile: (path: string) => void; onPopup: (path: string) => void }

function FileTab({ pane, tab, doc, shown, editable, reachable, revision, onReload, onClose, onOpenFile, onPopup }: FileTabProps) {
  const machineId = useMachineId();
  const { fetchFileInfo } = useMachineApi();
  // what the viewer last said of the file: "read", or why it could not read it; null while it is still opening
  const answer = useRef<string | null>(null);
  const reload = useRef(onReload);
  reload.current = onReload;
  const cut = useRef(false);
  if (!reachable) cut.current = true;
  const path = fileLineTarget(doc.path).path;
  useEffect(() => {
    if (!shown || !reachable) return;
    let live = true;
    let asking = false;
    const ask = (): void => {
      if (asking || document.visibilityState !== "visible") return;
      asking = true;
      void fetchFileInfo(path, pane.pane_id).then(() => "read", (reason: unknown) => fileFailure(reason)).then((next) => {
        asking = false;
        // nothing said yet: the viewer is still opening, and shows what it finds itself
        if (!live || answer.current === null || next === answer.current) return;
        answer.current = next;
        reload.current();
      });
    };
    window.addEventListener("focus", ask);
    document.addEventListener("visibilitychange", ask);
    if (cut.current) {
      cut.current = false;
      ask();
    }
    return () => {
      live = false;
      window.removeEventListener("focus", ask);
      document.removeEventListener("visibilitychange", ask);
    };
  }, [shown, reachable, fetchFileInfo, path, pane.pane_id]);
  return <FileViewer pane path={doc.path} paneId={pane.pane_id} onClose={onClose} onOpen={onOpenFile} keyboardActive={shown} editable={editable} revision={revision}
    onLocated={(found) => { answer.current = "read"; docPanels.located(machineId, pane, tab.id, found); }}
    onFailure={(failure) => { answer.current = failure; }}
    onKind={(kind) => { if (kind === "popup") { onClose(); onPopup(doc.path); } }} />;
}

interface DiffTabProps { pane: HerdrPane; doc: DiffDocument; shown: boolean; watching: boolean; reachable: boolean; machineName: string; revision: number; onClose: () => void; onOpenFile: (path: string) => void }

function DiffTab({ pane, doc, shown, watching, reachable, machineName, revision, onClose, onOpenFile }: DiffTabProps) {
  const t = useT();
  const machineId = useMachineId();
  const observing = usePaneObserving(paneStorageId(machineId, pane.pane_id));
  const { directory, scope, base, head, path, oldPath } = doc;
  const root = doc.comparison?.repository_root, headOid = doc.comparison?.head_oid, baseOid = doc.comparison?.base_oid, mergeBase = doc.comparison?.merge_base_oid;
  // by what the document says, not by the object: a record read again from storage (another window wrote one) is a
  // new object with the same words, and the diff must not be fetched again for it
  const target = useMemo((): RepoDiffTarget => ({
    machineId, paneId: pane.pane_id, directory, scope, base, head, path, oldPath,
    comparison: root === undefined || headOid === undefined || baseOid === undefined || mergeBase === undefined ? null : { repository_root: root, head_oid: headOid, base_oid: baseOid, merge_base_oid: mergeBase },
  }), [machineId, pane.pane_id, directory, scope, base, head, path, oldPath, root, headOid, baseOid, mergeBase]);
  const block = noteBlock({ paneId: pane.pane_id, pane, terminal: doc.terminal, watching, observing: observing === "watching", mounted: observing !== "unknown", reachable });
  return <RepoDiffViewer pane target={target} onClose={onClose} onOpenFile={onOpenFile} keyboardActive={shown} revision={revision}
    note={{ machine: machineName, blocked: block === null ? null : noteBlockWord(t, block) }} />;
}

export function DocPanel({ pane, panel, shown, editable, watching, reachable, machineName, onOpenFile, onPopup, renderPage }: DocPanelProps) {
  const t = useT();
  const machineId = useMachineId();
  const head = useRef<HTMLDivElement>(null);
  // more tabs than the row has room for scroll sideways, as the header's tabs do, and the one in front stays in view
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const row = list.current;
    return row ? wheelSideways(row) : undefined;
  }, []);
  useLayoutEffect(() => {
    const row = list.current;
    const front = row?.querySelector(".doc-panel-item.is-active");
    if (!row || !front) return;
    // the row alone is moved: scrollIntoView would move every box around it that can scroll
    const box = row.getBoundingClientRect(), at = front.getBoundingClientRect();
    if (at.left < box.left) row.scrollLeft -= box.left - at.left;
    else if (at.right > box.right) row.scrollLeft += at.right - box.right;
  }, [panel.active, panel.tabs.length]);
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set([panel.active]));
  if (!opened.has(panel.active)) setOpened(new Set([...opened, panel.active]));
  const [revisions, setRevisions] = useState<ReadonlyMap<string, number>>(() => new Map());
  const reload = useCallback((tabId: string) => setRevisions((current) => new Map(current).set(tabId, (current.get(tabId) ?? 0) + 1)), []);
  const active = panel.tabs.find((tab) => tab.id === panel.active) ?? panel.tabs[0];
  const several = panel.tabs.length > 1;

  /** The keyboard goes back to the pane when the part of the panel that held it closes, never to the page. */
  const closing = (close: () => void): void => {
    const frame = head.current?.closest(".doc-panel");
    const canvas = frame?.closest(".pane-canvas");
    const held = frame?.contains(document.activeElement) === true;
    close();
    if (!held || window.matchMedia("(pointer: coarse)").matches) return;
    requestAnimationFrame(() => {
      if (document.activeElement !== null && document.activeElement !== document.body) return;
      paneInput(canvas?.querySelector(`.pane-frame[data-layout-pane="${CSS.escape(pane.pane_id)}"]`) ?? null)?.focus({ preventScroll: true });
    });
  };
  const closeTab = (tabId: string): void => closing(() => docPanels.closeTab(machineId, pane, tabId));
  const reloadWord = active?.doc.kind === "diff" ? t("Refresh changes") : active?.doc.kind === "web" ? t("Reload page") : t("Reload file");

  return (
    <UiTabs className="doc-panel-tabs flex-auto min-w-0 min-h-0" value={panel.active} onValueChange={(next) => { if (typeof next === "string") docPanels.activate(machineId, pane, next); }}>
      <div ref={head} className="doc-panel-head">
        <UiTabsList ref={list} className="doc-panel-list flex-auto min-w-0 overflow-x-auto overflow-y-hidden overscroll-x-contain [scrollbar-width:none] [&.doc-panel-list]:gap-[var(--space-half)]" aria-label={t("Documents beside {name}", { name: displayPaneTitle(pane) })}>
          {panel.tabs.map((tab) => {
            const name = nameOf(tab, machineId);
            const selected = tab.id === panel.active;
            return <div key={tab.id} className={cn("doc-panel-item", several && "is-tabbed", selected && "is-active")}>
              <UiTabsTab value={tab.id} className={TAB_CLASS} title={tab.doc.kind === "diff" ? t("Changes to {name}", { name: tab.doc.path }) : tab.doc.kind === "web" ? shownAddress(tab.doc.url, machineId, window.location) : tab.doc.path}>
                {tab.doc.kind === "diff" ? <FileDiff aria-hidden="true" className="doc-panel-glyph" /> : tab.doc.kind === "web" ? <Globe aria-hidden="true" className="doc-panel-glyph" /> : <FileGlyph name={name} className="doc-panel-glyph" />}
                <span className={cn("doc-panel-name", several && tab.reused && "italic")}>{name}</span>
              </UiTabsTab>
              {several && <button type="button" className={cn(HEAD_BUTTON, "doc-panel-tab-close")} aria-label={t("Close {name}", { name })} title={t("Close {name}", { name })} onClick={() => closeTab(tab.id)}><X aria-hidden="true" /></button>}
            </div>;
          })}
        </UiTabsList>
        {active && <button type="button" className={HEAD_BUTTON} aria-label={reloadWord} title={reloadWord} onClick={() => reload(active.id)}><RotateCw aria-hidden="true" /></button>}
        <button type="button" className={cn(HEAD_BUTTON, "doc-panel-close")} aria-label={t("Close documents")} title={t("Close documents")} onClick={() => closing(() => docPanels.close(machineId, pane))}><X aria-hidden="true" /></button>
      </div>
      {panel.tabs.map((tab) => (
        <UiTabsPanel key={tab.id} value={tab.id} keepMounted className="doc-panel-view flex-auto min-w-0 min-h-0 flex flex-col [&[hidden]]:hidden">
          {opened.has(tab.id) && tab.doc.kind === "web" && <PageTab reloads={revisions.get(tab.id) ?? 0}>
            {renderPage?.(tab.doc, () => closeTab(tab.id), shown && tab.id === panel.active) ?? <BrowserPanelNotice address={nameOf(tab, machineId)} pc={machineName} failure="browser_wrong_pc" onRetry={() => reload(tab.id)} />}
          </PageTab>}
          {opened.has(tab.id) && tab.doc.kind !== "web" && <LazySurface mode="pane" onClose={() => closeTab(tab.id)} resetKey={tab.id}>
            {tab.doc.kind === "file"
              ? <FileTab key={fileLineTarget(tab.doc.from ?? tab.doc.path).path} pane={pane} tab={tab} doc={tab.doc} shown={shown && tab.id === panel.active} editable={editable} reachable={reachable} revision={revisions.get(tab.id) ?? 0} onReload={() => reload(tab.id)} onClose={() => closeTab(tab.id)} onOpenFile={onOpenFile} onPopup={onPopup} />
              : <DiffTab pane={pane} doc={tab.doc} shown={shown && tab.id === panel.active} watching={watching} reachable={reachable} machineName={machineName} revision={revisions.get(tab.id) ?? 0} onClose={() => closeTab(tab.id)} onOpenFile={onOpenFile} />}
          </LazySurface>}
        </UiTabsPanel>
      ))}
    </UiTabs>
  );
}
