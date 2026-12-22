import type { KeyboardModes } from "./key-encoding.ts";

/** kitty's flag stack holds this many entries; a push past it drops the oldest (as ghostty keeps it) */
const KITTY_STACK = 8;
const ALTERNATE_SCREENS = new Set([47, 1047, 1049]);
/** win32-input-mode: hc's first `?9001h` or `l` ends its first paint (attach-session.ts PAINT_END); `h` asks for Windows key records */
const WIN32_INPUT = 9001;
/** the prefixes of the CSI sequences that change how a key is sent */
const PREFIXES = "?><=!";
const MODE_START = new RegExp(String.raw`\x1b(?:c|\[[${PREFIXES}]|\[?$)`);

/**
 * One screen's kitty flag stack, as far as this stream showed it. `unknownBelow`: the program may have pushed entries
 * before the attach that hc's first paint did not show (it sets the current flags with `CSI = flags ; 1 u`, not the
 * stack), so a pop past the known entries leaves the flags unknown.
 */
interface KittyStack { entries: number[]; unknownBelow: boolean }

/** A CSI's top-level parameters as numbers: empty for none, NaN for one with subparameters or other bytes. */
function numbers(params: string): number[] {
  return params === "" ? [] : params.split(";").map((param) => (/^\d+$/.test(param) ? Number(param) : Number.NaN));
}

const unknownStack = (): KittyStack => ({ entries: [], unknownBelow: true });

/**
 * The keyboard modes a program set, followed in hc's stream of its output, carried from frame to frame: the cursor
 * mode (DECCKM), kitty's keyboard flags with a stack for each screen, xterm's modifyOtherKeys and win32-input-mode.
 * hc's first paint of an attach sets each of them as the program left them (hc 0.1.23: `CSI = flags ; 1 u` per screen it
 * shows, but nothing for an alternate one without flags, `CSI > 4 ; level m`, `CSI ? 1 h`, then `CSI ? 9001 h/l` last),
 * so the modes are known once that paint has ended.
 */
export class KeyModeTracker {
  private cursorKeys = false;
  private modifyOtherKeys = 0;
  private win32Input = false;
  private paintEnded = false;
  private alternate = false;
  private readonly stacks: Record<"main" | "alternate", KittyStack> = { main: unknownStack(), alternate: unknownStack() };
  private state: "ground" | "escape" | "csi" | "params" = "ground";
  private prefix = "";
  private params = "";

  /** hc's first paint has ended: from then on the stream has said each mode */
  get painted(): boolean {
    return this.paintEnded;
  }

  /** DECCKM as the stream last set it, known or not: a lone cursor key is typed in its form either way */
  get applicationCursor(): boolean {
    return this.cursorKeys;
  }

  /**
   * The modes a named key is encoded in; null while they are not known: before hc's first paint has ended, while the
   * program reads Windows key records, or after a kitty pop past the entries this stream showed.
   */
  get keyboard(): KeyboardModes | null {
    return this.win32Input ? null : this.asked;
  }

  /** `keyboard`, told in win32-input-mode too: what the program itself asked for, where ConPTY asks for key records */
  get asked(): KeyboardModes | null {
    const stack = this.stack();
    const kittyFlags = stack.entries.at(-1) ?? (stack.unknownBelow ? null : 0);
    if (!this.paintEnded || kittyFlags === null) return null;
    return { applicationCursor: this.cursorKeys, kittyFlags, modifyOtherKeys: this.modifyOtherKeys };
  }

  feed(text: string): void {
    if (this.state === "ground" && !text.includes("\x1b")) return;
    let at = this.state === "ground" ? text.search(MODE_START) : 0;
    while (at !== -1 && at < text.length) {
      const char = text[at]!;
      if (char === "\x1b") this.state = "escape";
      else {
        switch (this.state) {
          case "ground":
            break;
          case "escape":
            if (char === "c") this.reset();
            this.state = char === "[" ? "csi" : "ground";
            break;
          case "csi":
            // an unprefixed CSI changes no key mode
            this.prefix = char;
            this.params = "";
            this.state = PREFIXES.includes(char) ? "params" : "ground";
            break;
          case "params": {
            const code = char.charCodeAt(0);
            if ((code >= 0x30 && code <= 0x39) || char === ";" || char === ":") {
              if (this.params.length < 256) this.params += char;
              break;
            }
            this.final(char);
            this.state = "ground";
            break;
          }
        }
      }
      at = this.state === "ground" ? text.indexOf("\x1b", at + 1) : at + 1;
    }
  }

  private final(char: string): void {
    const params = numbers(this.params);
    switch (`${this.prefix}${char}`) {
      case "?h":
      case "?l":
        // DECCKM as xterm reads it: mode 1 a top-level parameter (`?01h` too; `?1004:1h` is mode 1004's)
        for (const mode of params) {
          if (mode === 1) this.cursorKeys = char === "h";
          if (ALTERNATE_SCREENS.has(mode)) this.alternate = char === "h";
          if (mode === WIN32_INPUT) {
            // The first paint sets the main screen's flags always, an alternate one's only where there are any (hc 0.1.11 to
            // 0.1.23), and all of it before this. From a core that named none at all, silence says nothing.
            if (!this.paintEnded && this.stacks.main.entries.length > 0 && this.stack().entries.length === 0) this.stack().entries.push(0);
            this.paintEnded = true;
            this.win32Input = char === "h";
          }
        }
        break;
      case "!p":
        // DECSTR (`CSI ! p`, no parameters) puts the cursor mode back; kitty's flags and modifyOtherKeys stay, as xterm
        // and ghostty keep them. `CSI ! 1 p` is no DECSTR
        if (this.params === "") this.cursorKeys = false;
        break;
      case ">u": {
        const { entries } = this.stack();
        entries.push(params[0] || 0);
        if (entries.length > KITTY_STACK) entries.shift();
        break;
      }
      case "<u": {
        const { entries } = this.stack();
        entries.splice(Math.max(0, entries.length - (params[0] || 1)));
        break;
      }
      case "=u":
        this.setFlags(params[0] || 0, params[1] || 1);
        break;
      case ">m":
      case ">n":
        // CSI > 4 ; level m; off with CSI > 4 m, CSI > 4 n, or a bare CSI > m / CSI > n (every resource reset)
        if (params.length === 0 || params[0] === 4) this.modifyOtherKeys = char === "m" ? params[1] || 0 : 0;
        break;
    }
  }

  /**
   * kitty's `CSI = flags ; mode u` on the current entry (made when the stack shows none): 1 all bits, 2 set these,
   * 3 reset these. Setting or resetting some bits of flags this stream does not know leaves them unknown.
   */
  private setFlags(flags: number, mode: number): void {
    const stack = this.stack();
    const { entries } = stack;
    if (entries.length === 0) {
      if (stack.unknownBelow && mode !== 1) return;
      entries.push(0);
    }
    const current = entries.at(-1)!;
    entries[entries.length - 1] = mode === 2 ? current | flags : mode === 3 ? current & ~flags : flags;
  }

  private stack(): KittyStack {
    return this.stacks[this.alternate ? "alternate" : "main"];
  }

  /** RIS: every mode back to the terminal's start, on the main screen, every stack known to be empty */
  private reset(): void {
    this.cursorKeys = false;
    this.modifyOtherKeys = 0;
    this.win32Input = false;
    this.alternate = false;
    this.stacks.main = { entries: [], unknownBelow: false };
    this.stacks.alternate = { entries: [], unknownBelow: false };
  }
}
