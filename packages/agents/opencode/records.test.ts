import { Database } from "bun:sqlite";
import { beforeEach, expect, it } from "bun:test";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Json } from "../jsonl.ts";
import { records, selected } from "./records.ts";

const file = join(mkdtempSync(join(tmpdir(), "opencode-")), "opencode.db"), record = `${file}#ses_1`;
const store = new Database(file);
store.run("CREATE TABLE session_v2 (id TEXT, revert TEXT, directory TEXT, parent_id TEXT)");
store.run("CREATE TABLE session_message (id TEXT, session_id TEXT, type TEXT, seq INTEGER, data TEXT)");
const row = (seq: number, type: string, data: Json): void => { store.run("INSERT INTO session_message VALUES (?, 'ses_1', ?, ?, ?)", [`msg_${seq}`, type, seq, JSON.stringify(data)]); };
beforeEach(() => {
  store.run("DELETE FROM session_message");
  store.run("DELETE FROM session_v2");
  store.run("INSERT INTO session_v2 VALUES ('ses_1', NULL, '/shop', NULL)");
  row(1, "user", { text: "build it" });
});
const shell = (status: string, command: string): Json => ({
  type: "tool", id: command, name: "shell", state: { status, input: { command }, content: [{ type: "text", text: "done" }] },
});

it("tells a call again under its id once it has ended, beside another that still runs", async () => {
  row(2, "assistant", { time: {}, content: [shell("running", "make"), shell("running", "test")] });
  const first = (await records.read(record))!;
  expect(first.entries).toMatchObject([{ id: "1.0", text: "build it" }, { id: "2.0", summary: "make", ok: null }, { id: "2.1", summary: "test", ok: null }]);
  store.run("UPDATE session_message SET data = ? WHERE seq = 2", [JSON.stringify({ time: { completed: 5 }, content: [shell("completed", "make"), shell("error", "test"), { type: "text", text: "It broke" }] })]);
  const next = (await records.read(record, { after: first.after }))!;
  expect(next.entries).toMatchObject([{ id: "2.0", ok: true }, { id: "2.1", ok: false }, { id: "2.2", text: "It broke" }]);
  expect((await records.read(record, { after: next.after }))!.entries).toEqual([]);
  expect(await records.detail(record, "2.0")).toEqual({ given: { command: "make" }, answer: "done" });
});

it("tells which files a turn changed once it is over, wherever reading began", async () => {
  const edit = (name: string, input: Json, status = "completed", metadata: Json = {}): Json => ({ type: "tool", id: `${name}${status}`, name, state: { status, input, metadata, content: [] } });
  row(2, "assistant", { time: { completed: 5 }, finish: "tool-calls", content: [{ ...edit("write", {}), state: { status: "completed", input: { path: "/shop/a.ts" }, content: [{ type: "text", text: "Created file successfully: a.ts" }] } }, edit("edit", { path: "/shop/not.ts" }, "error"), edit("patch", { patchText: "*** Begin Patch\n*** Update File: old.ts\n*** Move to: b.ts\n*** Update File: older.ts\n*** Move to: by.ts\n*** Delete File: by.ts\n" }, "completed", { files: [{ file: "b.ts", status: "modified" }, { file: "by.ts", status: "modified" }, { file: "by.ts", status: "deleted" }, { file: "src/c.ts", status: "added" }] })] });
  const { entries, after } = (await records.read(record, { files: true }))!, inShop = (path: string): string => resolve("/shop", path);
  expect(entries.some(({ type }) => type === "files")).toBe(false);
  row(3, "assistant", { time: { completed: 6 }, finish: "stop", content: [{ type: "text", text: "Done" }] });
  expect((await records.read(record, { after, files: true }))!.entries).toMatchObject([{ text: "Done" }, { type: "files", changed: ["a.ts", "old.ts", "b.ts", "older.ts", "src/c.ts"].map(inShop), added: ["a.ts", "b.ts", "src/c.ts"].map(inShop), deleted: ["old.ts", "older.ts"].map(inShop) }]);
});

