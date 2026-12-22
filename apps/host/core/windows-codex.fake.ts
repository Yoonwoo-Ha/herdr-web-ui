export const HINT = "Ask Codex to do anything";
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
  /** drawn after our text */
  typed = "";
  private lastKeyAt = 0;
  /** what the box still shows while keys arrive */
  private before = "";
  constructor(private readonly keyMs: number, private readonly now: () => number) {}
  paste(text: string): void {
    this.before = this.text;
    this.text += text;
    this.lastKeyAt = this.now() + text.length * this.keyMs;
  }
  key(name: string, at = this.now()): void {
    this.keys.push(name);
    if (at < this.lastKeyAt + 120) {
      this.text += "\n";
      this.lastKeyAt = Math.max(this.lastKeyAt, at);
    } else if (!this.swallows) {
      this.sent.push(this.text);
      this.text = "";
    }
  }
  screen(): string {
    const text = this.now() >= this.lastKeyAt + 60 ? this.text : this.before, drawn = text && text + this.typed;
    const shell = drawn.startsWith("!"), box = `${shell ? "!" : "›"} ${(shell ? drawn.slice(1) : drawn || this.hint).replaceAll("\n", "\n  ")}`;
    return this.over ?? `• ok\n\n\n${box}\n\n  gpt-6.1 default · C:\\work\n  ${shell ? "Shell mode · " : drawn ? "" : "← for agents · ? for shortcuts   "}⚠ 2 warnings · f2 to view`;
  }
  /** The view, with styles: Codex draws its hint and its status line dim, which tells them from a draft. */
  view(): string {
    const screen = this.scrolled ?? this.screen();
    return this.plain ? screen : screen.replace(this.hint, "\u001b[2m$&\u001b[22m").replace(/gpt-6\.1 default.*/g, "\u001b[2m$&\u001b[22m");
  }
}
