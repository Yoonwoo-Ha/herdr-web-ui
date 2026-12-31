import type { Asked, Choice, Press, Screen } from "../agent.ts";
import { asProse, beginsText, type Cell, cells, colorsUnder, dedented, joined, linesOf, numbered, paragraphs, parted, placed, type Row as Numbered, SENDS, showsText, tabsIn, UNREADABLE, unsaidUnder, upTo } from "../screen.ts";

/**
 * Claude Code draws all its dialogs alike since 2.1.340, and this reads that one form: a rule across the pane, what it is
 * about, what it asks, the answers in one block with `❯` at one of them, and its keys, `esc to …` among them, as the
 * last thing on the screen. What has another form is no question here.
 */
interface Dialog {
  asked: Asked;
  /** Every line `❯` can stand at: the options, then the line for own words, then Submit. */
  rows: Row[];
  cursor: number;
  /** The row for an answer in one's own words, and the one that hands several ticks in. */
  write: number | null;
  submit: number | null;
  /** The key that takes the row at `❯`. */
  take: string;
  /** Without rows, the key of each answer. */
  each?: string[];
}
interface Row extends Pick<Numbered, "label" | "more"> { ticked: boolean | null }

function ticked({ label, more }: Numbered): Row {
  const [, box, words] = /^\[([ ✔])\] (.*)$/.exec(label) ?? [];
  return { label: words ?? label, more, ticked: box === undefined ? null : box === "✔" };
}

/** What goes across all of Claude's part of the screen: the rule over a dialog, which may have a hint in it, and the dashes around a command. */
const ACROSS = /^(?:─{8,}|╌{8,}|▔{8,}(?: [^▔]+ ▔(?=[ │]|$))?)/;
/** Where in a line a `│` stands in this column, or -1. */
const barAt = (line: string, column: number): number => Array.from(line.matchAll(/│/g), ({ index }) => index).find((at) => Bun.stringWidth(line.slice(0, at)) === column) ?? -1;
/**
 * The lines of a screen as `given`, and as far as they are Claude's `own`: right of them its panel of changes may stand (`/diff`), as high as the pane and with any code in it.
 * That begins behind a line in each row, or behind a blank, and one of its first rows ends in a `✕`. `side` is how wide Claude's part is then, or null where nothing tells;
 * without a panel it is Infinity. `sure`: a line tells it, and not the length of a rule alone.
 */
function partOf(screen: Screen): { given: string[]; own: string[]; side: number | null; sure: boolean } {
  const given = linesOf(screen), rows = given.slice(0, given.findLastIndex(Boolean) + 1), rules = rows.map((row) => ACROSS.exec(row)?.[0] ?? ""), closes = rows.slice(0, 3).filter((row) => / {16}✕$/.test(row));
  // one of Claude's rules ends at its line, or nothing stands between that and the `✕`, which is far from it. Quotes have a line in each row too, and so has a table, with a `✕` in its last cell
  const lines = [...rows.flatMap((row, at) => rules[at] && row[rules[at].length] === "│" ? [rules[at]] : []), ...closes.flatMap((row) => /^(.*)│ *✕$/.exec(row)?.[1] ?? [])].map((before) => Bun.stringWidth(before));
  if (lines.length === 0 && closes.length === 0) return { given, own: given, side: Infinity, sure: false };
  const edge = lines.find((column) => rows.every((row) => barAt(row, column) >= 0));
  if (edge !== undefined) return { given, own: rows.map((row) => row.slice(0, barAt(row, edge)).trimEnd()), side: edge, sure: true };
  // one with the name of a session in it looks shorter, and is never the only one over a dialog
  const width = Math.max(0, ...rules.map((rule) => Bun.stringWidth(rule)));
  return { given, own: width > 0 ? rows.map((row) => upTo(row, width)) : given, side: width || null, sure: lines.includes(width) };
}

/** The screen without such a panel, and then without colours. */
export function own(screen: Screen): Screen {
  const { own, side } = partOf(screen);
  return side === Infinity ? screen : own.join("\n");
}