it("has another mark after each change, also of a row or of what was taken back, and else the same", async () => {
  const marks = [await records.mark(record)];
  row(2, "assistant", { time: {}, content: [shell("running", "make")] });
  marks.push(await records.mark(record));
  store.run("UPDATE session_message SET data = ? WHERE seq = 2", [JSON.stringify({ time: { completed: 5 }, content: [shell("completed", "make")] })]);
  marks.push(await records.mark(record));
  store.run("UPDATE session_v2 SET revert = ?", [JSON.stringify({ messageID: "msg_1" })]);
  marks.push(await records.mark(record));
  expect(new Set(marks).size).toBe(4);
  expect(await records.mark(record)).toBe(marks[3]!);
});

it("does not go on from a message that was taken back", async () => {
  row(2, "user", { text: "wrong" });
  const { after } = (await records.read(record))!;
  store.run("UPDATE session_v2 SET revert = ?", [JSON.stringify({ messageID: "msg_2" })]);
  expect(await records.read(record, { after })).toBeNull();
  expect((await records.read(record))!.entries.map(({ id }) => id)).toEqual(["1.0"]);
});

it("looks as far back again after a message was taken back, though only its last turn was asked for meanwhile", async () => {
  row(2, "assistant", { time: { completed: 5 }, finish: "stop", content: [{ type: "tool", id: "c1", name: "shell", state: { status: "completed", input: { command: "make" }, metadata: { status: "running", shellID: "sh_1" }, content: [] } }] });
  for (let seq = 3; seq < 60; seq++) row(seq, "user", { text: `${seq}` });
  const all = async (): Promise<unknown> => (await records.work!(record, true)).tasks().map(({ title }) => title);
  expect(await all()).toEqual(["make"]);
  store.run("UPDATE session_v2 SET revert = ?", [JSON.stringify({ messageID: "msg_59" })]);
  await records.work!(record);
  expect(await all()).toEqual(["make"]);
});

it("reads a long conversation page by page", async () => {
  for (let seq = 2; seq < 100; seq++) row(seq, "user", { text: `${seq}` });
  const seen: string[] = [];
  for (let before: string | undefined; ;) {
    const page = (await records.read(record, before === undefined ? {} : { before }))!;
    seen.unshift(...page.entries.map(({ id }) => id));
    if (page.before === null) break;
    before = page.before;
  }
  expect(seen).toEqual(Array.from({ length: 99 }, (_, at) => `${at + 1}.0`));
});

it("finds the conversation of a helper by its id, and of nobody else's", async () => {
  store.run("INSERT INTO session_v2 VALUES ('ses_2', NULL, '/shop', 'ses_1'), ('ses_3', NULL, '/shop', 'ses_2')");
  store.run("INSERT INTO session_message VALUES ('msg_1', 'ses_2', 'user', 1, ?)", [JSON.stringify({ text: "Read the till" })]);
  const its = await records.helper!(record, "ses_2");
  expect((await records.read(its!))!.entries).toMatchObject([{ type: "user", text: "Read the till" }]);
  expect([await records.helper!(record, "ses_3"), await records.helper!(record, "ses_1"), await records.helper!(record, "sh_1")]).toEqual([null, null, null]);
});

