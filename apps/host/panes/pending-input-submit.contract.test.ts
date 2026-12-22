import { afterAll, describe, expect, it, mock, spyOn } from "bun:test";
import { chmodSync, copyFileSync, existsSync, readFileSync, watch, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createServer, TYPED_SETTLE_MS } from "../index.ts";
import * as herdrClient from "../herdr/client.ts";
import { herdrRpc, paneRead, paneScrollInfo, sessionSnapshot } from "../herdr/client.ts";
import { noteSubmitted } from "./command-sends.ts";
import { parseInteractivePrompt } from "./prompt-read.ts";
import type { PendingMessage } from "../../../packages/protocol/protocol.ts";
import * as pendingInput from "./pending-input.ts";
import { foregroundChoice } from "../agents/claude/claude-selection.ts";
import * as agentLaunchModule from "./agent-launch.ts";
import { approval, changeSession, codexSteering, paste, pendingInputFixture, Socket } from "../herdr/pending-input.test-helpers.ts";

const { root, claudeEnv, active, RUN, setup, nativeRecord, holdConnect, herdrWrites } = await pendingInputFixture();

const launches: string[] = [];
const realLaunch = agentLaunchModule.agentLaunch;
let standInLaunch = false;
let startBeforeQueue: ((pane: string) => Promise<void>) | undefined;
let standInPid: number | null = null;
let launchHold: { reached: () => void; release: Promise<void> } | null = null;
const originalAgentLaunch = { ...agentLaunchModule };
await mock.module("./agent-launch.ts", () => ({
  ...originalAgentLaunch,
  agentLaunch: async (...args: Parameters<typeof realLaunch>) => {
    if (!standInLaunch) return realLaunch(...args);
    launches.push(String(args[1].kind));
    await startBeforeQueue?.(args[0]);
    const hold = launchHold;
    if (hold) { launchHold = null; hold.reached(); await hold.release; }
    if (standInPid !== null) args[2]?.(standInPid);
    return { agent_started: true as const };
  },
}));
afterAll(async () => { await mock.module("./agent-launch.ts", () => originalAgentLaunch); });

