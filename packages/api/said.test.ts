import { expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Entity, Question, Status } from "../wire/v1.ts";
import { createNext, type Host } from "./index.ts";
import { until } from "./live.fixture.ts";
import type { Runtime } from "./runtime.ts";
import type { Terminal } from "./terminal.ts";
import { enters } from "./terminals.ts";

const shown = (name: string): string => readFileSync(join(import.meta.dir, "../agents/claude/recordings", name), "utf8");
const DRAFT = shown("2.1.354-input-draft.ansi"), line = (draft = ""): string => DRAFT.replace("leftover 글", draft);
/** What it asks in words of its own, and whether it may do something. */
const ITS_OWN = shown("2.1.340-ask-one-50.ansi"), TO_ALLOW = shown("2.1.356-approve-bash.txt");

/** A PC with an agent in the pane "p", which shows what the test sets until something is typed, and where a person has `said` something to it. */
function pc() {
  const now = { screen: line(), status: "idle" as Status, n: 0 }, said: string[] = [], typed: string[] = [], none = (): never => { throw new Error("Nobody asks for this here"); };
  const puts = (screen: string, status: Status = screen === ITS_OWN || screen === TO_ALLOW ? "blocked" : "idle"): void => { Object.assign(now, { screen, status, n: now.n + 1 }); };
  const terminal: Terminal = { look(reader) { reader.screen({ columns: 80, rows: 24 }); reader.shown(); return { read() {}, leave() {} }; }, type: async (bytes) => { typed.push(new TextDecoder().decode(bytes)); }, size() {}, leave: async () => {} };
  const runtime: Runtime = {
    kind: "herdr", history: none, change: none, watched: async () => false, seen: none, open: async () => terminal, running: async () => ({ folder: "/shop", processes: [], session: null }),
    state: async () => ({ agent: "claude", status: now.status, mark: `a.${now.n}`, since: null }), screen: async () => now.screen,
    type: async (_, input) => { typed.push(JSON.stringify(input)); puts("text" in input ? line(input.text) : line()); },
    read: async () => ({ version: "1", workspaces: [], tabs: [], marks: new Map([["p", `${now.n}`]]), panes: [{ kind: "pane", id: "p", agent: { id: "claude", name: "Claude" }, status: now.status, given: null, titled: null, terminal: "1", folder: "/shop" }] }),
  };
  const next = createNext(runtime, null, { usage: () => false, hidden: () => null, order: () => [], kept: [], run: () => undefined, access: () => "all", finish: () => undefined, muted: () => false, server: () => undefined, others: () => [], typed() {}, seen() {}, said: (pane: string) => { said.push(pane); } } as unknown as Host);
  /** What the list tells that is asked there. */
  const asked = async (): Promise<Question | undefined> => {
    const reader = (await next.fetch(new Request("http://pc/v1/events")))!.body!.getReader();
    let text = "";
    while (!text.includes("\n\n")) text += new TextDecoder().decode((await reader.read()).value);
    await reader.cancel();
    return (JSON.parse(text.slice("data: ".length)) as { entities: Entity[] }).entities.find((one): one is Question => one.kind === "question");
  };
  const post = async (what: string, body: object, person: boolean): Promise<string> => ((await (await next.fetch(new Request(`http://pc/v1/panes/p/${what}`, { method: "POST", body: JSON.stringify({ request: crypto.randomUUID(), ...body }) }), undefined, null, true, person))!.json()) as { result: string }).result;
  const message = (text: string, person = true): Promise<string> => post("message", { text, files: [], conversation: null }, person);
  const answers = async (person = true): Promise<string> => { const { id, options } = (await asked())!; return post("answer", { question: id, options: [options[0]!.id], text: null }, person); };
  return { next, said, typed, puts, asked, post, message, answers };
}

it("hears that a person has said something to an agent as they send it a message, and by nothing that a program sends or that does not arrive", async () => {
  const { said, puts, asked, post, message } = pc();
  expect([await message("go on", false), said]).toEqual(["delivered", []]);
  expect([await message("go on"), said]).toEqual(["delivered", ["p"]]);
  // it is asked something: nothing is typed there
  puts(TO_ALLOW);
  await asked();
  expect([await message("go on"), said]).toEqual(["refused", ["p"]]);
  puts(line(), "working");
  await post("stop", { conversation: null }, true);
  expect(said).toEqual(["p"]);
}, 20_000);

it("hears it with an answer to what an agent asks in words of its own, and not as they let it do something", async () => {
  const { said, puts, asked, answers } = pc();
  puts(TO_ALLOW);
  expect((await asked())!.prose).toBeUndefined();
  await answers();
  expect(said).toEqual([]);
  for (const [person, heard] of [[false, []], [true, ["p"]]] as const) {
    puts(ITS_OWN);
    expect((await asked())!.prose).toBe(true);
    await answers(person);
    expect([person, said]).toEqual([person, [...heard]]);
  }
}, 20_000);

it("hears it in the terminal as a person presses Enter there, and by no other key, as long as the agent does not ask whether it may do something", async () => {
  const { next, said, typed, puts, asked } = pc(), words: string[] = [];
  const terminal = (viewer: string, person: boolean, types = true) => {
    const wired = next.socket(new URL(`http://pc/v1/panes/p/terminal?viewer=${viewer}&columns=80&rows=24&fit=always`), types, undefined, null, person)!;
    wired.bind({ send: (word) => { if (typeof word === "string") words.push(word); }, close() {} });
    return async (...keys: string[]): Promise<string[]> => {
      const before = typed.length;
      for (const key of keys) wired.message(new TextEncoder().encode(key));
      if (types) await until(() => typed.length === before + keys.length);
      return said.splice(0);
    };
  };
  await asked();
  const person = terminal("a", true), program = terminal("b", false), watches = terminal("c", true, false);
  expect(await person("g", "o", "\x1b[A", "\x1b", "\t", "\x03", "\x1b\r", "\x1b[13;2u", "\n")).toEqual([]);
  expect(await person("\x1b[200~one\rtwo\x1b[201~", "\x1b[200~one\r", "two\r", "three\x1b[201~")).toEqual([]);
  expect([await program("go on\r"), await watches("go on\r")]).toEqual([[], []]);
  expect([await person("\r"), await person("go on\r")]).toEqual([["p"], ["p"]]);
  // with an Enter there they choose what it may do. What it asks itself they answer
  for (const [screen, heard] of [[TO_ALLOW, []], [ITS_OWN, ["p"]], [line(), ["p"]]] as const) {
    puts(screen);
    await asked();
    expect(await person("\r")).toEqual([...heard]);
  }
}, 20_000);

it("knows an Enter from a line break and from any other key, and none of a paste, also where that comes in parts", () => {
  const among = (...parts: string[]): boolean[] => { let pastes = false; return parts.map((part) => { const known = enters(new TextEncoder().encode(part), pastes); ({ pastes } = known); return known.enter; }); };
  expect(["\r", "go on\r", "\x1bOM", "\x1b[13u", "\x1b[200~a\rb\x1b[201~\r", "\x1b[A\r"].flatMap((keys) => among(keys))).toEqual(Array(6).fill(true));
  expect(["", "한", "\x1b[A", "\x1b", "\t", "\x03", "\n", "\x1b\r", "\x1b\n", "\x1b[13;2u", "\x1b[200~a\rb\x1b[201~", "\x1b[200~a\r"].flatMap((keys) => among(keys))).toEqual(Array(12).fill(false));
  expect(among("\x1b[200~a\r", "b\r", "c\x1b[201~", "\r")).toEqual([false, false, false, true]);
});
