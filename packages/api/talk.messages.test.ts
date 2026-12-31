import { expect, it, spyOn } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGENTS, whoRuns } from "../agents/index.ts";
import { Chats } from "./chats.ts";
import { type Counts, delivered } from "./counts.ts";
import { Questions } from "./questions.ts";
import { Receipts } from "./receipts.ts";
import type { Input, Runtime, State } from "./runtime.ts";
import { type Held, sameLine } from "./holds.ts";
import { Talk } from "./talk.ts";
import { Turns } from "./turns.ts";
import { NOBODY, pane, recorded } from "./talk.fixture.ts";

it("lets Claude read what waits while a command runs, and presses nothing where an answer is being written or somebody types", async () => {
  const home = process.env["CLAUDE_CONFIG_DIR"] = mkdtempSync(join(tmpdir(), "now-")), recorded = (name: string): string => readFileSync(join(import.meta.dir, `../agents/claude/recordings/2.1.357-queued-${name}.ansi`), "utf8").replace(/busy sleepy \d+/, "busy sleepy 20");
  try {
    mkdirSync(join(home, "projects/-none"), { recursive: true });
    const file = join(home, "projects/-none/a.jsonl"), put = (...lines: object[]): void => writeFileSync(file, lines.map((line, at) => `${JSON.stringify({ uuid: `${at}`, ...line })}\n`).join(""));
    const said = { type: "user", message: { content: "busy sleepy 20" } }, waits = { type: "queue-operation", operation: "enqueue", content: "and the tests too" }, runs = (id: string): object => ({ type: "assistant", message: { content: [{ type: "text", text: "I run it." }, { type: "tool_use", id, name: "Bash", input: { command: "make" } }] } });
    const over = recorded("runs").replace("Queued · ctrl+enter to send now", ""), KEYS = [{ key: "ctrl+x" }, { key: "ctrl+s" }];
    for (const [what, record, screens, result, pressed] of [
      ["a command", [said, runs("1"), waits], [recorded("runs"), recorded("runs"), over], "delivered", KEYS],
      ["nothing comes of it", [said, runs("1"), waits], [recorded("runs")], "unclear", KEYS],
      ["its answer is still written", [said, waits], [recorded("runs")], "delivered", []],
      ["it has read them", [said, runs("1"), waits, { ...waits, operation: "remove" }], [recorded("runs")], "delivered", []],
      ["it says nothing of it", [said, runs("1"), waits], [recorded("soon")], "failed", []],
      ["not only commands", [said, waits, runs("1"), { type: "assistant", message: { content: [{ type: "tool_use", id: "2", name: "Agent", input: {} }] } }], [recorded("runs")], "failed", []],
      ["a question", [said, runs("1"), waits], [readFileSync(join(import.meta.dir, "../agents/claude/recordings/2.1.357-ask-back-many.ansi"), "utf8")], "question", []],
      ["words in the line", [said, runs("1"), waits], [recorded("runs-draft")], "draft", []],
    ] as const) {
      put(...record);
      const { talk, typed } = pane("claude", (after) => screens[after] ?? screens.at(-1)!, () => ({ status: "working" }), () => Bun.stripANSI(screens[0]));
      const receipt = await talk.now("p", { request: crypto.randomUUID() });
      expect([what, "why" in receipt ? receipt.why : receipt.result, typed]).toEqual([what, result, [...pressed]]);
    }
    // on a slow PC the command ends while its screen is looked at, and an answer begins
    put(said, waits, runs("1"));
    let looks = 0;
    const slow = pane("claude", () => { if (looks++ === 0) put(said, waits, runs("1"), { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "1", content: "ok" }] } }); return recorded("runs"); }, () => ({ status: "working" }), () => Bun.stripANSI(recorded("runs")), { key: 0, look: 2_100 });
    expect([(await slow.talk.now("p", { request: crypto.randomUUID() })).result, slow.typed]).toEqual(["delivered", []]);
    // somebody begins to write in the terminal once its record was read
    put(said, runs("1"), waits);
    let read = false;
    const writes = pane("claude", () => recorded(read ? "runs-draft" : "runs"), () => ({ status: "working" }), () => { read = true; return Bun.stripANSI(recorded("runs")); });
    expect([await writes.talk.now("p", { request: crypto.randomUUID() }), writes.typed]).toEqual([expect.objectContaining({ why: "draft" }), []]);
    // who asked may not any more
    const { talk, typed } = pane("claude", () => recorded("runs"), () => ({ status: "working" }), () => Bun.stripANSI(recorded("runs")));
    expect([await talk.now("p", { request: crypto.randomUUID() }, AbortSignal.abort()), typed]).toEqual([expect.objectContaining({ why: "failed" }), []]);
    // a command that has just begun
    put(said, waits, runs("1"));
    looks = 0;
    const begun = pane("claude", (after) => after > 1 ? over : recorded(looks++ < 3 ? "soon" : "runs"), () => ({ status: "working" }), () => Bun.stripANSI(recorded("runs")));
    expect([(await begun.talk.now("p", { request: crypto.randomUUID() })).result, begun.typed]).toEqual(["delivered", KEYS]);
  } finally { rmSync(home, { recursive: true, force: true }); delete process.env["CLAUDE_CONFIG_DIR"]; }
}, 20_000);

it("tells an agent to go on only where it is not at work, whatever goes on in the background, and says what stands there meanwhile", async () => {
  const draft = await recorded("claude/recordings/2.1.354-input-draft.ansi"), line = (words: string): string => draft.replace("leftover 글", words);
  // its first line counts no seconds yet
  let turns = 0;
  const works = (words: string): string => line(words).replace("\n\x1b", `\n${"✢✳✶✻"[turns++ % 4]} Baking…\n\x1b`);
  for (const [status, background, draw, result, keys] of [["working", false, line, "refused", 0], ["working", true, line, "delivered", 2], ["unknown", false, line, "delivered", 2], ["unknown", false, works, "refused", 0]] as const) {
    const { talk, typed } = pane("claude", (after) => draw(after === 1 ? "Go on" : ""), (after) => ({ status: after > 1 ? "working" : status, background, mark: after > 1 ? "3" : "1" }));
    expect([status, (await talk.goOn("p", { request: crypto.randomUUID(), text: "Go on", files: [] })).result, typed.length]).toEqual([status, result, keys]);
  }
  // it set to work while its line was drawn, after the first look
  let looks = 0, drawn = 0;
  const { talk, typed } = pane("claude", () => drawn++ ? line("") : "", () => ({ status: looks++ ? "working" : "idle" }));
  expect([await talk.goOn("p", { request: crypto.randomUUID(), text: "Go on", files: [] }), typed]).toEqual([{ result: "refused", why: "working" }, []]);
}, 60_000);

it("sends what ends in the name of a skill or a file with the agent's list of those closed, and words that its screen showed before", async () => {
  const [idle, draft] = await Promise.all(["idle", "draft"].map((name) => recorded(`codex/recordings/0.179.0-input-${name}.ansi`)));
  for (const [words, goes] of [["Look with $review", "Look with $review "], ["$", "$ "], ["see @", "see @ "], ["It is $5 now", "It is $5 now"], ["?", "?"], ["do anything", "do anything"]] as const) {
    const { message, typed } = pane("codex", (after) => after === 1 ? draft!.replace("leftover 글", goes) : idle!, (after) => ({ mark: after > 1 ? "3" : "1" }));
    expect([await message(words), ...typed]).toEqual(["delivered", { text: goes }, { key: "enter" }]);
  }
  // somebody typed too, or made it a command for the shell
  for (const [words, stands] of [["do anything", "half do anything"], ["ls -la", "!"]] as const) {
    const screen = stands === "!" ? draft!.replace("›", "!").replace("leftover 글", words) : draft!.replace("leftover 글", stands), { message, typed } = pane("codex", (after) => after === 1 ? screen : idle!, (after) => ({ mark: after > 1 ? "3" : "1" }));
    expect([stands, await message(words), ...typed]).toEqual([stands, "unclear", { text: words }]);
  }
}, 20_000);

