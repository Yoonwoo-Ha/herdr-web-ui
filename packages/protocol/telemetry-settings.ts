/**
 * Which settings people change, and whether they stay with them: the third anonymous count, beside the
 * install/update events and the daily messages (telemetry.ts). A PC counts the days Ovis was looked at with each setting
 * away from how it came (apps/host/services/telemetry-settings.ts) and, once a day has ended, sends where each one stands
 * (TelemetrySettingsUse, POST /v1/settings on the receiver).
 *
 * Which settings there are, and which words may be told of them, is written where they are counted: those of a device in
 * packages/wire/counted.ts, those that all devices of a PC share beside the count. Of nothing else a PC tells: never a text a person
 * typed, a name, a path, an account or a date a setting was changed on. A setting nobody changed is not sent; its absence says
 * that, for an install whose message has that kind of device and a `list` that knows the setting.
 *
 * The Worker imports this file, so an edit here needs its deploy before the release (scripts/release-guards.ts). It holds
 * how a message is made and no list, so a setting that comes or goes needs none.
 */

/** How a setting and a word of one are written: the receiver takes no other. */
const SETTING = /^[a-z][A-Za-z0-9]{1,47}$/, WORD = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/;

/** A phone or tablet, or a computer: the two are told apart, since a setting may be used on one and never on the other. */
export const TELEMETRY_DEVICE_KINDS = ["phone", "computer"] as const;
export type TelemetryDeviceKind = typeof TELEMETRY_DEVICE_KINDS[number];

/**
 * Where a changed setting stands on one kind of device:
 *  - tried: changed, and back at the default before Ovis was looked at with it on TRIED_DAYS days
 *  - gave_up: looked at with it on TRIED_DAYS days or more (or it was changed before counting began, so nobody knows on
 *    how many), and back at the default since
 *  - new: differs from the default, looked at with it on fewer than KEPT_DAYS days so far
 *  - kept: differs from the default, looked at with it on KEPT_DAYS days or more
 * The days are of the setting being away from its default, whichever value it had; the one it was changed on is the first.
 */
export const TELEMETRY_SETTING_STATES = ["kept", "new", "gave_up", "tried"] as const;
export type TelemetrySettingState = typeof TELEMETRY_SETTING_STATES[number];
/** two days can be one evening past midnight; a third is a return */
export const TRIED_DAYS = 3;
/** seven opened days take in a weekend for most people, so a working week and a free day were both lived with */
export const KEPT_DAYS = 7;

/** On how many days the app was opened on this kind of device since counting began: below 7 nothing there can be `kept` yet. */
export const TELEMETRY_OPENED_DAYS = ["under_3", "3_to_6", "7_or_more"] as const;
export type TelemetryOpenedDays = typeof TELEMETRY_OPENED_DAYS[number];
export function openedDays(days: number): TelemetryOpenedDays {
  return days < TRIED_DAYS ? "under_3" : days < KEPT_DAYS ? "3_to_6" : "7_or_more";
}

/** One kind of device's settings at the end of a day. */
export interface TelemetrySettingsSide {
  /** which list of settings (packages/wire/counted.ts LIST) the app these devices last used has: what they could have told of */
  list: number;
  opened: TelemetryOpenedDays;
  /** every setting changed since counting began; one that is not here was never changed */
  states: Record<string, TelemetrySettingState>;
  /** the fixed word of the value it has, or last had, for the settings that have words */
  values: Record<string, string>;
  /** those of `states` that already differed when their counting began: chosen earlier, or left over from an older default */
  before: string[];
}

/**
 * One install's settings at the end of one UTC day that has ended, exactly as sent to POST /v1/settings. The
 * receiver keeps the latest per install. A kind of device the app was not opened on in the last 30 days is null.
 * Several devices of a kind are one: a setting kept on any of them is `kept`, then `new`, `gave_up`, `tried`.
 */
export interface TelemetrySettingsUse {
  event: "settings";
  day: string;
  install_id: string;
  version: string;
  phone: TelemetrySettingsSide | null;
  computer: TelemetrySettingsSide | null;
}

/**
 * What a page tells its own PC, never the receiver, as somebody looks at it: every setting of the device that has not been
 * as it came for a minute, or since the page was opened, with its word or null. One that is absent is as it came.
 */
export interface TelemetrySettingsReading {
  /** the page's list; the PC takes a reading of its own only */
  list: number;
  /** a random key this browser made for the count, so two devices of one PC are not taken for one; it stays on the PC */
  device: string;
  kind: TelemetryDeviceKind;
  changed: Record<string, string | null>;
  /** the counting generation the page last heard (TelemetryStatus.counts_generation) */
  generation: number;
}

/** the most a settings message may be, larger than an event's limit: about 100 settings on two kinds of device */
export const MAX_SETTINGS_BYTES = 16 * 1024;

function plainRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null ? value as Record<string, unknown> : null;
}

export function isSettingsList(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 9999;
}

/** One kind of device as the receiver keeps it. What is no setting or no word is dropped and the rest kept; null when the shape is not one at all. */
export function telemetrySettingsSide(value: unknown): TelemetrySettingsSide | null {
  const record = plainRecord(value);
  if (!record || Object.keys(record).length !== 5) return null;
  const list = record["list"];
  const opened = TELEMETRY_OPENED_DAYS.find((range) => range === record["opened"]);
  const states = plainRecord(record["states"]);
  const values = plainRecord(record["values"]);
  const before = record["before"];
  if (!isSettingsList(list) || !opened || !states || !values || !Array.isArray(before)) return null;
  const clean: TelemetrySettingsSide = { list, opened, states: {}, values: {}, before: [] };
  for (const name of Object.keys(states).sort()) {
    const state = TELEMETRY_SETTING_STATES.find((known) => known === states[name]);
    if (!SETTING.test(name) || !state) continue;
    clean.states[name] = state;
    const word = values[name];
    if (typeof word === "string" && WORD.test(word)) clean.values[name] = word;
    if (before.includes(name)) clean.before.push(name);
  }
  return clean;
}
