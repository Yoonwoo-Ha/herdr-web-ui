import { afterEach, expect, it, spyOn } from "bun:test";
import * as fs from "node:fs";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JsonlFile } from "./jsonl-file.ts";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

it("takes back a line it wrote only part of, so the next line stands alone", () => {
  const dir = mkdtempSync(join(tmpdir(), "ovis-jsonl-"));
  dirs.push(dir);
  const path = join(dir, "log.jsonl");
  const file = new JsonlFile(path, { fileBytes: 1024 * 1024, files: 2 });
  file.append(Buffer.from('{"a":1}\n'));
  const write = fs.writeSync;
  let calls = 0;
  // the disk takes five bytes of the next line, then refuses the rest (a full disk, a file size limit)
  const partial = spyOn(fs, "writeSync").mockImplementation(((fd: number, buffer: Uint8Array, offset?: number) => {
    calls += 1;
    if (calls === 1) return write(fd, buffer, offset ?? 0, 5);
    throw Object.assign(new Error("file too large"), { code: "EFBIG" });
  }) as typeof fs.writeSync);
  try {
    expect(() => file.append(Buffer.from('{"b":2}\n'))).toThrow("file too large");
  } finally { partial.mockRestore(); }
  file.append(Buffer.from('{"c":3}\n'));
  file.close();
  expect(readFileSync(path, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as unknown)).toEqual([{ a: 1 }, { c: 3 }]);
});
