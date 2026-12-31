import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Status } from "../wire/v1.ts";
import { Chats } from "./chats.ts";
import { List } from "./list.ts";
import { Questions } from "./questions.ts";
import type { Runtime } from "./runtime.ts";

/** For tests: a pane as a runtime tells of it. */
export interface Told {
  /** Its word for who is there: herdr's own, or what the program tells herdr-core. */
  told: string | null;
  /** Those in front, the one of the pane itself first: herdr-core tells that one alone. */
  commands: readonly (readonly string[])[];
  /** Their numbers, and that of the pane's shell, where these are to be processes that somebody can look up. */
  pids?: readonly (number | undefined)[];
  shell?: number;
  /** herdr cannot tell these just now. */
  unread?: boolean;
  /** Its terminal: another one where herdr has given the pane's id again. */
  term?: string;
  title?: string;
  /** What it does and what it shows, by what was typed. */
  status?: Status | ((typed: readonly string[]) => Status);
  screen?: (typed: readonly string[]) => string;
  /** How often herdr has said something else of what it does. */
  change?: number;
  /** The conversation that a hook told herdr. */
  session?: { agent: string; source: string; kind: string; value: string };
}

/** No process has these numbers: what one was given would tell where its records are. */
const NOBODY = 2 ** 30;
/** The file's name of a program, as the system tells it beside its command. */
const called = (argv: readonly string[]): string => (argv[0] ?? "").split(/[\\/]/).at(-1)!;

/** herdr 0.9.5, or herdr-core 0.1.23, as it tells of these panes over its socket. `heard`: what it was asked for. `typed`: what went into each. */
export function telling(kind: Runtime["kind"], panes: readonly Told[], folder = "/shop") {
  const root = mkdtempSync(join(tmpdir(), "told-")), socket = process.platform === "win32" ? `\\\\.\\pipe\\ovis-test-${crypto.randomUUID()}` : join(root, "told.sock");
  const ids = panes.map((_, at) => kind === "herdr" ? `w1:p${at + 1}` : `t${at + 1}`), typed = panes.map((): string[] => []), heard: string[] = [];
  const pidOf = (at: number, n = 0): number => panes[at]!.pids?.[n] ?? NOBODY + at * 100 + n, shows = (at: number): string => panes[at]!.screen?.(typed[at]!) ?? "";
  const does = (at: number): Status => { const { status = "idle" } = panes[at]!; return typeof status === "string" ? status : status(typed[at]!); };
  const herdr = (method: string, at: number, params: { text?: string; keys?: string[] }): object | undefined => {
    const paneOf = (at: number) => { const { told, title, session, term = `term${at + 1}` } = panes[at]!; return { pane_id: ids[at], terminal_id: term, tab_id: `w1:t${at + 1}`, workspace_id: "w1", agent: told, agent_status: told === null ? "unknown" : does(at), cwd: folder, foreground_cwd: folder, terminal_title: title ?? null, ...session && { agent_session: session } }; };
    const agentOf = (at: number) => ({ ...paneOf(at), state_change_seq: (panes[at]!.change ?? 0) + typed[at]!.length + 1 }), agents = panes.flatMap(({ told }, at) => told === null ? [] : [agentOf(at)]);
    switch (method) {
      case "session.snapshot": return { snapshot: { version: "0.9.5", focused_pane_id: null, workspaces: [{ workspace_id: "w1", label: "shop", active_tab_id: null }], tabs: ids.map((_, at) => ({ tab_id: `w1:t${at + 1}`, workspace_id: "w1", label: `${at + 1}` })), layouts: ids.map((id, at) => ({ tab_id: `w1:t${at + 1}`, zoomed: false, focused_pane_id: id, panes: [{ pane_id: id }], splits: [] })), panes: ids.map((_, at) => paneOf(at)), agents } };
      case "agent.get": return panes[at]!.told === null ? undefined : { agent: agentOf(at) };
      case "agent.list": return { agents };
      case "pane.get": return { pane: paneOf(at) };
      case "pane.process_info": return panes[at]!.unread ? undefined : { process_info: { pane_id: ids[at], shell_pid: panes[at]!.shell ?? pidOf(at, 99), foreground_process_group_id: pidOf(at), foreground_processes: panes[at]!.commands.map((argv, n) => ({ pid: pidOf(at, n), name: called(argv), argv })) } };
      case "pane.read": return { read: { text: shows(at) } };
      case "pane.send_text": typed[at]!.push(params.text!); return {};
      case "pane.send_keys": typed[at]!.push(...params.keys!); return {};
      default: throw new Error(`Nobody asks for ${method}`);
    }
  };
  const terminal = (at: number) => { const { told, commands: [argv], title } = panes[at]!; return { address: ids[at], state: "live", cwd: folder, title: title ?? null, turn: 1, labels: {}, records: {}, status: told === null ? null : { app: told, state: does(at) }, status_ms: told === null ? null : 1, cols: 80, rows: 24, foreground: argv ? { name: called(argv), pid: pidOf(at), cwd: folder, argv } : null }; };
  const core = (method: string, at: number): object => method === "terminal.list" ? { terminals: ids.map((_, at) => terminal(at)) } : method === "terminal.get" ? terminal(at) : method === "doc.get" ? { version: 0 } : { version: "0.1.23", holders: [] };
  const server = Bun.listen({ unix: socket, socket: { data(connection, line) {
    const { id, method, params = {} } = JSON.parse(line.toString()) as { id: string; method: string; params?: { pane_id?: string; target?: string; terminal?: string; text?: string; keys?: string[] } };
    heard.push(method);
    const at = ids.indexOf(params.pane_id ?? params.target ?? params.terminal ?? ""), result = kind === "herdr" ? herdr(method, at, params) : core(method, at);
    connection.end(`${JSON.stringify(result ? { id, result } : { id, error: { code: "agent_not_found", message: "none" } })}\n`);
  } } });
  return { socket, ids, heard, typed, [Symbol.dispose]() { server.stop(true); rmSync(root, { recursive: true, force: true }); } };
}

/** Who is in each of these panes for everybody who asks: the list, the chat, and the questions, by whose look a card finds its keys and a message its line. */
export async function whoFor(runtime: Runtime, panes: readonly string[]): Promise<{ list: string | null; chat: string | null; card: string | null }[]> {
  const chats = new Chats(runtime), questions = new Questions(runtime, chats), list = new List(runtime, "desk", 1_000, chats, questions);
  await list.refresh();
  return Promise.all(panes.map(async (id) => ({ list: list.pane(id)?.agent?.id ?? null, chat: (await chats.find(id)).agent?.id ?? null, card: (await questions.look(id))?.agent?.id ?? null })));
}
