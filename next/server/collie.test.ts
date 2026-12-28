import { strangers } from "./channel.ts";
import { afterEach, expect, it } from "bun:test";
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { COLLIE, isCollie } from "../protocol/v1.ts";
import { Collies, type Others } from "./collie.ts";
import { collieFolder, runtimeFor, runtimeOf, until } from "./collie.fixture.ts";
import { createNext } from "./index.ts";
import { Receipts } from "./receipts.ts";
import type { Runtime } from "./runtime.ts";
import { NEVER } from "./speaks-claude.ts";
import { Turns } from "./turns.ts";

// it runs in a pipe with a name, which Windows has otherwise
const runs = it.skipIf(process.platform === "win32"), open: (() => unknown)[] = [];
afterEach(async () => { await Promise.all(open.splice(0).reverse().map((close) => close())); });
/** The number of the choice that holds. */
const turnOf = ({ runtime }: Collies): Promise<number> => runtime.read().then(({ panes }) => panes.find(({ id }) => id === COLLIE)!.allows!.turn);
function there(...workspaces: Parameters<typeof runtimeOf>) {
  const program = collieFolder();
  program.ranIn(`w${workspaces.length}:0`);
  const collie = new Collies(runtimeOf(...workspaces, [program.called(), program.home]), program.place);
  open.push(program.clear, () => collie.stop());
  const question = async () => (await collie.questions.look(COLLIE))!.question;
  /** The question that comes up. */
  const first = async () => { await until(async () => await question() !== null); return (await question())!; };
  /** An Ovis that starts after this one. */
  const anew = async () => { await collie.stop(); const next = new Collies(runtimeOf([program.called(), program.home]), program.place); open.push(() => next.stop()); return next; };
  return { program, anew, collie, talk: collie.talk(collie.runtime, collie.questions, collie.chats, new Receipts(null), new Turns()), question, first };
}

runs("is one more pane of the PC, and leaves out the workspace it runs in and none that is somebody's", async () => {
  const { program, collie } = there(["Shop", "/shop"], ["Collie", "/dogs"]), { workspaces, panes } = await collie.runtime.read();
  expect(workspaces.map(({ id }) => id)).toEqual(["w0", "w1"]);
  expect(panes.map(({ id, folder }) => [id, folder])).toEqual([["w0:0", "/shop"], ["w1:0", "/dogs"], [COLLIE, program.home]]);
  expect([collie.isQuiet(COLLIE), collie.isQuiet("w0:0"), collie.agentIn(COLLIE, COLLIE)?.name, collie.agentIn("w0:0", "claude")?.name]).toEqual([true, false, "Collie", "Claude Code"]);
});

runs("shows all of what it asks for, and hands on Yes with what was shown, No with a word that it may not do it otherwise", async () => {
  const { program, talk, question, first } = there(), edit = { file_path: "/shop/a.ts", old_string: "one\ntwo\n", new_string: "three", replace_all: true };
  program.says(program.asks("a", "Bash", { command: "rm -r build" }, "Delete the build"), program.asks("b", "Edit", edit), program.asks("c", "Later", { some: "thing" }));
  const one = await first();
  expect(one).toMatchObject({ pane: COLLIE, tool: "Bash", about: "Delete the build\nrm -r build", command: "rm -r build", options: [{ id: "yes" }, { id: "no" }] });
  const answer = async (options: string[]) => { const { id } = (await question())!, answered = talk.answer(COLLIE, { request: crypto.randomUUID(), question: id, options, text: null }); return [await answered, ...await program.hears(1)]; };
  expect(await answer(["yes"])).toMatchObject([{ result: "delivered" }, { response: { request_id: "a", response: { behavior: "allow", updatedInput: { command: "rm -r build" } } } }]);
  expect((await question())!.about).toBe("/shop/a.ts\n- one\n- two\n+ three\nreplace_all");
  expect(await answer(["no"])).toMatchObject([{ result: "delivered" }, { response: { request_id: "b", response: { behavior: "deny", message: expect.stringContaining("another way") } } }]);
  // of a tool that is not known here all is shown as it is
  expect((await question())!.about).toBe('{\n "some": "thing"\n}');
  // an answer to the one before goes to no other
  expect(await talk.answer(COLLIE, { request: "late", question: one.id, options: ["yes"], text: null })).toMatchObject({ result: "gone", now: { tool: "Later" } });
  // and nothing is said past a question
  expect(await talk.message(COLLIE, { request: "words", text: "go on", files: [] })).toMatchObject({ result: "refused", why: "question" });
});

runs("asks what it wants to know one after the other, and answers it once, with the words of all", async () => {
  const { program, talk, question, first } = there(), options = [{ label: "Red", description: "Seen from far" }, { label: "Blue" }];
  program.says(program.asks("q", "AskUserQuestion", { questions: [{ question: "Which colour?", options }, { question: "Where?", multiSelect: true, options }] }));
  const one = await first();
  expect(one).toMatchObject({ text: "Which colour?", place: "1/2", many: false, write: true, options: [{ id: "1", label: "Red", detail: "Seen from far" }, { id: "2", label: "Blue", detail: null }] });
  expect(await talk.answer(COLLIE, { request: "1", question: one.id, options: [], text: " Green " })).toMatchObject({ result: "delivered" });
  const second = (await question())!;
  expect(second).toMatchObject({ text: "Where?", place: "2/2", many: true });
  expect(await talk.answer(COLLIE, { request: "2", question: second.id, options: [], text: null })).toMatchObject({ result: "refused" });
  expect(await talk.answer(COLLIE, { request: "3", question: second.id, options: ["1", "2"], text: null })).toMatchObject({ result: "delivered" });
  expect(await program.hears(1)).toMatchObject([{ response: { request_id: "q", response: { behavior: "allow", updatedInput: { answers: { "Which colour?": "Green", "Where?": "Red, Blue" } } } } }]);
  expect(await question()).toBeNull();
});

runs("takes one answer to each question, whoever else gives one at the same moment", async () => {
  const { program, talk, first } = there();
  program.says(program.asks("a", "Bash", { command: "rm -r build" }));
  const { id } = await first(), answer = (request: string, option: string) => talk.answer(COLLIE, { request, question: id, options: [option], text: null });
  expect(await Promise.all([answer("one", "yes"), answer("two", "no")])).toMatchObject([{ result: "delivered" }, { result: "gone" }]);
  expect(await program.hears(1)).toMatchObject([{ response: { request_id: "a", response: { behavior: "allow" } } }]);
  await expect(program.hears(1)).rejects.toThrow("Only 0 of 1");
}, 10_000);

