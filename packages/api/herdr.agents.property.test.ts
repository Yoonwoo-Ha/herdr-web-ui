import { expect, it, setSystemTime, spyOn } from "bun:test";
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGENTS, agentOf } from "../agents/index.ts";
import { OPTIONS } from "../agents/options.fixture.ts";
import { BESIDE, FED, FRONTS, LAUNCHERS, LIKE_OMO, OTHERS, SERVES, STARTS, TOLD, WORDS } from "../agents/starts.fixture.ts";
import { fc } from "../protocol/property.test-helpers.ts";
import type { Status } from "../wire/v1.ts";
import * as activities from "./activity.ts";
import { Chats } from "./chats.ts";
import { herdr } from "./herdr.ts";
import { List } from "./list.ts";
import { Questions } from "./questions.ts";
import { Receipts } from "./receipts.ts";
import { pasted, type Runtime } from "./runtime.ts";
import { Talk } from "./talk.ts";
import { type Told, telling, whoFor } from "./told.fixture.ts";
import { Turns } from "./turns.ts";

const start = fc.constantFrom(...STARTS), omo = fc.constantFrom(...STARTS.filter(({ id }) => id === "omo")), front = fc.constantFrom(...FRONTS), other = fc.constantFrom(...OTHERS), beside = fc.tuple(fc.subarray([...BESIDE], { maxLength: 3 }), fc.array(other, { maxLength: 1 })).map((all) => all.flat()), word = fc.constantFrom(...TOLD);
/** Each reading asks herdr for all panes at once, so a dozen of them are hundreds of panes. */
const many = <One>(pane: fc.Arbitrary<One>): fc.Arbitrary<One[]> => fc.array(pane, { minLength: 1, maxLength: 40, size: "max" }), RUNS = { numRuns: 12 };
/** As everybody who asks has it. A program that nobody here knows has its name in the list alone. */
const all = (told: string | null) => { const id = agentOf(WORDS[told!] ?? told!)?.id ?? null; return { list: id ?? told, chat: id, card: id }; };
const seen = async (panes: readonly Told[], windows = false) => { using there = telling("herdr", panes); return await whoFor(herdr(there.socket, undefined, windows), there.ids); };
const recorded = (name: string): string => readFileSync(new URL(`../agents/omo/recordings/5.1.188-${name}-56.ansi`, import.meta.url), "utf8");
const TITLE = "OmO - Fix the login - shop", SHELL = ["C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe"];

it("goes by the agent that has a pane's terminal in the list, the chat and its cards alike, however it was started, whatever works for it there and whatever herdr calls it (#287, #2310, #2322, #224, #3684, #4225)", async () => {
  const pane = fc.record({ told: word, agent: start, front, beside, title: fc.constantFrom("", TITLE, "✳ Fix the login", "~/shop") });
  const one: typeof pane extends fc.Arbitrary<infer One> ? One : never = { told: "claude", agent: { id: "omo", argv: ["omo"] }, front: [], beside: [FED["claude"]![0]!], title: TITLE }, gentle = STARTS.find(({ argv }) => argv[1]?.includes("gentle-shell"))!;
  await fc.assert(fc.asyncProperty(many(pane), async (panes) => {
    expect(await seen(panes.map(({ told, agent, front, beside, title }) => ({ told, title, commands: [...front, agent.argv, ...beside] })))).toEqual(panes.map(({ agent }) => all(agent.id)));
  }), { ...RUNS, examples: [[[one]], [[{ ...one, told: null, beside: [] }]], [[{ ...one, told: null, agent: { id: "codex", argv: ["codex"] }, front: [LAUNCHERS[0]!], beside: [], title: "" }]], [[{ ...one, told: "gentle-shell", agent: gentle, beside: [], title: "π - shop" }]]] });
}, 60_000);

