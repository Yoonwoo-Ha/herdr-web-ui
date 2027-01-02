import { afterAll, beforeAll, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fc } from "../protocol/property.test-helpers.ts";
import type { Change, Workspace } from "../wire/v1.ts";
import { arrange } from "./core.ts";
import { changeCore, type Seen } from "./core-change.ts";
import { Homes } from "./runtime.ts";
import { WorksAt } from "./works-at.ts";

/** Folders in and out of repositories: which one each is in, and its checkout there. The first has all the others in it, as a home folder. */
const PLACES = {
  ".": null, daily: null, "daily/notes": null, horcrux: ["horcrux", "horcrux"], "horcrux/src": ["horcrux", "horcrux"],
  "horcrux/vendor": ["vendor", "horcrux/vendor"], tree: ["horcrux", "tree"], other: ["other", "other"],
} as const;
type Place = keyof typeof PLACES;
const ALL = Object.keys(PLACES) as Place[];

let root: string;
const at = (place: Place): string => join(root, place);
beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "works-at-")));
  const git = (place: Place, ...args: string[]): void => {
    const { exitCode, stderr } = Bun.spawnSync(["git", "-C", at(place), "-c", "user.name=t", "-c", "user.email=t@t", ...args]);
    if (exitCode !== 0) throw new Error(String(stderr));
  };
  for (const place of ["daily/notes", "horcrux/src", "horcrux/vendor", "other"] as const) mkdirSync(at(place), { recursive: true });
  for (const place of ["horcrux", "horcrux/vendor", "other"] as const) { git(place, "init", "-q"); git(place, "commit", "-q", "--allow-empty", "-m", "one"); }
  git("horcrux", "worktree", "add", "-q", at("tree"));
  symlinkSync(at("daily"), join(root, "link"), "junction");
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** Where somebody works who began in one place and is in another now: null where that is still about the same. */
function went(began: Place, now: Place): Place | null {
  const [own, other] = [PLACES[began], PLACES[now]], isBelow = began === "." || `${now}/`.startsWith(`${began}/`);
  return now === began || (own && own[0] === other?.[0]) || (isBelow && (own || !other)) ? null : other ? other[1] : now;
}

/** herdr-core, as far as a change asks it, with one workspace. Its terminals begin where they are started, for good, and go anywhere. */
function desk() {
  type Terminal = { address: string; state: string; cwd: string; labels: Record<string, string>; records: object; foreground: { cwd: string } };
  let terminals: Terminal[] = [], made = 0;
  const places = new Homes(), works = new WorksAt(), document = { version: 1, value: { schema: 1, workspaces: [] } };
  const label = (labels: Record<string, string>, more: Record<string, string>) => Object.fromEntries(Object.entries({ ...labels, ...more }).filter(([, value]) => value !== ""));
  const look = async (): Promise<Seen> => {
    const seen = { ...arrange(terminals as Parameters<typeof arrange>[0], null, [], undefined, places), terminals: structuredClone(terminals), byApp: false, document };
    return { ...seen, workspaces: await works.of(seen.workspaces, seen.panes, seen.unnamed) };
  };
  const ask = async (method: string, params: object): Promise<unknown> => {
    const { terminal, labels = {}, cwd = "" } = params as { terminal?: string; labels?: Record<string, string>; cwd?: string }, one = terminals.find(({ address }) => address === terminal);
    if (method === "terminal.run") { terminals.push({ address: `t${++made}`, state: "live", cwd, labels: label({}, labels), records: {}, foreground: { cwd } }); return { address: `t${made}` }; }
    if (method === "terminal.label") one!.labels = label(one!.labels, labels);
    else if (method === "terminal.kill") terminals = terminals.filter((other) => other !== one);
    else if (method !== "terminal.rm") throw new Error(method);
    return {};
  };
  return {
    change: (change: Change) => changeCore(ask, look, async () => ({}), change),
    goes: (terminal: string, folder: string): void => { terminals.find(({ address }) => address === terminal)!.foreground.cwd = folder; },
    shown: async (): Promise<Workspace> => { const { workspaces: [workspace, ...others] } = await look(); expect(others).toEqual([]); return workspace!; },
  };
}

