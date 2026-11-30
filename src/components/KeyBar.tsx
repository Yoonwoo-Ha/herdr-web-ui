import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type MouseEvent, type PointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ClipboardPaste, CornerDownLeft, Delete, Ellipsis, Eraser, Keyboard, KeyboardOff, Move, PanelBottomClose, PanelBottomOpen, Paperclip, TextQuote } from "lucide-react";

import "./KeyBar.css";

import type { KeyBarKey, StickyModifiers } from "../lib/keys.ts";
import { CLEAR_LINE_KEY, keyBarItemId, keyBarItemLabel, keyBarStepItems, type KeyBarItem, type KeyBarKeyItem, type KeyBarPanel } from "../lib/keyBar.ts";
import { createKeyRepeat, isRepeatableKeyBarItem, type KeyRepeat } from "../lib/keyRepeat.ts";
import { keyboardUp } from "../lib/keyboard.ts";
import { keyboardControl } from "../lib/keyboardControl.ts";
import { useT } from "../lib/i18n.ts";

export type { KeyBarKey };

export interface KeyBarProps {
  disabled?: boolean;
  holdScope?: string;
  onKey: (item: KeyBarKeyItem, repeat: boolean) => void;
  onKeyHoldEnd?: () => void;
  modifiers: StickyModifiers;
  lockedModifiers?: StickyModifiers;
  onToggleModifier: (modifier: keyof StickyModifiers) => void;
  items: readonly KeyBarItem[];
  directTyping?: boolean;
  onToggleDirect?: () => void;
  directDisabled?: boolean;
  /** on a touch screen: pastes the clipboard into the terminal's input line (never into the grid), from this tap */
  onPaste?: () => void;
  pasteDisabled?: boolean;
  note?: string | null;
  onNoteDismiss?: () => void;
  onToggleKeyboard?: () => void;
  keyboardOwner?: string;
  keyboardDisabled?: boolean;
  keyboardRefused?: boolean;
  onAttach?: () => ((files: File[]) => void) | null;
  /** the saved quick replies the bar's Quick replies key offers; a tap sends one as a line */
  replies?: readonly string[];
  onReply?: (reply: string) => void;
  /** a short vibration on each key's touch, where the device has one (Android) */
  haptics?: boolean;
  /**
   * the Lean layout's bar: a rounded row floating over the keyboard, its keys first, then Paste, the
   * mic and the keyboard control; the Input line switch shows only while the line is on, to put it away
   */
  floating?: boolean;
  /** the floating bar's mic, between Paste and the keyboard control; absent where dictation is off */
  mic?: ReactNode;
  /** the pane is the one in front: a panel of a pane switched away from closes, so it cannot send there */
  active?: boolean;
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
  disabled?: boolean;
  /**
   * live, so a press still keeps the focus where it is, but doing nothing (aria-disabled): a
   * disabled button would let the press move the focus, and end the composition it was guarding
   */
  refused?: boolean;
  command?: boolean;
  describedBy?: string;
  holdsKeyboard?: boolean;
  dataKey: string;
  label?: string;
  pressed?: boolean;
  latch?: "once" | "locked";
  expanded?: boolean;
  onPress: (repeat: boolean) => void;
  onHoldEnd?: () => void;
  repeatable?: boolean;
  holdScope?: string;
  children: ReactNode;
}

