import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { fc } from "../../../packages/protocol/property.test-helpers.ts";

interface Place { key: string; url: string; state: Record<string, unknown> | null }
/** The history of a window, whose steps take a moment. `names`: the browser names its places, and goes to one by its name. */
function browser(names: boolean, begins: string) {
  // somebody came from elsewhere
  const target = new EventTarget(), all: Place[] = [{ key: "elsewhere", url: "https://elsewhere/", state: null }, { key: "0", url: `https://pc${begins}`, state: null }];
  let at = 1, no = 0;
  class Pop extends Event { constructor(type: string, readonly init: { state?: unknown } = {}) { super(type); } }
  const arrives = (): void => { target.dispatchEvent(new Pop("popstate", { state: all[at]!.state })); };
  const moves = (to: number): Promise<void> => new Promise((done) => { setTimeout(() => { if (all[to] && to !== at) { at = to; arrives(); } done(); }, 5); });
  const of = (part: "href" | "pathname" | "hash" | "search" | "origin"): string => new URL(all[at]!.url)[part];
  const location = { get href() { return of("href"); }, get pathname() { return of("pathname"); }, get hash() { return of("hash"); }, get search() { return of("search"); }, get origin() { return of("origin"); } };
  const put = (state: Place["state"], url: string | undefined, isNew: boolean): void => {
    if (isNew) { all.splice(at + 1); all.push({ key: String(no += 1), url: all[at]!.url, state: null }); at += 1; }
    all[at] = { key: all[at]!.key, url: url === undefined ? all[at]!.url : new URL(url, all[at]!.url).href, state: structuredClone(state) };
  };
  const history = { get state() { return all[at]!.state; }, pushState: (state: Place["state"], _: string, url?: string) => put(state, url, true), replaceState: (state: Place["state"], _: string, url?: string) => put(state, url, false), go: (by: number) => { void moves(at + by); } };
  const navigation = { get currentEntry() { return { index: at }; }, entries: () => all.map(({ key }) => ({ key })), traverseTo: (key: string) => { const done = moves(all.findIndex((one) => one.key === key)); return { committed: done, finished: done }; } };
  const window = Object.assign(target, { location, history, PopStateEvent: Pop, ...names && { navigation } });
  return {
    globals: { window, location, history, PopStateEvent: Pop, addEventListener: target.addEventListener.bind(target), dispatchEvent: target.dispatchEvent.bind(target), matchMedia: () => ({ matches: false }), document: Object.assign(new EventTarget(), { activeElement: null, body: null, querySelector: () => null }) } as Record<string, unknown>,
    all, get at() { return at; }, steps: (by: number) => moves(at + by),
    /** Somebody puts a sign behind the address. */
    signs: (sign: string) => { put(null, sign, true); arrives(); },
  };
}

const had = new Map<string, PropertyDescriptor | undefined>();
beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => { jest.useRealTimers(); for (const [name, was] of had) if (was) Object.defineProperty(globalThis, name, was); else Reflect.deleteProperty(globalThis, name); had.clear(); });
const settle = async (): Promise<void> => { for (let i = 0; i < 30; i++) { jest.advanceTimersByTime(10); for (let turn = 0; turn < 6; turn++) await Promise.resolve(); } };

type Step = "opens the settings" | "to a page of them" | "to another page in its place" | "closes them" | "to another pane" | "what lies under them ends" | "a dialog opens" | "it is closed" | "Back" | "Forward" | "a sign behind the address" | "their address by another hand" | "begins new work" | "to what they led to" | "back to the list" | "back to where they lay" | "the settings in the place of a screen";
const STEPS: readonly Step[] = ["opens the settings", "opens the settings", "to a page of them", "to another page in its place", "closes them", "closes them", "to another pane", "what lies under them ends", "a dialog opens", "it is closed", "Back", "Forward", "a sign behind the address", "a sign behind the address", "their address by another hand", "begins new work", "to what they led to", "back to the list", "back to where they lay", "the settings in the place of a screen"];
let runs = 0;

