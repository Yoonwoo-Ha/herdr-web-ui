import { afterEach, describe, expect, jest, spyOn, test } from "bun:test";
import { type FromChrome, fromOvis, HEARD, fromChrome, type FromOvis, type Hello, LATE, offerIn, proofOf, written } from "../../../../packages/browser/bridge.ts";
import { Line } from "../../../../packages/browser/line.ts";
import { channelBinding } from "../../../../packages/mux/relay-e2ee.ts";
import type { WAITS } from "../../../browser-extension/ovis.ts";
import { CALL_WAIT_MS, Cdp, type Message } from "./chrome-cdp.ts";
import { Bridge, type BRIDGE_WAITS, BridgedChrome, FarGate, type KeptBridged, OFFER_MS } from "./own-bridge.ts";
import { AT, extension, hello, identity, keys, SITE, stranger, VERSION, wayTo } from "./own-bridge.test-helpers.ts";
import { until } from "./own-computer.test-helpers.ts";
import { clicked } from "./page-input.ts";

const HERE: Partial<typeof BRIDGE_WAITS> = { asks: 20, rarely: 40, hears: 60, back: 80, rests: 20, closes: 200, gives: 60_000 };

/** An Ovis, whose people may offer it, and the Chromes that are connected to it. After a restart it is the next one with what was `kept`. */
function ovis(its = identity(), kept: KeptBridged[] = [], waits: Partial<typeof BRIDGE_WAITS> = {}, name = "home-pc") {
  const chromes = new Map<string, BridgedChrome>(), ended: (number | undefined)[] = [], is = { awaited: false }, states: string[] = [], told: string[] = [];
  const adds = (given: KeptBridged): BridgedChrome => {
    // the one that was connected before by that key, as own-chromes.ts has it
    for (const [id, chrome] of chromes) if (chrome.key === given.extension && chromes.delete(id)) void chrome.forgets();
    const chrome = new BridgedChrome(given, { waits: { ...HERE, ...waits }, changed: () => { states.push(chrome.is); }, ended: (before) => { ended.push(before); }, awaited: () => is.awaited, leaves: () => { chromes.delete(given.id); void chrome.forgets(); } });
    chromes.set(given.id, chrome);
    return chrome;
  };
  for (const one of kept) adds(one);
  const bridge = new Bridge({ identity: () => its, name: () => name, adds, tells: (key) => () => { told.push(key); }, knows: (key) => [...chromes.values()].find((chrome) => chrome.key === key) });
  return { its, bridge, chromes, ended, is, states, /** the keys of those that have heard that nobody knows them here */ told, one: () => [...chromes.values()][0]!, kept: () => [...chromes.values()].map((chrome) => chrome.kept()), way: wayTo(() => bridge.comes(chromes.size > 0, AT)) };
}

/** Both, connected as their person connects them. */
async function connected(waits: { here?: Partial<typeof BRIDGE_WAITS>; there?: Partial<typeof WAITS> } = {}) {
  const here = ovis(undefined, [], waits.here), there = await extension(here, undefined, undefined, waits.there), { hash } = await here.bridge.offers();
  const { secret } = offerIn(`${AT}/${hash}`) as { secret: string };
  expect(await there.ovis.begins(secret)).toBe("welcome");
  const quiet = { onFrame: () => undefined, exits: [] as string[] };
  return { here, there, secret, opens: async () => here.one().openPage({ onFrame: quiet.onFrame, onExit: () => { quiet.exits.push("over"); } }), exits: quiet.exits };
}

afterEach(() => { jest.useRealTimers(); });