function Key({ dataKey, label, pressed, latch, expanded, onPress, onHoldEnd, children, disabled, refused, command, describedBy, holdsKeyboard, repeatable, holdScope }: KeyProps) {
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
  return (
    <button
      type="button"
      disabled={disabled}
      className={`key${pressed ? " is-armed" : ""}${latch === "locked" ? " is-locked" : ""}`}
      data-key={dataKey}
      data-latch={latch}
      aria-label={label}
      aria-describedby={describedBy}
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

const CHEVRON: Record<Direction, string> = {
  up: "M5 12.5l5-5 5 5",
  down: "M5 7.5l5 5 5-5",
  left: "M12.5 5l-5 5 5 5",
  right: "M7.5 5l5 5-5 5",
};

function Chevron({ direction }: { direction: Direction }) {
  return (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={CHEVRON[direction]} />
    </svg>
  );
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
 * A panel the bar's Arrow pad or Quick replies key opens over the bar, beside that key. It sits in
 * document.body, fixed, because the bar's row scrolls
 * and would clip it. A press anywhere outside it or its key, or Escape, closes it; its own keys keep
 * the focus where it is, as the bar's do, so the keyboard stays as it was.
 */
function KeyPanel({ bar, anchorKey, label, className, onClose, children }: { bar: HTMLElement; anchorKey: string; label: string; className: string; onClose: () => void; children: ReactNode }) {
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
      const left = Math.max(PANEL_GAP_PX, Math.min(keyBox.left + keyBox.width / 2 - width / 2, window.innerWidth - width - PANEL_GAP_PX));
      setPlace({ left, top: Math.max(PANEL_GAP_PX, barBox.top - panel.offsetHeight - PANEL_GAP_PX) });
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
    };
  }, [anchor, bar]);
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
    <div ref={ref} className={`key-panel ${className}`} role="group" aria-label={label}
      style={place === null ? { visibility: "hidden" } : { left: place.left, top: place.top }}>
      {children}
    </div>,
    document.body,
  );
}

/**
 * Keys are tabIndex -1 on purpose: they exist for touch, a hardware keyboard already has all of
 * them. Hence role="group", not toolbar: a toolbar promises arrow-key navigation between items,
 * which these skip.
 */
