import { afterAll, expect, it, spyOn } from "bun:test";
import { Database } from "bun:sqlite";
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Entry } from "../../wire/v1.ts";
import { records } from "./records.ts";

const folder = mkdtempSync(join(tmpdir(), "codex-records-"));
afterAll(() => rmSync(folder, { recursive: true }));

it("leaves out which memories an answer used, and not what is said of that", async () => {
  const notes = "<oai-mem-citation>\n<citation_entries>\nMEMORY.md:12-14|note=[how to test]\n</citation_entries>\n<rollout_ids>\n01a2a900-42de-7f63-b3f1-ee23b6a494e4\n</rollout_ids>\n</oai-mem-citation>";
  const file = join(folder, "talk.jsonl"), said = [`It is done.\n\n${notes}\n`, `They look so:\n\`\`\`\n${notes}\n\`\`\``, `First \`${notes.slice(0, 18)}\` is written, then the rest.\n${notes}`];
  writeFileSync(file, said.map((text) => `${JSON.stringify({ type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text }] } })}\n`).join(""));
  expect((await records.read(file))!.entries.map((entry) => "text" in entry && entry.text)).toEqual(["It is done.", said[1]!, "First `<oai-mem-citation>` is written, then the rest."]);
});

it("tells of a command what it printed, and of what Codex's runner says before that only what a person needs", async () => {
  const file = join(folder, "commands.jsonl"), runner = (how: string, more = ""): string => `Chunk ID: 993784\nWall time: 0.0512 seconds\n${how}\nOriginal token count: 12\nOutput:\n${more}`;
  const said = [
    [runner("Process exited with code 0", "Wall time: a day\nOutput:\nboth of its own\n"), "Wall time: a day\nOutput:\nboth of its own\n"],
    [runner("Process exited with code 101", "test failed"), "Process exited with code 101\ntest failed"], [runner("Process running with session ID 7"), "Process running with session ID 7\n"],
    ["Exit code: 0\nWall time: 1.2 seconds\nTotal output lines: 900\nOutput:\nok", "ok"], ["Exit code: 10\nWall time: 1 seconds\nOutput:\nno", "Exit code: 10\nno"],
    ["Script completed\nWall time 0.3 seconds\nOutput:\n\nok", "\nok"], ["Script failed\nWall time 0.3 seconds\nOutput:\nno", "Script failed\nno"], ["Success. Updated the following files:\nM a.ts\n", "Success. Updated the following files:\nM a.ts\n"],
  ] as const;
  writeFileSync(file, said.map(([output], i) => [{ type: "function_call", call_id: `c${i}`, name: "exec_command", arguments: '{"cmd":"ls"}' }, { type: "function_call_output", call_id: `c${i}`, output }].map((payload) => `${JSON.stringify({ type: "response_item", payload })}\n`).join("")).join(""));
  const { entries } = (await records.read(file))!, answers = await Promise.all(entries.map(async ({ id }) => (await records.detail(file, id))!.answer));
  expect(answers).toEqual(said.map(([, answer]) => answer));
  expect(entries.map((entry) => entry.type === "tool" && entry.ok)).toEqual([true, false, true, true, false, true, false, true]);
});

it("says of a step that a command failed in it, though its script is over and says nothing of that", async () => {
  const file = join(folder, "scripts.jsonl"), line = (type: string, payload: object): string => `${JSON.stringify({ type, payload })}\n`;
  const ran = (id: string, ...codes: number[]): string[] => [
    line("response_item", { type: "custom_tool_call", call_id: id, name: "exec", input: "await tools.exec_command({ cmd: 'bun test' })" }),
    ...codes.map((code) => line("event_msg", { type: "item_completed", item: { type: "CommandExecution", id: `exec-${id}`, status: code ? "failed" : "completed", exit_code: code } })),
    line("response_item", { type: "custom_tool_call_output", call_id: id, output: "Script completed\nWall time 0.3 seconds\nOutput:\n\n1 fail" }),
  ];
  const lines = [...ran("c1", 0), ...ran("c2", 1), ...ran("c3", 0, 101, 0)], oks = ({ entries }: { entries: unknown[] }) => entries.map((entry) => (entry as { ok: boolean }).ok);
  writeFileSync(file, lines.join(""));
  expect(oks((await records.read(file))!)).toEqual([true, false, false]);
  // that nothing was found, or that two files differ, is no failure, but that the place to look in is not there is one
  const searched = (command: string, code: number): boolean | undefined => { writeFileSync(file, ran("s", code).join("").replace('"exit_code"', `"command":${JSON.stringify(["/bin/bash", "-lc", command])},"exit_code"`)); return undefined; };
  for (const [command, code, ok] of [["cat a | grep -E 'x|y' ", 1, true], ["ls; rg -n \"a|b\" src 2>/dev/null", 1, true], ["diff a b", 1, true], ["cd shop && rg x src", 1, true], ["git diff --exit-code a", 1, true], ["bun test && git diff --stat", 1, false], ["git diff a", 1, false], ["bun run types && rg x src", 1, false], ["rg x nowhere", 2, false], ["grep x a && bun test", 1, false]] as const) { searched(command, code); expect(oks((await records.read(file))!)).toEqual([ok]); }
  // whoever reads on between the command and the end of its script is told the same
  writeFileSync(file, lines.slice(0, 5).join(""));
  const { after } = (await records.read(file))!;
  appendFileSync(file, lines.slice(5).join(""));
  expect(oks((await records.read(file, { after: after! }))!)).toEqual([false, false]);
});

