import { callNative, hasNativeMethod, PUSH_PLUGIN } from "../../../../../next/bridge/lib/nativeApp.ts";
import { onNotificationsGranted, refreshNotificationState } from "../notifications.ts";
import type { AccountService } from "../../../../../packages/account/service.ts";
import { ACCOUNT_SESSION_EVENT } from "../../../../../packages/account/store.ts";

/** How long a doorbell ring's join admission is considered live after its timestamp. */
const PAIR_APPROVAL_MS = 90_000;

/**
 * The account's doorbell on a phone (docs/account.md, "Push (the doorbell)"): the account service rings every other
 * signed-in device of the account that put a subscription, with one generic line, when a device asks to join (an
 * ordinary admission) or a PC joins its directory. Only the phone apps can take a ring: the service accepts endpoints
 * of the Ovis push relay alone. So the app, signed in and with notifications already allowed (never asked for here),
 * subscribes at the relay for the service's own key, in a slot of its own apart from every PC's, and puts it with the
 * sign-in; every end of that sign-in removes it (service.ts holdsDoorbell). A tapped ring (OvisPush `takeRing`, or this
 * event while a page of the shell is up) opens the PC this device can open where a join waits, whose page shows its
 * approval card.
 */
export const ACCOUNT_RING_EVENT = "ovis-account-ring";

interface Subscription {
  readonly endpoint: string;
  readonly keys: { readonly p256dh: string; readonly auth: string };
}

/** An app built before the doorbell has no such method, and on iOS a call to a method the app lacks never settles. */
const doorbellInApp = (): boolean => hasNativeMethod(PUSH_PLUGIN, "subscribeAccount");

let syncing: Promise<void> = Promise.resolve();

/** Puts this phone's doorbell for the stored sign-in when it is not put yet, or drops the app's slot with no sign-in. One at a time. */
export function syncAccountDoorbell(service: AccountService): Promise<void> {
  const run = syncing.catch(() => undefined).then(() => syncOnce(service));
  syncing = run;
  return run;
}

async function syncOnce(service: AccountService): Promise<void> {
  if (!doorbellInApp()) return;
  const session = await service.session();
  if (session === undefined) {
    await callNative(PUSH_PLUGIN, "unsubscribeAccount");
    return;
  }
  if (await refreshNotificationState() !== "granted") return;
  const signIn = service.forSignIn(session);
  const applicationServerKey = await signIn.pushKey();
  const { subscription } = await callNative<{ subscription: Subscription }>(PUSH_PLUGIN, "subscribeAccount", { applicationServerKey });
  await signIn.putDoorbell(subscription);
}

export interface RingAnswer {
  readonly service: AccountService;
  /** the PCs this device is paired with, which it can open */
  readonly devices: () => Promise<readonly { readonly server_id: string }[]>;
  /** the PC whose page this is, or null on the front page */
  readonly here: () => string | null;
  readonly open: (serverId: string) => void;
  /** a tapped ring is being answered on this page: whatever the page would open by itself (its launch) stays */
  readonly ringing?: () => void;
  readonly now?: () => number;
}

let answering: Promise<void> = Promise.resolve();

/**
 * A ring tapped on this phone: the newest join of the account still waiting at a PC this device can open (asked for
 * within PAIR_APPROVAL_MS) has that PC open, unless its page is this one. Nothing waiting, nothing opens. One at a time.
 */
export function answerAccountRing(answer: RingAnswer): Promise<void> {
  const run = answering.catch(() => undefined).then(() => answerOnce(answer));
  answering = run;
  return run;
}

async function answerOnce({ service, devices, here, open, ringing, now = Date.now }: RingAnswer): Promise<void> {
  if (!hasNativeMethod(PUSH_PLUGIN, "takeRing")) return;
  // looked at, not taken: a page that goes before its answer (a launch that opened a PC first, a reload) leaves the
  // ring to the next page of the shell, and so does a read that failed, tried again as the app comes to the front.
  // The app takes it once the answer is decided: signed out, or the joins read, whether one waits or not
  const { ring } = await callNative<{ ring?: boolean }>(PUSH_PLUGIN, "takeRing", { keep: true });
  if (ring !== true) return;
  ringing?.();
  const session = await service.session();
  if (session === undefined) {
    await callNative(PUSH_PLUGIN, "takeRing");
    return;
  }
  const [admissions, paired] = await Promise.all([service.forSignIn(session).recentAdmissions(), devices()]);
  await callNative(PUSH_PLUGIN, "takeRing");
  const openable = new Set(paired.map((device) => device.server_id));
  const waiting = admissions
    .filter((admission) => openable.has(admission.server_id) && now() - Date.parse(admission.at) < PAIR_APPROVAL_MS)
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0]?.server_id;
  if (waiting !== undefined && waiting !== here()) open(waiting);
}

/** For the shell's page in the app: the doorbell kept with the sign-in and the permission, and every tapped ring answered. */
export function watchAccountDoorbell(answer: RingAnswer): () => void {
  if (!doorbellInApp()) return () => {};
  const sync = (): void => { void syncAccountDoorbell(answer.service).catch((error: unknown) => console.warn("Ovis: the account's doorbell was not set up", error instanceof Error ? error.name : error)); };
  const ring = (): void => { void answerAccountRing(answer).catch((error: unknown) => console.warn("Ovis: the tapped ring found no join", error instanceof Error ? error.name : error)); };
  // the app at the front again: a ring whose read failed is answered again
  const visible = (): void => { if (document.visibilityState === "visible") { sync(); ring(); } };
  sync();
  ring();
  const stopGranted = onNotificationsGranted(sync);
  window.addEventListener(ACCOUNT_SESSION_EVENT, sync);
  window.addEventListener(ACCOUNT_RING_EVENT, ring);
  document.addEventListener("visibilitychange", visible);
  return () => {
    stopGranted();
    window.removeEventListener(ACCOUNT_SESSION_EVENT, sync);
    window.removeEventListener(ACCOUNT_RING_EVENT, ring);
    document.removeEventListener("visibilitychange", visible);
  };
}
