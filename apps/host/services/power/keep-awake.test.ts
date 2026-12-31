import { expect, it, spyOn } from "bun:test";
import { AGAIN_MS, type AwakeChoice, GRACE_MS, KeepAwake, keepsAwake, MOST_AGAIN_MS, POWER_MS } from "./keep-awake.ts";
import type { PowerSource } from "../../platform/power-source.ts";
import type { ServerMessage } from "../../../../packages/protocol/protocol.ts";

const PLUGGED: PowerSource = { battery: true, onBattery: false, percent: 80 }, DESK: PowerSource = { battery: false, onBattery: false, percent: null };
const ON: AwakeChoice = { on: true, onBattery: false }, ALWAYS: AwakeChoice = { on: true, onBattery: true };
const until = async (is: () => boolean | Promise<boolean>): Promise<void> => { for (const end = Date.now() + 5_000; !await is();) { if (Date.now() > end) throw new Error("It did not come to that"); await Bun.sleep(1); } };

/** A PC whose time goes by as the test wants it. `takes`: how often its system was asked to stay awake, `held`: whether it does. */
function pc(choice: AwakeChoice | null = ON, power: PowerSource = DESK) {
  const timers = new Set<{ at: number; act: () => void }>(), at = { now: 1_000_000, power, reads: 0, asked: 0, takes: 0, held: 0, fails: 0, slow: false, lingers: [] as (() => void)[] };
  let ends: (how: { refused: boolean }) => Promise<unknown> = async () => {};
  const awake = new KeepAwake(async () => {
    at.takes += 1;
    if (at.fails > 0) { at.fails -= 1; throw new Error("no such helper"); }
    at.held += 1;
    let held = true;
    const { promise, resolve } = Promise.withResolvers<{ refused: boolean }>(), over = (): void => { if (held) at.held -= 1; held = false; };
    ends = (how) => { over(); resolve(how); return promise; };
    // a helper that is ended is over a moment later, or a while
    return { release() { over(); at.lingers.push(() => resolve({ refused: false })); if (!at.slow) at.lingers.pop()!(); }, ended: promise };
  }, async () => { at.reads += 1; return at.power; }, { now: () => at.now, after(ms, act) { const one = { at: at.now + ms, act }; timers.add(one); return () => timers.delete(one); } });
  const status = awake.status.bind(awake);
  awake.status = () => { at.asked += 1; return status(); };
  if (choice) awake.choose(choice);
  const passes = async (ms: number): Promise<void> => {
    await awake.status();
    for (const end = at.now + ms; ;) {
      const next = [...timers].filter((one) => one.at <= end).toSorted((a, b) => a.at - b.at)[0];
      if (!next) { at.now = end; return; }
      timers.delete(next); at.now = Math.max(at.now, next.at); next.act();
      await awake.status();
    }
  };
  return { awake, at, timers, passes, /** So often the power was read, but for who asked how it stands. */ looks: () => at.reads - at.asked, ends: async (refused = false) => { await ends({ refused }); await awake.status(); }, is: async () => (await awake.status()).is };
}

it("holds while an agent works and a minute after, once for all of them", async () => {
  const { awake, at, passes, is } = pc();
  await passes(0);
  expect([at.takes, await is()]).toEqual([0, "rests"]);
  awake.works(1);
  await passes(0);
  expect([at.takes, at.held, await is()]).toEqual([1, 1, "holds"]);
  awake.works(3);
  await passes(3 * 3_600_000);
  awake.works(0);
  await passes(GRACE_MS - 1_000);
  expect([at.takes, at.held]).toEqual([1, 1]);
  // the next turn begins within that minute
  awake.works(1);
  await passes(GRACE_MS * 5);
  expect([at.takes, at.held]).toEqual([1, 1]);
  awake.works(0);
  await passes(GRACE_MS);
  expect([at.takes, at.held, await is()]).toEqual([1, 0, "rests"]);
});

