import { expect, it } from "bun:test";
import type { MyPc } from "../account/myPcs.ts";
import { pcRow, sameMachine, type PcRowFacts, type PcRowWord } from "./pcRow.ts";

it("says Checking for a newly joined PC until its first relay finding", () => {
  const pc = { listed: true, joined: true, last_seen_at: null } as const;
  expect(pcRow({ pc }).word).toBe("checking");
  expect(pcRow({ pc, probe: { kind: "checking" } }).word).toBe("checking");
  expect(pcRow({ pc, probe: { kind: "answered", route: "relay", rttMs: 8 } }).word).toBe("on");
  expect(pcRow({ pc, probe: { kind: "offline", reason: "pc" } }).word).toBe("off");
  expect(pcRow({ pc: { ...pc, last_seen_at: "2026-12-01" } }).word).toBe("seen");
  expect(pcRow({ pc, unread: true }).word).toBe("unknown");
});

it("draws no running check and offers Check again for a newly joined PC while no check of it is under way", () => {
  const pc = { listed: true, joined: true, last_seen_at: null } as const;
  // the sweep skipped it (budget, a refused relay, no shared locks): nothing runs, so the person can start one
  const idle = pcRow({ pc, canRecheck: true });
  expect([idle.word, idle.dot, idle.actions.recheck]).toEqual(["checking", undefined, true]);
  const running = pcRow({ pc, canRecheck: true, probe: { kind: "checking" } });
  expect([running.word, running.dot, running.actions.recheck]).toEqual(["checking", "checking", false]);
  // the account's own pending check of a PC is under way: its row keeps the running dot and no button
  const asking = pcRow({ accountCheck: { state: undefined, adding: false }, canRecheck: true });
  expect([asking.word, asking.dot, asking.actions.recheck]).toEqual(["checking", "checking", false]);
  // an account check that could not be made (an older PC's server) says nothing, so nothing of it runs either
  const unanswerable = pcRow({ pc, accountCheck: { state: "unreachable", adding: false }, canRecheck: true });
  expect([unanswerable.word, unanswerable.dot, unanswerable.actions.recheck]).toEqual(["checking", undefined, true]);
});

it("words a route as its PC, keeping the route's own finding as its detail and nothing for a route that knows nothing yet", () => {
  const pc = { listed: true, joined: true, last_seen_at: null } as const;
  const machine = pcRow({ pc, probe: { kind: "answered", route: "relay", rttMs: 8 } });
  const routes = {
    off: pcRow({ pc, probe: { kind: "offline", reason: "pc" } }),
    checking: pcRow({ pc }),
    seen: pcRow({ pc: { ...pc, last_seen_at: "2026-12-01" } }),
    unknown: pcRow({ pc, unread: true }),
  };
  expect(Object.values(routes).map((route) => route.word)).toEqual(["off", "checking", "seen", "unknown"]);
  expect(Object.values(routes).map((route) => { const row = sameMachine(route, machine); return [row.word, row.dot, row.route]; }))
    .toEqual([["on", "ready", "off"], ["on", "ready", undefined], ["on", "ready", undefined], ["on", "ready", undefined]]);
});

it("says what the account check found of a newly joined PC only while this page has no finding of its own", () => {
  const pc = { listed: true, joined: true, last_seen_at: null } as const;
  const ready = pcRow({ pc, accountAnswer: "ready", canRecheck: true });
  expect([ready.word, ready.dot, ready.actions.recheck]).toEqual(["on", "ready", false]);
  expect(pcRow({ pc, accountAnswer: "offline" }).word).toBe("off");
  // a check of its own just started still knows nothing: the answer stands
  expect(pcRow({ pc, accountAnswer: "ready", probe: { kind: "checking" } }).word).toBe("on");
  // this page's own finding is the row's word
  expect(pcRow({ pc, accountAnswer: "ready", probe: { kind: "offline", reason: "pc" } }).word).toBe("off");
  // the account calls it off (missed mailbox pulls): an older ready answer never turns that On
  expect(pcRow({ pc: { ...pc, offline: true }, accountAnswer: "ready" })).toMatchObject({ word: "off", dot: "offline" });
});

