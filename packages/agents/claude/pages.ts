import type { FileHandle } from "node:fs/promises";
import { basename } from "node:path";
import type { Page } from "../../wire/v1.ts";
import { type Json, reading } from "../jsonl.ts";

/** How far a record was read, the calls of the tool that have no answer yet, and by its address each page, the one of the last time last. */
interface Read { end: number; calls: Map<string, Json>; pages: Map<string, Page> }
/** So many bytes are read at once, so many records are followed, and so much is kept of each. */
const PART = 8 * 1024 * 1024, RECORDS = 50, MANY = 100;
/** How a call of it stands in a record, which has no space between. */
const CALL = '"name":"Artifact"';
/** The address of such a page, and no other: a record makes no link that leads elsewhere. */
const PAGE = /https:\/\/claude\.ai\/(?:code\/)?artifact\/[A-Za-z0-9_-]+/;
const pageIn = (value: unknown): string | undefined => PAGE.exec(JSON.stringify(value) ?? "")?.[0];

const reads = new Map<string, Promise<Read>>();
/** The pages that Claude has put on the web, the last one first. The first may stand far up: a record is read from its beginning, once, and only for who wants to know. */
export async function pagesIn(record: string): Promise<Page[]> {
  // whoever asks meanwhile waits, as the lines come once and in their order
  const last = reads.get(record), now = (async () => { const before = await last?.catch(() => undefined); return await reading(record, (file, size) => follow(file, size, before)); })();
  reads.delete(record);
  reads.set(record, now);
  if (reads.size > RECORDS) reads.delete(reads.keys().next().value!);
  return [...(await now).pages.values()].reverse();
}

async function follow(file: FileHandle, size: number, last: Read | undefined): Promise<Read> {
  const read = last && last.end <= size ? last : { end: 0, calls: new Map(), pages: new Map() };
  for (let window = PART; read.end < size;) {
    const { buffer, bytesRead } = await file.read(Buffer.allocUnsafe(Math.min(window, size - read.end)), 0, null, read.end), whole = buffer.subarray(0, bytesRead).lastIndexOf("\n") + 1;
    // a line that is longer than this, or is still being written
    if (whole === 0) { if (bytesRead === 0 || read.end + bytesRead >= size) break; window *= 4; continue; }
    const part = buffer.subarray(0, whole), tells = (bytes: Buffer): boolean => bytes.includes(CALL) || [...read.calls.keys()].some((call) => bytes.includes(call));
    if (tells(part)) for (let at = 0, end; at < whole; at = end) {
      end = part.indexOf("\n", at) + 1;
      const line = part.subarray(at, end);
      if (tells(line)) take(read, line.toString());
    }
    read.end += whole;
  }
  return read;
}

function take({ calls, pages }: Read, text: string): void {
  let line: Json;
  try { line = JSON.parse(text); } catch { return; }
  const blocks: unknown = line?.["message"]?.content;
  for (const block of Array.isArray(blocks) ? blocks as (Json | null)[] : []) {
    if (block?.["type"] === "tool_use" && block["name"] === "Artifact") { calls.set(String(block["id"]), block["input"] ?? {}); continue; }
    const call = block?.["type"] === "tool_result" ? String(block["tool_use_id"]) : "", asked = calls.get(call);
    if (!asked) continue;
    calls.delete(call);
    if (block!["is_error"] === true) continue;
    // `path`: only a file that goes with it
    if (asked["action"] === "delete" && asked["path"] === undefined) pages.delete(pageIn(asked["url"]) ?? "");
    if ((asked["action"] ?? "publish") !== "publish" || asked["asset"] === true) continue;
    const result = line["toolUseResult"], url = pageIn(result?.url) ?? pageIn(block!["content"]), at = Date.parse(line["timestamp"]);
    if (url === undefined) continue;
    const title: string | undefined = [result?.title, pages.get(url)?.title, basename(String(asked["file_path"] ?? ""))].find((name) => typeof name === "string" && name.trim());
    pages.delete(url);
    pages.set(url, { url, title: title?.trim().slice(0, 300) ?? null, at: Number.isNaN(at) ? null : at });
  }
  for (const all of [calls, pages]) if (all.size > MANY) all.delete(all.keys().next().value!);
}
