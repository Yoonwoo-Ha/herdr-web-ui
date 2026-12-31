import type { Asked, Choice, Press, Screen } from "../agent.ts";
import { cells, joined, linesOf, paragraphs, parted, placed, UNREADABLE } from "../screen.ts";

/**
 * What it asks a person, as dsh-tui 0.20.0 draws that right over its foot, in English or Chinese:
 *
 *     ───────────▾  📋 Question 1/2  · 2 left  ───────────
 *
 *     ◈ Platforms
 *     Which platforms should we test?
 *
 *     ❯◉ iOS
 *        What it says of that
 *      ○ Android
 *      ✎ Custom answer： Type directly…
 *
 *     ↑/↓ select · Space multi-select · … · ←/→ switch question · Ctrl+K to fold / click the header
 */
const HEAD = /▾ +📋 *(?:Question +(\d+)\/(\d+)|提问 *· *第 *(\d+)\/(\d+) *题)/, KEYS = /^ *(?:↑\/↓ (?:select|选择)|Type answer|输入回答) /, LAST_KEY = /(?:click the header|点标题行收起)$/;
/** An answer behind the pointer and its sign: `●` one that is taken, `◉` one of several. */
const ROW = /^( *)([❯ ])([●○◉]) (\S.*)$/;
/** The line for own words. A long text leaves its name a column of its own, and the sign between the two may go. */
const OWN = /^( *)([❯ ])✎ (?:([^：]*)：(.*)|(\S+) {2,}(\S.*))$/;
/** How its conversation and its line for messages begin, which its foot never does: but for the count of what runs behind. */
const TALK = /^ *(?!● \d+(?: ·|$))[╭╰│⌸●❯!⎿▾▴◈✎·]/;

interface Form { asked: Asked; cursor: number; ticks: boolean[] }

/** undefined where none waits, and null where one does that cannot be read whole. */
function formOn(screen: Screen): Form | null | undefined {
  const lines = linesOf(screen), head = lines.findLastIndex((line) => HEAD.test(line)), body = lines.slice(head + 1), keysAt = body.findLastIndex((line) => KEYS.test(line));
  const under = body.slice(keysAt), last = under.findIndex((_, at) => LAST_KEY.test(joined(under.slice(0, at + 1)))), foot = under.slice(last + 1).filter(Boolean);
  // one that was answered stays in the conversation, with something else under it
  if (head < 0 || keysAt < 0 || last < 0 || foot.length > 3 || foot.some((line) => TALK.test(line))) return undefined;
  const [n, all] = HEAD.exec(lines[head]!)!.slice(1).filter(Boolean).map(Number) as [number, number], keys = joined(under.slice(0, last + 1)), width = Bun.stringWidth(lines[head]!.trim());
  const ownAt = body.findIndex((line, at) => at < keysAt && OWN.test(line)), [, edge = "", pointer, name, text = "", first, rest = ""] = OWN.exec(body[ownAt] ?? "") ?? [], isTyping = pointer === "❯";
  // words that somebody typed there, or an answer's name beside them, would go with any answer from here: the terminal has it then. Its own hint is gone once the pointer is there
  const column = Bun.stringWidth(body[ownAt] ?? "") - Bun.stringWidth(text || rest), wraps = body.slice(ownAt + 1).findIndex((line) => !line.startsWith(`${edge}   `)), more = body.slice(ownAt + 1, ownAt + 1 + Math.max(0, wraps)).map((line) => parted(line, column));
  if (!/^(?:Customanswer|自定义回答)$/.test([name ?? first ?? "", ...more.map(([label]) => label)].join("").replace(/\s/g, "")) || !(isTyping ? /^$/ : /^(?:Type directly…|直接输入…)?$/).test((text || rest).trim()) || more.some(([, words]) => words.trim())) return null;
  const rows: { isAt: boolean; sign: string; label: string; detail: string[] }[] = [];
  let from = ownAt, detail: string[] = [];
  for (let at = ownAt - 1; at >= 0; at--) {
    const line = body[at]!, [, indent, mark, sign, label] = ROW.exec(line) ?? [];
    if (label && indent === edge) { rows.unshift({ isAt: mark === "❯", sign: sign!, label, detail }); detail = []; from = at; } else if (line.startsWith(`${edge}   `)) detail.unshift(line); else if (line) break;
  }
  const many = / Space (?:multi-select|多选)(?= )/.test(keys) || rows.some(({ isAt, sign }) => sign === "◉" || (sign === "●" && !isAt));
  if (detail.length > 0 || rows.filter(({ isAt }) => isAt).length + Number(isTyping) !== 1 || isTyping !== /^(?:Type answer|输入回答) /.test(keys)) return null;
  // with the pointer on the line for own words nothing but ticks tells whether it takes several
  if (many ? false : isTyping || rows.some(({ isAt, sign }) => isAt !== (sign === "●"))) return null;
  const over = body.slice(0, from), [top = [], ...parts] = paragraphs(over), topic = /^ *◈ (.+)$/.exec(top[0] ?? "")?.[1], [asks = [], ...abouts] = topic && top.length === 1 ? parts : [topic ? top.slice(1) : top, ...parts];
  // a long question is folded, and so is a long list
  if (asks.length === 0 || over.some((line) => /^ *(?:… +\d+ |[↑↓] )/.test(line))) return null;
  const ticks = many ? rows.map(({ sign }) => sign !== "○") : [], given = ticks.flatMap((is, at) => is ? [String(at + 1)] : []);
  return {
    cursor: isTyping ? rows.length : rows.findIndex(({ isAt }) => isAt), ticks,
    asked: {
      text: joined(asks, width), about: abouts.map((part) => joined(part, width)).join("\n\n") || null, ...topic && { topic }, ...placed(n, all), many, write: false,
      ...n > 1 && /←\/→|行首←/.test(keys) && { back: "left" }, ...given.length > 0 && { given: { options: given, text: null } },
      options: rows.map(({ label, detail }, at) => ({ id: String(at + 1), label, detail: joined(detail, width - 3) || null })),
    },
  };
}

