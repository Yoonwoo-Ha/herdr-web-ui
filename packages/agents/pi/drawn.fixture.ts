/** The dialog of rpiv-ask-user-question, for properties that need hundreds of its screens: drawn, and moved by its keys, as its public source has it. */
import { wrapped } from "../shown.fixture.ts";

export interface Ask { header: string; question: string; options: { label: string; description: string }[]; many: boolean }
export interface Given { options: number[]; text: string | null }
/** How a theme marks the tab that is shown: by a background, or as "system" does, by leaving it plain and the others not. And how it draws its lines and what is chosen, and what an answer means. */
const THEMES = { dark: { on: "\x1b[48;2;33;59;73m\x1b[38;2;222;224;225m", off: "\x1b[38;2;157;165;169m", accent: "\x1b[38;2;167;152;215m" }, system: { on: "", off: "\x1b[2m", accent: "" } } as const;
export type Theme = keyof typeof THEMES;
const clipped = (text: string, columns: number): string => { let kept = ""; for (const char of text) if (Bun.stringWidth(kept + char) > columns) break; else kept += char; return kept; };
const styled = (style: string, text: string): string => style && text ? `${style}${text}\x1b[0m` : text;
/** What of these rows is in sight around those that the keys are on: a sign for more stands in the place of a row, but never of one of these (view/scroll-window.ts). */
function seen(rows: readonly string[], room: number, on?: readonly [from: number, to: number]): string[] {
  if (rows.length <= room) return [...rows];
  const start = on ? Math.max(0, Math.min(on[0] - Math.floor(Math.max(0, room - on[1] + on[0]) / 2), rows.length - room)) : 0, all = rows.slice(start, start + room), isOver = start > 0, isUnder = start + room < rows.length;
  const put = (at: number, sign: string): void => { if (!on || at < on[0] - start || at >= on[1] - start) all[at] = sign; };
  if (room === 1) { if (isOver && isUnder) put(0, "↕"); else if (isOver) put(0, "↑"); return all; }
  if (isOver) put(0, "↑");
  if (isUnder) put(room - 1, "↓");
  return all;
}

/** The dialog of rpiv-ask-user-question, 2.13 to 2.16 (packages/rpiv-ask-user-question of juicesharp/rpiv-mono): what it draws, and what each key does there. */
export class Rpiv {
  tab = 0; row = 0; own = ""; ticks = new Set<number>(); sent: Map<number, Given> | null = null; /** How many rows its pane has. */ high = 99;
  readonly given = new Map<number, Given>();
  constructor(readonly asks: readonly Ask[], readonly columns: number, readonly theme: Theme) {}
  /** The question that is shown, and none where it shows all answers. */
  get ask(): Ask | undefined { return this.asks[this.tab]; }
  get writes(): boolean { return this.row === this.ask?.options.length; }
  get tabs(): string { return [" ← ", ...this.asks.map(({ header }, i) => ` ${this.given.has(i) ? "■" : "□"} ${header}  `), " ✓ Submit ", " →"].join(""); }

  /** Another tab: behind the last comes the first. It begins at what that was answered with, and at a tick box behind all of these. */
  go(tab: number): void {
    const all = this.asks.length + 1;
    this.tab = (tab + all) % all;
    const was = this.given.get(this.tab), ask = this.ask;
    this.row = !was || !ask ? 0 : ask.many ? ask.options.length + 1 : was.options[0] ?? 0;
    this.ticks = new Set(ask?.many ? was?.options : []);
    this.own = was?.text ?? "";
  }
  private take(given: Given): void {
    this.given.set(this.tab, given);
    if (this.asks.length === 1) this.sent = this.given; else this.go(this.tab + 1);
  }
  key(key: string): void {
    const { ask } = this, last = ask ? ask.options.length + Number(ask.many) : 1, ticked = (): Given => ({ options: [...this.ticks].sort((a, b) => a - b), text: this.own.trim() ? this.own : null });
    if (key === "up" || key === "down") this.row = (this.row + (key === "up" ? last : 1)) % (last + 1);
    else if (this.writes) { if (key === "ctrl+u") this.own = ""; else if (key === "enter" && ask!.many) this.take(ticked()); else if (key === "enter" && this.own.trim()) this.take({ options: [], text: this.own }); }
    else if ((key === "left" || key === "right") && this.asks.length > 1) this.go(this.tab + (key === "left" ? -1 : 1));
    else if (!ask) { if (key === "enter") this.sent = this.row === 0 ? this.given : new Map(); }
    else if (ask.many && this.row < ask.options.length && (key === "space" || key === "enter")) { if (!this.ticks.delete(this.row)) this.ticks.add(this.row); this.given.set(this.tab, ticked()); }
    else if (key === "enter") this.take(ask.many ? ticked() : { options: [this.row], text: null });
  }
  type(text: string): void { if (this.writes) this.own += text; }

