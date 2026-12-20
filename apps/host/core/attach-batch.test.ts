import { afterEach, describe, expect, it, jest } from "bun:test";
import { ATTACH_IDLE_COALESCE_MS, ATTACH_INTERACTIVE_MS, ATTACH_STREAM_COALESCE_MS, AttachBatch } from "./attach-batch.ts";
import type { Read } from "../terminal/input-ledger.ts";

describe("AttachBatch adaptive 2-mode coalescing", () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it("uses 0 ms leading edge and 16 ms burst coalescing while interactive", () => {
    jest.useFakeTimers();
    const sent: Array<{ data: string; read: Read | null }> = [];
    const batch = new AttachBatch((data, read) => sent.push({ data, read }));
    batch.end();

    expect(batch.interactive).toBe(true);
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

  it("switches to 75 ms trailing-edge coalescing after 500 ms without user input", () => {
    jest.useFakeTimers();
    const sent: string[] = [];
    const batch = new AttachBatch((data) => sent.push(data));
    batch.end();

    jest.advanceTimersByTime(ATTACH_INTERACTIVE_MS);
    expect(batch.interactive).toBe(true);
    jest.advanceTimersByTime(1);
    expect(batch.interactive).toBe(false);

    // 40 Hz continuous output (every 25 ms) over 300 ms packs into ~4 trailing-edge frames.
    for (let i = 0; i < 12; i += 1) {
      batch.push(`${i},`, i);
      jest.advanceTimersByTime(25);
    }
    jest.advanceTimersByTime(ATTACH_IDLE_COALESCE_MS);

    expect(sent.join("")).toBe("0,1,2,3,4,5,6,7,8,9,10,11,");
    expect(sent.length).toBeLessThanOrEqual(4);
    batch.cancel();
  });

  it("markInput returns to interactive mode and immediately flushes pending idle output", () => {
    jest.useFakeTimers();
    const sent: string[] = [];
    const batch = new AttachBatch((data) => sent.push(data));
    batch.end();

    jest.advanceTimersByTime(ATTACH_INTERACTIVE_MS + 10);
    expect(batch.interactive).toBe(false);

    batch.push("idle-1", 1);
    jest.advanceTimersByTime(20);
    batch.push("idle-2", 2);
    expect(sent).toEqual([]);

    // User input flushes the pending idle buffer immediately and restores 0 ms leading edge.
    batch.markInput();
    expect(batch.interactive).toBe(true);
    expect(sent).toEqual(["idle-1idle-2"]);

    batch.push("echo", 3);
    expect(sent).toEqual(["idle-1idle-2", "echo"]);
    batch.cancel();
  });
});