it("presses no Enter into a dialog that comes up while its conversation is looked up once more", async () => {
  const [idle, draft, dialog] = await Promise.all(["input-idle", "input-draft", "approve-30"].map((name) => recorded(`codex/recordings/0.179.0-${name}.ansi`)));
  // in the first of those looks, in the next, or in none
  for (const [comes, result] of [[Infinity, "delivered"], [1, "unclear"], [2, "unclear"]] as const) {
    let looks = 0;
    using _left = spyOn(Chats.prototype, "hasLeft").mockImplementation(async (_, __, said) => { if (said) looks++; return false; });
    const { message, typed } = pane("codex", (after) => after === 1 ? looks >= comes ? dialog! : draft!.replace("leftover 글", "Go on") : idle!, (after) => ({ mark: after > 1 ? "3" : "1" }));
    expect([comes, await message("Go on"), ...typed]).toEqual([comes, result, { text: "Go on" }, ...result === "unclear" ? [] : [{ key: "enter" as const }]]);
    expect(looks).toBe(Math.min(comes, 2));
  }
}, 60_000);

it("gives each agent a message that begins with the sign of its shell as words, wherever that stands, and nothing before any other", async () => {
  const words = async (agent: string, empty: string, draft: string, text: string): Promise<[result: string, typed: Input | undefined]> => {
    // the program draws what it was given, with what was put before it
    const { message, typed } = pane(agent, (after) => after === 1 ? draft.replace("leftover 글", (typed[0] as { text: string }).text.replaceAll("\n", "\n  ")) : empty, (after) => ({ mark: after > 1 ? "3" : "1" }));
    return [await message(text), typed[0]];
  };
  const draft = await recorded("claude/recordings/2.1.354-input-draft.ansi"), [idle, codex] = await Promise.all(["idle", "draft"].map((name) => recorded(`codex/recordings/0.179.0-input-${name}.ansi`)));
  for (const [agent, ...screens] of [["claude", draft.replace("leftover 글", ""), draft], ["codex", idle!, codex!]] as const) {
    for (const [text, typed] of [["!important: check the tests", " !important: check the tests"], ["  !!ls -la /shop", " !!ls -la /shop"], ["Look at this one:\n!ls", "Look at this one:\n!ls"]] as const) expect([agent, await words(agent, ...screens, text)]).toEqual([agent, ["delivered", { text: typed }]]);
  }
  // the first look may not know yet which agent that is
  let looks = 0;
  const late = pane("claude", (after) => after === 1 ? draft.replace("leftover 글", " !ls -la /shop") : draft.replace("leftover 글", ""), (after) => ({ ...looks++ === 0 && { agent: "newcomer" }, mark: after > 1 ? "3" : "1" }));
  expect([await late.message("!ls -la /shop"), late.typed[0]]).toEqual(["delivered", { text: " !ls -la /shop" }]);
  // herdr calls OmO "claude" while that asks Claude: what runs there decides, and not the name
  const called = pane("claude", (after) => after === 1 ? draft.replace("leftover 글", "!ls -la /shop") : draft.replace("leftover 글", ""), (after) => ({ mark: after > 1 ? "3" : "1" }), undefined, { key: 0, look: 0, runs: "/usr/bin/omo" });
  await called.message("!ls -la /shop");
  expect(called.typed[0]).toEqual({ text: "\u200b!ls -la /shop" });
  const claude = AGENTS.find(({ id }) => id === "claude")!, who = (...programs: string[][]): string | undefined => whoRuns(claude, programs)?.id;
  expect([who(["omo"], ["claude"]), who(["sh", "x.sh"], ["/opt/bin/omo"]), who(["claude", "--resume"], ["omo"]), who(["node", "--no-warnings", "/usr/lib/node_modules/@anthropic-ai/claude-code/cli.js"]), who(["C:\\bin\\claude.exe"]), who(["/home/sam/.local/share/claude/versions/2.1.358"]), who(["Claude", "42"]), who(["bash", "work.sh"], ["claude"]), who(["claude", "--", "--print it"]), who(["claude", "--", "--print"])]).toEqual(["omo", "omo", ...Array<string>(8).fill("claude")]);
  // the Claude that another program feeds tells nothing of who has the terminal
  expect(who(["bun", "/x/launcher.ts"], ["claude", "--output-format", "stream-json", "--input-format", "stream-json"])).toBeUndefined();
  // where no program can be seen nobody knows, and nothing is typed
  expect([who(), who(["sh"])]).toEqual([undefined, undefined]);
  const unseen = pane("claude", () => draft.replace("leftover 글", ""), undefined, undefined, { key: 0, look: 0, runs: "sh" });
  expect([await unseen.message("!ls"), unseen.typed]).toEqual(["refused", []]);
  // those with the sign that nobody sees cut the blank off, and OpenCode runs nothing that is put in at once
  expect(Object.fromEntries(AGENTS.map(({ id, shell }) => [id, shell]))).toEqual({ claude: " ", codex: " ", agy: " ", grok: " ", opencode: "", pi: "\u200b", omo: "\u200b", omp: "\u200b", hermes: "\u200b", copilot: "\u200b", cursor: undefined, devin: "", gjc: "\u200b", kimi: " ", muse: " ", gemini: "" });
  // of any other nobody knows whether it runs that: it is told so, and nothing is typed. Other words go
  for (const id of ["cursor", "newcomer"]) {
    const other = pane(id, () => ""), receipt = await other.talk.message("p", { request: crypto.randomUUID(), text: "\n !ls", files: [], conversation: null });
    expect([id, receipt, other.typed]).toMatchObject([id, { result: "refused", why: "command" }, []]);
    await other.message("ls!");
    expect(other.typed[0]).toEqual({ text: "ls!" });
  }
}, 60_000);

it("presses no Enter where the sign of the shell stands before what is folded, whatever the message begins with", async () => {
  const paste = await recorded("claude/recordings/2.1.354-input-paste.ansi");
  const lines = "cat > notes.txt <<'EOF'\n" + "a line\n".repeat(11) + "EOF", empty = paste.replace("[Pasted text #1 +12 lines]", ""), folded = paste.replace("❯\u00a0[P", "!\u00a0[P");
  for (const words of [`!${lines}`, lines, `${lines} if (![1].length)`]) {
    const { message, typed } = pane("claude", (after) => after === 1 ? folded : empty, (after) => ({ mark: after > 1 ? "3" : "1" }));
    expect([await message(words), typed.length]).toEqual(["unclear", 1]);
  }
}, 60_000);

it("takes the sign of the shell out of Codex' line too, where somebody lets it be cleared, however late that draws it", async () => {
  const [idle, draft] = await Promise.all(["idle", "draft"].map((name) => recorded(`codex/recordings/0.179.0-input-${name}.ansi`)));
  for (const late of [0, 200]) {
    let left = "! ls", seen = 0, drawn = idle!;
    const draw = (): void => { drawn = left[0] === "!" ? draft!.replace("›", "!").replace("leftover 글", left.slice(2)) : left ? draft!.replace("leftover 글", left) : idle!; };
    draw();
    const { message, typed } = pane("codex", () => {
      if (seen === typed.length) return drawn;
      for (const { key, text } of typed.slice(seen) as { key?: string; text?: string }[]) left = text ?? (key === "ctrl+u" && left[0] === "!" ? "!" : key === "backspace" && left === "!" ? "" : key === "enter" ? "" : left);
      seen = typed.length;
      if (late) setTimeout(draw, late); else draw();
      return drawn;
    }, () => ({ mark: typed.some((input) => "key" in input && input.key === "enter") ? "3" : "1" }));
    expect([late, await message("good morning", "! ls")]).toEqual([late, "delivered"]);
    expect(typed.slice(-3)).toEqual([{ key: "backspace" }, { text: "good morning" }, { key: "enter" }]);
  }
}, 60_000);

