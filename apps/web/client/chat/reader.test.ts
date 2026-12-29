import { expect, it, setSystemTime } from "bun:test";
import type { Entry } from "../../../../packages/wire/v1.ts";
import { ChatReader, type ChatView, keptView, met } from "./reader.ts";
import { rowsOf, steady } from "./rows.ts";

it("joins the part that stood apart to the rest only where nothing is left out in between", () => {
  const said = (...ids: string[]): Entry[] => ids.map((id) => ({ type: id.startsWith("n") ? "note" : "text", id, at: 1, text: id }) as Entry);
  const of = (there: Entry[], here: Entry[], { before = "50", after = "99" as string | null } = {}): string => {
    const { entries, apart, before: first } = met({ from: "record", conversation: "c", entries: here, before: before as string | null, after, apart: { entries: there, before: "10", end: "20", newer: [] } } satisfies ChatView);
    return `${apart ? `${apart.entries.map(({ id }) => id).join("")}|` : ""}${entries.map(({ id }) => id).join("")} ${first}`;
  };
  expect(of(said("a", "b"), said("x", "y"))).toBe("ab|xy 50");
  expect(of(said("a", "b"), said("b", "x"))).toBe("abx 10");
  expect(of(said("b"), said("a", "b", "x"))).toBe("abx 10");
  expect(of(said("a", "b"), said("x", "y"), { before: "20" })).toBe("abxy 10");
  // two helpers that said the same have one id
  expect(of(said("a", "n1", "b"), said("n1", "x"))).toBe("an1b|n1x 50");
  // the device kept only the end of it
  expect(of(said("a"), said("x"), { before: null as unknown as string, after: null })).toBe("a|x null");
});

it.each([true, false])("keeps an effort only for the same model when the footer is late (fresh: %s)", async (fresh) => {
  const fetched = globalThis.fetch, reader = new ChatReader("", "p", "h");
  const model = (id: string) => ({ id, name: "Large" });
  const read = async (runs: object): Promise<string | null | undefined> => {
    globalThis.fetch = (async () => Response.json({ from: "record", conversation: "c", fresh: !reader.view() || fresh, entries: [], before: null, after: "1", program: "one", helper: "h", runs })) as unknown as typeof fetch;
    await reader.read();
    return reader.view()?.runs?.effort;
  };
  try {
    expect(await read({ model: model("a/large"), effort: "low" })).toBe("low");
    expect(await read({ model: model("a/large") })).toBe("low");
    expect(await read({ model: model("b/large") })).toBeUndefined();
    expect(await read({ effort: "high" })).toBe("high");
    expect(await read({ model: model("a/large"), effort: "off" })).toBe("off");
  } finally { globalThis.fetch = fetched; }
});

it("keeps what stands before the newest page where the PC tells that anew, but for what was taken back, and says where nothing of it is known to be there", async () => {
  const fetched = globalThis.fetch, said = (from: number, to: number, more = ""): object[] => Array.from({ length: to - from }, (_, n) => ({ type: "text", id: `${from + n}${more}`, at: 1, text: "Words" }));
  const answers: object[] = [], tells = (entries: object[], fresh: boolean, before: string | null, program = "one"): void => { answers.push({ from: "record", conversation: "c", fresh, entries, before, after: "end", program, helper: "h" }); };
  globalThis.fetch = (async () => Response.json(answers.shift())) as unknown as typeof fetch;
  try {
    const reader = new ChatReader("", "p", "h"), is = (): unknown => { const { entries, before, program, round } = reader.view()!; return [entries.length, entries.at(-1)!.id, before, program, round]; };
    tells(said(10, 90), true, "ten");
    await reader.read();
    expect(is()).toEqual([80, "89", "ten", "one", 1]);
    tells([...said(50, 70), ...said(70, 80, "b")], true, "fifty");
    await reader.read();
    expect(is()).toEqual([70, "79b", "ten", "one", 1]);
    expect(reader.view()!.gone?.get("89")).toBe("69");
    // the conversation goes on in another program
    tells(said(80, 200), false, null, "two");
    tells(said(160, 200), true, "hundred", "two");
    await reader.read();
    expect(is()).toEqual([190, "199", "ten", "two", 1]);
    tells(said(300, 340), true, "three hundred", "two");
    await reader.read();
    expect(is()).toEqual([40, "339", "three hundred", "two", 2]);
  } finally { globalThis.fetch = fetched; }
});

