import { describe, expect, it } from "bun:test";
import { does, type Doing } from "./agent-does.ts";
import { ELEMENT_REFUSALS } from "../../../../packages/protocol/browser-panel.ts";
import type { PageDialog } from "../../../../packages/protocol/browser-control.ts";
import { DialogOpen } from "./page-dialogs.ts";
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

describe("choosing an option of a list", () => {
  const OPTION = { value: "kr" }, DIALOG: PageDialog = { id: "1", kind: "confirm", from: "example.test", says: "Sure?" };
  /** What a page is asked, and what it answers. */
  function chooses(answers: (may: () => void) => unknown, given: Partial<Doing> = {}, dialog?: () => PageDialog | undefined, keeps: () => unknown = () => true, /** null: that is asked as the choice is */ finds: (() => unknown) | null = () => ({ name: "Country", facts: { name: "Country" } })) {
    const sent: string[] = [], asked: unknown[] = [], did: unknown[] = [], knows: unknown[] = [];
    const page = fakePage("https://example.test/", (line) => sent.push(line), {
      evaluateInWorld: async (script, may) => {
        if (script.called.script === "kept") return keeps();
        if (script.called.script === "find-list" && finds) { may!(); asked.push(["find-list", ...script.called.given]); return finds(); }
        asked.push([script.called.script, ...script.called.given]); return answers(may!);
      }, ...dialog && { dialog },
    });
    const its: Doing = { ...doing(page), did: (...what) => { did.push(what); }, act: { secret: false, at: 1, knows: (facts) => { knows.push(facts); }, ends: () => undefined }, ...given };
    return { its, sent, asked, did, knows };
  }
  const lets = (answer: unknown) => (may: () => void): unknown => { may(); return answer; };

  it("asks the page once, by a selector or a ref of this document, opens no menu and tells of the list and not of what was chosen", async () => {
    const { its, sent, asked, did, knows } = chooses(lets({ name: "Country", facts: { name: "Country" } }));
    expect(await does({ kind: "select", selector: "#country", ...OPTION }, its)).toMatchObject({ kind: "done", url: "https://example.test/" });
    await does({ kind: "select", ref: "@e1", snapshot_id: "snap-1", index: 2 }, its);
    await does({ kind: "select", ref: "@e1", label: "\uB300\uD55C\uBBFC\uAD6D" }, its);
    expect(asked.map((one) => JSON.stringify(one))).toEqual([["find-list", ["#country"]], ["select", OPTION], ["find-list", ["@e1", "snap-1", "document-1"]], ["select", { index: 2 }], ["find-list", ["@e1", "", "document-1"]], ["select", { label: "\uB300\uD55C\uBBFC\uAD6D" }]].map((one) => JSON.stringify(one)));
    expect([sent, did[0], did.length]).toEqual([[], ["select", { target: "Country" }], 3]);
    expect(knows[0]).toMatchObject({ name: "Country" });
    expect(JSON.stringify([did, knows])).not.toMatch(/kr|\uB300\uD55C\uBBFC\uAD6D/);
  });

  it("fails in the protocol's own words", async () => {
    for (const [error, why] of [["stale", "missing"], ["not_found", "missing"], ["hidden", "hidden"], ["covered", "covered"], ["not_select"], ["disabled"], ["no_option"], ["ambiguous"], ["option_disabled"], ["changed"]] as const) for (const finds of [undefined, null]) {
      const { its, did } = chooses(lets({ error }), {}, undefined, undefined, finds);
      await expect(does({ kind: "select", selector: "#country", ...OPTION }, its), error).rejects.toMatchObject({ message: ELEMENT_REFUSALS[error], why });
      expect(did).toEqual([]);
    }
  });

  it("fails where the page has not kept it, and not where that has gone elsewhere for it or somebody has the page by then", async () => {
    const goes = (keeps: () => unknown, given: Partial<Doing> = {}) => { const page = chooses(lets({ name: "Country" }), given, undefined, keeps); return { ...page, ends: does({ kind: "select", selector: "#country", ...OPTION }, page.its) }; };
    const back = goes(() => false);
    await expect(back.ends).rejects.toMatchObject({ message: ELEMENT_REFUSALS.kept });
    expect(back.did).toEqual([]);
    expect(await goes(() => { throw new Error("Execution context was destroyed."); }).ends).toMatchObject({ kind: "done" });
    const stop = new AbortController();
    await expect(goes(() => { stop.abort(); return new Promise(() => undefined); }, { signal: stop.signal }).ends).rejects.toThrow("no more");
  });

  it("tells whoever takes the page when it is through there, so that what they do comes after it", async () => {
    const answer = Promise.withResolvers<unknown>(), stop = new AbortController();
    let sent: Promise<void> | undefined, over = false;
    const { its, did } = chooses((may) => { may(); stop.abort(); return answer.promise; }, { signal: stop.signal, sends: (one) => { sent = one; over = false; void one.then(() => { over = sent === one; }); } });
    const ends = does({ kind: "select", selector: "#country", ...OPTION }, its);
    await expect(ends).rejects.toThrow("no more");
    expect([over, did]).toEqual([false, []]);
    answer.resolve({ name: "Country" });
    await sent;
    expect([over, did]).toEqual([true, []]);
  });

  it("chooses nothing once the person has the page, though it was on its way", async () => {
    let taken = false, chosen = false;
    const { its, did } = chooses((may) => { taken = true; may(); chosen = true; return {}; }), { turn } = its;
    await expect(does({ kind: "select", selector: "#country", ...OPTION }, { ...its, turn: () => { if (taken) throw new Error("paused"); return turn(); } })).rejects.toThrow("paused");
    expect([chosen, did]).toEqual([false, []]);
  });

  it("chooses nothing where a dialog opens as the list gets the keyboard, also once that is answered", async () => {
    let chosen = false;
    const { its, asked, did } = chooses(() => { chosen = true; return {}; }, {}, undefined, undefined, () => { throw new DialogOpen(); });
    await expect(does({ kind: "select", selector: "#country", ...OPTION }, its)).rejects.toBeInstanceOf(DialogOpen);
    expect([asked, chosen, did]).toEqual([[["find-list", ["#country"]]], false, []]);
  });

  it("answers with the dialog that the choice opened, and is refused by one that was open before", async () => {
    let open: PageDialog | undefined;
    const opens = chooses((may) => { may(); open = DIALOG; throw new DialogOpen(); }, {}, () => open);
    expect(await does({ kind: "select", selector: "#country", ...OPTION }, opens.its)).toMatchObject({ kind: "done", dialog: DIALOG });
    expect(opens.did).toEqual([["select", { target: "Country" }]]);
    await expect(does({ kind: "select", selector: "#country", ...OPTION }, opens.its)).rejects.toBeInstanceOf(DialogOpen);
    // it came by itself, before anything went to the page
    const before = chooses(() => { throw new DialogOpen(); });
    await expect(does({ kind: "select", selector: "#country", ...OPTION }, before.its)).rejects.toBeInstanceOf(DialogOpen);
    expect([opens.asked.length, before.did]).toEqual([2, []]);
  });

  it("says that the extension in the person's own browser is too old, where that does not know how", async () => {
    const refuses = lets(null), fails = (may: () => void): unknown => { refuses(may); throw new Error("Runtime.evaluate is not for the person's own Chrome with that"); };
    await expect(does({ kind: "select", selector: "#country", ...OPTION }, chooses(fails, { own: true }).its)).rejects.toMatchObject({ message: ELEMENT_REFUSALS.extension });
    await expect(does({ kind: "select", selector: "#country", ...OPTION }, chooses(fails).its)).rejects.toThrow("is not for");
  });
});

