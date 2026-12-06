import { expect, test } from "bun:test";
import { fc } from "../../shared/property.test-helpers.ts";
import { PaneLifetimes } from "./paneLifetime.ts";
import { PendingMessageStore } from "./pendingMessages.ts";

test("queue recovery preserves the multiplicity of identical rows refused by storage (#4978)", () => {
  fc.assert(fc.property(fc.integer({ min: 2, max: 8 }), fc.integer(), (count, value) => {
    const values = new Map<string, string>();
    const storage: Storage = {
      get length() { return values.size; },
      getItem: (key) => values.get(key) ?? null,
      key: (index) => [...values.keys()][index] ?? null,
      setItem: (key, content) => {
        if (key.startsWith("ovis:pending:")) throw new DOMException("Full", "QuotaExceededError");
        values.set(key, content);
      },
      removeItem: (key) => { values.delete(key); },
      clear: () => values.clear(),
    };
    let id = 0;
    const lifetimes = new PaneLifetimes(() => storage, () => 1_000, () => `recovery-${++id}`);
    const queue = new PendingMessageStore(() => lifetimes.paneStorage, lifetimes);
    const machine = (herdr_lifetime: string) => ({ id: "local", snapshot: {
      herdr_lifetime, version: "1", protocol: 1, agents: [], layouts: [], panes: [], tabs: [], workspaces: [],
    } });
    lifetimes.onRetire((machineId) => queue.forget(machineId));
    lifetimes.observe([machine("before")]);
    const text = `retry task ${value}`;
    const kept = lifetimes.keep("local", "w1:p1", "pending", text, false, false, "row-0");
    for (let row = 0; row < count; row++) {
      queue.accept("w1:p1", { id: `row-${row}`, request_id: row + 1, text, state: "held", created_at: "2026-11-28T00:00:00Z" }, null);
    }
    expect(queue.isUnsaved("w1:p1")).toBe(true);
    lifetimes.observe([machine("after")]);
    expect(queue.read("w1:p1")).toEqual([]);
    expect(lifetimes.unsent().map((item) => item.text)).toEqual(Array.from({ length: count }, () => text));
    expect(lifetimes.unsent().some((item) => item.id === kept)).toBe(true);
  }));
});
