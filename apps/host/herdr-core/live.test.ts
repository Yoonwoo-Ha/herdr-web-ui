import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HC_METHODS } from "../../../scripts/hc-types.ts";
import { corePids, stopTestCores } from "../../../scripts/test-hc.ts";
import { herdrRpc, paneMoveBeside, paneMoveToNewTab, paneProcessInfo, paneRead, paneSendKeys, paneSendText, ping, sessionSnapshot, tabRename, workspaceClose, workspaceCreate, workspaceRename } from "../herdr/client.ts";
import { createServer } from "../index.ts";
import { startCoreWire } from "./core-wire.ts";
import { CoreAttachSession, PAINT_END } from "./attach-session.ts";
import { encodeChord } from "./key-encoding.ts";
import { KeyModeTracker } from "./key-modes.ts";
import { HcConnection } from "../../../packages/hc/connection.ts";
import { spawnHcConnect } from "./hc-connect.ts";
import { listHcMachines } from "./machine-bridge.ts";
import { MachineScopedConnection } from "./machine-scope.ts";
import { startShellAgent } from "../agents/shell-agents.ts";
import { shellCommandLine } from "../platform/shell-quote.ts";
import { ownTerminals } from "../../../packages/hc/own-terminals.ts";
import { buildSnapshot } from "../../../packages/hc/snapshot.ts";
import type { HerdrPane, ServerMessage } from "../../../packages/protocol/protocol.ts";

/**
 * The hc client against a real hc, in a core of its own: a session name and state, config and
 * runtime folders no other core uses, so the user's core and the Herdr app never see it.
 */
const bin = process.env["OVIS_TEST_HC_BIN"];

const WAIT_MS = 5000;
const TEST_MS = 30_000;

interface Waiter { check: () => boolean; resolve: () => void }

