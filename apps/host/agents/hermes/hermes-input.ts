import { HERMES_RULE_RE, HERMES_SPINNER_RULE_RE, HERMES_STATUS_BAR, hermesInputLine } from "../../dialogs/hermes.ts";
import { ANSI_RE } from "../../dialogs/shared.ts";

const plainRow = (row: string): string => row.replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, "").replace(ANSI_RE, "");

const IDLE_RULE = /^(?:─{8,}|─+ .+ ─)$/u;
const IDLE_PROMPT = /^ *(?:[a-z0-9][a-z0-9_-]{0,63} )?❯ /u;

// The modern footer sits below the input. In classic mode it sits above the upper rule.
// During resize Hermes hides both. Draft text can contain every glyph in the missing frame.
function frame(screen: string) {
  const rows = screen.split(/\r?\n/);
  if (rows.at(-1) === "") rows.pop();
  const lines = rows.map(row => plainRow(row).trimEnd());
  const at = hermesInputLine(lines);
  const prompt = lines[at] ?? "";
  const top = lines[at - 1] ?? "";
  const bottom = lines[at + 1] ?? "";
  const wide = HERMES_RULE_RE.test(bottom);
  const below = at + (wide ? 2 : 1);
  const modern = lines[below]?.startsWith(HERMES_STATUS_BAR) === true;
  const status = modern ? below : at - 2;
  const bar = lines[status] ?? "";
  const working = prompt.startsWith("☤ ");
  if (!working && !IDLE_PROMPT.test(prompt)) return null;
  if (working && wide && !prompt.startsWith("☤ ❯ ")) return null;
  const marker = working && !wide ? 0 : prompt.indexOf("❯");
  if (!prompt.slice(marker + 1).trim()) return null;

  const width = Bun.stringWidth(top);
  const tui = !bar.startsWith(HERMES_STATUS_BAR);
  if (tui) {
    if (working || !wide || top !== bottom || !prompt.startsWith(" ")) return null;
  } else {
    if (wide !== (width >= 64)) return null;
    if (modern) {
      if (working !== HERMES_SPINNER_RULE_RE.test(top) || (!working && !IDLE_RULE.test(top))) return null;
    } else if (!HERMES_RULE_RE.test(top)) return null;
    if (wide && HERMES_RULE_RE.test(top) && top !== bottom) return null;
  }
  const model = tui ? null : bar.split(/ [·│] /u, 1)[0];
  const key = JSON.stringify([rows.length - at, modern, width, working ? null : top, bottom, model, prompt]);
  const history = lines.slice(0, at - (modern || tui ? 1 : 2));
  return { key, width, history, row: rows[at]!, marker, tui, top: rows[at - 1]!, bar: rows[status] ?? "", bottom: wide ? rows[at + 1]! : null };
}

type InputFrame = NonNullable<ReturnType<typeof frame>>;

// hc joins soft wraps in terminal.read but keeps physical rows in the ANSI paint. A difference
// in height must be explained by the same text wrapping at the edge, entirely above the frame.
function sameHeight(text: InputFrame, paint: InputFrame): boolean {
  if (text.history.length === paint.history.length) return true;
  let at = 0;
  for (const line of text.history) {
    let start = 0;
    for (;;) {
      const row = paint.history[at++];
      if (row === undefined || !line.startsWith(row, start)) return false;
      start += row.length;
      if (start === line.length) break;
      // paintedScreen trims uncolored trailing spaces. The joined text must still have them.
      const spaces = paint.width - Bun.stringWidth(row);
      if (spaces < 0 || !line.startsWith(" ".repeat(spaces), start)) return false;
      start += spaces;
    }
  }
  return at === paint.history.length;
}

function painted(row: string) {
  const runs = [];
  let italic = false;
  let foreground = false;
  let background = false;
  let offset = 0;
  let column = 0;
  for (const match of row.matchAll(ANSI_RE)) {
    const text = row.slice(offset, match.index);
    if (text.trim()) runs.push({ text, column, italic, foreground, background });
    column += text.length;
    offset = match.index + match[0].length;
    if (!match[0].endsWith("m")) return null;
    const codes = match[0].slice(2, -1).split(";").map(Number);
    if (!codes.every(Number.isInteger)) return null;
    for (let i = 0; i < codes.length; i++) {
      const code = codes[i]!;
      if (code === 0) { italic = false; foreground = false; background = false; }
      else if (code === 3) italic = true;
      else if (code === 23) italic = false;
      else if (code === 39) foreground = false;
      else if (code === 49) background = false;
      else if ((code >= 30 && code <= 37) || (code >= 90 && code <= 97)) foreground = true;
      else if ((code >= 40 && code <= 47) || (code >= 100 && code <= 107)) background = true;
      else if (code === 38 || code === 48 || code === 58) {
        const size = codes[i + 1] === 5 ? 2 : codes[i + 1] === 2 ? 4 : 0;
        if (!size || i + size >= codes.length) return null;
        if (code === 38) foreground = true;
        if (code === 48) background = true;
        i += size;
      }
    }
  }
  const text = row.slice(offset);
  if (text.trim()) runs.push({ text, column, italic, foreground, background });
  return runs;
}

function coloredStart(row: string): boolean {
  return painted(row)?.[0]?.foreground === true;
}

function styledHint(input: InputFrame): boolean {
  if (!coloredStart(input.top) || (input.bottom !== null && !coloredStart(input.bottom))) return false;
  if (!input.tui && !coloredStart(input.bar)) return false;
  let ownMark = false;
  let hint = false;
  const runs = painted(input.row);
  if (!runs) return false;
  for (const run of runs) {
    const at = input.marker - run.column;
    if (at >= 0 && at < run.text.length) ownMark = run.foreground || run.italic;
    const after = run.text.slice(Math.max(0, at + 1)).trimStart();
    if (!after) continue;
    // The separate TUI paints a cursor chip on the first placeholder cell. The CLI paints the entire hint italic.
    if (input.tui) return ownMark && run.background && Bun.stringWidth(after) === 1;
    if (!run.italic) return false;
    hint = true;
  }
  return ownMark && hint;
}

/** The same composer must bracket two colored views of an empty input. Only activity and timers may redraw. */
export function hermesInputDraft(before: string, colors: string | null, confirmed: string | null, live: string): boolean {
  if (colors === null || confirmed === null) return true;
  const first = frame(colors);
  const last = frame(confirmed);
  const start = frame(before);
  const end = frame(live);
  return !first || !last || !start || !end || first.key !== last.key || first.row !== last.row
    || start.key !== first.key || end.key !== first.key
    || first.history.length !== last.history.length || start.history.length !== end.history.length
    || !sameHeight(start, first) || !sameHeight(end, last)
    || !styledHint(first) || !styledHint(last);
}
