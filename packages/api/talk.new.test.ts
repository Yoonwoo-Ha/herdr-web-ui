import { expect, it } from "bun:test";
import { agentOf } from "../agents/index.ts";
import { Chats } from "./chats.ts";
import { Questions } from "./questions.ts";
import { Receipts } from "./receipts.ts";
import type { Input, Runtime } from "./runtime.ts";
import { Talk } from "./talk.ts";
import { Turns } from "./turns.ts";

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
