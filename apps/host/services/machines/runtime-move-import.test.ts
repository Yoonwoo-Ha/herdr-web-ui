import { afterEach, expect, it, spyOn } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { MovedTerminal } from "./runtime-move-previous.ts";
import type { HerdrRuntimeFacts } from "../../../../packages/protocol/machines.ts";
import type { PaneProcessInfo, SessionSnapshot } from "../../../../packages/protocol/runtime-api.ts";
import type { MovePlanResponse } from "../../../../packages/protocol/runtime-move.ts";
import { moveService, type MoveService, type MoveServiceOptions } from "./runtime-move-service.ts";
import { moveLockPath, takeMoveLock } from "./runtime-move-lock.ts";
import { herdrImportSocket } from "./runtime-move.ts";
import type { MoveDestination } from "./runtime-move-run.ts";
import * as client from "../../herdr/client.ts";
import { HerdrError } from "../../herdr/client.ts";
import { createServer } from "../../index.ts";
import { handleRequest, type ServerContext } from "../../routes/dispatch.ts";

/**
 * The desktop app's import of herdr's work: the plan of herdr's own session, built on the core the app's server holds,
 * with no runtime switch at the end. herdr is only read; on the app's core an earlier import's terminals are the
 * person's work.
 */
const facts: HerdrRuntimeFacts = { serving: "herdr-core", source: "env", tui: { installed: true, running: true }, app_installed: false, switch_to: null, locked: "desktop" };
const saved = { HC_SOCKET: process.env["HC_SOCKET"], OVIS_HC_ENV: process.env["OVIS_HC_ENV"], XDG_CONFIG_HOME: process.env["XDG_CONFIG_HOME"] };
const undo: (() => void)[] = [];
afterEach(() => {
  for (const step of undo.splice(0).reverse()) step();
  for (const [name, value] of Object.entries(saved)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
});

const shell = (id: string, cwd: string) => ({ pane_id: id, tab_id: "t1", workspace_id: "w1", cwd, agent: null, agent_status: "unknown" });
/** a socket something listens on, as herdr's is while it runs */
const listening = (path: string) => {
  mkdirSync(join(path, ".."), { recursive: true });
  const server = Bun.listen({ unix: path, socket: { data() {} } });
  undo.push(() => server.stop(true));
};

interface Setup {
  /** an idle Claude Code beside the shell */
  agent?: boolean;
  /** the shell runs `sleep` in front */
  command?: boolean;
  /** terminals an earlier import labeled on the app's core */
  earlier?: MovedTerminal[];
  /** herdr's socket as discovery finds it now (null: none on the PC); default, one fixed socket */
  source?: (root: string) => () => string | null;
  /** the core this server holds (null: none), default `<root>/held.sock` */
  held?: (root: string) => string | null;
  /** where the move builds, in place of the stand-in */
  build?: MoveServiceOptions["destination"];
  port?: number;
  root?: string;
  /** `herdr`: the plan's reads go to herdr's socket through the real client; `unreachable`: herdr's socket answers nothing */
  reads?: "fake" | "herdr" | "unreachable";
}

/** herdr's session, the app's core, and what the import did */
function setup({ agent = false, command = false, earlier = [], source, held, build, port = 0, root: given, reads = "fake" }: Setup = {}) {
  const root = given ?? mkdtempSync("/tmp/ovis-move-import-");
  if (given === undefined) undo.push(() => rmSync(root, { recursive: true, force: true }));
  // hc's own settings name another core than the one this server holds: the import never reads them
  process.env["HC_SOCKET"] = join(root, "settings-core.sock");
  delete process.env["OVIS_HC_ENV"];
  // herdr's socket as discovery returns one: there, and listened on
  const fixed = join(root, "herdr", "herdr.sock");
  if (source === undefined) listening(fixed);
  const heldCore = held ? held(root) : join(root, "held.sock");
  const panes = [shell("p1", root), ...agent ? [{ pane_id: "p2", tab_id: "t1", workspace_id: "w1", cwd: root, agent: "claude", agent_status: "idle" }] : []];
  const snapshot = { workspaces: [{ workspace_id: "w1", label: "web" }], tabs: [{ tab_id: "t1", workspace_id: "w1", label: "1", number: 1 }], layouts: [], agents: [], panes } as unknown as SessionSnapshot;
  const did: string[] = [];
  const record = (what: string) => async () => { did.push(what); };
  const closed = Promise.withResolvers<void>();
  /** the core each build was given, and each look for an earlier import's terminals was asked of */
  const built: (string | null)[] = [];
  const looked: (string | null | undefined)[] = [];
  /** herdr answers while `answers`: false is herdr gone with its socket left behind */
  const herdr = { answers: reads !== "unreachable" };
  const destination: MoveDestination & { close: () => void } = {
    appArranged: async () => false,
    createWorkspace: async () => { did.push("createWorkspace"); return { workspaceId: "cw", tabId: "ct", paneId: "cp" }; },
    createTab: async () => { did.push("createTab"); return { tabId: "ct", paneId: "cp" }; },
    renameTab: record("renameTab"), split: async () => { did.push("split"); return "cp2"; }, setRatio: record("setRatio"), renamePane: record("renamePane"),
    start: record("start"), confirmResumed: async () => true, endMove: async (move) => { did.push(`endMove ${move}`); }, close: () => closed.resolve(),
  };
  // the shell's own group in front, or `sleep`'s (group 20) when a command runs
  const info = (command ? { shell_pid: 10, foreground_process_group_id: 20, foreground_processes: [{ pid: 20, name: "sleep" }] } : { shell_pid: 10, foreground_process_group_id: 10 }) as PaneProcessInfo;
  const service: MoveService = moveService({
    stateDir: join(root, "state"), port, serving: () => "herdr-core", facts: () => facts, stores: {},
    // this server's own panes: an import never asks them about herdr's, whose input box it cannot read
    holdsPending: () => false, lane: (_pane, task) => Promise.resolve(task()), settleAfterTyping: async () => {}, inputEmpty: async () => true,
    switchRuntime: () => { did.push("switchRuntime"); return null; }, accepted: () => true, switching: () => false,
    // the lock a move of this server's own runtime would take: an import takes herdr's
    lock: { path: moveLockPath(join(root, "own.sock")) },
    herdrSocket: join(root, "own.sock"),
    importFrom: { source: source ? source(root) : () => fixed, core: () => heldCore },
    ...reads === "herdr" ? {} : { stopDeps: {
      snapshot: async () => { if (!herdr.answers) throw new HerdrError("connect_failed", "cannot reach herdr"); return snapshot; },
      processInfo: async () => info, sendKeys: async () => { did.push("sendKeys"); }, signalGroup: () => { did.push("signalGroup"); }, ownGroup: async () => 5, terminalGroup: async () => 20,
    } },
    previousCore: {
      open: async (at) => {
        looked.push(at);
        return earlier.length === 0 ? null : { moved: async () => earlier, get: async () => null, kill: async (address) => { did.push(`kill ${address}`); }, close: () => {} };
      },
    },
    destination: build ?? (async (_state, _id, at) => { built.push(at); did.push("build"); return destination; }),
  });
  undo.push(() => { service.cancel(); service.stop(); });
  const read = async () => await service.read();
  const revision = async () => ((await read()) as Extract<MovePlanResponse, { available: true }>).plan.revision;
  return { service, did, read, revision, closed, built, looked, heldCore, fixed, root, snapshot, info, herdr };
}

/**
 * herdr as its socket answers the plan's two reads (line-delimited JSON), counting every call it is asked. `asked`, when
 * given, hears each call as it comes; `hold` keeps the snapshot's answer back until it settles.
 */
function standInHerdr(path: string, answers: { snapshot: SessionSnapshot; info: PaneProcessInfo; hold?: Promise<void>; asked?: (method: string) => void }) {
  mkdirSync(join(path, ".."), { recursive: true });
  const asked: string[] = [];
  const server = Bun.listen<{ line: string }>({
    unix: path,
    socket: {
      open(socket) { socket.data = { line: "" }; },
      data(socket, bytes) {
        socket.data.line += Buffer.from(bytes).toString();
        for (let at = socket.data.line.indexOf("\n"); at !== -1; at = socket.data.line.indexOf("\n")) {
          const request = JSON.parse(socket.data.line.slice(0, at)) as { id: string; method: string };
          socket.data.line = socket.data.line.slice(at + 1);
          asked.push(request.method);
          answers.asked?.(request.method);
          const result = request.method === "session.snapshot" ? { snapshot: answers.snapshot } : request.method === "pane.process_info" ? { process_info: answers.info } : null;
          const reply = `${JSON.stringify(result === null ? { id: request.id, error: { code: "unknown_method", message: request.method } } : { id: request.id, result })}\n`;
          if (request.method === "session.snapshot" && answers.hold) void answers.hold.then(() => socket.write(reply));
          else socket.write(reply);
        }
      },
    },
  });
  undo.push(() => server.stop(true));
  return asked;
}

it("answers herdr's own plan as an import, builds it on the core this server holds, and switches nothing", async () => {
  const { service, did, read, revision, closed, built, looked, heldCore } = setup();
  expect(await read()).toMatchObject({ available: true, mode: "import", status: { state: "idle" } });
  expect(await service.start(await revision())).toBeNull();
  await closed.promise;
  expect(built).toEqual([heldCore]);
  // the start's look and go()'s look under the lock, both on the held core
  expect(looked).toEqual([heldCore, heldCore]);
  expect(did).toContain("createWorkspace");
  expect(did).not.toContain("switchRuntime");
  expect((await read()).status).toEqual({ state: "done" });
});

it("builds on the core the server holds when hc's config names another one after startup", async () => {
  const root = mkdtempSync("/tmp/ovis-move-import-config-");
  undo.push(() => rmSync(root, { recursive: true, force: true }));
  const { service, revision, closed, built, looked, heldCore } = setup({ root });
  // the person points hc's config.toml at another core while the app serves the first
  delete process.env["HC_SOCKET"];
  process.env["XDG_CONFIG_HOME"] = join(root, "xdg");
  mkdirSync(join(root, "xdg", "herdr-core"), { recursive: true });
  writeFileSync(join(root, "xdg", "herdr-core", "config.toml"), `socket = "${join(root, "other-core.sock")}"\n`);
  expect(await service.start(await revision())).toBeNull();
  await closed.promise;
  expect(built).toEqual([heldCore]);
  expect(looked).toEqual([heldCore, heldCore]);
});

it("refuses an import while the server holds no core, before anything is read on a core or built", async () => {
  const { service, did, revision, looked } = setup({ held: () => null });
  expect(await service.start(await revision())).toBe("core_not_held");
  expect(did).toEqual([]);
  expect(looked).toEqual([]);
});

it("types nothing into herdr's agents: an idle one is the person's to close, and the import waits for it", async () => {
  const { service, did, read, revision, fixed } = setup({ agent: true });
  const answer = await read() as Extract<MovePlanResponse, { available: true }>;
  expect(answer.plan.panes.find((pane) => pane.pane_id === "p2")?.verdict).toEqual({ kind: "needs_you", agent: "claude" });
  expect(answer.plan.ready).toBe(false);
  expect(await service.start(await revision())).toBeNull();
  expect((await read()).status.state).toBe("waiting");
  // the wait holds the move's lock of herdr's own session: an Ovis serving that herdr cannot move it meanwhile
  expect(await takeMoveLock(moveLockPath(fixed))).toBeNull();
  expect(did).toEqual([]);
});

it("refuses End, Force end and End all while an import waits on a command in herdr, and nothing reaches herdr", async () => {
  const { service, did, read, revision } = setup({ command: true });
  expect(await service.start(await revision())).toBeNull();
  expect((await read()).status.state).toBe("waiting");
  expect(await service.stopPane("p1", false, "sleep")).toBe("read_only");
  expect(await service.stopPane("p1", true, "sleep")).toBe("read_only");
  expect(await service.prepareStopAll()).toBe("read_only");
  expect(await service.stopAll("any")).toBe("read_only");
  expect(did).toEqual([]);
  expect((await read()).status.state).toBe("waiting");
});

it("never offers to end an earlier import's terminals, which are the person's work in the app, and builds no second copy beside them", async () => {
  const live: MovedTerminal = { address: "t-1", argv: ["/bin/bash"], created_ms: 1, cwd: "/w", pid: 42, foreground: { pid: 42, name: "bash", argv: ["/bin/bash"], cwd: "/w" }, labels: { "ovis.move": "earlier" }, state: "live" } as MovedTerminal;
  const earlier = [live];
  const { service, did, read, revision, root, looked, heldCore } = setup({ earlier });
  mkdirSync(join(root, "state"), { recursive: true });
  writeFileSync(join(root, "state", "runtime-move-import.json"), JSON.stringify({ id: "earlier", state: "done", ended: [], left: [] }));
  const answer = await read();
  expect(answer).toMatchObject({ available: true, mode: "import" });
  expect("previous" in answer).toBe(false);
  expect(await service.prepareEndPrevious()).toBe("unavailable");
  expect(await service.start(await revision())).toBe("previous_move_running");
  expect(did).toEqual([]);
  expect("can_import_again" in answer).toBe(false);
  earlier.pop();
  const app = createServer({ port: 0, hostname: "127.0.0.1", stateDir: join(root, "app"), token: "fictional-token", tailscaleOwner: null, machines: false, sidecar: false });
  try {
    const ctx: ServerContext = { ...app.context, services: { ...app.context.services, runtimeMove: service }, requestIP: () => ({ address: "127.0.0.1", family: "IPv4", port: 1 }), timeout: () => {} };
    const response = await handleRequest(new Request("http://127.0.0.1/api/runtime/move", { headers: { host: "127.0.0.1", authorization: "Bearer fictional-token" } }), ctx);
    expect(response?.status).toBe(200);
    expect(await response?.json()).toMatchObject({ can_import_again: true, status: { state: "done" } });
    expect(looked.at(-1)).toBe(heldCore);
  } finally { await app.stop(); }
});

it("starts a second import once every terminal of the first has ended, setting the finished one aside, never deleted", async () => {
  const { service, read, revision, root, closed } = setup();
  const state = join(root, "state");
  mkdirSync(state, { recursive: true });
  writeFileSync(join(state, "runtime-move-import.json"), JSON.stringify({ id: "earlier", state: "done", ended: [], left: [] }));
  expect(await service.start(await revision())).toBeNull();
  await closed.promise;
  expect(readdirSync(state)).toContain("runtime-move-import.earlier.json");
  expect((await read()).status.state).toBe("done");
});

it("is not offered while herdr's socket is not on this PC", async () => {
  const { service, read } = setup({ source: () => () => null });
  expect(await read()).toEqual({ available: false, reason: "no_herdr_tui", mode: "import", status: { state: "idle" } });
  expect(await service.start("any")).toBe("unavailable");
});

/** herdr's sockets as discovery reads them: the fallback ~/.config/herdr first, then its config folder's, which wins */
function twoSources(root: string) {
  const env = { HOME: join(root, "home"), XDG_CONFIG_HOME: join(root, "xdg") };
  const fallback = join(root, "home", ".config", "herdr", "herdr.sock");
  const preferred = join(root, "xdg", "herdr", "herdr.sock");
  listening(fallback);
  return { discover: () => herdrImportSocket(env, "linux"), fallback, preferred };
}

it("drops a waiting import whose herdr discovery now finds elsewhere, and never follows it there", async () => {
  const root = mkdtempSync("/tmp/ovis-move-import-src-");
  undo.push(() => rmSync(root, { recursive: true, force: true }));
  const sources = twoSources(root);
  const { service, did, read, revision } = setup({ root, agent: true, source: () => sources.discover });
  expect(await service.start(await revision())).toBeNull();
  expect((await read()).status.state).toBe("waiting");
  expect(await takeMoveLock(moveLockPath(sources.fallback))).toBeNull();
  // herdr's config folder now has its socket: discovery would pick it
  listening(sources.preferred);
  expect((await read()).status).toMatchObject({ state: "rolled_back", reason: "source_changed" });
  // the fallback's lock is let go of; the preferred folder's was never taken
  const fallbackLock = await takeMoveLock(moveLockPath(sources.fallback));
  expect(fallbackLock).not.toBeNull();
  fallbackLock?.release();
  const preferredLock = await takeMoveLock(moveLockPath(sources.preferred));
  expect(preferredLock).not.toBeNull();
  preferredLock?.release();
  expect(did).toEqual([]);
});

it("refuses a start whose plan was read from the herdr discovery found before", async () => {
  const root = mkdtempSync("/tmp/ovis-move-import-src2-");
  undo.push(() => rmSync(root, { recursive: true, force: true }));
  const sources = twoSources(root);
  const { service, did, revision } = setup({ root, source: () => sources.discover });
  const shown = await revision();
  listening(sources.preferred);
  expect(await service.start(shown)).toBe("plan_changed");
  expect(did).toEqual([]);
});

/** what a server that stopped while its import built left in its state folder */
const stoppedWhileBuilding = (root: string) => {
  mkdirSync(join(root, "state"), { recursive: true });
  writeFileSync(join(root, "state", "runtime-move-import.json"), JSON.stringify({ id: "i1", state: "building", ended: [], left: [], core: join(root, "held.sock") }));
};

it("keeps an interrupted import for the next server on another port, and shows it while herdr is closed", async () => {
  const root = mkdtempSync("/tmp/ovis-move-import-rec-");
  undo.push(() => rmSync(root, { recursive: true, force: true }));
  stoppedWhileBuilding(root);
  // the app comes back on another port, with herdr closed
  const next = setup({ root, port: 4200, source: () => () => null });
  expect(await next.read()).toEqual({ available: false, reason: "no_herdr_tui", mode: "import", status: { state: "interrupted", reason: "server_stopped", left: [] } });
});

it("shows an interrupted import with no plan when herdr's socket is there but answers nothing, and starts nothing", async () => {
  const root = mkdtempSync("/tmp/ovis-move-import-dead-");
  undo.push(() => rmSync(root, { recursive: true, force: true }));
  stoppedWhileBuilding(root);
  // herdr died and left its socket entry behind
  const { read, did } = setup({ root, port: 4300, reads: "unreachable" });
  expect(await read()).toEqual({ available: false, reason: "no_herdr_tui", mode: "import", status: { state: "interrupted", reason: "server_stopped", left: [] } });
  expect(did).toEqual([]);
});

it("pins herdr's socket where it really is: a config folder link moved from A to B stops the wait, and B is never read", async () => {
  const root = mkdtempSync("/tmp/ovis-move-import-link-");
  undo.push(() => rmSync(root, { recursive: true, force: true }));
  const env = { HOME: join(root, "home") };
  const link = join(root, "home", ".config", "herdr");
  mkdirSync(join(root, "home", ".config"), { recursive: true });
  symlinkSync(join(root, "A"), link);
  const { service, read, revision, snapshot, info } = setup({ root, agent: true, reads: "herdr", source: () => () => herdrImportSocket(env, "linux") });
  const atA = standInHerdr(join(root, "A", "herdr.sock"), { snapshot, info });
  const atB = standInHerdr(join(root, "B", "herdr.sock"), { snapshot, info });
  expect(await service.start(await revision())).toBeNull();
  expect((await read()).status.state).toBe("waiting");
  expect(atA.length).toBeGreaterThan(0);
  expect(await takeMoveLock(moveLockPath(join(root, "A", "herdr.sock")))).toBeNull();
  // the same spelling now leads to another herdr session
  unlinkSync(link);
  symlinkSync(join(root, "B"), link);
  expect((await read()).status).toMatchObject({ state: "rolled_back", reason: "source_changed" });
  expect(atB).toEqual([]);
  const lockA = await takeMoveLock(moveLockPath(join(root, "A", "herdr.sock")));
  expect(lockA).not.toBeNull();
  lockA?.release();
});

/** `~/.config/herdr` as a link to folder A, with a stand-in herdr at A and at B; `relink` points it at B */
function linkedSources(root: string, answers: { snapshot: SessionSnapshot; info: PaneProcessInfo }, hold?: { promise: Promise<void>; asked?: (method: string) => void }) {
  const env = { HOME: join(root, "home") };
  const link = join(root, "home", ".config", "herdr");
  mkdirSync(join(root, "home", ".config"), { recursive: true });
  symlinkSync(join(root, "A"), link);
  const atA = standInHerdr(join(root, "A", "herdr.sock"), { ...answers, ...hold ? { hold: hold.promise, ...hold.asked ? { asked: hold.asked } : {} } : {} });
  const atB = standInHerdr(join(root, "B", "herdr.sock"), answers);
  const relink = () => { unlinkSync(link); symlinkSync(join(root, "B"), link); };
  return { discover: () => herdrImportSocket(env, "linux"), atA, atB, relink };
}

it("refuses an import whose herdr socket file is itself a link, before any lock is taken", async () => {
  const root = mkdtempSync("/tmp/ovis-move-import-filelink-");
  undo.push(() => rmSync(root, { recursive: true, force: true }));
  listening(join(root, "session", "herdr.sock"));
  mkdirSync(join(root, "config"));
  // an Ovis serving this herdr by its config name locks config/, the socket's real folder is session/
  symlinkSync(join(root, "session", "herdr.sock"), join(root, "config", "herdr.sock"));
  const { service, read, did } = setup({ root, source: () => () => join(root, "config", "herdr.sock") });
  expect(await read()).toEqual({ available: false, reason: "herdr_socket_link", mode: "import", status: { state: "idle" } });
  expect(await service.start("any")).toBe("unavailable");
  for (const folder of ["config", "session"]) {
    const lock = await takeMoveLock(moveLockPath(join(root, folder, "herdr.sock")));
    expect(lock).not.toBeNull();
    lock?.release();
  }
  expect(did).toEqual([]);
});

it("reads one plan's panes at the herdr its snapshot came from, while the folder link changes mid-read", async () => {
  const root = mkdtempSync("/tmp/ovis-move-import-midread-");
  undo.push(() => rmSync(root, { recursive: true, force: true }));
  const fixture = setup({ root, reads: "herdr", source: () => () => sources.discover() });
  const held = Promise.withResolvers<void>();
  const snapshotAsked = Promise.withResolvers<void>();
  const sources = linkedSources(root, fixture, { promise: held.promise, asked: (method) => { if (method === "session.snapshot") snapshotAsked.resolve(); } });
  const reading = fixture.read();
  await snapshotAsked.promise;
  sources.relink();
  held.resolve();
  expect(await reading).toMatchObject({ available: true, mode: "import" });
  expect(sources.atA).toEqual(["session.snapshot", "pane.process_info"]);
  expect(sources.atB).toEqual([]);
});

it("keeps the plan of a wait the server's own timer dropped for a moved herdr, with that result", async () => {
  const root = mkdtempSync("/tmp/ovis-move-import-timer-");
  undo.push(() => rmSync(root, { recursive: true, force: true }));
  const fixture = setup({ root, agent: true, reads: "herdr", source: () => () => sources.discover() });
  const sources = linkedSources(root, fixture);
  // the wait's look runs when the test says, not on the clock
  const timers: { run: () => void; ms: number | undefined }[] = [];
  const timeout = spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms?: number) => { timers.push({ run, ms }); return 0; }) as unknown as typeof setTimeout);
  undo.push(() => timeout.mockRestore());
  const shown = await fixture.revision();
  expect(await fixture.service.start(shown)).toBeNull();
  // the wait's look: the last timer the start set
  const look = timers.at(-1);
  expect([look?.ms, fixture.service.busy()]).toEqual([2000, true]);
  sources.relink();
  look!.run();
  // the timer dropped the wait itself, before any read
  expect(fixture.service.busy()).toBe(false);
  const answer = await fixture.read();
  expect(answer.status).toMatchObject({ state: "rolled_back", reason: "source_changed" });
  expect(answer.available && answer.plan.revision).toBe(shown);
  expect(sources.atB).toEqual([]);
});

