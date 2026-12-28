import { describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BROWSER_CONTROL_END_REASONS, BROWSER_REFUSALS } from "../../../../packages/protocol/browser-panel.ts";
import { withTempDir } from "../../../../packages/protocol/fs-test-helpers.ts";
import type { HerdrPane } from "../../../../packages/protocol/protocol.ts";
import { privateStateFs } from "../../platform/private-state.ts";
import { BrowserControls } from "./browser-control.ts";
import { BrowserPanels, type PanelRefusal } from "./browser-panels.ts";
import type { WAITS } from "./own-chrome.ts";
import { OWN_CHROMES_FILE, OwnChromes } from "./own-chromes.ts";
import { Computer, until } from "./own-computer.test-helpers.ts";
import { door } from "./own-extension.ts";
import { ownChromes } from "./own-reached.ts";
import { sites } from "./own-sites.ts";
import { conversation, pane, pc, talks } from "./roster.test-helpers.ts";

const SHOP = "https://shop.test/", OTHER = "https://other.test/", NEAR = "https://near.test/", PLAIN = "http://plain.test/", AT = "their-mac", ONE = "w1:p1", TWO = "w1:p2";
const SOON: Partial<typeof WAITS> = { looks: 2, opens: 300, comes: 200, rests: 20, asks: 5, again: [2], closes: 500, answer: 40, lags: 0 };
/** Two agents, each in a conversation. */
const PANES: HerdrPane[] = [{ ...pane(ONE, "w1:t1", "term-a"), ...talks("one") }, { ...pane(TWO, "w1:t2", "term-b"), ...talks("two", "codex") }];
const its = (more: Partial<HerdrPane>): HerdrPane[] => [{ ...PANES[0]!, ...more }, PANES[1]!];

interface Given { there?: Computer; waits?: Partial<typeof WAITS>; /** what a server confirms itself of who is in a pane */ looks?: typeof conversation; /** it is asked for those that there are */ computers?: () => Promise<void> }
/** An Ovis as its server has it, whose agents may ask for a Chrome of the person's own. The next one of the same folder is that after a restart. */
async function ovis(dir: string, { there = new Computer(), waits = {}, looks = conversation, computers }: Given = {}) {
  let machines = [pc(PANES)], controls: BrowserControls;
  const panels = new BrowserPanels({ stateDir: dir, machines: () => machines });
  const chromes = new OwnChromes({
    stateDir: dir, machines: () => machines, computers: async () => { await computers?.(); return [{ at: AT, name: "MacBook", detail: null }]; }, far: there.far, door, sites, waits: { ...SOON, ...waits },
    over: (...ends) => { controls.endsOwn(...ends); },
  });
  controls = new BrowserControls({ panels, own: chromes, machines: () => machines, openPage: async () => { throw new Error("nothing opens in Ovis's own browser"); }, localSnapshot: async () => machines[0]!.snapshot!, conversation: looks, cdp: true });
  /** a panel for that agent, and its page in the person's own Chrome */
  const panelOf = async (id: string, url = SHOP): Promise<string> => (await panels.open({ machineId: "local", paneId: id, url, agentPane: id })).id;
  const starts = async (id: string, url = SHOP) => { const panel = await panelOf(id, url); return { panel, ...await controls.start(panel, id, { own: true }) }; };
  const answers = async (id: string, yes: boolean): Promise<boolean> => chromes.answers((await until(() => chromes.asked(id))).id, yes);
  return {
    there, panels, chromes, controls, panelOf, starts, answers,
    /** the agent asks, and they say yes */
    let: async (id: string, url = SHOP) => (await Promise.all([starts(id, url), answers(id, true)]))[0],
    connects: async (): Promise<string> => {
      const id = (await chromes.begins(AT))!;
      await until(() => chromes.shown()[0]!.is === "allow" && there.handed.length === 1);
      there.allows!();
      await until(() => chromes.shown()[0]!.is === "ready" && there.open().join() === "0,0");
      return id;
    },
    roster: (panes: HerdrPane[], run?: string): void => {
      machines = [pc(panes, run)];
      panels.observe(machines);
      controls.observe();
      chromes.observe();
    },
    is: () => chromes.shown()[0],
    stops: async (): Promise<void> => { panels.stop(); controls.stop(); await chromes.stop(); },
  };
}
const refusal = (given: Promise<unknown>): Promise<unknown> => given.then(() => "it did", (error: unknown) => (error as { code?: PanelRefusal }).code ?? error);
/** Each test has its own folder, and a Chrome that is connected. */
const run = (does: (given: Awaited<ReturnType<typeof ovis>> & { id: string; dir: string }) => Promise<void>, waits: Partial<typeof WAITS> = {}, more: Given = {}) => (): Promise<void> => withTempDir("ovis-own-", async (dir) => {
  const all = await ovis(dir, { waits, ...more }), id = await all.connects();
  try { await does({ ...all, id, dir }); } finally { await all.stops(); }
});

