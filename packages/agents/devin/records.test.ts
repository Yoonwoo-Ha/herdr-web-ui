import { Database } from "bun:sqlite";
import { beforeEach, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Entry } from "../../wire/v1.ts";
import { itself } from "../homes.fixture.ts";
import type { Json } from "../jsonl.ts";
import { heldBy, knownIn } from "./locks.ts";
import { records } from "./records.ts";

const root = mkdtempSync(join(tmpdir(), "devin-")), file = join(root, "cli", "sessions.db"), locks = join(root, "cli", "session_locks"), record = `${file}#red-fox`;
mkdirSync(locks, { recursive: true });
process.env["DEVIN_SESSIONS_DIR"] = root;
const store = new Database(file);
// each message is a write of its own, and nobody reads them after the machine went down
store.run("PRAGMA synchronous = OFF");
// as Devin CLI 3000.18.13 makes them
store.run(`CREATE TABLE sessions (id TEXT PRIMARY KEY, working_directory TEXT NOT NULL, backend_type TEXT NOT NULL, model TEXT NOT NULL, agent_mode TEXT NOT NULL, created_at INTEGER NOT NULL, last_activity_at INTEGER NOT NULL, title TEXT,
  main_chain_id INTEGER, shell_last_seen_index INTEGER DEFAULT 0, cogs_json TEXT, workspace_dirs TEXT, hidden INTEGER NOT NULL DEFAULT 0, metadata TEXT)`);
store.run(`CREATE TABLE message_nodes (row_id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, node_id INTEGER NOT NULL, parent_node_id INTEGER, chat_message TEXT NOT NULL, created_at INTEGER NOT NULL, metadata TEXT,
  FOREIGN KEY (session_id) REFERENCES sessions(id), UNIQUE(session_id, node_id))`);
store.run("CREATE TABLE subagent_heads (session_id TEXT NOT NULL, agent_id TEXT NOT NULL, chain_node_id INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (session_id, agent_id), FOREIGN KEY (session_id) REFERENCES sessions(id))");

const session = (id: string, folder = "/shop", title: string | null = "Mend the cart", hidden = 0): void => {
  store.run("INSERT INTO sessions (id, working_directory, backend_type, model, agent_mode, created_at, last_activity_at, title, workspace_dirs, hidden) VALUES (?, ?, 'windsurf', 'swe', 'normal', 1, 1798602113, ?, '[]', ?)", [id, folder, title, hidden]);
};
let node = 0, minute = 0;
/** Another message behind `parent`, or behind the last one; its number. */
const put = (role: string, content: unknown, { parent = node === 0 ? null : node - 1, id, more, over, session = "red-fox", ...message }: Json = {}): number => {
  const { metadata, ...rest } = message, written = { message_id: id ?? `m${node}`, role, content, ...rest, metadata: { is_user_input: role === "user" ? true : null, request_id: null, created_at: new Date(Date.UTC(2026, 11, 30, 3, minute++)).toISOString(), extensions: more, telemetry: { source: role, operation: "unknown" }, ...metadata as Json } };
  store.run("INSERT INTO message_nodes (session_id, node_id, parent_node_id, chat_message, created_at, metadata) VALUES (?, ?, ?, ?, 1, ?)", [session, node, parent, JSON.stringify(written), JSON.stringify(over ?? null)]);
  return node++;
};
const ends = (at: number, id = "red-fox"): void => { store.run("UPDATE sessions SET main_chain_id = ? WHERE id = ?", [at, id]); };
const said = (text: string, more: Json = {}): number => put("user", text, { ...more, metadata: { telemetry: { source: "user", operation: "unknown" } }, more: { "chisel/client-message-id": "c", ...more["more"] } });
const call = (id: string, name: string, input: Json): Json => ({ id, name, arguments: input, index: 0, kind: "function" });
/** What a model answers: with calls, it is written as soon as it is there, and once more when these have their answers. */
const answers = (content: string, calls: Json[] = [], more: Json = {}): number =>
  put("assistant", content, { tool_calls: calls, ...more, metadata: { request_id: "r", generation_model: "swe-2-flash-medium", response_dimensions: [{ uid: "model", kind: { Metric: { value: "SWE-2 Flash Medium" } } }], metrics: { context_input_tokens: 15_000 }, telemetry: { source: "assistant", operation: "inference" } } });
