import { afterEach, describe, expect, it } from "bun:test";
import { carryDiffNotes, readDiffTargetDraft } from "./diffNoteDrafts.ts";
import { stubGlobals } from "./test-helpers.ts";

const line = { side: "new" as const, line: 4, kind: "addition" as const, oldLine: null, newLine: 4, text: "x" };
const on = (paneId: string, path: string) => ({ machineId: "local", paneId, directory: "/r", scope: "workspace" as const, base: null, head: null, path });
const keyOf = (paneId: string, path: string): string => `ovis:diff-note-target:local\n${paneId}\n/r\nworkspace\n\n\n${path}`;
const kept = JSON.stringify({ writing: { line, quote: "q" }, text: "why this?", open: true });

describe("a note carried to a pane's new ID", () => {
  let restore = (): void => {};
  afterEach(() => restore());
  /** A page just loaded, whose storage holds `items` and takes `room` characters. */
  const loaded = (items: Map<string, string>, room: number, refused = ""): void => {
    const size = (): number => [...items].reduce((sum, [key, value]) => sum + key.length + value.length, 0);
    const sessionStorage = {
      get length() { return items.size; },
      key: (index: number) => [...items.keys()][index] ?? null,
      getItem: (key: string) => items.get(key) ?? null,
      removeItem: (key: string) => { items.delete(key); },
      setItem: (key: string, value: string) => {
        if (key === refused || size() + key.length + value.length > room) throw new Error("QuotaExceededError");
        items.set(key, value);
      },
    };
    restore = stubGlobals({ window: { sessionStorage } });
  };

  it("is stored under it also where storage has no room for a second copy", () => {
    const from = keyOf("p1", "full.ts"), items = new Map([[from, kept]]);
    loaded(items, from.length + kept.length);
    carryDiffNotes(on("p1", "full.ts"), "p9");
    expect([...items]).toEqual([[keyOf("p9", "full.ts"), kept]]);
  });

  it("keeps its stored copy where storage refuses the new one, and is shown in this page all the same", () => {
    const from = keyOf("p1", "refused.ts"), items = new Map([[from, kept]]);
    loaded(items, 10_000, keyOf("p9", "refused.ts"));
    carryDiffNotes(on("p1", "refused.ts"), "p9");
    expect([...items]).toEqual([[from, kept]]);
    expect(readDiffTargetDraft(on("p9", "refused.ts"))?.text).toBe("why this?");
  });
});
