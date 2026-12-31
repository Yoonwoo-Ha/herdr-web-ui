import { expect, it, setSystemTime } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KEYS, type Question } from "../wire/v1.ts";
import { Chats } from "./chats.ts";
import { Questions } from "./questions.ts";
import { Receipts } from "./receipts.ts";
import type { Input, Runtime, State } from "./runtime.ts";
import { Talk } from "./talk.ts";
import { Turns } from "./turns.ts";

it("shows the whole command of a dialog higher than its pane from the record, offers no answer without it, and sees another that comes up meanwhile", async () => {
  const before = process.env["CLAUDE_CONFIG_DIR"], home = process.env["CLAUDE_CONFIG_DIR"] = mkdtempSync(join(tmpdir(), "questions-"));
  try {
    const recorded = (name: string): string => readFileSync(join(import.meta.dir, `../agents/claude/recordings/2.1.356-approve-${name}.txt`), "utf8");
    const dialog = recorded("huge");
    let screen = dialog, meanwhile = (): void => {};
    const asked = "Create seventy parts", said = "I create the seventy parts now.", command = Array.from({ length: 70 }, (_, at) => `touch part-${at}`).join(" && \\\n");
    const none = (): never => { throw new Error("Only looks"); };
    const runtime: Runtime = {
      kind: "herdr", read: none, type: none, open: none, change: none, watched: none, seen: none,
      state: async () => ({ agent: "claude", status: "blocked", mark: "1", since: 1 }),
      screen: async () => screen,
      history: async () => { meanwhile(); return `❯ ${asked}\n● ${said}\n${dialog}`; },
      running: async () => ({ folder: "/shop", processes: [], session: null }),
    };
    const question = async () => (await new Questions(runtime, new Chats(runtime)).look("a"))!.question!;
    const unread = await question();
    expect(unread).toMatchObject({ text: "", about: null, options: [], write: false });

    const line = (type: string, content: object[]): string => `${JSON.stringify({ type, uuid: crypto.randomUUID(), message: { content } })}\n`;
    mkdirSync(join(home, "projects/-shop"), { recursive: true });
    const calls = (...commands: string[]): void => writeFileSync(join(home, "projects/-shop/a.jsonl"), line("user", [{ type: "text", text: asked }])
      + line("assistant", [{ type: "text", text: said }, ...commands.map((command, at) => ({ type: "tool_use", id: `${at}`, name: "Bash", input: { command } }))]));
    calls(command);
    const read = await question();
    expect(read).toMatchObject({ text: "Do you want to proceed?", about: `command:\n${command}`, options: [{ id: "1", label: "Yes" }, {}, {}, {}] });

    // an answer to the one that was read goes to no other that begins the same, and where both wait nobody can tell which one it asks for
    const other = `${command} && \\\nrm -r parts`;
    calls(other);
    expect((await question()).id).not.toBe(read.id);
    calls(command, other);
    // the same question, on a screen that came anew
    expect(await question()).toEqual({ ...unread, screen: { id: expect.any(String), text: unread.screen!.text } });
    const chats = new Chats(runtime), talk = new Talk(runtime, new Questions(runtime, chats), chats, new Receipts(null), new Turns());
    const answer = (request: string, question: string) => talk.answer("a", { request, question, options: ["1"], text: null });
    expect(await answer("1", read.id)).toMatchObject({ request: "1", result: "gone", now: { id: unread.id, options: [] } });
    expect(await answer("2", unread.id)).toEqual({ request: "2", result: "refused", why: "failed" });

    meanwhile = () => { screen = recorded("fetch"); };
    expect((await question()).text).toBe("Do you want to allow Claude to fetch this content?");
  } finally { rmSync(home, { recursive: true, force: true }); if (before === undefined) delete process.env["CLAUDE_CONFIG_DIR"]; else process.env["CLAUDE_CONFIG_DIR"] = before; }
});

