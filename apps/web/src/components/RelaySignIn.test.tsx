import { afterEach, beforeEach, describe, expect, it, jest, mock, spyOn } from "bun:test";
import { act, useLayoutEffect, type ReactNode } from "react";
import { openPage, type Page } from "../lib/page.fixture.ts";

import { FakeAccountService } from "../../../../packages/mux/account-service-fake.ts";
import type { AccountMoveRequest, AccountMoveStatus, RelayStatus } from "../../../../packages/protocol/protocol.ts";
import { MOVE_STATUS_MS } from "../lib/account/movePc.ts";
import { exportPublicKey, generateKeyPair } from "../../../../packages/mux/relay-e2ee.ts";
import { deriveServerId } from "../../../../packages/crypto/relay-server-proof.ts";
import { indexedAccountStore } from "../../../../packages/account/store.ts";
import { useLinkPageSignIn } from "../lib/account/useLinkPageSignIn.ts";
import { handOverReturn } from "../lib/account/ownWindow.ts";
import { fakeIndexedDB } from "../lib/indexedDB.fake.ts";
import { SettingsProvider } from "../lib/settings.ts";
import type { RelayState } from "../lib/useRelay.ts";
import { RelayTab } from "./ConnectPhoneRelayTab.tsx";

const SERVICE = "https://account.ovis.example";
const ONLINE: RelayStatus = { phase: "online", relay: "wss://relay.ovis.example", app: "https://app.ovis.example", sessions: 0, blocked: null, error: null };
const relay: RelayState = { status: ONLINE, unsupported: false, readFailed: false, pending: false, request: async () => ONLINE, reread: () => {} };

interface FakeTab { opener: unknown; closed: boolean; location: { href: string }; close(): void }

let page: Page;

function openSignInPage(url: string, userAgent: string, advertiseService: boolean): Page {
  const view = openPage(url);
  Object.defineProperty(view.window.navigator, "userAgent", { configurable: true, value: userAgent });
  Object.defineProperty(view.window, "isSecureContext", { configurable: true, value: true });
  if (advertiseService) {
    const meta = view.window.document.createElement("meta");
    meta.name = "ovis-pc-account-service";
    meta.content = SERVICE;
    view.window.document.head.append(meta);
  }
  view.setGlobals({ indexedDB: fakeIndexedDB().factory, Event: view.window.Event });
  return view;
}

afterEach(async () => {
  await page.close();
  mock.restore();
});

const text = (node: { readonly textContent: string | null }): string => node.textContent ?? "";
const buttonNodes = () => [...page.container.querySelectorAll("button")];
const links = () => [...page.container.querySelectorAll("a")];
const alerts = () => page.container.querySelectorAll('[role="alert"]');
const buttons = () => buttonNodes().map((node) => text(node).trim());
const press = async (label: string) => {
  const button = buttonNodes().find((node) => text(node).trim() === label);
  if (!button) throw new Error(`No button says ${label}`);
  await act(async () => button.click());
};