it("holds while somebody uses Ovis on a device, as long as that says so again", async () => {
  const { awake, at, passes, is } = pc();
  for (let n = 0; n < 10; n += 1) { awake.used(at.now + 45_000); await passes(30_000); }
  expect([at.takes, at.held, await is()]).toEqual([1, 1, "holds"]);
  // the phone went away without a word: 15 of the 45 seconds are left, and the minute after
  await passes(15_000 + GRACE_MS - 1);
  expect(at.held).toBe(1);
  await passes(1);
  expect([at.held, await is()]).toEqual([0, "rests"]);
  // an older word of another page, and none at all
  awake.used(at.now - 90_000);
  awake.used(-Infinity);
  await passes(1);
  expect(at.takes).toBe(1);
  // they leave it, which is told as an earlier end
  awake.used(at.now + 45_000);
  await passes(1_000);
  awake.used(at.now + 10_000);
  await passes(10_000 + GRACE_MS - 1);
  expect([at.takes, at.held]).toEqual([2, 1]);
  await passes(1);
  expect(at.held).toBe(0);
});

it("lets go at once where somebody turns it off, and holds again as they turn it on", async () => {
  const { awake, at, passes, is } = pc(null);
  awake.works(2);
  await passes(0);
  // nobody said yet that it shall
  expect([at.takes, await is()]).toEqual([0, "off"]);
  awake.choose(ON);
  await passes(0);
  expect(at.held).toBe(1);
  awake.choose({ on: false, onBattery: true });
  await passes(0);
  expect([at.held, await is(), (await awake.status()).working]).toEqual([0, "off", 2]);
  awake.choose(ON);
  await passes(0);
  expect([at.takes, at.held]).toEqual([2, 1]);
  // that the first one is over says nothing of the second
  await passes(AGAIN_MS * 4);
  expect([at.takes, at.held, await is()]).toEqual([2, 1, "holds"]);
  awake.choose({ on: false, onBattery: false });
  await passes(0);
  expect(at.held).toBe(0);
});

it("takes the end of a hold that it let go of for nothing else, however late that comes", async () => {
  const { awake, at, passes, is } = pc();
  awake.works(1);
  await passes(0);
  at.slow = true;
  awake.choose({ on: false, onBattery: false });
  await passes(0);
  awake.choose(ON);
  await passes(0);
  expect([at.takes, at.held, at.lingers.length]).toEqual([2, 1, 1]);
  at.lingers[0]!();
  await passes(AGAIN_MS * 4);
  expect([at.takes, at.held, await is()]).toEqual([2, 1, "holds"]);
  awake.choose({ on: false, onBattery: false });
  await passes(0);
  expect(at.held).toBe(0);
});

it("sleeps as usual on battery until the cable is back, and where somebody chose that too only below 20 percent", async () => {
  const { awake, at, passes, is } = pc(ON, PLUGGED);
  awake.works(1);
  await passes(0);
  at.power = { battery: true, onBattery: true, percent: 79 };
  await passes(POWER_MS);
  expect([at.held, await is()]).toEqual([0, "battery"]);
  awake.choose(ALWAYS);
  await passes(0);
  expect([at.held, await is()]).toEqual([1, "holds"]);
  at.power = { battery: true, onBattery: true, percent: 20 };
  await passes(POWER_MS);
  expect(at.held).toBe(1);
  at.power = { battery: true, onBattery: true, percent: 19 };
  await passes(POWER_MS);
  expect([at.held, await is()]).toEqual([0, "battery"]);
  at.power = { battery: true, onBattery: false, percent: 19 };
  await passes(POWER_MS);
  expect([at.held, await is()]).toEqual([1, "holds"]);
  // of one that does not say how full it is nobody knows that it is low
  at.power = { battery: true, onBattery: true, percent: null };
  await passes(POWER_MS);
  expect(at.held).toBe(1);
});

it("looks at the power only while that matters, and never again on a PC without a battery", async () => {
  const laptop = pc(ON, PLUGGED), desk = pc();
  for (const { awake, passes } of [laptop, desk]) { await passes(600_000); awake.works(1); await passes(POWER_MS * 10); }
  // each question how it stands is a look of its own
  expect([laptop.looks(), desk.looks(), desk.timers.size]).toEqual([11, 1, 0]);
  laptop.awake.works(0);
  await laptop.passes(GRACE_MS);
  const looks = laptop.looks();
  await laptop.passes(3_600_000);
  expect([laptop.looks(), laptop.timers.size]).toEqual([looks, 0]);
});

it("looks at the power again where nobody could tell it, so that a battery is not used up unseen", async () => {
  const { awake, at, passes, is } = pc(ON, { battery: false, onBattery: null, percent: null });
  awake.works(1);
  await passes(0);
  expect(at.held).toBe(1);
  at.power = { battery: true, onBattery: true, percent: 60 };
  await passes(POWER_MS);
  expect([at.held, await is()]).toEqual([0, "battery"]);
});