it("shows a question that OmO goes on without by its open calls where its pane does not draw it, or cuts it", async () => {
  const home = mkdtempSync(join(tmpdir(), "questions-")), path = join(home, "a.jsonl"), none = (): never => { throw new Error("Only looks"); };
  try {
    const rule = "─".repeat(51), line = (over = ""): string => `${over}${rule}\n❯\n${rule}\n~/shop • 30/128K (0.0%) (auto)  stub-small\n(😺 OmO Native by Q Kim) mem:shop 2m a...\n`;
    writeFileSync(path, `${JSON.stringify({ type: "message", id: "1", timestamp: "2026-12-29T03:30:00.000Z", message: { role: "user", content: [{ type: "text", text: "Ask me" }] } })}\n`);
    const copies = { header: "시험", question: "어느 시험을 돌릴까요?", multiSelect: true, options: [{ label: "복사", description: "복사 동작" }, { label: "전환" }] }, call = (question: object, waits = false) => ({ given: { questions: [question] }, waits });
    let open = [call(copies)], screen = line();
    const runtime: Runtime = {
      kind: "herdr-core", read: none, type: none, open: none, change: none, watched: none, seen: none, asks: (agent, record) => agent === "omo" && record === path ? open : [],
      state: async () => ({ agent: "omo", status: "blocked", mark: "1", since: 1 }), screen: async () => screen, history: async () => ` Ask me\n\n${screen}`,
      running: async () => ({ folder: "/shop", processes: [], session: null, held: async () => path }),
    };
    // it is not drawn yet, or has just gone
    const asked = async (...calls: typeof open): Promise<Question | null> => {
      open = calls;
      const questions = new Questions(runtime, new Chats(runtime)), look = async () => (await questions.look("a"))!;
      expect(await look()).toMatchObject({ early: true, question: null });
      setSystemTime(Date.now() + 3_500);
      try { return (await look()).question; } finally { setSystemTime(); }
    };
    const whole = { text: "어느 시험을 돌릴까요?", many: true, options: [{ label: "복사", detail: "복사 동작" }, { label: "전환", detail: null }] };
    expect(await asked(call(copies))).toMatchObject(whole);
    // nobody knows then what it waits for: the keys are there for that, as its line is empty
    for (const calls of [[], [call(copies, true)]]) expect(await asked(...calls)).toMatchObject({ options: [], write: false, screen: { text: expect.stringContaining("❯") } });
    // drawn it is the one that has those words and those answers, whatever was asked since
    screen = line("? Question pending (2 unanswered) · 30m\n  시험 - 어느 시험을 돌릴까요?\n[ 복사 ]  [ 전환 ]  [ own answer… ]\nenter or alt+up to answer · /answer · or just type your reply\n");
    const drawn = async (...calls: typeof open) => { open = calls; return (await new Questions(runtime, new Chats(runtime)).look("a"))!.question; };
    expect(await drawn(call(copies), call({ ...copies, multiSelect: false, options: [{ label: "전체" }, { label: "하나" }] }))).toMatchObject(whole);
    expect(await drawn(call({ ...copies, options: [{ label: "전체" }, { label: "하나" }] }))).toMatchObject({ many: false, options: [{ label: "복사", detail: null }, { label: "전환" }] });
  } finally { rmSync(home, { recursive: true, force: true }); }
});