describe("the relay tab's Sign in", () => {
  let fake: FakeAccountService;
  /** what window.open answers: a tab, or null for a blocked popup */
  let popupBlocked: boolean;
  let opened: string[];
  let tab: FakeTab | null;
  let navigated: Promise<string>;
  let approveOnPoll: boolean;
  let userCode: string | null;
  let polls: AbortSignal[];
  let firstPoll: Promise<void>;
  let settings: string[];
  let startGate: Promise<void>;
  let failStart: boolean;
  let linkPageAvailable: boolean;
  /** the port the PC reports for its own window, null for any other window */
  let ownPort: number | null;
  /** the account this PC says it is in (/api/account/status), null for none */
  let pcAccountId: string | null;

  beforeEach(() => {
    pcAccountId = null;
    fake = new FakeAccountService();
    fake.offerLinkPage(["github", "google"]);
    popupBlocked = false;
    opened = [];
    tab = null;
    approveOnPoll = false;
    userCode = null;
    polls = [];
    settings = [];
    startGate = Promise.resolve();
    failStart = false;
    linkPageAvailable = true;
    ownPort = null;
    const sent = Promise.withResolvers<string>();
    navigated = sent.promise;
    const polled = Promise.withResolvers<void>();
    firstPoll = polled.promise;
    page = openSignInPage("https://workstation.example.ts.net/", "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130.0 Safari/537.36", true);
    Object.defineProperty(page.window, "open", { configurable: true, value: (url: string) => {
      opened.push(url);
      if (popupBlocked) return null;
      let href = url;
      tab = {
        opener: "ovis", closed: false, close() { this.closed = true; },
        location: { get href() { return href; }, set href(next: string) { href = next; sent.resolve(next); } },
      };
      return tab;
    } });
    const fetch = async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).startsWith("/api/account/status")) return Response.json({ account: pcAccountId, unlinked: [] });
      if (String(input).startsWith("/api/health")) return Response.json({ ok: true, auth: { required: false, authenticated: true }, bridge_protocol: 1, ...(ownPort === null ? {} : { own_window: { port: ownPort } }) });
      const url = new URL(String(input instanceof Request ? input.url : input));
      if (url.origin !== SERVICE) return Response.json({ error: { code: "not_found", message: "no" } }, { status: 404 });
      if (url.pathname === "/v1/signin/ovis/device" && !linkPageAvailable) return Response.json({ error: { code: "not_found", message: "no link page" } }, { status: 404 });
      if (url.pathname.startsWith("/v1/signin/")) {
        await startGate;
        if (failStart) return Response.json({ error: { code: "invalid_request", message: "refused" } }, { status: 400 });
      }
      if (url.pathname === "/v1/token") {
        if (init?.signal) polls.push(init.signal);
        if (approveOnPoll && userCode !== null) fake.approveOnLinkPage(userCode, "acct_one", "github");
        polled.resolve();
      }
      const answer = await fake.fetch(input, init);
      if (!url.pathname.startsWith("/v1/signin/") || !answer.ok) return answer;
      const started = await answer.json() as Record<string, unknown>;
      userCode = String(started["user_code"]);
      return Response.json({ ...started, interval: 0.001 });
    };
    spyOn(globalThis, "fetch").mockImplementation(Object.assign(fetch, { preconnect: globalThis.fetch.preconnect }));
  });

  const mount = async (onSignedIn: (home: boolean) => void = () => undefined) => {
    const account = { service: SERVICE, onOpen: () => { settings.push("account"); }, onSignedIn };
    await page.render(<SettingsProvider><RelayTab relay={relay} closesGate={false} signedIn={false} joinBySignIn={false} account={account} phone={false} /></SettingsProvider>);
  };
  const signIn = async () => {
    const found = buttonNodes().filter((node) => text(node).trim() === "Sign in to Ovis");
    expect(found).toHaveLength(1);
    await act(async () => { found[0]!.click(); });
  };

  it.each(["starting", "waiting", "cancel", "failure"])("keeps keyboard focus usable after %s", async (phase) => {
    const gate = Promise.withResolvers<void>();
    startGate = gate.promise;
    failStart = phase === "failure";
    await mount();
    await signIn();
    if (phase === "starting") {
      const starting = page.one<HTMLButtonElement>('button[class="btn btn-primary connect-signin-button"]');
      expect(starting.disabled).not.toBe(true);
      expect(starting.getAttribute("aria-disabled")).toBe("true");
      await act(async () => { starting.click(); });
      expect(opened).toEqual(["about:blank"]);
    }
    await act(async () => { gate.resolve(); });
    if (phase === "starting") return;
    if (phase === "failure") {
      expect(page.one('[role="alert"]')).toBeDefined();
      expect(page.window.document.activeElement?.textContent).toBe("Sign in to Ovis");
      expect(tab?.closed).toBe(true);
      return;
    }
    await act(async () => { await firstPoll; });
    if (phase === "cancel") {
      await act(async () => { buttonNodes().find((node) => text(node) === "Cancel")?.click(); });
    }
    expect(page.window.document.activeElement?.textContent).toBe(phase === "waiting" ? "Open the sign-in page" : "Sign in to Ovis");
  });

  it.each([
    ["starting", "cancel"], ["starting", "restart"], ["starting", "unmount"],
    ["waiting", "cancel"], ["waiting", "restart"], ["waiting", "unmount"],
  ] as const)("cleans up a %s attempt on %s, closing only an unsent tab", async (phase, action) => {
    let actions: ReturnType<typeof useLinkPageSignIn> | undefined;
    const gate = Promise.withResolvers<void>();
    if (phase === "starting") startGate = gate.promise;
    function SignInHarness() { actions = useLinkPageSignIn(SERVICE, () => undefined); return null; }
    await page.render(<SignInHarness />);
    await act(async () => { actions?.start(); });
    if (phase === "waiting") await act(async () => { await firstPoll; });
    const abandoned = tab;
    if (action === "unmount") await page.render(null);
    else await act(async () => {
      switch (action) {
        case "cancel": actions?.cancel(); break;
        case "restart": actions?.start(); break;
        default: action satisfies never;
      }
    });
    expect(abandoned?.closed).toBe(phase === "starting");
    if (phase === "waiting") expect(polls[0]?.aborted).toBe(true);
    await act(async () => { actions?.cancel(); gate.resolve(); });
    if (phase === "starting") expect(abandoned?.location.href).toBe("about:blank");
  });

  it("announces completion in the same polite region after the account replaces the sign-in", async () => {
    approveOnPoll = true;
    const finished = Promise.withResolvers<void>();
    await mount(() => finished.resolve());
    const before = [...page.container.querySelectorAll('[aria-live="polite"]')];
    await signIn();
    await act(async () => { await finished.promise; });
    const account = { service: SERVICE, onOpen() {}, onSignedIn() {} };
    await page.render(<SettingsProvider><RelayTab relay={relay} closesGate={false} signedIn joinBySignIn={false} account={account} phone={false} /></SettingsProvider>);
    const after = [...page.container.querySelectorAll('[aria-live="polite"]')];
    expect(after.map(text)).toContain("Signed in with GitHub");
    expect(after[0]).toBe(before[0]);
  });

  // the owner's sign-out and sign-in on a PC already in the account: nothing is left to add, so the sheet closes (closedBySignIn)
  for (const [name, pcIn, home] of [["already in that account", "acct_one", true], ["in another account", "acct_two", false], ["in no account", null, false]] as const) {
    it(`a sign-in on a PC ${name} ${home ? "says nothing is left to add" : "stays on the tab"}`, async () => {
      pcAccountId = pcIn;
      approveOnPoll = true;
      const finished = Promise.withResolvers<boolean>();
      await mount((goesHome) => finished.resolve(goesHome));
      await signIn();
      expect(await finished.promise).toBe(home);
    });
  }

  it("a sign-in on a PC already in that account with its relay off stays on the tab, with the relay's switch", async () => {
    pcAccountId = "acct_one";
    approveOnPoll = true;
    const off: RelayState = { ...relay, status: { ...ONLINE, phase: "off" } };
    const finished = Promise.withResolvers<boolean>();
    const account = { service: SERVICE, onOpen() {}, onSignedIn: (home: boolean) => finished.resolve(home) };
    const tab = (signedIn: boolean) => <SettingsProvider><RelayTab relay={off} closesGate={false} signedIn={signedIn} accountId={signedIn ? "acct_one" : null} joinBySignIn={false} account={account} phone={false} /></SettingsProvider>;
    await page.render(tab(false));
    await signIn();
    expect(await finished.promise).toBe(false);
    await page.render(tab(true));
    expect(page.container.querySelectorAll('[role="switch"], input[type="checkbox"]').length).toBeGreaterThan(0);
    expect(text(page.container)).toContain("Let this PC be reached from anywhere");
  });

  it("offers each provider's device page as its own button where the service has no link page", async () => {
    fake.offerSignIns(["google"], ["google"]);
    linkPageAvailable = false;
    await mount();
    expect(buttonNodes().filter((node) => text(node).trim() === "Sign in to Ovis")).toHaveLength(0);
    const google = buttonNodes().filter((node) => text(node).trim() === "Continue with Google");
    expect(google).toHaveLength(1);
    await act(async () => { google[0]!.click(); });
    await act(async () => { await firstPoll; });
    expect(tab?.location.href).toBe("https://www.google.com/device");
    expect(links().map(text)).toEqual(["Open Google"]);
  });

  it("starts one device sign-in when a provider's button is pressed twice while it starts", async () => {
    fake.offerSignIns(["google"], ["google"]);
    linkPageAvailable = false;
    const gate = Promise.withResolvers<void>();
    startGate = gate.promise;
    await mount();
    const google = () => buttonNodes().filter((node) => text(node).trim() === "Continue with Google")[0]!;
    await act(async () => { google().click(); });
    // the second press, as a double click lands, before the first one's answer
    await act(async () => { google().click(); });
    expect(opened).toEqual(["about:blank"]);
    await act(async () => { gate.resolve(); });
    await act(async () => { await firstPoll; });
    expect(tab?.location.href).toBe("https://www.google.com/device");
  });

  it("opens the link page with its code filled in, in a new tab, and comes back signed in here", async () => {
    approveOnPoll = true;
    const signedIn = Promise.withResolvers<void>();
    await mount(() => signedIn.resolve());
    await signIn();
    // the tab opens in the click itself, so no popup blocker takes it
    expect(opened).toEqual(["about:blank"]);
    const address = await navigated;
    expect(address).toBe(`${SERVICE}/link?code=${userCode}`);
    expect(tab!.opener).toBeNull();
    expect(settings).toEqual([]);
    await act(async () => { await signedIn.promise; });
    expect((await indexedAccountStore.get("session"))?.account).toBe("acct_one");
    expect(text(page.container)).toContain("Signed in with GitHub");
    await page.render(null);
    expect(tab?.closed).toBe(false);
  });

  it.each([true, false])("asks the link page to link a first sign-in by its email only where the service offers it (%p)", async (offered) => {
    if (offered) fake.emailLink = true;
    await mount();
    await signIn();
    await act(async () => { await firstPoll; });
    expect(fake.deviceStartLinks).toEqual([offered]);
  });

  it("shows the link page and its code here when the browser blocks the new tab", async () => {
    popupBlocked = true;
    await mount();
    await signIn();
    await act(async () => { await firstPoll; });
    const matching = links().filter((node) => node.getAttribute("href") === `${SERVICE}/link?code=${userCode}`);
    expect(matching.map((link) => text(link))).toEqual(["Open the sign-in page"]);
    expect(text(page.container)).toContain(userCode!);
    expect(settings).toEqual([]);
  });

  it("ends the waiting sign-in when the sheet closes, keeping no session", async () => {
    await mount();
    await signIn();
    await act(async () => { await firstPoll; });
    expect(polls.length).toBeGreaterThan(0);
    expect(polls.every((signal) => !signal.aborted)).toBe(true);
    await page.render(null);
    expect(polls.every((signal) => signal.aborted)).toBe(true);
    fake.approveOnLinkPage(userCode!, "acct_one", "github");
    expect(await indexedAccountStore.get("session")).toBeUndefined();
  });
});