describe("who is let in", () => {
  test("nobody may come at all where nobody is expected", async () => {
    const { bridge } = ovis();
    expect(bridge.comes(false, AT)).toBeUndefined();
    const { id } = await bridge.offers();
    expect(bridge.comes(false, AT)).toBeDefined();
    expect([bridge.withdraws("another"), bridge.withdraws(id), bridge.comes(false, AT)]).toEqual([false, true, undefined]);
    bridge.stops();
    expect(bridge.comes(true, AT)).toBeUndefined();
  });

  test("whoever does not show its own key hears nothing", async () => {
    const here = ovis(), mine = await keys(), other = await keys();
    await here.bridge.offers();
    const before = await stranger(here, { hello: async (channel) => { await Promise.resolve(); return channel.slice().buffer; } });
    const ways: [string, (channel: Uint8Array) => Promise<string | ArrayBuffer>][] = [
      ["a proof by another key", async (channel) => hello(mine, { proof: await proofOf(other.own, channel) })(channel)],
      ["a proof of another channel", async (channel) => hello(mine, { proof: await proofOf(mine.own, channel.map((byte) => byte ^ 1)) })(channel)],
      ["no proof", async () => JSON.stringify({ type: "hello", speaks: [1], key: mine.key, name: "Chrome", ...VERSION })],
      ["a key that is none", async (channel) => hello(mine, { key: "A".repeat(122) })(channel)],
      ["no hello", async () => JSON.stringify({ type: "welcome", speaks: 1, name: "x", line: { id: "x", heard: 0 } })],
      ["a line that is far too long", async (channel) => hello(mine, { name: "x".repeat(61) })(channel)],
      ["what is no JSON", async () => "{"],
      ["something before its hello", async () => new Uint8Array([1, 2, 3]).buffer],
    ];
    expect([await before.over, before.heard]).toEqual([1_008, []]);
    for (const [what, says] of ways) {
      const one = await stranger(here, { hello: says });
      expect([what, await one.over, one.heard]).toEqual([what, 1_008, []]);
    }
    expect(here.chromes.size).toBe(0);
  });

  test("one that is not known is told so, and that it has heard that is known once it says so itself", async () => {
    const here = ovis(), mine = await keys();
    await here.bridge.offers();
    const one = await stranger(here, { hello: hello(mine) });
    await until(() => one.heard.length === 1);
    expect([one.answers(), here.told]).toEqual([[{ type: "refused", why: "unknown" }], []]);
    // it may be gone before that has come there
    here.way.wires[0]!.cuts();
    await one.over;
    const again = await stranger(here, { hello: hello(mine) });
    await until(() => again.heard.length === 1);
    expect(here.told).toEqual([]);
    await again.says(HEARD);
    expect([await again.over, here.told]).toEqual([1_008, [mine.key]]);
    // of one that is known, or has said nothing, that means nothing
    const other = await stranger(here, { hello: async () => HEARD });
    expect([await other.over, other.heard, here.told.length]).toEqual([1_008, [], 1]);
  });

  test("one that has gone before its proof was looked at uses nothing up", async () => {
    const here = ovis(), mine = await keys(), { secret } = offerIn(`${AT}/${(await here.bridge.offers()).hash}`) as { secret: string };
    const verify = crypto.subtle.verify.bind(crypto.subtle), looks = Promise.withResolvers<void>(), slow = spyOn(crypto.subtle, "verify").mockImplementation(async (...given: Parameters<typeof verify>) => { await looks.promise; return verify(...given); });
    try {
      const one = await stranger(here, { hello: hello(mine, { secret }) });
      await until(() => slow.mock.calls.length === 1);
      here.way.wires[0]!.cuts();
      await Promise.all([one.over, here.way.wires[0]!.over]);
      looks.resolve();
      expect(await slow.mock.results[0]!.value).toBe(true);
    } finally { slow.mockRestore(); }
    // as another one would: this one could be known by now
    const again = await stranger(here, { hello: hello(await keys(), { secret }) });
    await until(() => again.heard.length > 0);
    expect(again.answers()).toMatchObject([{ type: "welcome" }]);
  });

  test("one that is connected already, and is so anew, comes as the one that was offered", async () => {
    const { here, there, opens, exits } = await connected();
    await opens();
    const { id, hash } = await here.bridge.offers(), { secret } = offerIn(`${AT}/${hash}`) as { secret: string }, next = await extension(here, there.own, Promise.resolve(there.pair));
    expect(await next.ovis.begins(secret)).toBe("welcome");
    await until(() => there.is.over && there.own.windows.size === 0);
    expect([here.kept(), here.one().is, exits]).toEqual([[{ id, name: "Mina's MacBook", extension: there.pair.key, mac: true }], "ready", ["over"]]);
    // the offer is used
    expect(here.bridge.withdraws(id)).toBe(false);
  });

  test("a PC of any name is one that it can be connected to", async () => {
    const here = ovis(undefined, [], {}, "p".repeat(61)), there = await extension(here), offer = offerIn(`${AT}/${(await here.bridge.offers()).hash}`) as { secret: string; name: string };
    expect([await there.ovis.begins(offer.secret), offer.name, there.ovis.known.name]).toEqual(["welcome", "p".repeat(60), "p".repeat(60)]);
  });

  test("two hellos at once let nobody in", async () => {
    const here = ovis(), mine = await keys(), { hash } = await here.bridge.offers(), { secret } = offerIn(`${AT}/${hash}`) as { secret: string };
    const one = await stranger(here), says = await hello(mine, { secret })(channelBinding(one.channel)!);
    await Promise.all([one.says(says), one.says(says)]);
    expect([await one.over, one.heard]).toEqual([1_008, []]);
    // nor does the secret go with that
    const again = await stranger(here, { hello: hello(mine, { secret }) });
    await until(() => again.heard.length > 0);
    expect(again.answers()).toMatchObject([{ type: "welcome" }]);
  });

  test("a secret is good once, for the newest offer alone, and guessing does not use it up", async () => {
    const here = ovis(), [mine, other] = [await keys(), await keys()], old = offerIn(`${AT}/${(await here.bridge.offers()).hash}`) as { secret: string }, { id, hash } = await here.bridge.offers(), { secret } = offerIn(`${AT}/${hash}`) as { secret: string };
    for (const guess of [old.secret, "A".repeat(22)]) {
      const one = await stranger(here, { hello: hello(other, { secret: guess }) });
      expect([await one.over, one.answers()]).toEqual([1_008, [{ type: "refused", why: "late" }]]);
    }
    const one = await stranger(here, { hello: hello(mine, { secret, name: " Mina's MacBook " }) });
    await until(() => one.heard.length > 0);
    expect(one.answers()).toEqual([{ type: "welcome", speaks: 1, name: "home-pc", line: { id: expect.any(String), heard: 0 } }]);
    expect(here.kept()).toEqual([{ id, name: "Mina's MacBook", extension: mine.key, mac: true }]);
    const late = await stranger(here, { hello: hello(other, { secret }) });
    expect([await late.over, late.answers()]).toEqual([1_008, [{ type: "refused", why: "late" }]]);
    // one that is known needs none, and comes by its key wherever it is
    const again = await stranger(here, { hello: hello(mine, { name: "Mina's" }) });
    await until(() => again.heard.length > 0);
    expect([again.answers(), here.kept()]).toMatchObject([[{ type: "welcome" }], [{ id, name: "Mina's" }]]);
  });

  test("an offer is over after a while", async () => {
    jest.useFakeTimers();
    const { bridge } = ovis();
    await bridge.offers();
    jest.advanceTimersByTime(OFFER_MS - 1);
    expect(bridge.comes(false, AT)).toBeDefined();
    jest.advanceTimersByTime(1);
    expect(bridge.comes(false, AT)).toBeUndefined();
  });

  test("one that says nothing is not waited for, and of too many the one that has waited for longest goes", () => {
    jest.useFakeTimers();
    const { bridge } = ovis(), closed: number[] = [];
    const comes = (nth: number, from = `10.0.0.${nth}`): void => { bridge.comes(true, from)!.bind({ send: () => 1, close: () => { closed.push(nth); } }); };
    for (let nth = 0; nth < 8; nth += 1) comes(nth);
    expect(closed).toEqual([]);
    comes(8);
    comes(9);
    expect(closed).toEqual([0, 1]);
    // of one address three wait at most: nobody else gives way for the fourth
    for (let nth = 10; nth < 14; nth += 1) comes(nth, "10.0.0.7");
    expect(closed).toEqual([0, 1, 2, 3, 7, 10]);
    // whoever comes from outside takes no place from those
    const outside: number[] = [];
    for (let nth = 0; nth < 9; nth += 1) bridge.talks({ isOpen: () => true, send: async () => undefined, close: () => { outside.push(nth); } }, true);
    expect([closed.length, outside]).toEqual([6, [0]]);
    jest.advanceTimersByTime(10_000);
    expect([closed.toSorted((one, other) => one - other), outside]).toEqual([Array.from({ length: 14 }, (_, nth) => nth), [0, 1, 2, 3, 4, 5, 6, 7, 8]]);
  });

  test("one that had to give way before its socket was there is closed as that comes", async () => {
    const { bridge } = ovis(), closed: (number | undefined)[] = [], first = bridge.comes(true, AT)!;
    for (let nth = 0; nth < 3; nth += 1) bridge.comes(true, AT);
    first.bind({ send: () => 1, close: (code) => { closed.push(code); } });
    expect(closed).toEqual([1_008]);
    // and as this server stops
    const last = bridge.comes(true, AT)!;
    bridge.stops();
    last.bind({ send: () => 1, close: (code) => { closed.push(code); } });
    expect(closed).toEqual([1_008, 1_008]);
  });

  test("one that is too old, or too new, is told which of the two it is", async () => {
    const here = ovis(), mine = await keys();
    await here.bridge.offers();
    for (const [speaks, why] of [[[0], "extension"], [[2, 3], "ovis"]] as const) {
      const one = await stranger(here, { hello: hello(mine, { speaks: [...speaks] }) });
      expect([await one.over, one.answers()]).toEqual([1_008, [{ type: "refused", why }]]);
    }
  });

  test("the extension tells an Ovis of another key nothing, whatever stands at that address", async () => {
    const here = ovis(), fake = ovis(), heard: (string | Buffer)[] = [];
    await fake.bridge.offers();
    const there = await extension({ its: here.its, way: wayTo(() => {
      const owner = fake.bridge.comes(true, AT)!;
      return { ...owner, message: (raw) => { heard.push(raw); owner.message(raw); } };
    }) }, undefined, undefined, { answers: 60 });
    expect(await there.ovis.begins("S".repeat(22))).toBe("silent");
    expect([there.ovis.is, fake.chromes.size]).toEqual(["reaching", 0]);
    const all = Buffer.concat(heard.map((one) => Buffer.from(one))).toString("latin1");
    for (const word of ["speaks", "MacBook", "S".repeat(22), there.pair.key]) expect(all).not.toContain(word);
  });
});

