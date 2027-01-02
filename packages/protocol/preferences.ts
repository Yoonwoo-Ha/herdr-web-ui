/**
 * What every browser of this server shares: the settings that do not depend on the device
 * (apps/web/src/lib/settings.ts SETTING_SCOPE says which), the pinned agents, the muted panes and the tab
 * labels learned from first messages. GET/PUT
 * /api/preferences; a change reaches the other browsers as a `preferences` event on
 * /api/machines/events. The values are checked where they are used (sanitizeSettings): the
 * server keeps only the names below and the shape. A browser sends only the settings it changed,
 * which the server lays over what it holds, so a setting nobody changed stays each device's own.
 */
export const SHARED_SETTING_KEYS = [
  "theme", "palette", "darkTheme", "lightTheme", "customThemes", "markdownStyle", "language", "sidebarRows", "agentOrder", "agentMarks", "agentLocks", "lockedAgents", "pinnedTabs", "opencodeParentEnds", "ompHeldFiles", "agentNamedGroups", "agentGroupNames", "agentGroupOf", "autoSendQueued", "autoTabNames", "autoWorktreeNames",
  "showThinking", "quickReplies", "showQuickReplies", "showUsage", "showPullRequests", "usageCount",
  "usageGlance", "usageSort", "usageSource", "usageOrder", "usageHidden", "claudeLaunchMode", "codexLaunchMode",
  "claudeLaunchModel", "claudeLaunchEffort", "codexLaunchModel", "codexLaunchEffort",
  "piApprovals", "agentPermissions", "skipPermissionsInTerminals", "agentModels",
  "restoreLostScreen", "pressLastMyself", "goOnAfterLimit", "keepAwake", "keepAwakeOnBattery",
] as const;
export type SharedSettingKey = (typeof SHARED_SETTING_KEYS)[number];

/** Whether this PC is kept awake while an agent works there (services/power/keep-awake.ts): on where nobody said otherwise, and on battery only where somebody chose that. */
export const awakeOf = ({ keepAwake, keepAwakeOnBattery }: SharedPreferences["settings"]): { on: boolean; onBattery: boolean } => ({ on: keepAwake !== false, onBattery: keepAwakeOnBattery === true });

/** Who does the last press on a web page (browser-control.ts HAND_OVER): the agent that was given the task, until the person keeps it for themselves. */
export const lastPressOf = ({ pressLastMyself }: SharedPreferences["settings"]): "person" | "agent" => pressLastMyself === true ? "person" : "agent";

export interface SharedPreferences {
  /** 0 until a browser first writes; each write adds one */
  revision: number;
  /**
   * The server's state folder, made at its first save and kept beside the document: a browser tells a
   * server that started over with a fresh folder by it, whatever revision that one has reached since.
   * Absent until the first save, and from a server too old to keep it. A change cannot set it.
   */
  state_id?: string;
  /** only the settings some browser has shared: one nobody changed is absent, and stays each device's own */
  settings: Partial<Record<SharedSettingKey, unknown>>;
  /** sidebar pin keys (`machine:pane` for an agent, `machine:workspace:id` for a workspace), in their order; absent until a browser first shares its pins */
  pins?: string[];
  /**
   * the panes whose alerts are off on every channel (push, in-app, chime, tab notification) in
   * every browser, keyed as the alerts are: `paneStorageId(machineId, paneId)` (packages/protocol/machines.ts).
   * A server that keeps the list always sends it, empty when nothing is muted; a document without
   * it comes from an older server, and a browser then offers no mute.
   */
  muted_panes?: string[] | undefined;
  /**
   * A few words of the first message each agent pane was given, which a tab herdr still names by
   * its number shows (apps/web/src/lib/tabLabels.ts). Keyed `<paneStorageId>|<terminal_id>`: herdr reuses
   * pane ids after a restart, never a terminal id. A change adds labels and drops keys one by one
   * (`tab_labels`, `tab_labels_removed`), so two browsers saving at once lose neither's; a browser
   * drops a label once it saw its pane and then saw it gone. While the shared `autoTabNames` setting
   * is off none is kept. At most MAX_TAB_LABELS, the oldest leaving first; absent while none is kept,
   * and from a server too old to keep them.
   */
  tab_labels?: Record<string, string>;
}

