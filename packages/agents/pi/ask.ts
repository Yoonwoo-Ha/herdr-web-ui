import type { Asked, Choice, Press, Screen } from "../agent.ts";
import { type Cell, cells, joined, linesOf, paragraphs, placed, SENDS, showsText, tabsIn, unwrapped } from "../screen.ts";

/** A question, and how it stands: the row the pointer is at, the ticks, what is typed on its line for own words. */
export interface Dialog {
  asked: Asked;
  cursor: number;
  ticks?: boolean[];
  own: string | null;
  /** How wide the pane is, where `own` may be the end of a longer text. */
  columns?: number;
  press?(answer: Choice): Press | null;
}

/** The questions of rpiv-ask-user-question, the extension many people have pi ask with: one at a time, then a look at all answers. */
const KEYS = /^ ?Enter to select · ↑\/↓ to navigate\b/;
const RULE = /^─{8,}$/;
const WRITE = "Type something.", /** Which ones have no answer yet stands behind it, where the pane has room for that. */ MISSES = /^⚠ Answer remaining q/;
/** In a low pane one of these stands in place of the first or the last row that has room, and there are more over or under it. */
const MORE = /^[↑↓↕]$/;

/** Which of several questions is shown, by the row with the names of all. A narrow pane cuts that row, and nothing says so. */
function tabsOn(row: string): Pick<Asked, "topic" | "place" | "back"> {
  // an arrow stands at either end, and in a name too where the agent has written one
  const all = cells(row), isWhole = / ✓ \S.* →$/.test(all.map(({ char }) => char).join("").trimEnd());
  const bar = all.slice(all.findIndex(({ char }) => char === "←") + 1, isWhole ? all.findLastIndex(({ char }) => char === "→") : undefined), isPlain = ({ char, color, dim }: Cell): boolean => char.trim() !== "" && !color && !dim;
  // a theme without backgrounds leaves the one that is shown plain, and dims or colours the others
  const tabs = tabsIn(bar.some((cell) => cell.char.trim() && !isPlain(cell)) ? bar.map((cell) => ({ ...cell, bold: isPlain(cell) })) : bar);
  if (!tabs) return {};
  const topic = /^[□■] (.+)$/.exec(tabs.name)?.[1];
  // at the first one the key leads to the last
  return { ...topic && (isWhole || tabs.before + 1 < tabs.all) ? { topic } : {}, ...isWhole ? placed(tabs.before + 1, tabs.all - 1) : {}, ...tabs.before > 0 ? { back: "left" } : {} };
}

