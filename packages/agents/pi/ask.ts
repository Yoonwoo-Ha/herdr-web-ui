import type { Asked, Choice, Press, Screen } from "../agent.ts";
import { joined, linesOf, paragraphs, showsText, unwrapped } from "../screen.ts";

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
const WRITE = "Type something.";

export function dialogOn(screen: Screen): Dialog | null {
  const lines = linesOf(screen);
  const keys = lines.findLastIndex((line) => KEYS.test(line));
  const end = lines.findLastIndex((line, at) => at < keys && RULE.test(line));
  const top = lines.findLastIndex((line, at) => at < end && RULE.test(line));
  if (top < 0 || lines.slice(keys + 1).filter(Boolean).length > 5) return null;
  const columns = Bun.stringWidth(lines[end]!);
  const inner = lines.slice(top + 1, end).filter((line) => !/^ ← .*→$/.test(line)), under = lines.slice(end + 1, keys).filter(Boolean);
  // a preview beside the answers, or a note that is being written
  if (inner.some((line) => /[│┌┐└┘]|^\s*(?:Notes:|Global note:|Note for this answer:)/.test(line))) return null;

  const first = under.length > 0 ? under.findIndex((line) => /^[❯ ] 1\. /.test(line)) : inner.findIndex((line) => /^[❯ ] 1\. /.test(line));
  const block = (under.length > 0 ? under : inner).slice(first).filter(Boolean);
  const rows: { pointer: boolean; box: string | undefined; label: string; more: string[] }[] = [];
  let submit: boolean | null = null;
  for (const line of block) {
    const [, pointer, number, box, label] = /^([❯ ]) (\d+)\.(?: \[([ ✔])\])? ?(.*)$/.exec(line) ?? [];
    if (label !== undefined && Number(number) === rows.length + 1) rows.push({ pointer: pointer === "❯", box, label, more: [] });
    else if (/^[❯ ] (?:Next|Submit)$/.test(line)) submit = line.startsWith("❯");
    else if (rows.length > 0 && submit === null && line.startsWith("  ")) rows.at(-1)!.more.push(line);
    else return null;
  }
  const cursor = submit ? rows.length : rows.findIndex(({ pointer }) => pointer);
  if (first < 0 || cursor < 0 || rows.filter(({ pointer }) => pointer).length + Number(submit === true) !== 1) return null;
  const options = () => rows.map(({ label, more }, at) => ({ id: String(at + 1), label: label.replace(/ ✔$/, ""), detail: more.length > 0 ? joined(more) : null }));

  if (under.length > 0) {
    if (joined(under.slice(0, first)) !== "Ready to submit your answers?") return null;
    const given = inner.filter(Boolean).map((line) => line.slice(1));
    return { asked: { text: "Ready to submit your answers?", about: given.join("\n"), many: false, write: false, options: options() }, cursor, own: null };
  }
  const many = rows[0]!.box !== undefined, write = rows.pop();
  const own = write?.pointer ? write.label : null;
  if (!write || rows.length === 0 || many !== (submit !== null) || (!own && write.label !== WRITE && !write.pointer && !write.label.endsWith(" ✔"))) return null;
  // ticks and own words together: what somebody wrote in the terminal would go along
  if (many && (write.box !== " " || own)) return null;
  const words = paragraphs(inner.slice(0, first));
  const badge = words.length > 1 && /^ {2}\S/.test(words[0]![0]!) ? joined(words.shift()!) : null;
  const text = words.map((part) => unwrapped(part, columns - 2).join("\n")).join("\n\n");
  if (!text) return null;
  const ticks = many ? rows.map(({ box }) => box === "✔") : [];
  return {
    asked: { text, about: badge, many, write: !many, prose: true, options: options() }, cursor, ticks, own,
    press: (answer) => press(answer, { rows: rows.length, many, ticks, cursor, own }),
  };
}

function press({ options, text }: Choice, { rows, many, ticks, cursor, own }: { rows: number; many: boolean; ticks: boolean[]; cursor: number; own: string | null }): Press | null {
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
  return own === null ? to(rows, "enter") : own === "" ? { at, text: text.replace(/\s*\n\s*/g, " ") } : showsText([own], text) ? { at, key: "enter", last: true } : null;
}