const tool = (id: string, name: string, content: string, more: Json = {}, success = true): number =>
  put("tool", content, { tool_call_id: id, more: { "chisel/tool_result_meta": { success, ...more["why"] && { failure_reason: more["why"] } }, ...more["more"] }, metadata: { telemetry: { source: "tool_result", operation: name } } });
const ran = (id: string, text: string, exit_code = 0): number => tool(id, "exec", `Output from command in shell 1a:\n${text}\n\nExit code: ${exit_code}`, { more: { "chisel/terminal_output": { text, exit: { terminal_id: "1a", exit_code } } } });
const system = (content: string, source = "system", more: Json = {}): number => put("system", content, { ...more, metadata: { telemetry: { source, operation: "unknown" }, ...more["metadata"] } });
const copyOf = (at: number, more: Json = {}): Json => ({ over: { summarized_from: null, ...more, extensions: { "compact/prior_node_ids": [at] } } });
const told = (entries: readonly Entry[]): string[] => entries.map((entry) => `${entry.id} ${"text" in entry ? entry.text : entry.type === "tool" ? `${entry.summary}: ${entry.ok}` : entry.type}`);

beforeEach(() => {
  for (const table of ["message_nodes", "subagent_heads", "sessions"]) store.run(`DELETE FROM ${table}`);
  node = minute = 0;
  session("red-fox");
  put("system", "<system_info>\nPlatform: linux\n</system_info>");
  put("system", "<rules>Use tabs</rules>");
});

it("tells a step while its tools are at work, and in the same place when they have answered", async () => {
  ends(said("list it"));
  const first = answers("I will.", [call("a", "exec", { command: "ls" })], { thinking: { thinking: "Easy.", signature: "" }, id: "step" });
  const open = (await records.read(record))!;
  expect(told(open.entries)).toEqual(["2.0 list it", "3.1 Easy.", "3.2 I will.", "3.3 ls: null"]);
  expect(open.runs).toEqual({ model: { id: "swe-2-flash-medium", name: "SWE-2 Flash Medium" } });
  expect([...(await records.work!(record) as unknown as { calls: Map<string, string> }).calls]).toEqual([["a", "exec"]]);
  answers("I will.", [call("a", "exec", { command: "ls" })], { thinking: { thinking: "Easy.", signature: "" }, id: "step", parent: first - 1 });
  ends(ran("a", "no such file\n", 2));
  const next = (await records.read(record, { after: open.after }))!;
  expect(told(next.entries)).toEqual(["3.1 Easy.", "3.2 I will.", "3.3 ls: false"]);
  expect(await records.detail(record, "3.3")).toEqual({ given: { command: "ls" }, answer: "no such file", call: "a" });
  ends(answers("Nothing there."));
  expect((await records.read(record, { after: next.after }))!.entries).toMatchObject([{ id: "6.1", text: "Nothing there.", ends: true }]);
  expect(await records.ran!(record)).toEqual({ model: "swe-2-flash-medium", tokens: 15_000 });
});

it("goes on after a message was taken back, and shows neither that nor a talk beside the conversation", async () => {
  said("one");
  const end = answers("First.");
  ends(end);
  said("two");
  ends(answers("Second."));
  const { after } = (await records.read(record))!, mark = await records.mark(record);
  ends(end);
  expect(await records.mark(record)).not.toBe(mark);
  expect(await records.read(record, { after })).toBeNull();
  expect(told((await records.read(record))!.entries)).toEqual(["2.0 one", "3.1 First."]);
  const last = said("three", { parent: end });
  ends(last);
  put("user", "What is 2 + 2?", { parent: last });
  answers("4");
  expect(told((await records.read(record))!.entries)).toEqual(["2.0 one", "3.1 First.", "6.0 three"]);
});

