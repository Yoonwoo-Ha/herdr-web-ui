import { readSync } from "node:fs";
import { StringDecoder } from "node:string_decoder";
import { piece } from "../../platform/pieces.ts";

export type OmoLine = { text: string } | { head: string; tail: string; record?: string };
const CHUNK_BYTES = 256 * 1024;
const LONG_LINE_BYTES = 64 * 1024;
const LINE_END_BYTES = 4096;

/**
 * A JSON projection with bounded string values. Keep complete JSON escapes, including across
 * chunks, and scan to each closing quote: text that looks like a tool call inside a string is
 * never interpreted as one. Question arguments fit within this limit; large tool output and
 * thinking do not need to be retained to reconstruct the question lifecycle.
 */
class RecordProjection {
  private parts: string[] = [];
  private quoted = false;
  private escaped = false;
  private unicode = 0;
  private token = "";
  private safe = 0;
  private length = 0;
  private decoder = new StringDecoder("utf8");

  add(bytes: Buffer): void {
    const text = this.decoder.write(bytes);
    // where the next of each stands from `at` on; looked for again only once it is passed
    let quote = -2, slash = -2;
    const next = (char: string, known: number, at: number): number => known >= at || known === Infinity ? known : (known = text.indexOf(char, at)) < 0 ? Infinity : known;
    for (let at = 0; at < text.length;) {
      quote = next('"', quote, at);
      if (!this.quoted) {
        if (quote === Infinity) { this.parts.push(text.slice(at)); return; }
        this.parts.push(text.slice(at, quote));
        this.quoted = true;
        this.token = "";
        this.safe = 0;
        this.length = 0;
        at = quote + 1;
        continue;
      }
      if (this.escaped || this.unicode > 0) {
        const char = String.fromCodePoint(text.codePointAt(at)!);
        this.take(char);
        if (this.unicode > 0) this.unicode -= 1;
        else { this.escaped = false; if (char === "u") this.unicode = 4; }
        if (this.unicode === 0 && this.length <= LONG_LINE_BYTES) this.safe = this.token.length;
        at += char.length;
        continue;
      }
      if (at === quote) {
        this.parts.push('"' + this.token.slice(0, this.safe) + '"');
        this.quoted = false;
        at += 1;
        continue;
      }
      slash = next("\\", slash, at);
      if (at === slash) {
        // the whole escape where it is all here, else a letter at a time
        const after = text.codePointAt(at + 1), four = after === 0x75 ? text.slice(at + 2, at + 6) : "";
        if (after === undefined || (after === 0x75 && (four.length < 4 || /[\ud800-\udfff]/.test(four)))) { this.take("\\"); this.escaped = true; at += 1; continue; }
        const end = at + (after === 0x75 ? 6 : after > 0xffff ? 3 : 2);
        if (this.length < LONG_LINE_BYTES) {
          this.take(text.slice(at, end));
          if (this.length <= LONG_LINE_BYTES) this.safe = this.token.length;
        } else this.length += end - at;
        at = end;
        continue;
      }
      // a whole stretch without either: it is as good as the string itself
      const end = Math.min(quote, slash, text.length);
      if (this.length < LONG_LINE_BYTES) {
        this.take(text.slice(at, end));
        this.safe = this.token.length;
      } else this.length += end - at;
      at = end;
    }
  }

  /** As much of it as there is room for in the string, never half a pair. */
  private take(run: string): void {
    const room = LONG_LINE_BYTES - this.length;
    this.length += run.length;
    if (room <= 0) return;
    const cuts = run.length > room, half = cuts && /[\ud800-\udbff]/.test(run[room - 1]!) && /[\udc00-\udfff]/.test(run[room]!);
    this.token += cuts ? run.slice(0, half ? room - 1 : room) : run;
  }

  finish(): string { return this.parts.join(""); }
}

export function readOmoLines(fd: number, from: number, size: number, each: (line: OmoLine) => void, read: typeof readSync = readSync): number {
  const chunks = readOmoChunks(fd, from, size, each, read);
  let next = chunks.next();
  while (!next.done) next = chunks.next();
  return next.value;
}

export function readOmoLinesCooperatively(fd: number, from: number, size: number, each: (line: OmoLine) => void, current: () => boolean): number | Promise<number> {
  const chunks = readOmoChunks(fd, from, size, each, readSync);
  const further = (): IteratorResult<void, number> => current() ? chunks.next() : chunks.return(from);
  // what one has got since is a few lines: they are read at once
  if (size - from <= CHUNK_BYTES) { const all = further(); if (all.done) return all.value; }
  // a whole record is read a piece at a time, and the pieces of all of them one after the other with a rest between: after a
  // start those of twenty agents came in one turn of the loop, a quarter of a second of it
  return (async () => { for (;;) { const next = await piece(further); if (next.done) return next.value; } })();
}

function* readOmoChunks(fd: number, from: number, size: number, each: (line: OmoLine) => void, read: typeof readSync): Generator<void, number> {
  let offset = from;
  let position = from;
  let parts: Buffer[] = [];
  let held = 0;
  let head: Buffer | null = null;
  let tail = Buffer.alloc(0);
  let projection = new RecordProjection();
  const keep = (piece: Buffer) => {
    if (head !== null) {
      projection.add(piece);
      tail = Buffer.concat([tail, piece]).subarray(-LINE_END_BYTES);
    } else {
      parts.push(piece);
      held += piece.length;
      if (held > LONG_LINE_BYTES) {
        const all = Buffer.concat(parts);
        // only a long line is told by its projection: made of every line, letter by letter, it took most of the reading of a record
        projection.add(all);
        head = all.subarray(0, LINE_END_BYTES);
        tail = all.subarray(-LINE_END_BYTES);
        parts = [];
      }
    }
  };
  while (position < size) {
    const chunk = Buffer.allocUnsafe(Math.min(CHUNK_BYTES, size - position));
    const got = read(fd, chunk, 0, chunk.length, position);
    if (got <= 0) break;
    const bytes = chunk.subarray(0, got);
    let start = 0;
    for (let newline = bytes.indexOf(0x0a); newline !== -1; newline = bytes.indexOf(0x0a, start)) {
      keep(bytes.subarray(start, newline));
      if (head !== null) each({ head: (head as Buffer).toString("utf8"), tail: tail.toString("utf8"), record: projection.finish() });
      else each({ text: Buffer.concat(parts).toString("utf8") });
      parts = [];
      held = 0;
      head = null;
      tail = Buffer.alloc(0);
      projection = new RecordProjection();
      start = newline + 1;
      offset = position + start;
    }
    keep(bytes.subarray(start));
    position += got;
    if (position < size) yield;
  }
  return offset;
}
