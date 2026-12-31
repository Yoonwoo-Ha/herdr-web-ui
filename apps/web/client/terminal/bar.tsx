import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, ClipboardPaste, CornerDownLeft, Delete, Eraser, History, Keyboard, KeyboardOff, Lock, Move, Paperclip, TextCursorInput, TextQuote, Trash2 } from "lucide-react";
import { type MouseEvent, type PointerEvent, type ReactNode, type RefObject, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { clearSentHistory, createKeyRepeat, isRepeatableKeyBarItem, type KeyBarItem, keyBarItemId, keyBarItemLabel, sentHistory, type StickyModifiers, subscribeSentHistory } from "../../../../packages/terminal/index.ts";
import { useBack } from "../back.ts";
import { chatSettings as settings } from "../chat/settings.ts";
import { settingsVersion, subscribeSettings } from "../settings.ts";
import { type Use, use } from "../used.ts";
import { t } from "./words.ts";
import type { Shown, TerminalBox } from "./box.ts";
import { keepKeyboard, useKeyboardUp } from "./keyboard.ts";
import { KeysRow } from "./keys-row.tsx";
import { barLook, keyLook, terminalSettings } from "./settings.ts";

/** The keys and their looks as they are chosen now, which may change while the terminal is open. Send, as the last one, stays under the thumb while the others are swiped past it. */
function useChosen() {
  useSyncExternalStore(subscribeSettings, settingsVersion);
  const { floats, attaches } = terminalSettings, bar = terminalSettings.bar.filter((item) => attaches || item.type !== "control" || item.control !== "attach"), last = bar.at(-1);
  return last?.type === "control" && last.control === "send" ? { floats, row: bar.slice(0, -1), last } : { floats, row: bar, last: null };
}

const ICONS: Readonly<Record<string, ReactNode>> = {
  ArrowUp: <ChevronUp size={18} />, ArrowDown: <ChevronDown size={18} />, ArrowLeft: <ChevronLeft size={18} />, ArrowRight: <ChevronRight size={18} />,
};
const CTRL = { ctrl: true, alt: false, shift: false };
/** Keys with a name that type a letter all the same. */
const LETTERS: ReadonlySet<string> = new Set(["pipe", "tilde", "slash"]);

/** One somebody made, as every text and every row of keys is: a letter, or a key with what it holds. */
const isOwn = ({ key, modifiers }: Extract<KeyBarItem, { type: "key" }>): boolean => modifiers !== undefined || key.length === 1;

/** A key leaves the focus, and with it the keyboard, where they are. */
const stay = (event: MouseEvent | PointerEvent): void => event.preventDefault();

const KEY = "relative inline-flex min-w-11 flex-none select-none items-center justify-center whitespace-nowrap font-mono text-sm text-text aria-pressed:bg-accent-soft aria-pressed:font-semibold aria-pressed:text-strong disabled:text-dim";

/** `again`: held down it is pressed again and again, as on a keyboard, and `ended` once it is let go of. */
function Key({ name, label, act, again, ended, pressed, uses, className = keyLook(terminalSettings.floats), children }: { name: string; label?: string | undefined; /** What it is counted as. */ uses: Use; act: () => void; again?: (() => void) | undefined; ended?: (() => void) | undefined; pressed?: boolean; className?: string; children: ReactNode }) {
  const now = useRef({ again, ended });
  now.current = { again, ended };
  const repeat = useRef<ReturnType<typeof createKeyRepeat> | null>(null), away = useRef(false);
  if (again) repeat.current ??= createKeyRepeat(() => now.current.again?.());
  const cancel = (): void => { if (repeat.current?.cancel()) now.current.ended?.(); };
  const release = (): void => { if (repeat.current?.release()) now.current.ended?.(); };
  useLayoutEffect(() => {
    if (!repeat.current) return;
    // nobody hears of a finger that is lifted elsewhere
    addEventListener("blur", cancel);
    document.addEventListener("visibilitychange", cancel);
    return () => {
      removeEventListener("blur", cancel);
      document.removeEventListener("visibilitychange", cancel);
      cancel();
    };
  }, []);
  return (
    <button type="button" className={`${KEY} ${className}`} {...use(uses)} data-key={name} aria-label={label} title={label} aria-pressed={pressed} tabIndex={-1}
      onPointerDown={(event) => {
        stay(event);
        if (event.pointerType === "touch") { keepKeyboard(event.pointerId); if (terminalSettings.haptics) navigator.vibrate?.(8); }
        away.current = false;
        if (event.button === 0) repeat.current?.press(event.clientX, event.clientY);
      }}
      // drawn aside it was not meant
      onPointerMove={(event) => { away.current ||= repeat.current?.move(event.clientX, event.clientY) ?? false; }}
      onPointerUp={release} onPointerCancel={cancel} onPointerLeave={release} onLostPointerCapture={release}
      onMouseDown={stay} onContextMenu={stay}
      onClick={() => { if ((repeat.current?.takeClick() ?? true) && !away.current) act(); }}>
      {children}
    </button>
  );
}

export interface BarDoes {
  /** The line that is typed whole is open: it has its own Send. */
  line: boolean;
  /** Sends what stands in the field for a password, while there is one: Enter is for that then, and no text is. */
  answer: (() => void) | null;
  toLine: () => void;
  paste: () => void;
  attach: () => void;
  /** Puts words into the line, which it opens for that. */
  toWrite: (text: string) => void;
  keyboard: () => void;
}

/** With the keyboard up the bar stands on that, and not in the corners of the screen. Nor does it on a wide one, which has a line at its foot. */
const shell = (up: boolean, floats: boolean): string => `${barLook(floats)} ${floats ? `mb-2 ${up ? "" : "max-wide:mb-[max(.5rem,env(safe-area-inset-bottom,0px))]"}` : `pb-1.5 ${up ? "" : "max-wide:pb-[max(.375rem,env(safe-area-inset-bottom,0px))]"}`}`;

/** Its place before there is a terminal, which so has its size from the start. */
export function NoKeys({ line }: { line: boolean }) {
  const { floats, last } = useChosen();
  return <div className={shell(useKeyboardUp(), floats)}><i className={floats || (last && !line) ? "h-11" : "h-9"} /></div>;
}

/** The keys a phone's keyboard has not, those the person has chosen, in their order. */
export function KeyBar({ box, shown, pc, does }: { box: TerminalBox; shown: Shown; pc: string; does: BarDoes }) {
  const up = useKeyboardUp(), { floats, row, last } = useChosen();
  const [open, setOpen] = useState<"arrows" | "replies" | "history" | null>(null);
  const close = (): void => setOpen(null);
  useBack(close, open !== null);
  // no higher than what lies over the bar: a phone on its side with the keyboard up has little of that
  const whole = useRef<HTMLDivElement>(null), [most, setMost] = useState(0);
  useLayoutEffect(() => { if (open) setMost(Math.min(innerHeight * 0.45, whole.current!.getBoundingClientRect().top - whole.current!.closest("section")!.getBoundingClientRect().top - 8)); }, [open, up]);
  const panel = useRef<HTMLDivElement>(null);
  // from one panel to the next it goes at once, and with one that grows, as by what another tab has sent
  useLayoutEffect(() => {
    box.view.lift(panel.current);
    if (!panel.current) return;
    const size = new ResizeObserver(() => box.view.lift(panel.current));
    size.observe(panel.current);
    return () => size.disconnect();
  }, [box, open]);
  useLayoutEffect(() => () => box.view.lift(null), [box]);
  useEffect(() => {
    if (!open) return;
    // before the terminal takes it for its program
    const escape = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      close();
    };
    addEventListener("keydown", escape, true);
    return () => removeEventListener("keydown", escape, true);
  }, [open]);

  const enter = (): void => does.answer ? does.answer() : box.press("Enter");
  /** No text is an answer to a question for a password. */
  const say = (act: () => void) => (): void => does.answer ? box.note(t.asksSecret) : act();
  /** Nor is a letter, which belongs into the field with the rest of it. */
  const press = (...steps: readonly { key: string; modifiers?: StickyModifiers | undefined }[]): void => {
    if (does.answer && steps.some(({ key, modifiers: { ctrl, alt } = box.shown().latch.held }) => (key.length === 1 || LETTERS.has(key)) && !ctrl && !alt)) return box.note(t.asksSecret);
    for (const { key, modifiers } of steps) box.press(key, modifiers);
  };
  /** Held down, a key has with each step what was held for it. */
  const again = (item: Extract<KeyBarItem, { type: "key" }>): Partial<Parameters<typeof Key>[0]> =>
    isRepeatableKeyBarItem(item) ? { again: () => box.press(item.key, item.modifiers ?? box.shown().latch.held), ended: () => { if (!item.modifiers) box.pressed(); } } : {};
  const key = (item: KeyBarItem): ReactNode => {
    const id = keyBarItemId(item), named = "label" in item && item.label !== undefined;
    const cap = named ? <span className="max-w-36 truncate px-1">{item.label}</span> : null;
    switch (item.type) {
      case "key": return <Key key={id} name={id} uses={isOwn(item) ? "key_bar_own_key" : `bar_${item.key}` as Use} label={named || t.keys[item.key] ? t.pressKey(item.modifiers ? keyBarItemLabel({ type: "key", key: item.key, modifiers: item.modifiers }) : t.keys[item.key] ?? item.key) : undefined}
        act={() => { if (item.key === "Enter" && !item.modifiers) enter(); else press(item); }} {...again(item)}>{cap ?? (item.modifiers ? null : ICONS[item.key]) ?? keyBarItemLabel(item)}</Key>;
      case "modifier": {
        const { modifier } = item, held = shown.latch.held[modifier], locked = shown.latch.locked[modifier], name = { ctrl: "Ctrl", alt: "Alt", shift: "Shift" }[modifier];
        return <Key key={id} name={id} uses={`bar_${modifier}`} label={locked ? t.keyLocked(name) : name} pressed={held} act={() => box.hold(modifier)}>{name}{locked && <Lock size={8} className="absolute bottom-0.5 text-accent" />}</Key>;
      }
      case "steps": return <Key key={id} name={id} uses="key_bar_own_key" label={t.pressKey(keyBarItemLabel({ type: "steps", steps: item.steps }))} act={() => press(...item.steps)}>{cap ?? keyBarItemLabel(item)}</Key>;
      case "text": return <Key key={id} name={id} uses="key_bar_own_key" label={item.enter ? t.sendText(item.text) : t.typeText(item.text)} act={say(() => { if (item.enter) box.view.send(item.text); else if (does.line) does.toWrite(item.text); else box.view.type(item.text); })}>{cap ?? <span className="max-w-36 truncate px-1">{keyBarItemLabel(item)}</span>}</Key>;
      case "panel": {
        const [icon, label] = { arrows: [<Move size={18} />, t.arrowPad] as const, replies: [<TextQuote size={18} />, t.replies] as const, history: [<History size={18} />, t.sentBefore] as const }[item.panel];
        return <Key key={id} name={id} uses={`bar_${item.panel}`} label={label} pressed={open === item.panel} act={() => setOpen(open === item.panel ? null : item.panel)}>{icon}</Key>;
      }
      case "control": switch (item.control) {
        case "direct": return <Key key={id} uses="bar_line" name={id} label={t.inputLine} pressed={does.line} act={does.toLine}><TextCursorInput size={18} /></Key>;
        case "paste": return <Key key={id} uses="bar_paste" name={id} label={t.paste} act={does.paste}><ClipboardPaste size={18} /></Key>;
        case "attach": return <Key key={id} name={id} uses="terminal_attach" label={t.attach} act={does.attach}><Paperclip size={18} /></Key>;
        case "send": return !does.line && <Key key={id} uses="bar_send" name={id} label={t.enterKey} className="group h-11" act={enter}><i className="grid size-8 place-items-center rounded-full bg-primary text-on-primary group-active:opacity-80"><CornerDownLeft size={16} /></i></Key>;
      }
    }
  };
  const pad = (name: string, label: string, icon: ReactNode, act = () => box.press(name)): ReactNode =>
    <Key uses="bar_pad" name={`pad:${name}`} label={label} act={act} {...again({ type: "key", key: name })} className="h-13.5 rounded-md border border-hair bg-panel active:border-accent active:bg-hover">{icon}</Key>;

  return (
    <div ref={whole} className={shell(up, floats)} role="group" aria-label={t.terminalKeys}>
      {/* a tap beside an open panel closes it, and does nothing more */}
      {open && <div className="fixed inset-0 z-10" onPointerDown={stay} onMouseDown={stay} onClick={close} />}
      {open === "arrows" && <div ref={panel} style={{ maxHeight: most }} className="absolute z-20 right-0 bottom-full mb-1 grid overflow-y-auto overscroll-contain grid-cols-[repeat(3,3.4375rem)] gap-1 rounded-lg border border-hair-strong bg-raised p-1 shadow-menu" role="group" aria-label={t.arrowPad}>
        {pad("Backspace", t.keys["Backspace"]!, <Delete size={18} />)}{pad("ArrowUp", t.keys["ArrowUp"]!, ICONS["ArrowUp"])}{pad("clear", t.clearLine, <Eraser size={18} />, () => box.press("u", CTRL))}
        {pad("ArrowLeft", t.keys["ArrowLeft"]!, ICONS["ArrowLeft"])}{pad("Enter", t.enterKey, <CornerDownLeft size={18} />, enter)}{pad("ArrowRight", t.keys["ArrowRight"]!, ICONS["ArrowRight"])}
        {pad("ctrl-c", "Ctrl+C", "^C")}{pad("ArrowDown", t.keys["ArrowDown"]!, ICONS["ArrowDown"])}
      </div>}
      {open === "replies" && <Lines uses="bar_reply" panel={panel} label={t.replies} none={t.noReplies} most={most} lines={settings.quickReplies ?? t.quickReplies} act={(text) => { close(); say(() => box.view.send(text))(); }} />}
      {open === "history" && <SentBefore panel={panel} pc={pc} most={most} close={close} act={(text) => { close(); say(() => does.toWrite(text))(); }} />}
      <Key uses="bar_keyboard" name="keyboard" label={up ? t.hideKeyboard : t.showKeyboard} act={does.keyboard}>{up ? <KeyboardOff size={18} /> : <Keyboard size={18} />}</Key>
      <KeysRow floats={floats} count={row.length}>{row.map(key)}</KeysRow>
      {last && key(last)}
    </div>
  );
}

