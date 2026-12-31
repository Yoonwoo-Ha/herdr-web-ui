import { afterAll, expect, it, spyOn } from "bun:test";
import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Json } from "../jsonl.ts";
import { records } from "./records.ts";

const folder = mkdtempSync(join(tmpdir(), "claude-"));
afterAll(() => rmSync(folder, { recursive: true }));
let written = 0;
const line = (value: Json): Json => ({ parentUuid: `u${written}`, uuid: `u${++written}`, timestamp: "2026-12-24T03:00:00.000Z", ...value });
const user = (content: unknown, more: Json = {}): Json => line({ type: "user", message: { role: "user", content }, ...more });
const queued = (content: string): Json => ({ type: "queue-operation", operation: "enqueue", timestamp: "2026-12-24T03:00:00.000Z", content });
const notice = (summary: string, result: string, status = "completed", run = "t1"): string =>
  `<task-notification>\n<task-id>a1</task-id>\n<tool-use-id>${run}</tool-use-id>\n<status>${status}</status>\n<summary>${summary}</summary>\n<result>${result}</result>\n</task-notification>`;

/** What a phone shows that reads after every line, and whether something is still taken to run. */
async function shown(...lines: Json[]): Promise<{ notes: object[]; background: unknown }> {
  const file = join(folder, `${crypto.randomUUID()}.jsonl`), start = [
    user("go", { promptSource: "typed", permissionMode: "default" }),
    line({ type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: "Agent", input: { description: "Price the path" } }] } }),
    user([{ type: "tool_result", tool_use_id: "t1", content: "started" }], { toolUseResult: { status: "async_launched", agentId: "a1" } }),
  ];
  writeFileSync(file, start.map((value) => `${JSON.stringify(value)}\n`).join(""));
  let { entries, after } = (await records.read(file))!, last = start.at(-1)!["uuid"];
  for (const value of lines) {
    // each hangs from the one before it
    appendFileSync(file, `${JSON.stringify(value["uuid"] ? { ...value, parentUuid: last } : value)}\n`);
    last = value["uuid"] ?? last;
    const more = (await records.read(file, { after }))!, known = new Set(entries.map(({ id }) => id));
    entries = [...entries.map((entry) => more.entries.find(({ id }) => id === entry.id) ?? entry), ...more.entries.filter(({ id }) => !known.has(id))];
    after = more.after;
  }
  const whole = (await records.read(file))!;
  expect(entries).toEqual(whole.entries);
  return { notes: whole.entries.filter(({ type }) => type === "note").map((entry) => ({ ...entry, id: undefined, at: undefined })), background: (await records.work!(file)).goesOn().background };
}

it("tells its plan step by step, and how what it started has ended", async () => {
  const file = join(folder, `${crypto.randomUUID()}.jsonl`), at = (second: number): string => new Date(second * 1_000).toISOString(), answer = (second: number, toolUseResult: Json): Json => user([{ type: "tool_result", tool_use_id: `t${second}`, content: "" }], { timestamp: at(second), toolUseResult });
  const asks = (second: number, description: string): Json => line({ type: "assistant", timestamp: at(second), message: { content: [{ type: "tool_use", id: `t${second}`, name: "Bash", input: { command: "x", description } }] } });
  const ends = (second: number, id: string, status: string): Json => ({ type: "queue-operation", timestamp: at(second), content: `<task-notification>\n<task-id>${id}</task-id>\n<status>${status}</status>\n<summary>Background command "x" ${status}</summary>\n</task-notification>` });
  const work = async (...lines: Json[]) => { appendFileSync(file, lines.map((value) => `${JSON.stringify(value)}\n`).join("")); const now = await records.work!(file, true), plan = now.plan; return { tasks: now.tasks().map(({ title, state, began, ended }) => [title, state, began, ended]), plan: plan.map(({ title, state, began, ended }) => [title, state, began, ended]) }; };
  expect(await work(user("go", { permissionMode: "default" }), asks(1, "Test"), answer(1, { backgroundTaskId: "b1" }), asks(2, "Serve"), answer(2, { backgroundTaskId: "b2" }), ends(9, "b1", "failed"))).toEqual({ tasks: [["Serve", "runs", 2_000, null], ["Test", "failed", 1_000, 9_000]], plan: [] });
  const created = (second: number, id: string, subject: string): Json => answer(second, { task: { id, subject } }), now = (second: number, taskId: string, from: string, to: string): Json => answer(second, { success: true, taskId, statusChange: { from, to } });
  expect(await work(answer(11, { message: "Stopped", task_id: "b2" }), created(12, "1", "Read"), created(12, "2", "Mend"), created(12, "3", "Sweep"), now(13, "1", "pending", "in_progress"), now(14, "1", "in_progress", "completed"), now(14, "2", "pending", "in_progress"), now(15, "3", "pending", "deleted")))
    .toEqual({ tasks: [["Serve", "cancelled", 2_000, 11_000], ["Test", "failed", 1_000, 9_000]], plan: [["Read", "done", 13_000, 14_000], ["Mend", "now", 14_000, null]] });
  // a watch tells what it sees, and that its time is over
  const sees = (second: number, event: string): Json => ({ type: "queue-operation", timestamp: at(second), content: `<task-notification>\n<task-id>m1</task-id>\n<summary>Monitor event: "log"</summary>\n<event>${event}</event>\n</task-notification>` });
  expect((await work(asks(15, "Watch"), answer(15, { taskId: "m1", timeoutMs: 1_000, persistent: false }), sees(16, "[Monitor said so]"))).tasks[0]).toEqual(["Watch", "runs", 15_000, null]);
  expect((await work(sees(17, "[Monitor expired after 5m with 1 event delivered. Re-arm it if you still need the watch.]"))).tasks[0]).toEqual(["Watch", "done", 15_000, 17_000]);
  // a step after the last one was done begins another plan
  expect((await work(now(16, "2", "in_progress", "completed"), created(17, "4", "Paint"))).plan).toEqual([["Paint", "open", null, null]]);
});

