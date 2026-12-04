/** the page loads again at most once in this long */
export const RELOAD_GAP_MS = 30_000;

/**
 * What the main window does when its page's renderer dies (out of memory, a crash, killed): Electron leaves the window
 * black until the app restarts, so the page loads again. At most once in RELOAD_GAP_MS: a page that dies again sooner
 * loads again once that time is up, so one that cannot run never loads in a tight loop, nor is ever left black; a page
 * that starts loading meanwhile (the person reloaded it) cancels that load, which would throw away what they did since. A
 * renderer ending cleanly (the window closing) is no death. `gone` answers how long until the page loads again; null
 * when a load is already waiting, or for a clean end.
 */
export function rendererGone(
  reload: () => void,
  now: () => number = () => performance.now(),
  later: (run: () => void, ms: number) => () => void = (run, ms) => { const timer = setTimeout(run, ms); return () => clearTimeout(timer); },
): { gone(details: { reason: string }): number | null; loading(): void } {
  let last = -Infinity;
  let waiting: (() => void) | null = null;
  const run = () => {
    waiting = null;
    last = now();
    reload();
  };
  return {
    gone({ reason }) {
      if (reason === "clean-exit" || waiting !== null) return null;
      const wait = Math.max(0, last + RELOAD_GAP_MS - now());
      if (wait === 0) run();
      else waiting = later(run, wait);
      return wait;
    },
    loading() {
      waiting?.();
      waiting = null;
    },
  };
}
