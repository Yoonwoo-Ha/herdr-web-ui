import { describe, expect, it, setSystemTime, spyOn } from "bun:test";
import { bytesToHex } from "@noble/hashes/utils.js";
import { act, createElement } from "react";
import { MACHINE_ACTIONS, WINDOW_PC_GRACE_MS, type Machine } from "../../../shared/machines.ts";
import { base64url } from "../../../shared/relay-device.ts";
import { fromBase64Url } from "../../../shared/relay-pair-sas.ts";
import { generateKeyPair } from "../../../shared/relay-e2ee.ts";
import { deriveServerId } from "../../../shared/relay-server-proof.ts";
import { bounded, TestClock } from "../../../server/relay/test-helpers.ts";
import { ShellPcs } from "../../components/ShellPcs.tsx";
import { openPage } from "../page.fixture.ts";
import { NO_ROSTER_MS } from "../relay/pcHub.ts";
import { accountOpenablePcs } from "../relay/pcPick.ts";
import type { PcFinding } from "../relay/pcStatus.ts";
import { SettingsProvider } from "../settings.ts";
import { AWAY_KEEP_MS, OPEN_RETRY_MS, RECHECK_MS, readKeyPcs, useDesktopKeyPcs, type DesktopKeyPcs, type KeyPcsDeps } from "./desktopPcs.ts";
import { desktopSignedIn } from "./desktopSignedIn.test-helpers.ts";
import { ACCOUNT_PCS_CHANGED_EVENT } from "./myPcs.ts";
import { AccountService, SignedOutError } from "./service.ts";
import { ACCOUNT_SESSION_EVENT, type AccountStore } from "./store.ts";
import { markPcRemoved, readRemovals } from "../relay/removedPcs.ts";
import { keptFinding } from "../relay/keptPcFacts.ts";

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

  it("opens an account PC added before this device joined as any other, and not once the account drops it or this device signs out", async () => {
    const pair = generateKeyPair();
    const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
    const older = { server_id: deriveServerId(pair.publicKey), label: "Office", added_at: ago(3 * 864e5), last_seen_at: ago(60_000), public_key: bytesToHex(pair.publicKey),
      relay: "wss://relay.ovis.sh", new_until: null, admitted_at: ago(3 * 864e5), admitted_before_you: true };
    let listed: unknown[] = [older];
    const { deps } = await desktopSignedIn("desk-older", "fresh", () => listed);
    const read = () => readKeyPcs({ ...deps, openable: accountOpenablePcs }, "Ovis Desktop (Mac)");
    expect(await read()).toMatchObject({ kind: "listed", pcs: [{ server_id: older.server_id, relay: older.relay, name: "Office" }] });
    listed = [];
    expect(await read()).toMatchObject({ kind: "listed", pcs: [] });
    listed = [older];
    await deps.store.set("session", undefined);
    expect(await read()).toEqual({ kind: "signed-out" });
  });

  it.each([
    ["48 hours ahead", 48 * 3_600_000],
    ["48 hours behind", -48 * 3_600_000],
  ])("opens a PC despite the old service's new-PC window, with this device's clock %s", async (_case, shift) => {
    const pair = generateKeyPair();
    const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
    const fresh = { server_id: deriveServerId(pair.publicKey), label: "New desk", added_at: ago(3_600_000), last_seen_at: ago(60_000), public_key: bytesToHex(pair.publicKey),
      relay: "wss://relay.ovis.sh", new_until: new Date(Date.now() + 3_600_000).toISOString(), admitted_at: ago(3_600_000) };
    const listed: unknown[] = [fresh];
    const { deps } = await desktopSignedIn(`desk-clock-${shift}`, "fresh", () => listed);
    const read = () => readKeyPcs({ ...deps, openable: accountOpenablePcs }, "Ovis Desktop (Mac)");
    setSystemTime(new Date(Date.now() + shift));
    try {
      expect(await read()).toMatchObject({ kind: "listed", pcs: [{ server_id: fresh.server_id, name: "New desk" }] });
    } finally { setSystemTime(); }
  });

  it("marks a PC the account has not heard from for 15 minutes off, and one heard from lately not", async () => {
    const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
    const entry = (label: string, lastSeen: number) => {
      const pair = generateKeyPair();
      return { server_id: deriveServerId(pair.publicKey), label, added_at: ago(864e5), last_seen_at: ago(lastSeen), public_key: bytesToHex(pair.publicKey),
        relay: "wss://relay.ovis.sh", new_until: null, admitted_at: ago(864e5), admitted_before_you: true };
    };
    const stale = entry("Stale", 20 * 60_000), fresh = entry("Fresh", 60_000);
    const { deps } = await desktopSignedIn("desk-stale", "fresh", () => [stale, fresh]);
    const read = await readKeyPcs({ ...deps, openable: accountOpenablePcs }, "Ovis Desktop (Mac)");
    const pcs = read.kind === "listed" ? read.pcs : [];
    expect(pcs.map((pc) => [pc.name, pc.off])).toEqual([["Fresh", undefined], ["Stale", true]]);
  });

  it("opens the PC without interpreting an old window against the service clock", async () => {
    const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
    const pair = generateKeyPair();
    const fresh = { server_id: deriveServerId(pair.publicKey), label: "Fresh", added_at: ago(60_000), last_seen_at: ago(60_000), public_key: bytesToHex(pair.publicKey),
      relay: "wss://relay.ovis.sh", new_until: new Date(Date.now() + 30 * 60_000).toISOString(), admitted_at: ago(60_000), admitted_before_you: true };
    const { deps } = await desktopSignedIn("desk-window", "fresh", () => [fresh], () => Date.now() + 60 * 60_000);
    const read = await readKeyPcs({ ...deps, openable: accountOpenablePcs }, "Ovis Desktop (Mac)");
    expect(read).toMatchObject({ kind: "listed", pcs: [{ server_id: fresh.server_id }] });
  });

  it("signed out, nothing is asked", async () => {
    const { deps, registered } = await desktopSignedIn("desk-out", "fresh");
    await deps.store.set("session", undefined);
    expect(await readKeyPcs(deps, "Ovis Desktop (Mac)")).toEqual({ kind: "signed-out" });
    expect(registered).toEqual([]);
  });

  it.each([
    { said: "with reason device_removed", reason: "device_removed", kind: "removed" },
    { said: "without a reason", reason: undefined, kind: "signed-out" },
  ] as const)("a request refused $said reads $kind, and asks the account for its PCs alone", async ({ reason, kind }) => {
    const { deps, store } = await desktopSignedIn(`refused-${kind}`, "fresh");
    await readKeyPcs(deps, "Desktop");
    const session = await deps.service.session();
    if (session?.sign_in_id === undefined) throw new Error("Expected a sign-in");
    const asked: string[] = [];
    const service = new AccountService({ store, fetch: async (input) => {
      const path = new URL(String(input)).pathname;
      asked.push(path);
      return path === "/v1/token" ? Response.json({ error: { code: "invalid_grant" } }, { status: 400 })
        : Response.json({ error: { code: "unauthorized", message: "device_removed", ...(reason === undefined ? {} : { reason }) } }, { status: 401 });
    } });
    const read = () => readKeyPcs({ ...deps, service }, "Desktop");
    await expect(read()).rejects.toBeInstanceOf(SignedOutError);
    expect(await read()).toEqual(kind === "removed" ? { kind, account: session.account, sign_in_id: session.sign_in_id, pcs: [] } : { kind });
    expect(asked.filter((path) => path !== "/v1/token")).toEqual(["/v1/pcs"]);
  });

  it("a removal first said after a restart keeps the names the sign-in last listed, and a sign-out drops them", async () => {
    const pair = generateKeyPair();
    const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
    const office = { server_id: deriveServerId(pair.publicKey), label: "Office", added_at: ago(3 * 864e5), last_seen_at: ago(60_000), public_key: bytesToHex(pair.publicKey),
      relay: "wss://relay.ovis.sh", new_until: null, admitted_at: ago(3 * 864e5), admitted_before_you: true };
    const { deps, store } = await desktopSignedIn("restart-removed", "fresh", () => [office]);
    await readKeyPcs({ ...deps, openable: accountOpenablePcs }, "Desktop");
    const session = await deps.service.session();
    if (session?.sign_in_id === undefined) throw new Error("Expected a sign-in");
    // a restart: a new service on the same store, whose first request this sign-in makes is refused as removed
    const restarted = new AccountService({ store, fetch: async () => Response.json({ error: { code: "unauthorized", reason: "device_removed" } }, { status: 401 }) });
    const read = () => readKeyPcs({ ...deps, service: restarted, openable: accountOpenablePcs }, "Desktop");
    await expect(read()).rejects.toBeInstanceOf(SignedOutError);
    expect(await read()).toEqual({ kind: "removed", account: session.account, sign_in_id: session.sign_in_id, pcs: [{ server_id: office.server_id, name: "Office" }] });
    expect(await store.get("listed_pcs")).toBeUndefined();

    const other = await desktopSignedIn("restart-signed-out", "fresh", () => [office]);
    await readKeyPcs({ ...other.deps, openable: accountOpenablePcs }, "Desktop");
    expect((await other.store.get("listed_pcs"))?.pcs).toEqual([{ server_id: office.server_id, name: "Office" }]);
    await other.deps.service.signOut();
    expect(await other.store.get("listed_pcs")).toBeUndefined();
  });

  it.each(["expired", "removed", "new-sign-in"] as const)("a refresh refused as %s only retires the proven sign-in", async (kind) => {
    const { deps, store } = await desktopSignedIn(`refresh-${kind}`, "fresh");
    await readKeyPcs(deps, "Desktop");
    const session = await deps.service.session();
    if (!session) throw new Error("Expected a sign-in");
    await store.set("session", { ...session, expires_at: 0 });
    const service = new AccountService({ store, fetch: async (input) => {
      expect(new URL(String(input)).pathname).toBe("/v1/token");
      if (kind === "new-sign-in") await store.set("session", { ...session, sign_in_id: "replacement", refresh_token: "replacement" });
      return Response.json({ error: { code: "invalid_grant", message: "device_removed", ...(kind === "expired" ? {} : { reason: "device_removed" }) } }, { status: 400 });
    } });
    await expect(service.listPcs()).rejects.toBeInstanceOf(SignedOutError);
    expect((await service.session())?.sign_in_id).toBe(kind === "new-sign-in" ? "replacement" : undefined);
    expect((await store.get("removed_signin"))?.sign_in_id).toBe(kind === "removed" ? session.sign_in_id : undefined);
  });
});