it("knows a command and a helper that go on after their turn until it is told that each has ended", async () => {
  const started = (name: string, metadata: Json): Json => ({ type: "tool", id: name, name, state: { status: "completed", input: {}, content: [], metadata: { status: "running", ...metadata } } });
  const goesOn = async (): Promise<unknown> => (await records.work!(record)).goesOn().background, ended = (seq: number, metadata: Json): void => row(seq, "synthetic", { metadata: { state: "completed", ...metadata }, text: "done" });
  row(2, "assistant", { time: { completed: 5 }, finish: "tool-calls", content: [shell("completed", "make"), started("shell", { shellID: "sh_1" }), started("subagent", { sessionID: "ses_2" })] });
  row(3, "assistant", { time: { completed: 6 }, finish: "stop", content: [{ type: "text", text: "Two go on" }] });
  expect(await goesOn()).toBe(true);
  // what follows an answer that is still written is told once that is whole
  row(4, "assistant", { time: {}, content: [shell("running", "wait")] });
  ended(5, { source: "shell", shellID: "sh_1", jobID: "sh_1", exit: 3 });
  const states = async (): Promise<string[]> => (await records.work!(record, true)).tasks().map(({ id, state }) => `${id} ${state}`);
  expect(await states()).toEqual(["ses_2 runs", "sh_1 runs"]);
  store.run("UPDATE session_message SET data = ? WHERE seq = 4", [JSON.stringify({ time: { completed: 6 }, content: [shell("completed", "wait")] })]);
  expect(await states()).toEqual(["ses_2 runs", "sh_1 failed"]);
  // a command of the person's own begins no turn
  row(6, "shell", { command: "ls", output: { output: "a.ts" } });
  expect(await goesOn()).toBe(true);
  ended(7, { source: "subagent", childID: "ses_2" });
  expect(await goesOn()).toBeUndefined();
  // a message that gets in on the way of a turn is no other turn
  row(8, "user", { text: "and then" });
  row(9, "assistant", { time: { completed: 7 }, finish: "tool-calls", content: [started("shell", { shellID: "sh_3" })] });
  row(10, "user", { text: "faster" });
  row(11, "assistant", { time: { completed: 9 }, finish: "stop", content: [{ type: "text", text: "It runs" }] });
  expect(await goesOn()).toBe(true);
  // what was taken back has started nothing
  store.run("UPDATE session_v2 SET revert = ?", [JSON.stringify({ messageID: "msg_8" })]);
  expect([await goesOn(), await states()]).toEqual([undefined, ["ses_2 done", "sh_1 failed"]]);
  store.run("UPDATE session_v2 SET revert = NULL");
  expect([await goesOn(), await states()]).toEqual([true, ["sh_3 runs", "ses_2 done", "sh_1 failed"]]);
  // nobody waits for what an earlier turn started
  row(12, "user", { text: "go on" });
  expect(await goesOn()).toBeUndefined();
});

