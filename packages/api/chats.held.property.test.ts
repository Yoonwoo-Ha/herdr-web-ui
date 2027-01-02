import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { Agent } from "../agents/agent.ts";
import { AGENTS, agentOf } from "../agents/index.ts";
import { recordings } from "../agents/recordings.ts";
import { fc } from "../protocol/property.test-helpers.ts";
import type { Status } from "../wire/v1.ts";
import { Chats, nameOf } from "./chats.ts";
import type { Runtime } from "./runtime.ts";

const HELD = "/shop/held.jsonl", OTHER = "/shop/other.jsonl";

test("each Codex /new leaves the chat empty even when earlier rollouts remain open (#9033)", async () => {
  const agent = agentOf("codex");
  if (!agent?.records) throw new Error("Missing Codex reader");
  const original = agent.records;
  const held: string[] = [];
  let current: string | undefined;
  const shown = (path: string) => [`Look at ${path}`, `Done with ${path}`];
  const screen = async () => current ? `› Look at ${current}\n\n• Done with ${current}\n\n› Ask Codex to do anything\n\n  gpt-5.6 high · ~/shop`
    : "  >_ OpenAI Codex (v0.180.0)\n     ~/shop\n\n› Ask Codex to do anything\n\n  gpt-5.6 high · ~/shop";
  const unused = (): never => { throw new Error("Unexpected runtime operation"); };
  const runtime: Runtime = {
    kind: "herdr-core", history: screen, screen, state: async () => ({ agent: "codex", status: "idle", mark: "1", since: 1 }),
    running: async () => ({ folder: "/shop", processes: [{ pid: 2 ** 30, argv: ["codex"] }], session: null,
      held: () => held.length === 1 ? held[0] : { among: [...held] } }),
    displayed: async () => current ? { record: current, check: async () => true } : null,
    read: unused, change: unused, type: unused, open: unused, watched: unused, seen: unused,
  };
  Object.assign(agent, { records: {
    of: async () => [...held], mark: async () => "1",
    read: async (path: string) => ({ entries: [], shown: shown(path), before: null, after: "1" }),
  } });
  try {
    await fc.assert(fc.asyncProperty(fc.integer({ min: 2, max: 6 }), async count => {
      const chats = new Chats(runtime);
      held.length = 0;
      for (let i = 0; i < count; i++) {
        current = `/shop/rollout-${i}.jsonl`;
        held.push(current);
        expect((await chats.find("p", "", true)).chat).toMatchObject({ record: current, sure: true });
        current = undefined;
        const fresh = await chats.find("p", "", true);
        expect([fresh.unsaid, fresh.chat]).toEqual([true, null]);
      }
    }), { examples: [[2]], numRuns: 12 });
  } finally { Object.assign(agent, { records: original }); }
});

/** Looks at a pane whose program holds one of two records of its folder open, over any terminal, that may change. */
async function looking<Result>(agent: Agent, said: readonly string[], others: readonly string[], terminal: string | (() => string), status: Status, look: (chats: Chats) => Promise<Result>): Promise<Result> {
  const original = agent.records!, shown = (path: string): string[] => [...path === HELD ? said : others], screen = async () => typeof terminal === "string" ? terminal : terminal();
  Object.assign(agent, { records: {
    of: async () => [OTHER, HELD], mark: async () => "1", detail: async () => null, about: async () => null,
    read: async (path: string) => ({ entries: shown(path).map((text, at) => ({ type: "text", id: String(at), at: null, text })), shown: shown(path), before: null, after: "1" }),
    // some are told by their own reader what is open, and some have the lines without a page
    ...original.holds && { holds: true, own: async () => HELD }, ...original.known && { known: async (path: string) => shown(path) },
  } });
  try {
    return await look(new Chats({
      kind: "herdr", history: screen, screen, state: async () => ({ agent: agent.id, status, mark: "1", since: null }),
      running: async () => ({ folder: "/shop", processes: [{ pid: 2 ** 30, argv: [agent.id] }], session: null, held: async () => HELD }),
    } as unknown as Runtime));
  } finally { Object.assign(agent, { records: original }); }
}

const word = fc.constantFrom("cart", "till", "door", "list", "price", "bread", "oven", "fix", "the", "a", "step-12", "가게", "über"), words = fc.array(word, { minLength: 1, maxLength: 9 }).map((all) => all.join(" "));
/** What a record says that its screen shows too: words, or a command. */
const line = fc.oneof(words, fc.tuple(word, word).map(([file, told]) => `cat ${file}.txt; echo ${told}-is-done`));
/** How a program draws that: as it was said, behind a sign, cut, each part of a command as another program would say it (omp 19), or not at all. */
const drawn = (line: string, how: number): string[] => how === 0 ? [` ${line}`] : how === 1 ? [`● ${line}`] : how === 2 ? [`  ⎿ ${line.slice(0, 6)}…`]
  : how === 3 ? ["╭─── step ───╮", ...line.split("; ").map((part) => `│   ${part.replace(/^echo (.*)$/, 'print("$1")')}   │`), "├─── Output ───┤", "│ line 3 of part 2 │", "╰─── read · ⏱ 6ms/5m ───╯"] : [];
