import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { AGENT_GROUP_SORTS } from "../../../../packages/protocol/attention.ts";
import { SETTINGS_LIST } from "../../../../packages/protocol/telemetry-notice.ts";
import { countedSetting, settingsOfList, TELEMETRY_SETTING_NAMES, type TelemetrySettingName } from "../../../../packages/protocol/telemetry-settings.ts";
import { CLAUDE_EFFORTS, CLAUDE_LAUNCH_MODES, CODEX_EFFORTS, CODEX_LAUNCH_MODES } from "./agentLaunchMode.ts";
import { RENDERER_CHOICES } from "../../../../packages/terminal/ghostty/rendererPick.ts";
import { LANGUAGE_SETTINGS } from "../../../../next/bridge/lib/i18n/language.ts";
import { CHAT_WIDTHS, DEFAULT_SETTINGS, TERMINAL_DISPLAY_MODES, WORKING_STYLES, type Settings } from "./settings-model.ts";
import { sanitizeSettings } from "./settings-sanitize.ts";
import { chatFontSize, defaultTerminalFontSize, defaultTerminalLineHeight, uiFontSize } from "./settings.ts";
import { changedSettings, NOT_COUNTED, type CountingDevice } from "./settingsCounting.ts";
import { MARKDOWN_STYLES } from "./themeBoot.ts";
import { PREDICTIVE_ECHO_CHOICES } from "../../../../packages/terminal/terminalInput/predict.ts";
import { THEME_IDS } from "./themes.ts";

const phone: CountingDevice = { touch: true, narrow: true, smallTerminal: true, core: false };
const computer: CountingDevice = { touch: false, narrow: false, smallTerminal: false, core: false };
const changed = (patch: Partial<Settings>, device = computer) => changedSettings({ ...DEFAULT_SETTINGS, ...patch }, device);

/**
 * What each list of settings counts for the first time, or anew, with the default it had when that list was made (a long one
 * as a hash). A line here is history: where this test fails, a setting's default changed, or the setting is new. Then raise
 * SETTINGS_LIST (packages/protocol/telemetry-notice.ts), give the setting that number as its `since`, and add its line under
 * a new list below; a setting that is gone gets null there. Editing an old line instead mixes two meanings in one count:
 * whoever had chosen what is now the default would read as never having changed it.
 */
const LISTS: Readonly<Record<number, Readonly<Record<string, string | null>>>> = {
  1: {
    agentGroupNames: "[]", agentGroupSort: '"wait"', agentGroups: "false", agentLocks: "false", agentMarks: '"color"', agentModels: "{}", agentNamedGroups: "false",
    agentOrder: '"waiting"', agentPermissions: "{}", agentSort: '{"by":"order","reverse":false}', alertDone: '"long"', alertInput: "true", alertSound: "false",
    alertsOn: "true", autoSendQueued: "true", autoTabNames: "true", chatFontFamily: '""', chatFontSize: "14", chatKeyRow: "false", chatWidth: '"default"',
    claudeLaunchEffort: '""', claudeLaunchMode: '"default"', claudeLaunchModel: '""', codexDrag: "false", codexLaunchEffort: '""', codexLaunchMode: '"default"',
    codexLaunchModel: '""', composerArtifacts: "false", composerAttachLongPaste: "true", composerBtw: "false", composerPasteSend: "false",
    customThemes: '{"themes":[],"dark":null,"light":null}', darkTheme: '"codex"', defaultView: '"auto"', density: '"comfortable"', diffStyle: '"unified"',
    editTextFiles: "false", enterSends: "null", expandThinking: "false", fileFontSize: "14", foldHelpers: "false", foldUpdates: "false", foldWork: "true",
    followHerdrFocus: "false", herdrPrefixKeys: "false", keepScreenOn: "false", keyBarCustomStyle: '"full"', keyBarHaptics: "false", keyBarItems: "c64fb31665bd",
    keyBarOwnKeys: "[]", language: '"system"', lightTheme: '"codex"', markdownStyle: '"editorial"', ompHeldFiles: "false", opencodeParentEnds: "false",
    paneClipboard: "true", pcLoad: "null", phoneTabs: '"row"', piApprovals: "true", predictiveEcho: '"off"', predictiveEchoUnderline: "true",
    quickReplies: '["continue","yes","no","commit and push","retry"]', releasePaneAway: "false", reopenFileOnReturn: "false", restoreLostScreen: "false",
    reuseExternalLinkTab: "false", shortcutOverrides: "{}", showPullRequests: "true", showQuickReplies: "false", showThinking: "false", showUsage: "false",
    sidebarAgentTree: "false", sidebarBackgroundWorkspaces: "false", sidebarContext: "false", sidebarFilter: "false", sidebarHideAgentsList: "false",
    sidebarListSwitch: "false", sidebarLists: '"all"', sidebarPeek: "false", sidebarRows: '"one"', statusIndicators: '"classic"', suggestionChip: "false",
    terminalAttachButton: "false", terminalDisplayMode: '"fit"', terminalDoubleTapPaste: "false", terminalFoldKeyBar: "false", terminalFontFamily: '""',
    terminalFontSize: "[13,14]", terminalImages: "null", terminalInputMode: '"auto"', terminalKeyboardOnRequest: "false", terminalLineHeight: "[1,1.1]",
    terminalMirrorWrap: "null", terminalRenderer: '"auto"', terminalScrollbackMb: "null", terminalSecretField: "null", terminalWheelSpeed: "1", theme: '"system"',
    uiFontFamily: '""', uiFontSize: "[14,13]", usageCount: '"left"', usageGlance: '"session"', usageHidden: "[]", usageOrder: "[]", usageSort: '"manual"',
    usageSource: '"*"', webLinks: '"tab"', workingStyle: '"wool"', wrapCode: "false",
  },
  2: {
    collie: "false", fileOpen: '"split"', showDelegatedTasks: "false",
  },
};

