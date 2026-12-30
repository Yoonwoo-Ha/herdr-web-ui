import { describe, expect, it } from "bun:test";
import { does, type Doing } from "./agent-does.ts";
import { fakePage } from "./page-wire.test-helpers.ts";

function driverPage() {
  const sent: string[] = [], scripts: string[] = [];
  const page = fakePage("https://example.test/", (line) => sent.push(line), {
    evaluateInWorld: async (script) => {
      scripts.push(script.called.script);
      if (script.called.script === "read-refs") return { url: "https://example.test/", title: "Example", text: "Go", cut: false, elements: [{ selector: "#go", ref: "@e1", tag: "button", name: "Go" }], snapshot: "@e1 button \"Go\"", snapshot_id: "snap-1", document_id: "document-1" };
      if (script.called.script === "find-ref") return { x: 40, y: 60, name: "Go", facts: { name: "Go" } };
      throw new Error(`unexpected script ${script.called.script}`);
    },
  });
  return { page, sent, scripts };
}

function doing(page: ReturnType<typeof driverPage>["page"], did: (kind: string) => void = () => undefined): Doing {
  const signal = new AbortController().signal;
  return {
    turn: () => page,
    isIts: () => true,
    signal,
    act: { secret: false, at: 1, knows: () => undefined, ends: () => undefined },
    own: false,
    hands: async () => "",
    saw: () => ({ width: 1280, height: 800 }),
    seen: () => undefined,
    sends: () => undefined,
    did,
  };
}

describe("browser @ref actions", () => {
  it("reads a compact snapshot and uses a ref to click", async () => {
    const { page, sent, scripts } = driverPage();
    const read = await does({ kind: "read" }, doing(page));
    expect(read).toMatchObject({ kind: "read", page: { snapshot: "@e1 button \"Go\"", elements: [{ ref: "@e1" }] } });
    const clicked = await does({ kind: "click", ref: "@e1", snapshot_id: "snap-1" }, doing(page));
    expect(clicked).toMatchObject({ kind: "done", url: "https://example.test/" });
    expect(scripts).toEqual(["read-refs", "find-ref"]);
    expect(sent).toEqual(["click 40,60"]);
  });

  it("uses a ref to focus a field before typing", async () => {
    const { page, sent } = driverPage();
    await does({ kind: "type", ref: "@e1", snapshot_id: "snap-1", text: "hello", submit: true }, doing(page));
    expect(sent).toEqual(["click 40,60", "type hello", "press Enter"]);
  });
});
