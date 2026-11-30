import { useSyncExternalStore } from "react";

/** Whether this PC's agent catalog last said it runs Windows, where agents cannot call other agents yet (Settings → Agent calls). */
let windows = false;
const listeners = new Set<() => void>();

export function noteLocalCatalogPlatform(platform: string | null | undefined): void {
  const next = platform === "windows";
  if (next === windows) return;
  windows = next;
  for (const listener of listeners) listener();
}

export function useLocalPcOnWindows(): boolean {
  return useSyncExternalStore((listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => windows);
}
