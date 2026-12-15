import { describe, expect, it } from "bun:test";
import type { ConversationPart } from "../../../../packages/protocol/protocol.ts";
import { activeWorkStep, formatCompactCount, splitDisplayPath, toolDiffStats, toolIconKind, turnChangedFiles } from "./toolMeta.ts";

const tool = (name: string, summary: string, input: unknown, extra: Partial<Extract<ConversationPart, { kind: "tool" }>> = {}): Extract<ConversationPart, { kind: "tool" }> => ({
  kind: "tool",
  name,
  summary,
  input: typeof input === "string" ? input : JSON.stringify(input),
  output: "",
  ...extra,
});

describe("toolIconKind", () => {
  it("classifies standard coding agent tools by category", () => {
    expect(toolIconKind("Read")).toBe("read");
    expect(toolIconKind("Grep")).toBe("search");
    expect(toolIconKind("Glob")).toBe("search");
    expect(toolIconKind("Edit")).toBe("edit");
    expect(toolIconKind("apply_patch")).toBe("edit");
    expect(toolIconKind("Write")).toBe("write");
    expect(toolIconKind("Bash")).toBe("run");
    expect(toolIconKind("exec_command")).toBe("run");
    expect(toolIconKind("WebSearch")).toBe("web");
    expect(toolIconKind("TodoWrite")).toBe("todo");
    expect(toolIconKind("task")).toBe("task");
    expect(toolIconKind("mcp__github__list_issues")).toBe("tool");
  });

  it("treats an exec call carrying a patch as an edit", () => {
    const patch = "*** Begin Patch\n*** Update File: apps/web/src/a.ts\n@@\n-old\n+new\n*** End Patch";
    expect(toolIconKind("exec", `tools.apply_patch(${JSON.stringify(patch)})`)).toBe("edit");
  });
});

describe("toolDiffStats", () => {
  it("counts lines for apply_patch input", () => {
    const patch = "*** Begin Patch\n*** Update File: apps/web/src/pages/Reports.tsx\n@@\n-  onClick={() => startExport(filters)}\n+  disabled={exporting}\n+  onClick={() => { if (!exporting) startExport(filters); }}\n*** End Patch";
    expect(toolDiffStats(tool("apply_patch", "apps/web/src/pages/Reports.tsx", patch))).toEqual({ added: 2, removed: 1 });
  });

  it("counts patch body lines starting with +++ or ---", () => {
    const patch = [
      "*** Begin Patch",
      "*** Update File: apps/web/src/counter.ts",
      "@@",
      "-normal",
      "---flag",
      "----",
      "+normal",
      "+++i;",
      "++++",
      "*** End Patch",
    ].join("\n");
    expect(toolDiffStats(tool("apply_patch", "apps/web/src/counter.ts", patch))).toEqual({ added: 3, removed: 3 });
  });

  it("counts lines for old_string / new_string edits and structured edits", () => {
    expect(toolDiffStats(tool("Edit", "apps/web/src/a.ts", { file_path: "apps/web/src/a.ts", old_string: "a\nb", new_string: "a\nc\nd" }))).toEqual({ added: 2, removed: 1 });
    expect(toolDiffStats(tool("edit", "apps/web/src/a.ts", "", { edits: [{ path: "apps/web/src/a.ts", before: "old", after: "new1\nnew2" }] }))).toEqual({ added: 2, removed: 1 });
  });

  it("counts only the changed lines of a large structured edit", () => {
    const lines = Array.from({ length: 800 }, (_, i) => `line ${i}`);
    const before = lines.join("\n");
    const part = (after: string) => tool("edit", "notes.txt", "", { edits: [{ path: "notes.txt", before, after }] });
    const changed = [...lines.slice(0, 40), "first change", ...lines.slice(41, 80), "second change", ...lines.slice(81)];
    expect(toolDiffStats(part(changed.join("\n")))).toEqual({ added: 2, removed: 2 });
    const distant = ["first change", ...lines.slice(1, -1), "last change"];
    expect(toolDiffStats(part(distant.join("\n")))).toEqual({ added: 2, removed: 2 });
    const reversedMiddle = [lines[0], ...lines.slice(1, -1).reverse(), lines.at(-1)];
    expect(toolDiffStats(part(reversedMiddle.join("\n")))).toEqual({ added: 798, removed: 798 });
    expect(toolDiffStats(part(before))).toBeNull();
    expect(toolDiffStats(part(before + "\none more line"))).toEqual({ added: 1, removed: 0 });
  });

  it("counts lines for Write content and returns null when unavailable", () => {
    expect(toolDiffStats(tool("Write", "apps/web/src/new.ts", { file_path: "apps/web/src/new.ts", content: "line 1\nline 2\n" }))).toEqual({ added: 2, removed: 0 });
    expect(toolDiffStats(tool("Edit", "apps/web/src/a.ts", { file_path: "apps/web/src/a.ts" }))).toBeNull();
  });
});

