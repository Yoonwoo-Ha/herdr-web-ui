import { Dialog } from "@base-ui/react/dialog";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  type ComponentPropsWithRef,
  type CSSProperties,
  type MutableRefObject,
  type ReactNode,
  type Ref,
} from "react";

import { usePhoneSheetBack } from "../../lib/sheetHistory.ts";
import { useSheetSwipe } from "../../lib/sheets.ts";
import { typeAheadFocused } from "../../lib/typeAhead.ts";
import {
  focusInOtherModal,
  holdFocusSurface,
  isTopFocusTrap,
  nativeModalOver,
  overlayEntry,
  overlayStops,
  registerFocusTrap,
  tabTarget,
} from "../../lib/useFocusTrap.ts";
import { cn } from "./cn.ts";

const FOCUSABLE =
  "a[href],area[href],button,input,select,textarea,summary,iframe,audio[controls],video[controls],[tabindex],[contenteditable]";

const Z_CLASS = /^(?:[a-z0-9-]+:)*z-/;

function assignRef<T>(ref: Ref<T> | undefined, value: T | null): void {
  if (typeof ref === "function") ref(value);
  else if (ref) (ref as MutableRefObject<T | null>).current = value;
}

function reachable(node: HTMLElement): boolean {
  if (node.hasAttribute("data-base-ui-focus-guard")) return false;
  if (node.hasAttribute("disabled") || node.getAttribute("aria-hidden") === "true") return false;
  // Base UI's non-modal FloatingPortal temporarily sets `tabindex="-1"` and saves the prior value in `data-tabindex`
  // while focus sits outside the portal (e.g. in `.relay-pairing-prompt`); focusing restores it via `focusin`.
  const savedTabIndex = node.getAttribute("data-tabindex");
  if (node.tabIndex < 0 && (savedTabIndex === null || savedTabIndex.startsWith("-"))) return false;
  if (node.closest("[inert], fieldset[disabled]") !== null) return false;
  return node.getClientRects().length > 0;
}