test("Back never opens settings or new work again that somebody has closed, and no way back leads out of the app, whatever else has got a place in the history of the window meanwhile (#1015)", async () => {
  await fc.assert(fc.asyncProperty(fc.boolean(), fc.constantFrom("/pane/a", "/pane/a", "/settings", "/settings/chat", "/new/checkout"), fc.array(fc.constantFrom(...STEPS), { maxLength: 9 }), async (names, begins, steps) => {
    // the window before is gone, and nothing goes on in it
    jest.clearAllTimers();
    const tab = browser(names, begins), isOpen = (at: number): boolean => tab.all[at] !== undefined && /^\/(?:settings|new)/.test(new URL(tab.all[at].url).pathname);
    for (const [name, value] of Object.entries(tab.globals)) { if (!had.has(name)) had.set(name, Object.getOwnPropertyDescriptor(globalThis, name)); Object.defineProperty(globalThis, name, { configurable: true, writable: true, value }); }
    // a window of its own each time
    const { closeOver, cover, drawn, go, isOver, onNavigate, overlays, uncover } = runs++ === 0 ? await import("./go.ts") : await import(`./go.ts?${runs}`) as typeof import("./go.ts");
    onNavigate(() => { drawn(); });
    drawn();
    const closed = new Set<string>();
    /** The screen that they lie over, as long as nobody went to and fro, and the one over which they were opened last. */
    let panes = 0, under: string | undefined = "/", screen = "/", hasEnded = false;
    /** The place with which they were opened, as long as nobody went to and fro. */
    let begun: number | undefined = 1;
    for (const step of steps) {
      const wasOver = isOver();
      if (step === "opens the settings" && !isOver()) { under = screen = location.pathname; go("/settings"); }
      else if (step === "begins new work" && !isOver()) { under = screen = location.pathname; go("/new/checkout"); }
      else if (step === "the settings in the place of a screen" && !isOver()) { under = screen = location.pathname; go("/settings", true); }
      // it takes their place
      else if (step === "to what they led to" && isOver()) { under = undefined; go(`/pane/${panes += 1}`, true, false, undefined, true); }
      else if (step.startsWith("back to") && !isOver()) { const to = step === "back to the list" ? "/" : screen; go(to); await settle(); /* one that ended has another in its place */ if (!hasEnded) expect([steps.join(", "), location.pathname]).toEqual([steps.join(", "), to]); }
      else if (step === "to a page of them" && isOver()) go(`/settings/${location.pathname.endsWith("chat") ? "alerts" : "chat"}`);
      else if (step === "to another page in its place" && isOver()) go(`/settings/${location.pathname.endsWith("chat") ? "alerts" : "chat"}`, true);
      else if (step === "to another pane" && !isOver()) go(`/pane/${panes += 1}`);
      else if (step === "what lies under them ends" && isOver()) { screen = `/pane/${panes += 1}`; if (under !== undefined) under = screen; go(screen, true, true); hasEnded = true; }
      // as back.ts has it
      else if (step === "a dialog opens") { const all = overlays() + 1; while (overlays() < all) cover(); }
      else if (step === "it is closed" && overlays() > 0) uncover(1);
      else if (step === "Back" && tab.at > 1) { under = undefined; void tab.steps(-1); }
      else if (step === "Forward") { under = undefined; void tab.steps(1); }
      else if (step === "a sign behind the address") tab.signs(`#${panes += 1}`);
      // it says nothing of where they lie
      else if (step === "their address by another hand") { if (!isOver()) under = location.pathname; tab.signs(`/settings/${location.pathname.endsWith("chat") ? "alerts" : "chat"}`); }
      else if (step === "closes them" && isOver()) {
        for (const { key } of tab.all.slice(begun ?? Infinity, tab.at + 1)) closed.add(key);
        closeOver();
        await settle();
        expect(isOver()).toBe(false);
        if (under !== undefined) expect([steps.join(", "), location.pathname]).toEqual([steps.join(", "), under]);
      }
      await settle();
      expect([steps.join(", "), location.origin]).toEqual([steps.join(", "), "https://pc"]);
      if (step === "Back" || step === "Forward") begun = undefined; else if (!wasOver && isOver()) begun = tab.at;
      // whoever goes forward to them again has them open, and so has who opens others in the place of those
      if (step === "Forward") for (let i = tab.at; isOpen(i); i -= 1) closed.delete(tab.all[i]!.key); else if (isOpen(tab.at)) closed.delete(tab.all[tab.at]!.key);
      const below = tab.all.slice(0, tab.at).filter(({ key }, i) => closed.has(key) && isOpen(i));
      expect([steps.join(", "), step, below.map(({ url }) => url)]).toEqual([steps.join(", "), step, []]);
    }
  }), { examples: [
    [true, "/pane/a", ["opens the settings", "a sign behind the address", "closes them"]], [false, "/pane/a", ["opens the settings", "a sign behind the address", "closes them"]],
    // new work that was opened by its address has nothing of ours before it, and with a sign behind that it has itself there
    [true, "/new/checkout", ["to what they led to", "back to the list"]], [false, "/pane/a", ["begins new work", "a sign behind the address", "to what they led to", "back to where they lay"]],
  ] });
});