it("knows since when the PC has something that is not here: until a reading that began after that is answered, and through one that fails", async () => {
  const fetched = globalThis.fetch, asked: PromiseWithResolvers<Response>[] = [];
  globalThis.fetch = (() => { const answer = Promise.withResolvers<Response>(); asked.push(answer); return answer.promise; }) as unknown as typeof fetch;
  const gives = async (): Promise<void> => { while (asked.length === 0) await Promise.resolve(); asked.shift()!.resolve(Response.json({ from: "record", conversation: "c", fresh: false, entries: [], before: null, after: "1", helper: "h" })); };
  try {
    setSystemTime(1_000);
    const reader = new ChatReader("", "p", "h"), told: (number | null)[] = [];
    reader.subscribe(() => { if (told.at(-1) !== reader.owed()) told.push(reader.owed()); });
    const first = reader.news();
    while (asked.length === 0) await Promise.resolve();
    // what it tells now that reading may not have, and what it tells after that is not older
    setSystemTime(2_000);
    void reader.news();
    setSystemTime(3_000);
    const second = reader.news();
    expect(reader.owed()).toBe(1_000);
    await gives();
    await first;
    expect(reader.owed()).toBe(2_000);
    await gives();
    await second;
    expect(reader.owed()).toBeNull();
    // who only looks again was told of nothing
    const look = reader.read();
    expect(reader.owed()).toBeNull();
    await gives();
    await look;
    setSystemTime(4_000);
    const lost = reader.news();
    while (asked.length === 0) await Promise.resolve();
    setSystemTime(30_000);
    asked.shift()!.reject(new Error("The PC says nothing"));
    await lost;
    expect([reader.failed(), reader.owed()]).toEqual([true, 4_000]);
    const again = reader.read();
    await gives();
    await again;
    expect(told).toEqual([1_000, 2_000, null, 4_000, null]);
  } finally { setSystemTime(); globalThis.fetch = fetched; }
});

it("does not know what is new until it was read again, though what failed without its PC is no trouble any more", async () => {
  const fetched = globalThis.fetch;
  let isThere = false;
  globalThis.fetch = (async () => isThere ? Response.json({ from: "record", conversation: "c", fresh: true, entries: [], before: null, after: "1", helper: "h" }) : Promise.reject(new Error("The PC is gone"))) as unknown as typeof fetch;
  try {
    const reader = new ChatReader("", "p", "h"), is = (): unknown => ({ failed: reader.failed(), troubled: reader.troubled() });
    await reader.read();
    expect(is()).toEqual({ failed: true, troubled: true });
    reader.back();
    expect(is()).toEqual({ failed: true, troubled: false });
    await reader.read();
    expect(is()).toEqual({ failed: true, troubled: true });
    reader.back();
    isThere = true;
    await reader.read();
    expect(is()).toEqual({ failed: false, troubled: false });
  } finally { globalThis.fetch = fetched; }
});

it("tells at once that the agent makes the conversation shorter, also where the PC cannot tell what is new in it", async () => {
  const fetched = globalThis.fetch;
  let isThere = true;
  globalThis.fetch = (async () => isThere ? Response.json({ from: "record", conversation: "c", fresh: true, entries: [{ type: "user", id: "a", at: 1, text: "Go on", files: [] }], before: null, after: "1", helper: "h" }) : Promise.reject(new Error("The PC is gone"))) as unknown as typeof fetch;
  try {
    const reader = new ChatReader("", "p", "h");
    await reader.read();
    reader.hear({ conversation: "c", after: "a", text: "What it writes", compacts: undefined });
    isThere = false;
    reader.hear({ conversation: "c", after: "a", text: "", compacts: true });
    // what it wrote stays until the record has it
    const is = (): unknown => { const { writing, compacts } = reader.view()!; return [writing?.text, compacts]; };
    expect(is()).toEqual(["What it writes", true]);
    await reader.read();
    expect(is()).toEqual(["What it writes", true]);
  } finally { globalThis.fetch = fetched; }
});

