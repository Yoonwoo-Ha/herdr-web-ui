import { expect, test } from "bun:test";
import { paneStorageId } from "../../shared/machines.ts";
import { fc } from "../../shared/property.test-helpers.ts";
import { paneLifetimes } from "./paneLifetime.ts";
import { readTerminalDraft, writeTerminalDraft } from "./terminalDraft.ts";

test("drafts holding generated key-shaped text remain readable in memory but never reach browser storage (#2532)", () => {
  const body = fc.string({ unit: fc.constantFrom("a", "B", "7", "_", "-"), minLength: 4, maxLength: 24 });
  const stored = new Map<string, string>();
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "window");
  const writes: string[] = [];
  const localStorage = {
    get length() { return stored.size; },
    key: (index: number) => [...stored.keys()][index] ?? null,
    getItem: (key: string) => stored.get(key) ?? null,
    setItem(key: string, value: string) { writes.push(value); stored.set(key, value); },
    removeItem(key: string) { stored.delete(key); },
  };
  Object.defineProperty(globalThis, "window", { configurable: true, value: { localStorage } });
  const machine = "property-secret";
  const owner = paneStorageId(machine, "w1:p1");
  const key = `ovis:terminal-line:${owner}`;
  try {
    paneLifetimes.observe([{ id: machine, snapshot: {
      agents: [], layouts: [], panes: [], tabs: [], workspaces: [], protocol: 1, version: "test", herdr_lifetime: "first",
    } }]);
    fc.assert(fc.property(body, fc.constantFrom("sk-", "ghp_", "glpat-"), (random, prefix) => {
      writes.length = 0;
      const safe = "echo hello";
      const secret = `export EXAMPLE_TOKEN=${prefix}${random}`;
      writeTerminalDraft(owner, safe);
      writeTerminalDraft(owner, secret);
      expect({ draft: readTerminalDraft(owner), writes, persisted: stored.get(key) })
        .toEqual({ draft: secret, writes: [safe], persisted: undefined });
    }));
  } finally {
    writeTerminalDraft(owner, "");
    if (descriptor) Object.defineProperty(globalThis, "window", descriptor);
    else Reflect.deleteProperty(globalThis, "window");
  }
});
