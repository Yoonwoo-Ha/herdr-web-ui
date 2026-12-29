import { expect, it, setSystemTime, spyOn } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGENTS, agentOf, whoRuns } from "../agents/index.ts";
import type { Answer } from "../wire/v1.ts";
import { Chats } from "./chats.ts";
import { type Counts, delivered } from "./counts.ts";
import { Questions } from "./questions.ts";
import { Receipts } from "./receipts.ts";
import type { Input, Runtime, State } from "./runtime.ts";
import { type Held, madeOf, sameLine, Talk } from "./talk.ts";
import { Turns } from "./turns.ts";

/** A pane whose agent shows and is, after so many keys and pastes, what these say; `typed` keeps them. */
/** No process has it: what one was given would tell where its records are. */
const NOBODY = 2 ** 30;
function pane(agent: string, screen: (typed: number) => string, state: (typed: number) => Partial<State> = () => ({}), history?: (typed: number) => string, takes: { key: number; look: number; /** A runtime that has other calls before this one. */ waits?: () => void; /** The program in front, where the runtime calls the pane by another one's name. */ runs?: string; /** The terminal in the pane at each reading, null where nobody can see it. */ term?: () => string | null } = { key: 0, look: 0 }) {
  const typed: Input[] = [], written: string[] = [];
  const none = (): never => { throw new Error("Nobody asks for this"); };
  const runtime: Runtime = {
    kind: "herdr", read: takes.term ? async () => { const term = takes.term!(); if (term === null) throw new Error("herdr is not there"); return { panes: [{ id: "p", term }] } as unknown as Awaited<ReturnType<Runtime["read"]>>; } : none, history: history ? async () => history(typed.length) : none, running: async () => ({ folder: "/none", processes: [{ pid: NOBODY, argv: [takes.runs ?? agent] }], session: null }), open: none, change: none, watched: none, seen: none, screen: async () => { const shown = screen(typed.length); await Bun.sleep(takes.look); return shown; },
    state: async () => ({ agent, status: "idle", mark: "1", since: null, ...state(typed.length) }), type: async (_, input, access) => { takes.waits?.(); await Bun.sleep(takes.key); access?.throwIfAborted(); typed.push(input); },
  };
  const chats = new Chats(runtime), questions = new Questions(runtime, chats), talk = new Talk(runtime, questions, chats, new Receipts(null), new Turns(), (pane) => { written.push(pane); });
  let program = "";
  return {
    typed, written, talk, asked: async () => (await questions.look("p"))!.question!.id, look: async () => { program = (await chats.program("p"))!; }, change: async (to: { model: string } | { effort: string }) => await talk.model("p", { request: crypto.randomUUID(), program, ...to }), stop: async () => (await talk.stop("p", { request: crypto.randomUUID() })).result,
    message: async (text: string, over?: string) => (await talk.message("p", { request: crypto.randomUUID(), text, files: [], conversation: null, over })).result,
    answer: async (text: string | null, more: Partial<Pick<Answer, "back" | "options" | "over">> = {}) => (await talk.answer("p", { request: crypto.randomUUID(), question: (await questions.look("p"))!.question!.id, options: [], text, ...more })).result,
  };
}
const recorded = (name: string): Promise<string> => Bun.file(join(import.meta.dir, "../agents", name)).text();

it("takes the words in a line for messages of its own only where they are nothing else for certain", () => {
  const rows = Array.from({ length: 30 }, (_, i) => `row ${i}`).join("\n"), all = ["The first one", `${"x".repeat(1_199)}y`, `${rows}\n/shop/a.png`, "👍", "look\n/shop/b.png"].map((text, at) => ({ request: String(at), text }));
  const of = (line: string, said = all): string | undefined => madeOf(line, said)?.map(({ request }) => request).join("");
  expect(of("[Pasted Content 1200 chars] [Pasted text #4 +30 lines]\n👍 look /shop/\n  b.png")).toBe("1234");
  expect(of("look /shop/b.png")).toBe("4");
  // those of somebody at the terminal, or a picture of theirs
  for (const line of ["", "look", "🙏 look /shop/b.png", "[Pasted text #5 +29 lines] 👍 look /shop/b.png", "[Pasted text #5]", "[Image #1]", "and The first one"]) expect(of(line, line.includes("first") ? all.slice(0, 1) : all)).toBeUndefined();
  const start = performance.now();
  madeOf("[Image #1] [Image #2] [Image #3] what is this", [{ request: "", text: "[paste ".repeat(3_000) }]);
  madeOf("[paste 1".repeat(3_000), all);
  expect(performance.now() - start).toBeLessThan(500);
});

it("tells a view that a command opened from the line of its agent, and whether words stand in that", async () => {
  const views = async (name: string) => { const screen = await recorded(`claude/recordings/${name}`); return await pane("claude", () => screen).talk.views("p"); };
  expect(await Promise.all(["2.1.356-rewind.txt", "2.1.356-rewind-confirm.txt", "2.1.354-input-draft.ansi"].map(views))).toEqual([{ view: true }, { view: true }, { view: false, draft: true }]);
});

it("stops an agent also where the runtime does not know what it does, and does not call it stopped", async () => {
  const { stop, typed } = pane("claude", () => "", () => ({ status: "unknown" }));
  expect(await stop()).toBe("unclear");
  expect(typed).toEqual([{ key: "esc" }]);
}, 10_000);