it("tells of a long turn what it began with too: by its words a fork is known from what it was made of", async () => {
  const file = join(folder, "fork.jsonl"), line = (type: string, payload: object): string => `${JSON.stringify({ type, payload })}\n`, message = (role: string, text: string): string => line("response_item", { type: "message", role, content: [{ type: "text", text }] });
  writeFileSync(file, [
    line("turn_context", { model: "gpt-6.2-astra", effort: "high" }), line("event_msg", { type: "task_started", collaboration_mode_kind: "plan" }), message("user", "Now try it the other way"),
    ...Array.from({ length: 60 }, (_, i) => line("response_item", { type: "function_call", call_id: `${i}`, name: "write_stdin", arguments: '{"session_id":7,"chars":""}' }) + line("response_item", { type: "function_call_output", call_id: `${i}`, output: "x".repeat(5_000) })),
    message("assistant", "It works that way too."),
  ].join(""));
  expect(await records.read(file)).toMatchObject({ shown: ["Now try it the other way", "It works that way too."], runs: { model: { id: "gpt-6.2-astra" }, effort: "high", plans: true } });
});

it("says of its last answer that the turn ends with it, and of no word on the way", async () => {
  const file = join(folder, "phases.jsonl");
  writeFileSync(file, ["commentary", "final_answer"].map((phase) => `${JSON.stringify({ type: "response_item", payload: { type: "message", role: "assistant", phase, content: [{ type: "output_text", text: phase }] } })}\n`).join(""));
  expect((await records.read(file))!.entries).toMatchObject([{ text: "commentary", update: true }, { text: "final_answer", ends: true }]);
  expect((await records.read(file))!.entries[0]).not.toHaveProperty("ends");
});

it("says of a question that Codex goes on without that it is one", async () => {
  const file = join(folder, "aside.jsonl");
  writeFileSync(file, `${JSON.stringify({ type: "response_item", payload: { type: "function_call", call_id: "c1", name: "request_user_input_async", arguments: JSON.stringify({ questions: [{ title: "Which colour?", options: ["Red", "Blue"] }] }) } })}\n`);
  expect((await records.read(file))!.entries).toMatchObject([{ type: "text", text: "Which colour?\n- Red\n- Blue", asks: true }]);
  // nobody works while it waits for that
  const waits = join(folder, "aside-waits.jsonl"), call = { type: "function_call", call_id: "c1", name: "request_user_input_async", arguments: JSON.stringify({ questions: [{ title: "Which colour?" }] }) };
  writeFileSync(waits, [event("task_started", 0), lined("response_item", { type: "message", role: "user", content: [{ type: "input_text", text: "Paint it" }] }, { at: 0 }), lined("response_item", call, { at: 10 }), lined("response_item", { type: "message", role: "assistant", content: [{ type: "output_text", text: "Red it is." }] }, { at: 3_610 }), event("task_complete", 3_611)].join(""));
  const { worked } = await records.work!(waits, true);
  expect([worked >= 10_000, worked < 20_000]).toEqual([true, true]);
});

it("tells where a turn ends, and that one began since, though nobody has said a word", async () => {
  const file = join(folder, "turns.jsonl"), event = (type: string, more = {}): string => `${JSON.stringify({ type: "event_msg", payload: { type, ...more } })}\n`;
  const over = async (more: string): Promise<unknown> => { appendFileSync(file, more); const { runs, entries } = (await records.read(file))!; return [runs?.over, entries.length]; };
  writeFileSync(file, "");
  expect(await over(event("task_started", { collaboration_mode_kind: "default" }))).toEqual([false, 0]);
  expect(await over(event("task_complete"))).toEqual([true, 0]);
  expect(await over(event("task_started"))).toEqual([false, 0]);
  expect(await over(event("turn_aborted", { reason: "interrupted" }))).toEqual([true, 1]);
  // what came since it was read last says it too, and nothing where nothing of it was told
  const { after } = (await records.read(file))!;
  expect((await records.read(file, { after: after! }))!.runs).toBeUndefined();
  appendFileSync(file, event("task_started"));
  expect((await records.read(file, { after: after! }))!.runs).toEqual({ over: false });
});

it("says that a turn goes on until it ends or is broken off, however much is written after that, and not where its program ended in the midst of it", async () => {
  const output = (at: number): string => lined("response_item", { type: "function_call_output", call_id: "c1", output: "x".repeat(30_000) }, { at }), late = [output(11), output(12), output(13)].join("");
  const told: unknown[] = [];
  for (const [n, lines] of [
    // an older Codex says of none that it began
    output(1), event("task_started", 0) + late, event("task_started", 0) + event("turn_aborted", 10) + late, event("task_started", 0) + event("task_complete", 10) + late,
    event("task_started", 0) + event("turn_aborted", 10) + late + event("task_started", 20) + output(21),
  ].entries()) {
    const file = join(folder, `turn-${n}.jsonl`), first = join(folder, `turn-${n}-first.jsonl`);
    // read at once, and followed as it grows
    writeFileSync(first, lines);
    writeFileSync(file, "");
    let on = false;
    for (const line of lines.split(/(?<=\n)/)) { appendFileSync(file, line); on = await records.inTurn!(file); }
    told.push([on, await records.inTurn!(first), await records.inTurn!(first, START + 13_000), await records.inTurn!(first, START + 30_000)]);
  }
  expect(told).toEqual([[true, true, false, false], [true, true, true, false], [false, false, false, false], [false, false, false, false], [true, true, true, false]]);
});