it("keeps AX node identities local, moves without a press, and rejects stale refs before selecting", async () => {
  const effects: unknown[] = [];
  let document = "first";
  const page = fakePage("https://example.test", () => undefined, {
    document: () => document,
    accessibility: async () => ({ snapshot: "@e1 combobox", cut: false, nodesByRef: [82] }),
    onNode: async (node, script, may) => { may(); effects.push([node, script.called.script]); return { x: 5, y: 9, name: "Choice" }; },
    evaluateInWorld: async (script) => { effects.push([script.called.script, ...script.called.given]); return script.called.script === "kept" ? true : {}; },
    input: async (calls) => { effects.push(...calls); },
  });
  const read = await does({ kind: "read", accessibility: true }, doing(page));
  if (read.kind !== "read") throw new Error("no tree");
  expect(JSON.stringify(read)).not.toContain("nodesByRef");
  const target = { ref: "@e1", snapshot_id: read.page.snapshot_id! };
  await does({ kind: "hover", ...target }, doing(page));
  await does({ kind: "select", ...target, value: "kr" }, doing(page));
  await expect(does({ kind: "select", ...target, index: 1 }, doing(page))).rejects.toMatchObject({ message: ELEMENT_REFUSALS.no_index });
  document = "second";
  await expect(does({ kind: "select", ...target, value: "no" }, doing(page))).rejects.toThrow("stale");
  await does({ kind: "read", accessibility: true }, doing(page));
  await expect(does({ kind: "click", ...target }, doing(page))).rejects.toThrow("stale");
  expect(effects).toEqual([[82, "ax-element"], ["Input.dispatchMouseEvent", { type: "mouseMoved", x: 5, y: 9 }], [82, "find-list-node"], ["select", { value: "kr" }], ["kept"]]);
});

it("drops AX pointer actions if the document changes as Chrome returns the coordinates", async () => {
  for (const kind of ["hover", "click"] as const) {
    let document = "old", sent = false;
    const page = fakePage("https://example.test", () => undefined, {
      document: () => document,
      accessibility: async () => ({ snapshot: "@e1 button", cut: false, nodesByRef: [42] }),
      onNode: async (_node, _script, check) => { check(); document = "new"; return { x: 30, y: 50, name: "Open" }; },
      input: async () => { sent = true; },
    });
    await does({ kind: "read", accessibility: true }, doing(page));
    await expect(does({ kind, ref: "@e1" }, doing(page))).rejects.toThrow("stale");
    expect(sent).toBe(false);
  }
});
