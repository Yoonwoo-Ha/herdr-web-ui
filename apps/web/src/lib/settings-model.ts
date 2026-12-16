/** The settings record's shape and its defaults. lib/settings-sanitize.ts reads a stored record into it; lib/settings.ts keeps, saves and applies it. */

import { DEFAULT_THEME, type ThemeId } from "./themes.ts";
import { NO_CUSTOM_THEMES, type CustomThemes } from "./customThemes.ts";
import type { LanguageSetting } from "./i18n/language.ts";
import type { DoneAlerts } from "../../../../packages/protocol/notify-policy.ts";
import type { AgentGroupSort } from "../../../../packages/protocol/attention.ts";
import type { KeyBarExtra } from "./keys.ts";
import { DEFAULT_KEY_BAR_ITEMS, type KeyBarCustomStyle, type KeyBarItem } from "./keyBar.ts";
import { DEFAULT_MARKDOWN_STYLE, type MarkdownStyle, type ThemeSetting } from "./themeBoot.ts";
import type { ShortcutOverrides } from "./shortcutBindings.ts";
import type { StatusIndicators } from "./status.ts";
import type { PredictiveEcho } from "./terminalInput/predict.ts";
import type { RendererChoice } from "./ghostty/rendererPick.ts";
import type { WebLinkTarget } from "./webPanel.ts";
import type { FileOpenTarget } from "./filePresentation.ts";
import type { CLAUDE_EFFORTS, CODEX_EFFORTS, LaunchDefaultsByAgent, AgentPermissions, ClaudeLaunchMode, CodexLaunchMode } from "./agentLaunchMode.ts";

export type Density = "compact" | "comfortable";
export type PhoneTabs = "row" | "header";
export type SidebarRows = "one" | "two";
/** local patch 25: `reply`, the agents by the time of their last answer, the latest first */
export type AgentOrder = "waiting" | "workspace" | "activity" | "reply";
/**
 * The Agents list's sort, kept on this device as By state is (agentGroups): Agents order's own value (`order`) or
 * Name, and whether Name or Activity runs the other way (Z to A, the oldest change first)
 */
export interface AgentSort { by: "order" | "name"; reverse: boolean }

export type AgentMarks = "color" | "mono";
export type UsageCount = "used" | "left";
/** the limit a plan meter shows: the plan's week, or its short session (5 hours on Claude and Codex) */
export type UsageGlance = "week" | "session";
/** How usage accounts are ordered inside each provider group: saved order, most remaining, or most used. */
export type UsageSort = "manual" | "remaining" | "used";
export type Palette = ThemeId;
export type ChatWidth = "narrow" | "default" | "wide" | "full";
export const CHAT_WIDTHS: readonly ChatWidth[] = ["narrow", "default", "wide", "full"];
export type VoiceButton = "auto" | "on" | "off";
export const VOICE_BUTTONS: readonly VoiceButton[] = ["auto", "on", "off"];
export type VoiceEngineChoice = "auto" | "browser" | "server";
export const VOICE_ENGINES: readonly VoiceEngineChoice[] = ["auto", "browser", "server"];
/**
 * The languages dictation can be set to, as BCP 47 tags (SpeechRecognition.lang; the transcribe
 * route takes the first subtag).
 */
export const DICTATION_LANGUAGES = [
  "ar-SA", "cs-CZ", "da-DK", "de-DE", "el-GR", "en-GB", "en-US", "es-419", "es-ES", "fi-FI", "fr-FR", "he-IL", "hi-IN",
  "hu-HU", "id-ID", "it-IT", "ja-JP", "ko-KR", "nb-NO", "nl-NL", "pl-PL", "pt-BR", "pt-PT", "ro-RO", "ru-RU",
  "sk-SK", "sv-SE", "th-TH", "tr-TR", "uk-UA", "vi-VN", "zh-CN", "zh-TW",
] as const;
export type DictationLanguage = "auto" | (typeof DICTATION_LANGUAGES)[number];
export function isDictationLanguage(value: unknown): value is DictationLanguage {
  return value === "auto" || DICTATION_LANGUAGES.some((tag) => tag === value);
}

export type DefaultView = "auto" | "chat" | "terminal";
export const TERMINAL_DISPLAY_MODES = ["fit", "wrap", "original"] as const;
export type TerminalDisplayMode = (typeof TERMINAL_DISPLAY_MODES)[number];
export const WORKING_STYLES = ["wool", "spark", "minimal", "dot"] as const;
export type WorkingStyle = (typeof WORKING_STYLES)[number];
export interface FileFontBase { size: number; chat: number; ui: number }

