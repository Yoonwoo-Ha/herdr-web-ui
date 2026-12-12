import { describe, expect, test } from "bun:test";
import type { LeaseClientFrame, LeaseServerFrame } from "../../../../../packages/protocol/typing-lease.ts";
import { PROMPT_HOLD_MS } from "./leaseDemand.ts";
import { fakePage, manualClock, TYPIST } from "./predict.test-support.ts";
import { SessionLeases, type TypingLease } from "./typingLease.ts";

const PANE = "p1";

/**
 * A connection's leases with one terminal drawing the pane it shows, its frames to the PC and its permission losses
 * recorded; `then` of a loss runs only when told. `lease` is the shown pane's.
 */
function rig() {
  const clock = manualClock();
  const page = fakePage();
  const sent: LeaseClientFrame[] = [];
  const losses: ((() => void) | undefined)[] = [];
  let pane = PANE;
  let connected = true;
  let frames: (frame: LeaseServerFrame) => void = () => {};
  const leases = new SessionLeases({
    send: (frame) => { if (connected) sent.push(frame); return connected; },
    listen: (onFrame) => { frames = onFrame; return () => {}; },
  }, clock.timers, page);
  leases.attach({ pane: () => pane, lose: (then) => { losses.push(then); } });
  const requests = (): number[] => sent.flatMap((frame) => (frame.type === "lease-request" && frame.id !== undefined ? [frame.id] : []));
  const lastId = (): number => {
    const last = requests().at(-1);
    if (last === undefined) throw new Error("no lease-request was sent");
    return last;
  };
  return {
    clock, page, sent, losses, lastId, requests,
    get lease(): TypingLease { return leases.lease(pane); },
    setPane: (next: string) => { pane = next; },
    disconnect: () => { connected = false; },
    receive: (frame: LeaseServerFrame) => frames(frame),
    grant: (seq: number, ttl = 1_500, id = lastId()) => frames({ type: "lease-grant", pane_id: PANE, seq, ttl_ms: ttl, id }),
    /** every loss's erase drawn: what each was waiting to send goes */
    erased: () => { for (const then of losses.splice(0)) then?.(); },
  };
}

