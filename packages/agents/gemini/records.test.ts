import { afterAll, expect, it } from "bun:test";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Claim } from "../agent.ts";
import type { Json } from "../jsonl.ts";
import { apart } from "./program.ts";
import { records } from "./records.ts";

const made: string[] = [], runs: Bun.Subprocess[] = [];
afterAll(async () => { for (const one of runs) one.kill("SIGKILL"); await Promise.all(runs.map((one) => one.exited)); for (const one of made) rmSync(one, { recursive: true }); });

const lined = (lines: readonly Json[]): string => lines.map((line) => `${JSON.stringify(line)}\n`).join("");
const iso = (ms: number): string => new Date(ms).toISOString();
const nameOf = (began: number, id: string): string => `session-${iso(began).slice(0, 16).replace(":", "-")}-${id.slice(0, 8)}.jsonl`;
const headOf = (id: string, began: number): Json => ({ sessionId: id, projectHash: "f3", startTime: iso(began), lastUpdated: iso(began), kind: "main" });

/** A person's folder with a project of it, as Gemini keeps them. */
function place(): { home: string; folder: string; kept: string; chats: string; put: (id: string, began: number, ...lines: Json[]) => string } {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "gemini-"))), folder = join(home, "shop"), kept = join(home, ".gemini", "tmp", "shop"), chats = join(kept, "chats");
  made.push(home);
  for (const at of [folder, chats]) mkdirSync(at, { recursive: true });
  writeFileSync(join(home, ".gemini", "projects.json"), JSON.stringify({ projects: { [folder]: "shop" } }));
  writeFileSync(join(kept, ".project_root"), folder);
  return { home, folder, kept, chats, put: (id, began, ...lines) => { const file = join(chats, nameOf(began, id)); writeFileSync(file, lined([headOf(id, began), ...lines])); utimesSync(file, began / 1_000, began / 1_000); return file; } };
}

const ID = "19b2ff25-273f-4dcf-88d0-9629f3906db8", BEGAN = Date.UTC(2026, 11, 30, 4, 3, 14);
let seconds = 0;
const message = (type: string, id: string, content: unknown, more: Json = {}): Json => ({ id, timestamp: iso(BEGAN + ++seconds * 1_000), type, content, ...more });
const user = (id: string, text: string, more: Json = {}): Json => message("user", id, [{ text }], more);
const gemini = (id: string, text: string, ...toolCalls: Json[]): Json => message("gemini", id, text, { thoughts: [], model: "gemini-3.8-flash", tokens: { input: 1200 }, ...toolCalls.length > 0 && { toolCalls } });
const call = (id: string, name: string, args: Json, status: string, response?: Json, more: Json = {}): Json => ({ id, name, args, status, timestamp: iso(BEGAN + seconds * 1_000), ...response && { result: [{ functionResponse: { id, name, response, ...more } }] } });
const read = async (file: string, from = {}): Promise<Json[]> => (await records.read(file, from))!.entries;
const said = async (file: string): Promise<string[]> => (await read(file)).map((entry) => `${entry["type"]}: ${entry["text"] ?? entry["summary"]}`);
const recorded = (name: string): string[] => readFileSync(new URL(`recordings/0.74.1-${name}.jsonl`, import.meta.url), "utf8").split(/(?<=\n)/);

it("tells a call once more when it has its answer, in the place it had", async () => {
  const asks = gemini("g1", "I look.", call("c1", "run_shell_command", { command: "ls" }, "scheduled")), file = place().put(ID, BEGAN, user("u1", "What is here?"), asks), first = (await records.read(file))!;
  expect(first.entries).toMatchObject([{ type: "user", text: "What is here?" }, { type: "text", text: "I look." }, { type: "tool", summary: "ls", ok: null }]);
  appendFileSync(file, lined([{ ...asks, toolCalls: [call("c1", "run_shell_command", { command: "ls" }, "success", { output: "Output: price.ts\nProcess Group PGID: 7" })] }, user("a1", "", { content: [{ functionResponse: { id: "c1", response: { output: "Output: price.ts" } } }] }), gemini("g2", "One file.")]));
  const next = (await records.read(file, { after: first.after }))!;
  expect(next.entries.filter(({ type }) => type !== "user")).toMatchObject([{ type: "text", text: "I look." }, { type: "tool", id: first.entries[2]!.id, ok: true }, { type: "text", text: "One file.", ends: true }]);
  expect(await records.detail!(file, first.entries[2]!.id)).toMatchObject({ given: { command: "ls" }, answer: "price.ts" });
});

