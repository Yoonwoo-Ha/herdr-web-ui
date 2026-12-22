/**
 * Settings → Alerts → Also send to (packages/protocol/alert-webhook.ts): the pane alerts web push sends
 * (apps/host/services/notify/push.ts, which decides what and when) also go to one destination outside the app, in its
 * preset's format: an ntfy topic, a Slack or Discord webhook, a Telegram bot, or plain JSON.
 *
 * alert-webhook.json in the state dir holds the destination, owner-only like the push keys: its URL
 * or token is what posts into someone's chat. It is never answered back, only masked.
 *
 * A message names the PC, the pane and what happened, with a link to open the pane unless that is turned off; never what the
 * agent asked or answered, which would leave the PC for a third party.
 *
 * One post at a time. What comes while one is being sent or waits to be tried again waits too, one alert for each terminal
 * (alert-webhook-queue.ts), and then goes in as few messages as it fits in: the services limit how often they are written to
 * (Slack one message a second, a Telegram group twenty a minute). JSON is read by programs, so there each alert is a post of
 * its own. A post that fails on the network, a 429 or a 5xx is tried again after `retryDelays`, or later when the
 * service names a time; any other answer (a wrong URL, a revoked token) is not, and is kept as the last error.
 *
 * The words are in the language saved with the destination, but JSON's stay English for the programs that match them.
 */
import { createHash } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { ALERT_WEBHOOK_PRESETS, type AlertWebhookPreset, type AlertWebhookSave, type AlertWebhookView } from "../../../../packages/protocol/alert-webhook.ts";
import { alertBodyIn, type AlertKind, type AlertLanguage, type AlertPrefs, alertKindAllowed, DEFAULT_ALERTS, parseAlerts } from "../../../../packages/protocol/notify-policy.ts";
import { paneStorageId } from "../../../../packages/protocol/machines.ts";
import { isLoopbackHost } from "../access/access.ts";
import { badRequest, jsonResponse, setRequestRoute } from "../../platform/http.ts";
import { writePrivateState } from "../../platform/private-state.ts";
import { RELAY_ORIGIN } from "../../relay/clock.ts";
import { AlertQueue, type QueuedAlert } from "./alert-webhook-queue.ts";

const FILE = "alert-webhook.json";
const TIMEOUT_MS = 10_000;
const DEFAULT_RETRY_DELAYS = [5_000, 30_000, 120_000];
/** The longest a service's Retry-After is followed. */
const RETRY_AFTER_MAX_MS = 10 * 60_000;
/** A joined message's most bytes: within Discord's 2,000 characters, Telegram's 4,096 and ntfy's 4,096 bytes. */
const MESSAGE_MAX_BYTES = 1_900;
const URL_MAX = 2048;
const TELEGRAM_TOKEN = /^\d{3,20}:[A-Za-z0-9_-]{20,100}$/;
const TELEGRAM_CHAT = /^(?:-?\d{1,20}|@[A-Za-z0-9_]{4,64})$/;

interface StoredWebhook {
  preset: AlertWebhookPreset;
  /** the URL, or for Telegram the bot token */
  secret: string;
  chat_id?: string;
  alerts: AlertPrefs;
  /** written only when turned off: messages leave the pane link out */
  link?: false;
  link_base?: string;
  /** who saved it, as a push subscription's `device_id`: a device, null for a local/token sign-in, absent for the open LAN */
  owner?: string | null;
}

export interface WebhookAlert {
  kind: AlertKind;
  title: string;
  body: string;
  pc?: string;
  /** absent: an alert about the whole PC (every terminal lost its program at once), which names no pane */
  pane_id?: string;
  machine_id?: string;
  workspace_id?: string;
  current?: () => boolean;
  /** the destination's `generation()` when the alert arose: a destination set since is not told it */
  generation?: number;
  /** the destination took it */
  delivered?: () => void;
}

export type WebhookResult = { ok: true } | { ok: false; error: string; retry: boolean; retryAfterMs?: number };

export interface AlertWebhook {
  prefs(): AlertPrefs | null;
  wants(kind: AlertKind): boolean;
  generation(): number;
  /** names the destination after a restart too, without telling it; null where none is set */
  destination(): string | null;
  send(alert: WebhookAlert): void;
  test(): Promise<WebhookResult | null>;
  view(): AlertWebhookView;
  save(input: AlertWebhookSave, linkBase: string | undefined, owner?: string | null): AlertWebhookView;
  remove(): void;
  settled(): Promise<void>;
}

