import { expect, spyOn, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { holdingCore, PAINTS } from "../core/holding-core.fake.ts";
import * as client from "../herdr/client.ts";
import * as agy from "./agy-selection.ts";
import { type CardMove, MOVES, plays } from "./card-moves.fixture.ts";
import { answer, card, heldScreen, omoCall, omoFormScreen, omoTypingScreen, omoWidget, withOmo, withPane, type Pane } from "./prompt.answers.fixture.ts";
import { trustsAnswered } from "./prompt-askings.ts";
import * as recordCards from "./record-cards.ts";

// A question's or menu's key on herdr-core: hc holds one sent by name until nobody has typed for 3 s and presses it on
// what is there by then, and the attach that a key goes on at once takes time as well. The agent can show its next card,
// or none, meanwhile. The keys of an approval, one step at a time: prompt-core-approval.test.ts.
const ANOTHER = "another card";
const recorded = (name: string): string => readFileSync(new URL(`../fixtures/${name}.txt`, import.meta.url), "utf8");

/** The key Ovis pressed, from the bytes that reached the program in the modes of `PAINTS`; one hc pressed by name says so. */
const NAMES: Record<string, string> = {
  "\r": "enter", "\t": "tab", " ": "space", s: "text:s", "\u001b": "esc", "\u001b[27u": "esc",
  "\u0003": "ctrl+c", "\u001b[99;5u": "ctrl+c", "\u0004": "ctrl+d", "\u001b[100;5u": "ctrl+d", "\u000b": "ctrl+k", "\u001b[107;5u": "ctrl+k", "\u0015": "ctrl+u", "\u001b[117;5u": "ctrl+u",
  ...Object.fromEntries([["up", "A"], ["down", "B"], ["right", "C"], ["left", "D"]].flatMap(([name, letter]) => [
    [`\u001b[${letter}`, name], [`\u001b[1;1:1${letter}`, name], [`\u001b[1;3${letter}`, `alt+${name}`], [`\u001b[1;3:1${letter}`, `alt+${name}`],
  ])),
};
const named = (input: string): string => input.endsWith(" by name") ? input : NAMES[JSON.parse(input) as string] ?? input;

/**
 * The pane on herdr-core. Another card comes up while hc holds a key sent by name, or while the attach of key number
 * `changesAt` opens. `pressed`: each key the program got, and whether that was on another card; one typed as the
 * person's own input, for whose end hc would hold their next chat message, says so.
 */
function onCore(pane: Pane, paint: string, takes: (key: string) => void, changesAt?: number, another: () => void = () => { pane.screen = ANOTHER; }) {
  const pressed: string[] = [];
  let attaches = 0, other = false;
  const change = (): void => { other = true; another(); };
  const core = holdingCore(join(pane.root, "core"), {
    herdr: join(pane.root, "herdr.sock"), paint, held: change,
    painted: () => { if (attaches++ === changesAt) change(); },
    typed: () => { pressed.push("typed by the person:"); },
    reached: (input) => {
      const key = named(input);
      pressed.push(other ? `${key} on ${ANOTHER}` : key);
      if (!other) takes(key);
    },
  });
  return { pressed, [Symbol.dispose]: () => { core[Symbol.dispose](); } };
}

async function play(move: CardMove, paint: string, changesAt?: number) {
  let result: Awaited<ReturnType<typeof answer>> | undefined;
  let pressed: string[] = [];
  trustsAnswered.delete("p_1");
  await withPane(move.agent, move.status ?? "blocked", move.draw(move.start ?? 0, []), async (pane) => {
    using core = onCore(pane, paint, plays(pane, move), changesAt);
    result = await answer((await card())!.id, move.choice);
    ({ pressed } = core);
  });
  return { result, pressed };
}

/** Cards answered with a key of their own instead of a row. */
const KEYS: CardMove[] = [
  { name: "a message Claude holds: Discard", agent: "claude", status: "idle", rows: 1, draw: () => heldScreen("❯ helloworld test"), choice: { option_index: 1 }, sent: ["ctrl+c"] },
  { name: "Copilot's question: Decline", agent: "copilot", rows: 1, draw: () => recorded("copilot-1.0.121-ask"), choice: { option_index: 2 }, sent: ["ctrl+d"] },
  { name: "Copilot's question: Cancel", agent: "copilot", rows: 1, draw: () => recorded("copilot-1.0.121-ask"), choice: { option_index: 3 }, sent: ["esc"] },
  { name: "an answer typed into OmO's form: Discard it", agent: "omo", rows: 1, draw: () => omoTypingScreen(omoFormScreen(2), "x"), choice: { option_index: 1 }, sent: ["esc"] },
];
const copilotAsks = () => spyOn(recordCards, "recordRequest").mockImplementation(async (_pane, source) =>
  source === "copilot-question" ? { id: "session\0ask", command: JSON.stringify(["Pick a color", ["Red", "Blue"]]), unchanged: () => true, stillForeground: async () => true, foregroundUnchanged: () => true } : null);
/** what the program of `move` asks of the keys it reads: Codex asks for event types too */
const paintOf = ({ agent }: CardMove): string => agent === "codex" ? PAINTS.kittyEvents : PAINTS.kitty;

test.each([...MOVES, ...KEYS].flatMap((move) => [[move.name, "its keyboard mode", move] as const, [move.name, "no keyboard mode", move] as const]))(
  "presses a card's keys at once on herdr-core, never on the card that comes up later: %s (%s)", async (_, mode, move) => {
    using _calls = copilotAsks();
    expect(await play(move, mode === "no keyboard mode" ? PAINTS.legacy : paintOf(move))).toEqual({ result: { status: 200, code: undefined }, pressed: move.sent });
  });

test.each([...MOVES, ...KEYS].map((move) => [move.name, move] as const))("presses no key of a card once another comes up while the key's attach opens on herdr-core: %s", async (_, move) => {
  using _calls = copilotAsks();
  // omp's older multiple choice is looked at before its first key alone, on either runtime
  for (const at of move.name === "omp's multiple choice" ? [0] : move.sent.keys()) {
    expect({ at, ...await play(move, paintOf(move), at) }).toEqual({ at, result: { status: 409, code: "prompt_changed" }, pressed: move.sent.slice(0, at) });
  }
});

test("presses no key once Antigravity shows the same question in another conversation while the key's attach opens on herdr-core", async () => {
  for (const changesAt of [undefined, 0]) await withPane("agy", "blocked", recorded("agy-1.5.6-ask"), async (pane) => {
    let conversation = "first";
    using _selected = spyOn(agy, "agySelection").mockImplementation(async () => conversation);
    const prompt = (await card())!;
    using core = onCore(pane, PAINTS.kitty, () => { pane.screen = "Working…"; }, changesAt, () => { conversation = "second"; });
    const { status } = await answer(prompt.id, { option_index: 0 });
    expect([status, core.pressed]).toEqual(changesAt === undefined ? [200, ["enter"]] : [409, []]);
  });
});

test("answers Antigravity's question on herdr-core while its status row changes, and not once the question has", async () => {
  using _selected = spyOn(agy, "agySelection").mockResolvedValue("first");
  for (const [from, to, sent] of [["Gemini 3.8 Flash · high", "Gemini 3.8 Flash · high · 12s", ["enter"]], ["(Recommended) hello.txt", "(Recommended) world.txt", []]] as const) {
    await withPane("agy", "blocked", recorded("agy-1.5.6-ask"), async (pane) => {
      const prompt = (await card())!;
      using core = onCore(pane, PAINTS.kitty, () => { pane.screen = "Working…"; }, 0, () => { pane.screen = pane.screen.replace(from, to); });
      const { status } = await answer(prompt.id, { option_index: 0 });
      expect([to, status, core.pressed]).toEqual([to, sent.length ? 200 : 409, sent.map((key) => `${key} on ${ANOTHER}`)]);
    });
  }
});

test("presses no key into the shell under dsh-tui's panel once dsh has ended while the key's attach opens on herdr-core", async () => {
  for (const at of [0, 1]) await withPane("dsh-tui", "blocked", recorded("dsh-question-0.20.0-q1"), async (pane) => {
    const prompt = (await card())!;
    using core = onCore(pane, PAINTS.legacy, () => { pane.screen = recorded("dsh-question-0.20.0-q1-down"); }, at, () => { pane.status = "idle"; });
    const { status, code } = await answer(prompt.id, { option_index: 1 });
    expect([at, status, code, core.pressed]).toEqual([at, 409, "prompt_changed", ["down", "enter"].slice(0, at)]);
  });
});

test("goes back to Codex's earlier question at once on herdr-core, never on the card that comes up later", async () => {
  for (const changesAt of [undefined, 0]) await withPane("codex", "blocked", recorded("question-steps-codex-0.166.0-q2"), async (pane) => {
    using core = onCore(pane, PAINTS.kittyEvents, () => { pane.screen = recorded("question-steps-codex-0.166.0-q1"); }, changesAt);
    const { status } = await answer((await card())!.id, { step_back: true });
    expect([status, core.pressed]).toEqual(changesAt === undefined ? [200, ["left"]] : [409, []]);
  });
});

test.skipIf(process.platform !== "linux")("opens OmO's pending question at once on herdr-core, or not at all once it is gone", async () => {
  for (const changesAt of [undefined, 0]) await withOmo(async (pane) => {
    let at = 0;
    pane.screen = omoWidget();
    const prompt = (await card())!;
    using core = onCore(pane, PAINTS.kitty, (key) => {
      if (key === "down") at += 1;
      pane.screen = key === "enter" ? "Working…" : omoFormScreen(at);
    }, changesAt);
    const { status, code } = await answer(prompt.id, { option_index: 1 });
    expect([status, code, core.pressed]).toEqual(changesAt === undefined ? [200, undefined, ["alt+up", "down", "enter"]] : [409, "prompt_changed", []]);
  });
});

/** Each key Ovis pressed on Herdr, which presses it at once, and what it asked for besides */
const asksOf = (sending: { mock: { calls: Parameters<typeof client.paneSendKeys>[] } }) => sending.mock.calls.map(([, keys, , , , automatic, , direct]) => [keys.join(" "), { ...(automatic && { automatic }), ...(direct && { direct }) }]);

/** `count` questions of one OmO call that waits for none of them, the first `answered` of them answered already */
const omoQuestions = (count: number) => Array.from({ length: count }, (_, i) => ({ header: ["QA", "Later", "Last"][i]!, question: ["Which one?", "Another?", "And then?"][i]!, options: [{ label: "First" }, { label: "Second" }] }));
const omoPendingOf = (count: number, answered: number): string => {
  const { header, question } = omoQuestions(count)[answered]!, more = count - answered - 1;
  return omoWidget().replace("(1 unanswered)", `(${count - answered} unanswered)`).replace("QA — Which one?", `${header} — ${question}`)
    .replace(" enter to answer", `${more ? ` +${more} more question${more > 1 ? "s" : ""}\n` : ""} enter to answer`);
};
const omoFormOf = (count: number, at: number, row: number): string => omoFormScreen(row, omoQuestions(count)[at]!.question)
  .replace("→ QA    Submit", [...omoQuestions(count).map(({ header }, i) => `${i === at ? "→ " : ""}${header}${i < at ? " ✓" : ""}`), "Submit"].join("    "))
  .replace("0/1 answered", `${at}/${count} answered`);

for (const runtime of ["herdr", "herdr-core"]) test.skipIf(process.platform !== "linux").each([2, 3])(`answers an OmO call of %i questions one after the other on ${runtime}, each opened from its waiting card`, async (count) => {
  await withOmo(async (pane) => {
    const entry = JSON.parse(omoCall("q1"));
    entry.message.content[0].arguments.questions = omoQuestions(count);
    writeFileSync(pane.omo!.path, `${readFileSync(pane.omo!.path, "utf8").split("\n")[0]}\n${JSON.stringify(entry)}\n`);
    for (let at = 0; at < count; at++) {
      let row = 0;
      pane.screen = omoPendingOf(count, at);
      const takes = (key: string): void => {
        if (key === "down") row += 1;
        // answered: the form closes, as after the terminal's Esc, and the next question waits over the input box
        pane.screen = key !== "enter" ? omoFormOf(count, at, row) : at + 1 < count ? omoPendingOf(count, at + 1) : "Working…";
      };
      const prompt = (await card())!;
      expect([prompt.question, prompt.steps?.length]).toEqual([omoQuestions(count)[at]!.question, count]);
      pane.sent.length = 0;
      pane.onSent = takes;
      using core = runtime === "herdr" ? { pressed: pane.sent, [Symbol.dispose]() {} } : onCore(pane, PAINTS.kitty, takes);
      const { status, code } = await answer(prompt.id, { option_index: 1 });
      expect([at, status, code, core.pressed]).toEqual([at, 200, undefined, ["alt+up", "down", "enter"]]);
    }
  });
});

/**
 * Codex at work with questions waiting in its queue, titled `asked`: Alt+↑ opens the one titled `opens`, Enter answers it
 * and leaves the next one open, Alt+↓ closes the queue.
 */
async function withCodexQueue(asked: string[], opens: string, run: (pane: Pane, home: string, takes: (key: string) => void) => Promise<void>): Promise<void> {
  const said = "The training data is split by date, so the evaluation never sees a later example.";
  const head = `• ${said}\n• Working (40s • esc to interrupt)\n`;
  const collapsed = (waiting: number): string => waiting === 0 ? `${head}› Ask Codex to do anything\n`
    : `${head}• Queued follow-up inputs\n  ? ${waiting} question${waiting === 1 ? "" : "s"} · 35s\n    alt+↑ to answer\n› Ask Codex to do anything\n`;
  const open = (title: string, at: number, waiting: number): string => `${head}• Queued follow-up inputs\n${waiting > 1 ? `  1 of ${waiting}\n` : ""}  ${title}\n  ${at === 0 ? "›" : " "} 1. train\n  ${at === 1 ? "›" : " "} 2. test\n    3. Other\n  enter submit   ctrl+] skip   alt+↓ main prompt\n`;
  await withPane("codex", "working", collapsed(asked.length), async (pane) => {
    const home = join(pane.root, "codex");
    mkdirSync(join(home, "sessions"), { recursive: true });
    pane.cwd = pane.root;
    pane.rollout = join(home, "sessions", "rollout.jsonl");
    writeFileSync(pane.rollout, [
      { type: "session_meta", payload: { id: "original", source: "cli" } },
      { type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: said }] } },
      ...asked.map((title) => ({ type: "response_item", payload: { type: "function_call", name: "request_user_input_async", call_id: title, arguments: JSON.stringify({ questions: [{ title, options: ["train", "test"] }] }) } })),
    ].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
    let at = 0, waiting = asked.length;
    await run(pane, home, (key) => {
      if (key === "alt+up") pane.screen = open(opens, at = 0, waiting);
      if (key === "down") pane.screen = open(opens, at += 1, waiting);
      if (key === "enter") pane.screen = (waiting -= 1) === 0 ? collapsed(0) : open(asked[asked.length - waiting]!, 0, waiting);
      if (key === "alt+down") pane.screen = collapsed(waiting);
    });
  });
}

