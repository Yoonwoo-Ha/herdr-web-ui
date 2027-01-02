import { Popover } from "@base-ui/react/popover";
import { Select } from "@base-ui/react/select";
import { Switch } from "@base-ui/react/switch";
import { Check, ChevronRight, ChevronsUpDown, ClipboardPaste, CornerDownLeft, History, Info, type LucideIcon, Minus, Move, Paperclip, Plus, RotateCcw, TextCursorInput, TextQuote } from "lucide-react";
import { createContext, type CSSProperties, isValidElement, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { canListInstalledFonts, filterFamilies, isMonospaceFamily, queryInstalledFonts } from "./installed-fonts.ts";
import { BTN } from "./buttons.ts";
import type { PcView } from "./pc.ts";
import { inWords } from "./refused.ts";
import { shows, use, type Use } from "./used.ts";
import { isReached } from "./way.ts";
import { t } from "./words.ts";
import type { SettingsWords } from "./words/settings/en.ts";

export { BTN, BTN_DANGER, BTN_GHOST, BTN_PRIMARY } from "./buttons.ts";
export const CARD = "rounded-lg border border-hair bg-frame divide-y divide-hair";
/** What a setting is chosen in, whichever kind it is: a quiet well of one height. The words in it say what it is, and its edge only where it is. */
const WELL = "rounded-md border border-hair-strong bg-input text-sm text-strong";
export const INPUT = `${WELL} h-8.5 min-w-0 px-3 hover:border-edge focus:border-edge disabled:opacity-50 touch:h-11 touch:text-field`;

/** The signs on the key bar for what opens or does something there. */
export const KEY_ICONS: Readonly<Record<string, LucideIcon>> = { arrows: Move, replies: TextQuote, history: History, direct: TextCursorInput, paste: ClipboardPaste, attach: Paperclip, send: CornerDownLeft };

/** What is looked for in the settings, word by word: a row that says not all of them is not drawn (`.finds` hides what stands around it). */
export const Sought = createContext<readonly string[]>([]), Words = createContext<SettingsWords | null>(null);
export const useSought = (): boolean => useContext(Sought).length > 0;
export const folded = (text: string): string => text.normalize("NFKC").toLocaleLowerCase();
const textOf = (node: ReactNode): string => typeof node === "string" || typeof node === "number" ? String(node) : Array.isArray(node) ? node.map(textOf).join(" ") : isValidElement<{ children?: ReactNode }>(node) ? textOf(node.props.children) : "";
export const says = (words: readonly string[], ...texts: ReactNode[]): boolean => { const text = folded(textOf(texts)); return words.every((word) => text.includes(word)); };

/** `group`: by what a link leads to it (earlier-link.ts). `help`: what all in it is for. `count` and `tools` stand beside the title: how many there are, and what is done with all of them. */
export const Card = ({ title, help, note, group, count, tools, children }: { title?: string | undefined; help?: ReactNode; note?: ReactNode; group?: string; count?: number | undefined; tools?: ReactNode; children: ReactNode }) => {
  const words = useContext(Sought), found = title !== undefined && words.length > 0 && says(words, title, help), head = (look = ""): ReactNode => <h2 className={`text-xs font-semibold text-dim ${look}`}>{title}</h2>;
  return <section data-group={group} data-found={found ? "" : undefined} tabIndex={-1} className="flex min-w-0 flex-col gap-2 outline-none">{title && (words.length > 0 ? head("px-4")
    : <div className={`flex items-center pr-1.5 pl-4 ${count !== undefined || tools ? "min-h-8.5 touch:min-h-11" : ""}`}><span className="relative flex items-center">{head()}{help && <Explains label={title} look="text-faint hover:text-dim">{help}</Explains>}</span>{count !== undefined && <span className="ml-2 rounded-full bg-key px-2 py-0.5 text-2xs font-medium text-dim tabular-nums">{count}</span>}{tools && <div className="ml-auto flex items-center">{tools}</div>}</div>)}{note && <p className="px-4 text-xs text-dim">{note}</p>}<div className={`${CARD} empty:hidden`}>{found ? <Sought.Provider value={[]}>{children}</Sought.Provider> : children}</div></section>;
};
/** Why nothing can be changed on this page of a PC just now. One that is only on its way is not said to be out of reach, and `gone` is said of one that does not answer. `itself`: what stands for a name that is not known yet. */
export const Unreached = ({ pc: { connection, brief, name }, gone, itself }: { pc: PcView; gone: (pc: string) => string; itself: string }) => connection !== "live" && <p role="status" className="rounded-lg border border-hair bg-frame px-4 py-2.5 text-xs text-dim">
  {brief || connection === "connecting" ? t.connection.connecting : connection === "update" || connection === "refused" ? `${name || itself}: ${t.connection[connection]}` : gone(name || itself)}</p>;
/** What few look for. A search finds it like the rest. */
export function Fold({ title, brief, open = false, group, children }: { title: string; /** What stands in it, in a few words, while it is closed. */ brief?: ReactNode; /** How it stands before somebody presses it. */ open?: boolean; group?: string | undefined; children: ReactNode }) {
  const w = useContext(Words), all = useRef<HTMLDivElement>(null), [changed, setChanged] = useState(0);
  // as many as one could undo; the rows know
  useEffect(() => setChanged(all.current?.querySelectorAll("[data-changed]").length ?? 0));
  return useContext(Sought).length > 0 ? <>{children}</> : <details className="group outline-none" data-group={group} tabIndex={-1} open={open}>
    {/* a window that can be pulled down takes the press of a mouse for that, but on a button */}
    <summary {...use("settings_unfold")} data-base-ui-swipe-ignore="" className={`flex cursor-pointer list-none items-center gap-2 px-4 text-sm font-semibold hover:text-strong [&::-webkit-details-marker]:hidden ${brief ? "min-h-11 rounded-lg border border-hair bg-frame py-1.5 text-strong" : "min-h-8.5 rounded-md text-dim touch:min-h-11"}`}><ChevronRight size={16} className="flex-none transition-transform [details[open]>summary>&]:rotate-90" aria-hidden="true" />{title}{brief && <span className="ml-auto min-w-0 text-right text-xs font-normal text-dim tabular-nums group-open:hidden">{brief}</span>}{changed > 0 && w && <span className={`${brief ? "flex-none group-open:ml-auto" : "ml-auto"} text-xs font-medium text-accent`}>{w.changed(changed)}</span>}</summary>
    <div ref={all} className="flex flex-col gap-5 pt-3">{children}</div>
  </details>;
}
/** Rows of the fold that belong together, themselves folded: what there is, is seen at once. A search has them under their name. */
export function Part({ title, group, children }: { title: string; group: string; children: ReactNode }) {
  return useContext(Sought).length > 0 ? <Card group={group} title={title}>{children}</Card> : <Fold title={title}><Card group={group}>{children}</Card></Fold>;
}
/** What is no row of its own shape, and is looked for like one. */
export const Found = ({ text, children }: { text: ReactNode; children: ReactNode }) => { const words = useContext(Sought); return words.length > 0 && !says(words, text) ? null : <div data-row="" className="min-w-0">{children}</div>; };
interface RowProps { measure?: Use | undefined; /** the sign of whose row it is, or of what it sets */ mark?: ReactNode; label: ReactNode; note?: ReactNode; /** what it is for, told at its name to whoever asks */ help?: ReactNode; /** how it stands, as wide as the row */ state?: ReactNode; keywords?: string | undefined; undo?: (() => void) | false | undefined; wide?: boolean | undefined; /** How it looks, beside its control. */ preview?: ReactNode; children?: ReactNode }
/** Seen while somebody is at the row with a mouse or the keyboard, and always by a finger, which cannot look for it. */
export const AT_ROW = "opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100 data-popup-open:opacity-100 touch:opacity-100";
/** What a row is for. All of its name leads there: for a mouse that rests on it, a finger that taps it, and the keyboard by the sign beside it. */
function Explains({ label, look = AT_ROW, children }: { label: string; look?: string; children: ReactNode }) {
  const w = useContext(Words)!, opened = useRef("");
  return <Popover.Root onOpenChange={(open, { reason, allowPropagation }) => {
    if (open) opened.current = reason;
    // one that came by itself under a mouse at rest is in nobody's way: Escape closes the settings with it
    else if (reason === "escape-key" && opened.current === "trigger-hover") allowPropagation();
  }}>
    <Popover.Trigger openOnHover delay={350} aria-label={w.explain(label)} className={`ml-1.5 grid size-4 flex-none cursor-help place-items-center rounded-full text-dim before:absolute before:inset-0 touch:text-faint touch:before:-top-4 touch:before:-bottom-2 ${look}`}><Info size={14} aria-hidden="true" /></Popover.Trigger>
    <Popover.Portal><Popover.Positioner side="top" align="start" sideOffset={6} collisionPadding={12} className="z-50"><Popover.Popup aria-label={w.explain(label)} className="max-w-80 rounded-lg border border-hair-strong bg-pop px-3.5 py-2.5 text-xs/relaxed text-pretty text-text shadow-menu outline-none touch:text-sm/relaxed">{children}</Popover.Popup></Popover.Positioner></Popover.Portal>
  </Popover.Root>;
}
export function Row({ measure, mark, label, note, help, state, keywords, undo, wide, preview, children }: RowProps) {
  const words = useContext(Sought), w = useContext(Words), under = `min-w-0 basis-full text-xs wrap-anywhere sheet:col-span-full sheet:text-sm ${mark ? "pl-6" : ""}`;
  if (words.length > 0 && !says(words, label, note, help, state, keywords)) return null;
  const beside = `flex min-w-0 items-center gap-2 ${wide ? "max-w-full flex-1 flex-wrap justify-end has-[>:is([role=radiogroup],[data-whole])]:flex-none sheet:col-span-full sheet:flex-none sheet:justify-start" : "flex-none"}`;
  return <div {...measure && shows(measure)} data-row="" data-changed={undo ? "" : undefined} className={`group/row flex min-h-11.5 min-w-0 flex-wrap items-center gap-x-4 gap-y-2 px-4 py-1.5 touch:min-h-14 touch:py-3 ${wide ? `[&:has(>*>:is([role=radiogroup],[data-whole]))>:first-child]:min-w-14 [&:has(>*>:is([role=radiogroup],[data-whole]))>:first-child]:flex-1 ${preview ? "sheet:grid sheet:grid-cols-[minmax(0,1fr)_auto]" : "sheet:flex-col sheet:flex-nowrap sheet:items-stretch"}` : note ? /* a button with words, which is no switch and no sign alone, goes under the text before that is squeezed into a narrow column */ "sheet:[&:has(>*>:is(a,button).inline-flex:not([role]))>:first-child]:basis-40" : ""}`}>
    {/* on a small phone what stands beside a name goes under it before a word of that breaks */}
    <div className={`flex min-w-0 flex-col items-start gap-0.5 ${wide ? "flex-none max-w-full" : `flex-1 ${undo ? "sheet:basis-36" : mark ? "sheet:basis-32" : "sheet:basis-24"}`}`}>
      <span className="relative flex max-w-full min-w-0 items-center text-sm font-medium text-strong sheet:text-base">{mark && <span className="mr-2 grid size-4 flex-none place-items-center" aria-hidden="true">{mark}</span>}<span className="min-w-0 wrap-anywhere">{label}</span>
        {help && w && <Explains label={textOf(label)}>{help}</Explains>}
        {undo && w && <button type="button" {...use("settings_restore")} title={w.restore} aria-label={`${w.restore}: ${textOf(label)}`} className={`relative -my-1 ml-0.5 grid size-6 flex-none place-items-center rounded-sm text-dim hover:bg-hover hover:text-strong touch:-my-3 touch:size-11 ${AT_ROW}`} onClick={undo}><RotateCcw size={14} aria-hidden="true" /></button>}</span>
      {note && <span className={`max-w-[54ch] text-xs text-dim wrap-anywhere sheet:max-w-none sheet:text-sm ${mark ? "pl-6" : ""}`}>{note}</span>}
      {help && <span className="sr-only">{help}</span>}
    </div>
    {preview && <span className="flex-none" aria-hidden="true">{preview}</span>}
    {children !== undefined && children !== null && <div className={beside}>{children}</div>}
    {state && <div className={`${under} text-text`}>{state}</div>}
  </div>;
}
export const Toggle = ({ label, checked, disabled = false, onChange }: { label: string; checked: boolean; disabled?: boolean | undefined; onChange: (on: boolean) => void }) => (
  <Switch.Root nativeButton render={<button type="button" />} aria-label={label} checked={checked} disabled={disabled} onCheckedChange={onChange}
    className={`relative -mr-1 inline-flex h-5 w-9 flex-none items-center rounded-full border p-0.5 disabled:opacity-50 touch:before:absolute touch:before:-inset-x-1.25 touch:before:-inset-y-3.25 ${checked ? "border-accent bg-accent" : "border-edge bg-key shadow-sunk"}`}>
    <Switch.Thumb className={`block size-3.5 rounded-full shadow-thumb transition-transform ${checked ? "bg-panel" : "bg-dim"}`} style={{ transform: checked ? "translateX(1rem)" : undefined }} />
  </Switch.Root>
);
/** `usual`: what it is for whoever chose nothing. */
export const SwitchRow = ({ usual, checked, disabled, onChange, ...row }: Omit<RowProps, "label" | "undo" | "wide" | "children"> & { label: string; usual?: boolean; checked: boolean; disabled?: boolean | undefined; onChange: (v: boolean) => void }) => <Row {...row} undo={usual !== undefined && checked !== usual && !disabled && (() => onChange(usual))}><Toggle label={row.label} checked={checked} disabled={disabled} onChange={onChange} /></Row>;
/** `hint`: what one of them does, under its name in the list. Where there are more than three, or each wants a word, a list is easier to read than a line of buttons. `face`: what stands for the chosen one in place of its words, with nothing around it before somebody is there. */
export function Choice<T extends string>({ label, value, disabled = false, stretch = false, face, options, onChange }: { label: string; value: T; disabled?: boolean | undefined; stretch?: boolean; face?: ReactNode; options: readonly { value: T; label: string; hint?: string | undefined; disabled?: boolean }[]; onChange: (value: T) => void }) {
  const current = options.find((o) => o.value === value)?.label ?? value, id = useId();
  return (
    <Select.Root value={value} items={options} disabled={disabled} onValueChange={(next) => { if (next !== null) onChange(next); }}>
      {face !== undefined ? <Select.Trigger aria-label={label} className="inline-flex h-8.5 flex-none items-center gap-1.5 rounded-md pr-2 pl-3 hover:bg-hover disabled:opacity-50 data-popup-open:bg-hover touch:h-11">
        <span aria-hidden="true">{face}</span><span className="sr-only">{current}</span><Select.Icon className="flex-none text-dim"><ChevronsUpDown size={14} aria-hidden="true" /></Select.Icon>
      </Select.Trigger> : <Select.Trigger aria-label={label} className={`${WELL} inline-flex h-8.5 min-w-0 max-w-full items-center justify-between gap-1.5 pr-2 pl-3 text-left hover:border-edge disabled:opacity-50 data-popup-open:border-edge touch:h-11 touch:text-base ${stretch ? "w-full" : ""}`}>
        {/* as wide as the longest of them, as a list of the browser is */}
        <span className="grid min-w-0 flex-1"><span className="col-start-1 row-start-1 truncate"><Select.Value>{() => current}</Select.Value></span>{!stretch && options.map((o) => <span key={o.value} data-says={o.label} className="invisible col-start-1 row-start-1 h-0 truncate before:content-[attr(data-says)]" aria-hidden="true" />)}</span><Select.Icon className="flex-none text-dim"><ChevronsUpDown size={14} aria-hidden="true" /></Select.Icon>
      </Select.Trigger>}
      <Select.Portal><Select.Positioner align="end" sideOffset={4} alignItemWithTrigger={false} className="z-50"><Select.Popup className="max-h-(--available-height) min-w-(--anchor-width) overflow-y-auto overscroll-contain rounded-lg border border-hair-strong bg-pop p-1 shadow-menu outline-none"><Select.List>
        {options.map((opt, i) => <Select.Item key={opt.value} value={opt.value} disabled={opt.disabled} {...opt.hint && { "aria-labelledby": `${id}-${i}`, "aria-describedby": `${id}-${i}-hint` }} className={`flex cursor-pointer items-center justify-between gap-3 rounded-sm px-2.5 text-sm outline-none data-highlighted:bg-hover data-disabled:opacity-50 touch:min-h-11 ${opt.hint ? "max-w-80 py-1.5" : "min-h-8.5"} ${opt.value === value ? "font-semibold text-strong" : "text-text"}`}>
          <span className="flex min-w-0 flex-col gap-0.5"><Select.ItemText id={`${id}-${i}`}>{opt.label}</Select.ItemText>{opt.hint && <span id={`${id}-${i}-hint`} className="text-xs font-normal text-dim">{opt.hint}</span>}</span>
          <Select.ItemIndicator className="flex-none"><Check size={14} className="text-accent" aria-hidden="true" /></Select.ItemIndicator>
        </Select.Item>)}
      </Select.List></Select.Popup></Select.Positioner></Select.Portal>
    </Select.Root>
  );
}
export function stepRadio(e: ReactKeyboardEvent<HTMLDivElement>): void {
  if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)) return;
  const radios = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]:not(:disabled)')], at = Math.max(0, radios.indexOf(document.activeElement as HTMLButtonElement));
  const next = radios[e.key === "Home" ? 0 : e.key === "End" ? radios.length - 1 : (at + (e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : -1) + radios.length) % radios.length];
  if (!next) return;
  e.preventDefault(); next.focus(); next.scrollIntoView?.({ block: "nearest", inline: "nearest" }); next.click();
}
export const Segmented = <T extends string>({ label, value, disabled = false, options, onChange }: { label: string; value: T; disabled?: boolean | undefined; options: readonly { value: T; label: string; /** A picture in place of its name, which a mouse is still told. */ sign?: ReactNode; disabled?: boolean }[]; onChange: (value: T) => void }) => {
  const activeTab = options.some((o) => o.value === value && !disabled && !o.disabled) ? value : options.find((o) => !disabled && !o.disabled)?.value;
  const track = useRef<HTMLDivElement>(null), [across, setAcross] = useState(options.length), said = options.map((o) => o.label).join("\n");
  // on a phone all stand in one row, or in two, or two in each, or each by itself: whichever has room for the longest
  useLayoutEffect(() => {
    const all = track.current;
    if (!all) return;
    const count = all.children.length, faces = [...all.querySelectorAll<HTMLElement>(":scope > button > span")];
    const observer = new ResizeObserver(() => {
      const needs = Math.max(...faces.map((one) => one.offsetWidth)) + 8, room = all.clientWidth - 4, fits = (n: number): boolean => needs <= (room - (n - 1) * 2) / n;
      setAcross([count, Math.ceil(count / 2), 2].find(fits) ?? 1);
    });
    for (const one of [all, ...faces]) observer.observe(one);
    return () => observer.disconnect();
  }, [said]);
  return <div ref={track} role="radiogroup" aria-label={label} onKeyDown={stepRadio} style={{ "--part": `calc((100% - ${(across - 1) * 2}px) / ${across} - 1px)` } as CSSProperties} className="inline-flex min-h-8.5 max-w-full flex-wrap gap-0.5 rounded-md border border-hair bg-track p-0.5 touch:gap-y-4 sheet:flex sheet:w-full">
    {/* a finger has 44px, and sees the 28 a mouse has */}
    {options.map((opt) => <button key={opt.value} type="button" role="radio" aria-checked={opt.value === value} tabIndex={opt.value === activeTab ? 0 : -1} {...opt.sign && { "aria-label": opt.label, title: opt.label }} disabled={disabled || opt.disabled === true} onClick={() => { if (opt.value !== value) onChange(opt.value); }} className={`relative isolate inline-flex min-h-7 items-center justify-center px-3 text-sm whitespace-nowrap before:absolute before:inset-0 before:-z-1 before:rounded-sm touch:-my-2 touch:min-h-11 touch:before:inset-y-2 sheet:min-w-min sheet:grow sheet:basis-(--part) sheet:px-1 ${opt.value === value ? "font-semibold text-strong before:bg-tab before:shadow-thumb" : "font-medium text-dim hover:text-text"} disabled:opacity-50`}><span data-says={opt.sign ? undefined : opt.label} className="sheet:after:invisible sheet:after:block sheet:after:h-0 sheet:after:overflow-hidden sheet:after:font-semibold sheet:after:content-[attr(data-says)]">{opt.sign ?? opt.label}</span></button>)}
  </div>;
};
/** `typed`: the number can be written too, and this is said of one that it cannot be. An iPhone zooms the page into a field with smaller words than `text-field`, but only as somebody begins to write there. */
export function Stepper({ label, text, value, min, max, step = 1, dec, inc, typed, onChange }: { label: string; text: string; value: number; min: number; max: number; step?: number; dec: string; inc: string; typed?: string | undefined; onChange: (v: number) => void }) {
  // a keyboard for Japanese writes wide digits too
  const [draft, setDraft] = useState<string | null>(null), [refused, setRefused] = useState(false), why = useId(), said = draft?.normalize("NFKC").trim() ?? "", wanted = /^\d+$/.test(said) && Number(said) >= min && Number(said) <= max ? Number(said) : null, now = wanted ?? value;
  /** At its end a button stays one that has the keyboard: a browser takes that from one that is disabled. */
  const clamp = (n: number) => Math.min(max, Math.max(min, Math.round(n / step) * step)), press = "grid h-8 w-8 place-items-center rounded-md text-dim hover:text-strong aria-disabled:opacity-50 touch:size-11";
  const go = (to: number): void => { setDraft(null); setRefused(false); if (to !== value) onChange(to); };
  /** What was written is taken, or it says why not, and has the number that holds. */
  const take = (): void => { if (draft === null) return; go(now); setRefused(wanted === null); };
  const all = <div role="group" aria-label={label} className={`${WELL} inline-flex flex-none items-center hover:border-edge`}>
    <button type="button" aria-label={dec} aria-disabled={now <= min || undefined} onClick={() => go(clamp(now - step))} className={press}><Minus size={14} aria-hidden="true" /></button>
    {typed ? <span className="inline-flex min-w-[3em] items-center justify-center font-mono text-sm"><input type="text" inputMode="numeric" aria-label={label} aria-invalid={draft !== null && wanted === null || undefined} aria-describedby={refused ? why : undefined} autoComplete="off" spellCheck={false} className="h-8 w-[2.5ch] bg-transparent text-right aria-invalid:text-blocked touch:h-11 touch:w-9 touch:focus:text-field" value={draft ?? value} onChange={(e) => { setDraft(e.target.value); setRefused(false); }} onBlur={take}
      onKeyDown={(e) => { if (e.nativeEvent.isComposing) return; if (e.key === "Enter") take(); if (e.key === "Escape" && draft !== null) { e.stopPropagation(); setDraft(null); } }} />px</span>
      : <output className="min-w-[3em] text-center font-mono text-sm">{text}</output>}
    <button type="button" aria-label={inc} aria-disabled={now >= max || undefined} onClick={() => go(clamp(now + step))} className={press}><Plus size={14} aria-hidden="true" /></button>
  </div>;
  return typed === undefined ? all : <span className="inline-flex flex-col items-end gap-1">{all}{refused && <span id={why} role="alert" className="text-xs text-blocked">{typed}</span>}</span>;
}
export function FontField({ label, value, placeholder, onCommit, fixed = false }: { fixed?: boolean; label: string; value: string; placeholder: string; onCommit: (v: string) => void }) {
  const [draft, setDraft] = useState(value); useEffect(() => setDraft(value), [value]);
  const commit = (): void => { const clean = draft.trim().slice(0, 120); setDraft(clean); if (clean !== value) onCommit(clean); };
  const r = useContext(Words)!.restored, [families, setFamilies] = useState<string[]>(), [open, setOpen] = useState(false);
  const [query, search] = useState(""), [problem, tell] = useState(""), [asking, ask] = useState(false);
  const browse = async (): Promise<void> => {
    tell(""); search("");
    if (open || families) return setOpen(!open);
    ask(true);
    const result = await queryInstalledFonts();
    ask(false);
    if (result.status === "unavailable") return tell(r.fontFailed);
    setFamilies(result.families); setOpen(true);
  };
  const choose = (name: string): void => {
    if (fixed && !isMonospaceFamily(name)) return tell(r.fixed);
    const family = JSON.stringify(name);
    tell(""); setDraft(family); onCommit(family); setOpen(false);
  };
  return <div className="flex min-w-0 flex-1 basis-52 flex-col gap-2 sheet:basis-full">
    <div className="flex min-w-0 justify-end gap-2">
    <input className={`${INPUT} max-w-60 flex-1 basis-32 sheet:max-w-none`} value={draft} placeholder={placeholder} aria-label={label} spellCheck={false} autoCapitalize="off" autoCorrect="off" onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === "Escape" && draft !== value && !e.nativeEvent.isComposing) { e.stopPropagation(); setDraft(value); } if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); commit(); } }} />
      {canListInstalledFonts() && <button type="button" {...use("settings_font_browse")} className={BTN} aria-expanded={open} aria-label={`${label} · ${r.browse}`} disabled={asking} onClick={() => void browse()}>{r.browse}</button>}
    </div>
    {problem && <p role="status" className="text-xs text-notice">{problem}</p>}
    {open && families && <div onKeyDown={(e) => { if (e.key === "Escape" && !e.nativeEvent.isComposing) { e.stopPropagation(); setOpen(false); } }}>
      <input type="search" {...use("settings_font_search")} className={`${INPUT} w-full`} aria-label={r.fontSearch} placeholder={r.fontSearch} value={query} onChange={(e) => search(e.target.value)} />
      <div className="mt-1 max-h-48 overflow-y-auto overscroll-contain">
        {filterFamilies(families, query).map((name) => <button key={name} type="button" {...use("settings_font_pick")} className="block min-h-9 w-full truncate rounded-md px-2 text-left hover:bg-hover touch:min-h-11" style={{ fontFamily: JSON.stringify(name) }} onClick={() => choose(name)}>{name}</button>)}
      </div>
    </div>}
  </div>;
}
export const Badge = ({ tone = "neutral", children }: { tone?: "neutral" | "accent" | "done" | "warn" | undefined; children: ReactNode }) => (
  <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-2xs font-medium ${tone === "accent" ? "bg-accent-soft text-accent" : tone === "done" ? "bg-done-soft text-done" : tone === "warn" ? "bg-notice-soft text-notice" : "bg-key text-dim"}`}>{children}</span>
);

export const AlertBox = ({ message, retryLabel, disabled, onRetry }: { message: string; retryLabel?: string | undefined; disabled?: boolean | undefined; onRetry?: (() => void) | undefined }) => (
  <div role="alert" className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-xs">
    <p className="min-w-0 flex-1 text-blocked wrap-anywhere">{message}</p>
    {onRetry && retryLabel && <button type="button" className={BTN} disabled={disabled} onClick={onRetry}>{retryLabel}</button>}
  </div>
);

/** Resolves a host /api/ endpoint for this PC, a directly reached PC, or a remote PC proxied via /api/machines/:id/. */
export const pcApi = (pc: Pick<PcView, "id" | "address">, sub: string): string => pc.id === null || isReached(pc.address) ? `${pc.address}/api/${sub}` : `/api/machines/${encodeURIComponent(pc.id)}/${sub}`;

export function formatBytes(bytes: number): string {
  const n = Math.max(0, bytes);
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1024 ** 2) return `${Math.max(1, Math.round(n / 1024))} KB`;
  if (n < 1024 ** 3) { const mb = n / 1024 ** 2; return `${mb < 10 ? Math.round(mb * 10) / 10 : Math.round(mb)} MB`; }
  const gb = n / 1024 ** 3; return `${gb < 10 ? Math.round(gb * 10) / 10 : Math.round(gb)} GB`;
}

export function formatCountdown(expiresAt: string, now: number): string | null {
  const ms = Date.parse(expiresAt) - now;
  return !Number.isFinite(ms) || ms <= 0 ? null : `${Math.floor(ms / 60_000)}:${String(Math.floor((ms % 60_000) / 1000)).padStart(2, "0")}`;
}

export async function readError(res: Response, fallback: string): Promise<{ code: string | null; message: string }> {
  try {
    const body = await res.json() as { error?: { code?: unknown; message?: unknown; reason?: unknown } };
    const code = typeof body?.error?.code === "string" ? body.error.code : null;
    const message = typeof body?.error?.reason === "string" && body.error.reason ? body.error.reason : typeof body?.error?.message === "string" && body.error.message ? body.error.message : fallback;
    return { code, message: await inWords(message) };
  } catch { return { code: null, message: fallback }; }
}
