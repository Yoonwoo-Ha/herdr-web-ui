import { join } from "node:path";
import type { Answer } from "../wire/v1.ts";
import { Chats } from "./chats.ts";
import { Questions } from "./questions.ts";
import { Receipts } from "./receipts.ts";
import type { Input, Runtime, State } from "./runtime.ts";
import { Talk } from "./talk.ts";
import { Turns } from "./turns.ts";

/** No process has it: what one was given would tell where its records are. */
export const NOBODY = 2 ** 30;
/** A pane whose agent shows and is, after so many keys and pastes, what these say; `typed` keeps them. */
export function pane(agent: string, screen: (typed: number) => string, state: (typed: number) => Partial<State> = () => ({}), history?: (typed: number) => string, takes: { key: number; look: number; /** A runtime that has other calls before this one. */ waits?: () => void; /** The program in front, where the runtime calls the pane by another one's name. */ runs?: string; /** The terminal in the pane at each reading, null where nobody can see it. */ term?: () => string | null } = { key: 0, look: 0 }) {
  const typed: Input[] = [], written: string[] = [];
  const none = (): never => { throw new Error("Nobody asks for this"); };
  const runtime: Runtime = {
    kind: "herdr", read: takes.term ? async () => { const term = takes.term!(); if (term === null) throw new Error("herdr is not there"); return { panes: [{ id: "p", term }] } as unknown as Awaited<ReturnType<Runtime["read"]>>; } : none, history: history ? async () => history(typed.length) : none, running: async () => ({ folder: "/none", processes: [{ pid: NOBODY, argv: [takes.runs ?? agent] }], session: null }), open: none, change: none, watched: none, seen: none, screen: async () => { const shown = screen(typed.length); await Bun.sleep(takes.look); return shown; },
    state: async () => ({ agent, status: "idle", mark: "1", since: null, ...state(typed.length) }), type: async (_, input, access) => { takes.waits?.(); await Bun.sleep(takes.key); access?.throwIfAborted(); typed.push(input); },
  };
  const chats = new Chats(runtime), questions = new Questions(runtime, chats), talk = new Talk(runtime, questions, chats, new Receipts(null), new Turns(), (pane) => { written.push(pane); });
  let program = "";
  return {
    typed, written, talk, asked: async () => (await questions.look("p"))!.question!.id, look: async () => { program = (await chats.program("p"))!; }, change: async (to: { model: string } | { effort: string }) => await talk.model("p", { request: crypto.randomUUID(), program, ...to }), stop: async () => (await talk.stop("p", { request: crypto.randomUUID() })).result,
    message: async (text: string, over?: string) => (await talk.message("p", { request: crypto.randomUUID(), text, files: [], conversation: null, over })).result,
    answer: async (text: string | null, more: Partial<Pick<Answer, "back" | "options" | "over">> = {}) => (await talk.answer("p", { request: crypto.randomUUID(), question: (await questions.look("p"))!.question!.id, options: [], text, ...more })).result,
  };
}
export const recorded = (name: string): Promise<string> => Bun.file(join(import.meta.dir, "../agents", name)).text();
