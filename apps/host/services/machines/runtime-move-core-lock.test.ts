import { afterEach, expect, it } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { HerdrRuntimeFacts } from "../../../../packages/protocol/machines.ts";
import type { PaneProcessInfo, SessionSnapshot } from "../../../../packages/protocol/runtime-api.ts";
import type { MovePlanResponse } from "../../../../packages/protocol/runtime-move.ts";
import { coreEndpoint, takeCoreLock } from "../../herdr-core/core-lock.ts";
import { FakeHcCore } from "../../../../packages/hc/core.fake.ts";
import { coreDestination, moveService, type MoveService, type MoveServiceOptions } from "./runtime-move-service.ts";
import { hcPreviousMoveCore } from "./runtime-move-previous.ts";
import { moveLockPath } from "./runtime-move-lock.ts";
import type { MoveDestination } from "./runtime-move-run.ts";

/**
 * A move to herdr-core whose core another Ovis already serves: refused before this server's herdr is touched (no agent
 * ended, nothing built on the core, no switch asked), when the move is asked for and again under the move's lock.
 */
const facts: HerdrRuntimeFacts = { serving: "herdr", source: "detected", tui: { installed: true, running: true }, app_installed: false, switch_to: "herdr-core", locked: null };
const saved = { HC_SOCKET: process.env["HC_SOCKET"], OVIS_HC_ENV: process.env["OVIS_HC_ENV"], OVIS_HC_BIN: process.env["OVIS_HC_BIN"] };
const undo: (() => void)[] = [];
afterEach(() => {
  for (const step of undo.splice(0).reverse()) step();
  for (const [name, value] of Object.entries(saved)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
});

/**
 * A herdr session of one plain shell, ready to move; the core's socket this server would move to, and what the move did
 * there. `duringBuild` runs as the move builds on the core; `build` replaces the stand-in for where the move builds.
 */
function setup({ duringBuild, build }: { duringBuild?: () => void; build?: MoveServiceOptions["destination"] } = {}) {
  const root = mkdtempSync("/tmp/ovis-move-core-");
  undo.push(() => rmSync(root, { recursive: true, force: true }));
  const socket = join(root, "hc.sock");
  process.env["HC_SOCKET"] = socket;
  delete process.env["OVIS_HC_ENV"];
  const snapshot = { workspaces: [{ workspace_id: "w1", label: "demo" }], tabs: [{ tab_id: "t1", workspace_id: "w1", label: "1", number: 1 }], layouts: [], agents: [],
    panes: [{ pane_id: "p1", tab_id: "t1", workspace_id: "w1", cwd: root, agent: null, agent_status: "unknown" }] } as unknown as SessionSnapshot;
  const did: string[] = [];
  const record = (what: string) => async () => { did.push(what); };
  /** the move let go of what it built with (go()'s end) */
  const closed = Promise.withResolvers<void>();
  /** the move asked to switch */
  const switched = Promise.withResolvers<void>();
  /** the socket each look for an earlier move's terminals was asked of (undefined: the one hc's settings name then) */
  const looked: (string | undefined)[] = [];
  const destination: MoveDestination & { close: () => void } = {
    appArranged: async () => false,
    createWorkspace: async () => { did.push("createWorkspace"); duringBuild?.(); return { workspaceId: "cw", tabId: "ct", paneId: "cp" }; },
    createTab: async () => { did.push("createTab"); return { tabId: "ct", paneId: "cp" }; },
    renameTab: record("renameTab"), split: async () => { did.push("split"); return "cp2"; }, setRatio: record("setRatio"), renamePane: record("renamePane"),
    start: record("start"), confirmResumed: async () => { did.push("confirmResumed"); return true; }, endMove: async (move) => { did.push(`endMove ${move}`); }, close: () => closed.resolve(),
  };
  // the look for an earlier move's terminals: once the test arms it, the look after `skip` more waits for the test, the
  // rest answer at once (a start looks once, then its go() again under the move's lock)
  let armed: { asked: PromiseWithResolvers<void>; held: PromiseWithResolvers<void>; skip: number } | null = null;
  const armLook = (skip = 0) => {
    armed = { asked: Promise.withResolvers<void>(), held: Promise.withResolvers<void>(), skip };
    return armed;
  };
  const state = join(root, "state");
  const service: MoveService = moveService({
    stateDir: state, port: 0, serving: () => "herdr", facts: () => facts, stores: {}, holdsPending: () => false,
    lane: (_pane, task) => Promise.resolve(task()), settleAfterTyping: async () => {}, inputEmpty: async () => null,
    switchRuntime: () => { did.push("switchRuntime"); switched.resolve(); return null; }, accepted: () => true, switching: () => false, lock: { path: moveLockPath(join(root, "herdr.sock")) }, herdrSocket: join(root, "herdr.sock"),
    // the shell is in front of its pane: nothing runs there, so the move is ready at once
    stopDeps: { snapshot: async () => snapshot, processInfo: async () => ({ shell_pid: 10, foreground_process_group_id: 10 }) as PaneProcessInfo, sendKeys: async () => { did.push("sendKeys"); }, signalGroup: () => { did.push("signalGroup"); }, ownGroup: async () => null, terminalGroup: async () => null },
    previousCore: {
      open: async (at) => {
        looked.push(at);
        const look = armed;
        if (look === null) return null;
        if (look.skip > 0) { look.skip--; return null; }
        armed = null;
        look.asked.resolve();
        await look.held.promise;
        return null;
      },
    },
    installer: { offer: () => null, install: async () => {}, command: async () => { did.push("command"); } },
    destination: build ?? (async () => { did.push("build"); return destination; }),
  });
  undo.push(() => { service.cancel(); service.stop(); });
  /** another Ovis takes the core this server would move to */
  const served = () => {
    const release = takeCoreLock(coreEndpoint(socket));
    if (release === null) throw new Error("the core's lock was taken already");
    undo.push(release);
  };
  const revision = async () => ((await service.read()) as Extract<MovePlanResponse, { available: true }>).plan.revision;
  return { service, did, served, revision, armLook, state, socket, closed, switched, root, looked };
}

it("refuses a move whose core another Ovis serves when it is asked for, and touches neither side", async () => {
  const { service, did, served, revision, state } = setup();
  served();
  expect(await service.start(await revision())).toBe("core_served");
  expect(did).toEqual([]);
  expect((await service.read()).status.state).toBe("idle");
  expect(existsSync(state) ? readdirSync(state) : []).toEqual([]);
});

it("refuses it again under the move's lock when another Ovis took the core since it was asked for, before anything is ended or built", async () => {
  const { service, did, served, revision, armLook, state } = setup();
  const shown = await revision();
  const look = armLook();
  const starting = service.start(shown);
  // the move is past its first look at the core, and waits on its look for an earlier move's terminals
  await look.asked.promise;
  served();
  look.held.resolve();
  // the start hands the ready move to go(), which looks again before its first wait: by the start's answer it has refused
  expect(await starting).toBeNull();
  expect((await service.read()).status).toMatchObject({ state: "rolled_back", reason: expect.stringContaining("Another Ovis already serves this herdr-core") });
  expect(did).toEqual([]);
  expect((existsSync(state) ? readdirSync(state) : []).filter((name) => name.startsWith("runtime-move-"))).toEqual([]);
});

it("keeps the core reserved from go() through the switch: another server that tries to take it meanwhile is refused, and the move goes through", async () => {
  const attempts: string[] = [];
  let socketOf = "";
  const { service, did, revision, closed, socket } = setup({
    duringBuild: () => {
      const release = takeCoreLock(coreEndpoint(socketOf));
      attempts.push(release === null ? "refused" : "taken");
      release?.();
    },
  });
  socketOf = socket;
  expect(await service.start(await revision())).toBeNull();
  await closed.promise;
  expect(attempts).toEqual(["refused"]);
  expect(did).toContain("switchRuntime");
  // the terminals it builds are told of the `ovis` command: it is there before them
  expect(did.slice(0, 2)).toEqual(["command", "build"]);
  expect((await service.read()).status.state).toBe("done");
  // asked to switch, it holds the core until this process ends, when the server the switch starts takes it
  expect(takeCoreLock(coreEndpoint(socket))).toBeNull();
});

function bridgingHc(root: string): void {
  // an hc whose `connect` is a line to the socket HC_SOCKET names, as hc's own does
  const bridge = join(root, "bridge.ts");
  writeFileSync(bridge, "const socket = await Bun.connect({ unix: process.env.HC_SOCKET!, socket: { data(_, bytes) { process.stdout.write(bytes); }, close() { process.exit(0); } } });\nfor await (const chunk of Bun.stdin.stream()) socket.write(chunk);\nsocket.end();\n");
  const bin = join(root, "hc");
  writeFileSync(bin, `#!/bin/sh\nif [ "$1" = --version ]; then echo 'hc 0.1.23'; exit 0; fi\nexec '${process.execPath}' '${bridge}'\n`, { mode: 0o755 });
  process.env["OVIS_HC_BIN"] = bin;
}

it("refuses an old executable and an old running destination before starting the move", async () => {
  const { root, socket } = setup();
  const bin = join(root, "hc");
  process.env["OVIS_HC_BIN"] = bin;
  const ran = join(root, "ran");
  writeFileSync(bin, `#!/bin/sh\nif [ "$1" = --version ]; then echo 'hc 0.1.22'; exit 0; fi\ntouch '${ran}'\n`, { mode: 0o755 });
  await expect(coreDestination(root, "old-bin", socket)).rejects.toThrow("herdr-core 0.1.23 or newer");
  expect(existsSync(ran)).toBe(false);
  bridgingHc(root);
  const old = new FakeHcCore({ version: "0.1.22" });
  const listener = await old.listen(socket);
  try {
    await expect(coreDestination(root, "old-core", socket)).rejects.toThrow("herdr-core 0.1.23 or newer");
    expect(old.calls().filter(({ method }) => method !== "hello")).toEqual([]);
  } finally { await listener.close(); }
});

it("builds on the core it reserved, through hc connect's own line, when hc's settings name another core by then", async () => {
  // the real build, its failure (if any) said instead of waited out
  const failed = Promise.withResolvers<string>();
  const { service, revision, armLook, socket, root } = setup({ build: async (stateDir, id, core) => {
    try { return await coreDestination(stateDir, id, core); } catch (error) { failed.resolve(String(error)); throw error; }
  } });
  bridgingHc(root);
  const reserved = new FakeHcCore();
  const other = new FakeHcCore();
  const otherSocket = join(root, "other.sock");
  for (const [core, path] of [[reserved, socket], [other, otherSocket]] as const) {
    const listening = await core.listen(path);
    undo.push(() => { void listening.close(); });
  }
  // the first call either core hears comes on the build's own line (its look at the layout, before it builds)
  const reached = Promise.withResolvers<string>();
  reserved.heard = () => reached.resolve("reserved");
  other.heard = () => reached.resolve("other");
  const shown = await revision();
  // the start's own look passes; go()'s, after it reserved the core, waits
  const look = armLook(1);
  expect(await service.start(shown)).toBeNull();
  // the move holds its core: now the settings name another one, before the move opens its line
  await look.asked.promise;
  process.env["HC_SOCKET"] = otherSocket;
  look.held.resolve();
  expect(await Promise.race([reached.promise, failed.promise.then((reason) => `build failed: ${reason}`)])).toBe("reserved");
  expect(other.log.filter((entry) => entry.what === "call")).toEqual([]);
}, 60_000);

/** an hc in `dir` that answers `--version` as 0.1.23: what discovery runs before a look for an earlier move */
function standInHc(dir: string): void {
  const bin = join(dir, "hc");
  writeFileSync(bin, "#!/bin/sh\necho 'hc 0.1.23'\n", { mode: 0o755 });
  process.env["OVIS_HC_BIN"] = bin;
}

it("looks for an earlier move's terminals on the core it is given, whatever core hc's settings name", async () => {
  const root = mkdtempSync("/tmp/ovis-move-look-");
  undo.push(() => rmSync(root, { recursive: true, force: true }));
  standInHc(root);
  delete process.env["OVIS_HC_ENV"];
  const given = new FakeHcCore();
  given.spawn({ argv: ["/bin/bash"], keep: true, labels: { "ovis.move": "earlier" } });
  const named = new FakeHcCore();
  const givenSocket = join(root, "given.sock");
  const namedSocket = join(root, "named.sock");
  for (const [core, path] of [[given, givenSocket], [named, namedSocket]] as const) {
    const listening = await core.listen(path);
    undo.push(() => { void listening.close(); });
  }
  process.env["HC_SOCKET"] = namedSocket;
  const line = await hcPreviousMoveCore().open(givenSocket);
  if (line === null) throw new Error("no line to the given core");
  try { expect((await line.moved()).map((terminal) => terminal.labels["ovis.move"])).toEqual(["earlier"]); }
  finally { line.close(); }
});

it("makes its last look for an earlier move's terminals on the core it reserved", async () => {
  const { service, revision, armLook, socket, looked } = setup();
  const shown = await revision();
  // the start's own look passes; go()'s, after it reserved the core, waits
  const look = armLook(1);
  expect(await service.start(shown)).toBeNull();
  await look.asked.promise;
  expect(looked.at(-1)).toBe(coreEndpoint(socket).path);
  look.held.resolve();
});
