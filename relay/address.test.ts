import { describe, expect, test } from "bun:test";
import { hostMatchesPublicOrigin, parsePublicOrigin, parseTrustedProxies, resolveClientAddress, sourceBucket, sourceTag } from "./address.ts";

describe("sourceBucket and sourceTag", () => {
  test("canonicalizes IPv4, unwraps IPv4-mapped IPv6, and buckets IPv6 by /64", () => {
    expect(sourceBucket("203.0.113.9")).toBe("203.0.113.9");
    expect(sourceBucket("::ffff:203.0.113.9")).toBe("203.0.113.9");
    expect(sourceBucket("[::ffff:203.0.113.9]")).toBe("203.0.113.9");
    expect(sourceBucket("2001:0db8:abcd:0012::1")).toBe("2001:db8:abcd:12::/64");
    expect(sourceBucket("2001:db8:abcd:12:ffff:eeee:dddd:cccc")).toBe("2001:db8:abcd:12::/64");
    expect(sourceBucket("[2001:db8:abcd:12::42%eth0]")).toBe("2001:db8:abcd:12::/64");
    expect(sourceBucket("::1")).toBe("0:0:0:0::/64");
    expect(sourceBucket("custom-test-key")).toBe("custom-test-key");
  });

  test("sourceTag hashes the bucket without exposing the raw IP", () => {
    const key = new Uint8Array(32).fill(7);
    const a = sourceTag("2001:db8:abcd:12::1", key);
    const b = sourceTag("2001:db8:abcd:12::9999", key);
    const c = sourceTag("2001:db8:abcd:13::1", key);
    expect(a).toMatch(/^[0-9a-f]{16}$/);
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });
});

describe("trusted proxy extraction", () => {
  const req = (headers: Record<string, string>) => new Request("http://relay.test/v1/ws", { headers });

  test("ignores forwarding headers when no trusted proxies are configured or peer is untrusted", () => {
    const trusted = parseTrustedProxies("127.0.0.1, ::1, 10.0.0.0/8");
    expect(resolveClientAddress("127.0.0.1", req({ "x-forwarded-for": "198.51.100.4" }), [])).toBe("127.0.0.1");
    expect(resolveClientAddress("203.0.113.5", req({ "x-forwarded-for": "198.51.100.4" }), trusted)).toBe("203.0.113.5");
  });

  test("walks X-Forwarded-For right-to-left skipping trusted hops and defeats client-prepended spoofing", () => {
    const trusted = parseTrustedProxies("127.0.0.1, 10.0.0.0/8, fc00::/7");
    // Client spoofed 1.2.3.4 on the left; real client 198.51.100.44 passed through internal proxy 10.0.0.5 -> 127.0.0.1.
    expect(resolveClientAddress("127.0.0.1", req({ "x-forwarded-for": "1.2.3.4, 198.51.100.44, 10.0.0.5" }), trusted)).toBe("198.51.100.44");
    // IPv6 client behind trusted proxy is bucketed to /64.
    expect(resolveClientAddress("::ffff:127.0.0.1", req({ "x-forwarded-for": "2001:db8:1:2::beef, fd00::1" }), trusted)).toBe("2001:db8:1:2::/64");
    // Falls back to X-Real-IP when X-Forwarded-For is absent.
    expect(resolveClientAddress("127.0.0.1", req({ "x-real-ip": "198.51.100.9" }), trusted)).toBe("198.51.100.9");
  });

  test("fails closed on malformed trusted proxy specifications", () => {
    for (const bad of ["not-an-ip", "127.0.0.1,", "10.0.0.1/33", "10.0.0.1/-1", "::1/129", "10.0.0.1/01"]) {
      expect(() => parseTrustedProxies(bad)).toThrow();
    }
  });
});

describe("public origin validation", () => {
  test("matches Host headers case-insensitively with default port stripping and rejects mismatches", () => {
    const origin = parsePublicOrigin("https://Relay-AP.Ovis.sh:443");
    expect(origin).toEqual({ origin: "https://relay-ap.ovis.sh", scheme: "https:", host: "relay-ap.ovis.sh" });
    expect(hostMatchesPublicOrigin("relay-ap.ovis.sh", origin)).toBe(true);
    expect(hostMatchesPublicOrigin("RELAY-AP.OVIS.SH:443", origin)).toBe(true);
    expect(hostMatchesPublicOrigin("relay.ovis.sh", origin)).toBe(false);
    expect(hostMatchesPublicOrigin("relay-ap.ovis.sh:8443", origin)).toBe(false);
    expect(hostMatchesPublicOrigin("user@relay-ap.ovis.sh", origin)).toBe(false);
    expect(hostMatchesPublicOrigin(null, origin)).toBe(false);
  });

  test("rejects non-bare or non-http(s) public origins", () => {
    for (const bad of ["wss://relay.ovis.sh", "https://relay.ovis.sh/v1", "https://relay.ovis.sh?a=1", "https://u:p@relay.ovis.sh", "not a url"]) {
      expect(() => parsePublicOrigin(bad)).toThrow();
    }
  });
});
