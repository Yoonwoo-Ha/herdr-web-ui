import type { Asked, Choice, Press, Screen } from "../agent.ts";
import { asProse, cells, colorsUnder, dedented, joined, linesOf, paragraphs, placed, showsText, UNREADABLE, unsaidUnder } from "../screen.ts";

/**
 * Antigravity draws a dialog under a title over a rule: what it is about, what it asks, the answers with `>` at one of
 * them, and its keys; then its status line. Only the question about a new folder has no rule.
 */
interface Dialog {
  asked: Asked;
  /** Ticks of the answers, in a question that takes several. */
  ticks: boolean[];
  /** The answers, then the row for own words. */
  cursor: number;
  /** The lines of the answer in own words, null while its line is not open. */
  own: string[] | null;
}

/** As 1.6.7 writes them. Before that what a key does had a capital: `enter Select`. */
const HINTS = ["← back", "→ next", "space toggle", "enter select", "enter submit", "enter submit all", "enter write-in", "enter confirm", "esc skip", "esc back", "tab amend", "ctrl+g edit/expand", "ctrl+g edit/expand command", "f full diff", "ctrl+r review"];
/** How the line of a dialog's keys begins. */
const KEYS_BEGIN = /^ *(?:↑\/↓ navigate|enter submit)\b/i;
/**
 * A dialog's keys that begin in the line `at`, all of them known, in small letters, and the lines that they take; null where
 * these are none. What a narrow pane has no room for is not there, but the keys of an approval go on in the next lines since 1.6.7.
 */
function keysOn(lines: readonly string[], at: number, pane: number): { keys: string; rows: number } | null {
  if (!KEYS_BEGIN.test(lines[at] ?? "")) return null;
  const partsOf = (line: string): string[] => line.trim().replace(/ ·$/, "").toLowerCase().split(" · ");
  const areKnown = (hints: readonly string[], line: string): boolean => hints.every((hint, i) =>
    HINTS.some((known) => known === hint || i === hints.length - 1 && Bun.stringWidth(line) >= pane - 2 && known.startsWith(hint)));
  const [first, ...hints] = partsOf(lines[at]!);
  if (first !== "↑/↓ navigate" && !/^enter submit(?: all)?$/.test(first!) || !areKnown(hints, lines[at]!)) return null;
  let rows = 1;
  for (let line = lines[at + rows]; line !== undefined && /^ {2}\S/.test(line) && areKnown(partsOf(line), line); line = lines[at + ++rows]) hints.push(...partsOf(line));
  return hints.length > 0 ? { keys: [first, ...hints].join(" · "), rows } : null;
}
/**
 * Under the keys stand `esc to cancel` and the model at the right, a line that somebody has it draw there, or both. That line may
 * say anything, but where a shell has its prompt there Antigravity is gone or stopped. `82%` is no prompt, nor is a line that has a dot between its parts.
 */
const READY = "(?:[$#>❯➜]|(?<!(?:^|[^\\w./-])\\d+(?:\\.\\d+)? ?)%)";
const PROMPT = new RegExp(`^ *${READY}(?: |$)|^ *(?:\\(\\S+\\) )?\\[?[^\\s@]+@[^\\s@]+(?: \\S+)*? ?${READY}(?: |$)|${READY}(?: {2,}|$)`);
const POINTER = /^( *)[>▸] /;
/** Before a number: `> notes.txt` may be the end of a command that an answer names. */
const NUMBERED = /^( *)[>▸] (?=\d+\. )/;
const WRITE = "Write-in...";
const REQUEST = "Requesting permission for:";
const TIP = "  shift+tab to auto-approve file edits";
const HIDDEN = /^\s*⋯ \(\d+ lines? hidden\)$/;

