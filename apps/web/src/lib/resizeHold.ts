/**
 * Ref-counted hold during a layout drag or pane transition. Terminals skip intermediate
 * `fit()` and PTY `SIGWINCH` reflows and refit once at the final box.
 */
let activeHolds = 0;
/** While it is on the root, no page or PDF takes the pointer (PaneCanvas.css): it would end a drag that crosses it. */
const HELD = "data-layout-resizing";
const listeners = new Set<() => void>();

export function isLayoutResizing(): boolean {
  return activeHolds > 0;
}

export function onLayoutResizing(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Begins a layout resize hold and returns an idempotent release handle. */
export function beginLayoutResize(): () => void {
  let released = false;
  const was = activeHolds > 0;
  activeHolds += 1;
  if (!was) {
    globalThis.document?.documentElement.setAttribute(HELD, "");
    for (const listener of [...listeners]) listener();
  }
  return () => {
    if (released) return;
    released = true;
    activeHolds = Math.max(0, activeHolds - 1);
    if (activeHolds === 0) {
      globalThis.document?.documentElement.removeAttribute(HELD);
      for (const listener of [...listeners]) listener();
    }
  };
}
