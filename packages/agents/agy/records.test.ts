import { Database } from "bun:sqlite";
import { afterAll, expect, it } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Json } from "../jsonl.ts";
import { darwinLocks, forgetPresenceCache } from "./presence.ts";
import { BESIDE, records } from "./records.ts";

const folder = mkdtempSync(join(tmpdir(), "agy-"));
afterAll(() => rmSync(folder, { recursive: true }));

const TASK = "11111111-2222-3333-4444-555555555555/task-2", HELPER = "66666666-7777-8888-9999-000000000000", TIMES = "Created At: 2026-12-24T03:19:25+09:00\nCompleted At: 2026-12-24T03:19:26+09:00\n";
const calls = (step: number, name: string, args: Json = {}): Json => ({ step_index: step, type: "PLANNER_RESPONSE", status: "DONE", tool_calls: [{ name, args }] });
const answers = (step: number, content: string, status = "DONE"): Json => ({ step_index: step, type: "GENERIC", status, content });
/** What Antigravity tells its model, as 1.6.3 writes it. */
const told = (step: number, sender: string, text: string): Json => ({ step_index: step, type: "SYSTEM_MESSAGE", source: "SYSTEM", status: "DONE", content: `The following is a <SYSTEM_MESSAGE> not actually sent by the user. It is provided by the system as important information to pay attention to.\n\n<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-24T03:19:26+09:00 sender=${sender} priority=MESSAGE_PRIORITY_HIGH content=${text}\n</SYSTEM_MESSAGE>` });
const starts = [calls(1, "run_command", { CommandLine: "make test" }), answers(2, `Created At: 2026-12-24T03:18:29+09:00\nTool is running as a background task with task id: ${TASK}\nTask Description: make test`, "RUNNING"), { step_index: 3, type: "PLANNER_RESPONSE", status: "DONE", content: "The tests run." }];
const invokes = [calls(1, "invoke_subagent", { Role: "Reader" }), answers(2, `${TIMES}Created the following subagent: {\n  "conversationId": "${HELPER}"\n}`)];

/** Whether something goes on after each of the lines that follow the start. */
async function after(start: Json[], ...lines: Json[]): Promise<(boolean | string)[]> {
  const file = join(folder, crypto.randomUUID()), write = (line: Json): string => `${JSON.stringify(line)}\n`, seen: (boolean | string)[] = [];
  writeFileSync(file, [{ step_index: 0, type: "USER_INPUT", content: "<USER_REQUEST>\ngo\n</USER_REQUEST>" }, ...start].map(write).join(""));
  for (const line of [undefined, ...lines]) {
    if (line) appendFileSync(file, write(line));
    seen.push((await records.work!(file)).goesOn().background === true);
  }
  const [task] = (await records.work!(file)).tasks();
  return [...seen, ...task ? [task.state] : []];
}

it("keeps native Antigravity tool summaries ahead of paths and commands", async () => {
  const file = join(folder, crypto.randomUUID());
  const steps = [
    { step_index: 0, type: "USER_INPUT", content: "Check the notes." },
    calls(1, "view_file", { Path: "/work/notes.md", toolSummary: "Read the release notes" }),
    answers(2, "notes"),
    calls(3, "run_command", { CommandLine: "printf test", toolSummary: "Print a check" }),
    answers(4, "test"),
    calls(5, "view_file", { Path: "/work/other.md", toolSummary: "  " }),
    answers(6, "other"),
  ];
  writeFileSync(file, steps.map((line) => `${JSON.stringify(line)}\n`).join(""));
  const tools = (await records.read(file))?.entries.filter((entry) => entry.type === "tool") ?? [];
  expect(tools).toMatchObject([
    { summary: "Read the release notes", says: true },
    { summary: "Print a check", says: true },
    { summary: "/work/other.md" },
  ]);
  expect(tools[2]?.says).toBeUndefined();
  expect(await records.detail!(file, tools[0]!.id)).toMatchObject({ given: { path: "/work/notes.md", description: "Read the release notes" } });
});

