/**
 * Ref-counted hold while a layout splitter (pane divider, sidebar edge, docked file panel edge)
 * is being dragged. Terminals skip intermediate `fit()` and PTY `SIGWINCH` reflows while active
 * and refit once at the final box when the drag finishes or cancels.
 */
let activeDrags = 0;
const listeners = new Set<() => void>();

export function isLayoutResizing(): boolean {
  return activeDrags > 0;
}

export function onLayoutResizing(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Begins a layout resize hold and returns an idempotent release handle. */
export function beginLayoutResize(): () => void {
  let released = false;
  const was = activeDrags > 0;
  activeDrags += 1;
  if (!was) {
    for (const listener of [...listeners]) listener();
  }
  return () => {
    if (released) return;
    released = true;
    activeDrags = Math.max(0, activeDrags - 1);
    if (activeDrags === 0) {
      for (const listener of [...listeners]) listener();
    }
  };
}
