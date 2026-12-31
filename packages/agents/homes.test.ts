import { Database } from "bun:sqlite";
import { afterAll, beforeAll, expect, it, spyOn } from "bun:test";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import * as fsp from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { aside } from "./claude/aside.ts";
import { commands } from "./claude/commands.ts";
import { records as claude } from "./claude/records.ts";
import { homeOf, records as codex } from "./codex/records.ts";
import { askShell, homesFor, inHome, locate, toldBy } from "./homes.ts";

const root = mkdtempSync(join(tmpdir(), "homes-")), work = join(root, "a second one"), started: Bun.Subprocess[] = [], NAMES = ["HOME", "USERPROFILE", "CLAUDE_CONFIG_DIR", "CODEX_HOME", "ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL"], before = NAMES.map((name) => process.env[name]);
beforeAll(() => { for (const name of NAMES) delete process.env[name]; process.env["HOME"] = process.env["USERPROFILE"] = root; });
afterAll(() => {
  // with what each of them started
  for (const { pid } of started) try { process.kill(-pid, "SIGKILL"); } catch { /* it has ended */ }
  for (const [at, name] of NAMES.entries()) if (before[at] === undefined) delete process.env[name]; else process.env[name] = before[at];
  rmSync(root, { recursive: true, force: true });
});
interface Process { pid: number; argv: string[] }
/** A program that was started with this besides, once it stands there. */
async function program(env: Record<string, string>, argv = ["sleep", "30"]): Promise<Process> {
  const own = `STARTED_AS=${started.length}`, one = Bun.spawn(argv, { env: { HOME: root, PATH: process.env["PATH"], ...env, STARTED_AS: String(started.length) }, detached: true });
  started.push(one);
  // for a moment it still shows what this process was given, and then nothing: only its own says that it stands
  if (process.platform === "linux") while (!readFileSync(`/proc/${one.pid}/environ`, "utf8").split("\0").includes(own)) await Bun.sleep(5); else await Bun.sleep(200);
  return { pid: one.pid, argv };
}
/** One nobody can ask any more. */
async function ended(): Promise<Process> {
  const one = Bun.spawn(["true"]);
  await one.exited;
  return { pid: one.pid, argv: ["true"] };
}
const put = (path: string, text = "", at = 1): string => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); utimesSync(path, at, at); return path; };
const at = (path: string) => ({ at: path, given: path }), usual = { at: join(root, ".agent"), given: undefined };
const posix = it.skipIf(process.platform === "win32");

posix("looks for what an agent keeps in the folder that its process was given, and in all that are known where nobody tells", async () => {
  const of = (...processes: Process[]) => homesFor({ processes }, ".agent", "AGENT_HOME");
  expect(await of(await program({ AGENT_HOME: work, LATER: "1" }))).toEqual([at(work)]);
  expect(await of(await program({}), await ended())).toEqual([usual]);
  // a script gives it to its program alone, and a program may give it to one that it starts
  const script = await program({}, ["sh", "-c", "sleep 30; true"]), other = await program({ AGENT_HOME: work });
  expect([await of(script, other), await of(await program({}), other)]).toEqual([[at(work), usual], [usual, at(work)]]);
  // one that is started again is given what the server has
  const beside = join(root, ".agent-work"), ours = join(root, "the server's");
  mkdirSync(beside);
  process.env["AGENT_HOME"] = ours;
  try {
    expect(await homesFor({ processes: [], past: true }, ".agent", "AGENT_HOME")).toEqual([at(ours)]);
    for (const processes of [[], [await ended()], [await program({ AGENT_HOME: "~/.agent-work" })]]) expect(await of(...processes)).toEqual([at(ours), usual, at(beside)]);
  } finally { delete process.env["AGENT_HOME"]; }
});

