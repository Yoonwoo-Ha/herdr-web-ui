import { describe, expect, it } from "bun:test";
import { CLAUDE_FOLDED_DRAFT_MESSAGE } from "../../../packages/protocol/submit-outcome.ts";
import { herdrRpc, sessionSnapshot } from "../herdr/client.ts";
import type { PendingMessage } from "../../../packages/protocol/protocol.ts";
import { DEVICE_COOKIE } from "../services/access/auth.ts";
import { approval, changeSession, codexSteering, paste, pendingInputFixture, Socket } from "../herdr/pending-input.test-helpers.ts";

const { setup, holdConnect, nativeRecord } = await pendingInputFixture();

describe("connection-owned pending input", () => {
  it("withholds Codex Escape when its sender's lease lapses while the key RPC connects", async () => {
    const f = await setup("codex-guard-escape", "codex"); const message = await f.queue(1, "send this now");
    f.socket.send({ type: "pending-action", id: 10, pane_id: f.pane, pending_id: message.id, action: "steer" });
    await f.waitBytes("\r");
    const hold = holdConnect("keys"); await f.showScreen(codexSteering()); await hold.reached;
    f.socket.send({ type: "role", mode: "observe" }); await f.socket.wait((frame) => frame.type === "role-ack" && frame.mode === "observe");
    f.socket.send({ type: "role", mode: "interact" }); await f.socket.wait((frame) => frame.type === "role-ack" && frame.mode === "interact");
    hold.release();
    expect(await f.socket.action(10)).toMatchObject({ ok: false, code: "submit_changed" });
    expect(f.bytes()).toBe(`${paste("send this now")}\r`);
    expect((await f.socket.wait((frame) => frame.type === "pending-messages" && frame.messages.some((item: any) => item.id === message.id && item.state === "uncertain"))).messages[0].state).toBe("uncertain");
  }, 30_000);

  it("withholds Codex Escape when its deadline passes while the key RPC connects", async () => {
    const f = await setup("codex-guard-deadline", "codex"); const message = await f.queue(1, "send this now");
    f.socket.send({ type: "pending-action", id: 10, pane_id: f.pane, pending_id: message.id, action: "steer" });
    await f.waitBytes("\r");
    const hold = holdConnect("keys"); await f.showScreen(codexSteering()); await hold.reached;
    await Bun.sleep(1_600);
    hold.release();
    expect(await f.socket.action(10)).toMatchObject({ ok: false, code: "submit_changed" });
    expect(f.bytes()).toBe(`${paste("send this now")}\r`);
  }, 30_000);

  it("withholds Codex Escape when the pane's status moves while the key RPC connects", async () => {
    const f = await setup("codex-guard-status", "codex"); const message = await f.queue(1, "send this now");
    f.socket.send({ type: "pending-action", id: 10, pane_id: f.pane, pending_id: message.id, action: "steer" });
    await f.waitBytes("\r");
    const hold = holdConnect("keys"); await f.showScreen(codexSteering()); await hold.reached;
    // the turn ended on its own: Escape would now cancel whatever Codex opened next
    await f.state("idle");
    hold.release();
    expect(await f.socket.action(10)).toMatchObject({ ok: false, code: "submit_changed" });
    expect(f.bytes()).toBe(`${paste("send this now")}\r`);
  }, 30_000);

  it("never interrupts an ordinary queue submit that races from idle into working Codex", async () => {
    const f = await setup("codex-send-race", "codex", "› Message\n", { submitDelayMs: 500 });
    await f.state("idle");
    f.socket.send({ type: "submit", id: 1, pane_id: f.pane, text: "ordinary send", payload: "unused", delivery: "queue" });
    await f.waitBytes("\u001b[201~"); await f.state("working"); await f.showScreen(codexSteering());
    expect(await f.socket.result(1)).toMatchObject({ ok: true }); await f.waitBytes("\r");
    expect(f.bytes()).toBe(`${paste("ordinary send")}\r`);
  }, 30_000);

  it("does not send Escape when a Codex approval opens after the steering Enter", async () => {
    const f = await setup("codex-menu-after-enter", "codex"); const message = await f.queue(1, "send this now");
    f.socket.send({ type: "pending-action", id: 10, pane_id: f.pane, pending_id: message.id, action: "steer" });
    await f.waitBytes("\r"); await f.showScreen(approval);
    expect(await f.socket.action(10)).toMatchObject({ ok: false, code: "submit_changed" });
    expect(f.bytes()).toBe(`${paste("send this now")}\r`);
    expect((await f.socket.wait((frame) => frame.type === "pending-messages" && frame.messages.some((item: any) => item.id === message.id && item.state === "uncertain"))).messages[0].state).toBe("uncertain");
  }, 30_000);

  it("does not send Escape after the pending message's pane was detached", async () => {
    const f = await setup("codex-detach-after-enter", "codex"); const message = await f.queue(1, "send this now");
    f.socket.send({ type: "pending-action", id: 10, pane_id: f.pane, pending_id: message.id, action: "steer" });
    await f.waitBytes("\r"); f.socket.send({ type: "detach", pane_id: f.pane });
    expect(await f.socket.action(10)).toMatchObject({ ok: false, code: "submit_changed" });
    expect(f.bytes()).toBe(`${paste("send this now")}\r`);
  }, 30_000);

  it("delivers successive native queue messages to a working Claude with plain Enter, once each", async () => {
    const f = await setup("native-queue", "claude", "\\x1b[>4;2m› Message\n");
    const target = await f.socket.target(f.pane);
    const frame = { type: "submit", pane_id: f.pane, agent_only: true, pending_target: target, delivery: "queue", queue_agent: "claude" };
    for (const id of [1, 2]) {
      const text = "follow up " + id;
      f.socket.send({ ...frame, id, text, payload: paste(text) });
      expect(await f.socket.result(id)).toMatchObject({ ok: true, typed_now: true });
    }
    f.socket.send({ ...frame, id: 1, text: "follow up 1", payload: paste("follow up 1") });
    f.socket.send({ ...frame, id: 3, text: "/model", payload: paste("/model") });
    expect(await f.socket.result(3)).toMatchObject({ ok: true, pending: { state: "queued" } });
    await f.waitBytes(paste("follow up 2") + "\r");
    expect(f.bytes()).toBe(paste("follow up 1") + "\r" + paste("follow up 2") + "\r");
  }, 30_000);

  it("binds native delivery to the requested agent and queues plain text with Tab on a working Codex", async () => {
    const f = await setup("native-codex", "codex", "• Working (2s • esc to interrupt)\n› \\x1b[2mAsk Codex to do anything\\x1b[0m\n  ? for shortcuts\n");
    const request = { type: "submit", pane_id: f.pane, text: "follow up", payload: paste("follow up"), delivery: "queue", agent_only: true };
    f.socket.send({ ...request, id: 1, queue_agent: "grok" });
    expect(await f.socket.result(1)).toMatchObject({ ok: false, code: "pending_target_changed" });
    expect(f.bytes()).toBe("");
    f.socket.send({ ...request, id: 2, queue_agent: "codex" });
    expect(await f.socket.result(2)).toMatchObject({ ok: true, typed_now: true });
    await f.waitBytes("\t");
    expect(f.bytes()).toBe(paste("follow up") + "\t");
  }, 30_000);

  it("keeps a native queue request behind another connection's queued message for Claude", async () => {
    const f = await setup("native-backlog");
    const other = await f.another();
    const first = await f.queue(1, "first");
    other.send({ type: "submit", id: 1, pane_id: f.pane, text: "second", payload: paste("second"), delivery: "queue",
      queue_agent: "claude", agent_only: true, pending_target: await other.target(f.pane) });
    const second = await other.result(1);
    expect(second).toMatchObject({ ok: true, pending: { state: "queued" } });
    expect(f.bytes()).toBe("");
    await f.state("idle"); await f.removed(first.id); await f.waitBytes("\r");
    expect(f.bytes()).toBe(paste("first") + "\r");
    await f.state("working"); await f.state("idle"); await f.removed(second.pending.id, "sent", other);
    await f.waitBytes(paste("second") + "\r");
    expect(f.bytes()).toBe(paste("first") + "\r" + paste("second") + "\r");
  }, 30_000);

  it("keeps a native queue message in Ovis when Claude has an unsent draft", async () => {
    const rule = "─".repeat(60);
    const f = await setup("native-draft", "claude", rule + "\n❯ unfinished draft\n" + rule + "\n  [Haiku 4.5] │ project\n");
    f.socket.send({ type: "submit", id: 1, pane_id: f.pane, text: "follow up", payload: paste("follow up"), delivery: "queue",
      queue_agent: "claude", agent_only: true, pending_target: await f.socket.target(f.pane) });
    const reply = await f.socket.result(1);
    expect(reply).toMatchObject({ ok: true, pending: { state: "queued" } });
    expect(f.bytes()).toBe("");
    await f.showScreen("› Message\n");
    await f.state("idle"); await f.removed(reply.pending.id); await f.waitBytes("\r");
    expect(f.bytes()).toBe(paste("follow up") + "\r");
  }, 30_000);

  it("never commits or retries a native paste after Claude switches conversations", async () => {
    const f = await setup("native-target");
    const request = { type: "submit", pane_id: f.pane, text: "follow up", payload: paste("follow up"), delivery: "queue",
      queue_agent: "claude", agent_only: true };
    f.socket.send({ ...request, id: 1 });
    expect(await f.socket.result(1)).toMatchObject({ ok: false, code: "invalid_delivery" });
    expect(f.bytes()).toBe("");
    const record = await nativeRecord(f.pane);
    const hold = holdConnect("keys");
    f.socket.send({ ...request, id: 2, pending_target: await f.socket.target(f.pane) });
    await hold.reached;
    try { changeSession(record); } finally { hold.release(); }
    expect(await f.socket.result(2)).toMatchObject({ ok: false, code: "submit_changed" });
    await f.state("idle");
    expect(f.bytes()).toBe(paste("follow up"));
    expect(f.socket.seen.some(frame => frame.type === "pending-messages" && frame.messages.length)).toBe(false);
  }, 30_000);

  it("queues any working agent and advances one message per confirmed turn", async () => {
    const f = await setup("automatic");
    const first = await f.queue(1, "한글 👩🏽‍💻\nnext"); const second = await f.queue(2, "second");
    expect(f.bytes()).toBe("");
    await f.state("idle"); await f.removed(first.id); await f.waitBytes("\r");
    expect(f.bytes()).toBe(`${paste(first.text)}\r`);
    const receipt = f.socket.seen.filter((frame) => frame.type === "pending-messages").at(-1);
    expect(receipt.messages.find((message: PendingMessage) => message.id === second.id)?.state).toBe("queued");
    await f.state("working"); await f.state("idle"); await f.removed(second.id); await f.waitBytes(`${paste("second")}\r`);
    expect(f.bytes()).toBe(`${paste(first.text)}\r${paste("second")}\r`);
  }, 30_000);

  it("keeps a held message through the turn's end and sends it only on Send now", async () => {
    const f = await setup("hold");
    expect(f.socket.seen.find((frame) => frame.type === "snapshot")?.features).toContain("pending-hold");
    f.socket.send({ type: "submit", id: 1, pane_id: f.pane, text: "hold me", payload: "unused\r", delivery: "hold" });
    const answer = await f.socket.result(1);
    expect(answer).toMatchObject({ ok: true, pending: { request_id: 1, state: "held" } });
    expect(answer.pending.error).toBeUndefined();
    await f.state("idle");
    f.socket.send({ type: "submit", id: 2, pane_id: f.pane, text: "barrier", payload: "barrier", typed: true });
    expect(await f.socket.result(2)).toMatchObject({ ok: true }); await f.waitBytes("barrier\r");
    expect(f.bytes()).toBe("barrier\r");
    f.socket.send({ type: "pending-action", id: 10, pane_id: f.pane, pending_id: answer.pending.id, action: "steer" });
    expect(await f.socket.action(10)).toMatchObject({ ok: true }); await f.removed(answer.pending.id);
    await f.waitBytes(`${paste("hold me")}\r`);
    expect(f.bytes()).toBe(`barrier\r${paste("hold me")}\r`);
  }, 30_000);

  it("keeps a held message that arrives after the turn ended, typing nothing until Send now", async () => {
    const f = await setup("hold-ready"); await f.state("idle");
    f.socket.send({ type: "submit", id: 1, pane_id: f.pane, text: "late hold", payload: "unused\r", delivery: "hold" });
    const answer = await f.socket.result(1);
    expect(answer).toMatchObject({ ok: true, pending: { request_id: 1, state: "held" } });
    f.socket.send({ type: "submit", id: 2, pane_id: f.pane, text: "barrier", payload: "barrier", typed: true });
    expect(await f.socket.result(2)).toMatchObject({ ok: true }); await f.waitBytes("barrier\r");
    expect(f.bytes()).toBe("barrier\r");
    f.socket.send({ type: "pending-action", id: 10, pane_id: f.pane, pending_id: answer.pending.id, action: "steer" });
    expect(await f.socket.action(10)).toMatchObject({ ok: true }); await f.removed(answer.pending.id);
    await f.waitBytes(`${paste("late hold")}\r`);
    expect(f.bytes()).toBe(`barrier\r${paste("late hold")}\r`);
  }, 30_000);

  it("refuses Send now of a held agent-only message while Codex's collapsed queue blocks it, typing nothing", async () => {
    // Codex draws its placeholder dim: no typed text in its composer (composer.ts freeAgentInput)
    const queueScreen = "• WAITING\n• Queued follow-up inputs\n  ? 2 questions · 8s\n    alt+↑ to answer\n› \u001b[2mAsk Codex to do anything\u001b[0m\n  gpt-6.1 default · /workspace\n";
    for (const agentOnly of [true, false]) {
      const f = await setup(`hold-collapsed-${agentOnly}`, "codex");
      f.socket.send({ type: "submit", id: 1, pane_id: f.pane, text: "> backup.txt\nkeep it", payload: "unused\r", delivery: "hold", ...(agentOnly ? { agent_only: true } : {}) });
      const answer = await f.socket.result(1);
      expect(answer).toMatchObject({ ok: true, pending: { request_id: 1, state: "held" } });
      await f.showScreen(queueScreen, "  gpt-6.1 default · /workspace\n"); await f.state("blocked");
      f.socket.send({ type: "pending-action", id: 10, pane_id: f.pane, pending_id: answer.pending.id, action: "steer" });
      if (agentOnly) {
        expect(await f.socket.action(10)).toMatchObject({ ok: false, code: "agent_blocked" });
        expect(f.bytes()).toBe("");
      } else {
        await f.socket.action(10);
        expect(f.bytes().startsWith(paste("> backup.txt\nkeep it"))).toBe(true);
      }
    }
  }, 60_000);

  it("keeps a queued agent-only message out of a collapsed Codex queue, its resend agent-only too", async () => {
    // Codex draws its placeholder dim: no typed text in its composer (composer.ts freeAgentInput)
    const queueScreen = "• WAITING\n• Queued follow-up inputs\n  ? 2 questions · 8s\n    alt+↑ to answer\n› \u001b[2mAsk Codex to do anything\u001b[0m\n  gpt-6.1 default · /workspace\n";
    const f = await setup("queue-collapsed", "codex");
    await f.showScreen(queueScreen, "  gpt-6.1 default · /workspace\n");
    f.socket.send({ type: "submit", id: 1, pane_id: f.pane, text: "> backup.txt\nkeep it", payload: "unused\r", delivery: "queue", agent_only: true });
    const answer = await f.socket.result(1);
    expect(answer).toMatchObject({ ok: true, pending: { request_id: 1, state: "queued" } });
    await f.state("idle");
    f.socket.send({ type: "submit", id: 2, pane_id: f.pane, text: "barrier", payload: "barrier", typed: true });
    expect(await f.socket.result(2)).toMatchObject({ ok: true }); await f.waitBytes("barrier\r");
    expect(f.bytes()).toBe("barrier\r");
    await f.state("blocked");
    f.socket.send({ type: "submit", id: 3, pane_id: f.pane, text: "> backup.txt\nkeep it", payload: paste("> backup.txt\rkeep it"), resend_id: answer.pending.id, resend_generation: 0 });
    expect(await f.socket.result(3)).toMatchObject({ ok: false, code: "agent_blocked" });
    expect(f.bytes()).toBe("barrier\r");
  }, 60_000);

  it("closes a trailing @file mention with a space before its Enter", async () => {
    const f = await setup("mention");
    const message = await f.queue(1, "look at @/tmp/shot.png");
    await f.state("idle"); await f.removed(message.id); await f.waitBytes("\r");
    expect(f.bytes()).toBe(`${paste("look at @/tmp/shot.png ")}\r`);
  }, 30_000);

  it("promotes a pending message only once and does not send it again after completion", async () => {
    const f = await setup("promote"); const message = await f.queue(1, "steer once");
    f.socket.send({ type: "pending-action", id: 10, pane_id: f.pane, pending_id: message.id, action: "steer" });
    expect(await f.socket.action(10)).toMatchObject({ ok: true }); await f.removed(message.id); await f.waitBytes("\r");
    const late = f.socket.seen.length;
    f.socket.send({ type: "pending-action", id: 11, pane_id: f.pane, pending_id: message.id, action: "steer" });
    expect(await f.socket.action(11)).toMatchObject({ ok: true });
    await f.socket.wait((frame) => frame.type === "pending-messages" && frame.removed?.some((entry: any) => entry.id === message.id && entry.outcome === "sent"), late);
    await f.state("idle");
    f.socket.send({ type: "submit", id: 12, pane_id: f.pane, text: "barrier", payload: "barrier", typed: true });
    expect(await f.socket.result(12)).toMatchObject({ ok: true }); await f.waitBytes("barrier\r");
    expect(f.bytes()).toBe(`${paste("steer once")}\rbarrier\r`);
  }, 30_000);

  it("arbitrates completion racing with a click without duplicate input", async () => {
    const f = await setup("race"); const message = await f.queue(1, "race once");
    f.socket.send({ type: "pending-action", id: 10, pane_id: f.pane, pending_id: message.id, action: "steer" });
    await f.state("idle"); expect(await f.socket.action(10)).toMatchObject({ ok: true });
    await f.removed(message.id); await f.waitBytes("\r"); expect(f.bytes()).toBe(`${paste("race once")}\r`);
  }, 30_000);

  it("discards pending input without typing and keeps owner receipts private", async () => {
    const f = await setup("discard"); const intruder = await f.another(); const message = await f.queue(1, "discard me");
    intruder.send({ type: "pending-action", id: 10, pane_id: f.pane, pending_id: message.id, action: "steer" });
    expect(await intruder.action(10)).toMatchObject({ ok: false, code: "pending_not_found" });
    expect(intruder.seen.filter((frame) => frame.type === "pending-messages")).toEqual([]);
    f.socket.send({ type: "pending-action", id: 11, pane_id: f.pane, pending_id: message.id, action: "discard" });
    expect(await f.socket.action(11)).toMatchObject({ ok: true }); await f.removed(message.id, "discarded");
    await f.state("idle"); expect(f.bytes()).toBe("");
  }, 30_000);

  it("deduplicates accepted submit ids and rejects different text on the same id", async () => {
    const f = await setup("dedupe"); const message = await f.queue(1, "once");
    const from = f.socket.seen.length;
    f.socket.send({ type: "submit", id: 1, pane_id: f.pane, text: "once", payload: "unused\r", delivery: "queue" });
    expect((await f.socket.wait((frame) => frame.type === "submit-result" && frame.id === 1, from)).pending.id).toBe(message.id);
    const changed = f.socket.seen.length;
    f.socket.send({ type: "submit", id: 1, pane_id: f.pane, text: "different", payload: "unused\r", delivery: "queue" });
    expect(await f.socket.wait((frame) => frame.type === "submit-result" && frame.id === 1, changed)).toMatchObject({ ok: false, code: "invalid_submit_id" });
    await f.state("idle"); await f.removed(message.id); await f.waitBytes("\r"); expect(f.bytes()).toBe(`${paste("once")}\r`);
    const completed = f.socket.seen.length;
    f.socket.send({ type: "submit", id: 1, pane_id: f.pane, text: "once", payload: "unused\r", delivery: "queue" });
    expect((await f.socket.wait((frame) => frame.type === "submit-result" && frame.id === 1, completed)).pending).toBeUndefined();
    await f.socket.wait((frame) => frame.type === "pending-messages" && frame.removed?.some((entry: any) => entry.id === message.id && entry.outcome === "sent"), completed);
  }, 30_000);

  it("holds on observe mode and requires a fresh explicit steer after interact resumes", async () => {
    const f = await setup("observe"); const message = await f.queue(1, "held");
    f.socket.send({ type: "role", mode: "observe" });
    await f.socket.wait((frame) => frame.type === "role-ack" && frame.mode === "observe");
    await f.socket.wait((frame) => frame.type === "pending-messages" && frame.messages.some((item: PendingMessage) => item.id === message.id && item.state === "held"));
    f.socket.send({ type: "pending-action", id: 10, pane_id: f.pane, pending_id: message.id, action: "steer" });
    expect(await f.socket.action(10)).toMatchObject({ ok: false, code: "read_only" });
    await f.state("idle"); expect(f.bytes()).toBe("");
    f.socket.send({ type: "role", mode: "interact" }); await f.socket.wait((frame) => frame.type === "role-ack" && frame.mode === "interact");
    f.socket.send({ type: "pending-action", id: 11, pane_id: f.pane, pending_id: message.id, action: "steer" });
    expect(await f.socket.action(11)).toMatchObject({ ok: true }); await f.waitBytes("\r"); expect(f.bytes()).toBe(`${paste("held")}\r`);
  }, 30_000);

  it.each(["claude", "codex"])("delivers a queued %s follow-up once with no browser connected", async (agent) => {
    const f = await setup(`disconnect-${agent}`, agent);
    const token = crypto.randomUUID();
    await f.socket.attach(f.pane, true, token);
    const held = await f.queue(1, "only on request", "hold");
    const row = await f.queue(2, "after this turn");
    expect(row.state).toBe("queued");
    await f.socket.disconnect();
    expect(f.bytes()).toBe("");
    await herdrRpc("pane.report_agent", { pane_id: f.pane, source: "manual", agent, state: "idle" });
    await f.waitBytes(`${paste(row.text)}\r`);
    const resumed = await f.another(false);
    await resumed.attach(f.pane, true, token);
    await f.removed(row.id, "sent", resumed);
    await f.removed(held.id, "held", resumed);
    resumed.send({ type: "submit", id: 3, pane_id: f.pane, text: row.text, payload: paste(row.text), resend_id: row.id });
    expect(await resumed.result(3)).toMatchObject({ ok: true });
    expect(f.bytes()).toBe(`${paste(row.text)}\r`);
  }, 30_000);

  it.each(["after close", "overlapping reload", "observe then interact"])("restores queued follow-ups for withdrawal on reconnect (%s)", async (when) => {
    const f = await setup("disconnect-withdraw");
    const token = crypto.randomUUID();
    await f.socket.attach(f.pane, true, token);
    const row = await f.queue(1, "withdraw before delivery");
    const next = await f.queue(2, "keep this one");
    const resumed = await f.another(false);
    if (when === "overlapping reload") await resumed.attach(f.pane, true, token);
    await f.socket.disconnect();
    const stranger = await f.another(false);
    await stranger.attach(f.pane, true, crypto.randomUUID());
    const discard = { type: "pending-action", id: 3, pane_id: f.pane, pending_id: row.id, action: "discard" };
    stranger.send(discard);
    expect(await stranger.action(3)).toMatchObject({ ok: false, code: "pending_not_found" });
    expect(stranger.seen.some(frame => frame.type === "pending-messages" && frame.messages.some((m: PendingMessage) => m.id === row.id))).toBe(false);
    if (when === "observe then interact") {
      resumed.send({ type: "role", mode: "observe" });
      await resumed.wait(frame => frame.type === "role-ack" && frame.mode === "observe");
      await resumed.attach(f.pane, true, token);
      expect(resumed.seen.some(frame => frame.type === "pending-messages" && frame.messages.some((m: PendingMessage) => m.id === row.id))).toBe(false);
      resumed.send({ type: "role", mode: "interact" });
    } else if (when === "after close") await resumed.attach(f.pane, true, token);
    await resumed.event(frame => frame.messages.some(m => m.id === row.id && m.state === "queued" && m.request_id === 0));
    resumed.send({ type: "submit", pane_id: f.pane, id: 1, text: next.text, payload: paste(next.text), resend_id: next.id });
    expect(await resumed.result(1)).toMatchObject({ ok: false, code: "pending_busy" });
    expect(f.bytes()).toBe("");
    resumed.send(discard);
    expect(await resumed.action(3)).toMatchObject({ ok: true });
    await f.removed(row.id, "discarded", resumed);
    await f.state("idle", resumed);
    await f.removed(next.id, "sent", resumed);
    await f.waitBytes("\r");
    expect(f.bytes()).toBe(`${paste(next.text)}\r`);
  }, 30_000);

  it.each(["still paired", "revoked before idle", "revoked during paste connect"])("rechecks the disconnected phone's access (%s)", async (access) => {
    const f = await setup("disconnect-paired", "codex");
    const devices = f.server.context.services.devices;
    const phone = devices.pair(devices.startPairing().code, "Phone", "drive")!;
    const socket = new Socket(f.port, "/ws", `${DEVICE_COOKIE}=${phone.token}`);
    const token = crypto.randomUUID();
    try {
      await socket.attach(f.pane, true, token);
      socket.send({ type: "submit", id: 1, pane_id: f.pane, text: "phone", payload: "phone\r", delivery: "queue" });
      const row = (await socket.result(1)).pending;
      expect(row.state).toBe("queued");
      await socket.disconnect();
      await f.socket.attach(f.pane, true, token);
      expect(f.socket.seen.some(frame => frame.type === "pending-messages" && frame.messages.some((m: PendingMessage) => m.id === row.id))).toBe(false);
      if (access === "revoked before idle") expect(devices.revoke(phone.device.id)).toBe(true);
      const connect = access === "revoked during paste connect" ? holdConnect("text") : null;
      try {
        await f.state("idle");
        if (connect) {
          await connect.reached;
          expect(devices.revoke(phone.device.id)).toBe(true);
        }
      } finally { connect?.release(); }
      if (access === "still paired") await f.waitBytes("\r");
      f.socket.send({ type: "submit", id: 20, pane_id: f.pane, text: "barrier", payload: "barrier", typed: true });
      expect(await f.socket.result(20)).toMatchObject({ ok: true });
      await f.waitBytes("barrier\r");
      expect(f.bytes()).toBe(access === "still paired" ? `${paste("phone")}\rbarrier\r` : "barrier\r");
    } finally { socket.close(); }
  }, 30_000);

  it.each(["session change", "draft"])("holds an offline follow-up after a Claude %s", async (change) => {
    const f = await setup("disconnect-changed");
    const token = crypto.randomUUID();
    await f.socket.attach(f.pane, true, token);
    const row = await f.queue(1, "for the original session");
    await f.socket.disconnect();
    if (change === "session change") changeSession(await nativeRecord(f.pane));
    else {
      const rule = "─".repeat(60);
      await f.showScreen(`${rule}\n❯ existing draft\n${rule}\n  [Haiku 4.5] │ project\n`, "project");
    }
    const resumed = await f.another(false);
    await resumed.attach(f.pane, true, token);
    await resumed.event(frame => frame.messages.some(m => m.id === row.id && m.state === "queued"));
    await f.state("idle", resumed);
    await resumed.event(frame => frame.held?.includes(row.id) === true || frame.messages.some(m => m.id === row.id && m.state === "held"));
    expect(f.bytes()).toBe("");
  }, 30_000);

  it("cancels the committing key when a sender closes after its paste", async () => {
    const f = await setup("partial", "claude", "› Message\n", { submitDelayMs: 750 }); const keeper = await f.another(); const message = await f.queue(1, "partial");
    f.socket.send({ type: "pending-action", id: 10, pane_id: f.pane, pending_id: message.id, action: "steer" });
    await f.waitBytes("\u001b[201~"); await f.socket.disconnect();
    keeper.send({ type: "submit", id: 20, pane_id: f.pane, text: "barrier", payload: "barrier", typed: true });
    expect(await keeper.result(20)).toMatchObject({ ok: true }); await f.waitBytes("barrier\r"); expect(f.bytes()).toBe(`${paste("partial")}barrier\r`);
  }, 30_000);

  it("rejects a real menu, malformed delivery and terminal-mode queue before typing", async () => {
    const f = await setup("menu", "codex", approval);
    f.socket.send({ type: "submit", id: 1, pane_id: f.pane, text: "no", payload: "no", delivery: "queue" });
    expect(await f.socket.result(1)).toMatchObject({ ok: false, code: "agent_blocked" });
    // the server's own read of the screen has now found the menu too: the answer stays the same
    await f.socket.wait((frame) => frame.type === "pane-status" && frame.pane_id === f.pane && frame.agent_status === "blocked");
    f.socket.send({ type: "submit", id: 4, pane_id: f.pane, text: "no", payload: "no", delivery: "queue" });
    expect(await f.socket.result(4)).toMatchObject({ ok: false, code: "agent_blocked" });
    for (const [id, delivery, typed] of [[2, "bad", false], [3, "queue", true]] as const) {
      f.socket.send({ type: "submit", id, pane_id: f.pane, text: "no", payload: "no", delivery, typed });
      expect(await f.socket.result(id)).toMatchObject({ ok: false, code: "invalid_delivery" });
    }
    expect(f.bytes()).toBe("");
  }, 30_000);

  it("uses a collector-confirmed Codex finish even when its raw status is unknown", async () => {
    const f = await setup("codex-finish", "codex"); const message = await f.queue(1, "after finish");
    await f.state("unknown"); await f.removed(message.id); await f.waitBytes("\r"); expect(f.bytes()).toBe(`${paste("after finish")}\r`);
  }, 30_000);

  it("falls back to immediate Enter when a queued request arrives after the agent became ready", async () => {
    const f = await setup("ready-race"); await f.state("idle");
    f.socket.send({ type: "submit", id: 1, pane_id: f.pane, text: "ready now", payload: "unused", delivery: "queue" });
    expect(await f.socket.result(1)).toMatchObject({ ok: true }); expect((await f.socket.result(1)).pending).toBeUndefined();
    await f.waitBytes("\r"); expect(f.bytes()).toBe(`${paste("ready now")}\r`);
    expect(f.socket.seen.some((frame) => frame.type === "pending-messages")).toBe(false);
  }, 30_000);

  it("refuses a queue request when no agent is in front, and types nothing into the program there", async () => {
    const f = await setup("no-agent", "plain");
    expect((await sessionSnapshot()).panes.find((pane) => pane.pane_id === f.pane)?.agent ?? null).toBeNull();
    f.socket.send({ type: "submit", id: 1, pane_id: f.pane, text: "for the agent", payload: "unused", delivery: "queue" });
    expect(await f.socket.result(1)).toMatchObject({ ok: false, code: "agent_not_ready" });
    expect(f.bytes()).toBe("");
    expect(f.socket.seen.some((frame) => frame.type === "pending-messages")).toBe(false);
  }, 30_000);

  it("keeps a request that finds the agent ready behind the messages already waiting", async () => {
    const f = await setup("ready-behind", "claude", "› Message\n", { pendingStartTimeoutMs: 20_000 });
    const first = await f.queue(1, "first"); const second = await f.queue(2, "second");
    await f.state("idle"); await f.removed(first.id); await f.waitBytes("\r");
    const third = await f.queue(3, "third");
    expect(f.bytes()).toBe(`${paste("first")}\r`);
    await f.state("working"); await f.state("idle"); await f.removed(second.id);
    await f.state("working"); await f.state("idle"); await f.removed(third.id); await f.waitBytes(`${paste("third")}\r`);
    expect(f.bytes()).toBe(`${paste("first")}\r${paste("second")}\r${paste("third")}\r`);
  }, 30_000);

  it("waits behind a message Claude Code holds for its invisible characters, with no hint left on screen", async () => {
    const f = await setup("held");
    // a mark the terminal keeps: the Enter goes only to a box that shows the message
    await f.queue(1, "first\u0336message");
    await f.state("idle");
    await f.waitBytes(`${paste("first\u0336message")}\r`);
    // Claude took the character out and kept the message in its box; its hint has gone
    const rule = "\u2500".repeat(60);
    await f.state("working");
    await f.showScreen(`  \u273b Cooked for 1s\n${rule}\n\u276f firstmessage\n${rule}\n  [Haiku 4.5] \u2502 project\n`, "[Haiku 4.5] \u2502 project");
    const before = f.bytes();
    f.socket.send({ type: "submit", id: 2, pane_id: f.pane, text: "second", payload: "unused\r", delivery: "queue" });
    expect(await f.socket.result(2)).toMatchObject({ ok: false, code: "agent_blocked" });
    await f.state("idle");
    await Bun.sleep(500);
    expect(f.bytes()).toBe(before);
  }, 30_000);

  it("queues past Claude's hint left over an empty box that shows its grey suggestion", async () => {
    const f = await setup("held-grey");
    // the held message was sent from the terminal: the hint outlasts it over a box that is empty again
    const rule = "\u2500".repeat(60);
    const hint = `${" ".repeat(20)}Removed 1 invisible character \u00b7 review and press Enter to send`;
    const footer = "[Haiku 4.5] \u2502 project";
    await f.showScreen(`${hint}\n${rule}\n\u276f \u001b[0m\u001b[2mrun the tests\u001b[0m\n${rule}\n  ${footer}\n`, footer);
    await f.queue(1, "next message");
    await f.showScreen(`${hint}\n${rule}\n\u276f run the tests\n${rule}\n  ${footer} \n`, `${footer} `);
    f.socket.send({ type: "submit", id: 2, pane_id: f.pane, text: "another", payload: "unused\r", delivery: "queue" });
    expect(await f.socket.result(2)).toMatchObject({ ok: false, code: "agent_blocked" });
  }, 30_000);

  it("sends the same words again after a held message was dealt with: its own paste is no held message", async () => {
    const f = await setup("held-again", "claude", "› Message\n", { submitDelayMs: 3_000 });
    const first = await f.queue(1, "same\u0336message");
    await f.state("idle"); await f.removed(first.id);
    await f.waitBytes(`${paste("same\u0336message")}\r`);
    await f.state("working");
    const second = await f.queue(2, "samemessage");
    await f.state("idle");
    await f.waitBytes(paste("samemessage"));
    const rule = "\u2500".repeat(60);
    await f.showScreen(`  \u273b Cooked for 1s\n${rule}\n\u276f samemessage\n${rule}\n  [Haiku 4.5] \u2502 project\n`, "[Haiku 4.5] \u2502 project");
    await f.removed(second.id);
    await f.waitBytes(`${paste("samemessage")}\r`);
  }, 30_000);

  for (const [label, showHint, draft, send] of [
    ["sends its own paste under Claude's hint left from the message before", true, "next message", true],
    ["withholds Enter from a replacement under Claude's old hint", true, "another message", false],
    ["withholds Enter from an extension under Claude's old hint", true, "next message extra", false],
    ["withholds Enter from a leading space under Claude's old hint", true, " next message", false],
    ["withholds Enter from an extra blank line under Claude's old hint", true, "next message\n", false],
    ["withholds Enter from an inner divider extension under Claude's old hint", true, "next message\n────────\nother", false],
    ["sends its own paste once after Claude's old hint disappears", false, "next message", true],
  ] as const) it(label, async () => {
    const f = await setup("held-hint-left", "claude", "\u203a Message\n", { submitDelayMs: 3_000 });
    const rule = "\u2500".repeat(60);
    const hint = `${" ".repeat(20)}Removed 1 invisible character \u00b7 review and press Enter to send`;
    const footer = "[Haiku 4.5] \u2502 project";
    await f.showScreen(`${hint}\n${rule}\n\u276f\n${rule}\n  ${footer}\n`, footer);
    const message = await f.queue(1, "next message");
    await f.state("idle");
    await f.waitBytes(paste("next message"));
    // typing does not take the hint down (Claude Code 2.1.294): the box under it now holds this delivery's paste
    await f.showScreen(`${showHint ? hint : ""}\n${rule}\n\u276f ${draft}\n${rule}\n  ${footer} \n`, `${footer} `);
    if (send) {
      await f.removed(message.id);
      await f.waitBytes(`${paste("next message")}\r`);
    } else {
      const settled = await f.socket.event(frame => frame.messages.some(item => item.id === message.id && item.state === "uncertain"));
      expect(settled.messages).toMatchObject([{ id: message.id, state: "uncertain", error: { code: "submit_changed" } }]);
    }
    expect(f.bytes()).toBe(paste("next message") + (send ? "\r" : ""));
  }, 30_000);

  it("holds a queued message rather than pasting it over a draft typed in Claude's input box", async () => {
    const f = await setup("draft");
    const rule = "\u2500".repeat(60);
    const footer = "[Haiku 4.5] \u2502 project";
    await f.showScreen(`  \u273b Cooked for 1s\n${rule}\n\u276f half a thought typed in the terminal\n${rule}\n  ${footer}\n`, footer);
    const message = await f.queue(1, "queued message");
    await f.state("idle");
    const held = await f.socket.wait((frame) => frame.type === "pending-messages" && frame.pane_id === f.pane
      && frame.messages.some((item: PendingMessage) => item.id === message.id && item.state === "held"));
    expect(held.messages.find((item: PendingMessage) => item.id === message.id).error.code).toBe("input_draft");
    expect(f.bytes()).toBe("");
    await f.showScreen(`  \u273b Cooked for 1s\n${rule}\n\u276f \u001b[2mrun the tests\u001b[0m\n${rule}\n  ${footer} \n`, `${footer} `);
    f.socket.send({ type: "pending-action", id: 10, pane_id: f.pane, pending_id: message.id, action: "steer" });
    expect(await f.socket.action(10)).toMatchObject({ ok: true });
    await f.removed(message.id);
    await f.waitBytes(`${paste("queued message")}\r`);
  }, 30_000);

  it("holds a queued message rather than pasting it over text typed in Codex's composer (freeAgentInput)", async () => {
    const footer = "  GPT-6.1-Sol default \u00b7 ~/project";
    const f = await setup("codex-draft", "codex");
    // Codex draws its footer in colour: the box check takes colours as its evidence, never a colourless read
    await f.showScreen(`\u203a half a thought typed in the terminal\n\n\u001b[2m${footer}\u001b[0m\n`, footer);
    const message = await f.queue(1, "queued message");
    await f.state("idle");
    const held = await f.socket.wait((frame) => frame.type === "pending-messages" && frame.pane_id === f.pane
      && frame.messages.some((item: PendingMessage) => item.id === message.id && item.state === "held"));
    expect(held.messages.find((item: PendingMessage) => item.id === message.id).error.code).toBe("input_draft");
    expect(f.bytes()).toBe("");
    await f.showScreen(`\u203a \u001b[2mAsk Codex to do anything\u001b[0m\n\n${footer} \n`, `${footer} `);
    f.socket.send({ type: "pending-action", id: 10, pane_id: f.pane, pending_id: message.id, action: "steer" });
    expect(await f.socket.action(10)).toMatchObject({ ok: true });
    await f.removed(message.id);
    await f.waitBytes(`${paste("queued message")}\r`);
  }, 30_000);

  it("refuses a queued message over a folded paste in Claude's box with nothing to send anyway over (#3563)", async () => {
    const f = await setup("folded");
    const rule = "\u2500".repeat(60);
    const footer = "[Haiku 4.5] \u2502 project";
    await f.showScreen(`${rule}\n\u276f [Pasted text #1 +12 lines]\n${rule}\n  ${footer}\n`, footer);
    await f.state("idle");
    f.socket.send({ type: "submit", id: 2, pane_id: f.pane, text: "then reply PONG", payload: "unused\r", delivery: "queue" });
    const refused = await f.socket.result(2);
    expect(refused).toMatchObject({ ok: false, code: "input_draft", message: CLAUDE_FOLDED_DRAFT_MESSAGE });
    expect(refused.box).toBeUndefined();
    expect(f.bytes()).toBe("");
  }, 30_000);

  it("holds a queued message rather than clearing the stopped chat message Claude put back in its box", async () => {
    const f = await setup("restored");
    const rule = "\u2500".repeat(60);
    const footer = "[Haiku 4.5] \u2502 project";
    const sent = await f.queue(1, "write a story about a gardener");
    await f.state("idle"); await f.removed(sent.id);
    await f.waitBytes(`${paste("write a story about a gardener")}\r`);
    await f.state("working");
    const message = await f.queue(2, "then reply PONG");
    // Stop before Claude answered: Claude drops that turn and puts the message back in its box, typed
    await f.showScreen(`  \u273b Cooked for 1s\n${rule}\n\u276f write a story about a gardener\n${rule}\n  ${footer}\n`, footer);
    const before = f.bytes();
    await f.state("idle");
    const held = await f.socket.wait((frame) => frame.type === "pending-messages" && frame.pane_id === f.pane
      && frame.messages.some((item: PendingMessage) => item.id === message.id && item.state === "held"));
    expect(held.messages.find((item: PendingMessage) => item.id === message.id).error.code).toBe("input_draft");
    expect(f.bytes()).toBe(before);
  }, 30_000);

  it("refuses a queued message arriving once Claude is idle rather than clearing the stopped message in its box", async () => {
    const f = await setup("restored-idle");
    const rule = "\u2500".repeat(60);
    const footer = "[Haiku 4.5] \u2502 project";
    const sent = await f.queue(1, "write a story about a gardener");
    await f.state("idle"); await f.removed(sent.id);
    await f.waitBytes(`${paste("write a story about a gardener")}\r`);
    await f.state("working");
    // Stopped: Claude puts the message back in its box, and the page still thinks the agent works
    await f.showScreen(`  \u273b Cooked for 1s\n${rule}\n\u276f write a story about a gardener\n${rule}\n  ${footer}\n`, footer);
    await f.state("idle");
    const before = f.bytes();
    f.socket.send({ type: "submit", id: 2, pane_id: f.pane, text: "then reply PONG", payload: "unused\r", delivery: "queue" });
    expect(await f.socket.result(2)).toMatchObject({ ok: false, code: "input_draft", draft: "write a story about a gardener" });
    expect(f.bytes()).toBe(before);
  }, 30_000);
});
