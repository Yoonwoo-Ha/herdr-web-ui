import { expect, it } from "bun:test";

it("settles when traverseTo finishes without popstate and ignores a late popstate once", async () => {
  const target = new EventTarget();
  const entries: { key: string; url: string; state: unknown }[] = [
    { key: "k0", url: "http://pc/next/", state: {} },
    { key: "k1", url: "http://pc/next/pane/pay/chat", state: { from: "/next/" } },
    { key: "k2", url: "http://pc/next/pane/pay/chat", state: { from: "/next/", over: 1 } },
  ];
  let at = 2;
  const location = {
    get href() { return entries[at]!.url; },
    get pathname() { return new URL(entries[at]!.url).pathname; },
    get search() { return new URL(entries[at]!.url).search; },
    get hash() { return new URL(entries[at]!.url).hash; },
    get origin() { return new URL(entries[at]!.url).origin; },
    get hostname() { return new URL(entries[at]!.url).hostname; },
    assign(url: string) { entries[at]!.url = url; },
    replace(url: string) { entries[at]!.url = url; },
  };
  const history = {
    get state() { return entries[at]!.state; },
    pushState(state: unknown, _title: string, url?: string | URL | null) {
      entries.splice(at + 1);
      entries.push({ key: crypto.randomUUID(), url: url ? new URL(String(url), entries[at]!.url).href : entries[at]!.url, state });
      at = entries.length - 1;
    },
    replaceState(state: unknown, _title: string, url?: string | URL | null) {
      entries[at] = { key: entries[at]!.key, url: url ? new URL(String(url), entries[at]!.url).href : entries[at]!.url, state };
    },
    go(delta: number) { at = Math.max(0, Math.min(entries.length - 1, at + delta)); },
  };
  let mode: "silent" | "reject" | "slow" | "twice" = "silent";
  const navigation = {
    get currentEntry() { return { index: at, key: entries[at]!.key }; },
    entries: () => entries.map(({ key }) => ({ key })),
    traverseTo(key: string) {
      if (mode === "reject") {
        const err = Promise.reject(new Error("aborted"));
        err.catch(() => {});
        return { committed: err, finished: err };
      }
      if (mode === "slow") return { committed: new Promise(() => {}), finished: new Promise(() => {}) };
      if (mode === "twice" && key !== entries[at]!.key) setTimeout(() => { at = entries.findIndex((one) => one.key === key); target.dispatchEvent(new FakePopState("popstate", { state: history.state })); }, 2);
      // Imitates Safari 27.3 fault 58: resolves committed and finished in 0 ms without moving or firing popstate
      return { committed: Promise.resolve(), finished: Promise.resolve() };
    },
  };
  class FakePopState extends Event {
    readonly state: unknown;
    constructor(type: string, init?: { state?: unknown }) { super(type); this.state = init?.state ?? null; }
  }
  const win = Object.assign(target, {
    location, history, navigation,
    PopStateEvent: FakePopState,
    matchMedia: () => ({ matches: false }),
  });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const setGlobal = (name: string, value: unknown): void => {
    saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  };
  setGlobal("window", win);
  setGlobal("location", location);
  setGlobal("history", history);
  setGlobal("PopStateEvent", FakePopState);
  setGlobal("addEventListener", target.addEventListener.bind(target));
  setGlobal("removeEventListener", target.removeEventListener.bind(target));
  setGlobal("dispatchEvent", target.dispatchEvent.bind(target));
  setGlobal("matchMedia", win.matchMedia);
  setGlobal("document", Object.assign(new EventTarget(), { activeElement: null }));

  try {
    const { go, isLeaving, onNavigate, overlays, uncover } = await import("./go.ts");
    let navigated = 0, downstream = 0, leaves = false;
    const stop = onNavigate(() => { navigated++; });
    target.addEventListener("popstate", () => { downstream++; leaves = isLeaving(); });

    // 1. Safari fault 58: traverseTo resolves committed/finished without moving or sending popstate
    uncover(1);
    expect(isLeaving()).toBe(true);
    await Bun.sleep(150);
    expect(isLeaving()).toBe(false);
    expect(overlays()).toBe(0);
    expect(navigated).toBe(1);
    expect(downstream).toBe(1);

    // 2. A late popstate arriving for that same missed step must not count twice
    target.dispatchEvent(new FakePopState("popstate", { state: history.state }));
    expect(navigated).toBe(1);
    expect(downstream).toBe(1);

    // 3. Links inside the app still work after recovery
    go("http://pc/next/pane/other/chat");
    expect(location.pathname).toBe("/next/pane/other/chat");
    expect(navigated).toBe(2);

    // 4. Going back to cameFrom() when traverseTo finishes silently also settles once and ignores a late popstate
    go("http://pc/next/pane/pay/chat");
    await Bun.sleep(150);
    expect(isLeaving()).toBe(false);
    expect(location.pathname).toBe("/next/pane/pay/chat");
    expect(navigated).toBe(3);
    expect(downstream).toBe(2);
    target.dispatchEvent(new FakePopState("popstate", { state: history.state }));
    expect(navigated).toBe(3);
    expect(downstream).toBe(2);

    // 5. A genuine user Back press to a different screen after a missed step is never swallowed
    entries.push({ key: "k9", url: "http://pc/next/pane/pay/chat", state: { from: "/next/", over: 1 } });
    at = entries.length - 1;
    uncover(1);
    await Bun.sleep(150);
    expect(navigated).toBe(4);
    at = 0;
    target.dispatchEvent(new FakePopState("popstate", { state: history.state }));
    expect(navigated).toBe(5);

    // 6. A rejected traverseTo settles cleanly without swallowing a subsequent real popstate
    mode = "reject";
    entries.push({ key: "k10", url: "http://pc/next/pane/pay/chat", state: { from: "/next/", over: 1 } });
    at = entries.length - 1;
    uncover(1);
    await Bun.sleep(150);
    expect(isLeaving()).toBe(false);
    expect(overlays()).toBe(0);
    expect(navigated).toBe(6);
    target.dispatchEvent(new FakePopState("popstate", { state: history.state }));
    expect(navigated).toBe(7);

    // 7. After a step somebody is led on where that still holds, and goes on from there to what they pressed meanwhile. Whoever hears of the step before that is told that they are on their way
    mode = "slow";
    for (const [still, from] of [[true, "other"], [false, "pay"]] as const) {
      entries.push({ key: "k11", url: "http://pc/next/pane/pay/chat", state: { from: "/next/" } }, { key: "k12", url: "http://pc/next/pane/pay/chat", state: { from: "/next/", over: 1 } });
      at = entries.length - 1;
      go("http://pc/next/pane/other/chat", true, true, () => still);
      go("http://pc/next/pane/third/chat");
      at -= 1;
      target.dispatchEvent(new FakePopState("popstate", { state: history.state }));
      expect(entries.slice(-2).map(({ url }) => new URL(url).pathname)).toEqual([`/next/pane/${from}/chat`, "/next/pane/third/chat"]);
      expect([leaves, isLeaving()]).toEqual([true, false]);
    }

    // 8. A step that takes the browser longer than a second is waited for: what was pressed meanwhile comes after it, once
    entries.push({ key: "k11", url: "http://pc/next/pane/pay/chat", state: { from: "/next/" } }, { key: "k12", url: "http://pc/next/pane/pay/chat", state: { from: "/next/", over: 1 } });
    at = entries.length - 1;
    go("http://pc/next/pane/other/chat");
    await Bun.sleep(1_200);
    expect(isLeaving()).toBe(true);
    expect(location.pathname).toBe("/next/pane/pay/chat");
    at -= 1;
    target.dispatchEvent(new FakePopState("popstate", { state: history.state }));
    expect(isLeaving()).toBe(false);
    expect(location.pathname).toBe("/next/pane/other/chat");
    expect(entries.slice(-2).map(({ url }) => new URL(url).pathname)).toEqual(["/next/pane/pay/chat", "/next/pane/other/chat"]);

    // 9. Where Safari has the place twice after a link opened the same page again, a step leads to the place before it, and not to where it is already
    mode = "twice";
    entries.push({ key: "k13", url: "http://pc/next/pane/other/chat", state: { from: "/next/pane/pay/chat", over: 1 } }, { key: "k13", url: "http://pc/next/pane/other/chat", state: { from: "/next/pane/pay/chat", over: 1 } });
    at = entries.length - 1;
    const before = [navigated, downstream];
    uncover(1);
    await Bun.sleep(150);
    expect(isLeaving()).toBe(false);
    expect(at).toBe(entries.length - 3);
    expect([navigated, downstream]).toEqual([before[0]! + 1, before[1]! + 1]);
    // and one key at two places that are not neighbours takes nothing out between them
    entries.push({ key: "k14", url: "http://pc/next/pane/pay/chat", state: { from: "/next/" } }, { key: "k13", url: "http://pc/next/pane/pay/chat", state: { from: "/next/", over: 1 } });
    at = entries.length - 1;
    uncover(1);
    await Bun.sleep(150);
    expect(at).toBe(entries.length - 2);

    stop();
  } finally {
    for (const [name, desc] of saved) {
      if (desc) Object.defineProperty(globalThis, name, desc);
      else Reflect.deleteProperty(globalThis, name);
    }
  }
});
