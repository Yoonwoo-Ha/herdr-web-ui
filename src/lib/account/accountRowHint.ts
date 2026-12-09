/**
 * The provider Settings → PCs & devices last showed in its account row on this origin, kept on this device so the page
 * holds that row's place while the stored sign-in is read again (DESIGN.md: a block above a list that waits on a read
 * takes its place before the read). Only a place: nothing is signed in, shown as signed in or opened from it.
 */
import { useSyncExternalStore } from "react";

import { ACCOUNT_PROVIDERS, type AccountProvider } from "./store.ts";

const KEY = "ovis:account-row";
const CHANGED = "ovis:account-row";

const storage = (): Storage | null => {
  try { return globalThis.window?.localStorage ?? globalThis.localStorage ?? null; } catch { return null; }
};

function kept(): AccountProvider | null {
  try {
    const provider = storage()?.getItem(KEY) ?? null;
    return ACCOUNT_PROVIDERS.find((known) => known === provider) ?? null;
  } catch { return null; }
}

export function noteAccountRow(provider: AccountProvider | null): void {
  if (kept() === provider) return;
  try {
    if (provider === null) storage()?.removeItem(KEY);
    else storage()?.setItem(KEY, provider);
  } catch { return; }
  const page = globalThis.window;
  page?.dispatchEvent(new page.Event(CHANGED));
}

function subscribe(changed: () => void): () => void {
  window.addEventListener(CHANGED, changed);
  window.addEventListener("storage", changed);
  return () => {
    window.removeEventListener(CHANGED, changed);
    window.removeEventListener("storage", changed);
  };
}

export function useAccountRowHint(): AccountProvider | null {
  return useSyncExternalStore(subscribe, kept, () => null);
}
