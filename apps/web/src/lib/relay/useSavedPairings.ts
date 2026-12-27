import { useEffect, useState } from "react";

import { SAVED_PCS_CHANGED_EVENT, savedPairingChanged, watchSavedDeviceWrites, type RelayDevice } from "../../../../../next/bridge/lib/relay/device.ts";

const NONE: readonly RelayDevice[] = [];

function samePairings(a: readonly RelayDevice[], b: readonly RelayDevice[]): boolean {
  return a.length === b.length && a.every((row, index) => row.server_id === b[index]!.server_id && !savedPairingChanged(row, b[index]!));
}

/**
 * The PCs this browser is paired with, read again as any window saves or forgets one, on focus and as the page is seen
 * again. The list stays the same object until a pairing in it changed; a read that fails keeps it.
 */
export function useSavedPairings(enabled = true): readonly RelayDevice[] {
  const [pairings, setPairings] = useState(NONE);
  useEffect(() => enabled ? watchSavedDeviceWrites() : undefined, [enabled]);
  useEffect(() => {
    if (!enabled) return;
    let version = 0;
    const read = (): void => {
      const mine = ++version;
      void import("../../../../../next/bridge/lib/relay/device.ts")
        .then(({ indexedDeviceStore }) => indexedDeviceStore.list())
        .then((rows) => {
          if (mine !== version) return;
          const paired = rows.filter((row) => row.device_id !== null);
          setPairings((prev) => samePairings(prev, paired) ? prev : paired);
        })
        .catch(() => { /* IndexedDB unavailable */ });
    };
    const seen = (): void => { if (!document.hidden) read(); };
    read();
    window.addEventListener(SAVED_PCS_CHANGED_EVENT, read);
    window.addEventListener("focus", read);
    document.addEventListener("visibilitychange", seen);
    return () => {
      version++;
      window.removeEventListener(SAVED_PCS_CHANGED_EVENT, read);
      window.removeEventListener("focus", read);
      document.removeEventListener("visibilitychange", seen);
    };
  }, [enabled]);
  return pairings;
}
