import { hcKeyName } from "../../../packages/hc/snapshot.ts";

/** What a program asked of the keys it reads, as its output last set it (KeyModeTracker). */
export interface KeyboardModes {
  /** DECCKM: cursor keys and Home/End without modifiers as SS3 */
  readonly applicationCursor: boolean;
  /** kitty's keyboard protocol flags on the current screen; 0 is legacy */
  readonly kittyFlags: number;
  /** xterm's modifyOtherKeys level; 0 is off */
  readonly modifyOtherKeys: number;
}

const KITTY_DISAMBIGUATE = 1;
const KITTY_EVENT_TYPES = 2;
const KITTY_ALTERNATE_KEYS = 4;
/** disambiguate, event types (a press reads as before) and alternate keys: every flag past these is left to hc */
const KITTY_ENCODED = 0b111;

const SHIFT = 1;
const ALT = 2;
const CTRL = 4;
const MODIFIERS: Readonly<Record<string, number>> = { shift: SHIFT, alt: ALT, ctrl: CTRL };

/** cursor keys and Home/End: CSI or SS3 by DECCKM, `CSI 1 ; m X` with modifiers */
const CURSOR: Readonly<Record<string, string>> = { up: "A", down: "B", right: "C", left: "D", home: "H", end: "F" };
/** keys sent as `CSI n ~` */
const TILDE: Readonly<Record<string, number>> = {
  insert: 2, delete: 3, pageup: 5, pagedown: 6, f5: 15, f6: 17, f7: 18, f8: 19, f9: 20, f10: 21, f11: 23, f12: 24,
};
/**
 * F1-F4: SS3 without modifiers, `CSI 1 ; m X` with them (kitty sends F3 as `CSI 13 ; m ~`). Unmodified ones under any
 * kitty flag are left to hc: kitty describes them in CSI form, and which one a program reads is not guessed here.
 */
const FUNCTION: Readonly<Record<string, string>> = { f1: "P", f2: "Q", f3: "R", f4: "S" };
/** keys that type a control code, by kitty's number for them */
const CONTROL: Readonly<Record<string, number>> = { esc: 27, enter: 13, tab: 9, backspace: 127, space: 32 };
const ALIASES: Readonly<Record<string, string>> = {
  escape: "esc", return: "enter", pgup: "pageup", pgdn: "pagedown", page_up: "pageup", page_down: "pagedown", ins: "insert", del: "delete", plus: "+",
};
/** legacy Ctrl on the ASCII keys that have a control code (kitty's keyboard spec, "Legacy ctrl mapping"), letters aside */
const LEGACY_CTRL: Readonly<Record<string, string>> = {
  "/": "\x1f", "2": "\x00", "3": "\x1b", "4": "\x1c", "5": "\x1d", "6": "\x1e", "7": "\x1f", "8": "\x7f", "?": "\x7f",
  "@": "\x00", "[": "\x1b", "\\": "\x1c", "]": "\x1d", "^": "\x1e", "_": "\x1f", "~": "\x1e",
};

interface Key { readonly name: string; readonly mods: number }

const ONE_CHARACTER = /^.$/su;

/** A herdr key name (`esc`, `ctrl+c`, `C-c`, `shift+tab`, `x`) as a key and its modifier bits; null for one it does not name. */
function parseKey(name: string): Key | null {
  if (ONE_CHARACTER.test(name)) return name >= " " && name !== "\x7f" ? { name, mods: 0 } : null;
  const parts = hcKeyName(name).split("+");
  const last = parts.pop()!;
  let mods = 0;
  for (const part of parts) {
    const bit = MODIFIERS[part];
    if (bit === undefined) return null;
    mods |= bit;
  }
  if (last === "btab") return { name: "tab", mods: mods | SHIFT };
  const key = ALIASES[last] ?? last;
  const known = ONE_CHARACTER.test(key) || Object.hasOwn(CONTROL, key) || Object.hasOwn(CURSOR, key) || Object.hasOwn(TILDE, key) || Object.hasOwn(FUNCTION, key);
  return known ? { name: key, mods } : null;
}

/**
 * The bytes a terminal sends for the herdr key `name` while the program has `modes`, as xterm sends them in legacy
 * mode and kitty's keyboard protocol describes them; null for a key or mode left to hc's `terminal.keys`: a name it
 * does not know, kitty's report-all-keys flags, modifyOtherKeys on a chord of a text key, a shifted symbol whose
 * character depends on the keyboard layout, and a chord no two terminals send alike.
 */
export function encodeKey(name: string, modes: KeyboardModes): string | null {
  const key = parseKey(name);
  if (key === null || (modes.kittyFlags & ~KITTY_ENCODED) !== 0) return null;
  const kitty = (modes.kittyFlags & KITTY_DISAMBIGUATE) !== 0;
  const param = key.mods + 1;
  const cursor = CURSOR[key.name];
  if (cursor !== undefined) return key.mods === 0 ? `${modes.applicationCursor ? "\x1bO" : "\x1b["}${cursor}` : `\x1b[1;${param}${cursor}`;
  const tilde = TILDE[key.name];
  if (tilde !== undefined) return key.mods === 0 ? `\x1b[${tilde}~` : `\x1b[${tilde};${param}~`;
  const fn = FUNCTION[key.name];
  if (fn !== undefined) {
    if (key.mods === 0) return modes.kittyFlags === 0 ? `\x1bO${fn}` : null;
    return kitty && fn === "R" ? `\x1b[13;${param}~` : `\x1b[1;${param}${fn}`;
  }
  if (kitty) return kittyText(key, modes.kittyFlags);
  if (key.mods !== 0 && modes.modifyOtherKeys > 0) return null;
  return legacyText(key);
}