it("has the answer of a call also where only the next message has it", async () => {
  const file = place().put(ID, BEGAN, user("u1", "Look"), message("gemini", "g1", [{ functionCall: { id: "c1", name: "read_file", args: { file_path: "a.ts" } } }]));
  const { after } = (await records.read(file))!;
  appendFileSync(file, lined([message("user", "a1", [{ functionResponse: { id: "c1", name: "read_file", response: { error: "File not found" } } }])]));
  expect(await read(file, { after })).toMatchObject([{ type: "tool", name: "read_file", ok: false }]);
});

it("keeps a turn that was stopped or got no answer, which Gemini itself takes out, and drops what somebody went back from", async () => {
  const file = place().put(ID, BEGAN, user("u1", "one"), gemini("g1", "One."), user("u2", "two"), message("info", "i2", "Request cancelled."), { $rewindTo: "u2" }, user("u3", "three"), message("error", "e3", "[API Error: 400]"), { $rewindTo: "u3" });
  const before = (await records.read(file))!, all = ["user: one", "text: One.", "user: two", "note: Request cancelled.", "user: three", "note: [API Error: 400]"];
  expect(await said(file)).toEqual(all);
  appendFileSync(file, lined([user("u4", "four"), gemini("g4", "Four.")]));
  const { after, entries } = (await records.read(file, { after: before.after }))!;
  expect(entries).toMatchObject([{ text: "four" }, { text: "Four." }]);
  appendFileSync(file, lined([{ $rewindTo: "u4" }]));
  // who has read that must read it anew
  expect(await records.read(file, { after })).toBeNull();
  expect(await said(file)).toEqual(all);
});

it("puts a summary where the conversation was summarized, and tells nothing twice", async () => {
  // it writes the summary, its answer and the last two messages once more, and then takes out what was before them
  const lines = recorded("stopped"), at = lines.findIndex((line) => line.startsWith('{"$patch":{"removeIds"')) - 4, file = join(place().chats, nameOf(BEGAN, ID));
  writeFileSync(file, lines.slice(0, at).join(""));
  const before = await said(file), { after } = (await records.read(file))!;
  writeFileSync(file, lines.join(""));
  const now = await said(file);
  expect(await records.read(file, { after })).toBeNull();
  expect(before).toHaveLength(8);
  expect(now.slice(0, 8)).toEqual(before);
  expect(now.filter((one) => one === "user: wait for me")).toHaveLength(1);
  expect((await read(file)).filter(({ of }) => of === "summary")).toHaveLength(1);
});

it("has only the other conversation once that was read into it", async () => {
  const lines = recorded("restored"), at = lines.findIndex((line) => line.startsWith('{"$patch"')), file = join(place().chats, nameOf(BEGAN, ID));
  writeFileSync(file, lines.slice(0, at).join(""));
  const { after } = (await records.read(file))!;
  writeFileSync(file, lines.join(""));
  expect(await records.read(file, { after })).toBeNull();
  expect((await said(file)).slice(0, 2)).toEqual(["user: What is in a shop? say:Parcels.", "text: Parcels."]);
});

