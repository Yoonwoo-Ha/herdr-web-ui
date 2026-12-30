import { afterEach, expect, jest, test } from "bun:test";
import { until } from "../host/services/browser/own-computer.test-helpers.ts";
import { clears, type Standing, Tabs } from "./tabs.ts";

type Listener = (...given: never[]) => void;
const event = () => {
  const all = new Set<Listener>();
  return { addListener: (one: Listener) => { all.add(one); }, removeListener: (one: Listener) => { all.delete(one); }, comes: (...given: unknown[]) => { for (const one of [...all]) one(...given as never[]); } };
};
const before = (globalThis as Record<string, unknown>)["chrome"];
afterEach(() => {
  jest.useRealTimers();
  (globalThis as Record<string, unknown>)["chrome"] = before;
});

interface Tab { window: number; group: number; url: string; /** which target Chrome calls its opener, once it is asked of it */ opener?: string | undefined; /** its page asks whether it is to be left, which its debugger answers, or its person */ asks?: boolean }

/** A Chrome with what this extension asks of it, and what its person does there. Tab 7 is their own, in their own window. */
function browser() {
  const tabs = new Map<number, Tab>([[7, { window: 1, group: -1, url: "https://mail.test/" }]]), /** the tab that is in front in each window */ front = new Map([[1, 7]]), debugged = new Set<number>(), /** each that the debugger was ever let at */ looked: number[] = [], /** and each that it asked something */ heard: number[] = [];
  const onCreated = event(), onRemoved = event(), onUpdated = event(), onEvent = event(), onDetach = event();
  /** `dragged`: they drag a tab, and Chrome edits none. `saved`: groups that Chrome has kept in their bookmarks, as the last tab of one closed. `raised`: windows that came before what they look at */
  const is = { dragged: false, refused: 0, saved: 0, raised: 0, /** those that were put into a group */ joined: [] as number[], /** Chrome opens no window */ shut: false, /** a tab says nothing of where it goes */ mute: false, /** nor has it a group for a tab */ unfit: false }, /** Chrome takes until then to do that with a tab */ slow = new Map<"make" | `${"attach" | "ask" | "say" | "close"} ${number}`, Promise<void>>();
  let serial = 100, groups = 4;
  const its = (id: number): Tab => {
    const tab = tabs.get(id);
    if (!tab) throw new Error(`No tab with id: ${id}.`);
    return tab;
  };
  const edits = (): void => {
    if (!is.dragged) return;
    is.refused += 1;
    throw new Error("Tabs cannot be edited right now (user may be dragging a tab).");
  };
  const makes = (window: number): number => {
    const id = serial += 1;
    tabs.set(id, { window, group: -1, url: "about:blank" });
    onCreated.comes({ id, windowId: window, groupId: -1, active: false });
    return id;
  };
  const stands = (id: number, group: number): void => {
    its(id).group = group;
    onUpdated.comes(id, { groupId: group });
  };
  const goes = (id: number): void => {
    const { group } = its(id);
    if (group !== -1 && [...tabs.values()].filter((tab) => tab.group === group).length === 1) is.saved += 1;
    tabs.delete(id);
    if (debugged.delete(id)) onDetach.comes({ tabId: id }, "target_closed");
    onRemoved.comes(id);
  };
  const goesTo = (id: number, url: string): void => {
    its(id).url = url;
    onUpdated.comes(id, { status: "loading" });
  };
  /** By which address each site answers for its icon, and whether it leads on to another. What goes out is held twice: before that, and as it is answered. */
  const sites = new Map<string, { address: string; leadsOn?: true }>(), out = { url: "", done: (): void => undefined };
  const holds = (tabId: number, requestId: string, more: object): void => { queueMicrotask(() => { onEvent.comes({ tabId }, "Fetch.requestPaused", { requestId, networkId: "its", request: { url: out.url }, ...more }); }); };
  const asked = (tabId: number, method: string, { url, requestId, responseCode }: { url?: string; requestId?: string; responseCode?: number }): Promise<void> | undefined => {
    const site = sites.get(new URL(out.url || "https://nobody.test").origin), says = (event: string, name: string): void => { onEvent.comes({ tabId }, event, { [name]: { url: out.url, remoteIPAddress: site?.address } }); };
    if (method === "Page.navigate" && is.mute) return new Promise(() => { /* it never says it */ });
    if (method === "Page.navigate") {
      its(tabId).url = "about:blank";
      out.url = url!;
      onUpdated.comes(tabId, { status: "loading" });
      holds(tabId, "goes out", {});
      return new Promise((over) => { out.done = over; });
    }
    if (method === "Fetch.continueRequest" && requestId === "goes out") holds(tabId, "is answered", site ? { responseStatusCode: site.leadsOn ? 302 : 200 } : { responseErrorReason: "ConnectionRefused" });
    else if (method === "Fetch.continueRequest" && requestId === "is answered") {
      says("Network.requestWillBeSent", "redirectResponse");
      holds(tabId, "leads on", { request: { url: "https://elsewhere.test/" } });
    } else if (method.startsWith("Fetch.") && requestId) {
      // whatever else it is told to do with that would have it come, and one that leads on does so whatever is made of it
      if (requestId === "is answered" && responseCode === 204 && !site?.leadsOn) says("Network.responseReceived", "response");
      else if (method !== "Fetch.failRequest") its(tabId).url = out.url;
      out.done();
    }
    return undefined;
  };
  const chrome = {
    windows: { create: async ({ focused }: { focused: boolean }) => { if (is.shut) throw new Error("no window"); const id = makes(2); front.set(2, id); is.raised += Number(focused); return { id: 2, tabs: [{ id }] }; } },
    tabs: {
      onCreated, onRemoved, onUpdated,
      // it is said as it is once Chrome hears that
      get: async (id: number) => Promise.resolve().then(() => ({ id, active: front.get(its(id).window) === id, groupId: its(id).group, windowId: its(id).window })),
      query: async ({ groupId }: { groupId: number }) => [...tabs].filter(([, { group }]) => group === groupId).map(([id]) => ({ id })),
      update: async (id: number) => { edits(); front.set(its(id).window, id); },
      create: async ({ windowId, active }: { windowId: number; active: boolean }) => { edits(); const id = makes(windowId); is.raised += Number(active); await slow.get("make"); return { id }; },
      group: async ({ tabIds: [id], groupId = groups += 1 }: { tabIds: [number]; groupId?: number }) => { edits(); if (is.unfit) throw new Error("Tabs can only be moved to and from normal windows."); is.joined.push(id); stands(id, groupId); return groupId; },
      ungroup: async (id: number) => { edits(); if (its(id).group !== -1) stands(id, -1); },
      discard: async (id: number) => { edits(); its(id).asks = false; return { id }; },
      remove: async (id: number) => { edits(); await slow.get(`close ${id}`); await until(() => !its(id).asks); goes(id); },
    },
    tabGroups: { update: async () => { edits(); } },
    debugger: {
      onEvent, onDetach,
      attach: async ({ tabId }: { tabId: number }) => { looked.push(tabId); await slow.get(`attach ${tabId}`); if (debugged.has(tabId)) throw new Error("Another debugger is already attached"); if (its(tabId).url.startsWith("chrome:")) throw new Error("Cannot access a chrome:// URL"); debugged.add(tabId); },
      detach: async ({ tabId }: { tabId: number }) => { if (!debugged.delete(tabId)) throw new Error("Debugger is not attached"); },
      sendCommand: async ({ tabId }: { tabId: number }, method: string, params = {}) => {
        if (method === "Target.getTargetInfo") await slow.get(`ask ${tabId}`);
        if (!debugged.has(tabId)) throw new Error("Debugger is not attached");
        heard.push(tabId);
        await slow.get(`say ${tabId}`);
        const tab = its(tabId);
        if (method === "Page.handleJavaScriptDialog") tab.asks = false;
        await asked(tabId, method, params);
        return { targetInfo: { targetId: `target ${tabId}`, url: tab.url, openerId: tab.opener } };
      },
    },
  };
  Object.assign(globalThis, { chrome });
  return {
    tabs, front, debugged, looked, heard, slow, is, stands, goes, goesTo, sites,
    /** Chrome lets go of one: as they have pressed "Cancel" in its bar, or for a moment */
    letsGo: (tabId: number, reason: string): void => { debugged.delete(tabId); onDetach.comes({ tabId }, reason); },
    /** A tab comes into that window, beside the one that is in front there. */
    comes: (id: number, window: number, beside: number, opener?: string): void => { tabs.set(id, { window, group: -1, url: "https://shop.test/window", opener }); onCreated.comes({ id, windowId: window, groupId: -1, active: true, openerTabId: beside }); },
    /** That page says that it opens a window. */
    saysSo: (tabId: number): void => { onEvent.comes({ tabId }, "Page.windowOpen", {}); },
  };
}
/** The window of Ovis's with a page in it, as the gate has them. */
async function open() {
  const chrome = browser(), kept: (readonly Standing[])[] = [], all = new Tabs((tabs) => { kept.push(tabs); }), /** what nobody can ask any more, as the gate hears it */ gone: string[] = [];
  all.cdp.on("Target.detachedFromTarget", ({ targetId }) => { gone.push(targetId as string); });
  await all.opens();
  const makes = async (): Promise<number> => Number(String((await all.cdp.call("Target.createTarget"))["targetId"]).slice("target ".length)), page = await makes(), standing = (): readonly Standing[] => kept.at(-1)!, keeper = standing().find(({ keeps }) => keeps)!.id;
  await until(() => standing().every(({ group }) => group !== undefined));
  chrome.looked.length = 0;
  /** That page opens a window, which is held. */
  const opens = async (id: number, window = 2): Promise<void> => {
    chrome.saysSo(page);
    chrome.comes(id, window, page, `target ${page}`);
    await until(() => standing().some((one) => one.id === id));
  };
  /** What stands there once all is over: Chrome has kept no group of it, and nothing of theirs is debugged. */
  const left = (): number[] => {
    expect([chrome.is.saved, [...chrome.debugged], [...chrome.tabs.values()].filter(({ group }) => group !== -1)]).toEqual([0, [], []]);
    return [...chrome.tabs.keys()].toSorted((one, other) => one - other);
  };
  return { ...chrome, all, makes, opens, gone, /** as they are kept for the next one of these */ standing, known: () => standing().map(({ id }) => id).toSorted((one, other) => one - other), left, keeper, page, closes: (id: number) => all.cdp.call("Target.closeTarget", { targetId: id === keeper ? "keeper" : `target ${id}` }) };
}

