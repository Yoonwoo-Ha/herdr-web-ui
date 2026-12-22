/** The Web Push service. What it is told and keeps (its files, the alert timing, the PushService contract) is in push-payload.ts, which describes it all. */

import { remember } from "../../platform/remember.ts";
import { isAgentAtRest, isAgentBusy } from "../../../../packages/protocol/agent-status.ts";
import { createHash } from "node:crypto";
import { hostname } from "node:os";
import { join } from "node:path";
import webpush from "web-push";

import { paneStorageId } from "../../../../packages/protocol/machines.ts";
import type { AgentStatus, HerdrPane, PushAction, PushDeliveryFailure, PushPayload } from "../../../../packages/protocol/protocol.ts";
import {
  type AlertKind,
  type AlertPrefs,
  alertKindAllowed,
  alertPcAllowed,
  blockedAlertKind,
  DEFAULT_ALERTS,
  paneNotificationTag,
  pcNotificationTag,
  pushPaneTitle,
  paneWindowName,
  parseAlerts,
  shouldNotifyStatus,
  alertBodyIn,
  TERMINALS_LOST_NOTIFICATION_BODY,
  withWindowName,
} from "../../../../packages/protocol/notify-policy.ts";
import { writePrivateState } from "../../platform/private-state.ts";
export { defaultStateDir } from "../../platform/update-state.ts";
import { classifyFailure, DEFAULT_ALERT_TIMING, DEFAULT_SUBJECT, DELIVERY_LIMIT, DELIVERY_TTL_MS, type DeliveryRecord, endedMessage, failedMessage, FOCUSED_ALERT_WAIT_MS, normalizeEndpoint, parseSubscription, PROMPT_LOOKUP_MS, promptActions, promptSummary, PUSH_EXTRA_KEYS, PUSH_TIMEOUT_MS, PUSH_TTL_SECONDS, type PushDelivery, type PushService, type PushServiceOptions, type PushSubscriptionRecord, readJson, readPrivateJson, RELAY_ENDPOINT_PATH, RELAY_MAX_BODY_BYTES, RETIRED_LIMIT, type RetiredMark, type Scheduled, statusMessage, type VapidKeys, writeJsonPrivate } from "./push-payload.ts";

