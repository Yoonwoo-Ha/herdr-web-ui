/**
 * The PC's own record of which settings its browsers have changed and on how many days Ovis was looked at with each
 * (packages/protocol/telemetry-settings.ts), kept in telemetry.json beside the other counts. Telemetry (telemetry.ts) owns
 * the file, its lock and the sending; what is here only adds a page's reading, with the settings that this PC keeps for all devices, and says where each stands.
 *
 * A setting of the device is counted per device, one that all of them share once per kind of
 * device: it is one choice, but whether it is lived with on a phone is asked apart from the computer. Nothing here is an
 * exact count past KEPT_DAYS, and no day but the last one is kept.
 */
import type { SharedPreferences, SharedSettingKey } from "../../../packages/protocol/preferences.ts";
import { TELEMETRY_THEME_IDS } from "../../../packages/protocol/telemetry.ts";
import {
  isSettingsList, KEPT_DAYS, openedDays, TELEMETRY_DEVICE_KINDS, TELEMETRY_SETTING_STATES, telemetrySettingsSide, TRIED_DAYS,
  type TelemetryDeviceKind, type TelemetrySettingsReading, type TelemetrySettingsSide, type TelemetrySettingsUse, type TelemetrySettingState,
} from "../../../packages/protocol/telemetry-settings.ts";
import { SETTINGS, type Setting } from "../../../packages/wire/counted.ts";
import { isJsonObject } from "../platform/http.ts";

/** a device not looked at for this long no longer speaks for its kind, and one not heard from either is forgotten */
const DEVICE_DAYS = 30;
/** a private window makes a new device each time: past this many, the one unseen the longest goes */
const MAX_DEVICES = 32;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Not counted: what only the screens before 0.6 had, and what was locked, pinned or put in a group, which is counted as it is done. */
type NotCounted = "palette" | "agentOrder" | "lockedAgents" | "pinnedTabs" | "agentGroupOf";
const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
/** The settings that every device of a PC shares: they are kept there, and it tells of them itself. Each with the words that may be told of it, as a device's have them (SETTINGS). */
const SHARED = {
  markdownStyle: ["tinted", "colorful", "plain"], sidebarRows: ["two"], agentMarks: ["mono"], autoSendQueued: [], autoTabNames: [],
  theme: ["dark", "light"], darkTheme: TELEMETRY_THEME_IDS, lightTheme: TELEMETRY_THEME_IDS, customThemes: [], language: ["en", "ko", "ja", "zh"],
  autoWorktreeNames: [], agentLocks: [], agentNamedGroups: [], agentGroupNames: [], opencodeParentEnds: [], ompHeldFiles: [],
  showThinking: [], showQuickReplies: [], quickReplies: [],
  showUsage: [], usageCount: [], usageGlance: [], usageSort: ["remaining", "used"], usageSource: ["this_pc", "one_pc"], usageOrder: [], usageHidden: [], goOnAfterLimit: [], showPullRequests: [],
  claudeLaunchMode: ["acceptEdits", "auto", "plan", "dontAsk", "bypassPermissions"], codexLaunchMode: ["readOnly", "auto", "fullAccess"], piApprovals: [], agentPermissions: [], skipPermissionsInTerminals: [],
  claudeLaunchModel: [], claudeLaunchEffort: EFFORTS, codexLaunchModel: [], codexLaunchEffort: [...EFFORTS, "ultra"], agentModels: [], pressLastMyself: [],
  restoreLostScreen: [], keepAwake: [], keepAwakeOnBattery: [],
} as const satisfies Record<Exclude<SharedSettingKey, NotCounted>, readonly string[]>;
type SharedSetting = keyof typeof SHARED;
export type CountedSetting = Setting | SharedSetting;
export const COUNTED_SETTINGS: Readonly<Record<CountedSetting, readonly string[]>> = { ...SETTINGS, ...SHARED };
export const SETTING_NAMES = Object.keys(COUNTED_SETTINGS).sort() as CountedSetting[];
const isCounted = (name: string): name is CountedSetting => Object.hasOwn(COUNTED_SETTINGS, name);
export const isSharedSetting = (name: string): name is SharedSetting => Object.hasOwn(SHARED, name);
/** `word` where it is one of the setting's fixed words. */
const knownWord = (name: CountedSetting, word: unknown): string | null => typeof word === "string" && COUNTED_SETTINGS[name].includes(word) ? word : null;