it("reads a conversation of OpenCode 1, whose messages have their words in rows of their own", async () => {
  const path = join(mkdtempSync(join(tmpdir(), "opencode-")), "first.db"), old = new Database(path), record = `${path}#ses_1`;
  old.run("CREATE TABLE session (id TEXT, revert TEXT, directory TEXT, parent_id TEXT, title TEXT, time_updated INTEGER)");
  old.run("CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT)");
  old.run("CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, time_created INTEGER, data TEXT)");
  old.run("INSERT INTO session VALUES ('ses_1', NULL, '/shop', NULL, 'The till', 7)");
  let made = 0;
  const says = (id: string, at: number, data: Json, ...parts: Json[]): void => { old.run("INSERT INTO message VALUES (?, 'ses_1', ?, ?)", [id, at, JSON.stringify({ time: { created: at }, ...data })]); for (const part of parts) old.run("INSERT INTO part VALUES (?, ?, ?, ?)", [`prt_${++made}`, id, at, JSON.stringify(part)]); };
  const tool = (status: string, more: Json): Json => ({ type: "tool", callID: "c1", tool: "bash", state: { status, input: { command: "make" }, ...more } });
  // both of one millisecond
  says("msg_1", 1_000, { role: "user" }, { type: "text", text: "build it" }, { type: "text", text: "<file>", synthetic: true });
  says("msg_2", 1_000, { role: "assistant" }, { type: "step-start" }, { type: "text", text: "I build it" }, tool("running", {}));
  const first = (await records.read(record))!;
  expect(first.entries).toMatchObject([{ type: "user", text: "build it" }, { type: "text", text: "I build it" }, { type: "tool", summary: "make", ok: null }]);
  const marks = [await records.mark(record)];
  old.run("UPDATE part SET data = ? WHERE id = 'prt_5'", [JSON.stringify(tool("completed", { output: "built" }))]);
  old.run("UPDATE message SET data = ? WHERE id = 'msg_2'", [JSON.stringify({ role: "assistant", modelID: "big-pickle", tokens: { input: 200, output: 50, cache: { read: 1_000, write: 0 } }, time: { created: 1_000, completed: 1_500 }, finish: "stop" })]);
  marks.push(await records.mark(record));
  expect(new Set(marks).size).toBe(2);
  const next = (await records.read(record, { after: first.after }))!;
  expect(next.entries).toMatchObject([{ text: "I build it" }, { id: first.entries[2]!.id, ok: true }]);
  expect(await records.detail(record, first.entries[2]!.id)).toEqual({ given: { command: "make" }, answer: "built" });
  expect(await records.first!(record)).toBe("build it");
  // the program itself names its conversation, which is looked for in the tables of then too
  const had = process.env["OPENCODE_DB"], asks = { folder: "/shop", processes: [], session: undefined } as unknown as Parameters<typeof selected>[0];
  process.env["OPENCODE_DB"] = path;
  try {
    expect(await selected(asks, "ses_1")).toBe(`${realpathSync(path)}#ses_1`);
    expect(await records.of(asks)).toEqual([`${realpathSync(path)}#ses_1`]);
  } finally { if (had === undefined) delete process.env["OPENCODE_DB"]; else process.env["OPENCODE_DB"] = had; }
  // its last answer began with the turn, and took half a second
  expect((await records.work!(record, true)).worked).toBe(500);
  expect(await records.ran!(record)).toEqual({ model: "big-pickle", tokens: 1_200 });
  // its words come a moment after it
  says("msg_3", 2_000, { role: "user" }, { type: "text", text: "<file>", synthetic: true });
  const bare = (await records.read(record, { after: next.after }))!;
  expect(bare.entries).toEqual([]);
  old.run("INSERT INTO part VALUES ('prt_99', 'msg_3', 2000, ?)", [JSON.stringify({ type: "text", text: "wrong" })]);
  const begun = (await records.read(record, { after: bare.after }))!;
  expect(begun.entries).toMatchObject([{ text: "wrong" }]);
  old.run("INSERT INTO part VALUES ('prt_991', 'msg_3', 2000, ?)", [JSON.stringify({ type: "file", filename: "till.png" })]);
  expect((await records.read(record, { after: begun.after }))!.entries).toMatchObject([{ text: "wrong", files: ["till.png"] }]);
  // another model answers it, and has counted nothing yet
  says("msg_4", 2_000, { role: "assistant", modelID: "small-pickle" });
  expect(await records.ran!(record)).toEqual({ model: "small-pickle" });
  says("msg_5", 2_001, { role: "assistant", modelID: "big-pickle" });
  expect(await records.ran!(record)).toEqual({ model: "big-pickle" });
  old.run("DELETE FROM message WHERE id = 'msg_5'");
  old.run("DELETE FROM message WHERE id = 'msg_4'");
  // a summary has its text once it is done
  says("msg_6", 2_002, { role: "assistant", summary: true });
  const shortens = (await records.read(record))!;
  // also where somebody has sent something meanwhile
  for (let n = 1; n < 8; n += 1) says(`msg_7${n}`, 2_002 + n, { role: "user" }, { type: "text", text: `and then ${n}` });
  const meanwhile = (await records.read(record, { after: shortens.after }))!, mark = await records.mark(record);
  old.run("INSERT INTO part VALUES ('prt_992', 'msg_6', 2002, ?)", [JSON.stringify({ type: "text", text: "The gist" })]);
  old.run("UPDATE message SET data = ? WHERE id = 'msg_6'", [JSON.stringify({ role: "assistant", summary: true, time: { created: 2_002, completed: 2_003 } })]);
  // it stands before what was told already, which a page of its own says
  expect(await records.mark(record)).not.toBe(mark);
  expect(await records.read(record, { after: meanwhile.after })).toBeNull();
  const anew = (await records.read(record))!;
  expect(anew.entries.slice(-8)).toMatchObject([{ type: "note", of: "summary", text: "The gist" }, ...[1, 2, 3, 4, 5, 6, 7].map((n) => ({ text: `and then ${n}` }))]);
  expect(await records.read(record, { after: anew.after })).not.toBeNull();
  old.run("DELETE FROM message WHERE id = 'msg_6' OR id LIKE 'msg_7%'");
  old.run("UPDATE session SET revert = ?", [JSON.stringify({ messageID: "msg_3" })]);
  expect((await records.read(record))!.entries).toHaveLength(3);
  expect(await records.about(record)).toEqual({ resume: "ses_1", folder: "/shop", title: "The till", at: 7 });
  old.close();
});
