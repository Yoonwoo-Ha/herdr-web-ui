import { afterAll, expect, it } from "bun:test";
import { closeSync, mkdtempSync, openSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readOmoLines, readOmoLinesCooperatively, type OmoLine } from "./omo-records.ts";

const dir = mkdtempSync(join(tmpdir(), "omo-records-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const KIB = 1024;
function linesOf(text: string): OmoLine[] {
  const path = join(dir, "record.jsonl"), lines: OmoLine[] = [];
  writeFileSync(path, text);
  const fd = openSync(path, "r");
  try { readOmoLines(fd, 0, Buffer.byteLength(text), (line) => { lines.push(line); }); } finally { closeSync(fd); }
  return lines;
}

it("gives a short line as it is and a long one by its shape, wherever a piece of the file ends in them", () => {
  // the first line moves the others over the ends of the pieces of 256 KiB, letters of three bytes and escapes among them
  for (const before of [0, 1, 2, 3, 190 * KIB, 256 * KIB - 40, 256 * KIB - 7]) {
    const short = JSON.stringify({ type: "message", id: "s", text: "가 \\ \"quoted\" \n" });
    const long = JSON.stringify({ type: "message", id: "l", arguments: "가\n\"x\"".repeat(200), output: "나\\".repeat(60 * KIB), last: "\u0001 end" });
    const lines = linesOf(`${"x".repeat(before)}\n${short}\n${long}\n${short}\n`);
    expect(lines).toHaveLength(4);
    expect([lines[1], lines[3]]).toEqual([{ text: short }, { text: short }]);
    const told = lines[2] as { head: string; tail: string; record: string }, record = JSON.parse(told.record), whole = JSON.parse(long);
    expect(told.head).toBe(Buffer.from(long).subarray(0, 4 * KIB).toString("utf8"));
    expect(told.tail).toBe(Buffer.from(long).subarray(-4 * KIB).toString("utf8"));
    expect({ ...record, output: "" }).toEqual({ ...whole, output: "" });
    expect(record.output.length).toBeGreaterThan(30 * KIB);
    expect(whole.output.startsWith(record.output)).toBe(true);
  }
});

it("cuts a long string before an escape or a letter of two halves that has no room any more", () => {
  const LONG = 64 * KIB;
  for (const [end, wide] of [["\\n", 2], ["\\u00e9", 6], ["\\\"", 2], ["😀", 2], ["x", 1]] as const) for (const over of [-1, 0, 1]) {
    // it ends `over` letters behind the room there is
    const told = linesOf(`{"text":"${"a".repeat(LONG - wide + over)}${end}${"b".repeat(200)}","last":1}\n`)[0] as { record: string };
    const whole = "a".repeat(LONG - wide + over) + (over > 0 ? "" : end) + "b".repeat(Math.max(0, -over));
    expect(told.record).toBe(`{"text":"${whole}","last":1}`);
  }
});

it("reads the records of many a piece at a time, so whoever else waits has a turn between two of them", async () => {
  const path = join(dir, "many.jsonl"), size = 1_200 * KIB, order: string[] = [];
  writeFileSync(path, `${"x".repeat(1_023)}\n`.repeat(size / KIB));
  const readers = Array.from({ length: 6 }, async (_, n) => {
    const fd = openSync(path, "r");
    let lines = 0;
    try { return [await readOmoLinesCooperatively(fd, 0, size, () => { if (lines++ % 256 === 0) order.push(`piece ${n}`); }, () => true), lines]; } finally { closeSync(fd); }
  });
  let isOver = false;
  const others = (async () => { while (!isOver) { order.push("somebody else"); await new Promise<void>((resolve) => setTimeout(resolve, 0)); } })();
  expect(await Promise.all(readers)).toEqual(Array.from({ length: 6 }, () => [size, size / KIB]));
  isOver = true;
  await others;
  const pieces = order.flatMap((what, at) => what.startsWith("piece") ? [at] : []);
  expect(pieces.length).toBe(30);
  // never two of them without a turn between, but where one ends in the midst of a piece
  expect(pieces.filter((at, n) => n > 0 && at === pieces[n - 1]! + 1).length).toBeLessThan(6);
});