describe.skipIf(!bin)("hc client against a real hc", () => {
  let dir = "";
  /** set only once every isolating variable is in it: nothing runs hc without it */
  let env: Record<string, string> | null = null;
  let pids: number[] = [];
  let hc: HcConnection;
  const waiters = new Set<Waiter>();
  const wake = () => { for (const waiter of [...waiters]) if (waiter.check()) { waiters.delete(waiter); waiter.resolve(); } };
  const until = (label: string, check: () => boolean): Promise<void> => {
    if (check()) return Promise.resolve();
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    const waiter = { check, resolve: () => { clearTimeout(timer); resolve(); } };
    const timer = setTimeout(() => { waiters.delete(waiter); reject(new Error(`no ${label} within ${WAIT_MS}ms`)); }, WAIT_MS);
    waiters.add(waiter);
    return promise;
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "ovis-hc-live-"));
    for (const sub of ["state", "config", "run"]) mkdirSync(join(dir, sub), { mode: 0o700 });
    // an inherited HC_* (a terminal of the user's core, its socket) must not point this test at that core
    const inherited = Object.entries(process.env).filter((entry): entry is [string, string] => !entry[0].startsWith("HC_") && entry[1] !== undefined);
    const isolated = {
      ...Object.fromEntries(inherited),
      HC_SESSION: `ovis-test-${process.pid}`,
      XDG_STATE_HOME: join(dir, "state"),
      XDG_CONFIG_HOME: join(dir, "config"),
      XDG_RUNTIME_DIR: join(dir, "run"),
      HC_SOCKET: join(dir, "run", "hc.sock"),
    };
    env = isolated;
    const started = Bun.spawn([bin!, "server", "start"], { env: isolated, stdout: "ignore", stderr: "pipe" });
    expect({ exit: await started.exited, stderr: await new Response(started.stderr).text() }).toMatchObject({ exit: 0 });
    pids = await corePids(bin!, isolated);
    // Pass this core's isolated environment to each connection.
    hc = new HcConnection(() => spawnHcConnect(bin!, isolated));
  }, TEST_MS);

  afterAll(async () => {
    hc?.close();
    // a core started with anything but the isolated env could be the user's: only this test's is stopped,
    // its holder included (read again: there was none right after the start)
    const { stopped, killed, unproven, socketsLeft } = bin && env ? await stopTestCores(bin, [{ env, pids }], WAIT_MS) : { stopped: [], killed: [], unproven: [], socketsLeft: [] };
    if (dir) rmSync(dir, { recursive: true, force: true });
    expect({ stopped, killed, unproven, socketsLeft }).toEqual({ stopped: bin && env ? [0] : [], killed: [], unproven: [], socketsLeft: [] });
  }, TEST_MS);

  it("publishes the exact schema used to generate hc-api.generated.ts", async () => {
    const proc = Bun.spawn([bin!, "schema"], { env: env!, stdout: "pipe", stderr: "ignore" });
    const schema: unknown = JSON.parse(await new Response(proc.stdout).text());
    expect(await proc.exited).toBe(0);
    const stored = JSON.parse(readFileSync(join(import.meta.dir, "../../../scripts/hc-schema.json"), "utf8")) as { info: { version: string } };
    const hello = await hc.hello();
    expect(hello.version).toBe(stored.info.version);
    expect(schema).toEqual(stored);
    expect(hello.methods).toEqual(expect.arrayContaining([...HC_METHODS]));
  }, TEST_MS);

  it("speaks generation 1 in framed mode", async () => {
    const hello = await hc.hello();
    expect(hello.version).toMatch(/^\d+\.\d+\.\d+/);
    expect(hello.core.id).not.toBe("");
  }, TEST_MS);

  it("attaches, resizes, types, and hears the program's OSC 7501 status as events", async () => {
    const events: { type: string; terminal?: string; data?: Record<string, unknown> }[] = [];
    let pending = "";
    const subscription = await hc.open("events.subscribe", {}, {
      onData: (payload) => {
        pending += new TextDecoder().decode(payload);
        for (let at = pending.indexOf("\n"); at !== -1; at = pending.indexOf("\n")) {
          const line = pending.slice(0, at);
          pending = pending.slice(at + 1);
          const message = JSON.parse(line) as { method: string; params: { type: string; terminal?: string; data?: Record<string, unknown> } };
          if (message.method === "event") events.push(message.params);
        }
        wake();
      },
      onClose: () => {},
    });
    const report = (state: string) => `printf '\\033]7501;state=${state}:app=ovis-test\\033\\\\'`;
    const script = `stty -echo; while IFS= read -r line; do case "$line" in w) ${report("working")};; d) ${report("done")};; esac; echo "got:$line"; done`;
    const record = await hc.call("terminal.run", { argv: ["bash", "-c", script] });

    let screen = "";
    const attach = await hc.open("terminal.attach", { terminal: record.address, cols: 80, rows: 24 }, {
      onData: (payload) => { screen += new TextDecoder().decode(payload); wake(); },
      onClose: () => {},
    });
    await until("first paint", () => screen.length > 0);
    const attached = await hc.call("terminal.get", { terminal: record.address });
    expect([attached.cols, attached.rows]).toEqual([80, 24]);

    const sizes: string[] = [];
    const observer = await hc.open("terminal.attach", { terminal: record.address, cols: 80, rows: 24, observe: true, resize_notifications: true }, {
      onData: () => {}, onClose: () => {},
      onResize: (cols, rows) => { sizes.push(`${cols}x${rows}`); wake(); },
    });
    expect(observer.result.resize_notifications).toBe(true);
    attach.channel.resize(100, 30);
    await until("observer resize", () => sizes.includes("100x30"));
    await observer.channel.close();
    await until("resize", () => events.some((event) => event.type === "size" && event.terminal === record.address && event.data?.["cols"] === 100));
    const resized = await hc.call("terminal.get", { terminal: record.address });
    expect([resized.cols, resized.rows]).toEqual([100, 30]);

    const stateOf = (event: (typeof events)[number]) => (event.data?.["status"] as { state?: string } | null | undefined)?.state;
    attach.channel.write("w\r");
    await until("working", () => events.some((event) => event.type === "status" && event.terminal === record.address && stateOf(event) === "working"));
    attach.channel.write("d\r");
    await until("done", () => events.some((event) => event.type === "status" && event.terminal === record.address && stateOf(event) === "done"));
    await until("echo", () => screen.includes("got:d"));

    await attach.channel.close();
    await hc.call("terminal.kill", { terminal: record.address });
    await until("finished", () => events.some((event) => event.type === "finished" && event.terminal === record.address));
    await hc.call("terminal.rm", { terminal: record.address });
    await until("removed", () => events.some((event) => event.type === "removed" && event.terminal === record.address));
    await subscription.channel.close();
  }, TEST_MS);

  it("delivers the viewer's automatic reply to the program", async () => {
    const hello = await hc.hello();
    const record = await hc.call("terminal.run", { argv: ["bash", "-c", "stty -echo; IFS= read -r line; echo \"got:$line\"; exit 3"] });
    let screen = "";
    const exit = Promise.withResolvers<number | null>();
    const session = new CoreAttachSession({
      hc,
      terminal: record.address,
      cols: 80,
      rows: 24,
      onData: (data) => { screen += data; wake(); },
      onPaintEnd: () => {},
      onExit: (code) => exit.resolve(code),
    });
    await until("first paint", () => screen.length > 0);
    expect(hello.features).toContain("automatic_input");
    session.write("auto\r", true);
    expect(await exit.promise).toBe(3);
    expect(screen).toContain("got:auto");
    await hc.call("terminal.rm", { terminal: record.address });
  }, TEST_MS);

  it.skipIf(process.platform !== "linux")("confirms a pre-open write, then refuses input still in a stopped hc connect when it dies", async () => {
    const { address } = await hc.call("terminal.run", { argv: ["cat"] });
    const child = Bun.spawn([bin!, "connect"], { env: env!, stdin: "pipe", stdout: "pipe", stderr: "ignore" });
    const line = new HcConnection(() => ({
      readable: child.stdout, exited: child.exited, kill: () => child.kill("SIGKILL"),
      write(bytes) { void child.stdin.write(bytes); void child.stdin.flush(); },
    }));
    let screen = "";
    const session = new CoreAttachSession({
      hc: line, terminal: address, cols: 80, rows: 24, onPaintEnd() {}, onExit() {},
      onData: data => { screen += data; wake(); },
    });
    try {
      expect(session.write("before-open\r")).toBe(true);
      expect(await session.confirmInput()).toBe(true);
      await until("first input", () => screen.includes("before-open"));
      child.kill("SIGSTOP");
      const deadline = Date.now() + WAIT_MS;
      while (!/^State:\s+T/m.test(readFileSync(`/proc/${child.pid}/status`, "utf8"))) {
        if (Date.now() >= deadline) throw new Error("hc connect did not stop");
        await Bun.sleep(5);
      }
      expect(session.write("not-forwarded\r")).toBe(true);
      const receipt = session.confirmInput();
      await child.stdin.flush();
      child.kill("SIGKILL");
      await child.exited;
      expect(await receipt).toBe(false);
      expect((await hc.call("terminal.read", { terminal: address })).text).not.toContain("not-forwarded");
    } finally {
      line.close();
      await child.exited;
      await hc.call("terminal.kill", { terminal: address });
      await hc.call("terminal.rm", { terminal: address });
    }
  }, TEST_MS);

  it("streams a terminal through CoreAttachSession: typing, a resize, and the program's exit code", async () => {
    const record = await hc.call("terminal.run", { argv: ["bash", "-c", "stty -echo; IFS= read -r line; echo \"got:$line\"; exit 7"] });
    let sizes = "";
    const events = await hc.open("events.subscribe", { terminal: record.address }, {
      onData: (payload) => { sizes += new TextDecoder().decode(payload); wake(); },
      onClose: () => {},
    });
    let screen = "";
    let painted: string | null = null;
    const exit = Promise.withResolvers<number | null>();
    const session = new CoreAttachSession({
      hc,
      terminal: record.address,
      cols: 80,
      rows: 24,
      onData: (data) => { screen += data; wake(); },
      onPaintEnd: () => { painted = screen; wake(); },
      onExit: (code) => exit.resolve(code),
    });
    await until("first paint", () => painted !== null);
    // the paint's end is told once its 9001 mark is in, from a real core too
    expect(painted!.split(PAINT_END)).toHaveLength(2);
    expect(painted!).toMatch(/\x1b\[\?9001[hl]/);
    session.resize(90, 20);
    await until("resize", () => sizes.includes('"cols":90'));
    const sized = await hc.call("terminal.get", { terminal: record.address });
    expect([sized.cols, sized.rows]).toEqual([90, 20]);
    session.write("hi\r");
    expect(await exit.promise).toBe(7);
    expect(screen).toContain("got:hi");
    await events.channel.close();
    await hc.call("terminal.rm", { terminal: record.address });
  }, TEST_MS);
  it("places an hc run child after its parent's tab and carries its OSC 7501 kind, message and progress", async () => {
    const events: { type: string; terminal?: string; data?: Record<string, unknown> }[] = [];
    let pending = "";
    const subscription = await hc.open("events.subscribe", {}, {
      onData: (payload) => {
        pending += new TextDecoder().decode(payload);
        for (let at = pending.indexOf("\n"); at !== -1; at = pending.indexOf("\n")) {
          const message = JSON.parse(pending.slice(0, at)) as { method: string; params: { type: string; terminal?: string; data?: Record<string, unknown> } };
          pending = pending.slice(at + 1);
          if (message.method === "event") events.push(message.params);
        }
        wake();
      },
      onClose: () => {},
    });
    // the spec's msg is base64; hc keeps it decoded
    const msg = Buffer.from("Allow bash: rm -rf build?").toString("base64");
    const child = `printf '\\033]7501;state=blocked:app=codex:kind=permission:progress=60:msg=${msg}\\033\\\\'; sleep 30`;
    // started from inside the parent, as an agent starts a helper: hc names the parent from HC_TERMINAL_ID
    const parent = await hc.call("terminal.run", {
      argv: ["bash", "-c", '"$OVIS_TEST_HC" run --bg --name helper -- bash -c "$OVIS_TEST_CHILD"; sleep 30'],
      env: { OVIS_TEST_HC: bin!, OVIS_TEST_CHILD: child },
      labels: { "herdr.space": "s-live", "herdr.tab": "t-live" },
    });
    const statusOf = (event: (typeof events)[number]) => event.data?.["status"] as { state?: string; kind?: string } | null | undefined;
    await until("the child's blocked report", () => events.some((event) => event.type === "status" && event.terminal !== parent.address && statusOf(event)?.kind === "permission"));
    const childAddress = events.find((event) => event.type === "status" && statusOf(event)?.kind === "permission")!.terminal!;

    const list = await hc.call("terminal.list", {});
    const snapshot = buildSnapshot(list.terminals, null, "live");
    expect(snapshot.tabs.filter((tab) => tab.workspace_id === "s-live").map((tab) => tab.tab_id)).toEqual(["t-live", `s-live:${childAddress}`]);
    expect(snapshot.panes.find((pane) => pane.pane_id === childAddress)).toMatchObject({
      workspace_id: "s-live", parent_pane_id: parent.address, agent_status: "blocked", agent: "codex",
      agent_kind: "permission", agent_message: "Allow bash: rm -rf build?", agent_progress: 60,
    } satisfies Partial<HerdrPane>);

    for (const address of [childAddress, parent.address]) {
      await hc.call("terminal.kill", { terminal: address });
      await until(`${address} finished`, () => events.some((event) => event.type === "finished" && event.terminal === address));
      await hc.call("terminal.rm", { terminal: address });
    }
    await subscription.channel.close();
  }, TEST_MS);

  it("renames and moves Ovis's own workspaces and tabs in labels, and splits them in its own document, on a core no Herdr app arranges", async () => {
    const socket = join(dir, "herdr.sock");
    const adapter = startCoreWire(hc, socket);
    try {
      expect((await ping(socket)).layout).toEqual({ rename: true, split: true, move: true, arrange: true, worktrees: true });
      const api = await workspaceCreate({ cwd: dir, label: "api" }, socket);
      const web = await workspaceCreate({ cwd: dir, label: "web" }, socket);

      await workspaceRename(api.workspace.workspace_id, "backend", socket);
      await tabRename(api.tab.tab_id, "server", socket);
      const right = (await herdrRpc<{ pane: HerdrPane }>("pane.split", { target_pane_id: api.root_pane.pane_id, direction: "right" }, socket)).pane;
      const down = (await herdrRpc<{ pane: HerdrPane }>("pane.split", { target_pane_id: api.root_pane.pane_id, direction: "down" }, socket)).pane;
      const tabRects = async () => (await sessionSnapshot(socket)).layouts.find((layout) => layout.tab_id === api.tab.tab_id)!.panes.map((pane) => [pane.pane_id, pane.rect]);
      const placed = [
        [api.root_pane.pane_id, { x: 0, y: 0, width: 500, height: 500 }],
        [down.pane_id, { x: 0, y: 500, width: 500, height: 500 }],
        [right.pane_id, { x: 500, y: 0, width: 500, height: 1000 }],
      ];
      expect(await tabRects()).toEqual(placed);
      for (const [paneId, cols, rows] of [[api.root_pane.pane_id, 15, 1], [down.pane_id, 56, 29], [right.pane_id, 56, 29]] as const) {
        const { channel } = await hc.open("terminal.attach", { terminal: paneId, cols, rows }, { onData: () => {}, onClose: () => {} });
        await channel.close();
      }
      expect(await tabRects()).toEqual(placed);
      expect(await tabRects()).toEqual(placed);
      expect((await hc.call("doc.get", { name: "ovis-layout" })).version).toBe(2);
      await herdrRpc("pane.close", { pane_id: down.pane_id }, socket);
      await herdrRpc("pane.close", { pane_id: right.pane_id }, socket);

      let snapshot = await sessionSnapshot(socket);
      expect(snapshot.workspaces.find((workspace) => workspace.workspace_id === api.workspace.workspace_id)?.label).toBe("backend");
      expect(snapshot.tabs.find((tab) => tab.tab_id === api.tab.tab_id)?.label).toBe("server");
      expect(snapshot.panes.filter((pane) => pane.tab_id === api.tab.tab_id).map((pane) => pane.pane_id)).toEqual([api.root_pane.pane_id]);

      const moved = await paneMoveToNewTab(web.root_pane.pane_id, api.workspace.workspace_id, "moved", socket);
      expect(moved).toMatchObject({ pane: { pane_id: web.root_pane.pane_id, workspace_id: api.workspace.workspace_id }, closed_tab_id: web.tab.tab_id, closed_workspace_id: web.workspace.workspace_id });
      snapshot = await sessionSnapshot(socket);
      expect(snapshot.workspaces.some((workspace) => workspace.workspace_id === web.workspace.workspace_id)).toBe(false);
      expect(snapshot.tabs.filter((tab) => tab.workspace_id === api.workspace.workspace_id).map((tab) => tab.label)).toEqual(["server", "moved"]);
      expect(snapshot.workspaces.find((workspace) => workspace.workspace_id === api.workspace.workspace_id)?.label).toBe("backend");
      await workspaceClose(api.workspace.workspace_id, socket);
    } finally {
      await adapter.stop();
    }
  }, TEST_MS);

  it("starts a shell-started agent with a line hc does not hold as a person's draft: a send goes in at once", async () => {
    const socket = join(dir, "herdr-start.sock");
    const adapter = startCoreWire(hc, socket);
    // startShellAgent speaks to herdr's socket, which is this adapter's for the test
    const herdrSocket = process.env["HERDR_SOCKET"];
    process.env["HERDR_SOCKET"] = socket;
    try {
      // a program named as gjc's script is, which reads what it is sent
      const agent = join(dir, "gjc.js");
      writeFileSync(agent, "for await (const line of console) {}\n");
      const made = await workspaceCreate({ cwd: dir, label: "start" }, socket);
      const paneId = made.root_pane.pane_id;
      expect(await startShellAgent("gjc", paneId, [], { command: shellCommandLine("posix", process.execPath, [agent]), timeoutMs: WAIT_MS })).toBeNumber();
      // a draft holds a send for up to a minute (hc's draft_wait); without one it waits only for the quiet pause
      await hc.call("terminal.send", { terminal: paneId, text: "after-start" }, WAIT_MS, AbortSignal.timeout(WAIT_MS));
      await workspaceClose(made.workspace.workspace_id, socket);
    } finally {
      if (herdrSocket === undefined) delete process.env["HERDR_SOCKET"];
      else process.env["HERDR_SOCKET"] = herdrSocket;
      await adapter.stop();
    }
  }, TEST_MS);

  it("runs no chat message in the shell of an agent that has just ended, and what the terminal types there still runs", async () => {
    const socket = join(dir, "herdr-ended.sock");
    const adapter = startCoreWire(hc, socket);
    // the server reads the runtime's socket from here
    const herdrSocket = process.env["HERDR_SOCKET"];
    process.env["HERDR_SOCKET"] = socket;
    const server = createServer({ port: 0, stateDir: join(dir, "ended-state") });
    const results = new Map<number, { ok: boolean; code?: string }>();
    let listed = false;
    const page = new WebSocket(`ws://localhost:${server.port}/ws`);
    page.addEventListener("message", (event) => {
      const frame = JSON.parse(String(event.data)) as ServerMessage;
      if (frame.type === "submit-result") { results.set(frame.id, frame); wake(); }
      if (frame.type === "snapshot") { listed = true; wake(); }
    });
    const polled = async (label: string, check: () => boolean | Promise<boolean>): Promise<void> => {
      for (const deadline = Date.now() + TEST_MS / 3; !await check(); await Bun.sleep(25)) if (Date.now() > deadline) throw new Error(`no ${label}`);
    };
    try {
      const program = join(dir, "ended", "opencode"), script = join(dir, "ended.cjs"), started = join(dir, "ended-started"), ran = join(dir, "ended-ran");
      mkdirSync(join(dir, "ended"));
      copyFileSync(process.execPath, program);
      chmodSync(program, 0o755);
      writeFileSync(script, `process.stdin.once("data", () => process.exit(0)); require("node:fs").writeFileSync(process.argv[2], "");`);
      const made = await workspaceCreate({ cwd: dir, label: "ended" }, socket);
      const pane = made.root_pane.pane_id;
      const agent = async () => (await sessionSnapshot(socket)).panes.find((row) => row.pane_id === pane)?.agent ?? null;
      await until("snapshot for the page", () => listed);
      await paneSendText(pane, `${shellCommandLine("posix", program, [script, started])}\n`, socket);
      await polled("started agent", () => existsSync(started));
      await polled("agent named by the core", async () => await agent() === "opencode");
      await paneSendText(pane, "\n", socket);
      await polled("shell in front again", async () => await agent() === null && (await paneProcessInfo(pane, socket))?.foreground_processes?.every((entry) => !entry.argv?.includes(script)) === true);
      const submit = async (id: number, text: string, more: object = {}) => {
        page.send(JSON.stringify({ type: "submit", id, pane_id: pane, text, payload: text, ...more }));
        await until(`answer to message ${id}`, () => results.has(id));
        return results.get(id);
      };
      expect(await submit(1, `touch '${ran}'`)).toMatchObject({ ok: false, code: "agent_not_ready" });
      expect(await submit(2, `echo > '${ran}-typed'`, { typed: true })).toMatchObject({ ok: true });
      await polled("line run by the shell", () => existsSync(`${ran}-typed`));
      expect(existsSync(ran)).toBe(false);
      await workspaceClose(made.workspace.workspace_id, socket);
    } finally {
      page.close();
      await server.stop();
      if (herdrSocket === undefined) delete process.env["HERDR_SOCKET"];
      else process.env["HERDR_SOCKET"] = herdrSocket;
      await adapter.stop();
    }
  }, TEST_MS);

  it("types a card's answer as automatic input: a send right after it is not held as a person's draft (#5518)", async () => {
    const socket = join(dir, "herdr-answer.sock");
    const adapter = startCoreWire(hc, socket);
    try {
      // a menu that takes a key as it is pressed, as Copilot's approval takes its row's number
      const record = await hc.call("terminal.run", { argv: ["bash", "-c", "stty -icanon -echo; echo 'menu>'; while IFS= read -rn1 key; do echo \"got:$key\"; done"] });
      let screen = "";
      // watched only: this attach types nothing
      const watch = await hc.open("terminal.attach", { terminal: record.address, cols: 80, rows: 24, observe: true }, {
        onData: (payload) => { screen += new TextDecoder().decode(payload); wake(); },
        onClose: () => {},
      });
      await until("the menu", () => screen.includes("menu>"));
      await paneSendText(record.address, "1", socket, undefined, undefined, true);
      await until("the menu taking the key", () => screen.includes("got:1"));
      await watch.channel.close();
      // a typed key holds a send for up to a minute (hc's draft_wait) until Enter, Ctrl+C or Ctrl+U; an answer's never
      await hc.call("terminal.send", { terminal: record.address, text: "after-answer" }, WAIT_MS, AbortSignal.timeout(WAIT_MS));
      await hc.call("terminal.kill", { terminal: record.address });
    } finally {
      await adapter.stop();
    }
  }, TEST_MS);

  it("types a direct chord at once after a paste, as the bytes hc itself writes for it in each keyboard mode", async () => {
    const socket = join(dir, "herdr-chord.sock");
    const adapter = startCoreWire(hc, socket);
    const program = "process.stdin.setRawMode(true); process.stdin.on('data', (b) => process.stdout.write(`<${b.toString('hex')}>`)); process.stdout.write(process.argv.at(-1) + 'ready')";
    const keys = ["alt+enter", "ctrl+q", "ctrl+x", "ctrl+enter", "shift+enter", "alt+q", "alt+up", "alt+down", "ctrl+alt+up", "alt+m", "esc", "space", "up", "down", "left", "right", "shift+tab", "ctrl+c", "ctrl+d", "ctrl+k", "ctrl+u"];
    try {
      await Promise.all(["", "\u001b[>1u", "\u001b[>5u", "\u001b[>7u", "\u001b[>1u\u001b[>4;2m", "\u001b[?1h", "\u001b[>1u\u001b[?1h", "\u001b[>3u", "\u001b[>7u\u001b[?1h"].map(async (mode) => {
        const { address } = await hc.call("terminal.run", { argv: [process.execPath, "-e", program, mode] });
        const tracker = new KeyModeTracker();
        let screen = "";
        const watch = await hc.open("terminal.attach", { terminal: address, cols: 80, rows: 24, observe: true }, {
          onData: (payload) => { const text = new TextDecoder("latin1").decode(payload); tracker.feed(text); screen += text; wake(); },
          onClose: () => {},
        });
        const next = async (press: () => Promise<unknown>) => {
          screen = "";
          await press();
          await until("the program's bytes", () => screen.includes(">"));
          return Buffer.from(/<([0-9a-f]+)>/.exec(screen)![1]!, "hex").toString("latin1");
        };
        await until("the program", () => screen.includes("ready") && tracker.keyboard !== null);
        for (const key of keys) {
          const ours = encodeChord(key, tracker.keyboard!);
          const hcs = await next(() => hc.call("terminal.keys", { terminal: address, keys: [key] }));
          if (ours !== null) expect({ mode, key, bytes: ours }).toEqual({ mode, key, bytes: hcs });
        }
        const direct = encodeChord("alt+enter", tracker.keyboard!)!;
        await next(() => paneSendText(address, "paste", socket));
        const pressed = Date.now();
        expect(await next(() => paneSendKeys(address, ["alt+enter"], socket, undefined, undefined, undefined, undefined, true))).toBe(direct);
        // by name hc would hold it for 3 s
        expect(Date.now() - pressed).toBeLessThan(2_000);
        await watch.channel.close();
        await hc.call("terminal.kill", { terminal: address });
      }));
    } finally {
      await adapter.stop();
    }
  }, TEST_MS);

  it("names a program's kitty flags on the screen it is on in the first paint of an attach, and types its keys at once", async () => {
    const socket = join(dir, "herdr-screens.sock");
    const adapter = startCoreWire(hc, socket);
    const program = "process.stdin.setRawMode(true); process.stdin.on('data', (b) => process.stdout.write(`<${b.toString('hex')}>`)); process.stdout.write(process.argv.at(-1) + 'ready')";
    const alternate = "\u001b[?1049h", main = "\u001b[?1049l";
    try {
      await Promise.all(([
        [alternate, 0], [`\u001b[>5u${alternate}`, 0], [`${alternate}\u001b[>7u`, 7], [`\u001b[>5u${alternate}\u001b[>7u`, 7],
        [`${alternate}\u001b[>5u\u001b[<u`, 0], [`${alternate}\u001b[>5u${main}`, 0], [`\u001b[>5u${alternate}${main}`, 5],
      ] as const).map(async ([mode, flags]) => {
        const { address } = await hc.call("terminal.run", { argv: [process.execPath, "-e", program, mode] });
        let screen = "";
        const watch = await hc.open("terminal.attach", { terminal: address, cols: 80, rows: 24, observe: true }, {
          onData: (payload) => { screen += new TextDecoder("latin1").decode(payload); wake(); }, onClose: () => {},
        });
        await until("the program", () => screen.includes("ready"));
        const tracker = new KeyModeTracker();
        const fresh = await hc.open("terminal.attach", { terminal: address, cols: 80, rows: 24, observe: true }, {
          onData: (payload) => { tracker.feed(new TextDecoder("latin1").decode(payload)); wake(); }, onClose: () => {},
        });
        await until("the first paint", () => tracker.painted);
        expect({ mode, flags: tracker.asked?.kittyFlags }).toEqual({ mode, flags });
        await fresh.channel.close();
        // the person's typing, after which hc would hold a key sent by name for 3 s. The key goes so soon after it that
        // a program that had not read it yet would get both in one read
        await paneSendText(address, "x", socket);
        await until("the typed letter", () => screen.includes("<78>"));
        const pressed = Date.now();
        await paneSendKeys(address, ["alt+up"], socket, undefined, undefined, true, undefined, true);
        await until("the program's bytes", () => screen.includes(`<${Buffer.from(encodeChord("alt+up", tracker.asked!)!).toString("hex")}>`));
        expect(Date.now() - pressed).toBeLessThan(2_000);
        await watch.channel.close();
        await hc.call("terminal.kill", { terminal: address });
      }));
    } finally {
      await adapter.stop();
    }
  }, TEST_MS);

  it("brings a pane of another tab beside a pane by its labels and Ovis's document, its program running on", async () => {
    const socket = join(dir, "herdr.sock");
    const adapter = startCoreWire(hc, socket);
    try {
      const api = await workspaceCreate({ cwd: dir, label: "api" }, socket);
      const web = await workspaceCreate({ cwd: dir, label: "web" }, socket);
      const logs = (await herdrRpc<{ pane: HerdrPane }>("pane.split", { target_pane_id: web.root_pane.pane_id, direction: "right" }, socket)).pane;
      const pid = async (address: string) => (await hc.call("terminal.get", { terminal: address })).pid;
      const running = await pid(logs.pane_id);
      expect(typeof running).toBe("number");
      // logs leaves a tab of two: web's root pane stays there
      expect(await paneMoveBeside(logs.pane_id, api.root_pane.pane_id, "down", socket)).toEqual({ changed: true, reason: null });
      const snapshot = await sessionSnapshot(socket);
      expect(snapshot.panes.find((pane) => pane.pane_id === logs.pane_id)).toMatchObject({ tab_id: api.tab.tab_id, workspace_id: api.workspace.workspace_id });
      expect(snapshot.panes.filter((pane) => pane.tab_id === web.tab.tab_id).map((pane) => pane.pane_id)).toEqual([web.root_pane.pane_id]);
      expect(Object.fromEntries(snapshot.layouts.find((layout) => layout.tab_id === api.tab.tab_id)!.panes.map((pane) => [pane.pane_id, pane.rect]))).toEqual({
        [api.root_pane.pane_id]: { x: 0, y: 0, width: 1000, height: 500 },
        [logs.pane_id]: { x: 0, y: 500, width: 1000, height: 500 },
      });
      expect(await pid(logs.pane_id)).toBe(running);
      // web's last pane: its tab and workspace close with the move
      const last = await herdrRpc<{ move_result: { changed: boolean; closed_tab_id: string | null; closed_workspace_id: string | null } }>("pane.move", {
        pane_id: web.root_pane.pane_id, destination: { type: "tab", tab_id: api.tab.tab_id, target_pane_id: logs.pane_id, split: "right" },
      }, socket);
      expect(last.move_result).toMatchObject({ changed: true, closed_tab_id: web.tab.tab_id, closed_workspace_id: web.workspace.workspace_id });
      await workspaceClose(api.workspace.workspace_id, socket);
    } finally {
      await adapter.stop();
    }
  }, TEST_MS);
});

