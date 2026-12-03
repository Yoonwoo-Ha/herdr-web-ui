import { describe, expect, it, spyOn } from "bun:test";
import { act, createElement } from "react";
import { FakeAccountService, WEB_REDIRECT } from "../../../shared/account-service-fake.ts";
import type { Machine } from "../../../shared/machines.ts";
import { base64url } from "../../../shared/relay-device.ts";
import { fromBase64Url } from "../../../shared/relay-pair-sas.ts";
import { bounded } from "../../../server/relay/test-helpers.ts";
import { ShellPcs } from "../../components/ShellPcs.tsx";
import { openPage } from "../page.fixture.ts";
import { SettingsProvider } from "../settings.ts";
import { AWAY_KEEP_MS, readKeyPcs, useDesktopKeyPcs, type DesktopKeyPcs, type KeyPcsDeps } from "./desktopPcs.ts";
import { AccountService } from "./service.ts";
import { beginSignIn, finishSignIn, signInReturn } from "./signin.ts";
import { memoryAccountStore, memoryLock, type AccountStore } from "./store.ts";

const SERVICE = "https://account.example";

/**
 * The fake with the service's key routes: `stale` answers a registration as the service does past ten minutes,
 * `unreachable` drops the first registration's connection, `failing` answers it 500 once, `off` has no device keys (G5).
 */
async function desktopSignedIn(subject: string, answer: "fresh" | "stale" | "unreachable" | "failing" | "off") {
  let dropped = false;
  const fake = new FakeAccountService();
  const registered: string[] = [];
  const fetch = async (input: Request | string | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    const refuse = (status: number, code: string): Response => Response.json({ error: { code, message: "no" } }, { status });
    if (url.pathname === "/v1/devices/challenge") return answer === "off" ? refuse(404, "not_found") : Response.json({ challenge_id: "c1", challenge: "challenge-c1", expires_in: 60 });
    if (url.pathname === "/v1/devices" && init?.method === "POST") {
      if (answer === "unreachable" && !dropped) { dropped = true; throw new TypeError("connection lost"); }
      if (answer === "failing" && !dropped) { dropped = true; return refuse(500, "internal"); }
      const body = JSON.parse(String(init.body)) as { key: string; label?: string };
      registered.push(body.label ?? "");
      return answer !== "stale" ? Response.json({ no: 4, key: body.key }) : refuse(403, "session_not_fresh");
    }
    return fake.fetch(input, init);
  };
  const store: AccountStore = memoryAccountStore();
  fake.signInAs("github", subject);
  const start = await beginSignIn("github", { store, service: SERVICE, redirectUri: WEB_REDIRECT });
  await finishSignIn(signInReturn(new URL((await fake.fetch(start)).headers.get("location") ?? "").hash)!, { store, fetch });
  const openable: Parameters<KeyPcsDeps["openable"]>[0][] = [];
  const deps = {
    service: new AccountService({ store, fetch, lock: memoryLock() }), store, devices: async () => [],
    openable: ((pcs) => { openable.push(pcs); return []; }) as KeyPcsDeps["openable"],
  };
  return { deps, store, registered, openable };
}

describe("the desktop app's own key to the account's PCs", () => {
  it("registers this sign-in's key under the app's name, then reads the PCs that key opens", async () => {
    const { deps, registered, openable, store } = await desktopSignedIn("desk-fresh", "fresh");
    expect(await readKeyPcs(deps, "Ovis Desktop (Mac)")).toMatchObject({ kind: "listed", pcs: [] });
    expect(registered).toEqual(["Ovis Desktop (Mac)"]);
    expect((await store.get("signin_key"))?.no).toBe(4);
    expect(openable).toHaveLength(1);
    // registered once: the next read uses the kept key
    await readKeyPcs(deps, "Ovis Desktop (Mac)");
    expect(registered).toHaveLength(1);
  });

  it("a sign-in the service no longer takes a key for is asked once, then told to sign in again", async () => {
    const { deps, registered, openable } = await desktopSignedIn("desk-stale", "stale");
    const first = await readKeyPcs(deps, "Ovis Desktop (Mac)");
    expect(first.kind).toBe("no-key");
    expect(await readKeyPcs(deps, "Ovis Desktop (Mac)")).toEqual(first);
    expect(registered).toHaveLength(1);
    expect(openable).toEqual([]);
  });

  it.each([["could not be reached", "unreachable"], ["answered 500", "failing"]] as const)("a service that %s is asked again on the next read, and no sign-in again is offered for it", async (_said, answer) => {
    const { deps, registered } = await desktopSignedIn(`desk-${answer}`, answer);
    await expect(readKeyPcs(deps, "Ovis Desktop (Mac)")).rejects.toThrow();
    expect(await readKeyPcs(deps, "Ovis Desktop (Mac)")).toMatchObject({ kind: "listed", pcs: [] });
    expect(registered.at(-1)).toBe("Ovis Desktop (Mac)");
  });

  it("a service without device keys lists nothing to open and asks for no sign-in again", async () => {
    const { deps } = await desktopSignedIn("desk-off", "off");
    expect(await readKeyPcs(deps, "Ovis Desktop (Mac)")).toEqual({ kind: "listed", pcs: [] });
  });

  it("signed out, nothing is asked", async () => {
    const { deps, registered } = await desktopSignedIn("desk-out", "fresh");
    await deps.store.set("session", undefined);
    expect(await readKeyPcs(deps, "Ovis Desktop (Mac)")).toEqual({ kind: "signed-out" });
    expect(registered).toEqual([]);
  });
});

