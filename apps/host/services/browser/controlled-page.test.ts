import { afterEach, describe, expect, it, jest } from "bun:test";
import { Cdp } from "./chrome-cdp.ts";
import { drawsScript, nothingScript, turnScript } from "../../../../packages/browser/page-scripts.ts";
import { type Browser, comes, openTab } from "./controlled-page.ts";
import { DialogOpen } from "./page-dialogs.ts";

// of a test that fell while the clock stood still
afterEach(() => { jest.useRealTimers(); });

/** A browser that is no process of this server's, and is reached by no pipe: it answers each call at once, with nothing, or with what `answers` has for that. */
function browserOf(answers: Record<string, Record<string, unknown>> = {}) {
  const asked: string[] = [], turns: number[] = [], left: number[] = [];
  const cdp: Cdp = new Cdp(({ id, method, params, sessionId }) => {
    asked.push(`${method}${sessionId ? ` ${sessionId}` : ""}`);
    if (params?.["expression"] === turnScript) turns.push(asked.length);
    queueMicrotask(() => cdp.takes({ id: id!, result: answers[method!] ?? (method === "Runtime.evaluate" ? { result: { value: ["https://example.com/cart", "Cart"] } } : {}) }));
  });
  const browser: Browser = {
    cdp, mac: false, tabs: new Set(), exits: new Set(), downloads: { begins: () => undefined, saves: () => false },
    makes: async () => ({ page: { targetId: "page", sessionId: "on page" }, screen: { sharp: false, ratio: 1, shows: () => undefined }, context: undefined, leaves: (windows) => { left.push(windows.length); } }),
  };
  return { browser, asked, turns, left, tells: (method: string, params: Record<string, unknown>, sessionId?: string) => cdp.takes({ method, params, ...sessionId && { sessionId } }) };
}

it("drives a page of whichever browser has it, by its protocol alone: what it shows and of what, the windows that it opens, and its end", async () => {
  const { browser, asked, left, tells } = browserOf(), shown: unknown[] = [], ends: string[] = [], url = "https://example.com/";
  const page = await openTab(browser, { onFrame: (_, at, document) => shown.push([at, document]), onExit: () => ends.push("gone") }, false, () => ends.push("closed"));
  expect(asked).toContain("Runtime.runIfWaitingForDebugger on page");
  await page.go({ url });
  expect(asked.at(-1)).toBe("Page.navigate on page");
  tells("Page.frameNavigated", { frame: { id: "page", loaderId: "first" } }, "on page");
  tells("Target.targetInfoChanged", { targetInfo: { targetId: "page", url, title: "Example" } });
  tells("Page.screencastFrame", { data: "AA==", sessionId: 1, metadata: { deviceWidth: 1280, deviceHeight: 800, scrollOffsetX: 0, scrollOffsetY: 0, timestamp: Date.now() / 1_000 + 1 } }, "on page");
  expect([page.title(), shown]).toEqual(["Example", [[url, "first"]]]);
  // the browser says that one has come, and closes the one that nobody asked for
  comes(browser, { targetId: "window", sessionId: "on window", openerId: "page" });
  comes(browser, { targetId: "stranger", sessionId: "on stranger" });
  expect([page.front().targetId, page.windows().length, asked.slice(-2)]).toEqual(["window", 1, ["Runtime.runIfWaitingForDebugger on stranger", "Target.closeTarget"]]);
  page.close();
  expect([left, ends, browser.tabs.size, browser.exits.size]).toEqual([[2], ["closed"], 0, 0]);
});

it("says why a window of its own was closed, where that led to what may not be there, and nothing where that has ended as any does", async () => {
  const { browser, tells } = browserOf(), page = await openTab(browser, { onFrame: () => undefined, onExit: () => { throw new Error("the page is there still"); } }, false, () => undefined);
  const closes = (barred?: string): string | undefined => {
    comes(browser, { targetId: "window", sessionId: "on window", openerId: "page" });
    tells("Target.targetDestroyed", { targetId: "window", ...barred && { barred } });
    expect([page.front(), page.windows()]).toEqual([page, []]);
    return page.note()?.kind;
  };
  expect([closes(), closes("near"), closes("warned")]).toEqual([undefined, "near", "warned"]);
});

it("hears once that its browser is gone", async () => {
  const { browser } = browserOf(), ends: string[] = [];
  await openTab(browser, { onFrame: () => undefined, onExit: () => ends.push("gone") }, false, () => ends.push("closed"));
  for (const exit of browser.exits) exit();
  expect(ends).toEqual(["gone"]);
});

