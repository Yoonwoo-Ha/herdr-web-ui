/**
 * The receiver of herdr web ui's anonymous install and update counts and daily active messages
 * (server/telemetry.ts). A Cloudflare Worker over four D1 tables: /v1/events fills `events`, and
 * /v1/active fills `active`, one row per install and UTC day, which a later message that day
 * replaces (the harness kinds and the day's usage may grow). It never reads the visitor's address or any header
 * beyond the content type; of where a request came from it keeps the country Cloudflare names
 * and nothing finer. It keeps the day rather than the time, and stores each
 * (install, event, version) once, so a replayed event counts once. It stores only the app's
 * validated, allowlisted settings snapshot. /v1/counts fills `counts`, one row per install and
 * finished UTC day, kept as first received: the bucket of each thing used that day and what was shown, per
 * width of the screens of 0.6 and of the ones before and for what ran without a page. /v1/settings fills `setting_states`, one row per install, replaced
 * by each later day's: which settings were changed and whether they stayed so. Which names there are the app says, and it sends only those of its
 * own lists: what is not written as a name or a word is dropped here. Deploy: telemetry/README.md.
 */

import { ACTIVE_LATE_DAYS, COUNTS_LATE_DAYS, MAX_COUNTS_BYTES, telemetryHarnesses, telemetrySettings, telemetryUsage, telemetryWidthCounts, type TelemetryHarness, type TelemetryRuntime, type TelemetrySettings, type TelemetryUsage, type TelemetryWidthCounts } from "../../packages/protocol/telemetry.ts";
import { MAX_SETTINGS_BYTES, telemetrySettingsSide, type TelemetrySettingsSide } from "../../packages/protocol/telemetry-settings.ts";

/** the part of Cloudflare's D1 binding this Worker uses */
interface D1Statement { bind(...values: unknown[]): { run(): Promise<unknown> } }
export interface Env { DB: { prepare(query: string): D1Statement } }

export interface StoredEvent {
  day: string;
  event: "install" | "update";
  install_id: string;
  version: string;
  previous_version: string | null;
  os: string;
  arch: string;
  install_method: "plugin" | "managed" | "source";
  /** complete validated snapshot, or null when the sender has not provided one */
  settings: TelemetrySettings | null;
  /** the terminal runtime, from senders since it was added; null from older ones */
  runtime: TelemetryRuntime | null;
}

export interface StoredActive {
  /** the UTC day of the visit, as the message names it */
  day: string;
  install_id: string;
  version: string;
  os: string;
  arch: string;
  install_method: "plugin" | "managed" | "source";
  harnesses: TelemetryHarness[];
  /** the day's use, from senders since NOTICE_VERSION 5; null from older ones */
  usage: TelemetryUsage | null;
  /** the terminal runtime, from senders since it was added; null from older ones */
  runtime: TelemetryRuntime | null;
}

const MAX_BODY_BYTES = 8192;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** a release, or a prerelease of one (0.5.0-rc.1): the sender reports package.json's version as it is */
const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}(-[0-9a-z.]{1,24})?$/;
const WORD = /^[a-z0-9_]{1,16}$/;
const EVENTS = new Set(["install", "update"]);
const METHODS = new Set(["plugin", "managed", "source"]);
const RUNTIMES = new Set(["herdr", "herdr-core"]);

/** the sender's `runtime` when it has one: an older sender has none (null); anything else is not a message (undefined) */
function readRuntime(value: Record<string, unknown>): TelemetryRuntime | null | undefined {
  if (!Object.prototype.hasOwnProperty.call(value, "runtime")) return null;
  const runtime = value["runtime"];
  return typeof runtime === "string" && RUNTIMES.has(runtime) ? runtime as TelemetryRuntime : undefined;
}
/** ISO 3166-1 alpha-2 */
const COUNTRY = /^[A-Z]{2}$/;

/**
 * The country Cloudflare worked out for this request; null off Cloudflare or when it names none.
 * Its two non-countries are dropped too: XX (unknown), and T1, which would say the sender uses Tor.
 */
export function requestCountry(request: Request): string | null {
  const country = (request as { cf?: { country?: unknown } }).cf?.country;
  return typeof country === "string" && COUNTRY.test(country) && country !== "XX" ? country : null;
}