it("tells a person's words as they typed them, and none that Gemini says to its model in their name", async () => {
  const ran = "I ran the following shell command:\n```sh\necho \\`hi\\`\n```\n\nThis produced the following result:\n```\nhi\n```";
  const file = place().put(ID, BEGAN, user("s", "<session_context>\nThis is the Gemini CLI.\n</session_context>"), user("u1", ran), user("u2", "Weigh this parcel: by sea.", { displayContent: [{ text: "/weigh by sea" }] }),
    user("u3", "Look at @a.ts\n--- Content from referenced files ---\nContent from @a.ts:\nexport {};\n--- End of content ---"), user("u4", "Please continue.", { displayContent: [{ text: "x" }] }), user("u5", "System: Potential loop detected. Stop."),
    user("u6", "User steering update:\n<user_input>\n- Rather by air\n</user_input>\nGo on."), user("u7", "Background execution update:\n<background_output>\nwaited\n</background_output>"));
  expect(await said(file)).toEqual(["user: ! echo `hi`", "note: hi", "user: /weigh by sea", "user: Look at @a.ts", "user: Rather by air", "note: waited"]);
  // that is no word by which a list knows it
  expect(await records.first!(file)).toBe("Look at @a.ts");
});

it("reads one that an earlier Gemini wrote in one piece, and not beside the one that goes on from it", async () => {
  const { home, folder, chats } = place(), old = join(chats, nameOf(BEGAN, ID).slice(0, -1)), text = JSON.stringify({ ...headOf(ID, BEGAN), messages: [user("u1", "one"), gemini("g1", "One.")] }, null, 2);
  writeFileSync(old, text);
  expect(await said(old)).toEqual(["user: one", "text: One."]);
  const before = { ...process.env };
  process.env["GEMINI_CLI_HOME"] = home;
  try {
    expect(await records.of({ folder, processes: [], session: null, past: true })).toEqual([old]);
    writeFileSync(`${old}l`, lined([headOf(ID, BEGAN), user("u1", "one")]));
    expect(await records.of({ folder, processes: [], session: null, past: true })).toEqual([`${old}l`]);
    expect(await records.of({ folder: join(home, "other"), processes: [], session: null, past: true })).toEqual([]);
  } finally { if (before["GEMINI_CLI_HOME"] === undefined) delete process.env["GEMINI_CLI_HOME"]; else process.env["GEMINI_CLI_HOME"] = before["GEMINI_CLI_HOME"]; }
});

it("has the plan that somebody is asked about, which stands in a file of its own, and no other file", async () => {
  const { kept, put } = place(), asks = (name: string): Json => call(name, "exit_plan_mode", { plan_filename: name }, "scheduled"), file = put(ID, BEGAN, gemini("g1", "", asks("shop.md"), asks("../../.project_root")));
  mkdirSync(join(kept, ID, "plans"), { recursive: true }); writeFileSync(join(kept, ID, "plans", "shop.md"), "# The shop\n");
  const [one, two] = await read(file);
  expect((await records.detail!(file, one!["id"]))?.given).toEqual({ plan_filename: "shop.md", plan: "# The shop\n", planFilePath: join(kept, ID, "plans", "shop.md") });
  expect((await records.detail!(file, two!["id"]))?.given).toEqual({ plan_filename: "../../.project_root" });
});

it("gives the pictures of a message and of what a tool read", async () => {
  const inlineData = { mimeType: "image/png", data: "iVBORw0KGgo=" }, file = place().put(ID, BEGAN, message("user", "u1", [{ text: "Look" }, { inlineData }]), gemini("g1", "", call("c1", "read_file", { file_path: "dot.png" }, "success", { output: "Binary content" }, { parts: [{ inlineData }] })));
  const entries = await read(file);
  expect(entries).toMatchObject([{ type: "user", pictures: 1 }, { type: "tool", pictures: 1 }]);
  for (const { id } of entries) expect(await records.picture!(file, id, 0)).toEqual({ type: "image/png", data: "iVBORw0KGgo=" });
  expect(await records.picture!(file, entries[0]!["id"], 1)).toBeNull();
});

