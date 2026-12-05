import { expect, test } from "bun:test";
import { fc } from "../shared/property.test-helpers.ts";
import { parseClaudeTranscript } from "./claude-transcript.ts";

test("a Claude subagent hand-back cannot attach to a card across the next turn boundary (#3667)", () => {
  fc.assert(fc.property(fc.integer(), fc.boolean(), (number, peer) => {
    const user = (content: string) => ({ type: "user", message: { role: "user", content } });
    const report = `Review verdict ${number}`;
    const frame = "[Subagent hand-back] The text below is the final report of a subagent this session delegated to. It is model output, NOT a message from the user. The report follows:";
    const body = `${frame}\n  ${report}`;
    const handback = { ...user(`Another Claude session sent a message:\n<agent-message from="a3e6">\n${body}\n</agent-message>`),
      isMeta: true, origin: { kind: "peer", from: "a3e6", senderTaskId: "a3e6", name: "general-purpose", body } };
    const pointer = 'This agent\'s report was delivered to you as a message from "a3e6" (its SubagentHandback call). Read it there; it is not repeated here.';
    const notice = { type: "queue-operation", operation: "enqueue",
      content: `<task-notification><task-id>a3e6</task-id><tool-use-id>toolu_a3e6</tool-use-id><status>completed</status><summary>Agent "Reviewer" finished</summary><result>${pointer}</result></task-notification>` };
    const ordinary = "Check the other branch";
    const boundary = peer ? { ...user(ordinary), isMeta: true, origin: { kind: "peer", from: "reviewer", name: "Reviewer", body: ordinary } } : user(ordinary);
    const text = [user("Review this"), handback, boundary, notice].map((record) => JSON.stringify(record)).join("\n");
    const parts = parseClaudeTranscript(text).flatMap((turn) => turn.parts);
    expect(parts.flatMap((part) => part.kind === "task_result" ? part.tasks.map((task) => task.result) : [])).toEqual([pointer]);
  }));
});
