import { expect, test } from "bun:test";
import { fc } from "../shared/property.test-helpers.ts";
import { checkBoundFile, ConversationReadPending, readBound } from "./conversation-shared.ts";

test("a high-bit inode keeps its identity across signed and unsigned stat representations (#4119)", () => {
  const highInode = fc.bigInt({ min: 1n << 63n, max: (1n << 64n) - 1n });
  fc.assert(fc.property(highInode, fc.integer({ min: 1, max: 65535 }), (ino, dev) => {
    const path = "transcript.jsonl";
    const opened = { ino: BigInt.asIntN(64, ino), dev: BigInt(dev) };
    expect(() => readBound([[path, { ino, dev }]], () => checkBoundFile(path, opened))).not.toThrow();
    expect(() => readBound([[path, { ino: Number(ino), dev }]], () => checkBoundFile(path, opened))).not.toThrow();
    expect(() => readBound([[path, { ino: ino ^ 1n, dev }]], () => checkBoundFile(path, opened))).toThrow(ConversationReadPending);
  }));
});
