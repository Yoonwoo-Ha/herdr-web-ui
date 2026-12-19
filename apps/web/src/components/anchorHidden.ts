import { useLayoutEffect } from "react";

type Clip = { readonly parent: HTMLElement; readonly x: boolean; readonly y: boolean };

function isAnchorHidden(anchor: HTMLElement, clips: readonly Clip[]): boolean {
  if (!anchor.isConnected) return true;
  const rect = anchor.getBoundingClientRect();
  let left = Math.max(0, rect.left), right = Math.min(window.innerWidth, rect.right);
  let top = Math.max(0, rect.top), bottom = Math.min(window.innerHeight, rect.bottom);
  for (const { parent, x, y } of clips) {
    const bounds = parent.getBoundingClientRect();
    if (x) {
      const edge = bounds.left + parent.clientLeft;
      left = Math.max(left, edge);
      right = Math.min(right, edge + parent.clientWidth);
    }
    if (y) {
      const edge = bounds.top + parent.clientTop;
      top = Math.max(top, edge);
      bottom = Math.min(bottom, edge + parent.clientHeight);
    }
  }
  return left >= right || top >= bottom;
}

/**
 * Closes a desktop popover when its anchor detaches or scrolls outside a clipping ancestor (RowMenu, the composer's
 * model menu). Off while `watching` is false: a phone's bottom sheet hangs from no anchor.
 */
export function useCloseWhenAnchorHidden(anchor: HTMLElement, onClose: () => void, watching: boolean): void {
  useLayoutEffect(() => {
    if (!watching) return;
    if (!anchor.isConnected) { onClose(); return; }
    const origin = anchor.getBoundingClientRect();
    const hasGeometry = origin.width > 0 || origin.height > 0 || origin.left !== 0 || origin.top !== 0;
    const clips: Clip[] = [];
    for (let parent = anchor.parentElement; parent && parent !== document.documentElement; parent = parent.parentElement) {
      const { overflowX, overflowY } = getComputedStyle(parent);
      const x = overflowX !== "visible";
      const y = overflowY !== "visible";
      if (x || y) clips.push({ parent, x, y });
    }
    let frame = 0;
    const watch = (): void => {
      if (!anchor.isConnected || (hasGeometry && isAnchorHidden(anchor, clips))) { onClose(); return; }
      frame = window.requestAnimationFrame(watch);
    };
    frame = window.requestAnimationFrame(watch);
    return () => window.cancelAnimationFrame(frame);
  }, [anchor, onClose, watching]);
}