function dialogOn(screen: Screen): Dialog | null {
  const lines = linesOf(screen), drawn = screen.split(/\r?\n/);
  const pane = Math.max(...lines.map((line) => Bun.stringWidth(line)));
  const keysAt = lines.findLastIndex((line) => KEYS_BEGIN.test(line)), found = keysOn(lines, keysAt, pane);
  if (!found) return null;
  const { keys, rows: keyRows } = found, under = lines.slice(keysAt + keyRows).filter(Boolean);
  if (under.length > 2 || under.some((line) => PROMPT.test(line) && !/\S · \S/.test(line))) return null;

  // its own words are bold as its keys are. Where a command goes on at the left edge it may have the very same ones, and draw a title over a rule
  const isBold = (at: number): boolean => cells(drawn[at] ?? "").some(({ bold }) => bold), isOwn = (at: number): boolean => isBold(at) || !isBold(keysAt);
  const rule = lines.findLastIndex((line, at) => at > 0 && at < keysAt && /^─{8,}$/.test(line) && /^[A-Z][^.:]{0,62}$/.test(lines[at - 1]!) && isOwn(at - 1));
  const folder = lines.findLastIndex((line, at) => line === "Accessing workspace:" && /· enter c/.test(keys) && isOwn(at));
  // of a file higher than the pane the title is gone, and what is left is a part
  const file = /· f/.test(keys), low = rule < 0 && folder < 0 && file;
  if (rule < 0 && folder < 0 && !low) return null;
  const top = Math.max(rule, folder) + 1, body = lines.slice(top, keysAt);
  const editor = body.findLastIndex((line) => line === "  Your answer:"), open = keys.startsWith("enter");
  if (open !== editor >= 0) return null;

  const list = open ? body.slice(0, editor) : body;
  while (list.at(-1) === "") list.pop();
  const pointer = folder > rule ? POINTER : NUMBERED;
  const marked = list.findLastIndex((line) => pointer.test(line));
  const plain = list.map((line) => line.replace(pointer, "$1  "));
  // the answers begin under what it asks. Those of an approval may name a command, which has numbers of its own
  const asksItself = rule > folder && lines[rule - 1] === "Question";
  const first = folder > rule ? list.findLastIndex((line) => !line) + 1 : plain.findLastIndex((line, at) => /^ {2}1\. /.test(line) && (asksItself || isOwn(top + plain.slice(0, at).findLastIndex(Boolean))));
  // how one of these two answers goes on in a narrow pane nobody has seen, and without a number it would read as one more
  if (folder > rule && !plain.slice(first).every((line) => /^ {2}(?:Yes|No)\b/.test(line))) return { asked: UNREADABLE, cursor: 0, ticks: [], own: null };
  const rows = first < 0 ? null : answersIn(plain.slice(first), folder > rule), cursor = rows?.findIndex(({ at }) => at === marked - first) ?? -1;
  if (!rows || rows.length < 2 || cursor < 0 || list.slice(first).filter((line) => pointer.test(line)).length !== 1) return null;
  const labels = rows.map(({ label }) => label);
  const head = list.slice(0, first);

  if (asksItself) {
    const [, at, all, text] = /^Question (\d+)\/(\d+): ([^]*)$/.exec(asProse(paragraphs(head), pane)) ?? [];
    const ticks = labels.slice(0, -1).flatMap((label) => /^\[[x ]\] /.test(label) ? [label.startsWith("[x]")] : []);
    if (!text || labels.at(-1) !== WRITE || (ticks.length > 0 && ticks.length !== labels.length - 1)) return null;
    return {
      ticks, cursor, own: open ? body.slice(editor + 1).filter(Boolean).map((line) => line.replace(/^ {2}(?:> )?/, "")) : null,
      asked: { text, about: null, ...placed(Number(at), Number(all)), many: ticks.length > 0, write: true, prose: true, options: options(labels.slice(0, -1).map((label) => label.replace(/^(?:\[[x ]\]|✓) /, ""))) },
    };
  }
  if (open || labels.includes(WRITE)) return null;
  const on = { ticks: [], cursor, own: null };
  if (folder > rule) {
    const [place, question, ...note] = paragraphs(head);
    return place && question ? { ...on, asked: { text: joined([...question, ...note.flat()]), about: place.join("\n"), many: false, write: false, options: options(labels) } } : null;
  }
  while (head.at(-1) === "") head.pop();
  // the question stands at the left edge, and all that it is about is indented or parted from it
  const asks = head.findLastIndex((line) => !/^\S/.test(line)) + 1;
  const text = joined(head.slice(asks));
  if (!text.endsWith("?")) return null;
  const about = head.slice(head.findIndex(Boolean), asks), isCommand = about[0] === REQUEST;
  if (isCommand) about.shift();
  while (about.at(-1) === "") about.pop();
  if (about.at(-1) === TIP && about.at(-2) === "") about.splice(-2);
  // Dots stand for the rest of a command that fills its part of the pane: those of `go test ./...` are its own. A path is cut
  // where the pane ends, which leaves out the counts behind it
  const path = about.find(Boolean) ?? "", dots = !file && about.length > 2 && about.at(-1)!.endsWith("...");
  if (dots) about.push(about.pop()!.slice(0, -3));
  const short = dots || file && Bun.stringWidth(path) >= pane && !/\S {2}[+-]/.test(path);
  // where nothing is bold, that line in another place tells of a title that is not its own
  const cut = low || short || about.some((line) => HIDDEN.test(line)) || lines.some((line, at) => line === REQUEST && at !== rule + 2 && at < keysAt && isOwn(at));
  // each line of a command is set in, and goes on at the left edge
  const shown = about.filter((line) => !HIDDEN.test(line)), words = isCommand ? shown.map((line) => line.replace(/^ {3}/, "")).join("\n") : paragraphs(shown).map(dedented).join("\n\n");
  return { ...on, asked: { text, about: words.trim() || null, ...cut ? { cut } : {}, many: false, write: false, options: options(labels) } };
}

