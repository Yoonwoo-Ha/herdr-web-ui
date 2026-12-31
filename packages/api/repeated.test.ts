import { expect, it, setSystemTime, spyOn } from "bun:test";
import { agentOf } from "../agents/index.ts";
import type { Entry } from "../wire/v1.ts";
import { Chats, nameOf } from "./chats.ts";
import { Questions } from "./questions.ts";
import { Receipts } from "./receipts.ts";
import type { Input, Runtime } from "./runtime.ts";
import { Talk } from "./talk.ts";
import { Turns } from "./turns.ts";

const record = "/shop/session.jsonl", conversation = nameOf(record);
const text = Array.from({ length: 700 }, (_, i) => `word${i}`).join(" ") + " as text";
const user = (id: string): Entry => ({ type: "user", id, at: 1, text, files: [] });
const answer: Entry = { type: "text", id: "answer", at: 1, text: "ok" };
const none = (): never => { throw new Error("Only looks and keys"); };
const runtime = (held: () => string | null): Runtime => ({
  kind: "herdr-core", read: none, open: none, change: none, watched: none, seen: none, type: none, screen: none,
  state: async () => ({ agent: "claude", status: "idle", mark: "same", since: null }),
  history: async () => "An earlier message", running: async () => ({ folder: "/shop", session: null, processes: [{ pid: 42, argv: ["claude"] }], held }),
});
const reading = (entries: Entry[]) => spyOn(agentOf("claude")!.records!, "read").mockImplementation(async () => ({ entries: [...entries], before: null, after: String(entries.length), shown: [] }));

it("only a single new user entry in the same proven record can confirm a repeat", async () => {
  let proof: string | null = record;
  const chats = new Chats(runtime(() => proof)), entries: Entry[] = [answer];
  using _read = reading(entries);
  await chats.find("p", "", true);
  // If the first message has not been recorded before Enter, a late entry could be either one.
  expect(await chats.confirmation("p", conversation, text, [text])).toBeUndefined();
  entries.push(user("first"));
  const confirm = await chats.confirmation("p", conversation, text, [text]);
  expect(confirm).toBeDefined();
  expect(await confirm!()).toBe(false);
  entries.push(user("second"));
  expect(await confirm!()).toBe(true);
  entries.push(user("third"));
  expect(await confirm!()).toBe(false);
  entries.pop();
  proof = null;
  expect(await confirm!()).toBe(false);
});

it.each(["one", "both", "both with a !", "second lost", "first late", "switch", "terminal first"])("a long text on an unchanged screen is sent once per request (%s)", async (which) => {
  const box = await Bun.file(new URL("../agents/claude/recordings/2.1.354-input-paste.ansi", import.meta.url)).text();
  const bang = which === "both with a !", goes = bang ? `\u200b!${text}` : text;
  const empty = box.replace("[Pasted text #1 +12 lines]", ""), paste = box.replace("[Pasted text #1 +12 lines]", `[Pasted Content ${goes.length} chars]`);
  const typed: Input[] = [], entries: Entry[] = [answer];
  let draft = false, turns = 0, proof = record;
  const pc = runtime(() => proof);
  if (which === "terminal first") pc.state = async () => ({ agent: "claude", status: turns ? "working" : "idle", mark: turns ? "moved" : "same", since: null });
  // The last few words fill the screen again after the second message, with no change to the status.
  pc.screen = async () => (which === "one" || turns ? text.slice(-100) + "\n" : "") + (draft ? paste : empty);
  pc.type = async (_, input) => {
    typed.push(input);
    draft = "text" in input;
    if (which === "terminal first" && "text" in input) { draft = false; turns = 1; entries.push(user("terminal")); }
    if (which === "switch") proof = "/shop/other.jsonl";
    if ("key" in input && input.key === "enter") {
      turns++;
      if (which === "first late") {
        if (turns === 2) entries.push(user("first"));
      } else if (which !== "second lost" || turns === 1) entries.push({ ...user(String(turns)), ...which === "both with a !" && { text: `!${text}` } } as Entry);
    }
  };
  using _read = reading(entries);
  const chats = new Chats(pc), talk = new Talk(pc, new Questions(pc, chats), chats, new Receipts(null), new Turns());
  // as an agent has it whose record tells such a message without the sign that made words of it
  const claude = agentOf("claude")!, { shell } = claude, sent = bang ? `!${text}` : text;
  if (bang) claude.shell = "\u200b";
  const send = (request: string) => talk.message("p", { request, conversation, text: sent, files: [] });
  // Only the polling delay moves this clock. There is no new status to wait for.
  let now = Date.now();
  using _sleep = spyOn(Bun, "sleep").mockImplementation(async (ms) => { now += Number(ms); setSystemTime(now); });
  try {
    const first = await send("first");
    expect(await send("first")).toEqual(first);
    if (which === "switch") {
      expect(first.result).toBe("unclear");
      expect(first).not.toHaveProperty("noEnter");
      expect(typed).toEqual([{ text }]);
      return;
    }
    if (which === "terminal first") {
      expect(first).toMatchObject({ result: "unclear" });
      expect(first).not.toHaveProperty("noEnter");
      expect(typed).toEqual([{ text }]);
      expect(entries.filter((entry) => entry.type === "user")).toHaveLength(1);
      return;
    }
    expect(first.result).toBe("delivered");
    const once = [{ text: goes }, { key: "enter" }];
    expect(typed).toEqual(once);
    if (which === "one") return;
    const second = await send("second");
    expect(second.result).toBe(which === "both" || bang ? "delivered" : "unclear");
    expect(second).not.toHaveProperty("noEnter");
    expect(typed).toEqual([...once, ...once]);
  } finally { setSystemTime(); if (shell !== undefined) claude.shell = shell; }
});
