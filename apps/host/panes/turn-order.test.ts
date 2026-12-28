import { describe, expect, test } from "bun:test";
import { parseClaudeTranscript } from "./conversation.ts";
import { parseOmpTranscript } from "../agents/common/transcript-records.ts";
import type { ConversationTurn } from "../../../packages/protocol/protocol.ts";

const jsonl = (...records: unknown[]) => records.map((record) => JSON.stringify(record)).join("\n");

/** The words and the tools of a turn in its order, what stands side by side as one. */
const answerWordsAndWorkTools = (turn: ConversationTurn): string[] => {
  const runs: { words: boolean; of: string[] }[] = [];
  for (const part of turn.parts) {
    const words = part.kind === "text" && part.phase !== "commentary", of = part.kind === "text" ? words && part.text.trim() ? [part.text] : [] : part.kind === "tool" ? [part.name] : [];
    if (part.kind === "text" && !part.text.trim()) continue;
    if (runs.at(-1)?.words === words) runs.at(-1)!.of.push(...of); else runs.push({ words, of });
  }
  return runs.map(({ words, of }) => words ? of.join(" ") : `work: ${of.join(", ")}`);
};

describe("a turn keeps the agent's order of words and tools", () => {
  test("OmO/pi: words before the tool calls of the same message stay above them", () => {
    const message = (role: string, extra: Record<string, unknown>) => ({ type: "message", message: { role, ...extra } });
    const turns = parseOmpTranscript(jsonl(
      message("user", { content: [{ type: "text", text: "Update the test server." }] }),
      message("assistant", { stopReason: "toolUse", content: [
        { type: "thinking", thinking: "Check what it runs first." },
        { type: "text", text: "I read this as: bring the test server up to date." },
        { type: "toolCall", id: "one", name: "eval", arguments: { summary: "Checking the revision" } },
      ] }),
      message("toolResult", { toolCallId: "one", content: [{ type: "text", text: "rev a" }] }),
      message("assistant", { stopReason: "toolUse", content: [{ type: "toolCall", id: "two", name: "eval", arguments: { summary: "Checking the service" } }] }),
      message("toolResult", { toolCallId: "two", content: [{ type: "text", text: "active" }] }),
      message("assistant", { stopReason: "toolUse", content: [{ type: "thinking", thinking: "Restart it." }, { type: "toolCall", id: "three", name: "eval", arguments: { summary: "Restarting" } }] }),
      message("toolResult", { toolCallId: "three", content: [{ type: "text", text: "restarted" }] }),
      message("assistant", { stopReason: "stop", content: [{ type: "text", text: "The test server runs the latest main." }] }),
    ));
    const turn = turns.find((candidate) => candidate.role === "assistant")!;
    expect(answerWordsAndWorkTools(turn)).toEqual([
      "work: ",
      "I read this as: bring the test server up to date.",
      "work: eval, eval, eval",
      "The test server runs the latest main.",
    ]);
  });

  test("Claude: a reply between two tool calls stays between them", () => {
    const turns = parseClaudeTranscript(jsonl(
      { type: "user", message: { content: "Check the catalog." } },
      { type: "assistant", message: { content: [{ type: "text", text: "Checking the catalog first." }, { type: "tool_use", id: "a", name: "Bash", input: { command: "ls" } }], stop_reason: "tool_use" } },
      { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "a", content: "books" }] } },
      { type: "assistant", message: { content: [{ type: "text", text: "Three books. Now the loans." }, { type: "tool_use", id: "b", name: "Read", input: { file_path: "loans.md" } }], stop_reason: "tool_use" } },
      { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "b", content: "none" }] } },
      { type: "assistant", message: { content: [{ type: "text", text: "No book is on loan." }], stop_reason: "end_turn" } },
    ));
    expect(answerWordsAndWorkTools(turns.at(-1)!)).toEqual([
      "Checking the catalog first.",
      "work: Bash",
      "Three books. Now the loans.",
      "work: Read",
      "No book is on loan.",
    ]);
  });
});