/** Its answers, a line each or with a number, and the line that each stands `at`. A long one goes on at the left edge, parted at a space or behind a hyphen, and what it names of a command stands as it does there. */
function answersIn(lines: readonly string[], bare: boolean): { label: string; at: number }[] | null {
  const rows: { label: string; at: number }[] = [];
  for (const [at, line] of lines.entries()) {
    const [, number, words] = bare ? ["", rows.length + 1, line.trim()] : /^ {2}(\d+)\. (\S.*)$/.exec(line) ?? [], last = rows.at(-1);
    if (words !== undefined && Number(number) === rows.length + 1) rows.push({ label: words, at });
    else if (words !== undefined || !last) return null;
    else if (line.trim()) last.label += `${/\w-$/.test(last.label) ? "" : " "}${line.trim()}`;
  }
  return rows;
}

const options = (labels: readonly string[]): Asked["options"] => labels.map((label, at) => ({ id: String(at + 1), label, detail: null }));

export const question = (screen: Screen): Asked | null => dialogOn(screen)?.asked ?? null;

export function press(screen: Screen, { options: ids, text }: Choice): Press | null {
  const dialog = dialogOn(screen);
  if (!dialog) return null;
  const { asked, ticks, cursor, own } = dialog, write = asked.options.length;
  const at = JSON.stringify([cursor, ticks, own]);
  const chosen = ids.map((id) => asked.options.findIndex((option) => option.id === id));
  if (chosen.includes(-1) || (text && !asked.write) || (asked.many ? chosen.length === 0 && !text : chosen.length !== (text ? 0 : 1))) return null;
  const to = (row: number, key: string, last?: true): Press => row === cursor ? { at, key, ...last ? { last } : {} } : { at, key: row > cursor ? "down" : "up" };

  const other = asked.many ? ticks.findIndex((tick, row) => tick !== chosen.includes(row)) : -1;
  if (own) {
    // its line holds one line, and words somebody typed there in the terminal stay
    if (!text || other >= 0) return null;
    return own.length === 0 ? { at, text: text.replace(/\s*\n\s*/g, " ") } : showsText(own, text) ? { at, key: "enter", last: true } : null;
  }
  if (other >= 0) return to(other, "space");
  if (text) return to(write, "enter");
  // Enter hands all ticks in from any row but the one for own words
  return asked.many ? to(Math.min(cursor, write - 1), "enter", true) : to(chosen[0]!, "enter", true);
}

/** What its empty line says of the mode it is in, in the colour of the status line under it. */
const MODE = /^(?:Auto|Accept-edits|Plan|Best-of-N) mode: /;

const RULE = /^─{8,}$/;
const SIGN = /^[>!](?: |$)/;
/** What takes from the commands that it lists under its line while one is written: no dialog has these keys. */
const TAKES = /^ *↑\/↓ navigate · enter select · tab c/i;
/**
 * Where the line stands, between two rules as wide as the pane: its first row, and the one behind its last. What goes on besides,
 * as commands in the background or a swarm, stands under it in parts of indented rows (`more`), each with a rule of its own,
 * whatever they say. `away`: the pointer is at one of those, which then has the sign and the keys. `lists`: commands stand right under
 * the line that may be meant there. Anything else down there lies over the line.
 */