describe("an agent asks for the person's own Chrome", () => {
  test("of the computers to choose from those that are on now stand first", () => withTempDir("ovis-own-", async (dir) => {
    const one = (name: string, tailnet?: string) => ({ name, destination: name, detail: null, source: "ssh_config" as const, ...tailnet !== undefined && { tailnet } }), laptop = "laptop.example.ts.net";
    const own = ownChromes(dir, { list: () => [], listSshCandidates: async () => [one("build-1"), one("build-2"), one("my-mac", laptop), one("build-3"), one("laptop", laptop)] }, () => undefined, {}, "linux");
    expect((await own!.computers()).map(({ at }) => at)).toEqual(["my-mac", "laptop", "build-1", "build-2", "build-3"]);
  }));
  test("a trial says both where its Chrome is and where that has its profiles: with one of them alone, or empty, it would come into the person's own", () => withTempDir("ovis-own-", async (dir) => {
    const given = (OVIS_OWN_CHROME?: string, OVIS_OWN_CHROME_DATA?: string) => (): unknown => ownChromes(dir, { list: () => [], listSshCandidates: async () => [] }, () => undefined, { OVIS_OWN_CHROME, OVIS_OWN_CHROME_DATA }, "linux");
    for (const [program, data] of [["/trial/chrome", undefined], [undefined, "/trial/profiles"], ["/trial/chrome", ""], ["", "/trial/profiles"], ["", ""]]) expect(given(program, data)).toThrow("given together");
    expect([given(), given("/trial/chrome", "/trial/profiles")].map((has) => has() !== undefined)).toEqual([true, true]);
  }));
  test("a PC with Windows cannot do that: nobody is offered it, and an agent is told so", () => withTempDir("ovis-own-", async (dir) => {
    const own = ownChromes(dir, { list: () => [], listSshCandidates: async () => [] }, () => undefined, {}, "win32"), machines = [pc(PANES)], panels = new BrowserPanels({ stateDir: dir, machines: () => machines });
    const controls = new BrowserControls({ own, panels, machines: () => machines, openPage: async () => { throw new Error("nothing opens"); }, localSnapshot: async () => machines[0]!.snapshot! });
    const { id } = await panels.open({ machineId: "local", paneId: ONE, url: SHOP });
    expect([own, await refusal(controls.start(id, ONE, { own: true }))]).toEqual([undefined, "browser_own_unsupported"]);
    panels.stop();
    controls.stop();
  }));
  test("there is none: it is told so, and nobody is asked", () => withTempDir("ovis-own-", async (dir) => {
    const { starts, chromes, stops } = await ovis(dir);
    expect([await refusal(starts(ONE)), chromes.asked(ONE)]).toEqual(["browser_own_none", undefined]);
    await stops();
  }));

  test("they are asked, and before their yes nothing is seen of that Chrome, nor done there", run(async ({ there, chromes, controls, panelOf, answers, is }) => {
    const panel = await panelOf(ONE), before = [there.asked.length, there.handed.length], start = () => controls.start(panel, ONE, { own: true });
    expect(await refusal(start())).toBe("browser_own_asked");
    const asked = chromes.asked(ONE)!;
    expect(asked).toMatchObject({ kind: "question", pane: ONE, tool: "my Chrome", topic: "MacBook", about: SHOP, options: [{ id: "yes" }, { id: "no" }] });
    // it goes on waiting for the same one
    expect(await refusal(start())).toBe("browser_own_asked");
    expect([chromes.asked(ONE)!.id, chromes.asked(TWO), [there.asked.length, there.handed.length], is()!.panes]).toEqual([asked.id, undefined, before, []]);
    const [{ control, key, cdp }] = await Promise.all([start(), answers(ONE, true)]);
    expect([control.profile, control.url, cdp, there.ours(), is()!.panes, chromes.asked(ONE)]).toEqual(["own", SHOP, undefined, ["about:blank", SHOP], [ONE], undefined]);
    expect(await controls.act(panel, key, { kind: "navigate", url: OTHER })).toMatchObject({ kind: "done", url: OTHER });
    expect([controls.drivenBy(ONE)?.chrome, controls.beside(ONE)?.own]).toEqual(["MacBook", { name: "MacBook", mac: true, away: false }]);
    // it gets no connection of its own, by which it would have the cookies
    expect(() => controls.connectCdp(panel, key, { send: () => undefined, close: () => undefined } as never)).toThrow("has no DevTools Protocol");
    expect(there.theirs()).toEqual(["https://their-mail.test/", "https://their-bank.test/"]);
  }));

  test("a yes between two of its calls holds, also where its conversation is not known: that one is asked for each page anew", run(async ({ controls, chromes, panelOf, answers, starts, roster }) => {
    const panel = await panelOf(ONE);
    expect(await refusal(controls.start(panel, ONE, { own: true }))).toBe("browser_own_asked");
    await answers(ONE, true);
    await controls.start(panel, ONE, { own: true });
    expect([await refusal(starts(ONE, OTHER)), chromes.asked(ONE)]).toEqual(["it did", undefined]);
    roster([PANES[0]!, { ...pane(TWO, "w1:t2", "term-b"), agent: "agy" }]);
    const next = "https://third.test/";
    expect(await refusal(starts(TWO, next))).toBe("browser_own_asked");
    await answers(TWO, true);
    expect([await refusal(starts(TWO, next)), await refusal(starts(TWO, next))]).toEqual(["it did", "browser_own_asked"]);
  }));

  for (const [what, id] of [["", ONE], [", also where its conversation is not known", TWO]] as const) test(`a yes to a call that was given up meanwhile opens nothing, and is for the next one${what}`, run(async ({ there, chromes, controls, panelOf, answers, roster }) => {
    roster([PANES[0]!, { ...pane(TWO, "w1:t2", "term-b"), agent: "codex" }]);
    const panel = await panelOf(id), gives = new AbortController(), first = refusal(controls.start(panel, id, { own: true }, gives.signal));
    await until(() => chromes.asked(id));
    gives.abort();
    await answers(id, true);
    expect([await first, there.ours(), controls.drivenBy(id)]).toEqual(["browser_own_asked", [], undefined]);
    expect([await refusal(controls.start(panel, id, { own: true })), chromes.asked(id), there.ours()]).toEqual(["it did", undefined, ["about:blank", SHOP]]);
  }));

  test("one that has just begun is known by its conversation only as it asks again: they are asked once, and what they say holds for that", run(async ({ chromes, starts, answers, roster }) => {
    const begins = (): void => roster([PANES[0]!, { ...pane(TWO, "w1:t2", "term-b"), agent: "codex" }]);
    begins();
    expect(await refusal(starts(TWO))).toBe("browser_own_asked");
    const { id } = chromes.asked(TWO)!;
    roster(PANES);
    expect([await refusal(starts(TWO)), chromes.asked(TWO)!.id]).toEqual(["browser_own_asked", id]);
    await answers(TWO, false);
    begins();
    expect([await refusal(starts(TWO)), chromes.asked(TWO)]).toEqual(["browser_own_refused", undefined]);
    // another one is asked for, whoever was known before
    roster([PANES[0]!, { ...PANES[1]!, ...talks("another", "codex") }]);
    expect([await refusal(starts(TWO)), chromes.asked(TWO)!.id === id]).toEqual(["browser_own_asked", false]);
  }));

  /** nobody knows yet in which conversation that one is */
  const BEGINS: HerdrPane[] = [PANES[0]!, { ...pane(TWO, "w1:t2", "term-b"), agent: "codex" }];
  test("a yes to one whose conversation is not known ends as one is known: it may be another by then, and so may the next", run(async ({ there, chromes, controls, roster, let: lets }) => {
    roster(BEGINS);
    const { panel, key } = await lets(TWO);
    expect([await refusal(controls.act(panel, key, { kind: "screenshot" })), chromes.shown()[0]!.panes]).toEqual(["it did", [TWO]]);
    // that nobody knows it still ends nothing
    roster(BEGINS);
    expect(await refusal(controls.act(panel, key, { kind: "screenshot" }))).toBe("it did");
    roster(PANES);
    expect([await refusal(controls.act(panel, key, { kind: "read" })), chromes.shown()[0]!.panes]).toEqual(["browser_control_ended", []]);
    await until(() => there.open().join() === "0,0");
  }));

  test("nor does such a yes go to one that is known, or a yes to one that is known to one that is not: each is asked for itself", run(async ({ chromes, starts, answers, roster }) => {
    roster(BEGINS);
    expect(await refusal(starts(TWO))).toBe("browser_own_asked");
    await answers(TWO, true);
    roster(PANES);
    expect([await refusal(starts(TWO)), chromes.asked(TWO)?.pane]).toEqual(["browser_own_asked", TWO]);
    await answers(TWO, true);
    roster(BEGINS);
    expect(await refusal(starts(TWO, OTHER))).toBe("browser_own_asked");
    // and that one has its yes still
    roster(PANES);
    expect([await refusal(starts(TWO)), chromes.asked(TWO)]).toEqual(["it did", undefined]);
  }));

  test("a no is told at once for a while, and it asks again after that. What it had by an earlier yes ends, too", run(async ({ there, chromes, controls, starts, answers, roster, let: lets }) => {
    const { panel, key } = await lets(ONE);
    roster(its(talks("another")));
    expect(await Promise.all([refusal(starts(ONE)), answers(ONE, false)])).toEqual(["browser_own_refused", true]);
    expect([await refusal(starts(ONE)), chromes.asked(ONE), chromes.shown()[0]!.panes]).toEqual(["browser_own_refused", undefined, []]);
    expect(await refusal(controls.act(panel, key, { kind: "read" }))).toBe("browser_control_ended");
    await until(() => there.open().join() === "0,0");
    for (const end = Date.now() + 5_000; await refusal(starts(ONE)) === "browser_own_refused";) {
      if (Date.now() > end) throw new Error("the no holds still");
      await Bun.sleep(2);
    }
    expect(chromes.asked(ONE)?.pane).toBe(ONE);
  }, { no: 60 }));

  test("a no holds against an agent that asks by itself: once they say something to it, they are asked again", run(async ({ chromes, starts, answers }) => {
    expect(await Promise.all([refusal(starts(ONE)), answers(ONE, false)])).toEqual(["browser_own_refused", true]);
    // that was said to another one
    chromes.typed(TWO);
    expect([await refusal(starts(ONE)), chromes.asked(ONE)]).toEqual(["browser_own_refused", undefined]);
    chromes.typed(ONE);
    expect(await Promise.all([refusal(starts(ONE)), answers(ONE, true)])).toEqual(["it did", true]);
    // a question that is asked still stays, and so does a yes
    chromes.typed(ONE);
    expect([await refusal(starts(ONE, OTHER)), await refusal(starts(TWO, "https://third.test/")), chromes.typed(TWO), chromes.asked(TWO)]).toMatchObject(["it did", "browser_own_asked", undefined, { pane: TWO }]);
  }));

  test("nothing says that a page of theirs was opened which was not: it was asked for, refused, or taken back", run(async ({ there, chromes, controls, panels, panelOf, starts, answers, let: lets, id }) => {
    const said = () => panels.openedByAgent(ONE);
    expect([await refusal(starts(ONE)), said()]).toEqual(["browser_own_asked", undefined]);
    await answers(ONE, false);
    expect([await refusal(starts(ONE)), said()]).toEqual(["browser_own_refused", undefined]);
    chromes.typed(ONE);
    expect([await refusal(starts(ONE, "http://localhost:7317/")), said()]).toEqual(["browser_own_address", undefined]);
    await lets(ONE);
    // while it works there that says so itself
    expect([controls.drivenBy(ONE)?.url, said()]).toEqual([SHOP, undefined]);
    chromes.forbids(id, ONE);
    expect([controls.drivenBy(ONE), said()]).toEqual([undefined, undefined]);
    there.is.open = false;
    chromes.leaves(id);
    expect([await refusal(starts(ONE)), said()]).toEqual(["browser_own_none", undefined]);
    // one that it opens for them to look at is
    await panelOf(ONE, OTHER);
    expect(said()?.url).toBe(OTHER);
  }));

  test("nobody answers for long: the question goes, and the agent comes with a new one", run(async ({ chromes, starts }) => {
    expect(await refusal(starts(ONE))).toBe("browser_own_asked");
    const { id } = chromes.asked(ONE)!;
    await until(() => chromes.asked(ONE) === undefined);
    expect([chromes.answers(id, true), chromes.shown()[0]!.panes]).toEqual([false, []]);
    expect([await refusal(starts(ONE)), chromes.asked(ONE)!.id === id]).toEqual(["browser_own_asked", false]);
  }, { answer: 10, stands: 60 }));

  test("for a PC or a network of theirs nobody is even asked, and the page does not go there either", run(async ({ there, chromes, controls, starts, let: lets }) => {
    const near = ["http://localhost:7317/", "http://192.168.0.1/", "https://app.ovis.sh/"];
    for (const url of near) expect([url, await refusal(starts(ONE, url)), chromes.asked(ONE)]).toEqual([url, "browser_own_address", undefined]);
    const { panel, key } = await lets(ONE);
    for (const url of near) expect([url, await refusal(controls.act(panel, key, { kind: "navigate", url }))]).toEqual([url, "browser_own_address"]);
    expect([there.ours(), await refusal(controls.act(panel, key, { kind: "navigate", url: OTHER }))]).toEqual([["about:blank", SHOP], "it did"]);
    // its name says nothing of that: it is found out there, and no page of it is left
    expect(await refusal(starts(ONE, NEAR))).toBe("browser_own_address");
    await until(() => there.ours().join() === ["about:blank", OTHER].join());
  }));

  for (const [what, goes] of [
    ["by itself", async ({ there, controls, key, panel }) => {
      there.leads(PLAIN);
      await until(() => controls.beside(ONE) === undefined);
      return controls.act(panel, key, { kind: "read" });
    }],
    ["as the agent has it go there", ({ controls, key, panel }) => controls.act(panel, key, { kind: "navigate", url: PLAIN })],
    ["as the agent begins there", ({ starts }) => starts(ONE, PLAIN)],
  ] satisfies [string, (given: Awaited<ReturnType<typeof ovis>> & { panel: string; key: string }) => Promise<unknown>][]) {
    test(`a page that gets to a PC of theirs ${what}, though its name led to a site, is closed: the agent hears that it is not to go there again, whoever looks why, and the yes holds`, run(async (given) => {
      const { there, controls, is, starts, let: lets } = given, { panel, key } = await lets(ONE);
      there.is.gets = "192.168.0.9";
      await expect(goes({ ...given, panel, key })).rejects.toMatchObject({ code: "browser_control_ended", message: BROWSER_CONTROL_END_REASONS.ownStrayed });
      expect([controls.endedBeside(ONE), is()!.panes]).toEqual([{ chrome: "MacBook", why: "near" }, [ONE]]);
      await until(() => !there.ours().includes(PLAIN));
      // it may go on elsewhere, there too once that is a site again
      expect(await refusal(starts(ONE, OTHER))).toBe("it did");
      there.is.gets = "93.184.215.14";
      expect([await refusal(starts(ONE, PLAIN)), there.ours().at(-1)]).toEqual(["it did", PLAIN]);
    }));
  }

  test("it goes on in a page of before only where it may still, and a page of Ovis's own browser is not opened in its place", run(async ({ there, chromes, controls, let: lets, id }) => {
    const { panel, key } = await lets(ONE);
    controls.endByAgent(panel, key);
    expect((await controls.start(panel, ONE)).control).toMatchObject({ profile: "own", url: SHOP });
    chromes.forbids(id, ONE);
    await until(() => there.ours().length === 0);
    // asked without `own` it wants Ovis's browser, and says so
    expect(await refusal(controls.start(panel, ONE, { own: true }))).toBe("browser_own_asked");
  }));
});

