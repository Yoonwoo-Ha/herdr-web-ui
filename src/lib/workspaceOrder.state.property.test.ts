import { expect, test } from "bun:test";
import { fc } from "../../shared/property.test-helpers.ts";
import { ReorderCoordinator, type OrderRosterEntry } from "./workspaceOrder.ts";

test("a new lifetime's roster arriving before a move receipt is recovered after settling (#4315)", async () => {
  const ids = fc.uniqueArray(fc.nat(99), { minLength: 2, maxLength: 12 });
  await fc.assert(fc.asyncProperty(ids, fc.nat(99), (numbers, seq) => {
    const current = numbers.map((id) => `workspace-${id}`);
    const desired = [...current.slice(1), ...current.slice(0, 1)];
    const roster = (order: string[], epoch: string, readSeq: number): OrderRosterEntry => ({
      id: "local", snapshot: { workspaces: order.map((workspace_id) => ({ workspace_id })), order_epoch: epoch, read_seq: readSeq },
    });
    const coordinator = new ReorderCoordinator({
      verify: async () => ({ boot_id: "new", machines: [roster(current, "new", seq + 1)] }),
    });
    coordinator.roster([roster(current, "old", 0)], { kind: "event" });
    return coordinator.reorder("local", current, desired, async () => {
      coordinator.roster([roster(current, "new", seq)], { kind: "event" });
      return { ok: true, order_epoch: "old", moved_seq: seq + 1 };
    }).then(() => {
      expect(coordinator.order("local", current)).toEqual(current);
    });
  }));
});

