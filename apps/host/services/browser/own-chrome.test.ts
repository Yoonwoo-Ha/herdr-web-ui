import { describe, expect, test } from "bun:test";
import { sites } from "../../../../packages/browser/sites.ts";
import type { ControlledPage } from "./controlled-page.ts";
import { type KeptChrome, NoChrome, PersonsChrome, WAITS } from "./own-chrome.ts";
import { Computer, until } from "./own-computer.test-helpers.ts";
import { door, EXTENSION, STORE } from "./own-extension.ts";
import { type Far, NotReached, type Unreached } from "./own-far.ts";

const SHOP = "https://shop.test/", ID = "mac", AT = "their-mac", NAME = "MacBook";
const SOON: Partial<typeof WAITS> = { looks: 2, person: 1_000, opens: 300, comes: 200, rests: 20, asks: 5, again: [2], gives: 5_000, closes: 500 };

/** One of the person's own Chromes, on that computer. `awaited`: an agent may work there. */
function chromeOf({ there = new Computer(), kept = {}, waits = {}, awaited = true, far = there.far }: { there?: Computer; kept?: Partial<KeptChrome>; waits?: Partial<typeof WAITS>; awaited?: boolean; far?: Computer["far"] } = {}) {
  const was: string[] = [], told = { ended: 0 };
  let runs = true;
  const chrome: PersonsChrome = new PersonsChrome({ id: ID, at: AT, name: NAME, ...kept }, {
    far: (given) => runs ? far(given) : new Promise(() => undefined), door, sites: sites(), waits: { ...SOON, ...waits }, awaited: () => awaited, ended: () => { told.ended += 1; },
    changed: () => { const now = `${chrome.is}${chrome.why ? ` ${chrome.why}` : ""}`; if (was.at(-1) !== now) was.push(now); },
  });
  return {
    there, chrome, was, told,
    /** the server that has it ends, and nobody there hears of it */
    dies: async (): Promise<void> => {
      there.loses();
      await until(() => chrome.is === "away");
      runs = false;
      there.is.reached = true;
    },
  };
}
/** One that is connected already. */
const connected = (more: Parameters<typeof chromeOf>[0] = {}) => {
  const there = more.there ?? new Computer();
  return chromeOf({ ...more, there, kept: { key: there.is.key, profile: "Default", mac: true, made: [], ...more.kept } });
};
/** A page there, led to an address, and whether it is over: whoever has one closes it then (browser-control.ts). */
async function opens({ openPage }: PersonsChrome, url = SHOP): Promise<ControlledPage & { over(): boolean }> {
  const over = Promise.withResolvers<void>();
  let is = false;
  const page = await openPage({ onFrame: () => undefined, onExit: () => { is = true; over.resolve(); } });
  void over.promise.then(() => { page.close(); });
  await page.navigate(url);
  return Object.assign(page, { over: () => is });
}
const whyOf = (given: Promise<unknown>): Promise<unknown> => given.then(() => "it did", (error: unknown) => error instanceof NoChrome ? error.why : String(error));

