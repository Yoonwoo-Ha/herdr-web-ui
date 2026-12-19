import { afterEach, beforeEach, describe, expect, it, jest, setSystemTime, spyOn } from "bun:test";
import { act, createElement } from "react";
import type { UsageRecorded, UsageReport } from "../../../../packages/protocol/protocol.ts";
import { openPage, type Page } from "./page.fixture.ts";
import { ALL_USAGE_MACHINES, canReadUsageFromMachine, canonicalUsageSourceValue, isSignIn, matchesUsageSource, resolveUsageSource, setUsageMachines, setUsagePc, type ShownUsage, useUsage, visibleUsageAccounts } from "./usage.ts";

const START = Date.parse("2026-09-29T12:00:00Z");
const MINUTE = 60_000;
const PC = START + 40 * MINUTE;

describe("the report the usage hook hands on", () => {
  let page: Page;
  let hook: ReturnType<typeof useUsage> | null;
  let pc: () => Promise<Response>;
  let asks: number;
  let answered: Set<() => void>;
  let openedAt: number;

  beforeEach(() => {
    page = openPage();
    Object.defineProperty(page.window.document, "visibilityState", { configurable: true, value: "visible" });
    hook = null;
    asks = 0;
    answered = new Set();
    const ask = async (): Promise<Response> => {
      asks++;
      try { return await pc(); }
      finally { for (const listener of [...answered]) listener(); }
    };
    spyOn(globalThis, "fetch").mockImplementation(Object.assign(ask, { preconnect: globalThis.fetch.preconnect }));
    jest.useFakeTimers();
    setSystemTime(new Date(START));
    openedAt = performance.now();
  });

  afterEach(async () => {
    jest.useRealTimers();
    setSystemTime();
    await page.close();
    jest.restoreAllMocks();
  });

  const pcNow = (): number => PC + Math.round(performance.now() - openedAt);
  const says = (readAt: number) => async (): Promise<Response> => Response.json({
    server_time: new Date(pcNow()).toISOString(),
    providers: [{ id: "claude", key: "claude:recorded", account: "me@example.com", plan: null, windows: [], problem: null, checked_at: new Date(readAt).toISOString(), recorded: { by: "omp", stale: false, signed_in: false } }],
  } satisfies UsageReport);
  const silent = (): Promise<Response> => new Promise(() => {});
  const stale = (): boolean | undefined => hook?.report?.providers[0]?.recorded?.stale;

  function heard(): Promise<void> {
    return new Promise((resolve) => {
      const done = () => { answered.delete(done); resolve(); };
      answered.add(done);
    });
  }
  async function open(): Promise<void> {
    function Probe() { hook = useUsage(true); return null; }
    const first = heard();
    await page.render(createElement(Probe));
    await act(async () => { await first; });
  }
  async function minute(wait: "heard" | "unheard"): Promise<void> {
    const next = wait === "heard" ? heard() : null;
    await act(async () => { jest.advanceTimersByTime(MINUTE); await next; });
  }

  it("ages the report in hand as it asks again, before any answer: a PC that never answers leaves no record current", async () => {
    pc = () => says(pcNow() - 13 * MINUTE)();
    await open();
    await minute("heard");
    await minute("heard");
    expect([asks, stale()]).toEqual([3, false]);
    pc = silent;
    await minute("unheard");
    await minute("unheard");
    expect([asks, stale()]).toEqual([5, false]);
    await minute("unheard");
    expect([asks, stale()]).toEqual([6, true]);
  });

  it("ages it as an ask fails, and counts again from the PC's next answer", async () => {
    pc = says(PC - 14 * MINUTE);
    await open();
    pc = async () => { throw new TypeError("Failed to fetch"); };
    await minute("heard");
    expect(stale()).toBe(false);
    await minute("heard");
    expect(stale()).toBe(true);
    pc = says(PC + 2 * MINUTE);
    await minute("heard");
    expect(stale()).toBe(false);
  });

  it("takes nothing off a record's age when the device's clock is set back while the PC is silent", async () => {
    pc = says(PC - 13 * MINUTE);
    await open();
    pc = silent;
    setSystemTime(new Date(Date.now() - 15 * MINUTE));
    await minute("unheard");
    await minute("unheard");
    await minute("unheard");
    expect([asks, stale()]).toEqual([4, true]);
  });

  it("lets no record grow younger while the PC is silent: a sleep that stopped the running clock, then the wall clock set back", async () => {
    pc = says(PC - 13 * MINUTE);
    await open();
    pc = silent;
    setSystemTime(new Date(Date.now() + 20 * MINUTE));
    await minute("unheard");
    expect([asks, stale()]).toEqual([2, true]);
    setSystemTime(new Date(Date.now() - 25 * MINUTE));
    await minute("unheard");
    expect([asks, stale()]).toEqual([3, true]);
  });

  it("counts a clock set back and then forward again as no time at all, while the PC is silent", async () => {
    pc = says(PC - 2 * MINUTE);
    await open();
    pc = silent;
    setSystemTime(new Date(Date.now() - 25 * MINUTE));
    await minute("unheard");
    setSystemTime(new Date(Date.now() + 25 * MINUTE));
    await minute("unheard");
    expect([asks, stale()]).toEqual([3, false]);
  });

  it("takes a record as the PC has just called it, though the device's clock was set back while the ask was in flight", async () => {
    pc = says(PC - 2 * MINUTE);
    await open();
    pc = async () => {
      setSystemTime(new Date(Date.now() - 60 * MINUTE));
      return says(PC - 2 * MINUTE)();
    };
    await minute("heard");
    expect([asks, stale()]).toEqual([2, false]);
  });

  it("hands on the same report while the PC says the same, though its time moves on", async () => {
    pc = says(PC - 2 * MINUTE);
    await open();
    const first = hook?.report;
    expect(first?.providers[0]?.account).toBe("me@example.com");
    await minute("heard");
    await minute("heard");
    expect(asks).toBe(3);
    expect(hook?.report).toBe(first);
  });
});