/** The width of the rule that opens a dialog. A side panel may stand right of it; a named session's rule ends in one more dash. */
function openingRule(line: string): number | null {
  const [rule] = /^(?:─{8,}|▔{3,})/.exec(line) ?? [];
  if (!rule) return null;
  const labelled = /^ .*[─▔]$/.test(line.slice(rule.length));
  return !labelled ? rule.length : rule.startsWith("▔") ? Bun.stringWidth(line) : null;
}

/** What may stand under an open dialog: a named session's rule, and the list of tasks. */
const UNDER = /^(?:─{2,} .*─|\s*(?:\d+ tasks? \(.*|[◻◼✔] .*|… \+.*|.*…))?$/;
/** `tab to amend`, `s to use this session only`; or a plan's file, which its keys stand around, and for a moment that it is saved. */
const KEY_HINT = /^\S+(?: \S+)? (?:to|for) \S|\.md$|^✔ plan saved$/;
/** Dashes stand over and under a command, a change or a plan. */
const DASHES = /^\s*╌{8,}$/;
/** An answer; `❯` is a space by then. */
const NUMBERED = /^( +(\d+)\. +)(\S.*)$/;
const PLACEHOLDERS = ["Type something else", "Tell Claude what to change"];
const PLAN_HINT = "shift+tab to approve with this feedback";

const ASKS = /^\s*Ask(?: · |\s{2}|$)/;

/** The last thing on the screen, where that ends in the keys of a dialog. */
function bottomOf(screen: Screen) {
  const { given, own: all, side } = partOf(screen);
  if (side === null) return null;
  // of a dialog higher than the pane Claude draws the lower part, or leaves out some of the answers, and says so
  const left = all.map((line) => /^ *(↑ \d+ more lines?)?(?: · )?(\+\d+ (?:more options?|.*…))?$/.exec(line)), drawn = all.map((line, at) => left[at] ? "" : line);
  const low = left.some((one) => one?.[1]);
  const rule = low ? -1 : drawn.findLastIndex((line) => openingRule(line) !== null);
  if (rule < 0 && !low) return null;
  const width = rule < 0 ? Math.max(...drawn.map((line) => Bun.stringWidth(line))) : openingRule(drawn[rule]!)!;
  // a terminal may draw a sign wider than it is measured here, and all that stands behind it elsewhere: rather no dialog than one with a letter of the panel in it
  if (side < Infinity && new Set(given.slice(Math.max(rule, 0), all.length).map((line) => Bun.stringWidth(line) > side ? parted(line, side)[1][0] : " ")).size > 1) return null;
  // over what it asks in plan mode stands the file of the plan, on the next line where that has more room for it
  const top = /^\s*Planning:(?: \/| [A-Z]:\\|$)/.test(drawn[rule + 1] ?? "") ? drawn.indexOf("", rule + 1) : rule;
  const lines = drawn.slice(top + 1).map((line) => upTo(line, width));

  const end = lines.findLastIndex((line) => !UNDER.test(line));
  const keysAt = lines.findLastIndex((line, at) => at < end && !line) + 1;
  const hints = lines.slice(keysAt, end + 1), keys = joined(hints).split(" · ");
  // what Claude says next may follow without an empty line, but not in their column
  if (new Set(hints.map((line) => line.search(/\S/))).size > 1 || !keys.every((key) => KEY_HINT.test(key)) || !keys.some((key) => /^esc to (?!interrupt)/i.test(key))) return null;
  return { low, folded: left.slice(top + 1).some((one) => one?.[2]), top, width, keys, body: lines.slice(0, keysAt) };
}

/** In auto mode Claude denies some requests by itself after a while, as nobody may be there, and counts down under them. */
const COUNTS = /^⚠ Claude Code will automatically block this request in (\d+):(\d\d), to avoid holding up an unattended session$/;
/** Without that, and for how many seconds it still waits. */
function counted(body: string[]): { body: string[]; left?: number } {
  const from = body.findLastIndex((line) => /^\s*⚠ /.test(line)), to = body.indexOf("", from), [, minutes, seconds] = from >= 0 && COUNTS.exec(joined(body.slice(from, to))) || [];
  return seconds ? { body: [...body.slice(0, from), ...body.slice(to)], left: Number(minutes) * 60 + Number(seconds) } : { body };
}

function dialogOn(screen: Screen): Dialog | null {
  const found = bottomOf(screen);
  if (!found || found.folded) return null;
  const { low, top, width, keys } = found, { body, left } = counted(found.body), modes = low ? null : byKeys(body, keys, width);
  if (modes) return modes;
  const plain = body.map((line) => line.replace("❯", " "));
  const marked = body.flatMap((line, at) => /^\s*❯ /.test(line) ? [at] : []);
  // what stands under an answer may have numbers of its own, set in further: the words of all answers begin where those at `❯` do
  const inset = (line = ""): number => /^ *(?:\d+\. +)?/.exec(line)![0].length, isAnswer = (line: string): boolean => NUMBERED.test(line) && inset(line) === inset(plain[marked[0]!]);
  const one = plain.findLastIndex((line) => isAnswer(line) && /^ +1\. /.test(line));
  const column = (line: string): number => line.search(/\S/);
  // rows without numbers begin in one column, and what they answer may stand right over them in another
  const start = one >= 0 ? one : plain.findLastIndex((line, at) => at < marked[0]! && column(line) !== column(plain[marked[0]!]!)) + 1;
  // own words may have an empty line, as the last of several is while they are taken out: under a question of its own there is nothing but the list
  // of a dialog higher than the pane the first line may be the agent's
  const asks = !low && ASKS.test(body.find(Boolean) ?? "");
  const stop = asks ? body.findLastIndex(Boolean) + 1 : body.findIndex((line, at) => at > start && !line);
  const block = plain.slice(start, stop < 0 ? undefined : stop);
  const list = one >= 0 ? numbered(block) : null, indent = list?.[0]?.indent ?? 0;
  const rows = one >= 0 ? list?.map(ticked) ?? null : bare(block, width, keys);
  const under = body.slice(start + block.length).some(Boolean);
  // its keys name the file of a plan only where there is an editor. A bar stands before what it quotes, of which nothing is its own sign, but in a plan before a row of a table
  const plan = !low && /^\s*Ready to code\?/.test(body.find(Boolean) ?? "") || keys.some((key) => key.endsWith(".md")), above = plain.slice(0, start);
  const said = above.map((line) => !plan && /^\s*│/.test(line) ? line.replace(/│ ?/, "") : /^\s*[╌─]{8,}$/.test(line) ? "" : line.replace(/ {2,}[↑↓]$/, "")), head = paragraphs(said);
  if (!rows || marked.length !== 1 || marked[0]! < start || head.length === 0) return null;

  const cursorAt = marked[0]! - start, onSubmit = /^\s*❯ +(?:Submit|Next)$/.test(body[marked[0]!]!), cursor = list ? list.findIndex(({ at }) => at === cursorAt) : cursorAt;
  if (cursor < 0 && !(asks && onSubmit)) return null;
  const on = { rows, cursor, write: null, submit: null, take: "enter" };
  const title = joined(head[0]!);

  if (asks) {
    // behind "Ask", one tab for each question and one to hand them in, in as many rows as they need
    const from = top + 1 + body.findIndex(Boolean), tabs = /\bSubmit$/.test(title) ? tabsIn(screen.split(/\r?\n/).slice(from, from + head[0]!.length).flatMap((line) => within(line, width))) : null;
    const dialog = asked(on, head.slice(1), width - 6, onSubmit, tabs !== null);
    // on the look at all answers there is no question for it to head
    const topic = dialog?.asked.sends ? "" : tabs ? tabs.name.replace(/ ✔$/, "") : /^Ask · (.+)/.exec(title)?.[1];
    // on the row for own words the key moves in those
    return dialog && { ...dialog, asked: { ...dialog.asked, ...topic && { topic }, ...tabs && placed(tabs.before, tabs.all - 2), ...tabs && tabs.before > 1 && dialog.cursor !== dialog.write ? { back: "left" } : {} } };
  }
  if (keys.some((key) => /^s (?:to use|for) this session/.test(key))) return columns(on, title);
  if (under || rows.some(({ ticked }) => ticked !== null)) return null;

  // of a long plan a part is shown, and no dashes under that
  const dashes = above.flatMap((line, at) => DASHES.test(line) ? [at] : []), cut = low || dashes.length % 2 === 1;
  const about = [...head];
  const question = joined(about.at(-1)!).endsWith("?") ? about.pop()! : about.shift()!;
  const command = !cut && dashes.length === 2 && about[0]?.[0]?.trim() === "Bash command" ? inWhole(paragraphs(said.slice(dashes[0]! + 1, dashes[1]))) : null;
  // that is no word of the plan
  if (plan && /^Ready to code\?/.test(title)) about.shift();
  // where a dialog is higher than the pane, "↑ 4 more lines" may stand in the place of the last answer
  // and without its head one of other answers may be a question of which a part is out of sight: no record has that as this would read it
  if (plan ? !joined(rows.at(-1)!.more).endsWith(PLAN_HINT) : /^Yes\b/.test(rows[0]!.label) ? !/^No\b/.test(rows.at(-1)!.label) : low) return null;
  const options = plan ? rows.slice(0, -1) : rows;
  return {
    ...on, write: plan ? rows.length - 1 : null,
    asked: {
      text: joined(question), about: inWhole(about) || null, ...command ? { command } : {}, ...plan ? { plan } : {}, ...cut ? { cut } : {}, ...left === undefined ? {} : { left }, many: false, write: plan,
      options: options.map(({ label, more }, at) => ({ id: String(at + 1), label: joined([label, ...more], width - 1 - indent), detail: null })),
    },
  };
}

const inWhole = (parts: readonly string[][]): string => parts.map(dedented).join("\n\n");

/** What it asks where the safety check of auto mode does not get through: without rows, only the keys say what there is to choose. What Escape would cancel nobody says, so that is no answer. */
function byKeys(body: readonly string[], keys: readonly string[], width: number): Dialog | null {
  const [title, ...about] = paragraphs(body), does = keys.flatMap((key) => { const [, name, what] = /^(enter|shift\+tab) to (.+)$/.exec(key) ?? []; return name ? [{ name, what: what! }] : []; });
  if (!/^ {2}Auto mode\b/.test(title?.[0] ?? "") || does.length !== 2 || body.some((line) => /^\s*❯ /.test(line))) return null;
  const options = does.map(({ what }, at) => ({ id: String(at + 1), label: what[0]!.toUpperCase() + what.slice(1), detail: null }));
  return { rows: [], cursor: 0, write: null, submit: null, take: "enter", each: does.map(({ name }) => name), asked: { text: joined(title!, width - 4), about: about.map((part) => joined(part, width - 4)).join("\n\n") || null, many: false, write: false, options } };
}

/** Rows without numbers, a line each. Where one may be the rest of the line above it, nothing tells which: no rows. */
function bare(block: readonly string[], width: number, keys: readonly string[]): Row[] | null {
  // /rewind draws a list with two lines to an entry
  if (block.length < 2 || !keys.some((key) => /^(?:enter to confirm|tab to amend)$/i.test(key))) return null;
  const unsure = block.some((line, at) => at > 0
    && (line.search(/\S/) !== block[0]!.search(/\S/) || Bun.stringWidth(`${block[at - 1]!} ${line.trim().split(" ")[0]!}`) > width - 3));
  return unsure ? null : block.map((line) => ({ label: line.trim(), more: [], ticked: null }));
}

/** A question of Claude's own (`Ask`), and the look at all answers before several of them go. */
function asked(on: Omit<Dialog, "asked">, head: readonly string[][], columns: number, onSubmit: boolean, several: boolean): Dialog | null {
  const { rows } = on;
  if (rows.map(({ label }) => label).join() === "Submit answers,Cancel") {
    return { ...on, asked: { ...SENDS, about: head.map(dedented).join("\n\n"), options: [{ id: "1", label: "Submit answers", detail: null }] } };
  }
  const many = rows.every(({ ticked }) => ticked !== null);
  const last = rows.at(-1)!;
  // under several choices stands the row that hands them in
  const submits = many && /^\s*(?:Submit|Next)$/.test(last.more.pop() ?? "");
  if (rows.length < 2 || head.length === 0 || many !== submits || (!many && rows.some(({ ticked }) => ticked !== null))) return null;
  // who comes back to a question finds a ✔ behind the answer, and own words where they were, also beside another answer. While the pointer is in those somebody may be writing them
  const taken = rows.map(({ label, ticked }) => ticked ?? / ✔$/.test(label)), counts = taken.pop() || (!many && taken.includes(true) && !PLACEHOLDERS.includes(joined(ownIn(last))));
  const own = counts && (onSubmit || on.cursor !== rows.length - 1) ? joined(ownIn(last)) : null, given = { options: taken.flatMap((is, at) => is ? [String(at + 1)] : []), text: own };
  return {
    ...on, cursor: onSubmit ? rows.length : on.cursor, write: rows.length - 1, submit: many ? rows.length : null,
    asked: {
      text: asProse(head, columns), about: null, many, write: true, prose: true, ...several && (own || given.options.length > 0) ? { given } : {},
      options: rows.slice(0, -1).map(({ label, more }, at) => ({ id: String(at + 1), label: label.replace(/ +✔$/, ""), detail: joined(more) || null })),
    },
  };
}

/** What stands in the row for own words. The ✔ is behind the first line of it. */
const ownIn = ({ label, more }: Row): string[] => [label.replace(/ +✔$/, ""), ...more];

/** A list with two columns, as /model draws it. `s` takes a row for this session, where Enter would change the default. */
function columns(on: Omit<Dialog, "asked">, title: string): Dialog | null {
  const options = on.rows.map(({ label, more }, at) => {
    const [, name, gap, detail] = /^(\S.*?)(\s{2,})(\S.*)$/.exec(label) ?? [];
    // a narrow pane wraps the names too, in the middle of a word
    if (!name || more.some((line) => line.slice(0, name.length + gap!.length).trim())) return null;
    return { id: String(at + 1), label: name.replace(/ +✔$/, ""), detail: joined([detail!, ...more]) };
  });
  if (options.length < 2 || options.includes(null)) return null;
  const [name] = title.split(" Your ");
  return { ...on, take: "s", asked: { text: `${name} for this session`, ours: [" for this session"], about: null, many: false, write: false, options: options.flatMap((option) => option ?? []) } };
}

/** Claude asks something, or waits in a dialog that has no room for all of it. herdr sees neither for certain. */
function waits(screen: Screen): boolean {
  const found = bottomOf(screen);
  return found !== null && found.keys.some((key) => /^esc to cancel$/i.test(key)) && (found.low || found.folded || ASKS.test(found.body.find(Boolean) ?? ""));
}
/** Somebody has scrolled up in it while it asks. That stands on the last row alone, over what is there, with the key that leads back as this PC calls it; under it only a named session's rule. */
const AWAY = /Waiting for your answer (?:· \S+ to scroll|\(\S+\) ↓)/;
function isAway(screen: Screen): boolean {
  // without a line nobody knows whether these words are Claude's or some code in the panel, and no key may go into a dialog that is only quoted in the view
  const { given, own, sure } = partOf(screen), rows = sure ? own : given.filter(Boolean), last = rows.at(-1) ?? "";
  // a blank row under them is one of the view as well where the line goes on beside it: then they are only said
  return AWAY.test(last) || (/^──/.test(last) && AWAY.test(rows.at(-2) ?? ""));
}
const UNSEEN: Asked = { text: "The question is out of view in the terminal.", away: true, about: null, options: [{ id: "1", label: "Show the question", detail: null }], many: false, write: false };
export const question = (screen: Screen): Asked | null => isAway(screen) ? UNSEEN : dialogOn(screen)?.asked ?? (waits(screen) ? UNREADABLE : null);

export function press(screen: Screen, { options, text, over: was }: Choice): Press | null {
  if (isAway(screen)) return !text && options.join() === "1" ? { at: "", key: "ctrl+end", last: true } : null;
  const dialog = dialogOn(screen);
  if (!dialog) return null;
  const { asked: { many, options: offered }, rows, cursor, write, submit, take, each } = dialog;
  const at = JSON.stringify([cursor, rows.map(({ label, more, ticked }) => [ticked, label, ...more])]);
  const on = (row: number, then: { key: string; last?: true } | { text: string }): Press => ({ at, ...row === cursor ? then : { key: row > cursor ? "down" : "up" } });
  const chosen = options.map((id) => offered.findIndex((option) => option.id === id));
  if (chosen.includes(-1) || (many ? chosen.length === 0 && !text : chosen.length !== (text ? 0 : 1))) return null;

  if (text && (write === null || PLACEHOLDERS.includes(text.trim()))) return null;
  if (each) return { at, key: each[chosen[0]!]!, last: true };
  // the row for own words comes first: what somebody typed there in the terminal stays, and so does all else then
  const row = write === null ? null : rows[write]!, words = row ? ownIn(row) : [], drawn = row ? [row.label, ...row.more] : [];
  const shows = (own: string): boolean => showsText(words, own) || showsText(drawn, own) || showsText(drawn, `${own} ${PLAN_HINT}`);
  const typed = Boolean(text && shows(text));
  if (text ? !typed && !PLACEHOLDERS.some(shows) : many && rows[write!]!.ticked) return was?.text && beginsText(words, was.text) ? on(write!, { key: "ctrl+u" }) : null;
  if (many) {
    const other = offered.findIndex((_, row) => rows[row]!.ticked !== chosen.includes(row));
    if (other >= 0) return on(other, { key: "space" });
  }
  if (text && !typed) return on(write!, { text });
  return on(many ? submit! : text ? write! : chosen[0]!, { key: take, last: true });
}

/** The rows of the rules above and below the input box; null where no box stands there. */
function rules(plain: readonly string[]): [top: number, end: number] | null {
  const isRule = (line: string): boolean => openingRule(line) !== null || /^─{2,} .*─$/.test(line);
  const end = plain.findLastIndex(isRule);
  const top = plain.findLastIndex((line, at) => at < end && isRule(line));
  return top >= 0 && /^[❯!]/.test(plain[top + 1]!) ? [top, end] : null;
}

/** The box a message is typed into: the rows between the screen's last two rules, and none where a dialog has its place. */
function box(screen: Screen): Cell[][] | null {
  const raw = screen.split(/\r?\n/), { own: plain, side } = partOf(screen), found = rules(plain);
  if (!found) return null;
  const [top, end] = found, width = openingRule(plain[end]!) ?? side ?? Infinity;
  return raw.slice(top + 1, end).map((line) => within(line, width));
}

/** Whether `above` right over the box is Claude's `@` file list (`    + file`, `    * agent`), all in the same grey. */
function atList(screen: Screen, raw: readonly string[], above: readonly string[], width: number): boolean {
  if (above.length === 0 || !/^ {4}[+*] \S/.test(above[0]!) || !above.every((line) => /^ {4}(?:[+*] | {2,})\S/.test(line))) return false;
  const typed = written(screen);
  if (!typed || !/(?:^|\s)@/.test(typed) || input(screen) === "empty") return false;
  if (!screen.includes("\x1b[")) return true;
  const under = colorsOf(screen), tints = new Set<string>();
  return raw.every((line, at) => {
    const shown = within(line, width).filter(({ char }) => char.trim());
    if (shown.length === 0 || shown.some(({ back }) => back)) return false;
    if (/^ {4}[+*] /.test(above[at]!) && (shown[0]!.bold || !(shown[0]!.dim || under.has(shown[0]!.color)))) return false;
    let grey = false;
    for (const { dim, bold, color } of shown) {
      if (bold) { if (color && !under.has(color)) return false; continue; }
      if (!dim && !under.has(color)) return false;
      grey = true;
      tints.add(`${dim ? "2" : ""}:${color}`);
    }
    return grey;
  }) && tints.size === 1;
}

/** Whether a recognised list or view covers part of the screen and takes the first Esc. */
export function covers(screen: Screen): boolean {
  const { own: plain, side } = partOf(screen), found = rules(plain);
  if (!found) return bottomOf(screen) !== null || /\besc to (?:close|cancel|exit|back|dismiss|decline)\b/i.test(joined(plain.filter(Boolean).slice(-3)));
  const [top, end] = found, width = openingRule(plain[end]!) ?? side ?? Infinity;
  const over = plain.slice(0, top).map((line) => upTo(line, width)), from = over.findLastIndex((line) => !line) + 1, above = over.slice(from);
  if (above.some((line) => /^ +❯ /.test(line)) || plain.slice(end + 1).some((line) => /^ +❯ /.test(line))) return true;
  return plain[top + 1]!.startsWith("❯") && atList(screen, screen.split(/\r?\n/).slice(from, top), above, width);
}

/** Beside it may stand a panel. */
function within(line: string, width: number): Cell[] {
  let column = 0;
  return cells(line).filter(({ char }) => (column += Bun.stringWidth(char)) <= width);
}

/** The colours under its box, without those of the panel: code in that may have the one of what somebody types. */
const colorsOf = (screen: Screen): ReadonlySet<string> => { const { side } = partOf(screen); return colorsUnder(screen, (line) => within(line, side ?? Infinity)); };

/** What an editor beside Claude has selected is told in the box, and is nothing typed. */
const SIGN = /^❯\s?(?:\[⧉ [^\]]+\])?/;
export const written = (screen: Screen): string | null => box(screen)?.map((row) => row.map(({ char }) => char).join("")).join("\n").replace(SIGN, "").trim() ?? null;

