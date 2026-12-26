import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { ALargeSmall, ArrowDownUp, ChevronLeft, ChevronRight, CircleDot, FileText, Filter, Gauge, Languages, Layers, ListTree, MessageSquare, MousePointer2, MoveVertical, Palette, PanelLeft, PanelTop, Rows3, Search, Shapes, Smartphone, Sparkles, SquareTerminal, SunMoon, Tag, Type } from "lucide-react";

import { Markdown } from "./Markdown.tsx";
import { chatFontSize, MARKDOWN_STYLES, MOBILE_TERMINAL_QUERY, terminalFontSize, terminalLineHeightSetting, useSettings, uiFontSize, type MarkdownStyle } from "../lib/settings.ts";
import { DEFAULT_SETTINGS, WORKING_STYLES, type WorkingStyle } from "../lib/settings-model.ts";
import { CHAT_FONT_MAX, CHAT_FONT_MIN, TERMINAL_FONT_MAX, TERMINAL_FONT_MIN, TERMINAL_LINE_HEIGHT_MAX, TERMINAL_LINE_HEIGHT_MIN, TERMINAL_LINE_HEIGHT_STEP } from "../lib/settings-sanitize.ts";
import { WorkingSpark, WorkingWool } from "./WorkingSpark.tsx";
import { isThemeId, pickTheme, rowFor, THEME_IDS, type Mode, type ThemeId } from "../lib/themes.ts";
import { chosenTheme, customRow, customRowId, type CustomTheme } from "../../../../packages/terminal/themes/customThemes.ts";
import { LANGUAGE_NAMES, LANGUAGE_SETTINGS, useT, type Translate } from "../lib/i18n.ts";
import { FileTextSizeRow } from "./FileTextSizeRow.tsx";
import { FoldHelpersRow } from "./FoldHelpersRow.tsx";
import { ThemeFiles, themeLabel } from "./ThemeFiles.tsx";
import { THEME_NAMES, ThemeCard } from "./ThemeCard.tsx";
import { SettingsBare, Segmented, SettingsFold, SettingsGroup, SettingsRow, SettingsSelect, Stepper, Toggle, useSettingsRowSentence, useTouchPhone } from "./SettingsControls.tsx";
import { Button } from "./ui/Button.tsx";
import { FONT_FAMILY_MAX_CHARS, sanitizeFontFamily } from "../lib/fontFamily.ts";
import { UI_FONT_MAX, UI_FONT_MIN, UI_FONT_PRESET_FAMILY, uiFontPreset, type UiFontPreset } from "../lib/typography.ts";
import { canListInstalledFonts, filterFamilies, isMonospaceFamily, queryInstalledFonts } from "../lib/installedFonts.ts";
import { opensNew } from "../lib/newScreens.ts";
import { useMediaQuery } from "../lib/useMediaQuery.ts";
import { useVisibleAnimation } from "../lib/visibleAnimation.ts";

const FONT_LIST_LIMIT = 150;
const FONT_FAMILY_PLACEHOLDER = 'D2Coding, "Cascadia Mono"';
const UI_FONT_PLACEHOLDER = '"Noto Sans JP", "Segoe UI"';
const TERMINAL_LINE_HEIGHT_STEPS = Math.round(1 / TERMINAL_LINE_HEIGHT_STEP);
const formatLineHeight = (value: number): string => `${value.toFixed(2).replace(/(\.\d)0$/, "$1")}×`;

/**
 * A font family list, saved when the field is left, on Enter or when the dialog closes: saving
 * every keystroke would sanitize away the comma or space being typed, and each change of the
 * terminal's font refits the grid and resizes the pane.
 */
