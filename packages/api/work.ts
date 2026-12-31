import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { readdir, readFile, readlink, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve, sep } from "node:path";
import { locate, real } from "../agents/homes.ts";
import type { About, Agent } from "../agents/agent.ts";
import { AGENTS, agentOf } from "../agents/index.ts";
import { type Agents, type Change, Conversation, type Conversations, type Start } from "../wire/v1.ts";
import { closedFolder, Refusal } from "./ask.ts";
import type { Chats } from "./chats.ts";
import { besideFiles } from "./names.ts";
import { writePrivate } from "./private.ts";
import type { Runtime } from "./runtime.ts";
import type { Turns } from "./turns.ts";

/** How long a shell may take to come up, with all its owner has it do first. */
const SHELL_MS = 10_000;
/** So long nothing changes where a shell waits for its owner. herdr-core looks at what is in front only twice a second. */
const STILL_MS = 700;

const SHELL = /^-?(?:(?:ba|z|fi|da|a|k|mk|c|tc|pw|xon|elvi)?sh|powershell|nu|cmd)(?:\.exe)?$/i;
/** The shell a program is, by its name, which has a hyphen before it where somebody logged in to it, as on a Mac; one of them is written in Python. */
function shellOf(argv: readonly string[]): string | undefined {
  const [first = "", second = ""] = argv.map((word) => word.split(/[\\/]/).at(-1)!);
  return [/^python/.test(first) ? second : first].find((name) => SHELL.test(name))?.replace(/^-/, "");
}

/** An earlier conversation that was begun again: its pane, as soon as that is there, and since when its command stands in it. */
interface Again { readonly pane: Promise<string | null>; typed?: number }
/** By its agent and what that goes on with. Only once the agent has it open the list of conversations knows that by itself. */
const again = new Map<string, Again>();
const talkOf = (agent: string, resume: string): string => `${agent} ${resume}`;
/** So long an agent may take until it has it open, and its shell until the agent is told to be in front: of one that ended sooner nobody knows that, and its terminal says why. */
const OPENS_MS = 2 * 60_000, FRONT_MS = 2_000;
/** Where a conversation comes up that was begun again; null where it does not any more, as its terminal is gone or its shell waits for its owner. */
async function comesUp(runtime: Runtime, talk: string): Promise<string | null> {
  const one = again.get(talk), pane = await one?.pane;
  if (!one || !pane) return null;
  const ms = one.typed === undefined ? 0 : Date.now() - one.typed;
  if (ms > OPENS_MS || !(await runtime.read()).panes.some(({ id }) => id === pane)) return null;
  const front = ms < FRONT_MS ? undefined : (await runtime.running(pane)).processes[0]?.argv;
  // a shell that runs a script, as many an agent is started by, has more words than its options
  return front && shellOf(front) && front.slice(1).every((word) => word.startsWith("-")) ? null : pane;
}

/** Makes a change, and starts the agent it names in the new terminal. An earlier conversation goes on in one place: where it comes up already, whoever wants it once more is led there. */
export async function change(runtime: Runtime, wanted: Change, ...how: [turns: Turns, access: AbortSignal, asks?: Asking, tells?: Tells, adds?: Adding]): Promise<string | null> {
  const start = "start" in wanted ? wanted.start : undefined, talk = start?.resume === undefined ? undefined : talkOf(start.agent, start.resume);
  if (talk === undefined) return await make(runtime, wanted, ...how);
  for (let before; (before = again.get(talk)); ) {
    const there = await comesUp(runtime, talk).catch(() => null);
    if (there) return there;
    if (again.get(talk) === before) again.delete(talk);
  }
  const { promise, resolve } = Promise.withResolvers<string | null>(), mine: Again = { pane: promise };
  again.set(talk, mine);
  try {
    const pane = await make({ ...runtime, change: async (...asked) => { const pane = await runtime.change(...asked); resolve(pane); return pane; } }, wanted, ...how);
    mine.typed = Date.now();
    return pane;
  } catch (error) {
    // where nobody knows whether it was typed, it may come up all the same
    if (error instanceof Refusal && error.kind === "unsure") mine.typed = Date.now(); else again.delete(talk);
    throw error;
  } finally { resolve(null); }
}