describe("an account signed in on two PCs", () => {
  let page: Page;
  let hook: ReturnType<typeof useUsage> | null;
  let answer: { percent: number; readAt: number; serverTime: number; recorded?: UsageRecorded; readOn?: string; windows?: { kind: "session"; scope: null; used_percent: number; resets_at: null; starts_at: null }[] };
  let answered: Set<() => void>;

  beforeEach(() => {
    page = openPage();
    Object.defineProperty(page.window.document, "visibilityState", { configurable: true, value: "visible" });
    page.window.localStorage.clear();
    hook = null;
    answered = new Set();
    spyOn(globalThis, "fetch").mockImplementation(Object.assign(async () => { try { return Response.json({
      server_time: new Date(answer.serverTime).toISOString(),
      providers: [{ id: "claude", key: "claude:acct-1", account: "me@example.com", plan: "max", problem: null, checked_at: new Date(answer.readAt).toISOString(), ...(answer.recorded ? { recorded: answer.recorded } : {}), ...(answer.readOn ? { read_on: answer.readOn } : {}),
        windows: answer.windows ?? [{ kind: "session", scope: null, used_percent: answer.percent, resets_at: null, starts_at: null }] }],
    } satisfies UsageReport); } finally { for (const listener of [...answered]) listener(); } }, { preconnect: globalThis.fetch.preconnect }));
  });

  afterEach(async () => {
    setUsagePc(null);
    await page.close();
    jest.restoreAllMocks();
  });

  let opened = 0;
  // one page, one storage: the device's, as the relay shell moves it from one PC to the next
  async function openOn(pc: { id: string; name: string }): Promise<void> {
    setUsagePc(pc);
    function Probe() { hook = useUsage(true); return null; }
    const heard = new Promise<void>((resolve) => { const done = () => { answered.delete(done); resolve(); }; answered.add(done); });
    await page.render(createElement(Probe, { key: ++opened }));
    await act(async () => { await heard; });
  }
  const shown = () => { const usage = hook?.report?.providers[0] as ShownUsage | undefined; return [usage?.windows[0]?.used_percent, usage?.readOn?.pc]; };

  it("shows the newer reading another PC made, named by that PC, and its own once it is newer", async () => {
    const now = Date.now();
    // the second PC's clock runs an hour ahead: only the readings' ages count
    answer = { percent: 40, readAt: now - 1 * MINUTE, serverTime: now };
    await openOn({ id: "pc-a", name: "Desk" });
    expect(shown()).toEqual([40, undefined]);
    answer = { percent: 10, readAt: now + 60 * MINUTE - 20 * MINUTE, serverTime: now + 60 * MINUTE };
    await openOn({ id: "pc-b", name: "Laptop" });
    expect(shown()).toEqual([40, "Desk"]);
    // named by when it was read on this device's clock, not the second PC's
    expect(Math.abs(((hook?.report?.providers[0] as ShownUsage | undefined)?.readOn?.at ?? 0) - (now - 1 * MINUTE))).toBeLessThan(1000);
    answer = { percent: 55, readAt: now + 60 * MINUTE, serverTime: now + 60 * MINUTE };
    await openOn({ id: "pc-b", name: "Laptop" });
    expect(shown()).toEqual([55, undefined]);
  });

  it("keeps this PC's sign-in its own when the newer reading is another PC's record of the account", async () => {
    const now = Date.now();
    answer = { percent: 70, readAt: now - 1 * MINUTE, serverTime: now, recorded: { by: "omp", stale: false, signed_in: false } };
    await openOn({ id: "pc-a", name: "Desk" });
    answer = { percent: 10, readAt: now - 20 * MINUTE, serverTime: now };
    await openOn({ id: "pc-b", name: "Laptop" });
    const usage = hook?.report?.providers[0];
    expect([usage?.windows[0]?.used_percent, usage?.recorded?.by, usage && isSignIn(usage)]).toEqual([70, "omp", true]);
  });

  it("drops a signed-in PC's local recorder tag when borrowing a newer live reading, and never regresses stored readings", async () => {
    const now = Date.now();
    answer = { percent: 82, readAt: now - 1 * MINUTE, serverTime: now };
    await openOn({ id: "pc-a", name: "Desk" });
    // an older or empty answer from the same PC must not overwrite Desk's newer 82% in localStorage
    answer = { percent: 12, readAt: now - 30 * MINUTE, serverTime: now };
    await openOn({ id: "pc-a", name: "Desk" });
    answer = { percent: 0, readAt: now, serverTime: now, windows: [] };
    await openOn({ id: "pc-a", name: "Desk" });
    // Laptop (signed in, standing in with omp) borrows Desk's live 82% without being mislabeled as recorded by omp
    answer = { percent: 15, readAt: now - 20 * MINUTE, serverTime: now, recorded: { by: "omp", stale: true, signed_in: true } };
    await openOn({ id: "pc-b", name: "Laptop" });
    const usage = hook?.report?.providers[0] as ShownUsage | undefined;
    expect([usage?.windows[0]?.used_percent, usage?.readOn?.pc, usage?.recorded]).toEqual([82, "Desk", undefined]);
  });

  it("surfaces server-synced read_on even when the page has no relay server_id (pc === null), and updates live on storage events", async () => {
    const now = Date.now();
    setUsagePc(null);
    answer = { percent: 64, readAt: now - 2 * MINUTE, serverTime: now, readOn: "Workstation" };
    function Probe() { hook = useUsage(true); return null; }
    const heard = new Promise<void>((resolve) => { const done = () => { answered.delete(done); resolve(); }; answered.add(done); });
    await page.render(createElement(Probe, { key: ++opened }));
    await act(async () => { await heard; });
    const first = hook?.report?.providers[0] as ShownUsage | undefined;
    expect([first?.windows[0]?.used_percent, first?.readOn?.pc]).toEqual([64, "Workstation"]);

    // switching to a known PC and simulating another browser tab updating localStorage updates immediately via storage event
    answer = { percent: 25, readAt: now - 10 * MINUTE, serverTime: now };
    await openOn({ id: "pc-b", name: "Laptop" });
    expect(shown()).toEqual([25, undefined]);
    page.window.localStorage.setItem("ovis.usage.readings", JSON.stringify({
      "claude:acct-1": { pc: "pc-a", name: "Desk", at: now - 5_000, usage: { id: "claude", plan: "max", windows: [{ kind: "session", scope: null, used_percent: 93, resets_at: null, starts_at: null }] } },
    }));
    await act(async () => {
      page.window.dispatchEvent(new page.window.StorageEvent("storage", { key: "ovis.usage.readings" }));
    });
    expect(shown()).toEqual([93, "Desk"]);
  });

  it("propagates a fresher reading immediately to a sibling tab open to the same PC without marking readOn", async () => {
    const now = Date.now();
    answer = { percent: 12, readAt: now - 10 * MINUTE, serverTime: now };
    await openOn({ id: "pc-a", name: "Desk" });
    expect(shown()).toEqual([12, undefined]);

    // Sibling tab on the SAME PC refreshes and writes 88% to localStorage
    page.window.localStorage.setItem("ovis.usage.readings", JSON.stringify({
      "claude:acct-1": { pc: "pc-a", name: "Desk", at: now - 1_000, usage: { id: "claude", plan: "max", windows: [{ kind: "session", scope: null, used_percent: 88, resets_at: null, starts_at: null }] } },
    }));
    await act(async () => {
      page.window.dispatchEvent(new page.window.StorageEvent("storage", { key: "ovis.usage.readings" }));
    });
    expect(shown()).toEqual([88, undefined]);
  });
});

