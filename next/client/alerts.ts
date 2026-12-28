import type { AlertDevice, AlertKey } from "../protocol/v1.ts";
import { within } from "./outbox.ts";
import { recall, remember } from "./remember.ts";
import { alertsOf, alertsOff, refresh, setAlerts, settings, touch } from "./settings.ts";
import { alerts, fetch, PAGE, SERVED, type Tried, troubled } from "./way.ts";
import { language } from "./words.ts";
import { worker } from "./worker.ts";

/** They could not be turned on when somebody last wanted that: "failed", or "push" where the browser made no address for them. Of each PC by itself, where one address has the pages of several. */
const FAILED = `ovis:next-alerts${alerts && PAGE ? `:${PAGE}` : ""}`;
/** On is what this browser allows and nobody turned off, here or in the old client: the two have one switch and one address at the push service, and the PC alerts for the one that was opened last. */
const wanted = (): boolean => canAlert() && permission() === "granted" && !alertsOff();
/** `page`: no push can bring them, and only an open page shows them itself (alone.ts). */
export const alertsNow = (): "on" | "page" | "off" => { const failed = recall(FAILED); return asking !== undefined || running !== undefined || !wanted() || refused || failed === "failed" ? "off" : failed === "push" ? "page" : "on"; };
/** How often they were turned on by whoever handed out the page, and the one that is under way: what is found meanwhile is of before. */
let turns = 0, running: Promise<boolean> | undefined;
/** The last question whether this device may, while it stands open. One before it may never be answered. */
let asking: object | undefined;
/** The push service did not take the last one, as far as the PC was asked for that; or, where the PC did not hand out this page, this device has no address either. */
let refused = false;
// another window has got a new address, or tries to
window.addEventListener("storage", ({ key }) => { if (key === FAILED) refused = false; });
/** A PC's own page inside the phone app uses the app's plugin, even where a browser API is present. */
export const appAlerts = SERVED && (troubled !== undefined || "Capacitor" in window);
/** An iPhone can only as an app on the home screen, and a page without https nowhere. */
export const canAlert = (): boolean => alerts ? alerts.can : SERVED && !appAlerts && "Notification" in window && "PushManager" in window && "serviceWorker" in navigator && "locks" in navigator;

/** Whether they are turned on and off here, and not on another page. */
export const turnsHere = alerts !== undefined || (SERVED && !appAlerts);
export const permission = (): NotificationPermission => alerts?.phone ? alerts.phone.now() : Notification.permission;

/** Only Chrome and what is built from it, on Android and on a PC, may show less after a push than before. */
const TAKES_BACK = "userAgentData" in navigator;

const wishes = (): AlertDevice["wishes"] => { refresh(); return { off: settings.silentPcs, questions: alertsOf.question, permissions: alertsOf.permission, finished: alertsOf.done, failed: alertsOf.error, workers: alertsOf.workers }; };

/** What the PC was told, for the worker, in the cache it has: a browser may give the device a new address while no page is open. */
const kept = (): Promise<Cache> => caches.open("ovis-next");
const READY_MS = 10_000;

const where = (endpoint = ""): string => `/v1/alerts${endpoint && `?endpoint=${encodeURIComponent(endpoint)}`}`;

/** One after the other, over all windows and the worker: one that still subscribes would undo what another turned off. */
const inTurn = async <T>(turn: () => Promise<T>, signal?: AbortSignal) => { try { return await (!("locks" in navigator) ? turn() : signal ? navigator.locks.request("ovis-next-alerts", { signal }, turn) : navigator.locks.request("ovis-next-alerts", turn)); } finally { window.dispatchEvent(new Event(TURNED)); } };
/** Whether they are on may be otherwise now. */
export const TURNED = "ovis-alerts";

/** At each start, as the browser and the PC may both have forgotten this device. */
export const stayOn = async (): Promise<void> => { if (alerts) { if (wanted()) await alerts.stay(); return; } if (wanted()) { const ok = await inTurn(async () => !wanted() || subscribe()); if (ok === false) throw new Error("The PC did not take this device"); } };

