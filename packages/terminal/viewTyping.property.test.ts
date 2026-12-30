import { afterAll, beforeAll, expect, test } from "bun:test";
import { openPage, type Page } from "../../apps/web/bridge/lib/page.fixture.ts";
import { fc } from "../protocol/property.test-helpers.ts";
import { GhosttyTerminal } from "./ghostty/terminal.ts";
import { NO_STICKY_MODIFIERS, type StickyModifiers } from "./keys.ts";
import { attachTyping } from "./viewTyping.ts";

/** How a keyboard tells the page of a key that is struck while a syllable is open. */
type Tells = "the key, with the syllable open" | "229, then the syllable, then the key" | "the key, with a syllable that is plain text to the page";
type Held = StickyModifiers & { meta: boolean };

const CHROME = "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36", SAFARI = "AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15";
const DEVICES: Readonly<Record<string, readonly [platform: string, userAgent: string]>> = {
  phone: ["Linux armv81", `Mozilla/5.0 (Linux; Android 16) ${CHROME}`],
  pc: ["Linux x86_64", `Mozilla/5.0 (X11; Linux x86_64) ${CHROME}`],
  mac: ["MacIntel", `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${CHROME}`],
  iphone: ["iPhone", `Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) ${SAFARI}`],
};
/** What runs in the pane, what it asked the terminal for, and whether that is a console of Windows, which never says what a program asks for. */
const PROGRAMS: Readonly<Record<string, { agent: string | null; asks: string; isConsole: boolean }>> = {
  bash: { agent: null, asks: "", isConsole: false },
  vim: { agent: null, asks: "\x1b[?1h\x1b[>4;2m", isConsole: false },
  codex: { agent: "codex", asks: "\x1b[?2004h\x1b[>4;2m", isConsole: false },
  claude: { agent: "claude", asks: "\x1b[?2004h\x1b[>4;2m", isConsole: false },
  powershell: { agent: null, asks: "\x1b[?2004h", isConsole: true },
  "codex on Windows": { agent: "codex", asks: "\x1b[?2004h", isConsole: true },
  "claude on Windows": { agent: "claude", asks: "\x1b[?2004h", isConsole: true },
};
const KEYS: Readonly<Record<string, number>> = {
  Enter: 13, Backspace: 8, Tab: 9, Escape: 27, Delete: 46, Insert: 45, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40,
  Home: 36, End: 35, PageUp: 33, PageDown: 34, F1: 112, F5: 116, c: 67, k: 75, w: 87, "1": 49, "/": 191,
};
const SYLLABLE = "줘", PLAIN: Held = { ...NO_STICKY_MODIFIERS, meta: false }, WHOLE = { bubbles: true, cancelable: true, composed: true };

/** Somebody at a device, in front of a terminal in which a program runs. */
class Desk {
  /** on the key bar, for the next key */
  held = NO_STICKY_MODIFIERS;
  readonly #typing: ReturnType<typeof attachTyping>;
  #typed = "";

  private constructor(readonly term: GhosttyTerminal, host: HTMLElement, { agent, isConsole }: (typeof PROGRAMS)[string]) {
    const text = new TextDecoder();
    this.#typing = attachTyping(term, host, () => false, {
      touch: false, agent: () => agent, isConsole: () => isConsole, key: () => true, pc: "pc", pane: "pane", typed: (bytes) => { this.#typed += text.decode(bytes); },
      held: () => this.held, used: () => { this.held = NO_STICKY_MODIFIERS; }, noKey: () => { throw new Error("no key"); },
    });
  }

  static async at([platform, userAgent]: (typeof DEVICES)[string], program: (typeof PROGRAMS)[string]): Promise<Desk> {
    for (const [name, value] of Object.entries({ platform, userAgent })) Object.defineProperty(navigator, name, { configurable: true, value });
    const host = page.container.appendChild(document.createElement("div")), term = new GhosttyTerminal({ cols: 20, rows: 4 });
    term.open(host);
    const desk = new Desk(term, host, program);
    await new Promise<void>((done) => { term.write(program.asks, done); });
    return desk;
  }

  /** What the program gets of what is done here. A syllable is the same to it in the brackets of a paste. */
  gets(act: () => void): string {
    this.#typed = "";
    act();
    this.term.commitComposition();
    this.term.textarea!.value = "";
    return this.#typed.replace(`\x1b[200~${SYLLABLE}\x1b[201~`, SYLLABLE);
  }

  press(key: string, held: StickyModifiers): void { this.#typing.press(key, held); }
  strike(key: string, held = PLAIN): void { this.#key(key, KEYS[key]!, held, false); }

  /** A syllable, and a key behind it. */
  strikeInWord(tells: Tells, key: string, held = PLAIN): void {
    const field = this.term.textarea!, isComposing = tells !== "the key, with a syllable that is plain text to the page", inputType = isComposing ? "insertCompositionText" : "insertText";
    const composes = (type: string): void => { if (isComposing) this.#tell(new CompositionEvent(type, WHOLE), { data: SYLLABLE }); };
    const edits = (type: string): void => { this.#tell(new InputEvent(type, WHOLE), { data: SYLLABLE, inputType, isComposing }); };
    composes("compositionstart");
    composes("compositionupdate");
    edits("beforeinput");
    field.value += SYLLABLE;
    field.selectionStart = field.selectionEnd = field.value.length;
    edits("input");
    const isTaken = tells === "229, then the syllable, then the key";
    this.#key(key, isTaken ? 229 : KEYS[key]!, held, isComposing);
    composes("compositionend");
    if (isTaken) this.strike(key, held);
  }

  #key(key: string, keyCode: number, { ctrl, alt, shift, meta }: Held, isComposing: boolean): void {
    const code = /^[a-z]$/.test(key) ? `Key${key.toUpperCase()}` : key;
    const tell = (type: string, charCode = 0): boolean => this.#tell(new KeyboardEvent(type, WHOLE), {
      key, code, keyCode: charCode || keyCode, which: charCode || keyCode, charCode, ctrlKey: ctrl, altKey: alt, shiftKey: shift, metaKey: meta, isComposing,
    });
    if (tell("keydown") && keyCode !== 229 && key.length === 1) tell("keypress", key.charCodeAt(0));
    tell("keyup");
  }

  // happy-dom's own events know less of a key and of a word than a browser's
  #tell(event: Event, fields: object): boolean {
    for (const [name, value] of Object.entries(fields)) Object.defineProperty(event, name, { value });
    return this.term.textarea!.dispatchEvent(event);
  }
}

