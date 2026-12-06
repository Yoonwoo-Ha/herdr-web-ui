import { afterEach, describe, expect, it } from "bun:test";
import type { RepoDiffFile } from "../../shared/protocol.ts";
import {
  diffFileSignature,
  diffReviewScopeKey,
  isDiffFileViewed,
  isTestDiffFile,
  resetDiffReviewStateForTests,
  setDiffFileViewed,
  setHideTestDiffFiles,
  toggleDiffFileViewed,
} from "./repoDiffReview.ts";

afterEach(() => {
  resetDiffReviewStateForTests();
});

const file = (overrides: Partial<RepoDiffFile> = {}): RepoDiffFile => ({
  path: "src/app.ts",
  old_path: null,
  status: "modified",
  additions: 10,
  deletions: 2,
  binary: false,
  ...overrides,
});

describe("isTestDiffFile", () => {
  it("matches test, spec, mock, and snapshot files across languages", () => {
    for (const path of [
      "src/lib/repoDiff.test.ts",
      "src/components/RepoChanges.ui.test.tsx",
      "server/relay/direct.contract.test.ts",
      "packages/core/auth.spec.js",
      "src/__tests__/login.ts",
      "tests/integration/boot.rs",
      "pkg/relay/room_test.go",
      "py/test_parser.py",
      "py/parser_test.py",
      "app/src/test/java/Foo.java",
      "app/src/main/AuthTest.java",
      "app/ios/Tests/AlertTests.swift",
      "spec/models/user_spec.rb",
      "src/Button.stories.tsx",
      "src/__snapshots__/App.snap",
    ]) {
      expect(isTestDiffFile(path)).toBe(true);
    }
  });

  it("does not match ordinary source files whose names contain 'test' as a substring", () => {
    for (const path of [
      "src/lib/latest.ts",
      "src/components/ContestCard.tsx",
      "server/attestation.ts",
      "src/lib/repoDiff.ts",
      "docs/testing-guide.md",
      "app/main/Attest.java",
    ]) {
      expect(isTestDiffFile(path)).toBe(false);
    }
  });
});

describe("viewed state persistence and invalidation", () => {
  it("tracks viewed files per scope and automatically clears when the file's diff signature changes", () => {
    const scope = diffReviewScopeKey("local", "/repo", { scope: "workspace", base: null, head: null, comparison: null });
    const v1 = file({ additions: 5, deletions: 1 });
    const v2 = file({ additions: 7, deletions: 1 });

    expect(isDiffFileViewed(scope, v1.path, diffFileSignature(v1))).toBe(false);
    expect(toggleDiffFileViewed(scope, v1.path, diffFileSignature(v1))).toBe(true);
    expect(isDiffFileViewed(scope, v1.path, diffFileSignature(v1))).toBe(true);
    // File changed after refresh -> signature differs -> no longer marked viewed
    expect(isDiffFileViewed(scope, v2.path, diffFileSignature(v2))).toBe(false);
    // Re-marking clears back to false on toggle
    setDiffFileViewed(scope, v2.path, diffFileSignature(v2), true);
    expect(isDiffFileViewed(scope, v2.path, diffFileSignature(v2))).toBe(true);
    expect(toggleDiffFileViewed(scope, v2.path, diffFileSignature(v2))).toBe(false);
  });

  it("keeps scopes isolated across machines, repos, and diff modes", () => {
    const a = diffReviewScopeKey("local", "/repo", { scope: "workspace", base: null, head: null, comparison: null });
    const b = diffReviewScopeKey("local", "/repo", { scope: "staged", base: null, head: null, comparison: null });
    const sig = diffFileSignature(file());
    setDiffFileViewed(a, "src/app.ts", sig, true);
    expect(isDiffFileViewed(a, "src/app.ts", sig)).toBe(true);
    expect(isDiffFileViewed(b, "src/app.ts", sig)).toBe(false);
    setHideTestDiffFiles(true);
    setHideTestDiffFiles(false);
  });

  it("invalidates Viewed on same-count edits and edited untracked files when revision changes", () => {
    const scope = diffReviewScopeKey("local", "/repo", { scope: "workspace", base: null, head: null, comparison: null });
    const trackedV1 = file({ additions: 1, deletions: 1, revision: "abc:wt:10:hash1" });
    const trackedV2 = file({ additions: 1, deletions: 1, revision: "abc:wt:10:hash2" });
    setDiffFileViewed(scope, trackedV1.path, diffFileSignature(trackedV1), true);
    expect(isDiffFileViewed(scope, trackedV1.path, diffFileSignature(trackedV1))).toBe(true);
    expect(isDiffFileViewed(scope, trackedV2.path, diffFileSignature(trackedV2))).toBe(false);

    const untrackedV1 = file({ path: "notes.txt", status: "untracked", additions: null, deletions: null, binary: null, revision: "wt:5:u1" });
    const untrackedV2 = file({ path: "notes.txt", status: "untracked", additions: null, deletions: null, binary: null, revision: "wt:5:u2" });
    setDiffFileViewed(scope, untrackedV1.path, diffFileSignature(untrackedV1), true);
    expect(isDiffFileViewed(scope, untrackedV1.path, diffFileSignature(untrackedV1))).toBe(true);
    expect(isDiffFileViewed(scope, untrackedV1.path, diffFileSignature({ ...untrackedV1, binary: true }))).toBe(true);
    expect(isDiffFileViewed(scope, untrackedV2.path, diffFileSignature(untrackedV2))).toBe(false);
  });
});
