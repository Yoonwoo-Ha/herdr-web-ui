/**
 * The wait of Add this PC in the order things happen: what each of its timers does, what an answer that comes late does,
 * and what a sign-out, another tab, another copy of the screen and a closed screen do to it. Every case starts from a wait
 * this tab keeps, so none depends on how a press began it (AccountSection.addThisPc.test.tsx has the presses), and runs
 * twice: on the screen as it is drawn, and on `AddPcWait` alone.
 */
import { afterEach, beforeEach, describe, expect, jest, spyOn, test } from "bun:test";
import { act, createElement } from "react";

import { exportPublicKey, generateKeyPair, importPublicKey } from "../../../../packages/mux/relay-e2ee.ts";
import { deriveServerId } from "../../../../packages/crypto/relay-server-proof.ts";
import type { AccountService } from "../../../../packages/account/service.ts";
import { SignedOutError } from "../../../../packages/account/service-wire.ts";
import type { AccountSession } from "../../../../packages/account/store.ts";
import { AddPcWait, AddPcWaitToken } from "../lib/account/addPcWait.ts";
import { addPcWaitHost, keepAddPcWaiting } from "../lib/account/addThisPc.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { nativeTransport, setTransport } from "../../../../next/bridge/lib/transport.ts";
import { AddThisPc } from "./AddThisPc.tsx";

const START = Date.parse("2026-11-10T03:00:00Z");
const MARKER = "ovis-add-pc-waiting";
const ACCOUNT = "acct_0123456789abcdef";
const OTHER = "acct_someone_else";
const publicKey = exportPublicKey(generateKeyPair().publicKey);
const SERVER = deriveServerId(importPublicKey(publicKey));
const SECOND = 1_000;
const MINUTE = 60 * SECOND;

type Path = "status" | "health" | "press" | "relay";
const PATHS: Readonly<Record<string, Path>> = { "/api/account/status": "status", "/api/health": "health", "/api/account/one-press": "press", "/api/relay": "relay" };

/** One screen of Add this PC: what it shows, its Stop waiting, and closing it. */
interface Screen { readonly shows: () => string; readonly stop: () => Promise<void>; readonly close: () => Promise<void> }

let page: Page;
let restore: (() => void)[];
/** closes the screens nothing draws, while there is still a page */
let undrawn: (() => Promise<void>)[];
/** the PC, as it answers now */
let pc: { account: string | null; enrolling: boolean; id: string; press: 200 | 404 | "listing_expired"; down: boolean };
/** the account whose sign-in this browser stores */
let signedIn: string | null;
/** the account's listing of this PC: when it was last listed, or null once a device removed it */
let row: { invitedAt: number } | null;
/** every request and every read or write of the directory, with its second */
let log: string[];
/** the next request of that name is held until it is let go; what it answers is read then */
let held: Map<string, Promise<void>>;
let hidden: boolean;
let screens: Map<string, { readonly node: ReturnType<typeof createElement> }>;

const note = async (what: string): Promise<void> => {
  log.push(`${(Date.now() - START) / SECOND} ${what}`);
  const gate = held.get(what);
  held.delete(what);
  await gate;
};
const hold = (what: Path | "read" | "refresh" | "session"): (() => Promise<void>) => {
  const gate = Promise.withResolvers<void>();
  held.set(what, gate.promise);
  return async () => { await act(async () => { gate.resolve(); }); };
};
/** what was asked since the last call */
const asked = (): string[] => log.splice(0);

const service = (bound?: string): AccountService => {
  const mine = (): void => { if (bound !== undefined && signedIn !== bound) throw new SignedOutError(); };
  return {
    session: async () => {
      const gate = held.get("session");
      held.delete("session");
      await gate;
      return signedIn === null ? undefined : { account: signedIn, refresh_token: "r" } as unknown as AccountSession;
    },
    listAllPcs: async () => {
      mine();
      await note("read");
      return row === null ? [] : [{ server_id: SERVER, label: "desk", unconfirmed: true, added_at: new Date(row.invitedAt).toISOString(), invited_at: new Date(row.invitedAt).toISOString() }];
    },
    refreshPc: async () => { mine(); await note("refresh"); if (row === null) return "changed"; row = { invitedAt: Date.now() }; return "refreshed"; },
    putPc: async () => { mine(); await note("put"); row = { invitedAt: Date.now() }; return null; },
    forSignIn: (session: AccountSession) => service(session.account),
  } as unknown as AccountService;
};
const unbound = (): AccountService => service();