it("gives nobody the words that Codex tells the model in their place, and them what they did instead", async () => {
  const kept = (kind: string | undefined, ...parts: string[]) => ({ type: "response_item", payload: { type: "message", role: "user", content: parts.map((text) => ({ type: "input_text", text })), ...kind && { internal_chat_message_metadata_passthrough: { content_item_kinds: parts.map(() => kind) } } } }), says = (...parts: string[]) => kept(undefined, ...parts);
  const goal = (text: string) => says(`<codex_internal_context source="user_goal">\n${text}\n</codex_internal_context>`), review = (target: object, user_facing_hint: string) => ({ type: "event_msg", payload: { type: "item_completed", item: { type: "EnteredReviewMode", target, user_facing_hint } } });
  const done = says("<user_action>\n  <context>User initiated a review task. Here's the full review output from reviewer model.</context>\n  <action>review</action>\n  <results>\n  Two names are unclear.\n  </results>\n  </user_action>\n");
  const long = "Read all of it. ".repeat(50).trim(), set = (objective: string, more: object) => ({ type: "event_msg", payload: { type: "thread_goal_updated", threadId: "t1", goal: { objective, status: "active" }, ...more } }), voice = (input: string, said: string, source = "") => says(`<realtime_delegation>\n${source}  <input>${input}</input>\n  <transcript_delta>${said}</transcript_delta>\n</realtime_delegation>`);
  const schedule = "<heartbeat>\n  <automation_id>a1</automation_id>\n  <instructions>\nLook for new issues, not in <instructions>x</instructions>.\n  </instructions>\n</heartbeat>", asks = '<codex_internal_context source="user_goal">\nUser cleared the goal.\n</codex_internal_context>\nWhat does this mean?';
  const pasted = "What is this?\n<user_action>\n  <action>review</action>\n</user_action>", file = join(folder, "own.jsonl");
  writeFileSync(file, [
    says("# AGENTS.md instructions for /work\n\n<INSTRUCTIONS>\nBe short.\n</INSTRUCTIONS>", "<environment_context>\n  <cwd>/work</cwd>\n</environment_context>"),
    says("<recommended_plugins>\n- Drive\n</recommended_plugins>"), says('<codex_internal_context source="goal">\nContinue working toward the goal.\n</codex_internal_context>'), says('<hook_prompt hook_run_id="h1">Run the tests first.</hook_prompt>'), says("<turn_aborted>\nThe user interrupted.\n</turn_aborted>"),
    goal('User set the goal: "All \\"slow\\" tests pass"\nUser set goal status: "active".'), set('All "slow" tests pass', {}), goal('User set goal status: "paused".'), goal('User set goal status: "active".'), set(long, { turnId: "t1" }), goal("User set the goal: [objective omitted; exceeds the evidence limit]."), set(long, {}), goal("User cleared the goal."),
    review({ type: "custom", instructions: "Look at the names" }, "Look at the names"), done, { type: "event_msg", payload: { type: "entered_review_mode", target: { type: "baseBranch", branch: "main" }, user_facing_hint: "changes against 'main'" } }, done,
    says(schedule), kept("user.heartbeat", schedule), kept("user.text", schedule), voice("Is a &lt; b?", "user: Is a &lt; b?"), voice("The user just ended their realtime session.", "assistant: It is.\nuser: Thanks\nBye", "  <source>transcript_tail_flush</source>\n"), says(asks), kept("user.text", asks),
    says('<image name=[Image #1] path="/tmp/a>b.png">', "Look", "</image>"), says('<external_ide-context>\nmain.ts\n</external_ide-context>'),
    says(pasted), says("<project>\nmine\n</project>"),
  ].map((line) => `${JSON.stringify(line)}\n`).join(""));
  expect((await records.read(file))!.entries.map((entry) => "text" in entry && `${entry.type}: ${entry.text}`)).toEqual([
    'user: /goal All "slow" tests pass', "note: Goal paused", "user: /goal resume", `user: /goal ${long}`, "note: Goal cleared", "user: /review Look at the names", "user: /review", "note: changes against 'main'",
    ...Array(2).fill("user: Look for new issues, not in <instructions>x</instructions>."), `user: ${schedule}`, "user: Is a < b?", "user: Thanks\nBye", `user: ${asks}`, `user: ${asks}`, "user: Look",
    `user: ${pasted}`, "user: <project>\nmine\n</project>",
  ]);
});

it("tells how it stands with a goal, also where only its words to the model say that", async () => {
  const file = join(folder, "goal.jsonl"), says = (text: string): string => lined("response_item", { type: "message", role: "user", content: [{ type: "input_text", text: `<codex_internal_context source="user_goal">\n${text}\n</codex_internal_context>` }] });
  const goal = async (more: string): Promise<unknown> => { appendFileSync(file, more); return (await records.work!(file, true)).goal; };
  expect(await goal(event("thread_goal_updated", 0, { goal: { objective: "All tests pass", status: "active" } }))).toEqual({ text: "All tests pass", state: "active" });
  expect(await goal(says('User set goal status: "paused".'))).toEqual({ text: "All tests pass", state: "paused" });
  expect(await goal(says('User set goal status: "active".'))).toEqual({ text: "All tests pass", state: "active" });
  expect(await goal(says("User cleared the goal."))).toBeUndefined();
});

it("reads a heartbeat that never ends at once", async () => {
  const file = join(folder, "open.jsonl"), from = performance.now();
  writeFileSync(file, `${JSON.stringify({ type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: `<heartbeat><instructions>${"\n".repeat(20_000)}</heartbeat>` }] } })}\n`);
  expect((await records.read(file))!.entries).toHaveLength(1);
  expect(performance.now() - from).toBeLessThan(2_000);
});

it("knows from a limit's words when it is over, by the clock of this PC", async () => {
  // one that is past already is that of an hour that comes twice, as summer time ends
  const at = new Date(2026, 11, 24, 22, 48, 18), ends = (error: object | null): string => `${JSON.stringify({ timestamp: at.toISOString(), type: "event_msg", payload: { type: "task_complete", error } })}\n`, file = join(folder, "limits.jsonl");
  const limit = (when: string): string => ends({ message: `You’ve hit your usage limit. Visit https://chatgpt.com/settings/usage to purchase more credits or try again ${when}.`, codex_error_info: "usage_limit_exceeded" });
  writeFileSync(file, [limit("at 10:58 PM"), ends({ message: "You've hit your usage limit. Try again at 10:58 PM.", codex_error_info: "usage_limit_exceeded" }), limit("at Dec 29th, 2026 1:54 PM"), limit("later"), limit("at 9:58 PM"), ends({ message: "stream disconnected", codex_error_info: "other" }), ends(null)].join(""));
  expect((await records.read(file))!.entries.map((entry) => entry.type === "note" && entry.failed && entry.limit)).toEqual([...Array(2).fill({ opens: +new Date(2026, 11, 24, 22, 58) }), { opens: +new Date(2026, 11, 29, 13, 54) }, ...Array(2).fill({ opens: null }), undefined]);
});