it("takes herdr's word where no command is an agent's, whatever names stand in it, and nobody where that is the word of a program which another one feeds (#2310, #2322, #8900)", async () => {
  const pane = fc.record({ told: word, first: fc.oneof(fc.constantFrom(...LAUNCHERS), other), beside }), like = LIKE_OMO.map((first): typeof pane extends fc.Arbitrary<infer One> ? One : never => ({ told: null, first, beside: [] }));
  await fc.assert(fc.asyncProperty(many(pane), async (panes) => {
    expect(await seen(panes.map(({ told, first, beside }) => ({ told, commands: [first, ...beside] })))).toEqual(panes.map(({ told, beside }) => all(FED[all(told).chat!]?.some((argv) => beside.includes(argv)) ? null : told)));
  }), { numRuns: 10, examples: [[like]] });
}, 60_000);

it("finds the script of an agent behind whatever options node, bun and Python have before it and whatever their values are, nobody where that is code, and no server of an agent in a value of its own options (#8900)", async () => {
  // each of these words says something in another place
  const ids = AGENTS.map(({ id }) => id), value = fc.constantFrom(...ids, "/usr/bin/codex", "C:\\bin\\claude.exe", "serve", "acp", "exec", "mcp", "app-server", "stream-json", "rpc", "1", "./loader.js", "a=b");
  const given = (names: readonly string[], joins = true) => fc.tuple(fc.constantFrom(...names), value, fc.boolean()).map(([name, value, joined]) => joins && joined && name.startsWith("--") ? [`${name}=${value}`] : [name, value]);
  const some = (one: fc.Arbitrary<string[]>, maxLength = 4) => fc.array(one, { maxLength }).map((all) => all.flat()), PROGRAMS = { node: ["node", "/usr/bin/nodejs", "C:\\nvm\\node.exe"], bun: ["bun", "/home/sam/.bun/bin/bun"], python3: ["python3", "/srv/venv/bin/python3.12"] };
  const runtime = fc.constantFrom("node", "bun", "python3").chain((name) => fc.record({
    program: fc.constantFrom(...PROGRAMS[name]), before: some(fc.oneof(fc.constantFrom(...OPTIONS[name].flags).map((flag) => [flag]), given(OPTIONS[name].valued, name !== "python3"))),
    code: fc.option(fc.constantFrom(...OPTIONS[name].code), { freq: 4 }), ends: fc.constantFrom([], [], ["--"]),
  }));
  const own = given(["--append-system-prompt", "--model", "--add-dir", "-C"]), said = fc.oneof(value.map((value) => ["resume", value]), fc.constantFrom([], ["--verbose"], ["serve the files"], ["exec it"], ["--", "serve"], ["--", "--acp"], ["--", "app-server"]));
  const command = fc.oneof(fc.constant(null), runtime).chain((by) => fc.record({ by: fc.constant(by), id: fc.constantFrom(...ids), own: some(own, 3), said })).map(({ by, id, own, said }) => ({ id, is: by?.code ? "code" : "typed to", argv: [...by ? [by.program, ...by.before, ...by.code ?? by.ends] : [], `/usr/local/bin/${id}`, ...own, ...said] }));
  // Hermes as its installer starts it, which is code
  const installed = STARTS.find(({ id, argv }) => id === "hermes" && argv.at(-2) === "-c")!.argv;
  const server = fc.constantFrom(...Object.entries(SERVES).flatMap(([id, all]) => all.map((words) => ({ id, words })))).chain(({ id, words }) => fc.tuple(some(own, 2), some(own, 2)).map(([before, after]) => ({ id, is: "fed", argv: [...id === "hermes" ? installed : [id], ...before, ...words, ...after] })));
  await fc.assert(fc.asyncProperty(many(fc.record({ told: word, front, one: fc.oneof({ arbitrary: command, weight: 4 }, server) })), async (panes) => {
    // the first one there has the terminal in any case
    expect(await seen(panes.map(({ told, front, one }) => ({ told, commands: [...front, one.argv] })))).toEqual(panes.map(({ told, front, one: { id, is } }) => all(is === "code" ? told : is === "fed" && front.length > 0 ? all(told).chat === id ? null : told : id)));
  }), { ...RUNS, examples: [
    [[{ told: "codex", front: [], one: { id: "codex", is: "typed to", argv: ["node", "--title", "claude", "/x/node_modules/@openai/codex/bin/codex.js"] } }]],
    [[{ told: null, front: [], one: { id: "codex", is: "typed to", argv: ["node", "--experimental_loader", "/x/claude", "/usr/bin/codex"] } }]],
    [[{ told: null, front: [], one: { id: "codex", is: "code", argv: ["node", "--eval=setInterval(()=>{},1000)", "/usr/bin/codex"] } }]],
    [[{ told: null, front: [], one: { id: "claude", is: "code", argv: ["python3", "-", "/usr/bin/claude"] } }]],
    [[{ told: "claude", front: [["sh", "start.sh"]], one: { id: "claude", is: "typed to", argv: ["claude", "--append-system-prompt", "serve"] } }]],
    [[{ told: "claude", front: [["sh", "start.sh"]], one: { id: "codex", is: "typed to", argv: ["codex", "resume", "exec"] } }]],
    [[{ told: "codex", front: [["sh", "start.sh"]], one: { id: "codex", is: "typed to", argv: ["codex", "resume", "serve"] } }]],
    [[{ told: "claude", front: [["sh", "start.sh"]], one: { id: "claude", is: "typed to", argv: ["claude", "--", "--acp"] } }]],
    [[{ told: "hermes", front: [["nvim"]], one: { id: "hermes", is: "fed", argv: [...installed, "acp"] } }]],
  ] });
}, 60_000);

