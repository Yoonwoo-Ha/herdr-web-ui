import type { Asked, Choice, Press, Screen } from "../agent.ts";
import { asProse, type Cell, cells, isNamed, joined, linesOf, paragraphs, showsText, unsaidUnder } from "../screen.ts";

/** The last line of the screen names the keys, and by that who has them: the line to write on, or a card over it. */
const footOf = (lines: readonly string[]): string => (lines.findLast(Boolean) ?? "").trim();

/** A card: a bar at its left, and under it the keys. A click or Esc takes them from it, and Tab gives them back. */
interface Card { rows: Cell[][]; texts: string[]; columns: number; foot: string }

function cardOn(screen: Screen): Card | null {
  const lines = linesOf(screen), bar = /^ {1,2}┃/, end = lines.findLastIndex((line) => bar.test(line));
  const start = lines.findLastIndex((line, at) => at < end && !bar.test(line)) + 1;
  if (end < 0 || lines.slice(end + 1).filter(Boolean).length !== 1) return null;
  const raw = screen.split(/\r?\n/).slice(start, end + 1), indent = lines[end]!.indexOf("┃");
  const rows = raw.map((line) => cells(line).slice(indent + 3));
  return { rows, texts: lines.slice(start, end + 1).map((line) => line.slice(indent + 3)), columns: Bun.stringWidth(raw[0]!) - 2 * indent - 5, foot: footOf(lines) };
}

interface Dialog {
  asked: Asked;
  /** The key of each answer; none where only the pointer reaches it. */
  keys: (string | null)[];
  /** The rows marked now: ticks, or where the pointer is. */
  marked: boolean[];
  /** Own words so far, while they are written. */
  own: string[] | null;
  /** The card does not have the keys. */
  parked: boolean;
  page: string;
}

const dialogOn = (screen: Screen): Dialog | null => {
  const card = cardOn(screen);
  return card && (permission(card) ?? form(card));
};

const ALWAYS = "Yes, and don't ask again for anything (always-approve mode)";

/** `2 (●) Yes, proceed`: a number may be missing among them, and the last answer has none. */
function permission({ texts, columns, foot }: Card): Dialog | null {
  const [, first, last] = /^(\d)\/(\d):select/.exec(foot) ?? [], parked = foot.startsWith("Tab:permission");
  const ROW = /^(?:(\d)| ) \(([○●])\) (.+)$/, title = texts.findIndex((line) => line.trim()), from = texts.findIndex((line) => ROW.test(line));
  const rows = texts.slice(from).filter(Boolean).map((line) => ROW.exec(line));
  if ((!first && !parked) || title < 0 || from < title || !/^› {2}\S/.test(texts[title]!) || rows.length < 2 || !rows.every((row) => row !== null)) return null;
  const numbers = rows.flatMap(([, number]) => number ?? []);
  if (first && (numbers[0] !== first || numbers.at(-1) !== last)) return null;
  const words: string[] = [], about: string[] = [];
  let cut = false;
  for (const line of texts.slice(title, from).filter(Boolean)) {
    const [, sign, text] = /^([│┆]) (.*)$/.exec(line) ?? [];
    if (sign === "│") about.push(text!);
    // it wraps at a space, which it marks
    else if (sign === "┆") about.push(about.pop()!.replace(/·$/, " ") + text!);
    else if (line.startsWith("… ")) cut = true;
    else if (about.length === 0) words.push(line.replace(/^›/, " "));
  }
  // what has no room of an answer is left out without a sign; the last one is always the same
  const labels = rows.map(([row, , , label]) => Bun.stringWidth(row) < columns ? label! : ALWAYS.startsWith(label!) ? ALWAYS : `${label}…`);
  cut ||= labels.some((label) => label.endsWith("…"));
  return {
    asked: {
      text: joined(words, columns - 3), about: about.join("\n").replace(/·$/, "") || null, ...cut ? { cut } : {}, many: false, write: false,
      options: labels.map((label, at) => ({ id: String(at + 1), label, detail: null })),
    },
    keys: rows.map(([, number]) => number ?? null), marked: rows.map(([, , mark]) => mark === "●"), own: null, parked, page: "",
  };
}

const KEYS = "123456789abcdef";

