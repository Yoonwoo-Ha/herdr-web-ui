import { ArrowLeft, Bell, Bot, ChevronRight, CornerDownLeft, Cpu, ExternalLink, FlaskConical, Gauge, GitPullRequest, Globe, Info, Keyboard, Layers, type LucideIcon, MessageSquare, Palette, Plus, Search, Server, ShieldCheck, SquareTerminal, X } from "lucide-react";
import { Fragment, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { DEFAULT_KEY_BAR_LAYOUT, editKeyBar, type KeyBarEdit, keyBarEditRefusal, keyBarItemId, keyBarItemLabel, type KeyBarLayout, keyBarLayoutOf } from "../../../packages/terminal/index.ts";
import { isOrdered, keepOrder, type Order, orderNow } from "./agent-order.ts";
import { type Tried, tryAlert } from "./alert-try.ts";
import { alertsNow, byPhone, canAlert, permission, TURNED, turnOff, turnOn, turnOnAnew } from "./alerts.ts";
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
import { BTN, BTN_GHOST, BTN_PRIMARY, CARD, Card, Choice, Fold, folded, FontField, Found, INPUT, KEY_ICONS, Row, Segmented, Sought, Stepper, stepRadio, SwitchRow, Toggle, useSought, Words } from "./settings-parts.tsx";
import { HerdrRow } from "./settings-herdr.tsx";
import { landAt } from "./settings-landing.ts";
import { alertsOf, alertsOff, all, chatSize, chosen, fields, fileSize, heard, notifySettings, saved, set as save, type SettingName, settings, settingsVersion, speaks, subscribeSettings, touch, uiSize } from "./settings.ts";
import { askAgain, discardFailed, editThemes, retrySave, sharedValue, syncPc, useSaveState } from "./settings-sync.ts";
import { ThemeFile, useBrought } from "./settings-theme-files.tsx";
import { CountsRow, VersionRow } from "./settings-update.tsx";
import { barNow, DEFAULT_SIZE, keepBar, SIZES, smallScreen, terminalSettings } from "./terminal/settings.ts";
import { use, used, type Use } from "./used.ts";
import { HOME, NARROW, reloadLanguage } from "./way.ts";
import { isOutdated, t } from "./words.ts";
import type { SettingsWords } from "./words/settings/en.ts";
import { alongWith } from "./twin-themes.ts";
/** The row can be visible without the person changing it. Only an edit here counts as a choice,
 * never receiving a choice from another device or pairing a theme with its twin. */
const measures: Partial<Record<SettingName, Use>> = {
  markdownStyle: "preference_markdown", sidebarRows: "preference_sidebar_rows", autoTabNames: "preference_tab_names", workingStyle: "preference_working_style",
  agentMarks: "preference_agent_marks", sidebarBackgroundWorkspaces: "preference_background_workspaces", foldHelpers: "preference_fold_helpers",
  foldWork: "preference_collapse", autoSendQueued: "preference_queue", webLinks: "preference_web_links", chatKeyRow: "preference_chat_keys",
};
const set: typeof save = (name, value, pc) => {
  const count = measures[name];
  if (count) used(count);
  save(name, value, pc);
};
type Group = keyof SettingsWords["groups"];
type ThemeKey = keyof SettingsWords["themes"];
/** The pages in their order, those of the agents and of the connections under a heading. */
const PAGES: readonly (readonly [heading: "agents" | "connections" | null, pages: readonly [Group, LucideIcon][]])[] = [
  [null, [["appearance", Palette], ["chat", MessageSquare], ["terminal", SquareTerminal], ["alerts", Bell], ["shortcuts", Keyboard]]],
  ["agents", [["agents", Bot], ["permissions", ShieldCheck], ["models", Cpu], ["usage", Gauge], ["browser", Globe]]],
  ["connections", [["runtime", Layers], ["devices", Server], ["github", GitPullRequest]]],
  [null, [["experimental", FlaskConical], ["about", Info]]],
];
const GROUPS = PAGES.flatMap(([, pages]) => pages);
const useAgentsPages = later(() => import("./settings-agents.tsx"), "first");
const AGENT_PAGES = new Set<Group>(["agents", "permissions", "models", "usage", "browser", "runtime", "experimental"]);
const LATER_PAGES = new Set<Group>(["shortcuts", "devices", "github"]);
const useShortcuts = later(() => import("./settings-shortcuts.tsx"), "first");
const Shortcuts = ({ w }: { w: SettingsWords }) => { const mod = useShortcuts(); useStands(mod !== null); return mod ? <mod.ShortcutsPage w={w} /> : <Awaited part={useShortcuts} />; };
const useEditor = later(() => import("./key-bar-editor.tsx"), "first"), KEY_BAR = `${HOME}/settings/key-bar`;
const LazyEditor = ({ w, children }: { w: SettingsWords; children: ReactNode }) => { const mod = useEditor(); useStands(mod !== null); return mod ? <mod.KeyBarEditor w={w}>{children}</mod.KeyBarEditor> : <Awaited part={useEditor} />; };
const useDevices = later(() => import("./settings-devices.tsx"), "first"), useGitHub = later(() => import("./settings-github.tsx"), "first");
const LazyDevices = (props: { pcs: readonly PcView[]; watchOnly: boolean; ofAccount: boolean; load: ReactNode; children: ReactNode }) => { const mod = useDevices(); /* the page of the account stands once that is known, and tells it by itself */ useStands(mod !== null && !props.ofAccount); return mod ? <mod.DevicesSettings {...props} /> : <Awaited part={useDevices} />; };
const LazyGitHub = (props: { pcs: readonly PcView[]; watchOnly: boolean }) => { const mod = useGitHub(); useStands(mod !== null); return mod ? <mod.GitHubSettings {...props} /> : <Awaited part={useGitHub} />; };
type Side = "dark" | "light";
/** Those of each side. Of a pair the light half stands on the light side, though its dark one has the same colours there. */
const THEMES: Readonly<Record<Side, readonly ThemeKey[]>> = { dark: ["amber", "charcoal", "codex", "catppuccin", "tokyo-night", "black", "gruvbox", "one-dark", "solarized", "kanagawa", "rose-pine", "dracula", "nord", "vesper"], light: ["amber", "charcoal", "codex", "catppuccin-latte", "tokyo-night-day", "gruvbox-light", "one-light", "solarized-light", "kanagawa-lotus", "rose-pine-dawn"] };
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

/** Keep the chosen card visible even when the other themes are folded. `named`: both sides are here, and each says which it is. */
function Themes({ w, own, watchOnly, side, named }: { w: SettingsWords; own: PcView; watchOnly: boolean; side: Side; named: boolean }) {
  const a = w.appearance, active = chosen(side), other = side === "dark" ? "light" : "dark", label = side === "dark" ? a.darkTheme : a.lightTheme;
  const here = fields(saved("ovis:custom-themes"))[side], imported = typeof here === "string" && here !== "", brought = useBrought().filter(({ id, sides }) => id === here || sides.includes(side));
  // Preserve a choice made on the opposite side in 0.5.19.
  const ours = THEMES[side], all = !imported && Object.hasOwn(w.themes, active) && !ours.some((id) => id === active) ? [...ours, active as ThemeKey] : ours;
  const [more, showMore] = useState(false), searching = useSought();
  const cards = more || searching ? all : all.filter((id, i) => i < 5 || id === active);
  // the keyboard needs a card to come in by, also before those of the themes somebody brought are here
  const stop: string | undefined = brought.some(({ id }) => id === here) ? here as string : !imported && all.some((id) => id === active) ? active : all[0];
  const card = (id: string, name: string, [bg, panel, raised, line, accent, text, dim, primary]: readonly string[], on: boolean, choose: () => void) => {
    const bar = (background: string | undefined, width = "") => <i className={`block h-0.75 rounded-full ${width}`} style={{ background }} />;
    return <button key={id} {...use(side === "dark" ? "preference_dark_theme" : "preference_light_theme")} type="button" role="radio" aria-checked={on} tabIndex={id === stop ? 0 : -1} disabled={watchOnly} onClick={choose} className={`flex min-w-0 flex-col gap-1.5 rounded-md text-left text-xs disabled:opacity-50 ${on ? "font-semibold text-strong" : "text-dim hover:text-text"}`}>
      <span className={`flex aspect-16/10 w-full gap-1 rounded-md border p-1.5 ${on ? "outline-2 outline-offset-2 outline-accent" : ""}`} aria-hidden="true" style={{ background: bg, borderColor: line }}>
        <span className="flex flex-[0_0_30%] flex-col gap-0.75 rounded-xs border p-1" style={{ background: panel, borderColor: line }}>{bar(accent)}{bar(dim, "w-[70%] opacity-70")}{bar(dim, "w-[55%] opacity-70")}</span>
        <span className="flex flex-1 flex-col gap-0.75 rounded-xs border p-1" style={{ background: raised, borderColor: line }}>{bar(text)}{bar(dim, "w-[70%] opacity-70")}<b className="mt-auto ml-auto size-2 rounded-full" style={{ background: primary }} /></span>
      </span>
      <span className="line-clamp-2 w-full px-0.5 leading-tight">{name}</span>
    </button>;
  };
  return <div className="flex flex-col gap-2 px-4 pt-1 pb-3.5">
    {named && <p className="text-xs text-dim" aria-hidden="true">{label}</p>}
    <div role="radiogroup" aria-label={label} onKeyDown={stepRadio} className={`grid grid-cols-3 gap-3 max-[359px]:grid-cols-2 ${cards.length + brought.length === 6 ? "min-[900px]:grid-cols-6" : "min-[900px]:grid-cols-5"}`}>
      {brought.map((one) => card(one.id, one.label(a), one.colors(side), one.id === here, () => editThemes(one.choose(side), own)))}
      {cards.map((id) => card(id, w.themes[id], PALETTES[`${id.replace(/-(?:latte|day)$/, "")} ${ONE_SIDED[id] ?? side}`]!.split(" "), !imported && active === id, () => {
        const also = typeof fields(saved("ovis:custom-themes"))[other] === "string" ? undefined : alongWith(id, side, active, chosen(other));
        set(`${side}Theme`, id, own);
        if (also) set(`${other}Theme`, also, own);
      }))}
    </div>
    {!searching && <button type="button" {...use("settings_all_themes")} className="flex min-h-8 items-center justify-center gap-1 self-center rounded-md px-3 text-xs text-dim hover:bg-hover touch:min-h-11" aria-expanded={more} aria-label={`${label} · ${w.restored.allThemes}`} onClick={() => showMore(!more)}>
      {w.restored.allThemes} ({all.length}) <ChevronRight size={14} className={more ? "-rotate-90" : "rotate-90"} aria-hidden />
    </button>}
  </div>;
}

const useSample = later(() => import("./chat/markdown.tsx"));
function MarkdownSample({ w }: { w: SettingsWords }) {
  const sample = useSample(), r = w.restored;
  return sample && <div className="says reply-prose m-3 rounded-md border border-hair bg-panel px-3 py-2"><sample.Markdown text={`### ${r.sampleHead}\n${r.sample}\n\n- ${r.item}\n\n> ${r.quote}`} /></div>;
}

/** The choice, its reset and its search words always use the same list. */
function Options<T extends string>({ measure, label, help, values, value, usual, pick, disabled = false, preview }: {
  measure: Use | undefined; label: string; help: string; values: Record<T, string>; value: NoInfer<T>; usual: NoInfer<T>; pick: (value: T) => void; disabled?: boolean; preview?: ReactNode;
}) {
  const options = (Object.keys(values) as T[]).map((v) => ({ value: v, label: values[v] }));
  return <Row measure={measure} label={label} help={help} preview={preview} keywords={`${measure === "preference_markdown" ? "Markdown " : ""}${options.map((o) => o.label).join(" ")}`} wide undo={!disabled && value !== usual && (() => pick(usual))}>
    <Segmented {...{ label, options, value, disabled }} onChange={pick} />
  </Row>;
}

function SidebarCard({ w, own, watchOnly, order }: { w: SettingsWords; own: PcView; watchOnly: boolean; order: Order }) {
  const r = w.restored;
  const { agentOrder, withinState } = w.rows, keep = (next: Partial<Order>): void => { keepOrder({ ...orderNow(), ...next }); notifySettings(); };
  return <Card group="sidebar" title={w.old.sidebar}>
    <Options measure={measures.sidebarRows} label={r.rows} help={r.rowsHelp} values={{ one: r.one, two: r.two }} value={settings.twoRows ? "two" : "one"} usual="one" pick={(v) => set("sidebarRows", v, own)} disabled={watchOnly} />
    <Row label={agentOrder.label} help={agentOrder.help} keywords={hinted(agentOrder)} undo={isOrdered() && (() => { keepOrder(null); notifySettings(); })}><Choice label={agentOrder.label} value={order.by} options={listed(agentOrder)} onChange={(by) => keep({ by })} /></Row>
    {order.by === "state" && <Row label={withinState.label} help={withinState.help} wide><Segmented label={withinState.label} value={order.within} options={(["wait", "recent", "name"] as const).map((value) => ({ value, label: withinState.options[value] }))} onChange={(within) => keep({ within })} /></Row>}
    <SwitchRow measure={measures.autoTabNames} label={r.tabs} help={r.tabsHelp} usual checked={settings.nameTabs} disabled={watchOnly} onChange={(v) => set("autoTabNames", v, own)} />
    <SwitchRow {...w.rows.treeNames} usual checked={sharedValue("autoWorktreeNames") !== false} disabled={watchOnly} onChange={(v) => set("autoWorktreeNames", v, own)} />
  </Card>;
}

function AppearancePage({ w, own, watchOnly }: { w: SettingsWords; own: PcView; watchOnly: boolean }) {
  const sysDark = useDarkSystem(), a = w.appearance, /* the side of a theme that was just brought along, where no other card shows it */ [also, setAlso] = useState<Side | null>(null);
  const r = w.restored;
  const sides = (["dark", "light"] as const).filter((side) => !settings.theme || settings.theme === side || side === also);
  const uiFontRaw = typeof saved("ovis:ui-font") === "string" ? String(saved("ovis:ui-font")) : "";
  const preset = uiFontRaw === "" ? "default" : uiFontRaw === "system-ui" ? "system" : uiFontRaw === '"Noto Sans"' ? "noto" : "custom";
  const [customFont, setCustomFont] = useState(preset === "custom"), small = smallScreen.matches;
  const phone = usePhone(), tree = kept("ovis:sidebar-agent-tree"), listless = tree && kept("ovis:sidebar-hide-agents-list"), o = w.old, { statusSigns } = w.rows;
  const here = settings.language ?? "system";
  const lh = terminalSettings.lineHeight, chatPx = chatSize() ?? uiSize(), filePx = fileSize() ?? chatPx, family = (key: string) => typeof all[key] === "string" ? all[key] : "";
  const step = (label: string, value: number, text: string, min: number, max: number, onChange: (v: number) => void, by = 1, typed?: string) => <Stepper label={label} value={value} text={text} min={min} max={max} step={by} typed={typed} dec={a.dec(label)} inc={a.inc(label)} onChange={onChange} />;
  const fontRow = (label: string, help: string, famKey: "terminalFontFamily" | "chatFontFamily", placeholder: string, sizeKey: "terminalFontSize" | "chatFontSize", val: number, isOwn: boolean, min: number, max: number) => (
    <Row label={label} help={help} wide undo={(isOwn || family(famKey) !== "") && (() => { set(famKey, "", own); set(sizeKey, null, own); })}>
      <FontField fixed={famKey === "terminalFontFamily"} label={label} value={family(famKey)} placeholder={placeholder} onCommit={(v) => set(famKey, v, own)} />{step(a[sizeKey], val, `${val}px`, min, max, (v) => set(sizeKey, v, own), 1, a.between(min, max))}
    </Row>
  );
  return <>
    <Card>
      <div>
        <Row label={a.theme} help={<>{w.help.theme} {w.help.themes}</>} wide undo={!watchOnly && !!settings.theme && (() => set("theme", "system", own))}><Segmented label={a.theme} value={settings.theme ?? "system"} disabled={watchOnly} onChange={(v) => { setAlso(null); set("theme", v, own); }} options={[{ value: "dark", label: a.dark }, { value: "light", label: a.light }, { value: "system", label: a.system }]} /></Row>
        <Found text={[a.theme, a.darkTheme, a.lightTheme, w.help.themes, ...Object.values(w.themes)]}>{sides.map((side) => <Themes key={side} {...{ w, own, watchOnly, side }} named={sides.length > 1} />)}</Found>
      </div>
      <ThemeFile w={w} own={own} watchOnly={watchOnly} onBrought={(brought) => setAlso(brought.includes(settings.theme ?? (sysDark ? "dark" : "light")) ? null : brought[0]!)} />
    </Card>
    <Card group="markdown">
      <Options measure={measures.markdownStyle} label={r.markdown} help={r.markdownHelp} values={{ editorial: r.editorial, tinted: r.tinted, colorful: r.colorful, plain: r.plain }} value={settings.markdown} usual="editorial" pick={(v) => set("markdownStyle", v, own)} disabled={watchOnly} />
      <Found text={["Markdown", r.markdown, r.markdownHelp, r.editorial, r.tinted, r.colorful, r.plain]}><MarkdownSample w={w} /></Found>
    </Card>
    <Card group="typography" title={w.sections.typography}>
      <Row label={a.uiFontSize} help={w.help.uiFontSize} undo={typeof all["uiFontSize"] === "number" && (() => set("uiFontSize", null, own))}>{step(a.uiFontSize, uiSize(), `${uiSize()}px`, 9, 20, (v) => set("uiFontSize", v, own))}</Row>
      <Row label={a.uiFont} help={w.help.uiFont} undo={(uiFontRaw !== "" || customFont) && (() => { setCustomFont(false); set("uiFontFamily", "", own); })}><Choice label={a.uiFont} value={customFont || preset === "custom" ? "custom" : preset} options={[{ value: "default", label: w.default }, { value: "system", label: a.system }, { value: "noto", label: "Noto Sans" }, { value: "custom", label: a.custom }]} onChange={(v) => { setCustomFont(v === "custom"); if (v !== "custom") set("uiFontFamily", v === "system" ? "system-ui" : v === "noto" ? '"Noto Sans"' : "", own); }} /></Row>
      {(customFont || preset === "custom") && <Row label={a.uiFontCustom} help={w.help.uiFontCustom} wide><FontField label={a.uiFontCustom} value={uiFontRaw} placeholder='"Noto Sans JP", "Segoe UI"' onCommit={(v) => set("uiFontFamily", v, own)} /></Row>}
      {fontRow(a.terminalFont, w.help.terminalFont, "terminalFontFamily", 'D2Coding, "Cascadia Mono"', "terminalFontSize", terminalSettings.size, terminalSettings.size !== DEFAULT_SIZE, SIZES.least, SIZES.most)}
      <Row label={a.terminalLineHeight} help={w.help.terminalLineHeight} undo={lh !== (small ? 1 : 1.1) && (() => set("terminalLineHeight", null, own))}>{step(a.terminalLineHeight, lh, `${lh.toFixed(2).replace(/(\.\d)0$/, "$1")}×`, 1, 1.6, (v) => set("terminalLineHeight", Number(v.toFixed(2)), own), .05)}</Row>
      {fontRow(a.chatFont, w.help.chatFont, "chatFontFamily", 'D2Coding, "Cascadia Mono"', "chatFontSize", chatPx, chatSize() !== null, 9, 24)}
    </Card>
    <Card group="interface">
      <Row label={a.density} help={w.help.density} wide undo={all["density"] === "compact" && (() => set("density", "comfortable", own))}><Segmented label={a.density} value={all["density"] === "compact" ? "compact" : "comfortable"} onChange={(v) => set("density", v, own)} options={[{ value: "comfortable", label: a.comfortable }, { value: "compact", label: a.compact }]} /></Row>
      <Row label={a.language} help={w.help.language} undo={!watchOnly && !!settings.language && (() => set("language", "system", own))} state={isOutdated() && <span className="inline-flex items-center gap-2 text-accent">{w.reloadLanguage}<button type="button" {...use("settings_reload")} className="underline" onClick={() => reloadLanguage(speaks())}>{w.reload}</button></span>}><Choice label={a.language} value={here} disabled={watchOnly} onChange={(v) => set("language", v, own)} options={[{ value: "system", label: a.system }, { value: "en", label: "English" }, { value: "ko", label: "한국어" }, { value: "ja", label: "日本語" }, { value: "zh", label: "简体中文" }]} /></Row>
    </Card>
    <SidebarCard w={w} own={own} watchOnly={watchOnly} order={orderNow()} />
    <Fold title={w.more}><Card group="sidebar-more" title={o.sidebar}>
      {!phone && <SwitchRow {...w.rows.peek} checked={all["sidebarPeek"] === true} onChange={(v) => set("sidebarPeek", v, own)} />}
      <SwitchRow measure={measures.sidebarBackgroundWorkspaces} label={r.background} help={r.backgroundHelp} checked={settings.separateBackground} usual={false} onChange={(v) => set("sidebarBackgroundWorkspaces", v, own)} />
      <SwitchRow measure={measures.foldHelpers} label={r.helpers} help={r.helpersHelp} checked={settings.foldHelpers} usual={false} onChange={(v) => set("foldHelpers", v, own)} />
      <Options measure={measures.agentMarks} label={r.marks} help={r.marksHelp} values={{ color: r.color, mono: r.mono }} value={settings.mono ? "mono" : "color"} usual="color" disabled={watchOnly} pick={(v) => set("agentMarks", v, own)} />
      <SwitchRow {...w.rows.context} checked={kept("ovis:sidebar-context")} onChange={(v) => set("sidebarContext", v, own)} />
      <SwitchRow {...w.rows.agentTree} checked={tree} onChange={(v) => set("sidebarAgentTree", v, own)} />
      {tree && <SwitchRow {...w.rows.hideAgents} checked={listless} onChange={(v) => set("sidebarHideAgentsList", v, own)} />}
      <Row label={statusSigns.label} help={statusSigns.help} keywords={hinted(statusSigns)} undo={settings.signs !== "herdr" && (() => set("statusIndicators", "herdr", own))}
        preview={<span className="inline-flex items-center gap-2">{(["working", "blocked", "done", "idle"] as const).map((status) => <span key={status} className="grid w-3 place-items-center empty:hidden"><StatusSign status={status} /></span>)}</span>}>
        <Choice label={statusSigns.label} value={settings.signs} onChange={(v) => set("statusIndicators", v, own)} options={listed(statusSigns, ["herdr", "classic", "earlier", "dots", "symbols"])} /></Row>
    </Card><Card group="chat-more" title={w.groups.chat}>
      <Options measure={measures.workingStyle} label={r.working} help={r.workingHelp} values={{ wool: r.wool, spark: r.spark, minimal: r.minimal, dot: r.dot }} value={settings.workingStyle} usual="wool" pick={(v) => set("workingStyle", v, own)} preview={<WorkingMark />} />
    </Card><Card group="typography-more" title={w.sections.typography}><Row label={a.fileFontSize} help={o.fileSizeHelp} undo={fileSize() !== null && (() => set("fileFontSize", null, own))}>{step(a.fileFontSize, filePx, `${filePx}px`, 9, 24, (v) => set("fileFontSize", v, own))}</Row></Card></Fold>
  </>;
}

function ChatPage({ w, own, watchOnly, phone }: { w: SettingsWords; own: PcView; watchOnly: boolean; phone: boolean }) {
  const r = w.restored;
  const thinking = !chatSettings.thinking ? "hidden" : chatSettings.thoughtsOpen ? "expanded" : "folded", back = (name: SettingName, usual: unknown, isOther: boolean) => isOther && (() => set(name, usual, own));
  /** Those the chat sends: ours, until somebody writes another one. */
  const replies = chatSettings.quickReplies && Array.isArray(all["quickReplies"]) ? all["quickReplies"].filter((x): x is string => typeof x === "string") : [...t.quickReplies];
  return <>
    <Card group="conversation" title={w.sections.conversation}>
      <Row label={w.chat.defaultView} help={w.help.defaultView} wide undo={back("defaultView", "auto", !!settings.opensWith)}><Segmented label={w.chat.defaultView} value={settings.opensWith ?? "auto"} onChange={(v) => set("defaultView", v, own)} options={[{ value: "auto", label: w.chat.auto }, { value: "chat", label: w.chat.chat }, { value: "terminal", label: w.chat.terminal }]} /></Row>
      <Row label={w.rows.newTab.label} help={w.rows.newTab.help} wide undo={back("newTabButton", "terminal", settings.newTab !== "terminal")}><Segmented label={w.rows.newTab.label} value={settings.newTab} onChange={(v) => set("newTabButton", v, own)} options={(["terminal", "choose", "agent"] as const).map((value) => ({ value, label: w.rows.newTab.options[value] }))} /></Row>
      <Row label={w.chat.thinking} help={w.help.thinking} wide undo={!watchOnly && (chatSettings.thinking || chatSettings.thoughtsOpen) && (() => { set("showThinking", false, own); set("expandThinking", false, own); })}><Segmented label={w.chat.thinking} value={thinking} onChange={(v) => { if (v === "hidden") set("showThinking", false, own); else { if (!chatSettings.thinking) set("showThinking", true, own); set("expandThinking", v === "expanded", own); } }} options={[{ value: "hidden", label: w.chat.hidden, disabled: watchOnly }, { value: "folded", label: w.chat.folded, disabled: watchOnly && !chatSettings.thinking }, { value: "expanded", label: w.chat.expanded, disabled: watchOnly && !chatSettings.thinking }]} /></Row>
      {!phone && <Row label={w.chat.width} help={w.help.chatWidth} wide undo={back("chatWidth", "default", (settings.chatWidth ?? "default") !== "default")}><Segmented label={w.chat.width} value={settings.chatWidth ?? "default"} onChange={(v) => set("chatWidth", v, own)} options={[{ value: "narrow", label: w.chat.narrow }, { value: "default", label: w.default }, { value: "wide", label: w.chat.wide }, { value: "full", label: w.chat.full }]} /></Row>}
      <Options measure={measures.foldWork} label={r.collapse} help={r.collapseHelp} values={{ off: w.off, commands: r.commands, updates: r.updates }} value={chatSettings.collapse} usual="updates" pick={(v) => set("foldWork", v, own)} />
      <SwitchRow label={w.chat.handed} help={w.help.handed} usual={false} checked={chatSettings.handed} onChange={(v) => set("showDelegatedTasks", v, own)} />
    </Card>
    <Card group="composer" title={w.sections.composer}>
      <SwitchRow label={touch ? w.chat.returnNewLine : w.chat.enterSends} help={touch ? w.help.returnNewLine : w.help.enterSends} usual checked={touch ? !chatSettings.enterSends : chatSettings.enterSends} onChange={(v) => set("enterSends", touch ? !v : v, own)} />
      <SwitchRow measure={measures.autoSendQueued} label={r.queue} help={r.queueHelp} checked={chatSettings.autoSend} usual disabled={watchOnly} onChange={(v) => set("autoSendQueued", v, own)} />
      <SwitchRow label={w.chat.longPaste} help={w.help.longPaste} usual checked={chatSettings.longPaste} onChange={(v) => set("composerAttachLongPaste", v, own)} />
      <SwitchRow label={w.chat.artifacts} help={w.help.artifacts} usual={false} checked={chatSettings.artifacts} onChange={(v) => set("composerArtifacts", v, own)} />
      {touch && <SwitchRow label={w.chat.suggestion} help={w.help.suggestion} usual={false} checked={chatSettings.suggests} onChange={(v) => set("suggestionChip", v, own)} />}
    </Card>
    <Card group="quick-replies" title={w.sections.quickReplies}>
      <SwitchRow label={w.chat.showReplies} help={w.help.showReplies} checked={chatSettings.showsReplies} disabled={watchOnly} onChange={(v) => set("showQuickReplies", v, own)} />
      {chatSettings.showsReplies && <Found text={[w.chat.showReplies, w.help.showReplies]}><div className="flex flex-col gap-2 px-4 py-3">
        <ol className="flex flex-col gap-1.5">{replies.map((reply, i) => <li key={i} className="flex items-center gap-1.5"><input className={`${INPUT} flex-1`} value={reply} maxLength={200} disabled={watchOnly} aria-label={w.chat.reply(i + 1)} onChange={(e) => set("quickReplies", replies.map((cur, at) => at === i ? e.target.value : cur), own)} /><button type="button" className={`${TOOL} text-dim`} disabled={watchOnly} aria-label={w.chat.removeReply(i + 1)} onClick={() => set("quickReplies", replies.filter((_, at) => at !== i), own)}><X size={14} aria-hidden="true" /></button></li>)}</ol>
        <div className="flex flex-wrap gap-2 pt-1"><button type="button" className={BTN} disabled={watchOnly || replies.length >= 12} onClick={() => set("quickReplies", [...replies, ""], own)}><Plus size={14} aria-hidden="true" />{w.chat.addReply}</button><button type="button" className={BTN_GHOST} disabled={watchOnly} onClick={() => set("quickReplies", [...DEFAULT_REPLIES], own)}>{w.chat.restoreReplies}</button></div>
      </div></Found>}
    </Card>
    <Card group="file-viewer" title={w.sections.files}>
      {!phone && <Row label={w.chat.openFiles} help={w.help.openFiles} wide undo={back("fileOpen", "split", settings.opensLarge)}><Segmented label={w.chat.openFiles} value={settings.opensLarge ? "popup" : "split"} onChange={(v) => set("fileOpen", v, own)} options={[{ value: "split", label: w.chat.besidePane }, { value: "popup", label: w.chat.wholePage }]} /></Row>}
      <Options measure={measures.webLinks} label={r.links} help={r.linksHelp} values={{ tab: r.tab, panel: r.panel }} value={settings.webLinks} usual="panel" pick={(v) => set("webLinks", v, own)} />
      <SwitchRow label={w.chat.wrapCode} help={w.help.wrapCode} usual={false} checked={settings.wraps} onChange={(v) => set("wrapCode", v, own)} />
    </Card>
  </>;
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
    const now = barNow(), change: KeyBarEdit = { type: "layout", layout };
    // nobody made a bar yet
    if (layout === "custom" && now.keyBarCustomItems === null && keyBarLayoutOf(now.keyBarItems) !== "custom") { setRefused(null); found(); return go(KEY_BAR); }
    setRefused(keyBarEditRefusal(now, change) && change);
    const then = editKeyBar(now, change);
    if (then !== now) keepBar(then);
  };
  const flip = (label: string, help: string, key: SettingName, checked: boolean, usual = false) => <SwitchRow label={label} help={help} usual={usual} checked={checked} onChange={(v) => set(key, v, own)} />;
  return <>
    <Card>
      <Row label={inputMode.label} help={inputMode.help} keywords={hinted(inputMode)} undo={terminalSettings.line && (() => set("terminalInputMode", "direct", own))}><Choice label={inputMode.label} value={terminalSettings.line ? "line" : "direct"} onChange={(v) => set("terminalInputMode", v, own)} options={listed(inputMode)} /></Row>
      <Row label={displayMode.label} help={displayMode.help} keywords={hinted(displayMode)} undo={terminalSettings.wide !== mode && (() => set("terminalDisplayMode", mode, own))}><Choice label={displayMode.label} value={terminalSettings.wide} onChange={(v) => set("terminalDisplayMode", v, own)} options={listed(displayMode, [...touch ? [] : ["fit" as const], "wrap", "original"])} /></Row>
      {hasHerdr && <Row label={herdrWindow.label} help={herdrWindow.help} keywords={hinted(herdrWindow)} undo={terminalSettings.shares && (() => set("releasePaneAway", false, own))}><Choice label={herdrWindow.label} value={!terminalSettings.shares ? "separate" : terminalSettings.follows ? "follow" : "alongside"} options={listed(herdrWindow)} onChange={(v) => { set("releasePaneAway", v !== "separate", own); set("followHerdrFocus", v === "follow", own); }} /></Row>}
      {!phone && <Row label={r.wheelSpeed} help={<>{h.wheelSpeed} {w.nextTerminal}</>} undo={terminalSettings.wheelSpeed !== 1 && (() => set("terminalWheelSpeed", 1, own))}><Stepper label={r.wheelSpeed} value={terminalSettings.wheelSpeed} text={`${terminalSettings.wheelSpeed}×`} min={1} max={10} dec={w.appearance.dec(r.wheelSpeed)} inc={w.appearance.inc(r.wheelSpeed)} onChange={(v) => set("terminalWheelSpeed", v, own)} /></Row>}
      {flip(r.secretField, h.secretField, "terminalSecretField", terminalSettings.hiddenField, touch)}
      {flip(r.clipboard, h.clipboard, "paneClipboard", terminalSettings.copies, true)}
      {hasCore && flip(r.images, h.images, "terminalImages", terminalSettings.pictures ?? true, true)}
    </Card>
    <Card group="key-bar" title={w.rows.keyBar.label} help={w.rows.keyBar.help}>
      <div>
        <Row label={w.rows.barLayout.label} help={w.rows.barLayout.help} state={refused && keyBarEditRefusal(barNow(), refused) && <span role="status">{w.keyBar.fullMine}</span>} wide undo={bar !== DEFAULT_KEY_BAR_LAYOUT && (() => choose(DEFAULT_KEY_BAR_LAYOUT))}><Segmented label={w.rows.barLayout.label} value={bar} options={(["lean", "full", "custom"] as const).map((value) => ({ value, label: w.rows.barLayout.options[value] }))} onChange={choose} /></Row>
        <Found text={[w.rows.keyBar.label, w.rows.keyBar.help]}><BarPicture /></Found>
      </div>
      <Row label={w.rows.keyBar.keys} keywords={`${w.rows.keyBar.label} ${w.rows.keyBar.help}`} undo={turned.length > 0 && (() => { for (const [key] of turned) set(key, false, own); })}><a {...use("keybar_open")} href={KEY_BAR} onClick={found} className={`${BTN} flex-none whitespace-nowrap`}>{w.old.editKeyBar}</a></Row>
      {looksFor && touch && <BarSwitches w={w} own={own} />}
    </Card>
  </>;
}

