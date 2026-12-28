import { afterAll, expect, it, spyOn } from "bun:test";
import { appendFileSync, copyFileSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, truncateSync, utimesSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Entry } from "../protocol/v1.ts";
import { type Json, jsonlRecords, patched, type Told } from "./jsonl.ts";

const place = (line: Json) => ({ id: line["id"], parent: line["parent"], prompt: line["type"] === "user" });
const records = jsonlRecords({ of: () => Promise.resolve([]), tell: (line: Json): Told[] => { if (line["type"] === "new") throw new Error("not known"); return [line as Told]; }, place });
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

it("shares a whole read and drops it when the transcript is replaced", async () => {
  const file = record(line(said("first"))), handle = await open(file);
  const files = Object.getPrototypeOf(handle) as { read: (...args: any[]) => Promise<unknown> };
  const spy = spyOn(files, "read");
  try {
    expect((await Promise.all([records.read(file), records.read(file)])).map((page) => words(page!.entries))).toEqual([["first"], ["first"]]);
    expect(spy).toHaveBeenCalledTimes(1);
    writeFileSync(file, line(said("second")));
    expect(words((await records.read(file))!.entries)).toEqual(["second"]);
    expect(spy.mock.calls.length).toBeGreaterThan(1);
  } finally {
    spy.mockRestore();
    await handle.close();
  }
});

it("reuses a settled stable record on a later whole look", async () => {
  const file = record(line(said("stable"))), handle = await open(file), files = Object.getPrototypeOf(handle) as { read: (...args: any[]) => Promise<unknown> }, spy = spyOn(files, "read"), clock = spyOn(Date, "now").mockReturnValue(Date.now() + 3_000);
  try {
    await records.read(file);
    await records.read(file);
    expect(spy).toHaveBeenCalledTimes(1);
  } finally { clock.mockRestore(); spy.mockRestore(); await handle.close(); }
});

it("does not keep a rejected whole read or a same-sized rewrite", async () => {
  const file = record(line(said("first")));
  expect(words((await records.read(file))!.entries)).toEqual(["first"]);
  writeFileSync(file, readFileSync(file, "utf8").replace("first", "other"));
  expect(words((await records.read(file))!.entries)).toEqual(["other"]);
  const missing = record(line(said("missing"))), pending = records.read(missing);
  rmSync(missing);
  await expect(pending).rejects.toThrow();
  writeFileSync(missing, line(said("back")));
  expect(words((await records.read(missing))!.entries)).toEqual(["back"]);
});

it("follows a record that grows, and tells a call again once it is answered", async () => {
  const file = record(line(said("go")), line(call("build")));
  const first = (await records.read(file))!;
  expect(words(first.entries)).toEqual(["go", "build null"]);
  expect(await records.detail(file, first.entries[1]!.id)).toMatchObject({ given: { command: "run build\nand more" }, answer: null });
  const last = line(answer("build"));
  appendFileSync(file, last.slice(0, 20));
  expect(words((await records.read(file, { after: first.after }))!.entries)).toEqual(["build null"]);
  appendFileSync(file, last.slice(20) + line(said("built", "text")));
  const next = (await records.read(file, { after: first.after }))!;
  expect(words(next.entries)).toEqual(["build true", "built"]);
  expect(next.entries[0]!.id).toBe(first.entries[1]!.id);
  expect((await records.read(file, { after: next.after }))!.entries).toEqual([]);
  expect(await records.detail(file, first.entries[1]!.id)).toMatchObject({ given: { command: "run build\nand more" }, answer: "done" });
});

it("reads on over a line it does not know", async () => {
  expect(words((await records.read(record(line(said("one")), line({ type: "new" }), line(said("two")))))!.entries)).toEqual(["one", "two"]);
});

it("returns no delta when a record was cut behind its cursor", async () => {
  const file = record(line(said("first"))), first = (await records.read(file))!;
  appendFileSync(file, line(said("discarded"), "missing"));
  appendFileSync(file, line(said("new branch"), "0"));
  expect(await records.read(file, { after: first.after })).toBeNull();
});