function FontFamilyInput({ value, label, onCommit, placeholder = FONT_FAMILY_PLACEHOLDER, fixedWidthFor = null }: { value: string; label: string; onCommit: (family: string) => void; placeholder?: string; /** the surface that needs every glyph on one advance: a proportional pick from the list is refused in its name */ fixedWidthFor?: "terminal" | null }) {
  const t = useT();
  const sentence = useSettingsRowSentence();
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  // typed and not yet saved: only that is saved when the field goes, never a value put back meanwhile (a row's ↺)
  const typed = useRef(false);
  const commit = (): void => {
    typed.current = false;
    const next = sanitizeFontFamily(draft);
    setDraft(next);
    if (next !== value) onCommit(next);
  };
  // closing the dialog with Escape unmounts the field without a blur
  const commitRef = useRef(commit);
  commitRef.current = commit;
  useEffect(() => () => { if (typed.current) commitRef.current(); }, []);
  const [families, setFamilies] = useState<string[] | null>(null);
  const [browsing, setBrowsing] = useState(false);
  const [query, setQuery] = useState("");
  const [refused, setRefused] = useState("");
  const [unavailable, setUnavailable] = useState(false);
  // the click is the gesture the permission prompt needs
  const browse = async (): Promise<void> => {
    if (browsing) {
      setBrowsing(false);
      return;
    }
    setRefused("");
    setQuery("");
    if (families === null) {
      const result = await queryInstalledFonts();
      if (result.status !== "granted") {
        setUnavailable(true);
        return;
      }
      setUnavailable(false);
      setFamilies(result.families);
    }
    setBrowsing(true);
  };
  const matches = useMemo(() => filterFamilies(families ?? [], query), [families, query]);
  const pick = (family: string): void => {
    if (fixedWidthFor !== null && !isMonospaceFamily(family)) {
      setRefused(family);
      return;
    }
    const next = sanitizeFontFamily(family);
    setDraft(next);
    setBrowsing(false);
    if (next !== value) onCommit(next);
  };
  return (
    <div className="settings-font-field flex flex-[0_1_18rem] w-[18rem] max-w-full flex-col gap-2 min-w-0 [@media(max-width:640px)]:[.settings-row.is-wide>&]:flex-none [@media(max-width:640px)]:[.settings-row.is-wide>.settings-font-size>&]:flex-[1_1_100%] [@media(max-width:640px)]:[.settings-row.is-wide>.settings-font-size>&]:w-auto">
      <div className="settings-font-line flex gap-2 min-w-0">
        <input
          className="input settings-font-input flex-[1_1_0] min-w-0"
          value={draft}
          placeholder={placeholder}
          maxLength={FONT_FAMILY_MAX_CHARS}
          aria-label={label}
          aria-describedby={sentence}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          onChange={(event) => { typed.current = true; setDraft(event.target.value); }}
          onBlur={commit}
          onKeyDown={(event) => {
            // an IME keeps its Enter, including the committing one WebKit can send after compositionend as key code 229
            if (event.key !== "Enter" || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
            event.preventDefault();
            commit();
          }}
        />
        {canListInstalledFonts() && (
          <Button className="settings-font-browse flex-none pointer-coarse:[&.btn]:min-h-[var(--touch-target)]" aria-expanded={browsing} aria-label={t("Browse installed fonts for {label}", { label })} aria-describedby={sentence} onClick={() => void browse()}>
            <Search aria-hidden="true" />
            {t("Browse")}
          </Button>
        )}
      </div>
      {unavailable && <p className="settings-font-note m-0 px-2 py-1 text-text-dim text-xs" role="status">{t("Installed fonts could not be listed. Type the name instead.")}</p>}
      {browsing && families !== null && (
        <div className="settings-font-picker box-border flex min-w-0 flex-col gap-2 p-2 bg-surface-well border border-border-hairline rounded-md">
          <input
            className="input settings-font-search box-border min-w-0"
            type="search"
            value={query}
            placeholder={t("Search fonts")}
            aria-label={t("Search fonts")}
            spellCheck={false}
            autoFocus
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape" && !event.nativeEvent.isComposing) {
                event.stopPropagation();
                setBrowsing(false);
              }
            }}
          />
          {refused !== "" && <p className="settings-font-note m-0 px-2 py-1 text-text-dim text-xs" role="status">{t("{font} is not monospace. The terminal needs a fixed-width font, so the current font was kept.", { font: refused })}</p>}
          <ul className="settings-font-list max-h-[14rem] m-0 p-0 overflow-y-auto list-none" aria-label={t("Installed fonts")}>
            {matches.slice(0, FONT_LIST_LIMIT).map((family) => (
              <li key={family}>
                <button type="button" className="settings-font-option block w-full px-2 py-1 overflow-hidden bg-transparent border-0 rounded-sm text-text-strong text-md text-left text-ellipsis whitespace-nowrap cursor-pointer hover:bg-hover focus-visible:bg-hover" style={{ fontFamily: `"${family}", var(--font-ui)` }} onClick={() => pick(family)}>
                  {family}
                </button>
              </li>
            ))}
            {matches.length === 0 && <li className="settings-font-empty m-0 px-2 py-1 text-text-dim text-xs list-none">{t("No fonts found")}</li>}
          </ul>
          {matches.length > FONT_LIST_LIMIT && <p className="settings-font-note m-0 px-2 py-1 text-text-dim text-xs">{t("Showing the first {count} fonts. Search to narrow the list.", { count: FONT_LIST_LIMIT })}</p>}
        </div>
      )}
    </div>
  );
}

function SidebarRowsPreview({ rows }: { rows: "one" | "two" }) {
  return (
    <span className={`sidebar-rows-preview inline-flex flex-col gap-[var(--space-px-3)] w-[var(--control-h)] p-[var(--space-px-3)] border border-border rounded-sm bg-bg ${rows === "two" ? "is-two" : ""}`}>
      {[0, 1].map((item) => (
        <span key={item} className="sidebar-rows-preview-item flex flex-col gap-[var(--space-half)]">
          <i className="block h-[var(--space-px-3)] rounded-pill bg-text-dim" />
          {rows === "two" && <i className="block h-[var(--space-px-3)] rounded-pill bg-text-dim w-[65%] opacity-55" />}
        </span>
      ))}
    </span>
  );
}

