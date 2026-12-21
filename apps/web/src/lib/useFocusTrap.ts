/**
 * What every `aria-modal` surface owes its keyboard: Tab stays inside it, and the focus goes
 * back to whatever opened it. Browsers do not enforce the first for the keyboard, and nothing
 * does the second for us - lifted from ConfirmDialog, which was the one dialog that had both.
 *
 * A dialog is a `UiDialog` (components/ui/Dialog.tsx), which has both. `useFocusTrap(open)` is for
 * the few surfaces that cannot be one (conventions.test.ts lists them) and returns the ref for the
 * surface. Give the surface `tabIndex={-1}` when it can hold the focus itself (a dialog whose
 * controls are all disabled while it works). Both keep Tab with `useTabTrap`.
 */
import { useEffect, useLayoutEffect, useRef, type MutableRefObject, type RefObject } from "react";
import { typeAheadFocused } from "./typeAhead.ts";

const FOCUSABLE = [
  "a[href]",
  "area[href]",
  "button",
  "input",
  "select",
  "textarea",
  "summary",
  "iframe",
  "audio[controls]",
  "video[controls]",
  "[tabindex]",
  "[contenteditable]",
].join(",");

export interface FocusTrapOptions {
  initialFocus?: RefObject<HTMLElement | null>;
  shouldRestore?: () => boolean;
  paused?: boolean;
  leadingStops?: () => readonly HTMLElement[];
  startOnSurface?: boolean;
}

const heldSurfaces = new Set<HTMLElement>();

export function holdFocusSurface(node: HTMLElement): () => void {
  heldSurfaces.add(node);
  return () => { heldSurfaces.delete(node); };
}

export function inFocusTrap(node: Element): boolean {
  for (const surface of heldSurfaces) if (surface.contains(node)) return true;
  // UiDialog (Base UI Dialog.Popup) hands Tab across external `.relay-pairing-prompt` cards itself
  // without joining `heldSurfaces`; its open popup carries `data-open` and `aria-modal="true"` on `.modal`.
  return node.closest('.modal[aria-modal="true"][data-open]') !== null;
}

function reachable(node: HTMLElement): boolean {
  if (node.hasAttribute("data-base-ui-focus-guard")) return false;
  if (node.hasAttribute("disabled") || node.getAttribute("aria-hidden") === "true") return false;
  // Base UI's non-modal FloatingPortal temporarily sets `tabindex="-1"` and saves the prior value in `data-tabindex`
  // while focus sits outside the portal (e.g. in `.relay-pairing-prompt`); focusing restores it via `focusin`.
  const savedTabIndex = node.getAttribute("data-tabindex");
  if (node.tabIndex < 0 && (savedTabIndex === null || savedTabIndex.startsWith("-"))) return false;
  // a disconnected PC's cached rows are inert: the browser refuses them the focus, so Tab must not stop there
  if (node.closest("[inert], fieldset[disabled]") !== null) return false;
  // hidden ancestors and collapsed sections report no box at all
  return node.getClientRects().length > 0;
}