export function question(screen: Screen): Asked | null {
  const form = formOn(screen);
  return form === undefined ? null : form?.asked ?? UNREADABLE;
}

export function press(screen: Screen, { options, text }: Choice): Press | null {
  const form = formOn(screen), chosen = options.map((id) => form?.asked.options.findIndex((option) => option.id === id) ?? -1);
  if (!form || text || chosen.length === 0 || chosen.includes(-1) || (!form.asked.many && chosen.length > 1)) return null;
  const { asked, cursor, ticks } = form, at = JSON.stringify([asked.place, cursor, ticks]);
  const to = (row: number, key: string, last?: true): Press => cursor === row ? { at, key, ...last && { last } } : { at, key: row > cursor ? "down" : "up" };
  const other = ticks.findIndex((tick, row) => tick !== chosen.includes(row));
  if (other >= 0) return to(other, "space");
  // on the line for own words Enter asks for some
  return to(asked.many ? Math.min(cursor, ticks.length - 1) : chosen[0]!, "enter", true);
}

/** The box that it takes messages in, which has round corners: from its upper edge to its lower one. */
function boxOn(lines: readonly string[]): [top: number, end: number] | null {
  const end = lines.findLastIndex((line) => /^ *╰─+╯$/.test(line)), top = lines.findLastIndex((line, at) => at < end && /^ *╭─+╮$/.test(line));
  return top >= 0 && lines.slice(top + 1, end).every((line) => /^ *│.*│$/.test(line)) ? [top, end] : null;
}

/** Its line in that box, and the sign before it: a `/` takes the place of `❯`, and begins a command. */
function lineOn(screen: Screen): { lines: string[]; top: number; end: number; sign: string } | null {
  const lines = linesOf(screen), [top, end] = boxOn(lines) ?? [0, 0], [, sign] = /^ *│ ([❯⌘])(?: |$)/.exec(lines[top + 1] ?? "") ?? [];
  return !sign || formOn(screen) !== undefined ? null : { lines, top, end, sign };
}

/** What it says there by itself is as grey as the end of the line under the box. Of each row only the first letter and the last are the box's own. */
export function input(screen: Screen): "empty" | "draft" | null {
  const raw = screen.split(/\r?\n/), line = lineOn(screen);
  if (!line) return null;
  const { top, end, sign } = line, grey = cells(raw[end + 1] ?? "").findLast(({ char }) => char.trim())?.color, typed = raw.slice(top + 1, end).flatMap((row, at) => cells(row).filter(({ char }) => char.trim()).slice(at === 0 ? 2 : 1, -1));
  if (sign === "❯" && typed.every(({ color }) => grey && color === grey)) return "empty";
  return screen.includes("\x1b[") ? "draft" : null;
}

/** Its rows, each without the sides of the box and what stands before the first. */
export function typed(screen: Screen): string | null {
  const line = lineOn(screen);
  return line && (input(screen) === "empty" ? "" : line.lines.slice(line.top + 1, line.end).map((row) => row.replace(/^ *│ (?:[❯⌘] ?| {2})?|│$/g, "").trimEnd()).join("\n"));
}

/** Its first screen has the box in its midst, and its own version under that. Later the box stands lowest, over a foot that says none. */
export function unsaid(terminal: string): string | null {
  const lines = linesOf(terminal), [top] = boxOn(lines) ?? [];
  return top !== undefined && lines.slice(top).some((line) => / dsh-tui v\d\S*$/.test(line)) && !lines.slice(0, top).some((line) => /^ *❯ /.test(line)) ? terminal : null;
}