function workingStyleName(t: Translate, style: WorkingStyle): string {
  switch (style) {
    case "wool": return t("Wool");
    case "spark": return t("Spark");
    case "minimal": return t("Minimal");
    case "dot": return t("Dot");
  }
}

function WorkingStylePreview({ style }: { style: WorkingStyle }) {
  const visibleRef = useVisibleAnimation();
  return (
    <span ref={visibleRef} className={`working-style-preview is-${style} inline-flex items-center gap-1 min-w-[calc(var(--thumb-w)+var(--icon-size))] h-[var(--thumb-h)] px-2 border border-border rounded-sm bg-bg`}>
      {style === "wool" && <WorkingWool className="working-style-preview-wool [--work-wool-size:var(--icon-size-sm)] flex-none relative w-[var(--work-wool-size)] h-[var(--work-wool-size)] text-accent motion-reduce:[&_.work-wool-p1]:transform-none motion-reduce:[&_.work-wool-p1]:animate-none motion-reduce:[&_.work-wool-p2]:transform-none motion-reduce:[&_.work-wool-p2]:animate-none motion-reduce:[&_.work-wool-p3]:transform-none motion-reduce:[&_.work-wool-p3]:animate-none motion-reduce:[&_.work-wool-p4]:transform-none motion-reduce:[&_.work-wool-p4]:animate-none" />}
      {style === "spark" && <WorkingSpark className="working-style-preview-spark flex-none w-[var(--icon-size-xs)] h-[var(--icon-size-xs)] text-accent origin-center [animation:work-spark-orbit_var(--dur-spark)_steps(8,end)_infinite] [animation-play-state:var(--visible-animation-state,running)] motion-reduce:transform-none motion-reduce:animate-none" />}
      {style === "dot" && <span className="working-style-preview-dot flex-none w-[var(--dot-size-sm)] h-[var(--dot-size-sm)] rounded-pill bg-status-working [animation:pulse_var(--dur-pulse)_var(--ease-pulse)_infinite] [animation-play-state:var(--visible-animation-state,running)] motion-reduce:transform-none motion-reduce:animate-none" />}
      <span className="working-style-preview-bar flex-[1_1_auto] h-[var(--space-px-3)] rounded-pill bg-text-dim opacity-72" />
    </span>
  );
}

