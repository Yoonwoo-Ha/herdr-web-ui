import { describe, expect, it } from "bun:test";
import { PaneWaitList, type HoldOutcome } from "./paneWaitList.ts";
import { RESUME_HOLD_HINT_MS, RESUME_INPUT_WAIT_MS } from "./paneTerminalShared.ts";

interface Item {
  readonly text: string;
  readonly automatic?: boolean;
}

function harness(options: { sendOk?: boolean; gateOpen?: boolean; draftHeld?: boolean } = {}) {
  let now = 1_000;
  let currentPane: string | null = "p1";
  let nextTimerId = 1;
  const timers = new Map<number, { at: number; run: () => void }>();
  const sent: Item[] = [];
  const retained: Item[] = [];
  const starts: number[] = [];
  const ends: HoldOutcome[] = [];
  const hints: boolean[] = [];
  let sendOk = options.sendOk ?? true;
  let gateOpen = options.gateOpen ?? true;
  let draftHeld = options.draftHeld ?? false;

  const list = new PaneWaitList<Item>({
    current: () => currentPane,
    secretNow: () => false,
    draftHeld: () => draftHeld,
    send: (_pane, item) => {
      if (!sendOk) { retained.push(item); return false; }
      sent.push(item);
      return true;
    },
    retain: (_pane, item) => { retained.push(item); },
    gateOpen: () => gateOpen,
    now: () => now,
    setTimer: (run, ms) => {
      const id = nextTimerId++;
      timers.set(id, { at: now + ms, run });
      return () => { timers.delete(id); };
    },
    isUserInput: (item) => item.automatic !== true,
    onHoldStart: (count) => { starts.push(count); },
    onHoldEnd: (outcome) => { ends.push(outcome); },
    onHoldHint: (visible) => { hints.push(visible); },
  });

  const advance = (ms: number): void => {
    const target = now + ms;
    for (;;) {
      let due: [number, { at: number; run: () => void }] | null = null;
      for (const entry of timers) {
        if (entry[1].at <= target && (due === null || entry[1].at < due[1].at)) due = entry;
      }
      if (due === null) break;
      timers.delete(due[0]);
      now = due[1].at;
      due[1].run();
    }
    now = target;
  };

  return {
    list,
    sent,
    retained,
    starts,
    ends,
    hints,
    advance,
    setPane: (pane: string | null) => { currentPane = pane; },
    setSendOk: (ok: boolean) => { sendOk = ok; },
    setGateOpen: (open: boolean) => { gateOpen = open; },
    setDraftHeld: (held: boolean) => { draftHeld = held; },
    now: () => now,
  };
}

