import { kept, type Offer } from "./app-offer.ts";

const seen = new Set<() => void>(), tell = (): void => { for (const one of seen) one(); };
// app-offer.ts heard of it before
for (const kind of ["beforeinstallprompt", "appinstalled"]) addEventListener(kind, tell);

export const onOffer = (changed: () => void): (() => void) => { seen.add(changed); return () => { seen.delete(changed); }; };
export const offerNow = (): Offer | null => kept.offer;
/** It was installed from this page, or beside it. */
export const installedNow = (): boolean => kept.installed;
/** Each offer can be taken once: where somebody says no the browser may make another. */
export async function install(): Promise<void> {
  const taken = kept.offer;
  if (!taken) return;
  await taken.prompt();
  await taken.userChoice;
  if (kept.offer === taken) { kept.offer = null; tell(); }
}
