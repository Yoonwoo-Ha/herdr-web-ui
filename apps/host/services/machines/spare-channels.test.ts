import { expect, it } from "bun:test";
import { type ChannelHandlers, SPARE_MS, SpareChannels } from "./spare-channels.ts";

/** the channels it opened, and a clock moved by hand */
function world() {
  let now = 1_000;
  const timers = new Set<{ due: number; run(): void }>();
  /** `landed`: its opening has come out, and the spares have heard so */
  const opened: { handlers: ChannelHandlers; landed: Promise<unknown>; settle(): void; fail(): void; state: "opening" | "open" | "closed" | "cancelled" }[] = [];
  const spares = new SpareChannels<{ nr: number; close(): void }>((handlers) => {
    const { promise, resolve, reject } = Promise.withResolvers<{ nr: number; close(): void }>();
    const nr = opened.length;
    const one: typeof opened[number] = {
      handlers, state: "opening", landed: promise.catch(() => {}),
      settle: () => { one.state = "open"; resolve({ nr, close: () => { one.state = "closed"; } }); },
      fail: () => { one.state = "closed"; reject(new Error("refused")); },
    };
    opened.push(one);
    return { channel: promise, cancel: () => { if (one.state === "opening") one.state = "cancelled"; } };
  }, { now: () => now, after: (ms, run) => { const timer = { due: now + ms, run }; timers.add(timer); return () => { timers.delete(timer); }; } });
  const taker = (): ChannelHandlers & { heard: string[] } => { const heard: string[] = []; return { heard, onMessage: (data) => { heard.push(typeof data === "string" ? data : "bytes"); }, onClose: () => { heard.push("end"); } }; };
  return {
    spares, opened, taker, states: () => opened.map(({ state }) => state),
    pass: (ms: number) => { now += ms; for (const timer of [...timers]) if (timer.due <= now) { timers.delete(timer); timer.run(); } },
  };
}

it("opens two at a request, hands each to one later request, and tells that one what comes on it", async () => {
  const { spares, opened, taker } = world();
  expect(opened).toHaveLength(0);
  expect(spares.take(taker())).toBeNull();
  expect(opened).toHaveLength(2);
  opened[0]!.settle(); opened[1]!.settle();
  await opened[1]!.landed;
  const [first, second] = [taker(), taker()];
  expect([spares.take(first)?.nr, spares.take(second)?.nr]).toEqual([0, 1]);
  opened[1]!.handlers.onMessage("answer"); opened[1]!.handlers.onClose();
  expect([first.heard, second.heard]).toEqual([[], ["answer", "end"]]);
  // those opened in their place are still on their way
  expect(spares.take(taker())).toBeNull();
  expect(opened).toHaveLength(4);
});

it("hands out none that ended, nor one the bridge spoke on, though it said so with its greeting", async () => {
  const { spares, opened, taker, states } = world();
  spares.take(taker());
  opened[0]!.settle(); opened[0]!.handlers.onMessage("unasked");
  opened[1]!.settle();
  await opened[1]!.landed;
  opened[1]!.handlers.onClose();
  expect(spares.take(taker())).toBeNull();
  expect(states()).toEqual(["closed", "closed", "opening", "opening"]);
});

it("lets go of what no request took in time, opened or not, and of all of it once stopped, and opens none unasked", async () => {
  const { spares, opened, taker, pass, states } = world();
  spares.take(taker());
  opened[0]!.settle();
  await opened[0]!.landed;
  pass(SPARE_MS - 1);
  expect(states()).toEqual(["open", "opening"]);
  pass(1);
  expect(states()).toEqual(["closed", "cancelled"]);
  spares.take(taker());
  opened[2]!.settle();
  opened[3]!.fail();
  await opened[3]!.landed;
  expect(states().slice(2)).toEqual(["open", "closed"]);
  spares.stop();
  expect(spares.take(taker())).toBeNull();
  expect(states().slice(2)).toEqual(["closed", "closed"]);
});