it("is there at once as this page showed it last: all of it for who read further up, and its end for anybody else", async () => {
  const fetched = globalThis.fetch, all = Array.from({ length: 80 }, (_, n) => ({ type: "text", id: `${n}`, at: n, text: `${n}` })), asked: (string | null)[] = [];
  globalThis.fetch = (async (at: string) => {
    const after = new URL(at, "http://pc.test").searchParams.get("after");
    asked.push(after);
    return Response.json({ from: "record", conversation: "c", fresh: after === null, entries: after === null ? all : [], before: after === null ? "7" : null, after: "87" });
  }) as unknown as typeof fetch;
  try {
    const read = async (pane: string, helper?: string): Promise<void> => new ChatReader("", pane, helper).read(), of = (isLeft: boolean): ChatReader => new ChatReader("", "p", undefined, (conversation) => isLeft && conversation === "c");
    const is = (reader: ChatReader): unknown => { const view = reader.view(); return view && [view.entries.length, view.before, view.after]; };
    await read("p");
    const left = of(true);
    expect(is(left)).toEqual([80, "7", "87"]);
    await left.read();
    const ended = of(false);
    // so few that the newest page is read anew
    expect(is(ended)).toEqual([50, null, null]);
    await ended.read();
    expect(asked).toEqual([null, "87", null]);
    // what a helper says is none of the pane's, and those from longest ago are forgotten
    await read("other", "h");
    expect(is(new ChatReader("", "other"))).toBeNull();
    for (let n = 0; n < 62; n += 1) await read(`${n}`);
    expect(is(of(true))).toBeNull();
  } finally { globalThis.fetch = fetched; }
});

it("keeps taken-back entry mappings when cutting a chat to its end", async () => {
  const fetched = globalThis.fetch, said = (from: number, to: number, more = ""): object[] => Array.from({ length: to - from }, (_, n) => ({ type: "text", id: `${from + n}${more}`, at: from + n, text: "Words" }));
  const answers: object[] = [
    { from: "record", conversation: "c-gone", fresh: true, entries: said(0, 10), before: null, after: "9" },
    { from: "record", conversation: "c-gone", fresh: true, entries: [...said(0, 6), ...said(6, 7, "b")], before: null, after: "6b" },
  ];
  globalThis.fetch = (async () => Response.json(answers.shift())) as unknown as typeof fetch;
  try {
    const reader = new ChatReader("", "p-gone");
    await reader.read();
    await reader.read();
    expect(reader.view()!.gone?.get("9")).toBe("5");
    // returning at the end runs endOf(), which must keep `gone` so a message sent before the rewind still resolves
    expect(new ChatReader("", "p-gone").view()!.gone?.get("9")).toBe("5");
  } finally { globalThis.fetch = fetched; }
});

it("drops names of entries cut away when returning to the end of a long chat", async () => {
  const fetched = globalThis.fetch;
  const all = [
    { type: "user", id: "go", at: 1, text: "Check", files: [] },
    ...Array.from({ length: 60 }, (_, n) => ({ type: "tool", id: `t${n}`, at: n + 2, name: "Read", summary: `f${n}`, ok: true, detail: false })),
  ];
  globalThis.fetch = (async () => Response.json({ from: "record", conversation: "c-cut", fresh: true, entries: all, before: null, after: "t59" })) as unknown as typeof fetch;
  try {
    const first = new ChatReader("", "p-cut");
    await first.read();
    const ids = (reader: ChatReader): string[] => steady(rowsOf(reader.view()!.entries, [], { resting: false, thinking: false }), reader.names).map(({ id }) => id);
    expect(ids(first)).toEqual(["go", "t0"]);
    first.names.set("t55", "writing 1");
    // returning at the end cuts to the last 50 entries (t10..t59): t0 was cut away so its name is deleted, while t55 stays
    const returned = new ChatReader("", "p-cut");
    expect(returned.names.has("t0")).toBe(false);
    expect(returned.names.get("t55")).toBe("writing 1");
    expect(ids(returned)).toEqual(["t10"]);
    await returned.read();
    // once the full page arrives again, the stretch keeps the id ("t10") opened on the cut tail
    expect(ids(returned)).toEqual(["go", "t10"]);
  } finally { globalThis.fetch = fetched; }
});

