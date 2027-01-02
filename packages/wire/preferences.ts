import type { Pc } from "./v1.ts";

/** Every setting name shared across browsers by /api/preferences (locked to packages/protocol/preferences.ts in apps/host/services/next-settings.ts). */
export const SHARED_PREFERENCE_KEYS = [
  "theme", "palette", "darkTheme", "lightTheme", "customThemes", "markdownStyle", "language", "sidebarRows", "agentOrder", "agentMarks", "agentLocks", "lockedAgents", "pinnedTabs", "opencodeParentEnds", "ompHeldFiles", "agentNamedGroups", "agentGroupNames", "agentGroupOf", "autoSendQueued", "autoTabNames", "autoWorktreeNames",
  "showThinking", "quickReplies", "showQuickReplies", "showUsage", "showPullRequests", "usageCount",
  "usageGlance", "usageSort", "usageSource", "usageOrder", "usageHidden", "claudeLaunchMode", "codexLaunchMode",
  "claudeLaunchModel", "claudeLaunchEffort", "codexLaunchModel", "codexLaunchEffort", "piApprovals", "agentPermissions", "skipPermissionsInTerminals", "agentModels", "restoreLostScreen", "pressLastMyself", "goOnAfterLimit", "keepAwake", "keepAwakeOnBattery",
] as const;
export type SharedPreferenceKey = (typeof SHARED_PREFERENCE_KEYS)[number];
/** Shared settings written by apps/web/client's Settings screen. */
export const NEXT_SHARED_KEYS = [
  "theme", "darkTheme", "lightTheme", "markdownStyle", "sidebarRows", "agentMarks", "autoSendQueued", "autoTabNames", "customThemes", "language", "showThinking", "showQuickReplies", "quickReplies", "showUsage",
  "claudeLaunchMode", "codexLaunchMode", "piApprovals", "agentPermissions", "skipPermissionsInTerminals",
  "claudeLaunchModel", "claudeLaunchEffort", "codexLaunchModel", "codexLaunchEffort", "agentModels",
  "usageCount", "usageGlance", "usageSort", "usageSource", "usageOrder", "usageHidden",
  "restoreLostScreen", "pressLastMyself", "goOnAfterLimit", "keepAwake", "keepAwakeOnBattery", "agentLocks", "opencodeParentEnds", "ompHeldFiles", "agentNamedGroups", "autoWorktreeNames",
] as const satisfies readonly SharedPreferenceKey[];
/** Shared settings projected onto Pc.settings for apps/web/client. */
export const NEXT_READ_KEYS = [
  "theme", "darkTheme", "lightTheme", "markdownStyle", "sidebarRows", "agentMarks", "autoSendQueued", "autoTabNames", "language", "showThinking", "showQuickReplies", "quickReplies",
  "claudeLaunchMode", "claudeLaunchModel", "claudeLaunchEffort", "codexLaunchMode", "codexLaunchModel", "codexLaunchEffort", "piApprovals", "agentPermissions", "skipPermissionsInTerminals", "agentModels", "pressLastMyself", "goOnAfterLimit", "keepAwake", "keepAwakeOnBattery",
  "agentLocks", "agentNamedGroups", "agentGroupNames", "agentGroupOf", "pinnedTabs", "autoWorktreeNames",
] as const satisfies readonly SharedPreferenceKey[];
export const UPDATE_HEADER = "x-herdr-update";

/** What tells an agent to go on, in the languages of the client: the first of its quick replies, which "Go on when it resets" in a chat says too. */
const GO_ON: Readonly<Record<string, string>> = { en: "continue", ja: "続けて", ko: "계속", zh: "继续" };
/** The same where nobody presses, in the language that was chosen for all devices; null where nobody chose that agents go on by themselves after a limit. */
export const goesOnWith = ({ goOnAfterLimit, language }: Partial<Record<SharedPreferenceKey, unknown>>): string | null => goOnAfterLimit !== true ? null : (typeof language === "string" ? GO_ON[language] : undefined) ?? GO_ON["en"]!;

