import { expect, test } from "bun:test";
import { fc } from "../../shared/property.test-helpers.ts";
import { movedTabOrder } from "./tabOrder.ts";
import { workspaceMoves } from "./workspaceOrder.ts";

test("replaying insertion-boundary moves realizes the requested permutation (#1125)", () => {
  const ranking = fc.uniqueArray(fc.nat(99), { minLength: 2, maxLength: 30 });
  fc.assert(fc.property(ranking, (ranks) => {
    const original = ranks.map((_, index) => `workspace-${index}`);
    const desired = ranks.map((rank, index) => ({ rank, id: `workspace-${index}` }))
      .sort((a, b) => a.rank - b.rank).map(({ id }) => id);
    const applied = workspaceMoves(original, desired).reduce((order, { workspaceId, insertIndex }) => {
      const next = movedTabOrder(order, workspaceId, insertIndex);
      if (next === null) throw new Error("The reorder emitted a move with no effect");
      return next;
    }, original);
    expect(applied).toEqual(desired);
  }));
});
