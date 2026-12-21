import { afterEach, expect, it } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PaneProcessInfo, SessionSnapshot } from "../../../../packages/protocol/runtime-api.ts";
import type { HerdrRuntimeFacts } from "../../../../packages/protocol/machines.ts";
import type { MoveEndPreviousOffer, MovePlanResponse } from "../../../../packages/protocol/runtime-move.ts";
import { encodeFrame, FRAME_DATA } from "../../../../packages/hc/connection.ts";
import { hcPreviousMoveCore, lookAtCore, type MoveCoreLine, type MovedTerminal } from "./runtime-move-previous.ts";
import { moveService, type MoveService } from "./runtime-move-service.ts";

// After a move and a switch back to herdr, the terminals that move built still run on herdr-core:
// a second move would build a second copy beside them.
const facts: HerdrRuntimeFacts = { serving: "herdr", source: "detected", tui: { installed: true, running: true }, app_installed: false, switch_to: "herdr-core", locked: null };
const roots: string[] = [];
const services: MoveService[] = [];

afterEach(() => {
  for (const service of services.splice(0)) { service.cancel(); service.stop(); }
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

type Front = { pid: number; name: string; argv: string[] } | null;
const SHELL: Front = { pid: 100, name: "bash", argv: ["-bash"] };
/** a moved terminal: started as `argv` (a login bash unless given), pid 100, with `front` in front */
const terminal = (address: string, move: string | null, front: Front = SHELL, argv = ["/bin/bash", "-l"]): MovedTerminal => ({
  address, argv, created_ms: 1, cwd: `/w/${address}`, pid: 100, state: "live",
  labels: move === null ? {} : { "ovis.move": move },
  foreground: front === null ? null : { ...front, cwd: `/w/${address}` },
});

/**
 * One herdr-core shared by every service of a test, in both shapes a cleanup has asked of it: a line per look (`open`),
 * and the first cleanup's `live`/`end`, so a fixture shows what each version does with the same terminals. `trace` is
 * every read of one terminal and every kill, in order; `look` runs once each list is taken, `before` before each read,
 * `hold` before a line opens.
 */
function fakeCore() {
  const terminals: MovedTerminal[] = [];
  const trace: string[] = [];
  const state = { unreachable: false, none: false, opened: 0, closed: 0 };
  const hooks: { look: (() => void) | null; before: ((address: string) => void) | null; closed: (() => void) | null; hold: (() => Promise<void>) | null } = { look: null, before: null, closed: null, hold: null };
  const listed = (): MovedTerminal[] => {
    const now = terminals.filter((entry) => entry.state === "live" && entry.labels["ovis.move"]).map((entry) => structuredClone(entry));
    hooks.look?.();
    return now;
  };
  const kill = (address: string): void => {
    trace.push(`kill ${address}`);
    const found = terminals.find((entry) => entry.address === address);
    if (found) found.state = "finished";
  };
  const reach = (): boolean => {
    state.opened++;
    if (state.unreachable) throw new Error("herdr-core did not answer");
    return !state.none;
  };
  const core = {
    open: async (): Promise<MoveCoreLine | null> => {
      const held = hooks.hold;
      if (held) { hooks.hold = null; await held(); }
      if (!reach()) return null;
      return {
        moved: async () => listed(),
        get: async (address) => {
          trace.push(`get ${address}`);
          hooks.before?.(address);
          const found = terminals.find((entry) => entry.address === address);
          return found ? structuredClone(found) : null;
        },
        kill: async (address) => kill(address),
        close: () => { state.closed++; hooks.closed?.(); },
      };
    },
    live: async (): Promise<MovedTerminal[]> => reach() ? listed() : [],
    end: async (addresses: readonly string[]): Promise<void> => { for (const address of addresses) kill(address); },
  };
  const killed = () => trace.filter((step) => step.startsWith("kill ")).map((step) => step.slice(5));
  return { core, terminals, trace, killed, state, hooks };
}

/** a server of its own (state folder, journal of its moves `own`) on the shared core; `busy` holds a move at waiting */
function world(shared: ReturnType<typeof fakeCore>, own: string[] = ["m1"], options: { busy?: boolean; lock?: string; realCore?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), "ovis-runtime-move-previous-"));
  roots.push(root);
  const stateDir = join(root, "state");
  mkdirSync(stateDir);
  // moves this server ran: set aside once the runtime went back to herdr
  for (const id of own) writeFileSync(join(stateDir, `runtime-move-0.${id}.json`), JSON.stringify({ id, state: "done", ended: [], left: [] }));
  const pane = { pane_id: "p1", terminal_id: "terminal-1", tab_id: "t1", workspace_id: "w1", cwd: root, agent: options.busy ? "codex" : null, agent_status: options.busy ? "working" : undefined };
  const snapshot = { workspaces: [{ workspace_id: "w1", label: "demo" }], tabs: [{ tab_id: "t1", workspace_id: "w1", label: "1", number: 1 }], layouts: [], agents: [], panes: [pane] } as unknown as SessionSnapshot;
  const built: string[] = [];
  const service = moveService({
    stateDir, port: 0, serving: () => "herdr", facts: () => facts, stores: {}, holdsPending: () => false,
    lane: (_pane, task) => Promise.resolve(task()), settleAfterTyping: async () => {}, inputEmpty: async () => null,
    switchRuntime: () => null, accepted: () => true, switching: () => false, lock: { path: options.lock ?? join(root, "runtime-move.sock") }, herdrSocket: join(root, "herdr.sock"),
    ...(options.realCore ? {} : { previousCore: shared.core }),
    destination: async (_state, id) => { built.push(id); throw new Error("this test builds nothing"); },
    stopDeps: {
      snapshot: async () => snapshot,
      processInfo: async (paneId): Promise<PaneProcessInfo> => ({ pane_id: paneId, shell_pid: 7, foreground_process_group_id: 7, foreground_processes: [] }),
      sendKeys: async () => {}, signalGroup: () => {}, ownGroup: async () => 999, terminalGroup: async () => null,
    },
  });
  services.push(service);
  const read = async () => (await service.read()) as Extract<MovePlanResponse, { available: true }>;
  const offer = async () => (await service.prepareEndPrevious()) as MoveEndPreviousOffer;
  /**
   * The person's End, as each version takes it: the offer, then its confirm. The first cleanup had no offer and
   * took no token: it ended what it found at the call.
   */
  const end = async () => {
    const ask = (service as Partial<MoveService>).prepareEndPrevious;
    const shown = ask ? await ask() : undefined;
    if (typeof shown === "string") return shown;
    return service.endPrevious(shown?.token as string);
  };
  return { service, read, offer, end, built, pane, root };
}

