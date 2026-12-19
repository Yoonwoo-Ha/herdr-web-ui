import { useState, useSyncExternalStore, type DragEvent, type HTMLAttributes, type KeyboardEvent, type ReactNode, type Ref } from "react";
import { KeyRound, Monitor, Plus } from "lucide-react";

import type { Machine } from "../../../../packages/protocol/machines.ts";
import type { BrowserPairAction } from "../lib/account/useBrowserPairing.ts";
import { relayFailureText } from "./relayFailureText.ts";
import { StatusDot, type StatusDotState } from "./StatusDot.tsx";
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
export function useMachineFold(machineId: string, treeId = machineId): [collapsed: boolean, toggle: () => void] {
  const others = otherPcServer(treeId) === null ? null : currentOtherPcs();
  const otherFolded = useSyncExternalStore(others?.subscribe ?? noSubscription, () => others?.folded(treeId, machineId) ?? false);
  const [collapsed, setCollapsed] = useState(() => { try { return localStorage.getItem(collapsedKey(machineId)) === "1"; } catch { return false; } });
  if (others !== null) return [otherFolded, () => others.setFolded(treeId, !otherFolded)];
  const toggle = (): void => {
    setCollapsed(!collapsed);
    try { localStorage.setItem(collapsedKey(machineId), collapsed ? "0" : "1"); } catch {}
  };
  return [collapsed, toggle];
}

/** PC titles have one size and weight in each sidebar density, including PCs without an open session. */
export function machineTitleClass(compact: boolean, current = false, menuOpen = false): string {
  return `machine-title m-0 flex min-h-[var(--side-row)] min-w-0 flex-auto cursor-pointer items-center rounded-sm border-0 p-0 text-left font-[inherit] leading-[var(--lh-tight)] [.machine-group.is-offline>.machine-header_&]:opacity-50 ${menuOpen ? "bg-[var(--side-hover)]" : "bg-transparent"} ${compact ? `text-xs font-normal text-text-dim${current ? " [.machine-list:has(.machine-group:nth-of-type(2))_&]:font-[var(--fw-selected)] [.machine-list:has(.machine-group:nth-of-type(2))_&]:text-text" : ""}` : `text-sm font-semibold text-text-strong${current ? "" : " [.machine-list:has(.machine-group:nth-of-type(2))_&]:font-medium [.machine-list:has(.machine-group:nth-of-type(2))_&]:text-text"}`}`;
}

export function AccountPcDot({ dot, title }: { dot: StatusDotState | undefined; title: string }) {
  return <span className="account-pc-dot ms-auto inline-flex shrink-0 items-center ps-2" title={title}>
    {dot && <StatusDot state={dot} size="inline" />}
  </span>;
}

/** An existing watch link stays usable while the owner decides on the destination PC. */
export function BrowserPairButton({ pair, name, children, className }: { pair: BrowserPairAction; name: string; children?: ReactNode; className?: string }) {
  const t = useT();
  const title = t("Request access to {name}", { name });
  const waiting = pair.progress === "waiting" || pair.progress === "digits";
  return <button type="button" title={title} aria-label={title} aria-expanded={pair.progress !== undefined}
    disabled={pair.disabled || waiting} onClick={pair.start}
    className={`${className ?? "inline-flex min-h-[var(--side-row)] shrink-0 cursor-pointer items-center border-0 bg-transparent p-0 text-text-dim"} hover:text-accent focus-visible:outline-offset-[calc(var(--ring-offset)*-1)] disabled:cursor-default disabled:opacity-50`}>
    {children}<span className="inline-flex w-[var(--side-box)] shrink-0 items-center justify-center" aria-hidden="true"><KeyRound className="size-[var(--icon-size)]" /></span>
  </button>;
}

export function BrowserPairStatus({ pair, name }: { pair: BrowserPairAction; name: string }) {
  const t = useT();
  if (!pair.progress) return null;
  const { digits } = pair;
  return <div className="flex flex-col items-start gap-2 py-2 ps-[var(--machine-indent)] pe-[var(--side-gutter)] text-xs text-text-dim" data-testid="browser-pair">
    <div role="status" className="min-w-0 max-w-full wrap-anywhere">
      {digits ? <>
        <div dir="ltr" className="mb-1 font-mono text-lg font-semibold tracking-[var(--tracking-code)] tabular-nums text-text-strong" aria-label={digits.split("").join(" ")}>{digits.slice(0, 3)} {digits.slice(3)}</div>
        {t("Approve this browser on {name} only if the number matches.", { name })}
        <div className="mt-1">{t("In a terminal on that PC, run ovis approve.")}</div>
      </> : pair.failure ? relayFailureText(t, pair.failure, name).title : t("Connecting…")}
    </div>
    <div className="flex flex-wrap gap-1">
      {pair.progress === "failed" && <button type="button" className="btn" onClick={pair.start}>{t("Try again")}</button>}
      <button type="button" className="btn btn-ghost" onClick={pair.cancel}>{t(pair.progress === "failed" ? "Dismiss" : "Cancel")}</button>
    </div>
  </div>;
}

export interface MachineHeaderProps {
  pair?: BrowserPairAction | undefined;
  accountStatus?: { dot: StatusDotState | undefined; title: string } | undefined;
  machine: Machine;
  folded: boolean;
  onToggle(): void;
  compact: boolean;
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
  arrange?: { onDragStart(event: DragEvent<HTMLElement>): void; onDragEnd(): void; onMove(direction: -1 | 1): void } | undefined;
  /** a new workspace on this PC, the PC menu's own New workspace a press away */
  onNew?: (() => void) | undefined;
}