it("presses no Enter where a dialog came up in place of the line, also one that looks like a line with words in it", async () => {
  const idle = await recorded("codex/recordings/0.179.0-input-idle.ansi");
  const dialog = "\x1b[1m  Hooks need review\x1b[0m\n  1 hook is new or changed.\n\n› 1. Review hooks\n  2. Trust all and continue\n\n  enter confirm · esc skip";
  const { message, typed } = pane("codex", (after) => after === 0 ? idle : dialog);
  expect(await message("Fix the login")).toBe("unclear");
  expect(typed).toEqual([{ text: "Fix the login" }]);
}, 60_000);

it("sends a message of so many lines that nothing but them is on the screen, and calls it delivered though its turn is over at once", async () => {
  const idle = await recorded("codex/recordings/0.179.0-input-idle.ansi");
  const lines = Array.from({ length: 60 }, (_, at) => `line ${at + 1} of 60`);
  // and the terminal has no more of them stored
  const shown = (after: number): string => after === 1 ? `${lines.slice(-39).join("\n")}\n${"─".repeat(80)}` : idle, { message, typed } = pane("codex", shown, (after) => ({ mark: after > 1 ? "3" : "1" }), shown);
  expect(await message(lines.join("\n"))).toBe("delivered");
  expect(typed.at(-1)).toEqual({ key: "enter" });
}, 60_000);

it("gives a new agent its first message once, when its line has stood for a moment, and to whoever sends the same one what became of it", async () => {
  const draft = await recorded("claude/recordings/2.1.354-input-draft.ansi"), line = (words: string): string => draft.replace("leftover 글", words), begun = Date.now(), given = { request: crypto.randomUUID(), text: "Go on", files: [] };
  // what it draws first is gone again, as while it asks who is there
  const { talk, typed } = pane("claude", (after) => after === 1 ? line("Go on") : Date.now() - begun < 150 || Date.now() - begun > 700 ? line("") : "Loading", (after) => ({ status: after > 1 ? "working" : "idle", mark: `${after}` }), () => "");
  const over = new AbortController(), first = talk.first("p", given, over.signal), again = talk.message("p", { ...given, conversation: null });
  await Bun.sleep(600);
  expect(typed).toEqual([]);
  expect([(await first).result, (await again).result, typed]).toEqual(["delivered", "delivered", [{ text: "Go on" }, { key: "enter" }]]);
  // whose device may type no more
  over.abort();
  const late = pane("claude", () => line(""));
  expect([(await late.talk.first("p", { ...given, request: crypto.randomUUID() }, over.signal)).result, late.typed]).toEqual(["refused", []]);
  // nor while Ovis ends
  const ends = pane("claude", () => line("")), waits = ends.talk.first("p", { ...given, request: crypto.randomUUID() }, new AbortController().signal);
  ends.talk.end();
  expect([(await waits).result, ends.typed]).toEqual(["refused", []]);
  // a line that stands is there, however long the looks at it took
  let clock = 0;
  let looked = 0;
  const slow = pane("claude", (after) => { if (after === 0 && ++looked === 3) clock = 61_000; return line(after === 1 ? "Go on" : ""); }, (after) => ({ status: after > 1 ? "working" : "idle", mark: `${after}` }), () => ""), now = Date.now, time = spyOn(Date, "now").mockImplementation(() => now() + clock);
  try {
    expect((await slow.talk.first("p", { ...given, request: crypto.randomUUID() }, new AbortController().signal)).result).toBe("delivered");
    expect(clock).toBe(61_000);
  } finally { time.mockRestore(); }
}, 60_000);

it("gives work that is meant for one terminal to no other one that has its pane by now, and waits where nobody can see which it is", async () => {
  const draft = await recorded("claude/recordings/2.1.354-input-draft.ansi"), line = (words: string): string => draft.replace("leftover 글", words), terms = async (...seen: (string | null)[]) => {
    const { talk, typed } = pane("claude", (after) => line(after === 1 ? "Go on" : ""), (after) => ({ status: after > 1 ? "working" : "idle", mark: `${after}` }), () => "", { key: 0, look: 0, term: () => seen.length > 1 ? seen.shift()! : seen[0]! });
    const { result } = await talk.first("p", { request: crypto.randomUUID(), text: "Go on", files: [], agent: "claude", term: "one" }, new AbortController().signal);
    return [result, typed.length];
  };
  expect(await Promise.all([terms("one", "one", "two"), terms("one", null, "one")])).toEqual([["refused", 0], ["delivered", 2]]);
}, 60_000);

it("takes a command to one that is to be signed in, which the runtime calls blocked before the dialog of that comes up and while it is there", async () => {
  const draft = await recorded("claude/recordings/2.1.354-input-draft.ansi"), dialog = await recorded("claude/recordings/2.1.356-trust.txt"), line = (words: string): string => draft.replace("leftover 글", words);
  const { message, typed } = pane("claude", (after) => after === 0 ? line("") : after === 1 ? line("/login") : dialog, () => ({ status: "blocked", otherwise: "done" }));
  expect(await message("/login")).toBe("delivered");
  expect(typed).toEqual([{ text: "/login" }, { key: "enter" }]);
});

it("names a file as its agent takes it in by itself, or tells the path alone", async () => {
  const claude = await recorded("claude/recordings/2.1.354-input-draft.ansi"), codex = await recorded("codex/recordings/0.179.0-input-idle.ansi"), files = ["Image 1: /srv/shop/.ovis/0a1b2c3d-a.png", "Image 2: /srv/My Shop/.ovis/1a1b2c3d-b.png"];
  const typedInto = async (agent: string, line: (words: string) => string, files: string[]): Promise<Input[]> => {
    const { talk, typed } = pane(agent, (after) => { const [first] = typed; return line(after === 1 && first && "text" in first ? first.text! : ""); }, (after) => ({ status: after > 1 ? "working" : "idle", mark: `${after}` }));
    expect((await talk.message("p", { request: crypto.randomUUID(), text: "Look", files, conversation: null })).result).toBe("delivered");
    return typed;
  };
  const inClaude = (words: string): string => claude.replace("leftover 글", words), inCodex = (words: string): string => words ? codex.replace("Ask Codex to do anything", `\x1b[0m${words}`) : codex;
  // behind the quotes its list of files would stay open, and take the Enter
  expect(await typedInto("claude", inClaude, files)).toEqual([{ text: 'Look\nImage 1: @/srv/shop/.ovis/0a1b2c3d-a.png\nImage 2: @"/srv/My Shop/.ovis/1a1b2c3d-b.png" ' }, { key: "enter" }]);
  expect(await typedInto("claude", inClaude, ["/srv/shop/.ovis/0a1b2c3d-메모"])).toEqual([{ text: 'Look\n@"/srv/shop/.ovis/0a1b2c3d-메모" ' }, { key: "enter" }]);
  // another `@` ends a path for Oh My Pi, which then lists the folder before it, and what looks like the number of a line ends it in quotes too
  expect(await typedInto("claude", inClaude, ["/srv/packages/@acme/.ovis/0a1b2c3d-a.png"])).toEqual([{ text: 'Look\n@"/srv/packages/@acme/.ovis/0a1b2c3d-a.png" ' }, { key: "enter" }]);
  expect(await typedInto("claude", inClaude, ["/srv/C#L10/.ovis/0a1b2c3d-a.png"])).toEqual([{ text: "Look\n/srv/C#L10/.ovis/0a1b2c3d-a.png" }, { key: "enter" }]);
  expect(await typedInto("codex", inCodex, files)).toEqual([{ text: `Look\n${files.join("\n")}` }, { key: "enter" }]);
});