describe("turnChangedFiles", () => {
  it("deduplicates files across edits, writes, and patches and skips failed tools", () => {
    const patch = "*** Begin Patch\n*** Update File: apps/web/src/a.ts\n@@\n-old\n+new1\n+new2\n*** End Patch";
    const parts: ConversationPart[] = [
      tool("Read", "apps/web/src/a.ts", { file_path: "apps/web/src/a.ts" }),
      tool("Edit", "apps/web/src/a.ts", { file_path: "apps/web/src/a.ts", old_string: "x", new_string: "y" }),
      tool("apply_patch", "apps/web/src/a.ts", patch),
      tool("Write", "apps/web/src/lib/idempotency.ts", { file_path: "apps/web/src/lib/idempotency.ts" }),
      tool("Edit", "apps/web/src/failed.ts", { file_path: "apps/web/src/failed.ts" }, { error: true }),
    ];
    expect(turnChangedFiles(parts)).toEqual([
      { path: "apps/web/src/a.ts", action: "edit", added: 3, removed: 2, hasStats: true },
      { path: "apps/web/src/lib/idempotency.ts", action: "write", added: 0, removed: 0, hasStats: false },
    ]);
  });

  it("lists the destination path for an apply_patch move and merges prior edits to the old path", () => {
    const movePatch = [
      "*** Begin Patch",
      "*** Update File: apps/web/src/old.ts",
      "*** Move to: apps/web/src/new.ts",
      "@@",
      "-old",
      "+new",
      "*** End Patch",
    ].join("\n");
    expect(turnChangedFiles([tool("apply_patch", "apps/web/src/old.ts", movePatch)])).toEqual([
      { path: "apps/web/src/new.ts", action: "edit", added: 1, removed: 1, hasStats: true },
    ]);
    expect(turnChangedFiles([
      tool("Edit", "apps/web/src/old.ts", { file_path: "apps/web/src/old.ts", old_string: "a", new_string: "b\nc" }),
      tool("apply_patch", "apps/web/src/old.ts", movePatch),
    ])).toEqual([
      { path: "apps/web/src/new.ts", action: "edit", added: 3, removed: 2, hasStats: true },
    ]);
  });

  it("counts +++ and --- patch body lines in turn changed files", () => {
    const patch = "*** Begin Patch\n*** Update File: apps/web/src/x.ts\n@@\n-a\n---b\n----\n+a\n+++b\n++++\n*** End Patch";
    expect(turnChangedFiles([tool("apply_patch", "apps/web/src/x.ts", patch)])).toEqual([
      { path: "apps/web/src/x.ts", action: "edit", added: 3, removed: 3, hasStats: true },
    ]);
  });
});

describe("splitDisplayPath", () => {
  it("splits directory prefix and basename for POSIX and Windows paths", () => {
    expect(splitDisplayPath("apps/web/src/routes/payments.ts")).toEqual({ dir: "apps/web/src/routes/", base: "payments.ts" });
    expect(splitDisplayPath("C:\\work\\app\\win.ts")).toEqual({ dir: "C:\\work\\app\\", base: "win.ts" });
    expect(splitDisplayPath("README.md")).toEqual({ dir: "", base: "README.md" });
  });
});

describe("formatCompactCount", () => {
  it("formats counts compactly above 1,000", () => {
    expect(formatCompactCount(42)).toBe("42");
    expect(formatCompactCount(1250)).toBe("1.3k");
    expect(formatCompactCount(12400)).toBe("12k");
  });
});

describe("activeWorkStep", () => {
  it("prefers a pending tool call and falls back to the latest tool call", () => {
    const first = tool("Read", "a.ts", {});
    const pending = tool("Edit", "b.ts", {}, { state: "pending" });
    const later = tool("Bash", "test", {}, { state: "ok" });
    expect(activeWorkStep([first, pending, later])).toBe(pending);
    expect(activeWorkStep([first, later])).toBe(later);
  });
});

