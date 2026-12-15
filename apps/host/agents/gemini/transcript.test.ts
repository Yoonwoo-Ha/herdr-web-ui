import { expect, it } from "bun:test";
import { cleanGeminiPrompt, parseGeminiTranscript } from "./transcript.ts";

it("cleans gemini prompt and strips system envelopes", () => {
  const envelope = `<session_context>
This is the Gemini CLI. We are setting up the context for our chat.
Today's date is Wednesday, December 9, 2026.
</session_context>
<loaded_context>
Some instructions
</loaded_context>
<hook_context>
Some hook data
</hook_context>
How do I build this?`;

  expect(cleanGeminiPrompt(envelope)).toBe("How do I build this?");

  // Pure envelope produces empty string
  const pureEnvelope = `<session_context>
Setup only
</session_context>`;
  expect(cleanGeminiPrompt(pureEnvelope)).toBe("");
});

it("parses simple prompt and response into conversation turns", () => {
  const jsonl = [
    JSON.stringify({ sessionId: "s1", startTime: "2026-12-09T10:00:00Z" }),
    // Initial preamble should be dropped
    JSON.stringify({
      id: "preamble",
      type: "user",
      content: [{ text: "<session_context>bootstrap</session_context>" }],
    }),
    JSON.stringify({
      id: "u1",
      timestamp: "2026-12-09T10:01:00Z",
      type: "user",
      content: [{ text: "Hello Gemini" }],
    }),
    JSON.stringify({
      id: "g1",
      timestamp: "2026-12-09T10:01:05Z",
      type: "gemini",
      content: "Hello! How can I assist you?",
      thoughts: [],
      toolCalls: [],
    }),
  ].join("\n");

  const turns = parseGeminiTranscript(jsonl);
  expect(turns.length).toBe(2);

  expect(turns[0]!.role).toBe("user");
  expect(turns[0]!.parts).toEqual([{ kind: "text", text: "Hello Gemini" }]);

  expect(turns[1]!.role).toBe("assistant");
  expect(turns[1]!.parts).toEqual([{ kind: "text", text: "Hello! How can I assist you?", phase: "final_answer" }]);
});

it("prioritizes displayContent over raw content with attached files", () => {
  const jsonl = [
    JSON.stringify({
      id: "u1",
      timestamp: "2026-12-09T10:01:00Z",
      type: "user",
      content: [
        {
          text: "Review this file @src/app.ts\n--- Content from referenced files ---\nconst x = 1;\n",
        },
      ],
      displayContent: [{ text: "Review this file @src/app.ts" }],
    }),
    JSON.stringify({
      id: "g1",
      timestamp: "2026-12-09T10:01:05Z",
      type: "gemini",
      content: "The file looks clean.",
      thoughts: [],
      toolCalls: [],
    }),
  ].join("\n");

  const turns = parseGeminiTranscript(jsonl);
  expect(turns.length).toBe(2);
  expect(turns[0]!.parts).toEqual([{ kind: "text", text: "Review this file @src/app.ts" }]);
});

it("maps thinking blocks, tool calls, and trims large outputs", () => {
  const hugeOutput = "A".repeat(10_000);
  const jsonl = [
    JSON.stringify({
      id: "u1",
      type: "user",
      content: [{ text: "Read the large file" }],
    }),
    JSON.stringify({
      id: "g1",
      type: "gemini",
      content: "I have read the file.",
      thoughts: [{ subject: "Inspecting codebase", description: "Need to check file size" }],
      toolCalls: [
        {
          id: "tool-1",
          name: "read_file",
          args: { file_path: "large.txt" },
          status: "success",
          displayName: "ReadFile",
          description: "Reading large.txt",
          result: [
            {
              functionResponse: {
                id: "tool-1",
                name: "read_file",
                response: { output: hugeOutput },
              },
            },
          ],
        },
      ],
    }),
    // User-type tool result record should NOT create a user bubble
    JSON.stringify({
      id: "tr1",
      type: "user",
      content: [
        {
          functionResponse: {
            id: "tool-1",
            name: "read_file",
            response: { output: hugeOutput },
          },
        },
      ],
    }),
  ].join("\n");

  const turns = parseGeminiTranscript(jsonl);
  expect(turns.length).toBe(2);

  const assistantTurn = turns[1]!;
  expect(assistantTurn.role).toBe("assistant");
  expect(assistantTurn.parts.length).toBe(3);

  // 1. Thinking block
  expect(assistantTurn.parts[0]).toEqual({
    kind: "thinking",
    text: "Inspecting codebase\nNeed to check file size",
  });

  // 2. Tool part with output trimmed to 4000 chars
  const toolPart = assistantTurn.parts[1] as any;
  expect(toolPart.kind).toBe("tool");
  expect(toolPart.name).toBe("read_file");
  expect(toolPart.summary).toBe("Reading large.txt");
  expect(toolPart.state).toBe("ok");
  expect(toolPart.output_size).toBe(10_000);
  expect(toolPart.output.endsWith("\n… trimmed")).toBe(true);
  expect(toolPart.output.length).toBeLessThan(4100);

  // 3. Final answer
  expect(assistantTurn.parts[2]).toEqual({
    kind: "text",
    text: "I have read the file.",
    phase: "final_answer",
  });
});

