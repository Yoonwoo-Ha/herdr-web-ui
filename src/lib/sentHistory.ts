import { looksLikeKey } from "../../shared/secret-prompt.ts";
import type { ScreenRows } from "./terminalScreen.ts";

/**
 * What the person sent to a PC's terminals from this device, newest first, for the key bar's History
 * key: lines sent from the input line (a quick reply and a text key's line too) and lines typed
 * straight into the terminal and ended with Enter.
 *
 * - Per PC, not per pane: a pane's id is gone when it closes, and the same commands go to its others.
 * - On this device only (localStorage), never sent to the server or another device.
 * - At most SENT_HISTORY_MAX lines a PC, the same line kept once, at its newest place; a line longer
 *   than SENT_HISTORY_LINE_MAX is not kept.
 * - Never a password: a line is kept only when the terminal shows it echoed, at the end of a
 *   line (`echoed`): a line typed straight in on the cursor's line as Enter goes, a line sent from
 *   the input line on the screen once the terminal has drawn it. A password prompt does not echo,
 *   whether or not it is recognised; a password that is part of the prompt's own words is not at
 *   its end. Never while a masked prompt is recognised (the typing path's `secret`); nothing through the
 *   secret field, which never reaches these calls; no line that looks like an API key or token
 *   (looksLikeKey, as the input line's own draft).
 * - A line starting with a space is not kept, as a shell's history leaves it out (ignorespace).
 * - Kept only while the key bar has a History key: taking the key away stops it.
 */
export const SENT_HISTORY_STORAGE_KEY = "ovis:sent-history";
export const SENT_HISTORY_MAX = 50;
export const SENT_HISTORY_LINE_MAX = 1000;
/** PCs kept, the most recently used first: a PC not used for long falls off */
const MACHINES_MAX = 16;

interface Stored { machine: string; lines: string[] }

const EMPTY: readonly string[] = Object.freeze([]);
const listeners = new Set<() => void>();
// parsed again only when the stored text changes, so a PC's lines stay the same array until then
let parsed: { stored: string | null; all: Stored[] } | null = null;
const snapshots = new Map<string, readonly string[]>();

function readAll(): Stored[] {
  let stored: string | null = null;
  try { stored = window.localStorage.getItem(SENT_HISTORY_STORAGE_KEY); } catch { /* storage refused: nothing kept */ }
  if (parsed?.stored === stored) return parsed.all;
  snapshots.clear();
  parsed = { stored, all: parse(stored) };
  return parsed.all;
}

function parse(stored: string | null): Stored[] {
  let raw: unknown;
  try { raw = JSON.parse(stored ?? "[]"); } catch { return []; }
  if (!Array.isArray(raw)) return [];
  const result: Stored[] = [];
  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null) continue;
    const { machine, lines } = entry as Partial<Stored>;
    if (typeof machine !== "string" || !Array.isArray(lines) || result.some((kept) => kept.machine === machine)) continue;
    const kept = [...new Set(lines.filter((line): line is string => typeof line === "string" && keepable(line) === line))].slice(0, SENT_HISTORY_MAX);
    result.push({ machine, lines: kept });
    if (result.length === MACHINES_MAX) break;
  }
  return result;
}

function writeAll(all: Stored[]): void {
  try { window.localStorage.setItem(SENT_HISTORY_STORAGE_KEY, JSON.stringify(all.filter((entry) => entry.lines.length > 0))); } catch { /* storage full or refused: not kept */ }
  for (const listener of listeners) listener();
}

let recording = false;
/** whether lines are kept: on while the key bar has a History key (PaneTerminal) */
export function setSentHistoryRecording(on: boolean): void { recording = on; }

/** the line as kept, or null when it is not kept: blank, starting with a space, too long, or shaped like a key */
function keepable(text: string): string | null {
  if (/^[ \t]/.test(text)) return null;
  const line = text.trim();
  if (line === "" || line.length > SENT_HISTORY_LINE_MAX || looksLikeKey(line)) return null;
  return line;
}

