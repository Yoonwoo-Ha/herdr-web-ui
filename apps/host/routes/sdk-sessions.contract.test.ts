import { CLAUDE_RECORDER } from "../../../scripts/claude-recorder.ts";
import { expect, it, spyOn } from "bun:test";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, watch, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sessionBinding } from "../../../packages/protocol/live-session.ts";
import type { ClientMessage, ServerMessage, SessionSnapshot } from "../../../packages/protocol/protocol.ts";
import { createHttpTransport, createNativeClient, type NativeClient } from "../../../packages/sdk/core.ts";
import { closeTestWorkspaces } from "../../../scripts/test-herdr.ts";
import * as herdr from "../herdr/client.ts";
import { createServer } from "../index.ts";
import { bounded, deferred } from "../relay/test-helpers.ts";
import * as fap from "../services/fap/bridge.ts";
import type { Writer } from "../terminal/input-ledger.ts";
import { typingLeases } from "../terminal/typing-lease.ts";

/** herdr requests that would type into a pane, or open a tab or an agent in one */
const PANE_WRITES = ["pane.send_text", "pane.send_keys", "agent.prompt", "tab.create", "agent.start"];

/** A stand-in with the agent's executable name and a real foreground process. It keeps what it is typed, byte for byte. */
const AGENT = `
const fs = require("node:fs");
${CLAUDE_RECORDER}
if (process.argv[3] === "verified") recordClaudeSession();
process.stdin.setRawMode(true);
process.stdin.on("data", (bytes) => fs.appendFileSync(process.argv[2] + "-input", bytes));
process.stdin.resume();
process.stdout.write("\\u001b[?2004h", () => fs.writeFileSync(process.argv[2], String(process.pid)));
`;

async function agentPane(client: NativeClient, dir: string, register: (id: string) => void, agent: "claude" | "pi" = "claude", verified = false): Promise<{ workspace: string; paneId: string }> {
  copyFileSync(process.execPath, join(dir, agent));
  chmodSync(join(dir, agent), 0o755);
  writeFileSync(join(dir, "agent.js"), AGENT);
  const created = await client.workspaces.create({ cwd: dir, label: "ovis-test-native-sdk-agent" });
  register(created.workspace_id);
  const started = join(dir, "agent-started");
  const running = deferred<void>();
  const watcher = watch(dir, () => { if (existsSync(started)) running.resolve(); });
  try {
    await herdr.herdrRpc("pane.send_text", { pane_id: created.pane_id, text: `exec env CLAUDE_CONFIG_DIR='${dir}' PI_CODING_AGENT_DIR='${dir}' '${join(dir, agent)}' '${join(dir, "agent.js")}' '${started}' ${verified ? "verified" : "unverified"}\n` });
    if (!existsSync(started)) await bounded(running.promise, 10_000, "the stand-in agent started");
  } finally {
    watcher.close();
  }
  await herdr.herdrRpc("pane.report_agent", { pane_id: created.pane_id, source: "manual", agent, state: "idle" });
  return { workspace: created.workspace_id, paneId: created.pane_id };
}

/**
 * A stand-in agent on a host of its own. `verify` starts what the host confirms a Pi branch by (a Claude is recorded
 * from its start), and `visit` moves the conversation: to another one, or back to the first, each visit a new selection.
 */