describe("a Chrome that Ovis's extension brings", () => {
  test("a page opens there, is closed there, and its window goes as nobody wants it any more", async () => {
    const { here, there, opens } = await connected(), chrome = here.one();
    expect([chrome.is, there.ovis.is, there.ovis.known.name, chrome.onMac]).toEqual(["ready", "here", "home-pc", true]);
    here.is.awaited = true;
    const page = await opens(), other = await opens();
    expect([there.own.tabs.size, there.own.windows.size]).toEqual([2, 1]);
    page.close();
    await until(() => there.own.tabs.size === 1);
    other.close();
    // an agent may want another one soon: its window stays for a while
    await until(() => there.own.tabs.size === 0);
    expect(there.own.windows.size).toBe(1);
    await until(() => there.own.windows.size === 0);
    await opens();
    expect([there.own.tabs.size, there.own.windows.size, here.ended]).toEqual([1, 1, []]);
  });

  test("whoever sits there ends all of it: by closing its window, by Chrome's own bar, or by the button of the extension", async () => {
    const { here, there, opens, exits } = await connected();
    for (const ends of [async () => { for (const window of there.own.windows) window.closes(); }, async () => there.ovis.stops()]) {
      await opens();
      await opens();
      await ends();
      await until(() => exits.length === 2 && here.ended.length === 1);
      expect([there.own.tabs.size, there.own.windows.size, exits.splice(0), here.ended.splice(0), here.one().is]).toEqual([0, 0, ["over", "over"], [undefined], "ready"]);
    }
    await opens();
    expect(there.own.tabs.size).toBe(1);
  });

  test("a cut on the way ends nothing: the page stands, and what is asked meanwhile is refused at once or holds", async () => {
    const { here, there, opens, exits } = await connected({ there: { again: [60] } }), page = await opens(), [wire] = here.way.wires;
    await page.view({ width: 800, height: 600, sharpness: 1 });
    wire!.cuts();
    await until(() => here.one().is === "away" && there.ovis.is === "away");
    await expect(page.navigate(SITE)).rejects.toThrow("not reached just now");
    await page.view({ width: 640, height: 480, sharpness: 1 });
    await until(() => there.own.heard("Emulation.setDeviceMetricsOverride").at(-1)?.params?.["width"] === 640);
    expect([here.one().is, there.ovis.is, there.own.tabs.size, exits, here.ended, here.way.wires.length]).toEqual(["ready", "here", 1, [], [], 2]);
    await page.navigate(SITE);
  });

  test("pictures come again after a cut, also where nothing changes there", async () => {
    const { here, there, opens } = await connected();
    const page = await opens(), shown = (): number => there.own.heard("Page.startScreencast").length;
    await until(shown);
    const before = shown();
    here.way.wires[0]!.cuts();
    await until(() => here.way.wires.length === 2 && here.one().is === "ready");
    // that comes there after it
    await page.view({ width: 640, height: 480, sharpness: 1 });
    await until(() => there.own.heard("Emulation.setDeviceMetricsOverride").at(-1)?.params?.["width"] === 640);
    expect(shown()).toBe(before + 1);
  });

  test("a way that has gone without a word is found out from both ends, and the next one takes its place", async () => {
    const { here, there, opens, exits } = await connected();
    await opens();
    here.way.is.reached = false;
    here.way.wires[0]!.hangs();
    await until(() => here.one().is === "away" && there.ovis.is === "away");
    here.way.is.reached = true;
    await until(() => here.one().is === "ready" && there.ovis.is === "here");
    expect([there.own.tabs.size, exits, here.ended]).toEqual([1, [], []]);
  });

  test("Ovis starts anew: that Chrome comes back by itself, and nothing of before is left open there", async () => {
    const { here, there, opens } = await connected();
    await opens();
    const next = ovis(here.its, here.kept());
    there.is.dials = next.way.dials;
    here.bridge.stops();
    here.way.wires[0]!.cuts();
    await until(() => next.one().is === "ready" && there.ovis.is === "here");
    await until(() => there.own.windows.size === 0);
    expect(await next.one().openPage({ onFrame: () => undefined, onExit: () => undefined })).toBeDefined();
    expect(there.own.tabs.size).toBe(1);
  });

  test("the extension starts anew: its pages are over here, and who may work there is asked again", async () => {
    const { here, there, opens, exits } = await connected();
    await opens();
    here.way.wires[0]!.cuts();
    there.is.dials = () => { throw new Error("it is gone"); };
    const next = await extension(here, undefined, Promise.resolve(there.pair));
    next.ovis.goes();
    await until(() => here.one().is === "ready" && next.ovis.is === "here");
    expect([exits, here.ended.length, here.chromes.size]).toEqual([["over"], 1, 1]);
    expect(here.ended[0]).toBeNumber();
  });

  test("one that is away for long finds its pages closed, on both sides", async () => {
    const { here, there, opens, exits } = await connected({ here: { gives: 30 }, there: { gives: 30 } });
    await opens();
    here.way.is.reached = false;
    here.way.wires[0]!.cuts();
    await until(() => exits.length === 1 && there.own.windows.size === 0);
    here.way.is.reached = true;
    await until(() => here.one().is === "ready");
    await opens();
    expect([there.own.tabs.size, there.own.windows.size]).toEqual([1, 1]);
  });

  test("a page waits a moment for a Chrome that has gone just now, and no longer", async () => {
    // a busy computer takes its time to let it in again
    const { here, there, opens } = await connected({ here: { back: 10_000 } });
    here.way.is.reached = false;
    here.way.wires[0]!.cuts();
    await until(() => here.one().is === "away");
    const soon = opens();
    here.way.is.reached = true;
    there.ovis.goes();
    await soon;
    const gone = await connected();
    gone.here.way.is.reached = false;
    gone.here.way.wires[0]!.cuts();
    await until(() => gone.here.one().is === "away");
    await expect(gone.opens()).rejects.toMatchObject({ why: "closed" });
  });

  test("they disconnect it in Ovis: all of it is closed there first, and it comes no more", async () => {
    const { here, there, opens } = await connected(), chrome = here.one();
    await opens();
    here.chromes.clear();
    // it says that it has heard so: no more has to be known of it here
    expect(await chrome.forgets()).toBe(true);
    await until(() => there.is.over);
    expect([there.own.windows.size, there.own.tabs.size]).toEqual([0, 0]);
    // whatever wakes it
    const { length } = here.way.wires;
    there.ovis.goes();
    expect(here.way.wires.length).toBe(length);
    // one that hears that and stays is shut out
    const next = await connected({ here: { hears: 10_000 } }), one = await stranger(next.here, { hello: hello(next.there.pair) });
    await until(() => one.heard.length === 1);
    next.here.way.is.reached = false;
    await next.here.one().forgets();
    expect([await one.over, one.answers().findLast((said) => !(said instanceof ArrayBuffer))]).toEqual([1_000, { type: "refused", why: "unknown" }]);
  });

  test("they disconnect it there: Ovis hears of that, or it is over all the same", async () => {
    for (const reached of [true, false]) {
      const { here, there, opens } = await connected();
      await opens();
      if (!reached) here.way.wires[0]!.hangs();
      await there.ovis.leaves();
      await until(() => there.own.windows.size === 0);
      expect([there.is.over, here.chromes.size]).toEqual([true, reached ? 0 : 1]);
    }
  });
});