const office = { server_id: "b".repeat(32), server_public_key: "pinned-key", relay: "wss://relay.example", name: "Office" };
const relayApi = "/api/machines/relay/account";
/** every URL the hook asked for in the current withDesktopLink */
const requested: string[] = [];
type Roster = readonly (Pick<Machine, "id" | "relay" | "server_id"> & Partial<Pick<Machine, "state" | "error">>)[];

async function withDesktopLink(answer: (path: string, init: RequestInit | undefined) => Response | Promise<Response>, run: (fixture: {
  readonly store: AccountStore;
  readonly page: ReturnType<typeof openPage>;
  readonly checked: ReturnType<typeof Promise.withResolvers<Awaited<ReturnType<KeyPcsDeps["check"]>>>>;
  readonly checks: () => number;
  readonly recheck: () => void;
  readonly setRoster: (roster: Roster) => Promise<void>;
  readonly setDirectory: (pcs: ReturnType<KeyPcsDeps["openable"]>, event?: string) => Promise<void>;
  /** "Remove PC…" of a PC the window opened (DesktopKeyPcs.remove), and its Add back (DesktopKeyPcs.restore) */
  readonly remove: (serverId: string) => void;
  readonly restore: (serverId: string) => void;
  /** the PCs the window lists (DesktopKeyPcs.pcs) */
  readonly listed: () => readonly string[];
  /** the window loaded anew on the same profile (a restart, an update): nothing but what it keeps on disk carries over */
  readonly remount: () => Promise<void>;
}) => Promise<void>, initialRoster: Roster = [], checkAnswer?: (check: number) => Promise<Awaited<ReturnType<KeyPcsDeps["check"]>>> | undefined, initialDirectory: ReturnType<KeyPcsDeps["openable"]> = [office], reading?: Promise<void>) {
  const { deps, store } = await desktopSignedIn("desk-driving", "fresh");
  if (reading) await readKeyPcs(deps, "Desktop"); // a reload already holds its registered key
  requested.length = 0;
  const page = openPage();
  const checked = Promise.withResolvers<Awaited<ReturnType<KeyPcsDeps["check"]>>>();
  let checks = 0;
  let directory = [...initialDirectory];
  const load = async (): Promise<KeyPcsDeps> => ({ ...deps, devices: async () => { await reading; return []; }, openable: () => [...directory], check: () => { checks++; return checkAnswer?.(checks) ?? checked.promise; } });
  // answered by path; the sign stream's query (its key) is kept for the tests that read it
  const fetched = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
    requested.push(String(input));
    return answer(String(input).split("?")[0]!, init);
  }, { preconnect: globalThis.fetch.preconnect }));
  let hook: DesktopKeyPcs | undefined;
  function Probe({ roster }: { roster: Roster }) {
    // a roster entry that does not say otherwise brought a good roster
    hook = useDesktopKeyPcs(true, true, load, roster.map((machine) => ({ state: "connected" as const, ...machine })));
    return createElement(ShellPcs, hook);
  }
  const setRoster = (roster: Roster) => page.render(createElement(SettingsProvider, null, createElement(Probe, { roster })));
  const setDirectory = (pcs: ReturnType<KeyPcsDeps["openable"]>, event = ACCOUNT_SESSION_EVENT) => act(async () => {
    directory = [...pcs];
    page.window.dispatchEvent(new page.window.Event(event));
  });
  const remount = async () => { await page.render(null); await setRoster(initialRoster); };
  try {
    await setRoster(initialRoster);
    await run({ store, page, checked, checks: () => checks, recheck: () => hook?.recheck(office.server_id), setRoster, setDirectory,
      remove: (serverId) => { hook?.remove(serverId); }, restore: (serverId) => { hook?.restore(serverId); }, listed: () => hook?.pcs.map((pc) => pc.server_id) ?? [], remount });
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

/** Advance only this deadline; rendering, stream delivery and bounded event waits keep their real timers. */
function deadlineClock(ms: number) {
  const clock = new TestClock(), cancels = new Map<number, () => void>();
  const original = globalThis.setTimeout, clear = globalThis.clearTimeout;
  let id = 0;
  const setTimer = spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, delay?: number, ...args: unknown[]) => {
    if (delay !== ms) return original(run, delay, ...args);
    cancels.set(--id, clock.setTimeout(run, ms));
    return id;
  }) as unknown as typeof setTimeout);
  const clearTimer = spyOn(globalThis, "clearTimeout").mockImplementation(((timer?: number) => {
    const cancel = cancels.get(timer!);
    if (cancel) cancel(); else clear(timer);
  }) as typeof clearTimeout);
  return { advance: (by: number) => act(async () => { clock.advance(by); }), restore: () => { setTimer.mockRestore(); clearTimer.mockRestore(); } };
}

