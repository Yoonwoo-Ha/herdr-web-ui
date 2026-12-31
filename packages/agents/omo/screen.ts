import type { Asked, Choice, Press, Screen } from "../agent.ts";
import * as pi from "../pi/screen.ts";
import { asProse, joined, linesOf, paragraphs, placed, SENDS } from "../screen.ts";

/** OmO is pi with a form of its own for what it asks: a page for each question, and one to hand all answers in. */
interface Form { asked: Asked; ticks: boolean[]; cursor: number; /** The words in its open line, and those it was answered with before. */ own: string | null; left: string; page: string; columns: number }

/** While OmO works, it says so in the upper one. Of a long text either says how many rows stand beyond it. */
const RULE = /^──(?:─{6,}|─? .* ─+)$/, MORE = / [↑↓] \d+ more ─+$/;
const PICK = /^↑↓ move +1-9 select +space (select|toggle) /, WRITE = /^enter save and next +↑↓ back to options /, REVIEW = /^enter submit +↑ review answers /;
const OWN = "Type your own answer...";

/** What stands between the two last rules, where OmO has its input line or what it asks. */
function slot(screen: Screen): string[] {
  const lines = linesOf(screen), end = lines.findLastIndex((line) => RULE.test(line));
  return lines.slice(lines.findLastIndex((line, at) => at < end && RULE.test(line)) + 1, end);
}

