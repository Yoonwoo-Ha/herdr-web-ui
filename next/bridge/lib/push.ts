import type { AlertPrefs } from "../../../packages/protocol/notify-policy.ts";
import { ApiError } from "@ovis/sdk/host";
import { host } from "./host.ts";
import { callNative, hasNativePlugin, PUSH_PLUGIN } from "./nativeApp.ts";
import { notificationState } from "./notifications.ts";
import { recordConfirmation, recordTestFailure } from "./pushConfirm.ts";
import { endOtherSubscriptions } from "./pushElsewhere.ts";
import { browserStorage } from "./firstHints.ts";
import type { PendingPushStore } from "./relay/device.ts";
import { serverIdOfPath } from "./shellMode.ts";

const { fetchPushKey, registerPushSubscription, sendTestPush, unregisterPushSubscription } = host.access;

/**
 * A browser needs a service worker and PushManager, which exist only in secure contexts (https or
 * localhost) - and on iPhone only in the app added to the home screen. The phone app's web view
 * has neither: there the app's push plugin (next/bridge/lib/nativeApp.ts) makes the subscription. Its endpoint
 * is on the push relay (apps/push-relay/) and only the app holds its keys; it has the shape a browser
 * hands over, so the server takes it as one more browser's.
 */

const WORKER_READY_TIMEOUT_MS = 10_000;
/** So long the PC may take to hear that this device's address is given up. */
const PC_ANSWERS_MS = 10_000;

interface AppSubscription {
  endpoint: string;
  expirationTime: null;
  keys: { p256dh: string; auth: string };
}

const appPush = (): boolean => hasNativePlugin(PUSH_PLUGIN);

async function appSubscription(): Promise<AppSubscription | null> {
  return (await callNative<{ subscription: AppSubscription | null }>(PUSH_PLUGIN, "getSubscription")).subscription;
}

export function pushSupported(): boolean {
  return appPush() || (typeof navigator !== "undefined" && "serviceWorker" in navigator && typeof globalThis.PushManager !== "undefined");
}

export async function testDevicePush(tested?: (endpoint: string) => void): Promise<"sent" | "unsupported" | "permission" | "missing"> {
  if (!pushSupported()) return "unsupported";
  if (notificationState() !== "granted") return "permission";
  const subscription = appPush() ? await appSubscription() : await (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription();
  if (!subscription) return "missing";
  tested?.(subscription.endpoint);
  try {
    await sendTestPush(subscription.endpoint);
  } catch (error) {
    recordTestFailure(subscription.endpoint, error);
    throw error;
  }
  recordConfirmation(subscription.endpoint, true);
  return "sent";
}

function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const base64 = base64url.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(base64url.length / 4) * 4, "=");
  const binary = atob(base64);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function sameKey(current: ArrayBuffer | null, expected: Uint8Array): boolean {
  if (!current || current.byteLength !== expected.length) return false;
  const bytes = new Uint8Array(current);
  return bytes.every((byte, index) => byte === expected[index]);
}

export function sameServerKey(key: ArrayBuffer | null, serverKey: string): boolean | null {
  return key ? sameKey(key, keyBytes(serverKey)) : null;
}

export async function heldPushSubscription(): Promise<{ json: PushSubscriptionJSON; key: ArrayBuffer | null } | null | undefined> {
  if (appPush()) {
    const subscription = await appSubscription();
    return subscription && { json: subscription, key: null };
  }
  const registration = await navigator.serviceWorker.getRegistration();
  if (!registration) return undefined;
  const subscription = await registration.pushManager.getSubscription();
  return subscription && { json: subscription.toJSON(), key: subscription.options.applicationServerKey };
}