const office = { server_id: "b".repeat(32), server_public_key: "pinned-key", relay: "wss://relay.example", name: "Office" };
const relayApi = "/api/machines/relay/account";
/** every URL the hook asked for in the current withDesktopLink */
const requested: string[] = [];
type Roster = readonly Pick<Machine, "id" | "relay" | "server_id">[];

async function withDesktopLink(answer: (path: string, init: RequestInit | undefined) => Response | Promise<Response>, run: (fixture: {
  readonly store: AccountStore;
  readonly page: ReturnType<typeof openPage>;
  readonly checked: ReturnType<typeof Promise.withResolvers<Awaited<ReturnType<KeyPcsDeps["check"]>>>>;
  readonly checks: () => number;
  readonly recheck: () => void;
  readonly setRoster: (roster: Roster) => Promise<void>;
}) => Promise<void>, initialRoster: Roster = []) {
  const { deps, store } = await desktopSignedIn("desk-driving", "fresh");
  requested.length = 0;
  const page = openPage();
  const checked = Promise.withResolvers<Awaited<ReturnType<KeyPcsDeps["check"]>>>();
  let checks = 0;
  const load = async (): Promise<KeyPcsDeps> => ({ ...deps, openable: () => [office], check: () => { checks++; return checked.promise; } });
  // answered by path; the sign stream's query (its key) is kept for the tests that read it
  const fetched = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
    requested.push(String(input));
    return answer(String(input).split("?")[0]!, init);
  }, { preconnect: globalThis.fetch.preconnect }));
  let hook: DesktopKeyPcs | undefined;
  function Probe({ roster }: { roster: Roster }) {
    hook = useDesktopKeyPcs(true, true, load, roster);
    return createElement(ShellPcs, hook);
  }
  const setRoster = (roster: Roster) => page.render(createElement(SettingsProvider, null, createElement(Probe, { roster })));
  try {
    await setRoster(initialRoster);
    await run({ store, page, checked, checks: () => checks, recheck: () => hook?.recheck(office.server_id), setRoster });
  } finally {
    await page.close();
    fetched.mockRestore();
  }
}

function signs(lines: (tell: (line: object) => void) => void): Response {
  return new Response(new ReadableStream<Uint8Array>({
    start: (controller) => lines((line) => controller.enqueue(new TextEncoder().encode(`${JSON.stringify(line)}\n`))),
  }), { headers: { "content-type": "application/x-ndjson" } });
}

const answered = { kind: "answered", route: "relay", rttMs: 1 } as const;