export function subscribeSentHistory(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** the PC's lines, newest first; the same array until they change (for useSyncExternalStore) */
export function sentHistory(machine: string): readonly string[] {
  const all = readAll();
  let lines = snapshots.get(machine);
  if (lines === undefined) {
    lines = all.find((entry) => entry.machine === machine)?.lines ?? EMPTY;
    snapshots.set(machine, lines);
  }
  return lines;
}

export function rememberSent(machine: string, text: string): void {
  const line = recording ? keepable(text) : null;
  if (line === null) return;
  const all = readAll();
  const previous = all.find((entry) => entry.machine === machine)?.lines ?? [];
  const lines = [line, ...previous.filter((kept) => kept !== line)].slice(0, SENT_HISTORY_MAX);
  writeAll([{ machine, lines }, ...all.filter((entry) => entry.machine !== machine)].slice(0, MACHINES_MAX));
}

export function clearSentHistory(machine: string): void {
  writeAll(readAll().filter((entry) => entry.machine !== machine));
}

// another tab of this device sent or cleared
if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (event.key !== SENT_HISTORY_STORAGE_KEY && event.key !== null) return;
    for (const listener of listeners) listener();
  });
}

/**
 * The line being typed straight into a pane, followed from what is typed there, so Enter can keep it.
 * Only a line whose text is known is kept: an arrow, Tab, a key sequence or a multi-line paste may
 * change it in ways this cannot see (completion, a recalled line, a moved cursor), so the line is
 * then let go until the next Enter, Ctrl+C or Ctrl+U starts a fresh one.
 */
export interface TypedLine { text: string; known: boolean }