describe("connecting it", () => {
  test("says what it waits for there: the extension from the store, then \"Allow\". Then it has the key, and nothing of Ovis's stands there", async () => {
    const { there, chrome, was } = chromeOf();
    Object.assign(there.is, { extension: undefined, open: false });
    void chrome.connects();
    await until(() => chrome.is === "extension");
    expect(there.asked).toContain("open");
    expect(there.handed).toEqual([`--profile-directory=Default ${STORE}`]);
    expect(chrome.kept()).toBeUndefined();
    there.is.extension = "0.7.0";
    await until(() => chrome.is === "allow");
    const [, given] = await until(() => there.handed.length === 2 && there.handed), address = new URL(given!.split(" ").at(-1)!);
    expect(given).toStartWith("--profile-directory=Default --new-window ");
    expect([address.host, address.pathname, [...address.searchParams.keys()]]).toEqual([EXTENSION, "/connect.html", ["mcpRelayUrl", "client", "protocolVersion", "background", "tabGroup"]]);
    there.allows!();
    await until(() => chrome.is === "ready");
    expect(was).toEqual(["reaching", "extension", "allow", "ready"]);
    expect(chrome.kept()).toMatchObject({ id: ID, at: AT, name: NAME, key: there.is.key, profile: "Default", mac: true, made: [] });
    await until(() => there.open().join() === "0,0");
    expect([there.ours(), there.theirs(), there.kept]).toEqual([[], ["https://their-mail.test/", "https://their-bank.test/"], 0]);
    // there is no other profile that it could be
    expect(chrome.called).toBeUndefined();
  });

  test("which of their profiles it is, is said where they have more than one, and as it is called there now", async () => {
    const { there, chrome } = chromeOf();
    there.is.profiles = ["At work", "At home"];
    void chrome.connects();
    await until(() => chrome.is === "allow" && there.handed.length === 1);
    there.allows!();
    await until(() => chrome.is === "ready");
    expect([chrome.called, chrome.kept()?.called]).toEqual(["At work", "At work"]);
    const again = chromeOf({ there, kept: chrome.kept()! }).chrome;
    expect(again.called).toBe("At work");
    there.is.profiles = ["The shop", "At home"];
    await opens(again);
    expect(again.called).toBe("The shop");
    await again.forgets();
  });

  test.each([
    ["Chrome is not there", { installed: false }, "none"], ["nobody is signed in at its screen", { screen: false }, "screen"], ["its extension is of before", { extension: "0.6.9" }, "old"], ["it says nothing", { reached: false }, "silent"],
  ] as const)("%s: it is said, and it is connected no more than before", async (_, is, why) => {
    const { there, chrome } = chromeOf();
    Object.assign(there.is, is);
    await chrome.connects();
    expect([chrome.is, chrome.why, chrome.connected, there.open()]).toEqual(["stopped", why, false, [0, 0]]);
  });

  test("whatever ssh says of a computer is said, and another try goes on from there", async () => {
    let why: Unreached | undefined = "key";
    const there = new Computer(), { chrome } = chromeOf({ there, far: async (given): Promise<Far> => { if (why) throw new NotReached(why, ""); return there.far(given); } });
    for (why of ["key", "unknown", "port", "system"] as const) {
      await chrome.connects();
      expect([chrome.is, chrome.why]).toEqual(["stopped", why]);
    }
    why = undefined;
    void chrome.connects();
    await until(() => chrome.is === "allow" && there.handed.length === 1);
    there.allows!();
    await until(() => chrome.is === "ready");
  });

  test("nobody presses \"Allow\": after a while it is given up. Where the extension is newer than this Ovis knows, that is why", async () => {
    for (const [extension, why] of [["0.7.4", "late"], ["0.8.0", "newer"]] as const) {
      const { there, chrome } = chromeOf({ waits: { person: 40 } });
      there.is.extension = extension;
      await chrome.connects();
      expect([chrome.is, chrome.why, there.open()]).toEqual(["stopped", why, [0, 0]]);
    }
  });

  test("they leave it while it is on its way: nothing comes of it", async () => {
    const { there, chrome } = chromeOf(), connecting = chrome.connects();
    await until(() => chrome.is === "allow" && there.handed.length === 1);
    await chrome.forgets();
    await connecting;
    expect([chrome.kept(), there.open()]).toEqual([undefined, [0, 0]]);
  });
});

