import { chooseKeyBarLayout, DEFAULT_KEY_BAR_LAYOUT, KEY_BAR_CONTROLS, KEY_BAR_ITEMS_MAX, KEY_BAR_KEYS, KEY_BAR_PANELS, keyBarItemId, keyBarLayoutOf, type KeyBarItem, type KeyBarLayout } from "./keyBar.ts";

export interface KeyBarEditState {
  keyBarItems: KeyBarItem[];
  keyBarCustomItems: KeyBarItem[] | null;
  keyBarOwnKeys: KeyBarItem[];
}

/** A key bar state pinned to the stored revision it was read at, so cross-tab changes ending on identical values are told apart. */
export interface KeyBarSnapshot extends KeyBarEditState {
  keyBarRevision: number;
}

const key = (name: string): KeyBarItem => ({ type: "key", key: name });

export const KEY_PALETTE_BASIC: readonly KeyBarItem[] = [
  key("Escape"), key("Tab"), key("BackTab"),
  { type: "modifier", modifier: "ctrl" }, { type: "modifier", modifier: "alt" }, { type: "modifier", modifier: "shift" },
  key("Enter"), key("Backspace"), key("ArrowUp"), key("ArrowDown"), key("ArrowLeft"), key("ArrowRight"),
  key("ctrl-c"), key("ctrl-d"), key("ctrl-z"), key("pipe"), key("tilde"), key("slash"),
];

const BASIC_IDS = new Set(KEY_PALETTE_BASIC.map(keyBarItemId));

export const KEY_PALETTE_FUNCTION: readonly KeyBarItem[] = [
  ...KEY_BAR_PANELS.map((panel): KeyBarItem => ({ type: "panel", panel })),
  ...KEY_BAR_CONTROLS.map((control): KeyBarItem => ({ type: "control", control })),
  ...KEY_BAR_KEYS.map(key).filter((item) => !BASIC_IDS.has(keyBarItemId(item))),
];

const PALETTE_IDS = new Set([...KEY_PALETTE_BASIC, ...KEY_PALETTE_FUNCTION].map(keyBarItemId));

/** a key the person made: a text key, a sequence, a saved combination or a single character */
export function isOwnKey(item: KeyBarItem): boolean {
  return !PALETTE_IDS.has(keyBarItemId(item));
}

/**
 * My keys hold as many keys as a bar. Past that the editor makes no new one, and an edit that would
 * have them keep one more (a key of the person's own leaving the bar) is not made: no key is dropped
 * to make room.
 */
export const KEY_BAR_OWN_MAX = KEY_BAR_ITEMS_MAX;

function joinOwn(own: readonly KeyBarItem[], items: readonly KeyBarItem[]): KeyBarItem[] {
  const ids = new Set(own.map(keyBarItemId));
  const added: KeyBarItem[] = [];
  for (const item of items) {
    if (!isOwnKey(item)) continue;
    const id = keyBarItemId(item);
    if (ids.has(id)) continue;
    ids.add(id);
    added.push(item);
  }
  return added.length === 0 ? own as KeyBarItem[] : [...own, ...added];
}

/** `state.keyBarOwnKeys` keeping the keys of the person's own among `items` too, or null when My keys have no room for them */
function withOwn(state: Pick<KeyBarEditState, "keyBarItems" | "keyBarOwnKeys">, items: readonly KeyBarItem[]): KeyBarItem[] | null {
  const kept = joinOwn(state.keyBarOwnKeys, items);
  if (kept !== state.keyBarOwnKeys && kept.length > KEY_BAR_OWN_MAX) return null;
  // also count bar-only legacy own keys so adding a new key cannot push My keys past KEY_BAR_OWN_MAX
  const shown = ownKeys(state);
  const all = joinOwn(shown, items);
  if (all !== shown && all.length > KEY_BAR_OWN_MAX) return null;
  return kept;
}

/** My keys: the kept ones in the order they were made, then those only the bar holds */
export function ownKeys(state: Pick<KeyBarEditState, "keyBarItems" | "keyBarOwnKeys">): KeyBarItem[] {
  return joinOwn(state.keyBarOwnKeys.filter(isOwnKey), state.keyBarItems);
}

export type KeyBarEdit =
  /** a key dropped on the bar: `slot` counts the keys left of the drop, the dropped key not among them */
  | { type: "place"; item: KeyBarItem; slot: number }
  | { type: "shift"; id: string; by: -1 | 1 }
  | { type: "remove"; id: string }
  /** a key of the person's own, gone from the bar, from the custom bar set aside and from My keys */
  | { type: "forget"; id: string }
  | { type: "layout"; layout: KeyBarLayout }
  | { type: "reset" };

/** the keys an edit would have My keys keep: one new to the bar, and each that leaves the place it was held in */
function keptBy(state: KeyBarEditState, edit: KeyBarEdit): readonly KeyBarItem[] {
  const items = state.keyBarItems;
  switch (edit.type) {
    case "place": return items.some((item) => keyBarItemId(item) === keyBarItemId(edit.item)) ? [] : [edit.item];
    case "remove": return items.filter((item) => keyBarItemId(item) === edit.id);
    // a custom bar takes the place of the one set aside before it, whose keys are then held nowhere else
    case "layout":
      return edit.layout !== "custom" && keyBarLayoutOf(items) === "custom" ? [...items, ...state.keyBarCustomItems ?? []] : [];
    case "reset": return keyBarLayoutOf(items) === "custom" ? [...items, ...state.keyBarCustomItems ?? []] : items;
    default: return [];
  }
}

