import { useState, useSyncExternalStore, type DragEvent, type HTMLAttributes, type KeyboardEvent, type ReactNode, type Ref } from "react";
import { Monitor, Plus } from "lucide-react";

import type { Machine } from "../../shared/machines.ts";
import { useT } from "../lib/i18n.ts";
import { pcWay, usePcWayWord } from "../lib/pcWay.ts";
import { serverIdOfPath, shellMode } from "../lib/shellMode.ts";
import { currentOtherPcs, otherPcServer } from "../lib/relay/otherPcs.ts";
import { logoutWarningText, MachineLogoutMark, machineLogoutWarning } from "./MachineLogoutMark.tsx";

/**
 * Where a PC's folded header is kept: by its id, and in the hosted app also by the PC whose page this is, as every PC
 * there names its own machine "local".
 */
export function collapsedKey(machineId: string, page: { relayShell: boolean; pathname: string } = { relayShell: shellMode() === "relay", pathname: window.location.pathname }): string {
  const server = page.relayShell ? serverIdOfPath(page.pathname) : null;
  return server === null ? `ovis:pc-collapsed:${machineId}` : `ovis:pc-collapsed:${server}:${machineId}`;
}

const noSubscription = (): (() => void) => () => {};

/**
 * A PC's fold, one for the sidebar and the agent inbox alike: folded in one, it is folded in the other. The hosted app's
 * other PCs keep theirs in their list (relay/otherPcs.ts), which connects a PC as it is unfolded.
 */
export function useMachineFold(machineId: string): [collapsed: boolean, toggle: () => void] {
  const [others] = useState(() => (otherPcServer(machineId) === null ? null : currentOtherPcs()));
  const otherFolded = useSyncExternalStore(others?.subscribe ?? noSubscription, () => others?.folded(machineId) ?? false);
  const [collapsed, setCollapsed] = useState(() => { try { return localStorage.getItem(collapsedKey(machineId)) === "1"; } catch { return false; } });
  if (others !== null) return [otherFolded, () => others.setFolded(machineId, !otherFolded)];
  const toggle = (): void => {
    setCollapsed(!collapsed);
    try { localStorage.setItem(collapsedKey(machineId), collapsed ? "0" : "1"); } catch {}
  };
  return [collapsed, toggle];
}

export interface MachineHeaderProps {
  machine: Machine;
  folded: boolean;
  onToggle(): void;
  compact: boolean;
  agents: { count: number; words: string } | null;
  dot: { state: string; title: string } | null;
  current?: boolean;
  /** drawn in place of the name (the sidebar's rename field): the title is then no button */
  name?: ReactNode;
  /** the start of its relay ID, when another PC listed goes by the same name (lib/pcNames.ts) */
  tail?: string | undefined;
  titleRef?: Ref<HTMLButtonElement>;
  /** a status the header shows as a button of its own (the hosted app's carrier lost, whose dot says why): no PC action */
  actions?: ReactNode;
  /**
   * the PC's menu, opened on the header (usePressMenu): no button of its own is drawn. A screen reader gets one it can
   * press (`onOpen`, at the header), which the Tab key skips: the keyboard has Shift+F10 on the title.
   */
  menu?: { handlers: HTMLAttributes<HTMLElement>; open: boolean; sheet: boolean; onOpen: (anchor: HTMLElement) => void };
  /** the PC can move among the others (lib/machineOrder.ts): a drag of its header, or Alt+↑/↓ on its title */
  arrange?: { onDragStart(event: DragEvent<HTMLElement>): void; onDragEnd(): void; onMove(direction: -1 | 1): void };
  /** a new workspace on this PC, the PC menu's own New workspace a press away */
  onNew?: () => void;
}

export function MachineHeader({ machine, folded, onToggle, compact, agents, dot, current = false, name, tail, titleRef, actions, menu, arrange, onNew }: MachineHeaderProps) {
  const t = useT();
  const wayWord = usePcWayWord();
  const way = pcWay(machine);
  const foldLabel = folded ? t("Expand {name}", { name: machine.name }) : t("Collapse {name}", { name: machine.name });
  const warning = logoutWarningText(machineLogoutWarning(machine), t);
  const body = <>
    <span className="sidebar-mark" aria-hidden="true"><Monitor /></span>
    {name ?? <span className="machine-name" title={machine.name}>{machine.name}</span>}
    {name === undefined && tail !== undefined && <span className="machine-kind">· {tail}</span>}
    {name === undefined && <MachineLogoutMark text={warning} />}
    {machine.kind === "local" && <span className="machine-kind" title={t("The computer this app runs on")}>{t("Host")}</span>}
    {way !== null && <span className="machine-kind" data-way={way}>{wayWord(way)}</span>}
    {machine.view_only === true && <span className="machine-kind">{t("View only")}</span>}
    {dot !== null && <span className={`machine-dot is-${dot.state}`} title={dot.title} aria-hidden="true" />}
  </>;
  const menuWords = menu ? t("Right-click or press and hold for its menu") : null;
  const moveWords = arrange ? t("Drag to reorder · Alt+↑/↓") : null;
  const description = [warning, menuWords, moveWords].filter(Boolean).join(" · ");
  // a renamed PC's field keeps its own text selection: no drag while it is open
  const draggable = arrange !== undefined && name === undefined;
  const onTitleKey = (event: KeyboardEvent<HTMLButtonElement>): void => {
    if (!arrange || !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
    event.preventDefault();
    arrange.onMove(event.key === "ArrowUp" ? -1 : 1);
  };
  return <header className={`machine-header${compact ? " is-compact" : ""}${menu?.open ? " is-menu-open" : ""}`} {...menu?.handlers}
    draggable={draggable || undefined} onDragStart={draggable ? arrange.onDragStart : undefined} onDragEnd={draggable ? arrange.onDragEnd : undefined}>
    {name !== undefined
      ? <div className="machine-title">{body}</div>
      : <button ref={titleRef} type="button" className={`machine-title${current ? " is-current" : ""}`} aria-expanded={!folded} aria-label={foldLabel} aria-description={description || undefined}
        aria-keyshortcuts={[menu ? "Shift+F10" : null, arrange ? "Alt+ArrowUp Alt+ArrowDown" : null].filter(Boolean).join(" ") || undefined}
        onKeyDown={arrange ? onTitleKey : undefined}
        title={menuWords === null ? machine.name : `${machine.name} \u2014 ${menuWords}`} aria-current={current ? "true" : undefined} onClick={onToggle}>{body}</button>}
    {menu && <button type="button" className="visually-hidden machine-menu-reader" tabIndex={-1} aria-haspopup={menu.sheet ? "dialog" : "menu"} aria-expanded={menu.open}
      onClick={(event) => menu.onOpen(event.currentTarget.closest<HTMLElement>(".machine-header")!)}>{t("Manage {name}", { name: machine.name })}</button>}
    {actions}
    {agents !== null && <span className="machine-agent-count"><span aria-hidden="true">{agents.count}</span><span className="visually-hidden">{agents.words}</span></span>}
    {onNew && <button type="button" className="machine-new sidebar-row-action" aria-label={`${t("New workspace")} · ${machine.name}`} title={t("New workspace")} onClick={onNew}><Plus aria-hidden="true" /></button>}
  </header>;
}