it("tells OmO from Pi and from Claude by the title of its terminal where herdr names only the shell, as on Windows (#4044, #7286)", async () => {
  const names = fc.string({ unit: "grapheme", maxLength: 12 }), title = fc.oneof(fc.tuple(fc.constantFrom("OmO", "π"), names).map(([sign, name]) => `${sign} - ${name}${name && " - "}shop`), names.map((name) => `✳ OmO - ${name}`));
  await fc.assert(fc.asyncProperty(many(fc.record({ told: word, title })), async (panes) => {
    expect(await seen(panes.map((one) => ({ ...one, commands: [SHELL] })), true)).toEqual(panes.map(({ told, title }) => all(title.startsWith("OmO - ") && ["pi", "claude"].includes(all(told).chat!) ? "omo" : told)));
  }), { ...RUNS, examples: [[[{ told: "pi", title: TITLE }]]] });
}, 60_000);

it("delivers a message to an OmO at rest, as words also where it begins with a \"!\", whatever herdr calls it and however it was started (#7286, #2186)", async () => {
  const line = (words: string): string => recorded("draft").replace("a word for you", () => words);
  const screen = ([paste, enter]: readonly string[]): string => { const words = paste?.slice(6, -6) ?? ""; return enter ? `${words}\n\n${line("")}` : line(words); };
  const started = fc.record({ told: word, commands: fc.tuple(front, omo, beside).map(([before, { argv }, after]) => [...before, argv, ...after]) }), hidden = fc.record({ told: fc.constantFrom("pi", "claude", "gentle-shell"), commands: fc.constant([SHELL]) });
  const text = fc.tuple(fc.constantFrom("", "!", "!!"), fc.stringMatching(/^[a-z]{2,8}( [a-z가-힣]{1,8}){1,4}$/)).map((parts) => parts.join(""));
  await fc.assert(fc.asyncProperty(fc.array(fc.record({ pane: fc.oneof(started, hidden), text }), { minLength: 20, maxLength: 20 }), async (sent) => {
    using there = telling("herdr", sent.map(({ pane }) => ({ ...pane, title: TITLE, screen })));
    const runtime = herdr(there.socket, undefined, false), chats = new Chats(runtime), talk = new Talk(runtime, new Questions(runtime, chats), chats, new Receipts(null), new Turns());
    const got = await Promise.all(sent.map(({ text }, at) => talk.message(there.ids[at]!, { request: crypto.randomUUID(), text, files: [], conversation: null })));
    expect(got.map(({ result }, at) => [result, ...there.typed[at]!])).toEqual(sent.map(({ text }) => ["delivered", pasted(text.startsWith("!") ? `\u200b${text}` : text), "enter"]));
    // one that never comes to its line is waited for each time
  }), { numRuns: 3, endOnFailure: true });
}, 60_000);

