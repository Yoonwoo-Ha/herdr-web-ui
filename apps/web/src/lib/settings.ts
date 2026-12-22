/**
 * The terminal (apps/web/src/lib/ghostty/) reads no CSS, so `terminalTheme()` mirrors the
 * `--term-*` tokens of each theme for PaneTerminal's theme object.
 */

import type { TelemetrySettings } from "../../../../packages/protocol/telemetry.ts";
import { SHARED_SETTING_KEYS, type SharedSettingKey } from "../../../../packages/protocol/preferences.ts";
import { TERMINAL_SCROLLBACK_BYTES } from "../../../../packages/protocol/terminal-flow.ts";
import { createContext, createElement, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ResolvedLanguageContext, SettingsStoreContext, type SettingsStore } from "./settings-context.ts";
import { terminalColors, themeColor as themeTableColor, type DrawnTheme } from "./themes.ts";
import { bootRows, drawnTheme, sanitizeCustomThemes, type CustomThemes } from "./customThemes.ts";
import { resolveLanguage, type Language } from "./i18n/language.ts";
import { languageLoaded, loadLanguage } from "./i18n/dictionaries.ts";
import { LOCALE_TAGS, setCurrentLanguage } from "./i18n/current.ts";
import type { AlertPrefs } from "../../../../packages/protocol/notify-policy.ts";
import { chatFontStack, sanitizeFontFamily } from "./fontFamily.ts";
import { fontScale, uiFontStack } from "./typography.ts";
import { sanitizeKeyBarItems, withControls, withHistoryKey, withInputLineKey, withSendKey, type KeyBarItem } from "./keyBar.ts";
import { applyThemeEntry, CUSTOM_ROWS_STORAGE_KEY, CUSTOM_THEMES_STORAGE_KEY, DARK_QUERY, DEFAULT_MARKDOWN_STYLE, defaultThemeSetting, MARKDOWN_STYLE_STORAGE_KEY, MARKDOWN_STYLES, readStoredAppearance, resolveTheme, savedMarkdownStyle, SETTINGS_STORAGE_KEY, THEMES_STORAGE_KEY, type MarkdownStyle, type ResolvedTheme, type ThemeSetting } from "./themeBoot.ts";
import { DEFAULT_SETTINGS, isDictationLanguage, TERMINAL_FONT_DEFAULT_DESKTOP, TERMINAL_FONT_DEFAULT_MOBILE, TERMINAL_LINE_HEIGHT_DEFAULT_DESKTOP, TERMINAL_LINE_HEIGHT_DEFAULT_MOBILE, type Density, type DictationLanguage, type Palette, type SidebarLists, type Settings, type VoiceButton } from "./settings-model.ts";
import { sanitizeFileFontBase, sanitizeKeyBarRevision, sanitizeSettings } from "./settings-sanitize.ts";
import { sanitizeTabPins } from "./tabPins.ts";
import { followSettings, RENDERER_KEY, storedChoice } from "./ghostty/rendererPick.ts";

export { DEFAULT_MARKDOWN_STYLE, MARKDOWN_STYLE_STORAGE_KEY, MARKDOWN_STYLES, resolveTheme };
export type { MarkdownStyle, ResolvedTheme, ThemeSetting };
export { AGENT_GROUP_SORTS, type AgentGroupSort } from "../../../../packages/protocol/attention.ts";

// Older app bundles, PCs and the deployed telemetry collector do not accept es-419.
function legacyDictationLanguage(language: DictationLanguage): TelemetrySettings["voiceLanguage"] {
  return language === "es-419" ? "auto" : language;
}

/**
 * The switch's choice of lists while Settings → Appearance turns the switch on; null while it is off, with both lists and
 * no switch. Hide the Agents list wins: with it on the sidebar already has one list, so the switch is neither offered nor drawn.
 */
export function shownSidebarLists(settings: Pick<Settings, "sidebarListSwitch" | "sidebarLists" | "sidebarAgentTree" | "sidebarHideAgentsList">): SidebarLists | null {
  return settings.sidebarListSwitch && !(settings.sidebarAgentTree && settings.sidebarHideAgentsList) ? settings.sidebarLists : null;
}

/**
 * Whether the workspaces list shows child rows (agents and sibling shells) under each workspace
 * that has agents: Settings → Appearance → Agents under workspaces, or the sidebar switch's
 * Workspaces view, except while the switch hides the workspaces list under Agents.
 */
export function showsWorkspaceTree(settings: Pick<Settings, "sidebarListSwitch" | "sidebarLists" | "sidebarAgentTree" | "sidebarHideAgentsList">): boolean {
  const lists = shownSidebarLists(settings);
  return lists !== "agents" && (settings.sidebarAgentTree || lists === "workspaces");
}

/** Raw custom text, key combinations and account keys are never copied. Requiring every other
 * Settings field in the projection makes a new field require an explicit collection decision. */
type TelemetrySourceSettings = Omit<Settings,
  "keyBarExtras" | "keyBarItems" | "keyBarCustomItems" | "keyBarOwnKeys" | "keyBarRevision" | "keyBarCustomStyle" | "shortcutOverrides" | "herdrPrefixKeys" | "terminalFontFamily" | "chatFontFamily" | "uiFontFamily"
  | "quickReplies" | "showPullRequests" | "agentLocks" | "lockedAgents" | "pinnedTabs" | "opencodeParentEnds" | "ompHeldFiles" | "restoreReplacedServer" | "restoreLostScreen" | "agentNamedGroups" | "agentGroupNames" | "agentGroupOf" | "usageSort" | "usageSource" | "usageOrder" | "usageHidden" | "fileOpen" | "webLinks" | "reuseExternalLinkTab" | "claudeLaunchMode" | "codexLaunchMode"
  | "claudeLaunchModel" | "claudeLaunchEffort" | "codexLaunchModel" | "codexLaunchEffort"
  | "piApprovals" | "agentPermissions" | "agentModels"
  | "followHerdrFocus" | "sidebarPeek" | "sidebarBackgroundWorkspaces" | "codexDrag" | "composerArtifacts" | "composerPasteSend" | "composerAttachLongPaste" | "composerBtw" | "collie" | "terminalMirrorWrap" | "terminalDisplayMode" | "sidebarFilter" | "sidebarContext" | "sidebarAgentTree" | "sidebarHideAgentsList" | "sidebarListSwitch" | "sidebarLists" | "foldHelpers" | "pcLoad"
  | "expandThinking" | "foldWork" | "foldUpdates" | "showDelegatedTasks" | "customThemes" | "markdownStyle" | "autoTabNames" | "voiceEngine" | "agentGroups" | "agentGroupSort" | "agentSort" | "terminalImages" | "terminalScrollbackMb" | "predictiveEcho" | "predictiveEchoUnderline" | "terminalRenderer" | "terminalAttachButton"
  | "terminalKeyboardOnRequest" | "terminalFoldKeyBar" | "chatKeyRow" | "terminalDoubleTapPaste" | "keyBarHaptics" | "terminalSecretField" | "terminalLineHeight" | "fileFontSize" | "fileFontBase" | "editTextFiles" | "reopenFileOnReturn" | "phoneTabs" | "workingStyle">;

function differsFromDefault(value: unknown, defaultValue: unknown): boolean {
  return JSON.stringify(value) !== JSON.stringify(defaultValue);
}