describe("useUsage remote source PC", () => {
  let page: ReturnType<typeof openPage>;
  let hook: ReturnType<typeof useUsage> | null;

  beforeEach(() => {
    page = openPage();
    Object.defineProperty(page.window.document, "visibilityState", { configurable: true, value: "visible" });
    page.window.localStorage.clear();
    setUsagePc({ id: "mac-local", name: "MacBook" });
    setUsageMachines([{ id: "home-server", name: "Home Server", state: "connected" }]);
    hook = null;
  });

  afterEach(async () => {
    setUsagePc(null);
    setUsageMachines([]);
    await page.close();
    jest.restoreAllMocks();
  });

  it("clears the previous PC's readings while the newly selected PC is loading", async () => {
    const pending = Promise.withResolvers<Response>();
    const report = { server_time: new Date().toISOString(), providers: [] };
    const request = async () => Response.json(report);
    const fetcher = spyOn(globalThis, "fetch").mockImplementation(Object.assign(request, { preconnect: globalThis.fetch.preconnect }));
    function Probe({ source }: { source: string }) { hook = useUsage(true, source); return null; }
    await page.render(createElement(Probe, { source: "" }));
    expect(hook?.report).not.toBeNull();
    fetcher.mockImplementation(Object.assign(() => pending.promise, { preconnect: globalThis.fetch.preconnect }));
    await page.render(createElement(Probe, { source: "home-server" }));
    expect(hook?.report).toBeNull();
    await act(async () => { pending.resolve(Response.json(report)); });
    expect(hook?.sourceStatus.kind).toBe("remote");
    expect(hook?.report).not.toBeNull();
  });

  it("reads from the selected source PC without writing to or overriding from localStorage, and falls back to local when offline/disabled/unsupported", async () => {
    const now = Date.now();
    // Pre-seed localStorage with a newer local reading to verify remote source is never overridden by localStorage
    page.window.localStorage.setItem("ovis.usage.readings", JSON.stringify({
      "claude:acct-1": { pc: "other-pc", name: "Other", at: now + 60_000, usage: { id: "claude", plan: "max", windows: [{ kind: "session", scope: null, used_percent: 99, resets_at: null, starts_at: null }] } },
    }));
    let remoteMode: "ok" | "disabled" | "unsupported" | "offline" = "ok";
    let localFails = false;
    const asked: string[] = [];
    let resolved: (() => void) | null = null;
    const nextFetch = () => new Promise<void>((resolve) => { resolved = resolve; });
    spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: string | URL | Request) => {
      const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const url = new URL(rawUrl, "http://localhost");
      asked.push(url.pathname);
      if (url.pathname === "/api/machines/home-server/usage/shared") {
        if (remoteMode === "disabled") {
          return Response.json({ error: { code: "usage_disabled", message: "Plan limits are turned off on this PC." } }, { status: 403 });
        }
        if (remoteMode === "unsupported") {
          return Response.json({ error: { code: "not_found", message: "Unknown PC endpoint" } }, { status: 404 });
        }
        if (remoteMode === "offline") {
          return Response.json({ error: { code: "machine_offline", message: "This PC is disconnected" } }, { status: 503 });
        }
        queueMicrotask(() => resolved?.());
        // Source clock is 1 hour ahead: sharedReport(pc=null) should still normalize checkedAtOnDevice & readOn
        return Response.json({
          server_time: new Date(now + 60 * MINUTE).toISOString(),
          providers: [
            { id: "antigravity", key: "antigravity@remote", account: null, plan: null, problem: null, checked_at: new Date(now + 59 * MINUTE).toISOString(), windows: [{ kind: "week", scope: null, used_percent: 61, resets_at: null, starts_at: null }] },
            { id: "claude", key: "claude:acct-1", account: "remote@example.com", plan: "max", problem: null, read_on: "Workstation", checked_at: new Date(now + 58 * MINUTE).toISOString(), windows: [{ kind: "session", scope: null, used_percent: 33, resets_at: null, starts_at: null }] },
          ],
        } satisfies UsageReport);
      }
      if (url.pathname === "/api/usage") {
        queueMicrotask(() => resolved?.());
        if (localFails) return Response.json({ error: { code: "internal", message: "local down" } }, { status: 500 });
        return Response.json({
          server_time: new Date(now).toISOString(),
          providers: [
            { id: "antigravity", key: "antigravity@local", account: null, plan: null, problem: null, checked_at: new Date(now - 60_000).toISOString(), windows: [{ kind: "week", scope: null, used_percent: 12, resets_at: null, starts_at: null }] },
          ],
        } satisfies UsageReport);
      }
      throw new Error(`Unexpected request: ${rawUrl}`);
    }, { preconnect: globalThis.fetch.preconnect }));

    function Probe() { hook = useUsage(true, "home-server"); return null; }
    let done = nextFetch();
    await page.render(createElement(Probe));
    await act(async () => { await done; });
    expect(hook?.sourceStatus).toEqual({ kind: "remote", machineId: "home-server", name: "Home Server" });
    expect(hook?.report?.providers.map((p) => [p.id, p.windows[0]?.used_percent])).toEqual([["antigravity", 61], ["claude", 33]]);
    // Remote report keeps peer readOn provenance and device-clock normalization without merging localStorage
    const remoteClaude = hook?.report?.providers[1] as ShownUsage | undefined;
    expect(remoteClaude?.readOn?.pc).toBe("Workstation");
    expect(Math.abs((remoteClaude?.checkedAtOnDevice ?? 0) - (now - 2 * MINUTE))).toBeLessThan(2000);
    // localStorage must NOT have been overwritten with remote's 33% reading
    expect(JSON.parse(page.window.localStorage.getItem("ovis.usage.readings")!)["claude:acct-1"].usage.windows[0].used_percent).toBe(99);

    // If remote fails AND local fallback also fails while holding a remote report, clear the report rather than mislabeling remote rows as local
    remoteMode = "offline";
    localFails = true;
    done = nextFetch();
    await act(async () => { hook?.refresh(); await done; });
    expect(hook?.sourceStatus).toEqual({ kind: "fallback", machineId: "home-server", name: "Home Server", reason: "offline" });
    expect(hook?.report).toBeNull();
    localFails = false;

    // Target PC has Plan limits turned off -> falls back to local with reason "disabled"
    remoteMode = "disabled";
    done = nextFetch();
    await act(async () => { hook?.refresh(); await done; });
    expect(hook?.sourceStatus).toEqual({ kind: "fallback", machineId: "home-server", name: "Home Server", reason: "disabled" });
    expect(hook?.report?.providers[0]?.windows[0]?.used_percent).toBe(12);

    // Target PC is on an older Ovis (404) -> falls back to local with reason "unsupported"
    remoteMode = "unsupported";
    done = nextFetch();
    await act(async () => { hook?.refresh(); await done; });
    expect(hook?.sourceStatus).toEqual({ kind: "fallback", machineId: "home-server", name: "Home Server", reason: "unsupported" });

    // Target PC goes offline in machine list -> skips remote request and falls back with reason "offline"
    const countBeforeOffline = asked.length;
    done = nextFetch();
    await act(async () => {
      setUsageMachines([{ id: "home-server", name: "Home Server", state: "offline" }]);
      await done;
    });
    expect(asked.slice(countBeforeOffline)).toEqual(["/api/usage"]);
    expect(hook?.sourceStatus).toEqual({ kind: "fallback", machineId: "home-server", name: "Home Server", reason: "offline" });

    // Target PC comes back online -> automatically recovers to remote source
    remoteMode = "ok";
    done = nextFetch();
    await act(async () => {
      setUsageMachines([{ id: "home-server", name: "Home Server", state: "connected" }]);
      await done;
    });
    expect(hook?.sourceStatus).toEqual({ kind: "remote", machineId: "home-server", name: "Home Server" });
    expect(hook?.report?.providers[0]?.windows[0]?.used_percent).toBe(61);
  });

  it("shares a single fetch across multiple simultaneous useUsage mounts and merges All PCs while skipping offline PCs", async () => {
    const now = Date.now();
    const serverSid = "11111111111111111111111111111111";
    const localSid = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    setUsagePc({ id: localSid, name: "MacBook" });
    setUsageMachines([
      { id: "local", name: "MacBook", kind: "local", server_id: localSid, state: "connected" },
      { id: `account-${serverSid}`, name: "Home Server", kind: "relay", relay: { server_id: serverSid }, state: "connected" },
      { id: "winvm", name: "WinVM", kind: "ssh", state: "disconnected" },
      { id: "hc-child", name: "HC Child", kind: "hc", state: "connected" },
    ]);

    // hc bridges are excluded; client-scoped account-<sid> canonicalizes to global server_id; self-resolution resolves localSid -> local
    expect(canReadUsageFromMachine({ id: "hc-child", name: "HC Child", kind: "hc", state: "connected" })).toBe(false);
    expect(canonicalUsageSourceValue({ id: `account-${serverSid}`, name: "Home Server", kind: "relay", relay: { server_id: serverSid }, state: "connected" })).toBe(serverSid);
    expect(resolveUsageSource(`shell-pc-${localSid}`, { id: localSid, name: "MacBook" }, []).mode).toBe("local");
    expect(matchesUsageSource(ALL_USAGE_MACHINES, `account-${serverSid}`)).toBe(true);
    expect(matchesUsageSource(ALL_USAGE_MACHINES, "hc-child")).toBe(false);
    expect(matchesUsageSource(ALL_USAGE_MACHINES, "winvm")).toBe(false);
    expect(matchesUsageSource(serverSid, `account-${serverSid}`)).toBe(true);
    expect(matchesUsageSource("", `account-${serverSid}`)).toBe(false);

    // Offline duplicate roster alias resolves via its server_id to the connected alias
    const resolvedAlias = resolveUsageSource("ssh-home-offline", { id: localSid, name: "MacBook" }, [
      { id: "ssh-home-offline", name: "Home Server", kind: "ssh", server_id: serverSid, state: "disconnected" },
      { id: `account-${serverSid}`, name: "Home Server", kind: "relay", relay: { server_id: serverSid }, state: "connected" },
    ]);
    expect(resolvedAlias).toMatchObject({ mode: "remote", machineId: `account-${serverSid}`, canonicalId: serverSid, offline: false });

    const asked: string[] = [];
    let resolvedCount = 0;
    const done = Promise.withResolvers<void>();
    spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: string | URL | Request) => {
      const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const url = new URL(rawUrl, "http://localhost");
      asked.push(url.pathname);
      queueMicrotask(() => { if (++resolvedCount >= 2) done.resolve(); });
      if (url.pathname === "/api/usage") {
        return Response.json({
          server_time: new Date(now).toISOString(),
          providers: [
            { id: "claude", key: "claude:u1", account: "me@work.dev", plan: "max", problem: null, checked_at: new Date(now - 5 * MINUTE).toISOString(), windows: [{ kind: "session", scope: null, used_percent: 40, resets_at: null, starts_at: null }] },
            { id: "cursor", key: "cursor:local", account: "me@work.dev", plan: "pro", problem: null, checked_at: new Date(now).toISOString(), windows: [{ kind: "month", scope: null, used_percent: 20, resets_at: null, starts_at: null }] },
          ],
        } satisfies UsageReport);
      }
      if (url.pathname === `/api/machines/account-${serverSid}/usage/shared`) {
        return Response.json({
          server_time: new Date(now).toISOString(),
          providers: [
            { id: "claude", key: "claude:u1", account: "me@work.dev", plan: "max", problem: null, checked_at: new Date(now - MINUTE).toISOString(), windows: [{ kind: "session", scope: null, used_percent: 15, resets_at: null, starts_at: null }] },
            { id: "claude", key: "claude:cliproxy:hub.json", account: "hub@ovis.sh", plan: "pro", problem: null, checked_at: new Date(now - MINUTE).toISOString(), windows: [{ kind: "session", scope: null, used_percent: 5, resets_at: null, starts_at: null }] },
          ],
        } satisfies UsageReport);
      }
      throw new Error(`Unexpected URL: ${url.pathname}`);
    }, { preconnect: globalThis.fetch.preconnect }));

    const hooks: { first: ReturnType<typeof useUsage> | null; second: ReturnType<typeof useUsage> | null } = { first: null, second: null };
    function DualProbe() {
      hooks.first = useUsage(true, ALL_USAGE_MACHINES);
      hooks.second = useUsage(true, ALL_USAGE_MACHINES);
      return null;
    }
    await page.render(createElement(DualProbe));
    await act(async () => { await done.promise; });

    // Two concurrent hook mounts trigger only 1 local + 1 remote fetch (not 4), and hc-child is never queried
    expect(asked.sort()).toEqual([`/api/machines/account-${serverSid}/usage/shared`, "/api/usage"]);
    expect(hooks.first?.report).toBe(hooks.second?.report);
    expect(hooks.first?.sourceStatus).toEqual({
      kind: "all",
      included: ["MacBook", "Home Server"],
      skipped: [{ machineId: "winvm", name: "WinVM", reason: "offline" }],
    });
    const providers = (hooks.first?.report?.providers ?? []) as readonly ShownUsage[];
    expect(providers).toHaveLength(3);
    expect(providers.find((p) => p.key === "claude:u1")?.windows[0]?.used_percent).toBe(15);
    expect(providers.find((p) => p.account === "hub@ovis.sh")?.originPc).toBe("Home Server");
    expect(providers.find((p) => p.id === "cursor")?.originPc).toBeUndefined();

    // Hiding a local account keeps it hidden even when its fresher reading came from a remote PC,
    // while truly remote-only accounts remain visible.
    const filtered = visibleUsageAccounts(providers, [], ["claude:u1"], "manual", "session", now);
    expect(filtered.accounts.map((p) => p.key)).toEqual(["cursor:local", "claude:cliproxy:hub.json"]);
  });

  it("isolates shared local fetch cancellation, preserves newer local reports over slow All PCs remotes, and reports failed local reads in All PCs skipped", async () => {
    const now = Date.now();
    setUsagePc({ id: "mac-local", name: "MacBook" });
    setUsageMachines([{ id: "home-server", name: "Home Server", kind: "ssh", state: "connected" }]);

    const localFirst = Promise.withResolvers<Response>();
    const remoteReady = Promise.withResolvers<void>();
    let localFetchAborted = false;
    let localCall = 0;
    let failLocal = false;

    spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: string | URL | Request, init?: RequestInit) => {
      const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const url = new URL(rawUrl, "http://localhost");
      if (url.pathname === "/api/usage") {
        localCall++;
        if (localCall === 1) {
          init?.signal?.addEventListener("abort", () => { localFetchAborted = true; });
          return localFirst.promise;
        }
        if (failLocal) return Response.json({ error: { code: "internal", message: "boom" } }, { status: 500 });
        return Response.json({
          server_time: new Date(now).toISOString(),
          providers: [{ id: "claude", key: "claude:cliproxy:local.json", account: "newer@work.dev", plan: "max", problem: null, checked_at: new Date(now).toISOString(), windows: [{ kind: "session", scope: null, used_percent: 77, resets_at: null, starts_at: null }] }],
        } satisfies UsageReport);
      }
      if (url.pathname === "/api/machines/home-server/usage/shared") {
        await remoteReady.promise;
        return Response.json({
          server_time: new Date(now).toISOString(),
          providers: [{ id: "codex", key: "codex:remote", account: "r@work.dev", plan: "pro", problem: null, checked_at: new Date(now).toISOString(), windows: [{ kind: "session", scope: null, used_percent: 22, resets_at: null, starts_at: null }] }],
        } satisfies UsageReport);
      }
      throw new Error(`Unexpected URL: ${url.pathname}`);
    }, { preconnect: globalThis.fetch.preconnect }));

    const hooks: { all: ReturnType<typeof useUsage> | null; local: ReturnType<typeof useUsage> | null } = { all: null, local: null };
    function Both({ showAll }: { showAll: boolean }) {
      hooks.all = useUsage(showAll, ALL_USAGE_MACHINES);
      hooks.local = useUsage(true, "");
      return null;
    }

    // Mount both All PCs and local slots sharing localFirst; then unmount All PCs while local still waits
    await page.render(createElement(Both, { showAll: true }));
    expect(localCall).toBe(1);
    await page.render(createElement(Both, { showAll: false }));
    expect(localFetchAborted).toBe(false);

    // Resolving localFirst still delivers the report to the local slot
    await act(async () => {
      localFirst.resolve(Response.json({
        server_time: new Date(now).toISOString(),
        providers: [{ id: "claude", key: "claude:cliproxy:local.json", account: "first@work.dev", plan: "max", problem: null, checked_at: new Date(now).toISOString(), windows: [{ kind: "session", scope: null, used_percent: 11, resets_at: null, starts_at: null }] }],
      } satisfies UsageReport));
    });
    expect(hooks.local?.report?.providers[0]?.windows[0]?.used_percent).toBe(11);

    // Mount All PCs while local fails and remote succeeds -> local PC is reported in skipped
    failLocal = true;
    await page.render(createElement(Both, { showAll: true }));
    await act(async () => { remoteReady.resolve(); });
    expect(hooks.all?.sourceStatus).toEqual({
      kind: "all",
      included: ["Home Server"],
      skipped: [{ machineId: "local", name: "MacBook", reason: "unreachable" }],
    });
    expect(hooks.all?.report?.providers[0]?.windows[0]?.used_percent).toBe(22);
  });
});