export interface AlertWebhookOptions {
  stateDir: string;
  now?: () => number;
  retryDelays?: readonly number[];
  telegramApi?: string;
  /** accept a plain-http loopback URL for every preset: only for the tests' fake destination */
  loopbackHttp?: boolean;
  /** whether whoever saved it may still hear alerts (push-payload.ts canDeliver): asked before each try */
  canDeliver?: (owner: string | null | undefined) => boolean;
}

export class WebhookInputError extends Error {}

function parseStored(value: unknown): StoredWebhook | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  const preset = record["preset"];
  const secret = record["secret"];
  if (typeof preset !== "string" || !(ALERT_WEBHOOK_PRESETS as readonly string[]).includes(preset) || typeof secret !== "string" || secret.length === 0) return null;
  return {
    preset: preset as AlertWebhookPreset,
    secret,
    ...(typeof record["chat_id"] === "string" ? { chat_id: record["chat_id"] } : {}),
    alerts: parseAlerts(record["alerts"]),
    ...(record["link"] === false ? { link: false as const } : {}),
    ...(typeof record["link_base"] === "string" ? { link_base: record["link_base"] } : {}),
    ...(typeof record["owner"] === "string" || record["owner"] === null ? { owner: record["owner"] as string | null } : {}),
  };
}

/** A destination URL: http(s), no credentials in it; Slack and Discord only ever give https. */
function checkUrl(preset: AlertWebhookPreset, value: unknown, loopbackHttp = false): string {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > URL_MAX) throw new WebhookInputError("a URL is required");
  let url: URL;
  try { url = new URL(value.trim()); } catch { throw new WebhookInputError("the URL does not parse"); }
  const https = url.protocol === "https:";
  const http = url.protocol === "http:" && (preset === "ntfy" || preset === "json" || loopbackHttp && isLoopbackHost(url.hostname));
  if (!https && !http) throw new WebhookInputError(preset === "slack" || preset === "discord" ? "the URL must start with https://" : "the URL must start with http:// or https://");
  if (url.username || url.password) throw new WebhookInputError("the URL must not carry a user name or password");
  url.hash = "";
  return url.href;
}

/** Which service it is, and nothing of the path or token, which is the secret (an ntfy topic is all of it). */
export function maskSecret(preset: AlertWebhookPreset, secret: string): string {
  if (preset === "telegram") return "…";
  try { return `${new URL(secret).host}/…`; } catch { return "…"; }
}

function reachable(base: string | undefined): boolean {
  if (base === undefined) return false;
  // URL writes an IPv4-mapped loopback in hex ([::ffff:7f00:1]), which isLoopbackHost does not read; an unspecified
  // address (0.0.0.0, [::]) names no PC either
  try { const host = new URL(base).host; return !isLoopbackHost(host) && !/^(?:\[::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}\]|0\.0\.0\.0|\[::\])(?::\d+)?$/i.test(host); } catch { return false; }
}

export function paneLink(base: string | undefined, alert: Pick<WebhookAlert, "pane_id" | "machine_id">): string | null {
  if (!base) return null;
  const url = new URL("/", base);
  if (alert.machine_id) url.searchParams.set("machine", alert.machine_id);
  if (alert.pane_id === undefined) return url.href;
  url.searchParams.set("pane", alert.pane_id);
  url.searchParams.set("view", "chat");
  return url.href;
}

export function alertText(alert: Pick<WebhookAlert, "title" | "body" | "pc">): string {
  return `${alert.pc ? `${alert.pc} · ` : ""}${alert.title}: ${alert.body}`;
}

interface Post { url: string; init: RequestInit }

const WORDS: Readonly<Record<AlertLanguage, { open: string; test: string }>> = {
  en: { open: "Open in Ovis", test: "Ovis: alerts reach this destination" },
  ko: { open: "Ovis에서 열기", test: "Ovis: 이 대상으로 알림이 옵니다" },
  ja: { open: "Ovis で開く", test: "Ovis: この送り先に通知が届きます" },
  zh: { open: "在 Ovis 中打开", test: "Ovis: 通知会发送到这里" },
};

/** The text of a message: each alert on a line, with its pane's link. A lone ntfy alert has its link in a field (buildPost). */
function messageText(stored: StoredWebhook, alerts: readonly WebhookAlert[]): string {
  const language = stored.alerts.language;
  return alerts.flatMap((alert) => {
    const text = alertText({ ...alert, body: alertBodyIn(alert.body, language) });
    const link = stored.preset === "ntfy" && alerts.length === 1 || stored.link === false ? null : paneLink(stored.link_base, alert);
    if (link === null) return [text];
    return [text, stored.preset === "slack" ? `<${link}|${WORDS[language ?? "en"].open}>` : link];
  }).join("\n");
}

