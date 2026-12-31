import { afterAll, beforeAll, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fc } from "../protocol/property.test-helpers.ts";
import type { Event, Pc, Workspace } from "../wire/v1.ts";
import { HerdrLives, type Space } from "./herdr-lives.fixture.ts";
import { herdr } from "./herdr.ts";
import { createNext, type Host } from "./index.ts";

/** Folders in and out of repositories: which each is of, by the name of its main checkout, and what is checked out there. One lies in a folder of another repository, and one is in none. */
const PLACES = {
  shop: ["shop", "main"], "shop/src": ["shop", "main"], tree: ["shop", "feature"], other: ["shop", "fix/cart"],
  forge: ["forge", "trunk"], "forge-tree": ["forge", "cast"], "shop/vendor": ["shop/vendor", "vendored"], notes: ["notes", "draft"], plain: null,
} as const;
type Place = keyof typeof PLACES;
const TREES: readonly Place[] = ["tree", "other", "forge-tree"], MOVABLE: readonly Place[] = [...TREES, "notes", "plain"];

let root: string, lives: HerdrLives;
/** By each folder, which one it was at first: somebody may put another one in its place. */
let stands: Map<Place, Place>;
const at = (place: string): string => join(root, place), placeAt = (folder: string): Place => folder.slice(root.length + 1).replaceAll("\\", "/") as Place;
beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "repos-lives-")));
  lives = new HerdrLives();
  const git = (place: string, ...args: string[]): void => {
    const { exitCode, stderr } = Bun.spawnSync(["git", "-C", at(place), "-c", "user.name=t", "-c", "user.email=t@t", ...args]);
    if (exitCode !== 0) throw new Error(String(stderr));
  };
  for (const place of ["shop/src", "shop/vendor", "forge", "notes", "plain"]) mkdirSync(at(place), { recursive: true });
  for (const [place, known] of Object.entries(PLACES)) if (known?.[0] === place) {
    git(place, "init", "-q", "-b", known[1]);
    git(place, "commit", "-q", "--allow-empty", "-m", "one");
  }
  for (const tree of TREES) git(PLACES[tree]![0], "worktree", "add", "-q", "-b", PLACES[tree]![1], at(tree));
});
afterAll(() => { lives[Symbol.dispose](); rmSync(root, { recursive: true, force: true }); });

/** What git would say of a folder. */
function factsOf(place: Place): { repo?: string; linked?: boolean; branch?: string } {
  const was = stands.get(place) ?? place, known = PLACES[was];
  return known ? { repo: join(at(known[0] === was ? place : known[0]), ".git"), linked: TREES.includes(was), branch: known[1] } : {};
}
function swap(one: Place, other: Place): void {
  const [first, second] = [stands.get(one) ?? one, stands.get(other) ?? other];
  if (one === other) return;
  for (const [from, to] of [[one, "aside"], [other, one], ["aside", other]] as const) renameSync(at(from), at(to));
  stands.set(one, second).set(other, first);
}

/** What becomes of herdr, its workspaces and their folders, each workspace named by its place among those that are there. `tree`: a worktree of its repository is opened from it, so that herdr knows of both. */
type Step = { opens: Place } | { shell: Place; in: number } | { goes: number; to: Place } | { tree: number; from: number } | { closes: number } | { swaps: Place; with: Place } | { anew: "kept" | "empty" } | "looks";
const nth = fc.nat({ max: 5 }), place = fc.constantFrom(...Object.keys(PLACES) as Place[]);
/** In a few folders the same one is met again and again. */
const life = (maxLength: number): fc.Arbitrary<Step[]> => fc.uniqueArray(place, { minLength: 1, maxLength: 3 }).chain((few) => {
  const place = fc.constantFrom(...few), movable = few.filter((one) => MOVABLE.includes(one));
  return fc.array(fc.oneof<fc.WeightedArbitrary<Step>[]>(
    { weight: 5, arbitrary: fc.record({ opens: place }) }, { weight: 2, arbitrary: fc.record({ shell: place, in: nth }) }, { weight: 2, arbitrary: fc.record({ goes: nth, to: place }) },
    { weight: 1, arbitrary: fc.record({ tree: nth, from: nth }) }, { weight: 1, arbitrary: fc.record({ closes: nth }) }, { weight: 2, arbitrary: fc.record({ anew: fc.constantFrom("kept" as const, "empty" as const) }) },
    { weight: 4, arbitrary: fc.constant("looks" as const) }, ...movable.length > 1 ? [{ weight: 1, arbitrary: fc.record({ swaps: fc.constantFrom(...movable), with: fc.constantFrom(...movable) }) }] : [],
  ), { maxLength });
});