it("tells a plan as it was written, and as the terminal draws it until its record has it, also where no key names its file", async () => {
  const before = process.env["CLAUDE_CONFIG_DIR"], home = process.env["CLAUDE_CONFIG_DIR"] = mkdtempSync(join(tmpdir(), "questions-"));
  try {
    const screen = readFileSync(join(import.meta.dir, "../agents/claude/recordings/2.1.357-plan-table.ansi"), "utf8").replace(/ctrl\+g to edit in .*?\.md · /, ""), none = (): never => { throw new Error("Only looks"); };
    let typed = (): void => {};
    const runtime: Runtime = {
      kind: "herdr", read: none, type: async () => typed(), open: none, change: none, watched: none, seen: none,
      state: async () => ({ agent: "claude", status: "blocked", mark: "1", since: 1 }), screen: async () => screen, history: async () => `❯ make a plan\n\n${Bun.stripANSI(screen)}`,
      running: async () => ({ folder: "/shop", processes: [], session: null }),
    };
    const chats = new Chats(runtime), questions = new Questions(runtime, chats), drawn = (await questions.look("a"))!.question!;
    expect(Bun.stripANSI(screen)).not.toContain(".md");
    expect(drawn.about).toContain("│ 설치 │ 12 s │ the lock file is read once │");
    expect(drawn).toMatchObject({ options: [{ label: "Yes, and use auto mode" }, { label: "Yes, manually approve edits" }], write: true });
    expect(drawn.plan).toBeUndefined();

    const plan = "# Faster builds\n\nThe build is **slow** as `cache.ts` is never filled.\n\n1. Read `src/app.ts`\n2. Change **add**\n   - keep the old name\n3. Run the tests\n\n| 단계 | 시간 | 비고 |\n| --- | ---: | --- |\n| 설치 | 12 s | the lock file is read once |\n| 묶기 | 33 s | split by route |\n\n```ts\nexport const add = (a: number, b: number) => a + b;\n```\n";
    const line = (type: string, content: object[]): string => `${JSON.stringify({ type, uuid: crypto.randomUUID(), message: { content } })}\n`;
    mkdirSync(join(home, "projects/-shop"), { recursive: true });
    typed = () => writeFileSync(join(home, "projects/-shop/a.jsonl"), line("user", [{ type: "text", text: "make a plan" }])
      + line("assistant", [{ type: "text", text: "Here is the plan." }, { type: "tool_use", id: "1", name: "ExitPlanMode", input: { plan, planFilePath: join(home, "a.md") } }]));
    // the record comes as an answer goes in that the agent does not take: the question reads otherwise then, and still stands there
    expect(await new Talk(runtime, questions, chats, new Receipts(null), new Turns()).answer("a", { request: "1", question: drawn.id, options: ["1"], text: null })).toEqual({ request: "1", result: "unclear" });
    // the same one, for whoever has seen it as the terminal drew it
    const read = (await new Questions(runtime, chats).look("a"))!.question!;
    expect(read).toEqual({ ...drawn, about: plan, plan: true });
    // who changes it at the PC changes its file, and not the record
    const changed = plan.replace("- keep the old name", "- drop the old name");
    writeFileSync(join(home, "a.md"), changed);
    const now = (await new Questions(runtime, chats).look("a"))!.question!;
    expect(now).toEqual({ ...read, id: now.id, about: changed });
    // a yes to the one before is none to this one
    expect(now.id).not.toBe(read.id);
    // the terminal goes on drawing the one before where nobody tells the agent, though a yes goes to what is there now
    writeFileSync(join(home, "a.md"), "# Another way\n\nDrop the cache for good.\n");
    expect((await new Questions(runtime, chats).look("a"))!.question!.about).toBe("# Another way\n\nDrop the cache for good.\n");
  } finally { rmSync(home, { recursive: true, force: true }); if (before === undefined) delete process.env["CLAUDE_CONFIG_DIR"]; else process.env["CLAUDE_CONFIG_DIR"] = before; }
});

it("keeps a question the same one while a runtime that does not know the dialog changes its mind about the agent, and only then", async () => {
  const hooks = readFileSync(join(import.meta.dir, "../agents/codex/recordings/0.179.0-hooks.ansi"), "utf8");
  const none = (): never => { throw new Error("Only looks"); };
  let status: State["status"] = "unknown", terminal = "a", changes = 1, screen = hooks;
  const typed: Input[] = [];
  const runtime: Runtime = {
    kind: "herdr", read: none, open: none, change: none, watched: none, seen: none, history: none, running: none,
    type: async (_, input) => { typed.push(input); screen = "› "; },
    state: async () => ({ agent: "codex", status, mark: `${terminal}.${changes}`, since: null }),
    screen: async () => screen,
  };
  const chats = new Chats(runtime), questions = new Questions(runtime, chats), talk = new Talk(runtime, questions, chats, new Receipts(null), new Turns());
  const id = async (now: State["status"]) => { status = now; changes++; return (await questions.look("a"))!.question?.id; };
  const answer = (question: string) => talk.answer("a", { request: crypto.randomUUID(), question, options: ["1"], text: null });
  try {
    let last = (await id("unknown"))!;
    expect(last).toBeString();
    expect(await id("idle")).toBe(last);
    expect(await id("unknown")).toBe(last);

    /** The like of it asked anew: an answer to the one before goes nowhere. */
    const another = async (now: State["status"], case_: string) => {
      const next = (await id(now))!;
      expect(next, case_).toBeString();
      expect(next, case_).not.toBe(last);
      expect((await answer(last)).result, case_).toBe("gone");
      last = next;
    };
    for (const now of ["working", "idle", "blocked", "idle", "done", "idle"] as const) await another(now, now);
    terminal = "b";
    await another("idle", "in another terminal");
    screen = "› ";
    expect(await id("idle")).toBeUndefined();
    screen = hooks;
    await another("idle", "after a look without one");
    expect(typed).toEqual([]);

    // herdr changes its mind between the card and the answer
    status = "unknown"; changes++;
    expect((await answer(last)).result).toBe("delivered");
    expect(typed).toEqual([{ key: "enter" }]);

    screen = hooks;
    last = (await id("idle"))!;
    setSystemTime(Date.now() + 5_000);
    await another("idle", "after nobody looked for a while");
  } finally { setSystemTime(); }
});