it("shows the files that Claude handed over among its words, and none that did not go", async () => {
  const file = join(folder, `${crypto.randomUUID()}.jsonl`);
  const hands = (id: string, input: unknown, ok = true): Json[] => [line({ type: "assistant", cwd: "/shop", message: { content: [{ type: "tool_use", id, name: "SendUserFile", input }] } }), user([{ type: "tool_result", tool_use_id: id, content: "", ...!ok && { is_error: true } }])];
  writeFileSync(file, [...hands("t1", { files: ["out/new page.png", "/tmp/100% #1 [__a__].pdf"], caption: " Both of them " }), ...hands("t2", { files: ["gone.png"] }, false), ...hands("t3", { files: 3 }), ...hands("t4", null)].map((value) => `${JSON.stringify(value)}\n`).join(""));
  expect((await records.read(file))!.entries).toMatchObject([
    { type: "tool", name: "SendUserFile", ok: true }, { type: "text", update: true, text: `Both of them\n\n![new page.png](<${process.platform === "win32" ? "%5Cshop%5Cout%5C" : "/shop/out/"}new page.png>)\n\n[100% #1 \\[\\_\\_a\\_\\_\\].pdf](</tmp/100%25 %231 [__a__].pdf>)` },
    { type: "tool", ok: false }, { type: "tool", ok: true }, { type: "tool", ok: true },
  ]);
});

it("takes a thought that Claude shows in words of its own for said on the way, and not for its answer", async () => {
  const file = join(folder, `${crypto.randomUUID()}.jsonl`), says = (block: Json, more: Json = {}): Json => line({ type: "assistant", message: { stop_reason: "end_turn", content: [block] }, ...more }), thinks = (thinking: string): Json => ({ type: "thinking", thinking });
  writeFileSync(file, [says(thinks("Both files hold it."), { thinkingDisplay: "updates" }), says(thinks("I sum it up.")), says({ type: "text", text: "Both hold it." })].map((value) => `${JSON.stringify(value)}\n`).join(""));
  expect((await records.read(file))!.entries.map(({ id: _id, at: _at, ...entry }) => entry)).toEqual([{ type: "text", text: "Both files hold it.", update: true }, { type: "thinking", text: "I sum it up." }, { type: "text", text: "Both hold it.", ends: true }]);
});