/** Whether `alerts` go in one message. */
function fitsOneMessage(stored: StoredWebhook, alerts: readonly WebhookAlert[]): boolean {
  return alerts.length <= 1 || stored.preset !== "json" && Buffer.byteLength(messageText(stored, alerts)) <= MESSAGE_MAX_BYTES;
}

const isQuestion = (alert: WebhookAlert): boolean => alert.kind === "input" || alert.kind === "permission";

/** The post that tells `alerts`; the test message when there are none. */
export function buildPost(stored: StoredWebhook, alerts: readonly WebhookAlert[], telegramApi = "https://api.telegram.org"): Post {
  const [first] = alerts;
  const text = first ? messageText(stored, alerts) : WORDS[stored.alerts.language ?? "en"].test;
  const json = (body: unknown): RequestInit => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  switch (stored.preset) {
    case "ntfy": {
      // a message has one address to open: the pane's, or the app's own when it tells of several
      const link = first && stored.link !== false ? paneLink(stored.link_base, alerts.length === 1 ? first : {}) : null;
      return { url: stored.secret, init: { method: "POST", headers: {
        title: "Ovis",
        ...(link ? { click: link } : {}),
        ...(alerts.some(isQuestion) ? { priority: "high" } : {}),
      }, body: text } };
    }
    case "slack":
      return { url: stored.secret, init: json({ text }) };
    case "discord":
      return { url: stored.secret, init: json({ content: text, allowed_mentions: { parse: [] } }) };
    case "telegram":
      return { url: `${telegramApi}/bot${stored.secret}/sendMessage`, init: json({ chat_id: stored.chat_id, text, disable_web_page_preview: true }) };
    case "json": {
      if (!first) return { url: stored.secret, init: json({ type: "test", text: WORDS.en.test }) };
      const link = stored.link === false ? null : paneLink(stored.link_base, first);
      return { url: stored.secret, init: json({ type: "alert", kind: first.kind, text: alertText(first), title: first.title, body: first.body, ...(first.pc ? { pc: first.pc } : {}), ...(first.pane_id === undefined ? {} : { pane_id: first.pane_id }),
        ...(first.machine_id ? { machine_id: first.machine_id } : {}), ...(first.workspace_id ? { workspace_id: first.workspace_id } : {}), ...(link ? { url: link } : {}) }) };
    }
  }
}

/** How long a service that is busy or down asks to be left alone: its Retry-After, or in Telegram's answer `parameters.retry_after`. */
async function retryAfterMs(response: Response, preset: AlertWebhookPreset): Promise<number> {
  let seconds = Number.parseFloat(response.headers.get("retry-after") ?? "");
  if (preset === "telegram" && Number.isNaN(seconds)) {
    const answer = await response.json().catch(() => null) as { parameters?: { retry_after?: unknown } } | null;
    seconds = Number(answer?.parameters?.retry_after);
  }
  return seconds > 0 ? Math.min(seconds * 1000, RETRY_AFTER_MAX_MS) : 0;
}