describe("the relay tab's Sign in on the PC's own window", () => {
  let fake: FakeAccountService;
  let tab: { opener: unknown; closed: boolean; location: { href: string }; close(): void } | null;
  let sent: ReturnType<typeof Promise.withResolvers<string>>;
  let popupBlocked: boolean;
  let exchange: { asked: ReturnType<typeof Promise.withResolvers<void>>; release: ReturnType<typeof Promise.withResolvers<void>> } | null;

  const setUp = (userAgent: string) => {
    exchange = null;
    fake = new FakeAccountService();
    fake.offerLinkPage(["google"]);
    tab = null;
    popupBlocked = false;
    sent = Promise.withResolvers<string>();
    page = openSignInPage("http://127.0.0.1:7317/", userAgent, true);
    Object.defineProperty(page.window, "open", { configurable: true, value: () => {
      if (popupBlocked) return null;
      let href = "about:blank";
      tab = { opener: "ovis", closed: false, close() { this.closed = true; }, location: { get href() { return href; }, set href(next: string) { href = next; sent.resolve(next); } } };
      return tab;
    } });
    const fetch = async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).startsWith("/api/health")) return Response.json({ ok: true, auth: { required: false, authenticated: true }, bridge_protocol: 1, own_window: { port: 7317 } });
      const url = new URL(String(input instanceof Request ? input.url : input));
      if (url.origin !== SERVICE) return Response.json({ error: { code: "not_found", message: "no" } }, { status: 404 });
      if (url.pathname === "/v1/token" && exchange !== null) { exchange.asked.resolve(); await exchange.release.promise; }
      return fake.fetch(input, init);
    };
    spyOn(globalThis, "fetch").mockImplementation(Object.assign(fetch, { preconnect: globalThis.fetch.preconnect }));
  };

  const mount = async (onSignedIn: () => void = () => undefined) => {
    const account = { service: SERVICE, onOpen: () => undefined, onSignedIn };
    await page.render(<SettingsProvider><RelayTab relay={relay} closesGate={false} signedIn={false} joinBySignIn={false} account={account} phone={false} /></SettingsProvider>);
  };

  it("signs in at the provider and back, with the return handed over by the callback tab", async () => {
    setUp("Mozilla/5.0 (X11; Linux x86_64) Chrome/130.0");
    const signedIn = Promise.withResolvers<void>();
    await mount(() => signedIn.resolve());
    expect(buttons()).toContain("Continue with Google");
    expect(buttons()).not.toContain("Sign in to Ovis");
    await press("Continue with Google");
    const start = await sent.promise;
    const back = new URL((await fake.fetch(start)).headers.get("location") ?? "");
    expect(back.origin + back.pathname).toBe("http://127.0.0.1:7317/callback");
    const stop = handOverReturn(back.search, () => undefined);
    await act(async () => { await signedIn.promise; });
    stop();
    expect((await indexedAccountStore.get("session"))?.provider).toBe("google");
  });

  it("offers the provider's page as a link when the tab was blocked, and keeps no sign-in cancelled while its code was exchanged", async () => {
    setUp("Mozilla/5.0 (X11; Linux x86_64) Chrome/130.0");
    exchange = { asked: Promise.withResolvers<void>(), release: Promise.withResolvers<void>() };
    await mount();
    popupBlocked = true;
    await press("Continue with Google");
    const link = links().filter((node) => text(node) === "Open the sign-in page")[0]!;
    const back = new URL((await fake.fetch(link.href)).headers.get("location") ?? "");
    const stop = handOverReturn(back.search, () => undefined);
    await act(async () => { await exchange!.asked.promise; });
    await press("Cancel");
    await act(async () => { exchange!.release.resolve(); for (let turn = 0; turn < 20; turn++) await Promise.resolve(); });
    stop();
    expect(await indexedAccountStore.get("session")).toBeUndefined();
    expect(buttons()).toContain("Continue with Google");
  });

  it("keeps no sign-in cancelled while it was being written", async () => {
    setUp("Mozilla/5.0 (X11; Linux x86_64) Chrome/130.0");
    const writing = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const updateMany = indexedAccountStore.updateMany.bind(indexedAccountStore);
    let installs = 0;
    spyOn(indexedAccountStore, "updateMany").mockImplementation(async (names, change) => {
      // The first transaction checks the generation of the held session; the second installs it.
      if (names.some((name) => name === "session") && ++installs === 2) { writing.resolve(); await release.promise; }
      return updateMany(names, change);
    });
    await mount();
    await press("Continue with Google");
    const start = await sent.promise;
    const stop = handOverReturn(new URL((await fake.fetch(start)).headers.get("location") ?? "").search, () => undefined);
    await act(async () => { await writing.promise; });
    await press("Cancel");
    await act(async () => { release.resolve(); for (let turn = 0; turn < 20; turn++) await Promise.resolve(); });
    stop();
    expect(await indexedAccountStore.get("session")).toBeUndefined();
    expect(buttons()).toContain("Continue with Google");
  });

  it("shows the failure, not a stuck page, when the sign-in could not be kept", async () => {
    setUp("Mozilla/5.0 (X11; Linux x86_64) Chrome/130.0");
    const updateMany = indexedAccountStore.updateMany.bind(indexedAccountStore);
    let installs = 0;
    spyOn(indexedAccountStore, "updateMany").mockImplementation(async (names, change) => {
      if (names.some((name) => name === "session") && ++installs === 2) throw new Error("disk full");
      return updateMany(names, change);
    });
    const failed = Promise.withResolvers<void>();
    spyOn(console, "warn").mockImplementation((message) => {
      if (message === "Ovis: the sign-in did not finish") failed.resolve();
    });
    await mount();
    await press("Continue with Google");
    const start = await sent.promise;
    const stop = handOverReturn(new URL((await fake.fetch(start)).headers.get("location") ?? "").search, () => undefined);
    try {
      await act(async () => { await failed.promise; });
    } finally {
      stop();
    }
    expect(alerts()).toHaveLength(1);
    expect(buttons()).toContain("Continue with Google");
  });

  it("keeps the code in the Mac app, whose sign-in page opens in the system browser", async () => {
    setUp("Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 OvisMac/0.5.7");
    await mount();
    expect(buttons()).toContain("Sign in to Ovis");
    expect(buttons()).not.toContain("Continue with Google");
  });
});