it("lists the pages that Claude put on the web, each once with its last name and time, however far up", async () => {
  const file = join(folder, `${crypto.randomUUID()}.jsonl`), at = "https://claude.ai/code/artifact/a-1", second = (id: string): string => `2026-12-24T03:00:0${id}.000Z`;
  const asks = (id: string, input: Json): Json => line({ type: "assistant", timestamp: second("0"), message: { content: [{ type: "tool_use", id: `toolu_${id}`, name: "Artifact", input }] } });
  const says = (id: string, toolUseResult: unknown, content = "", more: Json = {}): Json => line({ type: "user", timestamp: second(id), toolUseResult, message: { role: "user", content: [{ type: "tool_result", tool_use_id: `toolu_${id}`, content, ...more }] } });
  const write = (...lines: Json[]): void => appendFileSync(file, lines.map((value) => `${JSON.stringify(value)}\n`).join(""));
  write(
    asks("1", { file_path: "/shop/plan.html" }), says("1", { url: at, title: "The plan" }),
    // its address stands only in the words of the answer, and nobody named it
    asks("2", { action: "publish", file_path: "/shop/till.html" }), says("2", "Published", "It is at https://claude.ai/artifact/b_2, for you only"),
    // none of these puts one there
    asks("4", { action: "read", url: at }), says("4", { url: "https://claude.ai/artifact/c" }), asks("5", { asset: true, file_path: "/shop/a.png" }), says("5", { url: "https://claude.ai/artifact/d" }),
    asks("6", { file_path: "/shop/e.html" }), says("6", { url: "https://claude.ai/artifact/e" }, "", { is_error: true }), asks("7", { file_path: "/shop/f.html" }), says("7", { url: "https://example.com/artifact/f" }),
    // longer than what is read at once
    user("x".repeat(9_000_000)), asks("3", { file_path: "/shop/plan.html" }),
  );
  const plan = { url: at, title: "The plan", at: Date.parse(second("1")) }, till = { url: "https://claude.ai/artifact/b_2", title: "till.html", at: Date.parse(second("2")) };
  expect(await records.pages!(file)).toEqual([till, plan]);
  // put there again, under the name that it had
  write(says("3", { url: `${at}?from=shop` }));
  const again = [{ ...plan, at: Date.parse(second("3")) }, till];
  expect(await Promise.all([records.pages!(file), records.pages!(file)])).toEqual([again, again]);
  write(asks("8", { action: "delete", url: till.url }), says("8", {}));
  expect((await records.pages!(file)).map(({ title }) => title)).toEqual(["The plan"]);
});

const pointer = notice('Agent "Price the path" finished', "This agent's report was delivered to you as a message from \"a1\" (its SubagentHandback call). Read it there; it is not repeated here.\n");
const body = "[Subagent hand-back] The text below is the final report of a subagent.\n  **No.** The path is not cheaper.";
const handback = (): Json => user(`Another Claude session sent a message:\n${body}`, { isMeta: true, origin: { kind: "peer", from: "a1", senderTaskId: "a1", name: "general-purpose", body } });
const card = { type: "note", of: "task", title: "Price the path", text: "**No.** The path is not cheaper." }, whole = notice('Agent "Price the path" finished', card.text);

it.each([
  ["handed back first", () => [handback(), queued(pointer), user(pointer)]],
  ["told of first", () => [queued(pointer), handback(), user(pointer)]],
  ["never read by Claude", () => [queued(whole)]],
  ["while Claude worked", () => [queued(whole), line({ type: "attachment", attachment: { type: "queued_command", commandMode: "task-notification", prompt: whole, origin: { kind: "task-notification" } } })]],
])("shows the report of a subagent once, %s", async (_, lines) => {
  expect(await shown(...lines())).toEqual({ notes: [card], background: undefined });
});

it("shows the report of a subagent once, also to somebody who had read of it before it was there", async () => {
  const file = join(folder, `${crypto.randomUUID()}.jsonl`), write = (value: Json): void => appendFileSync(file, `${JSON.stringify(value)}\n`), notes = async (): Promise<object[]> => (await records.read(file))!.entries.filter(({ type }) => type === "note").map((entry) => ({ ...entry, id: undefined, at: undefined }));
  const as = (value: Json, name: string): Json => JSON.parse(JSON.stringify(value).replaceAll("a1", name));
  write(user("go", { promptSource: "typed", permissionMode: "default" }));
  write(as(user(pointer), "late"));
  expect(await notes()).toEqual([{ ...card, text: "" }]);
  write(as(handback(), "late"));
  expect(await notes()).toEqual([card]);
});

it("leaves the first line of a report set in as it was", async () => {
  const code = "    const x = 1;\n\nThat is all.", origin = { kind: "peer", senderTaskId: "a1", body: `[Subagent hand-back] The text below is its report.\n${code.replace(/^/gm, "  ")}` };
  expect((await shown(user(notice('Agent "Look" finished', `\n${code}\n`)))).notes).toMatchObject([{ text: code }]);
  expect((await shown(user("Another session", { origin }))).notes).toMatchObject([{ text: code }]);
});

it("tells the reports of two subagents, and of two runs of one, apart", async () => {
  const [first, second] = [notice('Agent "Look" finished', "All is well.", "completed", "t1"), notice('Agent "Look" was stopped', "", "killed", "t2")], other = first.replaceAll("a1", "a2");
  expect((await shown(queued(first), queued(other), user(first), user("wait", { promptSource: "typed", permissionMode: "default" }), user(other), queued(second), user(second))).notes)
    .toEqual([{ text: "All is well." }, { text: "All is well." }, { text: "", ended: "cancelled" }].map((one) => ({ type: "note", of: "task", title: "Look", ...one })));
});