type Step = { goes: number; to: Place } | { allGo: Place } | { tab: true } | { closes: number } | { renames: string };
const place = fc.constantFrom(...ALL), nth = fc.nat({ max: 4 });
const steps = fc.array(fc.oneof<fc.WeightedArbitrary<Step>[]>(
  { weight: 4, arbitrary: fc.record({ goes: nth, to: place }) }, { weight: 2, arbitrary: fc.record({ allGo: place }) }, { weight: 3, arbitrary: fc.constant({ tab: true as const }) },
  { weight: 2, arbitrary: fc.record({ closes: nth }) }, { weight: 1, arbitrary: fc.record({ renames: fc.constantFrom("My own", "daily", "horcrux") }) },
), { maxLength: 10 });

it("calls a workspace on herdr-core that nobody renamed as the project all its terminals have gone to, opens its next tab there, and keeps a name that somebody gave (#9025)", async () => {
  await fc.assert(fc.asyncProperty(place, steps, async (began, steps) => {
    const { change, goes, shown } = desk();
    const first = (await change({ do: "new_workspace", folder: at(began) }))!, { id: workspace } = await shown();
    let home = began, terminals = [{ id: first, began, now: began }], given: string | null = null;
    const works = (): Place => {
      const all = terminals.map(({ now }) => went(home, now));
      // somebody who is further down than the others is with them
      return all.includes(null) ? home : all.find((to) => all.every((other) => other === to || went(to!, other!) === null)) ?? home;
    };
    for (const step of steps) {
      if ("goes" in step) { const one = terminals[step.goes % terminals.length]!; one.now = step.to; goes(one.id, at(step.to)); }
      if ("allGo" in step) for (const one of terminals) { one.now = step.allGo; goes(one.id, at(step.allGo)); }
      if ("tab" in step) { const now = works(); terminals.push({ id: (await change({ do: "new_tab", workspace }))!, began: now, now }); }
      if ("closes" in step && terminals.length > 1) { const { id } = terminals[step.closes % terminals.length]!; await change({ do: "close", pane: id }); terminals = terminals.filter((one) => one.id !== id); }
      if ("renames" in step) { given = step.renames; await change({ do: "name_workspace", workspace, name: given }); }
      // it is at home where its first terminal began, for as long as one of them did
      if (!terminals.some(({ began }) => began === home)) home = terminals[0]!.began;
      expect(await shown()).toMatchObject({ id: workspace, folder: at(works()), name: given ?? basename(at(works())) });
    }
  }), { numRuns: 150, examples: [
    // opened in one folder, and all the work is in another one
    ["daily", [{ goes: 0, to: "horcrux" }]],
    ["daily", [{ goes: 0, to: "horcrux" }, { tab: true }, { closes: 0 }, { allGo: "other" }]],
    // one of two is not all of them
    ["daily", [{ tab: true }, { goes: 1, to: "horcrux" }, { closes: 0 }]],
    // one goes on to a folder below the other one's, and to a project of its own
    ["other", [{ tab: true }, { allGo: "daily" }, { goes: 0, to: "daily/notes" }, { goes: 1, to: "horcrux" }]],
    // the home folder has every project in it
    [".", [{ goes: 0, to: "horcrux/src" }, { goes: 0, to: "daily" }]],
    // about the same as before
    ["horcrux", [{ goes: 0, to: "horcrux/src" }, { goes: 0, to: "horcrux/vendor" }, { goes: 0, to: "tree" }]],
    // back to the name of the folder it was opened in, by hand
    ["daily", [{ goes: 0, to: "horcrux" }, { renames: "daily" }, { tab: true }, { closes: 0 }, { allGo: "other" }]],
  ] });
}, 60_000);