/** Settings → the switch atop the sidebar: the PCs and workspaces list and the Agents list, or one of them alone */
export type SidebarLists = "all" | "workspaces" | "agents";

export interface Settings {
  terminalInputMode: "auto" | "line" | "direct";
  keyBarExtras: KeyBarExtra[];
  keyBarItems: KeyBarItem[];
  /** the custom bar kept aside while a fixed layout (Lean, Basic) is chosen; Custom brings it back */
  keyBarCustomItems: KeyBarItem[] | null;
  /** the keys the person made in the key bar editor (text keys, sequences, combinations): kept when one leaves the bar */
  keyBarOwnKeys: KeyBarItem[];
  /** incremented on each save that changes the key bar or My keys, so cross-tab edits ending on identical values are told apart */
  keyBarRevision: number;
  /** how a Custom bar is drawn on this device: Basic's bar the screen's width, or Lean's rounded row floating over the keyboard */
  keyBarCustomStyle: KeyBarCustomStyle;
  shortcutOverrides: ShortcutOverrides;
  /** herdr's prefix, then a key its config.toml binds, runs the app's action for it (lib/herdrKeys.ts); off until chosen,
   *  since the prefix (Ctrl+B by default) then no longer reaches the pane */
  herdrPrefixKeys: boolean;
  theme: ThemeSetting;
  density: Density;
  phoneTabs: PhoneTabs;
  sidebarRows: SidebarRows;
  sidebarFilter: boolean;
  sidebarContext: boolean;
  foldHelpers: boolean;
  sidebarAgentTree: boolean;
  sidebarHideAgentsList: boolean;
  /** Settings → Appearance: the switch atop the sidebar, off by default */
  sidebarListSwitch: boolean;
  /** the lists this device's sidebar shows, from the switch at its top: both, or one of them at full height */
  sidebarLists: SidebarLists;
  pcLoad: boolean | null;
  agentOrder: AgentOrder;
  agentGroups: boolean;
  agentGroupSort: AgentGroupSort;
  agentSort: AgentSort;
  agentMarks: AgentMarks;
  agentLocks: boolean;
  /** Settings -> Experimental -> OpenCode: subagent ends from their session: the server ends an OpenCode subagent where its parent session's record does (apps/host/agents/opencode/opencode-subagents.ts); off, by its own rows */
  opencodeParentEnds: boolean;
  /** Settings -> Experimental -> OMP on macOS herdr-core: the server reads an omp pane's chat from the session its omp holds open, through lsof (apps/host/agents/omp/omp.ts ompHeldOpen); off, the chat there falls back to the terminal */
  ompHeldFiles: boolean;
  restoreReplacedServer: boolean;
  /** hc 0.1.23's restore_screen: a terminal hc brings back after a loss shows the screen it lost (apps/host/herdr-core/restore-screen.ts) */
  restoreLostScreen: boolean;
  lockedAgents: string[];
  /** the tabs every browser of the server draws pinned, by key (lib/tabPins.ts) */
  pinnedTabs: string[];
  agentNamedGroups: boolean;
  agentGroupNames: string[];
  agentGroupOf: Record<string, string>;
  statusIndicators: StatusIndicators;
  /** Settings -> Appearance -> More -> Chat -> Working indicator: how a running turn animates in Chat (data-working-style on <html>) */
  workingStyle: WorkingStyle;
  palette: Palette;
  paletteLight: Palette;
  paletteDark: Palette;
  darkTheme: ThemeId;
  lightTheme: ThemeId;
  customThemes: CustomThemes;
  markdownStyle: MarkdownStyle;
  /** terminal text size in px on this device; null until chosen (12px on narrow/phone screens, 14px on desktop via terminalFontSize) */
  terminalFontSize: number | null;
  /** vertical line-height multiplier for terminal rows on this device (1.0–1.6); null until chosen (1.0× on narrow/phone screens, 1.1× on desktop via terminalLineHeightSetting) and kept in its own key (TERMINAL_LINE_HEIGHT_STORAGE_KEY) */
  terminalLineHeight: number | null;
  /** mouse reports sent to herdr per wheel event in the terminal: 1 is what xterm sends by itself */
  terminalWheelSpeed: number;
  /** the history a herdr-core terminal pane keeps on this device, in MB (one of TERMINAL_SCROLLBACK_MB_CHOICES); a
   *  terminal takes it as it opens. null: TERMINAL_SCROLLBACK_BYTES, Ghostty's 10 MB */
  terminalScrollbackMb: number | null;
  /** typing drawn in a terminal pane before the PC echoes it (lib/terminalInput/predict.ts), an experiment: Off unless
   *  chosen; Auto draws only while the echo is slow */
  predictiveEcho: PredictiveEcho;
  /** the faint underline under typing not yet echoed */
  predictiveEchoUnderline: boolean;
  /** what draws a terminal pane's text on this device (lib/ghostty/rendererPick.ts): Auto is WebGL2 on a desktop with a
   *  real GPU, else DOM; a terminal takes it as it opens */
  terminalRenderer: RendererChoice;
  terminalFontFamily: string;
  /** let a pane's OSC 52 sequence write the clipboard (lib/osc52.ts), as vim, tmux and Claude Code copy;
   *  on unless chosen off, since any process in the pane can then plant text the user pastes elsewhere.
   *  Stored under this key, not 0.4.1's `terminalOsc52`: settings are saved whole, so a `false` there
   *  was written by any change at all, not chosen, and is ignored. */
  paneClipboard: boolean;
  /** draw the pictures a pane program prints as sixel or iTerm2 inline images (lib/terminalImages.ts). Only herdr-core
   *  passes them on: herdr redraws a pane from its own grid, which keeps no pictures. null, not chosen: on where the
   *  pane's server keeps the terminal's history (herdr-core), off on herdr; a choice made on this device stays. */
  terminalImages: boolean | null;
  terminalAttachButton: boolean;
  terminalKeyboardOnRequest: boolean;
  terminalFoldKeyBar: boolean;
  /** Esc, Tab, arrows and Enter over the keyboard in Chat, on this touch device (off by default) */
  chatKeyRow: boolean;
  /** a double tap on the terminal pastes, as the key bar's Paste key does (off by default: it is a word selection's gesture too) */
  terminalDoubleTapPaste: boolean;
  /** a short vibration on each key bar key, where the device has one (off by default) */
  keyBarHaptics: boolean;
  /** a terminal's password prompt is answered in a masked field of its own (SecretInput) instead of the grid; null, not
   *  chosen: on a touch screen, where the keyboard would learn and complete what is typed, and off with a mouse, where
   *  the grid takes it as any terminal does (secretFieldOn). The chat lens has no grid and always shows the field. */
  terminalSecretField: boolean | null;
  /** a pane whose grid this device does not size and is wider than this screen (a mirrored pane: a Windows
   *  PC, no terminal attach; an attached pane it only watches, or holds under the keyboard, at the grid
   *  another device gave the pty) is drawn folded to the screen's width (lib/terminalFold.ts); false draws
   *  the grid at its original width, panned sideways. The name and its `ovis:mirror-wrap` key are kept from
   *  when only mirrors folded, so a choice made then still holds. */
  terminalMirrorWrap: boolean | null;
  /** How a terminal pane fits this screen: "fit" resizes the shared pty to this screen's width; "wrap" keeps
   *  the pane's original width on the PC and folds long rows to fit this screen; "original" keeps the pane's
   *  original width and pans sideways to view. Kept in a key of its own (TERMINAL_DISPLAY_MODE_STORAGE_KEY). */
  terminalDisplayMode: TerminalDisplayMode;
  /** a desktop tab out of use for a moment detaches its pane (PaneTerminal's release) and only watches it, so herdr's own
   *  window keeps the pane at its size; paused where the server cannot watch. */
  releasePaneAway: boolean;
  /** a plain drag in a Codex pane is Codex's, which selects and scrolls its own history (lib/useTerminalMount.ts);
   *  off: Ovis's selection, which stops at the screen's edge but copies on every device */
  codexDrag: boolean;
  /** this device opens the pane herdr's own focus moves to (a `pane-focused` frame from the selected PC), as
   *  herdr's window does after `herdr tab focus` or a click there; off: only this device's own picks move it */
  followHerdrFocus: boolean;
  sidebarPeek: boolean;
  sidebarBackgroundWorkspaces: boolean;
  chatFontSize: number | null;
  chatFontFamily: string;
  fileFontSize: number | null;
  fileFontBase: FileFontBase | null;
  uiFontSize: number | null;
  uiFontFamily: string;
  chatWidth: ChatWidth;
  /** true: Enter sends in the composer, Shift+Enter breaks the line; false: Ctrl/Cmd+Enter sends. Chosen in
   *  Settings for this device; null until then: Return breaks the line on a touch screen, as in the ChatGPT and
   *  Claude apps, and Enter sends elsewhere (enterSendsOn). Kept in a key of its own (ENTER_SENDS_STORAGE_KEY) */
  enterSends: boolean | null;
  autoSendQueued: boolean;
  /** true: a tab herdr still names by its number shows a few words of its first message (lib/tabLabels.ts); false keeps tabs as they are */
  autoTabNames: boolean;
  /** local patch 1: Settings → Chat → Copy selection as shown; off copies a chat selection as Markdown (markdownClipboard.ts) */
  copySelectionAsShown: boolean;
  composerArtifacts: boolean;
  composerPasteSend: boolean;
  composerAttachLongPaste: boolean;
  /** the Side conversations chip in an OMP pane's composer, listing what was asked and answered with `/btw`; off until
   *  chosen, so the composer's row stays minimal */
  composerBtw: boolean;
  /** on a touch screen, a chip above the message box offers the prompt the agent suggests next.
   * Not `showSuggestionChip`: that key was on by default until 0.4.9 and is still stored on phones */
  suggestionChip: boolean;
  showThinking: boolean;
  expandThinking: boolean;
  foldWork: boolean;
  foldUpdates: boolean;
  keepScreenOn: boolean;
  language: LanguageSetting;
  alertsOn: boolean;
  alertInput: boolean;
  alertDone: DoneAlerts;
  /** an open tab chimes for the same alerts (lib/alertSound.ts), heard also when a Focus silences notifications; off until chosen */
  alertSound: boolean;
  quickReplies: string[];
  showQuickReplies: boolean;
  /** the plan meters beside Settings in the sidebar (GET /api/usage); off until chosen, as it sends this PC's sign-ins out */
  showUsage: boolean;
  /** pull requests from each PC's gh: the sidebar's PR badges, the header's Pull requests button and the Files dialog's Pull request tab; on until turned off */
  showPullRequests: boolean;
  usageCount: UsageCount;
  usageGlance: UsageGlance;
  usageSort: UsageSort;
  /** `"*"` merges this PC with every connected PC; `""` reads only this PC; otherwise a PC's server_id or roster id */
  usageSource: string;
  defaultView: DefaultView;
  usageOrder: string[];
  usageHidden: string[];
  /** the microphone button in the composer and the terminal input line; nothing is recorded until it is pressed */
  voiceInput: VoiceButton;
  voiceLanguage: DictationLanguage;
  voiceEngine: VoiceEngineChoice;
  voicePolishChat: boolean;
  voicePolishTerminal: boolean;
  wrapCode: boolean;
  editTextFiles: boolean;
  reopenFileOnReturn: boolean;
  diffStyle: DiffStyle;
  fileOpen: FileOpenTarget;
  filesPanel: boolean;
  webLinks: WebLinkTarget;
  reuseExternalLinkTab: boolean;
  /** the mode a Claude Code started from the new workspace, tab and worktree dialogs runs in (lib/agentLaunchMode.ts); default adds no flag */
  claudeLaunchMode: ClaudeLaunchMode;
  /** the same for Codex: a sandbox and approval preset */
  codexLaunchMode: CodexLaunchMode;
  /** the model (`--model`) a Claude Code started from those dialogs is filled in with; "" is its own (lib/agentLaunchMode.ts launchDefaults) */
  claudeLaunchModel: string;
  /** the same for its effort level (`--effort`) */
  claudeLaunchEffort: (typeof CLAUDE_EFFORTS)[number] | "";
  /** the same for Codex's model (`--model`) */
  codexLaunchModel: string;
  /** and Codex's effort (`-c model_reasoning_effort=`) */
  codexLaunchEffort: (typeof CODEX_EFFORTS)[number] | "";
  /** Settings -> Agents -> pi: a pi this PC's server starts asks before each shell command (apps/host/approvals/pi.ts); off, it gets no approval extension */
  piApprovals: boolean;
  /** Settings -> Permissions: the permission flag each other agent starts with from Ovis (lib/agentLaunchMode.ts AGENT_PERMISSIONS); an agent absent adds none */
  agentPermissions: AgentPermissions;
  /** Settings -> Models: the model and effort each agent other than Claude Code and Codex starts with (lib/agentLaunchMode.ts) */
  agentModels: LaunchDefaultsByAgent;
}

