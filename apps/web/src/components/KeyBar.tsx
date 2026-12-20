import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type MouseEvent, type PointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { BookOpen, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, ClipboardPaste, CornerDownLeft, Delete, Ellipsis, Eraser, History, Keyboard, KeyboardOff, Lock, Move, Paperclip, TextCursorInput, TextQuote, Trash2, type LucideIcon } from "lucide-react";

import "./KeyBar.css";

import { cn } from "./ui/cn.ts";
import { MENU_SEPARATOR_CLS, menuItemClasses } from "./ui/menuClasses.ts";
import type { KeyBarKey, StickyModifiers } from "../lib/keys.ts";
import { CLEAR_LINE_KEY, KEY_BAR_SHOWN_QUERY, keyBarItemId, keyBarItemLabel, keyBarStepItems, type KeyBarControl, type KeyBarItem, type KeyBarKeyItem, type KeyBarPanel, type KeyBarTextItem } from "../lib/keyBar.ts";
import { createKeyRepeat, isRepeatableKeyBarItem, type KeyRepeat } from "../lib/keyRepeat.ts";
import { keyboardUp } from "../lib/keyboard.ts";
import { keyboardControl } from "../lib/keyboardControl.ts";
import { useT } from "../lib/i18n.ts";
import { useMediaQuery } from "../lib/useMediaQuery.ts";

export type { KeyBarKey };

export interface KeyBarProps {
  disabled?: boolean;
  holdScope?: string;
  onKey: (item: KeyBarKeyItem, repeat: boolean) => void;
  onKeyHoldEnd?: () => void;
  modifiers: StickyModifiers;
  lockedModifiers?: StickyModifiers;
  onToggleModifier: (modifier: keyof StickyModifiers) => void;
  /** the keys in their order; the Input line switch, Paste and Attach files among them show only where their handler is given */
  items: readonly KeyBarItem[];
  directTyping?: boolean;
  onToggleDirect?: () => void;
  directDisabled?: boolean;
  /** on a touch screen: pastes the clipboard, from this tap, into the input line when it is open, else into the terminal */
  onPaste?: () => void;
  pasteDisabled?: boolean;
  onRead?: () => void;
  onToggleKeyboard?: () => void;
  keyboardOwner?: string;
  keyboardDisabled?: boolean;
  keyboardRefused?: boolean;
  onAttach?: () => ((files: File[]) => void) | null;
  /** the saved quick replies the bar's Quick replies key offers; a tap sends one as a line */
  replies?: readonly string[];
  onReply?: (reply: string) => void;
  /** what was sent to this PC's terminals before, newest first, for the History key; a tap puts one back in the input line */
  history?: readonly string[];
  onRecall?: (line: string) => void;
  onClearHistory?: () => void;
  /** a text key of the person's own: its text typed in, and Enter after it when it says so */
  onText?: (item: KeyBarTextItem) => void;
  /** a short vibration on each key's touch, where the device has one (Android) */
  haptics?: boolean;
  /** the Lean layout's bar, or a Custom bar drawn in its style: a rounded row floating over the keyboard */
  floating?: boolean;
  /** the mic, pinned beside the Send key at the right end; absent where dictation is off */
  mic?: ReactNode;
  /** sends Enter while typing goes straight to the terminal; absent while the input line has its own Send */
  onSend?: () => void;
  /** when true (default), a Send key placed at the end of `items` pins to the right end outside the scroller; the editor sets this false so Send can be picked and dragged inside the row */
  pinTrailingSend?: boolean;
  /** the pane is the one in front: a panel of a pane switched away from closes, so it cannot send there */
  active?: boolean;
  /** the top of the panel open over the bar (the arrow pad, Quick replies, History), null with none: the grid keeps its cursor's row above it */
  onPanelTop?: (top: number | null) => void;
}

const HapticsContext = createContext(false);
const KEY_HAPTIC_MS = 8;

/**
 * Cancelling pointerdown AND mousedown keeps focus, and with it the soft
 * keyboard, on xterm's textarea; the click still fires.
 */
function keepFocus(event: PointerEvent<HTMLButtonElement> | MouseEvent<HTMLButtonElement>): void {
  event.preventDefault();
}

/**
 * Android's Back puts the soft keyboard away but leaves the field focused, and Chrome raises the
 * keyboard again on any tap while a text field has the focus, a key's tap too (#3274). For the touch
 * of a key that leaves the focus where it is (a key, a modifier, a panel key) while the keyboard is
 * down, the focused field asks for no keyboard (inputmode=none); it gets its own inputmode back once
 * the tap's click is handled, at the next press anywhere, or when it loses the focus. With the
 * keyboard up nothing is touched: switching a focused field to inputmode=none makes Android's IME
 * hide the keyboard that is showing.
 */
let keyboardHold: (() => void) | null = null;
function releaseKeyboardHold(): void {
  const release = keyboardHold;
  keyboardHold = null;
  release?.();
}
function holdKeyboardForTap(): void {
  releaseKeyboardHold();
  if (keyboardUp()) return;
  const field = document.activeElement;
  if (!(field instanceof HTMLElement) || !(field.matches("textarea, input") || field.isContentEditable)) return;
  const previous = field.getAttribute("inputmode");
  if (previous === "none") return;
  field.setAttribute("inputmode", "none");
  keyboardHold = (): void => {
    document.removeEventListener("pointerdown", releaseKeyboardHold, true);
    field.removeEventListener("blur", releaseKeyboardHold);
    if (field.getAttribute("inputmode") !== "none") return;
    if (previous === null) field.removeAttribute("inputmode");
    else field.setAttribute("inputmode", previous);
  };
  // added while this press is dispatched, past the document's capture phase: the next press ends it
  document.addEventListener("pointerdown", releaseKeyboardHold, true);
  field.addEventListener("blur", releaseKeyboardHold);
}

