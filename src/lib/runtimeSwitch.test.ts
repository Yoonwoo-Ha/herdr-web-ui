import { expect, it } from "bun:test";
import { awaitRestart, followRestart, restartState } from "./runtimeSwitch.ts";

type Answer = { id: string; accepted: boolean } | null | Error | "never";
const up = (id: string) => ({ id, accepted: true });
function manual(answers: Answer[]) {
  let time = 0;
  const queued: { run: () => void; ms: number }[] = [];
  const bounds: { run: () => void; ms: number }[] = [];
  const outcome = { back: 0, lost: 0, asked: 0 };
  const settle = () => new Promise<void>((resolve) => { setImmediate(resolve); });
  const options = {
    boot: async () => {
      const answer = answers[Math.min(outcome.asked++, answers.length - 1)]!;
      if (answer instanceof Error) throw answer;
      if (answer === "never") return new Promise<{ id: string; accepted: boolean } | null>(() => {});
      return answer;
    },
    onBack: () => { outcome.back += 1; },
    onTimeout: () => { outcome.lost += 1; },
    now: () => time,
    schedule: (run: () => void, ms: number) => { queued.push({ run, ms }); },
    limit: (ms: number) => new Promise<null>((resolve) => { bounds.push({ run: () => resolve(null), ms }); }),
    pollMs: 1000,
    waitMs: 5000,
  };
  const tick = async () => {
    await settle();
    const next = queued.shift() ?? bounds.shift();
    if (!next) return false;
    time += next.ms;
    next.run();
    await settle();
    return true;
  };
  return { options, outcome, tick };
}

it("waits through the outage for another boot id, then tells the app once", async () => {
  const { options, outcome, tick } = manual([up("old"), null, new Error("down"), up("new")]);
  followRestart({ ...options, from: "old" });
  while (await tick());
  expect(outcome).toEqual({ back: 1, lost: 0, asked: 4 });
});

it("gives up once the deadline passes with no other server, and asks no more", async () => {
  const { options, outcome, tick } = manual([up("old")]);
  followRestart({ ...options, from: "old" });
  while (await tick());
  expect(outcome.back).toBe(0);
  expect(outcome.lost).toBe(1);
  expect(outcome.asked).toBe(5);
});

it("keeps what the last whole ask saw when the deadline cuts the final one short", async () => {
  // the old server answers every ask; the last starts 1 s before the deadline and has not answered when it comes
  const { options, tick } = manual([up("old"), up("old"), up("old"), up("old"), "never"]);
  awaitRestart("herdr-core", { ...options, from: "old", askMs: 2000, onBack: () => {} });
  while (await tick());
  expect(restartState()).toEqual({ to: "herdr-core", phase: "not-confirmed" });
});

it("bounds an ask that never settles, so the deadline still comes", async () => {
  const { options, outcome, tick } = manual(["never"]);
  followRestart({ ...options, from: "old", askMs: 2000 });
  while (await tick());
  expect(outcome.back).toBe(0);
  expect(outcome.lost).toBe(1);
});

it("keeps the switch's state and distinguishes the old server answering from an outage", async () => {
  const back = manual([null, up("new")]);
  let told = 0;
  awaitRestart("herdr-core", { ...back.options, from: "old", onBack: () => { told += 1; } });
  expect(restartState()).toEqual({ to: "herdr-core", phase: "waiting" });
  while (await back.tick());
  expect(restartState()).toBeNull();
  expect(told).toBe(1);
  const unchanged = manual([up("old")]);
  awaitRestart("herdr", { ...unchanged.options, from: "old", onBack: () => {} });
  while (await unchanged.tick());
  expect(restartState()).toEqual({ to: "herdr", phase: "not-confirmed" });
  const down = manual([up("old"), new Error("down")]);
  awaitRestart("herdr", { ...down.options, from: "old", onBack: () => {} });
  while (await down.tick());
  expect(restartState()).toEqual({ to: "herdr", phase: "unreachable" });
});

it("waits out a new bridge its launcher has not taken yet: a start still being checked may be rolled back", async () => {
  const { options, outcome, tick } = manual([{ id: "candidate", accepted: false }, { id: "candidate", accepted: false }, up("restored")]);
  followRestart({ ...options, from: "old", waitMs: 90_000 });
  while (await tick());
  expect(outcome).toMatchObject({ back: 1, lost: 0, asked: 3 });
});