export function createAlertWebhook(options: AlertWebhookOptions): AlertWebhook {
  const path = join(options.stateDir, FILE);
  const now = options.now ?? Date.now;
  const retryDelays = options.retryDelays ?? DEFAULT_RETRY_DELAYS;
  let stored: StoredWebhook | null | undefined;
  let lastSuccess: number | null = null;
  let lastFailure: number | null = null;
  let lastError: string | null = null;
  const queue = new AlertQueue<WebhookAlert & QueuedAlert>(retryDelays.length + 1);
  let running: Promise<void> | null = null;
  let draining = false;
  let testing: { at: number; result: Promise<WebhookResult | null> } | null = null;
  let wake: (() => void) | null = null;
  /** bumped by a save or removal: a post for the destination before it is not retried or recorded */
  let generation = 0;

  function current(): StoredWebhook | null {
    if (stored !== undefined) return stored;
    try {
      stored = parseStored(JSON.parse(readFileSync(path, "utf8")));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.error(`Cannot read ${path}; no alert webhook is used`);
      stored = null;
    }
    return stored;
  }

  async function post(target: StoredWebhook, alerts: readonly WebhookAlert[]): Promise<WebhookResult> {
    const { url, init } = buildPost(target, alerts, options.telegramApi);
    try {
      // a webhook answers, it never redirects: following one would post the alert somewhere else
      const response = await fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS) });
      const retry = response.status === 429 || response.status >= 500;
      const after = retry ? await retryAfterMs(response, target.preset) : 0;
      if (!response.bodyUsed) await response.body?.cancel().catch(() => {});
      if (response.ok) return { ok: true };
      return { ok: false, error: `HTTP ${response.status}`, retry, ...(after > 0 ? { retryAfterMs: after } : {}) };
    } catch {
      return { ok: false, error: "no response", retry: true };
    }
  }

  function record(result: WebhookResult): void {
    if (result.ok) { lastSuccess = now(); lastError = null; return; }
    lastFailure = now();
    lastError = result.error;
  }

  const wait = (ms: number): Promise<void> => new Promise((resolve) => {
    const timer = setTimeout(() => { wake = null; resolve(); }, ms);
    wake = () => { clearTimeout(timer); wake = null; resolve(); };
  });

  async function drain(): Promise<void> {
    try {
      /** posts that failed in a row */
      let failures = 0;
      let at = generation;
      while (queue.size > 0) {
        if (at !== generation) { at = generation; failures = 0; }
        const target = current();
        const heard = target !== null && options.canDeliver?.(target.owner) !== false;
        const alerts = queue.take((alert) => heard && alert.current?.() !== false && alertKindAllowed(target.alerts, alert.kind),
          (some) => target !== null && fitsOneMessage(target, some));
        if (target === null || alerts.length === 0) continue;
        const result = await post(target, alerts);
        if (result.ok) for (const alert of alerts) alert.delivered?.();
        if (at !== generation) continue;
        record(result);
        if (result.ok) { failures = 0; queue.sent(); continue; }
        const lost = queue.failed(result.retry);
        if (lost.length > 0) console.error(`alert webhook (${target.preset}) failed: ${result.error}`);
        if (!result.retry || queue.size === 0) continue;
        // fixed wait: the backoff before the destination is tried again
        await wait(Math.max(retryDelays[Math.min(failures, retryDelays.length - 1)] ?? 0, result.retryAfterMs ?? 0));
        failures += 1;
      }
    } finally {
      // with the loop, not a step later: an alert that came in between would wait for the next one
      draining = false;
    }
  }

  function start(): void {
    if (draining) return;
    draining = true;
    running = drain();
  }

  function view(): AlertWebhookView {
    const target = current();
    const iso = (at: number | null): string | null => at === null ? null : new Date(at).toISOString();
    return {
      configured: target !== null,
      preset: target?.preset ?? null,
      target: target ? maskSecret(target.preset, target.secret) : null,
      chat_id: target?.chat_id ?? null,
      alerts: target?.alerts ?? DEFAULT_ALERTS,
      link: target?.link !== false,
      reachable_link: reachable(target?.link_base),
      last_success_at: iso(lastSuccess),
      last_failure_at: iso(lastFailure),
      last_error: lastError,
    };
  }

  function forgetOutcome(): void {
    generation += 1;
    wake?.();
    queue.clear();
    lastSuccess = null;
    lastFailure = null;
    lastError = null;
  }

  return {
    prefs: () => current()?.alerts ?? null,
    wants(kind) {
      const prefs = current()?.alerts;
      return prefs !== undefined && alertKindAllowed(prefs, kind);
    },
    generation: () => generation,
    destination() {
      const target = current();
      return target && createHash("sha256").update(JSON.stringify([target.preset, target.secret, target.chat_id ?? null])).digest("hex");
    },
    send(alert) {
      if (current() === null || alert.generation !== undefined && alert.generation !== generation) return;
      const dropped = queue.add({ ...alert, key: paneStorageId(alert.machine_id ?? "local", alert.pane_id ?? ""), question: isQuestion(alert) });
      if (dropped !== null) console.error("alert webhook: too many alerts wait for the destination, the oldest finish was dropped");
      start();
    },
    test() {
      if (testing !== null && testing.at === generation) return testing.result;
      const at = generation;
      const run = (async () => {
        const target = current();
        if (target === null) return null;
        const result = await post(target, []);
        if (at === generation) record(result);
        return result;
      })().finally(() => { if (testing?.at === at) testing = null; });
      testing = { at, result: run };
      return run;
    },
    view,
    save(input, linkBase, owner) {
      if (!(ALERT_WEBHOOK_PRESETS as readonly string[]).includes(input.preset)) throw new WebhookInputError("unknown destination");
      const before = current();
      const same = before?.preset === input.preset ? before : null;
      let secret: string;
      let chatId: string | undefined;
      if (input.preset === "telegram") {
        const token = input.token?.trim();
        if (token !== undefined && token !== "" && !TELEGRAM_TOKEN.test(token)) throw new WebhookInputError("the bot token looks like 123456:ABC…");
        secret = token || same?.secret || "";
        if (!secret) throw new WebhookInputError("a bot token is required");
        chatId = input.chat_id?.trim() || same?.chat_id;
        if (!chatId || !TELEGRAM_CHAT.test(chatId)) throw new WebhookInputError("a chat id is a number or an @channel name");
      } else {
        const typed = input.url !== undefined && input.url.trim() !== "";
        secret = typed || !same ? checkUrl(input.preset, input.url, options.loopbackHttp) : same.secret;
      }
      let base = same?.link_base ?? before?.link_base;
      // a relay request names no address the app opens at (relay/clock.ts RELAY_ORIGIN), and this PC's own loopback
      // address opens nothing on a phone: a saved base another device can reach stays
      if (linkBase && linkBase !== RELAY_ORIGIN) {
        try {
          const origin = new URL(linkBase).origin;
          if (reachable(origin) || !reachable(base)) base = origin;
        } catch {}
      }
      const saved: StoredWebhook = {
        preset: input.preset, secret, ...(chatId ? { chat_id: chatId } : {}),
        alerts: input.alerts === undefined ? same?.alerts ?? DEFAULT_ALERTS : parseAlerts(input.alerts),
        ...((input.link ?? same?.link) === false ? { link: false as const } : {}),
        ...(base ? { link_base: base } : {}),
        ...(owner === undefined ? {} : { owner }),
      };
      writePrivateState(path, saved);
      const changed = before === null || before.preset !== saved.preset || before.secret !== saved.secret || before.chat_id !== saved.chat_id;
      stored = saved;
      if (changed) forgetOutcome();
      return view();
    },
    remove() {
      rmSync(path, { force: true });
      stored = null;
      forgetOutcome();
    },
    async settled() {
      while (draining) await running;
    },
  };
}

