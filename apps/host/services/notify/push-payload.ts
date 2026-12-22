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
 * A window of the app in use (`inUse`: a connected page that is visible and has focus)
 * holds back alerts when they would go out (#751). If a question or finish is still
 * waiting five minutes after the status changed, it goes out even with a focused window (#4201).
 *
 * A push that found no push service, or a busy or broken one (429, 5xx), is tried again (alert-run.ts,
 * AlertTiming `retries`), as long as its Retry-After asks. Each try reads anew what the pane says and
 * who may be told, so a question answered since, a pane muted, or a device removed or no longer
 * allowed hears nothing more. A try that got through although no answer came is told twice, under one tag.
 *
 * The phone app registers at the push relay with one key pair for the whole phone (samePhoneApp), a
 * browser with one per subscription. Each address its app came by keeps a record here, so that all of
 * them find their alerts in order, but only the last one registered rings (push.ts `ringing`), and
 * turning alerts off at any of them ends them all. It shows the alerts of all its PCs together, so the tags it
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
import { dirname } from "node:path";

import type { AgentStatus, DevicePairedEvent, HerdrPane, InteractivePrompt, PushAction, PushDeliveryFailure, PushPayload, PushSubscriptionStatus, TabInfo } from "../../../../packages/protocol/protocol.ts";
import {
  type AlertKind,
  type AlertPrefs,
  ENDED_NOTIFICATION_BODY,
  ERROR_NOTIFICATION_BODY,
  PERMISSION_NOTIFICATION_BODY,
  paneNotificationTag,
  statusNotificationBody,
} from "../../../../packages/protocol/notify-policy.ts";
import { cleanLine, isDivider, parsedByPublicPrompt } from "../../dialogs/shared.ts";
import { isLoopbackHost } from "../access/access.ts";
import type { AlertClock } from "./alert-run.ts";
import type { AlertWebhook } from "./alert-webhook.ts";
import type { QuestionMark } from "./question-book.ts";
import { privateStateRefusal } from "../../platform/private-state.ts";

/** A blocked agent is still blocked when the phone gets signal back; a newer push for the pane replaces it anyway. */
export const PUSH_TTL_SECONDS = 12 * 60 * 60;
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
const PROMPT_SUMMARY_MAX = 300;
export const DEFAULT_SUBJECT = "https://github.com/ovis-sh/ovis";
/**
 * The largest encrypted body the phone app's push relay passes on (apps/push-relay/worker.ts `push`): it
 * base64s the body into `{"aps":{"alert":{"body":FALLBACK_BODY},"mutable-content":1},"ovis":"…"}`,
 * 74 bytes besides the base64, and answers 413 when that is over MAX_APNS_BYTES, 4,096 (FCM's
 * limit too). floor((4096 - 74) / 4) * 3 = 3,015.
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

/** Two endpoints of one phone app: it has one key pair for all it registers at the push relay. A browser makes one for each subscription. */
export function samePhoneApp(a: PushSubscriptionRecord, b: PushSubscriptionRecord): boolean {
  return a.keys.p256dh === b.keys.p256dh && a.keys.auth === b.keys.auth
    && [a, b].every(({ endpoint }) => RELAY_ENDPOINT_PATH.test(new URL(endpoint).pathname));
}

export interface PushService {
  publicKey(): string;
  parse(value: unknown): PushSubscriptionRecord | null;
  subscribe(subscription: PushSubscriptionRecord, alerts?: AlertPrefs, deviceId?: string | null, browserKeys?: readonly string[], replaces?: string): void;
  revokeDevice(id: string): void;
  unsubscribe(endpoint: string): void;
  retired(endpoint: string): boolean;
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
  onEnded(paneId: string, machineId?: string): Promise<void>;
  /** every terminal of the PC lost its program at once (herdr-core's holder died): one alert for the PC, as an ended one */
  onTerminalsLost(machineId?: string): Promise<void>;
  onFailed(paneId: string, machineId?: string, failedBeforeQueuedTurn?: true): Promise<void>;
  mutesChanged(): void;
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
  localName?: string;
  serverId?: (() => string | undefined) | undefined;
  timing?: Partial<AlertTiming> | undefined;
  now?: (() => number) | undefined;
  /** the timers of the alerts: only for tests, which move them by hand (alert-clock.fake.ts) */
  clock?: AlertClock;
  canDeliver?: (deviceId: string | null | undefined) => boolean;
  inUse?: () => boolean;
  muted?: (machineId: string, paneId: string) => boolean;
  /** accept plain-http loopback endpoints: only for the tests' fake push service (push.fake.ts) */
  loopbackHttp?: boolean;
  onAlertDelivered?: () => void;
  webhook?: Pick<AlertWebhook, "prefs" | "wants" | "generation" | "destination" | "send">;
}

/** readJson for the key pair and the subscriptions: one another account could write is refused, and no key is made in its place */
export function readPrivateJson(path: string): unknown {
  const refused = privateStateRefusal(path);
  if (refused !== null) throw new Error(`${path} is not trusted: ${refused}`);
  return readJson(path);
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

/**
 * An alert's title as it is sent, here and to a chat service: a program names its terminal as long as it likes, and past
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
 * all of what it is about (shownWhole). A plan, a menu, a form of several questions, a typed answer,
 * a queued question, or a prompt not read off a screen opens the pane instead.
 */
export function promptActions(prompt: InteractivePrompt | null, screen?: string): PushAction[] | null {
  if (!prompt || (prompt.kind !== "approval" && prompt.kind !== "question")) return null;
  // omp cut its own question short on the screen: what the alert would show is cut too
  if (screen === undefined || !shownWhole(prompt, screen) || parsedByPublicPrompt.get(prompt)?.ompQuestionCut) return null;
  if (prompt.multi_select || prompt.custom_option_index !== null || prompt.queued !== undefined || prompt.checks_with_text) return null;
  if (prompt.steps !== undefined || prompt.answers !== undefined || prompt.can_step_back || prompt.can_step_next) return null;
  if (prompt.options.length === 0 || prompt.options.length > 2) return null;
  // an option whose meaning is in its description is not answered by its label alone
  if (prompt.options.some((option) => option.label.trim() === "" || option.label.length > ACTION_LABEL_MAX || option.description)) return null;
  return prompt.options.map((option, index) => ({ option_index: index, label: option.label.trim() }));
}

/**
 * Whether the alert's text is the prompt as the screen shows it, verbatim: the body's lines are the
 * screen's lines right over the question, in order, with nothing between (a line a reader left out,
 * a key hint, a marker); over them is the prompt's title or a divider, so nothing of it is above the
 * screen or above a window the reader cut; under the question come the options, one line each. Any
 * line a reader dropped, filtered, joined or cut fails this, whichever agent's reader it is: a button
 * must approve only what the alert shows.
 */
export function shownWhole(prompt: InteractivePrompt, screen: string): boolean {
  const lines = screen.split("\n").map(cleanLine).filter((line) => line !== "");
  const body = (prompt.body ?? "").split("\n").map((line) => line.trim()).filter((line) => line !== "");
  const question = prompt.question.trim();
  const at = lines.lastIndexOf(question);
  if (at < 0) return false;
  if (!prompt.options.every((option, index) => lines[at + 1 + index]?.includes(option.label.trim()))) return false;
  const start = at - body.length;
  // the screen's first line has nothing over it to say it is where the prompt begins
  if (start < 1 || !body.every((line, index) => lines[start + index] === line)) return false;
  const over = lines[start - 1]!;
  return over === prompt.title.trim() || isDivider(over);
}

/**
 * What an alert with buttons says: the prompt's title, its question and what it shows (the command, the file).
 * Null when that does not fit an alert whole: a button must not approve what the alert cut off.
 */
export function promptSummary(prompt: InteractivePrompt): string | null {
  const body = (prompt.body ?? "").split("\n");
  if (body.length > PROMPT_SUMMARY_LINES) return null;
  // every line of what is approved stays, a repeated one too: only a title that repeats the question goes
  const head = prompt.title.trim() === prompt.question.trim() ? [prompt.question] : [prompt.title, prompt.question];
  const text = [...head, ...body].map((line) => line.trim()).filter((line) => line !== "").join("\n");
  return text.length > PROMPT_SUMMARY_MAX ? null : text;
}

export function endedMessage(paneId: string, title: string): PushPayload {
  return { pane_id: paneId, title: alertTitle(title), body: ENDED_NOTIFICATION_BODY, tag: paneNotificationTag(paneId), kind: "ended" };
}

export function failedMessage(paneId: string, title: string): PushPayload {
  return { pane_id: paneId, title: alertTitle(title), body: ERROR_NOTIFICATION_BODY, tag: paneNotificationTag(paneId), kind: "error" };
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
}
