import { CLAUDE_RECORDER } from "../../../scripts/claude-recorder.ts";
import { expect, it, spyOn } from "bun:test";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdtempSync, rmSync, watch, writeFileSync } from "node:fs";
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

/** A stand-in Claude: a program named claude in front of the pane, as herdr's agent.prompt and the agent-only check ask. */
const AGENT = `
const fs = require("node:fs");
${CLAUDE_RECORDER}
if (process.argv[3] === "verified") recordClaudeSession();
process.stdin.setRawMode(true);
process.stdin.resume();
process.stdout.write("\\u001b[?2004h", () => fs.writeFileSync(process.argv[2], ""));
`;

async function claudePane(client: NativeClient, dir: string, register: (id: string) => void, verified = false): Promise<{ workspace: string; paneId: string }> {
  copyFileSync(process.execPath, join(dir, "claude"));
  chmodSync(join(dir, "claude"), 0o755);
  writeFileSync(join(dir, "agent.js"), AGENT);
  const created = await client.workspaces.create({ cwd: dir, label: "ovis-test-native-sdk-agent" });
  register(created.workspace_id);
  const started = join(dir, "agent-started");
  const running = deferred<void>();
  const watcher = watch(dir, () => { if (existsSync(started)) running.resolve(); });
  try {
    await herdr.herdrRpc("pane.send_text", { pane_id: created.pane_id, text: `exec env CLAUDE_CONFIG_DIR='${dir}' '${join(dir, "claude")}' '${join(dir, "agent.js")}' '${started}' ${verified ? "verified" : "unverified"}\n` });
    if (!existsSync(started)) await bounded(running.promise, 10_000, "the stand-in Claude started");
  } finally {
    watcher.close();
  }
  await herdr.herdrRpc("pane.report_agent", { pane_id: created.pane_id, source: "manual", agent: "claude", state: "idle" });
  return { workspace: created.workspace_id, paneId: created.pane_id };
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
    const agent = await claudePane(client, stateDir, id => { workspace = id; });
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
    const agent = await claudePane(owner, stateDir, id => { workspace = id; });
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
    const agent = await claudePane(client, stateDir, id => { workspace = id; });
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
    const agent = await claudePane(client, stateDir, id => { workspace = id; }, true);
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