it("knows a question again once the runtime says that its agent waits, and takes the like of it asked later for another", async () => {
  const dialog = readFileSync(join(import.meta.dir, "../agents/claude/recordings/2.1.356-approve-fetch.txt"), "utf8"), none = (): never => { throw new Error("Only looks"); };
  let [status, changes, screen] = ["working" as State["status"], 1, dialog];
  const runtime: Runtime = {
    kind: "herdr", read: none, type: none, open: none, change: none, watched: none, seen: none, history: none, running: none,
    state: async () => ({ agent: "claude", status, mark: `a.${changes >> 1}.${changes}`, since: null }), screen: async () => screen,
  };
  const questions = new Questions(runtime, new Chats(runtime));
  const id = async (...now: [State["status"], number, string]): Promise<string | undefined> => { [status, changes, screen] = now; return (await questions.look("a"))?.question?.id; };
  const first = await id("working", 1, dialog);
  expect(first).toBeString();
  expect(await id("blocked", 2, dialog)).toBe(first);
  // answered at the PC and asked again between two looks, and once more with a look between
  const second = await id("blocked", 4, dialog);
  expect(second).not.toBe(first);
  expect(await id("working", 5, "")).toBeUndefined();
  const third = await id("working", 5, dialog);
  expect([first, second]).not.toContain(third);
  expect(await id("blocked", 6, dialog)).toBe(third);
  const fourth = await id("unknown", 7, dialog);
  expect(await id("blocked", 8, dialog)).toBe(fourth);
});

it("keeps a question in the agent's own words the same one whatever a runtime calls that agent, until it works", async () => {
  const boxes = readFileSync(join(import.meta.dir, "../agents/claude/recordings/2.1.357-ask-back-many.ansi"), "utf8"), none = (): never => { throw new Error("Only looks"); };
  let [status, mark] = ["blocked" as State["status"], "a.482"];
  const runtime: Runtime = {
    kind: "herdr", read: none, type: none, open: none, change: none, watched: none, seen: none, history: none, running: none,
    state: async () => ({ agent: "claude", status, mark, since: null }), screen: async () => boxes,
  };
  const questions = new Questions(runtime, new Chats(runtime));
  const id = async (...now: [State["status"], string]): Promise<string> => { [status, mark] = now; return (await questions.look("a"))!.question!.id; };
  const first = await id("blocked", "a.482");
  // as herdr called the second question of two, while nobody did anything, and once a box was ticked
  for (const [now, mark] of [["done", "a.483"], ["blocked", "a.484"], ["idle", "a.485"]] as const) expect(await id(now, mark), now).toBe(first);
  const next = await id("working", "a.487");
  expect(next).not.toBe(first);
  expect(await id("blocked", "a.488")).toBe(next);
  // in another terminal, and the like of one that has its answer
  const other = await id("blocked", "b.488");
  expect([other, await id("done", "b.489")]).toEqual([expect.not.stringMatching(next), other]);
  const still = questions.hand(other), anew = await id("blocked", "b.490");
  expect([other, still]).not.toContain(anew);
  // the same one again, as after somebody went back to it: that has no answer yet
  const again = questions.hand(anew);
  expect([await id("blocked", "b.490"), await id("done", "b.491")]).toEqual([again, again]);
});