it("types nothing into an agent called blocked whose dialog is not drawn yet, and a message once that word is taken back", async () => {
  const draft = await recorded("claude/recordings/2.1.354-input-draft.ansi"), dialog = await recorded("claude/recordings/2.1.356-trust.txt"), line = (words: string): string => draft.replace("leftover 글", words);
  const drawn = Date.now() + 300, asks = pane("claude", () => Date.now() < drawn ? line("") : dialog, () => ({ status: "blocked" }));
  const over = Date.now() + 300, went = pane("claude", (after) => line(after === 1 ? "Go on" : ""), (after) => after === 0 && Date.now() < over ? { status: "blocked" } : { status: after > 1 ? "working" : "idle", mark: `${after}` });
  expect(await Promise.all([asks.message("Go on"), went.message("Go on")])).toEqual(["refused", "delivered"]);
  expect([asks.typed, went.typed]).toEqual([[], [{ text: "Go on" }, { key: "enter" }]]);
});

it("types nothing that still waits for its runtime as the access of who sent it ends, and says so", async () => {
  const [draft, asks, back] = await Promise.all(["2.1.354-input-draft.ansi", "2.1.357-ask-back-own.ansi", "2.1.357-ask-back-many.ansi"].map((name) => recorded(`claude/recordings/${name}`))) as [string, string, string];
  const line = (words: string): string => draft.replace("leftover 글", words), request = () => crypto.randomUUID();
  const ends = (screen: string, status: State["status"]) => { const over = new AbortController(), one = pane("claude", () => screen, () => ({ status }), undefined, { key: 0, look: 0, waits: () => { over.abort(new Error("no access")); } }); return { ...one, access: over.signal }; };
  const sends = ends(line(""), "idle"), picks = ends(asks, "blocked"), goesBack = ends(back, "blocked");
  // nor what it was to be told once its limit is over
  const goesOn = ends(line(""), "idle");
  expect([await goesOn.talk.goOn("p", { request: request(), text: "Go on", files: [] }, goesOn.access), goesOn.typed]).toEqual([{ result: "refused", why: "failed" }, []]);
  const results = [
    await sends.talk.message("p", { request: request(), text: "Go on", files: [], conversation: null }, sends.access),
    await picks.talk.answer("p", { request: request(), question: await picks.asked(), text: null, options: ["1"] }, picks.access),
    await goesBack.talk.answer("p", { request: request(), question: await goesBack.asked(), text: null, options: [], back: true }, goesBack.access),
  ];
  expect([results.map(({ result }) => result), sends.typed, picks.typed, goesBack.typed]).toEqual([["refused", "refused", "refused"], [], [], []]);
  // what another person said before is given back by a stop all the same
  const over = new AbortController(), first = request();
  let ending = false;
  const { talk } = pane("claude", (after) => after === 0 ? line("") : after === 1 ? line("The first one") : after === 2 ? `❯ The first one\n${line("")}` : line("The first one"),
    (after) => after < 2 ? { status: "idle", mark: "1" } : after === 2 ? { status: "working", mark: "2" } : { status: "idle", mark: "3" }, undefined, { key: 0, look: 0, waits: () => { if (ending) over.abort(new Error("no access")); } });
  expect((await talk.message("p", { request: first, text: "The first one", files: [], conversation: null })).result).toBe("delivered");
  ending = true;
  expect((await talk.message("p", { request: request(), text: "Not typed", files: [], conversation: null }, over.signal)).result).toBe("refused");
  expect(await talk.stop("p", { request: request() })).toMatchObject({ result: "delivered", back: [{ request: first, text: "The first one" }] });
  // and as they wrote it, whatever was put before it to make it words
  const bang = pane("claude", (after) => after === 0 ? line("") : after === 1 ? line(" !!say it") : after === 2 ? `❯  !!say it\n${line("")}` : line(" !!say it"), (after) => after < 2 ? { status: "idle", mark: "1" } : after === 2 ? { status: "working", mark: "2" } : { status: "idle", mark: "3" });
  expect((await bang.talk.message("p", { request: first, text: "   !!say it", files: [], conversation: null })).result).toBe("delivered");
  expect(await bang.talk.stop("p", { request: request() })).toMatchObject({ result: "delivered", back: [{ request: first, text: "   !!say it" }] });
}, 20_000);

it("counts what was done, once for a request that is made again, and not what was refused", async () => {
  const used: string[] = [], request = new Request("http://pc/v1/panes/p/stop"), counts = { used: (_, names) => { used.push(...names); } } as Partial<Counts> as Counts;
  const { talk } = pane("claude", () => "", (after) => ({ status: after ? "idle" : "working" })), again = crypto.randomUUID();
  const stop = () => talk.stop("p", { request: again }, undefined, delivered(counts, request, ["composer_stop"]));
  expect([await stop(), await stop()].map(({ result }) => result)).toEqual(["delivered", "delivered"]);
  // no line for messages is on this screen
  await talk.message("p", { request: crypto.randomUUID(), text: "hello", files: [], conversation: null }, undefined, delivered(counts, request, ["chat_send"]));
  expect(used).toEqual(["composer_stop"]);
}, 60_000);

