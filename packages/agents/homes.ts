import { createHash } from "node:crypto";
import { readdir, readFile, realpath } from "node:fs/promises";
import * as os from "node:os";
import { basename, delimiter, isAbsolute, join, resolve } from "node:path";
import * as z from "zod/mini";
import type { Account, Running } from "./agent.ts";
import { inLoginSession } from "./keychain.ts";

/** The person's own folder as every program finds it, by what its surroundings say first. */
export const homedir = (): string => process.env[process.platform === "win32" ? "USERPROFILE" : "HOME"] || os.homedir();

/** One spelling for one folder. Windows signs in to whatever PC a path leads to, and what a record says is not to be trusted with that: there no link is followed. */
export const real = async (path: string): Promise<string> => process.platform === "win32" ? resolve(path).toLowerCase() : await realpath(path).catch(() => path);

/** Where programs keep their settings, but for those that know better. */
export const configs = (): string => process.env["XDG_CONFIG_HOME"] || join(homedir(), ".config");

/** What tells a key from another one, and nothing of it. */
export const digestOf = (key: string): string => createHash("sha256").update(key).digest("hex");

/** What an account is known by that does not say whose it is: the place it was found in. */
export const placeOf = (service: string, place: string): string => `${service}@${digestOf(place).slice(0, 12)}`;

/** What a program wrote down as a name; null where that is empty. */
export const named = (name: string | null | undefined): string | null => name?.trim() || null;

/** One account for each key, by the names of all the places that have it: hidden in one, it is hidden in all. A place that is locked now leaves it to the next. */
export function eachKey(found: readonly (readonly [key: string, account: Account])[]): Account[] {
  const all = new Map<string, Account>();
  for (const [key, account] of found) {
    const first = all.get(key), renew = first?.renew ?? account.renew;
    all.set(key, first ? { ...first, ids: [...new Set([...first.ids, ...account.ids])], ...renew ? { renew } : {}, key: async () => { const own = await first.key(); return "none" in own ? await account.key() : own; } } : account);
  }
  return [...all.values()];
}

/** What the person's own shell calls PATH, whose files a service never read: there nvm and the like put programs. */
let shellPath: Promise<string> | undefined;
/** One that did not say it is asked again after so long. */
const RETRY_MS = 10 * 60_000;
const ofShell = (): Promise<string> => shellPath ??= askShell("printenv PATH").then((path) => { if (!path) setTimeout(() => { shellPath = undefined; }, RETRY_MS).unref(); return path; });
/** Whether the person's shell has a variable that is not empty, as a login shell or as the one in a terminal: that alone comes out of it. */
export const shellHas = async (name: string): Promise<boolean> => /^\w+$/.test(name) && (await Promise.all(["-ilc", "-ic"].map((how) => askShell(`printenv ${name} | grep -q . && echo yes`, how)))).includes("yes");
/** What a command says in the shell of the person. */
async function askShell(command: string, how = "-ilc"): Promise<string> {
  let shell = process.env["SHELL"];
  try { shell ||= os.userInfo().shell ?? undefined; } catch { /* a user without an entry */ }
  if (!shell || process.platform === "win32") return "";
  try {
    // a group of its own: an interactive shell would else take the terminal this may run in
    const child = Bun.spawn([shell, how, `printf '\\n%s' ovis-path=; ${command}; printf '%s\\n' ovis-end`], { cwd: homedir(), stdin: "ignore", stdout: "pipe", stderr: "ignore", detached: true });
    const said = new Response(child.stdout).text(), late = Bun.sleep(5_000).then(() => { try { process.kill(-child.pid, "SIGKILL"); } catch { /* it has ended */ } return ""; });
    return /\novis-path=(.*)\novis-end\n/.exec(await Promise.race([said, late]))?.[1] ?? "";
  } catch { return ""; }
}

/** Where a program of the person's is, and the surroundings that let it find what it needs itself; null where it is not on this PC. `beside`: more places to look in, after those of the person. */
export async function locate(program: string, ms = 5_000, beside: readonly string[] = []): Promise<{ path: string; env: Record<string, string | undefined> } | null> {
  // also where it is found without: a script needs its `node`. A place like `node_modules/.bin` is another one in each folder
  const PATH = [process.env["PATH"], join(homedir(), ".local", "bin"), await Promise.race([ofShell(), Bun.sleep(ms).then(() => "")]), ...beside].flatMap((all) => all?.split(delimiter) ?? []).filter((place) => isAbsolute(place)).join(delimiter), path = Bun.which(program, { PATH });
  return path ? { path, env: { ...process.env, PATH } } : null;
}

/** What a name in the surroundings has where a secret stands there. */
const SECRET = /(?:^|_)(?:API_?KEY|KEY|TOKEN|SECRET|PASSWORD|CREDENTIALS)(?:_|$)/i;

/**
 * What a program says; null where it is not there, fails or takes too long. It is given no key of the surroundings: that may be another maker's.
 */
