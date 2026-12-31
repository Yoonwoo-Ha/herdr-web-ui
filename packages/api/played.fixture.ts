import type { Question, Status } from "../wire/v1.ts";
import type { Chats } from "./chats.ts";
import { createNext, type Host, type Next } from "./index.ts";
import type { Questions } from "./questions.ts";
import type { Runtime } from "./runtime.ts";
import type { Terminal } from "./terminal.ts";

/** What the agent of the pane does now, which the test sets. */
export interface Agent { status: Status; /** undefined as long as nobody knows. */ since: number | undefined; /** The question on its screen, by its words. */ asks: string | null; /** What that is about. */ about?: string; /** What the pane is called. */ named?: string; /** Its turn ended on a limit that is over then. */ opens: number | null }

const agent = { id: "scripted", name: "Scripted" }, never = (): never => { throw new Error("Nobody asks for this here"); };
const asked = (text: string, about: string | null = null): Question => ({ kind: "question", id: Bun.hash(`${text}${about ?? ""}`).toString(36), pane: "p", asked: 1, text, about, many: false, write: false, options: ["Yes", "No"].map((label, i) => ({ id: `${i}`, label, detail: null })) });

/**
 * For tests: the new Ovis on a PC with one pane, "p", whose agent does what `now` says. What the agent wrote and drew is played too, so
 * that no time goes by but that of the test's own clock. All else is as Ovis has it, and is asked as the screens ask it.
 */
export function played(folder: string, now: Agent, more: Partial<Host> = {}): Next {
  const terminal: Terminal = { look(reader) { reader.screen({ columns: 80, rows: 24 }); reader.shown(); return { read() {}, leave() {} }; }, type: async () => {}, size() {}, leave: async () => {} };
  const mark = (): string => `${now.status} ${now.since} ${now.asks}`;
  const runtime: Runtime = {
    kind: "herdr", state: async () => ({ agent: agent.id, status: now.status, mark: mark(), since: now.since ?? null }), screen: async () => "", history: never, type: never, change: never, watched: async () => false, seen: async () => false,
    running: async () => ({ folder: "/shop", processes: [], session: null }), open: async () => terminal,
    read: async () => ({
      version: "1", workspaces: [{ kind: "workspace", id: "w", name: "shop", panes: ["p"], tabs: ["t"] }], tabs: [{ kind: "tab", id: "t", name: null, shape: { pane: "p" }, alone: null }], marks: new Map([["p", mark()]]),
      panes: [{ kind: "pane", id: "p", term: "t1", agent, status: now.status, given: now.named ?? "Fix", titled: null, terminal: "1", folder: "/shop", since: now.since }],
    }),
  };
  const chats = {
    later: new Map(), writes: new Map(), sent: new Map(), marks: async () => new Map(), selection: () => null, has: () => false, find: async () => ({ chat: null }), called: async () => null, last: async () => ({ entries: [] }),
    limit: async () => now.opens === null ? null : { conversation: "c", entry: "e", opens: now.opens, itself: false },
  } as unknown as Chats;
  const look = async () => ({ state: { agent: agent.id, status: now.status, mark: mark(), since: now.since }, agent: undefined, screen: "", question: now.asks === null ? null : asked(now.asks, now.about) });
  const questions = { look, settled: look, writing: new Set(), stopped: new Set() } as unknown as Questions;
  return createNext(runtime, folder, {
    usage: () => false, hidden: () => new Set<string>(), order: () => [], kept: [], run: () => "one", access: () => "all", finish: () => undefined, typed() {}, seen() {}, mute() {}, muted: () => false, server: () => undefined, others: () => [],
    pulls: () => false, ask: async () => new Response(null, { status: 404 }), ...more,
  }, chats, questions);
}

/** Asks Ovis for something as a page does; what is `given` goes along as JSON. */
export const asks = async (next: Next, method: string, path: string, given?: object): Promise<Response> => (await next.fetch(new Request(`http://pc/v1/${path}`, { method, ...given && { body: JSON.stringify(given) } })))!;