it("lets every stronger fact of a row outrank the account check's answer", () => {
  const pc = { listed: true, joined: true, last_seen_at: null } as const;
  const resting = { resting: true, errorState: false, state: "disconnected" as const, away: null, update: false };
  const trying = { ...resting, resting: false, state: "reconnecting" as const };
  const cases: { name: string; facts: PcRowFacts; word: PcRowWord }[] = [
    { name: "account off", facts: { pc: { ...pc, offline: true } }, word: "off" },
    { name: "kept failed open", facts: { pc, failure: "pc-unresponsive" as const }, word: "failed" },
    { name: "removed", facts: { pc, removed: true }, word: "removed" },
    { name: "pairing refused", facts: { pc, session: { ...trying, state: "error" as const, errorState: true, pairingRefused: true } }, word: "pairing-refused" },
    { name: "account key hand-off", facts: { pc, session: { ...trying, state: "error" as const, errorState: true, pairingRefused: true }, accountFallback: true }, word: "reconnecting" },
    { name: "session away", facts: { pc, session: { ...trying, away: "off" as const } }, word: "off" },
    { name: "outdated", facts: { pc: { ...pc, outdated: true } }, word: "update" },
    { name: "saved pairing outdated", facts: { pc, savedOutdated: true }, word: "update" },
  ];
  for (const { name, facts, word } of cases) expect([name, pcRow({ ...facts, accountAnswer: "ready" }).word]).toEqual([name, word]);
});

it("keeps the live finding while rechecking a newly listed PC", () => {
  const pc = {
    server_id: "desk", name: "Desk", paired: false, offline: true, outdated: false,
    linked: false, listed: true, joined: true, accountOpen: true, last_seen_at: "2026-12-01",
    added_at: null, join: { relay: "wss://relay.example", server_public_key: "key" },
  } satisfies MyPc;
  const row = pcRow({ pc, probe: { kind: "checking", previous: { kind: "answered", route: "lan", rttMs: 8 } },
    here: { keyed: true } });
  expect(row.word).toBe("on");
  expect(row.dot).toBe("ready");
  expect(row.answer?.route).toBe("lan");
  expect(row.checking).toBe(true);
  expect(row.open).toMatchObject({ open: true, target: { server_id: pc.server_id } });
});

it("never presents a removed or outdated PC as online even with a recent answer", () => {
  const probe = { kind: "answered", route: "relay", rttMs: 10 } as const;
  expect(pcRow({ probe, removed: true, pc: { outdated: true } }).word).toBe("removed");
  expect(pcRow({ probe, pc: { outdated: true } }).word).toBe("update");
  expect(pcRow({ pc: { outdated: true, offline: true } })).toMatchObject({ word: "update", off: true });
});

it("prefers this pairing's version and check to its older directory row", () => {
  const pc = { outdated: true };
  const probe = { kind: "answered", route: "lan", rttMs: 8 } as const;
  expect(pcRow({ pc, savedOutdated: false, probe }).word).toBe("on");
  expect(pcRow({ pc, savedOutdated: true, probe }).word).toBe("update");
  expect(pcRow({ pc, savedOutdated: false, probe: { kind: "offline", reason: "relay" } }).word).toBe("update");
});

it("keeps a paired PC this device saw too old on Update though a check answers, while no newer pairing observation says otherwise", () => {
  const pc = { paired: true, outdated: true };
  const probe = { kind: "answered", route: "lan", rttMs: 8 } as const;
  expect(pcRow({ pc, probe })).toMatchObject({ word: "update", dot: "needs-you", off: false });
  expect(pcRow({ pc, probe: { kind: "offline", reason: "pc" } }).word).toBe("update");
  expect(pcRow({ pc, savedOutdated: false, probe }).word).toBe("on");
});

