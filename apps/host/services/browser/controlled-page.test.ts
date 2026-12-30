import { expect, it } from "bun:test";
import { Cdp } from "./chrome-cdp.ts";
import { nothingScript } from "../../../../packages/browser/page-scripts.ts";
import { type Browser, comes, openTab } from "./controlled-page.ts";

/** A browser that is no process of this server's, and is reached by no pipe: it answers each call at once, with nothing. */
function browserOf() {
  const asked: string[] = [], left: number[] = [];
  const cdp: Cdp = new Cdp(({ id, method, sessionId }) => {
    asked.push(`${method}${sessionId ? ` ${sessionId}` : ""}`);
    queueMicrotask(() => cdp.takes({ id: id!, result: {} }));
  });
  const browser: Browser = {
    cdp, mac: false, tabs: new Set(), exits: new Set(), downloads: { begins: () => undefined, saves: () => false },
    makes: async () => ({ page: { targetId: "page", sessionId: "on page" }, screen: { sharp: false, ratio: 1, shows: () => undefined }, context: undefined, leaves: (windows) => { left.push(windows.length); } }),
  };
  return { browser, asked, left, tells: (method: string, params: Record<string, unknown>, sessionId?: string) => cdp.takes({ method, params, ...sessionId && { sessionId } }) };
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

it("runs no script in its own world for an agent that has lost the page while that world was made", async () => {
  const { browser, asked } = browserOf(), page = await openTab(browser, { onFrame: () => undefined, onExit: () => undefined }, false, () => undefined);
  asked.length = 0;
  const stop = new AbortController(), said = page.evaluateInWorld!(nothingScript, () => { stop.signal.throwIfAborted(); });
  stop.abort(new Error("a person has it"));
  await expect(said).rejects.toThrow("a person has it");
  expect(asked).toEqual(["Page.createIsolatedWorld on page"]);
  page.close();
});
