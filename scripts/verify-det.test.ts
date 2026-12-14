import { afterEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parseDetArgs, selectChangedUnitTests, selectPillarFiles } from "./verify-det.ts";

const created: string[] = [];
afterEach(() => {
  for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("second-level deterministic verifier", () => {
  it("selects fast deterministic files per pillar and skips slow outliers", () => {
    const unitFiles = [
      "apps/host/agents/codex/codex-processes.test.ts",
      "apps/host/agents/agy/agy-owner.test.ts",
      "apps/host/core/pending-frames.test.ts",
      "packages/protocol/live-session.test.ts",
      "packages/ghostty-wasm/pool.test.ts",
    ];
    const timings = {
      "apps/host/agents/codex/codex-processes.test.ts": 10.0,
      "apps/host/agents/agy/agy-owner.test.ts": 0.5,
      "apps/host/core/pending-frames.test.ts": 0.4,
      "packages/protocol/live-session.test.ts": 0.3,
      "packages/ghostty-wasm/pool.test.ts": 0.2,
    };
    expect(selectPillarFiles(unitFiles, "drivers", { timings })).toEqual(["apps/host/agents/agy/agy-owner.test.ts"]);
    expect(selectPillarFiles(unitFiles, "invariants", { timings })).toEqual(["apps/host/core/pending-frames.test.ts"]);
    expect(selectPillarFiles(unitFiles, "contracts", { timings })).toEqual(["packages/protocol/live-session.test.ts"]);
    expect(selectPillarFiles(unitFiles, "wasm", { timings })).toEqual(["packages/ghostty-wasm/pool.test.ts"]);
  });

  it("finds transitively affected unit tests across relative and @ovis/* workspace imports", () => {
    const root = mkdtempSync(join(tmpdir(), "ovis-det-changed-"));
    created.push(root);
    const put = (rel: string, content: string): void => {
      mkdirSync(dirname(join(root, rel)), { recursive: true });
      writeFileSync(join(root, rel), content);
    };
    put("packages/protocol/leaf.ts", "export const leaf = 1;\n");
    put("packages/protocol/index.ts", 'export { leaf } from "./leaf.ts";\n');
    put("apps/host/feature.ts", 'import { leaf } from "@ovis/protocol";\nexport const v = leaf;\n');
    put("apps/host/feature.test.ts", 'import { v } from "./feature.ts";\nexport const t = v;\n');
    put("apps/host/broken-import.test.ts", 'import { gone } from "./deleted.ts";\nexport const b = gone;\n');
    put("apps/host/unrelated.test.ts", "export const u = 2;\n");

    const unitFiles = ["apps/host/feature.test.ts", "apps/host/broken-import.test.ts", "apps/host/unrelated.test.ts"];
    expect(selectChangedUnitTests(root, unitFiles, ["packages/protocol/leaf.ts"], { timings: {} })).toEqual([
      "apps/host/feature.test.ts",
      "apps/host/broken-import.test.ts",
    ]);
  });

  it("parses CLI options cleanly", () => {
    expect(parseDetArgs(["--only", "drivers,wasm", "--list", "--no-fresh"]).pillars).toEqual(["drivers", "wasm"]);
    expect(parseDetArgs(["--changed", "origin/main"]).base).toBe("origin/main");
    expect(() => parseDetArgs(["--only", "bogus"])).toThrow();
  });
});