function ThemePicker() {
  const { settings, update } = useSettings();
  const t = useT();
  const systemDark = useMediaQuery("(prefers-color-scheme: dark)");
  const drawn: Mode = settings.theme === "system" ? (systemDark ? "dark" : "light") : settings.theme;
  const [picked, setPicked] = useState<Mode | null>(null);
  const side = picked ?? drawn;
  const strip = useRef<HTMLDivElement>(null);
  const [ends, setEnds] = useState({ start: true, end: true });
  const custom = settings.customThemes;
  const imported = chosenTheme(custom, side);
  const current = imported ? customRowId(imported.id) : side === "dark" ? settings.darkTheme : settings.lightTheme;
  const other: Mode = side === "dark" ? "light" : "dark";
  const own = THEME_IDS.filter((id) => rowFor(id, side).mode === side);
  const others = THEME_IDS.filter((id) => rowFor(id, side).mode === other);
  const label = t(side === "dark" ? "Dark theme" : "Light theme");
  const measure = useCallback(() => {
    const el = strip.current;
    if (el) setEnds({ start: el.scrollLeft <= 1, end: el.scrollLeft + el.clientWidth >= el.scrollWidth - 1 });
  }, []);
  useLayoutEffect(() => {
    const el = strip.current;
    const card = el?.querySelector<HTMLElement>(`[data-theme-card="${current}"]`);
    const shown = el && card && card.offsetLeft >= el.scrollLeft && card.offsetLeft + card.offsetWidth <= el.scrollLeft + el.clientWidth;
    if (el && card && !shown) el.scrollLeft = card.offsetLeft - (el.clientWidth - card.offsetWidth) / 2;
    measure();
  }, [side, current, measure]);
  useEffect(() => {
    const el = strip.current;
    if (!el) return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [measure]);
  const pick = (id: ThemeId): void => update((latest) => ({ ...pickTheme(latest, side, id), customThemes: { ...latest.customThemes, [side]: null } }));
  const pickImported = (id: string): void => update((latest) => latest.customThemes.themes.some((entry) => entry.id === id) ? { customThemes: { ...latest.customThemes, [side]: id } } : {});
  const card = (id: ThemeId) => <ThemeCard key={id} card={id} name={t(THEME_NAMES[id])} row={rowFor(id, side)} side={side} checked={current === id} onPick={() => pick(id)} />;
  const importedCard = (theme: CustomTheme) => <ThemeCard key={theme.id} card={customRowId(theme.id)} name={themeLabel(t, theme, custom.themes)} row={customRow(theme, side)} side={side} checked={current === customRowId(theme.id)} onPick={() => pickImported(theme.id)} />;
  const step = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight" && event.key !== "Home" && event.key !== "End") return;
    const cards = [...(strip.current?.querySelectorAll<HTMLElement>("[data-theme-card]") ?? [])];
    const at = cards.indexOf(document.activeElement as HTMLElement);
    const next = event.key === "Home" ? 0 : event.key === "End" ? cards.length - 1 : (at + (event.key === "ArrowRight" ? 1 : -1) + cards.length) % cards.length;
    event.preventDefault();
    const id = cards[next]?.dataset["themeCard"];
    const theme = custom.themes.find((entry) => customRowId(entry.id) === id);
    if (theme) pickImported(theme.id);
    else if (id && isThemeId(id)) pick(id);
    cards[next]?.focus();
    cards[next]?.scrollIntoView({ block: "nearest", inline: "nearest" });
  };
  const scroll = (direction: 1 | -1): void => strip.current?.scrollBy({ left: direction * strip.current.clientWidth * 0.8, behavior: "smooth" });
  return (
    <>
      <SettingsRow icon={Palette} label={label} description={t("The colors used in dark mode and in light mode, one theme for each. The strip shows the mode in use; the link at the right shows the other mode's themes.")}
        keywords={`${t("Dark theme")} ${t("Light theme")} ${t("Shown in dark mode")} ${t("Shown in light mode")}`} reset={[side === "dark" ? "darkTheme" : "lightTheme"]}
        resetAlso={{ changed: custom[side] !== null, restore: () => update((latest) => ({ customThemes: { ...latest.customThemes, [side]: null } })) }}>
        {/* one mode switch on the page (Theme, above): this only shows the other mode's themes to choose from */}
        <button type="button" className="btn btn-ghost theme-other" onClick={() => setPicked(other)}>{t(other === "dark" ? "Show dark themes" : "Show light themes")}</button>
      </SettingsRow>
      <div className="settings-item theme-strip border-t-0 pt-0">
        <div className="theme-strip-frame relative min-w-0">
          <div ref={strip} className="theme-cards flex items-start gap-3 py-1 px-[var(--space-half)] -my-1 -mx-[var(--space-half)] overflow-x-auto [scroll-padding-inline:var(--space-half)] [@media(hover:hover)]:[scroll-padding-inline:calc(var(--space-5)+var(--space-half))] snap-x snap-proximity [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" role="radiogroup" aria-label={label} onScroll={measure} onKeyDown={step}>
            {custom.themes.map(importedCard)}
            {custom.themes.length > 0 && <span className="theme-cards-rule flex-none self-stretch w-[var(--hairline)] mt-[var(--space-1-5)] mb-5 bg-border-strong" aria-hidden="true" />}
            {own.map(card)}
            {others.length > 0 && <span className="theme-cards-rule flex-none self-stretch w-[var(--hairline)] mt-[var(--space-1-5)] mb-5 bg-border-strong" aria-hidden="true" />}
            {others.map(card)}
          </div>
          {!ends.start && <Button variant="icon" size="bar" className="theme-strip-arrow is-start absolute top-[calc(var(--bar-control-h)+var(--space-half))] -left-2 -translate-y-1/2 border-border-hairline-active rounded-pill bg-surface-overlay shadow-card [@media(hover:none)]:hidden" aria-label={t("Earlier themes")} title={t("Earlier themes")} tabIndex={-1} onClick={() => scroll(-1)}><ChevronLeft aria-hidden="true" /></Button>}
          {!ends.end && <Button variant="icon" size="bar" className="theme-strip-arrow is-end absolute top-[calc(var(--bar-control-h)+var(--space-half))] -right-2 -translate-y-1/2 border-border-hairline-active rounded-pill bg-surface-overlay shadow-card [@media(hover:none)]:hidden" aria-label={t("Later themes")} title={t("Later themes")} tabIndex={-1} onClick={() => scroll(1)}><ChevronRight aria-hidden="true" /></Button>}
        </div>
      </div>
      {/* the side drawn now when the theme has it, so the change shows; its only side otherwise */}
      <ThemeFiles onImported={(sides) => setPicked(sides.includes(drawn) ? drawn : sides[0]!)} />
    </>
  );
}