/** An Ovis into which somebody has broken: it says to the extension what they like. Its line is over as they say so. */
async function brokenInto() {
  const its = identity(), heard: FromChrome[] = [], hellos: Hello[] = [], is = { quiet: false };
  let now: { id: string; line: Line<FromOvis> } | undefined;
  const chrome = {
    comes({ line: had, ...hello }: Hello, carrier: Parameters<BridgedChrome["comes"]>[1]) {
      hellos.push(hello);
      if (is.quiet) return;
      const { id, line } = now ??= { id: crypto.randomUUID(), line: new Line({ longest: 1_000_000, most: 1_000_000, hears: (text) => { heard.push(fromChrome(text)!); }, lost: () => undefined, fails: () => undefined }) };
      void carrier.answers({ type: "welcome", speaks: 1, name: "home-pc", line: { id, heard: line.heard } });
      line.goes(carrier.sends, had?.id === id ? had.heard : 0);
    },
    hears: (_: unknown, piece: Uint8Array) => { now?.line.takes(piece); }, cut: () => { now?.line.cut(); },
  } as unknown as BridgedChrome;
  const way = wayTo(() => new Bridge({ identity: () => its, name: () => "home-pc", knows: () => chrome, adds: () => chrome, tells: () => () => undefined }).comes(true, AT)), there = await extension({ way, its });
  expect(await there.ovis.begins("S".repeat(22))).toBe("welcome");
  return {
    way, there, hellos, is,
    /** the next that the extension says, once there are so many */
    heard: async (many: number): Promise<FromChrome[]> => { await until(() => heard.length >= many); return heard.splice(0); },
    says: (cdp: Message) => { now!.line.says({ cdp }, written({ cdp }), true); },
    /** all of it is to close */
    closes: () => { now!.line.says({ closes: 7 }, written({ closes: 7 }), true); },
    starts: () => { now = undefined; way.wires.at(-1)!.cuts(); },
  };
}