it("a reloaded window keeps its signer during the directory read and resumes its listed tree without a probe or another open", async () => {
  const directory = Promise.withResolvers<void>(), stream = Promise.withResolvers<void>(), signed = Promise.withResolvers<void>();
  const removed = "a".repeat(32);
  const actions: string[] = [];
  try {
    await withDesktopLink((path, init) => {
      if (path === `${relayApi}/signs`) return signs((send) => {
        send({ ready: true, retained: [office.server_id, removed] });
        send({ id: "removed", server_id: removed, nonce: base64url(new Uint8Array(32)) });
        send({ id: "resume", server_id: office.server_id, nonce: base64url(new Uint8Array(32)) });
        stream.resolve();
      });
      if (path === `${relayApi}/sign`) {
        actions.push(JSON.parse(String(init?.body)).id);
        signed.resolve();
        return new Response(null, { status: 204 });
      }
      if (path === `${relayApi}/close`) {
        actions.push(`close:${JSON.parse(String(init?.body)).server_id}`);
        return Response.json({ ok: true });
      }
      actions.push(path);
      return Response.json({ ok: true });
    }, async ({ checked }) => {
      await bounded(stream.promise, 1500);
      expect(actions).toEqual([]);
      await act(async () => { directory.resolve(); });
      await bounded(signed.promise, 1500);
      await act(async () => { checked.resolve(answered); });
      expect(actions).toEqual([`close:${removed}`, "resume"]);
    }, [{ id: `account-${office.server_id}`, server_id: office.server_id }], undefined, [office], directory.promise);
  } finally { directory.resolve(); }
});

it("releases the retained tunnel signer at grace when the directory fails, without signing or renewing on another failed read", async () => {
  const directory = Promise.withResolvers<void>(), ready = Promise.withResolvers<void>();
  const streams: AbortSignal[] = [], actions: string[] = [];
  const clock = deadlineClock(WINDOW_PC_GRACE_MS);
  try {
    await withDesktopLink((path, init) => {
      if (path === `${relayApi}/signs` && init?.signal) {
        streams.push(init.signal);
        return signs((send) => {
          send({ ready: true, retained: [office.server_id] });
          send({ id: "unconfirmed", server_id: office.server_id, nonce: base64url(new Uint8Array(32)) });
          ready.resolve();
        });
      }
      actions.push(path);
      return Response.json({ ok: true });
    }, async ({ setDirectory }) => {
      await bounded(ready.promise);
      const list = spyOn(AccountService.prototype, "listPcs").mockRejectedValue(new Error("directory unavailable"));
      try {
        await clock.advance(WINDOW_PC_GRACE_MS - 1);
        await setDirectory([office]); // a retry must not buy another grace
        expect(list).toHaveBeenCalledTimes(1);
        expect(streams.map((s) => s.aborted)).toEqual([false]);
        await clock.advance(1);
        expect(streams.map((s) => s.aborted)).toEqual([true]);
        await setDirectory([office]);
        expect(streams).toHaveLength(1);
        expect(actions).toEqual([]);
      } finally { list.mockRestore(); }
      // Once the directory does answer, the window can subscribe again with the same key.
      await act(async () => { directory.resolve(); });
      await setDirectory([office]);
      expect(streams.map((s) => s.aborted)).toEqual([true, false]);
    }, [{ id: `account-${office.server_id}`, server_id: office.server_id }], undefined, [office], directory.promise);
  } finally { directory.resolve(); clock.restore(); }
});

it("leaves a retained tunnel reconnecting on its server past the first-roster deadline", async () => {
  const signed = Promise.withResolvers<void>();
  const actions: string[] = [];
  const clock = deadlineClock(NO_ROSTER_MS);
  try {
    await withDesktopLink((path) => {
      if (path === `${relayApi}/signs`) return signs((send) => {
        send({ ready: true, retained: [office.server_id] });
        send({ id: "resumed", server_id: office.server_id, nonce: base64url(new Uint8Array(32)) });
      });
      actions.push(path);
      if (path === `${relayApi}/sign`) signed.resolve();
      return Response.json({ ok: true });
    }, async ({ page }) => {
      await bounded(signed.promise, 1_500);
      await clock.advance(NO_ROSTER_MS);
      expect(actions).toEqual([`${relayApi}/sign`]);
      expect(page.one(".shell-pc").getAttribute("data-pc-state")).not.toBe("failed");
    }, [{ id: `account-${office.server_id}`, server_id: office.server_id, state: "reconnecting" }], undefined, [office], Promise.resolve());
  } finally { clock.restore(); }
});

it.each([
  ["stays away past it: the window fails it as a new open's deadline does, and closes it", false],
  ["comes back before it: the tunnel stays as it was", true],
] as const)("waits a resumed tunnel's first-roster deadline only while its server says its herdr is away, and one whose herdr %s", async (_case, back) => {
  const signed = Promise.withResolvers<void>();
  const actions: string[] = [];
  const clock = deadlineClock(NO_ROSTER_MS);
  const away = { id: `account-${office.server_id}`, server_id: office.server_id, state: "reconnecting" as const, error: "Remote herdr unavailable (502)" };
  try {
    await withDesktopLink((path, init) => {
      if (path === `${relayApi}/signs`) return signs((send) => {
        send({ ready: true, retained: [office.server_id] });
        send({ id: "resumed", server_id: office.server_id, nonce: base64url(new Uint8Array(32)) });
      });
      if (path === `${relayApi}/close`) actions.push(`close:${JSON.parse(String(init?.body)).server_id}`);
      if (path === `${relayApi}/sign`) signed.resolve();
      return Response.json({ ok: true });
    }, async ({ page, setRoster }) => {
      await bounded(signed.promise, 1_500);
      if (back) await setRoster([{ ...away, state: "connected", error: null }]);
      await clock.advance(NO_ROSTER_MS);
      expect(actions).toEqual(back ? [] : [`close:${office.server_id}`]);
      expect(page.one(".shell-pc").getAttribute("data-pc-state") === "failed").toBe(!back);
    }, [away], undefined, [office], Promise.resolve());
  } finally { clock.restore(); }
});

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
    const expected = { pc: office, public_key: key?.key.public_spki, actions: [...MACHINE_ACTIONS] };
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

it("keeps a PC the account calls off in the off fold while it is checked, never as a spinner, and moves it up once the check answers", async () => {
  const started = Promise.withResolvers<void>();
  await withDesktopLink(() => new Response(null, { status: 404 }), async ({ page, checked }) => {
    await bounded(started.promise);
    await act(async () => {});
    const row = () => page.one(`a[href="/s/${office.server_id}/"]`).closest("li");
    expect(row()?.getAttribute("data-pc-state")).toBe("off");
    expect(row()?.querySelector('[data-state="checking"]')).toBeNull();
    await act(async () => { checked.resolve(answered); });
    expect(row()?.getAttribute("data-pc-state")).toBe("on");
  }, [], () => { started.resolve(); return undefined; }, [{ ...office, off: true }]);
});