it("records taken-back entries when a fresh page starts before the current view or after is null", async () => {
  const fetched = globalThis.fetch, said = (from: number, to: number, more = ""): object[] => Array.from({ length: to - from }, (_, n) => ({ type: "text", id: `${from + n}${more}`, at: from + n, text: "Words" }));
  const answers: object[] = [
    // initial view in the middle of a multi-MB chat
    { from: "record", conversation: "c-mb", fresh: true, entries: said(50, 90), before: "50", after: "90", helper: "h" },
    // rewind removes 70..89, so the fresh newest page now begins earlier (35) and still has a non-null before
    { from: "record", conversation: "c-mb", fresh: true, entries: [...said(35, 70), ...said(70, 76, "b")], before: "35", after: "76", helper: "h" },
    // completely disjoint page (even sharing a note id) shares no non-note entry: nothing recorded as gone
    { from: "record", conversation: "c-mb", fresh: true, entries: [{ type: "note", id: "n1", at: 1, text: "Same note" }, ...said(300, 340)], before: "300", after: "340", helper: "h" },
  ];
  globalThis.fetch = (async () => Response.json(answers.shift())) as unknown as typeof fetch;
  try {
    const reader = new ChatReader("", "p-mb", "h");
    await reader.read();
    await reader.read();
    expect(reader.view()!.before).toBe("35");
    expect(reader.view()!.gone?.get("89")).toBe("69");
    expect(reader.view()!.gone?.get("70")).toBe("69");
    // share only a note id across an otherwise disjoint page
    answers.unshift({ from: "record", conversation: "c-mb", fresh: true, entries: [{ type: "note", id: "n1", at: 1, text: "Same note" }, ...said(200, 210)], before: "200", after: "210", helper: "h" });
    await reader.read();
    expect(reader.view()!.gone).toBeUndefined();
    await reader.read();
    expect(reader.view()!.gone).toBeUndefined();
  } finally { globalThis.fetch = fetched; }

  // same when the current view was cut short (after === null) before the rewind page arrives
  const cutAnswers: object[] = [
    { from: "record", conversation: "c-cut-rewind", fresh: true, entries: said(20, 90), before: "20", after: "90" },
    { from: "record", conversation: "c-cut-rewind", fresh: true, entries: [...said(50, 70), ...said(70, 76, "b")], before: "50", after: "76" },
  ];
  globalThis.fetch = (async () => Response.json(cutAnswers.shift())) as unknown as typeof fetch;
  try {
    await new ChatReader("", "p-cut-rewind").read();
    // returning at the end cuts to 40..89 with after: null
    const cutReader = new ChatReader("", "p-cut-rewind");
    expect(cutReader.view()!.after).toBeNull();
    await cutReader.read();
    expect(cutReader.view()!.gone?.get("89")).toBe("69");
    // 40..49 stand before the first shared entry (50), so they were not taken back
    expect(cutReader.view()!.gone?.has("40")).toBe(false);
  } finally { globalThis.fetch = fetched; }
});

it("keeps a scrolled-up chat from a little above the reading place with its after cursor up to 2,000 entries", () => {
  const said = (n: number): Entry[] => Array.from({ length: n }, (_, i) => ({ type: "text", id: `e${i}`, at: i, text: `Line ${i}` }));
  const cuts = new Map<string, string>([["e50", "50"], ["e100", "100"], ["e150", "150"], ["e200", "200"]]);
  const view: ChatView = { from: "record", conversation: "c", entries: said(250), before: null, after: "250" };
  // reading at e180 -> a little above (160) snaps to page cut e150, keeping before: "150" and after: "250"
  const trimmed = keptView(view, "e180", cuts);
  expect([trimmed.entries.length, trimmed.entries[0]!.id, trimmed.entries.at(-1)!.id, trimmed.before, trimmed.after]).toEqual([100, "e150", "e249", "150", "250"]);
  // foot: and turn: row prefixes map to the same underlying entry
  expect(keptView(view, "foot:e180", cuts).entries[0]!.id).toBe("e150");
  expect(keptView(view, "turn:e180", cuts).entries[0]!.id).toBe("e150");
  // up to 2,000 entries from a little above the place to the end are kept with after intact
  const twoK: ChatView = { from: "record", conversation: "c", entries: said(2_000), before: null, after: "2000" };
  const keptTwoK = keptView(twoK, "e10", new Map());
  expect([keptTwoK.entries.length, keptTwoK.before, keptTwoK.after]).toEqual([2_000, null, "2000"]);
  // above 2,000 entries below the reading place falls back to the newest 50 with after: null
  const overTwoK: ChatView = { from: "record", conversation: "c", entries: said(2_001), before: null, after: "2001" };
  const fallback = keptView(overTwoK, "e10", new Map());
  expect([fallback.entries.length, fallback.entries[0]!.id, fallback.before, fallback.after]).toEqual([50, "e1951", null, null]);
  // even in a 2,500-entry view, reading closer to the end trims above the place and stays under 2,000 with valid cursors
  const bigCuts = new Map<string, string>([["e950", "950"]]);
  const big: ChatView = { from: "record", conversation: "c", entries: said(2_500), before: null, after: "2500" };
  const bigTrimmed = keptView(big, "e1000", bigCuts);
  expect([bigTrimmed.entries.length, bigTrimmed.entries[0]!.id, bigTrimmed.before, bigTrimmed.after]).toEqual([1_550, "e950", "950", "2500"]);
});

