import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { ChevronLeft, ChevronRight, Mic, RotateCcw, Trash2, Undo2, type LucideIcon } from "lucide-react";

import "./KeyBarEditor.css";

import { DEFAULT_KEY_BAR_LAYOUT, KEY_BAR_CUSTOM_STYLES, KEY_BAR_ITEMS_MAX, keyBarFloats, keyBarItemId, keyBarItemLabel, keyBarLayoutOf, type KeyBarCustomStyle, type KeyBarItem } from "../lib/keyBar.ts";
import { watchKeyDrag } from "../lib/keyBarDrag.ts";
import { carryKey, putCarriedKeyDown, trackCarriedKey, type CarriedKey } from "../lib/keyBarDrop.ts";
import { editKeyBar, KEY_BAR_OWN_MAX, KEY_PALETTE_BASIC, KEY_PALETTE_FUNCTION, keyBarEditRefusal, ownKeys, pushUndo, sameKeyBarState, type KeyBarEdit, type KeyBarEditState, type KeyBarSnapshot, type KeyBarUndoStep } from "../lib/keyBarEdit.ts";
import { NO_STICKY_MODIFIERS } from "../lib/keys.ts";
import { storedSettings, useSettings, wantsVoiceInput } from "../lib/settings.ts";
import type { Settings } from "../lib/settings-model.ts";
import { useT } from "../lib/i18n.ts";
import { useMediaQuery } from "../lib/useMediaQuery.ts";
import { KeyBar } from "./KeyBar.tsx";
import { KeyBarPalette, keyBarKeyName } from "./KeyBarPalette.tsx";

const MODIFIER_KEY = { ctrl: "Control", alt: "Alt", shift: "Shift" } as const;
/** the `data-key` KeyBar gives an item's button: a button of the bar the editor draws is told from the others by it, not by its place */
function barDataKey(item: KeyBarItem): string {
  if (item.type === "modifier") return MODIFIER_KEY[item.modifier];
  if (item.type === "control") return item.control;
  if (item.type === "key" && item.modifiers === undefined && item.label === undefined) return item.key;
  return keyBarItemId(item);
}

/** a mouse wheel's line, where the wheel counts lines and not pixels */
const WHEEL_LINE_PX = 40;

/** How a Custom bar is drawn, each choice with the bar in small: Lean's rounded row, or Basic's bar the screen's width. */
function KeyBarStyleChoice({ value, onChange }: { value: KeyBarCustomStyle; onChange: (style: KeyBarCustomStyle) => void }) {
  const t = useT();
  const heading = t("Bar style");
  return (
    <section className="key-bar-editor-group flex flex-col gap-2">
      <h3 className="key-bar-editor-heading m-0 text-text-dim text-xs font-medium">{heading}</h3>
      <div className="key-bar-editor-chips flex flex-wrap gap-2" role="group" aria-label={heading}>
        {KEY_BAR_CUSTOM_STYLES.map((style) => (
          <button type="button" key={style} className="key key-bar-editor-style gap-2 px-3 bg-panel font-ui cursor-pointer aria-pressed:border-transparent aria-pressed:bg-accent-tint aria-pressed:text-text-strong not-aria-pressed:hover:bg-hover" data-style={style} aria-pressed={value === style} onClick={() => onChange(style)}>
            <span className={`key-bar-editor-style-art inline-flex flex-none items-center gap-[var(--hairline)] w-8 h-3 p-[var(--hairline)] border border-current [&>span]:flex-1 [&>span]:h-full [&>span]:bg-current [&>span]:opacity-45 ${style === "lean" ? "rounded-pill [&>span]:rounded-pill" : "border-x-0"}`} aria-hidden="true"><span /><span /><span /></span>
            {style === "lean" ? t("Lean|key bar layout") : t("Basic|key bar layout")}
          </button>
        ))}
      </div>
    </section>
  );
}

const nothing = (): void => {};
const noAttach = (): null => null;
const barOf = ({ keyBarItems, keyBarCustomItems, keyBarOwnKeys }: KeyBarEditState): KeyBarEditState => ({ keyBarItems, keyBarCustomItems, keyBarOwnKeys });
const snapshotOf = ({ keyBarItems, keyBarCustomItems, keyBarOwnKeys, keyBarRevision }: KeyBarSnapshot): KeyBarSnapshot => ({ keyBarItems, keyBarCustomItems, keyBarOwnKeys, keyBarRevision });
const storedSnapshot = (held: Settings): KeyBarSnapshot => snapshotOf(storedSettings(held));

