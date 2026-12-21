/**
 * Ref-counted hold during a layout drag or pane transition. Terminals skip intermediate
 * `fit()` and PTY `SIGWINCH` reflows and refit once at the final box.
 */
let activeHolds = 0;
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
    for (const listener of [...listeners]) listener();
  }
  return () => {
    if (released) return;
    released = true;
    activeHolds = Math.max(0, activeHolds - 1);
    if (activeHolds === 0) {
      for (const listener of [...listeners]) listener();
    }
  };
}
