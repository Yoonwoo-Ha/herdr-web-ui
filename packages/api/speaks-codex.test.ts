import { afterEach, expect, it } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Channel } from "./channel.ts";
import { collieFolder, runtimeFor, until } from "./collie.fixture.ts";
import { RUNNER } from "./collie-runs.ts";
import { CODEX_SPEAKS, toolsIn } from "./speaks-codex.ts";

const CONFIG = { type: "ovis", mcp: ["theirs"] };
const said = (...lines: object[]) => { const voice = CODEX_SPEAKS.voice(); voice.hello("h", { session: null, home: "/home/me/collie", told: { web_search: "disabled" } }); return { voice, heard: lines.flatMap((line) => voice.hears(JSON.stringify(line))) }; };
const began = (more: object = {}) => ({ id: "thread h", result: { thread: { id: "t1", path: "/h/.codex/rollout-t1.jsonl" }, model: "gpt-6.3-astra", approvalPolicy: "untrusted", sandbox: { type: "readOnly", networkAccess: false }, activePermissionProfile: { id: "collie" }, ...more } });
const on = (method: string, params: object, threadId = "t1") => ({ method, params: { threadId, ...params } });

it("counts every tool that a model is offered, wherever Codex writes it", () => {
  expect(toolsIn({ tools: [{ type: "function", name: "apply_patch" }, { type: "web_search" }, { type: "namespace", name: "message_user", tools: [{ name: "request_user_input" }] }], input: [{ type: "message" }, { type: "additional_tools", tools: [{ type: "namespace", name: "functions", tools: [{ name: "exec" }] }, { type: "namespace", name: "collaboration", tools: [{ name: "spawn_agent" }] }] }] }))
    .toEqual(["apply_patch", "web_search", "message_user/request_user_input", "exec", "collaboration/spawn_agent"]);
  expect(toolsIn({ tools: [{ name: "read" }], input: [{ tools: [{ name: "functions", tools: [{ name: "read" }] }] }] })).toEqual(["read", "read", "read twice"]);
});

it("knows the record of its conversation by the id behind the time", () => {
  const id = "01a2bba8-d990-7001-bd07-c608f869039f", at = "/h/.codex/sessions/2026/12/28/rollout-2026-12-28T16-58-54-";
  expect([`${at}${id}.jsonl`, `${at}${id}_01a2bba8-d990-7001-bd07-c608f869aaaa.jsonl`, `${at}01a2bba8-d990-7001-bd07-c608f869aaaa.jsonl`, `/h/${id}/rollout-x.jsonl`].map((path) => CODEX_SPEAKS.isRecord(path, id))).toEqual([true, true, false, false]);
});

it("asks for one thread, whichever comes first and however often it is told of the servers of tools", () => {
  const voice = CODEX_SPEAKS.voice(), first = voice.hears(JSON.stringify(CONFIG)), hello = voice.hello("h", { session: null, home: "/home/me/collie", told: {} });
  expect([first, hello.filter((line) => (line as { method?: string }).method === "thread/start").length, voice.hears(JSON.stringify(CONFIG))]).toEqual([[], 1, []]);
});

it("hears why it did not begin at all, and knows its answer in its record", () => {
  expect((["signed_out", "not_installed", "lacks", "failed"] as const).map((why) => CODEX_SPEAKS.voice().hears(JSON.stringify({ type: "ovis", why })))).toEqual([[{ is: "why", why: "signed_out" }], [{ is: "why", why: "not_installed" }], [{ is: "why", why: "lacks" }], [{ is: "why", why: "failed" }]]);
  const line = (role: string, text: string): string => JSON.stringify({ type: "response_item", payload: { type: "message", id: "msg_1", role, content: [{ type: `${role === "user" ? "in" : "out"}put_text`, text }] } });
  const record = [line("user", "Say Soup"), line("assistant", "Rice"), line("user", "Soup"), line("assistant", "Done")].join("\n");
  // neither what the person said nor the answer before is this one
  expect(["Done", "Soup", "Rice", "Do"].map((text) => CODEX_SPEAKS.hasSaid(record, "item_1", text))).toEqual([true, false, false, false]);
});