it("finds the conversation of a helper beside its own, and that of nobody else", async () => {
  const at = (id: string): string => join(folder, id, ".system_generated/logs/transcript_full.jsonl"), own = at("own"), other = "77777777-7777-8888-9999-000000000000";
  for (const [path, lines] of [[own, invokes], [at(HELPER), [{ step_index: 0, type: "USER_INPUT", content: "Read the till" }]], [at(other), []]] as const) {
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, lines.map((line) => `${JSON.stringify(line)}\n`).join(""));
  }
  const its = await records.helper!(own, HELPER);
  expect((await records.read(its!))!.entries).toMatchObject([{ type: "user", text: "Read the till" }]);
  // whom it wrote to is no helper of it by that, as who made it is not one of a helper that reports
  appendFileSync(own, `${JSON.stringify(answers(3, `${TIMES}Message sent to "${other}".`))}\n`);
  expect([await records.helper!(own, other), await records.helper!(own, "own"), await records.helper!(at(HELPER), HELPER)]).toEqual([null, null, null]);
  // and one that ended long ago still is one
  appendFileSync(own, [told(4, HELPER, "Read."), ...Array.from({ length: 12 }, (_, i) => [answers(5 + 2 * i, `${TIMES}Tool is running as a background task with task id: own/task-${i}`, "RUNNING"), told(6 + 2 * i, `own/task-${i}`, `Task id "own/task-${i}" finished`)]).flat()].map((line) => `${JSON.stringify(line)}\n`).join(""));
  expect((await records.work!(own, true)).tasks().some(({ id }) => id === HELPER)).toBe(false);
  expect(await records.helper!(own, HELPER)).toBe(its);
});

it("knows a command that goes on after its turn until its end, however that is told", async () => {
  expect(await after(starts, told(4, TASK, "Background command is still running after 999s"), told(5, TASK, `Task id "${TASK}" finished with result:\nCommand exited with code 1`))).toEqual([true, true, false, "failed"]);
  const ends = async (text: string): Promise<unknown> => (await after(starts, told(4, TASK, `Task id "${TASK}" ${text}`))).at(-1);
  expect(await ends("finished with result:\nThe tool's output was truncated\n\n/tmp/log\nDuration: 9s\nCommand exited with code 2\nOutput:\n")).toBe("failed");
  expect(await ends("finished with result:\nDuration: 9s\nCommand exited with code 0\nOutput:\nCommand exited with code 1")).toBe("done");
  expect([await ends("failed with result:\nNo"), await ends("was canceled with result:\n")]).toEqual(["failed", "cancelled"]);
  for (const [end, how] of [[`Task "${TASK}" cancelled.`, "cancelled"], [`Task: ${TASK}\nStatus: DONE`, "done"]] as const) expect(await after(starts, answers(4, `${TIMES}Task: ${TASK}\nStatus: RUNNING`), answers(5, `${TIMES}${end}`))).toEqual([true, true, false, how]);
  expect(await after(starts, told(4, "system", "[Notice] All your subagents and background tasks have been stopped due to server restart."))).toEqual([true, false, "lost"]);
  // a file it reads may say the same
  expect(await after([calls(1, "read_file"), answers(2, `${TIMES}1: Created the following subagent: {"conversationId": "${HELPER}"}`)])).toEqual([false]);
});

it("knows a helper that goes on, also again by a message", async () => {
  expect(await after(invokes, told(3, "system", `Subagent ${HELPER} has gone idle. This was the subagent's most recent response:\nRead.`), calls(4, "send_message", { Recipient: HELPER, Message: "And now?" }), answers(5, `${TIMES}Message sent to "${HELPER}".`), told(6, "system", `Subagent ${HELPER} failed: no more tokens`))).toEqual([true, false, false, true, false, "failed"]);
  expect(await after(invokes, told(3, HELPER, "Read."), calls(4, "send_message", { Recipient: HELPER, Message: "And now?" }), answers(5, `${TIMES}Cannot send to a killed subagent`))).toEqual([true, false, false, false, "done"]);
  // one of an earlier turn, which is not read any more
  expect(await after([calls(1, "send_message", { Recipient: HELPER, Message: "And now?" }), answers(2, `${TIMES}Message sent to "${HELPER}".`)], told(3, HELPER, "Read."))).toEqual([true, false, "done"]);
  // what most of them end with, and what ends the others
  expect(await after(invokes, told(3, HELPER, "I read it all."))).toEqual([true, false, "done"]);
  expect(await after(invokes, told(3, "system", `Subagent "${HELPER}" has been explicitly canceled by the user.`))).toEqual([true, false, "cancelled"]);
  expect(await after(invokes, told(3, "system", `The subagent Reader with id "${HELPER}" encountered an error: none left`))).toEqual([true, false, "failed"]);
  expect(await after(invokes, calls(3, "manage_subagents", { Action: "list" }), calls(5, "manage_subagents", { Action: "kill", ConversationIds: [HELPER] }))).toEqual([true, true, false, "cancelled"]);
  expect(await after(invokes, calls(3, "manage_subagents", { Action: "kill_all" }))).toEqual([true, false, "cancelled"]);
});

