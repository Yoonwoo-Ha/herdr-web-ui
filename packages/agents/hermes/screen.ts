import type { Asked, Choice, Press, Screen } from "../agent.ts";
import { asProse, type Cell, cells, joined, linesOf, paragraphs, showsText } from "../screen.ts";

const RULE = /^─{8,}$/, STATUS = " ☤ ";
/** The line to write on: a sign goes before its `❯`, and stands for it in a narrow pane. */
const LINE = /^(?:([☤⚠?✎]) (?:❯ |❯$)?|[☤⚠?✎]$|(?:[\w-]+ )?❯(?: |$))/;

interface Foot { above: string[]; status: boolean; sign: string; own: Cell[][] }

/**
 * Hermes's last lines: its status, over the line to write on or since 0.23 under it, between rules where there is room. A
 * long text shows its last rows only, without the sign before the first.
 */
function footOf(screen: Screen): Foot | null {
  const lines = linesOf(screen), raw = screen.split(/\r?\n/);
  let end = lines.findLastIndex(Boolean);
  const under = lines[end]?.startsWith(STATUS) ?? false;
  if (under) end--;
  // its own rules and signs have a colour, and what somebody writes has none
  const hasColor = (at: number): boolean => Boolean(cells(raw[at] ?? "")[0]?.color), isOwn = (at: number): boolean => lines[at]?.startsWith("──") === true && hasColor(at), isColored = isOwn(end);
  if (RULE.test(lines[end] ?? "")) end--;
  const first = isColored ? lines.findLastIndex((_, at) => at < end && isOwn(at)) + 1 : lines.findLastIndex((line, at) => at <= end && LINE.test(line) && lines[at - 1]?.startsWith("──"));
  const [mark, sign] = (!isColored || hasColor(first) ? LINE.exec(lines[first] ?? "") : null) ?? [""], over = lines[first - 2]?.startsWith(STATUS) ?? false;
  if (first < 0 || (!mark && (!isColored || first === 0 || end < first + 2))) return null;
  const rows = raw.slice(first, end + 1).map(cells), isDrawn = (row: readonly Cell[]): boolean => row.every(({ char, color, back }) => char === " " || color !== "" || back !== "");
  rows[0]!.splice(0, mark.length);
  // commands may be listed under the name of one. They have a look, as the rules have, and of what somebody typed only a tab has one
  const own = /^\/\S*$/.test(lines[first]!.slice(mark.length)) && rows.slice(1).every(isDrawn) ? rows.slice(0, 1) : rows;
  return { above: lines.slice(0, first - (over ? 2 : 1)), status: under || over, sign: sign ?? (/^[☤⚠?✎]$/.test(mark) ? mark : ""), own };
}

const wordsOf = (own: readonly Cell[][]): string[] => own.map((line) => line.map(({ char }) => char).join("").trim());
/** What Hermes writes there itself is slanted. */
const proposed = (own: readonly Cell[][]): boolean => own.length === 1 && own[0]!.every(({ char, italic }) => italic || char === " ");

/** The status goes while a list of Hermes's own is open, and for a moment after the pane changes its size. */
export function input(screen: Screen): "empty" | "draft" | null {
  const foot = footOf(screen);
  if (!foot?.status || (foot.sign && foot.sign !== "☤")) return null;
  return !wordsOf(foot.own).some(Boolean) ? null : proposed(foot.own) ? "empty" : "draft";
}

/** A tab reads `^I` there. */
export const typed = (screen: Screen): string | null => { const foot = footOf(screen); return !foot ? null : proposed(foot.own) ? "" : wordsOf(foot.own).join("\n"); };

/**
 * Ctrl+C, which quits a Hermes at rest: only while its empty line says that it works, in the words of 0.21 or of 0.23.
 * With a draft there it would clear the draft.
 */
export function stop(screen: Screen): string | null {
  const words = wordsOf(footOf(screen)?.own ?? []).join("").replaceAll(" ", "");
  return /^(?:msg=\w+·.*Ctrl\+Ccancel|typeto(?:steer|redirect|queueamessageforafter)thisturn(?:·Tabqueuesitforafter)?)$/.test(words) ? "ctrl+c" : null;
}

/** What it says before anybody has said anything there: who it is, or that it has begun anew, a tip, and that there is a newer one. */
const OWN = /^(?:Welcome to Hermes Agent!|  ✨ .*Fresh start!|✦ Tip: |⚠ update available\b)/, HEAD = /^(?:Welcome to Hermes Agent!|  ✨ .*Fresh start!)/;
/** Whatever else stands between that and its line may be a message, or what came of one. */
export function unsaid(terminal: string): string | null {
  const above = footOf(terminal)?.above ?? [], at = above.findLastIndex((line) => HEAD.test(line));
  return at >= 0 && input(terminal) !== null && paragraphs(above.slice(at)).every(([line]) => OWN.test(line!)) ? linesOf(terminal).slice(at).join("\n") : null;
}

/** A box over the line, in which Hermes asks: the numbers of its rows answer. `last` says that the pointer is on the last. */
interface Dialog { asked: Asked; ticks: boolean[]; last?: boolean; write: number; own: string[] | null; at: string }

function dialogOn(screen: Screen): Dialog | null {
  const foot = footOf(screen);
  if (!foot || !["⚠", "?", "✎"].includes(foot.sign)) return null;
  const { above, own } = foot, end = above.findLastIndex((line) => /^╰─+╯$/.test(line)), top = above.findLastIndex((line, at) => at < end && /^╭─.*╮$/.test(line));
  const box = above.slice(top + 1, end), columns = Bun.stringWidth(above[end] ?? "") - 4;
  // under it are its keys, and what runs meanwhile
  if (top < 0 || above.slice(end + 1).filter(Boolean).length > 4 || !box.every((line) => /^│ .* │$/.test(line))) return null;
  const rows = box.map((line) => line.slice(2, -2).trimEnd());
  if (foot.sign !== "⚠") return asks(rows, columns, foot.sign === "✎" ? proposed(own) || showsText(wordsOf(own), "type your answer here and press Enter") ? [] : wordsOf(own) : null);
  // somebody's words there would answer in the place of a number
  return wordsOf(own).some(Boolean) && !proposed(own) && !showsText(wordsOf(own), "type 1/2/3, or use ↑/↓ then Enter") ? null : warns(rows, columns);
}