  get screen(): string { return this.drawn().rows.join("\n"); }
  /** Whether some of it has no room there. */
  get isCut(): boolean { return this.drawn().isCut; }
  private drawn(): { rows: string[]; isCut: boolean } {
    const { ask, columns, row } = this, { on, off, accent } = THEMES[this.theme], rule = styled(accent, "─".repeat(columns)), at = (i: number): string => i === row ? "❯" : " ", several = this.asks.length > 1;
    // the row of tabs ends where the pane does, and nothing says so
    let room = columns;
    const part = (style: string, text: string): string => { const kept = clipped(text, room); room = kept === text ? room - Bun.stringWidth(text) : 0; return styled(style, kept); };
    const tabs = several ? [[part("", " ← "), ...this.asks.flatMap(({ header }, i) => [part(i === this.tab ? on : off, ` ${this.given.has(i) ? "■" : "□"} ${header} `), part("", " ")]), part(ask ? off : on, " ✓ Submit "), part("", " →")].join(""), ""] : [];
    const said = (text: string): string[] => text.split("\n").flatMap((line) => wrapped(line, columns - 2)).map((line) => ` ${line}`.trimEnd()), hint = (text: string): string => ` ${Bun.stringWidth(text) > columns - 2 ? `${clipped(text, columns - 3)}…` : text}`;
    const fits = (head: string[], items: string[][], foot: string[], scrolls: boolean): { rows: string[]; isCut: boolean } => {
      const top = [rule, ...tabs, ""], high = Math.min(this.high, Math.max(12, Math.floor(this.high * 0.7))), begins = items.slice(0, row).flat().length, focus = ask && [begins, begins + items[row]!.length] as const, free = high - top.length - head.length - foot.length;
      // answers without tick boxes scroll by themselves where three rows are left for them. In a lower pane all between the lines does, and what is asked too
      const body = scrolls && free > 3 ? seen(items.flat(), free - 1, focus) : items.flat(), all = [...top, ...head, ...body, "", ...foot], isCut = body.length < items.flat().length;
      if (all.length <= high) return { rows: [...all, ""], isCut };
      const pinned = free >= 3 ? head.length : 0, left = Math.max(0, high - top.length - pinned - foot.length), before = head.length - pinned;
      return { rows: [...top, ...head.slice(0, pinned), ...left > 0 ? seen([...head.slice(pinned), ...body, ""], left, focus && [focus[0] + before, focus[1] + before]) : [], ...foot].slice(0, high), isCut: true };
    };
    if (!ask) {
      const missing = this.asks.flatMap(({ header }, i) => this.given.has(i) ? [] : [header]), told = [...this.given].sort(([a], [b]) => a - b).map(([i, { options, text }]) => [...said(` ● ${this.asks[i]!.header}`), ...said(`   → ${[...options.map((one) => this.asks[i]!.options[one]!.label), ...text === null ? [] : [text]].join(", ")}`)].flat());
      return fits([` ${styled(accent, "Review your answers")}`, ""], told, [rule, "", hint(missing.length > 0 ? `⚠ Answer remaining questions before submitting: ${missing.join(", ")}` : "Ready to submit your answers?"), `${at(0)} 1. Submit answers`, `${at(1)} 2. Cancel`, hint("Enter to select · ↑/↓ to navigate · n to add a note · Esc to cancel")], false);
    }
    const { options, many } = ask, was = this.given.get(this.tab), n = options.length, box = (ticked: boolean): string => many ? `[${ticked ? "✔" : " "}] ` : "", wide = columns - (many ? 9 : 5);
    /** A name in as many rows as it needs, in the colour of what is chosen where it is. An answer with a tick box has that on its name and its pointer alone. */
    const named = (i: number, ticked: boolean, words: string, isChosen: boolean): string[] => words.split("\n").flatMap((line) => wrapped(line, wide)).map((line, j) => {
      const before = j === 0 ? `${at(i)} ${i + 1}. ${box(ticked)}` : " ".repeat(many ? 9 : 5), isOn = isChosen || i === row;
      return !many || (isOn && i === n) || j > 0 ? styled(isOn ? accent : "", before + line) : `${styled(isOn ? accent : "", `${at(i)} `)}${i + 1}. ${styled(ticked ? accent : off, `[${ticked ? "✔" : " "}]`)} ${styled(isOn ? accent : "", line)}`;
    });
    const items = options.map(({ label, description }, i) => [
      ...many ? named(i, this.ticks.has(i), Bun.stringWidth(label) > wide ? `${clipped(label, wide - 1)}…` : label, false) : named(i, false, `${label}${was?.options[0] === i ? " ✔" : ""}`, was?.options[0] === i),
      ...description ? wrapped(description, wide).map((line) => (many ? "  " : "     ") + styled(off, line)) : [],
    ]), isOwn = !many && was?.text != null && was.text === this.own;
    const keys = ["Enter to select", "↑/↓ to navigate", ...many ? ["Space to toggle"] : [], ...this.writes ? [] : ["n to add notes"], ...several ? ["Tab to switch questions"] : [], "Esc to cancel", "Ctrl+] to collapse", ...this.writes ? ["Shift+Enter for newline", "Ctrl+U to clear"] : []];
    // a sign that nobody sees stands where one writes
    return fits([...several ? [] : [`  ${ask.header}`, ""], ...said(ask.question), ""], [...items, named(n, this.own !== "", this.writes ? `${this.own}\xa0` : `${this.own || "Type something."}${isOwn ? " ✔" : ""}`, isOwn), ...many ? [[`${at(n + 1)} ${this.tab < this.asks.length - 1 ? "Next" : "Submit"}`]] : []], [rule, "", hint(keys.join(" · "))], !many);
  }
}