/** navigator.serviceWorker.ready never settles when registration failed; bound it. */
async function workerRegistration(): Promise<ServiceWorkerRegistration | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), WORKER_READY_TIMEOUT_MS);
  });
  try {
    return await Promise.race([navigator.serviceWorker.ready, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

let pending: Promise<string | null> | null = null;
let operations: Promise<unknown> = Promise.resolve();

let epoch = 0;

export function pushSubscriptionEpoch(): number {
  return epoch;
}

let registered: string | null = null;

export function registeredPushEndpoint(): string | null {
  return registered;
}

/**
 * The endpoint this page's PC took last, null once it holds none of this device. Kept across loads: a subscription the
 * browser or the phone app holds may be one the PC never heard of.
 */
const takenKey = (): string => `ovis:push-taken:${serverIdOfPath(window.location.pathname) ?? ""}`;

function pcTook(endpoint: string | null): void {
  try {
    if (endpoint === null) browserStorage()?.removeItem(takenKey());
    else browserStorage()?.setItem(takenKey(), endpoint);
  } catch {}
}

function pcTaken(): string | null {
  try { return browserStorage()?.getItem(takenKey()) ?? null; } catch { return null; }
}

/** Whether this PC goes on pushing to this device after a registration that failed: it took the subscription held here. */
export async function pushStillStands(): Promise<boolean> {
  const endpoint = (await heldPushSubscription().catch(() => null))?.json.endpoint;
  return endpoint !== undefined && endpoint === pcTaken();
}

export function currentPushOperation(): Promise<void> {
  return operations.then(() => undefined, () => undefined);
}

/**
 * Two overlapping `subscribe()` calls make Chrome issue TWO subscriptions and keep only the later one, so the
 * confirmation push could go to a dead endpoint. `visiting`: today's page was opened from the new screens for something.
 */
export function ensurePushSubscription(alerts?: AlertPrefs, visiting = (): boolean => false): Promise<string | null> {
  if (pending) return pending;
  epoch += 1;
  const request = operations.catch(() => undefined).then(() => {
    const handedOver = recovered;
    recovered = null;
    return subscribeDevice(alerts, visiting, handedOver);
  }).then((endpoint) => {
    registered = endpoint;
    if (endpoint !== null) pcTook(endpoint);
    return endpoint;
  }, (error: unknown) => {
    registered = null;
    throw error;
  }).finally(() => {
    if (pending === request) pending = null;
  });
  pending = request;
  operations = request;
  return request;
}

/**
 * The new screens (next/client/alerts.ts) subscribe with the same worker, so a device has one endpoint, and the PC alerts it
 * for those that did so last. That is this app now, unless it was opened from them for something: the worker's own part for
 * them tells the PC no new endpoint any more.
 */
async function fromNewScreens(): Promise<void> {
  try { if (await caches.has("ovis-next")) await (await caches.open("ovis-next")).delete("/v1/alerts"); } catch {}
}

async function subscribeDevice(alerts: AlertPrefs | undefined, visiting: () => boolean, handedOver: Recovered | null): Promise<string | null> {
  if (!pushSupported() || notificationState() !== "granted") return null;
  if (appPush()) return subscribeApp(alerts);
  const registration = await workerRegistration();
  if (!registration) return null;
  const key = keyBytes(await fetchPushKey());
  let subscription = await registration.pushManager.getSubscription();
  // made for another server key (the server's state dir was reset): it can never receive our pushes
  if (subscription && !sameKey(subscription.options.applicationServerKey, key)) {
    pcTook(null);
    await subscription.unsubscribe();
    subscription = null;
  }
  subscription ??= await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  if (handedOver !== null && handedOver.endpoint === subscription.endpoint && handedOver.alerts === alertsKey(alerts)) return subscription.endpoint;
  const stays = visiting();
  if (!stays) await fromNewScreens();
  try {
    await registerPushSubscription(subscription.toJSON(), alerts, stays);
  } catch (error) {
    if (!(error instanceof ApiError && error.code === "subscription_gone")) throw error;
    const retired = subscription.endpoint;
    pcTook(null);
    await subscription.unsubscribe();
    // a browser still handing over the retired endpoint cannot be repaired from here
    if ((await registration.pushManager.getSubscription())?.endpoint === retired) throw error;
    subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    await registerPushSubscription(subscription.toJSON(), alerts);
  }
  return subscription.endpoint;
}

/**
 * `renew`: the app may give another endpoint than before, as the push relay drops one after 60 quiet days and the app
 * replaces it in time. The PC would go on pushing to those before, so it drops them first: the one it took from this page
 * (`pcTook`), and `earlier`, what the app knows it had, also by another address of the PC. An older PC rings a phone once
 * for each endpoint it holds, and a newer one ends all the phone's when one is dropped.
 */
async function subscribeApp(alerts?: AlertPrefs): Promise<string> {
  const applicationServerKey = await fetchPushKey();
  const subscribe = () => callNative<{ subscription: AppSubscription; earlier?: string[] }>(PUSH_PLUGIN, "subscribe", { applicationServerKey, renew: true });
  let { subscription, earlier = [] } = await subscribe();
  const before = pcTaken();
  if (before !== subscription.endpoint) {
    for (const endpoint of new Set([...(before === null ? [] : [before]), ...earlier])) await unregisterPushSubscription(endpoint);
    pcTook(null);
  }
  try {
    await registerPushSubscription(subscription, alerts);
  } catch (error) {
    // the relay dropped the endpoint the app kept (unused for 60 days, or the phone's token is
    // gone) and the PC remembers it as retired: the app forgets it and registers a new one
    if (!(error instanceof ApiError && error.code === "subscription_gone")) throw error;
    pcTook(null);
    await callNative(PUSH_PLUGIN, "unsubscribe");
    ({ subscription } = await subscribe());
    await registerPushSubscription(subscription, alerts);
  }
  return subscription.endpoint;
}

interface Recovered {
  endpoint: string;
  alerts: string;
}

let recovered: Recovered | null = null;

const alertsKey = (alerts: AlertPrefs | undefined): string => JSON.stringify(alerts ?? null);

/** `wanted` false: alerts are off on this device, so the PC is told to drop both, and the page ends the new one (apps/web/src/lib/useNotifications.ts). */
export function registerPendingPush(serverId: string, store: PendingPushStore, alerts?: AlertPrefs, wanted = true): Promise<boolean> {
  epoch += 1;
  const request = operations.catch(() => undefined).then(async () => {
    const held = await store.get(serverId);
    const endpoint = held?.subscription.endpoint;
    if (held === undefined || endpoint === undefined) return false;
    try {
      if (wanted) { await registerPushSubscription(held.subscription, alerts); pcTook(endpoint); }
      else await unregisterPushSubscription(endpoint);
      if (held.old_endpoint !== null && held.old_endpoint !== endpoint) await unregisterPushSubscription(held.old_endpoint);
    } catch (error) {
      if (error instanceof ApiError && error.status < 500) await store.clear(serverId, endpoint);
      throw error;
    }
    await store.clear(serverId, endpoint);
    if (wanted) recovered = { endpoint, alerts: alertsKey(alerts) };
    return wanted;
  });
  operations = request;
  return request;
}

export function removePushSubscription(): Promise<void> {
  pending = null;
  epoch += 1;
  registered = null;
  recovered = null;
  const request = operations.catch(() => undefined).then(unsubscribeDevice);
  operations = request;
  return request;
}

/** Alerts turned off for the site: the subscriptions this browser holds for the other PCs of the hosted app end too. The phone app's page is given its own PC's alone. */
export async function removeOtherPushSubscriptions(off: () => boolean): Promise<void> {
  if (appPush() || !pushSupported() || typeof navigator.serviceWorker.getRegistrations !== "function") return;
  const [own, holders] = await Promise.all([navigator.serviceWorker.getRegistration(), navigator.serviceWorker.getRegistrations()]);
  await endOtherSubscriptions(holders.filter(({ scope }) => serverIdOfPath(new URL(scope).pathname) !== null), own?.scope, off);
}

async function unsubscribeDevice(): Promise<void> {
  if (appPush()) {
    // Removal needs the kept endpoint even when the phone's decryption keys are damaged.
    const { subscription, earlier = [] } = await callNative<{ readonly subscription: Pick<AppSubscription, "endpoint"> | null; readonly earlier?: string[] }>(
      PUSH_PLUGIN, "getSubscription", { endpointOnly: true },
    );
    // what this PC took last goes too where the app gives another or none: a renewal the PC was never told of
    const held = new Set([pcTaken(), subscription?.endpoint ?? null, ...earlier].filter((endpoint) => endpoint !== null));
    // the app forgets its endpoint only once the PC has: unlike a browser's, an endpoint the app
    // drops stays live at the relay, so the phone would go on getting this PC's alerts with nothing
    // left here to remove them by. A removal the PC did not take is tried again (apps/web/src/lib/useNotifications.ts).
    for (const endpoint of held) await unregisterPushSubscription(endpoint);
    pcTook(null);
    if (subscription) await callNative(PUSH_PLUGIN, "unsubscribe");
    return;
  }
  if (!pushSupported()) return;
  await fromNewScreens();
  const registration = await navigator.serviceWorker.getRegistration();
  const subscription = await registration?.pushManager.getSubscription();
  if (!subscription) return;
  // the browser gives it up at once, and what comes next does not wait for a PC that does not answer
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("The PC did not answer")), PC_ANSWERS_MS); });
  try {
    // an answer that comes late may find that the PC has another one by now
    const gone = unregisterPushSubscription(subscription.endpoint).then(() => { if (pcTaken() === subscription.endpoint) pcTook(null); });
    await Promise.all([Promise.race([gone, late]), subscription.unsubscribe()]);
  } finally { clearTimeout(timer); }
}