it("does not wait for a server, for what comes back every few minutes, nor for a timer whose time has passed", async () => {
  const runs = answers(2, `${TIMES}Tool is running as a background task with task id: ${TASK}`, "RUNNING"), timer = (from: number): Json => ({ ...calls(1, "schedule", { DurationSeconds: 60, TimerCondition: "the build" }), created_at: new Date(from).toISOString() });
  expect(await after([calls(1, "run_command", { CommandLine: "bun dev", IsDaemon: true }), runs])).toEqual([false, "runs"]);
  // that it came back once is not its end
  expect(await after([calls(1, "schedule", { CronExpression: "*/5 * * * *" }), runs], told(3, TASK, "Look again"), answers(4, `${TIMES}Task "${TASK}" cancelled.`))).toEqual([false, false, false, "cancelled"]);
  expect(await after([calls(1, "schedule", { CronExpression: "*/5 * * * *" }), runs], told(3, TASK, "Look again"))).toEqual([false, false, "runs"]);
  expect(await after([timer(Date.now()), runs], told(3, TASK, "The time is up"))).toEqual([true, false, "done"]);
  expect(await after([timer(Date.now() - 120_000), runs])).toEqual([false]);
});

it("goes on while it waits for a word of its swarm, which is no task", async () => {
  const waits = [calls(1, "swarm_wait"), answers(2, `${TIMES}Waiting for a message that calls on you by name, or on @all posted after #3.`)];
  expect(await after(waits, told(3, "[swarm]", "#4 Reader: done"), { step_index: 4, type: "PLANNER_RESPONSE", status: "DONE", content: "All is read." })).toEqual([true, true, false]);
  expect(await after([calls(1, "swarm_wait", { mentions_only: false }), answers(2, `${TIMES}Waiting for any message posted after #3.`)])).toEqual([true]);
  // what it waited for has ended with the program
  expect(await after(waits, told(3, "system", "[Notice] All your subagents and background tasks have been stopped due to server restart."))).toEqual([true, false]);
  const file = join(folder, crypto.randomUUID()), at = Date.parse("2026-12-24T03:00:00Z");
  writeFileSync(file, waits.map((line) => `${JSON.stringify({ ...line, created_at: new Date(at).toISOString() })}\n`).join(""));
  const work = await records.work!(file);
  expect([work.goesOn(at - 1).background, work.goesOn(at + 1).background]).toEqual([true, undefined]);
});

