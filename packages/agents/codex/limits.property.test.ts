import { afterEach, beforeEach, expect, it, jest, spyOn } from "bun:test";
import { fc } from "../../protocol/property.test-helpers.ts";
import type { Ask } from "../agent.ts";
import { codex } from "./agent.ts";

/** Time goes on only as a test says, for whatever waits for it. */
let spies: { mockRestore(): void }[] = [];
beforeEach(() => {
  jest.useFakeTimers();
  spies = [
    spyOn(Bun, "sleep").mockImplementation((ms) => new Promise((done) => { setTimeout(done, Number(ms)); })),
    spyOn(AbortSignal, "timeout").mockImplementation((ms) => { const stop = new AbortController(); setTimeout(() => { stop.abort(new DOMException("It took too long", "TimeoutError")); }, ms); return stop.signal; }),
  ];
});
afterEach(() => { for (const spy of spies) spy.mockRestore(); jest.useRealTimers(); });
const settle = async (): Promise<void> => { for (let turn = 0; turn < 20; turn++) await Promise.resolve(); };

const DAY = 86_400, credit = fc.record({ status: fc.constantFrom("available", "available", "used", null), expires_at: fc.integer({ min: 1, max: 60 }).map((days) => 1_800_000_000 + days * DAY) });
/** What the list of resets does: it tells them, or something else, or goes wrong, after so long; null for never. */
const list = fc.record({ says: fc.oneof(fc.array(credit, { maxLength: 4 }), fc.constantFrom("nonsense", "refuses")), after: fc.oneof(fc.constant(null), fc.constant(0), fc.integer({ min: 1, max: 4_999 }), fc.integer({ min: 5_001, max: 60_000 })) });

it("tells what is left of Codex's allowance as soon as its maker does, and five seconds later at the latest, whatever becomes of the list of its resets (#3083)", async () => {
  await fc.assert(fc.asyncProperty(fc.integer({ min: 0, max: 100 }), fc.option(fc.integer({ min: 0, max: 3 })), list, async (used, count, { says, after }) => {
    const ask: Ask = async (url) => {
      if (!url.endsWith("/rate-limit-reset-credits")) return { plan_type: "pro", rate_limit: { primary_window: { used_percent: used, limit_window_seconds: 18_000 } }, rate_limit_reset_credits: { available_count: count } };
      await new Promise<void>((done) => { if (after !== null) setTimeout(done, after); });
      if (says === "refuses") throw Object.assign(new Error("Slow down"), { status: 429 });
      return says === "nonsense" ? { credits: null } : { credits: says };
    };
    let told: unknown, at: number | null = null, now = 0;
    void codex.limits!.read(ask, { ids: ["one"], name: "one", workspace: null }).then((limits) => { told = limits; at = now; });
    await settle();
    for (const next of [...new Set([after ?? 0, 4_999, 5_000, 90_000])].sort((a, b) => a - b)) { jest.advanceTimersByTime(next - now); now = next; await settle(); }
    // without a reset nobody asks when they end
    const comes = count ? after : 0, isTold = comes !== null && comes < 5_000, ends = isTold && Array.isArray(says) ? says.flatMap(({ status, expires_at }) => status === "available" ? expires_at * 1000 : []).sort((a, b) => a - b) : [];
    expect([at, told]).toEqual([isTold ? comes : 5_000, {
      plan: "pro", windows: [{ span: "session", of: null, used: used / 100, resets: null }], extra: null, ...count !== null && { spare: { count, ends: count ? ends[0] ?? null : null } },
    }]);
  }), { examples: [[40, 1, { says: [], after: null }], [40, 1, { says: [{ status: "available", expires_at: 1_800_000_000 + DAY }], after: 12_000 }]] });
});