describe("the relay tab's Sign in in the desktop app", () => {
  let fake: FakeAccountService;
  let opened: ReturnType<typeof Promise.withResolvers<string>>;
  let answer: ReturnType<typeof Promise.withResolvers<string>>;
  /** the account this PC says it is in (/api/account/status) */
  let pcAccountId: string | null;
  /** the PC says that account no longer exists (`account_gone`) */
  let pcAccountGone: boolean;
  let moveRequest: (body: AccountMoveRequest) => Response | Promise<Response>;
  /** what this PC says of its move (GET /api/account/move) */
  let moveStatus: AccountMoveStatus;
  /** the PC cannot say how its move stands */
  let moveStatusFails: boolean;
  let refuseAdmit: boolean;
  /** while set, this PC's answer to /api/account/status waits for it */
  let statusHeld: Promise<void> | null;
  /** run once, at the first read of this PC's move journal (GET /api/account/move), before it is answered */
  let onJournalRead: (() => void) | null;

  beforeEach(() => {
    pcAccountId = null;
    pcAccountGone = false;
    refuseAdmit = false;
    statusHeld = null;
    onJournalRead = null;
    moveRequest = () => Response.json({}, { status: 404 });
    moveStatus = { into: null };
    moveStatusFails = false;
    fake = new FakeAccountService();
    fake.offerLinkPage(["google"]);
    opened = Promise.withResolvers<string>();
    answer = Promise.withResolvers<string>();
    page = openSignInPage("http://127.0.0.1:7317/", "Mozilla/5.0 (X11; Linux x86_64) Electron/33.0 Chrome/130.0", false);
    Object.defineProperty(page.window, "open", { configurable: true, value: () => null });
    // the desktop app's bridge (apps/desktop/src/accountSignIn.ts): its loopback server brings the provider's return back
    Object.defineProperty(page.window, "ovisAccount", { configurable: true, value: {
      service: SERVICE, providers: ["google"], start: async () => "http://127.0.0.1:53117/callback",
      open: (url: string) => { opened.resolve(url); return answer.promise; },
    } });
    const fetch = async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input instanceof Request ? input.url : input), "http://127.0.0.1:7317");
      if (url.pathname === "/api/account/status") {
        if (statusHeld !== null) await statusHeld;
        return Response.json({ account: pcAccountId, unlinked: [], ...(pcAccountGone ? { account_gone: true } : {}) });
      }
      if (url.pathname === "/api/account/move" && typeof init?.body !== "string" && onJournalRead !== null) {
        const read = onJournalRead;
        onJournalRead = null;
        read();
      }
      if (url.pathname === "/api/account/move") return typeof init?.body === "string" ? moveRequest(JSON.parse(init.body))
        : moveStatusFails ? Response.json({ error: { code: "busy", message: "Try again" } }, { status: 503 }) : Response.json(moveStatus);
      if (url.pathname === "/api/account/pc-proof") return Response.json({});
      if (refuseAdmit && url.pathname.endsWith("/admit")) return Response.json({ error: { code: "pc_add_cap", message: "Add limit reached" } }, { status: 429 });
      if (url.origin !== SERVICE) return Response.json({ error: { code: "not_found", message: "no" } }, { status: 404 });
      return fake.fetch(input, init);
    };
    spyOn(globalThis, "fetch").mockImplementation(Object.assign(fetch, { preconnect: globalThis.fetch.preconnect }));
  });

  const mount = async (onSignedIn: (home: boolean) => void = () => undefined) => {
    const account = { service: SERVICE, onOpen: () => undefined, onSignedIn };
    await page.render(<SettingsProvider><RelayTab relay={relay} closesGate={false} signedIn={false} joinBySignIn={false} account={account} phone={false} /></SettingsProvider>);
  };
  const returned = async (url: string): Promise<string> => new URL((await fake.fetch(url)).headers.get("location") ?? "").search;

  it("offers the providers and signs in through the app's own loopback", async () => {
    const signedIn = Promise.withResolvers<void>();
    await mount(() => signedIn.resolve());
    expect(buttons()).toContain("Continue with Google");
    expect(buttons()).not.toContain("Sign in to Ovis");
    await press("Continue with Google");
    answer.resolve(await returned(await opened.promise));
    await act(async () => { await signedIn.promise; });
    expect((await indexedAccountStore.get("session"))?.provider).toBe("google");
  });

  // owner #25 (packaged Mac app): signing in again on a PC that is already in that account leaves no connect dialog
  it("a sign-in through the app's loopback on a PC already in that account says nothing is left to add", async () => {
    pcAccountId = "acct_mine";
    fake.signInAs("google", "acct_mine");
    const home = Promise.withResolvers<boolean>();
    await mount((goesHome) => home.resolve(goesHome));
    await act(async () => { for (let turn = 0; turn < 20; turn++) await Promise.resolve(); });
    await press("Continue with Google");
    answer.resolve(await returned(await opened.promise));
    expect(await home.promise).toBe(true);
  });

  /** Signs in to "acct_new" on a PC in "acct_mine", presses Move, and leaves the move pending on the PC. */
  const pendingMove = async () => {
    pcAccountId = "acct_mine";
    fake.signInAs("google", "acct_new");
    fake.opensAll = true;
    const { publicKey } = generateKeyPair();
    const serverId = deriveServerId(publicKey);
    const pending = Promise.withResolvers<void>();
    moveRequest = (body) => {
      if (body.stage === "prepare") return Response.json({ state: "prepare", pc: { server_id: serverId, public_key: exportPublicKey(publicKey), relay: "wss://relay.test" } });
      moveStatus = { into: "acct_new" };
      pending.resolve();
      return Response.json({ state: "pending" }, { status: 202 });
    };
    const account = { service: SERVICE, opensAll: () => true, onOpen: () => undefined, onSignedIn: () => undefined };
    const tab = (signedIn: boolean) => <SettingsProvider><RelayTab relay={relay} closesGate={false} signedIn={signedIn} accountId={signedIn ? "acct_new" : null} joinBySignIn={false} account={account} phone={false} machines={[{ id: "local", kind: "local", name: "Mac", server_id: "srv_mac" } as never]} pcAddFromAccount onConnectMachine={() => {}} /></SettingsProvider>;
    await page.render(tab(false));
    await act(async () => { for (let turn = 0; turn < 20; turn++) await Promise.resolve(); });
    await press("Continue with Google");
    answer.resolve(await returned(await opened.promise));
    await act(async () => { for (let turn = 0; turn < 20; turn++) await Promise.resolve(); });
    await page.render(tab(true));
    await act(async () => { for (let turn = 0; turn < 20; turn++) await Promise.resolve(); });
    jest.useFakeTimers();
    await press("Move this PC to this account");
    await act(async () => { await pending.promise; });
    await act(async () => { for (let turn = 0; turn < 20; turn++) await Promise.resolve(); });
    expect(buttons()).toContain("Cancel");
  };
  const nextRead = async () => {
    await act(async () => { jest.advanceTimersByTime(MOVE_STATUS_MS); });
    await act(async () => { for (let turn = 0; turn < 20; turn++) await Promise.resolve(); });
  };

  it("a pending move whose journal went without the PC in the destination is not shown as moved", async () => {
    try {
      await pendingMove();
      // the PC was taken into a third account meanwhile: that move was given up, and the guide shows again
      moveStatus = { into: null };
      pcAccountId = "acct_other";
      await nextRead();
      expect(buttons()).not.toContain("Cancel");
      expect(buttons()).toContain("Move this PC to this account");
      expect(text(page.container)).toContain("This PC is in another account.");
    } finally { jest.useRealTimers(); }
  });

  it("a move status read that fails keeps the move pending and reads again", async () => {
    try {
      await pendingMove();
      moveStatusFails = true;
      await nextRead();
      expect(buttons()).toContain("Cancel");
      moveStatusFails = false;
      moveStatus = { into: null };
      pcAccountId = "acct_new";
      await nextRead();
      expect(buttons()).not.toContain("Cancel");
      expect(buttons()).not.toContain("Move this PC to this account");
    } finally { jest.useRealTimers(); }
  });

  it("refreshes a pending move until it settles, then offers neither Move nor Cancel", async () => {
    pcAccountId = "acct_mine";
    fake.signInAs("google", "acct_new");
    fake.opensAll = true;
    const { publicKey } = generateKeyPair();
    const serverId = deriveServerId(publicKey);
    const pending = Promise.withResolvers<void>();
    moveRequest = (body) => {
      if (body.stage === "prepare") return Response.json({ state: "prepare", pc: { server_id: serverId, public_key: exportPublicKey(publicKey), relay: "wss://relay.test" } });
      moveStatus = { into: "acct_new" };
      pending.resolve();
      return Response.json({ state: "pending" }, { status: 202 });
    };
    const account = { service: SERVICE, opensAll: () => true, onOpen: () => undefined, onSignedIn: () => undefined };
    const tab = (signedIn: boolean) => <SettingsProvider><RelayTab relay={relay} closesGate={false} signedIn={signedIn} accountId={signedIn ? "acct_new" : null} joinBySignIn={false} account={account} phone={false} machines={[{ id: "local", kind: "local", name: "Mac", server_id: "srv_mac" } as never]} pcAddFromAccount onConnectMachine={() => {}} /></SettingsProvider>;
    await page.render(tab(false));
    await act(async () => { for (let turn = 0; turn < 20; turn++) await Promise.resolve(); });
    await press("Continue with Google");
    answer.resolve(await returned(await opened.promise));
    await act(async () => { for (let turn = 0; turn < 20; turn++) await Promise.resolve(); });
    await page.render(tab(true));
    await act(async () => { for (let turn = 0; turn < 20; turn++) await Promise.resolve(); });
    jest.useFakeTimers();
    try {
      await press("Move this PC to this account");
      await act(async () => { await pending.promise; });
      await act(async () => { for (let turn = 0; turn < 20; turn++) await Promise.resolve(); });
      expect(buttons()).toContain("Cancel");
      // the PC finishes the move by itself; the open dialog reads that and leaves the guide
      moveStatus = { into: null };
      pcAccountId = "acct_new";
      await act(async () => { jest.advanceTimersByTime(MOVE_STATUS_MS); });
      await act(async () => { for (let turn = 0; turn < 20; turn++) await Promise.resolve(); });
    } finally { jest.useRealTimers(); }
    expect(buttons()).not.toContain("Move this PC to this account");
    expect(buttons()).not.toContain("Cancel");
  });

  it.each([false, true])("offers an explicit move when the PC is in a different account (refused admit: %s)", async (refused) => {
    pcAccountId = "acct_mine";
    refuseAdmit = refused;
    fake.signInAs("google", "acct_new");
    fake.opensAll = true;
    const settled = Promise.withResolvers<void>();
    const { publicKey } = generateKeyPair();
    const serverId = deriveServerId(publicKey);
    moveRequest = (body) => {
      expect(body.into).toBe("acct_new");
      // a request without a stage is the move itself
      switch (body.stage ?? "move") {
        case "prepare":
          expect(fake.pcs("acct_new")).toHaveLength(0);
          return Response.json({ state: "prepare", pc: { server_id: serverId, public_key: exportPublicKey(publicKey), relay: "wss://relay.test" } });
        case "cancel":
          expect(refused).toBe(true);
          expect(fake.pcs("acct_new")).toMatchObject([{ server_id: serverId }]);
          settled.resolve();
          return Response.json({ state: "aborted", reason: "cancelled", account: "acct_new" });
        case "move":
          // the move itself sends no stage at all: a client sending "move" or null would be refused (400) by the real route
          expect(body.stage).toBeUndefined();
          expect(refused).toBe(false);
          expect(fake.pcs("acct_new")).toMatchObject([{ server_id: serverId, admitted_at: expect.any(String) }]);
          pcAccountId = "acct_new";
          settled.resolve();
          return Response.json({ state: "moved", account: "acct_new" });
      }
    };
    const home = Promise.withResolvers<boolean>();
    const account = { service: SERVICE, opensAll: () => true, onOpen: () => undefined, onSignedIn: (goesHome: boolean) => home.resolve(goesHome) };
    const tab = (signedIn: boolean) => <SettingsProvider><RelayTab relay={relay} closesGate={false} signedIn={signedIn} accountId={signedIn ? "acct_new" : null} joinBySignIn={false} account={account} phone={false} machines={[{ id: "local", kind: "local", name: "Mac", server_id: "srv_mac" } as never]} pcAddFromAccount onConnectMachine={() => {}} /></SettingsProvider>;
    await page.render(tab(false));
    await act(async () => { for (let turn = 0; turn < 20; turn++) await Promise.resolve(); });
    await press("Continue with Google");
    answer.resolve(await returned(await opened.promise));
    expect(await home.promise).toBe(false);
    await page.render(tab(true));
    await act(async () => { for (let turn = 0; turn < 20; turn++) await Promise.resolve(); });
    expect(buttons()).toContain("Move this PC to this account");
    expect(buttons()).not.toContain("Add from account");
    expect(text(page.container)).not.toContain("Sign in to this PC's account.");
    expect(text(page.container)).not.toContain("If that account is not yours");
    expect(text(page.container)).not.toContain("This PC is in an account.");
    await press("Move this PC to this account");
    await act(async () => { await settled.promise; });
    expect(buttons().includes("Move this PC to this account")).toBe(refused);
    if (refused) expect(text(page.container)).toContain("remove it there if you don't want it.");
  });

  /**
   * Signs in to "acct_new" on a PC in another account, "acct_gone", which no longer exists (`gone`, as the PC says
   * itself) or still does, and draws the tab signed in. The answer draws it again, shown (`active`) or behind another tab.
   */
  const signedInBesideAccount = async (gone: boolean, { opensAll = true }: { readonly opensAll?: boolean } = {}): Promise<(active: boolean) => Promise<void>> => {
    pcAccountId = "acct_gone";
    pcAccountGone = gone;
    fake.signInAs("google", "acct_new");
    fake.opensAll = true;
    const account = { service: SERVICE, ...(opensAll ? { opensAll: () => true } : {}), onOpen: () => undefined, onSignedIn: () => undefined };
    const tab = (signedIn: boolean, active = true) => <SettingsProvider><RelayTab relay={relay} closesGate={false} signedIn={signedIn} accountId={signedIn ? "acct_new" : null} joinBySignIn={false} account={account} phone={false} active={active} machines={[{ id: "local", kind: "local", name: "Mac", server_id: "srv_mac" } as never]} pcAddFromAccount onConnectMachine={() => {}} /></SettingsProvider>;
    await page.render(tab(false));
    await act(async () => { for (let turn = 0; turn < 20; turn++) await Promise.resolve(); });
    await press("Continue with Google");
    answer.resolve(await returned(await opened.promise));
    await act(async () => { for (let turn = 0; turn < 20; turn++) await Promise.resolve(); });
    await page.render(tab(true));
    return (active) => page.render(tab(true, active));
  };
  const notice = () => [...page.container.querySelectorAll('[data-testid="connect-other-account"]')].map(text);
  /** Lets the page run on, a turn at a time, until `reached` holds or the turns run out: the assertion after it says what never came. */
  const turnsUntil = async (reached: () => boolean) => { await act(async () => { for (let turn = 0; turn < 500 && !reached(); turn++) await Promise.resolve(); }); };

  it("says this PC is moving, with nothing to press, while it moves by itself out of an account that no longer exists", async () => {
    const asked: AccountMoveRequest[] = [];
    const moved = Promise.withResolvers<Response>();
    moveRequest = (body) => { asked.push(body); return moved.promise; };
    await signedInBesideAccount(true);
    await turnsUntil(() => asked.length > 0);
    try {
      // the move is the one this PC makes by itself: it names the account it saw gone, so it leaves no other
      expect(asked).toEqual([{ into: "acct_new", provider: "google", stage: "prepare", from: "acct_gone" }]);
      expect(notice()).toEqual(["Moving this PC to this account…"]);
      expect(buttons()).not.toContain("Move this PC to this account");
      expect(buttons()).not.toContain("Sign in with the PC's account");
      expect(buttons()).not.toContain("Cancel");
    } finally {
      // the PC answers that it moved, whatever was drawn meanwhile: a move left unanswered would be the next test's too
      pcAccountId = "acct_new";
      pcAccountGone = false;
      moved.resolve(Response.json({ state: "moved", account: "acct_new" }));
      await turnsUntil(() => notice().length === 0);
    }
    // moved: this PC is in the window's own account, and the notice is gone
    expect(notice()).toEqual([]);
  });

  /** how often this PC's move journal was read (GET /api/account/move), which the tab does each time it comes up */
  const journalReads = (): number => (fetch as unknown as { mock: { calls: [RequestInfo | URL, RequestInit?][] } }).mock.calls
    .filter(([input, init]) => new URL(String(input instanceof Request ? input.url : input), "http://127.0.0.1:7317").pathname === "/api/account/move" && typeof init?.body !== "string").length;

  it("gives Move this PC back, asking once, when the move out of an account that no longer exists could not be made, and a press then keeps its Cancel", async () => {
    const asked: AccountMoveRequest[] = [];
    const pressedMove = Promise.withResolvers<Response>();
    moveRequest = (body) => {
      asked.push(body);
      return asked.length === 1 ? Response.json({ error: { code: "account_unavailable", message: "This PC cannot read its account" } }, { status: 503 }) : pressedMove.promise;
    };
    const draw = await signedInBesideAccount(true);
    await turnsUntil(() => alerts().length > 0);
    // behind another tab and back: the tab reads the PC's journal again, and asks for no second move by itself
    const reads = journalReads();
    await draw(false);
    await draw(true);
    await turnsUntil(() => journalReads() > reads);
    expect(journalReads()).toBeGreaterThan(reads);
    await act(async () => { for (let turn = 0; turn < 500; turn++) await Promise.resolve(); });
    expect(asked).toHaveLength(1);
    expect(notice()).toEqual(["This PC is in another account."]);
    expect([...alerts()].map(text)).toEqual(["Couldn't move this PC. Try again."]);
    // a pressed move is the person's own: it stays under its button, with Cancel, and is not said as the PC's own
    await press("Move this PC to this account");
    await turnsUntil(() => asked.length > 1);
    try {
      expect(asked.slice(1)).toEqual([{ into: "acct_new", provider: "google", stage: "prepare" }]);
      expect(notice()).toEqual(["This PC is in another account."]);
      expect(buttons()).toContain("Cancel");
    } finally {
      // the PC answers, whatever was drawn meanwhile: a move left unanswered would be the next test's too
      pressedMove.resolve(Response.json({ state: "aborted", account: "acct_new", reason: "cancelled" }));
      await turnsUntil(() => !buttons().includes("Cancel"));
    }
  });

  it("asks for no move unseen when this PC cannot say how one stands: Move this PC is there to press", async () => {
    const asked: AccountMoveRequest[] = [];
    moveRequest = (body) => { asked.push(body); return Response.json({ state: "aborted", account: body.into, reason: "cancelled" }); };
    moveStatusFails = true;
    await signedInBesideAccount(true);
    await turnsUntil(() => alerts().length > 0);
    expect([...alerts()].map(text)).toEqual(["Couldn't move this PC. Try again."]);
    expect(notice()).toEqual(["This PC is in another account."]);
    expect(buttons()).toContain("Move this PC to this account");
    expect(asked).toEqual([]);
  });

  it("leaves a PC alone whose account still exists: the line and its two buttons, and no move asked of the PC unpressed", async () => {
    const asked: AccountMoveRequest[] = [];
    moveRequest = (body) => { asked.push(body); return Response.json({ state: "aborted", account: body.into, reason: "cancelled" }); };
    await signedInBesideAccount(false);
    // the tab has read how a move stands, which is when it would ask for one
    await turnsUntil(() => journalReads() > 0);
    expect(journalReads()).toBeGreaterThan(0);
    await act(async () => { for (let turn = 0; turn < 500; turn++) await Promise.resolve(); });
    expect(asked).toEqual([]);
    expect(notice()).toEqual(["This PC is in another account."]);
    expect([...alerts()].map(text)).toEqual([]);
    expect(buttons()).toEqual(expect.arrayContaining(["Move this PC to this account", "Sign in with the PC's account"]));
  });

  // Pins of the relay tab's own rules (lane w2-units-web3), each one a rule the other cases leave unchecked.

  it("reads a pending move again while the PC still says it is under way, until it settles", async () => {
    try {
      await pendingMove();
      // the PC still finishes the move: the tab keeps reading
      await nextRead();
      expect(buttons()).toContain("Cancel");
      moveStatus = { into: null };
      pcAccountId = "acct_new";
      await nextRead();
      expect(buttons()).not.toContain("Cancel");
      expect(buttons()).not.toContain("Move this PC to this account");
    } finally { jest.useRealTimers(); }
  });

  it("takes a move out of an account that no longer exists as made when the PC is in the window's account by then", async () => {
    const asked: AccountMoveRequest[] = [];
    moveRequest = (body) => { asked.push(body); return Response.json({ state: "aborted", account: body.into, reason: "cancelled" }); };
    // the PC's own window moved it meanwhile: when this tab asks, the old account is no longer gone and the PC is in acct_new
    onJournalRead = () => { pcAccountGone = false; pcAccountId = "acct_new"; };
    await signedInBesideAccount(true);
    await turnsUntil(() => journalReads() > 0 && notice().length === 0);
    await act(async () => { for (let turn = 0; turn < 500; turn++) await Promise.resolve(); });
    expect(asked).toEqual([]);
    expect([...alerts()].map(text)).toEqual([]);
    expect(notice()).toEqual([]);
  });

  it("says a move out of an account that no longer exists moved nothing when the PC is still in that account", async () => {
    const asked: AccountMoveRequest[] = [];
    moveRequest = (body) => { asked.push(body); return Response.json({ state: "aborted", account: body.into, reason: "cancelled" }); };
    // the account turned out to exist when the PC read it again: there is nothing to move by itself
    onJournalRead = () => { pcAccountGone = false; };
    await signedInBesideAccount(true);
    await turnsUntil(() => alerts().length > 0);
    expect([...alerts()].map(text)).toEqual(["Couldn't move this PC. Try again."]);
    expect(notice()).toEqual(["This PC is in another account."]);
    expect(buttons()).toContain("Move this PC to this account");
    expect(asked).toEqual([]);
  });

  it("takes up a move the PC's journal holds into an account the window is not signed in to by cancelling it", async () => {
    const asked: AccountMoveRequest[] = [];
    moveRequest = (body) => { asked.push(body); return Response.json({ state: "aborted", account: body.into, reason: "cancelled" }); };
    moveStatus = { into: "acct_other" };
    await signedInBesideAccount(false);
    await turnsUntil(() => asked.length > 0);
    await act(async () => { for (let turn = 0; turn < 500; turn++) await Promise.resolve(); });
    // the tab reads the journal as it comes up and again once signed in: each read takes the move up, as a cancel
    expect(asked.length).toBeGreaterThan(0);
    expect(asked).toEqual(asked.map(() => ({ into: "acct_other", stage: "cancel" })));
  });

  it("offers no move on a page that cannot open every PC of the account (no opensAll)", async () => {
    await signedInBesideAccount(false, { opensAll: false });
    await turnsUntil(() => notice().length > 0);
    await act(async () => { for (let turn = 0; turn < 500; turn++) await Promise.resolve(); });
    expect(notice()).toEqual(["This PC is in another account. Sign in the way you used when you first added this PC."]);
    expect(buttons()).not.toContain("Move this PC to this account");
  });

  it("turns the relay off from its switch while it is on, and on while it is off", async () => {
    const asked: unknown[] = [];
    const switching = (status: RelayStatus): RelayState => ({ ...relay, status, request: async (action) => { asked.push(action); return status; } });
    const flip = async () => {
      await act(async () => { page.container.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Ovis relay"]')?.click(); });
      await act(async () => { for (let turn = 0; turn < 20; turn++) await Promise.resolve(); });
    };
    const tab = (status: RelayStatus) => <SettingsProvider><RelayTab relay={switching(status)} closesGate={false} signedIn={false} joinBySignIn={false} account={null} phone={false} /></SettingsProvider>;
    await page.render(tab(ONLINE));
    await flip();
    await page.render(tab({ ...ONLINE, phase: "off" }));
    await flip();
    expect(asked).toEqual(["stop", "start"]);
  });

  it("counts a window that joined by its sign-in as in the PC's account until the PC says which account it is in", async () => {
    const held = Promise.withResolvers<void>();
    statusHeld = held.promise;
    try {
      await page.render(<SettingsProvider><RelayTab relay={relay} closesGate={false} signedIn accountId="acct_new" joinBySignIn account={{ service: SERVICE, onOpen: () => undefined, onSignedIn: () => undefined }} phone={false} /></SettingsProvider>);
      await act(async () => { for (let turn = 0; turn < 50; turn++) await Promise.resolve(); });
      expect(page.container.querySelector('[data-testid="connect-signin"]')?.getAttribute("data-bare")).toBe("true");
      expect(buttons()).not.toContain("Add this PC to my account");
    } finally {
      held.resolve();
      await act(async () => { for (let turn = 0; turn < 50; turn++) await Promise.resolve(); });
    }
  });

  it("puts the focus on the tab's first button once a sign-in made here is drawn signed in", async () => {
    pcAccountId = "acct_mine";
    fake.signInAs("google", "acct_new");
    fake.opensAll = true;
    const signedIn = Promise.withResolvers<void>();
    const account = { service: SERVICE, opensAll: () => true, onOpen: () => undefined, onSignedIn: () => signedIn.resolve() };
    /** what has the focus as the first signed-in draw commits: a parent's layout effect runs after the tab's own and before any passive effect */
    let focusedAtCommit: typeof page.window.document.activeElement | undefined;
    const FocusProbe = ({ signedIn, children }: { readonly signedIn: boolean; readonly children: ReactNode }) => {
      useLayoutEffect(() => { if (signedIn && focusedAtCommit === undefined) focusedAtCommit = page.window.document.activeElement; });
      return children;
    };
    const tab = (signedIn: boolean) => <SettingsProvider><FocusProbe signedIn={signedIn}><RelayTab relay={relay} closesGate={false} signedIn={signedIn} accountId={signedIn ? "acct_new" : null} joinBySignIn={false} account={account} phone={false} machines={[{ id: "local", kind: "local", name: "Mac", server_id: "srv_mac" } as never]} pcAddFromAccount onConnectMachine={() => {}} /></FocusProbe></SettingsProvider>;
    await page.render(tab(false));
    // the tab reads the move journal only once it knows the PC's account: from then on the signed-in draw has its buttons
    await turnsUntil(() => journalReads() > 0);
    expect(journalReads()).toBeGreaterThan(0);
    await press("Continue with Google");
    answer.resolve(await returned(await opened.promise));
    await act(async () => { await signedIn.promise; });
    // the focus moves as the signed-in tab is drawn, in its layout effect
    await page.render(tab(true));
    const focused = focusedAtCommit ?? null;
    expect(focused?.tagName).toBe("BUTTON");
    expect(focused === null ? null : text(focused).trim()).toBe("Move this PC to this account");
  });

  it("keeps no sign-in that comes back after Cancel", async () => {
    await mount();
    await press("Continue with Google");
    const url = await opened.promise;
    await press("Cancel");
    answer.resolve(await returned(url));
    await act(async () => { for (let turn = 0; turn < 50; turn++) await Promise.resolve(); });
    expect(await indexedAccountStore.get("session")).toBeUndefined();
    expect(buttons()).toContain("Continue with Google");
  });
});
