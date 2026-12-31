import { describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { hostname, networkInterfaces, userInfo } from "node:os";
import { join } from "node:path";
import { HEARD, offerIn } from "../../../../packages/browser/bridge.ts";
import { sites } from "../../../../packages/browser/sites.ts";
import { BROWSER_CONTROL_END_REASONS, BROWSER_REFUSALS } from "../../../../packages/protocol/browser-panel.ts";
import { withTempDir } from "../../../../packages/protocol/fs-test-helpers.ts";
import type { HerdrPane } from "../../../../packages/protocol/protocol.ts";
import type { OwnAnswer } from "../../../../packages/wire/v1.ts";
import { privateStateFs } from "../../platform/private-state.ts";
import { loadRelayIdentity } from "../../relay/identity.ts";
import { sshCandidates } from "../machines/ssh-candidates.ts";
import { BrowserControls } from "./browser-control.ts";
import { BrowserPanels, type PanelRefusal } from "./browser-panels.ts";
import { NoChrome, type PersonsChrome, type WAITS } from "./own-chrome.ts";
import { ALWAYS_FILE, OWN_CHROMES_FILE, OwnChromes, PAUSED_FILE } from "./own-chromes.ts";
import { extension, hello, stranger, wayTo } from "./own-bridge.test-helpers.ts";
import { Computer, MINI, until, WARNED } from "./own-computer.test-helpers.ts";
import { door } from "./own-extension.ts";
import { THIS_PC } from "./own-far.ts";
import { ownChromes } from "./own-reached.ts";
import { conversation, pane, pc, talks } from "./roster.test-helpers.ts";

const SHOP = "https://shop.test/", OTHER = "https://other.test/", AT = "their-mac", ONE = "w1:p1", TWO = "w1:p2";
const SOON: Partial<typeof WAITS> = { looks: 2, opens: 300, comes: 200, rests: 20, asks: 5, again: [2], closes: 500, answer: 40, lags: 0, tells: 20 };
/** Two agents, each in a conversation. */
const PANES: HerdrPane[] = [{ ...pane(ONE, "w1:t1", "term-a"), ...talks("one") }, { ...pane(TWO, "w1:t2", "term-b"), ...talks("two", "codex") }];
const its = (more: Partial<HerdrPane>): HerdrPane[] => [{ ...PANES[0]!, ...more }, PANES[1]!];

interface Given { there?: Computer; waits?: Partial<typeof WAITS>; /** what a server confirms itself of who is in a pane */ looks?: typeof conversation; /** it is asked for those that there are */ computers?: () => Promise<void>; /** one may come by itself */ extension?: boolean }
/** An Ovis as its server has it, whose agents may ask for a Chrome of the person's own. The next one of the same folder is that after a restart. */
async function ovis(dir: string, { there = new Computer(), waits = {}, looks = conversation, computers, extension: isOpen = true }: Given = {}) {
  let machines = [pc(PANES)], now = machines, controls: BrowserControls;
  const panels = new BrowserPanels({ stateDir: dir, machines: () => machines });
  const chromes = new OwnChromes({
    stateDir: dir, machines: () => machines, computers: async () => { await computers?.(); return [{ at: AT, name: "MacBook", detail: null }]; }, far: there.far, door, sites: sites(), waits: { ...SOON, ...waits },
    ...isOpen && { bridge: { identity: () => loadRelayIdentity(dir), name: () => "home-pc" } },
    over: (...ends) => { controls.endsOwn(...ends); },
    halts: (chrome) => { controls.haltsOwn(chrome); },
  });
  controls = new BrowserControls({ panels, own: chromes, machines: () => machines, openPage: async () => { throw new Error("nothing opens in Ovis's own browser"); }, localSnapshot: async () => now[0]!.snapshot!, conversation: looks, cdp: true });
  /** a panel for that agent, and its page in the person's own Chrome */
  const panelOf = async (id: string, url = SHOP): Promise<string> => (await panels.open({ machineId: "local", paneId: id, url, agentPane: id })).id;
  const starts = async (id: string, url = SHOP) => { const panel = await panelOf(id, url); return { panel, ...await controls.start(panel, id, { own: true }) }; };
  const answers = async (id: string, said: OwnAnswer | boolean): Promise<boolean> => chromes.answers((await until(() => chromes.asked(id))).id, said === true ? "yes" : said || "no");
  const hears = (given: typeof machines): void => {
    machines = given;
    panels.observe(machines);
    controls.observe();
    chromes.observe();
  };
  return {
    there, panels, chromes, controls, panelOf, starts, answers,
    /** what the one that has the key is told of its page */
    told: async (panel: string, key: string, after?: number) => (await controls.state(panel, after, undefined, true, key)).control,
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
      now = [pc(panes, run)];
      hears(now);
    },
    unread: (): void => { hears([{ ...now[0]!, state: "error" }]); },
    /** the runtime has that already, and the list does not yet */
    begins: (panes: HerdrPane[]): void => { now = [pc(panes)]; },
    /** the list has that still, and the runtime does not any more */
    late: (panes: HerdrPane[]): void => { hears([pc(panes)]); },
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
  /** what they may choose from, where ssh knows those, and whether there is a Chrome on this PC */
  const choice = (hosts: string, { status = null, here = false }: { status?: string | null; here?: boolean } = {}) => withTempDir("ovis-own-", async (dir) => {
    const program = join(dir, "chrome");
    writeFileSync(join(dir, "config"), hosts);
    if (here) writeFileSync(program, "", { mode: 0o755 });
    const own = ownChromes(dir, { list: () => [], listSshCandidates: () => sshCandidates({ sshDir: dir, home: dir, readStatus: async () => status, resolve: async () => [] }) }, () => undefined, { OVIS_OWN_CHROME: program, OVIS_OWN_CHROME_DATA: join(dir, "profiles") }, "linux");
    return own!.computers();
  });
  const tailnet = (...names: string[]): string => JSON.stringify({ BackendState: "Running", Self: { UserID: 1 }, Peer: Object.fromEntries(names.map((name, i) => [name, { DNSName: `${name}.example.ts.net.`, UserID: 1, Online: true, OS: "macOS", TailscaleIPs: [`100.64.0.${i + 1}`] }])) });
  test("of the computers to choose from those that are known to be on stand first, and this PC before all where it has a Chrome", async () => {
    const hosts = "Host build-1 build-2\nHost my-mac\n  HostName 100.64.0.1\nHost build-3\n", status = tailnet("laptop", "studio");
    const all = [{ at: "my-mac", name: "my-mac", detail: "100.64.0.1", on: true }, { at: "studio.example.ts.net", name: "studio", detail: "studio.example.ts.net", on: true }, ...["build-1", "build-2", "build-3"].map((name) => ({ at: name, name, detail: null }))];
    expect(await choice(hosts, { status })).toEqual(all);
    expect(await choice(hosts, { status, here: true })).toEqual([{ at: THIS_PC, name: hostname(), detail: null, here: true, on: true }, ...all]);
    expect(await choice("")).toEqual([]);
  });
  test("one computer stands there once, under each name that ssh has for it: the same user, address and port. Of one that is behind another nobody knows that", async () => {
    const twice = `Host office-mac\n  HostName 100.64.0.1\n  User their\nHost other\n  HostName 100.64.0.1\n  User root\nHost notebook nb\n  HostName 100.64.0.1\n  User their\n  IdentityFile ~/.ssh/mac\nHost box\n  HostName 100.64.0.1\n  User their\n  Port 2222\nHost plain\nHost me\n  HostName plain\n  User ${userInfo().username}\n`;
    const behind = "Host a\n  HostName 10.0.0.5\n  ProxyJump gate\nHost b\n  HostName 10.0.0.5\n  ProxyJump door\n";
    const names = (all: Awaited<ReturnType<typeof choice>>): unknown[] => all.map(({ at, name, detail }) => [at, name, detail]);
    const all = [["office-mac", "office-mac", "notebook, nb, their@100.64.0.1"], ["other", "other", "root@100.64.0.1"], ["box", "box", "their@100.64.0.1"], ["plain", "plain", "me"], ["a", "a", "10.0.0.5"], ["b", "b", "10.0.0.5"]];
    expect(names(await choice(twice + behind))).toEqual(all);
    // and so where its tailnet says that it is on
    expect(names(await choice(twice + behind, { status: tailnet("laptop") }))).toEqual(all);
    // nor does this PC by its own ssh, as it is there by itself
    const { address } = Object.values(networkInterfaces()).flatMap((one) => one ?? [])[0]!;
    expect(names(await choice(`Host itself\n  HostName ${address}\nHost localhost ${hostname()}\nHost root\n  HostName ${address}\n  User ${userInfo().username}-\nHost box\n  HostName ${address}\n  Port 2222\n`))).toEqual([["root", "root", `${userInfo().username}-@${address}`], ["box", "box", address]]);
    // nor is there one that ssh would take for an option, or that stands for this PC here
    expect(names(await choice(`Host ${THIS_PC} -v mac\n  HostName 100.64.0.1\n`))).toEqual([["mac", "mac", "100.64.0.1"]]);
  });
  test("where the key of one of its names is not taken there, or ssh does not know the computer by it, the others are tried: one of them stands there alone", () => withTempDir("ovis-own-", async (dir) => {
    const { PATH } = process.env, bin = join(dir, "bin"), tried = join(dir, "tried"), one = (name: string) => ({ name, destination: name, detail: "their@100.64.0.1", source: "ssh_config" as const, user: "their" });
    mkdirSync(bin);
    writeFileSync(join(bin, "ssh"), `#!/bin/sh
for of; do case $of in 127.0.0.1:0:*) socket=\${of#127.0.0.1:0:} ;; office-mac | nb | notebook | lost) echo $of >> '${tried}'; name=$of ;; esac; done
case $name in office-mac) echo 'their@100.64.0.1: Permission denied (publickey).' >&2; exit 255 ;; nb) echo 'Host key verification failed.' >&2; exit 255 ;; lost) echo 'ssh: connect to host 100.64.0.1 port 22: Operation timed out' >&2; exit 255 ;; esac
echo "Allocated port 4711 for remote forward to $socket:-2" >&2
exec /bin/sh
`, { mode: 0o755 });
    process.env["PATH"] = `${bin}:${PATH}`;
    try {
      for (const [names, why, ...asked] of [[["office-mac", "nb", "notebook"], "none", "office-mac", "nb", "notebook"], [["office-mac", "nb"], "key", "office-mac", "nb"], [["lost", "notebook"], "silent", "lost"], [["office-mac", THIS_PC], "key", "office-mac"]] as const) {
        rmSync(tried, { force: true });
        const own = ownChromes(dir, { list: () => [], listSshCandidates: async () => names.map(one) }, () => undefined, { OVIS_OWN_CHROME: "/nowhere/chrome", OVIS_OWN_CHROME_DATA: "/nowhere" }, "linux")!;
        await own.begins(names[0]);
        await until(() => own.shown()[0]!.is === "stopped");
        expect([own.shown()[0]!.why, readFileSync(tried, "utf8").trim().split("\n")]).toEqual([why, asked]);
        await own.stop();
      }
    } finally { process.env["PATH"] = PATH; }
  }));
  test("a trial says both where its Chrome is and where that has its profiles: with one of them alone, or empty, it would come into the person's own", () => withTempDir("ovis-own-", async (dir) => {
    const given = (OVIS_OWN_CHROME?: string, OVIS_OWN_CHROME_DATA?: string) => (): unknown => ownChromes(dir, { list: () => [], listSshCandidates: async () => [] }, () => undefined, { OVIS_OWN_CHROME, OVIS_OWN_CHROME_DATA }, "linux");
    for (const [program, data] of [["/trial/chrome", undefined], [undefined, "/trial/profiles"], ["/trial/chrome", ""], ["", "/trial/profiles"], ["", ""]]) expect(given(program, data)).toThrow("given together");
    expect([given(), given("/trial/chrome", "/trial/profiles")].map((has) => has() !== undefined)).toEqual([true, true]);
  }));
  test("Windows offers the extension only, without looking at SSH or local profiles", () => withTempDir("ovis-own-", async (dir) => {
    const own = ownChromes(dir, { list: () => [], listSshCandidates: async () => { throw new Error("unexpected SSH"); } }, () => undefined, {}, "win32")!;
    try {
      expect([own.extension, own.browsers, await own.computers(), await own.begins("localhost")]).toEqual([true, [], [], null]);
      const offer = await own.offers();
      expect(own.withdraws(offer.chrome)).toBe(true);
    } finally { await own.stop(); }
  }));
  test("Windows without the extension has no path to a person's Chrome", () => withTempDir("ovis-own-", async (dir) => {
    const own = ownChromes(dir, { list: () => [], listSshCandidates: async () => [] }, () => undefined, { OVIS_OWN_CHROME_EXTENSION: "0" }, "win32"), machines = [pc(PANES)], panels = new BrowserPanels({ stateDir: dir, machines: () => machines });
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
    expect(asked).toMatchObject({ kind: "question", pane: ONE, tool: "my Chrome", topic: "MacBook", about: SHOP, options: [{ id: "yes", label: "Yes" }, { id: "always", label: "Yes, always" }, { id: "no", label: "No" }] });
    expect(asked.anew).toBeUndefined();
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

  test("a yes between two of its calls holds, also where its conversation is not known", run(async ({ controls, chromes, panelOf, answers, starts, roster }) => {
    const panel = await panelOf(ONE);
    expect(await refusal(controls.start(panel, ONE, { own: true }))).toBe("browser_own_asked");
    await answers(ONE, true);
    await controls.start(panel, ONE, { own: true });
    expect([await refusal(starts(ONE, OTHER)), chromes.asked(ONE)]).toEqual(["it did", undefined]);
    roster([PANES[0]!, { ...pane(TWO, "w1:t2", "term-b"), agent: "agy" }]);
    const next = "https://third.test/";
    expect(await refusal(starts(TWO, next))).toBe("browser_own_asked");
    // which that one is told
    expect(chromes.asked(TWO)).toMatchObject({ pane: TWO, anew: true });
    await answers(TWO, true);
    expect([await refusal(starts(TWO, next)), chromes.asked(TWO)]).toEqual(["it did", undefined]);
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

  test("one that has just begun is known by its conversation only as it asks again: a yes is for all of that by then, and a press on what they were asked before is none", run(async ({ chromes, starts, answers, roster, is }) => {
    const begins = (): void => roster([PANES[0]!, { ...pane(TWO, "w1:t2", "term-b"), agent: "codex" }]);
    begins();
    expect(await refusal(starts(TWO))).toBe("browser_own_asked");
    const { id, anew } = chromes.asked(TWO)!;
    roster(PANES);
    expect([anew, await refusal(starts(TWO)), chromes.asked(TWO)!.anew, chromes.answers(id, "yes"), is()!.panes]).toEqual([true, "browser_own_asked", undefined, false, []]);
    const now = chromes.asked(TWO)!.id;
    // and it is asked only that once more
    expect([await refusal(starts(TWO)), chromes.asked(TWO)!.id]).toEqual(["browser_own_asked", now]);
    await answers(TWO, false);
    begins();
    expect([await refusal(starts(TWO)), chromes.asked(TWO)]).toEqual(["browser_own_refused", undefined]);
    // another one is asked for, whoever was known before
    roster([PANES[0]!, { ...PANES[1]!, ...talks("another", "codex") }]);
    expect([await refusal(starts(TWO)), chromes.asked(TWO)!.id === now]).toEqual(["browser_own_asked", false]);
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
    expect([await refusal(starts(ONE, "https://app.ovis.sh/")), said()]).toEqual(["browser_own_address", undefined]);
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
    expect([chromes.answers(id, "yes"), chromes.shown()[0]!.panes]).toEqual([false, []]);
    expect([await refusal(starts(ONE)), chromes.asked(ONE)!.id === id]).toEqual(["browser_own_asked", false]);
  }, { answer: 10, stands: 60 }));

  test("one that Microsoft's extension connects does not say which tabs are open, nor copies one", run(async ({ controls, panelOf, let: lets }) => {
    await lets(ONE);
    expect([await refusal(controls.tabs(ONE)), await refusal(controls.start(await panelOf(ONE, OTHER), ONE, { own: true, tab: "their-shop" }))]).toEqual(["browser_own_tabs", "browser_own_tabs"]);
  }));

  test("for Ovis itself nobody is even asked, and the page does not go there either. What else stands in their networks opens as any site does", run(async ({ there, chromes, controls, starts, let: lets }) => {
    const never = ["https://app.ovis.sh/pc/1", "https://ovis.sh/"], near = ["http://localhost:3000/", "http://192.168.0.1/", "https://wiki.corp.internal/"];
    for (const url of never) expect([url, await refusal(starts(ONE, url)), chromes.asked(ONE)]).toEqual([url, "browser_own_address", undefined]);
    const { panel, key } = await lets(ONE);
    for (const url of never) expect([url, await refusal(controls.act(panel, key, { kind: "navigate", url }))]).toEqual([url, "browser_own_address"]);
    for (const url of near) expect([url, await refusal(controls.act(panel, key, { kind: "navigate", url })), there.ours().at(-1)]).toEqual([url, "it did", url]);
  }));

  for (const [what, goes] of [
    ["by itself", async ({ there, controls, key, panel }) => {
      there.leads(MINI);
      await until(() => controls.beside(ONE) === undefined);
      return controls.act(panel, key, { kind: "read" });
    }],
    ["as the agent has it go there", ({ controls, key, panel }) => controls.act(panel, key, { kind: "navigate", url: MINI })],
    ["as the agent begins there", ({ starts }) => starts(ONE, MINI)],
  ] satisfies [string, (given: Awaited<ReturnType<typeof ovis>> & { panel: string; key: string }) => Promise<unknown>][]) {
    test(`a page that gets to the Ovis of a PC of theirs ${what} is closed: the agent hears that it is not to go there again, whoever looks why, and the yes holds`, run(async (given) => {
      const { there, controls, is, starts, let: lets } = given, { panel, key } = await lets(ONE);
      await expect(goes({ ...given, panel, key })).rejects.toMatchObject({ code: "browser_control_ended", message: BROWSER_CONTROL_END_REASONS.ownStrayed });
      expect([controls.endedBeside(ONE), is()!.panes]).toEqual([{ chrome: "MacBook", why: "near" }, [ONE]]);
      await until(() => !there.ours().includes(MINI));
      // it may go on elsewhere, and there it is known by now
      expect([await refusal(starts(ONE, OTHER)), await refusal(starts(ONE, `${MINI}settings`))]).toEqual(["it did", "browser_own_address"]);
    }));
  }

  test("a page in whose place Chrome shows a warning of its own, as of a wrong certificate, is closed: only whoever sits there gets past that. The agent hears so, whoever looks why, and the yes holds", run(async ({ there, controls, is, starts, let: lets }) => {
    const { panel, key } = await lets(ONE), reads = () => controls.act(panel, key, { kind: "read" });
    await expect(controls.act(panel, key, { kind: "navigate", url: WARNED })).rejects.toThrow("did not load");
    await refusal(reads());
    await expect(reads()).rejects.toMatchObject({ code: "browser_control_ended", message: BROWSER_CONTROL_END_REASONS.ownWarned });
    expect([controls.endedBeside(ONE), is()!.panes]).toEqual([{ chrome: "MacBook", why: "warned" }, [ONE]]);
    expect([await refusal(starts(ONE, OTHER)), there.ours()]).toEqual(["it did", ["about:blank", OTHER]]);
  }));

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
    // nor where that is by now, and what is done there: whoever asks as an agent says by the key that it is that one
    const told = async (agent: boolean, key?: string) => (await controls.state(one.panel, undefined, undefined, agent, key)).control;
    await controls.act(one.panel, one.key, { kind: "navigate", url: OTHER });
    for (const key of [undefined, "a guess"]) expect(await told(true, key)).toMatchObject({ profile: "own", holder: "agent", url: "", title: "", last_action: null });
    for (const its of [await told(false), await told(true, one.key)]) expect(its).toMatchObject({ profile: "own", holder: "agent", url: OTHER, last_action: { kind: "navigate" } });
    await controls.act(one.panel, one.key, { kind: "navigate", url: SHOP });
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

  test("not by a roster of before the yes: that has the conversation of before still", run(async ({ controls, late, is, let: lets }) => {
    // Opening a Chrome and taking the screenshot can themselves outlast the grace period on a busy runner.
    const realNow = Date.now, before = realNow();
    let held = true;
    using _clock = spyOn(Date, "now").mockImplementation(() => held ? before : realNow());
    const { panel, key } = await lets(ONE);
    late(its(talks("the one before")));
    expect([await refusal(controls.act(panel, key, { kind: "screenshot" })), is()!.panes]).toEqual(["it did", [ONE]]);
    // Let the scheduled roster check expire the grant without another observation.
    held = false;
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

/** A conversation may be over, and what it has begun goes on. */
describe("before each thing that an agent does there it is looked at who is in its pane", () => {
  const types = { kind: "type", text: "a" } as const;
  /** nobody can tell in which conversation that one is, but whether it is in a turn */
  const turn = (agent_status: HerdrPane["agent_status"]): HerdrPane[] => [PANES[0]!, { ...pane(TWO, "w1:t2", "term-b"), agent: "codex", agent_status }];

  test("another conversation, of which the list does not say so yet: nothing more is done there, and the page closes", run(async ({ there, controls, begins, starts, is, let: lets }) => {
    const { panel, key } = await lets(ONE);
    expect([await refusal(controls.act(panel, key, types)), there.pressed > 0]).toEqual(["it did", true]);
    const { pressed } = there;
    begins(its(talks("another")));
    await expect(controls.act(panel, key, types)).rejects.toMatchObject({ code: "browser_control_ended", message: BROWSER_CONTROL_END_REASONS.ownTaken });
    expect([there.pressed, is()!.panes, controls.beside(ONE)]).toEqual([pressed, [], undefined]);
    await until(() => there.open().join() === "0,0");
    expect(await refusal(starts(ONE))).toBe("browser_own_asked");
  }));

  for (const [what, next] of [["conversation", talks("another")], ["agent", { agent: "codex", agent_session: null }]] as const) {
    test(`a yes to another ${what} is none for what the one before has open there: that page closes, though it has done nothing there since`, run(async ({ there, controls, begins, is, let: lets }) => {
      const { panel, key } = await lets(ONE);
      begins(its(next));
      const now = await lets(ONE, OTHER), { pressed } = there;
      await expect(controls.act(panel, key, types)).rejects.toMatchObject({ code: "browser_control_ended", message: BROWSER_CONTROL_END_REASONS.ownTaken });
      expect([there.pressed, is()!.panes, await refusal(controls.act(now.panel, now.key, types))]).toEqual([pressed, [ONE], "it did"]);
      await until(() => there.ours().join() === ["about:blank", OTHER].join());
    }));
  }

  for (const [when, waits] of [["asks where that page is", false], ["waits to hear what changes there", true]] as const) {
    test(`another conversation, as the one before ${when}: that is told nothing of it any more, and the page closes`, run(async ({ there, controls, begins, told, is, let: lets }) => {
      const { panel, key } = await lets(ONE), { seq, control } = await controls.state(panel, undefined, undefined, true, key);
      expect(control).toMatchObject({ holder: "agent", url: SHOP, title: "its title" });
      const waiting = waits ? told(panel, key, seq) : undefined;
      begins(its(talks("another")));
      if (waits) there.leads(OTHER);
      expect([await (waiting ?? told(panel, key)), is()!.panes, controls.beside(ONE)]).toEqual([null, [], undefined]);
    }));
  }

  test("nobody can tell who asks where that page is: they hear who has it alone, and nobody is asked for that", run(async ({ there, chromes, roster, told, answers, controls, let: lets }) => {
    const all = { profile: "own", holder: "agent", url: SHOP, title: "its title" }, nothing = { profile: "own", holder: "agent", url: "", title: "", last_action: null };
    const one = await lets(ONE);
    roster(its({ agent_session: null }));
    expect([await told(one.panel, one.key), chromes.asked(ONE), there.ours()]).toMatchObject([nothing, undefined, ["about:blank", SHOP]]);
    roster(turn("working"));
    expect(await told(one.panel, one.key)).toMatchObject(all);
    // nor in the next turn of one that is never known, before they have said so again
    const two = await lets(TWO);
    expect(await told(two.panel, two.key)).toMatchObject(all);
    roster(turn("idle"));
    roster(turn("working"));
    expect([await told(two.panel, two.key), chromes.asked(TWO)]).toMatchObject([nothing, undefined]);
    expect(await Promise.all([refusal(controls.act(two.panel, two.key, types)), answers(TWO, true)])).toEqual(["it did", true]);
    expect(await told(two.panel, two.key)).toMatchObject(all);
  }, { answer: 5_000 }));

  test("another conversation, as the one before hands the page to them with words of its own: they get no such page, and it closes", run(async ({ controls, begins, is, let: lets }) => {
    const { panel, key } = await lets(ONE);
    begins(its(talks("another")));
    await expect(controls.handOver(panel, key, "Sign in, please")).rejects.toMatchObject({ code: "browser_control_ended", message: BROWSER_CONTROL_END_REASONS.ownTaken });
    expect([is()!.panes, controls.beside(ONE)]).toEqual([[], undefined]);
  }));

  test("another conversation, as the one before says that it is done with the page: that closes, and does not stay for the next one", run(async ({ controls, begins, is, let: lets }) => {
    const { panel, key } = await lets(ONE);
    begins(its(talks("another")));
    controls.endByAgent(panel, key);
    await until(() => controls.beside(ONE) === undefined, 500);
    expect(is()!.panes).toEqual([]);
  }));

  for (const [what, does] of [
    ["reads there", ({ controls }, { panel, key }) => controls.act(panel, key, { kind: "read" })],
    ["clicks something that is not there", ({ controls }, { panel, key }) => controls.act(panel, key, { kind: "click", selector: "#pay" })],
    ["has another page opened", ({ starts }) => starts(ONE, OTHER)],
  ] satisfies [string, (given: Awaited<ReturnType<typeof ovis>>, page: { panel: string; key: string }) => Promise<unknown>][]) {
    test(`another conversation begins while the one before ${what}: nobody is told what came of that, and its pages close`, () => {
      // right after it was looked who is there, for that
      let then: (() => void) | undefined;
      return run(async (given) => {
        const { there, begins, is, let: lets } = given, page = await lets(ONE);
        then = () => { begins(its(talks("another"))); };
        await expect(does(given, page)).rejects.toMatchObject({ code: "browser_control_ended", message: BROWSER_CONTROL_END_REASONS.ownTaken });
        expect(is()!.panes).toEqual([]);
        await until(() => there.open().join() === "0,0");
      }, {}, { looks: async (...given) => conversation(...given).finally(() => { then?.(); }) })();
    });
  }

  test("another conversation, by the time that they say yes to go on for one that nobody could tell: that is none for it", run(async ({ there, controls, chromes, roster, begins, is, let: lets }) => {
    const { panel, key } = await lets(ONE), { pressed } = there;
    roster(its({ agent_session: null }));
    const going = refusal(controls.act(panel, key, types)), { id } = await until(() => chromes.asked(ONE));
    begins(its(talks("another")));
    expect([chromes.answers(id, "yes"), await going, there.pressed, is()!.panes]).toEqual([true, "browser_control_ended", pressed, []]);
  }, { answer: 5_000 }));

  test("the one before, that they go back to: the list had its name still as the next one was let in, and that yes is none for it", () => {
    let inIt = "two";
    return run(async ({ there, controls, is, let: lets }) => {
      const { panel, key } = await lets(ONE), act = () => refusal(controls.act(panel, key, types));
      expect(await act()).toBe("it did");
      const { pressed } = there;
      inIt = "one";
      expect([await act(), there.pressed, is()!.panes]).toEqual(["browser_control_ended", pressed, []]);
    }, {}, { looks: async ({ panes: [first, ...rest], ...more }, id) => conversation({ ...more, panes: [{ ...first!, ...talks(inIt) }, ...rest] }, id) })();
  });

  test("the one before, which nobody could tell, asked for a page by the yes to its turn, and that is heard only once they are asked for the next one: that question stands", () => {
    const { promise: heard, resolve } = Promise.withResolvers<void>();
    let is: "early" | "asked" | "held" = "early";
    return run(async ({ chromes, controls, begins, roster, starts, answers, let: lets, is: shown }) => {
      roster(its({ agent_session: null, agent_status: "working" }));
      await lets(ONE);
      is = "asked";
      const before = starts(ONE);
      await until(() => is === "held");
      begins(its(talks("another")));
      const next = starts(ONE, OTHER), { id } = await until(() => chromes.asked(ONE));
      resolve();
      // its own page may have closed by then, as another one is there
      await refusal(before);
      expect(chromes.asked(ONE)?.id).toBe(id);
      await answers(ONE, true);
      const now = await next;
      expect([await refusal(controls.act(now.panel, now.key, types)), shown()!.panes]).toEqual(["it did", [ONE]]);
    }, { answer: 5_000 }, { looks: async (...given) => {
      const found = await conversation(...given);
      if (is !== "asked") return found;
      is = "held";
      await heard;
      return found;
    } })();
  });
  for (const [what, does] of [["asked where its page is", "state"], ["gave its page up", "end"]] as const) for (const [when, first] of [["have let the next one in", true], ["are asked for the next one", false]] as const) {
    test(`the one before ${what}, and who that was is heard only once they ${when}: that one works there by their yes`, () => {
      const { promise: heard, resolve } = Promise.withResolvers<void>();
      let is: "early" | "asked" | "held" | "over" = "early";
      return run(async ({ there, chromes, controls, begins, told, starts, answers, is: shown, let: lets }) => {
        const { panel, key } = await lets(ONE);
        is = "asked";
        const before = does === "state" ? told(panel, key) : Promise.resolve(controls.endByAgent(panel, key));
        await until(() => is === "held");
        begins(its(talks("another")));
        const next = starts(ONE, OTHER);
        if (first) await answers(ONE, true).then(() => next);
        else await until(() => chromes.asked(ONE));
        resolve();
        await until(() => is === "over");
        await before;
        if (!first) await answers(ONE, true);
        const now = await next;
        expect([await refusal(controls.act(now.panel, now.key, types)), shown()!.panes]).toEqual(["it did", [ONE]]);
        await until(() => there.ours().join() === ["about:blank", OTHER].join());
      }, { answer: 5_000 }, { looks: async (...given) => {
        const found = await conversation(...given);
        if (is !== "asked") return found;
        is = "held";
        await heard;
        is = "over";
        return found;
      } })();
    });
  }

  test("one that is known, and nobody can tell for a moment: the call waits for that, and they are not asked", () => {
    let blind = 0;
    return run(async ({ there, chromes, controls, let: lets }) => {
      const { panel, key } = await lets(ONE), { pressed } = there;
      blind = 3;
      expect([await refusal(controls.act(panel, key, types)), blind, there.pressed > pressed, chromes.asked(ONE)]).toEqual(["it did", 0, true, undefined]);
    }, { tells: 5_000 }, { looks: async (...given) => blind > 0 ? (blind -= 1, null) : conversation(...given) })();
  });

  test("nobody can tell for longer: they are asked, and the page stays as it is. Known again it goes on in that", run(async ({ there, chromes, controls, roster, answers, is, let: lets }) => {
    const { panel, key } = await lets(ONE), act = () => refusal(controls.act(panel, key, types)), hidden = its({ agent_session: null }), url = `${SHOP}signed-in?code=1234#mine`;
    await controls.act(panel, key, { kind: "navigate", url });
    roster(hidden);
    const { pressed } = there;
    // all their devices show what they are asked: of where that page is by now, its site alone
    expect([await act(), there.pressed, chromes.asked(ONE), there.ours()]).toMatchObject(["browser_own_asked", pressed, { about: SHOP }, ["about:blank", url]]);
    // it was another agent's word that nobody waits for any more
    roster(PANES);
    expect([await act(), chromes.asked(ONE)]).toEqual(["it did", undefined]);
    roster(hidden);
    expect(await Promise.all([act(), answers(ONE, true)])).toEqual(["it did", true]);
    expect([await act(), chromes.asked(ONE)]).toEqual(["it did", undefined]);
    roster(PANES);
    expect([await act(), is()!.panes]).toEqual(["it did", [ONE]]);
    roster(hidden);
    roster(its(talks("another")));
    expect([await act(), is()!.panes]).toEqual(["browser_control_ended", []]);
  }));

  test("one that is never known: a yes is for the turn that it was said in. They are asked anew after that, and the page stays as it is", run(async ({ there, chromes, controls, roster, answers, starts, is, let: lets }) => {
    roster(turn("working"));
    const { panel, key } = await lets(TWO), act = () => refusal(controls.act(panel, key, types));
    // it asks something on its screen in the middle of that, and goes on
    for (const status of ["working", "blocked", "working"] as const) {
      roster(turn(status));
      expect([status, await act(), chromes.asked(TWO)]).toEqual([status, "it did", undefined]);
    }
    roster(turn("idle"));
    roster(turn("working"));
    const { pressed } = there;
    expect([await act(), there.pressed, chromes.asked(TWO), there.ours()]).toMatchObject(["browser_own_asked", pressed, { about: SHOP }, ["about:blank", SHOP]]);
    // that call waits no longer as they answer, and the next one of that turn goes on by it
    await answers(TWO, true);
    expect([await act(), await act(), chromes.asked(TWO)]).toEqual(["it did", "it did", undefined]);
    // it may open another page in that turn. In the next one they are asked once for all that it does, whichever of that comes first
    expect([await refusal(starts(TWO, OTHER)), chromes.asked(TWO)]).toEqual(["it did", undefined]);
    for (const [url, yes, then] of [["https://third.test/", true, "it did"], ["https://fourth.test/", false, "browser_control_ended"]] as const) {
      roster(turn("idle"));
      roster(turn("working"));
      expect([await refusal(starts(TWO, url)), chromes.asked(TWO)?.about]).toEqual(["browser_own_asked", url]);
      await answers(TWO, yes);
      expect([url, await act(), chromes.asked(TWO)]).toEqual([url, then, undefined]);
    }
    expect(is()!.panes).toEqual([]);
    await until(() => there.open().join() === "0,0");
  }));

  for (const [what, does] of [
    ["the next one begins", ({ roster }) => { roster(turn("working")); }],
    ["they say something there", ({ chromes }) => { chromes.typed(TWO); }],
  ] satisfies [string, (given: Awaited<ReturnType<typeof ovis>>) => void][]) test(`one that is never known, and goes on by a yes between two of its turns: that is over as ${what}, which may be to another one`, run(async (given) => {
    const { there, chromes, controls, roster, let: lets } = given;
    roster(turn("done"));
    const { panel, key } = await lets(TWO), act = () => refusal(controls.act(panel, key, types));
    expect([await act(), await act(), chromes.asked(TWO)]).toEqual(["it did", "it did", undefined]);
    const { pressed } = there;
    does(given);
    expect([await act(), there.pressed, chromes.asked(TWO), there.ours()]).toMatchObject(["browser_own_asked", pressed, { about: SHOP }, ["about:blank", SHOP]]);
  }, { tells: 0 }));

  test("one that is never known, and hears of a yes only as it comes again: that is good for the turn they said it in, and for nobody who comes after that", run(async ({ there, chromes, starts, roster, answers }) => {
    const asks = async (): Promise<unknown[]> => [await refusal(starts(TWO)), chromes.asked(TWO)?.about];
    roster(turn("working"));
    expect(await asks()).toEqual(["browser_own_asked", SHOP]);
    // what they say to it in the middle of its turn begins nothing anew
    await answers(TWO, true);
    chromes.typed(TWO);
    expect([await asks(), there.ours()]).toEqual([["it did", undefined], ["about:blank", SHOP]]);
    for (const begins of [() => { roster(turn("done")); }, () => { roster(turn("done")); chromes.typed(TWO); }]) {
      roster(turn("done"));
      expect(await asks()).toEqual(["browser_own_asked", SHOP]);
      await answers(TWO, true);
      begins();
      roster(turn("working"));
      expect(await asks()).toEqual(["browser_own_asked", SHOP]);
    }
  }, { tells: 0 }));

  const unread = ["the list is not read for a while", ({ unread: goes }: Awaited<ReturnType<typeof ovis>>) => { goes(); }] as const;
  const hidden = ["nobody can tell for a moment what it does, as its program may be another one after that", ({ roster }: Awaited<ReturnType<typeof ovis>>) => { roster(turn("unknown")); }] as const;
  for (const [was, [what, does]] of [["working", unread], ["done", unread], ["unknown", unread], ["working", hidden], ["done", hidden]] as const) {
    test(`one that is never known, let in while it is ${was}, and ${what}: another turn may have begun meanwhile, and they are asked anew`, run(async (given) => {
      const { chromes, controls, roster, let: lets } = given;
      roster(turn(was));
      const { panel, key } = await lets(TWO), act = () => refusal(controls.act(panel, key, types));
      expect(await act()).toBe("it did");
      does(given);
      roster(turn(was));
      expect([await act(), chromes.asked(TWO)?.pane]).toEqual(["browser_own_asked", TWO]);
    }));
  }

  test("one that is never known hands the page to them in its next turn: they are asked first whether it may go on there", run(async ({ chromes, controls, roster, answers, let: lets }) => {
    roster(turn("working"));
    const { panel, key } = await lets(TWO), over = () => refusal(controls.handOver(panel, key, "Sign in, please"));
    roster(turn("idle"));
    roster(turn("working"));
    expect([await over(), chromes.asked(TWO)?.about, controls.heldByPerson(panel)]).toEqual(["browser_own_asked", SHOP, false]);
    await answers(TWO, true);
    expect([await over(), controls.heldByPerson(panel)]).toEqual(["it did", true]);
  }));

  test("one that is never known, and works on in the background: its prompt is free, and with what they say there another conversation may begin", run(async ({ chromes, controls, roster, let: lets }) => {
    const waits = [PANES[0]!, { ...turn("idle")[1]!, background_wait: true as const }];
    roster(waits);
    const { panel, key } = await lets(TWO), act = () => refusal(controls.act(panel, key, types));
    expect([await act(), await act()]).toEqual(["it did", "it did"]);
    chromes.typed(TWO);
    expect([await act(), chromes.asked(TWO)?.pane]).toEqual(["browser_own_asked", TWO]);
  }));

  for (const status of ["done", "unknown"] as const) test(`one that is never known, and is ${status}: who asks for the next page there may be another one, and they are asked for each. What goes on in the first one leaves that question as it is`, run(async ({ there, chromes, controls, roster, starts, told, let: lets }) => {
    roster(turn(status));
    const { panel, key } = await lets(TWO);
    expect([await refusal(starts(TWO, OTHER)), chromes.asked(TWO)?.about, there.ours()]).toEqual(["browser_own_asked", OTHER, ["about:blank", SHOP]]);
    const { id } = chromes.asked(TWO)!;
    expect([await refusal(controls.act(panel, key, types)), await told(panel, key), chromes.asked(TWO)?.id]).toMatchObject(["it did", { url: SHOP }, id]);
  }));

  test("one that is never known, and its turn is over by the time that something is done there: it hears that it was done, and nothing of the page before they are asked anew", run(async ({ there, chromes, controls, roster, starts, answers, let: lets }) => {
    roster(turn("working"));
    const { panel, key } = await lets(TWO), nothing = { url: "", title: "" }, all = { url: SHOP, title: "its title" };
    /** as the next thing goes to that Chrome or comes from there */
    const nextTurn = (): void => { there.moment = () => { there.moment = undefined; roster(turn("idle")); roster(turn("working")); }; };
    nextTurn();
    expect([await controls.act(panel, key, types), chromes.asked(TWO)]).toEqual([{ kind: "done", ...nothing }, undefined]);
    expect(await Promise.all([controls.act(panel, key, types), answers(TWO, true)])).toMatchObject([{ kind: "done", ...all }, true]);
    // what it reads it is told with their yes
    nextTurn();
    expect(await Promise.all([refusal(controls.act(panel, key, { kind: "screenshot" })), answers(TWO, true)])).toEqual(["it did", true]);
    nextTurn();
    expect([(await starts(TWO, OTHER)).control, there.ours(), chromes.asked(TWO)]).toMatchObject([{ holder: "agent", ...nothing }, ["about:blank", SHOP, OTHER], undefined]);
  }, { answer: 5_000 }));

  for (const was of ["idle", "unknown"] as const) {
    test(`nor is it over as the list, by which that one was ${was}, only now hears that it is at work, or as they say something more to it then`, run(async ({ chromes, controls, roster, let: lets }) => {
      roster(turn(was));
      const { panel, key } = await lets(TWO);
      roster(turn("working"));
      chromes.typed(TWO);
      expect([await refusal(controls.act(panel, key, types)), chromes.asked(TWO)]).toEqual(["it did", undefined]);
    }, { tells: 60_000 }));

    test(`but as it hears that long after their yes to one that was ${was} by it: that turn may be another one's`, run(async ({ chromes, controls, roster, let: lets }) => {
      roster(turn(was));
      const { panel, key } = await lets(TWO), act = () => refusal(controls.act(panel, key, types));
      expect(await act()).toBe("it did");
      roster(turn("working"));
      expect([await act(), chromes.asked(TWO)?.pane]).toEqual(["browser_own_asked", TWO]);
    }, { tells: 0 }));
  }

  test("one that is never known, and of whose turns nobody hears: its yes holds until it is seen at rest, they say something there, or somebody is known there", run(async ({ chromes, controls, roster, answers, let: lets }) => {
    roster(turn("unknown"));
    const { panel, key } = await lets(TWO), act = () => refusal(controls.act(panel, key, types));
    expect([await act(), await act()]).toEqual(["it did", "it did"]);
    for (const ends of [() => { roster(turn("idle")); roster(turn("unknown")); }, () => { chromes.typed(TWO); }]) {
      ends();
      expect([await act(), await answers(TWO, true), await act(), await act()]).toEqual(["browser_own_asked", true, "it did", "it did"]);
    }
    roster(PANES);
    expect(await act()).toBe("browser_control_ended");
  }));

  test("a call waits for their answer itself: with a no the page closes, and theirs it is as soon as they take it", run(async ({ there, chromes, controls, roster, answers, is, let: lets }) => {
    const next = (): void => { roster(turn("done")); roster(turn("working")); };
    roster(turn("working"));
    const { panel, key } = await lets(TWO), act = (gone?: AbortSignal) => refusal(controls.act(panel, key, types, gone));
    next();
    expect(await Promise.all([act(), answers(TWO, true)])).toEqual(["it did", true]);
    next();
    const { pressed } = there, going = act();
    await until(() => chromes.asked(TWO));
    controls.take(panel);
    expect(await going).toBe("browser_control_paused");
    controls.handBack(panel);
    // whoever called has given up: nothing is done for that one as they say yes, and the next one goes on
    const gives = new AbortController(), given = act(gives.signal);
    await until(() => chromes.asked(TWO));
    gives.abort();
    await answers(TWO, true);
    expect([await given, there.pressed, await act()]).toEqual(["browser_own_asked", pressed, "it did"]);
    next();
    expect(await Promise.all([act(), answers(TWO, false)])).toEqual(["browser_control_ended", true]);
    expect(is()!.panes).toEqual([]);
    await until(() => there.open().join() === "0,0");
  }, { answer: 5_000 }));
});

describe("they pause it for agents", () => {
  test("an agent does and hears nothing there, and goes on in its page as it was once they turn it on, with no other yes", run(async ({ id, there, chromes, controls, starts, told, is, let: lets }) => {
    const { panel, key } = await lets(ONE), act = (action: Parameters<typeof controls.act>[2]) => refusal(controls.act(panel, key, action));
    expect([chromes.pauses(id, true), is()]).toMatchObject([true, { is: "ready", panes: [ONE], paused: true }]);
    expect([await act({ kind: "read" }), await act({ kind: "navigate", url: OTHER }), await refusal(controls.handOver(panel, key, "Look")), await refusal(starts(ONE, OTHER)), await refusal(controls.start(panel, ONE, { own: true }))]).toEqual(Array.from({ length: 5 }, () => "browser_own_paused"));
    expect([(await told(panel, key))?.url, there.ours()]).toEqual(["", ["about:blank", SHOP]]);
    // nor is anybody asked for one that has no yes
    expect([await refusal(starts(TWO)), chromes.asked(TWO)]).toEqual(["browser_own_paused", undefined]);
    expect([chromes.pauses(id, false), is()!.paused, is()!.panes]).toEqual([true, false, [ONE]]);
    expect((await told(panel, key))?.url).toBe(SHOP);
    expect([await controls.act(panel, key, { kind: "navigate", url: OTHER }), there.ours(), chromes.asked(ONE)]).toMatchObject([{ kind: "done", url: OTHER }, ["about:blank", OTHER], undefined]);
    expect(chromes.pauses("another", true)).toBe(false);
  }));

  test("what an agent waits for there is over at once: a page that loads, and the question to them", run(async ({ id, chromes, controls, starts, is, let: lets }) => {
    const { panel, key } = await lets(ONE), asks = refusal(starts(TWO));
    await until(() => chromes.asked(TWO));
    const goes = refusal(controls.act(panel, key, { kind: "navigate", url: OTHER }));
    chromes.pauses(id, true);
    expect([await asks, await goes, chromes.asked(TWO), is()!.panes]).toEqual(["browser_own_paused", "browser_own_paused", undefined, [ONE]]);
  }, { answer: 5_000 }));

  test("they use it themselves as before, also the page that an agent had", run(async ({ id, chromes, controls, let: lets }) => {
    const { panel, key } = await lets(ONE);
    chromes.pauses(id, true);
    expect(controls.take(panel).holder).toBe("person");
    await controls.openBeside(TWO, OTHER, id);
    expect(controls.beside(TWO)).toMatchObject({ own: { name: "MacBook" } });
    controls.handBack(panel);
    expect(await refusal(controls.act(panel, key, { kind: "read" }))).toBe("browser_own_paused");
  }));

  test("as a page of an agent is on its way there: it goes to no address, none is left behind, and it opens as ever once they turn that on", run(async ({ id, there, chromes, panelOf, controls, starts, let: lets }) => {
    await lets(ONE);
    const before = there.ours(), panel = await panelOf(ONE, OTHER), page = chromes.openPage.bind(chromes), opens = spyOn(chromes, "openPage").mockImplementation((...given) => async (...how) => {
      const opened = await page(...given)(...how);
      chromes.pauses(id, true);
      return opened;
    });
    try { expect(await refusal(controls.start(panel, ONE, { own: true }))).toBe("browser_own_paused"); } finally { opens.mockRestore(); }
    await until(() => there.ours().length === before.length);
    expect(there.ours()).toEqual(before);
    chromes.pauses(id, false);
    expect(await refusal(starts(ONE, OTHER))).toBe("it did");
  }));

  test("between two tries to open a page there: there is no second one", run(async ({ id, chromes, starts, let: lets }) => {
    await lets(ONE);
    const opens = spyOn((chromes as unknown as { all: Map<string, { chrome: PersonsChrome }> }).all.get(id)!.chrome, "openPage").mockImplementation(async () => { chromes.pauses(id, true); throw new NoChrome("closed", "its window is gone"); });
    try { expect([await refusal(starts(ONE, OTHER)), opens.mock.calls.length]).toEqual(["browser_own_paused", 1]); } finally { opens.mockRestore(); }
  }));

  test("its page waits for the agent however long that is, and is one that nobody uses only from then on", run(async ({ id, chromes, controls, told, let: lets }) => {
    const { panel, key } = await lets(ONE), hours = (): void => { for (let i = 0; i < 200; i++) (controls as unknown as { look(): void }).look(); };
    chromes.pauses(id, true);
    hours();
    chromes.pauses(id, false);
    expect((await told(panel, key))?.url).toBe(SHOP);
    hours();
    expect(await refusal(controls.act(panel, key, { kind: "read" }))).toBe("browser_control_ended");
  }));

  test("where that cannot be written they hear so, and it holds all the same. The same once more writes it", () => withTempDir("ovis-own-", async (dir) => {
    const there = new Computer(), before = await ovis(dir, { there }), id = await before.connects();
    const full = spyOn(privateStateFs, "openSync").mockImplementation(() => { throw new Error("ENOSPC: no space left on device"); });
    try { expect(() => before.chromes.pauses(id, true)).toThrow("ENOSPC"); } finally { full.mockRestore(); }
    expect([before.is()!.paused, await refusal(before.starts(ONE))]).toEqual([true, "browser_own_paused"]);
    expect(before.chromes.pauses(id, true)).toBe(true);
    await before.stops();
    const after = await ovis(dir, { there });
    expect(after.is()!.paused).toBe(true);
    await after.stops();
  }));

  test("it is so still after a restart, and where nobody can tell which were paused all are. One that they disconnect leaves nothing", () => withTempDir("ovis-own-", async (dir) => {
    const there = new Computer(), before = await ovis(dir, { there }), id = await before.connects(), path = join(dir, PAUSED_FILE);
    expect(existsSync(path)).toBe(false);
    before.chromes.pauses(id, true);
    await before.stops();
    const after = await ovis(dir, { there });
    expect([after.is()!.paused, await refusal(after.starts(ONE))]).toEqual([true, "browser_own_paused"]);
    after.chromes.pauses(id, false);
    await after.stops();
    const on = await ovis(dir, { there });
    expect(on.is()!.paused).toBe(false);
    await on.stops();
    writeFileSync(path, "{ \"paused\": ", { mode: 0o600 });
    const warn = spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const last = await ovis(dir, { there });
      expect([last.is()!.paused, warn.mock.calls.length]).toEqual([true, 1]);
      last.chromes.leaves(id);
      await last.stops();
    } finally { warn.mockRestore(); }
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ paused: [] });
  }));
});

describe("they say always", () => {
  /** nobody can tell in which conversation that one is */
  const UNKNOWN: HerdrPane[] = [PANES[0]!, { ...pane(TWO, "w1:t2", "term-b"), agent: "agy" }];

  test("nobody asks them any more: not that conversation, nor another one in its pane, nor one that nobody can tell, whichever turn that is in", run(async ({ chromes, controls, starts, answers, roster, is }) => {
    const [{ panel, key }] = await Promise.all([starts(ONE), answers(ONE, "always")]);
    expect(is()).toMatchObject({ always: true, panes: [ONE] });
    roster([{ ...PANES[0]!, ...talks("the next one") }, UNKNOWN[1]!]);
    // what the one before had open there is not for the next one
    expect(await refusal(controls.act(panel, key, { kind: "read" }))).toBe("browser_control_ended");
    expect([await refusal(starts(ONE, OTHER)), await refusal(starts(TWO)), chromes.asked(ONE), chromes.asked(TWO), is()!.panes]).toEqual(["it did", "it did", undefined, undefined, [ONE, TWO]]);
    // a person says something in the pane of the one that nobody can tell: it may be another one after that, and goes on all the same
    const { panel: other, key: its } = await starts(TWO, OTHER);
    chromes.typed(TWO);
    expect([await refusal(controls.act(other, its, { kind: "navigate", url: SHOP })), chromes.asked(TWO)]).toEqual(["it did", undefined]);
  }));

  test("whoever waits for their answer then has it, but for one that they have said no to until it comes again", run(async ({ id, chromes, starts, answers, is }) => {
    const waits = refusal(starts(TWO));
    await until(() => chromes.asked(TWO));
    await Promise.all([starts(ONE), answers(ONE, "always")]);
    expect([await waits, chromes.asked(TWO), is()!.panes.toSorted()]).toEqual(["it did", undefined, [ONE, TWO]]);
    chromes.opens(id, false);
    chromes.forbids(id, TWO);
    const [no] = await Promise.all([refusal(starts(TWO)), answers(TWO, "no")]);
    chromes.opens(id, true);
    expect([no, is()!.panes, await refusal(starts(TWO))]).toEqual(["browser_own_refused", [ONE], "it did"]);
  }, { answer: 5_000 }));

  test("a browser that is paused is so for all, and they are asked again once they want that: whoever has a yes keeps it", run(async ({ id, chromes, controls, starts, is }) => {
    expect([chromes.opens(id, true), chromes.opens("another", true)]).toEqual([true, false]);
    chromes.pauses(id, true);
    expect(await refusal(starts(ONE))).toBe("browser_own_paused");
    chromes.pauses(id, false);
    const { panel, key } = await starts(ONE);
    chromes.opens(id, false);
    expect([is()!.always, await refusal(controls.act(panel, key, { kind: "navigate", url: OTHER })), await refusal(starts(TWO)), chromes.asked(TWO)?.pane]).toEqual([false, "it did", "browser_own_asked", TWO]);
  }));

  test("it is so still after a restart, but not where nobody can read it, nor for one that is connected anew", () => withTempDir("ovis-own-", async (dir) => {
    const there = new Computer(), before = await ovis(dir, { there }), id = await before.connects(), path = join(dir, ALWAYS_FILE);
    expect(existsSync(path)).toBe(false);
    before.chromes.opens(id, true);
    await before.stops();
    const after = await ovis(dir, { there });
    expect([after.is()!.always, await refusal(after.starts(ONE)), after.chromes.asked(ONE)]).toEqual([true, "it did", undefined]);
    // what is taken back stays so where that cannot be written, and what is given holds until the next start alone: they hear so
    const full = spyOn(privateStateFs, "openSync").mockImplementation(() => { throw new Error("ENOSPC: no space left on device"); });
    try {
      expect([after.chromes.opens(id, false), after.is()!.always, existsSync(path)]).toEqual([true, false, false]);
      expect(() => after.chromes.opens(id, true)).toThrow("ENOSPC");
    } finally { full.mockRestore(); }
    expect([after.is()!.always, existsSync(path), after.chromes.opens(id, true), existsSync(path)]).toEqual([true, false, true, true]);
    await after.stops();
    writeFileSync(path, "{ \"always\": ", { mode: 0o600 });
    const warn = spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const last = await ovis(dir, { there });
      expect([last.is()!.always, warn.mock.calls.length, await refusal(last.starts(ONE))]).toEqual([false, 1, "browser_own_asked"]);
      // somebody says that they want to be asked: what nobody could read is not to hold again
      last.chromes.opens(id, false);
      expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ always: [] });
      last.chromes.opens(id, true);
      last.chromes.leaves(id);
      await last.stops();
    } finally { warn.mockRestore(); }
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ always: [] });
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
    expect(after.chromes.shown()).toEqual([{ id, name: "MacBook", is: "ready", panes: [], paused: false, always: false }]);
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
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ chromes: [], bridged: [], left: [] });
  }));

  test("nor is the key left there where they disconnect it after a restart", () => withTempDir("ovis-own-", async (dir) => {
    const there = new Computer(), before = await ovis(dir, { there }), id = await before.connects(), path = join(dir, OWN_CHROMES_FILE);
    await before.stops();
    const after = await ovis(dir, { there });
    expect([readFileSync(path, "utf8").includes(there.is.key), after.chromes.leaves(id)]).toEqual([true, true]);
    await after.stops();
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ chromes: [], bridged: [], left: [] });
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
    // nobody was asked for it by then
    chromes.opens(id, true);
    // something is in the way that can neither be replaced nor removed as a file is
    rmSync(path);
    mkdirSync(path);
    expect(() => chromes.leaves(id)).toThrow();
    expect([chromes.shown(), await refusal(controls.act(panel, key, { kind: "read" })), await refusal(starts(ONE))]).toEqual([[{ id, name: "MacBook", is: "ready", panes: [], paused: false, always: false }], "browser_control_ended", "browser_own_asked"]);
    rmdirSync(path);
    expect([chromes.leaves(id), chromes.shown(), await refusal(starts(ONE))]).toEqual([true, [], "browser_own_none"]);
    await stops();
    expect([JSON.parse(readFileSync(path, "utf8")), there.ours(), there.open()]).toEqual([{ chromes: [], bridged: [], left: [] }, [], [0, 0]]);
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

test("a computer may have two of theirs connected: each is kept by its name, an agent gets the one that they named, and without a name the first", () => withTempDir("ovis-own-", async (dir) => {
  const { chromes, there, connects, panelOf, controls, answers, stops } = await ovis(dir), chrome = await connects();
  there.handed.length = 0;
  const aside = (await chromes.begins(AT, undefined, "aside"))!;
  expect(aside).not.toBe(chrome);
  await until(() => chromes.shown()[1]!.is === "allow" && there.handed.length === 1);
  there.allows!();
  await until(() => chromes.shown()[1]!.is === "ready");
  expect(chromes.shown()).toMatchObject([{ id: chrome, name: "MacBook" }, { id: aside, name: "MacBook", browser: "Aside" }]);
  expect(chromes.shown()[0]).not.toHaveProperty("browser");
  // once more is the same one
  expect(await chromes.begins(AT, undefined, "aside")).toBe(aside);
  const asked = async (own: true | "aside"): Promise<unknown> => {
    const starts = controls.start(await panelOf(ONE), ONE, { own }).then(() => "it did", ({ code }: { code: string }) => code), question = await until(() => chromes.asked(ONE));
    await answers(ONE, false);
    expect(await starts).toBe("browser_own_refused");
    chromes.typed(ONE);
    return question;
  };
  expect(await asked("aside")).toMatchObject({ topic: "MacBook", browser: "Aside" });
  expect(await asked(true)).not.toHaveProperty("browser");
  await stops();
  const next = await ovis(dir);
  expect(next.chromes.shown().map(({ id, browser }) => [id, browser])).toEqual([[chrome, undefined], [aside, "Aside"]]);
  // the other one is none in its place
  next.chromes.leaves(aside);
  await expect(next.controls.start(await next.panelOf(ONE), ONE, { own: "aside" })).rejects.toMatchObject({ code: "browser_own_none" });
  await next.stops();
}));

test("a computer that this PC does not know is none to connect", () => withTempDir("ovis-own-", async (dir) => {
  const { chromes, stops } = await ovis(dir);
  expect([await chromes.begins("another"), chromes.shown(), chromes.again("no"), chromes.leaves("no"), chromes.forbids("no", ONE)]).toEqual([null, [], false, false, false]);
  await stops();
}));

test("each refusal says to the agent what it can do", () => {
  for (const code of ["browser_own_unsupported", "browser_own_none", "browser_own_asked", "browser_own_refused", "browser_own_away", "browser_own_paused", "browser_own_tabs", "browser_own_tab_gone", "browser_own_address"] as const) expect(BROWSER_REFUSALS[code].message.length).toBeGreaterThan(80);
});

describe("a Chrome that has come by itself, and is disconnected here", () => {
  /** One that is connected, and what is kept of those that have not heard of their end. */
  async function comes(dir: string) {
    const all = await ovis(dir, {}), way = wayTo(() => all.chromes.comes("192.168.0.9")), there = await extension({ way, its: loadRelayIdentity(dir) }), { chrome: id, hash } = await all.chromes.offers(), offer = offerIn(`http://home-pc/${hash}`);
    if (typeof offer !== "object") throw new Error("nothing is offered");
    expect(await there.ovis.begins(offer.secret)).toBe("welcome");
    return { ...all, way, there, id, left: (): string[] => (JSON.parse(readFileSync(join(dir, OWN_CHROMES_FILE), "utf8")) as { left: string[] }).left };
  }

  test("an agent hears which tabs they have open once they have let it in, for which no window opens, and works in a copy of one", () => withTempDir("ovis-own-", async (dir) => {
    const { chromes, controls, panelOf, answers, stops, there } = await comes(dir), { own } = there;
    expect([await refusal(controls.tabs(ONE)), chromes.asked(ONE)]).toMatchObject(["browser_own_asked", { about: null, tool: "my Chrome" }]);
    const [tabs] = await Promise.all([controls.tabs(ONE), answers(ONE, true)]);
    expect([tabs, own.windows.size]).toEqual([[{ id: "their-shop", title: "A shop", url: `${SHOP}cart`, active: true }, { id: "their-mail", title: "Inbox", url: "https://mail.test/" }], 0]);
    const { control } = await controls.start(await panelOf(ONE, tabs[0]!.url), ONE, { own: true, tab: tabs[0]!.id });
    expect([control.url, control.title, own.heard("Target.createTarget").map(({ params }) => params), own.heard("Page.navigate")]).toEqual([`${SHOP}cart`, "A shop", [{ url: "about:blank", background: true, of: "their-shop" }], []]);
    expect(await refusal(controls.start(await panelOf(ONE, OTHER), ONE, { own: true, tab: "gone" }))).toBe("browser_own_tab_gone");
    // they pause it, or take their yes back, just as it is looked which are open
    const id = chromes.shown()[0]!.id, { lists } = own;
    for (const [does, says, undoes] of [[() => chromes.pauses(id, true), "browser_own_paused", () => chromes.pauses(id, false)], [() => chromes.forbids(id, ONE), "browser_own_asked", () => true]] as const) {
      own.lists = () => { does(); return lists(); };
      expect([says, await refusal(controls.tabs(ONE))]).toEqual([says, says]);
      undoes();
    }
    await stops();
  }));

  test("nothing is kept of one that hears of it, and nobody may come any more", () => withTempDir("ovis-own-", async (dir) => {
    const { chromes, there, id, left, stops } = await comes(dir);
    expect(chromes.leaves(id)).toBe(true);
    await until(() => there.is.over && left().length === 0);
    expect(chromes.comes("192.168.0.9")).toBeUndefined();
    await stops();
  }));

  test("one that was cut off without a word hears of it as it comes again, though it seemed to be there", () => withTempDir("ovis-own-", async (dir) => {
    const { chromes, there, id, left, way, stops } = await comes(dir);
    way.is.reached = false;
    way.wires[0]!.hangs();
    expect([chromes.shown()[0]!.is, chromes.leaves(id), left()]).toEqual(["ready", true, [there.pair.key]]);
    way.is.reached = true;
    await until(() => there.is.over && left().length === 0);
    expect(chromes.comes("192.168.0.9")).toBeUndefined();
    await stops();
  }));

  test("one that hears late of an end before this one has not heard of this one", () => withTempDir("ovis-own-", async (dir) => {
    const { chromes, there, id, left, way, stops } = await comes(dir), its = loadRelayIdentity(dir), again = async (): Promise<ReturnType<typeof stranger>> => stranger({ way, its }, { hello: hello(there.pair) });
    way.is.reached = false;
    way.wires[0]!.hangs();
    // the extension itself would come again meanwhile, and take the place of those below
    there.ovis.ends();
    chromes.leaves(id);
    way.is.reached = true;
    // it is told of that, and before it says that it has heard it they connect it once more, and disconnect it
    const one = await again();
    await until(() => one.heard.length > 0);
    const { chrome: next, hash } = await chromes.offers(), offer = offerIn(`http://home-pc/${hash}`) as { secret: string }, second = await stranger({ way, its }, { hello: hello(there.pair, { secret: offer.secret }) });
    await until(() => second.heard.length > 0);
    way.wires.at(-1)!.cuts();
    await until(() => chromes.shown()[0]!.is === "away");
    expect([chromes.leaves(next), left()]).toEqual([true, [there.pair.key]]);
    await one.says(HEARD);
    await one.over;
    expect([left(), chromes.comes("192.168.0.9") === undefined]).toEqual([[there.pair.key], false]);
    // now it does
    const last = await again();
    await until(() => last.heard.length > 0);
    await last.says(HEARD);
    await until(() => left().length === 0);
    await stops();
  }));

  test("while none may come by itself it is kept, and is no Chrome to choose: an agent gets the one over SSH", () => withTempDir("ovis-own-", async (dir) => {
    const first = await comes(dir);
    await first.stops();
    const { chromes, connects, let: lets, controls, there, stops } = await ovis(dir, { extension: false });
    expect(chromes.shown()).toEqual([]);
    const id = await connects(), { panel, key } = await lets(ONE);
    expect([chromes.shown().map((one) => one.id), there.ours().includes(SHOP), (await controls.state(panel, undefined, undefined, true, key)).control?.profile]).toEqual([[id], true, "own"]);
    expect((JSON.parse(readFileSync(join(dir, OWN_CHROMES_FILE), "utf8")) as { bridged: { id: string }[] }).bridged.map((one) => one.id)).toEqual([first.id]);
    await stops();
    // and is there again as they may
    const next = await ovis(dir);
    expect(next.chromes.shown().map((one) => one.id).toSorted()).toEqual([first.id, id].toSorted());
    await next.stops();
  }));
});
