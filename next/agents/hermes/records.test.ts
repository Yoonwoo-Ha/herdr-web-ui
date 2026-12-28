import { Database } from "bun:sqlite";
import { beforeEach, expect, it } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Entry } from "../../protocol/v1.ts";
import { records } from "./records.ts";

const file = join(mkdtempSync(join(tmpdir(), "hermes-")), "state.db"), record = `${file}#one`;
const store = new Database(file);
store.run("CREATE TABLE messages (id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, content TEXT, tool_call_id TEXT, tool_calls TEXT, timestamp REAL, active INTEGER DEFAULT 1, compacted INTEGER DEFAULT 0)");
const row = (role: string, content: string, call: string | null = null, calls: string | null = null): void => {
  store.run("INSERT INTO messages (session_id, role, content, tool_call_id, tool_calls, timestamp) VALUES ('one', ?, ?, ?, ?, 1798047244.5)", [role, content, call, calls]);
};
const terminal = (id: string, command: string): string => JSON.stringify([{ id, function: { name: "terminal", arguments: JSON.stringify({ command }) } }]);

beforeEach(() => { store.run("DELETE FROM messages"); });

it("tells a call again once its answer has come, and nothing of what was taken back", async () => {
  row("user", "build it");
  row("assistant", "I will.", null, terminal("a", "make"));
  const first = (await records.read(record))!;
  expect(first.entries).toMatchObject([{ id: "1.0", at: 1798047244500, text: "build it" }, { id: "2.0", text: "I will." }, { id: "2.1", summary: "make", ok: null }]);
  row("tool", JSON.stringify({ output: "no rule", exit_code: 2, error: null }), "a");
  expect(await records.first!(record)).toBe("build it");
  store.run("UPDATE messages SET content = '/model opus' WHERE id = 1");
  expect(await records.first!(record)).toBeNull();
  row("user", "Build the cart");
  expect(await records.first!(record)).toBe("Build the cart");
  store.run("DELETE FROM messages WHERE content = 'Build the cart'");
  store.run("UPDATE messages SET content = 'build it' WHERE id = 1");
  const next = (await records.read(record, { after: first.after }))!;
  expect(next.entries.at(-1)).toMatchObject({ id: "2.1", ok: false });
  expect(await records.detail(record, "2.1")).toEqual({ given: { command: "make" }, answer: "no rule" });
  const mark = await records.mark(record);
  row("user", "wrong");
  expect(await records.mark(record)).not.toBe(mark);
  const { after } = (await records.read(record, { after: next.after }))!;
  store.run("UPDATE messages SET active = 0 WHERE id = 4");
  expect(await records.read(record, { after })).toBeNull();
  expect((await records.read(record))!.entries.map(({ id }) => id)).toEqual(["1.0", "2.0", "2.1"]);
});

it("tells which files a turn changed once it is over, wherever reading began", async () => {
  const edit = (id: string, name: string, path: string): string => JSON.stringify([{ id, function: { name, arguments: JSON.stringify({ path }) } }]);
  row("user", "build it");
  row("assistant", "", null, edit("a", "write_file", "/shop/a.ts"));
  row("tool", JSON.stringify({ bytes_written: 3 }), "a");
  row("assistant", "", null, edit("b", "patch", "/shop/not.ts"));
  row("tool", `${JSON.stringify({ error: "no match" })}\n\n[Subdirectory context discovered: shop/AGENTS.md]\nUse tabs`, "b");
  row("assistant", "", null, edit("c", "patch", "b.ts"));
  row("tool", JSON.stringify({ success: true, files_modified: ["/shop/b.ts", "/shop/old.ts", "/shop/by.ts", "/shop/c.ts", "/shop/gone.ts"], files_deleted: ["/shop/gone.ts"], files_created: ["/shop/by.ts"], diff: "--- a//shop/b.ts\n+++ b//shop/b.ts\n# Moved: /shop/old.ts -> /shop/by.ts\n# Moved: /shop/by.ts -> /shop/c.ts" }), "c");
  // it stood there already
  row("assistant", "", null, edit("d", "patch", "/shop/not.ts"));
  row("tool", JSON.stringify({ success: true, no_change: true, files_modified: ["/shop/not.ts"] }), "d");
  const { entries, after } = (await records.read(record, { files: true }))!;
  expect(entries.some(({ type }) => type === "files")).toBe(false);
  row("assistant", "Done");
  expect((await records.read(record, { after, files: true }))!.entries).toMatchObject([{ text: "Done" }, { type: "files", changed: ["/shop/a.ts", "/shop/b.ts", "/shop/gone.ts", "/shop/old.ts", "/shop/by.ts", "/shop/c.ts"], added: ["/shop/by.ts", "/shop/c.ts"], deleted: ["/shop/gone.ts", "/shop/old.ts"] }]);
});