it("reads on through a summary and another mode, each message once and where it stood", async () => {
  said("build the shop");
  const end = answers("Built.");
  put("system", "You are a Summarizer", { parent: null });
  put("user", "Now summarize the conversation above", { metadata: { is_user_input: null } });
  answers("<summary>\nA shop.\n</summary>");
  put("system", "You are Devin", { parent: null, over: { is_system_prefix: true } });
  const summary = system("You are continuing work.\nSummary:\n<summary>\nA shop was built.\n</summary>\n", "compaction", { over: { summarized_from: end } });
  const asked = said("now a door");
  ends(answers("Here.", [], { id: "door" }));
  const before = (await records.read(record))!;
  expect(told(before.entries)).toEqual(["2.0 build the shop", "3.1 Built.", `${summary}.0 A shop was built.`, `${asked}.0 now a door`, `${asked + 1}.1 Here.`]);
  expect(before.entries[2]).toMatchObject({ type: "note", of: "summary" });
  put("system", "You are Devin", { parent: null, over: { is_system_prefix: true } });
  system("<summary>\nA shop was built.\n</summary>", "compaction", copyOf(summary, { summarized_from: end }));
  said("now a door", copyOf(asked));
  answers("Here.", [], { id: "door", ...copyOf(asked + 1) });
  ends(said("and a window"));
  const after = (await records.read(record, { after: before.after }))!;
  expect(told(after.entries)).toEqual([`${node - 1}.0 and a window`]);
  expect(told((await records.read(record))!.entries)).toEqual([...told(before.entries), `${node - 1}.0 and a window`]);
});

it("tells a command of bash mode as one, once it has ended", async () => {
  ends(put("user", "make", { metadata: { telemetry: { source: "user", operation: "unknown" } } }));
  const { after, entries } = (await records.read(record))!;
  expect(told(entries)).toEqual(["2.0 make"]);
  put("assistant", "", { tool_calls: [call("b", "exec", { command: "make", login: true })] });
  ends(ran("b", "built\n"));
  expect((await records.read(record, { after }))!.entries).toMatchObject([{ id: "2.0", type: "user", text: "! make" }, { type: "note", of: "output", text: "built" }]);
});

it("tells the typed name of a skill in the place of its text, and nothing that Devin says by itself", async () => {
  said('<skill name="tidy" status="running">\nMuch text only the cart\n</skill>', { more: { "chisel/acp-content-blocks": [{ type: "text", text: "/tidy only the cart" }] } });
  put("user", "Keep going until the goal is met", { metadata: { is_user_input: null } });
  ends(system("<available_skills>\n- tidy\n</available_skills>", "skills"));
  expect(told((await records.read(record))!.entries)).toEqual(["2.0 /tidy only the cart"]);
  expect(await records.first!(record)).toBeNull();
  expect((await records.about(record))).toEqual({ resume: "red-fox", folder: "/shop", title: "Mend the cart", at: 1798602113000 });
});

it("follows what goes on in the background, which a message on the way begins no turn for", async () => {
  said("test it");
  answers("", [call("a", "exec", { command: "bun test" })]);
  tool("a", "exec", "Command interrupted. Command running in background with ID: c10464");
  said("and look for a helper", { more: { "message/steer": true } });
  answers("", [call("b", "run_subagent", { title: "Read the list", task: "Read it", is_background: true })]);
  tool("b", "run_subagent", "Background subagent started with agent_id=7692be65. You can wait for it.", { more: { "subagent/agent_id": "7692be65" } });
  ends(answers("Started."));
  const work = await records.work!(record);
  expect(work.goesOn()).toEqual({ background: true, over: true });
  expect(work.tasks()).toMatchObject([{ id: "7692be65", title: "Read the list", kind: "helper", state: "runs" }, { id: "c10464", title: "bun test", kind: "command", state: "runs" }]);
  system("Background shell c10464 exited with code 1. Read its output if you have not yet.");
  ends(system("<subagent_completion_notification>\n[Background subagent with agent_id=7692be65 completed]\n\nThree things.\n</subagent_completion_notification>", "subagent_completion", { more: { "subagent/agent_id": "7692be65" } }));
  const now = await records.work!(record);
  // Devin goes on with it by itself
  expect(now.goesOn()).toEqual({});
  expect(now.tasks()).toMatchObject([{ id: "7692be65", state: "done" }, { id: "c10464", state: "failed" }]);
  expect((await records.read(record))!.entries.at(-1)).toMatchObject({ type: "note", of: "task", text: "Three things." });

  put("system", "You are a subagent of Devin", { parent: null });
  put("user", "Read it", { metadata: { telemetry: { source: "subagent_task", operation: "prompt" } } });
  store.run("INSERT INTO subagent_heads VALUES ('red-fox', '7692be65', ?, 1)", [answers("Three things.")]);
  const helper = (await records.helper!(record, "7692be65"))!;
  expect(helper).toBe(`${record}/7692be65`);
  expect(told((await records.read(helper))!.entries).map((line) => line.replace(/^\S+ /, ""))).toEqual(["Read it", "Three things."]);
  expect([await records.about(helper), await records.helper!(record, "none"), await records.helper!(helper, "7692be65")]).toEqual([null, null, null]);
});

