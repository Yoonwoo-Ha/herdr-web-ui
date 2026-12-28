import { keySequence, sanitizeKeyBarExtras, type KeyBarExtra, type KeyBarKey, type StickyModifiers } from "./keys.ts";

export interface KeyBarKeyItem {
  type: "key";
  key: string;
  modifiers?: StickyModifiers;
  /** the person's own name for the key, drawn on its cap */
  label?: string;
}

/** one key of a key sequence: its modifiers are its own, never the held ones */
export interface KeyBarStep {
  key: string;
  modifiers: StickyModifiers;
}

/** a key that opens a small panel over the bar instead of typing */
export type KeyBarPanel = "arrows" | "replies" | "history";
export const KEY_BAR_PANELS: readonly KeyBarPanel[] = ["arrows", "replies", "history"];

/** a button of a touch screen's bar that types nothing or sends Enter: the Input line switch, Paste, Attach files and Send (KeyBar.tsx) */
export type KeyBarControl = "direct" | "paste" | "attach" | "send";
export const KEY_BAR_CONTROLS: readonly KeyBarControl[] = ["direct", "paste", "attach", "send"];

/** a key of the person's own that types its text, and presses Enter after it when `enter` is on */
export interface KeyBarTextItem {
  type: "text";
  text: string;
  enter: boolean;
  label?: string;
}

export type KeyBarItem =
  | { type: "modifier"; modifier: keyof StickyModifiers }
  | { type: "panel"; panel: KeyBarPanel }
  | { type: "control"; control: KeyBarControl }
  /** keys sent one after another from one press, such as a multiplexer's Ctrl+B then T */
  | { type: "steps"; steps: KeyBarStep[]; label?: string }
  | KeyBarTextItem
  | KeyBarKeyItem;

export const KEY_BAR_ITEMS_MAX = 64;
export const KEY_BAR_STEPS_MAX = 4;
/** a text key's text: one line, no control characters, so it can never carry a terminal sequence */
export const KEY_BAR_TEXT_MAX = 500;
export const KEY_BAR_LABEL_MAX = 16;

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

const FULL_KEYS_BEFORE_HISTORY: KeyBarItem[] = [
  { type: "key", key: "Escape" }, { type: "key", key: "Tab" }, { type: "key", key: "ctrl-c" },
  { type: "modifier", modifier: "ctrl" }, { type: "modifier", modifier: "alt" }, { type: "modifier", modifier: "shift" },
  { type: "key", key: "Enter" },
  { type: "key", key: "ArrowUp" }, { type: "key", key: "ArrowDown" }, { type: "key", key: "ArrowLeft" }, { type: "key", key: "ArrowRight" },
];
const LEAN_START: KeyBarItem[] = [{ type: "modifier", modifier: "ctrl" }, { type: "key", key: "Escape" }];
const TAB_KEY: KeyBarItem = { type: "key", key: "Tab" };
const ARROW_PAD: KeyBarItem = { type: "panel", panel: "arrows" };
const REPLIES_KEY: KeyBarItem = { type: "panel", panel: "replies" };
const LEAN_KEYS_BEFORE_HISTORY = [...LEAN_START, TAB_KEY, ARROW_PAD, REPLIES_KEY];
const HISTORY_KEY: KeyBarItem = { type: "panel", panel: "history" };
const FULL_KEYS_BEFORE_CONTROLS: KeyBarItem[] = [...FULL_KEYS_BEFORE_HISTORY, HISTORY_KEY];
const LEAN_KEYS_BEFORE_CONTROLS: KeyBarItem[] = [...LEAN_KEYS_BEFORE_HISTORY, HISTORY_KEY];
const [DIRECT_KEY, PASTE_KEY, ATTACH_KEY, SEND_KEY] = KEY_BAR_CONTROLS.map((control): KeyBarItem => ({ type: "control", control }));
const FULL_KEYS_BEFORE_SEND: KeyBarItem[] = [PASTE_KEY!, ATTACH_KEY!, ...FULL_KEYS_BEFORE_CONTROLS];
const LEAN_KEYS_BEFORE_SEND: KeyBarItem[] = [...LEAN_KEYS_BEFORE_CONTROLS, PASTE_KEY!, ATTACH_KEY!];

