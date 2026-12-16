import { describe, expect, it } from "bun:test";
import type { AgentStatus, HerdrPane, SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import machines from "../../site/demo/fixtures/machines.json";
import { activityOrder, isSeenDone, liveSeqs, newSeqMemory, shownStatus, stateSeqs } from "./sidebarOrder.ts";
import { DEFAULT_SETTINGS } from "./settings-model.ts";
import { sanitizeSettings } from "./settings-sanitize.ts";
import { agentRoster, oldestFirst, replyOrder } from "./agentRoster.ts";
import { advanceStateStamps, reportedSince, stateLooks, stateSince, type SeenStamps } from "./agentStateSince.ts";
import { knownStatus } from "./status.ts";
import { snapshotAfterStatus } from "../../../../packages/protocol/pane-status.ts";
import { telemetrySettingsSnapshot } from "./settings.ts";

const template = machines.machines[0]!.snapshot!;
const pane = (id: string, agent_status: AgentStatus, finish_id?: number): HerdrPane =>
  ({ ...template.panes[0]!, pane_id: id, agent_status, ...(finish_id === undefined ? {} : { finish_id }) });
const snap = (statuses: Record<string, AgentStatus>, seqs: Record<string, number>): SessionSnapshot => ({
  ...template,
  panes: Object.entries(statuses).map(([id, status]) => pane(id, status)),
  agents: Object.entries(seqs).map(([pane_id, state_change_seq]) => ({ ...template.agents[0]!, pane_id, state_change_seq })),
});

describe("activity counters, independent of opened finishes", () => {
  it("dates only a verified state and never an unknown or malformed report", () => {
    const reported = { ...pane("p", "idle"), agent: "codex", core_status_time: { state: "idle", status_ms: 100 } };
    expect(reportedSince(reported, "idle")).toBe(100);
    expect(reportedSince({ ...reported, agent_status: "paused" }, "idle")).toBeNull();
    expect(reportedSince({ ...reported, core_status_time: { state: "paused", status_ms: 100 } }, "idle")).toBeNull();
    expect(reportedSince({ ...reported, core_status_time: { state: "idle", status_ms: -1 } }, "idle")).toBeNull();
    const paused = shownStatus({ ...reported, agent_status: "paused" }, null);
    expect(paused).toBe("paused");
    expect(knownStatus(paused)).toBe("unknown");
  });

  it("does not date an idle interval back to when a report first went missing", () => {
    const machine: Machine = { id: "local", name: "Local", kind: "local", enabled: true, state: "connected", error: null,
      snapshot: snap({ p: "working" }, { p: 5 }) };
    let seen: SeenStamps = { stamps: {}, last: new Map() };
    const date = (status: AgentStatus, at: number) => {
      seen = advanceStateStamps(seen, stateLooks([machine], () => status), at);
      return stateSince(seen.stamps, "local", "p", machine.snapshot!.panes[0]!.terminal_id, "idle");
    };
    expect(date("working", 1)).toBeNull();
    expect(date("idle", 5)).toBe(5);
    expect(date("unknown", 10)).toBeNull();
    expect(date("paused", 15)).toBeNull();
    expect(date("idle", 20)).toBe(20);
  });

  it("keeps a state's age through a missing report but never lends it to a reopened conversation", () => {
    const snapshot = snap({ p: "working" }, { p: 5 });
    const machine: Machine = { id: "local", name: "Local", kind: "local", enabled: true, state: "connected", error: null, snapshot };
    const row = snapshot.panes[0]!;
    row.agent = "codex";
    const session = { agent: "codex", kind: "id", value: "thread", source: "hook", selection: "first-visit" };
    let seen: SeenStamps = { stamps: {}, last: new Map() };
    const look = (at: number) => {
      seen = advanceStateStamps(seen, stateLooks([machine], () => row.agent_status), at);
      return stateSince(seen.stamps, "local", "p", row.terminal_id, "idle");
    };
    row.agent_session = session;
    expect(look(1)).toBeNull();
    row.agent_status = "idle";
    expect(look(10)).toBe(10);
    expect(JSON.stringify(seen.stamps)).not.toContain("first-visit");
    row.agent_session = null;
    expect(look(20)).toBe(10);
    row.agent_session = { ...session, selection: "next-visit" };
    expect(look(30)).toBeNull();
    expect(look(40)).toBeNull();
  });

  it("uses a Copilot sample for the badge without replacing an approval, background wait or unread finish", () => {
    const show = (raw: AgentStatus, busy: boolean, waiting?: true) =>
      shownStatus({ ...pane("p", raw), copilot_processing: busy, ...(waiting ? { background_wait: waiting } : {}) }, null);
    expect(show("idle", true)).toBe("working");
    expect(show("working", false)).toBe("idle");
    expect(show("done", false)).toBe("done");
    expect(show("blocked", true)).toBe("blocked");
    expect(show("idle", true, true)).toBe("waiting");
  });
  it("shows new Copilot work from a status event before the next roster snapshot", () => {
    const idle = { ...pane("p", "idle"), agent: "copilot", copilot_processing: false };
    const current = { ...template, panes: [idle] };
    expect(shownStatus(idle, null)).toBe("idle");
    const updated = snapshotAfterStatus(current, { type: "pane-status", pane_id: "p", agent_status: "working" });
    expect(shownStatus(updated.panes[0]!, null)).toBe("working");
  });
  it("shows verified work after the preceding Copilot finish was read, but preserves an unread finish", () => {
    const finished = { ...pane("p", "done", 2), copilot_processing: true };
    expect(shownStatus(finished, { p: 1 })).toBe("done");
    expect(shownStatus(finished, { p: 2 })).toBe("working");
    expect(shownStatus({ ...finished, copilot_processing: false }, { p: 2 })).toBe("idle");
  });
  it("ignores absent, nonnumeric and nonfinite counters", () => {
    const snapshot = snap({}, { valid: 7, text: 1, missing: 1, infinite: Infinity, nan: NaN });
    Object.assign(snapshot.agents[1]!, { state_change_seq: "9" });
    delete snapshot.agents[2]!.state_change_seq;
    expect([...stateSeqs(snapshot)]).toEqual([["valid", 7]]);
  });

  it("accepts a null snapshot", () => { expect([...stateSeqs(null)]).toEqual([]); });

  it("keeps rows without counters at the end in their supplied order", () => {
    const rows = [pane("missing-a", "done"), pane("dated", "done"), pane("missing-b", "working")];
    expect(activityOrder(rows, (p) => p, new Map([["dated", 0]])).map((p) => p.pane_id)).toEqual(["dated", "missing-a", "missing-b"]);
  });

  it("drops stand-ins when herdr's real counter arrives without another status change", () => {
    const memory = newSeqMemory();
    liveSeqs(snap({ a: "working" }, { a: 1 }), memory);
    liveSeqs(snap({ a: "done" }, { a: 1 }), memory);
    expect(memory.bumped.size).toBe(1);
    expect([...liveSeqs(snap({ a: "done" }, { a: 2 }), memory)]).toEqual([["a", 2]]);
    expect(memory.bumped.size).toBe(0);
  });

  it("drops real counters and bumps on an empty roster, so a returning pane is not falsely recent", () => {
    const memory = newSeqMemory();
    liveSeqs(snap({ a: "working" }, { a: 10 }), memory);
    liveSeqs(snap({ a: "done" }, { a: 10 }), memory);
    liveSeqs(snap({}, {}), memory);
    expect(memory.real.size).toBe(0);
    expect(memory.bumped.size).toBe(0);
    const returned = snap({ a: "working", b: "done" }, { a: 10, b: 20 });
    const seqs = liveSeqs(returned, memory);
    expect(activityOrder(returned.panes, (p) => p, seqs).map((p) => p.pane_id)).toEqual(["b", "a"]);
  });

  it("reads agent counters and dates pushed changes until herdr catches up", () => {
    const memory = newSeqMemory();
    expect([...stateSeqs(snap({ a: "working", b: "done" }, { a: 5, b: 9 }))]).toEqual([["a", 5], ["b", 9]]);
    liveSeqs(snap({ a: "idle", b: "done" }, { a: 5, b: 9 }), memory);
    const working = liveSeqs(snap({ a: "working", b: "done" }, { a: 5, b: 9 }), memory);
    const done = liveSeqs(snap({ a: "done", b: "done" }, { a: 5, b: 9 }), memory);
    expect(working.get("a")).toBeGreaterThan(9);
    expect(done.get("a")!).toBeGreaterThan(working.get("a")!);
    expect(liveSeqs(snap({ a: "done", b: "done" }, { a: 11, b: 9 }), memory).get("a")).toBe(11);
  });

  it("keeps herdr's order when a snapshot brings new counters with changed statuses", () => {
    const memory = newSeqMemory();
    liveSeqs(snap({ a: "working", b: "working" }, { a: 5, b: 6 }), memory);
    expect([...liveSeqs(snap({ a: "done", b: "done" }, { a: 21, b: 20 }), memory)]).toEqual([["a", 21], ["b", 20]]);
  });

  it("does not date first sightings or panes without counters", () => {
    const memory = newSeqMemory();
    liveSeqs(snap({ a: "idle", shell: "unknown" }, { a: 5 }), memory);
    expect([...liveSeqs(snap({ a: "idle", shell: "working", c: "done" }, { a: 5, c: 7 }), memory)]).toEqual([["a", 5], ["c", 7]]);
  });

  it("ranks blocked first, then raw recency, with stable ties", () => {
    const panes = [pane("old", "done", 1), pane("working", "working"), pane("blocked", "blocked"), pane("new", "done", 1), pane("tie", "idle")];
    const seqs = new Map([["old", 20], ["working", 10], ["blocked", 1], ["new", 30], ["tie", 30]]);
    expect(activityOrder(panes, (p) => p, seqs).map((p) => p.pane_id)).toEqual(["blocked", "new", "tie", "old", "working"]);
    expect(activityOrder(panes, (p) => p, new Map([...seqs, ["working", 60]])).map((p) => p.pane_id).slice(0, 2)).toEqual(["blocked", "working"]);
  });

  it("drops pre-restart stand-ins for an older bridge with no finish epoch", () => {
    const memory = newSeqMemory();
    liveSeqs(snap({ a: "idle", b: "done", c: "idle" }, { a: 50, b: 49, c: 48 }), memory);
    liveSeqs(snap({ a: "working", b: "done", c: "idle" }, { a: 50, b: 49, c: 48 }), memory);
    liveSeqs(snap({ a: "working", b: "done", c: "idle" }, { a: 2, b: 3, c: 1 }), memory);
    const latest = snap({ a: "working", b: "done", c: "working" }, { a: 2, b: 3, c: 9 });
    const seqs = liveSeqs(latest, memory);
    expect(activityOrder(latest.panes, (pane) => pane, seqs).map((pane) => pane.pane_id)).toEqual(["c", "b", "a"]);
    expect(memory.bumped.size).toBe(0);
  });
});

describe("opened finish identity", () => {
  it("accepts stale lower finish ids within the epoch, never future or absent ids", () => {
    expect(isSeenDone(pane("a", "done", 2), { a: 2 })).toBe(true);
    expect(isSeenDone(pane("a", "done", 1), { a: 2 })).toBe(true);
    for (const id of [undefined, 0, 3]) expect(isSeenDone(pane("a", "done", id), { a: 2 })).toBe(false);
    expect(isSeenDone(pane("a", "done", 2), {})).toBe(false);
  });

  it("never draws working, blocked, or question as ready and keeps background-wait precedence", () => {
    for (const status of ["working", "blocked", "question"] as const) {
      expect(shownStatus(pane("a", status, 2), { a: 2 })).toBe(status);
    }
    expect(shownStatus({ ...pane("a", "done", 2), background_wait: true }, { a: 2 })).toBe("waiting");
    expect(shownStatus({ ...pane("a", "blocked", 2), background_wait: true }, { a: 2 })).toBe("blocked");
    expect(shownStatus(pane("a", "done", 2), { a: 2 })).toBe("idle");
  });
});

it("defaults to Waiting first, keeps a saved Workspaces or Activity order, and accepts only known settings", () => {
  expect(DEFAULT_SETTINGS.agentOrder).toBe("waiting");
  expect(sanitizeSettings({ agentOrder: "workspace" })).toMatchObject({ agentOrder: "workspace" });
  expect(sanitizeSettings({ agentOrder: "activity" })).toMatchObject({ agentOrder: "activity" });
  expect(sanitizeSettings({ agentOrder: "recent" })).toMatchObject({ agentOrder: "waiting" });
});

it("runs Activity the other way with a blocked agent still first and the rows with no change yet still last", () => {
  const panes = [pane("old", "idle"), pane("new", "idle"), pane("none", "idle"), pane("blocked", "blocked")];
  const seqs = new Map([["old", 1], ["new", 9], ["blocked", 5]]);
  expect(activityOrder(panes, (p) => p, seqs).map((p) => p.pane_id)).toEqual(["blocked", "new", "old", "none"]);
  expect(oldestFirst(panes, (p) => p, seqs).map((p) => p.pane_id)).toEqual(["blocked", "old", "new", "none"]);
});

it("keeps the header's sort Agents order's own and A to Z until chosen, and accepts only a known one", () => {
  expect(DEFAULT_SETTINGS.agentSort).toEqual({ by: "order", reverse: false });
  expect(sanitizeSettings({ agentSort: { by: "name", reverse: true } }).agentSort).toEqual({ by: "name", reverse: true });
  expect(sanitizeSettings({ agentSort: { by: "size", reverse: "yes" } }).agentSort).toEqual({ by: "order", reverse: false });
  expect(sanitizeSettings({ agentSort: "name" }).agentSort).toEqual({ by: "order", reverse: false });
});

describe("local 25: Last reply", () => {
  const replied = (id: string, at?: number, extra: Partial<HerdrPane> = {}): HerdrPane => ({ ...pane(id, "idle"), ...(at === undefined ? {} : { replied_at: at }), ...extra });
  const pc = (id: string, panes: HerdrPane[]): Machine => ({ ...machines.machines[0]!, id, snapshot: { ...template, panes, agents: panes.map((one) => ({ ...template.agents[0]!, pane_id: one.pane_id })) } }) as unknown as Machine;
  const order = (rows: ReturnType<typeof agentRoster>) => [...rows.pinned, ...rows.rest].map(({ machine, entry }) => `${machine.id}:${entry.pane.pane_id}`);

  it("orders the agents by their last answer across PCs, the latest first or the oldest, the ones never seen answering last", () => {
    const all = [pc("a", [replied("p1", 100), replied("p2"), replied("p3", 300)]), pc("b", [replied("p1", 200), replied("p2", 50)])];
    const options = { byActivity: false, byReply: true, seqs: () => new Map<string, number>(), pinned: [] as string[] };
    expect(order(agentRoster(all, options))).toEqual(["a:p3", "b:p1", "a:p1", "b:p2", "a:p2"]);
    expect(order(agentRoster(all, { ...options, reverse: true }))).toEqual(["b:p2", "a:p1", "b:p1", "a:p3", "a:p2"]);
    // pinned rows stand first as pinned; a blocked agent is not lifted, as Activity does, past a later answer
    expect(order(agentRoster(all, { ...options, pinned: ["a:p1"] }))).toEqual(["a:p1", "a:p3", "b:p1", "b:p2", "a:p2"]);
    const asking = [pc("a", [replied("p1", 100, { agent_status: "blocked" }), replied("p2", 300)])];
    expect(order(agentRoster(asking, options))).toEqual(["a:p2", "a:p1"]);
  });

  it("keeps a helper right under its agent, its answer lifting both, and ties and the undated in the order given", () => {
    const rows = [pc("a", [replied("lead", 100), replied("other", 200), replied("helper", 300, { parent_pane_id: "lead" })])];
    expect(order(agentRoster(rows, { byActivity: false, byReply: true, seqs: () => new Map(), pinned: [] }))).toEqual(["a:lead", "a:helper", "a:other"]);
    const resting = (row: { id: string; at?: number }) => ({ working: false, startedAt: undefined, repliedAt: row.at });
    expect(replyOrder([{ id: "x", at: 5 }, { id: "y" }, { id: "z", at: 5 }, { id: "w" }], resting).map((row) => row.id)).toEqual(["x", "z", "y", "w"]);
  });

  it("puts the agents at work first, by when each started, and the rest by their last answer, either way", () => {
    const options = { byActivity: false, byReply: true, seqs: () => new Map<string, number>(), pinned: [] as string[] };
    const working = (id: string, started: number | undefined, at?: number, extra: Partial<HerdrPane> = {}) =>
      replied(id, at, { agent_status: "working", ...(started === undefined ? {} : { changed_at: started }), ...extra });
    // two at work (the later start first), one never seen answering among them; the rest by answer, the undated last
    const all = [pc("a", [replied("answered", 900), working("early", 100, 950), replied("never"), working("late", 300), replied("older", 500)]),
      pc("b", [working("undated", undefined, 990)])];
    expect(order(agentRoster(all, options))).toEqual(["a:late", "a:early", "b:undated", "a:answered", "a:older", "a:never"]);
    // Oldest first turns each group, the agents at work still first
    expect(order(agentRoster(all, { ...options, reverse: true }))).toEqual(["a:early", "a:late", "b:undated", "a:older", "a:answered", "a:never"]);
    // pinned rows stand first whatever they do; background tasks alone, a question or a wait are no work
    expect(order(agentRoster(all, { ...options, pinned: ["a:older"] }))).toEqual(["a:older", "a:late", "a:early", "b:undated", "a:answered", "a:never"]);
    const waiting = [pc("a", [replied("tasks", 100, { background_tasks: 3 }), replied("asks", 200, { agent_status: "blocked", changed_at: 999 }), replied("latest", 300)])];
    expect(order(agentRoster(waiting, options))).toEqual(["a:latest", "a:asks", "a:tasks"]);
  });

  it("moves an agent as its work starts, ends, stops and resumes, and keeps one at work on top while it answers on", () => {
    const options = { byActivity: false, byReply: true, seqs: () => new Map<string, number>(), pinned: [] as string[] };
    let panes: HerdrPane[] = [pane("x", "idle"), pane("y", "idle"), pane("z", "idle")].map((one, index) => ({ ...one, replied_at: 100 * (index + 1) }));
    const step = (id: string, status: AgentStatus, at: number | undefined, repliedAt?: number) => {
      const shown = snapshotAfterStatus({ ...template, panes }, { type: "pane-status", pane_id: id, agent_status: status, ...(at === undefined ? {} : { changed_at: at }), ...(repliedAt === undefined ? {} : { replied_at: repliedAt }) });
      panes = shown.panes;
      return order(agentRoster([pc("a", panes)], options));
    };
    expect(order(agentRoster([pc("a", panes)], options))).toEqual(["a:z", "a:y", "a:x"]);
    // x starts: at once on top; y starts after it: above x
    expect(step("x", "working", 1_000, 100)).toEqual(["a:x", "a:z", "a:y"]);
    expect(step("y", "working", 1_100, 200)).toEqual(["a:y", "a:x", "a:z"]);
    // x answers (a background task's end wakes it at once, so it stays at work): the frame changes no status, so it
    // names no change time, and x keeps its place among the agents at work
    expect(step("x", "working", undefined, 1_050)).toEqual(["a:y", "a:x", "a:z"]);
    // y ends: by its answer, below the one at work; x is stopped (Esc): by its last answer
    expect(step("y", "done", 1_200, 1_190)).toEqual(["a:x", "a:y", "a:z"]);
    expect(step("x", "idle", 1_300, 1_050)).toEqual(["a:y", "a:x", "a:z"]);
    // z resumes: at once on top
    expect(step("z", "working", 1_400, 300)).toEqual(["a:z", "a:y", "a:x"]);
  });

  it("is a known order, reported to telemetry as Activity, and a status frame carries the answer's time", () => {
    expect(sanitizeSettings({ agentOrder: "reply" })).toMatchObject({ agentOrder: "reply" });
    expect(telemetrySettingsSnapshot({ ...DEFAULT_SETTINGS, agentOrder: "reply" }).agentOrder).toBe("activity");
    const current = { ...template, panes: [pane("p", "working")] };
    const done = snapshotAfterStatus(current, { type: "pane-status", pane_id: "p", agent_status: "done", changed_at: 2_000, replied_at: 2_000 });
    expect(done.panes[0]).toMatchObject({ changed_at: 2_000, replied_at: 2_000 });
    expect(snapshotAfterStatus(done, { type: "pane-status", pane_id: "p", agent_status: "working", changed_at: 3_000 }).panes[0]).toMatchObject({ changed_at: 3_000, replied_at: 2_000 });
  });
});