const statuses: readonly Status[] = ["working", "idle", "blocked", "unknown"];

/** One turn of many commands in omp 19.4.5: what its record says that the screen should show, and the end of its terminal once it was over. */
const RECORDED = new URL("../agents/omp/recordings/19.4.5-commands", import.meta.url).pathname;
const commands = readFileSync(`${RECORDED}.jsonl`, "utf8").trimEnd().split("\n").flatMap((line) => { const { message } = JSON.parse(line); return message ? [message.content.map((block: { text?: string; arguments?: { command: string } }) => block.arguments?.command ?? block.text).join("\n")].filter(() => message.role !== "toolResult") : []; }) as string[];

test("the conversation that a program holds open is its pane's, however its terminal draws that and whatever else stands there (#618)", async () => {
  const talk = AGENTS.filter(({ records }) => records).map(({ id }) => id), looked = fc.array(fc.tuple(fc.nat(30), fc.nat(4)), { maxLength: 30 });
  await fc.assert(fc.asyncProperty(fc.constantFrom(...talk), fc.array(line, { minLength: 1, maxLength: 20 }), fc.array(line, { minLength: 1, maxLength: 5 }), looked, fc.constantFrom(...statuses), async (id, said, others, looked, status) => {
    const all = [...said, ...others], terminal = looked.flatMap(([at, how]) => drawn(all[at % all.length]!, how)).join("\n");
    expect(await looking(agentOf(id)!, said, others, terminal, status, async (chats) => {
      const { from, conversation } = await chats.read("p");
      return [from, conversation, await chats.hasLeft("p", nameOf(HELD), "and then the docs"), await chats.hasLeft("p", nameOf(OTHER), "and then the docs")];
    })).toEqual(["record", nameOf(HELD), false, true]);
  }), { examples: [["omp", commands, ["Look at the login page"], [[2, 3], [3, 3], [4, 3], [5, 0]], "working"], ["hermes", commands, ["Look at the login page"], [], "working"]] });
  // and the terminal as it was
  const terminal = readFileSync(`${RECORDED}-drawn.txt`, "utf8");
  for (const status of statuses) expect((await looking(agentOf("omp")!, commands, [], terminal, status, (chats) => chats.read("p"))).conversation).toBe(nameOf(HELD));
});

test("over each recorded screen of a new conversation the one before is gone, though its program may still name that (#8440)", async () => {
  const fresh = recordings().flatMap(({ file, agent }) => { const terminal = file.endsWith(".jsonl") ? "" : Bun.stripANSI(readFileSync(file, "utf8")); return !agent.namesAtOnce && (agent.unsaid?.(terminal) ?? null) !== null ? [{ agent, terminal }] : []; });
  // every agent that has a chat and does not name the new one at once is there
  expect([...new Set(fresh.map(({ agent }) => agent.id))].sort()).toEqual(AGENTS.filter(({ records, namesAtOnce }) => records && !namesAtOnce).map(({ id }) => id).sort());
  for (const { agent, terminal } of fresh) for (const status of ["idle", "unknown"] as const) {
    const { conversation, entries } = await looking(agent, ["Look at the login page", "It has two forms now"], ["Another one"], terminal, status, (chats) => chats.read("p"));
    expect([agent.id, conversation, entries]).toEqual([agent.id, null, []]);
  }
});

test("an open chat hears of all that a screen says of what its program runs, also while the record stays as it was (#4794)", async () => {
  const screens = AGENTS.filter((agent) => agent.runs && agent.records).map(({ id }) => [id, recordings().flatMap(({ file, agent }) => agent.id === id && !file.endsWith(".jsonl") ? [Bun.stripANSI(readFileSync(file, "utf8"))] : [])] as const);
  await fc.assert(fc.asyncProperty(fc.constantFrom(...screens), fc.nat(99), fc.nat(99), async ([id, all], one, two) => {
    let terminal = all[one % all.length]!;
    const [before, now] = await looking(agentOf(id)!, ["Look at the login page"], ["Another one"], () => terminal, "idle", async (chats) => {
      const look = async (): Promise<[runs: string, mark: string | undefined]> => [JSON.stringify((await chats.read("p")).runs), (await chats.marks(["p"])).get("p")], before = await look();
      terminal = all[two % all.length]!;
      return [before, await look()];
    });
    if (before[0] !== now[0]) expect([id, before, now[1] !== before[1]]).toEqual([id, before, true]);
  }));
});