it("follows the account's word on a PC while its first check runs: off as the account stops hearing from it, checking again once it does", async () => {
  const started = Promise.withResolvers<void>();
  await withDesktopLink(() => new Response(null, { status: 404 }), async ({ page, checked, setDirectory }) => {
    await bounded(started.promise);
    await act(async () => {});
    const row = () => page.one(`a[href="/s/${office.server_id}/"]`).closest("li");
    expect(row()?.getAttribute("data-pc-state")).toBe("checking");
    await setDirectory([{ ...office, off: true }], ACCOUNT_PCS_CHANGED_EVENT);
    expect(row()?.getAttribute("data-pc-state")).toBe("off");
    expect(row()?.querySelector('[data-state="checking"]')).toBeNull();
    await setDirectory([office], ACCOUNT_PCS_CHANGED_EVENT);
    expect(row()?.getAttribute("data-pc-state")).toBe("checking");
    await act(async () => { checked.resolve(answered); });
    expect(row()?.getAttribute("data-pc-state")).toBe("on");
  }, [], () => { started.resolve(); return undefined; });
});

it("keeps a PC its check found off in the fold after the account hears from it again", async () => {
  const ended = Promise.withResolvers<void>();
  await withDesktopLink(() => new Response(null, { status: 404 }), async ({ page, setDirectory }) => {
    await bounded(ended.promise);
    await act(async () => {});
    await setDirectory([office], ACCOUNT_PCS_CHANGED_EVENT);
    expect(page.one(`a[href="/s/${office.server_id}/"]`).closest("li")?.getAttribute("data-pc-state")).toBe("off");
  }, [], () => { const found = Promise.resolve({ kind: "offline", reason: "pc", at: 0 } as const); void found.then(() => ended.resolve()); return found; }, [{ ...office, off: true }]);
});

it("keeps a desktop tunnel's absence while reconnecting but reports a current relay outage", async () => {
  const machine = { id: `account-${office.server_id}`, server_id: office.server_id, state: "reconnecting" as const };
  const started = Promise.withResolvers<void>();
  await withDesktopLink(() => new Response(null, { status: 404 }), async ({ page, checked, setRoster }) => {
    await bounded(started.promise);
    await act(async () => { checked.resolve({ kind: "offline", reason: "relay" }); });
    expect(page.container.querySelector(".shell-pc")?.getAttribute("data-pc-state")).toBe("failed");
    await setRoster([{ ...machine, error: "The PC did not answer through the relay" }]);
    await setRoster([{ ...machine, error: null }]);
    expect(page.container.querySelector(".shell-pc")?.getAttribute("data-pc-state")).toBe("off");
    await setRoster([{ ...machine, error: "The relay could not be reached" }]);
    expect(page.container.querySelector(".shell-pc")?.getAttribute("data-pc-state")).toBe("failed");
    await setRoster([{ ...machine, state: "connected" }]);
    expect(keptFinding(office.server_id, office)?.kind).not.toBe("offline");
  }, [], () => { started.resolve(); return undefined; });
});

it("keeps a desktop PC's confirmed absence for its own page and rows through an inconclusive relay check", async () => {
  const away = { kind: "offline", reason: "pc", at: Date.now() } as const;
  const started = Promise.withResolvers<void>();
  await withDesktopLink(() => new Response(null, { status: 404 }), async ({ page, checked, recheck }) => {
    await bounded(started.promise);
    await act(async () => { checked.resolve(away); });
    await act(async () => { recheck(); });
    const state = () => page.container.querySelector(".shell-pc")?.getAttribute("data-pc-state");
    expect([state(), keptFinding(office.server_id, office)]).toEqual(["off", away]);
    await act(async () => { recheck(); });
    expect(state()).toBe("failed");
    await act(async () => { recheck(); });
    expect(state()).toBe("on");
  }, [], n => { started.resolve(); return n === 1 ? undefined : Promise.resolve(n === 2 ? { kind: "offline", reason: "relay", relayAnswered: true } : n === 3 ? { kind: "offline", reason: "relay" } : answered); });
});

it("shows Connecting after an expired open until an unregistered tunnel's retry settles", async () => {
  const clock = deadlineClock(OPEN_RETRY_MS);
  const first = Promise.withResolvers<void>(), second = Promise.withResolvers<void>(), result = Promise.withResolvers<Response>();
  let opens = 0;
  try {
    await withDesktopLink(async path => {
      if (path.endsWith("/signs")) return signs(tell => tell({ ready: true }));
      if (++opens === 1) { first.resolve(); throw new DOMException("open deadline", "TimeoutError"); }
      second.resolve(); return result.promise;
    }, async ({ page }) => {
      await bounded(first.promise);
      await act(async () => {});
      const word = () => page.container.querySelector(".shell-pc")?.getAttribute("data-pc-state");
      expect(word()).toBe("connecting");
      await clock.advance(OPEN_RETRY_MS);
      await bounded(second.promise);
      expect(word()).toBe("connecting");
      await act(async () => { result.reject(new DOMException("open deadline", "TimeoutError")); });
      expect(word()).toBe("failed");
    }, [], () => Promise.resolve(answered));
  } finally { clock.restore(); }
});

it("keeps a PC's check result and asks no new check when the account changes only its off word, on the same route", async () => {
  const ended = Promise.withResolvers<void>();
  await withDesktopLink(() => new Response(null, { status: 404 }), async ({ page, checks, setDirectory }) => {
    await bounded(ended.promise);
    await act(async () => {});
    const row = () => page.one(`a[href="/s/${office.server_id}/"]`).closest("li");
    expect(row()?.getAttribute("data-pc-state")).toBe("off");
    // the account's word alone changes (a seed): the check's finding stays, and its route is not checked again
    await setDirectory([office], ACCOUNT_PCS_CHANGED_EVENT);
    expect({ state: row()?.getAttribute("data-pc-state"), checks: checks() }).toEqual({ state: "off", checks: 1 });
  }, [], () => { const found = Promise.resolve({ kind: "offline", reason: "pc", at: 0 } as const); void found.then(() => ended.resolve()); return found; }, [{ ...office, off: true }]);
});

it.each(["relay", "refused"] as const)("folds a PC whose check ended with %s once the account calls it off", async (reason) => {
  const ended = Promise.withResolvers<void>();
  await withDesktopLink(() => new Response(null, { status: 404 }), async ({ page, setDirectory }) => {
    await bounded(ended.promise);
    await act(async () => {});
    const row = () => page.one(`a[href="/s/${office.server_id}/"]`).closest("li");
    expect(row()?.getAttribute("data-pc-state")).toBe("failed");
    await setDirectory([{ ...office, off: true }], ACCOUNT_PCS_CHANGED_EVENT);
    expect(row()?.getAttribute("data-pc-state")).toBe("off");
  }, [], () => { const found = Promise.resolve({ kind: "offline", reason, at: 0 } as const); void found.then(() => ended.resolve()); return found; });
});