it("keeps the signs stream through a short trip to another app, closes it once hidden for AWAY_KEEP_MS, and re-offers its PC when shown", async () => {
  const streams: AbortSignal[] = [];
  const offeredOn: number[] = [];
  // each offer arrives after its stream's ready line is read: the test waits for it, not for a turn of the loop
  const offers = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  let hidden = false;
  // the return window's timers, run by the test as their time comes, and cancelled as the page cancels them; every other
  // timer runs as it would
  const away = new Map<number, () => void>();
  let nextTimer = 1e9;
  const original = globalThis.setTimeout, originalClear = globalThis.clearTimeout;
  const timers = spyOn(globalThis, "setTimeout").mockImplementation(((callback: () => void, ms?: number, ...rest: unknown[]) => {
    if (ms !== AWAY_KEEP_MS) return original(callback, ms, ...rest);
    away.set(++nextTimer, callback);
    return nextTimer;
  }) as unknown as typeof setTimeout);
  const clears = spyOn(globalThis, "clearTimeout").mockImplementation(((id?: number) => { if (!away.delete(id as number)) originalClear(id); }) as typeof clearTimeout);
  const timeComes = () => act(async () => { for (const [id, expire] of [...away]) { away.delete(id); expire(); } });
  await withDesktopLink((path, init) => {
    if (path === `${relayApi}/signs` && init?.signal) {
      streams.push(init.signal);
      return signs((tell) => tell({ ready: true }));
    }
    if (path === `${relayApi}/open`) {
      offeredOn.push(streams.length);
      offers[offeredOn.length - 1]?.resolve();
      return Response.json({ machine: { id: "account-office" } });
    }
    return new Response(null, { status: 404 });
  }, async ({ page, checked }) => {
    const doc = page.window.document;
    Object.defineProperty(doc, "hidden", { get: () => hidden });
    Object.defineProperty(doc, "visibilityState", { get: () => hidden ? "hidden" : "visible" });
    const show = (next: boolean) => act(async () => {
      hidden = !next;
      doc.dispatchEvent(new page.window.Event("visibilitychange"));
    });
    await act(async () => { checked.resolve(answered); });
    await bounded(offers[0]!.promise);
    expect(offeredOn).toEqual([1]);
    // another app over the window, then back: the PCs never closed, so nothing is offered again, even once the return
    // window the trip started would have ended
    await show(false);
    await show(true);
    await timeComes();
    expect(streams.map((signal) => signal.aborted)).toEqual([false]);
    expect(offeredOn).toEqual([1]);
    // hidden for the whole return window: the stream goes, and the PCs with it (the server's 15 s later)
    await show(false);
    await timeComes();
    expect(streams.map((signal) => signal.aborted)).toEqual([true]);
    await show(true);
    expect(streams.map((signal) => signal.aborted)).toEqual([true, false]);
    await bounded(offers[1]!.promise);
    expect(offeredOn).toEqual([1, 2]);
  }).finally(() => { timers.mockRestore(); clears.mockRestore(); });
});

it("opens an answered PC on the window's server, and opens it again after the signs stream reconnects", async () => {
  const first = Promise.withResolvers<unknown>();
  const reopened = Promise.withResolvers<unknown>();
  const requests: unknown[] = [];
  let stream: ReadableStreamDefaultController<Uint8Array> | undefined;
  let streamCount = 0;
  await withDesktopLink((path, init) => {
    if (path === `${relayApi}/signs`) {
      streamCount++;
      return new Response(new ReadableStream<Uint8Array>({ start(controller) {
        stream = controller;
        controller.enqueue(new TextEncoder().encode('{"ready":true}\n'));
      } }));
    }
    if (path === `${relayApi}/open` && init?.method === "POST") {
      const body: unknown = JSON.parse(String(init.body));
      requests.push(body);
      (streamCount === 1 ? first : reopened).resolve(body);
      return Response.json({ machine: { id: "account-office" } });
    }
    return new Response(null, { status: 404 });
  }, async ({ checked, store }) => {
    expect(requests).toEqual([]);
    await act(async () => { checked.resolve(answered); });
    const key = await store.get("signin_key");
    expect(key?.key.public_spki).toBeDefined();
    const expected = { pc: office, public_key: key?.key.public_spki };
    expect(await first.promise).toEqual(expected);
    stream?.close();
    expect(await reopened.promise).toEqual(expected);
    expect(requests).toEqual([expected, expected]);
  });
});

it("answers a signs-stream challenge with a signature made by the sign-in key", async () => {
  const id = "relay-auth-1", nonce = new Uint8Array(32).fill(9);
  const reply = Promise.withResolvers<{ id: string; signature: string }>();
  let tell: ((line: object) => void) | undefined;
  await withDesktopLink((path, init) => {
    if (path === `${relayApi}/signs`) return signs((send) => { tell = send; send({ ready: true }); });
    if (path === `${relayApi}/open`) {
      tell?.({ id, server_id: office.server_id, nonce: base64url(nonce) });
      return Response.json({ machine: { id: "account-office" } });
    }
    if (path === `${relayApi}/sign` && init?.method === "POST") {
      reply.resolve(JSON.parse(String(init.body)));
      return new Response(null, { status: 204 });
    }
    return new Response(null, { status: 404 });
  }, async ({ checked, store }) => {
    await act(async () => { checked.resolve(answered); });
    const signed = await reply.promise;
    const key = await store.get("signin_key");
    if (key === undefined) throw new Error("Expected the registered sign-in key");
    const algorithm = { name: "ECDSA", namedCurve: "P-256", hash: "SHA-256" };
    const spki = await crypto.subtle.importKey("spki", Uint8Array.from(fromBase64Url(key.key.public_spki)), algorithm, false, ["verify"]);
    const message = new TextEncoder().encode(`ovis-relay-auth/1${"\t".repeat(32)}${office.server_id}`);
    expect(signed.id).toBe(id);
    expect(await crypto.subtle.verify(algorithm, spki, Uint8Array.from(fromBase64Url(signed.signature)), message)).toBe(true);
    // the stream names the key it signs for, so the server ends what another key opened
    expect(requested.filter((url) => url.startsWith(`${relayApi}/signs`))).toEqual([`${relayApi}/signs?public_key=${key.key.public_spki}`]);
  });
});