export async function run([program, ...rest]: string[], ms = 5_000, { cwd, env, signal }: { cwd?: string; env?: Record<string, string | undefined>; signal?: AbortSignal } = {}): Promise<string | null> {
  const found = await locate(program!, ms);
  if (!found || signal?.aborted) return null;
  let end: Timer | undefined, kill = (): void => {};
  try {
    const child = Bun.spawn([found.path, ...rest], { ...cwd !== undefined && { cwd }, stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: ms, detached: process.platform !== "win32", env: Object.fromEntries(Object.entries({ ...found.env, ...env }).filter(([name]) => !SECRET.test(name))) }), said = new Response(child.stdout).text();
    // one that does not listen is ended all the same, with what it started: that may hold its output open
    const late = new Promise<null>((resolve) => {
      kill = () => {
        try { if (process.platform === "win32") child.kill("SIGKILL"); else process.kill(-child.pid, "SIGKILL"); } catch { /* it has ended by itself */ }
        resolve(null);
      };
      end = setTimeout(kill, ms + 1_000);
      signal?.addEventListener("abort", kill);
    });
    const text = await Promise.race([Promise.all([said, child.exited]).then(([text]) => text), late]);
    return child.exitCode === 0 ? text?.trim() ?? null : null;
  } catch { return null; } finally { clearTimeout(end); signal?.removeEventListener("abort", kill); }
}

/** The folders a program keeps an account in: its usual one, where `set` points, and `~/.claude-work` and the like, by which people have a second one. */
export async function homesOf(name: string, set: string | undefined): Promise<string[]> {
  const beside = (await readdir(homedir()).catch(() => [])).filter((folder) => folder.startsWith(`${name}-`)).sort();
  return [...new Set([join(homedir(), name), ...set ? [set] : [], ...beside.map((folder) => join(homedir(), folder))])];
}

/** A folder a program keeps what it has in. `given` is what it was told under its variable, undefined where it went to its usual one by itself. */
export interface Home { at: string; given: string | undefined }

/** What `name` says in what `ps -E` tells of a process: its command stands first, and a value ends where the next name begins. undefined where it was not given, null where only the command is told. */
export function toldBy(ps: string, argv: readonly string[], name: string): string | null | undefined {
  const command = argv.join(" "), rest = command && ps.startsWith(command) ? ps.slice(command.length) : "";
  return / (?:HOME|PATH)=/.test(rest) ? new RegExp(` ${name}=(.*?)(?= \\w+=|\\s*$)`, "s").exec(rest)?.[1] : null;
}
/** By its name what a process was given, undefined where it was not, null where nobody may see it. undefined itself where it has ended. */
async function givenTo(pid: number | string, argv: readonly string[]): Promise<((name: string) => string | null | undefined) | null | undefined> {
  if (process.platform === "linux") {
    const all = await readFile(`/proc/${pid}/environ`, "utf8").catch(({ code }) => /^(?:EACCES|EPERM)$/.test(code) ? null : undefined);
    if (!all) return all === null ? null : undefined;
    const entries = all.split("\0");
    return (name) => entries.find((one) => one.startsWith(`${name}=`))?.slice(name.length + 1);
  }
  if (process.platform !== "darwin") return null;
  const told = await Bun.$`/bin/ps -E -ww -p ${pid} -o command=`.env({ LC_ALL: "en_US.UTF-8" }).quiet().nothrow().text().catch(() => "");
  return told ? (name) => toldBy(told, argv, name) : undefined;
}
/** Read related settings together, from the same process. "" also for what it was not given, as most programs take one for the other. */
export async function settingsOf(pid: number | string, argv: readonly string[]): Promise<((name: string) => string | null) | null | undefined> {
  const given = await givenTo(pid, argv);
  return given && ((name) => { const told = given(name); return told === undefined ? "" : told; });
}
/** It never changes while the process runs, but its number may be another one's later; a pane is looked at every second. */
const kept = new Map<string, { at: number; given: ReturnType<typeof givenTo> }>(), KEPT_MS = 30_000;
async function keptOf({ pid, argv }: Running["processes"][number]): ReturnType<typeof givenTo> {
  const key = [pid, ...argv].join(" ");
  let before = kept.get(key);
  if (!before || Date.now() - before.at >= KEPT_MS) {
    if (kept.size > 1_000) kept.clear();
    kept.set(key, before = { at: Date.now(), given: givenTo(pid, argv) });
  }
  const given = await before.given;
  // one that starts just now tells no more than one that has ended
  if (given === undefined) kept.delete(key);
  return given;
}

/** What a process was given, by its names; undefined for what it was not, which is another thing than an empty one for some programs. */
export type Surroundings = (name: string) => string | undefined;
/** Those of a process, and ours where there is none to ask, or it shows nobody. */
export async function toldTo(one: Running["processes"][number] | undefined): Promise<Surroundings> {
  const given = one && await keptOf(one);
  return (name) => { const told = given ? given(name) : null; return told === null ? process.env[name] : told; };
}
/** The person's own folder as a program finds it that was told this. */
export const homeIn = (told: Surroundings): string => (process.platform === "win32" ? "" : told("HOME")) || homedir();