test("whoever looks at the window of Ovis sees the first page there, all in one group, and nothing comes before their own", async () => {
  const { front, is, makes, standing, keeper, page, all, left } = await open(), next = await makes();
  await until(() => standing().every(({ group }) => group !== undefined));
  expect([standing(), [...front], is.raised]).toEqual([[{ id: keeper, group: 5, keeps: true }, { id: page, group: 5 }, { id: next, group: 5 }], [[1, 7], [2, page]], 0]);
  await all.ends();
  expect([left(), standing(), all.stands]).toEqual([[7], [], false]);
});

test("a window that a page of Ovis's opens is held, and what is the person's own is not", async () => {
  const { opens, comes, saysSo, looked, debugged, known, left, keeper, page, all } = await open();
  // tabs of theirs come just as a page opens one: in their window, and in that of Ovis, where a link of another program may come, too
  saysSo(page);
  comes(201, 1, 7, "target 7");
  comes(202, 2, page, "target 7");
  await until(() => looked.includes(202) && !debugged.has(202));
  comes(203, 2, page, `target ${page}`);
  await until(() => known().includes(203));
  // a pop-up has a window of its own
  await opens(204, 3);
  // no page says that it opens this one
  comes(205, 2, page, `target ${page}`);
  await until(() => debugged.size === 3);
  expect([looked, known()]).toEqual([[202, 203, 204], [keeper, page, 203, 204]]);
  await all.ends();
  expect(left()).toEqual([7, 201, 202, 205]);
});