// its stand-in for Claude Code is a script of a shell
it.skipIf(process.platform === "win32")("calls a change of the model done only by a line the program adds, and types none where somebody else's words or its own work stand", async () => {
  const folder = mkdtempSync(join(tmpdir(), "models-")), path = process.env["PATH"];
  const answer = { type: "control_response", response: { response: { models: [{ value: "sonnet", resolvedModel: "claude-sonnet-5-6", supportedEffortLevels: ["low", "high"] }] } } };
  writeFileSync(join(folder, "claude"), `#!/bin/sh\nread asked\necho '${JSON.stringify(answer)}'\n`, { mode: 0o755 });
  process.env["PATH"] = `${folder}:${path}`;
  try {
    const draft = await recorded("claude/recordings/2.1.354-input-draft.ansi"), line = (words: string): string => draft.replace("leftover 글", words), before = "❯ /model x\n  ⎿  Set model to Sonnet 5.6\n";
    let since = 0;
    // it says so half a second after Enter; that it did it once before is no answer
    const told = (after: number): string => { if (after < 2) return before; since ||= Date.now(); return Date.now() - since > 500 ? `${before}${before}` : before; };
    const { look, change, typed } = pane("claude", (after) => after === 1 ? line("/model claude-sonnet-5-6") : line(""), () => ({}), told);
    // another program runs there since somebody picked it
    expect(await change({ model: "claude-sonnet-5-6" })).toMatchObject({ result: "refused", why: "conversation" });
    await look();
    expect(await change({ model: "claude-sonnet-5-6" })).toMatchObject({ result: "delivered" });
    expect(Date.now() - since).toBeGreaterThan(500);
    expect(typed).toEqual([{ text: "/model claude-sonnet-5-6" }, { key: "enter" }]);
    for (const [screen, state, to, why] of [
      [draft, {}, { model: "claude-sonnet-5-6" }, "draft"], [line(""), { status: "working" }, { effort: "low" }, "working"], [line(""), {}, { model: "claude-opus-5-6" }, "failed"], [line(""), {}, { effort: "max" }, "failed"],
    ] as const) {
      const { look, change, typed } = pane("claude", () => screen, () => state, () => before);
      await look();
      expect(await change(to)).toMatchObject({ result: "refused", why });
      expect(typed).toEqual([]);
    }
    // no Enter where somebody typed too, where it began to work, or where another program came
    await Promise.all(([["half a thou/model claude-sonnet-5-6", {}], ["/model claude-sonnet-5-6", { status: "working" }], ["/model claude-sonnet-5-6", { agent: "codex" }]] as const).map(async ([stands, state]) => {
      const { look, change, typed } = pane("claude", (after) => line(after ? stands : ""), (after) => after ? state : {}, () => before);
      await look();
      expect(await change({ model: "claude-sonnet-5-6" })).toMatchObject({ result: "unclear" });
      expect(typed).toEqual([{ text: "/model claude-sonnet-5-6" }]);
    }));
    // nor into a dialog that comes up as its conversation is looked up once more
    const dialog = await recorded("claude/recordings/2.1.356-approve-bash.txt");
    for (const comes of [1, 2]) {
      let looks = 0;
      using _left = spyOn(Chats.prototype, "hasLeft").mockImplementation(async (_, __, said) => { if (said) looks++; return false; });
      const asks = pane("claude", (after) => looks >= comes ? dialog : line(after ? "/model claude-sonnet-5-6" : ""), () => ({}), () => before);
      await asks.look();
      expect([comes, await asks.change({ model: "claude-sonnet-5-6" }), looks, asks.typed]).toMatchObject([comes, { result: "unclear" }, comes, [{ text: "/model claude-sonnet-5-6" }]]);
    }
    // what a stop gave back gives way to it, unless somebody goes on with that as the records are read
    for (const more of ["", " and more"]) {
      const stop = crypto.randomUUID(), to = { model: "claude-sonnet-5-6", stop };
      let words = "", enters = 0, seen = 0, isRead = false;
      using _left = spyOn(Chats.prototype, "hasLeft").mockImplementation(async () => { if (isRead) [words, isRead] = [words + more, false]; return false; });
      const { talk, look, change, typed } = pane("claude", () => {
        for (const input of typed.slice(seen)) { const key = "key" in input ? input.key : ""; if (/enter|esc/.test(key)) enters++; words = "text" in input ? words + input.text : key === "esc" ? "The first one" : ""; }
        seen = typed.length;
        return `${enters ? "❯ The first one\n" : ""}${line(words)}`;
      }, () => ({ status: enters === 1 ? "working" : "idle", mark: String(1 + enters) }), () => enters > 2 ? before + before : before);
      expect((await talk.message("p", { request: crypto.randomUUID(), text: "The first one", files: [], conversation: null })).result).toBe("delivered");
      expect(await talk.stop("p", { request: stop })).toMatchObject({ result: "delivered", back: [{ text: "The first one" }] });
      const went = typed.length;
      await look();
      isRead = true;
      expect([more, await change(to), typed.length > went, words]).toMatchObject(more ? [more, { result: "refused", why: "draft" }, false, "The first one and more"] : [more, { result: "delivered" }, true, ""]);
    }
  } finally { process.env["PATH"] = path; rmSync(folder, { recursive: true }); }
}, 20_000);

it("types a message without what no terminal hands on, and knows it by the rest: a log with its colours", async () => {
  const draft = await recorded("claude/recordings/2.1.354-input-draft.ansi"), line = (words: string): string => draft.replace("leftover 글", words), text = "[31mred[0m alert";
  // at work already, so that no turn begins with it
  const { message, typed } = pane("claude", (after) => after === 1 ? line(text) : (after > 1 ? `❯ ${text}\n` : "") + line(""), () => ({ status: "working" }));
  expect([await message("\x1b[31mred\x1b[0m alert\x07"), ...typed]).toEqual(["delivered", { text }, { key: "enter" }]);
});

it("knows a message again that the agent draws without its signs, or shows the first line of while it waits", async () => {
  const [claude, pi, codex] = await Promise.all(["claude/recordings/2.1.354-input-draft.ansi", "pi/recordings/1.4.0-draft.ansi", "codex/recordings/0.179.0-input-idle.ansi"].map(recorded));
  const sends = async (agent: string, line: (words: string) => string, text: string, drawn: string): Promise<string> => {
    const { message } = pane(agent, (after) => after === 1 ? line(text) : (after > 1 ? drawn : "") + line(""), () => ({ status: "working" }));
    return await message(text);
  };
  const inClaude = (words: string): string => claude!.replace("leftover 글", words), inPi = (words: string): string => pi!.replace("leftover draft", words);
  // at work already, so that no turn begins with it
  expect(await sends("claude", inClaude, "Use `add` and **not** `sum`", "❯ Use add and not sum\n")).toBe("delivered");
  expect(await sends("claude", inClaude, "# Then\n- [this](https://example.com)\n```ts\nadd(1)\n```", "❯ Then\n  • this (https://example.com)\n  add(1)\n")).toBe("delivered");
  expect(await sends("pi", inPi, "Look here\nand there", " Follow-up: Look here\n ↳ Alt+Up to edit all queued messages\n")).toBe("delivered");
  // Pi's line shows its last rows only, and Codex the first three of what waits, as they were typed
  const list = `Fix these files:\n${["a", "b", "c", "d"].map((name) => `- src/server/${name}.ts`).join("\n")}`, code = `왜 안 돼?\n\`\`\`js\n${"  use((x) => {\n".repeat(6)}\`\`\``;
  expect(await sends("pi", (words) => inPi(words.split("\n").slice(-7).join("\n")).replace(/─{14}(?=.*\n {2}use)/, "─── ↑ 2 more ─"), code, ` Follow-up: 왜 안 돼?\n ↳ Alt+Up to edit all queued messages\n`)).toBe("delivered");
  expect(await sends("codex", (words) => words ? codex!.replace("Ask Codex to do anything", `\x1b[0m${words}`) : codex!, list, `  ↳ ${list.split("\n").slice(0, 3).join("\n    ")}\n    …\n`)).toBe("delivered");
  // what is gone from the line and nowhere else is not known to be taken
  expect(await sends("claude", inClaude, "Use `add`", "")).toBe("unclear");
}, 20_000);

