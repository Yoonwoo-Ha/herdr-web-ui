import { afterAll, afterEach, describe, expect, it, mock, spyOn } from "bun:test";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, watch, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createServer } from "../index.ts";
import * as herdrClient from "../herdr/client.ts";
import { herdrRpc } from "../herdr/client.ts";
import type { PendingMessage } from "../../../packages/protocol/protocol.ts";
import * as processStart from "../platform/process-start.ts";
import * as pendingInput from "./pending-input.ts";
import { OmoStatus } from "../agents/common/line-status.ts";
import { omoSessionFolder } from "../agents/omo/omo.ts";
import * as processEnv from "../platform/process-env.ts";
import { foregroundChoice, unlessOvertaken } from "../agents/claude/claude-selection.ts";
import * as piModule from "../agents/pi/pi.ts";
import { heldToPiLookup, linearPiFound } from "../agents/pi/pi-lookup.fake.ts";
import * as codexModule from "../agents/codex/codex.ts";
import { inputLedger } from "../terminal/input-ledger.ts";
import { CodexServers } from "../approvals/codex-servers.ts";
import * as codexServer from "../approvals/codex.ts";
import { MachineManager } from "../services/machines/machines.ts";
import { DeviceStore } from "../services/access/devices.ts";
import { DEVICE_COOKIE } from "../services/access/auth.ts";
import { changeSession, codexSteering, paste, pendingInputFixture, Socket } from "../herdr/pending-input.test-helpers.ts";

const { root, setup, nativeRecord, holdConnect, herdrWrites, fakePiTranscripts, failedPiIdentityLookups } = await pendingInputFixture();

const unavailablePiTranscripts = new Set<string>();
const realPiTranscriptPath = piModule.piTranscriptPath;
const originalPi = { ...piModule };
await mock.module("../agents/pi/pi.ts", () => ({
  ...originalPi,
  piTranscriptPath: async (paneId: string, ...args: any[]) => {
    if (unavailablePiTranscripts.has(paneId)) return null;
    const path = fakePiTranscripts.get(paneId);
    if (!path) return realPiTranscriptPath(paneId, ...args as Parameters<typeof realPiTranscriptPath> extends [string, ...infer Rest] ? Rest : never);
    // held to what the real lookup refuses, with herdr's own record for the pane and the branch a linear Pi session selects
    return heldToPiLookup(args[1] as piModule.PiTranscriptOptions | undefined, () => herdrClient.agentGet(paneId).catch(() => null), linearPiFound(path));
  },
}));
afterAll(async () => { await mock.module("../agents/pi/pi.ts", () => originalPi); });


const fakeCodexTranscripts = new Map<string, string>();
const realCodexHome = codexModule.paneCodexHomePlaced, realCodexRollout = codexModule.codexOpenRollout, realCodexTranscript = codexModule.codexTranscriptPath;
const originalCodex = { ...codexModule };
await mock.module("../agents/codex/codex.ts", () => ({
  ...originalCodex,
  paneCodexHomePlaced: async (...args: Parameters<typeof realCodexHome>) => fakeCodexTranscripts.has(args[0])
    ? { home: root, placed: true } : realCodexHome(...args),
  codexOpenRollout: async (...args: Parameters<typeof realCodexRollout>) => fakeCodexTranscripts.get(args[0]) ?? realCodexRollout(...args),
  codexTranscriptPath: async (...args: Parameters<typeof realCodexTranscript>) => {
    const path = fakeCodexTranscripts.get(args[0]);
    return path === undefined ? realCodexTranscript(...args) : { path, how: "inferred" as const };
  },
}));
afterAll(async () => { await mock.module("../agents/codex/codex.ts", () => originalCodex); });

afterEach(() => {
  fakeCodexTranscripts.clear();
  unavailablePiTranscripts.clear();
});