describe("a second agent", () => {
  test("has to ask for itself, and does not get at the page of the first", run(async ({ there, chromes, controls, panels, starts, answers, let: lets, id }) => {
    // the question of the first stands for its page alone
    expect(await refusal(starts(ONE))).toBe("browser_own_asked");
    const [asked] = panels.list();
    const opens = async (pane: string) => (await panels.open({ machineId: "local", paneId: pane, url: SHOP, agentPane: pane })).id === asked!.id;
    expect([await opens(TWO), await opens(ONE)]).toEqual([false, true]);
    const one = await lets(ONE);
    expect(chromes.asked(TWO)).toBeUndefined();
    // the same page of the same Ovis, by its panel
    await panels.open({ machineId: "local", paneId: TWO, url: SHOP });
    expect(await refusal(controls.start(one.panel, TWO, { own: true }))).toBe("browser_control_held");
    expect(await refusal(controls.act(one.panel, "a guess", { kind: "read" }))).toBe("browser_control_not_yours");
    expect([await refusal(starts(TWO, OTHER)), there.ours()]).toEqual(["browser_own_asked", ["about:blank", SHOP]]);
    await answers(TWO, true);
    const two = await starts(TWO, OTHER);
    expect([chromes.shown()[0]!.panes, there.ours()]).toEqual([[ONE, TWO], ["about:blank", SHOP, OTHER]]);
    // the one that goes takes nothing of the other's with it
    chromes.forbids(id, ONE);
    await until(() => there.ours().length === 2);
    expect([await refusal(controls.act(one.panel, one.key, { kind: "screenshot" })), await refusal(controls.act(two.panel, two.key, { kind: "screenshot" }))]).toEqual(["browser_control_ended", "it did"]);
    expect([chromes.shown()[0]!.panes, there.ours()]).toEqual([[TWO], ["about:blank", OTHER]]);
  }));
});