export function dialogOn(screen: Screen): Dialog | null {
  const lines = linesOf(screen);
  const keys = lines.findLastIndex((line) => KEYS.test(line));
  const end = lines.findLastIndex((line, at) => at < keys && RULE.test(line));
  const top = lines.findLastIndex((line, at) => at < end && RULE.test(line));
  if (top < 0 || lines.slice(keys + 1).filter(Boolean).length > 5) return null;
  const columns = Bun.stringWidth(lines[end]!);
  const drawn = screen.split(/\r?\n/), several = lines[top + 1]!.startsWith(" ← "), { back, ...tab } = several ? tabsOn(drawn[top + 1]!) : {}, from = top + 1 + Number(several), inner = lines.slice(from, end), under = lines.slice(end + 1, keys).filter(Boolean);
  // a preview beside the answers, or a note that is being written
  if (inner.some((line) => /[│┌┐└┘]|^\s*(?:Notes:|Global note:|Note for this answer:)/.test(line))) return null;

  // what is asked may read like answers, so these are the last of their numbers. What one with a tick box means may read like the next one, but not in its colour
  const all = under.length > 0 ? under : inner, body = all.slice(0, all.findLastIndex(Boolean) + 1), many = /^[❯ ] (?:Next|Submit)$/.test(body.at(-1) ?? ""), submit = many ? body.pop()!.startsWith("❯") : null;
  const isRow = (at: number): boolean => { const all = cells(drawn[from + at]!), number = all.find(({ char }) => /\d/.test(char)); return all[0]?.char === "❯" || (!number?.color && !number?.dim); };
  const marks = body.map((line, at) => many ? isRow(at) ? /^([❯ ]) (\d+)\. \[([ ✔])\] ?(.*)$/.exec(line) : null : /^([❯ ]) (\d+)\.() ?(.*)$/.exec(line));
  const begins: number[] = [];
  let above: number | undefined;
  for (let at = marks.length - 1; at >= 0 && above !== 0; at--) {
    const number = Number(marks[at]?.[2]);
    if (!number || number !== (above ?? number)) continue;
    begins.unshift(at);
    above = number - 1;
  }
  if (above !== 0) return null;
  const first = begins[0]!, rows = begins.map((at, i) => { const [, pointer, , box, label] = marks[at]!; return { pointer: pointer === "❯", box, label: label!, more: body.slice(at + 1, begins[i + 1]), at: from + at }; });
  const cursor = submit ? rows.length : rows.findIndex(({ pointer }) => pointer);
  // nor does an empty row part two answers: over one that has no room there the last line of what is asked would be taken for it
  if (rows.some(({ more }) => more.at(-1) === "" || more.some((line) => line && !line.startsWith("  "))) || cursor < 0 || rows.filter(({ pointer }) => pointer).length + Number(submit === true) !== 1) return null;
  // the rest of a name that has several rows stands in its colour, and what the answer means in another one. Without colours only the tick behind a name tells
  const inkAt = (at: number): string => { const cell = cells(drawn[at] ?? "").slice(5).find(({ char }) => char.trim()); return `${cell?.color} ${cell?.dim}`; }, isPlain = !cells(drawn[end]!)[0]!.color;
  const answers = rows.map(({ label, more, at }) => {
    const other = many ? 0 : isPlain ? more.findLastIndex((line) => line.endsWith(" ✔")) + 1 : more.findIndex((_, i) => inkAt(at + 1 + i) !== inkAt(at)), rest = other < 0 ? more.length : other;
    return { name: joined([label, ...more.slice(0, rest)], columns - 5), detail: joined(more.slice(rest)) || null };
  });
  const options = () => answers.slice(0, rows.length).map(({ name, detail }, at) => ({ id: String(at + 1), label: name.replace(/ ✔$/, ""), detail }));

  if (under.length > 0) {
    const says = joined(under.slice(0, first)), misses = MISSES.test(says);
    if (!misses && says !== "Ready to submit your answers?") return null;
    // under its heading stand the answers, and it takes them also where some have none. Where an empty row stands behind them these are all
    const given = inner.filter((line) => line && !MORE.test(line)).slice(1).reduce<string[]>((all, line) => /^ {2}(?:●| {2}→) /.test(line) ? [...all, line.slice(2)] : [...all.slice(0, -1), `${all.at(-1) ?? ""} ${line.trim()}`.trimStart()], []);
    return { asked: { ...SENDS, about: [...given, ...inner.at(-1) ? ["…"] : [], ...misses ? [says] : []].join("\n") || null, ...back ? { back } : {}, options: options().slice(0, 1) }, cursor, own: null };
  }
  const write = rows.pop();
  // own words may have several rows, and what somebody has added there at the PC is one of these
  const said = write && [write.label, ...write.more], own = write?.pointer ? said! : null;
  if (!write || rows.length === 0 || (!own && write.label !== WRITE && !said!.at(-1)!.endsWith(" ✔"))) return null;
  // ticks and own words together: what somebody wrote in the terminal would go along
  if (many && (write.box !== " " || own?.some(Boolean))) return null;
  // of a long question only the end may be in sight
  const head = inner.slice(0, first), hides = head.findIndex((line) => MORE.test(line)), words = paragraphs(hides < 0 ? head : head.with(hides, " …"));
  const badge = !several && words.length > 1 && /^ {2}\S/.test(words[0]![0]!) ? joined(words.shift()!) : null;
  const text = words.map((part) => unwrapped(part, columns - 2).join("\n")).join("\n\n");
  if (!text) return null;
  const ticks = many ? rows.map(({ box }) => box === "✔") : [], chosen = many ? ticks : answers.slice(0, rows.length).map(({ name }) => name.endsWith(" ✔"));
  const given = { options: chosen.flatMap((is, at) => is ? [String(at + 1)] : []), text: said!.at(-1)!.endsWith(" ✔") ? joined(said!, columns - 5).slice(0, -2) : null };
  return {
    asked: {
      text, about: badge, ...tab, many, write: !many, prose: true, ...hides < 0 ? {} : { cut: true }, ...several && (given.options.length > 0 || given.text !== null) ? { given } : {},
      /* on the line for own words that key moves the cursor */ ...own === null && back ? { back } : {}, options: options(),
    }, cursor, ticks, own: own && own.join("\n"),
    press: (answer) => press(answer, { rows: rows.length, many, ticks, cursor, own }),
  };
}

function press({ options, text, over }: Choice, { rows, many, ticks, cursor, own }: { rows: number; many: boolean; ticks: boolean[]; cursor: number; own: string[] | null }): Press | null {
  const at = JSON.stringify([cursor, ticks, own]);
  const chosen = options.map((id) => Number(id) - 1);
  if (chosen.some((row) => !(row >= 0 && row < rows)) || (many ? chosen.length === 0 || text : chosen.length !== (text ? 0 : 1))) return null;
  const to = (row: number, key: string, last?: true): Press => row === cursor ? { at, key, ...last ? { last } : {} } : { at, key: row > cursor ? "down" : "up" };
  if (many) {
    const other = ticks.findIndex((tick, row) => tick !== chosen.includes(row));
    return other >= 0 ? to(other, "space") : to(rows + 1, "enter", true);
  }
  if (!text) return to(chosen[0]!, "enter", true);
  // the line for own words is open as soon as the pointer is there
  if (own === null) return to(rows, "enter");
  if (!own.some(Boolean)) return { at, text: text.replace(/\s*\n\s*/g, " ") };
  // what it was answered with before stands there, and goes as a whole
  return showsText(own, text) ? { at, key: "enter", last: true } : over?.text && showsText(own, over.text) ? { at, key: "ctrl+u" } : null;
}