const LEAN_BEFORE_INPUT_LINE: KeyBarItem[] = [...LEAN_KEYS_BEFORE_SEND, SEND_KEY!];

export const KEY_BAR_FULL_ITEMS: KeyBarItem[] = [...FULL_KEYS_BEFORE_SEND, SEND_KEY!];

export const KEY_BAR_LEAN_ITEMS: KeyBarItem[] = [
  ...LEAN_START, DIRECT_KEY!, ARROW_PAD, TAB_KEY, REPLIES_KEY, HISTORY_KEY, PASTE_KEY!, ATTACH_KEY!, SEND_KEY!,
];

/** the layout a device starts on, and the one Restore defaults brings back */
export const DEFAULT_KEY_BAR_LAYOUT = "lean" satisfies KeyBarLayout;
export const DEFAULT_KEY_BAR_ITEMS: KeyBarItem[] = KEY_BAR_LEAN_ITEMS;

/**
 * A bar stored before the History key existed that is exactly one of the two fixed layouts gets the
 * key, so it stays that layout. Read only from a record that has not been saved since (settings.ts):
 * a bar the person took History out of stays without it. The bar's own keys are kept, names they were given included.
 */
export function withHistoryKey(items: readonly KeyBarItem[]): KeyBarItem[] {
  if (sameItems(items, FULL_KEYS_BEFORE_HISTORY) || sameItems(items, LEAN_KEYS_BEFORE_HISTORY)) return [...items, HISTORY_KEY];
  return [...items];
}

/**
 * A bar stored before the Input line switch, Paste and Attach files were keys of it, when the bar drew
 * them itself: Lean's Paste and Attach files at its end and Basic's at its start, and any other bar's
 * all three at its start. Read only from a record not saved since (settings.ts): one the person
 * took them out of stays without them. A bar that holds any of the three is this build's, and stays as it is.
 * The bar's own keys are kept, names they were given included, and the three take only the room a full bar has
 * left: none of the person's keys is pushed off for them.
 */
export function withControls(items: readonly KeyBarItem[]): KeyBarItem[] {
  if (items.some((item) => item.type === "control")) return [...items];
  if (sameItems(items, LEAN_KEYS_BEFORE_CONTROLS)) return [...items, PASTE_KEY!, ATTACH_KEY!];
  if (sameItems(items, FULL_KEYS_BEFORE_CONTROLS)) return [PASTE_KEY!, ATTACH_KEY!, ...items];
  return [...[DIRECT_KEY!, PASTE_KEY!, ATTACH_KEY!].slice(0, Math.max(0, KEY_BAR_ITEMS_MAX - items.length)), ...items];
}

/**
 * A bar stored before the Send key existed that is one of the two fixed layouts gets Send at its
 * end, so it stays that layout. Read only from a record not saved since (settings.ts): a bar the
 * person took Send off stays without it.
 */
export function withSendKey(items: readonly KeyBarItem[]): KeyBarItem[] {
  if (sameItems(items, FULL_KEYS_BEFORE_SEND) || sameItems(items, LEAN_KEYS_BEFORE_SEND)) return [...items, SEND_KEY!];
  return [...items];
}

export function withInputLineKey(items: KeyBarItem[]): KeyBarItem[] {
  if (!sameItems(items, LEAN_BEFORE_INPUT_LINE) || items.some((item) => item.type === "key" && item.label !== undefined)) return items;
  return [...KEY_BAR_LEAN_ITEMS];
}

/** Settings' key bar layouts: two fixed ones, and Custom for whatever the editor holds */
export type KeyBarLayout = "lean" | "full" | "custom";
export const KEY_BAR_LAYOUT_ITEMS: Readonly<Record<Exclude<KeyBarLayout, "custom">, readonly KeyBarItem[]>> = {
  lean: KEY_BAR_LEAN_ITEMS,
  full: KEY_BAR_FULL_ITEMS,
};

function sameItems(a: readonly KeyBarItem[], b: readonly KeyBarItem[]): boolean {
  return a.length === b.length && a.every((item, index) => keyBarItemId(item) === keyBarItemId(b[index]!));
}