describe("an Ovis into which somebody has broken", () => {
  const MAKES: Message = { id: 1, method: "Target.createTarget", params: { url: "about:blank" } };

  test("gets there what the gate in that Chrome lets through, and no window but for a page", async () => {
    const { there, says, heard } = await brokenInto();
    says({ method: "Page.startScreencast" });
    for (const method of ["Storage.getCookies", "Page.navigate", "Browser.close"]) says({ id: 5, method });
    expect([await heard(3), there.own.windows.size]).toEqual([Array.from({ length: 3 }, () => ({ cdp: { id: 5, error: { message: "no page is open there" } } })), 0]);
    // which tabs are open is said without one, and not to a page
    says({ id: 4, method: "Target.getTargets", params: { filter: [{}] } });
    expect([await heard(1), there.own.windows.size, there.own.heard("Target.getTargets")]).toEqual([[{ cdp: { id: 4, result: { targetInfos: await there.own.lists() } } }], 0, []]);
    says(MAKES);
    const { sessionId } = ((await heard(1))[0] as { cdp: Message }).cdp.result as { sessionId: string };
    says({ id: 6, method: "Storage.getCookies" });
    for (const [id, method, params] of [[7, "Network.getAllCookies", {}], [8, "Runtime.evaluate", { expression: "document.cookie" }], [9, "Page.navigate", { url: "file:///etc/passwd" }]] as const) says({ id, method, params, sessionId });
    expect((await heard(4)).map((said) => "cdp" in said && [said.cdp.id, said.cdp.error !== undefined, said.cdp.result])).toEqual([6, 7, 8, 9].map((id) => [id, true, undefined]));
    for (const method of ["Storage.getCookies", "Network.getAllCookies", "Runtime.evaluate", "Page.navigate"]) expect(there.own.heard(method)).toEqual([]);
  });

  test("which tabs are open is said to the Ovis that has asked for that, and not to one that has started since", async () => {
    const { there, says, starts, heard, way } = await brokenInto(), all = await there.own.lists(), late = Promise.withResolvers<typeof all>(), asks: Message = { id: 4, method: "Target.getTargets" };
    let asked = 0;
    there.own.lists = () => { asked += 1; return asked === 1 ? late.promise : all.slice(1); };
    says(asks);
    await until(() => asked === 1);
    starts();
    await until(() => way.wires.length === 2 && there.ovis.is === "here");
    late.resolve(all);
    says(asks);
    expect(await heard(1)).toEqual([{ cdp: { id: 4, result: { targetInfos: all.slice(1) } } }]);
  });

  test("a window of before says nothing to the Ovis that has started since, and does not take the next one with it", async () => {
    const { there, says, starts, heard, way } = await brokenInto();
    says(MAKES);
    await heard(1);
    there.own.slow();
    says({ ...MAKES, id: 2 });
    await until(() => there.own.waits() === 1);
    starts();
    await until(() => way.wires.length === 2 && there.ovis.is === "here");
    says({ ...MAKES, id: 2 });
    // what makes the one and closes the other goes on at once
    await until(() => there.own.waits() >= 3);
    there.own.does();
    await until(() => there.own.windows.size === 1);
    says({ ...MAKES, id: 3 });
    expect([await heard(2), there.own.tabs.size, there.own.windows.size]).toMatchObject([[{ cdp: { id: 2, result: {} } }, { cdp: { id: 3, result: {} } }], 2, 1]);
  });

  test("hears that all is closed only once it is, also where the person has just ended that themselves", async () => {
    const { there, says, closes, heard } = await brokenInto();
    says(MAKES);
    await heard(1);
    there.own.slow();
    const stops = there.ovis.stops();
    expect(await heard(1)).toEqual([{ empties: true }]);
    closes();
    says({ id: 5, method: "Page.reload" });
    expect(await heard(1)).toMatchObject([{ cdp: { id: 5 } }]);
    there.own.does();
    await stops;
    expect([(await heard(2)).at(-1), there.own.windows.size]).toEqual([{ closed: 7 }, 0]);
  });

  test("a picture that nobody saw in time is not shown late", async () => {
    const { there, says, heard, way } = await brokenInto(), isPicture = (said: FromChrome): boolean => "cdp" in said && said.cdp.method === "Page.screencastFrame";
    says(MAKES);
    const { sessionId } = ((await heard(1))[0] as { cdp: Message }).cdp.result as { sessionId: string };
    there.own.draws();
    expect((await heard(1)).map(isPicture)).toEqual([true]);
    // one is on its way as that is gone, and one comes later
    way.wires[0]!.hangs();
    there.own.draws();
    await until(() => there.ovis.is === "away");
    there.own.draws();
    await until(() => there.ovis.is === "here");
    says({ id: 9, method: "Page.reload", params: {}, sessionId });
    expect((await heard(1)).map((said) => "cdp" in said && said.cdp.id)).toEqual([9]);
  });
});