it("keeps what was sent and stops an agent even when the runtime reports working late or the screen redraws mid-stop", async () => {
  const draft = await recorded("claude/recordings/2.1.354-input-draft.ansi"), box = (words: string): string => draft.replace("leftover 글", words);
  // 1. Two messages sent before the runtime reports working: the first must not be dropped from #said
  {
    const { talk, typed } = pane("claude", (after) => after === 0 ? box("") : after === 1 ? box("The first one") : after === 2 ? `❯ The first one\n${box("")}` : after === 3 ? `❯ The first one\n${box("The second one")}` : after === 4 ? `❯ The first one\n❯ The second one\n${box("")}` : box("The first one\nThe second one"),
      (after) => after < 4 ? { status: "idle", mark: "1" } : after === 4 ? { status: "working", mark: "2" } : { status: "idle", mark: "3" });
    const r1 = crypto.randomUUID(), r2 = crypto.randomUUID();
    expect((await talk.message("p", { request: r1, text: "The first one", files: [], conversation: null })).result).toBe("delivered");
    expect((await talk.message("p", { request: r2, text: "The second one", files: [], conversation: null })).result).toBe("delivered");
    expect(await talk.stop("p", { request: crypto.randomUUID() })).toMatchObject({ result: "delivered", back: [{ request: r1, text: "The first one" }, { request: r2, text: "The second one" }] });
    expect(typed.at(-1)).toEqual({ key: "esc" });
  }
  // 2. Stop pressed right after a message is delivered, while the runtime still reports the pre-message idle mark for 150 ms
  {
    let entered = 0;
    const { talk, typed } = pane("claude", (after) => after === 0 ? box("") : after === 1 ? box("Another one") : after === 2 ? `❯ Another one\n${box("")}` : box("Another one"),
      (after) => {
        if (after < 2) return { status: "idle", mark: "1" };
        if (after === 2) { entered ||= Date.now(); return Date.now() - entered < 150 ? { status: "idle", mark: "1" } : { status: "working", mark: "2" }; }
        return { status: "idle", mark: "3" };
      });
    const r = crypto.randomUUID();
    expect((await talk.message("p", { request: r, text: "Another one", files: [], conversation: null })).result).toBe("delivered");
    expect(await talk.stop("p", { request: crypto.randomUUID() })).toMatchObject({ result: "delivered", back: [{ request: r, text: "Another one" }] });
    expect(typed.at(-1)).toEqual({ key: "esc" });
  }
  // 3. First look of stop() catches a redraw frame without the input box, then the empty box returns
  {
    let redraw = false;
    const { talk } = pane("claude", (after) => after === 0 ? box("") : after === 1 ? box("Mid redraw") : after === 2 ? (redraw ? (redraw = false, "") : `❯ Mid redraw\n${box("")}`) : box("Mid redraw"),
      (after) => after < 2 ? { status: "working", mark: "1" } : after === 2 ? { status: "working", mark: "2" } : { status: "idle", mark: "3" });
    const r = crypto.randomUUID();
    expect((await talk.message("p", { request: r, text: "Mid redraw", files: [], conversation: null })).result).toBe("delivered");
    // trigger a single blank redraw right when stop() begins looking
    redraw = true;
    expect(await talk.stop("p", { request: crypto.randomUUID() })).toMatchObject({ result: "delivered", back: [{ request: r, text: "Mid redraw" }] });
  }
  // 4. Turn already completed with a newer resting mark: stop() does not wait and presses no key
  {
    const { talk, typed } = pane("claude", (after) => after === 0 ? box("") : after === 1 ? box("Done fast") : `❯ Done fast\n${box("")}`,
      (after) => after < 2 ? { status: "idle", mark: "1" } : { status: "idle", mark: "3" });
    expect((await talk.message("p", { request: crypto.randomUUID(), text: "Done fast", files: [], conversation: null })).result).toBe("delivered");
    const start = Date.now();
    expect(await talk.stop("p", { request: crypto.randomUUID() })).toMatchObject({ result: "delivered" });
    expect(Date.now() - start).toBeLessThan(500);
    expect(typed.at(-1)).toEqual({ key: "enter" });
  }
}, 20_000);

it("gives back slash commands put back into the line on Stop without delaying resting commands", async () => {
  const draft = await recorded("claude/recordings/2.1.354-input-draft.ansi"), box = (words: string): string => draft.replace("leftover 글", words);
  // 1. Standalone slash command that starts working and is put back into the line on Stop
  {
    const { talk } = pane("claude", (after) => after === 0 ? box("") : after === 1 ? box("/review checkout") : after === 2 ? `❯ /review checkout\n${box("")}` : box("/review checkout"),
      (after) => after < 2 ? { status: "idle", mark: "1" } : after === 2 ? { status: "working", mark: "2" } : { status: "idle", mark: "3" });
    const r = crypto.randomUUID();
    expect((await talk.message("p", { request: r, text: "/review checkout", files: [], conversation: null })).result).toBe("delivered");
    expect(await talk.stop("p", { request: crypto.randomUUID() })).toMatchObject({ result: "delivered", back: [{ request: r, text: "/review checkout" }] });
  }
  // 2. Normal message followed by a queued slash command: Stop returns both
  {
    const { talk } = pane("claude", (after) => after === 0 ? box("") : after === 1 ? box("Check tests") : after === 2 ? `❯ Check tests\n${box("")}` : after === 3 ? `❯ Check tests\n${box("/review checkout")}` : after === 4 ? `❯ Check tests\n❯ /review checkout\n${box("")}` : box("Check tests\n/review checkout"),
      (after) => after < 2 ? { status: "idle", mark: "1" } : after < 5 ? { status: "working", mark: "2" } : { status: "idle", mark: "3" });
    const r1 = crypto.randomUUID(), r2 = crypto.randomUUID();
    expect((await talk.message("p", { request: r1, text: "Check tests", files: [], conversation: null })).result).toBe("delivered");
    expect((await talk.message("p", { request: r2, text: "/review checkout", files: [], conversation: null })).result).toBe("delivered");
    expect(await talk.stop("p", { request: crypto.randomUUID() })).toMatchObject({ result: "delivered", back: [{ request: r1, text: "Check tests" }, { request: r2, text: "/review checkout" }] });
  }
  // 3. Quick resting command whose mark does not change: Stop does not wait for working
  {
    const { talk, typed } = pane("claude", (after) => after === 0 ? box("") : after === 1 ? box("/cost") : box(""),
      () => ({ status: "idle", mark: "1" }));
    expect((await talk.message("p", { request: crypto.randomUUID(), text: "/cost", files: [], conversation: null })).result).toBe("delivered");
    const start = Date.now();
    expect(await talk.stop("p", { request: crypto.randomUUID() })).toMatchObject({ result: "delivered" });
    expect(Date.now() - start).toBeLessThan(500);
    expect(typed.at(-1)).toEqual({ key: "enter" });
  }
  // 4. A message that the runtime never heard to begin a turn, and a command after it: every Stop waits only for what is left of the three seconds since that message
  {
    const { talk, typed } = pane("claude", (after) => after === 0 ? box("") : after === 1 ? box("Look again") : after === 2 ? `❯ Look again\n${box("")}` : after === 3 ? `❯ Look again\n${box("/cost")}` : `❯ Look again\n${box("")}`,
      () => ({ status: "idle", mark: "1" }));
    expect((await talk.message("p", { request: crypto.randomUUID(), text: "Look again", files: [], conversation: null })).result).toBe("delivered");
    const sent = Date.now();
    expect((await talk.message("p", { request: crypto.randomUUID(), text: "/cost", files: [], conversation: null })).result).toBe("delivered");
    await Bun.sleep(sent + 2_000 - Date.now());
    expect(await talk.stop("p", { request: crypto.randomUUID() })).toMatchObject({ result: "delivered" });
    expect(Date.now() - sent).toBeLessThan(3_500);
    const again = Date.now();
    expect(await talk.stop("p", { request: crypto.randomUUID() })).toMatchObject({ result: "delivered" });
    expect(Date.now() - again).toBeLessThan(500);
    expect(typed.at(-1)).toEqual({ key: "enter" });
  }
}, 20_000);

it("knows a line again that another width only wraps otherwise, and takes no other blanks in it for the same", () => {
  const at = (columns: number, text: string): Held => ({ columns, text });
  const wide = at(100, "Rename my file.txt to /shop/reports/2026/december.txt\n  and tell me");
  // the program breaks a line where the next word has no room, and a long word where the row is full
  for (const same of [wide, at(24, "Rename my file.txt to\n  /shop/reports/2026/dec\n  ember.txt\n  and tell me"), at(30, "Rename my file.txt to\n  /shop/reports/2026/december\n  .txt\n  and tell me")]) expect([same.text, sameLine(wide, same), sameLine(same, wide)]).toEqual([same.text, true, true]);
  for (const other of [
    at(100, "Rename myfile.txt to /shop/reports/2026/december.txt\n  and tell me"), at(100, "Rename my  file.txt to /shop/reports/2026/december.txt\n  and tell me"), at(100, "Rename my file.txt to /shop/reports/2026/december.txt and tell me"),
    // also where its width is another one: no row was full there
    at(24, "Rename myfile.txt to\n  /shop/reports/2026/dec\n  ember.txt\n  and tell me"), at(90, "Rename my file.txt to /shop/reports/2026/december.txt and tell me"), at(90, "Rename my file.txt to /shop/reports/2026/december.txt\n\n  and tell me"), at(90, "Rename my file.txt to /shop/reports/2026/december.txt\n  and tell us"),
    // a line that somebody began further in, or not any more
    at(90, "Rename my file.txt to /shop/reports/2026/december.txt\nand tell me"), at(90, "Rename my file.txt to /shop/reports/2026/december.txt\n    and tell me"),
  ]) expect([other.text, sameLine(wide, other), sameLine(other, wide)]).toEqual([other.text, false, false]);
  // a blank that was taken out just where the line was wrapped
  const narrow = at(24, "Rename the old my\n  file.txt now");
  expect(["Rename the old my file.txt now", "Rename the old myfile.txt now", "Rename the old my  file.txt now"].map((text) => [sameLine(narrow, at(100, text)), sameLine(at(100, text), narrow)])).toEqual([[true, true], [false, false], [false, false]]);
});

