import { ALargeSmall, AppWindow, ArrowDownUp, ArrowLeft, Bell, BellRing, Bot, Brain, CheckCheck, ChevronLeft, ChevronRight, CircleDot, ClipboardCopy, ClipboardPaste, Code, CornerDownLeft, Cpu, FileText, FlaskConical, FoldVertical, Forward, Gauge, GitPullRequest, Globe, Hand, History, Image as ImageIcon, Info, Keyboard, Languages, Layers, ListChecks, ListTree, LockKeyhole, type LucideIcon, MessageCircleQuestionMark, MessageSquare, MessageSquareReply, MessagesSquare, Monitor, MonitorDown, Mouse, MousePointer2, MoveHorizontal, MoveVertical, OctagonX, Palette, PanelBottom, PanelRight, Paperclip, Plus, Rows3, Search, Server, ShieldAlert, ShieldCheck, Sparkles, SquareTerminal, SunMoon, TextCursorInput, Timer, Type, Underline, Vibrate, Volume2, WrapText, X, Zap } from "lucide-react";
import { Fragment, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { DEFAULT_KEY_BAR_LAYOUT, editKeyBar, type KeyBarEdit, keyBarEditRefusal, keyBarItemId, keyBarItemLabel, type KeyBarLayout, keyBarLayoutOf, PREDICTIVE_ECHO_CHOICES } from "../../packages/terminal/index.ts";
import { isOrdered, keepOrder, type Order, orderNow } from "./agent-order.ts";
import { type Tried, tryAlert } from "./alert-try.ts";
import { alertsNow, byPhone, canAlert, permission, TURNED, turnOff, turnOn, turnOnAnew } from "./alerts.ts";
import { Awaited } from "./awaited.tsx";
import { chatSettings, DEFAULT_REPLIES } from "./chat/settings.ts";
import { copyTold } from "./copy.ts";
import { go } from "./go.ts";
import { install, offerNow, onOffer } from "./install-app.ts";
import { later, useStands } from "./later.ts";
import type { ScreenProps } from "./main.tsx";
import { ONE_SIDED } from "./one-sided.ts";
import { matching, StatusSign, TOOL } from "./parts.tsx";
import type { PcView } from "./pc.ts";
import { ownOf, pcOf } from "./pcs.ts";
import { recall } from "./remember.ts";
import { BTN, BTN_GHOST, BTN_PRIMARY, CARD, Card, Chip, Chips, Choice, Fold, folded, FontField, Found, INPUT, KEY_ICONS, Row, Segmented, Sought, Stepper, stepRadio, SwitchRow, useSought, Words } from "./settings-parts.tsx";
import { HerdrRow } from "./settings-herdr.tsx";
import { alertsOf, alertsOff, all, chatSize, chosen, fields, fileSize, heard, notifySettings, saved, set, settings, settingsVersion, speaks, subscribeSettings, touch, uiSize } from "./settings.ts";
import { askAgain, discardFailed, editThemes, RENDERER_CHOICES, RENDERER_KEY, retrySave, storedRenderer, syncPc, useSaveState } from "./settings-sync.ts";
import { ThemeFile, useBrought } from "./settings-theme-files.tsx";
import { CountsRow, VersionRow } from "./settings-update.tsx";
import { barNow, HISTORY_MB, keepBar, SIZES, smallScreen, terminalSettings } from "./terminal/settings.ts";
import { HOME, NARROW, reloadLanguage } from "./way.ts";
import { isOutdated, t } from "./words.ts";
import type { SettingsWords } from "./words/settings/en.ts";
import { report } from "./timings-kept.ts";
import { alongWith } from "./twin-themes.ts";
type Group = keyof SettingsWords["groups"];
type ThemeKey = keyof SettingsWords["themes"];
/** The pages in the order and under the headings of today's settings. */
const PAGES: readonly (readonly [heading: "agents" | "connections" | null, pages: readonly [Group, LucideIcon][]])[] = [
  [null, [["appearance", Palette], ["chat", MessageSquare], ["terminal", SquareTerminal], ["alerts", Bell], ["shortcuts", Keyboard]]],
  ["agents", [["agents", Bot], ["permissions", ShieldCheck], ["models", Cpu], ["usage", Gauge]]],
  ["connections", [["runtime", Layers], ["devices", Server], ["github", GitPullRequest]]],
  [null, [["experimental", FlaskConical], ["about", Info]]],
];
const GROUPS = PAGES.flatMap(([, pages]) => pages);
const useAgentsPages = later(() => import("./settings-agents.tsx"), "first");
const AGENT_PAGES = new Set<Group>(["agents", "permissions", "models", "usage", "runtime", "experimental"]);
const LATER_PAGES = new Set<Group>(["shortcuts", "devices", "github"]);
const useShortcuts = later(() => import("./settings-shortcuts.tsx"), "first");
const Shortcuts = ({ w }: { w: SettingsWords }) => { const mod = useShortcuts(); useStands(mod !== null); return mod ? <mod.ShortcutsPage w={w} /> : <Awaited part={useShortcuts} />; };
const useEditor = later(() => import("./key-bar-editor.tsx"), "first"), KEY_BAR = `${HOME}/settings/key-bar`;
const LazyEditor = ({ w, children }: { w: SettingsWords; children: ReactNode }) => { const mod = useEditor(); useStands(mod !== null); return mod ? <mod.KeyBarEditor w={w}>{children}</mod.KeyBarEditor> : <Awaited part={useEditor} />; };
const useDevices = later(() => import("./settings-devices.tsx"), "first"), useGitHub = later(() => import("./settings-github.tsx"), "first");
const LazyDevices = (props: { pcs: readonly PcView[]; watchOnly: boolean; ofAccount: boolean; load: ReactNode; children: ReactNode }) => { const mod = useDevices(); /* the page of the account stands once that is known, and tells it by itself */ useStands(mod !== null && !props.ofAccount); return mod ? <mod.DevicesSettings {...props} /> : <Awaited part={useDevices} />; };
const LazyGitHub = (props: { pcs: readonly PcView[]; watchOnly: boolean }) => { const mod = useGitHub(); useStands(mod !== null); return mod ? <mod.GitHubSettings {...props} /> : <Awaited part={useGitHub} />; };
const THEMES: readonly ThemeKey[] = ["amber", "charcoal", "codex", "catppuccin", "catppuccin-latte", "tokyo-night", "tokyo-night-day"];
const PALETTES: Record<string, string> = {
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

const REACHES = touch ? 0 : 22;
function ThemeStrip({ w, own, watchOnly, side, onSide }: { w: SettingsWords; own: PcView; watchOnly: boolean; side: "dark" | "light"; onSide: (s: "dark" | "light") => void }) {
  const active = chosen(side), themes = `${w.appearance.darkTheme} ${w.appearance.lightTheme} ${Object.values(w.themes).join(" ")}`, other = side === "dark" ? "light" : "dark", modeOf = (id: ThemeKey) => ONE_SIDED[id] ?? side;
  const here = fields(saved("ovis:custom-themes"))[side], imported = typeof here === "string" && here !== "", brought = useBrought();
  const first = THEMES.filter((id) => modeOf(id) === side), rest = THEMES.filter((id) => modeOf(id) !== side), label = side === "dark" ? w.appearance.darkTheme : w.appearance.lightTheme, key = `${side}Theme`;
  // the keyboard needs a card to come in by, also before those of the themes somebody brought are here
  const stop: string | undefined = brought.some(({ id }) => id === here) ? here as string : !imported && THEMES.some((id) => id === active) ? active : first[0], strip = useRef<HTMLDivElement>(null), [more, setMore] = useState({ before: false, after: false });
  const look = (): void => { const el = strip.current; if (el) setMore({ before: el.scrollLeft > 1, after: el.scrollLeft + el.clientWidth < el.scrollWidth - 1 }); };
  useEffect(() => {
    const el = strip.current, on = el?.querySelector<HTMLElement>("[aria-checked=true]");
    if (el && on && (on.offsetLeft < el.scrollLeft || on.offsetLeft + on.offsetWidth > el.scrollLeft + el.clientWidth)) el.scrollLeft = on.offsetLeft - (el.clientWidth - on.offsetWidth) / 2;
    look();
  }, [side, active, here, brought.length]);
  useEffect(() => { if (!strip.current) return; const sizes = new ResizeObserver(look); sizes.observe(strip.current); return () => sizes.disconnect(); }, []);
  const card = (id: ThemeKey) => cardOf(id, w.themes[id], PALETTES[`${id.replace(/-(?:latte|day)$/, "")} ${modeOf(id)}`]!.split(" "), !imported && active === id, () => {
    const also = typeof fields(saved("ovis:custom-themes"))[other] === "string" ? undefined : alongWith(id, side, active, chosen(other));
    set(key, id, own);
    if (also) set(`${other}Theme`, also, own);
  });
  const rule = <span className="mt-1.5 mb-5 w-px flex-none bg-line-strong" aria-hidden="true" />;
  const cardOf = (id: string, name: string, [bg, panel, raised, line, accent, text, dim, primary]: readonly string[], on: boolean, choose: () => void) => {
    const bar = (background: string | undefined, width = "") => <i className={`block h-0.75 rounded-full ${width}`} style={{ background }} />;
    return (
      <button key={id} type="button" role="radio" aria-checked={on} tabIndex={id === stop ? 0 : -1} disabled={watchOnly} onClick={choose}
        className={`flex w-31 flex-none flex-col gap-1.5 rounded-lg border p-1.5 text-left text-xs disabled:opacity-50 ${on ? "border-line-strong bg-hover font-semibold text-strong shadow-control" : "border-transparent text-dim hover:bg-hover hover:text-text"}`}>
        <span className="flex aspect-16/10 gap-1 rounded-sm border p-1" aria-hidden="true" style={{ background: bg, borderColor: line }}>
          <span className="flex flex-[0_0_30%] flex-col gap-0.75 rounded-sm border p-1" style={{ background: panel, borderColor: line }}>{bar(accent)}{bar(dim, "w-[70%] opacity-70")}{bar(dim, "w-[55%] opacity-70")}</span>
          <span className="flex flex-1 flex-col gap-0.75 rounded-sm border p-1" style={{ background: raised, borderColor: line }}>{bar(text)}{bar(dim, "w-[70%] opacity-70")}<b className="mt-auto ml-auto size-2 rounded-full" style={{ background: primary }} /></span>
        </span>
        <span className="truncate leading-4">{name}</span>
      </button>
    );
  };
  const arrow = (by: 1 | -1, Icon: LucideIcon, at: string) => <button type="button" tabIndex={-1} aria-label={by < 0 ? w.appearance.before : w.appearance.after} className={`absolute top-10.5 grid size-7.5 -translate-y-1/2 place-items-center rounded-full border border-hair-strong bg-raised text-text shadow-card hover:text-strong touch:hidden ${at}`} onClick={() => strip.current?.scrollBy({ left: by * strip.current.clientWidth * .8, behavior: "smooth" })}><Icon size={16} aria-hidden="true" /></button>;
  return <div>
    <Row icon={Palette} label={label} help={w.help.themes} keywords={themes} undo={!watchOnly && (imported || active !== "codex") && (() => set(key, "codex", own))}><button type="button" className={BTN_GHOST} onClick={() => onSide(other)}>{other === "dark" ? w.appearance.showDark : w.appearance.showLight}</button></Row>
    <Found text={[label, w.help.themes, themes]}><div className="relative px-4 pb-2">
      <div ref={strip} role="radiogroup" aria-label={label} onScroll={look} onKeyDown={stepRadio} style={{ clipPath: `inset(0 ${more.after ? REACHES : 0}px 0 ${more.before ? REACHES : 0}px)` }} className="relative flex items-stretch gap-3 overflow-x-auto pb-1 [scrollbar-width:none]">{brought.map((one) => cardOf(one.id, one.label(w.appearance), one.colors(side), one.id === here, () => editThemes(one.choose(side), own)))}{brought.length > 0 && rule}{first.map(card)}{rest.length > 0 && rule}{rest.map(card)}</div>
      {more.before && arrow(-1, ChevronLeft, "left-2")}{more.after && arrow(1, ChevronRight, "right-2")}
    </div></Found>
  </div>;
}

function SidebarCard({ w, order }: { w: SettingsWords; order: Order }) {
  const { agentOrder, withinState } = w.rows, keep = (next: Partial<Order>): void => { keepOrder({ ...orderNow(), ...next }); notifySettings(); };
  const options = <T extends string>(of: Readonly<Record<T, string>>) => (Object.entries(of) as [T, string][]).map(([value, label]) => ({ value, label }));
  return <Card group="sidebar" title={w.old.sidebar}>
    <Row icon={ArrowDownUp} label={agentOrder.label} help={agentOrder.help} wide undo={isOrdered() && (() => { keepOrder(null); notifySettings(); })}><Segmented label={agentOrder.label} value={order.by} options={options(agentOrder.options)} onChange={(by) => keep({ by })} /></Row>
    {order.by === "state" && <Row icon={ArrowDownUp} label={withinState.label} help={withinState.help} wide><Segmented label={withinState.label} value={order.within} options={options(withinState.options)} onChange={(within) => keep({ within })} /></Row>}
  </Card>;
}

function AppearancePage({ w, own, watchOnly }: { w: SettingsWords; own: PcView; watchOnly: boolean }) {
  const sysDark = useDarkSystem(), drawn = settings.theme ?? (sysDark ? "dark" : "light"), [picked, setPicked] = useState<"dark" | "light" | null>(null), a = w.appearance;
  const uiFontRaw = typeof saved("ovis:ui-font") === "string" ? String(saved("ovis:ui-font")) : "";
  const preset = uiFontRaw === "" ? "default" : uiFontRaw === "system-ui" ? "system" : uiFontRaw === '"Noto Sans"' ? "noto" : "custom";
  const [customFont, setCustomFont] = useState(preset === "custom"), small = smallScreen.matches;
  const phone = usePhone(), tree = kept("ovis:sidebar-agent-tree"), listless = tree && kept("ovis:sidebar-hide-agents-list"), o = w.old;
  // a language that only today's screens have stays as it was chosen; here it is English
  const here = settings.language ?? "system";
  const lh = terminalSettings.lineHeight, chatPx = chatSize() ?? uiSize(), filePx = fileSize() ?? chatPx, family = (key: string) => typeof all[key] === "string" ? all[key] : "";
  const step = (label: string, value: number, text: string, min: number, max: number, onChange: (v: number) => void, by = 1, typed?: string) => <Stepper label={label} value={value} text={text} min={min} max={max} step={by} typed={typed} dec={a.dec(label)} inc={a.inc(label)} onChange={onChange} />;
  const fontRow = (icon: LucideIcon, label: string, help: string, famKey: string, placeholder: string, sizeKey: "terminalFontSize" | "chatFontSize", val: number, isOwn: boolean, min: number, max: number) => (
    <Row icon={icon} label={label} help={help} wide undo={(isOwn || family(famKey) !== "") && (() => { set(famKey, "", own); set(sizeKey, null, own); })}>
      <FontField label={label} value={family(famKey)} placeholder={placeholder} onCommit={(v) => set(famKey, v, own)} /><span className="sheet:ml-auto">{step(a[sizeKey], val, `${val}px`, min, max, (v) => set(sizeKey, v, own), 1, a.between(min, max))}</span>
    </Row>
  );
  return <>
    <Card>
      <Row icon={SunMoon} label={a.theme} help={w.help.theme} wide undo={!watchOnly && !!settings.theme && (() => set("theme", "system", own))}><Segmented label={a.theme} value={settings.theme ?? "system"} disabled={watchOnly} onChange={(v) => set("theme", v, own)} options={[{ value: "dark", label: a.dark }, { value: "light", label: a.light }, { value: "system", label: a.system }]} /></Row>
      <ThemeStrip w={w} own={own} watchOnly={watchOnly} side={picked ?? drawn} onSide={setPicked} />
      {/* the side that is drawn now where the theme has it, so that the change shows */}
      <ThemeFile w={w} own={own} watchOnly={watchOnly} onBrought={(sides) => setPicked(sides.includes(drawn) ? drawn : sides[0]!)} />
    </Card>
    <Card group="typography" title={w.sections.typography}>
      <Row icon={ALargeSmall} label={a.uiFontSize} help={w.help.uiFontSize} undo={typeof all["uiFontSize"] === "number" && (() => set("uiFontSize", null, own))}>{step(a.uiFontSize, uiSize(), `${uiSize()}px`, 9, 20, (v) => set("uiFontSize", v, own))}</Row>
      <Row icon={Type} label={a.uiFont} help={w.help.uiFont} undo={(uiFontRaw !== "" || customFont) && (() => { setCustomFont(false); set("uiFontFamily", "", own); })}><Choice label={a.uiFont} value={customFont || preset === "custom" ? "custom" : preset} options={[{ value: "default", label: w.default }, { value: "system", label: a.system }, { value: "noto", label: "Noto Sans" }, { value: "custom", label: a.custom }]} onChange={(v) => { setCustomFont(v === "custom"); if (v !== "custom") set("uiFontFamily", v === "system" ? "system-ui" : v === "noto" ? '"Noto Sans"' : "", own); }} /></Row>
      {(customFont || preset === "custom") && <Row icon={Type} label={a.uiFontCustom} help={w.help.uiFontCustom} wide><FontField label={a.uiFontCustom} value={uiFontRaw} placeholder='"Noto Sans JP", "Segoe UI"' onCommit={(v) => set("uiFontFamily", v, own)} /></Row>}
      {fontRow(SquareTerminal, a.terminalFont, w.help.terminalFont, "terminalFontFamily", 'D2Coding, "Cascadia Mono"', "terminalFontSize", terminalSettings.size, terminalSettings.size !== (small ? 12 : 13), SIZES.least, SIZES.most)}
      <Row icon={MoveVertical} label={a.terminalLineHeight} help={w.help.terminalLineHeight} undo={lh !== (small ? 1 : 1.1) && (() => set("terminalLineHeight", null, own))}>{step(a.terminalLineHeight, lh, `${lh.toFixed(2).replace(/(\.\d)0$/, "$1")}×`, 1, 1.6, (v) => set("terminalLineHeight", Number(v.toFixed(2)), own), .05)}</Row>
      {fontRow(MessageSquare, a.chatFont, w.help.chatFont, "chatFontFamily", 'D2Coding, "Cascadia Mono"', "chatFontSize", chatPx, chatSize() !== null, 9, 24)}
    </Card>
    <Card group="interface">
      <Row icon={Rows3} label={a.density} help={w.help.density} wide undo={all["density"] === "compact" && (() => set("density", "comfortable", own))}><Segmented label={a.density} value={all["density"] === "compact" ? "compact" : "comfortable"} onChange={(v) => set("density", v, own)} options={[{ value: "comfortable", label: a.comfortable }, { value: "compact", label: a.compact }]} /></Row>
      <Row icon={MousePointer2} label={w.rows.agentMoves.label} help={w.rows.agentMoves.help} wide undo={settings.agentMoves !== "full" && (() => set("agentMoves", "full", own))}><Segmented label={w.rows.agentMoves.label} value={settings.agentMoves} onChange={(v) => set("agentMoves", v, own)} options={(["full", "quiet", "off"] as const).map((value) => ({ value, label: w.rows.agentMoves.options[value] }))} /></Row>
      <Row icon={Languages} label={a.language} help={w.help.language} undo={!watchOnly && !!settings.language && (() => set("language", "system", own))} state={isOutdated() && <span className="inline-flex items-center gap-2 text-accent">{w.reloadLanguage}<button type="button" className="underline" onClick={() => reloadLanguage(speaks())}>{w.reload}</button></span>}><Choice label={a.language} value={here} disabled={watchOnly} onChange={(v) => set("language", v, own)} options={[{ value: "system", label: a.system }, { value: "en", label: "English" }, { value: "ko", label: "한국어" }, { value: "ja", label: "日本語" }, { value: "zh", label: "简体中文" }]} /></Row>
    </Card>
    <SidebarCard w={w} order={orderNow()} />
    <Fold title={w.more}><Card group="sidebar-more" title={o.sidebar}>
      {!phone && <SwitchRow icon={MousePointer2} {...w.rows.peek} checked={all["sidebarPeek"] === true} onChange={(v) => set("sidebarPeek", v, own)} />}
      <SwitchRow icon={Gauge} {...w.rows.context} checked={kept("ovis:sidebar-context")} onChange={(v) => set("sidebarContext", v, own)} />
      <SwitchRow icon={ListTree} {...w.rows.agentTree} checked={tree} onChange={(v) => set("sidebarAgentTree", v, own)} />
      {tree && <SwitchRow icon={ListTree} {...w.rows.hideAgents} checked={listless} onChange={(v) => set("sidebarHideAgentsList", v, own)} />}
      <Row icon={CircleDot} label={w.rows.statusSigns.label} help={w.rows.statusSigns.help} wide undo={settings.signs !== "herdr" && (() => set("statusIndicators", "herdr", own))}
        preview={<span className="inline-flex h-7.5 items-center gap-2 rounded-sm border border-line bg-bg px-2">{(["working", "blocked", "done", "idle"] as const).map((status) => <span key={status} className="grid w-3 place-items-center empty:hidden"><StatusSign status={status} /></span>)}</span>}>
        <Segmented label={w.rows.statusSigns.label} value={settings.signs} onChange={(v) => set("statusIndicators", v, own)} options={(["herdr", "classic", "earlier", "dots", "symbols"] as const).map((value) => ({ value, label: w.rows.statusSigns.options[value] }))} /></Row>
    </Card><Card group="typography-more" title={w.sections.typography}><Row icon={FileText} label={a.fileFontSize} help={o.fileSizeHelp} wide undo={fileSize() !== null && (() => set("fileFontSize", null, own))}><span className="sheet:ml-auto">{step(a.fileFontSize, filePx, `${filePx}px`, 9, 24, (v) => set("fileFontSize", v, own))}</span></Row></Card></Fold>
  </>;
}

function ChatPage({ w, own, watchOnly, phone }: { w: SettingsWords; own: PcView; watchOnly: boolean; phone: boolean }) {
  const thinking = !chatSettings.thinking ? "hidden" : chatSettings.thoughtsOpen ? "expanded" : "folded", back = (name: string, usual: unknown, isOther: boolean) => isOther && (() => set(name, usual, own));
  /** Those the chat sends: ours, until somebody writes another one. */
  const replies = chatSettings.quickReplies && Array.isArray(all["quickReplies"]) ? all["quickReplies"].filter((x): x is string => typeof x === "string") : [...t.quickReplies];
  return <>
    <Card group="conversation" title={w.sections.conversation}>
      <Row icon={AppWindow} label={w.chat.defaultView} help={w.help.defaultView} wide undo={back("defaultView", "auto", !!settings.opensWith)}><Segmented label={w.chat.defaultView} value={settings.opensWith ?? "auto"} onChange={(v) => set("defaultView", v, own)} options={[{ value: "auto", label: w.chat.auto }, { value: "chat", label: w.chat.chat }, { value: "terminal", label: w.chat.terminal }]} /></Row>
      <Row icon={Brain} label={w.chat.thinking} help={w.help.thinking} wide undo={!watchOnly && (chatSettings.thinking || chatSettings.thoughtsOpen) && (() => { set("showThinking", false, own); set("expandThinking", false, own); })}><Segmented label={w.chat.thinking} value={thinking} onChange={(v) => { if (v === "hidden") set("showThinking", false, own); else { if (!chatSettings.thinking) set("showThinking", true, own); set("expandThinking", v === "expanded", own); } }} options={[{ value: "hidden", label: w.chat.hidden, disabled: watchOnly }, { value: "folded", label: w.chat.folded, disabled: watchOnly && !chatSettings.thinking }, { value: "expanded", label: w.chat.expanded, disabled: watchOnly && !chatSettings.thinking }]} /></Row>
      {!phone && <Row icon={MoveHorizontal} label={w.chat.width} help={w.help.chatWidth} wide undo={back("chatWidth", "default", (settings.chatWidth ?? "default") !== "default")}><Segmented label={w.chat.width} value={settings.chatWidth ?? "default"} onChange={(v) => set("chatWidth", v, own)} options={[{ value: "narrow", label: w.chat.narrow }, { value: "default", label: w.default }, { value: "wide", label: w.chat.wide }, { value: "full", label: w.chat.full }]} /></Row>}
      <SwitchRow icon={Forward} label={w.chat.handed} help={w.help.handed} usual={false} checked={chatSettings.handed} onChange={(v) => set("showDelegatedTasks", v, own)} />
    </Card>
    <Card group="composer" title={w.sections.composer}>
      <SwitchRow icon={CornerDownLeft} label={touch ? w.chat.returnNewLine : w.chat.enterSends} help={touch ? w.help.returnNewLine : w.help.enterSends} usual checked={touch ? !chatSettings.enterSends : chatSettings.enterSends} onChange={(v) => set("enterSends", touch ? !v : v, own)} />
      <Row icon={TextCursorInput} label={w.chat.composerButtons} help={<>{w.help.composerButtons} {touch && w.help.suggestion}</>} wide><Chips><Chip icon={Layers} label={w.chat.artifacts} on={chatSettings.artifacts} onClick={() => set("composerArtifacts", !chatSettings.artifacts, own)} />{touch && <Chip icon={Sparkles} label={w.chat.suggestion} on={chatSettings.suggests} onClick={() => set("suggestionChip", !chatSettings.suggests, own)} />}</Chips></Row>
      <SwitchRow icon={ClipboardPaste} label={w.chat.longPaste} help={w.help.longPaste} usual checked={chatSettings.longPaste} onChange={(v) => set("composerAttachLongPaste", v, own)} />
    </Card>
    <Card group="quick-replies" title={w.sections.quickReplies}>
      <SwitchRow icon={MessageSquareReply} label={w.chat.showReplies} help={w.help.showReplies} checked={chatSettings.showsReplies} disabled={watchOnly} onChange={(v) => set("showQuickReplies", v, own)} />
      {chatSettings.showsReplies && <Found text={[w.chat.showReplies, w.help.showReplies]}><div className="flex flex-col gap-2 px-4 py-3">
        <ol className="flex flex-col gap-1.5">{replies.map((reply, i) => <li key={i} className="flex items-center gap-1.5"><input className={`${INPUT} flex-1`} value={reply} maxLength={200} disabled={watchOnly} aria-label={w.chat.reply(i + 1)} onChange={(e) => set("quickReplies", replies.map((cur, at) => at === i ? e.target.value : cur), own)} /><button type="button" className={`${TOOL} text-dim`} disabled={watchOnly} aria-label={w.chat.removeReply(i + 1)} onClick={() => set("quickReplies", replies.filter((_, at) => at !== i), own)}><X size={14} aria-hidden="true" /></button></li>)}</ol>
        <div className="flex flex-wrap gap-2 pt-1"><button type="button" className={BTN} disabled={watchOnly || replies.length >= 12} onClick={() => set("quickReplies", [...replies, ""], own)}><Plus size={14} aria-hidden="true" />{w.chat.addReply}</button><button type="button" className={BTN_GHOST} disabled={watchOnly} onClick={() => set("quickReplies", [...DEFAULT_REPLIES], own)}>{w.chat.restoreReplies}</button></div>
      </div></Found>}
    </Card>
    {!phone && <Card group="file-viewer" title={w.sections.files}><Row icon={PanelRight} label={w.chat.openFiles} help={w.help.openFiles} wide undo={back("fileOpen", "split", settings.opensLarge)}><Segmented label={w.chat.openFiles} value={settings.opensLarge ? "popup" : "split"} onChange={(v) => set("fileOpen", v, own)} options={[{ value: "split", label: w.chat.besidePane }, { value: "popup", label: w.chat.wholePage }]} /></Row></Card>}
    {/* a phone has the others alone, and a link to the files leads to them */}
    <Fold title={w.more} group={phone ? "file-viewer" : undefined}>
      <Card group="file-viewer-more" title={w.sections.files}>
        <SwitchRow icon={WrapText} label={w.chat.wrapCode} help={w.help.wrapCode} preview={<span className={`relative block h-7.5 w-22 overflow-hidden rounded-sm border border-hair bg-well px-1 py-0.5 text-2xs leading-tight ${settings.wraps ? "wrap-anywhere whitespace-pre-wrap" : "whitespace-pre"}`}><code className="font-mono">const total = items.reduce(sum, 0);</code></span>} usual={false} checked={settings.wraps} onChange={(v) => set("wrapCode", v, own)} />
      </Card>
    </Fold>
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
const BAR_SWITCHES = [["terminalKeyboardOnRequest", "keyboardOnRequest", Keyboard], ["terminalFoldKeyBar", "foldBar", FoldVertical], ["terminalAttachButton", "attachButton", Paperclip], ["terminalDoubleTapPaste", "doubleTapPaste", Hand], ["keyBarHaptics", "haptics", Vibrate]] as const;
const isOn = (): Record<(typeof BAR_SWITCHES)[number][0], boolean> => ({ terminalKeyboardOnRequest: terminalSettings.keyboardOnRequest, terminalFoldKeyBar: terminalSettings.foldBar, terminalAttachButton: terminalSettings.attaches, terminalDoubleTapPaste: terminalSettings.tapsPaste, keyBarHaptics: terminalSettings.haptics });
/** What one of them makes of a phone: the terminal, the bar, and the keyboard. */
const Phone = ({ folds, up }: { folds: boolean; up: boolean }) => <i className="flex h-9 w-5.5 flex-col gap-px rounded-xs border border-dim p-0.5 *:rounded-[1px]"><i className="flex-1 bg-hover" /><i className={`flex-none bg-accent ${folds ? "h-px" : "h-1"}`} />{up && <i className="h-3 flex-none bg-dim opacity-55" />}</i>;
function BarSwitches({ w, own }: { w: SettingsWords; own: PcView }) {
  const now = isOn();
  return <>{BAR_SWITCHES.filter(([key]) => key !== "keyBarHaptics" || "vibrate" in navigator).map(([key, words, icon]) =>
    <SwitchRow key={key} icon={icon} label={w.terminal[words]} help={w.help[words]} usual={false} preview={key === "terminalKeyboardOnRequest" ? <Phone folds={false} up={!now[key]} /> : key === "terminalFoldKeyBar" && <Phone folds={now[key]} up />} checked={now[key]} onChange={(on) => set(key, on, own)} />)}</>;
}

function TerminalPage({ w, own, pcs, phone, found }: { w: SettingsWords; own: PcView; pcs: readonly PcView[]; phone: boolean; /** Ends the search that led here. */ found: () => void }) {
  const hasCore = pcs.some((p) => pcOf(p)?.runtime === "herdr-core"), r = w.terminal, h = w.help, mode = touch ? "wrap" : "fit", renderer = storedRenderer(recall(RENDERER_KEY));
  const hasHerdr = pcs.some((p) => { const runs = pcOf(p)?.runtime; return runs !== undefined && runs !== "herdr-core"; }) || (!hasCore && pcOf(own)?.runtime !== "herdr-core");
  const o = w.old, { herdrWindow } = w.rows, bar = keyBarLayoutOf(terminalSettings.bar), looksFor = useSought(), [refused, setRefused] = useState<KeyBarEdit | null>(null), turned = Object.entries(isOn()).filter(([, on]) => on);
  const choose = (layout: KeyBarLayout): void => {
    const now = barNow(), change: KeyBarEdit = { type: "layout", layout };
    // nobody made a bar yet
    if (layout === "custom" && now.keyBarCustomItems === null && keyBarLayoutOf(now.keyBarItems) !== "custom") { setRefused(null); found(); return go(KEY_BAR); }
    setRefused(keyBarEditRefusal(now, change) && change);
    const then = editKeyBar(now, change);
    if (then !== now) keepBar(then);
  };
  const flip = (icon: LucideIcon, label: string, help: string, key: string, checked: boolean, usual = false) => <SwitchRow icon={icon} label={label} help={help} usual={usual} checked={checked} onChange={(v) => set(key, v, own)} />;
  return <>
    <Card>
      <Row icon={TextCursorInput} label={r.inputMode} help={h.inputMode} undo={terminalSettings.line && (() => set("terminalInputMode", "direct", own))}><Choice label={r.inputMode} value={terminalSettings.line ? "line" : "direct"} onChange={(v) => set("terminalInputMode", v, own)} options={[{ value: "direct", label: r.direct }, { value: "line", label: r.line }]} /></Row>
      <Row icon={MoveHorizontal} label={r.displayMode} help={touch ? h.displayModeTouch : h.displayMode} wide undo={terminalSettings.wide !== mode && (() => set("terminalDisplayMode", mode, own))}><Segmented label={r.displayMode} value={terminalSettings.wide} onChange={(v) => set("terminalDisplayMode", v, own)} options={[...touch ? [] : [{ value: "fit", label: r.fit } as const], { value: "wrap", label: r.wrap }, { value: "original", label: r.original }]} /></Row>
      {flip(LockKeyhole, r.secretField, h.secretField, "terminalSecretField", terminalSettings.hiddenField, touch)}
      {!phone && <Row icon={Mouse} label={r.wheelSpeed} help={<>{h.wheelSpeed} {w.nextTerminal}</>} undo={terminalSettings.wheelSpeed !== 1 && (() => set("terminalWheelSpeed", 1, own))}><Stepper label={r.wheelSpeed} value={terminalSettings.wheelSpeed} text={`${terminalSettings.wheelSpeed}×`} min={1} max={10} dec={w.appearance.dec(r.wheelSpeed)} inc={w.appearance.inc(r.wheelSpeed)} onChange={(v) => set("terminalWheelSpeed", v, own)} /></Row>}
      {hasCore && <Row icon={Zap} label={r.predicts} help={h.predicts} undo={terminalSettings.predicts !== "off" && (() => set("predictiveEcho", null, own))}><Choice label={r.predicts} value={terminalSettings.predicts} onChange={(v) => set("predictiveEcho", v, own)} options={PREDICTIVE_ECHO_CHOICES.map((value) => ({ value, label: { off: w.off, auto: r.onSlow, always: r.always }[value] }))} /></Row>}
      {hasCore && terminalSettings.predicts !== "off" && flip(Underline, r.underlines, h.underlines, "predictiveEchoUnderline", terminalSettings.underlines, true)}
      {hasCore && <Row icon={History} label={r.scrollback} help={<>{h.scrollback} {w.nextTerminal}</>} undo={terminalSettings.history !== 10_000_000 && (() => set("terminalScrollbackMb", null, own))}><Choice label={r.scrollback} value={String(terminalSettings.history / 1_000_000)} onChange={(v) => set("terminalScrollbackMb", Number(v), own)} options={HISTORY_MB.map((mb) => ({ value: String(mb), label: r.mb(mb) }))} /></Row>}
      <Row icon={Cpu} label={r.renderer} help={<>{h.renderer} {w.nextTerminal}</>} undo={renderer !== "auto" && (() => set("terminalRenderer", "auto", own))}><Choice label={r.renderer} value={renderer} onChange={(v) => set("terminalRenderer", v, own)} options={RENDERER_CHOICES.map((c) => ({ value: c, label: c === "webgl2" ? r.webgl2 : c === "dom" ? r.dom : r.auto }))} /></Row>
      <Row icon={PanelBottom} label={w.rows.barLayout.label} help={w.rows.barLayout.help} state={refused && keyBarEditRefusal(barNow(), refused) && <span role="status">{w.keyBar.fullMine}</span>} wide undo={bar !== DEFAULT_KEY_BAR_LAYOUT && (() => choose(DEFAULT_KEY_BAR_LAYOUT))}><Segmented label={w.rows.barLayout.label} value={bar} options={(["lean", "full", "custom"] as const).map((value) => ({ value, label: w.rows.barLayout.options[value] }))} onChange={choose} /></Row>
      <Found text={[w.rows.keyBar.label, w.rows.keyBar.help]}><BarPicture /></Found>
      <Row icon={Keyboard} label={w.rows.keyBar.label} help={w.rows.keyBar.help} undo={turned.length > 0 && (() => { for (const [key] of turned) set(key, false, own); })}><a href={KEY_BAR} onClick={found} className={`${BTN} flex-none whitespace-nowrap`}>{o.editKeyBar}</a></Row>
      {looksFor && touch && <BarSwitches w={w} own={own} />}
      {hasHerdr && <Row icon={AppWindow} label={herdrWindow.label} help={herdrWindow.help} wide undo={terminalSettings.shares && (() => set("releasePaneAway", false, own))}><Segmented label={herdrWindow.label} value={!terminalSettings.shares ? "separate" : terminalSettings.follows ? "follow" : "alongside"} options={(["separate", "alongside", "follow"] as const).map((value) => ({ value, label: herdrWindow.options[value] }))} onChange={(v) => { set("releasePaneAway", v !== "separate", own); set("followHerdrFocus", v === "follow", own); }} /></Row>}
    </Card>
    <Fold title={w.more}><Card group="terminal-more">
      {flip(ClipboardCopy, r.clipboard, h.clipboard, "paneClipboard", terminalSettings.copies, true)}
      {hasCore && flip(ImageIcon, r.images, h.images, "terminalImages", terminalSettings.pictures ?? true, true)}
    </Card></Fold>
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
  const state = denied ? refusal : msg ?? came ?? (!supported ? byPhone ? w.alerts.updateApp : w.alerts.httpsOnly : now === "off" ? alertsOff() ? w.old.alertsOff : w.old.offHere : t.alertsNow(now));
  const pcsOff = Array.isArray(heard["pcsOff"]) ? heard["pcsOff"].filter((x): x is string => typeof x === "string") : [];
  return <>
    <Card>
      <div><Row icon={BellRing} label={w.rows.testAlert.label} help={w.rows.testAlert.help} keywords={w.alerts.device} state={<span role="status">{state}</span>}>
        {now !== "off" && <button type="button" className={BTN_GHOST} aria-label={`${w.alerts.device}: ${w.alerts.turnOff}`} disabled={busy} onClick={() => void togglePush()}>{w.alerts.turnOff}</button>}
        <button type="button" className={BTN} disabled={!supported || denied || alertsOff() || busy || tried === "watch"} onClick={() => void sendOne()}>{tried === "tries" ? w.old.sending : w.old.sendTest}</button>
      </Row>
      {now === "off" && supported && !denied && <Found text={[w.alerts.device, w.alerts.turnOn]}><div className="px-4 pb-3"><button type="button" className={BTN_PRIMARY} disabled={busy} onClick={() => void togglePush()}>{w.alerts.turnOn}</button></div></Found>}
      {now !== "off" && lost && <Found text={[w.rows.testAlert.label, w.rows.testAlert.help, w.alerts.device, state, w.old.onAgain]}><div className="px-4 pb-3"><button type="button" className={BTN_PRIMARY} disabled={busy} onClick={() => void anew()}>{w.old.onAgain}</button></div></Found>}</div>
      <Row icon={Bell} label={w.alerts.when} help={w.help.alertWhen} wide><Chips>
        <Chip icon={MessageCircleQuestionMark} label={w.alerts.question} on={alertsOf.question} onClick={() => set("alertInput", !alertsOf.question, own)} />
        <Chip icon={ShieldAlert} label={w.alerts.permission} on={alertsOf.permission} onClick={() => set("alertFilters", { permission: !alertsOf.permission }, own)} />
        <Chip icon={Timer} label={w.alerts.longDone} on={alertsOf.done !== "off"} onClick={() => set("alertDone", alertsOf.done !== "off" ? "off" : "long", own)} />
        <Chip icon={CheckCheck} label={w.alerts.anyDone} on={alertsOf.done === "always"} onClick={() => set("alertDone", alertsOf.done === "always" ? "long" : "always", own)} />
        <Chip icon={ListChecks} label={w.alerts.workers} on={alertsOf.workers && alertsOf.done !== "off"} onClick={() => { const next = !(alertsOf.workers && alertsOf.done !== "off"); set("alertFilters", { workers: next }, own); if (next && alertsOf.done === "off") set("alertDone", "long", own); }} />
        <Chip icon={OctagonX} label={w.alerts.error} on={alertsOf.error} onClick={() => set("alertFilters", { error: !alertsOf.error }, own)} />
      </Chips></Row>
      <SwitchRow icon={Volume2} label={w.alerts.sound} help={w.help.alertSound} usual={false} checked={settings.sound} onChange={(v) => set("alertSound", v, own)} />
    </Card>
    {pcs.length > 1 && <Card group="alert-pcs" title={w.sections.alertsFrom}>{pcs.filter((pc) => !pc.twin).map((pc) => { const key = pc.server ?? pc.name; return <SwitchRow key={pc.address} icon={Monitor} label={pc.name || t.host} help={w.help.alertsFrom} checked={!pcsOff.includes(key) && !pcsOff.includes(pc.name)} onChange={(on) => set("alertFilters", { pcsOff: on ? pcsOff.filter((x) => x !== key && x !== pc.name) : [...pcsOff, key] }, own)} />; })}</Card>}
  </>;
}

function InstallRow({ w }: { w: SettingsWords }) {
  const offer = useSyncExternalStore(onOffer, offerNow);
  return offer && <Row icon={MonitorDown} label={w.old.installApp} help={w.old.installHelp}><button type="button" className={BTN} aria-label={w.old.installApp} onClick={() => void install()}>{w.old.install}</button></Row>;
}

function SpeedRow({ w }: { w: SettingsWords }) {
  const [{ count, first, text }] = useState(report);
  return <Row icon={Gauge} label={w.rows.speed.label} state={count === 0 ? w.about.noTimings : first === null ? w.about.timed(count) : w.about.firstScreen(first)}>
    <button type="button" className={BTN} aria-label={`${w.old.copy}: ${w.rows.speed.label}`} disabled={count === 0} onClick={() => void copyTold(text, "text")}>{w.old.copy}</button>
  </Row>;
}

function AboutPage({ w, own, watchOnly }: { w: SettingsWords; own: PcView; watchOnly: boolean }) {
  return <>
    <Card><VersionRow own={own} watchOnly={watchOnly} /><HerdrRow own={own} watchOnly={watchOnly} /><CountsRow own={own} watchOnly={watchOnly} /></Card>
    <Card><SpeedRow w={w} />{([[Globe, w.about.website, "https://ovis.sh/", w.about.openSite], [Code, w.about.source, "https://github.com/ovis-sh/ovis", w.about.starGithub], [MessagesSquare, w.about.community, "https://ovis.sh/discord", w.about.joinDiscord]] as const).map(([icon, label, href, text]) => <Row key={href} icon={icon} label={label}><a className={BTN} href={href} target="_blank" rel="noreferrer">{text}</a></Row>)}</Card>
  </>;
}

const HEAD = "grid size-8.5 flex-none place-items-center rounded-md text-text hover:bg-hover touch:size-11";
/** What finds a page again that a search led to: how many sections stand before the first one with something found. Of a link the name of its group. */
interface Goal { page: Group; at: number | string }
const seen = (el: Element): boolean => el.getClientRects().length > 0;

/** Settings of the new Ovis, in today's layout and groups, reading and writing the shared settings store. What they lie in is settings-dialog.tsx. */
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
  // what was found stands under its heading; some of it comes only once the PC has answered
  useEffect(() => {
    const to = goal.current, box = body.current;
    if (searching || !box || !to || to.page !== page) return;
    let section: HTMLElement | null | undefined, isOver = false;
    const reach = (): void => {
      const isFirst = !section;
      if (!section?.isConnected) section = typeof to.at === "string" ? box.querySelector<HTMLElement>(`[data-group="${CSS.escape(to.at)}"]`) : box.querySelectorAll("section")[to.at];
      if (!section) return;
      section.closest("details")?.setAttribute("open", ""); section.scrollIntoView({ block: "start" });
      if (!isFirst) return;
      goal.current = null;
      // the link that led here is gone, for which the dialog takes the keyboard itself in the next frame
      requestAnimationFrame(() => { if (!isOver) section?.focus({ preventScroll: true }); });
    };
    reach();
    // what comes later above it or below moves it, until somebody begins to do something there
    const late = new MutationObserver(reach), begins = ["pointerdown", "wheel", "keydown"] as const, stop = (): void => { isOver = true; late.disconnect(); goal.current = null; };
    late.observe(box, { childList: true, subtree: true });
    for (const type of begins) box.addEventListener(type, stop, { passive: true });
    return () => { isOver = true; late.disconnect(); for (const type of begins) box.removeEventListener(type, stop); };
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
  const line = narrow ? "min-h-12 gap-3 pr-3 pl-4 text-base" : "min-h-8.5 gap-3 rounded-md px-3 text-sm touch:min-h-11", size = narrow ? 18 : 16;
  const inside = (Icon: LucideIcon, text: string, here = false) => <><Icon size={size} className={`flex-none ${here ? "text-accent" : "text-dim"}`} aria-hidden="true" /><span className="min-w-0 flex-1 truncate">{text}</span>{narrow && <ChevronRight size={16} className="flex-none text-dim" aria-hidden="true" />}</>;
  const navLink = ([id, Icon]: readonly [Group, LucideIcon]) => { const here = !searching && page === id; return <a key={id} href={`${HOME}/settings/${id}`} data-replace={narrow ? undefined : ""} aria-current={here ? "page" : undefined} onClick={() => setQuery("")} className={`flex items-center ${line} ${here ? "bg-row font-semibold text-strong shadow-edge" : "font-medium text-text hover:bg-row-hover"}`}>{inside(Icon, w.groups[id], here)}</a>; };
  const group = (key: string | number, heading: string | null, links: ReactNode) => <div key={key} className="flex flex-col gap-0.5">{heading && <p className="px-3 text-xs font-semibold text-dim">{heading}</p>}{narrow ? <div className={CARD}>{links}</div> : links}</div>;
  /** From one page to the next with the arrows, as in a list. */
  const walk = (e: ReactKeyboardEvent<HTMLElement>): void => {
    const links = [...e.currentTarget.querySelectorAll<HTMLElement>("a")], from = links.indexOf(document.activeElement as HTMLElement), to = { ArrowDown: from + 1, ArrowUp: from - 1, Home: 0, End: links.length - 1 }[e.key];
    if (from < 0 || to === undefined) return;
    e.preventDefault(); links[(to + links.length) % links.length]?.focus();
  };
  const banners = <>{watchOnly && <p role="status" className="rounded-lg border border-hair bg-frame px-4 py-2.5 text-xs text-dim">{w.watchOnly}</p>}{save.failed && <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-blocked bg-blocked-soft px-4 py-2.5 text-xs"><p className="min-w-0 flex-1 text-strong">{save.retrying ? w.saving : w.saveFailed}</p><div className="flex items-center gap-2"><button type="button" className={BTN} disabled={save.retrying} onClick={discardFailed}>{w.discard}</button><button type="button" className={BTN} disabled={save.retrying} onClick={() => void retrySave(own)}>{w.retry}</button></div></div>}</>;
  const found = <Sought.Provider value={words}><div className="finds flex flex-col gap-5">{groups.map(([id]) => <div key={id} data-page={id} className="flex flex-col gap-5">
    <a href={`${HOME}/settings/${id}`} data-replace={narrow ? undefined : ""} aria-label={w.openPage(w.groups[id])} className="-mb-3 inline-flex min-h-6 items-center gap-1 self-start text-base font-semibold text-strong hover:underline touch:min-h-11" onClick={({ currentTarget }) => { goal.current = { page: id, at: [...currentTarget.parentElement!.querySelectorAll("section")].findIndex(seen) }; setQuery(""); }}>{w.groups[id]}<ChevronRight size={16} className="text-dim" aria-hidden="true" /></a>
    {pageOf(id, true)}
  </div>)}</div><p role="status" className="hidden text-sm text-dim">{w.noneFound}</p></Sought.Provider>;
  const room = `scrolls min-h-0 min-w-0 scroll-py-4 bg-well touch:[&::-webkit-scrollbar]:w-0 ${narrow ? "" : "col-start-2"}`, rows = "flex min-w-0 flex-col gap-5 pt-4 pr-3 pb-6 pl-5";
  return (
    <Words.Provider value={w}><div className={`grid h-full min-w-0 bg-panel ${narrow ? page ? "grid-rows-[auto_minmax(0,1fr)]" : searching ? "grid-rows-[auto_auto_minmax(0,1fr)]" : "grid-rows-[auto_minmax(0,1fr)]" : "grid-cols-[15rem_minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)]"}`} onKeyDown={(e) => {
      // the first Escape ends the search, wherever the keyboard is; that of a list that lies over the page is its own
      if (e.key !== "Escape" || query === "" || (narrow && page) || e.nativeEvent.isComposing || !e.currentTarget.contains(e.target as Node)) return;
      e.stopPropagation(); setQuery(""); field.current?.focus();
    }}>
      <header className={`flex min-w-0 items-center gap-2 border-b border-hair px-safe-5 py-4 ${narrow ? "" : "col-start-2"}`}>
        {(edits && !searching || narrow && page) && <a key={edits ? "editor" : "page"} href={edits ? `${HOME}/settings/terminal` : ofAccount ? `${HOME}/settings/devices` : `${HOME}/settings`} aria-label={edits ? w.keyBar.back : ofAccount ? w.account.back : w.back} className={HEAD}><ArrowLeft size={18} aria-hidden="true" /></a>}
        <h1 className="min-w-0 flex-1 truncate text-title font-semibold text-strong">{searching && !narrow ? w.found : edits ? w.rows.keyBar.label : ofAccount ? w.account.title : page ? w.groups[page] : t.settings}</h1>
        <button type="button" aria-label={w.close} className={HEAD} onClick={close}><X size={18} aria-hidden="true" /></button>
      </header>
      {!(narrow && page) && <nav aria-label={t.settings} className={`flex min-h-0 min-w-0 flex-col gap-3 overscroll-contain ${narrow ? `bg-well px-safe-4 pt-4 ${searching ? "" : "overflow-y-auto pb-4"}` : "col-start-1 row-span-2 row-start-1 overflow-y-auto border-r border-hair bg-chrome px-3 pt-4 pb-2 [scrollbar-width:none]"}`}>
        {!narrow && <span className="px-3 pt-1 text-title font-semibold text-strong">{t.settings}</span>}
        <span className="relative flex flex-none items-center"><Search size={16} className="pointer-events-none absolute left-3 text-dim" aria-hidden="true" /><input ref={field} type="search" className={`${INPUT} w-full pl-9`} value={query} placeholder={w.search} aria-label={w.search} spellCheck={false} autoCapitalize="off" autoCorrect="off" onChange={(e) => setQuery(e.target.value)} /></span>
        {!(narrow && searching) && <div className={`flex flex-none flex-col ${narrow ? "gap-4" : "gap-2"}`} onKeyDown={walk}>
          {narrow && banners}
          {PAGES.map(([heading, pages], i) => group(i, heading && w.sections[heading], pages.filter(([id]) => groups.some(([one]) => one === id)).map(navLink)))}
        </div>}
      </nav>}
      {/* under a search the page stays as it was, with what somebody was writing there */}
      {edits && <div hidden={searching} className={`min-h-0 min-w-0 ${narrow ? "" : "col-start-2"}`}><LazyEditor w={w}>{touch && <Card><BarSwitches w={w} own={own} /></Card>}</LazyEditor></div>}
      {page && !edits && <div key={page} ref={body} hidden={searching} className={room}><div className={rows}>{banners}{pageOf(page)}</div></div>}
      {searching && <div role="region" aria-label={w.found} className={room}><div className={rows}>{banners}{found}</div></div>}
    </div></Words.Provider>
  );
}