it("drops note cuts and conflicting page cursors so kept slices never skip earlier pages", async () => {
  const fetched = globalThis.fetch;
  const text = (from: number, to: number): Entry[] => Array.from({ length: to - from }, (_, i) => ({ type: "text", id: `e${from + i}`, at: from + i, text: `Line ${from + i}` }));
  const note: Entry = { type: "note", id: "task.a.1", at: 1, text: "Done" };
  const answers: object[] = [];
  const saved: ChatView[] = [];
  globalThis.fetch = (async () => Response.json(answers.shift())) as unknown as typeof fetch;
  try {
    // Case 1: newer page and older page both start with the same repeated task note id
    let left: string | undefined;
    const reader = new ChatReader("", "p-dup-note", undefined, () => left, async (_k, view) => { saved.push(view); return true; });
    answers.push(
      { from: "record", conversation: "c-dup1", fresh: true, entries: [note, ...text(201, 250)], before: "200", after: "250" },
      { from: "record", conversation: "c-dup1", fresh: false, entries: [note, ...text(101, 200)], before: "100", after: "200" },
    );
    await reader.read();
    left = "e225";
    saved.length = 0;
    await reader.older();
    expect(saved.length).toBe(1);
    // must not slice at `task.a.1` with before "100" (which would skip e101..e199)
    expect([saved[0]!.entries[0]!.id, saved[0]!.before]).toEqual(["e101", "100"]);

    // Case 2: older page starts with a note that already stood in the middle of the newer page
    left = undefined;
    const reader2 = new ChatReader("", "p-mid-note", undefined, () => left, async (_k, view) => { saved.push(view); return true; });
    answers.push(
      { from: "record", conversation: "c-dup2", fresh: true, entries: [...text(200, 225), note, ...text(226, 250)], before: "200", after: "250" },
      { from: "record", conversation: "c-dup2", fresh: false, entries: [note, ...text(101, 200)], before: "100", after: "200" },
    );
    await reader2.read();
    left = "e248";
    saved.length = 0;
    await reader2.older();
    expect(saved.length).toBe(1);
    // snaps to the valid non-note page start e200 ("200"), not the note cut ("100")
    expect([saved[0]!.entries[0]!.id, saved[0]!.before]).toEqual(["e200", "200"]);

    // Case 3: non-note id seen with two different before cursors is permanently poisoned
    left = undefined;
    const reader3 = new ChatReader("", "p-conflict-cut", undefined, () => left, async (_k, view) => { saved.push(view); return true; });
    answers.push(
      { from: "record", conversation: "c-dup3", fresh: true, entries: text(200, 250), before: "200", after: "250" },
      { from: "record", conversation: "c-dup3", fresh: false, entries: [text(200, 201)[0]!, ...text(101, 200)], before: "100", after: "200" },
      // a third page with the same conflicting id must not re-introduce a cut
      { from: "record", conversation: "c-dup3", fresh: false, entries: [text(200, 201)[0]!, ...text(50, 101)], before: "50", after: "101" },
    );
    await reader3.read();
    left = "e225";
    await reader3.older();
    saved.length = 0;
    await reader3.older();
    expect(saved.length).toBe(1);
    expect([saved[0]!.entries[0]!.id, saved[0]!.before]).toEqual(["e50", "50"]);
  } finally { globalThis.fetch = fetched; }
});