export function KeyBar({ onKey, onKeyHoldEnd, modifiers, lockedModifiers, onToggleModifier, items, directTyping, onToggleDirect, directDisabled, onPaste, pasteDisabled, note, onNoteDismiss, onToggleKeyboard, keyboardOwner = "", keyboardDisabled, keyboardRefused, onAttach, disabled, holdScope, replies = [], onReply, haptics = false, floating = false, mic, active = true }: KeyBarProps) {
  const t = useT();
  const [panel, setPanel] = useState<KeyBarPanel | null>(null);
  const closePanel = useCallback(() => setPanel(null), []);
  const noteId = useId();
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
  }, []);
  const panelShown = panel !== null && !disabled && active && items.some((item) => item.type === "panel" && item.panel === panel);
  useEffect(() => {
    if (panel !== null && !panelShown) setPanel(null);
  }, [panel, panelShown]);
  const hasDirectToggle = onToggleDirect !== undefined;
  const hasPaste = onPaste !== undefined;
  const hasKeyboardToggle = onToggleKeyboard !== undefined;
  const hasAttach = onAttach !== undefined;
  const picker = useRef<HTMLInputElement | null>(null);
  const attachTo = useRef<((files: File[]) => void) | null>(null);
  useLayoutEffect(() => {
    const bar = barRef.current;
    const row = rowRef.current;
    if (!bar || !row) return;
    let frame = 0;
    const measure = (): void => {
      frame = 0;
      const scroller = getComputedStyle(row).display === "contents" ? bar : row;
      for (const node of [bar, row]) {
        const hidden = node.scrollWidth - node.clientWidth;
        node.toggleAttribute("data-overflow-start", node === scroller && node.scrollLeft >= 1);
        node.toggleAttribute("data-overflow-end", node === scroller && hidden - node.scrollLeft >= 1);
      }
    };
    const schedule = (): void => {
      if (frame === 0) frame = requestAnimationFrame(measure);
    };
    measure();
    bar.addEventListener("scroll", schedule, { passive: true });
    row.addEventListener("scroll", schedule, { passive: true });
    const observer = new ResizeObserver(schedule);
    observer.observe(bar);
    observer.observe(row);
    for (const key of row.children) observer.observe(key);
    return () => {
      cancelAnimationFrame(frame);
      bar.removeEventListener("scroll", schedule);
      row.removeEventListener("scroll", schedule);
      observer.disconnect();
    };
  }, [items, hasDirectToggle, hasPaste, hasKeyboardToggle, hasAttach, note, floating]);
  const spokenKey = (item: KeyBarKeyItem): string => {
    const spoken = ARROWS.find((candidate) => candidate.key === item.key)?.label ?? KEY_SPOKEN_NAMES.find((candidate) => candidate.key === item.key)?.label;
    return spoken === undefined ? keyBarItemLabel({ type: "key", key: item.key }) : t(spoken);
  };
  const renderKey = (item: KeyBarKeyItem) => {
    const arrow = ARROWS.find((candidate) => candidate.key === item.key);
    const spoken = spokenKey(item);
    const label = item.modifiers !== undefined
      ? t("Press {key}", { key: [item.modifiers.ctrl && "Ctrl", item.modifiers.alt && "Alt", item.modifiers.shift && "Shift", spoken].filter(Boolean).join("+") })
      : spoken === keyBarItemLabel(item) ? undefined : spoken;
    return <Key key={keyBarItemId(item)} disabled={disabled} holdsKeyboard dataKey={item.modifiers === undefined ? item.key : keyBarItemId(item)} label={label} onPress={(repeat) => { onNoteDismiss?.(); onKey(item, repeat); }}
      onHoldEnd={item.modifiers === undefined ? onKeyHoldEnd : undefined} repeatable={isRepeatableKeyBarItem(item)} holdScope={holdScope}>
      {arrow && item.modifiers === undefined ? <Chevron direction={arrow.direction} /> : keyBarItemLabel(item)}
    </Key>;
  };
  const renderModifier = (modifier: keyof StickyModifiers) => {
    const cap = { ctrl: "Ctrl", alt: "Alt", shift: "Shift" }[modifier];
    const dataKey = { ctrl: "Control", alt: "Alt", shift: "Shift" }[modifier];
    const latch = !modifiers[modifier] ? undefined : lockedModifiers?.[modifier] ? "locked" : "once";
    const name = modifier === "ctrl" ? t("Control") : cap;
    const label = latch === "locked" ? t("{key}, locked", { key: name }) : modifier === "ctrl" ? name : undefined;
    return <Key key={`modifier:${modifier}`} disabled={disabled} holdsKeyboard dataKey={dataKey} label={label} pressed={modifiers[modifier]} latch={latch} onPress={() => { onNoteDismiss?.(); onToggleModifier(modifier); }}>{cap}</Key>;
  };
  const renderPanelKey = (which: KeyBarPanel) => {
    const id = keyBarItemId({ type: "panel", panel: which });
    return <Key key={id} disabled={disabled} command holdsKeyboard dataKey={id} label={t(which === "arrows" ? "Arrow pad" : "Quick replies")} expanded={panel === which}
      onPress={() => { onNoteDismiss?.(); setPanel((open) => open === which ? null : which); }}>
      {which === "arrows" ? <Move aria-hidden="true" /> : <TextQuote aria-hidden="true" />}
    </Key>;
  };
  const renderSteps = (item: Extract<KeyBarItem, { type: "steps" }>) => {
    const name = keyBarItemLabel(item);
    return <Key key={keyBarItemId(item)} disabled={disabled} holdsKeyboard dataKey={keyBarItemId(item)} label={t("Press {key}", { key: name })}
      onPress={() => { onNoteDismiss?.(); for (const step of keyBarStepItems(item.steps)) onKey(step, false); }}>{name}</Key>;
  };
  const padKey = (item: KeyBarKeyItem, label: string, face: ReactNode) =>
    <Key key={keyBarItemId(item)} disabled={disabled} command holdsKeyboard dataKey={item.modifiers === undefined ? item.key : "clear-line"} label={label}
      onPress={(repeat) => onKey(item, repeat)} onHoldEnd={item.modifiers === undefined ? onKeyHoldEnd : undefined} repeatable={isRepeatableKeyBarItem(item)} holdScope={holdScope}>
      {face}
    </Key>;
  const directToggle = <>
    {onToggleDirect && (
      <Key disabled={disabled || directDisabled} command describedBy={note ? noteId : undefined} dataKey="direct" label={t("Input line")} pressed={!directTyping} onPress={onToggleDirect}>
        <Keyboard aria-hidden="true" />
      </Key>
    )}
  </>;
  const commandKeys = <>
    {/* beside the mode toggle it belongs with: a tap, never a hold (a repeat would read the clipboard again) */}
    {onPaste && (
      <Key disabled={disabled || pasteDisabled} command describedBy={note ? noteId : undefined} dataKey="paste" label={t("Paste into the input line")} onPress={onPaste}>
        <ClipboardPaste aria-hidden="true" />
      </Key>
    )}
    {floating && mic}
    {onToggleKeyboard && (
      <Key disabled={keyboardDisabled} refused={keyboardRefused} command dataKey="keyboard" label={t(keyboard.direction === "hide" ? "Hide keyboard" : "Show keyboard")} pressed={keyboard.direction === "hide"} onPress={onToggleKeyboard}>
        {floating ? keyboard.direction === "hide" ? <KeyboardOff aria-hidden="true" /> : <Keyboard aria-hidden="true" />
          : keyboard.direction === "hide" ? <PanelBottomClose aria-hidden="true" /> : <PanelBottomOpen aria-hidden="true" />}
      </Key>
    )}
    {onAttach && (
      <Key disabled={disabled} command dataKey="attach" label={t("Attach files")} onPress={() => {
        attachTo.current = onAttach();
        if (attachTo.current !== null) picker.current?.click();
      }}>
        <Paperclip aria-hidden="true" />
      </Key>
    )}
  </>;
  const bar = barRef.current;
  return (
    <HapticsContext.Provider value={haptics}>
    <div className={`key-bar${floating ? " is-floating" : ""}`} ref={barRef} role="group" aria-label={t("Terminal keys")}>
      {panelShown && bar !== null && panel === "arrows" && <KeyPanel bar={bar} anchorKey="panel:arrows" label={t("Arrow pad")} className="key-panel-arrows" onClose={closePanel}>
        {padKey({ type: "key", key: "Backspace" }, t("Backspace"), <Delete aria-hidden="true" />)}
        {padKey({ type: "key", key: "ArrowUp" }, t("Up"), <Chevron direction="up" />)}
        {padKey(CLEAR_LINE_KEY, t("Clear line"), <Eraser aria-hidden="true" />)}
        {padKey({ type: "key", key: "ArrowLeft" }, t("Left"), <Chevron direction="left" />)}
        {padKey({ type: "key", key: "Enter" }, t("Enter"), <CornerDownLeft aria-hidden="true" />)}
        {padKey({ type: "key", key: "ArrowRight" }, t("Right"), <Chevron direction="right" />)}
        {padKey({ type: "key", key: "ctrl-c" }, t("Control C"), "^C")}
        {padKey({ type: "key", key: "ArrowDown" }, t("Down"), <Chevron direction="down" />)}
      </KeyPanel>}
      {panelShown && bar !== null && panel === "replies" && <KeyPanel bar={bar} anchorKey="panel:replies" label={t("Quick replies")} className="key-panel-replies" onClose={closePanel}>
        {replies.length === 0 || onReply === undefined
          ? <p className="key-panel-empty">{t("No quick replies yet. Add them in Settings, under Chat.")}</p>
          : replies.map((reply, index) => <Key key={`reply:${index}`} disabled={disabled} command dataKey={`reply:${index}`} label={t("Send {reply}", { reply })}
            onPress={() => { setPanel(null); onReply(reply); }}>{reply}</Key>)}
      </KeyPanel>}
      <div className="key-bar-row" ref={rowRef}>
        {(!floating || directTyping === false) && directToggle}
        {!floating && commandKeys}
        {note && <p id={noteId} className="key-bar-note" role="status">{note}</p>}
        {items.map((item) => item.type === "modifier" ? renderModifier(item.modifier)
          : item.type === "panel" ? renderPanelKey(item.panel)
          : item.type === "steps" ? renderSteps(item)
          : renderKey(item))}
        {floating && commandKeys}
      </div>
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