it("takes a task for ended by its notice, whatever its report quotes", async () => {
  const report = 'It says <status>failed</status>, <task-id>b</task-id> and <summary>Agent "x" is waiting on its own background work</summary>.';
  expect(await shown(user(notice('Agent "Look" finished', report)))).toEqual({ notes: [{ type: "note", of: "task", title: "Look", text: report }], background: undefined });
  expect((await shown(user(notice('Agent "Check <result> parsing" finished', "Fine.")))).notes).toMatchObject([{ title: "Check <result> parsing", text: "Fine." }]);
  expect(await shown(user(notice('Agent "Look" failed: API error', "", "failed")))).toEqual({ notes: [{ type: "note", of: "task", title: "Look", text: "API error", ended: "failed" }], background: undefined });
  expect((await shown(user(notice('Agent "Look" failed: Error opening "a" for reading', "", "failed")))).notes).toMatchObject([{ title: "Look", text: 'Error opening "a" for reading' }]);
  expect(await shown(user(notice('Agent "Look" is waiting on its own background work', "", "failed")))).toMatchObject({ notes: [{ title: "Look", ended: "failed" }], background: undefined });
  expect(await shown(user(notice('Agent "Look" is waiting on its own background work', "")))).toEqual({ notes: [], background: true });
  // it goes on by a message after its end
  expect(await shown(user(notice('Agent "Look" finished', "Seen")), user([{ type: "tool_result", tool_use_id: "t2", content: "Resuming agent look" }], { toolUseResult: { success: true, resumedAgentId: "a1" } }))).toMatchObject({ background: true });
});

it("says how full its memory is only by the size Claude Code told for this conversation and this model", async () => {
  const HOME = process.platform === "win32" ? "USERPROFILE" : "HOME", home = process.env[HOME], project = join(folder, "projects", "p"), kept = join(folder, ".herdr", "statusline-context"), session = crypto.randomUUID(), file = join(project, `${session}.jsonl`);
  for (const place of [project, kept]) mkdirSync(place, { recursive: true });
  process.env[HOME] = folder;
  try {
    const answer = (model: string, input: number): Json => line({ type: "assistant", message: { model, content: [{ type: "text", text: "ok" }], usage: { input_tokens: 2, cache_creation_input_tokens: 1_000, cache_read_input_tokens: input, output_tokens: 900 } } });
    let after = "0", known = {};
    /** All of it, which is the same for whoever has followed it from its beginning. */
    const read = async (...lines: Json[]) => {
      appendFileSync(file, lines.map((value) => `${JSON.stringify(value)}\n`).join(""));
      const part = (await records.read(file, { after }))!, { runs } = (await records.read(file))!;
      after = part.after;
      expect(known = { ...known, ...part.runs }).toEqual(runs!);
      return runs;
    };
    expect(await read(user("go", { permissionMode: "plan" }), answer("claude-opus-5-6", 40_000))).toMatchObject({ context: null, plans: true });
    const before = await records.mark(file);
    writeFileSync(join(kept, `${createHash("sha256").update(realpathSync(folder)).digest("hex").slice(0, 16)}-${session}.json`), JSON.stringify({ session_id: session, model: "claude-opus-5-6", window: 1_000_000 }));
    // it may come later than the answer, which somebody has seen by then
    expect(await records.mark(file)).not.toBe(before);
    expect(await read()).toMatchObject({ context: { used: 41_002, window: 1_000_000 } });
    expect(await read({ type: "permission-mode", permissionMode: "default" })).toMatchObject({ context: { used: 41_002, window: 1_000_000 }, plans: false });
    // a subagent has a memory of its own, and another model may have another size
    expect(await read({ ...answer("claude-opus-5-6", 900_000), isSidechain: true })).toMatchObject({ context: { used: 41_002 } });
    expect(await read(answer("claude-haiku-4-5", 50_000))).toMatchObject({ context: null });
    expect(await read(answer("claude-opus-5-6", 50_000))).toMatchObject({ context: { used: 51_002 } });
    expect(await read(line({ type: "user", message: { role: "user", content: "<local-command-stdout>Set model to `claude-opus-5-6` and saved as your default for new sessions</local-command-stdout>" } }))).toMatchObject({ model: { id: "claude-opus-5-6" }, context: null });
    // after it was shortened nobody knows until the next answer
    expect(await read(answer("claude-opus-5-6", 50_000), line({ type: "system", subtype: "compact_boundary", content: "Conversation compacted" }))).toMatchObject({ context: null });
    // whoever comes later is told it too, though nothing but what commands for the shell printed is in sight
    await read(answer("claude-opus-5-6", 60_000));
    appendFileSync(file, Array.from({ length: 50 }, () => `${JSON.stringify(user(`<bash-stdout>${"a word ".repeat(1_000)}</bash-stdout><bash-stderr></bash-stderr>`))}\n`).join(""));
    expect((await records.read(file))!.runs).toMatchObject({ model: { id: "claude-opus-5-6" }, context: { used: 61_002, window: 1_000_000 } });
  } finally { process.env[HOME] = home; }
});