export const MAX_PINS = 500;
const MAX_PIN_LENGTH = 300;
export const MAX_MUTED_PANES = 500;
const MAX_MUTED_PANE_LENGTH = 300;
export const MAX_TAB_LABELS = 64;
const TAB_LABEL_KEY = /^[A-Za-z0-9:%._~-]{1,200}\|[A-Za-z0-9:._-]{1,64}$/;
export const MAX_TAB_LABEL_LENGTH = 64;
export const MAX_PREFERENCES_BYTES = 64 * 1024;
const MAX_PAGE_NAME = 64;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * What a browser sends: the settings it changed, the pins and the muted panes when they changed
 * (absent: unchanged; an empty list: none left), the tab labels it learned (a key the server already
 * holds keeps its label) and the keys of the labels it dropped
 */
export interface PreferencesChange { settings: SharedPreferences["settings"]; pins?: string[]; muted_panes?: string[]; tab_labels?: Record<string, string>; tab_labels_removed?: string[] }

export interface PreferencesPut extends PreferencesChange {
  /** what the change was made from: where the document has another revision by now, nothing of it is saved */
  readonly expected_revision?: number;
  /**
   * Which page saves these settings, by a name of its own, and how manieth of its saves this is. Each setting is then
   * saved or refused by itself (`Saves` in packages/wire/preferences.ts), and a 409 says that not all were saved. A
   * server from before that saves all of it or nothing.
   */
  readonly by?: { readonly page: string; readonly nr: number };
}

export interface PreferencesConflict {
  readonly error: { readonly code: "revision_conflict"; readonly message: string };
  readonly current: SharedPreferences;
}

export function preferencesConflict(current: SharedPreferences): PreferencesConflict {
  return { error: { code: "revision_conflict", message: "Shared preferences changed since they were read" }, current };
}

function keyList(value: unknown, limit: number, length: number): string[] | null | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > limit || !value.every((key) => typeof key === "string" && key.length > 0 && key.length <= length)) return null;
  return [...new Set(value as string[])];
}

function labelMap(value: unknown): Record<string, string> | null | undefined {
  if (value === undefined) return undefined;
  if (!isObject(value)) return null;
  const entries = Object.entries(value);
  if (entries.length > MAX_TAB_LABELS || !entries.every(([key, line]) => TAB_LABEL_KEY.test(key)
    && typeof line === "string" && line.trim() !== "" && line.length <= MAX_TAB_LABEL_LENGTH && !/[\n\r\u2028\u2029]/.test(line))) return null;
  return Object.fromEntries(entries) as Record<string, string>;
}

export function capTabLabels(labels: Record<string, string>): Record<string, string> {
  const entries = Object.entries(labels);
  return entries.length <= MAX_TAB_LABELS ? labels : Object.fromEntries(entries.slice(-MAX_TAB_LABELS));
}

export function nextTabLabels(held: Record<string, string> | undefined, change: PreferencesChange, settings: SharedPreferences["settings"]): Record<string, string> | undefined {
  if (settings.autoTabNames === false) return held === undefined ? undefined : {};
  if (change.tab_labels === undefined && change.tab_labels_removed === undefined) return held;
  const next = { ...held };
  for (const key of change.tab_labels_removed ?? []) delete next[key];
  for (const [key, label] of Object.entries(change.tab_labels ?? {})) if (!(key in next)) next[key] = label;
  return capTabLabels(next);
}

export function mirrorPalette<T>(theme: unknown, darkTheme: T, lightTheme: T): T {
  return theme === "light" ? lightTheme : darkTheme;
}

