/**
 * Copyright (c) 2019 The xterm.js authors. All rights reserved.
 * @license MIT
 * Adapted for Ovis from the xterm.js Web Links addon 0.12.0 (WebLinkProvider, WebLinksAddon's URL pattern): the http(s)
 * addresses in a row and the rows it wraps over become links, read from any ScreenRows.
 */
import type { ScreenRows } from "../terminalScreen.ts";
import type { ILink, ILinkProvider } from "./types.ts";

const STRICT_URL = /(https?|HTTPS?):[/]{2}[^\s"'!*(){}|\\^<>`]*[^\s"':,.!?{}|\\^~[\]`()<>]/;
/** a wrapped line is read up and down this far at most */
const WINDOW_CHARS = 2048;

const LETTERS = "\\p{Script=Hangul}\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}ー", STOPS = "、。，；", OPENS = "「『（《〈【", SHUTS = "」』）》〉】";
const SENTENCE = new RegExp(`^([^${OPENS}]*?(?:[!-~](?=[${STOPS}])|[!-.0-~](?=[${OPENS}${SHUTS}](?![^${OPENS}${SHUTS}]*[${SHUTS}]/))))[${STOPS}${OPENS}${SHUTS}].*$`, "su");
const HOST = new RegExp(`^((?:https?://)?(?:\\[[\\da-f:]+\\]|[a-z\\d.-]*[a-z\\d])(?::\\d+)?)[${LETTERS}][^/.]*\\.?$`, "iu");
const PARTICLE = "(?:입니다|이에요|예요|이라고|라고|이고|이며|에서는|에서도|에서|에는|에도|에|으로|로|까지|부터|처럼|와|과|의|이|가|은|는|을|를|도|만)[.,:;!?\"')\\]}*~]*$";
const WORD = new RegExp(`([/=][!-.0-<>-~]*[a-z\\d)\\]}"'*~])${PARTICLE}`, "i"), ROOT = new RegExp(`^(https?://[^/]+/)${PARTICLE}`, "i");

/** Ends an http(s) address before Korean particles or CJK sentence punctuation right behind it, as apps/web/client/address.ts does for the chat. */
export function addressIn(text: string): string {
  let own = text.replace(SENTENCE, "$1");
  const shuts = new RegExp(`[${OPENS}]`, "u").test(own) ? "" : SHUTS;
  while (`${STOPS}！？：…“”‘’${shuts}`.includes(own.at(-1) ?? "x")) own = own.slice(0, -1);
  return own.replace(HOST, "$1").replace(ROOT, "$1").replace(WORD, "$1");
}

function isUrl(text: string): boolean {
  try {
    const url = new URL(text);
    const base = url.password && url.username
      ? `${url.protocol}//${url.username}:${url.password}@${url.host}`
      : url.username ? `${url.protocol}//${url.username}@${url.host}` : `${url.protocol}//${url.host}`;
    return text.toLocaleLowerCase().startsWith(base.toLocaleLowerCase());
  } catch {
    return false;
  }
}

/** the row's text with the rows it wraps over, stopping at a space or past WINDOW_CHARS, and the first row's index */
function windowedLines(rows: ScreenRows, index: number): [string[], number] {
  const lines: string[] = [];
  let top = index;
  let bottom = index;
  let line = rows.getLine(index);
  if (!line) return [lines, top];
  const current = line.translateToString(true);
  if (line.isWrapped && current[0] !== " ") {
    let length = 0;
    while (top > 0 && length < WINDOW_CHARS) {
      line = rows.getLine(top - 1);
      if (!line) break;
      top--;
      const content = line.translateToString(true);
      length += content.length;
      lines.push(content);
      if (!line.isWrapped || content.includes(" ")) break;
    }
    lines.reverse();
  }
  lines.push(current);
  let length = 0;
  while ((line = rows.getLine(++bottom)) && line.isWrapped && length < WINDOW_CHARS) {
    const content = line.translateToString(true);
    length += content.length;
    lines.push(content);
    if (content.includes(" ")) break;
  }
  return [lines, top];
}

/** a string index back to the cell it is in: [row, column] 0-based, or [-1, -1] past the rows */
function mapIndex(rows: ScreenRows, row: number, column: number, index: number): [number, number] {
  const cell = rows.getNullCell();
  let start = column;
  while (index) {
    const line = rows.getLine(row);
    if (!line) return [-1, -1];
    for (let x = start; x < line.length; ++x) {
      line.getCell(x, cell);
      const chars = cell.getChars();
      if (cell.getWidth()) {
        index -= chars.length || 1;
        // a wide character wrapped early leaves the row's last cell empty, which the trimmed text left out
        if (x === line.length - 1 && chars === "") {
          const next = rows.getLine(row + 1);
          if (next?.isWrapped) {
            next.getCell(0, cell);
            if (cell.getWidth() === 2) index += 1;
          }
        }
      }
      if (index < 0) return [row, x];
    }
    row++;
    start = 0;
  }
  return [row, start];
}

/** the http(s) links of view row `y` (1-based, as providers are asked), each as xterm's link ranges give it */
export function webLinksAt(rows: ScreenRows, y: number, activate: (event: MouseEvent, uri: string) => void, pattern = STRICT_URL): ILink[] {
  const search = new RegExp(pattern.source, `${pattern.flags.replace("g", "")}g`);
  const [lines, top] = windowedLines(rows, y - 1);
  const text = lines.join("");
  // A wrapped row at the start of the window may begin in the middle of another URL.
  const firstGap = rows.getLine(top)?.isWrapped ? text.search(/\s/) : 0;
  const links: ILink[] = [];
  for (let match = search.exec(text); match; match = search.exec(text)) {
    const uri = addressIn(match[0]);
    if (uri.length < match[0].length && uri.length > 0) search.lastIndex = match.index + uri.length;
    if (firstGap < 0 || match.index < firstGap || !isUrl(uri)) continue;
    const [startY, startX] = mapIndex(rows, top, 0, match.index);
    const [endY, endX] = mapIndex(rows, startY, startX, uri.length);
    if (startY === -1 || startX === -1 || endY === -1 || endX === -1) continue;
    links.push({ range: { start: { x: startX + 1, y: startY + 1 }, end: { x: endX, y: endY + 1 } }, text: uri, activate });
  }
  return links;
}

/** a link provider for the http(s) addresses in the rows `rows()` reads, opened with `activate` */
export function webLinkProvider(rows: () => ScreenRows, activate: (event: MouseEvent, uri: string) => void): ILinkProvider {
  return { provideLinks: (y, callback) => callback(webLinksAt(rows(), y, activate)) };
}