describe("asking and holding", () => {
  test("the first key asks with an id; the grant answering it holds for its TTL counted from that send, checked at each use", () => {
    const r = rig();
    expect(r.lease.held()).toBe(false);
    r.lease.typing(TYPIST, true);
    expect(r.sent).toEqual([{ type: "lease-request", pane_id: PANE, id: expect.any(Number) }]);
    r.clock.advance(300);
    r.grant(7);
    expect(r.lease.held()).toBe(true);
    // a throttled page's timers have not run: the expiry is still checked where the permission is used
    r.clock.skip(1_199);
    expect(r.lease.held()).toBe(true);
    r.clock.skip(1);
    expect(r.lease.held()).toBe(false);
  });

  test("its expiry, with typing going on and the renewal unanswered, asks for the erase by itself, then gives the lease back once that is drawn", () => {
    const r = rig();
    r.lease.typing(TYPIST, true);
    r.grant(7);
    for (let typed = 0; typed < 3; typed++) {
      r.clock.advance(400);
      r.lease.typing(TYPIST, true);
    }
    r.clock.advance(299);
    expect(r.losses).toEqual([]);
    r.clock.advance(1);
    expect(r.losses.length).toBe(1);
    expect(r.sent.some((frame) => frame.type === "lease-release")).toBe(false);
    r.erased();
    expect(r.sent.at(-1)).toEqual({ type: "lease-release", pane_id: PANE, seq: 7 });
  });

  test("an answer naming another request, or none, grants nothing, goes back, and takes the open request with it: the next key asks after the release", () => {
    const r = rig();
    r.lease.typing(TYPIST, true);
    const id = r.lastId();
    r.receive({ type: "lease-grant", pane_id: PANE, seq: 3, ttl_ms: 1_500, id: id + 1 });
    r.receive({ type: "lease-grant", pane_id: PANE, seq: 4, ttl_ms: 1_500 });
    expect(r.lease.held()).toBe(false);
    expect(r.sent.slice(1)).toEqual([{ type: "lease-release", pane_id: PANE, seq: 3 }, { type: "lease-release", pane_id: PANE, seq: 4 }]);
    // the PC may have renewed seq 3 or 4 for the open request before a release reached it: its answer grants nothing
    r.receive({ type: "lease-grant", pane_id: PANE, seq: 4, ttl_ms: 1_500, id });
    expect(r.lease.held()).toBe(false);
    r.lease.typing(TYPIST, true);
    expect(r.sent.slice(3)).toEqual([{ type: "lease-request", pane_id: PANE, id: expect.any(Number) }]);
    r.grant(5);
    expect(r.lease.held()).toBe(true);
  });

  test("no grant at or below a seq this connection gave back is ever taken, whichever request it answers", () => {
    const r = rig();
    r.lease.typing(TYPIST, true);
    r.grant(4);
    r.lease.echoed(TYPIST);
    r.clock.advance(1_000);
    r.erased();
    r.lease.typing(TYPIST, true);
    r.grant(4);
    expect(r.lease.held()).toBe(false);
    r.lease.typing(TYPIST, true);
    r.grant(7);
    expect(r.lease.held()).toBe(true);
  });

  test("an answer that comes after the request was forgotten (a suspension) grants nothing and goes back", () => {
    const r = rig();
    r.lease.typing(TYPIST, true);
    const id = r.lastId();
    r.page.hide();
    r.grant(9, 1_500, id);
    expect(r.lease.held()).toBe(false);
    expect(r.sent.at(-1)).toEqual({ type: "lease-release", pane_id: PANE, seq: 9 });
  });

  test("renews only once half its time went, one request at a time, and a renewal's time counts from its own send", () => {
    const r = rig();
    r.lease.typing(TYPIST, true);
    r.grant(2);
    r.clock.advance(700);
    r.lease.typing(TYPIST, true);
    expect(r.sent.filter((frame) => frame.type === "lease-request").length).toBe(1);
    r.clock.advance(50);
    r.lease.typing(TYPIST, true);
    r.lease.typing(TYPIST, true);
    expect(new Set(r.requests()).size).toBe(2);
    // the renewal is answered late, at 1400: its 1500 count from 750, so the permission runs to 2250
    r.clock.advance(650);
    r.grant(2);
    r.clock.skip(849);
    expect(r.lease.held()).toBe(true);
    r.clock.skip(1);
    expect(r.lease.held()).toBe(false);
  });

  test("a renewal refused ends the permission at once; so does a lease-end naming the grant", () => {
    const r = rig();
    r.lease.typing(TYPIST, true);
    r.grant(2);
    r.clock.advance(800);
    r.lease.typing(TYPIST, true);
    r.receive({ type: "lease-end", pane_id: PANE, reason: "refused", id: r.lastId() });
    expect([r.lease.held(), r.losses.length]).toEqual([false, 1]);

    const s = rig();
    s.lease.typing(TYPIST, true);
    s.grant(4);
    s.receive({ type: "lease-end", pane_id: PANE, seq: 3, reason: "ended" });
    expect(s.lease.held()).toBe(true);
    s.receive({ type: "lease-end", pane_id: PANE, seq: 4, reason: "ended" });
    expect([s.lease.held(), s.losses.length]).toEqual([false, 1]);
  });

  test("gives the lease back after a pause in typing, only once the erase is drawn", () => {
    const r = rig();
    r.lease.typing(TYPIST, true);
    r.grant(6, 60_000);
    r.clock.advance(500);
    r.lease.typing(TYPIST, true);
    r.lease.echoed(TYPIST);
    r.clock.advance(999);
    expect(r.losses).toEqual([]);
    r.clock.advance(1);
    expect([r.lease.held(), r.losses.length]).toEqual([false, 1]);
    expect(r.sent.some((frame) => frame.type === "lease-release")).toBe(false);
    r.erased();
    expect(r.sent.at(-1)).toEqual({ type: "lease-release", pane_id: PANE, seq: 6 });
  });
});