it("says Off with Check again for a session still trying once a check found no PC, never for a session that is up", () => {
  const off = { kind: "offline", reason: "pc", at: 1 } as const;
  const session = (state: "connected" | "connecting" | "reconnecting" | "disconnected" | "error") => ({ resting: false, errorState: state === "error", state, away: null, update: false });
  for (const state of ["connecting", "reconnecting", "disconnected", "error"] as const) {
    expect(pcRow({ session: session(state), probe: off, canRecheck: true })).toMatchObject({ word: "off", off: true, actions: { recheck: true } });
  }
  expect(pcRow({ session: session("connected"), probe: off, canRecheck: true })).toMatchObject({ word: "on", actions: { recheck: false } });
  // a check that failed on this device's own way says nothing of the PC: the session goes on saying it is trying
  expect(pcRow({ session: session("reconnecting"), probe: { kind: "offline", reason: "relay", at: 1 }, canRecheck: true }).word).toBe("reconnecting");
});

it("offers Check again on a session in error only where the page can check or reopen it", () => {
  const error = { resting: false, errorState: true, state: "error" as const, away: null, update: false };
  expect(pcRow({ session: error, canRecheck: true })).toMatchObject({ word: "failed", actions: { recheck: false } });
  expect(pcRow({ session: error, canRecheck: true, retrySession: true })).toMatchObject({ word: "failed", actions: { recheck: true } });
  expect(pcRow({ session: error, canRecheck: false, retrySession: true }).actions.recheck).toBe(false);
  expect(pcRow({ session: { ...error, errorState: false, state: "connected" }, canRecheck: true, retrySession: true }).actions.recheck).toBe(false);
});

it("shows reconnection instead of a failed pairing while the account takes over", () => {
  const facts = {
    session: { resting: false, errorState: true, state: "error" as const, away: null, update: false },
    accountFallback: true,
    canRecheck: true,
    retrySession: true,
  };
  expect(pcRow(facts)).toMatchObject({ word: "reconnecting", actions: { recheck: false } });
  expect(pcRow({ ...facts, accountFallback: false })).toMatchObject({ word: "failed", actions: { recheck: true } });
  expect(pcRow({ ...facts, removed: true }).word).toBe("removed");
  expect(pcRow({ ...facts, probe: { kind: "offline", reason: "pc" } }).word).toBe("off");
  const unreachable = { ...facts.session, errorState: false, state: "reconnecting" as const, away: "unreachable" as const };
  expect(pcRow({ ...facts, session: unreachable }).word).toBe("failed");
});

it("words a folded tree's PC as its check found it, and as a link row with no check before one answers", () => {
  const resting = { resting: true, errorState: false, state: "disconnected" as const, away: null, update: false };
  expect(pcRow({ session: resting, probe: { kind: "answered", route: "relay", rttMs: 9 } }).word).toBe("on");
  expect(pcRow({ session: resting, probe: { kind: "offline", reason: "pc", at: 1 } }).word).toBe("off");
  // before any check: the word a link row with no check says, checking while one runs; never a session word
  expect(pcRow({ session: resting }).word).toBe("unknown");
  expect(pcRow({ session: resting, probe: { kind: "checking" } }).word).toBe("checking");
  // on the hosted page (a tree it can reopen), before any check: no Check again, the page's own check comes by itself;
  // once a check found it off, or could not reach it, Check again as on its link row
  expect(pcRow({ session: resting, canRecheck: true, retrySession: true }).actions.recheck).toBe(false);
  expect(pcRow({ session: resting, canRecheck: true, retrySession: true, probe: { kind: "offline", reason: "pc", at: 1 } }).actions.recheck).toBe(true);
  expect(pcRow({ session: resting, canRecheck: true, retrySession: true, probe: { kind: "offline", reason: "relay", at: 1 } })).toMatchObject({ word: "failed", actions: { recheck: true } });
  // a session ended by hand (not resting) still says Disconnected whatever a check found
  expect(pcRow({ session: { ...resting, resting: false }, probe: { kind: "answered", route: "relay", rttMs: 9 } }).word).toBe("disconnected");
});

it("shows an open failure, a current answer or an update without a new-PC hold", () => {
  const facts = { probe: { kind: "answered", route: "lan", rttMs: 8 }, canAdd: true } as const;
  expect(pcRow({ ...facts, failure: "pc-unresponsive" })).toMatchObject({ word: "failed", actions: { add: false } });
  expect(pcRow({ ...facts, pc: { paired: true } }).word).toBe("on");
  expect(pcRow({ ...facts, pc: { outdated: true } }).word).toBe("update");
});