describe("a page in it", () => {
  test("comes in a window of Ovis's own, with the key, and whatever else stands there stays as it is", async () => {
    const { there, chrome } = connected(), page = await opens(chrome);
    expect(there.handed).toHaveLength(1);
    expect(there.handed[0]).toStartWith("--profile-directory=Default --new-window ");
    expect([page.url(), page.title(), there.ours(), there.theirs()]).toEqual([SHOP, "its title", ["about:blank", SHOP], ["https://their-mail.test/", "https://their-bank.test/"]]);
    // the next one asks nobody to come
    await opens(chrome, "https://other.test/");
    expect([there.handed.length, there.open()]).toEqual([1, [1, 1]]);
  });

  test("two at once at one address: each comes there", async () => {
    const { there, chrome } = connected(), both = await Promise.all([opens(chrome), opens(chrome)]);
    expect([both.map((page) => page.url()), there.ours().filter((url) => url === SHOP)]).toEqual([[SHOP, SHOP], [SHOP, SHOP]]);
    await chrome.lets();
  });

  test("goes wherever that Chrome gets to, but not to Ovis", async () => {
    const { chrome } = connected(), page = await opens(chrome);
    for (const url of ["https://app.ovis.sh/", "http://93.184.215.14:1@10.0.0.1/"]) await expect(page.navigate(url), url).rejects.toThrow("ERR_ACCESS_DENIED");
    expect(page.url()).toBe(SHOP);
    for (const url of ["http://192.168.0.1/", "http://localhost:3000/"]) {
      await page.navigate(url);
      expect(page.url()).toBe(url);
    }
  });

  test("a Chrome that is closed is opened first, as they would open it", async () => {
    const { there, chrome } = connected();
    there.is.open = false;
    await opens(chrome);
    expect(there.asked.slice(0, 3)).toEqual(["look", "open", "look"]);
  });

  test("the window stays a while for the next page of an agent, and then all of it goes", async () => {
    const { there, chrome } = connected({ waits: { rests: 150 } }), page = await opens(chrome);
    page.close();
    await until(() => there.ours().length === 1);
    expect([there.ours(), there.open()]).toEqual([["about:blank"], [1, 1]]);
    (await opens(chrome)).close();
    expect(there.handed).toHaveLength(1);
    await until(() => there.open().join() === "0,0");
    expect([there.ours(), chrome.is, chrome.connected, chrome.kept()!.keeper]).toEqual([[], "ready", true, undefined]);
    // nor does Chrome keep a group of ours beside their bookmarks
    expect(there.kept).toBe(0);
    await opens(chrome);
    expect(there.handed).toHaveLength(2);
  });

  test("they have closed the empty tab of that window: another one keeps it as the last page goes, for the next one and to leave nothing there", async () => {
    const { there, chrome } = connected({ waits: { rests: 60_000 } }), one = await opens(chrome), two = await opens(chrome, "https://two.test/");
    there.closesOne("about:blank");
    one.close();
    await until(() => there.ours().length === 1);
    expect(there.ours()).toEqual(["https://two.test/"]);
    two.close();
    await until(() => there.ours().join() === "about:blank");
    await opens(chrome);
    expect([there.handed.length, there.ours()]).toEqual([1, ["about:blank", SHOP]]);
    await chrome.forgets();
    expect([there.ours(), there.open(), there.kept]).toEqual([[], [0, 0], 0]);
  });

  test("it goes at once where no agent may work there any more", async () => {
    const { there, chrome } = connected({ awaited: false, waits: { rests: 60_000 } });
    (await opens(chrome)).close();
    await until(() => there.open().join() === "0,0");
    expect(there.ours()).toEqual([]);
  });
});

