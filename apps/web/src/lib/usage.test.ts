import { describe, expect, it } from "bun:test";
import type { ProviderUsage, UsageWindow } from "../../../../packages/protocol/protocol.ts";
import { agedReport, canSignInAgain, composerUsage, creditsText, formatPercent, formatResetIn, glanceWindow, goneBy, groupUsageByProvider, heldReport, isCurrent, isSignIn, mergeDuplicateUsage, meterPercent, meterText, moveInOrder, orderProviders, planForPane, providerForAgent, recordedBy, recordedNote, rememberReadings, sharedReport, splitUsageWindows, statusWindows, tightestWindow, usageName, visibleUsageAccounts, windowLabel, windowPacePercent, windowSeverity, type DeviceTime, type HeldReport } from "./usage.ts";

const NOW = Date.parse("2026-09-29T12:00:00Z");
const window = (used_percent: number, kind: UsageWindow["kind"] = "week", scope: string | null = null): UsageWindow => ({ kind, scope, used_percent, resets_at: null, starts_at: null });
const provider = (id: ProviderUsage["id"], windows: UsageWindow[], account: string | null = null): ProviderUsage => ({
  id, key: account ? `${id}:${account}` : id, account, plan: null, windows, problem: null, checked_at: null,
});

describe("usage meters", () => {
  it("says credits as the provider counts them: money in its currency, Codex's in whole credits", () => {
    expect(creditsText({ kind: "spend", currency: "EUR", used: 12.19, limit: 15.39, used_percent: 79.2 })).toBe("€12.19 / €15.39");
    expect(creditsText({ kind: "spend", currency: "JPY", used: 830, limit: null, used_percent: null })).toBe("¥830 spent");
    expect(creditsText({ kind: "spend", currency: "USD", used: null, limit: null, used_percent: null })).toBe("Unlimited");
    expect(creditsText({ kind: "balance", balance: 1231.84, unlimited: false })).toBe("1,232 credits");
    expect(creditsText({ kind: "balance", balance: 4.5, unlimited: false, currency: "USD" })).toBe("$4.50");
    expect(creditsText({ kind: "balance", balance: -0.32, unlimited: false, currency: "USD" })).toBe("-$0.32");
    expect(creditsText({ kind: "balance", balance: null, unlimited: false })).toBe("Available");
    expect(creditsText({ kind: "balance", balance: null, unlimited: true })).toBe("Unlimited");
  });

  it("uses the agent's provider and the first visible account in Settings order", () => {
    const accounts = [provider("claude", [window(40)]), provider("codex", [window(20)], "a@x"), provider("codex", [window(80)], "b@x")];
    expect(composerUsage(accounts, "codex", ["codex:b@x"], [])?.account).toBe("b@x");
    expect(composerUsage(accounts, "codex", ["codex:b@x"], ["codex:b@x"])?.account).toBe("a@x");
    expect(composerUsage(accounts, "pi", [], [])).toBeUndefined();
    expect(composerUsage(accounts, null, [], [])).toBeUndefined();
    expect(providerForAgent("agy")).toBe("antigravity");
    expect(providerForAgent("opencode")).toBe("opencode");
  });

  it("looks up a pi-family pane's plan by the provider its conversation runs at", () => {
    const accounts = [provider("claude", [window(40)], "c@x"), provider("codex", [window(20)], "a@x"), provider("codex", [window(80)], "b@x")];
    for (const agent of ["gjc", "omp", "omo", "pi"]) {
      expect(planForPane(agent, "anthropic-subscription")).toBe("claude");
      expect(planForPane(agent, "openai-codex")).toBe("codex");
      expect(composerUsage(accounts, agent, [], [], "anthropic-subscription")?.account).toBe("c@x");
      expect(composerUsage(accounts, agent, ["codex:b@x"], [], "openai-codex")?.account).toBe("b@x");
      expect(composerUsage(accounts, agent, ["codex:b@x"], ["codex:b@x"], "openai-codex")?.account).toBe("a@x");
      // a plain `anthropic` may be an API key, as `openai` is: no plan, and none is guessed without one
      for (const other of ["anthropic", "openai", "zai", "__proto__", null, undefined]) {
        expect(planForPane(agent, other)).toBeNull();
        expect(composerUsage(accounts, agent, [], [], other)).toBeUndefined();
      }
    }
    expect(planForPane("codex", "anthropic-subscription")).toBe("codex");
    expect(planForPane(null, "anthropic-subscription")).toBe("claude");
  });

  it("prioritizes the plan-wide five-hour session, with weekly fallback only", () => {
    expect(statusWindows(provider("claude", [window(99, "week", "Sonnet"), window(84), window(22, "session")]))).toEqual([window(22, "session"), window(84)]);
    expect(statusWindows(provider("codex", [window(84)]))).toEqual([window(84)]);
    expect(statusWindows(provider("claude", [window(22, "session", "Opus"), window(84)]))).toEqual([window(84)]);
    expect(statusWindows(provider("cursor", [window(80, "month")]))).toEqual([]);
    expect(statusWindows(provider("devin", [window(40, "day"), window(84)]))).toEqual([window(40, "day"), window(84)]);
  });
  it("keeps Codex's weekly status chip even when it has a daily window", () => {
    expect(statusWindows(provider("codex", [window(40, "day"), window(84)]))).toEqual([window(84)]);
  });
  it("shows the limit closest to running out", () => {
    expect(tightestWindow(provider("codex", [window(12, "session"), window(77)]))).toEqual(window(77));
    expect(tightestWindow(provider("claude", []))).toBeNull();
  });

  it("shows the chosen limit of the whole plan, and the closest to running out where a plan has none", () => {
    const claude = provider("claude", [window(80, "session"), window(30), window(95, "week", "Sonnet")]);
    expect(glanceWindow(claude, "week")).toEqual(window(30));
    expect(glanceWindow(claude, "session")).toEqual(window(80, "session"));
    expect(glanceWindow(provider("codex", [window(30)]), "session")).toEqual(window(30));
    expect(glanceWindow(provider("cursor", [window(20, "month"), window(60, "month", "Premium")]), "week")).toEqual(window(60, "month", "Premium"));
    expect(glanceWindow(provider("grok", []), "week")).toBeNull();
  });

  it("keeps the server's order until the user arranges the accounts", () => {
    const order = orderProviders([provider("claude", []), provider("codex", [window(40)]), provider("copilot", [window(90, "month")])]);
    expect(order.map((usage) => usage.id)).toEqual(["claude", "codex", "copilot"]);
  });

  it("follows the user's order first, then the server's", () => {
    const providers = [provider("claude", [window(10)]), provider("codex", [window(40)], "a@x"), provider("codex", [window(90)], "b@x"), provider("grok", [window(50)])];
    const keys = (order: string[]) => orderProviders(providers, order).map((usage) => usage.key);
    expect(keys([])).toEqual(["claude", "codex:a@x", "codex:b@x", "grok"]);
    expect(keys(["claude", "codex:a@x", "gone"])).toEqual(["claude", "codex:a@x", "codex:b@x", "grok"]);
  });

  it("moves an account one place and keeps accounts not reported now", () => {
    expect(moveInOrder(["a", "b", "c"], ["x", "b"], "c", -1)).toEqual(["a", "c", "b", "x"]);
    expect(moveInOrder(["a", "b", "c"], [], "a", -1)).toEqual(["a", "b", "c"]);
    expect(moveInOrder(["a", "b"], [], "a", 1)).toEqual(["b", "a"]);
  });

  it("says of another tool's record who recorded it and when, and that it may have moved once that tool stopped reading", () => {
    const at = (minutesAgo: number, stale: boolean): ProviderUsage => ({ ...provider("claude", [window(40)]), checked_at: new Date(NOW - minutesAgo * 60_000).toISOString(), recorded: { by: "omp", stale, signed_in: false } });
    expect(recordedNote(at(4, false), NOW)).toEqual(["Recorded by Oh My Pi, 4 min ago"]);
    expect(recordedNote(at(180, true), NOW)).toEqual(["Recorded by Oh My Pi, 3 h ago", "It may have changed since."]);
    expect(recordedBy(at(4, false))).toBe("Recorded by Oh My Pi");
    const own: ProviderUsage = { ...provider("claude", [window(40)]), checked_at: new Date(NOW - 180 * 60_000).toISOString() };
    expect(recordedNote(own, NOW)).toBeNull();
    expect(recordedBy(own)).toBeNull();
    const unknown: ProviderUsage = { ...at(4, false), recorded: { by: "a-tool-not-known-yet" as "omp", stale: false, signed_in: false } };
    expect(recordedNote(unknown, NOW)).toEqual(["Recorded by a-tool-not-known-yet, 4 min ago"]);
    expect(recordedBy(unknown)).toBe("Recorded by a-tool-not-known-yet");
  });

  it("ages what the PC last said by the time gone by on this device, never by comparing its clock with the PC's", () => {
    const PC = NOW + 40 * 60_000;
    const record = (minutesBefore: number, by: string, stale = false): ProviderUsage => ({ ...provider("claude", [window(40)], `${by}-${minutesBefore}`), checked_at: new Date(PC - minutesBefore * 60_000).toISOString(), recorded: { by: by as "omp", stale, signed_in: false } });
    const own: ProviderUsage = { ...provider("claude", [window(40)], "own"), checked_at: new Date(PC - 180 * 60_000).toISOString() };
    const heardAt: DeviceTime = { wall: NOW, running: 5_000 };
    const held: HeldReport = { report: { providers: [record(4, "omp"), record(10, "gjc"), record(10, "a-tool-not-known-yet"), record(180, "omp", true), own] }, serverTime: new Date(PC).toISOString(), heardAt };
    const stale = (from: HeldReport, minutes: number) => agedReport(from, minutes * 60_000).providers.map((usage) => usage.recorded?.stale ?? null);
    expect(stale(held, 0)).toEqual([false, false, false, true, null]);
    expect(stale(held, 5)).toEqual([false, false, false, true, null]);
    expect(stale(held, 6)).toEqual([false, true, true, true, null]);
    expect(stale(held, 12)).toEqual([true, true, true, true, null]);
    expect(agedReport(held, 5 * 60_000)).toBe(held.report);
    expect(agedReport(held, 6 * 60_000).providers.map(isCurrent)).toEqual([true, false, false, false, true]);
    const older: HeldReport = { ...held, serverTime: undefined };
    expect(stale(older, 15)).toEqual([false, false, false, true, null]);
    expect(stale(older, 16)).toEqual([true, true, true, true, null]);
  });

  it("takes the time gone by as the longer of the device's two clocks: a sleep stops one, a correction sets the other back", () => {
    const from: DeviceTime = { wall: NOW, running: 1_000 };
    expect(goneBy(from, { wall: NOW + 600_000, running: 601_000 })).toBe(600_000);
    expect(goneBy(from, { wall: NOW + 720_000, running: 1_200 })).toBe(720_000);
    expect(goneBy(from, { wall: NOW - 300_000, running: 601_000 })).toBe(600_000);
    expect(goneBy(from, { wall: NOW + 2_400_000, running: 601_000 })).toBe(2_400_000);
    expect(goneBy(from, { wall: NOW - 300_000, running: 500 })).toBe(0);
  });

  it("asks this device's clock for a record's age where an older server says no time, and believes it only where it agrees with the PC", () => {
    const record = (readAt: number): ProviderUsage => ({ ...provider("claude", [window(40)], "recorded"), checked_at: new Date(readAt).toISOString(), recorded: { by: "omp", stale: false, signed_in: false } });
    const stale = (readAt: number, minutes: number) => agedReport({ report: { providers: [record(readAt)] }, serverTime: undefined, heardAt: { wall: NOW, running: 0 } }, minutes * 60_000).providers[0]?.recorded?.stale;
    expect([1, 2].map((minutes) => stale(NOW - 14 * 60_000, minutes))).toEqual([false, true]);
    expect([2, 15, 16].map((minutes) => stale(NOW - 34 * 60_000, minutes))).toEqual([false, false, true]);
    expect([2, 15, 16].map((minutes) => stale(NOW + 5 * 60_000, minutes))).toEqual([false, false, true]);
  });

  it("holds the report object in hand while the PC says the same but for its time, and always the PC's latest time and arrival", () => {
    const record = (readAt: number): ProviderUsage => ({ ...provider("claude", [window(40)], "recorded"), checked_at: new Date(readAt).toISOString(), recorded: { by: "omp", stale: false, signed_in: false } });
    const answer = (minute: number, usage: ProviderUsage) => ({ server_time: new Date(NOW + minute * 60_000).toISOString(), providers: [usage] });
    const at = (minute: number): DeviceTime => ({ wall: 1_000 + minute * 60_000, running: minute * 60_000 });
    const first = heldReport(null, answer(1, record(NOW)), at(1));
    expect(first).toEqual({ report: { providers: [record(NOW)] }, serverTime: answer(1, record(NOW)).server_time, heardAt: at(1) });
    const again = heldReport(first, answer(14, record(NOW)), at(14));
    expect(again.report).toBe(first.report);
    expect(again).toEqual({ report: first.report, serverTime: answer(14, record(NOW)).server_time, heardAt: at(14) });
    expect([1, 2].map((minutes) => agedReport(again, minutes * 60_000).providers[0]?.recorded?.stale)).toEqual([false, true]);
    const reread = record(NOW + 14 * 60_000);
    expect(heldReport(again, answer(15, reread), at(15))).toEqual({ report: { providers: [reread] }, serverTime: answer(15, reread).server_time, heardAt: at(15) });
  });

  const withProblem = (problem: ProviderUsage["problem"], recorded?: ProviderUsage["recorded"]): ProviderUsage => ({ ...provider("claude", [window(40)]), problem, ...(recorded ? { recorded } : {}) });

  it("takes a number as what is used now when the server read it without a problem, a tool still records it, or a peer PC supplied a live reading", () => {
    expect(isCurrent(withProblem(null))).toBe(true);
    expect(isCurrent(withProblem("expired"))).toBe(false);
    expect(isCurrent({ ...withProblem("expired"), readOn: { pc: "Desk", at: NOW } })).toBe(true);
    expect(isCurrent(withProblem(null, { by: "omp", stale: false, signed_in: false }))).toBe(true);
    expect(isCurrent(withProblem(null, { by: "omp", stale: true, signed_in: false }))).toBe(false);
    expect(isCurrent(withProblem("expired", { by: "omp", stale: false, signed_in: true }))).toBe(true);
    expect(isCurrent(withProblem("rate_limited", { by: "omp", stale: true, signed_in: true }))).toBe(false);
  });

  it("formats recordedNote using checkedAtOnDevice when the PC clock is skewed from the browser", () => {
    const skewed = {
      ...provider("claude", [window(40)]),
      checked_at: new Date(NOW + 60 * 60_000).toISOString(),
      checkedAtOnDevice: NOW - 4 * 60_000,
      recorded: { by: "omp" as const, stale: false, signed_in: false },
    };
    expect(recordedNote(skewed, NOW)).toEqual(["Recorded by Oh My Pi, 4 min ago"]);
  });

  it("takes an account as a sign-in of this PC's unless it is known from another tool's record alone", () => {
    expect(isSignIn(withProblem(null))).toBe(true);
    expect(isSignIn(withProblem("expired"))).toBe(true);
    expect(isSignIn(withProblem("expired", { by: "omp", stale: false, signed_in: true }))).toBe(true);
    expect(isSignIn(withProblem(null, { by: "omp", stale: false, signed_in: false }))).toBe(false);
  });

  it("offers signing in again for an expired sign-in whose numbers a record stands in for, never for a record alone", () => {
    const account = (recorded: ProviderUsage["recorded"], problem: ProviderUsage["problem"]): ProviderUsage => ({ ...withProblem(problem, recorded), key: "claude:team" });
    expect(canSignInAgain(account({ by: "omp", stale: false, signed_in: true }, "expired"))).toBe(true);
    expect(canSignInAgain(account({ by: "omp", stale: false, signed_in: true }, "failed"))).toBe(false);
    expect(canSignInAgain(account({ by: "omp", stale: false, signed_in: false }, null))).toBe(false);
  });

  it("offers signing in again only for an expired sign-in this PC's own CLI holds", () => {
    const expired = (id: ProviderUsage["id"], key: string, problem: ProviderUsage["problem"] = "expired"): ProviderUsage => ({ ...provider(id, []), key, problem });
    expect(canSignInAgain(expired("claude", "claude:team"))).toBe(true);
    expect(canSignInAgain(expired("codex", "codex@0123456789ab"))).toBe(true);
    expect(canSignInAgain(expired("codex", "codex:cliproxy:hub-1"))).toBe(false);
    expect(canSignInAgain(expired("antigravity", "antigravity@keychain"))).toBe(false);
    expect(canSignInAgain(expired("cursor", "cursor:c1"))).toBe(false);
    expect(canSignInAgain(expired("opencode", "opencode@0123456789ab"))).toBe(false);
    expect(canSignInAgain(expired("claude", "claude:team", null))).toBe(false);
    expect(canSignInAgain(expired("claude", "claude:team", "failed"))).toBe(false);
  });

  it("counts a meter as used or left, and names the account", () => {
    expect(meterPercent(window(77.4), "used")).toBe(77.4);
    expect(meterPercent(window(77.4), "left")).toBe(22.6);
    expect(meterText(window(77), "used")).toBe("77%");
    expect(meterText(window(77), "left")).toBe("23% left");
    expect(usageName(provider("codex", [], "me@example.com"))).toBe("Codex · me@example.com");
    expect(usageName(provider("grok", []))).toBe("Grok");
  });

  it("formats the time to a reset, and nothing for a past or unknown one", () => {
    const at = (ms: number) => new Date(NOW + ms).toISOString();
    expect(formatResetIn(at(12 * 60_000), NOW)).toBe("12m");
    expect(formatResetIn(at(3 * 3600_000 + 5 * 60_000), NOW)).toBe("3h 5m");
    expect(formatResetIn(at(23 * 3600_000 + 59 * 60_000), NOW)).toBe("23h 59m");
    expect(formatResetIn(at(50 * 3600_000), NOW)).toBe("2d 2h");
    expect(formatResetIn(at(-1000), NOW)).toBeNull();
    expect(formatResetIn(null, NOW)).toBeNull();
  });

  it("keeps a sliver above zero visible and rounds the rest", () => {
    expect(formatPercent(0)).toBe("0%");
    expect(formatPercent(0.4)).toBe("0.4%");
    expect(formatPercent(2.2)).toBe("2%");
    expect(formatPercent(99.6)).toBe("100%");
  });

  it("names a window by its span and its scope", () => {
    expect(windowLabel(window(1, "session"))).toBe("Session");
    expect(windowLabel(window(1, "week", "Sonnet"))).toBe("Weekly · Sonnet");
    expect(windowLabel(window(1, "month", "Premium"))).toBe("Monthly · Premium");
    expect(windowLabel(window(1, "month", "Cursor models"))).toBe("Monthly · Cursor models");
  });

  it("merges fresher individual windows across PCs in both parent-timestamp orderings regardless of clock skew", () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, "window");
    const records = new Map<string, string>();
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: {
        localStorage: {
          getItem: (key: string) => records.get(key) ?? null,
          setItem: (key: string, value: string) => { records.set(key, value); },
        },
      },
    });
    try {
      const MINUTE = 60_000;
      const HOUR = 60 * MINUTE;
      const desk = { id: "pc-desk", name: "Desk" };
      const laptop = { id: "pc-laptop", name: "Laptop" };
      const deskSkew = +HOUR;
      const laptopSkew = -HOUR;

      // Case 1: Laptop parent is NEWEST (NOW), with stale supplemental session (NOW - 5m) and fresh week/Fable (NOW).
      // Desk parent is OLDER (NOW - 2m), with fresher session (NOW - 2m) and older week/Fable (NOW - 2m).
      const deskHeld = heldReport(null, {
        server_time: new Date(NOW + deskSkew).toISOString(),
        providers: [{
          id: "claude",
          key: "claude:acct-1",
          account: "me@example.com",
          plan: "max",
          problem: null,
          checked_at: new Date(NOW + deskSkew - 2 * MINUTE).toISOString(),
          windows: [
            { kind: "session", scope: null, used_percent: 55, resets_at: new Date(NOW + 2 * HOUR).toISOString(), starts_at: null },
            { kind: "week", scope: "Fable", used_percent: 40, resets_at: new Date(NOW + 48 * HOUR).toISOString(), starts_at: null },
          ],
        }],
      }, { wall: NOW, running: 0 });
      const laptopHeld = heldReport(null, {
        server_time: new Date(NOW + laptopSkew).toISOString(),
        providers: [{
          id: "claude",
          key: "claude:acct-1",
          account: "me@example.com",
          plan: "max",
          problem: null,
          checked_at: new Date(NOW + laptopSkew).toISOString(),
          windows: [
            { kind: "session", scope: null, used_percent: 20, resets_at: new Date(NOW + 2 * HOUR).toISOString(), starts_at: null, checked_at: new Date(NOW + laptopSkew - 5 * MINUTE).toISOString() },
            { kind: "week", scope: "Fable", used_percent: 80, resets_at: new Date(NOW + 48 * HOUR).toISOString(), starts_at: null },
          ],
        }],
      }, { wall: NOW, running: 0 });

      // Store Desk first, then view Laptop (ownAt > other.at): Laptop keeps week/Fable=80% and upgrades session to Desk's 55% (at NOW-2m on Laptop's clock)
      rememberReadings(deskHeld, desk, NOW);
      const onLaptop = sharedReport(laptopHeld.report, laptopHeld, laptop).providers[0]!;
      expect(onLaptop.windows.map((w) => [w.kind, w.scope, w.used_percent])).toEqual([
        ["session", null, 55],
        ["week", "Fable", 80],
      ]);
      expect(onLaptop.windows[0]?.checked_at).toBe(new Date(NOW + laptopSkew - 2 * MINUTE).toISOString());

      // Case 2: Store Laptop first (newer parent NOW with stale session NOW-5m), then view Desk (other.at > ownAt):
      // Desk borrows Laptop's week/Fable=80% AND preserves its own fresher session=55% (at NOW-2m on Desk's clock)
      records.clear();
      rememberReadings(laptopHeld, laptop, NOW);
      const onDesk = sharedReport(deskHeld.report, deskHeld, desk).providers[0]!;
      expect(onDesk.windows.map((w) => [w.kind, w.scope, w.used_percent])).toEqual([
        ["session", null, 55],
        ["week", "Fable", 80],
      ]);
      expect(onDesk.windows[0]?.checked_at).toBe(new Date(NOW + deskSkew - 2 * MINUTE).toISOString());

      // Also verify rememberReadings preserves the fresher session=55% even when storing the older Desk snapshot after Laptop
      rememberReadings(deskHeld, desk, NOW);
      const stored = JSON.parse(records.get("ovis.usage.readings") ?? "{}") as Record<string, { usage: { windows: UsageWindow[] } }>;
      expect(stored["claude:acct-1"]?.usage.windows.map((w) => [w.kind, w.scope, w.used_percent])).toEqual([
        ["session", null, 55],
        ["week", "Fable", 80],
      ]);
    } finally {
      if (original) Object.defineProperty(globalThis, "window", original);
      else Reflect.deleteProperty(globalThis, "window");
    }
  });

  it("never caches peer-derived server readings or peer-merged windows in browser storage so server eviction is permanent", () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, "window");
    const records = new Map<string, string>();
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: {
        localStorage: {
          getItem: (key: string) => records.get(key) ?? null,
          setItem: (key: string, value: string) => { records.set(key, value); },
        },
      },
    });
    try {
      const MINUTE = 60_000;
      const HOUR = 60 * MINUTE;
      const pcA = { id: "pc-a", name: "PC A" };
      const pcC = { id: "pc-c", name: "PC C" };

      // Case 1: PC A serves a peer-borrowed reading (85%, read_on: "PC B") -> must NOT be written to localStorage
      const borrowedFromB = heldReport(null, {
        server_time: new Date(NOW).toISOString(),
        providers: [{
          id: "claude",
          key: "claude:acct-1",
          account: "me@example.com",
          plan: "max",
          problem: null,
          read_on: "PC B",
          checked_at: new Date(NOW - MINUTE).toISOString(),
          windows: [{ kind: "session", scope: null, used_percent: 85, resets_at: new Date(NOW + 2 * HOUR).toISOString(), starts_at: null }],
        }],
      }, { wall: NOW, running: 0 });
      rememberReadings(borrowedFromB, pcA, NOW);
      expect(JSON.parse(records.get("ovis.usage.readings") ?? "{}")).toEqual({});

      // After PC A evicts PC B and falls back to its older local reading (15%), neither PC A nor PC C resurrects 85%
      const localA = heldReport(null, {
        server_time: new Date(NOW).toISOString(),
        providers: [{
          id: "claude",
          key: "claude:acct-1",
          account: "me@example.com",
          plan: "max",
          problem: null,
          checked_at: new Date(NOW - 20 * MINUTE).toISOString(),
          windows: [{ kind: "session", scope: null, used_percent: 15, resets_at: new Date(NOW + 2 * HOUR).toISOString(), starts_at: null }],
        }],
      }, { wall: NOW, running: 0 });
      rememberReadings(localA, pcA, NOW);
      const localC = heldReport(null, {
        server_time: new Date(NOW).toISOString(),
        providers: [{
          id: "claude",
          key: "claude:acct-1",
          account: "me@example.com",
          plan: "max",
          problem: null,
          checked_at: new Date(NOW - 30 * MINUTE).toISOString(),
          windows: [{ kind: "session", scope: null, used_percent: 10, resets_at: new Date(NOW + 2 * HOUR).toISOString(), starts_at: null }],
        }],
      }, { wall: NOW, running: 0 });
      expect(sharedReport(localA.report, localA, pcA).providers[0]?.windows[0]?.used_percent).toBe(15);
      expect(sharedReport(localC.report, localC, pcC).providers[0]?.windows[0]?.used_percent).toBe(15);

      // Case 2: PC A serves a locally-parented reading with ONE peer-merged window (`read_on: "PC B"`) ->
      // only PC A's native window is stored; the peer-derived window is never cached or resurrected
      records.clear();
      const hybridA = heldReport(null, {
        server_time: new Date(NOW).toISOString(),
        providers: [{
          id: "claude",
          key: "claude:acct-1",
          account: "me@example.com",
          plan: "max",
          problem: null,
          checked_at: new Date(NOW).toISOString(),
          windows: [
            { kind: "session", scope: null, used_percent: 60, resets_at: new Date(NOW + 2 * HOUR).toISOString(), starts_at: null, checked_at: new Date(NOW - 2 * MINUTE).toISOString(), read_on: "PC B" },
            { kind: "week", scope: "Fable", used_percent: 80, resets_at: new Date(NOW + 48 * HOUR).toISOString(), starts_at: null },
          ],
        }],
      }, { wall: NOW, running: 0 });
      rememberReadings(hybridA, pcA, NOW);
      const storedHybrid = JSON.parse(records.get("ovis.usage.readings") ?? "{}") as Record<string, { usage: { windows: UsageWindow[] } }>;
      expect(storedHybrid["claude:acct-1"]?.usage.windows.map((w) => [w.kind, w.scope, w.used_percent])).toEqual([
        ["week", "Fable", 80],
      ]);
      // When PC A evicts PC B and reverts to its local session (20% at NOW-5m), localStorage must NOT reintroduce 60%
      const revertedA = heldReport(null, {
        server_time: new Date(NOW).toISOString(),
        providers: [{
          id: "claude",
          key: "claude:acct-1",
          account: "me@example.com",
          plan: "max",
          problem: null,
          checked_at: new Date(NOW).toISOString(),
          windows: [
            { kind: "session", scope: null, used_percent: 20, resets_at: new Date(NOW + 2 * HOUR).toISOString(), starts_at: null, checked_at: new Date(NOW - 5 * MINUTE).toISOString() },
            { kind: "week", scope: "Fable", used_percent: 80, resets_at: new Date(NOW + 48 * HOUR).toISOString(), starts_at: null },
          ],
        }],
      }, { wall: NOW, running: 0 });
      expect(sharedReport(revertedA.report, revertedA, pcA).providers[0]?.windows.map((w) => [w.kind, w.used_percent])).toEqual([
        ["session", 20],
        ["week", 80],
      ]);
    } finally {
      if (original) Object.defineProperty(globalThis, "window", original);
      else Reflect.deleteProperty(globalThis, "window");
    }
  });

  it("merges local and hub rows sharing same_account into one display entry, prefers healthy fresher readings, and keeps distinct accounts separate", () => {
    const localCodex: ProviderUsage = {
      id: "codex", key: "codex:user-1__ws-1", account: "me@example.com", plan: "pro",
      windows: [window(10, "week")], problem: null, checked_at: new Date(NOW - 10_000).toISOString(),
      same_account: "tag-codex-1",
    };
    const hubCodex: ProviderUsage = {
      id: "codex", key: "codex:cliproxy:codex-me.json", account: "me@example.com", plan: "pro",
      windows: [window(15, "week")], problem: null, checked_at: new Date(NOW).toISOString(),
      same_account: "tag-codex-1",
    };
    const otherHubCodex: ProviderUsage = {
      id: "codex", key: "codex:cliproxy:codex-team.json", account: "me@example.com", plan: "team",
      windows: [window(67, "week")], problem: null, checked_at: new Date(NOW).toISOString(),
    };
    const claudeSameTagCollision: ProviderUsage = {
      id: "claude", key: "claude:acct-1", account: "me@example.com", plan: "max",
      windows: [window(30, "session")], problem: null, checked_at: new Date(NOW).toISOString(),
      same_account: "tag-codex-1",
    };

    const merged = mergeDuplicateUsage([localCodex, otherHubCodex, hubCodex, claudeSameTagCollision]);
    expect(merged).toHaveLength(3);
    expect(merged[0]).toMatchObject({
      id: "codex",
      key: "codex:user-1__ws-1",
      account: "me@example.com",
      plan: "pro",
      mergedSources: "local+hub",
      windows: [window(15, "week")],
    });
    expect(merged[0]?.localExpiredFallback).toBeUndefined();
    expect(merged[1]?.key).toBe("codex:cliproxy:codex-team.json");
    expect(merged[1]?.mergedSources).toBeUndefined();
    expect(merged[2]?.key).toBe("claude:acct-1");

    // When local sign-in expired but Hub still has healthy numbers, fall back cleanly to Hub numbers with a local-expired note
    const expiredLocal: ProviderUsage = { ...localCodex, problem: "expired", windows: [], checked_at: null };
    const [fallback] = mergeDuplicateUsage([expiredLocal, hubCodex]);
    expect(fallback).toMatchObject({
      key: "codex:user-1__ws-1",
      problem: null,
      windows: [window(15, "week")],
      mergedSources: "local+hub",
      localExpiredFallback: true,
    });
    expect(isCurrent(fallback!)).toBe(true);
    expect(composerUsage([expiredLocal, hubCodex], "codex", [], [])).toMatchObject({
      problem: null,
      windows: [window(15, "week")],
      localExpiredFallback: true,
    });

    // When only one side remains visible (e.g. the other was hidden), do not mark it as merged
    const [single] = mergeDuplicateUsage([hubCodex]);
    expect(single?.key).toBe("codex:cliproxy:codex-me.json");
    expect(single?.mergedSources).toBeUndefined();

    // A current recorded local reading ranks ahead of a failed hub reading with retained numbers
    const recordedLocal: ProviderUsage = {
      id: "claude", key: "claude:acct-2", account: "me@example.com", plan: "max",
      windows: [window(42, "session")], problem: "expired", checked_at: new Date(NOW - 120_000).toISOString(),
      recorded: { by: "omp", stale: false, signed_in: true }, same_account: "tag-claude-2",
    };
    const expiredHubWithRetained: ProviderUsage = {
      id: "claude", key: "claude:cliproxy:claude-me.json", account: "me@example.com", plan: "max",
      windows: [window(10, "session")], problem: "expired", checked_at: new Date(NOW - 60_000).toISOString(),
      same_account: "tag-claude-2",
    };
    const [recordedWin] = mergeDuplicateUsage([expiredHubWithRetained, recordedLocal]);
    expect(recordedWin).toMatchObject({ windows: [window(42, "session")], recorded: { by: "omp", stale: false, signed_in: true } });
    expect(isCurrent(recordedWin!)).toBe(true);

    // Equal missing timestamps (-Infinity) still tie-break in favor of the local row so local renewal stays available
    const neverReadHubFailed: ProviderUsage = {
      id: "codex", key: "codex:cliproxy:codex-never.json", account: "me@example.com", plan: "pro",
      windows: [], problem: "failed", checked_at: null, same_account: "tag-codex-1",
    };
    const neverReadLocalExpired: ProviderUsage = {
      id: "codex", key: "codex:user-1__ws-1", account: "me@example.com", plan: "pro",
      windows: [], problem: "expired", checked_at: null, same_account: "tag-codex-1",
    };
    const [tieBroken] = mergeDuplicateUsage([neverReadHubFailed, neverReadLocalExpired]);
    expect(tieBroken?.problem).toBe("expired");
    expect(canSignInAgain(tieBroken!)).toBe(true);

    // A hub expiration winning over a non-expired local failure must not offer local renewal using the local key
    const failedLocalNoNumbers: ProviderUsage = {
      id: "codex", key: "codex:user-1__ws-1", account: "me@example.com", plan: "pro",
      windows: [], problem: "failed", checked_at: null, same_account: "tag-codex-1",
    };
    const expiredHubNumbers: ProviderUsage = {
      id: "codex", key: "codex:cliproxy:codex-me.json", account: "me@example.com", plan: "pro",
      windows: [window(15, "week")], problem: "expired", checked_at: new Date(NOW).toISOString(),
      same_account: "tag-codex-1",
    };
    const [hubExpiredWin] = mergeDuplicateUsage([failedLocalNoNumbers, expiredHubNumbers]);
    expect(hubExpiredWin?.key).toBe("codex:user-1__ws-1");
    expect(hubExpiredWin?.problem).toBe("expired");
    expect(hubExpiredWin?.problemFromHub).toBe(true);
    expect(canSignInAgain(hubExpiredWin!)).toBe(false);
  });

  it("groups scattered accounts by provider and sorts within each provider by remaining or used with problem rows last", () => {
    const codexLocal: ProviderUsage = {
      id: "codex", key: "codex:local", account: "local@example.com", plan: "pro",
      windows: [window(40, "week")], problem: null, checked_at: new Date(NOW).toISOString(),
    };
    const claudeFailed: ProviderUsage = {
      id: "claude", key: "claude:cliproxy:failed.json", account: "failed@example.com", plan: null,
      windows: [], problem: "failed", failure: "hub", checked_at: null,
    };
    const claudeBusy: ProviderUsage = {
      id: "claude", key: "claude:cliproxy:busy.json", account: "busy@example.com", plan: null,
      windows: [window(55, "session"), window(89, "week")], problem: null, checked_at: new Date(NOW).toISOString(),
    };
    const claudeResetTieHighWeek: ProviderUsage = {
      id: "claude", key: "claude:cliproxy:tie-high.json", account: "tie-high@example.com", plan: null,
      windows: [{ kind: "session", scope: null, used_percent: 90, resets_at: new Date(NOW - 60_000).toISOString(), starts_at: null }, window(70, "week")],
      problem: null, checked_at: new Date(NOW).toISOString(),
    };
    const claudeTieLowWeek: ProviderUsage = {
      id: "claude", key: "claude:cliproxy:tie-low.json", account: "tie-low@example.com", plan: null,
      windows: [window(0, "session"), window(20, "week")], problem: null, checked_at: new Date(NOW).toISOString(),
    };
    const codexHubLow: ProviderUsage = {
      id: "codex", key: "codex:cliproxy:low.json", account: "low@example.com", plan: "pro",
      windows: [window(5, "week")], problem: null, checked_at: new Date(NOW).toISOString(),
    };
    const codexHubHigh: ProviderUsage = {
      id: "codex", key: "codex:cliproxy:high.json", account: "high@example.com", plan: "pro",
      windows: [window(80, "week")], problem: null, checked_at: new Date(NOW).toISOString(),
    };

    const scattered = [codexLocal, claudeFailed, claudeBusy, claudeResetTieHighWeek, claudeTieLowWeek, codexHubLow, codexHubHigh];

    // Manual keeps saved order inside each provider, while still grouping scattered Codex rows together
    const manualGroups = groupUsageByProvider(scattered, "manual", "session", NOW);
    expect(manualGroups.map((group) => [group.id, group.accounts.map((account) => account.account)])).toEqual([
      ["codex", ["local@example.com", "low@example.com", "high@example.com"]],
      ["claude", ["failed@example.com", "busy@example.com", "tie-high@example.com", "tie-low@example.com"]],
    ]);

    // Most left (remaining): lowest effective used% first (reset window counts as 0%), lower tightest week breaks ties, failed goes last
    const remainingGroups = groupUsageByProvider(scattered, "remaining", "session", NOW);
    expect(remainingGroups.map((group) => [group.id, group.accounts.map((account) => account.account)])).toEqual([
      ["codex", ["low@example.com", "local@example.com", "high@example.com"]],
      ["claude", ["tie-low@example.com", "tie-high@example.com", "busy@example.com", "failed@example.com"]],
    ]);

    // Most used: highest effective used% first, higher tightest week breaks ties, failed still goes last
    const usedGroups = groupUsageByProvider(scattered, "used", "session", NOW);
    expect(usedGroups.map((group) => [group.id, group.accounts.map((account) => account.account)])).toEqual([
      ["codex", ["high@example.com", "local@example.com", "low@example.com"]],
      ["claude", ["busy@example.com", "tie-high@example.com", "tie-low@example.com", "failed@example.com"]],
    ]);

    // Shared pipeline honors usageSort and updates composerUsage selection accordingly
    const visible = visibleUsageAccounts(scattered, [], [], "remaining", "session", NOW);
    expect(visible.accounts.map((account) => account.account)).toEqual([
      "low@example.com", "local@example.com", "high@example.com",
      "tie-low@example.com", "tie-high@example.com", "busy@example.com", "failed@example.com",
    ]);
    expect(composerUsage(scattered, "codex", [], [], null, "remaining", "session", NOW)?.account).toBe("low@example.com");
    expect(composerUsage(scattered, "codex", [], [], null, "used", "session", NOW)?.account).toBe("high@example.com");

    // When the selected glance window is absent, use the max effective% across live windows rather than an expired 100% window
    const expiredTightest: ProviderUsage = {
      id: "claude", key: "claude:expired-tightest", account: "a@example.com", plan: null,
      windows: [
        { kind: "week", scope: "Opus", used_percent: 100, resets_at: new Date(NOW - 60_000).toISOString(), starts_at: null },
        { kind: "week", scope: null, used_percent: 80, resets_at: new Date(NOW + 3_600_000).toISOString(), starts_at: null },
      ],
      problem: null, checked_at: new Date(NOW).toISOString(),
    };
    const calmerWeek: ProviderUsage = {
      id: "claude", key: "claude:calmer", account: "b@example.com", plan: null,
      windows: [{ kind: "week", scope: null, used_percent: 20, resets_at: new Date(NOW + 3_600_000).toISOString(), starts_at: null }],
      problem: null, checked_at: new Date(NOW).toISOString(),
    };
    const [fallbackSorted] = groupUsageByProvider([expiredTightest, calmerWeek], "remaining", "session", NOW);
    expect(fallbackSorted!.accounts.map((account) => account.account)).toEqual(["b@example.com", "a@example.com"]);
  });

  it("computes pace tick position aligned with count mode, severity tiers, and primary vs secondary window splits", () => {
    const start = new Date(NOW - 2 * 3_600_000).toISOString();
    const reset = new Date(NOW + 3 * 3_600_000).toISOString();
    const w: UsageWindow = { kind: "session", scope: null, used_percent: 70, resets_at: reset, starts_at: start };
    expect(windowPacePercent(w, "used", NOW)).toBe(40);
    expect(windowPacePercent(w, "left", NOW)).toBe(60);
    expect(windowPacePercent({ ...w, starts_at: null }, "used", NOW)).toBeNull();
    expect(windowSeverity(w, NOW)).toBe("warn");
    expect(windowSeverity({ ...w, used_percent: 80 }, NOW)).toBe("high");
    expect(windowSeverity({ ...w, used_percent: 20 }, NOW)).toBe("ok");
    expect(windowSeverity({ ...w, resets_at: new Date(NOW - 1_000).toISOString() }, NOW)).toBe("over");

    const split = splitUsageWindows([
      w,
      { kind: "week", scope: "Sonnet", used_percent: 12, resets_at: reset, starts_at: start },
      { kind: "week", scope: "Opus", used_percent: 85, resets_at: reset, starts_at: start },
    ], NOW);
    expect(split.primary.map((item) => item.scope)).toEqual([null, "Opus"]);
    expect(split.secondary.map((item) => item.scope)).toEqual(["Sonnet"]);

    const scopedOnly = splitUsageWindows([
      { kind: "month", scope: "Premium", used_percent: 10, resets_at: reset, starts_at: null },
      { kind: "month", scope: "Chat", used_percent: 0, resets_at: reset, starts_at: null },
    ], NOW);
    expect(scopedOnly.primary).toHaveLength(2);
    expect(scopedOnly.secondary).toHaveLength(0);
  });
});