it("keeps a message for an OmO at work in its own queue, and stops it, whatever herdr calls it (#287)", async () => {
  const working = recorded("working"), rest = recorded("draft").replace("a word for you", ""), said = "Go on with the login", line = working.replace(/(❯\S*) (?=[^❯]*$)/, `$1 ${said}`);
  // the key for the queue leaves the words above the line, and the one that stops it an agent at rest
  const screen = ([first, key]: readonly string[]): string => first === "esc" ? rest : key ? `${said}\n\n${working}` : first ? line : working;
  // what it tells herdr itself goes by the name of Pi, or by one that nobody here knows. What herdr says of any other is not its own
  const tells = (told: string | null): boolean => ["pi", "omo", null].includes(all(told).chat);
  await fc.assert(fc.asyncProperty(fc.array(fc.record({ told: word, agent: omo, stops: fc.boolean() }), { minLength: 20, maxLength: 20 }), async (panes) => {
    using there = telling("herdr", panes.map(({ told, agent }) => ({ told, commands: [agent.argv, FED["claude"]![0]!], title: TITLE, screen, status: (typed) => tells(told) && typed[0] !== "esc" ? "working" : "idle" })));
    const runtime = herdr(there.socket, undefined, false), chats = new Chats(runtime), talk = new Talk(runtime, new Questions(runtime, chats), chats, new Receipts(null), new Turns()), request = crypto.randomUUID();
    const got = await Promise.all(panes.map(({ stops }, at) => stops ? talk.stop(there.ids[at]!, { request: `${request}${at}` }) : talk.message(there.ids[at]!, { request: `${request}${at}`, text: said, files: [], conversation: null })));
    expect(got.map(({ result }, at) => [result, ...there.typed[at]!])).toEqual(panes.map(({ stops }) => stops ? ["delivered", "esc"] : ["delivered", pasted(said), "alt+enter"]));
  }), { numRuns: 3, endOnFailure: true });
}, 60_000);

it("follows whoever comes and goes in a pane, at once where herdr says something else of it and soon where it does not, and nobody has another answer meanwhile (#2424)", async () => {
  // a launcher that is there first, and a program that herdr has no word for, or only once a Claude works for it
  const step = fc.record({ told: fc.constantFrom(null, "pi", "claude", "codex"), agent: fc.option(start, { freq: 5 }), front, beside, title: fc.constantFrom("", TITLE, "✳ Fix the login"), change: fc.nat(2), after: fc.constantFrom(300, 1_000, 2_500, 12_000) });
  try {
    await fc.assert(fc.asyncProperty(fc.array(step, { minLength: 2, maxLength: 8 }), async (steps) => {
      const pane: Told = { told: null, commands: [SHELL] };
      using there = telling("herdr", [pane]);
      const runtime = herdr(there.socket, undefined, false), chats = new Chats(runtime), questions = new Questions(runtime, chats), list = new List(runtime, "desk", 1_000, chats, questions), [id] = there.ids as [string];
      let time = Date.parse("2026-12-30T10:00:00Z"), last = "", bare = false;
      for (const { agent, front, beside, after, ...said } of steps) {
        Object.assign(pane, said, { commands: agent ? [...front, agent.argv, ...beside] : [SHELL] });
        setSystemTime(time += after);
        await list.refresh();
        const seen = { list: list.pane(id)!.agent?.id ?? null, chat: (await chats.find(id)).agent?.id ?? null, card: (await questions.look(id))?.agent?.id ?? null }, now = JSON.stringify([said.told, said.told && said.change, said.title.replace("✳ ", "")]);
        expect(seen).toEqual(all(seen.list));
        // of a shell alone herdr's word is all there is, and that may come a moment before the shell gives way to its program
        if (after > (said.told ? 10_000 : 2_000) || now !== last || bare) expect(seen).toEqual(all(agent ? agent.id : said.title === TITLE && ["pi", "claude"].includes(said.told!) ? "omo" : said.told));
        [last, bare] = [now, !agent && said.told !== null];
      }
    }), { numRuns: 25, examples: [[[null, { id: "omo", argv: ["omo"] }].map((agent) => ({ told: "claude" as const, agent, front: [], beside: [], title: "" as const, change: 0, after: 300 as const }))]] });
  } finally { setSystemTime(); }
}, 60_000);