/** One terminal that began in a folder and is in another now. */
const alone = (began: string, now: string, labels: Record<string, string> = {}, works = new WorksAt()): Promise<Workspace> => {
  const seen = arrange([{ address: "t1", state: "live", cwd: began, labels: { "herdr.space": "a", "herdr.tab": "1", ...labels }, records: {}, foreground: { cwd: now } }], null, []);
  return works.of(seen.workspaces, seen.panes, seen.unnamed).then(([workspace]) => workspace!);
};

it("leaves a workspace where it was behind a link, in a folder that is gone, and on the checkout it was opened on (#9025)", async () => {
  expect(await alone(join(root, "link"), at("daily"))).toMatchObject({ folder: join(root, "link"), name: "link" });
  expect(await alone(at("daily"), join(root, "gone"), { "ovis.workspace": "daily" })).toMatchObject({ folder: at("daily"), name: "daily" });
  const tree = JSON.stringify({ repo_key: join(at("horcrux"), ".git"), checkout_path: at("tree"), is_linked_worktree: true });
  expect(await alone(at("tree"), at("other"), { "ovis.workspace": "tree", "ovis.worktree": tree })).toMatchObject({ folder: at("tree"), name: "tree" });
  // a name from before anybody's was marked: only one that is no folder's was surely given
  expect(await alone(at("daily"), at("horcrux"), { "ovis.workspace": "Diary" })).toMatchObject({ folder: at("horcrux"), name: "Diary" });
});

it("does not hold up the list for a disk that does not answer, nor asks it again meanwhile (#9025)", async () => {
  const asked: PromiseWithResolvers<string | null>[] = [], works = new WorksAt(() => { const one = Promise.withResolvers<string | null>(); asked.push(one); return one.promise; });
  const look = (): Promise<Workspace> => alone(at("daily"), at("horcrux"), { "ovis.workspace": "daily" }, works);
  const began = Date.now();
  for (let i = 0; i < 3; i++) expect(await look()).toMatchObject({ folder: at("daily"), name: "daily" });
  expect([Date.now() - began < 5_000, asked.length]).toEqual([true, 1]);
  asked[0]!.resolve(at("horcrux"));
  await Bun.sleep(0);
  expect(await Promise.race([look(), Bun.sleep(100).then(() => asked[1]!.resolve(at("horcrux"))).then(look)])).toMatchObject({ folder: at("horcrux"), name: "horcrux" });
  for (const one of asked) one.resolve(at("horcrux"));
});

it("asks once for all that look at the same time, and takes no answer about a folder that the terminals have left since (#9025)", async () => {
  const asked: { to: string; answer: PromiseWithResolvers<string | null> }[] = [];
  const works = new WorksAt((_, to) => { const answer = Promise.withResolvers<string | null>(); asked.push({ to, answer }); return answer.promise; }), look = (now: Place) => alone(at("daily"), at(now), { "ovis.workspace": "daily" }, works);
  const both = [look("horcrux"), look("horcrux")];
  await Bun.sleep(0);
  expect(asked.map(({ to }) => to)).toEqual([at("horcrux")]);
  const next = look("other"), back = look("daily");
  asked[0]!.answer.resolve(at("horcrux"));
  expect((await Promise.all([...both, back])).map(({ name }) => name)).toEqual(["daily", "daily", "daily"]);
  for (const end = Date.now() + 400; asked.length < 2 && Date.now() < end;) await Bun.sleep(1);
  expect(asked.map(({ to }) => to)).toEqual([at("horcrux"), at("other")]);
  // it is where it began by now
  asked[1]!.answer.resolve(at("other"));
  expect((await next).name).toBe("daily");
  const now = look("other");
  await Bun.sleep(0);
  asked[2]!.answer.resolve(at("other"));
  expect((await now).name).toBe("other");
});