test("one that is on its way as the window of Ovis closes is closed with it", async () => {
  const { comes, saysSo, slow, looked, tabs, left, page, all, makes } = await open(), says = Promise.withResolvers<void>();
  slow.set("make", says.promise).set("ask 202", says.promise);
  saysSo(page);
  comes(202, 2, page, `target ${page}`);
  const asked = makes().then(() => "it came", () => "it did not");
  await until(() => looked.includes(202) && tabs.size === 5);
  const ends = all.ends();
  says.resolve();
  expect(await asked).toBe("it did not");
  await ends;
  expect(left()).toEqual([7]);
});

test("one that the person takes out of the group is theirs, also while Chrome is still letting the gate at it", async () => {
  const { opens, slow, stands, tabs, looked, gone, known, left, page, all, makes, letsGo } = await open(), says = Promise.withResolvers<void>(), next = page + 1;
  await opens(202);
  stands(202, -1);
  await until(() => !known().includes(202));
  // a page that an agent has just asked for
  slow.set(`ask ${next}`, says.promise);
  const made = makes().then(() => "it came", () => "it did not");
  await until(() => looked.includes(next) && tabs.get(next)!.group !== -1);
  stands(next, -1);
  // and a window of a page, which Chrome has let go of for a moment
  await opens(203);
  await until(() => tabs.get(203)!.group !== -1);
  slow.set("attach 203", says.promise);
  letsGo(203, "target_closed");
  await until(() => looked.filter((id) => id === 203).length === 2);
  stands(203, -1);
  await until(() => !known().includes(203) && !known().includes(next));
  says.resolve();
  expect(await made).toBe("it did not");
  // one that is only moved, with its group, is Ovis's still
  stands(page, -1);
  stands(page, 5);
  await until(() => gone.length === 2);
  await all.cdp.call("Page.reload", {}, "tab 1");
  expect([gone, known().includes(page)]).toEqual([["target 202", "target 203"], true]);
  await all.ends();
  expect(left()).toEqual([7, next, 202, 203]);
});

