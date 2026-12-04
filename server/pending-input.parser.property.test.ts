import { expect, test } from "bun:test";
import { fc } from "../shared/property.test-helpers.ts";
import { PendingInputs } from "./pending-input.ts";

test("a queue holds its follow-ups when the agent disappears after starting a turn (#4978)", () => {
  fc.assert(fc.property(fc.integer({ min: 10, max: 10_000 }), fc.integer({ min: 1, max: 8 }), (budget, count) => {
    let now = 100_000;
    let id = 0;
    const queue = new PendingInputs<string, string>(() => {}, () => now, budget, () => `pending-${++id}`);
    const enqueue = (request: number) => queue.enqueue("owner", "pane", request, `message ${request}`, "lease", { agent: "claude", terminalId: "t1", session: null });
    const first = enqueue(0);
    const rest = Array.from({ length: count }, (_, i) => enqueue(i + 1));
    queue.status("pane", "idle");
    expect(queue.claim(first, true)).toBe(true);
    queue.committing(first);
    queue.settle(first);
    queue.status("pane", "working");
    queue.status("pane", "unknown");
    now += budget - 1;
    queue.expire();
    expect(rest.map((row) => row.message.state)).toEqual(rest.map(() => "queued"));
    now += 2;
    queue.expire();
    expect(rest.map((row) => [row.message.state, row.message.error?.code])).toEqual(rest.map(() => ["held", "pending_turn_unconfirmed"]));
    expect(queue.next("pane")).toBeNull();
  }));
});