it.skipIf(process.platform !== "linux" || process.getuid?.() === 0)("goes by what started an agent that hides its folder, by its own note, and then by all that are known", async () => {
  // as nobody may read this program, nobody may look into it either
  const hides = join(root, "hides"), beside = join(root, ".hider-work"), noted = join(root, ".hider-noted"), own = { at: join(root, ".hider"), given: undefined }, waits = "sleep 30; true";
  // a shell runs under any name, and `sleep` may be one of many programs in one file, which goes by its name
  copyFileSync(Bun.which("sh")!, hides);
  chmodSync(hides, 0o111);
  for (const folder of [beside, noted]) mkdirSync(folder);
  const under = async (argv: string[], env: Record<string, string>): Promise<[Process, Process]> => {
    const one = await program(env, argv);
    let child = 0;
    while (!(child = Number(readFileSync(`/proc/${one.pid}/task/${one.pid}/children`, "utf8").trim())) || readFileSync(`/proc/${child}/cmdline`, "utf8").split("\0")[0] !== hides) await Bun.sleep(5);
    return [one, { pid: child, argv: [hides, "-c", waits] }];
  };
  const of = (processes: Process[], trace?: string) => homesFor({ processes }, ".hider", "HIDER_HOME", trace ? async (home) => home === trace : undefined), rest = [own, at(noted), at(beside)];
  // the `codex` of npm gives its own to it, whatever that is; what another one gives on nobody knows
  for (const [env, home] of [[{ HIDER_HOME: work }, at(work)], [{}, own]] as const) {
    const [{ pid }, child] = await under(["timeout", "30", hides, "-c", waits], env as Record<string, string>);
    expect(await of([{ pid, argv: ["node", "/usr/bin/hides"] }, child])).toEqual([home]);
    expect(await of([{ pid, argv: ["python3", "/usr/bin/other"] }, child])).toEqual([...home === own ? [] : [home], ...rest]);
  }
  // the shell in the pane was given one, and a server that the agent started was given none
  const [, alone] = await under(["sh", "-c", `${hides} -c '${waits}'; true`], { HIDER_HOME: work }), none = await program({});
  expect(await of([alone, none])).toEqual([at(work), ...rest]);
  // of a script nobody knows what it gives on
  const [script, given] = await under(["sh", "-c", `${hides} -c '${waits}'; true`], {});
  expect(await of([script, given], noted)).toEqual([at(noted), own, at(beside)]);
});

it("reads what a Mac tells of a process, and not what its command says", () => {
  const argv = ["claude", "why does CLAUDE_CONFIG_DIR=/a fail here"], ps = (more: string): string => `${argv.join(" ")} USER=me HOME=/Users/me${more} PATH=/bin:/usr/bin\n`;
  expect(toldBy(ps(" CLAUDE_CONFIG_DIR=/Users/me/my=2 work"), argv, "CLAUDE_CONFIG_DIR")).toBe("/Users/me/my=2 work");
  // one that is empty was given all the same
  expect([toldBy(ps(""), argv, "CLAUDE_CONFIG_DIR"), toldBy(ps(" CLAUDE_CONFIG_DIR="), argv, "CLAUDE_CONFIG_DIR")]).toEqual([undefined, ""]);
  // it hides that, or calls itself something else by now
  expect([toldBy(argv.join(" "), argv, "CLAUDE_CONFIG_DIR"), toldBy(ps(""), ["node"], "CLAUDE_CONFIG_DIR"), toldBy(ps(""), [], "CLAUDE_CONFIG_DIR")]).toEqual([null, null, null]);
});

