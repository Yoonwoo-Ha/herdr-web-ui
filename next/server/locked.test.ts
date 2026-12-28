import { expect, it } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Pane } from "../protocol/v1.ts";
import { LOCKED, UNREAD } from "./closing.ts";
import { createNext, type Host } from "./index.ts";
import { Locks } from "./locks.ts";
import type { Reading, Runtime } from "./runtime.ts";

const pane = (id: string, term: string, more: object = {}) => ({ kind: "pane", id, term, agent: null, status: "idle", folder: "/shop", given: null, titled: null, terminal: term, ...more });
const read = (...panes: ReturnType<typeof pane>[]) => ({
  version: "1", marks: new Map(), panes, tabs: panes.map(({ id }) => ({ kind: "tab", id: `${id}-tab`, name: null, shape: { pane: id }, alone: null })),
  workspaces: panes.map(({ id }) => ({ kind: "workspace", id: `${id}-space`, name: id, tabs: [`${id}-tab`], panes: [id], folder: "/shop" })),
}) as unknown as Reading;

/** A PC with these terminals, which can be started anew on the same folder. */
function pc(before?: () => string[]) {
  const folder = mkdtempSync(join(tmpdir(), "locked-")), done: object[] = [], now = { shows: read(pane("p1", "a"), pane("p2", "b")) };
  const start = () => createNext({ kind: "herdr", read: async () => now.shows, change: async (wanted: object) => { done.push(wanted); return null; } } as unknown as Runtime, folder, {
    usage: () => false, hidden: () => null, order: () => [], kept: [], run: () => undefined, access: () => "all", finish: () => undefined, muted: () => false, server: () => undefined, others: () => [], typed() {}, seen() {}, ...before && { locked: before },
  } as unknown as Host);
  let next = start();
  const post = async (path: string, body: object) => (await next.fetch(new Request(`http://pc/v1/${path}`, { method: "POST", body: JSON.stringify(body) })))!;
  return {
    folder, done, now, refuses: (look: Parameters<typeof next.refusesEnd>[0]) => next.refusesEnd(look), lock: async (id: string, on = true) => (await post("lock", { pane: id, on })).status,
    change: async (body: object) => (await (await post("layout", body)).json() as { error?: { message: string } }).error?.message,
    /** Those that the list tells to be locked. */
    async told(): Promise<string[]> {
      const reader = (await next.fetch(new Request("http://pc/v1/events")))!.body!.getReader();
      let text = "";
      while (!text.includes("\n\n")) text += new TextDecoder().decode((await reader.read()).value);
      await reader.cancel();
      return (JSON.parse(text.slice("data: ".length)) as { entities: Pane[] }).entities.filter(({ kind, locked }) => kind === "pane" && locked).map(({ id }) => id);
    },
    async again() { await next.stop(); next = start(); },
    async [Symbol.asyncDispose]() { await next.stop(); rmSync(folder, { recursive: true, force: true }); },
  };
}

it("ends no agent that is locked, whatever asks for it, until somebody lets go of it", async () => {
  await using here = pc();
  expect([await here.lock("p1"), await here.lock("nobody"), await here.told()]).toEqual([204, 404, ["p1"]]);
  for (const wanted of [{ do: "close", pane: "p1" }, { do: "close_tab", tab: "p1-tab" }, { do: "close_workspace", workspace: "p1-space" }, { do: "delete_worktree", workspace: "p1-space", folder: tmpdir() }]) expect([wanted.do, await here.change(wanted)]).toEqual([wanted.do, LOCKED]);
  expect(here.done).toEqual([]);
  expect(await here.change({ do: "close", pane: "p2" })).toBeUndefined();
  expect([await here.lock("p1", false), await here.told(), await here.change({ do: "close", pane: "p1" })]).toEqual([204, [], undefined]);
  expect(here.done).toEqual([{ do: "close", pane: "p2" }, { do: "close", pane: "p1" }]);
});

