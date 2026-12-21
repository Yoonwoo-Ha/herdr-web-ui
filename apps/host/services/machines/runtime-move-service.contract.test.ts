import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { corePids, isolatedHcEnv, stopTestCores } from "../../../../scripts/test-hc.ts";
import { privateTestHerdr } from "../../../../scripts/test-herdr.ts";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MovePlan } from "../../../../packages/protocol/runtime-move.ts";
import { paneSendText, paneSplit, sessionSnapshot, tabCreate, workspaceClose, workspaceCreate } from "../../herdr/client.ts";
import { HcConnection } from "../../../../packages/hc/connection.ts";
import { spawnHcConnect } from "../../herdr-core/hc-connect.ts";
import { planMove } from "./runtime-move.ts";
import { runMove } from "./runtime-move-run.ts";
import { archiveJournal, readJournal } from "./runtime-move-journal.ts";

/** sets the last move's journal aside before the next, as start() does with the one it showed */
const setAside = (stateDir: string, port: number): void => {
  const last = readJournal(stateDir, port);
  if (last) expect(archiveJournal(stateDir, port, { id: last.id, state: last.state })).toBe("archived");
};
import { coreDestination, herdrSource } from "./runtime-move-service.ts";
import { startCoreWire } from "../../herdr-core/core-wire.ts";
import type { HerdrRuntimeFacts } from "../../../../packages/protocol/machines.ts";
import type { MovePlanResponse, MoveStatus } from "../../../../packages/protocol/runtime-move.ts";
import type { RuntimeService } from "../../herdr-core/runtime-choice.ts";
import { createServer } from "../../index.ts";
import { herdrRpc } from "../../herdr/client.ts";
import { coreEndpoint } from "../../herdr-core/core-lock.ts";
import { hcEnv } from "../../herdr-core/runtime.ts";
import { coreSocket } from "../../../../packages/hc/core-socket.ts";

/** the core a move reserves and builds on: the one this run's hc settings name, resolved as the reservation resolves it */
const reservedCore = (): string => coreEndpoint(coreSocket({ env: hcEnv() ?? process.env }).path).path;

const bin = process.env["OVIS_TEST_HC_BIN"];
const TEST_MS = 60_000;