/**
 * Another machine of a real hc's core, shown as a PC of its own (#2497): two cores of their own
 * (sessions, state, config and runtime folders nobody else uses), the second added to the first as
 * `lab` through a `--via` command that runs its `hc connect` in its own env, as SSH would there.
 */
describe.skipIf(!bin)("another machine of a real hc's core", () => {
  let dir = "";
  /** each core's env, set only once every isolating variable is in it */
  const envs: Record<string, string>[] = [];
  /** each core's pid and its holder's, in the order of `envs`: stopped (or killed) in afterAll */
  const pids: number[][] = [];
  let hc: MachineScopedConnection | null = null;
  let stopAdapter: ReturnType<typeof startCoreWire>["stop"] | null = null;
  let socket = "";

  const until = async <T>(label: string, read: () => Promise<T | null>): Promise<T> => {
    const deadline = Date.now() + WAIT_MS;
    for (;;) {
      const value = await read();
      if (value !== null) return value;
      if (Date.now() > deadline) throw new Error(`no ${label} within ${WAIT_MS}ms`);
      await Bun.sleep(25);
    }
  };
  const run = async (env: Record<string, string>, args: string[]) => {
    const proc = Bun.spawn([bin!, ...args], { env, stdout: "pipe", stderr: "pipe" });
    const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    expect({ args, code, err: code === 0 ? "" : err }).toEqual({ args, code: 0, err: "" });
    return out;
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "ovis-hc-machine-"));
    // `--via` finds hc on the PATH as `herdr-core`
    mkdirSync(join(dir, "bin"));
    symlinkSync(bin!, join(dir, "bin", "herdr-core"));
    const inherited = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => !entry[0].startsWith("HC_") && entry[1] !== undefined));
    for (const name of ["here", "lab"]) {
      for (const sub of ["state", "config", "run"]) mkdirSync(join(dir, name, sub), { recursive: true, mode: 0o700 });
      envs.push({
        ...inherited,
        PATH: `${join(dir, "bin")}:${process.env["PATH"] ?? "/usr/bin:/bin"}`,
        HC_SESSION: `ovis-test-${name}-${process.pid}`,
        XDG_STATE_HOME: join(dir, name, "state"),
        XDG_CONFIG_HOME: join(dir, name, "config"),
        XDG_RUNTIME_DIR: join(dir, name, "run"),
        HC_SOCKET: join(dir, name, "run", "hc.sock"),
      });
    }
    const [here, lab] = envs as [Record<string, string>, Record<string, string>];
    await run(here, ["server", "start"]);
    await run(lab, ["server", "start"]);
    const via = join(dir, "bin", "via-lab");
    const assignments = Object.entries(lab).filter(([key]) => key.startsWith("HC_") || key.startsWith("XDG_") || key === "PATH").map(([key, value]) => `${key}='${value}'`).join(" ");
    writeFileSync(via, `#!/bin/sh\nexec env ${assignments} sh -c "$1"\n`);
    chmodSync(via, 0o755);
    for (const env of envs) pids.push(await corePids(bin!, env));
    await run(here, ["machine", "add", "--name", "lab", "--via", via]);
    await run(here, ["run", "--bg", "bash"]);
    hc = new MachineScopedConnection(() => spawnHcConnect(bin!, here), "lab", (JSON.parse(await run(here, ["machine", "ls", "--json"])) as { machines: { id: string }[] }).machines[0]!.id);
    socket = join(dir, "lab.sock");
    stopAdapter = startCoreWire(hc, socket, undefined, { otherMachine: true }).stop;
  }, TEST_MS);

  afterAll(async () => {
    await stopAdapter?.();
    hc?.close();
    // only this test's cores, each by its own isolated env, holders included. `here` goes first: while it
    // runs it keeps dialing `lab` through the --via command, and an `hc connect` there starts a core again
    // once `lab` is stopped (and, with `dir` deleted, from the hc on the PATH rather than this one)
    const { stopped, killed, unproven, socketsLeft } = await stopTestCores(bin!, envs.map((env, at) => ({ env, pids: pids[at] ?? [] })), WAIT_MS);
    // an unproven pid leaves `lab` unstopped: its folder (socket and hc) stays so it can still be reached and ended
    if (dir && unproven.length === 0) rmSync(dir, { recursive: true, force: true });
    expect({ stopped, killed, unproven, socketsLeft }).toEqual({ stopped: envs.map(() => 0), killed: [], unproven: [], socketsLeft: [] });
  }, TEST_MS);

  it("lists the machine, then starts, types into and reads a terminal there by its own address", async () => {
    expect((await listHcMachines(hc!)).map((machine) => [machine.name, machine.connected])).toEqual([["lab", true]]);
    expect((await sessionSnapshot(socket)).panes).toEqual([]);
    const made = await workspaceCreate({ label: "on lab" }, socket);
    const paneId = made.root_pane.pane_id;
    expect(paneId).not.toContain("/");
    const listed = JSON.parse(await run(envs[1]!, ["ls", "--json"])) as { terminals: { address: string }[] };
    expect(listed.terminals.map((terminal) => terminal.address)).toContain(paneId);
    expect((await sessionSnapshot(socket)).workspaces.map((workspace) => workspace.label)).toEqual(["on lab"]);
    const attached = new CoreAttachSession({
      hc: hc!, terminal: paneId, cols: 80, rows: 24, onData() {}, onPaintEnd() {}, onExit() {},
    });
    try {
      expect(attached.write("echo via-$((20+3))\r")).toBe(true);
      expect(await attached.confirmInput()).toBe(true);
      await until("attached input", async () => {
        const read = await paneRead({ paneId, source: "recent", format: "text", lines: 50 }, socket);
        return read.text.includes("via-23") ? read.text : null;
      });
    } finally { attached.kill(); await attached.exited; }
    await paneSendText(paneId, "echo lab-$((40+2))\r", socket);
    const text = await until("echo", async () => {
      const read = await paneRead({ paneId, source: "recent", format: "text", lines: 50 }, socket);
      return read.text.includes("lab-42") ? read.text : null;
    });
    expect(text).toContain("lab-42");
  }, TEST_MS);

  it("reads this PC's own terminals as hc lists them, while that machine does not answer", async () => {
    const own = new HcConnection(() => spawnHcConnect(bin!, envs[0]!));
    try {
      const { terminals, machines } = await own.call("terminal.list", {});
      expect(machines.map((machine) => machine.name)).toEqual(["lab"]);
      // the list named a machine: from here on the read asks this core alone
      const read = ownTerminals(own);
      await read();
      const byAddress = (records: { address: string }[]) => records.toSorted((left, right) => left.address.localeCompare(right.address));
      expect(byAddress((await read()).terminals)).toEqual(byAddress(terminals.filter((entry) => !entry.address.includes("/"))));
      const labPids = pids[1]!;
      for (const pid of labPids) process.kill(pid, "SIGSTOP");
      try {
        const listed = own.call("terminal.list", {}).then(() => "list");
        const made = await own.call("terminal.run", { argv: ["bash"] });
        const seen = read().then((answer) => answer.terminals.map((entry) => entry.address));
        expect(await Promise.race([listed, seen])).toContain(made.address);
        await listed;
      } finally {
        for (const pid of labPids) process.kill(pid, "SIGCONT");
      }
    } finally {
      own.close();
    }
  }, TEST_MS);
});