describe("kept while the pane still needs it: a slow echo, a prompt (step 4)", () => {
  test("a key's echo still due keeps the lease past the idle window, renewed in time with no key; the idle window then counts from the echo", () => {
    const r = rig();
    r.lease.typing(TYPIST, true);
    r.clock.advance(100);
    // asked at 0 and answered at 100: it lasts to 1500, and is renewed at 1500 - max(750, 2 * 100) = 750
    r.grant(3);
    r.clock.advance(650);
    expect(new Set(r.requests()).size).toBe(2);
    r.clock.advance(100);
    r.grant(3);
    // 1200: a second after the key, its echo still due
    r.clock.advance(350);
    expect([r.lease.held(), r.losses, r.sent.some((frame) => frame.type === "lease-release")]).toEqual([true, [], false]);
    r.lease.echoed(TYPIST);
    r.clock.advance(999);
    expect(r.losses).toEqual([]);
    r.clock.advance(1);
    expect([r.lease.held(), r.losses.length]).toEqual([false, 1]);
  });

  test("an echo that never comes keeps it a grant's life after the key at most", () => {
    const r = rig();
    r.lease.typing(TYPIST, true);
    r.grant(3, 60_000);
    r.clock.advance(1_499);
    expect(r.losses).toEqual([]);
    r.clock.advance(1);
    expect([r.lease.held(), r.losses.length]).toEqual([false, 1]);
  });

  test("a renewal leaves two round trips before the grant ends when that comes before half its life: at once, if already past", () => {
    const r = rig();
    r.lease.typing(TYPIST, true);
    r.clock.advance(600);
    // round trip 600: renewed at 1500 - max(750, 1200) = 300, already past
    r.grant(3);
    expect(new Set(r.requests()).size).toBe(2);
    // the renewal asked at 600, answered at 900: it lasts to 2100, and the round trip is now 600 * 7/8 + 300/8 = 562.5, so
    // it is renewed at 2100 - 1125 = 975, not at half its life (1350)
    r.clock.advance(300);
    r.grant(3);
    r.clock.advance(74);
    expect(new Set(r.requests()).size).toBe(2);
    r.clock.advance(1);
    expect(new Set(r.requests()).size).toBe(3);
  });

  test("a fresh prompt asks ahead of any key and keeps the lease for PROMPT_HOLD_MS, renewed in time; then it goes back", () => {
    const r = rig();
    r.lease.prompted(TYPIST);
    expect(r.sent).toEqual([{ type: "lease-request", pane_id: PANE, id: expect.any(Number) }]);
    r.grant(4);
    let answered = r.lastId();
    for (let at = 0; at < PROMPT_HOLD_MS - 100; at += 100) {
      r.clock.advance(100);
      if (r.lastId() !== answered) { answered = r.lastId(); r.grant(4); }
      expect(r.lease.held()).toBe(true);
    }
    r.clock.advance(99);
    expect(r.losses).toEqual([]);
    r.clock.advance(1);
    expect([r.lease.held(), r.losses.length]).toEqual([false, 1]);
    r.erased();
    expect(r.sent.at(-1)).toEqual({ type: "lease-release", pane_id: PANE, seq: 4 });
  });

  test("nothing wanted after a revoke: no renewal leaves by itself, and only a key or a prompt asks again", () => {
    const r = rig();
    r.lease.prompted(TYPIST);
    r.grant(4);
    r.receive({ type: "lease-revoke", pane_id: PANE, seq: 4 });
    r.erased();
    const before = r.sent.length;
    r.clock.advance(PROMPT_HOLD_MS);
    expect(r.sent.length).toBe(before);
  });
});