runs("goes on with the second question after a restart, and tells the answer to the first with it", async () => {
  const { program, talk, anew, first } = there(), options = [{ label: "Red" }, { label: "Blue" }];
  program.says(program.asks("q", "AskUserQuestion", { questions: [{ question: "Which colour?", options }, { question: "Where?", options }] }));
  expect(await talk.answer(COLLIE, { request: "1", question: (await first()).id, options: ["2"], text: null })).toMatchObject({ result: "delivered" });
  const next = await anew(), { questions } = next, { question } = (await questions.look(COLLIE))!;
  expect(question).toMatchObject({ text: "Where?", place: "2/2" });
  await next.talk(next.runtime, questions, next.chats, new Receipts(null), new Turns()).answer(COLLIE, { request: "2", question: question!.id, options: ["1"], text: null });
  expect(await program.hears(1)).toMatchObject([{ response: { response: { updatedInput: { answers: { "Which colour?": "Blue", "Where?": "Red" } } } } }]);
});

runs("shows how far an answer came whose program ended in the middle of it, where it belongs and once, on whichever page of the chat", async () => {
  const program = collieFolder(), record = join(program.folder, "../one.jsonl"), minute = (n: number) => Date.UTC(2026, 11, 20) + n * 60_000;
  open.push(program.clear);
  const writes = (n: number, type: "user" | "assistant", text: string): void => appendFileSync(record, `${JSON.stringify({ type, uuid: `u${n}`, parentUuid: n ? `u${n - 1}` : null, sessionId: "one", timestamp: new Date(minute(n)).toISOString(), message: { role: type, content: type === "user" ? text : [{ type: "text", text }] } })}\n`);
  const collieAt = () => { const collie = new Collies(runtimeOf(), program.place); open.push(() => collie.stop()); return collie; };
  const told = (entries: readonly unknown[]) => (entries as { type: string; text: string; of?: string; failed?: true }[]).map(({ type, text, of, failed }) => [type, text.slice(0, 12), of, failed].filter(Boolean).join(" "));
  writes(0, "user", "Go");
  program.notes({ session: "one", record });
  const collie = collieAt(), { conversation, after, entries } = await collie.chats.read(COLLIE);
  // the list reads it no more often than it changes
  expect([told(entries), told((await collie.chats.last(COLLIE, false)).entries)]).toEqual([["user Go"], ["user Go"]]);
  const event = (event: object) => ({ type: "stream_event", event });
  program.says({ type: "system", subtype: "init", session_id: "one" }, event({ type: "content_block_start", content_block: { type: "text" } }), event({ type: "content_block_delta", delta: { type: "text_delta", text: "Half of it" } }));
  await until(() => collie.runtime.state(COLLIE).then((state) => state!.status === "working"));
  program.ends();
  await until(() => collie.runtime.state(COLLIE).then((state) => state!.status === "done"));
  const cut = ["text Half of it", "note The answer w cut true"];
  // whoever has read so far is told it, and it is what the chat ends with
  expect(told((await collie.chats.read(COLLIE, { conversation: conversation!, after: after! })).entries)).toEqual(cut);
  expect(told((await collie.chats.last(COLLIE, false)).entries)).toEqual(["user Go", ...cut]);
  await collie.stop();
  // a long record, with one after each of its entries in turn
  const many = 110, long = "word ".repeat(1_200), ends = [statSync(record).size];
  for (let n = 1; n < many; n++) { writes(n, n % 2 ? "assistant" : "user", `${n} ${long}`); ends.push(statSync(record).size); }
  for (let first = 0; first < many; first += 5) {
    const places = [0, 1, 2, 3, 4].map((n) => first + n);
    program.notes({ halves: places.map((n) => ({ run: `${n}`, session: "one", at: minute(n) + 1, place: ends[n], text: `half ${n}`, stopped: n % 2 > 0 })) });
    const { chats } = collieAt(), all: { at: number; text: string }[] = [];
    let pages = 0;
    // nor does one that stands further up come after what was read last
    const { conversation, after } = await chats.read(COLLIE), later = await chats.read(COLLIE, { conversation: conversation!, after: after! });
    expect(told(later.entries)).toEqual(places.includes(many - 1) ? [`text half ${many - 1}`, "note Stopped stop"] : []);
    for (let page = await chats.read(COLLIE); ; page = await chats.read(COLLIE, { conversation: page.conversation!, before: page.before! })) { pages += 1; all.unshift(...page.entries as typeof all); if (page.before === null) break; }
    expect(pages).toBeGreaterThan(2);
    expect(all.map(({ text }) => text.split(" ").slice(0, 2).join(" "))).toEqual(Array.from({ length: many }, (_, n) => [n ? `${n} word` : "Go", ...places.includes(n) ? [`half ${n}`, n % 2 ? "Stopped" : "The answer"] : []]).flat());
  }
}, 30_000);

runs("tells an answer once that was cut off when it was whole, whether its record has it by then, not at all, or without the end of its line", async () => {
  const event = (event: object) => ({ type: "stream_event", event }), line = (message: { role: string; id?: string; content: unknown }, n: number): string => `${JSON.stringify({ type: message.role, uuid: `u${n}`, parentUuid: n ? `u${n - 1}` : null, sessionId: "one", timestamp: new Date(Date.now() + (n - 1) * 1_000).toISOString(), message })}\n`;
  for (const has of ["all", "nothing", "no end"]) {
    const program = collieFolder(), record = join(program.folder, "../one.jsonl");
    open.push(program.clear);
    appendFileSync(record, line({ role: "user", content: "say OK" }, 0));
    program.notes({ session: "one", record });
    program.says({ type: "system", subtype: "init", session_id: "one" }, event({ type: "message_start", message: { id: "msg_1" } }), event({ type: "content_block_start", content_block: { type: "text" } }), event({ type: "content_block_delta", delta: { type: "text_delta", text: "OK" } }), event({ type: "content_block_stop" }));
    if (has !== "nothing") appendFileSync(record, line({ role: "assistant", id: "msg_1", content: [{ type: "text", text: "OK" }] }, 1).slice(0, has === "all" ? undefined : -1));
    const collie = new Collies(runtimeOf(), program.place);
    open.push(() => collie.stop());
    program.ends();
    await until(() => collie.runtime.state(COLLIE).then((state) => state!.status === "done"));
    // as a page that is open has it, where what comes again takes its own place
    const shown = new Map<string, string>(), reads = async (from = {}) => { const page = await collie.chats.read(COLLIE, from); expect(new Set(page.entries.map(({ id }) => id)).size).toBe(page.entries.length); for (const entry of page.entries) shown.set(entry.id, "text" in entry ? entry.text : entry.type); return page; };
    const { conversation, after } = await reads(), cut = ["say OK", "OK", "The answer was cut off here"];
    expect([...shown.values()]).toEqual(cut);
    // Claude ends the line itself once it goes on, and then the record has it after all
    appendFileSync(record, `${has === "no end" ? "\n" : ""}${line({ role: "user", content: "Go on" }, 2)}`);
    await reads({ conversation, after });
    expect([...shown.values()]).toEqual([...cut, "Go on"]);
    shown.clear();
    await reads();
    expect([...shown.values()]).toEqual([...cut, "Go on"]);
  }
});

