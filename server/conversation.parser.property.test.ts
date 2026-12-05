import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fc } from "../shared/property.test-helpers.ts";
import { forgetTranscriptState, transcriptPage, transcriptToolOutput } from "./conversation.ts";

const stamp = 1_790_000_000;
const jsonl = (rows: readonly unknown[]) => rows.map((row) => JSON.stringify(row)).join("\n") + "\n";

test("touching a Claude transcript does not invalidate its history identity, but rewriting its bytes does (#3227)", () => {
  const root = mkdtempSync(join(tmpdir(), "ovis-touch-parser-property-"));
  try {
    const path = join(root, "session.jsonl");
    fc.assert(fc.property(fc.integer({ min: 1, max: 300_000 }), fc.integer(), (offset, value) => {
      forgetTranscriptState();
      const row = (text: string) => ({ type: "user", uuid: "u1", parentUuid: null, timestamp: "2026-11-06T00:00:00Z", message: { role: "user", content: text } });
      writeFileSync(path, jsonl([row(`alpha ${value}`)]));
      utimesSync(path, stamp, stamp);
      const history = () => transcriptPage("claude-transcript", path).history_id;
      const before = history();
      expect(typeof before).toBe("string");
      utimesSync(path, stamp, stamp + offset);
      expect(history()).toBe(before);
      writeFileSync(path, jsonl([row(`bravo ${value}`)]));
      utimesSync(path, stamp, stamp + offset + 1);
      expect(history()).not.toBe(before);
    }));
  } finally { forgetTranscriptState(); rmSync(root, { recursive: true, force: true }); }
});

test("the latest thinking level before the visible omp page applies beyond the metadata head (#279)", () => {
  const root = mkdtempSync(join(tmpdir(), "ovis-thinking-parser-property-"));
  try {
    const path = join(root, "session.jsonl");
    fc.assert(fc.property(fc.integer({ min: 70_000, max: 95_000 }), fc.integer({ min: 125, max: 155 }), fc.constantFrom("low", "medium", "xhigh"), (bytes, count, thinkingLevel) => {
      forgetTranscriptState();
      const user = (value: string) => ({ type: "message", message: { role: "user", content: [{ type: "text", text: value }] } });
      writeFileSync(path, jsonl([
        { type: "model_change", modelId: "before" }, { type: "thinking_level_change", thinkingLevel: "high" }, user("Start"),
        { type: "padding", text: "x".repeat(bytes) },
        { type: "model_change", modelId: "after" }, { type: "thinking_level_change", thinkingLevel },
        ...Array.from({ length: count }, (_, i) => user(`turn ${i}`)),
      ]));
      const page = transcriptPage("omp-transcript", path);
      expect(typeof page.cursor).toBe("string");
      expect(page.metadata).toEqual({ model: "after", reasoning_effort: thinkingLevel });
    }));
  } finally { forgetTranscriptState(); rmSync(root, { recursive: true, force: true }); }
});

test("a rendered Copilot output reference stops resolving when its record is rewritten (#1956)", () => {
  const root = mkdtempSync(join(tmpdir(), "ovis-copilot-offset-property-"));
  try {
    const path = join(root, "events.jsonl");
    fc.assert(fc.property(fc.integer({ min: 900, max: 1300 }), (count) => {
      forgetTranscriptState();
      const line = (type: string, data: unknown) => ({ type, data, timestamp: "2026-10-26T00:00:00Z" });
      const request = [
        line("session.start", { sessionId: "s1" }), line("user.message", { content: "request" }),
        line("tool.execution_start", { toolCallId: "picked", toolName: "shell" }),
      ];
      const record = (content: string) => line("tool.execution_complete", { toolCallId: "picked", result: { content } });
      const output = "first ".repeat(count);
      writeFileSync(path, jsonl([...request, record(output)]));
      const part = transcriptPage("copilot-transcript", path).turns.at(-1)?.parts[0];
      if (part?.kind !== "tool" || !part.output_ref) throw new Error("Expected a reference for long Copilot output");
      expect(transcriptToolOutput("copilot-transcript", path, part.output_ref)).toBe(output);
      writeFileSync(path, jsonl([...request, record("other ".repeat(count)), line("user.message", { content: "more" })]));
      expect(transcriptToolOutput("copilot-transcript", path, part.output_ref)).toBeNull();
    }));
  } finally { forgetTranscriptState(); rmSync(root, { recursive: true, force: true }); }
});
