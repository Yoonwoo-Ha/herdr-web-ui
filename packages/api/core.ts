import { readFile, readlink } from "node:fs/promises";
import * as z from "zod/mini";
import { agentNamed, agentOf, whoIsIn } from "../agents/index.ts";
import { panesIn } from "../wire/shape.ts";
import type { Status, Workspace } from "../wire/v1.ts";
import { attach, isKey } from "./core-attach.ts";
import { changeCore, type Seen } from "./core-change.ts";
import { APART, appLayout, checkoutOf, type Kept, NAMED, OTHER, ownLayout, tabId, withPanes } from "./core-layout.ts";
import { Refusal } from "./ask.ts";
import { EXEC_SECONDS, type Line, lineTo, type Machine, ownLine } from "./core-line.ts";
import { Holds, UNWATCHED } from "./core-hold.ts";
import { coreTerminal } from "./core-terminal.ts";
import { type Found, folderName, Homes, pasted, type Reading, type Running, type Runtime, type State, termOf } from "./runtime.ts";
import { type Untold, Untolds } from "./untold.ts";
import { WorksAt } from "./works-at.ts";
import { worktreesOf } from "./worktrees.ts";

const text = z.nullish(z.string());
/** What a program says of itself (OSC 7501). */
const Report = z.object({ app: text, state: text, kind: text, msg: text, title: text });

/** What is read of a terminal in hc's `terminal.list`; it says a lot more. */
const Terminal = z.object({
  address: z.string(), state: z.string(), cwd: z.string(), name: text, title: text, parent: text, die_with_parent: z.optional(z.boolean()),
  turn: z.nullish(z.number()), labels: z._default(z.record(z.string(), z.string()), {}),
  status: z.nullish(Report), records: z._default(z.record(z.string(), Report), {}), status_ms: z.nullish(z.number()),
  cols: z.optional(z.number()), rows: z.optional(z.number()), pid: z.nullish(z.number()), created_ms: z.nullish(z.number()), foreground: z.nullish(z.object({ name: text, cwd: text, pid: z.nullish(z.number()), argv: z.nullish(z.array(z.string())) })),
});
type Terminal = z.infer<typeof Terminal>;
const Terminals = z.object({ terminals: z.array(Terminal) });
/** `holders`: the processes that hold the programs of the terminals, more than one after an update. An older one tells of none. */
const Server = z.object({ version: z.string(), holders: z._default(z.array(z.object({ instance: z.string() })), []), keeps_running_after_logout: z.nullish(z.boolean()), logout_linger_user: text });
const Ended = z.object({ terminals: z.array(z.object({ address: z.string(), reason: text, finished_ms: z.nullish(z.number()) })) });
/** `version` is what it is written back with: herdr-core refuses that where somebody else has written it since. */
const Document = z.object({ value: z.optional(z.unknown()), version: z.number() });

const markOf = ({ address, turn, status_ms }: Terminal): string => `${address}.${turn ?? 0}.${status_ms ?? 0}`;
/** Who is in front, before that says anything of itself: herdr-core tells one command, and the name of its file, which may be a script's. */
const inFront = ({ foreground }: Terminal): string | null => foreground ? whoIsIn({ told: null, commands: [foreground.argv ?? [], [foreground.name ?? ""]] }).agent : null;
/** What is known of an agent whose program says nothing of itself: what its title says. */
function untoldIn(terminal: Terminal, untolds: Untolds): Untold | null {
  const { address, status, records, foreground, title } = terminal, agent = status || Object.keys(records).length > 0 ? undefined : agentOf(inFront(terminal) ?? "");
  return agent?.says ? untolds.of(address, agent, `${address}.${foreground!.pid}`, title ?? null) : null;
}

const sinceOf = ({ status, status_ms }: Terminal): number | null => status ? status_ms ?? null : null;

/**
 * Called blocked, and still at rest: one that is to be signed in, and Antigravity whose turn ended on a plan, for its line
 * takes the reply. Of a dialog that stands there all the same its screen tells.
 */
const takesWords = ({ app, state, kind, msg }: z.infer<typeof Report>): boolean =>
  state === "blocked" && (kind === "auth" || (app === "antigravity" && kind === "permission" && msg === "Approve plan"));

