import { afterAll, beforeAll, describe, expect, it, spyOn } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { corePids, isolatedHcEnv, stopTestCores } from "../../../scripts/test-hc.ts";
import type { ServerMessage } from "../../../packages/protocol/protocol.ts";
import { createNativeClient } from "../../../packages/sdk/core.ts";
import { withTestServer } from "../server-test-helpers.ts";
import { connectionData } from "../core/connections.ts";
import { createTerminalRegistry } from "../core/terminals.ts";
import { ping, workspaceCreate } from "../herdr/client.ts";
import { resetPtyHostForTests, rustSidecar } from "../pty/host.ts";
import { attachableIdentity, sidecarAvailable } from "../herdr/legacy/sidecar.ts";
import { admitted, typingOf } from "../terminal/input-ledger.ts";
import { CoreAttachSession } from "./attach-session.ts";
import { hcVersion } from "./discovery.ts";
import { coreConnection, type RuntimeAgents, startRuntime } from "./runtime.ts";

/** this PC's agents are not read here: herdr-core starts without them */
const noAgents: RuntimeAgents = { adapter: { opencodeTitled: () => [], opencodeRoots: () => [] }, resumeReports: () => null };

/**
 * On herdr-core a pane's live terminal is a stream on the server's own hc connection, so it needs no PTY host:
 * with the host's lookup finding none (its binary named where nothing is), the server still offers the live
 * terminal, and an attach through its terminal registry shows what runs in the pane.
 */
const bin = process.env["OVIS_TEST_HC_BIN"];
const TEST_MS = 60_000;
const WAIT_MS = 10_000;
const MARK = "H05-ready";

