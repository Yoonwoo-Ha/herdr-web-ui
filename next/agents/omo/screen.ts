import type { Asked, Choice, Press, Screen } from "../agent.ts";
import * as pi from "../pi/screen.ts";
import { asProse, joined, linesOf, paragraphs, placed, SENDS } from "../screen.ts";

/** OmO is pi with a form of its own for what it asks: a page for each question, and one to hand all answers in. */
interface Form { asked: Asked; ticks: boolean[]; cursor: number; own: string | null; page: string; columns: number }

/** While OmO works, it says so in the upper one. */
const RULE = /^──(?:─{6,}| .* ─+)$/;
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
    return { asked: { ...SENDS, about: body.slice(1, comment).map((line) => line.trim()).join("\n"), options: [{ id: "1", label: "Submit", detail: null }] }, ticks: [], cursor: 0, own: null, page, columns };
  }
  const writing = WRITE.test(keys), many = PICK.exec(keys)?.[1] === "toggle";
  if (!writing && !PICK.test(keys)) return null;
  const last = body.findLastIndex((line) => line.slice(3).startsWith(OWN)), field = body.findIndex((line, at) => at > last && line.startsWith(">"));
  const first = body.findIndex(isFirst);
  if (first < 1 || last < first || (field >= 0) !== writing) return null;
  const rows: { pointer: boolean; label: string[]; detail: string[] }[] = [];
  for (const line of body.slice(first, last)) {
    const [, pointer, number, label] = /^ ([→ ]) (\d+)\. (.*)$/.exec(line) ?? [];
    // what had no room goes on at the left edge
    if (label && Number(number) === rows.length + 1) rows.push({ pointer: pointer === "→", label: [label], detail: [] });
    else (line.startsWith("      ") || rows.at(-1)!.detail.length > 0 ? rows.at(-1)!.detail : rows.at(-1)!.label).push(line);
  }
  const tabs = page.split(/ {2,}/);
  const labels = rows.map(({ label }) => joined(label, columns)), left = body[last]!.slice(3 + OWN.length);
  // own words among the ticks, left there in the terminal
  if (many && left) return null;
  return {
    asked: {
      text: asProse(paragraphs(drawn.slice(0, drawn.findIndex(isFirst))), columns), about: null, ...placed(tabs.findIndex((tab) => tab.startsWith("→")) + 1, tabs.length - 1), many, write: !many, prose: true,
      options: rows.map(({ detail }, at) => ({ id: String(at + 1), label: labels[at]!.replace(/ ✓$/, ""), detail: joined(detail, columns) || null })),
    },
    ticks: labels.map((label) => label.endsWith(" ✓")), cursor: body[last]!.startsWith(" →") ? rows.length : rows.findIndex(({ pointer }) => pointer),
    own: writing ? body[field]!.slice(1).trim() : null, page, columns,
  };
}

export const question = (screen: Screen): Asked | null => formOn(screen)?.asked ?? pi.question(screen);

export function press(screen: Screen, answer: Choice): Press | null {
  const form = formOn(screen);
  if (!form) return pi.press(screen, answer);
  const { asked, ticks, cursor, own, page, columns } = form, { options } = answer, text = answer.text?.replace(/\s+/g, " ").trim();
  const at = JSON.stringify([page, ticks, cursor, own]), chosen = options.map((id) => asked.options.findIndex((option) => option.id === id));
  if (chosen.includes(-1) || chosen.some((row) => row > 8) || (text && !asked.write) || (asked.many ? chosen.length === 0 : chosen.length !== (text ? 0 : 1))) return null;
  if (page.endsWith("→ Submit")) return { at, key: "enter", last: true };
  if (text) {
    if (own === null) return { at, key: cursor < asked.options.length ? "down" : "enter" };
    return own === "" ? { at, text } : pi.holds(own, text, columns) ? { at, key: "enter", last: true } : null;
  }
  // while words are being written, a number is one of them
  if (own !== null) return null;
  const other = asked.many ? ticks.findIndex((tick, row) => tick !== chosen.includes(row)) : -1;
  return other >= 0 ? { at, key: String(other + 1) } : asked.many ? { at, key: "tab", last: true } : { at, key: String(chosen[0]! + 1), last: true };
}

/** All that stands in its line; null where that is not on the screen, or answers a question that waits above it. */
export const written = (screen: Screen): string | null => /^\? Question pending \(/m.test(Bun.stripANSI(screen)) ? null : input(screen) && slot(screen).join("\n").slice(1).trim();

/** OmO's line begins with `❯`. */
export function input(screen: Screen): "empty" | "draft" | null {
  const inner = slot(screen);
  return !/^❯(?: |$)/.test(inner[0] ?? "") || question(screen) ? null : inner.join("").trim() === "❯" ? "empty" : "draft";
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
