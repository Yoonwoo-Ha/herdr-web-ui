import { afterAll, afterEach, beforeEach, expect, it, spyOn } from "bun:test";
import { type Dirent, mkdirSync, mkdtempSync, promises, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { fc } from "../protocol/property.test-helpers.ts";
import { createNext } from "./index.ts";
import type { Runtime } from "./runtime.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "named-"))), real = promises.readdir as (path: string, how?: object) => Promise<unknown>;
afterAll(() => rmSync(root, { recursive: true, force: true }));

const entry = (name: string, isFolder: boolean): Dirent => ({ name, isDirectory: () => isFolder, isFile: () => !isFolder }) as Dirent;
/** What a disk tells of a folder at once: `copied` counts the entries that are taken out of it into another list. */
class Told extends Array<Dirent> {
  static copied = 0;
  override slice(from?: number, to?: number): Dirent[] { const some = super.slice(from, to); Told.copied += some.length; return some; }
}
/** The folder of the pane, and what the disk tells of each folder below it: more than any test should write. `took`: the milliseconds that it needs for one. */
let folder = "", tells: (below: string) => Dirent[] = () => [], took = 0, now = 1_000_000, reads = 0, isRepository = false;
const spies: { mockRestore: () => void }[] = [];
beforeEach(() => {
  const says = (text: string) => { const code = isRepository ? 0 : 128; return { stdout: new Response(code ? "" : text).body, stderr: new Response("").body, exited: Promise.resolve(code), exitCode: code, signalCode: null }; };
  spies.push(
    spyOn(Date, "now").mockImplementation(() => now),
    // Git knows one file, and ignores the others
    spyOn(Bun, "spawn").mockImplementation(((argv: string[]) => says(argv.includes("--deleted") ? "" : "README.md\0")) as never),
    spyOn(promises, "readdir").mockImplementation((async (path: string, how?: { withFileTypes?: boolean }) => {
      if (!how?.withFileTypes || !`${path}${sep}`.startsWith(folder + sep)) return await real(path, how);
      now += took;
      reads += 1;
      return tells(relative(folder, path).split(sep).join("/"));
    }) as unknown as typeof promises.readdir),
  );
});
afterEach(() => { for (const spy of spies.splice(0)) spy.mockRestore(); });

const next = createNext({ kind: "herdr", running: async () => ({ folder, processes: [] }), read: async () => ({ version: "1", workspaces: [], tabs: [], panes: [], marks: new Map() }) } as unknown as Runtime);
/** What is in the one file that somebody means by this name, or null. */
async function named(name: string): Promise<string | null> {
  const answer = (await next.fetch(new Request(`http://pc/v1/files?${new URLSearchParams({ pane: "p", path: name, named: name, meant: "" })}`)))!;
  return answer.ok ? await answer.text() : null;
}

/** Thousands beside one of the folders on the way: `files` in a folder of their own, `folders` with a file in each, or files that lie `loose` there. `isFirst`: the disk tells of them before. */
interface Crowd { at: number; of: "files" | "folders" | "loose"; count: number; isFirst: boolean }
const MANY = Array.from({ length: 25_000 }, (_, n) => entry(`page-${n}.txt`, false)), FOLDERS = MANY.map(({ name }) => entry(name.replace(".txt", ""), true));
const crowd = fc.record({ at: fc.nat(5), of: fc.constantFrom("files", "folders", "loose"), count: fc.constantFrom(1, 150, 5_100, 25_000), isFirst: fc.boolean() }) as fc.Arbitrary<Crowd>;

it("finds a file by its name alone, whatever lies beside the folders that it is in (#1284)", async () => {
  let count = 0;
  await fc.assert(fc.asyncProperty(fc.array(fc.constantFrom("docs", "design", "한글", "a b"), { maxLength: 5 }), fc.array(crowd, { maxLength: 6 }), fc.boolean(), async (way, crowds, inRepository) => {
    [folder, isRepository, took] = [join(root, `${count++}`), inRepository, 0];
    const wanted = join(folder, ...way, "wanted.md");
    mkdirSync(dirname(wanted), { recursive: true });
    writeFileSync(wanted, "# this one");
    tells = (below) => {
      const at = below === "" ? 0 : below.split("/").length, own = crowds.map((one, n) => ({ ...one, at: one.at % (way.length + 1), name: `crowd-${n}` })).filter((one) => one.at === at);
      if (below !== way.slice(0, at).join("/")) {
        const [, n, inside] = /(?:^|\/)crowd-(\d+)(\/.*)?$/.exec(below) ?? [];
        return inside ? MANY.slice(0, 1) : (crowds[Number(n)]!.of === "files" ? MANY : FOLDERS).slice(0, crowds[Number(n)]!.count);
      }
      const isIn = at === way.length, lies = (isFirst: boolean): Dirent[] => own.filter((one) => one.isFirst === isFirst).flatMap(({ of, count, name }) => of !== "loose" ? [entry(name, true)] : isIn && isFirst ? [] : MANY.slice(0, count));
      return [...lies(true), isIn ? entry("wanted.md", false) : entry(way[at]!, true), ...lies(false)];
    };
    expect(await named("wanted.md")).toBe("# this one");
  }), {
    numRuns: 30,
    examples: [
      [["docs"], [{ at: 0, of: "files", count: 25_000, isFirst: true }], false],
      [["docs", "design"], [{ at: 0, of: "files", count: 25_000, isFirst: true }], true],
      [["docs"], [{ at: 0, of: "loose", count: 25_000, isFirst: true }], false],
      [["docs", "design"], [{ at: 0, of: "folders", count: 25_000, isFirst: true }], false],
      [["docs", "design"], Array.from({ length: 40 }, () => ({ at: 0, of: "files", count: 5_100, isFirst: true })), false],
    ],
  });
});

it("goes through 20,000 files at most, however they lie, and through a folder at the cost of its size alone (#1284)", async () => {
  /** The files whose names it has asked for. */
  const seen = new Set<string>(), file = (at: string, name: string): Dirent => Object.defineProperty(entry(name, false), "name", { get: () => { seen.add(`${at}/${name}`); return name; } });
  await fc.assert(fc.asyncProperty(fc.integer({ min: 0, max: 250 }), fc.array(fc.constantFrom(1, 99, 100, 101, 9_950, 20_000, 25_000), { minLength: 1, maxLength: 4 }), fc.integer({ min: 0, max: 5_000 }), async (loose, crowds, folders) => {
    [folder, isRepository, took] = [root, false, 0];
    let all = loose, told = 0;
    tells = (below) => {
      const n = Number(/^crowd-(\d+)$/.exec(below)?.[1] ?? NaN), files = below === "" ? loose : crowds[n] ?? 0, lies = below === "" ? [...crowds.map((_, n) => entry(`crowd-${n}`, true)), ...FOLDERS.slice(0, folders)] : [];
      if (below !== "") all += files;
      told += files + lies.length;
      return Told.from([...lies, ...MANY.slice(0, files).map((_, n) => file(below, `page-${n}.txt`))]);
    };
    seen.clear();
    Told.copied = 0;
    now += 60_000;
    expect(await named("wanted.md")).toBeNull();
    // each folder is read before the bound is reached, as there are few and each has its turn
    expect(seen.size).toBe(Math.min(20_000, all));
    expect(Told.copied).toBeLessThanOrEqual(told);
  }), {
    numRuns: 40,
    examples: [[1, [20_000], 0], [0, [25_000], 0], [250, [25_000, 25_000], 5_000]],
  });
});

it("looks for a name no longer than a moment, and through no more than some files, where the folders have no end or the disk is slow", async () => {
  await fc.assert(fc.asyncProperty(fc.integer({ min: 1, max: 400 }), fc.integer({ min: 0, max: 400 }), fc.constantFrom(1, 20, 400), async (folders, files, ms) => {
    [folder, isRepository, took, reads] = [root, false, ms, 0];
    tells = () => [...FOLDERS.slice(0, folders), ...MANY.slice(0, files)];
    // what was found the last time is kept for a moment
    const from = now += 60_000;
    expect(await named("wanted.md")).toBeNull();
    expect(now - from).toBeLessThan(2_000);
    expect(reads * files).toBeLessThan(200_000);
  }), { numRuns: 20 });
});