it("finds what may not be there by what a request to the model says, and takes one that nobody can read for no empty list", async () => {
  for (const [body, found] of [['{"tools":[{"type":"namespace","name":"message_user","tools":[{"name":"request_user_input"}]}],"input":[]}', []], ['{"tools":[],"input":[{"tools":[{"name":"exec"}]}]}', ["exec"]], ["no JSON", ["?"]]] as const) {
    const { counts, told } = CODEX_SPEAKS.start([], null, "/none"), { base_url } = (told as { model_providers: { ovis_looks: { base_url: string } } }).model_providers.ovis_looks;
    expect((await fetch(`${base_url}/responses`, { method: "POST", body })).status).toBe(400);
    expect(await counts!.found).toEqual([...found]);
    counts!.end();
  }
});

it("begins with a thread that keeps to its rules alone, and looks at its tools by another one of the same model", () => {
  // none of the person's own servers is begun, by either of the two
  const mine = { config: { web_search: "disabled", mcp_servers: { theirs: { enabled: false } } }, approvalPolicy: "untrusted", permissions: "collie" };
  expect(said(CONFIG).heard).toMatchObject([{ is: "wants", line: { method: "thread/start", params: { cwd: "/home/me/collie", ...mine } } }]);
  const { heard } = said(CONFIG, began(), { id: "look h", result: { thread: { id: "t2" } } });
  expect(heard.slice(1)).toMatchObject([{ is: "wants", line: { method: "thread/start", params: { ephemeral: true, model: "gpt-6.3-astra", modelProvider: "ovis_looks", ...mine } } }, { is: "wants", line: { method: "turn/start", params: { threadId: "t2" } } }, { is: "heard", id: "h" }]);
  for (const other of [{ approvalPolicy: "never" }, { sandbox: { type: "dangerFullAccess" } }, { sandbox: { type: "readOnly", networkAccess: true } }, { sandbox: { type: "readOnly" } }, { activePermissionProfile: null }, { model: undefined }]) expect(said(began(other)).heard).toEqual([{ is: "why", why: "other_rules" }]);
  expect(said({ id: "thread h", error: { message: "no rollout found for thread id t1" } }).heard).toEqual([{ is: "why", why: "lost" }]);
  expect(said({ id: "thread h", error: { message: "thread/start.permissions requires experimentalApi capability" } }).heard).toEqual([{ is: "why", why: "too_old" }]);
});

it("hears its own thread alone, ends a turn that asks for what it has not, and stops the one it is in, also before that has a name", () => {
  const { voice, heard } = said(began(), { id: "look h", result: { thread: { id: "t2" } } }, on("turn/started", { turn: { id: "x" } }, "t2"), on("turn/completed", { turn: { id: "x" } }, "t2"),
    on("turn/started", { turn: { id: "u1" } }), on("item/started", { item: { type: "agentMessage", id: "m1" } }), on("item/agentMessage/delta", { delta: "Hel" }), on("item/agentMessage/delta", { delta: "lo" }), on("item/completed", { item: { type: "agentMessage", id: "m1" } }),
    { id: 7, ...on("item/commandExecution/requestApproval", { itemId: "c1" }) });
  expect(heard.slice(3)).toMatchObject([{ is: "begins", session: "t1", record: "/h/.codex/rollout-t1.jsonl" }, { is: "message", id: "m1" }, { is: "words" }, { is: "more", text: "Hel" }, { is: "more", text: "lo" }, { is: "whole" }, { is: "wants", line: { id: 7, error: {} } }, { is: "wants", line: { method: "turn/interrupt", params: { threadId: "t1", turnId: "u1" } } }]);
  // before there is a thread nobody of its own can call for anything
  expect(said({ id: 1, method: "item/tool/call" }).heard).toMatchObject([{ is: "wants", line: { id: 1, error: {} } }]);
  // the Ovis after this one goes on with what is kept
  const next = CODEX_SPEAKS.voice(JSON.parse(JSON.stringify(voice.kept)));
  expect([next.stops("s")[0], next.says("Go on")]).toMatchObject([{ method: "turn/interrupt", params: { threadId: "t1", turnId: "u1" } }, { method: "turn/start", params: { threadId: "t1", input: [{ type: "text", text: "Go on" }] } }]);
  const ends = (id: string) => next.hears(JSON.stringify(on("turn/completed", { turn: { id } })));
  // one before it is over long since, and so is this one the second time
  expect([ends("u0"), ends("u1"), ends("u1"), next.hears(JSON.stringify(on("turn/started", { turn: { id: "u1" } })))]).toEqual([[], [{ is: "over" }], [], []]);
  expect(next.stops("early")).toEqual([]);
  expect(next.hears(JSON.stringify({ id: "turn a", result: { turn: { id: "u2" } } }))).toMatchObject([{ is: "wants", line: { method: "turn/interrupt", params: { turnId: "u2" } } }]);
});

