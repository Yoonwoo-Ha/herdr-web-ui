import { Dialog } from "@base-ui/react/dialog";
import {
  useCallback,
  useEffect,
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
  nativeModalOver,
  overlayEntry,
  overlayStops,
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
  if (node.tabIndex < 0) return false;
  if (node.closest("[inert]") !== null) return false;
  return node.getClientRects().length > 0;
}

function dialogStops(surface: HTMLElement): HTMLElement[] {
  return [...surface.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(reachable);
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
  const setSurface = useCallback(
    (node: HTMLDivElement | null) => {
      surface.current = node;
      assignRef(surfaceRef, node);
    },
    [surfaceRef],
  );

  useSheetSwipe(surface, open && !busy && !paused ? onClose : null);
  usePhoneSheetBack(() => (busy || paused ? false : (onClose(), undefined)), open && manageBack);

  // Hand Tab across an external `.relay-pairing-prompt` card when one is visible over this dialog.
  useEffect(() => {
    if (!open || paused) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Tab" || typeAheadFocused()) return;
      const node = surface.current;
      if (!node || nativeModalOver(node) || focusInOtherModal(node)) return;
      const overlays = overlayStops();
      if (overlays.length === 0) return;
      const holder = document.activeElement;
      const inOverlay =
        holder instanceof Element && overlays.some((stop) => stop === holder || stop.contains(holder));
      if (
        holder instanceof Element &&
        !node.contains(holder) &&
        !inOverlay &&
        holder.closest('[role="dialog"], [role="alertdialog"], [role="menu"]') !== null
      ) {
        return;
      }
      const stops = [...dialogStops(node), ...overlays];
      const stop = tabTarget(stops, holder, event.shiftKey);
      const next = stop && overlayEntry(stop, holder);
      if (!next) return;
      event.preventDefault();
      event.stopPropagation();
      next.focus({ preventScroll: true });
      const prompt = next.closest<HTMLElement>(".relay-pairing-prompt");
      if (!prompt) return;
      prompt.scrollIntoView({ block: "nearest" });
      if (next !== prompt) next.scrollIntoView({ block: "nearest" });
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, paused]);

  const zClass = zIndex && Z_CLASS.test(zIndex) ? zIndex : undefined;
  const zStyle: CSSProperties | undefined = zIndex && !zClass ? { zIndex } : undefined;

  return (
    <Dialog.Root
      open={open}
      modal="trap-focus"
      disablePointerDismissal={busy || paused || disablePointerDismissal}
      onOpenChange={(nextOpen, details) => {
        if (nextOpen) return;
        if (busy || paused || nativeModalOver(surface.current)) {
          details.cancel();
          return;
        }
        if (details.reason === "escape-key") {
          if (isImeEscape(details.event) || focusInOtherModal(surface.current)) {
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
            finalFocus={paused ? false : finalFocus}
            className={cn(
              "modal flex flex-col overflow-hidden rounded-xl border border-border bg-panel shadow-menu max-[640px]:rounded-b-none",
              className,
            )}
          >
            {children}
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function UiDialogHeader({ className, ...props }: ComponentPropsWithRef<"header">) {
  return (
    <header
      className={cn("modal-header flex items-center gap-2 border-b border-border px-5 py-4", className)}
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
      className={cn("modal-title m-0 flex-1 text-lg font-semibold text-text-strong", className)}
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
      className={cn("modal-body min-h-0 flex-1 overflow-y-auto px-5 py-4", className)}
      {...props}
    />
  );
}

export function UiDialogFooter({ className, ...props }: ComponentPropsWithRef<"footer">) {
  return (
    <footer
      className={cn("modal-footer flex justify-end gap-2 border-t border-border px-5 py-3", className)}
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
