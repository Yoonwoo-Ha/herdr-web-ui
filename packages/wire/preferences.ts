import type { Pc } from "./v1.ts";

/** Every setting name shared across browsers by /api/preferences (locked to packages/protocol/preferences.ts in apps/host/services/next-settings.ts). */
export const SHARED_PREFERENCE_KEYS = [
  "theme", "palette", "darkTheme", "lightTheme", "customThemes", "markdownStyle", "language", "sidebarRows", "agentOrder", "agentMarks", "agentLocks", "lockedAgents", "pinnedTabs", "opencodeParentEnds", "ompHeldFiles", "agentNamedGroups", "agentGroupNames", "agentGroupOf", "autoSendQueued", "autoTabNames", "autoWorktreeNames",
  "showThinking", "quickReplies", "showQuickReplies", "showUsage", "showPullRequests", "usageCount",
  "usageGlance", "usageSort", "usageSource", "usageOrder", "usageHidden", "claudeLaunchMode", "codexLaunchMode",
  "claudeLaunchModel", "claudeLaunchEffort", "codexLaunchModel", "codexLaunchEffort", "piApprovals", "agentPermissions", "agentModels", "restoreLostScreen", "pressLastMyself", "goOnAfterLimit", "keepAwake", "keepAwakeOnBattery",
] as const;
export type SharedPreferenceKey = (typeof SHARED_PREFERENCE_KEYS)[number];
/** Shared settings written by apps/web/client's Settings screen. */
export const NEXT_SHARED_KEYS = [
  "theme", "darkTheme", "lightTheme", "customThemes", "language", "showThinking", "showQuickReplies", "quickReplies", "showUsage",
  "claudeLaunchMode", "codexLaunchMode", "piApprovals", "agentPermissions",
  "claudeLaunchModel", "claudeLaunchEffort", "codexLaunchModel", "codexLaunchEffort", "agentModels",
  "usageCount", "usageGlance", "usageSort", "usageSource", "usageOrder", "usageHidden",
  "restoreLostScreen", "pressLastMyself", "goOnAfterLimit", "keepAwake", "keepAwakeOnBattery", "agentLocks", "opencodeParentEnds", "ompHeldFiles", "agentNamedGroups", "autoWorktreeNames",
] as const satisfies readonly SharedPreferenceKey[];
/** Shared settings projected onto Pc.settings for apps/web/client. */
export const NEXT_READ_KEYS = [
  "theme", "darkTheme", "lightTheme", "language", "showThinking", "showQuickReplies", "quickReplies",
  "claudeLaunchMode", "claudeLaunchModel", "claudeLaunchEffort", "codexLaunchMode", "codexLaunchModel", "codexLaunchEffort", "piApprovals", "agentPermissions", "agentModels", "pressLastMyself", "goOnAfterLimit", "keepAwake", "keepAwakeOnBattery",
  "agentLocks", "agentNamedGroups", "agentGroupNames", "agentGroupOf", "pinnedTabs", "autoWorktreeNames",
] as const satisfies readonly SharedPreferenceKey[];
export const UPDATE_HEADER = "x-herdr-update";

/** What tells an agent to go on, in the languages of the client: the first of its quick replies, which "Go on when it resets" in a chat says too. */
const GO_ON: Readonly<Record<string, string>> = { en: "continue", ja: "続けて", ko: "계속", zh: "继续" };
/** The same where nobody presses, in the language that was chosen for all devices; null where nobody chose that agents go on by themselves after a limit. */
export const goesOnWith = ({ goOnAfterLimit, language }: Partial<Record<SharedPreferenceKey, unknown>>): string | null => goOnAfterLimit !== true ? null : (typeof language === "string" ? GO_ON[language] : undefined) ?? GO_ON["en"]!;

export interface SharedPreferencesDoc { revision: number; settings: Partial<Record<SharedPreferenceKey, unknown>> }
export interface PreferencesConflictBody { readonly error: { readonly code: "revision_conflict"; readonly message: string }; readonly current: SharedPreferencesDoc }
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
