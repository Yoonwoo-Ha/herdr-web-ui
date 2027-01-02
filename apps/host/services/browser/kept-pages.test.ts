import { describe, expect, it, spyOn } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withTempDir } from "../../../../packages/protocol/fs-test-helpers.ts";
import { PERSON_HOLD_MS } from "../../../../packages/protocol/browser-control.ts";
import { MAX_PANELS_PER_PC } from "../../../../packages/protocol/browser-panel.ts";
import type { HerdrPane, SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { writeStateDocument } from "../../platform/state-document.ts";
import { BrowserControls } from "./browser-control.ts";
import { BrowserPanels } from "./browser-panels.ts";
import { type ControlledPage, IsFile, NotStarted, type OpenPage, type PageEvents } from "./controlled-page.ts";
import { BROWSER_PAGES_FILE, type KeptPage, KeptPages } from "./kept-pages.ts";
import { nextPages } from "./next-pages.ts";
import { KEEPS } from "./page-turns.ts";
import type { PageNote } from "./page-notes.ts";
import { fakePage } from "./page-wire.test-helpers.ts";
import { conversation, pane, pc, roster, talks } from "./roster.test-helpers.ts";

const PANE = "w1:p1", OTHER = "w1:p2", SITE = "https://example.com/start", LATER = "https://example.com/step-2";
const PANES: HerdrPane[] = [{ ...pane(PANE, "w1:t1", "term-a"), ...talks("talk-1") }, { ...pane(OTHER, "w1:t2", "term-b"), ...talks("talk-2") }];
const turns = async (): Promise<void> => { for (let turn = 0; turn < 50; turn++) await Promise.resolve(); };
const file = (dir: string): string => join(dir, BROWSER_PAGES_FILE);
const kept = (dir: string): KeptPage[] => existsSync(file(dir)) ? (JSON.parse(readFileSync(file(dir), "utf8")) as { pages: KeptPage[] }).pages : [];

/** A server on the state folder `dir`: the second one there is that after a restart. */
function server(dir: string, { panes = PANES as HerdrPane[] | null, lifetime = "life-1", opens, reads, now, reading, fresh, going, loading }: { /** before a page that is waited for is there */ loading?: () => Promise<void>; /** before a page comes to an address */ going?: () => Promise<void>; now?: () => number; /** before each look at the roster as it is now, and what that is where the kept one is behind */ reading?: () => Promise<void>; fresh?: SessionSnapshot; panes?: HerdrPane[] | null; lifetime?: string; opens?: () => Promise<void>; /** the roster as it is read now, while none is kept */ reads?: SessionSnapshot } = {}) {
  let machines = [pc(panes, lifetime)], keys = 0;
  const opened: { url: string; fresh: boolean; closed: boolean; events: PageEvents; saves(): void }[] = [], told: unknown[] = [];
  const openPage: OpenPage = async (events, options) => {
    const one = { url: "", fresh: options?.fresh === true, closed: false, events, saves: () => { note = { id: "2", kind: "saved", name: "a.bin" }; events.onChange?.(); } };
    let note: PageNote | undefined;
    opened.push(one);
    await opens?.();
    const goes = async (to: Parameters<ControlledPage["go"]>[0]): Promise<void> => { await going?.(); if (typeof to === "object") one.url = to.url; events.onChange?.(); };
    return fakePage("", () => undefined, { url: () => one.url, go: goes, navigate: async (url, signal) => { await Promise.race([loading?.(), ...signal ? [new Promise((_, reject) => { signal.addEventListener("abort", () => { reject(new Error("stopped")); }); })] : []]); if (!signal?.aborted) await goes({ url }); }, close: () => { one.closed = true; }, note: () => note, tells: (given) => { note = { id: "1", ...given }; }, reads: () => { note = undefined; } });
  };
  const panels = new BrowserPanels({ stateDir: dir, machines: () => machines });
  const controls = new BrowserControls({ stateDir: dir, panels, machines: () => machines, openPage, now, conversation, localSnapshot: async () => { await reading?.(); return fresh ?? machines[0]!.snapshot ?? reads ?? roster([]); }, newKey: () => `key-${++keys}-secret`, comesMs: 0 });
  const pages = nextPages(controls);
  return {
    panels, controls, pages, opened, told,
    /** Somebody looks at the pages beside these panes, and nobody at any other. */
    looks: async (...panes: string[]): Promise<void> => { pages.shows!(() => new Map(panes.map((pane) => [pane, (why) => { told.push(why); }]))); await turns(); },
    roster: async (panes: HerdrPane[] | null, lifetime = "life-1"): Promise<void> => { machines = [pc(panes, lifetime)]; panels.observe(machines); controls.observe(); await turns(); },
    goes: async (url: string): Promise<void> => { await controls.beside(PANE)!.page!.navigate(url); },
    opens: async (url = SITE): Promise<string> => (await panels.open({ machineId: "local", paneId: PANE, url, agentPane: PANE })).id,
    stop: (): void => { panels.stop(); controls.stop(); },
  };
}
type Server = ReturnType<typeof server>;
const code = (run: Promise<unknown>): Promise<unknown> => run.then(() => "done", (error: { code?: string }) => error.code);

/** Whose the page was as the server stopped, and what it is to whoever looks after that. */
const WAYS: Record<string, { does: (one: Server, panel: string) => Promise<unknown>; taken: boolean }> = {
  "an agent drove": { taken: false, does: (one, panel) => one.controls.start(panel, PANE) },
  "an agent was done with": { taken: false, does: async (one, panel) => { const { key } = await one.controls.start(panel, PANE); one.controls.endByAgent(panel, key); } },
  "a person took": { taken: true, does: async (one, panel) => { await one.controls.start(panel, PANE); one.controls.take(panel); } },
  "an agent handed over": { taken: true, does: async (one, panel) => { const { key } = await one.controls.start(panel, PANE); await one.controls.handOver(panel, key, "Sign in"); } },
};

describe("after a restart", () => {
  for (const url of [SITE, "http://localhost:5173/"]) for (const [name, { does, taken }] of Object.entries(WAYS)) it(`a page that ${name}, at ${url}, is opened where it was last once somebody looks, and says so`, () => withTempDir("ovis-kept-", async (dir) => {
    const before = server(dir), id = await before.opens(url);
    await does(before, id);
    await before.goes(LATER);
    before.stop();

    const after = server(dir);
    await after.roster(PANES);
    await after.looks(OTHER);
    // no browser for what nobody sees
    expect([after.opened, after.pages.of(PANE)]).toEqual([[], null]);
    // two windows, and the roster is read again meanwhile
    await Promise.all([after.looks(PANE), after.looks(PANE, OTHER), after.roster(PANES)]);
    expect(after.opened.map(({ url }) => url)).toEqual([LATER]);
    expect(after.pages.of(PANE)).toMatchObject({ id, page: { url: LATER, taken, driven: false, note: { kind: "reopened" } } });
    expect([after.pages.tabs!(PANE).length, after.told]).toEqual([1, []]);
    after.stop();
  }));

  it("a page that a person opened themselves is theirs again, though no panel names it", () => withTempDir("ovis-kept-", async (dir) => {
    const before = server(dir);
    await before.controls.openBeside(PANE, SITE);
    await before.goes(LATER);
    before.stop();
    const after = server(dir);
    await after.looks(PANE);
    expect(after.panels.list()).toEqual([]);
    expect(after.pages.of(PANE)?.page).toMatchObject({ url: LATER, taken: true });
    await after.pages.does(PANE, { type: "give" }, after);
    await turns();
    expect(after.panels.list()).toMatchObject([{ url: LATER }]);
    after.stop();
  }));

  it("all of several are there, with the one in front that was", () => withTempDir("ovis-kept-", async (dir) => {
    const before = server(dir);
    await before.controls.openBeside(PANE, SITE);
    await before.controls.openBeside(PANE, LATER, null, true);
    before.controls.choose(PANE, before.pages.tabs!(PANE)[0]!.id);
    const tabs = before.pages.tabs!(PANE);
    before.stop();
    const after = server(dir);
    await after.looks(PANE);
    expect(after.pages.tabs!(PANE)).toEqual(tabs);
    after.stop();
  }));

  it("one that somebody had only looked at is behind what its agent hands over before anybody looks again", () => withTempDir("ovis-kept-", async (dir) => {
    const before = server(dir), first = await before.opens(), second = await before.opens(LATER);
    for (const id of [first, second]) await before.controls.start(id, PANE);
    before.controls.choose(PANE, first);
    before.stop();
    const after = server(dir), { key } = await after.controls.start(second, PANE);
    await after.controls.handOver(second, key, "Sign in");
    await after.looks(PANE);
    expect([after.opened.length, after.pages.of(PANE)?.id]).toEqual([2, second]);
    after.stop();
  }));

  it("is opened as the roster comes where somebody looked before that, and outlives a second restart that nobody saw", () => withTempDir("ovis-kept-", async (dir) => {
    const before = server(dir);
    await before.controls.start(await before.opens(), PANE);
    before.stop();
    const unseen = server(dir);
    await unseen.roster(PANES);
    unseen.stop();
    const after = server(dir, { panes: null });
    await after.looks(PANE);
    expect(after.opened).toHaveLength(0);
    await after.roster(PANES);
    expect(after.opened.map(({ url }) => url)).toEqual([SITE]);
    after.stop();
  }));
});

describe("a page that a person had", () => {
  for (const name of ["a person took", "an agent handed over"]) it(`is kept from every agent before anybody looks and after (${name})`, () => withTempDir("ovis-kept-", async (dir) => {
    const before = server(dir), id = await before.opens();
    await WAYS[name]!.does(before, id);
    await before.goes(LATER);
    before.stop();
    const after = server(dir);
    const refuses = async (): Promise<void> => {
      for (const pane of [PANE, OTHER]) for (const how of [{}, { fresh: true }]) expect(await code(after.controls.start(id, pane, how))).toBe("browser_control_paused");
      // what the route asks before an agent closes the panel
      expect(after.controls.heldByPerson(id)).toBe(true);
      expect(await code(after.controls.act(id, "key-1-secret", { kind: "read" }))).toBe("browser_control_ended");
      expect(JSON.stringify(await after.controls.state(id, undefined, undefined, true))).not.toContain("step-2");
      // nor does it make room for another one
      expect(after.controls.unusedFor(id)).toBe(0);
    };
    await refuses();
    expect(after.opened).toHaveLength(0);
    await after.looks(PANE);
    await refuses();
    // once they give it back, the conversation goes on that had it, and no other
    after.controls.handBack(id);
    await after.controls.start(id, PANE);
    expect([after.opened.length, after.opened[0]!.closed]).toEqual([1, false]);
    after.stop();
  }));

  it("is not handed to another conversation as they give it back", () => withTempDir("ovis-kept-", async (dir) => {
    const before = server(dir), id = await before.opens();
    await WAYS["a person took"]!.does(before, id);
    await before.goes(LATER);
    before.stop();
    const after = server(dir);
    await after.looks(PANE);
    after.controls.handBack(id);
    await after.controls.start(id, OTHER);
    expect(after.opened.map(({ url, closed }) => [url, closed])).toEqual([[LATER, true], [SITE, false]]);
    after.stop();
  }));

  it("stays theirs where the browser does not start, and is tried again once they look anew", () => withTempDir("ovis-kept-", async (dir) => {
    const before = server(dir), id = await before.opens();
    await WAYS["a person took"]!.does(before, id);
    before.stop();
    const warned = spyOn(console, "warn").mockImplementation(() => undefined);
    let works = false;
    const after = server(dir, { opens: async () => { if (!works) throw new NotStarted("Chrome", "no"); } });
    await after.looks(PANE);
    await after.looks(PANE);
    await after.roster(PANES);
    warned.mockRestore();
    expect([after.opened.length, after.told]).toEqual([1, [{ type: "failed", why: "browser", name: "Chrome" }]]);
    expect(await code(after.controls.start(id, PANE))).toBe("browser_control_paused");
    expect(kept(dir)).toMatchObject([{ id, taken: true }]);
    works = true;
    await after.looks();
    await after.looks(PANE);
    expect(after.pages.of(PANE)?.page.taken).toBe(true);
    after.stop();
  }));

  for (const looks of [false, true]) it(`is theirs for as long as they only used it, across a restart too, and its agent waits for that (${looks ? "somebody looks" : "nobody looks"})`, () => withTempDir("ovis-kept-", async (dir) => {
    let clock = 1_000_000;
    const now = (): number => clock, before = server(dir, { now }), id = await before.opens();
    await before.controls.start(id, PANE);
    before.controls.uses(id, KEEPS.deed);
    before.stop();
    clock += PERSON_HOLD_MS - 50;
    const after = server(dir, { now });
    if (looks) await after.looks(PANE);
    const said: unknown[] = [], starts = code(after.controls.start(id, PANE)).then((code) => { said.push(code); });
    await turns();
    expect([after.controls.heldByPerson(id), said, after.opened.length]).toEqual([true, [], looks ? 1 : 0]);
    clock += 50;
    await starts;
    // it is the page that they used, and no other
    expect([said, after.opened.map(({ url, closed }) => [url, closed]), after.controls.heldByPerson(id)]).toEqual([["done"], [[SITE, false]], false]);
    after.stop();
  }));

  it("is told to an agent as theirs, and not as nobody's, before it is there and where it does not come", () => withTempDir("ovis-kept-", async (dir) => {
    const before = server(dir), id = await before.opens();
    await WAYS["a person took"]!.does(before, id);
    await before.goes(LATER);
    before.stop();
    const warned = spyOn(console, "warn").mockImplementation(() => undefined);
    const after = server(dir, { opens: async () => { throw new NotStarted("Chrome", "no"); } });
    const told = async (): Promise<void> => { expect((await after.controls.state(id, undefined, undefined, true)).control).toMatchObject({ holder: "person", url: "", title: "" }); };
    await told();
    await after.looks(PANE);
    await told();
    expect(after.opened).toHaveLength(1);
    warned.mockRestore();
    after.stop();
  }));

  it("refuses an agent that asked before they gave it back, however long it waits to hear of the panes", () => withTempDir("ovis-kept-", async (dir) => {
    const gate = Promise.withResolvers<void>();
    let waits = false;
    const one = server(dir, { reading: async () => { if (waits) await gate.promise; } }), id = await one.opens();
    await WAYS["a person took"]!.does(one, id);
    waits = true;
    const starts = code(one.controls.start(id, PANE));
    await turns();
    one.controls.handBack(id);
    gate.resolve();
    expect(await starts).toBe("browser_control_paused");
    one.stop();
  }));

  it("is written down as theirs for longer as soon as they use it for longer", () => withTempDir("ovis-kept-", async (dir) => {
    let now = 1_000_000;
    const one = server(dir, { now: () => now }), id = await one.opens();
    await one.controls.start(id, PANE);
    for (const uses of [() => one.controls.input(id, { kind: "text", text: "a" }), () => one.controls.uses(id, KEEPS.deed)]) for (const later of [0, 9_000, 9_000]) {
      now += later;
      await uses();
      // also where this server ends without a word
      expect(kept(dir)[0]!.until).toBeGreaterThanOrEqual(now + PERSON_HOLD_MS);
    }
    // it is theirs for good once its pane is gone as they use it: nobody is there to go on
    await one.roster([PANES[1]!]);
    now += PERSON_HOLD_MS;
    expect([one.controls.heldByPerson(id), kept(dir)]).toMatchObject([true, [{ id, taken: true }]]);
    one.stop();
  }));

  it("keeps its place though its panel goes with the tab that held it", () => withTempDir("ovis-kept-", async (dir) => {
    const before = server(dir), { id } = await before.panels.open({ machineId: "local", paneId: OTHER, url: SITE });
    await before.controls.start(id, PANE);
    before.controls.take(id);
    before.stop();
    const after = server(dir);
    for (let at = 1; at < MAX_PANELS_PER_PC; at++) await after.opens(`https://example.com/${at}`);
    await after.roster(PANES.slice(0, 1));
    expect(after.panels.list()).toHaveLength(MAX_PANELS_PER_PC - 1);
    expect(await code(after.opens("https://example.com/more"))).toBe("browser_panels_full");
    after.stop();
  }));

  it("is theirs to leave to any agent for the next server too, once they did something there while none had it", () => withTempDir("ovis-kept-", async (dir) => {
    const before = server(dir), id = await before.opens(), { key } = await before.controls.start(id, PANE);
    before.controls.endByAgent(id, key);
    before.controls.uses(id, KEEPS.wheel);
    expect(kept(dir)).toMatchObject([{ id, opened: false }]);
    before.controls.uses(id, KEEPS.deed);
    expect(kept(dir)).toMatchObject([{ id, opened: true }]);
    before.stop();
    const after = server(dir, { now: () => Date.now() + 2 * PERSON_HOLD_MS });
    await after.looks(PANE);
    await after.controls.start(id, OTHER);
    // that of another conversation goes on in the page as they left it
    expect(after.opened.map(({ url, closed }) => [url, closed])).toEqual([[SITE, false]]);
    after.stop();
  }));

  it("keeps its place though its panel goes as they only use it", () => withTempDir("ovis-kept-", async (dir) => {
    const one = server(dir), { id } = await one.panels.open({ machineId: "local", paneId: OTHER, url: SITE });
    await one.controls.start(id, PANE);
    one.controls.uses(id, KEEPS.deed);
    for (let at = 1; at < MAX_PANELS_PER_PC; at++) await one.opens(`https://example.com/${at}`);
    await one.roster(PANES.slice(0, 1));
    expect([one.controls.heldByPerson(id), one.panels.list().length]).toEqual([true, MAX_PANELS_PER_PC - 1]);
    expect(await code(one.opens("https://example.com/more"))).toBe("browser_panels_full");
    one.stop();
  }));

  it("keeps its place, and is there after the next restart too, though its panel goes while it is open or on its way", () => withTempDir("ovis-kept-", async (dir) => {
    for (const onItsWay of [false, true]) {
      const before = server(dir), { id } = await before.panels.open({ machineId: "local", paneId: OTHER, url: SITE });
      await before.controls.start(id, PANE);
      before.controls.take(id);
      before.stop();
      const gate = Promise.withResolvers<void>(), after = server(dir, { opens: async () => { if (onItsWay) await gate.promise; } });
      for (let at = 1; at < MAX_PANELS_PER_PC; at++) await after.opens(`https://example.com/${at}`);
      await after.looks(PANE);
      await after.roster(PANES.slice(0, 1));
      expect(await code(after.opens("https://example.com/more"))).toBe("browser_panels_full");
      gate.resolve();
      await turns();
      after.stop();
      const next = server(dir);
      await next.looks(PANE);
      expect(next.pages.of(PANE)).toMatchObject({ id, page: { taken: true } });
      next.controls.close(id);
      for (const { id } of next.panels.list()) next.panels.close(id);
      next.stop();
    }
  }));

  it("refuses an agent at once while the browser is still on its way", () => withTempDir("ovis-kept-", async (dir) => {
    const before = server(dir), id = await before.opens();
    await WAYS["a person took"]!.does(before, id);
    before.stop();
    const gate = Promise.withResolvers<void>(), after = server(dir, { opens: () => gate.promise });
    await after.looks(PANE);
    expect(await code(after.controls.start(id, PANE))).toBe("browser_control_paused");
    gate.resolve();
    await turns();
    after.stop();
  }));

  it("goes where they say while it is on its way, and not where it was", () => withTempDir("ovis-kept-", async (dir) => {
    const before = server(dir), id = await before.opens();
    await WAYS["a person took"]!.does(before, id);
    before.stop();
    const gate = Promise.withResolvers<void>(), after = server(dir, { opens: () => gate.promise });
    await after.looks(PANE);
    await after.controls.openBeside(PANE, LATER);
    gate.resolve();
    await turns();
    expect(after.opened.map(({ url }) => url)).toEqual([LATER]);
    after.stop();
  }));
});

describe("as a page is on its way", () => {
  /** One that a person took, whose browser is waited for by somebody who looks, and does not start. */
  const fails = (does: (after: Server, id: string) => Promise<void> | void, then: (after: Server, id: string, works: () => void) => Promise<void>) => withTempDir("ovis-kept-", async (dir) => {
    const before = server(dir), id = await before.opens();
    await WAYS["a person took"]!.does(before, id);
    before.stop();
    const warned = spyOn(console, "warn").mockImplementation(() => undefined), gate = Promise.withResolvers<void>();
    gate.promise.catch(() => undefined);
    let works = false;
    const after = server(dir, { opens: async () => { if (!works) await gate.promise; } });
    await after.looks(PANE);
    await does(after, id);
    gate.reject(new NotStarted("Chrome", "no"));
    await turns();
    await then(after, id, () => { works = true; });
    warned.mockRestore();
    after.stop();
  });
  it("an agent that waits for it hears of no moment in which nobody has it, where its browser does not start", () => {
    const heard: unknown[] = [];
    let over = false;
    return fails(async (after, id) => {
      let { seq } = await after.controls.state(id, undefined, undefined, true);
      void (async () => { while (!over) { const state = await after.controls.state(id, seq, AbortSignal.timeout(300), true); heard.push(state.control?.holder); ({ seq } = state); } })().catch(() => undefined);
    }, async (_, id) => { await turns(); over = true; expect([id !== "", heard.filter((holder) => holder !== "person")]).toEqual([true, []]); });
  });
  it("what they do meanwhile holds though its browser does not start: another address, and that they give it back", () => fails(async (after, id) => {
    await after.controls.openBeside(PANE, LATER);
    after.controls.handBack(id);
  }, async (after, id, works) => {
    works();
    await after.controls.start(id, PANE);
    expect([after.opened.at(-1)!.url, after.pages.of(PANE)?.page.driven]).toEqual([LATER, true]);
  }));
  it("one that they give back as its panel is gone is over, and does not come back as its browser does not start", () => fails((after, id) => {
    after.panels.close(id);
    after.controls.handBack(id);
  }, async (after) => {
    await after.looks();
    await after.looks(PANE);
    expect([after.opened.length, after.pages.of(PANE)]).toEqual([1, null]);
  }));
  it("keeps nobody waiting who does not go on in it", () => withTempDir("ovis-kept-", async (dir) => {
    for (const [pane, how] of [[OTHER, {}], [PANE, { fresh: true }]] as const) {
      const before = server(dir), id = await before.opens();
      await before.controls.start(id, PANE);
      before.stop();
      const never = new Promise<void>(() => undefined);
      let first = true;
      const after = server(dir, { opens: async () => { if (first) { first = false; await never; } } });
      await after.looks(PANE);
      await after.controls.start(id, pane, how);
      expect([after.opened.length, after.pages.of(pane)?.page.driven]).toEqual([2, true]);
      after.controls.close(id);
      after.stop();
    }
  }));
  it("is theirs, too, where they took it before it had come to its first address", () => withTempDir("ovis-kept-", async (dir) => {
    const never = new Promise<void>(() => undefined), before = server(dir, { going: () => never }), id = await before.opens();
    void before.controls.start(id, PANE).catch(() => undefined);
    await turns();
    before.controls.take(id);
    before.stop();
    expect(kept(dir)).toMatchObject([{ id, url: SITE, taken: true, opened: false }]);
    const after = server(dir);
    expect(await code(after.controls.start(id, PANE))).toBe("browser_control_paused");
    after.stop();
  }));
  it("one start that waits for it does not end what another has put in its place", () => withTempDir("ovis-kept-", async (dir) => {
    for (const looks of [false, true]) {
      const before = server(dir), id = await before.opens();
      await before.controls.start(id, PANE);
      before.stop();
      const gate = Promise.withResolvers<void>();
      let first = true;
      const after = server(dir, { going: async () => { if (first) { first = false; await gate.promise; } } });
      if (looks) await after.looks(PANE);
      const waits = code(after.controls.start(id, PANE));
      await turns();
      const { key } = await after.controls.start(id, PANE, { fresh: true });
      // as a page that closes ends what is on its way there
      gate.resolve();
      expect(await waits).toBe("browser_control_ended");
      await after.controls.act(id, key, { kind: "read" });
      expect(after.opened.map(({ fresh, closed }) => [fresh, closed])).toEqual([[false, true], [true, false]]);
      after.controls.close(id);
      after.stop();
    }
  }));
  it("one start that hears of the panes only after another has put a page in its place does not end that", () => withTempDir("ovis-kept-", async (dir) => {
    // it reads them for its pane, and for the page that it goes on in
    for (const late of [1, 2]) {
      const before = server(dir), id = await before.opens();
      await before.controls.start(id, PANE);
      before.stop();
      const gate = Promise.withResolvers<void>();
      let read = 0, isFirst = true;
      const after = server(dir, { reading: async () => { if (isFirst && ++read === late) { isFirst = false; await gate.promise; } } });
      const waits = code(after.controls.start(id, PANE));
      while (isFirst) await turns();
      const { key } = await after.controls.start(id, PANE, { fresh: true });
      gate.resolve();
      expect(await waits).toBe("browser_control_ended");
      await after.controls.act(id, key, { kind: "read" });
      after.controls.close(id);
      after.stop();
    }
  }));
  it("its agent has it only once it is there, as with any start", () => withTempDir("ovis-kept-", async (dir) => {
    const before = server(dir), id = await before.opens();
    await before.controls.start(id, PANE);
    before.stop();
    const gate = Promise.withResolvers<void>(), after = server(dir, { loading: () => gate.promise });
    let isThere = false;
    const starts = after.controls.start(id, PANE).then(() => { isThere = true; });
    await turns();
    expect([after.opened.length, isThere]).toEqual([1, false]);
    gate.resolve();
    await starts;
    after.stop();
  }));
  it("one start whose look at the panes fails after another has put a page in its place does not end that", () => withTempDir("ovis-kept-", async (dir) => {
    const before = server(dir), id = await before.opens();
    await before.controls.start(id, PANE);
    before.stop();
    const gate = Promise.withResolvers<void>();
    let read = 0;
    const after = server(dir, { panes: null, fresh: roster(PANES), reading: async () => { if (++read === 2) { await gate.promise; throw new Error("no roster"); } } });
    const waits = code(after.controls.start(id, PANE));
    while (read < 2) await turns();
    const { key } = await after.controls.start(id, PANE, { fresh: true });
    gate.resolve();
    expect(await waits).toBe("browser_control_ended");
    await after.controls.act(id, key, { kind: "read" });
    after.stop();
  }));
  it("comes to where it was though a person takes it on its way", () => withTempDir("ovis-kept-", async (dir) => {
    const before = server(dir), id = await before.opens();
    await before.controls.start(id, PANE);
    await before.goes(LATER);
    before.stop();
    const gate = Promise.withResolvers<void>(), after = server(dir, { loading: () => gate.promise });
    await after.looks(PANE);
    after.controls.take(id);
    gate.resolve();
    await turns();
    expect(after.pages.of(PANE)?.page).toMatchObject({ url: LATER, taken: true });
    after.stop();
  }));
  it("a start whose caller is gone waits no longer, and takes nothing over", () => withTempDir("ovis-kept-", async (dir) => {
    const before = server(dir), id = await before.opens();
    await before.controls.start(id, PANE);
    before.stop();
    const gate = Promise.withResolvers<void>(), gone = new AbortController(), after = server(dir, { going: () => gate.promise });
    const waits = code(after.controls.start(id, PANE, {}, gone.signal));
    await turns();
    gone.abort();
    expect(await waits).toBe("browser_control_unavailable");
    expect([after.pages.of(PANE)?.page.driven, after.opened.length]).toEqual([false, 1]);
    gate.resolve();
    await after.controls.start(id, PANE);
    expect([after.pages.of(PANE)?.page.driven, after.opened.length]).toEqual([true, 1]);
    after.stop();
  }));
  it("its browser may end before it is there: it sleeps on, and once alone", () => withTempDir("ovis-kept-", async (dir) => {
    const before = server(dir), id = await before.opens();
    await WAYS["a person took"]!.does(before, id);
    before.stop();
    const warned = spyOn(console, "warn").mockImplementation(() => undefined);
    let ends = true;
    const after: Server = server(dir, { opens: async () => { await Promise.resolve(); if (!ends) return; after.opened[0]!.events.onExit(); throw new NotStarted("Chrome", "no"); } });
    await after.looks(PANE);
    warned.mockRestore();
    expect(kept(dir)).toMatchObject([{ id, taken: true }]);
    expect(kept(dir)).toHaveLength(1);
    ends = false;
    await after.looks();
    await after.looks(PANE);
    expect(after.pages.of(PANE)?.page.taken).toBe(true);
    after.stop();
  }));
  it("who looks first after an agent had no browser has it tried again", () => withTempDir("ovis-kept-", async (dir) => {
    const before = server(dir), id = await before.opens();
    await before.controls.start(id, PANE);
    before.stop();
    const warned = spyOn(console, "warn").mockImplementation(() => undefined);
    let works = false;
    const after = server(dir, { opens: async () => { if (!works) throw new NotStarted("Chrome", "no"); } });
    expect(await code(after.controls.start(id, PANE))).toBe("browser_control_unavailable");
    works = true;
    await after.looks(PANE);
    expect(after.pages.of(PANE)?.page.url).toBe(SITE);
    warned.mockRestore();
    after.stop();
  }));
});

describe("a page that an agent had", () => {
  for (const ends of [false, true]) it(`is that conversation's alone, though a person had opened it and handed it over${ends ? ", and that agent is done with it" : ""}`, () => withTempDir("ovis-kept-", async (dir) => {
    const before = server(dir);
    await before.controls.openBeside(PANE, SITE);
    const { id } = before.pages.of(PANE)!;
    before.controls.handBack(id);
    await turns();
    const { key } = await before.controls.start(id, PANE);
    await before.goes(LATER);
    if (ends) before.controls.endByAgent(id, key);
    before.stop();
    const after = server(dir);
    await after.controls.start(id, OTHER);
    expect(after.opened.map(({ url }) => url)).toEqual([SITE]);
    after.stop();
  }));

  it("is opened once for two starts of that conversation at a time, of which the later one has it", () => withTempDir("ovis-kept-", async (dir) => {
    for (const looks of [false, true]) {
      const before = server(dir), id = await before.opens();
      await before.controls.start(id, PANE);
      await before.goes(LATER);
      before.stop();
      const gate = Promise.withResolvers<void>(), after = server(dir, { opens: () => gate.promise });
      if (looks) await after.looks(PANE);
      const starts = [after.controls.start(id, PANE), after.controls.start(id, PANE)].map((one) => one.then(({ key }) => key, () => undefined));
      await turns();
      gate.resolve();
      const keys = await Promise.all(starts), works = await Promise.all(keys.map(async (key) => key !== undefined && await code(after.controls.act(id, key, { kind: "read" })) === "done"));
      expect([after.opened.map(({ url, closed }) => [url, closed]), works.filter(Boolean).length]).toEqual([[[LATER, false]], 1]);
      after.controls.close(id);
      after.stop();
    }
  }));

  it("is where the same conversation goes on, before anybody looks too, while another begins at the panel's address", () => withTempDir("ovis-kept-", async (dir) => {
    for (const [by, urls] of [[PANE, [LATER]], [OTHER, [SITE]]] as const) {
      const before = server(dir), id = await before.opens();
      await before.controls.start(id, PANE);
      await before.goes(LATER);
      before.stop();
      const after = server(dir);
      await after.controls.start(id, by);
      expect(after.opened.map(({ url }) => url)).toEqual([...urls]);
      // it is not there a second time
      await after.looks(PANE, OTHER);
      expect(after.opened).toHaveLength(1);
      after.controls.close(id);
      after.stop();
    }
  }));

  it("is opened once though one of two starts hears of the panes only after the other has it", () => withTempDir("ovis-kept-", async (dir) => {
    const before = server(dir), id = await before.opens();
    await before.controls.start(id, PANE);
    await before.goes(LATER);
    before.stop();
    const gate = Promise.withResolvers<void>();
    let read = 0;
    const after = server(dir, { reading: async () => { if (++read === 1) await gate.promise; } });
    const late = after.controls.start(id, PANE);
    await after.controls.start(id, PANE);
    gate.resolve();
    const { key } = await late;
    await after.controls.act(id, key, { kind: "read" });
    expect(after.opened.map(({ url, closed }) => [url, closed])).toEqual([[LATER, false]]);
    after.stop();
  }));

  it("is not opened for one that asks as herdr has begun anew, which the kept roster does not show yet", () => withTempDir("ovis-kept-", async (dir) => {
    const before = server(dir), id = await before.opens();
    await before.controls.start(id, PANE);
    await before.goes(LATER);
    before.stop();
    const after = server(dir, { fresh: roster(PANES, "life-2") });
    await after.controls.start(id, PANE);
    expect(after.opened.map(({ url }) => url)).toEqual([SITE]);
    after.stop();
  }));

  it("nor is it handed to that one where somebody has looked before", () => withTempDir("ovis-kept-", async (dir) => {
    const before = server(dir), id = await before.opens();
    await before.controls.start(id, PANE);
    await before.goes(LATER);
    before.stop();
    const after = server(dir, { fresh: roster(PANES, "life-2") });
    await after.looks(PANE);
    await after.controls.start(id, PANE);
    expect(after.opened.map(({ url, closed }) => [url, closed])).toEqual([[LATER, true], [SITE, false]]);
    after.stop();
  }));

  it("is where it was still once its browser starts again, though the agent asked while none did", () => withTempDir("ovis-kept-", async (dir) => {
    const before = server(dir), id = await before.opens();
    await before.controls.start(id, PANE);
    await before.goes(LATER);
    before.stop();
    const warned = spyOn(console, "warn").mockImplementation(() => undefined);
    let works = false;
    const after = server(dir, { opens: async () => { if (!works) throw new NotStarted("Chrome", "no"); } });
    expect(await code(after.controls.start(id, PANE))).toBe("browser_control_unavailable");
    warned.mockRestore();
    expect([after.opened.length, kept(dir).map(({ url }) => url)]).toEqual([1, [LATER]]);
    works = true;
    await after.controls.start(id, PANE);
    expect(after.pages.of(PANE)?.page).toMatchObject({ url: LATER, driven: true });
    after.stop();
  }));

  it("is not opened for an agent in another herdr either that asks before the roster is kept", () => withTempDir("ovis-kept-", async (dir) => {
    for (const [lifetime, url] of [["life-1", LATER], ["life-2", SITE]] as const) {
      const before = server(dir), id = await before.opens();
      await before.controls.start(id, PANE);
      await before.goes(LATER);
      before.stop();
      const after = server(dir, { panes: null, reads: roster(PANES, lifetime) });
      await after.controls.start(id, PANE);
      expect(after.opened.map(({ url }) => url)).toEqual([url]);
      after.controls.close(id);
      after.stop();
    }
  }));

  it("is opened once where its agent starts while it is on its way for somebody who looks", () => withTempDir("ovis-kept-", async (dir) => {
    const before = server(dir), id = await before.opens();
    await before.controls.start(id, PANE);
    before.stop();
    const gate = Promise.withResolvers<void>(), after = server(dir, { opens: () => gate.promise });
    await after.looks(PANE);
    const starts = after.controls.start(id, PANE);
    await turns();
    gate.resolve();
    await starts;
    expect([after.opened.length, after.pages.of(PANE)?.page.driven]).toEqual([1, true]);
    after.stop();
  }));
});

describe("what does not come back", () => {
  const nothing = async (dir: string, given?: Parameters<typeof server>[1]): Promise<void> => {
    const after = server(dir, given);
    await after.looks(PANE, OTHER);
    await after.roster(given?.panes ?? PANES, given?.lifetime);
    expect([after.opened, after.pages.of(PANE), kept(dir)]).toEqual([[], null, []]);
    after.stop();
  };
  it("a page that a person closed, also one that has not been opened again yet", () => withTempDir("ovis-kept-", async (dir) => {
    const before = server(dir), id = await before.opens();
    await WAYS["a person took"]!.does(before, id);
    await before.pages.does(PANE, { type: "close" }, before);
    before.stop();
    await nothing(dir);
    const again = server(dir), other = await again.opens();
    await again.controls.start(other, PANE);
    again.stop();
    const unseen = server(dir);
    unseen.panels.close(other);
    unseen.stop();
    await nothing(dir);
  }));
  for (const taken of [false, true]) it(`a page whose terminal is gone, or is another herdr's${taken ? ", though a person had it" : ""}`, () => withTempDir("ovis-kept-", async (dir) => {
    for (const given of [{ panes: PANES.slice(1) }, { panes: [pane(PANE, "w1:t1", "term-z")] }, { lifetime: "life-2" }]) {
      const before = server(dir), id = await before.opens();
      await WAYS[taken ? "a person took" : "an agent drove"]!.does(before, id);
      before.stop();
      expect(kept(dir)).toHaveLength(1);
      await nothing(dir, given);
    }
  }));
  it("a page that a person had and closed before it was there, or while its browser was on its way and then did not start", () => withTempDir("ovis-kept-", async (dir) => {
    const warned = spyOn(console, "warn").mockImplementation(() => undefined);
    for (const onItsWay of [false, true]) {
      const before = server(dir), id = await before.opens();
      await WAYS["a person took"]!.does(before, id);
      before.stop();
      const gate = Promise.withResolvers<void>(), after = server(dir, { opens: () => gate.promise });
      gate.promise.catch(() => undefined);
      if (onItsWay) await after.looks(PANE);
      // as the route does
      after.panels.close(id);
      after.controls.close(id);
      gate.reject(new NotStarted("Chrome", "no"));
      await turns();
      expect([after.pages.of(PANE), kept(dir)]).toEqual([null, []]);
      after.stop();
      await nothing(dir);
    }
    warned.mockRestore();
  }));
  it("a page that a person has still as herdr begins anew, in whose place another pane has its terminal ID by then", () => withTempDir("ovis-kept-", async (dir) => {
    const before = server(dir), id = await before.opens();
    await WAYS["a person took"]!.does(before, id);
    await before.roster(PANES, "life-2");
    // it stands by itself from then on, and not beside the pane that has the ID
    expect([before.pages.of(PANE), before.pages.left().map((page) => page.id), before.pages.of(id)?.page.taken]).toEqual([null, [id], true]);
    await before.controls.beside(id)!.page!.navigate(LATER);
    before.stop();
    expect(kept(dir)).toMatchObject([{ id, lifetime: "life-1" }]);
    await nothing(dir, { lifetime: "life-2" });
  }));
  it("the last page that could be read of a damaged file, once a person closed it", () => withTempDir("ovis-kept-", async (dir) => {
    const said = spyOn(console, "error").mockImplementation(() => undefined), before = server(dir), id = await before.opens();
    await WAYS["a person took"]!.does(before, id);
    before.stop();
    writeFileSync(file(dir), JSON.stringify({ v: 1, pages: [null, ...kept(dir)] }));
    const after = server(dir), waits = after.controls.state(id, 0, undefined, true).then(({ control }) => control, (error: { code?: string }) => error.code);
    await turns();
    after.panels.close(id);
    after.controls.close(id);
    // who waits for it hears of that at once
    expect(await waits).toBe(null);
    after.stop();
    await nothing(dir);
    said.mockRestore();
  }));
  it("one that they only used, whose panel is closed: an agent that waits for it hears of that at once", () => withTempDir("ovis-kept-", async (dir) => {
    const before = server(dir), id = await before.opens();
    await before.controls.start(id, PANE);
    await before.controls.input(id, { kind: "text", text: "a" });
    before.stop();
    const after = server(dir), waits = after.controls.state(id, 0, undefined, true).then(({ control }) => control);
    await turns();
    after.panels.close(id);
    after.controls.close(id);
    expect(await waits).toBe(null);
    after.stop();
  }));
  it("the address of a file, which would be saved once more, but that a person had that page", () => withTempDir("ovis-kept-", async (dir) => {
    const before = server(dir, { loading: async () => { throw new IsFile(); } }), id = await before.opens();
    await before.controls.start(id, PANE);
    expect(kept(dir)).toEqual([]);
    before.controls.take(id);
    expect(kept(dir)).toMatchObject([{ id, taken: true }]);
    before.stop();
    // over as many restarts as there are it is theirs, and goes nowhere
    for (let restarts = 0; restarts < 3; restarts++) {
      const after = server(dir);
      await after.looks(PANE);
      expect([after.opened.map(({ url }) => url), after.pages.of(PANE)?.page.taken, await code(after.controls.start(id, PANE))]).toEqual([[""], true, "browser_control_paused"]);
      after.stop();
    }
    const last = server(dir);
    last.controls.close(id);
    last.stop();
    await nothing(dir);
    // one that they went to themselves says so as it saves it
    const theirs = server(dir, { going: async () => { theirs.opened[0]!.saves(); throw new Error("it stays where it is"); } });
    await theirs.controls.openBeside(PANE, LATER).catch(() => undefined);
    theirs.stop();
    expect(kept(dir)).toMatchObject([{ url: LATER, file: true, taken: true }]);
  }));
  it("more pages than a PC has places for", () => withTempDir("ovis-kept-", async (dir) => {
    const page = { url: SITE, agent: { tab_id: "w1:t1", pane_id: PANE, terminal_id: "term-a" }, conversation: null, taken: true, opened: true, listed: false, chosen: 0 };
    writeFileSync(file(dir), JSON.stringify({ v: 1, pages: Array.from({ length: 50 }, (_, at) => ({ ...page, id: `bp_${at}_0123456789` })) }));
    const after = server(dir);
    await after.looks(PANE);
    expect(after.opened).toHaveLength(MAX_PANELS_PER_PC);
    after.stop();
  }));
  it("a page in an empty profile of its own", () => withTempDir("ovis-kept-", async (dir) => {
    const before = server(dir), id = await before.opens();
    await before.controls.start(id, PANE, { fresh: true });
    before.controls.take(id);
    expect(kept(dir)).toEqual([]);
    before.stop();
    await nothing(dir);
  }));
  it("a page in the person's own Chrome", () => withTempDir("ovis-kept-", async (dir) => {
    const machines = [pc(PANES)], panels = new BrowserPanels({ stateDir: dir, machines: () => machines });
    const own = { openPage: () => async () => fakePage(SITE, () => undefined), of: () => undefined } as unknown as NonNullable<ConstructorParameters<typeof BrowserControls>[0]["own"]>;
    const controls = new BrowserControls({ stateDir: dir, panels, own, machines: () => machines, openPage: async () => { throw new Error("not in this one"); }, conversation });
    await controls.openBeside(PANE, SITE, "their-chrome");
    expect(controls.beside(PANE)?.taken).toBe(true);
    controls.stop();
    await nothing(dir);
  }));
});

describe("browser-pages.json", () => {
  it("is this user's alone, has no key, and says at once whose a page is", () => withTempDir("ovis-kept-", async (dir) => {
    const one = server(dir), id = await one.opens(), { key } = await one.controls.start(id, PANE);
    if (process.platform !== "win32") expect(statSync(file(dir)).mode & 0o777).toBe(0o600);
    expect(kept(dir)).toMatchObject([{ id, taken: false }]);
    one.controls.take(id);
    expect(kept(dir)).toMatchObject([{ id, taken: true }]);
    const text = readFileSync(file(dir), "utf8");
    expect(text).not.toContain(key);
    expect(text).not.toContain(new Bun.CryptoHasher("sha256").update(key).digest("hex"));
    one.stop();
  }));
  // root may write there all the same
  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("is emptied where nothing can be written or taken out of its folder, also where it is damaged", () => withTempDir("ovis-kept-", async (dir) => {
    const warned = spyOn(console, "warn").mockImplementation(() => undefined), said = spyOn(console, "error").mockImplementation(() => undefined);
    const page = { id: "bp_0123456789", url: SITE, agent: { tab_id: "w1:t1", pane_id: PANE, terminal_id: "term-a" }, conversation: "talk-1", taken: false, opened: false, listed: true, chosen: 0 } satisfies KeptPage;
    for (const rows of [[page], [null, page]]) {
      writeFileSync(file(dir), JSON.stringify({ v: 1, pages: rows }));
      const pages = new KeptPages(dir);
      pages.load();
      chmodSync(dir, 0o500);
      try { pages.save(() => [{ ...page, taken: true }]); } finally { chmodSync(dir, 0o700); }
      expect(readFileSync(file(dir), "utf8")).toBe("");
      pages.stop();
    }
    for (const spy of [warned, said]) spy.mockRestore();
  }));
  it("is one server's alone, where several share the folder", () => withTempDir("ovis-kept-", async (dir) => {
    const one = server(dir), id = await one.opens();
    await one.controls.start(id, PANE);
    const said = spyOn(console, "error").mockImplementation(() => undefined), other = server(dir);
    await other.controls.openBeside(OTHER, SITE);
    one.controls.take(id);
    other.stop();
    expect(kept(dir)).toMatchObject([{ id, taken: true }]);
    one.stop();
    const next = server(dir);
    await next.looks(PANE);
    expect(next.pages.of(PANE)?.page.taken).toBe(true);
    next.stop();
    expect(said).toHaveBeenCalledTimes(1);
    said.mockRestore();
  }));
  it("keeps a page whose browser the PC ended just before this server", () => withTempDir("ovis-kept-", async (dir) => {
    const one = server(dir), id = await one.opens();
    await WAYS["a person took"]!.does(one, id);
    await one.goes(LATER);
    one.opened[0]!.events.onExit();
    // here it is over, as ever
    await one.looks(PANE);
    expect([one.pages.of(PANE), one.opened.length]).toEqual([null, 1]);
    one.stop();
    expect(kept(dir)).toMatchObject([{ id, url: LATER, taken: true }]);
  }));
  it("says nothing old of a page where it could not be written, also where it was damaged, and is written again once that works", () => withTempDir("ovis-kept-", async (dir) => {
    const warned = spyOn(console, "warn").mockImplementation(() => undefined), said = spyOn(console, "error").mockImplementation(() => undefined);
    const page = { id: "bp_0123456789", url: SITE, agent: { tab_id: "w1:t1", pane_id: PANE, terminal_id: "term-a" }, conversation: "talk-1", taken: false, opened: false, listed: true, chosen: 0 } satisfies KeptPage;
    for (const rows of [[page], [null, page]]) {
      const text = JSON.stringify({ v: 1, pages: rows });
      writeFileSync(file(dir), text);
      let full = true;
      const pages = new KeptPages(dir, (...what) => { if (full) throw new Error("ENOSPC: no space left on device"); writeStateDocument(...what); });
      expect(pages.load()).toEqual([page]);
      for (let tries = 0; tries < 2; tries++) pages.save(() => [{ ...page, taken: true }]);
      expect(existsSync(file(dir))).toBe(false);
      if (rows.length > 1) expect(readFileSync(`${file(dir)}.bad`, "utf8")).toBe(text);
      full = false;
      pages.save(() => [{ ...page, taken: true }]);
      expect(kept(dir)).toEqual([{ ...page, taken: true }]);
      pages.stop();
    }
    expect(warned).toHaveBeenCalledTimes(2);
    for (const spy of [warned, said]) spy.mockRestore();
  }));
  it("keeps no server from starting, and a newer one is left as it is", () => withTempDir("ovis-kept-", async (dir) => {
    const said = spyOn(console, "error").mockImplementation(() => undefined), warned = spyOn(console, "warn").mockImplementation(() => undefined);
    const good = { id: "bp_0123456789", url: SITE, agent: { tab_id: "w1:t1", pane_id: PANE, terminal_id: "term-a" }, conversation: null, taken: true, opened: true, listed: false, chosen: 0 };
    for (const [text, comes] of [["{", 0], ["[]", 0], [JSON.stringify({ v: 1, pages: [null, { ...good, url: "file:///etc/passwd" }, { ...good, taken: "no" }, good, good] }), 1]] as const) {
      writeFileSync(file(dir), text);
      const one = server(dir);
      await one.looks(PANE);
      expect(one.opened).toHaveLength(comes);
      for (const { id } of one.pages.tabs!(PANE)) one.controls.close(id);
      await one.controls.openBeside(PANE, SITE);
      expect([kept(dir).length, readFileSync(`${file(dir)}.bad`, "utf8")]).toEqual([1, text]);
      one.stop();
    }
    const newer = JSON.stringify({ v: 2, pages: [good] });
    writeFileSync(file(dir), newer);
    const one = server(dir);
    await one.looks(PANE);
    await one.controls.openBeside(PANE, SITE);
    one.stop();
    expect([one.opened.length, readFileSync(file(dir), "utf8")]).toEqual([1, newer]);
    // nor one that cannot be read
    await withTempDir("ovis-kept-", async (other) => {
      mkdirSync(file(other));
      const two = server(other);
      await two.controls.openBeside(PANE, SITE);
      two.stop();
      expect(two.opened).toHaveLength(1);
    });
    for (const spy of [said, warned]) spy.mockRestore();
  }));
});
