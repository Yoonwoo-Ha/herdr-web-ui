import { afterAll, expect, jest, test } from "bun:test";
import { offerIn } from "../../packages/browser/bridge.ts";
import { Bridge, BridgedChrome, type KeptBridged } from "../host/services/browser/own-bridge.ts";
import { identity, wayTo } from "../host/services/browser/own-bridge.test-helpers.ts";
import { until } from "../host/services/browser/own-computer.test-helpers.ts";
import type { Known } from "./ovis.ts";
import type { FromWindow, FromWorker, Shown } from "./said.ts";

type Listener = (...given: never[]) => void;
/** An event of Chrome's, which this has come. */
function event() {
  const all = new Set<Listener>();
  return { addListener: (one: Listener) => { all.add(one); }, removeListener: (one: Listener) => { all.delete(one); }, comes: (...given: unknown[]) => { for (const one of all) one(...given as never[]); } };
}
/** What this extension asks of Chrome, and what has become of it. This Chrome takes its time with who may debug it, and then lets nobody. */
function browser(before: { local: object; session: object }) {
  const isFull = (): boolean => is.full, isDeaf = (): boolean => is.deaf, area = (all: Record<string, unknown>) => ({ all, get: async (name: string) => { if (isDeaf()) throw new Error("the disk does not answer"); return { [name]: all[name] }; }, set: async (what: object) => { if (isFull()) throw new Error("no space left"); Object.assign(all, structuredClone(what)); } });
  const is = { /** the document that nobody sees */ document: false, closed: [] as number[], ungrouped: [] as number[], badge: "", alarms: new Set<string>(), reloads: 0, windows: 0, /** those tabs take until then to close */ closes: new Map<number, Promise<void>>(), /** a window takes until then to open */ opens: Promise.resolve(), /** Chrome takes until then to say on what it runs */ says: Promise.resolve(), /** the disk takes nothing */ full: false, /** nor says it anything */ deaf: false }, debugs = Promise.withResolvers<void>(), keys = new Map<string, unknown>(), tabs = new Set<number>();
  const onAlarm = event(), onUpdateAvailable = event(), onConnect = event(), onRemoved = event();
  const chrome = {
    storage: { local: area(before.local as Record<string, unknown>), session: area(before.session as Record<string, unknown>) },
    alarms: { onAlarm, create: async (name: string) => { is.alarms.add(name); }, clear: async (name: string) => is.alarms.delete(name) },
    offscreen: {
      createDocument: async () => { if (is.document) throw new Error("Only a single offscreen document may be created."); is.document = true; },
      closeDocument: async () => { if (!is.document) throw new Error("No current offscreen document."); is.document = false; },
    },
    action: { setBadgeText: async ({ text }: { text: string }) => { is.badge = text; }, setBadgeBackgroundColor: async () => undefined },
    runtime: { onConnect, onUpdateAvailable, onInstalled: event(), onStartup: event(), getManifest: () => ({ version: "0.1.0" }), getPlatformInfo: async () => { await is.says; return { os: "mac" }; }, reload: () => { is.reloads += 1; } },
    windows: { create: async () => { is.windows += 1; await is.opens; const id = 100 + is.windows; tabs.add(id); return { id: is.windows, tabs: [{ id }] }; } },
    tabs: {
      onRemoved, onCreated: event(), onUpdated: event(), group: async () => 1, query: async () => [], ungroup: async (id: number) => { is.ungrouped.push(id); },
      create: async () => ({ id: 900 + is.windows }), get: async (id: number) => { if (is.closed.includes(id)) throw new Error(`No tab with id: ${id}.`); return { active: false, groupId: id === 13 ? -1 : id < 100 ? 3 : 1 }; }, discard: async (id: number) => ({ id }), remove: async (id: number) => { await is.closes.get(id); is.closed.push(id); if (tabs.delete(id)) onRemoved.comes(id); },
    },
    tabGroups: { update: async () => undefined },
    debugger: { onEvent: event(), onDetach: event(), /** but at the empty tabs, of which it says that they are that */ attach: async ({ tabId }: { tabId: number }) => { if (tabId < 200) return; await debugs.promise; throw new Error("not here"); }, detach: async () => undefined, sendCommand: async () => ({ targetInfo: { url: "about:blank" } }) },
  };
  const done = <T>(result: T): object => { const asks: { result: T; onsuccess?: () => void } = { result }; queueMicrotask(() => asks.onsuccess?.()); return asks; };
  const store = { get: (name: string) => done(keys.get(name)), put: (key: unknown, name: string) => done(keys.set(name, key)), delete: (name: string) => done(keys.delete(name)) };
  return { is, chrome, keys, debugs, indexedDB: { open: () => done({ createObjectStore: () => undefined, close: () => undefined, transaction: () => { const one: { objectStore: () => object; oncomplete?: () => void } = { objectStore: () => store }; setImmediate(() => { one.oncomplete?.(); }); return one; } }) } };
}