describe("the way there is cut", () => {
  test("a page waits, and goes on as soon as it is back: ssh has ended the connection of before there", async () => {
    const { there, chrome, was, told } = connected(), page = await opens(chrome);
    was.length = 0;
    there.loses();
    await until(() => chrome.is === "away");
    await expect(page.navigate("https://other.test/")).rejects.toThrow("is not reached just now");
    // no window of another connection comes beside it
    expect(await whyOf(opens(chrome))).toBe("silent");
    expect([page.over(), there.ours(), there.open()]).toEqual([false, ["about:blank", SHOP], [1, 1]]);
    there.is.reached = true;
    await until(() => chrome.is === "ready");
    expect(was).toEqual(["away", "ready"]);
    await page.navigate("https://other.test/");
    expect([page.over(), there.ours(), there.open(), told.ended]).toEqual([false, ["about:blank", "https://other.test/"], [1, 1], 0]);
    expect(there.handed.at(-1)).toContain("resumeSession=true");
  });

  test("a page goes on also where an earlier group of Ovis's stands there still, as with a link that they have opened in it", async () => {
    const { there, chrome } = connected(), theirs = "https://their-own.test/";
    for (let nth = 0; nth < 2; nth += 1) {
      const page = await opens(chrome);
      there.opensOne(theirs);
      page.close();
      // theirs stays as it is
      await until(() => there.open().join() === "0,0" && there.ours().length === nth + 1);
    }
    const page = await opens(chrome);
    there.loses();
    await until(() => chrome.why === "silent");
    there.is.reached = true;
    await until(() => chrome.is === "ready");
    await page.navigate("https://other.test/");
    await chrome.forgets();
    expect([page.over(), there.ours(), there.open()]).toEqual([true, [theirs, theirs], [0, 0]]);
  });

  test("a page that is closed meanwhile is closed there too, once it is back", async () => {
    const { there, chrome } = connected(), page = await opens(chrome);
    there.loses();
    await until(() => chrome.is === "away");
    page.close();
    there.is.reached = true;
    await until(() => there.open().join() === "0,0");
    expect([there.ours(), chrome.kept()]).toMatchObject([[], { made: [] }]);
  });

  test("for so long that nobody waits any more: the page is over, and the next one takes the place of what stood there", async () => {
    const { there, chrome } = connected({ waits: { gives: 20 } }), page = await opens(chrome);
    there.loses();
    await until(() => page.over());
    expect([chrome.is, chrome.why, chrome.connected]).toEqual(["away", "silent", true]);
    expect(await whyOf(opens(chrome))).toBe("silent");
    there.is.reached = true;
    await opens(chrome, "https://other.test/");
    expect([there.ours(), chrome.is]).toEqual([["about:blank", "https://other.test/"], "ready"]);
  });

  test("they close its window there meanwhile: once that is known its page is over, each yes ends, and nothing is opened anew", async () => {
    const { there, chrome, told } = connected(), page = await opens(chrome);
    there.loses();
    await until(() => chrome.is === "away");
    there.closesWindow();
    there.is.reached = true;
    await until(() => page.over() && there.open().join() === "0,0");
    expect([chrome.is, chrome.why, chrome.connected, told.ended, there.ours()]).toEqual(["ready", undefined, true, 1, []]);
  });

  test("they close it once nobody waits any more, or this server was gone: it opens no other one before they have said yes again", async () => {
    for (const goes of ["for long", "for good"]) {
      const { there, chrome, dies } = connected({ waits: { gives: 20 } }), page = await opens(chrome);
      if (goes === "for long") {
        there.loses();
        await until(() => page.over());
        there.is.reached = true;
      } else await dies();
      there.closesWindow();
      const next = connected({ there, kept: chrome.kept()! });
      expect([goes, await whyOf(opens(next.chrome)), next.told.ended, next.chrome.is, next.chrome.connected, there.ours()]).toEqual([goes, "closed", 1, "ready", true, []]);
      // which is said once
      await opens(next.chrome);
      expect([next.told.ended, there.ours()]).toEqual([1, ["about:blank", SHOP]]);
      await next.chrome.forgets();
    }
  });

  test("they close it while only its empty tab is in it: that is no end of a yes, cut or not", async () => {
    for (const isCut of [false, true]) {
      const { there, chrome, told } = connected({ waits: { rests: 60_000 } });
      (await opens(chrome)).close();
      await until(() => there.ours().join() === "about:blank");
      if (isCut) there.loses();
      there.closesWindow();
      there.is.reached = true;
      await until(() => there.open().join() === (isCut ? "1,0" : "0,0"));
      // after a cut it may still wait for its next try, and says so
      for (const end = Date.now() + 10_000; await whyOf(opens(chrome)) === "silent";) {
        if (Date.now() > end) throw new Error("it does not come back");
        await Bun.sleep(2);
      }
      expect([isCut, told.ended, there.ours(), there.open()]).toEqual([isCut, 0, ["about:blank", SHOP], [1, 1]]);
      await chrome.forgets();
    }
  });

  test("they look whether it is back, and do not wait for the next try", async () => {
    const { there, chrome } = connected({ waits: { again: [60_000] } }), page = await opens(chrome);
    there.loses();
    await until(() => chrome.is === "away");
    there.is.reached = true;
    await chrome.looks();
    await until(() => chrome.is === "ready");
    await page.navigate("https://other.test/");
  });

  test("this server ends without a word, and the next one closes what stood there", async () => {
    const { there, chrome, dies } = connected();
    await opens(chrome);
    await dies();
    expect([there.ours(), there.open()]).toEqual([["about:blank", SHOP], [1, 1]]);
    const next = connected({ there, kept: chrome.kept()! });
    await opens(next.chrome, "https://other.test/");
    expect([there.ours(), there.open()]).toEqual([["about:blank", "https://other.test/"], [1, 1]]);
  });
});