/** what the default of a setting without a value of its own is, per device */
const BY_DEVICE: Partial<Record<TelemetrySettingName, unknown>> = {
  uiFontSize: [uiFontSize(DEFAULT_SETTINGS), uiFontSize({ ...DEFAULT_SETTINGS, density: "compact" })], chatFontSize: chatFontSize(DEFAULT_SETTINGS), fileFontSize: chatFontSize(DEFAULT_SETTINGS),
  terminalFontSize: [defaultTerminalFontSize(true), defaultTerminalFontSize(false)],
  terminalLineHeight: [defaultTerminalLineHeight(true), defaultTerminalLineHeight(false)],
};

const DEFAULTS: Readonly<Record<string, unknown>> = { ...DEFAULT_SETTINGS };
function defaultNow(name: TelemetrySettingName): string {
  const value = JSON.stringify(BY_DEVICE[name] ?? DEFAULTS[name]);
  return value.length > 60 ? createHash("sha256").update(value).digest("hex").slice(0, 12) : value;
}

describe("the settings that are counted", () => {
  test("every setting is counted or has a reason, never both", () => {
    const settings = Object.keys(DEFAULT_SETTINGS);
    const unsaid = settings.filter((name) => !settingsOfList(SETTINGS_LIST).includes(name as TelemetrySettingName) && !Object.hasOwn(NOT_COUNTED, name));
    expect(unsaid).toEqual([]);
    expect(Object.keys(NOT_COUNTED).filter((name) => TELEMETRY_SETTING_NAMES.includes(name as TelemetrySettingName))).toEqual([]);
    expect(Object.values(NOT_COUNTED).every((reason) => reason.length > 20)).toBe(true);
  });

  test("a list's defaults stay as they were when it was made", () => {
    const lists = Object.keys(LISTS).map(Number).filter((list) => list <= SETTINGS_LIST).sort((a, b) => a - b);
    expect(lists.at(-1)).toBe(SETTINGS_LIST);
    const last: Record<string, { list: number; default: string | null }> = {};
    for (const list of lists) for (const [name, was] of Object.entries(LISTS[list]!)) last[name] = { list, default: was };
    const now = Object.fromEntries(settingsOfList(SETTINGS_LIST).map((name) => [name, { list: countedSetting(name).since, default: defaultNow(name) }]));
    const kept = Object.fromEntries(Object.entries(last).filter(([, was]) => was.default !== null));
    expect(kept).toEqual(now);
  });
});