describe("what wants the lease, terminal by terminal (step 4, round 2)", () => {
  /** a terminal whose eligibility the test sets: for its keys (`keys`) and for a prompt's hold (`prompt`) */
  const terminal = () => {
    const can = { keys: true, prompt: true };
    return { can, want: { eligible: (_of: object, prompt: boolean) => (prompt ? can.prompt && can.keys : can.keys) } };
  };

  test("the echo of keys at 0 and 600 is awaited from the latest: the lease goes 1.5 s after the second, not the first", () => {
    const r = rig();
    r.lease.typing(TYPIST, true);
    r.grant(3, 60_000);
    r.clock.advance(600);
    r.lease.typing(TYPIST, true);
    r.clock.advance(1_499);
    expect(r.losses).toEqual([]);
    r.clock.advance(1);
    expect(r.losses.length).toBe(1);
  });

  test("a key that does not ask never makes a want, but is the latest write for one there is", () => {
    const r = rig();
    r.lease.typing(TYPIST, false);
    expect(r.sent).toEqual([]);
    r.lease.typing(TYPIST, true);
    r.grant(3, 60_000);
    r.clock.advance(400);
    r.lease.typing(TYPIST, false);
    expect(new Set(r.requests()).size).toBe(1);
    r.clock.advance(1_499);
    expect(r.losses).toEqual([]);
    r.clock.advance(1);
    expect(r.losses.length).toBe(1);
  });

  test("a prompt's hold is used up by its first key: the lease then goes as a key's would", () => {
    const r = rig();
    r.lease.prompted(TYPIST);
    r.grant(4, 60_000);
    r.clock.advance(100);
    r.lease.typing(TYPIST, true);
    r.lease.echoed(TYPIST);
    r.clock.advance(999);
    expect(r.losses).toEqual([]);
    r.clock.advance(1);
    expect(r.losses.length).toBe(1);
  });

  test("a terminal that stops qualifying while its request is out wants nothing: the grant goes back as it comes, and nothing more is asked", () => {
    const r = rig();
    const a = terminal();
    r.lease.prompted(a.want);
    a.can.keys = false;
    r.grant(4);
    expect([r.lease.held(), r.losses.length]).toEqual([false, 1]);
    r.erased();
    r.clock.advance(PROMPT_HOLD_MS);
    expect([r.sent.at(-1), new Set(r.requests()).size]).toEqual([{ type: "lease-release", pane_id: PANE, seq: 4 }, 1]);
  });

  test("one terminal that stops qualifying leaves another's want as it is: renewals go on for it, and stop once it stops too", () => {
    const r = rig();
    const [a, b] = [terminal(), terminal()];
    r.lease.prompted(a.want);
    r.grant(5);
    r.lease.prompted(b.want);
    a.can.prompt = false;
    r.clock.advance(750);
    expect(new Set(r.requests()).size).toBe(2);
    r.grant(5);
    expect(r.lease.held()).toBe(true);
    b.can.prompt = false;
    r.clock.advance(750);
    expect([new Set(r.requests()).size, r.losses.length]).toEqual([2, 1]);
  });

  test("the clocks parting before a renewal is due: the grant and what wanted it end, and no renewal leaves", () => {
    const r = rig();
    r.lease.prompted(TYPIST);
    r.grant(4);
    r.clock.advance(700);
    r.clock.jump(500);
    r.clock.advance(50);
    expect([new Set(r.requests()).size, r.lease.held(), r.losses.length]).toEqual([1, false, 1]);
    r.erased();
    expect(r.sent.at(-1)).toEqual({ type: "lease-release", pane_id: PANE, seq: 4 });
    r.clock.advance(PROMPT_HOLD_MS);
    expect(new Set(r.requests()).size).toBe(1);
  });

  test("the clocks parting after a renewal left: its answer is not trusted, and the grant it renews ends", () => {
    const r = rig();
    r.lease.prompted(TYPIST);
    r.grant(4);
    r.clock.advance(750);
    expect(new Set(r.requests()).size).toBe(2);
    r.clock.jump(500);
    r.clock.advance(50);
    r.grant(4);
    expect([r.lease.held(), r.losses.length]).toEqual([false, 1]);
  });

  test("an answer that comes once the grant it gives already ran out grants nothing, goes back, and asks nothing more", () => {
    const r = rig();
    r.lease.prompted(TYPIST);
    const id = r.lastId();
    r.clock.advance(1_600);
    const before = r.sent.length;
    r.grant(6, 1_500, id);
    expect([r.lease.held(), r.sent.slice(before)]).toEqual([false, [{ type: "lease-release", pane_id: PANE, seq: 6 }]]);
  });
});