it("keeps a lock over a restart and wherever the terminal goes, and ends it with that", async () => {
  await using here = pc();
  await here.lock("p1");
  await here.again();
  expect(await here.told()).toEqual(["p1"]);
  // herdr gives it another id in another workspace, and its own one to a new terminal
  here.now.shows = read(pane("p1", "new"), pane("w2:p1", "a"));
  await here.again();
  expect([await here.told(), await here.change({ do: "close", pane: "w2:p1" }), await here.change({ do: "close", pane: "p1" })]).toEqual([["w2:p1"], LOCKED, undefined]);
});

it("loses no lock by a reading that names no terminal, or not all, and ends nothing that it does not know", async () => {
  await using here = pc();
  await here.lock("p1");
  const all = here.now.shows;
  // once it was started anew it does not know that pane by its name, and ends it neither
  for (const [some, why] of [[read(), LOCKED], [read(pane("p2", "b")), UNREAD]] as const) {
    here.now.shows = some;
    expect(await here.change({ do: "close", pane: "p1" })).toBe(why);
    await here.again();
    expect([await here.told(), await here.change({ do: "close_tab", tab: "p1-tab" })]).toEqual([[], UNREAD]);
  }
  here.now.shows = all;
  expect([await here.change({ do: "close", pane: "p1" }), await here.told(), here.done]).toEqual([LOCKED, ["p1"], []]);
});

it("keeps what another server on the same folder locks", async () => {
  await using here = pc();
  const other = new Locks(join(here.folder, "next-locks"));
  await here.told();
  other.reads([{ id: "p2", term: "b" }]);
  other.set({ id: "p2" }, true);
  expect([await here.lock("p1"), await here.told()]).toEqual([204, ["p1", "p2"]]);
  other.reads([{ id: "p1", term: "a" }]);
  expect(other.has({ id: "p1" })).toBe(true);
  other.set({ id: "p2" }, false);
  expect(await here.change({ do: "close", pane: "p2" })).toBeUndefined();
});

it("does not lock another terminal that got the number of one before it, as herdr-core counts them anew", async () => {
  await using here = pc();
  here.now.shows = read(pane("t1", "t1", { made: 1 }), pane("t2", "t2", { made: 2 }));
  await here.lock("t1");
  await here.again();
  expect(await here.told()).toEqual(["t1"]);
  here.now.shows = read(pane("t1", "t1", { made: 9 }));
  await here.again();
  expect([await here.told(), await here.change({ do: "close", pane: "t1" })]).toEqual([[], undefined]);
});

it("takes over once what today's Ovis had locked, by the ids that has", async () => {
  const before = ["w1:p1", "gone"];
  await using here = pc(() => before);
  here.now.shows = read(pane("p1", "a", { own: "w1:p1" }), pane("p2", "b"));
  expect(await here.told()).toEqual(["p1"]);
  await here.lock("p1", false);
  await here.again();
  expect(await here.told()).toEqual([]);
});

it("ends nothing while nobody knows which agents are locked", async () => {
  await using here = pc(() => ["p1"]);
  const folder = join(here.folder, "next-locks");
  // no folder stands there, but something that cannot be read as one
  rmSync(folder, { recursive: true, force: true });
  writeFileSync(folder, "");
  await here.again();
  expect([await here.told(), await here.lock("p2")]).toEqual([[], 500]);
  expect([await here.change({ do: "close", pane: "p2" }), here.done]).toEqual([expect.stringContaining(folder), []]);
  rmSync(folder);
  await here.again();
  expect([await here.told(), await here.change({ do: "close", pane: "p2" })]).toEqual([["p1"], undefined]);
});