runs("answers small things itself, all of them once it is told so, and knows that after a restart", async () => {
  const { program, collie, talk, anew, question, first } = there(), allows = (is: { runtime: typeof collie.runtime }) => is.runtime.read().then(({ panes }) => panes.find(({ id }) => id === COLLIE)!.allows!.now);
  const turn = await turnOf(collie);
  expect(await allows(collie)).toBe("small");
  program.says(program.asks("a", "Bash", { command: "ls -la /usr" }));
  expect(await program.hears(1)).toMatchObject([{ response: { request_id: "a", response: { behavior: "allow", updatedInput: { command: expect.stringMatching(/^'\/bin\/sh' '-c' .*bin\/ls/) } } } }]);
  expect(await question()).toBeNull();
  program.says(program.asks("b", "Bash", { command: "rm -r build" }));
  expect(await first()).toMatchObject({ command: "rm -r build" });
  // what waits already is meant too
  expect(await talk.allow(COLLIE, { request: "all", allows: "all", turn })).toMatchObject({ result: "delivered" });
  expect(await program.hears(1)).toMatchObject([{ response: { request_id: "b", response: { behavior: "allow" } } }]);
  await until(async () => await question() === null);
  // one that was on its way for long undoes none that was made since
  expect(await talk.allow(COLLIE, { request: "late", allows: "ask", turn })).toMatchObject({ result: "refused" });
  const next = await anew();
  expect(await allows(next)).toBe("all");
  // what is written down there and cannot be read any more may have been a wish to be asked
  await next.stop();
  for (const broken of ["{", "", "{}"]) {
    writeFileSync(join(program.folder, "session.json"), broken);
    const last = new Collies(runtimeOf(), program.place);
    open.push(() => last.stop());
    expect(await allows(last)).toBe("ask");
    await last.stop();
  }
});

runs("leaves a conversation for a new one or one before it, not while it works or asks, and forgets none of them after a restart", async () => {
  const { program, talk, collie, anew } = there(), record = join(program.folder, "../one.jsonl");
  const to = (conversation: string | null, request = crypto.randomUUID()) => talk.converse(COLLIE, { request, to: conversation });
  const paneOf = async (of: Collies) => (await of.runtime.read()).panes.find(({ id }) => id === COLLIE)!;
  program.says({ type: "system", subtype: "init", session_id: "one" });
  await until(() => collie.runtime.state(COLLIE).then((state) => state!.status === "working"));
  expect(await to(null)).toMatchObject({ result: "refused", why: "working" });
  program.says(program.asks("a", "Bash", { command: "rm -r build" }));
  await until(() => collie.runtime.state(COLLIE).then((state) => state!.status === "blocked"));
  expect(await to(null)).toMatchObject({ result: "refused", why: "question" });
  program.says({ type: "result", subtype: "success" });
  await until(() => collie.runtime.state(COLLIE).then((state) => state!.status === "done"));
  expect(await talk.message(COLLIE, { request: "say", text: "Count the bolts\nall of them", files: [] })).toMatchObject({ result: "delivered" });
  program.says({ type: "result", subtype: "success" });
  await until(() => collie.runtime.state(COLLIE).then((state) => state!.status === "done"));
  program.ends();
  expect(await to("nowhere")).toMatchObject({ result: "refused", why: "conversation" });
  expect(await to(null)).toMatchObject({ result: "delivered" });
  expect(await paneOf(collie)).toMatchObject({ status: "idle", terminal: "collie.null", earlier: [{ conversation: "one", title: "Count the bolts" }] });
  // there is nothing to leave yet
  expect(await to(null)).toMatchObject({ result: "delivered" });
  const next = await anew();
  expect((await paneOf(next)).earlier).toHaveLength(1);
  const again = next.talk(next.runtime, next.questions, next.chats, new Receipts(null), new Turns());
  expect(await again.converse(COLLIE, { request: "back", to: "one" })).toMatchObject({ result: "delivered" });
  expect(await paneOf(next)).toMatchObject({ terminal: "collie.one", earlier: [] });
  // two that go elsewhere at once: one is told that it did not
  await next.stop();
  program.notes({ earlier: [{ conversation: "two", title: "Two", at: 1 }, { conversation: "three", title: null, at: 2 }] });
  const both = await anew(), goes = both.talk(both.runtime, both.questions, both.chats, new Receipts(null), new Turns());
  expect((await Promise.all(["two", "three", "two"].map((to, n) => goes.converse(COLLIE, { request: `${n}`, to })))).map(({ result }) => result)).toEqual(["delivered", "refused", "delivered"]);
  expect(await paneOf(both)).toMatchObject({ terminal: "collie.two", earlier: [{ conversation: "one" }, { conversation: "three" }] });
  await both.stop();
  // one whose record is gone is offered no more
  program.notes({ earlier: [{ conversation: "two", record, title: "Gone", at: 1 }] });
  expect((await paneOf(await anew())).earlier).toEqual([]);
}, 20_000);

runs("takes a message that a question held up for none that was said", async () => {
  const { program, collie } = there(), kept = () => JSON.parse(readFileSync(join(program.folder, "session.json"), "utf8"));
  program.notes({ back: true });
  await collie.stop();
  const next = new Collies(runtimeOf([program.called(), program.home]), program.place), here = next.talk(next.runtime, next.questions, next.chats, new Receipts(null), new Turns());
  open.push(() => next.stop());
  const said = here.message(COLLIE, { request: "one", text: "Hello", files: [] });
  program.says(program.asks("a", "Bash", { command: "rm -r build" }));
  expect(await said).toMatchObject({ result: "refused", why: "question" });
  expect(kept()).toMatchObject({ back: true });
  expect(kept().title).toBeUndefined();
});

