/** As the worker names it in its cache (sw.js). */
const TAPPED = "/~tapped";
/** A phone starts an app within this time of the tap. Whoever opens it later by its icon wants what they had. */
const STARTS_MS = 30_000;

/** Where the alert leads that was tapped just now, once: an iPhone starts an app that was ended at its first page, and tells it nothing of that. */
export async function tapped(): Promise<string | undefined> {
  try {
    const all = await caches.open("ovis-next"), said = await all.match(TAPPED);
    // of two windows that start at once only the one that takes it goes there
    if (!said || !await all.delete(TAPPED)) return undefined;
    const { open, at } = await said.json() as { open: string; at: number };
    return Math.abs(Date.now() - at) < STARTS_MS ? open : undefined;
  } catch { return undefined; }
}