it("tells the words of a team's agents without what frames them, in the chat of the one that leads it too", async () => {
  const file = join(folder, "team/subagents/agent-h1.jsonl"), from = (who: string, words: string): string => `<teammate-message teammate_id="${who}" summary="Words">\n${words}\n</teammate-message>`;
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, [from("team-lead", "Read the till."), `${from("tax", "I have the tax.")}\n\n${from("team-lead", "And the tax.")}`, from("team-lead", '{"type":"shutdown_request","requestId":"r1"}'), "<fork-boilerplate>\nYou are a fork.\n</fork-boilerplate>\n\nRead the rest."]
    .map((words) => `${JSON.stringify(user(words, { isSidechain: true }))}\n`).join(""));
  expect((await records.read(file))!.entries.map((entry) => [entry.type, "title" in entry ? entry.title : undefined, "text" in entry && entry.text])).toEqual([
    ["user", undefined, "Read the till."], ["note", "tax", "I have the tax."], ["user", undefined, "And the tax."], ["user", undefined, "Read the rest."],
  ]);
  const lead = join(folder, "lead.jsonl"), framed = (words: string): string => `Another Claude session sent a message:\n${words}\n\nThis came from another Claude session — not typed by your user, but very likely working on their behalf.`;
  const program = (type: string, more: Json = {}): string => framed(from("tax", JSON.stringify({ type, from: "tax", ...more }))), pasted = framed(from("tax", "Hm."));
  writeFileSync(lead, [
    framed(`${from("tax", "The tax is <b>right</b>.")}\n\n${from("till", "It wrote </teammate-message> into the till.")}`), program("idle_notification", { result: "All is **counted**." }), program("idle_notification"),
    program("idle_notification", { idleReason: "failed", failureReason: "Overloaded" }), program("shutdown_rejected", { reason: "Not done yet." }), program("shutdown_approved"), from("tax", '{"type":"report","sum":3}'),
  ].map((words) => `${JSON.stringify(user(words))}\n`).concat(`${JSON.stringify(user(pasted, { permissionMode: "default" }))}\n`).join(""));
  expect((await records.read(lead))!.entries.map((entry) => entry.type === "note" ? [entry.of, entry.title, entry.text, ...entry.ended ? [entry.ended] : []] : [entry.type, "text" in entry && entry.text])).toEqual([
    ["session", "tax", "The tax is <b>right</b>."], ["session", "till", "It wrote </teammate-message> into the till."], ["task", "tax", "All is **counted**."],
    ["task", "tax", "Overloaded", "failed"], ["task", "tax", "Not done yet."], ["session", "tax", '{"type":"report","sum":3}'],
    // somebody's own message is theirs, whatever they pasted into it
    ["user", pasted],
  ]);
});

it("does not tell for an answer what Claude Code puts in the place of one that never came", async () => {
  const file = join(folder, `${crypto.randomUUID()}.jsonl`), says = (model: string): Json => line({ type: "assistant", message: { model, stop_reason: "stop_sequence", content: [{ type: "text", text: "No response requested." }] } });
  writeFileSync(file, [user("go"), says("<synthetic>"), user("say that nothing is asked"), says("claude-opus-5-6")].map((value) => `${JSON.stringify(value)}\n`).join(""));
  expect((await records.read(file))!.entries.map((entry) => [entry.type, "text" in entry && entry.text])).toEqual([["user", "go"], ["user", "say that nothing is asked"], ["text", "No response requested."]]);
});

it("tells a limit from any other error, and when it is over", async () => {
  const error = (text: string, more: Json): Json => line({ type: "assistant", isApiErrorMessage: true, error: "rate_limit", message: { model: "<synthetic>", content: [{ type: "text", text }] }, ...more });
  const reached = (more: Json = {}): Json => error("You've hit your 5-hour limit · resets 10:55pm (UTC)", { apiError: "usage_limit_reached", ...more }), says = (content: string): Json => line({ type: "system", subtype: "informational", content });
  const { notes } = await shown(
    reached({ apiErrorParams: { rate_limit_info: { status: "rejected", resetsAt: 1798152900, rateLimitType: "five_hour" }, limit_kind: "session" } }), says("Usage limit reached · set to continue automatically at 10:55pm"),
    says("Automatic continue cancelled · /rate-limit-options to wait again"), reached(), says("Usage limit reached again · set to continue automatically at 10:55pm"), says("Usage limit reset · Continuing automatically"),
    error("API Error: Server is temporarily limiting requests (not your usage limit)", {}),
  );
  expect(notes).toMatchObject([{ failed: true, limit: { opens: 1798152900000 } }, { failed: true, limit: { opens: null } }, { text: "Usage limit reset · Continuing automatically" }, { failed: true }]);
  expect(notes[3]).not.toHaveProperty("limit");
});