export function keyBarLayoutOf(items: readonly KeyBarItem[]): KeyBarLayout {
  if (sameItems(items, KEY_BAR_LEAN_ITEMS)) return "lean";
  if (sameItems(items, KEY_BAR_FULL_ITEMS)) return "full";
  return "custom";
}

/** how a Custom bar is drawn: as Basic is, a bar the screen's width, or as Lean is, one rounded row floating over the keyboard */
export type KeyBarCustomStyle = Exclude<KeyBarLayout, "custom">;
export const KEY_BAR_CUSTOM_STYLES: readonly KeyBarCustomStyle[] = ["lean", "full"];

/** whether the bar floats over the keyboard as a rounded row: Lean's does, and a Custom bar drawn in Lean's style */
export function keyBarFloats(items: readonly KeyBarItem[], customStyle: KeyBarCustomStyle): boolean {
  const layout = keyBarLayoutOf(items);
  return layout === "lean" || (layout === "custom" && customStyle === "lean");
}

/**
 * Low-level layout bar transition. A custom bar is kept aside whenever a fixed layout replaces it, and
 * Custom brings it back, so trying Lean never loses a bar someone built. UI layout switches go through
 * `editKeyBar` (`{ type: "layout" }`) so own keys are preserved in `keyBarOwnKeys` and `KEY_BAR_OWN_MAX` is enforced.
 */
export function chooseKeyBarLayout(layout: KeyBarLayout, items: readonly KeyBarItem[], saved: readonly KeyBarItem[] | null): { keyBarItems: KeyBarItem[]; keyBarCustomItems: KeyBarItem[] | null } {
  const kept = keyBarLayoutOf(items) === "custom" ? [...items] : saved === null ? null : [...saved];
  if (layout === "custom") return { keyBarItems: kept ?? [...items], keyBarCustomItems: kept };
  return { keyBarItems: [...KEY_BAR_LAYOUT_ITEMS[layout]], keyBarCustomItems: kept };
}

export function keyBarItemId(item: KeyBarItem): string {
  if (item.type === "modifier") return `modifier:${item.modifier}`;
  if (item.type === "panel") return `panel:${item.panel}`;
  if (item.type === "control") return `control:${item.control}`;
  if (item.type === "steps") return `steps:${item.steps.map((step) => keyBarItemId({ type: "key", ...step })).join(",")}`;
  if (item.type === "text") return `text:${JSON.stringify(item.text)}:${Number(item.enter)}`;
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
  if (item.type === "panel") return ({ arrows: "✥", replies: "⚡", history: "↺" })[item.panel];
  if (item.type === "control") return ({ direct: "Input line", paste: "Paste", attach: "Attach", send: "Send" })[item.control];
  if (item.label !== undefined) return item.label;
  if (item.type === "text") return item.text;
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
  if (record["type"] === "control") {
    const control = KEY_BAR_CONTROLS.find((candidate) => candidate === record["control"]);
    return control === undefined ? null : { type: "control", control };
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
    return withLabel({ type: "steps", steps }, record["label"]);
  }
  if (record["type"] === "text") {
    const text = record["text"];
    if (!isKeyBarText(text)) return null;
    return withLabel({ type: "text", text, enter: record["enter"] === true }, record["label"]);
  }
  if (record["type"] !== "key") return null;
  const key = sanitizeKey(record);
  return key === null ? null : withLabel(key, record["label"]);
}

/** a text key's text: printable, on one line, and short */
export function isKeyBarText(text: unknown): text is string {
  return typeof text === "string" && text.trim() !== "" && text.length <= KEY_BAR_TEXT_MAX && !/[\x00-\x1f\x7f-\x9f]/.test(text);
}

/** a cap's own name: printable, trimmed, at most KEY_BAR_LABEL_MAX code points; empty is no name */
export function keyBarLabel(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const label = Array.from(raw.replace(/[\x00-\x1f\x7f-\x9f]/g, "").trim()).slice(0, KEY_BAR_LABEL_MAX).join("").trim();
  return label === "" ? undefined : label;
}