posix("finds the conversations, the commands and the sign-in of a second account", async () => {
  const id = "01a2a8d5-814c-7e90-9128-e86b1ea337f7", name = `projects/-shop/${id}.jsonl`, second = await program({ CLAUDE_CONFIG_DIR: work });
  const own = put(join(root, ".claude", name), "{}\n"), said = put(join(work, name), "{}\n"), of = (...processes: Process[]) => claude.of({ folder: "/shop", session: null, processes });
  expect(await of(second)).toEqual([said]);
  // where nobody tells, a copy of the home has the same conversation, and newer: the usual one stands first
  const copy = put(join(root, ".claude-copy", name), "{}\n", 9), other = put(join(root, ".claude-copy/projects/-shop/b.jsonl"), "{}\n", 5);
  expect(await of()).toEqual([own, copy, other]);
  // but not where Claude notes that process
  const gone = await ended();
  put(join(root, `.claude-copy/sessions/${gone.pid}.json`), JSON.stringify({ sessionId: id }));
  expect(await of(gone)).toEqual([copy, own, other]);
  put(join(work, "skills/there/SKILL.md"), "---\ndescription: Only there\n---\n");
  expect((await commands("/shop", [second])).map((command) => command.name)).toContain("there");
  expect((await commands("/shop", [])).map((command) => command.name)).not.toContain("there");
  const env = async (record: string, ...processes: Process[]) => (await aside.run(record, "/shop", "why?", new AbortController().signal, processes)).env!;
  process.env["ANTHROPIC_API_KEY"] = "ours";
  process.env["ANTHROPIC_BASE_URL"] = "https://gateway.example";
  try {
    expect(await env(said, second)).toMatchObject({ CLAUDE_CONFIG_DIR: work, ANTHROPIC_API_KEY: undefined, ANTHROPIC_BASE_URL: undefined });
    expect(await env(copy)).toMatchObject({ CLAUDE_CONFIG_DIR: join(root, ".claude-copy") });
    // a script that stays in front gave it to its Claude alone
    expect(await env(put(join(root, "of the script", name), "{}\n"), await program({}))).toMatchObject({ CLAUDE_CONFIG_DIR: join(root, "of the script"), ANTHROPIC_API_KEY: undefined });
    // our own is left as it is
    for (const one of [await env(own), await env(own, await program({}))]) expect(Object.keys(one)).toEqual(["CLAUDE_CODE_DISABLE_AUTO_MEMORY"]);
    process.env["CLAUDE_CONFIG_DIR"] = join(root, ".claude/");
    expect(await env(own)).not.toHaveProperty("CLAUDE_CONFIG_DIR");
    expect(inHome(usual, "CLAUDE_CONFIG_DIR", /^NO_/)).toEqual({ CLAUDE_CONFIG_DIR: undefined });
  } finally { delete process.env["ANTHROPIC_API_KEY"]; delete process.env["ANTHROPIC_BASE_URL"]; delete process.env["CLAUDE_CONFIG_DIR"]; }
});

posix("remembers the folder of a conversation, and never tells only the file it left", async () => {
  const id = "01a2a8d5-814c-7e90-9128-e86b1ea337f8", home = join(root, "many"), one = await program({ CLAUDE_CONFIG_DIR: home }), file = (folder: string) => join(home, `projects/${folder}/${id}.jsonl`);
  const note = (cwd: string, more = {}): string => put(join(home, `sessions/${one.pid}.json`), JSON.stringify({ sessionId: id, cwd, ...more }));
  for (let n = 0; n < 300; n++) mkdirSync(join(home, `projects/-other-${n}`), { recursive: true });
  let later = 0;
  const now = performance.now.bind(performance), looks = spyOn(fsp, "stat"), clock = spyOn(performance, "now").mockImplementation(() => now() + later);
  // the files, and whether the disk was asked for all of the folders
  const of = async (folder = "/other/7", session: string | null = null): Promise<[string[], boolean]> => { looks.mockClear(); const found = await claude.of({ folder, session, processes: [one] }); return [found, looks.mock.calls.length > 300]; };
  try {
    note("/shop");
    // not there yet, and then in a folder that was
    expect(await of()).toEqual([[], true]);
    const first = put(file("-other-1"), "{}\n", 1);
    expect([await of("/shop"), await of("/shop")]).toEqual([[[first], true], [[first], false]]);
    // a second one, where its pane goes, where only Claude says that it is, also some time after it said so, and in a new folder
    const second = put(file("-other-7"), "{}\n", 2);
    expect([await of(), await of()]).toEqual([[[second, first], true], [[second, first], false]]);
    note("/other/8");
    expect([await of(), await of()]).toEqual([[[second, first], true], [[second, first], false]]);
    const third = put(file("-other-8"), "{}\n", 3);
    expect([await of(), await of()]).toEqual([[[third, second, first], true], [[third, second, first], false]]);
    const fourth = put(file("-new"), "{}\n", 4), moved = file("-other-9");
    expect(await of()).toEqual([[fourth, third, second, first], true]);
    // moved by somebody to a folder that was there
    renameSync(fourth, moved);
    expect([await of(), await of()]).toEqual([[[moved, third, second, first], true], [[moved, third, second, first], false]]);
    // what nobody could tell is found after a while
    const last = put(file("-other-10"), "{}\n", 5);
    later = 15_001;
    expect(await of()).toEqual([[last, moved, third, second, first], true]);
    // and at once where Claude notes nothing, or only what went on in the background
    rmSync(join(home, `sessions/${one.pid}.json`));
    await of("/shop", id);
    const next = put(file("-other-11"), "{}\n", 6);
    expect(await of("/shop", id)).toEqual([[next, last, moved, third, second, first], true]);
    note("/shop", { sessionId: crypto.randomUUID(), parkedJobId: "a" });
    await of("/shop", id);
    const newest = put(file("-other-12"), "{}\n", 7);
    expect(await of("/shop", id)).toEqual([[newest, next, last, moved, third, second, first], true]);
  } finally { clock.mockRestore(); looks.mockRestore(); }
});