it("is a copy of another tab where that is asked for: it is there once what stands in it is, which may be so from the first", async () => {
  const url = "https://example.com/cart", events = { onFrame: () => undefined, onExit: () => undefined };
  for (const first of [true, false]) {
    const { browser, asked, tells } = browserOf(), made: unknown[] = [];
    const page = await openTab({ ...browser, makes: (...what) => { made.push(what); return browser.makes(...what); } }, events, false, () => undefined, "of theirs");
    expect(made).toEqual([[false, "of theirs"]]);
    if (first) tells("Page.frameNavigated", { frame: { id: "page", loaderId: "it", url }, type: "BackForwardCacheRestore" }, "on page");
    else tells("Page.frameStartedLoading", { frameId: "page" }, "on page");
    let is = false;
    const there = page.arrives().then(() => { is = true; });
    if (!first) {
      for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
      expect(is).toBe(false);
      tells("Page.frameNavigated", { frame: { id: "page", loaderId: "it", url } }, "on page");
      tells("Page.loadEventFired", {}, "on page");
    }
    // it asks the page itself where it is, and goes nowhere
    await there;
    expect([asked.at(-1), asked.includes("Page.navigate on page"), page.document(), page.url(), page.title()]).toEqual(["Runtime.evaluate on page", false, "it", url, "Cart"]);
    page.close();
  }
});

it("runs no script in its own world for an agent that has lost the page while that world was made", async () => {
  const { browser, asked } = browserOf(), page = await openTab(browser, { onFrame: () => undefined, onExit: () => undefined }, false, () => undefined);
  asked.length = 0;
  const stop = new AbortController(), said = page.evaluateInWorld!(nothingScript, () => { stop.signal.throwIfAborted(); });
  stop.abort(new Error("a person has it"));
  await expect(said).rejects.toThrow("a person has it");
  expect(asked).toEqual(["Page.createIsolatedWorld on page"]);
  page.close();
});