/** Asks the browser and tells the PC; false where the person or the browser says no. */
export async function turnOn(): Promise<boolean> {
  if (!canAlert()) return false;
  const mine = asking = {};
  setAlerts(true);
  try {
    // before any wait: Safari and Firefox ask only on a press. Nobody may answer for long, and another press asks again
    if (await (alerts?.phone ? alerts.phone.ask() : Notification.requestPermission()) !== "granted") return false;
  } finally { if (asking === mine) asking = undefined; }
  // somebody turned them off meanwhile, perhaps in another window
  if (alertsOff()) return false;
  if (alerts) return byOther(refused ? alerts.anew : alerts.on);
  remember(FAILED, "failed");
  // the address that was refused would be refused again
  return refused ? turnOnAnew() : inTurn(subscribe);
}

/** They are not said to be on until it is done, nor where nothing came of it. Another press meanwhile waits for the same: a turn of its own would give up the address that this one makes. */
function byOther(turn: () => Promise<boolean>): Promise<boolean> {
  if (running) return running;
  let is = false;
  const ends = (): void => { refused = !is; remember(FAILED, is ? null : "failed"); };
  ends();
  turns += 1;
  running = inTurn(async () => { try { is = await turn(); return is; } finally { ends(); } }).finally(() => { running = undefined; window.dispatchEvent(new Event(TURNED)); });
  window.dispatchEvent(new Event(TURNED));
  return running;
}

async function subscribe(): Promise<boolean> {
  // one that is not allowed or never gets ready would leave the button without a word
  const late = new Promise<never>((_, reject) => { setTimeout(() => reject(new Error("The service worker is not ready")), READY_MS); });
  const [{ pushManager }, answer] = await Promise.all([Promise.race([worker(), late]), fetch(where(), { signal: within(READY_MS) })]);
  if (!answer.ok) throw new Error(`The PC has no alerts: ${answer.status}`);
  const { key } = await answer.json() as AlertKey;
  let subscription = await pushManager.getSubscription();
  for (let tries = 0; tries < 2; tries++) {
    // made for another PC's key, or for one this PC does not have any more
    if (subscription && text(subscription.options.applicationServerKey) !== key) { await subscription.unsubscribe(); subscription = null; }
    // what the browser or the PC refuses is known from now on, also where somebody turned them on long ago
    subscription ??= await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }).catch((error: unknown) => { remember(FAILED, "push"); throw error; });
    const { endpoint, keys } = subscription.toJSON();
    const device = { endpoint: endpoint!, keys: { p256dh: keys!["p256dh"]!, auth: keys!["auth"]! }, language, wishes: wishes(), ...TAKES_BACK ? { over: true } : {}, ...touch ? {} : { pages: true } } satisfies AlertDevice;
    const { ok, status } = await fetch(where(), { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(device), signal: within(READY_MS) });
    if (ok) {
      remember(FAILED, null);
      // without it only a new address waits for the next page
      await kept().then((all) => all.put(where(), new Response(JSON.stringify(device)))).catch((error: unknown) => { console.warn(error); });
      return true;
    }
    remember(FAILED, "failed");
    if (status !== 410) throw new Error(`The PC did not take this device: ${status}`);
    await subscription.unsubscribe();
    subscription = null;
  }
  return false;
}