test("what they take while it closes stays with them", async () => {
  const { opens, slow, stands, goesTo, tabs, left, keeper, page, all, closes, makes } = await open(), other = await makes(), first = Promise.withResolvers<void>();
  // Chrome has not told of it yet
  await until(() => tabs.get(other)!.group !== -1);
  tabs.get(other)!.group = -1;
  await closes(other);
  await opens(202);
  await until(() => tabs.get(202)!.group !== -1);
  slow.set(`close ${page}`, first.promise);
  const ends = all.ends();
  stands(202, -1);
  goesTo(keeper, "https://news.test/");
  first.resolve();
  await ends;
  expect(left()).toEqual([7, keeper, other, 202]);
});

test("\"Cancel\" in Chrome's bar ends it all: what stands open is theirs, and nothing comes any more", async () => {
  const { letsGo, slow, tabs, debugged, looked, gone, known, left, makes, opens, keeper, page, all } = await open(), says = Promise.withResolvers<void>();
  await opens(202);
  // one is asked for just then, and of another one Chrome has let go for a moment
  slow.set("make", says.promise).set("ask 202", says.promise);
  const made = makes().then(() => "it came", () => "it did not");
  letsGo(202, "target_closed");
  await until(() => looked.length === 2 && tabs.size === 5);
  // it is said of each that is asked something
  for (const id of [...debugged, keeper]) letsGo(id, "canceled_by_user");
  // the empty one is Ovis's until it has closed
  expect([known(), all.stands]).toEqual([[keeper], false]);
  says.resolve();
  expect(await made).toBe("it did not");
  await until(() => tabs.size === 3 && debugged.size === 0);
  expect([left(), gone]).toEqual([[7, page, 202], ["target 202", "keeper", `target ${page}`]]);
  await all.ends();
  expect(left()).toEqual([7, page, 202]);
});

test("\"Cancel\" is that also where Chrome is only just letting the gate at the one page there is", async () => {
  const { letsGo, slow, looked, known, left, tabs, page } = await open();
  slow.set(`ask ${page}`, new Promise(() => { /* it never says it */ }));
  letsGo(page, "target_closed");
  await until(() => looked.includes(page));
  letsGo(page, "canceled_by_user");
  expect(known()).not.toContain(page);
  await until(() => tabs.size === 2);
  expect(left()).toEqual([7, page]);
});