it("shows the screen of a dialog that it cannot read, and types only the key or the words that somebody chose, while that very screen stands there", async () => {
  const none = (): never => { throw new Error("Only looks and types"); };
  const dialog = (at: number, seconds: number, own = ""): string => ["╭──────────────╮", "│ Which database?   │", ...["Postgres", "SQLite"].map((name, i) => `│ ${i === at ? "❯" : " "} ${i + 1}. ${name} │`), `│ > ${own} │`, "│ │", "│ │", "╰──────────────╯", ` ⠏ Waiting for you... (${seconds}s)`].join("\n");
  let at = 0, own = "", seconds = 1, changes = 1, status: State["status"] = "blocked";
  const typed: Input[] = [];
  const runtime: Runtime = {
    kind: "herdr", read: none, open: none, change: none, watched: none, seen: none, history: none, running: none,
    state: async () => ({ agent: "qwen", status, mark: `a.${changes}`, since: null }), screen: async () => dialog(at, seconds++, own),
    type: async (_, input) => { typed.push(input); if ("key" in input && input.key === "down") at++; if ("text" in input) own = input.text; if ("key" in input && input.key === "enter") { status = "working"; changes++; } },
  };
  const chats = new Chats(runtime), questions = new Questions(runtime, chats), talk = new Talk(runtime, questions, chats, new Receipts(null), new Turns());
  const look = async () => (await questions.look("a"))!.question!;
  const first = await look();
  expect(first).toMatchObject({ text: "", about: null, options: [], write: false, screen: { text: "Which database?\n❯ 1. Postgres\n  2. SQLite\n>\n\n⠏ Waiting for you... (1s)" } });
  // what runs on by itself is no other screen
  expect(await look()).toEqual(first);
  const answer = async (options: string[], text: string | null, screen = first.screen!.id, question = first.id) => (await talk.answer("a", { request: crypto.randomUUID(), question, options, text, screen })).result;
  // no other key than those that a dialog wants, and none for another question
  expect([await answer(["ctrl+c"], null), await answer([], null), await answer(["down"], null, first.screen!.id, "another")]).toEqual(["refused", "refused", "gone"]);
  expect(typed.splice(0)).toEqual([]);
  expect(await answer(["down"], null)).toBe("delivered");
  // Enter was chosen for the screen before that
  expect(await answer(["enter"], null)).toBe("gone");
  const second = await look();
  expect([second.id, second.screen!.id === first.screen!.id]).toEqual([first.id, false]);
  expect(await answer([], "a big one", second.screen!.id)).toBe("delivered");
  expect(await answer(["enter"], null, (await look()).screen!.id)).toBe("delivered");
  expect(typed).toEqual([{ key: "down" }, { text: "a big one" }, { key: "enter" }]);
});

it("brings back what somebody scrolled out of sight, and lets no other key go in for it", async () => {
  const none = (): never => { throw new Error("Only looks and types"); }, recorded = (name: string): string => readFileSync(join(import.meta.dir, `../agents/claude/recordings/${name}.txt`), "utf8");
  let screen = recorded("2.1.352-ask-scrolled-110");
  const typed: Input[] = [];
  const runtime: Runtime = {
    kind: "herdr", read: none, open: none, change: none, watched: none, seen: none, history: none, running: none,
    state: async () => ({ agent: "claude", status: "blocked", mark: "a.1", since: 1 }), screen: async () => screen, type: async (_, input) => { typed.push(input); screen = recorded("2.1.356-question-one-46"); },
  };
  const chats = new Chats(runtime), questions = new Questions(runtime, chats), talk = new Talk(runtime, questions, chats, new Receipts(null), new Turns());
  const answer = async (question: string, options: string[], text: string | null, screen?: string) => (await talk.answer("a", { request: crypto.randomUUID(), question, options, text, screen })).result;
  const { question } = (await questions.look("a"))!, id = question!.id;
  expect(question).toEqual({ kind: "question", id, pane: "a", asked: 1, text: "The question is out of view in the terminal.", away: true, about: null, options: [{ id: "1", label: "Show the question", detail: null }], many: false, write: false });
  for (const key of KEYS) expect([key, await answer(id, [key], null, "any")]).toEqual([key, "gone"]);
  expect([await answer(id, ["2"], null), await answer(id, [], "yes"), typed]).toEqual(["refused", "refused", []]);
  expect([await answer(id, ["1"], null), typed]).toEqual(["delivered", [{ key: "ctrl+end" }]]);
  // now it can be read, and answered
  expect((await questions.look("a"))!.question).toMatchObject({ text: "Which database should the cart use?", options: [{ label: "SQLite (Recommended)" }, { label: "Postgres" }] });
});

