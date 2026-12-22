/**
 * The list of a pane's document panel (components/DocPanel.tsx), behind one switch: the pane's files, its changes, and
 * the pull request of its branch. The switch and what the list can do stand in one row; what is pressed in it is the
 * panel's to open. Files and changes keep their place while another list or none is shown, and read again as they come
 * back; the pull request is read each time it is shown, as in Files.
 */
import { useEffect, useRef, useState } from "react";
import { Ellipsis, X } from "lucide-react";

import { LOCAL_MACHINE } from "../../../../packages/protocol/machines.ts";
import type { HerdrPane, RepoDiffFile } from "../../../../packages/protocol/protocol.ts";
import { useT } from "../lib/i18n.ts";
import { useMachineId } from "../lib/machineContext.tsx";
import { panelLists, type PanelList } from "../lib/panelLists.ts";
import type { RepoComparison } from "../lib/repoDiff.ts";
import { usePanelFiles } from "../lib/usePanelFiles.ts";
import { LazySurface } from "./LazySurface.tsx";
import { PullRequestPanel, RepoChanges } from "./lazyViewers.ts";
import { PanelFiles } from "./PanelFiles.tsx";
import { UiMenu, UiMenuCheckboxItem, UiMenuContent, UiMenuItem, UiMenuSeparator, UiMenuTrigger } from "./ui/Menu.tsx";
import { segmentedClasses } from "./ui/segmented.ts";

export interface PanelListViewProps {
  pane: HerdrPane;
  /** null while the list is shut and only kept */
  list: PanelList | null;
  shown: boolean;
  reachable: boolean;
  /** this device only watches: it makes no folder on the PC */
  watching: boolean;
  /** Settings → GitHub → Show pull requests */
  pullRequests: boolean;
  machineName: string;
  current: string | null;
  held: ReadonlySet<string>;
  onOpenFile: (path: string, keyed: boolean) => void;
  onOpenDiff: (comparison: RepoComparison, file: RepoDiffFile) => void;
  onClose: () => void;
  /** the list is all of its panel: it has the panel's close */
  closeButton: boolean;
}

export const PANEL_TOOL = "icon-button doc-panel-action flex-none w-[var(--pointer-target)] h-[var(--pointer-target)] rounded-sm text-inherit aria-expanded:bg-hover aria-expanded:text-text-strong [&_svg]:w-[var(--icon-size-sm)] [&_svg]:h-[var(--icon-size-sm)] pointer-coarse:w-[var(--touch-target)] pointer-coarse:h-[var(--touch-target)]";

export function PanelListView({ pane, list, shown, reachable, watching, pullRequests, machineName, current, held, onOpenFile, onOpenDiff, onClose, closeButton }: PanelListViewProps) {
  const t = useT();
  const machineId = useMachineId();
  // what was shown last stays drawn in a list that is only kept, and Files stands in for a pull request no longer offered
  const [last, setLast] = useState<PanelList>(list ?? "files");
  if (list !== null && list !== last) setLast(list);
  const on: PanelList = last === "pr" && !pullRequests ? "files" : last;
  const [changesSeen, setChangesSeen] = useState(on === "changes");
  if (on === "changes" && !changesSeen) setChangesSeen(true);
  const open = shown && list !== null;
  const files = usePanelFiles({ pane, shown: open && on === "files", reachable });
  const find = useRef<HTMLInputElement>(null);
  const front = useRef<HTMLButtonElement>(null);
  // a touch screen would raise its keyboard over the list just opened
  useEffect(() => {
    if (!open || !panelLists.justOpened(machineId, pane) || window.matchMedia("(pointer: coarse)").matches === true) return;
    (on === "files" ? find.current : front.current)?.focus({ preventScroll: true });
  }, [open]);
  // the name of a new folder takes the keyboard as its menu closes, which would put it back on the menu's button
  const naming = useRef(false);
  const directory = pane.foreground_cwd ?? pane.cwd ?? "";
  const lists: readonly { id: PanelList; label: string }[] = [
    { id: "files", label: t("Files") },
    { id: "changes", label: t("Changes") },
    ...(pullRequests ? [{ id: "pr" as const, label: t("Pull request") }] : []),
  ];

  return (
    <div className="flex-auto min-h-0 flex flex-col" onKeyDown={(event) => {
      // a menu of the list is drawn elsewhere, and its Escape is its own; so is the one that ends an IME candidate
      if (!event.currentTarget.contains(event.target as Node) || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    }}>
      <div className="doc-panel-list-head">
        <div className={segmentedClasses("doc-panel-lists min-w-0", { surface: "elevated", shadow: "thumb", size: "toolbar" })} role="group" aria-label={t("Show")}>
          {lists.map(({ id, label }) => <button key={id} ref={on === id ? front : undefined} type="button" aria-pressed={on === id} onClick={() => panelLists.show(machineId, pane, id)}>{label}</button>)}
        </div>
        <span className="flex-auto" />
        {on === "files" && <UiMenu>
          <UiMenuTrigger className={PANEL_TOOL} aria-label={t("List options")} title={t("List options")}><Ellipsis aria-hidden="true" /></UiMenuTrigger>
          <UiMenuContent aria-label={t("List options")} finalFocus={() => { const left = naming.current; naming.current = false; return !left; }}>
            <p className="m-0 max-w-[var(--popover-w)] py-[var(--space-1)] px-[var(--space-2)] text-text-dim font-mono text-meta [overflow-wrap:anywhere] select-text"><span dir="ltr">{files.root}</span></p>
            <UiMenuSeparator />
            <UiMenuCheckboxItem checked={files.documentsOnly} closeOnClick onCheckedChange={files.toggleDocuments}>{t("Documents only")}</UiMenuCheckboxItem>
            <UiMenuCheckboxItem checked={files.hidden} closeOnClick onCheckedChange={files.toggleHidden}>{t("Show hidden")}</UiMenuCheckboxItem>
            <UiMenuSeparator />
            {!watching && <UiMenuItem onClick={() => { naming.current = true; files.nameFolder(); }}>{t("New folder")}</UiMenuItem>}
            <UiMenuItem onClick={files.refresh}>{t("Refresh files")}</UiMenuItem>
          </UiMenuContent>
        </UiMenu>}
        {closeButton && <button type="button" className={PANEL_TOOL} aria-label={t("Close files")} title={t("Close files")} onClick={onClose}><X aria-hidden="true" /></button>}
      </div>
      <div className="doc-panel-list-view" hidden={on !== "files"}><PanelFiles files={files} find={find} current={current} held={held} onOpenFile={onOpenFile} /></div>
      {changesSeen && <div className="doc-panel-list-view" hidden={on !== "changes"}><LazySurface mode="pane"><RepoChanges paneId={pane.pane_id} directory={directory} shown={open && on === "changes"} onOpenDiff={onOpenDiff} /></LazySurface></div>}
      {open && on === "pr" && <div className="doc-panel-list-view is-scrolled"><LazySurface mode="pane"><PullRequestPanel paneId={pane.pane_id} directory={directory} machineName={machineId === LOCAL_MACHINE ? undefined : machineName} /></LazySurface></div>}
    </div>
  );
}
