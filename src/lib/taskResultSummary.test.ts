import { describe, expect, it } from "bun:test";

import type { OmoTaskResult } from "../../shared/protocol.ts";
import { extractCommandExitCode, summarizeTaskBatch, workLogPreview } from "./taskResultSummary.ts";

const makeTask = (overrides: Partial<OmoTaskResult> = {}): OmoTaskResult => ({
  id: "t1",
  title: "Run tests",
  agent: "command",
  model: null,
  status: "completed",
  duration_ms: 1200,
  turns: null,
  tool_calls: null,
  tokens: null,
  result: "",
  ...overrides,
});

describe("extractCommandExitCode", () => {
  it("extracts leading zero and non-zero exit codes", () => {
    expect(extractCommandExitCode("Command exited with code 0.\n\nCommand output:\nAll passed")).toBe(0);
    expect(extractCommandExitCode("Command exited with code 1.\n\nCommand output:\nBuild failed")).toBe(1);
    expect(extractCommandExitCode("Command exited with code 127")).toBe(127);
    expect(extractCommandExitCode("\n  command exited with code 2\nstderr")).toBe(2);
  });

  it("ignores exit code lines that are not leading", () => {
    expect(extractCommandExitCode("All tests passed\nCommand exited with code 1.")).toBeNull();
    expect(extractCommandExitCode("Command exited with code 0.\n\nCommand output:\nCommand exited with code 1.")).toBe(0);
    expect(extractCommandExitCode("")).toBeNull();
    expect(extractCommandExitCode("Exit code: 1")).toBeNull();
  });
});

describe("workLogPreview for task results", () => {
  it("strips command exit header and Command output boilerplate", () => {
    const task = makeTask({ result: "Command exited with code 0.\n\nCommand output:\n42 pass, 0 fail\nRan 42 tests" });
    expect(workLogPreview(task.result)).toBe("42 pass, 0 fail");
  });

  it("returns null when only command boilerplate or whitespace remains", () => {
    expect(workLogPreview("")).toBeNull();
    expect(workLogPreview("   \n\n  ")).toBeNull();
    expect(workLogPreview("Command exited with code 0.")).toBeNull();
    expect(workLogPreview("Command exited with code 0.\n\nCommand output:\n   ")).toBeNull();
  });

  it("strips XML boilerplate blocks and unwraps section tags", () => {
    const omo = makeTask({
      agent: "explore",
      result: "<analysis>\n**Need**: locate parser bug\n</analysis>\n<results>\nDone\n</results>",
    });
    expect(workLogPreview(omo.result)).toBe("Need: locate parser bug");

    const reminder = makeTask({
      agent: "reviewer",
      result: "<system-reminder>Internal instructions\nignore this</system-reminder>\n<task-id>a1</task-id>\n<status>completed</status>\n<summary>Found 2 regressions in src/app.ts</summary>",
    });
    expect(workLogPreview(reminder.result)).toBe("Found 2 regressions in src/app.ts");

    const onlyBoilerplate = makeTask({
      agent: "reviewer",
      result: "<system-reminder>Internal only</system-reminder>\n<thinking>Scratchpad</thinking>\n<status>completed</status>\n<analysis></analysis>",
    });
    expect(workLogPreview(onlyBoilerplate.result)).toBeNull();

    const multilineTag = makeTask({
      agent: "reviewer",
      result: "<summary>Fixed Array<string> parsing\nmore details</summary>",
    });
    expect(workLogPreview(multilineTag.result)).toBe("Fixed Array<string> parsing");
  });

  it("cleans markdown links, backticks, headings, list markers, fences, and collapses whitespace", () => {
    const linked = makeTask({
      agent: "explore",
      result: "```ts\n---\n### - [src/components/ChatTurn.tsx](file:///src/components/ChatTurn.tsx)   uses `Array<string>`\nNext line",
    });
    expect(workLogPreview(linked.result)).toBe("src/components/ChatTurn.tsx uses Array<string>");

    const bulleted = makeTask({
      agent: "explore",
      result: "* [x] Updated `TaskResults.css` with **clean** tokens",
    });
    expect(workLogPreview(bulleted.result)).toBe("Updated TaskResults.css with clean tokens");
  });

  it("caps long previews cleanly around 140 characters", () => {
    const longLine = "word ".repeat(40).trim();
    const preview = workLogPreview(makeTask({ result: longLine }).result);
    expect(preview).not.toBeNull();
    expect(preview!.length).toBeLessThanOrEqual(140);
    expect(preview!.endsWith("…")).toBe(true);

    const noSpaces = "a".repeat(200);
    const hardCap = workLogPreview(makeTask({ result: noSpaces }).result);
    expect(hardCap).toBe(`${"a".repeat(139)}…`);
  });
});

describe("workLogPreview for notices", () => {
  it("extracts clean 1-line previews from notices", () => {
    expect(workLogPreview("Background job bg_1 has completed.\nPASS all")).toBe("Background job bg_1 has completed.");
    expect(workLogPreview("<system-reminder>skip</system-reminder>\n- [View log](https://example.com) ready")).toBe("View log ready");
    expect(workLogPreview("   \n---\n   ")).toBeNull();
  });
});

describe("summarizeTaskBatch", () => {
  it("counts completed, failed, cancelled tasks and sums known durations", () => {
    const tasks = [
      makeTask({ id: "1", status: "completed", duration_ms: 1500 }),
      makeTask({ id: "2", status: "failed", duration_ms: null }),
      makeTask({ id: "3", status: "completed", duration_ms: 2500 }),
      makeTask({ id: "4", status: "cancelled", duration_ms: 0 }),
    ];
    expect(summarizeTaskBatch(tasks)).toEqual({
      completed: 2,
      failed: 1,
      cancelled: 1,
      totalDurationMs: 4000,
    });
  });

  it("returns null totalDurationMs when no task has a known duration", () => {
    expect(summarizeTaskBatch([])).toEqual({
      completed: 0,
      failed: 0,
      cancelled: 0,
      totalDurationMs: null,
    });
    expect(summarizeTaskBatch([makeTask({ duration_ms: null })])).toEqual({
      completed: 1,
      failed: 0,
      cancelled: 0,
      totalDurationMs: null,
    });
  });
});