/** What ends it: the agent hears why, its tab is closed there, and with the last one the way there goes. */
describe("it ends", () => {
  type Given = Awaited<ReturnType<typeof ovis>> & { id: string };
  /** `told`: why, to whoever sees that no page is there any more */
  type Ends = [string, (given: Given) => unknown, keyof typeof BROWSER_CONTROL_END_REASONS, { is?: object | undefined; ours?: string[]; told?: "there" | "closed" }?];
  for (const [what, ends, why, more = {}] of [
    ["as the person takes it back", ({ chromes, id }) => chromes.forbids(id, ONE), "ownTaken"],
    ["as they disconnect their Chrome", ({ chromes, id }) => chromes.leaves(id), "ownDisconnected", { is: undefined }],
    ["with another conversation of that agent", ({ roster }) => roster(its(talks("another"))), "ownTaken"],
    ["with another agent in that pane", ({ roster }) => roster(its(talks("one", "codex"))), "ownTaken"],
    ["with the pane", ({ roster }) => roster([PANES[1]!]), "paneClosed"],
    ["with the runtime, which gives its ids out anew", ({ roster }) => roster(PANES, "life-2"), "ownTaken"],
    ["as they close the window there", ({ there }) => there.closesWindow(), "ownClosed", { told: "there" }],
    ["by \"Cancel\" in Chrome's own bar", ({ there }) => there.cancels(), "ownClosed", { told: "there", ours: [] }],
    ["as they disconnect it there", ({ there }) => there.disconnects(), "ownClosed", { told: "there", ours: ["about:blank", SHOP] }],
    ["with that Chrome", ({ there }) => there.quits(), "ownClosed", { told: "closed", is: { is: "away", why: "closed" } }],
    ["as they close the window there while the way to it is cut", ({ there }) => { there.loses(); there.closesWindow(); there.is.reached = true; }, "ownClosed", { told: "there" }],
  ] satisfies Ends[] as Ends[]) {
    test(what, run(async (given) => {
      const { there, controls, is, let: lets, starts } = given, { panel, key } = await lets(ONE);
      ends(given);
      await until(() => controls.beside(ONE) === undefined);
      expect(controls.endedBeside(ONE)).toEqual(more.told === undefined ? undefined : { chrome: "MacBook", why: more.told });
      await expect(controls.act(panel, key, { kind: "read" })).rejects.toMatchObject({ code: "browser_control_ended", message: BROWSER_CONTROL_END_REASONS[why] });
      await until(() => there.open().join() === "0,0");
      expect(there.ours()).toEqual(more.ours ?? []);
      if ("is" in more && !more.is) return expect([is(), await refusal(starts(ONE))]).toEqual([undefined, "browser_own_none"]);
      await until(() => is()!.panes.length === 0);
      expect(is()).toMatchObject(more.is ?? { is: "ready" });
      // the next page is asked for anew
      if (what !== "with the pane") expect(await refusal(starts(ONE))).toBe("browser_own_asked");
    }));
  }

  test("not with an agent that has left its pane for a moment, nor with one that is not known just then", run(async ({ controls, roster, is, let: lets }) => {
    const { panel, key } = await lets(ONE);
    for (const panes of [[pane(ONE, "w1:t1", "term-a"), PANES[1]!], its({ agent_session: null }), [{ ...PANES[0]!, pane_id: "w1:p9" }, PANES[1]!], PANES]) roster(panes as HerdrPane[]);
    expect([await refusal(controls.act(panel, key, { kind: "screenshot" })), is()!.panes]).toEqual(["it did", [ONE]]);
  }));

  test("not where the roster has another name for its conversation than this server has itself, but with another one of those", async () => {
    // as Herdr's own hooks for these two name it
    for (const [agent, session, own] of [
      ["agy", (value: string) => ({ kind: "id" as const, source: "herdr:antigravity_cli", value }), (value: string) => ["term-a", "agy", value]],
      ["pi", (value: string) => ({ kind: "path" as const, source: "herdr:pi", value: `/sessions/${value}.jsonl` }), (value: string) => ["term-a", "pi", "id", `sum of ${value}`, "a branch"]],
    ] as const) {
      let inIt = "one";
      const names = (value: string): HerdrPane[] => { inIt = value; return its({ agent, agent_session: { agent, ...session(value) } }); };
      await run(async ({ controls, roster, is, starts, let: lets }) => {
        roster(names("one"));
        const { panel, key } = await lets(ONE);
        for (let nth = 0; nth < 3; nth += 1) roster(names("one"));
        expect([agent, await refusal(controls.act(panel, key, { kind: "screenshot" })), is()!.panes, await refusal(starts(ONE, OTHER))]).toEqual([agent, "it did", [ONE], "it did"]);
        roster(names("another"));
        expect([agent, await refusal(controls.act(panel, key, { kind: "screenshot" })), is()!.panes, await refusal(starts(ONE))]).toEqual([agent, "browser_control_ended", [], "browser_own_asked"]);
      }, {}, { looks: async () => JSON.stringify(own(inIt)) })();
    }
  });

  test("not by a roster of before the yes: that has the conversation of before still", run(async ({ controls, roster, is, let: lets }) => {
    const { panel, key } = await lets(ONE);
    roster(its(talks("the one before")));
    expect([await refusal(controls.act(panel, key, { kind: "screenshot" })), is()!.panes]).toEqual(["it did", [ONE]]);
    // but once that cannot be so any more
    await until(() => is()!.panes.length === 0);
    expect(await refusal(controls.act(panel, key, { kind: "screenshot" }))).toBe("browser_control_ended");
  }, { lags: 100 }));

  test("while they have the page: it stays theirs, and the agent hears that it may not go on", run(async ({ there, chromes, controls, let: lets, id }) => {
    const { panel, key } = await lets(ONE);
    controls.take(panel);
    chromes.forbids(id, ONE);
    expect(controls.beside(ONE)).toMatchObject({ taken: true, driven: false });
    await expect(controls.act(panel, key, { kind: "read" })).rejects.toMatchObject({ code: "browser_control_ended", message: BROWSER_CONTROL_END_REASONS.ownTaken });
    expect(there.ours()).toEqual(["about:blank", SHOP]);
    // it does not come back to it either as they give it back
    controls.handBack(panel);
    expect(await refusal(controls.start(panel, ONE))).toBe("browser_own_asked");
    controls.close(panel);
    await until(() => there.open().join() === "0,0");
  }));
});

