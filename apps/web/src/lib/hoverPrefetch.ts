import { loadChatTimeline } from "../components/chatTimelineLoader.ts";
import { loadChatView } from "../components/chatViewLoader.ts";

export const HOVER_PREFETCH_MS = 80;

let pendingKey: string | null = null;
let pendingTimer: ReturnType<typeof setTimeout> | null = null;

/** Preloads lazy chat bundles + triggers pane conversation prefetch when switching to an agent pane. */
export function warmPaneSwitch(
  pressPane: ((machineId: string, paneId: string) => void) | null | undefined,
  machineId: string,
  paneId: string,
): void {
  loadChatView();
  void loadChatTimeline().catch(() => undefined);
  pressPane?.(machineId, paneId);
}

/** Cancels any pending debounced hover prefetch (optionally only if it matches `key`). */
export function cancelHoverPrefetch(key?: string): void {
  if (key !== undefined && pendingKey !== key) return;
  if (pendingTimer !== null) {
    clearTimeout(pendingTimer);
    pendingTimer = null;
  }
  pendingKey = null;
}

/**
 * Schedules a debounced (~80ms) prefetch on pointer enter / focus so swiftly sweeping across
 * many sidebar rows or tabs does not burst network requests, while pausing over a target warms
 * its chat bundle and conversation before the click lands.
 */
export function scheduleHoverPrefetch(
  key: string,
  run: () => void,
  delayMs = HOVER_PREFETCH_MS,
): void {
  if (pendingKey === key && pendingTimer !== null) return;
  cancelHoverPrefetch();
  pendingKey = key;
  pendingTimer = setTimeout(() => {
    pendingTimer = null;
    pendingKey = null;
    run();
  }, delayMs);
}

/** Immediate prefetch on pointerdown (cancels any pending hover timer for the same or other target). */
export function immediatePanePrefetch(
  pressPane: ((machineId: string, paneId: string) => void) | null | undefined,
  machineId: string,
  paneId: string,
): void {
  cancelHoverPrefetch();
  warmPaneSwitch(pressPane, machineId, paneId);
}
