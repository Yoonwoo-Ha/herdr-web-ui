import { afterAll, expect, it } from "bun:test";
import { closeSync, mkdtempSync, openSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readOmoLines, type OmoLine } from "./omo-records.ts";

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