describe.skipIf(!bin)("move of herdr's session to a real herdr-core", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "mv-")));
  const stateDir = join(root, "ovis-state");
  // set only once the core's own folders exist: afterAll stops a core only through it
  let env: Record<string, string> = {};
  /** the core and holder this test started, read right after the start */
  let pids: number[] = [];
  let hc: HcConnection | null = null;
  let workspace: string | null = null;
  const originalHcEnv = process.env["OVIS_HC_ENV"];
  const originalHcBin = process.env["OVIS_HC_BIN"];

  beforeAll(async () => {
    for (const sub of ["state", "config", "run", "ovis-state", "home", "bin"]) mkdirSync(join(root, sub), { mode: 0o700 });
    // a stand-in agent first on the core's PATH: an agent the move starts there is never a real CLI
    // A native session record is required even when the requested ID is on the command line.
    writeFileSync(join(root, "bin", "claude"), `#!/bin/bash
export CLAUDE_CONFIG_DIR="${root}/home/.claude"
mkdir -p "$CLAUDE_CONFIG_DIR/sessions"
if [ -r /proc/$$/stat ]; then birth=$(awk '{print $22}' /proc/$$/stat); else birth=$(LC_ALL=C TZ=UTC ps -o lstart= -p $$); fi
printf '{"pid":%s,"procStart":"%s","kind":"interactive","sessionId":"%s"}' "$$" "$birth" "$2" > "$CLAUDE_CONFIG_DIR/sessions/$$.json"
exec -a claude /bin/bash -c 'if [ "$1" = refused ]; then sleep 2; exit 1; fi; while :; do sleep 60; done' claude "$2"
`);
    chmodSync(join(root, "bin", "claude"), 0o755);
    // and on the PATH of the login shell the move's panes start from: Debian's /etc/profile sets a PATH of its own
    writeFileSync(join(root, "home", ".profile"), `export PATH="${join(root, "bin")}:$PATH"\n`);
    env = isolatedHcEnv(root, { PATH: `${join(root, "bin")}:/usr/bin:/bin`, SHELL: "/bin/bash", OVIS_HC_BIN: bin! });
    process.env["OVIS_HC_ENV"] = JSON.stringify(env);
    process.env["OVIS_HC_BIN"] = bin!;
    const started = Bun.spawn([bin!, "server", "start"], { env, stdout: "ignore", stderr: "pipe" });
    expect({ exit: await started.exited, stderr: await new Response(started.stderr).text() }).toMatchObject({ exit: 0 });
    pids = await corePids(bin!, env);
    hc = new HcConnection(() => spawnHcConnect(bin!, env));
  }, TEST_MS);

  /** ends what a test's move built, once the core lists none of it live: a move after it is refused while any is */
  const endBuilt = async (addresses: readonly string[]) => {
    for (const address of addresses) await hc!.call("terminal.kill", { terminal: address });
    for (const deadline = Date.now() + 10_000; ;) {
      const left = (await hc!.call("terminal.list", { all: true })).terminals.filter((terminal) => terminal.state === "live" && addresses.includes(terminal.address));
      if (left.length === 0) return;
      if (Date.now() > deadline) throw new Error(`still live on herdr-core: ${left.map((terminal) => terminal.address).join(", ")}`);
    }
  };

  afterAll(async () => {
    hc?.close();
    // a core that had to be killed, a pid left that is not proven its own, or a socket left, is a leak: it fails the suite (the hook outlasts the stop's 10 s wait)
    const { killed, unproven, socketsLeft } = await stopTestCores(bin!, [{ env, pids }]);
    if (workspace) await workspaceClose(workspace);
    if (originalHcEnv === undefined) delete process.env["OVIS_HC_ENV"]; else process.env["OVIS_HC_ENV"] = originalHcEnv;
    if (originalHcBin === undefined) delete process.env["OVIS_HC_BIN"]; else process.env["OVIS_HC_BIN"] = originalHcBin;
    rmSync(root, { recursive: true, force: true });
    expect({ killed, unproven, socketsLeft }).toEqual({ killed: [], unproven: [], socketsLeft: [] });
  }, TEST_MS);

  it("builds every workspace, tab and split on herdr-core, and ends all of it when the switch is refused", async () => {
    const left = join(root, "left");
    const right = join(root, "right");
    const logs = join(root, "logs");
    for (const dir of [left, right, logs]) mkdirSync(dir);
    const created = await workspaceCreate({ cwd: left, label: "moved" });
    workspace = created.workspace.workspace_id;
    const down = await paneSplit(created.root_pane.pane_id, "down", false);
    const tab = await tabCreate({ workspaceId: workspace, cwd: logs, label: "logs" });
    // the split's shell starts where the first pane is; its folder in the plan is the one asked of the move
    const full = await planMove(await sessionSnapshot(), { findResume: async () => null, processInfo: async () => undefined, inputEmpty: async () => null, holdsPending: () => false });
    const ours = new Set([created.root_pane.pane_id, down.pane_id, tab.root_pane.pane_id]);
    const plan: MovePlan = {
      ready: true,
      revision: full.revision,
      workspaces: full.workspaces.filter((entry) => entry.workspace_id === workspace),
      panes: full.panes.filter((pane) => ours.has(pane.pane_id)).map((pane) => ({ ...pane, cwd: pane.pane_id === down.pane_id ? right : pane.cwd, verdict: { kind: "shell" } })),
    };
    const moved = async (id: string) => (await hc!.call("terminal.list", { labels: { "ovis.move": id }, all: true })).terminals.filter((terminal) => terminal.state === "live");

    const refusedDestination = await coreDestination(stateDir, "refused-move", reservedCore());
    try {
      const journal = await runMove(stateDir, 7421, "refused-move", plan, herdrSource(() => false, async () => null, (_pane, task) => Promise.resolve(task())), refusedDestination, { switchRuntime: () => "locked" });
      expect([journal.state, journal.reason]).toEqual(["rolled_back", "switch_refused: locked"]);
      expect(await moved("refused-move")).toEqual([]);
    } finally { refusedDestination.close(); }

    const destination = await coreDestination(stateDir, "kept-move", reservedCore());
    try {
      // a new move sets the last one's journal aside first, as start() does: a move never writes over another's
      setAside(stateDir, 7421);
      const journal = await runMove(stateDir, 7421, "kept-move", plan, herdrSource(() => false, async () => null, (_pane, task) => Promise.resolve(task())), destination, { switchRuntime: () => null });
      expect(journal.state).toBe("committed");
    } finally { destination.close(); }
    const terminals = await moved("kept-move");
    expect(terminals.map((terminal) => terminal.cwd).sort()).toEqual([left, logs, right].sort());
    const labels = terminals.map((terminal) => terminal.labels ?? {});
    expect(new Set(labels.map((entry) => entry["herdr.space"])).size).toBe(1);
    expect(labels.map((entry) => entry["ovis.tab"] ?? "").sort()).toEqual(["1", "1", "logs"].sort());
    const layout = (await hc!.call("doc.get", { name: "ovis-layout" })).value as { workspaces: { tabs: { root: { split?: string } }[] }[] };
    expect(layout.workspaces[0]?.tabs[0]?.root.split).toBe("down");
    expect((await sessionSnapshot()).panes.filter((pane) => ours.has(pane.pane_id))).toHaveLength(3);
    await endBuilt(terminals.map((terminal) => terminal.address));
  }, TEST_MS);

  // The route moves a whole herdr session: a pane another run left at work in the shared test session (one killed before
  // its cleanup, say) would hold every move here at "waiting". These run on a herdr session of their own, while the
  // session the process would otherwise use is a disposable stand-in for the shared one, with a pane left at work in it.
  describe("through the route, on a herdr session of its own", () => {
    let shared: Awaited<ReturnType<typeof privateTestHerdr>> | null = null;
    let own: Awaited<ReturnType<typeof privateTestHerdr>> | null = null;
    const entered = process.env["HERDR_SOCKET"];
    const restore = (value: string | undefined) => { if (value === undefined) delete process.env["HERDR_SOCKET"]; else process.env["HERDR_SOCKET"] = value; };
    beforeAll(async () => {
      shared = await privateTestHerdr(join(root, "s"));
      own = await privateTestHerdr(join(root, "o"));
      const left = await workspaceCreate({ cwd: root, label: "another-run" }, shared.socket);
      await herdrRpc("pane.report_agent", { pane_id: left.root_pane.pane_id, source: "manual", agent: "codex", state: "working" }, shared.socket);
      process.env["HERDR_SOCKET"] = shared.socket;
    }, TEST_MS);
    afterAll(async () => {
      restore(entered);
      const stops = await Promise.allSettled([own?.stop(), shared?.stop()]);
      for (const stop of stops) if (stop.status === "rejected") throw stop.reason;
    }, TEST_MS);
    const onOwnHerdr = async <T>(run: () => Promise<T>): Promise<T> => {
      const before = process.env["HERDR_SOCKET"];
      process.env["HERDR_SOCKET"] = own!.socket;
      try { return await run(); } finally { restore(before); }
    };

    const facts: HerdrRuntimeFacts = { serving: "herdr", source: "detected", tui: { installed: true, running: true }, app_installed: false, switch_to: "herdr-core", locked: null };
    async function viaRoute(answer: { ok: true } | { ok: false; status: number; code: string; message: string }) {
      const asked: unknown[] = [];
      const runtimeService: RuntimeService = { facts: () => facts, request: (target) => { asked.push(target); return answer; } };
      const server = createServer({ port: 0, hostname: "127.0.0.1", token: "test-move-route", stateDir: mkdtempSync(join(root, "route-")), runtimeService });
      const headers = { authorization: "Bearer test-move-route", "content-type": "application/json", "x-herdr-update": "1" };
      const read = async () => (await (await fetch(`http://127.0.0.1:${server.port}/api/runtime/move`, { headers })).json()) as Extract<MovePlanResponse, { available: true }>;
      const statusUntil = async (done: (status: MoveStatus) => boolean): Promise<MoveStatus> => {
        for (const deadline = Date.now() + 30_000; ;) {
          const { status } = await read();
          if (done(status)) return status;
          if (Date.now() > deadline) throw new Error(`the move's status stayed ${JSON.stringify(status)}`);
          await Bun.sleep(100);
        }
      };
      const created = await workspaceCreate({ cwd: root, label: "route" });
      const pane = created.root_pane.pane_id;
      await herdrRpc("pane.report_agent", { pane_id: pane, source: "manual", agent: "codex", state: "working" });
      try {
        const { plan } = await read();
        expect((await fetch(`http://127.0.0.1:${server.port}/api/runtime/move`, { method: "POST", headers, body: JSON.stringify({ revision: plan.revision }) })).status).toBe(202);
        expect((await read()).status.state).toBe("waiting");
        await herdrRpc("pane.release_agent", { pane_id: pane, source: "manual", agent: "codex" });
        const status = await statusUntil((now) => now.state !== "waiting" && now.state !== "moving");
        return { status, asked, pane };
      } finally {
        await server.stop();
        await workspaceClose(created.workspace.workspace_id).catch(() => undefined);
      }
    }
    const live = async () => (await hc!.call("terminal.list", { all: true })).terminals.filter((terminal) => terminal.state === "live" && terminal.labels?.["ovis.move"]);

    it("waits for a pane at work, goes once it is done, builds everything on herdr-core and switches", () => onOwnHerdr(async () => {
      const before = new Set((await live()).map((terminal) => terminal.address));
      const { status, asked } = await viaRoute({ ok: true });
      expect(status).toEqual({ state: "done" });
      expect(asked).toEqual(["herdr-core"]);
      const built = (await live()).filter((terminal) => !before.has(terminal.address));
      expect(built.length).toBe((await sessionSnapshot()).panes.length + 1);
      await endBuilt(built.map((terminal) => terminal.address));
    }), TEST_MS);

    it("ends everything it built on herdr-core when the launcher refuses the switch, and leaves herdr as it was", () => onOwnHerdr(async () => {
      const before = new Set((await live()).map((terminal) => terminal.address));
      const panesBefore = (await sessionSnapshot()).panes.length;
      const { status, asked, pane } = await viaRoute({ ok: false, status: 409, code: "runtime_locked", message: "locked" });
      expect(status).toMatchObject({ state: "rolled_back", reason: "switch_refused: locked" });
      expect(asked).toEqual(["herdr-core"]);
      expect((await live()).filter((terminal) => !before.has(terminal.address))).toEqual([]);
      expect((await sessionSnapshot()).panes.length).toBe(panesBefore);
      expect(pane).not.toBe("");
    }), TEST_MS);

    // the desktop app's server: herdr-core, locked, with HERDR_SOCKET naming another herdr (a stand-in for its own
    // adapter); the import reads the herdr whose socket it is given
    it("imports herdr's own session into the desktop app's core with no switch, and builds no second copy", async () => {
      const desktop: HerdrRuntimeFacts = { serving: "herdr-core", source: "env", tui: { installed: true, running: true }, app_installed: false, switch_to: null, locked: "desktop" };
      const asked: unknown[] = [];
      const runtimeService: RuntimeService = { facts: () => desktop, request: (target) => { asked.push(target); return { ok: false, status: 409, code: "runtime_locked", message: "the desktop app always serves its own herdr-core" }; } };
      const work = join(root, "imported");
      mkdirSync(work);
      const created = await workspaceCreate({ cwd: work, label: "imported" }, own!.socket);
      const ownPanes = (await sessionSnapshot(own!.socket)).panes.length;
      const server = createServer({ port: 0, hostname: "127.0.0.1", token: "test-import", stateDir: mkdtempSync(join(root, "import-")), runtimeService, herdrImport: { source: () => own!.socket, core: reservedCore } });
      const headers = { authorization: "Bearer test-import", "content-type": "application/json", "x-herdr-update": "1" };
      const url = `http://127.0.0.1:${server.port}/api/runtime/move`;
      const read = async () => (await (await fetch(url, { headers })).json()) as Extract<MovePlanResponse, { available: true }> & { mode?: string };
      const before = new Set((await live()).map((terminal) => terminal.address));
      try {
        const shown = await read();
        expect([shown.available, shown.mode]).toEqual([true, "import"]);
        expect(shown.plan.workspaces.map((workspace) => workspace.name)).toContain("imported");
        expect(shown.plan.panes.length).toBe(ownPanes);
        expect((await fetch(url, { method: "POST", headers, body: JSON.stringify({ revision: shown.plan.revision }) })).status).toBe(202);
        // each read is a round trip to the server, which runs the import meanwhile: read until it says done, bounded
        for (const deadline = Date.now() + 30_000; (await read()).status.state !== "done";) {
          if (Date.now() > deadline) throw new Error(`the import's status stayed ${JSON.stringify((await read()).status)}`);
        }
        expect(asked).toEqual([]);
        const built = (await live()).filter((terminal) => !before.has(terminal.address));
        expect(built.length).toBe(ownPanes);
        expect(built.map((terminal) => terminal.cwd)).toContain(work);
        // herdr is read only: its panes are where they were
        expect((await sessionSnapshot(own!.socket)).panes.length).toBe(ownPanes);
        const again = await fetch(url, { method: "POST", headers, body: JSON.stringify({ revision: (await read()).plan.revision }) });
        expect([again.status, ((await again.json()) as { error?: { code: string } }).error?.code]).toEqual([409, "previous_move_running"]);
        await endBuilt(built.map((terminal) => terminal.address));
      } finally {
        await server.stop();
        await workspaceClose(created.workspace.workspace_id, own!.socket).catch(() => undefined);
      }
    }, TEST_MS);

  });

  // a resumed agent in a split whose folder is gone: its shell starts home, not in the first pane's folder,
  // and the move goes on only once the agent runs the conversation it was given
  async function resumeInSplit(session: string) {
    const left = join(root, `left-${session}`);
    mkdirSync(left);
    const move = `split-${session}`;
    const plan: MovePlan = {
      ready: true, revision: "r",
      workspaces: [{ workspace_id: "w", name: move, tabs: [{ tab_id: "t", name: "1", root: { split: "right", ratio: 0.5, first: { pane: "x1" }, second: { pane: "x2" } } }] }],
      panes: [
        { pane_id: "x1", cwd: left, name: null, verdict: { kind: "shell" } },
        { pane_id: "x2", cwd: null, name: null, verdict: { kind: "resume", agent: "claude", session_id: session, argv: ["claude", "--resume", session], ended: true } },
      ],
    };
    const source = { pane: async () => null, holdsPending: () => false, inputEmpty: async () => true, sendExit: async () => { throw new Error("no exit is typed"); }, runsConversation: async () => false, start: async () => { throw new Error("nothing restarts in herdr"); } };
    const destination = await coreDestination(stateDir, move, reservedCore());
    try {
      setAside(stateDir, 7421);
      const journal = await runMove(stateDir, 7421, move, plan, source, destination, { switchRuntime: () => null });
      const terminals = (await hc!.call("terminal.list", { labels: { "ovis.move": move }, all: true })).terminals;
      return { journal, terminals };
    } finally { destination.close(); }
  }

  it("starts a split whose folder is gone in the home folder, and switches once the agent runs its conversation", async () => {
    const { journal, terminals } = await resumeInSplit("019c95d1-7730-7000-8000-000000001122");
    expect(journal.state).toBe("committed");
    const live = terminals.filter((terminal) => terminal.state === "live");
    expect(live.map((terminal) => terminal.cwd).sort()).toEqual([join(root, "left-019c95d1-7730-7000-8000-000000001122"), homedir()].sort());
    // the resumed agent's pane carries the move's own labels and no other: nothing reads another
    const ovisLabels = (terminal: (typeof live)[number]) => Object.keys(terminal.labels ?? {}).filter((key) => key.startsWith("ovis.")).sort();
    expect(live.map(ovisLabels)).toEqual([ovisLabels(live[0]!), ovisLabels(live[0]!)]);
    await endBuilt(live.map((terminal) => terminal.address));
  }, TEST_MS);

  it("rolls back when the agent started on herdr-core comes up, then refuses its conversation and quits", async () => {
    const { journal, terminals } = await resumeInSplit("refused");
    expect([journal.state, journal.reason]).toEqual(["rolled_back", "resume_unconfirmed"]);
    expect(terminals.filter((terminal) => terminal.state === "live")).toEqual([]);
  }, TEST_MS);

  // the person switched back to herdr after a move: its terminals still run on herdr-core
  it("refuses a second move while an earlier move's terminals live, and ends only this server's own shells with a plain shell in front, after a confirm", async () => {
    const runtimeService: RuntimeService = { facts: () => ({ serving: "herdr", source: "detected", tui: { installed: true, running: true }, app_installed: false, switch_to: "herdr-core", locked: null }), request: () => ({ ok: true }) };
    const serverState = mkdtempSync(join(root, "route-"));
    const server = createServer({ port: 0, hostname: "127.0.0.1", token: "test-move-previous", stateDir: serverState, runtimeService });
    try {
      // this server's own move (its journal in its state folder), and one another Ovis made to the same herdr-core
      const dirs = Object.fromEntries(["idle", "sleeping", "replaced", "scripted", "other"].map((name) => [name, join(root, `earlier-${name}`)]));
      for (const dir of Object.values(dirs)) mkdirSync(dir);
      const shellsPlan = (move: string, cwds: string[]): MovePlan => {
        const ids = cwds.map((_cwd, index) => `${move}-${index}`);
        const tree = ids.slice(1).reduce<MovePlan["workspaces"][number]["tabs"][number]["root"]>((node, pane) => ({ split: "right", ratio: 0.5, first: node, second: { pane } }), { pane: ids[0]! });
        return { ready: true, revision: "r", workspaces: [{ workspace_id: move, name: move, tabs: [{ tab_id: `${move}-t`, name: "1", root: tree }] }], panes: ids.map((pane_id, index) => ({ pane_id, cwd: cwds[index]!, name: null, verdict: { kind: "shell" } })) };
      };
      const commit = async (state: string, port: number, move: string, cwds: string[]) => {
        const destination = await coreDestination(state, move, reservedCore());
        try {
          const source = herdrSource(() => false, async () => null, (_pane, task) => Promise.resolve(task()));
          expect((await runMove(state, port, move, shellsPlan(move, cwds), source, destination, { switchRuntime: () => null })).state).toBe("committed");
        } finally { destination.close(); }
      };
      await commit(serverState, server.port!, "own-move", [dirs.idle!, dirs.sleeping!, dirs.replaced!, dirs.scripted!]);
      await commit(stateDir, 7999, "other-move", [dirs.other!]);
      const live = async () => (await hc!.call("terminal.list", { all: true })).terminals.filter((terminal) => terminal.state === "live" && terminal.labels?.["ovis.move"]);
      const at = async (cwd: string) => (await live()).find((terminal) => terminal.cwd === cwd)!;

      // typed into a shell as a person would, through the core's own adapter; the core's report of what is in front is awaited
      const events = new HcConnection(() => spawnHcConnect(bin!, env));
      const wire = startCoreWire(events, join(root, "type.sock"));
      try {
        const type = async (address: string, line: string, front: (data: { pid?: number; name?: string; argv?: string[] }) => boolean) => {
          const seen = Promise.withResolvers<void>();
          let pending = "";
          await events.open("events.subscribe", { terminal: address }, {
            onData: (payload) => {
              pending += Buffer.from(payload).toString();
              for (let at = pending.indexOf("\n"); at !== -1; at = pending.indexOf("\n")) {
                const note = JSON.parse(pending.slice(0, at)) as { params?: { type?: string; data?: { pid?: number; name?: string; argv?: string[] } } };
                pending = pending.slice(at + 1);
                if (note.params?.type === "foreground" && front(note.params.data ?? {})) seen.resolve();
              }
            },
            onClose: () => seen.reject(new Error(`the event stream ended before ${line} was in front`)),
          });
          await paneSendText(address, `${line}\r`, wire.address);
          await seen.promise;
        };
        await type((await at(dirs.sleeping!)).address, "sleep 900", (data) => data.name === "sleep");
        // the shell's own pid, so no longer a shell: a program it was replaced by, and a shell running a command string
        const replaced = await at(dirs.replaced!);
        await type(replaced.address, "exec sleep 901", (data) => data.pid === replaced.pid && data.name === "sleep");
        const scripted = await at(dirs.scripted!);
        await type(scripted.address, "exec sh -c 'sleep 902; true'", (data) => data.pid === scripted.pid && data.argv?.[1] === "-c");
      } finally { await wire.stop(); events.close(); }

      const headers = { authorization: "Bearer test-move-previous", "content-type": "application/json", "x-herdr-update": "1" };
      const url = `http://127.0.0.1:${server.port}/api/runtime/move`;
      const read = async () => (await (await fetch(url, { headers })).json()) as Extract<MovePlanResponse, { available: true }>;
      const post = async (path: string, body: unknown) => { const response = await fetch(`${url}${path}`, { method: "POST", headers, body: JSON.stringify(body) }); return [response.status, await response.json()] as [number, Record<string, unknown> & { error?: { code: string } }]; };
      const before = await read();
      // hc lists terminals in the order it made them: compared by folder
      type Left = { checked?: boolean; shells?: number; running?: { command: string; cwd: string }[]; others?: number };
      const byCwd = (a: { cwd: string }, b: { cwd: string }) => a.cwd.localeCompare(b.cwd);
      const sorted = (previous: unknown): Left => { const left = previous as Left; return left.running ? { ...left, running: [...left.running].sort(byCwd) } : left; };
      expect(sorted(before.previous)).toEqual({ checked: true, shells: 1, running: [
        { command: "sleep", cwd: dirs.sleeping! }, { command: "sleep", cwd: dirs.replaced! }, { command: "sh", cwd: dirs.scripted! },
      ].sort(byCwd), others: 1 });
      expect((await post("", { revision: before.plan.revision })).map((part, index) => index === 0 ? part : (part as { error?: { code: string } }).error?.code)).toEqual([409, "previous_move_running"]);

      // the confirm names what it ends, and ends exactly that
      const [offered, offer] = await post("/end-previous", {});
      expect([offered, (offer as { shells?: unknown }).shells]).toEqual([200, [{ cwd: dirs.idle }]]);
      const [confirmed, result] = await post("/end-previous", { token: offer["token"] });
      expect(confirmed).toBe(200);
      expect({ ended: result["ended"], skipped: result["skipped"], previous: sorted(result["previous"]) }).toEqual({ ended: 1, skipped: 0, previous: { ...sorted(before.previous), shells: 0 } });
      const byText = (a: string, b: string) => a.localeCompare(b);
      expect((await live()).map((terminal) => terminal.cwd).sort(byText)).toEqual([dirs.sleeping!, dirs.replaced!, dirs.scripted!, dirs.other!].sort(byText));
      expect((await post("/end-previous", { token: offer["token"] }))[1].error?.code).toBe("no_offer");
      await endBuilt((await live()).map((terminal) => terminal.address));
      expect((await read()).previous).toBeUndefined();
    } finally { await server.stop(); }
  }, TEST_MS);
});
