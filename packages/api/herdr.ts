import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import * as z from "zod/mini";
import { agentNamed, agentOf, isOf, whoIsIn } from "../agents/index.ts";
import { type Shape, Status } from "../wire/v1.ts";
import { ask as askOne, closedFolder, Refusal } from "./ask.ts";
import { find, lines } from "./herdr-find.ts";
import { Ends } from "./herdr-ends.ts";
import { PaneIds } from "./herdr-ids.ts";
import { type Herdr, ownTab, put } from "./herdr-put.ts";
import { attaching, controlling, sizeOf, watching } from "./herdr-holds.ts";
import { herdrTerminal } from "./herdr-terminal.ts";
import { movesTo } from "./moves.ts";
import { Homes, type Owner, pasted, type Runtime, type State } from "./runtime.ts";
import type { Grid } from "./terminal.ts";
import { Untolds } from "./untold.ts";
import { leavesNobody } from "./worktrees.ts";

const text = z.nullish(z.string());
/** What plugins attached to a pane or its agent: values by their names, and a line in place of the agent's name. */
const Attached = { display_agent: text, tokens: z.nullish(z.record(z.string(), z.unknown())) };
/** The conversation, where the agent has a hook that tells herdr. */
const Session = z.nullish(z.object({ value: z.string(), agent: text, source: text, kind: text }));

/** What is read of herdr's `session.snapshot`; it says a lot more. */
const Snapshot = z.object({
  snapshot: z.object({
    version: z.string(), focused_pane_id: text,
    workspaces: z.array(z.object({
      workspace_id: z.string(), label: z.string(), active_tab_id: text, tokens: Attached.tokens,
      worktree: z.nullish(z.object({ repo_key: z.string(), checkout_path: z.string(), is_linked_worktree: z.boolean() })),
    })),
    tabs: z.array(z.object({ tab_id: z.string(), workspace_id: z.string(), label: z.string() })),
    layouts: z.array(z.object({
      tab_id: z.string(), zoomed: z.boolean(), focused_pane_id: z.string(), panes: z.array(z.object({ pane_id: z.string() })),
      splits: z.array(z.object({ id: z.string(), direction: z.enum(["right", "down"]), ratio: z.number() })),
    })),
    panes: z.array(z.object({
      pane_id: z.string(), terminal_id: z.string(), workspace_id: z.string(), tab_id: z.string(), agent: text, agent_status: z.catch(Status, "unknown"),
      label: text, title: text, terminal_title: text, foreground_cwd: text, cwd: text, restore_error: text, ...Attached,
      scroll: z.nullish(z.object({ max_offset_from_bottom: z.number() })),
    })),
    agents: z._default(z.array(z.object({ pane_id: z.string(), terminal_id: z.string(), agent_status: z.catch(Status, "unknown"), state_change_seq: z._default(z.number(), 0), completion_seq: z.nullish(z.number()), agent_session: Session, ...Attached })), []),
  }),
});

const Info = z.object({
  pane: z.object({
    pane_id: z.string(), terminal_id: z.string(), foreground_cwd: text, cwd: text, agent_session: Session, agent: text, title: text, terminal_title: text,
    scroll: z.nullish(z.object({ offset_from_bottom: z.number(), max_offset_from_bottom: z.number(), viewport_rows: z.number() })),
  }),
});
const Agent = z.object({ pane_id: z.string(), terminal_id: z.string(), agent: text, agent_status: z.catch(Status, "unknown"), state_change_seq: z._default(z.number(), 0), title: text, terminal_title: text, foreground_cwd: text, cwd: text });
const Agents = z.object({ agents: z.array(Agent) }), OneAgent = z.object({ agent: Agent });
/** It leaves the processes out of a terminal that has just been opened, as on Windows, until its shell runs. */
const Processes = z.object({
  process_info: z.object({ shell_pid: z.nullish(z.number()), foreground_process_group_id: z.nullish(z.number()), foreground_processes: z._default(z.array(z.object({ pid: z.number(), argv: z.nullish(z.array(z.string())) })), []) }),
});
const Layout = z.object({ layout: z.object({ focused_pane_id: z.string(), area: z.object({ width: z.number(), height: z.number() }), zoomed: z.boolean(), panes: z.array(z.object({ pane_id: z.string(), rect: z.looseObject({ width: z.number(), height: z.number() }) })) }) });
const Made = z.object({ pane_id: z.string(), terminal_id: z.string() });
/** herdr answers so too where it leaves all as it is. */
const Done = z.object({ changed: z.boolean(), reason: text });
const Moved = z.object({ move_result: z.object({ ...Done.shape, created_tab: z.nullish(z.object({ tab_id: z.string() })), source_layout: z.nullish(z.object({ focused_pane_id: z.string() })) }) });
type Layouts = z.infer<typeof Snapshot>["snapshot"]["layouts"];
const markOf = ({ terminal_id, state_change_seq }: { terminal_id: string; state_change_seq: number }, change = state_change_seq): string => `${terminal_id}.${change}`;
const Read = z.object({ read: z.object({ text: z.string() }) });

