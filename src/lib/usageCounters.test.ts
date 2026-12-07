import { expect, test } from "bun:test";
import { LOCAL_MACHINE } from "../../shared/machines.ts";
import type { TelemetryCountsChange, TelemetryStatus } from "../../shared/telemetry.ts";
import { createUsageCounters } from "./usageCounters.ts";

const day = "2026-10-07";
const allowed: TelemetryStatus = {
  enabled: true,
  blocked_by_env: false,
  notice_seen: true,
  counts_generation: 3,
  next: null,
  active: {
    event: "active", day, install_id: "0b5f3c2e-8a51-4c47-9d0e-3f6a2b1c9e84",
    version: "0.5.5", os: "linux", arch: "x64", install_method: "source",
    runtime: "herdr", harnesses: [],
    usage: { surfaces: [], ingress: [], prompt_answers: 0, alerts_delivered: 0, alerts_opened: 0 },
  },
};

function counterWithStatus(status: TelemetryStatus) {
  const sent: TelemetryCountsChange[] = [];
  const counters = createUsageCounters({
    on: true,
    status: () => Promise.resolve(status),
    send: (batch) => { sent.push(batch); return Promise.resolve(null); },
    narrow: () => false,
    now: () => Date.parse(day),
    setTimer: () => () => {},
  });
  counters.heard(status);
  return { counters, sent };
}

test.each([
  ["the telemetry switch is off", { ...allowed, enabled: false }],
  ["the server is blocked by its environment", { ...allowed, blocked_by_env: true }],
  ["the notice has not been seen", { ...allowed, notice_seen: false }],
] as const)("sends no PC open way when %s", (_reason, status) => {
  const { counters, sent } = counterWithStatus(status);
  counters.countOpenWay("account_key", LOCAL_MACHINE);
  counters.flush(false);
  expect(sent).toEqual([]);
});

/** A counter whose server has not answered yet: its status is told by the test (`heard`), as the page's first ask would. */
function counterNotHeardYet() {
  const sent: TelemetryCountsChange[] = [];
  const counters = createUsageCounters({
    on: true,
    status: () => new Promise<TelemetryStatus | null>(() => {}),
    send: (batch) => { sent.push(batch); return Promise.resolve(null); },
    narrow: () => false,
    now: () => Date.parse(day),
    setTimer: () => () => {},
  });
  return { counters, sent };
}

// a PC's page opens the PC before it hears whether that PC counts: the open is kept until it does
test("keeps a PC open made before the server's word and counts it once counting is allowed", () => {
  const { counters, sent } = counterNotHeardYet();
  counters.countOpenWay("saved_fallback", LOCAL_MACHINE);
  counters.heard(allowed);
  counters.flush(false);
  expect(sent).toEqual([{ width: "wide", day, generation: 3, shown: [], add: { open_by_saved_fallback: 1 } }]);
});

test("drops a PC open made before the server's word when that word is that counting is off", () => {
  const { counters, sent } = counterNotHeardYet();
  counters.countOpenWay("account_key", LOCAL_MACHINE);
  counters.heard({ ...allowed, enabled: false });
  counters.heard(allowed);
  counters.flush(false);
  expect(sent).toEqual([]);
});

// a batch lost on its way leaves the page not knowing again; counting turned off and on meanwhile (a new generation)
// means what was held from before is never told
test("drops a PC open held across counting turned off and on, as the rest of what was kept", async () => {
  const sent: TelemetryCountsChange[] = [];
  let failNext = true;
  const counters = createUsageCounters({
    on: true,
    status: () => new Promise<TelemetryStatus | null>(() => {}),
    send: (batch) => {
      if (failNext) { failNext = false; return Promise.reject(Object.assign(new Error("lost"), { status: 502 })); }
      sent.push(batch);
      return Promise.resolve(null);
    },
    narrow: () => false,
    now: () => Date.parse(day),
    setTimer: () => () => {},
  });
  counters.heard(allowed);
  counters.paneUse("chat_send", LOCAL_MACHINE);
  counters.flush(false);
  // the lost batch's answer comes back: the page does not know whether its PC counts any more
  for (let turn = 0; turn < 10; turn++) await Promise.resolve();
  counters.countOpenWay("saved_fallback", LOCAL_MACHINE);
  counters.heard({ ...allowed, counts_generation: 4 });
  counters.flush(false);
  expect(sent).toEqual([]);
});

test("batches one count per PC open on the counted PC and none for a different PC", () => {
  const { counters, sent } = counterWithStatus(allowed);
  counters.countOpenWay("account_key", LOCAL_MACHINE);
  counters.countOpenWay("saved_pairing", LOCAL_MACHINE);
  counters.countOpenWay("saved_fallback", LOCAL_MACHINE);
  counters.countOpenWay("saved_fallback", LOCAL_MACHINE);
  counters.countOpenWay("join", LOCAL_MACHINE);
  counters.countOpenWay("join", "other-pc");
  counters.flush(false);

  expect(sent).toEqual([{
    width: "wide", day, generation: 3, shown: [],
    add: { open_by_account_key: 1, open_by_saved_pairing: 1, open_by_saved_fallback: 2, open_by_join: 1 },
  }]);
});
