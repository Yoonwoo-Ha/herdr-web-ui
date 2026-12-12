import { expect, test } from "bun:test";
import { fc } from "../../../../../packages/protocol/property.test-helpers.ts";
import type { LeaseClientFrame, LeaseServerFrame } from "../../../../../packages/protocol/typing-lease.ts";
import type { Writer } from "../../../../host/terminal/input-ledger.ts";
import { TypingLeases } from "../../../../host/terminal/typing-lease.ts";
import { fakePage, LEASE_PANE, leaseRig, patchCells, predictHarness, PROMPT, readline, RUN, type Drawn, type PredictHarness } from "./predict.test-support.ts";
import { SessionLeases } from "./typingLease.ts";

/**
 * The browser and the PC that owns the pane, on one manual clock, with the link between them as two queues delivered
 * when the script says. The PC is the real write gate (apps/host/terminal/typing-lease.ts): this page's keys go into
 * the pty at once, another writer's bytes only once the gate lets them past (its holder acked, gave the lease back, or
 * its permission surely ran out). No output carries a stamp: the lease alone has to keep a guess off the screen.
 */
type Up = { kind: "key"; data: string } | { kind: "lease"; frame: LeaseClientFrame };
type Down = { kind: "output"; bytes: string } | { kind: "lease"; frame: LeaseServerFrame };

const ME = "me";
const OTHER: Writer = { kind: "ovis", source: "http" };

type Action =
  | { kind: "key"; key: string }
  | { kind: "up"; items: number }
  | { kind: "down"; items: number }
  | { kind: "frame" }
  | { kind: "wait"; ms: number }
  | { kind: "foreign"; key: string }
  | { kind: "suspend" }
  /** an IME composition starts or ends (the screen closed to guesses), or the terminal loses or takes the focus */
  | { kind: "compose" }
  | { kind: "focus" };

const actions: fc.Arbitrary<Action[]> = fc.array(fc.oneof(
  { weight: 6, arbitrary: fc.constantFrom("a", "b", "x", " ", "\x7f", "\x1b[D", "\x1b[C", "\r").map((key): Action => ({ kind: "key", key })) },
  { weight: 4, arbitrary: fc.integer({ min: 1, max: 4 }).map((items): Action => ({ kind: "up", items })) },
  { weight: 4, arbitrary: fc.integer({ min: 1, max: 4 }).map((items): Action => ({ kind: "down", items })) },
  { weight: 5, arbitrary: fc.constant<Action>({ kind: "frame" }) },
  { weight: 3, arbitrary: fc.integer({ min: 1, max: 900 }).map((ms): Action => ({ kind: "wait", ms })) },
  // an echo slower than the idle window, a pause at a prompt
  { weight: 1, arbitrary: fc.integer({ min: 1_000, max: 4_000 }).map((ms): Action => ({ kind: "wait", ms })) },
  { weight: 1, arbitrary: fc.constant<Action>({ kind: "compose" }) },
  { weight: 1, arbitrary: fc.constant<Action>({ kind: "focus" }) },
  { weight: 1, arbitrary: fc.constantFrom("q", "\r", "\x7f", "\x03").map((key): Action => ({ kind: "foreign", key })) },
  { weight: 1, arbitrary: fc.constant<Action>({ kind: "suspend" }) },
), { maxLength: 90 });

const take = <T,>(queue: T[], items: number): T[] => queue.splice(0, items);

const K = (key: string): Action => ({ kind: "key", key });
const U = (items: number): Action => ({ kind: "up", items });
const D = (items: number): Action => ({ kind: "down", items });
const W = (ms: number): Action => ({ kind: "wait", ms });
const F: Action = { kind: "frame" };

/** a prompt; "l" asks for the lease (that line given up); the grant; Enter to a new prompt; "s" confirmed there; "x" drawn */
const LEASED_LINE: Action[] = [K("\r"), U(1), D(1), K("l"), U(2), D(2), K("\r"), U(1), D(1), K("s"), U(1), D(1), F, K("x"), F];

/** what a run sent and let past, read once its script ran (before the link drains) */
interface Played { readonly sent: readonly LeaseClientFrame[]; readonly foreignPassed: number; readonly held: boolean }