async function conversation(agent: "claude" | "pi") {
  const dir = mkdtempSync(join(tmpdir(), "ovis-target-"));
  const token = crypto.randomUUID();
  const app = createServer({ port: 0, hostname: "127.0.0.1", stateDir: dir, token, machines: false, tailscaleOwner: null });
  let workspace: string | undefined;
  let extension: ReturnType<typeof Bun.serve> | undefined;
  const close = async () => {
    await extension?.stop(true);
    await closeTestWorkspaces([workspace]);
    await app.stop();
    rmSync(dir, { recursive: true, force: true });
  };
  try {
    await app.statusReady;
    const url = `http://127.0.0.1:${app.port}`;
    const client = createNativeClient({ url, token });
    const typed = join(dir, "agent-started-input");
    writeFileSync(typed, "");
    const { paneId } = await agentPane(client, dir, id => { workspace = id; }, agent, agent === "claude");
    const pid = Number(readFileSync(join(dir, "agent-started"), "utf8"));
    const record = join(dir, "sessions", `${pid}.json`);
    const original = agent === "claude" ? readFileSync(record, "utf8") : "";
    let selection = { generation: crypto.randomUUID(), leaf: "a" };
    return {
      client, url, token, paneId, close,
      row: async () => (await client.sessions.list()).find(row => row.paneId === paneId),
      verify() {
        if (agent !== "pi") return;
        mkdirSync(join(dir, "sessions"), { recursive: true });
        const sessionFile = join(dir, "sessions", "session.jsonl");
        writeFileSync(sessionFile, JSON.stringify({ type: "session", version: 3, id: "session", cwd: dir }) + "\n");
        mkdirSync(join(dir, "herdr-web-ui-ask"), { mode: 0o700 });
        extension = Bun.serve({ unix: join(dir, "herdr-web-ui-ask", `${pid}.sock`),
          fetch: () => Response.json({ version: 1, flows: [], openCalls: [], pid, sessionFile, selection }) });
      },
      visit(leaf: "a" | "b") {
        if (agent === "pi") selection = { generation: crypto.randomUUID(), leaf };
        else writeFileSync(record, leaf === "a" ? original : JSON.stringify({ ...JSON.parse(original), sessionId: crypto.randomUUID() }));
      },
      /** What the stand-in was typed before `marker`, written now: a pane's input arrives in the order it was written. */
      async typedBefore(marker: string): Promise<string> {
        const arrived = deferred<void>();
        const read = () => readFileSync(typed, "utf8");
        const watcher = watch(typed, () => { if (read().includes(marker)) arrived.resolve(); });
        try {
          await herdr.herdrRpc("pane.send_text", { pane_id: paneId, text: marker });
          if (!read().includes(marker)) await bounded(arrived.promise, 10_000, "the marker reached the stand-in");
        } finally {
          watcher.close();
        }
        const all = read();
        return all.slice(0, all.indexOf(marker));
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}

for (const agent of ["claude", "pi"] as const) {
  it(`binds SDK sends to the verified ${agent} selection, even across A to B to A`, async () => {
    const pane = await conversation(agent);
    try {
      const list = async () => (await pane.row())?.target;
      if (agent === "pi") expect(await list()).toBeNull();
      pane.verify();
      const listed = await pane.row();
      const target = listed?.target;
      if (!target) throw new Error(`Missing verified ${agent} target`);
      // Resume and history read the roster's own row: the target is named beside it, never written into it.
      const { snapshot } = await (await createHttpTransport({ url: pane.url, token: pane.token }).fetch("/api/session/passive")).json() as { snapshot: SessionSnapshot };
      expect(listed.session ?? null).toEqual(snapshot.panes.find(row => row.pane_id === pane.paneId)?.agent_session ?? null);
      const live = pane.client.sessions.get(pane.paneId);
      herdr.herdrRpcCountingForTests(true);
      pane.visit("b");
      const other = await list();
      if (!other || other.binding === target.binding) throw new Error("Expected another selection");
      await expect(live.send("stale", { target })).rejects.toMatchObject({ code: "pending_target_changed" });
      pane.visit("a");
      const fresh = await list();
      if (!fresh || fresh.binding === target.binding) throw new Error("Expected a new visit to A");
      await expect(live.send("stale again", { target })).rejects.toMatchObject({ code: "pending_target_changed" });
      expect(PANE_WRITES.filter(method => herdr.herdrRpcCounts()[method] !== undefined)).toEqual([]);
      expect(await live.send("fresh", { target: fresh })).toMatchObject({ ok: true });
      expect(herdr.herdrRpcCounts()["pane.send_text"]).toBe(1);
      expect(herdr.herdrRpcCounts()["pane.send_keys"]).toBe(1);
    } finally {
      herdr.herdrRpcCountingForTests(false);
      await pane.close();
    }
  }, 30_000);

  for (const moment of ["before the paste", "between the paste and Enter"] as const) {
    it(`withholds a targeted ${agent} send when the conversation switches ${moment}`, async () => {
      const pane = await conversation(agent);
      try {
        pane.verify();
        const target = (await pane.row())?.target;
        if (!target) throw new Error(`Missing verified ${agent} target`);
        const message = "switched-" + crypto.randomUUID();
        // The switch happens inside the host's own paste call, so every check that ran before the write saw A.
        const paste = herdr.paneSendText;
        let switched = false;
        const pastes = spyOn(herdr, "paneSendText").mockImplementation(async (...args) => {
          const ours = args[0] === pane.paneId && !switched;
          switched ||= ours;
          if (ours && moment === "before the paste") pane.visit("b");
          const sent = await paste(...args);
          if (ours && moment === "between the paste and Enter") pane.visit("b");
          return sent;
        });
        try {
          await expect(pane.client.sessions.get(pane.paneId).send(message, { target, signal: AbortSignal.timeout(20_000) }))
            .rejects.toMatchObject({ code: moment === "before the paste" ? "pending_target_changed" : agent === "pi" ? "pasted_not_sent" : "submit_partial" });
        } finally {
          pastes.mockRestore();
        }
        expect(switched).toBe(true);
        // The stand-in's own input is the proof: herdr counts a request before the write's last check runs.
        expect(await pane.typedBefore("end-" + crypto.randomUUID())).toBe(moment === "before the paste" ? "" : `\u001b[200~${message}\u001b[201~`);
      } finally {
        await pane.close();
      }
    }, 30_000);
  }
}

it("native SDK sessions use the live pane and withhold a chat submit from a shell without starting FAP", async () => {
  const stateDir = mkdtempSync(join(tmpdir(), "ovis-native-sessions-"));
  const token = crypto.randomUUID();
  const app = createServer({ port: 0, hostname: "127.0.0.1", stateDir, token, machines: false, tailscaleOwner: null });
  const bridge = spyOn(fap, "hostBridge");
  let workspace: string | undefined;
  try {
    await app.statusReady;
    const client = createNativeClient({ url: `http://127.0.0.1:${app.port}`, token });
    const created = await client.workspaces.create({ cwd: stateDir, label: "ovis-test-native-sdk" });
    workspace = created.workspace_id;
    const live = client.sessions.get(created.pane_id);
    expect((await client.sessions.list()).some(s => s.paneId === live.paneId)).toBe(false);
    expect((await client.terminals.list()).some(p => p.pane_id === live.paneId)).toBe(true);
    expect(await live.commands()).toEqual([]);
    const marker = "must-not-reach-shell-" + crypto.randomUUID();
    await expect(live.send(marker, { signal: AbortSignal.timeout(8000) })).rejects.toMatchObject({ code: "agent_not_ready" });
    expect((await live.terminal.read()).text).not.toContain(marker);
    expect(bridge).not.toHaveBeenCalled();
  } finally {
    bridge.mockRestore();
    await closeTestWorkspaces([workspace]);
    await app.stop();
    rmSync(stateDir, { recursive: true, force: true });
  }
}, 30_000);

it("observes one pane and rejects a mismatched target without falling back to terminal input", async () => {
  const stateDir = mkdtempSync(join(tmpdir(), "ovis-native-target-"));
  const token = crypto.randomUUID();
  const app = createServer({ port: 0, hostname: "127.0.0.1", stateDir, token, machines: false, tailscaleOwner: null });
  let workspace: string | undefined;
  try {
    await app.statusReady;
    const client = createNativeClient({ url: `http://127.0.0.1:${app.port}`, token });
    const agent = await agentPane(client, stateDir, id => { workspace = id; });
    const live = client.sessions.get(agent.paneId);
    let sequence = Date.now() * 1000;
    const report = (id: string) => herdr.herdrRpc("pane.report_agent_session", {
      pane_id: live.paneId, source: "herdr:claude", agent: "claude", agent_session_id: id, seq: ++sequence, session_start_source: "resume",
    });
    await report(crypto.randomUUID());
    const transport = createHttpTransport({ url: `http://127.0.0.1:${app.port}`, token });
    const target = async () => {
      const response = await transport.fetch("/api/session/passive");
      const { snapshot } = await response.json() as { snapshot: SessionSnapshot };
      const pane = snapshot.panes.find(row => row.pane_id === live.paneId);
      const binding = pane && sessionBinding(pane, snapshot.herdr_lifetime);
      if (!binding) throw new Error("The selected agent has no confirmed identity");
      return binding;
    };
    const selected = await target();
    expect((await client.sessions.list()).find(row => row.paneId === live.paneId)?.target).toBeNull();
    await report(crypto.randomUUID());
    const latest = await target();
    expect(latest).not.toBe(selected);

    const socket = transport.openSocket("/ws");
    const send = (frame: ClientMessage) => socket.send(JSON.stringify(frame));
    const offered = deferred<readonly string[]>(), ready = deferred<void>();
    const receipts = [deferred<ServerMessage>(), deferred<ServerMessage>()];
    socket.onmessage = event => {
      const frame = JSON.parse(String(event.data)) as ServerMessage;
      if (frame.type === "snapshot" || frame.type === "features") offered.resolve(frame.features ?? []);
      if (frame.type === "input-ready" && frame.pane_id === live.paneId && frame.ready !== false) ready.resolve();
      if (frame.type === "submit-result") receipts[frame.id - 1]?.resolve(frame);
    };
    try {
      expect(await bounded(offered.promise)).toContain("session-target");
      send({ type: "attach", pane_id: live.paneId, cols: 80, rows: 24, keep_size: true });
      await bounded(ready.promise);
      herdr.herdrRpcCountingForTests(true);
      for (const [index, binding] of [selected, latest].entries()) {
        const text = crypto.randomUUID();
        send({ type: "submit", id: index + 1, pane_id: live.paneId, text, payload: text, agent_only: true, expected_target: binding });
        // Neither the stale nor the newest hook report can establish the foreground without a PID record.
        expect(await bounded(receipts[index]!.promise)).toMatchObject({ ok: false, code: "pending_target_changed" });
      }
      const counts = herdr.herdrRpcCounts();
      expect(PANE_WRITES.filter(method => counts[method] !== undefined)).toEqual([]);
    } finally { socket.close(); }
  } finally {
    herdr.herdrRpcCountingForTests(false);
    await closeTestWorkspaces([workspace]);
    await app.stop();
    rmSync(stateDir, { recursive: true, force: true });
  }
}, 30_000);

it("refuses a paired watch device's SDK a send, a model change and a resume, and nothing reaches the pane", async () => {
  const stateDir = mkdtempSync(join(tmpdir(), "ovis-native-sessions-watch-"));
  const watchToken = "f".repeat(64);
  const paired = new Date().toISOString();
  writeFileSync(join(stateDir, "devices.json"), JSON.stringify({ gate_closed_at: paired, devices: [{ id: "0123456789abcdef", label: "Watch fixture", role: "watch",
    token_hash: createHash("sha256").update(watchToken).digest("hex"), created_at: paired, last_seen_at: null }] }), { mode: 0o600 });
  const token = crypto.randomUUID();
  const app = createServer({ port: 0, hostname: "127.0.0.1", stateDir, token, machines: false, tailscaleOwner: null });
  let workspace: string | undefined;
  try {
    await app.statusReady;
    const url = `http://127.0.0.1:${app.port}`;
    const owner = createNativeClient({ url, token });
    const agent = await agentPane(owner, stateDir, id => { workspace = id; });
    const watcher = createNativeClient({ url, deviceToken: watchToken });
    const live = watcher.sessions.get(agent.paneId);
    const readOnly = { kind: "forbidden", code: "read_only" };
    const marker = "watch-must-not-type-" + crypto.randomUUID();
    herdr.herdrRpcCountingForTests(true);
    // gate: pending-frames.ts's read_only, a submit from a connection in observe mode (a watch device's always is)
    await expect(live.send(marker, { signal: AbortSignal.timeout(8000) })).rejects.toMatchObject(readOnly);
    // gate: dispatch.ts's watch refusal of a mutation (POST /api/pane/model)
    await expect(live.setModel("opus")).rejects.toMatchObject(readOnly);
    // gate: dispatch.ts's watch refusal of session history, which resume reads before it opens a tab
    await expect(watcher.sessions.resume({ workspaceId: agent.workspace, agent: "codex", sessionId: "watch-resume-1" })).rejects.toMatchObject(readOnly);
    const counts = herdr.herdrRpcCounts();
    expect(PANE_WRITES.filter((method) => counts[method] !== undefined)).toEqual([]);
    expect((await owner.terminals.get(agent.paneId).read()).text).not.toContain(marker);
  } finally {
    herdr.herdrRpcCountingForTests(false);
    await closeTestWorkspaces([workspace]);
    await app.stop();
    rmSync(stateDir, { recursive: true, force: true });
  }
}, 30_000);

it("refuses an owner SDK send to an unverified Claude without writing to the pane", async () => {
  const stateDir = mkdtempSync(join(tmpdir(), "ovis-native-unverified-"));
  const token = crypto.randomUUID();
  const app = createServer({ port: 0, hostname: "127.0.0.1", stateDir, token, machines: false, tailscaleOwner: null });
  let workspace: string | undefined;
  try {
    await app.statusReady;
    const client = createNativeClient({ url: `http://127.0.0.1:${app.port}`, token });
    const agent = await agentPane(client, stateDir, id => { workspace = id; });
    herdr.herdrRpcCountingForTests(true);
    // A Claude process name alone cannot identify the conversation the SDK would type into.
    await expect(client.sessions.get(agent.paneId).send("unverified", { signal: AbortSignal.timeout(8000) }))
      .rejects.toMatchObject({ code: "pending_target_changed" });
    const counts = herdr.herdrRpcCounts();
    expect(PANE_WRITES.filter(method => counts[method] !== undefined)).toEqual([]);
  } finally {
    herdr.herdrRpcCountingForTests(false);
    await closeTestWorkspaces([workspace]);
    await app.stop();
    rmSync(stateDir, { recursive: true, force: true });
  }
}, 30_000);

it("holds an owner's SDK send while a browser holds the pane's typing lease, and delivers it once the lease is given back", async () => {
  const stateDir = mkdtempSync(join(tmpdir(), "ovis-native-sessions-lease-"));
  const token = crypto.randomUUID();
  const app = createServer({ port: 0, hostname: "127.0.0.1", stateDir, token, machines: false, tailscaleOwner: null });
  const holder = "sdk-contract-browser-" + crypto.randomUUID();
  const told: string[] = [];
  const revoked = deferred<number>();
  let paneId = "";
  // The browser's grant is made in process as input-receipt.test.ts makes it: a lease over the wire needs a herdr-core
  // this server holds (lease-frames.ts), which the test herdr is not. It is taken as the composer's write reaches the
  // gate, so the lease's TTL cannot run out before the revoke whatever the box's speed.
  const admit = typingLeases.admit.bind(typingLeases);
  const admits = spyOn(typingLeases, "admit").mockImplementation((pane: string, writer: Writer) => {
    if (pane === paneId && writer.kind === "ovis" && writer.source === "composer" && told.length === 0) {
      typingLeases.request(pane, holder, (frame) => {
        told.push(frame.type);
        if (frame.type === "lease-revoke") revoked.resolve(frame.seq);
      });
    }
    return admit(pane, writer);
  });
  const text = herdr.paneSendText, keys = herdr.paneSendKeys;
  const pastes = spyOn(herdr, "paneSendText").mockImplementation((...args) => { told.push("paste"); return text(...args); });
  const presses = spyOn(herdr, "paneSendKeys").mockImplementation((...args) => { told.push("Enter"); return keys(...args); });
  let workspace: string | undefined;
  try {
    await app.statusReady;
    const client = createNativeClient({ url: `http://127.0.0.1:${app.port}`, token });
    // The host verifies the native record. The SDK supplies only a pane and a message.
    const agent = await agentPane(client, stateDir, id => { workspace = id; }, "claude", true);
    paneId = agent.paneId;
    const transport = createHttpTransport({ url: `http://127.0.0.1:${app.port}`, token });
    const { snapshot } = await (await transport.fetch("/api/session")).json() as { snapshot: SessionSnapshot };
    expect(snapshot.panes.find(row => row.pane_id === paneId)?.agent_session).toMatchObject({
      source: "ovis:claude", selection: expect.any(String),
    });
    const marker = "held-behind-the-lease-" + crypto.randomUUID();
    herdr.herdrRpcCountingForTests(true);
    const sending = client.sessions.get(paneId).send(marker, { signal: AbortSignal.timeout(20_000) });
    const sentEarly = sending.then((result) => { throw new Error(`answered before the lease was revoked: ${JSON.stringify(result)}`); });
    const seq = await bounded(Promise.race([revoked.promise, sentEarly]), 15_000, () => `the lease's revoke (told: ${told.join(", ")})`);
    // gate: composer.ts's admitted(), held at the typing lease: nothing is typed while the browser holds it
    expect(told).toEqual(["lease-grant", "lease-revoke"]);
    expect(PANE_WRITES.filter(method => herdr.herdrRpcCounts()[method] !== undefined)).toEqual([]);
    typingLeases.ack(paneId, holder, seq);
    expect(await sending).toMatchObject({ ok: true });
    expect(told).toEqual(["lease-grant", "lease-revoke", "paste", "Enter"]);
    expect(pastes.mock.calls.map(([id, value]) => [id, value])).toEqual([[paneId, `\u001b[200~${marker}\u001b[201~`]]);
    expect(presses.mock.calls.map(([id, value]) => [id, value])).toEqual([[paneId, ["Enter"]]]);
    const counts = herdr.herdrRpcCounts();
    expect(counts["agent.prompt"]).toBeUndefined();
    expect(counts["pane.send_text"]).toBe(1);
    expect(counts["pane.send_keys"]).toBe(1);
  } finally {
    herdr.herdrRpcCountingForTests(false);
    presses.mockRestore();
    pastes.mockRestore();
    admits.mockRestore();
    typingLeases.leave(holder);
    await closeTestWorkspaces([workspace]);
    await app.stop();
    rmSync(stateDir, { recursive: true, force: true });
  }
}, 30_000);
