export const HINT = "Ask Codex to do anything";
const RULE = "─".repeat(80);
/**
 * A Codex on Windows, by the times of its own code: a character each `keyMs`, drawn 60 ms after the last one; an Enter
 * less than 120 ms after the last one, or before it, is a line of the text.
 */
export class WindowsCodex {
  text = "";
  sent: string[] = [];
  keys: string[] = [];
  swallows = false;
  /** drawn in place of the box */
  over: string | null = null;
  /** the hint of an empty box, and whether it has styles (NO_COLOR) */
  hint = HINT;
  plain = false;
  /** the rows the view shows while somebody scrolled it up; the live bottom stays where it is */
  scrolled: string | null = null;
  /** Herdr 1 keeps the rule Codex draws over and under its box, where herdr-core has a blank row */
  framed = false;
  /** the conversation's title, at the end of the status line; a long one goes on in a row of its own */
  title = "";
  /** the rows the box has room for; a longer text shows its last ones, with a sign for the others, and no status line */
  room = Infinity;
  /** drawn after our text */
  typed = "";
  /** the empty box's row under the status line: the pane may be too narrow for more of it */
  foot = "← for agents · ? for shortcuts   ";
  /** the box of a Side Chat beside it, and whether that one takes the keys */
  side: WindowsCodex | null = null;
  sideInFront = false;
  /** Opens one, by default in front as Codex does; `draft`: what a person left in it. */
  openSide(sideInFront = true, draft = ""): WindowsCodex {
    this.side = Object.assign(new WindowsCodex(this.keyMs, this.now), { hint: "Ask a follow-up question", framed: this.framed, text: draft });
    this.sideInFront = sideInFront;
    return this.side;
  }
  private lastKeyAt = 0;
  /** what the box still shows while keys arrive */
  private before = "";
  constructor(private readonly keyMs: number, private readonly now: () => number) {}
  paste(text: string): void {
    if (this.side && this.sideInFront) return this.side.paste(text);
    this.before = this.text;
    // the input line types its line breaks as returns
    this.text += text.replaceAll("\r", "\n");
    this.lastKeyAt = this.now() + text.length * this.keyMs;
  }
  key(name: string, at = this.now()): void {
    if (this.side && this.sideInFront) return this.side.key(name, at);
    this.keys.push(name);
    if (at < this.lastKeyAt + 120) {
      this.text += "\n";
      this.lastKeyAt = Math.max(this.lastKeyAt, at);
    } else if (!this.swallows) {
      this.sent.push(this.text);
      this.text = "";
    }
  }
  private drawn(): string {
    const text = this.now() >= this.lastKeyAt + 60 ? this.text : this.before;
    return text && text + this.typed;
  }
  /** Its column beside a Side Chat's (recorded): the box without the keys has no hint, no rules and nothing in its last row. */
  private column(front: boolean, status: string, key: string): string[] {
    const drawn = this.drawn(), edge = front && this.framed ? RULE.slice(0, 60) : "";
    const rows = (drawn || (front ? this.hint : "")).split("\n").flatMap((row) => row.match(/.{1,60}/gu) ?? [""]);
    return [edge, ...rows.map((row, at) => `${at ? " " : "›"} ${row}`.trimEnd()), edge, `  gpt-6.1 default · C:\\work${front ? status : ""}`,
      front ? `  ${[drawn ? "" : "← for agents · ? for shortcuts", key].filter(Boolean).join(" · ")}`.trimEnd() : ""];
  }
  screen(): string {
    if (this.side && this.over === null) {
      const left = this.column(!this.sideInFront, " · Main [default]", "ctrl+/ for side"), right = this.side.column(this.sideInFront, " · Agent", ""), rows = Math.max(left.length, right.length);
      const row = (column: string[], at: number): string => column[at - rows + column.length] ?? "";
      return [`${"".padEnd(79)}│ Side chat  ×                     +  ›`, ...Array.from({ length: rows }, (_, at) => `${row(left, at).padEnd(79)}│${row(right, at)}`)].join("\n");
    }
    const drawn = this.drawn();
    const shell = drawn.startsWith("!"), box = `${shell ? "!" : "›"} ${(shell ? drawn.slice(1) : drawn || this.hint).replaceAll("\n", "\n  ")}`;
    const rows = box.split("\n"), top = `• ok\n\n${this.framed ? RULE : ""}\n`;
    if (this.over === null && rows.length > this.room) return `${top}${[`› ${rows.at(-this.room)!.slice(2).padEnd(70)} ↑`, ...rows.slice(1 - this.room)].join("\n")}`;
    return this.over ?? `${top}${box}\n${this.framed ? RULE : ""}\n  gpt-6.1 default · C:\\work${this.title && ` · ${this.title}`}\n  ${shell ? "Shell mode · " : drawn ? "" : this.foot}⚠ 2 warnings · f2 to view`;
  }
  /** The view, with styles: Codex draws its hint and its status line dim, which tells them from a draft. */
  view(): string {
    const screen = this.scrolled ?? this.screen();
    return this.plain ? screen : screen.replace(this.hint, "\u001b[2m$&\u001b[22m").replace(/gpt-6\.1 default.*/g, "\u001b[2m$&\u001b[22m");
  }
}
