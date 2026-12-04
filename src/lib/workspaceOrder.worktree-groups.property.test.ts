import { expect, test } from "bun:test";
import { fc } from "../../shared/property.test-helpers.ts";
import { worktreeGroups } from "./workspaceOrder.ts";

test("linked checkouts choose the nearest earlier head of their own repository (#1262)", () => {
  const row = fc.record({ repo: fc.nat(4), linked: fc.boolean() });
  fc.assert(fc.property(fc.array(row, { maxLength: 40 }), (rows) => {
    const order = rows.map(({ repo, linked }, index) => ({
      workspace_id: `w${index}`, worktree: { repo_key: `repo${repo}`, is_linked_worktree: linked },
    }));
    const parentOf = rows.map(({ repo, linked }, index) => {
      if (!linked) return -1;
      const heads = rows.flatMap((entry, at) => !entry.linked && entry.repo === repo ? [at] : []);
      return heads.filter((at) => at < index).at(-1) ?? heads[0] ?? -1;
    });
    const expected = order.flatMap((workspace, index) => parentOf[index] === -1
      ? [{ workspace, children: order.filter((_, at) => parentOf[at] === index) }]
      : []);
    expect(worktreeGroups(order)).toEqual(expected);
  }));
});