it("keeps a question the same one while a clock in it runs on, and no longer", async () => {
  const drawn = readFileSync(join(import.meta.dir, "../agents/claude/recordings/2.1.357-approve-ends.ansi"), "utf8"), none = (): never => { throw new Error("Only looks"); };
  const at = (left: string, words = drawn): string => words.replace("1:56", left), other = drawn.replace("automatically block", "soon block");
  let screen = drawn, now = 1_000_000;
  const runtime: Runtime = {
    kind: "herdr", read: none, open: none, change: none, watched: none, seen: none, history: none, running: none, type: none,
    state: async () => ({ agent: "claude", status: "blocked", mark: "a.1", since: 1 }), screen: async () => screen,
  };
  const questions = new Questions(runtime, new Chats(runtime)), look = async (shows: string, seconds = 1) => { screen = shows; setSystemTime(now += seconds * 1_000); return (await questions.look("a"))!.question!; };
  try {
    const first = await look(drawn);
    expect(first).toMatchObject({ ends: now + 116_000, about: expect.not.stringContaining("automatically") });
    expect([await look(at("1:55")), await look(at("1:54")), await look(at("0:00"), 114)]).toEqual([first, first, first]);
    // Claude waits as long as it takes once somebody pressed a key there
    expect(await look(drawn.replace(/^.*⚠.*\n/m, ""))).toEqual({ ...first, ends: undefined });
    // in words that nobody knows
    const unknown = await look(other);
    expect([unknown.id === first.id, unknown.about!.includes("1:56")]).toEqual([false, true]);
    expect([await look(at("1:55", other)), await look(at("1:50", other), 5)]).toEqual([unknown, unknown]);
    const second = await look(at("0:20", other));
    expect(second.id).not.toBe(unknown.id);
    expect((await look(at("0:19", other).replace("Delete the two", "Delete the three"))).id).not.toBe(second.id);
  } finally { setSystemTime(); }
});

it("takes two requests in a row for two where they differ in a time alone, and nobody tells their command apart", async () => {
  const drawn = readFileSync(join(import.meta.dir, "../agents/opencode/recordings/2.2.2-permission.ansi"), "utf8"), none = (): never => { throw new Error("Only looks"); };
  let screen = "";
  const runtime: Runtime = {
    kind: "herdr", read: none, open: none, change: none, watched: none, seen: none, history: none, running: none, type: none,
    state: async () => ({ agent: "opencode", status: "blocked", mark: "a.1", since: 1 }), screen: async () => screen,
  };
  const questions = new Questions(runtime, new Chats(runtime)), look = async (command: string) => { screen = drawn.replaceAll("echo one && ls", command); return (await questions.look("a"))!.question!; };
  const first = await look("rm -10:30:01");
  expect(first.about).toContain("rm -10:30:01");
  expect((await look("rm -10:30:02")).id).not.toBe(first.id);
});