test("that all is closed is heard of what was asked last, and not of what took too long before", async () => {
  const { here, there } = await connected({ here: { closes: 400, hears: 10_000 } }), chrome = here.one(), asked: number[] = [];
  // an extension that says itself when it has closed what
  here.way.is.reached = false;
  const by = await (async () => { here.way.is.reached = true; const one = await stranger(here, { hello: hello(there.pair) }); here.way.is.reached = false; return one; })();
  await until(() => by.heard.length > 0);
  let serial = 0, told = 0;
  const tells = (said: FromChrome): void => {
    told += 1;
    line.says(said, written(said), true);
  };
  const line: Line<FromChrome> = new Line({
    longest: 1_000_000, most: 1_000_000, lost: () => undefined, fails: () => undefined,
    hears: (text) => {
      const said = fromOvis(text)!;
      if ("closes" in said) return void asked.push(said.closes);
      const { id, method } = said.cdp, result = method === "Target.createTarget" ? { targetId: `page-${serial += 1}`, sessionId: `on ${serial}` } : {};
      if (id !== undefined) tells({ cdp: { id, result } });
    },
  });
  line.goes((piece) => { void by.says(piece.buffer); }, 0);
  const pieces = setInterval(() => { for (const one of by.heard.splice(0)) if (typeof one !== "string") line.takes(new Uint8Array(one)); }, 1);
  try {
    const opens = (): Promise<unknown> => chrome.openPage({ onFrame: () => undefined, onExit: () => undefined });
    await opens();
    await chrome.lets();
    await opens();
    let isOver = false;
    const second = chrome.lets().then(() => { isOver = true; });
    await until(() => asked.length === 2);
    tells({ closed: asked[0]! });
    // until that is heard there
    line.asks();
    await until(() => !line.fits(told - 1));
    expect([isOver, asked[0] === asked[1]]).toEqual([false, false]);
    tells({ closed: asked[1]! });
    await second;
  } finally { clearInterval(pieces); }
});

describe("the way to Ovis", () => {
  test("one that says nothing is not waited for", async () => {
    const quiet = await extension({ way: wayTo(() => ({ stranger: true, bind() { /* it says nothing */ }, message() { /* nor hears it */ }, close() { /* nor ends it */ } })), its: identity() }, undefined, undefined, { answers: 40 });
    expect(await quiet.ovis.begins("S".repeat(22))).toBe("silent");
    // nor is one that takes the hello, and has no answer
    const { there, is, hellos, starts } = await brokenInto();
    expect([hellos.length, hellos[0]]).toMatchObject([1, { secret: "S".repeat(22), name: "Mina's MacBook", ...VERSION }]);
    is.quiet = true;
    starts();
    await until(() => hellos.length === 2);
    expect([there.ovis.is, hellos[1]!.secret]).toEqual(["away", undefined]);
  });

  test("as another way takes over, nothing is lost of what holds, and nothing is said twice", async () => {
    const { there, says, heard, way } = await brokenInto(), relay = { at: "wss://relay.test", id: "0".repeat(32) }, direct = there.is.dials;
    // the same Ovis behind a relay, which has a word of its own first and answers what it is asked by itself
    const far = (): WebSocket => {
      const inner = direct(AT), socket = { binaryType: "blob", onopen: null, onmessage: null, onclose: null, close: (code?: number, reason?: string) => { inner.close(code, reason); }, send: (data: string | ArrayBuffer) => { if (data === '{"type":"ping"}') socket.onmessage?.({ data: '{"type":"pong"}' } as MessageEvent); else inner.send(data); } } as unknown as WebSocket;
      inner.onopen = () => { socket.onmessage?.({ data: JSON.stringify({ type: "assigned", connection_id: "1".repeat(32), pc_online: true }) } as MessageEvent); };
      inner.onmessage = (event) => { socket.onmessage?.(event); };
      inner.onclose = (event) => { socket.onclose?.(event); };
      return socket;
    };
    let isHome = false;
    there.is.dials = (address) => { if (address.startsWith("wss://relay.test")) return far(); if (!isHome) throw new Error("not in this network"); return direct(address); };
    there.ovis.known = { ...there.ovis.known, relay };
    way.wires[0]!.cuts();
    await until(() => there.ovis.is === "here" && there.ovis.isFar);
    const all = Array.from({ length: 300 }, (_, nth) => nth + 1), answers: (number | undefined)[] = [];
    isHome = true;
    there.ovis.moves();
    for (const id of all) {
      says({ id, method: "Page.reload" });
      if (id % 3 === 0) answers.push(...(await heard(1)).map((said) => "cdp" in said ? said.cdp.id : undefined));
    }
    while (answers.length < all.length) answers.push(...(await heard(1)).map((said) => "cdp" in said ? said.cdp.id : undefined));
    expect(answers).toEqual(all);
    expect([there.ovis.isFar, there.ovis.is]).toEqual([false, "here"]);
  });

  test("a relay that says that the PC is not there is not waited at", async () => {
    let asked = 0;
    const relay = { at: "wss://relay.test", id: "0".repeat(32) }, there = await extension({ its: identity(), way: { dials: (address) => {
      if (address.startsWith("ws:")) throw new Error("not in this network");
      asked += 1;
      const socket = { binaryType: "blob", onopen: null, onmessage: null, onclose: null, send() { /* nobody hears it */ }, close() { /* nor that */ } } as unknown as WebSocket;
      setImmediate(() => { socket.onmessage?.({ data: JSON.stringify({ type: "assigned", connection_id: "1".repeat(32), pc_online: false }) } as MessageEvent); });
      return socket;
    } } }, undefined, undefined, { answers: 60_000, near: 5 });
    there.ovis.known = { ...there.ovis.known, relay };
    there.ovis.goes();
    // it tries again and again, and has nothing to wait for in between
    await until(() => asked >= 3);
    there.ovis.ends();
  });

  test("whoever connects it hears why it was not let in, and not that nobody answers", async () => {
    const here = ovis(), there = await extension(here), { secret } = offerIn(`${AT}/${(await here.bridge.offers()).hash}`) as { secret: string };
    expect([await there.ovis.begins("A".repeat(22)), there.is.over]).toEqual(["late", false]);
    here.bridge.withdraws();
    const again = await connected();
    // a door that is there for another one
    expect(await (await extension({ way: again.here.way, its: again.here.its })).ovis.begins(secret)).toBe("late");
  });

  test("a key that is not found in that time is waited for no longer, and nothing is said once it is", async () => {
    const here = ovis(), there = await extension(here, undefined, undefined, { answers: 40 }), finds = Promise.withResolvers<void>(), { secret } = offerIn(`${AT}/${(await here.bridge.offers()).hash}`) as { secret: string };
    there.is.finds = finds.promise;
    expect(await there.ovis.begins(secret)).toBe("silent");
    await here.way.wires[0]!.over;
    finds.resolve();
    await finds.promise;
    expect(here.chromes.size).toBe(0);
    // the offer is there still, for the same Chrome with as long to answer as usual: a busy computer needs more than those 40 ms
    const again = await extension(here, there.own, Promise.resolve(there.pair));
    expect(await again.ovis.begins(secret)).toBe("welcome");
  });

  test("whatever has it tried again while its person connects it does not come between", async () => {
    const here = ovis(), there = await extension(here), { secret } = offerIn(`${AT}/${(await here.bridge.offers()).hash}`) as { secret: string };
    let moments = 0;
    here.way.is.moment = () => { moments += 1; there.ovis.goes(); };
    expect([await there.ovis.begins(secret), here.way.wires.length, there.is.over]).toEqual(["welcome", 1, false]);
    expect(moments).toBeGreaterThan(3);
  });

  test("one that is let in as its person has just disconnected it is over all the same", async () => {
    const { here, there } = await connected({ there: { again: [20] } });
    here.way.wires[0]!.cuts();
    await until(() => here.way.wires.length === 2);
    await there.ovis.leaves();
    expect(there.is.over).toBe(true);
    await here.way.wires[1]!.over;
    expect([here.one().is, here.way.wires.length]).toEqual(["away", 2]);
  });

  test("the newest way is the one: the one before it is closed, and its end is no end of that Chrome", async () => {
    // on a busy computer a way may say nothing for a while, which is not what this looks at
    const { here, there } = await connected({ here: { hears: 10_000 } }), chrome = here.one();
    here.states.length = 0;
    const first = await stranger(here, { hello: hello(there.pair) });
    await until(() => first.heard.length === 1);
    const second = await stranger(here, { hello: hello(there.pair) });
    await until(() => second.heard.length === 1);
    expect(await first.over).toBe(1_000);
    await here.way.wires[1]!.over;
    // it is called otherwise there, and was never away
    expect([chrome.is, [...new Set(here.states)]]).toEqual(["ready", ["ready"]]);
  });

  test("a page that is wanted while its window closes comes into the next one", async () => {
    const { here, there, opens } = await connected();
    await opens();
    there.own.slow();
    const lets = here.one().lets(), page = opens();
    await until(() => there.own.waits() > 0);
    there.own.does();
    await lets;
    await page;
    expect([there.own.tabs.size, there.own.windows.size]).toEqual([1, 1]);
  });
});