it("tells the files of a turn with their lines, and nothing of one that was turned down", async () => {
  const wrote = (id: string, name: string, done: Json): number => tool(id, name, "Done", { more: { "chisel/file_operations": [done] } });
  said("mend it");
  answers("", [call("a", "edit", { file_path: "/shop/price.ts" }), call("b", "write", { file_path: "/shop/b.ts" }), call("c", "write_plan", { title: "Mend", plan: "# Mend" }), call("t", "todo_write", { todos: [{ content: "Mend", status: "in_progress" }, { content: "Test", status: "pending" }] })]);
  wrote("a", "edit", { operation: "edit", file_path: "/shop/price.ts", prev_contents: "1\n2\n", new_contents: "1\n3\n4\n" });
  wrote("b", "write", { operation: "create", file_path: "/shop/b.ts", contents: "b\n" });
  wrote("c", "write_plan", { operation: "create", file_path: "/home/sam/.devin/plans/plan-1.md", contents: "# Mend\n" });
  tool("t", "todo_write", "Todos have been modified successfully.");
  answers("Mended.");
  said("go on");
  const plan = answers("", [call("d", "exit_plan_mode", { plan: "Mend it all" }), call("e", "write", { file_path: "/shop/c.ts" })]);
  tool("d", "exit_plan_mode", "Tool execution was rejected by the user", { why: { Rejected: { interactive: true } } }, false);
  ends(tool("e", "write", "Tool call canceled because another tool call was rejected", { why: "Canceled" }, false));
  const { entries } = (await records.read(record, { files: true }))!;
  expect(entries.filter(({ type }) => type === "files")).toMatchObject([{ changed: ["/shop/price.ts", "/shop/b.ts"], added: ["/shop/b.ts"], lines: [{ added: 2, removed: 1 }, { added: 1, removed: 0 }] }]);
  expect(entries.slice(-2)).toMatchObject([{ name: "exit_plan_mode", ok: false }, { name: "write", ok: false }]);
  expect((await records.detail(record, `${plan}.1`))?.given).toEqual({ plan: "Mend it all", planFilePath: "/home/sam/.devin/plans/plan-1.md" });
  const work = await records.work!(record, true);
  expect(work.plan).toMatchObject([{ title: "Mend", state: "now" }, { title: "Test", state: "open" }]);
  expect(work.goesOn()).toEqual({ over: true });
});

it("reads a long conversation page by page, no call apart from its answer", async () => {
  store.transaction(() => { for (let at = 0; at < 100; at++) { answers("", [call(`${at}`, "exec", { command: `step ${at}` })]); ends(ran(`${at}`, "ok\n")); } })();
  const seen: Entry[] = [];
  for (let before: string | null | undefined; before !== null;) {
    const page: { entries: Entry[]; before: string | null } = (await records.read(record, before === undefined ? {} : { before }))!;
    seen.unshift(...page.entries);
    before = page.before;
  }
  expect(seen.map((entry) => entry.type === "tool" && entry.ok ? entry.summary : null)).toEqual(Array.from({ length: 100 }, (_, at) => `step ${at}`));
});

it("lists the named conversation first, then those of the folder, and none that is hidden", async () => {
  for (const [id, folder, hidden] of [["old-owl", "/yard", 0], ["shy-cat", "/shop", 1]] as const) session(id, folder, null, hidden);
  const ids = async (argv: string[]): Promise<string[]> => (await records.of({ folder: "/shop", processes: [{ pid: 999_999_999, argv }], session: null })).map((path) => path.slice(file.length + 1));
  expect(await ids(["devin"])).toEqual(["red-fox", "old-owl"]);
  expect(await ids(["devin", "--resume=old-owl"])).toEqual(["old-owl", "red-fox"]);
  ends(said("Where is the cart?\nAnd the shop?"));
  store.run("UPDATE sessions SET title = NULL");
  expect([await records.first!(record), (await records.about(record))?.title, await records.about(`${file}#old-owl`)]).toEqual(["Where is the cart? And the shop?", "Where is the cart? And the shop?", null]);
});