const ARROWS = new Set(["up", "down", "left", "right"]);

/**
 * The bytes for a key Ovis presses by itself, where hc 0.1.23 writes the same ones (measured for every key Pi can be
 * given, a card's keys and Codex's queue keys, in each mode of `modes`): Esc, Space, Shift+Tab, an arrow or a chord of
 * one, in kitty's mode a chord of a text or control key as `CSI code ; m u`, in legacy mode Alt or Ctrl alone with either.
 * Measured on Linux and Windows. ConPTY asks for key records and still hands on these bytes: a program that reads records
 * and one that reads bytes each get what the same key by name gives them.
 * null leaves the key to hc: terminals write the rest unlike each other (function keys, Shift on a letter), or its legacy
 * code is Enter's, Tab's or Esc's own (Ctrl+Enter, Ctrl+I).
 */
export function encodeChord(name: string, modes: KeyboardModes): string | null {
  const bytes = encodeKey(name, modes), key = parseKey(name);
  if (bytes === null || key === null) return null;
  // hc writes kitty's codes for any of its flags
  if (modes.kittyFlags !== 0 && (modes.kittyFlags & KITTY_DISAMBIGUATE) === 0) return null;
  if (key.mods === 0 ? key.name === "esc" || key.name === "space" : key.mods === SHIFT && key.name === "tab") return bytes;
  if (ARROWS.has(key.name)) {
    if (modes.kittyFlags === 0) return bytes;
    // in kitty's mode hc keeps the CSI form with DECCKM on, and names the press where the program asked for event types
    const press = (modes.kittyFlags & KITTY_EVENT_TYPES) !== 0 ? ":1" : "";
    return `\x1b[${key.mods === 0 && press === "" ? "" : `1;${key.mods + 1}${press}`}${CURSOR[key.name]}`;
  }
  if ((modes.kittyFlags & KITTY_DISAMBIGUATE) !== 0) return bytes.startsWith("\x1b[") && bytes.endsWith("u") && !bytes.includes(":") ? bytes : null;
  const typed = ONE_CHARACTER.test(key.name) || Object.hasOwn(CONTROL, key.name);
  return typed && (key.mods === ALT || key.mods === CTRL) && !["\r", "\t", "\x1b"].includes(bytes) ? bytes : null;
}

const letter = (char: string): boolean => /^[a-z]$/.test(char);

/** A text or control key with kitty's disambiguate flag: Esc and every Ctrl or Alt chord as `CSI code ; m u`. */
function kittyText({ name, mods }: Key, flags: number): string | null {
  const param = mods + 1;
  const control = CONTROL[name];
  if (control !== undefined) {
    if (name === "esc") return mods === 0 ? "\x1b[27u" : `\x1b[27;${param}u`;
    // Enter, Tab, Backspace and Space type as before, and Space with Shift is still a space
    if (mods === 0 || (name === "space" && mods === SHIFT)) return legacyText({ name, mods });
    return `\x1b[${control};${param}u`;
  }
  const lower = name.toLowerCase();
  if (mods === 0) return name;
  if (mods === SHIFT) return letter(lower) ? lower.toUpperCase() : null;
  let alternate = "";
  if ((flags & KITTY_ALTERNATE_KEYS) !== 0 && (mods & SHIFT) !== 0) {
    if (!letter(lower)) return null;
    alternate = `:${lower.toUpperCase().codePointAt(0)!}`;
  }
  return `\x1b[${lower.codePointAt(0)!}${alternate};${param}u`;
}

/** A text or control key in legacy mode: ESC before it for Alt, its control code for Ctrl, the shifted letter for Shift. */
function legacyText({ name, mods }: Key): string | null {
  const alt = (mods & ALT) !== 0 ? "\x1b" : "";
  const ctrl = (mods & CTRL) !== 0;
  const shift = (mods & SHIFT) !== 0;
  switch (name) {
    case "esc": return `${alt}\x1b`;
    case "enter": return `${alt}\r`;
    case "backspace": return `${alt}${ctrl ? "\x08" : "\x7f"}`;
    case "tab": return `${alt}${shift ? "\x1b[Z" : "\t"}`;
    case "space": return `${alt}${ctrl ? "\x00" : " "}`;
  }
  const lower = name.toLowerCase();
  if (ctrl && shift) return null;
  if (ctrl) {
    const code = letter(lower) ? String.fromCharCode(lower.charCodeAt(0) - 96) : LEGACY_CTRL[lower];
    return code === undefined ? null : `${alt}${code}`;
  }
  if (shift) return letter(lower) ? `${alt}${lower.toUpperCase()}` : null;
  return `${alt}${name}`;
}
