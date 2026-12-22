import { afterEach, describe, expect, it, jest } from "bun:test";
import { ATTACH_STREAM_COALESCE_MS, AttachBatch } from "./attach-batch.ts";
import type { Read } from "../terminal/input-ledger.ts";

describe("AttachBatch live output", () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it("sends the first chunk immediately and groups burst reads for one frame", () => {
    jest.useFakeTimers();
    const sent: Array<{ data: string; read: Read | null }> = [];
    const batch = new AttachBatch((data, read) => sent.push({ data, read }));
    batch.end();

    batch.push("a", 1);
    expect(sent).toEqual([{ data: "a", read: 1 }]);

    batch.push("b", 2);
    batch.push("c", 3);
    expect(sent).toHaveLength(1);

    jest.advanceTimersByTime(ATTACH_STREAM_COALESCE_MS - 1);
    expect(sent).toHaveLength(1);
    jest.advanceTimersByTime(1);
    expect(sent).toEqual([{ data: "a", read: 1 }, { data: "bc", read: 3 }]);

    // After one quiet slot, the next keystroke echo leaves immediately at 0 ms again.
    jest.advanceTimersByTime(ATTACH_STREAM_COALESCE_MS);
    batch.push("d", 4);
    expect(sent.at(-1)).toEqual({ data: "d", read: 4 });
    batch.cancel();
  });

  it("keeps 120 Hz progress updates separate when the viewer has stopped typing", () => {
    jest.useFakeTimers();
    const sent: string[] = [];
    const batch = new AttachBatch((data) => sent.push(data));
    batch.end();
    jest.advanceTimersByTime(1_000);

    // Each redraw overwrites the previous one. Combining them skips the intermediate steps.
    for (let i = 0; i < 60; i++) {
      batch.push(`\rstep ${i}`, i);
      expect(sent).toHaveLength(i + 1);
      expect(sent.at(-1)).toBe(`\rstep ${i}`);
      jest.advanceTimersByTime(8);
    }
    batch.cancel();
  });

  it("keeps draining a continuous burst every 8 ms without input", () => {
    jest.useFakeTimers();
    const sent: string[] = [];
    const batch = new AttachBatch((data) => sent.push(data));
    batch.end();
    jest.advanceTimersByTime(1_000);

    batch.push("start", 0);
    for (let i = 0; i < 4; i++) {
      batch.push("a", i);
      jest.advanceTimersByTime(4);
      batch.push("b", i);
      jest.advanceTimersByTime(4);
    }
    expect(sent).toEqual(["start", "ab", "ab", "ab", "ab"]);
    batch.cancel();
  });

  it("sends the tail of a large redraw after quiet without holding back the final character", () => {
    jest.useFakeTimers();
    const sent: string[] = [];
    const batch = new AttachBatch((data) => sent.push(data));
    batch.end();
    jest.advanceTimersByTime(1_000);

    const row = "x".repeat(40 * 1024 - 1);
    batch.push(row + "끝", 1);
    expect(sent).toEqual([row, "끝"]);
    batch.cancel();
  });

  it("carries the read-time mark on a flushed first paint so later writes are not swallowed", () => {
    jest.useFakeTimers();
    const sent: Array<{ data: string; read: Read | null }> = [];
    const batch = new AttachBatch((data, read) => sent.push({ data, read }));
    batch.push("history", 0);
    batch.end();
    expect(sent).toEqual([{ data: "history", read: { kind: "paint", at: 0 } }]);
    batch.cancel();
  });
});