it("ends none that today's Ovis had locked before a first reading has told its terminal", async () => {
  await using here = pc(() => ["p1"]);
  const all = here.now.shows;
  here.now.shows = read();
  await here.again();
  expect(await here.change({ do: "close", pane: "p1" })).toBe(LOCKED);
  expect(await here.change({ do: "close_tab", tab: "p1-tab" })).toBe(UNREAD);
  here.now.shows = all;
  expect([await here.change({ do: "close_tab", tab: "p1-tab" }), await here.told(), here.done]).toEqual([LOCKED, ["p1"], []]);
});

it("ends no tab and no workspace out of which a locked agent is missing just now, and both once it is gone", async () => {
  await using here = pc();
  const both = (...panes: ReturnType<typeof pane>[]) => ({ ...read(...panes), tabs: [{ kind: "tab", id: "t", name: null, shape: panes.length > 1 ? { split: "right", share: 0.5, first: { pane: "p1" }, second: { pane: "p2" } } : { pane: "p2" }, alone: null }], workspaces: [{ kind: "workspace", id: "w", name: "w", tabs: ["t"], panes: panes.map(({ id }) => id), folder: tmpdir() }] }) as unknown as Reading;
  here.now.shows = both(pane("p1", "a"), pane("p2", "b"));
  await here.told();
  await here.lock("p1");
  here.now.shows = both(pane("p2", "b"));
  for (const wanted of [{ do: "close_tab", tab: "t" }, { do: "close_workspace", workspace: "w" }, { do: "delete_worktree", workspace: "w", folder: tmpdir() }]) expect([wanted.do, await here.change(wanted)]).toEqual([wanted.do, UNREAD]);
  const { now } = Date;
  Date.now = () => now() + 61_000;
  try { expect([await here.change({ do: "close_tab", tab: "t" }), here.done]).toEqual([undefined, [{ do: "close_tab", tab: "t" }]]); } finally { Date.now = now; }
});

it("ends nothing either where the locks cannot be read any more", async () => {
  await using here = pc();
  const folder = join(here.folder, "next-locks");
  await here.lock("p1");
  rmSync(folder, { recursive: true });
  writeFileSync(folder, "");
  expect([await here.change({ do: "close", pane: "p2" }), await here.told(), here.done]).toEqual([expect.stringContaining(folder), ["p1"], []]);
});

it("does not lock whoever gets the id of one that today's Ovis had locked and that is gone", async () => {
  await using here = pc(() => ["p9"]);
  await here.told();
  const { now } = Date;
  Date.now = () => now() + 61_000;
  try {
    await here.change({ do: "name", pane: "p1", name: "x" });
    here.now.shows = read(pane("p9", "new"));
    expect([await here.change({ do: "close", pane: "p9" })]).toEqual([undefined]);
  } finally { Date.now = now; }
});

it("locks the terminal that stands in a pane now, and not the one that the list still had there", async () => {
  await using here = pc();
  await here.told();
  // the runtime was started anew since
  here.now.shows = read(pane("p1", "new"), pane("p2", "b"));
  expect([await here.lock("p1"), await here.told(), await here.change({ do: "close", pane: "p1" })]).toEqual([204, ["p1"], LOCKED]);
});

it("ends none that another server on the same folder locked a moment ago", async () => {
  await using here = pc();
  await here.told();
  const other = new Locks(join(here.folder, "next-locks"));
  other.reads([{ id: "p1", term: "a" }]);
  other.set({ id: "p1" }, true);
  expect([await here.change({ do: "close", pane: "p1", resting: true }), await here.change({ do: "close_tab", tab: "p1-tab" }), here.done]).toEqual([LOCKED, LOCKED, []]);
});

it("ends no tab and no workspace while one that today's Ovis had locked has not shown up yet", async () => {
  await using here = pc(() => ["p1"]);
  const all = here.now.shows;
  here.now.shows = read(pane("p2", "b"));
  await here.again();
  expect([await here.change({ do: "close_workspace", workspace: "p2-space" }), await here.change({ do: "close", pane: "p2" }), here.done]).toEqual([UNREAD, undefined, [{ do: "close", pane: "p2" }]]);
  here.now.shows = all;
  expect([await here.change({ do: "close_workspace", workspace: "p1-space" }), await here.told(), await here.change({ do: "close_workspace", workspace: "p2-space" })]).toEqual([LOCKED, ["p1"], undefined]);
});