// it runs in a pipe with a name, which Windows has otherwise
const runs = it.skipIf(process.platform === "win32"), open: (() => unknown)[] = [];
afterEach(async () => { for (const ends of open.splice(0).reverse()) await ends(); });
/** Codex, played by the test: it begins as the real one does, up to and with the step `until`, and offers its model `tools`. */
function codex() {
  const program = collieFolder(), now = { tools: [] as string[], until: "count", path: "/h/.codex/rollout-t1.jsonl" }, reached = [Promise.withResolvers<void>()];
  open.push(program.clear);
  program.ends();
  program.notes({ run: undefined, allows: "small" });
  const starts = async (): Promise<void> => {
    program.begins();
    // what the shell of its terminal does beside it
    const shell = Bun.spawn(["sh", "-c", `${RUNNER}\nwait $R`], { env: { ...process.env, D: program.run() }, stdin: "ignore", stdout: "ignore", stderr: "ignore", detached: true });
    open.push(async () => { try { process.kill(-shell.pid, "SIGKILL"); } catch { /* it has ended */ } await shell.exited; });
    await until(() => existsSync(join(program.run(), "runs/next")));
    const [{ id: hello }] = await program.hears(2), of = hello.split(" ")[1];
    let url = "";
    const steps: Record<string, () => Promise<unknown>> = {
      config: async () => { program.says(CONFIG); const [{ params }] = await program.hears(1); url = params.config.model_providers.ovis_looks.base_url; },
      thread: async () => { program.says({ ...began({ thread: { id: "t1", path: now.path } }), id: `thread ${of}` }); await program.hears(1); },
      look: async () => { program.says({ id: `look ${of}`, result: { thread: { id: "t2" } } }); await program.hears(1); },
      count: () => fetch(`${url}/responses`, { method: "POST", body: JSON.stringify({ input: [{ tools: now.tools.map((name) => ({ name })) }] }) }),
    };
    for (const [name, does] of Object.entries(steps)) { await does(); if (name === now.until) break; }
    reached.at(-1)!.resolve();
  }, runtime = { ...runtimeFor(program), type: async () => void starts() };
  const anew = (): Channel => { const channel = new Channel(runtime, program.place, CODEX_SPEAKS); open.push(() => channel.close()); return channel; };
  return { program, now, runtime, anew, reached: () => reached.at(-1)!.promise, again: () => { reached.push(Promise.withResolvers()); } };
}

runs("says nothing to one that has a tool which Ovis does not know, and to one without after it was counted alone", async () => {
  const { program, now, anew } = codex(), channel = anew();
  now.tools = ["exec"];
  expect(await channel.say("Hello")).toBe("other_tools");
  now.tools = [];
  expect(await channel.say("Hello")).toBe("all");
  expect(await program.hears(1)).toMatchObject([{ method: "turn/start", params: { threadId: "t1", input: [{ text: "Hello" }] } }]);
}, 20_000);

runs("begins one anew whose Ovis ended at any step before its tools were counted, and goes on with one that was counted", async () => {
  const { program, now, runtime, anew, reached, again } = codex(), begun = () => runtime.did.filter((change) => change.do === "new_workspace").length;
  for (const step of ["config", "thread", "look"]) {
    now.until = step;
    const cut = anew(), lost = cut.say("Hello").catch(() => "ended");
    await reached();
    await cut.close();
    expect(await lost).not.toBe("all");
    again();
  }
  now.until = "count";
  const whole = anew();
  expect([await whole.say("Hello"), begun()]).toEqual(["all", 4]);
  expect(await program.hears(1)).toMatchObject([{ method: "turn/start", params: { input: [{ text: "Hello" }] } }]);
  program.says(on("turn/started", { turn: { id: "u1" } }), on("turn/completed", { turn: { id: "u1" } }));
  await whole.close();
  const next = anew();
  expect([await next.say("Go on"), begun()]).toEqual(["all", 4]);
  // it reads the lines of the start again and says nothing of it once more
  expect(await program.hears(1)).toMatchObject([{ method: "turn/start", params: { threadId: "t1", input: [{ text: "Go on" }] } }]);
}, 30_000);