it.each(["relay", "refused"] as const)("keeps a PC the account calls off in the off fold when its check ends with %s, which says nothing of the PC", async (reason) => {
  const ended = Promise.withResolvers<void>();
  await withDesktopLink(() => new Response(null, { status: 404 }), async ({ page }) => {
    await bounded(ended.promise);
    await act(async () => {});
    const row = page.one(`a[href="/s/${office.server_id}/"]`).closest("li");
    expect(row?.getAttribute("data-pc-state")).toBe("off");
  }, [], () => { const found = Promise.resolve({ kind: "offline", reason, at: 0 } as const); void found.then(() => ended.resolve()); return found; }, [{ ...office, off: true }]);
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

it("checks a PC whose open failed again by itself as its retry times come, past a check that finds it off, and opens it then", async () => {
  const arrived = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  const scheduled = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  let opens = 0;
  // the retries' timers (10 s, then 20 s), run by the test when their time comes; every other timer runs as it would
  const due: { readonly ms: number; readonly run: () => void }[] = [];
  const original = globalThis.setTimeout;
  const timers = spyOn(globalThis, "setTimeout").mockImplementation(((callback: () => void, ms?: number, ...rest: unknown[]) => {
    if (ms !== OPEN_RETRY_MS && ms !== 2 * OPEN_RETRY_MS) return original(callback, ms, ...rest);
    due.push({ ms, run: callback });
    scheduled[due.length - 1]?.resolve();
    return 1e9 + due.length;
  }) as unknown as typeof setTimeout);
  // the first retry's check finds the PC off: the next retry checks it again
  const off = { kind: "offline", reason: "relay", at: 0 } as const;
  await withDesktopLink((path) => {
    if (path === `${relayApi}/signs`) return signs((tell) => tell({ ready: true }));
    if (path === `${relayApi}/open`) {
      arrived[opens]?.resolve();
      // the first try meets the PC's ten-second join hold for a key signed in after it joined the account
      return ++opens === 1
        ? Response.json({ error: { code: "machine_unavailable", message: "This device waits for its join hold on this PC" } }, { status: 502 })
        : Response.json({ machine: { id: "account-office" } });
    }
    return new Response(null, { status: 404 });
  }, async ({ checked, checks }) => {
    await act(async () => { checked.resolve(answered); });
    await bounded(arrived[0]!.promise, 5_000);
    // no window event, sign-in or Check again follows: only the retries' own times
    await bounded(scheduled[0]!.promise, 5_000);
    expect({ opens, checks: checks(), due: due.map((timer) => timer.ms) }).toEqual({ opens: 1, checks: 1, due: [OPEN_RETRY_MS] });
    await act(async () => { due[0]!.run(); });
    await bounded(scheduled[1]!.promise, 5_000);
    expect({ opens, checks: checks(), due: due.map((timer) => timer.ms) }).toEqual({ opens: 1, checks: 2, due: [OPEN_RETRY_MS, 2 * OPEN_RETRY_MS] });
    await act(async () => { due[1]!.run(); });
    await bounded(arrived[1]!.promise, 5_000);
    expect({ opens, checks: checks() }).toEqual({ opens: 2, checks: 3 });
  }, [], (check) => check === 2 ? Promise.resolve(off) : undefined).finally(() => { timers.mockRestore(); });
});

it("reads the account's PCs and checks each again every minute while the list is shown, never in a hidden window", async () => {
  const { deps } = await desktopSignedIn("desk-minute", "fresh");
  const page = openPage();
  const probed = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  let probes = 0;
  const load = async (): Promise<KeyPcsDeps> => ({ ...deps, openable: () => [office], check: async () => {
    probed[probes++]?.resolve();
    return { kind: "offline", reason: "pc", at: 0 } as const;
  } });
  function Probe() { return createElement(ShellPcs, useDesktopKeyPcs("links", true, load, [])); }
  // the minute's timer, run by the test; every other timer runs as it would
  const minute: (() => void)[] = [];
  const original = globalThis.setInterval;
  const intervals = spyOn(globalThis, "setInterval").mockImplementation(((callback: () => void, ms?: number, ...rest: unknown[]) => {
    if (ms !== RECHECK_MS) return original(callback, ms, ...rest);
    minute.push(callback);
    return 1e9 + minute.length;
  }) as unknown as typeof setInterval);
  const start = Date.now();
  let now = 0;
  const clock = spyOn(Date, "now").mockImplementation(() => start + now);
  let hidden = false;
  Object.defineProperty(page.window.document, "hidden", { get: () => hidden });
  try {
    await page.render(createElement(SettingsProvider, null, createElement(Probe)));
    await bounded(probed[0]!.promise, 5_000);
    expect(minute).toHaveLength(1);
    hidden = true;
    now = 30_000;
    await act(async () => { minute[0]!(); });
    expect(probes).toBe(1);
    // the timer's tick comes a little before a whole minute past the first check (that read took longer): it checks anyway
    hidden = false;
    now = RECHECK_MS - 1_000;
    await act(async () => { minute[0]!(); });
    await bounded(probed[1]!.promise, 5_000);
    expect(probes).toBe(2);
  } finally {
    await page.close();
    intervals.mockRestore();
    clock.mockRestore();
  }
});

describe("an open retry over time (a clock of the test's own)", () => {
  type Target = Parameters<KeyPcsDeps["check"]>[0];
  type Finding = Awaited<ReturnType<KeyPcsDeps["check"]>>;
  const off = { kind: "offline", reason: "relay", at: 0 } as const;

  /** The first open fails (502); the retries' timers run as `times(until)` moves the clock, every other timer as it would. */
  async function scenario(run: (fixture: {
    times: (until: number) => Promise<void>;
    visibility: (hidden: boolean) => Promise<void>;
    directory: (targets: Target[]) => Promise<void>;
    results: () => { probes: string[]; opens: string[]; listed: string[] };
    setCheck: (answer: (pc: Target) => Finding) => void;
    setOpen: (ok: boolean) => void;
  }) => Promise<void>) {
    const { deps } = await desktopSignedIn("desk-retry-clock", "fresh");
    const page = openPage();
    const probes: string[] = [];
    const opens: string[] = [];
    let checkResult: (pc: Target) => Finding = () => answered;
    let willOpen = false;
    let targets: Target[] = [office];
    const load = async (): Promise<KeyPcsDeps> => ({ ...deps, openable: () => [...targets], check: async (pc) => {
      probes.push(pc.relay);
      return checkResult(pc);
    } });
    let hook: DesktopKeyPcs | undefined;
    function Probe() {
      hook = useDesktopKeyPcs(true, true, load, []);
      return createElement(ShellPcs, hook);
    }
    const start = Date.now();
    let now = 0;
    const clock = spyOn(Date, "now").mockImplementation(() => start + now);
    let nextTimer = 1e8;
    const timers = new Map<number, { time: number; run: () => void }>();
    const scheduled = Promise.withResolvers<void>();
    const originalSet = globalThis.setTimeout, originalClear = globalThis.clearTimeout;
    const setSpy = spyOn(globalThis, "setTimeout").mockImplementation(((callback: () => void, ms?: number, ...rest: unknown[]) => {
      if (![OPEN_RETRY_MS, 2 * OPEN_RETRY_MS, 4 * OPEN_RETRY_MS, 60_000, AWAY_KEEP_MS].includes(ms!)) return originalSet(callback, ms, ...rest);
      timers.set(++nextTimer, { time: now + ms!, run: callback });
      if (ms === OPEN_RETRY_MS) scheduled.resolve();
      return nextTimer;
    }) as unknown as typeof setTimeout);
    const clearSpy = spyOn(globalThis, "clearTimeout").mockImplementation(((id?: number) => { if (!timers.delete(id!)) originalClear(id); }) as typeof clearTimeout);
    const server = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).split("?")[0];
      if (path === `${relayApi}/signs`) return signs((tell) => tell({ ready: true }));
      if (path === `${relayApi}/open`) {
        opens.push(JSON.parse(String(init?.body)).pc.relay);
        return willOpen ? Response.json({ machine: { id: "account-office" } }) : Response.json({}, { status: 502 });
      }
      return new Response(null, { status: 404 });
    }, { preconnect: globalThis.fetch.preconnect }));
    let hidden = false;
    const doc = page.window.document;
    Object.defineProperty(doc, "hidden", { get: () => hidden });
    Object.defineProperty(doc, "visibilityState", { get: () => hidden ? "hidden" : "visible" });
    try {
      await page.render(createElement(SettingsProvider, null, createElement(Probe)));
      await bounded(scheduled.promise, 5_000);
      expect(opens).toEqual([office.relay]);
      await run({
        times: async (until) => {
          for (;;) {
            const entry = [...timers.entries()].filter(([, timer]) => timer.time <= until).sort(([, a], [, b]) => a.time - b.time)[0];
            if (!entry) break;
            timers.delete(entry[0]);
            now = entry[1].time;
            await act(async () => { entry[1].run(); });
          }
          now = until;
        },
        visibility: async (value) => { hidden = value; await act(async () => { doc.dispatchEvent(new page.window.Event("visibilitychange")); }); },
        directory: async (pcs) => { targets = pcs; await act(async () => { page.window.dispatchEvent(new page.window.Event(ACCOUNT_SESSION_EVENT)); }); },
        results: () => ({ probes: [...probes], opens: [...opens], listed: hook?.pcs.map((pc) => pc.name ?? "") ?? [] }),
        setCheck: (answer) => { checkResult = answer; },
        setOpen: (ok) => { willOpen = ok; },
      });
    } finally {
      await page.close();
      server.mockRestore(); setSpy.mockRestore(); clearSpy.mockRestore(); clock.mockRestore();
    }
  }

  it("checks a PC that moved to another relay at its new one", async () => {
    await scenario(async ({ times, directory, results, setCheck, setOpen }) => {
      const moved = { ...office, relay: "wss://new.example", name: "Moved Office" };
      setCheck((pc) => pc.relay === moved.relay ? answered : off);
      setOpen(true);
      await directory([moved]);
      expect(results().listed).toEqual(["Moved Office"]);
      await times(130_000);
      expect(results().opens).toEqual([office.relay, moved.relay]);
    });
  });

  it("stops once the account no longer lists the PC", async () => {
    await scenario(async ({ times, directory, results }) => {
      await directory([]);
      expect(results().listed).toEqual([]);
      await times(130_000);
      expect(results().probes).toEqual([office.relay]);
    });
  });

  it("checks nothing while the window is hidden, and the due retry as soon as it is shown", async () => {
    await scenario(async ({ times, visibility, results, setOpen }) => {
      await visibility(true);
      setOpen(true);
      await times(OPEN_RETRY_MS);
      expect(results()).toMatchObject({ probes: [office.relay], opens: [office.relay] });
      await visibility(false);
      expect(results().opens).toEqual([office.relay, office.relay]);
    });
  });

  it("opens a PC that came back while the window stayed hidden past AWAY_KEEP_MS, once it is shown", async () => {
    await scenario(async ({ times, visibility, results, setCheck, setOpen }) => {
      await times(OPEN_RETRY_MS + 1_000);
      setCheck(() => off);
      await visibility(true);
      await times(AWAY_KEEP_MS + 12_000);
      const before = results().opens.length;
      setCheck(() => answered);
      setOpen(true);
      await visibility(false);
      await times(AWAY_KEEP_MS + 300_000);
      expect(results().opens.length).toBe(before + 1);
    });
  });
});