describe("surrendering the permission invalidates what is still asked (round 2)", () => {
  test("a renewal in flight when the lease runs out grants nothing when its answer comes", () => {
    const r = rig();
    r.lease.typing(TYPIST, true);
    r.grant(1);
    r.clock.advance(700);
    r.lease.typing(TYPIST, true);
    r.clock.advance(700);
    r.lease.typing(TYPIST, true);
    const renewal = r.lastId();
    r.clock.advance(100);
    r.erased();
    r.grant(1, 1_500, renewal);
    expect(r.lease.held()).toBe(false);
  });

  test("an initial request unanswered when typing stops grants nothing when its answer comes late", () => {
    const r = rig();
    r.lease.typing(TYPIST, true);
    r.lease.echoed(TYPIST);
    const id = r.lastId();
    r.clock.advance(1_000);
    r.grant(2, 1_500, id);
    expect(r.lease.held()).toBe(false);
  });

  test("a renewal answered while the erase of a lease given back is still pending is not released ahead of the erase", () => {
    const r = rig();
    r.lease.typing(TYPIST, true);
    r.grant(5);
    r.clock.advance(800);
    r.lease.typing(TYPIST, true);
    const renewal = r.lastId();
    r.page.hide();
    r.grant(5, 1_500, renewal);
    expect([r.lease.held(), r.sent.filter((frame) => frame.type === "lease-release")]).toEqual([false, []]);
    r.erased();
    expect(r.sent.filter((frame) => frame.type === "lease-release")).toEqual([{ type: "lease-release", pane_id: PANE, seq: 5 }]);
  });

  test("a new request waits until the lease given back went back: none goes while its erase is pending", () => {
    const r = rig();
    r.lease.typing(TYPIST, true);
    r.grant(5);
    r.page.hide();
    r.page.document.visibilityState = "visible";
    r.lease.typing(TYPIST, true);
    expect(r.sent.filter((frame) => frame.type === "lease-request").length).toBe(1);
    r.erased();
    r.lease.typing(TYPIST, true);
    expect(new Set(r.requests()).size).toBe(2);
  });

  test("a request never answered (its carrier went and came back) is given up once a grant could no longer be timed from it, and a key asks anew", () => {
    const r = rig();
    r.lease.typing(TYPIST, true);
    for (let typed = 0; typed < 3; typed++) {
      r.clock.advance(500);
      r.lease.typing(TYPIST, true);
    }
    expect(new Set(r.requests()).size).toBe(2);
  });
});

describe("revoke", () => {
  test("stops at once, and acks with the grant's seq only once the erase is drawn", () => {
    const r = rig();
    r.lease.typing(TYPIST, true);
    r.grant(8, 60_000);
    r.receive({ type: "lease-revoke", pane_id: PANE, seq: 8 });
    expect(r.lease.held()).toBe(false);
    expect(r.sent.some((frame) => frame.type === "lease-ack")).toBe(false);
    r.erased();
    expect(r.sent.at(-1)).toEqual({ type: "lease-ack", pane_id: PANE, seq: 8 });
    // the grant is gone for good: no renewal of it, and a new key asks anew
    r.lease.typing(TYPIST, true);
    expect([r.sent.at(-1)?.type, new Set(r.requests()).size]).toEqual(["lease-request", 2]);
  });

  test("a revoke for a pane not shown here acks at once: nothing of that pane is drawn", () => {
    const r = rig();
    r.receive({ type: "lease-revoke", pane_id: "p2", seq: 1 });
    expect([r.sent, r.losses]).toEqual([[{ type: "lease-ack", pane_id: "p2", seq: 1 }], []]);
  });
});