/** An Ovis at that address, whose person may offer it. `left`: one that it was connected to is to hear that it is so no more. */
function ovis(at: string, left = false) {
  const its = identity(), chromes = new Map<string, BridgedChrome>(), adds = (given: KeptBridged): BridgedChrome => {
    // the one of before by that key, as own-chromes.ts has it
    for (const [id, one] of chromes) if (one.key === given.extension && chromes.delete(id)) void one.forgets();
    const chrome = new BridgedChrome(given, { changed: () => undefined, ended: () => undefined, awaited: () => false, waits: { closes: 100 }, leaves: () => { chromes.delete(given.id); void chrome.forgets(); } });
    chromes.set(given.id, chrome);
    return chrome;
  };
  const bridge = new Bridge({ identity: () => its, name: () => "home-pc", adds, tells: () => () => undefined, knows: (key) => [...chromes.values()].find((chrome) => chrome.key === key) });
  return { at, its, chromes, bridge, way: wayTo(() => bridge.comes(left || chromes.size > 0, at)), offers: async () => { const { hash } = await bridge.offers(), offer = offerIn(`${at}/settings${hash}`); if (typeof offer !== "object") throw new Error("nothing is offered there"); return offer; } };
}

const globals = globalThis as Record<string, unknown>, were = Object.fromEntries(["chrome", "indexedDB", "WebSocket", "fetch"].map((name) => [name, globals[name]]));
afterAll(() => { Object.assign(globals, were); });