/** By address, the turn each terminal had when it was first read. */
type FirstTurns = Map<string, number>;

/**
 * hc's word, but that `herdr.seen` decides between finished and at rest: the last turn somebody looked at, which every
 * Herdr client writes. Where nobody has yet, a turn that ended since the terminal was first read is finished. One that
 * an error ended is no other.
 */
function statusOf({ address, turn, labels }: Terminal, said: string | null | undefined, first: FirstTurns): Status {
  if (said === "working" || said === "blocked") return said;
  const state = said === "error" ? "idle" : said;
  if (state !== "done" && state !== "idle") return "unknown";
  const seen = labels["herdr.seen"] ?? "";
  const now = turn ?? 0;
  if (/^\d{1,15}$/.test(seen)) return now > Number(seen) ? "done" : "idle";
  return now > (first.get(address) ?? now) ? "done" : state;
}

function paneOf(terminal: Terminal, first: FirstTurns, untolds: Untolds): Found {
  const { address: id, status, records, foreground, labels, title, name } = terminal;
  const folder = foreground?.cwd || terminal.cwd;
  // a program that waits before its first report, for a trust dialog say, says so in a record of its own
  const report = status ?? Object.values(records).find((record) => record.state === "blocked");
  const own = untoldIn(terminal, untolds), program = report?.app ?? inFront(terminal);
  const agent = program ? agentNamed(program) : null, since = own ? own.since : agent && sinceOf(terminal);
  const background = agent && report?.state === "working" && agentOf(agent.id)?.background?.told?.(report.msg ?? "");
  // Antigravity leaves its terminal the shell's title and names its conversation in its reports. Where it is known what an agent's title says, that counts
  const known = agent && agentOf(agent.id), named = agent && report?.title?.trim(), titled = !known?.topic && named || title;
  return { kind: "pane", id, term: id, agent, status: own ? own.status : statusOf(terminal, report?.state, first), folder, given: labels["ovis.pane"] || name || null, ...labels["ovis.pane"] ? { named: true as const } : {}, titled: titled || null, ...known?.reportsTopic && named ? { reported: named } : {}, terminal: `${id}.${foreground?.pid}`, shellIn: terminal.cwd, made: terminal.created_ms ?? undefined, ...background ? { background } : since ? { since } : {}, ...agent && report?.state === "error" ? { failed: true as const } : {} };
}

/** null for a terminal without an agent. */
export function stateOf(terminal: Terminal, first: FirstTurns, untolds = new Untolds()): State | null {
  const { agent, status, background } = paneOf(terminal, first, untolds), untold = untoldIn(terminal, untolds);
  if (!agent || terminal.state !== "live") return null;
  return { agent: agent.id, status, background, mark: untold?.mark ?? markOf(terminal), since: untold?.since ?? sinceOf(terminal), ...terminal.status && takesWords(terminal.status) ? { otherwise: statusOf(terminal, "idle", first) } : {} };
}

/** What the Herdr app writes on a terminal: `<workspace> / <tab>`, a tab without a name by its number among the app's own. */
const whereOf = ({ labels }: Terminal): string[] => (labels["where"] ?? "").split(" / ").map((part, at) => at === 1 && /^\d+$/.test(part.trim()) ? "" : part.trim());
const letters = (name: string): string => name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
/** Whether a tab's name is only the agent's in it, which the app gives every tab until somebody names it. */
const isAgentsName = (name: string, { agent }: Pick<Found, "agent">): boolean =>
  agent !== null && [agent.id, agent.name, ...agentOf(agent.id)?.reportedAs ?? []].some((called) => letters(called) === letters(name));

/** A terminal of another machine this core reaches (`vps/t14`) is not this PC's. */
const isShown = ({ state, address }: Terminal): boolean => state === "live" && !address.includes("/");

/**
 * hc has terminals and no workspaces or tabs: where a terminal stands says the Herdr app's document, then the terminal's
 * labels, then the terminal that started it. The documents give the order and the shapes, and what neither names comes
 * after, a terminal without a tab in one of its own.
 */
