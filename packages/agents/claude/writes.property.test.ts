import { expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { fc } from "../../protocol/property.test-helpers.ts";
import { writes } from "./writes.ts";

it("keeps a completed answer in one part through any sequence of blinks of the tool below it (#8867)", () => {
  const [before, on, off] = readFileSync(new URL("recordings/2.1.357-writes-tools.screens", import.meta.url), "utf8").split("\n\f\n") as [string, string, string];
  const plain = off.replace("\x1b[0m\x1b[38;2;168;168;168m  \x1b[0mRunning the tests", "  Running the tests");
  expect(plain).not.toBe(off);
  const frames = { on, off, plain };
  fc.assert(fc.property(fc.array(fc.constantFrom("on", "off", "plain"), { minLength: 1, maxLength: 12 }), (sequence) => {
    const read = writes();
    read(before);
    const first = read(frames[sequence[0]!]);
    expect(first?.text).toBe("먼저 테스트를 돌려 보겠습니다.");
    expect(read(on)).toEqual(first);
    for (const frame of sequence) expect(read(frames[frame])).toEqual(first);
  }), { numRuns: 40, examples: [[["plain", "on", "plain"]], [["on", "plain", "on"]]] });
});