it("knows which of a person's words Claude has not read yet, and which tools have not answered", async () => {
  const file = join(folder, `${crypto.randomUUID()}.jsonl`), typed = (words: string): Json => user(words, { promptSource: "typed", permissionMode: "default" }), out = (content: string, operation = "remove"): Json => ({ ...queued(content), operation, reason: "absorbed_mid_turn" });
  const calls = (id: string): Json => line({ type: "assistant", message: { content: [{ type: "tool_use", id, name: "Bash", input: { command: "make" } }] } }), answers = (id: string): Json => user([{ type: "tool_result", tool_use_id: id, content: "ok" }]);
  // what it takes at the end of a turn it calls by no words
  const taken = { ...queued(""), operation: "dequeue", content: undefined }, peers = ['<agent-message from="a1">\nDone\n</agent-message>', '<cross-session-message from="uds:/run/1.sock">\nDone\n</cross-session-message>', "[Cross-session delivery notice] Your message was not read.", "2 background agents were stopped by the user: a, b.", 'Background agent "Look (twice)" was stopped by the user.'];
  const steps: [Json[], string[], string[]][] = [
    [[typed("go"), calls("b1"), queued("and the tests"), queued(notice('Agent "x" finished', "ok")), ...peers.map((words) => queued(words)), queued("push it"), queued("<b>bold</b>")], ["and the tests", "push it", "<b>bold</b>"], ["Bash"]],
    [[answers("b1"), out("and the tests")], ["push it", "<b>bold</b>"], []],
    [[taken, typed("push it")], ["<b>bold</b>"], []],
    [[out("<b>bold</b>", "popAll")], [], []],
    // its program ended before it read them
    [[queued("lost"), queued("lost too"), typed("hello again")], [], []],
    [[queued("one more")], ["one more"], []],
    // a command begins no turn
    [[queued("/compact"), queued("ls"), queued("last"), taken, user("<command-name>/compact</command-name>\n<command-args></command-args>")], ["one more", "ls", "last"], []],
    [[taken, user("<bash-input>ls</bash-input>")], ["one more", "last"], []],
  ];
  for (const [lines, waits, open] of steps) {
    appendFileSync(file, lines.map((value) => `${JSON.stringify(value)}\n`).join(""));
    const work = (await records.work!(file)), started = Date.parse("2026-12-24T04:00:00.000Z");
    expect([work.queue(), [...work.calls.values()], work.queue(started)]).toEqual([waits, open, []]);
  }
  // whatever it was, and whatever became of it: once all that waited is out nothing waits
  const other = join(folder, `${crypto.randomUUID()}.jsonl`), left = async (...lines: Json[]): Promise<string[]> => { appendFileSync(other, lines.map((value) => `${JSON.stringify(value)}\n`).join("")); return (await records.work!(other)).queue(); };
  expect(await left(typed("go"), queued("/unknown words"), ...peers.map((words) => queued(words)), queued("wait"))).toEqual(["/unknown words", "wait"]);
  expect(await left(...peers.map(() => taken), out("wait"))).toEqual(["/unknown words"]);
  expect(await left(taken)).toEqual([]);
  // what waited in a program that has ended counts no more; and what is nobody's words counts too
  expect(await left(queued("lost"), typed("hello"), queued("<local-command-stdout>ok</local-command-stdout>"), queued("/unknown"), queued("two"), taken)).toEqual(["/unknown", "two"]);
  expect(await left(out("two"), taken)).toEqual([]);
});

it("tells how much shorter a conversation became, where its record says it", async () => {
  const boundary = (more: Json): Json => line({ type: "system", subtype: "compact_boundary", content: "Conversation compacted", compactMetadata: { trigger: "auto", ...more } }), summary = (uuid: string): Json => user("The gist", { uuid, isCompactSummary: true });
  expect((await shown(boundary({ preTokens: 371_576, postTokens: 18_093, preservedSegment: { anchorUuid: "s1" } }), user("between", { isMeta: true }), summary("s1"), boundary({ preTokens: 160_000 }), summary("s2"))).notes)
    .toMatchObject([{ of: "summary", tokens: { before: 371_576, after: 18_093 } }, { of: "summary" }]);
  expect((await shown(summary("s3"))).notes[0]).not.toHaveProperty("tokens");
});

