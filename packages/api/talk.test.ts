import { expect, it, setSystemTime, spyOn } from "bun:test";
import { Chats } from "./chats.ts";
import type { Input, State } from "./runtime.ts";
import { madeOf } from "./holds.ts";
import { pane, recorded } from "./talk.fixture.ts";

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
}, 60_000);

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
}, 60_000);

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
}, 60_000);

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
}, 60_000);

it("queues words for an agent at work, and hands it a command with Enter where its queue makes words of that", async () => {
  const working = await recorded("gjc/recordings/0.23.4-working.ansi"), holding = (words: string): string => working.replace(/Type your message.*/, `\x1b[0m${words}${" ".repeat(105 - words.length)} │`);
  for (const [words, key] of [["and the tests", process.platform === "linux" ? "alt+enter" : "alt+q"], ["/new", "enter"]] as const) {
    const { message, typed } = pane("gjc", (after) => after === 1 ? holding(words) : working, (after) => ({ status: "working", mark: after > 1 ? "2" : "1" }));
    await message(words);
    expect(typed).toEqual([{ text: words }, { key }]);
  }
}, 60_000);

it("takes Codex for at work where herdr calls it blocked for a question that it goes on without", async () => {
  const working = await recorded("codex/recordings/0.179.0-aside.ansi"), draft = working.replace("Ask Codex to do anything", "\x1b[0mthe first one");
  const { message, stop, typed } = pane("codex", (after) => after === 1 ? draft : working, (after) => ({ status: "blocked", mark: after > 1 ? "2" : "1" }));
  await message("the first one");
  // Enter could say yes to a dialog that comes up meanwhile
  expect(typed.splice(0)).toEqual([{ text: "the first one" }, { key: "tab" }]);
  await stop();
  expect(typed).toEqual([{ key: "esc" }]);
}, 60_000);

it("answers a question that OmO goes on without in its form, and presses nothing there where that asks another", async () => {
  const [folded, form, other, works] = await Promise.all(["pending-56", "one-56", "several", "working-56"].map((name) => recorded(`omo/recordings/5.1.188-${name}.ansi`)));
  const { answer, typed } = pane("omo", (after) => [`${"\n".repeat(40)}${folded}`, form!][after] ?? works!, (after) => after < 2 ? { status: "blocked" } : { status: "working", mark: "2" });
  expect(await answer(null, { options: ["2"] })).toBe("delivered");
  expect(typed).toEqual([{ key: "alt+up" }, { key: "2" }]);
  const changed = pane("omo", (after) => after === 0 ? `${"\n".repeat(40)}${folded}` : other!, () => ({ status: "blocked" }));
  expect([await changed.answer(null, { options: ["2"] }), changed.typed]).toEqual(["unclear", [{ key: "alt+up" }]]);
}, 15_000);

it("answers a question whose program cuts an answer short once its pointer has left it", async () => {
  const words = "by sea and then on foot over the hill and through the long tunnel to the shop where the parcels are weighed";
  const [asked, written, first] = await Promise.all(["question", "own-written", "first"].map((name) => recorded(`grok/recordings/1.0.92-${name}.ansi`)));
  const { answer, typed } = pane("grok", (after) => [asked!, written!][after] ?? first!, (after) => after < 2 ? { status: "blocked" } : { status: "working", mark: "2" });
  expect(await answer(words)).toBe("delivered");
  expect(typed).toEqual([{ key: "z" }, { key: "enter" }]);
}, 60_000);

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
}, 60_000);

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
  const list = "---\nnext", rowed = (first: string): string => `${first}\n  ┃  next`, five = "Fix these:\n1\n2\n3\n4";
  for (const [words, stands, result] of [
    ["Fix the login", "Fix the login", "delivered"], [five, "[Pasted ~5 lines]", "delivered"], [list, rowed("---"), "delivered"],
    ["Fix the login", "half a thouFix the login", "unclear"], [five, "half a thou[Pasted ~5 lines]", "unclear"], [list, rowed("half a thou---"), "unclear"],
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
}, 60_000);
