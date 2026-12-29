/** The browser's own offer to install Ovis, which it makes once, early: kept for what comes after the first picture (install-app.ts). */
export type Offer = Event & { prompt: () => Promise<unknown>; userChoice: Promise<unknown> };
export const kept: { offer: Offer | null; installed: boolean } = { offer: null, installed: false };
// it is not to come by itself, in a bar over the page
addEventListener("beforeinstallprompt", (event) => { event.preventDefault(); kept.offer = event as Offer; });
addEventListener("appinstalled", () => { kept.offer = null; kept.installed = true; });
