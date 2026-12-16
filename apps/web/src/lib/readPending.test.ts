import { describe, expect, it } from "bun:test";
import { ApiError } from "@ovis/sdk/host";
import { failedReadWaits, READ_PENDING_QUIET_MS, READ_PENDING_RETRY_MS, ReadPendingRun, readPendingAnswer, SLOW_READS_BEFORE_ALARM } from "./readPending.ts";

describe("readPendingAnswer", () => {
  it("is a 503 with the code conversation_read_pending, and no other answer", () => {
    expect(readPendingAnswer(new ApiError("/api/pane/conversation", 503, "try again", "conversation_read_pending"))).toBe(true);
    for (const other of [
      new ApiError("/api/pane/conversation", 503, "down", null),
      new ApiError("/api/pane/conversation", 503, "down", "machine_unreachable"),
      new ApiError("/api/pane/conversation", 504, "slow", "conversation_read_pending"),
      new ApiError("/api/pane/conversation", 500, "no", null),
      new Error("conversation_read_pending"),
    ]) expect(readPendingAnswer(other)).toBe(false);
  });
});

describe("ReadPendingRun", () => {
  const answer = (run: ReadPendingRun, at: number) => run.failed(at, run.epoch)!;

  it("asks for the next read a second after each answer, the last one as its quiet time ends, and waits until three answers and 2 s", () => {
    const run = new ReadPendingRun();
    expect([0, 1_000, 2_000].map((at) => answer(run, at))).toEqual([
      { retryIn: READ_PENDING_RETRY_MS, waits: true },
      { retryIn: READ_PENDING_QUIET_MS - 1_000, waits: true },
      { retryIn: null, waits: false },
    ]);
  });

  it("asks for a read at the end of its quiet time when fast answers used it up early (pushes at 0.26, 0.52 and 0.78 s, then none)", () => {
    const run = new ReadPendingRun();
    expect([0, 260, 520, 780].map((at) => answer(run, at).retryIn)).toEqual([1_000, 1_000, 1_000, 1_000]);
    expect(answer(run, 1_780)).toEqual({ retryIn: 220, waits: true });
    expect(answer(run, 2_000)).toEqual({ retryIn: null, waits: false });
  });

  it("past its quiet time asks again only while it is short of three answers (slow answers), then lets the usual cadence go on", () => {
    const run = new ReadPendingRun();
    expect([3_000, 7_000, 11_000, 15_000].map((at) => answer(run, at))).toEqual([
      { retryIn: READ_PENDING_RETRY_MS, waits: true },
      { retryIn: READ_PENDING_RETRY_MS, waits: true },
      { retryIn: null, waits: false },
      { retryIn: null, waits: false },
    ]);
  });

  it("needs three pending answers in its own run: an end (another failure) starts it again, its answers and its time", () => {
    const run = new ReadPendingRun();
    answer(run, 0);
    answer(run, 1_000);
    run.end();
    expect(answer(run, 2_500)).toEqual({ retryIn: READ_PENDING_RETRY_MS, waits: true });
    expect(answer(run, 3_500).waits).toBe(true);
    // three answers, but 1.5 s old: still waiting
    expect(answer(run, 4_000).waits).toBe(true);
    expect(answer(run, 4_500)).toEqual({ retryIn: null, waits: false });
  });

  it("counts nothing of a read begun before it ended (another session, Try again)", () => {
    const run = new ReadPendingRun();
    answer(run, 0);
    const begun = run.epoch;
    run.end();
    expect(run.failed(500, begun)).toBeNull();
    // the new session's run starts with its own first answer
    expect(answer(run, 600)).toEqual({ retryIn: READ_PENDING_RETRY_MS, waits: true });
    expect(answer(run, 1_600).waits).toBe(true);
    expect(answer(run, 2_599).waits).toBe(true);
    expect(answer(run, 2_600).waits).toBe(false);
  });
});

describe("failedReadWaits", () => {
  it("waits through a slow read by the failures alone, and through a pending one by its run alone", () => {
    expect([0, 1, 2, 3].map((failures) => failedReadWaits("slow", failures, false))).toEqual([true, true, true, false].map((waits, n) => n < SLOW_READS_BEFORE_ALARM ? true : waits));
    expect([0, 5].map((failures) => failedReadWaits("busy", failures, true))).toEqual([true, true]);
    expect([0, 5].map((failures) => failedReadWaits("busy", failures, false))).toEqual([false, false]);
    for (const kind of ["refused", "gone", "changed", "signed-out", "unreachable", "unknown"] as const) expect(failedReadWaits(kind, 0, true)).toBe(false);
  });
});
