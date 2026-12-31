import { afterAll, expect, it, jest, setSystemTime } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fc } from "../protocol/property.test-helpers.ts";
import type { Event, Workspace } from "../wire/v1.ts";
import { createNext, type Host } from "./index.ts";
import { List } from "./list.ts";
import type { Reading, Runtime } from "./runtime.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "repos-there-")));
afterAll(() => { rmSync(base, { recursive: true, force: true }); setSystemTime(); });

/** What stands in a folder: a repository's main checkout, a worktree or a submodule of the one before it, a file that names a place that is not there, a link to the folder before it, or nothing of git. */
type Kind = "main" | "worktree" | "submodule" | "broken" | "link" | "plain";
interface Folder { name: string; kind: Kind; /** It lies in the one before it. */ inside: boolean; head: string; /** How the lines of its files end: Windows has an end of its own. */ end?: string }
const folder: fc.Arbitrary<Folder> = fc.record({
  name: fc.oneof(fc.constantFrom("shop", "a b", "it's", 'say "hi"', "$HOME", "`x`", "-n", "결제", "*", "back\\slash", "two\nlines", ".hidden"), fc.string({ minLength: 1, maxLength: 8, unit: "grapheme" }).filter((name) => !/[/\0]|^\.{1,2}$/.test(name) && !name.endsWith("\n"))),
  kind: fc.constantFrom<Kind>("main", "worktree", "worktree", "submodule", "broken", "link", "plain"), inside: fc.boolean(),
  head: fc.constantFrom("ref: refs/heads/main\n", "ref: refs/heads/fix/결제\n", "ref: refs/heads/no-end", "ref: refs/heads/.invalid\n", `${"0123456789".repeat(4)}\n`, "ref: refs/heads/main\r\n"),
  end: fc.constantFrom("\n", "\n", "\r\n"),
});

/** Makes them as git does, and answers each with a folder below it, of which every other one is not there, and the files that say what is checked out. One that is gone has the name that the system gives it, without a link in it. */
function made(folders: readonly Folder[]): { all: string[]; heads: string[] } {
  const root = mkdtempSync(join(base, "run-")), all: string[] = [], heads: string[] = [], write = (path: string, text: string): void => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); };
  let main = "";
  for (const [n, { name, kind, inside, head, end = "\n" }] of folders.entries()) {
    const before = all.at(-1), path = join(inside && before ? before : root, `${name}${n}`), own = join(main, ".git", kind === "submodule" ? "modules" : "worktrees", `n${n}`);
    if (kind === "link" && before) symlinkSync(before, path); else mkdirSync(path, { recursive: true });
    if (kind === "main") main = path;
    if (kind === "broken") write(join(path, ".git"), `gitdir: ../nowhere${end}`);
    if (!main || !["main", "worktree", "submodule"].includes(kind)) { all.push(path); continue; }
    heads.push(join(kind === "main" ? join(path, ".git") : own, "HEAD"));
    write(heads.at(-1)!, head);
    if (kind === "worktree") write(join(own, "commondir"), `../..${end}`);
    if (kind !== "main") write(join(path, ".git"), `gitdir: ${kind === "worktree" ? own : relative(realpathSync(path), own)}${end}`);
    all.push(path);
  }
  return { heads, all: all.flatMap((path, n) => { const isThere = n % 2 === 0, below = join(isThere ? path : realpathSync(path), "src"); if (isThere) mkdirSync(below, { recursive: true }); return [path, below]; }) };
}

type Failure = "throws" | "ends" | "is cut";
/** Another machine, which this PC can only have run a program. */
class Machine {
  runs = 0;
  fails: Failure | null = null;
  readonly exec: NonNullable<Runtime["exec"]> = async ([program = "", ...args]) => {
    this.runs++;
    if (this.fails === "throws") throw new Error("machine.exec: unavailable");
    if (this.fails === "ends") return { code: 127, out: Buffer.alloc(0), cut: false };
    const { exitCode: code, stdout: out } = Bun.spawnSync([program, ...args], { env: { PATH: process.env["PATH"], LC_ALL: "C" } });
    return this.fails === "is cut" ? { code, out: out.subarray(0, 40), cut: true } : { code, out, cut: false };
  };
}
/** The list of a PC with a workspace in each of these folders. `there`: they are on another machine. */
function listOf(folders: readonly string[], there: boolean) {
  const reading: Reading = { version: "1", tabs: [], panes: [], marks: new Map(), workspaces: folders.map((folder, n) => ({ kind: "workspace", id: `w${n}`, name: `w${n}`, panes: [], tabs: [], folder })) }, machine = new Machine();
  const runtime = { kind: "herdr-core", read: async () => reading, ...there && { elsewhere: "lab", exec: machine.exec } } as unknown as Runtime, list = new List(runtime, "pc", 1_000, undefined, undefined, undefined, null, undefined, undefined, () => false);
  return Object.assign(machine, { async looks(): Promise<unknown[]> {
    await list.refresh();
    return list.all().entities.filter((one): one is Workspace => one.kind === "workspace").map(({ folder, repo, branch, detached }) => ({ folder, repo, branch, detached }));
  } });
}