function place(lines: readonly string[]): { from: number; end: number; more: boolean; away: boolean; lists: boolean } | null {
  const last = lines.findLastIndex((line) => RULE.test(line)), below = lines.slice(last + 1).filter(Boolean), takes = below.findIndex((line) => TAKES.test(line)), lists = takes >= 0, under = below.slice(takes + 1);
  if (last < 0 || under.length === 0 || under.length > 3 || keysOn(under, 0, Bun.stringWidth(lines[last]!))) return null;
  // the rule over what somebody said is a little shorter
  const rules = lines.flatMap((line, at) => line === lines[last] ? [at] : []), parts = rules.slice(1).map((end, at) => lines.slice(rules[at]! + 1, end));
  const isMore = (rows: readonly string[]): boolean => rows.every((line) => /^(?: +|> )\S/.test(line));
  let away = false;
  for (let at = parts.length - 1; at >= 0; at--) {
    const rows = parts[at]!, over = parts.slice(0, at).findLast((rows) => !isMore(rows) || SIGN.test(rows[0] ?? ""));
    // one with the pointer at it has a line over it, and is never empty
    if (SIGN.test(rows[0] ?? "") && (rows[0]!.length === 1 || lists || !SIGN.test(over?.[0] ?? ""))) return { from: rules[at]! + 1, end: rules[at + 1]!, more: at < parts.length - 1, away, lists };
    if (!isMore(rows)) return null;
    away ||= rows.some((line) => line.startsWith(">"));
  }
  return null;
}

const KEYS = /^ *(?:Keyboard: |↑\/↓ navigate\b|enter submit\b)/i;
/** What its status row says at the left while it keeps messages: since 1.6.7, and before. */
const KEEPS = ["press ↑ to edit queued messages", "Press up to edit queued messages"];
/** Whether it says one of these there. A narrow pane cuts that. */
const isHint = (words = "", hints = ["? for shortcuts", "esc to cancel", ...KEEPS]): boolean => { const begins = words.replace(/(?:…|\.{3})$/, ""); return begins.length > 6 && hints.some((hint) => hint.startsWith(begins)); };
/**
 * What its own status row says at the right. That row stands under its line, or under the keys of what lies over that, and nowhere
 * else: the same words in a dialog, in what a command printed or in a status line of the person's own are none of it.
 */
export function status(screen: Screen): string | null {
  const lines = linesOf(screen), over = lines.findLastIndex((line) => /^─{8,}$/.test(line) || KEYS.test(line));
  if (over < 0 || !KEYS.test(lines[over]!) && !place(lines)) return null;
  const keys = keysOn(lines, over, Math.max(...lines.map((line) => Bun.stringWidth(line))));
  const rows = lines.slice(over + (keys?.rows ?? 1)).filter(Boolean).map((line) => line.split(/ {2,}/));
  // with nothing at the left it is the first one
  return (rows.findLast((parts) => isHint(parts.find(Boolean))) ?? rows.slice(0, 1).find(([left]) => left === ""))?.at(-1) ?? null;
}

/**
 * A stopped job can leave its rule and prompt above the live one. Once the live
 * line has words, it looks just like a pointer in a task tray. Only during a
 * paste do we know where the empty prompt stood. Require its entire surroundings
 * to stay put, apart from the shortcuts hint that disappears while typing.
 */