/** Full allowlisted snapshot. Text and account-key values are only used for safe summaries. */
export function telemetrySettingsSnapshot(settings: Settings): TelemetrySettings & TelemetrySourceSettings {
  return {
    terminalInputMode: settings.terminalInputMode,
    theme: settings.theme,
    density: settings.density,
    sidebarRows: settings.sidebarRows,
    // Waiting first is herdr's workspace order with the waiting agents lifted: reported as that order, so the
    // receiver's schema (packages/protocol/telemetry.ts, changed only with its deploy) keeps accepting the snapshot
    agentOrder: settings.agentOrder === "waiting" ? "workspace" : settings.agentOrder,
    agentMarks: settings.agentMarks,
    statusIndicators: settings.statusIndicators,
    palette: settings.palette,
    paletteLight: settings.paletteLight,
    paletteDark: settings.paletteDark,
    terminalFontSize: Math.max(10, terminalFontSize(settings, mobileTerminalViewport())),
    terminalWheelSpeed: settings.terminalWheelSpeed,
    paneClipboard: settings.paneClipboard,
    releasePaneAway: settings.releasePaneAway,
    // 9 and 10px are reported as 11, the receiver's floor, for the same reason
    chatFontSize: settings.chatFontSize === null ? null : Math.max(11, settings.chatFontSize),
    uiFontSize: settings.uiFontSize === null ? null : Math.max(11, settings.uiFontSize),
    chatWidth: settings.chatWidth,
    enterSends: enterSendsOn(settings, coarsePointer()),
    autoSendQueued: settings.autoSendQueued,
    suggestionChip: settings.suggestionChip,
    showThinking: settings.showThinking,
    keepScreenOn: settings.keepScreenOn,
    language: settings.language,
    alertsOn: settings.alertsOn,
    alertInput: settings.alertInput,
    alertDone: settings.alertDone,
    alertInApp: true,
    alertSound: settings.alertSound,
    showQuickReplies: settings.showQuickReplies,
    showUsage: settings.showUsage,
    usageCount: settings.usageCount,
    usageGlance: settings.usageGlance,
    defaultView: settings.defaultView,
    voiceInput: settings.voiceInput,
    voiceLanguage: legacyDictationLanguage(settings.voiceLanguage),
    voicePolishChat: settings.voicePolishChat,
    voicePolishTerminal: settings.voicePolishTerminal,
    wrapCode: settings.wrapCode,
    markdownWidth: "readable",
    diffStyle: settings.diffStyle,
    terminalFontCustom: settings.terminalFontFamily !== DEFAULT_SETTINGS.terminalFontFamily,
    chatFontCustom: settings.chatFontFamily !== DEFAULT_SETTINGS.chatFontFamily,
    shortcutsCustom: differsFromDefault(settings.shortcutOverrides, DEFAULT_SETTINGS.shortcutOverrides),
    keyBarCustom: differsFromDefault(settings.keyBarItems, DEFAULT_SETTINGS.keyBarItems)
      || differsFromDefault(settings.keyBarExtras, DEFAULT_SETTINGS.keyBarExtras),
    quickRepliesCustom: differsFromDefault(settings.quickReplies, DEFAULT_SETTINGS.quickReplies),
    quickReplyCount: settings.quickReplies.length,
    usageHiddenCount: settings.usageHidden.length,
    usageOrderCustom: settings.usageOrder.length > 0,
    darkTheme: settings.darkTheme,
    lightTheme: settings.lightTheme,
  };
}

export const SETTING_SCOPE = {
  theme: "shared", palette: "shared", darkTheme: "shared", lightTheme: "shared", markdownStyle: "shared", language: "shared", sidebarRows: "shared", agentOrder: "shared",
  agentMarks: "shared", agentLocks: "shared", lockedAgents: "shared", pinnedTabs: "shared", opencodeParentEnds: "shared", ompHeldFiles: "shared", restoreReplacedServer: "shared", restoreLostScreen: "shared", agentNamedGroups: "shared", agentGroupNames: "shared", agentGroupOf: "shared", autoSendQueued: "shared", autoTabNames: "shared", showThinking: "shared", quickReplies: "shared",
  showQuickReplies: "shared", showUsage: "shared", showPullRequests: "shared", usageCount: "shared",
  usageGlance: "shared", usageSort: "shared", usageSource: "shared", usageOrder: "shared", usageHidden: "shared", defaultView: "device", suggestionChip: "device",
  terminalInputMode: "device", keyBarExtras: "device", keyBarItems: "device", keyBarCustomItems: "device", keyBarOwnKeys: "device", keyBarRevision: "device", keyBarCustomStyle: "device", shortcutOverrides: "device", herdrPrefixKeys: "device", density: "device", phoneTabs: "device",
  terminalFontSize: "device",
  terminalLineHeight: "device",
  terminalWheelSpeed: "device", terminalFontFamily: "device", paneClipboard: "device", releasePaneAway: "device",
  terminalImages: "device",
  terminalScrollbackMb: "device",
  predictiveEcho: "device",
  predictiveEchoUnderline: "device",
  terminalRenderer: "device",
  terminalAttachButton: "device",
  terminalKeyboardOnRequest: "device",
  terminalFoldKeyBar: "device",
  chatKeyRow: "device",
  terminalDoubleTapPaste: "device",
  keyBarHaptics: "device",
  terminalSecretField: "device",
  terminalMirrorWrap: "device",
  terminalDisplayMode: "device",
  // a desk that follows herdr's focus must not move a phone open on another pane
  followHerdrFocus: "device",
  codexDrag: "device",
  sidebarPeek: "device",
  sidebarBackgroundWorkspaces: "device",
  chatFontSize: "device", chatFontFamily: "device", fileFontSize: "device", fileFontBase: "device", uiFontSize: "device", uiFontFamily: "device", chatWidth: "device", enterSends: "device",
  expandThinking: "device", foldWork: "device", foldUpdates: "device", showDelegatedTasks: "device",
  composerArtifacts: "device",
  composerPasteSend: "device",
  composerAttachLongPaste: "device",
  composerBtw: "device",
  // a trial of one device: a PC's shared settings of an older Ovis would drop it
  collie: "device",
  sidebarFilter: "device",
  sidebarContext: "device",
  foldHelpers: "device",
  sidebarAgentTree: "device",
  sidebarHideAgentsList: "device",
  sidebarListSwitch: "device",
  sidebarLists: "device",
  pcLoad: "device",
  agentGroups: "device", agentGroupSort: "device", agentSort: "device",
  keepScreenOn: "device", alertsOn: "device", alertInput: "device", alertDone: "device", alertSound: "device",
  paletteLight: "device", paletteDark: "device", statusIndicators: "device", workingStyle: "device",
  voiceInput: "device", voiceLanguage: "device", voiceEngine: "device", voicePolishChat: "device", voicePolishTerminal: "device",
  wrapCode: "device", editTextFiles: "device", reopenFileOnReturn: "device", diffStyle: "device", fileOpen: "device", webLinks: "device", reuseExternalLinkTab: "device",
  claudeLaunchMode: "shared", codexLaunchMode: "shared",
  claudeLaunchModel: "shared", claudeLaunchEffort: "shared", codexLaunchModel: "shared", codexLaunchEffort: "shared",
  piApprovals: "shared",
  agentPermissions: "shared",
  agentModels: "shared",
  customThemes: "shared",
} as const satisfies Record<keyof Settings, "shared" | "device">;

export function sharedSettings(settings: Settings): Partial<Record<SharedSettingKey, unknown>> {
  return Object.fromEntries(SHARED_SETTING_KEYS.map((key) => [key, settings[key]]));
}

export function wantsVoiceInput(setting: VoiceButton, mode: "chat" | "terminal", phone: boolean): boolean {
  return setting === "on" || (setting === "auto" && mode === "chat" && !phone);
}

export function quickReplyButtons(settings: Settings): string[] {
  return settings.quickReplies.filter((reply) => reply.trim() !== "");
}

export function alertPrefs(settings: Settings, language: Language = resolveLanguage(settings.language)): AlertPrefs {
  return { input: settings.alertInput, done: settings.alertDone, language };
}

/** the bytes of history a terminal opened now keeps on this device */
export function terminalScrollbackBytes(settings: Pick<Settings, "terminalScrollbackMb">): number {
  return settings.terminalScrollbackMb === null ? TERMINAL_SCROLLBACK_BYTES : settings.terminalScrollbackMb * 1_000_000;
}

export const HISTORY_PROMPTS = 10;

const BODY_FONT: Record<Density, number> = { comfortable: 14, compact: 13 };

export function uiFontSize(settings: Settings): number {
  return settings.uiFontSize ?? BODY_FONT[settings.density];
}

export function chatFontSize(settings: Settings): number {
  return settings.chatFontSize ?? uiFontSize(settings);
}

export function fileFontSize(settings: Settings): number {
  return settings.fileFontSize ?? chatFontSize(settings);
}

export const CHAT_LANE_MIN = 820;
/** ...or wider than this, in rem: 960px at a 16px root. In rem because Wide is (72rem, styles.css),
 *  so Default stays the narrower of the two at a root font of 11.39px and up; under that the
 *  820px floor wins and is itself wider than Wide (see chatLaneLength). */