it("finds what was said in a folder whose letters a Mac takes apart", async () => {
  const said = put(join(root, ".claude/projects/-home-u---/a.jsonl"), "{}\n");
  expect(await claude.of({ folder: "/home/u/작업".normalize("NFD"), session: null, processes: [], past: true })).toEqual([said]);
});

posix("finds the conversations of a second Codex, also in a full folder and in one that began as a copy", async () => {
  const id = "01a2a8d5-814c-7e90-9128-e86b1ea337f7", rollout = put(join(work, `sessions/2026/12/25/rollout-${id}.jsonl`)), second = await program({ CODEX_HOME: work });
  const list = (home: string, ...rows: [id: string, path: string, at: number][]): void => {
    const path = join(home, "state_5.sqlite"), fresh = !existsSync(path);
    mkdirSync(home, { recursive: true });
    using all = new Database(path);
    if (fresh) all.run("CREATE TABLE threads (id TEXT, rollout_path TEXT, cwd TEXT, title TEXT, source TEXT, archived INTEGER, updated_at INTEGER)");
    for (const [id, path, at] of rows) all.run("INSERT INTO threads VALUES (?, ?, '/shop', 'Build the shop', 'cli', 0, ?)", [id, path, at]);
  };
  list(work, [id, rollout, 5]);
  const of = (argv: string[]) => codex.of({ folder: "/shop", session: null, processes: [{ ...second, argv }] });
  expect(await of(["codex"])).toEqual([rollout]);
  expect(await codex.about(rollout)).toEqual({ resume: id, folder: "/shop", title: "Build the shop", at: 5_000 });
  // of many the one that its command names stays, and stands where its time puts it
  const newer = Array.from({ length: 50 }, (_, at) => put(join(work, `sessions/2026/12/26/${at}.jsonl`)));
  list(work, ...newer.map((path, at): [string, string, number] => [`${at}`, path, 10 + at]));
  const all = await of(["codex", "resume", id]);
  expect([all.length, all[0], all.at(-1)]).toEqual([40, newer.at(-1), rollout]);
  // and first the one that today's Ovis notes beside the socket through which it started it. That is the word of the program
  put(join(root, "ovis-codex-ig2h9A/selection.json"), JSON.stringify({ threadId: id, selection: "1", fresh: true }));
  const started = ["codex", "--remote", `unix://${join(root, "ovis-codex-ig2h9A/view.sock")}`], own = (argv: string[], paths = all) => codex.own!({ folder: "/", session: null, processes: [{ ...second, argv }] }, paths);
  expect([(await of(["codex"])).includes(rollout), (await of(started))[0]]).toEqual([false, rollout]);
  expect([await own(started), await own(["codex", "--remote", "unix:///run/other.sock"]), await own(["codex"])]).toEqual([rollout, undefined, undefined]);
  // what goes on after somebody went back in it has a file of its own
  const back = rollout.replace(".jsonl", `_${crypto.randomUUID()}.jsonl`);
  expect(await own(started, [back])).toBe(back);
  // both list it: it went on where it was said last
  const old = put(join(root, ".codex/sessions/2026/12/25/old.jsonl"));
  list(join(root, ".codex"), ["old", old, 1]);
  list(join(root, ".codex-work"), ["old", old, 2]);
  put(join(root, ".codex-broken/state_9.sqlite"), "no list");
  expect(await codex.of({ folder: "/shop", session: null, processes: [] })).toContain(old);
  expect([await homeOf([], old), await homeOf([], "/nowhere")]).toEqual([at(join(root, ".codex-work")), { at: join(root, ".codex"), given: undefined }]);
});

