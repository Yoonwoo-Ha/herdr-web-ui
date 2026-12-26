/**
 * Web Push: pane alerts that reach a device even when Ovis is closed there.
 *
 * The browser hands us a subscription (an endpoint on its vendor's push service plus
 * the keys to encrypt for it); we POST encrypted payloads there, signed with our VAPID
 * key. Both halves persist in the state dir (default ~/.config/ovis):
 * - vapid.json: every subscription is bound to this key pair. Regenerating it silently
 *   orphans every subscribed device, so a malformed file is an error, never a rotation.
 * - push-subscriptions.json: survives restarts, so a reboot does not unsubscribe phones.
 *   A 404/410 from a push service means the device dropped it; the record is deleted.
 * - push-retired.json: the endpoint is also remembered, as a hash with the owner it was retired for
 *   (`RETIRED_LIMIT`), so a restart does not forget it and a revocation finds it: a browser can keep handing over a subscription its push
 *   service retired, and registering it again would only fail the next push, so it is refused as
 *   `subscription_gone` and the device subscribes anew (#1038). A mark has no time limit: one that
 *   expired would let any device that knows the endpoint register it as its own (#2012). Only its
 *   owner's revocation removes it, or a thousand later retirements.
 * - push-keys.json (PUSH_EXTRA_KEYS): key pairs other than vapid.json's, each with the endpoints
 *   made for it. Only state-merge.ts writes it, for subscriptions taken over from the other state
 *   dir of an install that had two: each is signed with the key it was made for until its device
 *   subscribes again with this server's key (apps/web/src/lib/push.ts does when it next opens).
 * - push-delivery.json: how the last push to each subscription went (`last_success_at`,
 *   `last_failure_at`, `last_failure`), by endpoint hash, with the owner and a hash of the keys it
 *   was recorded for. A device reads its own record through POST /api/push/status once it proves
 *   both, so a subscription its push service retired can still say why alerts stopped (#1039).
 *   Bounded like the retired list, and expired (`DELIVERY_TTL_MS`) on every read and write; an explicit unsubscribe or
 *   the device's revocation removes it together with the endpoint's retired mark.
 * - push-questions.json: the questions panes wait on, and which devices (by endpoint hash) are still to hear of each
 *   (question-book.ts).
 *
 * Requests are built by web-push's generateRequestDetails (RFC 8291 aes128gcm + RFC
 * 8292 VAPID) and sent with fetch; its sendNotification path goes through node:https
 * and https-proxy-agent, which Bun does not need.
 *
 * An alert waits before it goes out, and a change of the pane's status meanwhile calls it
 * off: a question answered at the desk, or a finish followed by the next prompt, never
 * reaches the phone. So does the pane going away: closed (`closed`), or no longer in a
 * snapshot (`gone`), as when its tab or workspace closed (#4217). A pane moved to another
 * workspace is not gone: its new ID takes its status and its waiting alert (`moved`). herdr says nothing of whether anyone is at the PC, so a change that
 * quick is taken for someone being there (as Claude Code waits ~6 s on a permission
 * prompt and ~60 s after a reply before it notifies). A question waits `short`; a finish
 * waits `long`, and only one after a turn that worked `longTurn` or more is worth it,
 * unless the device asked for every finish (which then waits `short`).
 *
 * A question is told once to each device, also when nobody listened as it was asked: Ovis was down, a remote PC's link
 * was lost, herdr's events had a gap. The next roster shows the pane waiting, and the book says whether that question
 * is known. A finish found that way stays silent: by then it says little, and the sidebar shows it.
 *
 * A window of the app in use (`inUse`: a connected page that is visible, has focus and had a key or
 * pointer in the last two minutes) holds back alerts when they would go out (#751). They go out about ten
 * seconds after the last such window was left (alert-run.ts LEFT_MS). A question, a finish or an error still
 * waiting five minutes after it came goes out even with a window in use (#4201); a terminal's end does not,
 * as the person was there all along. A finish that was read in a page meanwhile calls its alert off (`finishRead`).
 *
 * The finish of an agent that works on another agent's task waits, unless the device asked for it, while that other agent
 * has the report and a finish of its own to come (`finishAlert`, packages/protocol/notify-policy.ts `FinishAlert`). It goes
 * to nobody once the other has told its own, which counts as one after a long turn, as it is all that is told of the work.
 * If the other will not, it goes out as if it came then. A PC that is out of reach says nothing new, so what waits on its
 * word waits as under a window in use, at most the same five minutes.
 *
 * A push that found no push service, or a busy or broken one (429, 5xx), is tried again (alert-run.ts,
 * AlertTiming `retries`), as long as its Retry-After asks. Each try reads anew what the pane says and
 * who may be told, so a question answered since, a pane muted, or a device removed or no longer
 * allowed hears nothing more. A try that got through although no answer came is told twice, under one tag.
 *
 * The phone app registers at the push relay with one key pair for the whole phone (push-phone.ts), a
 * browser with one per subscription. Each address its app came by keeps a record here, so that all of
 * them find their alerts in order, but only one of those that want an alert rings, the last one registered
 * (`oncePerPhone`). A choice at one of them, and turning alerts off there, holds for all that its sign-in
 * reaches (`reaches`): never for those of another pairing. It shows the alerts of all its PCs together, so the tags it
 * gets name this PC (push.ts `pcMark`).
 *
 * A pane on the shared mute list (`muted`, packages/protocol/preferences.ts `muted_panes`) gets no alert
 * on any device: none is scheduled for it, one already waiting is called off when the list
 * changes (`mutesChanged`), and the list is asked again right before a waiting one goes out.
 * Its status is tracked all the same, so an unmute tells only what changes after it.
 *
 * Each device also says which kinds of alert it wants (packages/protocol/notify-policy.ts AlertPrefs: a
 * question, a permission, a finish, an error) and which PCs it hears nothing of (`pcs_off`, by the
 * PC's name, which every server that device subscribes to knows its own PC by). The choice is made
 * here, not on the device: a web push the device received has to be shown (iOS takes the
 * subscription away from a page that shows none), and the phone app's relay forwards what it gets.
 * Every alert names its `kind`.
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import type { AgentStatus, DevicePairedEvent, HerdrPane, InteractivePrompt, PushAction, PushDeliveryFailure, PushPayload, PushSubscriptionStatus, TabInfo } from "../../../../packages/protocol/protocol.ts";
import {
  alertKindAllowed,
  type AlertKind,
  type AlertPrefs,
  ENDED_NOTIFICATION_BODY,
  ERROR_NOTIFICATION_BODY,
  PERMISSION_NOTIFICATION_BODY,
  paneNotificationTag,
  statusNotificationBody,
  parseAlerts,
} from "../../../../packages/protocol/notify-policy.ts";
import { plain } from "../../../../next/protocol/plain.ts";
import { cleanLine, isDivider, parsedByPublicPrompt } from "../../dialogs/shared.ts";
import { isLoopbackHost } from "../access/access.ts";
import type { AlertClock } from "./alert-run.ts";
import { parseQuestions, type QuestionMark, type SavedQuestion } from "./question-book.ts";
import { privateStateRefusal } from "../../platform/private-state.ts";

/**
 * How long a push service keeps an alert for a device that is away. A blocked agent is still blocked when the phone gets
 * signal back; that an agent finished is old news after an hour. An iPhone's keeps one alert for the whole app, most often the
 * last: a finish that came later stands in for a question until its hour is over.
 */