export function pasted(before: Screen, screen: Screen, words: string): boolean | undefined {
  const now = linesOf(screen);
  // A paste can fill the pane. With a rule still visible, a matching suffix
  // could just be the model or effort in the footer.
  if (!now.some(line => RULE.test(line))) return undefined;
  // or leave the lower rule alone in it, with nothing but its rows over that
  const lowest = now.findIndex(line => RULE.test(line));
  if (now.findLastIndex(line => RULE.test(line)) === lowest && now.slice(0, lowest).every((line, at) => /^(?: {2}|$)/.test(line) || (at === 0 && line.startsWith("> ")))) return undefined;
  const prior = linesOf(before), at = place(prior);
  if (!at || at.away || at.end !== at.from + 1 || prior[at.from] !== ">") return false;
  if (!prior.slice(0, at.from).every((line, i) => line === now[i])) return false;
  const frame = now.slice(at.from - 1), prompt = place(frame);
  if (!prompt || prompt.away || prompt.from !== 1 || prompt.more !== at.more) return false;
  const footer = (lines: string[]) => lines.join("\n").trimEnd();
  const under = footer(prior.slice(at.end)).replace(/\n\? for shortcuts(?= )/, hint => "\n" + " ".repeat(hint.length - 1));
  if (footer(frame.slice(prompt.end)) !== under) return false;
  // AGY aligns continuation rows under the text after "> ". A separator
  // in the message is still a continuation row, not an editor boundary.
  const rows = words.trimEnd().split(/\r?\n/);
  return words.trim() !== "" && prompt.end === rows.length + 1 &&
    rows.every((row, i) => frame[i + 1] === ((i ? "  " : "> ") + row).trimEnd());
}

export function input(screen: Screen): "empty" | "draft" | null {
  const text = typed(screen);
  return text === null ? null : text === "" ? "empty" : "draft";
}

/** What it says once somebody has stopped it, in several rows where a pane is narrow. */
const STOPPED = "⎿Interrupted·WhatshouldAntigravityCLIdoinstead?";
/** Only the hints under the current prompt count. A command may print the very same words. */
export function activity(screen: Screen): { working: boolean; count?: number } | null {
  const lines = linesOf(screen), at = place(lines);
  if (!at) return null;
  const hint = lines.slice(lines.findLastIndex((line) => RULE.test(line)) + 1).find(Boolean)?.trim() ?? "";
  if (!["? for shortcuts", "esc to cancel", ...KEEPS].some((words) => hint.startsWith(words))) {
    // behind a draft, or a line of the person's own, there is none. What came after the stop would stand under it
    const over = lines.slice(0, at.from - 1).join("");
    return over.slice(over.lastIndexOf("⎿")).replace(/\s+/g, "") === STOPPED ? { working: false } : null;
  }
  return { working: !hint.startsWith("?"), count: Number(/ · (\d+) task\(s\) · \/tasks\b/.exec(hint)?.[1] ?? 0) };
}

/**
 * How many messages it keeps for after its turn, or until what it started is over: each has a row right over its line, and the
 * last one says how to have them read now. Where anything else stands between, its status row says that there are some.
 */
export function queued(screen: Screen): number {
  const lines = linesOf(screen), at = place(lines), over = at ? lines.slice(0, at.from - 1) : [];
  const rows = /^▸ .*\(alt\+m to send immediately\)$/.test(over.at(-1) ?? "") ? over.length - 1 - over.findLastIndex((line) => !line.startsWith("▸ ")) : 0;
  const hint = lines.slice(lines.findLastIndex((line) => RULE.test(line)) + 1).find(Boolean)?.trim() ?? "";
  return rows || Number(at !== null && (KEEPS.some((words) => hint.startsWith(words)) || isHint(hint.split(/ {2,}/)[0], KEEPS)));
}

/** All that somebody typed into its line; null where that is not on the screen. */
export function typed(screen: Screen): string | null {
  const lines = linesOf(screen), at = place(lines);
  if (!at || at.away) return null;
  const typed = lines.slice(at.from, at.end).join("\n");
  if (typed.startsWith("!")) return typed;
  const words = typed.slice(1).trim(), under = colorsUnder(screen);
  const isMode = MODE.test(words) && screen.split(/\r?\n/).slice(at.from, at.end).flatMap(cells).filter(({ char }) => char.trim()).slice(1).every(({ color }) => under.has(color));
  return isMode ? "" : words;
}

/** The same, where no list is open: with one nobody has tried the keys that take it out. */
export const written = (screen: Screen): string | null => place(linesOf(screen))?.lists ? null : typed(screen);

/** Where something goes on under the line, somebody has asked for that. */
export const unsaid = (terminal: string): string | null => written(terminal) === null || place(linesOf(terminal))!.more ? null : unsaidUnder(terminal, /^(?: *[▄▀]+)* *Antigravity CLI \d[\d.]*$/, /^ *(?:>(?! *\/)(?: |$)|[✦●■] )/);