it("presses again what stops an agent where an open list took it, and never at rest or in the turn after", async () => {
  const agents = [
    ["claude", (seconds: number) => `✽ Raising the limit (30s)… (1m ${seconds}s · ↓ 9 tokens · thought for 2s)`, "∷ Interrupted · What should Claude do instead?"],
    ["codex", (seconds: number) => `◦ Working (1m ${seconds}s • esc to interrupt)`, "■ Conversation interrupted - use /feedback if something went wrong"],
  ] as const;
  await Promise.all(agents.flatMap(([agent, line, stopped]) => {
    const past = (ms: number): number => Math.floor(ms / 1_000), young = (ms: number): string => line(past(ms)).replace("1m ", "");
    const counts = (ms: number): string => line(8 + past(ms)), writes = (ms: number): string => "word ".repeat(ms / 100);
    // what stands there from the first key on, or null at rest; before that; and after how many keys it rests
    const cases: [string, (ms: number) => string | null, string, number, number, string][] = [
      ["the list closes, and it works on", counts, counts(0), 2, 2, "delivered"],
      ["vim's way of writing takes one too", counts, counts(0), 3, 3, "delivered"],
      ["it writes, and counts nothing", writes, "", 2, 2, "delivered"],
      ["it takes no key at all", counts, "", Infinity, 3, "unclear"],
      ["the runtime tells late that it rests", (ms) => ms < 1_800 ? `${stopped}\n${writes(ms)}` : null, counts(0), Infinity, 1, "delivered"],
      ["a message that waited is next", (ms) => `${stopped}\n${young(ms)}`, counts(0), Infinity, 1, "unclear"],
      ["it had written, and the next one is quick to begin", (ms) => `${stopped}\n${young(ms + 500)}`, writes(500), Infinity, 1, "unclear"],
      ["the next one writes at once", (ms) => `${stopped}\n${writes(ms)}`, writes(500), Infinity, 1, "unclear"],
      ["the last one came to its end, and the next one soon writes", (ms) => ms < 700 ? young(ms) : writes(ms), writes(500), Infinity, 1, "unclear"],
      ["nothing moves", () => counts(0), counts(0), Infinity, 1, "unclear"],
    ];
    return cases.map(async ([what, after, before, rests, keys, result]) => {
      let since = 0;
      const now = (typed: number): string | null => typed === 0 ? before : typed >= rests ? null : after(Date.now() - (since ||= Date.now()));
      const { stop, typed } = pane(agent, (typed) => now(typed) ?? "", (typed) => ({ status: now(typed) === null ? "idle" : "working" }));
      expect([agent, what, await stop(), typed]).toEqual([agent, what, result, Array<Input>(keys).fill({ key: "esc" })]);
    });
  }));
}, 30_000);

it("stops Claude even when closing an open list reveals an older Interrupted line, and still leaves a next turn alone", async () => {
  const slash = await recorded("claude/recordings/2.1.354-input-slash.ansi"), plain = slash.replace(/^.*(?:\/model|\/mobile|\/auto-mode-setup|\/memory|\/update-config).*$/gm, "");
  const spin = (at: number): string => `${"✢✳✶✻"[at % 4]} Baking…`, interrupted = "  ⎿  Interrupted · What should Claude do instead?";
  // before the first Esc, the list hides the previous turn's Interrupted line; closing the list reveals it while the current turn works on
  let tick = 0;
  const open = slash.replace(/^.*Understood: hello.*$/m, spin(0)), closed = plain.replace(/^.*Understood: hello.*$/m, `${interrupted}\n❯ second prompt\n${spin(0)}`);
  const stops = pane("claude", (typed) => typed === 0 ? open : typed === 1 ? closed.replace(spin(0), spin(++tick)) : "", (typed) => ({ status: typed >= 2 ? "idle" : "working" }));
  expect([await stops.stop(), stops.typed]).toEqual(["delivered", [{ key: "esc" }, { key: "esc" }]]);
  // after the second Esc stops this turn and a queued turn begins with a second Interrupted line, no third Esc goes in
  tick = 0;
  const next = plain.replace(/^.*Understood: hello.*$/m, `${interrupted}\n❯ second prompt\n${interrupted}\n❯ queued\n${spin(0)}`);
  const queued = pane("claude", (typed) => typed === 0 ? open : typed === 1 ? closed.replace(spin(0), spin(++tick)) : next.replace(spin(0), spin(++tick)), () => ({ status: "working" }));
  expect([await queued.stop(), queued.typed]).toEqual(["unclear", [{ key: "esc" }, { key: "esc" }]]);
  // the same for Claude's @ file list, whose grey rows have no ❯ until an arrow is pressed
  tick = 0;
  const atOpen = plain
    .replace(/^.*Understood: hello.*$/m, spin(0))
    .replace("\x1b[0m\x1b[38;2;136;136;136m─", "\x1b[0m\x1b[38;2;168;168;168m    + 옛-글/\x1b[0m\n\x1b[0m\x1b[38;2;168;168;168m    + README.md\x1b[0m\n\x1b[0m\x1b[38;2;168;168;168m    * Explore (agent)   Fast agent\x1b[0m\n\x1b[0m\x1b[38;2;136;136;136m─")
    .replace("/mo", "@");
  const atStops = pane("claude", (typed) => typed === 0 ? atOpen : typed === 1 ? closed.replace(spin(0), spin(++tick)) : "", (typed) => ({ status: typed >= 2 ? "idle" : "working" }));
  expect([await atStops.stop(), atStops.typed]).toEqual(["delivered", [{ key: "esc" }, { key: "esc" }]]);
  // a frame drawn without a recognised message box is not an open list: one Esc stops the turn and leaves a queued turn alone
  tick = 0;
  const boxless = pane("claude", (typed) => typed === 0 ? `${spin(0)}\n` : closed.replace(spin(0), spin(++tick)), () => ({ status: "working" }));
  expect([await boxless.stop(), boxless.typed]).toEqual(["unclear", [{ key: "esc" }]]);
  const codexIdle = await recorded("codex/recordings/0.179.0-input-idle.ansi");
  const codexQueued = codexIdle.replace("  >_ OpenAI Codex", "■ Conversation interrupted - use /feedback if something went wrong\n◦ Working");
  tick = 0;
  const codexBoxless = pane("codex", (typed) => typed === 0 ? "◦ Working\n" : codexQueued.replace("◦ Working", `◦ Working ${++tick}`), () => ({ status: "working" }));
  expect([await codexBoxless.stop(), codexBoxless.typed]).toEqual(["unclear", [{ key: "esc" }]]);
}, 20_000);

