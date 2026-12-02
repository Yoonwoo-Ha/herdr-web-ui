import { describe, expect, it } from "bun:test";
import { ACK_WAIT_MS, DIRECT, LiveViewer, RELAY, TOO_LARGE_IN_A_ROW, type LiveClock, type LiveLimits, type LiveSource } from "./live.ts";

/** a clock the test moves by hand */
function handClock() {
  let now = 0;
  const timers = new Map<number, { at: number; run: () => void }>();
  let next = 1;
  const clock: LiveClock = {
    now: () => now,
    setTimeout: (run, ms) => { const id = next++; timers.set(id, { at: now + ms, run }); return id; },
    clearTimeout: (id) => { timers.delete(id as number); },
  };
  const advance = (ms: number) => {
    const until = now + ms;
    for (;;) {
      const due = [...timers].filter(([, timer]) => timer.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      timers.delete(due[0]);
      now = due[1].at;
      due[1].run();
    }
    now = until;
  };
  return { clock, advance };
}

function watch(limits: LiveLimits, joined: "none" | "busy" | null = null, shrinks = true, latest: Uint8Array | null = null) {
  const { clock, advance } = handClock();
  const sent: (string | number)[] = [];
  const told = { ready: 0, smaller: 0, left: 0, closed: null as string | null };
  const source: LiveSource = { ready: () => { told.ready += 1; }, smaller: () => { told.smaller += 1; return shrinks; }, latest: () => latest, leave: () => { told.left += 1; } };
  const socket = { buffered: 0 };
  const viewer = new LiveViewer("T1", limits, () => joined ?? source, clock);
  viewer.open({ send: (message) => { sent.push(typeof message === "string" ? message : message.length); }, close: (_code, reason) => { told.closed = reason ?? ""; }, getBufferedAmount: () => socket.buffered });
  // the first word says whether the viewer acks
  expect(sent.shift()).toBe(JSON.stringify({ type: "hello", ack: limits.ack }));
  const ack = () => viewer.message(JSON.stringify({ type: "ack" }));
  return { viewer, sent, told, advance, ack, socket };
}

const picture = (bytes: number) => new Uint8Array(bytes);

describe("a live viewer of a server browser's tab", () => {
  it("sends the newest picture once the one before was taken, never faster than its pace", () => {
    const { viewer, sent, told, advance, ack } = watch({ ...DIRECT, fps: 2 });
    viewer.offer(picture(100));
    viewer.offer(picture(200));
    expect(sent).toEqual([100]);
    viewer.offer(picture(300));
    ack();
    // taken, the browser may draw again; the newest kept picture waits out the 2 a second pace
    expect(told.ready).toBe(1);
    expect(sent).toEqual([100]);
    advance(500);
    expect(sent).toEqual([100, 300]);
  });

  it("paces a viewer through the relay at 5 a second while a person holds the tab, and at 2 once it is given back", () => {
    const { viewer, sent, advance } = watch(RELAY);
    viewer.controlled = true;
    viewer.offer(picture(100));
    viewer.offer(picture(101));
    advance(199);
    expect(sent).toEqual([100]);
    advance(1);
    expect(sent).toEqual([100, 101]);
    viewer.controlled = false;
    viewer.offer(picture(102));
    advance(499);
    expect(sent).toEqual([100, 101]);
    advance(1);
    expect(sent).toEqual([100, 101, 102]);
  });

  it("sends a direct viewer pictures as fast as it takes them, up to its pace", () => {
    const { viewer, sent, advance, ack } = watch(DIRECT);
    for (let at = 0; at < 30; at++) {
      viewer.offer(picture(10 + at));
      ack();
      advance(1000 / 30);
    }
    expect(sent.length).toBeGreaterThanOrEqual(DIRECT.fps - 1);
    expect(sent.length).toBeLessThanOrEqual(DIRECT.fps + 1);
  });

  it("pauses while a picture is not taken, and goes on once it is", () => {
    const { viewer, sent, advance, ack } = watch(DIRECT);
    viewer.offer(picture(1));
    advance(ACK_WAIT_MS);
    expect(sent).toEqual([1, JSON.stringify({ type: "paused", reason: "slow" })]);
    viewer.offer(picture(2));
    ack();
    advance(1000);
    expect(sent.at(-1)).toBe(2);
  });

  it("asks for smaller pictures instead of sending one past the relay's size, and ends once they go no smaller", () => {
    const { viewer, sent, told } = watch(RELAY);
    expect(viewer.offer(picture(RELAY.maxFrameBytes + 1))).toBe(false);
    expect([sent, told.smaller]).toEqual([[], 1]);
    const smallest = watch(RELAY, null, false);
    for (let at = 1; at < TOO_LARGE_IN_A_ROW; at++) smallest.viewer.offer(picture(RELAY.maxFrameBytes + 1));
    expect(smallest.sent).toEqual([]);
    smallest.viewer.offer(picture(RELAY.maxFrameBytes + 1));
    expect(smallest.sent).toEqual([JSON.stringify({ type: "ended", reason: "large" })]);
  });

  it("through the relay takes no acks: the next picture goes once the socket holds none of the one before", () => {
    const { viewer, sent, told, advance, socket } = watch(RELAY);
    viewer.offer(picture(1));
    expect([sent, told.ready]).toEqual([[1], 1]);
    socket.buffered = 1;
    viewer.offer(picture(2));
    advance(3 * 1000 / RELAY.fps);
    expect(sent).toEqual([1]);
    socket.buffered = 0;
    advance(1000 / RELAY.fps);
    expect([sent, told.ready]).toEqual([[1, 2], 2]);
  });

  it("through the relay pauses as slow while the socket holds a picture past the wait, and goes on once it has gone", () => {
    const { viewer, sent, advance, socket } = watch(RELAY);
    viewer.offer(picture(1));
    socket.buffered = 1;
    viewer.offer(picture(2));
    advance(ACK_WAIT_MS);
    expect(sent).toEqual([1, JSON.stringify({ type: "paused", reason: "slow" })]);
    socket.buffered = 0;
    advance(1000 / RELAY.fps);
    expect(sent.at(-1)).toBe(2);
  });

  it("gives a viewer that came late the tab's last picture at once", () => {
    expect(watch(DIRECT, null, true, picture(7)).sent).toEqual([7]);
  });

  it("through the relay pauses after a while without a word from the viewer, and ends after the longest watch", () => {
    const { viewer, sent, told, advance } = watch(RELAY);
    advance(RELAY.idleMs!);
    expect(sent).toEqual([JSON.stringify({ type: "paused", reason: "idle" })]);
    viewer.offer(picture(5));
    expect(sent.length).toBe(1);
    viewer.message(JSON.stringify({ type: "resume" }));
    expect(sent.at(-1)).toBe(5);
    advance(RELAY.maxMs! - RELAY.idleMs!);
    expect(sent.at(-1)).toBe(JSON.stringify({ type: "ended", reason: "time" }));
    expect([told.closed, told.left]).toEqual(["time", 1]);
  });

  it("never pauses or ends a direct viewer for time alone", () => {
    const { sent, told, advance } = watch(DIRECT);
    advance(2 * 60 * 60_000);
    expect(sent).toEqual([]);
    expect(told.closed).toBeNull();
  });

  it("says why there is nothing to watch, and leaves its tab once its socket closes", () => {
    for (const reason of ["none", "busy"] as const) expect(watch(DIRECT, reason).sent).toEqual([JSON.stringify({ type: "ended", reason })]);
    const { viewer, told } = watch(DIRECT);
    viewer.close();
    viewer.close();
    expect(told.left).toBe(1);
  });
});