describe("resumable follow-up receipts (#2421)", () => {
  it.each(["sent", "discarded"] as const)("recovers a relayed Codex %s receipt without typing again or sharing it with another device", async (outcome) => {
    const f = await setup("remote-codex-resume", "codex", "› Message\n", { token: "fixture-bridge-token", bridgeOnly: true, machines: false });
    const endpoint = MachineManager.prototype.endpoint;
    const remoteId = "receipt-test-remote";
    const remote = spyOn(MachineManager.prototype, "endpoint").mockImplementation(function (this: MachineManager, id: string) {
      return id === remoteId ? { url: `http://127.0.0.1:${f.port}`, token: "fixture-bridge-token" } : endpoint.call(this, id);
    });
    const stateDir = join(root, `remote-receipt-central-${outcome}`);
    const devices = new DeviceStore(stateDir);
    const pair = (role: "drive" | "watch") => {
      const paired = devices.pair(devices.startPairing().code, "Receipt test device", role)!;
      devices.match(paired.token);
      return `${DEVICE_COOKIE}=${paired.token}`;
    };
    const owner = pair("drive"), other = pair("drive"), watcher = pair("watch");
    const central = createServer({ port: 0, hostname: "127.0.0.1", token: "fixture-server-token", tailscaleOwner: null, stateDir });
    const sockets: Socket[] = [];
    const connect = async (resumeId: string, cookie = owner) => {
      const socket = new Socket(central.port, `/ws?machine_id=${remoteId}`, cookie); sockets.push(socket);
      await socket.attach(f.pane, true, resumeId);
      return socket;
    };
    try {
      await f.socket.disconnect();
      const resumeId = crypto.randomUUID(), browser = await connect(resumeId);
      browser.send({ type: "submit", id: 983, pane_id: f.pane, text: "remote follow-up", payload: "unused\r", delivery: "queue" });
      const row = (await browser.result(983)).pending;
      expect(row?.id).toBeString();
      if (outcome === "discarded") {
        browser.send({ type: "pending-action", id: 984, pane_id: f.pane, pending_id: row.id, action: "discard" });
        expect((await browser.action(984)).ok).toBe(true);
      } else {
        await f.state("idle", browser);
        await f.waitBytes(`${paste(row.text)}\r`);
      }
      const expected = outcome === "discarded" ? "discarded" : "sent";
      await f.removed(row.id, expected, browser);
      const bytes = f.bytes(), writes = herdrWrites.slice();
      await browser.disconnect();
      // A guessed browser UUID cannot recover another authenticated device's receipts.
      for (const [id, cookie] of [[resumeId, other], [resumeId, watcher], [crypto.randomUUID(), owner]] as const) {
        const stranger = await connect(id, cookie);
        stranger.send({ type: "ping", id: 985 });
        await stranger.wait((frame) => frame.type === "pong" && frame.id === 985);
        expect(stranger.seen.some((frame) => frame.type === "pending-messages" && frame.removed?.some((item: { id: string }) => item.id === row.id))).toBe(false);
        await stranger.disconnect();
      }
      const resumed = await connect(resumeId);
      const replay = await f.removed(row.id, expected, resumed);
      expect(replay.removed).toContainEqual({ id: row.id, outcome: expected, resumed: true });
      expect(f.bytes()).toBe(bytes);
      expect(herdrWrites).toEqual(writes);
    } finally {
      for (const socket of sockets) socket.close();
      await central.stop(); remote.mockRestore();
    }
  }, 25_000);

  it("retains a relayed Codex sent receipt for a closed owner after an explicit resend", async () => {
    const f = await setup("remote-codex-closed-owner", "codex", "› Message\n", { token: "fixture-bridge-token", bridgeOnly: true, machines: false });
    const endpoint = MachineManager.prototype.endpoint;
    const remoteId = "receipt-test-remote";
    const remote = spyOn(MachineManager.prototype, "endpoint").mockImplementation(function (this: MachineManager, id: string) {
      return id === remoteId ? { url: `http://127.0.0.1:${f.port}`, token: "fixture-bridge-token" } : endpoint.call(this, id);
    });
    const stateDir = join(root, "remote-receipt-central-closed-owner");
    const devices = new DeviceStore(stateDir);
    const pair = (role: "drive" | "watch") => {
      const paired = devices.pair(devices.startPairing().code, "Receipt test device", role)!;
      devices.match(paired.token);
      return `${DEVICE_COOKIE}=${paired.token}`;
    };
    const owner = pair("drive"), other = pair("drive"), watcher = pair("watch");
    const central = createServer({ port: 0, hostname: "127.0.0.1", token: "fixture-server-token", tailscaleOwner: null, stateDir });
    const sockets: Socket[] = [];
    const connect = async (resumeId: string, cookie = owner) => {
      const socket = new Socket(central.port, `/ws?machine_id=${remoteId}`, cookie); sockets.push(socket);
      await socket.attach(f.pane, true, resumeId);
      return socket;
    };
    const close = pendingInput.PendingInputs.prototype.close;
    let rowId: string;
    let closed!: (value: { store: pendingInput.PendingInputs<unknown, unknown>; owner: unknown }) => void;
    const ownerClosed = new Promise<{ store: pendingInput.PendingInputs<unknown, unknown>; owner: unknown }>((resolve) => { closed = resolve; });
    const closing = spyOn(pendingInput.PendingInputs.prototype, "close").mockImplementation(function (this: pendingInput.PendingInputs<unknown, unknown>, owner, keep) {
      const retained = rowId !== undefined && this.get(owner, f.pane, rowId) !== undefined;
      close.call(this, owner, keep);
      if (retained) closed({ store: this, owner });
    });
    try {
      await f.socket.disconnect();
      const resumeId = crypto.randomUUID(), browser = await connect(resumeId);
      const writes = herdrWrites.slice();
      browser.send({ type: "submit", id: 986, pane_id: f.pane, text: "remote held follow-up", payload: "unused\r", delivery: "queue" });
      const answer = await browser.result(986);
      expect(answer.ok).toBe(true);
      const row = answer.pending as PendingMessage;
      expect(row.id).toBeString();
      expect(row.state).toBe("queued");
      rowId = row.id;
      await browser.disconnect();
      const retained = await ownerClosed;
      const disconnectedFrames = browser.seen.slice();
      expect(retained.store.list(retained.owner, f.pane)).toContainEqual(expect.objectContaining({ id: row.id, state: "held" }));
      expect(retained.store.outcome(retained.owner, f.pane, row.id)).toBeUndefined();
      expect(f.bytes()).toBe("");
      expect(herdrWrites).toEqual(writes);

      const resender = await connect(resumeId);
      await f.state("idle", resender);
      const heldReplay = await f.removed(row.id, "held", resender);
      expect(heldReplay.held).toContain(row.id);
      expect(heldReplay.held_ms?.[row.id]).toBeGreaterThan(0);
      expect(heldReplay.held_ms?.[row.id]).toBeLessThanOrEqual(10 * 60 * 1000);
      // and when it ends on the PC's clock, which no page may pass
      expect(heldReplay.held_until?.[row.id]).toBeLessThanOrEqual(Date.now() + 10 * 60 * 1000);
      expect(heldReplay.held_until?.[row.id]).toBeGreaterThan(Date.now());
      resender.send({ type: "ping", id: 987 });
      await resender.wait((frame) => frame.type === "pong" && frame.id === 987);
      expect(retained.store.list(retained.owner, f.pane)).toContainEqual(expect.objectContaining({ id: row.id, state: "held" }));
      expect(retained.store.outcome(retained.owner, f.pane, row.id)).toBeUndefined();
      expect(resender.seen.some((frame) => frame.type === "pending-messages" && frame.removed?.some((item: { id: string }) => item.id === row.id))).toBe(false);
      expect(f.bytes()).toBe("");
      expect(herdrWrites).toEqual(writes);

      resender.send({ type: "submit", id: 988, pane_id: f.pane, text: row.text, payload: paste(row.text), resend_id: row.id });
      const resent = await resender.result(988);
      expect(resent.ok, JSON.stringify(resent)).toBe(true);
      await f.waitBytes(`${paste(row.text)}\r`);
      expect(f.bytes()).toBe(`${paste(row.text)}\r`);
      expect(herdrWrites.slice(writes.length)).toEqual([`prompt ${f.pane}`]);
      expect(retained.store.outcome(retained.owner, f.pane, row.id)).toBe("sent");
      const deliveredWrites = herdrWrites.slice();
      await resender.disconnect();
      for (const [id, cookie] of [[resumeId, other], [resumeId, watcher], [crypto.randomUUID(), owner]] as const) {
        const stranger = await connect(id, cookie);
        stranger.send({ type: "ping", id: 989 });
        await stranger.wait((frame) => frame.type === "pong" && frame.id === 989);
        expect(stranger.seen.some((frame) => frame.type === "pending-messages" && frame.removed?.some((item: { id: string }) => item.id === row.id))).toBe(false);
        await stranger.disconnect();
      }
      const resumed = await connect(resumeId);
      const replay = await f.removed(row.id, "sent", resumed);
      expect(replay.removed).toContainEqual({ id: row.id, outcome: "sent", resumed: true });
      expect(browser.seen).toEqual(disconnectedFrames);
      expect(f.bytes()).toBe(`${paste(row.text)}\r`);
      expect(herdrWrites).toEqual(deliveredWrites);
    } finally {
      for (const socket of sockets) socket.close();
      await central.stop(); remote.mockRestore(); closing.mockRestore();
    }
  }, 25_000);

  it.each(["sent", "discarded", "held"] as const)("replays a Codex follow-up's exact %s receipt to its returning browser without typing again", async (outcome) => {
    const f = await setup(`codex-resume-${outcome}`, "codex");
    const token = crypto.randomUUID();
    await f.socket.attach(f.pane, false, token);
    const row = await f.queue(980, "follow-up", outcome === "held" ? "hold" : "queue");
    if (outcome === "sent") { await f.state("idle"); await f.waitBytes(`${paste(row.text)}\r`); }
    else if (outcome === "discarded") {
      f.socket.send({ type: "pending-action", id: 981, pane_id: f.pane, pending_id: row.id, action: "discard" });
      expect((await f.socket.action(981)).ok).toBe(true);
    }
    if (outcome !== "held") await f.removed(row.id, outcome);
    const bytes = f.bytes();
    await f.socket.disconnect();
    const resumed = await f.another(false);
    await resumed.attach(f.pane, false, token);
    const replay = await f.removed(row.id, outcome, resumed);
    if (outcome === "held") {
      expect(replay.held).toEqual([row.id]);
      expect(replay.held_ms?.[row.id]).toBeGreaterThan(0);
      expect(replay.held_ms?.[row.id]).toBeLessThanOrEqual(10 * 60 * 1000);
    }
    else expect(replay.removed).toContainEqual({ id: row.id, outcome, resumed: true });
    expect(f.bytes()).toBe(bytes);
  }, 20_000);

  it("gives no receipt to a browser that attaches with another resume id", async () => {
    const f = await setup("codex-resume-other", "codex");
    const from = f.socket.seen.length;
    f.socket.send({ type: "attach", pane_id: f.pane, cols: 100, rows: 30, receipt_resume_id: crypto.randomUUID() });
    await f.socket.wait((frame) => frame.type === "input-ready" && frame.pane_id === f.pane, from);
    const row = await f.queue(983, "follow-up");
    await f.state("idle"); await f.waitBytes(`${paste(row.text)}\r`);
    await f.removed(row.id, "sent");
    await f.socket.disconnect();
    const other = await f.another(false);
    await other.attach(f.pane, false, crypto.randomUUID());
    other.send({ type: "ping", id: 984 });
    await other.wait((frame) => frame.type === "pong" && frame.id === 984);
    expect(other.seen.some((frame) => frame.type === "pending-messages" && frame.removed?.some((item: { id: string }) => item.id === row.id))).toBe(false);
  }, 20_000);
});