it("takes the word that there is no such command for what the command printed", async () => {
  expect((await shown(line({ type: "system", subtype: "informational", content: "Unknown command: /cmpt. Did you mean /copy?" }))).notes).toMatchObject([{ of: "output" }]);
});

it("knows that a turn is over, and that another one began of which nothing is told", async () => {
  const file = join(folder, `${crypto.randomUUID()}.jsonl`), over = async (...lines: Json[]): Promise<unknown> => {
    appendFileSync(file, lines.map((value) => `${JSON.stringify(value)}\n`).join(""));
    return (await records.work!(file)).goesOn().over;
  };
  const says = (type: string, words: object, stop_reason: string | null = null): Json => line({ type: "assistant", message: { stop_reason, content: [{ type, ...words }] } }), last = (): Json => says("text", { text: "It goes on." }, "end_turn");
  expect(await over(user("go", { permissionMode: "default" }), says("text", { text: "I start it." }))).toBeUndefined();
  expect(await over(last(), line({ type: "system", subtype: "turn_duration" }))).toBe(true);
  // somebody looks at the models meanwhile
  expect(await over(user("<command-name>/model</command-name>"), user("<local-command-stdout>Kept</local-command-stdout>"))).toBe(true);
  expect(await over(user("A hook says", { isMeta: true }))).toBeUndefined();
  expect(await over(last())).toBe(true);
  expect(await over(line({ type: "attachment", attachment: { type: "queued_command", prompt: "<task-notification>\n<task-id>m1</task-id>\n<event>seen</event>\n</task-notification>" } }))).toBeUndefined();
  expect(await over(last())).toBe(true);
  expect(await over(says("thinking", { thinking: "" }))).toBeUndefined();
  // somebody stopped it
  expect(await over(user("[Request interrupted by user]"))).toBe(true);
});

it("tells what Claude wrote for whoever comes back, without how that is turned off, and for how long it worked", async () => {
  const file = join(folder, `${crypto.randomUUID()}.jsonl`), at = (seconds: number): string => new Date(Date.UTC(2026, 11, 28) + seconds * 1_000).toISOString();
  const asks = (seconds: number): Json => user("go", { timestamp: at(seconds), promptSource: "typed", permissionMode: "default" }), answers = (seconds: number): Json => line({ type: "assistant", timestamp: at(seconds), message: { stop_reason: "end_turn", content: [{ type: "text", text: "Done." }] } });
  writeFileSync(file, [asks(0), answers(18), line({ type: "system", subtype: "away_summary", timestamp: at(900), content: "It is done. Next: push it. (turn off recaps in /config)" }), asks(2_000), answers(2_060)].map((value) => `${JSON.stringify(value)}\n`).join(""));
  expect((await records.read(file))!.entries.filter(({ type }) => type === "note")).toMatchObject([{ of: "recap", text: "It is done. Next: push it." }]);
  const { worked, whole } = await records.work!(file, true);
  expect({ worked, whole }).toEqual({ worked: 78_000, whole: true });
  // nobody works while a person is asked
  const other = join(folder, `${crypto.randomUUID()}.jsonl`), asked = line({ type: "assistant", timestamp: at(10), message: { content: [{ type: "tool_use", id: "q", name: "AskUserQuestion", input: {} }, { type: "tool_use", id: "r", name: "Read", input: {} }] } });
  writeFileSync(other, [asks(0), asked, answers(3_610), line({ type: "assistant", timestamp: at(3_620), message: { stop_reason: "end_turn", content: [{ type: "text", text: "All of it." }] } })].map((value) => `${JSON.stringify(value)}\n`).join(""));
  expect((await records.work!(other, true)).worked).toBeLessThan(21_000);
  // and it goes on with their answer
  const told = join(folder, `${crypto.randomUUID()}.jsonl`);
  writeFileSync(told, [asks(0), asked, line({ type: "user", timestamp: at(20), message: { role: "user", content: [{ type: "tool_result", tool_use_id: "q", content: "Red" }] } }), answers(80)].map((value) => `${JSON.stringify(value)}\n`).join(""));
  expect((await records.work!(told, true)).worked).toBeWithin(69_000, 72_000);
  // also where what was called beside it is written down a moment later
  const beside = join(folder, `${crypto.randomUUID()}.jsonl`), calls = (seconds: number, id: string, name: string): Json => line({ type: "assistant", timestamp: at(seconds), message: { content: [{ type: "tool_use", id, name, input: {} }] } });
  writeFileSync(beside, [asks(0), calls(10, "q", "AskUserQuestion"), calls(11, "r", "Read"), line({ type: "user", timestamp: at(3_600), message: { role: "user", content: [{ type: "tool_result", tool_use_id: "q", content: "Red" }] } }), answers(3_660)].map((value) => `${JSON.stringify(value)}\n`).join(""));
  expect((await records.work!(beside, true)).worked).toBeWithin(69_000, 72_000);
  // of two that are asked together the wait lasts until both are answered
  const two = join(folder, `${crypto.randomUUID()}.jsonl`), says = (seconds: number, id: string): Json => line({ type: "user", timestamp: at(seconds), message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "Red" }] } });
  writeFileSync(two, [asks(0), calls(10, "q", "AskUserQuestion"), calls(10, "r", "AskUserQuestion"), says(1_800, "q"), says(3_600, "r"), answers(3_660)].map((value) => `${JSON.stringify(value)}\n`).join(""));
  expect((await records.work!(two, true)).worked).toBeWithin(69_000, 72_000);
});