export function arrange(terminals: readonly Terminal[], app: Kept[] | null, own: Kept[] | null, first: FirstTurns = new Map(), places = new Homes(), untolds = new Untolds()): Omit<Reading, "version"> & Pick<Seen, "unnamed"> {
  const live = new Map(terminals.filter(isShown).map((terminal) => [terminal.address, terminal]));
  const panes = new Map([...live].map(([address, terminal]) => [address, { ...paneOf(terminal, first, untolds), ...terminal.parent && terminal.parent !== address && live.has(terminal.parent) ? { parent: terminal.parent } : {} }]));
  const placed = new Map((app ?? []).flatMap(({ id, tabs }) => tabs.flatMap((tab) => tab.shape ? panesIn(tab.shape).map((pane) => [pane, { workspace: id, tab: tab.id }] as const) : [])));
  const workspaceOf = (terminal: Terminal, from: readonly string[] = []): string => {
    const parent = terminal.parent && !from.includes(terminal.parent) ? live.get(terminal.parent) : undefined;
    return placed.get(terminal.address)?.workspace ?? (terminal.labels["herdr.space"] || (parent && terminal.labels[APART] !== "1" ? workspaceOf(parent, [...from, terminal.address]) : OTHER));
  };
  const kept = app ?? own ?? [];
  /** `loose`: no labels make it a tab, so that it could take another terminal. */
  type Home = { workspace: string; tab: Kept["tabs"][number]; members: Terminal[]; loose?: boolean; starter?: string | null | undefined };
  const homes = new Map(kept.flatMap(({ id: workspace, tabs }) => tabs.map((tab) => ({ ...tab, id: tabId(workspace, tab.id) })).map((tab): [string, Home] => [tab.id, { workspace, tab, members: [] }]))), homeOf = new Map<string, Home>();
  for (const terminal of live.values()) {
    const { address, labels, parent } = terminal, workspace = workspaceOf(terminal);
    const named = placed.get(address)?.tab ?? (labels["herdr.space"] === workspace ? labels["herdr.tab"] : undefined);
    const id = named ? tabId(workspace, named) : tabId(workspace, "", address);
    const home = homes.get(id) ?? { workspace, tab: { id, name: null, shape: null, alone: null }, members: [], loose: !named, starter: labels["herdr.space"] || labels[APART] === "1" ? null : parent };
    homes.set(id, home);
    homeOf.set(address, home);
    home.members.push(terminal);
  }
  // what a terminal started stands right after it, unless it was given a place
  const all = [...homes.values()].filter(({ members }) => members.length > 0), inOrder = new Set<Home>();
  const starterOf = ({ starter }: Home): Home | undefined => starter ? homeOf.get(starter) : undefined;
  const put = (home: Home): void => {
    if (inOrder.has(home)) return;
    inOrder.add(home);
    for (const other of all) if (starterOf(other) === home) put(other);
  };
  for (const home of all) if (!starterOf(home)) put(home);
  for (const home of all) put(home);
  /** The app's word goes first where it runs: what it wrote on the terminals stays there after it, and names given here come then. */
  const called = (byApp: string | null | undefined, given: string | undefined): string | null => (app ? byApp || given : given || byApp) || null;
  const tabs = [...inOrder].map(({ workspace, tab: { id, name, shape, alone }, members, loose }) => {
    const addresses = members.map(({ address }) => address), stands = withPanes(shape, addresses), pane = panesIn(stands).map((id) => panes.get(id)!).find(({ agent }) => agent);
    const byApp = name || members.map((terminal) => whereOf(terminal)[1]).find(Boolean), given = members.map(({ labels }) => labels["ovis.tab"]).find(Boolean);
    return { workspace, members, tab: { kind: "tab" as const, id, name: called(byApp && !(pane && isAgentsName(byApp, pane)) ? byApp : null, given), shape: stands, alone: alone && addresses.length > 1 && addresses.includes(alone) ? alone : null, ...app || !own || loose || workspace === OTHER ? { fixed: true as const } : {} } };
  });
  /** The terminal of a workspace that says where it works. */
  const worksAt = (id: string, members: readonly Terminal[]): Terminal => { const folder = places.of(id, members.map(({ address, cwd }) => ({ term: termOf(panes.get(address)!), folder: cwd }))); return members.find(({ cwd }) => cwd === folder)!; };
  const unnamed = new Set<string>();
  const nameOf = (id: string, members: readonly Terminal[]): string => {
    if (id === OTHER) return "Other terminals";
    const space = app?.find((candidate) => candidate.id === id);
    const byApp = space?.name || members.map((terminal) => whereOf(terminal)[0]).find(Boolean), given = members.map(({ labels }) => labels["ovis.workspace"]).find(Boolean);
    const name = called(byApp, given), works = worksAt(id, members), checkout = members.map(checkoutOf).find(Boolean);
    // Ovis writes the folder's name on a new one too, for clients that only read that. One on a checkout stays there, and so does its name
    if (!checkout && (!name || (name === folderName(works.cwd) && !members.some(({ labels }) => labels[NAMED] === "1")))) unnamed.add(id);
    return name ?? folderName(space?.folder || checkout?.checkout_path || panes.get(works.address)!.folder);
  };
  /** Where a workspace works. The other terminals have nothing in common. */
  const placeOf = (id: string, members: readonly Terminal[]): Pick<Workspace, "folder" | "repo" | "loose" | "worktrees"> => {
    if (id === OTHER) return { loose: true };
    const checkout = members.map(checkoutOf).find(Boolean), worktrees = app || !own ? {} : { worktrees: "deletes" as const };
    if (checkout) return { ...worktrees, folder: checkout.checkout_path, repo: { id: checkout.repo_key, linked: checkout.is_linked_worktree } };
    return { ...worktrees, folder: app?.find((candidate) => candidate.id === id)?.folder || worksAt(id, members).cwd };
  };
  const ids = new Set([...kept.map(({ id }) => id), ...tabs.map(({ workspace }) => workspace)]);
  const others = ids.delete(OTHER) ? [OTHER] : [];
  return {
    workspaces: [...ids, ...others].flatMap((id) => {
      const own = tabs.filter(({ workspace }) => workspace === id), ids = own.flatMap(({ tab }) => panesIn(tab.shape)), members = ids.map((pane) => live.get(pane)!);
      return own.length ? [{ kind: "workspace" as const, id, name: nameOf(id, members), panes: ids, tabs: own.map(({ tab }) => tab.id), ...placeOf(id, members) }] : [];
    }),
    unnamed,
    tabs: tabs.map(({ tab }) => tab),
    panes: [...panes.values()],
    marks: new Map([...live].map(([address, terminal]) => [address, untoldIn(terminal, untolds)?.mark ?? markOf(terminal)])),
  };
}