const PUSH_TTL_SECONDS = 12 * 60 * 60;
const FINISH_TTL_SECONDS = 60 * 60;
export const pushTtlSeconds = (kind: AlertKind | undefined): number => kind === "done" ? FINISH_TTL_SECONDS : PUSH_TTL_SECONDS;
/** `high` may wake a sleeping phone: for what waits for the person. */
export const pushUrgency = (kind: AlertKind): "normal" | "high" => kind === "done" || kind === "ended" ? "normal" : "high";
export const PUSH_TIMEOUT_MS = 10_000;
export const PROMPT_LOOKUP_MS = 3_000;
export const FOCUSED_ALERT_WAIT_MS = 5 * 60_000;
/** The longest option label an alert's button carries: a longer one is cut by the platform, so its alert opens the pane. */
const ACTION_LABEL_MAX = 24;

/** What a roster gives `seed` beside its panes: whether a refresh raced the observer, and the windows (tabs) they are in. */
export interface SeedOptions {
  /** no event raced this roster: it tells a question, its end, and a pane that went, where no event did */
  reconcileDeferrals?: boolean;
  /** a change may have gone unheard before this roster: a pane that still waits may ask something else by now, which its mark tells */
  unheard?: boolean;
  /** panes heard of since this roster was read: it says nothing of what they ask */
  newer?: ReadonlySet<string>;
  /** what tells one question of a waiting pane from the next (question-book.ts questionMarks) */
  marks?: ReadonlyMap<string, QuestionMark> | undefined;
  tabs?: readonly Pick<TabInfo, "tab_id" | "workspace_id" | "label" | "number">[];
  /** each pane's reported status before card-wait overlay, used to measure long-turn alert timing */
  reported?: ReadonlyMap<string, AgentStatus>;
}
/** The most of a prompt an alert with buttons shows whole: the lines of its body, and its length in all. A longer one gets no buttons. */
const PROMPT_SUMMARY_LINES = 4;
/** Only the phone app gets the alerts of more than two options (`answersAlone`). It has no buttons where they do not fit what it shows (AlertAnswers.java). */
const PHONE_SUMMARY_LINES = 8;
const PROMPT_SUMMARY_MAX = 300;
export const DEFAULT_SUBJECT = "https://github.com/ovis-sh/ovis";
/**
 * The largest encrypted body the phone app's push relay passes on (apps/push-relay/worker.ts `push`): it
 * base64s the body into `{"aps":{"alert":{"body":FALLBACK_BODY},"mutable-content":1},"ovis":"…"}`,
 * 73 bytes besides the base64, and answers 413 when that is over MAX_APNS_BYTES, 4,096 (FCM's
 * limit too). floor((4096 - 73) / 4) * 3 = 3,015.
 */