function InterfaceFontRows() {
  const { settings, update } = useSettings();
  const t = useT();
  const preset = uiFontPreset(settings.uiFontFamily);
  const [customOpen, setCustomOpen] = useState(preset === "custom");
  useEffect(() => { if (settings.uiFontFamily === DEFAULT_SETTINGS.uiFontFamily) setCustomOpen(false); }, [settings.uiFontFamily]);
  const custom = customOpen || preset === "custom";
  const interfaceFontDescription = t("The font of menus, lists, dialogs and the sidebar; chat text follows it until Chat font names one. System is this device's own interface font, and the terminal and code keep theirs.");
  const choose = (next: UiFontPreset | "custom"): void => {
    setCustomOpen(next === "custom");
    if (next !== "custom") update({ uiFontFamily: UI_FONT_PRESET_FAMILY[next] });
  };
  // the select's choices by the names they show: a search finds the row by them too
  const fonts: { value: UiFontPreset | "custom"; name: string }[] = [{ value: "default", name: t("Default") }, { value: "system", name: t("System") }, { value: "noto", name: "Noto Sans" }, { value: "custom", name: t("Custom") }];
  return (
    <>
      <SettingsRow icon={Type} label={t("Interface font")} description={interfaceFontDescription} keywords={fonts.map(({ name }) => name).join(" ")} htmlFor="settings-ui-font" reset={["uiFontFamily"]}>
        <SettingsSelect id="settings-ui-font" value={custom ? "custom" : preset} onChange={(event) => choose(event.target.value as UiFontPreset | "custom")}>
          {fonts.map(({ value, name }) => <option key={value} value={value}>{name}</option>)}
        </SettingsSelect>
      </SettingsRow>
      {custom && (
        <SettingsRow icon={Type} label={t("Custom interface font")} description={t("Font names separated by commas: the first one this device has is used. If it has none of them, the default font is used.")} keywords={`${t("Interface font")} ${interfaceFontDescription}`} wide>
          <FontFamilyInput value={settings.uiFontFamily} label={t("Custom interface font")} placeholder={UI_FONT_PLACEHOLDER} onCommit={(uiFontFamily) => update({ uiFontFamily })} />
        </SettingsRow>
      )}
    </>
  );
}

function markdownStyleName(t: Translate, style: MarkdownStyle): string {
  switch (style) {
    case "editorial": return t("Editorial");
    case "tinted": return t("Tinted");
    case "colorful": return t("Colorful");
    case "plain": return t("Plain");
  }
}

/** what Chat Markdown is shown on: a short reply drawn by Chat's own Markdown, in the style picked */
function MarkdownStylePicker() {
  const { settings, update } = useSettings();
  const t = useT();
  const sample = `### ${t("Sample reply")}\n${t("A reply with **bold**, *italic* and `inline code`.")}\n\n- ${t("A list item")}\n- ${t("Another item")}\n\n> ${t("A quoted note")}`;
  return (
    <>
      <SettingsRow icon={FileText} wide label={t("Chat Markdown")} description={t("How assistant Markdown replies are styled in Chat, using the active theme's colors. The choice applies on every device.")}
        keywords={t("markdown style prose headings inline code colors editorial tinted colorful plain")} reset={["markdownStyle"]}>
        <Segmented label={t("Chat Markdown")} value={settings.markdownStyle} onChange={(markdownStyle) => update({ markdownStyle })}
          options={MARKDOWN_STYLES.map((style) => ({ value: style, label: markdownStyleName(t, style) }))} />
      </SettingsRow>
      {/* Chat's markdown rules read data-markdown-style on <html>, so the sample is the style in use */}
      <div className="settings-item markdown-style-sample border-t-0 pt-0" data-testid="markdown-style-sample">
        <div className="chat-turn-agent px-3 py-2 border border-border-hairline rounded-md bg-surface-well"><Markdown>{sample}</Markdown></div>
      </div>
    </>
  );
}