/** Nobody tells of a permission that changed in the browser's or the phone's settings: it is read as somebody comes back. */
const ALERTS_CHANGE = [TURNED, "storage", "focus", "visibilitychange"];
function hearAlerts(changed: () => void): () => void { for (const ev of ALERTS_CHANGE) window.addEventListener(ev, changed); return () => { for (const ev of ALERTS_CHANGE) window.removeEventListener(ev, changed); }; }

function AlertsPage({ w, own, pcs }: { w: SettingsWords; own: PcView; pcs: readonly PcView[] }) {
  const [busy, setBusy] = useState(false), [tried, setTried] = useState<Tried | "tries" | null>(null), [msg, setMsg] = useState<string | null>(null);
  const now = useSyncExternalStore(hearAlerts, alertsNow), may = useSyncExternalStore(hearAlerts, () => canAlert() ? permission() : null);
  const supported = canAlert(), denied = supported && may === "denied", refusal = byPhone ? w.alerts.deniedPhone : w.alerts.denied;
  const togglePush = async (): Promise<void> => {
    setBusy(true); setMsg(null); setTried(null);
    try { if (now !== "off") { await turnOff(); setMsg(t.alertsOff); } else { const ok = await turnOn(); setMsg(ok ? t.alertsOn : permission() === "denied" ? refusal : t.alertsFailed); } }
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
  /** What the switch itself does not say: where they are on all the same, as the open page tells of them until somebody turns them off, and what is in the way of the rest. */
  const state = [now === "page" ? t.alertsNow(now) : now === "off" && !alertsOff() && t.alertsNow("here"), denied ? refusal : msg ?? (!supported && (byPhone ? w.alerts.updateApp : w.alerts.httpsOnly))].filter(Boolean).join(" · ");
  const pcsOff = Array.isArray(heard["pcsOff"]) ? heard["pcsOff"].filter((x): x is string => typeof x === "string") : [];
  const filter = (name: "permission" | "error" | "workers", label: string) => <SwitchRow label={label} checked={alertsOf[name]} onChange={(on) => set("alertFilters", { [name]: on }, own)} />;
  return <>
    <Card>
      <Row label={w.alerts.device} keywords={w.alerts.turnOn} state={state && <span role="status">{state}</span>}><Toggle label={w.alerts.device} checked={now !== "off"} disabled={busy || (now === "off" && (!supported || denied))} onChange={() => void togglePush()} /></Row>
      {/* where they are off there is nothing to try */}
      {now !== "off" && <Row label={w.rows.testAlert.label} help={w.rows.testAlert.help} state={came && <span className="flex flex-wrap items-center gap-x-3 gap-y-2"><span role="status">{came}</span>{lost && <button type="button" {...use("settings_alerts_anew")} className={BTN_PRIMARY} disabled={busy} onClick={() => void anew()}>{w.old.onAgain}</button>}</span>}><button type="button" {...use("settings_alerts_test")} className={BTN} disabled={busy || tried === "watch"} onClick={() => void sendOne()}>{tried === "tries" ? w.old.sending : w.old.sendTest}</button></Row>}
      <SwitchRow label={w.alerts.sound} help={w.help.alertSound} usual={false} checked={settings.sound} onChange={(v) => set("alertSound", v, own)} />
    </Card>
    <Card group="alert-when" title={w.alerts.when} help={w.help.alertWhen}>
      <SwitchRow label={w.alerts.question} checked={alertsOf.question} onChange={(on) => set("alertInput", on, own)} />
      {filter("permission", w.alerts.permission)}
      {filter("error", w.alerts.error)}
      <Row label={w.alerts.done} wide><Segmented label={w.alerts.done} value={alertsOf.done} onChange={(v) => set("alertDone", v, own)} options={(["off", "long", "always"] as const).map((value) => ({ value, label: w.alerts.which[value] }))} /></Row>
      {alertsOf.done !== "off" && filter("workers", w.alerts.workers)}
    </Card>
    {pcs.length > 1 && <Card group="alert-pcs" title={w.sections.alertsFrom} help={w.help.alertsFrom}>{pcs.filter((pc) => !pc.twin).map((pc) => { const key = pc.server ?? pc.name; return <SwitchRow key={pc.address} label={pc.name || t.host} checked={!pcsOff.includes(key) && !pcsOff.includes(pc.name)} onChange={(on) => set("alertFilters", { pcsOff: on ? pcsOff.filter((x) => x !== key && x !== pc.name) : [...pcsOff, key] }, own)} />; })}</Card>}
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
  const groups = GROUPS.filter(([id]) => id !== "shortcuts" || !phone);
  const edits = at["page"] === "key-bar", ofAccount = at["page"] === "account", raw = edits ? "terminal" : at["page"] === "environments" || at["page"] === "account" ? "devices" : at["page"] as Group | undefined, page = groups.some(([id]) => id === raw) ? raw! : narrow ? null : "appearance";
  const [query, setQuery] = useState(""), field = useRef<HTMLInputElement>(null), body = useRef<HTMLDivElement>(null), [linked] = useState(() => new URLSearchParams(location.search).get("at")), goal = useRef<Goal>(linked && page ? { page, at: linked } : null);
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
    const to = goal.current, box = body.current;
    if (searching || !box || !to || to.page !== page) return;
    return landAt(box, to.at, () => { goal.current = null; });
  }, [page, searching]);
  const pageOf = (id: Group, sought = false): ReactNode => id === "appearance" ? <AppearancePage w={w} own={own} watchOnly={watchOnly} />
    : id === "chat" ? <ChatPage w={w} own={own} watchOnly={watchOnly} phone={phone} />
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
  const group = (key: string | number, heading: string | null, links: ReactNode) => <div key={key} className="flex flex-col gap-0.5">{heading && <p className="px-3 text-xs font-semibold text-dim">{heading}</p>}{narrow ? <div className={CARD}>{links}</div> : links}</div>;
  /** From one page to the next with the arrows, as in a list. */
  const walk = (e: ReactKeyboardEvent<HTMLElement>): void => {
    const links = [...e.currentTarget.querySelectorAll<HTMLElement>("a")], from = links.indexOf(document.activeElement as HTMLElement), to = { ArrowDown: from + 1, ArrowUp: from - 1, Home: 0, End: links.length - 1 }[e.key];
    if (from < 0 || to === undefined) return;
    e.preventDefault(); links[(to + links.length) % links.length]?.focus();
  };
  const banners = <>{watchOnly && <p role="status" className="rounded-lg border border-hair bg-frame px-4 py-2.5 text-xs text-dim">{w.watchOnly}</p>}{save.failed && <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-blocked bg-blocked-soft px-4 py-2.5 text-xs"><p className="min-w-0 flex-1 text-strong">{save.retrying ? w.saving : w.saveFailed}</p><div className="flex items-center gap-2"><button type="button" className={BTN} disabled={save.retrying} onClick={discardFailed}>{w.discard}</button><button type="button" {...use("trouble_again")} className={BTN} disabled={save.retrying} onClick={() => void retrySave(own)}>{w.retry}</button></div></div>}</>;
  const found = <Sought.Provider value={words}><div className="finds flex flex-col gap-5">{groups.map(([id]) => <div key={id} data-page={id} className="flex flex-col gap-5">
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
          {PAGES.map(([heading, pages], i) => group(i, heading && w.sections[heading], pages.filter(([id]) => groups.some(([one]) => one === id)).map(navLink)))}
        </div>}
      </nav>}
      {/* under a search the page stays as it was, with what somebody was writing there */}
      {edits && <div hidden={searching} className={`min-h-0 min-w-0 ${narrow ? "" : "col-start-2"}`}><LazyEditor w={w}>{touch && <Card><BarSwitches w={w} own={own} /></Card>}</LazyEditor></div>}
      {page && !edits && <div key={page} ref={body} hidden={searching} className={room}><div className={around}><div className={rows}>{banners}{pageOf(page)}</div></div></div>}
      {searching && <div role="region" aria-label={w.found} className={room}><div className={around}><div className={rows}>{banners}{found}</div></div></div>}
    </div></Words.Provider>
  );
}