describe("the way to that Chrome is cut, or its computer falls asleep", () => {
  for (const [what, goes, back] of [
    ["cut", (there: Computer) => { there.loses(); }, (there: Computer) => { there.is.reached = true; }],
    ["asleep", (there: Computer) => { there.sleeps(); }, (there: Computer) => { there.wakes(); }],
  ] as const) test(`${what}: the agent is told, and goes on in the page as it is once it is back, with no other yes`, run(async ({ there, controls, starts, is, let: lets }) => {
    const { panel, key } = await lets(ONE), before = there.handed.length;
    goes(there);
    await until(() => is()!.why === "silent");
    expect([await refusal(controls.act(panel, key, { kind: "read" })), await refusal(starts(ONE, OTHER)), controls.beside(ONE)?.own?.away, is()]).toMatchObject(["browser_own_away", "browser_own_away", true, { why: "silent", panes: [ONE] }]);
    // no other browser takes its place, and no other window comes
    expect(there.handed).toHaveLength(before);
    back(there);
    await until(() => is()!.is === "ready");
    expect(await controls.act(panel, key, { kind: "navigate", url: OTHER })).toMatchObject({ url: OTHER });
    expect([is()!.panes, there.ours()]).toEqual([[ONE], ["about:blank", OTHER]]);
  }));

  test("for too long: nobody waits for the page any more, and whoever looks is told why, until there is another one", run(async ({ there, controls, is, starts, let: lets }) => {
    await lets(ONE);
    there.loses();
    await until(() => controls.beside(ONE) === undefined);
    expect([controls.endedBeside(ONE), controls.endedBeside(TWO), is()]).toMatchObject([{ chrome: "MacBook", why: "away" }, undefined, { is: "away", why: "silent", panes: [ONE] }]);
    there.is.reached = true;
    await starts(ONE);
    expect(controls.endedBeside(ONE)).toBeUndefined();
  }, { gives: 30 }));

  test("for too long, and they close the window there meanwhile: nothing opens there anew before they are asked again", run(async ({ there, chromes, controls, starts, answers, let: lets }) => {
    await lets(ONE);
    there.loses();
    await until(() => controls.beside(ONE) === undefined);
    there.closesWindow();
    there.is.reached = true;
    expect([await refusal(starts(ONE)), there.ours(), chromes.shown()[0]]).toMatchObject(["browser_own_asked", [], { is: "ready", panes: [] }]);
    expect(await Promise.all([refusal(starts(ONE)), answers(ONE, true)])).toEqual(["it did", true]);
  }, { gives: 30 }));

  test("for too long, and they have closed the window there: a page that they press for themselves opens at once, and each yes is over all the same", run(async ({ there, controls, is, id, let: lets }) => {
    await lets(ONE);
    there.loses();
    await until(() => controls.beside(ONE) === undefined);
    there.closesWindow();
    there.is.reached = true;
    await controls.openBeside(TWO, OTHER, id);
    expect([there.ours(), is()]).toMatchObject([["about:blank", OTHER], { is: "ready", panes: [] }]);
  }, { gives: 30 }));

  test("for too long, and they have closed the window there: one that they let in only after that is let in, and they are not asked twice", run(async ({ there, controls, is, starts, answers, let: lets }) => {
    await lets(ONE);
    there.loses();
    await until(() => controls.beside(ONE) === undefined);
    there.closesWindow();
    there.is.reached = true;
    expect(await Promise.all([refusal(starts(TWO, OTHER)), answers(TWO, true)])).toEqual(["it did", true]);
    expect([there.ours(), is()]).toMatchObject([["about:blank", OTHER], { is: "ready", panes: [TWO] }]);
  }, { gives: 30 }));

  test("a page may be ended meanwhile", run(async ({ there, controls, is, let: lets }) => {
    const { panel, key } = await lets(ONE);
    there.loses();
    await until(() => is()!.is === "away");
    controls.endByAgent(panel, key);
    controls.close(panel);
    there.is.reached = true;
    await until(() => there.open().join() === "0,0" && there.ours().length === 0);
  }));
});

