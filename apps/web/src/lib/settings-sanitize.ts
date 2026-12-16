/** Reads any stored or sent value into a whole Settings record, each field checked and its default used where it is missing or out of range. */

import { MAX_PINS, mirrorPalette } from "../../../../packages/protocol/preferences.ts";
import { cutText } from "../../../../packages/protocol/cut-text.ts";
import { sanitizeCustomThemes } from "./customThemes.ts";
import { LANGUAGE_SETTINGS, type LanguageSetting } from "./i18n/language.ts";
import { AGENT_GROUP_SORTS, type AgentGroupSort } from "../../../../packages/protocol/attention.ts";
import { sanitizeFontFamily } from "./fontFamily.ts";
import { sanitizeUiFontSize } from "./typography.ts";
import { sanitizeKeyBarExtras } from "./keys.ts";
import { DEFAULT_KEY_BAR_ITEMS, migrateKeyBarItems, sanitizeKeyBarItems } from "./keyBar.ts";
import { sanitizeAppearance, sanitizeMarkdownStyle } from "./themeBoot.ts";
import { PREDICTIVE_ECHO_CHOICES, type PredictiveEcho } from "./terminalInput/predict.ts";
import { RENDERER_CHOICES } from "./ghostty/rendererPick.ts";
import { sanitizeShortcutOverrides } from "./shortcutBindings.ts";
import { sanitizeGroupNames, sanitizeGroupOf } from "./namedAgentGroups.ts";
import { sanitizeTabPins } from "./tabPins.ts";
import { WEB_LINK_TARGETS } from "./webPanel.ts";
import { FILE_OPEN_TARGETS } from "./filePresentation.ts";
import { CLAUDE_EFFORTS, CLAUDE_LAUNCH_MODES, CODEX_EFFORTS, CODEX_LAUNCH_MODES, launchChoiceFault, sanitizeAgentModels, sanitizeAgentPermissions } from "./agentLaunchMode.ts";
import { CHAT_WIDTHS, DEFAULT_SETTINGS, DIFF_STYLES, isDictationLanguage, TERMINAL_DISPLAY_MODES, VOICE_BUTTONS, VOICE_ENGINES, WORKING_STYLES, type AgentSort, type ChatWidth, type FileFontBase, type Settings, type TerminalDisplayMode, type VoiceButton, type VoiceEngineChoice, type WorkingStyle } from "./settings-model.ts";

export const QUICK_REPLIES_MAX = 12;
export const USAGE_KEYS_MAX = 64;

function launchModel(kind: "claude" | "codex", value: unknown): string {
  const model = typeof value === "string" ? value.trim() : "";
  return launchChoiceFault(kind, { model }) === null ? model : "";
}

function usageKeys(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((key): key is string => typeof key === "string" && key.length > 0 && key.length <= 512))].slice(0, USAGE_KEYS_MAX);
}
export const QUICK_REPLY_MAX_CHARS = 200;

function voiceButton(value: unknown): VoiceButton {
  if (value === true) return "on";
  // a saved switch from before the three places: off was the switch's default, and Auto took its place (#559)
  if (value === false) return "auto";
  return VOICE_BUTTONS.includes(value as VoiceButton) ? value as VoiceButton : DEFAULT_SETTINGS.voiceInput;
}

export const TERMINAL_FONT_MIN = 9;
export const TERMINAL_FONT_MAX = 22;
export const TERMINAL_LINE_HEIGHT_MIN = 1.0;
export const TERMINAL_LINE_HEIGHT_MAX = 1.6;
export const TERMINAL_LINE_HEIGHT_STEP = 0.05;
const TERMINAL_LINE_HEIGHT_SCALE = Math.round(1 / TERMINAL_LINE_HEIGHT_STEP);
export const TERMINAL_WHEEL_SPEED_MIN = 1;
export const TERMINAL_WHEEL_SPEED_MAX = 10;
/** the amounts of terminal history Settings offers, in MB: 2 is about 1,800 rows of 120 columns, 50 about 48,000 */
export const TERMINAL_SCROLLBACK_MB_CHOICES: readonly number[] = [2, 5, 10, 20, 50];

export const CHAT_FONT_MIN = 9;

export const CHAT_FONT_MAX = 24;