const lined = (type: string, payload: object, { at = 0, ...more }: { at?: number; ordinal?: number } = {}): string => `${JSON.stringify({ timestamp: new Date(START + at * 1000).toISOString(), type, payload, ...more })}\n`;
const START = Date.UTC(2026, 11, 25), event = (type: string, at: number, more = {}): string => lined("event_msg", { type, ...more }, { at });
const item = (item: object, at = 0): string => event("item_completed", at, { item });
const idOf = (sign: string): string => `01a2a564-3968-74e0-8e21-${sign.repeat(12)}`;
/** A home with these conversations in its list: by the sign of each its path among the helpers, all of which `a` has started. */
function homeWith(name: string, all: Record<string, string | null>): { list: Database; at: (sign: string) => string } {
  const home = join(folder, name), at = (sign: string): string => join(home, "sessions", `rollout-2026-12-25T01-00-00-${idOf(sign)}.jsonl`);
  mkdirSync(join(home, "sessions"), { recursive: true });
  const list = new Database(join(home, "state_5.sqlite"));
  list.run("CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT, agent_path TEXT, created_at INTEGER)");
  list.run("CREATE TABLE thread_spawn_edges (parent_thread_id TEXT, child_thread_id TEXT PRIMARY KEY, status TEXT)");
  for (const [n, [sign, path]] of Object.entries(all).entries()) {
    list.run("INSERT INTO threads VALUES (?, ?, ?, ?)", [idOf(sign), at(sign), path, n]);
    if (sign !== "a" && path !== "/root/other") list.run("INSERT INTO thread_spawn_edges VALUES (?, ?, 'open')", [idOf("a"), idOf(sign)]);
  }
  writeFileSync(at("a"), "");
  return { list, at };
}
const standing = async (file: string, since = 0): Promise<string[]> => (await records.work!(file, true)).tasks(since).map(({ title, state }) => `${title}: ${state}`);
const call = (name: string, id: string): string => lined("response_item", { type: "function_call", namespace: "collaboration", name, call_id: id, arguments: "{}" });
const does = (kind: string, name: string, at: number, id = `${kind}-${name}`): string => item({ type: "SubAgentActivity", id, kind, agent_thread_id: `t-${name}`, agent_path: `/root/${name}`, model: null, reasoning_effort: null }, at);

it("tells which helpers run, and how each one ended", async () => {
  // no list says where their own records are
  const file = join(folder, "helpers.jsonl"), then = (...more: string[]): Promise<string[]> => { appendFileSync(file, more.join("")); return standing(file); };
  writeFileSync(file, "");
  expect(await then(call("spawn_agent", "c1"), does("started", "tax", 1, "c1"), call("spawn_agent", "c2"), does("started", "till", 2, "c2"))).toEqual(["till: runs", "tax: runs"]);
  // the older way to write the same down
  expect(await then(event("sub_agent_activity", 3, { event_id: "c3", kind: "started", agent_thread_id: "t-cart", agent_path: "/root/cart" }), does("completed", "tax", 4))).toEqual(["cart: runs", "till: runs", "tax: done"]);
  // a word to one that has ended sets it to no work
  expect(await then(call("send_message", "c4"), does("interacted", "tax", 5, "c4"), does("interrupted", "cart", 5))).toEqual(["till: runs", "cart: cancelled", "tax: done"]);
  expect(await then(call("followup_task", "c5"), does("interacted", "tax", 6, "c5"))).toEqual(["tax: runs", "till: runs", "cart: cancelled"]);
});

it("asks the own record of one that seems to run how it stands", async () => {
  const { list, at } = homeWith("own", { a: null, b: "/root/tax", c: "/root/till", d: "/root/cart" }), of = (since?: number): Promise<string[]> => standing(at("a"), since);
  using _ = list;
  for (const sign of ["b", "c", "d"]) writeFileSync(at(sign), event("task_started", 1));
  appendFileSync(at("a"), [does("started", "tax", 1), does("started", "till", 1), does("started", "cart", 1)].join(""));
  expect(await of()).toEqual(["cart: runs", "till: runs", "tax: runs"]);
  // one fails, and somebody stops another in its own terminal: its Codex hears of neither
  appendFileSync(at("b"), event("task_complete", 5, { error: { message: "No more of it today" } }));
  appendFileSync(at("c"), event("turn_aborted", 6, { reason: "interrupted" }));
  appendFileSync(at("d"), lined("response_item", { type: "reasoning", summary: [] }, { at: 60 }));
  expect(await of()).toEqual(["cart: runs", "till: cancelled", "tax: failed"]);
  expect((await records.work!(at("a"), true)).tasks()[2]).toMatchObject({ id: "/root/tax", began: START + 1000, ended: START + 5000 });
  // the terminal was opened anew: one that wrote since then is at work all the same, in the program that all of them share
  expect([await of(START + 30_000), await of(START + 90_000)]).toEqual([["cart: runs", "till: cancelled", "tax: failed"], ["cart: lost", "till: cancelled", "tax: failed"]]);
  // it has not begun with what it is to do now, and then has done it
  appendFileSync(at("a"), [call("followup_task", "c1"), does("interacted", "tax", 100, "c1")].join(""));
  expect(await of()).toEqual(["tax: runs", "cart: runs", "till: cancelled"]);
  appendFileSync(at("b"), [event("task_started", 101), event("task_complete", 102)].join(""));
  expect(await of()).toEqual(["cart: runs", "tax: done", "till: cancelled"]);
  // somebody writes to the one they had stopped
  appendFileSync(at("c"), event("task_started", 110));
  expect((await records.work!(at("a"), true)).tasks()[0]).toMatchObject({ id: "/root/till", title: "till", state: "runs", began: START + 110_000 });
  appendFileSync(at("c"), event("task_complete", 120));
  expect(await of()).toEqual(["cart: runs", "till: done", "tax: done"]);
  // what it writes after its end is no work, also where that is long
  appendFileSync(at("d"), [event("turn_aborted", 130), lined("response_item", { type: "function_call_output", call_id: "c9", output: "x".repeat(300_000) }, { at: 131 })].join(""));
  expect(await of()).toEqual(["cart: cancelled", "till: done", "tax: done"]);
});

