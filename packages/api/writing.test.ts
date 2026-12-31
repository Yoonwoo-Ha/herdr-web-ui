import { expect, it, setSystemTime } from "bun:test";
import { readFileSync } from "node:fs";
import type { Agent, Records } from "../agents/agent.ts";
import { agentOf } from "../agents/index.ts";
import type { Entity, Entry, Writing as Told } from "../wire/v1.ts";
import type { Chats } from "./chats.ts";
import { createNext, type Host } from "./index.ts";
import { until } from "./live.fixture.ts";
import type { Runtime } from "./runtime.ts";
import { same, settled } from "./writing.ts";

const LOOKS = readFileSync(new URL("../agents/claude/recordings/2.1.357-writes-tools.screens", import.meta.url), "utf8").split("\n\f\n");
const [FIRST, SECOND] = ["먼저 테스트를 돌려 보겠습니다.", "세 개가 통과했습니다. 이제 앞쪽을 봅니다.\n\n`src`를 읽는 중입니다."] as const;
const text = (id: string, words: string): Entry => ({ type: "text", id, at: null, text: words });

/** An agent in one pane, whose screen and record the test sets; without a screen it has ended. */
function pc(host: Host | null = null, agent = "claude") {
  const now = { conversation: "c", screen: LOOKS[0] as string | undefined, entries: [{ type: "user", id: "1", at: null, text: "답해 주세요 [tools]", files: [] }] as Entry[], looks: 0, reads: 0, status: "working" as "working" | "idle" };
  const none = (): never => { throw new Error("Nothing else is asked for"); };
  const runtime: Runtime = {
    kind: "herdr", state: async () => ({ agent, status: now.status, mark: "1.1", since: null }), history: none, type: none, running: none, open: none, change: none, watched: none, seen: none,
    read: async () => (now.reads++, { version: "1", workspaces: [], tabs: [], marks: new Map([["p", "1"]]), panes: [{ kind: "pane", id: "p", agent: now.screen === undefined ? null : { id: agent, name: agent }, status: now.status, given: null, titled: null, terminal: "1", folder: "/shop" }] }),
    screen: async () => { now.looks++; return now.screen ?? ""; },
  };
  const records = { mark: async () => JSON.stringify(now.entries), read: async () => ({ entries: now.entries, shown: [], before: null, after: "end" }) } as unknown as Records;
  const chats = { marks: async () => new Map(), selection: () => "", writes: new Map(), whole: async () => null, find: async () => ({ chat: { conversation: now.conversation, records, record: now.conversation, sure: true, agrees: true } }) } as unknown as Chats;
  return { now, next: createNext(runtime, null, host, chats) };
}
type Next = ReturnType<typeof createNext>;

/** A page: the events of its stream, and the words it shows of each pane. */
async function page(next: Next, name: string, before = "") {
  const events: Told[] = [], words = new Map<string, string>(), asks: string[] = [];
  const reader = (await next.fetch(new Request(`http://pc/v1/events?others&reader=${name}&before=${before}`)))!.body!.pipeThrough(new TextDecoderStream()).getReader();
  void (async () => {
    for (let had = ""; ;) {
      const { done, value = "" } = await reader.read().catch(() => ({ done: true, value: "" }));
      if (done) return;
      const parts = (had + value).split("\n\n");
      had = parts.pop()!;
      for (const part of parts) {
        if (!part.startsWith("data: ")) continue;
        const event = JSON.parse(part.slice(6)) as Told, key = `${event.pc ?? ""} ${event.pane}`;
        for (const entity of (event as unknown as { put?: Entity[] }).put ?? []) if (entity.kind === "question") asks.push(entity.text);
        if (event.type !== "writing") continue;
        events.push(event);
        words.set(key, (words.get(key) ?? "").slice(0, event.keep) + event.text);
      }
    }
  })();
  const look = async (...panes: { pc?: string; pane: string }[]): Promise<number> => (await next.fetch(new Request("http://pc/v1/look", { method: "POST", body: JSON.stringify({ reader: name, panes }) })))!.status;
  return { events, words, asks, look, [Symbol.asyncDispose]: async () => { await reader.cancel(); } };
}

it("tells what an agent writes until its record has it, and what it writes then", async () => {
  const { now, next } = pc();
  await using one = await page(next, "one");
  expect(await one.look({ pane: "p" })).toBe(204);
  await until(async () => now.looks > 1);
  now.screen = LOOKS[1]!;
  await until(async () => one.words.get(" p") === FIRST);
  expect(one.events.at(-1)).toMatchObject({ conversation: "c", after: "1" });
  now.entries = [...now.entries, text("2", FIRST)];
  await until(async () => one.words.get(" p") === "");
  // the words still stand on the screen, over the tool that runs
  now.screen = LOOKS[2]!;
  await Bun.sleep(400);
  now.screen = LOOKS[5]!;
  await until(async () => one.words.get(" p") === SECOND);
  expect(one.events.at(-1)).toMatchObject({ after: "2", keep: 0 });
  // stopped before the record had it: it is not told for ever
  now.screen = LOOKS[0]!;
  await until(async () => one.words.get(" p") === "");
  expect(one.events.map((event) => event.text)).toEqual(["", FIRST, "", SECOND, ""]);
}, 15_000);