/** herdr names each split by the way to it (`split_1_01`: first, then second), and tells the panes in their order. */
function shapeOf({ panes, splits }: Layouts[number]): Shape {
  const left = [...panes], at = new Map(splits.map((split) => [split.id.replace(/^split_\d+_(?:root)?/, ""), split]));
  const shape = (path: string): Shape => {
    const split = at.get(path);
    if (!split) return { pane: left.shift()!.pane_id };
    return { split: split.direction, share: split.ratio, first: shape(`${path}0`), second: shape(`${path}1`) };
  };
  return shape("");
}

const Listed = z.object({ path: z.string(), branch: text, is_detached: z.boolean(), is_prunable: z.boolean(), open_workspace_id: text });
/** A checkout of a large repository takes its time. */
const GIT_MS = 55_000;

/** In git's own words, which herdr asks for in English: there is such a folder, or there was one until somebody deleted it by hand. */
const TAKEN = /fatal: '([^'\n]+)' (?:already exists|is a missing but already registered worktree)/;
/** A free folder beside the one that is taken, called as the branch is. */
function freeBeside(taken: string, branch: string): string {
  const name = branch.replaceAll("/", "-");
  for (let n = 1; ; n++) {
    const folder = join(dirname(taken), n === 1 ? name : `${name}-${n}`);
    if (folder !== taken && !existsSync(folder)) return folder;
  }
}

/** What somebody called a tab: herdr calls one without a name by its place. */
function nameOf(tabs: z.infer<typeof Snapshot>["snapshot"]["tabs"], { tab_id, workspace_id, label }: (typeof tabs)[number]): string | null {
  const place = tabs.filter((tab) => tab.workspace_id === workspace_id).findIndex((tab) => tab.tab_id === tab_id);
  return label && label !== String(place + 1) ? label : null;
}

/** What herdr lays its panes out in while no window of its own is open. */
const NO_WINDOW = { width: 120, height: 40 };
const hasWindow = ({ width, height }: { width: number; height: number }): boolean => width !== NO_WINDOW.width || height !== NO_WINDOW.height;

/** The keys that its `send_keys` has no name for, as every terminal sends them. */
const NAMELESS: Readonly<Record<string, string>> = { "ctrl+end": "\x1b[1;5F" };

/** What herdr says of a pane, as of the agent there. */
type Said = Omit<z.infer<typeof Agent>, "agent_status" | "state_change_seq">;
const titleOf = ({ title, terminal_title }: Pick<Said, "title" | "terminal_title">): string | null => title || terminal_title || null;
/** Who is in a pane, and the process that says so. */
interface Who { agent: string | null; pid: number | undefined }
/** So long that counts while herdr says nothing else of the pane, as a shell starts a program without a word; and where a command proves whom herdr means too: with another one there it would say something else. */
const KNOWN_MS = 2_000, MEANT_MS = 10_000;

/** What the system says of a program that is not there, or that it cannot run, tells nobody what to do. */
function notStarted(error: unknown, program: string): never {
  const { code, message } = error as NodeJS.ErrnoException;
  if (code === "ENOENT" || code === "EACCES" || code === "ENOEXEC") throw new Error(`herdr could not be started. Set OVIS_HERDR_BIN to its full path: ${program} is not there, or cannot be run`);
  throw new Error(`herdr could not be started: ${message}`);
}

