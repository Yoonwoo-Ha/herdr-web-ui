import { Database } from "bun:sqlite";
import { expect, it } from "bun:test";
import { join } from "node:path";
import { codexConsumedReplay, rememberCodexConsumed } from "./codex-consumed.ts";
import { withTempDir } from "../shared/fs-test-helpers.ts";

it("keeps the oldest receipt at capacity and does not acknowledge a different copy", () => withTempDir("ovis-consumed-", (dir) => {
  expect(rememberCodexConsumed(dir, "oldest", "p", "original")).toBe(true);
  const db = new Database(join(dir, "codex-consumed.sqlite"));
  try {
    // Fill the remaining slots in one transaction rather than fsyncing 4,095 times.
    db.run("WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<4095) INSERT INTO consumed SELECT CAST(i AS TEXT), 'other' FROM n");
  } finally { db.close(); }
  expect(rememberCodexConsumed(dir, "new", "p", "later")).toBe(false);
  expect(codexConsumedReplay(dir, "oldest", "p", "original")).toBe("same");
  expect(codexConsumedReplay(dir, "oldest", "p", "edited")).toBe("different");
  expect(codexConsumedReplay(dir, "oldest", "another pane", "original")).toBe("different");
  expect(codexConsumedReplay(dir, "new", "p", "later")).toBe("unknown");
}));
