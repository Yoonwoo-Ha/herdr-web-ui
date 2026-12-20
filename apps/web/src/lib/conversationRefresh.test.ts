import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { ConversationRefresh } from "./conversationRefresh.ts";
import { ReadPendingRun } from "./readPending.ts";
import { stubGlobals } from "./test-helpers.ts";

// A read is either scheduled or awaiting its answer. Advance to each deadline so even a 1 ms drift is visible.
let now = 0;
let due: { at: number; read: () => void } | undefined;
let restoreWindow: () => void;
let restoreClock: () => void;

function schedule(read: () => void, delay: number) {
  if (due) throw new Error("Two conversation reads scheduled");
  due = { at: now + delay, read };
  return 1;
}

function installClock() {
  now = 0;
  due = undefined;
  const clock = spyOn(performance, "now").mockImplementation(() => now);
  restoreClock = () => clock.mockRestore();
  restoreWindow = stubGlobals({
    window: {
      setTimeout: schedule,
      clearTimeout(id?: number) { if (id !== undefined) due = undefined; },
    },
  });
}

afterEach(() => { restoreClock(); restoreWindow(); });

async function advanceTo(at: number) {
  while (due && due.at <= at) {
    const timer = due;
    due = undefined;
    now = timer.at;
    timer.read();
    await Promise.resolve();
    await Promise.resolve(); // a delayed answer resumes the reader before drain can schedule another read
  }
  now = at;
}

async function reader({ pushes = true, live = false, waiting = false, soon = false } = {}) {
  installClock();
  const refresh = new ConversationRefresh();
  refresh.setPushes(pushes);
  refresh.setLive(live);
  refresh.setWaiting(waiting);
  const starts: number[] = [];
  refresh.setRead(async () => {
    starts.push(now);
    if (soon && starts.length === 1) refresh.soon(1_000);
  });
  await refresh.refreshed();
  const at = async (ms: number) => { await advanceTo(ms); return [...starts]; };
  const stop = () => { refresh.stop(); expect(due).toBeUndefined(); };
  return { refresh, starts, at, stop };
}

describe("ConversationRefresh live streaming cadence", () => {
  it("coalesces live pushes at 250 ms and returns to 1 s when streaming ends", async () => {
    const { refresh, starts, at, stop } = await reader({ live: true });
    for (let push = 50; push <= 850; push += 50) {
      await at(push);
      refresh.invalidate();
    }
    expect(starts).toEqual([0, 250, 500, 750]);
    expect(await at(1_000)).toEqual([0, 250, 500, 750, 1_000]);
    refresh.setLive(false);
    await at(1_050);
    refresh.invalidate();
    expect(await at(1_999)).toHaveLength(5);
    expect(await at(2_000)).toEqual([0, 250, 500, 750, 1_000, 2_000]);
    stop();
  });

  it.each([100, 350])("shortens a pending idle read when the turn becomes live at %i ms", async (liveAt) => {
    const { refresh, starts, at, stop } = await reader();
    await at(50);
    refresh.invalidate();
    expect(await at(liveAt)).toEqual([0]);
    refresh.setLive(true);
    if (liveAt < 250) {
      expect(await at(249)).toEqual([0]);
      await at(250);
    }
    expect(starts).toEqual([0, Math.max(250, liveAt)]);
    stop();
  });

  it("uses the idle cadence while deltas arrive and reads immediately after a quiet second", async () => {
    const { refresh, starts, at, stop } = await reader({ live: true });
    await at(50);
    refresh.invalidate();
    await at(100);
    refresh.noteDelta();
    expect(await at(750)).toEqual([0]);
    refresh.noteDelta();
    expect(await at(1_000)).toEqual([0, 1_000]);
    await at(1_750);
    refresh.invalidate();
    await Promise.resolve();
    expect(starts).toEqual([0, 1_000, 1_750]);
    stop();
  });

  it("keeps the 2 s poll and 10 s backstop while live and suspends both during a wait", async () => {
    const { refresh, at, stop } = await reader({ pushes: false, live: true });
    expect(await at(2_000)).toEqual([0, 2_000]);
    refresh.setPushes(true);
    expect(await at(12_000)).toEqual([0, 2_000, 12_000]);
    refresh.setWaiting(true);
    expect(await at(42_000)).toEqual([0, 2_000, 12_000]);
    stop();
  });
});