it("tells the workers of a swarm with what else goes on, and opens the conversation of each", async () => {
  const root = mkdtempSync(join(folder, "swarm-")), at = (id: string): string => join(root, id, ".system_generated/logs/transcript_full.jsonl"), SECOND = "77777777-7777-8888-9999-000000000001";
  const write = (id: string, ...lines: Json[]): void => { mkdirSync(dirname(at(id)), { recursive: true }); appendFileSync(at(id), lines.map((line) => `${JSON.stringify({ created_at: new Date(Date.now() - 60_000 + line["step_index"] * 1_000).toISOString(), ...line })}\n`).join("")); };
  write("own", { step_index: 0, type: "USER_INPUT", content: "go" }, { step_index: 1, type: "PLANNER_RESPONSE", status: "DONE", content: "They are at it." });
  mkdirSync(join(root, "own/.system_generated/swarm"));
  writeFileSync(join(root, "own/.system_generated/swarm/members.json"), JSON.stringify({ members: { coordinator: { conversation_id: "own", role: "coordinator" }, reader: { conversation_id: HELPER, role: "worker" }, writer: { conversation_id: SECOND, role: "worker" } } }));
  write(HELPER, calls(2, "read_file"));
  write(SECOND, { step_index: 3, type: "PLANNER_RESPONSE", status: "DONE", content: "Written." });
  const work = async () => await records.work!(at("own")), stands = async (since = 0): Promise<unknown> => (await work()).tasks(since).map(({ title, state, kind }) => [title, state, kind]);
  expect([await stands(), (await work()).goesOn().background]).toEqual([[["reader", "runs", "helper"], ["writer", "done", "helper"]], true]);
  expect([await records.helper!(at("own"), HELPER), await records.helper!(at("own"), TASK)]).toEqual([at(HELPER), null]);
  // the program it ran in has ended since, and with another one it goes on
  expect([await stands(Date.now()), (await work()).goesOn(Date.now()).background]).toEqual([[["reader", "lost", "helper"], ["writer", "done", "helper"]], undefined]);
  // or all was stopped
  write("own", told(10, "system", "[Notice] All your subagents and background tasks have been stopped due to server restart."));
  expect(await stands()).toEqual([["reader", "lost", "helper"], ["writer", "done", "helper"]]);
  write(HELPER, calls(20, "read_file"));
  expect(await stands()).toEqual([["reader", "runs", "helper"], ["writer", "done", "helper"]]);
  write(HELPER, { step_index: 21, type: "PLANNER_RESPONSE", status: "DONE", content: "Read." });
  expect((await work()).goesOn().background).toBeUndefined();
  // nobody knows what a line says that is still being written
  appendFileSync(at(HELPER), '{"step_index":22,');
  expect((await work()).goesOn().background).toBe("unknown");
});

it("keeps what a turn has started when a message gets in on its way, and not when the next turn begins", async () => {
  const says = (step: number, text: string): Json => ({ step_index: step, type: "USER_INPUT", content: `<USER_REQUEST>\n${text}\n</USER_REQUEST>` });
  expect(await after(starts.slice(0, 2), says(3, "and the lint"), { ...starts[2]!, step_index: 4 }, says(5, "next"))).toEqual([true, true, true, false, "runs"]);
});

it("tells its plan", async () => {
  writeFileSync(join(folder, "plan"), `${JSON.stringify(calls(1, "update_steps", { steps: [{ title: "Read", status: "done" }, { title: "Ask", status: "skipped" }, { title: "Mend", status: "in_progress" }, { title: "Sweep", status: "pending" }] }))}\n`);
  expect((await records.work!(join(folder, "plan"))).plan).toMatchObject([{ title: "Read", state: "done" }, { title: "Mend", state: "now" }, { title: "Sweep", state: "open" }]);
});

const LOCK_HOLDER = `
import { closeSync, openSync } from "node:fs";
const held = new Map();
const clear = () => { for (const fd of held.values()) { try { closeSync(fd); } catch {} } held.clear(); };
process.stdin.setEncoding("utf8");
let buf = "";
process.stdin.on("data", (chunk) => {
  buf += chunk;
  for (let nl; (nl = buf.indexOf("\\n")) >= 0;) {
    const [cmd, path] = buf.slice(0, nl).split("\\t");
    buf = buf.slice(nl + 1);
    if (cmd === "switch") { clear(); if (path) held.set(path, openSync(path, "r")); }
    else if (cmd === "add") held.set(path, openSync(path, "r"));
    else if (cmd === "release") { const fd = held.get(path); if (fd !== undefined) { closeSync(fd); held.delete(path); } }
    process.stdout.write("ok\\n");
  }
});
process.stdout.write("ready\\n");
`;

