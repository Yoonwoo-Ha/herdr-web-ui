export type DesktopLinks = { onOpen(listener: (query: string) => void): void };

export function desktopLinks(): DesktopLinks | undefined {
  const bridge = typeof window === "undefined" ? undefined : (window as Window & { ovisLink?: Partial<DesktopLinks> }).ovisLink;
  return typeof bridge?.onOpen === "function" ? bridge as DesktopLinks : undefined;
}

/** Shows the desktop app's window again when it is hidden or minimised, which a page's own focus() cannot; false where no such app is around the page. */
export function bringWindowBack(): boolean {
  const bridge = typeof window === "undefined" ? undefined : (window as Window & { ovisWindow?: { show?: unknown } }).ovisWindow;
  if (typeof bridge?.show !== "function") return false;
  bridge.show();
  return true;
}