const Single = z.extend(Terminal, {
  cols: z.number(), rows: z.number(), pid: z.nullish(z.number()),
  foreground: z.nullish(z.object({ name: text, pid: z.nullish(z.number()), argv: z.nullish(z.array(z.string())), cwd: text })),
});

/**
 * What stands in front in the terminal of this shell where that hides itself, as Codex does on Linux: herdr-core says
 * nothing of it then, as of a script. Its command is to be read all the same, and it was started in the folder the shell is in.
 */
async function hiddenIn(shell: number | null | undefined): Promise<{ folder?: string; front?: Running["processes"][number] }> {
  if (!shell || process.platform !== "linux") return {};
  const pid = await readFile(`/proc/${shell}/stat`, "utf8").then((line) => Number(line.slice(line.lastIndexOf(")")).split(" ")[6]), () => 0);
  // so does the program of another user, whose terminal it then is
  if (!await readlink(`/proc/${pid}/exe`).then(() => false, ({ code }) => code === "EACCES") || !(await readFile(`/proc/${pid}/status`, "utf8").catch(() => "")).includes(`\nUid:\t${process.getuid?.()}\t`)) return {};
  const [argv, folder] = await Promise.all([readFile(`/proc/${pid}/cmdline`, "utf8").catch(() => ""), readlink(`/proc/${shell}/cwd`).catch(() => "")]);
  return { folder, front: { pid, argv: argv.split("\0").slice(0, -1) } };
}