it("asks a system that refuses once for each time that agents work", async () => {
  const log = spyOn(console, "log").mockImplementation(() => {});
  try {
    const { awake, at, passes, ends, is } = pc();
    awake.works(1);
    await passes(0);
    await ends(true);
    awake.works(2);
    awake.used(at.now + 45_000);
    await passes(3_600_000);
    expect([at.takes, at.held, await is()]).toEqual([1, 0, "refused"]);
    awake.works(0);
    await passes(GRACE_MS);
    awake.works(1);
    await passes(0);
    expect([at.takes, at.held, await is()]).toEqual([2, 1, "holds"]);
    await ends(true);
    expect([await is(), log.mock.calls.length]).toEqual(["refused", 1]);
  } finally { log.mockRestore(); }
});

it("takes it again where it ended by itself or could not be had, after pauses that grow to ten minutes", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    const { awake, at, passes, ends } = pc();
    awake.works(1);
    await passes(0);
    await ends();
    await passes(AGAIN_MS - 1);
    expect(at.takes).toBe(1);
    await passes(1);
    expect([at.takes, at.held]).toEqual([2, 1]);
    at.fails = 20;
    await ends();
    const took: number[] = [];
    for (let before = at.takes, since = at.now; took.length < 9;) { await passes(1_000); if (at.takes > before) { took.push((at.now - since) / 1_000); before = at.takes; since = at.now; } }
    expect(took).toEqual([10, 20, 40, 80, 160, 320, MOST_AGAIN_MS / 1_000, 600, 600]);
    // what is let go of begins anew
    at.fails = 0;
    awake.works(0);
    await passes(GRACE_MS);
    awake.works(1);
    await passes(0);
    expect(at.held).toBe(1);
  } finally { warn.mockRestore(); }
});

it("holds nothing once it is stopped, also where that comes while it is being taken", async () => {
  const { awake, at, passes, timers } = pc(ON, PLUGGED);
  awake.works(1);
  awake.stop();
  await passes(POWER_MS);
  expect([at.held, timers.size]).toEqual([0, 0]);
  const late = Promise.withResolvers<void>(), asked = Promise.withResolvers<void>(), released: number[] = [];
  const other = new KeepAwake(async () => { asked.resolve(); await late.promise; return { release: () => { released.push(1); }, ended: new Promise(() => {}) }; }, async () => DESK);
  other.choose(ON);
  other.works(1);
  await asked.promise;
  other.stop();
  late.resolve();
  expect([(await other.status()).is, released]).toEqual(["off", [1]]);
});

it("misses nothing that changes in the very moment a look ends", async () => {
  // so many turns of the engine after the look began that one of them is that moment
  for (let turns = 0; turns < 24; turns += 1) {
    const { awake, at } = pc(null);
    awake.choose(ON);
    for (let n = 0; n < turns; n += 1) await Promise.resolve();
    awake.works(1);
    expect([turns, (await awake.status()).is, at.held]).toEqual([turns, "holds", 1]);
  }
});

it("goes by the settings of the PC and by what its panes tell", async () => {
  let changed: (now: never) => void = () => {}, hear: (message: ServerMessage) => void = () => {}, held = 0;
  const settings = { get: () => ({ revision: 0, settings: {} }), subscribe(listener: typeof changed) { changed = listener; } };
  const hub = { onTold(listener: typeof hear) { hear = listener; }, passiveSnapshot: async () => ({ panes: [{ pane_id: "a", agent_status: "working" }] as never }) };
  const awake = keepsAwake({ take: async () => { held += 1; return { release: () => { held -= 1; }, ended: new Promise(() => {}) }; }, power: async () => PLUGGED }, settings as never, hub);
  // nobody chose anything, and an agent was at work before Ovis was started
  await until(async () => (await awake.status()).working === 1);
  expect([await awake.status(), held]).toEqual([{ battery: true, is: "holds", working: 1 }, 1]);
  hear({ type: "pane-status", pane_id: "b", agent_status: "working" } as ServerMessage);
  expect((await awake.status()).working).toBe(2);
  changed({ settings: { keepAwake: false } } as never);
  expect([(await awake.status()).is, held]).toEqual(["off", 0]);
  awake.stop();
});