it("presses no second key at rest where the PC was slow to press the first, or to look", async () => {
  await Promise.all([{ key: 1_200, look: 0 }, { key: 0, look: 800 }].map(async (takes) => {
    let since = 0;
    const past = (typed: number): number => typed === 0 ? 0 : Date.now() - (since ||= Date.now());
    // it comes to rest while such a look goes on
    const { stop, typed } = pane("claude", (typed) => "word ".repeat(past(typed) / 50), (typed) => ({ status: past(typed) < (takes.look ? 1_700 : 700) ? "working" : "idle" }), undefined, takes);
    expect([takes, await stop(), typed]).toEqual([takes, "delivered", [{ key: "esc" }]]);
  }));
}, 10_000);

it("presses no key to stop an agent whose turn ends while its conversation is looked up", async () => {
  let looked = false;
  using _left = spyOn(Chats.prototype, "hasLeft").mockImplementation(async () => { looked = true; return false; });
  const { stop, typed, written } = pane("opencode", () => "", () => ({ status: looked ? "idle" : "working" }));
  expect([await stop(), looked, typed, written]).toEqual(["delivered", true, [], []]);
});

it("stops OpenCode also as it forgets the keys of a stop before, which would leave it with one of two", async () => {
  // a clock of its own, which only a wait moves on
  let now = 1_790_000_000_000;
  using _slept = spyOn(Bun, "sleep").mockImplementation(async (ms) => { now += Number(ms); setSystemTime(now); });
  try {
    // the first of the two would go in just before it forgets those of the first stop, and the other one just after; also where another stop came between
    for (const between of [[], [2_500]]) {
      setSystemTime(now += 60_000);
      const presses: number[] = [], start = now;
      let turn = 0;
      // it counts them, each sets that to none 5 s later, and the second one stops it
      const works = (): boolean => {
        let count = 0, since = 0;
        for (const at of presses.slice(turn)) {
          if (presses.some((before) => before + 5_000 > since && before + 5_000 <= at)) count = 0;
          if (++count === 2) return false;
          since = at;
        }
        return true;
      };
      const { stop, typed } = pane("opencode", () => "", () => ({ status: works() ? "working" : "idle" }), undefined, { key: 0, look: 0, waits: () => { presses.push(Date.now()); } });
      for (const [nth, at] of [0, ...between, 4_970].entries()) {
        turn = presses.length;
        setSystemTime(now = Math.max(now, start + at));
        expect([between, nth, await stop(), typed.length]).toEqual([between, nth, "delivered", 2 * nth + 2]);
      }
    }
  } finally { setSystemTime(); }
});

it("presses no key to stop an agent whose turn is over while its command goes on", async () => {
  const { stop, typed, written } = pane("claude", () => "", () => ({ status: "working", background: true }));
  expect([await stop(), typed, written]).toEqual(["delivered", [], []]);
});

it("lets 2 s pass before it presses again what stops an agent, as twice quits Hermes", async () => {
  // it works until a key comes, and again after what the test puts in
  const { stop, typed } = pane("claude", () => "", (after) => ({ status: after % 2 ? "idle" : "working" }));
  const start = Date.now();
  expect(await stop()).toBe("delivered");
  typed.push({ text: "Go on" });
  expect(await stop()).toBe("delivered");
  expect(typed.at(-1)).toEqual({ key: "esc" });
  expect(Date.now() - start).toBeGreaterThanOrEqual(2_000);
}, 10_000);

it("says of boxes too only then that they went, where the runtime calls the agent something else the moment they are handed in", async () => {
  const first = await recorded("claude/recordings/2.1.357-ask-back-many.ansi"), row = (line: string): boolean => /^ +(?:❯ 1\.|Next)/.test(Bun.stripANSI(line));
  // the pointer on the last row, and the like of it asked anew
  const last = first.split("\n").map((line) => !row(line) ? line : line.includes("Next") ? "     ❯ Next" : line.replace("❯", " ")).join("\n"), anew = first.replace("[✔]", "[ ]");
  for (const [after, status, result] of [["", "working", "delivered"], [anew, "blocked", "delivered"], [last, "blocked", "unclear"]] as const) {
    const { answer, typed } = pane("claude", (keys) => keys ? after : last, (keys) => ({ status: keys ? status : "done", mark: `p.${keys}` }));
    expect(await answer(null, { options: ["1"] }), result).toBe(result);
    expect(typed).toEqual([{ key: "enter" }]);
  }
}, 15_000);

it("gives an agent at work the keys that queue a message, and those that stop it, one after the other", async () => {
  const [start, draft] = await Promise.all(["start", "draft"].map((name) => recorded(`opencode/recordings/2.2.2-${name}.ansi`)));
  const words = "and the tests", line = draft!.replace("a draft", words);
  const { message, stop, typed, written } = pane("opencode", (after) => after === 1 || after === 2 ? line : start!, (after) => ({ status: "working", mark: after > 2 ? "2" : "1" }));
  expect(await message(words)).toBe("delivered");
  expect(typed.splice(0)).toEqual([{ text: words }, { key: "ctrl+x" }, { key: "enter" }]);
  await stop();
  expect(typed).toEqual([{ key: "esc" }, { key: "esc" }]);
  expect(written).toEqual(["p", "p"]);
}, 10_000);