let page: Page;
const desks = new Map<string, Desk>();
beforeAll(async () => {
  page = openPage();
  const { HTMLDivElement, HTMLTextAreaElement, Event, CustomEvent, KeyboardEvent, MouseEvent, PointerEvent, WheelEvent, InputEvent, CompositionEvent, ResizeObserver } = page.window;
  page.setGlobals({ HTMLDivElement, HTMLTextAreaElement, Event, CustomEvent, KeyboardEvent, MouseEvent, PointerEvent, WheelEvent, InputEvent, CompositionEvent, ResizeObserver });
  for (const device of Object.keys(DEVICES)) for (const program of Object.keys(PROGRAMS)) desks.set(`${device}/${program}`, await Desk.at(DEVICES[device]!, PROGRAMS[program]!));
});
afterAll(async () => {
  for (const { term } of desks.values()) term.dispose();
  await page.close();
});

const devices = fc.constantFrom(...Object.keys(DEVICES)), programs = fc.constantFrom(...Object.keys(PROGRAMS));
const tellings = fc.constantFrom<Tells>("the key, with the syllable open", "229, then the syllable, then the key", "the key, with a syllable that is plain text to the page");
const modifiers = fc.record({ ctrl: fc.boolean(), alt: fc.boolean(), shift: fc.boolean(), meta: fc.boolean() });
const SHIFT = { ...PLAIN, shift: true }, CTRL = { ...PLAIN, ctrl: true };

test("a key says the same with a syllable still open as without one, once the syllable is out, and the key of a new line never sends (#6889)", () => {
  fc.assert(fc.property(devices, tellings, programs, fc.constantFrom(...Object.keys(KEYS)), modifiers, (device, tells, program, key, held) => {
    // only Safari has such syllables, and there these two take letters out of the open one
    if (tells === "the key, with a syllable that is plain text to the page") fc.pre(device === "iphone" && (!/^(?:Backspace|Delete)$/.test(key) || held.ctrl || held.alt || held.meta));
    const desk = desks.get(`${device}/${program}`)!, alone = desk.gets(() => { desk.strike(key, held); });
    expect(desk.gets(() => { desk.strikeInWord(tells, key, held); })).toBe(SYLLABLE + alone);
    if (key !== "Enter" || held.ctrl || held.meta) return;
    if (held.shift || held.alt) expect(["\x1b\r", "\x1b[200~\r\x1b[201~"]).toContain(alone);
    else expect(alone).toBe("\r");
  }), { examples: [
    ["phone", "the key, with the syllable open", "codex", "Enter", SHIFT],
    ["phone", "the key, with the syllable open", "claude", "Enter", SHIFT],
    ["mac", "the key, with the syllable open", "bash", "ArrowLeft", { ...PLAIN, meta: true }],
  ] });
});

test("Ctrl and Backspace is what the line editor of the pane's PC takes a word for, from the keyboard and from the key bar (#3686)", () => {
  fc.assert(fc.property(devices, programs, (device, program) => {
    const desk = desks.get(`${device}/${program}`)!;
    // that of Windows' own PowerShell (5.1) reads ^H as this very key, and has no ^W
    const word = PROGRAMS[program]!.isConsole ? "\b" : "\x17";
    expect(desk.gets(() => { desk.strike("Backspace", CTRL); })).toBe(word);
    expect(desk.gets(() => { desk.press("Backspace", CTRL); })).toBe(word);
    expect(desk.gets(() => { desk.held = CTRL; desk.strike("Backspace"); })).toBe(word);
  }), { examples: [["pc", "powershell"]] });
});
