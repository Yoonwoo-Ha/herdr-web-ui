import { expect, test } from "bun:test";
import { fc } from "../shared/property.test-helpers.ts";
import { parseAgyTranscript } from "./agy.ts";

test("contiguous agy results attach in order to exactly the planner's calls (#4468)", () => {
  fc.assert(fc.property(fc.array(fc.integer(), { minLength: 1, maxLength: 10 }), fc.nat(50), (values, start) => {
    const step = (step_index: number, type: string, content: string, extra: Record<string, unknown> = {}) =>
      JSON.stringify({ step_index, type, content, status: "DONE", created_at: "2026-11-22T10:00:00Z", ...extra });
    const calls = values.map((_, i) => ({ name: "read_file", args: { Path: `/repo/file-${i}.ts` } }));
    const outputs = values.map((value, i) => `result-${i}: ${value}`);
    const turns = parseAgyTranscript([
      step(start, "USER_INPUT", "Read files"),
      step(start + 1, "PLANNER_RESPONSE", "Reading.", { tool_calls: calls }),
      ...outputs.map((output, i) => step(start + i + 2, "GENERIC", output)),
      step(start + outputs.length + 2, "PLANNER_RESPONSE", "Done."),
    ].join("\n"));
    expect(turns.flatMap((turn) => turn.parts.flatMap((part) =>
      part.kind === "tool" ? [[part.name, part.summary, part.output]] : [],
    ))).toEqual(outputs.map((output, i) => ["read_file", `/repo/file-${i}.ts`, output]));
  }));
});