it("takes Codex for at work where herdr calls it blocked for a question that it goes on without", async () => {
  const working = await recorded("codex/recordings/0.179.0-aside.ansi"), draft = working.replace("Ask Codex to do anything", "\x1b[0mthe first one");
  const { message, stop, typed } = pane("codex", (after) => after === 1 ? draft : working, (after) => ({ status: "blocked", mark: after > 1 ? "2" : "1" }));
  await message("the first one");
  // Enter could say yes to a dialog that comes up meanwhile
  expect(typed.splice(0)).toEqual([{ text: "the first one" }, { key: "tab" }]);
  await stop();
  expect(typed).toEqual([{ key: "esc" }]);
}, 10_000);

it("answers a question whose program cuts an answer short once its pointer has left it", async () => {
  const words = "by sea and then on foot over the hill and through the long tunnel to the shop where the parcels are weighed";
  const [asked, written, first] = await Promise.all(["question", "own-written", "first"].map((name) => recorded(`grok/recordings/1.0.92-${name}.ansi`)));
  const { answer, typed } = pane("grok", (after) => [asked!, written!][after] ?? first!, (after) => after < 2 ? { status: "blocked" } : { status: "working", mark: "2" });
  expect(await answer(words)).toBe("delivered");
  expect(typed).toEqual([{ key: "z" }, { key: "enter" }]);
}, 10_000);

it("answers a question also where the runtime calls the agent done once the pointer or the words are in its line, and says only then that they went", async () => {
  const written = await recorded("claude/recordings/2.1.340-ask-one-typed-120.ansi"), empty = written.replace("only the newest month", "Type something else");
  const above = empty.replace("❯ 3. ", "  3. ").replace("  2. Skip", "❯ 2. Skip");
  const answered = async (after: string, status: State["status"]): Promise<string> => {
    const { answer, typed } = pane("claude", (keys) => [above, empty, written][keys] ?? after, (keys) => ({ status: (["blocked", "done", "done"] as const)[keys] ?? status, mark: `p.${keys}` }));
    const result = await answer("only the newest month");
    expect(typed).toEqual([{ key: "down" }, { text: "only the newest month" }, { key: "enter" }]);
    return result;
  };
  expect(await answered("", "working")).toBe("delivered");
  // the like of it at once, and an Enter that was not taken
  expect(await answered(empty, "blocked")).toBe("delivered");
  expect(await answered(written, "blocked")).toBe("unclear");
}, 15_000);

it("answers a request while its countdown runs on, and waits with Enter where the first key ended that, as Claude takes none right after it", async () => {
  const counts = await recorded("claude/recordings/2.1.357-approve-ends.ansi"), moved = counts.replace(/^.*⚠.*\n/m, "").replace(/❯(?=\S* \S*1\. )/, " ").replace(/^ {3}(?=\S*2\. )/m, " ❯ ");
  const seen: number[] = [];
  let left = 56;
  const { answer, typed } = pane("claude", (keys) => { seen[keys] ??= Date.now(); return [counts.replace("1:56", `1:${left--}`), moved][keys] ?? ""; }, (keys) => keys < 2 ? { status: "blocked" } : { status: "working", mark: "2" });
  expect(await answer(null, { options: ["2"] })).toBe("delivered");
  expect(typed).toEqual([{ key: "down" }, { key: "enter" }]);
  expect(seen[2]! - seen[1]!).toBeGreaterThan(300);
}, 10_000);

it("goes past a question of OpenCode with nothing chosen where that may be, also to one that asks the same, and nowhere else", async () => {
  const [field, ticked, review, alone, own] = await Promise.all(["field", "ticked", "submit", "long", "back-many"].map((name) => recorded(`opencode/recordings/2.2.2-question-${name}.ansi`))) as [string, string, string, string, string];
  const asks = (...screens: string[]) => pane("opencode", (after) => screens[after] ?? screens.at(-1)!, () => ({ status: "blocked" }));
  const over = { options: ["1"], text: "the invoices" }, tab = { key: "tab" };
  for (const [screens, more, result, keys] of [
    // the next one looks the same but for its place
    [[field, field.replace("Field 2 of 3", "Field 3 of 3")], {}, "delivered", [tab]],
    // a key that was not taken
    [[field, field], {}, "unclear", [tab]],
    [[ticked, ticked.replace("✓", " "), review], {}, "delivered", [{ key: "1" }, tab]],
    // one question alone has no key for it, nor may a form of something else be left so
    [[alone], {}, "refused", []],
    [[field.replace("Questions", "Deployment")], {}, "refused", []],
    // own words of several answers go only as what they were said to be
    [[own], {}, "refused", []],
  ] as const) {
    const { answer, typed } = asks(...screens);
    expect([await answer(null, more), typed]).toEqual([result, keys as never]);
  }
  const given = asks(own);
  void given.answer(null, { over });
  while (given.typed.length === 0) await Bun.sleep(10);
  expect(given.typed[0]).toEqual({ key: "up" });
  // nor of another agent
  const screen = await recorded("claude/recordings/2.1.357-ask-back-many.ansi"), other = pane("claude", () => screen, () => ({ status: "blocked" }));
  expect([await other.answer(null), other.typed]).toEqual(["refused", []]);
}, 60_000);

it("goes back to the question before where there is one, and puts other words in the place of those it was answered with", async () => {
  const [second, first, own] = await Promise.all(["many", "option", "own"].map((name) => recorded(`claude/recordings/2.1.357-ask-back-${name}.ansi`))) as [string, string, string];
  const asks = (...screens: string[]) => pane("claude", (after) => screens[after] ?? "", (after) => ({ status: after < screens.length ? "blocked" : "working", mark: `p.${after < screens.length ? 0 : 1}` }));
  const back = asks(second, first);
  expect(await back.answer(null, { back: true })).toBe("delivered");
  // the first has none before it
  expect(await back.answer(null, { back: true })).toBe("refused");
  expect(back.typed).toEqual([{ key: "left" }]);
  // the pointer stands in the line for own words
  const line = own.replace("❯ \x1b[0m\x1b[38;2;168;168;168m1. ", "  1. ").replace("    \x1b[0m\x1b[38;2;168;168;168m3. ", "  ❯ 3. ");
  const says = (words: string): string => line.replace("mongo, please", words), again = asks(line, says("Type something else"), says("sqlite, please"));
  expect(await again.answer("sqlite, please", { over: { options: [], text: "mongo, please" } })).toBe("delivered");
  expect(again.typed).toEqual([{ key: "ctrl+u" }, { text: "sqlite, please" }, { key: "enter" }]);
  // somebody at the terminal wrote others there meanwhile: those stay
  const other = asks(says("their own"));
  expect(await other.answer("sqlite, please", { over: { options: [], text: "mongo, please" } })).toBe("refused");
  expect(other.typed).toEqual([]);
}, 15_000);