it("reports what earlier moves left on herdr-core, and starts no move beside it", async () => {
  const shared = fakeCore();
  shared.terminals.push(
    terminal("idle", "m1"),
    terminal("sleeping", "m1", { pid: 201, name: "sleep", argv: ["sleep", "900"] }),
    terminal("unread", "m1", null),
    terminal("elsewhere", "m9"),
    terminal("mine", null),
  );
  const { service, read } = world(shared);
  const answer = await read();
  expect(await service.start(answer.plan.revision)).toBe("previous_move_running");
  expect((answer.previous as { shells?: number }).shells).toBe(1);
  expect(answer.previous).toEqual({ checked: true, shells: 1, running: [{ command: "sleep", cwd: "/w/sleeping" }, { command: "?", cwd: "/w/unread" }], others: 1 });
  expect((await read()).status).toEqual({ state: "idle" });
});

// the terminal's own pid in front is not a plain shell in front: the shell may have been replaced by an editor or a
// command string, and a terminal started as a program is no shell even when its foreground reads as one
it("never ends a terminal unless both its start and its foreground are a plain shell", async () => {
  const shared = fakeCore();
  shared.terminals.push(
    terminal("idle", "m1"),
    terminal("editor", "m1", { pid: 100, name: "vim", argv: ["vim", "notes.md"] }),
    terminal("scripted", "m1", { pid: 100, name: "sh", argv: ["sh", "-c", "make; true"] }),
    terminal("bare", "m1", { pid: 100, name: "bash", argv: [] }),
    terminal("launched", "m1", SHELL, ["claude", "--resume", "s1"]),
  );
  const { read, end } = world(shared);
  const ended = await end();
  expect(shared.killed()).toEqual(["idle"]);
  expect(ended).toMatchObject({ ended: 1, skipped: 0 });
  expect((await read()).previous).toMatchObject({ checked: true, shells: 0 });
});