it("gives up a lock of today's Ovis whose agent is gone for good, and asks for none again", async () => {
  let asked = 0;
  await using here = pc(() => { asked += 1; return ["p9"]; });
  await here.told();
  expect(await here.change({ do: "close_tab", tab: "p1-tab" })).toBe(UNREAD);
  const { now } = Date;
  Date.now = () => now() + 61_000;
  try { expect(await here.change({ do: "close_tab", tab: "p1-tab" })).toBeUndefined(); } finally { Date.now = now; }
  await here.again();
  here.now.shows = read(pane("p9", "new"));
  expect([await here.change({ do: "close_tab", tab: "p9-tab" }), await here.told(), asked]).toEqual([undefined, [], 1]);
});

it("goes on after a restart with what it had not yet taken over of today's Ovis", async () => {
  await using here = pc(() => ["p1", "p3"]);
  // the runtime leaves p3 out, and Ovis is started anew before it is there
  expect(await here.told()).toEqual(["p1"]);
  await here.again();
  const all = here.now.shows;
  here.now.shows = read(pane("p1", "a"), pane("p2", "b"), pane("p3", "c"));
  expect([await here.change({ do: "close", pane: "p3" }), await here.told()]).toEqual([LOCKED, ["p1", "p3"]]);
  here.now.shows = all;
});

it("knows after a restart where one stood that is locked and missing, and only there", async () => {
  await using here = pc();
  await here.told();
  await here.lock("p1");
  await here.again();
  here.now.shows = { ...read(pane("p2", "b")), tabs: [{ kind: "tab", id: "p1-tab", name: null, shape: { pane: "p2" }, alone: null }, { kind: "tab", id: "t", name: null, shape: { pane: "p2" }, alone: null }] } as unknown as Reading;
  expect([await here.change({ do: "close_tab", tab: "p1-tab" }), await here.change({ do: "close_tab", tab: "t" })]).toEqual([UNREAD, undefined]);
});

it("keeps the others where a new lock makes the folder again that somebody deleted", async () => {
  await using here = pc();
  await here.lock("p1");
  rmSync(join(here.folder, "next-locks"), { recursive: true });
  expect([await here.lock("p2"), await here.told(), await here.change({ do: "close", pane: "p1" })]).toEqual([204, ["p1", "p2"], LOCKED]);
});

/** What a server that starts now would know of where a locked terminal stood that is missing. */
const placesIn = (folder: string, name: string): unknown => JSON.parse(readFileSync(join(folder, name), "utf8"));
const later = (act: () => void): void => { const { now } = Date; Date.now = () => now() + 61_000; try { act(); } finally { Date.now = now; } };

it("writes down where a locked agent stands now, also where that is shorter than before, and nowhere once it is over", async () => {
  await using here = pc();
  const folder = join(here.folder, "next-locks"), locks = new Locks(folder), a = [{ id: "p1", term: "a" }], b = { id: "p2", term: "b" };
  locks.reads([...a, b], () => ["t-with-a-long-name", "w-with-a-long-name"]);
  locks.set({ id: "p1" }, true);
  locks.reads([...a, b], () => ["t", "w"]);
  expect(placesIn(folder, "a")).toEqual(["t", "w"]);
  // its tab and workspace may be another's by the next start
  locks.reads([b], () => ["t", "w"]);
  expect(locks.misses("w")).toBe(true);
  later(() => locks.reads([b], () => ["t", "w"]));
  expect([placesIn(folder, "a"), locks.misses("w")]).toEqual([[], false]);
  // it holds, should that come back after all
  locks.reads([...a, b], () => ["t2", "w"]);
  expect([locks.has({ id: "p1" }), placesIn(folder, "a")]).toEqual([true, ["t2", "w"]]);
});

