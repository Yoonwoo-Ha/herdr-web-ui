import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fc } from "../shared/property.test-helpers.ts";
import { codexRolloutPath } from "./codex.ts";

const hex = fc.string({ unit: fc.constantFrom("0", "1", "2", "3", "a", "b", "c", "d", "e", "f"), minLength: 12, maxLength: 12 });

test("a Codex rollout opens for interactive sources, not a non-interactive exec source (#1592)", () => {
  const tmp = process.env["TMPDIR"] || tmpdir();
  const root = mkdtempSync(join(tmp, "ovis-rollout-source-"));
  try {
    const sessions = join(root, "sessions");
    mkdirSync(sessions);
    fc.assert(fc.property(hex, fc.constantFrom("cli", "vscode"), (tail, source) => {
      const id = `79daef08-fe95-4436-a212-${tail}`;
      const path = join(sessions, `rollout-2026-11-04T10-15-00-${id}.jsonl`);
      function writeRollout(origin: string): void {
        writeFileSync(path, `${JSON.stringify({ type: "session_meta", payload: { id, source: origin } })}\n`);
      }
      writeRollout(source);
      expect(codexRolloutPath(path, root)).toBe(realpathSync(path));
      writeRollout("exec");
      expect(codexRolloutPath(path, root)).toBeNull();
    }));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