it("keeps the helpers that ended last, whoever tells of it", async () => {
  const names = Array.from({ length: 15 }, (_, i) => String.fromCharCode(98 + i)), { list, at } = homeWith("many", Object.fromEntries([["a", null], ...names.map((sign) => [sign, `/root/${sign}`])]));
  using _ = list;
  // every third says so itself only, and what follows the end of one is longer than what is read at first
  for (const [i, sign] of names.entries()) writeFileSync(at(sign), [event("task_started", 1), event(i % 3 ? "task_complete" : "turn_aborted", 100 + i), ...i === 3 ? [lined("response_item", { type: "reasoning", summary: "x".repeat(300_000) }, { at: 200 })] : []].join(""));
  appendFileSync(at("a"), [...names.map((sign) => does("started", sign, 1)), ...names.flatMap((sign, i) => i % 3 ? [does("completed", sign, 100 + i)] : [])].join(""));
  expect(await standing(at("a"))).toEqual(names.slice(-10).reverse().map((sign) => `${sign}: ${names.indexOf(sign) % 3 ? "done" : "cancelled"}`));
});

it("tells it of helpers that have no path too", async () => {
  const { list, at } = homeWith("older", { a: null, b: null, c: null }), of = (): Promise<string[]> => standing(at("a"));
  using _ = list;
  const does = (tool: string, sign: string, state: unknown, prompt: string, when: number): string => item({ type: "CollabAgentToolCall", tool, status: "completed", receiver_thread_ids: [idOf(sign)], receiver_agents: [{ thread_id: idOf(sign), agent_nickname: "Robie" }], agents_states: { [idOf(sign)]: state }, prompt }, when);
  for (const sign of ["b", "c"]) writeFileSync(at(sign), event("task_started", 1));
  appendFileSync(at("a"), [does("spawn_agent", "b", "pending_init", "Read the tax\nand tell me", 1), does("spawn_agent", "c", "pending_init", "", 1)].join(""));
  expect(await of()).toEqual(["Robie: runs", "Read the tax: runs"]);
  for (const sign of ["b", "c"]) appendFileSync(at(sign), event("task_complete", 5));
  expect((await of()).sort()).toEqual(["Read the tax: done", "Robie: done"]);
  appendFileSync(at("a"), [does("send_input", "b", { completed: "It adds up." }, "Once more", 7), does("send_input", "c", "not_found", "And you", 7)].join(""));
  expect(await of()).toEqual(["Read the tax: runs", "Robie: done"]);
  expect((await records.read(at("a")))!.entries).toEqual([]);
});

it("finds what a helper of the conversation says, without what it was given of that", async () => {
  const { list, at } = homeWith("home", { a: null, b: "/root/tax", c: "/root/till", d: "/root/other" });
  using _ = list;
  const says = (role: string, text: string, ordinal: number): string => lined("response_item", { type: "message", role, content: [{ type: "input_text", text }] }, { ordinal });
  const given = Array.from({ length: 60 }, (_, i) => says(i % 2 ? "assistant" : "user", `${i} ${"of the shop ".repeat(1000)}`, i + 1)), file = at("b"), find = (task: string, from = "a"): Promise<string | null> => records.helper!(at(from), task);
  writeFileSync(at("a"), given.join(""));
  writeFileSync(at("d"), given.join(""));
  writeFileSync(file, [lined("session_meta", { id: idOf("b"), subagent_history_start_ordinal: 61 }, { ordinal: 0 }), ...given].join(""));
  expect([await find("/root/tax"), await find(idOf("b"))]).toEqual([file, file]);
  // one whose record is gone, one of somebody else, and nothing at all
  expect([await find("/root/till"), await find("/root/tax", "d"), await find("/root/other"), await find(idOf("d")), await find("../x"), await records.helper!(join(folder, "nowhere.jsonl"), "/root/tax")]).toEqual(Array(6).fill(null));
  // a name goes to who has it now
  list.run("INSERT INTO threads VALUES (?, ?, '/root/tax', 9)", [idOf("e"), at("e")]);
  list.run("INSERT INTO thread_spawn_edges VALUES (?, ?, 'open')", [idOf("a"), idOf("e")]);
  writeFileSync(at("e"), "");
  appendFileSync(at("a"), given[0]!);
  expect([await find("/root/tax"), await find(idOf("b"))]).toEqual([at("e"), file]);
  // it has said nothing yet
  const { entries, before, after } = (await records.read(file))!;
  expect([entries, before]).toEqual([[], null]);
  appendFileSync(file, says("assistant", "The tax adds up.", 61));
  expect((await records.read(file, { after: after! }))!.entries).toMatchObject([{ text: "The tax adds up." }]);
  expect(await records.read(file, { files: true })).toMatchObject({ entries: [{ text: "The tax adds up." }], before: null });
  // all that was said stands in the conversation itself
  expect((await records.read(at("a")))!.entries).toHaveLength(61);
});

