import type { Way } from "../client/way.ts";
import { APP_BACK_EVENT, chooseAnotherPc, inNativeApp } from "./lib/nativeApp.ts";
import { leaveBlocked, nextHome, nextPane, nextPc, setReady, stillReady } from "./lib/nextShell.ts";
import { notificationTargets } from "./lib/notificationTarget.ts";
import { nobodyChanged } from "./lib/otherClient.ts";
import { serverIdOfPath } from "./lib/shellMode.ts";
import { Shown } from "./shown.ts";
import { appAlerts, desktopApp } from "./desktop.ts";
import { alertSwitch } from "./switch.ts";
import { beforeAt, nextWay, todays } from "./way.ts";
import { accountHere } from "./reaches.ts";

/** Before the new client starts: the page at `/s/<server_id>/next/` hands it the way to the PCs of this device. */
const page = serverIdOfPath(location.pathname)!;

nobodyChanged();
const shown = new Shown(page), desktop = desktopApp();
// asked before the part is brought, which nobody else needs
if ((navigator as { standalone?: boolean }).standalone === true) import("./safari.ts").then(({ linksToSafari }) => { linksToSafari(); }).catch((error: unknown) => { console.warn("Ovis: links open in the app's own view", error); });
// WebKit shows a page that somebody comes back to as it was left: another may be signed in by now, and in the app nothing that it waits for comes any more
window.addEventListener("pageshow", ({ persisted }) => { if (persisted) location.reload(); });

let leaving = false;
/** Today's page updates that PC, pairs with it anew or says what is wrong, and leads here again once it can: to the pane that is open now. */
const opensToday = (serverId: string, blocked?: "relay" | "network"): void => {
  setReady(serverId);
  if (serverId !== page || leaving) return;
  if (blocked) leaveBlocked(page, blocked);
  leaving = true;
  nobodyChanged();
  const [, pc, pane, view] = /^#((?:\/pc\/[^/]+)+)\/pane\/([^/]+)(?:\/(terminal))?/.exec(location.hash) ?? [];
  const there = pc?.startsWith(`/pc/${page}`) ? todays(page, pc, decodeURIComponent(pane!), view) : todays(page);
  // the first page of that PC says what is wrong, and leads on to the earlier client where the PC is as old as that
  location.replace(there.replace(beforeAt(page), `/s/${page}/`));
};
// a PC newer than this page brings the page of now, once in a tab, but not where somebody has typed into this one: that may be kept nowhere, and the next start brings it
let typed = false;
window.addEventListener("input", () => { typed = true; }, { capture: true, once: true });
const pcs = import("./pcs.ts").then(({ PhonePcs, loadedAnew }) => new PhonePcs(shown, opensToday, undefined, undefined, (serverId, version) => serverId === page && !leaving && !typed && loadedAnew(serverId, version, () => typed)));
void import("./lib/account/leftovers.ts").then(({ tidyUp }) => tidyUp()).catch((error: unknown) => { console.warn("Ovis: what is left of a deleted account was not taken away", error instanceof Error ? error.name : ""); });
void import("./lasting.ts").then(({ lasts }) => lasts()).catch((error: unknown) => { console.warn("Ovis: the browser was not asked to keep what this device saved", error); });
// this device may have been told to forget the PC since
void pcs.then((all) => all.find(page)).then((pc) => { if (!pc) opensToday(page); }, () => { opensToday(page); });
/** Whether another PC is connected on the first page of these screens. */
const door = document.querySelector('meta[name="ovis-door"]') !== null;
let latest: Parameters<NonNullable<Way["shows"]>>[0] = [], settled = false;
const tidy = async (): Promise<void> => { if (settled) await (await import("./alerts.ts")).tidyAlerts((machine) => nextPc(page, machine), () => latest); };
/** Today's page has settings only of a PC that is on. */
const isOn = (id: string): boolean => latest.some(({ address, connection }) => address === `/pc/${id}` && connection === "live");
const settings: NonNullable<Way["settings"]> = (back, at, section) => {
  // with a first page of its own there are no earlier settings: these screens have them, and that page all that a PC needs that is not reached
  if (door) return at ? `${nextHome(page)}/settings${at === "environments" ? section === "account" ? "/account" : "/devices" : ""}` : `/s/${page}/`;
  const on = isOn(page) ? page : shown.list().map(({ address }) => address.slice("/pc/".length)).find(isOn) ?? page;
  return `/s/${on}/#${new URLSearchParams({ ...at && { settings: at }, ...section && { section }, today: nextHome(page) + back }).toString()}`;
};
// before they were looked after at this start, the PC may not know this device yet
const troubled = async () => { const pc = tried ? await (await (await pcs).find(page))?.connected() : undefined; return pc && (await import("./alerts.ts")).troubled(pc); };
const pcHere = async () => { const pc = await (await (await pcs).find(page))?.connected(); if (!pc) throw new Error("This PC is not reached"); return pc; };
Object.assign(globalThis, { ovisWay: { ...nextWay(shown, pcs), settings, troubled, ...door && { door: "/#pcs" }, alerts: alertSwitch(inNativeApp(), pcHere, () => stay()), ...desktop && appAlerts(desktop), account: accountHere(), elsewhere: async () => { const { savedHere, savedInApp } = await import("./elsewhere.ts"); return inNativeApp() ? savedInApp(false) : savedHere(); }, ...inNativeApp() ? { choosePc: () => { chooseAnotherPc().catch(warn); } } : door && { allPcs: async () => "/#pcs" }, joins: async () => (await import("./joins.ts")).joins(), signedInAs: async () => (await import("./joins.ts")).signedInAs(), ended: async () => (await import("./reaches.ts")).ended(), accountPage: async () => (await import("./account.ts")).account(async (act) => (await pcs).each(act)), shows: (now) => { latest = now; tidy().catch(warn); } } } satisfies { ovisWay: Way });
stillReady(page);