it.each([ACCOUNT_SESSION_EVENT, ACCOUNT_PCS_CHANGED_EVENT] as const)("closes an opened account PC on %s when the account stops listing it, and opens it again if it rejoins", async (event) => {
  const opens = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  const closed = Promise.withResolvers<unknown>();
  const closes: unknown[] = [];
  const replies: string[] = [];
  let openCount = 0;
  let streamSignal: AbortSignal | undefined;
  let tell: ((line: object) => void) | undefined;
  await withDesktopLink((path, init) => {
    if (path === `${relayApi}/signs`) {
      streamSignal = init?.signal ?? undefined;
      return signs((send) => { tell = send; send({ ready: true }); });
    }
    if (path === `${relayApi}/open` && init?.method === "POST") {
      opens[openCount++]?.resolve();
      return Response.json({ machine: { id: `account-${office.server_id}` } });
    }
    if (path === `${relayApi}/close` && init?.method === "POST") {
      const body: unknown = JSON.parse(String(init.body));
      closes.push(body);
      closed.resolve(body);
      return Response.json({ ok: true });
    }
    if (path === `${relayApi}/sign` && init?.method === "POST") {
      replies.push(JSON.parse(String(init.body)).id);
      return new Response(null, { status: 204 });
    }
    return new Response(null, { status: 404 });
  }, async ({ checked, setDirectory }) => {
    await act(async () => { checked.resolve(answered); });
    await bounded(opens[0]!.promise, 5_000);
    expect(openCount).toBe(1);
    expect(closes).toEqual([]);

    await setDirectory([], event);
    expect(await bounded(closed.promise, 5_000)).toEqual({ server_id: office.server_id });
    expect(closes).toEqual([{ server_id: office.server_id }]);
    expect(streamSignal?.aborted).toBe(false);

    // challenges for the dropped PC are no longer signed
    await act(async () => { tell?.({ id: "after-leave", server_id: office.server_id, nonce: base64url(new Uint8Array(32).fill(7)) }); });
    expect(replies).toEqual([]);

    // if the PC rejoins the account, its cleared state allows it to open again
    await setDirectory([office], event);
    await bounded(opens[1]!.promise, 5_000);
    expect(openCount).toBe(2);
  });
});

it("aborts an in-flight open and closes on the server when the PC leaves the account before open settles", async () => {
  const openStarted = Promise.withResolvers<void>();
  const pendingOpen = Promise.withResolvers<Response>();
  const closed = Promise.withResolvers<unknown>();
  const closes: unknown[] = [];
  let openSignal: AbortSignal | undefined;
  let openCount = 0;
  const reopened = Promise.withResolvers<void>();
  await withDesktopLink((path, init) => {
    if (path === `${relayApi}/signs`) return signs((send) => send({ ready: true }));
    if (path === `${relayApi}/open` && init?.method === "POST") {
      if (++openCount === 1) {
        openSignal = init.signal ?? undefined;
        openStarted.resolve();
        return pendingOpen.promise;
      }
      reopened.resolve();
      return Response.json({ machine: { id: `account-${office.server_id}` } });
    }
    if (path === `${relayApi}/close` && init?.method === "POST") {
      const body: unknown = JSON.parse(String(init.body));
      closes.push(body);
      closed.resolve(body);
      return Response.json({ ok: true });
    }
    return new Response(null, { status: 404 });
  }, async ({ checked, setDirectory }) => {
    await act(async () => { checked.resolve(answered); });
    await bounded(openStarted.promise, 5_000);
    expect(openSignal?.aborted).toBe(false);

    await setDirectory([]);
    expect(openSignal?.aborted).toBe(true);
    expect(await bounded(closed.promise, 5_000)).toEqual({ server_id: office.server_id });

    // settling the aborted open late must not send another close or block a later reopen
    await act(async () => { pendingOpen.resolve(Response.json({ error: { code: "machine_unavailable", message: "aborted" } }, { status: 502 })); });
    expect(closes).toEqual([{ server_id: office.server_id }]);

    await setDirectory([office]);
    await bounded(reopened.promise, 5_000);
    expect(openCount).toBe(2);
  });
});

