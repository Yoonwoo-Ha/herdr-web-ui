interface ShownEntry {
  frame: number;
  readonly run: FrameRequestCallback;
  readonly changed: () => void;
}

/**
 * Share a single document `visibilitychange` listener across all pending `requestShownFrame` callers
 * so 50 streaming panes do not add/remove 50 listeners on `document` every animation frame.
 * Tracks `listenerDoc` so unit tests that replace `globalThis.document` stay isolated.
 */
const pending = new Set<ShownEntry>();
let listenerDoc: Document | null = null;

function onVisibilityChange(): void {
  for (const entry of [...pending]) entry.changed();
}

function attachListener(): void {
  if (typeof document === "undefined" || typeof document.addEventListener !== "function") return;
  if (listenerDoc === document) return;
  listenerDoc?.removeEventListener("visibilitychange", onVisibilityChange);
  listenerDoc = document;
  listenerDoc.addEventListener("visibilitychange", onVisibilityChange);
}

function detachIfEmpty(): void {
  if (pending.size > 0 || listenerDoc === null) return;
  listenerDoc.removeEventListener("visibilitychange", onVisibilityChange);
  listenerDoc = null;
}

export function requestShownFrame(callback: FrameRequestCallback): () => void {
  const entry: ShownEntry = {
    frame: 0,
    run(at) {
      entry.frame = 0;
      if (document.hidden) return;
      pending.delete(entry);
      detachIfEmpty();
      callback(at);
    },
    changed() {
      if (document.hidden) {
        if (entry.frame !== 0) cancelAnimationFrame(entry.frame);
        entry.frame = 0;
      } else if (entry.frame === 0) {
        entry.frame = requestAnimationFrame(entry.run);
      }
    },
  };
  pending.add(entry);
  attachListener();
  entry.changed();
  return () => {
    pending.delete(entry);
    if (entry.frame !== 0) cancelAnimationFrame(entry.frame);
    entry.frame = 0;
    detachIfEmpty();
  };
}