const SHELL = /(?:^|[\\/])-?(?:ba|z|da|k|fi)?sh$/;

/**
 * The folders these processes may keep what they have in, the likeliest first: people with two accounts give the second one
 * a folder of its own by the variable `name`. `usual` is what it is called in the person's folder. Where one hides what it
 * was given, or nobody is left to ask, all that are known may be it, and rather those in which `noted` finds a trace of them.
 * What is `past` and starts again is given ours.
 */
export async function homesFor({ processes, past }: { processes: Running["processes"]; past?: true | undefined }, usual: string, name: string, noted?: (home: string) => Promise<boolean>): Promise<Home[]> {
  const own: Home = { at: join(homedir(), usual), given: undefined }, set = process.env[name], ours = set ? { at: set, given: set } : own, isShell = ({ argv }: { argv: readonly string[] }): boolean => SHELL.test(argv[0] ?? "");
  if (past) return [ours];
  // a script that starts the program, and gives this to it alone, was given nothing itself
  const told = await Promise.all([...processes].sort((a, b) => Number(isShell(a)) - Number(isShell(b))).map(async (one) => {
    const given = await keptOf(one), told = given && given(name);
    return { ...one, given: given && told === undefined ? "" : told };
  }));
  const homes: Home[] = [], look = async (): Promise<{ all: Home[]; traced: Home[] }> => {
    const all = [ours, ...(await homesOf(usual, set)).map((at) => at === own.at ? own : { at, given: at })];
    return { all, traced: (await Promise.all(all.map(async (home) => await noted?.(home.at) ? home : []))).flat() };
  };
  let known: ReturnType<typeof look> | undefined, open = false;
  for (const { pid, argv, given } of told) {
    if (given === "") homes.push(own);
    else if (given && isAbsolute(given)) homes.push({ at: given, given });
    else if (given === null) {
      const parent = process.platform === "linux" ? Number(/^.*\) \S+ (\d+)/s.exec(await readFile(`/proc/${pid}/stat`, "utf8").catch(() => ""))?.[1]) : NaN;
      // the `codex` of npm starts one of the same name that hides it, and gives it what it has itself
      if (told.some((one) => one.pid === parent && one.argv[1] !== undefined && basename(one.argv[1]) === basename(argv[0] ?? ""))) continue;
      const same = parent ? (await settingsOf(parent, []))?.(name) : null;
      if (same && isAbsolute(same)) homes.push({ at: same, given: same });
      homes.push(...(await (known ??= look())).traced);
      open = true;
    } else if (given) open = true;
  }
  if (open || homes.length === 0) {
    const { all, traced } = await (known ?? look());
    homes.push(...traced, ...all);
  }
  return homes.filter(({ at }, index) => homes.findIndex((one) => resolve(one.at) === resolve(at)) === index);
}

/**
 * What a program is given so that it works in that home. What our own surroundings say of an account goes away where that is
 * not the home we would use: `ours` are the names, of the keys and also of the address: the other one's key is not sent there.
 */
export const inHome = ({ given }: Home, name: string, ours: RegExp): Record<string, string | undefined> =>
  given === (process.env[name] || undefined) ? {} : { ...Object.fromEntries(Object.keys(process.env).filter((key) => ours.test(key)).map((key) => [key, undefined])), [name]: given };

/** The file as `schema` reads it; null where it is none, or another one. */
export const readJson = async <Schema extends z.ZodMiniType>(path: string, schema: Schema): Promise<z.infer<Schema> | null> =>
  await Bun.file(path).json().then((value) => schema.safeParse(value).data ?? null, () => null);

/** The names whose reading waited for a person who never came, and since when: macOS puts up its window each time it is asked. */
const unanswered = new Map<string, number>(), AGAIN_MS = 3_600_000;

/** What macOS keeps under `name` in the login keychain; "locked" where it does not give it. */
export async function fromKeychain<Schema extends z.ZodMiniType>(name: string, schema: Schema): Promise<z.infer<Schema> | "locked" | null> {
  if (process.platform !== "darwin") return null;
  if (Date.now() - (unanswered.get(name) ?? -Infinity) < AGAIN_MS) return "locked";
  const command = ["/usr/bin/security", "find-generic-password", "-s", name, "-w"], run = Bun.spawn(command, { stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: 5_000 });
  let [text] = await Promise.all([new Response(run.stdout).text(), run.exited]);
  // 36: it is there, and is told to nobody outside of the desktop session
  const told = run.exitCode === 36 ? await inLoginSession(command) : null;
  if (run.signalCode || told === "silent") unanswered.set(name, Date.now());
  if (told && told !== "silent") text = told.line;
  // 44: there is none of this name
  else if (run.exitCode !== 0) return run.exitCode === 44 ? null : "locked";
  let kept: unknown = text.trim();
  // most keep more than the bare key
  try { kept = JSON.parse(text); } catch { /* one that does not */ }
  return schema.safeParse(kept).data ?? null;
}

/** What a signed token says of its owner, unproven: only the maker can tell whether it holds. */
export function claims(token: string): unknown {
  try { return JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8")); } catch { return {}; }
}