it("tells the words of an agent that says them itself, each in the conversation that it is written in", async () => {
  const codex = agentOf("codex")!, before = { ...codex }, hears = new Map<string | null, Parameters<NonNullable<Agent["tells"]>>[1]>();
  try {
    Object.assign(codex, { tells: ((record, hear) => { hears.set(record, hear); return () => hears.delete(record); }) satisfies Agent["tells"] });
    const { now, next } = pc(null, "codex");
    await using one = await page(next, "one");
    await one.look({ pane: "p" });
    await until(() => hears.has("c"));
    hears.get("c")!({ part: 1, text: "The **first" });
    await until(() => one.words.get(" p") === "The first");
    hears.get("c")!({ part: 1, text: "The **first** one.", over: true });
    await until(() => one.words.get(" p") === "The **first** one.");
    expect(one.events.at(-1)).toMatchObject({ conversation: "c", after: "1" });
    // the person goes on in another conversation while this one is written, whose texts are counted anew
    hears.get("c")!({ part: 2, text: "It goes on" });
    now.conversation = "d";
    await until(() => hears.has("d"));
    expect([...hears.keys()]).toEqual(["d"]);
    hears.get("d")!({ part: 1, text: "Another" });
    await until(() => one.words.get(" p") === "Another");
    expect(one.events.at(-1)).toMatchObject({ conversation: "d" });
    now.screen = undefined;
    await until(() => hears.size === 0 && one.words.get(" p") === "");
  } finally { Object.assign(codex, before); }
});

it("shows a question at once though the runtime does not tell of it yet, and does not read all panes for each change around it", async () => {
  const dialog = readFileSync(new URL("../agents/claude/recordings/2.1.356-approve-fetch.txt", import.meta.url), "utf8"), { now, next } = pc();
  await using one = await page(next, "one");
  await one.look({ pane: "p" });
  await until(() => now.looks > 1);
  now.screen = dialog;
  await until(() => one.asks.length === 1);
  const { reads } = now;
  for (let second = 0; second < 10; second++) { now.screen = `(${second}s)\n${dialog}`; await Bun.sleep(150); }
  expect(now.reads - reads).toBeLessThan(4);
  expect(one.asks).toEqual(["Do you want to allow Claude to fetch this content?"]);
});

it("does not tell again what the record had before somebody looked", async () => {
  const { now, next } = pc();
  now.screen = LOOKS[2]!;
  now.entries.push(text("2", FIRST));
  await using one = await page(next, "one");
  await one.look({ pane: "p" });
  await until(async () => now.looks > 4);
  expect(one.events.map((event) => event.text)).toEqual([""]);
});

it("keeps a pending tool last when the screen redraws a saved answer with a changing status", async () => {
  const { now, next } = pc();
  const tool = { type: "tool", id: "3", at: null, name: "Bash", summary: "Run checks", ok: null, detail: true } as const;
  now.entries.push(text("2", FIRST), tool);
  await using one = await page(next, "one");
  await one.look({ pane: "p" });
  await until(() => now.looks > 1);
  for (const seconds of [6, 7]) {
    const looks = now.looks;
    now.screen = LOOKS[1]!.replace(FIRST, FIRST + "\n\n  Checking the results · " + seconds + "s");
    await until(() => now.looks > looks + 2);
  }
  expect(one.events.map(event => event.text)).toEqual([""]);
  // A redraw must not revive the old part when the tool finishes.
  now.entries = [...now.entries.slice(0, -1), { ...tool, ok: true }];
  const looks = now.looks;
  await until(() => now.looks > looks + 1);
  now.screen = LOOKS[5]!;
  await until(() => one.words.get(" p") === SECOND);
  expect(one.events.map(event => event.text)).toEqual(["", SECOND]);
});

it("tells an answer that begins like an earlier one, and nothing any more when the agent ends in the middle of it", async () => {
  const { now, next } = pc();
  now.entries.push(text("2", "먼저 테스트를 돌려 보겠습니다. 그리고 결과를 정리해서 알려 드리겠습니다."));
  await using one = await page(next, "one");
  await one.look({ pane: "p" });
  await until(async () => now.looks > 1);
  now.screen = LOOKS[1]!;
  await until(async () => one.words.get(" p") === FIRST);
  now.screen = undefined;
  await until(async () => one.words.get(" p") === "");
});

