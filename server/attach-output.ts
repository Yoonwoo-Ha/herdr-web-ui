/** herdr 0.9's terminal teardown immediately before its own stderr diagnostic. */
const TEARDOWN = "\x1b[?1049l\x1b[?25h\x1b[0 q";
const TAKEN = TEARDOWN + "herdr: server shut down: terminal attach taken over";

/** The attach's own final diagnostic, not these words in the pane's screen. */
export function isTakeoverExit(output: string): boolean {
  return output.trimEnd().endsWith(TAKEN);
}

/**
 * herdr 0.9.4+ `terminal attach` asks its outer terminal two questions before it attaches. The
 * bridge is that terminal: answered here, the queries never reach a browser or the replay, where
 * a browser joining later answered them again and herdr typed the late reply into the pane.
 */
export const STARTUP_PROBES: ReadonlyArray<readonly [query: string, reply: string]> = [
  ["\x1b[?1016$p", "\x1b[?1016;4$y"], // pixel mouse coordinates (DECRQM): permanently off, cells it is
  ["\x1b[c", "\x1b[?1;2c"], // device attributes (DA1): xterm.js's own answer
];

/**
 * herdr 0.9's `terminal attach` writes reverse video (SGR 7) with the colours resolved, the default ones as the
 * colours a herdr TUI last read from its own terminal, or white on black when none has: `38;2;0;0;0;48;2;255;255;255`,
 * whatever the viewer's theme. The cursor Claude Code draws itself is such a cell, and on a light theme it is white on
 * near white (#5136). That pair goes back to reverse video, which the browser draws in its theme's colours; a program
 * that asked for exactly that truecolor pair is drawn the same way, the stream holding nothing that tells the two
 * apart. The attach neither asks the bridge for its colours nor takes them: what it is sent goes to the pane as input.
 * Only what is drawn passes here, after every check that reads the attach's own bytes.
 */
const REVERSE_PAIR = "38;2;0;0;0;48;2;255;255;255";
const REVERSE_CUT_RE = /\x1b(?:\[[\d;:]{0,63})?$/;
const REVERSE_SGR_RE = /\x1b\[([\d;:]*)m/g;

export class AttachReverseVideo {
  private partial = "";

  push(data: string): string {
    const text = this.partial ? this.partial + data : data;
    // a style a read cut short waits for the rest of it, as the terminal it goes to would; herdr's longest is far shorter
    const tailFrom = text.length > 66 ? text.length - 66 : 0;
    const cut = text.indexOf("\x1b", tailFrom) !== -1 ? REVERSE_CUT_RE.exec(text) : null;
    this.partial = cut ? cut[0] : "";
    const body = cut ? text.slice(0, cut.index) : text;
    if (!body.includes(REVERSE_PAIR)) return body;
    return body.replace(REVERSE_SGR_RE, (sgr, params: string) => {
      if (!params.includes(REVERSE_PAIR)) return sgr;
      const codes = params.split(";");
      const groups: string[] = [];
      for (let at = 0; at < codes.length;) {
        const colour = /^[345]8$/.test(codes[at]!) ? (codes[at + 1] === "2" ? 5 : codes[at + 1] === "5" ? 3 : 1) : 1;
        groups.push(codes.slice(at, at + colour).join(";"));
        at += colour;
      }
      const fg = groups.indexOf("38;2;0;0;0");
      if (fg === -1 || groups[fg + 1] !== "48;2;255;255;255") return sgr;
      groups.splice(fg, 2, "7");
      return `\x1b[${groups.join(";")}m`;
    });
  }

  /** what a read left cut short, when no more will come */
  flush(): string {
    const data = this.partial;
    this.partial = "";
    return data;
  }
}

export class AttachStartupProbes {
  private partial = "";

  /**
   * `startup` says whether output so far is still the attach's setup: from its first real byte on,
   * the rest of the read is the pane's and passes unchanged, whatever it holds.
   */
  take(data: string, startup: (output: string) => boolean): { output: string; replies: string } {
    let rest = this.partial + data;
    this.partial = "";
    let output = "";
    let replies = "";
    while (rest) {
      const probe = STARTUP_PROBES.find(([query]) => rest.startsWith(query));
      if (probe) {
        replies += probe[1];
        rest = rest.slice(probe[0].length);
      } else if (STARTUP_PROBES.some(([query]) => query.startsWith(rest))) {
        this.partial = rest;
        break;
      } else if (startup(output + rest[0])) {
        output += rest[0];
        rest = rest.slice(1);
      } else {
        output += rest;
        break;
      }
    }
    return { output, replies };
  }

  flush(): string {
    const data = this.partial;
    this.partial = "";
    return data;
  }
}

/**
 * Hold only a possible trailing takeover diagnostic's words until exit confirms it. Everything
 * else passes through unchanged, including the same words in the pane's normal screen output.
 * herdr's teardown before the words is the terminal's either way: it passes at once, and what
 * of the diagnostic it began is remembered, so words in a later read still match however late.
 */
export class AttachOutputTail {
  private passed = "";
  private tail = "";

  get pending(): boolean { return this.tail.length > 0; }

  get complete(): boolean { return (this.passed + this.tail).startsWith(TAKEN); }

  push(data: string): string {
    const already = this.passed.length;
    const text = already === 0 && this.tail === "" ? data : this.passed + this.tail + data;
    this.passed = "";
    this.tail = "";
    // TAKEN begins with ESC (0x1b): neither a full match (within 4 CR/LF bytes of the end)
    // nor a trailing partial prefix can start earlier than text.length - TAKEN.length - 4.
    const windowStart = Math.max(0, text.length - TAKEN.length - 4);
    let esc = text.indexOf("\x1b", windowStart);
    if (esc === -1) return already === 0 ? text : text.slice(already);
    let start = -1;
    const full = text.lastIndexOf(TAKEN);
    if (full !== -1 && /^[\r\n]{0,4}$/.test(text.slice(full + TAKEN.length))) start = full;
    else {
      // Reads may split at any byte in the teardown or diagnostic, including the first ESC.
      // Only positions with ESC inside the last TAKEN.length - 1 chars can start a prefix of TAKEN.
      const prefixStart = Math.max(0, text.length - (TAKEN.length - 1));
      if (esc < prefixStart) esc = text.indexOf("\x1b", prefixStart);
      while (esc !== -1) {
        if (TAKEN.startsWith(text.slice(esc))) { start = esc; break; }
        esc = text.indexOf("\x1b", esc + 1);
      }
    }
    if (start === -1) return already === 0 ? text : text.slice(already);
    const words = start + Math.min(text.length - start, TEARDOWN.length);
    this.passed = text.slice(start, words);
    this.tail = text.slice(words);
    return text.slice(already, words);
  }

  flush(taken = false): string {
    const data = taken && this.complete ? "" : this.tail;
    this.passed = "";
    this.tail = "";
    return data;
  }
}