function Lines({ uses, panel, label, none, most, lines, act, children }: { uses: Use; panel: RefObject<HTMLDivElement | null>; label: string; none: string; most: number; lines: readonly string[]; act: (line: string) => void; children?: ReactNode }) {
  return (
    <div ref={panel} style={{ maxHeight: most }} className="absolute z-20 right-0 bottom-full mb-1 flex w-[min(22rem,100%)] flex-col overflow-y-auto overscroll-contain rounded-lg border border-hair-strong bg-raised p-1 shadow-menu" role="group" aria-label={label}>
      {lines.length === 0 ? <p className="p-2 text-sm text-dim">{none}</p> : lines.map((line, i) => <button key={i} type="button" {...use(uses)} className="min-h-11 flex-none rounded-md px-3 py-2 text-left text-sm active:bg-hover" onPointerDown={stay} onMouseDown={stay} onClick={() => act(line)}>{line}</button>)}
      {children}
    </div>
  );
}

function SentBefore({ panel, pc, most, act, close }: { panel: RefObject<HTMLDivElement | null>; pc: string; most: number; act: (line: string) => void; close: () => void }) {
  const lines = useSyncExternalStore(subscribeSentHistory, () => sentHistory(pc));
  return <Lines uses="sent_message_pick" panel={panel} label={t.sentBefore} none={t.nothingSent} most={most} lines={lines} act={act}>
    {lines.length > 0 && <button type="button" {...use("bar_clear_history")} className="flex min-h-11 flex-none items-center gap-2 rounded-md border-t border-line px-3 text-sm text-dim active:bg-hover" onPointerDown={stay} onMouseDown={stay} onClick={() => { clearSentHistory(pc); close(); }}><Trash2 size={16} />{t.clearSent}</button>}
  </Lines>;
}