describe("which settings are told as changed", () => {
  test("none on a device at its defaults, whatever the device decides by itself", () => {
    for (const touch of [true, false]) for (const narrow of [true, false]) for (const smallTerminal of [true, false]) for (const core of [true, false]) {
      const device = { touch, narrow, smallTerminal, core };
      expect(changedSettings(DEFAULT_SETTINGS, device)).toEqual({});
      expect(changedSettings(sanitizeSettings({ ...DEFAULT_SETTINGS }), device)).toEqual({});
      // the picker writes the value a device would have by itself: no change either
      expect(changedSettings({
        ...DEFAULT_SETTINGS, enterSends: !touch, terminalSecretField: touch, terminalMirrorWrap: narrow, terminalImages: core, terminalScrollbackMb: 10,
        terminalFontSize: defaultTerminalFontSize(smallTerminal), terminalLineHeight: defaultTerminalLineHeight(smallTerminal), terminalInputMode: "direct",
      }, device)).toEqual({});
    }
  });

  test("the choice goes along as a fixed word where the setting has them", () => {
    expect(changed({ theme: "light", markdownStyle: "plain", statusIndicators: "symbols", language: "ko", darkTheme: "tokyo-night" }))
      .toEqual({ theme: "light", markdownStyle: "plain", statusIndicators: "symbols", language: "ko", darkTheme: "tokyo-night" });
    expect(changed({ terminalWheelSpeed: 5, terminalScrollbackMb: 50, chatFontSize: 9, terminalFontSize: 22 }))
      .toEqual({ terminalWheelSpeed: "4_to_6", terminalScrollbackMb: "50_mb", chatFontSize: "smaller", terminalFontSize: "larger" });
    // a file size the chat has too by now still scales the source, unless both were chosen alike
    const file = { fileFontSize: 18, chatFontSize: 18 };
    expect(changed({ ...file, fileFontBase: { size: 18, chat: 14, ui: 14 } })).toEqual({ fileFontSize: "larger", chatFontSize: "larger" });
    expect(changed({ ...file, fileFontBase: { size: 18, chat: 18, ui: 14 } })).toEqual({ chatFontSize: "larger" });
    expect(changed(file)).toEqual({ chatFontSize: "larger" });
    expect(changed({ agentSort: { by: "name", reverse: true } })).toEqual({ agentSort: "name_reversed" });
    expect(changed({ enterSends: true }, phone)).toEqual({ enterSends: "on" });
    expect(changed({ enterSends: false })).toEqual({ enterSends: "off" });
    expect(changed({ sidebarFilter: true, alertsOn: false })).toEqual({ sidebarFilter: null, alertsOn: null });
  });

  test("the status signs that only the new screens have are told for whatever stands beside them", () => {
    for (const statusIndicators of ["classic", "dots"] as const) for (const ownSigns of ["herdr", "earlier"] as const) expect(changedSettings({ ...DEFAULT_SETTINGS, statusIndicators }, { touch: false, narrow: false, smallTerminal: false, core: false, ownSigns })).toEqual({ statusIndicators: ownSigns });
  });

  test("nothing a person typed, no name and no PC leaves as a word", () => {
    const secret = "Kim-secret-9000";
    const told = changed({
      uiFontFamily: secret, chatFontFamily: secret, terminalFontFamily: secret, quickReplies: [secret], shortcutOverrides: { palette: secret } as unknown as Settings["shortcutOverrides"],
      claudeLaunchModel: secret, codexLaunchModel: secret, agentModels: { pi: { model: secret } } as unknown as Settings["agentModels"], usageSource: secret,
      usageOrder: [secret], usageHidden: [secret], agentGroupNames: [secret], agentGroupOf: { [secret]: secret } as unknown as Settings["agentGroupOf"], pinnedTabs: [secret] as unknown as Settings["pinnedTabs"],
      language: secret as Settings["language"], darkTheme: secret as Settings["darkTheme"],
    });
    expect(JSON.stringify(told)).not.toContain(secret);
    expect(told).toMatchObject({ uiFontFamily: null, quickReplies: null, usageSource: "one_pc", darkTheme: null });
    expect(Object.keys(told)).not.toContain("pinnedTabs");
  });

  test("every word is a value the setting takes, and every choice of a list has its word", () => {
    const plain: Partial<Record<TelemetrySettingName, readonly string[]>> = {
      darkTheme: THEME_IDS, lightTheme: THEME_IDS,
      markdownStyle: MARKDOWN_STYLES, workingStyle: WORKING_STYLES, chatWidth: CHAT_WIDTHS, language: LANGUAGE_SETTINGS, agentGroupSort: AGENT_GROUP_SORTS,
      predictiveEcho: PREDICTIVE_ECHO_CHOICES, terminalRenderer: RENDERER_CHOICES, terminalDisplayMode: TERMINAL_DISPLAY_MODES,
      claudeLaunchMode: CLAUDE_LAUNCH_MODES, codexLaunchMode: CODEX_LAUNCH_MODES, claudeLaunchEffort: CLAUDE_EFFORTS, codexLaunchEffort: CODEX_EFFORTS,
    };
    for (const [name, choices] of Object.entries(plain) as [TelemetrySettingName & keyof Settings, readonly string[]][]) {
      for (const choice of choices) {
        if (choice === DEFAULT_SETTINGS[name]) continue;
        expect([name, choice, changed({ [name]: choice })]).toEqual([name, choice, { [name]: choice }]);
      }
    }
    for (const name of ["theme", "statusIndicators", "sidebarLists", "agentOrder", "defaultView", "alertDone", "usageSort", ...Object.keys(plain)] as (TelemetrySettingName & keyof Settings)[]) {
      // "Herdr app" and "Earlier Ovis" stand in a key of their own, which older apps leave alone
      for (const word of (countedSetting(name).words ?? []).filter((word) => name !== "statusIndicators" || !["herdr", "earlier"].includes(word))) expect([name, sanitizeSettings({ [name]: word })[name] as unknown]).toEqual([name, word]);
    }
  });
});
