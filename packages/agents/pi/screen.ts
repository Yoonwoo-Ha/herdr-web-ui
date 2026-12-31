import type { Asked, Choice, Press, Screen } from "../agent.ts";
import { type Cell, cells, joined, linesOf, paragraphs, UNREADABLE, unwrapped } from "../screen.ts";
import { type Dialog, dialogOn as asksOn } from "./ask.ts";
import { dialogOn as questionsOn } from "./questionnaire.ts";

/** Its rule may say what goes on: ` ── ⠸ Working ────`. */
const RULE = /^ ?─{2}.*─{2}$/;
const PICK = /^↑↓ navigate enter (?:select|save) esc(?:ape)?\/ctrl\+c cancel$/;
const WRITE = /^enter submit esc(?:ape)?\/ctrl\+c cancel$/;
const LIST = /^Enter to select · \S+ to set as default · \S+ to cancel$/i;

const isStyled = ({ dim, color, back, bold, italic }: Cell): boolean => dim || bold || italic || color !== "" || back !== "";
/** The rows that pi drew across the pane. They have a colour, where the last one has: one that somebody pasted has none. */
function rulesOn(screen: Screen): { at: number[]; isColored: boolean } {
  const raw = screen.split(/\r?\n/), all = linesOf(screen).flatMap((line, at) => RULE.test(line) ? [at] : []), own = all.filter((at) => cells(raw[at]!).some(isStyled)), isColored = own.length > 0 && own.at(-1) === all.at(-1);
  return { at: isColored ? own : all, isColored };
}

/**
 * What stands between the two last rules, where pi has its input line or, instead of it, a dialog. A dialog has the same
 * rule over and under it, all the way across: a shorter one stands in the command it asks about, which must be told whole.
 */
function slot(screen: Screen, dialog = false): { inner: string[]; from: number; end: number; columns: number; /** An extension draws the line a column in, with `>` before it. */ isIn: boolean } | null {
  const lines = linesOf(screen), rules = rulesOn(screen).at, end = rules.at(-1) ?? -1, rule = lines[end] ?? "";
  const from = (rule: string): number => lines.findLastIndex((line, at) => at < end && line === rule), whole = dialog && !lines.slice(end + 1).some(Boolean) ? from(rule.slice(0, -1)) : -1;
  // before it has begun nothing stands under its first question, and herdr-core hands out the last line of a screen one sign longer than it is
  const start = dialog ? Math.max(from(rule), whole) : rules.at(-2) ?? -1;
  // under it are the folder, the counts and what extensions say
  return start < 0 ? null : { inner: lines.slice(start + 1, end), from: start + 1, end, columns: Bun.stringWidth(start === whole ? lines[start]! : rule), isIn: rule.startsWith(" ") };
}

/** Whether somebody wrote all that stands there: that has no look of its own, and something of every dialog has. */
function isWritten(screen: Screen): boolean {
  const found = slot(screen);
  if (!found || !rulesOn(screen).isColored) return false;
  return !screen.split(/\r?\n/).slice(found.from, found.end).flatMap((row, at) => cells(row).slice(at === 0 && found.isIn ? 2 : 0)).some(isStyled);
}

/**
 * pi has one form for what extensions ask, for its own trust question and for Ovis's permission: the words, the answers with
 * `→` at one of them or a line to write on, and the keys. `/model` and `/thinking` add a line to search by.
 */
function dialogOn(screen: Screen): Dialog | null {
  const found = slot(screen, true);
  if (!found) return null;
  const { inner, columns } = found, parts = paragraphs(inner);
  const keys = joined(parts.pop() ?? []).replace(/ +/g, " ");
  if (LIST.test(keys)) {
    const at = parts.findIndex((part) => part.length === 1 && part[0] === ">");
    // a long list shows a part of itself, and where it is: `(3/17)`
    const rows = (parts[at + 1] ?? []).map((line) => /^([→ ]) ([✓ ]) (\S.*)$/.exec(line));
    if (at < 0 || !rows.every((row) => row !== null)) return null;
    const now = rows.find(([, , tick]) => tick === "✓")?.[3]!.split(/ {2,}/)[0];
    const text = parts[0]?.[0] === "Thinking Level" ? "Thinking level" : "Model";
    return dialog({ text, about: now ? `Now: ${now}` : null, ours: [text, "Now: "] }, rows.map(([, pointer, , label]) => ({ pointer: pointer!, label: label! })));
  }
  if (!PICK.test(keys) && !WRITE.test(keys)) return null;
  const answers = parts.pop() ?? [];
  // the seconds that are left count down at the end of the words, but not of a command that is asked about
  const words = parts.map((part) => unwrapped(part, columns - 2).join("\n")).join("\n\n").replace(/^(?!Permission required: )([^]*?)\s*\(\d+s\)$/, "$1");
  const [text, ...more] = words.split("\n");
  if (!text) return null;
  const about = more.join("\n").trim() || null;
  if (WRITE.test(keys)) {
    const own = answers.length === 1 ? /^>(?: (.*))?$/.exec(answers[0]!) : null;
    return own && { asked: { text, about, many: false, write: true, options: [] }, cursor: 0, own: own[1] ?? "", columns };
  }
  const rows: { pointer: string; label: string }[] = [];
  for (const line of answers) {
    const [, pointer, label] = /^ ([→ ]) (?:[✓ ] )?(\S.*)$/.exec(line) ?? [];
    // the rest of a long answer stands one column in
    if (label) rows.push({ pointer: pointer!, label });
    else if (rows.length > 0 && /^ \S/.test(line)) rows.at(-1)!.label += ` ${line.trim()}`;
    else return null;
  }
  return dialog({ text, about }, rows);
}

