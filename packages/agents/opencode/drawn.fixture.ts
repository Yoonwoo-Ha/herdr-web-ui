/** The box in which OpenCode 2 asks whether a tool may run, for properties that need hundreds of its screens: in the colours of the recorded ones (`permission.tsx` of its tui, 2.0 to 2.7). */
import { wrapped } from "../shown.fixture.ts";

/** Its text goes on in the next row behind these signs too (packages/native/src/utf8.zig of opentui). */
const PARTS = /[^\s\-/\\.,;:!?()[\]{}]*[\s\-/\\.,;:!?()[\]{}]?/g;
const on = (back: string, text: string): string => `\x1b[0m\x1b[38;2;238;238;238m\x1b[48;2;${back}m${text}\x1b[0m`, OUT = "10;10;10", BOX = "20;20;20", FOOT = "30;30;30", CHOSEN = "250;178;131";
/** A line that has no room keeps its two ends (packages/native/src/text-buffer-view.zig). */
const middle = (text: string, columns: number): string => { const room = Math.max(0, columns - 3), from = Math.floor(room / 2); return Bun.stringWidth(text) <= columns ? text : `${text.slice(0, from)}...${text.slice(text.length - (room - from))}`; };

export interface Pane { columns: number; rows: number; /** Somebody has the box fill the screen. */ fills?: boolean }
/** What an answer for from then on would allow, by the name of the tool or by patterns; null where there is no such answer. `from`: another conversation asks. */
export interface Wants { save?: string | readonly string[] | null; from?: string | undefined }
export const labelsOf = ({ save }: Wants): string[] => ["Allow once", ...save === null ? [] : ["Always allow"], "Reject"];

/** What stands before the title of a request, by how that begins (util/permission.ts). */
const signOf = (title: string): string => ({ Call: "⚙", WebFetch: "%", Glob: "✱", Grep: "✱", Access: "←" })[title.split(" ")[0]!] ?? "→";

/** What scrolls, an empty row, and under it a box, whose lower end is out of sight in a pane that is lower. */
const page = (box: readonly string[], high: number): string[] => [...Array<string>(Math.max(0, high - 2 - box.length)).fill("  Here it comes."), "", ...box, ""].slice(0, high);
const rowOf = (inner: number, back: string, text: string): string => `${on(OUT, "  ")}${on(BOX, "┃")}${text}${on(back, " ".repeat(Math.max(0, inner - Bun.stringWidth(Bun.stripANSI(text)))))}${on(OUT, "  ")}`;

/**
 * Its box is no higher than 15 rows. What has no room in it is left out without a sign. It keeps its height in a lower pane too. `isWhole`: all of what it asks is there, with
 * `left` rows empty behind it, and `hasButtons`: the row that says what can be answered. `grows`: all of the box is, and more would make it higher. The pointer is on the answer `at`: on the one for from then on
 * the box has what that allows in place of the call.
 */