/**
 * The first list (packages/wire/counted.ts LIST) that counts a setting as it is meant now, where that is not the first of all. A
 * new setting, or one whose default changed or whose words now mean something else, takes the next list: what an older app says
 * of it is not mixed with what this one says, and a difference found on the first day of the new list is not taken for a
 * choice made that day. A word more (a new theme) needs none.
 */
const SINCE: Partial<Record<CountedSetting, number>> = {
  markdownStyle: 2, sidebarRows: 2, agentMarks: 2, autoSendQueued: 2, autoTabNames: 2,
  skipPermissionsInTerminals: 3, workingStyle: 2, foldHelpers: 2, sidebarBackgroundWorkspaces: 2, foldWork: 2, webLinks: 2, chatKeyRow: 2,
};
export const sinceOf = (name: CountedSetting): number => SINCE[name] ?? 1;
/** the names an app with this list counts */
export const settingsOfList = (list: number): CountedSetting[] => SETTING_NAMES.filter((name) => sinceOf(name) <= list);

/** What these are as they came, where that is not off, empty or nothing at all. The quick replies are those that an earlier Ovis wrote down for whoever never chose any. */
const AS_IT_CAME: Partial<Record<SharedSetting, unknown>> = {
  markdownStyle: "editorial", sidebarRows: "one", agentMarks: "color", autoSendQueued: true, autoTabNames: true,
  theme: "system", darkTheme: "codex", lightTheme: "codex", language: "system", autoWorktreeNames: true, quickReplies: ["continue", "yes", "no", "commit and push", "retry"], usageCount: "left", usageGlance: "session", usageSort: "manual", usageSource: "*",
  showPullRequests: true, claudeLaunchMode: "default", codexLaunchMode: "default", piApprovals: true, keepAwake: true,
};
const isNothing = (value: unknown): boolean => value === undefined || value === null || value === false || value === "" || (typeof value === "object" && Object.values(value as object).every(isNothing));
/** Those of the PC's shared settings that are not as they came, each with its word or null. */
export function changedShared(settings: SharedPreferences["settings"]): TelemetrySettingsReading["changed"] {
  const changed: TelemetrySettingsReading["changed"] = {};
  for (const name of Object.keys(SHARED).sort() as SharedSetting[]) {
    const value = settings[name];
    if (value === undefined || (name in AS_IT_CAME ? JSON.stringify(value) === JSON.stringify(AS_IT_CAME[name]) : isNothing(value))) continue;
    // a PC's id is not told, only that one was picked
    changed[name] = knownWord(name, name === "usageSource" ? value === "" || value === "local" ? "this_pc" : "one_pc" : value);
  }
  return changed;
}

const DEVICE_KEY = /^[0-9a-f]{32}$/;
/** What a page says of its device's settings, as its PC takes it: known names and words only, any other dropped, and none that the PC knows itself; null where the key of the device is none. */
export function changedOnDevice(device: string, told: Readonly<Record<string, unknown>>): TelemetrySettingsReading["changed"] | null {
  if (!DEVICE_KEY.test(device)) return null;
  const changed: TelemetrySettingsReading["changed"] = {};
  for (const name of Object.keys(told).sort()) if (isCounted(name) && !isSharedSetting(name)) changed[name] = knownWord(name, told[name]);
  return changed;
}

interface Entry {
  /** the value's fixed word, or null */
  word: string | null;
  /** whether it differs from the default now */
  on: boolean;
  /** the days Ovis was looked at with it, up to KEPT_DAYS */
  days: number;
  /** the last of those days */
  last: string | null;
  /** it differed already when its counting began here */
  before: boolean;
}

interface Slot {
  /** which list of settings its last reading was of */
  list: number;
  /** the days of its readings, up to KEPT_DAYS, and the last of them */
  opened: number;
  seen: string;
  entries: Partial<Record<CountedSetting, Entry>>;
}

interface DeviceSlot extends Slot { device: string; kind: TelemetryDeviceKind }