describe("what an action leads to", () => {
  const WHERE = { "Runtime.evaluate": { result: { value: ["https://example.com/next", "Next"] } }, "Target.getTargetInfo": { targetInfo: { targetId: "page", url: "https://example.com/next", title: "Next" } }, "Page.getNavigationHistory": { currentIndex: 0, entries: [] } };
  /** A page in which something is done, the clock of which stands until it is moved on, and what `follows` has said once it has. */
  const opened = async (answers: Record<string, Record<string, unknown>> = {}) => {
    const { browser, tells, turns } = browserOf({ ...WHERE, ...answers }), page = await openTab(browser, { onFrame: () => undefined, onExit: () => undefined }, false, () => undefined);
    const is = (method: string, more: Record<string, unknown> = {}): void => { tells(`Page.${method}`, { frameId: "page", ...more }, "on page"); };
    const comesThere = (loaderId: string): void => { tells("Page.frameNavigated", { frame: { id: "page", loaderId, url: `https://example.com/${loaderId}` } }, "on page"); };
    comesThere("first");
    is("frameStoppedLoading");
    jest.useFakeTimers();
    /** lets all that is known by now be heard, and then so much time pass */
    const passes = async (ms = 0): Promise<void> => {
      for (let n = 0; n < 20; n += 1) await Promise.resolve();
      if (ms > 0) jest.advanceTimersByTime(ms);
      for (let n = 0; n < 20; n += 1) await Promise.resolve();
    };
    const waits = (its: Promise<unknown>) => {
      const said: { is?: unknown } = {};
      its.then((value) => { said.is = value; }, (error: unknown) => { said.is = error; });
      return said;
    };
    return { page, is, comesThere, passes, waits, turns };
  };

  it("is waited for by nobody where it leads nowhere: the page is asked once whether it is through with that", async () => {
    const { page, passes, waits, turns } = await opened(), said = waits(page.follows!()());
    await passes();
    expect([said.is, turns.length]).toEqual([false, 1]);
  });

  it("is waited for until the next page is there with all that belongs to it", async () => {
    const { page, is, comesThere, passes, waits, turns } = await opened(), lands = page.follows!();
    is("frameRequestedNavigation", { disposition: "currentTab" });
    const said = waits(lands());
    await passes(900);
    is("frameStartedLoading");
    await passes(14_000);
    expect(said).toEqual({});
    comesThere("second");
    await passes(4_000);
    expect(said).toEqual({});
    is("frameStoppedLoading");
    await passes();
    // it was on its way before: the page need not be asked
    expect([said.is, turns.length]).toEqual([false, 0]);
  });

  it("is waited for that comes only once the page is through with it, as a form does", async () => {
    const { page, is, comesThere, passes, waits } = await opened(), lands = page.follows!(), said = waits(lands());
    is("frameRequestedNavigation", { disposition: "currentTab" });
    await passes();
    is("frameStartedLoading");
    comesThere("second");
    await passes(1_000);
    expect(said).toEqual({});
    is("frameStoppedLoading");
    await passes();
    expect(said.is).toBe(false);
  });

  it("is waited for no longer once it is there and loads for ever, nor where it never comes, is a file, or begins nothing", async () => {
    const endless = await opened(), endlessly = endless.waits(endless.page.follows!()());
    endless.is("frameStartedLoading");
    endless.comesThere("second");
    await endless.passes(4_900);
    expect(endlessly).toEqual({});
    await endless.passes(200);
    expect([endlessly.is, endless.page.way().loading]).toEqual([false, true]);

    const never = await opened(), nevers = never.waits(never.page.follows!()());
    never.is("frameStartedLoading");
    await never.passes(14_900);
    expect(nevers).toEqual({});
    await never.passes(200);
    expect(nevers.is).toBe(false);

    const file = await opened(), files = file.waits(file.page.follows!()());
    file.is("frameStartedLoading");
    await file.passes(100);
    file.is("frameStoppedLoading");
    await file.passes();
    expect([files.is, file.page.document()]).toEqual([false, "first"]);

    const nothing = await opened(), lands = nothing.page.follows!();
    nothing.is("frameRequestedNavigation", { disposition: "currentTab" });
    const nothings = nothing.waits(lands());
    await nothing.passes(900);
    expect(nothings).toEqual({});
    await nothing.passes(200);
    expect(nothings.is).toBe(false);
  });

  it("is over at once where the page only gives itself another address, and where another frame of it goes elsewhere", async () => {
    const { page, is, passes, waits } = await opened(), lands = page.follows!();
    is("frameRequestedNavigation", { disposition: "currentTab" });
    is("navigatedWithinDocument", { url: "https://example.com/first#part" });
    const said = waits(lands()), others = page.follows!();
    await passes();
    expect(said.is).toBe(false);
    is("frameRequestedNavigation", { disposition: "currentTab", frameId: "ads" });
    is("frameStartedLoading", { frameId: "ads" });
    const other = waits(others());
    await passes();
    expect(other.is).toBe(false);
  });

  it("may be a window, which is told of", async () => {
    for (const [asks, more] of [["windowOpen", { url: "https://example.com/next" }], ["frameRequestedNavigation", { disposition: "newTab" }]] as const) {
      const { page, is, passes, waits } = await opened(), lands = page.follows!();
      is(asks, more);
      const said = waits(lands());
      await passes();
      expect([asks, said.is]).toEqual([asks, true]);
      jest.useRealTimers();
    }
  });

  it("is waited for no more by an agent that has lost the page, nor under a dialog", async () => {
    const lost = await opened(), stop = new AbortController(), said = lost.waits(lost.page.follows!()(stop.signal));
    lost.is("frameStartedLoading");
    await lost.passes(500);
    expect(said).toEqual({});
    stop.abort(new Error("a person has it"));
    await lost.passes();
    expect(said.is).toEqual(new Error("a person has it"));

    const asks = await opened(), under = asks.waits(asks.page.follows!()());
    asks.is("frameStartedLoading");
    asks.is("javascriptDialogOpening", { type: "alert", message: "Hello", url: "https://example.com/first" });
    await asks.passes();
    expect(under.is).toBeInstanceOf(DialogOpen);
  });

  it("is waited for by whoever comes only then, as to read the page", async () => {
    const { page, is, comesThere, passes, waits } = await opened();
    is("frameStartedLoading");
    const said = waits(page.follows!(true)());
    await passes(1_000);
    expect(said).toEqual({});
    comesThere("second");
    is("frameStoppedLoading");
    await passes();
    expect(said.is).toBe(false);
  });

  it("is there for an agent that has gone to an address, though the page never says that all of it is", async () => {
    /** It comes after so many of the seconds that it has, and by when the agent goes on. */
    const goes = async (seconds?: number) => {
      const { page, is, comesThere, passes, waits } = await opened({ "Page.navigate": { frameId: "page", loaderId: "second" } }), said = waits(page.navigate("https://example.com/next").then(() => "there"));
      await passes();
      is("frameStartedLoading");
      for (let at = 0; at < 60; at += 1) {
        if (at === seconds) comesThere("second");
        await passes(1_000);
        if ("is" in said) return { by: at + 1, is: said.is, url: page.url(), loading: page.way().loading };
      }
      return undefined;
    };
    const there = { is: "there", url: "https://example.com/next", loading: true };
    expect([await goes(2), await goes(25), await goes()]).toMatchObject([{ ...there, by: 12 }, { ...there, by: 30 }, { by: 30, is: new Error("the page did not finish loading") }]);
  });
});

