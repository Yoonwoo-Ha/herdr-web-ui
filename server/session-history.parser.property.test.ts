import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fc } from "../shared/property.test-helpers.ts";
import { HEAD_BYTES, listSessions } from "./session-history.ts";

test("Claude tail titles take precedence over the first message independent of hidden history length (#5123)", () => {
  const home = mkdtempSync(join(tmpdir(), "ovis-claude-title-property-"));
  try {
    const cwd = "/workspace/project";
    const project = join(home, ".claude", "projects", "-workspace-project");
    mkdirSync(project, { recursive: true });
    const id = "0b8e6f0e-8d3f-4c1a-9a53-6c2b7a1d9e42";
    const path = join(project, `${id}.jsonl`);
    const kinds = fc.constantFrom("summary", "ai-title", "custom-title");
    fc.assert(fc.property(fc.integer({ min: 512, max: 32_768 }), kinds, (padding, kind) => {
      const titles = [
        { type: "summary", summary: `Summary ${padding}` },
        ...(kind === "summary" ? [] : [{ type: "ai-title", aiTitle: `AI title ${padding}`, sessionId: id }]),
        ...(kind === "custom-title" ? [{ type: "custom-title", customTitle: `Custom title ${padding}`, sessionId: id }] : []),
      ];
      writeFileSync(path, [
        { type: "user", cwd, timestamp: "2026-10-03T09:00:00Z", message: { role: "user", content: "First request" } },
        { type: "api-request", body: "x".repeat(HEAD_BYTES + padding) },
        ...titles,
      ].map((row) => JSON.stringify(row)).join("\n") + "\n");
      const prefix = kind === "summary" ? "Summary" : kind === "ai-title" ? "AI title" : "Custom title";
      expect(listSessions("claude", cwd, { home, env: {} }).map(({ id: key, title }) => [key, title])).toEqual([[id, `${prefix} ${padding}`]]);
    }));
  } finally { rmSync(home, { recursive: true, force: true }); }
});