function dialogStops(surface: HTMLElement): HTMLElement[] {
  return [...surface.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(reachable);
}

function isDisabledOrInert(node: HTMLElement): boolean {
  if (!node.isConnected) return true;
  if (node.hasAttribute("disabled") || (node as { disabled?: boolean }).disabled === true) return true;
  if (node.closest("[inert], fieldset[disabled]") !== null) return true;
  return false;
}

function isFocusableTarget(node: HTMLElement): boolean {
  return !isDisabledOrInert(node) && node.getAttribute("aria-hidden") !== "true";
}

function isImeEscape(event: Event): boolean {
  const key = event as KeyboardEvent;
  return key.isComposing === true || key.keyCode === 229;
}

export interface UiDialogProps
  extends Omit<Dialog.Popup.Props, "className" | "role" | "children" | "ref"> {
  open?: boolean | undefined;
  onClose: () => void;
  busy?: boolean | undefined;
  /** Pauses dismiss, focus capture and Tab handoff while another dialog covers this one. */
  paused?: boolean | undefined;
  /** Registers a phone Back history entry while open (default `true`). */
  manageBack?: boolean | undefined;
  /** Renders the mobile sheet drag grip when swipe-to-dismiss is active (default `true`). */
  sheetGrip?: boolean | undefined;
  disablePointerDismissal?: boolean | undefined;
  role?: "dialog" | "alertdialog" | undefined;
  /** Tailwind z-index class (e.g. `z-[calc(var(--z-modal)+4)]`) or inline CSS `zIndex` value. */
  zIndex?: string | undefined;
  surfaceRef?: Ref<HTMLDivElement> | undefined;
  className?: string | undefined;
  scrimClassName?: string | undefined;
  scrimProps?: Omit<Dialog.Viewport.Props, "className" | "style" | "children"> | undefined;
  children: ReactNode;
}

export function UiDialog({
  open = true,
  onClose,
  busy = false,
  paused = false,
  manageBack = true,
  sheetGrip = true,
  disablePointerDismissal = false,
  role = "dialog",
  render,
  zIndex,
  initialFocus,
  finalFocus,
  surfaceRef,
  className,
  scrimClassName,
  scrimProps,
  children,
  ...popupProps
}: UiDialogProps) {
  const surface = useRef<HTMLDivElement>(null);
  const scrimRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const heldCleanupRef = useRef<(() => void) | null>(null);
  const wasOpenRef = useRef(false);
  const focusStateRef = useRef({ open, paused, initialFocus });
  focusStateRef.current = { open, paused, initialFocus };
  const finalFocusRef = useRef(finalFocus);
  finalFocusRef.current = finalFocus;

  const syncHeldSurface = useCallback((node: HTMLDivElement | null, active: boolean): void => {
    heldCleanupRef.current?.();
    heldCleanupRef.current = active && node ? holdFocusSurface(node) : null;
  }, []);

  const captureOpener = useCallback((node: HTMLElement | null): void => {
    if (openerRef.current !== null) return;
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== document.body && (!node || !node.contains(active))) {
      openerRef.current = active;
    }
  }, []);

  const restoreOpener = useCallback((): void => {
    const opener = openerRef.current;
    openerRef.current = null;
    if (focusStateRef.current.paused || nativeModalOver(surface.current)) return;
    const requested = finalFocusRef.current;
    let target: HTMLElement | null = null;
    let explicit = false;
    if (requested === false) {
      return;
    } else if (typeof requested === "function") {
      const resolved = requested("");
      if (resolved === false || resolved === undefined) return;
      if (resolved instanceof HTMLElement) {
        target = resolved;
        explicit = true;
      } else {
        target = opener;
      }
    } else if (requested !== undefined && requested !== true && "current" in requested) {
      if (requested.current instanceof HTMLElement) {
        target = requested.current;
        explicit = true;
      } else {
        target = opener;
      }
    } else {
      target = opener;
    }
    // Background elements still carry Base UI's `aria-hidden="true"` until passive effect cleanup runs.
    if (!target || isDisabledOrInert(target)) return;
    const active = document.activeElement;
    if (
      !explicit &&
      active !== null &&
      active.isConnected &&
      active !== document.body &&
      active !== target &&
      !(surface.current && surface.current.contains(active))
    ) {
      return;
    }
    target.focus({ preventScroll: true });
    if (document.activeElement !== target) {
      queueMicrotask(() => {
        const current = document.activeElement;
        if (!isDisabledOrInert(target) && (current === null || !current.isConnected || current === document.body)) {
          target.focus({ preventScroll: true });
        }
      });
    }
  }, []);

  const focusDialog = useCallback((node: HTMLDivElement): void => {
    const { open: isOpen, paused: isPaused, initialFocus: wanted } = focusStateRef.current;
    if (!isOpen || isPaused || nativeModalOver(node)) return;
    captureOpener(node);
    if (wanted === false) return;
    if (node.contains(document.activeElement)) return;

    let target: HTMLElement | null = null;
    if (typeof wanted === "function") {
      const resolved = wanted("");
      if (resolved === false) return;
      if (resolved === true) {
        target = dialogStops(node)[0] ?? null;
      } else if (resolved instanceof HTMLElement) {
        target = resolved;
      }
    } else if (wanted === undefined || wanted === true) {
      target = dialogStops(node)[0] ?? null;
    } else if ("current" in wanted) {
      target = wanted.current;
    }

    if (target && isFocusableTarget(target)) {
      target.focus({ preventScroll: true });
    }
    if (!node.contains(document.activeElement)) {
      node.focus({ preventScroll: true });
    }
  }, [captureOpener]);

  const setSurface = useCallback(
    (node: HTMLDivElement | null) => {
      const attached = node !== null && node !== surface.current;
      surface.current = node;
      assignRef(surfaceRef, node);
      syncHeldSurface(node, focusStateRef.current.open && !focusStateRef.current.paused);
      if (attached) focusDialog(node);
    },
    [surfaceRef, syncHeldSurface, focusDialog],
  );

  // Restore focus in the layout phase (after React's commitMutationEffects / resetAfterCommit) when
  // `open` flips false while staying mounted, so React DOM does not restore selection back into the
  // still-mounted popup during exit transitions.
  useLayoutEffect(() => {
    if (open) {
      wasOpenRef.current = true;
      captureOpener(surface.current);
      return;
    }
    if (wasOpenRef.current) {
      wasOpenRef.current = false;
      restoreOpener();
    }
  }, [open, captureOpener, restoreOpener]);

  // Also restore focus when an open dialog unmounts directly (its popup is already detached).
  useLayoutEffect(
    () => () => {
      if (wasOpenRef.current) {
        wasOpenRef.current = false;
        restoreOpener();
      }
    },
    [restoreOpener],
  );

  // Own focus synchronously on open/unpause before first paint or MutationObserver delivery;
  // Base UI schedules its own initialFocus via microtask/rAF.
  useLayoutEffect(() => {
    syncHeldSurface(surface.current, open && !paused);
    if (open && !paused && surface.current) focusDialog(surface.current);
    return () => syncHeldSurface(null, false);
  }, [open, paused, focusDialog, syncHeldSurface]);

  const swipeActive = open && !busy && !paused;
  useSheetSwipe(surface, swipeActive ? onClose : null);
  usePhoneSheetBack(() => (busy || paused ? false : (onClose(), undefined)), open && manageBack);

  // Trap Tab / Shift+Tab synchronously inside this dialog and any visible `.relay-pairing-prompt`
  // overlay so focus wraps deterministically without relying on Base UI's async FocusGuard or
  // `aria-hidden` on `#root` (which hides sibling dialogs like SettingsDialog mounted in `#root`).
  useEffect(() => {
    if (!open || paused) return;
    const trap = {};
    const unregisterTrap = registerFocusTrap(trap);
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Tab" || typeAheadFocused()) return;
      const node = surface.current;
      if (!node || nativeModalOver(node) || focusInOtherModal(node)) return;
      const overlays = overlayStops();
      const holder = document.activeElement;
      const inSelf = holder instanceof Element && node.contains(holder);
      const inOverlay =
        holder instanceof Element && overlays.some((stop) => stop === holder || stop.contains(holder));
      if (!inSelf && !isTopFocusTrap(trap)) return;
      if (
        holder instanceof Element &&
        !inSelf &&
        !inOverlay &&
        holder.closest('[role="dialog"], [role="alertdialog"], [role="menu"]') !== null
      ) {
        return;
      }
      const stops = [...dialogStops(node), ...overlays];
      const stop = tabTarget(stops, holder, event.shiftKey);
      const next = stop && overlayEntry(stop, holder);
      event.preventDefault();
      if (!next) {
        node.focus({ preventScroll: true });
        return;
      }
      next.focus({ preventScroll: true });
      const prompt = next.closest<HTMLElement>(".relay-pairing-prompt");
      if (!prompt) return;
      prompt.scrollIntoView({ block: "nearest" });
      if (next !== prompt) next.scrollIntoView({ block: "nearest" });
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      unregisterTrap();
    };
  }, [open, paused]);

  const zClass = zIndex && Z_CLASS.test(zIndex) ? zIndex : undefined;
  const zStyle: CSSProperties | undefined = zIndex && !zClass ? { zIndex } : undefined;

  return (
    <Dialog.Root
      open={open}
      modal={false}
      disablePointerDismissal={busy || paused || disablePointerDismissal}
      onOpenChange={(nextOpen, details) => {
        if (nextOpen) return;
        if (details.reason === "focus-out") {
          details.allowPropagation();
          details.cancel();
          return;
        }
        if (paused || nativeModalOver(surface.current) || focusInOtherModal(surface.current)) {
          details.allowPropagation();
          details.cancel();
          return;
        }
        if (busy) {
          details.cancel();
          return;
        }
        if (details.reason === "outside-press") {
          if (scrimRef.current === null || details.event?.target !== scrimRef.current) {
            details.allowPropagation();
            details.cancel();
            return;
          }
        }
        if (details.reason === "escape-key") {
          if (isImeEscape(details.event) || details.event.defaultPrevented) {
            details.allowPropagation();
            details.cancel();
            return;
          }
          details.event.stopPropagation();
        }
        onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Viewport
          {...scrimProps}
          ref={scrimRef}
          style={zStyle}
          className={cn(
            "modal-scrim fixed inset-0 flex items-center justify-center bg-scrim max-[640px]:items-end max-[640px]:p-0",
            zIndex ? zClass : "z-[var(--z-modal)]",
            scrimClassName,
          )}
        >
          <Dialog.Popup
            {...popupProps}
            ref={setSurface}
            render={render}
            role={role}
            aria-modal="true"
            initialFocus={paused ? false : initialFocus}
            finalFocus={false}
            className={cn(
              "modal flex flex-col overflow-hidden rounded-xl border border-border-hairline-active bg-panel bg-clip-padding shadow-dialog max-[640px]:rounded-b-none",
              className,
            )}
          >
            {swipeActive && sheetGrip && (
              <span
                aria-hidden="true"
                className="hidden max-[640px]:block w-[var(--sheet-grip-w)] h-[var(--sheet-grip-h)] rounded-pill bg-border-strong mx-auto mt-[var(--space-2)] shrink-0"
              />
            )}
            {children}
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export interface UiDialogHeaderProps extends ComponentPropsWithRef<"header"> {
  /** Opt-in hairline divider below the header when scrolling or tabbed body needs separation. */
  bordered?: boolean | undefined;
}

export function UiDialogHeader({ bordered = false, className, ...props }: UiDialogHeaderProps) {
  return (
    <header
      className={cn(
        "modal-header flex items-center gap-2 px-5 py-4",
        bordered && "border-b border-border-hairline",
        className,
      )}
      {...props}
    />
  );
}

export interface UiDialogTitleProps extends Omit<Dialog.Title.Props, "className"> {
  className?: string | undefined;
}

export function UiDialogTitle({ className, ...props }: UiDialogTitleProps) {
  return (
    <Dialog.Title
      className={cn(
        "modal-title m-0 flex-1 text-lg font-semibold leading-[var(--lh-tight)] tracking-[var(--tracking-tight)] text-text-strong",
        className,
      )}
      {...props}
    />
  );
}

export interface UiDialogDescriptionProps extends Omit<Dialog.Description.Props, "className"> {
  className?: string | undefined;
}

export function UiDialogDescription({ className, ...props }: UiDialogDescriptionProps) {
  return <Dialog.Description className={cn("m-0 text-sm text-text", className)} {...props} />;
}

export function UiDialogBody({ className, ...props }: ComponentPropsWithRef<"div">) {
  return (
    <div
      className={cn("modal-body min-h-0 flex-1 overflow-y-auto px-5 py-4 [&:has(>.dir-browser)]:flex [&:has(>.dir-browser)]:flex-col [&:has(>.dir-browser)]:overflow-y-hidden", className)}
      {...props}
    />
  );
}

export type UiDialogFooterVariant = "well" | "bare";

export interface UiDialogFooterProps extends ComponentPropsWithRef<"footer"> {
  variant?: UiDialogFooterVariant | undefined;
}

export function UiDialogFooter({ variant = "well", className, ...props }: UiDialogFooterProps) {
  return (
    <footer
      className={cn(
        "modal-footer flex justify-end gap-2 px-5 py-3 [&_.btn-primary]:min-w-[var(--btn-submit-min-w)]",
        variant === "well" ? "border-t border-border-hairline bg-surface-well" : "border-t-0 bg-transparent",
        className,
      )}
      {...props}
    />
  );
}

export interface UiDialogCloseProps extends Omit<Dialog.Close.Props, "className"> {
  className?: string | undefined;
}

export function UiDialogClose({ type = "button", className, ...props }: UiDialogCloseProps) {
  return <Dialog.Close type={type} className={className} {...props} />;
}