/** Why the alerts somebody wants do not reach this device, as far as anybody knows: it has no address for them, or its push service did not take the last one. undefined: that is not known yet. */
export async function alertTrouble(): Promise<"unmade" | "refused" | null | undefined> {
  if (troubled) {
    const before = turns, is = await troubled();
    if (running || turns !== before) return is;
    // the PC and this device agree again, also after a start that knew only that it had failed
    if (alerts && is !== undefined && (is !== null) !== (refused || recall(FAILED) !== null)) { refused = is !== null; if (!refused) remember(FAILED, null); window.dispatchEvent(new Event(TURNED)); }
    return is;
  }
  if (!wanted()) return null;
  if (recall(FAILED) !== null) return "unmade";
  const subscription = await (await navigator.serviceWorker.getRegistration("/"))?.pushManager.getSubscription();
  if (!subscription) return null;
  const answer = await fetch(where(subscription.endpoint), { signal: within(READY_MS) });
  if (!answer.ok) return undefined;
  const is = (await answer.json() as AlertKey).refused === true;
  if (is !== refused) { refused = is; window.dispatchEvent(new Event(TURNED)); }
  return is ? "refused" : null;
}

export type { Tried } from "./way.ts";
/** Sends one to this device, now. */
export async function tryAlert(): Promise<Tried> {
  if (alerts) return alerts.test();
  const subscription = await (await navigator.serviceWorker.getRegistration("/"))?.pushManager.getSubscription();
  if (!subscription) return "missing";
  const answer = await fetch("/api/push/test", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ endpoint: subscription.endpoint }), signal: within(READY_MS) });
  // whatever stands before the PC may answer with a page of its own
  if (answer.status === 204) return "sent";
  const said = await answer.json().catch(() => null) as { error?: { code?: string } } | null;
  return ({ subscription_not_found: "missing", subscription_gone: "gone", read_only: "watch" } as const)[said?.error?.code ?? ""] ?? "failed";
}

/** Gives this device's address up, here and at the PC; `heard`: and is not done before that answers. */
async function leave(heard = false): Promise<void> {
  refused = false;
  const subscription = await (await navigator.serviceWorker.getRegistration("/"))?.pushManager.getSubscription();
  if (!subscription) return;
  // a PC that is off finds the address gone when it uses it next
  const told = fetch(where(subscription.endpoint), { method: "DELETE", keepalive: true }).catch(() => {});
  await subscription.unsubscribe();
  if (heard) await told;
}
const quiet = async (heard?: boolean): Promise<void> => {
  await kept().then((all) => all.delete(where())).catch((error: unknown) => { console.warn(error); });
  await leave(heard);
};
export const turnOff = (): Promise<void> => { if (alerts) setAlerts(false); return inTurn(async () => { setAlerts(false); refused = false; await (alerts ? alerts.off() : quiet()); }); };
/** Another window may hold the turn so long before this one goes on without it, and the PC may take so long to give the address back. */
const TURN_MS = 3_000;
/**
 * Has `out` sign this browser out, once its address is given up: what an alert tells of the panes comes here no more, and the
 * PC takes the address back only from one that is still let in. No other window gets a new one in between, as it is all one
 * turn. Whether they are wanted stays, so that they are on again once it is let in.
 */
export async function without<T>(out: () => Promise<T>): Promise<T> {
  if (alerts || !canAlert() || Notification.permission !== "granted") return out();
  const end = (): Promise<void> => Promise.race([quiet(true), new Promise<void>((over) => { setTimeout(over, TURN_MS); })]).catch((error: unknown) => { console.warn(error); });
  const over = new AbortController(), late = setTimeout(() => { over.abort(); }, TURN_MS);
  let begun = false;
  try { return await inTurn(async () => { begun = true; clearTimeout(late); await end(); return out(); }, over.signal); } catch (error) { if (begun) throw error; }
  await end();
  const done = await out();
  // the window that had the turn may have got a new one meanwhile. From here on the PC takes none
  await end();
  return done;
}
/** For another address, where the push service does not take the one there was. They stay on: with the page closed before it is done, the next start goes on with it. */
export const turnOnAnew = (): Promise<boolean> => { if (alerts) { /* the button may stand there from before another window turned them off */ setAlerts(true); return byOther(alerts.anew); } remember(FAILED, "failed"); return inTurn(async () => { await leave(); return subscribe(); }); };

const text = (key: ArrayBuffer | null): string => btoa(String.fromCharCode(...new Uint8Array(key ?? new ArrayBuffer(0)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