// one line to the core, and each terminal read again on it right before its own kill
it("reads each shell again right before its own kill, on the one line it listed on", async () => {
  const shared = fakeCore();
  shared.terminals.push(terminal("a", "m1"), terminal("b", "m1"), terminal("c", "m1"));
  // the shell in `b` is replaced by an editor once the list is taken
  shared.hooks.before = (address) => { if (address === "b") shared.terminals[1]!.foreground = { pid: 100, name: "vim", argv: ["vim"], cwd: "/w/b" }; };
  const { end } = world(shared);
  const opened = shared.state.opened;
  const ended = await end();
  expect(shared.trace).toEqual(["get a", "kill a", "get b", "get c", "kill c"]);
  expect(ended).toMatchObject({ ended: 2, skipped: 1 });
  // the offer's look and the confirm's line
  expect(shared.state.opened - opened).toBe(2);
});

// the confirm is for what was shown
it("ends exactly the shells it showed: a confirm without that offer, or for a set that changed, ends none", async () => {
  const shared = fakeCore();
  shared.terminals.push(terminal("idle", "m1"));
  const { service, offer } = world(shared, ["m1", "m2"]);
  const forged = await service.endPrevious("not-an-offer");
  expect(shared.killed()).toEqual([]);
  expect(forged).toBe("no_offer");
  const first = await offer();
  shared.terminals.push(terminal("late", "m1"));
  expect(await service.endPrevious(first.token)).toBe("changed");
  expect(await service.endPrevious(first.token)).toBe("no_offer");
  expect(shared.killed()).toEqual([]);
  const second = await offer();
  expect(second.shells).toEqual([{ cwd: "/w/idle" }, { cwd: "/w/late" }]);
  // each replaced between the list and its read by another plain shell of the same pid at the same address:
  // one started anew, one of another of this server's moves
  shared.hooks.before = (address) => {
    const at = shared.terminals.findIndex((entry) => entry.address === address);
    shared.terminals[at] = address === "idle" ? { ...terminal("idle", "m1"), created_ms: 2 } : terminal("late", "m2");
  };
  expect(await service.endPrevious(second.token)).toMatchObject({ ended: 0, skipped: 2 });
  expect(shared.killed()).toEqual([]);
});

// two Ovis servers, one herdr-core
it("ends only the shells of moves this server's journals name, never another server's on the same herdr-core", async () => {
  const shared = fakeCore();
  shared.terminals.push(terminal("mine", "m1"), terminal("theirs", "m9"));
  const here = world(shared, ["m1"]);
  const ended = await here.end();
  expect(shared.killed()).toEqual(["mine"]);
  expect(ended).toMatchObject({ ended: 1, skipped: 0 });
  expect((await here.read()).previous).toEqual({ checked: true, shells: 0, running: [], others: 1 });
  const there = world(shared, ["m9"]);
  expect((await there.offer()).shells).toEqual([{ cwd: "/w/theirs" }]);
});

it("offers nothing to end when this server ran none of the moves left there", async () => {
  const shared = fakeCore();
  shared.terminals.push(terminal("theirs", "m9"));
  const { service } = world(shared, []);
  expect(await service.prepareEndPrevious()).toBe("nothing_to_end");
  expect(shared.killed()).toEqual([]);
});