const Ran = z.object({ code: z.nullish(z.number()), stdout: z.string(), timed_out: z.boolean(), truncated: z.boolean() });
/** So much of a file herdr-core takes at once. */
const PUT_BYTES = 8 * 1024 * 1024;

/** herdr-core, over its socket. `env`: what a shell started here gets over the core's own environment, which is that of whoever started it. `machine`: another one, which this core reaches, is shown in place of this PC. `heard`: when a holder died last, by whoever listens all the while: a terminal that is kept has a shell again soon after, and says nothing of it. `sizes`: the file that keeps the size of those nobody looks at. */
export function core(socket: string, env: () => Promise<Record<string, string>> = async () => ({}), machine: Machine | null = null, heard = (): number => 0, sizes: string | null = null): Runtime {
  const { ask, placeOf }: Line = machine ? lineTo(socket, machine) : ownLine(socket);
  let first: FirstTurns = new Map();
  const places = new Homes(), holds = new Holds(socket, sizes), untolds = new Untolds(), works = new WorksAt();
  let holders: string | undefined, lost = 0;
  /** When a holder died last. Only where they are other ones than before, the terminals that have ended are asked for. */
  const lostAt = async (now: string): Promise<number> => {
    if (now !== holders) {
      const { terminals } = Ended.parse(await ask("terminal.list", { all: true }));
      // one that was told keeps its time, also once those terminals are gone
      lost = Math.max(lost, ...terminals.map(({ address, reason, finished_ms }) => reason === "holder_lost" && !address.includes("/") ? finished_ms ?? 0 : 0));
      holders = now;
    }
    // the same loss is heard of a little later than it was written down
    return heard() - lost > 5_000 ? heard() : lost;
  };
  const look = async (): Promise<Seen> => {
    // the documents before the terminals: so none is missing that whoever wrote them had
    const [app, own] = await Promise.all(["herdr-app", "ovis-layout"].map(async (name) => Document.parse(await ask("doc.get", { name }))));
    const terminals = await Promise.all(Terminals.parse(await ask("terminal.list")).terminals.map(async (one) =>
      one.status && !one.foreground && !machine ? { ...one, foreground: { cwd: (await hiddenIn(one.pid)).folder } } : one));
    holds.back(terminals.map(({ address, cols: columns, rows, created_ms }) => ({ terminal: placeOf(address), columns, rows, made: created_ms ?? 0 })));
    first = new Map(terminals.map(({ address, turn }) => [address, first.get(address) ?? turn ?? 0]));
    const shown = new Set(terminals.filter(isShown).map(({ address }) => address));
    untolds.keep(shown);
    const layout = appLayout(app!.value, (terminal) => shown.has(terminal));
    const seen = { ...arrange(terminals, layout, ownLayout(own!.value), first, places, untolds), terminals, byApp: layout !== null, document: own! };
    // the app says itself where its workspaces work, and the folders of another machine are not on this disk
    return layout || machine ? { ...seen, unnamed: new Set() } : { ...seen, workspaces: await works.of(seen.workspaces, seen.panes, seen.unnamed) };
  };
  const single = async (terminal: string) => Single.parse(await ask("terminal.get", { terminal }));
  const attached = async (pane: string, write?: Parameters<typeof attach>[2]) => attach(socket, { ...await single(pane), address: placeOf(pane) }, write);
  const exec: NonNullable<Runtime["exec"]> = async (argv) => {
    const { code = null, stdout, timed_out, truncated } = Ran.parse(await ask("machine.exec", { argv, env: { LC_ALL: "C" }, timeout: EXEC_SECONDS }));
    if (timed_out) throw new Refusal("machine.exec: that machine took too long", "timeout");
    return { code, out: Buffer.from(stdout, "base64"), cut: truncated };
  };
  const put: NonNullable<Runtime["put"]> = async (terminal, name, file, access) => {
    const parts: string[] = [];
    try {
      for (let at = 0; at === 0 || at < file.length; at += PUT_BYTES) {
        const data = Buffer.from(file.subarray(at, at + PUT_BYTES)).toString("base64");
        parts.push(z.object({ path: z.string() }).parse(await ask("terminal.put", { terminal, name, data }, access)).path);
      }
      access?.throwIfAborted();
      if (parts.length > 1 && (await exec(["/bin/sh", "-c", 'cat "$@" >> "$0" && rm "$@"', ...parts])).code !== 0) throw new Error(`${parts[0]} could not be put together there`);
      access?.throwIfAborted();
      return parts[0]!;
    } catch (error) {
      // nobody is told of what is there of it
      if (parts.length > 0) await exec(["/bin/sh", "-c", 'rm -f "$@"', "sh", ...parts]).catch(() => {});
      throw error;
    }
  };
  return {
    kind: "herdr-core", tellsBackground: true, ...machine && { elsewhere: machine.name, exec, put },
    async read() {
      const [{ workspaces, tabs, panes, marks }, said] = await Promise.all([look(), ask("server.status")]);
      const status = Server.parse(said), lost = machine ? 0 : await lostAt(status.holders.map(({ instance }) => instance).join());
      return {
        version: status.version, workspaces, tabs, panes, marks,
        ...status.keeps_running_after_logout === false ? { logout: { user: status.logout_linger_user || null } } : {}, ...lost > 0 ? { lost } : {},
      };
    },
    async worktrees(id, repository) {
      const { workspaces } = await look(), workspace = workspaces.find((one) => one.id === id);
      if (!workspace) throw new Error(`There is no workspace ${id}`);
      return await worktreesOf(repository === undefined ? workspace : { ...workspace, folder: repository }, workspaces);
    },
    change: (change, access) => changeCore((method, params) => ask(method, params, access), async () => { const now = await look(); access?.throwIfAborted(); return now; }, env, change, machine === null),
    state: async (pane) => stateOf(await single(pane), first, untolds),
    screen: async (pane) => (await attached(pane)).screen,
    async history(terminal, lines) {
      // a program on the alternate screen keeps its own: herdr-core would turn its wheel to read it, in front of whoever looks
      const { screen, alternate } = await attached(terminal);
      if (alternate) return Bun.stripANSI(screen);
      // it answers the whole screen, and so many lines from above that
      const { text } = z.object({ text: z.string() }).parse(await ask("terminal.read", { terminal, lines }));
      return text.trimEnd().split("\n").slice(-lines).join("\n");
    },
    async type(pane, input, access, still) {
      await attached(pane, (keys) => {
        access?.throwIfAborted();
        still?.();
        return "text" in input ? pasted(input.text) : "command" in input ? `${input.command}\r` : keys(input.key);
      });
    },
    // some a program has only once it has asked for them, which its paint tells
    knows: async (pane, key) => isKey(key) || (await attached(pane)).has(key),
    async running(pane) {
      const { cwd, foreground, pid } = await single(pane), { folder, front } = foreground?.pid ? { folder: foreground.cwd, front: { pid: foreground.pid, argv: foreground.argv ?? [] } } : await hiddenIn(machine ? null : pid);
      return { folder: folder || cwd, session: null, processes: front ? [front] : [] };
    },
    async open(pane, wanted) {
      const [{ cols: columns, rows, pid }, status] = await Promise.all([single(pane), ask("server.status")]);
      const { version } = status as { version: string };
      // an older one does not tell who looks that the size has changed
      if (Bun.semver.order(version, "0.1.17") < 0) throw new Error(`herdr-core ${version} is too old to show a terminal here: 0.1.17 or later does`);
      return coreTerminal(socket, placeOf(pane), { columns, rows }, wanted, pid, holds);
    },
    async watched(pane, wanted) {
      const { cols, rows } = await single(pane);
      return (cols !== UNWATCHED.columns || rows !== UNWATCHED.rows) && await holds.watched(placeOf(pane), wanted).catch(() => true);
    },
    async seen(terminal, since) {
      const now = await single(terminal), { turn, labels, status_ms } = now;
      // the core counts no turns of it
      if (untoldIn(now, untolds)) return false;
      if ((status_ms ?? null) === since && !((turn ?? 0) <= Number(labels["herdr.seen"] || -1))) await ask("terminal.label", { terminal, labels: { "herdr.seen": String(turn ?? 0) } });
      return true;
    },
  };
}
