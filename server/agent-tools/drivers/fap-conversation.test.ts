import { expect, it } from "bun:test";
import { FapConversation, type AgentFrame } from "./fap-conversation.ts";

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
  expect(await first.done).toMatchObject({ status: "success", response: "", failures: 1, usage: { input_tokens: 2, cost_usd: 0 } });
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