it("ends nothing while a move waits, whatever was offered before it", async () => {
  const shared = fakeCore();
  const { service, read, end } = world(shared, ["m1"], { busy: true });
  const answer = await read();
  expect(await service.start(answer.plan.revision)).toBeNull();
  expect((await read()).status.state).toBe("waiting");
  shared.terminals.push(terminal("idle", "m1"));
  expect(await end()).toBe("already_moving");
  expect(shared.killed()).toEqual([]);
});

it("refuses a confirm the person was shown before a move started waiting", async () => {
  const shared = fakeCore();
  const shell = terminal("idle", "m1");
  shared.terminals.push(shell);
  const { service, read, offer } = world(shared, ["m1"], { busy: true });
  const shown = await offer();
  expect(shown.shells).toEqual([{ cwd: "/w/idle" }]);
  // gone for the moment, so a move can start beside nothing and wait for the busy pane
  shared.terminals.splice(0);
  const answer = await read();
  expect(await service.start(answer.plan.revision)).toBeNull();
  expect((await read()).status.state).toBe("waiting");
  // the same shell is back: the confirm it was shown is still refused while the move waits
  shared.terminals.push(shell);
  expect(await service.endPrevious(shown.token)).toBe("already_moving");
  expect(shared.killed()).toEqual([]);
});

// a herdr-core that could not be asked is not one with nothing left
it("refuses a move while herdr-core cannot be asked, says so, and moves once it answers again", async () => {
  const shared = fakeCore();
  shared.state.unreachable = true;
  const { service, read } = world(shared, ["m1"], { busy: true });
  const answer = await read();
  expect(await service.start(answer.plan.revision)).toBe("previous_move_unknown");
  expect(answer.previous).toEqual({ checked: false });
  shared.state.unreachable = false;
  expect((await read()).previous).toBeUndefined();
  expect(await service.start(answer.plan.revision)).toBeNull();
  expect((await read()).status.state).toBe("waiting");
});

// as `bun run check` runs every lane: a test session, and no herdr-core program on the runner
it("takes no herdr-core program on this PC for none, where its default core would be refused, and the move starts", async () => {
  const names = ["OVIS_HC_BIN", "HERDR_TEST_SESSION", "OVIS_HC_ENV", "HC_SOCKET", "HC_SESSION"] as const;
  const before = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  process.env["OVIS_HC_BIN"] = "/nonexistent/herdr-core";
  process.env["HERDR_TEST_SESSION"] = "ovis-test-no-hc";
  for (const name of ["OVIS_HC_ENV", "HC_SOCKET", "HC_SESSION"] as const) delete process.env[name];
  try {
    const { service, read } = world(fakeCore(), ["m1"], { busy: true, realCore: true });
    const answer = await read();
    expect(await service.start(answer.plan.revision)).toBeNull();
    expect(answer.previous).toBeUndefined();
    expect((await read()).status.state).toBe("waiting");
  } finally {
    for (const name of names) { if (before[name] === undefined) delete process.env[name]; else process.env[name] = before[name]; }
  }
});

// a herdr-core program is there, and the test session's refusal of the user's own core is the one a move's build meets too
it("takes the default core a test session refuses for none, as a move could not build there either, and the move starts", async () => {
  const names = ["OVIS_HC_BIN", "HERDR_TEST_SESSION", "OVIS_HC_ENV", "HC_SOCKET", "HC_SESSION"] as const;
  const before = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  const bin = join(mkdtempSync(join(tmpdir(), "ovis-runtime-move-hc-")), "herdr-core");
  roots.push(join(bin, ".."));
  writeFileSync(bin, "#!/bin/sh\n[ \"$1\" = --version ] && echo 'hc 0.1.23'\n");
  chmodSync(bin, 0o755);
  process.env["OVIS_HC_BIN"] = bin;
  process.env["HERDR_TEST_SESSION"] = "ovis-test-refused-core";
  for (const name of ["OVIS_HC_ENV", "HC_SOCKET", "HC_SESSION"] as const) delete process.env[name];
  try {
    const { service, read } = world(fakeCore(), ["m1"], { busy: true, realCore: true });
    const answer = await read();
    expect(await service.start(answer.plan.revision)).toBeNull();
    expect(answer.previous).toBeUndefined();
  } finally {
    for (const name of names) { if (before[name] === undefined) delete process.env[name]; else process.env[name] = before[name]; }
  }
});

