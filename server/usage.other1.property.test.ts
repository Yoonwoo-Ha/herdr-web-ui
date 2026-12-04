import { expect, test } from "bun:test";
import { fc } from "../shared/property.test-helpers.ts";
import { UsageService, type UsageContext, type UsageProvider } from "./usage.ts";

function source() {
  let time = 1_000_000;
  let location: string | null = "first";
  let fail = false;
  const seen: string[] = [];
  const ctx: UsageContext = {
    home: "/unused", env: {}, platform: "linux", now: () => time,
    async fetch() { throw new Error("unexpected HTTP"); },
    async run() { throw new Error("unexpected process"); },
    async keychain() { throw new Error("unexpected keychain"); },
    has: () => false,
  };
  const provider: UsageProvider = {
    id: "copilot",
    async signIns() {
      if (fail) throw new Error("discovery failed");
      return location === null ? [] : [{ source: location, token: `offline-${location}`, account: { id: "test", label: "Test account" }, expiresAt: null }];
    },
    async read(_ctx, signIn) {
      seen.push(signIn.token);
      return { plan: "pro", windows: [] };
    },
  };
  const service = new UsageService(ctx, [provider]);
  return {
    service, seen,
    async search(place: string | null, failed = false) {
      location = place;
      fail = failed;
      time += 60_000;
      service.invalidate("copilot");
      return (await service.report()).providers.find(({ key }) => key === "copilot:test");
    },
  };
}

test("failed discovery and moved sign-ins never reread a hidden account (#3388)", async () => {
  await fc.assert(fc.asyncProperty(fc.array(fc.boolean(), { minLength: 1, maxLength: 10 }), async (failures) => {
    const usage = source();
    const initial = await usage.search("first");
    expect(initial?.checked_at).toBeString();
    usage.service.skipAccounts(() => new Set(["copilot:test"]));
    for (const [index, failed] of failures.entries()) {
      if (failed) await usage.search(null, true);
      expect((await usage.search(`moved-${index}`))?.checked_at).toBe(initial?.checked_at);
    }
    expect(usage.seen).toEqual(["offline-first"]);
  }));
});

test("two completed misses drop a hidden account's reading without rereading it on rediscovery (#3423)", async () => {
  await fc.assert(fc.asyncProperty(fc.integer({ min: 0, max: 5 }), fc.integer({ min: 1, max: 99 }), async (misses, id) => {
    const usage = source();
    const initial = await usage.search("first");
    expect(initial?.checked_at).toBeString();
    usage.service.skipAccounts(() => new Set(["copilot:test"]));
    for (let index = 0; index < misses; index++) await usage.search(null);
    const found = await usage.search(`return-${id}`);
    expect(found?.checked_at).toBe(misses < 2 ? initial?.checked_at : null);
    expect(usage.seen).toEqual(["offline-first"]);
  }));
});