describe("that computer falls asleep", () => {
  test("it is said, what is asked fails at once, and all goes on as it wakes up", async () => {
    const { there, chrome, told } = connected(), page = await opens(chrome);
    there.sleeps();
    await until(() => chrome.is === "away");
    expect(chrome.why).toBe("silent");
    await expect(page.navigate("https://other.test/")).rejects.toThrow("is not reached just now");
    expect(await whyOf(opens(chrome))).toBe("silent");
    there.wakes();
    await until(() => chrome.is === "ready");
    await page.navigate("https://other.test/");
    expect([page.over(), there.handed.length, told.ended]).toEqual([false, 1, 0]);
  });

  test("ssh gives up meanwhile: it is as after a cut", async () => {
    const { there, chrome } = connected(), page = await opens(chrome);
    there.sleeps();
    await until(() => chrome.is === "away");
    there.loses();
    there.wakes();
    there.is.reached = true;
    await until(() => chrome.is === "ready");
    await page.navigate("https://other.test/");
    expect([page.over(), there.ours()]).toEqual([false, ["about:blank", "https://other.test/"]]);
  });

  test("just as the extension is to come: the key is good still", async () => {
    const there = new Computer(), { chrome, told } = connected({ there, far: async (given) => ({ ...await there.far(given), hands: async () => { there.sleeps(); } }) });
    expect(await whyOf(opens(chrome))).toBe("silent");
    expect([chrome.is, chrome.connected, told.ended]).toEqual(["away", true, 0]);
  });
});

describe("somebody ends it there", () => {
  test.each([
    ["Chrome is closed", (there: Computer) => { there.quits(); }, "away", "closed"],
    ["their window is closed", (there: Computer) => { there.closesWindow(); }, "ready", undefined],
    ["\"Cancel\" in Chrome's bar", (there: Computer) => { there.cancels(); }, "ready", undefined],
    ["\"Disconnect\" on the extension's page", (there: Computer) => { there.disconnects(); }, "ready", undefined],
  ] as const)("%s: its pages are over, each yes ends, and nothing is opened anew", async (_, ends, is, why) => {
    const { there, chrome, told } = connected(), one = await opens(chrome), two = await opens(chrome, "https://other.test/");
    ends(there);
    await until(() => one.over() && two.over() && told.ended > 0 && there.open().join() === "0,0");
    await until(() => chrome.is === is);
    expect([chrome.why, chrome.connected, there.handed.length]).toEqual([why, true, 1]);
  });

  test("the last page of an agent is closed there, and their window stays: it is no end of all", async () => {
    const { there, chrome, told } = connected({ waits: { rests: 60_000 } }), page = await opens(chrome);
    there.closesOne(SHOP);
    await until(() => page.over());
    expect([told.ended, there.ours(), there.open()]).toEqual([0, ["about:blank"], [1, 1]]);
  });

  test("the key is another one by now, or the extension is taken off: they connect it anew", async () => {
    for (const [is, why] of [[{ key: "another-one-by-now-of-that-length" }, "refused"], [{ extension: undefined }, "without"]] as const) {
      const { there, chrome, told } = connected();
      Object.assign(there.is, is);
      expect(await whyOf(opens(chrome))).toBe(why);
      expect([chrome.is, chrome.why, chrome.connected, chrome.kept(), told.ended, there.open()[0]]).toEqual(["stopped", why, false, undefined, 1, 0]);
    }
  });
});

test("the extension is not found for a moment, as Chrome puts another version of it there: nothing is given up", async () => {
  const { there, chrome, told } = connected(), page = await opens(chrome);
  there.is.extension = undefined;
  there.loses();
  await until(() => chrome.is === "away");
  let looks = 0;
  const { asked } = there;
  asked.push = (...what) => {
    if (what.includes("look") && (looks += 1) === 2) there.is.extension = "0.7.1";
    return Array.prototype.push.apply(asked, what);
  };
  there.is.reached = true;
  await until(() => chrome.is === "ready");
  await page.navigate("https://other.test/");
  expect([looks, there.ours(), page.over(), told.ended]).toEqual([2, ["about:blank", "https://other.test/"], false, 0]);
  await chrome.lets();
});