function dialog(words: Pick<Asked, "text" | "about" | "ours">, rows: readonly { pointer: string; label: string }[]): Dialog | null {
  if (rows.filter(({ pointer }) => pointer === "→").length !== 1) return null;
  const options = rows.map(({ label }, at) => {
    const [name, detail] = label.split(/ {2,}/);
    return { id: String(at + 1), label: name!, detail: detail ?? null };
  });
  return { asked: { ...words, many: false, write: false, options }, cursor: rows.findIndex(({ pointer }) => pointer === "→"), own: null };
}

const on = (screen: Screen): Dialog | null => (isWritten(screen) ? null : dialogOn(screen)) ?? asksOn(screen) ?? questionsOn(screen);

/**
 * At the head of a form of pi-ask's stand the names of all its questions, under its title where it has one. Which keys it
 * takes somebody may have chosen, and it wants to be answered through pi, as Ovis's extension does: from here it only waits.
 */
const NAMES = /^ ← +(?:[☐☒] |☰ Review)/;
function isForm(screen: Screen): boolean {
  const [first = "", under, third = ""] = slot(screen, true)?.inner ?? [];
  return !isWritten(screen) && (NAMES.test(first) || (under === "" && NAMES.test(third)));
}

export const question = (screen: Screen): Asked | null => on(screen)?.asked ?? (isForm(screen) ? UNREADABLE : null);

export function press(screen: Screen, answer: Choice): Press | null {
  const dialog = on(screen);
  if (!dialog) return null;
  if (dialog.press) return dialog.press(answer);
  const { asked, cursor, own, columns = 0 } = dialog, text = answer.text?.replace(/\s*\n\s*/g, " ").trim();
  if (own !== null) {
    if (!text || answer.options.length > 0) return null;
    return own === "" ? { at: own, text } : holds(own, text, columns) ? { at: own, key: "enter", last: true } : null;
  }
  const row = asked.options.findIndex(({ id }) => id === answer.options[0]);
  if (row < 0 || answer.options.length !== 1 || text) return null;
  return row === cursor ? { at: String(cursor), key: "enter", last: true } : { at: String(cursor), key: row > cursor ? "down" : "up" };
}

/** Whether a line to write on holds `text`: one that is too long for its `columns` shows its end. */
export function holds(line: string, text: string, columns: number): boolean {
  const [shown, whole] = [line, text].map((words) => words.replace(/\s+/g, " ").trim()) as [string, string];
  return shown === whole || (whole.endsWith(shown) && Bun.stringWidth(line) >= columns - 5);
}

function typedIn(screen: Screen): string {
  const { inner, isIn } = slot(screen)!, typed = inner.join("\n").trim();
  return isIn ? typed.replace(/^>\s*/, "") : typed;
}
/** What stands in its line, as far as it is in sight; null where that is not on the screen. */
export const typed = (screen: Screen): string | null => input(screen) && typedIn(screen);
/** The same, where that is all of it: its rules say how many rows stand beyond them. */
export function written(screen: Screen): string | null {
  const lines = linesOf(screen), found = slot(screen);
  return found && [found.from - 1, found.end].some((at) => / [↑↓] \d+ more ─+$/.test(lines[at]!)) ? null : typed(screen);
}

/** Nothing of pi's own stands in the line. */
export function input(screen: Screen): "empty" | "draft" | null {
  const lines = linesOf(screen), found = slot(screen);
  if (!found || on(screen) || isForm(screen)) return null;
  // the keys of a dialog stand at its end or under it. Commands that are listed there while one is written may say the same of themselves
  const lists = /^\/\S*$/.test(typedIn(screen)) && lines[found.end + 1]?.startsWith("→ ");
  if (lines.some((line, at) => at > found.end && !(lists && /^(?:→| ) /.test(line)) && /^ ?Enter to |\besc to /i.test(line))) return null;
  // and it begins with an empty line: where the colours do not tell, words that read so may be one
  if (!isWritten(screen) && ((!found.inner[0] && found.inner.some(Boolean)) || /\bcancel\b|^\s*\(\d+\/\d+\)/i.test(found.inner.findLast(Boolean) ?? ""))) return null;
  return typedIn(screen) === "" ? "empty" : "draft";
}

/** The line at its foot counts what it has read and written, and how much of the model's memory is full: nothing yet. What went wrong all the same is to be read, and what a command of the shell answered, of which it keeps no record before the first word. */
export const unsaid = (terminal: string): string | null => typed(terminal) !== null && !/^ *(?:Error|Warning): /m.test(terminal) && !linesOf(terminal).some((line, at, all) => /^ \$ \S/.test(line) && /^─{8,}/.test(all[at - 1] ?? ""))
  && /^ *(?:\$0\.000 \(sub\) )?0\.0%\//.test(linesOf(terminal).findLast((line) => /\d%\/\d/.test(line)) ?? "") ? terminal : null;

/** How many messages wait. They stand together over the line that says how to edit them, each with its first line only. */
export function queued(screen: Screen): number {
  const lines = linesOf(screen), end = lines.findLastIndex((line) => /^ ↳ .*to edit all /.test(line));
  const over = lines.slice(0, Math.max(end, 0));
  return over.slice(over.findLastIndex((line) => !line.trim()) + 1).filter((line) => /^ (?:Steering|Follow-up): /.test(line)).length;
}