export const CHAT_LANE_MAX_REM = 60;
export const CHAT_LANE_RATIO = 0.7143;

function chatLaneFollow(paneWidth: number): number {
  if (!Number.isFinite(paneWidth)) return CHAT_LANE_MIN;
  return Math.max(CHAT_LANE_MIN, Math.round(paneWidth * CHAT_LANE_RATIO));
}

/**
 * A length with no percentage in it: the lane's columns sit in boxes of different widths (the
 * transcript and the composer column inside a gutter, the held list and the menus outside it),
 * and one length is what keeps them equal.
 * The ceiling is left to the stylesheet engine as 60rem, not resolved here: Wide's 72rem follows
 * the root font size the moment it changes, and so must this, or Default would be the wider of
 * the two until the pane was next measured.
 * Where the two ends cross (60rem is under 820px below a 13.67px root) the floor wins: Default is
 * then the same lane as Narrow, never narrower than it, and still no wider than Wide down to an
 * 11.39px root, under which Narrow's own 820px is already wider than Wide's 72rem.
 */
export function chatLaneLength(paneWidth: number): string {
  return `min(max(${CHAT_LANE_MIN}px, ${CHAT_LANE_MAX_REM}rem), ${chatLaneFollow(paneWidth)}px)`;
}

/**
 * Settings → Appearance → Interface font is kept in a key of its own, not in ovis:settings: a tab
 * still on an older version rewrites that record whole on its next save and would erase a field it
 * does not know (docs/development.md, Stored-format changes).
 */
export const UI_FONT_STORAGE_KEY = "ovis:ui-font";
export const MIRROR_WRAP_STORAGE_KEY = "ovis:mirror-wrap";
export const TERMINAL_FONT_SIZE_STORAGE_KEY = "ovis:terminal-font-size";
export const TERMINAL_LINE_HEIGHT_STORAGE_KEY = "ovis:terminal-line-height";
export const TERMINAL_DISPLAY_MODE_STORAGE_KEY = "ovis:terminal-display-mode";
/** A new key:
 *  the earlier `ovis:sidebar-filter` held the old default (on) on every device that saved any setting, which no
 *  choice can be told from, so it is not read. */
export const SIDEBAR_FILTER_STORAGE_KEY = "ovis:sidebar-filter-shown";
export const PC_LOAD_STORAGE_KEY = "ovis:pc-load";
/** Settings → Appearance → Group agents by state and Within a state, kept in keys of their own for the same reason: an old tab's save drops a field it does not know. */
export const AGENT_GROUPS_STORAGE_KEY = "ovis:agent-groups";
export const AGENT_GROUP_SORT_STORAGE_KEY = "ovis:agent-group-sort";
/** the Agents list header's sort (AgentSort), in a key of its own for the same reason */
export const AGENT_SORT_STORAGE_KEY = "ovis:agent-sort";
export const PHONE_TABS_STORAGE_KEY = "ovis:phone-tabs";
export const WORKING_STYLE_STORAGE_KEY = "ovis:working-style";
/** Settings → Voice input → Speech recognition, in a key of its own: an older tab's whole-record save would put it back on Auto. */
export const VOICE_ENGINE_STORAGE_KEY = "ovis:voice-engine";
/** An old tab can mirror a supported choice, but cannot erase the locale this version picked. */
export const VOICE_LANGUAGE_STORAGE_KEY = "ovis:voice-language";
export const FILE_FONT_SIZE_STORAGE_KEY = "ovis:file-font-size";
export const FILE_FONT_BASE_STORAGE_KEY = "ovis:file-font-base";
export const COMPOSER_ARTIFACTS_STORAGE_KEY = "ovis:composer-artifacts";
export const EXPAND_THINKING_STORAGE_KEY = "ovis:expand-thinking";
export const FOLD_WORK_STORAGE_KEY = "ovis:fold-work";
export const FOLD_UPDATES_STORAGE_KEY = "ovis:fold-updates";
export const SHOW_DELEGATED_TASKS_STORAGE_KEY = "ovis:show-delegated-tasks";
/** Its own key: up to 0.5.0 every save wrote "ovis:terminal-images",
 *  false included, so a false there was not a choice; a true there was, and is still read. */
export const TERMINAL_IMAGES_STORAGE_KEY = "ovis:terminal-pictures";
export const TERMINAL_SCROLLBACK_STORAGE_KEY = "ovis:terminal-scrollback-mb";
export const PREDICTIVE_ECHO_STORAGE_KEY = "ovis:terminal-predictive-echo";
export const PREDICTIVE_ECHO_UNDERLINE_STORAGE_KEY = "ovis:terminal-predictive-echo-underline";
const LEGACY_TERMINAL_IMAGES_STORAGE_KEY = "ovis:terminal-images";
export const TERMINAL_ATTACH_BUTTON_STORAGE_KEY = "ovis:terminal-attach-button";
export const TERMINAL_KEYBOARD_ON_REQUEST_STORAGE_KEY = "ovis:terminal-keyboard-on-request";
export const TERMINAL_FOLD_KEY_BAR_STORAGE_KEY = "ovis:terminal-fold-key-bar";
/**
 * The key bar with its panel keys and key sequences, and the custom bar kept aside, in a key of its
 * own: an older tab's sanitizer would drop those entries from the main record and save it back
 * without them. The main record keeps the plain keys and modifiers as that older code's mirror.
 */
export const KEY_BAR_STORAGE_KEY = "ovis:key-bar";
/** the person's own keys, under a key a build from before them never writes: its save of the key bar record cannot drop them */
export const KEY_BAR_OWN_STORAGE_KEY = "ovis:key-bar-own";
/** monotonic revision bumped on each save that changes the key bar or My keys, under its own key so an older tab cannot drop it */
export const KEY_BAR_REVISION_STORAGE_KEY = "ovis:key-bar-revision";
/** marks that this device has saved a key bar since the Send control existed, under its own key so an older tab cannot re-add a removed Send */
export const KEY_BAR_SEND_STORAGE_KEY = "ovis:key-bar-send";
const KEY_BAR_INPUT_LINE_STORAGE_KEY = "ovis:key-bar-input-line";
export const CHAT_KEY_ROW_STORAGE_KEY = "ovis:chat-key-row";
export const TERMINAL_DOUBLE_TAP_PASTE_STORAGE_KEY = "ovis:terminal-double-tap-paste";
export const KEY_BAR_HAPTICS_STORAGE_KEY = "ovis:key-bar-haptics";
export const KEY_BAR_CUSTOM_STYLE_STORAGE_KEY = "ovis:key-bar-custom-style";
export const TERMINAL_SECRET_FIELD_STORAGE_KEY = "ovis:terminal-password-field";
export const REUSE_EXTERNAL_LINK_TAB_STORAGE_KEY = "ovis:reuse-external-link-tab";
/** A new key: ovis:settings held the old default ("popup") on every device that saved any setting, which no choice can be told from, so it is not read there. */
export const FILE_OPEN_STORAGE_KEY = "ovis:file-open";
export const COMPOSER_PASTE_SEND_STORAGE_KEY = "ovis:composer-paste-send";
const COMPOSER_ATTACH_LONG_PASTE_STORAGE_KEY = "ovis:composer-attach-long-paste";
export const COMPOSER_BTW_STORAGE_KEY = "ovis:composer-btw";
const COLLIE_STORAGE_KEY = "ovis:collie";
export const SIDEBAR_CONTEXT_STORAGE_KEY = "ovis:sidebar-context";
export const FOLD_HELPERS_STORAGE_KEY = "ovis:fold-helpers";
export const SIDEBAR_AGENT_TREE_STORAGE_KEY = "ovis:sidebar-agent-tree";
export const SIDEBAR_HIDE_AGENTS_LIST_STORAGE_KEY = "ovis:sidebar-hide-agents-list";
export const SIDEBAR_LIST_SWITCH_STORAGE_KEY = "ovis:sidebar-list-switch";
export const SIDEBAR_LISTS_STORAGE_KEY = "ovis:sidebar-lists";
/** the pinned tabs (lib/tabPins.ts), in a key of their own: a tab opened before them saves ovis:settings whole, and would save them away */
export const PINNED_TABS_STORAGE_KEY = "ovis:pinned-tabs";
export const USAGE_SORT_STORAGE_KEY = "ovis:usage-sort";
export const USAGE_SOURCE_STORAGE_KEY = "ovis:usage-source";
/**
 * Settings are saved whole, so `enterSends: true` in ovis:settings was written by any change at all,
 * not chosen; only its `false` was a choice (the old default was true), and it counts while this key holds none.
 * The record keeps the boolean an older tab reads and writes (true until chosen), but once this key holds a choice
 * the record never overrides it: a tab still on an older version rewrites the record whole with whatever it loaded,
 * so a value there may be stale, and a choice must not flip back after an unrelated save.
 */
