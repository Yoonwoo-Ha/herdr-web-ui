import { beforeEach, expect, spyOn, test } from "bun:test";
import { fc } from "../../../packages/protocol/property.test-helpers.ts";
import { type Entity, keyOf } from "../../../packages/wire/v1.ts";
import type { PcView } from "./pc.ts";

// it belongs to a browser: what it reads of one while it loads, and what it keeps there
const kept = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value); }, removeItem: (key: string) => { kept.delete(key); } } });
Object.assign(globalThis, { matchMedia: globalThis.matchMedia ?? (() => ({ matches: false })), location: globalThis.location ?? new URL("http://localhost/next/"), innerWidth: 1280 });
Object.defineProperty(navigator, "language", { value: "en", configurable: true });
const { recent, usualFolder } = await import("./recent-folders.ts");
beforeEach(() => kept.clear());

/** `is`: what it is said to be here, by which the words of its path are chosen and nothing else goes. No two of them are the same folder. */
interface Folder { path: string; is: "project" | "passes" | "worktree"; /** The worktree that it is a part of. */ root?: string }
const as = (is: Folder["is"], ...paths: string[]): fc.Arbitrary<Folder> => fc.constantFrom(...paths.map((path) => ({ path, is })));
const PROJECT = as("project", "/home/me/shop", "/srv/one", "/srv/One", "/srv/tmp/two", "/tmpfiles/three", "/home/me/.herdr", "/home/me/.herdr/worktreesmith", "/var/www", "/srv/trees/feature", "/srv/Trees/feat/src", "/srv/a\\b", "/srv/a/b", "C:\\work\\App", "\\\\nas\\Shared\\site", "/home/me/AppData/notes", "/홈/가게");
const PASSES = as("passes", "/tmp", "/tmp/scratch", "/private/tmp/x", "/var/tmp/y", "/var/folders/ab/c1/T/z", "/private/var/folders/q", "C:\\Users\\me\\AppData\\Local\\Temp\\x", "/home/me/.herdr/worktrees/shop/worktree-brave-valley-7fc6", "/home/me/.herdr/worktrees", "C:\\Users\\me\\.herdr\\worktrees\\shop\\fix");
/** Of these their repository says that they are in a worktree, wherever that stands. */
const LINKED = fc.constantFrom<Folder>(...[["/srv/trees/feat", ""], ["/srv/trees/feat", "/src"], ["C:\\trees\\Fix", ""], ["C:\\trees\\Fix", "\\src"]].map(([root, below]): Folder => ({ path: `${root}${below}`, is: "worktree", root: root! })));
/** A repository of its own that lies in a worktree. */
const WITHIN = as("project", "/srv/trees/feat/vendor/lib", "C:\\trees\\Fix\\vendor\\lib");

/** One folder is written in many ways: Windows takes either slash, and small letters for large ones. */
const way = fc.record({ slashes: fc.constantFrom("\\", "/"), letters: fc.constantFrom("as it is", "small", "large"), end: fc.constantFrom("", "", "/", "//") });
interface Written { folder: Folder; as: string }
const written = (folder: fc.Arbitrary<Folder>): fc.Arbitrary<Written> => fc.tuple(folder, way).map(([folder, { slashes, letters, end }]) => {
  const { path } = folder;
  return { folder, as: path.startsWith("/") ? path + end : (letters === "small" ? path.toLowerCase() : letters === "large" ? path.toUpperCase() : path).replaceAll("\\", slashes) + end.replaceAll("/", slashes) };
});

/** Of an open one its PC tells the folder or only its terminal does, and of a worktree also where that begins. */
interface Opened extends Written { told: boolean; rooted: boolean }
function working(opened: readonly Opened[]): PcView {
  const entities: Entity[] = [{ kind: "pc", name: "box", runtime: "herdr", version: "1", problem: null, workspaces: opened.map((_, at) => `w${at}`) }];
  opened.forEach(({ folder: { is, root }, as, told, rooted }, at) => entities.push({ kind: "workspace", id: `w${at}`, name: `w${at}`, panes: [`p${at}`], tabs: [`t${at}`], ...told && { folder: as }, repo: { id: "r", linked: is === "worktree" }, ...rooted && root !== undefined && { checkout: root } }, { kind: "tab", id: `t${at}`, name: null, shape: { pane: `p${at}` }, alone: null }, { kind: "pane", id: `p${at}`, title: "sh", agent: null, status: "unknown", folder: as }));
  return { id: null, address: "", name: "box", connection: "live", brief: false, seen: 1, watch: false, entities: new Map(entities.map((one) => [keyOf(one), one])) };
}
/** Work was begun in these before, the last one first. */
const begin = (folders: readonly string[]): void => { kept.set("ovis:recent-directories:local", JSON.stringify(folders)); };