it("knows a message that went into a queue which shows only how many there are", async () => {
  const [start, draft] = await Promise.all(["start", "draft"].map((name) => recorded(`opencode/recordings/2.2.2-${name}.ansi`)));
  const queue = (many: number, screen: string): string => `  ┃  1 queued · said long ago\n  ┃  ${many} queued · The first one\n${screen}`;
  for (const [after, result] of [[2, "delivered"], [1, "unclear"]] as const) {
    const { message } = pane("opencode", (typed) => typed === 0 ? queue(1, start!) : typed < 3 ? queue(1, draft!.replace("a draft", "The next one")) : queue(after, start!), () => ({ status: "working" }));
    expect([after, await message("The next one")]).toEqual([after, result]);
  }
}, 15_000);

it("presses Enter for Hermes only a moment after the words, as it loses one that comes together with them", async () => {
  const [idle, draft] = await Promise.all(["idle", "draft-56"].map((name) => recorded(`hermes/recordings/0.21.5-${name}.ansi`)));
  let now = 1_790_000_000_000;
  using _slept = spyOn(Bun, "sleep").mockImplementation(async (ms) => { now += Number(ms); setSystemTime(now); });
  setSystemTime(now);
  try {
    const at: number[] = [], isTaken = (): boolean => at.length > 1 && at[1]! - at[0]! >= 50;
    const { message, typed } = pane("hermes", (after) => after === 0 || isTaken() ? idle! : draft!, () => ({ mark: isTaken() ? "3" : "1" }), undefined, { key: 0, look: 0, waits: () => { at.push(Date.now()); } });
    expect(await message("for later")).toBe("delivered");
    expect(typed).toEqual([{ text: "for later" }, { key: "enter" }]);
  } finally { setSystemTime(); }
});

it("presses no Enter where somebody typed into the line just before the words went in", async () => {
  const [start, draft] = await Promise.all(["start", "draft"].map((name) => recorded(`opencode/recordings/2.2.2-${name}.ansi`)));
  const list = "---\nnext", rowed = (first: string): string => `${first}\n  ┃  next`;
  for (const [words, stands, result] of [
    ["Fix the login", "Fix the login", "delivered"], ["Fix the login", "[Pasted ~5 lines]", "delivered"], [list, rowed("---"), "delivered"],
    ["Fix the login", "half a thouFix the login", "unclear"], ["Fix the login", "half a thou[Pasted ~5 lines]", "unclear"], [list, rowed("half a thou---"), "unclear"],
  ] as const) {
    const { message, typed } = pane("opencode", (after) => after === 1 ? draft!.replace("a draft", stands) : start!, (after) => ({ mark: after > 1 ? "3" : "1" }));
    expect([stands, await message(words)]).toEqual([stands, result]);
    expect(typed).toEqual([{ text: words }, ...result === "delivered" ? [{ key: "enter" }] : []]);
  }
}, 20_000);

it("keeps Claude from going on by itself after a limit with one key, and only from an empty line", async () => {
  const [waits, draft] = await Promise.all(["waits", "waits-draft"].map((name) => recorded(`claude/recordings/2.1.357-limit-${name}.ansi`))), over = waits!.replace(/.*Continuing automatically.*\n/, "");
  for (const [screens, status, enough, result, keys] of [[[waits, over], "idle", false, "delivered", 1], [[waits, over], "idle", true, "delivered", 1], [[draft], "idle", true, "refused", 0], [[waits], "idle", false, "unclear", 1], [[over], "idle", false, "delivered", 0], [[over], "working", false, "refused", 0], [[over], "working", true, "delivered", 0]] as const) {
    const { talk, typed } = pane("claude", (after) => screens[after] ?? screens.at(-1)!, () => ({ status }));
    expect([(await talk.staysPut("p", enough)).result, typed]).toEqual([result, Array(keys).fill({ key: "esc" })]);
  }
  // a dialog covers whether it will
  const asks = await recorded("claude/recordings/2.1.356-trust.txt");
  for (const [enough, result] of [[false, { result: "refused", why: "question" }], [true, { result: "delivered" }]] as const) expect(await pane("claude", () => asks).talk.staysPut("p", enough)).toEqual(result);
}, 10_000);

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
}, 10_000);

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
}, 10_000);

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
  expect(Object.fromEntries(AGENTS.map(({ id, shell }) => [id, shell]))).toEqual({ claude: " ", codex: " ", agy: " ", grok: " ", opencode: "", pi: "\u200b", omo: "\u200b", omp: "\u200b", hermes: "\u200b", copilot: "\u200b", cursor: undefined });
  // of any other nobody knows whether it runs that: it is told so, and nothing is typed. Other words go
  for (const id of ["cursor", "newcomer"]) {
    const other = pane(id, () => ""), receipt = await other.talk.message("p", { request: crypto.randomUUID(), text: "\n !ls", files: [], conversation: null });
    expect([id, receipt, other.typed]).toMatchObject([id, { result: "refused", why: "command" }, []]);
    await other.message("ls!");
    expect(other.typed[0]).toEqual({ text: "ls!" });
  }
}, 10_000);

