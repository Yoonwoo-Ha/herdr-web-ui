import { afterEach, beforeEach, expect, jest, spyOn, test } from "bun:test";
import { act, createElement } from "react";
import type { RepoDiffFile, RepoDiffFileList } from "../../shared/protocol.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { diffFileSignature, diffReviewScopeKey, resetDiffReviewStateForTests, setDiffFileViewed } from "../lib/repoDiffReview.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { RepoChanges } from "./RepoChanges.tsx";

let page: Page;

const FILES: readonly RepoDiffFile[] = [
  { path: "src/app.ts", old_path: null, status: "modified", additions: 12, deletions: 4, binary: false },
  { path: "src/app.test.ts", old_path: null, status: "modified", additions: 28, deletions: 1, binary: false },
  { path: "server/relay/mdns.ts", old_path: null, status: "added", additions: 90, deletions: 0, binary: false },
  { path: "server/relay/mdns.test.ts", old_path: null, status: "added", additions: 40, deletions: 0, binary: false },
];

function listing(files: readonly RepoDiffFile[]): RepoDiffFileList {
  return {
    scope: "workspace",
    base: null,
    head: null,
    comparison: null,
    repository: { root: "/repo", branch: "main", head: "a".repeat(40), detached: false, unborn: false },
    files: [...files],
    truncated: false,
    total: files.length,
    limits: { max_files: 500, max_list_bytes: 262_144 },
  };
}

beforeEach(() => {
  page = openPage();
  resetDiffReviewStateForTests();
});

afterEach(async () => {
  await page.close();
  resetDiffReviewStateForTests();
  jest.restoreAllMocks();
});

async function renderChanges(files: readonly RepoDiffFile[]) {
  spyOn(globalThis, "fetch").mockImplementation(Object.assign(
    async () => Response.json(listing(files)),
    globalThis.fetch,
  ));
  await page.render(
    createElement(
      SettingsProvider,
      null,
      createElement(RepoChanges, { paneId: "w1:p1", directory: "/repo", onOpenDiff: () => {} }),
    ),
  );
}

test("hides test files with a count banner and restores them cleanly", async () => {
  await renderChanges(FILES);
  expect(page.container.querySelectorAll(".repo-change")).toHaveLength(4);

  const toggle = page.container.querySelector<HTMLButtonElement>(".repo-changes-filter-tests")!;
  expect(toggle).not.toBeNull();
  expect(toggle.getAttribute("aria-pressed")).toBe("false");

  await act(async () => { toggle.click(); });
  expect(toggle.getAttribute("aria-pressed")).toBe("true");
  expect(page.container.querySelectorAll(".repo-change")).toHaveLength(2);
  expect(page.container.textContent).toContain("2 test files hidden");

  const showBtn = page.container.querySelector<HTMLButtonElement>(".repo-changes-show-tests")!;
  await act(async () => { showBtn.click(); });
  expect(page.container.querySelectorAll(".repo-change")).toHaveLength(4);
});

test("tracks Viewed checkboxes and stays in sync with RepoDiffViewer store", async () => {
  await renderChanges(FILES);
  const checks = page.container.querySelectorAll<HTMLButtonElement>(".repo-change-viewed");
  expect(checks).toHaveLength(4);
  expect(checks[0]!.getAttribute("aria-checked")).toBe("false");

  await act(async () => { checks[0]!.click(); });
  expect(checks[0]!.getAttribute("aria-checked")).toBe("true");
  expect(page.container.querySelector(".repo-changes-viewed-count")?.textContent).toBe("1 of 4 viewed");

  // External update (e.g., clicking Viewed inside RepoDiffViewer) updates the list immediately
  const scopeKey = diffReviewScopeKey("local", "/repo", { scope: "workspace", base: null, head: null, comparison: null });
  await act(async () => {
    setDiffFileViewed(scopeKey, FILES[2]!.path, diffFileSignature(FILES[2]!), true);
  });
  expect(page.container.querySelector(".repo-changes-viewed-count")?.textContent).toBe("2 of 4 viewed");
});