it("leaves room for signatures during a cold start and drains every eligible open", async () => {
  const directory = Array.from({ length: 8 }, (_, i) => ({ ...office, server_id: i.toString().repeat(32) }));
  const signStream = Promise.withResolvers<void>();
  const firstBatch = Promise.withResolvers<void>();
  const waiting = new Map<string, () => void>();
  const opened = new Set<string>();
  await withDesktopLink((path, init) => {
    if (path === `${relayApi}/signs`) return signs(send => { send({ ready: true, retained: [] }); signStream.resolve(); });
    if (path !== `${relayApi}/open`) return new Response(null, { status: 404 });
    const id: string = JSON.parse(String(init?.body)).pc.server_id;
    opened.add(id);
    return new Promise<Response>(resolve => {
      waiting.set(id, () => resolve(Response.json({ machine: { id: `account-${id}` } })));
      firstBatch.resolve();
    });
  }, async ({ checked }) => {
    await bounded(signStream.promise);
    await act(async () => { checked.resolve(answered); });
    await bounded(firstBatch.promise);
    // Local signs and their replies use the same HTTP origin as these long-lived POSTs.
    // With the signs stream open, five pending POSTs would occupy the rest of Chromium's six sockets.
    while (waiting.size > 0) {
      expect(waiting.size).toBeLessThan(5);
      const batch = [...waiting.values()];
      waiting.clear();
      await act(async () => { for (const finish of batch) finish(); });
    }
    expect([...opened].sort()).toEqual(directory.map(pc => pc.server_id));
  }, [], undefined, directory);
});

it.each(["hung", "healthy"] as const)("judges an adopted %s tunnel by its first roster, not the deadline of the open request", async (pc) => {
  const clock = deadlineClock(NO_ROSTER_MS);
  const request = Promise.withResolvers<Response>();
  const opened = Promise.withResolvers<void>();
  let opens = 0, closes = 0;
  const machine = { id: `account-${office.server_id}`, server_id: office.server_id };
  try {
    await withDesktopLink((path) => {
      if (path === `${relayApi}/signs`) return signs(send => send({ ready: true, retained: [] }));
      if (path === `${relayApi}/open`) { opens++; opened.resolve(); return request.promise; }
      if (path === `${relayApi}/close`) closes++;
      return Response.json({ ok: true });
    }, async ({ page, setRoster }) => {
      await bounded(opened.promise, 1500);
      await setRoster([{ ...machine, state: "connecting" }]);
      await act(async () => { request.reject(new DOMException("Request expired", "TimeoutError")); });
      const state = () => page.one(".shell-pc").getAttribute("data-pc-state");
      if (pc === "healthy") {
        expect(state()).not.toBe("failed");
        await setRoster([{ ...machine, state: "connected" }]);
      }
      await clock.advance(NO_ROSTER_MS);
      await clock.advance(OPEN_RETRY_MS);
      expect({ state: state(), closes, opens }).toEqual({ state: pc === "hung" ? "failed" : "on", closes: pc === "hung" ? 1 : 0, opens: 1 });
    }, [], () => Promise.resolve(answered));
  } finally { clock.restore(); }
});

it("fails an opened PC whose first roster brings no good entry in time (its herdr away), closes it, says why on its link, opens it again on Check again, and leaves a reconnect after a good roster to the server", async () => {
  // the roster deadline's timers, run by the test; every other timer runs as it would
  const deadlines = new Map<number, () => void>();
  let nextTimer = 2e9;
  const armed = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  let armedCount = 0;
  const original = globalThis.setTimeout, originalClear = globalThis.clearTimeout;
  const timers = spyOn(globalThis, "setTimeout").mockImplementation(((callback: () => void, ms?: number, ...rest: unknown[]) => {
    if (ms !== NO_ROSTER_MS) return original(callback, ms, ...rest);
    deadlines.set(++nextTimer, callback);
    armed[armedCount++]?.resolve();
    return nextTimer;
  }) as unknown as typeof setTimeout);
  const clears = spyOn(globalThis, "clearTimeout").mockImplementation(((id?: number) => { if (!deadlines.delete(id as number)) originalClear(id); }) as typeof clearTimeout);
  const deadlineComes = () => act(async () => { for (const [id, expire] of [...deadlines]) { deadlines.delete(id); expire(); } });
  const opens = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  let openCount = 0;
  // the open Check again starts answers when the test says: until then its row is still the failed one
  const secondOpen = Promise.withResolvers<void>();
  const closed = Promise.withResolvers<unknown>();
  let closes = 0;
  const window = { id: `account-${office.server_id}`, relay: { server_id: office.server_id, relay: office.relay } };
  await withDesktopLink((path, init) => {
    if (path === `${relayApi}/signs`) return signs((send) => send({ ready: true }));
    if (path === `${relayApi}/open` && init?.method === "POST") {
      opens[openCount++]?.resolve();
      return openCount === 2 ? secondOpen.promise.then(() => Response.json({ machine: { id: window.id } })) : Response.json({ machine: { id: window.id } });
    }
    if (path === `${relayApi}/close` && init?.method === "POST") {
      closes++;
      closed.resolve(JSON.parse(String(init.body)));
      return Response.json({ ok: true });
    }
    return new Response(null, { status: 404 });
  }, async ({ page, setRoster, recheck }) => {
    const link = () => page.window.document.querySelector(".shell-pc")?.getAttribute("data-pc-state");
    await bounded(opens[0]!.promise, 5_000);
    // the server lists the PC, but its herdr is away: its own entry carries the error, never a good roster
    await setRoster([{ ...window, state: "reconnecting" }, { id: "local", state: "connected" }]);
    await bounded(armed[0]!.promise, 5_000);
    await deadlineComes();
    expect(await bounded(closed.promise, 5_000)).toEqual({ server_id: office.server_id });
    expect(link()).toBe("failed");
    expect(openCount).toBe(1);
    // Check again offers it once more; this time its first roster is good, which ends the wait for it
    await setRoster([{ id: "local", state: "connected" }]);
    await act(async () => { recheck(); });
    await bounded(opens[1]!.promise, 5_000);
    expect(openCount).toBe(2);
    // the press says nothing new of the PC: the row keeps its failure, never the check's On, until the open answers
    expect(link()).toBe("failed");
    secondOpen.resolve();
    await bounded(armed[1]!.promise, 5_000);
    await setRoster([{ ...window, state: "connected" }, { id: "local", state: "connected" }]);
    expect({ deadlines: deadlines.size, link: link() }).toEqual({ deadlines: 0, link: "on" });
    // past it, the window PC's state is the server's connection to the PC (a laptop waking): the server reconnects it
    await setRoster([{ ...window, state: "reconnecting" }, { id: "local", state: "connected" }]);
    await deadlineComes();
    expect({ deadlines: deadlines.size, armed: armedCount, closes }).toEqual({ deadlines: 0, armed: 2, closes: 1 });
  }, [], () => Promise.resolve(answered)).finally(() => { timers.mockRestore(); clears.mockRestore(); });
});