/** the event as it is stored, or null when the body is not one */
/** the fields an event has ever carried; `changed_settings` is what senders before 0.4.9 told and is not kept */
const EVENT_KEYS = new Set(["event", "install_id", "version", "previous_version", "os", "arch", "install_method", "settings", "changed_settings", "runtime"]);

export function readEvent(body: unknown, now: Date): StoredEvent | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
  const value = body as Record<string, unknown>;
  if (Object.keys(value).some((key) => !EVENT_KEYS.has(key))) return null;
  const { event, install_id, version, previous_version, os, arch, install_method } = value;
  if (typeof event !== "string" || !EVENTS.has(event)) return null;
  if (typeof install_id !== "string" || !UUID.test(install_id)) return null;
  if (typeof version !== "string" || !VERSION.test(version)) return null;
  if (previous_version !== null && (typeof previous_version !== "string" || !VERSION.test(previous_version))) return null;
  if (event === "install" && previous_version !== null) return null;
  if (typeof os !== "string" || !WORD.test(os) || typeof arch !== "string" || !WORD.test(arch)) return null;
  if (typeof install_method !== "string" || !METHODS.has(install_method)) return null;
  const hasSettings = Object.prototype.hasOwnProperty.call(value, "settings");
  const settingsValue = hasSettings ? value["settings"] : null;
  const settings = settingsValue === null ? null : telemetrySettings(settingsValue);
  if (hasSettings && settingsValue !== null && settings === null) return null;
  const runtime = readRuntime(value);
  if (runtime === undefined) return null;
  return {
    day: now.toISOString().slice(0, 10),
    event: event as StoredEvent["event"], install_id, version, previous_version, os, arch,
    install_method: install_method as StoredEvent["install_method"],
    settings,
    runtime,
  };
}

const ACTIVE_KEYS = ["event", "day", "install_id", "version", "os", "arch", "install_method", "harnesses"];
/** a sender since NOTICE_VERSION 5 adds `usage`, and a later one `runtime`; an older one keeps sending the keys above alone */
const ACTIVE_KEY_SETS = [ACTIVE_KEYS, [...ACTIVE_KEYS, "usage"], [...ACTIVE_KEYS, "usage", "runtime"]];
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

/** the active message as it is stored, or null when the body is not one, or names a day outside [today - ACTIVE_LATE_DAYS, today] */
export function readActive(body: unknown, now: Date): StoredActive | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
  const value = body as Record<string, unknown>;
  const keys = Object.keys(value);
  const expected = ACTIVE_KEY_SETS.find((set) => set.length === keys.length);
  if (!expected || expected.some((key) => !Object.prototype.hasOwnProperty.call(value, key))) return null;
  const { event, install_id, version, os, arch, install_method } = value;
  if (event !== "active") return null;
  const day = recentDay(value["day"], now, ACTIVE_LATE_DAYS);
  if (day === null) return null;
  if (typeof install_id !== "string" || !UUID.test(install_id)) return null;
  if (typeof version !== "string" || !VERSION.test(version)) return null;
  if (typeof os !== "string" || !WORD.test(os) || typeof arch !== "string" || !WORD.test(arch)) return null;
  if (typeof install_method !== "string" || !METHODS.has(install_method)) return null;
  const harnesses = telemetryHarnesses(value["harnesses"]);
  if (!harnesses) return null;
  const usage = expected.includes("usage") ? telemetryUsage(value["usage"]) : null;
  if (expected.includes("usage") && usage === null) return null;
  const runtime = readRuntime(value);
  if (runtime === undefined) return null;
  return { day, install_id, version, os, arch, install_method: install_method as StoredActive["install_method"], harnesses, usage, runtime };
}

export interface StoredCounts {
  /** the UTC day the counts are of, which had ended when they were sent */
  day: string;
  install_id: string;
  /** the app's version that day */
  version: string;
  narrow: TelemetryWidthCounts | null;
  wide: TelemetryWidthCounts | null;
  /** what ran without a page, from senders since it was added; null from older ones, which counted fewer features too */
  host: TelemetryWidthCounts | null;
  /** of the screens of 0.6, null where they were not opened and from older senders */
  next_narrow: TelemetryWidthCounts | null;
  next_wide: TelemetryWidthCounts | null;
}