describe("connection-owned pending input", () => {
  it("marks a queued send typed at once as typed now, and never its replay or a discarded row's", async () => {
    const f = await setup("typed-now");
    await f.state("idle");
    const asked = Date.now();
    f.socket.send({ type: "submit", id: 1, pane_id: f.pane, text: "typed at once", payload: "unused\r", delivery: "queue" });
    const fresh = await f.socket.result(1);
    expect(fresh).toMatchObject({ ok: true, typed_now: true });
    expect(fresh.pending).toBeUndefined();
    expect(Date.parse(fresh.sending_at)).toBeGreaterThanOrEqual(asked);
    expect(Date.parse(fresh.sending_at)).toBeLessThanOrEqual(Date.now());
    await f.waitBytes(`${paste("typed at once")}\r`);
    const bytes = f.bytes(), from = f.socket.seen.length;
    f.socket.send({ type: "submit", id: 1, pane_id: f.pane, text: "typed at once", payload: "unused\r", delivery: "queue" });
    const replay = await f.socket.wait((frame) => frame.type === "submit-result" && frame.id === 1, from);
    expect(replay.ok).toBe(true);
    expect(replay.typed_now).toBeUndefined();
    expect(replay.sending_at).toBeUndefined();
    expect(f.bytes()).toBe(bytes);
    await f.state("working");
    const row = await f.queue(2, "discarded follow-up");
    f.socket.send({ type: "pending-action", id: 3, pane_id: f.pane, pending_id: row.id, action: "discard" });
    expect((await f.socket.action(3)).ok).toBe(true);
    await f.removed(row.id, "discarded");
    const again = f.socket.seen.length;
    f.socket.send({ type: "submit", id: 2, pane_id: f.pane, text: "discarded follow-up", payload: "unused\r", delivery: "queue" });
    const discarded = await f.socket.wait((frame) => frame.type === "submit-result" && frame.id === 2, again);
    expect(discarded.ok).toBe(true);
    expect(discarded.pending).toBeUndefined();
    expect(discarded.typed_now).toBeUndefined();
    expect(discarded.sending_at).toBeUndefined();
    expect(f.bytes()).toBe(bytes);
  }, 30_000);

  it("stamps an immediate send's result with the PC's clock before it typed", async () => {
    const f = await setup("immediate-stamp");
    await f.state("idle");
    const asked = Date.now();
    f.socket.send({ type: "submit", id: 1, pane_id: f.pane, text: "sent at once", payload: paste("sent at once") });
    const answer = await f.socket.result(1);
    expect(answer.ok).toBe(true);
    expect(Date.parse(answer.sending_at)).toBeGreaterThanOrEqual(asked);
    expect(Date.parse(answer.sending_at)).toBeLessThanOrEqual(Date.now());
    await f.waitBytes(`${paste("sent at once")}\r`);
  }, 30_000);

  it("takes no colors from a scrolled viewport: an older grey box with the typed words holds the message", async () => {
    const f = await setup("draft-scrolled");
    const rule = "\u2500".repeat(60);
    const filler = Array.from({ length: 40 }, (_, index) => `  output line ${index + 1}`).join("\n");
    await f.showScreen(`${rule}\n\u276f \u001b[2mrun the tests\u001b[0m\n${rule}\n  [Haiku 4.5] older\n${filler}\n${rule}\n\u276f run the tests\n${rule}\n  [Haiku 4.5] \u2502 project\n`, "[Haiku 4.5] \u2502 project");
    const message = await f.queue(1, "queued message");
    const top = (await paneScrollInfo(f.pane))!.max_offset_from_bottom;
    expect(top).toBeGreaterThan(0);
    await herdrRpc("pane.scroll", { pane_id: f.pane, offset_from_bottom: top });
    expect((await paneRead({ paneId: f.pane, source: "visible", format: "text" })).text).toContain("[Haiku 4.5] older");
    await f.state("idle");
    const held = await f.socket.wait((frame) => frame.type === "pending-messages" && frame.pane_id === f.pane
      && frame.messages.some((item: PendingMessage) => item.id === message.id && item.state === "held"));
    expect(held.messages.find((item: PendingMessage) => item.id === message.id).error.code).toBe("input_draft");
    expect(f.bytes()).toBe("");
  }, 30_000);

  it("sends over Claude's grey suggestion while the viewport is scrolled into the history", async () => {
    const f = await setup("grey-scrolled");
    // the recording's width: its rules span 119 of 120 columns, and would wrap at the helper's 100
    const from = f.socket.seen.length;
    f.socket.send({ type: "attach", pane_id: f.pane, cols: 120, rows: 30 });
    await f.socket.wait((frame) => frame.type === "input-ready" && frame.pane_id === f.pane && frame.ready !== false, from);
    // recorded from Claude Code 2.1.311 after a turn: the live box shows its suggestion "do it", dim, under its own cursor
    const recorded = readFileSync(join(import.meta.dir, "../fixtures/claude-suggestion-2.1.311-119.ansi"), "utf8");
    const filler = Array.from({ length: 60 }, (_, index) => `  output line ${index + 1}`).join("\n");
    await f.showScreen(`${filler}\n${recorded}`, "Restart to update");
    await f.state("idle");
    // the user scrolled the terminal up: herdr's viewport, shared by every client, no longer shows the box
    const top = (await paneScrollInfo(f.pane))!.max_offset_from_bottom;
    expect(top).toBeGreaterThan(0);
    await herdrRpc("pane.scroll", { pane_id: f.pane, offset_from_bottom: top });
    expect((await paneRead({ paneId: f.pane, source: "visible", format: "text" })).text).not.toContain("do it");
    f.socket.send({ type: "submit", id: 1, pane_id: f.pane, text: "next message", payload: "next message" });
    expect(await f.socket.result(1)).toMatchObject({ ok: true });
    await f.waitBytes(`${paste("next message")}\r`);
    expect(f.bytes()).toBe(`${paste("next message")}\r`);
  }, 30_000);

  it("answers `restored` from the live box only: an older box in a scrolled viewport is no restored copy", async () => {
    const f = await setup("restored-scrolled");
    const rule = "\u2500".repeat(60);
    const filler = Array.from({ length: 40 }, (_, index) => `  output line ${index + 1}`).join("\n");
    const restored = async () => (await (await fetch(`http://localhost:${f.port}/api/pane/prompt?pane_id=${encodeURIComponent(f.pane)}`)).json() as { restored: string | null }).restored;
    noteSubmitted(f.pane, "run the tests");
    await f.state("idle");
    await f.showScreen(`${rule}\n\u276f run the tests\n${rule}\n  [Haiku 4.5] older\n${filler}\n${rule}\n\u276f\u00a0\n${rule}\n  [Haiku 4.5] \u2502 project\n`, "[Haiku 4.5] \u2502 project");
    const top = (await paneScrollInfo(f.pane))!.max_offset_from_bottom;
    await herdrRpc("pane.scroll", { pane_id: f.pane, offset_from_bottom: top });
    expect((await paneRead({ paneId: f.pane, source: "visible", format: "text" })).text).toContain("[Haiku 4.5] older");
    expect(await restored()).toBeNull();
    await herdrRpc("pane.scroll", { pane_id: f.pane, offset_from_bottom: 0 });
    await f.showScreen(`${rule}\n\u276f run the tests\n${rule}\n  [Haiku 4.5] \u2502 project\n`, "[Haiku 4.5] \u2502 project");
    expect(await restored()).toBe("run the tests");
  }, 30_000);

  it("reads the pane's live screen: a menu drawn below a scrolled viewport still stops Send now", async () => {
    const f = await setup("scrolled", "codex"); const message = await f.queue(1, "after the menu");
    const history = Array.from({ length: 150 }, (_, index) => `line ${index + 1}`).join("\n");
    await f.showScreen(`${history}\n${approval}`, approval);
    const { pane: { scroll } } = await herdrRpc<{ pane: { scroll: { offset_from_bottom: number; viewport_rows: number } } }>("pane.scroll", { pane_id: f.pane, offset_from_bottom: 60 });
    expect(scroll.offset_from_bottom).toBeGreaterThanOrEqual(scroll.viewport_rows);
    expect((await paneRead({ paneId: f.pane, source: "visible", format: "text" })).text).not.toContain("Would you like");
    f.socket.send({ type: "pending-action", id: 2, pane_id: f.pane, pending_id: message.id, action: "steer" });
    expect(await f.socket.action(2)).toMatchObject({ ok: false, code: "agent_blocked" });
    expect(f.bytes()).toBe("");
  }, 30_000);

  it("leaves a model list no reader could read alone, where Enter would save a default", async () => {
    const f = await setup("model-list"); const message = await f.queue(1, "after the list");
    const list = ["❯ /model", "", "  Select model", "  Switch between Claude models. Your pick becomes the default for new sessions.", "",
      "    1.  Default (recommended)  Opus 5.5 with 1M context", "  ❯ 2.  Opus", "        4.7                    Best for everyday, complex tasks", "",
      "  ◐ Medium effort (default) ←/→ to adjust", "", "  Enter to set as default · s to use this session only · Esc to cancel", ""].join("\n");
    expect(parseInteractivePrompt("claude", list)).toBeNull();
    await f.showScreen(list);
    f.socket.send({ type: "pending-action", id: 2, pane_id: f.pane, pending_id: message.id, action: "steer" });
    expect(await f.socket.action(2)).toMatchObject({ ok: false, code: "agent_blocked" });
    await f.showScreen(list.replace("  Enter to set as default · s to use this session only · Esc to cancel\n", "  Enter to set as default · s to use this session only · Esc to\n  cancel\n──────────── Session name ─\n"));
    f.socket.send({ type: "pending-action", id: 3, pane_id: f.pane, pending_id: message.id, action: "steer" });
    expect(await f.socket.action(3)).toMatchObject({ ok: false, code: "agent_blocked" });
    expect(f.bytes()).toBe("");
  }, 30_000);

  it("does not take a model list's hint above later output for an open list", async () => {
    const f = await setup("stale-list"); const message = await f.queue(1, "after the old list");
    await f.showScreen("  Enter to set as default · s to use this session only · Esc to cancel\nSome later output\n› Message\n");
    f.socket.send({ type: "pending-action", id: 2, pane_id: f.pane, pending_id: message.id, action: "steer" });
    expect(await f.socket.action(2)).toMatchObject({ ok: true });
    await f.waitBytes("\r"); expect(f.bytes()).toBe(`${paste("after the old list")}\r`);
  }, 30_000);

  it("supports pending input on a mirrored attachment without a PTY sidecar", async () => {
    const f = await setup("mirror", "claude", "› Message\n", { terminalAttach: false });
    const message = await f.queue(1, "mirror 한글\nnext"); expect(f.bytes()).toBe("");
    await herdrRpc("pane.report_agent", { pane_id: f.pane, source: "manual", agent: "claude", state: "idle" });
    await f.removed(message.id); await f.waitBytes("\r"); expect(f.bytes()).toBe(`${paste(message.text)}\r`);
  }, 30_000);

  it("rejects unattached owners and paste-control injection without accepting input", async () => {
    const f = await setup("input-guard"); const other = await f.another(false);
    other.send({ type: "submit", id: 1, pane_id: f.pane, text: "not attached", payload: "not attached", delivery: "queue" });
    expect(await other.result(1)).toMatchObject({ ok: false, code: "input_not_ready" });
    f.socket.send({ type: "submit", id: 2, pane_id: f.pane, text: "escape\u001b[201~\r", payload: "unused", delivery: "queue" });
    expect(await f.socket.result(2)).toMatchObject({ ok: false, code: "invalid_submit_text" });
    expect(f.bytes()).toBe(""); expect(f.socket.seen.some((frame) => frame.type === "pending-messages")).toBe(false);
  }, 30_000);

  for (const mirror of [false, true]) it(`rejects malformed immediate framing on shell and mirror paths (${mirror ? "mirror" : "attached shell"})`, async () => {
    const f = await setup(mirror ? "framing-mirror" : "framing-shell", "bash", "$ ", mirror ? { terminalAttach: false } : {});
    const writes = () => herdrWrites.filter((write) => write.endsWith(` ${f.pane}`)).length;
    const sentinel = "touch /tmp/herdr-web-ui-framing-sentinel";
    const forged = [
      // its own terminator, then a CR that would run the line after it
      { text: `ok\u001b[201~\r${sentinel}`, payload: `${paste("ok")}\r${sentinel}\u001b[201~` },
      { text: "ok", payload: `${paste("ok")}\r${sentinel}` },
      // a payload its text does not name, and markers twice over
      { text: "ls", payload: sentinel },
      { text: "ls", payload: paste(paste("ls")) },
      { text: "ls", payload: `\u001b[201~ls\u001b[200~` },
      // a hidden trailing CR: an Enter of its own besides the bridge's
      { text: "ls", payload: "ls\r" },
    ];
    let id = 100;
    const refused = async (frame: Record<string, unknown>, code = "invalid_submit_text", socket = f.socket) => {
      socket.send({ type: "submit", id: ++id, pane_id: f.pane, ...frame });
      expect(await socket.result(id), JSON.stringify(frame).slice(0, 120)).toMatchObject({ ok: false, code });
    };
    for (const typed of [false, true]) for (const frame of forged) await refused({ ...frame, ...(typed ? { typed: true } : {}) });
    // a forged send over a named draft clears nothing; one under a held-copy id reserves nothing
    await refused({ text: "ls", payload: "ls\r", clear_draft: "old draft" });
    await refused({ text: "ls", payload: "ls\r", resend_id: "forged-copy" });
    await refused({ text: "x".repeat(20_001), payload: "x".repeat(20_001) });
    await refused({ text: "x".repeat(32_769), payload: "x".repeat(32_769), typed: true });
    // an observing connection is refused for its role, forged or not
    const watcher = await f.another();
    watcher.send({ type: "role", mode: "observe" }); await watcher.wait((frame) => frame.type === "role-ack" && frame.mode === "observe");
    await refused({ text: "ls", payload: "ls" }, "read_only", watcher);
    await refused(forged[0]!, "read_only", watcher);
    expect(writes(), "no text, key or draft-clear write").toBe(0);
    expect(f.bytes()).toBe("");

    f.socket.send({ type: "input", pane_id: f.pane, text: "\u001b[A" }); await f.waitBytes("\u001b[A");
    f.socket.send({ type: "input", pane_id: f.pane, text: "\u001b" }); await f.waitBytes("\u001b[A\u001b");
    let expected = "\u001b[A\u001b";
    // the longest chat message is well formed, and still none for a shell
    await refused({ text: "x".repeat(20_000), payload: "x".repeat(20_000) }, "agent_not_ready");
    for (const length of [20_001, 32_768]) {
      const text = "x".repeat(length);
      f.socket.send({ type: "submit", id: ++id, pane_id: f.pane, text, payload: text, typed: true });
      expect(await f.socket.result(id)).toMatchObject({ ok: true });
      expected += `${text}\r`; await f.waitBytes(expected);
    }
    f.socket.send({ type: "submit", id: ++id, pane_id: f.pane, text: "첫 줄\tone\nsecond ✓", payload: paste("첫 줄\tone\rsecond ✓"), typed: true });
    expect(await f.socket.result(id)).toMatchObject({ ok: true });
    expected += `${paste("첫 줄\tone\rsecond ✓")}\r`; await f.waitBytes(expected);

    // a sender that leaves while its submits wait behind earlier input: the forged one types nothing, the one
    // the bridge had already taken goes once, and nothing is typed again when another connection comes
    const keeper = await f.another();
    const hold = holdConnect("keys");
    keeper.send({ type: "submit", id: 1, pane_id: f.pane, text: "barrier", payload: "barrier", typed: true });
    await hold.reached;
    f.socket.send({ type: "submit", id: ++id, pane_id: f.pane, ...forged[0]!, typed: true });
    f.socket.send({ type: "submit", id: ++id, pane_id: f.pane, text: "taken once", payload: "taken once", typed: true });
    await f.socket.disconnect();
    hold.release();
    expect(await keeper.result(1)).toMatchObject({ ok: true });
    const later = await f.another();
    later.send({ type: "submit", id: 2, pane_id: f.pane, text: "after reconnect", payload: "after reconnect", typed: true });
    expect(await later.result(2)).toMatchObject({ ok: true });
    expected += "barrier\rtaken once\rafter reconnect\r"; await f.waitBytes(expected);
    expect(f.bytes()).toBe(expected);
    expect(f.bytes()).not.toContain(sentinel);
  }, 60_000);

  for (const stop of [false, true]) it(`checks a new blocked state after the ${stop ? "composer's Stop" : "typed ESC"}'s settling gap, before pasting`, async () => {
    const f = await setup(stop ? "stop-gap-intent" : "stop-gap"); const message = await f.queue(1, "must not paste");
    // The state comes up as the gap ends. herdr is told at the first status read that starts after the claim and no
    // sooner than the gap after the ESC, and that read waits for herdr's answer. Every read before it says the agent
    // works, so a bridge that checks before the gap, or waits out none, pastes. Told to herdr only when the "sending"
    // frame had arrived here, the state raced the gap, which runs from the ESC: on a busy PC the gap was over first
    // and the message was pasted.
    const claim = pendingInput.PendingInputs.prototype.claim;
    const snapshot = herdrClient.sessionSnapshot;
    let typedAt = Infinity, claimed = false;
    let blocked: Promise<unknown> | undefined;
    const claiming = spyOn(pendingInput.PendingInputs.prototype, "claim").mockImplementation(function (this: pendingInput.PendingInputs<unknown, unknown>, item, automatic) {
      const taken = claim.call(this, item, automatic);
      if (taken && item.message.id === message.id) claimed = true;
      return taken;
    });
    const reading = spyOn(herdrClient, "sessionSnapshot").mockImplementation(async (...args) => {
      // timers count whole milliseconds: the gap's may fire up to a millisecond before Date.now() says it is due
      if (claimed && Date.now() - typedAt >= TYPED_SETTLE_MS - 1) await (blocked ??= herdrRpc("pane.report_agent", { pane_id: f.pane, source: "manual", agent: "claude", state: "blocked" }));
      return snapshot(...args);
    });
    try {
      typedAt = Date.now();
      f.socket.send(stop ? { type: "input", pane_id: f.pane, text: "\u001b", stop: true } : { type: "input", pane_id: f.pane, text: "\u001b" });
      f.socket.send({ type: "pending-action", id: 10, pane_id: f.pane, pending_id: message.id, action: "steer" });
      await f.socket.wait((frame) => frame.type === "pending-messages" && frame.messages.some((item: PendingMessage) => item.id === message.id && item.state === "sending"));
      expect(await f.socket.action(10)).toMatchObject({ ok: false, code: "agent_blocked" });
      await f.socket.wait((frame) => frame.type === "pane-status" && frame.pane_id === f.pane && frame.agent_status === "blocked");
    } finally { claiming.mockRestore(); reading.mockRestore(); }
    await f.waitBytes("\u001b"); expect(f.bytes()).toBe("\u001b");
  }, 30_000);

  it("does not turn an automatic next turn into a steer if new work begins after paste", async () => {
    const f = await setup("new-work-gap", "claude", "› Message\n", { submitDelayMs: 750 }); const message = await f.queue(1, "must not steer");
    await f.state("idle"); await f.waitBytes("\u001b[201~"); await f.state("working");
    await f.socket.wait((frame) => frame.type === "pending-messages" && frame.messages.some((item: PendingMessage) => item.id === message.id && item.state === "uncertain"));
    expect(f.bytes()).toBe(paste("must not steer"));
  }, 30_000);

  it("holds rather than flushing when a newly sent turn never starts", async () => {
    const f = await setup("timeout", "claude", "› Message\n", { pendingStartTimeoutMs: 150 });
    const first = await f.queue(1, "first"); const second = await f.queue(2, "held second");
    await f.state("idle"); await f.removed(first.id);
    await f.socket.wait((frame) => frame.type === "pending-messages" && frame.messages.some((item: PendingMessage) => item.id === second.id && item.state === "held" && item.error?.code === "pending_turn_unconfirmed"));
    await f.waitBytes("\r"); expect(f.bytes()).toBe(`${paste("first")}\r`);
  }, 30_000);

  it("rejects ordinary queue input and Send now at a visible password prompt despite a working state", async () => {
    const f = await setup("password-before-input"); const message = await f.queue(1, "ordinary message");
    await f.showScreen("Password:");
    await herdrRpc("pane.report_agent", { pane_id: f.pane, source: "manual", agent: "claude", state: "working" });
    expect((await sessionSnapshot()).panes.find((pane) => pane.pane_id === f.pane)?.agent_status).toBe("working");
    f.socket.send({ type: "submit", id: 2, pane_id: f.pane, text: "another ordinary message", payload: "unused", delivery: "queue" });
    expect(await f.socket.result(2)).toMatchObject({ ok: false, code: "agent_blocked" });
    f.socket.send({ type: "pending-action", id: 10, pane_id: f.pane, pending_id: message.id, action: "steer" });
    expect(await f.socket.action(10)).toMatchObject({ ok: false, code: "agent_blocked" });
    expect(f.bytes()).toBe("");
  }, 30_000);

  it("cancels Enter when a passphrase prompt appears after the pending message was pasted", async () => {
    const f = await setup("passphrase-gap", "claude", "› Message\n", { submitDelayMs: 750 });
    const message = await f.queue(1, "ordinary message");
    f.socket.send({ type: "pending-action", id: 10, pane_id: f.pane, pending_id: message.id, action: "steer" });
    await f.waitBytes("\u001b[201~"); await f.showScreen("Enter passphrase:");
    await herdrRpc("pane.report_agent", { pane_id: f.pane, source: "manual", agent: "claude", state: "working" });
    expect((await sessionSnapshot()).panes.find((pane) => pane.pane_id === f.pane)?.agent_status).toBe("working");
    expect(await f.socket.action(10)).toMatchObject({ ok: false, code: "submit_changed" });
    await f.socket.wait((frame) => frame.type === "pending-messages" && frame.messages.some((item: PendingMessage) => item.id === message.id && item.state === "uncertain"));
    expect(f.bytes()).toBe(paste("ordinary message"));
  }, 30_000);

  for (const automatic of [false, true]) for (const transition of ["observe", "detach"] as const) {
    it(`permanently cancels ${automatic ? "automatic" : "explicit"} delivery after ${transition} and recovery`, async () => {
      const f = await setup(`cancel-${automatic}-${transition}`, "claude", "› Message\n", { submitDelayMs: 750 });
      await f.another();
      const message = await f.queue(1, "cancel this commit");
      if (automatic) await f.state("idle");
      else f.socket.send({ type: "pending-action", id: 10, pane_id: f.pane, pending_id: message.id, action: "steer" });
      await f.waitBytes("\u001b[201~");
      const from = f.socket.seen.length;
      if (transition === "observe") {
        f.socket.send({ type: "role", mode: "observe" });
        await f.socket.wait((frame) => frame.type === "role-ack" && frame.mode === "observe", from);
        f.socket.send({ type: "role", mode: "interact" });
        await f.socket.wait((frame) => frame.type === "role-ack" && frame.mode === "interact", from);
      } else {
        f.socket.send({ type: "detach", pane_id: f.pane });
        f.socket.send({ type: "attach", pane_id: f.pane, cols: 100, rows: 30 });
        await f.socket.wait((frame) => frame.type === "input-ready" && frame.pane_id === f.pane && frame.ready !== false, from);
      }
      if (!automatic) expect(await f.socket.action(10)).toMatchObject({ ok: false, code: "submit_changed" });
      f.socket.send({ type: "submit", id: 20, pane_id: f.pane, text: "barrier", payload: "barrier", typed: true });
      expect(await f.socket.result(20)).toMatchObject({ ok: true });
      await f.waitBytes("barrier\r");
      expect(f.bytes()).toBe(`${paste(message.text)}barrier\r`);
      expect(f.socket.seen.some((frame) => frame.type === "pending-messages" && frame.removed?.some((item: any) => item.id === message.id && item.outcome === "sent"))).toBe(false);
      expect(f.socket.seen.filter((frame) => frame.type === "pending-messages").at(-1)?.messages).toContainEqual(expect.objectContaining({ id: message.id, state: "uncertain" }));
    }, 30_000);
  }

  it("cancels a captured lease while acceptance waits behind earlier input", async () => {
    const f = await setup("acceptance-lease", "claude", "› Message\n", { submitDelayMs: 750 });
    f.socket.send({ type: "submit", id: 1, pane_id: f.pane, text: "barrier", payload: "barrier", typed: true });
    await f.waitBytes("barrier");
    f.socket.send({ type: "submit", id: 2, pane_id: f.pane, text: "must not enqueue", payload: "unused", delivery: "queue" });
    f.socket.send({ type: "role", mode: "observe" });
    await f.socket.wait((frame) => frame.type === "role-ack" && frame.mode === "observe");
    f.socket.send({ type: "role", mode: "interact" });
    await f.socket.wait((frame) => frame.type === "role-ack" && frame.mode === "interact");
    expect(await f.socket.result(2)).toMatchObject({ ok: false, code: "pending_lease_lost" });
    await f.waitBytes("barrier\r");
    expect(f.socket.seen.some((frame) => frame.type === "pending-messages")).toBe(false);
    expect(f.bytes()).toBe("barrier\r");
  }, 30_000);

  it("cancels ready-at-arrival queue input when its owner disconnects after paste", async () => {
    const f = await setup("ready-close", "claude", "› Message\n", { submitDelayMs: 750 });
    const keeper = await f.another();
    await f.state("idle");
    f.socket.send({ type: "submit", id: 1, pane_id: f.pane, text: "ready close", payload: "unused", delivery: "queue" });
    await f.waitBytes("\u001b[201~");
    await f.socket.disconnect();
    keeper.send({ type: "submit", id: 20, pane_id: f.pane, text: "barrier", payload: "barrier", typed: true });
    expect(await keeper.result(20)).toMatchObject({ ok: true });
    await f.waitBytes("barrier\r");
    expect(f.bytes()).toBe(`${paste("ready close")}barrier\r`);
  }, 30_000);

  it("rechecks a new secret prompt before committing ready-at-arrival queue input", async () => {
    const f = await setup("ready-secret", "claude", "› Message\n", { submitDelayMs: 750 });
    await f.state("idle");
    f.socket.send({ type: "submit", id: 1, pane_id: f.pane, text: "ordinary text", payload: "unused", delivery: "queue" });
    await f.waitBytes("\u001b[201~");
    await f.showScreen("Enter passphrase:");
    expect(await f.socket.result(1)).toMatchObject({ ok: false, code: "submit_changed" });
    expect(f.bytes()).toBe(paste("ordinary text"));
  }, 30_000);

  // Claude Code queues what Enter commits during a turn; its Ctrl+Enter sends it at once (#737).
  // The stand-in asks for modifyOtherKeys as Claude Code does, so herdr types Ctrl+Enter as xterm does.
  it("steers Claude with Ctrl+Enter and sends Codex an unmodified Escape after its steering panel appears", async () => {
    const ctrlEnter = "\u001b[27;5;13~";
    const f = await setup("steer-claude", "claude", "\\x1b[>4;2m› Message\n");
    const steer = await f.queue(1, "steer now"); const next = await f.queue(2, "next turn");
    f.socket.send({ type: "pending-action", id: 10, pane_id: f.pane, pending_id: steer.id, action: "steer" });
    expect(await f.socket.action(10)).toMatchObject({ ok: true }); await f.waitBytes(ctrlEnter);
    expect(f.bytes()).toBe(`${paste("steer now")}${ctrlEnter}`);
    await f.state("idle"); await f.removed(next.id); await f.waitBytes(`${paste("next turn")}\r`);
    expect(f.bytes()).toBe(`${paste("steer now")}${ctrlEnter}${paste("next turn")}\r`);

    const codex = await setup("steer-codex", "codex", "\\x1b[>4;2m› Message\n");
    const other = await codex.queue(1, "codex steer");
    codex.socket.send({ type: "pending-action", id: 10, pane_id: codex.pane, pending_id: other.id, action: "steer" });
    await codex.waitBytes("\r");
    await codex.showScreen(codexSteering("codex steer"));
    expect(await codex.socket.action(10)).toMatchObject({ ok: false, code: "submit_changed" }); await codex.waitBytes("\u001b");
    expect(codex.bytes()).toBe(`${paste("codex steer")}\r\u001b`);
  }, 45_000);

  // The paste and its key are written only once herdr's connect resolves; the sender's right is asked
  // again there (#666). Refused before the paste nothing was typed; refused before the key, the paste was.
  it("types nothing when the sender's lease lapses while the paste's connect is awaited", async () => {
    const f = await setup("guard-paste", "claude", "› Message\n");
    const message = await f.queue(1, "never pasted");
    const hold = holdConnect("text");
    f.socket.send({ type: "pending-action", id: 10, pane_id: f.pane, pending_id: message.id, action: "steer" });
    await hold.reached;
    f.socket.send({ type: "role", mode: "observe" }); await f.socket.wait((frame) => frame.type === "role-ack" && frame.mode === "observe");
    f.socket.send({ type: "role", mode: "interact" }); await f.socket.wait((frame) => frame.type === "role-ack" && frame.mode === "interact");
    hold.release();
    const answer = await f.socket.action(10);
    expect(answer.ok).toBe(false); expect(answer.code).not.toBe("submit_changed");
    f.socket.send({ type: "submit", id: 20, pane_id: f.pane, text: "barrier", payload: "barrier", typed: true });
    expect(await f.socket.result(20)).toMatchObject({ ok: true }); await f.waitBytes("barrier\r");
    expect(f.bytes()).toBe("barrier\r");
    expect(f.socket.seen.filter((frame) => frame.type === "pending-messages").at(-1)?.messages).toContainEqual(expect.objectContaining({ id: message.id, state: "held" }));
  }, 30_000);

  it("withholds the committing key when the sender's lease lapses while its connect is awaited", async () => {
    const f = await setup("guard-enter", "claude", "› Message\n");
    const message = await f.queue(1, "pasted only");
    const hold = holdConnect("keys");
    f.socket.send({ type: "pending-action", id: 10, pane_id: f.pane, pending_id: message.id, action: "steer" });
    await hold.reached; await f.waitBytes("\u001b[201~");
    f.socket.send({ type: "role", mode: "observe" }); await f.socket.wait((frame) => frame.type === "role-ack" && frame.mode === "observe");
    f.socket.send({ type: "role", mode: "interact" }); await f.socket.wait((frame) => frame.type === "role-ack" && frame.mode === "interact");
    hold.release();
    expect(await f.socket.action(10)).toMatchObject({ ok: false, code: "submit_changed" });
    f.socket.send({ type: "submit", id: 20, pane_id: f.pane, text: "barrier", payload: "barrier", typed: true });
    expect(await f.socket.result(20)).toMatchObject({ ok: true }); await f.waitBytes("barrier\r");
    expect(f.bytes()).toBe(`${paste("pasted only")}barrier\r`);
    expect(f.socket.seen.filter((frame) => frame.type === "pending-messages").at(-1)?.messages).toContainEqual(expect.objectContaining({ id: message.id, state: "uncertain" }));
  }, 30_000);
});