runs("reads for it what is not closed, without a question, and tells that to the call alone", async () => {
  const { program, anew } = codex(), channel = anew(), menu = join(program.home, "menu.md"), state = join(program.folder, "session.json");
  expect(await channel.say("Read the menu")).toBe("all");
  await program.hears(1);
  writeFileSync(menu, "Soup\n");
  const call = (id: number, path: string, threadId = "t1") => ({ id, ...on("item/tool/call", { turnId: "u1", callId: `c${id}`, tool: "read", arguments: { path } }, threadId) });
  program.says(on("turn/started", { turn: { id: "u1" } }), call(0, menu), call(1, state), call(2, menu, "t2"));
  const told = await program.hears(4), by = (id: number) => told.find((line) => line.id === id);
  expect(by(0)).toEqual({ id: 0, result: { success: true, contentItems: [{ type: "inputText", text: "1\tSoup" }] } });
  expect(by(1)).toMatchObject({ result: { success: false } });
  // one of another thread is no call of its own, and ends the turn
  expect(by(2)).toMatchObject({ error: {} });
  expect([channel.asks, channel.status]).toEqual([[], "working"]);
}, 20_000);

const begins = on("turn/started", { turn: { id: "u1" } }), run = (id: number, command: string, more: object = {}) => ({ id, ...on("item/tool/call", { turnId: "u1", callId: `c${id}`, tool: "run", arguments: { command, why: "To count", ...more } }) });

runs("runs a command once somebody has said yes to just that, tells what came of it, and tells a no", async () => {
  const { program, anew } = codex(), channel = anew(), count = join(program.home, "count");
  await channel.say("Go");
  await program.hears(1);
  program.says(begins, run(0, "echo once >> count; echo done"), run(1, "echo twice >> count"));
  await until(() => channel.asks.length === 2);
  const [one, two] = channel.asks;
  expect(one).toMatchObject({ tool: "Bash", input: { command: "echo once >> count; echo done", description: "To count" } });
  // a yes is to what stands on the card, and to nothing else
  expect(await channel.answer(one!, { behavior: "allow", updatedInput: { ...one!.input, command: "echo other >> count" } })).toBe("none");
  // two at the same time to the same one: one of them counts
  expect((await Promise.all([channel.answer(one!, { behavior: "allow" }), channel.answer(one!, { behavior: "allow" })])).sort()).toEqual(["all", "gone"]);
  expect(await program.hears(1)).toEqual([{ id: 0, result: { success: true, contentItems: [{ type: "inputText", text: "done\n" }] } }]);
  expect(await channel.answer(two!, { behavior: "deny", message: "No" })).toBe("all");
  expect(await program.hears(1)).toEqual([{ id: 1, result: { success: false, contentItems: [{ type: "inputText", text: "No" }] } }]);
  expect([readFileSync(count, "utf8"), channel.asks]).toEqual(["once\n", []]);
}, 20_000);

