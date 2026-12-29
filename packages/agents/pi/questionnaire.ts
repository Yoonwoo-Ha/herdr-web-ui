import type { Asked, Choice, Press, Screen } from "../agent.ts";
import { cells, joined, linesOf, placed, SENDS, showsText, tabsIn, unwrapped } from "../screen.ts";
import type { Dialog } from "./ask.ts";

/**
 * The questions of `questionnaire`, an extension that comes with pi as an example: one list, or behind a row of tabs several
 * and then a look at all answers. The line for own words opens under the list once its row is taken.
 */
const KEYS = /(?:↑↓ navigate • Enter select • Esc cancel|Tab\/←→ navigate • ↑↓ select • Enter confirm • Esc cancel|Enter to submit • Esc to cancel)$/;
const RULE = /^─{8,}$/, INNER = /^ ─{6,}$/, ROW = /^([> ]) (\d+)\. (\S.*)$/;
const WRITE = "Type something.";

export function dialogOn(screen: Screen): Dialog | null {
  // pi marks where its cursor is with words for the terminal alone
  const plain = screen.split("\x1b_").map((part, at) => at === 0 ? part : part.slice(part.indexOf("\x07") + 1)).join("");
  const raw = plain.split(/\r?\n/), lines = linesOf(plain);
  const end = lines.findLastIndex((line) => RULE.test(line)), top = lines.findLastIndex((line, at) => at < end && line === lines[end]), columns = Bun.stringWidth(lines[end] ?? "");
  // under it stand only the folder, the counts and what an extension says of itself: under anything else it is an old one
  const [folder, counts, ...rest] = lines.slice(end + 1).filter(Boolean);
  if (top < 0 || (folder !== undefined && !(/^(?:[~/]|[A-Za-z]:[\\/])/.test(folder) && /(?:\d%|\?)\/\d/.test(counts ?? "") && rest.length < 2))) return null;
  let body = lines.slice(top + 1, end);
  while (body.at(-1) === "") body.pop();
  const keys = body.lastIndexOf("") + 1, hint = joined(body.slice(keys));
  if (keys === 0 || !KEYS.test(hint)) return null;
  body = body.slice(0, keys - 1);
  const isTabbed = /^ ← /.test(body[0] ?? ""), tabbed = isTabbed ? body.indexOf("") : 0;
  if (isTabbed && tabbed < 1) return null;
  const tabs = isTabbed ? tabsIn(raw.slice(top + 1, top + 1 + tabbed).flatMap((line) => cells(line)).filter(({ char }) => !/[←→]/.test(char))) : null;
  if (isTabbed && !tabs) return null;
  body = body.slice(isTabbed ? tabbed + 1 : 0);
  const place = tabs ? { ...placed(tabs.before + 1, tabs.all - 1), ...tabs.before > 0 && { back: "left" } } : {};

  if (body[0]?.trim() === "Ready to submit") {
    if (body.findLast(Boolean)?.trim() !== "Press Enter to submit") return null;
    const about = body.slice(1, -1).map((line) => line.trim()).join("\n").trim();
    return { asked: { ...SENDS, about, ...place, options: [{ id: "1", label: "Submit answers", detail: null }] }, cursor: 0, own: null };
  }
  const editor = body.findIndex((line) => line.trim() === "Your answer:"), drawn = editor < 0 ? [] : body.slice(editor + 1).filter(Boolean);
  if (editor >= 0 && !(INNER.test(drawn[0] ?? "") && drawn.length > 1 && drawn.at(-1) === drawn[0])) return null;
  const list = (editor < 0 ? body : body.slice(0, editor)).filter((line, at, all) => line || at < all.findIndex((line) => ROW.test(line))), first = list.findIndex((line) => ROW.test(line));
  const rows: { label: string; more: string[] }[] = [];
  let cursor = -1;
  for (const line of list.slice(Math.max(first, 0))) {
    const [, pointer, number, label] = ROW.exec(line) ?? [];
    if (label !== undefined && Number(number) === rows.length + 1) { if (pointer === ">") cursor = rows.length; rows.push({ label, more: [] }); }
    else if (rows.length > 0 && /^ {5}\S/.test(line)) rows.at(-1)!.more.push(line);
    else if (rows.length > 0 && rows.at(-1)!.more.length === 0 && /^ {2}\S/.test(line)) rows.at(-1)!.label = joined([rows.at(-1)!.label, line], /* a wide letter leaves the last column free */ columns - 6);
    else return null;
  }
  const text = unwrapped(list.slice(0, Math.max(first, 0)).filter(Boolean), columns).join("\n"), /* pi says nothing under its own line: one with words there is an option of that name */ write = rows.at(-1)?.label.replace(/ ✎$/, "") === WRITE && rows.at(-1)!.more.length === 0;
  if (first < 0 || cursor < 0 || !text || (editor >= 0 && !(write && cursor === rows.length - 1))) return null;
  const own = editor < 0 ? null : drawn.slice(1, -1).map((line) => line.trim()).join("\n").trim(), options = write ? rows.slice(0, -1) : rows;
  const { back, ...at } = place as { place?: string; back?: string };
  const asked: Asked = { text, about: null, many: false, write, prose: true, ...tabs && tabs.name.replace(/^[□■] /, "") && { topic: tabs.name.replace(/^[□■] /, "") }, ...at, .../* in the editor that key moves the cursor */ own === null && back ? { back } : {}, options: options.map(({ label, more }, at) => ({ id: String(at + 1), label, detail: joined(more) || null })) };
  return { asked, cursor, own, press: (answer) => press(answer, { options: options.length, write, cursor, own }) };
}

function press({ options: ids, text }: Choice, { options, write, cursor, own }: { options: number; write: boolean; cursor: number; own: string | null }): Press | null {
  const at = JSON.stringify([cursor, own]), words = text?.replace(/\s*\n\s*/g, " ").trim(), row = words ? options : Number(ids[0]) - 1;
  if (ids.length !== (words ? 0 : 1) || !(row >= 0 && row < options + Number(Boolean(words) && write))) return null;
  if (own !== null) return !words ? null : own === "" ? { at, text: words } : showsText(own.split("\n"), words) ? { at, key: "enter", last: true } : null;
  return row !== cursor ? { at, key: row > cursor ? "down" : "up" } : { at, key: "enter", ...!words && { last: true as const } };
}