it("retries keeping a scrolled-up view when an earlier save was skipped or failed", async () => {
  const fetched = globalThis.fetch;
  const text = (from: number, to: number): Entry[] => Array.from({ length: to - from }, (_, i) => ({ type: "text", id: `e${from + i}`, at: from + i, text: `Line ${from + i}` }));
  const answers: object[] = [
    { from: "record", conversation: "c-retry", fresh: true, entries: text(0, 120), before: null, after: "120" },
    { from: "record", conversation: "c-retry", fresh: false, entries: text(120, 125), before: null, after: "125" },
  ];
  globalThis.fetch = (async () => Response.json(answers.shift())) as unknown as typeof fetch;
  let allow = true;
  let pending: PromiseWithResolvers<boolean> | null = null;
  const saved: ChatView[] = [];
  let left: string | undefined;
  const settled = (): Promise<void> => new Promise((done) => queueMicrotask(() => queueMicrotask(done)));
  try {
    const reader = new ChatReader("", "p-retry", undefined, () => left, async (_k, view) => {
      saved.push(view);
      if (pending) return pending.promise;
      return allow;
    });
    await reader.read();
    await settled();
    expect(saved.length).toBe(1);

    // scroll up while storage skips the save (e.g. isLate() returns true)
    left = "e20";
    allow = false;
    reader.keep();
    await settled();
    expect(saved.length).toBe(2);

    // storage recovers: keep(true) with the same row and entries must retry
    allow = true;
    reader.keep(true);
    await settled();
    expect(saved.length).toBe(3);
    expect([saved[2]!.entries[0]!.id, saved[2]!.entries.length]).toEqual(["e0", 120]);

    // once persisted, scrolling within the same cut does not write again
    left = "e25";
    reader.keep(true);
    await settled();
    expect(saved.length).toBe(3);

    // while a save is in-flight, duplicate keep() calls do not double-write; if it fails, retry works
    await reader.read();
    expect(saved.length).toBe(3);
    pending = Promise.withResolvers<boolean>();
    left = undefined;
    reader.keep();
    reader.keep();
    expect(saved.length).toBe(4);
    pending.resolve(false);
    pending = null;
    await settled();
    reader.keep();
    await settled();
    expect(saved.length).toBe(5);
    expect(saved[4]!.entries.at(-1)!.id).toBe("e124");
  } finally { globalThis.fetch = fetched; }
});

it("keeps the apart slice and its cursors when the reading place is only in apart", async () => {
  const text = (from: number, to: number): Entry[] => Array.from({ length: to - from }, (_, i) => ({ type: "text", id: `e${from + i}`, at: from + i, text: `Line ${from + i}` }));
  const cuts = new Map<string, string | null>([["e50", "50"], ["e200", "200"]]);
  const apart = { entries: text(0, 80), before: null, end: "80", newer: ["150", "100"] };
  const view: ChatView = { from: "record", conversation: "c-apart", entries: text(150, 250), before: "150", after: "250", apart };

  // reading e70 (only in apart) keeps apart trimmed to e50..e79 and entries trimmed to e200..e249
  const kept = keptView(view, "e70", cuts);
  expect([kept.apart?.entries.length, kept.apart?.entries[0]!.id, kept.apart?.before, kept.apart?.end, kept.apart?.newer]).toEqual([30, "e50", "50", "80", ["150", "100"]]);
  expect([kept.entries.length, kept.entries[0]!.id, kept.before, kept.after]).toEqual([50, "e200", "200", "250"]);
  // turn:/foot: prefixes resolve inside apart as well
  expect(keptView(view, "turn:e70", cuts).apart?.entries[0]!.id).toBe("e50");
  // reading inside view.entries drops apart
  const inMain = keptView(view, "e225", cuts);
  expect(inMain.apart).toBeUndefined();
  expect([inMain.entries[0]!.id, inMain.before]).toEqual(["e200", "200"]);
  // exceeding KEPT_LEFT across apart + entries falls back to endOf(view) (newest 50, no apart)
  const huge: ChatView = { ...view, apart: { entries: text(0, 1_960), before: null, end: "1960", newer: ["2000"] }, entries: text(2_000, 2_060), before: "2000", after: "2060" };
  const fallback = keptView(huge, "e10", new Map());
  expect([fallback.entries.length, fallback.after, fallback.apart]).toEqual([50, null, undefined]);

  // ChatReader.keep(true) saves when jumping into apart while already scrolled up, and on older() in apart
  const fetched = globalThis.fetch;
  const answers: object[] = [
    { from: "record", conversation: "c-apart-r", fresh: true, entries: text(400, 450), before: "400", after: "450" },
    { from: "record", conversation: "c-apart-r", fresh: false, entries: text(100, 150), before: "100", after: "150" },
    { from: "record", conversation: "c-apart-r", fresh: false, entries: text(50, 100), before: "50", after: "100" },
  ];
  globalThis.fetch = (async () => Response.json(answers.shift())) as unknown as typeof fetch;
  const saved: ChatView[] = [];
  let left: string | undefined;
  const settled = (): Promise<void> => new Promise((done) => queueMicrotask(() => queueMicrotask(done)));
  try {
    const reader = new ChatReader("", "p-apart-r", undefined, () => left, async (_k, v) => { saved.push(v); return true; });
    await reader.read();
    await settled();
    left = "e410";
    reader.keep();
    await settled();
    expect(saved.at(-1)!.apart).toBeUndefined();
    await reader.go("150", ["400", "350"], new AbortController().signal);
    left = "e120";
    reader.keep(true);
    await settled();
    expect([saved.at(-1)!.apart?.entries[0]!.id, saved.at(-1)!.apart?.end]).toEqual(["e100", "150"]);
    // scrolling within the same apart slice does not rewrite
    const count = saved.length;
    left = "e125";
    reader.keep(true);
    await settled();
    expect(saved.length).toBe(count);
    // paging older inside apart does not rewrite until the reading place moves above the prior cut
    await reader.older();
    await settled();
    expect(saved.at(-1)!.apart?.entries[0]!.id).toBe("e100");
    left = "e70";
    reader.keep(true);
    await settled();
    expect(saved.at(-1)!.apart?.entries[0]!.id).toBe("e50");
  } finally { globalThis.fetch = fetched; }
});