/** the first control after `anchor` in the page that can take the focus: where it goes when what held it is gone */
export function controlAfter(anchor: Element): HTMLElement | null {
  return [...anchor.ownerDocument.querySelectorAll<HTMLElement>(FOCUSABLE)]
    .find((node) => (anchor.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0 && reachable(node)) ?? null;
}

export function tabStops(surface: HTMLElement, leading: readonly HTMLElement[] = []): HTMLElement[] {
  return [...leading, ...surface.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(reachable);
}

/**
 * The stops of what lies over every dialog without being one: a device waiting for this PC's approval
 * (components/RelayPairingPrompt.tsx). They follow the dialog's own in its Tab order, so a prompt that
 * left the focus in one of the dialog's fields can still be answered by keyboard. Each prompt is a stop
 * itself, before its buttons: Tab from the dialog lands on the prompt, never straight on Approve, and so
 * does Shift+Tab, which would reach its last button first (`overlayEntry`).
 */
function overlayStops(): HTMLElement[] {
  const stops: HTMLElement[] = [];
  for (const prompt of document.querySelectorAll<HTMLElement>(".relay-pairing-prompt")) {
    // refused the focus under an inert column, or not drawn: no stop
    if (prompt.closest("[inert]") !== null || prompt.getClientRects().length === 0) continue;
    stops.push(prompt, ...[...prompt.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(reachable));
  }
  return stops;
}

function overlayOf(stop: Element): HTMLElement | undefined {
  return [...document.querySelectorAll<HTMLElement>(".relay-pairing-prompt")].find((prompt) => prompt.contains(stop));
}

/**
 * Where the focus goes when Tab's next stop is `next`: a button of a waiting prompt is reached only from
 * inside that prompt. From outside it (Shift+Tab from the dialog's first stop, or from the prompt below)
 * the prompt itself is entered first, so two Shift+Tabs and an Enter typed for the dialog never press Approve.
 */
function overlayEntry(next: HTMLElement, active: Element | null): HTMLElement {
  const overlay = overlayOf(next);
  return overlay === undefined || overlay === next || (active !== null && overlay.contains(active)) ? next : overlay;
}

export function tabTarget(stops: readonly HTMLElement[], active: Element | null, back: boolean): HTMLElement | undefined {
  const at = active === null ? -1 : stops.indexOf(active as HTMLElement);
  return back
    ? (at <= 0 ? stops[stops.length - 1] : stops[at - 1])
    : (at === stops.length - 1 ? stops[0] : stops[at + 1]);
}

/**
 * A native modal (`showModal()`, as Add PC opens) the surface is not part of. It never joins
 * `openTraps`, but the browser puts it in the top layer and makes the rest of the page inert, so
 * while it is open it owns Tab, Escape and the focus, and every trap and overlay beneath stands down.
 */
export function nativeModalOver(surface: HTMLElement | null): boolean {
  for (const dialog of document.querySelectorAll("dialog")) {
    if (!dialog.matches(":modal")) continue;
    if (surface && (dialog.contains(surface) || surface.contains(dialog))) continue;
    return true;
  }
  return false;
}

/**
 * The keyboard is in another `aria-modal` surface than this one. Window and document listeners run in the order
 * they were added, not the order the dialogs are drawn in, so a dialog beneath leaves this Escape to the one in
 * front, the one with the focus (#3037).
 */
export function focusInOtherModal(surface: HTMLElement | null): boolean {
  const focused = document.activeElement?.closest("[aria-modal='true']");
  return focused != null && focused !== surface;
}

const openTraps: object[] = [];

/**
 * Keeps Tab in `surface` while `active`, and hands it across a device waiting for approval drawn over it
 * (`overlayStops`). It owns the key synchronously: Base UI's focus guards move the focus only after the browser did.
 * With the focus in none of the open surfaces (a terminal took it), the last one opened takes the key.
 */
export function useTabTrap(surface: RefObject<HTMLElement | null>, active: boolean, leadingStops?: () => readonly HTMLElement[]): void {
  const leading = useRef(leadingStops);
  leading.current = leadingStops;
  useEffect(() => {
    if (!active) return;
    const trap = {};
    openTraps.push(trap);
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Tab" || typeAheadFocused()) return;
      const holder = document.activeElement;
      // a surface that hands its keys to another page keeps Tab (components/BrowserControlView.tsx)
      if (holder?.closest("[data-remote-keys]")) return;
      const node = surface.current;
      if (!node || nativeModalOver(node) || focusInOtherModal(node)) return;
      if (holder === null || !node.contains(holder)) {
        if (openTraps.at(-1) !== trap) return;
        if (holder !== null && overlayOf(holder) === undefined && holder.closest('[role="dialog"], [role="alertdialog"], [role="menu"]') !== null) return;
      }
      const stop = tabTarget([...tabStops(node, leading.current?.()), ...overlayStops()], holder, event.shiftKey);
      const next = stop ? overlayEntry(stop, holder) : node;
      event.preventDefault();
      next.focus({ preventScroll: true });
      // several waiting prompts in a short window scroll: the one Tab lands in is brought into view, its
      // words and number first and then the button on it, so nothing is approved unread
      const overlay = overlayOf(next);
      if (!overlay) return;
      overlay.scrollIntoView({ block: "nearest" });
      if (next !== overlay) next.scrollIntoView({ block: "nearest" });
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      openTraps.splice(openTraps.indexOf(trap), 1);
    };
  }, [active, surface]);
}

export function useFocusTrap<T extends HTMLElement>(open: boolean, options: FocusTrapOptions = {}): MutableRefObject<T | null> {
  const surface = useRef<T | null>(null);
  const latest = useRef(options);
  latest.current = options;
  // Own the keyboard in the opening commit: a menu can just have restored the terminal,
  // whose Escape handler would consume a key arriving before the first animation frame.
  useLayoutEffect(() => {
    if (!open) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    return () => {
      if (latest.current.paused || latest.current.shouldRestore?.() === false || !opener?.isConnected || nativeModalOver(surface.current)) return;
      opener.focus({ preventScroll: true });
      if (document.activeElement !== opener) queueMicrotask(() => {
        const active = document.activeElement;
        if (opener.isConnected && (active === null || active === document.body)) opener.focus({ preventScroll: true });
      });
    };
  }, [open]);

  useLayoutEffect(() => {
    if (!open || options.paused) return;
    const node = surface.current;
    if (node && !nativeModalOver(node) && !node.contains(document.activeElement)) {
      // AutoFocus or a child's layout effect may already have placed focus inside the surface.
      // Otherwise try the preferred control, then a tab stop, then the surface: a connected
      // control can still refuse focus (disabled, hidden or inside a disabled fieldset).
      const wanted = latest.current.startOnSurface ? node : latest.current.initialFocus?.current;
      wanted?.focus({ preventScroll: true });
      if (!node.contains(document.activeElement)) tabStops(node)[0]?.focus({ preventScroll: true });
      if (!node.contains(document.activeElement)) node.focus({ preventScroll: true });
    }
  }, [open, options.paused]);

  useLayoutEffect(() => {
    if (!open || options.paused) return;
    const node = surface.current;
    if (!node) return;
    heldSurfaces.add(node);
    return () => { heldSurfaces.delete(node); };
  }, [open, options.paused]);

  useTabTrap(surface, open && !options.paused, options.leadingStops);

  return surface;
}

export function useFocusReturn(shown: boolean): void {
  useLayoutEffect(() => {
    if (!shown) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    return () => {
      // after the surface left the DOM: a focus it held is the body's now
      const active = document.activeElement;
      if (active !== null && active !== document.body) return;
      if (opener?.isConnected && !nativeModalOver(null)) opener.focus({ preventScroll: true });
    };
  }, [shown]);
}
