import { SETTINGS, type Setting } from "../../../packages/wire/counted.ts";
import { DEFAULT_KEY_BAR_LAYOUT, keyBarLayoutOf } from "../../../packages/terminal/index.ts";
import { isOrdered, orderNow } from "./agent-order.ts";
import { chatSettings } from "./chat/settings.ts";
import { alertsOf, alertsOff, all, chatSize, fileSize, saved, settings, touch, uiSize } from "./settings.ts";
import { barNow, barStyle, DEFAULT_SIZE, smallScreen, terminalSettings } from "./terminal/settings.ts";

/** A word of the setting's own (counted.ts); null for one that is not as it came, of which no more is told, and undefined for one that is. */
type Told<Of extends Setting> = typeof SETTINGS[Of][number] | null | undefined;
const not = (as: boolean): null | undefined => as ? undefined : null, is = (on: boolean): null | undefined => not(!on);
const size = (chosen: number, usual: number): "smaller" | "larger" | undefined => chosen === usual ? undefined : chosen < usual ? "smaller" : "larger";
const chose = (on: boolean, usual: boolean): "on" | "off" | undefined => on === usual ? undefined : on ? "on" : "off";
const text = (value: unknown): null | undefined => is(typeof value === "string" && value !== "");
const kept = (key: string): null | undefined => is(saved(key) === true);

/** What each setting of this device is told as. How it came may depend on the device: what that would have by itself is no choice of anybody's. */
const TOLD: { readonly [Of in Setting]: () => Told<Of> } = {
  workingStyle: () => settings.workingStyle === "wool" ? undefined : settings.workingStyle,
  foldHelpers: () => is(settings.foldHelpers),
  sidebarBackgroundWorkspaces: () => is(settings.separateBackground),
  foldWork: () => chatSettings.collapse === "updates" ? undefined : chatSettings.collapse,
  webLinks: () => settings.webLinks === "tab" ? "tab" : undefined,
  chatKeyRow: () => is(chatSettings.keyRow),
  density: () => is(all["density"] === "compact"),
  uiFontSize: () => size(uiSize(), all["density"] === "compact" ? 13 : 14),
  uiFontFamily: () => { const family = saved("ovis:ui-font"); return family === "system-ui" ? "system" : family === '"Noto Sans"' ? "noto" : text(family); },
  chatFontSize: () => size(chatSize() ?? uiSize(), uiSize()),
  chatFontFamily: () => text(all["chatFontFamily"]),
  terminalFontSize: () => size(terminalSettings.size, DEFAULT_SIZE),
  terminalFontFamily: () => text(all["terminalFontFamily"]),
  terminalLineHeight: () => size(terminalSettings.lineHeight, smallScreen.matches ? 1 : 1.1),
  fileFontSize: () => size(fileSize() ?? chatSize() ?? uiSize(), chatSize() ?? uiSize()),
  listOrder: () => { const { by } = orderNow(); return !isOrdered() || by === "state" ? undefined : by; },
  listOrderWithin: () => { const { within } = orderNow(); return !isOrdered() || within === "recent" ? undefined : within; },
  listOrderReverse: () => is(isOrdered() && orderNow().reverse),
  sidebarPeek: () => is(all["sidebarPeek"] === true),
  sidebarContext: () => kept("ovis:sidebar-context"),
  sidebarAgentTree: () => kept("ovis:sidebar-agent-tree"),
  sidebarHideAgentsList: () => kept("ovis:sidebar-hide-agents-list"),
  statusIndicators: () => settings.signs === "herdr" ? undefined : settings.signs,
  hiddenPcs: () => is(settings.hiddenPcs.length > 0),
  pcOrder: () => is(settings.pcOrder.length > 0),
  pcLoad: () => not(settings.pcLoad),
  defaultView: () => settings.opensWith ?? undefined,
  newTabButton: () => settings.newTab === "terminal" ? undefined : settings.newTab,
  expandThinking: () => is(chatSettings.thoughtsOpen),
  chatWidth: () => settings.chatWidth ?? undefined,
  showDelegatedTasks: () => is(chatSettings.handed),
  enterSends: () => chose(chatSettings.enterSends, !touch),
  composerAttachLongPaste: () => not(chatSettings.longPaste),
  composerArtifacts: () => is(chatSettings.artifacts),
  composerBtw: () => is(chatSettings.sides),
  suggestionChip: () => is(chatSettings.suggests),
  fileOpen: () => is(settings.opensLarge),
  wrapCode: () => is(settings.wraps),
  diffStyle: () => is(settings.besides),
  terminalInputMode: () => is(terminalSettings.line),
  terminalDisplayMode: () => terminalSettings.wide === (touch ? "wrap" : "fit") ? undefined : terminalSettings.wide,
  releasePaneAway: () => is(terminalSettings.shares),
  followHerdrFocus: () => is(terminalSettings.follows),
  terminalWheelSpeed: () => { const speed = terminalSettings.wheelSpeed; return speed <= 1 ? undefined : speed <= 3 ? "2_to_3" : speed <= 6 ? "4_to_6" : "7_to_10"; },
  terminalSecretField: () => chose(terminalSettings.hiddenField, touch),
  paneClipboard: () => not(terminalSettings.copies),
  terminalImages: () => not(terminalSettings.pictures ?? true),
  codexDrag: () => is(terminalSettings.codexDrag),
  keyBarItems: () => { const layout = keyBarLayoutOf(terminalSettings.bar); return layout === DEFAULT_KEY_BAR_LAYOUT ? undefined : layout; },
  keyBarOwnKeys: () => is(barNow().keyBarOwnKeys.length > 0),
  keyBarCustomStyle: () => is(barStyle() === "lean"),
  terminalKeyboardOnRequest: () => is(terminalSettings.keyboardOnRequest),
  terminalFoldKeyBar: () => is(terminalSettings.foldBar),
  terminalAttachButton: () => is(terminalSettings.attaches),
  terminalDoubleTapPaste: () => is(terminalSettings.tapsPaste),
  keyBarHaptics: () => is(terminalSettings.haptics),
  shortcutOverrides: () => is(Object.keys(settings.keys).length > 0),
  herdrPrefixKeys: () => is(settings.herdrKeys),
  alertsOn: () => is(alertsOff()),
  alertSound: () => is(settings.sound),
  alertInput: () => not(alertsOf.question),
  // one that follows the questions was not chosen by itself
  alertPermission: () => not(alertsOf.permission === alertsOf.question),
  alertError: () => not(alertsOf.error),
  alertDone: () => alertsOf.done === "long" ? undefined : alertsOf.done,
  alertWorkers: () => is(alertsOf.workers),
  alertPcs: () => is(settings.silentPcs.length > 0),
  agentMoves: () => settings.agentMoves === "full" ? undefined : settings.agentMoves,
  keepScreenOn: () => is(settings.staysLit),
};

/** The settings of this device that are not as they came. */
export const changed = (): Record<string, string | null> => Object.fromEntries((Object.keys(SETTINGS) as Setting[]).flatMap((name) => { const told = TOLD[name](); return told === undefined ? [] : [[name, told]]; }));