it("finds the conversation of a helper that this one had, and what a command still does behind it", async () => {
  const { chats, put } = place(), task = "88a468d5-d508-4bdc-a45e-36259a6dd0a2", file = put(ID, BEGAN, user("u1", "Look into it"), gemini("g1", "", { ...call("c1", "invoke_agent", { agent_name: "codebase_investigator", prompt: "Why?" }, "success", { output: "So." }), agentId: task }));
  expect(await records.helper!(file, task)).toBeNull();
  mkdirSync(join(chats, ID)); writeFileSync(join(chats, ID, `${task}.jsonl`), lined([{ ...headOf(ID, BEGAN), kind: "subagent" }, user("u1", "Why?")]));
  expect(await records.helper!(file, task)).toBe(join(chats, ID, `${task}.jsonl`));
  expect(await records.helper!(file, "../x")).toBeNull();
  expect((await records.work!(file))!.tasks()).toMatchObject([{ id: task, title: "codebase_investigator", kind: "helper", state: "done" }]);
  expect(await records.leaves!(file, BEGAN)).toBe(false);
  appendFileSync(file, lined([gemini("g2", "", call("c2", "run_shell_command", { command: "serve", is_background: true }, "success", { output: "<untrusted_context>\nCommand moved to background (PID: 77). Output hidden. Press Ctrl+B to view.\n</untrusted_context>" }))]));
  // one of an earlier Gemini ended with it
  expect([await records.leaves!(file, BEGAN), await records.leaves!(file, BEGAN + 3_600_000)]).toEqual([true, false]);
});

it("names a conversation in a list by its summary, else by the first words, and none that nobody spoke in", async () => {
  const { folder, put } = place(), other = "7b1e4c3c-1c8f-4f40-86a5-ca4d5f001cc8", empty = put(other, BEGAN, user("s", "<session_context>\nx\n</session_context>")), file = put(ID, BEGAN, user("u0", "/weigh", { displayContent: [{ text: "/weigh" }] }), user("u1", "Raise the price"), gemini("g1", "Done."));
  expect(await records.about!(empty)).toBeNull();
  expect(await records.about!(file)).toMatchObject({ resume: ID, folder, title: "Raise the price" });
  appendFileSync(file, lined([{ $set: { summary: "Prices of the shop" } }]));
  expect(await records.about!(file)).toMatchObject({ title: "Prices of the shop" });
});

