import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ComponentPropsWithoutRef, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { Dialog } from "@base-ui/react/dialog";
import { Menu } from "@base-ui/react/menu";
import { Check, type LucideIcon } from "lucide-react";

import "./RowMenu.css";

import { useT } from "../lib/i18n.ts";
import { useMediaQuery } from "../lib/useMediaQuery.ts";
import { safeAreaInsets } from "../lib/safeArea.ts";
import { SHEET_QUERY, useSheetSwipe } from "../lib/sheets.ts";
import { BACK_QUERY, useSheetHistory } from "../lib/sheetHistory.ts";
import { typeAheadFocused } from "../lib/typeAhead.ts";

export interface RowMenuItem {
  id: string;
  label: string;
  hint?: string;
  title?: string;
  icon: LucideIcon;
  glyph?: ReactNode;
  divider?: boolean | undefined;
  danger?: boolean;
  current?: boolean;
  checked?: boolean;
  /** shown with its state but not runnable here (a watching device and a shared switch): it keeps its place in the keyboard order, and a press on it leaves the menu open */
  disabled?: boolean;
  /** runs and leaves the menu open (a "Show more" that adds items): the item that then stands in its place takes the focus */
  keepOpen?: boolean;
  run: () => void;
  aside?: { label: string; icon: LucideIcon; run: () => void };
}

interface Props {
  anchor: HTMLElement;
  point?: { x: number; y: number } | undefined;
  restoreFocusTo?: HTMLElement | null | undefined;
  title: string;
  subtitle?: string | undefined;
  alert?: string | undefined;
  detail?: string | undefined;
  header?: ReactNode;
  items: RowMenuItem[];
  align?: "start" | "end";
  onClose: () => void;
  variant?: "paths";
  choice?: boolean;
}

const EDGE = 8;
const POPOVER_ITEMS = '[role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"]';
const SHEET_ITEMS = '.row-sheet-item, .row-sheet-aside, .row-sheet-cancel';
const CHOSEN = '.row-sheet-item[aria-checked="true"]';

const renderMenuButton = ({ "aria-disabled": ariaDisabled, ...props }: ComponentPropsWithoutRef<"button">) => (
  <button type="button" {...props} aria-disabled={ariaDisabled === true || ariaDisabled === "true" ? "true" : undefined} />
);

const anchors = new WeakMap<Element, HTMLElement>();
export function rowMenuAnchor(node: Element): HTMLElement | null {
  const surface = node.closest(".row-menu, .row-sheet");
  return surface === null ? null : anchors.get(surface) ?? null;
}

function isAnchorHidden(anchor: HTMLElement, clips: readonly { readonly parent: HTMLElement; readonly x: boolean; readonly y: boolean }[]): boolean {
  if (!anchor.isConnected) return true;
  const rect = anchor.getBoundingClientRect();
  let left = Math.max(0, rect.left), right = Math.min(window.innerWidth, rect.right);
  let top = Math.max(0, rect.top), bottom = Math.min(window.innerHeight, rect.bottom);
  for (const { parent, x, y } of clips) {
    const bounds = parent.getBoundingClientRect();
    if (x) {
      const edge = bounds.left + parent.clientLeft;
      left = Math.max(left, edge);
      right = Math.min(right, edge + parent.clientWidth);
    }
    if (y) {
      const edge = bounds.top + parent.clientTop;
      top = Math.max(top, edge);
      bottom = Math.min(bottom, edge + parent.clientHeight);
    }
  }
  return left >= right || top >= bottom;
}