runs("goes on with a command over a restart of Ovis and runs it no second time, asks once more for one without an answer, and ends one with Stop", async () => {
  const { program, anew } = codex(), first = anew(), at = (name: string) => join(program.home, name);
  await first.say("Go");
  await program.hears(1);
  const command = "echo once >> count; echo begun; while [ ! -e go ]; do sleep 0.1; done; echo done";
  program.says(begins, run(0, command), run(1, "echo two >> count"));
  await until(() => first.asks.length === 2);
  await first.answer(first.asks[0]!, { behavior: "allow" });
  await until(() => existsSync(at("count")));
  // what it has said so far, by its words alone
  await until(() => first.saysNow("c0") === "begun\n");
  // the other one waits for its yes, whatever its words are
  expect(first.saysNow("c1")).toBeNull();
  await first.close();
  const second = anew();
  await until(() => second.asks.length === 1);
  expect(second.asks[0]).toMatchObject({ input: { command: "echo two >> count" } });
  writeFileSync(at("go"), "");
  expect(await program.hears(1)).toMatchObject([{ id: 0, result: { success: true, contentItems: [{ text: "begun\ndone\n" }] } }]);
  expect([readFileSync(at("count"), "utf8"), second.saysNow("c0")]).toEqual(["once\n", "begun\ndone\n"]);
  program.says(run(2, "echo $$ > pid; sleep 60"));
  await until(() => second.asks.length === 2);
  await second.answer(second.asks[1]!, { behavior: "allow" });
  await until(() => existsSync(at("pid")) && readFileSync(at("pid"), "utf8") !== "");
  const stopped = second.stop(), heard = await program.hears(2);
  expect(heard.find(({ method }) => method)).toMatchObject({ method: "turn/interrupt", params: { turnId: "u1" } });
  expect(heard.find(({ id }) => id === 2)).toMatchObject({ result: { success: false, contentItems: [{ text: expect.stringContaining("The person stopped it.") }] } });
  program.says(on("turn/completed", { turn: { id: "u1" } }));
  expect(await stopped).toBe("all");
  expect(() => process.kill(Number(readFileSync(at("pid"), "utf8")), 0)).toThrow();
  expect(second.asks).toEqual([]);
}, 30_000);

runs("writes its own notes without a question where only small things go so, and asks before any other file", async () => {
  const { program, anew } = codex(), channel = anew(), notes = join(program.home, "MEMORY.md"), other = join(program.home, "other.md");
  await channel.say("Go");
  await program.hears(1);
  const write = (id: number, path: string) => ({ id, ...on("item/tool/call", { turnId: "u1", callId: `c${id}`, tool: "write", arguments: { path, content: "Herbs\n" } }) });
  program.says(begins, write(0, notes), write(1, other));
  expect(await program.hears(1)).toEqual([{ id: 0, result: { success: true, contentItems: [{ type: "inputText", text: `Written: ${notes}` }] } }]);
  await until(() => channel.asks.length === 1);
  expect([readFileSync(notes, "utf8"), existsSync(other), channel.asks[0]]).toMatchObject(["Herbs\n", false, { tool: "Write", input: { file_path: other, content: "Herbs\n" } }]);
  expect(await channel.answer(channel.asks[0]!, { behavior: "allow" })).toBe("all");
  expect(await program.hears(1)).toMatchObject([{ id: 1, result: { success: true } }]);
  expect(readFileSync(other, "utf8")).toBe("Herbs\n");
}, 20_000);

runs("hands work on once somebody has said yes, and tells what came of that, or why nothing did", async () => {
  const { program, anew } = codex(), channel = anew(), work = { name: "Shop", agent: "codex", work: "Mend it" }, begun: unknown[] = [];
  channel.calls = async (input) => { begun.push(input); if (begun.length > 1) throw new Error("There is no codex on this PC"); return "Shop has begun"; };
  await channel.say("Go");
  await program.hears(1);
  const hand = (id: number, input: object) => ({ id, ...on("item/tool/call", { turnId: "u1", callId: `c${id}`, tool: "hand_on", arguments: input }) });
  program.says(begins, hand(0, { name: "Shop" }), hand(1, work), hand(2, work));
  expect(await program.hears(1)).toMatchObject([{ id: 0, result: { success: false } }]);
  await until(() => channel.asks.length === 2);
  expect([begun, channel.asks[0]]).toMatchObject([[], { tool: "mcp__ovis__hand_on", input: work }]);
  await channel.answer(channel.asks[0]!, { behavior: "allow" });
  expect(await program.hears(1)).toEqual([{ id: 1, result: { success: true, contentItems: [{ type: "inputText", text: "Shop has begun" }] } }]);
  await channel.answer(channel.asks[0]!, { behavior: "allow" });
  expect(await program.hears(1)).toEqual([{ id: 2, result: { success: false, contentItems: [{ type: "inputText", text: "There is no codex on this PC" }] } }]);
  expect(begun).toEqual([work, work]);
}, 20_000);