export function AppearancePage() {
  const { settings, update } = useSettings();
  const t = useT();
  const phone = useTouchPhone();
  const mobileTerminal = useMediaQuery(MOBILE_TERMINAL_QUERY);
  const resolvedTerminalFontSize = terminalFontSize(settings, mobileTerminal);
  const resolvedTerminalLineHeight = terminalLineHeightSetting(settings, mobileTerminal);
  // the Language select's choices by the names they show: a search finds the row by a language's own name too
  const languages = LANGUAGE_SETTINGS.map((language) => ({ language, name: language === "system" ? t("System") : LANGUAGE_NAMES[language] }));
  return (
    <SettingsBare.Provider value={true}>
    <SettingsGroup section="theme">
      <SettingsRow icon={SunMoon} label={t("Theme")} description={t("Dark and Light keep one look; System follows each device's own dark or light mode. The choice applies on every device.")} wide reset={["theme"]}>
        <Segmented label={t("Theme")} value={settings.theme} onChange={(theme) => update({ theme })} options={[{ value: "dark", label: t("Dark") }, { value: "light", label: t("Light") }, { value: "system", label: t("System") }]} />
      </SettingsRow>
      <ThemePicker />
      <MarkdownStylePicker />
    </SettingsGroup>

    <SettingsGroup title={t("Typography")} section="typography" heading>
      <SettingsRow icon={ALargeSmall} label={t("Interface font size")} description={t("The text size of menus, lists, dialogs and the sidebar. The chat follows it until Chat font is given a size of its own, and the terminal keeps its own.")} reset={["uiFontSize"]}>
        <Stepper label={t("Interface font size")} value={uiFontSize(settings)} text={`${uiFontSize(settings)}px`} min={UI_FONT_MIN} max={UI_FONT_MAX} decreaseLabel={t("Decrease interface font size")} increaseLabel={t("Increase interface font size")} onChange={(size) => update({ uiFontSize: size })} />
      </SettingsRow>
      <InterfaceFontRows />
      <SettingsRow icon={SquareTerminal} label={t("Terminal font")} description={t("The font and text size of every terminal pane. Type fixed-width (monospace) font names separated by commas: the first one this device has is used.")} keywords={`${t("Terminal font size")} ${t("Applied to every terminal pane")}`} wide reset={["terminalFontFamily", "terminalFontSize"]}>
        <span className="settings-font-size flex flex-wrap justify-end items-center gap-2 min-w-0 flex-[0_1_auto]">
          <FontFamilyInput value={settings.terminalFontFamily} label={t("Terminal font")} fixedWidthFor="terminal" onCommit={(terminalFontFamily) => update({ terminalFontFamily })} />
          <Stepper label={t("Terminal font size")} value={resolvedTerminalFontSize} text={`${resolvedTerminalFontSize}px`} min={TERMINAL_FONT_MIN} max={TERMINAL_FONT_MAX} decreaseLabel={t("Decrease terminal font size")} increaseLabel={t("Increase terminal font size")} onChange={(size) => update({ terminalFontSize: size })} unit="px" range={t("Enter {min}–{max}px", { min: TERMINAL_FONT_MIN, max: TERMINAL_FONT_MAX })} commitSame={settings.terminalFontSize === null} />
        </span>
      </SettingsRow>
      <SettingsRow icon={MoveVertical} label={t("Terminal line height")} description={t("Vertical spacing between rows in every terminal pane on this device. Higher values add breathing room between lines.")} keywords={t("line height spacing leading rows terminal")} reset={["terminalLineHeight"]}>
        <Stepper
          label={t("Terminal line height")}
          value={Math.round(resolvedTerminalLineHeight * TERMINAL_LINE_HEIGHT_STEPS)}
          text={formatLineHeight(resolvedTerminalLineHeight)}
          min={Math.round(TERMINAL_LINE_HEIGHT_MIN * TERMINAL_LINE_HEIGHT_STEPS)}
          max={Math.round(TERMINAL_LINE_HEIGHT_MAX * TERMINAL_LINE_HEIGHT_STEPS)}
          decreaseLabel={t("Decrease terminal line height")}
          increaseLabel={t("Increase terminal line height")}
          onChange={(step) => update({ terminalLineHeight: step / TERMINAL_LINE_HEIGHT_STEPS })}
        />
      </SettingsRow>
      <SettingsRow icon={MessageSquare} label={t("Chat font")} description={t("The font and text size of chat messages and the message box; code keeps its monospace font. Names are separated by commas and the first one this device has is used.")} keywords={`${t("Chat font size")} ${t("Messages, code, prompt cards and the message box in the chat view")}`} wide reset={["chatFontFamily", "chatFontSize"]}>
        <span className="settings-font-size flex flex-wrap justify-end items-center gap-2 min-w-0 flex-[0_1_auto]">
          <FontFamilyInput value={settings.chatFontFamily} label={t("Chat font")} onCommit={(chatFontFamily) => update({ chatFontFamily })} />
          <Stepper label={t("Chat font size")} value={chatFontSize(settings)} text={`${chatFontSize(settings)}px`} min={CHAT_FONT_MIN} max={CHAT_FONT_MAX} decreaseLabel={t("Decrease chat font size")} increaseLabel={t("Increase chat font size")} onChange={(size) => update({ chatFontSize: size })} unit="px" range={t("Enter {min}–{max}px", { min: CHAT_FONT_MIN, max: CHAT_FONT_MAX })} />
        </span>
      </SettingsRow>
    </SettingsGroup>

    <SettingsGroup section="interface">
      <SettingsRow icon={Rows3} label={t("Density")} description={t("On this device, Compact makes text one step smaller and rows shorter, so more fits on the screen. Comfortable is the roomier default.")} wide reset={["density"]}>
        <Segmented label={t("Density")} value={settings.density} onChange={(density) => update({ density })} options={[{ value: "comfortable", label: t("Comfortable") }, { value: "compact", label: t("Compact") }]} />
      </SettingsRow>
      {/* a choice for a phone's screen, made on the phone */}
      {phone && <SettingsRow icon={Smartphone} label={t("Tabs on a phone")} description={t("On this device, where a phone shows the open workspace's tabs. Under the header: a row of their own shows two or three tabs at once and takes a little height from the pane. In the header: the tabs take the title's place, so the pane keeps its height, but about one tab shows at a time; swipe the row, or tap the arrow beside it to list them all.")} keywords={t("tab row tab bar tabs header phone mobile")} wide reset={["phoneTabs"]}>
        <Segmented label={t("Tabs on a phone")} value={settings.phoneTabs} onChange={(phoneTabs) => update({ phoneTabs })} options={[{ value: "row", label: t("Under the header") }, { value: "header", label: t("In the header") }]} />
      </SettingsRow>}
      <SettingsRow icon={Languages} label={t("Language")} description={t("The language of the app. System follows each browser's language; a language chosen here applies on every device.")} keywords={languages.map(({ name }) => name).join(" ")} htmlFor="settings-language" reset={["language"]}>
        <SettingsSelect id="settings-language" value={settings.language} onChange={(event) => update({ language: event.target.value as typeof settings.language })}>
          {languages.map(({ language, name }) => <option key={language} value={language}>{name}</option>)}
        </SettingsSelect>
      </SettingsRow>
    </SettingsGroup>

    <SettingsGroup title={t("Sidebar")} section="sidebar" heading>
      {/* the list of the new screens has one line for each: where those open, this would change nothing that is seen */}
      {!opensNew() && <SettingsRow icon={PanelLeft} preview={<SidebarRowsPreview rows={settings.sidebarRows} />} label={t("Sidebar rows")} description={t("One line gives each workspace and each agent in the sidebar a single line with its name; Two lines add a second line: under a workspace's name, what its pane is on, and in the Agents list, under an agent's task, its workspace. The choice applies on every device.")} wide reset={["sidebarRows"]}>
        <Segmented label={t("Sidebar rows")} value={settings.sidebarRows} onChange={(sidebarRows) => update({ sidebarRows })} options={[{ value: "one", label: t("One line") }, { value: "two", label: t("Two lines") }]} />
      </SettingsRow>}
      <SettingsRow icon={ArrowDownUp} label={t("Agents order")} description={t("The order of the Agents list. Waiting first puts the agents that need you on top and folds the ready ones; Workspaces keeps the workspaces' order; Activity puts an agent that needs you first, then the one that changed last; By state groups the agents by what they are doing.")} wide reset={["agentOrder", "agentGroups", "agentSort"]}>
        {/* By state is this device's grouping (agentGroups); Workspaces and Activity are every browser's order (agentOrder), the grouping off */}
        {/* Name is the Agents list head's sort (agentSort, this device's), offered here too so both show the same choices */}
        <Segmented label={t("Agents order")} value={settings.agentGroups ? "state" : settings.agentSort.by === "name" ? "name" : settings.agentOrder} onChange={(order) => update(order === "state" ? { agentGroups: true } : order === "name" ? { agentGroups: false, agentSort: { ...settings.agentSort, by: "name" } } : { agentOrder: order, agentGroups: false, agentSort: { ...settings.agentSort, by: "order" } })} options={[{ value: "waiting", label: t("Waiting first") }, { value: "workspace", label: t("Workspaces") }, { value: "activity", label: t("Activity") }, { value: "name", label: t("Name") }, { value: "state", label: t("By state") }] as const} />
      </SettingsRow>
      {settings.agentGroups && <SettingsRow icon={ArrowDownUp} label={t("Within a state")} description={t("The order inside each state's group: the longest wait first, the latest change first, or by name.")} wide>
        <Segmented label={t("Within a state")} value={settings.agentGroupSort} onChange={(agentGroupSort) => update({ agentGroupSort })} options={[{ value: "wait", label: t("Longest wait") }, { value: "recent", label: t("Recent") }, { value: "name", label: t("Name") }]} />
      </SettingsRow>}
    </SettingsGroup>

    <SettingsFold kind="more" keys={["autoTabNames", "sidebarFilter", ...(phone ? [] : ["sidebarPeek"] as const), "sidebarBackgroundWorkspaces", "sidebarContext", "sidebarAgentTree", ...(settings.sidebarAgentTree ? ["sidebarHideAgentsList"] as const : []), ...(settings.sidebarAgentTree && settings.sidebarHideAgentsList ? [] : ["sidebarListSwitch"] as const), "foldHelpers", "agentMarks", "statusIndicators", "fileFontSize", "workingStyle"]}>
      <SettingsGroup title={t("Sidebar")} section="sidebar-more" heading>
        <SettingsRow icon={Tag} label={t("Name tabs from the first message")} description={t("On every device, a tab that has only a number shows the first few words of the first message sent in it. A name you gave a tab is never replaced.")} reset={["autoTabNames"]}>
          <Toggle label={t("Name tabs from the first message")} checked={settings.autoTabNames} onChange={(autoTabNames) => update({ autoTabNames })} />
        </SettingsRow>
        <SettingsRow icon={Filter} label={t("Sidebar filter")} description={t("Keeps a Filter field above the sidebar's lists on this device, to narrow the workspaces and agents by name. When off, Filter workspaces and agents in the command palette still opens it while you use it.")}>
          <Toggle label={t("Sidebar filter")} checked={settings.sidebarFilter} onChange={(sidebarFilter) => update({ sidebarFilter })} />
        </SettingsRow>
        {!phone && <SettingsRow icon={MousePointer2} label={t("Show the sidebar on hover")} description={t("On this device, while the sidebar is hidden, resting the mouse on its button shows it over the pane until the mouse leaves. A click on the button keeps it open.")}>
          <Toggle label={t("Show the sidebar on hover")} checked={settings.sidebarPeek} onChange={(sidebarPeek) => update({ sidebarPeek })} />
        </SettingsRow>}
        <SettingsRow icon={Layers} label={t("Background workspaces apart")} description={t("On this device, workspaces a tool marked as background (role=background in herdr) move below the others, under a folded heading. The one you have open and any whose agent is asking you something stay in sight.")}>
          <Toggle label={t("Background workspaces apart")} checked={settings.sidebarBackgroundWorkspaces} onChange={(sidebarBackgroundWorkspaces) => update({ sidebarBackgroundWorkspaces })} />
        </SettingsRow>
        <SettingsRow icon={Gauge} label={t("Context left on agent rows")} description={t("On this device, each agent's row shows how much of its context is left, as the ring in the message box does. It turns red at 20% or less, and shows only for agents whose context size is known.")}>
          <Toggle label={t("Context left on agent rows")} checked={settings.sidebarContext} onChange={(sidebarContext) => update({ sidebarContext })} />
        </SettingsRow>
        <SettingsRow icon={ListTree} label={t("Agents under workspaces")} description={t("On this device, the PCs list shows each workspace's agents under it.")}>
          <Toggle label={t("Agents under workspaces")} checked={settings.sidebarAgentTree} onChange={(sidebarAgentTree) => update({ sidebarAgentTree })} />
        </SettingsRow>
        {settings.sidebarAgentTree && <SettingsRow icon={ListTree} label={t("Hide the Agents list")}>
          <Toggle label={t("Hide the Agents list")} checked={settings.sidebarHideAgentsList} onChange={(sidebarHideAgentsList) => update({ sidebarHideAgentsList })} />
        </SettingsRow>}
        {/* with the Agents list hidden the sidebar has one list already: no switch between lists (settings.ts) */}
        {!(settings.sidebarAgentTree && settings.sidebarHideAgentsList) && <SettingsRow icon={PanelTop} label={t("List switch atop the sidebar")} description={t("On this device, a row at the top of the sidebar shows All, only Workspaces or only Agents.")}>
          <Toggle label={t("List switch atop the sidebar")} checked={settings.sidebarListSwitch} onChange={(sidebarListSwitch) => update({ sidebarListSwitch })} />
        </SettingsRow>}
        <FoldHelpersRow />
        <SettingsRow icon={Shapes} label={t("Agent logos")} description={t("Color draws each agent's logo in its brand colors; Mono draws them without color. The choice applies on every device.")} wide>
          <Segmented label={t("Agent logos")} value={settings.agentMarks} onChange={(agentMarks) => update({ agentMarks })} options={[{ value: "color", label: t("Color") }, { value: "mono", label: t("Mono") }]} />
        </SettingsRow>
        <SettingsRow icon={CircleDot} label={t("Status indicators")} description={t("How an agent's state is marked in the sidebar and on tabs, on this device. In the sidebar, Classic leaves a ready agent unmarked, while Dots and Symbols mark every state, as herdr's own terminal app does.")} wide>
          <Segmented label={t("Status indicators")} value={settings.statusIndicators} onChange={(statusIndicators) => update({ statusIndicators })} options={[{ value: "classic", label: t("Classic") }, { value: "dots", label: t("Dots") }, { value: "symbols", label: t("Symbols") }]} />
        </SettingsRow>
      </SettingsGroup>
      <SettingsGroup title={t("Typography")} section="typography-more" heading>
        <FileTextSizeRow />
      </SettingsGroup>
      <SettingsGroup title={t("Chat")} section="chat-more" heading>
        <SettingsRow icon={Sparkles} preview={<WorkingStylePreview style={settings.workingStyle} />} label={t("Working indicator")} description={t("How an active turn shows it is working in Chat, on this device. Wool uses a bouncy cloud-like fleece puff; Spark uses a turning sunburst; Minimal shows only the text, with nothing moving; Dot keeps the quiet blinking dot.")} keywords={t("working indicator animation wool fleece spark minimal dot progress motion")} wide reset={["workingStyle"]}>
          <Segmented label={t("Working indicator")} value={settings.workingStyle} onChange={(workingStyle) => update({ workingStyle })} options={WORKING_STYLES.map((style) => ({ value: style, label: workingStyleName(t, style) }))} />
        </SettingsRow>
      </SettingsGroup>
    </SettingsFold>
    </SettingsBare.Provider>
  );
}