it("counts no pause as work, between commands that Claude answers itself, before the next message or after a turn that was cut off", async () => {
  const at = (seconds: number): string => new Date(Date.UTC(2026, 11, 28, 2) + seconds * 1_000).toISOString(), says = (seconds: number, stop: string | null, text: string): Json => line({ type: "assistant", timestamp: at(seconds), message: { stop_reason: stop, content: [{ type: "text", text }] } });
  const asks = (seconds: number): Json => user("go", { timestamp: at(seconds), promptSource: "typed", permissionMode: "default" }), effort = (seconds: number): Json[] => ["<command-name>/effort</command-name>\n<command-args>medium</command-args>", "<local-command-stdout>Set effort level to medium</local-command-stdout>"].map((text) => user(text, { timestamp: at(seconds) }));
  const worked = async (...lines: Json[]): Promise<number> => { const file = join(folder, `${crypto.randomUUID()}.jsonl`); writeFileSync(file, lines.map((value) => `${JSON.stringify(value)}\n`).join("")); return (await records.work!(file, true)).worked; };
  const turn = [asks(0), says(14, "end_turn", "Done.")], commands = [1_161, 1_170, 3_390, 11_580].flatMap(effort);
  expect(await worked(...turn, ...commands)).toBe(14_000);
  expect(await worked(...turn, ...commands, asks(20_000), says(20_005, "end_turn", "Done."))).toBe(19_000);
  // one on the way of a turn takes nothing of that away
  expect(await worked(asks(0), says(5, null, "First."), ...effort(8), says(20, "end_turn", "Done."))).toBe(20_000);
  // the program went in the midst of its turn
  expect(await worked(asks(0), says(5, null, "First."), ...effort(9_000), ...effort(9_900), asks(10_000), says(10_002, "end_turn", "Done."))).toBe(7_000);
});

it("reads what a conversation is called once while its record stands as it did, and anew once it has more or was written anew", async () => {
  const file = join(folder, "called.jsonl"), asText = (...lines: Json[]): string => lines.map((one) => `${JSON.stringify(one)}\n`).join("");
  /** What it is called, and whether anything was read to tell. */
  const asked = async (): Promise<[string | undefined, boolean]> => {
    await using handle = await open(file);
    using spy = spyOn(Object.getPrototypeOf(handle) as { read(bytes: Buffer, offset: number, size: number, at: number): Promise<unknown> }, "read");
    return [(await records.about(file))?.title, spy.mock.calls.length > 0];
  };
  const said = (words: string): string => asText({ ...user(words, { cwd: "/shop", sessionId: "called" }), uuid: "first", parentUuid: null }, { type: "assistant", uuid: "second", parentUuid: "first", sessionId: "called", message: { role: "assistant", content: [{ type: "text", text: "x".repeat(300_000) }] } });
  writeFileSync(file, said("Build the till"));
  // written long ago by its own time, and looked at three seconds after it was put there
  utimesSync(file, 1_000, 1_000);
  using clock = spyOn(Date, "now").mockReturnValue(Math.ceil(statSync(file).ctimeMs) + 3_000);
  expect([await asked(), await asked()]).toEqual([["Build the till", true], ["Build the till", false]]);
  // written anew in place, as long as it was
  writeFileSync(file, said("Build the tilt"));
  utimesSync(file, 2_000, 2_000);
  clock.mockReturnValue(Math.ceil(statSync(file).ctimeMs) + 3_000);
  expect([await asked(), await asked()]).toEqual([["Build the tilt", true], ["Build the tilt", false]]);
  appendFileSync(file, asText({ type: "custom-title", customTitle: "The till", sessionId: "called" }));
  // looked at a second after it changed: its times might not tell the next change, so it is read each time
  clock.mockReturnValue(Math.ceil(statSync(file).ctimeMs) + 1_000);
  expect([await asked(), await asked()]).toEqual([["The till", true], ["The till", true]]);
});