it("presses no Enter where the sign of the shell stands before what is folded, whatever the message begins with", async () => {
  const paste = await recorded("claude/recordings/2.1.354-input-paste.ansi");
  const lines = "cat > notes.txt <<'EOF'\n" + "a line\n".repeat(11) + "EOF", empty = paste.replace("[Pasted text #1 +12 lines]", ""), folded = paste.replace("❯\u00a0[P", "!\u00a0[P");
  for (const words of [`!${lines}`, lines, `${lines} if (![1].length)`]) {
    const { message, typed } = pane("claude", (after) => after === 1 ? folded : empty, (after) => ({ mark: after > 1 ? "3" : "1" }));
    expect([await message(words), typed.length]).toEqual(["unclear", 1]);
  }
}, 10_000);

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
}, 10_000);

it("presses no Enter where a dialog came up in place of the line, also one that looks like a line with words in it", async () => {
  const idle = await recorded("codex/recordings/0.179.0-input-idle.ansi");
  const dialog = "\x1b[1m  Hooks need review\x1b[0m\n  1 hook is new or changed.\n\n› 1. Review hooks\n  2. Trust all and continue\n\n  enter confirm · esc skip";
  const { message, typed } = pane("codex", (after) => after === 0 ? idle : dialog);
  expect(await message("Fix the login")).toBe("unclear");
  expect(typed).toEqual([{ text: "Fix the login" }]);
}, 10_000);

it("sends a message of so many lines that nothing but them is on the screen, and calls it delivered though its turn is over at once", async () => {
  const idle = await recorded("codex/recordings/0.179.0-input-idle.ansi");
  const lines = Array.from({ length: 60 }, (_, at) => `line ${at + 1} of 60`);
  const { message, typed } = pane("codex", (after) => after === 1 ? `${lines.slice(-39).join("\n")}\n${"─".repeat(80)}` : idle, (after) => ({ mark: after > 1 ? "3" : "1" }));
  expect(await message(lines.join("\n"))).toBe("delivered");
  expect(typed.at(-1)).toEqual({ key: "enter" });
}, 10_000);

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
}, 10_000);

it("gives work that is meant for one terminal to no other one that has its pane by now, and waits where nobody can see which it is", async () => {
  const draft = await recorded("claude/recordings/2.1.354-input-draft.ansi"), line = (words: string): string => draft.replace("leftover 글", words), terms = async (...seen: (string | null)[]) => {
    const { talk, typed } = pane("claude", (after) => line(after === 1 ? "Go on" : ""), (after) => ({ status: after > 1 ? "working" : "idle", mark: `${after}` }), () => "", { key: 0, look: 0, term: () => seen.length > 1 ? seen.shift()! : seen[0]! });
    const { result } = await talk.first("p", { request: crypto.randomUUID(), text: "Go on", files: [], agent: "claude", term: "one" }, new AbortController().signal);
    return [result, typed.length];
  };
  expect(await Promise.all([terms("one", "one", "two"), terms("one", null, "one")])).toEqual([["refused", 0], ["delivered", 2]]);
}, 10_000);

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
}, 10_000);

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
  } finally { process.env["PATH"] = path; rmSync(folder, { recursive: true }); }
}, 20_000);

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
  expect(await sends("pi", (words) => inPi(words.split("\n").slice(-7).join("\n")), code, ` Follow-up: 왜 안 돼?\n ↳ Alt+Up to edit all queued messages\n`)).toBe("delivered");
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

/** A Codex that works. As its turn ends it carries out what is first in its queue, and a `/new` there takes all behind it with it. */
function clearing() {
  const OLD = "01a2bb09-5a57-79b0-97d5-163deb4787b3", NEW = "01a2bb09-5a57-79b0-97d5-163deb4787b4", records = new Map<string, string[]>([[OLD, ["Run it"]]]);
  let id = OLD, works = true, mark = 1, queue: string[] = [], held = "", run = "first", fails = 0;
  const screen = (): string => `  >_ OpenAI Codex (v0.180.0)\n\n${(records.get(id) ?? []).map((text) => `› ${text}\n\n`).join("")}${works ? "• Working (2s • esc to interrupt)\n\n" : ""}${queue.length ? `• Queued follow-up inputs\n${queue.map((text) => `  ↳ ${text}\n`).join("")}    shift+← edit last queued message\n\n` : ""}\x1b[0m› ${held || "\x1b[2mAsk Codex to do anything\x1b[0m"}\n\n  gpt-5.6 high · ${id} · ~/shop\n  ? for shortcuts\n`;
  const say = (text: string): void => { mark += 1; if (text === "/new") { id = NEW; works = false; queue = []; } else { records.set(id, [...records.get(id) ?? [], text]); works = true; } };
  const runtime = {
    kind: "herdr-core", state: async () => ({ agent: "codex", status: works ? "working" : "idle", mark: String(mark), since: null }), screen: async () => { if (fails > 0) { fails -= 1; throw new Error("No screen just now"); } return screen(); }, history: async () => Bun.stripANSI(screen()), running: async () => ({ folder: "/none", processes: [], session: null }),
    type: async (_: string, input: Input) => {
      if ("text" in input) held += input.text;
      else if ("key" in input && (input.key === "tab" || input.key === "enter")) { const text = held; held = ""; if (works && input.key === "tab") queue.push(text); else say(text); }
    },
  } as unknown as Runtime;
  const turns = new Turns(), chats = new Chats(runtime), talk = new Talk(runtime, new Questions(runtime, chats), chats, new Receipts(null), turns, () => {}, () => run);
  // for so many looks its program still names the one before, once somebody has spoken in the new one
  let late = 0;
  const find = chats.find.bind(chats);
  let seen: ((found: Awaited<ReturnType<typeof find>>) => typeof found) | undefined;
  chats.find = async (...given) => { const read = await find(...given), found = seen?.(read) ?? read; return late > 0 && records.has(NEW) && late-- ? { ...found, unsaid: undefined, begun: undefined, chat: { ...found.chat!, conversation: old!, sure: true } } as unknown as typeof found : found; };
  let old: string | undefined;
  const known = { of: async () => [...records.keys()].map((one) => `/tmp/rollout-${one}.jsonl`), mark: async (path: string) => String(records.get(path.slice(13, -6))?.length), read: async (path: string) => { const all = records.get(path.slice(13, -6)) ?? []; return { entries: all.map((text, at) => ({ type: "user", id: String(at), at: null, text, files: [] })), shown: all, before: null, after: String(all.length) }; } };
  const send = async (text: string, conversation: string | null, named: string | undefined = run) => (await talk.message("p", { request: crypto.randomUUID(), text, files: [], conversation, run: named || undefined })).result;
  return { known, chats, send, talk, begins: (other: string, ...said: string[]) => { records.set(other, said); }, fails: () => { fails = 1; }, turns, sees: (as: typeof seen) => { seen = as; }, opens: (other: string) => { id = other; works = false; mark += 1; }, of: (other: string) => records.get(other), namesLate: (conversation: string) => { old = conversation; late = 2; }, resumes: (other: string, said = ["Another"]) => { records.set(other, said); id = other; works = false; mark += 1; }, queue: () => queue, anew: () => { run = "second"; }, ends: () => { works = false; mark += 1; const next = queue.shift(); if (next !== undefined) say(next); }, all: () => [records.get(OLD)!.slice(1), records.get(NEW) ?? [], queue] };
}
async function cleared(walk: (codex: ReturnType<typeof clearing>, old: string) => Promise<void>): Promise<void> {
  const agent = agentOf("codex")!, original = agent.records!, codex = clearing();
  Object.assign(agent, { records: codex.known });
  try { await walk(codex, (await codex.chats.read("p")).conversation!); } finally { Object.assign(agent, { records: original }); }
}