it("knows whether a command was left running whose end it does not tell", async () => {
  const file = join(folder, "left.jsonl"), at = "2026-12-25T06:00:00.000Z", since = Date.parse(at);
  const call = (id: string, name: string, given: object, how: string) => [{ type: "function_call", call_id: id, name, arguments: JSON.stringify(given) }, { type: "function_call_output", call_id: id, output: `Chunk ID: 1\nWall time: 1 seconds\n${how}\nOutput:\n` }].map((payload) => `${JSON.stringify({ timestamp: at, type: "response_item", payload })}\n`).join("");
  writeFileSync(file, call("a", "exec_command", { cmd: "make" }, "Process running with session ID 7"));
  expect([await records.leaves!(file, 0), await records.leaves!(file, since + 1)]).toEqual([true, false]);
  writeFileSync(file, call("a", "exec_command", { cmd: "make" }, "Process running with session ID 7") + call("b", "write_stdin", { session_id: 7, chars: "" }, "Process exited with code 0"));
  expect(await records.leaves!(file, 0)).toBe(false);
  // as Codex 0.179 has its commands run by a script
  const script = (id: string, input: string, ...said: string[]) => [{ type: "custom_tool_call", call_id: id, name: "exec", input }, { type: "custom_tool_call_output", call_id: id, output: said.map((text) => ({ type: "input_text", text })) }].map((payload) => `${JSON.stringify({ timestamp: at, type: "response_item", payload })}\n`).join("");
  const began = script("a", 'const r = await tools.exec_command({cmd:"sleep 200",yield_time_ms:1000});\ntext(r);\n', "Script completed\nWall time 1.4 seconds\nOutput:\n", '{"chunk_id":"009f75","wall_time_seconds":1.001768724,"session_id":83314,"original_token_count":0,"output":""}');
  const after = async (text: string) => { writeFileSync(file, text); return records.leaves!(file, 0); };
  expect(await after(began)).toBe(true);
  expect(await after(began + script("b", "text(await tools.write_stdin({session_id: 83314, chars: ''}))", "Script completed\nOutput:\n", '{"wall_time_seconds":1,"exit_code":0,"output":""}'))).toBe(false);
  expect(await after(script("a", "text(await tools.exec_command({cmd:'cat a.json'}))", "Script completed\nOutput:\n", '{"wall_time_seconds":1,"exit_code":0,"output":"{\\"session_id\\": 5}"}'))).toBe(false);
  const waits = script("a", "await tools.exec_command({cmd:'make'})", "Script running with cell ID 3\nWall time 10 seconds\nOutput:\n");
  expect([await after(waits), await after(waits + call("b", "wait", { cell_id: "3" }, "").replace(/Chunk ID: 1/, "Script completed"))]).toEqual([true, false]);
});

/** A rollout as today's Codex writes one: a turn begins with what it runs and a person's words, and each command is followed by its answer and by the count of tokens. */
const PATCH = "*** Begin Patch\n*** Update File: a.ts\n@@\n-one\n+two\n*** End Patch", OUTPUT = "x".repeat(9_000);
const wordsOf = (text: string, at: number): string => lined("response_item", { type: "message", role: "user", content: [{ type: "input_text", text }] }, { at });
const turnOf = (text: string, at: number, model = "gpt-6.3-astra", mode = "default"): string => event("task_started", at, { collaboration_mode_kind: mode }) + lined("turn_context", { model, effort: "high" }, { at }) + wordsOf(text, at);
/** The command `n`. Each tenth is a script with a patch in it, which is told as two calls and its answer as two; of the others each answer is told under that second name too, which no call has. */
const stepOf = (n: number, counted = true): string => (n % 10
  ? lined("response_item", { type: "function_call", call_id: `c${n}`, name: "exec_command", arguments: JSON.stringify({ cmd: `ls part${n}` }) }) + lined("response_item", { type: "function_call_output", call_id: `c${n}`, output: OUTPUT })
  : lined("response_item", { type: "custom_tool_call", call_id: `c${n}`, name: "exec", input: `await tools.apply_patch(${JSON.stringify(PATCH)});\nawait tools.exec_command({ cmd: "npm test" });` }) + lined("response_item", { type: "custom_tool_call_output", call_id: `c${n}`, output: `Script completed\nWall time 0.4 seconds\nOutput:\n${OUTPUT}` }))
  + (counted ? event("token_count", 0, { info: { last_token_usage: { total_tokens: 1_000 + n }, model_context_window: 258_400 } }) : "");
const stepsOf = (first: number, many: number, counted = true): string => Array.from({ length: many }, (_, n) => stepOf(first + n, counted)).join("");
/** What a rollout says with its newest page that it runs: the model, the effort, whether it plans, whether its turn is over, and how many tokens it holds. */
const runsOf = async (file: string): Promise<unknown[]> => { const { runs, before } = (await records.read(file))!; return [before === null ? "all of it" : runs?.model?.id, runs?.effort, runs?.plans, runs?.over, runs?.context?.used]; };
/** A look at the newest page of a rollout: whether that is a part of it of no more than some entries, and how many megabytes were read for the look. */
async function lookAt(file: string): Promise<{ page: boolean; megabytes: number }> {
  await using handle = await open(file);
  using spy = spyOn(Object.getPrototypeOf(handle) as { read(bytes: Buffer, offset: number, size: number, at: number): Promise<unknown> }, "read");
  const { entries, before } = (await records.read(file))!;
  return { page: before !== null && entries.length >= 40 && entries.length < 200, megabytes: Math.ceil(spy.mock.calls.reduce((sum, [, , size]) => sum + size, 0) / 1e6) };
}

it("reads for its newest page the end of a long rollout, and little more for each command more", async () => {
  // 18 MB: a turn of 1,700 commands, and one of 300 that goes on
  const file = join(folder, "long.jsonl"), calls = (many: number): number => many + Math.ceil(many / 10);
  writeFileSync(file, turnOf("Build the till", 1) + stepsOf(0, 1_700) + event("task_complete", 2) + turnOf("Now the tax", 3) + stepsOf(1_700, 300));
  // the page's megabyte, and once those that lead back to where its turn began
  expect(await lookAt(file)).toEqual({ page: true, megabytes: 4 });
  appendFileSync(file, stepOf(2_000));
  expect(await lookAt(file)).toEqual({ page: true, megabytes: 2 });
  // when a person wrote last stands before the page, and is told with it
  expect([(await records.read(file))!.wrote, await runsOf(file)]).toEqual([START + 3_000, ["gpt-6.3-astra", "high", false, false, 3_000]]);
  // a turn that began since, and whose beginning the page has left
  appendFileSync(file, event("task_complete", 4) + turnOf("And the ledger", 5, "gpt-6.2-astra", "plan") + stepsOf(2_001, 130));
  expect(await lookAt(file)).toEqual({ page: true, megabytes: 3 });
  expect([(await records.read(file))!.wrote, await runsOf(file)]).toEqual([START + 5_000, ["gpt-6.2-astra", "high", true, false, 3_130]]);
  // page by page it is every message and every call still, each once, in its order and with its answer: no page parts the two
  const all: { id: string; type: string; ok?: boolean | null }[] = [];
  for (let before: string | null | undefined; before !== null;) {
    const page: { entries: { id: string; type: string }[]; before: string | null } = (await records.read(file, before === undefined ? {} : { before }))!;
    all.unshift(...page.entries);
    before = page.before;
  }
  const tools = all.filter(({ type }) => type === "tool");
  expect([all.length - tools.length, tools.length, new Set(all.map(({ id }) => id)).size, all.every(({ id }, at) => at === 0 || Number(all[at - 1]!.id) < Number(id)), tools.every(({ ok }) => ok === true)]).toEqual([3, calls(2_131), all.length, true, true]);
}, 30_000);

