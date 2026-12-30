import { describe, expect, it } from "bun:test";
import { does, type Doing } from "./agent-does.ts";
import { ELEMENT_REFUSALS, PAGE_REFUSALS } from "../../../../packages/protocol/browser-panel.ts";
import type { PageDialog } from "../../../../packages/protocol/browser-control.ts";
import { DialogOpen } from "./page-dialogs.ts";
import { isNamed, pressed } from "./page-input.ts";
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
    // nothing here comes later
    comesMs: 0,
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

  it("waits for a list that is not there yet, or cannot be used yet, and chooses once", async () => {
    for (const error of ["not_found", "hidden", "covered", "disabled"]) {
      let looks = 0;
      const { its, asked } = chooses(lets({ name: "Country" }), { comesMs: 2_000 }, undefined, undefined, () => ++looks < 3 ? { error } : { name: "Country", facts: {} });
      expect(await does({ kind: "select", selector: "#country", ...OPTION }, its)).toMatchObject({ kind: "done" });
      expect([error, looks, asked.filter((one) => (one as string[])[0] === "select").length]).toEqual([error, 3, 1]);
    }
    // a ref that has gone comes back by no wait, nor does what is no list become one
    for (const [error, target] of [["not_found", { ref: "@e1" }], ["not_select", { selector: "#country" }]] as const) {
      let looks = 0;
      const { its } = chooses(lets({}), { comesMs: 2_000 }, undefined, undefined, () => { looks += 1; return { error }; });
      await expect(does({ kind: "select", ...target, ...OPTION }, its)).rejects.toMatchObject({ message: ELEMENT_REFUSALS[error] });
      expect(looks).toBe(1);
    }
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

describe("text that replaces what a field has", () => {
  const FOUND = { x: 40, y: 60, facts: { name: "Go" } }, FACTS = { facts: { name: "Go" } };
  /** A page that says so at each step. */
  const replaces = (says: { looks?: unknown; marks?: unknown; took?: unknown } = {}, more: Partial<ReturnType<typeof driverPage>["page"]> = {}) => {
    const sent: string[] = [];
    const page = fakePage("https://example.test/", (line) => sent.push(line), {
      evaluateInWorld: async (script) => {
        const { script: name, given } = script.called;
        if (name === "find-ref") return { x: 40, y: 60, name: "Go", facts: { name: "Go" } };
        if (name !== "replace-field") throw new Error(`unexpected script ${name}`);
        const step = given[5] as "looks" | "marks" | "took", said = { looks: given[0] ?? given[1] ? FOUND : FACTS, marks: FACTS, took: FACTS, ...says }[step];
        sent.push(step);
        if (said instanceof Error) throw said;
        return said;
      }, ...more,
    });
    return { page, sent };
  };
  const named = { kind: "type", ref: "@e1", snapshot_id: "snap-1", clear: true, submit: true } as const;

  it("goes there at once when all of that is marked, and is sent when the page took it; without clear nobody is asked", async () => {
    const { page, sent } = replaces();
    await does({ ...named, text: "a".repeat(80) }, doing(page));
    expect(sent.splice(0)).toEqual(["looks", "click 40,60", "marks", `type ${"a".repeat(80)}`, "took", "press Enter"]);
    await does({ kind: "type", selector: "#a", text: "hello", clear: true }, doing(page));
    expect(sent.splice(0)).toEqual(["looks", "click 40,60", "marks", "type hello", "took"]);
    await does({ kind: "type", text: "hello", clear: true }, doing(page));
    expect(sent.splice(0)).toEqual(["looks", "marks", "type hello", "took"]);
    await does({ ...named, text: "hello", clear: false }, doing(page));
    expect(sent).toEqual(["click 40,60", "type hello", "press Enter"]);
  });

  it("is not typed, nor sent, where that cannot be: not even a click goes to what is no such field", async () => {
    const looks = ["looks"], marks = ["looks", "click 40,60", "marks"], took = [...marks, `type ${"a".repeat(80)}`, "took"];
    for (const [says, why, went] of [
      [{ looks: { error: "unsupported" } }, /no text field/, looks], [{ looks: { error: "frame" } }, /is a frame/, looks], [{ looks: { error: "nested" } }, /other editors or fields/, looks],
      [{ looks: { error: "stale" } }, /reference is stale/, looks], [{ looks: { error: "not_found" } }, /reference is stale/, looks], [{ looks: { error: "hidden" } }, /is not shown/, looks], [{ looks: { error: "covered" } }, /lies over that/, looks],
      [{ marks: { error: "elsewhere" } }, /does not have the keyboard/, marks], [{ marks: { error: "unmarked" } }, /did not let all/, marks], [{ marks: { error: "readonly" } }, /only be read/, marks],
      [{ took: { error: "untaken" } }, /did not take the text/, took], [{ took: { error: "cut" } }, /only the beginning/, took],
    ] as const) {
      const { page, sent } = replaces(says), told: unknown[] = [], its = doing(page);
      await expect(does({ ...named, text: "a".repeat(80) }, { ...its, act: { ...its.act, knows: (facts) => { told.push(facts); } } })).rejects.toThrow(why);
      expect(sent).toEqual([...went]);
      if (went.length > 1) expect(told.at(-1)).toMatchObject({ chars: 0 });
    }
  });

  it("is not sent where the keyboard is elsewhere by then, and else that is no matter", async () => {
    const left = { took: { facts: {}, left: true } }, sends = replaces(left), types = replaces(left);
    await expect(does({ ...named, text: "hello" }, doing(sends.page))).rejects.toThrow("Enter was not pressed");
    expect(sends.sent.at(-1)).toBe("took");
    expect(await does({ ...named, text: "hello", submit: false }, doing(types.page))).toMatchObject({ kind: "done" });
  });

  it("is not sent to another page that has come as the text was taken", async () => {
    let at = "document-1";
    const { page, sent } = replaces({}, { document: () => at }), asks = page.evaluateInWorld!;
    page.evaluateInWorld = async (script) => { const said = await asks(script); if (sent.at(-1) === "took") at = "document-2"; return said; };
    await expect(does({ ...named, text: "hello" }, doing(page))).rejects.toThrow("Enter was not pressed");
    expect(sent.at(-1)).toBe("took");
  });

  it("is told of by how long it is only once it is known what the field is after the click", async () => {
    const { page } = replaces({ marks: { facts: { secret: true } } }), told: { chars?: number | undefined; secret?: unknown }[] = [], its = doing(page);
    await does({ ...named, text: "123456" }, { ...its, act: { ...its.act, knows: (facts) => { told.push(facts); } } });
    expect(told[0]).not.toHaveProperty("chars");
    expect(told.find(({ chars }) => chars !== undefined)).toMatchObject({ secret: true });
  });

  it("is not typed in the page that the click has led to, nor sent in one that the text has", async () => {
    for (const [on, why, went] of [["click", "does not have the keyboard", ["looks"]], ["type", "did not take the text", ["looks", "marks"]]] as const) {
      let at = "document-1";
      const { page, sent } = replaces({}, { document: () => at, input: async ([call]) => { if ((call![0] === "Input.insertText") === (on === "type")) at = "document-2"; } });
      await expect(does({ ...named, text: "hello" }, doing(page))).rejects.toThrow(why);
      expect(sent).toEqual([...went]);
    }
  });

  it("is not typed once a dialog has opened, or the page is a person's", async () => {
    const dialog = { id: "1", kind: "alert", from: "example.test", says: "Really?" } as const, went = { marks: ["looks", "click 40,60", "marks"], took: ["looks", "click 40,60", "marks", `type ${"a".repeat(80)}`, "took"] };
    for (const step of ["marks", "took"] as const) {
      let open = false;
      const { page, sent } = replaces({}, { dialog: () => open ? dialog : undefined }), asks = page.evaluateInWorld!;
      page.evaluateInWorld = async (script) => { const said = await asks(script); if (sent.at(-1) === step) { open = true; throw new DialogOpen(); } return said; };
      expect(await does({ ...named, text: "a".repeat(80) }, doing(page))).toMatchObject({ kind: "done", dialog });
      expect(sent).toEqual(went[step]);
      const other = replaces();
      await expect(does({ ...named, text: "a".repeat(80) }, { ...doing(other.page), turn: () => { if (other.sent.includes(step)) throw new Error("taken over"); return other.page; } })).rejects.toThrow("taken over");
      expect(other.sent).toEqual(went[step]);
    }
  });

  it("asks of the very field that it looked at before the click, and has a person's input wait for what it marks", async () => {
    const ids: unknown[] = [], waits: Promise<void>[] = [], { page } = replaces(), asks = page.evaluateInWorld!;
    page.evaluateInWorld = async (script, may) => { may!(); ids.push(script.called.given[4]); return asks(script); };
    const its = doing(page);
    for (let time = 0; time < 2; time += 1) await does({ ...named, text: "hello", submit: false }, { ...its, sends: (sent) => { waits.push(sent); } });
    expect([new Set(ids.slice(0, 3)).size, new Set(ids.slice(3)).size, new Set(ids).size]).toEqual([1, 1, 2]);
    // each time its three steps, the click and the text
    expect(waits).toHaveLength(10);
    await Promise.all(waits);
  });

  it("goes to the node that a ref of the accessibility tree names, and to no field that this ref named in a read before", async () => {
    const kept: unknown[] = [], refs: unknown[] = [], { page, sent } = replaces(), asks = page.evaluateInWorld!;
    let document = "document-1";
    Object.assign(page, {
      document: () => document, accessibility: async () => ({ snapshot: "@e1 textbox", cut: false, nodesByRef: [82] }),
      onNode: async (node, script, may) => { may(); kept.push([node, script.called.script, script.called.given[0]]); return null; },
    } satisfies Partial<typeof page>);
    page.evaluateInWorld = async (script, given) => { if (script.called.script === "replace-field") refs.push(script.called.given.slice(0, 2), script.called.given[4]); return asks(script, given); };
    const read = await does({ kind: "read", accessibility: true }, doing(page));
    if (read.kind !== "read") throw new Error("no tree");
    const its = { ...named, snapshot_id: read.page.snapshot_id!, submit: false };
    await does({ ...its, text: "hello" }, doing(page));
    expect(sent.splice(0)).toEqual(["looks", "click 40,60", "marks", "type hello", "took"]);
    expect(refs.slice(0, 2)).toEqual([[null, "@tree"], (kept[0] as unknown[])[2]]);
    expect(kept).toEqual([[82, "keep-field", expect.any(String)]]);
    // of another read, of none in it, and of a page that has gone
    for (const other of [{ ...its, snapshot_id: "snap-1" }, { ...its, ref: "@e2" }]) await expect(does({ ...other, text: "hello" }, doing(page))).rejects.toThrow("stale");
    document = "document-2";
    await expect(does({ ...its, text: "hello" }, doing(page))).rejects.toThrow("stale");
    expect([sent, kept.length]).toEqual([[], 1]);
  });

  it("is not typed where another page has come as the marks were made", async () => {
    let at = "document-1";
    const { page, sent } = replaces({}, { document: () => at }), asks = page.evaluateInWorld!;
    page.evaluateInWorld = async (script) => { const said = await asks(script); if (sent.at(-1) === "marks") at = "document-2"; return said; };
    await expect(does({ ...named, text: "hello" }, doing(page))).rejects.toThrow("does not have the keyboard");
    expect(sent).toEqual(["looks", "click 40,60", "marks"]);
  });

  it("is not even clicked where another page has come as the first look answered", async () => {
    let at = "document-1";
    const { page, sent } = replaces({}, { document: () => at }), asks = page.evaluateInWorld!;
    page.evaluateInWorld = async (script) => { const said = await asks(script); at = "document-2"; return said; };
    await expect(does({ ...named, text: "hello" }, doing(page))).rejects.toThrow("stale");
    expect(sent).toEqual(["looks"]);
  });

  it("says of a person's own browser whose extension knows nothing of it that this is to be updated, before the click", async () => {
    const { page, sent } = replaces({ looks: new Error("Runtime.evaluate is not for the person's own Chrome with that") });
    await expect(does({ ...named, text: "hello" }, { ...doing(page), own: true })).rejects.toThrow("too old for clear");
    expect(sent).toEqual(["looks"]);
  });
});

describe("what comes a moment later", () => {
  const AT = { x: 40, y: 60, name: "Go", facts: { name: "Go" } };
  /** A page that finds that, one after the other, and the last one from then on. */
  const finds = (...said: unknown[]) => {
    const sent: string[] = [];
    let looks = 0;
    const page = fakePage("https://example.test/", (line) => sent.push(line), { evaluateInWorld: async (script) => {
      if (!/^find/.test(script.called.script)) throw new Error("not known here");
      return said[Math.min(looks++, said.length - 1)];
    } });
    return { page, sent, looks: () => looks };
  };
  const soon = (page: ReturnType<typeof driverPage>["page"], comesMs = 2_000): Doing => ({ ...doing(page), comesMs });

  it("is pressed once it is there, can be seen, is free and is of use, and only once", async () => {
    for (const before of [{ error: "not_found" }, { error: "hidden" }, { error: "covered" }, { ...AT, disabled: true }]) {
      const { page, sent } = finds(before, before, AT);
      expect(await does({ kind: "click", selector: "#go" }, soon(page))).toMatchObject({ kind: "done" });
      expect([before, sent]).toEqual([before, ["click 40,60"]]);
    }
  });

  it("is pointed at though it is disabled, which often says why", async () => {
    const { page, sent, looks } = finds({ ...AT, disabled: true });
    expect(await does({ kind: "hover", selector: "#go" }, soon(page))).toMatchObject({ kind: "done" });
    expect([sent, looks()]).toEqual([[], 1]);
  });

  it("is given up with the reason once it has had its time, and at once where that ref has gone", async () => {
    for (const [last, why] of [[{ error: "not_found" }, ELEMENT_REFUSALS.not_found], [{ error: "hidden" }, PAGE_REFUSALS.hidden], [{ error: "covered" }, PAGE_REFUSALS.covered], [{ ...AT, disabled: true }, PAGE_REFUSALS.disabled]] as const) {
      const { page, sent, looks } = finds(last);
      await expect(does({ kind: "click", selector: "#go" }, soon(page, 150))).rejects.toMatchObject({ message: why });
      expect([looks() > 1, sent]).toEqual([true, []]);
    }
    for (const error of ["stale", "not_found"]) {
      const { page, looks } = finds({ error });
      await expect(does({ kind: "click", ref: "@e1" }, soon(page))).rejects.toMatchObject({ message: ELEMENT_REFUSALS.stale });
      expect(looks()).toBe(1);
    }
  });

  it("is waited for no longer than the agent has the page", async () => {
    const { page, sent } = finds({ error: "hidden" }), stop = new AbortController(), ends = does({ kind: "click", selector: "#go" }, { ...soon(page), signal: stop.signal });
    setTimeout(() => { stop.abort(); }, 30);
    await expect(ends).rejects.toThrow("no more");
    expect(sent).toEqual([]);
  });

  it("is words, an element or an address, or that one of these is gone", async () => {
    let looks = 0, url = "https://example.test/cart";
    const asked: unknown[] = [], page = fakePage("", () => undefined, { url: () => url, evaluateInWorld: async (script) => { asked.push(script.called); looks += 1; if (looks === 1) throw new Error("Cannot find context with specified id"); return { has: looks > 2, frames: 0 }; } });
    expect(await does({ kind: "wait", for: { text: "Paid" }, ms: 2_000 }, doing(page))).toMatchObject({ kind: "done" });
    expect([looks, asked[0]]).toEqual([3, { script: "has", given: [{ text: "Paid" }] }]);
    setTimeout(() => { url = "https://example.test/done"; }, 30);
    await does({ kind: "wait", for: { url: "/done" }, ms: 2_000 }, doing(page));
    await does({ kind: "wait", for: { url: "/cart" }, gone: true, ms: 0 }, doing(page));
    await expect(does({ kind: "wait", for: { url: "/cart" }, ms: 0 }, doing(page))).rejects.toMatchObject({ message: PAGE_REFUSALS.not_there });
    await expect(does({ kind: "wait", for: { selector: "p" }, gone: true, ms: 0 }, doing(page))).rejects.toMatchObject({ message: PAGE_REFUSALS.not_gone });
  });

  it("is the page that an action leads to: it is said how far that is, and who asks there whether somebody is a person", async () => {
    let document = "document-1", loading = false, landed = false;
    const said = { kind: "reCAPTCHA" }, page = fakePage("https://example.test/", () => undefined, {
      document: () => document, way: () => ({ loading, back: false, forward: false }),
      follows: () => async () => { document = "document-2"; loading = landed = true; return false; },
      evaluateInWorld: async (script) => script.called.script === "captcha" ? landed ? said.kind : null : AT,
    });
    expect(await does({ kind: "click", selector: "#go" }, doing(page))).toMatchObject({ kind: "done", loading: true, captcha: "reCAPTCHA" });
    loading = false;
    // where it leads nowhere nobody asks for that once more
    page.follows = () => async () => false;
    expect(await does({ kind: "click", selector: "#go" }, doing(page))).toEqual({ kind: "done", url: "https://example.test/", title: "App" });
  });
});

describe("a page with frames", () => {
  const ONE = { frameId: "one", on: "session-1", around: undefined, nth: 0 }, DEEP = { frameId: "deep", on: "session-1", around: ONE, nth: 0 };
  const part = (url: string, text: string, names: string[], first: number, frames = 0) => ({ url, title: "Shop", text, cut: false, frames, elements: names.map((name, at) => ({ ref: `@e${first + at + 1}`, tag: "button", name, selector: `#${name}` })), ...url === "about:blank" && { captcha: "reCAPTCHA" }, snapshot: names.map((name, at) => `@e${first + at + 1} button "${name}"`).join("\n"), facts: {} });
  /** What each frame is asked, by its name. */
  const framed = (more: Partial<ReturnType<typeof driverPage>["page"]> = {}) => {
    const sent: string[] = [], asked: unknown[] = [];
    const page = fakePage("https://shop.test/", (line) => sent.push(line), {
      framed: async (around, nth) => nth > 1 ? undefined : around === undefined ? nth === 0 ? ONE : undefined : DEEP,
      evaluateInWorld: async (script, _may, _acts, frame) => {
        const { script: name, given: [first] } = script.called, at = frame?.frameId ?? "page";
        asked.push([name, at]);
        if (name === "read-refs") return at === "page" ? part("https://shop.test/", "Cart", ["Plain"], 0, 2) : at === "one" ? part("https://pay.test/form", "Card", ["Pay"], (first as { first: number }).first, 1) : part("about:blank", "", ["Help"], (first as { first: number }).first);
        if (name === "frame-point") return { x: (script.called.given[1] as number) + 100, y: (script.called.given[2] as number) + 10 };
        if (name === "find-ref" || (name === "find" && at === "one")) return { x: 5, y: 6, facts: { name: "Pay", box: { x: 0, y: 0, width: 1, height: 1 } } };
        if (name === "find") return { error: "not_found" };
        throw new Error("not known here");
      }, ...more,
    });
    return { page, sent, asked };
  };

  it("is read with them, each under its site, and its refs go on from one to the next", async () => {
    const { page } = framed(), read = await does({ kind: "read" }, doing(page));
    expect(read).toMatchObject({ kind: "read", page: {
      text: "Cart\n\n--- frame pay.test ---\nCard", snapshot: `@e1 button "Plain"\nframe pay.test\n  @e2 button "Pay"\nframe about:blank\n  @e3 button "Help"`,
      elements: [{ ref: "@e1", selector: "#Plain" }, { ref: "@e2", frame: "pay.test" }, { ref: "@e3", frame: "about:blank" }], captcha: "reCAPTCHA",
    } });
    // a selector would name something of the page itself
    expect(JSON.stringify(read)).not.toMatch(/#Pay|#Help/);
    expect(JSON.stringify(read)).not.toMatch(/frames|facts/);
  });

  it("is clicked where that stands on the page, however deep it is", async () => {
    const { page, sent, asked } = framed();
    await does({ kind: "read" }, doing(page));
    asked.length = 0;
    for (const target of [{ ref: "@e1" }, { ref: "@e2" }, { ref: "@e3" }, { selector: "#pay" }]) await does({ kind: "click", ...target }, doing(page));
    expect(sent).toEqual(["click 5,6", "click 105,16", "click 205,26", "click 105,16"]);
    expect(asked.filter((one) => (one as string[])[0] !== "find")).toEqual([["find-ref", "page"], ["find-ref", "one"], ["frame-point", "page"], ["find-ref", "deep"], ["frame-point", "one"], ["frame-point", "page"], ["frame-point", "page"]]);
  });

  it("is not clicked where something lies over the frame, and is left out of a read where it has gone", async () => {
    const { page, sent } = framed(), asks = page.evaluateInWorld!;
    await does({ kind: "read" }, doing(page));
    page.evaluateInWorld = async (script, ...more) => script.called.script === "frame-point" ? { error: "covered" } : asks(script, ...more);
    await expect(does({ kind: "click", ref: "@e2" }, doing(page))).rejects.toMatchObject({ message: PAGE_REFUSALS.covered });
    expect(sent).toEqual([]);
    page.framed = async () => { throw new Error("No frame for given id found"); };
    expect(await does({ kind: "read" }, doing(page))).toMatchObject({ page: { snapshot: `@e1 button "Plain"` } });
  });

  it("is written in, and chosen from, once nothing lies over the frame any more", async () => {
    const FIELD = { facts: { name: "Card" } };
    for (const action of [{ kind: "type", ref: "@e2", text: "42", clear: true }, { kind: "select", ref: "@e2", value: "kr" }] as const) {
      let points = 0;
      const { page } = framed(), asks = page.evaluateInWorld!, did: string[] = [];
      await does({ kind: "read" }, doing(page));
      page.evaluateInWorld = async (script, ...more) => {
        const { script: name } = script.called;
        if (name === "frame-point") return ++points < 3 ? { error: "covered" } : asks(script, ...more);
        if (name === "find-list") return { name: "Country", facts: {}, x: 5, y: 6 };
        if (/^(?:select|kept|replace-field|to-end)$/.test(name)) { did.push(name); return name === "kept" ? true : name === "replace-field" && did.length === points ? { x: 5, y: 6, ...FIELD } : FIELD; }
        return asks(script, ...more);
      };
      expect(await does(action, { ...doing(page), comesMs: 2_000 })).toMatchObject({ kind: "done" });
      points = 0;
      page.evaluateInWorld = async (script, ...more) => script.called.script === "frame-point" ? { error: "covered" } : script.called.script === "find-list" ? { name: "Country", facts: {}, x: 5, y: 6 } : script.called.script === "replace-field" ? { x: 5, y: 6, ...FIELD } : asks(script, ...more);
      await expect(does(action, doing(page))).rejects.toMatchObject({ message: action.kind === "select" ? ELEMENT_REFUSALS.covered : PAGE_REFUSALS.covered });
    }
  });

  it("has what somebody waits for in any of them, read or not, and is not gone while one of them cannot say so", async () => {
    let fails = 1;
    const has = (at: string) => ({ has: at === "deep", frames: at === "page" || at === "one" ? 1 : 0 });
    const { page } = framed({ evaluateInWorld: async (_script, _may, _acts, frame) => {
      const at = frame?.frameId ?? "page";
      if (at === "deep" && fails-- > 0) throw new Error("Execution context was destroyed.");
      return has(at);
    } });
    expect(await does({ kind: "wait", for: { text: "Ready" }, ms: 0 }, doing(page))).toMatchObject({ kind: "done" });
    fails = 1;
    await expect(does({ kind: "wait", for: { text: "Ready" }, gone: true, ms: 0 }, doing(page))).rejects.toMatchObject({ message: PAGE_REFUSALS.not_gone });
    // one that has gone for good keeps nobody waiting
    page.framed = async () => undefined;
    expect(await does({ kind: "wait", for: { text: "Ready" }, gone: true, ms: 0 }, doing(page))).toMatchObject({ kind: "done" });
  });
});

describe("a list that is gathered", () => {
  /** A list of so many that gets five more each time it is scrolled to its end, up to `all`. */
  const list = (all: number, { hears = true } = {}) => {
    let there = 5, top = 0;
    const scrolls: string[] = [], grows = (): void => { top += 100; there = Math.min(all, there + 5); };
    const page = fakePage("https://example.test/", (line) => { if (line.startsWith("scroll")) { scrolls.push("wheel"); if (hears) grows(); } }, { evaluateInWorld: async (script) => {
      const [{ most, pushes }] = script.called.given as [{ most: number; pushes: boolean }];
      if (pushes) { scrolls.push("push"); grows(); }
      return { rows: Array.from({ length: Math.min(most, there) }, (_, n) => ({ text: `${n}`, link: null })), x: 1, y: 2, by: 100, top, left: there < all ? 200 : 0, says: `${there}` };
    } });
    return { page, scrolls };
  };

  it("has each of its items once, as many as are wanted, or all that come", async () => {
    const some = list(100), few = list(12);
    expect(await does({ kind: "collect", items: "li", limit: 13 }, doing(some.page))).toMatchObject({ kind: "collected", scrolls: 2, end: false, rows: { length: 13 } });
    expect(await does({ kind: "collect", items: "li", scrolls: 1 }, doing(some.page))).toMatchObject({ scrolls: 1, end: false });
    const all = await does({ kind: "collect", items: "li", scrolls: 2 }, doing(few.page));
    expect(all).toMatchObject({ rows: { length: 12 }, scrolls: 2 });
    expect(await does({ kind: "collect", items: "li", scrolls: 0 }, doing(list(100).page))).toMatchObject({ rows: { length: 5 }, scrolls: 0, end: false });
  });

  it("is scrolled by the page itself where that hears no wheel", async () => {
    const { page, scrolls } = list(100, { hears: false });
    expect(await does({ kind: "collect", items: "li", limit: 12 }, doing(page))).toMatchObject({ rows: { length: 12 } });
    expect(scrolls).toEqual(["wheel", "push", "push"]);
  });

  it("fails where there is none, or the page cannot read what it is asked", async () => {
    for (const [said, why] of [[{ rows: [], says: "" }, ELEMENT_REFUSALS.not_found], [{ error: "selector" }, PAGE_REFUSALS.selector], [{ error: "field" }, PAGE_REFUSALS.field]] as const) {
      const page = fakePage("", () => undefined, { evaluateInWorld: async () => said });
      await expect(does({ kind: "collect", items: "li" }, doing(page))).rejects.toMatchObject({ message: why });
    }
  });
});

it("holds other keys while it presses one, by the name that a Mac has for them there", () => {
  const keys = (given: string, mac = false) => pressed(given, mac).map(([, { type, key, code, modifiers, text, commands }]) => [type, key, code, modifiers, text, commands]);
  expect(keys("Shift+Tab")).toEqual([["rawKeyDown", "Tab", "Tab", 8, undefined, undefined], ["keyUp", "Tab", "Tab", 8, undefined, undefined]]);
  expect(keys("ControlOrMeta+a")[0]).toEqual(["rawKeyDown", "a", "KeyA", 2, undefined, undefined]);
  expect(keys("ControlOrMeta+a", true)[0]).toEqual(["rawKeyDown", "a", "KeyA", 4, undefined, ["selectAll"]]);
  expect(keys("Shift+b")[0]).toEqual(["keyDown", "B", "KeyB", 8, "B", undefined]);
  // one that is pressed by itself goes as before
  expect(pressed("a")).toEqual([["Input.dispatchKeyEvent", { type: "keyDown", key: "a", text: "a", unmodifiedText: "a" }], ["Input.dispatchKeyEvent", { type: "keyUp", key: "a" }]]);
  expect([isNamed("a"), isNamed("Shift+a"), isNamed("Control+a"), isNamed("Enter")]).toEqual([false, false, true, true]);
});