/** What comes to nobody ends a server: here it would end the test. */
describe("whatever ends there, and at whichever moment, this server goes on, and so does whoever wants the next page", () => {
  /** all that is done there: they connect it, a page of it is used, and it is let go of */
  const lives = async ({ there, chrome }: Pick<ReturnType<typeof chromeOf>, "there" | "chrome">): Promise<void> => {
    if (!chrome.connected) {
      void chrome.connects();
      await until(() => { there.allows?.(); return chrome.is === "ready" || chrome.is === "stopped"; });
    }
    const page = await opens(chrome);
    await page.navigate("https://other.test/");
    page.close();
    await chrome.lets();
  };
  test.each<[string, byPerson: boolean, (there: Computer) => void]>([
    ["the way there is cut", false, (there) => { there.loses(); }], ["it falls asleep", false, (there) => { there.sleeps(); }], ["that Chrome is closed", true, (there) => { there.quits(); }],
    ["they press \"Cancel\" in its bar", true, (there) => { there.cancels(); }], ["they disconnect it in the extension", true, (there) => { there.disconnects(); }],
  ])("%s", async (_, byPerson, ends) => {
    const waits = { person: 10_000, asks: 200, comes: 2_000, gives: 60_000, closes: 1_000 };
    let moments = 0, before: Promise<void> | undefined;
    const whole = chromeOf({ waits });
    whole.there.moment = () => { moments += 1; };
    await lives(whole);
    expect(moments).toBeGreaterThan(40);
    // one comes to its moment after the other, as all at once would keep each other waiting. What has to be waited for after it, they wait for together
    await Promise.all(Array.from({ length: moments }, async (_, at) => {
      const given = chromeOf({ waits }), { there, chrome, told } = given, last = before, met = Promise.withResolvers<void>();
      before = met.promise;
      await last;
      let nth = 0;
      there.moment = () => {
        if (nth++ !== at) return;
        there.moment = undefined;
        ends(there);
        met.resolve();
      };
      let over = false;
      const first = lives(given).catch(() => undefined).finally(() => { over = true; met.resolve(); });
      // it is heard of, or was so small a thing that nobody has to
      await until(() => over || chrome.is === "away" || chrome.is === "stopped");
      Object.assign(there.is, { reached: true, open: true });
      there.wakes();
      await first;
      there.moment = undefined;
      // it is asked for again by whoever looks at it, and by its pages
      await chrome.looks();
      await until(() => chrome.is !== "away");
      const { ended } = told, next = await whyOf(lives(given));
      // whoever has ended it there is asked once more before that (own-chromes.ts), and nobody else is
      if (next !== "it did") {
        expect([at, byPerson, next, told.ended]).toEqual([at, true, "closed", ended + 1]);
        await lives(given);
      }
      if (!byPerson) expect([at, told.ended]).toEqual([at, 0]);
      await chrome.forgets();
      expect([at, chrome.kept(), there.open()]).toEqual([at, undefined, [0, 0]]);
    }));
  }, 60_000);
});

describe("the person disconnects it", () => {
  test("its pages close there, the way ends, and no key is left", async () => {
    const { there, chrome } = connected();
    await opens(chrome);
    await chrome.forgets();
    expect([there.ours(), there.theirs().length, there.open(), chrome.kept(), there.kept]).toEqual([[], 2, [0, 0], undefined, 0]);
    expect(await whyOf(opens(chrome))).not.toBe("it did");
  });

  test("while it is not reached: what stands there is theirs to close", async () => {
    const { there, chrome } = connected();
    await opens(chrome);
    there.loses();
    await until(() => chrome.is === "away");
    await chrome.forgets();
    expect([chrome.kept(), there.ours()]).toEqual([undefined, ["about:blank", SHOP]]);
  });

  test("where an earlier server has left something there, that is closed first", async () => {
    const { there, chrome, dies } = connected();
    await opens(chrome);
    await dies();
    const next = connected({ there, kept: chrome.kept()! });
    await next.chrome.forgets();
    expect([there.ours(), there.open(), next.chrome.kept(), there.kept]).toEqual([[], [0, 0], undefined, 0]);
  });
});