describe("PaneWaitList hold diagnostics and hint", () => {
  it("keeps the hint hidden on a fast resume and records hold start and release", () => {
    const h = harness();
    h.list.start("p1");
    expect(h.list.push({ text: "\x1b[D" }, false)).toBe(true);
    expect(h.list.push({ text: "\x1b[D" }, false)).toBe(true);
    expect(h.starts).toEqual([1]);
    expect(h.hints).toEqual([]);

    h.advance(RESUME_HOLD_HINT_MS - 50);
    expect(h.hints).toEqual([]);

    h.list.flush();
    expect(h.sent.map((item) => item.text)).toEqual(["\x1b[D", "\x1b[D"]);
    expect(h.hints).toEqual([]);
    expect(h.ends).toEqual([{ count: 2, waitedMs: RESUME_HOLD_HINT_MS - 50, result: "ok" }]);
  });

  it("shows the holding hint only after the grace delay and clears it immediately on flush", () => {
    const h = harness();
    h.list.start("p1");
    h.list.push({ text: "\x1b[D" }, false);
    h.advance(RESUME_HOLD_HINT_MS - 1);
    expect(h.hints).toEqual([]);

    h.advance(1);
    expect(h.hints).toEqual([true]);

    h.advance(3_000);
    h.list.push({ text: "\x1b[C" }, false);
    expect(h.starts).toEqual([1]);
    expect(h.hints).toEqual([true]);

    h.list.flush();
    expect(h.hints).toEqual([true, false]);
    expect(h.sent.map((item) => item.text)).toEqual(["\x1b[D", "\x1b[C"]);
    expect(h.ends).toEqual([{ count: 2, waitedMs: RESUME_HOLD_HINT_MS + 3_000, result: "ok" }]);
  });

  it("ignores terminal automatic replies so focus reports never trigger a hold hint or trace", () => {
    const h = harness();
    h.list.start("p1");
    expect(h.list.push({ text: "\x1b[I", automatic: true }, false)).toBe(true);
    h.advance(RESUME_HOLD_HINT_MS + 500);
    expect(h.starts).toEqual([]);
    expect(h.hints).toEqual([]);
    h.list.flush();
    expect(h.sent).toEqual([{ text: "\x1b[I", automatic: true }]);
    expect(h.ends).toEqual([]);
  });

  it("clears the hint and records a refused release when the resume wait times out", () => {
    const h = harness();
    h.list.start("p1");
    h.list.push({ text: "a" }, false);
    h.advance(RESUME_HOLD_HINT_MS);
    expect(h.hints).toEqual([true]);

    h.advance(RESUME_INPUT_WAIT_MS - RESUME_HOLD_HINT_MS);
    expect(h.hints).toEqual([true, false]);
    expect(h.retained).toEqual([{ text: "a" }]);
    expect(h.ends).toEqual([{ count: 1, waitedMs: RESUME_INPUT_WAIT_MS, result: "refused" }]);
  });

  it("reports a refused release when flush fails at the send gate or the pane switches", () => {
    const h = harness({ sendOk: false });
    h.list.start("p1");
    h.list.push({ text: "x" }, false);
    h.advance(400);
    h.list.flush();
    expect(h.hints).toEqual([true, false]);
    expect(h.retained).toEqual([{ text: "x" }]);
    expect(h.ends).toEqual([{ count: 1, waitedMs: 400, result: "refused" }]);

    const h2 = harness();
    h2.list.start("p1");
    h2.list.push({ text: "y" }, false);
    h2.advance(300);
    h2.setPane("p2");
    expect(h2.list.take()).toBeNull();
    expect(h2.hints).toEqual([true, false]);
    expect(h2.ends).toEqual([{ count: 1, waitedMs: 300, result: "refused" }]);
  });

  it("shows and clears the hint for provisional relay resumes", () => {
    const h = harness();
    h.list.carrier({ state: "provisional", attempt: 1, deadline: h.now() + 4_000, now: h.now });
    h.list.push({ text: "ls" }, false);
    h.advance(RESUME_HOLD_HINT_MS + 100);
    expect(h.hints).toEqual([true]);

    h.list.carrier({ state: "proven", attempt: 1 });
    expect(h.hints).toEqual([true, false]);
    expect(h.sent).toEqual([{ text: "ls" }]);
    expect(h.ends).toEqual([{ count: 1, waitedMs: RESUME_HOLD_HINT_MS + 100, result: "ok" }]);
  });

  it("measures hold wait and hint delay from the first held key rather than an empty provisional list start", () => {
    let clock = 1_000;
    let currentPane: string | null = "p1";
    let nextTimerId = 1;
    const timers = new Map<number, { at: number; run: () => void }>();
    const sent: Item[] = [];
    const ends: HoldOutcome[] = [];
    const hints: boolean[] = [];
    const list = new PaneWaitList<Item>({
      current: () => currentPane,
      secretNow: () => false,
      draftHeld: () => false,
      send: (_pane, item) => { sent.push(item); return true; },
      retain: () => {},
      gateOpen: () => true,
      // Simulate monotonic sub-millisecond clock ticks between consecutive reads.
      now: () => { clock += 0.01; return clock; },
      setTimer: (run, ms) => {
        const id = nextTimerId++;
        timers.set(id, { at: clock + ms, run });
        return () => { timers.delete(id); };
      },
      isUserInput: (item) => item.automatic !== true,
      onHoldEnd: (outcome) => { ends.push(outcome); },
      onHoldHint: (visible) => { hints.push(visible); },
    });

    list.carrier({ state: "provisional", attempt: 1, deadline: 5_000, now: () => clock });
    clock = 1_400;
    list.push({ text: "x" }, false);
    expect(hints).toEqual([]);

    clock = 1_410;
    list.carrier({ state: "proven", attempt: 1 });
    expect(hints).toEqual([]);
    expect(sent).toEqual([{ text: "x" }]);
    expect(ends).toEqual([{ count: 1, waitedMs: 10, result: "ok" }]);
    currentPane = null;
  });

  it("honors an explicit historical typeahead timestamp for hint delay and wait duration", () => {
    const h = harness();
    // Captured 300ms before the wait list started (past RESUME_HOLD_HINT_MS).
    h.list.start("p1", h.now() - 300);
    h.list.push({ text: "a" }, false);
    expect(h.hints).toEqual([true]);
    h.advance(50);
    h.list.flush();
    expect(h.hints).toEqual([true, false]);
    expect(h.ends).toEqual([{ count: 1, waitedMs: 350, result: "ok" }]);
  });
});