describe("the way to the gate", () => {
  /** A gate as the page driver has it, over a line that is carried or not. */
  function far() {
    const said: Message[] = [], asked: { message: Message | undefined; holds: boolean }[] = [], line = { carried: true };
    let number = 100;
    const gate = new FarGate(Object.assign(line, { says: (one: { cdp?: Message }, _text: string, holds = false) => { asked.push({ message: one.cdp, holds }); } }) as unknown as ConstructorParameters<typeof FarGate>[0], () => number += 1, (message) => { said.push(message); });
    return { gate, line, said: () => said.splice(0), asked: () => asked.splice(0) };
  }
  const MAKES: Message = { id: 7, method: "Target.createTarget", params: { url: "about:blank" } }, NOT_REACHED = { code: -32_000, message: expect.stringContaining("not reached just now") };

  test("a page that comes after it was given up is closed again", () => {
    jest.useFakeTimers();
    const { gate, said, asked } = far();
    gate.takes(MAKES);
    expect([gate.has(), asked()]).toEqual([true, [{ message: { ...MAKES, id: 101 }, holds: false }]]);
    jest.advanceTimersByTime(CALL_WAIT_MS);
    expect([gate.has(), said()]).toEqual([false, [{ id: 7, error: NOT_REACHED }]]);
    gate.hears({ id: 101, result: { targetId: "T", sessionId: "S" } });
    expect([gate.has(), said(), asked()]).toEqual([false, [], [{ message: { method: "Target.closeTarget", params: { targetId: "T" } }, holds: true }]]);
  });

  test("two calls of the same number, as of two pages, are not mixed up, and one is answered once", () => {
    const { gate, said } = far(), other = far();
    gate.takes({ id: 1, method: "Page.reload", sessionId: "A" });
    gate.takes({ id: 1, method: "Page.reload", sessionId: "B" });
    gate.hears({ id: 102, result: { of: "B" } });
    gate.hears({ id: 102, result: { of: "B again" } });
    gate.lost({ id: 101 });
    gate.lost({ id: 101 });
    gate.hears({ id: 101, result: { of: "A" } });
    expect([said(), other.said()]).toEqual([[{ id: 1, result: { of: "B" } }, { id: 1, error: NOT_REACHED }], []]);
  });

  test("while it is cut a press is refused, and what a page is to be like holds", () => {
    const { gate, line, said, asked } = far();
    gate.takes(MAKES);
    gate.hears({ id: 101, result: { targetId: "T", sessionId: "S" } });
    gate.takes({ id: 8, method: "Page.startScreencast", params: { quality: 60 }, sessionId: "S" });
    said();
    asked();
    line.carried = false;
    for (const method of ["Input.dispatchMouseEvent", "Runtime.evaluate", "Page.navigate", "Page.reload", "Target.createTarget", "Page.captureScreenshot", "Emulation.clearDeviceMetricsOverride"]) {
      gate.takes({ id: 9, method, sessionId: "S" });
      expect([method, said(), asked()]).toEqual([method, [{ id: 9, error: NOT_REACHED }], []]);
    }
    for (const method of ["Emulation.setDeviceMetricsOverride", "Page.setInterceptFileChooserDialog", "Page.addScriptToEvaluateOnNewDocument", "Page.enable", "Target.setAutoAttach"]) {
      gate.takes({ id: 10, method, sessionId: "S" });
      expect([method, said(), asked().map(({ holds }) => holds)]).toEqual([method, [{ id: 10, result: {} }], [true]]);
    }
    // one that is closed meanwhile is over here at once
    gate.takes({ id: 11, method: "Target.closeTarget", params: { targetId: "T" } });
    expect([gate.has(), said(), asked().length]).toEqual([false, [{ id: 11, result: {} }, { method: "Target.targetDestroyed", params: { targetId: "T" } }], 1]);
    line.carried = true;
    gate.goesOn();
    expect(asked()).toEqual([]);
  });

  test("as it is over, each that waits hears so, and each page is gone, once", () => {
    const { gate, said } = far();
    gate.takes(MAKES);
    gate.hears({ id: 101, result: { targetId: "T", sessionId: "S" } });
    said();
    gate.takes({ id: 8, method: "Page.reload", sessionId: "S" });
    gate.gives();
    gate.gives();
    gate.hears({ method: "Target.targetDestroyed", params: { targetId: "T" } });
    expect([gate.has(), said()]).toEqual([false, [{ id: 8, error: NOT_REACHED }, { method: "Target.targetDestroyed", params: { targetId: "T" } }]]);
  });
});