runs("begins what was handed on once, however often that is read, asks for it in news of an agent also where nothing is asked, and offers the tool by itself", async () => {
  const { program, collie, talk, first: asked } = there(), called: unknown[] = [], homepage = { name: "Homepage", agent: "claude", work: "Make two drafts" }, call = (id: string) => ({ type: "control_request", request_id: id, request: { subtype: "mcp_message", server_name: "ovis", message: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "hand_on", arguments: homepage, _meta: { "claudecode/toolUseId": `use-${id}` } } } } });
  collie.hands(async ({ text }) => { called.push(text); return { pane: "w9:p1", term: "tw9:p1", told: true }; });
  program.says({ type: "control_request", request_id: "list", request: { subtype: "mcp_message", server_name: "ovis", message: { jsonrpc: "2.0", id: 0, method: "tools/list" } } });
  const [list] = await program.hears(1);
  // that a call comes is no yes, nor is a yes to something else
  program.says(call("none"), program.asks("one", "mcp__ovis__hand_on", homepage));
  expect(await program.hears(1)).toMatchObject([{ response: { request_id: "none", response: { mcp_response: { result: { isError: true } } } } }]);
  await talk.answer(COLLIE, { request: "yes", question: (await asked()).id, options: ["yes"], text: null });
  await program.hears(1);
  const other = call("other");
  program.says({ ...other, request: { ...other.request, message: { ...other.request.message, params: { ...other.request.message.params, arguments: { ...homepage, work: "Something else" }, _meta: { "claudecode/toolUseId": "use-one" } } } } }, call("one"));
  const [wrong, first] = await program.hears(2);
  expect(wrong).toMatchObject({ response: { request_id: "other", response: { mcp_response: { result: { isError: true } } } } });
  expect(list).toMatchObject({ response: { request_id: "list", response: { mcp_response: { result: { tools: [{ name: "hand_on" }] } } } } });
  expect(first).toMatchObject({ response: { request_id: "one", response: { mcp_response: { result: { content: [{ text: expect.stringContaining("Homepage has begun") }] } } } } });
  await until(() => JSON.parse(readFileSync(join(program.folder, "session.json"), "utf8")).called.one.text === "");
  await collie.stop();
  // an Ovis that ended while it began another one
  program.notes({ called: { one: { text: "" }, two: null, three: { text: "There is no claude on this PC", isError: true } }, allows: "all", turn: 1, news: true });
  const next = new Collies(runtimeOf([program.called(), program.home]), program.place);
  open.push(() => next.stop());
  next.hands(async ({ text }) => { called.push(text); return { pane: "w9:p2", term: "tw9:p2", told: true }; });
  program.says(call("two"), call("three"), program.asks("a", "mcp__ovis__hand_on", { name: "Shop", agent: "codex", work: "Mend it" }), program.asks("b", "Bash", { command: "rm -r build" }));
  // it reads again what was said before, and says no to the same
  const later = await program.hears(6);
  expect(new Set(later.map(({ response }) => response.request_id))).toEqual(new Set(["b", "list", "none", "other", "two", "three"]));
  expect(later.find(({ response }) => response.request_id === "two")).toMatchObject({ response: { response: { mcp_response: { result: { isError: true } } } } });
  expect(later.find(({ response }) => response.request_id === "three")).toMatchObject({ response: { response: { mcp_response: { result: { isError: true, content: [{ text: "There is no claude on this PC" }] } } } } });
  expect(called).toEqual(["Make two drafts"]);
  expect((await next.questions.look(COLLIE))!.question).toMatchObject({ tool: "mcp__ovis__hand_on", about: "Shop: codex\nMend it" });
}, 20_000);

runs("takes a yes back with the request or the turn that it was said to", async () => {
  const { program, collie, talk, first } = there(), begun: unknown[] = [], work = { name: "Shop", agent: "codex", work: "Mend it" };
  collie.hands(async (one) => { begun.push(one); return { pane: "w9:p1", term: "tw9:p1", told: true }; });
  for (const [id, over] of [["a", { type: "control_cancel_request", request_id: "a" }], ["b", { type: "result", subtype: "success" }], ["c", { type: "control_cancel_request" }]] as const) {
    program.says(program.asks(id, "mcp__ovis__hand_on", work));
    await talk.answer(COLLIE, { request: `yes-${id}`, question: (await first()).id, options: ["yes"], text: null });
    await program.hears(1);
    program.says(over, { type: "control_request", request_id: `call-${id}`, request: { subtype: "mcp_message", server_name: "ovis", message: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "hand_on", arguments: work, _meta: { "claudecode/toolUseId": `use-${id}` } } } } });
    expect(await program.hears(1)).toMatchObject([{ response: { request_id: `call-${id}`, response: { mcp_response: { result: { isError: true } } } } }]);
  }
  expect(begun).toEqual([]);
}, 10_000);

runs("knows after a restart which request a yes was said to: what is taken back begins nothing, and what is called for begins", async () => {
  const { program, collie, talk, first } = there(), begun: string[] = [], work = (name: string) => ({ name, agent: "codex", work: "Mend it" });
  const call = (id: string) => ({ type: "control_request", request_id: `call-${id}`, request: { subtype: "mcp_message", server_name: "ovis", message: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "hand_on", arguments: work(id), _meta: { "claudecode/toolUseId": `use-${id}` } } } } });
  for (const id of ["a", "b"]) {
    program.says(program.asks(id, "mcp__ovis__hand_on", work(id)));
    await talk.answer(COLLIE, { request: `yes-${id}`, question: (await first()).id, options: ["yes"], text: null });
    await program.hears(1);
  }
  // from here on the next one reads
  program.turns();
  program.says({ type: "system", subtype: "status" });
  await until(() => JSON.parse(readFileSync(join(program.folder, "session.json"), "utf8")).from?.file > 0);
  await collie.stop();
  const next = new Collies(runtimeOf([program.called(), program.home]), program.place);
  open.push(() => next.stop());
  next.hands(async ({ name }) => { begun.push(name); return { pane: "w9:p1", term: "tw9:p1", told: true }; });
  program.says({ type: "control_cancel_request", request_id: "a" }, call("a"), call("b"));
  const said = await program.hears(2);
  expect(said.find(({ response }) => response.request_id === "call-a")).toMatchObject({ response: { response: { mcp_response: { result: { isError: true } } } } });
  expect(begun).toEqual(["b"]);
}, 10_000);

runs("still asks before it hands anything on where the person says something in the middle of the news, and no more once that is over", async () => {
  const { program, collie } = there();
  await collie.stop();
  program.notes({ allows: "all", turn: 1, news: true });
  const next = new Collies(runtimeOf([program.called(), program.home]), program.place), said = next.talk(next.runtime, next.questions, next.chats, new Receipts(null), new Turns());
  open.push(() => next.stop());
  const work = { name: "Shop", agent: "codex", work: "Mend it" }, status = async () => (await next.runtime.read()).panes.find(({ id }) => id === COLLIE)!.status;
  program.says({ type: "system", subtype: "init" });
  await until(async () => await status() === "working");
  expect(await said.message(COLLIE, { request: "one", text: "Thanks", files: [] })).toMatchObject({ result: "delivered" });
  await program.hears(1);
  program.says(program.asks("a", "mcp__ovis__hand_on", work));
  await until(async () => await next.questions.look(COLLIE).then((look) => look?.question?.tool) === "mcp__ovis__hand_on");
  program.says({ type: "control_cancel_request", request_id: "a" }, { type: "result", subtype: "success" });
  await until(async () => !["working", "blocked"].includes(await status()));
  expect(await said.message(COLLIE, { request: "two", text: "Now the shop", files: [] })).toMatchObject({ result: "delivered" });
  await program.hears(1);
  program.says(program.asks("b", "mcp__ovis__hand_on", work));
  expect(await program.hears(1)).toMatchObject([{ response: { request_id: "b", response: { behavior: "allow" } } }]);
}, 20_000);