/** Rows with a number before them: the first is `1`, and what had no room goes on under it. `lines`: the line of each with its number. */
function answersIn(rows: readonly string[], row: RegExp, more: RegExp): { first: number; end: number; labels: string[][]; lines: string[] } | null {
  const first = rows.findIndex((line) => row.test(line)), labels: string[][] = [], lines: string[] = [];
  let end = first;
  for (; first >= 0 && end < rows.length; end++) {
    const [, number, label] = row.exec(rows[end]!) ?? [];
    if (label !== undefined && Number(number) === labels.length + 1) { labels.push([label]); lines.push(rows[end]!); }
    else if (more.test(rows[end]!)) labels.at(-1)?.push(rows[end]!);
    else break;
  }
  return labels.length < 2 || labels.length > 9 || rows.slice(end).some((line) => row.test(line)) ? null : { first, end, labels, lines };
}

/** A command that may do harm, or one of the person's own that asks back. */
function warns(rows: readonly string[], columns: number): Dialog | null {
  const answers = answersIn(rows, /^[❯ ] (?:\[(?=\d\] ))?(\d)[.\]] (.*)$/, /^ {4}\S/);
  if (!answers || answers.first < 2) return null;
  const { first, end, labels } = answers, before = rows.slice(1, first), after = rows.slice(end);
  const harm = /^[❯ ] 1\. /.test(rows[first]!);
  // a low pane shows less of the command, and nothing of what is wrong with it
  const cut = [...before, ...after].some((line) => /^… ?[(（]/.test(line)) || (harm && !after.some(Boolean));
  const about = (harm ? [...after, "", ...before] : before).join("\n").replace(/\n{3,}/g, "\n\n").trim();
  return {
    asked: {
      text: rows[0]!.replace(/^⚠\uFE0F?\s*/, ""), about: about || null, ...cut ? { cut } : {}, many: false, write: false,
      options: labels.map((label, at) => {
        const [name, ...detail] = joined(label, columns).split(" — ");
        return { id: String(at + 1), label: name!, detail: detail.join(" — ") || null };
      }),
    }, ticks: [], write: -1, own: null, at: "",
  };
}

/** Its questions under each other, and only the one that waits with its answers. The last answer is to write one. */
function asks(rows: readonly string[], columns: number, own: string[] | null): Dialog | null {
  const at = rows.findIndex((line) => line.startsWith("▸ ")), next = rows.findIndex((line, row) => row > at && /^[·✓] /.test(line));
  if (at < 0) return null;
  const block = rows.slice(at, next < 0 ? rows.length : next), state = rows.slice(1, at + 1).join("\n");
  const ROW = /^ {2}[❯ ] (?:\[[x ]\] )?(\d)\. (.*)$/, answers = answersIn(block, ROW, /^ {6}\S/), head = answers?.first ?? block.length;
  // without answers to choose from, only where to write is said under the question
  const text = asProse([block.slice(0, head).map((line) => line.replace(/^[▸ ] /, ""))], columns - 2).replace(/\s+Type your answer in the prompt below, then press Enter\.$/, "");
  const asked = { text, about: null, prose: true as const, options: [] };
  if (!answers) return own && !block.some((line) => ROW.test(line)) ? { asked: { ...asked, many: false, write: true }, ticks: [], write: -1, own, at: state } : null;
  if (answers.end !== block.length || !block.slice(0, head).every((line) => /^(?:▸| ) \S/.test(line))) return null;
  const ticks = answers.lines.map((line) => /^ {2}[❯ ] \[x\]/.test(line)), many = /^ {2}[❯ ] \[/.test(block[head]!), labels = answers.labels.slice(0, -1);
  // own words among the ticks, asked for in the terminal
  if (many && (own || ticks.at(-1))) return null;
  return {
    asked: { ...asked, many, write: !many, options: labels.map((label, row) => ({ id: String(row + 1), label: joined(label, columns - 7), detail: null })) },
    ticks: ticks.slice(0, -1), last: answers.lines.at(-1)!.startsWith("  ❯"), write: labels.length, own, at: state,
  };
}

export const question = (screen: Screen): Asked | null => dialogOn(screen)?.asked ?? null;

export function press(screen: Screen, { options, text }: Choice): Press | null {
  const dialog = dialogOn(screen);
  if (!dialog) return null;
  const { asked, ticks, last, write, own } = dialog, at = JSON.stringify([dialog.at, ticks, last, own]), chosen = options.map((id) => asked.options.findIndex((option) => option.id === id));
  if (chosen.includes(-1) || (text && !asked.write) || (asked.many ? chosen.length === 0 : chosen.length !== (text ? 0 : 1))) return null;
  if (own) return !text ? null : own.length === 0 ? { at, text } : showsText(own, text) ? { at, key: "enter", last: true } : null;
  if (text) return { at, key: String(write + 1) };
  const other = asked.many ? ticks.findIndex((tick, row) => tick !== chosen.includes(row)) : -1;
  if (other >= 0) return { at, key: String(other + 1) };
  // there Enter opens the line for own words
  if (asked.many && last) return { at, key: "up" };
  return { at, key: asked.many ? "enter" : String(chosen[0]! + 1), last: true };
}
