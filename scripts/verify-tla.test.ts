import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { repo } from "./source-scan.ts";
import {
  classifyConfig,
  evaluateRunOutput,
  loadSuiteExpectations,
  parseCfgInvariants,
  parseCliArgs,
  TLA_SUITES,
  TLA_TOOLS_DIR,
} from "./verify-tla.ts";

describe("verify-tla helpers", () => {
  it("parses both inline and multiline INVARIANT / INVARIANTS blocks", () => {
    expect(
      parseCfgInvariants(`
        SPECIFICATION Spec
        CHECK_DEADLOCK FALSE
        INVARIANT SentAtMostOnce \\* inline comment
      `),
    ).toEqual(["SentAtMostOnce"]);

    expect(
      parseCfgInvariants(`
        SPECIFICATION Spec
        INVARIANTS SentAtMostOnce AckRemovesOnlySent
        CONSTANTS
          AllowExpiry = FALSE
      `),
    ).toEqual(["SentAtMostOnce", "AckRemovesOnlySent"]);

    expect(
      parseCfgInvariants(`
        SPECIFICATION Spec
        CONSTANTS
          Clients = {"a", "b"}
        INVARIANTS
          AcceptedQueueSurvivesClose
          NoTypingAfterLeaseLoss
        PROPERTY Liveness
      `),
    ).toEqual(["AcceptedQueueSurvivesClose", "NoTypingAfterLeaseLoss"]);
  });

  it("classifies passing, broken, and finding configs and rejects malformed ones", () => {
    expect(classifyConfig("ComposerLease.cfg", "ComposerLease.cfg", ["A", "B"])).toEqual({
      kind: "pass",
      cfg: "ComposerLease.cfg",
    });
    expect(classifyConfig("passing-marked.cfg", "ComposerLease.cfg", ["A"])).toEqual({
      kind: "pass",
      cfg: "passing-marked.cfg",
    });
    expect(classifyConfig("broken-lease.cfg", "ComposerLease.cfg", ["SentAtMostOnce"])).toEqual({
      kind: "violate",
      cfg: "broken-lease.cfg",
      invariant: "SentAtMostOnce",
    });
    expect(classifyConfig("finding-expired.cfg", "ComposerLease.cfg", ["SentAtMostOnce"])).toEqual({
      kind: "violate",
      cfg: "finding-expired.cfg",
      invariant: "SentAtMostOnce",
    });
    expect(() => classifyConfig("broken-two.cfg", "ComposerLease.cfg", ["A", "B"])).toThrow(
      /must name exactly one invariant/,
    );
    expect(() => classifyConfig("other.cfg", "ComposerLease.cfg", ["A"])).toThrow(
      /Unrecognized TLA\+ config name/,
    );
  });

  it("evaluates pass and violation outputs accurately", () => {
    const passOk = evaluateRunOutput(
      { kind: "pass", cfg: "ComposerLease.cfg" },
      0,
      "Model checking completed. No error has been found.\n2456 states generated, 1030 distinct states found, 0 states left on queue.",
    );
    expect(passOk.ok).toBe(true);
    expect(passOk.generatedStates).toBe(2456);
    expect(passOk.distinctStates).toBe(1030);

    const passFail = evaluateRunOutput(
      { kind: "pass", cfg: "ComposerLease.cfg" },
      12,
      "Error: Invariant SentAtMostOnce is violated.",
    );
    expect(passFail.ok).toBe(false);

    const violateOk = evaluateRunOutput(
      { kind: "violate", cfg: "broken-lease.cfg", invariant: "SentAtMostOnce" },
      12,
      "Error: Invariant SentAtMostOnce is violated.\n11 states generated, 7 distinct states found, 3 states left on queue.",
    );
    expect(violateOk.ok).toBe(true);

    const violateInitOk = evaluateRunOutput(
      { kind: "violate", cfg: "broken-init.cfg", invariant: "SentAtMostOnce" },
      12,
      "Error: Invariant SentAtMostOnce is violated by the initial state:",
    );
    expect(violateInitOk.ok).toBe(true);

    const violateSignalFail = evaluateRunOutput(
      { kind: "violate", cfg: "broken-lease.cfg", invariant: "SentAtMostOnce" },
      null,
      "Error: Invariant SentAtMostOnce is violated.",
      "SIGKILL",
    );
    expect(violateSignalFail.ok).toBe(false);

    const violateWrongRule = evaluateRunOutput(
      { kind: "violate", cfg: "broken-lease.cfg", invariant: "SentAtMostOnce" },
      12,
      "Error: Invariant MoveNeverDuplicates is violated.",
    );
    expect(violateWrongRule.ok).toBe(false);
  });

  it("parses CLI arguments with sensible defaults and validation", () => {
    expect(parseCliArgs([], 4)).toEqual({
      suites: ["composer", "pending"],
      engine: "tla-ts",
      workers: 4,
      configFilter: null,
      help: false,
    });
    expect(parseCliArgs(["composer", "--workers", "2", "--engine", "tlc", "--config", "broken-lease.cfg"], 4)).toEqual({
      suites: ["composer"],
      engine: "tlc",
      workers: 2,
      configFilter: "broken-lease.cfg",
      help: false,
    });
    expect(() => parseCliArgs(["--engine", "bad"], 4)).toThrow(/--engine must be/);
    expect(() => parseCliArgs(["--workers", "0"], 4)).toThrow(/--workers must be/);
    expect(() => parseCliArgs(["unknown"], 4)).toThrow(/Unknown argument/);
  });

  it("loads and classifies every checked-in TLA+ config cleanly", () => {
    const composer = loadSuiteExpectations(TLA_SUITES.composer);
    expect(composer[0]).toEqual({ kind: "pass", cfg: "ComposerLease.cfg" });
    expect(composer.some((e) => e.kind === "violate" && e.cfg.startsWith("broken-"))).toBe(true);
    expect(composer.some((e) => e.kind === "violate" && e.cfg.startsWith("finding-"))).toBe(true);

    const pending = loadSuiteExpectations(TLA_SUITES.pending);
    expect(pending[0]).toEqual({ kind: "pass", cfg: "PendingLease.cfg" });
    expect(pending.filter((e) => e.kind === "violate").length).toBeGreaterThanOrEqual(10);
  });

  it("pins tla-ts in an isolated lockfile outside root node_modules", () => {
    const manifest = JSON.parse(readFileSync(join(repo, TLA_TOOLS_DIR, "package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
    };
    const version = manifest.dependencies?.["tla"];
    expect(version).toMatch(/^\d+\.\d+\.\d+$/);
    const lock = readFileSync(join(repo, TLA_TOOLS_DIR, "bun.lock"), "utf8");
    expect(lock).toContain(`"tla@${version}"`);
  });
});