it("tells page by page, as a chat asks for them, what it tells of all of a long rollout at once: every entry, and the files each turn changed", async () => {
  // three turns of 150 commands, each tenth of which changes a file; the last one goes on
  const file = join(folder, "paged.jsonl"), changed = (n: number): string => event("patch_apply_end", 0, { success: true, changes: { [`/shop/part${n % 4}.ts`]: { type: "update", unified_diff: `@@ -1 +1 @@\n-${n}\n+${n + 1}\n` } } });
  const turn = (n: number): string => turnOf(`Turn ${n}`, n) + Array.from({ length: 150 }, (_, step) => stepOf(n * 150 + step) + (step % 10 ? "" : changed(n * 150 + step))).join("");
  writeFileSync(file, turn(0) + event("task_complete", 1) + turn(1) + event("task_complete", 2) + turn(2));
  const pages: Entry[][] = [];
  for (let before: string | null | undefined; before !== null;) {
    const page: { entries: Entry[]; before: string | null } = (await records.read(file, before === undefined ? { files: true } : { files: true, before }))!;
    pages.unshift(page.entries);
    before = page.before;
  }
  const whole = (await records.read(file, { after: "0", files: true }))!.entries, joined = pages.flat();
  // each of the two turns that ended tells its files once
  expect([pages.length > 3, whole.filter(({ type }) => type === "files").length, Bun.deepEquals(joined, whole)]).toEqual([true, 2, true]);
});

it("tells the lines a rollout is known by without a page of it, and reads for them only what it has got since", async () => {
  const file = join(folder, "known.jsonl"), copy = join(folder, "known-copy.jsonl"), looks: unknown[] = [];
  /** Whether they are the end of what a page shows to somebody who reads the rollout for the first time, and how many tenths of a megabyte the look read. */
  const look = async (): Promise<void> => {
    await using handle = await open(file);
    using spy = spyOn(Object.getPrototypeOf(handle) as { read(bytes: Buffer, offset: number, size: number, at: number): Promise<unknown> }, "read");
    const lines = await records.known!(file), tenths = Math.ceil(spy.mock.calls.reduce((sum, [, , size]) => sum + size, 0) / 100_000);
    copyFileSync(file, copy);
    looks.push([lines.length, Bun.deepEquals(lines, (await records.read(copy))!.shown.slice(-50)), tenths]);
  };
  // 18 MB in one turn: back from its end until there are fifty of them
  writeFileSync(file, turnOf("Build the till", 1) + stepsOf(0, 1_900));
  await look();
  // a command more: that command, and the bytes by which what was found is known again
  appendFileSync(file, stepOf(1_900));
  await look();
  // 6 MB more at once: again back from the end until there are fifty, and not all that came
  appendFileSync(file, stepsOf(1_901, 600));
  await look();
  // nothing more: only the bytes it is known again by
  await look();
  // written anew and shorter, with fewer of them than fifty: all of it
  writeFileSync(file, turnOf("Another one", 1) + stepsOf(0, 30));
  await look();
  expect(looks).toEqual([[50, true, 6], [50, true, 2], [50, true, 6], [50, true, 1], [34, true, 4]]);
});

it("tells with its newest page the latest word before it on what it runs: also one said on the way of a turn", async () => {
  const file = join(folder, "way.jsonl");
  // plan mode is left and another model taken on the way of a turn; the 200 commands after that count no tokens
  writeFileSync(file, turnOf("Build the till", 1, "gpt-6.3-astra", "plan") + stepsOf(0, 100) + event("thread_settings_applied", 2, { thread_settings: { collaboration_mode: { mode: "default" } } })
    + lined("turn_context", { model: "gpt-6.2-astra", effort: "low" }, { at: 2 }) + stepsOf(100, 200, false));
  expect(await runsOf(file)).toEqual(["gpt-6.2-astra", "low", false, false, 1_099]);
});

it("tells what it runs also where its newest page has a person's word on the way of a turn, which says nothing of that", async () => {
  const file = join(folder, "steer.jsonl");
  writeFileSync(file, turnOf("Build the till", 1) + stepsOf(0, 200) + wordsOf("Mind the cents", 3) + stepsOf(200, 10, false));
  // since when it works is told by that word, which is in the page
  const { wrote, entries } = (await records.read(file))!;
  expect([await runsOf(file), wrote, entries.findLast(({ type }) => type === "user")?.at]).toEqual([["gpt-6.3-astra", "high", false, false, 1_199], undefined, START + 3_000]);
});

