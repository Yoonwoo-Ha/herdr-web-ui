import { expect, it } from "bun:test";
import { FapConversation, fapEnvironment, type AgentFrame } from "./fap-conversation.ts";

it("correlates queued prompts and counts only their own answer, failures, and usage", async () => {
  const sent: { id: string; type: string }[] = [], events: AgentFrame[] = [];
  const wire = new FapConversation(line => sent.push(JSON.parse(line)));
  const feed = (frame: object) => wire.line(JSON.stringify(frame));
  feed({ type: "ready", id: "unrelated" });
  expect(() => wire.prompt("early", "", () => {})).toThrow();
  feed({ type: "ready", id: sent[0]?.id });
  expect(await wire.ready).toBeNull();
  const first = wire.prompt("one", "first", e => events.push(e)), next = wire.prompt("two", "next", e => events.push(e));
  feed({ type: "ack", id: sent[1]?.id, status: "active" });
  feed({ type: "ack", id: sent[2]?.id, status: "queued" });
  expect(await next.ack).toEqual({ status: "queued" });
  wire.line("plain stdout");
  feed({ type: "thinking", text: "private thought" }); feed({ type: "notice", text: "progress" });
  feed({ type: "tool_start", id: "tid", name: "lookup", input: { q: "name" } }); feed({ type: "tool_end", id: "tid", failed: true, output: "missing" });
  feed({ type: "assistant", text: "draft" }); feed({ type: "usage", input_tokens: 2 }); feed({ type: "usage", cost_usd: 0 });
  feed({ type: "turn_ended", status: "success", response: "" });
  // a later usage frame replaces the earlier one
  expect(await first.done).toMatchObject({ status: "success", response: "", failures: 1 });
  expect((await first.done).usage).toEqual({ cost_usd: 0 });
  feed({ type: "assistant", text: "part 1" }); feed({ type: "assistant", text: " and 2" }); feed({ type: "turn_ended", status: "success" });
  expect(await next.done).toEqual({ status: "success", from: "fap", response: "part 1 and 2", failures: 0 });
  expect(events.slice(0, 4)).toEqual([{ type: "thinking", text: "private thought" }, { type: "notice", text: "progress" },
    { type: "tool_start", id: "tid", name: "lookup", input: { q: "name" } }, { type: "tool_end", id: "tid", output: "missing", failed: true }]);
});

it("drops a frame naming another turn, and every frame but the session before the ack", async () => {
  const sent: { id: string }[] = [], events: AgentFrame[] = [];
  const wire = new FapConversation(line => sent.push(JSON.parse(line)));
  const feed = (frame: object) => wire.line(JSON.stringify(frame));
  feed({ type: "ready", id: sent[0]?.id });
  await wire.ready;
  const turn = wire.prompt("t0002", "two", e => events.push(e));
  feed({ type: "turn_ended", status: "success", response: "EARLY" });
  feed({ type: "session", id: "s-2" });
  feed({ type: "ack", id: sent[1]?.id, status: "active" });
  feed({ type: "turn_ended", status: "success", response: "STALE", turn_id: "t0001" });
  feed({ type: "assistant", text: "late text", turn_id: "t0001" });
  feed({ type: "assistant", text: "two", turn_id: "t0002" });
  feed({ type: "turn_ended", status: "success" });
  expect(await turn.done).toMatchObject({ status: "success", response: "two" });
  expect(events).toEqual([{ type: "session", session: { id: "s-2" } }, { type: "assistant", text: "two" }]);
});

it("settles every answer the agent gives: odd acks, odd ends and tool frames without ids (spec: Events, Overview)", async () => {
  const sent: { id: string; type: string }[] = [], events: AgentFrame[] = [];
  const wire = new FapConversation(line => sent.push(JSON.parse(line)));
  const feed = (frame: object) => wire.line(JSON.stringify(frame));
  feed({ type: "ready", id: sent[0]?.id });
  await wire.ready;
  const odd = wire.prompt("t1", "one", () => {});
  feed({ type: "ack", id: sent[1]?.id, status: "maybe" });
  expect(await odd.ack).toEqual({ status: "rejected", reason: "the agent answered the prompt with status maybe" });
  expect(await odd.done).toMatchObject({ status: "error", from: "fap" });
  const unknown = wire.prompt("t2", "two", e => events.push(e));
  feed({ type: "ack", id: sent[2]?.id, status: "active" });
  const steered = wire.steer("more");
  feed({ type: "ack", id: sent[3]?.id, status: "later" });
  expect(await steered).toBe("not_applied");
  feed({ type: "tool_start" }); feed({ type: "tool_end", failed: true });
  feed({ type: "turn_ended", status: "paused" });
  expect(await unknown.done).toMatchObject({ status: "error", from: "fap", failures: 1, error: "the agent ended the turn with status paused" });
  expect(events).toEqual([{ type: "tool_start", id: "", name: "tool", input: undefined }, { type: "tool_end", id: "", failed: true }]);
  const missing = wire.prompt("t3", "three", () => {});
  feed({ type: "ack", id: sent[4]?.id, status: "active" });
  feed({ type: "turn_ended" });
  expect(await missing.done).toMatchObject({ status: "error", error: "the agent ended the turn with status none" });
  // a status of the agent's own shape is told as JSON: formatting it never throws out of the line handler
  const shaped = wire.prompt("t5", "five", () => {});
  feed({ type: "ack", id: sent[5]?.id, status: { toString: 1 } });
  expect(await shaped.ack).toEqual({ status: "rejected", reason: 'the agent answered the prompt with status {"toString":1}' });
  const strange = wire.prompt("t6", "six", () => {});
  feed({ type: "ack", id: sent[6]?.id, status: "active" });
  feed({ type: "usage", input_tokens: 4, output_tokens: 8 }); feed({ type: "usage" });
  feed({ type: "turn_ended", status: { toString: 1 } });
  expect(await strange.done).toMatchObject({ status: "error", error: 'the agent ended the turn with status {"toString":1}' });
  expect((await strange.done).usage).toEqual({});
  const canceled = wire.prompt("t4", "four", () => {});
  feed({ type: "ack", id: sent[7]?.id, status: "active" });
  feed({ type: "turn_ended", status: "canceled" });
  expect(await canceled.done).toMatchObject({ status: "interrupted", from: "fap" });
  expect((await canceled.done).error).toBeUndefined();
});

it("hands the reasoning level over only when one was asked for", () => {
  expect(fapEnvironment({ thread: "t", model: "m", preset: "read-only", reasoning: "" })).not.toHaveProperty("FAP_REASONING");
  expect(fapEnvironment({ thread: "t", model: "m", preset: "read-only", reasoning: "high" })).toMatchObject({ FAP_REASONING: "high" });
});