describe("what is kept of it", () => {
  test("a restart of Ovis leaves it connected, and ends its pages and each yes, which is written down nowhere: they are asked once more. The key goes nowhere but to that computer", () => withTempDir("ovis-own-", async (dir) => {
    const there = new Computer(), before = await ovis(dir, { there }), id = await before.connects();
    const { control } = await before.let(ONE);
    await before.stops();
    expect([there.ours(), there.open()]).toEqual([[], [0, 0]]);
    const path = join(dir, OWN_CHROMES_FILE), { key } = there.is;
    expect([statSync(path).mode & 0o777, readFileSync(path, "utf8").includes(key), readFileSync(path, "utf8").includes(PANES[0]!.terminal_id!)]).toEqual([0o600, true, false]);
    const after = await ovis(dir, { there });
    after.chromes.observe();
    expect(after.chromes.shown()).toEqual([{ id, name: "MacBook", is: "ready", panes: [] }]);
    expect(await refusal(after.starts(ONE))).toBe("browser_own_asked");
    await after.answers(ONE, true);
    expect(await refusal(after.starts(ONE))).toBe("it did");
    expect(JSON.stringify([control, after.chromes.shown(), await after.chromes.computers()])).not.toContain(key);
    await after.stops();
  }));

  test("a yes that they take back while the disk is full does not hold again after a restart", () => withTempDir("ovis-own-", async (dir) => {
    const there = new Computer(), before = await ovis(dir, { there }), id = await before.connects();
    await before.let(ONE);
    const full = spyOn(privateStateFs, "openSync").mockImplementation(() => { throw new Error("ENOSPC: no space left on device"); });
    try {
      expect(before.chromes.forbids(id, ONE)).toBe(true);
      await before.stops();
    } finally { full.mockRestore(); }
    const after = await ovis(dir, { there });
    after.chromes.observe();
    expect([after.is()!.panes, await refusal(after.starts(ONE))]).toEqual([[], "browser_own_asked"]);
    await after.stops();
  }));

  test("nothing of one that is not connected yet, and nothing of one that they have disconnected", () => withTempDir("ovis-own-", async (dir) => {
    const { chromes, there, connects, stops } = await ovis(dir), path = join(dir, OWN_CHROMES_FILE);
    void chromes.begins(AT);
    await until(() => there.handed.length === 1);
    expect(existsSync(path)).toBe(false);
    chromes.leaves(chromes.shown()[0]!.id);
    there.handed.length = 0;
    const id = await connects();
    expect(readFileSync(path, "utf8")).toContain(there.is.key);
    chromes.leaves(id);
    await stops();
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ chromes: [] });
  }));

  test("nor is the key left there where they disconnect it after a restart", () => withTempDir("ovis-own-", async (dir) => {
    const there = new Computer(), before = await ovis(dir, { there }), id = await before.connects(), path = join(dir, OWN_CHROMES_FILE);
    await before.stops();
    const after = await ovis(dir, { there });
    expect([readFileSync(path, "utf8").includes(there.is.key), after.chromes.leaves(id)]).toEqual([true, true]);
    await after.stops();
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ chromes: [] });
  }));

  test("nor where the disk is full as they do that: the file goes then, and the key with it", () => withTempDir("ovis-own-", async (dir) => {
    const there = new Computer(), before = await ovis(dir, { there }), id = await before.connects(), path = join(dir, OWN_CHROMES_FILE);
    const full = spyOn(privateStateFs, "openSync").mockImplementation(() => { throw new Error("ENOSPC: no space left on device"); });
    try {
      expect([existsSync(path), before.chromes.leaves(id), existsSync(path)]).toEqual([true, true, false]);
      await before.stops();
    } finally { full.mockRestore(); }
    const after = await ovis(dir, { there });
    expect(after.chromes.shown()).toEqual([]);
    await after.stops();
  }));

  test("where the key cannot even be taken away that is not said to be done: no agent works there any more all the same, and they press it again", () => withTempDir("ovis-own-", async (dir) => {
    const { there, chromes, controls, starts, connects, stops, let: lets } = await ovis(dir), id = await connects(), path = join(dir, OWN_CHROMES_FILE), { panel, key } = await lets(ONE);
    // something is in the way that can neither be replaced nor removed as a file is
    rmSync(path);
    mkdirSync(path);
    expect(() => chromes.leaves(id)).toThrow();
    expect([chromes.shown(), await refusal(controls.act(panel, key, { kind: "read" })), await refusal(starts(ONE))]).toEqual([[{ id, name: "MacBook", is: "ready", panes: [] }], "browser_control_ended", "browser_own_asked"]);
    rmdirSync(path);
    expect([chromes.leaves(id), chromes.shown(), await refusal(starts(ONE))]).toEqual([true, [], "browser_own_none"]);
    await stops();
    expect([JSON.parse(readFileSync(path, "utf8")), there.ours(), there.open()]).toEqual([{ chromes: [] }, [], [0, 0]]);
  }));

  test("a file that says something else is left out, and connecting it begins anew", () => withTempDir("ovis-own-", async (dir) => {
    writeFileSync(join(dir, OWN_CHROMES_FILE), "{ \"chromes\": [{ \"id\": 1 }] }", { mode: 0o600 });
    const { warn } = console, said: unknown[] = [];
    console.warn = (...given) => { said.push(...given); };
    try {
      const { chromes, connects, stops } = await ovis(dir);
      expect([chromes.shown(), said.length]).toEqual([[], 1]);
      await connects();
      await stops();
    } finally { console.warn = warn; }
  }));
});