/**
 * Why `edit` does not do all it was asked: My keys have no room for a key it would keep there, so it
 * is not made at all, or the bar has no room for the key placed on it (one just made is still kept).
 */
export function keyBarEditRefusal(state: KeyBarEditState, edit: KeyBarEdit): "my-keys" | "bar" | null {
  if (withOwn(state, keptBy(state, edit)) === null) return "my-keys";
  return edit.type === "place" && state.keyBarItems.length >= KEY_BAR_ITEMS_MAX && keptBy(state, edit).length > 0 ? "bar" : null;
}

function sameOrder(a: readonly KeyBarItem[], b: readonly KeyBarItem[]): boolean {
  return a.length === b.length && a.every((item, index) => keyBarItemId(item) === keyBarItemId(b[index]!));
}

/** The state after an edit; the very state it was given when the edit changes nothing. */
export function editKeyBar(state: KeyBarEditState, edit: KeyBarEdit): KeyBarEditState {
  const items = state.keyBarItems;
  switch (edit.type) {
    case "place": {
      const placedId = keyBarItemId(edit.item);
      const others = items.filter((item) => keyBarItemId(item) !== placedId);
      const moving = others.length !== items.length;
      // a key new to the bar is kept in My keys; a move changes the bar's order and nothing of My keys
      const own = withOwn(state, keptBy(state, edit));
      if (own === null) return state;
      // a full bar takes no key, and a key just made is still kept
      if (!moving && items.length >= KEY_BAR_ITEMS_MAX) return own === state.keyBarOwnKeys ? state : { ...state, keyBarOwnKeys: own };
      const slot = Math.max(0, Math.min(edit.slot, others.length));
      const placed = [...others.slice(0, slot), items.find((item) => keyBarItemId(item) === placedId) ?? edit.item, ...others.slice(slot)];
      if (sameOrder(placed, items) && own === state.keyBarOwnKeys) return state;
      return { ...state, keyBarItems: placed, keyBarOwnKeys: own };
    }
    case "shift": {
      const from = items.findIndex((item) => keyBarItemId(item) === edit.id);
      const to = from + edit.by;
      if (from < 0 || to < 0 || to >= items.length) return state;
      const moved = [...items];
      [moved[from], moved[to]] = [moved[to]!, moved[from]!];
      return { ...state, keyBarItems: moved };
    }
    case "remove": {
      const removed = items.find((item) => keyBarItemId(item) === edit.id);
      const own = removed === undefined ? null : withOwn(state, keptBy(state, edit));
      if (own === null) return state;
      return { ...state, keyBarItems: items.filter((item) => item !== removed), keyBarOwnKeys: own };
    }
    case "forget": {
      const without = (keys: readonly KeyBarItem[]): KeyBarItem[] => keys.filter((item) => keyBarItemId(item) !== edit.id);
      const kept = without(state.keyBarOwnKeys);
      const left = without(items);
      const aside = state.keyBarCustomItems === null ? null : without(state.keyBarCustomItems);
      if (kept.length === state.keyBarOwnKeys.length && left.length === items.length && aside?.length === state.keyBarCustomItems?.length) return state;
      return { keyBarItems: left, keyBarCustomItems: aside, keyBarOwnKeys: kept };
    }
    case "layout":
    case "reset": {
      const target = edit.type === "reset" ? DEFAULT_KEY_BAR_LAYOUT : edit.layout;
      if (target === keyBarLayoutOf(items)) return state;
      const chosen = chooseKeyBarLayout(target, items, state.keyBarCustomItems);
      const own = withOwn(state, keptBy(state, edit));
      if (own === null || sameOrder(chosen.keyBarItems, items)) return state;
      return { ...chosen, keyBarOwnKeys: own };
    }
  }
}

/** Where a key dropped at `x` lands among the bar's keys (their boxes in order, the dragged key's own left out). */
export function dropSlot(x: number, boxes: readonly { left: number; right: number }[]): number {
  return boxes.filter((box) => x > (box.left + box.right) / 2).length;
}

export const KEY_BAR_UNDO_MAX = 20;

/** one change the editor made: undone only while the bar is still as that change left it */
export interface KeyBarUndoStep {
  before: KeyBarEditState;
  after: KeyBarSnapshot;
}

export function pushUndo(stack: readonly KeyBarUndoStep[], step: KeyBarUndoStep): KeyBarUndoStep[] {
  return [...stack, step].slice(-KEY_BAR_UNDO_MAX);
}

export function sameKeyBarState(a: KeyBarEditState & { keyBarRevision?: number }, b: KeyBarEditState & { keyBarRevision?: number }): boolean {
  return (a.keyBarRevision ?? 0) === (b.keyBarRevision ?? 0)
    && JSON.stringify([a.keyBarItems, a.keyBarCustomItems, a.keyBarOwnKeys]) === JSON.stringify([b.keyBarItems, b.keyBarCustomItems, b.keyBarOwnKeys]);
}