it("looks at a screen only while somebody looks at its chat and its agent works", async () => {
  const { now, next } = pc();
  await using one = await page(next, "one");
  expect(await one.look()).toBe(204);
  await Bun.sleep(500);
  expect(now.looks).toBe(0);
  await one.look({ pane: "p" });
  await until(async () => now.looks > 2);
  // the page lost its stream, begins another one and leaves the chat: the old one looks no more, also when a word to it comes late
  await using again = await page(next, "again", "one");
  expect(await one.look({ pane: "p" })).toBe(404);
  await again.look();
  // whoever is back at once has missed nothing
  const rest = async (): Promise<number> => { await Bun.sleep(300); const looks = now.looks; await Bun.sleep(500); return now.looks - looks; };
  expect(await rest()).toBeGreaterThan(0);
  setSystemTime(Date.now() + 11_000);
  expect(await rest()).toBe(0);
  setSystemTime();
  expect(await (await page(next, "two")).look({ pane: "p", pc: "nobody" })).toBe(204);
  expect((await next.fetch(new Request("http://pc/v1/look", { method: "POST", body: JSON.stringify({ reader: "three", panes: [] }) })))!.status).toBe(404);
});

/** Claude Code while it makes its conversation shorter. */
const SHORTER = `✻ Compacting conversation… (4s · ↓ 3 tokens)\n${LOOKS[0]}`;
const isShorter = ({ events }: { events: readonly Told[] }): boolean => events.at(-1)?.compacts === true;
it("tells that an agent makes its conversation shorter, until it does so no more or is at rest", async () => {
  const { now, next } = pc();
  await using one = await page(next, "one");
  await one.look({ pane: "p" });
  await until(async () => now.looks > 1);
  for (const [screen, status] of [[LOOKS[0]!, "working"], [SHORTER, "idle"]] as const) {
    Object.assign(now, { screen: SHORTER, status: "working" });
    await until(() => isShorter(one));
    Object.assign(now, { screen, status });
    await until(() => !isShorter(one));
  }
}, 20_000);

it("tells it of another PC too, which is asked once for all pages", async () => {
  const there = pc(), asked: string[] = [], off = new AbortController();
  const host = { others: () => [{ id: "far", name: "far", way: "http" }], server: () => undefined, usage: () => false, hidden: () => null, order: () => [], kept: [], run: () => undefined, access: () => "all", mute: () => {}, muted: () => false,
    ask: async (_: string, path: string, signal: AbortSignal) => {
      off.signal.throwIfAborted();
      asked.push(path);
      return (await there.next.fetch(new Request(`http://far${path}`, { signal }), (end) => { for (const one of [signal, off.signal]) one.addEventListener("abort", end); return () => {}; }))!;
    } } as unknown as Host;
  const { next } = pc(host);
  await using one = await page(next, "one");
  await using two = await page(next, "two");
  await one.look({ pc: "far", pane: "p" });
  await two.look({ pc: "far", pane: "p" });
  await until(async () => there.now.looks > 1);
  there.now.screen = LOOKS[1]!;
  await until(async () => one.words.get("far p") === FIRST && two.words.get("far p") === FIRST);
  expect(asked.filter((path) => path.endsWith("/writing"))).toEqual(["/v1/panes/p/writing"]);
  there.now.screen = SHORTER;
  await until(() => isShorter(one) && isShorter(two));
  there.now.screen = LOOKS[1]!;
  // it is switched off in the middle of its answer
  off.abort();
  await until(async () => one.words.get("far p") === "");
}, 15_000);

it("knows the words of a screen in the text they come from", () => {
  expect(same("1. One\n   1. First\n   2. Second\n2. Two and [three](https://example.com/3) and four", "1. One\n   1. First\n   1. Second\n2. Two and three (https://example.com/3) and four")).toBe(true);
  expect(same("I look at the state of the parser.", "I look at the state of the server.")).toBe(false);
  expect(same("Now I look at the tests, and then I run them all.", "Now I look")).toBe(false);
});

it("leaves out the signs of a text that nothing closes or follows yet", () => {
  const all = "Two **bold** words, `a * b` and [a link](https://example.com).\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```ts\nconst a = 2 ** 3;\n```\n\n1. One\n- Two";
  const shown = ["Two **bo", "Two **bold*", "words, `a *", "and [a li", "(https://ex", "\n\n| a | b |\n|--", "2 ** 3", "\n\n1.", "One\n-"].map((end) => settled(all.slice(0, all.indexOf(end) + end.length)));
  expect(shown.map((text) => text.split("\n").at(-1))).toEqual(["Two bo", "Two bold", "Two **bold** words, a *", "Two **bold** words, `a * b` and a li", "Two **bold** words, `a * b` and a link", "", "const a = 2 ** 3", "", ""]);
  expect(settled(all)).toBe(all);
  expect(["***both*** **of *th", "**of *them***", "3*4 and 2**10", "all *.log files", "**중요**합니다 **다", "**\u26a0 look"].map(settled)).toEqual(["***both*** of th", "**of *them***", "3*4 and 2**10", "all *.log files", "**중요**합니다 다", "\u26a0 look"]);
});