/** The PC that shows this herdr. Nobody listens to it but while somebody looks. */
function pc() {
  const next = createNext(herdr(lives.socket), null, {
    usage: () => false, hidden: () => null, order: () => [], kept: [], run: () => `run ${lives.run}`, access: () => "all", finish: () => undefined, muted: () => false, server: () => undefined, others: () => [], typed() {}, seen() {}, pulls: () => false,
  } as unknown as Host);
  const looks = async (): Promise<{ workspaces: Workspace[]; run: string | undefined }> => {
    const reader = (await next.fetch(new Request("http://pc/v1/events")))!.body!.getReader();
    let text = "";
    while (!text.includes("\n\n")) text += new TextDecoder().decode((await reader.read()).value);
    await reader.cancel();
    const { entities } = JSON.parse(text.slice("data: ".length)) as Event & { type: "all" };
    return { workspaces: entities.filter((one): one is Workspace => one.kind === "workspace"), run: (entities.find(({ kind }) => kind === "pc") as Pc).run };
  };
  const goesOn = async (step: Step): Promise<void> => {
    const { spaces } = lives, nth = (n: number): Space | undefined => spaces[n % spaces.length], shells = spaces.flatMap(({ shells }) => shells);
    if (step === "looks") await looks();
    else if ("opens" in step) lives.open(at(step.opens));
    else if ("anew" in step) lives.startAnew(step.anew === "kept");
    else if ("shell" in step) { const space = nth(step.in); if (space) lives.shell(space, at(step.shell)); }
    else if ("goes" in step) { const shell = shells[step.goes % shells.length]; if (shell) Object.assign(shell, { folder: at(step.to), stays: false }); }
    else if ("swaps" in step) {
      swap(step.swaps, step.with);
      for (const shell of shells) if ([step.swaps, step.with].includes(placeAt(shell.folder))) shell.stays = false;
    } else if ("tree" in step) {
      const from = nth(step.from), { repo, linked } = from ? factsOf(placeAt(from.shells[0]!.folder)) : {}, trees = TREES.filter((tree) => factsOf(tree).repo === repo && factsOf(tree).linked), tree = trees[step.tree % trees.length];
      if (!from || !repo || linked || !tree) return;
      from.mark ??= { repo, checkout: join(repo, ".."), linked: false };
      if (from.mark.repo === repo) lives.open(at(tree), { repo, checkout: at(tree), linked: true });
    } else { const space = nth(step.closes); if (space) lives.close(space); }
  };
  return { looks, goesOn, close: async (wanted: object): Promise<boolean> => (await next.fetch(new Request("http://pc/v1/layout", { method: "POST", body: JSON.stringify({ do: "close_workspace", ...wanted }) })))!.ok, stop: () => next.stop() };
}
/** `act` with a new herdr, and all folders in their places before and after it. */
async function inNew(act: (here: ReturnType<typeof pc>) => Promise<void>): Promise<void> {
  lives.empty();
  stands = new Map();
  const here = pc();
  try { await act(here); } finally {
    await here.stop();
    for (const place of MOVABLE) swap(place, MOVABLE.find((one) => (stands.get(one) ?? one) === place)!);
  }
}