function written(done: () => boolean, what: string, ms: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const finish = (): boolean => { if (!done()) return false; clearTimeout(timer); watcher.close(); resolve(); return true; };
    const watcher = watch(root, finish);
    const timer = setTimeout(() => { watcher.close(); reject(new Error(what)); }, ms);
    finish();
  });
}

describe("a create request's first message", () => {
  const rule = "\u2500".repeat(60);
  const footer = "[Haiku 4.5] \u2502 project";
  const listed = (reader: Socket, pane: string, id: string, state = "queued") => reader.wait((frame) => frame.type === "pending-messages" && frame.pane_id === pane
    && frame.messages.some((item: PendingMessage) => item.id === id && item.state === state));
  const drained = async (server: ReturnType<typeof createServer>, pane: string): Promise<void> => {
    for (let step = 0; step < 2; step += 1) await expect(server.queueFirstMessage(pane, "SECOND", "claude")).rejects.toMatchObject({ code: "pending_limit" });
  };
  const herdrNames = async (reader: Socket, pane: string, agent: string | null, from: number): Promise<void> => {
    for (let at = from; ;) {
      if (((await sessionSnapshot()).panes.find((candidate) => candidate.pane_id === pane)?.agent ?? null) === agent) return;
      const frame = await reader.wait((candidate) => (candidate.type === "pane-status" && candidate.pane_id === pane) || candidate.type === "session-changed", at);
      at = reader.seen.indexOf(frame) + 1;
    }
  };
  const learned = async (server: ReturnType<typeof createServer>, reader: Socket, pane: string, agent: string, from: number, sockets: Socket[]): Promise<void> => {
    await herdrNames(reader, pane, agent, from);
    const probe = new Socket(server.port); sockets.push(probe);
    await probe.attach(pane);
    await drained(server, pane);
  };

  it("is told to the attached connection and typed once, when the agent is first ready, never again at a later turn's end", async () => {
    const f = await setup("first-once");
    const message = await f.server.queueFirstMessage(f.pane, "FIRST-MESSAGE", "claude", await f.socket.connection());
    expect(message).toMatchObject({ text: "FIRST-MESSAGE", state: "queued" });
    expect(message.request_id).toBeLessThan(0);
    await listed(f.socket, f.pane, message.id);
    expect(f.bytes()).toBe("");
    const removed = f.removed(message.id);
    await f.state("idle");
    await removed;
    await f.waitBytes(`${paste("FIRST-MESSAGE")}\r`);
    await f.state("working");
    const marker = await f.queue(1, "MARKER");
    const markerSent = f.removed(marker.id);
    await f.state("idle");
    await markerSent;
    await f.waitBytes(`${paste("MARKER")}\r`);
    expect(f.bytes()).toBe(`${paste("FIRST-MESSAGE")}\r${paste("MARKER")}\r`);
  }, 30_000);

  it("is not typed into Claude Code's open rewind dialog: it waits, and goes once the dialog is closed", async () => {
    const f = await setup("first-rewind-open");
    // Claude Code 2.1.304's confirm step on a Summarize row (recorded): an add-context field, where a
    // message and its Enter would summarize the conversation
    const dialog = readFileSync(new URL("../fixtures/claude-rewind-2.1.304-confirm-apple-summarize-from-40.txt", import.meta.url), "utf8");
    await f.showScreen(dialog, "4. Never mind");
    const message = await f.server.queueFirstMessage(f.pane, "FIRST-OVER-REWIND", "claude", await f.socket.connection());
    await f.state("idle");
    const held = await listed(f.socket, f.pane, message.id, "held");
    expect(held.messages.find((item: PendingMessage) => item.id === message.id).error.code).toBe("rewind_dialog_open");
    expect(f.bytes()).toBe("");
    await f.showScreen(`  \u273b Cooked for 1s\n${rule}\n\u276f \u001b[2mrun the tests\u001b[0m\n${rule}\n  ${footer}\n`, footer);
    f.socket.send({ type: "pending-action", id: 10, pane_id: f.pane, pending_id: message.id, action: "steer" });
    expect(await f.socket.action(10)).toMatchObject({ ok: true });
    await f.removed(message.id);
    await f.waitBytes(`${paste("FIRST-OVER-REWIND")}\r`);
  }, 30_000);

  it("is held, never typed on its own, once the page that sent it disconnects before the agent is ready: a device attaching later in Terminal or Chat gets Send now or Discard", async () => {
    const f = await setup("first-requester-gone");
    const message = await f.server.queueFirstMessage(f.pane, "FIRST-GONE", "claude", await f.socket.connection());
    await listed(f.socket, f.pane, message.id);
    await f.socket.disconnect();
    const terminal = await f.another();
    const held = await listed(terminal, f.pane, message.id, "held");
    expect(held.messages.find((item: PendingMessage) => item.id === message.id).error.code).toBe("first_message_unattended");
    terminal.send({ type: "submit", id: 7, pane_id: f.pane, text: "MARKER", payload: "unused\r", delivery: "queue" });
    const queued = await terminal.result(7);
    expect(queued.ok).toBe(true);
    const markerSent = f.removed(queued.pending.id, "sent", terminal);
    await f.state("idle", terminal);
    await markerSent;
    await f.waitBytes(`${paste("MARKER")}\r`);
    expect(f.bytes()).toBe(`${paste("MARKER")}\r`);
    const chat = await f.another(true, true);
    await listed(chat, f.pane, message.id, "held");
    chat.send({ type: "pending-action", id: 12, pane_id: f.pane, pending_id: message.id, action: "steer" });
    expect(await chat.action(12)).toMatchObject({ ok: true });
    await f.removed(message.id, "sent", chat);
    await f.waitBytes(`${paste("FIRST-GONE")}\r`);
    expect(f.bytes()).toBe(`${paste("MARKER")}\r${paste("FIRST-GONE")}\r`);
    const later = await f.another();
    const receipt = await later.wait((frame) => frame.type === "pending-messages" && frame.pane_id === f.pane && frame.removed?.some((entry: any) => entry.id === message.id && entry.outcome === "sent"));
    expect(receipt.messages.some((item: PendingMessage) => item.id === message.id)).toBe(false);
  }, 30_000);

  it("is held from the start when the request names no page connection, and Discard ends it", async () => {
    const f = await setup("first-no-requester");
    const message = await f.server.queueFirstMessage(f.pane, "FIRST-NOBODY", "claude");
    expect(message).toMatchObject({ state: "held", error: { code: "first_message_unattended" } });
    await listed(f.socket, f.pane, message.id, "held");
    f.socket.send({ type: "pending-action", id: 13, pane_id: f.pane, pending_id: message.id, action: "discard" });
    expect(await f.socket.action(13)).toMatchObject({ ok: true });
    await f.removed(message.id, "discarded");
    expect(f.bytes()).toBe("");
  }, 30_000);

  it("holds one first message per pane: a second for the same pane is refused, whatever other panes hold", async () => {
    const f = await setup("first-per-pane");
    const requester = await f.socket.connection();
    await f.server.queueFirstMessage(f.pane, "FIRST-ONE", "claude", requester);
    await expect(f.server.queueFirstMessage(f.pane, "FIRST-TWO", "claude", requester)).rejects.toMatchObject({ code: "pending_limit" });
  }, 30_000);

  it("is bound to the agent process it was queued under: a replacement of the same kind in its terminal gets it held with pending_target_changed", async () => {
    const f = await setup("first-replaced", "claude", "SESSION1", {}, "launcher");
    const foreground = (await herdrClient.paneProcessInfo(f.pane))?.foreground_processes ?? [];
    const launcher = foreground.find((entry) => entry.argv?.[1] === join(root, "launcher", "claude"));
    const first = foreground.find((entry) => entry.argv?.[0] === join(root, "claude"));
    if (!launcher || !first) throw new Error(`SESSION1 has no launcher and agent in front: ${JSON.stringify(foreground)}`);
    const message = await f.server.queueFirstMessage(f.pane, "FIRST-FOR-SESSION-1", "claude", await f.socket.connection());
    const started = new Promise<void>((resolve, reject) => {
      const watcher = watch(root, () => {
        if (!existsSync(f.replacementLog)) return;
        clearTimeout(timeout); watcher.close(); resolve();
      });
      const timeout = setTimeout(() => { watcher.close(); reject(new Error("SESSION2 did not start")); }, 10_000);
    });
    globalThis.process.kill(launcher.pid, "SIGUSR1");
    await started;
    for (const deadline = Date.now() + 10_000; (await herdrClient.paneProcessInfo(f.pane))?.foreground_processes?.some((entry) => entry.pid === first.pid);) {
      if (Date.now() > deadline) throw new Error("SESSION1 did not end");
      await Bun.sleep(25);
    }
    const replacement = (await herdrClient.paneProcessInfo(f.pane))?.foreground_processes?.find((entry) => entry.argv?.[0] === join(root, "claude"));
    expect(replacement).toBeDefined();
    expect(replacement?.pid).not.toBe(first.pid);
    const held = listed(f.socket, f.pane, message.id, "held");
    await f.state("idle");
    expect((await held).messages.find((item: PendingMessage) => item.id === message.id).error.code).toBe("pending_target_changed");
    expect(readFileSync(f.replacementLog, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as string).join("")).toBe("");
  }, 30_000);

  it("is bound to the agent session it was queued under: a /resume in the same process before its page attaches gets it held with pending_target_changed, never typed", async () => {
    const f = await setup("first-resumed");
    const path = await nativeRecord(f.pane);
    const page = await f.another(false);
    const process = (await herdrClient.paneProcessInfo(f.pane))?.foreground_processes?.[0]?.pid;
    const message = await f.server.queueFirstMessage(f.pane, "FIRST-FOR-A", "claude", await page.connection());
    // /resume in the terminal: Claude's PID record names another session, in the same process
    changeSession(path);
    expect((await herdrClient.paneProcessInfo(f.pane))?.foreground_processes?.[0]?.pid).toBe(process);
    const held = listed(f.socket, f.pane, message.id, "held");
    await page.attach(f.pane);
    await f.state("idle");
    expect((await held).messages.find((item: PendingMessage) => item.id === message.id).error.code).toBe("pending_target_changed");
    expect(f.bytes()).toBe("");
  }, 30_000);

  it("is held, so the pane's other messages are not stuck behind it, once the page that sent it leaves the pane while still connected", async () => {
    const f = await setup("first-requester-left");
    const message = await f.server.queueFirstMessage(f.pane, "FIRST-LEFT", "claude", await f.socket.connection());
    await listed(f.socket, f.pane, message.id);
    const device = await f.another();
    const held = listed(device, f.pane, message.id, "held");
    f.socket.send({ type: "detach", pane_id: f.pane });
    expect((await held).messages.find((item: PendingMessage) => item.id === message.id).error.code).toBe("first_message_unattended");
    device.send({ type: "submit", id: 7, pane_id: f.pane, text: "MARKER", payload: "unused\r", delivery: "queue" });
    const queued = await device.result(7);
    expect(queued.ok).toBe(true);
    const markerSent = f.removed(queued.pending.id, "sent", device);
    await f.state("idle", device);
    await markerSent;
    await f.waitBytes(`${paste("MARKER")}\r`);
    expect(f.bytes()).toBe(`${paste("MARKER")}\r`);
    device.send({ type: "pending-action", id: 12, pane_id: f.pane, pending_id: message.id, action: "steer" });
    expect(await device.action(12)).toMatchObject({ ok: true });
    await f.removed(message.id, "sent", device);
    await f.waitBytes(`${paste("FIRST-LEFT")}\r`);
    expect(f.bytes()).toBe(`${paste("MARKER")}\r${paste("FIRST-LEFT")}\r`);
  }, 30_000);

  it("is held over a draft typed in Claude's input box, as a connection's own queued message is, and goes on Send now from the attached connection", async () => {
    const f = await setup("first-draft");
    await f.showScreen(`  \u273b Cooked for 1s\n${rule}\n\u276f half a thought typed in the terminal\n${rule}\n  ${footer}\n`, footer);
    const message = await f.server.queueFirstMessage(f.pane, "FIRST-DRAFT", "claude", await f.socket.connection());
    await listed(f.socket, f.pane, message.id);
    await f.state("idle");
    const held = await listed(f.socket, f.pane, message.id, "held");
    expect(held.messages.find((item: PendingMessage) => item.id === message.id).error.code).toBe("input_draft");
    expect(f.bytes()).toBe("");
    await f.showScreen(`  \u273b Cooked for 1s\n${rule}\n\u276f \u001b[2mrun the tests\u001b[0m\n${rule}\n  ${footer} \n`, `${footer} `);
    f.socket.send({ type: "pending-action", id: 10, pane_id: f.pane, pending_id: message.id, action: "steer" });
    expect(await f.socket.action(10)).toMatchObject({ ok: true });
    await f.removed(message.id);
    await f.waitBytes(`${paste("FIRST-DRAFT")}\r`);
  }, 30_000);

  const launched = async (label: string, comesUp: string, verified = false) => {
    const created = await herdrRpc<{ workspace: { workspace_id: string } }>("workspace.create", { label: `${RUN}${label}`, cwd: root, focus: false });
    const entry: (typeof active)[number] = { stop: () => {}, sockets: [], workspace: created.workspace.workspace_id }; active.push(entry);
    const server = createServer({ port: 0, stateDir: join(root, `state-${label}`) });
    entry.stop = server.stop;
    const socket = new Socket(server.port); entry.sockets.push(socket);
    const log = join(root, `${label}.jsonl`);
    const screenFile = join(root, `${label}.screen`);
    writeFileSync(screenFile, "");
    if (!existsSync(join(root, comesUp))) { copyFileSync(process.execPath, join(root, comesUp)); chmodSync(join(root, comesUp), 0o755); }
    const bytes = () => existsSync(log) ? readFileSync(log, "utf8").split("\n").slice(0, -1).filter(Boolean).map((line) => JSON.parse(line) as string).join("") : "";
    const start = async (pane: string) => {
      const recorder = written(() => existsSync(log), "recorder did not start", 10_000);
      const env = comesUp === "claude" ? claudeEnv : "";
      await herdrRpc("pane.send_text", { pane_id: pane, text: `exec ${env}'${join(root, comesUp)}' '${join(root, "record.cjs")}' '${log}' '\u203a Message' '${screenFile}'\n` });
      await recorder;
    };
    if (verified) startBeforeQueue = async pane => {
      await start(pane);
      await herdrRpc("pane.report_agent", { pane_id: pane, source: "manual", agent: "claude", state: "working" });
      expect(await foregroundChoice(pane)).not.toBeNull();
    };
    standInLaunch = true;
    const res = await fetch(`http://localhost:${server.port}/api/tab/create`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ workspace_id: created.workspace.workspace_id, cwd: root, agent: { kind: "claude" }, first_message: `FIRST-${label}`, first_message_connection: await socket.connection() }),
    }).finally(() => { standInLaunch = false; startBeforeQueue = undefined; });
    expect(res.status).toBe(200);
    const tab = await res.json() as { pane_id: string; agent_started: boolean; first_message: { id: string } | null };
    expect(tab.agent_started).toBeTrue();
    expect(tab.first_message).toEqual({ id: expect.any(String) });
    expect(launches.at(-1)).toBe("claude");
    const pane = tab.pane_id;
    if (!verified) expect((await sessionSnapshot()).panes.find((candidate) => candidate.pane_id === pane)?.agent ?? null).toBeNull();
    await socket.attach(pane);
    await listed(socket, pane, tab.first_message!.id);
    if (!verified) await start(pane);
    return { pane, socket, id: tab.first_message!.id, bytes };
  };

  // A Claude discovered only after the create route queued its first message cannot inherit that message.
  it.each([false, true])("create queues the first message with a verified Claude at launch: %p", async verified => {
    const label = verified ? "first-verified" : "first-launched";
    const f = await launched(label, "claude", verified);
    await herdrRpc("pane.report_agent", { pane_id: f.pane, source: "manual", agent: "claude", state: "idle" });
    if (!verified) {
      const held = await listed(f.socket, f.pane, f.id, "held");
      expect(held.messages.find((item: PendingMessage) => item.id === f.id).error.code).toBe("pending_target_changed");
      expect(f.bytes()).toBe("");
      return;
    }
    await f.socket.wait(frame => frame.type === "pending-messages" && frame.pane_id === f.pane && frame.removed?.some((entry: any) => entry.id === f.id && entry.outcome === "sent"));
    await written(() => f.bytes().endsWith(`${paste("FIRST-" + label)}\r`), "input timeout", 8_000);
    expect(f.bytes()).toBe(`${paste("FIRST-" + label)}\r`);
  }, 30_000);

  it("asked for with no page connection, the create route's answer says it is held (#2743)", async () => {
    const created = await herdrRpc<{ workspace: { workspace_id: string } }>("workspace.create", { label: `${RUN}first-unattended-answer`, cwd: root, focus: false });
    const entry: (typeof active)[number] = { stop: () => {}, sockets: [], workspace: created.workspace.workspace_id }; active.push(entry);
    const server = createServer({ port: 0, stateDir: join(root, "state-first-unattended-answer") });
    entry.stop = server.stop;
    standInLaunch = true;
    const res = await fetch(`http://localhost:${server.port}/api/tab/create`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ workspace_id: created.workspace.workspace_id, cwd: root, agent: { kind: "claude" }, first_message: "FIRST-NO-PAGE" }),
    }).finally(() => { standInLaunch = false; });
    expect(res.status).toBe(200);
    const tab = await res.json() as { pane_id: string; agent_started: boolean; first_message: { id: string; held?: string } };
    expect(tab.agent_started).toBeTrue();
    expect(tab.first_message).toEqual({ id: expect.any(String), held: "first_message_unattended" });
    const socket = new Socket(server.port); entry.sockets.push(socket);
    await socket.attach(tab.pane_id);
    const held = await listed(socket, tab.pane_id, tab.first_message.id, "held");
    expect(held.messages.find((item: PendingMessage) => item.id === tab.first_message.id).error.code).toBe("first_message_unattended");
  }, 30_000);

  it("asked for by a page that switched to watching and back while its agent was launched, the create route's answer says it is held", async () => {
    const created = await herdrRpc<{ workspace: { workspace_id: string } }>("workspace.create", { label: `${RUN}first-watched-launch`, cwd: root, focus: false });
    const entry: (typeof active)[number] = { stop: () => {}, sockets: [], workspace: created.workspace.workspace_id }; active.push(entry);
    const server = createServer({ port: 0, stateDir: join(root, "state-first-watched-launch") });
    entry.stop = server.stop;
    const socket = new Socket(server.port); entry.sockets.push(socket);
    const connection = await socket.connection();
    let release!: () => void;
    const launching = new Promise<void>((reached) => { launchHold = { reached, release: new Promise<void>((free) => { release = free; }) }; });
    standInLaunch = true;
    const answer = fetch(`http://localhost:${server.port}/api/tab/create`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ workspace_id: created.workspace.workspace_id, cwd: root, agent: { kind: "claude" }, first_message: "FIRST-WATCHED-LAUNCH", first_message_connection: connection }),
    }).finally(() => { standInLaunch = false; launchHold = null; });
    try {
      await launching;
      // the launch may take a minute: nothing is listed yet for the switch to watching to hold
      const from = socket.seen.length;
      socket.send({ type: "role", mode: "observe" });
      await socket.wait((frame) => frame.type === "role-ack" && frame.mode === "observe", from);
      socket.send({ type: "role", mode: "interact" });
      await socket.wait((frame) => frame.type === "role-ack" && frame.mode === "interact", from);
    } finally { release(); }
    const res = await answer;
    expect(res.status).toBe(200);
    const tab = await res.json() as { pane_id: string; first_message: { id: string; held?: string } };
    expect(tab.first_message).toEqual({ id: expect.any(String), held: "first_message_unattended" });
    await socket.attach(tab.pane_id);
    const held = await listed(socket, tab.pane_id, tab.first_message.id, "held");
    expect(held.messages.find((item: PendingMessage) => item.id === tab.first_message.id).error.code).toBe("first_message_unattended");
  }, 30_000);

  it("queued for one launched agent, is held, not typed, when another agent comes up in its terminal", async () => {
    const f = await launched("first-other", "codex");
    await herdrRpc("pane.report_agent", { pane_id: f.pane, source: "manual", agent: "codex", state: "idle" });
    const held = await listed(f.socket, f.pane, f.id, "held");
    expect(held.messages.find((item: PendingMessage) => item.id === f.id).error.code).toBe("pending_target_changed");
    f.socket.send({ type: "pending-action", id: 12, pane_id: f.pane, pending_id: f.id, action: "steer" });
    expect(await f.socket.action(12)).toMatchObject({ ok: false, code: "pending_target_changed" });
    expect(f.bytes()).toBe("");
  }, 30_000);

  it("queued while the shell was still in front, is bound to the agent the launch brought up: a same-kind replacement before its page attaches gets it held, never typed", async () => {
    const created = await herdrRpc<{ workspace: { workspace_id: string } }>("workspace.create", { label: `${RUN}first-launch-replaced`, cwd: root, focus: false });
    const entry: (typeof active)[number] = { stop: () => {}, sockets: [], workspace: created.workspace.workspace_id }; active.push(entry);
    const server = createServer({ port: 0, stateDir: join(root, "state-first-launch-replaced") });
    entry.stop = server.stop;
    const page = new Socket(server.port); entry.sockets.push(page);
    standInLaunch = true;
    const res = await fetch(`http://localhost:${server.port}/api/tab/create`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ workspace_id: created.workspace.workspace_id, cwd: root, agent: { kind: "claude" }, first_message: "FIRST-FOR-LAUNCHED", first_message_connection: await page.connection() }),
    }).finally(() => { standInLaunch = false; });
    const tab = await res.json() as { pane_id: string; first_message: { id: string } };
    const pane = tab.pane_id;
    expect((await sessionSnapshot()).panes.find((candidate) => candidate.pane_id === pane)?.agent ?? null).toBeNull();
    const device = new Socket(server.port); entry.sockets.push(device);
    await device.attach(pane);
    const launchedLog = join(root, "first-launch-replaced-1.jsonl");
    const replacementLog = join(root, "first-launch-replaced-2.jsonl");
    const screenFile = join(root, "first-launch-replaced.screen");
    writeFileSync(screenFile, "");
    const up = written(() => existsSync(launchedLog), "the launched agent did not start", 10_000);
    const before = device.seen.length;
    await herdrRpc("pane.send_text", { pane_id: pane, text: `exec '${join(root, "node")}' '${join(root, "launcher", "claude")}' '${join(root, "claude")}' '${join(root, "record.cjs")}' '${launchedLog}' '\u203a Message' '${screenFile}' '${replacementLog}'\n` });
    await up;
    await herdrRpc("pane.report_agent", { pane_id: pane, source: "manual", agent: "claude", state: "working" });
    await learned(server, device, pane, "claude", before, entry.sockets);
    const foreground = (await herdrClient.paneProcessInfo(pane))?.foreground_processes ?? [];
    const launcher = foreground.find((entry) => entry.argv?.[1] === join(root, "launcher", "claude"));
    const launched = foreground.find((entry) => entry.argv?.[0] === join(root, "claude"));
    if (!launcher || !launched) throw new Error(`the launch has no launcher and agent in front: ${JSON.stringify(foreground)}`);
    const replaced = written(() => existsSync(replacementLog), "the replacement did not start", 10_000);
    globalThis.process.kill(launcher.pid, "SIGUSR1");
    await replaced;
    for (const deadline = Date.now() + 10_000; (await herdrClient.paneProcessInfo(pane))?.foreground_processes?.some((entry) => entry.pid === launched.pid);) {
      if (Date.now() > deadline) throw new Error("the launched agent did not end");
      await Bun.sleep(25);
    }
    const replacement = (await herdrClient.paneProcessInfo(pane))?.foreground_processes?.find((entry) => entry.argv?.[0] === join(root, "claude"));
    expect(replacement).toBeDefined();
    expect(replacement?.pid).not.toBe(launched.pid);
    await page.attach(pane);
    const held = listed(page, pane, tab.first_message.id, "held");
    await herdrRpc("pane.report_agent", { pane_id: pane, source: "manual", agent: "claude", state: "idle" });
    expect((await held).messages.find((item: PendingMessage) => item.id === tab.first_message.id).error.code).toBe("pending_target_changed");
    expect(readFileSync(replacementLog, "utf8")).toBe("");
  }, 30_000);

  it("queued for a launched agent that came up and then quit before it went, is held for Send now or Discard, never left waiting and never typed", async () => {
    const created = await herdrRpc<{ workspace: { workspace_id: string } }>("workspace.create", { label: `${RUN}first-launch-quit`, cwd: root, focus: false });
    const entry: (typeof active)[number] = { stop: () => {}, sockets: [], workspace: created.workspace.workspace_id }; active.push(entry);
    const server = createServer({ port: 0, stateDir: join(root, "state-first-launch-quit") });
    entry.stop = server.stop;
    const page = new Socket(server.port); entry.sockets.push(page);
    standInLaunch = true;
    const res = await fetch(`http://localhost:${server.port}/api/tab/create`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ workspace_id: created.workspace.workspace_id, cwd: root, agent: { kind: "claude" }, first_message: "FIRST-FOR-QUIT", first_message_connection: await page.connection() }),
    }).finally(() => { standInLaunch = false; });
    const tab = await res.json() as { pane_id: string; first_message: { id: string } };
    const pane = tab.pane_id;
    const device = new Socket(server.port); entry.sockets.push(device);
    await device.attach(pane);
    await drained(server, pane);
    const log = join(root, "first-launch-quit.jsonl");
    const screenFile = join(root, "first-launch-quit.screen");
    writeFileSync(screenFile, "");
    const ended = join(root, "first-launch-quit.ended");
    const up = written(() => existsSync(log), "the launched agent did not start", 10_000);
    const before = device.seen.length;
    await herdrRpc("pane.send_text", { pane_id: pane, text: `'${join(root, "claude")}' '${join(root, "record.cjs")}' '${log}' '\u203a Message' '${screenFile}'; : > '${ended}'\n` });
    await up;
    await herdrRpc("pane.report_agent", { pane_id: pane, source: "manual", agent: "claude", state: "working" });
    await learned(server, device, pane, "claude", before, entry.sockets);
    const launched = (await herdrClient.paneProcessInfo(pane))?.foreground_processes?.find((process) => process.name === "claude");
    if (!launched) throw new Error("the launched agent has no foreground process");
    const shell = (await herdrClient.paneProcessInfo(pane))?.shell_pid;
    const quit = written(() => existsSync(ended), "the launched agent did not end", 10_000);
    globalThis.process.kill(launched.pid, "SIGKILL");
    await quit;
    await herdrRpc("pane.release_agent", { pane_id: pane, source: "manual", agent: "claude" });
    expect(shell).not.toBe(launched.pid);
    const held = listed(page, pane, tab.first_message.id, "held");
    await page.attach(pane);
    const message = (await held).messages.find((item: PendingMessage) => item.id === tab.first_message.id);
    expect(message.error.code).toBe("first_message_launch_ended");
    page.send({ type: "pending-action", id: 21, pane_id: pane, pending_id: tab.first_message.id, action: "steer", launch_ended: true });
    expect(await page.action(21)).toMatchObject({ ok: false, code: "first_message_launch_ended" });
    page.send({ type: "pending-action", id: 22, pane_id: pane, pending_id: tab.first_message.id, action: "discard" });
    expect(await page.action(22)).toMatchObject({ ok: true });
    expect(readFileSync(log, "utf8")).toBe("");
  }, 30_000);

  it("held from the start, still learns its launched agent: once that agent came up and quit, Send now answers first_message_launch_ended, not that it is not up yet", async () => {
    const created = await herdrRpc<{ workspace: { workspace_id: string } }>("workspace.create", { label: `${RUN}first-held-quit`, cwd: root, focus: false });
    const entry: (typeof active)[number] = { stop: () => {}, sockets: [], workspace: created.workspace.workspace_id }; active.push(entry);
    const server = createServer({ port: 0, stateDir: join(root, "state-first-held-quit") });
    entry.stop = server.stop;
    standInLaunch = true;
    const res = await fetch(`http://localhost:${server.port}/api/tab/create`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ workspace_id: created.workspace.workspace_id, cwd: root, agent: { kind: "claude" }, first_message: "FIRST-HELD-QUIT" }),
    }).finally(() => { standInLaunch = false; });
    const tab = await res.json() as { pane_id: string; first_message: { id: string } };
    const pane = tab.pane_id;
    const device = new Socket(server.port); entry.sockets.push(device);
    await device.attach(pane);
    expect((await listed(device, pane, tab.first_message.id, "held")).messages[0].error.code).toBe("first_message_unattended");
    await drained(server, pane);
    const log = join(root, "first-held-quit.jsonl");
    const screenFile = join(root, "first-held-quit.screen");
    writeFileSync(screenFile, "");
    const ended = join(root, "first-held-quit.ended");
    const up = written(() => existsSync(log), "the launched agent did not start", 10_000);
    const before = device.seen.length;
    await herdrRpc("pane.send_text", { pane_id: pane, text: `'${join(root, "claude")}' '${join(root, "record.cjs")}' '${log}' '\u203a Message' '${screenFile}'; : > '${ended}'\n` });
    await up;
    await herdrRpc("pane.report_agent", { pane_id: pane, source: "manual", agent: "claude", state: "working" });
    await learned(server, device, pane, "claude", before, entry.sockets);
    const launched = (await herdrClient.paneProcessInfo(pane))?.foreground_processes?.find((process) => process.name === "claude");
    if (!launched) throw new Error("the launched agent has no foreground process");
    const quit = written(() => existsSync(ended), "the launched agent did not end", 10_000);
    globalThis.process.kill(launched.pid, "SIGKILL");
    await quit;
    await herdrRpc("pane.release_agent", { pane_id: pane, source: "manual", agent: "claude" });
    device.send({ type: "pending-action", id: 31, pane_id: pane, pending_id: tab.first_message.id, action: "steer", launch_ended: true });
    expect(await device.action(31)).toMatchObject({ ok: false, code: "first_message_launch_ended" });
    device.send({ type: "pending-action", id: 32, pane_id: pane, pending_id: tab.first_message.id, action: "discard" });
    expect(await device.action(32)).toMatchObject({ ok: true });
    expect(readFileSync(log, "utf8")).toBe("");
  }, 30_000);

  it("held from the start, says first_message_launch_ended instead of the page being gone once its launched agent quit, and Send now answers the same and keeps that reason", async () => {
    const created = await herdrRpc<{ workspace: { workspace_id: string } }>("workspace.create", { label: `${RUN}first-held-reason`, cwd: root, focus: false });
    const entry: (typeof active)[number] = { stop: () => {}, sockets: [], workspace: created.workspace.workspace_id }; active.push(entry);
    const server = createServer({ port: 0, stateDir: join(root, "state-first-held-reason") });
    entry.stop = server.stop;
    standInLaunch = true;
    const res = await fetch(`http://localhost:${server.port}/api/tab/create`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ workspace_id: created.workspace.workspace_id, cwd: root, agent: { kind: "claude" }, first_message: "FIRST-HELD-REASON" }),
    }).finally(() => { standInLaunch = false; });
    const tab = await res.json() as { pane_id: string; first_message: { id: string } };
    const pane = tab.pane_id;
    const device = new Socket(server.port); entry.sockets.push(device);
    await device.attach(pane);
    expect((await listed(device, pane, tab.first_message.id, "held")).messages[0].error.code).toBe("first_message_unattended");
    await drained(server, pane);
    const log = join(root, "first-held-reason.jsonl");
    const screenFile = join(root, "first-held-reason.screen");
    writeFileSync(screenFile, "");
    const ended = join(root, "first-held-reason.ended");
    const up = written(() => existsSync(log), "the launched agent did not start", 10_000);
    const before = device.seen.length;
    await herdrRpc("pane.send_text", { pane_id: pane, text: `'${join(root, "claude")}' '${join(root, "record.cjs")}' '${log}' '\u203a Message' '${screenFile}'; : > '${ended}'\n` });
    await up;
    await herdrRpc("pane.report_agent", { pane_id: pane, source: "manual", agent: "claude", state: "working" });
    await learned(server, device, pane, "claude", before, entry.sockets);
    const launched = (await herdrClient.paneProcessInfo(pane))?.foreground_processes?.find((process) => process.name === "claude");
    if (!launched) throw new Error("the launched agent has no foreground process");
    const quit = written(() => existsSync(ended), "the launched agent did not end", 10_000);
    globalThis.process.kill(launched.pid, "SIGKILL");
    await quit;
    await herdrRpc("pane.release_agent", { pane_id: pane, source: "manual", agent: "claude" });
    const reason = device.wait((frame) => frame.type === "pending-messages" && frame.pane_id === pane
      && frame.messages.some((item: PendingMessage) => item.id === tab.first_message.id && item.state === "held" && item.error?.code === "first_message_launch_ended"));
    const probe = new Socket(server.port); entry.sockets.push(probe);
    await probe.attach(pane);
    await reason;
    device.send({ type: "pending-action", id: 41, pane_id: pane, pending_id: tab.first_message.id, action: "steer", launch_ended: true });
    expect(await device.action(41)).toMatchObject({ ok: false, code: "first_message_launch_ended" });
    device.send({ type: "pending-action", id: 42, pane_id: pane, pending_id: tab.first_message.id, action: "steer" });
    expect(await device.action(42)).toMatchObject({ ok: false, code: "pending_target_changed" });
    const latest = device.seen.filter((frame) => frame.type === "pending-messages" && frame.pane_id === pane).at(-1);
    expect(latest.messages.find((item: PendingMessage) => item.id === tab.first_message.id).error.code).toBe("first_message_launch_ended");
    expect(readFileSync(log, "utf8")).toBe("");
  }, 30_000);

  it("bound to a launch that runs behind a wrapper in front of the pane, is typed once into that agent, not held", async () => {
    const created = await herdrRpc<{ workspace: { workspace_id: string } }>("workspace.create", { label: `${RUN}first-wrapped`, cwd: root, focus: false });
    const entry: (typeof active)[number] = { stop: () => {}, sockets: [], workspace: created.workspace.workspace_id }; active.push(entry);
    const server = createServer({ port: 0, stateDir: join(root, "state-first-wrapped") });
    entry.stop = server.stop;
    const page = new Socket(server.port); entry.sockets.push(page);
    const pane = (await herdrRpc<{ tab: { tab_id: string }; root_pane: { pane_id: string } }>("tab.create", { workspace_id: created.workspace.workspace_id, cwd: root, focus: false })).root_pane.pane_id;
    await page.attach(pane);
    const log = join(root, "first-wrapped.jsonl");
    const screenFile = join(root, "first-wrapped.screen");
    writeFileSync(screenFile, "");
    const up = written(() => existsSync(log), "the wrapped agent did not start", 10_000);
    const before = page.seen.length;
    await herdrRpc("pane.send_text", { pane_id: pane, text: `${claudeEnv}sh -c "'${join(root, "claude")}' '${join(root, "record.cjs")}' '${log}' '\u203a Message' '${screenFile}'; true"\n` });
    await up;
    const foreground = (await herdrClient.paneProcessInfo(pane))?.foreground_processes ?? [];
    const agent = foreground.find((process) => process.name === "claude");
    if (!agent) throw new Error("the wrapped agent is not in front of the pane");
    expect(foreground[0]?.pid).not.toBe(agent.pid); // control: herdr lists the wrapper before the agent
    await herdrRpc("pane.report_agent", { pane_id: pane, source: "manual", agent: "claude", state: "working" });
    await herdrNames(page, pane, "claude", before);
    expect((await foregroundChoice(pane))?.pid).toBe(agent.pid);
    const message = await server.queueFirstMessage(pane, "FIRST-WRAPPED", "claude", await page.connection(), agent.pid);
    const sent = page.wait((frame) => frame.type === "pending-messages" && frame.pane_id === pane && frame.removed?.some((item: any) => item.id === message.id && item.outcome === "sent"));
    await herdrRpc("pane.report_agent", { pane_id: pane, source: "manual", agent: "claude", state: "idle" });
    await sent;
    const bytes = () => readFileSync(log, "utf8").split("\n").slice(0, -1).filter(Boolean).map((line) => JSON.parse(line) as string).join("");
    await written(() => bytes().endsWith(`${paste("FIRST-WRAPPED")}\r`), "input timeout", 8_000);
    expect(bytes()).toBe(`${paste("FIRST-WRAPPED")}\r`);
  }, 30_000);

  it("whose page leaves during its own automatic send, is held for Send now or Discard, never re-queued ahead of the pane's other messages", async () => {
    const f = await setup("first-left-mid-send", "codex");
    const message = await f.server.queueFirstMessage(f.pane, "FIRST-MID", "codex", await f.socket.connection());
    await listed(f.socket, f.pane, message.id);
    const device = await f.another();
    device.send({ type: "submit", id: 7, pane_id: f.pane, text: "MARKER", payload: "unused\r", delivery: "queue" });
    const queued = await device.result(7);
    expect(queued.ok).toBe(true);
    const realRead = herdrClient.paneRead;
    let reached!: () => void; const atRead = new Promise<void>((resolve) => { reached = resolve; });
    let release!: () => void; const released = new Promise<void>((resolve) => { release = resolve; });
    const read = spyOn(herdrClient, "paneRead").mockImplementation(async (options) => {
      if (options.paneId === f.pane && options.source === "detection" && new Error().stack?.includes("pendingContext")) { reached(); await released; }
      return realRead(options);
    });
    try {
      await f.state("idle", device);
      await atRead;
      const from = f.socket.seen.length;
      f.socket.send({ type: "detach", pane_id: f.pane });
      f.socket.send({ type: "role", mode: "interact" });
      await f.socket.wait((frame) => frame.type === "role-ack", from);
      await f.showScreen(approval);
      const held = listed(device, f.pane, message.id, "held");
      release();
      expect((await held).messages.find((item: PendingMessage) => item.id === message.id).error.code).toBe("first_message_unattended");
    } finally { release(); read.mockRestore(); }
    await f.showScreen("\u203a Message\n");
    await f.state("working", device);
    const markerSent = f.removed(queued.pending.id, "sent", device);
    await f.state("idle", device);
    await markerSent;
    await f.waitBytes(`${paste("MARKER")}\r`);
    expect(f.bytes()).toBe(`${paste("MARKER")}\r`);
  }, 30_000);

  it("queued for a launch that died before any event saw it, is held as its launched agent having ended, and never typed into an agent of the same kind the user starts", async () => {
    const created = await herdrRpc<{ workspace: { workspace_id: string } }>("workspace.create", { label: `${RUN}first-launch-died`, cwd: root, focus: false });
    const entry: (typeof active)[number] = { stop: () => {}, sockets: [], workspace: created.workspace.workspace_id }; active.push(entry);
    const server = createServer({ port: 0, stateDir: join(root, "state-first-launch-died") });
    entry.stop = server.stop;
    const page = new Socket(server.port); entry.sockets.push(page);
    const died = Bun.spawn(["true"]);
    await died.exited;
    standInLaunch = true; standInPid = died.pid;
    const res = await fetch(`http://localhost:${server.port}/api/tab/create`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ workspace_id: created.workspace.workspace_id, cwd: root, agent: { kind: "claude" }, first_message: "FIRST-FOR-DIED", first_message_connection: await page.connection() }),
    }).finally(() => { standInLaunch = false; standInPid = null; });
    const tab = await res.json() as { pane_id: string; first_message: { id: string } };
    expect(Object.keys(tab).sort()).toEqual(["agent_started", "first_message", "pane_id", "workspace_id"]);
    const pane = tab.pane_id;
    const device = new Socket(server.port); entry.sockets.push(device);
    await device.attach(pane);
    await drained(server, pane);
    const log = join(root, "first-launch-died.jsonl");
    const screenFile = join(root, "first-launch-died.screen");
    writeFileSync(screenFile, "");
    const up = written(() => existsSync(log), "the user's agent did not start", 10_000);
    const before = device.seen.length;
    await herdrRpc("pane.send_text", { pane_id: pane, text: `'${join(root, "claude")}' '${join(root, "record.cjs")}' '${log}' '\u203a Message' '${screenFile}'\n` });
    await up;
    const held = listed(device, pane, tab.first_message.id, "held");
    await herdrRpc("pane.report_agent", { pane_id: pane, source: "manual", agent: "claude", state: "working" });
    await learned(server, device, pane, "claude", before, entry.sockets);
    expect((await held).messages.find((item: PendingMessage) => item.id === tab.first_message.id).error.code).toBe("first_message_launch_ended");
    await page.attach(pane);
    await herdrRpc("pane.report_agent", { pane_id: pane, source: "manual", agent: "claude", state: "idle" });
    await drained(server, pane);
    expect(readFileSync(log, "utf8")).toBe("");
  }, 30_000);

  it("is discarded by an attached connection, and then never typed", async () => {
    const f = await setup("first-discard");
    const message = await f.server.queueFirstMessage(f.pane, "FIRST-DISCARD", "claude", await f.socket.connection());
    await listed(f.socket, f.pane, message.id);
    f.socket.send({ type: "pending-action", id: 11, pane_id: f.pane, pending_id: message.id, action: "discard" });
    expect(await f.socket.action(11)).toMatchObject({ ok: true });
    await f.removed(message.id, "discarded");
    const marker = await f.queue(2, "AFTER-DISCARD");
    const markerSent = f.removed(marker.id);
    await f.state("idle");
    await markerSent;
    await f.waitBytes(`${paste("AFTER-DISCARD")}\r`);
    expect(f.bytes()).toBe(`${paste("AFTER-DISCARD")}\r`);
  }, 30_000);
});
