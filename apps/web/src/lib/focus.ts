/**
 * Runs a frame later, once React has taken the vanished control out of the document.
 */
export function focusWorkspaceListToggle(when: "always" | "lost" = "always"): void {
  window.requestAnimationFrame(() => {
    if (when === "lost" && document.activeElement !== null && document.activeElement !== document.body) return;
    const shown = (selector: string): HTMLElement | undefined => [...document.querySelectorAll<HTMLElement>(selector)].find((toggle) => toggle.getClientRects().length > 0);
    shown(".app-header .drawer-toggle, .app-header .sidebar-toggle")?.focus();
  });
}

/**
 * Whether a modal surface is up (Settings, a dialog). A pane that appears under one, as a link
 * that opens Settings mounts it beneath the dialog (next/bridge/lib/deepLink.ts), must not take the focus out
 * of the modal: its composer and its grid leave the keyboard where it is.
 */
export function modalOpen(): boolean {
  return document.querySelector("[aria-modal='true'], dialog[open]") !== null;
}

export interface FocusWatch {
  /** the keyboard moved since the watch began, and a control holds it now */
  moved(): boolean;
  stop(): void;
}

/**
 * Watches, from now until `stop`, for the keyboard moving: a terminal that takes the keyboard once something
 * it waited for lands (its font) must not take it from what the user pressed meanwhile, as the usage popover
 * the press opened closes when its button loses the focus. Every move counts, not only where the focus ends:
 * it can leave a button and come back to it, as a pane switched to from the button takes the keyboard and a
 * press on the button takes it back. A move into the terminal counts too, and it holds the keyboard then.
 */
export function watchFocusMoves(): FocusWatch {
  let moved = false;
  const seen = (): void => { moved = true; };
  document.addEventListener("focusin", seen, true);
  return {
    moved: () => moved && document.activeElement !== null && document.activeElement !== document.body,
    stop: () => document.removeEventListener("focusin", seen, true),
  };
}
