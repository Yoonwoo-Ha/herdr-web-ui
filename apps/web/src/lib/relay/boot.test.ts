import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { createElement } from "react";
import type { Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";

import { AppLoadFailed } from "../../components/AppCrash.tsx";
import { encodeOffer } from "../../../../../packages/mux/relay-offer.ts";
import { testOffer } from "../../../../../next/bridge/lib/relay/device.fixture.ts";
import { shellEntry } from "../../../../../next/bridge/lib/relay/shellState.ts";
import type { loadRelayShell } from "../relay.ts";
import { bootRelayShell, reloadAddress, reloadAfterFailedLoad, reloadAt, shellLoaded, showStart, takeEntryUrl, type TabMemory } from "./boot.ts";
import type { RelayShellMount } from "./shell.tsx";

const APP = "https://app.example";

function tab(): TabMemory {
  const items = new Map<string, string>();
  return {
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => { items.set(key, value); },
    removeItem: (key) => { items.delete(key); },
  };
}

describe("a shell whose code failed to load", () => {
  it("reloads once, then leaves the page to the notice until a load succeeds", () => {
    const memory = tab();
    expect(reloadAfterFailedLoad(memory)).toBe(true);
    expect(reloadAfterFailedLoad(memory)).toBe(false);
    expect(reloadAfterFailedLoad(memory)).toBe(false);
    shellLoaded(memory);
    expect(reloadAfterFailedLoad(memory)).toBe(true);
  });

  it("reloads at the entry's address with its offer or sign-in's return, never sending its query again, unless the tab navigated", () => {
    const id = "0123456789abcdef0123456789abcdef";
    expect(reloadAddress(`https://app.ovis.sh/s/${id}/#offer=abc`, false)).toBe(`/s/${id}/#offer=abc`);
    expect(reloadAddress("https://app.ovis.sh/#code=c&state=s", false)).toBe("/#code=c&state=s");
    expect(reloadAddress("https://app.ovis.sh/?file=%2Fhome%2Fnotes.md", false)).toBe("/#file=%2Fhome%2Fnotes.md");
    expect(reloadAddress("https://app.ovis.sh/?sign-in=github", false)).toBe("/");
    expect(reloadAddress(`https://app.ovis.sh/s/${id}/?pane=p1&view=terminal#offer=abc`, false)).toBe(`/s/${id}/#offer=abc`);
    expect(reloadAddress("https://app.ovis.sh/#pcs", true)).toBeNull();
  });

  it("puts the address back before the reload, and leaves where the tab went alone", () => {
    const steps: string[] = [];
    const page = { history: { replaceState: (_data: unknown, _unused: string, url: string) => { steps.push(`at ${url}`); } }, location: { reload: () => { steps.push("reload"); } } };
    reloadAt(page, "/s/x/#offer=abc");
    reloadAt(page, null);
    expect(steps).toEqual(["at /s/x/#offer=abc", "reload", "reload"]);
  });

  it("says it could not load in the device's language, though no settings provider set one yet", () => {
    const languages = Object.getOwnPropertyDescriptor(navigator, "languages");
    Object.defineProperty(navigator, "languages", { configurable: true, value: ["ko-KR"] });
    try {
      const html = renderToStaticMarkup(createElement(AppLoadFailed, { retry: () => {} }));
      expect(html).toContain("Ovis를 불러오지 못했습니다");
      expect(html).toContain("다시 시도");
    } finally {
      if (languages) Object.defineProperty(navigator, "languages", languages);
      else Reflect.deleteProperty(navigator, "languages");
    }
  });

  it("does not reload where the tab keeps nothing, so a failing host cannot loop it", () => {
    const refusing: TabMemory = {
      getItem: () => null,
      setItem: () => { throw new DOMException("full", "QuotaExceededError"); },
      removeItem: () => {},
    };
    expect(reloadAfterFailedLoad(refusing)).toBe(false);
    expect(reloadAfterFailedLoad({ ...tab(), setItem: () => {} })).toBe(false);
    expect(reloadAfterFailedLoad(null)).toBe(false);
  });
});

describe("the offer fragment", () => {
  const page = (href: string) => {
    const url = new URL(href);
    const replaced: string[] = [];
    const listeners = new Map<string, () => void>();
    return {
      replaced,
      listeners,
      addEventListener: (type: string, listener: () => void) => { listeners.set(type, listener); },
      location: { href, pathname: url.pathname, search: url.search, hash: url.hash },
      history: { state: null as unknown, replaceState: (_data: unknown, _unused: string, to: string) => replaced.push(to) },
    };
  };

  it("leaves the address bar before anything else, and the entry keeps it", () => {
    const offer = encodeOffer(testOffer(), APP);
    const with_ = page(offer);
    expect(takeEntryUrl(with_)).toBe(offer);
    expect(with_.replaced).toEqual([`/s/${"12".repeat(16)}/`]);
    const linked = page(`${APP}/s/${"12".repeat(16)}/#pane=p1`);
    expect(takeEntryUrl(linked)).toBe(`${APP}/s/${"12".repeat(16)}/#pane=p1`);
    expect(linked.replaced).toEqual([]);
    for (const hash of ["#overview", "#pcs?filter=needs", "#devices", "#relay", "#settings", "#relay-dash-pcs"]) {
      const dashboard = page(`${APP}/${hash}`);
      expect(takeEntryUrl(dashboard)).toBe(`${APP}/${hash}`);
      expect(dashboard.replaced).toEqual([]);
      expect(shellEntry(`${APP}/${hash}`)).toEqual({ serverId: null, offer: null, damaged: false });
    }
  });

  it("takes a sign-in's return off the address before the shell loads, and the entry keeps it", () => {
    const returned = page(`${APP}/#code=secret&state=s1`);
    expect(takeEntryUrl(returned)).toBe(`${APP}/#code=secret&state=s1`);
    expect(returned.replaced).toEqual(["/"]);
  });

  it("moves a query from before the fragment carried it into the fragment, off the next request", () => {
    const old = page(`${APP}/s/${"12".repeat(16)}/?file=%2Fhome%2Fme%2Fa.md`);
    expect(takeEntryUrl(old)).toBe(`${APP}/s/${"12".repeat(16)}/?file=%2Fhome%2Fme%2Fa.md`);
    expect(old.replaced).toEqual([`/s/${"12".repeat(16)}/#file=%2Fhome%2Fme%2Fa.md`]);
    const offer = encodeOffer(testOffer(), APP);
    const both = page(`${APP}/s/${"12".repeat(16)}/?pane=p1&view=terminal${offer.slice(offer.indexOf("#"))}`);
    takeEntryUrl(both);
    expect(both.replaced).toEqual([`/s/${"12".repeat(16)}/#pane=p1&view=terminal`]);
    const anchored = page(`${APP}/s/${"12".repeat(16)}/?read=%2Fa.md#auth=x`);
    takeEntryUrl(anchored);
    expect(anchored.replaced).toEqual([`/s/${"12".repeat(16)}/#read=%2Fa.md`]);
  });

  it("is taken off before boot loads, requests or opens anything, and the shell gets it whole", async () => {
    const offer = encodeOffer(testOffer(), APP);
    const loaded = page(offer);
    const order: string[] = [];
    const replace = loaded.history.replaceState;
    loaded.history.replaceState = (data, unused, to) => { order.push("address"); return replace(data, unused, to); };
    const saved = { window: globalThis.window, fetch: globalThis.fetch, WebSocket: globalThis.WebSocket };
    const mounted = Promise.withResolvers<string>();
    Object.assign(globalThis, {
      window: loaded,
      fetch: () => { order.push("fetch"); return new Promise(() => {}); },
      WebSocket: function () { order.push("socket"); },
    });
    try {
      bootRelayShell({ querySelector: () => null, dataset: {} } as unknown as HTMLElement, () => ({}) as Root, () => {
        order.push("load");
        const shell = { mountRelayShell: async ({ entryUrl }: RelayShellMount) => { mounted.resolve(entryUrl); } };
        return Promise.resolve(shell as Awaited<ReturnType<typeof loadRelayShell>>);
      });
      expect(order).toEqual(["address", "load"]);
      expect(loaded.replaced).toEqual([`/s/${"12".repeat(16)}/`]);
      expect(await mounted.promise).toBe(offer);
      expect(order).toEqual(["address", "load"]);
      loaded.location.search = "?file=%2Fa.md";
      loaded.listeners.get("popstate")?.();
      expect(loaded.replaced.at(-1)).toBe(`/s/${"12".repeat(16)}/#file=%2Fa.md`);
    } finally {
      Object.assign(globalThis, saved);
      // Bun has no window of its own: leave none behind
      if (saved.window === undefined) delete (globalThis as { window?: unknown }).window;
    }
  });
});

describe("the start screen while the shell loads", () => {
  class Node {
    isConnected = true; className = ""; children: Node[] = []; parent: Node | null = null;
    readonly classList = { names: new Set<string>(), add: (name: string) => { this.classList.names.add(name); } };
    constructor(readonly selector = "") {}
    querySelector(selector: string): Node | null { return this.children.find((child) => child.selector === selector) ?? null; }
    append(child: Node): void { child.parent = this; this.children.push(child); }
    replaceWith(next: Node): void { const parent = this.parent!; parent.children[parent.children.indexOf(this)] = next; next.parent = parent; this.isConnected = false; }
  }
  const page = () => { const root = new Node(), boot = new Node(".boot"), ring = new Node(".boot-spinner"); root.append(boot); boot.append(ring); return { root, boot, ring }; };
  const saved: Record<string, PropertyDescriptor | undefined> = {};
  beforeEach(() => {
    for (const key of ["document", "window"]) saved[key] = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, "document", { configurable: true, value: { createElement: () => new Node() } });
    Object.defineProperty(globalThis, "window", { configurable: true, value: {} });
  });
  afterEach(() => {
    for (const [key, descriptor] of Object.entries(saved)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  });

  it("keeps the loading ring and its words until the sheep is drawn, then puts the sheep in its place", async () => {
    const { root, boot, ring } = page();
    const drawn: string[] = [];
    const loaded = Promise.withResolvers<void>();
    const shown = showStart(root as unknown as ParentNode, async () => {
      await loaded.promise;
      return { SMALL_BELOW_PX: 96, playMascot: (_host: HTMLElement, state: string) => { drawn.push(state); return () => {}; } } as never;
    });
    expect(boot.children).toEqual([ring]);
    expect(boot.classList.names.has("relay-start")).toBe(false);
    loaded.resolve();
    await shown;
    expect(ring.isConnected).toBe(false);
    expect(boot.children.map((child) => child.className)).toEqual(["sheep-badge sheep-badge-112"]);
    expect(boot.classList.names.has("relay-start")).toBe(true);
    expect(drawn).toEqual(["hello"]);
  });

  it("leaves the page alone when the shell's first screen took it before the sheep loaded", async () => {
    const { root, boot, ring } = page();
    const drawn: string[] = [];
    await showStart(root as unknown as ParentNode, async () => {
      ring.isConnected = false;
      return { SMALL_BELOW_PX: 96, playMascot: (_host: HTMLElement, state: string) => { drawn.push(state); return () => {}; } } as never;
    });
    expect(boot.children).toEqual([ring]);
    expect(boot.classList.names.has("relay-start")).toBe(false);
    expect(drawn).toEqual([]);
  });
});