const answer = async (input: RequestInfo | URL): Promise<Response> => {
  const { pathname } = new URL(input instanceof Request ? input.url : input, "http://localhost");
  const path = PATHS[pathname];
  if (path === undefined) return new Response(null, { status: 404 });
  await note(path);
  if (pc.down) return Response.json({ error: { code: "internal", message: "restarting" } }, { status: 503 });
  if (path === "status") return Response.json({ account: pc.account, unlinked: [], removals: [], adds: [], blocked: [], enrolling: pc.enrolling });
  if (path === "health") return Response.json({ auth: { via: "loopback", role: "drive" }, web_ui: { boot_id: "boot", revision: null, server_id: pc.id } });
  if (path === "relay") return Response.json({ phase: "online", relay: "wss://relay.ovis.sh", app: "https://app.ovis.sh", sessions: 0, blocked: null, error: null, server_id: pc.id, public_key: publicKey, name: "desk" });
  if (pc.press === "listing_expired") return Response.json({ error: { code: "listing_expired", message: "expired" } }, { status: 409 });
  if (pc.press === 404) return Response.json({ error: { code: "no_admission", message: "none" } }, { status: 404 });
  pc.account = ACCOUNT;
  return Response.json({ account: ACCOUNT });
};

const draw = (): Promise<void> => page.render(createElement(SettingsProvider, { children: [...screens].map(([id, { node }]) => createElement("div", { key: id, id }, node)) }));

const WORDS: readonly (readonly [string, RegExp])[] = [
  ["waiting", /choose Add on desk\./], ["lapsed", /add request expired/], ["expired", /stopped waiting after/], ["declined", /declined adding this PC/],
  ["settling", /^Not finished yet/], ["added", /^Added$/], ["offer", /^Add this PC to my account$/],
];

/** The component, read by its words. */
async function drawn(): Promise<Screen> {
  const id = `screen-${screens.size}`;
  screens.set(id, { node: createElement(AddThisPc, { service: unbound, opensAll: () => true }) });
  await draw();
  const text = (): string => page.one(`#${id}`).textContent ?? "";
  return {
    shows: () => text() === "" ? "hidden" : WORDS.find(([, words]) => words.test(text()))?.[0] ?? text(),
    stop: async () => { await act(async () => { [...page.one(`#${id}`).querySelectorAll("button")].find((button) => button.textContent === "Stop waiting")!.click(); }); },
    close: async () => { screens.delete(id); await draw(); },
  };
}

/** The same screen with nothing drawn: the class the component shows. */
async function alone(): Promise<Screen> {
  const wait = new AddPcWait(addPcWaitHost(unbound));
  const ends = [wait.open({ opensAll: () => true, listed: () => {}, signedIn: () => {} }), wait.resume(() => null)];
  const close = async (): Promise<void> => { for (const end of ends.splice(0)) end(); };
  undrawn.push(close);
  await act(async () => {});
  return {
    shows: () => {
      const state = wait.get();
      return state.kind === "done" ? state.enrolling ? "settling" : "added" : state.kind === "expired" && state.lapsed ? "lapsed" : state.kind;
    },
    stop: async () => { await act(async () => { wait.stop(); }); },
    close,
  };
}

const advance = async (ms: number): Promise<void> => { await act(async () => { await jest.advanceTimersByTimeAsync(ms); }); };
const show = async (value: boolean): Promise<void> => { hidden = !value; await act(async () => { page.window.document.dispatchEvent(new page.window.Event("visibilitychange")); }); };
const marker = (): { listedAt: number; listed?: true } | null => JSON.parse(page.window.sessionStorage.getItem(MARKER) ?? "null") as { listedAt: number; listed?: true } | null;
const wait = (over: Partial<Parameters<typeof keepAddPcWaiting>[0] & object> = {}) => ({ name: "desk", until: Date.now() + 30 * MINUTE, serverId: SERVER, account: ACCOUNT, listedAt: Date.now(), listed: true as const, token: new AddPcWaitToken(), ...over });

