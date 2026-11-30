import { keySequence, type KeyBarExtra, type KeyBarKey, type StickyModifiers } from "./keys.ts";

export interface KeyBarKeyItem {
  type: "key";
  key: string;
  modifiers?: StickyModifiers;
}

/** one key of a key sequence: its modifiers are its own, never the held ones */
export interface KeyBarStep {
  key: string;
  modifiers: StickyModifiers;
}

/** a key that opens a small panel over the bar instead of typing */
export type KeyBarPanel = "arrows" | "replies";
export const KEY_BAR_PANELS: readonly KeyBarPanel[] = ["arrows", "replies"];

export type KeyBarItem =
  | { type: "modifier"; modifier: keyof StickyModifiers }
  | { type: "panel"; panel: KeyBarPanel }
  /** keys sent one after another from one press, such as a multiplexer's Ctrl+B then T */
  | { type: "steps"; steps: KeyBarStep[] }
  | KeyBarKeyItem;

export const KEY_BAR_ITEMS_MAX = 32;
export const KEY_BAR_STEPS_MAX = 4;

/** Ctrl+U: kills the line before the cursor in a shell, readline and the agents' prompts */
export const CLEAR_LINE_KEY: KeyBarKeyItem = { type: "key", key: "u", modifiers: { ctrl: true, alt: false, shift: false } };

/** the steps of a sequence as the key presses the bar sends, in order */
export function keyBarStepItems(steps: readonly KeyBarStep[]): KeyBarKeyItem[] {
  return steps.map((step) => ({ type: "key", key: step.key, modifiers: { ...step.modifiers } }));
}

export const KEY_BAR_KEYS: readonly string[] = [
  "Escape", "Tab", "Enter", "BackTab", "Backspace", "Delete", "Insert",
  "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown",
  "ctrl-c", "ctrl-d", "ctrl-z", "pipe", "tilde", "slash",
  "F1", "F2", "F3", "F4", "F5", "F6", "F7", "F8", "F9", "F10", "F11", "F12",
];

function isScalarKey(key: string): boolean {
  if ([...key].length !== 1) return false;
  const code = key.codePointAt(0)!;
  return code >= 0x20 && !(code >= 0x7f && code <= 0x9f)
    && !(code >= 0xd800 && code <= 0xdfff) && (key === " " || key.trim() !== "");
}

export function keyBarInputSequence(key: string, applicationCursorKeys: boolean): string | null {
  if (isScalarKey(key)) return key;
  if (/^F(?:[1-9]|1[0-2])$/.test(key)) {
    const number = Number(key.slice(1));
    if (number <= 4) return `\x1bO${["P", "Q", "R", "S"][number - 1]}`;
    return `\x1b[${[15, 17, 18, 19, 20, 21, 23, 24][number - 5]}~`;
  }
  return KEY_BAR_KEYS.includes(key) ? keySequence(key as KeyBarKey, applicationCursorKeys) : null;
}

export function migrateKeyBarItems(extras: readonly KeyBarExtra[]): KeyBarItem[] {
  const has = (extra: KeyBarExtra): boolean => extras.includes(extra);
  const items: KeyBarItem[] = [{ type: "key", key: "Escape" }, { type: "key", key: "Tab" }];
  if (has("shift-tab")) items.push({ type: "key", key: "BackTab" });
  items.push({ type: "modifier", modifier: "ctrl" });
  if (has("alt")) items.push({ type: "modifier", modifier: "alt" });
  items.push({ type: "modifier", modifier: "shift" }, { type: "key", key: "Enter" });
  for (const key of ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]) items.push({ type: "key", key });
  if (has("home-end")) items.push({ type: "key", key: "Home" }, { type: "key", key: "End" });
  if (has("page-up-down")) items.push({ type: "key", key: "PageUp" }, { type: "key", key: "PageDown" });
  items.push({ type: "key", key: "ctrl-c" });
  for (const key of ["ctrl-d", "ctrl-z", "pipe", "tilde", "slash"] as const) {
    if (has(key)) items.push({ type: "key", key });
  }
  return items;
}

export const DEFAULT_KEY_BAR_ITEMS: KeyBarItem[] = [
  { type: "key", key: "Escape" }, { type: "key", key: "Tab" }, { type: "key", key: "ctrl-c" },
  { type: "modifier", modifier: "ctrl" }, { type: "modifier", modifier: "alt" }, { type: "modifier", modifier: "shift" },
  { type: "key", key: "Enter" },
  { type: "key", key: "ArrowUp" }, { type: "key", key: "ArrowDown" }, { type: "key", key: "ArrowLeft" }, { type: "key", key: "ArrowRight" },
];

/**
 * Lean: one floating row on a phone. The arrows, Enter, Backspace and ^C are one tap away on the
 * Arrow pad, the saved replies on Quick replies; Paste, the mic and the keyboard control follow.
 */
export const KEY_BAR_LEAN_ITEMS: KeyBarItem[] = [
  { type: "modifier", modifier: "ctrl" }, { type: "key", key: "Escape" }, { type: "key", key: "Tab" },
  { type: "panel", panel: "arrows" }, { type: "panel", panel: "replies" },
];

/** Settings' key bar layouts: two fixed ones, and Custom for whatever the editor holds */
export type KeyBarLayout = "lean" | "full" | "custom";
export const KEY_BAR_LAYOUT_ITEMS: Readonly<Record<Exclude<KeyBarLayout, "custom">, readonly KeyBarItem[]>> = {
  lean: KEY_BAR_LEAN_ITEMS,
  full: DEFAULT_KEY_BAR_ITEMS,
};