test("recovers after a long transient detach and another short one, but never after Cancel", async () => {
  const { letsGo, page, debugged, looked, all, tabs } = await open();
  const turns = async (): Promise<void> => { for (let turn = 0; turn < 30; turn++) await Promise.resolve(); };
  jest.useFakeTimers();
  try {
    letsGo(page, "target_closed");
    // The browser refuses debugger.attach while another extension has a popup open.
    debugged.add(page);
    for (const delay of [150, 150, 300, 500]) { jest.advanceTimersByTime(delay); await turns(); }
    debugged.delete(page);
    jest.advanceTimersByTime(750);
    await turns();
    expect(debugged.has(page)).toBe(true);
    letsGo(page, "target_closed");
    jest.advanceTimersByTime(150);
    await turns();
    expect(debugged.has(page)).toBe(true);
    const count = looked.length;
    letsGo(page, "canceled_by_user");
    await turns();
    jest.advanceTimersByTime(5_000);
    await turns();
    expect([looked.length, debugged.has(page), tabs.has(page)]).toEqual([count, false, true]);
  } finally { jest.useRealTimers(); await all.ends(); }
});

test("a page that they take while Chrome has let go of it is not even looked at again", async () => {
  const { letsGo, stands, looked, left, known, page, all } = await open(), turns = async (): Promise<void> => { for (let turn = 0; turn < 30; turn += 1) await Promise.resolve(); };
  jest.useFakeTimers();
  letsGo(page, "target_closed");
  stands(page, -1);
  await turns();
  for (let nth = 0; nth < 4; nth += 1) {
    jest.advanceTimersByTime(300);
    await turns();
  }
  expect([looked, known().includes(page)]).toEqual([[], false]);
  jest.useRealTimers();
  await all.ends();
  expect(left()).toEqual([7, page]);
});

test("a page that comes as they have pressed \"Cancel\" is let alone: no bar comes again for it, and it goes into no group", async () => {
  const { letsGo, slow, is, tabs, looked, left, makes, page } = await open(), [one, other] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()], first = page + 1;
  // one waits for its group, as they drag a tab, and one is only being made
  slow.set("make", one.promise);
  const stands = makes();
  await until(() => tabs.has(first));
  slow.set("make", other.promise);
  const comes = makes().then(() => "it came", () => "it did not");
  await until(() => tabs.has(first + 1));
  is.dragged = true;
  one.resolve();
  await stands;
  await until(() => is.refused > 0);
  looked.length = 0;
  letsGo(page, "canceled_by_user");
  other.resolve();
  is.dragged = false;
  expect(await comes).toBe("it did not");
  await until(() => tabs.size === 3);
  expect([looked, is.joined.includes(first), is.joined.includes(first + 1), left()]).toEqual([[], false, false, [7, page, first]]);
});

test("where they take the whole group to another window, what comes next comes there", async () => {
  const { stands, tabs, makes, comes, saysSo, known, left, keeper, page, all } = await open();
  for (const id of [keeper, page]) stands(id, -1);
  for (const id of [keeper, page]) {
    tabs.get(id)!.window = 4;
    stands(id, 5);
  }
  await until(() => known().length === 2);
  const next = await makes();
  expect([tabs.get(next)!.window, known()]).toEqual([4, [keeper, page, next]]);
  // also what a page opens, though a tab of theirs is in front there
  tabs.set(8, { window: 4, group: -1, url: "https://news.test/" });
  saysSo(page);
  comes(203, 4, 8, `target ${page}`);
  await until(() => known().includes(203));
  await all.ends();
  expect(left()).toEqual([7, 8]);
});

test("a page that they put into a group of their own stays in it, also one that has never stood in that of Ovis", async () => {
  const { stands, is, tabs, known, opens, page, all } = await open();
  // Chrome takes this one into none, as it does with a pop-up
  is.unfit = true;
  await opens(202);
  tabs.get(202)!.group = 9;
  stands(page, 9);
  await until(() => !known().includes(page));
  await all.ends();
  expect([...tabs].map(([id, { group }]) => [id, group])).toEqual([[7, -1], [page, 9], [202, 9]]);
});

test("where Chrome opens no window it is over as it ends", async () => {
  const { is } = browser(), kept: (readonly Standing[])[] = [], all = new Tabs((tabs) => { kept.push(tabs); });
  is.shut = true;
  await expect(all.opens()).rejects.toThrow("no window");
  await all.ends();
  expect([kept, all.stands]).toEqual([[[]], false]);
});