beforeEach(async () => {
  pc = { account: null, enrolling: false, id: SERVER, press: 404, down: false };
  signedIn = ACCOUNT;
  row = { invitedAt: START };
  log = [];
  held = new Map();
  hidden = false;
  screens = new Map();
  undrawn = [];
  page = openPage();
  Object.defineProperty(page.window.document, "hidden", { configurable: true, get: () => hidden });
  const location = Object.getOwnPropertyDescriptor(globalThis, "location");
  Object.defineProperty(globalThis, "location", { configurable: true, value: page.window.location });
  setTransport({ ...nativeTransport, fetch: answer });
  const fetches = spyOn(globalThis, "fetch").mockImplementation(answer as typeof fetch);
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  restore = [() => fetches.mockRestore(), () => warn.mockRestore(), () => { if (location) Object.defineProperty(globalThis, "location", location); else Reflect.deleteProperty(globalThis, "location"); }];
  await page.window.happyDOM.waitUntilComplete();
  jest.useFakeTimers();
  jest.setSystemTime(new Date(START));
});
afterEach(async () => {
  for (const close of undrawn) await close();
  keepAddPcWaiting(null);
  jest.useRealTimers();
  await page.close();
  setTransport(nativeTransport);
  for (const undo of restore) undo();
});

describe.each([["drawn", drawn], ["alone", alone]] as const)("the wait of Add this PC, %s", (_how, open) => {
  /** a screen that showed the button when this tab began to wait: it took the wait up, as the copy that was pressed has it */
  const waits = async (over: Parameters<typeof wait>[0] = {}): Promise<Screen> => {
    const screen = await open();
    await act(async () => { keepAddPcWaiting(wait(over)); });
    expect(screen.shows()).toBe("waiting");
    asked();
    return screen;
  };

  describe("its timers", () => {
    test("the first half minute: the account every 3 s, the PC and the listing at 30 s", async () => {
      await waits();
      await advance(30 * SECOND);
      const poll = (at: number): string[] => [`${at} health`, `${at} press`, `${at} status`];
      const [last, before] = [asked(), Array.from({ length: 9 }, (_, tick) => poll(3 * (tick + 1))).flat()];
      expect(last.slice(0, before.length)).toEqual(before);
      expect(last.slice(before.length).sort()).toEqual([...poll(30), "30 health", "30 read"].sort());
    });

    test("nine minutes after the PC was last listed it is listed again, and nine minutes after that", async () => {
      await waits();
      await show(false);
      asked();
      await advance(9 * MINUTE - 1);
      expect(asked()).toEqual([]);
      await advance(1);
      expect(asked()).toEqual(["540 status", "540 read", "540 health", "540 relay", "540 read", "540 status", "540 refresh", "540 status"]);
      expect(marker()?.listedAt).toBe(START + 9 * MINUTE);
      await advance(9 * MINUTE);
      expect(asked().filter((line) => line.endsWith("refresh"))).toEqual(["1080 refresh"]);
    });

    test("at its end it stops, whatever is on its way, and asks nothing more", async () => {
      const screen = await waits();
      await advance(30 * MINUTE - 3 * SECOND - 1);
      const late = hold("press");
      await advance(3 * SECOND + 1);
      expect(screen.shows()).toBe("expired");
      expect(marker()).toBeNull();
      asked();
      pc.press = 200;
      await late();
      await advance(30 * MINUTE);
      expect(screen.shows()).toBe("expired");
      expect(asked()).toEqual([]);
      expect(jest.getTimerCount()).toBe(0);
    });

    test("a kept wait whose PC does not answer is asked for every 3 s, and goes on once it does", async () => {
      keepAddPcWaiting(wait());
      pc.down = true;
      const screen = await open();
      expect(screen.shows()).toBe("hidden");
      await advance(6 * SECOND);
      expect(asked()).toEqual(["0 status", "3 status", "6 status"]);
      pc.down = false;
      await advance(3 * SECOND);
      expect(screen.shows()).toBe("waiting");
    });

    test("the enrollment is asked about every 3 s until it ended, and at once when the page shows again", async () => {
      const screen = await waits();
      pc.account = ACCOUNT;
      pc.enrolling = true;
      await advance(3 * SECOND);
      expect(screen.shows()).toBe("settling");
      asked();
      await advance(6 * SECOND);
      expect(asked()).toEqual(["6 status", "9 status"]);
      await show(false);
      await advance(30 * SECOND);
      expect(asked()).toEqual([]);
      pc.enrolling = false;
      await show(true);
      expect(asked()).toEqual(["39 status"]);
      expect(screen.shows()).toBe("added");
      expect(jest.getTimerCount()).toBe(0);
    });
  });

  describe("an answer that comes late", () => {
    test("a check answered after its ten seconds ends nothing; the next one does", async () => {
      const screen = await waits();
      await advance(30 * SECOND - 1);
      const late = hold("read");
      await advance(1);
      await show(false);
      row = null;
      await advance(11 * SECOND);
      await late();
      expect(screen.shows()).toBe("waiting");
      await show(true);
      expect(screen.shows()).toBe("declined");
    });

    test("an add taken as the wait was stopped says nothing: the button stays", async () => {
      const screen = await waits();
      const late = hold("press");
      await advance(3 * SECOND);
      await screen.stop();
      expect(screen.shows()).toBe("offer");
      pc.press = 200;
      await late();
      await advance(MINUTE);
      expect(screen.shows()).toBe("offer");
      expect(marker()).toBeNull();
      expect(jest.getTimerCount()).toBe(0);
    });

    test("a poll that never ends holds the next for ten seconds, no longer", async () => {
      const screen = await waits();
      hold("press");
      await advance(3 * SECOND);
      pc.press = 200;
      await advance(9 * SECOND);
      expect(screen.shows()).toBe("waiting");
      await advance(3 * SECOND);
      expect(screen.shows()).toBe("added");
    });

    test("a listing answered after its minute still counts: the PC is not listed again for another nine minutes from then", async () => {
      const screen = await waits();
      await show(false);
      const late = hold("refresh");
      await advance(9 * MINUTE + MINUTE);
      await late();
      expect(screen.shows()).toBe("waiting");
      expect(marker()).toMatchObject({ listed: true, listedAt: START + 10 * MINUTE });
      asked();
      // the retry of the one given up asks, and finds the PC listed a moment ago
      await advance(30 * SECOND);
      expect(asked().some((line) => line.endsWith("refresh"))).toBe(false);
    });

    test("the kept wait's account answered after the screen closed starts nothing", async () => {
      keepAddPcWaiting(wait());
      const late = hold("status");
      const screen = await open();
      await screen.close();
      await late();
      asked();
      await advance(MINUTE);
      expect(asked()).toEqual([]);
      expect(jest.getTimerCount()).toBe(0);
      expect(marker()).not.toBeNull();
    });
  });

  describe("a sign-out in the middle", () => {
    test.each([null, OTHER])("ends the wait at the next poll, and nothing is added or listed (stored then: %s)", async (now) => {
      const screen = await waits();
      signedIn = now;
      pc.press = 200;
      await advance(3 * SECOND);
      expect(screen.shows()).toBe("offer");
      expect(asked()).toEqual(["3 health", "3 status"]);
      expect(pc.account).toBeNull();
      expect(marker()).toBeNull();
      expect(jest.getTimerCount()).toBe(0);
    });

    test("while the PC is being listed again: nothing is written, and the wait ends", async () => {
      const screen = await waits();
      await show(false);
      await advance(9 * MINUTE - 1);
      const late = hold("relay");
      await advance(1);
      signedIn = OTHER;
      asked();
      await late();
      expect(asked()).toEqual([]);
      expect(screen.shows()).toBe("offer");
    });

    test("while the kept wait is taken up: the button, and the wait is dropped", async () => {
      keepAddPcWaiting(wait());
      const late = hold("session");
      const screen = await open();
      signedIn = null;
      await late();
      expect(screen.shows()).toBe("offer");
      expect(marker()).toBeNull();
    });

    test("as the PC was added: nothing is said of it", async () => {
      const screen = await waits();
      pc.account = ACCOUNT;
      const late = hold("status");
      await advance(3 * SECOND);
      signedIn = OTHER;
      await late();
      expect(screen.shows()).toBe("hidden");
      expect(marker()).toBeNull();
    });

    test.each([null, OTHER])("as a kept wait's PC says which it is: nothing is said of it, and the wait is over (stored then: %s)", async (now) => {
      keepAddPcWaiting(wait());
      pc.account = ACCOUNT;
      const late = hold("health");
      const screen = await open();
      signedIn = now;
      await late();
      expect(screen.shows()).toBe("hidden");
      expect(marker()).toBeNull();
    });

    test.each([[null, false], [OTHER, false], [OTHER, true]])("while the enrollment goes on: nothing is said of it any more (stored then: %s, still going on: %s)", async (now, enrolling) => {
      const screen = await waits();
      pc.account = ACCOUNT;
      pc.enrolling = true;
      await advance(3 * SECOND);
      expect(screen.shows()).toBe("settling");
      signedIn = now;
      pc.enrolling = enrolling;
      await advance(3 * SECOND);
      expect(screen.shows()).toBe("hidden");
      expect(jest.getTimerCount()).toBe(0);
    });
  });

  describe("two tabs", () => {
    test("the other tab's wait took the add: this one says so at its next poll, and adds nothing", async () => {
      const screen = await waits();
      pc.account = ACCOUNT;
      await advance(3 * SECOND);
      expect(screen.shows()).toBe("added");
      expect(asked().some((line) => line.endsWith("refresh") || line.endsWith("put"))).toBe(false);
    });

    test("the other tab added the PC to another account: nothing is shown, and the wait is over", async () => {
      const screen = await waits();
      pc.account = OTHER;
      await advance(3 * SECOND);
      expect(screen.shows()).toBe("hidden");
      expect(marker()).toBeNull();
      expect(jest.getTimerCount()).toBe(0);
    });

    test("the other tab listed the PC half a minute ago: this one writes nothing, and is due nine minutes after that", async () => {
      await waits();
      await show(false);
      await advance(8.5 * MINUTE);
      row = { invitedAt: Date.now() };
      await advance(30 * SECOND);
      expect(asked().some((line) => line.endsWith("refresh") || line.endsWith("put"))).toBe(false);
      expect(marker()?.listedAt).toBe(START + 8.5 * MINUTE);
      await advance(8.5 * MINUTE);
      expect(asked().filter((line) => line.endsWith("refresh"))).toEqual(["1050 refresh"]);
    });

    test("another device took the listing away: declined at the next check, and never listed again", async () => {
      const screen = await waits();
      row = null;
      await advance(30 * SECOND);
      expect(screen.shows()).toBe("declined");
      asked();
      await advance(30 * MINUTE);
      expect(asked()).toEqual([]);
      expect(row).toBeNull();
    });

    test("the PC says the listing ran out: the wait is over at once", async () => {
      const screen = await waits();
      pc.press = "listing_expired";
      await advance(3 * SECOND);
      expect(screen.shows()).toBe("lapsed");
      expect(marker()).toBeNull();
      expect(jest.getTimerCount()).toBe(0);
    });
  });

  describe("two copies of the screen", () => {
    test("list the PC again once, and Stop waiting in one ends both", async () => {
      const first = await waits();
      const second = await open();
      expect(second.shows()).toBe("waiting");
      await show(false);
      asked();
      await advance(9 * MINUTE);
      expect(asked().filter((line) => line.endsWith("refresh"))).toEqual(["540 refresh"]);
      await show(true);
      await second.stop();
      await advance(3 * SECOND);
      expect([first.shows(), second.shows()]).toEqual(["offer", "offer"]);
      expect(jest.getTimerCount()).toBe(0);
    });

    test("one goes on with the wait the other began in place of its own", async () => {
      const screen = await waits();
      await act(async () => { keepAddPcWaiting(wait({ until: START + 20 * MINUTE })); });
      await advance(3 * SECOND);
      expect(screen.shows()).toBe("waiting");
      await advance(20 * MINUTE);
      expect(screen.shows()).toBe("expired");
    });
  });

  describe("closing Settings", () => {
    test("ends every timer and keeps the wait: the next screen goes on with it, to the end of the same press", async () => {
      const screen = await waits();
      await advance(MINUTE);
      await screen.close();
      expect(jest.getTimerCount()).toBe(0);
      asked();
      await advance(10 * MINUTE);
      expect(asked()).toEqual([]);
      expect(marker()).not.toBeNull();
      const next = await open();
      expect(next.shows()).toBe("waiting");
      await advance(19 * MINUTE);
      expect(next.shows()).toBe("expired");
    });

    test("while a poll is out: its add is kept for nobody, and the next screen finds it", async () => {
      const screen = await waits();
      const late = hold("press");
      await advance(3 * SECOND);
      await screen.close();
      pc.press = 200;
      await late();
      expect(jest.getTimerCount()).toBe(0);
      expect(marker()).not.toBeNull();
      expect((await open()).shows()).toBe("added");
      expect(marker()).toBeNull();
    });

    test("while the PC is being listed again: nothing is written", async () => {
      const screen = await waits();
      await show(false);
      await advance(9 * MINUTE - 1);
      const late = hold("relay");
      await advance(1);
      await screen.close();
      asked();
      await late();
      expect(asked()).toEqual([]);
      expect(row).toEqual({ invitedAt: START });
    });

    test("while the enrollment goes on: nothing is asked any more", async () => {
      const screen = await waits();
      pc.account = ACCOUNT;
      pc.enrolling = true;
      await advance(3 * SECOND);
      expect(screen.shows()).toBe("settling");
      await screen.close();
      asked();
      await advance(MINUTE);
      expect(asked()).toEqual([]);
      expect(jest.getTimerCount()).toBe(0);
    });
  });
});