it.skipIf(process.platform === "win32")("tells of the workspaces on another machine the same repositories and branches as that machine itself (#4438)", async () => {
  let now = Date.UTC(2026, 11, 30);
  const later = (): void => { setSystemTime(now += 31_000); };
  await fc.assert(fc.asyncProperty(fc.array(folder, { minLength: 1, maxLength: 5 }), fc.array(fc.record({ of: fc.nat({ max: 4 }), head: fc.option(folder.map(({ head }) => head), { nil: null }) }), { maxLength: 3 }), fc.constantFrom<Failure>("throws", "ends", "is cut"), async (folders, changes, failure) => {
    const { all, heads } = made(folders), there = listOf(all, true), here = listOf(all, false);
    later();
    const first = await there.looks();
    expect(first).toEqual(await here.looks());
    // another branch is checked out, or a checkout is gone: it is asked again now and then, for all at once
    for (const { of, head } of changes) { const path = heads[of % heads.length]; if (path) if (head === null) rmSync(path, { force: true }); else writeFileSync(path, head); }
    expect([await there.looks(), there.runs]).toEqual([first, 1]);
    later();
    const second = await there.looks();
    expect(second).toEqual(await here.looks());
    // what was known stays while the machine cannot be reached, or says nothing whole
    there.fails = failure;
    later();
    expect(await there.looks()).toEqual(second);
  }), { numRuns: 40, examples: [
    [[{ name: "raiden", kind: "main", inside: false, head: "ref: refs/heads/main\n" }, { name: "fix-toast", kind: "worktree", inside: false, head: "ref: refs/heads/fix/toast\n" }], [{ of: 1, head: "ref: refs/heads/other\n" }], "throws"],
  ] });
});

/** Two repositories with a worktree each, and a folder in none. */
const SHOP = 0, FORGE = 2, PLAIN = 4, PLACES = ([["shop", "main"], ["tree", "worktree"], ["forge", "main"], ["cast", "worktree"], ["plain", "plain"]] as const).map(([name, kind]): Folder => ({ name, kind, inside: false, head: "ref: refs/heads/main\n" }));
const place = fc.nat({ max: PLAIN });
/** A workspace goes to another folder, with this reading of the runtime since somebody pressed. */
const move = fc.record({ of: fc.nat({ max: 3 }), to: place, reading: fc.integer({ min: 1, max: 6 }) });

