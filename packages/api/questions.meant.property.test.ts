import { Database } from "bun:sqlite";
import { expect, setSystemTime, spyOn, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { agentOf } from "../agents/index.ts";
import { asks, Asking, labelsOf, type Pane, type Request } from "../agents/opencode/drawn.fixture.ts";
import { recordings } from "../agents/recordings.ts";
import { fc } from "../protocol/property.test-helpers.ts";
import { asksToAllow, plain } from "../wire/plain.ts";
import type { Question } from "../wire/v1.ts";
import { Chats } from "./chats.ts";
import { Questions } from "./questions.ts";
import { Receipts } from "./receipts.ts";
import type { Runtime } from "./runtime.ts";
import { Talk } from "./talk.ts";
import { Turns } from "./turns.ts";

const none = (): never => { throw new Error("Only looks and types"); }, letters = (text: string): string => text.replace(/[^\p{L}\p{N}]+/gu, "");

/** What OpenCode wants to do: the call as its record has it, with `given`, all that it is given by its words, and `allows`, what an answer for from then on would allow. */
interface Wanted extends Request { call: { name: string; input: Record<string, unknown> }; /** The agent itself, a helper that it has begun, a program that it runs, or another conversation beside this one. */ who: "main" | "helper" | "program" | "other"; given: string[]; allows: string[]; files: number }
type Kind = "command" | "folder" | "page" | "file" | "patch" | "tool";
interface Wish { kind: Kind; words: string; lines: number; files: number; /** So many commands follow the first one, each of which is allowed by itself. */ chains: number; /** Its command names a file that the request beside it changes. */ names: boolean; who: Wanted["who"]; saves: boolean; /** It has the words of the one before. */ again: boolean }
/** Each has words of its own, by which a card tells it from any other, but where it is the very same again. */
function wantedOf({ kind, words, lines, files: many, chains, names, who, saves, again }: Wish, at: number): Wanted {
  const i = again ? Math.max(0, at - 1) : at;
  const files = Array.from({ length: kind === "patch" ? many : 1 }, (_, at) => `src/f${i}n${at}.ts`), [file] = files as [string], [was, is] = [`was${i} ${words}`, [`is${i} ${words}`, ...Array.from({ length: lines }, (_, at) => `more${i}n${at}`)]];
  const more = Array.from({ length: chains }, (_, at) => `do${i}n${at}`), command = [`run${i} ${words}${names ? ` src/f${i > 0 ? i - 1 : 1}n0.ts` : ""}`, ...Array.from({ length: lines }, (_, at) => `echo l${i}n${at}`), ...more.map((name) => `${name} it`)].join("\n"), url = `https://a${i}.example.com/${letters(words)}`, change = [`  1  - ${was}`, ...is.map((line, at) => `  ${at + 1}  + ${line}`)].join("\n");
  const asked = {
    command: { title: "", about: `$ ${command}`, call: { name: "shell", input: { command, description: "Does it" } }, given: command.split("\n"), allows: [`run${i} *`, ...more.map((name) => `${name} *`)] },
    folder: { title: `Access external directory ~/x${i}`, about: `Patterns\n\n- ../x${i}/*`, call: { name: "shell", input: { command: `cd .. && ls ${words}` } }, given: [`~/x${i}`], allows: [`../x${i}/*`] },
    page: { title: `WebFetch ${url}`, about: `URL: ${url}`, call: { name: "webfetch", input: { url } }, given: [url], allows: [`https://a${i}.example.com/*`] },
    file: { title: `Edit ${file}`, about: change, call: { name: "edit", input: { path: file, oldString: was, newString: is.join("\n") } }, given: [file, was, ...is], allows: ["edit"] },
    patch: { title: `Edit ${file}`, about: change, call: { name: "patch", input: { patchText: ["*** Begin Patch", ...files.flatMap((file) => [`*** Update File: ${file}`, "@@", `-${was}`, ...is.map((line) => `+${line}`)]), "*** End Patch"].join("\n") } }, given: [...files, was, ...is], allows: ["edit"] },
    tool: { title: "Call tool shop_weigh", about: "Tool: shop_weigh", call: { name: "shop_weigh", input: { parcel: `p${i} ${words}`, unit: "kg" } }, given: ["parcel", `p${i} ${words}`, "kg"], allows: ["shop_weigh"] },
  }[kind];
  return { ...asked, who, files: files.length, save: !saves ? null : asked.allows.some((one) => one.endsWith("*")) ? asked.allows : asked.allows[0]!, ...who === "other" && { from: `Another ${at}` }, isHelp: who === "helper" };
}
const wish: fc.Arbitrary<Wish> = fc.record({
  kind: fc.constantFrom<Kind>("command", "command", "folder", "page", "file", "patch", "tool"), words: fc.array(fc.string({ unit: fc.constantFrom("a", "e", "7", "한", "-"), minLength: 1, maxLength: 8 }).map((word) => `x${word}`), { minLength: 1, maxLength: 4 }).map((all) => all.join(" ")),
  lines: fc.oneof(fc.constant(0), fc.nat({ max: 14 })), files: fc.integer({ min: 1, max: 3 }), chains: fc.oneof(fc.constant(0), fc.nat({ max: 9 })), names: fc.boolean(), who: fc.constantFrom<Wanted["who"]>("main", "main", "main", "helper", "helper", "program", "other"), saves: fc.constantFrom(true, true, true, false), again: fc.constantFrom(false, false, false, true),
});

/** What comes between two looks: somebody at the PC moves the pointer, answers, or begins to write why not; a call that was allowed ends; herdr sees its agent go on; the pane gets another size. */
type Event = { does: "moves" | "answers"; to: number } | { does: "writes" | "ends" | "counts" } | { does: "size"; pane: Pane };
const pane: fc.Arbitrary<Pane> = fc.record({ columns: fc.constantFrom(84, 120, 170), rows: fc.constantFrom(24, 40), fills: fc.constantFrom(false, false, false, true) });
const event: fc.Arbitrary<Event> = fc.oneof(
  { weight: 4, arbitrary: fc.record({ does: fc.constantFrom("moves" as const, "answers" as const), to: fc.constantFrom(0, 1, 1, 1, 2) }) }, { weight: 2, arbitrary: fc.constantFrom<Event>({ does: "writes" }, { does: "ends" }, { does: "counts" }) }, { weight: 1, arbitrary: pane.map((pane): Event => ({ does: "size", pane })) });
/** What comes while an answer is on its way: behind so many of its keys, at so many looks from there. */
interface Amid { event: Event; keys: number; looks: number }
/** What happens before a look, and then who has that card, or still the one before, answers it. `loses`: this one of its keys goes nowhere. */
interface Step { events: Event[]; gives?: { option: number; isOld: boolean; amid?: Amid | undefined; loses?: number | undefined } | undefined }
const step: fc.Arbitrary<Step> = fc.record({
  events: fc.array(event, { maxLength: 3 }), gives: fc.option(fc.record({ option: fc.nat({ max: 2 }), isOld: fc.constantFrom(false, false, true), amid: fc.option(fc.record({ event, keys: fc.nat({ max: 3 }), looks: fc.integer({ min: 1, max: 4 }) }), { nil: undefined }), loses: fc.option(fc.nat({ max: 2 }), { nil: undefined, freq: 1 }) }), { nil: undefined }),
});
/** Where the record of the agent names the helper that it has begun: in the answer that is written now, in one before that, nowhere, or in that of another helper. */
type Begun = "now" | "before" | "nowhere" | "within";
const one = (kind: Kind, more: Partial<Wish> = {}): Wish => ({ kind, words: "xa", lines: 0, files: 1, chains: 0, names: false, who: "main", saves: true, again: false, ...more }), WIDE: Pane = { columns: 120, rows: 40, fills: false }, MOVES: Event = { does: "moves", to: 1 }, ANSWERS: Event = { does: "answers", to: 0 };
const SHOWS = "Shows first what that allows";

test("whatever comes between two looks, another call, another conversation or a pointer that covers what is asked, a card has all of the request that waits now or says what it may lack, and an answer goes only to the very request whose words stood on it (#4515, #8957)", async () => {
  const folder = mkdtempSync(join(tmpdir(), "meant-")), said = "Please weigh the parcels.";
  let now = Date.UTC(2026, 11, 1), record = "", stores = 0;
  using _slept = spyOn(Bun, "sleep").mockImplementation(async (ms) => { setSystemTime(now += 4 * Number(ms)); });
  using _of = spyOn(agentOf("opencode")!.records!, "of").mockImplementation(async () => [record]);
  try {
    await fc.assert(fc.asyncProperty(fc.array(wish, { minLength: 1, maxLength: 3 }), fc.boolean(), fc.constantFrom<Begun>("now", "before", "nowhere", "within"), fc.nat({ max: 4 }), pane, fc.array(step, { minLength: 1, maxLength: 4 }), async (wishes, together, begun, behind, size, steps) => {
      const all = wishes.map(wantedOf), app = new Asking(all, size), runs = new Set<number>(), file = join(folder, `${stores++}.db`);
      using store = new Database(file);
      store.run("PRAGMA synchronous = OFF");
      store.run("CREATE TABLE session_v2 (id TEXT, revert TEXT, directory TEXT, parent_id TEXT)");
      store.run("CREATE TABLE session_message (id TEXT, session_id TEXT, type TEXT, seq INTEGER, data TEXT)");
      const tool = (id: string, name: string, input: object, isOpen: boolean, more = {}): object => ({ type: "tool", id, name, state: { status: isOpen ? "running" : "completed", input, content: [], ...more } });
      /** As each of its helpers: that goes on in the background, as a conversation of its own. */
      const helper = (as: string): object => tool(`h${as}`, "subagent", { agent: "general", prompt: "Weigh them" }, false, { metadata: { status: "running", sessionID: as } }), hasHelper = all.some(({ who }) => who === "helper"), child = begun === "within" ? "ses_3" : "ses_2";
      const says = (session: string, seq: number, type: string, data: object): void => void store.run("INSERT INTO session_message VALUES (?, ?, ?, ?, ?)", [`${session}_${seq}`, session, type, seq, JSON.stringify(data)]);
      for (const [id, of] of [["ses_1", null], ["ses_2", "ses_1"], ...begun === "within" ? [["ses_3", "ses_2"]] : []]) { store.run("INSERT INTO session_v2 VALUES (?, NULL, '/shop', ?)", [id!, of!]); says(id!, 1, "user", { text: said }); says(id!, 3, "assistant", { time: {}, content: [] }); for (let at = 0; at < behind; at++) says(id!, 4 + at, "agent-switched", { agent: "build" }); }
      if (hasHelper && begun === "before") says("ses_1", 2, "assistant", { time: { completed: 1 }, content: [helper("ses_2")] });
      record = `${file}#ses_1`;
      /** The calls that wait or run. What a program or another conversation calls is in no record that is read here. */
      const opens = (): number[] => all.flatMap(({ who }, i) => (who === "main" || who === "helper") && (i === app.now || runs.has(i) || (together && i > app.now)) ? [i] : []), isRun = (): boolean => all.some(({ who }, i) => who === "program" && i >= app.now);
      const writes = (): void => {
        const callsOf = (whose: Wanted["who"]): object[] => all.flatMap(({ who, call }, i) => who === whose && (i < app.now || opens().includes(i)) ? [tool(`c${i}`, call.name, call.input, opens().includes(i))] : []);
        const now = { ses_1: [...hasHelper && (begun === "now" || begun === "within") ? [helper("ses_2")] : [], ...callsOf("main"), ...all.some(({ who }) => who === "program") ? [tool("p", "execute", { code: "for (const one of all) await tools[one.tool](one)" }, isRun())] : []], ses_2: begun === "within" ? [helper("ses_3")] : [], [child]: callsOf("helper") };
        for (const [id, content] of Object.entries(now)) store.run("UPDATE session_message SET data = ? WHERE session_id = ? AND seq = 3", [JSON.stringify({ time: {}, content }), id]);
      };
      writes();
      let mark = 1, amid: Amid | undefined, loses = Infinity, keys = 0, isOurs = false;
      const ours: Asking["took"] = [];
      const took = (does: () => void): void => { const before = app.took.length; does(); const [one] = app.took.slice(before); if (one) { if (one.label !== "Reject") runs.add(one.request); if (isOurs) ours.push(one); writes(); } };
      const happens = (event: Event): void => {
        if (event.does === "counts") mark++; else if (event.does === "writes") app.type({ text: "Ask first" });
        else if (event.does === "ends") { runs.clear(); writes(); } else if (event.does === "size") app.pane = event.pane;
        else if ("to" in event && all[app.now] && app.why === null) { app.at = event.to % labelsOf(all[app.now]!).length; if (event.does === "answers") took(() => { app.type({ key: "enter" }); if (app.why !== null) app.type({ key: "enter" }); }); }
      };
      const runtime: Runtime = {
        kind: "herdr", read: none, open: none, change: none, watched: none, seen: none, history: async () => `${said}\n${Bun.stripANSI(app.screen())}`,
        screen: async () => { if (amid && keys === amid.keys && --amid.looks === 0) { happens(amid.event); amid = undefined; } return app.screen(); },
        state: async () => ({ agent: "opencode", status: all[app.now] ? "blocked" : "working", mark: `t.${mark}`, since: null }), running: async () => ({ folder: "/shop", processes: [{ pid: 2 ** 30, argv: ["opencode"] }], session: record, held: () => record }),
        type: async (_, input) => { if (keys++ === loses) return; isOurs = true; try { took(() => app.type(input as { key: string })); } finally { isOurs = false; } },
      };
      const chats = new Chats(runtime), questions = new Questions(runtime, chats), talk = new Talk(runtime, questions, chats, new Receipts(null), new Turns());
      /** What this one is given that the card does not have. */
      const lacks = (card: Question, i: number): string[] => { const has = letters(`${card.text}\n${card.about ?? ""}`), { given, from = "" } = all[i]!; return [...given, from].filter((words) => !has.includes(letters(words))); };
      /** It says under the answer that allows it that other files may change too. */
      const hinted = ({ options }: Question): boolean => options[0]?.detail?.endsWith(", …") === true;
      let card: Question | null = null, isOf: Wanted | null = null;
      for (const { events, gives } of steps) {
        for (const event of events) happens(event);
        setSystemTime(now += 1_000);
        const old = card, wasOf = isOf, asked = all[app.now];
        isOf = asked ?? null;
        card = (await questions.look("a"))!.question;
        if (!asked || app.why !== null) { expect(card === null || card.text.startsWith("Tell OpenCode")).toBe(true); continue; }
        // a file is named, so that the call which changes it is known among others too
        const labels = labelsOf(asked), covers = labels[app.at] === "Always allow", isKnown = (asked.who === "main" || asked.who === "helper") && !isRun() && opens().every((i) => i === app.now || (asked.title.startsWith("Edit ") && !all[i]!.given.includes(asked.given[0]!))), { grows, left } = asks(asked.title, asked.about, app.pane, app.at, asked);
        // it is there wherever the box or the record tells all, and has what they tell
        const isThere = card!.options.length > 0;
        if ((isKnown && (covers || !asked.title.startsWith("Access "))) || (grows && !covers && !asked.title.startsWith("Call tool "))) expect([asked, card!.options.map(({ label }) => label)]).toEqual([asked, labels]);
        if (isThere) {
          expect([asked.title, hinted(card!) && asked.title.startsWith("Edit ") ? [] : lacks(card!, app.now), isKnown && hinted(card!)]).toEqual([asked.title, [], false]);
          const always = card!.options.find(({ label }) => label === "Always allow");
          // it is no answer here where the list of what it allows may go on, and one wherever all of that is seen to stand there. Empty rows say nothing of folders, whose names may have some
          if (always && covers) expect([always.detail, always.away ? [] : asked.allows.filter((one) => !letters(always.detail!).includes(letters(one))), always.away === true && (grows || (app.pane.fills === true && left >= 2 && !asked.title.startsWith("Access ")))]).toEqual([always.detail, [], false]);
          else if (always) expect(always.detail).toBe(SHOWS);
          // a phone that is locked shows no more than that
          if (hinted(card!)) expect(plain(card!)).toBeNull();
        } else expect(card!.screen).toBeDefined();
        const given = gives?.isOld && old ? old : card!, option = gives && given.options[gives.option % given.options.length];
        if (!option) continue;
        amid = gives.amid && { ...gives.amid };
        [loses, keys] = [gives.loses ?? Infinity, 0];
        ours.length = 0;
        const isShown = option.detail === SHOWS, { result } = await talk.answer("a", { request: crypto.randomUUID(), question: given.id, options: [option.id], text: null }), disturbed = given !== card || (gives.amid !== undefined && amid === undefined) || loses < keys || /* herdr says nothing new, and the same words stand there again */ wishes[app.now]?.again === true || /* its call does not say it in these words */ (covers && asked.title.startsWith("Access "));
        // each that it was given to is the one that this card was made for, or asks the very same, and got what was chosen there, without a word that somebody else has begun. The card has all of it
        const meant = (given === old ? wasOf : isOf)!, wordsOf = ({ title, about, given, from }: Wanted): unknown[] => [title, about, given, from];
        for (const { request, label, why } of ours) expect([wordsOf(all[request]!), label, why || null, hinted(given) && meant.title.startsWith("Edit ") ? [] : lacks(given, request), isShown]).toEqual([wordsOf(meant), option.label, null, [], false]);
        expect([result, ours.length <= (result === "unclear" || (result === "delivered" && !isShown) ? 1 : 0)]).toEqual([result, true]);
        if (result === "delivered" && !isShown) expect([option.label, ours.length]).toEqual([option.label, 1]);
        // or it stands there now what that would allow
        if (result === "delivered" && isShown && (!gives.amid || amid)) expect(labels[app.at]).toBe(option.label);
        amid = undefined;
        if (option.away) expect([disturbed ? "refused" : result, keys]).toEqual(["refused", 0]);
        else if (!disturbed) expect([option.label, result]).toEqual([option.label, "delivered"]);
      }
    }), { numRuns: 45, examples: [
      // the pointer is on the answer for from then on at the second request, and the first one still runs, or has ended
      [[one("command"), one("command")], false, "now", 0, WIDE, [{ events: [] }, { events: [ANSWERS, MOVES], gives: { option: 1, isOld: false } }]],
      [[one("command"), one("command")], false, "now", 0, WIDE, [{ events: [] }, { events: [ANSWERS, { does: "ends" }, MOVES], gives: { option: 1, isOld: true } }]],
      // it came there while somebody read the card, who has not seen what that answer allows
      [[one("command")], false, "now", 0, WIDE, [{ events: [] }, { events: [MOVES], gives: { option: 1, isOld: true } }]],
      // or it is there from the beginning, and what it covers is seen on the way to another answer
      [[one("file"), one("command")], true, "now", 0, WIDE, [{ events: [MOVES], gives: { option: 0, isOld: false } }]],
      [[one("command")], false, "now", 0, WIDE, [{ events: [MOVES], gives: { option: 0, isOld: false } }]], [[one("folder")], false, "now", 0, WIDE, [{ events: [MOVES], gives: { option: 0, isOld: false } }]], [[one("folder")], false, "now", 0, WIDE, [{ events: [] }, { events: [MOVES], gives: { option: 0, isOld: false } }]], [[one("folder")], false, "now", 0, { ...WIDE, fills: true }, [{ events: [] }, { events: [MOVES] }]],
      [[one("command"), one("command", { who: "other", again: true })], false, "now", 0, WIDE, [{ events: [] }, { events: [ANSWERS], gives: { option: 0, isOld: true } }]],
      // the card of before has all the words of the request that stands there now, and one line more
      [[one("command", { lines: 1 }), one("command", { again: true })], false, "now", 0, WIDE, [{ events: [] }, { events: [ANSWERS], gives: { option: 0, isOld: true } }]],
      [[one("tool", { who: "other" }), one("tool")], true, "now", 0, WIDE, [{ events: [] }]], [[one("tool", { who: "program" }), one("tool")], true, "now", 0, WIDE, [{ events: [] }]],
      // a helper in the background asks for the like of what the agent itself does, whether its record names that one, or that of another helper
      [[one("tool", { who: "helper" }), one("tool")], true, "now", 0, WIDE, [{ events: [] }]], [[one("tool"), one("tool", { who: "helper" })], false, "within", 0, WIDE, [{ events: [] }, { events: [ANSWERS] }]],
      [[one("command"), one("command", { who: "helper" })], false, "nowhere", 0, WIDE, [{ events: [] }, { events: [ANSWERS, MOVES], gives: { option: 1, isOld: true } }]],
      [[one("command", { who: "helper" })], false, "now", 0, WIDE, [{ events: [], gives: { option: 2, isOld: false } }]], [[one("command", { who: "helper" })], false, "now", 0, WIDE, [{ events: [], gives: { option: 2, isOld: false, amid: { event: { does: "writes" }, keys: 2, looks: 2 } } }]],
      [[one("file", { lines: 14 })], false, "now", 0, WIDE, [{ events: [], gives: { option: 0, isOld: false } }]], [[one("patch", { files: 3 }), one("command", { who: "program" })], false, "now", 0, WIDE, [{ events: [], gives: { option: 0, isOld: false } }]],
      [[one("patch", { files: 2 }), one("file", { again: true })], true, "now", 0, WIDE, [{ events: [] }]],
      [[one("command")], false, "now", 0, WIDE, [{ events: [], gives: { option: 1, isOld: false } }, { events: [], gives: { option: 1, isOld: false } }]], [[one("command")], false, "now", 0, WIDE, [{ events: [], gives: { option: 0, isOld: false, loses: 0 } }]], [[one("command")], false, "now", 0, WIDE, [{ events: [], gives: { option: 1, isOld: false, loses: 0 } }]],
      [[one("page")], false, "now", 0, { ...WIDE, fills: true }, [{ events: [] }]],
      // three rows of other kinds stand behind the answer in which that helper calls it
      [[one("tool", { who: "helper" }), one("tool")], true, "now", 3, WIDE, [{ events: [] }]],
      // a command of the agent names the file that a helper of it changes, by a change that has no room there, or by a patch of two
      [[one("file", { who: "helper", lines: 14 }), one("command", { names: true })], true, "now", 0, WIDE, [{ events: [] }]], [[one("command", { names: true }), one("patch", { who: "helper", files: 2 })], false, "now", 0, WIDE, [{ events: [] }, { events: [ANSWERS] }]],
      // it would allow six commands for good, of which the box shows three, or all where it fills the screen
      [[one("command", { chains: 5 })], false, "now", 0, WIDE, [{ events: [], gives: { option: 1, isOld: false } }, { events: [], gives: { option: 1, isOld: false } }, { events: [], gives: { option: 0, isOld: false } }]], [[one("command", { chains: 5 })], false, "now", 0, { ...WIDE, fills: true }, [{ events: [MOVES], gives: { option: 1, isOld: false } }]],
    ] });
  } finally { setSystemTime(); rmSync(folder, { recursive: true, force: true }); }
});

/** The recorded approvals of each agent, whole and with only their lowest rows. */
const approvals = new Map(recordings().flatMap(({ agent, file }) => {
  const screen = /\.(?:txt|ansi)$/.test(file) ? readFileSync(file, "utf8").trimEnd() : "", asked = screen && agent.question?.(screen);
  return asked && !asked.prose && asksToAllow(asked) ? [[`${agent.id}: ${basename(file)}`, { agent: agent.id, rows: screen.split("\n") }] as const] : [];
}));

test("what a card says of an approval stands on the screen now, and is not kept from the approval that stood there before, however low the pane is by then (#8957)", async () => {
  const pair = fc.constantFrom(...approvals.keys()).chain((one) => fc.tuple(fc.constant(one), fc.constantFrom(...[...approvals.keys()].filter((name) => approvals.get(name)!.agent === approvals.get(one)!.agent))));
  try {
    await fc.assert(fc.asyncProperty(pair, fc.integer({ min: 4, max: 30 }), async ([before, after], high) => {
      const { agent, rows } = approvals.get(before)!, low = approvals.get(after)!.rows.slice(-high).join("\n"), cardOf = async (...screens: string[]): Promise<Question | null> => {
        let screen = "", now = Date.UTC(2026, 11, 1), card: Question | null = null;
        const runtime = { kind: "herdr", state: async () => ({ agent, status: "blocked", mark: "t.1", since: 1 }), screen: async () => screen, history: async () => "", running: async () => ({ folder: "/none", session: null, processes: [{ pid: 7, argv: [agent] }] }) } as unknown as Runtime, questions = new Questions(runtime, new Chats(runtime));
        for (screen of screens) { setSystemTime(now += 1_000); card = (await questions.look("a"))?.question ?? null; }
        return card;
      };
      const kept = await cardOf(rows.join("\n"), low), own = await cardOf(low);
      if (kept && kept.options.length > 0) expect([kept.text, kept.about]).toEqual([own?.text ?? "", own?.about ?? null]);
    }), { numRuns: 80, examples: [[["agy: 1.5.19-edit-file.txt", "agy: 1.6.3-edit.ansi"], 6]] });
  } finally { setSystemTime(); }
});
