import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fc } from "../shared/property.test-helpers.ts";
import { CompletionTracker } from "./completion.ts";

test("a restart keeps recorded finishes but never promotes old work to a finish (commit 8131345c8c)", () => {
  const root = process.env["TMPDIR"];
  if (!root) throw new Error("Set TMPDIR for the isolated completion fixture");
  const dir = mkdtempSync(join(root, "ovis-property-completion-"));
  try {
    const path = join(dir, "completions.json");
    const panes = fc.uniqueArray(fc.nat(), { minLength: 1, maxLength: 8 });
    fc.assert(fc.property(panes, panes, (doneIds, workingIds) => {
      const finished = doneIds.map((id) => `finished-${id}`);
      const worked = workingIds.map((id) => `working-${id}`);
      writeFileSync(path, JSON.stringify({ herdr: "fixture", finished, worked }));
      const restored = new CompletionTracker(path, () => "fixture");
      expect(finished.map((id) => restored.observe(id, "idle", "gjc"))).toEqual(finished.map(() => "done"));
      expect(worked.map((id) => restored.observe(id, "idle", "gjc"))).toEqual(worked.map(() => "idle"));
    }));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