it("asks before it clears what a stop put back where somebody changed only blanks of it, and not where it only wraps otherwise", async () => {
  const draft = await recorded("claude/recordings/2.1.354-input-draft.ansi"), wide = 120, words = "Rename my file.txt to its new name", now = "Rename myfile.txt to its new name", wrapped = "Rename my file.txt\n  to its new name";
  const box = (line: string, columns = wide): string => draft.replace("leftover 글", line).replace(/─{8,}/g, "─".repeat(columns));
  for (const [line, columns, over, result, asked] of [
    [now, wide, undefined, "refused", now], ["Rename myfile.txt to\n  its new name", 24, undefined, "refused", now], [words, wide, undefined, "delivered", undefined], [wrapped, 24, undefined, "delivered", undefined],
    // whoever said yes saw other words
    [now, wide, words, "refused", now], [now, wide, now, "delivered", undefined], [wrapped, 24, words, "delivered", undefined],
  ] as const) {
    let left = "", cleared = false;
    const { talk, typed } = pane("claude", (after) => {
      if (after < 4) return after === 1 ? box(words) : after === 3 ? box(left || words, left ? columns : wide) : box("");
      if (typed.slice(3).some((input) => "key" in input && input.key === "ctrl+u")) cleared = true;
      const last = typed.at(-1)!;
      return "text" in last ? box(last.text) : "key" in last && last.key === "enter" ? `❯ And this\n${box("")}` : box(cleared ? "" : left, columns);
    }, (after) => after < 2 ? { status: "idle", mark: "1" } : after === 2 ? { status: "working", mark: "2" } : { status: "idle", mark: typed.slice(3).some((input) => "key" in input && input.key === "enter") ? "4" : "3" });
    const stop = crypto.randomUUID(), said = { files: [], conversation: null };
    expect((await talk.message("p", { request: crypto.randomUUID(), text: words, ...said })).result).toBe("delivered");
    expect(await talk.stop("p", { request: stop })).toMatchObject({ result: "delivered", back: [{ text: words }] });
    left = line;
    const receipt = await talk.message("p", { request: crypto.randomUUID(), text: "And this", ...said, ...over === undefined ? { stop } : { over } });
    expect([line, columns, over, receipt.result, "draft" in receipt ? receipt.draft : undefined]).toEqual([line, columns, over, result, asked]);
    // what is asked about stands there still
    expect(typed.length > 3).toBe(result === "delivered");
  }
}, 20_000);

it("clears a line for whoever said yes to it as it stood when they were asked, and asks again where a blank was typed since", async () => {
  const draft = await recorded("claude/recordings/2.1.354-input-draft.ansi"), long = "/shop/reports/2026/december.txt", cut = "Look at\n  /shop/reports/2026/dec\n  ember.txt";
  const box = (line: string, columns = 120): string => draft.replace("leftover 글", line).replace(/─{8,}/g, "─".repeat(columns));
  for (const [first, then, asked] of [
    [box("alpha beta"), box("alpha beta"), ["alpha beta"]], [box("alpha beta"), box("alpha  beta"), ["alpha beta", "alpha beta"]], [box("alpha beta"), box("alpha\n  beta"), ["alpha beta", "alpha beta"]],
    // another width wraps it otherwise: nobody is asked twice for that
    [box(`Look at ${long}`), box(cut, 24), [`Look at ${long}`]], [box(cut, 24), box(`Look at ${long}`), ["Look at /shop/reports/2026/dec ember.txt"]],
  ] as const) {
    let left: string = first;
    const { talk, typed } = pane("claude", () => {
      const last = typed.at(-1);
      return !last ? left : "text" in last ? box(last.text) : "key" in last && last.key === "enter" ? `❯ And this\n${box("")}` : box("");
    }, () => ({ mark: typed.some((input) => "key" in input && input.key === "enter") ? "2" : "1" }));
    const drafts: (string | undefined)[] = [];
    let over: string | undefined;
    for (let tries = 0; tries < 4; tries++) {
      const receipt = await talk.message("p", { request: crypto.randomUUID(), text: "And this", files: [], conversation: null, over });
      if (receipt.result !== "refused") { expect(receipt.result).toBe("delivered"); break; }
      expect(typed).toEqual([]);
      drafts.push(over = "draft" in receipt ? receipt.draft : undefined);
      left = then;
    }
    expect([then, drafts]).toEqual([then, [...asked]]);
    expect(typed.at(-1)).toEqual({ key: "enter" });
  }
}, 20_000);

it("types no message into a pane that has its id from another run than the one it was written in", async () => {
  const typed: Input[] = [], runtime = { kind: "herdr", state: async () => null, type: async (_: string, input: Input) => { typed.push(input); } } as unknown as Runtime, chats = new Chats(runtime), looked: string[] = [];
  const questions = new Questions(runtime, chats);
  spyOn(questions, "look").mockImplementation(async (pane) => { looked.push(pane); return null; });
  let now: string | undefined = "second";
  const talk = new Talk(runtime, questions, chats, new Receipts(null), new Turns(), () => {}, () => now);
  const says = async (run?: string): Promise<unknown> => { looked.length = 0; const { result, ...more } = await talk.message("p", { request: crypto.randomUUID(), text: "Go on", files: [], conversation: null, run }); return [result, "why" in more && more.why, looked.length > 0]; };
  expect(await says("first")).toEqual(["refused", "conversation", false]);
  // of the same run, and from a page that says none, also where nobody knows which one it is, the pane is looked at as ever
  for (const [run, is] of [["second", "second"], [undefined, "second"], [undefined, undefined]]) { now = is; expect([run, is, await says(run)]).toEqual([run, is, ["refused", "no_agent", true]]); }
  expect(typed).toEqual([]);
});

it("types nothing more once the runtime is started anew while a message goes in", async () => {
  const [idle, draft] = await Promise.all(["idle", "draft"].map((name) => recorded(`codex/recordings/0.179.0-input-${name}.ansi`)));
  const line = (words: string): string => words ? draft!.replace("leftover 글", words) : idle!;
  // before which look or key it begins anew, and what was typed by then
  const walk = async (when: (typed: readonly Input[], looks: number) => boolean, over?: string): Promise<[unknown, Input[]]> => {
    const typed: Input[] = [];
    let looks = 0, words = over ?? "", run = "first";
    const turn = (): void => { if (when(typed, looks)) run = "second"; };
    const runtime = { kind: "herdr", screen: async () => { looks += 1; turn(); return line(words); }, running: async () => { throw new Error("Nobody asks for this"); }, state: async () => ({ agent: "codex", status: "idle", mark: "1", since: null }), type: async (_: string, input: Input, _access: unknown, still?: () => void) => { still?.(); typed.push(input); words = "text" in input ? input.text : "key" in input && input.key.startsWith("ctrl") ? "" : words; turn(); } } as unknown as Runtime;
    const chats = new Chats(runtime), talk = new Talk(runtime, new Questions(runtime, chats), chats, new Receipts(null), new Turns(), () => {}, () => run);
    const { result, ...more } = await talk.message("p", { request: crypto.randomUUID(), text: "Go on", files: [], run: "first", over });
    return [[result, "why" in more && more.why], typed];
  };
  // as it was looked at
  expect(await walk((_, looks) => looks > 0)).toEqual([["refused", "conversation"], []]);
  // between two keys that take somebody's words out of the line
  expect(await walk((typed) => typed.length > 0, "their words")).toEqual([["refused", "conversation"], [{ key: "ctrl+u" }]]);
  // between the words and Enter: nobody knows what became of them
  expect(await walk((typed) => typed.some((one) => "text" in one))).toEqual([["unclear", false], [{ text: "Go on" }]]);
});