/** herdr 1, over its socket. `command`: how its program is started, which alone opens a terminal, on Windows in a way of its own. `moved` and `finished`: the files that say which panes went to another workspace, and what is known of the ends of its agents. `owner`: the host's word on a pane where no command tells who is there. `shows`: which of the values that plugins attached herdr's own list has of an agent, in its order. */
export function herdr(socket: string, command: readonly string[] = [process.env["OVIS_HERDR_BIN"] || "herdr"], windows = process.platform === "win32", moved: string | null = null, finished: string | null = null, owner?: Owner, shows: (agent: string | null, tokens: Readonly<Record<string, unknown>>) => readonly string[] = () => []): Runtime {
  const ids = new PaneIds(moved), ends = new Ends(finished);
  let last: Promise<unknown> = Promise.resolve();
  /** One after the other, 1 ms each: of calls that come together herdr lets some wait for its next look, 100 ms later. */
  const ask = (method: string, params?: object, access?: AbortSignal, still?: () => void): Promise<unknown> => {
    const answer = last.then(() => { access?.throwIfAborted(); return askOne(socket, method, params && ids.asked(params), undefined, still); });
    last = answer.catch(() => {});
    return answer;
  };
  const snapshot = async (still?: () => void) => ids.of(Snapshot.parse(await ask("session.snapshot", undefined, undefined, still)).snapshot);
  const info = async (pane_id: string) => Info.parse(await ask("pane.get", { pane_id })).pane;
  const text = async (pane_id: string, how: object): Promise<string> => Read.parse(await ask("pane.read", { pane_id, ...how })).read.text.replaceAll("\r\n", "\n");
  /** The pane's own program first, then what that runs. */
  const processes = async (pane_id: string) => {
    const { shell_pid, foreground_process_group_id: own, foreground_processes: all } = Processes.parse(await ask("pane.process_info", { pane_id })).process_info;
    return { shell: shell_pid ?? null, running: all.map(({ pid, argv }) => ({ pid, argv: argv ?? [] })).sort((a, b) => Number(b.pid === own) - Number(a.pid === own)) };
  };
  const untolds = new Untolds(), inside = new Map<string, { of: string; said: string; at: number; lasts: number; who: Who }>();
  /**
   * Who is in a pane, by what runs there: herdr calls it by the first program there that it knows, for an OmO by the Claude
   * that works for it, as it knows no OmO. That is asked for once herdr says something else of the pane, and again after a
   * while. `change`: the last one of the status of whom herdr means.
   */
  const whoIn = async (pane: Said, change = 0): Promise<Who> => {
    const { pane_id: id, terminal_id } = pane, told = pane.agent || null, title = titleOf(pane), last = inside.get(id), age = Date.now() - (last?.at ?? 0);
    // before a title may stand a sign that turns
    const of = JSON.stringify([terminal_id, told]), said = JSON.stringify([of, told && change, title?.replace(/^\P{L}+/u, "")]);
    if (last?.said === said && age >= 0 && age < last.lasts) return last.who;
    const seen = await processes(id).catch(() => null), { shell = null, running = [] } = seen ?? {}, { agent, by } = whoIsIn({ told, commands: running.map(({ argv }) => argv), title });
    // while that cannot be read, it is who it was, as long as herdr means the same one
    if (!seen && last?.of === of) return last.who;
    // on Windows herdr names its shell alone, or what that started first
    const own = by === undefined || windows ? await owner?.({ folder: pane.foreground_cwd || pane.cwd || "", shell, processes: running }).catch(() => undefined) : undefined;
    const who = { agent: own ?? agent, pid: running[by ?? 0]?.pid };
    // herdr's word alone is kept for no other look: a launcher may give way to the agent, as none can on Windows
    if (seen) inside.set(id, { of, said, at: Date.now(), lasts: !told || (by === undefined && windows) ? KNOWN_MS : by === undefined ? 0 : isOf(told, who.agent!) ? MEANT_MS : KNOWN_MS, who });
    return who;
  };
  /** What is known of an agent that herdr has no word for: what its title says, or nothing, until its own record does. */
  const untoldOf = (pane: Said, { agent: id, pid }: Who): Omit<State, "agent"> | null => {
    if (pane.agent || !id) return null;
    const agent = agentOf(id)!, program = `${pane.terminal_id}.${pid}`;
    return agent.says ? untolds.of(pane.pane_id, agent, program, titleOf(pane)) : { status: "unknown", mark: program, since: null };
  };
  /** The last pane of a repository's only own workspace takes the workspaces of its worktrees with it, in a herdr that was set to ask nothing. */
  const keepsWorktrees = async (closes: (pane: { pane_id: string; tab_id: string; workspace_id: string }) => boolean): Promise<void> => {
    const { workspaces, panes } = await snapshot(), workspace = panes.find(closes)?.workspace_id;
    // herdr itself still knows a pane by the id it had in another workspace
    if (!workspace) throw new Error("There is no such pane any more");
    const own = workspaces.find(({ workspace_id }) => workspace_id === workspace)?.worktree;
    const others = workspaces.filter(({ workspace_id, worktree }) => workspace_id !== workspace && worktree && worktree.repo_key === own?.repo_key);
    if (own && !own.is_linked_worktree && others.length > 0 && others.every(({ worktree }) => worktree!.is_linked_worktree) && panes.every((pane) => pane.workspace_id !== workspace || closes(pane))) {
      throw new Error("The workspaces of its worktrees would close with it. Close those first");
    }
  };
  const places = new Homes();
  /** So many changes have herdr's own focus for a moment. */
  let borrows = 0;
  const layout = async (pane_id: string) => Layout.parse(await ask("pane.layout", { pane_id })).layout;
  const runtime: Runtime = {
    kind: "herdr",
    ...windows && { console: true },
    async read() {
      const lent = borrows > 0, { version, workspaces, tabs, layouts, panes, agents, focused_pane_id: front } = await snapshot();
      const ended = ends.of(agents.map(({ pane_id: pane, terminal_id: terminal, state_change_seq: change, agent_status: status, completion_seq }) => ({ pane, terminal, change, status, completed: typeof completion_seq === "number" })), front);
      const runs = new Map(agents.map((agent) => [agent.pane_id, agent])), who = new Map(await Promise.all(panes.map(async (pane) => [pane.pane_id, await whoIn(pane, runs.get(pane.pane_id)?.state_change_seq)] as const)));
      const untold = new Map(panes.map((pane) => [pane.pane_id, untoldOf(pane, who.get(pane.pane_id)!)]));
      untolds.keep(new Set(who.keys()));
      for (const id of inside.keys()) if (!who.has(id)) inside.delete(id);
      return {
        version, front: lent || borrows > 0 ? undefined : front || undefined,
        marks: new Map([...agents.map((agent) => [agent.pane_id, markOf(agent, ended.get(agent.pane_id))] as const), ...[...untold].flatMap(([id, its]) => its ? [[id, its.mark] as const] : [])]),
        workspaces: workspaces.map(({ workspace_id: id, label, active_tab_id, worktree, tokens }) => {
          const own = panes.filter((pane) => pane.workspace_id === id);
          return {
            kind: "workspace", id, name: label,
            ...typeof tokens?.["role"] === "string" && tokens["role"].trim().toLowerCase() === "background" && { background: true as const },
            panes: own.map((pane) => pane.pane_id),
            tabs: tabs.filter((tab) => tab.workspace_id === id).map((tab) => tab.tab_id),
            front: layouts.find(({ tab_id }) => tab_id === active_tab_id)?.focused_pane_id ?? undefined,
            // herdr knows the checkouts it opened as such. Of the others the shell's folder counts: a program may have gone into another one
            folder: worktree?.checkout_path ?? (places.of(id, own.map(({ terminal_id: term, cwd }) => ({ term, folder: cwd || "" }))) || undefined),
            repo: worktree ? { id: worktree.repo_key, linked: worktree.is_linked_worktree } : undefined,
            // it deletes no checkout but one that it opened itself
            ...worktree?.is_linked_worktree ? { worktrees: "deletes", checkout: worktree.checkout_path } : { worktrees: "starts" },
          };
        }),
        tabs: tabs.flatMap((tab) => {
          const { tab_id: id } = tab, layout = layouts.find((one) => one.tab_id === id);
          return layout ? [{ kind: "tab" as const, id, name: nameOf(tabs, tab), shape: shapeOf(layout), alone: layout.zoomed ? layout.focused_pane_id : null }] : [];
        }),
        panes: panes.map((pane) => {
          const { agent: name } = who.get(pane.pane_id)!, its = untold.get(pane.pane_id), agent = name ? agentNamed(name) : null, own = ids.own(pane.pane_id), folder = pane.foreground_cwd || pane.cwd || "";
          // what herdr says of a Claude that works there for this one says nothing of what this one does
          const status = its ? its.status : !name || !isOf(pane.agent!, name) ? "unknown" : ended.has(pane.pane_id) ? "done" : pane.agent_status;
          const run = runs.get(pane.pane_id), line = (run?.display_agent || pane.display_agent)?.trim(), notes = [...line ? [line] : [], ...shows(pane.agent || null, pane.tokens ?? run?.tokens ?? {})];
          return {
            kind: "pane", id: pane.pane_id, ...own !== pane.pane_id ? { own } : {}, term: pane.terminal_id, agent, status, folder, ...its?.since ? { since: its.since } : {},
            given: pane.label || null, ...pane.label ? { named: true as const } : {}, titled: titleOf(pane), terminal: `${pane.terminal_id}.${runs.get(pane.pane_id)?.agent_session?.value}`, shellIn: pane.cwd ?? undefined,
            ...agent && pane.scroll?.max_offset_from_bottom === 0 ? { whole: true } : {}, ...notes.length > 0 ? { notes } : {}, ...pane.restore_error ? { unrestored: pane.restore_error } : {},
          };
        }),
      };
    },
    async state(pane) {
      const isIt = (agent: z.infer<typeof Agent>): boolean => ids.told(agent) === pane;
      const one = await ask("agent.get", { target: ids.own(pane) }).then((said) => OneAgent.parse(said).agent, (error: unknown) => { if (error instanceof Refusal && error.kind === "agent_not_found") return null; throw error; });
      // none is there, or another one by now, as herdr gives ids again; or it went to another workspace since all panes were read: then herdr knows it by another id, and its terminal tells which it is
      const found = one && isIt(one) ? one : Agents.parse(await ask("agent.list")).agents.find(isIt);
      if (!found?.agent) {
        const said = { ...await info(pane), pane_id: pane, agent: null }, who = await whoIn(said);
        return who.agent === null ? null : { agent: who.agent, ...untoldOf(said, who)! };
      }
      const { agent } = await whoIn({ ...found, pane_id: pane }, found.state_change_seq);
      return agent === null ? null : { agent, status: isOf(found.agent, agent) ? found.agent_status : "unknown", mark: markOf(found), since: null };
    },
    async screen(pane) {
      const [{ scroll }, visible] = await Promise.all([info(pane), text(pane, { source: "visible", format: "ansi", strip_ansi: false })]);
      // `visible` is what somebody scrolled to; `recent` ends where the screen does, and may begin above a screen with empty rows
      return scroll?.offset_from_bottom ? await text(pane, { source: "recent", format: "ansi", strip_ansi: false, lines: scroll.viewport_rows }) : visible;
    },
    // asked for its colours, herdr leaves a program's wheel alone: for the bare text it turns the wheel of an idle agent, in front of whoever looks
    history: async (pane, lines) => Bun.stripANSI(await text(pane, { source: "recent_unwrapped", format: "ansi", strip_ansi: false, lines })),
    async type(pane_id, input, access, still) {
      const text = "key" in input ? NAMELESS[input.key] : "command" in input ? `${input.command}\r` : pasted(input.text);
      if ("key" in input && text === undefined) await ask("pane.send_keys", { pane_id, keys: [input.key] }, access, still);
      else await ask("pane.send_text", { pane_id, text }, access, still);
    },
    // the names that its `pane.send_keys` has for them
    knows: async (_, key) => /^(?:(?:ctrl|alt|shift)\+)*(?:[a-z0-9`\\[\],=.';/-]|enter|tab|space|backspace|esc|up|down|left|right|f(?:[1-9]|1[0-2]))$/.test(key),
    async running(pane) {
      const [{ foreground_cwd, cwd, agent_session }, { running }] = await Promise.all([info(pane), processes(pane)]);
      const report = agent_session?.agent && agent_session.source && agent_session.kind
        ? { agent: agent_session.agent, source: agent_session.source, kind: agent_session.kind, value: agent_session.value } : undefined;
      return { folder: foreground_cwd || cwd || "", session: agent_session?.value ?? null, processes: running, ...report && { report } };
    },
    async open(pane_id, wanted, take) {
      const [{ terminal_id: terminal }, shell] = await Promise.all([info(pane_id), windows ? null : processes(pane_id).then(({ shell }) => shell)]);
      const screen = (): Promise<string> => text(pane_id, { source: "visible", format: "ansi", strip_ansi: false });
      const stands = async () => {
        for (let tries = 1; ; tries++) {
          const { pane_id: own, scroll } = await info(pane_id), { zoomed, focused_pane_id, area, panes } = await layout(pane_id);
          const rect = zoomed && focused_pane_id === own ? area : panes.find((pane) => pane.pane_id === own)?.rect;
          if (rect) return { scroll, area, rect: { zoomed, panes: panes.length, ...rect } };
          // it went there between the two
          if (tries === 3) throw new Error(`${pane_id} has no place`);
        }
      };
      /**
       * herdr tells the rows, and the place it has for the pane, which a scrollbar and maybe borders take from. With a
       * window of its own open the rows count: of two it tells the places in the one in front. While none is, they may be
       * what somebody left who looked, and the place is the size to go by: several panes have borders, unless one has all
       * the rows of its place. A pane that shares a border with the one under it has only its upper one.
       */
      const size = !windows ? () => sizeOf(shell) : async (): Promise<Grid> => {
        const { scroll, area, rect: { width, height, panes } } = await stands(), rows = scroll?.viewport_rows ?? 0, open = hasWindow(area);
        const near = rows === height - 2 || rows === height - 1, framed = open ? near : panes > 1 && rows !== height;
        // what somebody left who looked at it wider goes no further than its borders
        const most = width - (framed && !open ? 2 : 0);
        // a full screen has no scrollbar, which nobody tells: it is as wide as what stands there
        const shown = (await screen()).split("\n").map((line) => Bun.stringWidth(line));
        return {
          columns: Math.min(most, Math.max(width - (framed ? 3 : 1), ...shown)),
          rows: rows && (open || (framed && near)) ? rows : height - (framed ? 2 : 0),
        };
      };
      /**
       * With no window of its own open herdr leaves a program the size it was given last, also that of a small screen. So
       * it has at least the pane's place, which a scrollbar takes from and the borders of several panes.
       */
      const own = windows ? size : async (): Promise<Grid> => {
        const [now, { area, rect: { width, height, panes } }] = await Promise.all([size(), stands()]), framed = panes > 1;
        return hasWindow(area) ? now : { columns: Math.max(now.columns, width - (framed ? 3 : 1)), rows: Math.max(now.rows, height - (framed ? 2 : 0)) };
      };
      const holds = windows ? controlling(command, socket, terminal) : attaching(command, socket, terminal, size);
      return await herdrTerminal({
        hold: (...how) => { try { return holds(...how); } catch (error) { return notStarted(error, command[0]!); } }, size, own,
        watch: watching(command, socket, terminal, async (typed) => {
          await ask("pane.scroll", { pane_id, offset_from_bottom: 0 });
          await ask("pane.send_text", { pane_id, text: typed });
        }, async (lines) => {
          const { scroll } = await info(pane_id);
          if (!scroll?.max_offset_from_bottom) return false;
          await ask("pane.scroll", { pane_id, offset_from_bottom: Math.max(0, scroll.offset_from_bottom + lines) });
          return true;
        }),
        place: async () => JSON.stringify((await stands()).rect), screen,
        arrow: async (key) => { await ask("pane.scroll", { pane_id, offset_from_bottom: 0 }); await ask("pane.send_keys", { pane_id, keys: [key] }); },
      }, wanted, take);
    },
    async worktrees(workspace_id, repository) {
      return z.object({ worktrees: z.array(Listed) }).parse(await ask("worktree.list", repository === undefined ? { workspace_id } : { cwd: repository })).worktrees.map(({ path, branch, is_detached, is_prunable, open_workspace_id: open }) =>
        ({ path, branch: branch ?? null, ...is_detached && { detached: true as const }, ...is_prunable && { gone: true as const }, ...open && { open } }));
    },
    async change(change, access, isIt) {
      /** Not one after the other: git may take a while, and herdr answers others meanwhile. */
      const byGit = async (method: string, params: object): Promise<unknown> => { access?.throwIfAborted(); return await askOne(socket, method, { ..."repository" in change && change.repository !== undefined ? { cwd: change.repository } : { workspace_id: "workspace" in change && change.workspace }, ...params }, GIT_MS); };
      const act = (method: string, params: object): Promise<unknown> => ask(method, params, access);
      const done = ({ changed, reason }: z.infer<typeof Done>): void => { if (!changed) throw new Error(`herdr left it where it was: ${reason}`); };
      const made = async (pane: z.infer<typeof Made>): Promise<string> => {
        await snapshot().catch(() => {});
        const id = ids.told(pane);
        if (id === undefined) throw new Error("It was made, but is not among the panes");
        return id;
      };
      /** Does what takes herdr's own focus to the tabs of `panes`, and gives that back, unless it went with the first of them or somebody took it elsewhere. Until then nobody is told where that is. */
      const still = async (panes: [string, ...string[]], work: (...tabs: Layouts) => Promise<void>): Promise<void> => {
        borrows++;
        try { await borrowed(panes, work); } finally { borrows--; }
      };
      const borrowed = async (panes: [string, ...string[]], work: (...tabs: Layouts) => Promise<void>): Promise<void> => {
        const { layouts, focused_pane_id: front } = await snapshot(), tabs = panes.map((pane) => layouts.find((tab) => tab.panes.some(({ pane_id }) => pane_id === pane)));
        if (!tabs.every((tab) => tab !== undefined)) throw new Error("There is no such pane any more");
        try { await work(...tabs); } finally {
          await snapshot().then(({ focused_pane_id: now }) => front && front !== panes[0] && now !== front && tabs.some((tab) => tab.panes.some(({ pane_id }) => pane_id === now)) ? act("pane.focus", { pane_id: front }) : null).catch(() => {});
        }
      };
      const move = (panes: [string, ...string[]], to: (...tabs: Layouts) => object): Promise<void> => still(panes, async (...tabs) => {
        // herdr takes none out of a tab that shows one pane alone, and puts none into it
        for (const { zoomed, focused_pane_id: pane_id } of tabs) if (zoomed) await act("pane.zoom", { pane_id, mode: "off" });
        done(z.object({ move_result: Done }).parse(await act("pane.move", { pane_id: panes[0], destination: to(...tabs), focus: false })).move_result);
      });
      /** For what is brought to its end once it has begun, whether the device may still ask for it or not. Each word goes only to the herdr that somebody saw: another one gives the same ids to other panes. */
      const mover: Herdr = {
        ask: async (method, params, first) => {
          const answer = await ask(method, params, first ? access : undefined, isIt);
          if (method === "pane.swap") done(z.object({ swap: Done }).parse(answer).swap);
          return answer;
        },
        async move(params, first) {
          const { move_result: moved } = Moved.parse(await ask("pane.move", params, first ? access : undefined, isIt));
          done(moved);
          return { created_tab: moved.created_tab, source_layout: moved.source_layout && { focused_pane_id: runtime.told!(moved.source_layout.focused_pane_id) ?? moved.source_layout.focused_pane_id } };
        },
        async look() { const now = await snapshot(isIt); return { ...now, layouts: now.layouts.map((layout) => ({ ...layout, shape: shapeOf(layout) })) }; },
      };
      /** herdr's own focus is elsewhere for a moment, and nobody is told where. */
      const lends = async (work: Promise<void>): Promise<void> => { borrows++; try { await work; } finally { borrows--; } };
      switch (change.do) {
        case "new_workspace": return made(z.object({ root_pane: Made }).parse(await act("workspace.create", { cwd: change.folder, label: change.name }).catch(closedFolder)).root_pane);
        case "close_workspace": await keepsWorktrees(({ workspace_id }) => workspace_id === change.workspace); await ask("workspace.close", { workspace_id: change.workspace }, access, isIt); break;
        case "new_tab": return made(z.object({ root_pane: Made }).parse(await act("tab.create", { workspace_id: change.workspace, cwd: change.folder ?? null, label: change.name }).catch(closedFolder)).root_pane);
        case "new_worktree": {
          // herdr calls the folder by the plain letters and digits of the branch: 로그인 and 결제 both go to `worktree`
          const create = (path?: string, left = 5): Promise<unknown> => byGit("worktree.create", { branch: change.branch, base: change.base, label: change.name, focus: false, ...path && { path } }).catch((error: Error) => {
            const taken = TAKEN.exec(error.message)?.[1];
            if (!taken || left === 0) throw error;
            return create(freeBeside(taken, change.branch), left - 1);
          });
          return made(z.object({ root_pane: Made }).parse(await create()).root_pane);
        }
        case "open_worktree": return made(z.object({ root_pane: Made }).parse(await byGit("worktree.open", { path: change.path, focus: false })).root_pane);
        case "delete_worktree": {
          const { workspaces } = Snapshot.parse(await act("session.snapshot", {})).snapshot, shown = workspaces.find(({ workspace_id }) => workspace_id === change.workspace);
          if (shown?.worktree?.checkout_path !== change.folder) throw new Error(`${shown?.label ?? "This workspace"} is not on a worktree at ${change.folder} any more`);
          // herdr itself looks at nobody else
          await leavesNobody(change.workspace, change.folder, await runtime.read());
          await byGit("worktree.remove", { force: change.force ?? false });
          break;
        }
        case "split": return made(z.object({ pane: Made }).parse(await act("pane.split", { target_pane_id: change.pane, direction: change.to }).catch(closedFolder)).pane);
        case "close": await keepsWorktrees(({ pane_id }) => pane_id === change.pane); await act("pane.close", { pane_id: change.pane }); break;
        case "close_tab": await keepsWorktrees(({ tab_id }) => tab_id === change.tab); await act("tab.close", { tab_id: change.tab }); break;
        case "name": await act("pane.rename", { pane_id: change.pane, label: change.name || null }); break;
        case "name_tab": await act("tab.rename", { tab_id: change.tab, label: change.name }); break;
        case "name_workspace": await act("workspace.rename", { workspace_id: change.workspace, label: change.name }); break;
        case "place_tab": {
          const { tabs } = await snapshot(), own = tabs.find(({ tab_id }) => tab_id === change.tab)?.workspace_id;
          const order = tabs.filter(({ workspace_id }) => workspace_id === own).map(({ tab_id }) => tab_id), at = change.before === null ? order.length : order.indexOf(change.before);
          if (!own || at < 0) throw new Error("There is no such tab any more");
          // herdr counts the places between the tabs as they stand before this one leaves its own
          await act("tab.move", { tab_id: change.tab, insert_index: at });
          break;
        }
        case "order_workspaces": {
          for (const { id: workspace_id, at } of movesTo((await snapshot()).workspaces.map(({ workspace_id }) => workspace_id), change.workspaces)) await act("workspace.move", { workspace_id, insert_index: at });
          break;
        }
        case "to_workspace": {
          const { tabs } = await snapshot();
          await move([change.pane], ({ tab_id, panes }) => ({ type: "new_tab", workspace_id: change.workspace, label: panes.length === 1 ? nameOf(tabs, tabs.find((tab) => tab.tab_id === tab_id)!) : null }));
          break;
        }
        case "bring": await move([change.pane, change.beside], (_from, { tab_id }) => ({ type: "tab", tab_id, target_pane_id: change.beside, split: "right" })); break;
        case "put": await lends(put(mover, change)); break;
        case "own_tab": {
          const { tabs } = await snapshot();
          await lends(ownTab(mover, change, (id) => { const tab = tabs.find(({ tab_id }) => tab_id === id); return tab ? nameOf(tabs, tab) : null; }));
          break;
        }
        case "swap": await still([change.pane, change.with], async () => done(z.object({ swap: Done }).parse(await act("pane.swap", { source_pane_id: change.pane, target_pane_id: change.with })).swap)); break;
        case "share": await act("layout.set_split_ratio", { tab_id: change.tab, path: change.path, ratio: change.share }); break;
        case "alone": await act("pane.zoom", { pane_id: change.pane, mode: change.on ? "on" : "off" }); break;
      }
      return null;
    },
    watched: async (pane) => hasWindow((await layout(pane)).area),
    own: (pane) => ids.own(pane),
    told: (own) => ids.told({ pane_id: own, terminal_id: "" }),
    // only a look in its own window counts for herdr
    seen: async () => false,
    find: (pane, asked, access) => find((method, params) => ask(method, params, access), pane, asked),
    lines: (pane, asked, access) => lines((method, params) => ask(method, params, access), pane, asked),
  };
  return runtime;
}
