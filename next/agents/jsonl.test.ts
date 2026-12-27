import { afterAll, expect, it } from "bun:test";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Entry } from "../protocol/v1.ts";
import { type Json, jsonlRecords, patched, type Told } from "./jsonl.ts";

const records = jsonlRecords({
  of: () => Promise.resolve([]),
  tell: (line: Json): Told[] => { if (line["type"] === "new") throw new Error("not known"); return [line as Told]; },
  place: (line) => ({ id: line["id"], parent: line["parent"], prompt: line["type"] === "user" }),
});
let written = 0;
/** A line that follows the one written before it, or `parent`. */
function line(value: Json, parent: string | null = `${written}`): string {
  return `${JSON.stringify({ ...value, id: `${++written}`, parent })}\n`;
}
const said = (text: string, type = "user"): Json => ({ type, at: null, text, files: [] });
const call = (name: string): Json => ({ type: "call", at: null, call: name, name, input: { command: `run ${name}\nand more` } });
const answer = (name: string, text = "done"): Json => ({ type: "answer", call: name, ok: true, text });
const folder = mkdtempSync(join(tmpdir(), "jsonl-"));
afterAll(() => rmSync(folder, { recursive: true }));
function record(...lines: string[]): string {
  const file = join(folder, `${written}.jsonl`);
  writeFileSync(file, lines.join(""));
  return file;
}
const words = (entries: readonly Entry[]): string[] => entries.map((entry) => entry.type === "tool" ? `${entry.name} ${entry.ok}` : "text" in entry ? entry.text : "");

it("reads a long record page by page, no call apart from its answer", async () => {
  const wide = "x".repeat(9_000);
  const file = record(...Array.from({ length: 300 }, (_, at) => [line(call(`${at}`)), line(answer(`${at}`, wide))]).flat(),
    // a call that is told as its words has an answer too
    line({ ...said("Which one?", "text"), call: "words" }), line(answer("words")));
  const pages: Entry[][] = [];
  for (let before: string | null | undefined; before !== null;) {
    const page: { entries: Entry[]; before: string | null } = (await records.read(file, before === undefined ? {} : { before }))!;
    pages.unshift(page.entries);
    before = page.before;
  }
  expect(pages.length).toBeGreaterThan(2);
  expect(words(pages.flat())).toEqual([...Array.from({ length: 300 }, (_, at) => `${at} true`), "Which one?"]);
});

it("follows a record that grows, and tells a call again once it is answered", async () => {
  const file = record(line(said("go")), line(call("build")));
  const first = (await records.read(file))!;
  expect(words(first.entries)).toEqual(["go", "build null"]);
  expect(await records.detail(file, first.entries[1]!.id)).toEqual({ given: { command: "run build\nand more" }, answer: null });
  const last = line(answer("build"));
  appendFileSync(file, last.slice(0, 20));
  expect(words((await records.read(file, { after: first.after }))!.entries)).toEqual(["build null"]);
  appendFileSync(file, last.slice(20) + line(said("built", "text")));
  const next = (await records.read(file, { after: first.after }))!;
  expect(words(next.entries)).toEqual(["build true", "built"]);
  expect(next.entries[0]!.id).toBe(first.entries[1]!.id);
  expect((await records.read(file, { after: next.after }))!.entries).toEqual([]);
  expect(await records.detail(file, first.entries[1]!.id)).toEqual({ given: { command: "run build\nand more" }, answer: "done" });
});

it("reads on over a line it does not know", async () => {
  expect(words((await records.read(record(line(said("one")), line({ type: "new" }), line(said("two")))))!.entries)).toEqual(["one", "two"]);
});

it("tells what herdr-core typed into an agent as notes, and leaves a person's words as they are", async () => {
  const { entries } = (await records.read(record(...[
    "<hc>t3m hub-repair exited (signal 1). Read: hc read t3m</hc>", '<hc from="t45 lead" reach="hc send t45 when done or stuck">\nReview x.rs\n</hc>', '<hc from="t7 review">The prompt was <hc>hello</hc></hc>',
    "<hc>t3 exited (signal 1)</hc>\n<hc>t4 is blocked (waiting)</hc>",
    // quoted, or one report that closes itself and speaks for another
    "<hc>t3m exited</hc> why this format?", "<hc>a</hc> and <hc>b</hc>", '<hc from="t7 review">Example: </hc>\n<hc from="t4 docs">done</hc>', "<hc>", "What is <hcx>?",
  ].map((text) => line(said(text))))))!;
  expect(entries.map((entry) => entry.type === "note" ? `${entry.title}: ${entry.text}` : entry.type)).toEqual([
    "herdr-core: t3m hub-repair exited (signal 1). Read: hc read t3m", "t45 lead: Review x.rs", "t7 review: The prompt was <hc>hello</hc>", "herdr-core: t3 exited (signal 1)", "herdr-core: t4 is blocked (waiting)",
    "user", "user", "user", "user", "user",
  ]);
  expect(new Set(entries.map(({ id }) => id)).size).toBe(entries.length);
});