it.each(["session", "signin_key"] as const)("does not send a signature if the %s changes while signing", async (record) => {
  const signing = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<ArrayBuffer>();
  const opened = Promise.withResolvers<void>();
  let tell: ((line: object) => void) | undefined;
  const replies: string[] = [];
  await withDesktopLink((path, init) => {
    if (path === `${relayApi}/signs`) return signs((send) => { tell = send; send({ ready: true }); });
    if (path === `${relayApi}/open`) {
      opened.resolve();
      return Response.json({ machine: { id: "account-office" } });
    }
    if (path === `${relayApi}/sign`) {
      replies.push(JSON.parse(String(init?.body)).id);
      return new Response(null, { status: 204 });
    }
    return new Response(null, { status: 404 });
  }, async ({ checked, store }) => {
    await act(async () => { checked.resolve(answered); });
    await opened.promise;
    const cryptoSign = spyOn(crypto.subtle, "sign").mockImplementation(async () => {
      signing.resolve();
      return finish.promise;
    });
    try {
      const nonce = base64url(new Uint8Array(32).fill(9));
      tell?.({ id: "stale", server_id: office.server_id, nonce });
      await signing.promise;
      await act(async () => {
        if (record === "session") await store.set("session", undefined);
        else await store.set("signin_key", undefined);
        finish.resolve(new ArrayBuffer(64));
      });
      expect(replies).toEqual([]);
    } finally {
      cryptoSign.mockRestore();
    }
  });
});

it("keeps the own-page link when the server refuses to open an answered PC", async () => {
  const refused = Promise.withResolvers<void>();
  await withDesktopLink((path) => {
    if (path === `${relayApi}/signs`) return signs((tell) => tell({ ready: true }));
    if (path === `${relayApi}/open`) {
      refused.resolve();
      return Response.json({ error: { code: "already_listed", message: "PC already listed" } }, { status: 409 });
    }
    return new Response(null, { status: 404 });
  }, async ({ page, checked }) => {
    await act(async () => { checked.resolve(answered); });
    await refused.promise;
    const link = page.one(`a[href="/s/${office.server_id}/"]`);
    expect(link.textContent).toBe("Office");
    expect(link.closest("li")?.getAttribute("data-pc-state")).toBe("on");
  });
});

it.each(["a fresh answered check", "the conflicting roster row leaving"] as const)("retries a refused open on %s", async (trigger) => {
  const roster: Roster = trigger === "a fresh answered check" ? [] : [{ id: "paired-office", server_id: office.server_id }];
  const first = Promise.withResolvers<Response>();
  // each open says it arrived: the hook sends it from its own effects, after the act that set it off may have ended
  const arrived = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  let opens = 0;
  await withDesktopLink((path) => {
    if (path === `${relayApi}/signs`) return signs((tell) => tell({ ready: true }));
    if (path === `${relayApi}/open`) {
      arrived[opens]?.resolve();
      if (++opens === 1) return first.promise;
      return Response.json({ machine: { id: "account-office" } });
    }
    return new Response(null, { status: 404 });
  }, async ({ checked, checks, recheck, setRoster }) => {
    await act(async () => { checked.resolve(answered); });
    await arrived[0]!.promise;
    expect(opens).toBe(1);
    await act(async () => {
      first.resolve(trigger === "a fresh answered check"
        ? Response.json({}, { status: 502 })
        : Response.json({ error: { code: "already_listed", message: "PC already listed" } }, { status: 409 }));
    });
    expect(opens).toBe(1);
    if (trigger === "a fresh answered check") await act(async () => { recheck(); });
    else await setRoster([]);
    await arrived[1]!.promise;
    expect({ opens, checks: checks() }).toEqual({ opens: 2, checks: trigger === "a fresh answered check" ? 2 : 1 });
    await act(async () => { recheck(); });
    expect(opens).toBe(2);
  }, roster);
});