test("a page that they take just as Chrome lets the debugger at it again is asked nothing", async () => {
  const { letsGo, stands, slow, looked, heard, debugged, left, known, page, all } = await open(), lets = Promise.withResolvers<void>();
  slow.set(`attach ${page}`, lets.promise);
  letsGo(page, "target_closed");
  await until(() => looked.includes(page));
  stands(page, -1);
  await until(() => !known().includes(page));
  heard.length = 0;
  lets.resolve();
  await until(() => looked.length === 1 && !debugged.has(page));
  await all.ends();
  expect([heard.includes(page), left()]).toEqual([false, [7, page]]);
});

test("a page that they take out is asked nothing from that moment on, also while another one waits for its group", async () => {
  const { is, slow, stands, tabs, heard, makes, left, page, all } = await open(), says = Promise.withResolvers<void>();
  slow.set("make", says.promise);
  const made = makes();
  await until(() => tabs.has(page + 1));
  is.dragged = true;
  says.resolve();
  await made;
  await until(() => is.refused > 0);
  heard.length = 0;
  stands(page, -1);
  await expect(all.cdp.call("Page.reload", {}, "tab 1")).rejects.toThrow("No tab found with that name");
  expect(heard).not.toContain(page);
  is.dragged = false;
  await all.ends();
  expect(left()).toEqual([7, page]);
});

test("nor is one the gate's whose answer was on its way as they took it", async () => {
  const { letsGo, stands, slow, heard, left, known, page, all } = await open(), says = Promise.withResolvers<void>(), came: unknown[] = [];
  all.cdp.on("Target.attachedToTarget", ({ targetInfo }) => { came.push(targetInfo); });
  slow.set(`say ${page}`, says.promise);
  heard.length = 0;
  letsGo(page, "target_closed");
  await until(() => heard.includes(page));
  stands(page, -1);
  await until(() => !known().includes(page));
  says.resolve();
  for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
  expect(came).toEqual([]);
  await all.ends();
  expect(left()).toEqual([7, page]);
});

test("a window of a page that they have taken out is theirs, also where Chrome had let go of that page for a moment", async () => {
  const { comes, saysSo, letsGo, slow, stands, looked, debugged, known, left, makes, page, all } = await open(), second = await makes(), says = Promise.withResolvers<void>();
  slow.set(`ask ${page}`, says.promise);
  letsGo(page, "target_closed");
  await until(() => looked.includes(page));
  stands(page, -1);
  await until(() => !known().includes(page));
  says.resolve();
  saysSo(second);
  comes(202, 2, page, `target ${page}`);
  await until(() => looked.includes(202) && !debugged.has(202));
  comes(203, 2, second, `target ${second}`);
  await until(() => known().includes(203));
  expect(known().includes(202)).toBe(false);
  await all.ends();
  expect(left()).toEqual([7, page, 202]);
});

test("a page closes also while Chrome has let go of it, and the gate answers what the last one of the group asks", async () => {
  const { letsGo, stands, goes, tabs, debugged, known, gone, left, makes, closes, keeper, page, all } = await open(), last = await makes();
  letsGo(page, "target_closed");
  await closes(page);
  // they close the empty tab
  goes(keeper);
  expect([known(), gone, all.stands]).toEqual([[last], [`target ${page}`, "keeper"], false]);
  tabs.get(last)!.asks = true;
  const closed = closes(last);
  await until(() => tabs.get(last)!.group === -1);
  // Chrome tells of it as if they had taken it out
  stands(last, -1);
  for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
  expect(debugged.has(last)).toBe(true);
  await all.cdp.call("Page.handleJavaScriptDialog", { accept: true }, "tab 2");
  await closed;
  expect(left()).toEqual([7]);
});

test("the empty tab is theirs once they have gone somewhere in it, or have taken it out", async () => {
  for (const does of ["goes", "goes to a page of Chrome's", "takes it out"]) for (const ends of ["the window is over", "the gate closes it", "they cancel"]) {
    const { goesTo, stands, letsGo, tabs, left, keeper, page, known, all, closes } = await open();
    if (does !== "takes it out") goesTo(keeper, does === "goes" ? "https://news.test/" : "chrome://settings/");
    else {
      stands(keeper, -1);
      await until(() => !known().includes(keeper));
    }
    if (ends === "the gate closes it") for (const id of [page, keeper]) await closes(id);
    if (ends === "they cancel") letsGo(page, "canceled_by_user");
    await until(() => ends !== "they cancel" || [...tabs.values()].every(({ group }) => group === -1));
    await all.ends();
    expect([does, ends, left(), known()]).toEqual([does, ends, ends === "they cancel" ? [7, keeper, page] : [7, keeper], []]);
  }
});

