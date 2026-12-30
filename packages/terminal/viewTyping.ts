import { keepDeleteRepeatText, keyboardNeedsText, restoreDeleteRepeatCaret } from "./deleteRepeat.ts";
import type { GhosttyTerminal } from "./ghostty/terminal.ts";
import { keyBarInputSequence } from "./keyBar.ts";
import { altOtherKeySequence, clipboardKey, controlCode, ctrlEnterSequence, hasModifiers, keyFromData, modifyOtherKeysLevel, navigationSequence, NO_STICKY_MODIFIERS, type StickyModifiers, twoSetKey } from "./keys.ts";
import { isMacPlatform } from "./platform.ts";
import { beforeCursor, cursorRow, echoed, forgetTyped, noteTyped, rememberOnceEchoed } from "./sentHistory.ts";
import { bracketTextForPaste } from "./terminalInput/clipboard.ts";
import { terminalScreen } from "./terminalScreen.ts";

/** How the program in the pane wants its keys: arrows as ESC O (vim, less), and xterm's modifyOtherKeys, 0 when it did not ask. `console`: the agent on a console of Windows, null for another program there. */
export interface KeyModes { arrows: boolean; otherKeys: number; console?: { agent: string | null } | undefined }

const FINAL: Readonly<Record<string, string>> = { ArrowUp: "A", ArrowDown: "B", ArrowRight: "C", ArrowLeft: "D", F1: "P", F2: "Q", F3: "R", F4: "S" };

/** What `key` (one of KEY_BAR_KEYS or one character) sends when it is pressed with `held`. */
export function keyBytes(key: string, held: StickyModifiers, { arrows, otherKeys, console: windows }: KeyModes): string {
  const fixed = /^ctrl-([a-z])$/.exec(key)?.[1];
  if (fixed) return keyBytes(fixed, { ...held, ctrl: true }, { arrows, otherKeys, console: windows });
  const plain = keyBarInputSequence(key, arrows) ?? key;
  if (!hasModifiers(held)) return plain;
  const { ctrl, alt, shift } = held;
  const number = 1 + (shift ? 1 : 0) + (alt ? 2 : 0) + (ctrl ? 4 : 0);
  if (FINAL[key]) return `\x1b[1;${number}${FINAL[key]}`;
  if (/^F\d+$/.test(key)) return plain.replace("~", `;${number}~`);
  const navigation = navigationSequence(key, held);
  if (navigation !== null) return navigation;
  switch (key) {
    // Shift+Enter is the new line of every agent, as Alt+Enter has always been typed
    case "Enter": return ctrl ? ctrlEnterSequence(otherKeys, windows !== undefined, windows?.agent ?? null) ?? plain : "\x1b\r";
    case "Tab": return shift ? "\x1b[Z" : plain;
    // the word: the line editor of Windows' own PowerShell (5.1) reads ^H as this very key, and has no ^W
    case "Backspace": return ctrl ? windows ? "\b" : "\x17" : alt ? "\x1b\x7f" : plain;
    case "Escape": case "BackTab": return plain;
  }
  const letter = shift ? plain.toUpperCase() : plain;
  const control = !ctrl ? null : letter === " " ? "\0" : letter === "/" ? "\x1f" : controlCode(letter);
  if (ctrl && control === null && otherKeys > 0) return `\x1b[27;${number};${letter.codePointAt(0)}~`;
  if (alt && !ctrl) return altOtherKeySequence({ key: letter, shiftKey: shift }, `\x1b${letter}`, otherKeys) ?? `\x1b${letter}`;
  return (alt ? "\x1b" : "") + (control ?? letter);
}

/** Letters that come as close together as this an agent takes for a paste, and an Enter after them for one more line of it. In brackets they are what they are. */
const PASTE_MS: Readonly<Record<string, number>> = { codex: 8 };
const BURST = /^[\p{L}\p{M}\p{N} ]{2,64}$/u;
const KOREAN = /\p{Script=Hangul}/u;
const HANGUL = /^[\u1100-\u11ff\u3130-\u318f\uac00-\ud7af]$/u;

/** An agent takes an Enter right behind a text for one more line of it. */
const ENTER_AFTER_MS = 150;

export interface TypingOptions {
  touch: boolean;
  agent: () => string | null;
  /** it is a console of Windows (keys.ts, ctrlEnterSequence) */
  isConsole: () => boolean;
  /** what the person typed, pasted or clicked, as the program is to read it. `mouse`: it is a report of the mouse; `whole`: a line that is sent, whose Enter comes next */
  typed: (bytes: Uint8Array<ArrayBuffer>, mouse: boolean, whole: boolean) => void;
  /** a key pressed on the terminal: false keeps it from the program */
  key: (event: KeyboardEvent) => boolean;
  /** Ctrl, Alt and Shift held on a key bar for the next key; `used` when that was pressed */
  held: () => StickyModifiers;
  used: () => void;
  /** something was typed with Ctrl or Alt held that is no key, as a whole Korean syllable: it went nowhere, and they are held still */
  noKey: () => void;
  /** where the lines sent here are remembered (sentHistory.ts); a password never is */
  pc: string;
  pane: string;
}

