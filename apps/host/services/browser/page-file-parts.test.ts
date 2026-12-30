import { expect, it } from "bun:test";
import { appendFileSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Script } from "../../../../packages/browser/page-scripts.ts";
import { withTempDir } from "../../../../packages/protocol/fs-test-helpers.ts";
import { MOST_THERE, putFiles, TooLarge } from "./page-file-parts.ts";

/** What a field was told, and what of each set came there. */
function field(says: (script: string) => unknown = () => true) {
  const heard: string[] = [], sets = new Map<unknown, Buffer[]>();
  return {
    heard, sets,
    asks: async ({ called: { script, given } }: Script): Promise<unknown> => {
      heard.push(script);
      const [set, nth, part] = given as [string, number, string];
      if (script === "file-part") {
        if (!sets.has(set)) { sets.clear(); sets.set(set, []); }
        const all = sets.get(set)!;
        all[nth] = Buffer.concat([all[nth] ?? Buffer.alloc(0), Buffer.from(part, "base64")]);
      }
      return says(script);
    },
  };
}
const may = (): void => undefined;

it("sends what is in each file in parts, whole and in its order, and then has the field take them by their names", () => withTempDir("ovis-parts-", async (dir) => {
  const large = crypto.getRandomValues(new Uint8Array(65_536)), bytes = Buffer.concat(Array.from({ length: 10 }, () => large)).subarray(0, 600_001), paths = ["이력서.pdf", "empty.txt"].map((name) => join(dir, name));
  writeFileSync(paths[0]!, bytes);
  writeFileSync(paths[1]!, "");
  const { asks, heard, sets } = field(), given: unknown[] = [];
  await putFiles(paths, (script) => { if (script.called.script === "give-files") given.push(script.called.given[1]); return asks(script); }, may);
  expect(heard).toEqual(["file-part", "file-part", "file-part", "file-part", "give-files"]);
  expect([...sets.values()][0]![0]!.equals(bytes)).toBe(true);
  expect(given).toEqual([[["이력서.pdf", "application/pdf", expect.any(Number), 600_001], ["empty.txt", "text/plain", expect.any(Number), 0]]]);
}));

it("sends nothing of files that are too large together", () => withTempDir("ovis-parts-", async (dir) => {
  const paths = ["a", "b"].map((name) => join(dir, name)), { asks, heard } = field();
  for (const path of paths) { writeFileSync(path, ""); truncateSync(path, MOST_THERE / 2 + 1); }
  await expect(putFiles(paths, asks, may)).rejects.toBeInstanceOf(TooLarge);
  expect(heard).toEqual([]);
}));

it("stops before the next part once it may not go on, gives the field nothing and leaves nothing there", () => withTempDir("ovis-parts-", async (dir) => {
  const path = join(dir, "a"), { asks, heard, sets } = field();
  writeFileSync(path, Buffer.alloc(900_000));
  let left = 3;
  await expect(putFiles([path], asks, () => { if (left-- === 0) throw new Error("a person has it"); })).rejects.toThrow("a person has it");
  expect(heard).toEqual(Array(4).fill("file-part"));
  expect([...sets.values()].flat().map(({ length }) => length)).toEqual([0]);
}));

it("fails where the field does not take them, and not where a dialog opened as it did", () => withTempDir("ovis-parts-", async (dir) => {
  const path = join(dir, "a");
  writeFileSync(path, "a");
  await expect(putFiles([path], field((script) => script !== "give-files").asks, may)).rejects.toThrow("did not take");
  await putFiles([path], field(() => undefined).asks, may);
}));

it.skipIf(process.platform === "win32")("gives none that was written to on its way, nor what a link leads to that has come in its place", () => withTempDir("ovis-parts-", async (dir) => {
  const path = join(dir, "a"), link = join(dir, "link"), { asks, heard, sets } = field();
  writeFileSync(path, "a");
  symlinkSync(path, link);
  await expect(putFiles([link], asks, may)).rejects.toThrow("ELOOP");
  expect(heard).toEqual([]);
  await expect(putFiles([path], (script) => { if (heard.length === 1) appendFileSync(path, "b"); return asks(script); }, may)).rejects.toThrow("written to");
  expect([heard.includes("give-files"), [...sets.values()].flat().map(({ length }) => length)]).toEqual([false, [0]]);
}));