runs("shows as news of work only what Ovis said itself, and leaves the same words to the person who wrote them", async () => {
  const { program, collie } = there(), record = join(program.folder, "../one.jsonl"), line = (id: string) => `[Ovis ${id}] "Homepage" is done, in /shop. Below are the last words:\n\nTwo drafts are there.`;
  await collie.stop();
  const seal = "made up", half = "0b0b0b0b", ids = ["0a0a0a0a0a0a0a0a", half + new Bun.CryptoHasher("sha256", seal).update(half).digest("hex").slice(0, 8)];
  for (const [at, id] of ids.entries()) appendFileSync(record, `${JSON.stringify({ type: "user", uuid: `u${at}`, parentUuid: at === 0 ? null : `u${at - 1}`, sessionId: "one", timestamp: new Date(at).toISOString(), message: { role: "user", content: line(id) } })}\n`);
  program.notes({ session: "one", record, seal });
  const next = new Collies(runtimeOf([program.called(), program.home]), program.place);
  open.push(() => next.stop());
  expect((await next.chats.read(COLLIE)).entries).toMatchObject([{ type: "user", text: line(ids[0]!) }, { type: "note", of: "task", title: "Homepage", text: "Two drafts are there." }]);
});

runs("keeps out what was written for an empty conversation also after something was said in the one that was gone back to", async () => {
  const { program, collie } = there(), record = join(program.folder, "../one.jsonl");
  await collie.stop();
  appendFileSync(record, `${JSON.stringify({ type: "user", uuid: "u0", parentUuid: null, sessionId: "one", timestamp: new Date(0).toISOString(), message: { role: "user", content: "Go" } })}\n`);
  program.notes({ session: "one", record, back: true });
  const next = new Collies(runtimeOf([program.called(), program.home]), program.place), here = next.talk(next.runtime, next.questions, next.chats, new Receipts(null), new Turns());
  open.push(() => next.stop());
  const { conversation } = await next.chats.read(COLLIE), say = (request: string, of: string | null) => here.message(COLLIE, { request, text: "Delete it", files: [], conversation: of });
  expect(await say("right", conversation!)).toMatchObject({ result: "delivered" });
  await program.hears(1);
  program.says({ type: "result", subtype: "success" });
  await until(() => next.runtime.state(COLLIE).then((state) => state!.status === "done"));
  expect(await say("late", null)).toMatchObject({ result: "refused", why: "conversation" });
}, 10_000);

runs("puts no message into another conversation than the one it was written for", async () => {
  const { program, collie } = there(), record = join(program.folder, "../one.jsonl"), two = join(program.folder, "../two.jsonl");
  await collie.stop();
  appendFileSync(record, `${JSON.stringify({ type: "user", uuid: "u0", parentUuid: null, sessionId: "one", timestamp: new Date(0).toISOString(), message: { role: "user", content: "Go" } })}\n`);
  writeFileSync(two, "");
  program.notes({ session: "one", record, earlier: [{ conversation: "two", record: two, title: "Two", at: 1 }] });
  const next = new Collies(runtimeOf([program.called(), program.home]), program.place), here = next.talk(next.runtime, next.questions, next.chats, new Receipts(null), new Turns());
  open.push(() => next.stop());
  const { conversation } = await next.chats.read(COLLIE);
  program.ends();
  const moves = here.converse(COLLIE, { request: "move", to: "two" }), late = here.message(COLLIE, { request: "late", text: "Delete it", files: [], conversation: conversation! });
  expect(await Promise.all([moves, late])).toMatchObject([{ result: "delivered" }, { result: "refused", why: "conversation" }]);
  // also none that was written where nothing was said yet
  const first = (of: typeof here, request: string) => of.message(COLLIE, { request, text: "Hello", files: [], conversation: null });
  expect(await first(here, "first")).toMatchObject({ result: "refused", why: "conversation" });
  await next.stop();
  const anew = new Collies(runtimeOf([program.called(), program.home]), program.place), again = anew.talk(anew.runtime, anew.questions, anew.chats, new Receipts(null), new Turns());
  expect(await first(again, "after a restart")).toMatchObject({ result: "refused", why: "conversation" });
  // typed, it is what the button does, and a file with it is not lost
  expect(await again.message(COLLIE, { request: "file", text: "/clear", files: ["/a/b.png"] })).toMatchObject({ result: "refused" });
  expect(await again.message(COLLIE, { request: "clear", text: "/clear", files: [] })).toMatchObject({ result: "delivered" });
  expect((await anew.runtime.read()).panes.find(({ id }) => id === COLLIE)).toMatchObject({ terminal: "collie.null", earlier: [{ conversation: "two" }, { conversation: "one" }] });
  // not for a device that has no access any more, nor from a page that shows another conversation
  await again.converse(COLLIE, { request: "back to one", to: "one" });
  const clears = (request: string, conversation: string | null, access?: AbortSignal) => again.message(COLLIE, { request, text: "/clear", files: [], conversation }, access), shown = (await anew.chats.read(COLLIE)).conversation!;
  expect(await clears("without access", shown, AbortSignal.abort())).toMatchObject({ result: "refused" });
  expect(await clears("from another", "another", undefined)).toMatchObject({ result: "refused", why: "conversation" });
  expect(await clears("from an empty one", null, undefined)).toMatchObject({ result: "refused", why: "conversation" });
  expect((await anew.runtime.read()).panes.find(({ id }) => id === COLLIE)).toMatchObject({ terminal: "collie.one" });
  expect(await clears("from this one", shown, undefined)).toMatchObject({ result: "delivered" });
  // one whose record is gone by now shows nothing either, and keeps nobody from writing
  await again.converse(COLLIE, { request: "back", to: "two" });
  rmSync(two);
  expect(await first(again, "where it is gone")).not.toMatchObject({ why: "conversation" });
  await anew.stop();
}, 20_000);

runs("says so where a choice cannot be kept, and goes on as before", async () => {
  const { program, collie, talk, question, first } = there();
  program.says(program.asks("a", "Bash", { command: "rm -r build" }));
  const { id } = await first();
  chmodSync(program.folder, 0o500);
  try { expect(await talk.allow(COLLIE, { request: "one", allows: "all", turn: await turnOf(collie) })).toMatchObject({ result: "refused" }); } finally { chmodSync(program.folder, 0o700); }
  expect((await question())?.id).toBe(id);
});

runs("lets nothing go that was asked before a restart where a choice since then cannot be kept", async () => {
  const { program, collie } = there();
  await collie.stop();
  program.notes({ allows: "all", turn: 1 });
  program.says(program.asks("a", "Bash", { command: "rm -r build" }));
  const next = new Collies(runtimeOf([program.called(), program.home]), program.place), talk = next.talk(next.runtime, next.questions, next.chats, new Receipts(null), new Turns());
  open.push(() => next.stop());
  chmodSync(program.folder, 0o500);
  try { expect(await talk.allow(COLLIE, { request: "one", allows: "ask", turn: 1 })).toMatchObject({ result: "refused" }); } finally { chmodSync(program.folder, 0o700); }
  await expect(program.hears(1)).rejects.toThrow("Only 0 of 1");
  expect((await next.questions.look(COLLIE))!.question).toMatchObject({ command: "rm -r build" });
}, 15_000);