export function MachineHeader({ machine, pair, accountStatus, folded, onToggle, compact, dot, current = false, name, tail, titleRef, actions, menu, arrange, onNew }: MachineHeaderProps) {
  const t = useT();
  const wayWord = usePcWayWord();
  const way = pcWay(machine);
  const foldLabel = folded ? t("Expand {name}", { name: machine.name }) : t("Collapse {name}", { name: machine.name });
  const warning = logoutWarningText(machineLogoutWarning(machine), t);
  const dotClass = (state: string): string => {
    const base = "machine-dot ml-2 size-[var(--dot-size)] flex-none rounded-pill";
    switch (state) {
      case "connected": return `${base} is-connected bg-status-done`;
      case "polling": return `${base} is-polling bg-transparent shadow-[inset_0_0_0_var(--hairline)_var(--status-done)]`;
      case "error": return `${base} is-error bg-status-blocked`;
      case "connecting": return `${base} is-connecting bg-status-working [animation:pulse_var(--dur-pulse)_var(--ease-pulse)_infinite] motion-reduce:animate-none`;
      case "reconnecting": return `${base} is-reconnecting bg-status-working [animation:pulse_var(--dur-pulse)_var(--ease-pulse)_infinite] motion-reduce:animate-none`;
      default: return `${base} is-${state} bg-status-idle`;
    }
  };
  const body = <>
    <span className="sidebar-mark" aria-hidden="true"><Monitor /></span>
    {name ?? <span className="machine-name min-w-0 truncate" title={machine.name}>{machine.name}</span>}
    {name === undefined && tail !== undefined && <span className="machine-kind ml-2 flex-none text-xs font-normal text-text-dim">· {tail}</span>}
    {name === undefined && <MachineLogoutMark text={warning} />}
    {machine.kind === "local" && <span className="machine-kind ml-2 flex-none text-xs font-normal text-text-dim" title={t("The computer this app runs on")}>{t("Host")}</span>}
    {way !== null && !pair && <span className="machine-kind ml-2 flex-none text-xs font-normal text-text-dim" data-way={way}>{wayWord(way)}</span>}
    {machine.view_only === true && <span title={way && pair ? wayWord(way) : undefined} className="machine-kind ml-2 flex-none text-xs font-normal text-text-dim">{t("View only")}</span>}
    {accountStatus && <AccountPcDot {...accountStatus} />}
    {dot !== null && <span className={dotClass(dot.state)} title={dot.title} aria-hidden="true" />}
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
  const titleBase = machineTitleClass(compact, current, menu?.open);
  return <header className={`machine-header${compact ? " is-compact" : ""}${menu?.open ? " is-menu-open" : ""}${onNew ? " group/mh [@media(hover:hover)_and_(pointer:fine)_and_(min-width:769px)]:focus-within:pr-[calc(var(--side-gutter)+var(--side-action))] [@media(hover:hover)_and_(pointer:fine)_and_(min-width:769px)]:hover:pr-[calc(var(--side-gutter)+var(--side-action))]" : ""} relative flex items-center px-[var(--side-gutter)] select-none [-webkit-touch-callout:none]`} {...menu?.handlers}
    draggable={draggable || undefined} onDragStart={draggable ? arrange.onDragStart : undefined} onDragEnd={draggable ? arrange.onDragEnd : undefined}>
    {name !== undefined
      ? <div className={titleBase}>{body}</div>
      : <button ref={titleRef} type="button" className={`${titleBase}${current ? " is-current" : ""} focus-visible:outline-offset-[calc(var(--ring-offset)*-1)]`} aria-expanded={!folded} aria-label={foldLabel} aria-description={description || undefined}
        aria-keyshortcuts={[menu ? "Shift+F10" : null, arrange ? "Alt+ArrowUp Alt+ArrowDown" : null].filter(Boolean).join(" ") || undefined}
        onKeyDown={arrange ? onTitleKey : undefined}
        title={menuWords === null ? machine.name : `${machine.name} \u2014 ${menuWords}`} aria-current={current ? "true" : undefined} onClick={onToggle}>{body}</button>}
    {menu && <button type="button" className="visually-hidden machine-menu-reader" tabIndex={-1} aria-haspopup={menu.sheet ? "dialog" : "menu"} aria-expanded={menu.open}
      onClick={(event) => menu.onOpen(event.currentTarget.closest<HTMLElement>(".machine-header")!)}>{t("Manage {name}", { name: machine.name })}</button>}
    {actions}
    {pair && name === undefined && <BrowserPairButton pair={pair} name={machine.name} />}
    {onNew && <button type="button" className="machine-new sidebar-row-action [@media(hover:hover)_and_(pointer:fine)_and_(min-width:769px)]:absolute [@media(hover:hover)_and_(pointer:fine)_and_(min-width:769px)]:inset-y-0 [@media(hover:hover)_and_(pointer:fine)_and_(min-width:769px)]:right-[var(--side-gutter)] [@media(hover:hover)_and_(pointer:fine)_and_(min-width:769px)]:opacity-0 [@media(hover:hover)_and_(pointer:fine)_and_(min-width:769px)]:group-focus-within/mh:opacity-100 [@media(hover:hover)_and_(pointer:fine)_and_(min-width:769px)]:group-hover/mh:opacity-100" aria-label={`${t("New workspace")} · ${machine.name}`} title={t("New workspace")} onClick={onNew}><Plus aria-hidden="true" /></button>}
  </header>;
}
