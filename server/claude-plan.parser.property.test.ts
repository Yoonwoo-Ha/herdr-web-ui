import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fc } from "../shared/property.test-helpers.ts";
import { claudePlanFile } from "./claude-plan.ts";

test("Claude finds the current plan despite large newer records without a plan slug (#1198)", async () => {
  const root = mkdtempSync(join(tmpdir(), "ovis-claude-plan-property-"));
  try {
    const folder = join(root, "projects", "-work");
    mkdirSync(folder, { recursive: true });
    mkdirSync(join(root, "plans"));
    const sessionId = "0b8e6f0e-8d3f-4c1a-9a53-6c2b7a1d9e42";
    const transcript = join(folder, `${sessionId}.jsonl`);
    await fc.assert(fc.asyncProperty(fc.integer({ min: 90_000, max: 145_000 }), fc.integer({ min: 3, max: 5 }), async (bytes, count) => {
      const slug = `plan-${bytes}-${count}`;
      const plan = join(root, "plans", `${slug}.md`);
      const text = `# Plan ${bytes}\n`;
      writeFileSync(plan, text);
      const lastPrompt = JSON.stringify({ type: "user", sessionId, slug });
      const request = JSON.stringify({ type: "api-request", sessionId, body: "x".repeat(bytes) });
      writeFileSync(transcript, `${lastPrompt}\n${`${request}\n`.repeat(count)}`);
      expect(await claudePlanFile(transcript)).toEqual({ path: plan, text });
    }));
  } finally { rmSync(root, { recursive: true, force: true }); }
});