runs("notes by itself what it is to remember, but not where a link has come in the place of its notes", async () => {
  const { program, first } = there(), notes = join(program.home, "MEMORY.md"), edit = { file_path: notes, old_string: "", new_string: "a" };
  writeFileSync(notes, "");
  program.says(program.asks("a", "Edit", edit));
  expect(await program.hears(1)).toMatchObject([{ response: { request_id: "a", response: { behavior: "allow", updatedInput: edit } } }]);
  rmSync(notes);
  symlinkSync(join(program.folder, "session.json"), notes);
  program.says(program.asks("b", "Edit", edit));
  expect(await first()).toMatchObject({ tool: "Edit" });
});

runs("sends what the choice of now lets go, not that of before, and the answers to several things stay beside it", async () => {
  const { program, collie, talk, first } = there(), options = [{ label: "Red" }, { label: "Blue" }], allow = async (allows: "small" | "all") => talk.allow(COLLIE, { request: allows, allows, turn: await turnOf(collie) });
  program.says({ type: "system", subtype: "init", session_id: "one" }, program.asks("q", "AskUserQuestion", { questions: [{ question: "Which colour?", options }, { question: "Where?", options }] }));
  await talk.answer(COLLIE, { request: "1", question: (await first()).id, options: ["1"], text: null });
  await allow("all");
  program.says(program.asks("a", "Bash", { command: "ls /usr" }));
  expect(await program.hears(1)).toMatchObject([{ response: { request_id: "a", response: { updatedInput: { command: "ls /usr" } } } }]);
  expect(await first()).toMatchObject({ text: "Where?", place: "2/2" });
  await allow("small");
  program.says(program.asks("b", "Bash", { command: "ls /usr" }));
  expect(await program.hears(1)).toMatchObject([{ response: { request_id: "b", response: { updatedInput: { command: expect.stringContaining("bin/ls") } } } }]);
});

runs("leaves to the person what was asked before this Ovis began, as it may be answered already, and shows all fields of a call", async () => {
  const { program, collie } = there();
  await collie.stop();
  program.says(program.asks("a", "Bash", { command: "ls /usr" }), program.asks("b", "Write", { file_path: "/a", content: "{", query: "q" }));
  const next = new Collies(runtimeOf([program.called(), program.home]), program.place);
  open.push(() => next.stop());
  expect((await next.questions.look(COLLIE))!.question).toMatchObject({ about: "ls /usr" });
  const { id } = (await next.questions.look(COLLIE))!.question!;
  await next.talk(next.runtime, next.questions, next.chats, new Receipts(null), new Turns()).answer(COLLIE, { request: "1", question: id, options: ["yes"], text: null });
  expect((await next.questions.look(COLLIE))!.question).toMatchObject({ about: '/a\n+ {\nquery: "q"' });
});

runs("writes an answer that waits anew where another choice was made since", async () => {
  const { program, collie, talk, first } = there(), allow = async (allows: "small" | "all") => talk.allow(COLLIE, { request: allows, allows, turn: await turnOf(collie) });
  program.says({ type: "system", subtype: "init", session_id: "one" });
  await until(() => collie.runtime.state(COLLIE).then((state) => state!.status === "working"));
  await allow("all");
  void talk.message(COLLIE, { request: "long", text: "long. ".repeat(40_000), files: [] });
  await until(() => JSON.parse(readFileSync(join(program.folder, "session.json"), "utf8")).cut === true);
  program.says(program.asks("a", "Bash", { command: "ls /usr" }), program.asks("b", "Bash", { command: "rm -r build" }), program.asks("q", "AskUserQuestion", { questions: [{ question: "Which colour?", options: [] }] }));
  expect(await first()).toMatchObject({ text: "Which colour?" });
  await allow("small");
  expect((await program.hears(2))[1]).toMatchObject({ response: { request_id: "a", response: { updatedInput: { command: expect.stringContaining("bin/ls") } } } });
  await until(async () => (await first()).command === "rm -r build");
}, 15_000);

runs("sends no answer of its own that Stop has overtaken", async () => {
  const { program, collie, talk, first } = there();
  program.says({ type: "system", subtype: "init", session_id: "one" });
  await until(() => collie.runtime.state(COLLIE).then((state) => state!.status === "working"));
  // the pipe is full, and what comes after it waits
  void talk.message(COLLIE, { request: "long", text: "long. ".repeat(40_000), files: [] });
  await until(() => JSON.parse(readFileSync(join(program.folder, "session.json"), "utf8")).cut === true);
  // once the second is asked the first was read, and its answer waits
  program.says(program.asks("a", "Bash", { command: "ls /usr" }), program.asks("b", "Bash", { command: "rm -r build" }));
  expect(await first()).toMatchObject({ command: "rm -r build" });
  const stopped = talk.stop(COLLIE, { request: "stop" }), heard = await program.hears(2);
  expect(heard.map(({ request, message }) => request?.subtype ?? message.content.slice(0, 5))).toEqual(["long.", "interrupt"]);
  program.says({ type: "result", subtype: "success" });
  expect(await stopped).toMatchObject({ result: "delivered" });
  await expect(program.hears(1)).rejects.toThrow("Only 0 of 1");
}, 15_000);

runs("does nothing for a device that has no access any more", async () => {
  const { program, talk, question, first } = there(), access = AbortSignal.abort();
  program.says(program.asks("a", "Bash", { command: "rm -r build" }));
  const { id } = await first();
  expect(await talk.answer(COLLIE, { request: "one", question: id, options: ["yes"], text: null }, access)).toMatchObject({ result: "refused" });
  expect((await question())?.id).toBe(id);
});

/** The first Collie and another one beside it, each with a program of its own that is the test itself. */
function two() {
  const first = collieFolder(), other = collieFolder(), id = "collie-0b0b0b0b", list = join(first.folder, "collies.json");
  // each start has a mark of its own
  other.ends();
  other.notes({ run: "0b0b0b0b" });
  other.begins();
  /** What the list says as it is given to the next Ovis. */
  const left: string[] = [];
  const homes = join(first.home, "../ovis-collies"), others: Others = { list, homes, home: (of) => of === id ? other.home : join(first.home, "..", of), make: (of) => { if (of === "collie-00000000") throw new Error(`${of} is no folder`); return { folder: other.folder, home: other.home }; } };
  // as they are started: with the home of the other one closed
  for (const [one, its] of [[first, other], [other, first]] as const) writeFileSync(join(one.run(), "settings.json"), JSON.stringify({ permissions: { deny: [...NEVER, ...[its.home, ...strangers(homes, one.home)].map((path) => `Read(/${path}/**)`)] } }));
  const row = { id, name: "Shop", about: "Orders and refunds", face: "tan", at: 1, state: "there", request: "one" };
  writeFileSync(list, JSON.stringify({ others: [row] }));
  const anew = (runtime: Runtime = runtimeOf([first.called(), first.home], [other.called(), other.home])) => { const collies = new Collies(runtime, first.place, () => { if (existsSync(list)) left.push(readFileSync(list, "utf8")); }, others); open.push(() => collies.stop()); return { collies, talk: collies.talk(collies.runtime, collies.questions, collies.chats, new Receipts(null), new Turns()) }; };
  open.push(first.clear, other.clear);
  return { first, other, id, list, row, anew, left, homes, kept: () => JSON.parse(readFileSync(list, "utf8")).others };
}