export interface SharedPreferencesDoc { revision: number; settings: Partial<Record<SharedPreferenceKey, unknown>> }
export interface PreferencesConflictBody { readonly error: { readonly code: "revision_conflict"; readonly message: string }; readonly current: SharedPreferencesDoc }
/** Which page saves, by a name of its own, and how manieth of its saves this is. */
export interface SavedBy { readonly page: string; readonly nr: number }
/** So many pages are known by their last save: none has one on its way for as long as others need for so many. */
const MOST_PAGES = 100;
/**
 * What a PC takes of the saves that say whose they are: each setting by itself, for the page may be gone by then and try nothing again. A list or
 * a map was made from the one with the revision `expected`, and is refused where somebody else has changed that since, but not for anything else
 * that has. And two that are on their way may change places: one that comes after a later one of its page is refused, as that has all of it.
 */
export class Saves {
  /** By setting, with which revision it was changed last, by which page, where that said so, and with which one last by anybody else. */
  readonly #changed = new Map<string, { revision: number; page: string | undefined; others: number }>();
  /** By page, its last save. */
  readonly #last = new Map<string, number>();
  /** The revision of the document as it is known here, and the one since which all changes are: another server may write it too. */
  #now = -1;
  #since = -1;

  taken<Settings extends object>(settings: Settings, { page, nr }: SavedBy, expected: number | undefined, now: number): Partial<Settings> {
    this.#follow(now);
    if (nr < (this.#last.get(page) ?? nr)) return {};
    const isFresh = (key: string): boolean => {
      const last = this.#changed.get(key);
      return expected !== undefined && expected <= now && (last?.page === page ? last.others : last?.revision ?? this.#since) <= expected;
    };
    return Object.fromEntries(Object.entries(settings).filter(([key, value]) => typeof value !== "object" || value === null || isFresh(key))) as Partial<Settings>;
  }
  /** The settings `keys` were changed, and by that the document has the revision `now`. */
  changed(keys: readonly string[], now: number, by?: SavedBy): void {
    this.#follow(now - 1);
    this.#now = now;
    for (const key of keys) {
      const last = this.#changed.get(key);
      this.#changed.set(key, { revision: now, page: by?.page, others: last && last.page === by?.page ? last.others : last?.revision ?? this.#since });
    }
    if (!by) return;
    this.#last.delete(by.page);
    this.#last.set(by.page, by.nr);
    if (this.#last.size > MOST_PAGES) this.#last.delete([...this.#last.keys()][0]!);
  }
  #follow(now: number): void {
    if (now === this.#now) return;
    this.#changed.clear();
    this.#now = this.#since = now;
  }
}
export const preferencesConflict = (current: SharedPreferencesDoc): PreferencesConflictBody => ({ error: { code: "revision_conflict", message: "Shared preferences changed since they were read" }, current });

/** Keeps only setting names accepted on /api/preferences, dropping device-only or unknown names. */
export function pickSharedSettings(given: Record<string, unknown>): Partial<Record<SharedPreferenceKey, unknown>> {
  const out: Partial<Record<SharedPreferenceKey, unknown>> = {};
  for (const key of SHARED_PREFERENCE_KEYS) if (key in given) out[key] = given[key];
  return out;
}

/** Projects stored shared settings onto Pc.settings as apps/host/services/next-settings.ts does. */
export function projectNextSettings(chosen: Partial<Record<SharedPreferenceKey, unknown>>): NonNullable<Pc["settings"]> {
  const { palette } = chosen, settings: typeof chosen = palette === undefined || "darkTheme" in chosen || "lightTheme" in chosen ? chosen : { ...chosen, darkTheme: palette, lightTheme: palette };
  const brought = settings.customThemes as { dark: string | null; light: string | null } | undefined;
  return { ...Object.fromEntries(NEXT_READ_KEYS.flatMap((name) => name in settings ? [[name, settings[name]]] : [])), ...brought && { customThemes: { dark: brought.dark, light: brought.light } } };
}