const COUNTS_KEYS = ["event", "day", "install_id", "version", "narrow", "wide"];
const NEXT_KEYS = ["next_narrow", "next_wide"];
/** a sender of 0.6 on adds `host` and the sides of its screens; an older one keeps sending the keys above alone, and of the day an install was updated only what is known goes */
const COUNTS_KEY_SETS = [COUNTS_KEYS, [...COUNTS_KEYS, "host"], [...COUNTS_KEYS, "host", ...NEXT_KEYS], [...COUNTS_KEYS, ...NEXT_KEYS]];

/**
 * A valid UTC date YYYY-MM-DD within [today - `late` days, today] at `now`, else null; with `ended`, today
 * is refused too: a day not over yet would be counted only in part
 */
function recentDay(value: unknown, now: Date, late: number, ended = false): string | null {
  if (typeof value !== "string" || !DAY.test(value)) return null;
  const date = new Date(value + "T00:00:00Z");
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) return null;
  const today = now.toISOString().slice(0, 10);
  const earliest = new Date(now.getTime() - late * DAY_MS).toISOString().slice(0, 10);
  return value < earliest || value > today || (ended && value === today) ? null : value;
}

/**
 * The counts message as it is stored, or null when the body is not one or names a day outside
 * [today - COUNTS_LATE_DAYS, today). The receiver's own today is refused: the first message for a day stands,
 * so one sent before the day ended (a sender's clock ahead) would keep a part of it; refused, the sender keeps
 * the day and sends it again later. Within a side, what is no name and no bucket is dropped and the rest kept.
 */
export function readCounts(body: unknown, now: Date): StoredCounts | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
  const value = body as Record<string, unknown>;
  const keys = Object.keys(value);
  const expected = COUNTS_KEY_SETS.find((set) => set.length === keys.length && set.every((key) => Object.prototype.hasOwnProperty.call(value, key)));
  if (!expected) return null;
  if (value["event"] !== "counts") return null;
  const day = recentDay(value["day"], now, COUNTS_LATE_DAYS, true);
  if (day === null) return null;
  const { install_id, version } = value;
  if (typeof install_id !== "string" || !UUID.test(install_id)) return null;
  if (typeof version !== "string" || !VERSION.test(version)) return null;
  const width = (raw: unknown): TelemetryWidthCounts | null | undefined => raw === null ? null : telemetryWidthCounts(raw) ?? undefined;
  const narrow = width(value["narrow"]);
  const wide = width(value["wide"]);
  const host = expected.includes("host") ? telemetryWidthCounts(value["host"]) : null;
  const [next_narrow, next_wide] = expected.includes("next_narrow") ? [width(value["next_narrow"]), width(value["next_wide"])] : [null, null];
  if (narrow === undefined || wide === undefined || next_narrow === undefined || next_wide === undefined || (expected.includes("host") && host === null)) return null;
  return { day, install_id, version, narrow, wide, host, next_narrow, next_wide };
}

export interface StoredSettings {
  /** the UTC day whose end the settings stood at */
  day: string;
  install_id: string;
  version: string;
  phone: TelemetrySettingsSide | null;
  computer: TelemetrySettingsSide | null;
}

const SETTINGS_KEYS = ["event", "day", "install_id", "version", "phone", "computer"];

/**
 * The settings message as it is stored, or null when the body is not one or names a day outside [today - COUNTS_LATE_DAYS,
 * today), as for the counts. Within a kind of device, what is no setting, no state and no word is dropped and the rest kept.
 */
export function readSettingsUse(body: unknown, now: Date): StoredSettings | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
  const value = body as Record<string, unknown>;
  const keys = Object.keys(value);
  if (keys.length !== SETTINGS_KEYS.length || SETTINGS_KEYS.some((key) => !Object.prototype.hasOwnProperty.call(value, key))) return null;
  if (value["event"] !== "settings") return null;
  const day = recentDay(value["day"], now, COUNTS_LATE_DAYS, true);
  if (day === null) return null;
  const { install_id, version } = value;
  if (typeof install_id !== "string" || !UUID.test(install_id)) return null;
  if (typeof version !== "string" || !VERSION.test(version)) return null;
  const side = (raw: unknown): TelemetrySettingsSide | null | undefined => raw === null ? null : telemetrySettingsSide(raw) ?? undefined;
  const phone = side(value["phone"]);
  const computer = side(value["computer"]);
  if (phone === undefined || computer === undefined || (phone === null && computer === null)) return null;
  return { day, install_id, version, phone, computer };
}

/** the body as text, or null as soon as it passes `limit` (without waiting for the rest) */
async function readBody(request: Request, limit: number): Promise<string | null> {
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) { void reader.cancel().catch(() => undefined); return null; }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return new TextDecoder().decode(bytes);
}