it("tells each workspace with the repository that it works in, and with its own branch, whatever number herdr gives it (#3578)", async () => {
  await fc.assert(fc.asyncProperty(life(10), (steps) => inNew(async (here) => {
    for (const step of steps) await here.goesOn(step);
    const { workspaces } = await here.looks();
    expect(workspaces.map(({ id }) => id)).toEqual(lives.spaces.map(({ id }) => id));
    for (const [n, { mark, shells: [first] }] of lives.spaces.entries()) {
      const { folder, repo, branch } = workspaces[n]!, own = mark?.checkout ?? (first!.stays ? first!.folder : undefined);
      if (own !== undefined) expect(folder).toBe(own);
      // a shell may have gone into another checkout of the same repository, or out of all of them, and a folder may be gone
      const { repo: works } = factsOf(placeAt(folder!));
      if (works !== undefined) expect(repo?.id).toBe(works);
      if (own !== undefined && (works !== undefined || first!.stays)) expect({ repo: repo?.id, linked: repo?.linked, branch }).toEqual({ repo: undefined, linked: undefined, branch: undefined, ...factsOf(placeAt(own)) });
    }
  })), { examples: [
    // all was closed while nobody looked, and herdr began anew with another folder in it
    [[{ opens: "shop" }, "looks", { closes: 0 }, { anew: "empty" }, { opens: "forge" }, { opens: "tree" }]],
    [[{ opens: "shop" }, "looks", { anew: "empty" }, { opens: "plain" }, { opens: "tree" }]],
    [[{ opens: "shop" }, "looks", { anew: "empty" }, { opens: "forge" }, { shell: "shop", in: 0 }]],
    // herdr's own word on a workspace whose shell was seen elsewhere
    [[{ opens: "tree" }, "looks", { goes: 0, to: "shop" }, "looks", { tree: 1, from: 0 }]],
    [[{ opens: "tree" }, "looks", { swaps: "tree", with: "notes" }]],
  ] });
});

it("closes with the group of a repository what was shown in it, while that is there and works there, and nothing else (#3578)", async () => {
  const opens = fc.shuffledSubarray<Step>(["shop", "tree", "other", "forge", "forge-tree"].map((place) => ({ opens: place as Place })), { minLength: 2 });
  await fc.assert(fc.asyncProperty(fc.tuple(life(3), opens, life(3)).map((steps) => steps.flat()), nth, life(4), (steps, which, meanwhile) => inNew(async (here) => {
    for (const step of steps) await here.goesOn(step);
    const { workspaces, run } = await here.looks(), heads = workspaces.filter(({ repo }) => repo && !repo.linked), head = heads[which % heads.length];
    if (!head) return;
    const group = [...workspaces.filter(({ repo }) => repo?.linked && repo.id === head.repo!.id), head], shown = lives.spaces.filter(({ id }) => group.some((one) => one.id === id));
    // whoever presses has not heard of it
    for (const step of meanwhile) await here.goesOn(step);
    const before = lives.spaces, elsewhere = before.filter(({ mark, shells }) => (mark ? [mark.checkout] : shells.map(({ folder }) => folder)).map((folder) => factsOf(placeAt(folder)).repo).every((repo) => repo !== undefined && repo !== head.repo!.id));
    for (const { id } of group) if (!await here.close({ workspace: id, repo: head.repo!.id, run })) break;
    const gone = before.filter((space) => !lives.spaces.includes(space));
    expect(gone.filter((space) => !shown.includes(space) || elsewhere.includes(space))).toEqual([]);
    if (meanwhile.length === 0) expect(gone).toEqual(shown);
  })), { numRuns: 100, examples: [
    [[{ opens: "shop" }, "looks", { closes: 0 }, { anew: "empty" }, { opens: "forge" }, { opens: "tree" }], 0, []],
    [[{ opens: "shop" }, { opens: "tree" }], 0, [{ anew: "empty" }, { opens: "forge" }, { opens: "shop" }]],
    [[{ opens: "shop" }, { opens: "tree" }], 0, [{ goes: 1, to: "forge-tree" }]],
  ] });
});