describe("a picture in another scale than the page's own", () => {
  /** A page that is seen twice as sharp, and draws itself anew only as it is told to. */
  async function drawsLate() {
    const { browser, tells } = browserOf({ "Page.getLayoutMetrics": { cssVisualViewport: { pageX: 0, pageY: 0 } }, "Page.captureScreenshot": { data: "" } }), makes = browser.makes.bind(browser);
    // on a screen that can be as sharp as it is asked
    browser.makes = async (...given) => { const made = await makes(...given); return { ...made, screen: { ...made.screen, sharp: true } }; };
    const page = await openTab(browser, { onFrame: () => undefined, onExit: () => undefined }, false, () => undefined);
    tells("Page.frameNavigated", { frame: { id: "page", loaderId: "first" } }, "on page");
    const drawn = Promise.withResolvers<void>(), call = browser.cdp.call.bind(browser.cdp), draws = Promise.withResolvers<void>(), is = { asked: 0, given: false };
    browser.cdp.call = async (method, params, ...more) => {
      if (method !== "Runtime.evaluate" || params?.["expression"] !== drawsScript) return call(method, params, ...more);
      is.asked += 1;
      draws.resolve();
      await drawn.promise;
      return {};
    };
    const takes = async (sharpness: number): Promise<void> => { await page.view({ width: 800, height: 600, sharpness }); await page.screenshot(); is.given = true; };
    return { browser, page, tells, drawn, draws: draws.promise, is, takes };
  }

  it("is given only once the page has drawn itself anew: a press in a frame would be lost before", async () => {
    const { page, drawn, draws, is, takes } = await drawsLate();
    await takes(1);
    expect(is).toEqual({ asked: 0, given: true });
    is.given = false;
    const picture = takes(2);
    await draws;
    expect(is).toEqual({ asked: 1, given: false });
    drawn.resolve();
    await picture;
    expect(is.given).toBe(true);
    page.close();
  });

  it("is given to nobody where its window has closed meanwhile, and that is said at once", async () => {
    const { browser, page, tells, drawn, draws } = await drawsLate(), from = performance.now();
    comes(browser, { targetId: "window", sessionId: "on window", openerId: "page" });
    const window = page.front();
    await page.view({ width: 800, height: 600, sharpness: 2 });
    const ends = window.screenshot().then(() => null, (error: unknown) => error);
    await draws;
    tells("Target.targetDestroyed", { targetId: "window" });
    // as whatever Chrome is asked of one that has closed
    drawn.reject(new Error("it has closed"));
    expect([window === page, await ends instanceof Error, performance.now() - from < 900]).toEqual([false, true, true]);
    page.close();
  });

  it("is given to nobody where another page has come meanwhile, or a dialog has opened", async () => {
    for (const comes of ["page", "dialog"] as const) {
      const { page, tells, drawn, draws, takes } = await drawsLate(), ends = takes(2).then(() => null, (error: unknown) => error);
      await draws;
      if (comes === "page") { tells("Page.frameNavigated", { frame: { id: "page", loaderId: "second" } }, "on page"); drawn.resolve(); }
      else tells("Page.javascriptDialogOpening", { type: "alert", message: "Hello", url: "https://example.com/" }, "on page");
      const error = await ends;
      if (comes === "page") expect(error).toMatchObject({ message: "another page came" }); else expect(error).toBeInstanceOf(DialogOpen);
      page.close();
    }
  });
});

it("has heard from the frames of another site, too, once it says where it is", async () => {
  const { browser, asked, tells } = browserOf(), page = await openTab(browser, { onFrame: () => undefined, onExit: () => undefined }, false, () => undefined);
  tells("Target.attachedToTarget", { sessionId: "on frame", targetInfo: { targetId: "frame", type: "iframe" } }, "on page");
  asked.length = 0;
  await page.look().catch(() => undefined);
  expect(asked.filter((one) => one.startsWith("Runtime.evaluate")).sort()).toEqual(["Runtime.evaluate on frame", "Runtime.evaluate on page"]);
  page.close();
});

it("keeps an address that the page has told of while the frames of another site were still busy", async () => {
  const { browser, tells } = browserOf(), page = await openTab(browser, { onFrame: () => undefined, onExit: () => undefined }, false, () => undefined);
  tells("Target.attachedToTarget", { sessionId: "on frame", targetInfo: { targetId: "frame", type: "iframe" } }, "on page");
  const call = browser.cdp.call.bind(browser.cdp), busy = Promise.withResolvers<Record<string, unknown>>(), asked = Promise.withResolvers<void>();
  browser.cdp.call = async (method, params, sessionId, ...more) => {
    if (method === "Runtime.evaluate" && sessionId === "on frame") return busy.promise;
    const answer = await call(method, params, sessionId, ...more);
    if (method === "Runtime.evaluate") setImmediate(() => { asked.resolve(); });
    return answer;
  };
  const looks = page.look();
  await asked.promise;
  expect(page.url()).toBe("https://example.com/cart");
  tells("Target.targetInfoChanged", { targetInfo: { targetId: "page", url: "https://example.com/paid", title: "Paid" } });
  busy.resolve({});
  await looks;
  expect(page.url()).toBe("https://example.com/paid");
  page.close();
});