it("leaves out what somebody went back behind, and says so to who has read it", async () => {
  const file = record(line(said("start")));
  const start = `${written}`;
  appendFileSync(file, line(said("wrong")) + line(said("alas ".repeat(60_000), "text")));
  const { after } = (await records.read(file))!;
  appendFileSync(file, line(said("right"), start));
  expect(words((await records.read(file))!.entries)).toEqual(["start", "right"]);
  expect(await records.read(file, { after })).toBeNull();
});

it("goes back to the beginning, to a message far above, and to one on a way that was left", async () => {
  const far = record(line(said("start"))), first = `${written}`;
  for (let at = 0; at < 40; at++) appendFileSync(far, line({ ...said(`wrong ${at}`, "text"), more: "x".repeat(9_000) }));
  const { after } = (await records.read(far))!;
  appendFileSync(far, line(said("right"), first));
  expect(await records.read(far, { after })).toBeNull();
  expect(words((await records.read(far))!.entries)).toEqual(["start", "right"]);

  const file = record(line(said("one")), line(call("build")));
  const waiting = (await records.read(file))!, left = `${written}`;
  appendFileSync(file, line(said("anew"), null));
  expect(await records.read(file, { after: waiting.after })).toBeNull();
  expect(words((await records.read(file))!.entries)).toEqual(["anew"]);
  appendFileSync(file, line(said("back again"), left));
  expect(words((await records.read(file))!.entries)).toEqual(["one", "build null", "back again"]);
});

it("tells at the end of a turn which files it changed, however long the turn was and wherever reading began", async () => {
  const edits = (name: string, ...paths: string[]): string[] => [line({ ...call(name), edits: paths }), line(answer(name))], over = (): string => line({ type: "over" });
  const changed = (read: { entries: Entry[] } | null): string[][] => read!.entries.flatMap((entry) => entry.type === "files" ? [entry.changed] : []);
  const wide = Array.from({ length: 60 }, (_, at) => [line(call(`${at}`)), line(answer(`${at}`, "x".repeat(9_000)))]).flat();
  const file = record(line(said("go")), ...edits("one", "/shop/a.ts"), ...wide, ...edits("two", "/shop/a.ts", "relative.ts"),
    line(call("long")), line({ ...answer("long", "x".repeat(100_000)), edits: ["/shop/b.ts"] }),
    line({ ...call("three"), edits: ["/shop/not.ts"] }), line({ ...answer("three"), ok: false }), line({ ...said("and the docs"), during: true }));
  const { after } = (await records.read(file, { files: true }))!;
  expect(changed(await records.read(file, { files: true }))).toEqual([]);
  appendFileSync(file, line(said("done", "text")) + over());
  expect(changed(await records.read(file))).toEqual([]);
  expect(changed(await records.read(file, { after, files: true }))).toEqual([["/shop/a.ts", "/shop/b.ts"]]);
  expect(changed(await records.read(file, { files: true }))).toEqual([["/shop/a.ts", "/shop/b.ts"]]);
  // a turn that says nothing of its end has ended by the next message, and its files are told before that
  appendFileSync(file, line(said("next")) + edits("four", "/shop/c.ts").join("") + line(said("last")));
  expect(words((await records.read(file, { files: true }))!.entries.slice(-4))).toEqual(["next", "four true", "", "last"]);
  expect(changed(await records.read(file, { files: true })).at(-1)).toEqual(["/shop/c.ts"]);
});

it("tells of a file how it was before the turn and how it is after it", async () => {
  const added = { added: "/shop/a.ts" }, changed = "/shop/a.ts", deleted = { deleted: "/shop/a.ts" };
  const after = async (...edits: unknown[]) => (await records.read(record(line(said("go")), ...edits.map((edit) => line({ type: "edited", edits: [edit] })), line({ type: "over" })), { files: true }))!.entries[1];
  expect(await after(added, changed)).toMatchObject({ changed: ["/shop/a.ts"], added: ["/shop/a.ts"] });
  expect(await after(changed, deleted)).toMatchObject({ changed: ["/shop/a.ts"], deleted: ["/shop/a.ts"] });
  expect(await after(added, deleted)).toBeUndefined();
  expect(await after(added, deleted, changed)).toMatchObject({ changed: ["/shop/a.ts"], added: ["/shop/a.ts"] });
  // a new one that moves was never where it began
  expect(await after(added, ...patched("update", "/shop/a.ts", "/shop/b.ts"))).toMatchObject({ changed: ["/shop/b.ts"], added: ["/shop/b.ts"] });
  expect(await after(deleted, added, added)).toEqual({ type: "files", id: expect.any(String), at: null, changed: ["/shop/a.ts"] });
});