it("holds a message back while a /new waits before it, and says it in the new conversation", () => cleared(async ({ send, queue, ends, all }, old) => {
  expect(await send("/new", old)).toBe("delivered");
  let told: string | undefined;
  const sent = send("the first", old).then((result) => { told = result; });
  await Bun.sleep(600);
  // Codex would drop it: until it is said nobody is told that it was
  expect([queue(), told]).toEqual([["/new"], undefined]);
  ends();
  await sent;
  expect([told, all()]).toEqual(["delivered", [[], ["the first"], []]]);
}), 30_000);

it("queues a /new in a turn that is the first of its conversation too, though another one began with the same words", () => cleared(async ({ begins, send, queue }, old) => {
  // with "/new" in its line the screen has what somebody said once alone: that is no new conversation, and no other one
  begins(THIRD, "Run it");
  expect([await send("/new", old), queue()]).toEqual(["delivered", ["/new"]]);
}), 30_000);

it("says several behind a /new in their order, each once", () => cleared(async ({ send, ends, all }, old) => {
  await send("/new", old);
  const sent = Promise.all(["one", "two", "three"].map((text) => send(text, old)));
  await Bun.sleep(300);
  ends();
  expect(await sent).toEqual(["delivered", "delivered", "delivered"]);
  expect(all()).toEqual([[], ["one"], ["two", "three"]]);
}), 30_000);

it("says it in the new conversation too where the turn ends just as /new and the message are sent", () => cleared(async ({ send, ends, all }, old) => {
  const both = [send("/new", old), send("the first", old)];
  await both[0];
  ends();
  expect([await both[1], all()]).toEqual(["delivered", [[], ["the first"], []]]);
}), 30_000);

it("says that a message went nowhere where the /new before it came to nothing", () => cleared(async ({ send, queue, all }, old) => {
  await send("/new", old);
  const sent = send("the first", old);
  await Bun.sleep(300);
  // somebody at the terminal took it back
  queue().pop();
  expect([await sent, all()]).toEqual(["refused", [[], [], []]]);
}), 30_000);

it("says nothing that a /new held back to a pane that has its id from another run meanwhile", () => cleared(async ({ send, queue, anew, ends, all }, old) => {
  await send("/new", old);
  const sent = send("the first", old);
  await Bun.sleep(300);
  expect(queue()).toEqual(["/new"]);
  anew();
  ends();
  expect([await sent, all()]).toEqual(["refused", [[], [], []]]);
}), 30_000);

it("says nothing that it held back to another run, also where the message did not say which one it is for", () => cleared(async ({ send, anew, ends, all }, old) => {
  await send("/new", old);
  const sent = send("the first", old, "");
  await Bun.sleep(300);
  anew();
  ends();
  expect([await sent, all()]).toEqual(["refused", [[], [], []]]);
}), 30_000);

it("puts nothing behind a /new where the screen could not be read just then", () => cleared(async ({ send, fails, all }, old) => {
  await send("/new", old);
  fails();
  expect([await send("the first", old), all()]).toEqual(["refused", [[], [], ["/new"]]]);
}), 30_000);

it("refuses all that waited behind a /new that came to nothing, and none that is sent since", () => cleared(async ({ send, queue, all }, old) => {
  await send("/new", old);
  const sent = Promise.all([send("one", old), send("two", old)]);
  await Bun.sleep(300);
  queue().pop();
  expect([await sent, all()]).toEqual([["refused", "refused"], [[], [], []]]);
  expect([await send("one", old), all()]).toEqual(["delivered", [[], [], ["one"]]]);
}), 30_000);

it("waits for the name of the new conversation where its program still gives the one before", () => cleared(async ({ send, namesLate, ends, all }, old) => {
  await send("/new", old);
  namesLate(old);
  const sent = Promise.all([send("one", old), send("two", old)]);
  await Bun.sleep(300);
  ends();
  expect([await sent, all()]).toEqual([["delivered", "delivered"], [[], ["one"], ["two"]]]);
}), 30_000);