export const RELAY_MAX_BODY_BYTES = 3015;
export const RELAY_ENDPOINT_PATH = /^\/v1\/push\/[^/]+$/;
export const RETIRED_LIMIT = 1000;
/** The key pairs, besides vapid.json's, that subscriptions taken over from another state dir were made for. */
export const PUSH_EXTRA_KEYS = "push-keys.json";

export type VapidKeys = { publicKey: string; privateKey: string };
export const DELIVERY_LIMIT = RETIRED_LIMIT;
export const DELIVERY_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export interface AlertTiming {
  short: number;
  long: number;
  longTurn: number;
  /** How long after each failed try the next one follows, a longer Retry-After aside: as many more tries as there are entries. */
  retries: readonly number[];
}
/** Five more tries in about 13 minutes: a push service's bad minute, or a PC whose network comes back. */
export const DEFAULT_ALERT_TIMING: AlertTiming = { short: 10_000, long: 60_000, longTurn: 60_000, retries: [2_000, 10_000, 30_000, 120_000, 600_000] };

/** How long an alert of the status waits on a device that chose `prefs`, or null where that hears nothing of it. `worked`: the turn, where its length is known. */
export const alertDelays = (timing: AlertTiming) => (prefs: AlertPrefs, status: AgentStatus, worked: number | null): number | null => {
  if (status === "blocked") return alertKindAllowed(prefs, "input") || alertKindAllowed(prefs, "permission") ? timing.short : null;
  if (status !== "done" || prefs.done === "off") return null;
  if (prefs.done === "always") return timing.short;
  return worked === null || worked >= timing.longTurn ? timing.long : null;
};

export interface PushSubscriptionRecord {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  alerts?: AlertPrefs;
  /** null: local/token sign-in; absent: legacy subscription awaiting ownership. */
  device_id?: string | null | undefined;
  /**
   * The stream keys of the browser that registered it (apps/host/services/access/devices.ts `streamKeys`), so a
   * pairing that browser makes is not pushed back to it, whatever access it subscribed through.
   * Absent: registered without one (it then hears every pairing, like any other subscriber).
   */
  browser_keys?: string[];
}

export type PushDelivery = { ok: true } | { ok: false; status: number | null; gone: boolean };

/** The last push to one subscription, kept for the device that owns it (push-delivery.json). */
export interface DeliveryRecord {
  /** sha256 of the endpoint, base64url: the endpoint itself is not written */
  hash: string;
  /** the device it was recorded for, or null for a local/token/Tailscale sign-in; never a legacy owner */
  owner: string | null;
  /** sha256 of the subscription's keys: what a reader has to hold */
  keys: string;
  success_at: number | null;
  failure_at: number | null;
  failure: PushDeliveryFailure | null;
  at: number;
}

/** An endpoint a push service retired (push-retired.json), keyed by its hash. */
export interface RetiredMark {
  at: number;
  /** the device it was registered for, null for a local/token/Tailscale sign-in; absent for a legacy owner or an older file */
  owner?: string | null;
}

export function classifyFailure(status: number | null): PushDeliveryFailure {
  if (status === null) return "network";
  if (status === 404 || status === 410) return "gone";
  if (status === 401 || status === 403) return "key-mismatch";
  if (status === 429) return "throttled";
  if (status >= 500) return "server";
  return "rejected";
}

/** A push service that is busy or broken, and none that answered, may take the same push later: no other refusal changes. */
export const mayTakeLater = (status: number | null): boolean => status === null || status === 429 || status >= 500;

/** What a Retry-After header asks for, in ms from `now`: seconds or a date (RFC 9110 10.2.3), 0 for none. */
export function retryAfterMs(header: string | null, now: number): number {
  const value = header?.trim() ?? "";
  if (/^\d+$/.test(value)) return Number(value) * 1000;
  // Date.parse reads much that is no date ("-5", "1e3"): an HTTP date names its month
  const at = /[a-z]{3}/i.test(value) ? Date.parse(value) : Number.NaN;
  return Number.isFinite(at) ? Math.max(0, at - now) : 0;
}