const GONE = "The PC is gone";
/** A PC whose answers wait until each is let go; one tells what was there as it was asked. */
function slowPc() {
  const fetched = globalThis.fetch, answers: PromiseWithResolvers<void>[] = [], entries: object[] = [], now = { isGone: false };
  globalThis.fetch = Object.assign(async () => {
    const turn = Promise.withResolvers<void>(), had = [...entries];
    answers.push(turn);
    await turn.promise;
    if (now.isGone) throw new Error(GONE);
    return Response.json({ from: "record", conversation: "c", fresh: true, entries: had, before: null, after: "1", helper: "h" });
  }, { preconnect: fetched.preconnect });
  return {
    now, answers,
    says: (id: string): void => { entries.push({ type: "text", id, at: 1, text: id }); },
    asked: async (many: number): Promise<void> => { for (let i = 0; i < 100 && answers.length < many; i++) await Promise.resolve(); expect(answers).toHaveLength(many); },
    [Symbol.dispose]: () => { globalThis.fetch = fetched; },
  };
}

it("reads once more for all who ask while it reads, and misses nothing that came since", async () => {
  using pc = slowPc();
  const reader = new ChatReader("", "p", "h"), ids = (): string[] => reader.view()!.entries.map(({ id }) => id), first = reader.read();
  await pc.asked(1);
  const more = ["a", "b", "c"].map((id) => { pc.says(id); return reader.read(); });
  pc.answers[0]!.resolve();
  await first;
  // the first one was asked for before they came: more is to be read
  expect([ids(), reader.told(), reader.asked()]).toEqual([[], 1, 4]);
  await pc.asked(2);
  // one that has begun may miss what comes now
  pc.says("d");
  const last = reader.read();
  pc.answers[1]!.resolve();
  await Promise.all(more);
  expect([ids(), reader.told(), reader.asked()]).toEqual([["a", "b", "c"], 4, 5]);
  await pc.asked(3);
  pc.answers[2]!.resolve();
  await last;
  expect([ids(), reader.told(), reader.asked()]).toEqual([["a", "b", "c", "d"], 5, 5]);
});

it("asks a second time where several wait for a reading that fails, and says that it failed only then", async () => {
  using pc = slowPc();
  const reader = new ChatReader("", "p", "h");
  pc.now.isGone = true;
  const both = [reader.read(), reader.read()];
  await pc.asked(1);
  pc.answers[0]!.resolve();
  await pc.asked(2);
  expect(reader.failed()).toBe(false);
  pc.now.isGone = false;
  pc.answers[1]!.resolve();
  await Promise.all(both);
  expect(reader.failed()).toBe(false);
  pc.now.isGone = true;
  const lone = reader.read();
  await pc.asked(3);
  pc.answers[2]!.resolve();
  await lone;
  expect(reader.failed()).toBe(true);
  expect(pc.answers).toHaveLength(3);
});

it("says that a reading failed for all who wait for it once the second try has failed too, and tries no more", async () => {
  using pc = slowPc();
  const reader = new ChatReader("", "p", "h");
  pc.now.isGone = true;
  const both = [reader.read(), reader.read()];
  await pc.asked(1);
  pc.answers[0]!.resolve();
  await pc.asked(2);
  pc.answers[1]!.resolve();
  await Promise.all(both);
  expect([reader.failed(), reader.told(), pc.answers.length]).toEqual([true, 0, 2]);
});