describe("Ovis-origin Pi transcript receipts", () => {
  const piLine = (id: string, parentId: string | null, role: string, text: string, stamp = Date.now()) => JSON.stringify({
    type: "message", id, parentId, timestamp: new Date().toISOString(), message: { role, content: [{ type: "text", text }], timestamp: stamp },
  }) + "\n";
  const piFile = (name: string) => {
    const path = join(root, `${name}-${crypto.randomUUID()}.jsonl`);
    writeFileSync(path, JSON.stringify({ type: "session", version: 3, id: crypto.randomUUID(), timestamp: new Date().toISOString(), cwd: root }) + "\n"
      + piLine("a0", null, "assistant", "working"));
    return path;
  };

  it.each(["before disconnect", "after disconnect"] as const)("resumes an exact Pi receipt consumed %s without typing again", async (when) => {
    const transcript = piFile("pi-resume");
    const f = await setup("pi-resume", "pi", "› Message\n", {}, false, transcript);
    const token = crypto.randomUUID(), from = f.socket.seen.length;
    f.socket.send({ type: "attach", pane_id: f.pane, cols: 100, rows: 30, receipt_resume_id: token });
    await f.socket.wait((frame) => frame.type === "input-ready" && frame.pane_id === f.pane, from);
    f.socket.send({ type: "conversation-watch", pane_id: f.pane, enabled: true });
    f.socket.send({ type: "submit", id: 899, pane_id: f.pane, text: "same", payload: "same", delivery: "immediate" });
    expect((await f.socket.result(899)).ok).toBe(true);
    const sent = await f.socket.wait((frame) => frame.type === "pending-messages"
      && frame.messages.some((item: PendingMessage) => item.error?.code === "pi_transcript_pending"));
    const receipt = sent.messages.find((item: PendingMessage) => item.error?.code === "pi_transcript_pending");
    await f.waitBytes(`${paste("same")}\r`);
    const bytes = f.bytes();
    if (when === "before disconnect") {
      appendFileSync(transcript, piLine("ours", "a0", "user", "same"));
      await f.removed(receipt.id, "consumed");
    }
    await f.socket.disconnect();
    if (when === "after disconnect") appendFileSync(transcript, piLine("ours", "a0", "user", "same"));
    const resumed = await f.another(false);
    await resumed.attach(f.pane, true, token);
    await f.removed(receipt.id, "consumed", resumed);
    expect(resumed.seen.flatMap((frame) => frame.type === "pending-messages" ? frame.removed ?? [] : [])
      .filter((item: { id: string }) => item.id === receipt.id)).toHaveLength(1);
    expect(f.bytes()).toBe(bytes);
  }, 20_000);

  it("does not confirm a receipt from the same text Pi stamped before Ovis pressed Enter", async () => {
    const transcript = piFile("pi-stamped");
    const f = await setup("pi-stamped", "pi", "› Message\n", {}, false, transcript);
    f.socket.send({ type: "conversation-watch", pane_id: f.pane, enabled: true });
    const typedEarlier = Date.now() - 1000;
    const receipts: PendingMessage[] = [];
    for (const id of [960, 961]) {
      const from = f.socket.seen.length;
      f.socket.send({ type: "submit", id, pane_id: f.pane, text: "same", payload: "same", delivery: "immediate" });
      expect((await f.socket.result(id)).ok).toBe(true);
      const sent = await f.socket.wait((frame) => frame.type === "pending-messages" && frame.pane_id === f.pane
        && frame.messages.some((item: PendingMessage) => item.request_id === id && item.error?.code === "pi_transcript_pending"), from);
      receipts.push(sent.messages.find((item: PendingMessage) => item.request_id === id));
    }
    const [first, second] = receipts as [PendingMessage, PendingMessage];
    appendFileSync(transcript, piLine("external", "a0", "user", "same", typedEarlier) + piLine("ours-1", "external", "user", "same"));
    const settled = await f.removed(first.id, "consumed");
    expect(settled.removed.map((item: { id: string }) => item.id)).toEqual([first.id]);
    expect(settled.messages.map((item: PendingMessage) => [item.id, item.error?.code])).toEqual([[second.id, "pi_transcript_pending"]]);
    appendFileSync(transcript, piLine("ours-2", "ours-1", "user", "same"));
    await f.removed(second.id, "consumed");
  }, 20_000);

  it("settles a receipt as unconfirmed when only an earlier-stamped record has its text", async () => {
    const transcript = piFile("pi-earlier");
    const f = await setup("pi-earlier", "pi", "\u203a Message\n", {}, false, transcript);
    f.socket.send({ type: "conversation-watch", pane_id: f.pane, enabled: true });
    const typedEarlier = Date.now() - 1000;
    f.socket.send({ type: "submit", id: 962, pane_id: f.pane, text: "same", payload: "same", delivery: "immediate" });
    expect((await f.socket.result(962)).ok).toBe(true);
    await f.socket.wait((frame) => frame.type === "pending-messages" && frame.pane_id === f.pane
      && frame.messages.some((item: PendingMessage) => item.request_id === 962 && item.error?.code === "pi_transcript_pending"));
    const from = f.socket.seen.length;
    appendFileSync(transcript, piLine("external", "a0", "user", "same", typedEarlier));
    const settled = await f.socket.wait((frame) => frame.type === "pending-messages" && frame.pane_id === f.pane
      && frame.messages.some((item: PendingMessage) => item.request_id === 962 && item.error?.code === "transcript_unconfirmed"), from);
    expect(settled.removed ?? []).toEqual([]);
  }, 20_000);

  // a write check needs the extension's branch, and a session with no message yet has none to prove (pi-ask.ts branchState)
  it("holds a send to a production-shaped Pi session that has written nothing yet", async () => {
    const id = crypto.randomUUID();
    const transcript = join(root, `2026-10-24T01-34-00-000Z_${id}.jsonl`);
    const f = await setup("pi-unwritten", "pi", "› Message\n", {}, false, transcript);
    const before = f.bytes();
    f.socket.send({ type: "submit", id: 900, pane_id: f.pane, text: "first", payload: "first", delivery: "immediate" });
    expect(await f.socket.result(900)).toMatchObject({ ok: false, code: "input_not_ready" });
    expect(f.bytes()).toBe(before);
  }, 20_000);

  it("recovers Pi's outstanding transcript confirmation for an offline follow-up", async () => {
    const transcript = piFile("pi-offline");
    const f = await setup("pi-offline", "pi", "› Message\n", {}, false, transcript);
    const token = crypto.randomUUID();
    await f.socket.attach(f.pane, true, token);
    const row = await f.queue(1, "follow after work");
    await f.socket.disconnect();
    await herdrRpc("pane.report_agent", { pane_id: f.pane, source: "herdr:pi", agent: "pi", state: "idle", seq: 2, agent_session_path: transcript });
    await f.waitBytes(`${paste(row.text)}\r`);
    const resumed = await f.another(false);
    await resumed.attach(f.pane, true, token);
    await f.removed(row.id, "sent", resumed);
    const pending = await resumed.event(frame => frame.messages.some(m => m.error?.code === "pi_transcript_pending" && m.text === row.text));
    const receipt = pending.messages.find(m => m.error?.code === "pi_transcript_pending")!;
    resumed.send({ type: "conversation-watch", pane_id: f.pane, enabled: true });
    appendFileSync(transcript, piLine("u1", "a0", "user", row.text));
    await f.removed(receipt.id, "consumed", resumed);
    expect(f.bytes()).toBe(`${paste(row.text)}\r`);
  }, 25_000);

  it("keeps an automatic follow-up visible after Enter until the bound Pi JSONL user append", async () => {
    const transcript = piFile("pi-follow-up");
    const f = await setup("pi-follow-up", "pi", "› Message\n", {}, false, transcript);
    f.socket.send({ type: "conversation-watch", pane_id: f.pane, enabled: true });
    const queued = await f.queue(901, "follow after work");
    const from = f.socket.seen.length;
    await f.state("idle");
    await f.waitBytes(`${paste("follow after work")}\r`);
    const sent = await f.socket.wait((frame) => frame.type === "pending-messages" && frame.pane_id === f.pane
      && frame.messages.some((item: PendingMessage) => item.error?.code === "pi_transcript_pending" && item.text === "follow after work"), from);
    const receipt = sent.messages.find((item: PendingMessage) => item.error?.code === "pi_transcript_pending");
    expect(receipt.id).not.toBe(queued.id);
    expect(f.socket.seen.some((frame) => frame.type === "pending-messages" && frame.removed?.some((item: any) => item.id === receipt.id && item.outcome === "consumed"))).toBe(false);
    appendFileSync(transcript, piLine("u1", "a0", "user", "follow after work"));
    await f.socket.wait((frame) => frame.type === "pending-messages" && frame.removed?.some((item: any) => item.id === receipt.id && item.outcome === "consumed"), from);
  }, 20_000);

  it("keeps no receipt for a command Pi runs, which it never records as sent", async () => {
    const transcript = piFile("pi-command");
    const f = await setup("pi-command", "pi", "› Message\n", {}, false, transcript);
    f.socket.send({ type: "conversation-watch", pane_id: f.pane, enabled: true });
    const from = f.socket.seen.length;
    // a builtin, sent now and queued for the next turn: Pi writes no user record of either
    f.socket.send({ type: "submit", id: 905, pane_id: f.pane, text: "/model", payload: "/model", delivery: "immediate" });
    expect((await f.socket.result(905)).ok).toBe(true);
    await f.waitBytes(`${paste("/model")}\r`);
    await f.queue(906, "/thinking high");
    await f.state("idle");
    await f.waitBytes(`${paste("/thinking high")}\r`);
    // one that begins with the sign of its shell goes as words, behind a sign that nobody sees: Pi records that, so it has one
    f.socket.send({ type: "submit", id: 908, pane_id: f.pane, text: "!git status", payload: "!git status", delivery: "immediate" });
    expect((await f.socket.result(908)).ok).toBe(true);
    await f.waitBytes(`${paste("\u200b!git status")}\r`);
    await f.socket.wait((frame) => frame.type === "pending-messages" && frame.pane_id === f.pane
      && frame.messages.some((item: PendingMessage) => item.request_id === 908 && item.text === "!git status" && item.error?.code === "pi_transcript_pending"), from);
    f.socket.send({ type: "submit", id: 907, pane_id: f.pane, text: "/not-a-pi-command", payload: "/not-a-pi-command", delivery: "immediate" });
    expect((await f.socket.result(907)).ok).toBe(true);
    await f.socket.wait((frame) => frame.type === "pending-messages" && frame.pane_id === f.pane
      && frame.messages.some((item: PendingMessage) => item.request_id === 907 && item.error?.code === "pi_transcript_pending"), from);
    const receipts = f.socket.seen.slice(from).flatMap((frame) => frame.type === "pending-messages" ? frame.messages as PendingMessage[] : []);
    expect(receipts.filter((item) => ["/model", "/thinking high"].includes(item.text) && item.error?.code?.includes("transcript"))).toEqual([]);
  }, 20_000);

  it("confirms a receipt queued behind a Pi command once its record lands, each sent once and in order", async () => {
    const transcript = piFile("pi-command-queue");
    const f = await setup("pi-command-queue", "pi", "› Message\n", {}, false, transcript);
    f.socket.send({ type: "conversation-watch", pane_id: f.pane, enabled: true });
    const command = await f.queue(910, "/model sonnet");
    const message = await f.queue(911, "after the switch");
    const from = f.socket.seen.length;
    await f.state("idle");
    await f.removed(command.id, "sent");
    await f.waitBytes(`${paste("/model sonnet")}\r`);
    await f.state("working"); await f.state("idle");
    await f.removed(message.id, "sent");
    const sent = await f.socket.wait((frame) => frame.type === "pending-messages" && frame.pane_id === f.pane
      && frame.messages.some((item: PendingMessage) => item.text === "after the switch" && item.error?.code === "pi_transcript_pending"), from);
    const receipt = sent.messages.find((item: PendingMessage) => item.text === "after the switch" && item.error?.code === "pi_transcript_pending");
    expect(receipt.id).not.toBe(message.id);
    await f.waitBytes(`${paste("after the switch")}\r`);
    expect(f.bytes()).toBe(`${paste("/model sonnet")}\r${paste("after the switch")}\r`);
    const receipts = f.socket.seen.slice(from).flatMap((frame) => frame.type === "pending-messages" ? frame.messages as PendingMessage[] : []);
    expect(receipts.filter((item) => item.text === "/model sonnet" && item.error?.code?.includes("transcript"))).toEqual([]);
    // Pi records the switch as nothing a user typed, and the message as typed
    appendFileSync(transcript, piLine("u1", "a0", "user", "after the switch"));
    await f.removed(receipt.id, "consumed");
    expect(f.bytes()).toBe(`${paste("/model sonnet")}\r${paste("after the switch")}\r`);
  }, 20_000);

  it("keeps explicit Send now non-resendable while Pi works", async () => {
    const transcript = piFile("pi-send-now");
    const f = await setup("pi-send-now", "pi", "› Message\n", {}, false, transcript);
    f.socket.send({ type: "conversation-watch", pane_id: f.pane, enabled: true });
    f.socket.send({ type: "submit", id: 903, pane_id: f.pane, text: "steer now", payload: "unused", delivery: "hold" });
    const held = (await f.socket.result(903)).pending as PendingMessage;
    const from = f.socket.seen.length;
    f.socket.send({ type: "pending-action", id: 904, pane_id: f.pane, pending_id: held.id, action: "steer" });
    expect((await f.socket.action(904)).ok).toBe(true);
    const sent = await f.socket.wait((frame) => frame.type === "pending-messages" && frame.messages.some((item: PendingMessage) => item.error?.code === "pi_transcript_pending" && item.text === "steer now"), from);
    const receipt = sent.messages.find((item: PendingMessage) => item.error?.code === "pi_transcript_pending");
    f.socket.send({ type: "pending-action", id: 905, pane_id: f.pane, pending_id: receipt.id, action: "steer" });
    expect(await f.socket.action(905)).toMatchObject({ ok: false, code: "pending_sent" });
    appendFileSync(transcript, piLine("u1", "a0", "user", "steer now"));
    await f.socket.wait((frame) => frame.type === "pending-messages" && frame.removed?.some((item: any) => item.id === receipt.id && item.outcome === "consumed"), from);
  }, 20_000);

  it("keeps an idle-status immediate send private to its originating connection", async () => {
    const transcript = piFile("pi-compaction");
    const f = await setup("pi-compaction", "pi", "› Message\n", {}, false, transcript);
    f.socket.send({ type: "conversation-watch", pane_id: f.pane, enabled: true });
    await f.state("idle");
    const from = f.socket.seen.length;
    f.socket.send({ type: "submit", id: 902, pane_id: f.pane, text: "during compaction", payload: "during compaction", delivery: "immediate" });
    expect((await f.socket.result(902)).ok).toBe(true);
    const sent = await f.socket.wait((frame) => frame.type === "pending-messages" && frame.messages.some((item: PendingMessage) => item.error?.code === "pi_transcript_pending" && item.text === "during compaction"), from);
    const receipt = sent.messages.find((item: PendingMessage) => item.error?.code === "pi_transcript_pending");
    const other = await f.another(true, true);
    const barrier = other.seen.length;
    other.send({ type: "ping", id: 9903 });
    await other.wait((frame) => frame.type === "pong" && frame.id === 9903, barrier);
    expect(other.seen.some((frame) => frame.type === "pending-messages" && frame.messages.some((item: PendingMessage) => item.id === receipt.id))).toBe(false);
    appendFileSync(transcript, piLine("u1", "a0", "user", "during compaction"));
    await f.socket.wait((frame) => frame.type === "pending-messages" && frame.removed?.some((item: any) => item.id === receipt.id && item.outcome === "consumed"));
  }, 20_000);

  it("checks active Pi receipt capacity per connection before typing", async () => {
    const transcript = piFile("pi-capacity");
    const f = await setup("pi-capacity", "pi", "› Message\n", { piReceiptLimit: 1 }, false, transcript);
    f.socket.send({ type: "conversation-watch", pane_id: f.pane, enabled: true });
    f.socket.send({ type: "submit", id: 910, pane_id: f.pane, text: "owner one", payload: "owner one", delivery: "immediate" });
    expect((await f.socket.result(910)).ok).toBe(true);
    const ownerSent = await f.socket.wait((frame) => frame.type === "pending-messages" && frame.messages.some((item: PendingMessage) => item.text === "owner one"));
    const ownerReceipt = ownerSent.messages.find((item: PendingMessage) => item.text === "owner one");

    const other = await f.another(true, true);
    other.send({ type: "submit", id: 911, pane_id: f.pane, text: "other owner", payload: "other owner", delivery: "immediate" });
    expect((await other.result(911)).ok).toBe(true);
    await other.wait((frame) => frame.type === "pending-messages" && frame.messages.some((item: PendingMessage) => item.text === "other owner"));

    await f.waitBytes(`${paste("other owner")}\r`);
    const before = f.bytes();
    f.socket.send({ type: "submit", id: 912, pane_id: f.pane, text: "over limit", payload: "over limit", delivery: "immediate" });
    expect(await f.socket.result(912)).toMatchObject({ ok: false, code: "pending_limit" });
    expect(f.bytes()).toBe(before);

    // Pi moves to another session: its extension and herdr's own report both name the new file
    const replacement = piFile("pi-capacity-replacement");
    fakePiTranscripts.set(f.pane, replacement);
    await herdrRpc("pane.report_agent_session", { pane_id: f.pane, source: "herdr:pi", agent: "pi", seq: 1_000_000, agent_session_path: replacement, session_start_source: "startup" });
    const mismatch = await f.another(true, true);
    await f.socket.wait((frame) => frame.type === "pending-messages" && frame.messages.some((item: PendingMessage) => item.text === "owner one" && item.error?.code === "pi_transcript_target_changed"));
    mismatch.send({ type: "ping", id: 9912 });
    await mismatch.wait((frame) => frame.type === "pong" && frame.id === 9912);
    f.socket.send({ type: "submit", id: 916, pane_id: f.pane, text: "while unavailable", payload: "while unavailable", delivery: "immediate" });
    expect(await f.socket.result(916)).toMatchObject({ ok: true });
    f.socket.send({ type: "pending-action", id: 917, pane_id: f.pane, pending_id: ownerReceipt.id, action: "discard" });
    expect((await f.socket.action(917)).ok).toBe(true);
    f.socket.send({ type: "submit", id: 918, pane_id: f.pane, text: "after discard", payload: "after discard", delivery: "immediate" });
    expect(await f.socket.result(918)).toMatchObject({ ok: false, code: "pending_limit" });
  }, 20_000);

  it("keeps the second identical send pending after only one transcript append", async () => {
    const transcript = piFile("pi-duplicate-reconcile");
    const f = await setup("pi-duplicate-reconcile", "pi", "› Message\n", {}, false, transcript);
    f.socket.send({ type: "conversation-watch", pane_id: f.pane, enabled: true });
    for (const id of [923, 924]) {
      f.socket.send({ type: "submit", id, pane_id: f.pane, text: "same", payload: "same", delivery: "immediate" });
      expect((await f.socket.result(id)).ok).toBe(true);
    }
    const sent = await f.socket.event((frame) => frame.messages.some((item) => item.request_id === 924));
    const first = sent.messages.find((item) => item.request_id === 923)!;
    const second = sent.messages.find((item) => item.request_id === 924)!;
    const consumed = f.socket.event((frame) => frame.removed?.some((item) => item.id === first.id && item.outcome === "consumed") === true);
    appendFileSync(transcript, piLine("u1", "a0", "user", "same"));
    await consumed;
    await f.another(true, true);
    f.socket.send({ type: "pending-action", id: 925, pane_id: f.pane, pending_id: second.id, action: "steer" });
    expect(await f.socket.action(925)).toMatchObject({ ok: false, code: "pending_sent" });
    const secondConsumed = f.socket.event((frame) => frame.removed?.some((item) => item.id === second.id && item.outcome === "consumed") === true);
    appendFileSync(transcript, piLine("u2", "u1", "user", "same"));
    await secondConsumed;
  }, 20_000);

  it("releases capacity for confirmation-unavailable receipts", async () => {
    // a file Pi wrote without the session header a receipt anchors on: the send goes, its confirmation is unavailable
    const transcript = join(root, `not-a-production-session-${crypto.randomUUID()}.jsonl`);
    writeFileSync(transcript, piLine("a0", null, "assistant", "working"));
    const f = await setup("pi-unconfirmed-capacity", "pi", "› Message\n", { piReceiptLimit: 1 }, false, transcript);
    f.socket.send({ type: "submit", id: 919, pane_id: f.pane, text: "unconfirmed", payload: "unconfirmed", delivery: "immediate" });
    expect((await f.socket.result(919)).ok).toBe(true);
    const sent = await f.socket.wait((frame) => frame.type === "pending-messages" && frame.messages.some((item: PendingMessage) => item.error?.code === "transcript_unconfirmed"));
    const receipt = sent.messages.find((item: PendingMessage) => item.error?.code === "transcript_unconfirmed");
    f.socket.send({ type: "submit", id: 920, pane_id: f.pane, text: "over unconfirmed", payload: "over unconfirmed", delivery: "immediate" });
    expect(await f.socket.result(920)).toMatchObject({ ok: true });
    f.socket.send({ type: "pending-action", id: 921, pane_id: f.pane, pending_id: receipt.id, action: "discard" });
    expect((await f.socket.action(921)).ok).toBe(true);
    f.socket.send({ type: "submit", id: 922, pane_id: f.pane, text: "after unconfirmed discard", payload: "after unconfirmed discard", delivery: "immediate" });
    expect((await f.socket.result(922)).ok).toBe(true);
  }, 20_000);

  it("keeps a receipt pending through transient identity and transcript lookup failures", async () => {
    const transcript = piFile("pi-transient");
    const f = await setup("pi-transient", "pi", "› Message\n", {}, false, transcript);
    f.socket.send({ type: "conversation-watch", pane_id: f.pane, enabled: true });
    f.socket.send({ type: "submit", id: 913, pane_id: f.pane, text: "survive lookup", payload: "survive lookup", delivery: "immediate" });
    expect((await f.socket.result(913)).ok).toBe(true);
    const sent = await f.socket.wait((frame) => frame.type === "pending-messages" && frame.messages.some((item: PendingMessage) => item.text === "survive lookup"));
    const receipt = sent.messages.find((item: PendingMessage) => item.text === "survive lookup");

    failedPiIdentityLookups.add(f.pane);
    const identityBarrier = await f.another(true, true);
    identityBarrier.send({ type: "ping", id: 9913 });
    await identityBarrier.wait((frame) => frame.type === "pong" && frame.id === 9913);
    expect(f.socket.seen.some((frame) => frame.type === "pending-messages" && frame.messages.some((item: PendingMessage) => item.id === receipt.id && item.error?.code === "pi_transcript_target_changed"))).toBe(false);
    failedPiIdentityLookups.delete(f.pane);

    unavailablePiTranscripts.add(f.pane);
    const pathBarrier = await f.another(true, true);
    pathBarrier.send({ type: "ping", id: 9914 });
    await pathBarrier.wait((frame) => frame.type === "pong" && frame.id === 9914);
    expect(f.socket.seen.some((frame) => frame.type === "pending-messages" && frame.messages.some((item: PendingMessage) => item.id === receipt.id && item.error?.code === "pi_transcript_target_changed"))).toBe(false);
    unavailablePiTranscripts.delete(f.pane);

    appendFileSync(transcript, piLine("u1", "a0", "user", "survive lookup"));
    await f.socket.wait((frame) => frame.type === "pending-messages" && frame.removed?.some((item: any) => item.id === receipt.id && item.outcome === "consumed"));
  }, 20_000);

  it("tracks a maximum-length message whose closing space Pi trims off its file mention", async () => {
    const transcript = piFile("pi-best-effort");
    const f = await setup("pi-best-effort", "pi", "› Message\n", {}, false, transcript);
    f.socket.send({ type: "conversation-watch", pane_id: f.pane, enabled: true });
    const text = `${"x".repeat(19_994)} @file`;
    f.socket.send({ type: "submit", id: 914, pane_id: f.pane, text, payload: text, delivery: "immediate" });
    expect(await f.socket.result(914)).toMatchObject({ ok: true });
    const sent = await f.socket.event((frame) => frame.messages.some((item) => item.request_id === 914));
    const receipt = sent.messages.find((item) => item.request_id === 914)!;
    expect(receipt.text).toBe(`${text} `);
    const consumed = f.socket.event((frame) => frame.removed?.some((item) => item.id === receipt.id && item.outcome === "consumed") === true);
    appendFileSync(transcript, piLine("u1", "a0", "user", text));
    await consumed;
  }, 20_000);

  it("matches Pi's trimmed record after closing a trailing file mention (#2454)", async () => {
    const transcript = piFile("pi-facing-text");
    const f = await setup("pi-facing-text", "pi", "› Message\n", {}, false, transcript);
    f.socket.send({ type: "conversation-watch", pane_id: f.pane, enabled: true });
    f.socket.send({ type: "submit", id: 915, pane_id: f.pane, text: "inspect @file", payload: "inspect @file", delivery: "immediate" });
    expect((await f.socket.result(915)).ok).toBe(true);
    const sent = await f.socket.wait((frame) => frame.type === "pending-messages" && frame.messages.some((item: PendingMessage) => item.request_id === 915));
    const receipt = sent.messages.find((item: PendingMessage) => item.request_id === 915);
    expect(receipt.text).toBe("inspect @file ");
    appendFileSync(transcript, piLine("u1", "a0", "user", "inspect @file"));
    await f.socket.wait((frame) => frame.type === "pending-messages" && frame.removed?.some((item: any) => item.id === receipt.id && item.outcome === "consumed"));
  }, 20_000);

  it("confirms a message Pi records trimmed, and the send queued behind it (#2454)", async () => {
    const transcript = piFile("pi-trimmed");
    const f = await setup("pi-trimmed", "pi", "› Message\n", {}, false, transcript);
    f.socket.send({ type: "conversation-watch", pane_id: f.pane, enabled: true });
    // Pi's editor expands a pasted tab to four spaces, and it trims what it records
    const padded = " \tdictated\tmessage \t";
    f.socket.send({ type: "submit", id: 916, pane_id: f.pane, text: padded, payload: padded, delivery: "immediate" });
    expect((await f.socket.result(916)).ok).toBe(true);
    f.socket.send({ type: "submit", id: 917, pane_id: f.pane, text: "next", payload: "next", delivery: "immediate" });
    expect((await f.socket.result(917)).ok).toBe(true);
    const sent = await f.socket.wait((frame) => frame.type === "pending-messages" && [916, 917].every((id) => frame.messages.some((item: PendingMessage) => item.request_id === id)));
    expect(sent.messages.find((item: PendingMessage) => item.request_id === 916).text).toBe(padded);
    const ids = [916, 917].map((id) => sent.messages.find((item: PendingMessage) => item.request_id === id).id);
    const consumed = new Set<string>();
    const both = f.socket.event((frame) => {
      for (const item of frame.removed ?? []) if (item.outcome === "consumed") consumed.add(item.id);
      return ids.every((id) => consumed.has(id));
    });
    appendFileSync(transcript, piLine("u1", "a0", "user", "dictated    message"));
    appendFileSync(transcript, piLine("u2", "u1", "user", "next"));
    await both;
  }, 20_000);
});