describe("ConversationRefresh retries", () => {
  it.each([
    { change: "enable pushes", pushes: false, waiting: false, next: 11_000 },
    { change: "disable pushes", pushes: true, waiting: false, next: 3_000 },
    { change: "end a wait", pushes: true, waiting: true, next: 11_000 },
    { change: "pause and resume", pushes: true, waiting: false, next: 11_000 },
  ])("keeps a requested retry due at 1 s through a change to the schedule ($change)", async ({ change, pushes, waiting, next }) => {
    const { refresh, at, stop } = await reader({ pushes, waiting, soon: true });
    await at(100);
    if (change === "pause and resume") { refresh.setWaiting(true); await at(200); }
    if (change === "pause and resume" || waiting) refresh.setWaiting(false);
    else refresh.setPushes(!pushes);
    expect(await at(999)).toEqual([0]);
    expect(await at(1_000)).toEqual([0, 1_000]);
    expect(await at(next - 1)).toEqual([0, 1_000]);
    expect(await at(next)).toEqual([0, 1_000, next]);
    stop();
  });

  it("runs an overdue retry as soon as the wait ends", async () => {
    const { refresh, at, stop } = await reader({ waiting: true, soon: true });
    expect(await at(5_000)).toEqual([0]);
    refresh.setWaiting(false);
    expect(await at(5_000)).toEqual([0, 5_000]);
    expect(await at(15_000)).toEqual([0, 5_000, 15_000]);
    stop();
  });

  it("cancels a scheduled retry on stop", async () => {
    const { at, stop } = await reader({ soon: true });
    stop();
    expect(await at(5_000)).toEqual([0]);
  });

  // Follow the actual pending answers and push deadlines. No periodic stepping or second simulation.
  async function pendingRun(pushes: boolean, until: number, pushAt: number[] = [], latency = 0) {
    installClock();
    const refresh = new ConversationRefresh();
    refresh.setPushes(pushes);
    refresh.setLive(pushAt.length > 0);
    const pending = new ReadPendingRun();
    const reads: number[] = [];
    let alarmAt: number | undefined;
    refresh.setRead(async () => {
      reads.push(now);
      const epoch = pending.epoch;
      if (latency) await new Promise<void>((answer) => schedule(answer, latency));
      const answer = pending.failed(now, epoch)!;
      if (answer.retryIn !== null) refresh.soon(answer.retryIn);
      if (!answer.waits) alarmAt ??= now;
    });
    refresh.refresh();
    await Promise.resolve();
    for (const push of pushAt) {
      await advanceTo(push);
      refresh.invalidate();
      await Promise.resolve();
    }
    await advanceTo(until);
    refresh.stop();
    return { reads, alarmAt };
  }

  it.each([true, false])("retries twice, then resumes the regular cadence for a minute (pushes %s)", async (pushes) => {
    const period = pushes ? 10_000 : 2_000;
    const regular = Array.from({ length: pushes ? 5 : 28 }, (_, n) => 2_000 + (n + 1) * period);
    expect(await pendingRun(pushes, 59_999)).toEqual({ reads: [0, 1_000, 2_000, ...regular], alarmAt: 2_000 });
  });

  it("waits two live beats before retrying after a burst of pushes", async () => {
    expect(await pendingRun(true, 15_000, [260, 520, 780])).toEqual({
      reads: [0, 260, 520, 780, 1_780, 2_280, 12_280], alarmAt: 2_280,
    });
  });

  it.each([7, 19])("uses the push cadence until %i live pushes stop", async (count) => {
    const pushes = Array.from({ length: count }, (_, n) => (n + 1) * 250);
    const stoppedEarly = count === 7;
    const result = await pendingRun(true, stoppedEarly ? 15_000 : 5_000, pushes);
    expect(result.reads).toEqual([0, ...pushes, ...(stoppedEarly ? [2_250, 12_250] : [])]);
    expect(result.alarmAt).toBe(stoppedEarly ? 2_250 : 2_000);
  });

  it("waits for the third answer even if each read takes 3 s", async () => {
    const { reads, alarmAt } = await pendingRun(true, 11_000, [], 3_000);
    expect(reads).toEqual([0, 4_000, 8_000]);
    expect(alarmAt).toBe(11_000);
  });
});