/** the parsed JSON body of a POST, or the response refusing it */
async function readJson(request: Request, limit: number): Promise<{ body: unknown } | Response> {
  if (request.method !== "POST") return new Response(null, { status: 405, headers: { allow: "POST" } });
  if (!request.headers.get("content-type")?.startsWith("application/json")) return new Response(null, { status: 415 });
  const text = await readBody(request, limit);
  if (text === null) return new Response(null, { status: 413 });
  try { return { body: JSON.parse(text) as unknown }; } catch { return new Response(null, { status: 400 }); }
}

export async function handle(request: Request, env: Env, now = new Date()): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname !== "/v1/events" && url.pathname !== "/v1/active" && url.pathname !== "/v1/counts" && url.pathname !== "/v1/settings") return new Response(null, { status: 404 });
  const parsed = await readJson(request, url.pathname === "/v1/settings" ? MAX_SETTINGS_BYTES : url.pathname === "/v1/counts" ? MAX_COUNTS_BYTES : MAX_BODY_BYTES);
  if (parsed instanceof Response) return parsed;
  const { body } = parsed;
  if (url.pathname === "/v1/counts") {
    const counts = readCounts(body, now);
    if (!counts) return new Response(null, { status: 400 });
    // sent once a day has ended: a replay (an answer that was lost) is the same day, and the first one stands. No country:
    // the day's active row has it
    const json = (side: TelemetryWidthCounts | null) => side === null ? null : JSON.stringify(side);
    await env.DB.prepare(
      "INSERT OR IGNORE INTO counts (day, install_id, version, narrow, wide, host, next_narrow, next_wide) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    ).bind(counts.day, counts.install_id, counts.version, json(counts.narrow), json(counts.wide), json(counts.host), json(counts.next_narrow), json(counts.next_wide)).run();
    return new Response(null, { status: 204 });
  }
  if (url.pathname === "/v1/settings") {
    const settings = readSettingsUse(body, now);
    if (!settings) return new Response(null, { status: 400 });
    const json = (side: TelemetrySettingsSide | null) => side === null ? null : JSON.stringify(side);
    await env.DB.prepare(
      // one row per install: where its settings stand now. A message of an earlier day that arrives late changes nothing
      "INSERT INTO setting_states (install_id, day, version, phone, computer) VALUES (?, ?, ?, ?, ?) ON CONFLICT (install_id) DO UPDATE SET day = excluded.day, version = excluded.version, phone = excluded.phone, computer = excluded.computer WHERE excluded.day >= setting_states.day",
    ).bind(settings.install_id, settings.day, settings.version, json(settings.phone), json(settings.computer)).run();
    return new Response(null, { status: 204 });
  }
  if (url.pathname === "/v1/active") {
    const active = readActive(body, now);
    if (!active) return new Response(null, { status: 400 });
    await env.DB.prepare(
      // a later message that day replaces the usage too; one from an older sender (no usage) leaves it
      "INSERT INTO active (day, install_id, version, os, arch, install_method, country, harnesses, usage, runtime) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (day, install_id) DO UPDATE SET version = excluded.version, os = excluded.os, arch = excluded.arch, install_method = excluded.install_method, country = COALESCE(excluded.country, active.country), harnesses = excluded.harnesses, usage = COALESCE(excluded.usage, active.usage), runtime = COALESCE(excluded.runtime, active.runtime)",
    ).bind(active.day, active.install_id, active.version, active.os, active.arch, active.install_method, requestCountry(request), JSON.stringify(active.harnesses), active.usage === null ? null : JSON.stringify(active.usage), active.runtime).run();
    return new Response(null, { status: 204 });
  }
  const stored = readEvent(body, now);
  if (!stored) return new Response(null, { status: 400 });
  const settings = stored.settings === null ? null : JSON.stringify(stored.settings);
  await env.DB.prepare(
    "INSERT OR IGNORE INTO events (day, event, install_id, version, previous_version, os, arch, install_method, runtime, country, settings) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  ).bind(stored.day, stored.event, stored.install_id, stored.version, stored.previous_version, stored.os, stored.arch, stored.install_method, stored.runtime, requestCountry(request), settings).run();
  return new Response(null, { status: 204 });
}

export default { fetch: (request: Request, env: Env) => handle(request, env) };
