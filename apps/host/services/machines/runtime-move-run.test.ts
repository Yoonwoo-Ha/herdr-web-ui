import { afterAll, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MovePlan } from "../../../../packages/protocol/runtime-move.ts";
import { runMove, type MoveDestination, type MoveSource } from "./runtime-move-run.ts";
import { planMove, type MoveFacts } from "./runtime-move.ts";
import { herdrSource } from "./runtime-move-service.ts";
import { sessionAwarePane, withAgentSessions, type AgentReaders } from "./runtime-move-agents.ts";
import { journalStatus, readJournal, settleJournal, type MoveJournal } from "./runtime-move-journal.ts";

/** the journal a settle leaves, null for none or one set aside; one a live writer holds fails the test */
const settled = (dir: string, port: number, serving: "herdr" | "herdr-core"): MoveJournal | null => {
  const result = settleJournal(dir, port, serving);
  if (result.kind === "pending" || result.kind === "unreadable") throw new Error(`journal ${result.kind}`);
  return result.kind === "move" ? result.journal : null;
};

const root = mkdtempSync(join(tmpdir(), "ovis-runtime-move-run-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let dirs = 0;
const stateDir = () => mkdtempSync(join(root, `state-${++dirs}-`));
const PORT = 7421;

const plan: MovePlan = {
  ready: true,
  revision: "r1",
  workspaces: [{ workspace_id: "w1", name: "ovis", tabs: [
    { tab_id: "w1:t1", name: "main", root: { split: "right", ratio: 0.6, first: { pane: "a" }, second: { pane: "b" } } },
    { tab_id: "w1:t2", name: "logs", root: { pane: "c" } },
  ] }],
  panes: [
    { pane_id: "a", cwd: "/a", name: "lead", verdict: { kind: "resume", agent: "claude", session_id: "s1", argv: ["claude", "--resume", "s1"], ended: false } },
    { pane_id: "b", cwd: "/b", name: null, verdict: { kind: "shell" } },
    { pane_id: "c", cwd: "/c", name: null, verdict: { kind: "fresh", agent: "codex" } },
  ],
};

interface World { herdr: Map<string, { agent: string | null; status: string; session: string | null; shellInFront: boolean | null }>; core: Set<string>; calls: string[]; sessions: (string | null)[] }

function fakes(options: { turnsBusy?: string; refusesExit?: string; failStart?: string; refuseSwitch?: boolean; notResumed?: string } = {}) {
  const world: World = {
    herdr: new Map([["a", { agent: "claude", status: "idle", session: "s1", shellInFront: false }], ["b", { agent: null, status: "unknown", session: null, shellInFront: true }], ["c", { agent: "codex", status: "idle", session: null, shellInFront: false }]]),
    core: new Set(),
    calls: [],
    sessions: [],
  };
  let next = 0;
  const made = () => { const id = `P${++next}`; world.core.add(id); return id; };
  const source: MoveSource = {
    pane: async (id) => world.herdr.has(id) ? { ...world.herdr.get(id)!, terminal: `term-${id}` } : null,
    holdsPending: () => false,
    inputEmpty: async () => true,
    sendExit: async (id, _agent, session, command) => {
      world.sessions.push(session);
      if (id === options.refusesExit) return "agent_busy";
      world.calls.push(`herdr exit ${id} ${command}`);
      const pane = world.herdr.get(id)!;
      world.herdr.set(id, id === options.turnsBusy ? { ...pane, status: "working" } : { ...pane, agent: null, status: "unknown", shellInFront: true });
      return "sent";
    },
    runsConversation: async (agent, session) => [...world.herdr.values()].some((pane) => pane.agent === agent && pane.session === session),
    start: async (id, argv) => { world.calls.push(`herdr start ${id} ${argv.join(" ")}`); world.herdr.set(id, { agent: argv[0]!, status: "idle", session: null, shellInFront: false }); },
  };
  const destination: MoveDestination = {
    appArranged: async () => false,
    createWorkspace: async (_move, cwd, name) => { const pane = made(); world.calls.push(`core workspace ${name} ${cwd}`); return { workspaceId: "W", tabId: `T-${pane}`, paneId: pane }; },
    createTab: async (_move, _w, cwd, name) => { const pane = made(); world.calls.push(`core tab ${name} ${cwd}`); return { tabId: `T-${pane}`, paneId: pane }; },
    renameTab: async () => undefined,
    split: async (_move, pane, direction, cwd) => { world.calls.push(`core split ${pane} ${direction} ${cwd}`); return made(); },
    setRatio: async () => undefined,
    renamePane: async () => undefined,
    start: async (pane, argv) => {
      if (argv[0] === options.failStart) throw new Error("agent refused");
      world.calls.push(`core start ${pane} ${argv.join(" ")}`);
    },
    confirmResumed: async (pane, session) => { world.calls.push(`core confirm ${pane} ${session}`); return session !== options.notResumed; },
    endMove: async () => { world.calls.push(`core end ${world.core.size}`); world.core.clear(); },
  };
  const switchRuntime = () => { world.calls.push("switch"); return options.refuseSwitch ? "locked" : null; };
  // time moves only when runMove pauses, so each wait reads the pane a fixed number of times
  let clock = 0;
  return { world, source, destination, options: { switchRuntime, exitMs: 1_000, settleMs: 50, pause: async (ms: number) => { clock += ms; }, now: () => clock } };
}

describe("runMove", () => {
  it("ends each idle agent, builds everything on herdr-core, starts the agents there, then switches", async () => {
    const dir = stateDir();
    const { world, source, destination, options } = fakes();
    const journal = await runMove(dir, PORT, "m1", plan, source, destination, options);
    expect(journal.state).toBe("committed");
    expect(world.calls).toEqual([
      "herdr exit a /exit", "herdr exit c /quit",
      "core workspace ovis /a", "core split P1 right /b", "core tab logs /c",
      "core start P1 claude --resume s1", "core confirm P1 s1", "core start P3 codex",
      "switch",
    ]);
    expect(readJournal(dir, PORT)?.state).toBe("committed");
  });

  it("types nothing more into an agent that took the exit as work, and puts every other one back", async () => {
    const dir = stateDir();
    const { world, source, destination, options } = fakes({ turnsBusy: "c" });
    const journal = await runMove(dir, PORT, "m1", plan, source, destination, options);
    expect([journal.state, journal.reason]).toEqual(["rolled_back", "agent_busy"]);
    expect(world.calls).toEqual(["herdr exit a /exit", "herdr exit c /quit", "core end 0", "herdr start a claude --resume s1"]);
    expect(journal.left).toEqual([{ pane_id: "c", agent: "codex", why: "agent_still_there" }]);
  });

  it("counts an agent whose exit was refused as not ended: it is not typed into, not left, and the others go back", async () => {
    const dir = stateDir();
    const { world, source, destination, options } = fakes({ refusesExit: "c" });
    const journal = await runMove(dir, PORT, "m1", plan, source, destination, options);
    expect([journal.state, journal.reason]).toEqual(["rolled_back", "agent_busy"]);
    expect(world.calls).toEqual(["herdr exit a /exit", "core end 0", "herdr start a claude --resume s1"]);
    expect(journal.ended.map((entry) => entry.pane_id)).toEqual(["a"]);
    expect(journal.left).toEqual([]);
    expect(world.herdr.get("c")).toEqual({ agent: "codex", status: "idle", session: null, shellInFront: false });
    expect(world.sessions).toEqual(["s1", null]);
  });

  it("ends everything it started on herdr-core before reopening the agents in herdr", async () => {
    const dir = stateDir();
    const { world, source, destination, options } = fakes({ failStart: "codex" });
    const journal = await runMove(dir, PORT, "m1", plan, source, destination, options);
    expect(journal.state).toBe("rolled_back");
    const end = world.calls.indexOf("core end 3");
    expect(end).toBeGreaterThan(world.calls.indexOf("core start P1 claude --resume s1"));
    expect(world.calls.slice(end + 1)).toEqual(["herdr start a claude --resume s1", "herdr start c codex"]);
    expect(world.core.size).toBe(0);
  });

  it("reports an unverified rollback even when the launch itself succeeded", async () => {
    const { source, destination, options } = fakes({ refuseSwitch: true });
    const journal = await runMove(stateDir(), PORT, "m1", plan, { ...source, confirmRestored: async () => false }, destination, options);
    expect(journal.left).toEqual([{ pane_id: "a", agent: "claude", why: "reopen_unconfirmed" }]);
  });

  it("rolls back when the launcher refuses the switch", async () => {
    const { world, source, destination, options } = fakes({ refuseSwitch: true });
    const journal = await runMove(stateDir(), PORT, "m1", plan, source, destination, options);
    expect([journal.state, journal.reason]).toEqual(["rolled_back", "switch_refused: locked"]);
    expect(world.core.size).toBe(0);
    expect(world.herdr.get("a")?.agent).toBe("claude");
  });
});

describe("runMove, an agent read busy for a moment", () => {
  it("waits for it to settle back and goes on", async () => {
    const { world, source, destination, options } = fakes();
    world.herdr.set("c", { agent: "codex", status: "working", session: null, shellInFront: false });
    let looks = 0;
    const journal = await runMove(stateDir(), PORT, "m1", plan, source, destination, { ...options, pause: async () => { if (++looks === 2) world.herdr.set("c", { agent: "codex", status: "idle", session: null, shellInFront: false }); } });
    expect(journal.state).toBe("committed");
    expect(world.calls).toContain("herdr exit c /quit");
  });

  it("names the pane and the check when it stays busy", async () => {
    const { world, source, destination, options } = fakes();
    world.herdr.set("c", { agent: "codex", status: "working", session: null, shellInFront: false });
    const dir = stateDir();
    const journal = await runMove(dir, PORT, "m1", plan, source, destination, options);
    expect([journal.state, journal.reason, journal.detail]).toEqual(["rolled_back", "agent_busy", "c codex: herdr working"]);
    expect(readJournal(dir, PORT)?.detail).toBe("c codex: herdr working");
  });

  it("aborts immediately when blocked or holding pending input, and aborts if a fresh pane starts a session", async () => {
    const blocked = fakes();
    blocked.world.herdr.set("c", { agent: "codex", status: "blocked", session: null, shellInFront: false });
    let pauses = 0;
    const j1 = await runMove(stateDir(), PORT, "m1", plan, blocked.source, blocked.destination, { ...blocked.options, pause: async () => { pauses++; } });
    expect([j1.state, j1.reason, j1.detail, pauses]).toEqual(["rolled_back", "agent_busy", "c codex: herdr blocked", 0]);

    const started = fakes();
    started.world.herdr.set("c", { agent: "codex", status: "working", session: null, shellInFront: false });
    let looks = 0;
    const j2 = await runMove(stateDir(), PORT, "m1", plan, started.source, started.destination, {
      ...started.options,
      pause: async () => { if (++looks === 1) started.world.herdr.set("c", { agent: "codex", status: "idle", session: "new-s", shellInFront: false }); },
    });
    expect([j2.state, j2.reason]).toEqual(["rolled_back", "plan_changed"]);
  });

  it("never closes a fresh pane naming an existing conversation, even with an old plan", async () => {
    const plannedFresh: MovePlan = {
      ...plan,
      panes: plan.panes.map((pane) => pane.pane_id === "c" ? { ...pane, verdict: { kind: "fresh", agent: "codex", session_id: "unlisted" } } : pane),
    };
    const same = fakes();
    same.world.herdr.set("c", { agent: "codex", status: "idle", session: "unlisted", shellInFront: false });
    const ok = await runMove(stateDir(), PORT, "m1", plannedFresh, same.source, same.destination, same.options);
    expect([ok.state, ok.reason]).toEqual(["rolled_back", "plan_changed"]);
    expect(same.world.sessions).toEqual([]);

    const changed = fakes();
    changed.world.herdr.set("c", { agent: "codex", status: "idle", session: "other", shellInFront: false });
    const aborted = await runMove(stateDir(), PORT, "m2", plannedFresh, changed.source, changed.destination, changed.options);
    expect([aborted.state, aborted.reason]).toEqual(["rolled_back", "plan_changed"]);
  });
});

describe("runMove, a conversation that does not reopen", () => {
  it("does not switch when a started agent is not running its conversation, and puts herdr back", async () => {
    const { world, source, destination, options } = fakes({ notResumed: "s1" });
    const journal = await runMove(stateDir(), PORT, "m1", plan, source, destination, options);
    expect([journal.state, journal.reason]).toEqual(["rolled_back", "resume_unconfirmed"]);
    expect(world.calls).not.toContain("switch");
    expect(world.calls).toContain("herdr start a claude --resume s1");
  });
});

describe("runMove, an agent the person ended", () => {
  it("types nothing into it, reopens it on herdr-core, and leaves it ended on a rollback", async () => {
    const { world, source, destination, options } = fakes({ refuseSwitch: true });
    world.herdr.set("a", { agent: null, status: "unknown", session: "s1", shellInFront: true });
    const ended: MovePlan = { ...plan, panes: plan.panes.map((pane) => pane.pane_id === "a" && pane.verdict.kind === "resume" ? { ...pane, verdict: { ...pane.verdict, ended: true } } : pane) };
    const journal = await runMove(stateDir(), PORT, "m1", ended, source, destination, options);
    expect(world.calls.filter((call) => call.includes(" a ") || call.endsWith(" a"))).toEqual([]);
    expect(world.calls).toContain("core start P1 claude --resume s1");
    expect(journal.state).toBe("rolled_back");
    expect(world.calls.some((call) => call.startsWith("herdr start a"))).toBe(false);
  });
});

describe("runMove, before anything is ended", () => {
  it("types nothing into an agent that took work since the plan, and ends no other", async () => {
    const { world, source, destination, options } = fakes();
    world.herdr.set("a", { agent: "claude", status: "working", session: "s1", shellInFront: false });
    const journal = await runMove(stateDir(), PORT, "m1", plan, source, destination, options);
    expect([journal.state, journal.reason]).toEqual(["rolled_back", "agent_busy"]);
    expect(world.calls.filter((call) => call.startsWith("herdr exit"))).toEqual([]);
  });

  it("ends nothing when the pane now shows another conversation than the one shown", async () => {
    const { world, source, destination, options } = fakes();
    world.herdr.set("a", { agent: "claude", status: "idle", session: "s9", shellInFront: false });
    const journal = await runMove(stateDir(), PORT, "m1", plan, source, destination, options);
    expect([journal.state, journal.reason]).toEqual(["rolled_back", "plan_changed"]);
    expect(world.calls.filter((call) => call.startsWith("herdr exit"))).toEqual([]);
  });

  it("waits for the shell to be in front before it counts an agent as ended", async () => {
    const { world, source, destination, options } = fakes();
    // herdr stops naming the agent while its process still holds the terminal
    source.sendExit = async (id) => { world.calls.push(`herdr exit ${id}`); world.herdr.set(id, { ...world.herdr.get(id)!, agent: null, status: "unknown", shellInFront: false }); return "sent"; };
    const journal = await runMove(stateDir(), PORT, "m1", plan, source, destination, { ...options, exitMs: 50, settleMs: 0 });
    expect([journal.state, journal.reason]).toEqual(["rolled_back", "agent_did_not_exit"]);
    expect(journal.left).toEqual([{ pane_id: "a", agent: "claude", why: "agent_still_there" }]);
    expect(world.calls.some((call) => call.startsWith("core start") || call.startsWith("herdr start"))).toBe(false);
  });

  it("restarts in herdr an agent whose shell comes back while the rollback looks", async () => {
    const { world, source, destination, options } = fakes();
    // herdr drops the agent at once; its shell is back only once the exit wait gave up and the
    // rollback (which ends the herdr-core move first) looks a second time
    let rollingBack = false;
    let rollbackReads = 0;
    source.sendExit = async (id) => { world.calls.push(`herdr exit ${id}`); world.herdr.set(id, { ...world.herdr.get(id)!, agent: null, status: "unknown", shellInFront: false }); return "sent"; };
    const plain = source.pane;
    source.pane = async (id) => { const pane = await plain(id); if (pane && pane.agent === null && rollingBack && ++rollbackReads > 1) pane.shellInFront = true; return pane; };
    const endMove = destination.endMove;
    destination.endMove = async (move) => { rollingBack = true; await endMove(move); };
    const journal = await runMove(stateDir(), PORT, "m1", plan, source, destination, { ...options, exitMs: 30, settleMs: 5_000 });
    expect(journal.reason).toBe("agent_did_not_exit");
    expect(world.calls).toContain("herdr start a claude --resume s1");
  });
});

describe("runMove, the desktop app's import", () => {
  it("builds everything and starts the agents on the core it is given, asks no switch, and commits", async () => {
    const dir = stateDir();
    const { world, source, destination, options } = fakes();
    const { switchRuntime: _switch, ...imports } = options;
    const steps: string[] = [];
    const journal = await runMove(dir, PORT, "i1", plan, source, destination, { ...imports, onStep: (status) => { if (status.state === "moving") steps.push(status.step); } });
    expect([journal.state, journal.reason]).toEqual(["committed", undefined]);
    expect(world.calls).not.toContain("switch");
    expect(world.calls.at(-1)).toBe("core start P3 codex");
    expect(steps).not.toContain("switching");
    expect(readJournal(dir, PORT)?.state).toBe("committed");
    // the server serves that core already: the import is done there, never interrupted
    expect(journalStatus(settled(dir, PORT, "herdr-core"))).toEqual({ state: "done" });
  });

  const shellsOnly: MovePlan = { ...plan, panes: plan.panes.map((pane) => ({ ...pane, verdict: { kind: "shell" } })) };

  it("says what may still run on the destination when its build fails and the move's terminals cannot be ended there", async () => {
    const dir = stateDir();
    const { world, source, destination, options } = fakes();
    const { switchRuntime: _switch, ...imports } = options;
    destination.split = async () => { throw new Error("split failed"); };
    destination.endMove = async () => { throw new Error("terminals still running"); };
    const journal = await runMove(dir, PORT, "i2", shellsOnly, source, destination, imports);
    expect([journal.state, journal.reason]).toEqual(["rolled_back", "failed: split failed"]);
    expect(world.calls).toContain("core workspace ovis /a");
    // no agent was ended in the source, and still the result names what was left on the destination
    expect(journal.ended).toEqual([]);
    expect(journalStatus(journal)).toEqual({ state: "rolled_back", reason: "failed: split failed", left: [], uncleared: true });
  });

  it("acts on no source at all for an import: an agent to end stops the run before anything is built", async () => {
    const dir = stateDir();
    const { world, destination, options } = fakes();
    const { switchRuntime: _switch, ...imports } = options;
    const journal = await runMove(dir, PORT, "i3", plan, null, destination, imports);
    expect([journal.state, journal.reason]).toEqual(["rolled_back", "read_only"]);
    expect(journal.ended).toEqual([]);
    expect(world.calls.filter((call) => call.startsWith("herdr") || call.startsWith("core workspace"))).toEqual([]);
  });
});

describe("settleJournal", () => {
  it("sets a finished move aside once the PC serves herdr again, so another can go", async () => {
    const dir = stateDir();
    const { source, destination, options } = fakes();
    await runMove(dir, PORT, "m1", plan, source, destination, options);
    expect(settled(dir, PORT, "herdr-core")?.state).toBe("done");
    expect(settled(dir, PORT, "herdr")).toBeNull();
    expect(readJournal(dir, PORT)).toBeNull();
  });

  it("counts a move whose switch was asked for as done on the herdr-core it switched to", async () => {
    const dir = stateDir();
    const { source, destination, options } = fakes();
    await runMove(dir, PORT, "m1", plan, source, destination, { ...options, switchRuntime: () => { throw new Error("stopped"); } });
    const journal = readJournal(dir, PORT)!;
    journal.state = "switching";
    await Bun.write(join(dir, `runtime-move-${PORT}.json`), JSON.stringify(journal));
    expect(settled(dir, PORT, "herdr-core")?.state).toBe("done");
  });

  it("never retries a move another server left mid-way, and names the agents it had ended", async () => {
    const dir = stateDir();
    // a server stopped while it built: its journal mid-move, and no live writer holding it
    const ended = [{ pane_id: "a", agent: "claude", argv: ["claude", "--resume", "s1"], session: "s1" }, { pane_id: "c", agent: "codex", argv: ["codex"], session: null }];
    await Bun.write(join(dir, `runtime-move-${PORT}.json`), JSON.stringify({ id: "m1", state: "building", ended, left: [] }));
    const journal = settled(dir, PORT, "herdr");
    expect(journal?.state).toBe("interrupted");
    expect(journal?.left.map((entry) => entry.pane_id)).toEqual(["a", "c"]);
  });

  it("leaves a move its live writer holds as it is, mid-way, and says it is in progress", async () => {
    const dir = stateDir();
    const { source, destination, options } = fakes();
    const building = Promise.withResolvers<void>();
    const go = Promise.withResolvers<void>();
    const held: MoveDestination = { ...destination, createWorkspace: async (...args) => { building.resolve(); await go.promise; return destination.createWorkspace(...args); } };
    const moving = runMove(dir, PORT, "m1", plan, source, held, options);
    try {
      await building.promise;
      expect(settleJournal(dir, PORT, "herdr")).toMatchObject({ kind: "pending", status: { state: "moving", step: "building" } });
      expect(readJournal(dir, PORT)?.state).toBe("building");
    } finally {
      go.resolve();
      await moving;
    }
  });

  it("names every conversation the move started on herdr-core when the server stopped at the switch, one the person had ended in herdr included", async () => {
    const dir = stateDir();
    const { world, source, destination, options } = fakes();
    world.herdr.set("a", { agent: null, status: "unknown", session: "s1", shellInFront: true });
    // the only conversation that moves: one the person ended in herdr before, reopened on herdr-core
    const only: MovePlan = { ...plan, panes: plan.panes.map((pane) => pane.pane_id === "a" && pane.verdict.kind === "resume" ? { ...pane, verdict: { ...pane.verdict, ended: true } } : { ...pane, verdict: { kind: "shell" } }) };
    expect((await runMove(dir, PORT, "m1", only, source, destination, options)).state).toBe("committed");
    // the server the switch started never came up: this PC serves herdr again
    const journal = settled(dir, PORT, "herdr");
    expect(journalStatus(journal)).toEqual({ state: "interrupted", reason: "switch_not_started", left: [{ pane_id: "a", agent: "claude", why: "unchecked" }] });
  });

  it("claims nothing about where an interrupted move's agents are, for an older switching journal and for one already settled", async () => {
    const dir = stateDir();
    const ended = [{ pane_id: "p1", agent: "claude", argv: ["claude", "--resume", "s1"], session: "s1" }];
    // a move an older Ovis left asking to switch, with no record of where it went
    await Bun.write(join(dir, `runtime-move-${PORT}.json`), JSON.stringify({ id: "m1", state: "switching", ended, left: [] }));
    expect(journalStatus(settled(dir, PORT, "herdr"))).toEqual({ state: "interrupted", reason: "switch_not_started", left: [{ pane_id: "p1", agent: "claude", why: "unchecked" }] });
    // moves an older Ovis settled already, each row with a verdict it never checked
    for (const [reason, why] of [["switch_not_started", "running_on_herdr_core"], ["server_stopped", "server_stopped"]] as const) {
      await Bun.write(join(dir, `runtime-move-${PORT}.json`), JSON.stringify({ id: "m1", state: "interrupted", reason, ended, left: [{ pane_id: "p1", agent: "claude", why }] }));
      expect(journalStatus(settled(dir, PORT, "herdr"))).toEqual({ state: "interrupted", reason, left: [{ pane_id: "p1", agent: "claude", why: "unchecked" }] });
    }
  });
});

const resting = { readActivity: async () => "idle" as const, owner: "holder" };

describe("an Agy, planned and moved", () => {
  // herdr's view of one idle Agy pane "c" that names no conversation, and what Ovis reads of its store
  // `at`: the folder and agent herdr names for the pane at each read, which a test may change during a lookup
  const agyMove = (store: () => Promise<{ session: string | null } | null>, fresh: () => Promise<boolean>,
    findResume: MoveFacts["findResume"] = async () => null, at: { cwd: string; agent: string; session?: string } = { cwd: process.cwd(), agent: "agy" }) => {
    const { world, source, destination, options } = fakes();
    world.herdr.set("c", { agent: "agy", status: "idle", session: null, shellInFront: false });
    const readers: AgentReaders = {
      agyStore: async () => { const found = await store(); return found && { ...found, ...resting }; },
      agyFresh: async () => await fresh() ? "unused" : null,
      runsOmo: async () => false,
      omoSessionOf: async () => ({ ...resting, path: null, pending: null }),
    };
    const info = { pane_id: "c", terminal_id: "term-c", workspace_id: "w1", tab_id: "w1:t1", focused: false, cwd: process.cwd(), agent: "agy", agent_status: "idle", agent_session: null, revision: 0 } as const;
    const snapshot = { agents: [], layouts: [], panes: [info], protocol: 1, version: "0.9.5",
      tabs: [{ tab_id: "w1:t1", workspace_id: "w1", label: "1", number: 1, pane_count: 1, focused: false, agent_status: "unknown" }],
      workspaces: [{ workspace_id: "w1", label: "ovis", number: 1, active_tab_id: "w1:t1", focused: false, agent_status: "unknown", pane_count: 1, tab_count: 1 }] } as never;
    const facts: MoveFacts = { findResume, processInfo: async () => undefined, inputEmpty: async () => true, holdsPending: () => false };
    const typed: string[] = [];
    const real = herdrSource(() => false, async () => true, (_pane, task) => Promise.resolve().then(task),
      async (pane, text) => { typed.push(`${pane} ${text}`); world.herdr.set(pane, { agent: null, status: "unknown", session: null, shellInFront: true }); },
      (paneId) => sessionAwarePane(paneId, (async () => ({ ...info, cwd: at.cwd, agent: at.agent, agent_session: at.session ? { source: "herdr:antigravity_cli", agent: "agy", kind: "id", value: at.session } : null })) as never, readers));
    const moved: MoveSource = { ...source, sendExit: real.sendExit };
    return { world, typed, plan: async () => planMove(await withAgentSessions(snapshot, readers), facts), move: (plan: MovePlan) => runMove(stateDir(), PORT, "m1", plan, moved, destination, options) };
  };

  it("moves a new Agy that holds no conversation, ending it and starting it afresh", async () => {
    const { world, typed, plan, move } = agyMove(async () => null, async () => true);
    const planned = await plan();
    expect(planned.panes[0]!.verdict.kind).toBe("fresh");
    const journal = await move(planned);
    expect(journal.state).toBe("committed");
    expect(typed).toEqual(["c /exit"]);
    expect(world.calls.some((call) => call.endsWith(" agy"))).toBe(true);
  });

  it("stops for an Agy whose store could not be read, instead of ending it afresh", async () => {
    const { typed, plan, move } = agyMove(async () => { throw new Error("lock read failed"); }, async () => false);
    const planned = await plan();
    expect(planned.panes[0]!.verdict.kind).toBe("needs_you");
    expect((await move(planned)).reason).toBe("not_ready");
    expect(typed).toEqual([]);
  });

  it("ends no Agy planned with no conversation that holds one by its exit", async () => {
    let held: string | null = null;
    const { typed, plan, move } = agyMove(async () => (held === null ? null : { session: held }), async () => held === null);
    const planned = await plan();
    expect(planned.panes[0]!.verdict.kind).toBe("fresh");
    held = "conv-2";
    const journal = await move(planned);
    expect(journal.reason).toBe("plan_changed");
    expect(journal.ended).toEqual([]);
    expect(typed).toEqual([]);
  });

  describe("whose pane changes while its conversation is looked up at its exit", () => {
    const resumes: MoveFacts["findResume"] = async (agent, id) => [agent, "--conversation", id];

    it("ends no Agy planned with none once its folder changed", async () => {
      const at = { cwd: process.cwd(), agent: "agy" };
      let exiting = false;
      const { typed, plan, move } = agyMove(async () => { if (exiting) at.cwd = "/elsewhere"; return null; }, async () => true, undefined, at);
      const planned = await plan();
      expect(planned.panes[0]!.verdict.kind).toBe("fresh");
      exiting = true;
      const journal = await move(planned);
      expect([journal.reason, journal.ended, typed]).toEqual(["plan_changed", [], []]);
    });

    it("ends no Agy planned to resume once its folder changed", async () => {
      const at = { cwd: process.cwd(), agent: "agy" };
      let exiting = false;
      const { world, typed, plan, move } = agyMove(async () => { if (exiting) at.cwd = "/elsewhere"; return { session: "conv-1" }; }, async () => false, resumes, at);
      const planned = await plan();
      expect(planned.panes[0]!.verdict).toMatchObject({ kind: "resume", session_id: "conv-1" });
      world.herdr.set("c", { agent: "agy", status: "idle", session: "conv-1", shellInFront: false });
      exiting = true;
      const journal = await move(planned);
      expect([journal.reason, journal.ended, typed]).toEqual(["plan_changed", [], []]);
    });

    const agyMoveOf = (store: () => Promise<{ session: string | null } | null>, at: { cwd: string; agent: string; session?: string }) => agyMove(store, async () => false, resumes, at);
    it("ends no Agy planned to resume whose folder changed, though herdr names the planned conversation by then", async () => {
      const at: { cwd: string; agent: string; session?: string } = { cwd: process.cwd(), agent: "agy" };
      let exiting = false;
      const { world, typed, plan, move } = agyMoveOf(async () => { if (exiting) { at.cwd = "/elsewhere"; at.session = "conv-1"; } return { session: "conv-1" }; }, at);
      const planned = await plan();
      expect(planned.panes[0]!.verdict).toMatchObject({ kind: "resume", session_id: "conv-1" });
      world.herdr.set("c", { agent: "agy", status: "idle", session: "conv-1", shellInFront: false });
      exiting = true;
      const journal = await move(planned);
      expect([journal.reason, journal.ended, typed]).toEqual(["plan_changed", [], []]);
    });

    it("still ends and reopens an Agy whose folder stayed, as herdr names the planned conversation by then", async () => {
      const at: { cwd: string; agent: string; session?: string } = { cwd: process.cwd(), agent: "agy" };
      let exiting = false;
      const { world, typed, plan, move } = agyMoveOf(async () => { if (exiting) at.session = "conv-1"; return { session: "conv-1" }; }, at);
      const planned = await plan();
      world.herdr.set("c", { agent: "agy", status: "idle", session: "conv-1", shellInFront: false });
      exiting = true;
      expect((await move(planned)).state).toBe("committed");
      expect(typed).toEqual(["c /exit"]);
    });

    it("ends no Agy once another agent took its pane", async () => {
      const at = { cwd: process.cwd(), agent: "agy" };
      let exiting = false;
      const { typed, plan, move } = agyMove(async () => { if (exiting) at.agent = "claude"; return null; }, async () => true, undefined, at);
      const planned = await plan();
      exiting = true;
      const journal = await move(planned);
      expect([journal.reason, typed]).toEqual(["agent_busy", []]);
    });
  });
});

// one idle OmO pane "c" (herdr names it pi) planned (planMove after withAgentSessions) and moved (runMove) with herdrSource's real exit
// `at`: the folder and agent herdr names for the pane at each read, which a test may change during a lookup
function omoMove(readers: AgentReaders, findResume: MoveFacts["findResume"] = async () => null, at: { cwd: string; agent: string } = { cwd: process.cwd(), agent: "pi" }) {
  const { world, source, destination, options } = fakes();
  world.herdr.set("c", { agent: "omo", status: "idle", session: null, shellInFront: false });
  const info = { pane_id: "c", terminal_id: "term-c", workspace_id: "w1", tab_id: "w1:t1", focused: false, cwd: process.cwd(), agent: "pi", agent_status: "idle", agent_session: null, revision: 0 } as const;
  const snapshot = { agents: [], layouts: [], panes: [info], protocol: 1, version: "0.9.5",
    tabs: [{ tab_id: "w1:t1", workspace_id: "w1", label: "1", number: 1, pane_count: 1, focused: false, agent_status: "unknown" }],
    workspaces: [{ workspace_id: "w1", label: "ovis", number: 1, active_tab_id: "w1:t1", focused: false, agent_status: "unknown", pane_count: 1, tab_count: 1 }] } as never;
  const facts: MoveFacts = { findResume, processInfo: async () => undefined, inputEmpty: async () => true, holdsPending: () => false };
  const typed: string[] = [];
  const exited = (pane: string, text: string) => { typed.push(`${pane} ${text}`); world.herdr.set(pane, { agent: null, status: "unknown", session: null, shellInFront: true }); };
  const real = herdrSource(() => false, async () => true, (_pane, task) => Promise.resolve().then(task), async (pane, text) => exited(pane, text),
    (paneId) => sessionAwarePane(paneId, (async () => ({ ...info, cwd: at.cwd, agent: at.agent })) as never, readers, async () => []), async (pane, text) => exited(pane, text));
  const moved: MoveSource = { ...source, sendExit: real.sendExit };
  return { world, typed, plan: async () => planMove(await withAgentSessions(snapshot, readers), facts), move: (plan: MovePlan) => runMove(stateDir(), PORT, "m1", plan, moved, destination, options) };
}


const noAgy = { agyStore: async () => null, agyFresh: async () => null };

describe("an OmO, planned and moved", () => {
  const files = mkdtempSync(join(root, "omo-sessions-"));
  const sessionFile = join(files, "2026-12-14T00-00-00-000Z_s-omo.jsonl");
  writeFileSync(sessionFile, JSON.stringify({ type: "session", version: 3, id: "s-omo", cwd: "/w" }) + "\n");
  const omoReaders = (found: () => { path: string | null; pending: string | null }): AgentReaders => ({ ...noAgy, runsOmo: async () => true, omoSessionOf: async () => ({ ...found(), ...resting }) });

  it("moves a new OmO whose session holds nothing yet, quitting it and starting it afresh", async () => {
    const { world, typed, plan, move } = omoMove(omoReaders(() => ({ path: null, pending: "s-new" })));
    const planned = await plan();
    expect(planned.panes[0]!.verdict.kind).toBe("fresh");
    expect((await move(planned)).state).toBe("committed");
    expect(typed).toEqual(["c /quit"]);
    expect(world.calls.some((call) => call.endsWith(" omo"))).toBe(true);
  });

  it("reopens an OmO on its session where the history finds it", async () => {
    const { world, plan, move } = omoMove(omoReaders(() => ({ path: sessionFile, pending: null })), async (agent, id) => [agent, "--session-id", id]);
    const planned = await plan();
    expect(planned.panes[0]!.verdict).toMatchObject({ kind: "resume", session_id: "s-omo" });
    world.herdr.set("c", { agent: "omo", status: "idle", session: "s-omo", shellInFront: false });
    expect((await move(planned)).state).toBe("committed");
    expect(world.calls.some((call) => call.endsWith("omo --session-id s-omo"))).toBe(true);
  });

  it("stops for an OmO on a session it cannot reopen, instead of quitting it and starting a new one", async () => {
    const { typed, plan, move } = omoMove(omoReaders(() => ({ path: sessionFile, pending: null })));
    const planned = await plan();
    expect(planned.panes[0]!.verdict.kind).toBe("needs_you");
    expect((await move(planned)).reason).toBe("not_ready");
    expect(typed).toEqual([]);
  });

  it("stops for an OmO whose session could not be told", async () => {
    const { typed, plan, move } = omoMove(omoReaders(() => ({ path: null, pending: null })));
    const planned = await plan();
    expect(planned.panes[0]!.verdict.kind).toBe("needs_you");
    expect((await move(planned)).reason).toBe("not_ready");
    expect(typed).toEqual([]);
  });

  it("ends no OmO planned with no session that has one by its exit", async () => {
    let found: { path: string | null; pending: string | null } = { path: null, pending: "s-new" };
    const { typed, plan, move } = omoMove(omoReaders(() => found));
    const planned = await plan();
    expect(planned.panes[0]!.verdict.kind).toBe("fresh");
    found = { path: sessionFile, pending: null };
    const journal = await move(planned);
    expect([journal.reason, journal.ended, typed]).toEqual(["plan_changed", [], []]);
  });
});

describe("an OmO whose pane changes while its session is looked up at its exit", () => {
  const files = mkdtempSync(join(root, "omo-changed-"));
  const sessionFile = join(files, "2026-12-14T00-00-00-000Z_s-omo.jsonl");
  writeFileSync(sessionFile, JSON.stringify({ type: "session", version: 3, id: "s-omo", cwd: "/w" }) + "\n");
  const reopen: MoveFacts["findResume"] = async (agent, id) => [agent, agent === "omo" ? "--session-id" : "--conversation", id];
  const held = (journal: { reason?: string; ended: unknown[] }, typed: string[]) => [journal.reason, journal.ended, typed];


  it("ends no OmO planned with none once its folder changed", async () => {
    const at = { cwd: process.cwd(), agent: "pi" };
    let exiting = false;
    const { typed, plan, move } = omoMove({ ...noAgy, runsOmo: async () => true, omoSessionOf: async () => { if (exiting) at.cwd = "/elsewhere"; return { ...resting, path: null, pending: "s-new" }; } }, undefined, at);
    const planned = await plan();
    expect(planned.panes[0]!.verdict.kind).toBe("fresh");
    exiting = true;
    expect(held(await move(planned), typed)).toEqual(["plan_changed", [], []]);
  });

  it("ends no OmO planned to resume once its folder changed", async () => {
    const at = { cwd: process.cwd(), agent: "pi" };
    let exiting = false;
    const { world, typed, plan, move } = omoMove({ ...noAgy, runsOmo: async () => true, omoSessionOf: async () => { if (exiting) at.cwd = "/elsewhere"; return { ...resting, path: sessionFile, pending: null }; } }, reopen, at);
    const planned = await plan();
    expect(planned.panes[0]!.verdict).toMatchObject({ kind: "resume", session_id: "s-omo" });
    world.herdr.set("c", { agent: "omo", status: "idle", session: "s-omo", shellInFront: false });
    exiting = true;
    expect(held(await move(planned), typed)).toEqual(["plan_changed", [], []]);
  });

  it("ends no OmO once another agent took its pane", async () => {
    const at = { cwd: process.cwd(), agent: "pi" };
    let exiting = false;
    const { typed, plan, move } = omoMove({ ...noAgy, runsOmo: async () => true, omoSessionOf: async () => { if (exiting) at.agent = "claude"; return { ...resting, path: null, pending: "s-new" }; } }, undefined, at);
    const planned = await plan();
    exiting = true;
    expect([(await move(planned)).reason, typed]).toEqual(["agent_busy", []]);
  });
});