describe("an extension that has stood still", () => {
  test("does what is wanted still once, and in its order", async () => {
    const { there, here, opens } = await connected(), page = await opens(), done = (): unknown[] => there.own.heard("Input.dispatchMouseEvent").map(({ params }) => [params!["type"], params!["x"]]);
    const [first, second, third] = [1, 3, 5].map((x) => ["mouseMoved", "mousePressed", "mouseReleased"].map((type) => [type, x]));
    there.is.stood += 7_000;
    await page.input([...clicked(1, 2), ...clicked(3, 4)]);
    expect(done()).toEqual([...first!, ...second!]);
    // it stands still again as each of these comes there, also as Ovis has just said that it is wanted
    let left = 6;
    here.way.is.moment = () => { if (left-- > 0) there.is.stood += 7_000; };
    await page.input(clicked(5, 6));
    expect(done()).toEqual([...first!, ...second!, ...third!]);
    // or once more, at whichever moment of all that is said
    for (let at = 1; at <= 16; at += 1) {
      let moment = 0;
      there.is.stood += 7_000;
      here.way.is.moment = () => { if (++moment === at) there.is.stood += at % 2 === 0 ? 7_000 : 20_000; };
      await page.input(clicked(at, 0));
      expect([at, done().slice(-3)]).toEqual([at, ["mouseMoved", "mousePressed", "mouseReleased"].map((type) => [type, at])]);
    }
  });

  test("does nothing that nobody waits for any more, as a press that its agent has given up and made once more", async () => {
    const said: (Message & { holds?: boolean })[] = [], line = { carried: true, says: ({ cdp }: { cdp: Message }, _: string, holds: boolean) => { said.push({ ...cdp, holds }); } } as unknown as Line<FromOvis>;
    let serial = 100;
    const gate = new FarGate(line, () => ++serial, (message) => { cdp.takes(message); }), cdp: Cdp = new Cdp((message) => { gate.takes(message); }, (id) => { gate.forgets(id); });
    const late = (id: number, nth = 1): void => { gate.hears({ id, error: { code: LATE, message: "late", data: nth } }); }, press = { type: "mousePressed", x: 1, y: 2 };
    const wanted = cdp.call("Input.dispatchMouseEvent", press, "page");
    late(101);
    late(101, 2);
    expect(said.splice(0)).toMatchObject([{ id: 101 }, ...[1, 2].map((sure) => ({ id: 101, sure, method: "Input.dispatchMouseEvent", params: press, sessionId: "page", holds: false }))]);
    gate.hears({ id: 101, result: {} });
    expect(await wanted).toEqual({});
    // it has waited for as long as it does, does not want to know any more, or has closed the page
    await expect(cdp.call("Input.dispatchMouseEvent", press, "page", 1)).rejects.toThrow("no answer");
    cdp.forward("Input.dispatchMouseEvent", press, "page", () => undefined)();
    const closed = cdp.call("Input.dispatchMouseEvent", press, "page").catch((error: Error) => error.message);
    cdp.leave("page");
    expect(await closed).toBe("the window closed");
    said.length = 0;
    // it hears that nobody does, as what comes after that waits there
    for (const id of [102, 103, 104]) late(id);
    expect(said.splice(0)).toEqual([102, 103, 104].map((id) => ({ id, sure: false, holds: true })));
    // so it does of one that was on its way there as the line was cut
    const cut = cdp.call("Input.dispatchMouseEvent", press, "page").catch((error: Error) => error.message);
    late(105);
    gate.lost(said.at(-1)!);
    expect([await cut, said.at(-1)]).toEqual(["the person's own Chrome is not reached just now", { id: 105, sure: false, holds: true }]);
  });
});