async function spawnHolder() {
  const child = Bun.spawn([process.execPath, "-e", LOCK_HOLDER], { stdin: "pipe", stdout: "pipe", stderr: "ignore" });
  const reader = child.stdout.getReader(), decoder = new TextDecoder();
  let buf = "";
  const nextLine = async (): Promise<string> => {
    for (;;) {
      const nl = buf.indexOf("\n");
      if (nl >= 0) { const line = buf.slice(0, nl); buf = buf.slice(nl + 1); return line; }
      const { value, done } = await reader.read();
      if (done) throw new Error("holder exited");
      buf += decoder.decode(value, { stream: true });
    }
  };
  expect(await nextLine()).toBe("ready");
  const send = async (line: string): Promise<void> => {
    await child.stdin.write(`${line}\n`);
    await child.stdin.flush();
    expect(await nextLine()).toBe("ok");
  };
  return {
    pid: child.pid,
    switchTo: (path: string) => send(`switch\t${path}`),
    add: (path: string) => send(`add\t${path}`),
    release: (path: string) => send(`release\t${path}`),
    stop: async () => { child.kill(); await child.exited; },
  };
}

function makeConversation(root: string, n: number, lines?: Json[]) {
  const id = `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const lock = join(root, "presence", `${id}.lock`);
  const path = join(root, "brain", id, ".system_generated", "logs", "transcript_full.jsonl");
  mkdirSync(dirname(lock), { recursive: true });
  writeFileSync(lock, "");
  if (lines !== undefined) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, lines.map((line) => `${JSON.stringify(line)}\n`).join(""));
  }
  return { id, lock, path };
}

it.skipIf(process.platform !== "linux" && process.platform !== "darwin")("names the pane's own record from its open lock, follows switches, and leaves out non-agy processes, foreign homes, two locks, helpers and side questions", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "agy-own-")));
  const foreignRoot = realpathSync(mkdtempSync(join(tmpdir(), "agy-foreign-")));
  const before = process.env["ANTIGRAVITY_APP_DATA_DIR"];
  process.env["ANTIGRAVITY_APP_DATA_DIR"] = root;
  forgetPresenceCache();
  const user = (text: string): Json => ({ step_index: 0, source: "USER_EXPLICIT", type: "USER_INPUT", status: "DONE", content: `<USER_REQUEST>\n${text}\n</USER_REQUEST>` });
  const a = makeConversation(root, 1);
  const b = makeConversation(root, 2, [user("Second conversation")]);
  const side = makeConversation(root, 3, [user(`${BESIDE}\nQuick question`)]);
  const helperLine = makeConversation(root, 4, [{ step_index: 0, source: "SYSTEM", type: "SYSTEM_MESSAGE", status: "DONE", content: "[Message] sender=parent content=do work" }]);
  const helperDb = makeConversation(root, 5, [user("Marked helper in sqlite")]);
  const foreign = makeConversation(foreignRoot, 6, [user("Conversation under another home")]);
  const db = new Database(join(root, "conversation_summaries.db"));
  db.exec("CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY, parent_conversation_id TEXT NOT NULL DEFAULT '', nesting_depth INTEGER NOT NULL DEFAULT 0, workspace_uris TEXT NOT NULL DEFAULT '[]', title TEXT NOT NULL DEFAULT '')");
  db.run("INSERT INTO conversation_summaries (conversation_id, parent_conversation_id, nesting_depth) VALUES (?, ?, 1)", [helperDb.id, b.id]);
  db.close();

  const holder = await spawnHolder();
  const other = await spawnHolder();
  const running = (processes = [{ pid: holder.pid, argv: ["agy"] }]) => ({ folder: "/shop", processes, session: null });
  // asked anew, as before typing: on macOS an answer is kept for five seconds else
  const own = (now: ReturnType<typeof running>) => records.own!(now, [], true);
  try {
    if (process.platform === "linux") {
      const resumed = (path: string) => records.own!({ ...running(), held: async () => ({ path, as: "visit" }) }, [], true);
      expect(await resumed(b.path)).toEqual({ path: b.path, as: "visit" });
      for (const other of [side, helperLine, helperDb, foreign]) expect(await resumed(other.path)).toBeNull();
      const profile = join(root, "alias");
      symlinkSync(root, profile);
      process.env["ANTIGRAVITY_APP_DATA_DIR"] = profile;
      expect(await resumed(b.path)).toEqual({ path: b.path, as: "visit" });
      for (const other of [side, helperLine, helperDb, foreign]) expect(await resumed(other.path)).toBeNull();
      process.env["ANTIGRAVITY_APP_DATA_DIR"] = join(root, "missing");
      expect(await resumed(b.path)).toBeNull();
      process.env["ANTIGRAVITY_APP_DATA_DIR"] = root;
    }
    // before the first message: no open lock yet -> undefined (falls back to screen); unwritten lock -> where it will be
    expect(await own(running())).toBeUndefined();
    await holder.switchTo(a.lock);
    expect(await own(running())).toEqual({ begun: a.path });
    // first message creates transcript -> immediately named
    mkdirSync(dirname(a.path), { recursive: true });
    writeFileSync(a.path, `${JSON.stringify(user("First message"))}\n`);
    expect(await own(running())).toBe(a.path);

    // non-agy processes and locks outside homeDir() are ignored
    expect(await own(running([{ pid: holder.pid, argv: ["bash"] }]))).toBeUndefined();
    await other.switchTo(b.lock);
    expect(await own(running([{ pid: holder.pid, argv: ["agy"] }, { pid: other.pid, argv: ["bash"] }]))).toBe(a.path);
    await other.switchTo("");
    await holder.switchTo(foreign.lock);
    expect(await own(running())).toBeUndefined();
    await holder.add(a.lock);
    expect(await own(running())).toBe(a.path);
    await holder.release(foreign.lock);
    expect(await own(running())).toBe(a.path);

    // switching conversation inside the same process (/resume, /clear)
    await holder.switchTo(b.lock);
    expect(await own(running())).toBe(b.path);
    // Two live locks are a conflict. A quote cannot select one.
    await holder.add(a.lock);
    expect(await own(running())).toBeNull();

    // side question (BESIDE) and helpers -> never taken by own() or of()
    for (const skip of [side, helperLine, helperDb]) {
      await holder.switchTo(skip.lock);
      expect(await own(running())).toBeUndefined();
    }
    const listed = await records.of(running([]));
    for (const skip of [side, helperLine, helperDb]) expect(listed).not.toContain(skip.path);
    expect(listed).toContain(a.path);
    expect(listed).toContain(b.path);

    // process gone -> undefined
    await holder.switchTo(b.lock);
    expect(await own(running())).toBe(b.path);
    await holder.stop();
    expect(await own(running())).toBeUndefined();
    expect(await own(running([]))).toBeUndefined();
  } finally {
    await Promise.all([holder.stop().catch(() => {}), other.stop().catch(() => {})]);
    forgetPresenceCache();
    if (before === undefined) delete process.env["ANTIGRAVITY_APP_DATA_DIR"]; else process.env["ANTIGRAVITY_APP_DATA_DIR"] = before;
    rmSync(root, { recursive: true, force: true });
    rmSync(foreignRoot, { recursive: true, force: true });
  }
});

it("reads macOS presence locks from lsof -Fn, shares in-flight calls, keeps answers for 5 seconds, and asks anew with fresh", async () => {
  forgetPresenceCache();
  try {
    const a = "/Users/me/.gemini/antigravity-cli/presence/00000000-0000-4000-8000-000000000001.lock";
    const b = "/Users/me/.gemini/antigravity-cli/presence/00000000-0000-4000-8000-000000000002.lock";
    let calls = 0, now = 1_000, current: string[] | null = ["/dev/null", a, a];
    const list = async () => { calls++; return current; };
    // Concurrent callers share one in-flight lsof call
    let release!: (value: string[] | null) => void;
    const slow = () => { calls++; return new Promise<string[] | null>((r) => { release = r; }); };
    const [p1, p2] = [darwinLocks(42, false, slow, () => now), darwinLocks(42, false, slow, () => now)];
    expect(calls).toBe(1);
    release(["/dev/null", a, a]);
    expect(await Promise.all([p1, p2])).toEqual([[a], [a]]);
    // Within 5 s: drawn call reuses cached answer, fresh call asks anew
    now = 3_000;
    current = [b];
    expect(await darwinLocks(42, false, list, () => now)).toEqual([a]);
    expect(calls).toBe(1);
    expect(await darwinLocks(42, true, list, () => now)).toEqual([b]);
    expect(calls).toBe(2);
    // Cache is refreshed with the new answer for the next 5 s
    now = 7_999;
    current = [a, b];
    expect(await darwinLocks(42, false, list, () => now)).toEqual([b]);
    expect(calls).toBe(2);
    now = 8_000;
    expect(await darwinLocks(42, false, list, () => now)).toEqual([a, b]);
    expect(calls).toBe(3);
    now = 14_000;
    current = null;
    expect(await darwinLocks(42, false, list, () => now)).toBeNull();
  } finally { forgetPresenceCache(); }
});

it("counts no pause after a bare compact as work, whose end no line of the record tells", async () => {
  const at = (seconds: number): string => new Date(Date.UTC(2026, 11, 28) + seconds * 1_000).toISOString(), asks = (seconds: number, content: string): Json => ({ type: "USER_INPUT", status: "DONE", created_at: at(seconds), content }), says = (seconds: number): Json => ({ type: "PLANNER_RESPONSE", status: "DONE", created_at: at(seconds), content: "Done." });
  const worked = async (...lines: Json[]): Promise<number> => { const file = join(folder, crypto.randomUUID()); writeFileSync(file, lines.map((line) => `${JSON.stringify(line)}\n`).join("")); return (await records.work!(file, true)).worked; };
  const compacts = (seconds: number): Json[] => [asks(seconds, "/compact"), { type: "CHECKPOINT", status: "DONE", created_at: at(seconds + 3) }];
  expect(await worked(asks(0, "go"), says(14), ...compacts(1_000), ...compacts(5_000))).toBe(14_000);
  expect(await worked(asks(0, "go"), says(14), ...compacts(1_000), asks(9_000, "and on"), says(9_002))).toBe(16_000);
  // a command that sets the model to work counts from itself
  expect(await worked(asks(0, "/review"), says(30))).toBe(30_000);
});

it("ends a bare compact at its checkpoint, and no later turn at one in its middle", async () => {
  const compact = async (...lines: Json[]): Promise<boolean[]> => {
    const file = join(folder, crypto.randomUUID());
    writeFileSync(file, [{ type: "USER_INPUT", status: "DONE", content: "/compact" }, ...lines].map((line) => `${JSON.stringify(line)}\n`).join(""));
    const work = await records.work!(file, true);
    return [work.activity?.working === true, work.activity?.source === "checkpoint"];
  };
  expect(await compact({ type: "CHECKPOINT", status: "DONE", created_at: "2026-12-24T03:19:26Z" })).toEqual([false, true]);
  // a watch wakes it, before that checkpoint or after it, and the next one comes while it works
  const checkpoint = { type: "CHECKPOINT", status: "DONE" }, wake = { type: "SYSTEM_MESSAGE", source: "SYSTEM", status: "DONE", content: "[Message] sender=a/task-1 content=The build is done" }, call = { type: "PLANNER_RESPONSE", status: "DONE", content: "", tool_calls: [{ name: "view_file", args: {} }] };
  expect(await compact(checkpoint, wake, call, checkpoint)).toEqual([true, false]);
  expect(await compact(wake, call, checkpoint)).toEqual([true, false]);
});

it("keeps Antigravity's provider safety failures where the request stopped", async () => {
  const file = join(folder, crypto.randomUUID());
  const blocked = "A response attempt was blocked by content safety filters. Output retries exhausted.";
  const steps = [
    { step_index: 0, type: "USER_INPUT", content: "Check the notes." },
    { step_index: 1, type: "ERROR_MESSAGE", status: "DONE", content: blocked },
    { step_index: 2, type: "USER_INPUT", content: "Check again." },
    { step_index: 3, type: "PLANNER_RESPONSE", status: "ERROR", content: "Half an answer", tool_calls: [{ name: "run_command", args: { CommandLine: "ls" } }], error: "The provider is temporarily unavailable." },
  ];
  writeFileSync(file, steps.map((line) => `${JSON.stringify(line)}\n`).join(""));
  expect((await records.read(file))?.entries).toMatchObject([
    { type: "user", text: "Check the notes." },
    { type: "note", text: blocked, failed: true },
    { type: "user", text: "Check again." },
    // what it had said and done until then stays
    { type: "text", text: "Half an answer" },
    { type: "tool", summary: "ls" },
    { type: "note", text: "The provider is temporarily unavailable.", failed: true },
  ]);
});