it("keeps what was said first as a conversation grows, and looks for it again where somebody went back", async () => {
  // one of its own: what is known of a conversation counts for as long as it has the same messages
  const own = "blue-jay", first = (): Promise<string | null> => records.first!(`${file}#${own}`), says = (text: string, parent: number | null = node - 1): void => ends(said(text, { session: own, parent }), own);
  session(own);
  says("/plan", null);
  expect(await first()).toBeNull();
  says("Mend the cart");
  expect(await first()).toBe("Mend the cart");
  answers("Mended.", [], { session: own });
  says("Now the door");
  expect(await first()).toBe("Mend the cart");
  says("Paint the shop", null);
  expect(await first()).toBe("Paint the shop");
  // words that turn out to be a command of bash mode
  ends(put("user", "make", { session: own, parent: null, metadata: { telemetry: { source: "user", operation: "unknown" } } }), own);
  expect(await first()).toBe("make");
  put("assistant", "", { session: own, tool_calls: [call("b", "exec", { command: "make", login: true })] });
  put("tool", "built", { session: own, tool_call_id: "b", metadata: { telemetry: { source: "tool_result", operation: "exec" } } });
  says("Sweep the yard");
  expect(await first()).toBe("Sweep the yard");
});

it.skipIf(process.platform === "win32")("knows a pane's conversation by the lock of its process, also before anything was said there", async () => {
  await using devin = Bun.spawn(["sleep", "60"]);
  await using other = Bun.spawn(["sleep", "60"]);
  const pane = { folder: "/shop", processes: [{ pid: devin.pid, argv: ["devin"] }], session: null }, lock = (id: string, pid: number): string => { const path = join(locks, `${id}.lock`); writeFileSync(path, `${pid}\n`); return path; };
  expect(await records.own!(pane, [], true)).toBeUndefined();
  const held = lock("red-fox", devin.pid);
  lock("old-owl", other.pid);
  expect(await records.own!(pane, [], true)).toBe(record);
  expect(await records.own!({ ...pane, past: true }, [], true)).toBeUndefined();
  expect(await heldBy(locks, [...pane.processes, { pid: other.pid, argv: [] }], true)).toBeNull();
  // the file of one that had this number before stays there when it has ended, and one whose process is gone tells nothing
  const before = Date.now() / 1_000 - 3_600;
  utimesSync(held, before, before);
  expect(await records.own!(pane, [], true)).toBeUndefined();
  expect(await heldBy(locks, [{ pid: 999_999_999, argv: ["devin"] }], true)).toBeUndefined();
  rmSync(held);
  lock("new-hen", devin.pid);
  expect(await records.own!(pane, [], true)).toEqual({ begun: `${file}#new-hen` });
  for (const id of ["old-owl", "new-hen"]) rmSync(join(locks, `${id}.lock`));
});

it.skipIf(process.platform === "win32")("finds the process below the one in the pane that has the lock", async () => {
  const folder = mkdtempSync(join(tmpdir(), "devin-")), program = join(folder, "devin");
  symlinkSync("/bin/sh", program);
  writeFileSync(join(folder, "acp"), "read line\n");
  await using child = Bun.spawn([program, "acp"], { cwd: folder, stdin: "pipe", stdout: "ignore" });
  await using other = Bun.spawn(["/bin/sh", "acp"], { cwd: folder, stdin: "pipe", stdout: "ignore" });
  for (const one of [child, other]) itself(one);
  mkdirSync(join(folder, "locks"));
  writeFileSync(join(folder, "locks", "red-fox.lock"), `${child.pid}\n`);
  writeFileSync(join(folder, "locks", "old-owl.lock"), `${other.pid}\n`);
  expect(await heldBy(join(folder, "locks"), [{ pid: process.pid, argv: ["devin"] }], true)).toBe("red-fox");
  expect(await heldBy(join(folder, "locks"), [{ pid: other.pid, argv: ["devin"] }], true)).toBe("old-owl");
  rmSync(folder, { recursive: true });
});

it("reads from what ps says who is above whom, and since when it runs", () => {
  const now = 1_000_000_000;
  expect([...knownIn("  812   800    01:05 /Users/sam/.local/share/devin/cli/_versions/3000.18.13/bin/devin acp --process-model=in-process\n  900   800 1-02:00:00 /bin/zsh -c devin\n", now)])
    .toEqual([[812, { above: 800, began: now - 65_000, holds: true }], [900, { above: 800, began: now - 93_600_000, holds: false }]]);
});
