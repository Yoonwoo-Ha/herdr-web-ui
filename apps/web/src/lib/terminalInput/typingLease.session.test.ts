import { expect, test } from "bun:test";
import type { LeaseClientFrame, LeaseServerFrame } from "../../../../../packages/protocol/typing-lease.ts";
import { fakePage, manualClock, TYPIST } from "./predict.test-support.ts";
import { SessionLeases } from "./typingLease.ts";

/** one connection's leases, its frames to the PC recorded, frames from the PC and its end (a close, a carrier lost) told by hand */
function session() {
  const clock = manualClock();
  const sent: LeaseClientFrame[] = [];
  let frames: (frame: LeaseServerFrame) => void = () => {};
  let ended: (closed?: boolean) => void = () => {};
  const leases = new SessionLeases({
    send: (frame) => { sent.push(frame); return true; },
    listen: (onFrame, onEnd) => { frames = onFrame; ended = onEnd; return () => { frames = () => {}; ended = () => {}; }; },
  }, clock.timers, fakePage());
  const requests = (pane: string) => sent.flatMap((frame) => (frame.type === "lease-request" && frame.pane_id === pane ? [frame.id] : []));
  return { clock, sent, leases, requests, receive: (frame: LeaseServerFrame) => frames(frame), end: () => ended(), close: () => ended(true) };
}

test("request ids are unique across the connection's panes and across a terminal mounted again", () => {
  const s = session();
  s.leases.lease("a").typing(TYPIST, true);
  s.leases.lease("b").typing(TYPIST, true);
  const first = new SessionLeases({ send: (frame) => { s.sent.push(frame); return true; }, listen: () => () => {} }, s.clock.timers, fakePage());
  first.lease("a").typing(TYPIST, true);
  const ids = [...s.requests("a"), ...s.requests("b")];
  expect(new Set(ids).size).toBe(3);
});

test("a carrier lost (or the socket closed) ends every pane's permission at once, and a request it left unanswered grants nothing", () => {
  const s = session();
  const losses: string[] = [];
  s.leases.attach({ pane: () => "a", lose: (then) => { losses.push("a"); then?.(); } });
  s.leases.lease("a").typing(TYPIST, true);
  const [held] = s.requests("a");
  s.receive({ type: "lease-grant", pane_id: "a", seq: 1, ttl_ms: 1_500, id: held! });
  s.clock.advance(800);
  s.leases.lease("a").typing(TYPIST, true);
  const [, stranded] = s.requests("a");
  s.end();
  expect([s.leases.lease("a").held(), losses]).toEqual([false, ["a"]]);
  // the carrier came back on the same socket: the next key asks anew, and the old answer never grants
  s.leases.lease("a").typing(TYPIST, true);
  expect(s.requests("a").length).toBe(3);
  s.receive({ type: "lease-grant", pane_id: "a", seq: 1, ttl_ms: 1_500, id: stranded! });
  expect(s.leases.lease("a").held()).toBe(false);
});

test("two terminals showing the same pane: a revoke is acked only once both drew their erase, whichever finishes first", () => {
  const s = session();
  const waiting: (() => void)[] = [];
  for (let drawer = 0; drawer < 2; drawer++) s.leases.attach({ pane: () => "a", lose: (then) => { if (then) waiting.push(then); } });
  s.leases.lease("a").typing(TYPIST, true);
  const [id] = s.requests("a");
  s.receive({ type: "lease-grant", pane_id: "a", seq: 6, ttl_ms: 1_500, id: id! });
  s.receive({ type: "lease-revoke", pane_id: "a", seq: 6 });
  const acks = () => s.sent.filter((frame) => frame.type === "lease-ack");
  waiting[1]!();
  expect(acks()).toEqual([]);
  waiting[0]!();
  expect(acks()).toEqual([{ type: "lease-ack", pane_id: "a", seq: 6 }]);
});

test("an erase still pending when the socket closes never sends its release on the next connection, whose server may grant seq 1 again", () => {
  const s = session();
  const waiting: (() => void)[] = [];
  s.leases.attach({ pane: () => "a", lose: (then) => { if (then) waiting.push(then); } });
  s.leases.lease("a").typing(TYPIST, true);
  const [first] = s.requests("a");
  s.receive({ type: "lease-grant", pane_id: "a", seq: 1, ttl_ms: 1_500, id: first! });
  s.leases.lease("a").typing(TYPIST, true);
  s.leases.lease("a").echoed(TYPIST);
  s.clock.advance(1_000);
  expect(waiting.length).toBe(1);
  s.close();
  s.leases.lease("a").typing(TYPIST, true);
  const asked = s.sent.length;
  for (const then of waiting.splice(0)) then();
  expect(s.sent.slice(asked).filter((frame) => frame.type !== "lease-request")).toEqual([]);
  const second = s.requests("a").at(-1)!;
  s.receive({ type: "lease-grant", pane_id: "a", seq: 1, ttl_ms: 1_500, id: second });
  expect(s.leases.lease("a").held()).toBe(true);
});

test("a frame for a pane nobody here asked for is answered as nobody holds it: a grant goes back, a revoke is acked at once", () => {
  const s = session();
  s.receive({ type: "lease-grant", pane_id: "z", seq: 4, ttl_ms: 1_500, id: 999_999 });
  s.receive({ type: "lease-revoke", pane_id: "z", seq: 4 });
  expect(s.sent).toEqual([{ type: "lease-release", pane_id: "z", seq: 4 }, { type: "lease-ack", pane_id: "z", seq: 4 }]);
});