test.each([
  ["opens it and answers", ["Which split?"], "Which split?", ["alt+up", "down", "enter"], 200, 0],
  ["closes it on the next question", ["Which split?", "Which seed?"], "Which split?", ["alt+up", "down", "enter", "alt+down"], 200, 3],
  ["closes it on a question that is not the card's", ["Which split?", "Which seed?"], "Which seed?", ["alt+up", "alt+down"], 409, 1],
] as const)("presses the keys of Codex's queue at once on herdr-core, or not at all once another card shows: %s", async (_, asked, opens, keys, status, changing) => {
  for (const changesAt of [undefined, changing]) await withCodexQueue([...asked], opens, async (pane, codexHome, takes) => {
    const prompt = (await card(codexHome))!;
    using core = onCore(pane, PAINTS.kittyEvents, takes, changesAt);
    const response = await answer(prompt.id, { option_index: 1 }, { codexHome });
    expect([response.status, core.pressed]).toEqual(changesAt === undefined ? [status, [...keys]] : [changing === 0 ? 409 : status, keys.slice(0, changing)]);
  });
  await withCodexQueue([...asked], opens, async (pane, codexHome, takes) => {
    pane.onSent = takes;
    using sending = spyOn(client, "paneSendKeys");
    expect((await answer((await card(codexHome))!.id, { option_index: 1 }, { codexHome })).status).toBe(status);
    expect(asksOf(sending)).toEqual(keys.map((key) => [key, key.startsWith("alt") ? {} : { automatic: true }]));
  });
});

test.skipIf(process.platform !== "linux")("opens OmO's pending question on Herdr by the key alone", async () => {
  await withOmo(async (pane) => {
    let at = 0;
    pane.onSent = (key) => {
      if (key === "down") at += 1;
      pane.screen = key === "enter" ? "Working…" : omoFormScreen(at);
    };
    using sending = spyOn(client, "paneSendKeys");
    expect((await answer((await card())!.id, { option_index: 1 })).status).toBe(200);
    expect(asksOf(sending)).toEqual([["alt+up", {}], ["down", { automatic: true }], ["enter", { automatic: true }]]);
  });
});