test("the worker of the extension: what an earlier one has left, who is let in, what is kept of them, and a newer one of itself", async () => {
  const home = ovis("http://home-pc:7317"), old = ovis("http://192.168.0.5:7317", true), all = [home, old], evil = "https://evil.example";
  const known: Known = { at: old.at, key: old.its.public_key, name: "old-pc", as: "Mac" }, its = browser({ local: { ovises: [known] }, session: { tabs: [{ id: 11, group: 3 }, { id: 12, group: 3, keeps: true }, { id: 13, group: 3 }] } });
  let answers = "local";
  Object.assign(globals, {
    chrome: its.chrome, indexedDB: its.indexedDB,
    WebSocket: function dials(address: string) { return all.find(({ at }) => address.startsWith(at.replace("http", "ws")))!.way.dials(address); },
    fetch: async (address: URL, how: RequestInit) => { if ((how as { targetAddressSpace?: string }).targetAddressSpace !== (address.origin === evil ? "public" : answers)) throw new TypeError("Failed to fetch"); },
  });
  const { is, chrome, keys, debugs } = its, kept = (): unknown => chrome.storage.local.all["ovises"];
  // Chrome says nothing of what it keeps just as it begins. A window that asks for something then is let go of, and comes again; whatever wakes it next has it begin once more
  is.deaf = true;
  await import("./worker.ts");
  let isLetGo = false;
  chrome.runtime.onConnect.comes({ postMessage: () => undefined, onMessage: event(), onDisconnect: event(), disconnect: () => { isLetGo = true; } });
  await until(() => isLetGo);
  expect([kept(), old.way.wires.length, is.closed]).toEqual([[known], 0, []]);
  is.deaf = false;
  // one of the tabs of before does not close, as somebody drags it: all else goes on after a while, and until it has closed it is kept, and a newer one of this waits
  const drags = Promise.withResolvers<void>();
  is.closes.set(11, drags.promise);
  jest.useFakeTimers();
  chrome.alarms.onAlarm.comes();
  for (let turn = 0; turn < 200; turn += 1) await Promise.resolve();
  expect([is.closed, old.way.wires.length]).toEqual([[12], 0]);
  jest.advanceTimersByTime(5_000);
  jest.useRealTimers();
  await until(() => old.way.wires.length > 0);
  chrome.runtime.onUpdateAvailable.comes();
  await new Promise((over) => { setImmediate(over); });
  expect([is.reloads, (chrome.storage.session.all["tabs"] as { id: number }[]).map(({ id }) => id)]).toEqual([0, [11, 12, 13]]);
  drags.resolve();

  // tabs of before are closed, and their group with them, but for one that its person has taken out of it. The one that is known is gone to, and does not know this Chrome: so it is over
  await until(() => is.reloads === 1 && (chrome.storage.session.all["tabs"] as unknown[]).length === 0);
  is.reloads = 0;
  expect([new Set(is.closed), new Set(is.ungrouped)]).toEqual([new Set([11, 12]), new Set([11, 12])]);
  const told: FromWorker[] = [], /** so many pages were shown, one time or another */ pages = new Set<number>(), fromWindow = event(), closes = event();
  chrome.runtime.onConnect.comes({ postMessage: (what: FromWorker) => { told.push(structuredClone(what)); if ("ovises" in what) for (const one of what.ovises) pages.add(one.pages); }, onMessage: fromWindow, onDisconnect: closes });
  const says = (what: FromWindow): void => { fromWindow.comes(what); }, shown = (): readonly Shown[] | undefined => told.findLast((one) => "ovises" in one)?.ovises, connects = async (what: Omit<FromWindow & { do: "connect" }, "do" | "as">): Promise<unknown> => {
    told.length = 0;
    says({ do: "connect", as: "Mina's MacBook", ...what });
    return (await until(() => told.find((one) => "connected" in one))).connected;
  };
  await until(() => told.length > 0 && shown()?.length === 0);
  await until(() => !is.document);
  expect([kept(), keys.size, [...is.alarms]]).toEqual([[], 0, []]);

  // a site of the internet is not gone to at all, nor is one that does not answer
  const offer = await home.offers();
  expect([await connects({ offer, at: evil }), home.way.wires.length]).toEqual(["public", 0]);
  answers = "nowhere";
  expect([await connects({ offer, at: home.at }), home.way.wires.length]).toEqual(["silent", 0]);
  answers = "local";
  // one that says no is not kept, nor a key for it
  expect(await connects({ offer: { ...offer, secret: "A".repeat(22) }, at: home.at })).toBe("late");
  await until(() => keys.size === 0);
  expect([kept(), shown()]).toEqual([[], []]);

  expect(await connects({ offer, at: home.at })).toBeNull();
  const mine = { at: home.at, key: home.its.public_key, name: "home-pc", as: "Mina's MacBook" };
  await until(() => shown()?.length === 1);
  expect([shown(), kept(), keys.size, [...is.alarms], is.document]).toEqual([[{ ...mine, is: "here", pages: 0 }], [mine], 1, ["goes"], true]);
  expect([...home.chromes.values()].map((one) => one.kept())).toMatchObject([{ name: "Mina's MacBook", mac: true }]);

  // connected once more, it is the same one, by the same key. Where that could not be written down it is as soon as it can be
  const [key] = keys.values();
  chrome.storage.local.all["ovises"] = [];
  is.full = true;
  says({ do: "connect", as: "Another name", offer: await home.offers(), at: home.at });
  await until(() => shown()?.[0]?.as === "Another name");
  is.full = false;
  // whatever is another then: the way there is cut for a moment
  home.way.wires.at(-1)!.cuts();
  await until(() => shown()?.[0]?.is === "away");
  await until(() => shown()?.[0]?.is === "here" && (kept() as unknown[]).length === 1);
  expect(home.chromes.size).toBe(1);
  expect([shown()?.length, [...keys.values()][0] === key, kept()]).toEqual([1, true, [{ ...mine, as: "Another name" }]]);

  // a page is wanted: its window opens, and as long as that is there this one of it goes on
  const opened = Promise.withResolvers<void>();
  is.opens = opened.promise;
  const page = [...home.chromes.values()][0]!.openPage({ onFrame: () => undefined, onExit: () => undefined }).then(() => "it came", () => "it did not");
  await until(() => is.windows === 1);
  told.length = 0;
  chrome.runtime.onUpdateAvailable.comes();
  await until(() => told.some((one) => "ovises" in one));
  // its window is only on its way
  expect([is.reloads, chrome.storage.session.all["tabs"]]).toEqual([0, []]);
  // that cannot be written down just then, and is as soon as anything wakes this
  is.full = true;
  opened.resolve();
  await until(() => shown()?.[0]?.pages === 1);
  expect(chrome.storage.session.all["tabs"]).toEqual([]);
  is.full = false;
  // also as this computer is in a network again
  dispatchEvent(new Event("online"));
  await until(() => (chrome.storage.session.all["tabs"] as unknown[]).length > 0);
  told.length = 0;
  chrome.runtime.onUpdateAvailable.comes();
  await until(() => told.some((one) => "ovises" in one));
  expect(is.reloads).toBe(0);
  const [first, second] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()], keepers = (): number[] => (chrome.storage.session.all["tabs"] as { id: number }[]).map(({ id }) => id).filter((id) => id < 200);
  is.closes.set(101, first.promise).set(102, second.promise);
  says({ do: "stop", key: home.its.public_key });
  debugs.resolve();
  expect(await page).toBe("it did not");
  // the next one opens while that closes still: each is known until it is closed itself
  const next = [...home.chromes.values()][0]!.openPage({ onFrame: () => undefined, onExit: () => undefined }).then(() => "it came", () => "it did not");
  await until(() => is.windows === 2 && keepers().join() === "101,102");
  first.resolve();
  await until(() => keepers().join() === "102");
  expect(is.reloads).toBe(0);
  expect(await next).toBe("it did not");
  second.resolve();
  await until(() => is.reloads === 1);
  expect(chrome.storage.session.all["tabs"]).toEqual([]);
  // an empty tab is no page
  expect(pages).toEqual(new Set([0, 1]));

  // disconnected there it is forgotten on both sides, also where it is just being connected once more
  const platform = Promise.withResolvers<void>(), { length: wires } = home.way.wires;
  is.says = platform.promise;
  told.length = 0;
  says({ do: "connect", as: "Mina's MacBook", offer: await home.offers(), at: home.at });
  await until(() => home.way.wires.length > wires);
  says({ do: "leave", key: home.its.public_key });
  await until(() => shown()?.length === 0 && home.chromes.size === 0);
  platform.resolve();
  expect((await until(() => told.find((one) => "connected" in one))).connected).toBe("late");
  expect([shown(), home.chromes.size]).toEqual([[], 0]);
  await until(() => keys.size === 0 && is.alarms.size === 0 && !is.document);
  expect([kept(), is.badge]).toEqual([[], ""]);
  // nobody is told anything once that window is closed
  closes.comes();
  const { length } = told;
  expect((await home.offers()).name).toBe("home-pc");
  chrome.alarms.onAlarm.comes();
  expect(told.length).toBe(length);
});

test("a worker that begins anew knows the Ovis of before still, and is connected to it", async () => {
  const home = ovis("http://192.168.0.6:7317", true), mine = { at: home.at, key: home.its.public_key, name: "home-pc", as: "Mac" }, its = browser({ local: { ovises: [mine] }, session: { tabs: [{ id: 11, group: 3 }] } });
  Object.assign(globals, { chrome: its.chrome, indexedDB: its.indexedDB, WebSocket: function dials(address: string) { return home.way.dials(address); } });
  const { is, chrome } = its, written: unknown[] = [], { set } = chrome.storage.local;
  // the one before has left its document there
  is.document = true;
  chrome.storage.local.set = async (what) => { written.push(structuredClone(what)); return set(what); };
  // the same worker, begun once more
  const another = "./worker.ts?anew";
  await import(another);
  await until(() => is.closed.length === 1 && home.way.wires.length > 0);
  expect(is.document).toBe(true);
  // nothing was ever written but what it knew
  expect([chrome.storage.local.all["ovises"], written.filter((what) => "ovises" in (what as object) && JSON.stringify(what) !== JSON.stringify({ ovises: [mine] }))]).toEqual([[mine], []]);
});