test("by which address a site answers is asked in the empty tab, and nothing of it comes there", async () => {
  const { all, sites, looked, tabs, left, keeper } = await open();
  sites.set("https://shop.test", { address: "93.184.216.34" }).set("https://leads.test", { address: "[2606:4700::1111]", leadsOn: true });
  for (const [origin, address] of [["https://shop.test", "93.184.216.34"], ["https://leads.test", "[2606:4700::1111]"], ["https://none.test", undefined]] as const) {
    // it is good for a moment
    expect([origin, await all.answers(origin), await all.answers(origin), tabs.get(keeper)!.url]).toEqual([origin, address, address, "about:blank"]);
  }
  expect(looked).toEqual([keeper, keeper, keeper]);
  // nor is it asked anything more as it closes
  await all.ends();
  expect([looked.length, left()]).toEqual([3, [7]]);
  // but where something else has come into it
  const next = await open();
  next.goesTo(next.keeper, "about:blank");
  await next.all.ends();
  expect([next.looked, next.left()]).toEqual([[next.keeper], [7]]);
});

test("a site that never answers is waited for a while, and the next one is asked in the same tab", async () => {
  const { all, is, sites, debugged, left, keeper } = await open(), turns = async (): Promise<void> => { for (let turn = 0; turn < 60; turn += 1) await Promise.resolve(); };
  sites.set("https://shop.test", { address: "93.184.216.34" });
  is.mute = true;
  jest.useFakeTimers();
  const said = all.answers("https://slow.test");
  await turns();
  expect(debugged.has(keeper)).toBe(true);
  jest.advanceTimersByTime(4_000);
  expect(await said).toBeUndefined();
  jest.useRealTimers();
  is.mute = false;
  expect([debugged.has(keeper), await all.answers("https://shop.test")]).toEqual([false, "93.184.216.34"]);
  await all.ends();
  expect(left()).toEqual([7]);
});

test("where the empty tab is closed, or theirs, that is asked in another one, and theirs is left alone", async () => {
  for (const does of ["closes it", "goes somewhere in it", "takes it out"]) {
    const { all, sites, goes, goesTo, stands, standing, tabs, gone, looked, left, keeper, page, closes } = await open();
    sites.set("https://shop.test", { address: "93.184.216.34" });
    if (does === "closes it") goes(keeper);
    if (does === "goes somewhere in it") goesTo(keeper, "https://news.test/");
    if (does === "takes it out") stands(keeper, -1);
    expect(await all.answers("https://shop.test")).toBe("93.184.216.34");
    const another = standing().find(({ keeps }) => keeps)!.id;
    expect([does, another === keeper, tabs.get(keeper)?.url, looked.at(-1)]).toEqual([does, false, does === "closes it" ? undefined : does === "takes it out" ? "about:blank" : "https://news.test/", another]);
    // the gate hears of it only where the window has none that it knows any more
    expect([gone, all.stands]).toEqual(does === "goes somewhere in it" ? [[], true] : [["keeper"], false]);
    await closes(page);
    await all.ends();
    expect([does, left()]).toEqual([does, does === "closes it" ? [7] : [7, keeper]]);
  }
});

test("nothing is asked in the empty tab where they go somewhere in it just then", async () => {
  const { all, sites, slow, goesTo, tabs, debugged, left, keeper } = await open(), says = Promise.withResolvers<void>();
  sites.set("https://shop.test", { address: "93.184.216.34" });
  slow.set(`ask ${keeper}`, says.promise);
  const asked = all.answers("https://shop.test");
  await until(() => debugged.has(keeper));
  goesTo(keeper, "https://news.test/");
  says.resolve();
  expect([await asked, tabs.get(keeper)!.url]).toEqual([undefined, "https://news.test/"]);
  await all.ends();
  expect(left()).toEqual([7, keeper]);
});