export interface PushService {
  publicKey(): string;
  parse(value: unknown): PushSubscriptionRecord | null;
  subscribe(subscription: PushSubscriptionRecord, alerts?: AlertPrefs, deviceId?: string | null, browserKeys?: readonly string[], replaces?: string): void;
  revokeDevice(id: string): void;
  unsubscribe(endpoint: string): void;
  retired(endpoint: string): boolean;
  /** Whether `endpoint` is registered to somebody else than `owner`. One from before owners, or of the open LAN, is nobody's. */
  ofAnother(endpoint: string, owner: string | null | undefined): boolean;
  sendTest(endpoint: string): Promise<PushDelivery | null>;
  /**
   * What this server knows of one subscription, for its owner holding its keys: null for anyone
   * else, for an unknown subscription and for a legacy owner (undefined), all alike. A retired
   * subscription still answers, `registered: false`, with the failure that retired it.
   */
  status(subscription: PushSubscriptionRecord, owner: string | null | undefined): PushSubscriptionStatus | null;
  /**
   * A device was durably enrolled (apps/host/services/access/devices.ts): every other eligible subscriber is told at
   * once, visibly, whether or not a window of the app is in use somewhere (that window could be
   * the new device's). The new device's own subscriptions hear nothing, and neither does any
   * subscription of the browser that paired (`origin`, its stream keys), whoever owns it: a
   * token, local or Tailscale sign-in pairing itself, or a device pairing again. Resolves once delivered.
   */
  devicePaired(event: DevicePairedEvent, origin?: readonly string[]): Promise<void>;
  /**
   * What a PC's roster holds, so an alert can name a pane before the change it carries: `tabs` are
   * the windows those panes are in, whose own names the alerts add (packages/protocol/notify-policy.ts).
   */
  seed(panes: readonly HerdrPane[], machineId?: string, machineName?: string, serverId?: string, options?: SeedOptions): void;
  /** The panes after a time herdr's events were lost: a question asked meanwhile is told, any other change is taken silently. */
  resync(panes: readonly HerdrPane[], newer: ReadonlySet<string>, machineId?: string, reported?: ReadonlyMap<string, AgentStatus>, marks?: ReadonlyMap<string, QuestionMark>): void;
  /** This PC's questions known only by the card they were read from, which no roster shows: whether they still wait is for a read of the screen to say. */
  cardsLeft(): readonly { pane: string; card: string; terminal: string | undefined }[];
  /**
   * A status the pane already had, where nothing was heard of it yet: nothing is announced, and the change after it (a
   * card's wait, apps/host/panes/card-waits.ts) is news rather than a first sighting.
   */
  assume(paneId: string, status: AgentStatus, machineId?: string): void;
  /** this PC's panes the snapshot no longer lists, `newer` aside (an event since it was asked for), are gone: their alerts are called off, silently */
  gone(panes: readonly HerdrPane[], newer: ReadonlySet<string>, machineId?: string): void;
  /** a pane closed with no exit of its own: its alerts are called off, silently (an exit's alert is `onEnded`'s) */
  closed(paneId: string, machineId?: string): void;
  /** whether the pane asks and no alert for it is still to go out: one that no device has got yet, and is tried again, is */
  toldQuestion(paneId: string, machineId?: string): boolean;
  /**
   * Another conversation runs in the pane, as this row of it says. What the former one asked is called off. If the pane
   * asks now, a question not sent yet is alerted for anew, so that what it says is read from here on. A finish still goes
   * out: a status names no conversation, so one told before this row may be the new one's.
   */
  newConversation(pane: HerdrPane, machineId?: string): void;
  resetLocal(): void;
  /** Every pane of this PC as just read, asked for at `askedAt`: said before any reading of it, so that each alert finds its mute. */
  roster(panes: readonly HerdrPane[], askedAt: number): void;
  /** herdr gave a pane a new ID: carry its alert unless the move says it resumed work after a question */
  moved(from: string, to: string, status: AgentStatus, machineId?: string): void;
  /** A local roster shows the same terminal waiting under a new pane ID, not a lifecycle move for other alerts. */
  movedQuestion(from: string, to: string, destinationNewer: boolean): void;
  /**
   * A pane created while the server ran, first read at `status` by a snapshot, where nothing was heard of it yet: told
   * as a change from what it was `created` as, so a question or finish it reached before anyone listened alerts. Not
   * between two readings at rest (herdr reads a finish nobody saw as done or idle), and its turn is of unknown length.
   */
  firstStatus(paneId: string, created: AgentStatus, status: AgentStatus, machineId?: string, reported?: AgentStatus): Promise<void>;
  onStatus(paneId: string, status: AgentStatus, machineId?: string, reported?: AgentStatus): Promise<void>;
  /**
   * A page reports the pane's last finish as read. `shown`: somebody saw it there, which calls off an alert still waiting
   * for it. Else the page only had the pane in front, with somebody there or nobody, and the alert stands. `marked`:
   * herdr-core is told that the finish is seen, and answers with a status.
   */
  finishRead(paneId: string, how: { shown: boolean; marked: boolean }, machineId?: string): void;
  /**
   * The pane's terminal ended by itself: told of a pane an agent runs or ran in, not of a plain shell (agent-panes.ts).
   * `finish`: how a finish of the pane was alerted when it ended (`finishAlert`), as nothing knows the pane any more.
   */
  onEnded(paneId: string, machineId?: string, finish?: string): Promise<void>;
  /** every terminal of the PC lost its program at once (herdr-core's holder died): one alert for the PC, as an ended one */
  onTerminalsLost(machineId?: string): Promise<void>;
  onFailed(paneId: string, machineId?: string, failedBeforeQueuedTurn?: true): Promise<void>;
  mutesChanged(): void;
  /** The alerts of the new screens (next/server), which come to the same subscription. A device is told by the ones it subscribed with last, and by these of what those do not know of (`tells`); its choices hold for both. */
  /** `has`: they were the last to subscribe the device, whose press on an alert opens them. */
  besideNew(alerts: { has(endpoint: string): boolean; tells(endpoint: string, machineId: string, paneId: string, asks: boolean): boolean; wish(endpoint: string, alerts: AlertPrefs): void; drop(endpoint: string): void }): void;
  /** The device is told by these alone from now on. */
  takeOver(endpoint: string): void;
  /** Whether the device was told here of the question that the pane asks now. */
  told(endpoint: string, machineId: string, paneId: string): boolean;
  /** It was told of it by the new screens. */
  tell(endpoint: string, machineId: string, paneId: string): void;
  settled(): Promise<void>;
}

