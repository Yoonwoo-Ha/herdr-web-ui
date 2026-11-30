import { chooseKeyBarLayout, KEY_BAR_ITEMS_MAX, KEY_BAR_KEYS, KEY_BAR_PANELS, keyBarItemId, type KeyBarItem } from "./keyBar.ts";

export interface KeyBarEditState {
  keyBarItems: KeyBarItem[];
  keyBarCustomItems: KeyBarItem[] | null;
  keyBarOwnKeys: KeyBarItem[];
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
  ...KEY_BAR_KEYS.map(key).filter((item) => !BASIC_IDS.has(keyBarItemId(item))),
];

const PALETTE_IDS = new Set([...KEY_PALETTE_BASIC, ...KEY_PALETTE_FUNCTION].map(keyBarItemId));

/** a key the person made: a text key, a sequence, a saved combination or a single character */
export function isOwnKey(item: KeyBarItem): boolean {
  return !PALETTE_IDS.has(keyBarItemId(item));
}

/** My keys hold as many keys as a bar: past that the editor makes no new one, and the oldest gives way to a key that leaves the bar */
export const KEY_BAR_OWN_MAX = KEY_BAR_ITEMS_MAX;

function withOwn(own: readonly KeyBarItem[], items: readonly KeyBarItem[]): KeyBarItem[] {
  const ids = new Set(own.map(keyBarItemId));
  const added = items.filter((item) => isOwnKey(item) && !ids.has(keyBarItemId(item)));
  return added.length === 0 ? own as KeyBarItem[] : [...own, ...added].slice(-KEY_BAR_OWN_MAX);
}

/** My keys: the kept ones in the order they were made, then those only the bar holds */
export function ownKeys(state: Pick<KeyBarEditState, "keyBarItems" | "keyBarOwnKeys">): KeyBarItem[] {
  return withOwn(state.keyBarOwnKeys.filter(isOwnKey), state.keyBarItems);
}

export type KeyBarEdit =
  /** a key dropped on the bar: `slot` counts the keys left of the drop, the dropped key not among them */
  | { type: "place"; item: KeyBarItem; slot: number }
  | { type: "shift"; id: string; by: -1 | 1 }
  | { type: "remove"; id: string }
  /** a key of the person's own, gone from the bar, from the custom bar set aside and from My keys */
  | { type: "forget"; id: string }
  | { type: "reset" };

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
      if (!moving && items.length >= KEY_BAR_ITEMS_MAX) return state;
      const slot = Math.max(0, Math.min(edit.slot, others.length));
      const placed = [...others.slice(0, slot), items.find((item) => keyBarItemId(item) === placedId) ?? edit.item, ...others.slice(slot)];
      // a key new to the bar is kept in My keys; a move changes the bar's order and nothing of My keys
      const own = moving ? state.keyBarOwnKeys : withOwn(state.keyBarOwnKeys, [edit.item]);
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
      if (removed === undefined) return state;
      return { ...state, keyBarItems: items.filter((item) => item !== removed), keyBarOwnKeys: withOwn(state.keyBarOwnKeys, [removed]) };
    }
    case "forget": {
      const without = (keys: readonly KeyBarItem[]): KeyBarItem[] => keys.filter((item) => keyBarItemId(item) !== edit.id);
      const kept = without(state.keyBarOwnKeys);
      const left = without(items);
      const aside = state.keyBarCustomItems === null ? null : without(state.keyBarCustomItems);
      if (kept.length === state.keyBarOwnKeys.length && left.length === items.length && aside?.length === state.keyBarCustomItems?.length) return state;
      return { keyBarItems: left, keyBarCustomItems: aside, keyBarOwnKeys: kept };
    }
    case "reset": {
      const chosen = chooseKeyBarLayout("full", items, state.keyBarCustomItems);
      if (sameOrder(chosen.keyBarItems, items)) return state;
      return { ...chosen, keyBarOwnKeys: withOwn(state.keyBarOwnKeys, items) };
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
  after: KeyBarEditState;
}

export function pushUndo(stack: readonly KeyBarUndoStep[], step: KeyBarUndoStep): KeyBarUndoStep[] {
  return [...stack, step].slice(-KEY_BAR_UNDO_MAX);
}

export function sameKeyBarState(a: KeyBarEditState, b: KeyBarEditState): boolean {
  return JSON.stringify([a.keyBarItems, a.keyBarCustomItems, a.keyBarOwnKeys]) === JSON.stringify([b.keyBarItems, b.keyBarCustomItems, b.keyBarOwnKeys]);
}