async function play(script: Action[], seen: (drawn: Drawn) => void = () => {}, ran: (played: Played) => void = () => {}): Promise<void> {
  const h: PredictHarness = await predictHarness({ cols: 40, rows: 6, mode: "always" });
  const clock = h.clock;
  const gate = new TypingLeases({
    now: () => clock.now(),
    after: (ms, run) => { const timer = clock.timers.setTimeout(run, ms); return () => clock.timers.clearTimeout(timer); },
  });
  const pty = readline();
  const up: Up[] = [];
  const down: Down[] = [];
  const page = fakePage();
  let leaseFrames: (frame: LeaseServerFrame) => void = () => {};
  /** every lease frame the page sent, and the requests among them sent while a composition was open (from a key, a
   *  timer, a grant or a frame alike): there must be none */
  const sent: LeaseClientFrame[] = [];
  let composingAsks = 0;
  let foreignPassed = 0;
  const leases = new SessionLeases({
    send: (frame) => {
      if (frame.type === "lease-request" && h.state.closed) composingAsks++;
      sent.push(frame);
      up.push({ kind: "lease", frame });
      return true;
    },
    listen: (onFrame) => { leaseFrames = onFrame; return () => {}; },
  }, clock.timers, page);
  const detach = leases.attach({ pane: () => LEASE_PANE, lose: (then) => h.predictor.lose(then) });
  h.state.lease = leases.lease(LEASE_PANE);
  const tell = (frame: LeaseServerFrame): void => { down.push({ kind: "lease", frame }); };
  /** the highest grant the PC gave before another writer's bytes last went in: until a later one reaches the page, no
   *  guess may be on its screen */
  let exposedBelow: number | null = null;
  let lastGrant = 0;
  const serve = (item: Up): void => {
    if (item.kind === "key") { down.push({ kind: "output", bytes: pty.key(item.data) }); return; }
    const frame = item.frame;
    switch (frame.type) {
      case "lease-request": gate.request(LEASE_PANE, ME, (told) => { if (told.type === "lease-grant") lastGrant = Math.max(lastGrant, told.seq); tell(told); }, frame.id); break;
      case "lease-ack": gate.ack(LEASE_PANE, ME, frame.seq); break;
      case "lease-release": gate.release(LEASE_PANE, ME, frame.seq); break;
      case "lease-leave": gate.retire(LEASE_PANE, ME, frame.seq); break;
    }
  };
  const receive = (item: Down): void => {
    if (item.kind === "output") { h.server(item.bytes); return; }
    if (item.frame.type === "lease-grant" && exposedBelow !== null && item.frame.seq > exposedBelow) exposedBelow = null;
    leaseFrames(item.frame);
  };
  const frame = (): Drawn => {
    const drawn = h.frame();
    seen(drawn);
    if (exposedBelow !== null) expect({ cells: patchCells(drawn.patch), cursor: drawn.patch.cursor }).toEqual({ cells: [], cursor: null });
    return drawn;
  };
  try {
    for (const action of script) {
      switch (action.kind) {
        case "key": up.push({ kind: "key", data: action.key }); h.type(action.key, true); break;
        case "up": for (const item of take(up, action.items)) serve(item); break;
        case "down": for (const item of take(down, action.items)) receive(item); break;
        case "frame": frame(); break;
        case "wait": clock.advance(action.ms); break;
        case "foreign": void gate.admit(LEASE_PANE, OTHER).then((pass) => {
          exposedBelow = lastGrant;
          foreignPassed++;
          down.push({ kind: "output", bytes: pty.key(action.key) });
          pass.leave();
        }); break;
        case "suspend":
          page.hide();
          page.document.visibilityState = "visible";
          break;
        case "compose": h.state.closed = !h.state.closed; break;
        case "focus": h.state.focused = !h.state.focused; break;
      }
      // a write the gate let past goes on in the next microtask
      await Promise.resolve();
    }
    expect(composingAsks).toBe(0);
    ran({ sent: [...sent], foreignPassed, held: h.state.lease!.held() });
    // the link drains and every bound passes: what is drawn is the pane's screen
    for (let round = 0; round < 8; round++) {
      while (up.length > 0 || down.length > 0) {
        for (const item of take(up, up.length)) serve(item);
        for (const item of take(down, down.length)) receive(item);
      }
      frame();
      clock.advance(2_000);
      await Promise.resolve();
    }
    const last = frame();
    expect({ rows: last.rows, cursor: last.cursor, patch: patchCells(last.patch) }).toEqual({ rows: h.screen(), cursor: h.vt.screenCursor(), patch: [] });
  } finally {
    detach();
    h.dispose();
  }
}

test("with the lease, no frame draws a guess once another writer's bytes went into the pty, and the screen converges to the pane's", async () => {
  await fc.assert(fc.asyncProperty(actions, (script) => play(script)), { numRuns: 200 });
});

test("the same, every run starting from a confirmed line under the lease", async () => {
  const drawn: Drawn[] = [];
  await play(LEASED_LINE, (frame) => drawn.push(frame));
  // the prefix's own second frame: what follows drains the link and lets every bound pass
  expect(patchCells(drawn[1]!.patch)).toEqual(["2:3:x"]);
  await fc.assert(fc.asyncProperty(actions, (script) => play([...LEASED_LINE, ...script])), { numRuns: 200 });
});