function formOn(screen: Screen): Form | null {
  const inner = slot(screen), columns = Math.max(...linesOf(screen).map((line) => Bun.stringWidth(line)));
  const title = inner.findIndex(Boolean), bar = inner.findIndex((line, at) => at > title && / Submit$/.test(line));
  const hint = inner.findLastIndex((line) => /^ (?:↑↓ move|enter (?:save and next|submit)) /.test(line)), submit = inner.findLastIndex((line, at) => at < hint && /^ Submit \(\d+\/\d+ answered\)/.test(line));
  if (!/^ Ask user(?: ·|$)/.test(inner[title] ?? "") || bar < 0 || submit < bar) return null;
  const page = inner.slice(title + 1, bar + 1).join(" ").replace(/ ✓/g, "").trim(), keys = joined(inner.slice(hint));
  const drawn = inner.slice(bar + 1, submit), body = drawn.filter(Boolean), isFirst = (line: string): boolean => /^ [→ ] 1\. /.test(line);
  if (REVIEW.test(keys)) {
    const comment = body.findIndex((line) => line.startsWith(" Comment ("));
    // words somebody left there would go along
    if (body[0] !== " Review your answers" || body.slice(comment).find((line) => line.startsWith(">")) !== ">" || body.at(-1) !== ">") return null;
    return { asked: { ...SENDS, about: body.slice(1, comment).map((line) => line.trim()).join("\n"), options: [{ id: "1", label: "Submit", detail: null }] }, ticks: [], cursor: 0, own: null, left: "", page, columns };
  }
  const writing = WRITE.test(keys), many = PICK.exec(keys)?.[1] === "toggle";
  if (!writing && !PICK.test(keys)) return null;
  const last = body.findLastIndex((line) => line.slice(3).startsWith(OWN)), field = body.findIndex((line, at) => at > last && line.startsWith(">"));
  // one that is for own words alone has no answers over the row for these
  const first = body.findIndex(isFirst), from = first < 0 ? last : first;
  if (from < 1 || last < from || (field >= 0) !== writing) return null;
  const rows: { pointer: boolean; label: string[]; detail: string[] }[] = [];
  for (const line of body.slice(from, last)) {
    const [, pointer, number, label] = /^ ([→ ]) (\d+)\. (.*)$/.exec(line) ?? [];
    // what had no room goes on at the left edge
    if (label && Number(number) === rows.length + 1) rows.push({ pointer: pointer === "→", label: [label], detail: [] });
    else (line.startsWith("      ") || rows.at(-1)!.detail.length > 0 ? rows.at(-1)!.detail : rows.at(-1)!.label).push(line);
  }
  const tabs = page.split(/ {2,}/);
  const labels = rows.map(({ label }) => joined(label, columns)), under = body.findIndex((line, at) => at > last && /^ (?:Your answer \(|! )/.test(line));
  const left = joined([body[last]!.slice(3 + OWN.length), ...body.slice(last + 1, under < 0 ? undefined : under)], columns).replace(/^: /, "");
  return {
    asked: {
      text: asProse(paragraphs(drawn.slice(0, drawn.indexOf(body[from]!))), columns), about: null, ...placed(tabs.findIndex((tab) => tab.startsWith("→")) + 1, tabs.length - 1), many: many && rows.length > 0, write: true, prose: true, ...writing && { writing },
      options: rows.map(({ detail }, at) => ({ id: String(at + 1), label: labels[at]!.replace(/ ✓$/, ""), detail: joined(detail, columns) || null })),
    },
    ticks: labels.map((label) => label.endsWith(" ✓")), cursor: body[last]!.startsWith(" →") ? rows.length : rows.findIndex(({ pointer }) => pointer),
    own: writing ? body[field]!.slice(1).trim() : null, left, page, columns,
  };
}

export const question = (screen: Screen): Asked | null => formOn(screen)?.asked ?? pi.question(screen);

export function press(screen: Screen, answer: Choice): Press | null {
  const form = formOn(screen);
  if (!form) return pi.press(screen, answer);
  const { asked, ticks, cursor, own, left, page, columns } = form, { options } = answer, text = answer.text?.replace(/\s+/g, " ").trim();
  // its open line does not tell that it takes several
  const many = asked.many || (own !== null && answer.many === true), at = JSON.stringify([page, ticks, cursor, own, left]), chosen = options.map((id) => asked.options.findIndex((option) => option.id === id));
  if (chosen.includes(-1) || chosen.some((row) => row > 8) || (text && !asked.write) || (many ? chosen.length === 0 && !text : chosen.length !== (text ? 0 : 1))) return null;
  if (page.endsWith("→ Submit")) return { at, key: "enter", last: true };
  const other = many ? ticks.findIndex((tick, row) => tick !== chosen.includes(row)) : -1;
  if (own !== null) {
    // while words are being written, a number is one of them
    if (!text || other >= 0) return null;
    // what it was answered with before stands there as its line opens, and gives way; what somebody writes in the terminal does not
    return own === "" ? { at, text } : pi.holds(own, text, columns) ? { at, key: "enter", last: true } : left && own.replace(/\s+/g, " ").trim() === left.replace(/\s+/g, " ").trim() ? { at, key: "ctrl+u" } : null;
  }
  // own words from before would go along: this takes them away, and the ticks with them
  if (left && !text) return { at, key: "backspace" };
  if (other >= 0) return { at, key: String(other + 1) };
  if (text) return { at, key: cursor < asked.options.length ? "down" : "enter" };
  return many ? { at, key: "tab", last: true } : { at, key: String(chosen[0]! + 1), last: true };
}

/** Whether rows of its line are out of sight, and with those at its top its sign. */
function cutOn(screen: Screen): { top: boolean; end: boolean } {
  const [end, top] = linesOf(screen).filter((line) => RULE.test(line)).reverse().map((line) => MORE.test(line));
  return { top: top === true, end: end === true };
}
/** Read a pasted reply back too, but never offer to replace an answer somebody has begun at the terminal. */
export const typed = (screen: Screen): string | null => input(screen) && slot(screen).join("\n").slice(1).trim();
export const written = (screen: Screen): string | null => Object.values(cutOn(screen)).includes(true) || asides(screen) ? null : typed(screen);

/** OmO's line begins with `❯`. */
export function input(screen: Screen): "empty" | "draft" | null {
  const inner = slot(screen);
  return !(cutOn(screen).top || /^❯(?: |$)/.test(inner[0] ?? "")) || question(screen) ? null : inner.join("").trim() === "❯" ? "empty" : "draft";
}

/** Over its line stands what it asked and goes on without, or ended its turn without. What was said begins a column in, also where it has these words. */
const PENDING = /^\? (?:Question pending \((\d+) unanswered\)|(\d+) questions pending)(?: ·|$)/;
/** What is above the box, excluding any lines of the draft itself. */
function above(screen: Screen): string[] {
  const lines = linesOf(screen), end = lines.findLastIndex((line) => RULE.test(line));
  const start = lines.findLastIndex((line, at) => at < end && RULE.test(line));
  return lines.slice(0, Math.max(start, 0));
}
export function asides(screen: Screen): number | null {
  if (input(screen) === null) return null;
  const [, unanswered, calls] = PENDING.exec(above(screen).findLast((line) => PENDING.test(line)) ?? "") ?? [];
  return Number(unanswered ?? calls ?? 0);
}

/** Only the native invitation to type a reply frees a blocked pane. Its countdown can change during a paste. */
export function replyTo(screen: Screen): string | null {
  if (input(screen) === null) return null;
  const lines = above(screen), at = lines.findLastIndex((line) => PENDING.test(line));
  if (at < 0) return null;
  const rows = lines.slice(at + 1), hint = rows.findLastIndex((line) => /^enter(?: or | to |$)/.test(line));
  if (hint < 1 || !/^enter(?: or \S+)? to answer · \/answer · or just type your reply$/.test(joined(rows.slice(hint)))) return null;
  return [lines[at]!.split(" ·")[0], ...rows.slice(0, hint)].join("\n");
}

/** The interrupt hint belongs to the rule above the prompt. A memory spinner below it is independent. */
export function activity(screen: Screen): { working: boolean; count: number } | null {
  const lines = linesOf(screen), end = lines.findLastIndex((line) => RULE.test(line));
  const top = lines.findLastIndex((line, at) => at < end && RULE.test(line));
  if (top < 0 || !/^❯(?: |$)/.test(lines[top + 1] ?? "")) return null;
  const footer = lines.slice(end + 1).findLast(Boolean) ?? "";
  if (!/OmO Native/.test(footer)) return null;
  const count = [...footer.matchAll(/\b(?:terminal-(?:background-sessions|monitors)|children): (\d+)/g)].reduce((sum, match) => sum + Number(match[1]), 0);
  if (/esc to interrupt/.test(lines[top]!)) return { working: true, count };
  return /\b(?:waiting_background|waiting_children|waiting_human|done|idle|reflecting)\b/.test(footer) ? { working: false, count } : null;
}

export const fails = (terminal: string): boolean => /^ *Error: /m.test(terminal);

/** The line at its foot counts how much of the model's memory is full: nothing yet. What went wrong all the same is to be read; what it only warns of as it starts, as that it is offline, keeps nobody from beginning. */
export const unsaid = (terminal: string): string | null => input(terminal) !== null && !fails(terminal)
  && /(?:^|[ …]• )0\/\S+ \(0\.0%\)/.test(linesOf(terminal).findLast((line) => /\d\/\S+ \(\d/.test(line)) ?? "") ? terminal : null;