runs("does not wait with Stop for work that is being handed on, and tells the truth of it later", async () => {
  const { program, anew } = codex(), channel = anew(), gate = Promise.withResolvers<string>(), begun = Promise.withResolvers<void>();
  channel.calls = () => { begun.resolve(); return gate.promise; };
  await channel.say("Go");
  await program.hears(1);
  program.says(begins, { id: 0, ...on("item/tool/call", { turnId: "u1", callId: "c0", tool: "hand_on", arguments: { name: "Shop", agent: "codex", work: "Mend it" } }) });
  await until(() => channel.asks.length === 1);
  await channel.answer(channel.asks[0]!, { behavior: "allow" });
  await begun.promise;
  const stopped = channel.stop();
  expect(await program.hears(1)).toMatchObject([{ method: "turn/interrupt" }]);
  program.says(on("turn/completed", { turn: { id: "u1" } }));
  expect(await stopped).toBe("all");
  gate.resolve("Shop has begun");
  expect(await program.hears(1)).toMatchObject([{ id: 0, result: { success: true, contentItems: [{ text: "Shop has begun" }] } }]);
}, 20_000);

runs("says at once after a restart that nobody knows of work that an Ovis was handing on as it ended", async () => {
  const { program, anew } = codex(), first = anew(), begun = Promise.withResolvers<void>();
  first.calls = () => { begun.resolve(); return new Promise(() => {}); };
  await first.say("Go");
  await program.hears(1);
  program.says(begins, { id: 0, ...on("item/tool/call", { turnId: "u1", callId: "c0", tool: "hand_on", arguments: { name: "Shop", agent: "codex", work: "Mend it" } }) });
  await until(() => first.asks.length === 1);
  await first.answer(first.asks[0]!, { behavior: "allow" });
  await begun.promise;
  await first.close();
  const second = anew(), calls: unknown[] = [];
  second.calls = async (input) => { calls.push(input); return ""; };
  expect(await program.hears(1)).toMatchObject([{ id: 0, result: { success: false, contentItems: [{ text: expect.stringContaining("Nobody knows how it ended") }] } }]);
  expect(calls).toEqual([]);
}, 60_000);

runs("goes over to another agent with a new conversation and the same notes, and back to a conversation with whom it was", async () => {
  const program = collieFolder(), record = join(program.folder, "one.jsonl"), notes = join(program.home, "MEMORY.md");
  open.push(program.clear);
  program.ends();
  writeFileSync(record, "{}\n");
  program.notes({ run: undefined, allows: "small", session: "one", record, title: "First" });
  mkdirSync(program.home);
  writeFileSync(notes, "Herbs\n");
  const anew = (): Channel => { const channel = new Channel(runtimeFor(program), program.place); open.push(() => channel.close()); return channel; }, channel = anew();
  expect(channel.program.id).toBe("claude");
  // two that want another agent each are not told the same
  expect(await Promise.all([channel.converse(null, "codex"), channel.converse(null, "claude")])).toEqual(["all", "working"]);
  expect([channel.program.id, channel.session, channel.earlier, readFileSync(notes, "utf8")]).toMatchObject(["codex", null, [{ conversation: "one", title: "First" }], "Herbs\n"]);
  await channel.close();
  const next = anew();
  expect(next.program.id).toBe("codex");
  expect(await next.converse("one")).toBe("all");
  expect([next.program.id, next.session]).toEqual(["claude", "one"]);
}, 20_000);

runs("knows after a restart that a conversation is with Codex, whomever the Collie is made with by now", async () => {
  const { program, now, runtime, anew } = codex(), first = anew();
  // one without its record is not gone back to
  now.path = join(program.folder, "../rollout-t1.jsonl");
  writeFileSync(now.path, "");
  await first.say("Hello");
  await program.hears(1);
  program.says(on("turn/started", { turn: { id: "u1" } }), on("turn/completed", { turn: { id: "u1" } }));
  await until(() => first.session === "t1" && first.status === "done");
  expect(await first.converse(null, "claude")).toBe("all");
  await first.close();
  // the list says Claude since then
  const next = new Channel(runtime, program.place);
  open.push(() => next.close());
  expect([next.program.id, next.session]).toEqual(["claude", null]);
  expect(await next.converse("t1")).toBe("all");
  expect([next.program.id, next.session]).toEqual(["codex", "t1"]);
}, 20_000);