/** What a person types in `term`: said to `options.typed` the way the program reads it. */
export function attachTyping(term: GhosttyTerminal, host: HTMLElement, secret: () => boolean, options: TypingOptions) {
  const text = terminalScreen(term);
  const mac = isMacPlatform(), off: (() => void)[] = [], utf8 = new TextEncoder();
  let otherKeys = 0;
  for (const final of ["m", "n"] as const) term.parser.registerCsiHandler({ prefix: ">", final }, (params) => {
    otherKeys = modifyOtherKeysLevel(otherKeys, final, params);
    return false;
  });
  const modes = (): KeyModes => ({ arrows: term.modes.applicationCursorKeysMode, otherKeys, console: options.isConsole() ? { agent: options.agent() } : undefined });
  const pasteMs = (): number | undefined => term.modes.bracketedPasteMode ? PASTE_MS[options.agent() ?? ""] : undefined;

  // ── What comes out of the engine, and what is said for it ──
  /** the terminal reports by itself too, as that it got the focus: another viewer of the pane has it at the same time */
  let byPerson = false, byMouse = false;
  let pasting = false;
  /** goes out as it is */
  let raw = false;
  /** what the key just pressed is typed as instead */
  let instead: { of: string; by: string } | null = null;
  let syllable = 0;
  const said = (data: string): string | null => {
    const by = instead?.of === data ? instead.by : null;
    instead = null;
    if (by !== null) return by === "\x1b\r" && pasteMs() ? bracketTextForPaste("\r", true) : by;
    if (raw || pasting) return data;
    const held = options.held();
    if ((held.ctrl || held.alt) && KOREAN.test(data) && twoSetKey(data) === undefined) { options.noKey(); return null; }
    const key = hasModifiers(held) ? keyFromData(data) : null;
    if (key !== null) {
      options.used();
      const letter = twoSetKey(key) ?? key, small = letter.length === 1 ? letter.toLowerCase() : letter;
      return keyBytes(small, letter === small ? held : { ...held, shift: true }, modes());
    }
    const within = pasteMs();
    if (!within) return data;
    const now = performance.now(), burst = BURST.test(data) || (HANGUL.test(data) && now - syllable <= within);
    if (HANGUL.test(data)) syllable = now;
    return burst ? bracketTextForPaste(data, true) : data;
  };
  term.onUserInput((mouse) => { byPerson = true; byMouse = mouse; });
  term.onData((data) => {
    if (!byPerson) return;
    byPerson = false;
    const typed = said(data);
    if (typed === null) return;
    if (!byMouse) noteTyped(options.pc, options.pane, typed, secret(), (line) => echoed(beforeCursor(text.active()), line));
    options.typed(utf8.encode(typed), byMouse, whole);
  });
  // a mouse report in the old encoding: one byte a character
  term.onBinary((data) => {
    byPerson = false;
    options.typed(Uint8Array.from(data, (letter) => letter.charCodeAt(0)), true, false);
  });

  // ── Keys the engine types as less than they are ──
  term.onKey(({ key, domEvent: event }) => {
    const { ctrlKey: ctrl, altKey: alt, shiftKey: shift, metaKey: meta } = event;
    instead = null;
    // what an input method keeps for itself comes as 229. Any other key is that key, with a word still open too (Gboard): the engine has sent the word before it
    if (event.keyCode === 229) return;
    const by = event.key === "Enter" && key === "\r" && !alt && !meta && ctrl !== shift ? keyBytes("Enter", { ctrl, alt, shift }, modes())
      : event.key === "Backspace" && !alt && !shift && ctrl && !meta ? keyBytes("Backspace", { ctrl, alt, shift }, modes())
      // the line, as everywhere on a Mac
      : event.key === "Backspace" && !alt && !shift && mac && meta && !ctrl ? "\x15"
      : alt && !ctrl && !meta ? altOtherKeySequence(event, key, otherKeys) : null;
    if (by === null) return;
    const mine = instead = { of: key, by };
    // the key's own data follows at once or never
    queueMicrotask(() => { if (instead === mine) instead = null; });
  });
  term.attachCustomKeyEventHandler((event) => {
    if (!options.key(event)) return false;
    if (!event.ctrlKey || event.altKey || event.metaKey) return true;
    const key = clipboardKey(event.key, event.code);
    // the browser pastes; typed as a key, the agent would paste from the clipboard of its own PC
    if (key === "v") return false;
    if (key !== "c" || !term.hasSelection()) return true;
    if (event.type === "keydown") setTimeout(() => term.clearSelection());
    return false;
  });
  const on = <K extends keyof HTMLElementEventMap>(type: K, listener: (event: HTMLElementEventMap[K]) => void, capture = false): void => {
    host.addEventListener(type, listener, capture);
    off.push(() => host.removeEventListener(type, listener, capture));
  };
  // the engine leaves Cmd and an arrow alone
  on("keydown", (event) => {
    if (!mac || event.defaultPrevented || event.keyCode === 229 || !event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    const to = { ArrowLeft: "\x01", ArrowRight: "\x05" }[event.key];
    if (!to) return;
    event.preventDefault();
    type(to);
  });
  // the engine's own way with it does not know that it is a paste and no key, for which Ctrl may be held
  on("paste", (event) => {
    const pasted = event.clipboardData?.getData("text/plain");
    if (!pasted) return;
    event.preventDefault();
    event.stopPropagation();
    paste(pasted);
  }, true);

  // the engine empties its field when the focus goes, and would lose the last word of a keyboard that composes
  on("blur", () => term.commitComposition(), true);

  /** the keyboard holds a word */
  let composing = false;
  on("compositionstart", () => { composing = true; }, true);
  on("compositionend", () => { composing = false; }, true);
  /** The keyboard begins a new word, and stays up. */
  const letGo = (): void => { term.blur(); term.focus(); };
  /** What is being composed goes out as it is, and the keyboard has done with it: it would come once more with its next letter. */
  const commit = (): void => {
    term.commitComposition();
    if (composing) letGo();
  };

  // A phone's keyboard keeps a word to itself until it is whole, and Safari a Korean syllable. With Ctrl or Alt held its
  // first letter is the key, and counts as sent; the keyboard then begins a new word, and stays up.
  on("input", (event) => {
    if (!(event instanceof InputEvent) || (event.inputType !== "insertCompositionText" && event.inputType !== "insertText")) return;
    const held = options.held(), field = term.textarea!, letter = term.unsentComposition();
    if (!(held.ctrl || held.alt) || letter !== event.data || field.selectionEnd !== field.value.length || !(/^[a-zA-Z]$/.test(letter) || KOREAN.test(letter))) return;
    // Safari's syllable is the engine's own to end. A word the keyboard still holds is not, and may come once more
    if (event.inputType === "insertText") term.commitComposition();
    else {
      term.flushCommits();
      term.input(letter);
      term.markCompositionSent();
    }
    letGo();
  });

  // an iPhone repeats a held ⌫ only in a field that has text and wraps
  const field = term.textarea!;
  if (keyboardNeedsText(navigator)) {
    field.style.whiteSpace = "pre-wrap";
    const keep = (event: Event): void => {
      if (composing || ((event instanceof KeyboardEvent || event instanceof InputEvent) && event.isComposing)) return;
      if (event.type !== "input") restoreDeleteRepeatCaret(field);
      if (!(event instanceof KeyboardEvent && event.keyCode === 229)) keepDeleteRepeatText(field);
    };
    for (const type of ["focus", "keydown", "input"]) {
      field.addEventListener(type, keep, true);
      off.push(() => field.removeEventListener(type, keep, true));
    }
  }

  const type = (bytes: string): void => {
    // a syllable still being composed comes before it
    commit();
    raw = true;
    try { term.input(bytes); } finally { raw = false; }
  };
  const paste = (pasted: string): void => {
    // a word whose end is still to come would be lost with what stands in the field
    commit();
    pasting = true;
    try { term.paste(pasted); } finally { pasting = false; }
  };
  const press = (key: string, held: StickyModifiers): void => type(keyBytes(key, held, modes()));
  let sent: Promise<void> = Promise.resolve(), over = false, whole = false;
  return {
    type, paste, press, commit,
    /** Settles once the Enter of the last line is out. */
    sent: (): Promise<void> => sent,
    /** A whole line, and the Enter that ends it. One that was pasted may bring that end along: a second Enter could say yes to what the line asks. */
    send: (written: string): void => {
      const line = written.replace(/(?:\r\n?|\n)$/, ""), from = cursorRow(term);
      whole = true;
      try { if (line.includes("\n") || options.agent()) paste(line); else type(line); } finally { whole = false; }
      forgetTyped(options.pane);
      const enter = (): void => press("Enter", NO_STICKY_MODIFIERS);
      if (options.agent()) sent = new Promise((done) => { setTimeout(() => {
        // also of a line that was the last thing done here
        if (over) options.typed(utf8.encode("\r"), false, false); else enter();
        done();
      }, ENTER_AFTER_MS); });
      else enter();
      if (!secret()) rememberOnceEchoed(term, options.pc, line, from);
    },
    /** before a whole new screen, which says anew what the program asked for */
    reset: (): void => { otherKeys = 0; },
    /** what it asked for that the engine does not know of, in its own words */
    asked: (): string => otherKeys > 0 ? `\x1b[>4;${otherKeys}m` : "",
    detach: (): void => {
      over = true;
      for (const undo of off) undo();
    },
  };
}
