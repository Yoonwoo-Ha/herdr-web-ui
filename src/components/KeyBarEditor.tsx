import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { ChevronLeft, ChevronRight, Mic, RotateCcw, Trash2, Undo2, type LucideIcon } from "lucide-react";

import "./KeyBarEditor.css";
import "./VoiceInput.css";

import { KEY_BAR_ITEMS_MAX, keyBarItemId, keyBarItemLabel, keyBarLayoutOf, type KeyBarItem } from "../lib/keyBar.ts";
import { watchKeyDrag } from "../lib/keyBarDrag.ts";
import { carryKey, putCarriedKeyDown, trackCarriedKey, type CarriedKey } from "../lib/keyBarDrop.ts";
import { editKeyBar, KEY_BAR_OWN_MAX, KEY_PALETTE_BASIC, KEY_PALETTE_FUNCTION, ownKeys, pushUndo, sameKeyBarState, type KeyBarEdit, type KeyBarEditState, type KeyBarUndoStep } from "../lib/keyBarEdit.ts";
import { NO_STICKY_MODIFIERS } from "../lib/keys.ts";
import { loadSettings, useSettings, wantsVoiceInput } from "../lib/settings.ts";
import { SETTINGS_STORAGE_KEY } from "../lib/themeBoot.ts";
import { useT } from "../lib/i18n.ts";
import { useMediaQuery } from "../lib/useMediaQuery.ts";
import { KeyBar } from "./KeyBar.tsx";
import { KeyBarPalette, keyBarKeyName } from "./KeyBarPalette.tsx";

/** what the bar draws in its row beside the keys: the Input line switch, Paste and Attach */
const FIXED_KEYS = new Set(["direct", "paste", "attach"]);

const MODIFIER_KEY = { ctrl: "Control", alt: "Alt", shift: "Shift" } as const;
/** the `data-key` KeyBar gives an item's button: a button of the bar the editor draws is told from the others by it, not by its place */
function barDataKey(item: KeyBarItem): string {
  if (item.type === "modifier") return MODIFIER_KEY[item.modifier];
  if (item.type === "key" && item.modifiers === undefined && item.label === undefined) return item.key;
  return keyBarItemId(item);
}

const nothing = (): void => {};
const noAttach = (): null => null;
const stateOf = ({ keyBarItems, keyBarCustomItems, keyBarOwnKeys }: KeyBarEditState): KeyBarEditState => ({ keyBarItems, keyBarCustomItems, keyBarOwnKeys });
/**
 * The bar as storage holds it now: another tab's save is in it even before this tab has heard of it,
 * so an edit is made on that bar and never over it. Where storage keeps nothing (private mode), the
 * bar this tab holds.
 */