/** A question of a few: its answers from `1` on, and `z` for own words. The answer at the pointer is whole, and the others have a line. */
function form({ rows, texts, columns, foot }: Card): Dialog | null {
  const writing = foot === "Enter:submit  │  Esc:back", parked = foot.startsWith("Tab:question");
  if (!writing && !parked && !foot.startsWith("Tab:next answer")) return null;
  const ROW = /^([1-9a-fz]) (\([○●]\)|\[[ x]\]) /, from = texts.findIndex((line) => ROW.test(line)), z = texts.findIndex((line) => /^z /.test(line));
  const hint = texts.findIndex((line, at) => at > z && /^(?:\[\d+\/\d+\] )?↑\/↓ navigate /.test(line));
  // Grok draws its bar beside a list that has more answers than show, as a colour alone: without colours nobody can tell
  const scrolls = rows.slice(from, hint).some((row) => row.some(({ char, color, back }) => char === "█" || (char === " " && color !== "" && color.slice(3) === back.slice(3))));
  if (from < 1 || z < from || hint < 0 || scrolls || !rows.some((row) => row.some(({ color }) => color))) return null;

  const answers: { label: string[]; detail: string[]; mark: string }[] = [], own: string[] = [];
  for (let at = from; at < hint; at++) {
    const [head = "      ", key, mark] = ROW.exec(texts[at]!) ?? [];
    if (at >= z) own.push(texts[at]!.slice(head.length));
    else if (key && key !== KEYS[answers.length]) return null;
    else {
      if (key) answers.push({ label: [], detail: [], mark: mark! });
      const row = rows[at]!, name = row.slice(head.length), { label, detail } = answers.at(-1)!;
      // both columns wrap under each other; the second has the colour of the marks
      const grey = rows[writing ? from : z]!.find(({ char }) => char === "(" || char === "[")!.color, second = name.findIndex(({ char, color }) => char.trim() && color === grey);
      const words = (part: readonly Cell[]): string => part.map(({ char }) => char).join("").trim();
      label.push(words(second < 0 ? name : name.slice(0, second)));
      if (second >= 0) detail.push(words(name.slice(second)));
    }
  }
  const options = answers.map(({ label, detail }, at) => ({ id: String(at + 1), label: joined(label, columns - 6), detail: joined(detail, columns - 6) || null }));
  const many = /^z \[/.test(texts[z]!), marked = answers.map(({ mark }) => /[●x]/.test(mark)), page = joined([texts[hint]!, ...texts.slice(0, from)]);
  // own words among the ticks, or left there, are for the terminal
  if (options.length === 0 || (writing ? many || !own[0]!.startsWith("❯") : own.some((line, at) => line !== (at === 0 ? "Type your answer here" : "")))) return null;
  const cut = options.some(({ label, detail }) => label.endsWith("…") || detail?.endsWith("…"));
  return {
    asked: { text: asProse(paragraphs(texts.slice(0, from)), columns), about: null, ...cut ? { cut } : {}, many, write: !many, prose: true, options },
    keys: options.map((_, at) => KEYS[at]!), marked, own: writing ? own.map((line) => line.replace(/^❯/, "").trim()).filter(Boolean) : null, parked, page,
  };
}

export const question = (screen: Screen): Asked | null => dialogOn(screen)?.asked ?? null;

export function press(screen: Screen, { options, text }: Choice): Press | null {
  const dialog = dialogOn(screen);
  if (!dialog) return null;
  const { asked, keys, marked, own, parked } = dialog, chosen = options.map((id) => asked.options.findIndex((option) => option.id === id));
  const at = JSON.stringify([dialog.page, marked, own, parked]);
  if (chosen.includes(-1) || (text && !asked.write) || (asked.many ? chosen.length === 0 : chosen.length !== (text ? 0 : 1))) return null;
  if (parked) return { at, key: "tab" };
  if (own) return !text ? null : own.length === 0 ? { at, text } : showsText(own, text) ? { at, key: "enter", last: true } : null;
  if (text) return { at, key: "z" };
  const other = asked.many ? marked.findIndex((tick, row) => tick !== chosen.includes(row)) : chosen[0]!;
  if (other < 0) return { at, key: "enter", last: true };
  const key = keys[other];
  if (key) return { at, key, ...asked.many ? {} : { last: true } };
  return marked[other] ? { at, key: "enter", last: true } : { at, key: "down" };
}

/** The box to write on is the last thing on the screen but its keys, which go while something of Grok's own lies over it. */
function boxOn(screen: Screen): { text: string; foot: string } | null {
  const lines = linesOf(screen), end = lines.findLastIndex((line) => /^ *╰─.*╯$/.test(line)), top = lines.findLastIndex((line, at) => at < end && /^ *╭─+╮$/.test(line));
  const foot = footOf(lines), inner = lines.slice(top + 1, end), first = inner[0]?.trim() ?? "";
  if (top < 0 || lines.slice(end + 1).filter(Boolean).length !== 1 || !/^│ ❯(?: .*)?│$/.test(first) || !inner.every((line) => /^ *│.*│$/.test(line))) return null;
  // before the first message there are no keys, but its version
  const own = /:/.test(foot) ? /Shift\+Tab:mode|^Enter:send\b|:accept suggestion/.test(foot) : !lines.some((line) => /[└┘]/.test(line));
  // a bar stands beside a line that has more rows than room
  return own ? { text: inner.map((line, at) => line.trim().slice(at === 0 ? 3 : 1, -1).replace(/ █ *$/, "").trim()).join("\n").trim(), foot } : null;
}

/** With `--minimal` it draws no box: its line stands between a faint one, or what it does now, and its last one. What it proposes there is faint too. */
function lineOn(screen: Screen): string | null {
  const lines = linesOf(screen), last = lines.findLastIndex(Boolean), at = lines.findLastIndex((line, row) => row < last && /^❯(?: |$)/.test(line));
  if (at < 0 || !/ · ctrl\+o transcript$/.test(lines[last]!) || !/^(?:minimal · \/help|[\u2801-\u28ff] \S.*)$/.test(lines[at - 1] ?? "") || !lines.slice(at + 1, last).every((line) => !line || line.startsWith("  "))) return null;
  return screen.split(/\r?\n/).slice(at, last).map((row) => cells(row).slice(2).flatMap(({ char, dim }) => dim ? [] : char).join("").trimEnd()).join("\n").trim();
}

export const typed = (screen: Screen): string | null => { const box = boxOn(screen); return !box ? lineOn(screen) : box.foot.includes(":accept suggestion") ? "" : box.text; };
export function input(screen: Screen): "empty" | "draft" | null {
  const text = typed(screen);
  return text === null ? null : text ? "draft" : "empty";
}

/** What a list of its own stands between, right over the box: the upper one says how many rows there are. */
const RULE = /^ *─{8,}(?:\d+─)?$/;
/**
 * `Agent.takes`. By its source (xai-grok-pager 1.0.45, `views/slash_dropdown.rs`) a paste opens the list of its commands at once, with a `/` before each name, and
 * Enter runs the one at the pointer. Its frame is recorded for the models. Nothing is pressed where no list came up, but for a command that it is known to have.
 * A path opens none.
 */
export function takes(screen: Screen, name: string, isWhole: boolean): number | null {
  if (name.includes("/")) return null;
  const lines = linesOf(screen), end = lines.findLastIndex((line) => /^ *╭─+╮$/.test(line)) - 1, from = lines.findLastIndex((line, at) => at < end && RULE.test(line)) + 1;
  const rows = from > 0 && RULE.test(lines[end]!) ? lines.slice(from, end) : [], shown = /^ *(?:[❯>] )?\/(\S+)/.exec(rows.find((row) => /^ *[❯>] /.test(row)) ?? rows[0] ?? "")?.[1];
  // of a plugin's `team:deploy` the last part is enough
  return shown !== undefined ? Number(isNamed(shown, name, isWhole) || shown.endsWith(`:${name}`)) : isWhole ? null : 0;
}

/** With `--minimal` the last line tells how many messages wait, and nothing else does. */
export const queued = (screen: Screen): number => Number(/ · (\d+) queued · \/queue\b/.exec(footOf(linesOf(screen)))?.[1] ?? 0);

/** Esc only looks back; Ctrl+C stops the work, and quits a Grok at rest. Its last line names that key while it works. */
export const stop = (screen: Screen): string | null => footOf(linesOf(screen)).split("│").some((key) => key.trim() === "Ctrl+c:cancel") ? "ctrl+c" : null;

export function suggestion(screen: Screen): string | null {
  const box = boxOn(screen);
  return box?.text && box.foot.includes(":accept suggestion") && !box.text.endsWith("…") ? box.text : null;
}

/** Its first page has its name and what is new in a frame, which goes with the first message. */
export const unsaid = (terminal: string): string | null => unsaidUnder(terminal, /^ *│.* Grok Build +\d[\d.]* *│$/, /^ *(?:│ *)?❯/);