it("does not wait a second time for a PC that says nothing", async () => {
  using pc = slowPc();
  const reader = new ChatReader("", "p", "h");
  pc.now.isGone = true;
  try {
    setSystemTime(1_000_000);
    const both = [reader.read(), reader.read()];
    await pc.asked(1);
    setSystemTime(1_000_000 + 20_000);
    pc.answers[0]!.resolve();
    await Promise.all(both);
    expect([reader.failed(), pc.answers.length]).toEqual([true, 1]);
  } finally { setSystemTime(); }
});

it("leaves a PC alone for a while that cannot give older entries, longer each time, until it has given some or was away", async () => {
  const fetched = globalThis.fetch;
  let gives = false;
  globalThis.fetch = (async (url: string) => !url.includes("before=") || gives ? Response.json({ from: "record", conversation: "c", fresh: !url.includes("before="), entries: [], before: gives ? "older" : "old", after: "1", helper: "h" }) : new Response(null, { status: 500 })) as unknown as typeof fetch;
  try {
    setSystemTime(1_000_000);
    const reader = new ChatReader("", "p", "h");
    await reader.read();
    expect(reader.rests()).toBe(0);
    const rests: number[] = [];
    for (let i = 0; i < 6; i += 1) { await reader.older(); rests.push(reader.rests()); }
    expect(rests).toEqual([2_000, 4_000, 8_000, 16_000, 30_000, 30_000]);
    await reader.read();
    expect([reader.failed(), reader.rests()]).toEqual([false, 30_000]);
    setSystemTime(1_030_000);
    expect(reader.rests()).toBe(0);
    await reader.older();
    reader.back();
    expect(reader.rests()).toBe(0);
    await reader.older();
    expect(reader.rests()).toBe(2_000);
    gives = true;
    await reader.older();
    expect([reader.failed(), reader.rests()]).toEqual([false, 0]);
  } finally { setSystemTime(); globalThis.fetch = fetched; }
});

it("reads on after one who listens has thrown", async () => {
  using pc = slowPc();
  const reader = new ChatReader("", "p", "h"), ends = reader.subscribe(() => { throw new Error("It cannot draw that"); }), broken = reader.read().catch(() => {});
  await pc.asked(1);
  pc.answers[0]!.resolve();
  await broken;
  ends();
  pc.says("a");
  const next = reader.read();
  await pc.asked(2);
  pc.answers[1]!.resolve();
  await next;
  expect(reader.view()!.entries.map(({ id }) => id)).toEqual(["a"]);
});

it("keeps this in every order of six steps: news, somebody who asks, an answer and a failure", async () => {
  const steps = ["news", "ask", "answer", "fail"] as const, { warn } = console, settles = async (): Promise<void> => { for (let i = 0; i < 40; i++) await Promise.resolve(); };
  let orders = 0;
  const others: unknown[] = [];
  // it is told of the failures that are made here, and of nothing else
  console.warn = (...said: unknown[]) => { if (!(said[0] instanceof Error && said[0].message === GONE)) others.push(said); };
  try {
    for (let order = 0; order < steps.length ** 6; order++) {
      using pc = slowPc();
      const reader = new ChatReader("", "p", "h"), here = (): number => reader.view()?.entries.length ?? 0, wrong: string[] = [];
      let news = 0, asks = 0, answered = 0;
      const ask = (): void => { const had = news; asks += 1; void reader.read().then(() => { if (!reader.failed() && here() < had) wrong.push("somebody misses what was there as they asked"); }); };
      const answer = async (isGone: boolean): Promise<void> => {
        if (answered === pc.answers.length) return;
        pc.now.isGone = isGone;
        pc.answers[answered++]!.resolve();
        await settles();
      };
      for (let at = 0, rest = order; at < 6; at++, rest = Math.floor(rest / steps.length)) {
        const step = steps[rest % steps.length]!;
        if (step === "news") pc.says(`${news++}`); else if (step === "ask") ask(); else await answer(step === "fail");
        await settles();
        if (pc.answers.length - answered > 1) wrong.push("two are read at once");
        if (pc.answers.length > asks) wrong.push("more is read than was asked for");
      }
      while (answered < pc.answers.length) await answer(false);
      // whatever came before, who asks now has all of it
      ask();
      await settles();
      if (pc.answers.length === answered) wrong.push("nobody reads any more");
      while (answered < pc.answers.length) await answer(false);
      if (here() !== news || reader.failed() || reader.told() !== reader.asked()) wrong.push("the last one who asked does not have all of it");
      expect({ order, wrong, others }).toEqual({ order, wrong: [], others: [] });
      orders += 1;
    }
  } finally { console.warn = warn; }
  expect(orders).toBe(4_096);
});
