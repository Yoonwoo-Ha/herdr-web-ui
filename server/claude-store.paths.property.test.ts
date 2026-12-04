import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fc } from "../shared/property.test-helpers.ts";
import { claudeTranscriptFile } from "./claude-store.ts";

const folder = fc.string({ unit: fc.constantFrom("a", "Z", "7", "-", "한", "é"), minLength: 1, maxLength: 10 });

test("Claude finds the reported session even when its project folder has a different spelling (#146)", async () => {
  const tmp = process.env["TMPDIR"] || tmpdir();
  const root = mkdtempSync(join(tmp, "ovis-claude-projects-"));
  try {
    await fc.assert(fc.asyncProperty(folder, folder, async (project, cwd) => {
      const session = "79daef08-fe95-4436-a212-13dabc9aa20f";
      const home = mkdtempSync(join(root, "sample-"));
      const store = join(home, ".claude", "projects", `renamed-${project}`);
      const transcript = join(store, `${session}.jsonl`);
      mkdirSync(store, { recursive: true });
      writeFileSync(transcript, `${JSON.stringify({ type: "user", sessionId: session, message: { role: "user", content: "hello" } })}\n`);
      try {
        expect(await claudeTranscriptFile(home, session, [`/work/${cwd}`])).toBe(transcript);
      } finally {
        rmSync(home, { recursive: true });
      }
    }));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