it("reads what stands before its newest page once: not again where longer lines make that page begin further up, nor where much was added at once", async () => {
  const file = join(folder, "once.jsonl"), quiet = join(folder, "quiet.jsonl"), copy = join(folder, "once-copy.jsonl"), megabytes: number[] = [];
  const short = (n: number, output: string): string => lined("response_item", { type: "function_call", call_id: `s${n}`, name: "exec_command", arguments: '{"cmd":"cat it"}' }) + lined("response_item", { type: "function_call_output", call_id: `s${n}`, output });
  const look = async (at: string): Promise<void> => { const { page, megabytes: read } = await lookAt(at); megabytes.push(page ? read : -1); };
  /** Whoever has read it before is told what somebody is told who reads it for the first time. */
  const same = async (at: string): Promise<boolean> => { copyFileSync(at, copy); return Bun.deepEquals(await records.read(at), await records.read(copy)); };
  // 6 MB of a turn, and at its end sixty commands that say little: a quarter of a megabyte is a page
  writeFileSync(file, turnOf("Build the till", 1) + stepsOf(0, 600) + Array.from({ length: 60 }, (_, n) => short(n, "ok")).join(""));
  await look(file);
  // three that say much: the page is a megabyte now, and begins before where it did
  appendFileSync(file, Array.from({ length: 3 }, (_, n) => short(60 + n, "x".repeat(100_000))).join(""));
  await look(file);
  // a rollout that never counts its tokens is looked through to its beginning, once: 6 MB. Of 5 MB more only those are read
  writeFileSync(quiet, turnOf("Build the till", 1) + stepsOf(0, 700, false));
  await look(quiet);
  appendFileSync(quiet, stepsOf(700, 550, false));
  await look(quiet);
  // the second: the page alone. The last: what was added, once for the page and once for what has left it since
  expect([megabytes, await same(file), await same(quiet)]).toEqual([[6, 2, 7, 11], true, true]);
});

it("looks afresh at what stands before its newest page where the rollout was written anew, cut or replaced, though it begins as it did and is the same before that page", async () => {
  const file = join(folder, "anew.jsonl"), put = async (text: string): Promise<unknown> => { writeFileSync(file, text); return (await runsOf(file))[0]; };
  // what a turn runs stands behind 200 kB of its line: the same file, as long as it was, and that line the same but for its end
  const much = "x".repeat(200_000), behind = (model: string): string => lined("turn_context", { user_instructions: much, model, effort: "high" }) + wordsOf("Build the till", 1) + stepsOf(0, 300);
  expect([await put(behind("gpt-6.3-astra")), await put(behind("gpt-6.2-astra"))]).toEqual(["gpt-6.3-astra", "gpt-6.2-astra"]);
  // another model taken on the way, in a rollout that is as long and the same wherever something was told of it, and before its newest page
  const head = turnOf("Build the till", 1), first = head + stepsOf(0, 600), turned = lined("turn_context", { model: "gpt-6.2-astra", effort: "low" });
  const empty = lined("response_item", { type: "reasoning", encrypted_content: "" }), at = head.length + stepsOf(0, 3).length, third = stepOf(3).length;
  const other = first.slice(0, at) + turned + lined("response_item", { type: "reasoning", encrypted_content: "x".repeat(third - turned.length - empty.length) }) + first.slice(at + third);
  expect(other.length).toBe(first.length);
  // cut by half a line: the page begins where it did, in a shorter file
  expect([await put(first), await put(other.slice(0, -10))]).toEqual(["gpt-6.3-astra", "gpt-6.2-astra"]);
  // another file in its place
  await put(first);
  writeFileSync(`${file}.new`, other);
  renameSync(`${file}.new`, file);
  expect((await runsOf(file))[0]).toBe("gpt-6.2-astra");
  // written anew in place and longer, and the same at every line something was told of: only before its page stand other bytes
  const quiet = head + stepOf(0) + stepsOf(1, 600, false), after = head.length + stepOf(0).length;
  expect([await put(quiet), await put(quiet.slice(0, after) + turned + quiet.slice(after))]).toEqual(["gpt-6.3-astra", "gpt-6.2-astra"]);
});

it("finds what a turn runs behind a line of five megabytes", async () => {
  const file = join(folder, "wide.jsonl");
  writeFileSync(file, turnOf("Build the till", 1) + lined("response_item", { type: "reasoning", encrypted_content: "x".repeat(5_000_000) }) + stepsOf(0, 150));
  expect(await runsOf(file)).toEqual(["gpt-6.3-astra", "high", false, false, 1_149]);
});

it("closes its newest page also behind answers whose calls it is told nothing of, as an earlier Codex wrote them", async () => {
  // a local_shell_call: none in the 10,701 rollouts of one PC from October to December 2026. Its answer is that of a call nobody was told of,
  // so further up such commands are one page with all that stands before them: no page parts an answer from a call that may stand above it
  const file = join(folder, "shells.jsonl"), shell = (n: number): string => lined("response_item", { type: "local_shell_call", call_id: `s${n}`, status: "completed", action: { type: "exec", command: ["ls"] } }) + lined("response_item", { type: "function_call_output", call_id: `s${n}`, output: OUTPUT });
  writeFileSync(file, turnOf("Build the till", 1) + Array.from({ length: 900 }, (_, n) => shell(n)).join("") + stepsOf(0, 300));
  // the first look goes back through them once, to the person's word that the turn began with; the next one reads the page
  expect([await lookAt(file), await lookAt(file)]).toEqual([{ page: true, megabytes: 12 }, { page: true, megabytes: 2 }]);
  const pages: number[] = [];
  for (let before: string | null | undefined; before !== null;) {
    const page: { entries: unknown[]; before: string | null } = (await records.read(file, before === undefined ? {} : { before }))!;
    pages.unshift(page.entries.length);
    before = page.before;
  }
  expect([pages.length > 2, pages.reduce((sum, entries) => sum + entries, 0)]).toEqual([true, 1 + 330]);
}, 30_000);

it("tells what a Collie runs by what that is for, and any other command as it stands", async () => {
  const file = join(folder, "purposes.jsonl"), calls = [["run", { command: "ls build", why: "Look into the folder" }], ["exec_command", { cmd: "ls build" }]] as const;
  writeFileSync(file, calls.map(([name, given], i) => `${JSON.stringify({ type: "response_item", payload: { type: "function_call", call_id: `c${i}`, name, arguments: JSON.stringify(given) } })}\n`).join(""));
  expect((await records.read(file))!.entries.map((entry) => entry.type === "tool" && [entry.summary, entry.says])).toEqual([["Look into the folder", true], ["ls build", undefined]]);
});