/** The agent is typed there as a person would, so that it has all their shell gives it. */
async function make(runtime: Runtime, wanted: Change, turns: Turns, access: AbortSignal, asks: Asking = () => [], tells?: Tells, adds: Adding = () => []): Promise<string | null> {
  const start = "start" in wanted ? wanted.start : undefined;
  if (start && runtime.elsewhere) throw new Error(`Nobody here knows the agents of ${runtime.elsewhere}`);
  if (runtime.elsewhere && wanted.do.endsWith("_worktree")) throw new Error("Worktrees are made only on the PC that runs Ovis");
  const argv = start && argvOf(start, asks);
  // the runtime would choose one by itself, and then nobody knew whether the shell is still in it
  if (wanted.do === "new_tab" && start && !wanted.folder) {
    const { workspace } = wanted, { workspaces, panes } = await runtime.read(), home = workspaces.find(({ id }) => id === workspace), folder = home?.folder ?? panes.find(({ id }) => id === home?.panes[0])?.folder;
    if (folder) wanted = { ...wanted, folder };
  }
  if ("folder" in wanted && wanted.folder && !runtime.elsewhere) {
    const folder = wanted.folder.replace(/^~(?=[\\/]|$)/, homedir());
    if (!isAbsolute(folder) || !(await stat(folder).catch((error: NodeJS.ErrnoException) => error.code === "EACCES" ? closedFolder(error) : null))?.isDirectory()) throw new Error(`There is no folder ${wanted.folder}`);
    wanted = { ...wanted, folder };
  }
  const [program, ...rest] = argv ?? [], path = program && (await places()).get(program);
  if (program && !path) throw new Error(`There is no ${program} on this PC`);
  if (start?.resume !== undefined && "folder" in wanted && wanted.folder && await isWrapped(runtime, start.agent, wanted.folder)) {
    throw new Error(`A command of your own, such as a sandbox, runs ${agentOf(start.agent)!.name} in this folder. A new terminal would go on with this conversation outside of it, so none was opened. Resume it with that command`);
  }
  const pane = await runtime.change(wanted, access);
  // a worktree's folder is known only by now
  const folder = async (): Promise<string | undefined> => "folder" in wanted ? wanted.folder : (await runtime.read()).workspaces.find(({ panes }) => panes.includes(pane!))?.folder;
  let added: readonly string[] = [];
  const goes = async (): Promise<string | undefined> => {
    const place = await folder();
    // the agent starts without them rather than not at all
    if (start && place) try { added = adds(start.agent, place); } catch (error) { console.warn(`${start.agent} starts without the words of this PC's own:`, error); }
    return place;
  };
  // what somebody else types there already comes after it, and not into the same line
  if (pane && path) await turns.take(pane, () => begin(runtime, pane, (shell) => `${typed(shell, path, [...added, ...rest])}${start ? told(shell, path, start, tells) : ""}`, goes, access));
  return pane;
}

/** Whether this agent runs in that folder in a command of the person's own, as a sandbox: what was said there before may have been said in it, and one that a new terminal goes on with has nothing around it. */
async function isWrapped(runtime: Runtime, agent: string, folder: string): Promise<boolean> {
  const here = await real(folder), { panes } = await runtime.read();
  return (await Promise.all(panes.map(async (pane) => await real(pane.folder) === here && await runtime.running(pane.id).then((running) => running.wrapped?.(agent), () => false)))).includes(true);
}

/** The first message of a new agent. */
export type First = NonNullable<Start["first"]>;
/** For it: `place` is a folder of this Ovis alone, where it waits for the shell, and `went` is told what comes of it: it stands on the agent's command line, it is to be sent `later`, once the agent has its line, or this one takes none. */
export interface Tells { place: string | null; went: (first: First, how: "told" | "later" | "refused") => void }
/** Its shell reads it within a moment. What is older was read, or never will be. */
const READ_MS = 60_000;
/** So much one word of a command line has room for on every system. */
const MOST_BYTES = 100_000;
/** All of a command there has at most 32,767 characters. */
const MOST_ON_WINDOWS = 30_000;

/** Takes away what waits there no more. Nothing else fails where that cannot be done. */
function sweep(place: string): void {
  try {
    for (const name of readdirSync(place)) if (Date.now() - statSync(join(place, name)).mtimeMs > READ_MS) rmSync(join(place, name), { force: true });
  } catch (error) { console.warn(`What new agents were told is still in ${place}:`, error); }
}
/** What an Ovis left there that ended within that moment is taken away by the next one. */
export function sweepFirsts(place: string): void {
  const look = (): void => { if (existsSync(place)) sweep(place); };
  look();
  setTimeout(look, READ_MS + 1_000).unref();
}

/**
 * The first message as the last words of the command. It is not typed itself: a shell would read some of its signs, and each
 * of its lines as a command. It is read from a file, by the shells that are known to hand it on as it is.
 */