it("tells all other panes as they are while herdr cannot say what runs in one, and that one as it was for as long as its terminal and herdr's word are the same (#8900)", async () => {
  const pane = fc.record({ told: fc.constantFrom(null, "pi", "claude", "newcomer"), agent: fc.option(start, { freq: 5 }), title: fc.constantFrom("", TITLE), change: fc.nat(2), unread: fc.boolean(), term: fc.constantFrom("a", "a", "b") });
  const steps = fc.integer({ min: 2, max: 5 }).chain((panes) => fc.array(fc.array(pane, { minLength: panes, maxLength: panes }), { minLength: 2, maxLength: 5 }));
  const one: typeof pane extends fc.Arbitrary<infer One> ? One : never = { told: "newcomer", agent: null, title: "", change: 0, unread: false, term: "a" }, two: typeof one = { ...one, told: "claude", agent: { id: "claude", argv: ["claude"] } };
  try {
    await fc.assert(fc.asyncProperty(steps, async (steps) => {
      const panes: Told[] = steps[0]!.map(() => ({ told: null, commands: [] })), known: { of: string; who: string | null }[] = [];
      using there = telling("herdr", panes);
      const runtime = herdr(there.socket, undefined, false), list = new List(runtime, "desk", 1_000);
      let time = Date.parse("2026-12-30T10:00:00Z");
      for (const step of steps) {
        const now = step.map(({ agent, term, ...said }, at) => {
          Object.assign(panes[at]!, said, { term: `${term}${at}`, commands: [agent?.argv ?? ["/bin/zsh"]] });
          // of a shell alone, and where nothing can be read, there is herdr's word, and the title
          const { told, title, unread } = said, of = `${term} ${told}`, word = title === TITLE && ["pi", "claude"].includes(told!) ? "omo" : told;
          if (!unread) known[at] = { of, who: agent ? agent.id : word };
          return known[at]?.of === of ? known[at].who : word;
        });
        setSystemTime(time += 12_000);
        await list.refresh();
        expect(await Promise.all(there.ids.map(async (id) => [list.pane(id)?.agent?.id ?? null, (await runtime.state(id))?.agent ?? null]))).toEqual(now.map((who) => [all(who).list, all(who).list]));
      }
    }), { numRuns: 30, examples: [[[[one, two], [{ ...one, told: null, unread: true }, { ...two, told: "codex", agent: { id: "codex", argv: ["codex"] } }]]]] });
  } finally { setSystemTime(); }
}, 60_000);