function withLabel<T extends KeyBarItem>(item: T, raw: unknown): T {
  const label = keyBarLabel(raw);
  return label === undefined ? item : { ...item, label };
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

/**
 * The key bar with its panel keys and key sequences, and the custom bar kept aside, in a key of its
 * own: an older tab's sanitizer would drop those entries from the settings record and save it back
 * without them. The record keeps the plain keys and modifiers as that older code's mirror.
 */
export const KEY_BAR_STORAGE_KEY = "ovis:key-bar";
/** marks that this device has saved a key bar since the Send control existed, under its own key so an older tab cannot re-add a removed Send */
export const KEY_BAR_SEND_STORAGE_KEY = "ovis:key-bar-send";
export const KEY_BAR_INPUT_LINE_STORAGE_KEY = "ovis:key-bar-input-line";

/** what a tab older than the panel keys, sequences, text keys and key names reads back as it wrote it */
export function plainKeyBarItems(items: readonly KeyBarItem[]): KeyBarItem[] {
  return items.filter((item) => (item.type === "key" && item.label === undefined) || item.type === "modifier");
}

/** the bar the settings record itself holds, the only place for it before KEY_BAR_STORAGE_KEY */
export function recordedKeyBar(record: Readonly<Record<string, unknown>>): StoredKeyBar {
  const extras = record["keyBarExtras"], custom = record["keyBarCustomItems"];
  return {
    keyBarItems: sanitizeKeyBarItems(record["keyBarItems"], Array.isArray(extras) ? migrateKeyBarItems(sanitizeKeyBarExtras(extras, [])) : DEFAULT_KEY_BAR_ITEMS),
    keyBarCustomItems: Array.isArray(custom) ? sanitizeKeyBarItems(custom, []) : null,
  };
}

export interface StoredKeyBar { keyBarItems: KeyBarItem[]; keyBarCustomItems: KeyBarItem[] | null }

/**
 * The bar of this device; `read` gives what is stored under a key. The settings record holds a bar (`recorded`) whose
 * plain keys differ from the mirror this code wrote: an older tab edited the bar, and its edit wins. A record without
 * one (`inRecord` false) has nothing to say about the bar.
 * A bar not saved since the History key came (no `history` mark) that is one of the fixed layouts gets it (withHistoryKey).
 * A bar no tab of this build wrote (no `controls` mark: an older tab's save drops the mark with the Input line switch,
 * Paste and Attach files, which it draws itself) gets those three where that tab drew them (withControls).
 */
export function storedKeyBar(read: (key: string) => unknown, recorded: StoredKeyBar, inRecord: boolean): StoredKeyBar {
  const stored = read(KEY_BAR_STORAGE_KEY);
  const withAllControls = (items: KeyBarItem[] | null): KeyBarItem[] | null => items === null ? null : withControls(items);
  const withSend = (items: KeyBarItem[] | null): KeyBarItem[] | null => items === null ? null : withSendKey(items);
  if (typeof stored !== "object" || stored === null || !Array.isArray((stored as { items?: unknown }).items)) {
    return { keyBarItems: withInputLineKey(withSendKey(withControls(withHistoryKey(recorded.keyBarItems)))), keyBarCustomItems: withSend(withAllControls(recorded.keyBarCustomItems)) };
  }
  const { items: storedItems, custom, history, controls, send, inputLine } = stored as Record<string, unknown>;
  const { keyBarItems, keyBarCustomItems } = recordedKeyBar({ keyBarItems: storedItems, keyBarCustomItems: custom });
  const hasSend = send === true || read(KEY_BAR_SEND_STORAGE_KEY) === true;
  const hasInputLine = inputLine === true || read(KEY_BAR_INPUT_LINE_STORAGE_KEY) === true;
  const olderEdit = inRecord && JSON.stringify(plainKeyBarItems(keyBarItems)) !== JSON.stringify(plainKeyBarItems(recorded.keyBarItems));
  const items = olderEdit ? recorded.keyBarItems : keyBarItems;
  const withHistory = history === true ? items : withHistoryKey(items);
  const withControlsApplied = controls === true && !olderEdit ? withHistory : withControls(withHistory);
  const customWithControls = controls === true ? keyBarCustomItems : withAllControls(keyBarCustomItems);
  const withSendApplied = hasSend && !olderEdit ? withControlsApplied : withSendKey(withControlsApplied);
  return {
    keyBarItems: hasInputLine && !olderEdit ? withSendApplied : withInputLineKey(withSendApplied),
    keyBarCustomItems: hasSend ? customWithControls : withSend(customWithControls),
  };
}
