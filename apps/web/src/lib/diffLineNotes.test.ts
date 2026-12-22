import { describe, expect, it } from "bun:test";
import { noteBlock } from "./diffLineNotes.ts";

const pane = (terminal: string) => ({ terminal_id: terminal, agent: "codex", agent_status: "idle" as const });
const asked = { paneId: "p1", watching: false } as const;

describe("a diff's line notes", () => {
  it("go only to the terminal the diff was opened from, where the diff kept which", () => {
    expect(noteBlock({ ...asked, pane: pane("term-a"), terminal: "term-a" })).toBeNull();
    expect(noteBlock({ ...asked, pane: pane("term-b"), terminal: "term-a" })).toBe("pane-gone");
  });

  it("are held where the pane does not say which terminal it shows", () => {
    expect(noteBlock({ ...asked, pane: pane(""), terminal: "term-a" })).toBe("pane-gone");
    expect(noteBlock({ ...asked, pane: { agent: "codex", agent_status: "idle" }, terminal: "term-a" })).toBe("pane-gone");
  });

  it("have nowhere to go in a pane whose conversation Chat only reads", () => {
    expect(noteBlock({ ...asked, pane: pane("term-a"), terminal: "term-a", readOnly: true })).toBe("read-only");
    expect(noteBlock({ ...asked, pane: undefined, terminal: "term-a", readOnly: true })).toBe("pane-gone");
  });

  it("ask nothing of the terminal where the diff kept none", () => {
    expect(noteBlock({ ...asked, pane: pane("term-b"), terminal: undefined })).toBeNull();
  });
});