export function told(shell: string, program: string, { agent, resume, first }: Start, tells: Tells | undefined): string {
  const before = resume === undefined ? agentOf(agent)?.first : undefined;
  if (!first || !tells) return "";
  if (!before) { tells.went(first, "refused"); return ""; }
  // an agent would take what begins with a hyphen for an option, with an @ for a file, and a single word, as "logout", for a command of its own
  const text = first.text.trimEnd().replace(/^(?=[-@]|[^\s/]\S*$)/, " "), path = tells.place && join(tells.place, first.request), fish = /^fish\b/i.test(shell);
  // a batch file, as npm makes them, cuts a message at the end of its first line and reads its % and &
  const power = /^(?:pwsh|powershell)\b/i.test(shell) && !/\.(?:cmd|bat|ps1)$/i.test(program), kept = /^powershell\b/i.test(shell) ? escaped(text) : text;
  const fits = Buffer.byteLength(text) <= MOST_BYTES && (process.platform !== "win32" || kept.length <= MOST_ON_WINDOWS);
  if (!path || !fits || !(fish || power || /^(?:ba|z|da|a|k|mk)?sh$/i.test(shell))) { tells.went(first, "later"); return ""; }
  mkdirSync(tells.place!, { recursive: true, mode: 0o700 });
  sweep(tells.place!);
  writePrivate(path, kept);
  setTimeout(() => rmSync(path, { force: true }), READ_MS).unref();
  tells.went(first, "told");
  // `command`: many have another program under the name of cat
  const read = power ? `Get-Content -Raw -Encoding UTF8 -LiteralPath '${path.replaceAll("'", "''")}'` : `command cat '${path.replaceAll("'", fish ? "\\'" : "'\\''")}'`;
  return ` ${[...before, power ? `(${read})` : fish ? `(${read} | string collect)` : `"$(${read})"`].join(" ")}`;
}
/** Windows PowerShell puts a word with a blank into quotes, and leaves those that are in it as they are: the program would lose them, and what stands behind them. */
const escaped = (text: string): string => (/\s/.test(text) ? text.replace(/\\+$/, "$&$&") : text).replace(/(\\*)"/g, '$1$1\\"');

export async function begin(runtime: Runtime, pane: string, command: (shell: string) => string, goes: () => Promise<string | undefined>, access: AbortSignal): Promise<void> {
  let typing = false;
  try {
    const wanted = await goes();
    let before = "", since = 0, shell: string | undefined;
    // it shows its prompt, and nothing it was told to do first is in front of it
    for (const end = Date.now() + SHELL_MS; Date.now() < end; await Bun.sleep(200)) {
      const [screen, { folder, processes: [front] }] = await Promise.all([runtime.screen(pane).then((text) => Bun.stripANSI(text).trim()), runtime.running(pane)]);
      shell = front && shellOf(front.argv);
      const now = [front?.pid, folder, screen].join("\0");
      if (now !== before) since = Date.now();
      if (shell && screen && Date.now() - since >= STILL_MS && !await isHeld(front!.pid)) {
        // what its owner has it do first may lead elsewhere
        if (wanted && folder && await real(folder) !== await real(wanted)) throw new Error(`its shell went to ${folder}`);
        break;
      }
      shell = undefined;
      before = now;
    }
    if (!shell) throw new Error("its shell shows no prompt yet");
    if (access.aborted) throw new Error("this device has no access any more");
    const input = { command: command(shell) };
    typing = true;
    await runtime.type(pane, input, access);
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    if (typing && error !== access.reason) throw new Refusal(`The new terminal is open, and the agent may have started in it or not: ${why}`, "unsure");
    throw new Error(`The new terminal is open, but nothing was started in it: ${why}`, { cause: error });
  }
}

/**
 * Whether something its start-up files began reads the terminal in place of the shell, as `tmux` or `ssh-add` does. Bash gives
 * it no job of its own, so that the shell still looks to be in front, and only Linux tells the two apart.
 */
async function isHeld(shell: number): Promise<boolean> {
  if (process.platform !== "linux") return false;
  const input = (pid: number | string) => readlink(`/proc/${pid}/fd/0`).catch(() => null);
  const group = (pid: number | string) => readFile(`/proc/${pid}/stat`, "utf8").then((line) => line.slice(line.lastIndexOf(")")).split(" ")[3], () => null);
  const [children, own, job] = await Promise.all([readFile(`/proc/${shell}/task/${shell}/children`, "utf8").catch(() => ""), input(shell), group(shell)]);
  /** One that is fed by a pipe, as `fzf` is, asks for the keyboard by its name. */
  const asks = async (pid: string) => (await Promise.all((await readdir(`/proc/${pid}/fd`).catch(() => [])).map((fd) => readlink(`/proc/${pid}/fd/${fd}`).catch(() => null)))).includes("/dev/tty");
  // what is somebody else's by now, as `sudo` is, does not tell what it reads
  return (await Promise.all(children.split(" ").filter(Boolean).map(async (pid) => await group(pid) === job && ([own, null].includes(await input(pid)) || await asks(pid))))).includes(true);
}

/** The words that have an agent ask before it does something, where it would not by itself. */
type Asking = (agent: Agent) => readonly string[];
/** The words that the host puts on the command of an agent that starts in `folder`. */
type Adding = (agent: string, folder: string) => readonly string[];

/** `wanted`: whether this agent is to ask. The file is written anew each time: another Ovis may have written the one there. */
export const asking = (folder: string | null, wanted: (agent: string) => boolean): Asking => ({ id, name, asks }) => {
  if (!asks || !wanted(id)) return [];
  if (!folder) throw new Error(`There is no place for what makes ${name} ask first`);
  const path = resolve(folder, asks.file);
  writePrivate(path, asks.source);
  return asks.words(path);
};

export function argvOf({ agent: id, resume, model, permission, effort }: Start, asks: Asking = () => []): string[] {
  const agent = agentOf(id), argv = agent?.start?.({ ...resume && { resume }, ...model && { model } });
  if (!argv) throw new Error(`Nobody knows how to start ${id}`);
  const words = (known: Agent["efforts"] = {}, chosen: string | undefined): readonly string[] => {
    if (chosen === undefined) return [];
    if (!Object.hasOwn(known, chosen)) throw new Error(`${agent!.name} cannot be started with ${chosen}`);
    return known[chosen]!;
  };
  return [argv[0]!, ...asks(agent!), ...words(agent!.permissions, permission), ...words(agent!.efforts, effort), ...argv.slice(1)];
}

/** A command as somebody types it into this shell. The protocol lets no word in that has anything a shell reads, but for the `[1m]` of a model, which is a pattern to some; a path of this PC may have a space. */
function typed(shell: string, path: string, rest: readonly string[]): string {
  const cmd = /^cmd\b/i.test(shell), power = /^(?:pwsh|powershell)\b/i.test(shell), nu = /^nu\b/i.test(shell);
  const quoted = (word: string): string => cmd ? `"${word}"` : power ? `'${word.replaceAll("'", "''")}'` : nu ? `"${word.replace(/["\\]/g, "\\$&")}"` : `'${word.replaceAll("'", "'\\''")}'`;
  const plain = (word: string): boolean => /^[\w./+@:=-]+$/.test(word);
  return [plain(path) ? path : `${power ? "& " : nu ? "^" : ""}${quoted(path)}`, ...rest.map((word) => plain(word) ? word : quoted(word))].join(" ");
}

let known: { at: number; places: Promise<Map<string, string>> } | null = null;

/** By its name, where each agent's program is: the whole path, as a repository may have a program of the same name where the person's shell looks first. Looked for again after a minute, or sooner for whoever went to install one. */
function places(fresh = false): Promise<Map<string, string>> {
  if (!known || Date.now() - known.at > (fresh ? 3_000 : 60_000)) known = { at: Date.now(), places: find() };
  return known.places;
}

/** The agents that can be started here. Which ones another machine has is not known. */
export async function installed(runtime: Runtime, fresh = false): Promise<Agents> {
  if (runtime.elsewhere) return { agents: [] };
  const here = await places(fresh);
  return { takes: true, agents: AGENTS.filter((agent) => agent.start && here.has(agent.start({})[0]!)).map(({ id, name, permissions, efforts, models, first }) => ({ id, name, ...permissions && { permissions: Object.keys(permissions) }, ...efforts && { efforts: Object.keys(efforts) }, ...models && { models: true as const }, ...first && { first: true as const } })) };
}

async function find(): Promise<Map<string, string>> {
  const all = new Set(AGENTS.flatMap((agent) => agent.start?.({})[0] ?? [])), here = new Map<string, string>();
  await Promise.all([...all].map(async (program) => { const found = await locate(program); if (found) here.set(program, found.path); }));
  // some installers only leave a short name in the settings of the person's shell
  const rest = [...all].filter((program) => !here.has(program));
  if (process.platform !== "win32" && rest.length > 0) {
    const answer = await said(rest.map((program) => `echo "${program} $(command -v ${program})"`).join("; "));
    for (const [, program, path] of answer.matchAll(/^([\w-]+) (?:alias )?[\w-]+='?((?:~|\/)[\w./+@-]*\/[\w.+@-]+)'?$/gm)) here.set(program!, path!.replace(/^~/, homedir()));
  }
  return here;
}

/** What the person's shell answers to `script`, or as much as it has after five seconds. */
async function said(script: string): Promise<string> {
  let out = "", shell: Bun.Subprocess<"ignore", "pipe", "ignore">;
  try {
    // in a session of its own: an interactive shell takes the terminal it was started from
    shell = Bun.spawn([process.env["SHELL"] || "/bin/sh", "-lic", `${script}; echo; echo done`], { stdin: "ignore", stdout: "pipe", stderr: "ignore", detached: true });
  } catch { return out; /* no such shell */ }
  const parts = shell.stdout.getReader(), text = new TextDecoder(), late = Bun.sleep(5_000);
  try {
    while (!/^done$/m.test(out) && out.length < 1_000_000) {
      const part = await Promise.race([parts.read(), late]);
      if (!part?.value) break;
      out += text.decode(part.value, { stream: true });
    }
  } finally {
    // with all it started and waits for
    try { process.kill(-shell.pid, "SIGKILL"); } catch { /* it is over */ }
    // what left its group may keep it open
    await parts.cancel().catch(() => {});
  }
  return out;
}

const MOST = 50;

/** The earlier conversations of a folder, the newest first, each with its record. */
async function earlier(folder: string): Promise<(Conversations["conversations"][number] & { record: string; home: string })[]> {
  const asked = folder.replace(/^~(?=[\\/]|$)/, homedir()), here = await real(asked);
  return (await Promise.all(AGENTS.flatMap(({ id, name, records, ...agent }) => agent.start && records ? [(async () => {
    const all = await (async () => await records.of({ folder: process.platform === "win32" ? asked : here, processes: [], session: null, past: true }))().catch(() => []);
    return await Promise.all(all.map(async (record) => {
      // one that cannot be read is not offered
      const about = await (async () => { const said = await records.about(record); return said && (await Promise.all([said.folder, ...said.others ?? []].map(real))).includes(here) ? said : null; })().catch(() => null);
      if (!about) return [];
      const { data } = Conversation.safeParse({ ...about, title: besideFiles(about.title, about.folder) || about.title, agent: { id, name }, pane: null });
      return data ? [{ ...data, record, home: about.folder }] : [];
    }));
  })()] : []))).flat(2).sort((a, b) => b.at - a.at).slice(0, MOST);
}

/** Whether `conversations` has this one among those of its folder. */
export async function isFoundAgain(agent: Agent | undefined, record: string): Promise<boolean> {
  const about = agent?.start && await agent.records?.about(record), own = await real(record);
  return Boolean(about) && (await Promise.all((await earlier((about as About).folder)).map((one) => real(one.record)))).includes(own);
}

/** What was talked about in a folder before, with every agent that can go on with it. */
export async function conversations(runtime: Runtime, chats: Chats, folder: string): Promise<Conversations> {
  if (runtime.elsewhere) return { conversations: [] };
  const found = await earlier(folder), here = await real(folder.replace(/^~(?=[\\/]|$)/, homedir()));
  const { panes } = await runtime.read(), open = new Map<string, string>();
  await Promise.all(panes.map(async ({ id, agent, folder }) => {
    // a shell names a folder by the link it came through
    if (!agent || (!agentOf(agent.id)?.records?.anywhere && !join(await real(folder), sep).startsWith(join(here, sep)))) return;
    const { chat } = await chats.find(id).catch(() => ({ chat: null }));
    if (chat) open.set(await real(chat.record), id);
  }));
  // one after the other: each is read whole
  const firsts: (string | undefined)[] = [];
  for (const { agent, record, home, title } of found) {
    const words = await (async () => await agentOf(agent.id)?.records?.first?.(record))().catch(() => null), first = words && (besideFiles(words, home) || words);
    firsts.push(first && first !== title ? first : undefined);
  }
  /** One that was begun again just now, and whose agent has nothing open yet. */
  const comes = async (talk: string): Promise<string | null> => {
    const pane = await comesUp(runtime, talk).catch(() => null);
    return pane !== null && [...open.values()].includes(pane) ? null : pane;
  };
  // two homes may share their conversations by a link
  return { conversations: await Promise.all(found.map(async ({ record, home: _home, ...conversation }, at) => ({ ...conversation, first: firsts[at], pane: open.get(await real(record)) ?? await comes(talkOf(conversation.agent.id, conversation.resume)) }))) };
}