// an alert was tapped: the worker, and in the Android app the app itself, tells the page that is open
notificationTargets(navigator.serviceWorker, window)(({ machine_id, pane_id, view }) => { show(nextPane(page, machine_id, pane_id, view)); });
desktop?.onOpen((open) => { show(open); });
// and Back in the Android app: a screen that nothing here led to, as after a start from an alert, leads to the list and not out.
// Beside the list of a wide window it leads out.
// What lies over it has a step of its own in the history, which Back takes (apps/web/client/terminal/back.ts, chat/picture.tsx)
window.addEventListener(APP_BACK_EVENT, (event) => {
  const { from, over, picture } = history.state as { from?: string; over?: number; picture?: number } | null ?? {};
  if (location.hash.length <= "#/".length || !matchMedia("(max-width: 768px)").matches || from !== undefined || over || picture !== undefined) return;
  event.preventDefault();
  show("/", true);
});

/** As the client goes to a screen itself (apps/web/client/go.ts), which is told as if the browser had. */
function show(place: string, replace = false): void {
  const here = location.pathname + (location.hash || "#/"), there = nextHome(page) + place;
  if (there === here) return;
  if (replace) history.replaceState(null, "", there); else history.pushState({ from: here }, "", there);
  window.dispatchEvent(new PopStateEvent("popstate"));
}

/** What today's page does for the alerts at each of its starts, and a phone that opens here would never do again: once the PC is there, and whenever somebody comes back and finds them otherwise. */
let stayed = false, tried = false;
const stay = async (): Promise<void> => {
  // there may be an address that the PC does not know yet, also where it cannot be told now
  stayed = false;
  const transport = await (await (await pcs).find(page))?.connected();
  if (!transport) return;
  // where that fails, the line that says so has to look
  await (await import("./alerts.ts")).stayRegistered(page, transport).finally(() => { tried = true; });
  stayed = true;
};
const lookAfter = async (): Promise<void> => { if (!desktop && settled && !document.hidden && (!stayed || await (await import("./alerts.ts")).isAmiss())) await stay(); };
const warn = (error: unknown): void => { console.warn("Ovis: this device's alerts were not looked after", error); };
void pcs.then(async () => { (await import("./alerts.ts")).answerRings((serverId) => { location.assign(`${nextHome(serverId)}/`); }); }).catch(warn);
// after what somebody came to see
setTimeout(() => { settled = true; tidy().catch(warn); lookAfter().catch(warn); }, 5_000);
setInterval(() => { if (!stayed) lookAfter().catch(warn); }, 30_000);
document.addEventListener("visibilitychange", () => { lookAfter().catch(warn); });
navigator.serviceWorker?.addEventListener("message", ({ data }: MessageEvent<{ type?: unknown } | null>) => { if (data?.type === "push-subscription-change") stay().catch(warn); });