export const DIFF_STYLES = ["unified", "split"] as const;
export type DiffStyle = (typeof DIFF_STYLES)[number];

export const TERMINAL_FONT_DEFAULT_DESKTOP = 14;
export const TERMINAL_FONT_DEFAULT_MOBILE = 12;
export const TERMINAL_LINE_HEIGHT_DEFAULT_DESKTOP = 1.1;
export const TERMINAL_LINE_HEIGHT_DEFAULT_MOBILE = 1.0;

export const DEFAULT_SETTINGS: Settings = {
  terminalInputMode: "auto",
  keyBarExtras: ["alt"],
  keyBarItems: DEFAULT_KEY_BAR_ITEMS,
  keyBarCustomItems: null,
  keyBarOwnKeys: [],
  keyBarRevision: 0,
  keyBarCustomStyle: "full",
  shortcutOverrides: {},
  herdrPrefixKeys: false,
  theme: "system",
  density: "comfortable",
  phoneTabs: "row",
  sidebarRows: "one",
  sidebarFilter: false,
  sidebarContext: false,
  foldHelpers: false,
  sidebarAgentTree: false,
  sidebarHideAgentsList: false,
  sidebarListSwitch: false,
  sidebarLists: "all",
  pcLoad: null,
  agentOrder: "waiting",
  agentGroups: false,
  agentGroupSort: "wait",
  agentSort: { by: "order", reverse: false },
  agentMarks: "color",
  agentLocks: false,
  opencodeParentEnds: false,
  ompHeldFiles: false,
  restoreReplacedServer: false,
  restoreLostScreen: false,
  lockedAgents: [],
  pinnedTabs: [],
  agentNamedGroups: false,
  agentGroupNames: [],
  agentGroupOf: {},
  statusIndicators: "classic",
  workingStyle: "wool",
  palette: DEFAULT_THEME,
  paletteLight: DEFAULT_THEME,
  paletteDark: DEFAULT_THEME,
  darkTheme: DEFAULT_THEME,
  lightTheme: DEFAULT_THEME,
  customThemes: NO_CUSTOM_THEMES,
  markdownStyle: DEFAULT_MARKDOWN_STYLE,
  terminalFontSize: null,
  terminalLineHeight: null,
  terminalWheelSpeed: 1,
  terminalFontFamily: "",
  paneClipboard: true,
  terminalImages: null,
  terminalScrollbackMb: null,
  predictiveEcho: "off",
  predictiveEchoUnderline: true,
  terminalRenderer: "auto",
  terminalAttachButton: false,
  terminalKeyboardOnRequest: false,
  terminalFoldKeyBar: false,
  chatKeyRow: false,
  terminalDoubleTapPaste: false,
  keyBarHaptics: false,
  terminalSecretField: null,
  terminalMirrorWrap: null,
  terminalDisplayMode: "fit",
  releasePaneAway: false,
  followHerdrFocus: false,
  codexDrag: false,
  sidebarPeek: false,
  sidebarBackgroundWorkspaces: false,
  chatFontSize: null,
  fileFontSize: null,
  fileFontBase: null,
  chatFontFamily: "",
  uiFontSize: null,
  uiFontFamily: "",
  chatWidth: "default",
  enterSends: null,
  autoSendQueued: true,
  autoTabNames: true,
  copySelectionAsShown: false,
  composerArtifacts: false,
  composerPasteSend: false,
  composerAttachLongPaste: true,
  composerBtw: false,
  suggestionChip: false,
  showThinking: false,
  expandThinking: false,
  foldWork: true,
  foldUpdates: false,
  keepScreenOn: false,
  language: "system",
  alertsOn: true,
  alertInput: true,
  alertDone: "long",
  alertSound: false,
  quickReplies: ["continue", "yes", "no", "commit and push", "retry"],
  showQuickReplies: false,
  showUsage: false,
  showPullRequests: true,
  usageCount: "left",
  usageGlance: "session",
  usageSort: "manual",
  usageSource: "*",
  defaultView: "auto",
  usageOrder: [],
  usageHidden: [],
  voiceInput: "off",
  voiceLanguage: "auto",
  voiceEngine: "auto",
  voicePolishChat: true,
  voicePolishTerminal: false,
  wrapCode: false,
  editTextFiles: false,
  reopenFileOnReturn: false,
  diffStyle: "unified",
  fileOpen: "popup",
  filesPanel: false,
  webLinks: "tab",
  reuseExternalLinkTab: false,
  claudeLaunchMode: "default",
  codexLaunchMode: "default",
  claudeLaunchModel: "",
  claudeLaunchEffort: "",
  codexLaunchModel: "",
  codexLaunchEffort: "",
  piApprovals: true,
  agentPermissions: {},
  agentModels: {},
};