it("takes a herdr-core that does not run for none, and moves", async () => {
  const shared = fakeCore();
  shared.state.none = true;
  const { service, read } = world(shared, ["m1"], { busy: true });
  const answer = await read();
  expect(answer.previous).toBeUndefined();
  expect(await service.start(answer.plan.revision)).toBeNull();
});

// The look again under the lock is this version's own call, which the first cleanup never made: these two have no
// red on it to observe, only on this version with that look taken out.
it("checks herdr-core again under the lock before building: another move's terminals that came after the first look stop it", async () => {
  const shared = fakeCore();
  const { service, read, built } = world(shared);
  const answer = await read();
  // the start's own first look finds none; another start then builds its copy before this one holds the lock
  shared.hooks.look = () => { shared.hooks.look = null; shared.terminals.push(terminal("raced", "m7")); };
  const rechecked = Promise.withResolvers<void>();
  shared.hooks.closed = () => { if (shared.state.closed === 3) rechecked.resolve(); };
  expect(await service.start(answer.plan.revision)).toBeNull();
  await rechecked.promise;
  expect((await read()).status).toEqual({ state: "rolled_back", reason: "previous_move_running", left: [] });
  expect(built).toEqual([]);
});

it("checks herdr-core again after a wait, before ending anything or building", async () => {
  const shared = fakeCore();
  const { service, read, built, pane } = world(shared, ["m1"], { busy: true });
  const answer = await read();
  expect(await service.start(answer.plan.revision)).toBeNull();
  expect((await read()).status.state).toBe("waiting");
  // while it waits, herdr-core can no longer be asked; then the pane's work ends and the move would go
  const rechecked = Promise.withResolvers<void>();
  shared.hooks.hold = async () => { shared.state.unreachable = true; rechecked.resolve(); };
  pane.agent = null;
  pane.agent_status = undefined;
  await rechecked.promise;
  await read();
  expect((await read()).status).toEqual({ state: "rolled_back", reason: "previous_move_unknown", left: [] });
  expect(built).toEqual([]);
});

it("keeps a waiting move cancelled while its look under the lock waits for herdr-core, and lets go of the lock", async () => {
  const shared = fakeCore();
  const lock = join(mkdtempSync(join(tmpdir(), "ovis-runtime-move-lock-")), "runtime-move.sock");
  roots.push(join(lock, ".."));
  const { service, read, built, pane } = world(shared, ["m1"], { busy: true, lock });
  const answer = await read();
  expect(await service.start(answer.plan.revision)).toBeNull();
  // the pane's work ends: the move holds the lock and asks herdr-core again, which answers late
  const asked = Promise.withResolvers<void>();
  const reply = Promise.withResolvers<void>();
  shared.hooks.hold = async () => { asked.resolve(); await reply.promise; };
  pane.agent = null;
  pane.agent_status = undefined;
  await asked.promise;
  service.cancel();
  expect((await read()).status).toEqual({ state: "idle" });
  // herdr-core then answers that nothing is left: the cancelled move does not go on
  const answered = Promise.withResolvers<void>();
  const closed = shared.state.closed;
  shared.hooks.closed = () => { if (shared.state.closed === closed + 1) answered.resolve(); };
  reply.resolve();
  await answered.promise;
  await read();
  expect((await read()).status).toEqual({ state: "idle" });
  expect(built).toEqual([]);
  expect(shared.trace).toEqual([]);
  // and the lock is free for the next mover
  const next = world(shared, ["m2"], { busy: true, lock });
  expect(await next.service.start((await next.read()).plan.revision)).toBeNull();
});