runs("says what is meant for one Collie to that one alone: words, an answer, Stop and what it may do, also after a restart", async () => {
  const { first, other, id, anew } = two(), { collies, talk } = anew(), statusOf = async (of: Collies) => (await of.runtime.read()).panes.map(({ id, status }) => [id, status]);
  expect((await collies.runtime.read()).panes.map(({ id, given, collie }) => [id, given, collie?.about])).toEqual([[COLLIE, "Collie", undefined], [id, "Shop", "Orders and refunds"]]);
  expect(await talk.message(id, { request: "say", text: "Count the orders", files: [] })).toMatchObject({ result: "delivered" });
  expect(await other.hears(1)).toMatchObject([{ message: { content: "Count the orders" } }]);
  other.says(other.asks("a", "Bash", { command: "rm a" }));
  first.says(first.asks("a", "Bash", { command: "rm b" }));
  await until(async () => (await statusOf(collies)).every(([, status]) => status === "blocked"));
  await collies.stop();
  const next = anew(), asked = (of: string) => next.collies.questions.look(of).then((look) => look!.question!);
  expect([(await asked(COLLIE)).about, (await asked(id)).about]).toEqual(["rm b", "rm a"]);
  // a question of the one is none of the other
  expect(await next.talk.answer(COLLIE, { request: "wrong", question: (await asked(id)).id, options: ["yes"], text: null })).toMatchObject({ result: "gone" });
  expect(await next.talk.answer(id, { request: "no", question: (await asked(id)).id, options: ["no"], text: null })).toMatchObject({ result: "delivered" });
  expect(await other.hears(1)).toMatchObject([{ response: { request_id: "a", response: { behavior: "deny" } } }]);
  expect(await next.talk.allow(id, { request: "all", allows: "all", turn: (await next.collies.runtime.read()).panes.find((pane) => pane.id === id)!.allows!.turn })).toMatchObject({ result: "delivered" });
  expect((await next.collies.runtime.read()).panes.map(({ allows }) => allows!.now)).toEqual(["small", "all"]);
  // the first one was told nothing of all that
  expect(await asked(COLLIE)).toMatchObject({ about: "rm b" });
  await expect(first.hears(1)).rejects.toThrow("Only 0 of 1");
}, 20_000);

runs("asks before it looks where the notes of another Collie are, whatever it may do by itself", async () => {
  const { first, other, id, anew } = two(), { collies } = anew();
  other.notes({ allows: "all" });
  await collies.stop();
  const next = anew().collies, about = async (of: string) => (await next.questions.look(of))!.question?.about ?? null;
  other.says(other.asks("near", "Bash", { command: `cat ${other.home}/MEMORY.md` }));
  expect(await other.hears(1)).toMatchObject([{ response: { request_id: "near", response: { behavior: "allow" } } }]);
  other.says(other.asks("far", "Bash", { command: `cat ${first.home}/MEMORY.md` }));
  await until(async () => await about(id) === `cat ${first.home}/MEMORY.md`);
}, 10_000);

runs("starts one anew with its next message where it began before there was another whose notes it may read", async () => {
  const { first, other, id, anew } = two(), own = runtimeFor(other);
  own.workspaces.push([first.called(), first.home], [other.called(), other.home]);
  writeFileSync(join(other.run(), "settings.json"), JSON.stringify({ permissions: { deny: [] } }));
  const { collies, talk } = anew(own);
  expect(await talk.message(id, { request: "say", text: "Count the orders", files: [] })).toMatchObject({ result: "delivered" });
  expect(own.did.map((change) => change.do)).toEqual(["close_workspace", "new_workspace"]);
  expect(readFileSync(join(other.run(), "settings.json"), "utf8")).toContain(`Read(/${first.home}/**)`);
  // the first one is as it was
  expect((await collies.runtime.read()).panes.map(({ id }) => id)).toEqual([COLLIE, id]);
}, 20_000);

runs("starts one anew with its next message that knows an older list of the places of keys", async () => {
  for (const [deny, is] of [[NEVER, []], [NEVER.slice(1), ["close_workspace", "new_workspace"]], [NEVER.toReversed(), ["close_workspace", "new_workspace"]]] as const) {
    const { program, collie } = there(), own = runtimeFor(program);
    own.workspaces.push([program.called(), program.home]);
    await collie.stop();
    writeFileSync(join(program.run(), "settings.json"), JSON.stringify({ permissions: { deny } }));
    const next = new Collies(own, program.place);
    open.push(() => next.stop());
    expect(await next.talk(next.runtime, next.questions, next.chats, new Receipts(null), new Turns()).message(COLLIE, { request: "say", text: "Count the orders", files: [] })).toMatchObject({ result: "delivered" });
    expect(own.did.map((change) => change.do)).toEqual([...is]);
  }
}, 20_000);

runs("puts one away only at rest, ends its program and leaves all it wrote, and an Ovis that starts anew knows", async () => {
  const { first, other, id, anew, kept } = two(), spaces: [string, string][] = [[first.called(), first.home], [other.called(), other.home]], own = runtimeFor(other);
  own.workspaces.push(...spaces);
  let { collies } = anew(own);
  const panes = async (of = collies) => (await of.runtime.read()).panes.map(({ id }) => id), of = async () => (await collies.runtime.state(id))!.status;
  other.says({ type: "system", subtype: "init", session_id: "one" });
  await until(async () => await of() === "working");
  expect(await collies.putAway(id)).toBe("working");
  other.says(other.asks("a", "Bash", { command: "rm a" }));
  await until(async () => await of() === "blocked");
  expect([await collies.putAway(id), kept()[0].state]).toEqual(["question", "there"]);
  other.says({ type: "result", subtype: "success" });
  await until(async () => await of() === "done");
  // nobody would hear what came of the work it handed on
  await collies.stop();
  const handed = { id: "h", name: "Page", agent: "codex", pane: "w9:p1", term: "t", folder: "/shop", at: Date.now(), conversation: "one", works: true };
  other.notes({ handed: [handed] });
  expect(await anew(own).collies.putAway(id)).toBe("working");
  other.notes({ handed: [{ ...handed, works: false }] });
  collies = anew(own).collies;
  expect(await collies.putAway(id)).toEqual({ id, name: "Shop", folder: other.home });
  expect([await panes(), kept()[0].state, existsSync(other.home), own.workspaces]).toEqual([[COLLIE], "gone", true, [spaces[0]!]]);
  expect(collies.away).toEqual([{ id, name: "Shop", folder: other.home }]);
  await expect(collies.putAway(COLLIE)).rejects.toThrow();
  await collies.stop();
  const next = anew(own).collies;
  expect([await panes(next), next.away.length]).toEqual([[COLLIE], 1]);
}, 20_000);