export function normalizeThemeChange(stored: SharedPreferences["settings"], change: PreferencesChange): PreferencesChange {
  const settings = { ...change.settings };
  if (!("darkTheme" in settings) && !("lightTheme" in settings) && "palette" in settings) {
    const mode = settings.theme ?? stored.theme;
    if (mode === "dark") settings.darkTheme = settings.palette;
    if (mode === "light") settings.lightTheme = settings.palette;
  }
  // A legacy document has only `palette`. Once this change brings in a side, the stored palette
  // first takes the side it was drawn on (light only in light mode, as mirrorPalette reads it), so
  // the side nobody picked is not filled with amber and the user's synced look is not lost.
  const legacyStored = !("darkTheme" in stored) && !("lightTheme" in stored) && "palette" in stored;
  if (legacyStored && ("darkTheme" in settings || "lightTheme" in settings)) {
    const side = stored.theme === "light" ? "lightTheme" : "darkTheme";
    if (!(side in settings)) settings[side] = stored.palette;
  }
  const merged = { ...stored, ...settings };
  if ("darkTheme" in merged || "lightTheme" in merged) {
    settings.palette = mirrorPalette(merged.theme, merged.darkTheme ?? "amber", merged.lightTheme ?? "amber");
  }
  return { ...change, settings };
}

export function sharedPreferencesBody(raw: unknown): PreferencesChange | null {
  if (!isObject(raw) || !isObject(raw["settings"])) return null;
  const pins = keyList(raw["pins"], MAX_PINS, MAX_PIN_LENGTH);
  const muted = keyList(raw["muted_panes"], MAX_MUTED_PANES, MAX_MUTED_PANE_LENGTH);
  const labels = labelMap(raw["tab_labels"]);
  const removed = keyList(raw["tab_labels_removed"], MAX_TAB_LABELS * 2, 300);
  if (pins === null || muted === null || labels === null || removed === null || removed?.some((key) => !TAB_LABEL_KEY.test(key))) return null;
  const given = raw["settings"];
  const settings: SharedPreferences["settings"] = {};
  for (const key of SHARED_SETTING_KEYS) if (key in given) settings[key] = given[key];
  return { settings, ...(pins === undefined ? {} : { pins }), ...(muted === undefined ? {} : { muted_panes: muted }), ...(labels === undefined ? {} : { tab_labels: labels }), ...(removed === undefined ? {} : { tab_labels_removed: removed }) };
}

export function preferencesPutBody(raw: unknown): PreferencesPut | null {
  if (!isObject(raw)) return null;
  const expected = raw["expected_revision"];
  if (expected !== undefined && (typeof expected !== "number" || !Number.isSafeInteger(expected) || expected < 0)) return null;
  const by = raw["by"];
  if (by !== undefined && !(isObject(by) && typeof by["page"] === "string" && by["page"].length <= MAX_PAGE_NAME && Number.isSafeInteger(by["nr"]))) return null;
  const body = sharedPreferencesBody(raw);
  if (body === null) return null;
  // nobody knows since when the lists beside the settings are as they are
  const isAlone = by !== undefined && Object.keys(body).length === 1;
  return { ...body, ...(expected === undefined ? {} : { expected_revision: expected }), ...(isAlone ? { by: { page: by["page"] as string, nr: by["nr"] as number } } : {}) };
}

export function parsePreferencesConflict(raw: unknown): PreferencesConflict | null {
  if (!isObject(raw) || !isObject(raw["error"]) || !isObject(raw["current"])) return null;
  const error = raw["error"];
  const current = raw["current"];
  const revision = current["revision"];
  const stateId = current["state_id"];
  if (error["code"] !== "revision_conflict" || typeof error["message"] !== "string"
    || typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0
    || (stateId !== undefined && typeof stateId !== "string")) return null;
  const body = sharedPreferencesBody(current);
  if (body === null) return null;
  const { tab_labels_removed: _removed, ...document } = body;
  return { error: { code: "revision_conflict", message: error["message"] }, current: { ...document, revision, ...(stateId === undefined ? {} : { state_id: stateId }) } };
}