export function createPushService(options: PushServiceOptions): PushService {
  const vapidPath = join(options.stateDir, "vapid.json");
  const subscriptionsPath = join(options.stateDir, "push-subscriptions.json");
  const subject = options.subject ?? process.env["OVIS_PUSH_SUBJECT"] ?? DEFAULT_SUBJECT;

  let vapid: { publicKey: string; privateKey: string } | null = null;
  let subscriptions: Map<string, PushSubscriptionRecord> | null = null;
  let stale = false;
  const lastStatus = new Map<string, AgentStatus>();
  /** each pane's reported status (without card-wait overlay), used solely to time long turns */
  const lastReported = new Map<string, AgentStatus>();
  const titles = new Map<string, string>();
  /** The own name of the window each seeded pane is in, by pane key: what an alert adds to the pane's name (withWindowName). */
  const windows = new Map<string, string>();
  // the workspace a pane was last seen in: an alert names it, so the tap of an ended pane can open
  // its workspace (apps/web/src/lib/deepLink.ts resolveLink) once herdr has dropped the pane
  const workspaces = new Map<string, string>();
  // what a blocked pane last said it waits for (herdr-core's agent_kind), for a PC whose pane is not looked up
  const kinds = new Map<string, string>();
  const pcNames = new Map<string, string>();
  const pcIds = new Map<string, string>();
  const pcKeys = (machineId: string): [string, string | undefined] => machineId === "local"
    ? [options.localName ?? hostname(), options.serverId?.()]
    : [pcNames.get(machineId) ?? machineId, pcIds.get(machineId)];
  const retiredPath = join(options.stateDir, "push-retired.json");
  /**
   * sha256 of each endpoint a push service retired -> when, and the owner it was registered for (absent for a
   * legacy one), oldest first; loaded on first need. The owner is kept here, not only in the delivery record,
   * because that record can be evicted first and a revocation still has to find the mark.
   */
  let retiredEndpoints: Map<string, RetiredMark> | null = null;
  const endpointHash = (endpoint: string): string => createHash("sha256").update(endpoint).digest("base64url");
  /** what a retired mark is keyed by: one key for every spelling of the endpoint (#2012) */
  const retiredKey = (endpoint: string): string => endpointHash(normalizeEndpoint(endpoint));
  /** a mark from before #2012 is keyed by the spelling as it was handed over */
  const isRetired = (endpoint: string): boolean => retiredStore().has(retiredKey(endpoint)) || retiredStore().has(endpointHash(endpoint));
  /** endpoint -> the key pair it was made for, when that is not vapid.json's; loaded on first need */
  let extraKeys: Map<string, VapidKeys> | null = null;

  /** The key pair `endpoint` was made for: one of push-keys.json's, else this server's own. */
  function keysFor(endpoint: string): VapidKeys {
    if (extraKeys === null) {
      extraKeys = new Map();
      const path = join(options.stateDir, PUSH_EXTRA_KEYS);
      try {
        const stored = readJson(path) as { keys?: unknown } | undefined;
        for (const entry of Array.isArray(stored?.keys) ? stored.keys as unknown[] : []) {
          const { publicKey, privateKey, endpoints } = (entry ?? {}) as { publicKey?: unknown; privateKey?: unknown; endpoints?: unknown };
          if (typeof publicKey !== "string" || typeof privateKey !== "string" || !Array.isArray(endpoints)) continue;
          for (const at of endpoints) if (typeof at === "string") extraKeys.set(at, { publicKey, privateKey });
        }
      } catch (error) {
        // those subscriptions are then signed with vapid.json's key, which their push service refuses
        console.error(`Cannot read ${path} (${(error as NodeJS.ErrnoException).code ?? "not JSON"}); subscriptions taken over from another state dir get no alerts until their devices subscribe again`);
      }
    }
    return extraKeys.get(endpoint) ?? keys();
  }
  const keyFingerprint = (keys: PushSubscriptionRecord["keys"]): string => createHash("sha256").update(`${keys.p256dh}.${keys.auth}`).digest("base64url");
  const deliveryPath = join(options.stateDir, "push-delivery.json");
  let deliveries: Map<string, DeliveryRecord> | null = null;

  /** Created on first need: a server nobody subscribes to never writes a key. */
  function keys(): { publicKey: string; privateKey: string } {
    if (vapid) return vapid;
    const stored = readPrivateJson(vapidPath) as { publicKey?: unknown; privateKey?: unknown } | undefined;
    if (stored === undefined) {
      // cached only once on disk: a key no restart would find must never sign a subscription
      const created = webpush.generateVAPIDKeys();
      writePrivateState(vapidPath, created);
      vapid = created;
    } else if (typeof stored.publicKey === "string" && typeof stored.privateKey === "string") {
      vapid = { publicKey: stored.publicKey, privateKey: stored.privateKey };
    } else {
      throw new Error(`${vapidPath} is malformed; restore it or delete it (every device then re-subscribes)`);
    }
    return vapid;
  }

  function store(): Map<string, PushSubscriptionRecord> {
    if (subscriptions) return subscriptions;
    const stored = readPrivateJson(subscriptionsPath);
    subscriptions = new Map();
    if (Array.isArray(stored)) {
      for (const entry of stored) {
        const parsed = parseSubscription(entry, options);
        if (parsed && isRetired(parsed.endpoint)) {
          stale = true;
          continue;
        }
        const alerts = (entry as { alerts?: unknown } | null)?.alerts;
        if (parsed) {
          const owner = (entry as PushSubscriptionRecord).device_id;
          const browser = (entry as { browser_keys?: unknown }).browser_keys;
          const browserKeys = Array.isArray(browser) ? browser.filter((key): key is string => typeof key === "string" && /^[0-9a-f]{32}$/.test(key)).slice(0, 8) : [];
          subscriptions.set(parsed.endpoint, { ...parsed, ...(alerts === undefined ? {} : { alerts: parseAlerts(alerts) }),
            ...(owner === null || typeof owner === "string" ? { device_id: owner } : {}),
            ...(browserKeys.length > 0 ? { browser_keys: browserKeys } : {}) });
        }
      }
    }
    return subscriptions;
  }

  function expire<T>(entries: Map<string, T>, at: (entry: T) => number, ttl: number): boolean {
    const cutoff = (options.now ?? Date.now)() - ttl;
    let changed = false;
    for (const [key, entry] of entries) {
      if (at(entry) > cutoff) continue;
      entries.delete(key);
      changed = true;
    }
    return changed;
  }

  /**
   * Writes the list back. Never throws: neither a read of the list (a subscribe's retired check) nor a
   * retirement may fail on it, as the list is telemetry (#2013). The list stays as it is in memory, and
   * the next write that succeeds puts it on disk.
   */
  function rewriteRetired(): void {
    try {
      persistRetired();
    } catch (error) {
      retiredUnwritten = true;
      console.error(`Cannot write ${retiredPath} (${(error as NodeJS.ErrnoException).code ?? "unknown error"}); retired endpoints are kept in memory until a write succeeds`);
    }
  }
  /**
   * The list on disk is not the one in memory (a write failed): a subscribe writes it first, so a mark
   * a revocation removed in memory only cannot come back at a restart and drop the new subscription.
   */
  let retiredUnwritten = false;

  function persistRetired(): void {
    writeJsonPrivate(retiredPath, [...retiredStore()].map(([hash, { at, owner }]) => ({ hash, at, ...(owner === undefined ? {} : { owner }) })));
    retiredUnwritten = false;
  }

  function retiredStore(): Map<string, RetiredMark> {
    if (retiredEndpoints) return retiredEndpoints;
    retiredEndpoints = new Map();
    let stored: unknown;
    try {
      stored = readJson(retiredPath);
    } catch {
      return retiredEndpoints; // an unreadable file only means a retired endpoint registers again once
    }
    if (!Array.isArray(stored)) return retiredEndpoints;
    for (const entry of stored.slice(-RETIRED_LIMIT)) {
      const { hash, at, owner } = (entry ?? {}) as { hash?: unknown; at?: unknown; owner?: unknown };
      if (typeof hash !== "string" || typeof at !== "number") continue;
      retiredEndpoints.set(hash, { at, ...(owner === null || typeof owner === "string" ? { owner } : {}) });
    }
    // what was dropped (over the bound, malformed) leaves the file too: a revocation later finds
    // nothing of it to remove, and the device's marks must not stay on disk
    if (retiredEndpoints.size !== stored.length) {
      rewriteRetired();
    }
    return retiredEndpoints;
  }

  function persist(next: Map<string, PushSubscriptionRecord>): void {
    writePrivateState(subscriptionsPath, [...next.values()]);
    subscriptions = next;
    stale = false;
  }

  function without(remove: (endpoint: string, subscription: PushSubscriptionRecord) => boolean): Map<string, PushSubscriptionRecord> | null {
    const next = new Map([...store()].filter(([endpoint, subscription]) => !remove(endpoint, subscription)));
    return next.size === store().size ? null : next;
  }

  const FAILURES: readonly PushDeliveryFailure[] = ["gone", "key-mismatch", "rejected", "throttled", "server", "network"];

  function deliveryStore(): Map<string, DeliveryRecord> {
    if (deliveries) {
      if (expire(deliveries, (record) => record.at, DELIVERY_TTL_MS)) persistDeliveries();
      return deliveries;
    }
    deliveries = new Map();
    let stored: unknown;
    try {
      stored = readJson(deliveryPath);
    } catch {
      return deliveries;
    }
    if (!Array.isArray(stored)) return deliveries;
    const cutoff = (options.now ?? Date.now)() - DELIVERY_TTL_MS;
    for (const entry of stored.slice(-DELIVERY_LIMIT)) {
      const { hash, owner, keys, success_at, failure_at, failure, at } = (entry ?? {}) as Partial<Record<keyof DeliveryRecord, unknown>>;
      // a number a Date cannot hold (1e100, NaN) would throw when the status is told: such a record is dropped
      const date = (value: unknown): value is number => typeof value === "number" && Number.isFinite(new Date(value).getTime());
      const time = (value: unknown): value is number | null => value === null || date(value);
      if (typeof hash !== "string" || !(owner === null || typeof owner === "string") || typeof keys !== "string" || !date(at) || at <= cutoff) continue;
      if (!time(success_at) || !time(failure_at) || !(failure === null || FAILURES.includes(failure as PushDeliveryFailure))) continue;
      deliveries.set(hash, { hash, owner, keys, success_at, failure_at, failure: failure as PushDeliveryFailure | null, at });
    }
    // what was dropped leaves the file too: an unsubscribe or a revocation later finds nothing of it to
    // remove, and a device's history must not stay on disk without another push
    if (deliveries.size !== stored.length) persistDeliveries();
    return deliveries;
  }

  /**
   * Never throws: the records are telemetry, and a write that fails (a full disk) must not keep a
   * push's own outcome from counting, a retirement included. They stay in memory until a write succeeds.
   */
  function persistDeliveries(): void {
    try {
      writeJsonPrivate(deliveryPath, [...deliveryStore().values()]);
    } catch (error) {
      console.error(`Cannot write ${deliveryPath} (${(error as NodeJS.ErrnoException).code ?? "unknown error"}); push health is kept in memory until a write succeeds`);
    }
  }

  function identityOf(subscription: PushSubscriptionRecord): { hash: string; owner: string | null | undefined; keys: string } {
    return { hash: endpointHash(subscription.endpoint), owner: subscription.device_id, keys: keyFingerprint(subscription.keys) };
  }

  /** The stored subscription is still the one the push went to: same owner, same keys. */
  function stillOwns(identity: ReturnType<typeof identityOf>, endpoint: string): boolean {
    const current = store().get(endpoint);
    return current !== undefined && current.device_id === identity.owner && keyFingerprint(current.keys) === identity.keys;
  }

  /** A push went out and was answered: its outcome is this subscription's latest, for its owner. */
  function recordDelivery(identity: ReturnType<typeof identityOf>, failure: PushDeliveryFailure | null): void {
    // a legacy subscription (from before owners, or the open LAN) is nobody's to read
    if (identity.owner === undefined) return;
    const records = deliveryStore();
    const previous = records.get(identity.hash);
    const kept = previous && previous.owner === identity.owner && previous.keys === identity.keys ? previous : null;
    const now = (options.now ?? Date.now)();
    records.delete(identity.hash);
    records.set(identity.hash, {
      hash: identity.hash, owner: identity.owner, keys: identity.keys,
      success_at: failure === null ? now : kept?.success_at ?? null,
      failure_at: failure === null ? kept?.failure_at ?? null : now,
      failure: failure === null ? kept?.failure ?? null : failure,
      at: now,
    });
    while (records.size > DELIVERY_LIMIT) records.delete(records.keys().next().value!);
    persistDeliveries();
  }

  function forgetDeliveries(keep: (record: DeliveryRecord) => boolean): void {
    const records = deliveryStore();
    let changed = false;
    for (const [hash, record] of records) {
      if (keep(record)) continue;
      records.delete(hash);
      changed = true;
    }
    if (changed) persistDeliveries();
  }

  const iso = (at: number | null): string | null => at === null ? null : new Date(at).toISOString();

  async function deliver(subscription: PushSubscriptionRecord, sent: PushPayload, urgency: "normal" | "high"): Promise<PushDelivery> {
    // the alert's words in the language this device said it reads (AlertPrefs.language); every other field as sent
    const body = alertBodyIn(sent.body, subscription.alerts?.language);
    const message = body === sent.body ? sent : { ...sent, body };
    // denied here, nothing went out: not a delivery, so nothing is recorded
    if (options.canDeliver && !options.canDeliver(subscription.device_id)) return { ok: false, status: null, gone: false };
    // what the push goes to, taken now: by the time the answer comes the endpoint may be
    // registered again by another owner or with other keys, and that subscription is not told
    const identity = identityOf(subscription);
    const { publicKey, privateKey } = keysFor(subscription.endpoint);
    const request = (payload: PushPayload) => webpush.generateRequestDetails(subscription, JSON.stringify(payload), {
      vapidDetails: { subject, publicKey, privateKey },
      TTL: PUSH_TTL_SECONDS,
      urgency,
      contentEncoding: "aes128gcm",
    });
    // which PC sent it, for the phone app's tap (packages/protocol/push.ts endpoint): a pane alert to the push
    // relay only, as a browser's worker knows its PC by its own scope
    const toRelay = message.pane_id !== null && RELAY_ENDPOINT_PATH.test(new URL(subscription.endpoint).pathname);
    const serverId = toRelay ? options.serverId?.() : undefined;
    const named: PushPayload | null = toRelay ? { ...message, endpoint: subscription.endpoint, ...(serverId ? { server_id: serverId } : {}) } : null;
    let details = request(named ?? message);
    if (named && details.body.length > RELAY_MAX_BODY_BYTES) details = request(message);
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(details.headers)) headers[name] = String(value);
    let status: number | null = null;
    try {
      const response = await fetch(details.endpoint, {
        method: details.method,
        headers,
        body: new Uint8Array(details.body),
        // a push service answers, it never redirects: following one would send the alert to
        // wherever the endpoint points, past the https-only check (a local service, over http)
        redirect: "error",
        signal: AbortSignal.timeout(PUSH_TIMEOUT_MS),
      });
      if (response.ok) {
        if (stillOwns(identity, subscription.endpoint)) recordDelivery(identity, null);
        return { ok: true };
      }
      status = response.status;
    } catch {
    }
    // 404/410: the device unsubscribed or the browser dropped the subscription
    const gone = status === 404 || status === 410;
    // a replacement subscription at this endpoint is not retired, and not written to, for a push
    // that went to the one before it
    if (!stillOwns(identity, subscription.endpoint)) return { ok: false, status, gone };
    recordDelivery(identity, classifyFailure(status));
    if (gone) {
      const retired = retiredStore();
      const mark = retiredKey(subscription.endpoint);
      // two spellings of one endpoint held by different owners share the mark: it then belongs to neither,
      // so one owner's revocation cannot take a mark the other's subscription was retired under too
      const previous = retired.get(mark);
      const shared = (previous !== undefined && previous.owner === undefined)
        || [...store().values()].some((held) => held.endpoint !== subscription.endpoint && retiredKey(held.endpoint) === mark && held.device_id !== identity.owner);
      const owner = shared ? undefined : identity.owner;
      remember(retired, mark, { at: (options.now ?? Date.now)(), ...(owner === undefined ? {} : { owner }) }, RETIRED_LIMIT);
      rewriteRetired();
      const next = without((endpoint) => endpoint === subscription.endpoint);
      if (next) {
        try {
          persist(next);
        } catch (error) {
          subscriptions = next;
          stale = true;
          console.error(`Cannot write ${subscriptionsPath} (${(error as NodeJS.ErrnoException).code ?? "unknown error"}); the retired subscription is dropped in memory until a write succeeds`);
        }
      }
    } else {
      console.error(`web push to ${new URL(subscription.endpoint).host} failed: ${status ?? "no response"}`);
    }
    return { ok: false, status, gone };
  }

  async function broadcast(message: PushPayload, urgency: "normal" | "high", to: readonly PushSubscriptionRecord[] = [...store().values()], alert = false): Promise<void> {
    await Promise.all(
      to.map((subscription) =>
        deliver(subscription, message, urgency).then((delivery) => {
          if (alert && delivery.ok) options.onAlertDelivered?.();
        }, (error: unknown) => {
          console.error(`web push failed: ${error instanceof Error ? error.message : String(error)}`);
        }),
      ),
    );
  }

  function where(key: string, machineId: string): Pick<PushPayload, "machine_id" | "workspace_id"> {
    const workspace = workspaces.get(key);
    return { ...(machineId === "local" ? {} : { machine_id: machineId }), ...(workspace ? { workspace_id: workspace } : {}) };
  }

  /** `pane` is the alert's own record: a move while the pane is read rekeys it, and its window is under the new key. */
  async function lookUp(pane: Pick<Scheduled, "key" | "paneId" | "place">, machineId: string): Promise<{ title: string; agentKind: string | undefined }> {
    if (machineId === "local") {
      try {
        const fresh = await options.lookupPane?.(pane.paneId);
        const title = pane.place ?? fresh?.title;
        if (title) return { title: withWindowName(title, windows.get(pane.key) ?? null), agentKind: fresh?.agent_kind };
      } catch {
      }
    }
    if (pane.place !== undefined) return { title: withWindowName(pane.place, windows.get(pane.key) ?? null), agentKind: undefined };
    return { title: titles.get(pane.key) ?? pane.paneId, agentKind: kinds.get(pane.key) };
  }

  async function readActions(paneId: string): Promise<{ promptId: string; body: string; actions: PushAction[] } | null> {
    if (!options.lookupPrompt) return null;
    const signal = AbortSignal.timeout(PROMPT_LOOKUP_MS);
    try {
      const read = await Promise.race([
        options.lookupPrompt(paneId, signal),
        new Promise<null>((resolve) => signal.addEventListener("abort", () => resolve(null), { once: true })),
      ]);
      const prompt = read?.prompt ?? null;
      const actions = promptActions(prompt, read?.screen);
      const body = prompt && actions ? promptSummary(prompt) : null;
      return prompt && actions && body !== null ? { promptId: prompt.id, body, actions } : null;
    } catch {
      return null;
    }
  }

  const timing = { ...DEFAULT_ALERT_TIMING, ...options.timing };
  const now = options.now ?? Date.now;
  const turnStart = new Map<string, number>();
  /** measured duration of the last reported turn, kept while a card wait still covers a finish */
  const turnWorked = new Map<string, number | null>();
  const waiting = new Map<string, Scheduled>();
  const unsent = new Set<Scheduled>();
  const inFlight = new Set<Promise<void>>();

  const changes = new Map<string, symbol>();

  function tellWebhook(key: string, machineId: string, paneId: string, message: PushPayload, generation?: number, presenceAt?: symbol): void {
    const current = machineId === "local" ? options.localLifetime?.() : undefined;
    const workspace = workspaces.get(key);
    const at = epochs.get(key) ?? 0;
    hooked.set(key, { machineId, paneId, ...(presenceAt === undefined ? {} : { deferredKind: message.kind }) });
    options.webhook?.send({
      kind: message.kind ?? "input", title: message.title, body: message.body, pane_id: paneId,
      // a terminal that ended stays ended: what changes the pane after it (closed, gone from a snapshot) does not call it off
      current: () => current?.() !== false && (message.kind === "ended" || (epochs.get(key) ?? 0) === at) && !muted(machineId, paneId)
        && (presenceAt === undefined ? options.inUse?.() !== true : changes.get(key) === presenceAt),
      ...(machineId === "local" ? { pc: pcKeys(machineId)[0] } : { machine_id: machineId }),
      ...(workspace ? { workspace_id: workspace } : {}),
      ...(generation === undefined ? {} : { generation }),
    });
  }

  const epochs = new Map<string, number>();
  const hooked = new Map<string, { machineId: string; paneId: string; deferredKind?: AlertKind }>();
  const bump = (key: string): void => { epochs.set(key, (epochs.get(key) ?? 0) + 1); };

  function callOff(key: string): void {
    changes.set(key, Symbol());
    bump(key);
    waiting.get(key)?.cancel();
    waiting.delete(key);
  }

  /** an alert under way for it, its timer already fired, is silenced too; and with no status left a late one is not told */
  function forget(key: string, questionsOnly = false): void {
    for (const entry of unsent) if (entry.key === key && (!questionsOnly || entry.questionAt !== undefined)) entry.silenced = true;
    callOff(key);
    changes.delete(key);
    turnStart.delete(key);
    turnWorked.delete(key);
    lastStatus.delete(key);
    lastReported.delete(key);
  }

  function currentQuestion(key: string): Scheduled | undefined {
    if (lastStatus.get(key) !== "blocked") return;
    const at = changes.get(key);
    if (at === undefined) return;
    for (const entry of unsent) {
      if (entry.key === key && !entry.silenced && entry.questionAt === at) return entry;
    }
  }

  function rekeyAlert(entry: Scheduled, after: string, paneId: string): void {
    if (waiting.get(entry.key) === entry) {
      waiting.delete(entry.key);
      waiting.set(after, entry);
    }
    entry.key = after;
    entry.paneId = paneId;
  }

  function carryQuestion(question: Scheduled, after: string, paneId: string): void {
    const before = question.key;
    const at = changes.get(before);
    if (at === undefined) return;
    rekeyAlert(question, after, paneId);
    changes.set(after, at);
    lastStatus.set(after, "blocked");
    const reported = lastReported.get(before);
    if (reported !== undefined && !lastReported.has(after)) lastReported.set(after, reported);
    const began = turnStart.get(before);
    if (began !== undefined && !turnStart.has(after)) turnStart.set(after, began);
    if (turnWorked.has(before) && !turnWorked.has(after)) turnWorked.set(after, turnWorked.get(before)!);
  }

  function gone(panes: readonly HerdrPane[], newer: ReadonlySet<string>, machineId: string): void {
    const present = new Set(panes.map((pane) => paneStorageId(machineId, pane.pane_id)));
    const newerKeys = new Set([...newer].map((paneId) => paneStorageId(machineId, paneId)));
    const remotePrefix = `remote:${encodeURIComponent(machineId)}:`;
    const onThisPc = (key: string): boolean => machineId === "local" ? !key.startsWith("remote:") : key.startsWith(remotePrefix);
    for (const key of [...lastStatus.keys()]) {
      if (onThisPc(key) && !present.has(key) && !newerKeys.has(key)) forget(key);
    }
  }

  const muted = (machineId: string, paneId: string): boolean => options.muted?.(machineId, paneId) === true;
  // A web push the device received has to be shown (iOS takes the subscription away from a page
  // that shows none), so a device's alert choices are applied here, not on the device.
  const wants = (subscription: PushSubscriptionRecord, kind: AlertKind, machineId: string): boolean => {
    const prefs = subscription.alerts ?? DEFAULT_ALERTS;
    return alertKindAllowed(prefs, kind) && alertPcAllowed(prefs, ...pcKeys(machineId));
  };

  function delayFor(prefs: AlertPrefs, status: AgentStatus, worked: number | null): number | null {
    if (status === "blocked") return alertKindAllowed(prefs, "input") || alertKindAllowed(prefs, "permission") ? timing.short : null;
    if (status !== "done" || prefs.done === "off") return null;
    if (prefs.done === "always") return timing.short;
    return worked === null || worked >= timing.longTurn ? timing.long : null;
  }

  function schedule(key: string, machineId: string, paneId: string, groups: Map<number, PushSubscriptionRecord[]>, send: (to: PushSubscriptionRecord[], silenced: () => boolean, delay: number, pane: Scheduled, ignorePresence: boolean) => Promise<"defer" | void>, questionAt?: symbol, presenceDeadline?: number): void {
    const current = machineId === "local" ? options.localLifetime?.() : undefined;
    const cancels: Array<() => void> = [];
    const deferredCancels = new Set<() => void>();
    let deferralAllowed = true;
    let open = groups.size;
    for (const [delay, to] of groups) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      let cancelled = false;
      const done = new Promise<void>((resolve) => {
        function cancel(): void {
          cancelled = true;
          if (timer === undefined) return;
          clearTimeout(timer);
          resolve();
        }
        function defer(): void {
          if (presenceDeadline === undefined || !deferralAllowed || cancelled || entry.silenced) { resolve(); return; }
          deferredCancels.add(cancel);
          timer = setTimeout(() => fire(true), Math.max(0, Math.ceil(presenceDeadline - performance.now())));
        }
        function fire(ignorePresence: boolean): void {
          timer = undefined;
          deferredCancels.delete(cancel);
          if (current?.() === false || entry.silenced) { resolve(); return; }
          if (presenceDeadline !== undefined && !ignorePresence && options.inUse?.()) { defer(); return; }
          send(to, () => current?.() === false || entry.silenced || (ignorePresence && !deferralAllowed), delay, entry, ignorePresence).then((result) => {
            if (result === "defer") defer();
            else resolve();
          }, (error: unknown) => {
            console.error(`web push failed: ${error instanceof Error ? error.message : String(error)}`);
            resolve();
          });
        }
        timer = setTimeout(() => fire(false), delay);
        cancels.push(cancel);
      });
      inFlight.add(done);
      void done.finally(() => {
        inFlight.delete(done);
        open -= 1;
        if (open === 0) {
          if (waiting.get(entry.key) === entry) waiting.delete(entry.key);
          unsent.delete(entry);
        }
      });
    }
    const entry: Scheduled = {
      key, machineId, paneId, ...(questionAt === undefined ? {} : { questionAt }), silenced: false,
      cancel: () => { for (const cancel of cancels) cancel(); },
      cancelDeferrals: () => {
        deferralAllowed = false;
        for (const cancel of deferredCancels) cancel();
        deferredCancels.clear();
      },
    };
    waiting.set(key, entry);
    unsent.add(entry);
  }

  /** `timed`: a turn this change begins is timed from now; a first reading came after its turn began. `reported`: status without card-wait overlay, which long-turn duration is measured from. */
  async function statusChanged(paneId: string, status: AgentStatus, machineId: string, timed: boolean, reported: AgentStatus = status): Promise<void> {
    const key = paneStorageId(machineId, paneId);
    const previousReported = lastReported.get(key);
    lastReported.set(key, reported);
    let worked: number | null = null;
    if (previousReported !== reported) {
      if (timed && isAgentBusy(reported) && previousReported !== undefined && !isAgentBusy(previousReported)) {
        turnStart.set(key, now());
        turnWorked.delete(key);
      }
      if (!isAgentBusy(reported)) {
        const start = turnStart.get(key);
        worked = start === undefined ? null : now() - start;
        turnStart.delete(key);
        if (isAgentBusy(status)) turnWorked.set(key, worked);
        else turnWorked.delete(key);
      }
    } else if (!isAgentBusy(reported)) {
      worked = turnWorked.get(key) ?? null;
      if (!isAgentBusy(status)) turnWorked.delete(key);
    }
    const previous = lastStatus.get(key);
    lastStatus.set(key, status);
    if (previous === status) return;
    callOff(key);
    if (shouldNotifyStatus(previous, status)) alertFor(key, machineId, paneId, status, worked);
  }

  /** `worked`: how long the turn that ended took, where it is known */
  function alertFor(key: string, machineId: string, paneId: string, status: AgentStatus, worked: number | null): void {
    const presenceDeadline = performance.now() + FOCUSED_ALERT_WAIT_MS;
    if (muted(machineId, paneId)) return;
    const groups = new Map<number, PushSubscriptionRecord[]>();
    for (const subscription of store().values()) {
      const prefs = subscription.alerts ?? DEFAULT_ALERTS;
      if (!alertPcAllowed(prefs, ...pcKeys(machineId))) continue;
      const delay = delayFor(prefs, status, worked);
      if (delay !== null) groups.set(delay, [...(groups.get(delay) ?? []), subscription]);
    }
    const hookPrefs = options.webhook?.prefs() ?? null;
    const hookDelay = hookPrefs === null ? null : delayFor(hookPrefs, status, worked);
    if (hookDelay !== null && !groups.has(hookDelay)) groups.set(hookDelay, []);
    if (groups.size === 0) return;
    // the destination the alert arose for: one set before the timer fires was not there to be told
    const hookAt = options.webhook?.generation();
    const statusAt = changes.get(key);
    schedule(key, machineId, paneId, groups, async (to, silenced, delay, pane, ignorePresence) => {
      if (muted(machineId, pane.paneId) || (ignorePresence && changes.get(pane.key) !== statusAt)) return;
      // only this PC's prompts are read here, and only a question's alert carries buttons
      const reading = status === "blocked" && machineId === "local" ? readActions(pane.paneId) : Promise.resolve(null);
      const [{ title, agentKind }, answer] = await Promise.all([lookUp(pane, machineId), reading]);
      if (silenced() || muted(machineId, pane.paneId)) return;
      // a question whose pane changed while its prompt was read: the next asking's alert, under the same tag, holds what
      // the pane asks now, and this one's buttons must not replace it. A finish already under way still goes out
      if ((status === "blocked" || ignorePresence) && changes.get(pane.key) !== statusAt) return;
      if (!ignorePresence && options.inUse?.()) return "defer";
      const kind: AlertKind = status === "blocked" ? blockedAlertKind(agentKind) : "done";
      // a device that dropped out meanwhile is not written to, nor one that does not want this kind
      const live = to.flatMap((subscription) => {
        const current = store().get(subscription.endpoint);
        return current && current.device_id === subscription.device_id && wants(current, kind, machineId) ? [current] : [];
      });
      const hook = delay === hookDelay && options.webhook?.wants(kind) === true;
      if (live.length === 0 && !hook) return;
      pane.sent = true;
      const message = statusMessage(pane.paneId, title, status, kind);
      if (hook) tellWebhook(pane.key, machineId, pane.paneId, message, hookAt, ignorePresence ? statusAt : undefined);
      if (live.length === 0) return;
      const alert: PushPayload = { ...message, ...where(pane.key, machineId), tag: paneNotificationTag(pane.paneId, machineId) };
      const urgency = status === "blocked" ? "high" : "normal";
      const answering = answer === null ? [] : live.filter((subscription) => options.canAnswer?.(subscription.device_id) ?? true);
      await Promise.all([
        // the buttons go with what they answer: a bare "Yes" under "waiting for your input" says nothing of what it allows
        broadcast({ ...alert, ...(answer === null ? {} : { body: answer.body, prompt_id: answer.promptId, actions: answer.actions }) }, urgency, answering, true),
        broadcast(alert, urgency, live.filter((subscription) => !answering.includes(subscription)), true),
      ]);
    }, status === "blocked" ? statusAt : undefined, presenceDeadline);
  }

  return {
    publicKey: () => keys().publicKey,
    parse: (value) => parseSubscription(value, options),

    subscribe(subscription, alerts, deviceId, browserKeys = [], replaces) {
      const previous = store().get(subscription.endpoint);
      // only a record of the caller's own is taken over: an endpoint names a browser and proves no owner
      const named = replaces === undefined || replaces === subscription.endpoint ? undefined : store().get(replaces);
      const replaced = named?.device_id === deviceId ? named : undefined;
      const kept = alerts ?? previous?.alerts ?? replaced?.alerts;
      // one endpoint is one browser: a re-registration adds the keys it carries (a browser that lost its
      // key cookie is issued a new one) to those it was registered with, the newest kept within the limit
      const merged = [...new Set([...(replaced?.browser_keys ?? []), ...(previous?.browser_keys ?? []), ...browserKeys])].slice(-8);
      const browser = merged.length > 0 ? merged : undefined;
      const next = new Map(store());
      if (replaced) next.delete(replaced.endpoint);
      next.set(subscription.endpoint, { ...subscription, ...(kept === undefined ? {} : { alerts: kept }),
        ...(deviceId === undefined ? {} : { device_id: deviceId }),
        ...(browser === undefined ? {} : { browser_keys: browser }) });
      if (retiredUnwritten) persistRetired();
      persist(next);
      // the record of the subscription this replaces (another owner, other keys) is not the new one's
      const identity = identityOf({ ...subscription, device_id: deviceId });
      const replacedHash = replaced ? endpointHash(replaced.endpoint) : null;
      forgetDeliveries((record) => record.hash !== identity.hash ? record.hash !== replacedHash : (identity.owner !== undefined && record.owner === identity.owner && record.keys === identity.keys));
    },

    revokeDevice(id) {
      persist(without((_, subscription) => subscription.device_id === id || subscription.device_id === undefined) ?? new Map(store()));
      // the device's tombstones go with its history: the retired marks of the endpoints it owned
      const retired = retiredStore();
      let unmarked = false;
      for (const [hash, mark] of retired) {
        if (mark.owner !== id) continue;
        retired.delete(hash);
        unmarked = true;
      }
      // a write that fails must not keep the device's history: the next write that succeeds drops its marks from disk
      if (unmarked) rewriteRetired();
      forgetDeliveries((record) => record.owner !== id);
    },

    unsubscribe(endpoint) {
      const next = without((key) => key === endpoint);
      if (next) persist(next);
      else if (stale) persist(new Map(store()));
      const hash = endpointHash(endpoint);
      // an explicit goodbye takes the endpoint's history with it, but never its retired mark: this route proves
      // neither owner nor keys, and a mark it cleared would let anyone register a retired endpoint again with
      // keys of their own (#1038). The mark goes only with its owner's revocation
      forgetDeliveries((record) => record.hash !== hash);
    },

    status(subscription, owner) {
      // the open LAN and a subscription from before owners prove nothing
      if (owner === undefined) return null;
      const hash = endpointHash(subscription.endpoint);
      const proof = keyFingerprint(subscription.keys);
      const current = store().get(subscription.endpoint);
      const record = deliveryStore().get(hash);
      const mine = record !== undefined && record.owner === owner && record.keys === proof ? record : null;
      if (current) {
        if (current.device_id !== owner || keyFingerprint(current.keys) !== proof) return null;
        return { registered: true, last_success_at: iso(mine?.success_at ?? null), last_failure_at: iso(mine?.failure_at ?? null), last_failure: mine?.failure ?? null };
      }
      if (!mine) return null;
      return { registered: false, last_success_at: iso(mine.success_at), last_failure_at: iso(mine.failure_at), last_failure: mine.failure };
    },

    retired: isRetired,

    async sendTest(endpoint) {
      const subscription = store().get(endpoint);
      if (!subscription) return null;
      return deliver(subscription, { pane_id: null, title: "Ovis", body: "Alerts are on for this device", tag: "herdr-test" }, "normal");
    },

    async devicePaired(event, origin = []) {
      // its own tag per enrollment: a second delivery of the same event replaces the first instead of adding to it
      const others = [...store().values()].filter((subscription) => subscription.device_id !== event.device_id
        && !(subscription.browser_keys ?? []).some((key) => origin.includes(key)));
      await broadcast({ pane_id: null, title: "Ovis", body: `New device paired: ${event.label}`, tag: `herdr-device-paired-${event.event_id}` }, "high", others);
    },

    seed(panes, machineId = "local", machineName, serverId, seedOptions) {
      if (machineName) pcNames.set(machineId, machineName);
      if (serverId) pcIds.set(machineId, serverId);
      for (const pane of panes) {
        const key = paneStorageId(machineId, pane.pane_id);
        const window = paneWindowName(pane, seedOptions?.tabs ?? []);
        // the window goes with the pane's own name, so a pane named as its window says it once after the PC's name
        titles.set(key, `${machineName ? machineName + " · " : ""}${withWindowName(pushPaneTitle(pane), window)}`);
        if (window !== null) windows.set(key, window); else windows.delete(key);
        workspaces.set(key, pane.workspace_id);
        if (pane.agent_kind) kinds.set(key, pane.agent_kind); else kinds.delete(key);
        if (!lastStatus.has(key)) lastStatus.set(key, pane.agent_status);
        if (!lastReported.has(key)) lastReported.set(key, seedOptions?.reported?.get(pane.pane_id) ?? pane.agent_status);
      }
      if (!seedOptions?.reconcileDeferrals) return;
      const statuses = new Map(panes.map((pane) => [pane.pane_id, pane.agent_status]));
      const stale = (paneId: string, question: boolean): boolean => {
        const status = statuses.get(paneId);
        return question ? status !== "blocked" : !isAgentAtRest(status);
      };
      // Snapshots can race a status frame not yet delivered. Don't take its place as the baseline
      // or it could hide the ordinary alert; only disarm the long fallback for an older change.
      for (const entry of unsent) {
        if (entry.machineId === machineId && stale(entry.paneId, entry.questionAt !== undefined)) entry.cancelDeferrals();
      }
      for (const [key, pane] of hooked) {
        if (pane.machineId !== machineId || pane.deferredKind === undefined || !stale(pane.paneId, pane.deferredKind !== "done")) continue;
        bump(key);
        hooked.delete(key);
      }
    },

    assume(paneId, status, machineId = "local") {
      const key = paneStorageId(machineId, paneId);
      if (!lastStatus.has(key)) lastStatus.set(key, status);
      if (!lastReported.has(key)) lastReported.set(key, status);
    },

    resync(panes, newer, machineId = "local", reported) {
      gone(panes, newer, machineId);
      for (const pane of panes) {
        if (newer.has(pane.pane_id)) continue;
        const key = paneStorageId(machineId, pane.pane_id);
        const reportedStatus = reported?.get(pane.pane_id) ?? pane.agent_status;
        const previousReported = lastReported.get(key);
        lastReported.set(key, reportedStatus);
        if (previousReported !== undefined && isAgentBusy(reportedStatus) !== isAgentBusy(previousReported)) {
          turnStart.delete(key);
          turnWorked.delete(key);
        }
        const previous = lastStatus.get(key);
        const status = pane.agent_status;
        if (previous === status) continue;
        // done and idle are both at rest: herdr reports a finish nobody has seen as idle. No
        // alert is called off for it, but it is what the next event is measured against
        if (previous !== undefined && !isAgentBusy(previous) && !isAgentBusy(status)) { lastStatus.set(key, status); continue; }
        lastStatus.set(key, status);
        if (previous === undefined) continue;
        callOff(key);
      }
    },

    gone(panes, newer, machineId = "local") {
      gone(panes, newer, machineId);
    },

    resetLocal() {
      for (const entry of unsent) if (entry.machineId === "local") { entry.silenced = true; entry.cancel(); }
      for (const store of [lastStatus, lastReported, titles, windows, workspaces, kinds, turnStart, turnWorked, waiting, changes, epochs, hooked]) {
        for (const key of store.keys()) if (!key.startsWith("remote:")) store.delete(key);
      }
    },

    closed(paneId, machineId = "local") {
      forget(paneStorageId(machineId, paneId));
    },

    toldQuestion(paneId, machineId = "local") {
      const key = paneStorageId(machineId, paneId);
      const question = currentQuestion(key);
      return lastStatus.get(key) === "blocked" && (question === undefined || question.sent === true);
    },

    newConversation({ terminal_title: _title, terminal_title_stripped: _stripped, ...pane }, machineId = "local") {
      const key = paneStorageId(machineId, pane.pane_id);
      const question = currentQuestion(key);
      if (lastStatus.get(key) === "blocked" && pane.agent_status !== "blocked") forget(key, true);
      else if (question && !question.sent) {
        // its words and buttons may have been read before this row: they are read again for the one the pane asks now
        callOff(key);
        alertFor(key, machineId, pane.pane_id, "blocked", null);
      }
      for (const entry of unsent) if (entry.key === key && entry.questionAt === undefined) entry.place = pushPaneTitle(pane);
    },

    movedQuestion(from, to, destinationNewer) {
      const before = paneStorageId("local", from);
      const after = paneStorageId("local", to);
      const question = currentQuestion(before);
      if (before === after || !question) return;
      const heard = changes.has(after);
      if (destinationNewer && !heard) return;
      // A first blocked reading is not a second alert. A destination that actually queued its
      // own question keeps it; an already resolved destination must not inherit the old one.
      if ((!heard || lastStatus.get(after) === "blocked") && !currentQuestion(after)) {
        carryQuestion(question, after, to);
      }
      forget(before);
    },

    moved(from, to, status, machineId = "local") {
      const before = paneStorageId(machineId, from);
      const after = paneStorageId(machineId, to);
      if (before === after || !lastStatus.has(before)) return;
      if (status === "working") {
        // Preserve ordinary finish delivery on a move, but the long presence fallback requires no follow-up.
        for (const entry of unsent) if (entry.key === before && entry.questionAt === undefined) entry.cancelDeferrals();
      }
      const destination = lastStatus.get(after);
      if (changes.has(after) && (lastStatus.get(before) === "blocked" || destination === "blocked")) {
        // A question already reported at the new ID takes precedence over the move payload.
        const question = currentQuestion(before);
        if (question && destination === "blocked" && !currentQuestion(after)) carryQuestion(question, after, to);
        for (const entry of unsent) {
          if (entry.key !== before || entry.questionAt !== undefined) continue;
          // An already-started finish still goes out. A timer must not replace the destination's question.
          if (waiting.get(before) === entry && waiting.has(after)) {
            entry.cancel();
            waiting.delete(before);
          }
          rekeyAlert(entry, after, to);
        }
        forget(before);
        return;
      }
      forget(after);
      for (const state of [lastStatus, lastReported, turnStart, turnWorked, changes, titles, windows, workspaces, kinds] as Map<string, unknown>[]) {
        if (!state.has(before)) continue;
        state.set(after, state.get(before));
        state.delete(before);
      }
      // its alert reads the pane it is for when it goes out: under way already, it goes out under the new ID too
      for (const entry of unsent) {
        if (entry.key === before) rekeyAlert(entry, after, to);
      }
      // The collector has already taken the move's working status as its baseline.
      if (status === "working" && lastStatus.get(after) === "blocked") {
        lastStatus.set(after, status);
        lastReported.set(after, status);
        bump(before); // A queued webhook still checks the old ID.
        callOff(after);
      }
    },

    firstStatus(paneId, created, status, machineId = "local", reported = status) {
      const key = paneStorageId(machineId, paneId);
      if (lastStatus.has(key) || (isAgentAtRest(created) && isAgentAtRest(status))) return Promise.resolve();
      lastStatus.set(key, created);
      lastReported.set(key, created);
      return statusChanged(paneId, status, machineId, false, reported);
    },

    onStatus(paneId, status, machineId = "local", reported = status) {
      return statusChanged(paneId, status, machineId, true, reported);
    },

    async onFailed(paneId, machineId = "local", failedBeforeQueuedTurn) {
      const key = paneStorageId(machineId, paneId);
      const at = lastStatus.get(key);
      if ((at === "working" && !failedBeforeQueuedTurn) || at === "blocked" || muted(machineId, paneId)) return;
      const to = [...store().values()].filter((subscription) => {
        const prefs = subscription.alerts ?? DEFAULT_ALERTS;
        return alertKindAllowed(prefs, "error") && alertPcAllowed(prefs, ...pcKeys(machineId));
      });
      const hooked = options.webhook?.wants("error") === true;
      if (to.length === 0 && !hooked) return;
      const hookAt = options.webhook?.generation();
      schedule(key, machineId, paneId, new Map([[timing.short, to]]), async (group, silenced, _delay, pane) => {
        if (options.inUse?.() || muted(machineId, pane.paneId)) return;
        const { title } = await lookUp(pane, machineId);
        if (options.inUse?.() || silenced() || muted(machineId, pane.paneId)) return;
        const live = group.flatMap((subscription) => {
          const current = store().get(subscription.endpoint);
          return current && current.device_id === subscription.device_id && wants(current, "error", machineId) ? [current] : [];
        });
        const hook = options.webhook?.wants("error") === true;
        if (live.length === 0 && !hook) return;
        const message = failedMessage(pane.paneId, title);
        if (hook) tellWebhook(pane.key, machineId, pane.paneId, message, hookAt);
        if (live.length === 0) return;
        await broadcast({ ...message, ...where(pane.key, machineId), tag: paneNotificationTag(pane.paneId, machineId) }, "normal", live, true);
      });
      // told while a queued turn already runs: that turn's next status must not call this failure's alert off (a pane
      // that is forgotten still silences it)
      if (failedBeforeQueuedTurn) waiting.delete(key);
    },

    async onEnded(paneId, machineId = "local") {
      const key = paneStorageId(machineId, paneId);
      callOff(key);
      changes.delete(key);
      turnStart.delete(key);
      turnWorked.delete(key);
      if (muted(machineId, paneId)) return;
      const to = [...store().values()].filter((subscription) => {
        const prefs = subscription.alerts ?? DEFAULT_ALERTS;
        return alertKindAllowed(prefs, "ended") && alertPcAllowed(prefs, ...pcKeys(machineId));
      });
      const hook = options.webhook?.wants("ended") === true;
      if ((to.length === 0 && !hook) || options.inUse?.()) return;
      // the pane may already be gone from herdr: the seeded title is what is left
      const message = endedMessage(paneId, titles.get(key) ?? paneId);
      if (hook) tellWebhook(key, machineId, paneId, message);
      if (to.length === 0) return;
      await broadcast({ ...message, ...where(key, machineId), tag: paneNotificationTag(paneId, machineId) }, "normal", to);
    },

    async onTerminalsLost(machineId = "local") {
      const to = [...store().values()].filter((subscription) => {
        const prefs = subscription.alerts ?? DEFAULT_ALERTS;
        return alertKindAllowed(prefs, "ended") && alertPcAllowed(prefs, ...pcKeys(machineId));
      });
      const hook = options.webhook?.wants("ended") === true;
      if ((to.length === 0 && !hook) || options.inUse?.()) return;
      const title = pcKeys(machineId)[0];
      if (hook) options.webhook!.send({ kind: "ended", title, body: TERMINALS_LOST_NOTIFICATION_BODY, ...(machineId === "local" ? {} : { machine_id: machineId }), current: () => options.inUse?.() !== true });
      if (to.length === 0) return;
      await broadcast({ ...(machineId === "local" ? {} : { machine_id: machineId }), pane_id: null, title, body: TERMINALS_LOST_NOTIFICATION_BODY, tag: pcNotificationTag(machineId), kind: "ended" }, "normal", to);
    },

    mutesChanged() {
      for (const [key, pane] of hooked) {
        if (!muted(pane.machineId, pane.paneId)) continue;
        bump(key);
        hooked.delete(key);
      }
      for (const entry of [...unsent]) {
        if (!muted(entry.machineId, entry.paneId)) continue;
        entry.silenced = true;
        entry.cancel();
        unsent.delete(entry);
        if (waiting.get(entry.key) === entry) waiting.delete(entry.key);
      }
    },

    async settled() {
      while (inFlight.size > 0) await Promise.all([...inFlight]);
    },
  };
}