describe("what drops the permission at once", () => {
  for (const [name, away] of [
    ["the page hidden", (r: ReturnType<typeof rig>) => r.page.hide()],
    ["the page frozen", (r: ReturnType<typeof rig>) => r.page.freeze()],
    ["the page hidden away (pagehide)", (r: ReturnType<typeof rig>) => r.page.leave()],
    ["the connection closed or replaced", (r: ReturnType<typeof rig>) => r.lease.drop()],
  ] as const) {
    test(`${name}: no grant is assumed to survive, and the open request is forgotten`, () => {
      const r = rig();
      r.lease.typing(TYPIST, true);
      r.grant(5);
      r.clock.advance(800);
      r.lease.typing(TYPIST, true);
      away(r);
      expect([r.lease.held(), r.losses.length]).toEqual([false, 1]);
      r.grant(5, 60_000, 2);
      expect(r.lease.held()).toBe(false);
    });
  }

  test("a page shown again is no drop: only one that hides is", () => {
    const r = rig();
    r.lease.typing(TYPIST, true);
    r.grant(5, 60_000);
    r.page.document.dispatchEvent(new Event("visibilitychange"));
    expect(r.lease.held()).toBe(true);
  });

  test("the elapsed and wall clocks parting (the elapsed one stood still while the page slept) drops it at use", () => {
    const r = rig();
    r.lease.typing(TYPIST, true);
    r.grant(5, 60_000);
    r.clock.jump(5_000);
    expect(r.lease.held()).toBe(false);
    expect(r.losses.length).toBe(1);
  });

  test("a jump between the request's send and its answer leaves the grant untrusted", () => {
    const r = rig();
    r.lease.typing(TYPIST, true);
    r.clock.jump(5_000);
    r.grant(5, 60_000);
    expect(r.lease.held()).toBe(false);
    expect(r.sent.at(-1)).toEqual({ type: "lease-release", pane_id: PANE, seq: 5 });
  });

  test("another pane shown: the grant is not that pane's, its next key asks for its own, and the first pane's goes back at its pause with nothing to erase", () => {
    const r = rig();
    r.lease.typing(TYPIST, true);
    r.grant(5, 60_000);
    r.lease.echoed(TYPIST);
    r.setPane("p2");
    expect(r.lease.held()).toBe(false);
    r.lease.typing(TYPIST, true);
    r.clock.advance(1_000);
    expect(r.sent.slice(1)).toEqual([{ type: "lease-request", pane_id: "p2", id: expect.any(Number) }, { type: "lease-release", pane_id: PANE, seq: 5 }]);
    expect(r.losses).toEqual([]);
  });

  test("with no connection a key asks nothing, and nothing is held", () => {
    const r = rig();
    r.disconnect();
    r.lease.typing(TYPIST, true);
    expect([r.sent, r.lease.held()]).toEqual([[], false]);
  });

  test("dispose (the terminal goes, drawing nothing more) gives the lease back and lets go of the page's events and the timers", () => {
    const r = rig();
    r.lease.typing(TYPIST, true);
    r.grant(5);
    r.lease.dispose();
    expect(r.sent.at(-1)).toEqual({ type: "lease-release", pane_id: PANE, seq: 5 });
    expect(r.clock.pending()).toBe(0);
    r.page.hide();
    expect(r.losses).toEqual([]);
  });
});