test("a tab that they drag out of the group just as it is to close is theirs", async () => {
  for (const which of ["a page", "the empty tab", "a page of before", "the empty tab of before"]) {
    const { is, tabs, left, standing, keeper, page, all, closes } = await open(), id = which.startsWith("a page") ? page : keeper, kept = standing();
    is.dragged = true;
    const closed = which.endsWith("of before") ? clears(kept) : id === page ? closes(page) : all.ends();
    await until(() => is.refused > 0);
    // Chrome tells of it as they have let go of it
    tabs.get(id)!.group = -1;
    is.dragged = false;
    await closed;
    if (id === page) await all.ends();
    expect([which, left()]).toEqual([which, [7, id]]);
  }
});

test("while somebody drags a tab Chrome edits none: what is wanted then is done once they have let go of it", async () => {
  const { is, slow, tabs, left, keeper, page, all, makes, closes } = await open(), later = async <T>(asks: () => Promise<T>): Promise<T> => {
    is.dragged = true;
    is.refused = 0;
    const done = asks();
    await until(() => is.refused > 0);
    is.dragged = false;
    return done;
  };
  const next = await later(makes);
  await until(() => tabs.get(next)!.group !== -1);
  await later(() => closes(page));
  expect([...tabs.keys()]).toEqual([7, keeper, next]);
  // it is made, and they begin to drag before it stands in the group
  const says = Promise.withResolvers<void>();
  slow.set("make", says.promise);
  const made = makes();
  await until(() => tabs.has(next + 1));
  await later(async () => { says.resolve(); });
  await until(() => tabs.get(next + 1)!.group !== -1);
  await closes(await made);
  await later(() => all.ends());
  expect(left()).toEqual([7]);
});

test("a page that asks whether it is to be left asks nobody once no gate is there to answer it", async () => {
  for (const ends of ["the window is over", "the next one clears it"]) {
    const { tabs, debugged, left, standing, page, opens, all } = await open();
    await opens(202);
    await until(() => tabs.get(202)!.group !== -1);
    for (const id of [page, 202]) tabs.get(id)!.asks = true;
    if (ends === "the window is over") await all.ends();
    else await clears(standing());
    debugged.clear();
    expect([ends, left()]).toEqual([ends, [7]]);
  }
});

test("of what an earlier one has left that is closed which is Ovis's still", async () => {
  for (const theirs of ["nothing", "a page", "the empty tab", "a pop-up"]) {
    const { tabs, stands, goesTo, left, standing, page, keeper, opens, debugged } = await open();
    // a pop-up has a window without a bar of tabs, and stands in no group
    await opens(203, 3);
    await until(() => tabs.get(203)!.group !== -1);
    const kept = [...standing().map((one) => one.id === 203 ? { id: 203 } : one), { id: 999, group: 5 }];
    stands(203, -1);
    goesTo(page, "https://shop.test/");
    // nobody was there to hear of it
    if (theirs === "a page") tabs.get(page)!.group = -1;
    if (theirs === "the empty tab") tabs.get(keeper)!.url = "https://news.test/";
    if (theirs === "a pop-up") tabs.get(203)!.group = 9;
    // Chrome has let go of all with the one of before
    debugged.clear();
    await clears(kept);
    if (theirs === "a pop-up") tabs.get(203)!.group = -1;
    expect([theirs, left()]).toEqual([theirs, theirs === "nothing" ? [7] : [7, theirs === "a page" ? page : theirs === "a pop-up" ? 203 : keeper]]);
  }
});

test("drops an attachment that finishes after the gate's reattach deadline", async () => {
  const { letsGo, slow, page, debugged, heard, all } = await open();
  const reply = Promise.withResolvers<void>(), next: string[] = [];
  slow.set(`say ${page}`, reply.promise);
  heard.length = 0;
  all.cdp.on("Target.attachedToTarget", ({ sessionId }) => next.push(String(sessionId)));
  jest.useFakeTimers();
  try {
    letsGo(page, "target_closed");
    jest.advanceTimersByTime(150);
    for (let turn = 0; turn < 30; turn++) await Promise.resolve();
    expect(heard).toContain(page);
    jest.advanceTimersByTime(3_200);
    reply.resolve();
    for (let turn = 0; turn < 30; turn++) await Promise.resolve();
    expect([next, debugged.has(page)]).toEqual([[], false]);
  } finally { reply.resolve(); jest.useRealTimers(); await all.ends(); }
});