export const ENTER_SENDS_STORAGE_KEY = "ovis:enter-sends";

/** what a tab older than the panel keys, sequences, text keys and key names reads back as it wrote it */
function plainKeyBarItems(items: readonly KeyBarItem[]): KeyBarItem[] {
  return items.filter((item) => (item.type === "key" && item.label === undefined) || item.type === "modifier");
}

function sameKeyBarContent(
  a: Pick<Settings, "keyBarItems" | "keyBarCustomItems" | "keyBarOwnKeys">,
  b: Pick<Settings, "keyBarItems" | "keyBarCustomItems" | "keyBarOwnKeys">,
): boolean {
  return JSON.stringify([a.keyBarItems, a.keyBarCustomItems, a.keyBarOwnKeys])
    === JSON.stringify([b.keyBarItems, b.keyBarCustomItems, b.keyBarOwnKeys]);
}

/**
 * The main record holds a bar (`barInMain`) whose plain keys differ from the mirror this code wrote: an older tab edited
 * the bar, and its edit wins. A main record without one has nothing to say about the bar.
 * A bar not saved since the History key came (no `history` mark) that is one of the fixed layouts gets it (withHistoryKey).
 * A bar no tab of this build wrote (no `controls` mark: an older tab's save drops the mark with the Input line switch,
 * Paste and Attach files, which it draws itself) gets those three where that tab drew them (withControls).
 */
function readKeyBar(fallback: Pick<Settings, "keyBarItems" | "keyBarCustomItems">, barInMain: boolean): Pick<Settings, "keyBarItems" | "keyBarCustomItems" | "keyBarOwnKeys" | "keyBarRevision"> {
  const keyBarOwnKeys = sanitizeKeyBarItems(readStorageJson(KEY_BAR_OWN_STORAGE_KEY), []);
  const keyBarRevision = sanitizeKeyBarRevision(readStorageJson(KEY_BAR_REVISION_STORAGE_KEY));
  const stored = readStorageJson(KEY_BAR_STORAGE_KEY);
  const withAllControls = (items: KeyBarItem[] | null): KeyBarItem[] | null => items === null ? null : withControls(items);
  const withSend = (items: KeyBarItem[] | null): KeyBarItem[] | null => items === null ? null : withSendKey(items);
  if (typeof stored !== "object" || stored === null || !Array.isArray((stored as { items?: unknown }).items)) {
    return { keyBarItems: withInputLineKey(withSendKey(withControls(withHistoryKey(fallback.keyBarItems)))), keyBarCustomItems: withSend(withAllControls(fallback.keyBarCustomItems)), keyBarOwnKeys, keyBarRevision };
  }
  const { keyBarItems, keyBarCustomItems } = sanitizeSettings({ keyBarItems: (stored as { items: unknown }).items, keyBarCustomItems: (stored as { custom?: unknown }).custom });
  const marked = (stored as { history?: unknown }).history === true;
  const controlled = (stored as { controls?: unknown }).controls === true;
  const hasSend = (stored as { send?: unknown }).send === true || readStorageJson(KEY_BAR_SEND_STORAGE_KEY) === true;
  const hasInputLine = (stored as { inputLine?: unknown }).inputLine === true || readStorageJson(KEY_BAR_INPUT_LINE_STORAGE_KEY) === true;
  const mirror = plainKeyBarItems(keyBarItems);
  const olderEdit = barInMain && JSON.stringify(mirror) !== JSON.stringify(plainKeyBarItems(fallback.keyBarItems));
  const items = olderEdit ? fallback.keyBarItems : keyBarItems;
  const withHistory = marked ? items : withHistoryKey(items);
  const withControlsApplied = controlled && !olderEdit ? withHistory : withControls(withHistory);
  const customWithControls = controlled ? keyBarCustomItems : withAllControls(keyBarCustomItems);
  const withSendApplied = hasSend && !olderEdit ? withControlsApplied : withSendKey(withControlsApplied);
  return {
    keyBarItems: hasInputLine && !olderEdit ? withSendApplied : withInputLineKey(withSendApplied),
    keyBarCustomItems: hasSend ? customWithControls : withSend(customWithControls),
    keyBarOwnKeys,
    keyBarRevision,
  };
}