it("refuses a second server's start while the first holds the lock, and a later one once the first's copy is there", async () => {
  const shared = fakeCore();
  const lock = join(mkdtempSync(join(tmpdir(), "ovis-runtime-move-lock-")), "runtime-move.sock");
  roots.push(join(lock, ".."));
  const first = world(shared, ["m1"], { busy: true, lock });
  const second = world(shared, ["m2"], { busy: true, lock });
  // both look while nothing is there; the first takes the lock and waits
  const [a, b] = await Promise.all([first.read(), second.read()]);
  expect([a.previous, b.previous]).toEqual([undefined, undefined]);
  const starts = await Promise.all([first.service.start(a.plan.revision), second.service.start(b.plan.revision)]);
  expect(starts.map(String).sort((x, y) => x.localeCompare(y))).toEqual(["locked", "null"]);
  // the one that held it lets go, with its copy built there
  for (const each of [first, second]) each.service.cancel();
  shared.terminals.push(terminal("copy", "m1"));
  expect(await second.service.start(b.plan.revision)).toBe("previous_move_running");
});

it("still queries an explicit held core socket when the hc binary has vanished", async () => {
  const root = mkdtempSync(join(tmpdir(), "ovis-runtime-move-held-"));
  roots.push(root);
  const socketPath = join(root, "held.sock");
  let liveTerminals: MovedTerminal[] = [terminal("t-1", "import-1"), terminal("t-2", "import-1")];
  const server = Bun.listen<{ buf: Buffer; framed: boolean }>({
    unix: socketPath,
    socket: {
      open(socket) { socket.data = { buf: Buffer.alloc(0), framed: false }; },
      data(socket, chunk) {
        socket.data.buf = Buffer.concat([socket.data.buf, Buffer.from(chunk)]);
        while (socket.data.buf.length > 0) {
          if (!socket.data.framed) {
            const nl = socket.data.buf.indexOf(10);
            if (nl < 0) return;
            const line = socket.data.buf.subarray(0, nl).toString("utf8");
            socket.data.buf = socket.data.buf.subarray(nl + 1);
            const req = JSON.parse(line) as { id: number };
            socket.write(`${JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { generation: 1, framed: true, version: "0.1.23", core: { id: "c1", name: "held" }, methods: ["terminal.list"], features: [] } })}\n`);
            socket.data.framed = true;
          } else {
            if (socket.data.buf.length < 9) return;
            const len = socket.data.buf.readUInt32LE(5);
            if (socket.data.buf.length < 9 + len) return;
            const payload = socket.data.buf.subarray(9, 9 + len).toString("utf8");
            socket.data.buf = socket.data.buf.subarray(9 + len);
            const req = JSON.parse(payload) as { id: number; method: string };
            const result = req.method === "terminal.list" ? { terminals: liveTerminals } : {};
            socket.write(encodeFrame(0, FRAME_DATA, Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: req.id, result }))));
          }
        }
      },
    },
  });
  const names = ["OVIS_HC_BIN", "HERDR_TEST_SESSION", "OVIS_HC_ENV", "HC_SOCKET", "HC_SESSION"] as const;
  const before = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  process.env["OVIS_HC_BIN"] = "/nonexistent/herdr-core";
  process.env["HERDR_TEST_SESSION"] = "ovis-test-held-core";
  for (const name of ["OVIS_HC_ENV", "HC_SOCKET", "HC_SESSION"] as const) delete process.env[name];
  try {
    const core = hcPreviousMoveCore();
    const whileLive = await lookAtCore(core, socketPath);
    expect(whileLive.state).toBe("left");
    if (whileLive.state === "left") expect(whileLive.terminals.map((t) => t.address)).toEqual(["t-1", "t-2"]);
    liveTerminals = [];
    expect(await lookAtCore(core, socketPath)).toEqual({ state: "none" });
    // without an explicit socket, a missing hc binary still reports no core
    expect(await lookAtCore(core)).toEqual({ state: "none" });
  } finally {
    server.stop(true);
    for (const name of names) { if (before[name] === undefined) delete process.env[name]; else process.env[name] = before[name]; }
  }
});
