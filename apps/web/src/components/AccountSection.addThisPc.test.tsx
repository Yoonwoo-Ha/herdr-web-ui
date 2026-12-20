import { afterEach, beforeEach, describe, expect, jest, spyOn, test } from "bun:test";
import { act, createElement, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { openPage, type Page } from "../lib/page.fixture.ts";

import { exportPublicKey, generateKeyPair, importPublicKey } from "../../../../packages/mux/relay-e2ee.ts";
import { decodeOffer, encodeOffer } from "../../../../packages/mux/relay-offer.ts";
import { deriveServerId } from "../../../../packages/crypto/relay-server-proof.ts";
import type { AccountService } from "../../../../packages/account/service.ts";
import { AccountServiceError, SignedOutError } from "../../../../packages/account/service-wire.ts";
import type { AccountSession } from "../../../../packages/account/store.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { nativeTransport, setTransport } from "../lib/transport.ts";
import { ADDED_POLL_MS } from "../lib/useRelay.ts";
import { ADDING_MS, AddThisPc, ANSWER_MS, REOPEN_MS, SIGNED_IN_RETRY_MS, WAITING_MS } from "./AddThisPc.tsx";
import type { SignInAgain } from "./useSignInAgainHere.ts";

const at = Date.parse("2026-11-10T03:00:00Z");
const MARKER = "ovis-add-pc-waiting";
const ACCOUNT = "acct_0123456789abcdef";
const keys = generateKeyPair();
const publicKey = exportPublicKey(keys.publicKey);
const SERVER = deriveServerId(importPublicKey(publicKey));
const offerOf = (key: string, name: string): string => encodeOffer({ v: 1, server_id: deriveServerId(importPublicKey(key)), server_public_key: key, relay: "wss://relay.ovis.sh", name }, "https://app.ovis.sh");
const otherKey = exportPublicKey(generateKeyPair().publicKey);
const OTHER_SERVER = deriveServerId(importPublicKey(otherKey));
const RELIST_MS = 9 * 60_000;
const kept = (ago: number, listed = ago, over: Record<string, unknown> = {}): string => JSON.stringify({ name: "desk", until: at - ago + WAITING_MS, serverId: SERVER, account: ACCOUNT, listedAt: at - listed, ...over });

describe("AddThisPc", () => {
  let page: Page;
  let locationDescriptor: PropertyDescriptor | undefined;
  const surfaces = new Map<HTMLDivElement, ReactNode>();
  let nextSurface: number;
  /**
   * what the PC answers: its account, whether it still waits for its first member's enrollment, how GET /api/relay
   * fails (null: it gives relay status and identity), and the route whose next request never gets an answer (null: every one is answered);
   * its relay (`relay`, what may block it, what a start comes to), its device gate,
   * how this browser is in (`via`: one in only through the open device gate is refused the PC's account, as
   * apps/host/routes/dispatch.ts refuses it), whether it is paired and its pairing cookie sticks, and whether its health answers
   */
  let pc: {
    account: string | null; enrolling: boolean; relayError: { status: number; code: string } | null; statusDown: boolean; offer: string; hang: string | null;
    relay: "on" | "off"; blocked: "serve_only" | null; start: "ok" | "off" | "broken";
    gate: "open" | "closed"; via: "open" | "loopback" | "device"; paired: boolean; cookieSticks: boolean; healthDown: boolean;
    role: "drive" | "watch";
    healthId?: string | null;
  };
  let signedIn: string | null;
  /** which sign-in of that account is stored: a sign-in again, or another one, stores the next */
  let signInNo: number;
  /** whether the account service admits this PC in one press (a fresh two-step sign-in), and what the PC answers the press with */
  /** `refusal`: the code the account service refuses a press with while `admits` is false */
  let onePress: { admits: boolean; remoteAdmitted: boolean; pcStatus: number; opensAll: boolean; refusal: string };
  let admitted: string[];
  let asked: { path: string }[];
  let directory: string[];
  let hidden: boolean;
  let tab: Page["window"]["sessionStorage"];
  let restore: (() => void)[];
  let puts: string[];
  /** what the account service answers a PUT with instead of listing the PC; null: it lists it */
  let putRefusal: AccountServiceError | null;
  /** optional DirectoryPc returned by putPc (null: returns void as an older fake) */
  let putReturn: { unconfirmed?: boolean; added_at?: string; asking_until?: string | null; listing_id?: string } | null;
  /** optional listing_id attached to directory snapshot rows */
  let listingIdNow: string | undefined;
  /** optional hook invoked at each listAllPcs snapshot read */
  let onListAll: (() => void) | null;
  /** epoch ms timestamp of the directory row's invited_at/added_at (null: current fake time) */
  let invitedAtNow: number | null;
  /** optional forced return value for refreshPc (null: default listing-bound behavior) */
  let refreshOutcome: "refreshed" | "changed" | "legacy" | null;
  /** the PCs the account lists, as GET /v1/pcs answers; null: none until putPc records one */
  let listedNow: string[] | null;
  /** unconfirmed PCs in the same directory snapshot (used by listAllPcs when non-empty) */
  let unconfirmedNow: string[];
  let held: { listPcs: Promise<void> | null; putPc: Promise<void> | null; session: Promise<void> | null; relay: Promise<void> | null; start: Promise<void> | null; press: Promise<void> | null; health: Promise<void> | null };
  /** the account service; `bound` is the account of the one sign-in it acts for (forSignIn), which refuses once another is stored */
  const service = (bound?: string, boundSignIn?: string): AccountService => {
    const mine = (): void => { if (bound !== undefined && (signedIn !== bound || (boundSignIn !== undefined && boundSignIn !== `r-${signInNo}`))) throw new SignedOutError(); };
    const rowOf = (id: string, unconfirmed?: boolean) => {
      const stamp = new Date(invitedAtNow ?? Date.now()).toISOString();
      return {
        server_id: id, label: "desk", added_at: stamp, invited_at: stamp, last_seen_at: null, public_key: null, relay: null, new_until: null, admitted_at: null,
        ...(unconfirmed ? { unconfirmed: true } : {}),
        ...(listingIdNow === undefined ? {} : { listing_id: listingIdNow }),
      };
    };
    return {
      listPcs: async () => { mine(); await held.listPcs; return (listedNow ?? []).map((id) => rowOf(id)); },
      listAllPcs: async () => { mine(); onListAll?.(); await held.listPcs; return [...(listedNow ?? []).map((id) => rowOf(id)), ...unconfirmedNow.map((id) => rowOf(id, true))]; },
      refreshPc: async (id: string, listingId: string | undefined) => {
        mine(); directory.push("refreshPc");
        if (refreshOutcome !== null) return refreshOutcome;
        const present = (listedNow ?? []).includes(id) || unconfirmedNow.includes(id);
        if (!present || (listingId !== undefined && listingIdNow !== undefined && listingId !== listingIdNow)) return "changed";
        invitedAtNow = Date.now();
        return "refreshed";
      },
      putPc: async (id: string) => {
        mine(); directory.push("putPc"); puts.push(`${signedIn}/${id}`); await held.putPc;
        if (putRefusal !== null) throw putRefusal;
        if (listedNow === null && unconfirmedNow.length === 0) {
          listedNow = [id];
          invitedAtNow = Date.now();
        }
        if (putReturn === null) return null;
        return {
          server_id: id, label: "desk", added_at: putReturn.added_at ?? new Date(Date.now()).toISOString(),
          last_seen_at: null, public_key: null, relay: null, new_until: null, admitted_at: null,
          ...(putReturn.unconfirmed === undefined ? {} : { unconfirmed: putReturn.unconfirmed }),
          ...(putReturn.asking_until === undefined ? {} : { asking_until: putReturn.asking_until }),
          ...(putReturn.listing_id === undefined ? {} : { listing_id: putReturn.listing_id }),
        };
      },
      deletePc: async () => { mine(); directory.push("deletePc"); },
      admitPc: async () => { mine(); admitted.push(signedIn ?? ""); if (!onePress.admits) throw new AccountServiceError(403, onePress.refusal, "The sign-in was refused"); return { account: signedIn, new_until: new Date(at + 86_400_000).toISOString() }; },
      session: async () => { await held.session; return signedIn === null ? undefined : { account: signedIn, refresh_token: `r-${signInNo}` }; },
      forSignIn: (session: { account: string; refresh_token?: string }) => service(session.account, session.refresh_token),
    } as unknown as AccountService;
  };
  const hold = (what: "listPcs" | "putPc" | "session" | "relay" | "start" | "press" | "health"): (() => void) => {
    const gate = Promise.withResolvers<void>();
    held[what] = gate.promise;
    return () => { held[what] = null; gate.resolve(); };
  };

  function useFakeClock(): void {
    jest.useFakeTimers();
    jest.setSystemTime(new Date(at));
  }

  beforeEach(async () => {
    surfaces.clear();
    nextSurface = 0;
    pc = { account: null, enrolling: false, relayError: null, statusDown: false, offer: offerOf(publicKey, "desk"), hang: null, relay: "on", blocked: null, start: "ok", gate: "closed", via: "loopback", paired: false, cookieSticks: true, healthDown: false, role: "drive" };
    signedIn = ACCOUNT;
    signInNo = 0;
    onePress = { admits: false, remoteAdmitted: false, pcStatus: 200, opensAll: true, refusal: "own_sign_in_required" };
    admitted = [];
    asked = [];
    directory = [];
    puts = [];
    putRefusal = null;
    putReturn = null;
    listingIdNow = undefined;
    onListAll = null;
    invitedAtNow = null;
    refreshOutcome = null;
    listedNow = null;
    unconfirmedNow = [];
    held = { listPcs: null, putPc: null, session: null, relay: null, start: null, press: null, health: null };
    page = openPage();
    tab = page.window.sessionStorage;
    hidden = false;
    Object.defineProperty(page.window.document, "hidden", { configurable: true, get: () => hidden });
    locationDescriptor = Object.getOwnPropertyDescriptor(globalThis, "location");
    Object.defineProperty(globalThis, "location", { configurable: true, value: page.window.location });
    const answer = async (input: RequestInfo | URL): Promise<Response> => {
      const url = new URL(String(input instanceof Request ? input.url : input), "http://localhost");
      const path = url.pathname;
      asked.push({ path });
      if (pc.hang === path) { pc.hang = null; return new Promise<Response>(() => {}); }
      if (path === "/api/account/status" && pc.via === "open") return Response.json({ error: { code: "owner_only", message: "Manage the account from this PC itself, or from a paired device." } }, { status: 403 });
      if (path === "/api/relay") await held.relay;
      if (path === "/api/relay/start") await held.start;
      if (path === "/api/account/status" && pc.statusDown) return Response.json({ error: { code: "internal", message: "restarting" } }, { status: 503 });
      if (path === "/api/account/status") return Response.json({ account: pc.account, unlinked: [], removals: [], adds: [], blocked: [], enrolling: pc.enrolling });
      if (path === "/api/relay/start" && pc.start === "broken") return Response.json({ error: { code: "internal", message: "broken" } }, { status: 500 });
      if (path === "/api/relay/start" && pc.start === "off") return Response.json({ phase: "off", relay: "wss://relay.ovis.sh", app: "https://app.ovis.sh", sessions: 0, blocked: null, error: null });
      if (path === "/api/relay/start") {
        if (pc.blocked === null) pc.relay = "on";
        return Response.json({ phase: pc.relay === "on" ? "connecting" : "off", relay: "wss://relay.ovis.sh", app: "https://app.ovis.sh", sessions: 0, blocked: pc.blocked, error: null }, { status: pc.blocked === null ? 200 : 409 });
      }
      if (path === "/api/account/relay-account" && onePress.admits) return new Response(null, { status: 204 });
      if (path === "/api/account/one-press") {
        await held.press;
        if (onePress.pcStatus !== 200) return Response.json({ error: { code: "not_found", message: "no such route" } }, { status: onePress.pcStatus });
        if (!onePress.admits && !onePress.remoteAdmitted) return Response.json({ error: { code: "no_admission", message: "none" } }, { status: 404 });
        pc.account = ACCOUNT;
        return Response.json({ account: ACCOUNT });
      }
      if (path === "/api/health") await held.health;
      if (path === "/api/health" && pc.healthDown) return Response.json({ error: { code: "internal", message: "restarting" } }, { status: 503 });
      if (path === "/api/health") {
        const id = pc.healthId === undefined ? decodeOffer(pc.offer)!.server_id : pc.healthId;
        return Response.json({ security: { pairing_gate: pc.gate, token_configured: false }, auth: { required: false, authenticated: true, via: pc.via, role: pc.role }, web_ui: { boot_id: "boot", revision: null, ...(id === null ? {} : { server_id: id }) } });
      }
      if (path === "/api/relay") {
        if (pc.relayError !== null) return Response.json({ error: { code: pc.relayError.code, message: "refused" } }, { status: pc.relayError.status });
        const offer = decodeOffer(pc.offer)!;
        return Response.json({
          phase: pc.relay === "on" ? "online" : "off",
          relay: offer.relay,
          app: "https://app.ovis.sh",
          sessions: 0,
          blocked: null,
          error: null,
          server_id: offer.server_id,
          public_key: offer.server_public_key,
          name: offer.name ?? null,
        });
      }
      if (path === "/api/devices") return Response.json({ devices: pc.paired ? [{ id: "dev_1", label: "this browser", current: true }] : [] });
      if (path === "/api/devices/pair/start") return Response.json({ code: "123456", expires_at: at + 60_000 });
      if (path === "/api/devices/pair") { pc.paired = pc.cookieSticks; if (pc.paired) pc.via = "device"; return Response.json({ ok: true }); }
      return Response.json({ error: { code: "not_found", message: "no such route" } }, { status: 404 });
    };
    setTransport({ ...nativeTransport, fetch: answer });
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(answer as typeof fetch);
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    restore = [() => fetchSpy.mockRestore(), () => warn.mockRestore()];
    // Finish the page's initial load before counting application timers.
    await page.window.happyDOM.waitUntilComplete();
    useFakeClock();
  });
  afterEach(async () => {
    jest.useRealTimers();
    await page.close();
    setTransport(nativeTransport);
    for (const undo of restore) undo();
    if (locationDescriptor) Object.defineProperty(globalThis, "location", locationDescriptor);
    else Reflect.deleteProperty(globalThis, "location");
  });

  const unbound = (): AccountService => service();
  const settle = async (): Promise<void> => { await act(async () => { for (let turn = 0; turn < 200; turn++) await Promise.resolve(); }); };
  const advance = async (ms: number): Promise<void> => { await act(async () => { await jest.advanceTimersByTimeAsync(ms); }); await settle(); };
  // The same page can show this action in welcome and Settings at once. Each copy can leave independently.
  const renderSurfaces = () => page.render([...surfaces].map(([surface, node]) => createPortal(node, surface, surface.id)));
  async function draw(node: ReactNode): Promise<HTMLDivElement> {
    const surface = page.container.ownerDocument.createElement("div");
    surface.id = `copy-${nextSurface++}`;
    page.container.after(surface);
    surfaces.set(surface, node);
    await renderSurfaces();
    return surface;
  }
  async function remove(surface: HTMLDivElement): Promise<void> {
    surfaces.delete(surface);
    await renderSurfaces();
    surface.remove();
  }
  const mount = (signedInAs: string | null = null, adds = true): Promise<HTMLDivElement> => {
    let fresh = signedInAs === null ? null : { account: signedInAs, adds };
    const signedInHere = (): { account: string; adds: boolean } | null => { const taken = fresh; fresh = null; return taken; };
    return draw(createElement(SettingsProvider, { children: createElement(AddThisPc, { service: unbound, signedInHere, opensAll: () => onePress.opensAll }) }));
  };
  const words = (surface: HTMLDivElement): string => [...surface.querySelectorAll("p")].map((node) => node.textContent ?? "").join("\n");
  /** A button as these tests name it: the relay-off offer reads like the plain one, and is told apart by its mark. */
  const named = (node: HTMLButtonElement): string => `${node.textContent}${node.dataset.relay === "off" ? " (relay off)" : ""}`;
  const press = async (surface: HTMLDivElement, label: string): Promise<void> => {
    const matches = [...surface.querySelectorAll("button")].filter((node) => named(node) === label);
    const [button] = matches;
    if (!button || matches.length !== 1) throw new Error(`Expected one button named ${label}, found ${matches.length}`);
    await act(async () => { button.click(); });
  };
  const buttons = (surface: HTMLDivElement): string[] => [...surface.querySelectorAll("button")].map(named);
  const relayReads = (): number => asked.filter((request) => request.path === "/api/relay").length;
  const healthReads = (): number => asked.filter((request) => request.path === "/api/health").length;
  const pressPolls = (): number => asked.filter((request) => request.path === "/api/account/one-press").length;
  const show = async (value: boolean): Promise<void> => { hidden = value; await act(async () => { page.window.document.dispatchEvent(new page.window.Event("visibilitychange")); }); };
  const waitingFrom = async (): Promise<HTMLDivElement> => {
    const renderer = await mount();
    await press(renderer, "Add this PC to my account");
    return renderer;
  };

  test("asks for a name of its own when another PC of the account is already called this, lists nothing until then, then lists it under the name given", async () => {
    listedNow = [OTHER_SERVER];
    const renderer = await mount();
    await press(renderer, "Add this PC to my account");
    expect(puts).toEqual([]);
    const field = renderer.querySelector<HTMLInputElement>("form input");
    expect(field?.value).toBe("desk");
    expect(renderer.querySelector("form label")?.textContent).toContain("already called desk");
    expect(renderer.querySelector<HTMLButtonElement>('form button[type="submit"]')?.disabled).toBe(true);
    await page.type(field!, "desk at home");
    await press(renderer, "Add this PC to my account");
    expect(puts).toEqual([`${ACCOUNT}/${SERVER}`]);
    expect(words(renderer)).toContain("choose Add on desk at home");
  });

  test("after the press it says what to do on any signed-in device, and keeps the wait for a reload", async () => {
    const renderer = await waitingFrom();
    expect(words(renderer)).toContain("On another device of your account, choose Add on desk.");
    expect(words(renderer)).toContain("On another device of your account, choose Add on desk.");
    expect(buttons(renderer)).toEqual(["Stop waiting"]);
    expect(directory).toEqual(["putPc"]);
    expect(JSON.parse(tab.getItem(MARKER)!)).toEqual({ name: "desk", until: at + WAITING_MS, serverId: SERVER, account: ACCOUNT, listedAt: at });
  });

  test("one press: when the account service admits this PC, the press adds it with no digits and no wait", async () => {
    onePress.admits = true;
    const renderer = await waitingFrom();
    expect(words(renderer)).toContain("Added");
    expect(words(renderer)).not.toContain("On another device of your account, choose Add on desk.");
    expect([directory, admitted]).toEqual([["putPc"], [ACCOUNT]]);
    expect(asked.map((request) => request.path)).toContain("/api/account/one-press");
    expect(tab.getItem(MARKER)).toBeNull();
    await advance(REOPEN_MS);
    expect(relayReads()).toBe(1);
  });

  test("a one press that answers after its attempt was given up clears no wait a newer attempt owns", async () => {
    onePress.admits = true;
    const release = hold("press");
    const renderer = await mount(ACCOUNT);
    await advance(ADDING_MS);
    expect(buttons(renderer)).toEqual(["Add this PC to my account"]);
    // a newer press waits with digits: its wait is kept
    onePress.admits = false;
    listedNow = null;
    await press(renderer, "Add this PC to my account");
    expect(tab.getItem(MARKER)).not.toBeNull();
    onePress.pcStatus = 200;
    await act(async () => { release(); });
    expect(tab.getItem(MARKER)).not.toBeNull();
    expect(words(renderer)).toContain("On another device of your account, choose Add on desk.");
  });

  test("PADD-5: a one-press success tells its owner once, so the account's list is read again", async () => {
    onePress.admits = true;

    let told = 0;
    const renderer = await draw(createElement(SettingsProvider, { children: createElement(AddThisPc, { service: unbound, signedInHere: () => null, onListed: () => { told++; }, opensAll: () => onePress.opensAll }) }));
    await press(renderer, "Add this PC to my account");
    expect(words(renderer)).toContain("Added");
    expect(told).toBe(1);
  });

  test("a device-code sign-in waits for another device to press Add and takes the admission via POST /api/account/one-press", async () => {
    const renderer = await waitingFrom();
    expect([directory, admitted]).toEqual([["putPc"], [ACCOUNT]]);
    expect(asked.map((request) => request.path)).not.toContain("/api/account/one-press");
    expect(words(renderer)).toContain("On another device of your account, choose Add on desk.");
    await advance(ADDED_POLL_MS);
    expect(pressPolls()).toBe(1);
    expect(buttons(renderer)).toEqual(["Stop waiting"]);
    onePress.remoteAdmitted = true;
    await advance(ADDED_POLL_MS);
    expect(pressPolls()).toBe(2);
    expect(words(renderer)).toContain("Added");
    expect(buttons(renderer)).toEqual([]);
    expect(tab.getItem(MARKER)).toBeNull();
  });

  describe("sign in again from the wait", () => {
    const WAIT = "On another device of your account, choose Add on desk.";
    const OFFER = "Sign in again now to add it right away.";
    /**
     * this page's own sign-in again, as these tests make it: `comes` says what the fresh sign-in comes to (a two-step
     * one or a plain one stored in the old one's place, another account's stored nowhere, a failure, no end yet, a
     * two-step one held until `release`, or a two-step one that another sign-in of the account replaces at once)
     */
    let comes: "two-step" | "plain" | "other" | "fail" | "open" | "held" | "replaced";
    let calls: { account: string; signal: AbortSignal }[];
    let installs: number;
    let release: () => void;
    /** stores the fresh sign-in in the old one's place, only while it is still wanted at that write */
    const install = (wanted: () => boolean): AccountSession | null => {
      if (!wanted()) return null;
      installs++;
      signInNo++;
      return { account: ACCOUNT, refresh_token: `r-${signInNo}` } as AccountSession;
    };
    const signInAgain: SignInAgain = (from, { signal, wanted }) => {
      calls.push({ account: from.account, signal });
      switch (comes) {
        case "two-step": onePress.admits = true; return Promise.resolve(install(wanted));
        case "plain": return Promise.resolve(install(wanted));
        case "other": return Promise.resolve(null);
        case "fail": return Promise.reject(new Error("no sign-in"));
        case "open": return new Promise<AccountSession | null>((_, reject) => signal.addEventListener("abort", () => reject(new DOMException("cancelled", "AbortError"))));
        case "held": return new Promise<AccountSession | null>((done) => { release = () => { onePress.admits = true; done(install(wanted)); }; });
        case "replaced": {
          onePress.admits = true;
          const fresh = install(wanted);
          signInNo++;
          return Promise.resolve(fresh);
        }
      }
    };
    const waitingWithOffer = async (): Promise<HTMLDivElement> => {

      const renderer = await draw(createElement(SettingsProvider, { children: createElement(AddThisPc, { service: unbound, signedInHere: () => null, opensAll: () => onePress.opensAll, signInAgain }) }));
      await press(renderer, "Add this PC to my account");
      return renderer;
    };
    beforeEach(() => { comes = "two-step"; calls = []; installs = 0; });
    const pressedOnce = (renderer: HTMLDivElement): void => {
      expect(admitted).toEqual([ACCOUNT]);
      expect(asked.map((request) => request.path)).not.toContain("/api/account/one-press");
      expect(words(renderer)).not.toContain("Added");
    };

    test("Stop waiting in another copy of the screen while the sign-in is out: the fresh sign-in is not stored and nothing is pressed", async () => {
      comes = "held";
      const renderer = await waitingWithOffer();
      const other = await mount();
      expect(buttons(other)).toEqual(["Stop waiting"]);
      await press(renderer, "Sign in again");
      await press(other, "Stop waiting");
      await act(async () => { release(); });
      expect(installs).toBe(0);
      pressedOnce(renderer);
    });

    test("Stop waiting in another copy before Sign in again is pressed here: no sign-in starts, nothing is stored or pressed", async () => {
      const renderer = await waitingWithOffer();
      const other = await mount();
      await press(other, "Stop waiting");
      // this copy has not polled since: it still shows the offer, and the press finds the wait gone
      await press(renderer, "Sign in again");
      await settle();
      expect(installs).toBe(0);
      pressedOnce(renderer);
      expect(words(renderer)).not.toContain("Added");
      expect(buttons(renderer)).not.toContain("Sign in again");
    });

    test("a screen closed while its sign-in again is out stores nothing and presses nothing", async () => {
      comes = "held";
      const renderer = await waitingWithOffer();
      await press(renderer, "Sign in again");
      await remove(renderer);
      await act(async () => { release(); });
      expect(installs).toBe(0);
      // the screen is gone: what reached the service and the PC says it all (only the first, refused press)
      expect(admitted).toEqual([ACCOUNT]);
      expect(asked.map((request) => request.path)).not.toContain("/api/account/one-press");
    });

    test("another sign-in of the account stored after the fresh one: the retry presses with no sign-in but the fresh one", async () => {
      comes = "replaced";
      const renderer = await waitingWithOffer();
      await press(renderer, "Sign in again");
      expect(installs).toBe(1);
      pressedOnce(renderer);
      expect(words(renderer)).toContain("This PC was not added in one press.");
      expect(buttons(renderer)).toEqual(["Add this PC to my account"]);
    });

    test("the address answers for another PC once the sign-in is back: nothing is listed or pressed for that PC", async () => {
      comes = "held";
      const renderer = await waitingWithOffer();
      await press(renderer, "Sign in again");
      pc.offer = offerOf(otherKey, "other");
      await act(async () => { release(); });
      expect(puts).toEqual([`${ACCOUNT}/${SERVER}`]);
      pressedOnce(renderer);
      expect(buttons(renderer)).toEqual(["Add this PC to my account"]);
    });

    test("a listing refused for an old sign-in with no key offers Sign in again here, then lists and adds with the fresh one", async () => {
      putRefusal = new AccountServiceError(403, "session_not_fresh", "Sign in again on this device first");

      const renderer = await draw(createElement(SettingsProvider, { children: createElement(AddThisPc, { service: unbound, signedInHere: () => null, opensAll: () => onePress.opensAll, signInAgain }) }));
      await press(renderer, "Add this PC to my account");
      expect(words(renderer)).toContain("Sign in again to add it: your sign-in is more than ten minutes old.");
      expect(words(renderer)).not.toContain("This PC could not be listed in your account. Try again.");
      expect(buttons(renderer)).toEqual(["Sign in again"]);
      expect(admitted).toEqual([]);
      // the fresh sign-in lists the PC, and its one press adds it
      putRefusal = null;
      await press(renderer, "Sign in again");
      expect(calls.map((call) => call.account)).toEqual([ACCOUNT]);
      expect(installs).toBe(1);
      expect(puts).toEqual([`${ACCOUNT}/${SERVER}`, `${ACCOUNT}/${SERVER}`]);
      expect(admitted).toEqual([ACCOUNT]);
      expect(words(renderer)).toContain("Added");
    });

    test("a Sign in again for a refused listing that does not finish says so and offers it again", async () => {
      putRefusal = new AccountServiceError(403, "session_not_fresh", "Sign in again on this device first");
      comes = "fail";

      const renderer = await draw(createElement(SettingsProvider, { children: createElement(AddThisPc, { service: unbound, signedInHere: () => null, opensAll: () => onePress.opensAll, signInAgain }) }));
      await press(renderer, "Add this PC to my account");
      await press(renderer, "Sign in again");
      expect(words(renderer)).toContain("The sign-in did not finish. Try again.");
      expect(buttons(renderer)).toEqual(["Sign in again"]);
      expect(puts).toEqual([`${ACCOUNT}/${SERVER}`]);
    });

    test("a one press refused for the sign-in itself offers to sign in again, beside Stop waiting", async () => {
      const renderer = await waitingWithOffer();
      expect(words(renderer)).toContain(WAIT);
      expect(words(renderer)).toContain(OFFER);
      expect(buttons(renderer)).toEqual(["Sign in again", "Stop waiting"]);
      expect(calls).toEqual([]);
    });

    test("a fresh two-step sign-in adds the PC in one press, under the same account", async () => {
      const renderer = await waitingWithOffer();
      await press(renderer, "Sign in again");
      expect(calls.map((call) => call.account)).toEqual([ACCOUNT]);
      expect(admitted).toEqual([ACCOUNT, ACCOUNT]);
      expect(asked.map((request) => request.path)).toContain("/api/account/one-press");
      expect(words(renderer)).toContain("Added");
      expect(tab.getItem(MARKER)).toBeNull();
    });

    const NO_TWO_STEP = "This sign-in has no two-step sign-in.";
    const SCAN_QR = "Scan this PC's QR code with your phone to add it.";
    const TURN_ON = "To add it in one press, turn on two-step sign-in with your sign-in provider and sign in again.";

    test("a stale own sign-in offers Sign in again in place without entering a dead wait", async () => {
      onePress.refusal = "session_not_fresh";
      const renderer = await waitingWithOffer();
      expect(admitted).toEqual([ACCOUNT]);
      expect(words(renderer)).not.toContain(WAIT);
      expect(words(renderer)).toContain("Sign in again to add it: your sign-in is more than ten minutes old.");
      expect(buttons(renderer)).toEqual(["Sign in again"]);
      expect(tab.getItem(MARKER)).toBeNull();
      await press(renderer, "Sign in again");
      expect(words(renderer)).toContain("Added");
    });

    test("a sign-in without two-step shows QR recovery without entering a dead wait", async () => {
      onePress.refusal = "two_step_required";
      const renderer = await waitingWithOffer();
      expect(admitted).toEqual([ACCOUNT]);
      expect(words(renderer)).not.toContain(WAIT);
      expect(words(renderer)).toContain(`${NO_TWO_STEP} ${SCAN_QR} ${TURN_ON}`);
      expect(words(renderer)).not.toContain(OFFER);
      expect(buttons(renderer)).toEqual(["Add this PC to my account"]);
      expect(tab.getItem(MARKER)).toBeNull();
      expect(calls).toEqual([]);
    });

    test.each([
      ["still refused as not fresh", "session_not_fresh", `Sign in again to add it: your sign-in is more than ten minutes old. ${SCAN_QR}`],
      ["found to have no two-step", "two_step_required", `${NO_TWO_STEP} ${SCAN_QR} ${TURN_ON}`],
      ["past the daily cap", "pc_add_cap", `This PC was not added in one press. ${SCAN_QR}`],
    ] as const)("a fresh sign-in that is %s leaves the wait with no second offer, and says what works", async (_case, refusal, said) => {
      comes = "plain";
      const renderer = await waitingWithOffer();
      onePress.refusal = refusal;
      await press(renderer, "Sign in again");
      expect(admitted).toEqual([ACCOUNT, ACCOUNT]);
      expect(words(renderer)).not.toContain(WAIT);
      expect(words(renderer)).toContain(said);
      expect(words(renderer)).not.toContain(OFFER);
      expect(buttons(renderer)).toEqual(["Add this PC to my account"]);
      expect(tab.getItem(MARKER)).toBeNull();
    });

    test("another account's sign-in adds nothing: the plain wait goes on", async () => {
      comes = "other";
      const renderer = await waitingWithOffer();
      await press(renderer, "Sign in again");
      expect(admitted).toEqual([ACCOUNT]);
      expect(words(renderer)).toContain(WAIT);
      expect(words(renderer)).not.toContain(OFFER);
      expect(buttons(renderer)).toEqual(["Stop waiting"]);
    });

    test("a failed sign-in adds nothing: the plain wait goes on, and the failure is said", async () => {
      comes = "fail";
      const failed = await waitingWithOffer();
      await press(failed, "Sign in again");
      expect(admitted).toEqual([ACCOUNT]);
      expect(words(failed)).toContain(WAIT);
      expect(words(failed)).toContain("The sign-in did not finish. Try again.");
      expect(buttons(failed)).toEqual(["Stop waiting"]);
    });

    test("Stop waiting still stops, also while the sign-in again is under way, which then adds nothing", async () => {
      comes = "open";
      const renderer = await waitingWithOffer();
      await press(renderer, "Sign in again");
      expect(words(renderer)).toContain("Finish signing in in your browser.");
      expect(buttons(renderer)).toEqual(["Cancel", "Stop waiting"]);
      await press(renderer, "Stop waiting");
      expect(calls[0]!.signal.aborted).toBe(true);
      expect(buttons(renderer)).toEqual(["Add this PC to my account"]);
      expect(tab.getItem(MARKER)).toBeNull();
      expect(admitted).toEqual([ACCOUNT]);
    });
  });

  test("a PC whose step-2 switch is off is never tried in one press: shows QR recovery without entering a dead wait", async () => {
    onePress.admits = true;
    onePress.opensAll = false;
    const renderer = await waitingFrom();
    expect(admitted).toEqual([]);
    expect(asked.map((request) => request.path)).not.toContain("/api/account/one-press");
    expect(words(renderer)).toContain("This PC was not added in one press. Scan this PC's QR code with your phone to add it.");
    expect(buttons(renderer)).toEqual(["Add this PC to my account"]);
    expect(tab.getItem(MARKER)).toBeNull();
  });

  test("a PC without the one-press route shows QR recovery without entering a dead wait", async () => {
    onePress.admits = true;
    onePress.pcStatus = 404;
    const renderer = await waitingFrom();
    expect(words(renderer)).toContain("This PC was not added in one press. Scan this PC's QR code with your phone to add it.");
    expect(buttons(renderer)).toEqual(["Add this PC to my account"]);
    expect(tab.getItem(MARKER)).toBeNull();
  });

  test("tells its owner once when the press listed the PC, so the account's list is read again", async () => {
    const told: string[][] = [];
    const onListed = (): void => { told.push([...directory]); };
    const renderer = await draw(createElement(SettingsProvider, { children: createElement(AddThisPc, { service: unbound, signedInHere: () => null, onListed, opensAll: () => onePress.opensAll }) }));
    expect(told).toEqual([]);
    await press(renderer, "Add this PC to my account");
    expect(told).toEqual([["putPc"]]);
    await advance(REOPEN_MS);
    expect(told).toHaveLength(1);
  });

  test("checks this PC's identity while waiting, with no extra directory write or relay read", async () => {
    await waitingFrom();
    expect(healthReads()).toBe(1);
    expect(relayReads()).toBe(1);
    await advance(REOPEN_MS);
    expect(healthReads()).toBeGreaterThanOrEqual(2);
    const afterFirst = healthReads();
    for (let tick = 0; tick < 3; tick++) await advance(REOPEN_MS);
    expect(healthReads()).toBeGreaterThan(afterFirst);
    expect(relayReads()).toBe(1);
    expect(directory).toEqual(["putPc"]);
    expect(new Set(asked.map((request) => request.path))).toEqual(new Set(["/api/account/status", "/api/health", "/api/relay", "/api/account/pc-proof", "/api/account/relay-account", "/api/account/one-press"]));
    expect(asked.filter((request) => request.path === "/api/account/pc-proof").length).toBe(1);
    expect(asked.filter((request) => request.path === "/api/account/relay-account").length).toBe(1);
  });

  test("goes on checking after a refused health attempt, as while Ovis restarts", async () => {
    const renderer = await waitingFrom();
    pc.healthDown = true;
    await advance(REOPEN_MS);
    const down = healthReads();
    pc.healthDown = false;
    await advance(REOPEN_MS);
    expect(healthReads()).toBeGreaterThan(down);
    expect(buttons(renderer)).toEqual(["Stop waiting"]);
  });

  test("checks nothing while the page is hidden, and at once when it shows again", async () => {
    await waitingFrom();
    await show(true);
    await settle();
    for (let tick = 0; tick < 4; tick++) await advance(REOPEN_MS);
    expect(healthReads()).toBe(1);
    await show(false);
    await settle();
    expect(healthReads()).toBeGreaterThanOrEqual(2);
  });

  test("a periodic relist that sees the PC bind during its directory read ends the wait without writing", async () => {
    const renderer = await waitingFrom();
    // The hidden page still relists but neither polls membership nor reopens on its own.
    await show(true);
    const release = hold("listPcs");
    await advance(RELIST_MS);
    expect(relayReads()).toBe(2);

    pc.account = ACCOUNT;
    await act(async () => { release(); });

    expect(directory).toEqual(["putPc"]);
    expect(words(renderer)).toContain("Added");
    expect(buttons(renderer)).toEqual([]);
    expect(tab.getItem(MARKER)).toBeNull();
  });

  test("an Add press finishes without writing if the PC binds during the directory read", async () => {
    const renderer = await mount();
    const release = hold("listPcs");
    await press(renderer, "Add this PC to my account");
    expect(relayReads()).toBe(1);

    pc.account = ACCOUNT;
    await act(async () => { release(); });

    expect(words(renderer)).toContain("Added");
    expect(directory).toEqual([]);
    expect(tab.getItem(MARKER)).toBeNull();
  });

  test("says by itself that the PC is in the account once a device added it, and then asks nothing more", async () => {
    const renderer = await waitingFrom();
    await advance(ADDED_POLL_MS);
    expect(buttons(renderer)).toEqual(["Stop waiting"]);
    pc.account = ACCOUNT;
    await advance(ADDED_POLL_MS);
    expect(words(renderer)).toContain("Added");
    expect(words(renderer)).not.toContain("acct_");
    expect(buttons(renderer)).toEqual([]);
    expect(tab.getItem(MARKER)).toBeNull();
    const before = asked.length;
    await advance(WAITING_MS);
    expect(asked.length).toBe(before);
    expect(jest.getTimerCount()).toBe(0);
    expect(words(renderer)).toContain("Added");
  });

  test("a reloaded tab that was waiting goes on waiting and checks this PC's identity, without a press or a directory write", async () => {
    listedNow = [SERVER];
    invitedAtNow = at - 60_000;
    tab.setItem(MARKER, kept(20 * 60_000, 60_000));
    const renderer = await mount();
    expect(words(renderer)).toContain("choose Add on desk.");
    expect(healthReads()).toBe(1);
    expect(relayReads()).toBe(0);
    expect(directory).toEqual([]);
    // the reload starts no new thirty minutes: the wait ends when the press's would have
    await advance(10 * 60_000);
    expect(words(renderer)).toContain("This PC stopped waiting after 30 minutes.");
  });

  test("a reloaded tab whose wait ran out, or whose marker is not one, offers the button and opens nothing", async () => {
    for (const stale of [kept(WAITING_MS + 1), kept(-60_000), "{", JSON.stringify({ name: 3, until: "soon" }), JSON.stringify({ name: "desk", until: at + 10 * 60_000 })]) {
      tab.setItem(MARKER, stale);
      const renderer = await mount();
      expect(buttons(renderer)).toEqual(["Add this PC to my account"]);
      expect(tab.getItem(MARKER)).toBeNull();
    }
    expect(relayReads()).toBe(0);
  });

  test("a reloaded tab finds the PC added meanwhile and says so", async () => {
    tab.setItem(MARKER, kept(20 * 60_000));
    pc.account = ACCOUNT;
    const renderer = await mount();
    expect(words(renderer)).toContain("Added");
    expect(tab.getItem(MARKER)).toBeNull();
    expect(relayReads()).toBe(0);
  });

  test("a wait kept under another account, or with no sign-in now, is not taken up: the offer, and nothing opened or listed", async () => {
    for (const now of ["acct_someone_else", null]) {
      signedIn = now;
      tab.setItem(MARKER, kept(60_000));
      const renderer = await mount();
      expect(buttons(renderer)).toEqual(["Add this PC to my account"]);
      expect(tab.getItem(MARKER)).toBeNull();
      await advance(RELIST_MS + REOPEN_MS);
    }
    expect(relayReads()).toBe(0);
    expect(directory).toEqual([]);
  });

  test("a wait kept for another PC of the hosted app is not taken up on this one's page", async () => {
    Object.defineProperty(globalThis, "location", { configurable: true, writable: true, value: { pathname: `/s/${OTHER_SERVER}/`, origin: "http://localhost" } });
    tab.setItem(MARKER, kept(60_000));
    const renderer = await mount();
    expect(buttons(renderer)).toEqual(["Add this PC to my account"]);
    expect(tab.getItem(MARKER)).toBeNull();
    await advance(RELIST_MS + REOPEN_MS);
    expect(relayReads()).toBe(0);
    expect(directory).toEqual([]);

    tab.setItem(MARKER, kept(60_000));
    pc.account = ACCOUNT;
    expect((await mount()).childNodes).toHaveLength(0);
  });

  test("a wait kept for this PC of the hosted app goes on, on its own page", async () => {
    listedNow = [SERVER];
    invitedAtNow = at - 60_000;
    Object.defineProperty(globalThis, "location", { configurable: true, writable: true, value: { pathname: `/s/${SERVER}/`, origin: "http://localhost" } });
    tab.setItem(MARKER, kept(60_000));
    expect(buttons(await mount())).toEqual(["Stop waiting"]);
    expect(healthReads()).toBe(1);
  });

  test("an address that now answers for another PC ends the wait kept for the first, with no relay read on that PC and nothing listed", async () => {
    tab.setItem(MARKER, kept(60_000));
    pc.offer = offerOf(otherKey, "laptop");
    const renderer = await mount();
    expect(buttons(renderer)).toEqual(["Add this PC to my account"]);
    expect(tab.getItem(MARKER)).toBeNull();
    // which PC answers was read from its health, which opens nothing
    expect(relayReads()).toBe(0);
    await advance(RELIST_MS + REOPEN_MS);
    expect(relayReads()).toBe(0);
    expect(directory).toEqual([]);
  });

  test("an address that changes PC before the relist ends the wait", async () => {
    listedNow = [SERVER];
    invitedAtNow = at - 60_000;
    tab.setItem(MARKER, kept(60_000));
    pc.offer = offerOf(otherKey, "laptop");
    pc.healthId = SERVER;
    const renderer = await mount();
    expect(buttons(renderer)).toEqual(["Stop waiting"]);
    await advance(RELIST_MS - 60_000);
    expect(buttons(renderer)).toEqual(["Add this PC to my account"]);
    expect(tab.getItem(MARKER)).toBeNull();
    expect(directory).toEqual([]);
  });

  test("a reloaded tab whose address now answers for another PC, already in the account, does not say the PC that waited was added", async () => {
    tab.setItem(MARKER, kept(20 * 60_000));
    pc.offer = offerOf(otherKey, "laptop");
    pc.account = ACCOUNT;
    const renderer = await mount();
    expect(renderer.childNodes).toHaveLength(0);
    expect(tab.getItem(MARKER)).toBeNull();
    expect(relayReads()).toBe(0);
  });

  test("an address that starts answering for another PC of the account under a waiting screen does not say the PC that waited was added", async () => {
    const renderer = await waitingFrom();
    pc.offer = offerOf(otherKey, "laptop");
    pc.account = ACCOUNT;
    await advance(ADDED_POLL_MS);
    expect(renderer.childNodes).toHaveLength(0);
    expect(tab.getItem(MARKER)).toBeNull();
    expect(relayReads()).toBe(1);
    expect(jest.getTimerCount()).toBe(0);
  });

  test("a PC that does not say which PC it is gets no relay read from a wait taken up again, and is not said to be added", async () => {
    tab.setItem(MARKER, kept(60_000));
    pc.healthId = null;
    const renderer = await mount();
    expect(buttons(renderer)).toEqual(["Stop waiting"]);
    await advance(REOPEN_MS);
    expect(relayReads()).toBe(0);
    pc.account = ACCOUNT;
    await advance(ADDED_POLL_MS);
    expect(buttons(renderer)).toEqual(["Stop waiting"]);
    delete pc.healthId;
    await advance(ADDED_POLL_MS);
    expect(words(renderer)).toContain("Added");
  });

  test("on the hosted app's page for the PC, which names it, a PC that does not say which PC it is still checks wait state", async () => {
    listedNow = [SERVER];
    invitedAtNow = at - 60_000;
    Object.defineProperty(globalThis, "location", { configurable: true, writable: true, value: { pathname: `/s/${SERVER}/`, origin: "http://localhost" } });
    tab.setItem(MARKER, kept(60_000));
    pc.healthId = null;
    expect(buttons(await mount())).toEqual(["Stop waiting"]);
    expect(healthReads()).toBe(1);
  });

  test("a PC that joined another account than the one waited under does not say it is in yours", async () => {
    const renderer = await waitingFrom();
    pc.account = "acct_someone_else";
    await advance(ADDED_POLL_MS);
    expect(renderer.childNodes).toHaveLength(0);
    expect(tab.getItem(MARKER)).toBeNull();
    expect(jest.getTimerCount()).toBe(0);

    tab.setItem(MARKER, kept(60_000));
    expect((await mount()).childNodes).toHaveLength(0);
    expect(tab.getItem(MARKER)).toBeNull();
  });

  test("a sign-in that changed under a waiting screen ends the wait before the PC is listed again", async () => {
    const renderer = await waitingFrom();
    signedIn = "acct_someone_else";
    await advance(RELIST_MS);
    expect(buttons(renderer)).toEqual(["Add this PC to my account"]);
    expect(directory).toEqual(["putPc"]);
    expect(tab.getItem(MARKER)).toBeNull();
  });

  test("lists the PC again nine minutes after it was last listed, also across a reload", async () => {
    listedNow = [SERVER];
    invitedAtNow = at - 8 * 60_000;
    listingIdNow = "listing-relist-1";
    tab.setItem(MARKER, kept(8 * 60_000));
    await mount();
    expect(directory).toEqual([]);
    await advance(60_000 - 1);
    expect(directory).toEqual([]);
    await advance(1);
    expect(directory).toEqual(["refreshPc"]);
    expect(JSON.parse(tab.getItem(MARKER)!).listedAt).toBe(at + 60_000);
    await advance(RELIST_MS - 1);
    expect(directory).toEqual(["refreshPc"]);
    await advance(1);
    expect(directory).toEqual(["refreshPc", "refreshPc"]);
  });

  test("a reloaded tab whose listing is already due lists the PC at once", async () => {
    listedNow = [SERVER];
    invitedAtNow = at - (9 * 60_000 + 30_000);
    listingIdNow = "listing-due-1";
    tab.setItem(MARKER, kept(20 * 60_000, 9 * 60_000 + 30_000));
    await mount();
    await advance(0);
    expect(directory).toEqual(["refreshPc"]);
    expect(JSON.parse(tab.getItem(MARKER)!).listedAt).toBe(Date.now());
  });

  test("a listing that failed is tried again with the next reopen, not nine minutes later", async () => {
    await waitingFrom();
    pc.relayError = { status: 503, code: "internal" };
    await advance(RELIST_MS);
    expect(directory).toEqual(["putPc"]);
    pc.relayError = null;
    await advance(REOPEN_MS);
    expect(directory).toEqual(["putPc", "refreshPc"]);
  });

  test("a reloaded tab whose PC does not answer yet asks again and then goes on waiting", async () => {
    listedNow = [SERVER];
    invitedAtNow = at - 60_000;
    tab.setItem(MARKER, kept(60_000));
    pc.statusDown = true;
    const renderer = await mount();
    expect(renderer.childNodes).toHaveLength(0);
    expect(tab.getItem(MARKER)).not.toBeNull();
    await advance(ADDED_POLL_MS);
    expect(renderer.childNodes).toHaveLength(0);
    pc.statusDown = false;
    await advance(ADDED_POLL_MS);
    expect(buttons(renderer)).toEqual(["Stop waiting"]);
    expect(healthReads()).toBe(1);
  });

  test("a PC that does not answer on a page with no wait kept is not asked again", async () => {
    pc.statusDown = true;
    const renderer = await mount();
    expect(jest.getTimerCount()).toBe(0);
    expect(renderer.childNodes).toHaveLength(0);
  });

  test("a PC already in the signed-in account shows Added without opening or listing", async () => {
    pc.account = ACCOUNT;
    const renderer = await mount();
    expect(words(renderer)).toContain("Added");
    expect(buttons(renderer)).toEqual([]);
    expect(relayReads()).toBe(0);
    expect(directory).toEqual([]);
  });

  test.each(["acct_other", null])("a bound PC shows no add status when signed in as %s", async (account) => {
    pc.account = ACCOUNT;
    signedIn = account;
    const renderer = await mount();
    expect(renderer.childNodes).toHaveLength(0);
  });

  test("stops after 30 minutes, and Keep waiting starts another 30", async () => {
    const renderer = await waitingFrom();
    await advance(WAITING_MS - 1);
    expect(buttons(renderer)).toEqual(["Stop waiting"]);
    await advance(1);
    expect(words(renderer)).toBe("This PC stopped waiting after 30 minutes.");
    expect(buttons(renderer)).toEqual(["Keep waiting"]);
    expect(tab.getItem(MARKER)).toBeNull();
    expect(jest.getTimerCount()).toBe(0);
    const stopped = asked.length;
    await advance(WAITING_MS);
    expect(asked.length).toBe(stopped);

    listedNow = null;
    await press(renderer, "Keep waiting");
    expect(buttons(renderer)).toEqual(["Stop waiting"]);
    expect(JSON.parse(tab.getItem(MARKER)!)).toEqual({ name: "desk", until: Date.now() + WAITING_MS, serverId: SERVER, account: ACCOUNT, listedAt: Date.now() });
    const checked = healthReads();
    await advance(REOPEN_MS);
    expect(healthReads()).toBeGreaterThan(checked);
  });

  test("a page hidden through the end of its 30 minutes reopens nothing when it shows again", async () => {
    const renderer = await waitingFrom();
    await show(true);
    await advance(WAITING_MS);
    const opened = relayReads();
    await show(false);
    await settle();
    expect(relayReads()).toBe(opened);
    expect(buttons(renderer)).toEqual(["Keep waiting"]);
  });

  test("Stop waiting returns to the offer, forgets the wait and checks nothing more", async () => {
    const renderer = await waitingFrom();
    await press(renderer, "Stop waiting");
    expect(buttons(renderer)).toEqual(["Add this PC to my account"]);
    expect(tab.getItem(MARKER)).toBeNull();
    expect(jest.getTimerCount()).toBe(0);
    const stopped = asked.length;
    await advance(REOPEN_MS * 2);
    expect(asked.length).toBe(stopped);
  });

  test("a sign-in that just finished here lists the PC once and waits, with no press", async () => {
    const renderer = await mount(ACCOUNT);
    expect(words(renderer).split("\n")[0]).toBe("On another device of your account, choose Add on desk.");
    expect(words(renderer)).toContain("choose Add on desk.");
    expect(buttons(renderer)).toEqual(["Stop waiting"]);
    expect(directory).toEqual(["putPc"]);
    expect(puts).toEqual([`${ACCOUNT}/${SERVER}`]);
    expect(relayReads()).toBe(1);
    expect(JSON.parse(tab.getItem(MARKER)!)).toEqual({ name: "desk", until: at + WAITING_MS, serverId: SERVER, account: ACCOUNT, listedAt: at });
    // the wait is the pressed one's: checked periodically, and the relay was never asked to start
    const checked = healthReads();
    await advance(REOPEN_MS);
    expect(healthReads()).toBeGreaterThan(checked);
    expect(asked.some((request) => request.path === "/api/relay/start")).toBe(false);
    expect(directory).toEqual(["putPc"]);
  });

  test("the wait a sign-in began is the pressed one's: it stops after 30 minutes, pauses under a hidden page and is listed again", async () => {
    const renderer = await mount(ACCOUNT);
    const before = healthReads();
    await show(true);
    await settle();
    for (let tick = 0; tick < 4; tick++) await advance(REOPEN_MS);
    expect(healthReads()).toBe(before);
    await show(false);
    await settle();
    expect(healthReads()).toBeGreaterThan(before);
    await advance(RELIST_MS - 4 * REOPEN_MS);
    expect(directory).toEqual(["putPc", "refreshPc"]);
    await advance(WAITING_MS);
    expect(buttons(renderer)).toEqual(["Keep waiting"]);
    expect(tab.getItem(MARKER)).toBeNull();
    const after = healthReads();
    await advance(REOPEN_MS * 2);
    expect(healthReads()).toBe(after);
  });

  test("a request another device of the account denied ends the wait: not added, not listed again, and asked anew only by a press", async () => {
    listedNow = [SERVER];
    const renderer = await mount(ACCOUNT);
    expect(buttons(renderer)).toEqual(["Stop waiting"]);
    await advance(REOPEN_MS);
    expect(buttons(renderer)).toEqual(["Stop waiting"]);
    // Deny on the phone removed the listing
    listedNow = [];
    await advance(REOPEN_MS);
    expect(words(renderer)).toContain("Another device of your account declined adding this PC.");
    expect(buttons(renderer)).toEqual(["Add this PC to my account"]);
    expect(tab.getItem(MARKER)).toBeNull();
    await advance(RELIST_MS);
    expect(directory).toEqual(["putPc"]);
    await press(renderer, "Add this PC to my account");
    expect(directory).toEqual(["putPc", "putPc"]);
  });

  test("a sign-in that was already there lists nothing by itself: the offer and its button", async () => {
    const renderer = await mount();
    expect(buttons(renderer)).toEqual(["Add this PC to my account"]);
    await advance(RELIST_MS);
    expect(relayReads()).toBe(0);
    expect(directory).toEqual([]);
  });

  test("a sign-in that just finished is taken once: a later mount of the screen offers the button", async () => {
    let fresh: { account: string; adds: boolean } | null = { account: ACCOUNT, adds: true };
    const signedInHere = (): { account: string; adds: boolean } | null => { const taken = fresh; fresh = null; return taken; };
    for (const expected of [["Stop waiting"], ["Add this PC to my account"]]) {
      tab.clear();

      const renderer = await draw(createElement(SettingsProvider, { children: createElement(AddThisPc, { service: unbound, signedInHere, opensAll: () => onePress.opensAll }) }));
      expect(buttons(renderer)).toEqual(expected);
      await remove(renderer);
    }
    expect(directory).toEqual(["putPc"]);
  });

  test("a sign-in that just finished on a PC already in that account shows Added and lists nothing", async () => {
    pc.account = ACCOUNT;
    const renderer = await mount(ACCOUNT);
    expect(words(renderer)).toContain("Added");
    expect(buttons(renderer)).toEqual([]);
    expect(relayReads()).toBe(0);
    expect(directory).toEqual([]);
  });

  test("a sign-in replaced by another before the screen read it lists nothing under the other", async () => {
    signedIn = "acct_someone_else";
    const renderer = await mount(ACCOUNT);
    expect(buttons(renderer)).toEqual(["Add this PC to my account"]);
    expect(relayReads()).toBe(0);
    expect(directory).toEqual([]);
  });

  test("a sign-in that just finished while another copy already waits goes on with that wait, and lists nothing itself", async () => {
    const settings = await waitingFrom();
    const welcome = await mount(ACCOUNT);
    expect(buttons(welcome)).toEqual(["Stop waiting"]);
    expect(words(welcome)).not.toContain("Signed in. Adding this PC to your account…");
    expect(directory).toEqual(["putPc"]);
    expect(relayReads()).toBe(1);
    await press(settings, "Stop waiting");
    await advance(REOPEN_MS);
    expect(buttons(welcome)).toEqual(["Add this PC to my account"]);
    expect(directory).toEqual(["putPc"]);
  });

  test("another copy that began a wait while the sign-in was read is joined: the PC is listed once", async () => {
    const release = hold("session");
    const welcome = await mount(ACCOUNT);
    expect(welcome.childNodes).toHaveLength(0);
    tab.setItem(MARKER, kept(0));
    await act(async () => { release(); });
    expect(buttons(welcome)).toEqual(["Stop waiting"]);
    expect(relayReads()).toBe(0);
    expect(directory).toEqual([]);
  });

  test("the wait a sign-in began is taken up by a copy showing the button, as a pressed one is", async () => {
    const settings = await mount();
    expect(buttons(settings)).toEqual(["Add this PC to my account"]);
    const welcome = await mount(ACCOUNT);
    expect(buttons(welcome)).toEqual(["Stop waiting"]);
    expect(buttons(settings)).toEqual(["Stop waiting"]);
    expect(directory).toEqual(["putPc"]);
    expect(relayReads()).toBe(1);
  });

  test("a wait left under another sign-in than the one that just finished is dropped, and the PC listed under the new one", async () => {
    tab.setItem(MARKER, kept(60_000, 60_000, { account: "acct_before" }));
    const renderer = await mount(ACCOUNT);
    expect(buttons(renderer)).toEqual(["Stop waiting"]);
    expect(puts).toEqual([`${ACCOUNT}/${SERVER}`]);
    expect(JSON.parse(tab.getItem(MARKER)!)).toEqual({ name: "desk", until: at + WAITING_MS, serverId: SERVER, account: ACCOUNT, listedAt: at });
  });

  test("with the relay off the sign-in starts nothing: one button turns the relay on and lists", async () => {
    pc.relay = "off";
    const renderer = await mount(ACCOUNT);
    expect(buttons(renderer)).toEqual(["Add this PC to my account (relay off)"]);
    expect(words(renderer)).toBe("");
    expect(words(renderer)).not.toContain("closes the device gate");
    expect(asked.some((request) => request.path === "/api/relay/start")).toBe(false);
    expect(directory).toEqual([]);
    expect(tab.getItem(MARKER)).toBeNull();

    await press(renderer, "Add this PC to my account (relay off)");
    expect(asked.filter((request) => request.path === "/api/relay/start").length).toBe(1);
    expect(buttons(renderer)).toEqual(["Stop waiting"]);
    expect(directory).toEqual(["putPc"]);
    const paths = asked.map((request) => request.path);
    expect(paths.indexOf("/api/relay/start")).toBeLessThan(paths.lastIndexOf("/api/relay"));
  });

  test("the relay-and-add button leaves the relay off when the PC has since bound", async () => {
    pc.relay = "off";
    const renderer = await mount(ACCOUNT, false);
    pc.account = ACCOUNT;
    const before = relayReads();

    await press(renderer, "Add this PC to my account (relay off)");

    expect(asked.filter(({ path }) => path === "/api/relay/start")).toEqual([]);
    expect(words(renderer)).toContain("Added");
    expect(relayReads()).toBe(before);
    expect(directory).toEqual([]);
  });

  test("a copy offering the relay button takes up the wait another copy begins", async () => {
    pc.relay = "off";
    const welcome = await mount(ACCOUNT);
    expect(buttons(welcome)).toEqual(["Add this PC to my account (relay off)"]);
    pc.relay = "on";
    const settings = await mount();
    await press(settings, "Add this PC to my account");
    expect(buttons(welcome)).toEqual(["Stop waiting"]);
    expect(directory).toEqual(["putPc"]);
    expect(asked.some((request) => request.path === "/api/relay/start")).toBe(false);
  });

  test("the relay button says what the relay's switch says of the device gate it closes", async () => {
    pc.relay = "off";
    pc.gate = "open";
    const renderer = await mount(ACCOUNT);
    expect(words(renderer)).toContain("Turning on the relay closes the device gate: a new browser then needs a pairing code or the access token.");
  });

  test("a relay that may not be turned on says why, and nothing is listed", async () => {
    pc.relay = "off";
    pc.blocked = "serve_only";
    const renderer = await mount(ACCOUNT);
    await press(renderer, "Add this PC to my account (relay off)");
    expect(words(renderer)).toContain("Blocked: OVIS_TAILSCALE_SERVE_ONLY says tailscale serve is the only way in.");
    expect(buttons(renderer)).toEqual(["Add this PC to my account (relay off)"]);
    expect(directory).toEqual([]);
    expect(tab.getItem(MARKER)).toBeNull();
  });

  test("a browser in only because the device gate is open pairs itself before the relay closes that gate", async () => {
    pc.relay = "off";
    pc.gate = "open";
    const renderer = await mount(ACCOUNT);
    // the PC refuses such a browser its account, so the button is never offered to one: this one came to be in that way since
    pc.via = "open";
    await press(renderer, "Add this PC to my account (relay off)");
    const paths = asked.map((request) => request.path);
    expect(paths.filter((path) => path === "/api/devices/pair").length).toBe(1);
    expect(paths.indexOf("/api/devices/pair/start")).toBeGreaterThan(-1);
    expect(paths.indexOf("/api/devices/pair")).toBeLessThan(paths.indexOf("/api/relay/start"));
    expect(buttons(renderer)).toEqual(["Stop waiting"]);
    expect(directory).toEqual(["putPc"]);
  });

  test("a browser in another way than the open gate is not paired by the relay button", async () => {
    pc.relay = "off";
    pc.gate = "open";
    const renderer = await mount(ACCOUNT);
    await press(renderer, "Add this PC to my account (relay off)");
    expect(asked.some((request) => request.path.startsWith("/api/devices"))).toBe(false);
    expect(buttons(renderer)).toEqual(["Stop waiting"]);
  });

  test("a browser whose pairing did not stick leaves the relay off, says so, and nothing is listed", async () => {
    pc.relay = "off";
    pc.gate = "open";
    pc.cookieSticks = false;
    const renderer = await mount(ACCOUNT);
    pc.via = "open";
    await press(renderer, "Add this PC to my account (relay off)");
    expect(words(renderer)).toContain("Could not confirm this browser is paired. Check that cookies are enabled, then try again.");
    expect(asked.some((request) => request.path === "/api/relay/start")).toBe(false);
    expect(buttons(renderer)).toEqual(["Add this PC to my account (relay off)"]);
    expect(directory).toEqual([]);
  });

  test("the relay is not turned on while how this browser is in cannot be read", async () => {
    pc.relay = "off";
    const renderer = await mount(ACCOUNT);
    pc.healthDown = true;
    await press(renderer, "Add this PC to my account (relay off)");
    expect(words(renderer)).toContain("The relay could not be turned on. Try again.");
    expect(asked.some((request) => request.path === "/api/relay/start")).toBe(false);
    expect(buttons(renderer)).toEqual(["Add this PC to my account (relay off)"]);
  });

  for (const start of ["off", "broken"] as const) {
    test(`a relay start that ${start === "off" ? "leaves the relay off" : "fails"} says so, keeps the button and lists nothing`, async () => {
      pc.relay = "off";
      pc.start = start;
      const renderer = await mount(ACCOUNT);
      await press(renderer, "Add this PC to my account (relay off)");
      expect(asked.filter((request) => request.path === "/api/relay/start").length).toBe(1);
      const alerts = [...renderer.querySelectorAll('p[role="alert"]')].map((node) => node.textContent);
      expect(alerts).toEqual(["The relay could not be turned on. Try again."]);
      expect(buttons(renderer)).toEqual(["Add this PC to my account (relay off)"]);
      expect(directory).toEqual([]);
      expect(tab.getItem(MARKER)).toBeNull();
    });
  }

  test("a browser the PC refuses its account (in only through the open device gate) is shown nothing after a sign-in, and asks once", async () => {
    pc.gate = "open";
    pc.via = "open";
    const renderer = await mount(ACCOUNT);
    expect(renderer.childNodes).toHaveLength(0);
    await advance(SIGNED_IN_RETRY_MS);
    expect(asked.filter((request) => request.path === "/api/account/status").length).toBe(1);
    expect(jest.getTimerCount()).toBe(0);
    expect(relayReads()).toBe(0);
    expect(directory).toEqual([]);
  });

  test("another sign-in stored while this PC's relay identity was being read: nothing is listed under it, and the offer", async () => {
    const release = hold("relay");
    const renderer = await mount(ACCOUNT);
    expect(words(renderer)).toBe("Signed in. Adding this PC to your account…");
    expect(buttons(renderer)).toEqual([]);
    signedIn = "acct_someone_else";
    await act(async () => { release(); });
    expect(puts).toEqual([]);
    expect(directory).toEqual([]);
    expect(tab.getItem(MARKER)).toBeNull();
    expect(buttons(renderer)).toEqual(["Add this PC to my account"]);
    expect(words(renderer)).not.toContain("Signed in. Adding this PC to your account…");
    expect(words(renderer)).not.toContain("Try again");
  });

  test("the relay button lists only under the sign-in it was offered to: with another stored, the relay is not started and nothing is listed", async () => {
    pc.relay = "off";
    const renderer = await mount(ACCOUNT);
    expect(buttons(renderer)).toEqual(["Add this PC to my account (relay off)"]);
    signedIn = "acct_someone_else";
    await press(renderer, "Add this PC to my account (relay off)");
    expect(asked.some((request) => request.path === "/api/relay/start")).toBe(false);
    expect(puts).toEqual([]);
    expect(buttons(renderer)).toEqual(["Add this PC to my account"]);
  });

  test("another sign-in stored while the relay was starting: the relay button lists nothing under it", async () => {
    pc.relay = "off";
    const renderer = await mount(ACCOUNT);
    const release = hold("start");
    await press(renderer, "Add this PC to my account (relay off)");
    signedIn = "acct_someone_else";
    await act(async () => { release(); });
    expect(asked.filter((request) => request.path === "/api/relay/start").length).toBe(1);
    expect(puts).toEqual([]);
    expect(tab.getItem(MARKER)).toBeNull();
    expect(buttons(renderer)).toEqual(["Add this PC to my account"]);
  });

  test("a listing after the sign-in that gets no answer is given up: the button again, and a late answer lists and keeps nothing", async () => {
    const release = hold("listPcs");
    const renderer = await mount(ACCOUNT);
    expect(words(renderer)).toBe("Signed in. Adding this PC to your account…");
    expect(buttons(renderer)).toEqual([]);
    await advance(ADDING_MS);
    expect(buttons(renderer)).toEqual(["Add this PC to my account"]);
    expect(words(renderer)).toContain("This PC could not be listed in your account. Try again.");
    await act(async () => { release(); });
    expect(puts).toEqual([]);
    expect(tab.getItem(MARKER)).toBeNull();
    expect(buttons(renderer)).toEqual(["Add this PC to my account"]);
    await press(renderer, "Add this PC to my account");
    expect(buttons(renderer)).toEqual(["Stop waiting"]);
    expect(puts).toEqual([`${ACCOUNT}/${SERVER}`]);
  });

  test("a PC that left the account (ovis logout) and gave no proof of its own here says to sign in on the PC", async () => {
    putRefusal = new AccountServiceError(409, "pc_left", "This PC left the account; sign in on the PC to add it again");
    const renderer = await mount(ACCOUNT);
    await settle();
    expect(puts).toEqual([`${ACCOUNT}/${SERVER}`]);
    expect(words(renderer)).toContain("Sign in on this PC to add it again");
    expect(words(renderer)).not.toContain("This PC could not be listed in your account. Try again.");
    expect(tab.getItem(MARKER)).toBeNull();
  });

  test("a listing the account service refuses for an old sign-in with no key to prove says to sign in again, not to try again", async () => {
    putRefusal = new AccountServiceError(403, "session_not_fresh", "Sign in again on this device first");
    const renderer = await mount(ACCOUNT);
    await settle();
    expect(puts).toEqual([`${ACCOUNT}/${SERVER}`]);
    expect(words(renderer)).toContain("Sign in again to add it: your sign-in is more than ten minutes old.");
    expect(words(renderer)).not.toContain("This PC could not be listed in your account. Try again.");
    expect(tab.getItem(MARKER)).toBeNull();
  });

  test("a PC that stops answering while the sign-in lists it gives the button back", async () => {
    pc.hang = "/api/relay";
    const renderer = await mount(ACCOUNT);
    expect(buttons(renderer)).toEqual([]);
    await advance(ADDING_MS);
    expect(buttons(renderer)).toEqual(["Add this PC to my account"]);
    expect(words(renderer)).toContain("This PC could not be listed in your account. Try again.");
    expect(directory).toEqual([]);
  });

  test("a relay start that gets no answer gives the relay button back, and a late answer lists nothing", async () => {
    pc.relay = "off";
    const renderer = await mount(ACCOUNT);
    const release = hold("start");
    await press(renderer, "Add this PC to my account (relay off)");
    expect(words(renderer)).toBe("Signed in. Adding this PC to your account…");
    expect(buttons(renderer)).toEqual([]);
    await advance(ADDING_MS);
    expect(buttons(renderer)).toEqual(["Add this PC to my account (relay off)"]);
    expect(words(renderer)).toContain("The relay could not be turned on. Try again.");
    const opened = relayReads();
    await act(async () => { release(); });
    expect(relayReads()).toBe(opened);
    expect(directory).toEqual([]);
    expect(buttons(renderer)).toEqual(["Add this PC to my account (relay off)"]);
  });

  test("a sign-in that just finished while the PC's account cannot be read is taken by that mount alone", async () => {
    pc.statusDown = true;
    let fresh: { account: string; adds: boolean } | null = { account: ACCOUNT, adds: true };
    const signedInHere = (): { account: string; adds: boolean } | null => { const taken = fresh; fresh = null; return taken; };
    const tree = () => createElement(SettingsProvider, { children: createElement(AddThisPc, { service: unbound, signedInHere }) });

    const renderer = await draw(tree());
    expect(renderer.childNodes).toHaveLength(0);
    expect(fresh).toBeNull();
    await remove(renderer);
    pc.statusDown = false;
    const reopened = await draw(tree());
    expect(buttons(reopened)).toEqual(["Add this PC to my account"]);
    await advance(RELIST_MS);
    expect(relayReads()).toBe(0);
    expect(directory).toEqual([]);
  });

  test("a sign-in that just finished is listed once the PC's account answers again", async () => {
    pc.statusDown = true;
    const renderer = await mount(ACCOUNT);
    expect(renderer.childNodes).toHaveLength(0);
    await advance(ADDED_POLL_MS);
    expect(relayReads()).toBe(0);
    pc.statusDown = false;
    await advance(ADDED_POLL_MS);
    expect(buttons(renderer)).toEqual(["Stop waiting"]);
    expect(directory).toEqual(["putPc"]);
  });

  test("past a minute without an answer the sign-in lists nothing any more: the PC is still asked, and the button comes once it answers", async () => {
    pc.statusDown = true;
    const renderer = await mount(ACCOUNT);
    await advance(SIGNED_IN_RETRY_MS);
    expect(renderer.childNodes).toHaveLength(0);
    pc.statusDown = false;
    await advance(REOPEN_MS);
    expect(buttons(renderer)).toEqual(["Add this PC to my account"]);
    expect(words(renderer)).not.toContain("Signed in. Adding this PC to your account…");
    await advance(SIGNED_IN_RETRY_MS);
    expect(relayReads()).toBe(0);
    expect(directory).toEqual([]);
  });

  test("a sign-in that just finished on a PC a device added meanwhile lists nothing and says it is added", async () => {
    pc.statusDown = true;
    const renderer = await mount(ACCOUNT);
    pc.statusDown = false;
    pc.account = ACCOUNT;
    await advance(ADDED_POLL_MS);
    expect(words(renderer)).toContain("Added");
    expect(buttons(renderer)).toEqual([]);
    expect(relayReads()).toBe(0);
    expect(directory).toEqual([]);
  });

  test("a listing after the sign-in that fails for another reason than the relay keeps the plain offer and its words", async () => {
    pc.relayError = { status: 503, code: "internal" };
    const renderer = await mount(ACCOUNT);
    expect(words(renderer)).toContain("This PC could not be listed in your account. Try again.");
    expect(buttons(renderer)).toEqual(["Add this PC to my account"]);
    expect(asked.some((request) => request.path === "/api/relay/start")).toBe(false);
  });

  test("words a relay that is off, and keeps the offer", async () => {
    const renderer = await mount();
    pc.relay = "off";
    await press(renderer, "Add this PC to my account");
    expect(words(renderer)).toContain("Turn on remote access through the Ovis relay above first.");
    expect(buttons(renderer)).toEqual(["Add this PC to my account"]);
    expect(tab.getItem(MARKER)).toBeNull();
  });

  test("Stop waiting in one copy of the screen stops the other copy too: nothing reopened, listed or kept again", async () => {
    const welcome = await waitingFrom();
    const settings = await mount();
    expect(buttons(settings)).toEqual(["Stop waiting"]);
    await advance(ADDED_POLL_MS);
    expect(buttons(welcome)).toEqual(["Stop waiting"]);
    expect(tab.getItem(MARKER)).not.toBeNull();

    await press(settings, "Stop waiting");
    await advance(ADDED_POLL_MS);
    expect(buttons(welcome)).toEqual(["Add this PC to my account"]);
    expect(jest.getTimerCount()).toBe(0);
    const opened = relayReads();
    await advance(RELIST_MS + REOPEN_MS);
    expect(relayReads()).toBe(opened);
    expect(directory).toEqual(["putPc"]);
    expect(tab.getItem(MARKER)).toBeNull();
  });

  test("a copy whose wait another copy stopped lists nothing under a hidden page either, and keeps nothing again", async () => {
    listedNow = [SERVER];
    invitedAtNow = at - 8 * 60_000;
    tab.setItem(MARKER, kept(8 * 60_000));
    const welcome = await mount();
    const settings = await mount();
    await press(settings, "Stop waiting");
    await show(true);
    await advance(RELIST_MS);
    expect(directory).toEqual([]);
    expect(tab.getItem(MARKER)).toBeNull();
    expect(buttons(welcome)).toEqual(["Add this PC to my account"]);
  });

  test("a copy that waits says the PC was added, not the offer, when the other copy found it first", async () => {
    const welcome = await waitingFrom();
    const settings = await mount();
    pc.account = ACCOUNT;
    tab.removeItem(MARKER);
    await advance(ADDED_POLL_MS);
    for (const copy of [welcome, settings]) expect(words(copy)).toContain("Added");
  });

  test("a sign-out or another sign-in in another tab ends the wait with the next reopen, not nine minutes later", async () => {
    for (const now of [null, "acct_someone_else"]) {
      signedIn = ACCOUNT;
      listedNow = null;
      const renderer = await waitingFrom();
      const opened = relayReads();
      signedIn = now;
      await advance(REOPEN_MS);
      expect(buttons(renderer)).toEqual(["Add this PC to my account"]);
      expect(relayReads()).toBe(opened);
      expect(tab.getItem(MARKER)).toBeNull();
      await advance(RELIST_MS);
      expect(relayReads()).toBe(opened);
      await remove(renderer);
    }
    expect(directory).toEqual(["putPc", "putPc"]);
  });

  test("a check that never gets an answer does not hold the next ones", async () => {
    await waitingFrom();
    const before = healthReads();
    pc.hang = "/api/health";
    await advance(ANSWER_MS - 1_000);
    expect(healthReads()).toBeGreaterThanOrEqual(before + 1);
    const hung = healthReads();
    await advance(ANSWER_MS + REOPEN_MS);
    expect(healthReads()).toBeGreaterThan(hung);
  });

  test("a question about the account that never gets an answer does not hold the next ones", async () => {
    const renderer = await waitingFrom();
    pc.hang = "/api/account/status";
    await advance(ADDED_POLL_MS);
    pc.account = ACCOUNT;
    await advance(ANSWER_MS);
    expect(buttons(renderer)).toEqual(["Stop waiting"]);
    await advance(ADDED_POLL_MS);
    expect(words(renderer)).toContain("Added");
  });

  test("a listing that never gets an answer is tried again", async () => {
    await waitingFrom();
    await advance(RELIST_MS - ADDED_POLL_MS);
    pc.hang = "/api/account/status";
    await advance(ADDED_POLL_MS - 1);
    expect(pc.hang).toBe("/api/account/status");
    await advance(1);
    expect(pc.hang).toBeNull();
    expect(directory).toEqual(["putPc"]);
    await advance(2 * REOPEN_MS);
    await advance(REOPEN_MS);
    expect(directory).toEqual(["putPc", "refreshPc"]);
  });

  test("says the other devices can open the PC only once the device that added it has enrolled it", async () => {
    const renderer = await waitingFrom();
    pc.account = ACCOUNT;
    pc.enrolling = true;
    await advance(ADDED_POLL_MS);
    expect(words(renderer)).toContain("Not finished yet: the device that added this PC is still setting it up. If it stopped, open this PC on that device and choose Try again.");
    expect(words(renderer)).not.toContain("Added");
    const opened = relayReads();
    await advance(RELIST_MS);
    expect(relayReads()).toBe(opened);
    expect(directory).toEqual(["putPc"]);
    expect(words(renderer)).not.toContain("Added");
    pc.enrolling = false;
    await advance(ADDED_POLL_MS);
    expect(words(renderer)).toContain("Added");
    expect(jest.getTimerCount()).toBe(0);
  });

  test("a reloaded tab finds the PC added but not enrolled yet, and says so until it is", async () => {
    tab.setItem(MARKER, kept(60_000));
    pc.account = ACCOUNT;
    pc.enrolling = true;
    const renderer = await mount();
    expect(words(renderer)).toContain("the device that added this PC is still setting it up");
    pc.enrolling = false;
    await advance(ADDED_POLL_MS);
    expect(words(renderer)).toContain("Added");
  });

  test("a PC whose first member left before enrolling it offers the button again", async () => {
    const renderer = await waitingFrom();
    pc.account = ACCOUNT;
    pc.enrolling = true;
    await advance(ADDED_POLL_MS);
    pc.account = null;
    await advance(ADDED_POLL_MS);
    expect(buttons(renderer)).toEqual(["Add this PC to my account"]);
  });

  test("a PC added under the account that waited is not called yours once the tab is signed in to another", async () => {
    tab.setItem(MARKER, kept(60_000));
    pc.account = ACCOUNT;
    signedIn = "acct_someone_else";
    expect((await mount()).childNodes).toHaveLength(0);
    expect(tab.getItem(MARKER)).toBeNull();
    signedIn = null;
    tab.setItem(MARKER, kept(60_000));
    expect((await mount()).childNodes).toHaveLength(0);

    pc.account = null;
    signedIn = ACCOUNT;
    const renderer = await waitingFrom();
    signedIn = "acct_someone_else";
    pc.account = ACCOUNT;
    await advance(ADDED_POLL_MS);
    expect(renderer.childNodes).toHaveLength(0);
    expect(tab.getItem(MARKER)).toBeNull();
  });

  test("a reloaded tab whose PC answers only after the 30 minutes says the wait stopped", async () => {
    tab.setItem(MARKER, kept(WAITING_MS - 2 * ADDED_POLL_MS));
    pc.statusDown = true;
    const renderer = await mount();
    expect(renderer.childNodes).toHaveLength(0);
    await advance(2 * ADDED_POLL_MS);
    expect(words(renderer)).toBe("This PC stopped waiting after 30 minutes.");
    expect(buttons(renderer)).toEqual(["Keep waiting"]);
    expect(tab.getItem(MARKER)).toBeNull();
    expect(jest.getTimerCount()).toBe(0);
  });

  test("a press after a device added the PC through the window that outlived the wait lists nothing and says it is added", async () => {
    const renderer = await waitingFrom();
    await advance(WAITING_MS);
    expect(buttons(renderer)).toEqual(["Keep waiting"]);
    pc.account = ACCOUNT;
    const before = directory.length;
    await press(renderer, "Keep waiting");
    expect(words(renderer)).toContain("Added");
    expect(directory.length).toBe(before);

    // the same after Stop waiting, and under another sign-in it is not called yours
    pc.account = null;
    listedNow = null;
    const other = await waitingFrom();
    await press(other, "Stop waiting");
    pc.account = "acct_someone_else";
    const listed = directory.length;
    await press(other, "Add this PC to my account");
    expect(other.childNodes).toHaveLength(0);
    expect(directory.length).toBe(listed);
  });

  test("a sign-in that changes while the PC is being listed again is never written to", async () => {
    const renderer = await waitingFrom();
    const release = hold("listPcs");
    await advance(RELIST_MS);
    signedIn = "acct_someone_else";
    await act(async () => { release(); });
    expect(puts).toEqual([`${ACCOUNT}/${SERVER}`]);
    // the next reopen finds the other sign-in and ends the wait
    await advance(REOPEN_MS);
    expect(buttons(renderer)).toEqual(["Add this PC to my account"]);
    expect(puts).toEqual([`${ACCOUNT}/${SERVER}`]);
    expect(tab.getItem(MARKER)).toBeNull();
  });

  test("an address that answers for another PC under a hidden page is not listed in its place", async () => {
    const renderer = await waitingFrom();
    await show(true);
    pc.offer = offerOf(otherKey, "laptop");
    await advance(RELIST_MS);
    expect(puts).toEqual([`${ACCOUNT}/${SERVER}`]);
    expect(directory).toEqual(["putPc"]);
    expect(buttons(renderer)).toEqual(["Add this PC to my account"]);
    expect(tab.getItem(MARKER)).toBeNull();
  });

  test("a second copy that was still reading the sign-in when the first stopped the wait does not take it up", async () => {
    const welcome = await waitingFrom();
    const release = hold("session");
    const settings = await mount();
    await press(welcome, "Stop waiting");
    const opened = relayReads();
    await act(async () => { release(); });
    expect(buttons(settings)).toEqual(["Add this PC to my account"]);
    await advance(2 * REOPEN_MS);
    expect(relayReads()).toBe(opened);
    expect(tab.getItem(MARKER)).toBeNull();
  });

  test("Stop waiting while the PC is being listed again writes nothing to the directory", async () => {
    const renderer = await waitingFrom();
    const release = hold("listPcs");
    await advance(RELIST_MS);
    await press(renderer, "Stop waiting");
    await act(async () => { release(); });
    expect(directory).toEqual(["putPc"]);
    expect(buttons(renderer)).toEqual(["Add this PC to my account"]);
    expect(tab.getItem(MARKER)).toBeNull();
  });

  test("Stop waiting in the other copy while this one lists the PC again writes nothing either", async () => {
    listedNow = [SERVER];
    invitedAtNow = at - 8 * 60_000;
    tab.setItem(MARKER, kept(8 * 60_000));
    const welcome = await mount();
    const settings = await mount();
    const release = hold("listPcs");
    await advance(60_000);
    await press(settings, "Stop waiting");
    await act(async () => { release(); });
    await advance(ADDED_POLL_MS);
    expect(directory).toEqual([]);
    expect(buttons(welcome)).toEqual(["Add this PC to my account"]);
    expect(tab.getItem(MARKER)).toBeNull();
  });

  test("a copy showing the button takes up the wait begun in the other copy, and goes on with it when that one closes", async () => {
    const welcome = await mount();
    pc.relay = "off";
    await press(welcome, "Add this PC to my account");
    pc.relay = "on";
    const settings = await mount();
    await press(settings, "Add this PC to my account");
    expect(buttons(welcome)).toEqual(["Stop waiting"]);
    expect(directory).toEqual(["putPc"]);
    await remove(settings);
    const checked = healthReads();
    await advance(REOPEN_MS);
    expect(healthReads()).toBeGreaterThan(checked);
    pc.account = ACCOUNT;
    await advance(ADDED_POLL_MS);
    expect(words(welcome)).toContain("Added");
    expect(tab.getItem(MARKER)).toBeNull();
  });

  test("a copy showing the button does not take up a wait begun under another sign-in than the one stored", async () => {
    const welcome = await mount();
    tab.setItem(MARKER, kept(0, 0, { account: "acct_someone_else" }));
    const { keepAddPcWaiting, readAddPcWaiting } = await import("../lib/account/addThisPc.ts");
    act(() => { keepAddPcWaiting(readAddPcWaiting()); });
    await settle();
    expect(buttons(welcome)).toEqual(["Add this PC to my account"]);
  });

  test("a copy whose wait the other copy replaced with a new one goes on with the new one", async () => {
    const welcome = await waitingFrom();
    const settings = await mount();
    await press(settings, "Stop waiting");
    await advance(1_000);
    await press(settings, "Add this PC to my account");
    await advance(ADDED_POLL_MS);
    expect(buttons(welcome)).toEqual(["Stop waiting"]);
    await press(welcome, "Stop waiting");
    await advance(ADDED_POLL_MS);
    expect(buttons(settings)).toEqual(["Add this PC to my account"]);
    expect(jest.getTimerCount()).toBe(0);
  });

  test("two copies waiting on one wait list the PC again once, not once each", async () => {
    await waitingFrom();
    const settings = await mount();
    await advance(RELIST_MS);
    expect(directory).toEqual(["putPc", "refreshPc"]);
    expect(JSON.parse(tab.getItem(MARKER)!).listedAt).toBe(at + RELIST_MS);
    await advance(RELIST_MS);
    expect(directory).toEqual(["putPc", "refreshPc", "refreshPc"]);
    await remove(settings);
    await advance(RELIST_MS);
    expect(directory).toEqual(["putPc", "refreshPc", "refreshPc", "refreshPc"]);
  });

  const passes = (): number => asked.filter((request) => request.path === "/api/account/relay-account").length;

  test("a sign-in whose button did not say it adds the PC lists nothing, though the relay is on: the offer", async () => {
    const renderer = await mount(ACCOUNT, false);
    expect(buttons(renderer)).toEqual(["Add this PC to my account"]);
    expect(words(renderer)).not.toContain("Signed in. Adding this PC to your account…");
    await advance(ADDING_MS);
    expect(directory).toEqual([]);
    expect(tab.getItem(MARKER)).toBeNull();
    await press(renderer, "Add this PC to my account");
    expect(buttons(renderer)).toEqual(["Stop waiting"]);
  });

  test("a sign-in whose button did not say it adds the PC, with the relay off, is offered the one button for both", async () => {
    pc.relay = "off";
    const renderer = await mount(ACCOUNT, false);
    expect(buttons(renderer)).toEqual(["Add this PC to my account (relay off)"]);
    expect(directory).toEqual([]);
    expect(asked.some((request) => request.path === "/api/relay/start")).toBe(false);
    await press(renderer, "Add this PC to my account (relay off)");
    expect(buttons(renderer)).toEqual(["Stop waiting"]);
    expect(puts).toEqual([`${ACCOUNT}/${SERVER}`]);
  });

  test("a device that only watches this PC is shown nothing: no listing after its sign-in, and no offer", async () => {
    pc.role = "watch";
    for (const adds of [true, false]) {
      const renderer = await mount(ACCOUNT, adds);
      expect(renderer.childNodes).toHaveLength(0);
    }
    const later = await mount();
    expect(later.childNodes).toHaveLength(0);
    await advance(ADDING_MS);
    expect(relayReads()).toBe(0);
    expect(directory).toEqual([]);
  });

  test("a sign-in is not listed by itself while what this browser may do on the PC cannot be read: the offer", async () => {
    pc.healthDown = true;
    const renderer = await mount(ACCOUNT);
    expect(buttons(renderer)).toEqual(["Add this PC to my account"]);
    expect(relayReads()).toBe(0);
    expect(directory).toEqual([]);
  });

  test("given up with the PC's entry already on its way: the PC is not told the account, and the screen says it may be listed", async () => {
    const release = hold("putPc");
    const renderer = await mount(ACCOUNT);
    expect(words(renderer)).toBe("Signed in. Adding this PC to your account…");
    expect(puts).toEqual([`${ACCOUNT}/${SERVER}`]);
    await advance(ADDING_MS);
    expect(buttons(renderer)).toEqual(["Add this PC to my account"]);
    expect(words(renderer)).toContain("This PC may not have been listed in your account. Try again.");
    expect(words(renderer)).not.toContain("could not be listed");
    await act(async () => { release(); });
    expect(passes()).toBe(0);
    expect(tab.getItem(MARKER)).toBeNull();
    expect(buttons(renderer)).toEqual(["Add this PC to my account"]);
  });

  test("given up while this PC's relay identity was being read: a late reply writes nothing to the directory", async () => {
    const release = hold("relay");
    const renderer = await mount(ACCOUNT);
    await advance(ADDING_MS);
    expect(buttons(renderer)).toEqual(["Add this PC to my account"]);
    expect(words(renderer)).toContain("This PC could not be listed in your account. Try again.");
    await act(async () => { release(); });
    expect(directory).toEqual([]);
  });

  test("a late relay read of an attempt given up does not disturb a newer press", async () => {
    const release = hold("relay");
    const renderer = await mount(ACCOUNT);
    await advance(ADDING_MS);
    await press(renderer, "Add this PC to my account");
    await act(async () => { release(); });
    expect(buttons(renderer)).toEqual(["Stop waiting"]);
    expect(puts).toEqual([`${ACCOUNT}/${SERVER}`]);
  });

  test("a screen closed while the sign-in lists the PC drops the listing: nothing written or kept, and the next screen offers the button", async () => {
    const release = hold("relay");
    const renderer = await mount(ACCOUNT);
    expect(words(renderer)).toBe("Signed in. Adding this PC to your account…");
    await remove(renderer);
    await act(async () => { release(); });
    expect(puts).toEqual([]);
    expect(directory).toEqual([]);
    expect(tab.getItem(MARKER)).toBeNull();
    const next = await mount();
    expect(buttons(next)).toEqual(["Add this PC to my account"]);
  });

  test("a screen closed while the relay button starts the relay lists nothing when the relay answers", async () => {
    pc.relay = "off";
    const renderer = await mount(ACCOUNT);
    const release = hold("start");
    await press(renderer, "Add this PC to my account (relay off)");
    await remove(renderer);
    const opened = relayReads();
    await act(async () => { release(); });
    expect(relayReads()).toBe(opened);
    expect(puts).toEqual([]);
    expect(tab.getItem(MARKER)).toBeNull();
  });

  test("a pressed listing goes on when its screen closes, as before: the wait is kept for the next screen", async () => {
    const release = hold("relay");
    const renderer = await mount();
    await press(renderer, "Add this PC to my account");
    await remove(renderer);
    await act(async () => { release(); });
    expect(puts).toEqual([`${ACCOUNT}/${SERVER}`]);
    expect(tab.getItem(MARKER)).not.toBeNull();
  });

  test("works without a tab storage, only not resumed", async () => {
    Object.defineProperty(window, "sessionStorage", { configurable: true, get() { throw new Error("blocked"); } });
    const renderer = await waitingFrom();
    expect(buttons(renderer)).toEqual(["Stop waiting"]);
    const before = healthReads();
    await advance(REOPEN_MS);
    expect(healthReads()).toBeGreaterThan(before);
  });

  test("Stop waiting in another mounted copy prevents a binding poll before the 3-second tick fires", async () => {
    const first = await waitingFrom();
    const second = await mount();
    expect(buttons(second)).toEqual(["Stop waiting"]);
    const pollsBefore = pressPolls();
    onePress.remoteAdmitted = true;
    await press(second, "Stop waiting");
    await advance(ADDED_POLL_MS * 3);
    expect(pressPolls()).toBe(pollsBefore);
    expect(pc.account).toBeNull();
    expect(buttons(first)).toEqual(["Add this PC to my account"]);
    expect(buttons(second)).toEqual(["Add this PC to my account"]);
  });

  test("sign-out or PC identity switch before the 3-second tick stops the wait without calling one-press", async () => {
    for (const change of ["sign-out", "pc-switch"] as const) {
      pc.account = null;
      delete pc.healthId;
      signedIn = ACCOUNT;
      onePress.remoteAdmitted = false;
      const renderer = await waitingFrom();
      const pollsBefore = pressPolls();
      onePress.remoteAdmitted = true;
      if (change === "sign-out") signedIn = null;
      else pc.healthId = OTHER_SERVER;
      await advance(ADDED_POLL_MS);
      expect(pressPolls()).toBe(pollsBefore);
      expect(pc.account).toBeNull();
      expect(buttons(renderer)).toEqual(["Add this PC to my account"]);
      await remove(renderer);
    }
  });

  test("device-code sign-in on an already-confirmed listing checks one-press once instead of entering a dead wait", async () => {
    putReturn = { unconfirmed: false };
    const renderer = await mount();
    await press(renderer, "Add this PC to my account");
    expect(pressPolls()).toBe(1);
    expect(buttons(renderer)).not.toContain("Stop waiting");
    expect(tab.getItem(MARKER)).toBeNull();
    await remove(renderer);

    // If an admission is already standing on that confirmed listing, the single check binds immediately.
    onePress.remoteAdmitted = true;
    const second = await mount();
    await press(second, "Add this PC to my account");
    expect(words(second)).toContain("Added");
    expect(pc.account).toBe(ACCOUNT);
  });

  test("sign-out while the async health check is in flight cancels the binding request in both polling and single-check paths", async () => {
    // Polling path: signed in when the 3-second tick starts, signed out while /api/health is outstanding.
    const renderer = await waitingFrom();
    const pollsBefore = pressPolls();
    const releasePollHealth = hold("health");
    onePress.remoteAdmitted = true;
    await advance(ADDED_POLL_MS);
    signedIn = null;
    releasePollHealth();
    await settle();
    expect(pressPolls()).toBe(pollsBefore);
    expect(pc.account).toBeNull();
    expect(buttons(renderer)).toEqual(["Add this PC to my account"]);
    await remove(renderer);

    // Single-check path (already-confirmed listing): sign-out while /api/health is in flight skips one-press.
    signedIn = ACCOUNT;
    pc.account = null;
    putReturn = { unconfirmed: false };
    onePress.remoteAdmitted = true;
    const second = await mount();
    const singlePollsBefore = pressPolls();
    const releaseSingleHealth = hold("health");
    await press(second, "Add this PC to my account");
    signedIn = null;
    releaseSingleHealth();
    await settle();
    expect(pressPolls()).toBe(singlePollsBefore);
    expect(pc.account).toBeNull();
    await remove(second);
  });

  test("a health check that resolves after ANSWER_MS times out does not issue a late one-press mutation", async () => {
    await waitingFrom();
    const pollsBefore = pressPolls();
    const releaseLateHealth = hold("health");
    onePress.remoteAdmitted = true;
    // Start a tick whose /api/health hangs past ANSWER_MS, so boundedRun times out and invalidates it.
    await advance(ADDED_POLL_MS);
    await advance(ANSWER_MS);
    // Hide the page so no fresh poll starts while wait state, sign-in, and PC identity all remain active:
    // only boundedRun's timedOut() guard can suppress the late continuation when /api/health finally resolves.
    await show(true);
    releaseLateHealth();
    await settle();
    expect(pressPolls()).toBe(pollsBefore);
    expect(pc.account).toBeNull();
  });

  test("device-code sign-in caps waiting at the unconfirmed listing's 10-minute approval window and handles 1-minute, sub-minute, and expired listings", async () => {
    listedNow = [SERVER];
    putReturn = { unconfirmed: true, added_at: new Date(at).toISOString(), asking_until: new Date(at + 10 * 60_000).toISOString() };
    const renderer = await mount();
    await press(renderer, "Add this PC to my account");
    expect(buttons(renderer)).toEqual(["Stop waiting"]);
    await advance(10 * 60_000);
    expect(buttons(renderer)).not.toContain("Stop waiting");
    expect(words(renderer)).toContain("This PC stopped waiting after 10 minutes.");
    expect(words(renderer)).not.toContain("after 30 minutes");
    expect(tab.getItem(MARKER)).toBeNull();
    await remove(renderer);

    // Singular 1-minute approval window renders singular "1 minute", never "1 minutes".
    const now1 = Date.now();
    putReturn = { unconfirmed: true, added_at: new Date(now1).toISOString(), asking_until: new Date(now1 + 60_000).toISOString() };
    const oneMinute = await mount();
    await press(oneMinute, "Add this PC to my account");
    await advance(60_000);
    expect(words(oneMinute)).toContain("This PC stopped waiting after 1 minute.");
    expect(words(oneMinute)).not.toContain("1 minutes");
    await remove(oneMinute);

    // Sub-minute positive window (e.g. 30 seconds left) expires with accurate expired copy instead of "1 minutes".
    const now2 = Date.now();
    putReturn = { unconfirmed: true, added_at: new Date(now2).toISOString(), asking_until: new Date(now2 + 30_000).toISOString() };
    const subMinute = await mount();
    await press(subMinute, "Add this PC to my account");
    await advance(30_000);
    expect(words(subMinute)).toContain("This PC's add request expired. Start again to keep waiting.");
    expect(words(subMinute)).not.toContain("1 minutes");
    await remove(subMinute);

    // Already-expired unconfirmed listing exits immediately without entering a wait.
    const now3 = Date.now();
    putReturn = { unconfirmed: true, added_at: new Date(now3 - 15 * 60_000).toISOString(), asking_until: new Date(now3 - 5 * 60_000).toISOString() };
    const expired = await mount();
    await press(expired, "Add this PC to my account");
    expect(buttons(expired)).not.toContain("Stop waiting");
    expect(words(expired)).toContain("This PC's add request expired. Start again to keep waiting.");
    expect(words(expired)).not.toContain("after 30 minutes");
    expect(tab.getItem(MARKER)).toBeNull();
  });

  test("detects an immediate decline before the first 30-second check and never mistakes an unconfirmed-to-confirmed approval transition for a decline", async () => {
    // Immediate decline right after PUT returned the unconfirmed listing: first 30s check detects it and 9m relist never recreates it.
    const now1 = Date.now();
    putReturn = { unconfirmed: true, added_at: new Date(now1).toISOString(), asking_until: new Date(now1 + 10 * 60_000).toISOString() };
    unconfirmedNow = [];
    listedNow = [];
    const declined = await mount();
    await press(declined, "Add this PC to my account");
    expect(directory).toEqual(["putPc"]);
    await advance(REOPEN_MS);
    expect(words(declined)).toContain("Another device of your account declined adding this PC.");
    expect(buttons(declined)).toEqual(["Add this PC to my account"]);
    await advance(RELIST_MS);
    expect(directory).toEqual(["putPc"]);
    await remove(declined);

    // Consistent snapshot via listAllPcs: PC moves from unconfirmed -> confirmed cleanly without ever triggering a false decline.
    const now2 = Date.now();
    putReturn = { unconfirmed: true, added_at: new Date(now2).toISOString(), asking_until: new Date(now2 + 10 * 60_000).toISOString() };
    directory = [];
    unconfirmedNow = [SERVER];
    listedNow = [];
    const approved = await mount();
    await press(approved, "Add this PC to my account");
    await advance(REOPEN_MS);
    expect(buttons(approved)).toEqual(["Stop waiting"]);
    // Approval moves the listing from unconfirmed to confirmed in the single snapshot.
    unconfirmedNow = [];
    listedNow = [SERVER];
    await advance(REOPEN_MS);
    expect(buttons(approved)).toEqual(["Stop waiting"]);
    expect(words(approved)).not.toContain("declined");
    await remove(approved);
  });

  test("does not recreate a declined or replaced listing when another device acts between the relist decline check and listThisPc snapshot", async () => {
    for (const mode of ["declined", "replaced"] as const) {
      const start = Date.now();
      putReturn = { unconfirmed: true, added_at: new Date(start).toISOString(), asking_until: new Date(start + 15 * 60_000).toISOString(), listing_id: "listing-1" };
      listingIdNow = "listing-1";
      unconfirmedNow = [SERVER];
      listedNow = [];
      directory = [];
      onListAll = null;
      const renderer = await mount();
      await press(renderer, "Add this PC to my account");
      expect(directory).toEqual(["putPc"]);
      expect(buttons(renderer)).toEqual(["Stop waiting"]);

      // Advance to just before the 9-minute relist while the listing still exists.
      await advance(RELIST_MS - 1_000);
      expect(directory).toEqual(["putPc"]);

      // At RELIST_MS: relist's first directory read (deniedElsewhere) still observes listing-1;
      // another device then presses No (or replaces listing-1) before listThisPc's own directory snapshot read.
      let relistReads = 0;
      onListAll = () => {
        relistReads++;
        if (relistReads === 2) {
          if (mode === "declined") unconfirmedNow = [];
          else listingIdNow = "listing-2";
        }
      };
      await advance(1_000);
      expect(relistReads).toBeGreaterThanOrEqual(2);
      expect(directory).toEqual(["putPc"]);
      expect(words(renderer)).toContain("Another device of your account declined adding this PC.");
      expect(buttons(renderer)).toEqual(["Add this PC to my account"]);
      expect(tab.getItem(MARKER)).toBeNull();
      onListAll = null;
      await remove(renderer);
    }
  });

  test("does not issue PUT or recreate a listing declined right after a periodic relist observes a recently refreshed invitation", async () => {
    const start = Date.now();
    putReturn = { unconfirmed: true, added_at: new Date(start).toISOString(), asking_until: new Date(start + 15 * 60_000).toISOString(), listing_id: "listing-fresh-1" };
    listingIdNow = "listing-fresh-1";
    unconfirmedNow = [SERVER];
    listedNow = [];
    invitedAtNow = start;
    const renderer = await mount();
    await press(renderer, "Add this PC to my account");
    expect(directory).toEqual(["putPc"]);
    expect(buttons(renderer)).toEqual(["Stop waiting"]);

    // Advance to just before this tab's 9-minute relist; simulate another tab having refreshed invited_at 5 seconds earlier.
    await advance(RELIST_MS - 1_000);
    invitedAtNow = Date.now() - 4_000;

    // At RELIST_MS: listThisPc reads the snapshot with the recently refreshed invited_at (< 1 minute old),
    // and another device presses No immediately after that snapshot.
    let relistSnapshots = 0;
    onListAll = () => {
      relistSnapshots++;
      if (relistSnapshots === 2) {
        // After listThisPc's snapshot read returns, simulate another device pressing No before any write could be sent.
        queueMicrotask(() => { unconfirmedNow = []; });
      }
    };
    await advance(1_000);
    onListAll = null;
    expect(relistSnapshots).toBeGreaterThanOrEqual(2);
    // Periodic relist returned without writing: zero second PUT and zero refreshPc.
    expect(directory).toEqual(["putPc"]);

    // The next 30-second check detects the decline cleanly and never recreates the listing.
    await advance(REOPEN_MS);
    expect(words(renderer)).toContain("Another device of your account declined adding this PC.");
    expect(buttons(renderer)).toEqual(["Add this PC to my account"]);
    expect(tab.getItem(MARKER)).toBeNull();
    expect(directory).toEqual(["putPc"]);
    await remove(renderer);
  });

  test("does not recreate an already-declined listing when reloading a v0.5.17 legacy wait marker, and captures listingId when the row still exists", async () => {
    // (a) Legacy v0.5.17 marker (no listed / no listingId) where another device already declined before reload —
    // tested both when relist is still minutes away and when relist is immediately due at mount.
    for (const listedAgo of [60_000, 9 * 60_000 + 30_000]) {
      directory = [];
      listedNow = [];
      unconfirmedNow = [];
      listingIdNow = undefined;
      tab.setItem(MARKER, kept(20 * 60_000, listedAgo));
      const renderer = await mount();
      await advance(0);
      expect(words(renderer)).toContain("Another device of your account declined adding this PC.");
      expect(buttons(renderer)).toEqual(["Add this PC to my account"]);
      expect(tab.getItem(MARKER)).toBeNull();
      await advance(RELIST_MS);
      expect(directory).toEqual([]);
      await remove(renderer);
    }

    // (b) Legacy v0.5.17 marker where the directory row still exists: resumes waiting, captures listingId,
    // renews via listing-bound refreshPc (zero PUT), and ends the wait without PUT if later replaced/declined.
    directory = [];
    listedNow = [];
    unconfirmedNow = [SERVER];
    listingIdNow = "listing-v0517";
    invitedAtNow = Date.now() - 8 * 60_000;
    tab.setItem(MARKER, kept(8 * 60_000));
    const resumed = await mount();
    expect(buttons(resumed)).toEqual(["Stop waiting"]);
    expect(JSON.parse(tab.getItem(MARKER)!)).toMatchObject({ listed: true, listingId: "listing-v0517" });
    await advance(60_000);
    expect(directory).toEqual(["refreshPc"]);

    // Another device replaces or declines listing-v0517 before the next check: wait ends cleanly with zero PUT.
    listingIdNow = "listing-newer";
    await advance(REOPEN_MS);
    expect(words(resumed)).toContain("Another device of your account declined adding this PC.");
    expect(buttons(resumed)).toEqual(["Add this PC to my account"]);
    expect(tab.getItem(MARKER)).toBeNull();
    expect(directory).toEqual(["refreshPc"]);
    await remove(resumed);
  });

});