it("gives what was written for the one before to the new conversation alone, and not to a third one", () => cleared(async ({ send, ends, resumes, all }, old) => {
  await send("/new", old);
  ends();
  expect(await send("the first", old)).toBe("delivered");
  resumes("01a2bb09-5a57-79b0-97d5-163deb4787b5");
  expect([await send("astray", old), all()]).toEqual(["refused", [[], ["the first"], []]]);
}), 30_000);

const THIRD = "01a2bb09-5a57-79b0-97d5-163deb4787b5";

it("gives nothing for the new conversation to an empty third one", () => cleared(async ({ send, ends, opens, of, all }, old) => {
  await send("/new", old);
  ends();
  expect(await send("the first", old)).toBe("delivered");
  opens(THIRD);
  expect([await send("astray", old), of(THIRD), all()]).toEqual(["refused", undefined, [[], ["the first"], []]]);
}), 30_000);

it("gives what it held to no other conversation, whichever comes first", () => cleared(async ({ send, ends, resumes, of }, old) => {
  await send("/new", old);
  const sent = [send("one", old), send("two", null)];
  await Bun.sleep(300);
  // nobody has looked in between
  ends();
  resumes(THIRD);
  expect([await Promise.all(sent), of(THIRD)]).toEqual([["refused", "refused"], ["Another"]]);
}), 30_000);

it("gives one that names no conversation to the new one alone, too", () => cleared(async ({ send, sees, ends, resumes, of, all }, old) => {
  await send("/new", old);
  // somebody goes on right after the look that tells the name, before the second one has its turn
  sees((found) => { if (all()[1]!.length > 0) { sees(undefined); resumes(THIRD); } return found; });
  const sent = [send("one", old), send("two", null)];
  await Bun.sleep(300);
  ends();
  expect(await Promise.all(sent)).toEqual(["delivered", "refused"]);
  expect([of(THIRD), all()]).toEqual([["Another"], [[], ["one"], []]]);
}), 30_000);

it("gives nothing to another conversation that comes between the look and the words", () => cleared(async ({ send, sees, ends, resumes, of }, old) => {
  await send("/new", old);
  ends();
  expect(await send("the first", old)).toBe("delivered");
  // the look says the new one, and by the next somebody has gone on
  sees((found) => { sees(undefined); resumes(THIRD); return found; });
  expect([await send("astray", old), of(THIRD)]).toEqual(["refused", ["Another"]]);
}), 30_000);

it.each<{ said: string[] }>([{ said: ["Another"] }, { said: ["one", "Another"] }])("takes no conversation for the new one in which more was said, or something else: $said", ({ said }) => cleared(async ({ send, sees, ends, resumes, of, all }, old) => {
  await send("/new", old);
  // somebody goes on before that has told its name
  sees((found) => { if (all()[1]!.length === 0) return found; sees(undefined); resumes(THIRD, said); return { ...found, chat: null }; });
  const sent = [send("one", old), send("two", old)];
  await Bun.sleep(300);
  ends();
  expect(await Promise.all(sent)).toEqual(["delivered", "refused"]);
  expect([of(THIRD), all()]).toEqual([said, [[], ["one"], []]]);
}), 30_000);

it("gives one that says no run to none that began while it was looked at first", () => cleared(async ({ send, sees, anew, ends, all }, old) => {
  await send("/new", old);
  sees((found) => { anew(); return found; });
  const sent = send("the first", null, "");
  await Bun.sleep(300);
  ends();
  expect([await sent, all()]).toEqual(["refused", [[], [], []]]);
}), 30_000);

it("types nothing that it held once Ovis ends, also where that comes while another has the turn", () => cleared(async ({ send, talk, turns, ends, all }, old) => {
  await send("/new", old);
  const sent = send("the first", old), { promise, resolve } = Promise.withResolvers<void>();
  await Bun.sleep(50);
  const other = turns.take("p", () => promise);
  await Bun.sleep(300);
  ends();
  talk.end();
  resolve();
  await other;
  expect([await sent, all()]).toEqual(["refused", [[], [], []]]);
}), 30_000);

it("refuses what it held where nobody could tell which conversation that was in", () => cleared(async ({ send, sees, queue, all }, old) => {
  queue().push("/new");
  sees((found) => ({ ...found, chat: null }));
  const sent = send("the first", old);
  await Bun.sleep(300);
  queue().pop();
  sees(undefined);
  expect([await sent, all()]).toEqual(["refused", [[], [], []]]);
}), 30_000);

it("holds a message back behind a /new from the terminal, and none that is for another conversation", () => cleared(async ({ send, queue, ends, all }, old) => {
  queue().push("/new");
  expect(await send("astray", "another one")).toBe("refused");
  const sent = [send("the first", old), send("the second", null)];
  await Bun.sleep(600);
  expect(queue()).toEqual(["/new"]);
  ends();
  expect([await Promise.all(sent), all()]).toEqual([["delivered", "delivered"], [[], ["the first"], ["the second"]]]);
}), 30_000);

it("stops an agent at once while a message is held back", () => cleared(async ({ send, talk, queue, all }, old) => {
  await send("/new", old);
  let told = false;
  const sent = send("the first", old).then((result) => { told = true; return result; });
  await Bun.sleep(300);
  await talk.stop("p", { request: crypto.randomUUID(), conversation: old });
  expect(told).toBe(false);
  queue().pop();
  expect([await sent, all()]).toEqual(["refused", [[], [], []]]);
}), 30_000);

it("says in the chat that a /new waits, for as long as it does", () => cleared(async ({ chats, send, ends }, old) => {
  expect((await chats.read("p")).clears).toBeUndefined();
  await send("/new", old);
  expect((await chats.read("p")).clears).toBe(true);
  ends();
  expect((await chats.read("p")).clears).toBeUndefined();
}), 30_000);