it("gives the first message of a new agent to none that has its pane's id after the runtime was started anew", async () => {
  const [idle, draft] = await Promise.all(["idle", "draft"].map((name) => recorded(`codex/recordings/0.179.0-input-${name}.ansi`)));
  const walk = async (anewAt: number, meant?: string): Promise<[unknown, Input[]]> => {
    const typed: Input[] = [];
    let looks = 0, words = "", run = "first";
    const runtime = { kind: "herdr", screen: async () => { looks += 1; if (looks === anewAt) run = "second"; return words ? draft!.replace("leftover 글", words) : idle!; }, history: async () => "", running: async () => ({ folder: "/none", processes: [{ pid: NOBODY, argv: ["codex"] }], session: null }), state: async () => ({ agent: "codex", status: typed.length > 1 ? "working" : "idle", mark: String(typed.length), since: null }), type: async (_: string, input: Input, _access: unknown, still?: () => void) => { still?.(); typed.push(input); words = "text" in input ? input.text : ""; } } as unknown as Runtime;
    const chats = new Chats(runtime), talk = new Talk(runtime, new Questions(runtime, chats), chats, new Receipts(null), new Turns(), () => {}, () => run);
    const { result, ...more } = await talk.first("p", { request: crypto.randomUUID(), text: "Go on", files: [], run: meant }, new AbortController().signal);
    return [[result, "why" in more && more.why], typed];
  };
  // work that waited while its agent asked something first is held to the run that it was handed on in
  expect(await walk(Infinity, "the one before")).toEqual([["refused", "conversation"], []]);
  // at the first look for its line, and at the last one before it is typed
  for (const anewAt of [1, 5]) expect([anewAt, await walk(anewAt)]).toEqual([anewAt, [["refused", "conversation"], []]]);
  expect(await walk(Infinity)).toEqual([["delivered", false], [{ text: "Go on" }, { key: "enter" }]]);
}, 20_000);

it("has a message wait while nobody knows which run of the runtime is there, and gives it to none that began anew", async () => {
  const [idle, draft] = await Promise.all(["idle", "draft"].map((name) => recorded(`codex/recordings/0.179.0-input-${name}.ansi`)));
  /** The runtime has ended as the message comes; `comes` is there at the third look for it, or before what is typed goes in. */
  const walk = async (comes: string | undefined, endsAt = 0): Promise<[unknown, Input[]]> => {
    const typed: Input[] = [];
    let words = "", asked = 0, now: string | undefined = endsAt ? "first" : undefined, looks = 0;
    const runtime = { kind: "herdr", screen: async () => { looks += 1; if (looks === endsAt) now = undefined; return words ? draft!.replace("leftover 글", words) : idle!; }, running: async () => { throw new Error("Nobody asks for this"); }, state: async () => ({ agent: "codex", status: typed.length > 1 ? "working" : "idle", mark: String(typed.length), since: null }), type: async (_: string, input: Input, _access: unknown, still?: () => void) => { still?.(); typed.push(input); words = "text" in input ? input.text : ""; } } as unknown as Runtime;
    const talk = new Talk(runtime, new Questions(runtime, new Chats(runtime)), new Chats(runtime), new Receipts(null), new Turns(), () => {}, () => { if (!endsAt && ++asked === 3) now = comes; return now; });
    const { result, ...more } = await talk.message("p", { request: crypto.randomUUID(), text: "Go on", files: [], run: "first" });
    return [[result, "why" in more && more.why], typed];
  };
  // ended, a message waits, and other agents have the numbers of the panes by then
  expect(await walk("second")).toEqual([["refused", "conversation"], []]);
  // the same one is known again
  expect(await walk("first")).toEqual([["delivered", false], [{ text: "Go on" }, { key: "enter" }]]);
  // it ends after the pane was looked at, and nobody knows yet what comes
  expect(await walk(undefined, 1)).toEqual([["refused", "failed"], []]);
  // and one that never comes back
  const { now } = Date, began = now();
  let ahead = 0;
  const time = spyOn(Date, "now").mockImplementation(() => { ahead += 6_000; return began + ahead; });
  try { expect(await walk(undefined)).toEqual([["refused", "failed"], []]); } finally { time.mockRestore(); }
});

it("submits an AGY paste in the same empty prompt below a stopped job", async () => {
  const rule = "─".repeat(80), text = "Check the latest reply";
  const screen = (draft: string) => [
    rule, ">", "[1]+  Stopped    agy", "$ agy --resume example", "    ▄▀▀▄   Antigravity CLI 1.6.5",
    "─".repeat(60), "> Earlier message", "", "  Earlier answer", rule, draft ? "> " + draft : ">", rule,
    (draft ? "" : "? for shortcuts").padEnd(60) + "Gemini Neon · medium",
  ].join("\n");
  const { message, typed } = pane("agy", n => screen(n === 1 ? text : ""), n => ({ mark: n > 1 ? "2" : "1" }));
  expect(await message(text)).toBe("delivered");
  expect(typed).toEqual([{ text }, { key: "enter" }]);
}, 60_000);

it("does not take an AGY footer for a paste when focus moves to the task tray", async () => {
  const rule = "─".repeat(80), idle = [rule, ">", rule, "  ● task", rule, "? for shortcuts           Gemini Neon · medium"].join("\n");
  const focused = idle.replace("\n>\n", "\n> medium\n").replace("  ● task", "> ● task");
  const { message, typed } = pane("agy", n => n ? focused : idle);
  expect(await message("medium")).toBe("unclear");
  expect(typed).toEqual([{ text: "medium" }]);
}, 60_000);

it("keeps the end-of-screen check when a long AGY paste covers the prompt", async () => {
  const rule = "─".repeat(40), idle = [rule, ">", rule, "? for shortcuts"].join("\n");
  const text = "Long line of words ".repeat(24) + "visible end of the message";
  const shown = (n: number) => n === 1 ? text.slice(-120) : idle, { message, typed } = pane("agy", shown, n => ({ mark: n > 1 ? "2" : "1" }), shown);
  expect(await message(text)).toBe("delivered");
  expect(typed).toEqual([{ text }, { key: "enter" }]);
});

it("submits a multiline AGY paste containing a separator below a stopped prompt exactly once", async () => {
  const rule = "─".repeat(80), bar = "─".repeat(12), text = ["Check", bar, "Done"].join("\n");
  const screen = (filled: boolean) => [
    rule, ">", "Stopped", rule, ...(filled ? ["> Check", "  " + bar, "  Done"] : [">"]), rule,
    (filled ? "" : "? for shortcuts").padEnd(60) + "Gemini Neon · medium",
  ].join("\n");
  const { message, typed } = pane("agy", n => screen(n === 1), n => ({ mark: n > 1 ? "2" : "1" }));
  expect(await message(text)).toBe("delivered");
  expect(typed).toEqual([{ text }, { key: "enter" }]);
});