/** Folders with a workspace each, and in which order somebody looked at some of them, the last one first. */
const work = fc.array(fc.record({ in: written(fc.oneof({ weight: 2, arbitrary: PROJECT }, PASSES, LINKED, WITHIN)), told: fc.boolean(), rooted: fc.boolean() }).map(({ in: folder, ...more }): Opened => ({ ...folder, ...more })), { maxLength: 5 })
  .chain((opened) => fc.record({ opened: fc.constant(opened), looks: fc.shuffledSubarray([...opened.keys()]) }));
const before = fc.array(written(fc.oneof({ weight: 2, arbitrary: PROJECT }, PASSES, LINKED, WITHIN)), { maxLength: 6 });

test("The recent folders of new work are the projects that are open, the one looked at last first, and then those of before, each once however it is written: no worktree nor what was a part of an open one, and none that is there only for a while; and it begins where somebody looked last (#844, #8891)", () => {
  const project = (path: string, as = path): Opened => ({ folder: { path, is: "project" }, as, told: true, rooted: false }), passes = (path: string): Opened => ({ ...project(path), folder: { path, is: "passes" } });
  const tree = (root: string, told = true): Opened => ({ folder: { path: root, is: "worktree", root }, as: root, told, rooted: false }), part = (root: string, path: string, as = path): Written => ({ folder: { path, is: "worktree", root }, as });
  fc.assert(fc.property(work, before, ({ opened, looks }, begun) => {
    kept.set("ovis:next-viewed", JSON.stringify(looks.map((at) => `|p${at}`)));
    begin(begun.map(({ as }) => as));
    const byLook = [...new Set([...looks, ...opened.keys()])].map((at) => opened[at]!);
    // of what was before nobody knows more than where it lies, and where a worktree begins only while that is open
    const trees = opened.flatMap(({ folder: { path, is, root }, told, rooted }) => is !== "worktree" ? [] : rooted ? [root!] : told ? [path] : []), isIn = ({ path }: Folder): boolean => trees.some((tree) => path === tree || path.startsWith(tree + (tree.startsWith("/") ? "/" : "\\")));
    const all = [...byLook.filter(({ folder }) => folder.is === "project"), ...begun.filter(({ folder }) => folder.is !== "passes" && !isIn(folder))];
    const wanted = all.filter(({ folder }, at) => all.findIndex((other) => other.folder.path === folder.path) === at).map(({ as }) => as), pc = working(opened);
    expect(recent(pc)).toEqual(wanted);
    expect(usualFolder(pc)).toBe(byLook[0]?.as ?? wanted[0] ?? "~");
  }), { examples: [
    [{ opened: [passes("/home/me/.herdr/worktrees/shop/worktree-brave-valley-7fc6"), passes("/tmp/scratch"), project("/home/me/shop")], looks: [0, 1, 2] }, [project("/srv/one")]],
    [{ opened: [tree("/srv/trees/feat", false), project("/home/me/shop")], looks: [] }, [project("/srv/one")]],
    // work was begun in both of them before, and the other one is where that was last
    [{ opened: [project("/home/me/shop"), project("/srv/one")], looks: [0, 1] }, [project("/srv/one"), project("/home/me/shop")]],
    [{ opened: [tree("C:\\trees\\Fix")], looks: [0] }, [part("C:\\trees\\Fix", "C:\\trees\\Fix\\src", "c:/trees/fix/src")]],
    // its own repository, that somebody has open now
    [{ opened: [tree("/srv/trees/feat"), project("/srv/trees/feat/vendor/lib")], looks: [1, 0] }, [project("/srv/trees/feat/vendor/lib"), project("/srv/one")]],
  ] });
});

/** How often a text is changed or held against another one while this runs. */
function steps(run: () => unknown): number {
  const spies = (["replace", "replaceAll", "toLowerCase", "startsWith", "split"] as const).map((name) => spyOn(String.prototype, name));
  try { run(); return spies.reduce((sum, { mock }) => sum + mock.calls.length, 0); } finally { for (const spy of spies) spy.mockRestore(); }
}

test("The list of recent folders takes twice as long for twice as many of them and no longer, as it is made again with each letter that somebody writes (#8891)", () => {
  fc.assert(fc.property(fc.integer({ min: 30, max: 120 }), fc.constantFrom("/srv/project", "C:\\work\\project"), fc.array(LINKED, { maxLength: 3 }), (many, name, trees) => {
    const pc = working(trees.map((folder) => ({ folder, as: folder.path, told: true, rooted: true })));
    const cost = (many: number): number => { begin(Array.from({ length: many }, (_, i) => `${name}${i}`)); return steps(() => { expect(recent(pc).length).toBe(many); }); };
    expect(cost(2 * many)).toBeLessThanOrEqual(2 * cost(many) + 20);
  }), { numRuns: 20 });
});
