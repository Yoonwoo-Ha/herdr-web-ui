import { afterEach, beforeEach, describe, expect, it, jest, mock } from "bun:test";
import { act, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { openPage, type Page } from "../lib/page.fixture.ts";
import type { MyPc } from "../../../../next/bridge/lib/account/myPcs.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { signInLink } from "./ConnectPhoneParts.tsx";
import { keyIdGroups } from "./KeyId.tsx";
import { ADD_PC_FROM_KEY } from "./MachineSidebar.tsx";
import { leaveAddEntry, RelayShell, type RelayShellProps } from "./RelayShell.tsx";
import * as UnconfirmedPcNoticesModule from "./UnconfirmedPcNotices.tsx";

const EXPECTED = "0123456789abcdef0123456789abcdef";
const RECEIVED = "01234567ffffcdef0123456789abeeee";
const none = () => {};
const props = (state: RelayShellProps["state"]): RelayShellProps => ({ state, scoped: true, iosTab: false, onPair: none, onRetry: none, onCancel: none, onBack: none, onForget: none, onUpdate: none });
let staticPage: Page | undefined;
afterEach(async () => {
  const page = staticPage;
  staticPage = undefined;
  await page?.close();
});

const render = (shown: RelayShellProps): string => {
  if (staticPage === undefined) {
    staticPage = openPage("https://app.ovis.sh/");
    staticPage.window.happyDOM.setViewport({ width: 390, height: 844 });
  }
  return renderToStaticMarkup(createElement(SettingsProvider, { children: createElement(RelayShell, shown) }));
};
const pc = (server_id: string, name: string, facts: Partial<MyPc> = {}): MyPc => ({
  server_id, name, offline: false, outdated: false, paired: false, linked: false, listed: true, last_seen_at: null, added_at: null, ...facts,
});

describe("the front page's account part", () => {
  // the dashboard is a page opened on purpose, by its address: a front page with none is Add a PC

  const saved = (server_id: string, name: string) => ({ server_id, server_public_key: "k", relay: "wss://relay.example", name, device_id: "0".repeat(16), label: "Phone" }) as unknown as Extract<RelayShellProps["state"], { kind: "list" }>["devices"][number];

  const tabsOf = (html: string) => [...html.matchAll(/<button type="button" aria-pressed="(true|false)" data-tab="(\w+)">([^<]+)</g)].map(([, pressed, tab, label]) => [tab, label, pressed]);
  const panelOf = (html: string, tab: string): string => /<div class="connect-start-panel[^"]*" data-tab-panel="(\w+)">/.exec(html)?.[1] === tab ? html.slice(html.indexOf(`data-tab-panel="${tab}"`)) : "";
  const viewOf = (html: string): string | null => /data-view="([\w-]+)"/.exec(shownOf(html))?.[1] ?? null;
  const titleOf = (html: string): string | undefined => html.match(/<h1[^>]*>([^<]+)<\/h1>/)?.[1];
  // each row of My PCs: where it leads and its words (name, way, state), its Forget left out
  const rowsOf = (html: string) => [...html.matchAll(/<a class="relay-add-saved-pc[^"]*" href="([^"]+)">([\s\S]*?)<\/a>/g)].map(([, href, inner]) => [href, inner!.replace(/<svg[\s\S]*?<\/svg>/g, "").replace(/<[^>]+>/g, " ").trim().replace(/\s+/g, " ")]);
  const ways = (html: string) => [...html.matchAll(/<button type="button" class="relay-add-way[^"]*" data-action="([\w-]+)"/g)].map(([, action]) => action);

  it("says on Connect a PC that this browser cleared what Ovis saved here, and not over My PCs", () => {
    const signedOut = { ...props({ kind: "empty", account: { kind: "signed-out", error: null } }), scoped: false, onSignIn: none };
    expect(render({ ...signedOut, wiped: true })).toMatch(/<p class="relay-shell-wiped[^"]*" role="status">This browser no longer has your Ovis sign-in or pairings/);
    expect(render({ ...props({ kind: "list", devices: [saved(EXPECTED, "Desk")], account: { kind: "signed-out", error: null } }), scoped: false, onSignIn: none, wiped: true })).not.toContain("relay-shell-wiped");
  });

  it("opens signed out with no PC saved here on Connect a PC: the three tabs, Ovis relay chosen, the sign-in inside it and no list", () => {
    const html = render({ ...props({ kind: "empty", account: { kind: "signed-out", error: null } }), scoped: false, onSignIn: none, accountProviders: ["github", "apple"] });
    expect(html).toContain('data-account-state="signed-out"');
    expect(viewOf(html)).toBe("add-pc");
    expect(titleOf(html)).toBe("Connect a PC");
    expect(html.match(/<h1/g)).toHaveLength(1);
    // the front page itself: nothing to go back to
    expect(html).not.toContain('aria-label="Back"');
    expect(tabsOf(html)).toEqual([["relay", "Ovis relay", "true"], ["tailscale", "Tailscale", "false"], ["ssh", "SSH", "false"]]);
    const relay = panelOf(html, "relay");
    const buttons = [...relay.matchAll(/<button type="button" class="([^"]+)"[^>]*>(?:<svg[\s\S]*?<\/svg>)?(Continue with [^<]+)</g)].map(([, kind, label]) => [kind!.split(/\s+/).filter((token) => token === "btn" || token === "account-provider").join(" "), label]);
    expect(buttons).toEqual([["btn account-provider", "Continue with GitHub"], ["btn account-provider", "Continue with Apple"]]);
    expect(relay.indexOf("Continue with Apple")).toBeLessThan(relay.indexOf("First time? Your account is made right away."));
    // a browser has no scanner: pasting a pairing link instead, folded to one line
    expect(ways(relay)).toEqual([]);
    expect(relay).toMatch(/<button type="button" class="connect-address-link[^"]*" data-action="add-link" aria-expanded="false">Paste pairing link<\/button>/);
    expect(html).not.toContain("Your PCs, anywhere.");
    expect(html).not.toContain("Sign in to your Ovis account");
    expect(html).not.toContain("Start without signing in");
    expect(html).not.toContain("relay-shell-pc");
    expect(html).not.toContain("relay-add-saved");
    expect(html).not.toContain("acct_");
  });

  it("opens signed out on My PCs once this device saved a PC, its pairings by their pages and Add PC under them, the sign-in behind it", () => {
    const two = render({ ...props({ kind: "list", devices: [saved("a".repeat(32), "p620"), saved("b".repeat(32), "nuc")], account: { kind: "signed-out", error: null } }), scoped: false, onSignIn: none });
    expect(viewOf(two)).toBe("my-pcs");
    expect(two).not.toContain("Sign out");
    expect(titleOf(two)).toBe("Your PCs");
    expect(rowsOf(two)).toEqual([[`/s/${"a".repeat(32)}/`, "p620 Relay"], [`/s/${"b".repeat(32)}/`, "nuc Relay"]]);
    expect(shownOf(two)).not.toContain("Continue with GitHub");
    expect(shownOf(two)).not.toContain("data-tab=");
    expect(two).toMatch(/<div class="my-pcs-add[^"]*"><button type="button" class="btn btn-primary" data-action="add-pc">(<svg[\s\S]*?<\/svg>)?Add PC<\/button><\/div><\/div>/);
    expect(two).not.toContain("<details");
    // a sign-in that ended says so here too, where the list is
    const ended = render({ ...props({ kind: "list", devices: [saved("a".repeat(32), "p620")], account: { kind: "signed-out", error: "Your sign-in ended." } }), scoped: false, onSignIn: none });
    expect(ended).toContain('role="alert">Your sign-in ended.');
    // with no account service, the list of this device's pairings stays as it was
    const accountless = render({ ...props({ kind: "list", devices: [saved("a".repeat(32), "p620")] }), scoped: false });
    expect(accountless).toContain(`href="/s/${"a".repeat(32)}/"`);
    expect(viewOf(accountless)).toBeNull();
  });

  it("opens My PCs with pairings and a signed-in account", () => {
    const devices = [saved("a".repeat(32), "p620"), saved("b".repeat(32), "nuc")];
    const signedIn = render({ ...props({ kind: "list", devices, account: { kind: "signed-in", provider: "github", error: null, pcs: [pc("a".repeat(32), "p620", { paired: true, linked: true })] } }), scoped: false, onSignIn: none });
    expect(viewOf(signedIn)).toBe("my-pcs");
    expect(shownOf(signedIn)).not.toContain("Continue with GitHub");
  });

  it("defaults to the relay tab and GitHub alone when signed out with no saved PCs", () => {
    const html = render({ ...props({ kind: "empty", account: { kind: "signed-out", error: null } }), scoped: false, onSignIn: none });
    expect(html).not.toContain("relay-shell-wiped");
    expect(tabsOf(html).map(([tab, , pressed]) => [tab, pressed])).toEqual([["relay", "true"], ["tailscale", "false"], ["ssh", "false"]]);
    expect(panelOf(html, "relay")).toContain("Continue with GitHub");
    expect(html).not.toContain("Continue with Apple");
  });

  it("opens signed in with no PC on My PCs with nothing listed, saying what to do on the PC, and Add PC", () => {
    const html = render({ ...props({ kind: "empty", account: { kind: "signed-in", provider: "google", error: null, pcs: [] } }), scoped: false, onSignIn: none });
    expect(html).toContain('data-account-state="signed-in"');
    expect(viewOf(html)).toBe("my-pcs");
    expect(titleOf(html)).toBe("Your PCs");
    expect(shownOf(html).match(/<h1/g)).toHaveLength(1);
    expect(shownOf(html)).not.toContain("data-tab=");
    expect(html).toContain("Sign in with the same account on the PC where Ovis runs");
    expect(rowsOf(html)).toEqual([]);
    expect(html).toContain('data-action="add-pc"');
    expect(shownOf(html)).not.toContain("Continue with");
    expect(html).not.toContain("data-approval-wait=");
    expect(html).not.toContain("Other ways to connect");
  });

  it("says of a PC what this device found first: its Ovis too old, a check that found it off or on, then the account's word", () => {
    const join = { server_public_key: "k", relay: "wss://relay.example" };
    const outdated = Object.assign(saved("a".repeat(32), "old-desk"), { observed_version: { version: "0.4.0", outdated: true } });
    const pcStatus = new Map([["a".repeat(32), { kind: "answered", route: "relay", rttMs: 40 }], ["c".repeat(32), { kind: "offline", reason: "pc" }], ["d".repeat(32), { kind: "answered", route: "relay", rttMs: 40 }]] as const);
    // desk's heartbeat is recent, but the relay just found it off; attic's heartbeat is old, but it just answered
    const account = { kind: "signed-in" as const, provider: "github" as const, error: null, pcs: [{ ...pc("c".repeat(32), "desk"), join }, { ...pc("d".repeat(32), "attic", { offline: true }), join }] };
    const html = render({ ...props({ kind: "list", devices: [outdated], account }), scoped: false, onSignIn: none, pcStatus });
    expect(rowsOf(html)).toEqual([[`/s/${"a".repeat(32)}/`, "old-desk Relay Update needed"], [`/s/${"c".repeat(32)}/`, "desk Relay Off"], [`/s/${"d".repeat(32)}/`, "attic Relay On"]]);
    // signed out the same: the saved version is this device's own word
    const out = render({ ...props({ kind: "list", devices: [outdated], account: { kind: "signed-out", error: null } }), scoped: false, onSignIn: none, pcStatus });
    expect(rowsOf(out)).toEqual([[`/s/${"a".repeat(32)}/`, "old-desk Relay Update needed"]]);
  });

  it("lists on My PCs this device's own PCs and then the account's it can open, each once, by way and state, whatever the address", () => {
    const devices = [saved("a".repeat(32), "p620"), saved("b".repeat(32), "nuc")];
    const pcStatus = new Map([["a".repeat(32), { kind: "answered", route: "relay", rttMs: 40 }], ["b".repeat(32), { kind: "offline", reason: "pc" }]] as const);
    const join = { server_public_key: "k", relay: "wss://relay.example" };
    // a row with no way to join (no key or relay in the directory) is no link: its page would open on nothing
    const account = { kind: "signed-in" as const, provider: "github" as const, error: null, pcs: [pc("a".repeat(32), "p620", { paired: true, linked: true }), { ...pc("c".repeat(32), "desk"), join }, { ...pc("d".repeat(32), "attic", { offline: true }), join }, { ...pc("f".repeat(32), "old-box", { outdated: true }), join }, pc("e".repeat(32), "keyless")] };
    const html = render({ ...props({ kind: "list", devices, account }), scoped: false, onSignIn: none, pcStatus });
    expect(html).not.toContain("keyless");
    const failed = render({ ...props({ kind: "list", devices, account: { ...account, error: "The account service did not answer." } }), scoped: false, onSignIn: none, onRefreshAccount: none });
    expect(failed).toMatch(/role="alert">The account service did not answer\. <button[^>]*>Try again<\/button>/);
    expect(html).toContain('data-account-state="signed-in"');
    expect(viewOf(html)).toBe("my-pcs");
    expect(titleOf(html)).toBe("Your PCs");
    expect(shownOf(html)).not.toContain("data-tab=");
    // desk: the account never heard from it, so it has no word; only a check says On
    expect(rowsOf(html)).toEqual([[`/s/${"a".repeat(32)}/`, "p620 Relay On"], [`/s/${"b".repeat(32)}/`, "nuc Relay Off"], [`/s/${"c".repeat(32)}/`, "desk Relay"], [`/s/${"d".repeat(32)}/`, "attic Relay Off"], [`/s/${"f".repeat(32)}/`, "old-box Relay Update needed"]]);
    // a PC this device is not let into yet is said of like any other: its own page asks for the approval
    expect(html).not.toContain("Needs approval");
    // the old control page's address is the same front page
    (window.location as { hash: string }).hash = "#pcs";
    expect(render({ ...props({ kind: "list", devices, account }), scoped: false, onSignIn: none, pcStatus })).toBe(html);
  });

  it("opens a pairing link straight into pairing, without the sign-in", () => {
    const html = render({ ...props({ kind: "confirm", offer: { v: 1, server_id: EXPECTED, server_public_key: "k", relay: "wss://relay.example", name: "Desk" } }), scoped: false, onSignIn: none, accountProviders: ["github", "apple"] });
    expect(html).toContain('data-relay-state="confirm"');
    expect(html).toContain("Pair with Desk?");
    expect(html).not.toContain("Continue with GitHub");
    expect(html).not.toContain("Sign in to your Ovis account");
  });

  it("says how each saved PC answered the latest check, with Check now on the title's line above the list", () => {
    const device = (server_id: string, name: string) => ({ server_id, server_public_key: "k", relay: "wss://relay.example", name, device_id: "0".repeat(16), label: "Phone" }) as unknown as Extract<RelayShellProps["state"], { kind: "list" }>["devices"][number];
    const pcStatus = new Map([
      ["a".repeat(32), { kind: "answered", route: "lan", rttMs: 9 }],
      ["b".repeat(32), { kind: "answered", route: "relay", relay: "wss://relay-ap.ovis.sh", rttMs: 148 }],
      ["c".repeat(32), { kind: "offline", reason: "pc", at: Date.now() }],
    ] as const);
    const html = render({ ...props({ kind: "list", devices: [device("a".repeat(32), "home"), device("b".repeat(32), "office"), device("c".repeat(32), "laptop")] }), scoped: false, pcStatus, onCheckPcs: none });
    const text = html.replace(/<[^>]+>/g, "");
    expect(text).toContain("homeOn · Same Wi-Fi, direct · 9 ms");
    expect(text).toContain("officeOn · Seoul relay · 148 ms");
    expect(html).toMatch(/<span class="connection-slow[^"]*">148 ms<\/span>/);
    expect(text).toContain("laptopOffThe relay answered, but the PC did not. Checked just now.");
    // the title and the action on its list are one line's two ends; the list follows that line
    expect(html).toMatch(/<div class="relay-shell-head[^"]*"><h1[^>]*>Your PCs<\/h1><div class="relay-shell-check[^"]*"><button [^>]*>Check now<\/button><\/div><\/div><ul class="relay-shell-pcs[^"]*">/);
    expect(text).not.toContain("Connected");
  });

});

describe("the hosted front page", () => {
  const device = (server_id: string, name: string, relay: string) => ({ server_id, server_public_key: "k", relay, name, device_id: "0".repeat(16), label: "Phone" }) as unknown as Extract<RelayShellProps["state"], { kind: "list" }>["devices"][number];
  const AP = "wss://relay-ap.ovis.sh";
  const GLOBAL = "wss://relay.ovis.sh";
  const ids = { desk: "a".repeat(32), mac: "b".repeat(32), mini: "c".repeat(32), home: "d".repeat(32) };
  const four = (): MyPc[] => [
    pc(ids.desk, "Desk PC", { paired: true, linked: true, last_seen_at: new Date().toISOString() }),
    pc(ids.mac, "MacBook", { paired: true, listed: false, linked: false }),
    pc(ids.mini, "Mac mini", { added_at: new Date().toISOString(), join: { server_public_key: "k", relay: AP } }),
    pc(ids.home, "Home server", { offline: true, paired: true, linked: true, last_seen_at: new Date(Date.now() - 20 * 3_600_000).toISOString() }),
  ];
  const devices = () => [device(ids.desk, "Desk PC", AP), device(ids.mac, "MacBook", AP), device(ids.home, "Home server", GLOBAL)];
  const signedIn = (pcs: MyPc[] | null, extra: Partial<RelayShellProps> = {}): RelayShellProps => ({ ...props({ kind: "list", devices: devices(), account: { kind: "signed-in", provider: "github", error: null, pcs } }), scoped: false, onSignIn: none, ...extra });

  describe("in a browser", () => {
    let browser: Page;

    beforeEach(() => {
      browser = openPage("https://app.ovis.sh/");
      browser.window.happyDOM.settings.navigation.disableMainFrameNavigation = true;
      Object.defineProperty(browser.window.navigator, "onLine", { configurable: true, writable: true, value: true });
      // Keep the history boundary inert unless the test records a particular history action.
      Object.assign(browser.window.history, { pushState() {}, replaceState() {}, back() {} });
      Object.defineProperty(browser.window, "innerWidth", { configurable: true, value: 1440 });
      Object.defineProperty(browser.window, "requestAnimationFrame", { configurable: true, writable: true, value: () => 1 });
      const matchMedia = (query: string) => ({ media: query, matches: false, addEventListener() {}, removeEventListener() {} });
      Object.defineProperty(browser.window, "matchMedia", { configurable: true, writable: true, value: matchMedia });
      Object.defineProperty(browser.window, "setTimeout", { configurable: true, value: (...args: Parameters<typeof setTimeout>) => setTimeout(...args) });
      Object.defineProperty(browser.window, "clearTimeout", { configurable: true, value: clearTimeout });
      browser.setGlobals({
        localStorage: browser.window.localStorage, sessionStorage: browser.window.sessionStorage, matchMedia,
        HTMLInputElement: browser.window.HTMLInputElement,
        requestAnimationFrame: () => 1, cancelAnimationFrame: () => {},
        IntersectionObserver: browser.window.IntersectionObserver, Event: browser.window.Event, CustomEvent: browser.window.CustomEvent,
      });
    });

    afterEach(async () => {
      try {
        await browser.render(null);
        // Let the sheet leave its history entry while this window is still here.
        await act(async () => { for (let turn = 0; turn < 3; turn++) await new Promise((resolve) => setTimeout(resolve, 0)); });
      } finally {
        await browser.close();
      }
    });

    /** Simulate only the plugins and methods the phone advertises. Closing this page restores the original descriptor. */
    function app(
      headers: { name: string; methods?: readonly string[] }[],
      answer: (method: string, options: Record<string, unknown>) => unknown,
      platform: "android" | "ios" = "android",
    ) {
      const called: string[] = [];
      browser.setGlobals({ Capacitor: {
        isNativePlatform: () => true, getPlatform: () => platform,
        PluginHeaders: headers.map(({ name, methods }) => methods ? { name, methods: methods.map(name => ({ name })) } : { name }),
        nativePromise: async (plugin: string, method: string, options: Record<string, unknown> = {}) => {
          const address = options.url ?? options.target;
          called.push(`${plugin}.${method}${typeof address === "string" ? ` ${address}` : ""}`);
          return await answer(method, options);
        },
      } });
      return called;
    }

    const signedOutPage = (): RelayShellProps => ({ ...props({ kind: "empty", account: { kind: "signed-out", error: null } }), scoped: false, onSignIn: none });
    const googlePage = (): RelayShellProps => ({ ...props({ kind: "empty", account: { kind: "signed-in", provider: "google", error: null, pcs: [] } }), scoped: false, onSignIn: none });
    const mount = async (shown: RelayShellProps) => {
      await browser.render(null);
      await browser.render(createElement(SettingsProvider, { children: createElement(RelayShell, shown) }));
    };
    const all = <E extends Element = HTMLElement,>(selector: string, root: Element = document.body): E[] => [...root.querySelectorAll<E>(selector)];
    const element = <E extends Element = HTMLElement,>(selector: string, root?: Element): E => one(selector, all<E>(selector, root));
    const textOf = (node: Element): string => node.textContent ?? "";
    const shown = (node: Element): boolean => node.closest("[hidden]") === null;
    const buttons = (label: string) => all("button").filter((node) => textOf(node).trim() === label && shown(node));
    const submit = async (form: Element, value: string) => {
      await browser.type(element<HTMLInputElement>('input:not([type="hidden"])', form), value);
      await act(async () => { Reflect.apply(form.dispatchEvent, form, [new browser.window.Event("submit", { bubbles: true, cancelable: true })]); });
    };
    const clickLink = (link: Element): boolean => {
      const event = new browser.window.MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
      Reflect.apply(link.dispatchEvent, link, [event]);
      return event.defaultPrevented;
    };
    const trackFocus = (focused: string[]): void => {
      // The first focus can happen during mount. The page restores the shared prototype on close.
      const focus = browser.window.HTMLElement.prototype.focus;
      Object.defineProperty(browser.window.HTMLElement.prototype, "focus", { configurable: true, value: function (this: HTMLElement, options?: FocusOptions) {
        focused.push(this.localName === "button" ? String(this.getAttribute("data-action") ?? this.getAttribute("aria-label")) : this.localName);
        Reflect.apply(focus, this, [options]);
      } });
    };
    const button = (label: string) => { const found = buttons(label); if (found.length !== 1) throw new Error(`${found.length} buttons say ${label}`); return found[0]!; };

    describe("a PC that takes no account sign-in, or an app that is too old (#7322)", () => {
      const failed = (failure: Extract<RelayShellProps["state"], { kind: "failed" }>["failure"]): RelayShellProps => props({ kind: "failed", failure, name: "Desk", detail: null, server_id: EXPECTED });
      const labels = () => all("button").filter(shown).map((node) => textOf(node).trim());

      it.each(["not-in-account", "account-refused"] as const)("scans the PC's QR code from its %s screen in the phone app, and opens the link it read", async (failure) => {
        const link = `${window.location.origin}/s/${EXPECTED}/#offer=abc`;
        const called = app([{ name: "CapacitorBarcodeScanner", methods: ["scanBarcode"] }], () => ({ ScanResult: link }));
        const opened: string[] = [];
        (window.location as unknown as { assign: (href: string) => void }).assign = (href) => { opened.push(href); };
        await mount(failed(failure));
        expect(labels()).toEqual(["Try again", "Scan a QR code", "Back"]);
        await act(async () => { button("Scan a QR code").click(); });
        expect(called).toContain("CapacitorBarcodeScanner.scanBarcode");
        expect(opened).toEqual([link]);
      });

      it("says why the scanner did not run, on that same screen", async () => {
        app([{ name: "CapacitorBarcodeScanner", methods: ["scanBarcode"] }], () => { throw new Error("The camera is in use"); });
        await mount(failed("not-in-account"));
        await act(async () => { button("Scan a QR code").click(); });
        expect(all('[role="alert"]').map(textOf)).toEqual(["The camera is in use"]);
      });

      it("offers no scanner in a browser, and none for a failure a QR code does not help", async () => {
        await mount(failed("not-in-account"));
        expect(labels()).toEqual(["Try again", "Back"]);
        app([{ name: "CapacitorBarcodeScanner", methods: ["scanBarcode"] }], () => ({}));
        await mount(failed("pc-older"));
        expect(labels()).toEqual(["Try again", "Back"]);
      });

      it("sends an app that is too old to its store, and a page that is too old to its reload", async () => {
        await mount(props({ kind: "app-outdated", name: "Desk", platform: "android" }));
        expect([all("a.btn-primary").map(textOf), labels()]).toEqual([["Open the store"], ["Back"]]);
        let reloads = 0;
        await mount({ ...props({ kind: "app-outdated", name: "Desk", platform: null }), onRetry: () => { reloads++; } });
        expect([textOf(element("h1")), labels()]).toEqual(["This page is out of date", ["Reload the page", "Back"]]);
        expect(textOf(element("p.relay-shell-copy"))).toBe("Desk runs a newer Ovis than this page. Reload the page to get the newest one.");
        await act(async () => { button("Reload the page").click(); });
        expect(reloads).toBe(1);
      });
    });

    describe("a pairing's step frame", () => {
      const offer = { v: 1 as const, server_id: EXPECTED, server_public_key: "k", relay: "wss://relay.example", name: "Desk" };
      const backOf = () => all<HTMLButtonElement>('button.relay-step-back');
      const stepOf = () => all('div.relay-step-progress')[0]?.getAttribute("data-step") ?? null;

      it("cancels the pairing from its round Back on the confirm and the connection, each named for what it does", async () => {
        const steps: [RelayShellProps["state"], string, number][] = [
          [{ kind: "confirm", offer, account: "unlisted" }, "Back", 1],
          [{ kind: "connecting", name: "Desk", pairing: true }, "Cancel", 2],
          [{ kind: "connecting", name: "Desk", approved: true, pairing: true }, "Cancel", 3],
        ];
        for (const [state, label, step] of steps) {
          let cancelled = 0;
          await mount({ ...props(state), onCancel: () => { cancelled++; } });
          const back = backOf();
          expect(back.map((button) => button.getAttribute("aria-label"))).toEqual([label]);
          await act(async () => { back[0]!.click(); });
          expect(cancelled).toBe(1);
          expect(stepOf()).toBe(String(step));
          await browser.render(null);
        }
      });

      it("says the PC approved, on screen and to a screen reader, once the account steps go on", async () => {
        // the live region takes its words from the frame after it mounts (useAnnouncedText)
        (window as unknown as { requestAnimationFrame: (run: () => void) => number }).requestAnimationFrame = (run) => { run(); return 1; };
        await mount(props({ kind: "connecting", name: "Desk", approved: true, pairing: true }));
        const said = "Approved. Desk opens in a moment.";
        expect(all('p.relay-shell-copy').map(textOf)).toEqual([said]);
        expect(textOf(element('[role="status"][class="visually-hidden"]'))).toBe(said);
        const bar = element('[role="progressbar"]');
        expect([bar.getAttribute("aria-label"), bar.getAttribute("aria-valuetext")]).toEqual(["Pair", "Step 3 of 3"]);
      });

      it("keeps the ready checkpoint on the card, offers no Back once the pairing failed, and draws the failure without a step", async () => {
        // a saved PC's enrollment retry reaches ready too: it is not drawn as a pairing step
        await mount(props({ kind: "ready", name: "Desk", server_id: EXPECTED, enrollment: "local" }));
        expect(all('.relay-step')).toEqual([]);
        expect(backOf()).toEqual([]);
        expect(stepOf()).toBeNull();
        await browser.render(null);
        await mount(props({ kind: "failed", failure: "pair-declined", name: "Desk", detail: null, server_id: EXPECTED, pairing: true }));
        expect(backOf()).toEqual([]);
        expect(stepOf()).toBeNull();
      });

      it("keeps a saved PC opening again on the card: no steps, no sheep, its own Cancel", async () => {
        let cancelled = 0;
        await mount({ ...props({ kind: "connecting", name: "Desk" }), onCancel: () => { cancelled++; } });
        expect(all('.relay-step')).toEqual([]);
        expect(all("span").filter((node) => String(node.className).startsWith("sheep-"))).toEqual([]);
        await act(async () => { button("Cancel").click(); });
        expect(cancelled).toBe(1);
        await browser.render(null);
        await mount(props({ kind: "failed", failure: "pc-offline", name: "Desk", detail: null, server_id: EXPECTED }));
        expect(all('.relay-step')).toEqual([]);
        expect(all("span").filter((node) => String(node.className).startsWith("sheep-"))).toEqual([]);
      });
    });

    it("suppresses raw close-code details in the RelayShell failure path and offers Forget this PC on identity-changed", async () => {
      let retried = 0;
      const offline = { kind: "failed", failure: "pc-offline", name: "Mac mini", detail: "The relay closed the connection (0)" } as const;
      await mount({ ...props({ ...offline, server_id: ids.mini }), onRetry: () => { retried += 1; } });
      expect(textOf(element("h1"))).toBe("Off");
      expect(textOf(document.body)).not.toContain("The relay closed the connection (0)");
      await act(async () => { button("Check again").click(); });
      expect(retried).toBe(1);
      await browser.render(null);
      await mount(props({ kind: "failed", failure: "identity-changed", name: "Mac mini", detail: null, server_id: ids.mini }));
      expect(button("Forget this PC")).toBeDefined();
    });

    const one = <E extends Element,>(what: string, found: E[]): E => { if (found.length !== 1) throw new Error(`${found.length} ${what} on screen`); return found[0]!; };
    const tab = (way: string) => one(`${way} tabs`, all<HTMLButtonElement>(`button[data-tab="${way}"]`).filter(shown));
    const panel = () => one("tab panels", all("div[data-tab-panel]").filter(shown)).getAttribute("data-tab-panel");
    const views = () => all("div[data-view]").filter(shown).map((node) => node.getAttribute("data-view"));
    const view = () => { const on = views(); if (on.length !== 1) throw new Error(`views on screen: ${on.join(", ")}`); return on[0]!; };
    const action = (name: string) => one(`${name} buttons`, all<HTMLButtonElement>(`button[data-action="${name}"]`).filter(shown));
    const back = () => all<HTMLButtonElement>('button[aria-label="Back"]').filter(shown);
    const title = () => textOf(one("h1 headings", all("h1").filter(shown)));
    /** Add PC at the end of My PCs: the connect tabs, with Back to the list */
    const openAdd = async () => {
      expect(view()).toBe("my-pcs");
      await act(async () => { action("add-pc").click(); });
      expect(view()).toBe("add-pc");
      expect(title()).toBe("Add PC");
    };
    const rowTexts = () => all("li[data-pc-way]").filter(shown).map((node) => [node.getAttribute("data-pc-way"), textOf(node)] as const);
    /** a wide screen (a desktop browser): My PCs and Add a PC side by side */
    /** the window's width as media queries read it, which a test can move across 1024 px as a rotation or a resize does */
    const screen = (() => {
      const changed = new Map<(event: { matches: boolean }) => void, string>();
      let wideNow = false;
      const matching = (query: string): boolean => query === "(min-width: 1024px)" && wideNow;
      const install = (): void => {
        (window as unknown as { matchMedia: (query: string) => unknown }).matchMedia = (query: string) => ({
          get matches() { return matching(query); },
          addEventListener: (_type: string, listener: (event: { matches: boolean }) => void) => { changed.set(listener, query); },
          removeEventListener: (_type: string, listener: (event: { matches: boolean }) => void) => { changed.delete(listener); },
        });
      };
      return { install, set: (wide: boolean) => { wideNow = wide; for (const [listener, query] of [...changed]) listener({ matches: matching(query) }); } };
    })();
    const wide = () => { screen.install(); screen.set(true); };
    const many = (count: number) => Array.from({ length: count }, (_, index) => device(index.toString(16).padStart(2, "0").repeat(16), `pc-${index}`, AP));

    it("opens on the relay tab again after a sign-out that follows another tab and a sign-in", async () => {
      const signedOut = { ...props({ kind: "empty", account: { kind: "signed-out", error: null } }), scoped: false, onSignIn: none };
      await mount(signedOut);
      await act(async () => { tab("ssh").click(); });
      expect(panel()).toBe("ssh");
      await browser.render(createElement(SettingsProvider, { children: createElement(RelayShell, signedIn(four())) }));
      expect(view()).toBe("my-pcs");
      await browser.render(createElement(SettingsProvider, { children: createElement(RelayShell, signedOut) }));
      expect(title()).toBe("Connect a PC");
      expect(panel()).toBe("relay");
      expect(tab("relay").getAttribute("aria-pressed")).toBe("true");
    });

    it("opens Add PC from the end of My PCs, its Back returning to the list, and a sign-in made there lands on the list", async () => {
      const signedOut = { ...props({ kind: "list", devices: [device(ids.desk, "p620", AP)], account: { kind: "signed-out", error: null } }), scoped: false, onSignIn: none };
      await mount(signedOut);
      expect(title()).toBe("Your PCs");
      expect(back()).toHaveLength(0);
      await openAdd();
      expect(panel()).toBe("relay");
      expect(buttons("Continue with GitHub")).toHaveLength(1);
      // no list under the ways to add one
      expect(all("[data-pc-way]").filter(shown)).toHaveLength(0);
      await act(async () => { back()[0]!.click(); });
      expect(view()).toBe("my-pcs");
      await openAdd();
      await browser.render(createElement(SettingsProvider, { children: createElement(RelayShell, { ...signedOut, state: { kind: "list", devices: [device(ids.desk, "p620", AP)], account: { kind: "signing-in", provider: "github" } } }) }));
      expect(view()).toBe("add-pc");
      await browser.render(createElement(SettingsProvider, { children: createElement(RelayShell, signedIn(four())) }));
      expect(view()).toBe("my-pcs");
      expect(rowTexts().map(([way]) => way)).toEqual(["relay", "relay", "relay", "relay"]);
    });

    it("opens a typed address from the Tailscale tab's field, and from the SSH tab's behind Add by address, each with Connect", async () => {
      const opened: string[] = [];
      (window.location as unknown as { assign: (href: string) => void }).assign = (href) => { opened.push(href); };
      await mount(signedOutPage());
      for (const [way, typed] of [["tailscale", "my-pc.tailnet.ts.net"], ["ssh", "https://my-pc.example.com"]] as const) {
        await act(async () => { tab(way).click(); });
        expect(panel()).toBe(way);
        if (way === "ssh") {
          // a browser has no SSH: the tab is Add by address alone, a text link to the field
          expect(all<HTMLInputElement>("input")).toHaveLength(0);
          await act(async () => { button("Add by address").click(); });
        }
        const fields = all<HTMLInputElement>("input");
        expect(fields).toHaveLength(1);
        expect(all<HTMLButtonElement>('button.btn.account-provider')).toHaveLength(0);
        const form = element<HTMLFormElement>("form");
        await submit(form, typed);
      }
      expect(opened).toEqual(["https://my-pc.tailnet.ts.net/", "https://my-pc.example.com/"]);
    });

    it("opens a pasted pairing link from the relay tab and refuses other addresses there", async () => {
      const called = app([{ name: "HerdrShell", methods: ["getState", "open"] }, { name: "CapacitorBarcodeScanner", methods: ["scanBarcode"] }], () => ({}));
      const opened: string[] = [];
      (window.location as unknown as { assign: (href: string) => void }).assign = (href) => { opened.push(href); };
      await mount(signedOutPage());
      expect(panel()).toBe("relay");
      await act(async () => { button("Paste pairing link").click(); });
      const form = element<HTMLFormElement>("form", element('[data-tab-panel="relay"]'));
      expect(element("input", form).getAttribute("autocomplete")).toBe("off");
      await submit(form, "https://other.example/");
      expect(all('[role="alert"]')).toHaveLength(1);
      await submit(form, `https://other.example/s/${ids.mini}/#offer=abc`);
      expect(textOf(element('[role="alert"]'))).toContain("This pairing link is not this app's.");
      expect(opened).toEqual([]);
      expect(called).not.toContain("HerdrShell.open https://other.example/");
      await act(async () => { action("scan-qr").click(); });
      expect(called).toContain("CapacitorBarcodeScanner.scanBarcode");
      expect(all('[role="alert"]')).toHaveLength(0);
      expect(all("input")).toHaveLength(0);
      await act(async () => { button("Paste pairing link").click(); });
      const link = `https://app.ovis.sh/s/${ids.mini}/#offer=abc`;
      await submit(element("form"), link);
      expect(opened).toEqual([link]);
    });

    it("clears the pasted link when returning to My PCs and reopening Add PC", async () => {
      const front: RelayShellProps = { ...props({ kind: "list", devices: devices(), account: { kind: "signed-out", error: null } }), scoped: false, onSignIn: none };
      await mount(front);
      await openAdd();
      await act(async () => { action("add-link").click(); });
      const field = () => element<HTMLInputElement>('input[aria-label="Pairing link"]');
      await browser.type(field(), "https://app.ovis.sh/");
      await act(async () => { back()[0]!.click(); });
      expect(view()).toBe("my-pcs");
      await openAdd();
      expect(action("add-link").getAttribute("aria-expanded")).toBe("false");
      await act(async () => { action("add-link").click(); });
      expect(field().value).toBe("");
    });

    it("reads the account's PCs again when a notice changed them (a PC confirmed or removed), so Your PCs shows it at once", async () => {
      let refreshed = 0;
      await mount({ ...props({ kind: "empty", account: { kind: "signed-in", provider: "google", error: null, pcs: [] } }), scoped: false, onSignIn: none, onRefreshAccount: () => { refreshed += 1; } });
      expect(refreshed).toBe(0);
      await act(async () => { browser.window.dispatchEvent(new browser.window.Event("ovis:account-pcs-changed")); });
      expect(refreshed).toBe(1);
    });

    it("opens an account with no PC yet on My PCs' empty state, whose Add PC opens the tabs and comes back to it", async () => {
      await mount(googlePage());
      expect(all("[data-approval-wait]")).toHaveLength(0);
      expect(textOf(element('[data-view="my-pcs"]'))).toContain("Sign in with the same account on the PC where Ovis runs");
      await openAdd();
      await act(async () => { back()[0]!.click(); });
      expect(view()).toBe("my-pcs");
    });

    it("shows the notice for a PC to confirm on My PCs, and not on Add PC's tabs", async () => {
      // The component can mount without a current notice to draw. Mark its output for this test.
      const { UnconfirmedPcNotices } = UnconfirmedPcNoticesModule;
      await mock.module("./UnconfirmedPcNotices.tsx", () => ({ UnconfirmedPcNotices: (props: Parameters<typeof UnconfirmedPcNotices>[0]) => <><span data-notice-probe="unconfirmed-pc" /><UnconfirmedPcNotices {...props} /></> }));
      try {
        await mount(signedIn(four()));
        const notices = () => all('[data-notice-probe="unconfirmed-pc"]').filter(shown);
        expect(notices()).toHaveLength(1);
        await openAdd();
        expect(notices()).toHaveLength(0);
      } finally {
        await mock.module("./UnconfirmedPcNotices.tsx", () => ({ UnconfirmedPcNotices }));
      }
    });

    it("keeps My PCs and Add a PC side by side on a wide screen: the list on the left, the tabs always open on the right, no Add PC button", async () => {
      wide();
      await mount(signedIn(four()));
      expect(all("div[data-view]").map((node) => node.getAttribute("data-view"))).toEqual(["my-pcs", "add-pc"]);
      expect(all<HTMLButtonElement>('button[data-action="add-pc"]')).toHaveLength(0);
      expect(all("h1").map(textOf)).toEqual(["Your PCs"]);
      expect(all("h2").map(textOf)).toContain("Add PC");
      expect(back()).toHaveLength(0);
      expect(panel()).toBe("relay");
      await act(async () => { tab("ssh").click(); });
      expect(panel()).toBe("ssh");
      expect(rowTexts()).toHaveLength(4);
    });

    it("keeps Connect a PC one centred card on a wide screen, signed out with nothing saved here", async () => {
      wide();
      await mount(signedOutPage());
      expect(all("div[data-view]").map((node) => [node.getAttribute("data-view"), node.classList.contains("connect-add"), node.classList.contains("connect-add-front")])).toEqual([["add-pc", true, true]]);
      expect(title()).toBe("Connect a PC");
    });

    it("finds a PC by name past eight, says so when none matches, and on a wide screen keeps to the PCs on or off", async () => {
      const search = () => all<HTMLInputElement>('input[type="search"]');
      const listed = (count: number, extra: Partial<RelayShellProps> = {}) => ({ ...props({ kind: "list", devices: many(count), account: { kind: "signed-in", provider: "github", error: null, pcs: [] } }), scoped: false, onSignIn: none, ...extra }) satisfies RelayShellProps;
      await mount(listed(8));
      expect(search()).toHaveLength(0);
      await browser.render(null);
      const off = new Map(many(9).filter((_, index) => index % 2 === 1).map((pc) => [pc.server_id, { kind: "offline", reason: "pc" } as const]));
      await mount(listed(9, { pcStatus: off }));
      expect(search().map((node) => node.getAttribute("aria-label"))).toEqual(["Search PC names"]);
      // no chips on a phone
      expect(all<HTMLButtonElement>("button[data-show]")).toHaveLength(0);
      await browser.type(search()[0]!, "PC-1");
      expect(rowTexts().map(([, text]) => text.split("Relay")[0])).toEqual(["pc-1"]);
      await browser.type(search()[0]!, "zzz");
      expect(rowTexts()).toHaveLength(0);
      expect(textOf(element('[data-view="my-pcs"]'))).toContain("No PC matches.");
      await browser.render(null);
      wide();
      await mount(listed(9, { pcStatus: off }));
      const chips = () => all<HTMLButtonElement>("button[data-show]");
      expect(chips().map((node) => [textOf(node), node.getAttribute("aria-pressed")])).toEqual([["All", "true"], ["On", "false"], ["Off", "false"]]);
      await act(async () => { chips()[2]!.click(); });
      expect(rowTexts().map(([, text]) => text.split("Relay")[0])).toEqual(["pc-1", "pc-3", "pc-5", "pc-7"]);
    });

    it("says it is opening a PC of the phone app's own, with Cancel only where the app can stop it, and pressing it stops the open", async () => {
      for (const canCancel of [true, false]) {
        const opened = Promise.withResolvers<unknown>();
        const called = app([{ name: "HerdrShell", methods: ["getState", "open", ...(canCancel ? ["cancelOpen"] : [])] }], async method => {
          if (method === "getState") return { saved: ["https://desk.tail1e211e.ts.net"], names: { "https://desk.tail1e211e.ts.net": "Desk" } };
          if (method === "open") return await opened.promise;
          return {};
        }, canCancel ? "android" : "ios");
        await mount(signedOutPage());
        await act(async () => { one('button.relay-add-saved-pc', all<HTMLButtonElement>('button.relay-add-saved-pc').filter(shown)).click(); });
        const status = () => all("[data-opening]").filter(shown);
        if (canCancel) {
          expect(status().map(textOf)).toEqual(["Opening desk.tail1e211e.ts.net…Cancel"]);
          await act(async () => { element("button", status()[0]!).click(); });
          expect(status()).toHaveLength(0);
          expect(called).toContain("HerdrShell.cancelOpen");
        } else {
          // iOS has no way to stop an open: the status says what it opens, with nothing to press
          expect(status().map(textOf)).toEqual(["Opening desk.tail1e211e.ts.net…"]);
          await act(async () => { opened.resolve({}); await opened.promise; });
          expect(status()).toHaveLength(0);
          expect(called).not.toContain("HerdrShell.cancelOpen");
        }
        await browser.render(null);
      }
    });

    it("opens one PC at a time: a second tap while the app is asked about Tailscale drops the first, one already opening holds the next, and leaving drops a late answer", async () => {
      let tailscale = Promise.withResolvers<{ on?: boolean }>();
      const called = app([{ name: "HerdrShell", methods: ["getState", "open", "tailscale", "cancelOpen"] }], async method => {
        if (method === "getState") return { saved: ["https://desk.tail1e211e.ts.net", "http://192.168.0.5:7317"], names: { "https://desk.tail1e211e.ts.net": "Desk" } };
        if (method === "tailscale") return await tailscale.promise;
        if (method === "open") return await new Promise(() => {});
        return {};
      });
      const opens = () => called.filter((call) => call.startsWith("HerdrShell.open "));
      const row = (way: string) => element("button.relay-add-saved-pc", one(`li[data-pc-way="${way}"]`, all(`li[data-pc-way="${way}"]`).filter(shown)));
      const status = () => all("[data-opening]").filter(shown).map(textOf);
      await mount(signedOutPage());
      await act(async () => { row("tailscale").click(); });
      // the tap says so at once, while the app is asked whether Tailscale is on
      expect(status()).toEqual(["Opening desk.tail1e211e.ts.net…Cancel"]);
      expect(opens()).toEqual([]);
      await act(async () => { row("address").click(); });
      expect(opens()).toEqual(["HerdrShell.open http://192.168.0.5:7317/"]);
      expect(status()).toEqual(["Opening 192.168.0.5:7317…Cancel"]);
      await act(async () => { tailscale.resolve({ on: true }); await tailscale.promise; });
      expect(opens()).toEqual(["HerdrShell.open http://192.168.0.5:7317/"]);
      // while one opens, another tap opens nothing
      await act(async () => { row("tailscale").click(); });
      expect(opens()).toHaveLength(1);
      expect(called.filter((call) => call === "HerdrShell.tailscale")).toHaveLength(1);
      await browser.render(null);
      expect(called).toContain("HerdrShell.cancelOpen");
      // leaving while the app is asked: its late answer opens nothing
      tailscale = Promise.withResolvers<{ on?: boolean }>();
      await mount(signedOutPage());
      await act(async () => { row("tailscale").click(); });
      await browser.render(null);
      await act(async () => { tailscale.resolve({ on: true }); await tailscale.promise; });
      expect(opens()).toHaveLength(1);
    });

    it("waits for the Tailscale answer only so long, takes only an explicit off as off, and says so when the app cannot open an address at all", async () => {
      for (const [mode, methods] of [["silent", ["getState", "open", "tailscale"]], ["unsaid", ["getState", "open", "tailscale"]], ["no-open", ["getState", "tailscale"]]] as const) {
        const called = app([{ name: "HerdrShell", methods }], async method => {
          if (method === "getState") return { saved: ["https://desk.tail1e211e.ts.net"], names: {} };
          if (method === "tailscale") return mode === "silent" ? await new Promise(() => {}) : {};
          return {};
        });
        await mount(signedOutPage());
        await act(async () => { one('button.relay-add-saved-pc', all<HTMLButtonElement>('button.relay-add-saved-pc').filter(shown)).click(); });
        const settled = () => called.some((call) => call.startsWith("HerdrShell.open ")) || all('[role="alert"]').filter(shown).length > 0;
        // bounded: an app that never answers is taken as on once the short wait is over
        const deadline = Date.now() + 4_000;
        while (!settled()) {
          if (Date.now() > deadline) throw new Error(`${mode}: the open neither went ahead nor said why`);
          await act(async () => { await Promise.race([new Promise(() => {}), Bun.sleep(25)]); });
        }
        expect(all("[data-tailscale-off]")).toHaveLength(0);
        if (mode === "no-open") {
          expect(all('[role="alert"]').filter(shown).map(textOf)).toContain("This app cannot open a PC by its address. Update the Ovis app.");
          expect(called.some((call) => call.startsWith("HerdrShell.open "))).toBe(false);
        } else expect(called).toContain("HerdrShell.open https://desk.tail1e211e.ts.net/");
        await browser.render(null);
      }
    });

    it("shows the one open in progress in both panes on a wide screen, and Add a PC's own form opens nothing more meanwhile", async () => {
      wide();
      const called = app([{ name: "HerdrShell", methods: ["getState", "open", "cancelOpen"] }], async method => {
        if (method === "getState") return { saved: ["http://192.168.0.5:7317"], names: {} };
        if (method === "open") return await new Promise(() => {});
        return {};
      });
      await mount(signedIn(four()));
      await act(async () => { element<HTMLButtonElement>('button.relay-add-saved-pc', element('li[data-pc-way="address"]')).click(); });
      await act(async () => { tab("tailscale").click(); });
      const form = element<HTMLFormElement>("form", element('[data-tab-panel="tailscale"]'));
      await submit(form, "other.tail1e211e.ts.net");
      expect(called.filter((call) => call.startsWith("HerdrShell.open "))).toEqual(["HerdrShell.open http://192.168.0.5:7317/"]);
      const status = () => all("[data-opening]").map(textOf);
      expect(status()).toEqual(["Opening 192.168.0.5:7317…Cancel", "Opening 192.168.0.5:7317…Cancel"]);
      // either Cancel stops the one open
      await act(async () => { element<HTMLButtonElement>("button", element("[data-opening]", element('[data-tab-panel="tailscale"]'))).click(); });
      expect(called.filter((call) => call === "HerdrShell.cancelOpen")).toHaveLength(1);
      expect(status()).toEqual([]);
    });

    it("explains why the phone app could not open a PC from the app's reason, the Tailscale hint for a tailnet one, and tells of an SSH PC whose address another app took", async () => {
      app([{ name: "HerdrShell", methods: ["getState", "open"] }], method => {
        if (method === "getState") return { saved: ["https://desk.tail1e211e.ts.net"], names: {}, kind: "ssh-port", failure: "127.0.0.1:41234" };
        if (method === "open") throw Object.assign(new Error("unknown-host"), { code: "unknown-host" });
        return {};
      });
      await mount(signedOutPage());
      const alerts = () => all('[role="alert"]').map(textOf);
      expect(alerts().join(" ")).toContain("Another app on this phone took the address the SSH PC opens on (127.0.0.1:41234)");
      await act(async () => { element<HTMLButtonElement>('button.relay-add-saved-pc').click(); });
      expect(alerts()).toContain("desk.tail1e211e.ts.net was not found. Check the name, or open the address Ovis shows under Settings → PCs & devices on the PC. If Tailscale is off on this phone, turn it on.");
      expect(alerts()).not.toContain("unknown-host");
    });

    describe("with no internet on the device", () => {
      const offline = (off: boolean): void => {
        (navigator as { onLine?: boolean }).onLine = !off;
        browser.window.dispatchEvent(new browser.window.Event(off ? "offline" : "online"));
      };
      const alerts = () => all('[role="alert"]').filter(shown).map(textOf);
      const unreached = "The account service could not be reached. The PCs this device is paired with still work.";
      const offlinePage = (extra: Partial<RelayShellProps> = {}): RelayShellProps => ({
        ...props({ kind: "empty", account: { kind: "signed-in", provider: "github", pcs: [], error: unreached, known: [{ server_id: ids.mac, name: "hasang-uui-MacBookPro" }] } }), scoped: false, onSignIn: none, ...extra,
      });

      it("says in one line that the phone is offline, with Try again, never that the account service is down, and lists every PC it knows", async () => {
        let opened = Promise.withResolvers<unknown>();
        const called = app([{ name: "HerdrShell", methods: ["getState", "open", "tailscale"] }], async method => {
          if (method === "getState") return { saved: ["https://macbookpro.tail1e211e.ts.net:17317"], names: {} };
          if (method === "tailscale") return { on: true };
          if (method === "open") return await opened.promise;
          return {};
        });
        let refreshed = 0, checked = 0;
        try {
          offline(true);
          await mount(offlinePage({ onRefreshAccount: () => { refreshed++; }, onCheckPcs: () => { checked++; } }));
          expect(alerts()).toEqual(["This phone is not connected to the internet. Try again"]);
          expect(textOf(document.body)).not.toContain("account service");
          // the account's PC it listed last stays, by its page, and the PC the app saved by its Tailscale address
          const relay = element<HTMLAnchorElement>("a", element('li[data-pc-way="relay"]'));
          expect(relay.getAttribute("href")).toBe(`/s/${ids.mac}/`);
          expect(textOf(relay)).toBe("hasang-uui-MacBookPro" + "Relay");
          // An offline phone gets the offline message without an address error or Tailscale hint.
          let held = 0;
          await act(async () => { if (clickLink(relay)) held++; });
          expect(held).toBe(1);
          expect(alerts()).toContain("Connect this phone to the internet to open the PC.");
          const tailscale = () => element<HTMLButtonElement>('button.relay-add-saved-pc', element('li[data-pc-way="tailscale"]'));
          await act(async () => { tailscale().click(); });
          expect(called.filter((call) => call.startsWith("HerdrShell.open ") || call === "HerdrShell.tailscale")).toEqual([]);
          expect(alerts().filter((text) => text.includes("not found") || text.includes("Tailscale is off"))).toEqual([]);
          // Try again reads it all again
          await act(async () => { one("button", all<HTMLButtonElement>("button").filter((node) => textOf(node) === "Try again" && shown(node))).click(); });
          expect([refreshed, checked, called.filter((call) => call === "HerdrShell.getState").length]).toEqual([1, 1, 2]);

          // the network back: the line goes, and the screen reads the account, the app's PCs and the relay's again by itself
          await act(async () => { offline(false); });
          expect(alerts().filter((text) => text.includes("internet"))).toEqual([]);
          expect([refreshed, checked, called.filter((call) => call === "HerdrShell.getState").length]).toEqual([2, 2, 3]);
          // online, the account's own failure says so again, as before
          expect(alerts()).toContain(`${unreached} Try again`);

          // an open the network dropped under says the phone went offline, not why the PC did not answer
          await act(async () => { tailscale().click(); });
          await act(async () => { await Promise.resolve(); });
          expect(called.filter((call) => call.startsWith("HerdrShell.open "))).toEqual(["HerdrShell.open https://macbookpro.tail1e211e.ts.net:17317/"]);
          (navigator as { onLine?: boolean }).onLine = false;
          await act(async () => { opened.reject(Object.assign(new Error("unknown-host"), { code: "unknown-host" })); await opened.promise.catch(() => undefined); });
          expect(alerts()).toContain("Connect this phone to the internet to open the PC.");
          opened = Promise.withResolvers<unknown>();
        } finally {
          (navigator as { onLine?: boolean }).onLine = true;
        }
      });

      it("opens nothing when the device went offline while the app was asked whether Tailscale is on, and ends that attempt", async () => {
        const tailscale = Promise.withResolvers<{ on?: boolean }>();
        const called = app([{ name: "HerdrShell", methods: ["getState", "open", "tailscale"] }], async method => {
          if (method === "getState") return { saved: ["https://macbookpro.tail1e211e.ts.net:17317"], names: {} };
          if (method === "tailscale") return await tailscale.promise;
          if (method === "open") return await new Promise(() => {});
          return {};
        });
        try {
          await mount(offlinePage());
          await act(async () => { element<HTMLButtonElement>('button.relay-add-saved-pc', element('li[data-pc-way="tailscale"]')).click(); });
          expect(all("[data-opening]").filter(shown)).toHaveLength(1);
          (navigator as { onLine?: boolean }).onLine = false;
          await act(async () => { tailscale.resolve({ on: true }); await tailscale.promise; });
          expect(called.filter((call) => call.startsWith("HerdrShell.open "))).toEqual([]);
          expect(all("[data-opening]").filter(shown)).toHaveLength(0);
          expect(alerts()).toContain("Connect this phone to the internet to open the PC.");
        } finally {
          (navigator as { onLine?: boolean }).onLine = true;
        }
      });

      type Ask = { readonly url: string; readonly answer: ReturnType<typeof Promise.withResolvers<Response>> };
      /** fetch as the screen's asks reach it, each answered by the test (settle); `restore` puts the real one back */
      const heldAsks = (): { readonly asks: Ask[]; readonly restore: () => void } => {
        const asks: Ask[] = [];
        const realFetch = globalThis.fetch;
        globalThis.fetch = Object.assign(async (input: Request | string | URL): Promise<Response> => {
          const answer = Promise.withResolvers<Response>();
          asks.push({ url: String(input), answer });
          return await answer.promise;
        }, { preconnect: realFetch.preconnect });
        return { asks, restore: () => { globalThis.fetch = realFetch; } };
      };
      const settle = async (ask: Ask, answered: boolean): Promise<void> => {
        await act(async () => {
          // any answer is a network, an error status too (a static host has no /api/health)
          if (answered) ask.answer.resolve(new Response(null, { status: 404 }));
          // no answer within CHECK_NETWORK_MS: the ask's own timeout ends it
          else ask.answer.reject(new DOMException("The operation timed out.", "TimeoutError"));
          await ask.answer.promise.catch(() => undefined);
          for (let turn = 0; turn < 3; turn++) await Promise.resolve();
        });
      };

      for (const action of ["keep open", "Paste pairing link", "Back", "Back from a bookmarked link", "invalid replacement", "edit without resubmitting"]) {
        it(`only opens a pasted pairing link still current when the network answers (${action})`, async () => {
          const { asks, restore } = heldAsks();
          const opened: string[] = [];
          (window.location as unknown as { assign: (href: string) => void }).assign = (href) => { opened.push(href); };
          try {
            const addEntry = action === "Back from a bookmarked link";
            if (addEntry) (window.location as { hash?: string }).hash = "#add";
            await mount({ ...props({ kind: "list", devices: [device(ids.desk, "Desk PC", AP)], account: { kind: "signed-out", error: null } }), scoped: false, onSignIn: none, addEntry });
            if (!addEntry) await openAdd();
            await act(async () => { button("Paste pairing link").click(); });
            (navigator as { onLine?: boolean }).onLine = false;
            const link = `https://app.ovis.sh/s/${ids.mini}/#offer=abc`;
            await submit(element("form"), link);
            if (action === "Back" || addEntry) {
              await act(async () => { back()[0]!.click(); });
              expect(view()).toBe("my-pcs");
            } else if (action === "edit without resubmitting") {
              const field = element<HTMLInputElement>('input[aria-label="Pairing link"]');
              const replacement = `https://app.ovis.sh/s/${ids.desk}/#offer=def`;
              await browser.type(field, replacement);
              expect(field.value).toBe(replacement);
              expect(asks).toHaveLength(1);
            } else if (action === "invalid replacement") {
              await submit(element("form"), "not a pairing link");
              expect(alerts()).toContain("Paste the full pairing link from the PC.");
            } else if (action !== "keep open") {
              await act(async () => { button(action).click(); });
            }
            await settle(asks[0]!, true);
            expect(opened).toEqual(action === "keep open" ? [link] : []);
          } finally {
            restore();
            offline(false);
          }
        });
      }

      for (const next of ["keep scan", "Paste pairing link", "Back"]) {
        it(`only opens a scanned pairing link still current when the network answers (${next})`, async () => {
          const link = `https://app.ovis.sh/s/${ids.mini}/#offer=abc`;
          const opened: string[] = [];
          (window.location as unknown as { assign: (href: string) => void }).assign = (href) => { opened.push(href); };
          const meta = document.createElement("meta");
          meta.setAttribute("name", "ovis-account-service");
          meta.setAttribute("content", "https://account.example");
          document.head.append(meta);
          app([{ name: "HerdrShell", methods: ["getState", "open"] }, { name: "CapacitorBarcodeScanner", methods: ["scanBarcode"] }],
            (method) => method === "scanBarcode" ? { ScanResult: link } : {});
          const { asks, restore } = heldAsks();
          try {
            await mount({ ...props({ kind: "list", devices: devices(), account: { kind: "signed-out", error: null } }), scoped: false, onSignIn: none });
            await openAdd();
            (navigator as { onLine?: boolean }).onLine = false;
            await act(async () => { action("scan-qr").click(); });
            expect(asks.map((ask) => ask.url)).toEqual(["https://account.example/v1/providers"]);
            if (next === "Back") await act(async () => { back()[0]!.click(); });
            else if (next !== "keep scan") await act(async () => { button(next).click(); });
            await settle(asks[0]!, true);
            expect(opened).toEqual(next === "keep scan" ? [link] : []);
          } finally {
            restore();
            offline(false);
          }
        });
      }

      // a Galaxy Z Flip6's WebView said navigator.onLine === false all along on working Wi-Fi (app 1.0.7); a shell built
      // with no account service (OVIS_ACCOUNT_SERVICE_URL=off) asks its own origin instead, under /api/, which no worker answers
      for (const [asked, service, url] of [
        ["the account service", "https://account.example", "https://account.example/v1/providers"],
        ["its own origin, with no account service,", null, "https://app.ovis.sh/api/health"],
      ] as const) it(`believes ${asked} over a WebView that says offline: its answer takes the line away and a row opens, asked again on each open`, async () => {
        if (service !== null) {
          const meta = document.createElement("meta");
          meta.setAttribute("name", "ovis-account-service");
          meta.setAttribute("content", service);
          document.head.append(meta);
        }
        const { asks, restore } = heldAsks();
        const relayRow = () => element<HTMLAnchorElement>("a", element('li[data-pc-way="relay"]'));
        const assigned: string[] = [];
        (window.location as unknown as { assign: (href: string) => void }).assign = (href) => { assigned.push(href); };
        try {
          offline(true);
          await mount(offlinePage());
          // the screen asks on its own as it starts watching; no answer: the device is offline, as before
          expect(asks.map((ask) => ask.url)).toEqual([url]);
          await settle(asks[0]!, false);
          expect(alerts()).toEqual(["This device is not connected to the internet. Try again"]);
          // a tap asks, and Try again while that ask is out replaces it: the tap waits for Try again's answer, which takes
          // the line away, and goes to the PC's page
          let held = 0;
          await act(async () => { if (clickLink(relayRow())) held++; });
          await act(async () => { one("button", all<HTMLButtonElement>("button").filter((node) => textOf(node) === "Try again" && shown(node))).click(); });
          expect([held, asks.length, assigned]).toEqual([1, 3, []]);
          await settle(asks[1]!, true);
          expect(assigned).toEqual([]);
          await settle(asks[2]!, true);
          expect(alerts().filter((text) => text.includes("internet"))).toEqual([]);
          expect(assigned).toEqual([`/s/${ids.mac}/`]);
          // a later tap asks once more rather than trusting that answer, and goes there once it answers
          await act(async () => { if (clickLink(relayRow())) held++; });
          expect([held, asks.length]).toEqual([2, 4]);
          await settle(asks[3]!, true);
          expect(assigned).toHaveLength(2);
          // the network gone since, with the flag still false: the next tap's ask goes unanswered, and the row says so
          await act(async () => { if (clickLink(relayRow())) held++; });
          await settle(asks[4]!, false);
          expect(assigned).toHaveLength(2);
          expect(alerts()).toContain("Connect this device to the internet to open the PC.");
        } finally {
          restore();
          offline(false);
        }
      });

      it("holds a tap on a paired PC of a page with no account until the network answers, and shows the offline line when it does not", async () => {
        const { asks, restore } = heldAsks();
        const assigned: string[] = [];
        (window.location as unknown as { assign: (href: string) => void }).assign = (href) => { assigned.push(href); };
        const row = () => element<HTMLAnchorElement>('a.relay-shell-pc');
        try {
          offline(true);
          await mount({ ...props({ kind: "list", devices: [device(ids.mac, "MacBook", AP)] }), scoped: false });
          await settle(asks[0]!, true);
          expect(alerts()).toEqual([]);
          // the earlier answer is not trusted: the tap asks again, and no answer opens nothing and says the device is offline
          let held = 0;
          await act(async () => { if (clickLink(row())) held++; });
          expect([held, asks.length]).toEqual([1, 2]);
          await settle(asks[1]!, false);
          expect([assigned, alerts()]).toEqual([[], ["This device is not connected to the internet. Try again"]]);
          await act(async () => { if (clickLink(row())) held++; });
          await settle(asks[2]!, true);
          expect(assigned).toEqual([`/s/${ids.mac}/`]);
        } finally {
          restore();
          offline(false);
        }
      });

      it("says this device, in a browser, and opens nothing while it is offline", async () => {
        // no network at all: even the page's own origin does not answer
        const asked: string[] = [];
        const realFetch = globalThis.fetch;
        globalThis.fetch = Object.assign(async (input: Request | string | URL): Promise<Response> => {
          asked.push(String(input));
          throw new TypeError("Failed to fetch");
        }, { preconnect: realFetch.preconnect });
        const assigned: string[] = [];
        (window.location as unknown as { assign: (href: string) => void }).assign = (href) => { assigned.push(href); };
        offline(true);
        try {
          await mount(offlinePage());
          await act(async () => { for (let turn = 0; turn < 3; turn++) await Promise.resolve(); });
          expect(alerts()).toEqual(["This device is not connected to the internet. Try again"]);
          let held = 0;
          await act(async () => { if (clickLink(element<HTMLAnchorElement>("a", element('li[data-pc-way="relay"]')))) held++; });
          await act(async () => { for (let turn = 0; turn < 3; turn++) await Promise.resolve(); });
          expect(held).toBe(1);
          expect(alerts()).toContain("Connect this device to the internet to open the PC.");
          expect([new Set(asked), assigned]).toEqual([new Set(["https://app.ovis.sh/api/health"]), []]);
          // online, a row opens its page as before
          await act(async () => { offline(false); });
          await act(async () => { if (clickLink(element<HTMLAnchorElement>("a", element('li[data-pc-way="relay"]')))) held++; });
          expect(held).toBe(1);
        } finally {
          globalThis.fetch = realFetch;
          (navigator as { onLine?: boolean }).onLine = true;
        }
      });
    });

    it("goes back to the PC the phone app still has open while the person chooses another, marking it In use now, whatever way it connects", async () => {
      for (const [current, mark, canGoBack] of [["https://desk.tail1e211e.ts.net", "DeskTailscale", true], [`https://app.ovis.sh/s/${ids.home}/`, "Home serverRelay", true], ["https://desk.tail1e211e.ts.net", "DeskTailscale", false]] as const) {
        const called = app([{ name: "HerdrShell", methods: ["getState", "open", ...(canGoBack ? ["backToCurrent"] : [])] }], method => {
          return method === "getState" ? { saved: ["https://desk.tail1e211e.ts.net"], names: { "https://desk.tail1e211e.ts.net": "Desk" }, choosing: true, current } : {};
        });
        await mount(signedIn(four()));
        expect(rowTexts().map(([, text]) => text.replace(/Forget$/, ""))).toContain(`${mark}In use now`.replace("DeskTailscale", "DeskTailscaledesk.tail1e211e.ts.net"));
        const backs = all<HTMLButtonElement>("button[aria-label]").filter((node) => node.getAttribute("aria-label")?.startsWith("Back to "));
        expect(backs.length).toBe(canGoBack ? 1 : 0);
        if (canGoBack) {
          await act(async () => { backs[0]!.click(); });
          expect(called).toContain("HerdrShell.backToCurrent");
        }
        await browser.render(null);
      }
    });

    it("draws the front page's controls when the phone app does not answer what it saved, and lists what a late answer brings", async () => {
      const answer = Promise.withResolvers<unknown>();
      let asked = 0;
      const install = (methods: string[]) => app([{ name: "HerdrShell", methods }], async method => {
        if (method !== "getState") return {};
        asked++;
        return await answer.promise;
      }, "ios");

      const signedOut = { ...props({ kind: "empty", account: { kind: "signed-out", error: null } }), scoped: false, onSignIn: none } satisfies RelayShellProps;
      // an app with no getState is asked nothing: the controls are there at once
      install(["open"]);
      await mount(signedOut);
      expect(asked).toBe(0);
      expect(view()).toBe("add-pc");
      await browser.render(null);
      // one whose getState never settles: the controls once the short wait is over, and a late answer lists its PCs
      install(["getState", "open"]);
      await mount(signedOut);
      expect(asked).toBe(1);
      expect(all("[data-view]")).toHaveLength(0);
      // the wait is bounded: the controls come by themselves well within it
      const deadline = Date.now() + 5_000;
      while (all("[data-view]").length === 0) {
        if (Date.now() > deadline) throw new Error("the front page stayed blank while the app did not answer");
        await act(async () => { await Promise.race([answer.promise, Bun.sleep(25)]); });
      }
      expect(view()).toBe("add-pc");
      expect(buttons("Continue with GitHub")).toHaveLength(1);
      await act(async () => { answer.resolve({ saved: ["https://desk.tail1e211e.ts.net"], names: {} }); await answer.promise; });
      expect(view()).toBe("my-pcs");
      expect(rowTexts().map(([way]) => way)).toEqual(["tailscale"]);
    });

    it("keeps a PC's own page on that PC's sign-in whatever the phone saved, and its Back on a relay with no accounts", async () => {
      app([{ name: "HerdrShell", methods: ["getState", "open"] }], method => method === "getState" ? { saved: ["https://desk.tail1e211e.ts.net"], names: {} } : {});
      await mount({ ...props({ kind: "empty", account: { kind: "signed-out", error: null } }), onSignIn: none });
      expect(view()).toBe("add-pc");
      expect(title()).toBe("Connect a PC");
      expect(buttons("Continue with GitHub")).toHaveLength(1);
      await browser.render(null);
      let backed = 0;
      await mount({ ...props({ kind: "empty" }), onBack: () => { backed += 1; } });
      expect(view()).toBe("add-pc");
      await act(async () => { back()[0]!.click(); });
      expect(backed).toBe(1);
    });

    it("gives Add PC an entry of its own in the history, and moves the focus to its heading and back to Add PC", async () => {
      const pushed: unknown[] = [];
      (window.history as unknown as { pushState: (state: unknown) => void }).pushState = (state) => { pushed.push(state); };
      const focused: string[] = [];
      trackFocus(focused);
      await mount(signedIn(four()));
      expect(pushed).toHaveLength(0);
      await act(async () => { action("add-pc").click(); });
      expect(view()).toBe("add-pc");
      expect(pushed).toHaveLength(1);
      expect(focused.at(-1)).toBe("h1");
      await act(async () => { back()[0]!.click(); });
      expect(view()).toBe("my-pcs");
      expect(focused.at(-1)).toBe("add-pc");
      // a tab is no step of the history
      await act(async () => { action("add-pc").click(); });
      await act(async () => { tab("ssh").click(); });
      expect(pushed).toHaveLength(2);
    });

    it("offers QR and link in the phone app, signed out and signed in, both held while a sign-in is under way", async () => {
      app([{ name: "CapacitorBarcodeScanner", methods: ["scanBarcode"] }], () => ({}));
      const ways = () => [action("scan-qr"), action("add-link")].map((node) => [node.getAttribute("data-action"), node.disabled === true]);
      await mount(signedOutPage());
      expect(ways()).toEqual([["scan-qr", false], ["add-link", false]]);
      await browser.render(createElement(SettingsProvider, { children: createElement(RelayShell, { ...props({ kind: "empty", account: { kind: "signing-in", provider: "google" } }), scoped: false, onSignIn: none }) }));
      expect(ways()).toEqual([["scan-qr", true], ["add-link", true]]);
      await browser.render(null);
      await mount(googlePage());
      await openAdd();
      expect(ways()).toEqual([["scan-qr", false], ["add-link", false]]);
    });

    it("opens a saved Tailscale PC even when the phone app sees no Tailscale interface", async () => {
      for (const on of [false, true]) {
        const called = app([{ name: "HerdrShell", methods: ["getState", "open", "tailscale", "openTailscale"] }], method => {
          if (method === "getState") return { saved: ["https://desk.tail1e211e.ts.net"], names: { "https://desk.tail1e211e.ts.net": "Desk" } };
          if (method === "tailscale") return { on };
          return {};
        });
        await mount(signedOutPage());
        await act(async () => { element<HTMLButtonElement>('button.relay-add-saved-pc').click(); });
        expect(called).toContain("HerdrShell.open https://desk.tail1e211e.ts.net/");
        expect(all("[data-tailscale-off]")).toHaveLength(0);
        await browser.render(null);
      }
    });

    it("keeps the chosen tab, the list's search and an open in progress across the 1024 px line, both ways", async () => {
      screen.install();
      screen.set(false);
      const called = app([{ name: "HerdrShell", methods: ["getState", "open", "cancelOpen"] }], async method => {
        if (method === "getState") return { saved: ["http://192.168.0.5:7317"], names: {} };
        if (method === "open") return await new Promise(() => {});
        return {};
      });
      await mount({ ...props({ kind: "list", devices: many(9), account: { kind: "signed-in", provider: "github", error: null, pcs: [] } }), scoped: false, onSignIn: none });
      const search = () => one("searches", all<HTMLInputElement>('input[type="search"]'));
      await browser.type(search(), "192");
      await act(async () => { element<HTMLButtonElement>('button.relay-add-saved-pc', element('li[data-pc-way="address"]')).click(); });
      await openAdd();
      await act(async () => { tab("ssh").click(); });
      await act(async () => { screen.set(true); });
      expect(views()).toEqual(["my-pcs", "add-pc"]);
      expect(panel()).toBe("ssh");
      expect(search().value).toBe("192");
      await act(async () => { screen.set(false); });
      expect(view()).toBe("add-pc");
      expect(panel()).toBe("ssh");
      // nothing was mounted again: the open goes on, never cancelled by the move
      expect(all("[data-opening]").filter(shown).map(textOf)).toEqual(["Opening 192.168.0.5:7317…Cancel"]);
      expect(called).not.toContain("HerdrShell.cancelOpen");
      await browser.render(null);
      expect(called.filter((call) => call === "HerdrShell.cancelOpen")).toHaveLength(1);
    });

    it("goes back from My PCs to the relay PC the app keeps open while the person chooses, signed out with nothing saved in this browser", async () => {
      const scope = `https://app.ovis.sh/s/${ids.home}/`;
      const called = app([{ name: "HerdrShell", methods: ["getState", "open", "backToCurrent"] }], method => method === "getState" ? { saved: [scope], names: {}, choosing: true, current: scope } : {});
      await mount(signedOutPage());
      expect(view()).toBe("my-pcs");
      const backs = all<HTMLButtonElement>('button[aria-label="Back to this PC"]').filter(shown);
      expect(backs).toHaveLength(1);
      await act(async () => { backs[0]!.click(); });
      expect(called).toContain("HerdrShell.backToCurrent");
    });

    it("marks only the scope the app keeps open on a self-hosted relay's origin, and names it on Back", async () => {
      const desk = `https://relay.example/s/${"e".repeat(32)}/`, laptop = `https://relay.example/s/${"f".repeat(32)}/`;
      app([{ name: "HerdrShell", methods: ["getState", "open", "backToCurrent"] }], method => method === "getState" ? { saved: [desk, laptop], names: { [desk]: "Desk", [laptop]: "Laptop" }, choosing: true, current: laptop } : {});
      await mount(signedIn(four()));
      expect(rowTexts().filter(([, text]) => text.includes("In use now")).map(([, text]) => text.split("Address")[0])).toEqual(["Laptop"]);
      expect(all<HTMLButtonElement>('button[aria-label="Back to Laptop"]').filter(shown)).toHaveLength(1);
    });

    it("says a failed sign-in once on a wide screen, beside the sign-in it can try again", async () => {
      wide();
      await mount({ ...props({ kind: "list", devices: [device(ids.desk, "p620", AP)], account: { kind: "signed-out", error: "The sign-in did not finish." } }), scoped: false, onSignIn: none });
      const alerts = all('[role="alert"]').filter((node) => shown(node) && textOf(node).includes("The sign-in did not finish."));
      expect(alerts).toHaveLength(1);
      expect(all("*", element('[data-view="add-pc"]')).filter((node) => node === alerts[0])).toHaveLength(1);
    });

    const statusShown = () => all("[data-opening]").filter(shown).map(textOf);
    const savedRow = (way: string) => element<HTMLButtonElement>('button.relay-add-saved-pc', element(`li[data-pc-way="${way}"]`));

    it("keeps an open the person started in view when they go on to Add PC: its status follows, and only then does the app open it", async () => {
      const tailscale = Promise.withResolvers<{ on?: boolean }>();
      const called = app([{ name: "HerdrShell", methods: ["getState", "open", "tailscale", "cancelOpen"] }], (method) =>
        method === "getState" ? { saved: ["https://desk.tail1e211e.ts.net"], names: {} } : method === "tailscale" ? tailscale.promise : method === "open" ? new Promise(() => {}) : {});
      await mount(signedIn(four()));
      await act(async () => { savedRow("tailscale").click(); });
      await openAdd();
      expect(statusShown()).toEqual(["Opening desk.tail1e211e.ts.net…Cancel"]);
      await act(async () => { tailscale.resolve({ on: true }); await tailscale.promise; });
      expect(called).toContain("HerdrShell.open https://desk.tail1e211e.ts.net/");
      expect(statusShown()).toEqual(["Opening desk.tail1e211e.ts.net…Cancel"]);
    });

    it("starts no open for a QR read after the control that scanned it is gone", async () => {
      const scanned = Promise.withResolvers<{ ScanResult: string }>();
      const called = app([{ name: "HerdrShell", methods: ["open"] }, { name: "CapacitorBarcodeScanner", methods: ["scanBarcode"] }], (method) => method === "scanBarcode" ? scanned.promise : method === "open" ? new Promise(() => {}) : {});
      await mount(signedOutPage());
      await act(async () => { action("scan-qr").click(); });
      await act(async () => { tab("ssh").click(); });
      await act(async () => { scanned.resolve({ ScanResult: "https://desk.tail1e211e.ts.net" }); await scanned.promise; });
      expect(called.filter((call) => call.startsWith("HerdrShell.open"))).toEqual([]);
      expect(statusShown()).toEqual([]);
    });

    it("keeps an open running when the tab that started it gives way to another, on a wide screen", async () => {
      wide();
      const called = app([{ name: "HerdrShell", methods: ["getState", "open", "cancelOpen"] }], (method) => method === "getState" ? { saved: [], names: {} } : method === "open" ? new Promise(() => {}) : {});
      await mount(signedIn(four()));
      await act(async () => { tab("tailscale").click(); });
      const form = element<HTMLFormElement>("form", element('[data-tab-panel="tailscale"]'));
      await submit(form, "other.tail1e211e.ts.net");
      await act(async () => { tab("ssh").click(); });
      expect(called).not.toContain("HerdrShell.cancelOpen");
      // still in view, beside the list and on the tab now chosen
      expect(statusShown()).toEqual(["Opening other.tail1e211e.ts.net…Cancel", "Opening other.tail1e211e.ts.net…Cancel"]);
    });

    it("ends an open the app never answers once its deadline passes, says why, and takes the next tap", async () => {
      jest.useFakeTimers();
      try {
        const called = app([{ name: "HerdrShell", methods: ["getState", "open"] }], (method) => method === "getState" ? { saved: ["http://192.168.0.5:7317", "http://192.168.0.6:7317"], names: {} } : method === "open" ? new Promise(() => {}) : {});
        await mount(signedOutPage());
        const rows = () => all('li[data-pc-way="address"]').map((node) => element<HTMLButtonElement>('button.relay-add-saved-pc', node));
        await act(async () => { rows()[0]!.click(); });
        expect(statusShown()).toEqual(["Opening 192.168.0.5:7317…"]);
        await act(async () => { rows()[1]!.click(); });
        expect(called.filter((call) => call.startsWith("HerdrShell.open"))).toHaveLength(1);
        await act(async () => { jest.advanceTimersByTime(30_000); });
        expect(statusShown()).toEqual([]);
        expect(all('[role="alert"]').filter(shown).map(textOf).join(" ")).toContain("192.168.0.5:7317 did not answer within 20 seconds.");
        await act(async () => { rows()[1]!.click(); });
        expect(called.filter((call) => call.startsWith("HerdrShell.open"))).toEqual(["HerdrShell.open http://192.168.0.5:7317/", "HerdrShell.open http://192.168.0.6:7317/"]);
      } finally { jest.useRealTimers(); }
    });

    it("asks the app whether Tailscale is on, when it comes back, only from a Tailscale tab that is on screen", async () => {
      const called = app([{ name: "HerdrShell", methods: ["getState", "tailscale"] }], (method) => method === "getState" ? { saved: [], names: {} } : method === "tailscale" ? { on: true } : {});
      Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
      await mount(signedIn(four()));
      await openAdd();
      await act(async () => { tab("tailscale").click(); });
      const asked = () => called.filter((call) => call === "HerdrShell.tailscale").length;
      expect(asked()).toBe(1);
      await act(async () => { back()[0]!.click(); });
      await act(async () => { browser.window.document.dispatchEvent(new browser.window.Event("visibilitychange")); });
      expect(asked()).toBe(1);
      await openAdd();
      // on screen again: asked once, and again when the app comes back
      expect(asked()).toBe(2);
      await act(async () => { browser.window.document.dispatchEvent(new browser.window.Event("visibilitychange")); });
      expect(asked()).toBe(3);
    });

    it("moves the focus to Add PC's title when Add PC opens it, never when the window narrows under it", async () => {
      screen.install();
      screen.set(false);
      const focused: string[] = [];
      trackFocus(focused);
      await mount(signedIn(four()));
      await act(async () => { action("add-pc").click(); });
      expect(focused.filter((each) => each === "h1")).toHaveLength(1);
      await act(async () => { screen.set(true); });
      await act(async () => { screen.set(false); });
      expect(focused.filter((each) => each === "h1")).toHaveLength(1);
    });

    it("keeps a failed sign-in in view on another tab, on a wide screen and on a phone, said once", async () => {
      const failing = { ...props({ kind: "list", devices: [device(ids.desk, "p620", AP)], account: { kind: "signed-out", error: "The sign-in did not finish." } }), scoped: false, onSignIn: none } satisfies RelayShellProps;
      const said = () => all('[role="alert"]').filter((node) => shown(node) && textOf(node).includes("The sign-in did not finish.")).length;
      wide();
      await mount(failing);
      expect(said()).toBe(1);
      await act(async () => { tab("tailscale").click(); });
      expect(said()).toBe(1);
      await browser.render(null);
      screen.set(false);
      await mount(failing);
      expect(said()).toBe(1);
      await openAdd();
      expect(said()).toBe(1);
      await act(async () => { tab("ssh").click(); });
      expect(said()).toBe(1);
    });

    it("showing My PCs asks for checks again after Add PC hid the list", async () => {
      const check = mock(() => {});
      await mount(signedIn(four(), { onCheckPcs: check }));
      expect(check).toHaveBeenCalledTimes(1);
      await openAdd();
      expect(check).toHaveBeenCalledTimes(1);
      await act(async () => back()[0]!.click());
      expect(check).toHaveBeenCalledTimes(2);
    });

    it("My PCs checks only the chosen Off or failed row on Check again", async () => {
      const checked: string[] = [];
      await mount(signedIn(four(), { pcStatus: new Map([[ids.mac, { kind: "offline", reason: "relay" }]]), onCheckPc: (id: string) => checked.push(id) }));
      for (const [id, word] of [[ids.home, "Off"], [ids.mac, "Could not reach this machine"]] as const) {
        const row = element(`.my-pc a[href="/s/${id}/"]`).closest("li")!;
        expect(element(".my-pc-state", row).textContent).toBe(word);
        const retry = one("row Check again", all<HTMLButtonElement>("button", row).filter(button => button.textContent === "Check again"));
        await act(async () => retry.click());
      }
      expect(checked).toEqual([ids.home, ids.mac]);
    });

    it("never says Needs approval, nor On by the account's word alone: an account PC is Seen recently, Off or nothing like any other", async () => {
      await mount(signedIn(four()));
      // Desk PC pulled its mailbox a moment ago; Mac mini never did
      expect(rowTexts()).toEqual([["relay", "Desk PCRelaySeen recently"], ["relay", "MacBookRelay"], ["relay", "Home serverRelayOff"], ["relay", "Mac miniRelay"]]);
      expect(textOf(document.body)).not.toContain("Needs approval");
    });

    it("lists the phone app's own PCs on My PCs after the relay's, each opened at its own address, Forget on a Tailscale or address one, and no list on the tabs", async () => {
      const called = app([{ name: "HerdrShell", methods: ["getState", "open", "forget"] }], method => {
        if (method === "getState") return { saved: ["https://desk.tail1e211e.ts.net", "http://192.168.0.5:7317", "http://127.0.0.1:41234"], names: { "https://desk.tail1e211e.ts.net": "Desk", "http://127.0.0.1:41234": "lab-linux" } };
        return {};
      });
      await mount({ ...props({ kind: "list", devices: [device(ids.mac, "MacBook", AP)], account: { kind: "signed-out", error: null } }), scoped: false, onSignIn: none, onForgetSaved: none });
      expect(view()).toBe("my-pcs");
      // the relay's PC first, then the app's: Tailscale, then the others in the order the app saved them
      expect(rowTexts()).toEqual([["relay", "MacBookRelay"], ["tailscale", "DeskTailscaledesk.tail1e211e.ts.net"], ["address", "192.168.0.5:7317Address"], ["ssh", "lab-linuxSSH127.0.0.1:41234"]]);
      expect(element<HTMLAnchorElement>('a.relay-add-saved-pc').getAttribute("href")).toBe(`/s/${ids.mac}/`);
      const rows = () => all("li[data-pc-way]").filter((node) => node.getAttribute("data-pc-way") !== "relay");
      for (const [index, opens] of ["https://desk.tail1e211e.ts.net/", "http://192.168.0.5:7317/", "http://127.0.0.1:41234/"].entries()) {
        await act(async () => { element("button.relay-add-saved-pc", rows()[index]!).click(); });
        expect(called.filter((call) => call.startsWith("HerdrShell.open")).at(-1)).toBe(`HerdrShell.open ${opens}`);
      }
      await act(async () => { action("account-menu").click(); });
      await act(async () => { element<HTMLButtonElement>('button[data-item="forget-pcs"]').click(); });
      const deskRow = element('li[data-tailnet-pc="https://desk.tail1e211e.ts.net"]');
      await act(async () => { element('button[data-action="forget-pc"]', deskRow).click(); });
      expect(called).toContain("HerdrShell.forget https://desk.tail1e211e.ts.net");
      expect(called.filter((call) => call === "HerdrShell.getState")).toHaveLength(2);
      await act(async () => { action("forget-done").click(); });
      await openAdd();
      for (const way of ["tailscale", "ssh"]) {
        await act(async () => { tab(way).click(); });
        expect(all("[data-pc-way]").filter(shown)).toHaveLength(0);
      }
    });

    it("scans a PC's QR from Add PC's relay tab in the phone app, and keeps the address field under Open Tailscale on the Tailscale tab while Tailscale is off", async () => {
      const assigned: string[] = [];
      (window.location as unknown as { assign: (href: string) => void }).assign = (href) => { assigned.push(href); };
      let tailscaleOn = true;
      const called = app([{ name: "HerdrShell", methods: ["getState", "tailscale", "openTailscale", "open"] }, { name: "CapacitorBarcodeScanner" }], method => {
        if (method === "getState") return { saved: ["https://desk.tail1e211e.ts.net", "http://192.168.0.5:7317", "http://100.101.1.2:7317"], names: { "https://desk.tail1e211e.ts.net": "Desk" } };
        if (method === "tailscale") return { on: tailscaleOn };
        if (method === "scanBarcode") return { ScanResult: `https://app.ovis.sh/s/${ids.mini}/#offer=abc` };
        return {};
      });
      const page = { ...props({ kind: "empty", account: { kind: "signed-in", provider: "google", error: null, pcs: [] } }), scoped: false, onSignIn: none } satisfies RelayShellProps;
      await mount(page);
      expect(rowTexts().map(([way, text]) => [way, text.replace(/Forget$/, "")])).toEqual([["tailscale", "DeskTailscaledesk.tail1e211e.ts.net"], ["tailscale", "100.101.1.2:7317Tailscale"], ["address", "192.168.0.5:7317Address"]]);
      await openAdd();
      // the pairing link control too, beside the QR way: the PC offers both
      expect(all<HTMLButtonElement>('button[data-action="add-link"]')).toHaveLength(1);
      await act(async () => { action("scan-qr").click(); });
      expect(assigned).toEqual([`https://app.ovis.sh/s/${ids.mini}/#offer=abc`]);
      await act(async () => { tab("tailscale").click(); });
      expect(all<HTMLInputElement>("input")).toHaveLength(1);
      expect(all("[data-tailnet-pc]").filter(shown)).toHaveLength(0);
      await browser.render(null);
      tailscaleOn = false;
      await mount(page);
      await openAdd();
      await act(async () => { tab("tailscale").click(); });
      // a home Wi-Fi address opens without Tailscale: its field stays, under the card
      const tailscalePanel = element('[data-tab-panel="tailscale"]');
      const [card, field] = [element("[data-tailscale-off]", tailscalePanel), element("input", tailscalePanel)];
      const order = all("*", tailscalePanel).filter((node) => node === card || node === field);
      expect(order).toEqual([card, field]);
      await act(async () => { button("Open Tailscale").click(); });
      expect(called).toContain("HerdrShell.openTailscale");
    });

    it("opens an account PC's standing QR scanned from the relay tab, and still refuses another app's pairing link", async () => {
      const assigned: string[] = [];
      (window.location as unknown as { assign: (href: string) => void }).assign = (href) => { assigned.push(href); };
      let scanned = "";
      app([{ name: "CapacitorBarcodeScanner" }], method => method === "scanBarcode" ? { ScanResult: scanned } : {});
      await mount(googlePage());
      await openAdd();
      const scan = async (qr: string): Promise<string> => {
        scanned = qr;
        await act(async () => { element<HTMLButtonElement>('button[data-action="scan-qr"]').click(); });
        return all('[role="alert"]').map(textOf).join("");
      };
      expect(await scan(signInLink("https://app.ovis.sh", ids.mini, "github"))).toBe("");
      expect(await scan(signInLink("https://app.ovis.sh", ids.desk, null))).toBe("");
      expect(assigned).toEqual([`https://app.ovis.sh/s/${ids.mini}/#sign-in=github`, `https://app.ovis.sh/s/${ids.desk}/`]);
      expect(await scan(`https://other.example/s/${ids.mini}/#offer=abc`)).toBe("This pairing link is not this app's. Scan the QR code your PC shows.");
      expect(await scan("https://app.ovis.sh/#sign-in=github")).toBe("That is not an http or https address.");
      expect(await scan(`https://app.ovis.sh/s/${ids.mini}/#pcs`)).toBe("That is not an http or https address.");
      // only the PC's own page: none of the files under its scope, no deeper path, no query, no other fragment
      for (const other of [`/s/${ids.mini}/sw.js`, `/s/${ids.mini}/manifest.webmanifest#sign-in=github`, `/s/${ids.mini}/x/`, `/s/${ids.mini}//`, `/s/${ids.mini}/%2F`, `/s/${ids.mini}`,
        `/s/${ids.mini}/?pcs`, `/s/${ids.mini}/?next=1#sign-in=github`, `/s/${ids.mini}/#sign-in=`, `/s/${ids.mini}/#sign-in=unknown`, `/s/${ids.mini}/#sign-in=github&pcs`]) {
        expect(await scan(`https://app.ovis.sh${other}`)).toBe("That is not an http or https address.");
      }
      expect(assigned).toHaveLength(2);
      // what opens is the PC's page built from its scope, not the address as scanned
      expect(await scan(`https://someone@app.ovis.sh/s/${ids.mini}/#sign-in=google`)).toBe("");
      expect(assigned.at(-1)).toBe(`https://app.ovis.sh/s/${ids.mini}/#sign-in=google`);
    });

    it("says a scanned sign-in QR code signs a PC in, and opens nothing, on any account service and offline too", async () => {
      let scanned = "";
      const assigned: string[] = [];
      (window.location as unknown as { assign: (href: string) => void }).assign = (href) => { assigned.push(href); };
      const called = app([{ name: "HerdrShell", methods: ["open"] }, { name: "CapacitorBarcodeScanner", methods: ["scanBarcode"] }], method => method === "scanBarcode" ? { ScanResult: scanned } : {}, "ios");
      // a page with no account service named (a build with accounts off): the link is known by its shape alone
      await mount(googlePage());
      await openAdd();
      for (const [qr, offline] of [["https://account.ovis.sh/link?code=ABCD-EFGH", false], ["https://account-staging.example.workers.dev/link?code=WXYZ-2345", true]] as const) {
        scanned = qr;
        Object.defineProperty(window.navigator, "onLine", { configurable: true, writable: true, value: !offline });
        await act(async () => { element<HTMLButtonElement>('button[data-action="scan-qr"]').click(); });
        expect([qr, all('[role="alert"]').map(textOf)]).toEqual([qr, ["That QR code signs a PC in to an Ovis account, and adds no PC here. To finish that sign-in, scan it with the phone's camera app."]]);
      }
      expect(called).toEqual(["CapacitorBarcodeScanner.scanBarcode", "CapacitorBarcodeScanner.scanBarcode"]);
      expect(assigned).toEqual([]);
    });

    it("hands SSH from the SSH tab's first field to the phone app's own SSH screen, with Add by address under it, and offers no SSH in a browser", async () => {
      const shown = { ...props({ kind: "empty", account: { kind: "signed-in", provider: "google", error: null, pcs: [] } }), scoped: false, onSignIn: none } satisfies RelayShellProps;
      const sshField = () => element<HTMLInputElement>('input[name="address"]');
      const submitSsh = async (typed: string) => {
        const form = element<HTMLFormElement>("form");
        await submit(form, typed);
      };
      await mount(shown);
      await openAdd();
      await act(async () => { tab("ssh").click(); });
      expect(all<HTMLInputElement>("input")).toHaveLength(0);
      expect(button("Add by address").classList.contains("connect-address-link")).toBe(true);
      await browser.render(null);
      const called = app([{ name: "HerdrShell", methods: ["open", "openSshSetup"] }, { name: "OvisSsh", methods: ["add"] }], () => ({}));
      await mount(shown);
      await openAdd();
      await act(async () => { tab("ssh").click(); });
      expect(textOf(element("label"))).toBe("SSH");
      expect(sshField().placeholder).toBe("user@host");
      await submitSsh("pi@192.168.0.20:2222");
      expect(called.filter((call) => call !== "HerdrShell.getState")).toEqual(["HerdrShell.openSshSetup pi@192.168.0.20:2222"]);
      // the hosted page never adds an SSH PC itself: the app's own page does, after the person confirms there
      expect(called.some((line) => line.startsWith("OvisSsh."))).toBe(false);
    });

    it("opens Add PC itself when asked by its address (/#add), signed out, and goes back to the PC it came from", async () => {
      (window.location as { hash?: string }).hash = "#add";
      const went: string[] = [];
      (window.history as { back: () => void }).back = () => { went.push("back"); };
      sessionStorage.setItem(ADD_PC_FROM_KEY, `/s/${ids.desk}/`);
      const shown = { ...props({ kind: "list", devices: [device(ids.desk, "p620", AP)], account: { kind: "signed-out", error: null } }), scoped: false, onSignIn: none, addEntry: true };
      await mount(shown);
      expect(view()).toBe("add-pc");
      expect(back()).toHaveLength(1);
      await act(async () => { back()[0]!.click(); });
      expect(went).toEqual(["back"]);
    });

    it("opens no list of PCs to pick from on /#add, signed in: Add PC's Back goes back to the PC it was opened from, the mark serving that opening alone", async () => {
      (window.location as { hash?: string }).hash = "#add";
      const went: string[] = [];
      (window.history as { back: () => void }).back = () => { went.push("back"); };
      sessionStorage.setItem(ADD_PC_FROM_KEY, `/s/${ids.home}/`);
      await mount({ ...signedIn(four()), addEntry: true });
      expect(view()).toBe("add-pc");
      expect(sessionStorage.getItem(ADD_PC_FROM_KEY)).toBeNull();
      await act(async () => { back()[0]!.click(); });
      expect(went).toEqual(["back"]);
      // the front page it leaves for is My PCs, with no Back and no mark
      expect(back()).toHaveLength(0);
      expect(title()).toBe("Your PCs");
    });

    const forgets = () => all<HTMLButtonElement>('button[data-action="forget-pc"]').filter(shown);
    const openers = () => all(':is(a, button).relay-add-saved-pc').filter(shown);
    const forgetPcs = async () => {
      await act(async () => { action("account-menu").click(); });
      await act(async () => { element<HTMLButtonElement>('button[data-item="forget-pcs"]').click(); });
    };

    it("carries no Forget on a row; the menu's Forget PCs, signed out too, puts Forget in place of each forgettable row's chevron, opens no row, and Done ends it", async () => {
      const called = app([{ name: "HerdrShell", methods: ["getState", "open", "forget"] }], (method) =>
        method === "getState" ? { saved: ["https://desk.tail1e211e.ts.net", "http://192.168.0.5:7317", "http://127.0.0.1:41234"], names: { "https://desk.tail1e211e.ts.net": "Desk", "http://127.0.0.1:41234": "lab-linux" } } : {});
      const forgot: string[] = [];
      await mount({ ...props({ kind: "list", devices: [device(ids.mac, "MacBook", AP)], account: { kind: "signed-out", error: null } }), scoped: false, onSignIn: none, onForgetSaved: (serverId) => { forgot.push(serverId); } });
      // nothing to forget by mistake on a row, whose name has the row to itself
      expect(all<HTMLButtonElement>("button").filter((node) => textOf(node) === "Forget" && shown(node))).toHaveLength(0);
      expect(openers()).toHaveLength(4);
      await forgetPcs();
      // the SSH PC goes from the app's own screen, with its keys: no Forget here, as before
      expect(forgets().map((node) => node.getAttribute("aria-label"))).toEqual(["Forget MacBook", "Forget Desk", "Forget 192.168.0.5:7317"]);
      expect(openers()).toHaveLength(0);
      expect(all('.relay-shell-pc-glyph').filter(shown)).toHaveLength(0);
      // what Forget does stays as it was, row by row
      await act(async () => { forgets()[0]!.click(); });
      await act(async () => { forgets()[1]!.click(); });
      expect(forgot).toEqual([ids.mac]);
      expect(called).toContain("HerdrShell.forget https://desk.tail1e211e.ts.net");
      await act(async () => { action("forget-done").click(); });
      expect(forgets()).toHaveLength(0);
      expect(openers()).toHaveLength(4);
      expect(all<HTMLButtonElement>('button[data-action="add-pc"]').filter(shown)).toHaveLength(1);
    });

    it("asks once more, in the row, before it forgets the PC in use, and offers no Forget PCs with nothing to forget", async () => {
      const called = app([{ name: "HerdrShell", methods: ["getState", "open", "forget", "backToCurrent"] }], (method) =>
        method === "getState" ? { saved: ["https://desk.tail1e211e.ts.net", "http://192.168.0.5:7317"], names: { "https://desk.tail1e211e.ts.net": "Desk" }, choosing: true, current: "http://192.168.0.5:7317" } : {});
      await mount(signedOutPage());
      await forgetPcs();
      const inUse = () => forgets().find((node) => node.getAttribute("aria-label") === "Forget 192.168.0.5:7317")!;
      const ask = () => all("[data-forget-ask]").filter(shown);
      await act(async () => { inUse().click(); });
      expect(called.filter((call) => call.startsWith("HerdrShell.forget"))).toEqual([]);
      expect(ask().map(textOf)).toEqual(["This is the PC in use now. Forget it?ForgetCancel"]);
      await act(async () => { one("Cancel", all("button", ask()[0]!).filter((node) => textOf(node) === "Cancel")).click(); });
      expect(ask()).toHaveLength(0);
      expect(called.filter((call) => call.startsWith("HerdrShell.forget"))).toEqual([]);
      await act(async () => { inUse().click(); });
      await act(async () => { one("Forget", all("button", ask()[0]!).filter((node) => textOf(node) === "Forget")).click(); });
      expect(called.filter((call) => call.startsWith("HerdrShell.forget"))).toEqual(["HerdrShell.forget http://192.168.0.5:7317"]);
      await browser.render(null);
      // only an SSH PC saved: nothing this screen forgets, so no menu signed out
      app([{ name: "HerdrShell", methods: ["getState", "open", "forget"] }], (method) => method === "getState" ? { saved: ["http://127.0.0.1:41234"], names: {} } : {});
      await mount(signedOutPage());
      expect(view()).toBe("my-pcs");
      expect(all<HTMLButtonElement>('button[data-action="account-menu"]').filter(shown)).toHaveLength(0);
    });

    it("says, in Forget PCs, in Forget's place, why a row has none: an account PC, an SSH PC", async () => {
      app([{ name: "HerdrShell", methods: ["getState", "open", "forget"] }], (method) =>
        method === "getState" ? { saved: ["https://desk.tail1e211e.ts.net", "http://127.0.0.1:41234"], names: { "http://127.0.0.1:41234": "lab-linux" } } : {});
      const mac = pc(ids.mac, "hasang-uui-MacBookPro", { paired: false, linked: false, last_seen_at: new Date().toISOString(), join: { server_public_key: "k", relay: AP } });
      await mount({ ...props({ kind: "empty", account: { kind: "signed-in", provider: "github", error: null, pcs: [mac] } }), scoped: false, onSignIn: none });
      const reasons = () => all("[data-kept]").filter(shown).map((node) => [node.getAttribute("data-kept"), textOf(node)]);
      expect(reasons()).toEqual([]);
      await forgetPcs();
      expect(forgets().map((node) => node.getAttribute("aria-label"))).toEqual(["Forget desk"]);
      // in Forget's place, in a few words: the row keeps its height
      expect(reasons()).toEqual([["account", "Account PC"], ["ssh", "SSH PC"]]);
      expect(all("[data-kept]").filter(shown).map((node) => node.parentElement?.classList.contains("my-pc"))).toEqual([true, true]);
    });

    it("claims no account PC is on while the account cannot be read", async () => {
      const mac = pc(ids.mac, "hasang-uui-MacBookPro", { paired: false, linked: false, last_seen_at: new Date().toISOString(), join: { server_public_key: "k", relay: AP } });
      const page = (error: string | null) => ({ ...props({ kind: "empty", account: { kind: "signed-in", provider: "github", error, pcs: [mac] } }), scoped: false, onSignIn: none });
      await mount(page(null));
      expect(rowTexts()).toEqual([["relay", "hasang-uui-MacBookProRelaySeen recently"]]);
      await browser.render(null);
      await mount(page("The account service could not be reached. The PCs this device is paired with still work."));
      expect(rowTexts()).toEqual([["relay", "hasang-uui-MacBookProRelay"]]);
    });

    const lines = () => all("[data-way-line]").filter(shown).map((line) => {
      let after = line.nextElementSibling;
      while (after !== null && !after.matches("button, [data-kept], span")) after = after.nextElementSibling;
      const end = after === null ? "" : textOf(after);
      return [line.getAttribute("data-way-line"), textOf(line), end];
    });
    const tail = "https://macbookpro.tail1e211e.ts.net:17317", scope = `https://app.ovis.sh/s/${ids.mac}/`, desk = "https://desk.tail1e211e.ts.net", sshMac = "http://127.0.0.1:47317";

    it("lists a PC saved by the relay and by its Tailscale address as one row, both ways tagged, always opened by the relay whatever loaded last", async () => {
      const called = app([{ name: "HerdrShell", methods: ["getState", "open", "forget", "tailscale"] }], (method) =>
        method === "getState" ? { saved: [tail, scope, desk], names: { [desk]: "hasang-uui-MacBookPro" }, ids: { [tail]: ids.mac } } : method === "tailscale" ? { on: true } : method === "open" ? new Promise(() => {}) : {});
      await mount({ ...props({ kind: "list", devices: [device(ids.mac, "hasang-uui-MacBookPro", AP)], account: { kind: "signed-out", error: null } }), scoped: false, onSignIn: none, onForgetSaved: none });
      // the Mac once, by the relay's name, with no address (it opens by the relay); a PC saved with no ID stays its own
      // row, whatever its name
      expect(rowTexts()).toEqual([["relay", "hasang-uui-MacBookProRelay · Tailscale"], ["tailscale", "hasang-uui-MacBookProTailscaledesk.tail1e211e.ts.net"]]);
      // its Tailscale page loaded last in the app, and still the row is the relay's page
      expect(openers()[0]!.localName).toBe("a");
      expect(openers()[0]!.getAttribute("href")).toBe(`/s/${ids.mac}/`);
      expect(called.filter((call) => call.startsWith("HerdrShell.open "))).toEqual([]);
    });

    it("never lets an address that claims a relay PC's ID name it or give it a state", async () => {
      app([{ name: "HerdrShell", methods: ["getState", "open", "forget", "backToCurrent"] }], (method) =>
        method === "getState" ? { saved: [tail], names: { [tail]: "not-the-mac" }, ids: { [tail]: ids.mac }, choosing: true, current: tail } : {});
      const unnamed = { ...device(ids.mac, "x", AP), name: undefined } as unknown as ReturnType<typeof device>;
      await mount({ ...props({ kind: "list", devices: [unnamed], account: { kind: "signed-out", error: null } }), scoped: false, onSignIn: none, onForgetSaved: none });
      // the Tailscale page the app keeps open is that address's, not the relay PC's: no In use now on it, and no name
      expect(rowTexts()).toEqual([["relay", "Unnamed PCRelay · Tailscale"]]);
      expect(openers()[0]!.getAttribute("href")).toBe(`/s/${ids.mac}/`);
    });

    it("lists the ways of a row of several one to a line in Forget PCs, each forgotten on its own, or why not", async () => {
      // relay pairing + Tailscale address
      let called = app([{ name: "HerdrShell", methods: ["getState", "open", "forget"] }], (method) =>
        method === "getState" ? { saved: [tail], names: {}, ids: { [tail]: ids.mac } } : {});
      const forgot: string[] = [];
      await mount({ ...props({ kind: "list", devices: [device(ids.mac, "hasang-uui-MacBookPro", AP)], account: { kind: "signed-out", error: null } }), scoped: false, onSignIn: none, onForgetSaved: (serverId) => { forgot.push(serverId); } });
      await forgetPcs();
      expect(lines()).toEqual([["relay", "Relay", "Forget"], ["tailscale", "Tailscalemacbookpro.tail1e211e.ts.net:17317", "Forget"]]);
      expect(forgets().map((node) => node.getAttribute("aria-label"))).toEqual(["Forget hasang-uui-MacBookPro · Relay", "Forget hasang-uui-MacBookPro · Tailscale"]);
      await act(async () => { forgets()[1]!.click(); });
      expect(called.filter((call) => call.startsWith("HerdrShell.forget"))).toEqual([`HerdrShell.forget ${tail}`]);
      expect(forgot).toEqual([]);
      await act(async () => { forgets()[0]!.click(); });
      expect(forgot).toEqual([ids.mac]);
      await browser.render(null);

      // relay pairing + SSH: the SSH way goes from the app's own screen, with its keys
      called = app([{ name: "HerdrShell", methods: ["getState", "open", "forget"] }], (method) =>
        method === "getState" ? { saved: [sshMac], names: {}, ids: { [sshMac]: ids.mac } } : {});
      await mount({ ...props({ kind: "list", devices: [device(ids.mac, "hasang-uui-MacBookPro", AP)], account: { kind: "signed-out", error: null } }), scoped: false, onSignIn: none, onForgetSaved: none });
      await forgetPcs();
      expect(lines()).toEqual([["relay", "Relay", "Forget"], ["ssh", "SSH127.0.0.1:47317", "SSH PC"]]);
      await browser.render(null);

      // an account PC + Tailscale address: the account's way says so, the address is forgotten on its own
      called = app([{ name: "HerdrShell", methods: ["getState", "open", "forget"] }], (method) =>
        method === "getState" ? { saved: [tail], names: {}, ids: { [tail]: ids.mac } } : {});
      const mac = pc(ids.mac, "hasang-uui-MacBookPro", { paired: false, linked: false, last_seen_at: new Date().toISOString(), join: { server_public_key: "k", relay: AP } });
      await mount({ ...props({ kind: "empty", account: { kind: "signed-in", provider: "github", error: null, pcs: [mac] } }), scoped: false, onSignIn: none });
      await forgetPcs();
      expect(lines()).toEqual([["relay", "Relay", "Account PC"], ["tailscale", "Tailscalemacbookpro.tail1e211e.ts.net:17317", "Forget"]]);
      await act(async () => { forgets()[0]!.click(); });
      expect(called.filter((call) => call.startsWith("HerdrShell.forget"))).toEqual([`HerdrShell.forget ${tail}`]);
    });

    it("forgets one of two address ways of one ID at a time, each from its own line, the other staying", async () => {
      const lan = "http://192.168.0.5:7317";
      const called = app([{ name: "HerdrShell", methods: ["getState", "open", "forget"] }], (method) =>
        method === "getState" ? { saved: [tail, lan], names: {}, ids: { [tail]: ids.mac, [lan]: ids.mac } } : {});
      await mount(signedOutPage());
      await forgetPcs();
      expect(lines()).toEqual([["tailscale", "Tailscalemacbookpro.tail1e211e.ts.net:17317", "Forget"], ["address", "Address192.168.0.5:7317", "Forget"]]);
      await act(async () => { forgets()[1]!.click(); });
      // no question for one way of a PC not in use, and only that way goes
      expect(all("[data-forget-ask]").filter(shown)).toHaveLength(0);
      expect(called.filter((call) => call.startsWith("HerdrShell.forget"))).toEqual([`HerdrShell.forget ${lan}`]);
    });

    it("asks once more before it forgets the relay way of the PC in use, and only that way", async () => {
      const called = app([{ name: "HerdrShell", methods: ["getState", "open", "forget", "backToCurrent"] }], (method) =>
        method === "getState" ? { saved: [tail, scope], names: {}, ids: { [tail]: ids.mac }, choosing: true, current: scope } : {});
      const forgot: string[] = [];
      await mount({ ...props({ kind: "list", devices: [device(ids.mac, "hasang-uui-MacBookPro", AP)], account: { kind: "signed-out", error: null } }), scoped: false, onSignIn: none, onForgetSaved: (serverId) => { forgot.push(serverId); } });
      await forgetPcs();
      const ask = () => all("[data-forget-ask]").filter(shown);
      await act(async () => { forgets()[0]!.click(); });
      expect(ask().map(textOf)).toEqual(["This is the PC in use now. Forget it?ForgetCancel"]);
      expect(forgot).toEqual([]);
      await act(async () => { one("Forget", all("button", ask()[0]!).filter((node) => textOf(node) === "Forget")).click(); });
      expect(forgot).toEqual([ids.mac]);
      expect(called.filter((call) => call.startsWith("HerdrShell.forget"))).toEqual([]);
    });

    it("offers a row's other saved way by name when its open fails: a row of saved ways, and a relay PC's own page", async () => {
      const lan = "http://192.168.0.5:7317";
      const called = app([{ name: "HerdrShell", methods: ["getState", "open"] }], (method, options) =>
        method === "getState" ? { saved: [tail, lan], names: {}, ids: { [tail]: ids.mac, [lan]: ids.mac } }
          : method === "open" && options.url === `${tail}/` ? Promise.reject(Object.assign(new Error("unknown-host"), { code: "unknown-host" })) : method === "open" ? new Promise(() => {}) : {});
      await mount(signedOutPage());
      expect(rowTexts()).toEqual([["tailscale", "macbookproTailscale · Addressmacbookpro.tail1e211e.ts.net:17317"]]);
      await act(async () => { openers()[0]!.click(); });
      await act(async () => { await Promise.resolve(); });
      const offer = () => all<HTMLButtonElement>('button[data-action="open-other-way"]').filter(shown);
      // it names the host it opens, whole: the person sees what answers, not only that it is "the PC at its address"
      expect(offer().map((node) => [node.getAttribute("aria-label"), textOf(node)])).toEqual([["Open 192.168.0.5:7317 (Address)", "AddressOpen 192.168.0.5:7317"]]);
      await act(async () => { offer()[0]!.click(); });
      expect(called.filter((call) => call.startsWith("HerdrShell.open "))).toEqual([`HerdrShell.open ${tail}/`, `HerdrShell.open ${lan}/`]);
      await browser.render(null);

      // the relay PC's own page, whose open over the relay failed: the Tailscale address the app saved it by
      const again = app([{ name: "HerdrShell", methods: ["getState", "open"] }], (method) =>
        method === "getState" ? { saved: [tail], names: {}, ids: { [tail]: ids.mac } } : method === "open" ? new Promise(() => {}) : {});
      await mount({ ...props({ kind: "failed", failure: "pc-offline", name: "hasang-uui-MacBookPro", detail: null, server_id: ids.mac }) });
      await act(async () => { await Promise.resolve(); });
      expect(offer().map((node) => [node.getAttribute("aria-label"), textOf(node)])).toEqual([["Open macbookpro.tail1e211e.ts.net:17317 (Tailscale)", "TailscaleOpen macbookpro.tail1e211e.ts.net:17317"]]);
      await act(async () => { offer()[0]!.click(); });
      expect(again.filter((call) => call.startsWith("HerdrShell.open "))).toEqual([`HerdrShell.open ${tail}/`]);
      await browser.render(null);
      // a key that is not the PC's offers no other way
      app([{ name: "HerdrShell", methods: ["getState", "open"] }], (method) => method === "getState" ? { saved: [tail], names: {}, ids: { [tail]: ids.mac } } : {});
      await mount({ ...props({ kind: "failed", failure: "identity-changed", name: "hasang-uui-MacBookPro", detail: null, server_id: ids.mac }) });
      expect(offer()).toHaveLength(0);
    });

    it("tries the saved Tailscale address after a relay or address failure even when Android sees no Tailscale interface", async () => {
      const lan = "http://192.168.0.5:7317";
      const offer = () => all<HTMLButtonElement>('button[data-action="open-other-way"]').filter(shown);
      const card = () => all("[data-tailscale-off]").filter(shown);
      const settle = async () => { for (let turn = 0; turn < 4; turn += 1) await act(async () => { await Promise.resolve(); }); };
      // the relay PC's own page, whose open over the relay failed, offers the Tailscale address the app saved it by
      const opens: Record<string, unknown>[] = [];
      const called = app([{ name: "HerdrShell", methods: ["getState", "open", "tailscale", "openTailscale"] }], (method, options) => {
        if (method === "getState") return { saved: [tail], names: {}, ids: { [tail]: ids.mac } };
        if (method === "tailscale") return { on: false };
        if (method === "open") opens.push(options);
        return {};
      });
      await mount({ ...props({ kind: "failed", failure: "relay-unreachable", name: "hasang-uui-MacBookPro", detail: null, server_id: ids.mac }) });
      await settle();
      expect(card()).toHaveLength(0);
      await act(async () => { offer()[0]!.click(); });
      await settle();
      expect(opens).toEqual([{ url: `${tail}/`, check: true }]);
      expect(card()).toHaveLength(0);
      expect(called).not.toContain("HerdrShell.openTailscale");
      await browser.render(null);

      // My PCs: a row of two saved ways opens by the one that loaded last, then offers the Tailscale way
      const again = app([{ name: "HerdrShell", methods: ["getState", "open", "tailscale", "openTailscale"] }], (method, options) =>
        method === "getState" ? { saved: [lan, tail], names: {}, ids: { [tail]: ids.mac, [lan]: ids.mac } } : method === "tailscale" ? { on: false }
          : method === "open" && options.url === `${lan}/` ? Promise.reject(Object.assign(new Error("unknown-host"), { code: "unknown-host" })) : method === "open" ? new Promise(() => {}) : {});
      await mount(signedOutPage());
      await act(async () => { openers()[0]!.click(); });
      await settle();
      expect(offer().map((node) => node.getAttribute("aria-label"))).toEqual(["Open macbookpro.tail1e211e.ts.net:17317 (Tailscale)"]);
      await act(async () => { offer()[0]!.click(); });
      await settle();
      expect(again.filter((call) => call.startsWith("HerdrShell.open "))).toEqual([`HerdrShell.open ${lan}/`, `HerdrShell.open ${tail}/`]);
      expect(card()).toHaveLength(0);
    });

    const moreWays = () => all<HTMLButtonElement>('button[data-action="more-ways"]').filter(shown);
    const wayButtons = () => all<HTMLButtonElement>('button[data-action="open-other-way"]').filter(shown);
    const wayLines = () => wayButtons().map((node) => [node.getAttribute("aria-label"), textOf(node)]);

    for (const screenWide of [false, true]) {
      it(`lists a row's other saved ways behind its More ways, closed at first, each line its tag and whole host opening that way; the row still opens by the relay (${screenWide ? "wide" : "phone"})`, async () => {
        if (screenWide) wide();
        const lan = "http://192.168.0.5:7317";
        const called = app([{ name: "HerdrShell", methods: ["getState", "open", "forget", "tailscale"] }], (method) =>
          method === "getState" ? { saved: [tail, lan, desk], names: {}, ids: { [tail]: ids.mac, [lan]: ids.mac } } : method === "tailscale" ? { on: true } : method === "open" ? new Promise(() => {}) : {});
        await mount({ ...props({ kind: "list", devices: [device(ids.mac, "hasang-uui-MacBookPro", AP), device(ids.desk, "Desk PC", AP)], account: { kind: "signed-out", error: null } }), scoped: false, onSignIn: none, onForgetSaved: none });
        const rows = rowTexts();
        expect(rows).toEqual([["relay", "hasang-uui-MacBookProRelay · Tailscale · Address"], ["relay", "Desk PCRelay"], ["tailscale", "deskTailscaledesk.tail1e211e.ts.net"]]);
        // one disclosure, on the row of several ways alone, closed, named for its PC
        expect(moreWays().map((node) => [node.getAttribute("aria-label"), node.getAttribute("aria-expanded")])).toEqual([["More ways to open hasang-uui-MacBookPro", "false"]]);
        expect(wayLines()).toEqual([]);
        // what it controls is there while closed too, hidden
        const controlled = () => all("[id]").filter((node) => node.id === moreWays()[0]!.getAttribute("aria-controls")).map((node) => node.hidden);
        expect(controlled()).toEqual([true]);
        // the row's own tap is still the relay's page
        expect(openers()[0]!.localName).toBe("a");
        expect(openers()[0]!.getAttribute("href")).toBe(`/s/${ids.mac}/`);
        await act(async () => { moreWays()[0]!.click(); });
        expect(moreWays()[0]!.getAttribute("aria-expanded")).toBe("true");
        expect(controlled()).toEqual([false]);
        // each other way, one to a line: its tag and the host it opens, whole, in its accessible name too
        expect(wayLines()).toEqual([
          ["Open macbookpro.tail1e211e.ts.net:17317 (Tailscale)", "TailscaleOpen macbookpro.tail1e211e.ts.net:17317"],
          ["Open 192.168.0.5:7317 (Address)", "AddressOpen 192.168.0.5:7317"],
        ]);
        // opening the list opens nothing; the relay row keeps its name, its way tags and where it leads
        expect(called.filter((call) => call.startsWith("HerdrShell.open "))).toEqual([]);
        expect(openers()[0]!.getAttribute("href")).toBe(`/s/${ids.mac}/`);
        await act(async () => { wayButtons()[1]!.click(); });
        expect(called.filter((call) => call.startsWith("HerdrShell.open "))).toEqual([`HerdrShell.open ${lan}/`]);
        // closed again, the rows read as they did
        await act(async () => { moreWays()[0]!.click(); });
        expect(wayLines()).toEqual([]);
        expect(rowTexts()).toEqual(rows);
      });
    }

    it("lists, on a row of saved ways alone, the ways other than the one its tap opens", async () => {
      const lan = "http://192.168.0.5:7317";
      // the address way loaded last: the row's tap opens it, so More ways lists the Tailscale one alone
      const called = app([{ name: "HerdrShell", methods: ["getState", "open", "forget", "tailscale"] }], (method) =>
        method === "getState" ? { saved: [lan, tail], names: {}, ids: { [tail]: ids.mac, [lan]: ids.mac } } : method === "tailscale" ? { on: true } : method === "open" ? new Promise(() => {}) : {});
      await mount(signedOutPage());
      await act(async () => { moreWays()[0]!.click(); });
      expect(wayLines()).toEqual([["Open macbookpro.tail1e211e.ts.net:17317 (Tailscale)", "TailscaleOpen macbookpro.tail1e211e.ts.net:17317"]]);
      await act(async () => { wayButtons()[0]!.click(); });
      for (let turn = 0; turn < 4; turn += 1) await act(async () => { await Promise.resolve(); });
      expect(called.filter((call) => call.startsWith("HerdrShell.open "))).toEqual([`HerdrShell.open ${tail}/`]);
    });

    it("shows, on a row of saved ways alone, the way the app keeps open, whose row goes back to it, and lists the others under More ways", async () => {
      const lan = "http://192.168.0.5:7317";
      // the address loaded last, but the app keeps the Tailscale way open while the person chooses another
      const called = app([{ name: "HerdrShell", methods: ["getState", "open", "forget", "tailscale", "backToCurrent"] }], (method) =>
        method === "getState" ? { saved: [lan, tail], names: {}, ids: { [tail]: ids.mac, [lan]: ids.mac }, choosing: true, current: tail } : method === "tailscale" ? { on: true } : method === "open" ? new Promise(() => {}) : {});
      await mount(signedOutPage());
      expect(rowTexts()).toEqual([["tailscale", "macbookproTailscale · Addressmacbookpro.tail1e211e.ts.net:17317In use now"]]);
      await act(async () => { moreWays()[0]!.click(); });
      expect(wayLines()).toEqual([["Open 192.168.0.5:7317 (Address)", "AddressOpen 192.168.0.5:7317"]]);
      await act(async () => { openers()[0]!.click(); });
      expect(called).toContain("HerdrShell.backToCurrent");
      expect(called.filter((call) => call.startsWith("HerdrShell.open "))).toEqual([]);
    });

    it("offers Open Tailscale only after the saved address in More ways fails to answer", async () => {
      const opening = Promise.withResolvers<void>();
      const called = app([{ name: "HerdrShell", methods: ["getState", "open", "forget", "tailscale", "openTailscale"] }], (method) =>
        method === "getState" ? { saved: [tail], names: {}, ids: { [tail]: ids.mac } } : method === "tailscale" ? { on: false } : method === "open" ? opening.promise : {});
      await mount({ ...props({ kind: "list", devices: [device(ids.mac, "hasang-uui-MacBookPro", AP)], account: { kind: "signed-out", error: null } }), scoped: false, onSignIn: none, onForgetSaved: none });
      const card = () => all("[data-tailscale-off]").filter(shown);
      await act(async () => { moreWays()[0]!.click(); });
      await act(async () => { wayButtons()[0]!.click(); });
      for (let turn = 0; turn < 4; turn += 1) await act(async () => { await Promise.resolve(); });
      expect(called.filter((call) => call.startsWith("HerdrShell.open "))).toEqual([`HerdrShell.open ${tail}/`]);
      expect(card()).toHaveLength(0);
      await act(async () => { opening.reject(Object.assign(new Error("unknown-host"), { code: "unknown-host" })); });
      expect(textOf(one("Tailscale hint", card()))).toContain("macbookpro.tail1e211e.ts.net was not found");
      await act(async () => { button("Open Tailscale").click(); });
      expect(called).toContain("HerdrShell.openTailscale");
    });

    it("ends every open with Tailscale off in a reason and Open Tailscale: a refusal, no way there, and no answer at all", async () => {
      jest.useFakeTimers();
      try {
        const saved = "http://100.101.1.2:7317";
        for (const [code, reason] of [["refused", "100.101.1.2:7317 refused the connection"], ["no-answer", "This phone has no way to 100.101.1.2:7317 right now"], ["timeout", "100.101.1.2:7317 did not answer within 20 seconds."], [null, "100.101.1.2:7317 did not answer within 20 seconds."]] as const) {
          const called = app([{ name: "HerdrShell", methods: ["getState", "open", "cancelOpen", "tailscale", "openTailscale"] }], (method) => {
            if (method === "getState") return { saved: [saved], names: {} };
            if (method === "tailscale") return { on: false };
            if (method === "open") return code === null ? new Promise(() => {}) : Promise.reject(Object.assign(new Error(code), { code }));
            return {};
          });
          await mount(signedOutPage());
          await act(async () => { openers()[0]!.click(); });
          for (let turn = 0; turn < 4; turn += 1) await act(async () => { await Promise.resolve(); });
          if (code === null) {
            expect(statusShown()).toEqual(["Opening 100.101.1.2:7317…Cancel"]);
            await act(async () => { jest.advanceTimersByTime(30_000); });
            expect(called).toContain("HerdrShell.cancelOpen");
          }
          expect(statusShown()).toEqual([]);
          const card = textOf(one(`${code} card`, all("[data-tailscale-off]").filter(shown)));
          expect(card).toContain(reason);
          expect(card).toContain("Tailscale");
          await act(async () => { button("Open Tailscale").click(); });
          expect(called).toContain("HerdrShell.openTailscale");
          await browser.render(null);
        }
      } finally { jest.useRealTimers(); }
    });

    it("keeps the PC's answer and the other saved way when Android sees no Tailscale interface", async () => {
      const lan = "http://192.168.0.5:7317";
      app([{ name: "HerdrShell", methods: ["getState", "open", "tailscale", "openTailscale"] }], (method) => {
        if (method === "getState") return { saved: [tail, lan], names: {}, ids: { [tail]: ids.mac, [lan]: ids.mac } };
        if (method === "tailscale") return { on: false };
        if (method === "open") throw Object.assign(new Error("HTTP 404"), { code: "not-ovis" });
        return {};
      });
      await mount(signedOutPage());
      await act(async () => { openers()[0]!.click(); });
      expect(all("[data-tailscale-off]")).toHaveLength(0);
      expect(textOf(element('[role="alert"]'))).toContain("HTTP 404");
      expect(wayLines()).toEqual([["Open 192.168.0.5:7317 (Address)", "AddressOpen 192.168.0.5:7317"]]);
    });

    it("offers Forget PCs in the signed-in menu too", async () => {
      await mount({ ...signedIn(four()), onForgetSaved: none });
      await forgetPcs();
      expect(forgets().map((node) => node.getAttribute("aria-label"))).toEqual(["Forget Desk PC", "Forget MacBook", "Forget Home server"]);
    });

    it("goes back to the PC in use when its row is tapped, as Back does, rather than opening that PC again", async () => {
      (window.location as { hash?: string }).hash = "#add";
      const went: string[] = [];
      (window.history as { back: () => void }).back = () => { went.push("back"); };
      sessionStorage.setItem(ADD_PC_FROM_KEY, `/s/${ids.home}/`);
      await mount({ ...signedIn(four()), addEntry: true });
      const inUse = () => element('.relay-add-saved-pc', one("li", all("li").filter((node) => textOf(node).includes("In use now"))));
      expect(inUse().localName).toBe("button");
      await act(async () => { inUse().click(); });
      expect(went).toEqual(["back"]);
      await browser.render(null);
      // the PC the phone app keeps open while the person chooses another: back to it
      (window.location as { hash?: string }).hash = "";
      const called = app([{ name: "HerdrShell", methods: ["getState", "open", "backToCurrent"] }], (method) =>
        method === "getState" ? { saved: ["https://desk.tail1e211e.ts.net"], names: { "https://desk.tail1e211e.ts.net": "Desk" }, choosing: true, current: "https://desk.tail1e211e.ts.net" } : {});
      await mount(signedIn(four()));
      await act(async () => { inUse().click(); });
      expect(called).toContain("HerdrShell.backToCurrent");
      expect(called.filter((call) => call.startsWith("HerdrShell.open"))).toEqual([]);
    });

    it("says over the signed-out relay tab's sign-in what an account gives, and under its ways in that Tailscale and SSH need none", async () => {
      await mount(signedOutPage());
      const relay = textOf(element('[data-tab-panel="relay"]'));
      const at = (words: string) => relay.indexOf(words);
      expect(at("Reach your PCs from anywhere with your Ovis account")).toBeGreaterThanOrEqual(0);
      expect(at("Reach your PCs from anywhere with your Ovis account")).toBeLessThan(at("Continue with GitHub"));
      expect(at("Tailscale and SSH need no sign-in.")).toBeGreaterThan(at("Paste pairing link"));
      await browser.render(null);
      // signed in, neither: there is no sign-in to explain
      await mount(signedIn(four()));
      await openAdd();
      const signedInRelay = textOf(element('[data-tab-panel="relay"]'));
      expect([signedInRelay.includes("Reach your PCs"), signedInRelay.includes("need no sign-in")]).toEqual([false, false]);
    });

  });
});

/** The markup on screen: each part kept mounted but hidden (the pane the layout does not show) left out. */
function shownOf(html: string): string {
  let out = html;
  for (let at = out.search(/<div [^>]*hidden=""/); at !== -1; at = out.search(/<div [^>]*hidden=""/)) {
    let depth = 0, end = at;
    for (const tag of out.slice(at).matchAll(/<div\b|<\/div>/g)) {
      depth += tag[0] === "</div>" ? -1 : 1;
      if (depth === 0) { end = at + tag.index + tag[0].length; break; }
    }
    out = out.slice(0, at) + out.slice(end);
  }
  return out;
}

const groupsOf = (html: string) => [...html.matchAll(/<span class="([^"]*\bkey-id-group\b[^"]*)">([0-9a-f]{4})/g)].map(([, classes, group]) => [group, classes!.split(/\s+/).includes("key-id-differs")]);

describe("a key that is not the PC's", () => {
  it("splits an id into eight groups of four", () => {
    expect(keyIdGroups(EXPECTED)).toEqual(["0123", "4567", "89ab", "cdef", "0123", "4567", "89ab", "cdef"]);
  });

  for (const state of [
    { kind: "forged", name: "Desk", mismatch: { expected: EXPECTED, received: RECEIVED, from: "link" } },
    { kind: "failed", failure: "identity-changed", name: "Desk", detail: null, mismatch: { expected: EXPECTED, received: RECEIVED, from: "saved" } },
  ] as const) {
    it(`shows the PC's id and the other key's, marking the groups that differ (${state.kind})`, () => {
      const html = render(props(state));
      expect(html).toContain('data-relay-state="identity-changed"');
      const [pcGroups, receivedGroups] = [groupsOf(html).slice(0, 8), groupsOf(html).slice(8)];
      expect(pcGroups.every(([, differs]) => differs === false)).toBe(true);
      expect(receivedGroups).toEqual([["0123", false], ["4567", false], ["ffff", true], ["cdef", false], ["0123", false], ["4567", false], ["89ab", false], ["eeee", true]]);
      expect(html.match(/visually-hidden">\s*differs</g)).toHaveLength(2);
    });
  }

  it("never calls an id the PC's: each is labelled by where it came from", () => {
    const forged = render(props({ kind: "forged", name: "Desk", mismatch: { expected: EXPECTED, received: RECEIVED, from: "link" } }));
    expect(forged).not.toContain("This PC&#x27;s ID");
    expect(forged).toContain("ID this link names");
    expect(forged).toContain("ID of the key this link carries");
    // a bad saved key under a genuine link is the saved key's, not the link's
    const changed = render(props({ kind: "failed", failure: "identity-changed", name: "Desk", detail: null, mismatch: { expected: EXPECTED, received: RECEIVED, from: "saved" } }));
    expect(changed).toContain("ID this phone paired with");
    expect(changed).toContain("ID of the key this phone saved");
    expect(changed).not.toContain("this link carries");
  });

  it("says a key that does not parse is not a valid key, and still shows the PC's id", () => {
    const html = render(props({ kind: "forged", name: null, mismatch: { expected: EXPECTED, received: null, from: "link" } }));
    expect(html).toContain("Not a valid key");
    expect(groupsOf(html)).toHaveLength(8);
  });
});

describe("Back from Add a PC opened by its address", () => {
  const history = () => { const calls: string[] = []; return { calls, back: () => { calls.push("back"); }, replaceState: (_state: unknown, _title: string, url?: string | URL | null) => { calls.push(`replace ${String(url)}`); } }; };
  it("goes back to the PC page that opened it, and otherwise stays, dropping #add", () => {
    const opened = history();
    leaveAddEntry(`/s/${"a".repeat(32)}/`, opened);
    expect(opened.calls).toEqual(["back"]);
    const state = { ovisRoute: { visited: true } };
    const linked = { ...history(), state, replaceState(next: unknown, _title: string, url?: string | URL | null) { expect(next).toEqual(state); this.calls.push(`replace ${String(url)}`); } };
    leaveAddEntry(null, linked);
    expect(linked.calls).toEqual(["replace /"]);
  });
});

describe("#16 sweep, folded into My PCs: a signed-in front page with nothing on or nothing yet is My PCs, never a page of its own", () => {
  const id = "a".repeat(32);
  const mac = { server_id: id, name: "Mac", offline: true, outdated: false, last_seen_at: null, added_at: null, listed: true, paired: false, linked: false, join: { server_public_key: "k", relay: "wss://relay.example" } };
  const rows = (html: string) => [...html.matchAll(/<a class="relay-add-saved-pc[^"]*" href="[^"]+">([\s\S]*?)<\/a>/g)].map(([, inner]) => inner!.replace(/<svg[\s\S]*?<\/svg>/g, "").replace(/<[^>]+>/g, " ").trim().replace(/\s+/g, " "));
  const signedIn = (pcs: MyPc[]) => ({ kind: "signed-in" as const, provider: "github" as const, error: null, pcs });
  const plain = (html: string): string | null => /data-approval-wait="([^"]+)"/.exec(html)?.[1] ?? null;
  const front = (state: RelayShellProps["state"], more: Partial<RelayShellProps> = {}) => render({ ...props(state), scoped: false, onSignIn: none, onWaitAgain: none, onFindPc: none, ...more });

  it("2: none of the account's PCs on lists them on My PCs as Off, with Check again (the sign-in's launch once more) over the list", () => {
    let asked = 0;
    const html = front({ kind: "empty", waitPc: true, offPc: "Mac", account: signedIn([mac]) }, { onWaitAgain: () => { asked += 1; } });
    expect(plain(html)).toBeNull();
    expect(html).toContain('data-view="my-pcs"');
    expect(rows(html)).toEqual(["Mac Relay Off"]);
    expect(html).toContain("data-none-online");
    expect(html.indexOf("Check again")).toBeLessThan(html.indexOf("relay-add-saved-pc"));
    expect(html).not.toContain("Sign in with the same account on the PC where Ovis runs");
    expect(asked).toBe(0);
  });

  it("3, 4: the PC this device opened is off (its relay too): My PCs lists it Off, under No PC is online with Check again", () => {
    const desk = { server_id: id, server_public_key: "k", relay: "wss://relay.example", name: "Desk", device_id: "0".repeat(16), label: "Phone" } as unknown as Extract<RelayShellProps["state"], { kind: "list" }>["devices"][number];
    const html = front({ kind: "list", devices: [desk], noneOnline: true, account: signedIn([]) }, { pcStatus: new Map([[id, { kind: "offline", reason: "pc" }]] as const) });
    expect(plain(html)).toBeNull();
    expect(html).toContain('data-view="my-pcs"');
    expect(rows(html)).toEqual(["Desk Relay Off"]);
    expect(html).toContain("No PC is online");
  });

  it("says a device removed from a PC must scan a new QR code on the PC to pair again", () => {
    const paired = render(props({ kind: "failed", failure: "revoked", name: "Mac", detail: null, server_id: id }));
    expect(paired).toContain(">This device was removed from Mac</h1>");
    expect(paired).toContain("To pair again, scan a new QR code on the PC.");
    expect(paired).toMatch(/<button[^>]*>Back<\/button>/);
  });
});