it("reads a long conversation page by page, no call apart from its answer", async () => {
  for (let at = 0; at < 100; at++) {
    row("assistant", "", null, terminal(`${at}`, `step ${at}`));
    row("tool", "{}", `${at}`);
  }
  const seen: Entry[] = [];
  for (let before: string | null | undefined; before !== null;) {
    const page: { entries: Entry[]; before: string | null } = (await records.read(record, before === undefined ? {} : { before }))!;
    seen.unshift(...page.entries);
    before = page.before;
  }
  expect(seen.map((entry) => entry.type === "tool" && entry.ok ? entry.summary : null)).toEqual(Array.from({ length: 100 }, (_, at) => `step ${at}`));
});

it("tells a picture by its name, and a skill by the words that called it", async () => {
  row("user", "What is this?\n\n[Image attached at: /home/someone/cart.png]\n[screenshot]");
  row("user", '[IMPORTANT: The user has invoked the "tidy" skill, indicating they want you to follow its instructions. The full skill content is loaded below.]\n\nMuch text\n\nThe user has provided the following instruction alongside the skill invocation: only the cart');
  expect((await records.read(record))!.entries).toMatchObject([{ text: "What is this?", files: ["cart.png"] }, { text: "/tidy only the cart", files: [] }]);
});

it("tells a message that went as words though it begins with the sign of its shell as it was written", async () => {
  for (const text of ["\u200b!important: check it", "Look:\n!ls"]) row("user", text);
  expect((await records.read(record))!.entries).toMatchObject([{ text: "!important: check it" }, { text: "Look:\n!ls" }]);
});

it("tells what was called by way of another tool, and which service failed", async () => {
  const deferred = (id: string, calls: unknown): string => JSON.stringify([{ id, function: { name: "tool_call", arguments: JSON.stringify({ calls }) } }]);
  row("assistant", "", null, deferred("a", JSON.stringify([{ name: "terminal", arguments: { command: "make" } }])));
  row("tool", JSON.stringify({ results: [{ index: 0, data: {} }] }), "a");
  row("assistant", "", null, deferred("b", [{ name: "terminal", arguments: '{"command":"pwd"}' }]));
  row("tool", JSON.stringify({ results: [{ index: 0, error: { code: "TOOL_ERROR" } }] }), "b");
  expect((await records.read(record))!.entries).toMatchObject([{ name: "terminal", summary: "make", ok: true }, { name: "terminal", summary: "pwd", ok: false }]);
});

it("shows of code that it runs the first line", async () => {
  row("assistant", "", null, JSON.stringify([{ id: "a", function: { name: "execute_code", arguments: JSON.stringify({ code: "\n# count the files\nprint(40 + 2)" }) } }]));
  row("tool", "42", "a");
  // what another tool calls so may be anything, and would be taken for a file here
  row("assistant", "", null, JSON.stringify([{ id: "b", function: { name: "mcp_calc_read_python", arguments: JSON.stringify({ code: "foo.py" }) } }]));
  row("tool", "42", "b");
  expect((await records.read(record))!.entries).toMatchObject([{ name: "execute_code", summary: "# count the files", ok: true }, { name: "mcp_calc_read_python", summary: "mcp_calc_read_python", ok: true }]);
});