it("has a question of OmO stay the same one while the Claude that works for it comes and goes, so that an answer goes to it (#287, #2424)", async () => {
  const step = fc.record({ told: fc.constantFrom("claude", null), status: fc.constantFrom<Status[]>("idle", "blocked", "done", "unknown", "working"), change: fc.nat(9), beside: fc.subarray([FED["claude"]![0]!]) });
  try {
    await fc.assert(fc.asyncProperty(fc.array(step, { minLength: 2, maxLength: 8 }), async (steps) => {
      const pane: Told = { told: "claude", commands: [], title: "? Which one", screen: () => recorded("one") };
      using there = telling("herdr", [pane]);
      const runtime = herdr(there.socket, undefined, false), chats = new Chats(runtime), questions = new Questions(runtime, chats), list = new List(runtime, "desk", 1_000, chats, questions), asked = new Set<string | undefined>();
      let time = Date.parse("2026-12-30T10:00:00Z");
      for (const { beside, ...said } of steps) {
        Object.assign(pane, said, { commands: [["omo"], ...beside] });
        setSystemTime(time += 1_000);
        await list.refresh();
        for (const one of list.all().entities) if (one.kind === "question") asked.add(one.id);
        const { question, agent } = (await questions.look(there.ids[0]!))!;
        asked.add(question?.id);
        expect([list.pane(there.ids[0]!)!.status, question?.options.map(({ label }) => label), agent!.press!(recorded("one"), { options: ["2"], text: null })]).toMatchObject(["blocked", [expect.any(String), "Boat"], { key: "2" }]);
      }
      expect([...asked]).toEqual([expect.any(String)]);
    }), { numRuns: 40 });
  } finally { setSystemTime(); }
}, 60_000);

it("has an OmO at work for as long as its own record says so, whatever herdr says of the Claude that works for it, or where it says nothing (#287)", async () => {
  const folder = mkdtempSync(join(tmpdir(), "omo-works-")), status = fc.constantFrom<Status[]>("idle", "working", "blocked", "done", "unknown");
  const step = fc.oneof(fc.record({ told: fc.constantFrom("claude", null), status, works: fc.boolean() }), fc.boolean().map((works) => ({ told: "pi", status: works ? "working" as const : "idle" as const, works })));
  let run = 0;
  // a look goes on after the record has been read, to the screen and to the last words
  const { activity } = activities, looks: Promise<unknown>[] = [], spy = spyOn(activities, "activity").mockImplementation((...of) => { const look = activity(...of); looks.push(look); return look; });
  try {
    // issue #286: herdr called it a Claude at rest through a whole turn
    await fc.assert(fc.asyncProperty(fc.array(step, { minLength: 1, maxLength: 8 }), async (steps) => {
      const record = join(folder, `${run++}.jsonl`), pane: Told = { told: "pi", commands: [["omo"], FED["claude"]![0]!], title: TITLE };
      using there = telling("herdr", [pane]);
      const own = herdr(there.socket, undefined, false), runtime: Runtime = { ...own, running: async (id) => ({ ...await own.running(id), held: () => record }) }, list = new List(runtime, "desk", 1_000);
      let time = Date.parse("2026-12-30T10:00:00Z"), at = 0;
      const add = (message: object): void => appendFileSync(record, `${JSON.stringify({ type: "message", id: `m${++at}`, parentId: at > 1 ? `m${at - 1}` : null, timestamp: new Date(time).toISOString(), message })}\n`);
      for (const { works, ...said } of steps) {
        Object.assign(pane, said);
        add(works ? { role: "user", content: "Go on" } : { role: "assistant", content: [{ type: "text", text: "Done" }], stopReason: "stop" });
        // what one reading finds the next one tells, and a turn is over once it rests for a second
        for (let readings = 0; readings < 3; readings++) { setSystemTime(time += 3_000); await list.refresh(); await Promise.allSettled(looks.splice(0)); }
        const { agent, status } = list.pane(there.ids[0]!)!;
        expect([agent?.id, works ? status : ["idle", "done"].includes(status)]).toEqual(["omo", works ? "working" : true]);
      }
    }), { numRuns: 25, examples: [[[{ told: "claude", status: "idle", works: true }, { told: "claude", status: "idle", works: false }, { told: "claude", status: "idle", works: true }]]] });
  } finally { spy.mockRestore(); setSystemTime(); rmSync(folder, { recursive: true, force: true }); }
}, 60_000);