export interface PushServiceOptions {
  stateDir: string;
  subject?: string;
  localLifetime?: () => () => boolean;
  lookupPane?: (paneId: string) => Promise<{ title: string; agent_kind?: string } | undefined>;
  lookupPrompt?: (paneId: string, signal: AbortSignal) => Promise<{ prompt: InteractivePrompt; screen?: string } | null>;
  /** the content id of the card this PC's pane waits on, where its question was read from one */
  cardOf?: (paneId: string) => string | undefined;
  /** whether a subscription's device may answer a prompt (not one paired to watch only): only it gets the buttons */
  canAnswer?: (deviceId: string | null | undefined) => boolean;
  /** whether it is a phone whose app answers from the alert by itself: only that gets the plain yes and no of a question with more options */
  answersAlone?: ((deviceId: string) => boolean) | undefined;
  localName?: string;
  serverId?: (() => string | undefined) | undefined;
  timing?: Partial<AlertTiming> | undefined;
  now?: (() => number) | undefined;
  /** the timers of the alerts: only for tests, which move them by hand (alert-clock.fake.ts) */
  clock?: AlertClock;
  canDeliver?: (deviceId: string | null | undefined) => boolean;
  inUse?: () => boolean;
  /** Whether a window in use tells by itself of a terminal that ended; the pages of the new client do not. Left out: it does. */
  endsShown?: () => boolean;
  muted?: (machineId: string, paneId: string) => boolean;
  /** how a finish of the pane is alerted, where that is not as anybody's (HerdrPane `finish_alert`) */
  finishAlert?: (machineId: string, paneId: string) => string | undefined;
  /** whether what `finishAlert` says of that PC's panes is news and not the last word of a lost connection */
  linked?: (machineId: string) => boolean;
  /** what `muted` asks keeps each mute on its terminal (pane-mutes.ts) */
  mutes?: { roster(machineId: string, panes: readonly HerdrPane[], askedAt: number): void };
  /** accept plain-http loopback endpoints: only for the tests' fake push service (push.fake.ts) */
  loopbackHttp?: boolean;
  onAlertDelivered?: () => void;
}

/** readJson for the key pair and the subscriptions: one another account could write is refused, and no key is made in its place */
export function readPrivateJson(path: string): unknown {
  const refused = privateStateRefusal(path);
  if (refused !== null) throw new Error(`${path} is not trusted: ${refused}`);
  return readJson(path);
}

/** The endpoints of push-keys.json, each with the key pair it was made for. */
export function readExtraKeys(stateDir: string): Map<string, VapidKeys> {
  const keys = new Map<string, VapidKeys>();
  const path = join(stateDir, PUSH_EXTRA_KEYS);
  try {
    const stored = readJson(path) as { keys?: unknown } | undefined;
    for (const entry of Array.isArray(stored?.keys) ? stored.keys as unknown[] : []) {
      const { publicKey, privateKey, endpoints } = (entry ?? {}) as { publicKey?: unknown; privateKey?: unknown; endpoints?: unknown };
      if (typeof publicKey !== "string" || typeof privateKey !== "string" || !Array.isArray(endpoints)) continue;
      for (const at of endpoints) if (typeof at === "string") keys.set(at, { publicKey, privateKey });
    }
  } catch (error) {
    // those subscriptions are then signed with vapid.json's key, which their push service refuses
    console.error(`Cannot read ${path} (${(error as NodeJS.ErrnoException).code ?? "not JSON"}); subscriptions taken over from another state dir get no alerts until their devices subscribe again`);
  }
  return keys;
}

export function readQuestions(path: string): SavedQuestion[] {
  // an unreadable file only means that what waits now is told once more
  try { return parseQuestions(readJson(path)); } catch { return []; }
}

/** Drops the entries of `cutoff` or before; whether there were any. */
export function expire<T>(entries: Map<string, T>, at: (entry: T) => number, cutoff: number): boolean {
  let changed = false;
  for (const [key, entry] of entries) {
    if (at(entry) > cutoff) continue;
    entries.delete(key);
    changed = true;
  }
  return changed;
}

export function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/**
 * Owner-only, and written whole, but not flushed: only for push-retired.json, which is telemetry.
 * The key pair and the subscriptions go through writePrivateState (private-state.ts).
 */
export function writeJsonPrivate(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  renameSync(temporary, path);
}

function decodedLength(value: unknown): number {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+=*$/.test(value)) return -1;
  return Buffer.from(value, "base64url").length;
}

/**
 * The form an endpoint is retired in: the URL as WHATWG serializes it (host in lowercase, no default
 * port, no dot segments), without its fragment, which never reaches the push service. Those spellings
 * of a retired endpoint are then that same endpoint (#2012); a query string, percent-encoding and a
 * trailing slash are kept as they are, since a push service may tell them apart (WNS keeps its token in
 * the query). What does not parse is returned as it is. Only the retired check uses it: a subscription,
 * its key pair (push-keys.json), its history and state-merge.ts's records stay under the spelling the
 * browser handed over, so nothing stored before has to be found under another one.
 */
