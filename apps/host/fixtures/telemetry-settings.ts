import type { TelemetrySettings } from "../../../packages/protocol/telemetry.ts";

/** What v0.5.19's page tells its host of the settings, where nobody changed any but `changed`. */
export const telemetrySettings = (changed: Partial<TelemetrySettings> = {}): TelemetrySettings => ({
  terminalInputMode: "auto", theme: "system", density: "comfortable", sidebarRows: "one", agentOrder: "workspace",
  agentMarks: "color", statusIndicators: "classic", palette: "codex", paletteLight: "codex", paletteDark: "codex",
  terminalFontSize: 14, terminalWheelSpeed: 1, paneClipboard: true, releasePaneAway: false, chatFontSize: null,
  uiFontSize: null, chatWidth: "default", enterSends: true, autoSendQueued: true, suggestionChip: false,
  showThinking: false, keepScreenOn: false, language: "system", alertsOn: true, alertInput: true, alertDone: "long",
  alertInApp: true, alertSound: false, showQuickReplies: false, showUsage: false, usageCount: "left",
  usageGlance: "session", defaultView: "auto", voiceInput: "off", voiceLanguage: "auto", voicePolishChat: false,
  voicePolishTerminal: false, wrapCode: false, markdownWidth: "readable", diffStyle: "unified",
  terminalFontCustom: false, chatFontCustom: false, shortcutsCustom: false, keyBarCustom: false,
  quickRepliesCustom: false, quickReplyCount: 5, usageHiddenCount: 0, usageOrderCustom: false, darkTheme: "codex",
  lightTheme: "codex",
  ...changed,
});