posix("finds among many of Codex's conversations the named one, those of its folder, and the newest of all others", async () => {
  const home = join(root, "long"), one = await program({ CODEX_HOME: home }), path = (id: string) => join(home, `sessions/${id}.jsonl`);
  mkdirSync(home, { recursive: true });
  const all = new Database(join(home, "state_5.sqlite"));
  all.run("CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT, cwd TEXT, title TEXT, source TEXT, archived INTEGER, updated_at INTEGER)");
  // as Codex has them
  for (const by of ["updated_at DESC, id DESC", "archived", "source", "archived, cwd, updated_at DESC, id DESC"]) all.run(`CREATE INDEX "by ${by}" ON threads(${by})`);
  const add = (id: string, at: number, { cwd = "/shop", source = "cli", archived = 0 } = {}): void => void all.run("INSERT INTO threads VALUES (?, ?, ?, '', ?, ?, ?)", [id, put(path(id)), cwd, source, archived, at]);
  const named = "01a2a8d5-814c-7e90-9128-e86b1ea337f9";
  add(named, 0, { cwd: "/else", archived: 1 });
  // two in each second
  for (let n = 10; n < 70; n++) add(`else-${n}`, 100 + Math.floor(n / 2), { cwd: "/else", source: n % 2 ? "cli" : "vscode" });
  for (let n = 0; n < 3; n++) add(`here-${n}`, 10 + n);
  add("here-3", 9, { cwd: "\\\\?\\/shop" });
  add("windows", 8, { cwd: "\\\\?\\D:\\Shop" });
  // a program's, and one that was put away
  add("run", 900, { source: "exec" });
  add("away", 901, { archived: 1 });
  const others = Array.from({ length: 40 }, (_, n) => path(`else-${69 - n}`)), here = [2, 1, 0, 3].map((n) => path(`here-${n}`)), asked = spyOn(Database.prototype, "query");
  try {
    expect(await codex.of({ folder: "/shop", session: named, processes: [one] })).toEqual([path(named), ...here, ...others.slice(0, 35)]);
    expect(await codex.of({ folder: "/none", session: null, processes: [one] })).toEqual(others);
    expect(await codex.of({ folder: "d:\\shop", session: null, processes: [one] })).toEqual([path("windows"), ...others.slice(0, 39)]);
    // and no row is read but those that are told, or that one folder has
    const steps = [...new Set(asked.mock.calls.map(([sql]) => sql))].flatMap((sql) => all.query<{ detail: string }, string[]>(`EXPLAIN QUERY PLAN ${sql}`).all(...sql.includes("?3") ? [named, "", "[]"] : []).map(({ detail }) => detail));
    expect(steps.filter((step) => / threads /.test(`${step} `) && !/ COVERING INDEX |\(id=\?\)|cwd=\?/.test(step))).toEqual([]);
  } finally { asked.mockRestore(); all.close(); }
});

posix("finds a program in the places that are named beside those of the person", async () => {
  const place = join(root, "beside"), own = put(join(place, "only-there"), "#!/bin/sh\n");
  chmodSync(own, 0o755);
  expect([await locate("only-there"), (await locate("only-there", undefined, [place]))?.path]).toEqual([null, own]);
});

posix("gives a program the places that the shell of its owner knows, as a script needs its node, and finds one by the short name it has there", async () => {
  const own = put(join(root, ".long", "local", "program"), "#!/bin/sh\n"), shell = put(join(root, "shell"), `#!/bin/sh\nPATH="$HOME/.nvm/bin:$PATH"\nalias long="~/.long/local/program"\nalias longer="~/.long/local/program --all"\nsleep 30 &\neval "$2"\n`), before = process.env["SHELL"];
  chmodSync(own, 0o755);
  chmodSync(shell, 0o755);
  try {
    process.env["SHELL"] = shell;
    // after a slow one, as that of whoever runs this may be, nobody waits for the next
    while (!await askShell(["long", "longer"])) await Bun.sleep(5);
    const found = await locate("long");
    expect([found?.path, found?.env["PATH"]?.split(":").includes(join(root, ".nvm", "bin")), (await locate("longer"))?.path]).toEqual([own, true, undefined]);
  } finally { if (before === undefined) delete process.env["SHELL"]; else process.env["SHELL"] = before; }
});
