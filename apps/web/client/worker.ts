import { FORMER } from "./way.ts";

/**
 * The one service worker, once it is the newest: the one that is there may be of an Ovis from before these screens. A PC
 * serves the earlier screens' with these screens' part in it (apps/web/client/sw.js).
 */
export async function worker(): Promise<ServiceWorkerRegistration> {
  // builds before 0.6 had one here for these screens alone, whose alerts would come beside those of this one
  const own = await navigator.serviceWorker.getRegistration(`${FORMER}/`);
  if (own?.scope.endsWith(`${FORMER}/`)) await own.unregister();
  const one = await navigator.serviceWorker.register("/sw.js");
  if (one.active) await one.update();
  const next = one.installing ?? one.waiting;
  if (next) await new Promise<void>((resolve) => { next.addEventListener("statechange", () => { if (next.state === "activated" || next.state === "redundant") resolve(); }); });
  return one;
}