/**
 * The key bar editor: the palette of keys over a phone's lower end that draws the real bar, where
 * keys are dropped, moved and taken off. `children` follow the palette's groups in its scroll.
 */
export function KeyBarEditor({ children }: { children?: ReactNode }) {
  const t = useT();
  const { settings, own, update } = useSettings();
  const items = settings.keyBarItems;
  const onBar = new Set(items.map(keyBarItemId));
  const mine = ownKeys(settings);
  const layout = keyBarLayoutOf(items);
  const direct = settings.terminalInputMode !== "line";
  const full = items.length >= KEY_BAR_ITEMS_MAX;
  // the bar's mic and keyboard control are a touch screen's (PaneTerminal.tsx); the Input line switch, Paste and
  // Attach files are keys of the bar, drawn everywhere here so each can be moved and taken off
  const touch = useMediaQuery("(pointer: coarse)");

  const [undo, setUndo] = useState<KeyBarUndoStep[]>([]);
  const [picked, setPicked] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [drag, setDrag] = useState<{ id: string; onBar: boolean; off: boolean } | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const phoneRef = useRef<HTMLDivElement>(null);
  const undoRef = useRef<HTMLButtonElement>(null);
  const focusNext = useRef<string | null>(null);
  const showNext = useRef<string | null>(null);
  const hintId = useId();

  // the bar as this editor last knew it: what it opened on, then each change it made itself
  const known = useRef(snapshotOf(settings));
  // The style of the Custom bar set aside, which an edit out of Lean or Basic took for the new Custom bar: put back
  // once the bar is that layout again (Undo, the key taken off again), so the bar set aside returns looking as it did.
  const asideStyle = useRef<{ aside: string; was: KeyBarCustomStyle } | null>(null);
  const styleWith = (before: KeyBarEditState, after: KeyBarEditState): { keyBarCustomStyle?: KeyBarCustomStyle } => {
    const from = keyBarLayoutOf(before.keyBarItems);
    const to = keyBarLayoutOf(after.keyBarItems);
    const style = storedSettings(own()).keyBarCustomStyle;
    // a bar edited out of Lean or Basic starts as a Custom bar that looks as that layout did
    if (from !== "custom" && to === "custom") {
      asideStyle.current = before.keyBarCustomItems !== null && style !== from ? { aside: JSON.stringify(before.keyBarCustomItems), was: style } : null;
      return { keyBarCustomStyle: from };
    }
    const taken = asideStyle.current;
    if (from !== "custom" || to === "custom" || taken === null) return {};
    asideStyle.current = null;
    // Restore defaults sets the new Custom bar aside in that one's place, and the style stays the new one's
    return JSON.stringify(after.keyBarCustomItems) === taken.aside ? { keyBarCustomStyle: taken.was } : {};
  };
  // Answered as a function, so what it sets is written over whatever storage holds: this tab may not have heard yet
  // of another tab's save, and would otherwise leave a value it already holds unwritten.
  const save = (before: KeyBarEditState, after: KeyBarEditState): void => {
    const patch = { ...barOf(after), ...styleWith(before, after) };
    update(() => patch);
  };
  // the edit the status line last said had no room, until a change from elsewhere makes room for it
  const refused = useRef<{ edit: KeyBarEdit; note: string } | null>(null);
  const apply = (edit: KeyBarEdit): boolean => {
    const before = storedSnapshot(own());
    const after = editKeyBar(before, edit);
    // said of the very bar the edit was made on, which another tab may have changed since this one drew it
    const refusal = keyBarEditRefusal(before, edit);
    const said = refusal === "my-keys" ? t("My keys is full. Delete one first.") : refusal === "bar" ? t("The key bar is full.") : null;
    refused.current = said === null ? null : { edit, note: said };
    setNote(said);
    if (after === before) return false;
    const stale = !sameKeyBarState(before, known.current);
    save(before, after);
    // as it was saved, which is what a later Undo compares the bar with
    known.current = snapshotOf(own());
    const step: KeyBarUndoStep = { before: barOf(before), after: known.current };
    setUndo((stack) => pushUndo(stale ? [] : stack, step));
    return true;
  };
  const place = (item: KeyBarItem, slot: number): boolean => {
    const changed = apply({ type: "place", item, slot });
    // a key made while the bar is full is in My keys, and nowhere to scroll to
    if (changed && own().keyBarItems.some((held) => keyBarItemId(held) === keyBarItemId(item))) showNext.current = keyBarItemId(item);
    return changed;
  };
  // Undo takes back the editor's own changes only. A change of the bar from anywhere else (another
  // tab's edit, a layout chosen elsewhere) ends what can be undone, even when the bar later reads
  // the same again: the steps kept were made on a bar that is no longer this one. A word that the
  // bar or My keys had no room goes once that change has made room.
  useEffect(() => {
    const current = snapshotOf(settings);
    if (sameKeyBarState(current, known.current)) return;
    known.current = current;
    setUndo([]);
    const asked = refused.current;
    if (asked === null || keyBarEditRefusal(known.current, asked.edit) !== null) return;
    refused.current = null;
    setNote((currentNote) => currentNote === asked.note ? null : currentNote);
  }, [settings.keyBarItems, settings.keyBarCustomItems, settings.keyBarOwnKeys, settings.keyBarRevision]);
  const undoLast = (): void => {
    const last = undo.at(-1);
    if (last === undefined) return;
    setNote(null);
    // another tab's save this one has not heard of yet is checked for too
    if (!sameKeyBarState(storedSnapshot(own()), last.after)) {
      setUndo([]);
      return;
    }
    save(last.after, last.before);
    const afterUndo = snapshotOf(own());
    known.current = afterUndo;
    const rest = undo.slice(0, -1);
    const prev = rest.at(-1);
    // the revision moved forward on Undo: pin the preceding step to it so another Undo in this tab still matches
    setUndo(prev === undefined ? rest : [...rest.slice(0, -1), { ...prev, after: afterUndo }]);
  };
  const remove = (id: string): void => {
    const bar = own().keyBarItems;
    const at = bar.findIndex((item) => keyBarItemId(item) === id);
    const neighbour = bar[at + 1] ?? bar[at - 1];
    // the focus follows to the key beside it, or to Undo when the bar is left empty
    if (apply({ type: "remove", id })) focusNext.current = neighbour === undefined ? "" : keyBarItemId(neighbour);
  };



  const barKeys = (): HTMLElement[] => {
    const row = phoneRef.current?.querySelector(".key-bar-row");
    return row ? Array.from(row.querySelectorAll<HTMLElement>(":scope > .key")) : [];
  };

  const pickedIndex = picked === null ? -1 : items.findIndex((item) => keyBarItemId(item) === picked);
  const pickedItem = pickedIndex < 0 ? null : items[pickedIndex]!;

  const notes = {
    pinnedStart: t("The keyboard key stays at the left end."),
    pinnedEnd: t("The mic stays at the right end."),
  };
  // What the listeners below call, as of the last commit. None of it holds the bar: each reads the
  // bar as it is when called (`own`), since React gives a moved key its focus back before any effect
  // of the commit that moved it has run.
  const live = useRef({ apply, place, remove, notes });
  useLayoutEffect(() => { live.current = { apply, place, remove, notes }; });

  // The bar's keys are tab stops of the real bar's own making: here one of them is the stop, the
  // arrow keys walk the rest, and the picked one is marked. Its buttons are KeyBar's, so both are
  // set on them after each render.
  useLayoutEffect(() => {
    const keys = barKeys();
    const at = (id: string | null): HTMLElement | undefined => {
      const item = items.find((candidate) => keyBarItemId(candidate) === id);
      return item === undefined ? undefined : keys.find((key) => key.dataset["key"] === barDataKey(item));
    };
    const pickedKey = at(picked);
    const stop = pickedKey ?? keys[0];
    for (const key of keys) {
      key.tabIndex = key === stop ? 0 : -1;
      key.classList.toggle("is-picked", key === pickedKey);
    }
    for (const fixed of phoneRef.current?.querySelectorAll<HTMLElement>(".key-bar button") ?? []) if (!keys.includes(fixed)) fixed.tabIndex = -1;
    at(showNext.current)?.scrollIntoView({ block: "nearest", inline: "nearest" });
    showNext.current = null;
    if (focusNext.current !== null) (at(focusNext.current) ?? undoRef.current)?.focus();
    focusNext.current = null;
  });


  useEffect(() => {
    const root = rootRef.current;
    const phone = phoneRef.current;
    if (!root || !phone) return;
    const itemOf = (id: string): KeyBarItem | undefined => {
      const state = own();
      return [...state.keyBarItems, ...ownKeys(state), ...KEY_PALETTE_BASIC, ...KEY_PALETTE_FUNCTION].find((item) => keyBarItemId(item) === id);
    };
    const barItemAt = (target: Element): { key: HTMLElement; item: KeyBarItem } | null => {
      const key = target.closest<HTMLElement>(".key-bar-row > .key");
      const item = key === null ? undefined : own().keyBarItems.find((candidate) => barDataKey(candidate) === key.dataset["key"]);
      return key === null || item === undefined ? null : { key, item };
    };
    const barKeyOf = (id: string): HTMLElement | null => {
      const item = own().keyBarItems.find((candidate) => keyBarItemId(candidate) === id);
      return item === undefined ? null : barKeys().find((key) => key.dataset["key"] === barDataKey(item)) ?? null;
    };
    let carried: CarriedKey | null = null;
    const order = (): string => own().keyBarItems.map(keyBarItemId).join("\n");
    let liftedOver = "";
    const track = (x: number, y: number, scroll: boolean): number | null => {
      const row = phone.querySelector<HTMLElement>(".key-bar-row");
      const bar = phone.querySelector(".key-bar");
      if (carried === null || row === null || bar === null) return null;
      const wasOff = carried.slot === null;
      const slot = trackCarriedKey(carried, bar, row, barKeys(), { x, y, scroll });
      if ((slot === null) !== wasOff) setDrag((current) => current === null ? current : { ...current, off: slot === null });
      return slot;
    };
    const settle = (): void => {
      if (carried === null) return;
      delete root.dataset["dragging"];
      putCarriedKeyDown(carried);
      carried = null;
      setDrag(null);
    };

    const stopDrag = watchKeyDrag(root, {
      keyAt: (target) => {
        const chip = target.closest<HTMLElement>("[data-palette-key]");
        if (chip !== null) return chip.getAttribute("aria-disabled") === "true" ? null : { id: chip.dataset["paletteKey"]!, element: chip };
        const barItem = phone.contains(target) ? barItemAt(target) : null;
        const row = barItem?.key.closest<HTMLElement>(".key-bar-row") ?? null;
        return barItem === null ? null : { id: keyBarItemId(barItem.item), element: barItem.key, ...(row === null ? {} : { swipes: row }) };
      },
      onLift: ({ id, element }, x) => {
        const row = phone.querySelector<HTMLElement>(".key-bar-row");
        if (row === null) return;
        const source = barKeyOf(id);
        carried = carryKey(row, barKeys(), source, element, x);
        liftedOver = order();
        root.dataset["dragging"] = "";
        setPicked(null);
        setNote(null);
        setDrag({ id, onBar: source !== null, off: true });
      },
      onMove: (_key, x, y) => { track(x, y, true); },
      onDrop: ({ id }, x, y) => {
        const slot = track(x, y, false);
        const wasOnBar = carried?.source != null;
        settle();
        const item = itemOf(id);
        // a bar another tab rearranged while the key was up is not the bar the slot was shown on
        if (item === undefined || order() !== liftedOver) return;
        if (slot !== null) live.current.place(item, slot);
        else if (wasOnBar) live.current.apply({ type: "remove", id });
      },
      onCancel: settle,
    });

    // The bar is the real one, and its keys would type, latch and open panels: in the editor a
    // press only picks a key or says why a fixed one stays, so its own handlers never hear it.
    const silence = (event: Event): void => event.stopPropagation();
    const silenced = ["pointerdown", "pointermove", "pointerup", "pointercancel", "lostpointercapture", "mousedown", "contextmenu"];
    for (const type of silenced) phone.addEventListener(type, silence, true);
    // a mouse's press on a key takes no focus, which would pick the key a drag only scrolls past: its click does
    const noFocus = (event: MouseEvent): void => {
      if (barItemAt(event.target as Element) !== null) event.preventDefault();
    };
    const onClick = (event: MouseEvent): void => {
      event.stopPropagation();
      const target = event.target as Element;
      const barItem = barItemAt(target);
      if (barItem !== null) {
        barItem.key.focus();
        setPicked(keyBarItemId(barItem.item));
        setNote(null);
      } else if (target.closest(".key-bar-pinned-start") !== null) setNote(live.current.notes.pinnedStart);
      else if (target.closest(".key-bar-pinned-end, .key-bar-pinned") !== null) setNote(live.current.notes.pinnedEnd);
    };
    const onFocus = (event: FocusEvent): void => {
      // a long press focuses the key it lifts: that key is being carried, not picked
      if (carried !== null) return;
      const barItem = barItemAt(event.target as Element);
      if (barItem !== null) setPicked(keyBarItemId(barItem.item));
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      const barItem = barItemAt(event.target as Element);
      if (barItem === null || event.altKey || event.ctrlKey || event.metaKey) return;
      const id = keyBarItemId(barItem.item);
      const step = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
      if (step !== 0 && event.shiftKey) {
        if (live.current.apply({ type: "shift", id, by: step })) focusNext.current = id;
      } else if (step !== 0) {
        const keys = barKeys();
        keys[keys.indexOf(barItem.key) + step]?.focus();
      }
      else if (event.key === "Delete" || event.key === "Backspace") live.current.remove(id);
      else return;
      event.preventDefault();
    };
    // a mouse wheel turns the row sideways, as a trackpad's sideways swipe does by itself
    const onWheel = (event: WheelEvent): void => {
      const row = event.target instanceof Element ? event.target.closest(".key-bar")?.querySelector<HTMLElement>(".key-bar-row") ?? null : null;
      if (row === null || event.ctrlKey || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
      const from = row.scrollLeft;
      row.scrollLeft += event.deltaY * (event.deltaMode === WheelEvent.DOM_DELTA_LINE ? WHEEL_LINE_PX : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? row.clientWidth : 1);
      // a turn the row cannot follow any further is the page's
      if (row.scrollLeft !== from) event.preventDefault();
    };
    phone.addEventListener("mousedown", noFocus, true);
    phone.addEventListener("click", onClick, true);
    phone.addEventListener("focusin", onFocus);
    phone.addEventListener("keydown", onKeyDown);
    phone.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      stopDrag();
      settle();
      for (const type of silenced) phone.removeEventListener(type, silence, true);
      phone.removeEventListener("mousedown", noFocus, true);
      phone.removeEventListener("click", onClick, true);
      phone.removeEventListener("focusin", onFocus);
      phone.removeEventListener("keydown", onKeyDown);
      phone.removeEventListener("wheel", onWheel);
    };
  }, [own]);

  const pickedName = pickedItem === null ? "" : keyBarKeyName(pickedItem, t);
  const pickedCap = pickedItem === null ? "" : pickedItem.type === "panel" || pickedItem.type === "control" ? pickedName : keyBarItemLabel(pickedItem);
  const status = note ?? (pickedItem === null ? t("Drag a key onto the bar, or tap it.") : `${pickedCap} · ${pickedIndex + 1}/${items.length}`);
  // an end's tool stays a live button that does nothing: a disabled one would drop the keyboard's focus to the page
  const tool = (label: string, Icon: LucideIcon, off: boolean, onPress: () => void, ref?: Ref<HTMLButtonElement>) => (
    <button type="button" ref={ref} className="icon-button w-[var(--touch-target)] h-[var(--touch-target)] text-text [&_svg]:w-[var(--icon-size)] [&_svg]:h-[var(--icon-size)] aria-disabled:text-text-dim aria-disabled:opacity-45 aria-disabled:cursor-default" aria-label={label} title={label} aria-disabled={off || undefined} onClick={() => { if (!off) onPress(); }}><Icon aria-hidden="true" /></button>
  );
  const floating = touch && keyBarFloats(items, settings.keyBarCustomStyle);

  return (
    <div className="key-bar-settings key-bar-editor [--key-h:calc(var(--keybar-h)-3*var(--space-1))] flex flex-auto flex-col min-h-0" ref={rootRef}>
      <KeyBarPalette onBar={onBar} mine={mine} full={full} carried={drag?.id ?? null}
        canCreate={mine.length < KEY_BAR_OWN_MAX} onCreateRefused={() => setNote(t("My keys is full. Delete a key to make a new one."))}
        onToggle={(item) => { if (onBar.has(keyBarItemId(item))) apply({ type: "remove", id: keyBarItemId(item) }); else place(item, items.length); }}
        onForget={(id) => { apply({ type: "forget", id }); }} onCreate={(item) => place(item, items.length)}>
        {touch && layout === "custom" && <KeyBarStyleChoice value={settings.keyBarCustomStyle} onChange={(keyBarCustomStyle) => update({ keyBarCustomStyle })} />}
        {children}
      </KeyBarPalette>
      <div className="key-bar-editor-dock [--key-bar-editor-phone-w:100%] [@media(min-width:481px)]:[--key-bar-editor-phone-w:390px] [@media(min-width:481px)]:pb-4 flex flex-none flex-col items-center border-t border-border bg-panel">
        <div className="key-bar-editor-tools flex items-center gap-1 w-[min(100%,var(--key-bar-editor-phone-w))] min-h-[var(--touch-target)] px-2">
          <p className="key-bar-editor-status flex-auto min-w-0 m-0 overflow-hidden text-text-dim text-xs text-ellipsis whitespace-nowrap" role="status">{status}</p>
          {pickedItem !== null && <>
            {tool(t("Move {name} left", { name: pickedName }), ChevronLeft, pickedIndex === 0, () => apply({ type: "shift", id: picked!, by: -1 }))}
            {tool(t("Move {name} right", { name: pickedName }), ChevronRight, pickedIndex === items.length - 1, () => apply({ type: "shift", id: picked!, by: 1 }))}
            {tool(t("Remove {name}", { name: pickedName }), Trash2, false, () => remove(picked!))}
          </>}
          <span className="key-bar-editor-tools-rule flex-none w-[var(--hairline)] h-4 bg-border" aria-hidden="true" />
          {tool(t("Undo"), Undo2, undo.length === 0, undoLast, undoRef)}
          {tool(t("Restore defaults"), RotateCcw, layout === DEFAULT_KEY_BAR_LAYOUT, () => apply({ type: "reset" }))}
        </div>
        <div className="key-bar-editor-phone flex flex-col w-[min(100%,var(--key-bar-editor-phone-w))] overflow-hidden bg-panel [@media(min-width:481px)]:border [@media(min-width:481px)]:border-border-strong [@media(min-width:481px)]:rounded-lg" ref={phoneRef} role="group" aria-label={t("Key bar preview")} aria-describedby={hintId}>
          <div className={`key-bar-editor-screen relative h-[calc(1.5*var(--touch-target))] py-2 px-3 bg-[var(--term-bg)] text-[var(--term-fg)] font-mono text-sm ${drag?.onBar ? "[@media(max-height:480px)]:block [@media(max-height:480px)]:h-[var(--touch-target)]" : "[@media(max-height:480px)]:hidden"}`} aria-hidden="true">
            <span className="key-bar-editor-prompt after:content-[''] after:inline-block after:w-[0.6em] after:h-[1.1em] after:ms-[0.5em] after:bg-[var(--term-cursor)] after:align-text-bottom">~ $</span>
            {drag?.onBar && <span className="key-bar-editor-drop absolute inset-0 flex items-center justify-center gap-2 bg-elevated text-text-dim font-ui text-sm [&_svg]:w-[var(--icon-size)] [&_svg]:h-[var(--icon-size)] data-[active]:[background:linear-gradient(var(--danger-tint),var(--danger-tint)),var(--bg-panel)] data-[active]:text-danger-text" data-active={drag.off || undefined}><Trash2 aria-hidden="true" />{t("Drop here to take it off the bar")}</span>}
          </div>
          <KeyBar items={items} modifiers={NO_STICKY_MODIFIERS} onKey={nothing} onToggleModifier={nothing} onText={nothing}
            directTyping={direct} onToggleDirect={nothing} onPaste={nothing} onAttach={noAttach} onSend={nothing} pinTrailingSend={false} {...(touch ? { onToggleKeyboard: nothing } : {})}
            floating={floating}
            mic={touch && direct && wantsVoiceInput(settings.voiceInput, "terminal", false) ? <span className="key-bar-mic"><span className="voice-mic-wrap relative flex flex-auto"><button type="button" className={`voice-mic relative inline-flex items-center justify-center w-full p-0 border bg-panel text-text cursor-pointer touch-manipulation [&_svg]:w-[var(--icon-size)] [&_svg]:h-[var(--icon-size)] ${floating ? "h-[var(--touch-target)] border-transparent rounded-pill" : "min-w-[var(--touch-target)] h-[var(--key-h)] border-border rounded-sm"}`} aria-label={t("Microphone")}><Mic aria-hidden="true" /></button></span></span> : undefined} />
          <p id={hintId} hidden>{t("Arrow keys choose a key, Shift with an arrow moves it, and Delete takes it off the bar.")}</p>
        </div>
      </div>
    </div>
  );
}
