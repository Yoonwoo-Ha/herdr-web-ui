import { afterEach, describe, expect, it } from "bun:test";
import { createSocket } from "node:dgram";
import { bounded, deferred } from "../../../packages/protocol/time.test-helpers.ts";
import { decodeMdnsQuestions, DirectMdnsAdvertiser, encodeMdnsAnnouncement, instanceName, isMdnsLanIpv4, OVIS_MDNS_SERVICE } from "./mdns.ts";
import { decodeMdnsAnnouncements, discoverDirectMdns, encodeMdnsQuery, mdnsCarriersFor } from "./mdns.test-helpers.ts";

const SERVER_ID = "0123456789abcdef0123456789abcdef";
const OTHER_ID = "fedcba9876543210fedcba9876543210";

const cleanups: (() => void)[] = [];
afterEach(() => { for (const stop of cleanups.splice(0).reverse()) stop(); });

describe("LAN mDNS direct carrier discovery", () => {
  it("accepts only RFC 1918 LAN IPv4 addresses and excludes link-local metadata and Tailscale", () => {
    expect(isMdnsLanIpv4("10.0.0.7")).toBe(true);
    expect(isMdnsLanIpv4("172.16.0.1")).toBe(true);
    expect(isMdnsLanIpv4("172.31.255.254")).toBe(true);
    expect(isMdnsLanIpv4("192.168.1.42")).toBe(true);
    expect(isMdnsLanIpv4("169.254.169.254")).toBe(false); // cloud metadata
    expect(isMdnsLanIpv4("100.64.0.1")).toBe(false); // Tailscale
    expect(isMdnsLanIpv4("127.0.0.1")).toBe(false); // loopback
    expect(isMdnsLanIpv4("8.8.8.8")).toBe(false); // public
    expect(isMdnsLanIpv4("172.32.0.1")).toBe(false);
  });

  it("round-trips announcements and queries and filters out non-LAN addresses", () => {
    const packet = encodeMdnsAnnouncement(SERVER_ID, 7319, ["192.168.1.10", "169.254.169.254", "100.64.0.5", "10.0.0.7"]);
    expect(decodeMdnsQuestions(packet)).toEqual([]);
    expect(decodeMdnsAnnouncements(packet)).toEqual([{
      serverId: SERVER_ID, port: 7319, addresses: ["192.168.1.10", "10.0.0.7"], ttl: 120,
    }]);
    expect(mdnsCarriersFor(packet, SERVER_ID)).toEqual(["ws://192.168.1.10:7319", "ws://10.0.0.7:7319"]);
    expect(mdnsCarriersFor(packet, OTHER_ID)).toEqual([]);

    // RFC 6762 goodbye (TTL 0) yields no live announcements.
    const goodbye = encodeMdnsAnnouncement(SERVER_ID, 7319, ["192.168.1.10"], 0);
    expect(decodeMdnsAnnouncements(goodbye)).toEqual([]);

    const serviceQuery = encodeMdnsQuery();
    expect(decodeMdnsQuestions(serviceQuery).map((q) => q.name)).toEqual([OVIS_MDNS_SERVICE]);
    const instanceQuery = encodeMdnsQuery(SERVER_ID);
    expect(decodeMdnsQuestions(instanceQuery).map((q) => q.name)).toEqual([instanceName(SERVER_ID)]);
  });

  it("answers a live one-shot query over UDP loopback with the advertised LAN carriers", async () => {
    const advertiser = new DirectMdnsAdvertiser(SERVER_ID, 0, "127.0.0.1");
    cleanups.push(() => advertiser.stop());
    advertiser.update(7319, ["192.168.1.25", "10.0.0.9", "169.254.169.254"]);
    // Wait briefly for UDP bind on ephemeral port.
    let port: number | null = null;
    for (let i = 0; i < 50 && port === null; i++) {
      port = advertiser.boundPort;
      if (port === null) await new Promise((r) => setTimeout(r, 10));
    }
    expect(port).not.toBeNull();

    const found = await discoverDirectMdns(SERVER_ID, { port: port!, multicastAddr: "127.0.0.1", timeoutMs: 500 });
    expect(found).toEqual(["ws://192.168.1.25:7319", "ws://10.0.0.9:7319"]);

    const missed = await discoverDirectMdns(OTHER_ID, { port: port!, multicastAddr: "127.0.0.1", timeoutMs: 100 });
    expect(missed).toEqual([]);
  });

  it("binds again after its port was taken, and then answers queries", async () => {
    // a socket without SO_REUSEADDR holds the port, so the advertiser's bind fails
    const holder = createSocket({ type: "udp4" });
    const held = deferred<void>();
    holder.bind(0, "127.0.0.1", () => held.resolve());
    await bounded(held.promise);
    const port = holder.address().port;
    const retry = deferred<() => void>();
    const advertiser = new DirectMdnsAdvertiser(SERVER_ID, port, "127.0.0.1", (again) => retry.resolve(again));
    cleanups.push(() => advertiser.stop());
    advertiser.update(7319, ["192.168.1.25"]);
    const again = await bounded(retry.promise, 2_000);
    expect(advertiser.boundPort).toBeNull();

    const released = deferred<void>();
    holder.close(() => released.resolve());
    await bounded(released.promise);
    again();
    expect(await discoverDirectMdns(SERVER_ID, { port, multicastAddr: "127.0.0.1", timeoutMs: 500 })).toEqual(["ws://192.168.1.25:7319"]);
  });
});