it("re-evaluates rows whose parser marks them dynamic", async () => {
  let text = "first";
  const dynamic = jsonlRecords({ of: () => Promise.resolve([]), leans: () => true, tell: () => [{ type: "text", at: null, text }] as Told[] });
  const file = record(line(said("ignored")));
  expect((await dynamic.read(file))!.entries[0]).toMatchObject({ text: "first" });
  text = "other";
  expect((await dynamic.read(file))!.entries[0]).toMatchObject({ text: "other" });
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

it("tells of a record that it has read before just what somebody is told who reads it for the first time, whatever has become of it", async () => {
  const file = record(line(said("go"))), copy = join(folder, "copy.jsonl"), grows = (...lines: string[]) => (): void => appendFileSync(file, lines.join(""));
  const steps = (many: number, wide = 9_000): string[] => Array.from({ length: many }, () => { const name = `${written}`; return line(call(name)) + line(answer(name, "x".repeat(wide))); });
  const talk = (name: string, many: number): string[] => [line(said(name), null), ...steps(many), line(said("done", "text")), line({ type: "over" })];
  const next = steps(1)[0]!, end = line(said("é".repeat(400_000), "text")), start = line(said("start"), null), first = `${written}`, short = talk("short", 3).join(""), size = (): number => statSync(file).size;
  let after: string | undefined, cut = 0;
  for (const change of [
    grows(...steps(20)), grows(...steps(60)), grows(next.slice(0, 50)), grows(next.slice(50, -1)), grows("\n"), grows(line({ type: "over" })), grows("not JSON\n"), grows(...steps(2)),
    // in the middle of a letter, and longer than what is looked at first
    () => appendFileSync(file, Buffer.from(end).subarray(0, 100_001)), () => appendFileSync(file, Buffer.from(end).subarray(100_001)), grows(...steps(50)), grows(...steps(300, 4_000)),
    // somebody went back in it: a little, and to the beginning
    grows(line(said("left", "text")), line(said("right"), `${written - 9}`)), () => writeFileSync(file, start + steps(40).join("")), grows(line(said("anew"), first)), grows(...steps(3)),
    // cut, also in the middle of a line, and longer again than it was before anybody looks
    () => truncateSync(file, size() - 1), () => { cut = size() >> 1; truncateSync(file, cut); }, grows("\n", ...steps(1)), () => { const was = size(); truncateSync(file, cut); appendFileSync(file, `\n${talk("other", 20).join("")}`); expect(size()).toBeGreaterThan(was); },
    // written anew: longer, just as long, shorter, empty, and as another file
    () => writeFileSync(file, talk("longer", 90).join("")), () => writeFileSync(file, short), () => writeFileSync(file, short.replace('"done"', '"gone"')), () => writeFileSync(file, line(said("little"), null)), () => writeFileSync(file, ""), grows(...talk("again", 50)),
    () => { writeFileSync(`${file}.new`, talk("moved", 60).join("")); renameSync(`${file}.new`, file); }, grows(...steps(2)), ...Array.from({ length: 40 }, () => grows(...steps(6))),
  ]) {
    change();
    copyFileSync(file, copy);
    for (const from of [{}, { files: true }, ...after === undefined ? [] : [{ after }, { after, files: true }]]) {
      const anew = await jsonlRecords({ of: () => Promise.resolve([]), tell: (line) => [line as Told], place }).read(copy, from);
      expect(await records.read(file, from)).toEqual(anew);
      expect(await Promise.all([records.read(file, from), records.read(file)])).toEqual([anew, await records.read(file)]);
    }
    after = (await records.read(file))!.after;
  }
  rmSync(file);
  await expect(records.read(file)).rejects.toThrow();
  writeFileSync(file, short);
  expect(words((await records.read(file))!.entries)[0]).toBe("short");
}, 30_000);

it("gives no word again that somebody took out of a record, though all behind it stands where it stood", async () => {
  const talk = [line(said("start"), null), line(said("The key is FIXTURE_SECRET")), ...Array.from({ length: 60 }, (_, at) => line(said(`step ${at} ${"x".repeat(200)}`, "text")))].join("");
  const shown = async (file: string): Promise<string> => JSON.stringify([await records.read(file), await records.read(file, { after: "0" })]);
  for (const grows of [false, true]) for (const [name, change] of Object.entries({
    "in place": (file: string, text: string) => writeFileSync(file, text),
    "another file in its place": (file: string, text: string) => { writeFileSync(`${file}.new`, text); renameSync(`${file}.new`, file); },
    "with the time it had": (file: string, text: string) => { const { atime, mtime } = statSync(file); writeFileSync(file, text); utimesSync(file, atime, mtime); },
  })) {
    const file = record(talk);
    expect(await shown(file)).toContain("FIXTURE_SECRET");
    change(file, readFileSync(file, "utf8").replaceAll("FIXTURE_SECRET", "**************") + (grows ? line(said("Thanks")) : ""));
    expect([name, grows, (await shown(file)).includes("FIXTURE_SECRET")]).toEqual([name, grows, false]);
    appendFileSync(file, line(said("And more")));
    expect([name, grows, (await shown(file)).includes("FIXTURE_SECRET")]).toEqual([name, grows, false]);
  }
});

it("reads of the end of a record only what is new, however many ask, and keeps no more than so much of all", async () => {
  let told = 0;
  const { read } = jsonlRecords({ of: () => Promise.resolve([]), tell: (line) => { told++; return [line as Told]; } }), count = async (...from: Parameters<typeof read>[1][]): Promise<number> => { told = 0; await Promise.all(from.map((one) => read(file, one))); return told; };
  const step = (wide = 9_000): string => { const name = `${written}`; return line(call(name)) + line(answer(name, "x".repeat(wide))); };
  const file = record(...Array.from({ length: 200 }, () => step()));
  expect(await count({})).toBeLessThan(300);
  const { after } = (await read(file))!;
  expect(await count({}, {}, { after }, { after, files: true })).toBe(0);
  appendFileSync(file, step());
  expect(await count({}, { after }, {})).toBe(2);
  // as long as it grows, what it began with is let go
  for (let at = 0; at < 300; at++) { appendFileSync(file, step()); expect(await count({}, { after: `${statSync(file).size}` })).toBe(2); }
  expect(await count({ after })).toBeGreaterThan(300);
  // but not what somebody asks for now and then, further back than the others
  const further = (): { after: string } => ({ after: `${statSync(file).size - 3_000_000}` });
  await count(further());
  for (let at = 1; at <= 180; at++) { appendFileSync(file, Array.from({ length: 8 }, () => step()).join("")); expect(await count(at % 60 ? {} : further())).toBe(16); }
  for (let at = 0; at < 30; at++) await read(record(...Array.from({ length: 150 }, () => step())));
  expect(await count({})).toBeGreaterThan(50);
  // nor of ever so many that say next to nothing
  const little = record(line(said("little"))), looks = async (): Promise<number> => { told = 0; await read(little); return told; };
  expect([await looks(), await looks()]).toEqual([1, 0]);
  for (let at = 0; at < 1_100; at++) await read(record(line(said("other"))));
  expect(await looks()).toBe(1);
}, 30_000);

it("reads only the end for somebody who wants what is new, while another one reads all of a very large record and after that", async () => {
  const start = line(said("start")), wide = line(answer("none", "x".repeat(90_000))), file = record(start, ...Array.from({ length: 250 }, () => wide)), after = `${statSync(file).size}`;
  await using handle = await open(file);
  type Read = (this: unknown, bytes: Buffer, offset: number, size: number, at: number) => Promise<unknown>;
  // the one of all of it has its bytes only once the others are done
  const { promise: done, resolve: go } = Promise.withResolvers<void>(), files = Object.getPrototypeOf(handle) as { read: Read }, { read } = files;
  const spy = spyOn(files, "read").mockImplementation(async function (this: unknown, ...from) { const got = await read.apply(this, from); if (from[2] > 20_000_000) await done; return got; }), sizes = (): number[] => spy.mock.calls.map(([, , size]) => size);
  try {
    const whole = records.read(file), next = line(said("new"));
    while (!sizes().some((size) => size > 20_000_000)) await Bun.sleep(0);
    spy.mockClear();
    appendFileSync(file, next);
    expect(words((await Promise.race([records.read(file, { after }), Bun.sleep(10_000)]))?.entries ?? [])).toEqual(["new"]);
    expect(sizes().reduce((sum, size) => sum + size, 0)).toBeLessThan(5_000_000);
    go();
    expect(words((await whole)!.entries)).toEqual(["start"]);
    // nor where as much came since somebody looked
    for (const more of ["", wide.repeat(250)]) {
      appendFileSync(file, more);
      const { size } = statSync(file);
      appendFileSync(file, line(said("last"), more ? JSON.parse(wide)["id"] : undefined));
      spy.mockClear();
      expect(words((await records.read(file, { after: `${size}` }))!.entries)).toEqual(["last"]);
      expect(sizes().reduce((sum, size) => sum + size, 0)).toBeLessThan(5_000_000);
    }
  } finally { go(); spy.mockRestore(); }
}, 30_000);

it("reads only what is new also of a record that is asked for as a whole each time", async () => {
  let told = 0;
  const { read } = jsonlRecords({ of: () => Promise.resolve([]), tell: (line) => { told++; return [line as Told]; } }), loose = (): string => line(answer(`${written}`, "x".repeat(9_000)));
  const file = record(line(said("start")), ...Array.from({ length: 300 }, loose));
  expect(words((await read(file))!.entries)).toEqual(["start"]);
  for (let at = 0; at < 20; at++) {
    appendFileSync(file, loose());
    told = 0;
    expect(words((await read(file))!.entries)).toEqual(["start"]);
    expect(told).toBe(1);
  }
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