it("closes a window PC still in the server roster when the account no longer lists it", async () => {
  const closed = Promise.withResolvers<unknown>();
  const closes: unknown[] = [];
  await withDesktopLink((path, init) => {
    if (path === `${relayApi}/signs`) return signs((send) => send({ ready: true }));
    if (path === `${relayApi}/close` && init?.method === "POST") {
      const body: unknown = JSON.parse(String(init.body));
      closes.push(body);
      closed.resolve(body);
      return Response.json({ ok: true });
    }
    return new Response(null, { status: 404 });
  }, async ({ setRoster }) => {
    expect(await bounded(closed.promise, 5_000)).toEqual({ server_id: office.server_id });
    // subsequent roster updates do not resend close for the same PC
    await setRoster([{ id: `account-${office.server_id}`, relay: { server_id: office.server_id, relay: office.relay } }, { id: "local" }]);
    expect(closes).toEqual([{ server_id: office.server_id }]);
  }, [{ id: `account-${office.server_id}`, relay: { server_id: office.server_id, relay: office.relay } }], undefined, []);
});

it("does not return signed-in desktop directory state after sign-out during the pairing read", async () => {
  const { deps, store } = await desktopSignedIn("list-owner", "fresh", () => []);
  await readKeyPcs(deps, "Desktop"); // Register the fixture's sign-in key.
  const pairings = Promise.withResolvers<[]>();
  // Await the real listPcs through its own commit, not merely receipt of its HTTP headers.
  const listed = Promise.withResolvers<void>();
  const session = await deps.service.session();
  if (session === undefined) throw new Error("expected a signed-in fixture");
  const scoped = deps.service.forSignIn(session);
  const read = scoped.listPcs.bind(scoped);
  scoped.listPcs = async () => {
    const result = await read();
    listed.resolve();
    return result;
  };
  deps.service.forSignIn = () => scoped;
  const old = readKeyPcs({ ...deps, devices: () => pairings.promise }, "Desktop");
  const outcome = old.catch((error: unknown) => {
    if (error instanceof SignedOutError) return { kind: "signed-out" };
    throw error;
  });
  await listed.promise;
  await store.set("session", undefined);
  pairings.resolve([]);
  expect((await outcome).kind).toBe("signed-out");
});

it("does not mark a moved desktop PC offline using a check of its old relay", async () => {
  const { deps } = await desktopSignedIn("route-owner", "fresh");
  await readKeyPcs(deps, "Desktop");
  const page = openPage();
  const pc = { server_id: "b".repeat(32), name: "Desk", server_public_key: "fixture", relay: "wss://old.example" };
  let directory = pc;
  const old = Promise.withResolvers<PcFinding>();
  const asked = Promise.withResolvers<void>();
  const next = Promise.withResolvers<void>();
  let hook: DesktopKeyPcs | undefined;
  const load = async (): Promise<KeyPcsDeps> => ({
    ...deps, openable: () => [{ ...directory }],
    check: (target) => {
      if (target.relay === pc.relay) { asked.resolve(); return old.promise; }
      next.resolve();
      return Promise.resolve({ kind: "answered", route: "relay", relay: target.relay, rttMs: 1 });
    },
  });
  function Probe() {
    hook = useDesktopKeyPcs("links", true, load);
    return null;
  }
  try {
    await page.render(createElement(Probe));
    await act(async () => { await asked.promise; });
    await act(async () => {
      directory = { ...pc, name: "Moved desk", relay: "wss://new.example" };
      page.window.dispatchEvent(new page.window.Event(ACCOUNT_PCS_CHANGED_EVENT));
    });
    expect(hook?.pcs[0]?.name).toBe("Moved desk");
    await act(async () => { old.resolve({ kind: "offline", reason: "pc" }); await old.promise; });
    const afterOld = hook?.status.get(pc.server_id)?.kind;
    await act(async () => { hook?.recheck(pc.server_id); await next.promise; });
    expect(hook?.status.get(pc.server_id)?.kind).toBe("answered");
    expect(afterOld).not.toBe("offline");
  } finally {
    await page.close();
  }
});

it("a PC removed here is not opened again by the window, after a restart or an update either, while the others are", async () => {
  const home = { server_id: "c".repeat(32), server_public_key: "home-key", relay: "wss://relay.example", name: "Home" };
  const opened: string[] = [];
  let both = Promise.withResolvers<void>();
  const officeAgain = Promise.withResolvers<void>();
  let addedBack = false;
  await withDesktopLink((path, init) => {
    if (path === `${relayApi}/signs`) return signs((send) => send({ ready: true, retained: [] }));
    if (path === `${relayApi}/open`) {
      opened.push((JSON.parse(String(init?.body)) as { pc: { server_id: string } }).pc.server_id);
      if (opened.includes(home.server_id)) both.resolve();
      if (addedBack && opened.at(-1) === office.server_id) officeAgain.resolve();
      return Response.json({ machine: { id: `account-${opened.at(-1)}` } });
    }
    return Response.json({ ok: true });
  }, async ({ remove, restore, listed, remount }) => {
    await bounded(both.promise, 1500);
    expect([...opened].sort()).toEqual([office.server_id, home.server_id].sort());
    await act(async () => { remove(office.server_id); });
    opened.length = 0;
    both = Promise.withResolvers();
    // the window loaded anew on the same profile: Home is opened again, Office stays removed
    await remount();
    await bounded(both.promise, 1500);
    expect(opened).toEqual([home.server_id]);
    // still listed, so its rows say Removed; Add back opens it again
    expect([...listed()].sort()).toEqual([office.server_id, home.server_id].sort());
    addedBack = true;
    await act(async () => { restore(office.server_id); });
    await bounded(officeAgain.promise, 1500);
    expect(readRemovals()).toEqual([]);
  }, [], () => Promise.resolve(answered), [office, home]);
});

it("a PC removed here comes back once the account admits it after the removal, even if the old service marks it new; an older admission keeps it removed", async () => {
  const page = openPage();
  try {
    const pair = generateKeyPair();
    const id = deriveServerId(pair.publicKey);
    const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
    const listing = (added: number, newUntil: string | null) => ({ server_id: id, label: "Office", added_at: ago(added), last_seen_at: ago(60_000), public_key: bytesToHex(pair.publicKey),
      relay: "wss://relay.ovis.sh", new_until: newUntil, admitted_at: ago(added), admitted_before_you: true });
    let listed: unknown[] = [listing(3 * 864e5, null)];
    const { deps } = await desktopSignedIn("desk-readmitted", "fresh", () => listed);
    const read = () => readKeyPcs({ ...deps, openable: accountOpenablePcs }, "Ovis Desktop (Mac)");
    const first = await read();
    const account = first.kind === "listed" ? first.account : undefined;
    expect(account).toBeString();
    markPcRemoved({ server_id: id, account: account!, why: "here", at: Date.now() - 864e5 });
    await read();
    expect(readRemovals().map((removal) => removal.server_id)).toEqual([id]);
    // added to the account again a minute ago, inside its new-PC window: the newer fact wins
    listed = [listing(60_000, new Date(Date.now() + 3_600_000).toISOString())];
    expect(await read()).toMatchObject({ kind: "listed", pcs: [{ server_id: id }] });
    expect(readRemovals()).toEqual([]);
  } finally { await page.close(); }
});