it.skipIf(process.platform === "win32")("closes along with a repository on another machine only what that machine has just told to work in it, and tells where the others work once it answers again (#3578)", async () => {
  const paths = made(PLACES).all.filter((_, n) => n % 2 === 0), repoOf = (at: number): string | undefined => at === PLAIN ? undefined : join(paths[at < FORGE ? SHOP : FORGE]!, ".git");
  jest.useFakeTimers();
  try {
    await fc.assert(fc.asyncProperty(fc.array(place, { maxLength: 3 }), fc.array(move, { maxLength: 4 }), fc.constantFrom<(Failure | "is late" | null)[]>(null, null, "throws", "ends", "is cut", "is late"), fc.boolean(), async (others, moves, how, isLocked) => {
      // the last one is of no group, and somebody may have locked an agent in it
      const works = [SHOP, ...others, PLAIN], machine = new Machine(), answers: (() => void)[] = [];
      /** By reading, where each works and in which repository it is, which a shell does not leave for a folder in none; and that of those that were closed, as it had just been told. */
      const told: (readonly { at: number; repo: string | undefined }[])[] = [], closed = new Map<number, string | undefined>();
      let repos = works.map(repoOf), readings = -Infinity, isLate = false;
      const runtime = {
        kind: "herdr-core", elsewhere: "lab",
        async exec(argv: readonly string[]) {
          if (isLate) await new Promise<void>((resolve) => { answers.push(resolve); });
          return await machine.exec(argv);
        },
        async read(): Promise<Reading> {
          readings++;
          for (const { of, to, reading } of moves) if (reading === readings && of < works.length - 1) works[of] = to;
          repos = works.map((at, n) => repoOf(at) ?? repos[n]);
          told.push(works.map((at, n) => ({ at, repo: repos[n] })));
          const all = works.flatMap((at, n) => closed.has(n) ? [] : [{ id: `w${n}`, pane: `p${n}`, folder: paths[at]! }]);
          return {
            version: "1", tabs: [], marks: new Map(), workspaces: all.map(({ id, pane, folder }) => ({ kind: "workspace", id, name: id, panes: [pane], tabs: [], folder })),
            panes: all.map(({ pane, folder }) => ({ kind: "pane", id: pane, term: pane, agent: null, status: "unknown", given: null, titled: null, terminal: pane, folder })),
          };
        },
        async change({ workspace }: { workspace: string }) { const n = Number(workspace.slice(1)); closed.set(n, told.at(-1)![n]!.repo); return null; },
      } as unknown as Runtime;
      const next = createNext(runtime, null, { usage: () => false, hidden: () => null, order: () => [], kept: [], run: () => undefined, access: () => "all", finish: () => undefined, muted: () => false, server: () => undefined, others: () => [], pulls: () => false } as unknown as Host);
      /** What is asked for, while the time goes by that the list waits for that machine. */
      const timed = async <T>(asked: Promise<T>): Promise<T> => {
        let isOver = false;
        const over = (): void => { isOver = true; };
        asked.then(over, over);
        for (let left = 200; !isOver; left--) {
          if (left === 0) throw new Error("Nobody answers");
          for (let turn = 0; turn < 200 && !isOver; turn++) await Promise.resolve();
          if (!isOver) jest.advanceTimersByTime(100);
        }
        return await asked;
      };
      const post = async (path: string, body: object): Promise<boolean> => (await timed(next.fetch(new Request(`http://pc${path}`, { method: "POST", body: JSON.stringify(body) }))))!.ok;
      const looks = async (): Promise<(readonly [string, string | undefined])[]> => {
        const reader = (await timed(next.fetch(new Request("http://pc/v1/events"))))!.body!.getReader(), { entities } = JSON.parse(new TextDecoder().decode((await timed(reader.read())).value).replace("data: ", "")) as Event & { type: "all" };
        await reader.cancel();
        return entities.filter((one): one is Workspace => one.kind === "workspace").map(({ id, repo }) => [id, repo?.id] as const);
      };
      const tells = (): (readonly [string, string | undefined])[] => repos.flatMap((repo, n) => closed.has(n) ? [] : [[`w${n}`, repo] as const]);
      try {
        const seen = await looks(), before = [...works];
        expect(seen).toEqual(tells());
        if (isLocked) expect(await post("/v1/lock", { pane: `p${works.length - 1}`, on: true })).toBe(true);
        readings = 0;
        if (how === "is late") isLate = true; else machine.fails = how;
        for (const [id, repo] of seen) {
          if (repo !== repoOf(SHOP)) continue;
          const n = Number(id.slice(1)), count = told.length, isClosed = await post("/v1/layout", { do: "close_workspace", workspace: id, repo }), since = told.slice(count).map((all) => all[n]!);
          expect([id, isClosed]).toEqual([id, closed.has(n)]);
          if (isClosed) expect([id, closed.get(n)]).toEqual([id, repo]);
          // where it went may be in the repository too, but could not be read
          else expect([id, since.some((now) => now.repo !== repo || (how !== null && now.at !== before[n]))]).toEqual([id, true]);
        }
        [isLate, machine.fails] = [false, null];
        for (const answer of answers) answer();
        // what it was asked before says where one was then, and only the next question where it is
        for (let left = 2; left > 0; left--) { jest.advanceTimersByTime(3_000); await looks(); }
        // nobody has seen where one was meanwhile that is in none now
        const isKnown = ([id]: readonly [string, unknown]): boolean => how === null || works[Number(id.slice(1))] !== PLAIN;
        expect((await looks()).filter(isKnown)).toEqual(tells().filter(isKnown));
      } finally { await next.stop(); }
    }), { numRuns: 100, examples: [
      // its folder is another one by now, which the machine does not say anything of
      [[], [{ of: 0, to: FORGE, reading: 1 }], "throws", false], [[], [{ of: 0, to: FORGE, reading: 1 }], "is late", false],
      // it goes there while it is looked whether an agent is locked
      [[], [{ of: 0, to: FORGE, reading: 2 }], null, true],
    ] });
  } finally { jest.useRealTimers(); }
});
