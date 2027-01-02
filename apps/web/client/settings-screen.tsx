import { ALargeSmall, AppWindow, ArrowLeft, Bell, BellOff, BellRing, Bot, Brain, Check, ChevronRight, CircleCheck, CircleDot, ClipboardPaste, Copy, CornerDownLeft, ExternalLink, EyeOff, FileDown, FileType, FlaskConical, FolderTree, Forward, Gauge, GitBranch, GitPullRequest, Globe, Heading, Image, Info, Keyboard, KeyRound, Languages, Layers, LayoutList, Lightbulb, Link, ListCollapse, ListEnd, ListPlus, ListTree, Loader, type LucideIcon, MessageCircleQuestionMark, MessageSquareText, Monitor, Moon, Mouse, MoveHorizontal, MoveVertical, Palette, PanelBottom, PanelLeft, PanelRight, PanelTop, Plus, RectangleEllipsis, Reply, Rows2, Search, Server, ShieldCheck, SlidersHorizontal, Smartphone, SquarePlus, SquareTerminal, Sun, TextCursorInput, Timer, TriangleAlert, Type, UnfoldVertical, Volume2, VolumeX, WrapText, X } from "lucide-react";
import { Fragment, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { DEFAULT_KEY_BAR_LAYOUT, editKeyBar, type KeyBarEdit, keyBarEditRefusal, keyBarItemId, keyBarItemLabel, type KeyBarLayout, keyBarLayoutOf } from "../../../packages/terminal/index.ts";
import { type Tried, tryAlert } from "./alert-try.ts";
import { alertsNow, byPhone, canAlert, permission, TURNED, turnOff, turnOn, turnOnAnew, turnsHere } from "./alerts.ts";
import { Awaited } from "./awaited.tsx";
import { WorkingMark } from "./chat/billowing.tsx";
import { chatSettings, DEFAULT_REPLIES } from "./chat/settings.ts";
import { go } from "./go.ts";
import { install, offerNow, onOffer } from "./install-app.ts";
import { later, useStands } from "./later.ts";
import type { ScreenProps } from "./main.tsx";
import { ONE_SIDED } from "./one-sided.ts";
import { Clear, matching, SEARCH, StatusSign, TOOL } from "./parts.tsx";
import type { PcView } from "./pc.ts";
import { ownOf, pcOf } from "./pcs.ts";
import { BTN, BTN_GHOST, BTN_PRIMARY, CARD, Card, Choice, Fold, folded, FontField, Found, INPUT, KEY_ICONS, Part, Row, Segmented, Sought, Stepper, stepRadio, SwitchRow, Toggle, useSought, Words } from "./settings-parts.tsx";
import { HerdrRow } from "./settings-herdr.tsx";
import { groupNow } from "./earlier-link.ts";
import { landAt } from "./settings-landing.ts";
import { alertsOf, alertsOff, all, chatSize, chosen, fields, fileSize, heard, saved, set as save, setAlerts, type SettingName, settings, settingsVersion, speaks, subscribeSettings, touch, uiSize } from "./settings.ts";
import { askAgain, discardFailed, editThemes, retrySave, sharedValue, syncPc, useSaveState } from "./settings-sync.ts";
import { ThemeFile, useBrought } from "./settings-theme-files.tsx";
import { CountsRow, VersionRow } from "./settings-update.tsx";
import { barNow, DEFAULT_SIZE, keepBar, SIZES, smallScreen, terminalSettings } from "./terminal/settings.ts";
import { shows, use, used, type Use } from "./used.ts";
import { HOME, NARROW, reloadLanguage } from "./way.ts";
import { isOutdated, t } from "./words.ts";
import type { SettingsWords } from "./words/settings/en.ts";
import { alongWith } from "./twin-themes.ts";
/** The rows of the appearance and of the terminal: what each is counted as, which says who saw it and who changed it, and its sign. */
const ROWS = {
  theme: ["preference_theme", Palette],
  language: ["preference_language", Languages],
  uiFontSize: ["preference_ui_size", ALargeSmall],
  terminalFontSize: ["preference_terminal_size", SquareTerminal],
  sidebarRows: ["preference_sidebar_rows", Rows2],
  showThinking: ["preference_thinking", Brain],
  density: ["preference_density", UnfoldVertical],
  uiFontFamily: ["preference_ui_font", Type],
  terminalFontFamily: ["preference_terminal_font", SquareTerminal],
  chatFontFamily: ["preference_chat_font", MessageSquareText],
  chatFontSize: ["preference_chat_font", MessageSquareText],
  terminalLineHeight: ["preference_line_height", MoveVertical],
  autoTabNames: ["preference_tab_names", PanelTop],
  autoWorktreeNames: ["preference_worktree_names", GitBranch],
  sidebarPeek: ["preference_sidebar_peek", PanelLeft],
  sidebarBackgroundWorkspaces: ["preference_background_workspaces", Layers],
  foldHelpers: ["preference_fold_helpers", ListTree],
  agentMarks: ["preference_agent_marks", Bot],
  sidebarContext: ["preference_context_left", Gauge],
  sidebarAgentTree: ["preference_agent_tree", FolderTree],
  sidebarHideAgentsList: ["preference_agents_hidden", EyeOff],
  statusIndicators: ["preference_status_signs", CircleDot],
  defaultView: ["preference_default_view", AppWindow],
  chatWidth: ["preference_chat_width", MoveHorizontal],
  foldWork: ["preference_collapse", ListCollapse],
  showDelegatedTasks: ["preference_delegated", Forward],
  newTabButton: ["preference_new_tab", SquarePlus],
  markdownStyle: ["preference_markdown", Heading],
  workingStyle: ["preference_working_style", Loader],
  enterSends: ["preference_enter_sends", CornerDownLeft],
  autoSendQueued: ["preference_queue", ListEnd],
  composerAttachLongPaste: ["preference_long_paste", ClipboardPaste],
  composerArtifacts: ["preference_artifacts", LayoutList],
  suggestionChip: ["preference_suggestions", Lightbulb],
  showQuickReplies: ["preference_quick_replies", Reply],
  fileFontSize: ["preference_file_size", FileType],
  fileOpen: ["preference_file_open", PanelRight],
  webLinks: ["preference_web_links", Link],
  wrapCode: ["preference_wrap_lines", WrapText],
  terminalInputMode: ["preference_input_mode", TextCursorInput],
  terminalDisplayMode: ["preference_display_mode", WrapText],
  releasePaneAway: ["preference_herdr_window", AppWindow],
  terminalWheelSpeed: ["preference_wheel_speed", Mouse],
  terminalSecretField: ["preference_password_field", KeyRound],
  paneClipboard: ["preference_clipboard", Copy],
  terminalImages: ["preference_images", Image],
  keyBarItems: ["preference_bar_layout", Smartphone],
} as const satisfies Partial<Record<SettingName, readonly [Use, LucideIcon]>>;
const rowOf = (name: keyof typeof ROWS) => { const [measure, Icon] = ROWS[name]; return { measure, mark: <Icon size={16} className="text-dim" /> }; };
/** The same of the alerts, whose settings are kept in a record of their own. */
const ALERT_ROWS = {
  alertsOn: ["preference_alerts", Bell],
  alertSound: ["preference_alert_sound", Volume2],
  alertInput: ["preference_alert_input", MessageCircleQuestionMark],
  alertPermission: ["preference_alert_permission", ShieldCheck],
  alertError: ["preference_alert_error", TriangleAlert],
  alertDone: ["preference_alert_done", CircleCheck],
  alertWorkers: ["preference_alert_workers", Forward],
  alertPcs: ["preference_alert_pcs", Server],
} as const satisfies Record<string, readonly [Use, LucideIcon]>;
const alertRow = (name: keyof typeof ALERT_ROWS) => { const [measure, Icon] = ALERT_ROWS[name]; return { measure, mark: <Icon size={16} className="text-dim" /> }; };
/** Only an edit here counts as a choice, never receiving a choice from another device or pairing a theme with its twin. */
const measures: Partial<Record<SettingName, Use>> = { ...Object.fromEntries(Object.entries(ROWS).map(([name, [use]]) => [name, use])), chatKeyRow: "preference_chat_keys" };
const set: typeof save = (name, value, pc) => {
  const count = measures[name];
  if (count) used(count);
  save(name, value, pc);
};
type Group = keyof SettingsWords["groups"];
type ThemeKey = keyof SettingsWords["themes"];
/** The pages in their order: how Ovis looks and speaks up, what works in it, where that runs, and the rest. */
const PAGES: readonly (readonly [Group, LucideIcon])[] = [
  ["appearance", Palette], ["alerts", Bell], ["shortcuts", Keyboard],
  ["agents", Bot], ["terminal", SquareTerminal], ["browser", Globe],
  ["devices", Server], ["github", GitPullRequest], ["runtime", Layers],
  ["experimental", FlaskConical], ["about", Info],
];
const GROUPS: readonly Group[] = PAGES.map(([id]) => id);
/** What was a page of its own once: the page it stands on now, and where. */
const WITHIN: Partial<Record<string, readonly [Group, string]>> = { chat: ["appearance", "conversation-more"], permissions: ["agents", "permissions"], models: ["agents", "permissions"], usage: ["agents", "usage"] };
const useAgentsPages = later(() => import("./settings-agents.tsx"), "first");
const AGENT_PAGES = new Set<Group>(["agents", "browser", "runtime", "experimental"]);
const LATER_PAGES = new Set<Group>(["shortcuts", "devices", "github"]);
const useShortcuts = later(() => import("./settings-shortcuts.tsx"), "first");
const Shortcuts = ({ w }: { w: SettingsWords }) => { const mod = useShortcuts(); useStands(mod !== null); return mod ? <mod.ShortcutsPage w={w} /> : <Awaited part={useShortcuts} />; };
const useEditor = later(() => import("./key-bar-editor.tsx"), "first"), KEY_BAR = `${HOME}/settings/key-bar`;
const LazyEditor = ({ w, children }: { w: SettingsWords; children: ReactNode }) => { const mod = useEditor(); useStands(mod !== null); return mod ? <mod.KeyBarEditor w={w}>{children}</mod.KeyBarEditor> : <Awaited part={useEditor} />; };
const useDevices = later(() => import("./settings-devices.tsx"), "first"), useGitHub = later(() => import("./settings-github.tsx"), "first");
const LazyDevices = (props: { pcs: readonly PcView[]; watchOnly: boolean; ofAccount: boolean; load: ReactNode; children: ReactNode }) => { const mod = useDevices(); /* the page of the account stands once that is known, and tells it by itself */ useStands(mod !== null && !props.ofAccount); return mod ? <mod.DevicesSettings {...props} /> : <Awaited part={useDevices} />; };
const LazyGitHub = (props: { pcs: readonly PcView[]; watchOnly: boolean }) => { const mod = useGitHub(); useStands(mod !== null); return mod ? <mod.GitHubSettings {...props} /> : <Awaited part={useGitHub} />; };
type Side = "dark" | "light";
/** The three that most people have, and two unlike them, each as it is on a dark and on a light screen. */
const THEMES: readonly Readonly<Partial<Record<Side, ThemeKey>>>[] = [{ dark: "codex", light: "codex" }, { dark: "amber", light: "amber" }, { dark: "catppuccin", light: "catppuccin-latte" }, { dark: "charcoal", light: "charcoal" }, { dark: "solarized", light: "solarized-light" }];
const PALETTES: Record<string, string> = {
  "black dark": "#000000 #000000 #21212b #59628c #7aa2f7 #c0caf5 #a9b1d6 #c7cbdd",
  "gruvbox dark": "#282828 #282828 #3c3836 #504945 #dba337 #ebdbb2 #d5c4a1 #e3dcca",
  "gruvbox-light light": "#fbf1c7 #fbf1c7 #ebdbb2 #d5c4a1 #076172 #3c3836 #504945 #3c3836",
  "one-dark dark": "#282c34 #282c34 #2c313a #3e4451 #71b7f1 #bdc4d1 #abb1bb #abb2bf",
  "one-light light": "#fafafa #fafafa #f0f0f1 #e5e5e6 #2f58b1 #383a42 #5a5c68 #383a42",
  "solarized dark": "#002b36 #002b36 #073642 #164b57 #83bde5 #abb9b9 #a9babc #93a1a1",
  "solarized-light light": "#fdf6e3 #fdf6e3 #eee8d5 #c9dcdf #1a6091 #4c5f67 #505e60 #51636a",
  "kanagawa dark": "#1f1f28 #1f1f28 #2a2a37 #363646 #8aa5dc #dcd7ba #c8c3aa #dad7c4",
  "kanagawa-lotus light": "#f2ecbc #f2ecbc #dcd5ac #c9cbd1 #3e547c #525262 #43436c #545463",
  "rose-pine dark": "#191724 #191724 #1f1d2e #3b344b #c4a7e7 #e0def4 #c8c5dc #e0def1",
  "rose-pine-dawn light": "#faf4ed #faf4ed #f2e9e1 #e3d9cf #655576 #464261 #5e5976 #464554",
  "dracula dark": "#282a36 #282a36 #44475a #6272a4 #cdadfa #f8f8f2 #d2d2dc #f8f8f2",
  "nord dark": "#2e3440 #2e3440 #3b4252 #4c566a #99c9d7 #eceff4 #d8dee9 #eceff4",
  "vesper dark": "#101010 #1a1a1a #232323 #5c5c5c #ffc799 #ffffff #a4a4a4 #ffffff",
  "amber dark": "#12100e #181613 #211e1a #2d2924 #f0a830 #d8d0c3 #9b9183 #e8e0d3", "amber light": "#eeeae2 #faf8f3 #f2eee6 #dcd4c6 #8c5000 #2a251f #685e52 #2a251f",
  "charcoal dark": "#0f0f0f #171717 #1f1f1f #262626 #e8e4dc #cbc7c0 #918c85 #e8e4dc", "charcoal light": "#f2f2f0 #fafaf9 #efefed #dcdcd8 #242424 #242424 #5f5b56 #242424",
  "codex dark": "#15171b #1b1e24 #22262e #2d323d #5b9cf6 #e3e7ee #98a1b2 #eef2f7", "codex light": "#fbfcfd #f3f5f8 #eaeef4 #d8dee7 #2f6feb #1d2229 #555f6e #1d2229",
  "catppuccin dark": "#1e1e2e #181825 #2c2d3e #313244 #cba6f7 #cdd6f4 #bac2de #d1d5e1", "catppuccin light": "#eff1f5 #e6e9ef #fafbfc #ccd0da #712fc6 #4c4f69 #5c5f77 #4c4f5f",
  "tokyo-night dark": "#1a1b26 #1a1b26 #24283b #414868 #7aa2f7 #c0caf5 #a9b1d6 #c7cbdd", "tokyo-night light": "#e1e2e7 #e1e2e7 #c4c8da #a8aecb #2e7de9 #274dab #41508a #4f5664",
};

/** Where they are a sheet with one page at a time: as today's, up to 640 pixels, and not where the panes are. */
export const useNarrow = matching(NARROW);
const usePhone = matching("(pointer: coarse) and (max-width: 500px), (pointer: coarse) and (max-height: 500px)"), useDarkSystem = matching("(prefers-color-scheme: dark)");
/** Whether somebody turned it on: in a record of its own. */
const kept = (name: string): boolean => saved(name) === true;

/** What there is to choose from in a list, each with what it does. */
const listed = <T extends string>({ options, hints }: { options: Readonly<Record<T, string>>; hints: Readonly<Partial<Record<NoInfer<T>, string>>> }, of: readonly NoInfer<T>[] = Object.keys(options) as T[]) => of.map((value) => ({ value, label: options[value], hint: hints[value] }));
const hinted = ({ options, hints }: { options: Readonly<Record<string, string>>; hints: Readonly<Record<string, string>> }): string => [...Object.values(options), ...Object.values(hints)].join(" ");

/** A small window of Ovis in the colours of a theme: its list, a talk and the button that sends. */
function Picture({ colors: [bg, panel, raised, line, accent, text, dim, primary] }: { colors: readonly string[] }) {
  const bar = (background: string | undefined, width: string) => <i className={`block h-0.75 flex-none rounded-full ${width}`} style={{ background }} />;
  return <span className="absolute inset-0 flex gap-1 p-1.5 sheet:p-1" style={{ background: bg }}>
    <span className="flex flex-[0_0_28%] flex-col gap-1 rounded-xs border p-1 sheet:hidden" style={{ background: panel, borderColor: line }}>{bar(accent, "w-full")}{bar(dim, "w-[75%] opacity-60")}{bar(dim, "w-[55%] opacity-60")}</span>
    <span className="flex min-w-0 flex-1 flex-col gap-1 rounded-xs border p-1" style={{ background: raised, borderColor: line }}><span className="ml-auto h-1.5 w-[45%] flex-none rounded-full" style={{ background: accent }} />{bar(text, "w-[85%]")}{bar(dim, "w-[60%] opacity-60")}<b className="mt-auto ml-auto size-2 flex-none rounded-full" style={{ background: primary }} /></span>
  </span>;
}
const DAY_FIRST: readonly Side[] = ["light", "dark"];
/** Day, whatever the device has, and night, and under that the themes as pictures. With the device's own each is half day and half night, in the order of the buttons, and a press puts it on both sides. */
function ThemeCard({ w, own, watchOnly, lead, also, choose }: { w: SettingsWords; own: PcView; watchOnly: boolean; /** the side that is on the screen now */ lead: Side; /** of this side those that somebody brought stand here too */ also: Side | null; choose: (mode: Side | "system") => void }) {
  const a = w.appearance, sides = settings.theme ? [settings.theme] : DAY_FIRST, active = chosen(lead), here = fields(saved("ovis:custom-themes"))[lead], imported = typeof here === "string" && here !== "";
  const known = useBrought(), brought = known.filter(({ id, sides: has }) => id === here || has.some((side) => side === also || sides.includes(side)));
  // another theme stands here only for whoever has it
  const all = imported || !Object.hasOwn(w.themes, active) || THEMES.some((one) => one[lead] === active) ? THEMES : [...THEMES, { [lead]: active as ThemeKey }];
  // the keyboard needs a card to come in by, also before those of the themes somebody brought are here
  const isOn = (one: (typeof THEMES)[number]): boolean => !imported && one[lead] === active, some = brought.some(({ id }) => id === here) || all.some(isOn);
  const nameOf = (one: (typeof THEMES)[number]): string => w.themes[(one.dark ?? one.light)!];
  /** What a side has, by the name that its card has too. */
  const on = (side: Side): string | undefined => { const id = fields(saved("ovis:custom-themes"))[side]; if (typeof id === "string" && id !== "") return known.find((one) => one.id === id)?.label(a); const now = chosen(side), one = THEMES.find((theme) => theme[side] === now); return one ? nameOf(one) : Object.hasOwn(w.themes, now) ? w.themes[now as ThemeKey] : undefined; };
  const card = (id: string, name: string, colors: readonly (readonly string[])[], isIt: boolean, first: boolean, pick: () => void) => <button key={id} {...use(lead === "dark" ? "preference_dark_theme" : "preference_light_theme")} type="button" role="radio" aria-checked={isIt} aria-label={name} title={name} tabIndex={isIt || first && !some ? 0 : -1} disabled={watchOnly} onClick={pick}
    className={`relative aspect-16/10 min-w-0 overflow-hidden rounded-md border disabled:opacity-50 sheet:aspect-4/5 ${isIt ? "border-transparent outline-2 outline-offset-2 outline-accent" : "border-hair hover:border-edge"}`}>
    <Picture colors={colors[0]!} />
    {colors[1] && <span className="absolute inset-0 [clip-path:polygon(60%_0,100%_0,100%_100%,40%_100%)]"><Picture colors={colors[1]} /></span>}
  </button>;
  return <Found text={[a.theme, a.dark, a.light, a.system, a.darkTheme, a.lightTheme, w.help.theme, w.help.themes, ...all.map(nameOf)]}><div {...shows("preference_theme")} className="flex flex-col gap-4 px-4 pt-3 pb-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <span className="text-sm sheet:text-base"><Palette size={16} className="mr-2 inline-block align-[-.2em] text-dim" aria-hidden="true" /><span className="font-medium text-strong">{a.theme}</span><span className="ml-2 text-dim">{[...new Set(sides.map(on))].filter(Boolean).join(" · ")}</span></span>
      <span className="flex-none sheet:w-40"><Segmented label={a.theme} value={settings.theme ?? "system"} disabled={watchOnly} onChange={choose} options={[{ value: "light", label: a.light, sign: <Sun size={16} aria-hidden="true" /> }, { value: "system", label: a.system, sign: <Monitor size={16} aria-hidden="true" /> }, { value: "dark", label: a.dark, sign: <Moon size={16} aria-hidden="true" /> }]} /></span>
    </div>
    <div role="radiogroup" aria-label={sides.map((side) => side === "dark" ? a.darkTheme : a.lightTheme).join(" · ")} onKeyDown={stepRadio} className="grid gap-3 sheet:gap-2" style={{ gridTemplateColumns: `repeat(${Math.min(6, all.length + brought.length)}, minmax(0, 1fr))` }}>
      {all.map((one, i) => { const has = sides.filter((side) => one[side]); return card((one[lead] ?? one[has[0]!])!, nameOf(one), has.map((side) => PALETTES[`${one[side]!.replace(/-(?:latte|day)$/, "")} ${ONE_SIDED[one[side]!] ?? side}`]!.split(" ")), isOn(one), i === 0, () => {
        const [side] = has, other = side === "dark" ? "light" : "dark";
        const twin = sides.length > 1 || typeof fields(saved("ovis:custom-themes"))[other] === "string" ? undefined : alongWith(one[side!]!, side!, chosen(side!), chosen(other));
        for (const each of has) set(`${each}Theme`, one[each], own);
        if (twin) set(`${other}Theme`, twin, own);
      }); })}
      {brought.map((one) => { const has = sides.filter((side) => one.sides.includes(side)), to = has.length > 0 ? has : one.sides; return card(one.id, one.label(a), to.map((side) => one.colors(side)), one.id === here, false, () => { for (const side of to) editThemes(one.choose(side), own); }); })}
    </div>
  </div></Found>;
}

const useSample = later(() => import("./chat/markdown.tsx"));
function MarkdownSample({ w }: { w: SettingsWords }) {
  const sample = useSample(), r = w.restored;
  return sample && <div className="says reply-prose m-3 rounded-md border border-hair bg-panel px-3 py-2"><sample.Markdown text={`### ${r.sampleHead}\n${r.sample}\n\n- ${r.item}\n\n> ${r.quote}`} /></div>;
}

/** The choice, its reset and its search words always use the same list. */
function Options<T extends string>({ measure, mark, label, help, values, value, usual, pick, disabled = false, preview }: {
  measure: Use | undefined; mark?: ReactNode; label: string; help: string; values: Record<T, string>; value: NoInfer<T>; usual: NoInfer<T>; pick: (value: T) => void; disabled?: boolean; preview?: ReactNode;
}) {
  const options = (Object.keys(values) as T[]).map((v) => ({ value: v, label: values[v] }));
  return <Row measure={measure} mark={mark} label={label} help={help} preview={preview} keywords={`${measure === "preference_markdown" ? "Markdown " : ""}${options.map((o) => o.label).join(" ")}`} wide undo={!disabled && value !== usual && (() => pick(usual))}>
    <Segmented {...{ label, options, value, disabled }} onChange={pick} />
  </Row>;
}

function AppearancePage({ w, own, watchOnly }: { w: SettingsWords; own: PcView; watchOnly: boolean }) {
  const sysDark = useDarkSystem(), a = w.appearance, /* the side of a theme that was just brought along, where no other card shows it */ [also, setAlso] = useState<Side | null>(null);
  const r = w.restored;
  const lead: Side = settings.theme ?? (sysDark ? "dark" : "light");
  const uiFontRaw = typeof saved("ovis:ui-font") === "string" ? String(saved("ovis:ui-font")) : "";
  const preset = uiFontRaw === "" ? "default" : uiFontRaw === "system-ui" ? "system" : uiFontRaw === '"Noto Sans"' ? "noto" : "custom";
  const [customFont, setCustomFont] = useState(preset === "custom"), small = smallScreen.matches;
  const phone = usePhone(), tree = kept("ovis:sidebar-agent-tree"), listless = tree && kept("ovis:sidebar-hide-agents-list"), o = w.old, { statusSigns } = w.rows;
  const here = settings.language ?? "system";
  const lh = terminalSettings.lineHeight, chatPx = chatSize() ?? uiSize(), filePx = fileSize() ?? chatPx, family = (key: string) => typeof all[key] === "string" ? all[key] : "";
  const step = (label: string, value: number, text: string, min: number, max: number, onChange: (v: number) => void, by = 1, typed?: string) => <Stepper label={label} value={value} text={text} min={min} max={max} step={by} typed={typed} dec={a.dec(label)} inc={a.inc(label)} onChange={onChange} />;
  return <>
    <Card><ThemeCard {...{ w, own, watchOnly, lead, also }} choose={(mode) => { setAlso(null); set("theme", mode, own); }} /></Card>
    <Card group="interface">
      <Row {...rowOf("language")} label={a.language} help={w.help.language} undo={!watchOnly && !!settings.language && (() => set("language", "system", own))} state={isOutdated() && <span className="inline-flex items-center gap-2 text-accent">{w.reloadLanguage}<button type="button" {...use("settings_reload")} className="underline" onClick={() => reloadLanguage(speaks())}>{w.reload}</button></span>}><Choice label={a.language} value={here} disabled={watchOnly} onChange={(v) => set("language", v, own)} options={[{ value: "system", label: a.system }, { value: "en", label: "English" }, { value: "ko", label: "한국어" }, { value: "ja", label: "日本語" }, { value: "zh", label: "简体中文" }]} /></Row>
      <Row {...rowOf("uiFontSize")} label={a.uiFontSize} help={w.help.uiFontSize} undo={typeof all["uiFontSize"] === "number" && (() => set("uiFontSize", null, own))}>{step(a.uiFontSize, uiSize(), `${uiSize()}px`, 9, 20, (v) => set("uiFontSize", v, own))}</Row>
      <Row {...rowOf("terminalFontSize")} label={a.terminalFontSize} undo={terminalSettings.size !== DEFAULT_SIZE && (() => set("terminalFontSize", null, own))}>{step(a.terminalFontSize, terminalSettings.size, `${terminalSettings.size}px`, SIZES.least, SIZES.most, (v) => set("terminalFontSize", v, own), 1, a.between(SIZES.least, SIZES.most))}</Row>
      <Options {...rowOf("sidebarRows")} preview={<RowsPicture two={settings.twoRows} />} label={r.rows} help={r.rowsHelp} values={{ one: r.one, two: r.two }} value={settings.twoRows ? "two" : "one"} usual="one" pick={(v) => set("sidebarRows", v, own)} disabled={watchOnly} />
      <ThinkingRow {...{ w, own, watchOnly }} />
    </Card>
    <Fold title={w.more}><div className="flex flex-col gap-2"><Part group="typography" title={r.look}>
      <Row {...rowOf("density")} label={a.density} help={w.help.density} wide undo={all["density"] === "compact" && (() => set("density", "comfortable", own))}><Segmented label={a.density} value={all["density"] === "compact" ? "compact" : "comfortable"} onChange={(v) => set("density", v, own)} options={[{ value: "comfortable", label: a.comfortable }, { value: "compact", label: a.compact }]} /></Row>
      <ThemeFile mark={<FileDown size={16} className="text-dim" />} w={w} own={own} watchOnly={watchOnly} onBrought={(brought) => setAlso(brought.includes(lead) ? null : brought[0]!)} />
      <Row {...rowOf("uiFontFamily")} label={a.uiFont} help={w.help.uiFont} undo={(uiFontRaw !== "" || customFont) && (() => { setCustomFont(false); set("uiFontFamily", "", own); })}><Choice label={a.uiFont} value={customFont || preset === "custom" ? "custom" : preset} options={[{ value: "default", label: w.default }, { value: "system", label: a.system }, { value: "noto", label: "Noto Sans" }, { value: "custom", label: a.custom }]} onChange={(v) => { setCustomFont(v === "custom"); if (v !== "custom") set("uiFontFamily", v === "system" ? "system-ui" : v === "noto" ? '"Noto Sans"' : "", own); }} /></Row>
      {(customFont || preset === "custom") && <Row {...rowOf("uiFontFamily")} label={a.uiFontCustom} help={w.help.uiFontCustom} wide><FontField label={a.uiFontCustom} value={uiFontRaw} placeholder='"Noto Sans JP", "Segoe UI"' onCommit={(v) => set("uiFontFamily", v, own)} /></Row>}
      <Row {...rowOf("terminalFontFamily")} label={a.terminalFont} help={w.help.terminalFont} wide undo={family("terminalFontFamily") !== "" && (() => set("terminalFontFamily", "", own))}><FontField fixed label={a.terminalFont} value={family("terminalFontFamily")} placeholder='D2Coding, "Cascadia Mono"' onCommit={(v) => set("terminalFontFamily", v, own)} /></Row>
      <Row {...rowOf("chatFontFamily")} label={a.chatFont} help={w.help.chatFont} wide undo={(chatSize() !== null || family("chatFontFamily") !== "") && (() => { set("chatFontFamily", "", own); set("chatFontSize", null, own); })}>
        <FontField label={a.chatFont} value={family("chatFontFamily")} placeholder='D2Coding, "Cascadia Mono"' onCommit={(v) => set("chatFontFamily", v, own)} />{step(a.chatFontSize, chatPx, `${chatPx}px`, 9, 24, (v) => set("chatFontSize", v, own), 1, a.between(9, 24))}
      </Row>
      <Row {...rowOf("terminalLineHeight")} label={a.terminalLineHeight} help={w.help.terminalLineHeight} undo={lh !== (small ? 1 : 1.1) && (() => set("terminalLineHeight", null, own))}>{step(a.terminalLineHeight, lh, `${lh.toFixed(2).replace(/(\.\d)0$/, "$1")}×`, 1, 1.6, (v) => set("terminalLineHeight", Number(v.toFixed(2)), own), .05)}</Row>
    </Part><Part group="sidebar-more" title={o.sidebar}>
      <SwitchRow {...rowOf("autoTabNames")} label={r.tabs} help={r.tabsHelp} usual checked={settings.nameTabs} disabled={watchOnly} onChange={(v) => set("autoTabNames", v, own)} />
      <SwitchRow {...rowOf("autoWorktreeNames")} {...w.rows.treeNames} usual checked={sharedValue("autoWorktreeNames") !== false} disabled={watchOnly} onChange={(v) => set("autoWorktreeNames", v, own)} />
      {!phone && <SwitchRow {...rowOf("sidebarPeek")} {...w.rows.peek} checked={all["sidebarPeek"] === true} onChange={(v) => set("sidebarPeek", v, own)} />}
      <SwitchRow {...rowOf("sidebarBackgroundWorkspaces")} label={r.background} help={r.backgroundHelp} checked={settings.separateBackground} usual={false} onChange={(v) => set("sidebarBackgroundWorkspaces", v, own)} />
      <SwitchRow {...rowOf("foldHelpers")} label={r.helpers} help={r.helpersHelp} checked={settings.foldHelpers} usual={false} onChange={(v) => set("foldHelpers", v, own)} />
      <Options {...rowOf("agentMarks")} label={r.marks} help={r.marksHelp} values={{ color: r.color, mono: r.mono }} value={settings.mono ? "mono" : "color"} usual="color" disabled={watchOnly} pick={(v) => set("agentMarks", v, own)} />
      <SwitchRow {...rowOf("sidebarContext")} {...w.rows.context} checked={kept("ovis:sidebar-context")} onChange={(v) => set("sidebarContext", v, own)} />
      <SwitchRow {...rowOf("sidebarAgentTree")} {...w.rows.agentTree} checked={tree} onChange={(v) => set("sidebarAgentTree", v, own)} />
      {tree && <SwitchRow {...rowOf("sidebarHideAgentsList")} {...w.rows.hideAgents} checked={listless} onChange={(v) => set("sidebarHideAgentsList", v, own)} />}
      <Row {...rowOf("statusIndicators")} label={statusSigns.label} help={statusSigns.help} keywords={hinted(statusSigns)} undo={settings.signs !== "herdr" && (() => set("statusIndicators", "herdr", own))}
        preview={<span className="inline-flex items-center gap-2">{(["working", "blocked", "done", "idle"] as const).map((status) => <span key={status} className="grid w-3 place-items-center empty:hidden"><StatusSign status={status} /></span>)}</span>}>
        <Choice label={statusSigns.label} value={settings.signs} onChange={(v) => set("statusIndicators", v, own)} options={listed(statusSigns, ["herdr", "classic", "earlier", "dots", "symbols"])} /></Row>
    </Part>
    <ChatRows {...{ w, own, watchOnly, phone }} fileRow={<Row {...rowOf("fileFontSize")} label={a.fileFontSize} help={o.fileSizeHelp} undo={fileSize() !== null && (() => set("fileFontSize", null, own))}>{step(a.fileFontSize, filePx, `${filePx}px`, 9, 24, (v) => set("fileFontSize", v, own))}</Row>}>
      <Options {...rowOf("markdownStyle")} label={r.markdown} help={r.markdownHelp} values={{ editorial: r.editorial, tinted: r.tinted, colorful: r.colorful, plain: r.plain }} value={settings.markdown} usual="editorial" pick={(v) => set("markdownStyle", v, own)} disabled={watchOnly} />
      <Found text={["Markdown", r.markdown, r.markdownHelp, r.editorial, r.tinted, r.colorful, r.plain]}><MarkdownSample w={w} /></Found>
      <Options {...rowOf("workingStyle")} label={r.working} help={r.workingHelp} values={{ wool: r.wool, spark: r.spark, minimal: r.minimal, dot: r.dot }} value={settings.workingStyle} usual="wool" pick={(v) => set("workingStyle", v, own)} preview={<WorkingMark />} />
    </ChatRows>
    <ComposerRows {...{ w, own, watchOnly }} /></div></Fold>
  </>;
}

const LINE = "block h-0.75 rounded-full", SKETCH = "flex w-14 flex-none flex-col justify-center rounded-sm border border-hair bg-panel px-1.5";
/** Two rows of the list, as they are with one line and with two. */
const RowsPicture = ({ two }: { two: boolean }) => <span aria-hidden="true" className={`${SKETCH} h-9 gap-1.5`}>{["w-[80%]", "w-[60%]"].map((width) => <span key={width} className="flex items-start gap-1"><i className="size-1.5 flex-none rounded-full bg-accent" /><span className="flex flex-1 flex-col gap-0.75 pt-px"><i className={`${LINE} ${width} bg-text`} />{two && <i className={`${LINE} w-full bg-dim opacity-50`} />}</span></span>)}</span>;
/** An answer, and before it the thoughts as they are shown. */
const ThinkingPicture = ({ shown }: { shown: "hidden" | "folded" | "expanded" }) => <span aria-hidden="true" className={`${SKETCH} h-9 gap-0.75`}>{shown === "folded" ? <i className={`${LINE} w-[45%] bg-accent`} /> : shown === "expanded" && ["w-full", "w-[85%]", "w-[60%]"].map((width) => <i key={width} className={`${LINE} ${width} bg-accent opacity-60`} />)}<i className={`${LINE} w-full bg-text`} /><i className={`${LINE} w-[70%] bg-text`} /></span>;
/** Whether the thoughts of an agent are there, and how: two settings, and one choice. */
function ThinkingRow({ w, own, watchOnly }: { w: SettingsWords; own: PcView; watchOnly: boolean }) {
  const thinking = !chatSettings.thinking ? "hidden" : chatSettings.thoughtsOpen ? "expanded" : "folded";
  return <Row {...rowOf("showThinking")} label={w.chat.thinking} help={w.help.thinking} preview={<ThinkingPicture shown={thinking} />} wide undo={!watchOnly && (chatSettings.thinking || chatSettings.thoughtsOpen) && (() => { used("preference_thinking"); save("showThinking", false, own); save("expandThinking", false, own); })}><Segmented label={w.chat.thinking} value={thinking} onChange={(v) => { used("preference_thinking"); if (v === "hidden") save("showThinking", false, own); else { if (!chatSettings.thinking) save("showThinking", true, own); save("expandThinking", v === "expanded", own); } }} options={[{ value: "hidden", label: w.chat.hidden, disabled: watchOnly }, { value: "folded", label: w.chat.folded, disabled: watchOnly && !chatSettings.thinking }, { value: "expanded", label: w.chat.expanded, disabled: watchOnly && !chatSettings.thinking }]} /></Row>;
}

/** What of the chat waits in the fold of the appearance: `children` stand last among the conversation's, `fileRow` first among the files'. */
function ChatRows({ w, own, phone, fileRow, children }: { w: SettingsWords; own: PcView; watchOnly: boolean; phone: boolean; fileRow: ReactNode; children: ReactNode }) {
  const r = w.restored;
  const back = (name: SettingName, usual: unknown, isOther: boolean) => isOther && (() => set(name, usual, own));
  return <>
    <Part group="conversation-more" title={w.groups.chat}>
      <Row {...rowOf("defaultView")} label={w.chat.defaultView} help={w.help.defaultView} wide undo={back("defaultView", "auto", !!settings.opensWith)}><Segmented label={w.chat.defaultView} value={settings.opensWith ?? "auto"} onChange={(v) => set("defaultView", v, own)} options={[{ value: "auto", label: w.chat.auto }, { value: "chat", label: w.chat.chat }, { value: "terminal", label: w.chat.terminal }]} /></Row>
      {!phone && <Row {...rowOf("chatWidth")} label={w.chat.width} help={w.help.chatWidth} wide undo={back("chatWidth", "default", (settings.chatWidth ?? "default") !== "default")}><Segmented label={w.chat.width} value={settings.chatWidth ?? "default"} onChange={(v) => set("chatWidth", v, own)} options={[{ value: "narrow", label: w.chat.narrow }, { value: "default", label: w.default }, { value: "wide", label: w.chat.wide }, { value: "full", label: w.chat.full }]} /></Row>}
      <Options {...rowOf("foldWork")} label={r.collapse} help={r.collapseHelp} values={{ off: w.off, commands: r.commands, updates: r.updates }} value={chatSettings.collapse} usual="updates" pick={(v) => set("foldWork", v, own)} />
      <SwitchRow {...rowOf("showDelegatedTasks")} label={w.chat.handed} help={w.help.handed} usual={false} checked={chatSettings.handed} onChange={(v) => set("showDelegatedTasks", v, own)} />
      <Row {...rowOf("newTabButton")} label={w.rows.newTab.label} help={w.rows.newTab.help} wide undo={back("newTabButton", "terminal", settings.newTab !== "terminal")}><Segmented label={w.rows.newTab.label} value={settings.newTab} onChange={(v) => set("newTabButton", v, own)} options={(["terminal", "choose", "agent"] as const).map((value) => ({ value, label: w.rows.newTab.options[value] }))} /></Row>
      {children}
    </Part>
    <Part group="file-viewer" title={w.sections.files}>
      {fileRow}
      {!phone && <Row {...rowOf("fileOpen")} label={w.chat.openFiles} help={w.help.openFiles} wide undo={back("fileOpen", "split", settings.opensLarge)}><Segmented label={w.chat.openFiles} value={settings.opensLarge ? "popup" : "split"} onChange={(v) => set("fileOpen", v, own)} options={[{ value: "split", label: w.chat.besidePane }, { value: "popup", label: w.chat.wholePage }]} /></Row>}
      <Options {...rowOf("webLinks")} label={r.links} help={r.linksHelp} values={{ tab: r.tab, panel: r.panel }} value={settings.webLinks} usual="panel" pick={(v) => set("webLinks", v, own)} />
      <SwitchRow {...rowOf("wrapCode")} label={w.chat.wrapCode} help={w.help.wrapCode} usual={false} checked={settings.wraps} onChange={(v) => set("wrapCode", v, own)} />
    </Part>
  </>;
}

function ComposerRows({ w, own, watchOnly }: { w: SettingsWords; own: PcView; watchOnly: boolean }) {
  const r = w.restored;
  /** Those the chat sends: ours, until somebody writes another one. */
  const replies = chatSettings.quickReplies && Array.isArray(all["quickReplies"]) ? all["quickReplies"].filter((x): x is string => typeof x === "string") : [...t.quickReplies];
  return <Part group="composer" title={w.sections.composer}>
    <SwitchRow {...rowOf("enterSends")} label={touch ? w.chat.returnNewLine : w.chat.enterSends} help={touch ? w.help.returnNewLine : w.help.enterSends} usual checked={touch ? !chatSettings.enterSends : chatSettings.enterSends} onChange={(v) => set("enterSends", touch ? !v : v, own)} />
    <SwitchRow {...rowOf("autoSendQueued")} label={r.queue} help={r.queueHelp} checked={chatSettings.autoSend} usual disabled={watchOnly} onChange={(v) => set("autoSendQueued", v, own)} />
    <SwitchRow {...rowOf("composerAttachLongPaste")} label={w.chat.longPaste} help={w.help.longPaste} usual checked={chatSettings.longPaste} onChange={(v) => set("composerAttachLongPaste", v, own)} />
    <SwitchRow {...rowOf("composerArtifacts")} label={w.chat.artifacts} help={w.help.artifacts} usual={false} checked={chatSettings.artifacts} onChange={(v) => set("composerArtifacts", v, own)} />
    {touch && <SwitchRow {...rowOf("suggestionChip")} label={w.chat.suggestion} help={w.help.suggestion} usual={false} checked={chatSettings.suggests} onChange={(v) => set("suggestionChip", v, own)} />}
    <SwitchRow {...rowOf("showQuickReplies")} label={w.chat.showReplies} help={w.help.showReplies} checked={chatSettings.showsReplies} disabled={watchOnly} onChange={(v) => set("showQuickReplies", v, own)} />
    {chatSettings.showsReplies && <Found text={[w.chat.showReplies, w.help.showReplies]}><div className="flex flex-col gap-2 px-4 py-3">
      <ol className="flex flex-col gap-1.5">{replies.map((reply, i) => <li key={i} className="flex items-center gap-1.5"><input className={`${INPUT} flex-1`} value={reply} maxLength={200} disabled={watchOnly} aria-label={w.chat.reply(i + 1)} onChange={(e) => set("quickReplies", replies.map((cur, at) => at === i ? e.target.value : cur), own)} /><button type="button" className={`${TOOL} text-dim`} disabled={watchOnly} aria-label={w.chat.removeReply(i + 1)} onClick={() => set("quickReplies", replies.filter((_, at) => at !== i), own)}><X size={14} aria-hidden="true" /></button></li>)}</ol>
      <div className="flex flex-wrap gap-2 pt-1"><button type="button" className={BTN} disabled={watchOnly || replies.length >= 12} onClick={() => set("quickReplies", [...replies, ""], own)}><Plus size={14} aria-hidden="true" />{w.chat.addReply}</button><button type="button" className={BTN_GHOST} disabled={watchOnly} onClick={() => set("quickReplies", [...DEFAULT_REPLIES], own)}>{w.chat.restoreReplies}</button></div>
    </div></Found>}
  </Part>;
}

/** Three rows of keys. */
const KEYS_BELOW = [0, 1, 2].map((row) => `repeating-linear-gradient(to right, transparent 0 .25rem, var(--hover) .25rem 2rem) top calc(.5rem + ${row} * 1.5rem) left calc(${row} * .75rem) / 100% 1rem no-repeat`).join(", ");
/** The key bar as this device has it, at the foot of a phone. */
function BarPicture() {
  const { line, attaches, floats, bar } = terminalSettings, cap = `inline-flex h-[2.2em] flex-none items-center justify-center border font-mono text-xs leading-none text-text ${floats ? "rounded-full border-transparent bg-hover" : "rounded-xs border-line"}`;
  const shown = bar.filter((item) => item.type !== "control" || (item.control === "send" ? !line : item.control !== "attach" || attaches && !line)), ends = shown.at(-1), sends = ends?.type === "control" && ends.control === "send";
  const send = <span className="grid size-[2.2em] flex-none place-items-center text-xs"><span className="grid size-[1.7em] place-items-center rounded-full bg-primary text-on-primary"><CornerDownLeft size={11} /></span></span>;
  return <div className="flex justify-center px-3 pt-2 pb-3" aria-hidden="true"><div className="flex w-full max-w-90 flex-col gap-1.5 overflow-hidden rounded-t-lg border border-b-0 border-line bg-raised px-2 pt-2">
    <span className="flex flex-col gap-1 px-0.5 py-1">{["w-[45%]", "w-[80%]", "w-[60%]"].map((width) => <i key={width} className={`h-1 rounded-px bg-hover ${width}`} />)}</span>
    <span className={`flex items-center gap-0.5 border-line bg-panel ${floats ? "rounded-full border p-0.5" : "-mx-2 border-t px-2 py-1"}`}>
      <span className={`${cap} w-[2.2em]`}><Keyboard size={13} /></span>
      <span className="flex min-w-0 flex-auto gap-0.5 overflow-hidden">{(sends ? shown.slice(0, -1) : shown).map((item) => { const Cap = KEY_ICONS[item.type === "panel" ? item.panel : item.type === "control" ? item.control : ""]; return item.type === "control" && item.control === "send" ? <Fragment key="send">{send}</Fragment> : <span key={keyBarItemId(item)} className={`${cap} min-w-[2.4em] px-1`}>{Cap ? <Cap size={13} /> : keyBarItemLabel(item)}</span>; })}</span>
      {sends && send}
    </span>
    <span className="-mx-2 h-18" style={{ background: `${KEYS_BELOW}, var(--panel)` }} />
  </div></div>;
}

/** The switches of the key bar, which only a finger has a use for: behind its keys in the editor, and in what is looked for. */
const BAR_SWITCHES = [["terminalKeyboardOnRequest", "keyboardOnRequest"], ["terminalFoldKeyBar", "foldBar"], ["terminalAttachButton", "attachButton"], ["chatKeyRow", "chatKeys"], ["terminalDoubleTapPaste", "doubleTapPaste"], ["keyBarHaptics", "haptics"]] as const;
const isOn = (): Record<(typeof BAR_SWITCHES)[number][0], boolean> => ({ chatKeyRow: chatSettings.keyRow, terminalKeyboardOnRequest: terminalSettings.keyboardOnRequest, terminalFoldKeyBar: terminalSettings.foldBar, terminalAttachButton: terminalSettings.attaches, terminalDoubleTapPaste: terminalSettings.tapsPaste, keyBarHaptics: terminalSettings.haptics });
/** What one of them makes of a phone: the terminal, the bar, and the keyboard. */
const Phone = ({ folds, up }: { folds: boolean; up: boolean }) => <i className="flex h-9 w-5.5 flex-col gap-px rounded-xs border border-dim p-0.5 *:rounded-[1px]"><i className="flex-1 bg-hover" /><i className={`flex-none bg-accent ${folds ? "h-px" : "h-1"}`} />{up && <i className="h-3 flex-none bg-dim opacity-55" />}</i>;
function BarSwitches({ w, own }: { w: SettingsWords; own: PcView }) {
  const now = isOn();
  return <>{BAR_SWITCHES.filter(([key]) => key !== "keyBarHaptics" || "vibrate" in navigator).map(([key, words]) =>
    <SwitchRow key={key} measure={measures[key]} label={w.terminal[words]} help={w.help[words]} usual={false} preview={key === "terminalKeyboardOnRequest" ? <Phone folds={false} up={!now[key]} /> : key === "terminalFoldKeyBar" && <Phone folds={now[key]} up />} checked={now[key]} onChange={(on) => set(key, on, own)} />)}</>;
}

function TerminalPage({ w, own, pcs, phone, found }: { w: SettingsWords; own: PcView; pcs: readonly PcView[]; phone: boolean; /** Ends the search that led here. */ found: () => void }) {
  const hasCore = pcs.some((p) => pcOf(p)?.runtime === "herdr-core"), r = w.terminal, h = w.help, mode = touch ? "wrap" : "fit";
  const hasHerdr = pcs.some((p) => { const runs = pcOf(p)?.runtime; return runs !== undefined && runs !== "herdr-core"; }) || (!hasCore && pcOf(own)?.runtime !== "herdr-core");
  const { herdrWindow, inputMode, displayMode } = w.rows, bar = keyBarLayoutOf(terminalSettings.bar), looksFor = useSought(), [refused, setRefused] = useState<KeyBarEdit | null>(null), turned = (Object.entries(isOn()) as [SettingName, boolean][]).filter(([, on]) => on);
  const choose = (layout: KeyBarLayout): void => {
    used("preference_bar_layout");
    const now = barNow(), change: KeyBarEdit = { type: "layout", layout };
    // nobody made a bar yet
    if (layout === "custom" && now.keyBarCustomItems === null && keyBarLayoutOf(now.keyBarItems) !== "custom") { setRefused(null); found(); return go(KEY_BAR); }
    setRefused(keyBarEditRefusal(now, change) && change);
    const then = editKeyBar(now, change);
    if (then !== now) keepBar(then);
  };
  const flip = (label: string, help: string, key: keyof typeof ROWS, checked: boolean, usual = false) => <SwitchRow {...rowOf(key)} label={label} help={help} usual={usual} checked={checked} onChange={(v) => set(key, v, own)} />;
  return <>
    <Card>
      <Row {...rowOf("terminalInputMode")} label={inputMode.label} help={inputMode.help} keywords={hinted(inputMode)} undo={terminalSettings.line && (() => set("terminalInputMode", "direct", own))}><Choice label={inputMode.label} value={terminalSettings.line ? "line" : "direct"} onChange={(v) => set("terminalInputMode", v, own)} options={listed(inputMode)} /></Row>
  </Card>
    <Card group="key-bar" title={w.restored.mobileBar}>
      <div>
        <Row {...rowOf("keyBarItems")} label={w.rows.barLayout.label} help={w.rows.barLayout.help} state={refused && keyBarEditRefusal(barNow(), refused) && <span role="status">{w.keyBar.fullMine}</span>} wide undo={bar !== DEFAULT_KEY_BAR_LAYOUT && (() => choose(DEFAULT_KEY_BAR_LAYOUT))}><Segmented label={w.rows.barLayout.label} value={bar} options={([["lean", RectangleEllipsis], ["full", PanelBottom], ["custom", SlidersHorizontal]] as const).map(([value, Icon]) => ({ value, label: w.rows.barLayout.options[value], sign: <Icon size={16} aria-hidden="true" /> }))} onChange={choose} /></Row>
        <Found text={[w.rows.keyBar.label, w.rows.keyBar.help]}><BarPicture /></Found>
      </div>
      <Row mark={<ListPlus size={16} className="text-dim" />} label={w.rows.keyBar.keys} keywords={`${w.rows.keyBar.label} ${w.rows.keyBar.help}`} undo={turned.length > 0 && (() => { for (const [key] of turned) set(key, false, own); })}><a {...use("keybar_open")} href={KEY_BAR} onClick={found} className={`${BTN} flex-none whitespace-nowrap`}>{w.old.editKeyBar}</a></Row>
      {looksFor && touch && <BarSwitches w={w} own={own} />}
    </Card>
    <Fold title={w.more}><Card group="terminal-more">
      <Row {...rowOf("terminalDisplayMode")} label={displayMode.label} help={displayMode.help} keywords={hinted(displayMode)} undo={terminalSettings.wide !== mode && (() => set("terminalDisplayMode", mode, own))}><Choice label={displayMode.label} value={terminalSettings.wide} onChange={(v) => set("terminalDisplayMode", v, own)} options={listed(displayMode, [...touch ? [] : ["fit" as const], "wrap", "original"])} /></Row>
      {!phone && <Row {...rowOf("terminalWheelSpeed")} label={r.wheelSpeed} help={<>{h.wheelSpeed} {w.nextTerminal}</>} undo={terminalSettings.wheelSpeed !== 1 && (() => set("terminalWheelSpeed", 1, own))}><Stepper label={r.wheelSpeed} value={terminalSettings.wheelSpeed} text={`${terminalSettings.wheelSpeed}×`} min={1} max={10} dec={w.appearance.dec(r.wheelSpeed)} inc={w.appearance.inc(r.wheelSpeed)} onChange={(v) => set("terminalWheelSpeed", v, own)} /></Row>}
      {hasHerdr && <Row {...rowOf("releasePaneAway")} label={herdrWindow.label} help={herdrWindow.help} keywords={hinted(herdrWindow)} undo={terminalSettings.shares && (() => set("releasePaneAway", false, own))}><Choice label={herdrWindow.label} value={!terminalSettings.shares ? "separate" : terminalSettings.follows ? "follow" : "alongside"} options={listed(herdrWindow)} onChange={(v) => { set("releasePaneAway", v !== "separate", own); save("followHerdrFocus", v === "follow", own); }} /></Row>}
      {flip(r.clipboard, h.clipboard, "paneClipboard", terminalSettings.copies, true)}
      {flip(r.secretField, h.secretField, "terminalSecretField", terminalSettings.hiddenField, touch)}
      {hasCore && flip(r.images, h.images, "terminalImages", terminalSettings.pictures ?? true, true)}
    </Card></Fold>
  </>;
}

/** Nobody tells of a permission that changed in the browser's or the phone's settings: it is read as somebody comes back. */
const ALERTS_CHANGE = [TURNED, "storage", "focus", "visibilitychange"];
function hearAlerts(changed: () => void): () => void { for (const ev of ALERTS_CHANGE) window.addEventListener(ev, changed); return () => { for (const ev of ALERTS_CHANGE) window.removeEventListener(ev, changed); }; }

/** What the sign of each kind stands on. */
const TINTS = { alertInput: "text-accent bg-accent-soft", alertPermission: "text-notice bg-notice-soft", alertError: "text-blocked bg-blocked-soft", alertDone: "text-done bg-done-soft" } as const;
type Kind = keyof typeof TINTS;
/** A phone as one of them comes: what it says, and whether it comes at all. */
function AlertPicture({ w, kind, comes, sounds }: { w: SettingsWords; kind: Kind; comes: boolean; sounds: boolean }) {
  const Icon = ALERT_ROWS[kind][1], line = "block h-1 rounded-full bg-hover";
  return <div aria-hidden="true" className="flex w-52 flex-none flex-col gap-3 self-end overflow-hidden rounded-t-xl border border-b-0 border-line bg-raised px-3 pt-2.5 sheet:w-full sheet:max-w-72 sheet:self-center">
    <span className="flex items-center justify-between px-1 text-2xs text-dim"><i className="h-1 w-6 rounded-full bg-line" /><i className="h-1.5 w-12 rounded-full bg-line" />{sounds ? <Volume2 size={12} /> : <VolumeX size={12} />}</span>
    <span className={`flex items-start gap-2.5 rounded-xl border px-2.5 py-2.5 transition-opacity ${comes ? "border-hair bg-frame shadow-menu" : "border-dashed border-line opacity-45"}`}>
      <span className={`grid size-8 flex-none place-items-center rounded-lg ${TINTS[kind]}`}>{comes ? <Icon size={17} /> : <BellOff size={17} />}</span>
      <span className="flex min-w-0 flex-1 flex-col gap-1.5"><i className={`${line} mt-1 w-[60%]`} /><span className="text-xs font-medium text-strong">{w.alerts.says[kind]}</span>{kind === "alertPermission" && <span className="flex gap-1.5 pt-0.5"><Check size={13} className="h-5 flex-1 rounded-sm bg-primary p-0.5 text-on-primary" /><X size={13} className="h-5 flex-1 rounded-sm bg-hover p-0.5" /></span>}</span>
    </span>
    <span className="flex flex-col gap-2 px-1 pb-5"><i className={`${line} w-[80%]`} /><i className={`${line} w-[55%]`} /><i className={`${line} w-[70%]`} /></span>
  </div>;
}
/** One kind, in the list beside the picture, which shows it while somebody is there. */
function KindRow({ kind, label, on, turn, look }: { kind: Kind; label: string; on: boolean; turn: (on: boolean) => void; look: (kind: Kind) => void }) {
  const [measure, Icon] = ALERT_ROWS[kind];
  return <div {...shows(measure)} onPointerEnter={() => look(kind)} onFocus={() => look(kind)} className="flex min-h-12 items-center gap-3 rounded-md px-2.5 py-2 hover:bg-hover">
    <Icon size={16} className="flex-none text-dim" aria-hidden="true" /><span className={`min-w-0 flex-1 text-sm font-medium sheet:text-base ${on ? "text-strong" : "text-dim"}`}>{label}</span><Toggle label={label} checked={on} onChange={(v) => { look(kind); turn(v); }} />
  </div>;
}

function AlertsPage({ w, own, pcs }: { w: SettingsWords; own: PcView; pcs: readonly PcView[] }) {
  const [busy, setBusy] = useState(false), [tried, setTried] = useState<Tried | "tries" | null>(null), [msg, setMsg] = useState<string | null>(null), [kind, look] = useState<Kind>("alertInput");
  const now = useSyncExternalStore(hearAlerts, alertsNow), may = useSyncExternalStore(hearAlerts, () => canAlert() ? permission() : null);
  const supported = canAlert(), denied = supported && may === "denied", refusal = byPhone ? w.alerts.deniedPhone : w.alerts.denied;
  /** They come as long as nobody turned them off: to the open page by itself, and by a push once that is on (`now`). */
  const on = now !== "off" || !alertsOff(), sought = useSought();
  const turn = async (to: boolean): Promise<void> => {
    used("preference_alerts");
    // where no push is on, or may be without a question, there is the open page alone to turn on and off: that needs nobody's leave, and no waiting
    if (!supported || to !== on && (to ? may !== "granted" : now === "off")) return setAlerts(to);
    setBusy(true); setMsg(null); setTried(null);
    try { if (!to) await turnOff(); else if (!await turnOn()) setMsg(permission() === "denied" ? refusal : t.alertsFailed); }
    catch { setMsg(t.alertsFailed); } finally { setBusy(false); }
  };
  const sendOne = async (): Promise<void> => {
    setBusy(true); setMsg(null); setTried("tries");
    setTried(await tryAlert().catch(() => "failed" as const)); setBusy(false);
  };
  // without an address there is nothing to send to: they are turned on once more, for a new one
  const anew = async (): Promise<void> => {
    setBusy(true); setTried(null);
    setMsg(await turnOnAnew().catch(() => false) ? t.alertsOn : t.alertsFailed); setBusy(false);
  };
  const lost = tried === "missing" || tried === "gone", came = tried && tried !== "tries" ? { sent: w.old.sent, missing: w.old.missing, gone: w.old.gone, watch: w.old.onlyWatches, failed: w.old.sendFailed }[tried] : null;
  /** What the switch itself does not say, told at its name to whoever asks: where they are on all the same, as the open page tells of them until somebody turns them off, and what is in the way of the rest. */
  const about = [now === "page" ? t.alertsNow(now) : now === "off" && !alertsOff() && t.alertsNow("here"), denied ? refusal : (!supported && (byPhone ? w.alerts.updateApp : w.alerts.httpsOnly))].filter(Boolean).join(" · ");
  const pcsOff = Array.isArray(heard["pcsOff"]) ? heard["pcsOff"].filter((x): x is string => typeof x === "string") : [];
  /** Keeps one of them, and counts that somebody chose it. */
  const keep = (row: keyof typeof ALERT_ROWS, name: SettingName, value: unknown): void => { used(ALERT_ROWS[row][0]); save(name, value, own); };
  return <>
    <Card>
    <Row {...alertRow("alertsOn")} label={w.alerts.device} keywords={w.alerts.turnOn} help={about || undefined}><Toggle label={w.alerts.device} checked={on} disabled={busy || !turnsHere} onChange={(to) => void turn(to)} /></Row>
    {(on || sought) && <>
      <Found text={[w.alerts.when, w.alerts.question, w.alerts.permission, w.alerts.error, w.alerts.done, ...Object.values(w.alerts.which)]}><div className="flex gap-4 px-4 pt-4 sheet:flex-col">
        <AlertPicture w={w} kind={kind} comes={{ alertInput: alertsOf.question, alertPermission: alertsOf.permission, alertError: alertsOf.error, alertDone: alertsOf.done !== "off" }[kind]} sounds={settings.sound} />
        <div role="group" aria-label={w.alerts.when} className="flex min-w-0 flex-1 flex-col justify-center pb-3">
          <KindRow kind="alertInput" label={w.alerts.question} on={alertsOf.question} look={look} turn={(v) => keep("alertInput", "alertInput", v)} />
          <KindRow kind="alertPermission" label={w.alerts.permission} on={alertsOf.permission} look={look} turn={(permission) => keep("alertPermission", "alertFilters", { permission })} />
          <KindRow kind="alertError" label={w.alerts.error} on={alertsOf.error} look={look} turn={(error) => keep("alertError", "alertFilters", { error })} />
          <KindRow kind="alertDone" label={w.alerts.done} on={alertsOf.done !== "off"} look={look} turn={(v) => keep("alertDone", "alertDone", v ? "long" : "off")} />
        </div>
      </div></Found>
      <SwitchRow {...alertRow("alertSound")} label={w.alerts.sound} help={w.help.alertSound} usual={false} checked={settings.sound} onChange={(v) => keep("alertSound", "alertSound", v)} />
      {now === "off" && supported && <Row mark={<Smartphone size={16} className="text-dim" />} label={w.alerts.closed} state={msg && <span role="status">{msg}</span>}><button type="button" {...use("settings_alerts_on")} className={BTN} disabled={busy} onClick={() => void turn(true)}>{w.alerts.turnOn}</button></Row>}
      {now !== "off" && <Row mark={<BellRing size={16} className="text-dim" />} label={w.rows.testAlert.label} help={w.rows.testAlert.help} state={(came ?? msg) && <span className="flex flex-wrap items-center gap-x-3 gap-y-2"><span role="status">{came ?? msg}</span>{lost && <button type="button" {...use("settings_alerts_anew")} className={BTN_PRIMARY} disabled={busy} onClick={() => void anew()}>{w.old.onAgain}</button>}</span>}><button type="button" {...use("settings_alerts_test")} className={BTN} disabled={busy || tried === "watch"} onClick={() => void sendOne()}>{tried === "tries" ? w.old.sending : w.old.sendTest}</button></Row>}
    </>}
    </Card>
    {(pcs.length > 1 || alertsOf.done !== "off") && <Fold title={w.more}><Card group="alert-when">
    {alertsOf.done !== "off" && <Row mark={<Timer size={16} className="text-dim" />} label={w.alerts.doneWhich} wide undo={alertsOf.done === "always" && (() => keep("alertDone", "alertDone", "long"))}><Segmented label={w.alerts.doneWhich} value={alertsOf.done} onChange={(v) => keep("alertDone", "alertDone", v)} options={(["long", "always"] as const).map((value) => ({ value, label: w.alerts.which[value] }))} /></Row>}
    {alertsOf.done !== "off" && <SwitchRow {...alertRow("alertWorkers")} label={w.alerts.workers} checked={alertsOf.workers} onChange={(workers) => keep("alertWorkers", "alertFilters", { workers })} />}
    </Card>
      {pcs.length > 1 && <Card group="alert-pcs" title={w.sections.alertsFrom} help={w.help.alertsFrom}>{pcs.filter((pc) => !pc.twin).map((pc) => { const key = pc.server ?? pc.name; return <SwitchRow {...alertRow("alertPcs")} key={pc.address} label={pc.name || t.host} checked={!pcsOff.includes(key) && !pcsOff.includes(pc.name)} onChange={(on) => keep("alertPcs", "alertFilters", { pcsOff: on ? pcsOff.filter((x) => x !== key && x !== pc.name) : [...pcsOff, key] })} />; })}</Card>}
    </Fold>}
  </>;
}

function InstallRow({ w }: { w: SettingsWords }) {
  const offer = useSyncExternalStore(onOffer, offerNow);
  return offer && <Row label={w.old.installApp} help={w.old.installHelp}><button type="button" {...use("notice_install")} className={BTN} aria-label={w.old.installApp} onClick={() => void install()}>{w.old.install}</button></Row>;
}

function AboutPage({ w, own, watchOnly }: { w: SettingsWords; own: PcView; watchOnly: boolean }) {
  return <>
    <Card><VersionRow own={own} watchOnly={watchOnly} /><HerdrRow own={own} watchOnly={watchOnly} /><CountsRow own={own} watchOnly={watchOnly} /></Card>
    <Card>{([[w.about.website, "https://ovis.sh/", w.about.openSite], [w.about.source, "https://github.com/ovis-sh/ovis", w.about.starGithub], [w.about.community, "https://ovis.sh/discord", w.about.joinDiscord]] as const).map(([label, href, text]) => <Row key={href} label={label}><a {...use("settings_links")} className={`${BTN_GHOST} -mr-3`} href={href} target="_blank" rel="noreferrer">{text}<ExternalLink size={14} className="text-dim" aria-hidden="true" /></a></Row>)}</Card>
  </>;
}

const HEAD = "grid size-8.5 flex-none place-items-center rounded-md text-dim hover:bg-hover hover:text-strong touch:size-11";
/** However wide the window is, no name stands far from its control. */
const COLUMN = "mx-auto w-full max-w-168";
/** What finds a page again that a search led to: how many sections stand before the first one with something found. Of a link the name of its group. */
interface Goal { page: Group; at: number | string }
const seen = (el: Element): boolean => el.getClientRects().length > 0;

/** The settings: their pages at the left and one of them beside it, or on a phone one after the other. They read and write the shared settings store, and lie in settings-dialog.tsx. */
export function SettingsView({ pcs, at, w, close }: ScreenProps & { w: SettingsWords; close: () => void }) {
  useSyncExternalStore(subscribeSettings, settingsVersion);
  const narrow = useNarrow(), phone = usePhone(), own = ownOf(pcs), save = useSaveState(), watchOnly = own.watch || save.blocked;
  useEffect(() => { syncPc(own); }, [own.address, own.watch, own.connection]);
  const groups = GROUPS.filter((id) => id !== "shortcuts" || !phone), within = WITHIN[at["page"] ?? ""];
  const edits = at["page"] === "key-bar", ofAccount = at["page"] === "account", raw = edits ? "terminal" : within ? within[0] : at["page"] === "environments" || at["page"] === "account" ? "devices" : at["page"] as Group | undefined, page = groups.some((id) => id === raw) ? raw! : narrow ? null : "appearance";
  const [query, setQuery] = useState(""), field = useRef<HTMLInputElement>(null), body = useRef<HTMLDivElement>(null), [linked] = useState(() => { const at = new URLSearchParams(location.search).get("at"); return at && groupNow(at); }), goal = useRef<Goal>(linked && page ? { page, at: linked } : null), led = useRef<typeof within>(undefined);
  const words = useMemo(() => folded(query).split(/\s+/).filter(Boolean), [query]), searching = words.length > 0 && !(narrow && page);
  const agentsMod = useAgentsPages(searching || (page !== null && AGENT_PAGES.has(page)));
  // a page that is a part of its own tells it by itself
  useStands(!edits && (page === null || !(AGENT_PAGES.has(page) || LATER_PAGES.has(page))));
  useEffect(() => { void askAgain(); }, [page, save.blocked]);
  // the page that is there without a choice was opened by nobody
  const opened = at["page"] === undefined || searching ? null : edits ? "key-bar" : ofAccount ? "account" : page;
  useEffect(() => { if (opened) used(`page_${opened}`); }, [opened]);
  // what was found stands under its heading
  useEffect(() => {
    // a page that stands within another now leads to its place there, once for each time somebody comes by it
    if (within && page && led.current !== within && !goal.current) goal.current = { page, at: within[1] };
    led.current = within;
    const to = goal.current, box = body.current;
    if (searching || !box || !to || to.page !== page) return;
    return landAt(box, to.at, () => { goal.current = null; });
  }, [page, searching, within, edits]);
  const pageOf = (id: Group, sought = false): ReactNode => id === "appearance" ? <AppearancePage w={w} own={own} watchOnly={watchOnly} />
    : id === "terminal" ? <TerminalPage w={w} own={own} pcs={pcs} phone={phone} found={() => setQuery("")} />
    : id === "alerts" ? <AlertsPage w={w} own={own} pcs={pcs} />
    : id === "shortcuts" ? <Shortcuts w={w} />
    : id === "devices" ? <LazyDevices pcs={pcs} watchOnly={watchOnly} ofAccount={ofAccount && !sought} load={<Card group="remote-more"><SwitchRow label={w.appearance.pcLoad} note={w.help.pcLoad} usual checked={settings.pcLoad} onChange={(v) => set("pcLoad", v, own)} /></Card>}>
      <Card group="phone-more" title={w.sections.thisDevice}><InstallRow w={w} /><SwitchRow label={w.chat.keepScreenOn} note={w.help.keepScreenOn} usual={false} checked={settings.staysLit} onChange={(v) => set("keepScreenOn", v, own)} /></Card>
    </LazyDevices>
    : id === "github" ? <LazyGitHub pcs={pcs} watchOnly={watchOnly} />
    : id === "about" ? <AboutPage w={w} own={own} watchOnly={watchOnly} />
    : agentsMod ? <agentsMod.AgentSettingsPages page={id as Parameters<typeof agentsMod.AgentSettingsPages>[0]["page"]} pcs={pcs} own={own} watchOnly={watchOnly} said={w} /> : <p className="px-4 py-3 text-xs text-dim" role="status">…</p>;
  const line = narrow ? "min-h-12 gap-3.5 pr-3 pl-4 text-base" : "min-h-8 gap-3 rounded-md px-3 text-sm touch:min-h-11", size = narrow ? 18 : 16;
  const inside = (Icon: LucideIcon, text: string, here = false) => <><Icon size={size} className={`flex-none ${here ? "" : "text-dim"}`} aria-hidden="true" /><span className="min-w-0 flex-1 truncate">{text}</span>{narrow && <ChevronRight size={16} className="flex-none text-faint" aria-hidden="true" />}</>;
  const navLink = ([id, Icon]: readonly [Group, LucideIcon]) => { const here = !searching && page === id; return <a key={id} href={`${HOME}/settings/${id}`} data-replace={narrow ? undefined : ""} aria-current={here ? "page" : undefined} onClick={() => setQuery("")} className={`flex items-center ${line} ${here ? "bg-row font-medium text-strong shadow-edge" : "text-text hover:bg-row-hover"}`}>{inside(Icon, w.groups[id], here)}</a>; };
  /** From one page to the next with the arrows, as in a list. */
  const walk = (e: ReactKeyboardEvent<HTMLElement>): void => {
    const links = [...e.currentTarget.querySelectorAll<HTMLElement>("a")], from = links.indexOf(document.activeElement as HTMLElement), to = { ArrowDown: from + 1, ArrowUp: from - 1, Home: 0, End: links.length - 1 }[e.key];
    if (from < 0 || to === undefined) return;
    e.preventDefault(); links[(to + links.length) % links.length]?.focus();
  };
  const banners = <>{watchOnly && <p role="status" className="rounded-lg border border-hair bg-frame px-4 py-2.5 text-xs text-dim">{w.watchOnly}</p>}{save.failed && <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-blocked bg-blocked-soft px-4 py-2.5 text-xs"><p className="min-w-0 flex-1 text-strong">{save.retrying ? w.saving : w.saveFailed}</p><div className="flex items-center gap-2"><button type="button" className={BTN} disabled={save.retrying} onClick={discardFailed}>{w.discard}</button><button type="button" {...use("trouble_again")} className={BTN} disabled={save.retrying} onClick={() => void retrySave(own)}>{w.retry}</button></div></div>}</>;
  const found = <Sought.Provider value={words}><div className="finds flex flex-col gap-5">{groups.map((id) => <div key={id} data-page={id} className="flex flex-col gap-5">
    <a {...use("settings_found")} href={`${HOME}/settings/${id}`} data-replace={narrow ? undefined : ""} aria-label={w.openPage(w.groups[id])} className="-mb-3 inline-flex min-h-6 items-center gap-1 self-start text-base font-semibold text-strong hover:underline touch:min-h-11" onClick={({ currentTarget }) => { goal.current = { page: id, at: [...currentTarget.parentElement!.querySelectorAll("section")].findIndex(seen) }; setQuery(""); }}>{w.groups[id]}<ChevronRight size={16} className="text-dim" aria-hidden="true" /></a>
    {pageOf(id, true)}
  </div>)}</div><p role="status" className="hidden text-sm text-dim">{w.noneFound}</p></Sought.Provider>;
  const room = `scrolls min-h-0 min-w-0 scroll-py-4 touch:[&::-webkit-scrollbar]:w-0 ${narrow ? "" : "col-start-2"}`, rows = `${COLUMN} flex min-w-0 flex-col gap-6`, around = `pr-3 pb-8 pl-5 ${narrow ? "pt-1" : "pt-2"}`;
  return (
    <Words.Provider value={w}><div className={`grid h-full min-w-0 bg-well ${narrow ? page ? "grid-rows-[auto_minmax(0,1fr)]" : searching ? "grid-rows-[auto_auto_minmax(0,1fr)]" : "grid-rows-[auto_minmax(0,1fr)]" : "grid-cols-[14rem_minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)]"}`} onKeyDown={(e) => {
      // the first Escape ends the search, wherever the keyboard is; that of a list that lies over the page is its own
      if (e.key !== "Escape" || query === "" || (narrow && page) || e.nativeEvent.isComposing || !e.currentTarget.contains(e.target as Node)) return;
      e.stopPropagation(); setQuery(""); field.current?.focus();
    }}>
      <header className={`relative min-w-0 px-safe-5 ${narrow ? "py-2" : "col-start-2 pt-4 pb-2"}`}>
        <div className={`${COLUMN} flex min-h-8.5 items-center gap-1 pr-10 touch:min-h-11`}>
          {(edits && !searching || narrow && page) && <a key={edits ? "editor" : "page"} href={edits ? `${HOME}/settings/terminal` : ofAccount ? `${HOME}/settings/devices` : `${HOME}/settings`} aria-label={edits ? w.keyBar.back : ofAccount ? w.account.back : w.back} className={`${HEAD} ${narrow ? "-ml-3" : ""}`}><ArrowLeft size={18} aria-hidden="true" /></a>}
          <h1 className={`min-w-0 flex-1 truncate text-title font-semibold text-strong ${narrow ? "" : "pl-4"}`}>{searching && !narrow ? w.found : edits ? w.rows.keyBar.label : ofAccount ? w.account.title : page ? w.groups[page] : t.settings}</h1>
        </div>
        <button type="button" aria-label={w.close} className={`${HEAD} absolute ${narrow ? "top-2 right-2" : "top-4 right-4"}`} onClick={close}><X size={18} aria-hidden="true" /></button>
      </header>
      {!(narrow && page) && <nav aria-label={t.settings} className={`flex min-h-0 min-w-0 flex-col gap-3 overscroll-contain ${narrow ? `px-safe-4 pt-1 ${searching ? "pb-3" : "overflow-y-auto pb-6"}` : "col-start-1 row-span-2 row-start-1 overflow-y-auto border-r border-hair bg-chrome px-2.5 pt-4 pb-2 [scrollbar-width:none]"}`}>
        {!narrow && <span className="flex min-h-8.5 flex-none items-center px-3 text-title font-semibold text-strong">{t.settings}</span>}
        <span className="relative flex flex-none items-center text-dim"><Search size={16} className="pointer-events-none absolute left-3" aria-hidden="true" /><input ref={field} type="search" {...use("settings_search")} className={`h-8.5 w-full min-w-0 rounded-md border border-transparent bg-key pr-3 pl-9 text-sm text-strong touch:h-11 touch:text-field ${SEARCH}`} value={query} placeholder={w.search} aria-label={w.search} spellCheck={false} autoCapitalize="off" autoCorrect="off" onChange={(e) => setQuery(e.target.value)} />{query !== "" && <span className="absolute right-2.5"><Clear act={() => { setQuery(""); field.current?.focus(); }} /></span>}</span>
        {!(narrow && searching) && <div className={`flex flex-none flex-col ${narrow ? "gap-5" : "gap-3"}`} onKeyDown={walk}>
          {narrow && banners}
          <div className={narrow ? CARD : "flex flex-col gap-0.5"}>{PAGES.filter(([id]) => groups.includes(id)).map(navLink)}</div>
        </div>}
      </nav>}
      {/* under a search the page stays as it was, with what somebody was writing there */}
      {edits && <div hidden={searching} className={`min-h-0 min-w-0 ${narrow ? "" : "col-start-2"}`}><LazyEditor w={w}>{touch && <Card><BarSwitches w={w} own={own} /></Card>}</LazyEditor></div>}
      {page && !edits && <div key={page} ref={body} hidden={searching} className={room}><div className={around}><div className={rows}>{banners}{pageOf(page)}</div></div></div>}
      {searching && <div role="region" aria-label={w.found} className={room}><div className={around}><div className={rows}>{banners}{found}</div></div></div>}
    </div></Words.Provider>
  );
}