it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("says so where a lock of today's Ovis cannot be dropped, and closes tabs all the same after a minute", async () => {
  await using here = pc();
  const folder = join(here.folder, "locks of its own"), locks = new Locks(folder, () => ["p1", "p9"]), all = [{ id: "p1", term: "a" }, { id: "p2", term: "b" }];
  chmodSync(folder, 0o500);
  try {
    locks.reads(all, () => ["t", "w"]);
    expect([locks.has({ id: "p1" }), locks.misses("w")]).toEqual([true, true]);
    expect(() => locks.set({ id: "p1" }, false)).toThrow();
    expect(locks.has({ id: "p1" })).toBe(true);
    later(() => locks.reads(all, () => ["t", "w"]));
    expect(locks.misses("w")).toBe(false);
  } finally { chmodSync(folder, 0o700); }
});

it("lets go of an agent of today's Ovis that is not written down anew yet", async () => {
  await using here = pc();
  const folder = join(here.folder, "next-locks"), locks = new Locks(folder, () => []);
  locks.reads([{ id: "p1", term: "a" }]);
  // it goes by its earlier name still
  writeFileSync(join(folder, "before p1"), "");
  expect(locks.none).toBe(false);
  locks.set({ id: "p1" }, false);
  expect([locks.has({ id: "p1" }), locks.none]).toEqual([false, true]);
});

it("lets go of an agent whose lock somebody deleted with all others", async () => {
  await using here = pc();
  await here.lock("p1");
  rmSync(join(here.folder, "next-locks"), { recursive: true });
  // it holds until somebody lets go of it
  expect([await here.change({ do: "close", pane: "p1" }), await here.lock("p1", false), await here.told(), await here.change({ do: "close", pane: "p1" })]).toEqual([LOCKED, 204, [], undefined]);
});

it("does not lock anew what was let go of at another server that took it over first", async () => {
  await using here = pc(() => ["p1"]);
  // this server has read nothing yet
  const other = new Locks(join(here.folder, "next-locks"), () => ["p1"]);
  other.reads([{ id: "p1", term: "a" }, { id: "p2", term: "b" }]);
  expect(other.has({ id: "p1" })).toBe(true);
  other.set({ id: "p1" }, false);
  expect([await here.change({ do: "close", pane: "p1" }), await here.told()]).toEqual([undefined, []]);
});

it("ends no locked agent for the earlier screens and the SDK, which have it by the runtime's own id", async () => {
  await using here = pc();
  here.now.shows = read(pane("p1", "a", { own: "w9:p9" }), pane("p2", "b"));
  const why = (panes: string[], places: string[] = []) => here.refuses(async () => ({ panes, places }));
  expect(await why(["w9:p9"])).toBeNull();
  await here.lock("p1");
  expect([await why(["w9:p9"]), await why(["p2", "w9:p9"], ["w"]), await why(["p2"]), await why(["nobody"]), await why([])]).toEqual([LOCKED, LOCKED, null, UNREAD, null]);
});

it("keeps all that many servers lock in the same moment", async () => {
  await using here = pc();
  const folder = join(here.folder, "next-locks"), many = Array.from({ length: 6 }, (_, at) => `p${at}`), run = (id: string) => Bun.spawn([process.execPath, "-e", `const { Locks } = await import(${JSON.stringify(join(import.meta.dirname, "locks.ts"))}); const locks = new Locks(${JSON.stringify(folder)}); locks.reads([{ id: "${id}", term: "${id}" }]); for (let n = 0; n < 40; n++) { locks.set({ id: "${id}" }, n % 2 > 0); }`]);
  expect(await Promise.all(many.map((id) => run(id).exited))).toEqual(many.map(() => 0));
  const locks = new Locks(folder);
  locks.reads(many.map((id) => ({ id, term: id })));
  expect(many.filter((id) => locks.has({ id }))).toEqual(many);
});