test("nothing is begun for a device that is let in no more by the time that the computers are known, nor by a server that stops", () => withTempDir("ovis-own-", async (dir) => {
  let known = Promise.withResolvers<void>();
  const { chromes, there, stops } = await ovis(dir, { computers: () => known.promise }), access = new AbortController(), first = chromes.begins(AT, access.signal);
  access.abort();
  known.resolve();
  expect([await first, chromes.shown(), there.asked]).toEqual([null, [], []]);
  known = Promise.withResolvers();
  const second = chromes.begins(AT, new AbortController().signal);
  await stops();
  known.resolve();
  expect([await second, chromes.shown(), there.asked]).toEqual([null, [], []]);
}));

test("nor is one gone on with by a server that stops, which is asked still for a moment", () => withTempDir("ovis-own-", async (dir) => {
  const { chromes, there, is, stops } = await ovis(dir);
  there.is.reached = false;
  const id = (await chromes.begins(AT))!;
  await until(() => is()!.is === "stopped");
  await stops();
  there.is.reached = true;
  expect(chromes.again(id)).toBe(true);
  for (let turn = 0; turn < 100; turn += 1) await Promise.resolve();
  expect([there.asked, there.open()]).toEqual([[], [0, 0]]);
}));

test("a computer that this PC does not know is none to connect", () => withTempDir("ovis-own-", async (dir) => {
  const { chromes, stops } = await ovis(dir);
  expect([await chromes.begins("another"), chromes.shown(), chromes.again("no"), chromes.leaves("no"), chromes.forbids("no", ONE)]).toEqual([null, [], false, false, false]);
  await stops();
}));

test("each refusal says to the agent what it can do", () => {
  for (const code of ["browser_own_unsupported", "browser_own_none", "browser_own_asked", "browser_own_refused", "browser_own_away", "browser_own_address"] as const) expect(BROWSER_REFUSALS[code].message.length).toBeGreaterThan(80);
});