it("tells of a dialog that is there for certain though nobody can read it and herdr calls its agent at rest", async () => {
  const recorded = (name: string): string => readFileSync(join(import.meta.dir, `../agents/claude/recordings/2.1.357-${name}.ansi`), "utf8"), none = (): never => { throw new Error("Only looks"); };
  let screen = recorded("ask-folded-24-rows");
  const typed: Input[] = [];
  let status: State["status"] = "working", changes = 1;
  const runtime: Runtime = {
    kind: "herdr", read: none, open: none, change: none, watched: none, seen: none, history: none, running: none,
    state: async () => ({ agent: "claude", status, mark: `a.${changes}`, since: null }), screen: async () => screen, type: async (_, input) => { typed.push(input); screen = recorded("ask-folded-moved"); },
  };
  const chats = new Chats(runtime), questions = new Questions(runtime, chats), first = (await questions.look("a"))!.question!;
  expect(first).toMatchObject({ text: "", options: [], write: false, screen: { text: expect.stringMatching(/Which of these should[^]*1\. \[ \] Guest checkout[^]*↓ 3 more[^]*Submit/) } });
  // it stays the same one, whatever herdr calls that agent
  for (const next of ["idle", "done", "blocked", "done"] as const) {
    status = next; changes++;
    expect((await questions.look("a"))!.question, next).toEqual(first);
  }
  const talk = new Talk(runtime, questions, chats, new Receipts(null), new Turns());
  const key = async (request: string, key: string, { id, screen }: Question): Promise<string> => (await talk.answer("a", { request, question: id, options: [key], text: null, screen: screen!.id })).result;
  expect(await key("1", "down", first)).toBe("delivered");
  expect(typed).toEqual([{ key: "down" }]);
  // of two approvals with only their last lines in the pane, the second may look the same: no key for the first goes to that one
  screen = recorded("approve-few-rows");
  status = "blocked"; changes++;
  const one = (await questions.look("a"))!.question!;
  changes += 2;
  expect(await key("2", "enter", one)).toBe("gone");
  expect(typed).toHaveLength(1);
});

it("takes a screen for another one whenever something changed in it, though that is a number or only a colour, and once a key went in", async () => {
  const none = (): never => { throw new Error("Only looks"); };
  let screen = "", mark = "1";
  const runtime: Runtime = {
    kind: "herdr", read: none, open: none, change: none, watched: none, seen: none, history: none, running: none, type: none,
    state: async () => ({ agent: "copilot", status: "blocked", mark, since: null }), screen: async () => screen,
  };
  const questions = new Questions(runtime, new Chats(runtime)), look = async (shows: string) => { screen = shows; return (await questions.look("a"))!.question!.screen!; };
  const buttons = (on: number): string => `\x1b[48;5;8m rm -rf build \x1b[0m\n${["Once", "Always", "Never"].map((name, i) => `\x1b[48;5;${i === on ? 4 : 8}m ${name} `).join("")}\x1b[0m`;
  const shown = [await look("Prune what is older than 1h?"), await look("Prune what is older than 720h?"), await look(buttons(0)), await look(buttons(1))];
  expect(shown.map(({ text }) => text)).toEqual(["Prune what is older than 1h?", "Prune what is older than 720h?", " rm -rf build\n▸Once  Always  Never", "rm -rf build\nOnce ▸Always  Never"]);
  // two that look the same: asked anew, after a key, and after another one in between
  shown.push(await look(buttons(0)));
  mark = "2";
  shown.push(await look(buttons(0)));
  questions.keyed("a");
  shown.push(await look(buttons(0)));
  expect(new Set(shown.map(({ id }) => id)).size).toBe(7);
  expect(await look(buttons(0))).toEqual(shown.at(-1)!);
  // a clock in it goes on, and no further than time does
  const waits = (row: string): string => `◆ Waiting on answers for Which day? ${row} [stop]\n❓ Which day? (${row.trim()})\n1 (●) Monday`;
  const clock = await look(waits("     0.9s ⇣30"));
  expect(await look(waits("    2.4s ⇣1.2k"))).toEqual(clock);
  expect((await look(waits("  1m 30s ⇣1.2k"))).id).not.toBe(clock.id);
  // a dot blinks before what an agent does, but in a menu a star is what is chosen
  const same = async (one: string, other: string): Promise<boolean> => (await look(one)).id === (await look(other)).id;
  expect([await same("● Run the tests\n  ⎿  $ make", "  Run the tests\n  ⎿  $ make"), await same("• Working (2s • esc)\n1. Yes", "◦ Working (3s • esc)\n1. Yes"), await same("✢ Baking… (4s · ↓ 9 tokens)\n1. Yes", "✳ Baking… (5s · ↓ 21 tokens)\n1. Yes")]).toEqual([true, true, true]);
  expect([await same("* Delete all…\n· Cancel…", "· Delete all…\n* Cancel…"), await same("● Cart\n  Search", "  Cart\n● Search")]).toEqual([false, false]);
});