export function RowMenu({ anchor, point, restoreFocusTo, title, subtitle, alert, detail, header, items, align = "end", onClose, variant, choice = false }: Props) {
  const t = useT();
  const sheet = useMediaQuery(SHEET_QUERY);
  const surface = useRef<HTMLDivElement>(null);
  const alertId = useId();
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const closed = useRef(false);
  const closeOnce = useCallback(() => {
    if (closed.current) return;
    closed.current = true;
    onCloseRef.current();
  }, []);
  const [viewport, setViewport] = useState(() => ({ x: 0, y: 0, width: window.innerWidth, height: window.innerHeight }));
  useEffect(() => {
    const sync = (): void => setViewport({ x: 0, y: 0, width: window.innerWidth, height: window.innerHeight });
    window.addEventListener("resize", sync);
    return () => window.removeEventListener("resize", sync);
  }, []);
  // a sheet's head scrolls past its share of the screen (RowMenu.css). While it does, a keyboard has to reach the
  // rest of its words: it is a named region and a stop of Tab, and its other keys scroll it
  const head = useRef<HTMLDivElement>(null);
  const [headNode, setHeadNode] = useState<HTMLDivElement | null>(null);
  const [headScrolls, setHeadScrolls] = useState(false);
  const setHead = useCallback((node: HTMLDivElement | null) => {
    head.current = node;
    setHeadNode(node);
  }, []);
  useLayoutEffect(() => {
    if (headNode === null || typeof ResizeObserver === "undefined") return;
    const read = (): void => setHeadScrolls(headNode.scrollHeight > headNode.clientHeight);
    read();
    const resized = new ResizeObserver(read);
    resized.observe(headNode);
    return () => resized.disconnect();
  }, [headNode]);
  useSheetSwipe(surface, sheet ? onClose : null);
  useSheetHistory(useMediaQuery(BACK_QUERY), onClose);
  // The press keeps the focus in the sheet: its blur would close it on the mousedown, and the mouseup
  // after it would land on what lies behind
  const pressedScrim = useRef(false);
  const handOff = useRef<number | null>(null);

  const setSurface = useCallback((node: HTMLDivElement | null) => {
    const prev = surface.current;
    if (prev !== null && prev !== node) anchors.delete(prev);
    surface.current = node;
    if (node !== null) anchors.set(node, anchor);
  }, [anchor]);

  // Close a desktop popover when its anchor detaches or scrolls outside a clipping ancestor.
  useLayoutEffect(() => {
    if (sheet) return;
    if (!anchor.isConnected) { closeOnce(); return; }
    const origin = anchor.getBoundingClientRect();
    const hasGeometry = origin.width > 0 || origin.height > 0 || origin.left !== 0 || origin.top !== 0;
    const clips: { readonly parent: HTMLElement; readonly x: boolean; readonly y: boolean }[] = [];
    for (let parent = anchor.parentElement; parent && parent !== document.documentElement; parent = parent.parentElement) {
      const { overflowX, overflowY } = getComputedStyle(parent);
      const x = overflowX !== "visible";
      const y = overflowY !== "visible";
      if (x || y) clips.push({ parent, x, y });
    }
    let frame = 0;
    const watch = (): void => {
      if (!anchor.isConnected || (hasGeometry && isAnchorHidden(anchor, clips))) { closeOnce(); return; }
      frame = window.requestAnimationFrame(watch);
    };
    frame = window.requestAnimationFrame(watch);
    return () => window.cancelAnimationFrame(frame);
  }, [anchor, closeOnce, sheet]);

  // Intercept Escape at window capture so window-level Escape shortcuts (e.g. sidebar selection clear) stay behind the menu.
  useEffect(() => {
    const onEscape = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      event.preventDefault();
      closeOnce();
    };
    window.addEventListener("keydown", onEscape, true);
    return () => window.removeEventListener("keydown", onEscape, true);
  }, [closeOnce]);

  // Focus the first popover item once mounted so keyboard navigation and typeahead start on it.
  useEffect(() => {
    if (sheet) return;
    const frame = window.requestAnimationFrame(() => {
      const node = surface.current;
      if (!node) return;
      if (document.activeElement && document.activeElement !== node && node.contains(document.activeElement)) return;
      node.querySelector<HTMLElement>(POPOVER_ITEMS)?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [sheet]);

  useLayoutEffect(() => {
    const index = handOff.current;
    handOff.current = null;
    const next = index === null ? undefined : items[Math.min(index, items.length - 1)];
    if (next === undefined) return;
    [...(surface.current?.querySelectorAll<HTMLElement>("[data-item]") ?? [])].find((button) => button.getAttribute("data-item") === next.id)?.focus();
  }, [items]);

  const positionAnchor = useMemo(() => {
    if (!point) return anchor;
    const origin = anchor.getBoundingClientRect();
    return {
      contextElement: anchor,
      getBoundingClientRect() {
        const rect = anchor.getBoundingClientRect();
        return new DOMRect(point.x + rect.left - origin.left, point.y + rect.top - origin.top, 0, 0);
      },
    };
  }, [anchor, point]);

  // Restore focus synchronously on unmount so a menu action that mounts an autoFocus input (e.g. inline rename)
  // keeps focus rather than having an async microtask focus return blur and cancel it.
  useLayoutEffect(() => () => {
    closed.current = true;
    if (typeAheadFocused()) return;
    const target = restoreFocusTo === undefined ? anchor : restoreFocusTo;
    if (target?.isConnected) target.focus({ preventScroll: true });
  }, [anchor, restoreFocusTo]);

  const onSheetKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    const stops = [...(surface.current?.querySelectorAll<HTMLElement>(SHEET_ITEMS) ?? [])];
    const focused = document.activeElement as HTMLElement;
    const scroller = headScrolls ? head.current : null;
    if (scroller !== null && focused === scroller && event.key !== "Tab") return;
    const tabStops = scroller === null ? stops : [scroller, ...stops];
    const choices = choice ? stops.filter((button) => button.getAttribute("role") === "menuitemradio") : [];
    const inChoice = choices.includes(focused);
    const buttons = inChoice && event.key !== "Tab" ? choices : stops;
    const index = buttons.indexOf(focused);
    const move = (list: readonly HTMLElement[], next: number): void => {
      event.preventDefault();
      list[point ? Math.max(0, Math.min(list.length - 1, next)) : (next + list.length) % list.length]?.focus();
    };
    if (event.key === "ArrowDown") move(buttons, index + 1);
    else if (event.key === "ArrowUp") move(buttons, index - 1);
    else if (event.key === "Home") move(buttons, 0);
    else if (event.key === "End") move(buttons, buttons.length - 1);
    else if (event.key === "Tab" && choices.length > 0) {
      const stop = inChoice ? focused : choices.find((button) => button.getAttribute("aria-checked") === "true") ?? choices[0]!;
      const ring = tabStops.filter((button) => !choices.includes(button) || button === stop);
      event.preventDefault();
      ring[(ring.indexOf(inChoice ? stop : focused) + (event.shiftKey ? -1 : 1) + ring.length) % ring.length]?.focus();
    }
  };

  const keepFocus = (event: ReactMouseEvent<HTMLButtonElement>): void => event.preventDefault();

  const overModal = anchor.closest('[aria-modal="true"]') !== null;

  const runSheet = (item: RowMenuItem): void => {
    if (item.disabled) return;
    if (item.keepOpen) handOff.current = items.indexOf(item);
    else closeOnce();
    item.run();
  };
  const runDesktop = (item: RowMenuItem): void => {
    if (item.disabled) return;
    if (item.keepOpen) handOff.current = items.indexOf(item);
    else closeOnce();
    item.run();
  };
  const runAside = (aside: NonNullable<RowMenuItem["aside"]>): void => {
    closeOnce();
    aside.run();
  };

  if (sheet) {
    return (
      <Dialog.Root
        open
        modal="trap-focus"
        disablePointerDismissal
        onOpenChange={(open, details) => {
          if (open) return;
          if (details.reason === "escape-key") {
            details.event.stopPropagation();
            details.event.preventDefault();
          }
          closeOnce();
        }}
      >
        <Dialog.Portal>
          <Dialog.Viewport
            className={`modal-scrim${overModal ? " is-over-modal" : ""}`}
            onPointerDown={(event) => { pressedScrim.current = event.target === event.currentTarget; }}
            onMouseDown={(event) => { if (event.target === event.currentTarget) event.preventDefault(); }}
            onClick={(event) => { if (event.target === event.currentTarget && pressedScrim.current) closeOnce(); }}
          >
            <Dialog.Popup
              ref={setSurface}
              className="modal row-sheet"
              role="dialog"
              aria-modal="true"
              aria-label={title}
              initialFocus={() => (choice ? surface.current?.querySelector<HTMLElement>(CHOSEN) : null) ?? surface.current?.querySelector<HTMLElement>(SHEET_ITEMS) ?? true}
              finalFocus={false}
              onKeyDown={onSheetKeyDown}
            >
              <span className="row-sheet-grip" aria-hidden="true" />
              <div ref={setHead} className="row-sheet-head" {...(headScrolls ? { tabIndex: 0, role: "region", "aria-label": title } : {})}>
                {header || <>
                  <span className="row-sheet-title">{title}</span>
                  {subtitle && <span className="row-sheet-subtitle">{subtitle}</span>}
                </>}
                {alert && <span className="row-sheet-alert">{alert}</span>}
                {detail && <span className="row-sheet-detail">{detail}</span>}
              </div>
              <div className="row-sheet-items" role={choice ? "menu" : undefined} aria-label={choice ? title : undefined}>
                {items.map((item) => {
                  const button = (
                    <button key={item.id} type="button" data-item={item.id} className={`row-sheet-item${item.danger ? " is-danger" : ""}${item.divider && !item.aside ? " has-divider" : ""}${item.disabled ? " is-disabled" : ""}`} aria-current={item.current ? "true" : undefined} role={choice ? "menuitemradio" : undefined} aria-checked={choice ? item.checked === true : undefined} aria-pressed={choice ? undefined : item.checked} aria-disabled={item.disabled || undefined} title={item.title} onMouseDown={keepFocus} onMouseEnter={point ? (event) => event.currentTarget.focus({ preventScroll: true }) : undefined} onClick={() => runSheet(item)}>
                      {item.glyph ?? <item.icon aria-hidden="true" />}
                      <span className="row-sheet-label">{item.label}</span>
                      {item.hint && <span className="row-sheet-hint">{item.hint}</span>}
                      {item.checked && <Check className="row-sheet-check" aria-hidden="true" />}
                    </button>
                  );
                  if (!item.aside) return button;
                  const { aside } = item;
                  return (
                    <div key={item.id} className={`row-sheet-line${item.divider ? " has-divider" : ""}${item.current ? " is-current" : ""}`}>
                      {button}
                      <button type="button" className="row-sheet-aside" aria-label={aside.label} title={aside.label} onMouseDown={keepFocus} onClick={() => runAside(aside)}>
                        <aside.icon aria-hidden="true" />
                      </button>
                    </div>
                  );
                })}
              </div>
              <Dialog.Close type="button" className="btn row-sheet-cancel" onMouseDown={keepFocus}>{t("Cancel")}</Dialog.Close>
            </Dialog.Popup>
          </Dialog.Viewport>
        </Dialog.Portal>
      </Dialog.Root>
    );
  }

  const safe = safeAreaInsets();
  const collisionPadding = { top: safe.top + EDGE, right: safe.right + EDGE, bottom: safe.bottom + EDGE, left: safe.left + EDGE };
  const chosenValue = choice ? items.find((item) => item.checked)?.id ?? "" : undefined;

  const renderDesktopItem = (item: RowMenuItem): ReactNode => {
    const itemClass = `menu-item${item.danger ? " is-danger" : ""}${item.disabled ? " is-disabled" : ""}`;
    const body = (
      <>
        {item.glyph ?? <item.icon aria-hidden="true" />}
        <span className="menu-item-main">{item.label}</span>
        {item.hint && <span className="menu-item-hint">{item.hint}</span>}
        {item.checked && <Check className="menu-item-check" aria-hidden="true" />}
      </>
    );
    const shared = {
      render: renderMenuButton,
      nativeButton: true as const,
      "data-item": item.id,
      label: item.label,
      className: itemClass,
      disabled: item.disabled,
      closeOnClick: false,
      "aria-current": item.current ? ("true" as const) : undefined,
      title: item.title,
      onClick: () => runDesktop(item),
    };
    const control = choice
      ? <Menu.RadioItem value={item.id} {...shared}>{body}</Menu.RadioItem>
      : item.checked !== undefined
        ? <Menu.CheckboxItem checked={item.checked} {...shared}>{body}</Menu.CheckboxItem>
        : <Menu.Item {...shared}>{body}</Menu.Item>;
    return (
      <Fragment key={item.id}>
        {item.divider && <Menu.Separator className="row-menu-divider" />}
        {control}
        {item.aside && (
          <Menu.Item
            render={renderMenuButton}
            nativeButton
            closeOnClick={false}
            label={item.aside.label}
            className="menu-item row-menu-aside"
            aria-label={item.aside.label}
            title={item.aside.label}
            onClick={() => runAside(item.aside!)}
          >
            <item.aside.icon aria-hidden="true" />
            <span className="menu-item-main">{item.aside.label}</span>
          </Menu.Item>
        )}
      </Fragment>
    );
  };

  return (
    <Menu.Root
      open
      modal={false}
      loopFocus={!point}
      highlightItemOnHover={Boolean(point)}
      onOpenChange={(open, details) => {
        if (open) return;
        if (details.reason === "outside-press" && !point) {
          const target = details.event?.target as Node | null;
          if (target && anchor.contains(target)) {
            details.cancel();
            return;
          }
        }
        if (details.reason === "escape-key") {
          details.event.stopPropagation();
          details.event.preventDefault();
        }
        closeOnce();
      }}
    >
      <Menu.Portal>
        <Menu.Positioner
          className={`row-menu-positioner${overModal ? " is-over-modal" : ""}`}
          positionMethod="fixed"
          anchor={positionAnchor}
          side="bottom"
          align={point ? "start" : align}
          sideOffset={point ? 0 : 4}
          collisionBoundary={viewport}
          collisionPadding={collisionPadding}
          collisionAvoidance={point ? { side: "shift", align: "shift", fallbackAxisSide: "none" } : { side: "flip", align: "shift", fallbackAxisSide: "none" }}
        >
          <Menu.Popup
            ref={setSurface}
            className={`menu row-menu${overModal ? " is-over-modal" : ""}${variant === "paths" ? " row-menu-paths" : ""}`}
            aria-label={title}
            aria-describedby={alert ? alertId : undefined}
            finalFocus={false}
            onKeyDown={(event) => {
              if (event.key === "Tab") {
                event.preventDefault();
                closeOnce();
              }
            }}
          >
            {/* the reason describes the menu: a screen reader inside a menu reads its items, and nothing that stands between them */}
            {(header || alert) && <div className="row-menu-header" role="presentation">{header}{alert && <span id={alertId} className="row-menu-alert">{alert}</span>}</div>}
            {choice ? <Menu.RadioGroup value={chosenValue}>{items.map(renderDesktopItem)}</Menu.RadioGroup> : items.map(renderDesktopItem)}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