function clampFont(size: number): number {
  return Math.min(TERMINAL_FONT_MAX, Math.max(TERMINAL_FONT_MIN, Math.round(size)));
}

export function clampTerminalLineHeight(value: number): number {
  const clamped = Math.min(TERMINAL_LINE_HEIGHT_MAX, Math.max(TERMINAL_LINE_HEIGHT_MIN, value));
  return Math.round(clamped * TERMINAL_LINE_HEIGHT_SCALE) / TERMINAL_LINE_HEIGHT_SCALE;
}

function sanitizeAgentSort(raw: unknown): AgentSort {
  const record = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  return { by: record["by"] === "name" ? "name" : "order", reverse: record["reverse"] === true };
}

export function sanitizeSettings(raw: unknown): Settings {
  const record = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  const { theme, darkTheme, lightTheme } = sanitizeAppearance(record);
  const density = record["density"];
  const font = record["terminalFontSize"];
  const lineHeight = record["terminalLineHeight"];
  const chatFont = record["chatFontSize"];
  const keyBarExtras = sanitizeKeyBarExtras(record["keyBarExtras"], DEFAULT_SETTINGS.keyBarExtras);
  const keyBarFallback = Array.isArray(record["keyBarExtras"])
    ? migrateKeyBarItems(keyBarExtras)
    : DEFAULT_KEY_BAR_ITEMS;
  return {
    terminalInputMode: record["terminalInputMode"] === "line" || record["terminalInputMode"] === "direct" ? record["terminalInputMode"] : "auto",
    keyBarExtras,
    keyBarItems: sanitizeKeyBarItems(record["keyBarItems"], keyBarFallback),
    keyBarCustomItems: Array.isArray(record["keyBarCustomItems"]) ? sanitizeKeyBarItems(record["keyBarCustomItems"], []) : null,
    keyBarOwnKeys: sanitizeKeyBarItems(record["keyBarOwnKeys"], []),
    keyBarRevision: sanitizeKeyBarRevision(record["keyBarRevision"]),
    keyBarCustomStyle: record["keyBarCustomStyle"] === "lean" ? "lean" : "full",
    shortcutOverrides: sanitizeShortcutOverrides(record["shortcutOverrides"]),
    herdrPrefixKeys: typeof record["herdrPrefixKeys"] === "boolean" ? record["herdrPrefixKeys"] : DEFAULT_SETTINGS.herdrPrefixKeys,
    theme,
    density: density === "compact" || density === "comfortable" ? density : DEFAULT_SETTINGS.density,
    sidebarRows: record["sidebarRows"] === "one" || record["sidebarRows"] === "two" ? record["sidebarRows"] : DEFAULT_SETTINGS.sidebarRows,
    sidebarFilter: typeof record["sidebarFilter"] === "boolean" ? record["sidebarFilter"] : DEFAULT_SETTINGS.sidebarFilter,
    sidebarContext: typeof record["sidebarContext"] === "boolean" ? record["sidebarContext"] : DEFAULT_SETTINGS.sidebarContext,
    foldHelpers: typeof record["foldHelpers"] === "boolean" ? record["foldHelpers"] : DEFAULT_SETTINGS.foldHelpers,
    sidebarAgentTree: typeof record["sidebarAgentTree"] === "boolean" ? record["sidebarAgentTree"] : DEFAULT_SETTINGS.sidebarAgentTree,
    sidebarHideAgentsList: typeof record["sidebarHideAgentsList"] === "boolean" ? record["sidebarHideAgentsList"] : DEFAULT_SETTINGS.sidebarHideAgentsList,
    sidebarListSwitch: typeof record["sidebarListSwitch"] === "boolean" ? record["sidebarListSwitch"] : DEFAULT_SETTINGS.sidebarListSwitch,
    sidebarLists: record["sidebarLists"] === "all" || record["sidebarLists"] === "workspaces" || record["sidebarLists"] === "agents" ? record["sidebarLists"] : DEFAULT_SETTINGS.sidebarLists,
    pcLoad: typeof record["pcLoad"] === "boolean" ? record["pcLoad"] : null,
    agentOrder: record["agentOrder"] === "waiting" || record["agentOrder"] === "workspace" || record["agentOrder"] === "activity" || record["agentOrder"] === "reply" ? record["agentOrder"] : DEFAULT_SETTINGS.agentOrder,
    agentGroups: typeof record["agentGroups"] === "boolean" ? record["agentGroups"] : DEFAULT_SETTINGS.agentGroups,
    agentGroupSort: AGENT_GROUP_SORTS.includes(record["agentGroupSort"] as AgentGroupSort) ? record["agentGroupSort"] as AgentGroupSort : DEFAULT_SETTINGS.agentGroupSort,
    agentSort: sanitizeAgentSort(record["agentSort"]),
    agentMarks: record["agentMarks"] === "color" || record["agentMarks"] === "mono" ? record["agentMarks"] : DEFAULT_SETTINGS.agentMarks,
    agentLocks: typeof record["agentLocks"] === "boolean" ? record["agentLocks"] : DEFAULT_SETTINGS.agentLocks,
    opencodeParentEnds: typeof record["opencodeParentEnds"] === "boolean" ? record["opencodeParentEnds"] : DEFAULT_SETTINGS.opencodeParentEnds,
    ompHeldFiles: typeof record["ompHeldFiles"] === "boolean" ? record["ompHeldFiles"] : DEFAULT_SETTINGS.ompHeldFiles,
    restoreReplacedServer: typeof record["restoreReplacedServer"] === "boolean" ? record["restoreReplacedServer"] : DEFAULT_SETTINGS.restoreReplacedServer,
    restoreLostScreen: typeof record["restoreLostScreen"] === "boolean" ? record["restoreLostScreen"] : DEFAULT_SETTINGS.restoreLostScreen,
    lockedAgents: Array.isArray(record["lockedAgents"])
      ? [...new Set(record["lockedAgents"].filter((key): key is string => typeof key === "string" && key.length > 0))].slice(0, MAX_PINS)
      : [...DEFAULT_SETTINGS.lockedAgents],
    pinnedTabs: sanitizeTabPins(record["pinnedTabs"]),
    agentNamedGroups: typeof record["agentNamedGroups"] === "boolean" ? record["agentNamedGroups"] : DEFAULT_SETTINGS.agentNamedGroups,
    agentGroupNames: sanitizeGroupNames(record["agentGroupNames"]),
    agentGroupOf: sanitizeGroupOf(record["agentGroupOf"]),
    phoneTabs: record["phoneTabs"] === "row" || record["phoneTabs"] === "header" ? record["phoneTabs"] : DEFAULT_SETTINGS.phoneTabs,
    statusIndicators: record["statusIndicators"] === "classic" || record["statusIndicators"] === "dots" || record["statusIndicators"] === "symbols" ? record["statusIndicators"] : DEFAULT_SETTINGS.statusIndicators,
    workingStyle: WORKING_STYLES.includes(record["workingStyle"] as WorkingStyle) ? record["workingStyle"] as WorkingStyle : DEFAULT_SETTINGS.workingStyle,
    darkTheme,
    lightTheme,
    customThemes: sanitizeCustomThemes(record["customThemes"]),
    markdownStyle: sanitizeMarkdownStyle(record["markdownStyle"]),
    palette: mirrorPalette(theme, darkTheme, lightTheme),
    paletteLight: lightTheme,
    paletteDark: darkTheme,
    terminalFontSize: typeof font === "number" && Number.isFinite(font) ? clampFont(font) : DEFAULT_SETTINGS.terminalFontSize,
    terminalLineHeight: typeof lineHeight === "number" && Number.isFinite(lineHeight) ? clampTerminalLineHeight(lineHeight) : DEFAULT_SETTINGS.terminalLineHeight,
    terminalWheelSpeed: typeof record["terminalWheelSpeed"] === "number" && Number.isFinite(record["terminalWheelSpeed"])
      ? Math.min(TERMINAL_WHEEL_SPEED_MAX, Math.max(TERMINAL_WHEEL_SPEED_MIN, Math.round(record["terminalWheelSpeed"])))
      : DEFAULT_SETTINGS.terminalWheelSpeed,
    chatFontSize: typeof chatFont === "number" && Number.isFinite(chatFont)
      ? Math.min(CHAT_FONT_MAX, Math.max(CHAT_FONT_MIN, Math.round(chatFont)))
      : DEFAULT_SETTINGS.chatFontSize,
    fileFontSize: typeof record["fileFontSize"] === "number" && Number.isFinite(record["fileFontSize"])
      ? Math.min(CHAT_FONT_MAX, Math.max(CHAT_FONT_MIN, Math.round(record["fileFontSize"])))
      : DEFAULT_SETTINGS.fileFontSize,
    fileFontBase: sanitizeFileFontBase(record["fileFontBase"]),
    terminalFontFamily: sanitizeFontFamily(record["terminalFontFamily"]),
    uiFontSize: sanitizeUiFontSize(record["uiFontSize"]),
    uiFontFamily: sanitizeFontFamily(record["uiFontFamily"]),
    paneClipboard: typeof record["paneClipboard"] === "boolean" ? record["paneClipboard"] : DEFAULT_SETTINGS.paneClipboard,
    terminalImages: typeof record["terminalImages"] === "boolean" ? record["terminalImages"] : null,
    terminalScrollbackMb: typeof record["terminalScrollbackMb"] === "number" && TERMINAL_SCROLLBACK_MB_CHOICES.includes(record["terminalScrollbackMb"]) ? record["terminalScrollbackMb"] : null,
    predictiveEcho: PREDICTIVE_ECHO_CHOICES.includes(record["predictiveEcho"] as PredictiveEcho) ? record["predictiveEcho"] as PredictiveEcho : DEFAULT_SETTINGS.predictiveEcho,
    predictiveEchoUnderline: record["predictiveEchoUnderline"] !== false,
    terminalRenderer: RENDERER_CHOICES.find((choice) => choice === record["terminalRenderer"]) ?? DEFAULT_SETTINGS.terminalRenderer,
    terminalAttachButton: record["terminalAttachButton"] === true,
    terminalKeyboardOnRequest: record["terminalKeyboardOnRequest"] === true,
    terminalFoldKeyBar: record["terminalFoldKeyBar"] === true,
    chatKeyRow: record["chatKeyRow"] === true,
    terminalDoubleTapPaste: record["terminalDoubleTapPaste"] === true,
    keyBarHaptics: record["keyBarHaptics"] === true,
    terminalSecretField: typeof record["terminalSecretField"] === "boolean" ? record["terminalSecretField"] : null,
    terminalMirrorWrap: typeof record["terminalMirrorWrap"] === "boolean" ? record["terminalMirrorWrap"] : null,
    terminalDisplayMode: TERMINAL_DISPLAY_MODES.includes(record["terminalDisplayMode"] as TerminalDisplayMode) ? record["terminalDisplayMode"] as TerminalDisplayMode : DEFAULT_SETTINGS.terminalDisplayMode,
    releasePaneAway: typeof record["releasePaneAway"] === "boolean" ? record["releasePaneAway"] : DEFAULT_SETTINGS.releasePaneAway,
    followHerdrFocus: typeof record["followHerdrFocus"] === "boolean" ? record["followHerdrFocus"] : DEFAULT_SETTINGS.followHerdrFocus,
    codexDrag: record["codexDrag"] === true,
    sidebarPeek: record["sidebarPeek"] === true,
    sidebarBackgroundWorkspaces: record["sidebarBackgroundWorkspaces"] === true,
    chatFontFamily: sanitizeFontFamily(record["chatFontFamily"]),
    chatWidth: CHAT_WIDTHS.includes(record["chatWidth"] as ChatWidth) ? record["chatWidth"] as ChatWidth : DEFAULT_SETTINGS.chatWidth,
    enterSends: typeof record["enterSends"] === "boolean" ? record["enterSends"] : null,
    autoSendQueued: typeof record["autoSendQueued"] === "boolean" ? record["autoSendQueued"] : DEFAULT_SETTINGS.autoSendQueued,
    autoTabNames: typeof record["autoTabNames"] === "boolean" ? record["autoTabNames"] : DEFAULT_SETTINGS.autoTabNames,
    copySelectionAsShown: typeof record["copySelectionAsShown"] === "boolean" ? record["copySelectionAsShown"] : DEFAULT_SETTINGS.copySelectionAsShown,
    composerArtifacts: typeof record["composerArtifacts"] === "boolean" ? record["composerArtifacts"] : DEFAULT_SETTINGS.composerArtifacts,
    composerPasteSend: typeof record["composerPasteSend"] === "boolean" ? record["composerPasteSend"] : DEFAULT_SETTINGS.composerPasteSend,
    composerAttachLongPaste: typeof record["composerAttachLongPaste"] === "boolean" ? record["composerAttachLongPaste"] : DEFAULT_SETTINGS.composerAttachLongPaste,
    composerBtw: typeof record["composerBtw"] === "boolean" ? record["composerBtw"] : DEFAULT_SETTINGS.composerBtw,
    suggestionChip: typeof record["suggestionChip"] === "boolean" ? record["suggestionChip"] : DEFAULT_SETTINGS.suggestionChip,
    showThinking: typeof record["showThinking"] === "boolean" ? record["showThinking"] : DEFAULT_SETTINGS.showThinking,
    expandThinking: typeof record["expandThinking"] === "boolean" ? record["expandThinking"] : DEFAULT_SETTINGS.expandThinking,
    foldWork: typeof record["foldWork"] === "boolean" ? record["foldWork"] : DEFAULT_SETTINGS.foldWork,
    foldUpdates: typeof record["foldUpdates"] === "boolean" ? record["foldUpdates"] : DEFAULT_SETTINGS.foldUpdates,
    keepScreenOn: typeof record["keepScreenOn"] === "boolean" ? record["keepScreenOn"] : DEFAULT_SETTINGS.keepScreenOn,
    language: LANGUAGE_SETTINGS.includes(record["language"] as LanguageSetting) ? record["language"] as LanguageSetting : DEFAULT_SETTINGS.language,
    alertsOn: typeof record["alertsOn"] === "boolean" ? record["alertsOn"] : DEFAULT_SETTINGS.alertsOn,
    alertInput: typeof record["alertInput"] === "boolean" ? record["alertInput"] : DEFAULT_SETTINGS.alertInput,
    alertDone: record["alertDone"] === "off" || record["alertDone"] === "long" || record["alertDone"] === "always" ? record["alertDone"] : DEFAULT_SETTINGS.alertDone,
    alertSound: typeof record["alertSound"] === "boolean" ? record["alertSound"] : DEFAULT_SETTINGS.alertSound,
    quickReplies: Array.isArray(record["quickReplies"])
      ? record["quickReplies"].filter((reply): reply is string => typeof reply === "string").slice(0, QUICK_REPLIES_MAX).map((reply) => cutText(reply, QUICK_REPLY_MAX_CHARS))
      : [...DEFAULT_SETTINGS.quickReplies],
    showQuickReplies: typeof record["showQuickReplies"] === "boolean" ? record["showQuickReplies"] : DEFAULT_SETTINGS.showQuickReplies,
    showUsage: typeof record["showUsage"] === "boolean" ? record["showUsage"] : DEFAULT_SETTINGS.showUsage,
    showPullRequests: typeof record["showPullRequests"] === "boolean" ? record["showPullRequests"] : DEFAULT_SETTINGS.showPullRequests,
    usageCount: record["usageCount"] === "used" || record["usageCount"] === "left" ? record["usageCount"] : DEFAULT_SETTINGS.usageCount,
    usageGlance: record["usageGlance"] === "week" || record["usageGlance"] === "session" ? record["usageGlance"] : DEFAULT_SETTINGS.usageGlance,
    usageSort: record["usageSort"] === "manual" || record["usageSort"] === "remaining" || record["usageSort"] === "used" ? record["usageSort"] : DEFAULT_SETTINGS.usageSort,
    usageSource: record["usageSource"] === "" || record["usageSource"] === "local"
      ? ""
      : record["usageSource"] === "*"
        ? "*"
        : typeof record["usageSource"] === "string" && /^[A-Za-z0-9._-]{1,128}$/.test(record["usageSource"]) && record["usageSource"] !== "." && record["usageSource"] !== ".."
          ? record["usageSource"]
          : DEFAULT_SETTINGS.usageSource,
    defaultView: record["defaultView"] === "chat" || record["defaultView"] === "terminal" || record["defaultView"] === "auto" ? record["defaultView"] : DEFAULT_SETTINGS.defaultView,
    usageOrder: usageKeys(record["usageOrder"]),
    usageHidden: usageKeys(record["usageHidden"]),
    voiceInput: voiceButton(record["voiceInput"]),
    voiceLanguage: isDictationLanguage(record["voiceLanguage"]) ? record["voiceLanguage"] : DEFAULT_SETTINGS.voiceLanguage,
    voiceEngine: VOICE_ENGINES.includes(record["voiceEngine"] as VoiceEngineChoice) ? record["voiceEngine"] as VoiceEngineChoice : DEFAULT_SETTINGS.voiceEngine,
    voicePolishChat: typeof record["voicePolishChat"] === "boolean" ? record["voicePolishChat"] : DEFAULT_SETTINGS.voicePolishChat,
    voicePolishTerminal: typeof record["voicePolishTerminal"] === "boolean" ? record["voicePolishTerminal"] : DEFAULT_SETTINGS.voicePolishTerminal,
    wrapCode: typeof record["wrapCode"] === "boolean" ? record["wrapCode"] : DEFAULT_SETTINGS.wrapCode,
    editTextFiles: typeof record["editTextFiles"] === "boolean" ? record["editTextFiles"] : DEFAULT_SETTINGS.editTextFiles,
    reopenFileOnReturn: record["reopenFileOnReturn"] === true,
    diffStyle: DIFF_STYLES.find((style) => style === record["diffStyle"]) ?? DEFAULT_SETTINGS.diffStyle,
    fileOpen: FILE_OPEN_TARGETS.find((target) => target === record["fileOpen"]) ?? DEFAULT_SETTINGS.fileOpen,
    filesPanel: typeof record["filesPanel"] === "boolean" ? record["filesPanel"] : DEFAULT_SETTINGS.filesPanel,
    webLinks: WEB_LINK_TARGETS.find((target) => target === record["webLinks"]) ?? DEFAULT_SETTINGS.webLinks,
    reuseExternalLinkTab: typeof record["reuseExternalLinkTab"] === "boolean" ? record["reuseExternalLinkTab"] : DEFAULT_SETTINGS.reuseExternalLinkTab,
    claudeLaunchMode: CLAUDE_LAUNCH_MODES.find((mode) => mode === record["claudeLaunchMode"]) ?? DEFAULT_SETTINGS.claudeLaunchMode,
    codexLaunchMode: CODEX_LAUNCH_MODES.find((mode) => mode === record["codexLaunchMode"]) ?? DEFAULT_SETTINGS.codexLaunchMode,
    // only a name the agent's launch takes: anything else would start it on a flag nobody chose
    claudeLaunchModel: launchModel("claude", record["claudeLaunchModel"]),
    claudeLaunchEffort: CLAUDE_EFFORTS.find((level) => level === record["claudeLaunchEffort"]) ?? DEFAULT_SETTINGS.claudeLaunchEffort,
    codexLaunchModel: launchModel("codex", record["codexLaunchModel"]),
    codexLaunchEffort: CODEX_EFFORTS.find((level) => level === record["codexLaunchEffort"]) ?? DEFAULT_SETTINGS.codexLaunchEffort,
    piApprovals: typeof record["piApprovals"] === "boolean" ? record["piApprovals"] : DEFAULT_SETTINGS.piApprovals,
    agentPermissions: sanitizeAgentPermissions(record["agentPermissions"]),
    agentModels: sanitizeAgentModels(record["agentModels"]),
  };
}

export function sanitizeKeyBarRevision(raw: unknown): number {
  return typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 0 ? raw : 0;
}

export function sanitizeFileFontBase(value: unknown): FileFontBase | null {
  if (typeof value !== "object" || value === null) return null;
  const { size, chat, ui } = value as Record<string, unknown>;
  const chatSize = (px: unknown): number | null => typeof px === "number" && Number.isFinite(px) ? Math.min(CHAT_FONT_MAX, Math.max(CHAT_FONT_MIN, Math.round(px))) : null;
  const base = { size: chatSize(size), chat: chatSize(chat), ui: sanitizeUiFontSize(ui) };
  return base.size === null || base.chat === null || base.ui === null ? null : { size: base.size, chat: base.chat, ui: base.ui };
}