const BRACKETED_PASTE = /^\x1b\[200~([\s\S]*)\x1b\[201~$/;

/** folds one typed chunk into the line; returns the lines Enter ended, in order */
export function foldTyped(line: TypedLine, data: string, secret: boolean): { line: TypedLine; ended: string[] } {
  // a password: nothing of this line is kept, and its Enter ends it unkept
  if (secret) return { line: { text: "", known: /[\r\n]/.test(data) }, ended: [] };
  const pasted = BRACKETED_PASTE.exec(data)?.[1];
  if (pasted !== undefined) {
    return /[\r\n]/.test(pasted) || !line.known ? { line: { text: "", known: false }, ended: [] } : { line: { text: line.text + pasted, known: true }, ended: [] };
  }
  if (data.includes("\x1b")) return { line: { text: "", known: false }, ended: [] };
  // a paste with line breaks inside, unbracketed: lines a program ran as they came, never one typed
  if (/[\r\n]/.test(data.slice(0, -1))) return { line: { text: "", known: false }, ended: [] };
  let { text, known } = line;
  const ended: string[] = [];
  for (const key of data) {
    if (key === "\r" || key === "\n") {
      if (known && text.trim() !== "") ended.push(text);
      text = "";
      known = true;
    } else if (key === "\x03" || key === "\x15") {
      text = "";
      known = true;
    } else if (key === "\x7f" || key === "\b") {
      text = Array.from(text).slice(0, -1).join("");
    } else if (key === "\x17") {
      text = text.replace(/\S+\s*$/u, "");
    } else if (/[\x00-\x1f\x7f-\x9f]/.test(key)) {
      text = "";
      known = false;
    } else if (known) {
      text += key;
    }
  }
  if (text.length > SENT_HISTORY_LINE_MAX) return { line: { text: "", known: false }, ended };
  return { line: { text, known }, ended };
}

/**
 * The cursor's line up to the cursor, the rows it wrapped from joined to it: what was typed there so
 * far, without what a shell draws after the cursor (a suggestion, a right-hand prompt).
 */
export function beforeCursor(buffer: Pick<ScreenRows, "baseY" | "cursorX" | "cursorY" | "getLine">): string {
  let row = buffer.baseY + buffer.cursorY;
  let text = buffer.getLine(row)?.translateToString(false, 0, buffer.cursorX) ?? "";
  while (row > 0 && buffer.getLine(row)?.isWrapped) {
    row -= 1;
    text = (buffer.getLine(row)?.translateToString(false) ?? "") + text;
  }
  return text;
}

/**
 * The screen's lines from `from` to the cursor's, the rows a long line wrapped onto joined to it. Never
 * above the screen's top: a row scrolled away is not read, and scrollback trimmed meanwhile cannot
 * point `from` at another line.
 */
export function screenLines(buffer: Pick<ScreenRows, "baseY" | "cursorY" | "getLine">, from = buffer.baseY): string[] {
  const lines: string[] = [];
  for (let row = Math.max(from, buffer.baseY); row <= buffer.baseY + buffer.cursorY; row += 1) {
    const line = buffer.getLine(row);
    const text = line?.translateToString(true) ?? "";
    if (line?.isWrapped && lines.length > 0) lines[lines.length - 1] += text;
    else lines.push(text);
  }
  return lines;
}

/**
 * `line` shows `text` as typed: after a prompt or a space, and then nothing but the line's end, an
 * input box's border, or a gap of two spaces or more before a right-hand prompt (zsh's RPROMPT, a
 * clock, a git status). An echoed command ("$ git status"), or one in an agent's input box. A
 * prompt's own words ("password for devswha:") never read so, a password typed at it never shows.
 */
export function echoed(line: string, text: string): boolean {
  const probe = text.trim().split("\n").at(-1)!.trim();
  if (probe === "") return false;
  for (let at = line.indexOf(probe); at >= 0; at = line.indexOf(probe, at + 1)) {
    const before = at === 0 || /[\s>$#%:\u276f\u203a]/u.test(line[at - 1]!);
    const after = line.slice(at + probe.length);
    if (before && (/^[\s\u2500-\u257f|]*$/u.test(after) || /^\s{2,}\S/u.test(after))) return true;
  }
  return false;
}

/** how long a line sent from the input line may take to show on the terminal before History lets it go */
export const SENT_ECHO_WAIT_MS = 2_000;

interface EchoingTerminal {
  readonly buffer: { readonly active: Pick<ScreenRows, "baseY" | "cursorY" | "getLine"> };
  onWriteParsed(listener: () => void): { dispose(): void };
}

/** the buffer row the cursor is on: where a line sent now is echoed, if it is */
export function cursorRow(term: EchoingTerminal): number {
  return term.buffer.active.baseY + term.buffer.active.cursorY;
}

/**
 * A line sent from the input line is kept once the terminal shows it echoed on the row the cursor
 * was on when it was sent (`from`, cursorRow) or below: a password sent at a prompt not recognised
 * as one never shows, and what the screen showed before the send never counts.
 */
export function rememberOnceEchoed(term: EchoingTerminal, machine: string, text: string, from: number): void {
  const keep = (): boolean => {
    if (!screenLines(term.buffer.active, from).some((line) => echoed(line, text))) return false;
    rememberSent(machine, text);
    return true;
  };
  if (keep()) return;
  const stop = (): void => { watch.dispose(); clearTimeout(timer); };
  const watch = term.onWriteParsed(() => { if (keep()) stop(); });
  const timer = setTimeout(stop, SENT_ECHO_WAIT_MS);
}

const typed = new Map<string, TypedLine>();

/**
 * What was typed straight into `owner` (paneStorageId) of `machine`. A line Enter ends is kept only
 * when `shown` finds it on the terminal's cursor line: what does not echo there (a password) is not.
 */
export function noteTyped(machine: string, owner: string, data: string, secret: boolean, shown: (line: string) => boolean): void {
  const { line, ended } = foldTyped(typed.get(owner) ?? { text: "", known: true }, data, secret);
  typed.set(owner, line);
  for (const text of ended) if (shown(text.trim())) rememberSent(machine, text);
}

/** a line sent whole from the input line: what was typed straight in before it is let go */
export function forgetTyped(owner: string): void {
  typed.delete(owner);
}