interface KeyProps {
  disabled?: boolean | undefined;
  /**
   * live, so a press still keeps the focus where it is, but doing nothing (aria-disabled): a
   * disabled button would let the press move the focus, and end the composition it was guarding
   */
  refused?: boolean | undefined;
  command?: boolean;
  holdsKeyboard?: boolean;
  dataKey: string;
  label?: string | undefined;
  pressed?: boolean;
  latch?: "once" | "locked" | undefined;
  expanded?: boolean;
  floating?: boolean;
  className?: string | undefined;
  onPress: (repeat: boolean) => void;
  onHoldEnd?: (() => void) | undefined;
  repeatable?: boolean;
  holdScope?: string | undefined;
  children: ReactNode;
}

const KEY_LABEL_CLASS = "key-label max-w-[9rem] overflow-hidden text-ellipsis";
const KEY_BASE_CLASS =
  "key focus-visible:outline-offset-[calc(var(--ring-offset)*-1)] disabled:text-text-dim disabled:cursor-default aria-disabled:text-text-dim aria-disabled:cursor-default [&:active:not([aria-disabled=true])]:opacity-100 [&:active:not([aria-disabled=true])]:border-accent [&:active:not([aria-disabled=true])]:text-text-strong [&:active:not([aria-disabled=true])]:[font-weight:var(--fw-selected,var(--fw-semibold))]";
const KEY_ARMED_BASE_CLASS =
  "border-accent text-text-strong [font-weight:var(--fw-selected,var(--fw-semibold))] forced-colors:[outline:var(--hairline)_solid_Highlight] forced-colors:[outline-offset:calc(-2*var(--hairline))]";
const KEY_ROW_BASE_CLASS =
  "key-bar-row [--keybar-fade:var(--space-6)] [--keybar-fade-start:0px] [--keybar-fade-end:0px] flex flex-auto items-center min-w-0 overflow-x-auto overflow-y-hidden overscroll-x-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden touch-pan-x data-[overflow-start]:[--keybar-fade-start:var(--keybar-fade)] data-[overflow-end]:[--keybar-fade-end:var(--keybar-fade)] [&:is([data-overflow-start],[data-overflow-end])]:[mask-image:linear-gradient(to_right,transparent,currentColor_var(--keybar-fade-start),currentColor_calc(100%-var(--keybar-fade-end)),transparent)]";

