import type { BrowserInput } from "../../../../packages/wire/v1.ts";
import { nameOf } from "../key-name.ts";
import { asksMenu, MAC } from "../keys.ts";
import type { Seen } from "./browser-line.ts";

type Key = Extract<BrowserInput, { type: "key" }>;
type Pointer = Extract<BrowserInput, { type: "pointer" }>;
type Held = NonNullable<Key["held"]>;

/** What becomes of what a person does with the picture of a page. */
export interface Hands {
  /** Whether the page was told of it: it is not where nobody here has it. */
  say: (word: BrowserInput) => boolean;
  /** What is drawn of it now. */
  seen: () => Seen;
  /** What the buttons over the page do as well. */
  ask: (what: { type: "back" | "forward" | "reload" }) => void;
  /** To the address of the page. */
  leave: () => void;
  /** Puts what is marked there into the clipboard, which a browser allows for the key that is pressed just now. */
  copy: () => void;
  /** Such a text is not pasted. */
  tooLong: () => void;
  /** How many pixels of the page go into one of its picture. */
  scale: () => number;
  /** It is used with a finger, whose press brings no keyboard: that covers half of the page, and is asked for. */
  finger: boolean;
}

/** Hangul, of which Safari on a Mac does not say while it is written: the last of it may become another syllable with the next key. */
const SYLLABLE = /[\u3131-\u318e\uac00-\ud7a3]$/;
/** The keys without a letter that are the page's. Any other is for this browser, its system, or an input method. */
const NAMED = /^(?:Arrow\w+|Page\w+|Home|End|Insert|Delete|Backspace|Tab|Enter|Escape|ContextMenu|Shift|Control|Alt|F(?:\d|10))$/;
/** Their numbers, where an input method has put its own in the place of one. */
const NUMBERS: Readonly<Record<string, number>> = { Backspace: 8, Tab: 9, Enter: 13, Escape: 27, PageUp: 33, PageDown: 34, End: 35, Home: 36, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Delete: 46 };
const METHOD = 229;
/** What the key for shortcuts does in this browser or its system, and never in a page: how large all is shown, tabs and windows. */
const BROWSERS = MAC ? /^[-+=0-9,`hmnqtw]$/ : /^[-+=0-9ntw]$/;
/** Firefox turns a wheel by lines. */
const LINE_PX = 16, FAR_PX = 10_000;
/** A text goes in pieces of so many letters, and not at all where it has more than the PC takes at a time (packages/api/browser.ts). */
const PIECE = 100_000, MOST = 500_000;
/** The buttons of a mouse, as a browser numbers one of them, are these bits where it tells all that are down. */
const BITS = [1, 4, 2, 8, 16];

/** The keys that are held with something. `command` is the one for shortcuts. */
const heldOf = ({ altKey, ctrlKey, metaKey, shiftKey }: MouseEvent | KeyboardEvent): Held =>
  ([["alt", altKey], ["shift", shiftKey], ["command", MAC ? metaKey : ctrlKey], ["ctrl", MAC && ctrlKey]] as const).flatMap(([name, is]) => is ? [name] : []);

/**
 * Takes the mouse over `canvas`, which shows a page of the PC, and the keys of `fields`, which nobody sees and of which one
 * has them at a time: an input method needs one to write in, and the browser one to paste into. The page is told all of it as this browser would tell it.
 */
export function drives(canvas: HTMLElement, fields: readonly HTMLTextAreaElement[], { say, seen, ask, leave, copy, tooLong, scale, finger }: Hands): () => void {
  const over = new AbortController(), { signal } = over;
  const on = <K extends keyof HTMLElementEventMap>(target: EventTarget, type: K, hear: (event: HTMLElementEventMap[K]) => void): void => { target.addEventListener(type, hear as EventListener, { signal, passive: false }); };

  /** The one that is written in now. */
  let field = fields[0]!;
  const hears = <K extends keyof HTMLElementEventMap>(type: K, hear: (event: HTMLElementEventMap[K]) => void): void => { for (const one of fields) on(one, type, (event) => { if (one === field) hear(event); }); };

  /** Says what they begin there, for what they see: where that is nothing there is nothing to press, nor to write in. A press alone is for that page and no other: somebody types on while the next one comes. */
  const begin = (word: Extract<BrowserInput, { type: "pointer" | "wheel" | "key" | "text" | "composing" }>, at = seen()): boolean => at !== null && say({ ...word, front: at.front, ...word.type === "pointer" && { document: at.document } });
  /** The keyboard of an Android phone says only what became of the field: where that is empty nothing is taken away. So there is always something in it. */
  const EMPTY = finger ? " " : "";
  const empties = (): void => { field.value = sent = EMPTY; };
  /** Nobody comes to one that has not the keys, by Tab neither. */
  const rests = (one: HTMLTextAreaElement, does: boolean): void => { one.ariaHidden = does ? "true" : null; one.tabIndex = does ? -1 : 0; };
  /** The keyboard of an iPhone keeps the last syllable that it wrote in a field, whatever becomes of that, and puts it before the next one. In another field it begins anew. */
  const turns = (): void => {
    const before = field, had = document.activeElement === before;
    field = fields[(fields.indexOf(before) + 1) % fields.length]!;
    empties();
    rests(field, false);
    if (had) field.focus({ preventScroll: true });
    if (field !== before) rests(before, true);
  };
  /** What the page shows as still being written, and what of the field it has for good. */
  let open = "", sent = "";
  /** What they saw as they began the word that is being written. */
  let began: Seen | undefined;
  /** An input method writes in the field; `done`: the page has what it writes, as something else came before it had ended that. */
  let composes = false, done = false;
  const write = (text: string): void => {
    if (text && began === undefined) began = seen();
    if (text !== open && begin({ type: "composing", text }, began)) open = text;
    if (!text) began = undefined;
  };
  const put = (text: string): void => {
    const at = began;
    open = "";
    began = undefined;
    for (let from = 0, to = 0; from < text.length; from = to) {
      to = from + PIECE;
      // not between the two halves of one letter
      if (/[\ud800-\udbff]/.test(text[to - 1] ?? "")) to -= 1;
      begin({ type: "text", text: text.slice(from, to) }, at);
    }
  };
  /** What is being written stays there as it is: something else comes now. */
  const settle = (): void => {
    if (open) put(open);
    began = undefined;
    if (composes) done = true; else if (field.value === EMPTY) sent = EMPTY; else turns();
  };
  hears("compositionstart", () => { if (open) put(open); began = undefined; composes = true; done = false; });
  hears("compositionupdate", ({ data }) => { if (!done) write(data); });
  hears("compositionend", ({ data }) => { composes = false; if (!done) if (data) put(data); else write(""); if (finger) empties(); });
  hears("beforeinput", (event) => {
    // the Enter that ended a word
    if (!/^insert(?:LineBreak|Paragraph)$/.test(event.inputType)) return;
    event.preventDefault();
    const enter = { key: "Enter", code: "Enter", number: 13 };
    press(enter);
    release(enter.code, []);
  });
  hears("input", (event) => {
    const { inputType, isComposing } = event as InputEvent, { value } = field;
    // of that its own events tell
    if (composes || isComposing || inputType.includes("Composition")) { sent = value; return; }
    if (finger && !value.startsWith(sent)) {
      // its keyboard has taken back what the page has already, or put something else there
      let same = 0;
      while (same < value.length && value[same] === sent[same]) same += 1;
      write("");
      const back = { type: "key", key: "Backspace", code: "Backspace", number: 8 } as const;
      for (const _ of new Intl.Segmenter().segment(sent.slice(same))) if (begin({ ...back, do: "down" })) say({ ...back, do: "up" });
      sent = value.slice(0, same);
      if (!value) return empties();
    }
    const rest = value.slice(sent.length), stays = inputType === "insertReplacementText" ? rest : MAC && SYLLABLE.exec(rest)?.[0] || "", goes = rest.slice(0, rest.length - stays.length);
    if (goes) put(goes);
    sent = value.slice(0, Math.min(sent.length, value.length) + goes.length);
    write(stays);
  });

  /** Those that are down in the page. */
  const down = new Map<string, Pick<Key, "key" | "code" | "number">>();
  /** A letter that was pressed, until the browser says that it is typed. */
  let typed: Omit<Key, "type" | "do"> | null = null;
  /** The last key was one that pastes. */
  let pastes = false;
  function press({ key, code, number, ...how }: Omit<Key, "type" | "do">): void {
    // with one of these somebody goes on writing the same syllable
    if (!/^(?:Shift|Control|Alt)$/.test(key)) settle();
    if (begin({ type: "key", do: "down", key, code, number, ...MAC && { mac: true as const }, ...how })) down.set(code || key, { key, code, number });
  }
  function release(name: string, held: Held): void {
    const key = down.get(name);
    down.delete(name);
    if (key) say({ type: "key", do: "up", ...key, held });
  }
  hears("keydown", (event) => {
    const { key, code, keyCode, altKey, ctrlKey, metaKey, shiftKey, repeat } = event, letter = /^.$/u.test(key);
    // what only makes another letter of it is not held with that
    const held = letter && (event.getModifierState("AltGraph") || (MAC && altKey && !metaKey && !ctrlKey)) ? heldOf(event).filter((one) => one === "shift") : heldOf(event);
    const command = held.includes("command"), alone = command && held.length === 1, name = nameOf(event);
    typed = null;
    pastes = false;
    event.stopPropagation();
    // an input method has it, and writes in the field. Chrome gives that number also to a shortcut right after a syllable
    if (!command && (keyCode === METHOD || key === "Dead")) return;
    // an iPhone says of no Korean letter that it is part of a syllable: the field joins them, and takes them apart again. What follows belongs there too
    if (finger && !command && (letter && !/^[ -~]$/.test(key) || (letter || key === "Backspace") && field.value !== EMPTY)) return;
    if ((!letter && name.length > 1 && !NAMED.test(name)) || (metaKey && !MAC) || (command && !altKey && BROWSERS.test(name))) return;
    if (name === "v" && command && !altKey || name === "Insert" && shiftKey && held.length === 1) { pastes = true; return; }
    const again = repeat ? { again: true as const } : {};
    if (letter && held.every((one) => one === "shift")) { typed = { key, code, number: keyCode, held, ...again }; return; }
    event.preventDefault();
    const back = MAC ? alone && name === "[" : altKey && held.length === 1 && name === "ArrowLeft", forward = MAC ? alone && name === "]" : altKey && held.length === 1 && name === "ArrowRight";
    if (back || forward || name === "F5" || name === "r" && command) { settle(); return ask({ type: back ? "back" : forward ? "forward" : "reload" }); }
    if (alone && name === "l") { settle(); return leave(); }
    // it is read there before it is cut
    if (alone && (name === "c" || name === "x")) { settle(); copy(); }
    // a keyboard that writes another script has the letter of the key
    const what = !letter && key !== "Process" || /^[ -~]$/.test(key) ? key : shiftKey ? name.toUpperCase() : name;
    press({ key: what, code, number: keyCode !== METHOD ? keyCode : NUMBERS[what] ?? (/^[a-z\d]$/i.test(what) ? what.toUpperCase().charCodeAt(0) : 0), held, ...again });
  });
  // one that nothing is told of here is an input method's: its letter goes into the field
  hears("keypress", (event) => {
    if (!typed) return;
    event.preventDefault();
    // on Linux an input method may type another letter for a key, as the one that was picked by its number
    if (event.key === typed.key) press(typed); else { settle(); put(event.key); }
    typed = null;
  });
  hears("keyup", (event) => {
    event.stopPropagation();
    release(event.code || event.key, heldOf(event));
    // a Mac does not tell of others that come up while this one is down
    if (event.key === "Meta") for (const name of [...down.keys()]) release(name, heldOf(event));
  });
  const letGo = (): void => { settle(); for (const name of [...down.keys()]) release(name, []); };
  hears("blur", letGo);
  // what somebody has in the clipboard is not the page's before they paste it there with a key: on Linux the middle button of a mouse does it too
  hears("paste", (event) => {
    event.preventDefault();
    event.stopPropagation();
    const text = pastes ? event.clipboardData?.getData("text/plain") ?? "" : "";
    pastes = false;
    if (text.length > MOST) return tooLong();
    settle();
    put(text);
  });

  /** The buttons that are down, each with the one it counts as. */
  const buttons = new Map<number, number>();
  const at = ({ clientX, clientY }: MouseEvent): Pick<Pointer, "x" | "y"> => {
    const { left, top, width, height } = canvas.getBoundingClientRect(), part = (far: number, of: number): number => Math.max(0, Math.min(1, far / of));
    return { x: part(clientX - left, width), y: part(clientY - top, height) };
  };
  const point = (what: Pointer["do"], event: MouseEvent, button = 0): void => {
    (what === "down" ? begin : say)({ type: "pointer", do: what, ...at(event), button, buttons: [...buttons.values()].reduce((all, one) => all | BITS[one]!, 0), clicks: what === "move" ? 0 : event.detail, held: heldOf(event) });
  };
  const goDown = (event: MouseEvent): void => {
    const button = asksMenu(event) ? 2 : event.button;
    settle();
    buttons.set(event.button, button);
    point("down", event, button);
  };
  const goUp = (event: MouseEvent): void => {
    const button = buttons.get(event.button);
    if (buttons.delete(event.button)) point("up", event, button);
  };
  /** The last press was on something else. One that follows it at once belongs to that, as to a file in a list that lay over the page. */
  let elsewhere = false;
  on(window, "mousedown", ({ detail, target }) => { if (detail < 2) elsewhere = target !== canvas; });
  on(window, "blur", () => { elsewhere = false; });
  on(canvas, "mousedown", (event) => {
    // or the field would lose the keyboard. An input method shows what it offers beside that
    event.preventDefault();
    if (elsewhere && event.detail > 1) return;
    // a phone would move all of the screen to have it over its keyboard
    if (!finger) {
      const { left, top } = field.offsetParent!.getBoundingClientRect();
      Object.assign(field.style, { left: `${event.clientX - left}px`, top: `${event.clientY - top}px` });
      field.focus({ preventScroll: true });
    }
    if (event.button > 2) ask({ type: event.button === 3 ? "back" : "forward" }); else goDown(event);
  });
  on(window, "mousemove", (event) => {
    // one that came up over another program is told of by nothing else
    if (event.buttons === 0) for (const [down, button] of buttons) { buttons.delete(down); point("up", event, button); }
    if (buttons.size > 0 || event.target === canvas) point("move", event);
  });
  on(window, "mouseup", (event) => {
    // the browser would go back itself, or paste
    if (event.target === canvas) event.preventDefault();
    goUp(event);
  });
  // in Safari the first press while a word is open comes as this alone (lost-press.ts)
  on(canvas, "click", (event) => { if (!event.isTrusted) { goDown(event); goUp(event); } });
  on(canvas, "contextmenu", (event) => event.preventDefault());
  on(canvas, "wheel", (event) => {
    const by = [1, LINE_PX, innerHeight][event.deltaMode]! * scale(), far = (delta: number): number => Math.max(-FAR_PX, Math.min(FAR_PX, delta * by));
    if (begin({ type: "wheel", ...at(event), across: far(event.deltaX), down: far(event.deltaY), held: heldOf(event) })) event.preventDefault();
  });
  empties();
  for (const one of fields) rests(one, one !== field);
  return () => { letGo(); over.abort(); };
}