export function normalizeEndpoint(endpoint: string): string {
  try {
    const url = new URL(endpoint);
    url.hash = "";
    return url.href;
  } catch {
    return endpoint;
  }
}

export function parseSubscription(value: unknown, options: { loopbackHttp?: boolean } = {}): PushSubscriptionRecord | null {
  if (typeof value !== "object" || value === null) return null;
  const { endpoint, keys } = value as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
  if (typeof endpoint !== "string") return null;
  try {
    const url = new URL(endpoint);
    // https only. A browser never hands over an http: endpoint (push is https by
    // definition), so one is never a subscription: it is only the shape that turns this
    // server into a POST from inside the user's network at a host no browser page could
    // reach — a link-local metadata address, a router admin page, another VLAN.
    // Loopback is no exception: a watch device would make every agent alert a POST to a
    // local service. Only a push service made for the tests' fake (push.fake.ts, which runs
    // on loopback http) passes `loopbackHttp`, through createServer's `pushLoopbackHttp`.
    const loopbackHttp = options.loopbackHttp === true && url.protocol === "http:" && isLoopbackHost(url.hostname);
    if (url.protocol !== "https:" && !loopbackHttp) return null;
  } catch {
    return null;
  }
  // p256dh is an uncompressed P-256 point (65 bytes), auth a 16-byte secret
  if (decodedLength(keys?.p256dh) !== 65 || decodedLength(keys?.auth) !== 16) return null;
  return { endpoint, keys: { p256dh: keys!.p256dh as string, auth: keys!.auth as string } };
}

/** A subscription as the state folder keeps it: with who registered it and what it is told. */
export function storedSubscription(entry: unknown, options: Parameters<typeof parseSubscription>[1]): PushSubscriptionRecord | null {
  const parsed = parseSubscription(entry, options);
  if (!parsed) return null;
  const { alerts, device_id: owner, browser_keys: browser } = entry as Partial<Record<keyof PushSubscriptionRecord, unknown>>;
  const browserKeys = Array.isArray(browser) ? browser.filter((key): key is string => typeof key === "string" && /^[0-9a-f]{32}$/.test(key)).slice(0, 8) : [];
  return {
    ...parsed, ...(alerts === undefined ? {} : { alerts: parseAlerts(alerts) }),
    ...(owner === null || typeof owner === "string" ? { device_id: owner } : {}),
    ...(browserKeys.length > 0 ? { browser_keys: browserKeys } : {}),
  };
}

/**
 * An alert's title as it is sent: a program names its terminal as long as it likes, and past
 * 4,096 bytes a push service takes nothing at all. This many characters leave room for the prompt's text and, to the phone app, the PC's name.
 */
const ALERT_TITLE_MAX = 200;
export function alertTitle(name: string): string {
  // most names are far shorter than what could be over in characters, which are up to two units each
  if (name.length <= ALERT_TITLE_MAX) return name;
  const chars = Array.from(name);
  return chars.length > ALERT_TITLE_MAX ? `${chars.slice(0, ALERT_TITLE_MAX - 1).join("")}…` : name;
}

export function statusMessage(paneId: string, title: string, status: AgentStatus, kind: AlertKind = status === "blocked" ? "input" : "done"): PushPayload {
  return { pane_id: paneId, title: alertTitle(title), body: kind === "permission" ? PERMISSION_NOTIFICATION_BODY : statusNotificationBody(status), tag: paneNotificationTag(paneId), kind };
}

/**
 * The buttons an alert for `prompt` carries: each option, when the prompt is one choice between at
 * most two short options (Allow / Deny, Yes / No) that nothing else goes with, and `screen` shows
 * all of what it is about (shownWhole). Of more options only the plain yes and the plain no, as on the
 * alerts of the new screens (next/protocol/plain.ts): the others grant more than this once. A plan, a
 * menu, a form of several questions, a typed answer, a queued question, or a prompt not read off a
 * screen opens the pane instead.
 */
export function promptActions(prompt: InteractivePrompt | null, screen?: string): PushAction[] | null {
  if (!prompt || (prompt.kind !== "approval" && prompt.kind !== "question")) return null;
  // omp cut its own question short on the screen: what the alert would show is cut too
  if (screen === undefined || !shownWhole(prompt, screen) || parsedByPublicPrompt.get(prompt)?.ompQuestionCut) return null;
  if (prompt.multi_select || prompt.custom_option_index !== null || prompt.queued !== undefined || prompt.checks_with_text) return null;
  if (prompt.steps !== undefined || prompt.answers !== undefined || prompt.can_step_back || prompt.can_step_next) return null;
  // a sign that nobody sees may make it read as something else
  if (/[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]/u.test([prompt.title, prompt.question, prompt.body ?? ""].join("").replaceAll("\n", ""))) return null;
  if (prompt.options.length > 2) {
    const answer = plain({ about: prompt.body || null, many: false, write: false, options: prompt.options.map(({ label, description }, index) => ({ id: String(index), label, detail: description })) });
    return answer && [{ option_index: Number(answer.yes), label: "Yes" }, { option_index: Number(answer.no), label: "No" }];
  }
  if (prompt.options.length === 0) return null;
  // an option whose meaning is in its description is not answered by its label alone
  if (prompt.options.some((option) => option.label.trim() === "" || option.label.length > ACTION_LABEL_MAX || option.description)) return null;
  return prompt.options.map((option, index) => ({ option_index: index, label: option.label.trim() }));
}