function sameItems(a: readonly KeyBarItem[], b: readonly KeyBarItem[]): boolean {
  return a.length === b.length && a.every((item, index) => keyBarItemId(item) === keyBarItemId(b[index]!));
}

export function keyBarLayoutOf(items: readonly KeyBarItem[]): KeyBarLayout {
  if (sameItems(items, KEY_BAR_LEAN_ITEMS)) return "lean";
  if (sameItems(items, DEFAULT_KEY_BAR_ITEMS)) return "full";
  return "custom";
}

/**
 * What choosing a layout writes. A custom bar is kept aside whenever a fixed layout replaces it, and
 * Custom brings it back, so trying Lean never loses a bar someone built.
 */
export function chooseKeyBarLayout(layout: KeyBarLayout, items: readonly KeyBarItem[], saved: readonly KeyBarItem[] | null): { keyBarItems: KeyBarItem[]; keyBarCustomItems: KeyBarItem[] | null } {
  const kept = keyBarLayoutOf(items) === "custom" ? [...items] : saved === null ? null : [...saved];
  if (layout === "custom") return { keyBarItems: kept ?? [...items], keyBarCustomItems: kept };
  return { keyBarItems: [...KEY_BAR_LAYOUT_ITEMS[layout]], keyBarCustomItems: kept };
}

export function keyBarItemId(item: KeyBarItem): string {
  if (item.type === "modifier") return `modifier:${item.modifier}`;
  if (item.type === "panel") return `panel:${item.panel}`;
  if (item.type === "steps") return `steps:${item.steps.map((step) => keyBarItemId({ type: "key", ...step })).join(",")}`;
  const modifiers = item.modifiers;
  const policy = modifiers === undefined ? "held" : `${Number(modifiers.ctrl)}${Number(modifiers.alt)}${Number(modifiers.shift)}`;
  return `key:${JSON.stringify(item.key)}:${policy}`;
}

const CAPS: Readonly<Record<string, string>> = {
  Escape: "Esc", BackTab: "⇧Tab", Backspace: "⌫", Delete: "Del", Insert: "Ins",
  ArrowUp: "↑", ArrowDown: "↓", ArrowLeft: "←", ArrowRight: "→", PageUp: "PgUp", PageDown: "PgDn",
  "ctrl-c": "^C", "ctrl-d": "^D", "ctrl-z": "^Z", pipe: "|", tilde: "~", slash: "/", " ": "Space",
};

export function keyBarItemLabel(item: KeyBarItem): string {
  if (item.type === "modifier") return ({ ctrl: "Ctrl", alt: "Alt", shift: "Shift" })[item.modifier];
  if (item.type === "panel") return ({ arrows: "✥", replies: "⚡" })[item.panel];
  if (item.type === "steps") return item.steps.map((step) => keyBarItemLabel({ type: "key", ...step })).join(", ");
  const cap = CAPS[item.key] ?? item.key;
  if (item.modifiers === undefined) return cap;
  return [item.modifiers.ctrl && "Ctrl", item.modifiers.alt && "Alt", item.modifiers.shift && "Shift", cap].filter(Boolean).join("+");
}

function sanitizeItem(raw: unknown): KeyBarItem | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  if (record["type"] === "modifier") {
    const modifier = record["modifier"];
    return modifier === "ctrl" || modifier === "alt" || modifier === "shift" ? { type: "modifier", modifier } : null;
  }
  if (record["type"] === "panel") {
    const panel = KEY_BAR_PANELS.find((candidate) => candidate === record["panel"]);
    return panel === undefined ? null : { type: "panel", panel };
  }
  if (record["type"] === "steps") {
    const rawSteps = record["steps"];
    if (!Array.isArray(rawSteps) || rawSteps.length < 2 || rawSteps.length > KEY_BAR_STEPS_MAX) return null;
    const steps: KeyBarStep[] = [];
    for (const rawStep of rawSteps) {
      const step = sanitizeKey(rawStep);
      if (step === null) return null;
      steps.push({ key: step.key, modifiers: step.modifiers ?? { ctrl: false, alt: false, shift: false } });
    }
    return { type: "steps", steps };
  }
  if (record["type"] !== "key") return null;
  return sanitizeKey(record);
}

function sanitizeKey(raw: unknown): KeyBarKeyItem | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const key = record["key"];
  if (typeof key !== "string" || keyBarInputSequence(key, false) === null) return null;
  if (record["modifiers"] === undefined) return { type: "key", key };
  const rawModifiers = record["modifiers"];
  if (typeof rawModifiers !== "object" || rawModifiers === null || Array.isArray(rawModifiers)) return null;
  const modifiers = rawModifiers as Record<string, unknown>;
  return { type: "key", key, modifiers: { ctrl: modifiers["ctrl"] === true, alt: modifiers["alt"] === true, shift: modifiers["shift"] === true } };
}

/** Keep explicit removals/order; malformed entries cannot inject text blocks or terminal sequences. */
export function sanitizeKeyBarItems(raw: unknown, fallback: readonly KeyBarItem[] = DEFAULT_KEY_BAR_ITEMS): KeyBarItem[] {
  const items = Array.isArray(raw) ? raw : fallback;
  const result: KeyBarItem[] = [];
  const seen = new Set<string>();
  for (const rawItem of items) {
    const item = sanitizeItem(rawItem);
    if (!item) continue;
    const id = keyBarItemId(item);
    if (seen.has(id)) continue;
    seen.add(id);
    result.push(item);
    if (result.length === KEY_BAR_ITEMS_MAX) break;
  }
  return result;
}