function readStorageRaw(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function readStorageJson(key: string): unknown {
  try {
    const raw = window.localStorage.getItem(key);
    return raw === null ? null : JSON.parse(raw);
  } catch {
    return null;
  }
}

function readChosen(key: string): boolean | null {
  const value = readStorageJson(key);
  return typeof value === "boolean" ? value : null;
}

function readBool(key: string, fallback: boolean): boolean {
  return readChosen(key) ?? fallback;
}

function readFileFont(): Pick<Settings, "fileFontSize" | "fileFontBase"> {
  const fileFontSize = sanitizeSettings({ fileFontSize: readStorageJson(FILE_FONT_SIZE_STORAGE_KEY) }).fileFontSize;
  const base = sanitizeFileFontBase(readStorageJson(FILE_FONT_BASE_STORAGE_KEY));
  return { fileFontSize, fileFontBase: base !== null && base.size === fileFontSize ? base : null };
}

function readEnterSends(record: boolean | null): boolean | null {
  return readChosen(ENTER_SENDS_STORAGE_KEY) ?? (record === false ? false : null);
}

// Earlier builds wrote their global default (13px in v0.5.17, 14px after #7183) into ovis:settings on every save,
// and bare 1.1 into ovis:terminal-line-height before explicit choices were wrapped. Treat those legacy bare
// defaults as automatic (null) until the user chooses a size or line height explicitly; bare 1.2 is preserved
// so users who deliberately picked 1.2× after #7222 keep their choice.
const LEGACY_TERMINAL_FONT_DEFAULTS = new Set([TERMINAL_FONT_DEFAULT_MOBILE, TERMINAL_FONT_DEFAULT_DESKTOP]);
// Automatic defaults an older still-open tab can mirror into ovis:settings on an unrelated save
// (v0.5.17 13px, #7183 14px, #7261 12px, and #7276 11px mobile defaults).
const STALE_LEGACY_FONT_MIRRORS = new Set([11, 12, TERMINAL_FONT_DEFAULT_MOBILE, TERMINAL_FONT_DEFAULT_DESKTOP]);

function readTerminalFontSize(record: number | null): number | null {
  const stored = readStorageJson(TERMINAL_FONT_SIZE_STORAGE_KEY);
  if (typeof stored === "object" && stored !== null && "value" in stored && "mirrored" in stored) {
    const { value, mirrored } = stored as { value: unknown; mirrored: unknown };
    const clean = sanitizeSettings({ terminalFontSize: value }).terminalFontSize;
    const mirror = sanitizeSettings({ terminalFontSize: mirrored }).terminalFontSize;
    if (record !== null && mirror !== null && record !== mirror) {
      // A stale older tab saving an unrelated setting rewrites ovis:settings with its loaded default
      // (11, 12, 13, or 14). Keep the modern dedicated value (unset or explicit) instead of overwriting it.
      if (STALE_LEGACY_FONT_MIRRORS.has(record)) return clean;
      return record;
    }
    return clean;
  }
  return record !== null && LEGACY_TERMINAL_FONT_DEFAULTS.has(record) ? null : record;
}

function readTerminalLineHeight(): number | null {
  const stored = readStorageJson(TERMINAL_LINE_HEIGHT_STORAGE_KEY);
  if (typeof stored === "object" && stored !== null && "value" in stored) {
    return sanitizeSettings({ terminalLineHeight: (stored as { value: unknown }).value }).terminalLineHeight;
  }
  const clean = sanitizeSettings({ terminalLineHeight: stored }).terminalLineHeight;
  return clean === TERMINAL_LINE_HEIGHT_DEFAULT_DESKTOP ? null : clean;
}

const SEPARATE_STORAGE_KEYS: readonly (readonly [keyof Settings, string])[] = [
  ["customThemes", CUSTOM_THEMES_STORAGE_KEY],
  ["markdownStyle", MARKDOWN_STYLE_STORAGE_KEY],
  ["voiceEngine", VOICE_ENGINE_STORAGE_KEY],
  ["phoneTabs", PHONE_TABS_STORAGE_KEY],
  ["workingStyle", WORKING_STYLE_STORAGE_KEY],
  ["uiFontFamily", UI_FONT_STORAGE_KEY],
  ["terminalMirrorWrap", MIRROR_WRAP_STORAGE_KEY],
  ["terminalDisplayMode", TERMINAL_DISPLAY_MODE_STORAGE_KEY],
  ["sidebarFilter", SIDEBAR_FILTER_STORAGE_KEY],
  ["pcLoad", PC_LOAD_STORAGE_KEY],
  ["agentGroups", AGENT_GROUPS_STORAGE_KEY],
  ["agentGroupSort", AGENT_GROUP_SORT_STORAGE_KEY],
  ["agentSort", AGENT_SORT_STORAGE_KEY],
  ["usageSort", USAGE_SORT_STORAGE_KEY],
  ["usageSource", USAGE_SOURCE_STORAGE_KEY],
  ["fileFontSize", FILE_FONT_SIZE_STORAGE_KEY],
  ["composerArtifacts", COMPOSER_ARTIFACTS_STORAGE_KEY],
  ["expandThinking", EXPAND_THINKING_STORAGE_KEY],
  ["foldWork", FOLD_WORK_STORAGE_KEY],
  ["foldUpdates", FOLD_UPDATES_STORAGE_KEY],
  ["showDelegatedTasks", SHOW_DELEGATED_TASKS_STORAGE_KEY],
  ["reuseExternalLinkTab", REUSE_EXTERNAL_LINK_TAB_STORAGE_KEY],
  ["fileOpen", FILE_OPEN_STORAGE_KEY],
  ["composerPasteSend", COMPOSER_PASTE_SEND_STORAGE_KEY],
  ["composerAttachLongPaste", COMPOSER_ATTACH_LONG_PASTE_STORAGE_KEY],
  ["composerBtw", COMPOSER_BTW_STORAGE_KEY],
  ["collie", COLLIE_STORAGE_KEY],
  ["sidebarContext", SIDEBAR_CONTEXT_STORAGE_KEY],
  ["foldHelpers", FOLD_HELPERS_STORAGE_KEY],
  ["sidebarAgentTree", SIDEBAR_AGENT_TREE_STORAGE_KEY],
  ["sidebarHideAgentsList", SIDEBAR_HIDE_AGENTS_LIST_STORAGE_KEY],
  ["sidebarListSwitch", SIDEBAR_LIST_SWITCH_STORAGE_KEY],
  ["sidebarLists", SIDEBAR_LISTS_STORAGE_KEY],
  ["pinnedTabs", PINNED_TABS_STORAGE_KEY],
  ["terminalImages", TERMINAL_IMAGES_STORAGE_KEY],
  ["terminalScrollbackMb", TERMINAL_SCROLLBACK_STORAGE_KEY],
  ["predictiveEcho", PREDICTIVE_ECHO_STORAGE_KEY],
  ["predictiveEchoUnderline", PREDICTIVE_ECHO_UNDERLINE_STORAGE_KEY],
  // the key the renderer reads as a terminal opens (lib/ghostty/webgl/host.ts)
  ["terminalRenderer", RENDERER_KEY],
  ["terminalAttachButton", TERMINAL_ATTACH_BUTTON_STORAGE_KEY],
  ["terminalKeyboardOnRequest", TERMINAL_KEYBOARD_ON_REQUEST_STORAGE_KEY],
  ["terminalFoldKeyBar", TERMINAL_FOLD_KEY_BAR_STORAGE_KEY],
  ["keyBarOwnKeys", KEY_BAR_OWN_STORAGE_KEY],
  ["chatKeyRow", CHAT_KEY_ROW_STORAGE_KEY],
  ["terminalDoubleTapPaste", TERMINAL_DOUBLE_TAP_PASTE_STORAGE_KEY],
  ["keyBarHaptics", KEY_BAR_HAPTICS_STORAGE_KEY],
  ["keyBarCustomStyle", KEY_BAR_CUSTOM_STYLE_STORAGE_KEY],
  ["terminalSecretField", TERMINAL_SECRET_FIELD_STORAGE_KEY],
];

/** Phones in portrait or landscape and narrow screens under 769px take compact terminal defaults until the user chooses their own. */
export const MOBILE_TERMINAL_QUERY = "(max-width: 768px), (pointer: coarse) and (max-height: 500px)";

function coarsePointer(): boolean {
  return typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches === true;
}

export function mobileTerminalViewport(): boolean {
  return typeof window !== "undefined" && window.matchMedia?.(MOBILE_TERMINAL_QUERY).matches === true;
}

export function defaultTerminalFontSize(mobile: boolean): number {
  return mobile ? TERMINAL_FONT_DEFAULT_MOBILE : TERMINAL_FONT_DEFAULT_DESKTOP;
}

export function terminalFontSize(settings: Pick<Settings, "terminalFontSize">, mobile: boolean): number {
  return settings.terminalFontSize ?? defaultTerminalFontSize(mobile);
}

export function defaultTerminalLineHeight(mobile: boolean): number {
  return mobile ? TERMINAL_LINE_HEIGHT_DEFAULT_MOBILE : TERMINAL_LINE_HEIGHT_DEFAULT_DESKTOP;
}

export function terminalLineHeightSetting(settings: Pick<Settings, "terminalLineHeight">, mobile: boolean): number {
  return settings.terminalLineHeight ?? defaultTerminalLineHeight(mobile);
}

export function pcLoadOn(settings: Pick<Settings, "pcLoad">, _machines: readonly { state: string }[]): boolean {
  return settings.pcLoad ?? true;
}

export function enterSendsOn(settings: Pick<Settings, "enterSends">, touch: boolean): boolean {
  return settings.enterSends ?? !touch;
}

export function secretFieldOn(settings: Pick<Settings, "terminalSecretField">, touch: boolean): boolean {
  return settings.terminalSecretField ?? touch;
}

export function terminalKeepsWidth(settings: Pick<Settings, "terminalDisplayMode">): boolean {
  return settings.terminalDisplayMode !== "fit";
}

export function terminalWrapsWide(settings: Pick<Settings, "terminalDisplayMode" | "terminalMirrorWrap">, narrowScreen: boolean): boolean {
  if (settings.terminalDisplayMode === "original") return false;
  if (settings.terminalDisplayMode === "wrap") return true;
  return settings.terminalMirrorWrap ?? narrowScreen;
}

export function loadSettings(): Settings {
  const stored = readStoredAppearance(() => window.localStorage);
  const settings = stored.main === null ? { ...DEFAULT_SETTINGS, theme: defaultThemeSetting() } : sanitizeSettings(stored.main.value);
  const main = stored.main?.value;
  const barInMain = typeof main === "object" && main !== null && (Array.isArray((main as Record<string, unknown>)["keyBarItems"]) || Array.isArray((main as Record<string, unknown>)["keyBarExtras"]));
  const merged = stored.themes === null ? settings : sanitizeSettings({ ...settings, ...stored.themes });
  const voiceLanguage = readStorageJson(VOICE_LANGUAGE_STORAGE_KEY);
  const { agentGroups, agentGroupSort, agentSort, usageSort, usageSource, phoneTabs, workingStyle, keyBarCustomStyle, voiceEngine, sidebarLists, terminalScrollbackMb, predictiveEcho, terminalDisplayMode, fileOpen } = sanitizeSettings({
    fileOpen: readStorageJson(FILE_OPEN_STORAGE_KEY),
    agentGroups: readStorageJson(AGENT_GROUPS_STORAGE_KEY),
    agentSort: readStorageJson(AGENT_SORT_STORAGE_KEY),
    usageSort: readStorageJson(USAGE_SORT_STORAGE_KEY) ?? merged.usageSort,
    usageSource: readStorageJson(USAGE_SOURCE_STORAGE_KEY) ?? merged.usageSource,
    sidebarLists: readStorageJson(SIDEBAR_LISTS_STORAGE_KEY),
    agentGroupSort: readStorageJson(AGENT_GROUP_SORT_STORAGE_KEY),
    phoneTabs: readStorageJson(PHONE_TABS_STORAGE_KEY),
    workingStyle: readStorageJson(WORKING_STYLE_STORAGE_KEY),
    keyBarCustomStyle: readStorageJson(KEY_BAR_CUSTOM_STYLE_STORAGE_KEY),
    voiceEngine: readStorageJson(VOICE_ENGINE_STORAGE_KEY),
    terminalScrollbackMb: readStorageJson(TERMINAL_SCROLLBACK_STORAGE_KEY),
    predictiveEcho: readStorageJson(PREDICTIVE_ECHO_STORAGE_KEY),
    terminalDisplayMode: readStorageJson(TERMINAL_DISPLAY_MODE_STORAGE_KEY),
  });
  return {
    ...merged,
    ...readKeyBar(merged, barInMain),
    enterSends: readEnterSends(merged.enterSends),
    terminalFontSize: readTerminalFontSize(merged.terminalFontSize),
    uiFontFamily: sanitizeFontFamily(readStorageJson(UI_FONT_STORAGE_KEY)),
    terminalLineHeight: readTerminalLineHeight(),
    terminalMirrorWrap: readChosen(MIRROR_WRAP_STORAGE_KEY),
    terminalDisplayMode,
    sidebarFilter: readBool(SIDEBAR_FILTER_STORAGE_KEY, DEFAULT_SETTINGS.sidebarFilter),
    pcLoad: readChosen(PC_LOAD_STORAGE_KEY),
    phoneTabs,
    workingStyle,
    voiceEngine,
    voiceLanguage: isDictationLanguage(voiceLanguage) ? voiceLanguage : merged.voiceLanguage,
    agentGroups,
    agentGroupSort,
    agentSort,
    usageSort,
    usageSource,
    sidebarLists,
    fileOpen,
    ...readFileFont(),
    composerArtifacts: readBool(COMPOSER_ARTIFACTS_STORAGE_KEY, DEFAULT_SETTINGS.composerArtifacts),
    expandThinking: readBool(EXPAND_THINKING_STORAGE_KEY, DEFAULT_SETTINGS.expandThinking),
    foldWork: readBool(FOLD_WORK_STORAGE_KEY, DEFAULT_SETTINGS.foldWork),
    foldUpdates: readBool(FOLD_UPDATES_STORAGE_KEY, DEFAULT_SETTINGS.foldUpdates),
    showDelegatedTasks: readBool(SHOW_DELEGATED_TASKS_STORAGE_KEY, DEFAULT_SETTINGS.showDelegatedTasks),
    reuseExternalLinkTab: readBool(REUSE_EXTERNAL_LINK_TAB_STORAGE_KEY, DEFAULT_SETTINGS.reuseExternalLinkTab),
    composerPasteSend: readBool(COMPOSER_PASTE_SEND_STORAGE_KEY, DEFAULT_SETTINGS.composerPasteSend),
    composerAttachLongPaste: readBool(COMPOSER_ATTACH_LONG_PASTE_STORAGE_KEY, DEFAULT_SETTINGS.composerAttachLongPaste),
    composerBtw: readBool(COMPOSER_BTW_STORAGE_KEY, DEFAULT_SETTINGS.composerBtw),
    collie: readBool(COLLIE_STORAGE_KEY, DEFAULT_SETTINGS.collie),
    sidebarContext: readBool(SIDEBAR_CONTEXT_STORAGE_KEY, DEFAULT_SETTINGS.sidebarContext),
    foldHelpers: readBool(FOLD_HELPERS_STORAGE_KEY, DEFAULT_SETTINGS.foldHelpers),
    sidebarAgentTree: readBool(SIDEBAR_AGENT_TREE_STORAGE_KEY, DEFAULT_SETTINGS.sidebarAgentTree),
    sidebarHideAgentsList: readBool(SIDEBAR_HIDE_AGENTS_LIST_STORAGE_KEY, DEFAULT_SETTINGS.sidebarHideAgentsList),
    sidebarListSwitch: readBool(SIDEBAR_LIST_SWITCH_STORAGE_KEY, DEFAULT_SETTINGS.sidebarListSwitch),
    pinnedTabs: sanitizeTabPins(readStorageJson(PINNED_TABS_STORAGE_KEY)),
    terminalImages: readChosen(TERMINAL_IMAGES_STORAGE_KEY) ?? (readChosen(LEGACY_TERMINAL_IMAGES_STORAGE_KEY) === true ? true : null),
    terminalScrollbackMb,
    predictiveEcho,
    predictiveEchoUnderline: readBool(PREDICTIVE_ECHO_UNDERLINE_STORAGE_KEY, DEFAULT_SETTINGS.predictiveEchoUnderline),
    terminalRenderer: storedChoice(readStorageRaw(RENDERER_KEY)),
    terminalAttachButton: readBool(TERMINAL_ATTACH_BUTTON_STORAGE_KEY, DEFAULT_SETTINGS.terminalAttachButton),
    terminalKeyboardOnRequest: readBool(TERMINAL_KEYBOARD_ON_REQUEST_STORAGE_KEY, DEFAULT_SETTINGS.terminalKeyboardOnRequest),
    terminalFoldKeyBar: readBool(TERMINAL_FOLD_KEY_BAR_STORAGE_KEY, DEFAULT_SETTINGS.terminalFoldKeyBar),
    chatKeyRow: readBool(CHAT_KEY_ROW_STORAGE_KEY, DEFAULT_SETTINGS.chatKeyRow),
    terminalDoubleTapPaste: readBool(TERMINAL_DOUBLE_TAP_PASTE_STORAGE_KEY, DEFAULT_SETTINGS.terminalDoubleTapPaste),
    keyBarHaptics: readBool(KEY_BAR_HAPTICS_STORAGE_KEY, DEFAULT_SETTINGS.keyBarHaptics),
    keyBarCustomStyle,
    terminalSecretField: readChosen(TERMINAL_SECRET_FIELD_STORAGE_KEY),
    customThemes: sanitizeCustomThemes(readStorageJson(CUSTOM_THEMES_STORAGE_KEY)),
    markdownStyle: savedMarkdownStyle(() => window.localStorage),
  };
}

/**
 * Settings as storage holds them now: another tab's save is in them even before this tab has heard of it.
 * Where storage keeps nothing or throws (private mode), the settings this tab holds.
 */
export function storedSettings(held: Settings): Settings {
  try {
    const hasAny = window.localStorage.getItem(SETTINGS_STORAGE_KEY) !== null
      || window.localStorage.getItem(KEY_BAR_STORAGE_KEY) !== null
      || window.localStorage.getItem(KEY_BAR_OWN_STORAGE_KEY) !== null
      || window.localStorage.getItem(KEY_BAR_REVISION_STORAGE_KEY) !== null
      || window.localStorage.getItem(KEY_BAR_CUSTOM_STYLE_STORAGE_KEY) !== null;
    return hasAny ? loadSettings() : held;
  } catch {
    return held;
  }
}

function writeSettings(settings: Settings): { saved: boolean; keyBarRevision: number } {
  const mirrored = sanitizeSettings(settings);
  try {
    const before = loadSettings();
    const keyBarRevision = sameKeyBarContent(before, mirrored)
      ? Math.max(before.keyBarRevision, mirrored.keyBarRevision)
      : Math.max(before.keyBarRevision, mirrored.keyBarRevision) + 1;
    window.localStorage.setItem(THEMES_STORAGE_KEY, JSON.stringify({
      darkTheme: mirrored.darkTheme, lightTheme: mirrored.lightTheme,
      mirror: { palette: mirrored.palette, paletteDark: mirrored.paletteDark, paletteLight: mirrored.paletteLight },
    }));
    const mirroredTerminalFontSize = mirrored.terminalFontSize ?? defaultTerminalFontSize(mobileTerminalViewport());
    const main: Record<string, unknown> = {
      ...mirrored,
      terminalFontSize: mirroredTerminalFontSize,
      enterSends: mirrored.enterSends ?? true,
      voiceLanguage: legacyDictationLanguage(mirrored.voiceLanguage),
    };
    window.localStorage.setItem(VOICE_LANGUAGE_STORAGE_KEY, JSON.stringify(mirrored.voiceLanguage));
    window.localStorage.setItem(TERMINAL_FONT_SIZE_STORAGE_KEY, JSON.stringify({ value: mirrored.terminalFontSize, mirrored: mirroredTerminalFontSize }));
    delete main["terminalLineHeight"];
    window.localStorage.setItem(
      TERMINAL_LINE_HEIGHT_STORAGE_KEY,
      JSON.stringify(mirrored.terminalLineHeight === TERMINAL_LINE_HEIGHT_DEFAULT_DESKTOP ? { value: mirrored.terminalLineHeight } : mirrored.terminalLineHeight),
    );
    for (const [field, key] of SEPARATE_STORAGE_KEYS) {
      window.localStorage.setItem(key, JSON.stringify(mirrored[field]));
      delete main[field];
    }
    delete main["fileFontBase"];
    // only beside the size it was recorded for: a Reset over another tab's base must not leave that base behind
    window.localStorage.setItem(FILE_FONT_BASE_STORAGE_KEY, JSON.stringify(mirrored.fileFontBase?.size === mirrored.fileFontSize ? mirrored.fileFontBase : null));
    // the earlier key's true would come back under a reset to null
    if (window.localStorage.getItem(LEGACY_TERMINAL_IMAGES_STORAGE_KEY) !== null) window.localStorage.removeItem(LEGACY_TERMINAL_IMAGES_STORAGE_KEY);
    window.localStorage.setItem(ENTER_SENDS_STORAGE_KEY, JSON.stringify(mirrored.enterSends));
    window.localStorage.setItem(KEY_BAR_STORAGE_KEY, JSON.stringify({ items: mirrored.keyBarItems, custom: mirrored.keyBarCustomItems, history: true, controls: true, send: true, inputLine: true }));
    window.localStorage.setItem(KEY_BAR_SEND_STORAGE_KEY, "true");
    window.localStorage.setItem(KEY_BAR_INPUT_LINE_STORAGE_KEY, "true");
    window.localStorage.setItem(KEY_BAR_REVISION_STORAGE_KEY, JSON.stringify(keyBarRevision));
    main["keyBarItems"] = plainKeyBarItems(mirrored.keyBarItems);
    delete main["keyBarCustomItems"];
    delete main["keyBarRevision"];
    window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(main));
    return { saved: true, keyBarRevision };
  } catch {
    /* private mode: preferences last for the session */
    return { saved: false, keyBarRevision: mirrored.keyBarRevision };
  }
}