test("an Enter echoed later than the idle window, then a pause at the new prompt: its first key is guessed under the lease kept meanwhile", async () => {
  const drawn: Drawn[] = [];
  // the link answers every half second through the pause; the key after it is the prompt's first
  const pause = Array.from({ length: 6 }, (): Action[] => [W(500), U(1), D(1)]).flat();
  const script = [...LEASED_LINE, U(1), D(1), K("\r"), U(1), W(1_200), U(1), D(2), F, ...pause, K("s"), U(1), D(1), F, K("y"), F];
  await play(script, (frame) => drawn.push(frame));
  const last = script.filter((action) => action.kind === "frame").length - 1;
  expect(patchCells(drawn[last]!.patch).map((cell) => cell.split(":")[2])).toEqual(["y"]);
});

test("a renewal answered after the lease ran out and was given back grants nothing (the review's delayed renewal)", async () => {
  await play([
    K("\r"), U(1), D(1), K("l"), U(2), D(2), W(700), K("l"), U(1), D(1),
    W(700), K("\r"), U(2), W(100), U(1), D(2), K("s"), U(1), D(1), F,
    { kind: "foreign", key: "q" }, K("x"), F,
  ]);
});

test("a late first grant returned as stale never lets a later request's renewal of that seq grant (round 2: after an idle)", async () => {
  // request A goes with "l" and its grant waits on the link; the key's echo is drawn and the lease goes back unused once
  // the echo it waited for could no longer come in time, so the next "l" asks anew (B), and A's grant, coming after it,
  // is returned while B is out
  const runs: Played[] = [];
  await play([
    K("\r"), U(1), D(1), K("l"), U(2), D(1), F, W(1_500),
    K("l"), U(2), D(1), U(1), D(2),
    K("\r"), U(1), D(1), K("s"), U(1), D(1), F,
    { kind: "foreign", key: "q" }, K("x"), F,
  ], () => {}, (run) => { runs.push(run); });
  const { sent, foreignPassed } = runs[0]!;
  const [a, b] = sent.flatMap((frame) => (frame.type === "lease-request" ? [frame.id] : []));
  const returned = sent.findIndex((frame) => frame.type === "lease-release");
  const asked = sent.findIndex((frame) => frame.type === "lease-request" && frame.id === b);
  expect([a !== undefined && b !== undefined && a !== b, 0 <= asked && asked < returned, sent[returned], foreignPassed])
    .toEqual([true, true, { type: "lease-release", pane_id: LEASE_PANE, seq: 1 }, 1]);
});

test("the same with the retry a request gets after 1500 ms unanswered, during continuous typing", async () => {
  await play([
    K("\r"), U(1), D(1), K("l"), U(2),
    W(400), K("l"), U(1), W(400), K("l"), U(1), W(400), K("l"), U(1), W(300), K("l"), U(2),
    D(2), U(1), D(5),
    K("\r"), U(1), D(1), K("s"), U(1), D(1), F,
    { kind: "foreign", key: "q" }, K("x"), F,
  ]);
});

test("the interleavings reach the cases that matter: a guess drawn, a revoke acked, a foreign write let past on the bound", async () => {
  const seen = { drawn: false, acked: false, bound: false };
  // a fixed script for each: the property above must not pass for want of them
  const h = await predictHarness({ cols: 40, rows: 6, mode: "always" });
  try {
    const clock = h.clock;
    const gate = new TypingLeases({ now: () => clock.now(), after: (ms, run) => { const timer = clock.timers.setTimeout(run, ms); return () => clock.timers.clearTimeout(timer); } });
    const rig = leaseRig(h);
    const { lease, sent } = rig;
    const request = (): void => {
      const asked = sent.at(-1);
      if (asked?.type !== "lease-request") throw new Error("no request");
      gate.request(LEASE_PANE, ME, (told) => rig.receive(told), asked.id);
    };
    h.server(PROMPT);
    h.type("l");
    request();
    h.server("l");
    h.type("\r");
    h.server(`${RUN}${PROMPT}`);
    h.type("s");
    h.frame();
    h.server("s");
    h.type("x");
    seen.drawn = patchCells(h.frame().patch).length > 0;
    let passed = false;
    void gate.admit(LEASE_PANE, OTHER).then((pass) => { passed = true; pass.leave(); });
    await Promise.resolve();
    expect(passed).toBe(false);
    h.frame();
    const ack = sent.at(-1);
    if (ack?.type === "lease-ack") { gate.ack(LEASE_PANE, ME, ack.seq); seen.acked = true; }
    await Promise.resolve();
    expect(passed).toBe(true);

    // a holder that never draws again (its page throttled): the write goes once the bound passed, never before
    h.type("y");
    request();
    let late = false;
    void gate.admit(LEASE_PANE, OTHER).then((pass) => { late = true; pass.leave(); });
    clock.advance(1_749);
    await Promise.resolve();
    expect(late).toBe(false);
    clock.advance(1);
    await Promise.resolve();
    seen.bound = late && !lease.held();
  } finally {
    h.dispose();
  }
  expect(seen).toEqual({ drawn: true, acked: true, bound: true });
});