export function asks(title: string, about: string, { columns, rows: high, fills = false }: Pane, at = 0, { save = ["ls *"], from }: Wants = {}): { screen: string; isWhole: boolean; left: number; hasButtons: boolean; grows: boolean } {
  const labels = labelsOf({ save }), isNarrow = columns < 80, inner = columns - 5, named = title ? wrapped(title, inner - 7, PARTS) : [];
  const allows = typeof save === "string" ? `This will always allow ${save} for this project.` : ["This will always allow the following patterns for this project.", ...(save ?? []).map((one) => `- ${one}`)].join("\n\n");
  const rows = (labels[at] === "Always allow" ? allows : about).split("\n").flatMap((line) => wrapped(line, inner - 5, PARTS));
  const above = 3 + named.length, under = isNarrow ? 6 : 4, height = fills ? high - 2 : Math.min(15, above + rows.length + under), room = Math.max(0, height - above - under);
  const row = (back: string, text: string): string => rowOf(inner, back, text), foot = (text = ""): string => row(FOOT, on(FOOT, `  ${text}`)), head = "△ Permission required";
  const buttons = `${labels.map((label, i) => on(i === at ? CHOSEN : FOOT, ` ${label} `)).join(on(FOOT, " "))}`, keys = `ctrl+f ${fills ? "minimize" : "fullscreen"}  ⇆ select  enter confirm`;
  const box = [
    ...["", `  ${head}${from === undefined ? "" : ` ${middle(`· from ${from}`, inner - 4 - head.length)}`}`, ...named.map((words, i) => `    ${i > 0 ? " " : signOf(title)} ${words}`), "", ...Array.from({ length: room }, (_, i) => `  ${rows[i] ?? ""}`), ""].map((text) => row(BOX, on(BOX, text))),
    foot(), row(FOOT, `${on(FOOT, "  ")}${buttons}${isNarrow ? "" : on(FOOT, `   ${keys}`)}`), ...isNarrow ? [foot(), foot(keys)] : [], foot(),
  ];
  const all = page(box, high), seen = all.filter((line) => line.includes("┃")).length;
  return { screen: all.join("\n"), isWhole: rows.length <= room, left: room - rows.length, hasButtons: seen >= box.length - (isNarrow ? 3 : 1), grows: !fills && height < 15 && seen === box.length };
}

/** What it asks before it rejects something for a conversation that has a parent: why, with the `words` that somebody has written there. Where there is room the keys stand beside them. */
export function asksWhy({ columns, rows: high }: Pane, words = ""): string {
  const isNarrow = columns < 80, inner = columns - 5, keys = "enter confirm  esc cancel", room = inner - 5 - (isNarrow ? 0 : keys.length + 1), own = words.split("\n").flatMap((line) => wrapped(line, room, PARTS));
  const foot = isNarrow ? [...own, "", keys] : own.map((row, at) => at === own.length - 1 >> 1 ? `${row}${" ".repeat(room + 1 - Bun.stringWidth(row))}${keys}` : row), said = (back: string, text: string): string => rowOf(inner, back, on(back, text ? `  ${text}` : ""));
  return page([...["", "△ Reject permission", "", "Tell OpenCode what to do differently", ""].map((text) => said(BOX, text)), ...["", ...foot, ""].map((text) => said(FOOT, text))], high).join("\n");
}

/** One request after the other, as OpenCode shows them: `isHelp` where the conversation that asks has a parent. */
export interface Request extends Wants { title: string; about: string; isHelp?: boolean }
/** Who sits before it: what they see in a pane of this size, what their keys do, and what each request was answered with. */
export class Asking {
  /** Which request stands there, and on which of its answers the pointer is. */
  now = 0; at = 0;
  /** What somebody has written where it asks why. */
  why: string | null = null;
  readonly took: { request: number; label: string; why: string | null }[] = [];
  constructor(readonly requests: readonly Request[], public pane: Pane) {}
  screen(): string {
    const request = this.requests[this.now];
    return !request ? "● Done" : this.why === null ? asks(request.title, request.about, this.pane, this.at, request).screen : asksWhy(this.pane, this.why);
  }
  type(input: { key: string } | { text: string }): void {
    const request = this.requests[this.now], key = "key" in input ? input.key : null;
    if (!request) return;
    const labels = labelsOf(request), take = (label: string): void => { this.took.push({ request: this.now, label, why: this.why }); this.now++; this.at = 0; this.why = null; };
    if (this.why !== null) { if ("text" in input) this.why += input.text; else if (key === "enter") take("Reject"); else if (key === "escape") { this.why = null; this.at = 0; } return; }
    const label = key === "escape" ? "Reject" : labels[this.at]!;
    if (key === "right" || key === "left") this.at = (this.at + (key === "right" ? 1 : labels.length - 1)) % labels.length;
    else if (key === "enter" || key === "escape") { if (label === "Reject" && request.isHelp) this.why = ""; else take(label); }
  }
}