/** A finished day, as it will be sent but for the install's id. */
export interface SettingsDay {
  day: string;
  version: string;
  phone: TelemetrySettingsSide | null;
  computer: TelemetrySettingsSide | null;
}

export interface SettingsLedger {
  /** the UTC day of the last reading while that day is not in `due` yet; null when nothing was read since */
  day: string | null;
  /** the app's version that day */
  version: string;
  devices: DeviceSlot[];
  shared: Record<TelemetryDeviceKind, Slot | null>;
  /** the last finished day, not delivered yet. A later one takes its place: each says where everything stands */
  due: SettingsDay | null;
}

export function emptyLedger(): SettingsLedger {
  return { day: null, version: "", devices: [], shared: { phone: null, computer: null }, due: null };
}

const daysBefore = (day: string, days: number): string => new Date(Date.parse(`${day}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);

function stateOf(entry: Entry): TelemetrySettingState {
  if (entry.on) return entry.days >= KEPT_DAYS ? "kept" : "new";
  // one that differed before its counting began was lived with for nobody knows how long: not a passing try
  return entry.days >= TRIED_DAYS || entry.before ? "gave_up" : "tried";
}

/** one kind of device as `day` ends, or null when nobody looked at one in DEVICE_DAYS */
function sideOf(ledger: SettingsLedger, kind: TelemetryDeviceKind, day: string): TelemetrySettingsSide | null {
  const oldest = daysBefore(day, DEVICE_DAYS);
  const openedLately = ({ seen }: Slot): boolean => seen >= oldest;
  const shared = ledger.shared[kind];
  if (shared === null || !openedLately(shared)) return null;
  const devices = ledger.devices.filter((slot) => slot.kind === kind && openedLately(slot));
  const side: TelemetrySettingsSide = { list: shared.list, opened: openedDays(shared.opened), states: {}, values: {}, before: [] };
  for (const name of settingsOfList(shared.list)) {
    const since = sinceOf(name);
    let best: { state: TelemetrySettingState; entry: Entry } | null = null;
    for (const slot of isSharedSetting(name) ? [shared] : devices) {
      const entry = slot.entries[name];
      // a device still on an older list told of this setting as it was meant then
      if (!entry || slot.list < since) continue;
      const state = stateOf(entry);
      const rank = best === null ? -1 : TELEMETRY_SETTING_STATES.indexOf(state) - TELEMETRY_SETTING_STATES.indexOf(best.state);
      if (best === null || rank < 0 || (rank === 0 && entry.days > best.entry.days)) best = { state, entry };
    }
    if (best === null) continue;
    side.states[name] = best.state;
    if (best.entry.word !== null) side.values[name] = best.entry.word;
    if (best.entry.before) side.before.push(name);
  }
  return side;
}

function finishedDay(ledger: SettingsLedger, day: string, version: string): SettingsDay {
  return { day, version, phone: sideOf(ledger, "phone", day), computer: sideOf(ledger, "computer", day) };
}

/** Sets the last read day aside to be sent once it is over at `today`; whether anything changed. */
export function closeSettingsDay(ledger: SettingsLedger, today: string): boolean {
  if (ledger.day === null || ledger.day >= today) return false;
  ledger.due = finishedDay(ledger, ledger.day, ledger.version);
  ledger.day = null;
  return true;
}

function readInto(slot: Slot, names: readonly CountedSetting[], reading: TelemetrySettingsReading, day: string): void {
  for (const name of names) {
    // the first reading of this setting as it is meant now: what is already changed was changed before
    const begins = sinceOf(name) > slot.list;
    if (begins) delete slot.entries[name];
    const word = reading.changed[name];
    const known = slot.entries[name];
    if (word === undefined) {
      if (known) known.on = false;
      continue;
    }
    const entry = known ?? { word, on: true, days: 0, last: null, before: begins };
    entry.on = true;
    entry.word = word;
    if (entry.last !== day) {
      entry.days = Math.min(entry.days + 1, KEPT_DAYS);
      entry.last = day;
    }
    slot.entries[name] = entry;
  }
  slot.list = reading.list;
  if (slot.seen !== day) slot.opened = Math.min(slot.opened + 1, KEPT_DAYS);
  slot.seen = day;
}

/** Adds what a browser told on the UTC day `day` to the record, after setting an earlier day aside. */
export function readSettings(ledger: SettingsLedger, reading: TelemetrySettingsReading, day: string, version: string): void {
  closeSettingsDay(ledger, day);
  const fresh = (): Slot => ({ list: 0, seen: "", opened: 0, entries: {} });
  const oldest = daysBefore(day, DEVICE_DAYS);
  ledger.devices = ledger.devices.filter((slot) => slot.seen >= oldest && (slot.device !== reading.device || slot.kind === reading.kind));
  for (const kind of TELEMETRY_DEVICE_KINDS) if ((ledger.shared[kind]?.seen ?? oldest) < oldest) ledger.shared[kind] = null;
  let own = ledger.devices.find((slot) => slot.device === reading.device);
  if (!own) {
    own = { ...fresh(), device: reading.device, kind: reading.kind };
    ledger.devices = [...ledger.devices.sort((a, b) => (a.seen < b.seen ? 1 : a.seen > b.seen ? -1 : 0)).slice(0, MAX_DEVICES - 1), own];
  }
  const shared = ledger.shared[reading.kind] ??= fresh();
  const names = settingsOfList(reading.list);
  readInto(own, names.filter((name) => !isSharedSetting(name)), reading, day);
  readInto(shared, names.filter(isSharedSetting), reading, day);
  ledger.day = day;
  ledger.version = version;
}

/** What goes to the receiver for a finished day; without one, what today's would be if it ended now. */
export function settingsMessage(ledger: SettingsLedger | null, installId: string, now: { day: string; version: string }, finished?: SettingsDay): TelemetrySettingsUse {
  const { day, version, phone, computer } = finished ?? finishedDay(ledger ?? emptyLedger(), now.day, now.version);
  return { event: "settings", day, install_id: installId, version, phone, computer };
}

const isDay = (value: unknown): value is string => typeof value === "string" && DAY.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
const isDays = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= KEPT_DAYS;

function savedSlot(value: unknown): Slot | null {
  if (!isJsonObject(value) || !isSettingsList(value["list"]) || !isDay(value["seen"]) || !isDays(value["opened"]) || !isJsonObject(value["entries"])) return null;
  const entries: Slot["entries"] = {};
  for (const [name, entry] of Object.entries(value["entries"])) {
    if (!isCounted(name) || !isJsonObject(entry) || typeof entry["on"] !== "boolean" || !isDays(entry["days"])) continue;
    entries[name] = { word: knownWord(name, entry["word"]), on: entry["on"], days: entry["days"], last: isDay(entry["last"]) ? entry["last"] : null, before: entry["before"] === true };
  }
  return { list: value["list"], seen: value["seen"], opened: value["opened"], entries };
}

function savedDay(value: unknown): SettingsDay | null {
  if (!isJsonObject(value) || !isDay(value["day"]) || typeof value["version"] !== "string") return null;
  const phone = value["phone"] === null ? null : telemetrySettingsSide(value["phone"]);
  const computer = value["computer"] === null ? null : telemetrySettingsSide(value["computer"]);
  return phone === null && computer === null ? null : { day: value["day"], version: value["version"], phone, computer };
}

/** The record as telemetry.json holds it; null when it holds none, or one that is not one. */
export function savedLedger(value: unknown): SettingsLedger | null {
  if (!isJsonObject(value) || typeof value["version"] !== "string" || !Array.isArray(value["devices"]) || !isJsonObject(value["shared"])) return null;
  const devices: DeviceSlot[] = [];
  for (const item of value["devices"]) {
    const slot = savedSlot(item);
    if (!slot) continue;
    const { device, kind } = item as Record<string, unknown>;
    if (typeof device !== "string" || (kind !== "phone" && kind !== "computer") || devices.some((known) => known.device === device)) continue;
    devices.push({ ...slot, device, kind });
  }
  return {
    day: isDay(value["day"]) ? value["day"] : null,
    version: value["version"],
    devices,
    shared: { phone: savedSlot(value["shared"]["phone"]), computer: savedSlot(value["shared"]["computer"]) },
    due: savedDay(value["due"]),
  };
}