/** A row of the screen without its frame. `barred`: it began with a bar, which Claude Code puts before each row of a command that takes more than one. `own`: from the first column, where Claude Code draws its own rules and never what it shows. `inset`: how far in it stands, behind its bar. */
interface ScreenRow { text: string; barred: boolean; own: boolean; inset: number }
const isDashed = ({ text, barred }: ScreenRow): boolean => !barred && /^╌{3,}$/.test(text);
const linesOf = (text: string | null): string[] => (text ?? "").split("\n").map((line) => line.trim()).filter((line) => line !== "");
const closed = (text: string): string => text.replace(/\s+/g, "");

/**
 * Whether the alert's text is the prompt as the screen shows it, verbatim: the body's lines are the
 * screen's lines right over the question, in order, with nothing between (a line a reader left out,
 * a key hint, a marker); over them is the prompt's title or a divider, so nothing of it is above the
 * screen or above a window the reader cut; under the question come the options and nothing between. Any
 * line a reader dropped, filtered, joined or cut fails this, whichever agent's reader it is: a button
 * must approve only what the alert shows. Null where it fails, else the `lines` in the order an alert says
 * them: some show only the first, so for something to allow that is never the question, nor words that the
 * agent chose for what it does. `allows`: so many of the first say all that a yes allows, none where that is not sure.
 */
export function shownWhole(prompt: InteractivePrompt, screen: string): { lines: string[]; allows: number } | null {
  const rows = Bun.stripANSI(screen).split(/\r?\n/).map((line): ScreenRow => ({ text: cleanLine(line), barred: /^\s*│/.test(line), own: isDivider(line) && !/^[\s│]/.test(line), inset: line.replace(/^\s*│/, "").search(/\S/) })).filter(({ text }) => text !== "");
  const body = linesOf(prompt.body), title = prompt.title.trim(), question = prompt.question.trim(), asks = questionIn(rows, question);
  if (!asks || !optionsUnder(prompt, rows.slice(asks.end))) return null;
  // of a subagent's, the title goes on: "Bash command · from the general-purpose agent"
  const { at } = asks, head = title === question || title === "" ? [question] : [title, question], [what] = title.split(" · "), ofFile = / (?:file|notebook)$/i.test(what!);
  const told = (allowed: string[], rest: string[]): { lines: string[]; allows: number } | null => {
    const counts = allowed.length ? allowed : rest;
    // many blanks push what follows them out of sight; those after a file's number are its own
    if (counts.some((line) => /\S\s{8,}\S/.test(ofFile ? line.replace(/^\d+\s*[+-]?\s*/, "") : line))) return null;
    // Android makes one of several, which may be a part of what is asked for
    return { lines: [...allowed, ...rest], allows: counts.some((line) => /\s{2}/.test(line)) ? 0 : counts.length };
  };
  if (!rows.slice(0, at).some(isDashed)) {
    const start = at - body.length, over = rows[start - 1];
    // the screen's first line has nothing over it to say it is where the prompt begins
    if (!over || !body.every((line, index) => rows[start + index]!.text === line)) return null;
    if (!(over.text === title ? rows[start - 2] : over)?.own) return null;
    if (prompt.kind !== "approval") return told([], [...head, ...body]);
    const said = told(body, head);
    // without the dashes nothing says for sure where it begins: Antigravity goes on in the first column with what it breaks over
    // several rows, so what it shows may draw a dialog like its own
    return said && { ...said, allows: 0 };
  }
  // Claude Code: a rule, the title, what it or the agent says of it, then between two dashed rules what is to be allowed. Dashes
  // over the title say that the title is itself a part of what another dialog shows
  const top = rows.slice(0, at).map(({ text, barred }) => barred ? "" : text).lastIndexOf(title);
  if (!rows[top - 1]?.own || rows.slice(0, top).some(isDashed)) return null;
  const within = rows.slice(top + 1, at), rules = within.flatMap((row, index) => isDashed(row) ? [index] : []), [first, last] = rules;
  if (rules.length !== 2 || !rules.every((index) => within[index]!.own) || rows.slice(at).some(({ text }) => /^↑ \d+ more lines?$/.test(text))) return null;
  const [about, asked, notes] = ([[0, first], [first! + 1, last], [last! + 1]] as const).map(([from, to]) => within.slice(from, to).map(({ text }) => text)) as [string[], string[], string[]];
  if (asked.length === 0 || [...about, ...asked, ...notes].join("\n") !== body.join("\n")) return null;
  // over a change is the file it goes to, and over what is handed to a tool its name. What the agent words stands apart from what
  // is asked for, or it would read as the end of it
  const said = ofFile || what === "Tool use" ? told([...about, ...asked], [...notes, ...head]) : told(asked, [title, ...about, ...notes, ...head.slice(1)]);
  // and takes away how far in a row stands. That is nothing to a shell, but may be to what a command hands on over several
  // rows, as to Python. A file's rows are as far in as their numbers are long
  const handsOn = asked.some((row) => row.includes("<<") || ["'", '"'].some((quote) => row.split(quote).length % 2 === 0));
  return said && !ofFile && handsOn && new Set(within.slice(first! + 1, last).map(({ inset }) => inset)).size > 1 ? { ...said, allows: 0 } : said;
}