/** false where storage refused the write (private mode, a full quota) */
export function saveSettings(settings: Settings): boolean {
  return writeSettings(settings).saved;
}

type TerminalColors = { background: string; foreground: string; cursor: string; selectionBackground: string };

export function saveBootRows(custom: CustomThemes): void {
  try {
    const rows = bootRows(custom);
    if (Object.keys(rows).length > 0) window.localStorage.setItem(CUSTOM_ROWS_STORAGE_KEY, JSON.stringify(rows));
    else if (window.localStorage.getItem(CUSTOM_ROWS_STORAGE_KEY) !== null) window.localStorage.removeItem(CUSTOM_ROWS_STORAGE_KEY);
  } catch { /* private mode or a full quota */ }
}

export function terminalTheme(theme: ResolvedTheme, palette: Palette = "amber"): TerminalColors {
  return { ...terminalColors(palette, theme) };
}

/** `<meta name="theme-color">` follows the panel surface so the PWA title bar matches. */
export function themeColor(theme: ResolvedTheme, palette: Palette = "amber"): string {
  return themeTableColor(palette, theme);
}

export function applyToDocument(settings: Settings, entry: DrawnTheme, language: Language): void {
  const root = document.documentElement;
  root.lang = LOCALE_TAGS[language];
  applyThemeEntry(root, entry);
  // the boot script's background (apps/web/src/theme-bootstrap.ts) holds the row's surface until the stylesheet's theme
  // blocks own it; a stylesheet that never loaded leaves the page to it, kept on the row drawn now
  // (an imported row sets --bg itself, so there the stylesheet is told by a token only it sets)
  if (getComputedStyle(root).getPropertyValue(entry.vars === undefined ? "--bg" : "--pdf-page").trim() !== "") root.style.removeProperty("background-color");
  else root.style.backgroundColor = entry.bg;
  root.dataset["density"] = settings.density;
  root.dataset["chatWidth"] = settings.chatWidth;
  root.dataset["marks"] = settings.agentMarks;
  root.dataset["markdownStyle"] = settings.markdownStyle;
  root.dataset["workingStyle"] = settings.workingStyle;
  const uiPx = uiFontSize(settings);
  root.style.setProperty("--ui-scale", String(fontScale(uiPx, BODY_FONT[settings.density])));
  root.style.setProperty("--chat-scale", String(fontScale(chatFontSize(settings), uiPx)));
  root.style.setProperty("--file-scale", String(fontScale(fileFontSize(settings), uiPx)));
  if (settings.fileFontSize === null) root.style.removeProperty("--file-source-scale");
  else {
    const base = settings.fileFontBase?.size === settings.fileFontSize ? settings.fileFontBase : null;
    const scale = base === null ? fontScale(settings.fileFontSize, chatFontSize(settings)) : fontScale(settings.fileFontSize, base.chat) * fontScale(base.ui, uiPx);
    root.style.setProperty("--file-source-scale", String(scale));
  }
  const uiFont = uiFontStack(settings.uiFontFamily, language);
  if (uiFont === null) root.style.removeProperty("--font-ui");
  else root.style.setProperty("--font-ui", uiFont);
  const chatFont = chatFontStack(settings.chatFontFamily);
  if (chatFont === null) root.style.removeProperty("--font-chat");
  else root.style.setProperty("--font-chat", chatFont);
}