/** Something that runs under this name in the project's folder, and what was typed there. */
function program({ home, folder, kept }: ReturnType<typeof place>): { own: () => Promise<Claim>; type: (id: string, text: string) => number } {
  const child = Bun.spawn(["bash", "-c", "exec -a gemini sleep 60"], { cwd: folder, env: { PATH: process.env["PATH"], HOME: home, GEMINI_CLI_HOME: home }, stdio: ["ignore", "ignore", "ignore"] }), log = join(kept, "logs.json");
  runs.push(child);
  const own = async (): Promise<Claim> => {
    // bash is there first
    while (!readFileSync(`/proc/${child.pid}/cmdline`, "utf8").startsWith("gemini")) await Bun.sleep(5);
    return await records.own!({ folder, session: null, processes: [{ pid: child.pid, argv: ["gemini"] }] }, [], true);
  };
  return { own, type(id, text) {
    const at = Date.now(), before = existsSync(log) ? JSON.parse(readFileSync(log, "utf8")) as Json[] : [];
    writeFileSync(log, JSON.stringify([...before, { sessionId: id, messageId: before.length, type: "user", message: text, timestamp: iso(at) }]));
    return at;
  } };
}
const spoken = (id: string, text: string, at: number): Json => ({ id, timestamp: iso(at), type: "user", content: [{ text }] });
/** New ones each time: which program has which is known for as long as this runs. */
const ids = (): [string, string, string] => [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
const onLinux = it.skipIf(process.platform !== "linux");

onLinux("proves a conversation by when its program began, and follows it through /clear", async () => {
  const [first, second, third] = ids(), at = place(), old = at.put(first, Date.now() - 3_600_000, spoken("u", "long ago", Date.now() - 3_600_000)), pane = program(at);
  expect(await pane.own()).toBeUndefined();
  const file = at.put(second, Date.now());
  expect(await pane.own()).toEqual({ begun: file });
  appendFileSync(file, lined([spoken("u1", "hello", pane.type(second, "hello"))]));
  expect(await pane.own()).toBe(file);
  // somebody else goes on with the old one
  appendFileSync(old, lined([spoken("u2", "more", Date.now())]));
  expect(await pane.own()).toBe(file);
  pane.type(second, "/clear");
  // the next one is not there yet
  expect(await pane.own()).toBeUndefined();
  const next = at.put(third, Date.now());
  expect(await pane.own()).toEqual({ among: [next] });
  // all that is typed stays under the name of the first one, and is what proves it
  appendFileSync(next, lined([spoken("u3", "anew", pane.type(second, "anew"))]));
  expect(await pane.own()).toBe(next);
});

onLinux("claims none of two that began together, for either program, until something tells them apart", async () => {
  const [first, second] = ids(), at = place(), one = program(at), two = program(at);
  await Promise.all([one.own(), two.own()]);
  const files = [at.put(first, Date.now()), at.put(second, Date.now())];
  for (const pane of [one, two]) expect(new Set(Object(await pane.own()).among)).toEqual(new Set(files));
});

onLinux("follows it to another conversation by what is typed there, and says until then that it may be any of these", async () => {
  const [first, second] = ids(), at = place(), hour = Date.now() - 3_600_000, old = at.put(first, hour, spoken("u", "long ago", hour)), pane = program(at);
  await pane.own();
  const file = at.put(second, Date.now());
  appendFileSync(file, lined([spoken("u1", "hello", pane.type(second, "hello"))]));
  expect(await pane.own()).toBe(file);
  pane.type(second, "/resume");
  expect(await pane.own()).toMatchObject({ among: [file] });
  appendFileSync(old, lined([spoken("u2", "go on here", pane.type(second, "go on here"))]));
  expect(await pane.own()).toBe(old);
});

onLinux("knows its file by name where another Gemini has removed it with its first line", async () => {
  const [first] = ids(), at = place(), pane = program(at);
  await pane.own();
  const file = at.put(first, Date.now());
  expect(await pane.own()).toEqual({ begun: file });
  unlinkSync(file);
  expect(await pane.own()).toEqual({ begun: file });
  writeFileSync(file, lined([spoken("u1", "hello", pane.type(first, "hello"))]));
  expect(await pane.own()).toBe(file);
  // the name is all that says when it began, which is enough to find it
  expect(await records.of({ folder: at.folder, session: null, processes: [{ pid: runs.at(-1)!.pid, argv: ["gemini"] }] })).toEqual([file]);
});

onLinux("claims nothing where it was told to go back to one that it does not name", async () => {
  const [first] = ids(), at = place(), pane = program(at);
  await pane.own();
  const file = at.put(first, Date.now() - 3_600_000, spoken("u", "long ago", Date.now() - 3_600_000)), own = (...argv: string[]): ReturnType<NonNullable<typeof records.own>> => records.own!({ folder: at.folder, session: null, processes: [{ pid: runs.at(-1)!.pid, argv: ["gemini", ...argv] }] }, [], true);
  expect(await own("--resume")).toBeUndefined();
  expect(await own("--resume", first)).toBe(file);
});

/** A Gemini in a conversation in which somebody has said something. */
async function talking(at: ReturnType<typeof place>, id: string): Promise<{ pane: ReturnType<typeof program>; file: string }> {
  const pane = program(at);
  await pane.own();
  const file = at.put(id, Date.now());
  appendFileSync(file, lined([spoken("u1", "hello", pane.type(id, "hello"))]));
  expect(await pane.own()).toBe(file);
  return { pane, file };
}
const amongOf = (claim: Claim): Set<string> => new Set(Object(claim).among);

onLinux("claims neither file where another Gemini began within seconds of a /clear and removed what that had begun, until words tell", async () => {
  const [first, second, third] = ids(), at = place(), { pane: one } = await talking(at, first);
  one.type(first, "/clear");
  // its new file came and went while nobody looked
  const two = program(at);
  await Bun.sleep(150);
  const theirs = at.put(third, Date.now());
  expect(await one.own()).toEqual({ among: [theirs] });
  // both are told the same: that says nothing
  appendFileSync(theirs, lined([spoken("v1", "go on", two.type(third, "go on"))]));
  const gone = join(at.chats, nameOf(Date.now(), second));
  writeFileSync(gone, lined([spoken("u2", "go on", one.type(first, "go on"))]));
  // whichever is asked first
  expect(amongOf(await two.own())).toEqual(new Set([theirs, gone]));
  expect(amongOf(await one.own())).toEqual(new Set([theirs, gone]));
  appendFileSync(gone, lined([spoken("u3", "only here", one.type(first, "only here"))]));
  expect([await two.own(), await one.own()]).toEqual([theirs, gone]);
});

onLinux("does not take the file of a Gemini that is gone again for the one a /clear began", async () => {
  const [first, second, third] = ids(), at = place(), { pane } = await talking(at, first);
  pane.type(first, "/clear");
  const theirs = at.put(third, Date.now()), other = program(at);
  appendFileSync(theirs, lined([spoken("v1", "go on", other.type(third, "go on"))]));
  runs.at(-1)!.kill("SIGKILL"); await runs.at(-1)!.exited;
  expect(await pane.own()).toEqual({ among: [theirs] });
  const gone = join(at.chats, nameOf(Date.now(), second));
  writeFileSync(gone, lined([spoken("u1", "go on", pane.type(first, "go on"))]));
  expect(amongOf(await pane.own())).toEqual(new Set([theirs, gone]));
  appendFileSync(gone, lined([spoken("u2", "and on", pane.type(first, "and on"))]));
  expect(await pane.own()).toBe(gone);
});

onLinux("claims nothing where another Gemini goes on in the conversation that a /clear left", async () => {
  const [first, second] = ids(), at = place(), { pane, file } = await talking(at, first);
  pane.type(first, "/clear");
  const next = at.put(second, Date.now());
  // it was told `--resume` with the first one, and is gone again: what was said there stands under the same name
  appendFileSync(file, lined([spoken("v1", "in the old one", pane.type(first, "in the old one"))]));
  expect(amongOf(await pane.own())).toEqual(new Set([file, next]));
  appendFileSync(next, lined([spoken("u2", "in the new one", pane.type(first, "in the new one"))]));
  expect(amongOf(await pane.own())).toEqual(new Set([file, next]));
});

onLinux("lets go of a file that was another one's as soon as its own comes back", async () => {
  const [first, second] = ids(), at = place(), pane = program(at);
  // the other one removed the empty file of this one, and was gone again before anybody looked
  await Bun.sleep(150);
  const other = program(at), theirs = at.put(second, Date.now());
  appendFileSync(theirs, lined([spoken("v1", "in the other one", other.type(second, "in the other one"))]));
  runs.at(-1)!.kill("SIGKILL"); await runs.at(-1)!.exited;
  const own = (): Promise<Claim> => pane.own();
  expect(await own()).toBe(theirs);
  const back = join(at.chats, nameOf(Date.now(), first));
  writeFileSync(back, lined([spoken("u1", "in this one", pane.type(first, "in this one"))]));
  expect(amongOf(await own())).toEqual(new Set([theirs, back]));
});

onLinux("stays with its own file whatever begins in the folder after that was seen", async () => {
  const [first, second] = ids(), at = place(), { pane, file } = await talking(at, first);
  await Bun.sleep(20);
  const other = program(at), theirs = at.put(second, Date.now());
  appendFileSync(theirs, lined([spoken("v1", "in the other one", other.type(second, "in the other one"))]));
  runs.at(-1)!.kill("SIGKILL"); await runs.at(-1)!.exited;
  expect(await pane.own()).toBe(file);
});

onLinux("tells words from longer ones that were typed elsewhere right before", async () => {
  const [first, second, third] = ids(), at = place(), hour = Date.now() - 3_600_000, old = at.put(second, hour, spoken("u", "long ago", hour)), { pane } = await talking(at, first);
  pane.type(first, "/resume");
  const theirs = at.put(third, hour, spoken("v", "long ago too", hour));
  appendFileSync(theirs, lined([spoken("v1", "continue testing", pane.type(third, "continue testing"))]));
  await Bun.sleep(60);
  appendFileSync(old, lined([spoken("u2", "continue", pane.type(first, "continue"))]));
  expect(await pane.own()).toBe(old);
});

onLinux("is sure of nothing where what was typed is too much to read, cannot be read, or lacks something", async () => {
  const [first, second, third] = ids(), at = place(), log = join(at.kept, "logs.json"), { pane, file } = await talking(at, first), whole = readFileSync(log, "utf8");
  writeFileSync(log, whole.slice(0, -5));
  expect(await pane.own()).toEqual({ among: [file] });
  writeFileSync(log, whole);
  expect(await pane.own()).toBe(file);
  // two wrote it at once: what one of them added is lost there, and known here, also where the other one's newest stays
  pane.type(first, "/clear");
  pane.type(third, "elsewhere");
  const next = at.put(second, Date.now()), [, , elsewhere] = JSON.parse(readFileSync(log, "utf8")) as Json[];
  expect(await pane.own()).toEqual({ among: [next] });
  writeFileSync(log, JSON.stringify([...JSON.parse(whole) as Json[], elsewhere]));
  expect(await pane.own()).toEqual({ among: [next] });
  appendFileSync(next, lined([spoken("u2", "anew", pane.type(first, "anew"))]));
  expect(await pane.own()).toBe(next);
  const full = readFileSync(log, "utf8");
  for (const change of [() => unlinkSync(log), () => writeFileSync(log, "[]"), () => writeFileSync(log, full), () => writeFileSync(log, full + " ".repeat(20_000_000)), () => writeFileSync(log, full)]) {
    change();
    expect(amongOf(await pane.own())).toEqual(new Set([file, next]));
  }
  // one that begins now has all of it again
  await Bun.sleep(150);
  const later = program(at), last = at.put(third, Date.now() + 100);
  expect(await later.own()).toEqual({ begun: last });
});

it("counts as another Gemini what is one, by its own beginning, and as doubtful what only has the name", () => {
  const cli = "/Users/me/npm/node_modules/.bin/gemini", row = (pid: number, parent: number, command: string): { pid: number; parent: number; began: number; command: string } => ({ pid, parent, began: pid * 1_000, command });
  const all = [row(1, 0, "/sbin/launchd"), row(9, 1, `npm exec gemini ${cli}`), row(10, 9, `node ${cli}`), row(11, 10, `/opt/node --max-old-space-size=8192 ${cli}`), row(12, 11, "node server.js gemini"),
    row(20, 1, `-zsh -c ${cli}`), row(21, 20, `node ${cli} --resume x`), row(22, 21, `/opt/node --max-old-space-size=8192 ${cli} --resume x`), row(23, 22, "node server.js gemini"), row(24, 22, "node /lib/@google/gemini-cli/helper.js"), row(30, 1, "vim notes")];
  expect(apart(all, [10, 11])).toEqual([{ pid: 22, began: 22_000, sure: true }, { pid: 23, began: 23_000, sure: false }, { pid: 24, began: 24_000, sure: false }]);
});

onLinux("does not take the shell that started it for another Gemini, nor a command that has its name", async () => {
  const [first] = ids(), at = place(), env = { PATH: process.env["PATH"], HOME: at.home, GEMINI_CLI_HOME: at.home }, start = (command: string): ReturnType<typeof Bun.spawn> => { const one = Bun.spawn(["bash", "-c", command], { cwd: at.folder, env, stdio: ["ignore", "ignore", "ignore"] }); runs.push(one); return one; };
  const [shell] = [start("bash -c 'exec -a gemini sleep 60'; : gemini"), start("exec -a tail sleep 60 # gemini")], below = async (pid: number): Promise<number> => Number((await Bun.file(`/proc/${pid}/task/${pid}/children`).text()).trim().split(" ")[0]);
  let pid = 0;
  while (!pid || !readFileSync(`/proc/${pid}/cmdline`, "utf8").startsWith("gemini")) { await Bun.sleep(5); pid = await below(shell!.pid); }
  const file = at.put(first, Date.now());
  expect(await records.own!({ folder: at.folder, session: null, processes: [{ pid, argv: ["gemini"] }] }, [], true)).toEqual({ begun: file });
  process.kill(pid);
});