/** The rows `at` to `end` that ask `question`, the last ones that do. A narrow screen breaks it over several. */
function questionIn(rows: ScreenRow[], question: string): { at: number; end: number } | null {
  for (let end = rows.length; end > 0; end--) {
    let rest = closed(question), at = end;
    while (rest && at > 0 && rest.endsWith(closed(rows[at - 1]!.text))) rest = rest.slice(0, rest.length - closed(rows[--at]!.text).length);
    if (!rest) return { at, end };
  }
  return null;
}

/** Whether the options are the rows right under the question, each whole. A narrow screen breaks one over several. */
function optionsUnder({ options }: InteractivePrompt, rows: ScreenRow[]): boolean {
  let next = 0;
  return options.every((option) => {
    const row = rows[next++]?.text ?? "";
    if (row.includes(option.label.trim())) return true;
    // after its number and mark the row begins it, and those that follow are the rest of it to the letter
    let rest = closed(option.label), part = closed(row.replace(/^[^\p{L}\p{N}]*(?:\d+[.)])?/u, ""));
    while (part && rest.startsWith(part)) {
      rest = rest.slice(part.length);
      if (!rest) return true;
      part = closed(rows[next++]?.text ?? "");
    }
    return false;
  });
}

/**
 * What an alert with buttons says: what the prompt shows (the command, the file), its title and its question.
 * Null when that does not fit an alert whole: a button must not approve what the alert cut off.
 */
export function promptSummary(prompt: InteractivePrompt, screen: string): { text: string; allows: number } | null {
  const told = shownWhole(prompt, screen), text = told?.lines.join("\n") ?? "";
  // every line of what is approved stays, a repeated one too
  return !told || linesOf(prompt.body).length > (prompt.options.length > 2 ? PHONE_SUMMARY_LINES : PROMPT_SUMMARY_LINES) || text.length > PROMPT_SUMMARY_MAX ? null : { text, allows: told.allows };
}

export function endedMessage(paneId: string, title: string): PushPayload {
  return { pane_id: paneId, title: alertTitle(title), body: ENDED_NOTIFICATION_BODY, tag: paneNotificationTag(paneId), kind: "ended" };
}

export function failedMessage(paneId: string, title: string): PushPayload {
  return { pane_id: paneId, title: alertTitle(title), body: ERROR_NOTIFICATION_BODY, tag: paneNotificationTag(paneId), kind: "error" };
}

/** What the question a pane asks says, and the buttons that answer it; null where it has none. `allows`: as in PushPayload; `ofMore`: it has other options too. */
export async function readActions(lookupPrompt: PushServiceOptions["lookupPrompt"], paneId: string): Promise<{ promptId: string; body: string; allows: number; actions: PushAction[]; ofMore: boolean } | null> {
  if (!lookupPrompt) return null;
  const signal = AbortSignal.timeout(PROMPT_LOOKUP_MS);
  try {
    const read = await Promise.race([
      lookupPrompt(paneId, signal),
      new Promise<null>((resolve) => signal.addEventListener("abort", () => resolve(null), { once: true })),
    ]);
    const prompt = read?.prompt ?? null;
    const actions = promptActions(prompt, read?.screen);
    const said = prompt && actions ? promptSummary(prompt, read!.screen!) : null;
    return prompt && actions && said ? { promptId: prompt.id, body: said.text, allows: said.allows, actions, ofMore: prompt.options.length > actions.length } : null;
  } catch {
    return null;
  }
}

/** Which keys (paneStorageId) name a pane of this PC. */
export function onPc(machineId: string): (key: string) => boolean {
  const prefix = `remote:${encodeURIComponent(machineId)}:`;
  return machineId === "local" ? (key) => !key.startsWith("remote:") : (key) => key.startsWith(prefix);
}

/** The PC and the pane a key (paneStorageId) names. */
export function placeOf(key: string): [machineId: string, paneId: string] {
  const [, machine, pane] = /^remote:([^:]*):(.*)$/.exec(key) ?? [];
  return machine === undefined || pane === undefined ? ["local", key] : [decodeURIComponent(machine), decodeURIComponent(pane)];
}

export interface Scheduled {
  key: string;
  machineId: string;
  paneId: string;
  questionAt?: symbol;
  /** where the pane is, once another conversation runs in it: the finish may be either's, so its alert names neither */
  place?: string;
  silenced: boolean;
  /** a question's alert went out: another conversation's row does not ask for it again, as it may be that one's */
  sent?: boolean;
  cancel: () => void;
  /** a roster says that what it tells of is over: what waits past its first due time goes */
  dropLate: () => void;
  /** a finish's: a page says that somebody saw it (alert-run.ts `read`) */
  read?: () => void;
  /** a page reported it as read and Ovis told herdr-core so: the core's idle that follows says no more than the page did */
  marked?: boolean;
}