runs("ends one that an Ovis before it had put away and not ended yet, and finishes one that was only made", async () => {
  for (const state of ["away", "made"]) {
    const { first, other, id, list, row, anew, kept, left } = two(), own = runtimeFor(other);
    own.workspaces.push([first.called(), first.home], [other.called(), other.home]);
    writeFileSync(list, JSON.stringify({ others: [{ ...row, state }] }));
    const { collies } = anew(own), read = () => collies.runtime.read();
    expect((await read()).workspaces).toEqual([]);
    // who puts it away once more hears of it when it has ended
    if (state === "away") expect([await collies.putAway(id), kept()[0].state]).toMatchObject([{ id }, "gone"]);
    await until(() => kept()[0].state === (state === "away" ? "gone" : "there"));
    expect((await read()).panes.map(({ id }) => id)).toEqual(state === "away" ? [COLLIE] : [COLLIE, id]);
    // an Ovis that ends right as it begins with that gives the list away once it writes into it no more
    if (state === "away") {
      writeFileSync(list, JSON.stringify({ others: [{ ...row, state }] }));
      const { collies: brief } = anew(own), before = left.length;
      await brief.stop();
      await Bun.sleep(0);
      expect(left[before]).toBe(readFileSync(list, "utf8"));
    }
  }
}, 20_000);

runs("goes on with the first one alone where the list cannot be read, and changes nothing of it then", async () => {
  const { first, other, id, list, anew, homes } = two();
  writeFileSync(list, "{");
  mkdirSync(join(homes, id), { recursive: true });
  // no Collie at all
  writeFileSync(join(homes, "collie-00000000"), "");
  // what the other one runs in stays out of Work, and somebody's own that is only called like it stands there
  const { collies, talk } = anew(runtimeOf([first.called(), first.home], [other.called(), other.home], ["Collie deadbeef", "/shop"])), { panes, workspaces } = await collies.runtime.read();
  expect(workspaces.map(({ name }) => name)).toEqual(["Collie deadbeef"]);
  expect(panes.filter(({ id }) => isCollie(id)).map(({ id, collie }) => [id, collie])).toEqual([[COLLIE, { agent: "claude", unread: true }]]);
  await expect(collies.make({ request: "two", name: "Blog", about: "", face: "tan" })).rejects.toThrow();
  expect(() => collies.change(COLLIE, { name: "Bori", about: "", face: "tan" })).toThrow();
  expect(readFileSync(list, "utf8")).toBe("{");
  // nobody is sent into the home of one that the list does not name now
  const begun: string[] = [];
  collies.hands(async ({ folder }) => { begun.push(folder); return { pane: "w9:p1", term: "t", told: true }; });
  first.says(first.asks("a", "mcp__ovis__hand_on", { name: "Shop", agent: "codex", folder: join(homes, id), work: "Mend it" }));
  await until(async () => (await collies.questions.look(COLLIE))?.question != null);
  await talk.answer(COLLIE, { request: "yes", question: (await collies.questions.look(COLLIE))!.question!.id, options: ["yes"], text: null });
  await first.hears(1);
  first.says({ type: "control_request", request_id: "call", request: { subtype: "mcp_message", server_name: "ovis", message: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "hand_on", arguments: { name: "Shop", agent: "codex", folder: join(homes, id), work: "Mend it" }, _meta: { "claudecode/toolUseId": "use-a" } } } } });
  expect(await first.hears(1)).toMatchObject([{ response: { response: { mcp_response: { result: { isError: true } } } } }]);
  expect(begun).toEqual([]);
});

runs("makes one for a request and no second one, over the address too, and says where one is not there any more", async () => {
  const { id, list, anew, kept } = two();
  writeFileSync(list, JSON.stringify({ others: [] }));
  const { collies } = anew(), next = createNext(collies.runtime, null, null, collies.chats, collies.questions, undefined, collies);
  open.push(() => next.stop());
  const post = async (path: string, body: object, types = true) => { const answer = (await next.fetch(new Request(`http://pc/v1/${path}`, { method: "POST", body: JSON.stringify(body) }), undefined, null, types))!; return [answer.status, await answer.json() as { pane?: string }] as const; };
  const shop = { request: crypto.randomUUID(), name: "Shop", about: "Orders\nand refunds", face: "tan" };
  expect((await post("collies", shop, false))[0]).toBe(403);
  expect((await post("collies", { ...shop, name: "a\nb" }))[0]).toBe(400);
  const [status, { pane }] = await post("collies", shop);
  expect([status, (await post("collies", shop))[1].pane, kept().length, isCollie(pane!)]).toEqual([200, pane, 1, true]);
  expect((await post(`collies/${pane}`, { name: "Blog", about: "", face: "grey" }))[0]).toBe(200);
  expect((await collies.runtime.read()).panes.find((one) => one.id === pane)).toMatchObject({ given: "Blog", collie: { face: "grey" } });
  expect((await post(`collies/${COLLIE}/gone`, {}))[0]).toBe(400);
  // never taken for a pane of Work
  for (const path of [`panes/${id}/message`, `panes/${id}/stop`, `collies/${id}`, `collies/${id}/gone`]) expect(await post(path, { request: crypto.randomUUID(), text: "Hello", files: [] })).toMatchObject([404, { error: { code: "gone" } }]);
}, 10_000);

runs("makes one no other agent where that cannot be written down", async () => {
  const { id, list, anew } = two(), { collies } = anew(), agent = async (): Promise<string | undefined> => (await collies.runtime.read()).panes.find((one) => one.id === id)?.collie?.agent;
  const before = await agent();
  rmSync(list);
  mkdirSync(list);
  await expect(collies.change(id, { name: "Blog", about: "", face: "grey", agent: "codex" })).rejects.toThrow();
  expect([before, await agent()]).toEqual(["claude", "claude"]);
});

runs("is what the last of two says that change it at once, whole", async () => {
  const { other, id, kept, anew } = two(), { collies } = anew();
  // no program is to be ended for it
  other.ends();
  expect(await Promise.all([collies.change(id, { name: "Blog", about: "", face: "grey", agent: "codex" }), collies.change(id, { name: "Shop", about: "", face: "tan", agent: "claude" })])).toEqual([null, null]);
  expect((await collies.runtime.read()).panes.find((one) => one.id === id)).toMatchObject({ given: "Shop", collie: { face: "tan", agent: "claude" } });
  expect(kept().find((one: { id: string }) => one.id === id)).toMatchObject({ name: "Shop", agent: "claude" });
}, 20_000);