function Key({ dataKey, label, pressed, latch, expanded, floating = false, className, onPress, onHoldEnd, children, disabled, refused, command, holdsKeyboard, repeatable, holdScope }: KeyProps) {
  const haptics = useContext(HapticsContext);
  const onPressRef = useRef(onPress);
  onPressRef.current = onPress;
  const onHoldEndRef = useRef(onHoldEnd);
  onHoldEndRef.current = onHoldEnd;
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;
  const pointerRef = useRef({ id: null as number | null, pendingClick: false, cancelClick: false });
  const repeatRef = useRef<KeyRepeat | null>(null);
  if (repeatable && repeatRef.current === null) {
    repeatRef.current = createKeyRepeat(() => {
      if (!disabledRef.current) onPressRef.current(true);
    });
  }

  const cancelHold = useCallback(() => {
    const pointer = pointerRef.current;
    if (pointer.pendingClick) pointer.cancelClick = true;
    pointer.id = null;
    if (repeatRef.current?.cancel()) onHoldEndRef.current?.();
  }, []);

  useLayoutEffect(() => {
    if (!repeatable || disabled) {
      cancelHold();
      return;
    }
    const onVisibilityChange = (): void => {
      if (document.hidden) cancelHold();
    };
    window.addEventListener("blur", cancelHold);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      cancelHold();
      window.removeEventListener("blur", cancelHold);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [cancelHold, disabled, holdScope, repeatable]);

  const cancelPointer = (event: PointerEvent<HTMLButtonElement>): void => {
    if (pointerRef.current.id === event.pointerId) cancelHold();
  };
  const sendKey = dataKey === "send";
  const armedLit = pressed && !(floating && dataKey === "keyboard");
  return (
    <button
      type="button"
      disabled={disabled}
      className={cn(
        KEY_BASE_CLASS,
        floating
          ? sendKey
            ? "group/send h-[var(--touch-target)] py-0 rounded-pill [&:not(.is-picked)]:border-transparent [&:not(.is-picked)]:bg-transparent [&:not(.is-picked)]:shadow-none [&:active:not(:disabled)]:border-transparent [&:active:not(:disabled)]:bg-transparent"
            : "h-[var(--touch-target)] py-0 rounded-pill [&:not(.is-picked):not(.is-armed):not(:active)]:border-transparent [&:not(.is-picked):not(.is-armed):not(:active)]:bg-panel [&:not(.is-picked)]:shadow-none [&:active:not([aria-disabled=true])]:bg-accent-tint"
          : sendKey
            ? "group/send [&:not(.is-picked)]:border-transparent [&:not(.is-picked)]:bg-transparent [&:not(.is-picked)]:shadow-none hover-fine:[&:hover:not(.is-picked)]:bg-transparent [&:active:not(:disabled)]:border-transparent [&:active:not(:disabled)]:bg-transparent"
            : "[&:active:not([aria-disabled=true])]:bg-hover",
        dataKey === "paste" && !floating && "mx-[var(--space-1)]",
        pressed && "is-armed",
        armedLit && KEY_ARMED_BASE_CLASS,
        armedLit && (floating || latch === "locked" ? "bg-accent-tint" : "bg-elevated"),
        floating && dataKey === "keyboard" && pressed && "border-transparent bg-panel text-text [font-weight:inherit]",
        latch === "locked" && (armedLit ? "is-locked" : "is-locked bg-accent-tint"),
        refused && "active:bg-transparent active:border-border active:text-text-dim",
        className,
      )}
      data-key={dataKey}
      data-latch={latch}
      aria-label={label}
      aria-pressed={pressed}
      aria-expanded={expanded}
      aria-disabled={refused || undefined}
      title={command ? label : undefined}
      tabIndex={command ? 0 : -1}
      onPointerDown={(event) => {
        keepFocus(event);
        if (event.pointerType === "touch" && haptics && !disabled && !refused) navigator.vibrate?.(KEY_HAPTIC_MS);
        if (event.pointerType === "touch" && holdsKeyboard) holdKeyboardForTap();
        if (!repeatable || disabled || event.button !== 0 || !event.isPrimary || pointerRef.current.id !== null) return;
        const pointer = pointerRef.current;
        pointer.id = event.pointerId;
        pointer.pendingClick = true;
        pointer.cancelClick = false;
        repeatRef.current?.press(event.clientX, event.clientY);
        // Capture keeps release/move visible outside the key; browser panning can still cancel it.
        try { event.currentTarget.setPointerCapture(event.pointerId); } catch {}
      }}
      onPointerMove={repeatable ? (event) => {
        if (pointerRef.current.id !== event.pointerId) return;
        if (repeatRef.current?.move(event.clientX, event.clientY)) pointerRef.current.cancelClick = true;
      } : undefined}
      onPointerUp={repeatable ? (event) => {
        if (pointerRef.current.id !== event.pointerId) return;
        if (repeatRef.current?.release()) onHoldEndRef.current?.();
        // Ignore the lost capture that follows release, preserving the click gate.
        pointerRef.current.id = null;
      } : undefined}
      onPointerCancel={(event) => {
        // a touch that turned into the row's scroll brings no click
        releaseKeyboardHold();
        if (repeatable) cancelPointer(event);
      }}
      onLostPointerCapture={repeatable ? cancelPointer : undefined}
      onMouseDown={keepFocus}
      onContextMenu={keepFocus}
      onClick={() => {
        // Chrome raises the keyboard right after the tap's click: the field asks for none until then
        if (keyboardHold !== null) window.setTimeout(releaseKeyboardHold, 0);
        if (refused) return;
        if (!repeatable) {
          onPress(false);
          return;
        }
        const pointer = pointerRef.current;
        const allowed = repeatRef.current?.takeClick() ?? true;
        const cancelled = pointer.cancelClick;
        pointer.pendingClick = false;
        pointer.cancelClick = false;
        if (allowed && !cancelled && !disabled) onPress(false);
      }}
    >
      {children}
    </button>
  );
}

export function LineKeysButton({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  const t = useT();
  return <button type="button" className="terminal-input-action terminal-input-keys" aria-label={t("Terminal keys")} title={t("Terminal keys")} aria-pressed={open}
    onPointerDown={keepFocus} onMouseDown={keepFocus} onClick={onToggle}>
    <span className="terminal-input-face"><Ellipsis aria-hidden="true" /></span>
  </button>;
}

type Direction = "up" | "down" | "left" | "right";

const CHEVRON: Record<Direction, LucideIcon> = { up: ChevronUp, down: ChevronDown, left: ChevronLeft, right: ChevronRight };

// 2.1 on lucide's 24-unit box is the 1.75 on 20 units these keys were drawn with
function Chevron({ direction }: { direction: Direction }) {
  const Icon = CHEVRON[direction];
  return <Icon strokeWidth={2.1} aria-hidden="true" />;
}

export const ARROWS: ReadonlyArray<{ key: KeyBarKey; label: string; direction: Direction }> = [
  { key: "ArrowUp", label: "Up", direction: "up" },
  { key: "ArrowDown", label: "Down", direction: "down" },
  { key: "ArrowLeft", label: "Left", direction: "left" },
  { key: "ArrowRight", label: "Right", direction: "right" },
];

export const KEY_SPOKEN_NAMES: ReadonlyArray<{ key: string; label: string }> = [
  { key: "Escape", label: "Escape" },
  { key: "BackTab", label: "Shift Tab" },
  { key: "Backspace", label: "Backspace" },
  { key: "Delete", label: "Delete" },
  { key: "Insert", label: "Insert" },
  { key: "PageUp", label: "Page up" },
  { key: "PageDown", label: "Page down" },
  { key: "ctrl-c", label: "Control C" },
  { key: "ctrl-d", label: "Control D" },
  { key: "ctrl-z", label: "Control Z" },
  { key: "pipe", label: "Pipe" },
  { key: "tilde", label: "Tilde" },
  { key: "slash", label: "Slash" },
  { key: "-", label: "Minus" },
];

const PANEL_GAP_PX = 8;

/**
 * The rest of a press that only closed a panel: its touch, release, mouse events and click reach nothing, so the
 * terminal under it neither starts a touch (a held one would begin a selection) nor gets a click.
 */
function swallowRestOfPress(): void {
  const types = ["touchstart", "pointerup", "pointercancel", "mousedown", "mouseup", "click", "touchend"];
  const stop = (event: Event): void => {
    // a document's touchstart listener is passive: it can only be stopped; a cancelled touchend brings no click
    if (event.type !== "touchstart") event.preventDefault();
    event.stopPropagation();
    if (event.type === "click" || event.type === "pointercancel" || event.type === "touchend") done();
  };
  // a press that brings no click (a long press) ends at the next one
  const done = (): void => {
    for (const type of types) document.removeEventListener(type, stop, true);
    document.removeEventListener("pointerdown", done, true);
  };
  for (const type of types) document.addEventListener(type, stop, true);
  document.addEventListener("pointerdown", done, true);
}

/**
 * A panel the bar's Arrow pad or Quick replies key opens over the bar, beside that key (the arrow pad at the
 * right edge, where it covers the least of a menu or prompt read from the left). It sits in
 * document.body, fixed, because the bar's row scrolls
 * and would clip it. A press anywhere outside it or its key, or Escape, closes it; its own keys keep
 * the focus where it is, as the bar's do, so the keyboard stays as it was.
 */
function KeyPanel({ bar, anchorKey, label, className, dock, onTop, onClose, children }: { bar: HTMLElement; anchorKey: string; label: string; className: string; dock?: "right"; onTop?: ((top: number | null) => void) | undefined; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);
  const anchor = useCallback(() => bar.querySelector<HTMLElement>(`[data-key="${anchorKey}"]`), [bar, anchorKey]);
  useLayoutEffect(() => {
    const panel = ref.current;
    if (!panel) return;
    const measure = (): void => {
      const key = anchor();
      const barBox = bar.getBoundingClientRect();
      const keyBox = key?.getBoundingClientRect() ?? barBox;
      const width = panel.offsetWidth;
      const right = window.innerWidth - width - PANEL_GAP_PX;
      const left = dock === "right" ? Math.max(PANEL_GAP_PX, right) : Math.max(PANEL_GAP_PX, Math.min(keyBox.left + keyBox.width / 2 - width / 2, right));
      // the room above the bar: a short screen (a cover screen with its keyboard up) shrinks the panel
      // into it (KeyBar.css), never over the bar and the key that closes it
      panel.style.setProperty("--key-panel-room", `${Math.max(0, barBox.top - 2 * PANEL_GAP_PX)}px`);
      const top = Math.max(PANEL_GAP_PX, barBox.top - panel.offsetHeight - PANEL_GAP_PX);
      setPlace({ left, top });
      onTop?.(top);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(panel);
    observer.observe(bar);
    window.addEventListener("resize", measure);
    window.visualViewport?.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
      window.visualViewport?.removeEventListener("resize", measure);
      onTop?.(null);
    };
  }, [anchor, bar, dock, onTop]);
  // opened from a keyboard (its launcher had the focus), the panel takes the focus, and gives it back
  useEffect(() => {
    const launcher = anchor();
    // a tap keeps the focus in the terminal (keepFocus), so only a keyboard leaves it on the launcher
    if (launcher === null || document.activeElement !== launcher) return;
    ref.current?.querySelector<HTMLElement>("button:not(:disabled)")?.focus();
    return () => { if (launcher.isConnected) launcher.focus(); };
  }, [anchor]);
  useEffect(() => {
    const onPointerDown = (event: globalThis.PointerEvent): void => {
      const target = event.target;
      if (target instanceof Node && (ref.current?.contains(target) || anchor()?.contains(target))) return;
      // a press on the grid only closes the panel: the grid moves back down as it closes (PaneTerminal), so the
      // press, its release and its click would land on another row than the one under the finger
      if (target instanceof Element && target.closest(".xterm, .terminal-fold") !== null) {
        event.preventDefault();
        event.stopPropagation();
        swallowRestOfPress();
      }
      onClose();
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" || event.isComposing) return;
      // the Escape that closes the panel is the panel's: it never reaches the terminal under it
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [anchor, onClose]);
  return createPortal(
    <div ref={ref} className={cn("key-panel fixed z-[var(--z-popover)] p-[var(--space-1)] bg-surface-overlay border [border-width:var(--hairline)] border-border-hairline-active rounded-lg shadow-menu", className)} role="group" aria-label={label}
      style={place === null ? { visibility: "hidden" } : { left: place.left, top: place.top }}>
      {children}
    </div>,
    document.body,
  );
}

function PanelMenuItem({ dataKey, label, disabled, className, onPress, children }: {
  dataKey: string; label: string; disabled?: boolean | undefined; className?: string | undefined; onPress: () => void; children: ReactNode;
}) {
  const haptics = useContext(HapticsContext);
  return (
    <button
      type="button"
      disabled={disabled}
      data-key={dataKey}
      aria-label={label}
      title={label}
      className={menuItemClasses(
        cn("w-full min-h-[var(--touch-target)] touch-manipulation focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[var(--ring-inset-offset)] disabled:opacity-55 disabled:cursor-default", className),
        { minHeight: "custom" },
      )}
      onPointerDown={(event) => {
        keepFocus(event);
        if (event.pointerType === "touch" && haptics && !disabled) navigator.vibrate?.(KEY_HAPTIC_MS);
      }}
      onMouseDown={keepFocus}
      onContextMenu={keepFocus}
      onClick={() => { if (!disabled) onPress(); }}
    >
      {children}
    </button>
  );
}

/**
 * Keys are tabIndex -1 on purpose: they exist for touch, a hardware keyboard already has all of
 * them. Hence role="group", not toolbar: a toolbar promises arrow-key navigation between items,
 * which these skip.
 */
export function KeyBar({ onKey, onKeyHoldEnd, modifiers, lockedModifiers, onToggleModifier, items, directTyping, onToggleDirect, directDisabled, onPaste, pasteDisabled, onRead, onToggleKeyboard, keyboardOwner = "", keyboardDisabled, keyboardRefused, onAttach, disabled, holdScope, replies = [], onReply, history = [], onRecall, onClearHistory, onText, haptics = false, floating = false, mic, onSend, pinTrailingSend = true, active = true, onPanelTop }: KeyBarProps) {
  const t = useT();
  const [panel, setPanel] = useState<KeyBarPanel | null>(null);
  const closePanel = useCallback(() => setPanel(null), []);
  const keyboardView = useCallback(() => keyboardControl.view(keyboardOwner), [keyboardOwner]);
  const keyboard = useSyncExternalStore(keyboardControl.subscribe, keyboardView, keyboardView);
  const barRef = useRef<HTMLDivElement | null>(null);
  const rowRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const bar = barRef.current;
    if (!bar) return;
    const place = (): void => {
      // measured without the room the class adds, which would otherwise keep itself
      bar.classList.remove("is-at-screen-bottom");
      bar.classList.toggle("is-at-screen-bottom", bar.getBoundingClientRect().bottom >= window.innerHeight - 1);
    };
    place();
    const observer = new ResizeObserver(place);
    for (let node: HTMLElement | null = bar.parentElement; node; node = node.parentElement) observer.observe(node);
    window.addEventListener("resize", place);
    return () => { observer.disconnect(); window.removeEventListener("resize", place); };
    // again when the bar starts or stops floating: React writes the class list anew then, without the class set here
  }, [floating]);
  // a bar a wide window hides (KeyBar.css) shows no panel either
  const barShown = useMediaQuery(KEY_BAR_SHOWN_QUERY);
  const panelShown = panel !== null && barShown && !disabled && active && items.some((item) => item.type === "panel" && item.panel === panel);
  useEffect(() => {
    if (panel !== null && !panelShown) setPanel(null);
  }, [panel, panelShown]);
  const hasDirectToggle = onToggleDirect !== undefined;
  const hasPaste = onPaste !== undefined;
  const hasKeyboardToggle = onToggleKeyboard !== undefined;
  const hasSend = onSend !== undefined;
  const hasAttach = onAttach !== undefined;
  const lastItem = items.at(-1);
  const trailingSendPinned = pinTrailingSend && hasSend && lastItem?.type === "control" && lastItem.control === "send";
  const rowItems = trailingSendPinned ? items.slice(0, -1) : items;
  const picker = useRef<HTMLInputElement | null>(null);
  const attachTo = useRef<((files: File[]) => void) | null>(null);
  useLayoutEffect(() => {
    const row = rowRef.current;
    if (!row) return;
    const first = row.firstElementChild;
    const last = row.lastElementChild;
    if (typeof IntersectionObserver === "function" && first && last) {
      const io = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            const visible = (entry.rootBounds?.width ?? 1) > 0;
            const past = visible && entry.intersectionRatio < 0.99;
            if (entry.target === first) row.toggleAttribute("data-overflow-start", past);
            if (entry.target === last) row.toggleAttribute("data-overflow-end", past);
          }
        },
        { root: row, threshold: 0.99 },
      );
      io.observe(first);
      if (last !== first) io.observe(last);
      return () => io.disconnect();
    }
    let frame = 0;
    // the row scrolls under a finger; the pinned keyboard control, mic and Send key beside it never do
    const measure = (): void => {
      frame = 0;
      const hidden = row.scrollWidth - row.clientWidth;
      row.toggleAttribute("data-overflow-start", row.scrollLeft >= 1);
      row.toggleAttribute("data-overflow-end", hidden - row.scrollLeft >= 1);
    };
    const schedule = (): void => {
      if (frame === 0) frame = requestAnimationFrame(measure);
    };
    measure();
    row.addEventListener("scroll", schedule, { passive: true });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    observer?.observe(row);
    return () => {
      cancelAnimationFrame(frame);
      row.removeEventListener("scroll", schedule);
      observer?.disconnect();
    };
  }, [items, hasDirectToggle, hasPaste, hasKeyboardToggle, hasSend, pinTrailingSend, hasAttach, floating]);
  const spokenKey = (item: KeyBarKeyItem): string => {
    const spoken = ARROWS.find((candidate) => candidate.key === item.key)?.label ?? KEY_SPOKEN_NAMES.find((candidate) => candidate.key === item.key)?.label;
    return spoken === undefined ? keyBarItemLabel({ type: "key", key: item.key }) : t(spoken);
  };
  const rowKeyClass = floating ? "flex-[1_0_var(--touch-target)] px-0" : undefined;
  const rowLabelKeyClass = floating ? "flex-[1_0_var(--touch-target)] px-[var(--space-2)]" : undefined;
  const pinnedKeyClass = floating ? "flex-none w-[var(--touch-target)] px-0" : undefined;
  const renderKey = (item: KeyBarKeyItem) => {
    const arrow = ARROWS.find((candidate) => candidate.key === item.key);
    const spoken = spokenKey(item);
    const label = item.modifiers !== undefined
      ? t("Press {key}", { key: [item.modifiers.ctrl && "Ctrl", item.modifiers.alt && "Alt", item.modifiers.shift && "Shift", spoken].filter(Boolean).join("+") })
      : spoken === keyBarItemLabel(item) ? undefined : spoken;
    const named = item.label === undefined ? label : `${item.label}, ${label ?? spoken}`;
    return <Key key={keyBarItemId(item)} disabled={disabled} holdsKeyboard floating={floating} className={item.label !== undefined ? rowLabelKeyClass : rowKeyClass} dataKey={item.modifiers === undefined && item.label === undefined ? item.key : keyBarItemId(item)} label={named} onPress={(repeat) => onKey(item, repeat)}
      onHoldEnd={item.modifiers === undefined ? onKeyHoldEnd : undefined} repeatable={isRepeatableKeyBarItem(item)} holdScope={holdScope}>
      {item.label !== undefined ? <span className={KEY_LABEL_CLASS}>{item.label}</span>
        : arrow && item.modifiers === undefined ? <Chevron direction={arrow.direction} /> : keyBarItemLabel(item)}
    </Key>;
  };
  const renderText = (item: KeyBarTextItem) =>
    <Key key={keyBarItemId(item)} disabled={disabled || onText === undefined} holdsKeyboard floating={floating} className={rowLabelKeyClass} dataKey={keyBarItemId(item)}
      label={[item.label, item.enter ? t("Send {text}", { text: item.text }) : t("Type {text}", { text: item.text })].filter(Boolean).join(", ")} onPress={() => onText?.(item)}>
      <span className={KEY_LABEL_CLASS}>{keyBarItemLabel(item)}</span>
    </Key>;
  const renderModifier = (modifier: keyof StickyModifiers) => {
    const cap = { ctrl: "Ctrl", alt: "Alt", shift: "Shift" }[modifier];
    const dataKey = { ctrl: "Control", alt: "Alt", shift: "Shift" }[modifier];
    const latch = !modifiers[modifier] ? undefined : lockedModifiers?.[modifier] ? "locked" : "once";
    const name = modifier === "ctrl" ? t("Control") : cap;
    const label = latch === "locked" ? t("{key}, locked", { key: name }) : modifier === "ctrl" ? name : undefined;
    // one tap holds it for the next key only (lit), a second locks it until tapped again (a lock on its cap)
    return <Key key={`modifier:${modifier}`} disabled={disabled} holdsKeyboard floating={floating} className={rowKeyClass} dataKey={dataKey} label={label} pressed={modifiers[modifier]} latch={latch} onPress={() => onToggleModifier(modifier)}>
      {cap}{latch === "locked" && <Lock className="key-lock absolute bottom-[var(--hairline)] left-1/2 w-[var(--space-2)] h-[var(--space-2)] text-accent -translate-x-1/2" aria-hidden="true" />}
    </Key>;
  };
  const renderPanelKey = (which: KeyBarPanel) => {
    const id = keyBarItemId({ type: "panel", panel: which });
    return <Key key={id} disabled={disabled} command holdsKeyboard floating={floating} className={rowKeyClass} dataKey={id} label={which === "arrows" ? t("Arrow pad") : which === "replies" ? t("Quick replies") : t("History")} expanded={panel === which}
      onPress={() => setPanel((open) => open === which ? null : which)}>
      {which === "arrows" ? <Move aria-hidden="true" /> : which === "replies" ? <TextQuote aria-hidden="true" /> : <History aria-hidden="true" />}
    </Key>;
  };
  const renderSteps = (item: Extract<KeyBarItem, { type: "steps" }>) => {
    const keys = keyBarItemLabel({ type: "steps", steps: item.steps });
    return <Key key={keyBarItemId(item)} disabled={disabled} holdsKeyboard floating={floating} className={item.label !== undefined ? rowLabelKeyClass : rowKeyClass} dataKey={keyBarItemId(item)} label={item.label === undefined ? t("Press {key}", { key: keys }) : `${item.label}, ${t("Press {key}", { key: keys })}`}
      onPress={() => { for (const step of keyBarStepItems(item.steps)) onKey(step, false); }}>
      {item.label === undefined ? keys : <span className={KEY_LABEL_CLASS}>{item.label}</span>}
    </Key>;
  };
  const padKey = (item: KeyBarKeyItem, label: string, face: ReactNode, extraClass?: string) =>
    <Key key={keyBarItemId(item)} disabled={disabled} command holdsKeyboard className={cn("h-auto", extraClass)} dataKey={item.modifiers === undefined ? item.key : "clear-line"} label={label}
      onPress={(repeat) => onKey(item, repeat)} onHoldEnd={item.modifiers === undefined ? onKeyHoldEnd : undefined} repeatable={isRepeatableKeyBarItem(item)} holdScope={holdScope}>
      {face}
    </Key>;
  const renderSend = (extraClass?: string) => onSend && (
    <Key key={keyBarItemId({ type: "control", control: "send" })} disabled={disabled} command holdsKeyboard floating={floating} className={cn(extraClass, "key-bar-send")} dataKey="send" label={t("Send")} onPress={() => onSend()}>
      <span className="key-bar-send-face inline-flex items-center justify-center w-[var(--space-8)] h-[var(--space-8)] rounded-pill bg-primary text-primary-text transition-colors duration-[var(--dur-fast)] ease-out motion-reduce:transition-none hover-fine:group-hover/send:group-enabled/send:bg-primary-hover group-active/send:group-enabled/send:bg-primary-hover group-disabled/send:bg-hover group-disabled/send:text-text-dim [&_svg]:w-[var(--space-4)] [&_svg]:h-[var(--space-4)]">
        <CornerDownLeft aria-hidden="true" />
      </span>
    </Key>
  );
  // a touch screen's own buttons, each where the bar puts it; Paste is a tap, never a hold (a repeat would read the clipboard again)
  const renderControl = (control: KeyBarControl) => {
    const id = keyBarItemId({ type: "control", control });
    if (control === "direct") return onToggleDirect && (
      <Key key={id} disabled={disabled || directDisabled} command floating={floating} className={rowKeyClass} dataKey="direct" label={t("Input line")} pressed={!directTyping} onPress={onToggleDirect}>
        <TextCursorInput aria-hidden="true" />
      </Key>
    );
    if (control === "paste") return onPaste && (
      <Key key={id} disabled={disabled || pasteDisabled} command floating={floating} className={rowKeyClass} dataKey="paste" label={t("Paste")} onPress={onPaste}>
        <ClipboardPaste aria-hidden="true" />
      </Key>
    );
    if (control === "send") return renderSend(rowKeyClass);
    return onAttach && (
      <Key key={id} disabled={disabled} command floating={floating} className={rowKeyClass} dataKey="attach" label={t("Attach files")} onPress={() => {
        attachTo.current = onAttach();
        if (attachTo.current !== null) picker.current?.click();
      }}>
        <Paperclip aria-hidden="true" />
      </Key>
    );
  };
  const renderItem = (item: KeyBarItem) => item.type === "modifier" ? renderModifier(item.modifier)
    : item.type === "panel" ? renderPanelKey(item.panel)
    : item.type === "control" ? renderControl(item.control)
    : item.type === "steps" ? renderSteps(item)
    : item.type === "text" ? renderText(item)
    : renderKey(item);
  // keyboard control pinned at the left end; mic (and Send while it is the bar's last key) pinned at
  // the right end, outside the row that scrolls: always one thumb away, and the mic's recording pill is never clipped
  const pinnedStart = onToggleKeyboard && <div className={cn("key-bar-pinned key-bar-pinned-start flex flex-none items-center", floating ? "gap-[var(--space-half)]" : "gap-[var(--space-1)]")}>
    <Key disabled={keyboardDisabled} refused={keyboardRefused} command floating={floating} className={pinnedKeyClass} dataKey="keyboard" label={t(keyboard.direction === "hide" ? "Hide keyboard" : "Show keyboard")} pressed={keyboard.direction === "hide"} onPress={onToggleKeyboard}>
      {keyboard.direction === "hide" ? <KeyboardOff aria-hidden="true" /> : <Keyboard aria-hidden="true" />}
    </Key>
  </div>;
  const pinnedEnd = (mic || trailingSendPinned) && <div className={cn("key-bar-pinned key-bar-pinned-end flex flex-none items-center", floating ? "gap-[var(--space-half)] [&_.key-bar-mic]:flex-none [&_.key-bar-mic]:w-[var(--touch-target)]" : "gap-[var(--space-1)]")}>
    {mic}
    {trailingSendPinned && renderSend(pinnedKeyClass)}
  </div>;
  const bar = barRef.current;
  return (
    <HapticsContext.Provider value={haptics}>
    <div
      className={cn(
        "key-bar relative z-[1] [--key-h:calc(var(--keybar-h)-3*var(--space-1))] [--keybar-fade:var(--space-6)] [--keybar-fade-start:0px] [--keybar-fade-end:0px] flex-none items-stretch gap-[var(--space-1)]",
        floating
          ? "is-floating h-auto mx-[var(--space-2)] mt-[var(--space-1)] mb-[var(--space-2)] p-[var(--space-half)] border [border-width:var(--hairline)] border-border-hairline-active rounded-pill bg-surface-overlay shadow-menu [&.is-at-screen-bottom]:h-auto [&.is-at-screen-bottom]:mb-[max(var(--space-2),env(safe-area-inset-bottom,0px))] [&.is-at-screen-bottom]:pb-[var(--space-half)]"
          : "h-[var(--keybar-h)] px-[var(--space-2)] py-0 [border-top:var(--hairline)_solid_var(--border-hairline)] bg-panel [&.is-at-screen-bottom]:h-[calc(var(--keybar-h)+max(0px,env(safe-area-inset-bottom,0px)-var(--space-2)))] [&.is-at-screen-bottom]:pb-[max(0px,calc(env(safe-area-inset-bottom,0px)-var(--space-2)))]",
      )}
      ref={barRef}
      role="group"
      aria-label={t("Terminal keys")}
    >
      {panelShown && bar !== null && panel === "arrows" && <KeyPanel bar={bar} anchorKey="panel:arrows" label={t("Arrow pad")} className="key-panel-arrows grid grid-cols-[repeat(3,calc(1.25*var(--touch-target)))] [grid-auto-rows:clamp(calc(var(--icon-size)+2*var(--space-1)),calc((var(--key-panel-room,100dvh)-2*var(--space-1-5)-2*var(--space-1)-2*var(--hairline))/3),calc(1.25*var(--touch-target)))] gap-[var(--space-1)] max-h-[var(--key-panel-room,100dvh)] overflow-y-auto overscroll-contain" dock="right" onTop={onPanelTop} onClose={closePanel}>
        {padKey({ type: "key", key: "Backspace" }, t("Backspace"), <Delete aria-hidden="true" />)}
        {padKey({ type: "key", key: "ArrowUp" }, t("Up"), <Chevron direction="up" />)}
        {padKey(CLEAR_LINE_KEY, t("Clear line"), <Eraser aria-hidden="true" />)}
        {padKey({ type: "key", key: "ArrowLeft" }, t("Left"), <Chevron direction="left" />)}
        {padKey({ type: "key", key: "Enter" }, t("Enter"), <CornerDownLeft aria-hidden="true" />)}
        {padKey({ type: "key", key: "ArrowRight" }, t("Right"), <Chevron direction="right" />)}
        {padKey({ type: "key", key: "ctrl-c" }, t("Control C"), "^C")}
        {padKey({ type: "key", key: "ArrowDown" }, t("Down"), <Chevron direction="down" />, "col-start-2")}
        {onRead && <Key command holdsKeyboard refused={keyboardRefused || directDisabled} className="h-auto" dataKey="reading" label={t("Reading mode")} onPress={onRead}>
          <BookOpen aria-hidden="true" />
        </Key>}
      </KeyPanel>}
      {panelShown && bar !== null && panel === "replies" && <KeyPanel bar={bar} anchorKey="panel:replies" label={t("Quick replies")} className="key-panel-replies flex flex-col gap-[var(--space-half)] min-w-[min(14rem,calc(100vw-4*var(--space-2)))] max-w-[min(22rem,calc(100vw-4*var(--space-2)))] max-h-[min(45dvh,var(--key-panel-room,45dvh))] overflow-y-auto overscroll-contain" onTop={onPanelTop} onClose={closePanel}>
        {replies.length === 0 || onReply === undefined
          ? <p className="key-panel-empty max-w-[16rem] m-0 p-[var(--space-2)] text-text-dim text-sm">{t("No quick replies yet. Add them in Settings, under Chat.")}</p>
          : replies.map((reply, index) => <PanelMenuItem key={`reply:${index}`} disabled={disabled} className="whitespace-normal [overflow-wrap:anywhere]" dataKey={`reply:${index}`} label={t("Send {reply}", { reply })}
            onPress={() => { setPanel(null); onReply(reply); }}>{reply}</PanelMenuItem>)}
      </KeyPanel>}
      {panelShown && bar !== null && panel === "history" && <KeyPanel bar={bar} anchorKey="panel:history" label={t("History")} className="key-panel-history flex flex-col gap-[var(--space-half)] w-[min(22rem,calc(100vw-4*var(--space-2)))] max-h-[min(45dvh,var(--key-panel-room,45dvh))] overflow-y-auto overscroll-contain" onTop={onPanelTop} onClose={closePanel}>
        {history.length === 0 || onRecall === undefined
          ? <p className="key-panel-empty max-w-[16rem] m-0 p-[var(--space-2)] text-text-dim text-sm">{t("Nothing sent from this device yet. Lines you send to this PC's terminals show here.")}</p>
          : <>
            {history.map((line, index) => <PanelMenuItem key={`history:${index}`} disabled={disabled || (directTyping && directDisabled)} className="font-mono" dataKey={`history:${index}`} label={t("Put {line} in the input line", { line })}
              onPress={() => { setPanel(null); onRecall(line); }}><span className="key-label max-w-full overflow-hidden text-ellipsis">{line}</span></PanelMenuItem>)}
            {onClearHistory && <>
              <div role="separator" className={MENU_SEPARATOR_CLS} />
              <PanelMenuItem className="text-text-dim" dataKey="history-clear" label={t("Clear history")} onPress={() => { setPanel(null); onClearHistory(); }}>
                <Trash2 aria-hidden="true" />{t("Clear history")}
              </PanelMenuItem>
            </>}
          </>}
      </KeyPanel>}
      {pinnedStart}
      <div className={cn(KEY_ROW_BASE_CLASS, floating ? "gap-[var(--space-half)]" : "gap-[var(--space-1)]")} ref={rowRef}>
        {rowItems.map(renderItem)}
      </div>
      {pinnedEnd}
      {onAttach && <input ref={picker} type="file" multiple hidden onChange={(event) => {
        const picked = Array.from(event.currentTarget.files ?? []);
        event.currentTarget.value = "";
        const attach = attachTo.current;
        attachTo.current = null;
        if (picked.length > 0 && attach !== null) attach(picked);
      }} />}
    </div>
    </HapticsContext.Provider>
  );
}