/** For a long paste it has a sign with the number of its breaks, and with none for one row. Those of pictures may stand beside that. */
export function typed(screen: Screen): string | null {
  const text = written(screen), [, before = "", breaks, behind = ""] = /^((?:\[Image#\d+\])*)\[(?:Pasted|\.{3}Truncated)text#\d+\+(\d+)lines?(?:\.{3})?\]((?:\[Image#\d+\])*)$/.exec(text?.replace(/\s+/g, "") ?? "") ?? [];
  return breaks === undefined ? text : `${before}[paste #1 +${Number(breaks) + 1} lines]${behind}`;
}

/** Its tip for a new conversation, and how to get at the messages that wait. */
const HINT = /^(?:Try "[^"]*"$|Press\s+up\s+to\s+edit\b)/;
/** Claude's own words in the empty box, null when somebody typed there; undefined where that cannot be told. */
function greyIn(screen: Screen): string | null | undefined {
  const found = box(screen)?.flat();
  if (!found) return undefined;
  const text = found.map(({ char }) => char).join("");
  if (text.startsWith("!")) return null;
  const from = SIGN.exec(text)![0].length;
  const words = text.slice(from).trim();
  if (!words) return "";
  let length = 0;
  const all = found.filter(({ char }) => (length += char.length) > from), typed = all.filter(({ char }) => char.trim());
  const [first, ...rest] = typed, cursor = all.find(({ inverse }) => inverse), under = colorsOf(screen);
  // The cursor is drawn over the first letter of its own words, or nowhere, and somebody may have moved theirs there. In a
  // dark theme they are dim. In a light one, or somebody's own, they have the colour of what stands under the box, and a
  // command that was typed may have the same. Without colours only its hints are known
  const isOwn = rest.length === 0 ? false : rest.every(({ dim }) => dim) ? first!.dim || cursor === first
    : rest.every(({ dim, color }) => dim || under.has(color)) ? first!.char !== "/" && (cursor ? cursor === first : under.has(first!.color))
    : under.size === 0 && (!cursor || cursor === first) && HINT.test(words);
  if (isOwn) return words;
  return screen.includes("\x1b[") ? null : undefined;
}

export function input(screen: Screen): "empty" | "draft" | null {
  const grey = greyIn(screen);
  return grey === undefined ? null : grey === null ? "draft" : "empty";
}

/** Without the mode of its editor, for who types as in vim. */
const underBox = (screen: Screen): string[] => { const { own: lines } = partOf(screen); return lines.slice(lines.findLastIndex((line) => openingRule(line) !== null) + 1).map((line) => line.replace(/^( *)-- [A-Z ]+ -- /, "$1")); };
/** The mode it is in, which stands under its box whatever it is: "manual", "plan" or "auto mode", "accept edits". A dialog covers it. */
export const modeOf = (screen: Screen): string | undefined => box(screen) ? underBox(screen).flatMap((line) => /^ *(?:⏸|⏵⏵) (\S.*?) on\b/.exec(line)?.[1] ?? []).at(-1) : undefined;

/** "2 shells still running" it says of what its last turn started; in the line under its box it counts all that runs. */
export const background = {
  told: (words: string): boolean => /\bstill running$/.test(words),
  shown(screen: Screen): boolean | null {
    if (!box(screen)) return null;
    const told = underBox(screen)
      .some((line) => /^ *(?:(?:⏵⏵|⏸|\?) .*?· )?[1-9]\d* (?:shell|monitor|(?:[a-z]+ )*(?:agent|task|workflow))s?(?: ·|,|…|$)/.test(line) && !line.includes("esc to interrupt"));
    // while something is typed another hint may stand there
    return told || (input(screen) === "empty" ? false : null);
  },
};

/** "Continuing automatically at 12am · esc to cancel" or "Continuing shortly" under its box: Esc takes that back, but only while nothing is typed there. */
export const staysPut = (screen: Screen): string | null => box(screen) && underBox(screen).some((line) => /^\s*Continuing (?:automatically|shortly)\b/.test(line)) ? "esc" : null;

/** "(ctrl+b to run in background)" it says of a command after two seconds, and "Queued · ctrl+enter to send now" under what waits. Those keys no terminal had before kitty's; the older ones for the same are these. */
const NOW = [/^\s*\(ctrl\+b to run in background\)$/, /^\s*⎿\s+Queued · .+ to send now$/];
/**
 * A command may run while the answer that called it is still being written, and nothing on the screen tells: its record has
 * the calls of an answer only once that is whole. Only commands: what else it does then nobody has tried.
 */
export const readsNow = (screen: Screen, calls: readonly string[]): string | null =>
  calls.length > 0 && calls.every((name) => name === "Bash") && NOW.every((hint) => partOf(screen).own.some((line) => hint.test(line))) ? "ctrl+x ctrl+s" : null;

export function suggestion(screen: Screen): string | null {
  const grey = greyIn(screen);
  return grey && !HINT.test(grey) ? grey : null;
}

/** Its name stands beside its picture, or in the frame around both. It puts that up anew for `/clear`. What it does by a name nobody has said to it, but where it was told to make a conversation shorter there is one. */
export const unsaid = (terminal: string): string | null => written(terminal) === null ? null : unsaidUnder(own(terminal), /^(?: *[▐▛█▜▌▝▘]+ +|╭─+ )Claude Code v\d[\d.]*(?: ─*╮)?$/, /^ ?(?:❯(?! *\/(?!compact\b))|[●⏺])/);