it("ends a live wait whose herdr stopped answering, lets its lock go, and says so", async () => {
  const { service, read, revision, fixed, herdr } = setup({ agent: true });
  expect(await service.start(await revision())).toBeNull();
  expect((await read()).status.state).toBe("waiting");
  expect(await takeMoveLock(moveLockPath(fixed))).toBeNull();
  // herdr died and left its socket entry: discovery still finds it
  herdr.answers = false;
  expect((await read()).status).toMatchObject({ state: "rolled_back", reason: "herdr_stopped" });
  const lock = await takeMoveLock(moveLockPath(fixed));
  expect(lock).not.toBeNull();
  lock?.release();
});

it("does not turn an imported shell into an OmO with the same pane id on the app's own core", async () => {
  const { read, root } = setup({ source: (dir) => {
    const path = join(dir, "source");
    writeFileSync(path, "");
    return () => path;
  } });
  const local = spyOn(client, "paneProcessInfo").mockResolvedValue({
    pane_id: "p1", shell_pid: 10, foreground_process_group_id: 20,
    foreground_processes: [{ pid: 1073741824, name: "omo", argv: ["omo"], cwd: root }],
  });
  try {
    expect(await read()).toMatchObject({ available: true, plan: { ready: true, panes: [{ pane_id: "p1", verdict: { kind: "shell" } }] } });
    expect(local).not.toHaveBeenCalled();
  } finally { local.mockRestore(); }
});
