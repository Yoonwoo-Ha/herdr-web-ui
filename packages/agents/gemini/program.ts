import { readFile, readlink } from "node:fs/promises";
import type { Running } from "../agent.ts";

/** A script of node or bun, or a program of its own as Homebrew has it. The host has the same (apps/host/agents/gemini-process.ts), held to this by a test. */
const GEMINI = /(?:^|[\\/])gemini(?:\.(?:js|exe|cmd))?$/i, SCRIPTS = /(?:^|[\\/])(?:node|bun)(?:\.exe)?$/i;
const PACKAGE = /[\\/]@google[\\/]gemini-cli[\\/]/i;
export const runs = (argv: readonly string[]): boolean => scriptOf(argv) !== undefined;
function scriptOf([program = "", ...rest]: readonly string[]): string | undefined {
  if (!SCRIPTS.test(program)) return GEMINI.test(program) ? program : undefined;
  const script = rest.find((word) => !word.startsWith("-")) ?? "";
  return GEMINI.test(script) || PACKAGE.test(script) ? script : undefined;
}

/** The Gemini that has the pane: `began` in ms, to a second on macOS. */
export interface Program { pid: number; began: number; argv: readonly string[]; /** Itself, and who started it. */ tree: readonly number[] }

const LINE = /^\s*(\d+)\s+(\d+)\s+(\S+ +\S+ +\d+ [\d:]+ \d{4})\s+(.*)$/;
/** What `ps` says of these processes, or of all. */
interface Row { pid: number; parent: number; began: number; command: string }
async function told(pids?: readonly number[]): Promise<Row[]> {
  const text = await Bun.$`/bin/ps ${pids ? ["-ww", "-p", pids.join()] : ["-axww"]} -o pid=,ppid=,lstart=,command=`.env({ LC_ALL: "C", TZ: "UTC" }).quiet().nothrow().text().catch(() => "");
  return text.split("\n").flatMap((line) => { const [, pid, parent, began, command] = LINE.exec(line) ?? []; return pid ? [{ pid: Number(pid), parent: Number(parent), began: Date.parse(`${began} UTC`), command: command! }] : []; });
}

/** On Linux without another program, as a pane is looked at every second: `ps` alone takes 0.2 s where thousands run. */
async function onLinux(pid: number): Promise<{ began: number; argv: string[] } | null> {
  const [stat, uptime, command] = await Promise.all([`/proc/${pid}/stat`, "/proc/uptime", `/proc/${pid}/cmdline`].map((file) => readFile(file, "utf8").catch(() => "")));
  const ticks = /^.*\) (?:\S+ ){19}(\d+)/s.exec(stat!)?.[1];
  return ticks && uptime ? { began: Date.now() - (parseFloat(uptime) - Number(ticks) / 100) * 1_000, argv: command!.split("\0").slice(0, -1) } : null;
}
const childrenOf = async (pid: number): Promise<number[]> =>
  (process.platform === "linux" ? await readFile(`/proc/${pid}/task/${pid}/children`, "utf8").catch(() => "") : await Bun.$`/usr/bin/pgrep -P ${pid}`.quiet().nothrow().text().catch(() => "")).split(/\s+/).filter(Boolean).map(Number);

/** On macOS each look asks two other programs, so what they said counts for a moment. */
const seen = new Map<number, { at: number; program: Promise<Program | null> }>(), SEEN_MS = process.platform === "linux" ? 0 : 3_000;
/** Gemini runs below the one that was started, and anew there once a folder is trusted or a setting needs that. null where nobody can tell. */
export function programOf({ processes }: Pick<Running, "processes">, fresh = false): Promise<Program | null> {
  const front = processes.find(({ argv }) => runs(argv));
  if (!front || process.platform === "win32") return Promise.resolve(null);
  const last = seen.get(front.pid);
  if (last && !fresh && Date.now() - last.at < SEEN_MS) return last.program;
  const program = (async (): Promise<Program | null> => {
    const below = await childrenOf(front.pid);
    if (process.platform === "linux") {
      for (const pid of below) { const child = await onLinux(pid); if (child && runs(child.argv)) return { pid, began: child.began, argv: front.argv, tree: [front.pid, pid] }; }
      const own = await onLinux(front.pid);
      return own && { pid: front.pid, began: own.began, argv: front.argv, tree: [front.pid] };
    }
    const all = await told([front.pid, ...below]), script = scriptOf(front.argv), child = all.filter(({ pid }) => pid !== front.pid);
    // it runs the same once more; another child only has the name in its command
    const own = child.find(({ command }) => ` ${command} `.includes(` ${script} `)) ?? child.find(({ command }) => runs(command.split(/\s+/))) ?? all.find(({ pid }) => pid === front.pid);
    return own ? { pid: own.pid, began: own.began, argv: front.argv, tree: [front.pid, own.pid] } : null;
  })().catch(() => null);
  if (seen.size > 200) seen.clear();
  seen.set(front.pid, { at: Date.now(), program });
  return program;
}

/** Nobody knows where a word of such a line ends: rather one too many, but no shell that was told to run it, as `npx` has it. */
const mayBeGemini = (command: string): boolean => !/^-?(?:\S*\/)?(?:ba|da|fi|k|z)?sh\s/.test(command) && (/(?:^|[\\/\s])gemini(?:\.(?:js|exe|cmd))?(?=\s|$)/i.test(command) || PACKAGE.test(command));
/** `sure`: it is a Gemini, and not just something that has the name in its command, or that one started for itself. */
export interface Other { pid: number; began: number; sure: boolean }
type Named = Pick<Row, "pid" | "parent" | "began"> & { script: string | undefined };
const namedIn = (all: readonly Row[]): (Named & Row)[] => all.filter(({ command }) => mayBeGemini(command)).map((one) => ({ ...one, script: scriptOf(one.command.split(/\s+/)) }));
/** Those that are not of this tree, without the ones that only started another anew. */
export function apart(all: readonly Row[], tree: readonly number[], those: readonly Named[] = namedIn(all)): Other[] {
  const parents = new Map(all.map(({ pid, parent }) => [pid, parent])), scripts = new Map(those.map(({ pid, script }) => [pid, script]));
  const above = (pid: number): number[] => { const line: number[] = []; for (let at = parents.get(pid); at && !line.includes(at); at = parents.get(at)) line.push(at); return line; };
  const own = new Set(tree.flatMap((pid) => [pid, ...above(pid)]));
  return those.filter(({ pid, script }) => !own.has(pid) && !above(pid).some((at) => tree.includes(at)) && !(script && those.some((one) => one.parent === pid && one.script === script)))
    .map(({ pid, parent, began, script }) => ({ pid, began, sure: script !== undefined && (scripts.get(parent) ?? script) === script }));
}
/** Each other Gemini that runs now in the same folder, or may. */
export async function others({ tree }: Program, folder: string): Promise<Other[]> {
  const all = await told();
  if (process.platform !== "linux") return apart(all, tree);
  // there each word is known, the folder too, and `ps` tells no parts of a second
  return apart(all, tree, (await Promise.all(namedIn(all).map(async ({ pid, parent }): Promise<Named[]> => {
    const [at, now] = await Promise.all([readlink(`/proc/${pid}/cwd`).catch(() => ""), onLinux(pid)]), script = now && scriptOf(now.argv);
    return at === folder && now && script ? [{ pid, parent, began: now.began, script }] : [];
  }))).flat());
}