function storedState(held: KeyBarEditState): KeyBarEditState {
  try {
    return window.localStorage.getItem(SETTINGS_STORAGE_KEY) === null ? stateOf(held) : stateOf(loadSettings());
  } catch {
    return stateOf(held);
  }
}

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
  // the bar's Input line switch, Paste, mic and keyboard control are a touch screen's (PaneTerminal.tsx)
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
  const known = useRef(stateOf(settings));
  const apply = (edit: KeyBarEdit): boolean => {
    const before = storedState(own());
    const after = editKeyBar(before, edit);
    setNote(null);
    if (after === before) return false;
    update(after);
    // as it was saved, which is what a later Undo compares the bar with
    known.current = stateOf(own());
    const step = { before, after: known.current };
    setUndo((stack) => pushUndo(stack, step));
    return true;
  };
  const place = (item: KeyBarItem, slot: number): boolean => {
    const placed = apply({ type: "place", item, slot });
    const bar = own().keyBarItems;
    if (placed) showNext.current = keyBarItemId(item);
    else if (bar.length >= KEY_BAR_ITEMS_MAX && !bar.some((held) => keyBarItemId(held) === keyBarItemId(item))) setNote(t("The key bar is full."));
    return placed;
  };
  // Undo takes back the editor's own changes only. A change of the bar from anywhere else (another
  // tab's edit, a layout chosen elsewhere) ends what can be undone, even when the bar later reads
  // the same again: the steps kept were made on a bar that is no longer this one.
  useEffect(() => {
    if (sameKeyBarState(stateOf(settings), known.current)) return;
    known.current = stateOf(settings);
    setUndo([]);
  }, [settings.keyBarItems, settings.keyBarCustomItems, settings.keyBarOwnKeys]);
  const undoLast = (): void => {
    const last = undo.at(-1);
    if (last === undefined) return;
    setNote(null);
    // another tab's save this one has not heard of yet is checked for too
    if (!sameKeyBarState(storedState(own()), last.after)) {
      setUndo([]);
      return;
    }
    setUndo(undo.slice(0, -1));
    update(last.before);
    known.current = stateOf(own());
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
    return row ? Array.from(row.querySelectorAll<HTMLElement>(":scope > .key")).filter((key) => !FIXED_KEYS.has(key.dataset["key"] ?? "")) : [];
  };

  const pickedIndex = picked === null ? -1 : items.findIndex((item) => keyBarItemId(item) === picked);
  const pickedItem = pickedIndex < 0 ? null : items[pickedIndex]!;

  const notes = { pinned: t("The mic and the keyboard key stay at the right end."), fixed: t("This button keeps its own place on the bar.") };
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
        return barItem === null ? null : { id: keyBarItemId(barItem.item), element: barItem.key };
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
    const onClick = (event: MouseEvent): void => {
      event.stopPropagation();
      const target = event.target as Element;
      const barItem = barItemAt(target);
      if (barItem !== null) {
        setPicked(keyBarItemId(barItem.item));
        setNote(null);
      } else if (target.closest(".key-bar-pinned") !== null) setNote(live.current.notes.pinned);
      else if (target.closest(".key-bar-row > .key") !== null) setNote(live.current.notes.fixed);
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
    phone.addEventListener("click", onClick, true);
    phone.addEventListener("focusin", onFocus);
    phone.addEventListener("keydown", onKeyDown);
    return () => {
      stopDrag();
      settle();
      for (const type of silenced) phone.removeEventListener(type, silence, true);
      phone.removeEventListener("click", onClick, true);
      phone.removeEventListener("focusin", onFocus);
      phone.removeEventListener("keydown", onKeyDown);
    };
  }, [own]);

  const pickedName = pickedItem === null ? "" : keyBarKeyName(pickedItem, t);
  const pickedCap = pickedItem === null ? "" : pickedItem.type === "panel" ? pickedName : keyBarItemLabel(pickedItem);
  const status = note ?? (pickedItem === null ? t("Drag a key onto the bar, or tap it.") : `${pickedCap} · ${pickedIndex + 1}/${items.length}`);
  // an end's tool stays a live button that does nothing: a disabled one would drop the keyboard's focus to the page
  const tool = (label: string, Icon: LucideIcon, off: boolean, onPress: () => void, ref?: Ref<HTMLButtonElement>) => (
    <button type="button" ref={ref} className="icon-button" aria-label={label} title={label} aria-disabled={off || undefined} onClick={() => { if (!off) onPress(); }}><Icon aria-hidden="true" /></button>
  );

  return (
    <div className="key-bar-settings key-bar-editor" ref={rootRef}>
      <KeyBarPalette onBar={onBar} mine={mine} full={full} carried={drag?.id ?? null}
        canCreate={mine.length < KEY_BAR_OWN_MAX} onCreateRefused={() => setNote(t("My keys is full. Delete a key to make a new one."))}
        onToggle={(item) => { if (onBar.has(keyBarItemId(item))) apply({ type: "remove", id: keyBarItemId(item) }); else place(item, items.length); }}
        onForget={(id) => { apply({ type: "forget", id }); }} onCreate={(item) => place(item, items.length)}>
        {children}
      </KeyBarPalette>
      <div className="key-bar-editor-dock">
        <div className="key-bar-editor-tools">
          <p className="key-bar-editor-status" role="status">{status}</p>
          {pickedItem !== null && <>
            {tool(t("Move {name} left", { name: pickedName }), ChevronLeft, pickedIndex === 0, () => apply({ type: "shift", id: picked!, by: -1 }))}
            {tool(t("Move {name} right", { name: pickedName }), ChevronRight, pickedIndex === items.length - 1, () => apply({ type: "shift", id: picked!, by: 1 }))}
            {tool(t("Remove {name}", { name: pickedName }), Trash2, false, () => remove(picked!))}
          </>}
          <span className="key-bar-editor-tools-rule" aria-hidden="true" />
          {tool(t("Undo"), Undo2, undo.length === 0, undoLast, undoRef)}
          {tool(t("Restore defaults"), RotateCcw, layout === "full", () => apply({ type: "reset" }))}
        </div>
        <div className="key-bar-editor-phone" ref={phoneRef} role="group" aria-label={t("Key bar preview")} aria-describedby={hintId}>
          <div className="key-bar-editor-screen" aria-hidden="true">
            <span className="key-bar-editor-prompt">~ $</span>
            {drag?.onBar && <span className="key-bar-editor-drop" data-active={drag.off || undefined}><Trash2 aria-hidden="true" />{t("Drop here to take it off the bar")}</span>}
          </div>
          <KeyBar items={items} modifiers={NO_STICKY_MODIFIERS} onKey={nothing} onToggleModifier={nothing} onText={nothing}
            {...(touch ? { directTyping: direct, onToggleDirect: nothing, onPaste: nothing, onToggleKeyboard: nothing } : {})}
            {...(touch && direct && settings.terminalAttachButton ? { onAttach: noAttach } : {})}
            floating={touch && layout === "lean"} lineSwitch={layout === "custom"}
            mic={touch && direct && wantsVoiceInput(settings.voiceInput, "terminal", false) ? <span className="key-bar-mic"><span className="voice-mic-wrap"><button type="button" className="voice-mic" aria-label={t("Microphone")}><Mic aria-hidden="true" /></button></span></span> : undefined} />
          <p id={hintId} hidden>{t("Arrow keys choose a key, Shift with an arrow moves it, and Delete takes it off the bar.")}</p>
        </div>
      </div>
    </div>
  );
}