interface SettingsContextValue extends SettingsStore {
  settings: Settings;
  resolvedTheme: ResolvedTheme;
  resolvedEntry: DrawnTheme;
  resolvedLanguage: Language;
}

const SettingsContext = createContext<SettingsContextValue | null>(null);
const SettingsRefContext = createContext<Readonly<{ current: Settings }> | null>(null);

export function SettingsProvider({ children }: { children: ReactNode }) {
  // the renderer choice is handed to the terminals at once (rendererPick.ts): a terminal opened in this same commit
  // mounts before this provider's effects run
  const [settings, setSettings] = useState<Settings>(() => {
    const loaded = loadSettings();
    followSettings(loaded.terminalRenderer);
    return loaded;
  });
  // This tab's settings as of now. `update` and the storage handler advance it at once and then hand it to React to
  // draw: a change is never worked out in an updater, which React runs later, and twice under StrictMode.
  const held = useRef<Settings>(settings);
  const watchers = useRef(new Set<() => void>());
  const advance = useCallback((next: Settings): void => {
    held.current = next;
    followSettings(next.terminalRenderer);
    setSettings(next);
    for (const changed of [...watchers.current]) changed();
  }, []);
  const stored = useRef<Settings>(settings);
  const [systemDark, setSystemDark] = useState(() => resolveTheme("system") === "dark");

  useEffect(() => {
    const onStorage = (event: StorageEvent): void => {
      if (event.storageArea !== window.localStorage || (event.key !== SETTINGS_STORAGE_KEY && event.key !== ENTER_SENDS_STORAGE_KEY && event.key !== VOICE_ENGINE_STORAGE_KEY && event.key !== VOICE_LANGUAGE_STORAGE_KEY && event.key !== PHONE_TABS_STORAGE_KEY && event.key !== WORKING_STYLE_STORAGE_KEY && event.key !== FOLD_WORK_STORAGE_KEY && event.key !== FOLD_UPDATES_STORAGE_KEY && event.key !== SHOW_DELEGATED_TASKS_STORAGE_KEY && event.key !== TERMINAL_SECRET_FIELD_STORAGE_KEY && event.key !== TERMINAL_DISPLAY_MODE_STORAGE_KEY && event.key !== TERMINAL_FONT_SIZE_STORAGE_KEY && event.key !== TERMINAL_LINE_HEIGHT_STORAGE_KEY && event.key !== KEY_BAR_STORAGE_KEY && event.key !== KEY_BAR_OWN_STORAGE_KEY && event.key !== KEY_BAR_REVISION_STORAGE_KEY && event.key !== KEY_BAR_CUSTOM_STYLE_STORAGE_KEY && event.key !== SIDEBAR_LISTS_STORAGE_KEY && event.key !== SIDEBAR_LIST_SWITCH_STORAGE_KEY && event.key !== COMPOSER_ATTACH_LONG_PASTE_STORAGE_KEY && event.key !== RENDERER_KEY && event.key !== null)) return;
      // the recognition another tab chose: audio must not keep going where this tab last sent it; the phone's tab
      // placement is the device's, so a tab still open moves its row with the one that changed it; so does where a
      // password is typed, and what draws a terminal. The key bar is the device's as well: a tab still open draws the bar another tab
      // arranged, in the style it chose, and an edit made here is never made on a bar that tab has since changed; the
      // sidebar switch and its lists too, so a tab still open never keeps a choice it would not open with; and alerts,
      // which another PC's page may have turned off for this browser
      const loaded = loadSettings();
      const { alertsOn, shortcutOverrides, enterSends, voiceEngine, voiceLanguage, phoneTabs, workingStyle, foldWork, foldUpdates, showDelegatedTasks, terminalSecretField, terminalDisplayMode, terminalFontSize: nextTerminalFontSize, terminalLineHeight, keyBarCustomStyle, keyBarRevision, sidebarLists, sidebarListSwitch, composerAttachLongPaste, terminalRenderer } = loaded;
      // the arrays this tab holds stay the same ones while their keys are the same: an unrelated save redraws no bar
      const bar = <K extends "keyBarItems" | "keyBarCustomItems" | "keyBarOwnKeys">(key: K): Settings[K] =>
        JSON.stringify(loaded[key]) === JSON.stringify(held.current[key]) ? held.current[key] : loaded[key];
      const taken = { alertsOn, shortcutOverrides, enterSends, voiceEngine, voiceLanguage, phoneTabs, workingStyle, foldWork, foldUpdates, showDelegatedTasks, terminalSecretField, terminalDisplayMode, terminalFontSize: nextTerminalFontSize, terminalLineHeight, keyBarCustomStyle, keyBarRevision, sidebarLists, sidebarListSwitch, composerAttachLongPaste, terminalRenderer, keyBarItems: bar("keyBarItems"), keyBarCustomItems: bar("keyBarCustomItems"), keyBarOwnKeys: bar("keyBarOwnKeys") };
      stored.current = { ...stored.current, ...taken };
      advance({ ...held.current, ...taken });
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [advance]);

  useEffect(() => {
    const query = window.matchMedia?.(DARK_QUERY);
    if (!query) return;
    const onChange = (event: MediaQueryListEvent): void => setSystemDark(event.matches);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);

  const resolvedTheme: ResolvedTheme = settings.theme === "system" ? (systemDark ? "dark" : "light") : settings.theme;

  const resolvedEntry = drawnTheme(settings, resolvedTheme);
  const customKey = useMemo(() => JSON.stringify(settings.customThemes), [settings.customThemes]);
  useEffect(() => saveBootRows(sanitizeCustomThemes(settings.customThemes)), [customKey]);

  const [browserLanguages, setBrowserLanguages] = useState<readonly string[]>(() => (typeof navigator !== "undefined" ? navigator.languages : []));
  useEffect(() => {
    const onChange = (): void => setBrowserLanguages([...navigator.languages]);
    window.addEventListener("languagechange", onChange);
    return () => window.removeEventListener("languagechange", onChange);
  }, []);
  const wantedLanguage = resolveLanguage(settings.language, browserLanguages);
  // another language shows once its dictionary is in, never as a frame of English first; one that cannot be fetched
  // leaves the page in the language it shows (choosing it again tries again)
  const [resolvedLanguage, setResolvedLanguage] = useState<Language>(() => languageLoaded(wantedLanguage) ? wantedLanguage : "en");
  useEffect(() => {
    if (wantedLanguage === resolvedLanguage) return;
    let current = true;
    loadLanguage(wantedLanguage).then(() => { if (current) setResolvedLanguage(wantedLanguage); }, () => undefined);
    return () => { current = false; };
  }, [wantedLanguage, resolvedLanguage]);
  // helpers outside React read this during the same render, so it is set before the children render
  setCurrentLanguage(resolvedLanguage);

  useEffect(() => {
    applyToDocument(settings, resolvedEntry, resolvedLanguage);
  }, [settings, resolvedEntry, resolvedLanguage]);

  const update = useCallback((patch: Partial<Settings> | ((current: Settings) => Partial<Settings>)) => {
    const current = held.current;
    const differs = (key: string, value: unknown, from: Settings): boolean => JSON.stringify(value) !== JSON.stringify(from[key as keyof Settings]);
    const readable = (): boolean => {
      try {
        const raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
        if (raw === null) return false;
        JSON.parse(raw);
        return true;
      } catch { return false; }
    };
    const latest = (): Settings => !readable() ? current
      : sanitizeSettings({ ...loadSettings(), ...Object.fromEntries(Object.entries(current).filter(([key, value]) => differs(key, value, stored.current))) });
    const fresh = typeof patch === "function" ? latest() : null;
    const asked = typeof patch === "function" ? patch(fresh ?? current) : patch;
    const next = sanitizeSettings({ ...current, ...asked });
    // What a function answers is about the snapshot it was given: a field it sets is written over a newer value in
    // storage that this tab has not heard of, even when this tab already holds that very value.
    const changed = Object.fromEntries(Object.entries(next).filter(([key, value]) => differs(key, value, current) || differs(key, value, stored.current) || (fresh !== null && key in asked && differs(key, value, fresh))));
    const beforeSave = loadSettings();
    const toSave = sanitizeSettings({ ...beforeSave, ...changed });
    const written = writeSettings(toSave);
    // a save storage refused carries every change it has refused so far: only this change of the tab's own bar counts then
    const keyBarUpdated = written.saved ? !sameKeyBarContent(beforeSave, toSave) : !sameKeyBarContent(current, next);
    const finalNext = keyBarUpdated
      ? { ...next, keyBarRevision: written.saved ? written.keyBarRevision : Math.max(current.keyBarRevision, next.keyBarRevision) + 1 }
      : next;
    if (written.saved) stored.current = finalNext;
    advance(finalNext);
  }, [advance]);
  const own = useCallback((): Settings => held.current, []);
  const watch = useCallback((changed: () => void): (() => void) => {
    watchers.current.add(changed);
    return () => { watchers.current.delete(changed); };
  }, []);

  const store = useMemo<SettingsStore>(() => ({ own, watch, update }), [own, watch, update]);
  const value = useMemo(() => ({ settings, resolvedTheme, resolvedEntry, resolvedLanguage, own, watch, update }), [settings, resolvedTheme, resolvedEntry, resolvedLanguage, own, watch, update]);
  return createElement(
    SettingsStoreContext.Provider,
    { value: store },
    createElement(
      ResolvedLanguageContext.Provider,
      { value: resolvedLanguage },
      createElement(SettingsRefContext.Provider, { value: held }, createElement(SettingsContext.Provider, { value }, children)),
    ),
  );
}

export function useSettings(): SettingsContextValue {
  const value = useContext(SettingsContext);
  if (value === null) throw new Error("useSettings needs a SettingsProvider above it");
  return value;
}

const DEFAULT_SETTINGS_REF: Readonly<{ current: Settings }> = { current: DEFAULT_SETTINGS };

/** Stable ref to the latest Settings (for event handlers that do not need to re-render when unrelated settings change). */
export function useSettingsRef(): Readonly<{ current: Settings }> {
  return useContext(SettingsRefContext) ?? DEFAULT_SETTINGS_REF;
}

export const PANE_VIEW_KEY_PREFIX = "ovis:view:";

export function forgetPaneViews(given?: Pick<Storage, "length" | "key" | "removeItem">): number {
  const keys: string[] = [];
  try {
    // inside the try: reading localStorage itself throws where storage is blocked
    const storage = given ?? window.localStorage;
    for (let index = 0; index < storage.length; index++) {
      const key = storage.key(index);
      if (key?.startsWith(PANE_VIEW_KEY_PREFIX)) keys.push(key);
    }
    for (const key of keys) storage.removeItem(key);
  } catch {
    /* private mode: there is nothing remembered to forget */
  }
  return keys.length;
}