it("applies $patch updates and $rewindTo rollbacks", () => {
  const jsonl = [
    JSON.stringify({ id: "u1", type: "user", content: [{ text: "Turn 1" }] }),
    JSON.stringify({
      id: "g1",
      type: "gemini",
      content: "",
      thoughts: [],
      toolCalls: [
        {
          id: "t1",
          name: "run_shell_command",
          args: { command: "echo hi" },
          status: "scheduled",
        },
      ],
    }),
    // $patch updates tool status and result
    JSON.stringify({
      $patch: {
        updates: [
          {
            id: "g1",
            content: "Command completed successfully.",
            toolCalls: [
              {
                id: "t1",
                status: "success",
                result: [{ functionResponse: { id: "t1", response: { output: "hi\n" } } }],
              },
            ],
          },
        ],
      },
    }),
    JSON.stringify({ id: "u2", type: "user", content: [{ text: "Turn 2 to be rewound" }] }),
    JSON.stringify({ id: "g2", type: "gemini", content: "Reply 2" }),
    // Rewind back to before u2
    JSON.stringify({ $rewindTo: "u2" }),
    // New continuation
    JSON.stringify({ id: "u3", type: "user", content: [{ text: "Replacement Turn 2" }] }),
    JSON.stringify({ id: "g3", type: "gemini", content: "Replacement Reply 2" }),
  ].join("\n");

  const turns = parseGeminiTranscript(jsonl);
  expect(turns.length).toBe(4);

  // Turn 1 prompt
  expect(turns[0]!.parts[0]).toEqual({ kind: "text", text: "Turn 1" });

  // Turn 1 assistant (patched)
  const g1 = turns[1]!;
  const tool = g1.parts[0] as any;
  expect(tool.state).toBe("ok");
  expect(tool.output).toBe("hi\n");
  expect(g1.parts[1]).toEqual({
    kind: "text",
    text: "Command completed successfully.",
  });

  // Turn 2 is u3 (u2 was dropped by $rewindTo)
  expect(turns[2]!.parts[0]).toEqual({ kind: "text", text: "Replacement Turn 2" });
  expect(turns[3]!.parts[0]).toEqual({ kind: "text", text: "Replacement Reply 2", phase: "final_answer" });
});

it("maps cancelled tool calls to error state and excludes pending turns from final_answer", () => {
  const jsonl = [
    JSON.stringify({
      id: "g1",
      type: "gemini",
      content: "Let me check that.",
      toolCalls: [
        { id: "c1", name: "bash", status: "cancelled" },
        { id: "c2", name: "read_file", status: "scheduled" },
      ],
    }),
  ].join("\n");

  const turns = parseGeminiTranscript(jsonl);
  expect(turns.length).toBe(1);
  const turn = turns[0]!;
  expect(turn.parts[0]).toEqual({
    kind: "tool",
    name: "bash",
    summary: "bash",
    input: "{}",
    output: "",
    state: "error",
    call_id: "c1",
    error: true,
  });
  expect(turn.parts[1]).toEqual({
    kind: "tool",
    name: "read_file",
    summary: "read_file",
    input: "{}",
    output: "",
    state: "pending",
    call_id: "c2",
  });
  // Text part must NOT have phase: "final_answer" because tool c2 is scheduled
  const textPart = turn.parts.find((p) => p.kind === "text");
  expect(textPart).toBeDefined();
  expect(textPart?.phase).toBeUndefined();
});

it("keeps replayed thought parts out of the answer after resuming a chat", () => {
  const transcript = [
    { id: "u", type: "user", content: "Read the file" },
    { id: "a", type: "gemini", thoughts: [{ subject: "Checking files" }] },
    { $patch: { updates: [{ id: "a", content: [{ text: "**Checking files**", thought: true }, { text: "Done." }] }] } },
  ].map((record) => JSON.stringify(record)).join("\n");
  expect(parseGeminiTranscript(transcript)[1]?.parts).toEqual([
    { kind: "thinking", text: "Checking files" },
    { kind: "text", text: "Done.", phase: "final_answer" },
  ]);
});