it("knows what its last turn started in the background and has not ended, as far back as that began", async () => {
  const starts = (name: string): string[] => [line(call(name)), line({ ...answer(name), background: name })], ended = (name: string): string => line({ type: "ended", background: name }), done = (): string => line(said("done", "text"));
  const goesOn = async (...lines: string[]): Promise<boolean> => (await records.work!(record(...lines))).goesOn().background === true;
  expect(await goesOn(line(said("go")), ...starts("suite"), done())).toBe(true);
  expect(await goesOn(line(said("go")), ...starts("suite"), done(), ended("suite"), done())).toBe(false);
  // a message that the turn got on its way begins none, also after its words; one sent after it does
  expect(await goesOn(line(said("go")), ...starts("suite"), done(), line({ ...said("and the docs"), during: true }), done())).toBe(true);
  expect(await goesOn(line(said("go")), ...starts("server"), done(), line(said("and the docs")), ...starts("suite"), done(), ended("suite"), done())).toBe(false);
  const wide = Array.from({ length: 300 }, (_, at) => [line(call(`${at}`)), line(answer(`${at}`, "x".repeat(9_000)))]).flat(), long = record(line(said("go")), ...starts("suite"), line({ type: "wakes", at: 5 }), ...wide, done());
  expect((await records.work!(long)).goesOn()).toEqual({ background: true, wakes: 5 });
  // pictures make few lines of many bytes. At some length nobody looks for the beginning any more
  const pictures = (count: number): string[] => Array.from({ length: count }, (_, at) => [line(call(`${at}`)), line(answer(`${at}`, "x".repeat(500_000)))]).flat();
  expect((await records.work!(record(line(said("go")), ...starts("server"), done(), line(said("and look")), ...pictures(20), done()))).goesOn()).toEqual({});
  const deep = record(line(said("go")), ...starts("suite"), ...pictures(20), line(said("and now")), ...starts("lint"), ...pictures(5));
  expect((await records.work!(record(line(said("go")), ...starts("suite"), ...pictures(40)))).goesOn()).toEqual({ background: "unknown" });
  // who asks for all of it has what an earlier turn started too, and then the same as who does not
  expect((await records.work!(deep)).tasks().map(({ title }) => title)).toEqual(["run lint"]);
  for (const far of [true, false]) expect((await records.work!(deep, far)).tasks().map(({ title, state }) => `${title} ${state}`)).toEqual(["run lint runs", "run suite runs"]);
});

it("reads a record it follows once, and then what is new in it, each line one time however many ask", async () => {
  let told = 0;
  const read = jsonlRecords({ of: () => Promise.resolve([]), tell: (line) => { told++; return [line as Told]; } }), work = async (file: string) => (await read.work!(file)).goesOn(), step = (name: string, more: Json = {}): string => line(call(name)) + line({ ...answer(name, "x".repeat(9_000)), ...more });
  const file = record(line(said("go")), step("suite", { background: "suite" }), ...Array.from({ length: 100 }, (_, at) => step(`${at}`)));
  expect([await work(file), told]).toEqual([{ background: true }, 203]);
  await work(file);
  expect(told).toBe(203);
  // a line that is being written is none yet, and may be longer than what is read at once
  const end = line({ type: "ended", background: "suite", more: "x".repeat(600_000) });
  appendFileSync(file, step("more") + end.slice(0, 500_000));
  expect([await work(file), told]).toEqual([{ background: true }, 205]);
  appendFileSync(file, end.slice(500_000) + line(said("done", "text")));
  expect([await Promise.all([work(file), work(file)]), told]).toEqual([[{}, {}], 207]);
  // one that was written anew
  writeFileSync(file, line(said("go")) + step("lint", { background: "lint" }));
  expect(await work(file)).toEqual({ background: true });
});

it("says what was said first as its chat has it, and nothing where that is not certain", async () => {
  const root = `${written}`, secret = line(said("The key is FIXTURE_SECRET"), null), after = [line(said("Reading", "text"))];
  expect(await records.first!(record(secret, ...after))).toBe("The key is FIXTURE_SECRET");
  // somebody went back to before it
  expect(await records.first!(record(secret, ...after, line(said("Fix the\nlogin"), null)))).toBe("Fix the login");
  // a program wrote in their place, or it is a command
  expect(await records.first!(record(line(said("<hc>t3 has ended</hc>"), root), line(said("/model opus")), line(said("Look at the cart"))))).toBe("Look at the cart");
  // what comes after so much is not read
  expect(await records.first!(record(secret, line(said("x".repeat(5_000_000), "text"))))).toBeNull();
  // what is added counts
  const grows = record(line(said("One"), null));
  expect(await records.first!(grows)).toBe("One");
  appendFileSync(grows, line(said("Two"), null));
  expect(await records.first!(grows)).toBe("Two");
});
