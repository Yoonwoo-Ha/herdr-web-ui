import { expect, test } from "bun:test";
import { fc } from "../../shared/property.test-helpers.ts";
import { splitPinnedGroups } from "./sidebarPins.ts";

test("pinning repository heads never adds implicit shortcuts for their worktrees (#1235)", () => {
  const worktreeCounts = fc.array(fc.integer({ min: 1, max: 5 }), { minLength: 1, maxLength: 10 });
  fc.assert(fc.property(worktreeCounts, fc.boolean(), (counts, reverse) => {
    const groups = counts.map((count, index) => ({
      workspace: `repo-${index}`, children: Array.from({ length: count }, (_, child) => `worktree-${index}-${child}`),
    }));
    const heads = groups.map(({ workspace }) => workspace);
    const requested = reverse ? [...heads].reverse() : heads;
    const { pinned } = splitPinnedGroups(groups, requested, (id) => id);
    expect(pinned).toEqual(requested.map((workspace) => ({ workspace, children: [] })));
  }));
});
