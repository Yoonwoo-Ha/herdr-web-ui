import { afterEach, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { HerdrRuntimeFacts, RuntimeName } from "../../../../packages/protocol/machines.ts";
import type { PaneInfo, PaneProcessInfo, SessionSnapshot } from "../../../../packages/protocol/runtime-api.ts";
import type { MovePlanResponse, MoveStatus } from "../../../../packages/protocol/runtime-move.ts";
import { FakeHcCore } from "../../../../packages/hc/core.fake.ts";
import { beginPersonResume } from "../../panes/session-resume.ts";
import { HerdrError } from "../../herdr/client.ts";
import { moveService, type MoveService } from "./runtime-move-service.ts";
import { moveLockPath, takeMoveLock } from "./runtime-move-lock.ts";
import { runMove, type MoveDestination, type MoveSource } from "./runtime-move-run.ts";
import { journalPath, readJournal, takeJournalLock, type MoveJournal } from "./runtime-move-journal.ts";
import { copyOnCore, type CoreListing } from "./runtime-move-reopen.ts";
import type { MovedTerminal } from "./runtime-move-previous.ts";

const MOVE = "m1";
const live = (address: string, front: NonNullable<MovedTerminal["foreground"]> | null, labels: Record<string, string> = { "ovis.move": MOVE }): MovedTerminal =>
  ({ address, argv: ["/bin/bash"], created_ms: 1, cwd: "/w", pid: 10, foreground: front, labels, state: "live" });
const shellFront = { pid: 10, name: "bash", argv: ["/bin/bash"], cwd: "/w" };
const claudeFront = { pid: 20, name: "claude", argv: ["claude", "--resume", "sess-0001"], cwd: "/w" };

describe("copyOnCore", () => {
  it("is running only with the agent's own program, or an interpreter running its script, in front of the recorded terminal", () => {
    expect(copyOnCore(MOVE, "t1", "claude", [live("t1", claudeFront)])).toBe("running_on_herdr_core");
    expect(copyOnCore(MOVE, "t1", "claude", [live("t1", { pid: 20, name: "node", argv: ["node", "/usr/lib/node_modules/@anthropic-ai/claude-code/cli.js"], cwd: "/w" })])).toBe("running_on_herdr_core");
    expect(copyOnCore(MOVE, "t1", "codex", [live("t1", { pid: 20, name: "codex-x86_64-unknown-linux-musl", argv: ["/opt/codex/codex-x86_64-unknown-linux-musl"], cwd: "/w" })])).toBe("running_on_herdr_core");
  });

  it("is ended only where a listing has no terminal at the recorded address, or shows it finished", () => {
    expect(copyOnCore(MOVE, "t1", "claude", [])).toBe("herdr_core_copy_ended");
    expect(copyOnCore(MOVE, "t1", "claude", [live("t2", claudeFront)])).toBe("herdr_core_copy_ended");
    expect(copyOnCore(MOVE, "t1", "claude", [{ ...live("t1", null), state: "finished" }])).toBe("herdr_core_copy_ended");
  });

  it("is unknown with its shell in front, for a suspended agent or a start line not read yet looks the same", () => {
    expect(copyOnCore(MOVE, "t1", "claude", [live("t1", shellFront)])).toBe("herdr_core_unknown");
  });

  it("is unknown for the recorded address under another move's label, or in a state it does not know", () => {
    expect(copyOnCore(MOVE, "t1", "claude", [live("t1", claudeFront, { "ovis.move": "m2" })])).toBe("herdr_core_unknown");
    expect(copyOnCore(MOVE, "t1", "claude", [live("t1", claudeFront, {})])).toBe("herdr_core_unknown");
    expect(copyOnCore(MOVE, "t1", "claude", [{ ...live("t1", null), state: "restarting" }])).toBe("herdr_core_unknown");
  });

  it("is unknown without a listing, without a recorded terminal, or with anything else in front", () => {
    expect(copyOnCore(MOVE, "t1", "claude", null)).toBe("herdr_core_unknown");
    expect(copyOnCore(MOVE, undefined, "claude", [])).toBe("herdr_core_unknown");
    expect(copyOnCore(MOVE, "t1", "claude", [live("t1", null)])).toBe("herdr_core_unknown");
    expect(copyOnCore(MOVE, "t1", "claude", [live("t1", { pid: 20, name: "less", argv: ["less", "sess-0001"], cwd: "/w" })])).toBe("herdr_core_unknown");
  });

  it("takes no file a program has open, nor another terminal naming the conversation, for the agent", () => {
    expect(copyOnCore(MOVE, "t1", "claude", [live("t1", { pid: 20, name: "less", argv: ["less", "/work/claude-notes/readme"], cwd: "/w" })])).toBe("herdr_core_unknown");
    expect(copyOnCore(MOVE, "t1", "claude", [live("t1", { pid: 20, name: "vim", argv: ["vim", "claude.md"], cwd: "/w" })])).toBe("herdr_core_unknown");
    expect(copyOnCore(MOVE, "t1", "claude", [live("t1", { pid: 20, name: "node", argv: ["node", "/work/claude-notes/build.js"], cwd: "/w" })])).toBe("herdr_core_unknown");
    expect(copyOnCore(MOVE, "t1", "claude", [live("t1", { pid: 20, name: "claude-helper", argv: ["/usr/local/bin/claude-helper"], cwd: "/w" })])).toBe("herdr_core_unknown");
    expect(copyOnCore(MOVE, "t1", "claude", [live("t1", { pid: 20, name: "node", argv: ["node", "/work/node_modules/@acme/claude-code/build.js"], cwd: "/w" })])).toBe("herdr_core_unknown");
    expect(copyOnCore(MOVE, "t1", "claude", [live("t1", { pid: 20, name: "node", argv: ["node", "/usr/lib/node_modules/@anthropic-ai/claude-code/build.js"], cwd: "/w" })])).toBe("herdr_core_unknown");
    const viewer = live("t9", claudeFront, {});
    expect(copyOnCore(MOVE, "t1", "claude", [viewer, live("t1", { pid: 20, name: "vim", argv: ["vim"], cwd: "/w" })])).toBe("herdr_core_unknown");
  });
});

describe("runMove", () => {
  it("records each agent's destination terminal before it launches there, and the herdr socket it came from", async () => {
    const dir = mkdtempSync("/tmp/ovis-move-record-");
    try {
      const seen: (MoveJournal["moved"] | undefined)[] = [];
      const plan = { ready: true, revision: "r", workspaces: [{ workspace_id: "w", name: "w", tabs: [{ tab_id: "t", name: "1", root: { pane: "a" } }] }], panes: [{ pane_id: "a", cwd: "/a", name: null, verdict: { kind: "resume" as const, agent: "claude" as const, session_id: "sess-0001", argv: ["claude", "--resume", "sess-0001"], ended: true } }] };
      const destination: MoveDestination = {
        appArranged: async () => false, createWorkspace: async () => ({ workspaceId: "W", tabId: "T", paneId: "P7" }), createTab: async () => ({ tabId: "T", paneId: "P8" }),
        renameTab: async () => {}, split: async () => "P9", setRatio: async () => {}, renamePane: async () => {},
        start: async () => { seen.push(readJournal(dir, 1)?.moved); }, confirmResumed: async () => true, endMove: async () => {},
      };
      const source = { pane: async () => null, holdsPending: () => false, inputEmpty: async () => true, sendExit: async () => "sent" as const, runsConversation: async () => false, start: async () => {} };
      expect((await runMove(dir, 1, MOVE, plan, source, destination, { switchRuntime: () => null, source: "/run/herdr/a.sock" })).state).toBe("committed");
      expect(seen).toEqual([[{ pane_id: "a", agent: "claude", terminal: "P7" }]]);
      expect(readJournal(dir, 1)?.source).toBe("/run/herdr/a.sock");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("writes over no journal another move left at its name", async () => {
    const dir = mkdtempSync("/tmp/ovis-move-taken-");
    try {
      writeFileSync(journalPath(dir, 1), JSON.stringify({ id: "m0", state: "interrupted", reason: "core_taken", ended: [], left: [] }));
      const plan = { ready: true, revision: "r", workspaces: [], panes: [] };
      const destination = { appArranged: async () => false } as unknown as MoveDestination;
      const source = {} as MoveSource;
      await expect(runMove(dir, 1, MOVE, plan, source, destination, { switchRuntime: () => null })).rejects.toThrow("journal_taken");
      expect(readJournal(dir, 1)?.id).toBe("m0");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

const facts: HerdrRuntimeFacts = { serving: "herdr", source: "detected", tui: { installed: true, running: true }, app_installed: false, switch_to: "herdr-core", locked: null };
const savedSocket = process.env["HC_SOCKET"];
const undo: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const step of undo.splice(0).reverse()) await step();
  if (savedSocket === undefined) delete process.env["HC_SOCKET"]; else process.env["HC_SOCKET"] = savedSocket;
});

const pane = (pane_id: string, session?: PaneInfo["agent_session"]): PaneInfo => ({ pane_id, tab_id: "t1", workspace_id: "w1", terminal_id: pane_id, focused: false, revision: 0, agent: null, agent_status: "unknown", ...(session ? { agent_session: session } : {}) });
const codex = (pane_id: string) => ({ pane_id, agent: "codex", argv: ["codex"], session: null });

/**
 * A move interrupted by another Ovis taking the core, its journal as this version writes it. On the core: claude in `a`
 * runs in front of its terminal; `b`'s and `c`'s terminals are gone and `e`'s finished; `f` has its shell in front
 * (a suspended agent looks the same); `g`'s address carries another move's label. pi in `d` has no recorded terminal (as
 * an older Ovis wrote it). In herdr every pane is a shell again, and pane `x` still names `c`'s conversation.
 */
async function interrupted({ reason = "core_taken", listening = true }: { reason?: string; listening?: boolean } = {}) {
  const root = mkdtempSync("/tmp/ovis-move-reopen-");
  undo.push(() => rmSync(root, { recursive: true, force: true }));
  process.env["HC_SOCKET"] = join(root, "hc.sock");
  const core = new FakeHcCore();
  const socket = join(root, "hc.sock");
  if (listening) {
    const served = await core.listen(socket);
    undo.push(() => served.close());
  }
  const labels = { "ovis.move": MOVE };
  const a = core.spawn({ argv: ["/bin/bash"], keep: true, labels });
  core.setForeground(a.address, { pid: 501, name: "claude", argv: ["claude", "--resume", "sess-aaaa01"], cwd: "/w" });
  const gone = (): string => { const made = core.spawn({ argv: ["/bin/bash"], keep: true, labels }); core.remove(made.address); return made.address; };
  const b = gone();
  const c = gone();
  const e = core.spawn({ argv: ["/bin/bash"], labels });
  core.program(e.address).exit(0);
  const f = core.spawn({ argv: ["/bin/bash"], keep: true, labels });
  core.setForeground(f.address, { pid: f.pid!, name: "bash", argv: ["/bin/bash"], cwd: "/w" });
  const g = core.spawn({ argv: ["/bin/bash"], keep: true, labels: { "ovis.move": "m2" } });
  core.setForeground(g.address, { pid: 502, name: "claude", argv: ["claude"], cwd: "/w" });
  const state = join(root, "state");
  // the herdr sockets a server serves: a move records the one it came from, resolved
  mkdirSync(join(root, "herdr"));
  for (const name of ["a.sock", "b.sock"]) writeFileSync(join(root, "herdr", name), "");
  const herdrSocket = join(root, "herdr", "a.sock");
  const journal: MoveJournal = {
    id: MOVE, state: "interrupted", reason, core: socket, source: realpathSync(herdrSocket),
    ended: [
      { pane_id: "a", agent: "claude", argv: ["claude", "--resume", "sess-aaaa01"], session: "sess-aaaa01" },
      codex("b"),
      { pane_id: "c", agent: "claude", argv: ["claude", "--resume", "sess-cccc01"], session: "sess-cccc01" },
      codex("e"), codex("f"), codex("g"),
    ],
    moved: [
      { pane_id: "a", agent: "claude", terminal: a.address }, { pane_id: "b", agent: "codex", terminal: b },
      { pane_id: "c", agent: "claude", terminal: c }, { pane_id: "d", agent: "pi" }, { pane_id: "e", agent: "codex", terminal: e.address },
      { pane_id: "f", agent: "codex", terminal: f.address }, { pane_id: "g", agent: "codex", terminal: g.address },
    ],
    left: [],
  };
  mkdirSync(state, { recursive: true });
  const write = (written: MoveJournal) => writeFileSync(journalPath(state, 0), JSON.stringify(written));
  write(journal);
  const herdrPanes = ["a", "b", "c", "d", "e", "f", "g"].map((id) => pane(id)).concat(pane("x", { agent: "claude", kind: "id", source: "herdr", value: "sess-cccc01" }));
  const snapshot = { workspaces: [{ workspace_id: "w1", label: "w" }], tabs: [{ tab_id: "t1", workspace_id: "w1", label: "1", number: 1 }], layouts: [], agents: [], panes: herdrPanes } as unknown as SessionSnapshot;
  const started: string[] = [];
  /** the herdr endpoint each of a reopen's reads and starts was bound to */
  const endpoints: string[] = [];
  /** `front`: whether a herdr pane has its shell in front now (every pane, unless it says otherwise) */
  interface Serve { socket?: string; lock?: string; serving?: RuntimeName; onStart?: (paneId: string) => void | Promise<void>; listing?: CoreListing; busy?: boolean; front?: (paneId: string) => boolean }
  const serve = ({ socket: own = herdrSocket, lock = moveLockPath(own), serving = "herdr", onStart, listing, busy = false, front = () => true }: Serve = {}): MoveService => {
    const source: MoveSource = {
      pane: async (id) => herdrPanes.some((entry) => entry.pane_id === id) ? { agent: null, status: "unknown", session: null, shellInFront: front(id) } : null,
      holdsPending: () => false, inputEmpty: async () => null, sendExit: async () => "agent_busy", runsConversation: async () => false,
      start: async (id, argv) => { await onStart?.(id); started.push(`${id} ${argv.join(" ")}`); },
    };
    // a busy pane runs a command, so a move asked for waits for it
    const info = (busy ? { shell_pid: 10, foreground_process_group_id: 20, foreground_processes: [{ pid: 20, name: "vim" }] } : { shell_pid: 10, foreground_process_group_id: 10 }) as PaneProcessInfo;
    const service = moveService({
      stateDir: state, port: 0, serving: () => serving, facts: () => ({ ...facts, serving }), stores: {}, holdsPending: () => false,
      lane: (_pane, task) => Promise.resolve(task()), settleAfterTyping: async () => {}, inputEmpty: async () => null,
      switchRuntime: () => null, accepted: () => true, switching: () => false, lock: { path: lock }, herdrSocket: own,
      stopDeps: { snapshot: async () => snapshot, processInfo: async () => info, sendKeys: async () => {}, signalGroup: () => {}, ownGroup: async () => null, terminalGroup: async () => null },
      previousCore: { open: async () => null },
      source,
      reopenAt: (endpoint: string) => { endpoints.push(endpoint); return { panes: async () => snapshot.panes, source }; },
      ...(listing ? { coreListing: listing } : {}),
    });
    undo.push(() => { service.cancel(); service.stop(); });
    return service;
  };
  return { serve, root, state, started, snapshot, herdrSocket, journal, write, endpoints };
}

type Interrupted = Extract<MoveStatus, { state: "interrupted" }>;
const statusOf = async (service: MoveService): Promise<Interrupted> => (await service.read()).status as Interrupted;
const byPane = (status: Interrupted) => Object.fromEntries(status.left.map((row) => [row.pane_id, row.why]));
const archived = (state: string) => readdirSync(state).filter((name) => /^runtime-move-0\..+\.json$/.test(name));
const CLASSIFIED = { a: "running_on_herdr_core", b: "herdr_core_copy_ended", c: "herdr_core_copy_ended", d: "herdr_core_unknown", e: "herdr_core_copy_ended", f: "herdr_core_unknown", g: "herdr_core_unknown" };

describe("an interrupted move's agents", () => {
  it("are each running, ended or unknown as the reserved core lists their recorded terminal, and only an ended one the launch would take is offered", async () => {
    const { serve } = await interrupted();
    const status = await statusOf(serve());
    expect(byPane(status)).toEqual(CLASSIFIED);
    expect(status.reopen).toEqual({ move: MOVE, panes: ["b", "e"] });
  });

  it("are classified the same whatever stopped the move", async () => {
    const { serve } = await interrupted({ reason: "server_stopped" });
    expect(byPane(await statusOf(serve()))).toEqual(CLASSIFIED);
  });

  it("are all unknown, and none offered, when the core cannot be listed", async () => {
    const { serve } = await interrupted({ listening: false });
    const status = await statusOf(serve());
    expect(new Set(Object.values(byPane(status)))).toEqual(new Set(["herdr_core_unknown"]));
    expect(status.reopen).toBeUndefined();
  });

  it("offers none whose conversation a herdr pane names, as agentLaunch's live-pane check would refuse it", async () => {
    const { serve, snapshot } = await interrupted();
    expect((await statusOf(serve())).reopen?.panes).not.toContain("c");
    expect(await beginPersonResume("claude", "sess-cccc01", async () => snapshot)).toMatchObject({ agent_started: false, error: { code: "session_in_use" } });
  });

  it("offers nothing to a server of another herdr socket in the same folder, which shares the move lock, and refuses its click", async () => {
    const { serve, root, started } = await interrupted();
    const other = serve({ socket: join(root, "herdr", "b.sock") });
    expect(moveLockPath(join(root, "herdr", "b.sock"))).toBe(moveLockPath(join(root, "herdr", "a.sock")));
    expect((await statusOf(other)).reopen).toBeUndefined();
    expect(await other.reopen(MOVE, ["b"])).toBe("not_owner");
    expect(started).toEqual([]);
  });

  it("offers nothing to a server started with the same relative herdr socket in another folder", async () => {
    const { serve, root, started } = await interrupted();
    const elsewhere = join(root, "elsewhere");
    mkdirSync(elsewhere);
    writeFileSync(join(elsewhere, "a.sock"), "");
    const cwd = process.cwd();
    try {
      process.chdir(join(root, "herdr"));
      const here = serve({ socket: "a.sock", lock: moveLockPath(join(root, "herdr", "a.sock")) });
      expect((await statusOf(here)).reopen?.panes).toEqual(["b", "e"]);
      process.chdir(elsewhere);
      const there = serve({ socket: "a.sock", lock: moveLockPath(join(elsewhere, "a.sock")) });
      expect((await statusOf(there)).reopen).toBeUndefined();
      expect(await there.reopen(MOVE, ["b"])).toBe("not_owner");
    } finally { process.chdir(cwd); }
    expect(started).toEqual([]);
  });

  it("offers nothing, and starts nothing, while the server does not serve herdr", async () => {
    const { serve, started, state, journal } = await interrupted();
    const service = serve({ serving: "herdr-core" });
    expect((await service.read()).status).toMatchObject({ state: "interrupted" });
    expect((await service.read()).status).not.toHaveProperty("reopen");
    expect(await service.reopen(MOVE, ["b"])).toBe("not_owner");
    expect(started).toEqual([]);
    expect(readJournal(state, 0)?.ended).toEqual(journal.ended);
  });

  it("show a claim a stopped server left as unconfirmed to a fresh server, never offered again", async () => {
    const { serve, write, journal, started } = await interrupted();
    write({ ...journal, ended: journal.ended.map((entry) => entry.pane_id === "b" ? { ...entry, reopen: "claimed" as const } : entry) });
    const status = await statusOf(serve());
    expect(byPane(status)["b"]).toBe("reopen_unconfirmed");
    expect(status.reopen?.panes).toEqual(["e"]);
    expect(await serve().reopen(MOVE, ["b"])).toBe("changed");
    expect(started).toEqual([]);
  });
});

describe("reopening an interrupted move's agents", () => {
  it("starts only the shown entries that are still offered, writes the claim before the start, and never starts one twice", async () => {
    const { serve, state, started } = await interrupted();
    const claims: (string | undefined)[] = [];
    const service = serve({ onStart: (id) => { claims.push(readJournal(state, 0)?.ended.find((entry) => entry.pane_id === id)?.reopen); } });
    await statusOf(service);
    // a running one and an unknown one sent along are not added, and e, offered but not shown, is not started
    expect(await service.reopen(MOVE, ["a", "b", "d"])).toEqual({ reopened: 1, failed: 0, unconfirmed: 0 });
    expect(started).toEqual(["b codex"]);
    expect(claims).toEqual(["claimed"]);
    expect(readJournal(state, 0)?.ended.find((entry) => entry.pane_id === "b")?.reopen).toBe("started");
    const after = await statusOf(service);
    expect(byPane(after)["b"]).toBe("reopened");
    expect(after.reopen).toEqual({ move: MOVE, panes: ["e"] });
    expect(await service.reopen(MOVE, ["b"])).toBe("changed");
    expect(started).toEqual(["b codex"]);
  });

  it("starts no later entry whose pane got busy while an earlier one started, and leaves it unclaimed", async () => {
    const { serve, state, started } = await interrupted();
    const busy = new Set<string>();
    // e's pane runs a command from the moment b's start begins: typing e's launch line there would go to that command
    const service = serve({ onStart: (id) => { if (id === "b") busy.add("e"); }, front: (id) => !busy.has(id) });
    await statusOf(service);
    expect(await service.reopen(MOVE, ["b", "e"])).toEqual({ reopened: 1, failed: 0, unconfirmed: 0 });
    expect(started).toEqual(["b codex"]);
    expect(readJournal(state, 0)?.ended.find((entry) => entry.pane_id === "e")?.reopen).toBeUndefined();
  });

  it("refuses a click for another move than the one shown, and one naming none still offered, writing nothing", async () => {
    const { serve, state, started } = await interrupted();
    const service = serve();
    await statusOf(service);
    const before = readJournal(state, 0);
    expect(await service.reopen("m0", ["b"])).toBe("changed");
    expect(await service.reopen(MOVE, ["a", "c", "f"])).toBe("changed");
    expect(await service.reopen(MOVE, [])).toBe("changed");
    expect(started).toEqual([]);
    expect(readJournal(state, 0)).toEqual(before);
  });

  it("starts an agent once when two servers of one herdr socket, under different move locks, are clicked at the same time", async () => {
    const { serve, root, started } = await interrupted();
    const first = serve({ lock: moveLockPath(join(root, "lock-1", "herdr.sock")) });
    const second = serve({ lock: moveLockPath(join(root, "lock-2", "herdr.sock")) });
    await Promise.all([statusOf(first), statusOf(second)]);
    const answers = await Promise.all([first.reopen(MOVE, ["b"]), second.reopen(MOVE, ["b"])]);
    expect(started).toEqual(["b codex"]);
    expect(answers.filter((answer) => typeof answer === "object" && "reopened" in answer)).toEqual([{ reopened: 1, failed: 0, unconfirmed: 0 }]);
  });

  it("lists a start whose answer was lost as unconfirmed, and a start herdr refused as not reopened", async () => {
    const { serve } = await interrupted();
    const service = serve({ onStart: (id) => { throw id === "b" ? new HerdrError("closed", "herdr closed the connection before answering agent.start") : new HerdrError("session_in_use", "A live pane already runs this session."); } });
    expect(await service.reopen(MOVE, ["b", "e"])).toEqual({ reopened: 0, failed: 1, unconfirmed: 1 });
    const after = byPane(await statusOf(service));
    expect([after["b"], after["e"]]).toEqual(["reopen_unconfirmed", "start_failed: A live pane already runs this session."]);
  });

  it("keeps its journal while it starts an agent: another server can neither set it aside nor start a move over it", async () => {
    const { serve, root, state, started } = await interrupted();
    const launching = Promise.withResolvers<void>();
    const go = Promise.withResolvers<void>();
    const clicked = serve({ onStart: async () => { launching.resolve(); await go.promise; } });
    const other = serve({ lock: moveLockPath(join(root, "lock-other", "herdr.sock")) });
    const plan = ((await other.read()) as Extract<MovePlanResponse, { available: true }>).plan;
    const reopening = clicked.reopen(MOVE, ["b"]);
    await launching.promise;
    other.cancel(MOVE);
    expect(await other.start(plan.revision)).toBe("already_moving");
    expect(archived(state)).toEqual([]);
    go.resolve();
    expect(await reopening).toEqual({ reopened: 1, failed: 0, unconfirmed: 0 });
    expect(started).toEqual(["b codex"]);
    expect(readJournal(state, 0)?.ended.find((entry) => entry.pane_id === "b")?.reopen).toBe("started");
    other.cancel(MOVE);
    expect(archived(state)).toEqual([`runtime-move-0.${MOVE}.json`]);
    expect(existsSync(journalPath(state, 0))).toBe(false);
  });

  it("leaves a move that started while an old status read waited for the core with its own state and lock", async () => {
    const asked = Promise.withResolvers<void>();
    const answered = Promise.withResolvers<MovedTerminal[] | null>();
    let deferred = true;
    const { serve, root } = await interrupted();
    const lock = moveLockPath(join(root, "lock-read", "herdr.sock"));
    const service = serve({ lock, busy: true, listing: async () => { if (!deferred) return []; deferred = false; asked.resolve(); return answered.promise; } });
    const old = service.read();
    await asked.promise;
    service.cancel(MOVE);
    const plan = ((await service.read()) as Extract<MovePlanResponse, { available: true }>).plan;
    expect(await service.start(plan.revision)).toBeNull();
    answered.resolve([]);
    expect((await old).status.state).not.toBe("interrupted");
    expect((await service.read()).status.state).toBe("waiting");
    service.cancel();
    const taken = await takeMoveLock(lock);
    expect(taken).not.toBeNull();
    taken?.release();
  });

  it("offers nothing from a read whose move another server replaced on disk while it asked the core", async () => {
    const asked = Promise.withResolvers<void>();
    const answered = Promise.withResolvers<MovedTerminal[] | null>();
    const { serve, write, journal } = await interrupted();
    const service = serve({ listing: async () => { asked.resolve(); return answered.promise; } });
    const reading = service.read();
    await asked.promise;
    write({ ...journal, id: "m-later" });
    answered.resolve([]);
    expect((await reading).status).not.toHaveProperty("reopen");
  });
});

/** A move B on the shared state folder and port, held in its building step between two of its journal's saves. */
function moveHeldInBuild(state: string, source: string) {
  const built = Promise.withResolvers<void>();
  const go = Promise.withResolvers<void>();
  const plan = { ready: true, revision: "r", workspaces: [{ workspace_id: "w", name: "w", tabs: [{ tab_id: "t", name: "1", root: { pane: "p" } }] }], panes: [{ pane_id: "p", cwd: "/w", name: null, verdict: { kind: "shell" as const } }] };
  const destination: MoveDestination = {
    appArranged: async () => false,
    createWorkspace: async () => { built.resolve(); await go.promise; return { workspaceId: "W", tabId: "T", paneId: "P1" }; },
    createTab: async () => ({ tabId: "T", paneId: "P2" }), renameTab: async () => {}, split: async () => "P3", setRatio: async () => {}, renamePane: async () => {},
    start: async () => {}, confirmResumed: async () => true, endMove: async () => {},
  };
  const moving = runMove(state, 0, "m-b", plan, {} as MoveSource, destination, { switchRuntime: () => null, source });
  return { built: built.promise, go: () => go.resolve(), moving };
}

describe("the journal of a live move", () => {
  it("stays B's when a stale cancel of the move before it comes between two of B's saves", async () => {
    const { serve, root, state } = await interrupted();
    const stale = serve();
    await statusOf(stale);
    const mover = serve({ lock: moveLockPath(join(root, "lock-mover", "herdr.sock")) });
    await statusOf(mover);
    mover.cancel(MOVE);
    expect(readJournal(state, 0)).toBeNull();
    const b = moveHeldInBuild(state, "/run/herdr/a.sock");
    await b.built;
    stale.cancel(MOVE);
    expect(readJournal(state, 0)).toMatchObject({ id: "m-b", state: "building" });
    b.go();
    expect((await b.moving).state).toBe("committed");
    expect(readJournal(state, 0)).toMatchObject({ id: "m-b", state: "committed" });
  });

  it("is not settled by a server started while the move awaits the core, which shows a move in progress", async () => {
    const { serve, root, state } = await interrupted();
    const first = serve();
    first.cancel(MOVE);
    const b = moveHeldInBuild(state, "/run/herdr/a.sock");
    await b.built;
    const late = serve({ lock: moveLockPath(join(root, "lock-late", "herdr.sock")) });
    expect((await late.read()).status.state).toBe("moving");
    expect(readJournal(state, 0)).toMatchObject({ id: "m-b", state: "building" });
    b.go();
    expect((await b.moving).state).toBe("committed");
  });

  it("of a crashed move is settled by whichever of two starting servers gets to it, and both show it interrupted", async () => {
    const { serve, root, state, write, journal } = await interrupted();
    write({ ...journal, id: "m-crashed", state: "building", reason: undefined as never });
    const held = takeJournalLock(state, 0);
    expect(held).not.toBeNull();
    const loser = serve({ lock: moveLockPath(join(root, "lock-loser", "herdr.sock")) });
    expect((await loser.read()).status.state).toBe("moving");
    held?.release();
    const winner = serve();
    expect((await winner.read()).status).toMatchObject({ state: "interrupted", reason: "server_stopped" });
    expect((await loser.read()).status).toMatchObject({ state: "interrupted", reason: "server_stopped" });
  });

  it("that cannot be read is kept and shown as a result to act on, never as no move", async () => {
    const { serve, state } = await interrupted();
    writeFileSync(journalPath(state, 0), "{ not a journal");
    const service = serve({ busy: true });
    const answer = await service.read();
    expect(answer.status).toMatchObject({ state: "interrupted", reason: "journal_unreadable" });
    const plan = (answer as Extract<MovePlanResponse, { available: true }>).plan;
    expect(await service.start(plan.revision)).toBeNull();
    const kept = readdirSync(state).filter((name) => name.startsWith("runtime-move-0.unreadable-"));
    expect(kept.map((name) => readFileSync(join(state, name), "utf8"))).toEqual(["{ not a journal"]);
  });
});

/** whether this machine lets a user make namespaces of its own (unshare -rmn), as the shared-lock test needs */
const ownNamespaces = await Bun.spawn(["unshare", "-rmn", "true"], { env: process.env, stdout: "ignore", stderr: "ignore" }).exited.then((code) => code === 0, () => false);

describe("the journal's lock", () => {
  it.skipIf(!ownNamespaces)("is one lock for a server that reaches the journal's folder by another path, in another network namespace", async () => {
    const state = mkdtempSync("/tmp/ovis-journal-lock-");
    const elsewhere = mkdtempSync("/tmp/ovis-journal-mount-");
    undo.push(() => { rmSync(state, { recursive: true, force: true }); rmSync(elsewhere, { recursive: true, force: true }); });
    const held = takeJournalLock(state, 0);
    expect(held).not.toBeNull();
    try {
      // the same folder bind-mounted at another path, in namespaces of its own, as a container sees a shared state folder
      const take = `const { takeJournalLock } = await import(${JSON.stringify(join(import.meta.dir, "runtime-move-journal.ts"))}); console.log(takeJournalLock(${JSON.stringify(elsewhere)}, 0) === null ? "BUSY" : "TAKEN");`;
      const child = Bun.spawn(["unshare", "-rmn", "bash", "-c", `mount --bind "$0" "$1" && exec "$2" -e "$3"`, state, elsewhere, process.execPath, take], { env: process.env, stdout: "pipe", stderr: "pipe" });
      const [said] = await Promise.all([new Response(child.stdout).text(), child.exited]);
      expect(said.trim()).toBe("BUSY");
    } finally { held?.release(); }
  });
});

describe("a result and the move after it", () => {
  it("never settles over a wait this server started after a competing reopen finished", async () => {
    const { serve, root } = await interrupted();
    const launching = Promise.withResolvers<void>();
    const go = Promise.withResolvers<void>();
    const clicked = serve({ onStart: async () => { launching.resolve(); await go.promise; } });
    await statusOf(clicked);
    const reopening = clicked.reopen(MOVE, ["b"]);
    await launching.promise;
    const lock = moveLockPath(join(root, "lock-waiter", "herdr.sock"));
    const waiter = serve({ lock, busy: true });
    const plan = ((await waiter.read()) as Extract<MovePlanResponse, { available: true }>).plan;
    go.resolve();
    await reopening;
    expect(await waiter.start(plan.revision)).toBeNull();
    expect((await waiter.read()).status.state).toBe("waiting");
    waiter.cancel();
    const taken = await takeMoveLock(lock);
    expect(taken).not.toBeNull();
    taken?.release();
  });

  it("keeps an interrupted result and its reopen offer when a start comes with a stale plan, or a cancel names another move", async () => {
    const { serve, state } = await interrupted();
    const service = serve();
    expect((await statusOf(service)).reopen?.panes).toEqual(["b", "e"]);
    expect(await service.start("stale-revision")).toBe("plan_changed");
    service.cancel("m0");
    expect((await statusOf(service)).reopen?.panes).toEqual(["b", "e"]);
    expect(archived(state)).toEqual([]);
  });

  it("is settled by a server that was already up and idle when a writer that then died left it mid-move", async () => {
    const { serve, write, journal } = await interrupted();
    const b = serve();
    await statusOf(b);
    b.cancel(MOVE);
    expect((await b.read()).status.state).toBe("idle");
    write({ ...journal, id: "m-died", state: "building", reason: undefined as never });
    expect((await b.read()).status).toMatchObject({ state: "interrupted", reason: "server_stopped" });
  });

  it("treats a journal missing a field it reads as unreadable, kept as it is, and never a crash", async () => {
    const { serve, state } = await interrupted();
    for (const bad of [{ id: "m-x", state: "interrupted", reason: "core_taken", ended: [] }, { id: "m-y", state: "building", ended: [null], left: [] }]) {
      writeFileSync(journalPath(state, 0), JSON.stringify(bad));
      let made: MoveService | null = null;
      expect(() => { made = serve(); }).not.toThrow();
      const service = made as unknown as MoveService;
      expect((await service.read()).status).toMatchObject({ state: "interrupted", reason: "journal_unreadable" });
      expect(readFileSync(journalPath(state, 0), "utf8")).toBe(JSON.stringify(bad));
    }
  });

  it("still says what may run on the core when it rebuilds a result that was left uncleared", async () => {
    const { serve, write, journal } = await interrupted();
    write({ ...journal, uncleared: true });
    expect((await statusOf(serve())).uncleared).toBe(true);
  });

  it("reads and starts in the herdr it found the move came from, even when its socket's folder link changes meanwhile", async () => {
    const { serve, root, write, journal, endpoints, started } = await interrupted();
    for (const name of ["herdr-a", "herdr-b"]) { mkdirSync(join(root, name)); writeFileSync(join(root, name, "herdr.sock"), ""); }
    const link = join(root, "config-link");
    symlinkSync(join(root, "herdr-a"), link);
    const first = realpathSync(join(root, "herdr-a", "herdr.sock"));
    write({ ...journal, source: first });
    let flip = false;
    // the link moves to another herdr once the reopen has checked whose move it is
    const service = serve({ socket: join(link, "herdr.sock"), listing: async () => {
      if (flip) { unlinkSync(link); symlinkSync(join(root, "herdr-b"), link); flip = false; }
      return [];
    } });
    expect((await statusOf(service)).reopen?.panes).toContain("b");
    endpoints.length = 0;
    flip = true;
    expect(await service.reopen(MOVE, ["b"])).toMatchObject({ reopened: 1 });
    expect(started).toEqual(["b codex"]);
    expect(new Set(endpoints)).toEqual(new Set([first]));
  });
});

it("leaves an interrupted OmO for manual recovery when the pinned source cannot launch it", async () => {
  const { serve, journal, write, started } = await interrupted();
  const session = "00000000-0000-4000-8000-000000000001";
  write({
    ...journal,
    ended: [{ pane_id: "b", agent: "omo", argv: ["omo", "--session-id", session], session }],
    moved: [{ pane_id: "b", agent: "omo", terminal: "gone" }],
  });
  const service = serve();
  const status = await statusOf(service);
  expect(byPane(status)["b"]).toBe("herdr_core_copy_ended");
  expect(status.reopen).toBeUndefined();
  expect(await service.reopen(MOVE, ["b"])).toBe("changed");
  expect(started).toEqual([]);
});