/** /api/alerts/webhook routes (packages/protocol/alert-webhook.ts). A watching device is refused every change before it gets here (dispatch.ts). */
export async function handleAlertWebhookRequest(request: Request, pathname: string, webhook: AlertWebhook, owner?: string | null): Promise<Response | null> {
  if (pathname !== "/api/alerts/webhook" && pathname !== "/api/alerts/webhook/test") return null;
  setRequestRoute(pathname);
  const route = `${request.method} ${pathname}`;
  const noStore = { "cache-control": "no-store" };
  if (route === "GET /api/alerts/webhook") return jsonResponse(webhook.view(), 200, noStore);
  if (route === "DELETE /api/alerts/webhook") { webhook.remove(); return new Response(null, { status: 204 }); }
  if (route === "POST /api/alerts/webhook/test") {
    const result = await webhook.test();
    if (result === null) return jsonResponse({ error: { code: "webhook_not_configured", message: "no destination is set" } }, 404);
    if (result.ok) return new Response(null, { status: 204 });
    return jsonResponse({ error: { code: "webhook_failed", message: `the destination answered: ${result.error}` } }, 502);
  }
  if (route !== "PUT /api/alerts/webhook") return badRequest("method_not_allowed", `${request.method} is not supported on ${pathname}`);
  let payload: unknown;
  try { payload = await request.json(); } catch { return badRequest("invalid_json", "request body must be JSON"); }
  const body = (typeof payload === "object" && payload !== null ? payload : {}) as Record<string, unknown>;
  const text = (key: string): string | undefined => typeof body[key] === "string" ? body[key] as string : undefined;
  try {
    const saved = webhook.save({
      preset: text("preset") as AlertWebhookPreset,
      ...(text("url") === undefined ? {} : { url: text("url")! }),
      ...(text("token") === undefined ? {} : { token: text("token")! }),
      ...(text("chat_id") === undefined ? {} : { chat_id: text("chat_id")! }),
      ...(body["alerts"] === undefined ? {} : { alerts: parseAlerts(body["alerts"]) }),
      ...(typeof body["link"] === "boolean" ? { link: body["link"] } : {}),
    }, request.headers.get("origin") ?? new URL(request.url).origin, owner);
    return jsonResponse(saved, 200, noStore);
  } catch (error) {
    if (error instanceof WebhookInputError) return badRequest("invalid_webhook", error.message);
    throw error;
  }
}