describe("connection-owned pending input", () => {
  it.each([
    { agent: "omp", text: "/model", expected: "/switch" },
    { agent: "codex", text: "/model", expected: "/model" },
    { agent: "omp", text: "/model x", expected: "/model x" },
    // Claude Code reads `\` + Enter as a new line: a space lets its Enter send (#2277)
    { agent: "claude", text: "see C:\\temp\\", expected: "see C:\\temp\\ " },
    { agent: "codex", text: "see C:\\temp\\", expected: "see C:\\temp\\" },
  ])("delivers queued $text as $expected to $agent", async ({ agent, text, expected }) => {
    const f = await setup("queued-model", agent, "");
    const message = await f.queue(1476, text);
    const delivered = f.socket.event((frame) => frame.removed?.some((entry) => entry.id === message.id && entry.outcome === "sent") === true);
    await herdrRpc("pane.report_agent", { pane_id: f.pane, source: "manual", agent, state: "idle" });
    // The collector can learn idle from its first snapshot and drain the queue without a pane-status frame.
    await Promise.all([delivered, f.waitBytes("\r")]);
    expect(f.bytes()).toBe(`${paste(expected)}\r`);
  }, 20_000);

  it("sends a queued message to an omp still starting only once omp reports its session, and says meanwhile what it waits for", async () => {
    // omp draws its input box, and herdr shows it at rest, before it takes an Enter: typed then, the message stays in
    // the box and never runs while its row says sent
    const f = await setup("omp-starting", "omp", "", {}, false, undefined, true);
    const message = await f.queue(1477, "queued words");
    await f.state("idle");
    await f.socket.event((frame) => frame.messages.some((row) => row.id === message.id && row.state === "queued" && row.waiting === "omp_starting"));
    expect(f.bytes()).toBe("");
    await f.ompReports();
    await f.removed(message.id);
    await f.waitBytes("\r");
    expect(f.bytes()).toBe(`${paste("queued words")}\r`);
  }, 30_000);

  it("holds a message that waits for a starting omp once the terminal is typed into, and types those keys at once", async () => {
    const f = await setup("omp-starting-typed", "omp", "", {}, false, undefined, true);
    const message = await f.queue(1478, "queued words");
    await f.state("idle");
    await f.socket.event((frame) => frame.messages.some((row) => row.id === message.id && row.waiting === "omp_starting"));
    f.socket.send({ type: "input", pane_id: f.pane, text: "x" });
    await f.waitBytes("x");
    // and the message is not pasted behind it, where omp's Enter would send both as one: it is held for its sender
    const held = await f.socket.event((frame) => frame.messages.some((row) => row.id === message.id && row.state === "held"));
    expect(held.messages.find((row) => row.id === message.id)).toMatchObject({ state: "held", error: { code: "typed_while_waiting" } });
    await f.ompReports();
    f.socket.send({ type: "input", pane_id: f.pane, text: "z" });
    await f.waitBytes("z");
    expect(f.bytes()).toBe("xz");
    f.socket.send({ type: "pending-action", id: 9, pane_id: f.pane, pending_id: message.id, action: "steer" });
    expect(await f.socket.action(9)).toMatchObject({ ok: true });
    await f.waitBytes("\r");
    expect(f.bytes()).toBe(`xz${paste("queued words")}\r`);
  }, 30_000);

  it("holds a queued message when a hookless agent process is replaced in the same terminal (regression #540)", async () => {
    const f = await setup("process-replaced", "claude", "SESSION1", {}, true);
    const before = await herdrClient.paneGet(f.pane);
    const process = (await herdrClient.paneProcessInfo(f.pane))?.foreground_processes?.find((entry) => entry.name === "claude");
    if (!process) throw new Error("SESSION1 has no foreground claude process");
    const message = await f.queue(540, "MSG-FOR-SESSION-1");
    expect(before.agent_session ?? null).toBeNull();
    expect(f.bytes()).toBe("");
    const started = new Promise<void>((resolve, reject) => {
      const watcher = watch(root, () => {
        if (!existsSync(f.replacementLog)) return;
        clearTimeout(timeout); watcher.close(); resolve();
      });
      const timeout = setTimeout(() => { watcher.close(); reject(new Error("SESSION2 did not start")); }, 10_000);
    });
    globalThis.process.kill(process.pid, "SIGKILL");
    await started;
    const after = await herdrClient.paneGet(f.pane);
    const replacement = (await herdrClient.paneProcessInfo(f.pane))?.foreground_processes?.find((entry) => entry.name === "claude");
    expect(after.terminal_id).toBe(before.terminal_id);
    expect(replacement).toBeDefined();
    expect(replacement?.pid).not.toBe(process.pid);
    const settled = f.socket.event((frame) => frame.removed?.some((entry) => entry.id === message.id)
      || frame.messages.some((entry) => entry.id === message.id && entry.state === "held"));
    await f.state("idle");
    const outcome = await settled;
    const bytes = readFileSync(f.replacementLog, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as string).join("");
    expect(outcome.messages).toContainEqual(expect.objectContaining({
      id: message.id, state: "held", error: expect.objectContaining({ code: "pending_target_changed" }),
    }));
    expect(bytes).not.toContain("MSG-FOR-SESSION-1");
  }, 30_000);

  it("holds a queued message when the agent behind a launcher listed before it is replaced (#1545)", async () => {
    const f = await setup("launcher-replaced", "claude", "SESSION1", {}, "launcher");
    const foreground = (await herdrClient.paneProcessInfo(f.pane))?.foreground_processes ?? [];
    const launcher = foreground.find((entry) => entry.argv?.[1] === join(root, "launcher", "claude"));
    const agent = foreground.find((entry) => entry.argv?.[0] === join(root, "claude"));
    if (!launcher || !agent) throw new Error(`SESSION1 has no launcher and agent in front: ${JSON.stringify(foreground)}`);
    expect(foreground.indexOf(launcher)).toBeLessThan(foreground.indexOf(agent));
    const message = await f.queue(1545, "MSG-FOR-SESSION-1");
    const started = new Promise<void>((resolve, reject) => {
      const watcher = watch(root, () => {
        if (!existsSync(f.replacementLog)) return;
        clearTimeout(timeout); watcher.close(); resolve();
      });
      const timeout = setTimeout(() => { watcher.close(); reject(new Error("SESSION2 did not start")); }, 10_000);
    });
    globalThis.process.kill(agent.pid, "SIGKILL");
    await started;
    const after = (await herdrClient.paneProcessInfo(f.pane))?.foreground_processes ?? [];
    expect(after.some((entry) => entry.pid === launcher.pid)).toBe(true);
    expect(after.find((entry) => entry.argv?.[0] === join(root, "claude"))?.pid).not.toBe(agent.pid);
    const settled = f.socket.event((frame) => frame.removed?.some((entry) => entry.id === message.id)
      || frame.messages.some((entry) => entry.id === message.id && entry.state === "held"));
    await f.state("idle");
    const outcome = await settled;
    expect(outcome.messages).toContainEqual(expect.objectContaining({
      id: message.id, state: "held", error: expect.objectContaining({ code: "pending_target_changed" }),
    }));
    expect(readFileSync(f.replacementLog, "utf8")).not.toContain("MSG-FOR-SESSION-1");
  }, 30_000);

  it("delivers to the same hookless process with unchanged pid and birth (control #540)", async () => {
    const f = await setup("same-process");
    const before = (await herdrClient.paneProcessInfo(f.pane))?.foreground_processes?.[0];
    if (!before) throw new Error("No foreground recorder");
    const birth = processStart.processStartedAt(before.pid);
    const message = await f.queue(541, "same process");
    const removed = f.socket.event((frame) => frame.removed?.some((entry) => entry.id === message.id) === true);
    await f.state("idle"); await removed; await f.waitBytes("\r");
    const after = (await herdrClient.paneProcessInfo(f.pane))?.foreground_processes?.[0];
    expect(after?.pid).toBe(before.pid);
    const afterBirth = processStart.processStartedAt(before.pid);
    if (globalThis.process.platform === "darwin" && birth !== null && afterBirth !== null) {
      expect(Math.abs(afterBirth - birth)).toBeLessThanOrEqual(1000); // control: macOS precision
    } else expect(afterBirth).toBe(birth); // control: Linux birth is exact
    expect(f.bytes()).toBe(`${paste("same process")}\r`);
  }, 30_000);

  for (const [drift, delivered] of [[600, true], [1500, false]] as const) {
    it(`${delivered ? "delivers" : "holds"} a same-pid message with ${drift} ms birth drift on darwin (control #540)`, async () => {
      const f = await setup(`darwin-birth-${drift}`);
      const process = (await herdrClient.paneProcessInfo(f.pane))?.foreground_processes?.[0];
      if (!process) throw new Error("No foreground recorder");
      let reading = 100_000;
      const birth = processStart.processStartedAtAsync;
      const compare = pendingInput.samePendingIdentity;
      const startedAt = spyOn(processStart, "processStartedAtAsync").mockImplementation(async (pid) => pid === process.pid ? reading : await birth(pid));
      const platform = spyOn(pendingInput, "samePendingIdentity").mockImplementation((before, after) => compare(before, after, "darwin"));
      try {
        const message = await f.queue(544, `darwin birth ${drift}`);
        reading += drift;
        const settled = f.socket.event((frame) => frame.removed?.some((entry) => entry.id === message.id)
          || frame.messages.some((entry) => entry.id === message.id && entry.state === "held"));
        await f.state("idle");
        const outcome = await settled;
        if (delivered) {
          expect(outcome.removed).toContainEqual({ id: message.id, outcome: "sent" });
          await f.waitBytes("\r");
          expect(f.bytes()).toBe(`${paste(message.text)}\r`);
        } else {
          expect(outcome.messages).toContainEqual(expect.objectContaining({
            id: message.id, state: "held", error: expect.objectContaining({ code: "pending_target_changed" }),
          }));
          expect(f.bytes()).toBe("");
        }
      } finally { platform.mockRestore(); startedAt.mockRestore(); }
    }, 30_000);
  }

  // A later session report can confirm the original PID record but cannot identify an already submitted message.
  it.each([false, true])("a native session becomes known after enqueue, verified at submission: %p (#540)", async verified => {
    const f = await setup("session-upgrade");
    const path = await nativeRecord(f.pane);
    const record = readFileSync(path);
    if (!verified) {
      rmSync(path);
      // a roster read that saw the record may end during this one
      expect(await unlessOvertaken(() => foregroundChoice(f.pane))).toBeNull();
    }
    const message = await f.queue(542, "session became known");
    if (!verified) writeFileSync(path, record);
    const snapshot = herdrClient.sessionSnapshot;
    const upgraded = spyOn(herdrClient, "sessionSnapshot").mockImplementation(async (...args) => {
      const current = await snapshot(...args);
      return { ...current, panes: current.panes.map((pane) => pane.pane_id === f.pane
        ? { ...pane, agent_session: { kind: "session_id", source: "cli", value: "now-known", agent: "claude" } } : pane) };
    });
    try {
      const settled = f.socket.event((frame) => frame.removed?.some((entry) => entry.id === message.id)
        || frame.messages.some((entry) => entry.id === message.id && entry.state === "held"));
      await f.state("idle");
      const outcome = await settled;
      if (!verified) {
        expect(outcome.messages).toContainEqual(expect.objectContaining({
          id: message.id, state: "held", error: expect.objectContaining({ code: "pending_target_changed" }),
        }));
        expect(f.bytes()).toBe("");
        return;
      }
      expect(outcome.removed ?? []).toContainEqual({ id: message.id, outcome: "sent" });
      await f.waitBytes("\r");
      expect(f.bytes()).toBe(`${paste("session became known")}\r`);
    } finally { upgraded.mockRestore(); }
  }, 30_000);

  for (const changed of [true, false]) it(`${changed ? "holds" : "delivers"} a message when OmO reports ${changed ? "a different" : "the same"} session on the same process (${changed ? "regression" : "control"} #540)`, async () => {
    const f = await setup(`omo-session-${changed ? "changed" : "kept"}`, "omo");
    const pid = (await herdrClient.paneProcessInfo(f.pane))!.foreground_processes!.find((entry) => entry.name === "omo")!.pid;
    const agentDir = join(root, `omo-agent-${pid}`);
    const holders = join(agentDir, "sessions", omoSessionFolder(root), "session-holders");
    mkdirSync(join(holders, "omo-first"), { recursive: true });
    writeFileSync(join(holders, "omo-first", `${pid}.json`), JSON.stringify({ pid, cwd: root, processStartedAtMs: processStart.processStartedAt(pid) }));
    const environ = processEnv.processEnviron;
    const store = spyOn(processEnv, "processEnviron").mockImplementation((id) => id === pid ? [`OMO_CODING_AGENT_DIR=${agentDir}`] : environ(id));
    // The display has not refreshed yet. Only the live holder can tell that /new changed the session.
    const session = spyOn(OmoStatus.prototype, "sessionOf").mockImplementation((paneId) => paneId === f.pane ? { cwd: root, sessionId: "omo-first" } : null);
    try {
      const message = await f.queue(543, "for the first omo session");
      expect(message.state).toBe("queued");
      if (changed) renameSync(join(holders, "omo-first"), join(holders, "omo-second"));
      const settled = f.socket.event((frame) => frame.messages.some((entry) => entry.id === message.id && entry.state === "held")
        || frame.removed?.some((entry) => entry.id === message.id) === true);
      await f.state("idle");
      const outcome = await settled;
      if (changed) {
        expect(outcome.messages).toContainEqual(expect.objectContaining({
          id: message.id, state: "held", error: expect.objectContaining({ code: "pending_target_changed" }),
        }));
        expect(f.bytes()).toBe("");
      } else {
        expect(outcome.removed).toContainEqual({ id: message.id, outcome: "sent" });
        await f.waitBytes("\r");
        expect(f.bytes()).toBe(`${paste(message.text)}\r`);
      }
    } finally { session.mockRestore(); store.mockRestore(); }
  }, 30_000);

  for (const cleared of [true, false]) it(`${cleared ? "holds" : "delivers"} a message when a hookless Claude's PID record ${cleared ? "names another session after /clear" : "keeps its session"} (${cleared ? "regression" : "control"} #540)`, async () => {
    const f = await setup(`claude-session-${cleared ? "cleared" : "kept"}`);
    expect((await herdrClient.paneGet(f.pane)).agent_session ?? null).toBeNull();
    const path = await nativeRecord(f.pane);
    const message = await f.queue(545, "for the session before clear");
    if (cleared) changeSession(path);
    const settled = f.socket.event((frame) => frame.messages.some((entry) => entry.id === message.id && entry.state === "held")
      || frame.removed?.some((entry) => entry.id === message.id) === true);
    await f.state("idle");
    const outcome = await settled;
    if (cleared) {
      expect(outcome.messages).toContainEqual(expect.objectContaining({
        id: message.id, state: "held", error: expect.objectContaining({ code: "pending_target_changed" }),
      }));
      expect(f.bytes()).toBe("");
    } else {
      expect(outcome.removed).toContainEqual({ id: message.id, outcome: "sent" });
      await f.waitBytes("\r");
      expect(f.bytes()).toBe(`${paste(message.text)}\r`);
    }
  }, 30_000);

  it("leaves a message uncertain, without its Enter, when its hookless Claude session cannot be read after its own paste (#2279)", async () => {
    const f = await setup("claude-session-unread-after-paste");
    const path = await nativeRecord(f.pane);
    const connect = holdConnect("keys");
    try {
      const message = await f.queue(2125, "for the session read before the paste");
      const settled = f.socket.event((frame) => frame.messages.some((entry) => entry.id === message.id && (entry.state === "held" || entry.state === "uncertain"))
        || frame.removed?.some((entry) => entry.id === message.id) === true);
      await f.state("idle");
      await connect.reached;
      rmSync(path);
      connect.release();
      // an Enter could commit the paste in another session: the row is left for the user to check
      expect((await settled).messages).toContainEqual(expect.objectContaining({
        id: message.id, state: "uncertain", error: expect.objectContaining({ code: "submit_changed" }),
      }));
      await f.waitBytes(paste(message.text));
      expect(f.bytes()).toBe(paste(message.text));
    } finally { connect.release(); }
  }, 30_000);

  // A saved copy with no original target cannot be resent to the session that happens to be selected now.
  it("refuses a saved Claude copy without a selection and delivers a verified copy once", async () => {
    const f = await setup("copy-without-target");
    const binding = await f.socket.target(f.pane);
    await f.state("idle");
    const frame = { type: "submit", pane_id: f.pane, text: "copy", payload: paste("copy"), resend_id: "copy" };
    f.socket.send({ ...frame, id: 1 });
    expect(await f.socket.result(1)).toMatchObject({ ok: false, code: "pending_target_changed" });
    expect(f.bytes()).toBe("");
    f.socket.send({ ...frame, id: 2, agent_only: true, pending_target: binding, resend_generation: 1 });
    expect(await f.socket.result(2)).toMatchObject({ ok: true });
    await f.waitBytes("\r");
    expect(f.bytes()).toBe(`${paste("copy")}\r`);
  }, 30_000);

  for (const originalFirst of [false, true]) it(`regression: two connections share refusal then retry a new attempt once (original first=${originalFirst})`, async () => {
    const rule = "\u2500".repeat(60), footer = "[Haiku 4.5] \u2502 project";
    const f = await setup("copy-retry", "claude", `  \u273b Cooked for 1s\n${rule}\n\u276f occupied draft\n${rule}\n  ${footer}\n`);
    const binding = await f.socket.target(f.pane);
    let resendId = "retry-copy-id";
    if (originalFirst) {
      f.socket.send({ type: "submit", id: 0, pane_id: f.pane, text: "retry copy", payload: "unused", delivery: "hold", agent_only: true, pending_target: binding });
      const held = await f.socket.result(0);
      expect(held.pending?.state).toBe("held");
      resendId = held.pending.id;
    }
    await f.state("idle");
    const other = await f.another();
    const send = (socket: Socket, id: number, generation: number) => socket.send(originalFirst && socket === f.socket
      ? { type: "pending-action", id, pane_id: f.pane, pending_id: resendId, action: "steer", resend_generation: generation }
      : { type: "submit", id, pane_id: f.pane, text: "retry copy", payload: paste("retry copy"), agent_only: true, pending_target: binding, resend_id: resendId, resend_generation: generation });
    const originalResult = (id: number) => originalFirst ? f.socket.action(id) : f.socket.result(id);
    send(f.socket, 1, 0); send(other, 2, 0);
    expect(await originalResult(1)).toMatchObject({ ok: false, code: "input_draft" });
    expect(await other.result(2)).toMatchObject({ ok: false, code: "input_draft" });
    let output = "";
    const processed = new Set<object>();
    const drawn = f.socket.wait((frame) => {
      if (frame.type !== "pty-data" || processed.has(frame)) return false;
      processed.add(frame); output += frame.data;
      return output.includes("run the tests");
    }, f.socket.seen.length);
    writeFileSync(f.screenFile, `  \u273b Cooked for 1s\n${rule}\n\u276f \u001b[2mrun the tests\u001b[0m\n${rule}\n  ${footer} \n`);
    await drawn;
    send(other, 3, 0);
    expect(await other.result(3)).toMatchObject({ ok: false, code: "input_draft" });
    send(f.socket, 4, 1); send(other, 5, 1);
    expect(await originalResult(4)).toMatchObject({ ok: true });
    expect(await other.result(5)).toMatchObject({ ok: true });
    other.send({ type: "submit", id: 6, pane_id: f.pane, text: "retry-barrier", payload: "retry-barrier", typed: true });
    expect(await other.result(6)).toMatchObject({ ok: true });
    await f.waitBytes("retry-barrier\r");
    expect(f.bytes().split("retry copy").length - 1).toBe(1);
  }, 30_000);
  for (const copyFirst of [false, true]) it(`regression: shares a held row's send with its saved copy (copy first=${copyFirst})`, async () => {
    const f = await setup("cross-tab-held");
    const binding = await f.socket.target(f.pane);
    f.socket.send({ type: "submit", id: 1, pane_id: f.pane, text: "held cross tab", payload: "unused", delivery: "hold", agent_only: true, pending_target: binding });
    const answer = await f.socket.result(1);
    expect(answer.pending?.state).toBe("held");
    await f.state("idle");
    const other = await f.another();
    const copy = () => other.send({ type: "submit", id: 2, pane_id: f.pane, text: "held cross tab", payload: paste("held cross tab"), agent_only: true, pending_target: binding, resend_id: answer.pending.id });
    const original = () => f.socket.send({ type: "pending-action", id: 3, pane_id: f.pane, pending_id: answer.pending.id, action: "steer" });
    if (copyFirst) { copy(); expect(await other.result(2)).toMatchObject({ ok: true }); original(); }
    else { original(); expect(await f.socket.action(3)).toMatchObject({ ok: true }); copy(); }
    const copied = await other.result(2);
    expect(copied).toMatchObject({ ok: true });
    expect(copied.typed_now).toBe(copyFirst ? true : undefined);
    expect(await f.socket.action(3)).toMatchObject({ ok: true });
    other.send({ type: "submit", id: 4, pane_id: f.pane, text: "barrier", payload: "barrier", typed: true });
    expect(await other.result(4)).toMatchObject({ ok: true });
    await f.waitBytes("barrier\r");
    expect(f.bytes().split("held cross tab").length - 1).toBe(1);
  }, 30_000);
  it("reconciles a late Codex completed user item through the production conversation watcher", async () => {
    let clientId: string | undefined;
    const steer = spyOn(CodexServers.prototype, "steerTarget").mockImplementation(() => ({
      threadId: "receipt-session", send: async (_text, id, beforeWrite, writing) => { await beforeWrite(); writing(); clientId = id; return "unknown"; },
    }));
    try {
      const transcript = join(root, "codex-native-receipt.jsonl");
      writeFileSync(transcript, JSON.stringify({ type: "session_meta", timestamp: new Date().toISOString(), payload: { id: "receipt-session", cwd: root } }) + "\n");
      const f = await setup("codex-native-receipt", "codex", "• Working (2s • esc to interrupt)\n› Ask Codex to do anything\n");
      fakeCodexTranscripts.set(f.pane, transcript);
      f.socket.send({ type: "conversation-watch", pane_id: f.pane, enabled: true });
      await f.socket.wait((frame) => frame.type === "conversation-changed" && frame.pane_id === f.pane && !frame.signature.startsWith("unavailable:"));
      const row = await f.queue(1, "the native transcript confirms this message");
      const follower = await f.queue(2, "later held message");
      f.socket.send({ type: "pending-action", id: 10, pane_id: f.pane, pending_id: row.id, action: "steer" });
      expect(await f.socket.action(10)).toMatchObject({ ok: false, code: "submit_changed" });
      const payload = {
        type: "item_completed", thread_id: "receipt-session", turn_id: "active-turn",
        item: { type: "UserMessage", id: "accepted-user-item", client_id: clientId, content: [{ type: "text", text: row.text, text_elements: [] }] },
      };
      appendFileSync(transcript, JSON.stringify({ type: "event_msg", timestamp: new Date().toISOString(), payload }) + "\n");
      const confirmed = await f.removed(row.id, "consumed");
      expect(confirmed.messages).toMatchObject([{ id: follower.id, state: "held" }]);
      expect(confirmed.messages.some((message: PendingMessage) => message.id === row.id)).toBe(false);
      expect(f.bytes()).toBe("");
    } finally { steer.mockRestore(); }
  }, 30_000);

  it("sends a queued Codex message at rest as a turn through the server Ovis started, typing nothing", async () => {
    const turns: string[] = [];
    const status = spyOn(codexServer, "servedStatus").mockReturnValue({ threadId: "t1", context: null, model: null });
    const turn = spyOn(codexServer, "servedTurn").mockImplementation(async (_pane, threadId, input, _id, mayWrite) => {
      if (!mayWrite()) return "unsent";
      turns.push(`${threadId}:${input}`);
      return { turn: "started", over: Promise.resolve(true) };
    });
    try {
      const f = await setup("codex-queued-turn", "codex");
      const before = inputLedger.mark(f.pane);
      const row = await f.queue(1, "follow after work");
      // the turn's end, by report or as herdr reads the screen itself: the row's own send is what is awaited
      await herdrRpc("pane.report_agent", { pane_id: f.pane, source: "manual", agent: "codex", state: "idle" });
      await f.removed(row.id, "sent");
      expect(turns).toEqual(["t1:follow after work"]);
      expect(inputLedger.mark(f.pane)).toBe(before + 1);
      expect(f.bytes()).toBe("");
    } finally { status.mockRestore(); turn.mockRestore(); }
  }, 30_000);

  it("types nothing of a queued Codex message discarded while the server Ovis started was asked", async () => {
    const status = spyOn(codexServer, "servedStatus").mockReturnValue({ threadId: "t1", context: null, model: null });
    const asked = Promise.withResolvers<void>(), discarded = Promise.withResolvers<void>();
    const turn = spyOn(codexServer, "servedTurn").mockImplementation(async (_pane, _threadId, _input, _id, mayWrite) => {
      asked.resolve();
      await discarded.promise;
      return mayWrite() ? { turn: "started", over: Promise.resolve(true) } : "unsent";
    });
    try {
      const f = await setup("codex-queued-turn-discard", "codex");
      const row = await f.queue(1, "discard me");
      await herdrRpc("pane.report_agent", { pane_id: f.pane, source: "manual", agent: "codex", state: "idle" });
      await asked.promise;
      f.socket.send({ type: "pending-action", id: 10, pane_id: f.pane, pending_id: row.id, action: "discard" });
      // frames of one connection are handled in order: an answer for another pane says the discard was taken in
      f.socket.send({ type: "pending-action", id: 12, pane_id: "no-such-pane", pending_id: row.id, action: "discard" });
      await f.socket.action(12);
      discarded.resolve();
      expect((await f.socket.action(10)).ok).toBe(true);
      f.socket.send({ type: "submit", id: 11, pane_id: f.pane, text: "barrier", payload: "barrier", typed: true });
      expect((await f.socket.result(11)).ok).toBe(true);
      await f.waitBytes("barrier\r");
      expect(f.bytes()).toBe("barrier\r");
    } finally { status.mockRestore(); turn.mockRestore(); }
  }, 30_000);

  it("holds a queued Codex message when the server loses its thread before turn/start", async () => {
    const status = spyOn(codexServer, "servedStatus").mockReturnValue({ threadId: "t1", context: null, model: null });
    const turn = spyOn(codexServer, "servedTurn").mockResolvedValue("changed");
    try {
      const f = await setup("codex-queued-turn-changed", "codex");
      const row = await f.queue(1, "bound to t1");
      const before = inputLedger.mark(f.pane);
      await herdrRpc("pane.report_agent", { pane_id: f.pane, source: "manual", agent: "codex", state: "idle" });
      const settled = await f.socket.event(frame => frame.messages.some(item => item.id === row.id && item.state === "held")
        || frame.removed?.some(item => item.id === row.id) === true);
      expect(settled.messages).toMatchObject([{ id: row.id, text: row.text, state: "held", error: { code: "pending_target_changed" } }]);
      expect(inputLedger.mark(f.pane)).toBe(before);
      expect(f.bytes()).toBe("");
    } finally { status.mockRestore(); turn.mockRestore(); }
  }, 30_000);

  it.each(["changed before write", "refused after write", "lost reply"])("records only written Codex steers and holds refused messages: %s", async scenario => {
    const steer = spyOn(CodexServers.prototype, "steerTarget").mockImplementation(() => ({
      threadId: "t1",
      send: async (_text, _id, beforeWrite, writing) => {
        await beforeWrite();
        if (scenario !== "changed before write") writing();
        return scenario === "lost reply" ? "unknown" : "changed";
      },
    }));
    try {
      const f = await setup("codex-steer-refused", "codex", "• Working (2s • esc to interrupt)\n› Ask Codex to do anything\n");
      const row = await f.queue(1, "steer me");
      const follower = await f.queue(2, "after me");
      const before = inputLedger.mark(f.pane);
      f.socket.send({ type: "pending-action", id: 10, pane_id: f.pane, pending_id: row.id, action: "steer" });
      const lost = scenario === "lost reply";
      const code = lost ? "submit_changed" : "pending_target_changed";
      expect(await f.socket.action(10)).toMatchObject({ ok: false, code });
      const state = lost ? "uncertain" : "held";
      const settled = await f.socket.event(frame => frame.messages.some(item => item.id === row.id && item.state === state)
        && frame.messages.some(item => item.id === follower.id && item.state === "held"));
      expect(settled.messages.find(item => item.id === row.id)).toMatchObject({ text: row.text, state, error: { code } });
      const uncertain = f.socket.seen.some(frame => frame.type === "pending-messages"
        && frame.messages.some((item: PendingMessage) => item.id === row.id && item.state === "uncertain"));
      expect(uncertain).toBe(lost);
      expect(inputLedger.mark(f.pane) - before).toBe(scenario === "changed before write" ? 0 : 1);
      expect(f.bytes()).toBe("");
    } finally { steer.mockRestore(); }
  }, 30_000);

  it("keeps an explicit terminal Send now uncertain without a send-specific acknowledgement", async () => {
    const status = "Working (5s • esc to interrupt) · 1 background terminal running · /ps to view · /stop to close";
    const composer = "› Ask Codex to do anything\n  GPT-6.2-Sol default · /workspace\n  ← for agents · ? for shortcuts";
    const before = `› earlier input\n\n${status}\n\n${composer}\n`;
    const f = await setup("codex-immediate-acceptance", "codex", before);
    const message = await f.queue(1, "send this now");
    f.socket.send({ type: "pending-action", id: 10, pane_id: f.pane, pending_id: message.id, action: "steer" });
    await f.waitBytes("\r");
    await f.showScreen(before.replace(status, `› ${message.text}\n\n${status}`));
    const result = await f.socket.action(10);
    expect(f.bytes()).toBe(`${paste(message.text)}\r`);
    expect(result).toMatchObject({ ok: false, code: "submit_changed" });
  }, 30_000);

  it("keeps terminal Codex Send now uncertain after a matching panel without a receipt (#4769)", async () => {
    const f = await setup("codex-send-now-panel", "codex"); const message = await f.queue(1, "send this now");
    f.socket.send({ type: "pending-action", id: 10, pane_id: f.pane, pending_id: message.id, action: "steer" });
    await f.waitBytes("\r");
    expect(f.bytes()).toBe(`${paste(message.text)}\r`);
    await f.showScreen(codexSteering(message.text));
    const result = await f.socket.action(10);
    const settled = await f.socket.event((frame) => frame.messages.some((item) => item.id === message.id && item.state === "uncertain")
      || frame.removed?.some((item) => item.id === message.id) === true);
    expect(settled.messages).toMatchObject([{ id: message.id, state: "uncertain", error: { code: "submit_changed" } }]);
    expect(result).toMatchObject({ ok: false, code: "submit_changed" });

    f.socket.send({ type: "pending-action", id: 11, pane_id: f.pane, pending_id: message.id, action: "steer" });
    expect(await f.socket.action(11)).toMatchObject({ ok: false, code: "pending_uncertain" });
    await f.waitBytes("\u001b");
    expect(f.bytes()).toBe(`${paste(message.text)}\r\u001b`);
  }, 30_000);
});