describe.skipIf(!bin || process.platform === "win32")("a herdr-core attach where no PTY host can run", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "an-")));
  let env: Record<string, string> = {};
  let pids: number[] = [];
  let runtime: Awaited<ReturnType<typeof startRuntime>> = null;
  const saved = Object.fromEntries(["OVIS_HC_ENV", "OVIS_HC_BIN", "OVIS_RUNTIME", "HERDR_SOCKET", "OVIS_PTY_SIDECAR_BIN"].map((name) => [name, process.env[name]]));

  beforeAll(async () => {
    const version = await hcVersion(bin!, process.env, 10_000);
    if (version === null) throw new Error(`${bin} --version named no hc version`);
    for (const sub of ["state", "config", "run", "home", "ovis-state"]) mkdirSync(join(root, sub), { mode: 0o700 });
    env = isolatedHcEnv(root, { PATH: "/usr/bin:/bin", SHELL: "/bin/sh" });
    process.env["OVIS_HC_ENV"] = JSON.stringify(env);
    process.env["OVIS_HC_BIN"] = bin!;
    process.env["OVIS_RUNTIME"] = "herdr-core";
    // the host's lookup runs its check on this path, which holds nothing: no PTY host
    process.env["OVIS_PTY_SIDECAR_BIN"] = join(root, "no-pty-host");
    resetPtyHostForTests();
    runtime = await startRuntime(join(root, "ovis-state"), noAgents, async () => ({ bin: bin!, version }));
    if (!runtime) throw new Error("the herdr-core runtime did not start");
    pids = await corePids(bin!, env);
  }, TEST_MS);

  afterAll(async () => {
    // each stop is tried whatever the other did; the folder goes only when no core was made in it, or its stop
    // proved nothing left there: a core whose stop did not answer keeps its socket and folder for a later cleanup
    const coreMade = Boolean(env["HC_SOCKET"]);
    let stopped: Awaited<ReturnType<typeof stopTestCores>> | null = null;
    let failed: unknown = null;
    try { await runtime?.stop(); } catch (error) { failed = error; }
    try { if (coreMade) stopped = await stopTestCores(bin!, [{ env, pids }]); } catch (error) { failed ??= error; }
    for (const [name, value] of Object.entries(saved)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
    resetPtyHostForTests();
    if (!coreMade || (stopped !== null && stopped.unproven.length === 0 && stopped.socketsLeft.length === 0)) rmSync(root, { recursive: true, force: true });
    if (failed !== null) throw failed;
    if (stopped !== null) expect({ killed: stopped.killed, unproven: stopped.unproven, socketsLeft: stopped.socketsLeft }).toEqual({ killed: [], unproven: [], socketsLeft: [] });
  }, TEST_MS);

  it("finds no PTY host", () => {
    expect(rustSidecar()).toBeNull();
    expect(sidecarAvailable()).toBe(false);
  });

  it("executes an argv on the same isolated core the SDK sees, without sending it to any terminal", async () => {
    const token = crypto.randomUUID(), bridgeToken = crypto.randomUUID();
    await withTestServer({ token, bridgeToken, registerBridge: false, sidecar: false, machines: true, tailscaleOwner: null }, async server => {
      const client = createNativeClient({ url: `http://127.0.0.1:${server.port}`, token });
      const cwd = join(root, "home");
      const workspace = await client.workspaces.create({ cwd });
      const own = await client.sessions.self({ paneId: workspace.pane_id, cwd });
      expect(own.workspaceId).toBe(workspace.workspace_id);
      const result = await client.exec({ argv: ["/usr/bin/printf", "%s", "test; no shell"], cwd, timeoutSeconds: 5 });
      expect(result).toMatchObject({ code: 0, stdout: "test; no shell", stderr: "", timedOut: false, truncated: false });
      // Loop the PC proxy back to this isolated host using only its bridge credential.
      const url = `http://127.0.0.1:${server.port}`;
      const endpoint = spyOn(server.context.services.core.machines!, "endpoint").mockReturnValue({ url, token: bridgeToken });
      try {
        const remote = createNativeClient({ url, token }, "builder");
        const other = await remote.exec({ argv: ["/usr/bin/printf", "%s", "on builder"], cwd });
        expect(endpoint).toHaveBeenCalledWith("builder");
        expect(other).toMatchObject({ code: 0, stdout: "on builder" });
      } finally { endpoint.mockRestore(); }
      expect((await client.terminals.list()).filter(row => row.workspace_id === own.workspaceId)).toHaveLength(1);
    });
  }, TEST_MS);

  it("recovers a job on the same core after the client closes, including its exit code and terminal output", async () => {
    const token = crypto.randomUUID(), bridgeToken = crypto.randomUUID();
    await withTestServer({ token, bridgeToken, registerBridge: false, sidecar: false, machines: true, tailscaleOwner: null }, async server => {
      const connection = { url: `http://127.0.0.1:${server.port}`, token };
      const cwd = join(root, "home");
      const input = { key: crypto.randomUUID(), argv: ["/bin/sh", "-c", "echo OVIS-JOB-RESULT; exit 7"], cwd };
      const job = await createNativeClient(connection).spawn(input);
      const client = createNativeClient(connection);
      const again = await client.jobs.start(input);
      expect(again.id).toBe(job.id);
      const result = await client.jobs.get(job.id).wait({ waitMs: 5000 });
      expect(result).toMatchObject({ state: "finished", code: 7 });
      expect(result.output).toContain("OVIS-JOB-RESULT");
      expect(await client.jobs.list()).toHaveLength(1);
      const active = await client.spawn({ key: crypto.randomUUID(), argv: ["/bin/sleep", "120"], cwd });
      expect(await active.wait({ waitMs: 10 })).toMatchObject({ state: "running" });
      expect((await client.jobs.waitAll([job.id, active.id], { waitMs: 10 })).map(j => [j.id, j.state]))
        .toEqual([[job.id, "finished"], [active.id, "running"]]);
      await active.cancel();
      expect(await active.wait({ waitMs: 5000 })).toMatchObject({ state: "finished" });
      expect((await job.result()).code).toBe(7);
      const endpoint = spyOn(server.context.services.core.machines!, "endpoint").mockReturnValue({ url: connection.url, token: bridgeToken });
      try {
        const pc = createNativeClient(connection, "build");
        const remote = await pc.spawn({ key: crypto.randomUUID(), argv: ["/usr/bin/printf", "REMOTE-JOB"], cwd });
        const done = await remote.wait({ waitMs: 5000 });
        expect(done).toMatchObject({ state: "finished", code: 0 });
        expect(done.output).toContain("REMOTE-JOB");
        expect(endpoint).toHaveBeenCalledWith("build");
      } finally { endpoint.mockRestore(); }
    });
  }, TEST_MS);

  it("offers the live terminal and streams a pane's screen through the terminal registry", async () => {
    // as the server core decides it (apps/host/core/server-core.ts terminalAttach)
    const identity = attachableIdentity(await ping(), sidecarAvailable());
    expect(identity.terminal_attach).not.toBe(false);
    expect(identity.terminal_mirror).not.toBe(true);

    const made = await workspaceCreate({ cwd: join(root, "home"), label: "no-host" });
    const paneId = made.root_pane.pane_id;
    // one deadline for its exit and its error output, read while it runs; past it the process is killed
    const typed = Bun.spawn([bin!, "send", paneId, `printf 'H05-%s\\n' ready`], { env, stdout: "ignore", stderr: "pipe" });
    const late = Promise.withResolvers<never>();
    const deadline = setTimeout(() => { typed.kill("SIGKILL"); late.reject(new Error(`hc send did not end within ${WAIT_MS}ms`)); }, WAIT_MS);
    try {
      const [exit, stderr] = await Promise.race([Promise.all([typed.exited, new Response(typed.stderr).text()]), late.promise]);
      expect({ exit, stderr }).toEqual({ exit: 0, stderr: "" });
    } finally { clearTimeout(deadline); }

    const frames: ServerMessage[] = [];
    const painted = () => frames.flatMap((frame) => frame.type === "pty-data" ? [frame.data] : []).join("");
    const shown = Promise.withResolvers<void>();
    const client = {
      data: connectionData({ deviceId: undefined, readOnly: false }), readyState: WebSocket.OPEN, getBufferedAmount: () => 0,
      send(raw: string) {
        const frame = JSON.parse(raw) as ServerMessage;
        frames.push(frame);
        if (frame.type === "pty-data" && frame.flow) registry.terminalFrames["pty-ack"](client, { type: "pty-ack", pane_id: paneId, stream_id: frame.flow.stream_id, offset: frame.flow.offset });
        if (painted().includes(MARK)) shown.resolve();
        return raw.length;
      },
      close() {},
    };
    const registry = createTerminalRegistry({
      options: {}, clients: new Set([client]), stopped: () => false,
      terminalAttach: async () => identity.terminal_attach !== false,
      holdFor: 0, heldRetry: 0, retryFor: 0, relookupFor: 5_000,
      holdPending() {}, holdPendingPane() {}, attached() {}, inputReady() {}, end() {},
    });
    try {
      await registry.terminalFrames.attach(client, { type: "attach", pane_id: paneId, cols: 80, rows: 24, flow_control: "ack" });
      const deadline = setTimeout(() => shown.reject(new Error(`no ${MARK} within ${WAIT_MS}ms; painted: ${JSON.stringify(painted().slice(-400))}`)), WAIT_MS);
      try { await shown.promise; } finally { clearTimeout(deadline); }
      expect(frames.filter((frame) => frame.type === "error" || frame.type === "pty-exit")).toEqual([]);
      // a stream on the server's hc connection, not a mirror of the pane's screen, which would show the same text
      expect(registry.sight(client, paneId).pty).toBeInstanceOf(CoreAttachSession);
    } finally {
      registry.closeAttachment(paneId);
      registry.conversations.stop();
    }
  }, TEST_MS);

  for (const alternate of [false, true]) it(`a late viewer sees stationary cells and live updates on the ${alternate ? "alternate" : "main"} screen after 128 KiB`, async () => {
    const { root_pane: { pane_id: pane } } = await workspaceCreate({ cwd: join(root, "home"), label: "late-view" });
    const hc = coreConnection();
    const viewer = (readOnly: boolean) => {
      let output = "";
      const ready = Promise.withResolvers<void>(), filled = Promise.withResolvers<void>(), live = Promise.withResolvers<void>();
      const client = {
        data: connectionData({ deviceId: undefined, readOnly }), readyState: WebSocket.OPEN, getBufferedAmount: () => 0,
        send(raw: string) {
          const frame = JSON.parse(raw) as ServerMessage;
          if (frame.type === "input-ready" && frame.ready !== false) ready.resolve();
          if (frame.type === "pty-data") {
            output += frame.data;
            if (frame.flow) registry.terminalFrames["pty-ack"](client, { type: "pty-ack", pane_id: pane, ...frame.flow });
            if (output.includes("FILL-DONE")) filled.resolve();
            if (output.includes("AFTER-JOIN")) live.resolve();
          }
          return raw.length;
        },
        close() {},
      };
      return { client, ready: ready.promise, filled: filled.promise, live: live.promise, output: () => output };
    };
    const a = viewer(false), b = viewer(true);
    const registry = createTerminalRegistry({
      options: {}, clients: new Set([a.client, b.client]), stopped: () => false, terminalAttach: async () => true,
      holdFor: 0, heldRetry: 0, retryFor: 0, relookupFor: WAIT_MS,
      holdPending() {}, holdPendingPane() {}, attached() {}, inputReady() {}, end() {},
    });
    const late = Promise.withResolvers<never>();
    const timer = setTimeout(() => late.reject(new Error(`missing paint or live data (A ${a.output().length}, B ${b.output().length})`)), WAIT_MS);
    try {
      await registry.terminalFrames.attach(a.client, { type: "attach", pane_id: pane, cols: 80, rows: 24, flow_control: "ack" });
      await Promise.race([a.ready, late.promise]);
      const text = `printf '${alternate ? "\\033[?1049h" : ""}\\033[2J\\033[HSTATIONARY-%s' TITLE; `
        + "awk 'BEGIN {for(i=0;i<24000;i++) printf \"\\033[2;1Hx\"}'; printf '\\033[3;1HFILL-%s' DONE; read line; printf '\\033[4;1HAFTER-%s' JOIN; exit 0";
      await hc.call("terminal.send", { terminal: pane, text });
      await Promise.race([a.filled, late.promise]);
      expect(a.output().length).toBeGreaterThan(128 * 1024);
      await registry.terminalFrames.attach(b.client, { type: "attach", pane_id: pane, cols: 31, rows: 12, keep_size: true, flow_control: "ack" });
      await Promise.race([b.ready, late.promise]);
      expect(b.output().includes("STATIONARY-TITLE")).toBe(true);
      expect(b.output().includes("FILL-DONE")).toBe(true);
      expect(await hc.call("terminal.get", { terminal: pane })).toMatchObject({ cols: 80, rows: 24 });
      expect(registry.sight(b.client, pane).pty).toBe(registry.sight(a.client, pane).pty);
      const writer = typingOf(a.client.data.connectionId);
      const sent = await admitted(pane, writer, () => undefined, async () => registry.sight(a.client, pane).write("\r"));
      expect(sent).toBe(true);
      await Promise.race([Promise.all([a.live, b.live]), late.promise]);
      for (const view of [a, b]) {
        expect(view.output().match(/STATIONARY-TITLE/g)).toHaveLength(1);
        expect(view.output().match(/AFTER-JOIN/g)).toHaveLength(1);
      }
    } finally {
      clearTimeout(timer);
      registry.closeAttachments();
      registry.conversations.stop();
    }
  }, TEST_MS);

  it("opens a terminal with all the history hc keeps, past the 2,000 lines an attach once replayed", async () => {
    // at 80 columns hc's default 5 MiB keeps about 7,000 rows: all 5,000 lines are still there
    const { address } = await coreConnection().call("terminal.run", { argv: ["sh", "-c", "read go; seq -f 'L%05g' 1 5000; echo printed-5000; exec sleep 900"] });
    /** a viewer's attach at 80x24; `ready` sees what it has heard, `paintEnded` whether hc's first paint is over */
    const view = async (ready: (heard: string, paintEnded: boolean, session: CoreAttachSession) => boolean): Promise<string> => {
      let heard = "";
      let paintEnded = false;
      const done = Promise.withResolvers<string>();
      const check = () => { if (ready(heard, paintEnded, session)) done.resolve(heard); };
      const session: CoreAttachSession = new CoreAttachSession({
        hc: coreConnection(), terminal: address, cols: 80, rows: 24,
        onData: (data) => { heard += data; check(); },
        onPaintEnd: () => { paintEnded = true; check(); },
        onExit: () => done.reject(new Error(`the attach ended; heard ${JSON.stringify(heard.slice(-400))}`)),
      });
      const deadline = setTimeout(() => done.reject(new Error(`not ready within ${WAIT_MS}ms; heard ${JSON.stringify(heard.slice(-400))}`)), WAIT_MS);
      try {
        return await done.promise;
      } finally {
        clearTimeout(deadline);
        session.kill();
        await session.exited;
      }
    };
    // the first viewer sizes the terminal to 80x24, then lets the program print and hears it end
    let started = false;
    await view((heard, paintEnded, session) => {
      if (paintEnded && !started) {
        started = true;
        session.write("\r");
      }
      return heard.includes("printed-5000");
    });
    const painted = await view((_heard, paintEnded) => paintEnded);
    expect([painted.includes("L00001"), painted.includes("L02999"), painted.includes("L05000")]).toEqual([true, true, true]);
  }, TEST_MS);
});
