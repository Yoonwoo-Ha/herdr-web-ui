import { afterEach, describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PeerUsageSyncRequest, PeerUsageSyncResponse, ProviderUsage, UsageReport, UsageWindow } from "../../../../packages/protocol/protocol.ts";
import { isPeerDiscoverableUsageKey, isSharedUsageKey } from "../../../../packages/protocol/usage.ts";
import { WINDOW_SECRET_HEADER } from "../../../../packages/protocol/machines.ts";
import { createListedPc } from "../../account/listed-pc.test-helpers.ts";
import { handleRequest, type ServerContext } from "../../routes/dispatch.ts";
import { createServer } from "../../index.ts";
import { legacyGrokPlaceKey, UsageService, USAGE_PROVIDERS } from "./usage.ts";
import type { UsageContext, UsageProvider } from "./usage-read.ts";
import { PeerUsageSync } from "./usage-peer.ts";
import {
  MAX_PEER_ACCOUNTS,
  PEER_FAIL_BACKOFF_MS,
  PEER_POLL_MS,
  PEER_TIMEOUT_RETRY_MS,
  PEER_WARMING_RETRY_MS,
  usageAccountHash,
  type PeerSyncReportResult,
  type UsagePeer,
} from "./usage-peer-records.ts";

const START = Date.parse("2026-10-01T12:00:00.000Z");
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const win = (used_percent: number, kind: UsageWindow["kind"] = "session", scope: string | null = null, resetsAt: number | null = START + 3 * HOUR, checkedAt?: number): UsageWindow => ({
  kind,
  scope,
  used_percent,
  resets_at: resetsAt === null ? null : new Date(resetsAt).toISOString(),
  starts_at: null,
  ...(checkedAt !== undefined ? { checked_at: new Date(checkedAt).toISOString() } : {}),
});

const account = (overrides: Partial<ProviderUsage> = {}): ProviderUsage => ({
  id: "claude",
  key: "claude:acct-1",
  account: "me@example.com",
  plan: "max",
  windows: [win(20)],
  problem: null,
  checked_at: new Date(START - 20 * MINUTE).toISOString(),
  ...overrides,
});

interface DirectTarget {
  sync: PeerUsageSync | (() => PeerUsageSync);
  senderId: string;
  isEnabled: () => boolean;
  report: () => UsageReport | PeerSyncReportResult | Promise<UsageReport | PeerSyncReportResult>;
  cached?: () => UsageReport | PeerSyncReportResult;
  onRequest?: (req: PeerUsageSyncRequest, raw: string) => void;
  onResponse?: (res: PeerUsageSyncResponse, raw: string) => void;
}

function directFetch(targets: Record<string, DirectTarget>) {
  return async (url: string, init: RequestInit): Promise<Response> => {
    const matched = Object.entries(targets).find(([base]) => url.startsWith(base));
    if (!matched) return new Response(null, { status: 404 });
    const [, target] = matched;
    const rawBody = String(init.body ?? "");
    target.onRequest?.(JSON.parse(rawBody) as PeerUsageSyncRequest, rawBody);
    const sync = typeof target.sync === "function" ? target.sync() : target.sync;
    const response = await sync.handleSync(
      new Request(url, { method: init.method ?? "POST", headers: init.headers ?? {}, body: rawBody }),
      {
        senderId: target.senderId,
        isEnabled: target.isEnabled,
        report: async () => await target.report(),
        cachedReport: () => target.cached?.() ?? { providers: [] },
      },
    );
    const text = await response.clone().text();
    if (response.ok) target.onResponse?.(JSON.parse(text) as PeerUsageSyncResponse, text);
    return response;
  };
}

describe("PeerUsageSync", () => {
  it("exchanges opaque hashed intersection readings only, with zero emails, labels, hub accounts, or removed rows on the wire", async () => {
    let now = START;
    const wireRequests: string[] = [];
    const wireResponses: string[] = [];
    const peerSkew = 2 * HOUR;
    const peer: UsagePeer = { id: "peer-desk", name: "Desk", endpoint: { url: "http://127.0.0.1:41001", token: "bridge-desk" }, windowOnly: false };

    const deskSync = new PeerUsageSync({ peers: () => [], localName: () => "Desk", bootId: "desk-boot-1", now: () => now + peerSkew });
    const deskReport = (): UsageReport => ({
      server_time: new Date(now + peerSkew).toISOString(),
      providers: [
        account({
          account: "desk-private-email@example.com",
          plan: "max",
          windows: [win(78)],
          credits: { kind: "spend", currency: "USD", used: 12.5, limit: 50, used_percent: 25 },
          checked_at: new Date(now + peerSkew - 2 * MINUTE).toISOString(),
        }),
        account({ id: "codex", key: "codex:unrelated@secret.test", account: "unrelated@secret.test", windows: [win(90)], checked_at: new Date(now + peerSkew - MINUTE).toISOString() }),
        account({ key: "claude:cliproxy:desk-hub", account: "hub-secret@example.com", windows: [win(95)], checked_at: new Date(now + peerSkew - MINUTE).toISOString() }),
      ],
      removed: [account({ key: "claude:removed-acct", account: "removed-secret@example.com", windows: [win(50)] })],
    });

    const laptopSync = new PeerUsageSync({
      peers: () => [peer],
      knownPeerIds: () => new Set([peer.id]),
      localName: () => "Laptop",
      bootId: "laptop-boot-1",
      now: () => now,
      fetch: directFetch({
        [peer.endpoint.url]: {
          sync: deskSync,
          senderId: "bridge",
          isEnabled: () => true,
          report: deskReport,
          onRequest: (_req, raw) => { wireRequests.push(raw); },
          onResponse: (_res, raw) => { wireResponses.push(raw); },
        },
      }),
    });

    const local: UsageReport = {
      server_time: new Date(now).toISOString(),
      providers: [
        account({ key: "claude:acct-1", account: "laptop-email@example.com", problem: "expired", windows: [win(15)], checked_at: new Date(now - 30 * MINUTE).toISOString() }),
        account({ key: "claude@0123456789ab", windows: [win(11)], checked_at: new Date(now - 30 * MINUTE).toISOString() }),
        account({ key: "claude:cliproxy:hub-1", windows: [win(12)], checked_at: new Date(now - 30 * MINUTE).toISOString() }),
        account({ id: "grok", key: "grok@abcdef012345", windows: [win(13)], checked_at: new Date(now - 30 * MINUTE).toISOString() }),
      ],
    };

    const merged = await laptopSync.merge(local);
    // Desk is newer, so Phase 1 pulls Desk's reading and Phase 2 is skipped (1 POST total)
    expect(wireRequests).toHaveLength(1);
    expect(wireResponses).toHaveLength(1);
    expect((JSON.parse(wireRequests[0]!) as PeerUsageSyncRequest).accounts.every((a) => a.reading === undefined)).toBe(true);

    const allWire = `${wireRequests[0]} ${wireResponses[0]}`;
    expect(allWire).not.toContain("laptop-email@example.com");
    expect(allWire).not.toContain("desk-private-email@example.com");
    expect(allWire).not.toContain("unrelated@secret.test");
    expect(allWire).not.toContain("hub-secret@example.com");
    expect(allWire).not.toContain("removed-secret@example.com");
    expect(allWire).not.toContain("claude:acct-1");
    expect(allWire).not.toContain("cliproxy");
    expect(allWire).toContain(usageAccountHash("claude:acct-1"));

    expect(merged.providers).toHaveLength(4);
    expect(merged.providers[0]).toMatchObject({
      key: "claude:acct-1",
      account: "laptop-email@example.com",
      problem: "expired",
      windows: [{ used_percent: 78 }],
      credits: { kind: "spend", used: 12.5 },
      read_on: "Desk",
      checked_at: new Date(now - 2 * MINUTE).toISOString(),
    });
    for (const index of [1, 2, 3]) {
      expect(merged.providers[index]!.read_on).toBeUndefined();
    }
    expect(isSharedUsageKey({ id: "grok", key: "grok@abcdef012345" })).toBe(false);
  });

  it("never discloses readings for disjoint accounts on the first POST and ignores unoffered response readings", async () => {
    let now = START;
    const sentRequests: PeerUsageSyncRequest[] = [];
    const peer: UsagePeer = { id: "peer-empty", name: "Empty PC", endpoint: { url: "http://127.0.0.1:41002", token: "tok" }, windowOnly: false };
    const receiver = new PeerUsageSync({ peers: () => [], localName: () => "Empty PC", bootId: "empty-boot-1", now: () => now });

    const sender = new PeerUsageSync({
      peers: () => [peer],
      knownPeerIds: () => new Set([peer.id]),
      localName: () => "Sender PC",
      bootId: "sender-boot-1",
      now: () => now,
      fetch: directFetch({
        [peer.endpoint.url]: {
          sync: receiver,
          senderId: "bridge",
          isEnabled: () => true,
          report: () => ({ server_time: new Date(now).toISOString(), providers: [] }),
          onRequest: (req) => { sentRequests.push(req); },
        },
      }),
    });

    const local: UsageReport = {
      server_time: new Date(now).toISOString(),
      providers: [
        account({ id: "claude", key: "claude:acct-a", windows: [win(61)], credits: { kind: "spend", currency: "USD", used: 42, limit: 100, used_percent: 42 }, checked_at: new Date(now - MINUTE).toISOString() }),
        account({ id: "codex", key: "codex:user-1__acct-b", windows: [win(83)], checked_at: new Date(now - MINUTE).toISOString() }),
        // Workspace-only Codex key without person+workspace (`__`) must stay local
        account({ id: "codex", key: "codex:ws-only", windows: [win(99)], checked_at: new Date(now - MINUTE).toISOString() }),
      ],
    };

    await sender.merge(local);
    expect(sentRequests).toHaveLength(1);
    expect(sentRequests[0]).toEqual({
      pc: "Sender PC",
      boot_id: "sender-boot-1",
      accounts: [
        { id: "claude", key_hash: usageAccountHash("claude:acct-a") },
        { id: "codex", key_hash: usageAccountHash("codex:user-1__acct-b") },
      ],
    });
    expect(isSharedUsageKey({ id: "codex", key: "codex:ws-only" })).toBe(false);
    expect(isSharedUsageKey({ id: "codex", key: "codex:user-1__acct-b" })).toBe(true);

    // Rogue peer returning a reading for a mismatched provider or unoffered hash is ignored
    const rogueSender = new PeerUsageSync({
      peers: () => [peer],
      knownPeerIds: () => new Set([peer.id]),
      localName: () => "Sender PC",
      bootId: "sender-boot-2",
      now: () => now,
      fetch: async () => Response.json({
        boot_id: "rogue-boot-1",
        enabled: true,
        matched: [usageAccountHash("claude:acct-a")],
        accepted: [],
        readings: [
          { id: "codex", key_hash: usageAccountHash("claude:acct-a"), reading: { obs_id: "obs-mismatch-id", origin_pc: "Rogue", age_ms: 1_000, plan: "max", windows: [win(99)] } },
          { id: "claude", key_hash: usageAccountHash("claude:unoffered"), reading: { obs_id: "obs-unoffered", origin_pc: "Rogue", age_ms: 1_000, plan: "max", windows: [win(99)] } },
        ],
      } satisfies PeerUsageSyncResponse),
    });
    const merged = await rogueSender.merge(local);
    expect(merged.providers[0]?.windows[0]?.used_percent).toBe(61);
    expect(merged.providers[0]?.read_on).toBeUndefined();
  });

  it("delivers observations once a receiver acquires an account later without restarting (per-key receipts)", async () => {
    let now = START;
    let receiverHasAccount = false;
    const peer: UsagePeer = { id: "peer-late", name: "Receiver", endpoint: { url: "http://127.0.0.1:41003", token: "tok" }, windowOnly: false };
    const receiver = new PeerUsageSync({ peers: () => [], localName: () => "Receiver", bootId: "late-boot-1", now: () => now });
    const receiverReport = (): UsageReport => ({
      server_time: new Date(now).toISOString(),
      providers: receiverHasAccount ? [account({ windows: [win(5)], checked_at: new Date(START - 30 * MINUTE).toISOString() })] : [],
    });

    const sender = new PeerUsageSync({
      peers: () => [peer],
      knownPeerIds: () => new Set([peer.id]),
      localName: () => "Sender",
      bootId: "sender-late-1",
      now: () => now,
      fetch: directFetch({
        [peer.endpoint.url]: { sync: receiver, senderId: "bridge", isEnabled: () => true, report: receiverReport },
      }),
    });

    const senderReport = (): UsageReport => ({
      server_time: new Date(now).toISOString(),
      providers: [account({ windows: [win(60)], checked_at: new Date(START - MINUTE).toISOString() })],
    });

    // Poll 1: receiver does not have the account yet -> must NOT mark it acknowledged
    await sender.merge(senderReport());

    // Receiver signs into the account later with the exact same boot_id
    receiverHasAccount = true;
    now += PEER_POLL_MS;
    await sender.merge(senderReport());

    // Receiver immediately shows Sender's 60% instead of being stuck on 5%
    const seenOnReceiver = await receiver.merge(receiverReport());
    expect(seenOnReceiver.providers[0]).toMatchObject({ windows: [{ used_percent: 60 }], read_on: "Sender" });
  });

  it("reattaches an unchanged remote reading with its original timestamp after disabling and re-enabling a peer", async () => {
    let now = START;
    let peerEnabled = true;
    const peer: UsagePeer = { id: "peer-toggle", name: "Remote PC", endpoint: { url: "http://127.0.0.1:41004", token: "tok" }, windowOnly: false };
    const remote = new PeerUsageSync({ peers: () => [], localName: () => "Remote PC", bootId: "toggle-boot-1", now: () => now });
    const remoteReport = (): UsageReport => ({
      server_time: new Date(now).toISOString(),
      providers: [account({ windows: [win(70)], checked_at: new Date(START - 2 * MINUTE).toISOString() })],
    });
    const localReport = (): UsageReport => ({
      server_time: new Date(now).toISOString(),
      providers: [account({ windows: [win(5)], checked_at: new Date(START - 30 * MINUTE).toISOString() })],
    });

    const host = new PeerUsageSync({
      peers: () => [peer],
      knownPeerIds: () => new Set([peer.id]),
      localName: () => "Host PC",
      bootId: "host-toggle-1",
      now: () => now,
      fetch: directFetch({
        [peer.endpoint.url]: { sync: remote, senderId: "bridge", isEnabled: () => peerEnabled, report: remoteReport },
      }),
    });

    // 1. Enabled -> shows 70%
    const first = await host.merge(localReport());
    expect(first.providers[0]).toMatchObject({ windows: [{ used_percent: 70 }], read_on: "Remote PC" });
    const originalCheckedAt = first.providers[0]!.checked_at;

    // 2. Disabled -> clears remote reading, falls back to local 5%
    peerEnabled = false;
    now += PEER_POLL_MS;
    const off = await host.merge(localReport());
    expect(off.providers[0]?.windows[0]?.used_percent).toBe(5);
    expect(off.providers[0]?.read_on).toBeUndefined();

    // 3. Re-enabled with the exact same unchanged remote reading -> recovers 70% at its exact original timestamp
    peerEnabled = true;
    now += PEER_FAIL_BACKOFF_MS;
    const back = await host.merge(localReport());
    expect(back.providers[0]).toMatchObject({ windows: [{ used_percent: 70 }], read_on: "Remote PC", checked_at: originalCheckedAt });
  });

  it("shares readings between two distinct one-way bridge clients through a central PC without echoing back", async () => {
    let now = START;
    const central = new PeerUsageSync({ peers: () => [], localName: () => "Central", bootId: "central-boot-1", now: () => now });
    const centralReport = (): UsageReport => ({
      server_time: new Date(now).toISOString(),
      providers: [account({ windows: [win(70)], checked_at: new Date(START - 10 * MINUTE).toISOString() })],
    });
    const centralPeer: UsagePeer = { id: "peer-central", name: "Central", endpoint: { url: "http://127.0.0.1:41006", token: "tok" }, windowOnly: false };
    const client1Responses: PeerUsageSyncResponse[] = [];

    const client1 = new PeerUsageSync({
      peers: () => [centralPeer],
      knownPeerIds: () => new Set([centralPeer.id]),
      localName: () => "Bridge Client 1",
      bootId: "bridge-c1-boot",
      now: () => now,
      fetch: directFetch({
        [centralPeer.endpoint.url]: {
          sync: central,
          senderId: "bridge",
          isEnabled: () => true,
          report: centralReport,
          onResponse: (res) => { client1Responses.push(res); },
        },
      }),
    });
    const client2 = new PeerUsageSync({
      peers: () => [centralPeer],
      knownPeerIds: () => new Set([centralPeer.id]),
      localName: () => "Bridge Client 2",
      bootId: "bridge-c2-boot",
      now: () => now,
      fetch: directFetch({
        [centralPeer.endpoint.url]: { sync: central, senderId: "bridge", isEnabled: () => true, report: centralReport },
      }),
    });

    const report1 = (): UsageReport => ({
      server_time: new Date(now).toISOString(),
      providers: [account({ windows: [win(95)], checked_at: new Date(START - MINUTE).toISOString() })],
    });
    const report2 = (): UsageReport => ({
      server_time: new Date(now).toISOString(),
      providers: [account({ windows: [win(12)], checked_at: new Date(START - 30 * MINUTE).toISOString() })],
    });

    // Client 1 pushes 95% to Central (both share senderId: "bridge")
    await client1.merge(report1());
    // Client 2 polls Central -> receives Client 1's 95% (NOT Central's older 70%)
    const seenOnClient2 = await client2.merge(report2());
    expect(seenOnClient2.providers[0]).toMatchObject({ windows: [{ used_percent: 95 }], read_on: "Bridge Client 1" });

    // Next poll from Client 1 sends have_obs_id and receives zero echoed readings
    client1Responses.length = 0;
    now += PEER_POLL_MS;
    await client1.merge(report1());
    expect(client1Responses).toHaveLength(1);
    expect(client1Responses[0]!.readings).toEqual([]);
  });

  it.each([
    { elapsed: 2 * PEER_POLL_MS - 1, route: "pull", expected: 90 },
    { elapsed: 2 * PEER_POLL_MS, route: "pull", expected: 10 },
    { elapsed: 2 * PEER_POLL_MS, route: "extra hop", expected: 10 },
    { elapsed: 2 * PEER_POLL_MS, route: "push", expected: 10 },
  ])("relays one-way usage only within two polls of the sender's last confirmation ($elapsed ms, $route → $expected%)", async ({ elapsed, route, expected }) => {
    let now = START;
    const report = (percent: number, at: number): UsageReport => ({
      providers: [account({ windows: [win(percent)], checked_at: new Date(at).toISOString() })],
    });
    const thirdReport = () => report(5, START - 2 * HOUR);
    const destination = new PeerUsageSync({ peers: () => [], localName: () => "Destination", now: () => now });
    const downstream: UsagePeer = { id: "dest", name: "Destination", endpoint: { url: "https://dest.test", token: "tok" }, windowOnly: false };
    const hub = new PeerUsageSync({
      peers: () => route === "push" ? [downstream] : [], localName: () => "Hub", now: () => now,
      fetch: directFetch({ [downstream.endpoint.url]: { sync: destination, senderId: "bridge", isEnabled: () => true, report: thirdReport } }),
    });
    const central: UsagePeer = { id: "hub", name: "Hub", endpoint: { url: "https://hub.test", token: "tok" }, windowOnly: false };
    const ownReport = () => report(10, START - HOUR);
    const connect = (name: string, target = hub) => new PeerUsageSync({
      peers: () => [central], localName: () => name, now: () => now,
      fetch: directFetch({ [central.endpoint.url]: { sync: target, senderId: "bridge", isEnabled: () => true, report: ownReport } }),
    });
    const source = connect("Source");
    const native = report(90, START - 10 * MINUTE);
    await source.merge(native);
    now += PEER_POLL_MS;
    await source.merge(native); // Same observation, confirmed via discovery, then the sender goes silent.
    let serving = hub;
    now += elapsed - 1;
    if (route === "extra hop") {
      serving = connect("Next relay");
      expect((await serving.merge(ownReport())).providers[0]?.windows[0]?.used_percent).toBe(90);
    }
    now++;
    if (route === "push") await hub.merge(ownReport());
    const third = await (route === "push" ? destination : connect("Third", serving)).merge(thirdReport());
    expect(third.providers[0]?.windows[0]?.used_percent).toBe(expected);
  });

  it("keeps mixed-age batches syncing cleanly when one local account is older than 7 days", async () => {
    let now = START;
    const statuses: number[] = [];
    const peer: UsagePeer = { id: "peer-mix", name: "Peer Mix", endpoint: { url: "http://127.0.0.1:41007", token: "tok" }, windowOnly: false };
    const receiver = new PeerUsageSync({ peers: () => [], localName: () => "Peer Mix", bootId: "mix-boot-1", now: () => now });
    const receiverReport = (): UsageReport => ({
      server_time: new Date(now).toISOString(),
      providers: [
        account({ id: "claude", key: "claude:old-acct", windows: [win(44)], checked_at: new Date(now - 2 * MINUTE).toISOString() }),
        account({ id: "codex", key: "codex:user-1__fresh-acct", windows: [win(10)], checked_at: new Date(now - 30 * MINUTE).toISOString() }),
      ],
    });
    const baseFetch = directFetch({
      [peer.endpoint.url]: { sync: receiver, senderId: "bridge", isEnabled: () => true, report: receiverReport },
    });
    const sender = new PeerUsageSync({
      peers: () => [peer],
      knownPeerIds: () => new Set([peer.id]),
      localName: () => "Sender Mix",
      bootId: "sender-mix-1",
      now: () => now,
      fetch: async (url, init) => {
        const res = await baseFetch(url, init);
        statuses.push(res.status);
        return res;
      },
    });

    const local: UsageReport = {
      server_time: new Date(now).toISOString(),
      providers: [
        // 8 days old (> MAX_PEER_AGE_MS): omitted from outbound reading, yet still requests fresher peer reading
        account({ id: "claude", key: "claude:old-acct", windows: [win(5)], checked_at: new Date(now - 8 * DAY).toISOString() }),
        // fresh account in the same batch: must still sync cleanly with 200 OK
        account({ id: "codex", key: "codex:user-1__fresh-acct", windows: [win(77)], checked_at: new Date(now - MINUTE).toISOString() }),
      ],
    };

    const merged = await sender.merge(local);
    expect(statuses.every((code) => code === 200)).toBe(true);
    expect(merged.providers[0]).toMatchObject({ key: "claude:old-acct", windows: [{ used_percent: 44 }], read_on: "Peer Mix" });
    expect((await receiver.merge(receiverReport())).providers[1]).toMatchObject({ key: "codex:user-1__fresh-acct", windows: [{ used_percent: 77 }], read_on: "Sender Mix" });
  });

  it("purges a disabled mutual peer's previously pushed readings while preserving other bridge clients", async () => {
    let now = START;
    let enabledB = true;
    const peerA: UsagePeer = { id: "peer-a", name: "PC A", endpoint: { url: "http://127.0.0.1:41071", token: "tok" }, windowOnly: false };
    const peerB: UsagePeer = { id: "peer-b", name: "PC B", endpoint: { url: "http://127.0.0.1:41072", token: "tok" }, windowOnly: false };
    let syncA!: PeerUsageSync;
    let syncB!: PeerUsageSync;
    let syncC!: PeerUsageSync;

    const reportA = (): UsageReport => ({ server_time: new Date(now).toISOString(), providers: [account({ windows: [win(12)], checked_at: new Date(START - 30 * MINUTE).toISOString() })] });
    const reportB = (): UsageReport => ({ server_time: new Date(now).toISOString(), providers: [account({ windows: [win(90)], checked_at: new Date(START - MINUTE).toISOString() })] });
    const reportC = (): UsageReport => ({ server_time: new Date(now).toISOString(), providers: [account({ windows: [win(55)], checked_at: new Date(START - 5 * MINUTE).toISOString() })] });

    syncA = new PeerUsageSync({
      peers: () => [peerB],
      knownPeerIds: () => new Set([peerB.id]),
      localName: () => "PC A",
      bootId: "mutual-boot-a",
      now: () => now,
      fetch: directFetch({ [peerB.endpoint.url]: { sync: () => syncB, senderId: "bridge", isEnabled: () => enabledB, report: reportB } }),
    });
    syncB = new PeerUsageSync({
      peers: () => [peerA],
      knownPeerIds: () => new Set([peerA.id]),
      localName: () => "PC B",
      bootId: "mutual-boot-b",
      now: () => now,
      fetch: directFetch({ [peerA.endpoint.url]: { sync: () => syncA, senderId: "bridge", isEnabled: () => true, report: reportA } }),
    });
    syncC = new PeerUsageSync({
      peers: () => [peerA],
      knownPeerIds: () => new Set([peerA.id]),
      localName: () => "PC C",
      bootId: "mutual-boot-c",
      now: () => now,
      fetch: directFetch({ [peerA.endpoint.url]: { sync: () => syncA, senderId: "bridge", isEnabled: () => true, report: reportA } }),
    });

    // C (55%) then B (90%) both push to A over the shared "bridge" senderId
    await syncC.merge(reportC());
    await syncB.merge(reportB());
    expect((await syncA.merge(reportA())).providers[0]).toMatchObject({ windows: [{ used_percent: 90 }], read_on: "PC B" });

    // B disables Plan limits -> A polls B, receives enabled=false, and purges B's pushed 90% from BOTH peers and received,
    // leaving C's 55% intact (and never forwarding B's 90% to anyone)
    enabledB = false;
    now += PEER_POLL_MS;
    const afterOptOut = await syncA.merge(reportA());
    expect(afterOptOut.providers[0]).toMatchObject({ windows: [{ used_percent: 55 }], read_on: "PC C" });
  });

  it("aborts disclosure if Plan limits is disabled or an account is removed during an in-flight inbound or outbound exchange", async () => {
    let now = START;
    // 1. Inbound opt-out while report() is awaiting
    let inboundEnabled = true;
    const inboundSync = new PeerUsageSync({ peers: () => [], localName: () => "Inbound", bootId: "race-in-1", now: () => now });
    const pending = Promise.withResolvers<UsageReport>();
    const resPromise = inboundSync.handleSync(
      new Request("http://127.0.0.1/api/usage/peer", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ pc: "Peer", boot_id: "peer-race-1", accounts: [{ id: "claude", key_hash: usageAccountHash("claude:acct-1") }] }),
      }),
      {
        senderId: "bridge",
        canPublish: true,
        isEnabled: () => inboundEnabled,
        report: () => pending.promise,
        cachedReport: () => ({ providers: [] }),
      },
    );
    inboundEnabled = false;
    pending.resolve({ providers: [account({ windows: [win(88)] })] });
    const res = await resPromise;
    expect(await res.json()).toEqual({ boot_id: "race-in-1", enabled: false, matched: [], accepted: [], readings: [] });

    // 2. Outbound opt-out or account removal between Phase 1 and Phase 2
    let outboundEnabled = true;
    let excluded: ReadonlySet<string> | null = new Set();
    const sentRequests: PeerUsageSyncRequest[] = [];
    const peer: UsagePeer = { id: "peer-r", name: "Receiver", endpoint: { url: "http://127.0.0.1:41075", token: "tok" }, windowOnly: false };
    const receiver = new PeerUsageSync({ peers: () => [], localName: () => "Receiver", bootId: "race-recv-1", now: () => now });
    const baseFetch = directFetch({
      [peer.endpoint.url]: {
        sync: receiver,
        senderId: "bridge",
        isEnabled: () => true,
        report: () => ({ providers: [account({ windows: [win(5)], checked_at: new Date(now - 30 * MINUTE).toISOString() })] }),
        onRequest: (req) => {
          sentRequests.push(req);
          // Flip opt-out right as Phase 1 runs
          outboundEnabled = false;
        },
      },
    });
    const sender = new PeerUsageSync({
      peers: () => [peer],
      knownPeerIds: () => new Set([peer.id]),
      localName: () => "Sender",
      bootId: "race-send-1",
      now: () => now,
      fetch: baseFetch,
    });
    await sender.merge({ providers: [account({ windows: [win(75)], checked_at: new Date(now - MINUTE).toISOString() })] }, {
      isEnabled: () => outboundEnabled,
      excludedKeys: () => excluded,
    });
    // Phase 1 ran (hashes only), Phase 2 was aborted because outboundEnabled flipped false
    expect(sentRequests).toHaveLength(1);
    expect(sentRequests[0]!.accounts[0]?.reading).toBeUndefined();

    // 3. Account removed between Phase 1 and Phase 2
    sentRequests.length = 0;
    outboundEnabled = true;
    const sender2 = new PeerUsageSync({
      peers: () => [peer],
      knownPeerIds: () => new Set([peer.id]),
      localName: () => "Sender",
      bootId: "race-send-2",
      now: () => now,
      fetch: directFetch({
        [peer.endpoint.url]: {
          sync: receiver,
          senderId: "bridge",
          isEnabled: () => true,
          report: () => ({ providers: [account({ windows: [win(5)], checked_at: new Date(now - 30 * MINUTE).toISOString() })] }),
          onRequest: (req) => {
            sentRequests.push(req);
            excluded = new Set(["claude:acct-1"]);
          },
        },
      }),
    });
    await sender2.merge({ providers: [account({ windows: [win(75)], checked_at: new Date(now - MINUTE).toISOString() })] }, {
      isEnabled: () => outboundEnabled,
      excludedKeys: () => excluded,
    });
    expect(sentRequests).toHaveLength(1);
    expect(sentRequests[0]!.accounts[0]?.reading).toBeUndefined();
  });

  it("merges partial peer reports per window without regressing a fresher local window", async () => {
    const t2358 = Date.parse("2026-10-01T23:58:00.000Z");
    const t2359 = Date.parse("2026-10-01T23:59:00.000Z");
    const t0000 = Date.parse("2026-10-02T00:00:00.000Z");
    const peer: UsagePeer = { id: "peer-part", name: "Peer", endpoint: { url: "http://127.0.0.1:41076", token: "tok" }, windowOnly: false };
    const peerSync = new PeerUsageSync({ peers: () => [], localName: () => "Peer", bootId: "part-boot-1", now: () => t0000 });
    const hostSync = new PeerUsageSync({
      peers: () => [peer],
      knownPeerIds: () => new Set([peer.id]),
      localName: () => "Host",
      bootId: "part-host-1",
      now: () => t0000,
      fetch: directFetch({
        [peer.endpoint.url]: {
          sync: peerSync,
          senderId: "bridge",
          isEnabled: () => true,
          report: () => ({
            server_time: new Date(t0000).toISOString(),
            providers: [account({
              windows: [win(25, "session", null, t0000 + HOUR, t2358), win(80, "week", null, t0000 + 48 * HOUR)],
              checked_at: new Date(t0000).toISOString(),
            })],
          }),
        },
      }),
    });

    const local: UsageReport = {
      server_time: new Date(t0000).toISOString(),
      providers: [account({
        windows: [win(60, "session", null, t0000 + HOUR)],
        checked_at: new Date(t2359).toISOString(),
      })],
    };
    const merged = await hostSync.merge(local);
    expect(merged.providers[0]!.windows.map((w) => [w.kind, w.used_percent, w.checked_at])).toEqual([
      ["session", 60, new Date(t2359).toISOString()],
      ["week", 80, undefined],
    ]);
    expect(merged.providers[0]!.read_on).toBe("Peer");
    expect(merged.providers[0]!.checked_at).toBe(new Date(t0000).toISOString());
  });

  it("re-delivers an accepted observation on the same boot after the receiver evicts it from its bounded cache", async () => {
    let now = START;
    const peer: UsagePeer = { id: "peer-evict", name: "Receiver", endpoint: { url: "http://127.0.0.1:41077", token: "tok" }, windowOnly: false };
    const receiver = new PeerUsageSync({ peers: () => [], localName: () => "Receiver", bootId: "evict-boot-1", now: () => now });
    const receiverAccounts = (): UsageReport => ({
      server_time: new Date(now).toISOString(),
      providers: [
        account({ key: "claude:target", windows: [], problem: "expired", checked_at: null }),
        ...Array.from({ length: 55 }, (_, i) => account({ key: `claude:filler-${i}`, windows: [], problem: "expired", checked_at: null })),
      ],
    });
    const sender = new PeerUsageSync({
      peers: () => [peer],
      knownPeerIds: () => new Set([peer.id]),
      localName: () => "Sender",
      bootId: "evict-send-1",
      now: () => now,
      fetch: directFetch({ [peer.endpoint.url]: { sync: receiver, senderId: "bridge", isEnabled: () => true, report: receiverAccounts } }),
    });
    const senderReport = (): UsageReport => ({
      server_time: new Date(now).toISOString(),
      providers: [account({ key: "claude:target", windows: [win(70)], checked_at: new Date(START - 10_000).toISOString() })],
    });

    // 1. Sender delivers 70% to Receiver (recorded in acked for evict-boot-1)
    await sender.merge(senderReport());
    expect((await receiver.merge(receiverAccounts())).providers[0]).toMatchObject({ key: "claude:target", windows: [{ used_percent: 70 }] });

    // 2. 55 newer accounts arrive on Receiver, evicting claude:target from Receiver's 50-key cache (same boot_id)
    for (let batch = 0; batch < 2; batch++) {
      const start = batch * 30;
      const chunk = Array.from({ length: Math.min(30, 55 - start) }, (_, offset) => {
        const idx = start + offset;
        return {
          id: "claude" as const,
          key_hash: usageAccountHash(`claude:filler-${idx}`),
          reading: { obs_id: `obs-filler-${String(idx).padStart(4, "0")}`, origin_pc: "Other", age_ms: 1_000, plan: "max", windows: [win(10)] },
        };
      });
      now += 1_000;
      await receiver.handleSync(
        new Request("http://127.0.0.1/api/usage/peer", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ pc: "Other", boot_id: "other-boot-1", accounts: chunk }) }),
        { senderId: "bridge", canPublish: true, isEnabled: () => true, report: async () => receiverAccounts(), cachedReport: receiverAccounts },
      );
    }
    expect((await receiver.merge(receiverAccounts())).providers[0]!.windows).toEqual([]);

    // 3. Next due poll from Sender detects via discovery that Receiver no longer holds obs_id and re-delivers 70%
    now += PEER_POLL_MS;
    await sender.merge(senderReport());
    expect((await receiver.merge(receiverAccounts())).providers[0]).toMatchObject({ key: "claude:target", windows: [{ used_percent: 70 }], read_on: "Sender" });
  });

  it("rotates discovery across all accounts beyond the 32-account per-request cap", async () => {
    let now = START;
    const total = MAX_PEER_ACCOUNTS + 1;
    const lastKey = `claude:acct-${total - 1}`;
    const peer: UsagePeer = { id: "peer-rot", name: "Receiver", endpoint: { url: "http://127.0.0.1:41078", token: "tok" }, windowOnly: false };
    const receiver = new PeerUsageSync({ peers: () => [], localName: () => "Receiver", bootId: "rot-boot-1", now: () => now });
    const sender = new PeerUsageSync({
      peers: () => [peer],
      knownPeerIds: () => new Set([peer.id]),
      localName: () => "Sender",
      bootId: "rot-send-1",
      now: () => now,
      fetch: directFetch({
        [peer.endpoint.url]: {
          sync: receiver,
          senderId: "bridge",
          isEnabled: () => true,
          report: () => ({ providers: [account({ key: lastKey, windows: [win(89)], checked_at: new Date(now - MINUTE).toISOString() })] }),
        },
      }),
    });
    const localReport = (): UsageReport => ({
      server_time: new Date(now).toISOString(),
      providers: Array.from({ length: total }, (_, i) => account({
        key: `claude:acct-${i}`,
        windows: i === total - 1 ? [] : [win(10)],
        checked_at: i === total - 1 ? null : new Date(now - 30 * MINUTE).toISOString(),
      })),
    });

    // Poll 1 covers accounts 0..31; Poll 2 rotates to include account 32 (the 33rd row)
    await sender.merge(localReport());
    now += PEER_POLL_MS;
    const second = await sender.merge(localReport());
    expect(second.providers[total - 1]).toMatchObject({ key: lastKey, windows: [{ used_percent: 89 }], read_on: "Receiver" });
  });

  it("isolates a local row exceeding the 16-window wire limit so other matched accounts in the same batch still sync", async () => {
    let now = START;
    const statuses: number[] = [];
    const peer: UsagePeer = { id: "peer-17w", name: "Receiver", endpoint: { url: "http://127.0.0.1:41079", token: "tok" }, windowOnly: false };
    const receiver = new PeerUsageSync({ peers: () => [], localName: () => "Receiver", bootId: "w17-boot-1", now: () => now });
    const receiverReport = (): UsageReport => ({
      server_time: new Date(now).toISOString(),
      providers: [
        account({ id: "codex", key: "codex:user-1__many", windows: [win(5)], checked_at: new Date(now - 30 * MINUTE).toISOString() }),
        account({ id: "claude", key: "claude:normal", windows: [win(10)], checked_at: new Date(now - 30 * MINUTE).toISOString() }),
      ],
    });
    const baseFetch = directFetch({
      [peer.endpoint.url]: { sync: receiver, senderId: "bridge", isEnabled: () => true, report: receiverReport },
    });
    const sender = new PeerUsageSync({
      peers: () => [peer],
      knownPeerIds: () => new Set([peer.id]),
      localName: () => "Sender",
      bootId: "w17-send-1",
      now: () => now,
      fetch: async (url, init) => {
        const res = await baseFetch(url, init);
        statuses.push(res.status);
        return res;
      },
    });
    const seventeenWindows = Array.from({ length: 17 }, (_, i) => win(20 + i, "week", `Model-${i}`));
    const local: UsageReport = {
      server_time: new Date(now).toISOString(),
      providers: [
        account({ id: "codex", key: "codex:user-1__many", windows: seventeenWindows, checked_at: new Date(now - MINUTE).toISOString() }),
        account({ id: "claude", key: "claude:normal", windows: [win(72)], checked_at: new Date(now - MINUTE).toISOString() }),
      ],
    };

    await sender.merge(local);
    expect(statuses.every((code) => code === 200)).toBe(true);
    expect((await receiver.merge(receiverReport())).providers[1]).toMatchObject({ key: "claude:normal", windows: [{ used_percent: 72 }], read_on: "Sender" });
  });

  it("propagates consecutive partial live Claude updates (40% -> 80%) while preserving supplemental window age across clock skew", async () => {
    let now = START;
    const peerSkew = 3 * HOUR;
    const statuslineAt = START - 2 * MINUTE;
    const peer: UsagePeer = { id: "peer-claude", name: "Receiver", endpoint: { url: "http://127.0.0.1:41008", token: "tok" }, windowOnly: false };
    const receiver = new PeerUsageSync({ peers: () => [], localName: () => "Receiver", bootId: "claude-recv-1", now: () => now + peerSkew });
    const receiverReport = (): UsageReport => ({
      server_time: new Date(now + peerSkew).toISOString(),
      providers: [account({ windows: [win(5)], checked_at: new Date(START + peerSkew - 30 * MINUTE).toISOString() })],
    });
    const sender = new PeerUsageSync({
      peers: () => [peer],
      knownPeerIds: () => new Set([peer.id]),
      localName: () => "Sender",
      bootId: "claude-send-1",
      now: () => now,
      fetch: directFetch({
        [peer.endpoint.url]: { sync: receiver, senderId: "bridge", isEnabled: () => true, report: receiverReport },
      }),
    });

    // First partial live read: Fable 40% at START, supplemental five_hour 20% from statuslineAt (2m earlier)
    const report1: UsageReport = {
      server_time: new Date(now).toISOString(),
      providers: [account({
        windows: [win(20, "session", null, START + HOUR, statuslineAt), win(40, "week", "Fable", START + 48 * HOUR)],
        checked_at: new Date(now).toISOString(),
      })],
    };
    await sender.merge(report1);
    const recv1 = (await receiver.merge(receiverReport())).providers[0]!;
    expect(recv1.windows.map((w) => [w.scope, w.used_percent])).toEqual([[null, 20], ["Fable", 40]]);
    expect(recv1.windows[0]?.checked_at).toBe(new Date(statuslineAt + peerSkew).toISOString());

    // Second forced live refresh: Fable 80% at START + PEER_POLL_MS, same unchanged statuslineAt
    now += PEER_POLL_MS;
    const report2: UsageReport = {
      server_time: new Date(now).toISOString(),
      providers: [account({
        windows: [win(20, "session", null, START + HOUR, statuslineAt), win(80, "week", "Fable", START + 48 * HOUR)],
        checked_at: new Date(now).toISOString(),
      })],
    };
    await sender.merge(report2);
    const recv2 = (await receiver.merge(receiverReport())).providers[0]!;
    expect(recv2.windows.map((w) => [w.scope, w.used_percent])).toEqual([[null, 20], ["Fable", 80]]);
    // Supplemental statusline window retains its exact original age (statuslineAt translated to receiver's clock)
    expect(recv2.windows[0]?.checked_at).toBe(new Date(statuslineAt + peerSkew).toISOString());
    expect(recv2.checked_at).toBe(new Date(now + peerSkew).toISOString());
  });

  it("defers inbound peer exchange when removal-list eligibility cannot be established", async () => {
    const sync = new PeerUsageSync({ peers: () => [], localName: () => "Host", bootId: "elig-boot-1", now: () => START });
    const req = () => new Request("http://127.0.0.1/api/usage/peer", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pc: "Peer", accounts: [{ id: "claude", key_hash: usageAccountHash("claude:acct-1") }] }),
    });
    const res = await sync.handleSync(req(), {
      senderId: "bridge",
      isEnabled: () => true,
      report: async () => ({ report: { providers: [account()] }, peerEligible: false }),
      cachedReport: () => ({ report: { providers: [account()] }, peerEligible: false }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      boot_id: "elig-boot-1",
      enabled: true,
      warming: true,
      matched: [],
      accepted: [],
      readings: [],
    });
  });

  it("never triggers provider discovery or reads on a receiving PC whose Plan limits setting is off", async () => {
    const peer: UsagePeer = { id: "peer-off", name: "Disabled PC", endpoint: { url: "http://127.0.0.1:41005", token: "tok" }, windowOnly: false };
    let providerReads = 0;
    const sentRequests: PeerUsageSyncRequest[] = [];
    const offSync = new PeerUsageSync({ peers: () => [], localName: () => "Disabled PC", bootId: "off-boot-1", now: () => START });
    const srcSync = new PeerUsageSync({
      peers: () => [peer],
      knownPeerIds: () => new Set([peer.id]),
      localName: () => "Source PC",
      bootId: "src-boot-1",
      now: () => START,
      fetch: directFetch({
        [peer.endpoint.url]: {
          sync: offSync,
          senderId: "bridge",
          isEnabled: () => false,
          report: () => { providerReads++; return { providers: [account({ windows: [win(99)] })] }; },
          onRequest: (req) => { sentRequests.push(req); },
        },
      }),
    });

    const merged = await srcSync.merge({ server_time: new Date(START).toISOString(), providers: [account({ windows: [win(20)] })] });
    expect(providerReads).toBe(0);
    expect(sentRequests).toHaveLength(1);
    expect(sentRequests[0]!.accounts.every((a) => a.reading === undefined)).toBe(true);
    expect(merged.providers[0]?.windows[0]?.used_percent).toBe(20);
    expect(merged.providers[0]?.read_on).toBeUndefined();
  });

  it("converges across mutually connected PCs with transit delay without advancing timestamps or echoing readings", async () => {
    let now = START;
    const sentReadings: { to: string; hadReading: boolean }[] = [];

    const peerAonB: UsagePeer = { id: "peer-a", name: "PC A", endpoint: { url: "http://127.0.0.1:41031", token: "tok-a" }, windowOnly: false };
    const peerBonA: UsagePeer = { id: "peer-b", name: "PC B", endpoint: { url: "http://127.0.0.1:41032", token: "tok-b" }, windowOnly: false };
    const peerConA: UsagePeer = { id: "peer-c", name: "PC C", endpoint: { url: "http://127.0.0.1:41033", token: "tok-c" }, windowOnly: false };

    const syncC = new PeerUsageSync({ peers: () => [], localName: () => "PC C", bootId: "boot-pc-c", now: () => now });
    const reportC = (): UsageReport => ({
      server_time: new Date(now).toISOString(),
      providers: [account({ windows: [win(85)], checked_at: new Date(START - MINUTE).toISOString() })],
    });
    const reportA = (): UsageReport => ({
      server_time: new Date(now).toISOString(),
      providers: [account({ windows: [win(10)], checked_at: new Date(START - 30 * MINUTE).toISOString() })],
    });
    const reportB = (): UsageReport => ({
      server_time: new Date(now).toISOString(),
      providers: [account({ windows: [win(12)], checked_at: new Date(START - 25 * MINUTE).toISOString() })],
    });

    const syncA = new PeerUsageSync({
      peers: () => [peerBonA, peerConA],
      knownPeerIds: () => new Set([peerBonA.id, peerConA.id]),
      localName: () => "PC A",
      bootId: "boot-pc-a",
      now: () => now,
      fetch: async (url, init) => {
        const raw = String(init.body ?? "");
        const req = JSON.parse(raw) as PeerUsageSyncRequest;
        now += 4;
        if (url.startsWith(peerConA.endpoint.url)) {
          sentReadings.push({ to: "C", hadReading: req.accounts.some((a) => a.reading !== undefined) });
          return syncC.handleSync(new Request(url, { method: "POST", headers: init.headers ?? {}, body: raw }), {
            senderId: "bridge", isEnabled: () => true, report: async () => reportC(), cachedReport: reportC,
          });
        }
        sentReadings.push({ to: "B", hadReading: req.accounts.some((a) => a.reading !== undefined) });
        return syncB.handleSync(new Request(url, { method: "POST", headers: init.headers ?? {}, body: raw }), {
          senderId: "bridge", isEnabled: () => true, report: async () => reportB(), cachedReport: reportB,
        });
      },
    });
    const syncB = new PeerUsageSync({
      peers: () => [peerAonB],
      knownPeerIds: () => new Set([peerAonB.id]),
      localName: () => "PC B",
      bootId: "boot-pc-b",
      now: () => now,
      fetch: async (url, init) => {
        const raw = String(init.body ?? "");
        const req = JSON.parse(raw) as PeerUsageSyncRequest;
        now += 4;
        sentReadings.push({ to: "A", hadReading: req.accounts.some((a) => a.reading !== undefined) });
        return syncA.handleSync(new Request(url, { method: "POST", headers: init.headers ?? {}, body: raw }), {
          senderId: "bridge", isEnabled: () => true, report: async () => reportA(), cachedReport: reportA,
        });
      },
    });

    const a1 = await syncA.merge(reportA());
    expect(a1.providers[0]).toMatchObject({ windows: [{ used_percent: 85 }], read_on: "PC C" });
    const aCheckedAt1 = a1.providers[0]!.checked_at!;

    now += PEER_POLL_MS;
    const a2 = await syncA.merge(reportA());
    const b2 = await syncB.merge(reportB());
    expect(b2.providers[0]).toMatchObject({ windows: [{ used_percent: 85 }], read_on: "PC C" });
    const bCheckedAt2 = b2.providers[0]!.checked_at!;

    for (let round = 0; round < 4; round++) {
      now += PEER_POLL_MS;
      const aNext = await syncA.merge(reportA());
      const bNext = await syncB.merge(reportB());
      expect(aNext.providers[0]!.checked_at).toBe(aCheckedAt1);
      expect(bNext.providers[0]!.checked_at).toBe(bCheckedAt2);
    }
    expect(a2.providers[0]!.checked_at).toBe(aCheckedAt1);
    const tail = sentReadings.slice(-4);
    expect(tail.every((entry) => !entry.hadReading)).toBe(true);
  });

  it("retries rejected pushes after backoff and immediately reconciles after a receiver restart (new boot_id)", async () => {
    let now = START;
    let peerStatus = 404;
    let peerSync = new PeerUsageSync({ peers: () => [], localName: () => "Server B", bootId: "boot-b-1", now: () => now });
    const deliveredReadings: boolean[] = [];
    const peerB: UsagePeer = { id: "peer-b", name: "Server B", endpoint: { url: "http://127.0.0.1:41040", token: "tok-b" }, windowOnly: false };
    const reportB = (): UsageReport => ({
      server_time: new Date(now).toISOString(),
      providers: [account({ windows: [], problem: "expired", checked_at: null })],
    });
    const reportA = (): UsageReport => ({
      server_time: new Date(now).toISOString(),
      providers: [account({ windows: [win(74)], checked_at: new Date(START - MINUTE).toISOString() })],
    });

    const syncA = new PeerUsageSync({
      peers: () => [peerB],
      knownPeerIds: () => new Set([peerB.id]),
      localName: () => "Server A",
      bootId: "boot-a-1",
      now: () => now,
      fetch: async (url, init) => {
        const raw = String(init.body ?? "");
        const req = JSON.parse(raw) as PeerUsageSyncRequest;
        deliveredReadings.push(req.accounts.some((a) => a.reading !== undefined));
        if (peerStatus !== 200) return new Response(null, { status: peerStatus });
        return peerSync.handleSync(new Request(url, { method: "POST", headers: init.headers ?? {}, body: raw }), {
          senderId: "bridge", isEnabled: () => true, report: async () => reportB(), cachedReport: reportB,
        });
      },
    });

    // 1. First sync hits 404 on Phase 1 discovery (no reading disclosed on the wire) -> backoff 5m
    await syncA.merge(reportA());
    expect(deliveredReadings).toEqual([false]);

    // 2. Receiver upgrades to 200; once backoff ends, Phase 1 confirms match, Phase 2 delivers 74%
    peerStatus = 200;
    now += PEER_FAIL_BACKOFF_MS;
    await syncA.merge(reportA());
    expect(deliveredReadings).toEqual([false, false, true]);
    expect((await peerSync.merge(reportB())).providers[0]).toMatchObject({ windows: [{ used_percent: 74 }], read_on: "Server A" });

    // 3. Steady-state next poll sends only hash + have_obs_id (1 POST, no Phase 2)
    now += PEER_POLL_MS;
    await syncA.merge(reportA());
    expect(deliveredReadings).toEqual([false, false, true, false]);

    // 4. Receiver restarts with a new boot_id -> Phase 1 detects boot_id change, Phase 2 reconciles immediately
    peerSync = new PeerUsageSync({ peers: () => [], localName: () => "Server B", bootId: "boot-b-2", now: () => now });
    now += PEER_POLL_MS;
    await syncA.merge(reportA());
    expect(deliveredReadings).toEqual([false, false, true, false, false, true]);
    expect((await peerSync.merge(reportB())).providers[0]).toMatchObject({ windows: [{ used_percent: 74 }], read_on: "Server A" });
  });

  it("recovers cleanly from a cold idle peer whose first read exceeds serverWaitMs, and retries network timeouts within 30s", async () => {
    let now = START;
    let resolveCold!: (report: UsageReport) => void;
    let cached: UsageReport = { server_time: new Date(now).toISOString(), providers: [] };
    const peerCold: UsagePeer = { id: "peer-cold", name: "Idle PC", endpoint: { url: "http://127.0.0.1:41050", token: "tok" }, windowOnly: false };

    const coldSync = new PeerUsageSync({ peers: () => [], localName: () => "Idle PC", bootId: "cold-boot", now: () => now, serverWaitMs: 15 });
    let reportCalls = 0;
    const fastSync = new PeerUsageSync({
      peers: () => [peerCold],
      knownPeerIds: () => new Set([peerCold.id]),
      localName: () => "Fast PC",
      bootId: "fast-boot",
      now: () => now,
      fetch: directFetch({
        [peerCold.endpoint.url]: {
          sync: coldSync,
          senderId: "bridge",
          isEnabled: () => true,
          report: () => {
            reportCalls++;
            if (reportCalls === 1) {
              return new Promise<UsageReport>((resolve) => {
                resolveCold = (rep) => { cached = rep; resolve(rep); };
              });
            }
            return cached;
          },
          cached: () => cached,
        },
      }),
    });

    const local: UsageReport = { server_time: new Date(now).toISOString(), providers: [account({ windows: [win(15)], checked_at: new Date(now - 20 * MINUTE).toISOString() })] };

    const first = await fastSync.merge(local);
    expect(first.providers[0]?.windows[0]?.used_percent).toBe(15);
    expect(reportCalls).toBe(1);

    resolveCold({ server_time: new Date(now).toISOString(), providers: [account({ windows: [win(88)], checked_at: new Date(now - 5_000).toISOString() })] });
    await Promise.resolve();

    now += PEER_WARMING_RETRY_MS;
    const second = await fastSync.merge(local);
    expect(second.providers[0]).toMatchObject({ windows: [{ used_percent: 88 }], read_on: "Idle PC" });

    let timeoutAttempts = 0;
    const hash = usageAccountHash("claude:acct-1");
    const timeoutSync = new PeerUsageSync({
      peers: () => [peerCold],
      knownPeerIds: () => new Set([peerCold.id]),
      localName: () => "Fast PC",
      bootId: "fast-boot-2",
      now: () => now,
      fetch: async () => {
        timeoutAttempts++;
        if (timeoutAttempts === 1) throw new DOMException("The operation timed out.", "TimeoutError");
        return Response.json({
          boot_id: "cold-boot",
          enabled: true,
          matched: [hash],
          accepted: [],
          readings: [{ id: "claude", key_hash: hash, reading: { obs_id: "obs-timeout-rec", origin_pc: "Idle PC", age_ms: 5_000, plan: "max", windows: [win(92)] } }],
        } satisfies PeerUsageSyncResponse);
      },
    });
    await timeoutSync.merge(local);
    expect(timeoutAttempts).toBe(1);
    now += PEER_TIMEOUT_RETRY_MS;
    const recovered = await timeoutSync.merge(local);
    expect(timeoutAttempts).toBe(2);
    expect(recovered.providers[0]).toMatchObject({ windows: [{ used_percent: 92 }], read_on: "Idle PC" });
  });

  it("isolates windowOnly peers from non-window callers and never forwards a private PC's reading to any peer, including a second windowOnly PC", async () => {
    let now = START;
    const requested: string[] = [];
    const regularOffers: PeerUsageSyncRequest[] = [];
    const secondPrivateOffers: PeerUsageSyncRequest[] = [];
    const privatePc1: UsagePeer = { id: "win-pc-1", name: "Private Mac 1", endpoint: { url: "http://127.0.0.1:41010", token: "tok-win-1" }, windowOnly: true };
    const privatePc2: UsagePeer = { id: "win-pc-2", name: "Private Mac 2", endpoint: { url: "http://127.0.0.1:41012", token: "tok-win-2" }, windowOnly: true };
    const regularPeer: UsagePeer = { id: "reg-pc", name: "Server", endpoint: { url: "http://127.0.0.1:41011", token: "tok-reg" }, windowOnly: false };

    const priv1Sync = new PeerUsageSync({ peers: () => [], localName: () => "Private Mac 1", bootId: "win-boot-1", now: () => now });
    const priv2Sync = new PeerUsageSync({ peers: () => [], localName: () => "Private Mac 2", bootId: "win-boot-2", now: () => now });
    const regSync = new PeerUsageSync({ peers: () => [], localName: () => "Server", bootId: "reg-boot", now: () => now });

    const sync = new PeerUsageSync({
      peers: () => [privatePc1, privatePc2, regularPeer],
      knownPeerIds: () => new Set([privatePc1.id, privatePc2.id, regularPeer.id]),
      localName: () => "Desktop",
      bootId: "desk-boot",
      now: () => now,
      fetch: directFetch({
        [privatePc1.endpoint.url]: {
          sync: priv1Sync,
          senderId: "bridge",
          isEnabled: () => true,
          report: () => { requested.push(privatePc1.endpoint.url); return { server_time: new Date(now).toISOString(), providers: [account({ windows: [win(91)], checked_at: new Date(now - MINUTE).toISOString() })] }; },
        },
        [privatePc2.endpoint.url]: {
          sync: priv2Sync,
          senderId: "bridge",
          isEnabled: () => true,
          report: () => { requested.push(privatePc2.endpoint.url); return { server_time: new Date(now).toISOString(), providers: [account({ windows: [win(14)], checked_at: new Date(now - 25 * MINUTE).toISOString() })] }; },
          onRequest: (req) => { secondPrivateOffers.push(req); },
        },
        [regularPeer.endpoint.url]: {
          sync: regSync,
          senderId: "bridge",
          isEnabled: () => true,
          report: () => { requested.push(regularPeer.endpoint.url); return { server_time: new Date(now).toISOString(), providers: [account({ windows: [win(10)], checked_at: new Date(now - 30 * MINUTE).toISOString() })] }; },
          onRequest: (req) => { regularOffers.push(req); },
        },
      }),
    });

    const local: UsageReport = { server_time: new Date(now).toISOString(), providers: [account({ windows: [win(20)], checked_at: new Date(now - 20 * MINUTE).toISOString() })] };

    // non-window caller never contacts or sees either private PC
    const publicMerged = await sync.merge(local, { includeWindowPcs: false });
    expect(requested.includes(privatePc1.endpoint.url)).toBe(false);
    expect(requested.includes(privatePc2.endpoint.url)).toBe(false);
    expect(publicMerged.providers[0]?.windows[0]?.used_percent).toBe(20);
    expect(publicMerged.providers[0]?.read_on).toBeUndefined();

    // windowCredential caller sees Private Mac 1 (91%), and NEITHER regularPeer NOR Private Mac 2 receives Private Mac 1's 91%
    now += PEER_POLL_MS;
    regularOffers.length = 0;
    secondPrivateOffers.length = 0;
    const windowMerged = await sync.merge(local, { includeWindowPcs: true });
    expect(windowMerged.providers[0]).toMatchObject({ windows: [{ used_percent: 91 }], read_on: "Private Mac 1" });

    // A second poll after Private Mac 1's reading is cached still NEVER redistributes it to Private Mac 2 or regularPeer
    now += PEER_POLL_MS;
    await sync.merge(local, { includeWindowPcs: true });
    for (const req of [...regularOffers, ...secondPrivateOffers]) {
      expect(req.accounts.every((a) => a.reading?.origin_pc !== "Private Mac 1" && a.reading?.windows[0]?.used_percent !== 91)).toBe(true);
    }
    expect((await priv2Sync.merge({ providers: [account({ windows: [win(14)], checked_at: new Date(now - 25 * MINUTE).toISOString() })] })).providers[0]?.read_on).not.toBe("Private Mac 1");

    // subsequent non-window caller STILL cannot see cached windowOnly reading
    const publicAgain = await sync.merge(local, { includeWindowPcs: false });
    expect(publicAgain.providers[0]?.windows[0]?.used_percent).toBe(20);
    expect(publicAgain.providers[0]?.read_on).toBeUndefined();
  });

  it("evicts removed peers and validates POST /api/usage/peer payloads strictly", async () => {
    let now = START;
    let peers: UsagePeer[] = [{ id: "p1", name: "Box", endpoint: { url: "http://127.0.0.1:41020", token: "t1" }, windowOnly: false }];
    let known = new Set(["p1"]);
    const boxSync = new PeerUsageSync({ peers: () => [], localName: () => "Box", bootId: "box-boot", now: () => now });
    const sync = new PeerUsageSync({
      peers: () => peers,
      knownPeerIds: () => known,
      localName: () => "Host",
      bootId: "host-boot",
      now: () => now,
      fetch: directFetch({
        "http://127.0.0.1:41020": {
          sync: boxSync,
          senderId: "bridge",
          isEnabled: () => true,
          report: () => ({ server_time: new Date(now).toISOString(), providers: [account({ windows: [win(66)], checked_at: new Date(now - MINUTE).toISOString() })] }),
        },
      }),
    });
    const local: UsageReport = { server_time: new Date(now).toISOString(), providers: [account({ windows: [win(10)] })] };
    expect((await sync.merge(local)).providers[0]).toMatchObject({ windows: [{ used_percent: 66 }], read_on: "Box" });

    peers = [];
    known = new Set();
    const afterRemove = await sync.merge(local);
    expect(afterRemove.providers[0]?.windows[0]?.used_percent).toBe(10);
    expect(afterRemove.providers[0]?.read_on).toBeUndefined();

    const ctx = { senderId: "bridge", isEnabled: () => true, report: async () => local, cachedReport: () => local };
    const send = (body: string, method = "POST") => sync.handleSync(
      new Request("http://127.0.0.1/api/usage/peer", { method, headers: { "content-type": "application/json" }, ...(method === "POST" ? { body } : {}) }),
      ctx,
    );
    expect((await send("", "GET")).status).toBe(405);
    expect((await send("{bad json")).status).toBe(400);
    expect((await send(JSON.stringify({ pc: "Desk", accounts: [{ id: "claude", key_hash: "claude:acct-1" }] }))).status).toBe(400);
    expect((await send(JSON.stringify({ pc: "Desk", accounts: [{ id: "claude", key_hash: usageAccountHash("claude:acct-1"), reading: { obs_id: "obs-12345678", origin_pc: "Desk", age_ms: -1, plan: null, windows: [win(10)] } }] }))).status).toBe(400);
    // per-window age_ms younger than observation age_ms -> 400
    expect((await send(JSON.stringify({ pc: "Desk", accounts: [{ id: "claude", key_hash: usageAccountHash("claude:acct-1"), reading: { obs_id: "obs-12345678", origin_pc: "Desk", age_ms: 5_000, plan: null, windows: [{ ...win(10), age_ms: 1_000 }] } }] }))).status).toBe(400);
    expect((await send(JSON.stringify({ pc: "Desk", accounts: [{ id: "claude", key_hash: usageAccountHash("claude:acct-1"), reading: { obs_id: "obs-12345678", origin_pc: "Desk", age_ms: 10, plan: null, windows: [win(150)] } }] }))).status).toBe(400);
    expect((await send(JSON.stringify({ pc: "Desk", accounts: [{ id: "claude", key_hash: usageAccountHash("claude:acct-1"), reading: { obs_id: "obs-12345678", origin_pc: "Desk", age_ms: 10, plan: null, windows: [] } }] }))).status).toBe(400);
    expect((await send("x".repeat(70 * 1024))).status).toBe(413);
  });

  it("evicts a peer's pushed readings when that peer removes the account or reboots before opting out", async () => {
    let now = START;
    const hash = usageAccountHash("claude:acct-1");
    const peerB: UsagePeer = { id: "peer-b", name: "PC B", endpoint: { url: "http://127.0.0.1:41061", token: "tok-b" }, windowOnly: false };
    const peerC: UsagePeer = { id: "peer-c", name: "PC C", endpoint: { url: "http://127.0.0.1:41062", token: "tok-c" }, windowOnly: false };

    let bBootId = "boot-b-1";
    let bEnabled = true;
    let bHasAccount = true;
    let cHasAccount = true;

    const syncA = new PeerUsageSync({
      peers: () => [peerB, peerC],
      knownPeerIds: () => new Set([peerB.id, peerC.id]),
      localName: () => "PC A",
      bootId: "boot-a-1",
      now: () => now,
      fetch: async (url) => {
        if (url.startsWith(peerB.endpoint.url)) {
          return Response.json({
            boot_id: bBootId,
            enabled: bEnabled,
            matched: bEnabled && bHasAccount ? [hash] : [],
            accepted: [],
            readings: [],
          } satisfies PeerUsageSyncResponse);
        }
        return Response.json({
          boot_id: "boot-c-1",
          enabled: true,
          matched: cHasAccount ? [hash] : [],
          accepted: [],
          readings: [],
        } satisfies PeerUsageSyncResponse);
      },
    });
    const localA = (): UsageReport => ({
      server_time: new Date(now).toISOString(),
      providers: [account({ windows: [win(5)], checked_at: new Date(START - 30 * MINUTE).toISOString() })],
    });
    const pushFrom = async (pc: string, bootId: string, used: number, ageMs: number) => {
      const res = await syncA.handleSync(
        new Request("http://127.0.0.1/api/usage/peer", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            pc,
            boot_id: bootId,
            accounts: [{ id: "claude", key_hash: hash, reading: { obs_id: `obs-${bootId}-${used}`, origin_pc: pc, age_ms: ageMs, plan: "max", windows: [win(used)] } }],
          }),
        }),
        { senderId: `bridge:${pc}`, isEnabled: () => true, report: async () => localA(), cachedReport: localA },
      );
      expect(res.status).toBe(200);
    };

    // Sub-case A: PC B pushes 80% and PC C pushes 60%; initial poll records boot-b-1 and boot-c-1
    await pushFrom("PC B", "boot-b-1", 80, 1_000);
    await pushFrom("PC C", "boot-c-1", 60, 2_000);
    expect((await syncA.merge(localA())).providers[0]).toMatchObject({ windows: [{ used_percent: 80 }], read_on: "PC B" });

    // PC B removes the account -> next poll gets definitive unmatch -> evicts PC B's 80%, falls back to PC C's 60%
    bHasAccount = false;
    now += PEER_POLL_MS;
    expect((await syncA.merge(localA())).providers[0]).toMatchObject({ windows: [{ used_percent: 60 }], read_on: "PC C" });

    // PC C also removes the account -> falls back to local 5%
    cHasAccount = false;
    now += PEER_POLL_MS;
    const backToLocal = (await syncA.merge(localA())).providers[0]!;
    expect(backToLocal.windows[0]?.used_percent).toBe(5);
    expect(backToLocal.read_on).toBeUndefined();

    // Sub-case B: PC B restores account, pushes 84% on boot-b-1, then reboots to boot-b-2 (briefly enabled),
    // and then opts out (enabled: false on boot-b-2) -> pre-reboot boot-b-1 reading MUST already be evicted!
    bHasAccount = true;
    now += PEER_POLL_MS;
    await pushFrom("PC B", "boot-b-1", 84, 1_000);
    expect((await syncA.merge(localA())).providers[0]).toMatchObject({ windows: [{ used_percent: 84 }], read_on: "PC B" });

    bBootId = "boot-b-2";
    now += PEER_POLL_MS;
    const afterReboot = (await syncA.merge(localA())).providers[0]!;
    expect(afterReboot.windows[0]?.used_percent).toBe(5);
    expect(afterReboot.read_on).toBeUndefined();

    bEnabled = false;
    now += PEER_POLL_MS;
    const afterOptOut = (await syncA.merge(localA())).providers[0]!;
    expect(afterOptOut.windows[0]?.used_percent).toBe(5);
    expect(afterOptOut.read_on).toBeUndefined();
  });

  it("evicts both polled readings and pushed inbound observations when a peer is disabled or removed from knownPeerIds", async () => {
    let now = START;
    const hash = usageAccountHash("claude:acct-1");
    const peerB: UsagePeer = { id: "peer-b", name: "PC B", endpoint: { url: "http://127.0.0.1:41063", token: "tok-b" }, windowOnly: false };
    const peerC: UsagePeer = { id: "peer-c", name: "PC C", endpoint: { url: "http://127.0.0.1:41064", token: "tok-c" }, windowOnly: false };
    let enabledPeers: UsagePeer[] = [peerB, peerC];
    let knownIds = new Set(["peer-b", "peer-c"]);

    const syncA = new PeerUsageSync({
      peers: () => enabledPeers,
      knownPeerIds: () => knownIds,
      localName: () => "PC A",
      bootId: "boot-a-disable",
      now: () => now,
      fetch: async (url) => Response.json({
        boot_id: url.startsWith(peerB.endpoint.url) ? "boot-b-dis" : "boot-c-dis",
        enabled: true,
        matched: [hash],
        accepted: [],
        readings: [],
      } satisfies PeerUsageSyncResponse),
    });
    const localA = (): UsageReport => ({
      server_time: new Date(now).toISOString(),
      providers: [account({ windows: [win(10)], checked_at: new Date(START - 30 * MINUTE).toISOString() })],
    });
    for (const [pc, bootId, used, age] of [["PC B", "boot-b-dis", 85, 1_000], ["PC C", "boot-c-dis", 60, 2_000]] as const) {
      await syncA.handleSync(
        new Request("http://127.0.0.1/api/usage/peer", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            pc,
            boot_id: bootId,
            accounts: [{ id: "claude", key_hash: hash, reading: { obs_id: `obs-${bootId}`, origin_pc: pc, age_ms: age, plan: "max", windows: [win(used)] } }],
          }),
        }),
        { senderId: `bridge:${pc}`, isEnabled: () => true, report: async () => localA(), cachedReport: localA },
      );
    }

    expect((await syncA.merge(localA())).providers[0]).toMatchObject({ windows: [{ used_percent: 85 }], read_on: "PC B" });

    // Disable PC B (absent from enabled peers & knownPeerIds, mirroring apps/host/index.ts `machine.enabled`)
    enabledPeers = [peerC];
    knownIds = new Set(["peer-c"]);
    expect((await syncA.merge(localA())).providers[0]).toMatchObject({ windows: [{ used_percent: 60 }], read_on: "PC C" });
  });

  it("drops in-flight Phase 1 results without sending Phase 2 when a peer is removed or its token rotates mid-sync", async () => {
    const hash = usageAccountHash("claude:acct-1");
    const runMidSyncTest = async (mutate: (state: { peers: UsagePeer[]; known: Set<string> }) => void) => {
      const state = {
        peers: [{ id: "peer-race", name: "Race PC", endpoint: { url: "http://127.0.0.1:41065", token: "tok-v1" }, windowOnly: false }] as UsagePeer[],
        known: new Set(["peer-race"]),
      };
      const calls: { token: string | null; hadReading: boolean }[] = [];
      const gate = Promise.withResolvers<void>();
      const sync = new PeerUsageSync({
        peers: () => state.peers,
        knownPeerIds: () => state.known,
        localName: () => "Host",
        bootId: "boot-race-host",
        now: () => START,
        fetch: async (_url, init) => {
          const req = JSON.parse(String(init.body ?? "")) as PeerUsageSyncRequest;
          calls.push({ token: new Headers(init.headers).get("authorization"), hadReading: req.accounts.some((a) => a.reading !== undefined) });
          await gate.promise;
          return Response.json({
            boot_id: "boot-race-peer",
            enabled: true,
            matched: [hash],
            accepted: [],
            readings: [{ id: "claude", key_hash: hash, reading: { obs_id: "obs-race-99", origin_pc: "Race PC", age_ms: 500, plan: "max", windows: [win(99)] } }],
          } satisfies PeerUsageSyncResponse);
        },
      });
      const local: UsageReport = {
        server_time: new Date(START).toISOString(),
        providers: [account({ windows: [win(15)], checked_at: new Date(START - 10 * MINUTE).toISOString() })],
      };
      const pending = sync.merge(local);
      mutate(state);
      gate.resolve();
      const merged = await pending;
      // Only Phase 1 was sent; Phase 2 was never attempted and late Phase 1 reading was discarded
      expect(calls).toEqual([{ token: "Bearer tok-v1", hadReading: false }]);
      expect(merged.providers[0]?.windows[0]?.used_percent).toBe(15);
      expect(merged.providers[0]?.read_on).toBeUndefined();
    };

    // Case 1: peer removed while Phase 1 is in flight
    await runMidSyncTest((state) => {
      state.peers = [];
      state.known = new Set();
    });
    // Case 2: peer token rotated (new connection generation) while Phase 1 is in flight
    await runMidSyncTest((state) => {
      state.peers = [{ ...state.peers[0]!, endpoint: { url: state.peers[0]!.endpoint.url, token: "tok-v2" } }];
    });
  });

  it("accepts a fresher window on the next pull even when the same peer's parent time falls back", async () => {
    let now = START;
    const report = (at: number, windows: UsageWindow[]): UsageReport => ({
      providers: [account({ checked_at: new Date(at).toISOString(), windows })],
    });
    let remote = report(START, [win(20, "day", null, null, START - MINUTE)]);
    const peer: UsagePeer = { id: "peer", name: "Peer", endpoint: { url: "https://peer.test", token: "tok" }, windowOnly: false };
    const receiver = new PeerUsageSync({ peers: () => [], localName: () => "Peer", now: () => now });
    const client = new PeerUsageSync({
      peers: () => [peer], localName: () => "Local", now: () => now,
      fetch: directFetch({ [peer.endpoint.url]: { sync: receiver, senderId: "bridge", isEnabled: () => true, report: () => remote } }),
    });
    const local = report(START - 2 * MINUTE, [win(5, "day")]);
    expect((await client.merge(local)).providers[0]?.windows[0]?.used_percent).toBe(20);
    now += PEER_POLL_MS;
    remote = report(START - 1_000, [win(85, "day")]);
    expect((await client.merge(local)).providers[0]?.windows[0]?.used_percent).toBe(85);
  });

  it("merges fresher individual windows across local and peer snapshots in both parent-timestamp directions", async () => {
    const hash = usageAccountHash("claude:acct-1");
    const peer: UsagePeer = { id: "peer-win", name: "Peer", endpoint: { url: "http://127.0.0.1:41066", token: "tok-w" }, windowOnly: false };

    // Direction 1: Local parent is NEWEST (START), with stale supplemental session (START - 5m) and fresh week/Fable (START).
    // Peer parent is OLDER (START - 2m), with fresher session (START - 2m) and older week/Fable (START - 2m).
    const syncLocalNewer = new PeerUsageSync({
      peers: () => [peer],
      knownPeerIds: () => new Set([peer.id]),
      localName: () => "Host",
      bootId: "boot-win-1",
      now: () => START,
      fetch: async () => Response.json({
        boot_id: "boot-peer-win-1",
        enabled: true,
        can_publish: false,
        matched: [hash],
        accepted: [],
        readings: [{
          id: "claude",
          key_hash: hash,
          reading: {
            obs_id: "obs-peer-older-parent",
            origin_pc: "Peer",
            age_ms: 2 * MINUTE,
            plan: "max",
            windows: [win(55, "session", null, START + HOUR), win(40, "week", "Fable", START + 48 * HOUR)],
          },
        }],
      } satisfies PeerUsageSyncResponse),
    });
    const localNewest: UsageReport = {
      server_time: new Date(START).toISOString(),
      providers: [account({
        checked_at: new Date(START).toISOString(),
        windows: [win(20, "session", null, START + HOUR, START - 5 * MINUTE), win(80, "week", "Fable", START + 48 * HOUR)],
      })],
    };
    const merged1 = (await syncLocalNewer.merge(localNewest)).providers[0]!;
    expect(merged1.checked_at).toBe(new Date(START).toISOString());
    expect(merged1.read_on).toBeUndefined();
    expect(merged1.windows.map((w) => [w.kind, w.scope, w.used_percent])).toEqual([
      ["session", null, 55],
      ["week", "Fable", 80],
    ]);
    expect(merged1.windows[0]?.checked_at).toBe(new Date(START - 2 * MINUTE).toISOString());

    // Direction 2: Peer parent is NEWEST (START), with stale supplemental session (START - 5m) and fresh week/Fable (START).
    // Local parent is OLDER (START - 2m), with fresher session (START - 2m).
    const syncPeerNewer = new PeerUsageSync({
      peers: () => [peer],
      knownPeerIds: () => new Set([peer.id]),
      localName: () => "Host",
      bootId: "boot-win-2",
      now: () => START,
      fetch: async () => Response.json({
        boot_id: "boot-peer-win-2",
        enabled: true,
        can_publish: false,
        matched: [hash],
        accepted: [],
        readings: [{
          id: "claude",
          key_hash: hash,
          reading: {
            obs_id: "obs-peer-newer-parent",
            origin_pc: "Peer",
            age_ms: 0,
            plan: "max",
            windows: [
              { ...win(20, "session", null, START + HOUR), age_ms: 5 * MINUTE },
              win(80, "week", "Fable", START + 48 * HOUR),
            ],
          },
        }],
      } satisfies PeerUsageSyncResponse),
    });
    const localOlder: UsageReport = {
      server_time: new Date(START).toISOString(),
      providers: [account({
        checked_at: new Date(START - 2 * MINUTE).toISOString(),
        windows: [win(55, "session", null, START + HOUR), win(40, "week", "Fable", START + 48 * HOUR)],
      })],
    };
    const merged2 = (await syncPeerNewer.merge(localOlder)).providers[0]!;
    expect(merged2.read_on).toBe("Peer");
    expect(merged2.windows.map((w) => [w.kind, w.scope, w.used_percent])).toEqual([
      ["session", null, 55],
      ["week", "Fable", 80],
    ]);
    expect(merged2.windows[0]?.checked_at).toBe(new Date(START - 2 * MINUTE).toISOString());
  });

  it("never sends discovery hashes for guessable logins (copilot) or email-keyed accounts (devin:<email>)", async () => {
    const devinKey = `devin:${"a".repeat(64)}:usr_9f8e7d6c`;
    expect(isPeerDiscoverableUsageKey({ id: "copilot", key: "copilot:octocat" })).toBe(false);
    expect(isPeerDiscoverableUsageKey({ id: "devin", key: "devin:alice@example.com" })).toBe(false);
    expect(isPeerDiscoverableUsageKey({ id: "claude", key: "claude:uuid-1" })).toBe(true);
    expect(isPeerDiscoverableUsageKey({ id: "codex", key: "codex:user-1__ws-1" })).toBe(true);
    expect(isPeerDiscoverableUsageKey({ id: "devin", key: "devin:usr_9f8e7d6c" })).toBe(false);
    expect(isPeerDiscoverableUsageKey({ id: "devin", key: devinKey })).toBe(true);
    expect(isPeerDiscoverableUsageKey({ id: "kimi", key: "kimi:u-1" })).toBe(true);
    expect(isPeerDiscoverableUsageKey({ id: "grok", key: "grok:u-1" })).toBe(true);
    expect(isPeerDiscoverableUsageKey({ id: "cursor", key: "cursor:sub-1" })).toBe(true);

    const sentOffers: PeerUsageSyncRequest[] = [];
    const peer: UsagePeer = { id: "peer-disc", name: "Peer", endpoint: { url: "http://127.0.0.1:41067", token: "tok-d" }, windowOnly: false };
    const sync = new PeerUsageSync({
      peers: () => [peer],
      knownPeerIds: () => new Set([peer.id]),
      localName: () => "Host",
      bootId: "boot-disc-1",
      now: () => START,
      fetch: async (_url, init) => {
        sentOffers.push(JSON.parse(String(init.body ?? "")) as PeerUsageSyncRequest);
        return Response.json({ boot_id: "boot-disc-peer", enabled: true, matched: [], accepted: [], readings: [] } satisfies PeerUsageSyncResponse);
      },
    });
    await sync.merge({
      server_time: new Date(START).toISOString(),
      providers: [
        account({ id: "copilot", key: "copilot:octocat", account: "octocat" }),
        account({ id: "devin", key: "devin:alice@example.com", account: "alice@example.com" }),
        account({ id: "devin", key: "devin:usr_9f8e7d6c", account: "alice@example.com" }),
        account({ id: "devin", key: devinKey, account: "alice@example.com" }),
        account({ id: "claude", key: "claude:acct-1", account: "me@example.com" }),
      ],
    });
    expect(sentOffers).toHaveLength(1);
    expect(sentOffers[0]!.accounts.map((a) => [a.id, a.key_hash])).toEqual([
      ["devin", usageAccountHash(devinKey)],
      ["claude", usageAccountHash("claude:acct-1")],
    ]);
    // OpenCode org-only / row-only keys are never shared or peer-discoverable; only verified account__org keys are
    expect(isSharedUsageKey({ id: "opencode", key: "opencode:wrk_1" })).toBe(false);
    expect(isSharedUsageKey({ id: "opencode", key: "opencode:cred_a" })).toBe(false);
    expect(isSharedUsageKey({ id: "opencode", key: "opencode:deadbeef:wrk_1" })).toBe(false);
    expect(isPeerDiscoverableUsageKey({ id: "opencode", key: "opencode:wrk_1" })).toBe(false);
    expect(isSharedUsageKey({ id: "opencode", key: "opencode:acc_1__wrk_1" })).toBe(true);
    expect(isPeerDiscoverableUsageKey({ id: "opencode", key: "opencode:acc_1__wrk_1" })).toBe(true);
    expect(isPeerDiscoverableUsageKey({ id: "opencode", key: "opencode:deadbeef:acc_1__wrk_1" })).toBe(true);
  });

  it("evicts retired endpoint readings and pushes immediately when token rotation fails with HTTP 503", async () => {
    let now = START;
    const hash = usageAccountHash("claude:acct-1");
    let token = "tok-v1";
    let failNext = false;

    const sync = new PeerUsageSync({
      peers: () => [{ id: "peer-rot", name: "Peer", endpoint: { url: "http://127.0.0.1:41071", token }, windowOnly: false }],
      knownPeerIds: () => new Set(["peer-rot"]),
      localName: () => "Host",
      bootId: "boot-rot-host",
      now: () => now,
      fetch: async () => {
        if (failNext) return new Response(null, { status: 503 });
        return Response.json({
          boot_id: "boot-rot-old",
          enabled: true,
          can_publish: false,
          matched: [hash],
          accepted: [],
          readings: [{ id: "claude", key_hash: hash, reading: { obs_id: "obs-rot-85", origin_pc: "Peer", age_ms: 1_000, plan: "max", windows: [win(85, "week")] } }],
        } satisfies PeerUsageSyncResponse);
      },
    });
    const local = (): UsageReport => ({
      server_time: new Date(now).toISOString(),
      providers: [account({ windows: [win(15, "week")], checked_at: new Date(START - 20 * MINUTE).toISOString() })],
    });

    // Establish both polled reading and inbound push from the old endpoint boot
    await sync.handleSync(
      new Request("http://127.0.0.1/api/usage/peer", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          pc: "Peer",
          boot_id: "boot-rot-old",
          accounts: [{ id: "claude", key_hash: hash, reading: { obs_id: "obs-rot-push-85", origin_pc: "Peer", age_ms: 1_000, plan: "max", windows: [win(85, "week")] } }],
        }),
      }),
      { senderId: "device:peer-rot", isEnabled: () => true, report: async () => local(), cachedReport: local },
    );
    expect((await sync.merge(local())).providers[0]).toMatchObject({ windows: [{ used_percent: 85 }], read_on: "Peer" });

    // Rotate token; BEFORE any replacement outbound poll runs, an inbound discovery from another peer MUST NOT see 85%
    token = "tok-v2";
    const inboundAfterRotate = await sync.handleSync(
      new Request("http://127.0.0.1/api/usage/peer", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ pc: "Peer C", boot_id: "boot-peer-c", accounts: [{ id: "claude", key_hash: hash }] }),
      }),
      { senderId: "device:peer-c", isEnabled: () => true, report: async () => local(), cachedReport: local },
    );
    expect(inboundAfterRotate.status).toBe(200);
    const inboundBody = (await inboundAfterRotate.json()) as PeerUsageSyncResponse;
    expect(inboundBody.readings[0]?.reading.windows[0]?.used_percent).toBe(15);

    // Replacement outbound poll returns HTTP 503 -> retired endpoint's readings and pushes remain evicted
    failNext = true;
    now += 1_000;
    const afterRotateFail = (await sync.merge(local())).providers[0]!;
    expect(afterRotateFail.windows[0]?.used_percent).toBe(15);
    expect(afterRotateFail.read_on).toBeUndefined();
  });

  it("retires a restarted one-way sender's previous boot before answering discovery while preserving other clients", async () => {
    let now = START;
    const hub = new PeerUsageSync({ peers: () => [], localName: () => "Hub", bootId: "boot-hub-1", now: () => now });
    const hubReport = (): UsageReport => ({
      server_time: new Date(now).toISOString(),
      providers: [account({ windows: [win(10)], checked_at: new Date(START - 30 * MINUTE).toISOString() })],
    });
    const peerHub: UsagePeer = { id: "hub", name: "Hub", endpoint: { url: "http://127.0.0.1:41072", token: "tok" }, windowOnly: false };

    // Case A: Distinct authenticated vouched devices (`device:dev-a` and `device:dev-b`)
    const clientA1 = new PeerUsageSync({
      peers: () => [peerHub], knownPeerIds: () => new Set(["hub"]), localName: () => "PC A", bootId: "boot-a-1", now: () => now,
      fetch: directFetch({ [peerHub.endpoint.url]: { sync: hub, senderId: "device:dev-a", isEnabled: () => true, report: hubReport } }),
    });
    const clientB = new PeerUsageSync({
      peers: () => [peerHub], knownPeerIds: () => new Set(["hub"]), localName: () => "PC B", bootId: "boot-b-1", now: () => now,
      fetch: directFetch({ [peerHub.endpoint.url]: { sync: hub, senderId: "device:dev-b", isEnabled: () => true, report: hubReport } }),
    });
    // PC B pushes 60% first, then PC A pushes newer 90% so Hub retains both boots
    await clientB.merge({ server_time: new Date(now).toISOString(), providers: [account({ windows: [win(60)], checked_at: new Date(now - 5_000).toISOString() })] });
    await clientA1.merge({ server_time: new Date(now).toISOString(), providers: [account({ windows: [win(90)], checked_at: new Date(now - 1_000).toISOString() })] });
    expect((await hub.merge(hubReport())).providers[0]).toMatchObject({ windows: [{ used_percent: 90 }], read_on: "PC A" });

    // PC A restarts with a new boot (`boot-a-2`) and now holds local 20% (older than PC B's 60%) ->
    // Hub MUST retire `boot-a-1`'s 90% BEFORE answering discovery (never echoing 90% back), while keeping PC B's 60%!
    now += 2_000;
    const clientA2 = new PeerUsageSync({
      peers: () => [peerHub], knownPeerIds: () => new Set(["hub"]), localName: () => "PC A", bootId: "boot-a-2", now: () => now,
      fetch: directFetch({ [peerHub.endpoint.url]: { sync: hub, senderId: "device:dev-a", isEnabled: () => true, report: hubReport } }),
    });
    const a2Merged = (await clientA2.merge({ server_time: new Date(now).toISOString(), providers: [account({ windows: [win(20)], checked_at: new Date(now - 10_000).toISOString() })] })).providers[0]!;
    expect(a2Merged).toMatchObject({ windows: [{ used_percent: 60 }], read_on: "PC B" });
    expect((await hub.merge(hubReport())).providers[0]).toMatchObject({ windows: [{ used_percent: 60 }], read_on: "PC B" });

    // Case B: Distinct one-way bridge clients with persistent `client_id`
    const hub2 = new PeerUsageSync({ peers: () => [], localName: () => "Hub2", bootId: "boot-hub-2", now: () => now });
    const bridge1a = new PeerUsageSync({
      peers: () => [peerHub], knownPeerIds: () => new Set(["hub"]), localName: () => "Srv 1", clientId: () => "client-srv-1", bootId: "boot-s1-1", now: () => now,
      fetch: directFetch({ [peerHub.endpoint.url]: { sync: hub2, senderId: "bridge", isEnabled: () => true, report: hubReport } }),
    });
    const bridge2 = new PeerUsageSync({
      peers: () => [peerHub], knownPeerIds: () => new Set(["hub"]), localName: () => "Srv 2", clientId: () => "client-srv-2", bootId: "boot-s2-1", now: () => now,
      fetch: directFetch({ [peerHub.endpoint.url]: { sync: hub2, senderId: "bridge", isEnabled: () => true, report: hubReport } }),
    });
    await bridge2.merge({ server_time: new Date(now).toISOString(), providers: [account({ windows: [win(55)], checked_at: new Date(now - 5_000).toISOString() })] });
    await bridge1a.merge({ server_time: new Date(now).toISOString(), providers: [account({ windows: [win(92)], checked_at: new Date(now - 1_000).toISOString() })] });
    expect((await hub2.merge(hubReport())).providers[0]).toMatchObject({ windows: [{ used_percent: 92 }], read_on: "Srv 1" });

    now += 2_000;
    const bridge1b = new PeerUsageSync({
      peers: () => [peerHub], knownPeerIds: () => new Set(["hub"]), localName: () => "Srv 1", clientId: () => "client-srv-1", bootId: "boot-s1-2", now: () => now,
      fetch: directFetch({ [peerHub.endpoint.url]: { sync: hub2, senderId: "bridge", isEnabled: () => true, report: hubReport } }),
    });
    const s1bMerged = (await bridge1b.merge({ server_time: new Date(now).toISOString(), providers: [account({ windows: [win(18)], checked_at: new Date(now - 10_000).toISOString() })] })).providers[0]!;
    expect(s1bMerged).toMatchObject({ windows: [{ used_percent: 55 }], read_on: "Srv 2" });
    expect((await hub2.merge(hubReport())).providers[0]).toMatchObject({ windows: [{ used_percent: 55 }], read_on: "Srv 2" });

    // Case C: Mutual connection where Hub had ALSO polled PC A on boot-a-1 (stored in Hub's `peers` map);
    // PC A reboots to boot-a-2 and calls Hub BEFORE Hub polls PC A -> Hub evicts BOTH `received` and `peers` for boot-a-1!
    const peerA: UsagePeer = { id: "peer-a", name: "PC A", endpoint: { url: "http://127.0.0.1:41074", token: "tok-a" }, windowOnly: false };
    const hash = usageAccountHash("claude:acct-1");
    const mutualHub = new PeerUsageSync({
      peers: () => [peerA],
      knownPeerIds: () => new Set([peerA.id]),
      localName: () => "Hub",
      bootId: "boot-mhub-1",
      now: () => now,
      fetch: async () => Response.json({
        boot_id: "boot-ma-1",
        enabled: true,
        can_publish: false,
        matched: [hash],
        accepted: [],
        readings: [{ id: "claude", key_hash: hash, reading: { obs_id: "obs-ma-91", origin_pc: "PC A", age_ms: 1_000, plan: "max", windows: [win(91)] } }],
      } satisfies PeerUsageSyncResponse),
    });
    // Record device:peer-a on boot-ma-1 via inbound push AND via Hub's outbound poll of peer-a
    await mutualHub.handleSync(
      new Request("http://127.0.0.1/api/usage/peer", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ pc: "PC A", boot_id: "boot-ma-1", accounts: [{ id: "claude", key_hash: hash }] }),
      }),
      { senderId: "device:peer-a", isEnabled: () => true, report: async () => hubReport(), cachedReport: hubReport },
    );
    expect((await mutualHub.merge(hubReport())).providers[0]).toMatchObject({ windows: [{ used_percent: 91 }], read_on: "PC A" });
    // Now PC A restarts as boot-ma-2 and sends inbound discovery BEFORE Hub's next poll interval -> MUST NOT get 91% back!
    const afterMutualReboot = await mutualHub.handleSync(
      new Request("http://127.0.0.1/api/usage/peer", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ pc: "PC A", boot_id: "boot-ma-2", accounts: [{ id: "claude", key_hash: hash }] }),
      }),
      { senderId: "device:peer-a", isEnabled: () => true, report: async () => hubReport(), cachedReport: hubReport },
    );
    expect(afterMutualReboot.status).toBe(200);
    const mutualBody = (await afterMutualReboot.json()) as PeerUsageSyncResponse;
    expect(mutualBody.readings[0]?.reading.windows[0]?.used_percent).toBe(10);
  });

  it("refuses peer-triggered credential collection before invoking context.report when usage-removed.json is unreliable", async () => {
    const sync = new PeerUsageSync({ peers: () => [], localName: () => "Host", bootId: "boot-corrupt-1", now: () => START });
    let reportCalls = 0;
    const res = await sync.handleSync(
      new Request("http://127.0.0.1/api/usage/peer", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ pc: "Peer", accounts: [{ id: "claude", key_hash: usageAccountHash("claude:acct-1") }] }),
      }),
      {
        senderId: "bridge",
        isEnabled: () => true,
        excludedKeys: () => null,
        report: async () => { reportCalls++; return { providers: [account()] }; },
        cachedReport: () => ({ providers: [account()] }),
      },
    );
    expect(res.status).toBe(200);
    expect(reportCalls).toBe(0);
    expect(await res.json()).toEqual({
      boot_id: "boot-corrupt-1",
      enabled: true,
      warming: true,
      matched: [],
      accepted: [],
      readings: [],
    });
  });

  it("converges mixed-age individual windows on both ends of a one-way connection without steady-state re-pushes", async () => {
    let now = START;
    const sentRequests: PeerUsageSyncRequest[] = [];
    const peerB: UsagePeer = { id: "peer-b", name: "PC B", endpoint: { url: "http://127.0.0.1:41073", token: "tok-b" }, windowOnly: false };

    // PC B has NO reverse connection to PC A (pure one-way sync)
    const syncB = new PeerUsageSync({ peers: () => [], localName: () => "PC B", bootId: "boot-oneway-b", now: () => now });
    // PC B has newer parent (START) with fresh week=85% (START) and older supplemental session=25% (START - 5m)
    const reportB = (): UsageReport => ({
      server_time: new Date(now).toISOString(),
      providers: [account({
        checked_at: new Date(START).toISOString(),
        windows: [win(25, "session", null, START + 2 * HOUR, START - 5 * MINUTE), win(85, "week", null, START + 48 * HOUR)],
      })],
    });
    // PC A has older parent (START - 2m) with FRESHER session=60% (START - 2m) and older week=40% (START - 2m)
    const reportA = (): UsageReport => ({
      server_time: new Date(now).toISOString(),
      providers: [account({
        checked_at: new Date(START - 2 * MINUTE).toISOString(),
        windows: [win(60, "session", null, START + 2 * HOUR), win(40, "week", null, START + 48 * HOUR)],
      })],
    });

    const syncA = new PeerUsageSync({
      peers: () => [peerB],
      knownPeerIds: () => new Set([peerB.id]),
      localName: () => "PC A",
      clientId: () => "client-oneway-a",
      bootId: "boot-oneway-a",
      now: () => now,
      fetch: directFetch({
        [peerB.endpoint.url]: {
          sync: syncB,
          senderId: "bridge",
          isEnabled: () => true,
          report: reportB,
          onRequest: (req) => { sentRequests.push(req); },
        },
      }),
    });

    // Sync 1: Phase 1 pulls B's week=85%; Phase 2 pushes A's fresher session=60% even though A's parent is older!
    const mergedA = (await syncA.merge(reportA())).providers[0]!;
    const mergedB = (await syncB.merge(reportB())).providers[0]!;
    expect(sentRequests).toHaveLength(2);
    expect(sentRequests[0]!.accounts[0]?.reading).toBeUndefined();
    expect(sentRequests[1]!.accounts[0]?.reading).toBeDefined();

    // BOTH PC A and PC B converge to identical numbers: session=60%, week=85%
    expect(mergedA.windows.map((w) => [w.kind, w.used_percent])).toEqual([["session", 60], ["week", 85]]);
    expect(mergedB.windows.map((w) => [w.kind, w.used_percent])).toEqual([["session", 60], ["week", 85]]);
    expect(mergedB.windows[0]?.read_on).toBe("PC A");
    expect(mergedB.windows[1]?.read_on).toBeUndefined();

    // Sync 2 (steady state): ONLY 1 discovery POST, zero Phase 2 re-pushes
    sentRequests.length = 0;
    now += PEER_POLL_MS;
    await syncA.merge(reportA());
    expect(sentRequests).toHaveLength(1);
    expect(sentRequests[0]!.accounts[0]?.reading).toBeUndefined();
  });
});

describe("HTTP routes /api/usage and /api/usage/peer authorization and isolation", () => {
  const dirs: string[] = [];
  const servers: ReturnType<typeof createServer>[] = [];
  const closes: (() => void | Promise<void>)[] = [];

  afterEach(async () => {
    while (closes.length > 0) await closes.pop()!();
    while (servers.length > 0) await servers.pop()!.stop();
    while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
  });

  function fakeUsage(usedPercent: number, readAt: number, problem: ProviderUsage["problem"] = null): UsageService {
    const provider: UsageProvider = {
      id: "claude",
      async signIns() {
        return [{ source: "default", token: "tok", expiresAt: problem === "expired" ? readAt - 1000 : null, account: { id: "acct-1", label: "me@example.com" }, plan: "max" }];
      },
      async read() {
        return { plan: "max", windows: [win(usedPercent)] };
      },
    };
    const ctx: UsageContext = {
      home: "/unused", env: {}, platform: "linux", now: () => readAt,
      async fetch() { throw new Error("unexpected"); },
      async run() { return null; },
      async keychain() { return { status: "missing" }; },
      has: () => false,
    };
    return new UsageService(ctx, [provider]);
  }

  it("enforces bilateral showUsage opt-in, synchronizes two live HTTP servers over bridge auth, and refuses bridge GET /api/usage", async () => {
    const dirA = mkdtempSync(join(tmpdir(), "ovis-peer-usage-a-"));
    const dirB = mkdtempSync(join(tmpdir(), "ovis-peer-usage-b-"));
    dirs.push(dirA, dirB);
    const now = Date.now();
    const bridgeTokenB = "bridge-token-peer-b";
    let peerFetchCount = 0;

    const serverB = createServer({
      port: 0, hostname: "127.0.0.1", stateDir: dirB, token: "server-token-b", bridgeToken: bridgeTokenB,
      machines: false, sidecar: false, usage: fakeUsage(10, now - 30 * MINUTE, "expired"),
    });
    servers.push(serverB);
    serverB.context.services.preferences.set({ settings: { showUsage: true } });

    const peerSyncA = new PeerUsageSync({
      peers: () => [{ id: "peer-b", name: "Server B", endpoint: { url: `http://127.0.0.1:${serverB.port}`, token: bridgeTokenB }, windowOnly: false }],
      knownPeerIds: () => new Set(["peer-b"]),
      localName: () => "Server A",
      fetch: (url, init) => { peerFetchCount++; return fetch(url, init); },
    });
    const serverA = createServer({
      port: 0, hostname: "127.0.0.1", stateDir: dirA, token: "server-token-a", bridgeToken: "bridge-token-peer-a",
      machines: false, sidecar: false, usage: fakeUsage(73, now - MINUTE), peerUsageSync: peerSyncA,
    });
    servers.push(serverA);

    // Bridge token must NOT reach GET /api/usage
    const bridgeGetUsage = await fetch(`http://127.0.0.1:${serverB.port}/api/usage?providers=claude`, {
      headers: { authorization: `Bearer ${bridgeTokenB}` },
    });
    expect(bridgeGetUsage.status).toBe(401);

    // Bridge token CAN read consent-gated GET /api/usage/shared when showUsage is ON, and gets 403 when OFF
    const bridgeSharedOn = await fetch(`http://127.0.0.1:${serverB.port}/api/usage/shared?providers=claude`, {
      headers: { authorization: `Bearer ${bridgeTokenB}` },
    });
    expect(bridgeSharedOn.status).toBe(200);
    expect(((await bridgeSharedOn.json()) as UsageReport).providers[0]).toMatchObject({ key: "claude:acct-1", problem: "expired" });
    expect((await fetch(`http://127.0.0.1:${serverB.port}/api/usage/shared`, {
      method: "POST", headers: { authorization: `Bearer ${bridgeTokenB}` },
    })).status).toBe(401);
    serverB.context.services.preferences.set({ settings: { showUsage: false } });
    const bridgeSharedOff = await fetch(`http://127.0.0.1:${serverB.port}/api/usage/shared?providers=claude`, {
      headers: { authorization: `Bearer ${bridgeTokenB}` },
    });
    expect(bridgeSharedOff.status).toBe(403);
    expect(await bridgeSharedOff.json()).toMatchObject({ error: { code: "usage_disabled" } });
    serverB.context.services.preferences.set({ settings: { showUsage: true } });

    // Unauthenticated /api/usage/peer -> 401; missing x-herdr-machine -> 403
    expect((await fetch(`http://127.0.0.1:${serverB.port}/api/usage/peer`, { method: "POST", body: "{}" })).status).toBe(401);
    expect((await fetch(`http://127.0.0.1:${serverB.port}/api/usage/peer`, {
      method: "POST",
      headers: { authorization: `Bearer ${bridgeTokenB}`, "content-type": "application/json" },
      body: JSON.stringify({ pc: "Server A", accounts: [] }),
    })).status).toBe(403);

    // While Plan limits (showUsage) is OFF on Server A, GET /api/usage makes ZERO peer requests
    const resOff = await fetch(`http://127.0.0.1:${serverA.port}/api/usage?providers=claude`, {
      headers: { authorization: "Bearer server-token-a" },
    });
    expect(resOff.status).toBe(200);
    expect(((await resOff.json()) as UsageReport).providers[0]).toMatchObject({ key: "claude:acct-1", windows: [{ used_percent: 73 }] });
    expect(peerFetchCount).toBe(0);

    // Turning Plan limits ON on Server A enables bilateral peer exchange
    serverA.context.services.preferences.set({ settings: { showUsage: true } });
    const resA = await fetch(`http://127.0.0.1:${serverA.port}/api/usage?providers=claude`, {
      headers: { authorization: "Bearer server-token-a" },
    });
    expect(resA.status).toBe(200);
    expect(peerFetchCount).toBe(2); // Phase 1 discovery + Phase 2 confirmed push

    const resB = await fetch(`http://127.0.0.1:${serverB.port}/api/usage?providers=claude`, {
      headers: { authorization: "Bearer server-token-b" },
    });
    expect(resB.status).toBe(200);
    expect(((await resB.json()) as UsageReport).providers[0]).toMatchObject({
      key: "claude:acct-1",
      problem: "expired",
      windows: [{ used_percent: 73 }],
      read_on: "Server A",
    });
  });

  it("defers outbound and inbound peer sync when usage-removed.json is unreadable or damaged across subsequent requests", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ovis-peer-usage-unreadable-"));
    const dirDamaged = mkdtempSync(join(tmpdir(), "ovis-peer-usage-damaged-"));
    dirs.push(dir, dirDamaged);
    const now = Date.now();
    // 1. Directory at usage-removed.json throws EISDIR
    mkdirSync(join(dir, "usage-removed.json"));
    // 2. Malformed usage-removed.json gets set aside as .corrupt-* and MUST remain peer-ineligible on follow-up reads
    writeFileSync(join(dirDamaged, "usage-removed.json"), "{corrupt");
    let peerFetchCount = 0;

    const peerSync = new PeerUsageSync({
      peers: () => [{ id: "peer-x", name: "Peer X", endpoint: { url: "http://127.0.0.1:41999", token: "tok" }, windowOnly: false }],
      knownPeerIds: () => new Set(["peer-x"]),
      localName: () => "Host",
      fetch: async () => { peerFetchCount++; return new Response(null, { status: 200 }); },
    });
    const server = createServer({
      port: 0, hostname: "127.0.0.1", stateDir: dir, token: "", bridgeToken: "bridge-unreadable",
      machines: false, sidecar: false, usage: fakeUsage(50, now - MINUTE), peerUsageSync: peerSync,
    });
    const damagedServer = createServer({
      port: 0, hostname: "127.0.0.1", stateDir: dirDamaged, token: "", bridgeToken: "bridge-damaged",
      machines: false, sidecar: false, usage: fakeUsage(50, now - MINUTE), peerUsageSync: peerSync,
    });
    servers.push(server, damagedServer);
    server.context.services.preferences.set({ settings: { showUsage: true } });
    damagedServer.context.services.preferences.set({ settings: { showUsage: true } });

    expect((await fetch(`http://127.0.0.1:${server.port}/api/usage?providers=claude`)).status).toBe(200);
    // Damaged file: first request sets it aside; second request sees missing file + .corrupt-* backup -> STILL 0 peer fetches!
    expect((await fetch(`http://127.0.0.1:${damagedServer.port}/api/usage?providers=claude`)).status).toBe(200);
    expect((await fetch(`http://127.0.0.1:${damagedServer.port}/api/usage?providers=claude`)).status).toBe(200);
    expect(peerFetchCount).toBe(0);

    for (const [port, token] of [[server.port, "bridge-unreadable"], [damagedServer.port, "bridge-damaged"]] as const) {
      const inbound = await fetch(`http://127.0.0.1:${port}/api/usage/peer`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "x-herdr-machine": "1" },
        body: JSON.stringify({ pc: "Peer", accounts: [{ id: "claude", key_hash: usageAccountHash("claude:acct-1") }] }),
      });
      expect(inbound.status).toBe(200);
      expect(await inbound.json()).toMatchObject({ enabled: true, warming: true, matched: [], accepted: [], readings: [] });
    }
  });

  it("exposes windowOnly desktop PCs only to callers presenting windowSecret, never to ordinary loopback callers", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ovis-peer-usage-win-"));
    const dirPrivate = mkdtempSync(join(tmpdir(), "ovis-peer-usage-priv-"));
    dirs.push(dir, dirPrivate);
    const now = Date.now();
    const bridgePrivate = "bridge-private-pc";
    const windowSecret = "desktop-window-secret-1234";

    const privatePc = createServer({
      port: 0, hostname: "127.0.0.1", stateDir: dirPrivate, token: "priv-tok", bridgeToken: bridgePrivate,
      machines: false, sidecar: false, usage: fakeUsage(91, now - 10_000),
      peerUsageSync: new PeerUsageSync({ peers: () => [], localName: () => "Private Account PC" }),
    });
    servers.push(privatePc);
    privatePc.context.services.preferences.set({ settings: { showUsage: true } });

    const peerSync = new PeerUsageSync({
      peers: () => [{ id: "win-pc-1", name: "Private Account PC", endpoint: { url: `http://127.0.0.1:${privatePc.port}`, token: bridgePrivate }, windowOnly: true }],
      knownPeerIds: () => new Set(["win-pc-1"]),
      localName: () => "Desktop",
    });
    const host = createServer({
      port: 0, hostname: "127.0.0.1", stateDir: dir, token: "", windowSecret,
      machines: false, sidecar: false, usage: fakeUsage(20, now - 20 * MINUTE), peerUsageSync: peerSync,
    });
    servers.push(host);
    host.context.services.preferences.set({ settings: { showUsage: true } });

    const before = await (await fetch(`http://127.0.0.1:${host.port}/api/usage?providers=claude`)).json() as UsageReport;
    expect(before.providers[0]?.windows[0]?.used_percent).toBe(20);
    expect(before.providers[0]?.read_on).toBeUndefined();

    const cred = await (await fetch(`http://127.0.0.1:${host.port}/api/usage?providers=claude`, {
      headers: { [WINDOW_SECRET_HEADER]: windowSecret },
    })).json() as UsageReport;
    expect(cred.providers[0]).toMatchObject({ windows: [{ used_percent: 91 }], read_on: "Private Account PC" });

    const after = await (await fetch(`http://127.0.0.1:${host.port}/api/usage?providers=claude`)).json() as UsageReport;
    expect(after.providers[0]?.windows[0]?.used_percent).toBe(20);
    expect(after.providers[0]?.read_on).toBeUndefined();
  });

  it("pulls from a read-only direct-address peer (can_publish: false) without attempting Phase 2 pushes", async () => {
    const dirA = mkdtempSync(join(tmpdir(), "ovis-peer-ro-a-"));
    const dirB = mkdtempSync(join(tmpdir(), "ovis-peer-ro-b-"));
    dirs.push(dirA, dirB);
    const now = Date.now();
    let posts = 0;

    const serverB = createServer({
      port: 0, hostname: "127.0.0.1", stateDir: dirB, token: "", machines: false, sidecar: false,
      usage: fakeUsage(82, now - MINUTE),
      peerUsageSync: new PeerUsageSync({ peers: () => [], localName: () => "Server B" }),
    });
    servers.push(serverB);
    serverB.context.services.preferences.set({ settings: { showUsage: true } });

    // Pair as a direct-address PC (JSON token, ordinary drive credential -> can_publish: false)
    const pairRes = await fetch(`http://127.0.0.1:${serverB.port}/api/devices/pair`, {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify({ code: serverB.context.services.devices.startPairing().code, label: "Peer A", kind: "computer" }),
    });
    const { token: deviceToken } = (await pairRes.json()) as { token: string };

    // Forward sends `Authorization: Device <deviceToken>`, exactly as openAddressPcForward does
    const peerSyncA = new PeerUsageSync({
      peers: () => [{ id: "addr-b", name: "Server B", endpoint: { url: `http://127.0.0.1:${serverB.port}`, token: deviceToken }, windowOnly: false }],
      knownPeerIds: () => new Set(["addr-b"]),
      localName: () => "Server A",
      fetch: (url, init) => {
        posts++;
        const headers = new Headers(init.headers);
        headers.set("authorization", `Device ${deviceToken}`);
        return fetch(url, { ...init, headers });
      },
    });

    // Case 1: B is newer (82%) -> A pulls 82% in 1 POST
    const pulled = await peerSyncA.merge({ providers: [account({ windows: [win(10)], checked_at: new Date(now - 30 * MINUTE).toISOString() })] });
    expect(posts).toBe(1);
    expect(pulled.providers[0]).toMatchObject({ windows: [{ used_percent: 82 }], read_on: "Server B" });

    // Case 2: A is newer (95%) -> Phase 1 sees can_publish: false, skips Phase 2 (1 POST, no 403)
    const peerSyncA2 = new PeerUsageSync({
      peers: () => [{ id: "addr-b", name: "Server B", endpoint: { url: `http://127.0.0.1:${serverB.port}`, token: deviceToken }, windowOnly: false }],
      knownPeerIds: () => new Set(["addr-b"]),
      localName: () => "Server A",
      fetch: (url, init) => {
        posts++;
        const headers = new Headers(init.headers);
        headers.set("authorization", `Device ${deviceToken}`);
        return fetch(url, { ...init, headers });
      },
    });
    posts = 0;
    await peerSyncA2.merge({ providers: [account({ windows: [win(95)], checked_at: new Date(now).toISOString() })] });
    expect(posts).toBe(1);
  });

  it("authorizes managed SSH bridges and vouched peer PCs for publish, while limiting paired browsers/devices/account rows to read-only opaque pulls", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ovis-peer-usage-auth-"));
    const dirManaged = mkdtempSync(join(tmpdir(), "ovis-peer-usage-managed-"));
    const dirVouched = mkdtempSync(join(tmpdir(), "ovis-peer-usage-vouched-"));
    dirs.push(dir, dirManaged, dirVouched);
    const now = Date.now();
    const hash = usageAccountHash("claude:acct-1");
    const discoveryBody = JSON.stringify({ pc: "Peer", boot_id: "peer-auth-1", accounts: [{ id: "claude", key_hash: hash }] });
    const pushBody = JSON.stringify({
      pc: "Peer",
      boot_id: "peer-auth-1",
      accounts: [{ id: "claude", key_hash: hash, reading: { obs_id: "obs-push-test1", origin_pc: "Peer", age_ms: 1_000, plan: "max", windows: [win(84)] } }],
    });

    const server = createServer({ port: 0, hostname: "127.0.0.1", stateDir: dir, token: "", machines: false, sidecar: false, usage: fakeUsage(20, now - 10 * MINUTE) });
    servers.push(server);
    server.context.services.preferences.set({ settings: { showUsage: true } });
    const { devices } = server.context.services;

    // 1. Ordinary local/open caller -> 403
    expect((await fetch(`http://127.0.0.1:${server.port}/api/usage/peer`, {
      method: "POST", headers: { "content-type": "application/json", "x-herdr-machine": "1" }, body: discoveryBody,
    })).status).toBe(403);

    // 2. Watch-only non-vouched browser -> 403 even on discovery
    const watchPaired = devices.pair(devices.startPairing().code, "Watcher Browser", "watch", Date.now(), [], false, "computer");
    if (!watchPaired) throw new Error("Failed to pair watch browser");
    expect((await fetch(`http://127.0.0.1:${server.port}/api/usage/peer`, {
      method: "POST",
      headers: { authorization: `Device ${watchPaired.token}`, "content-type": "application/json", "x-herdr-machine": "1" },
      body: discoveryBody,
    })).status).toBe(403);

    // 3. Driving desktop Chrome browser (cookie-paired, kind: "computer"): read-only pull OK (can_publish: false), push REFUSED 403
    const browserPairRes = await fetch(`http://127.0.0.1:${server.port}/api/devices/pair`, {
      method: "POST",
      headers: { "content-type": "application/json", "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/120.0.0.0" },
      body: JSON.stringify({ code: devices.startPairing().code, label: "MacBook Chrome" }),
    });
    expect(browserPairRes.status).toBe(204);
    const browserCookie = browserPairRes.headers.getSetCookie().find((c) => c.startsWith("ovis_device="))?.split(";")[0]!;
    const browserPull = await fetch(`http://127.0.0.1:${server.port}/api/usage/peer`, {
      method: "POST",
      headers: { cookie: browserCookie, "content-type": "application/json", "x-herdr-machine": "1" },
      body: discoveryBody,
    });
    expect(browserPull.status).toBe(200);
    expect(await browserPull.json()).toMatchObject({ enabled: true, can_publish: false, matched: [hash] });
    expect((await fetch(`http://127.0.0.1:${server.port}/api/usage/peer`, {
      method: "POST",
      headers: { cookie: browserCookie, "content-type": "application/json", "x-herdr-machine": "1" },
      body: pushBody,
    })).status).toBe(403);

    // 4. Direct-address PC (pre-upgrade or fresh JSON-token pairing, even if sending peer_pc: true): works via read-only pull, cannot publish
    const addressPairRes = await fetch(`http://127.0.0.1:${server.port}/api/devices/pair`, {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify({ code: devices.startPairing().code, label: "Workstation", kind: "computer", peer_pc: true }),
    });
    expect(addressPairRes.status).toBe(200);
    const { token: addressToken } = (await addressPairRes.json()) as { token: string };
    const addressPull = await fetch(`http://127.0.0.1:${server.port}/api/usage/peer`, {
      method: "POST",
      headers: { authorization: `Device ${addressToken}`, "content-type": "application/json", "x-herdr-machine": "1" },
      body: discoveryBody,
    });
    expect(addressPull.status).toBe(200);
    expect(await addressPull.json()).toMatchObject({ enabled: true, can_publish: false, matched: [hash] });
    expect((await fetch(`http://127.0.0.1:${server.port}/api/usage/peer`, {
      method: "POST",
      headers: { authorization: `Device ${addressToken}`, "content-type": "application/json", "x-herdr-machine": "1" },
      body: pushBody,
    })).status).toBe(403);

    // 5. Account-joined relay row (phone or openAccountPc window tunnel): read-only pull OK (can_publish: false), push REFUSED 403
    // the stand-in usage, as every other server here: the real one reads this machine's own sign-ins
    const { fixture, device, serverId } = await createListedPc((close) => closes.push(close), undefined, undefined, { usage: fakeUsage(20, now - 10 * MINUTE) });
    fixture.app.context.services.preferences.set({ settings: { showUsage: true } });
    const listedCtx: ServerContext = {
      ...fixture.app.context,
      peer: { kind: "relay", device: { id: device.id, label: "Phone", role: "drive" }, key: device.publicKey, sessionId: "test", serverId },
      timeout() {}, requestIP: () => null, upgrade: () => false,
    };
    const listedPull = await handleRequest(new Request("https://relay.ovis.invalid/api/usage/peer", {
      method: "POST", headers: { "content-type": "application/json", "x-herdr-machine": "1" }, body: discoveryBody,
    }), listedCtx);
    expect(listedPull?.status).toBe(200);
    expect(await listedPull?.json()).toMatchObject({ enabled: true, can_publish: false });
    const listedPush = await handleRequest(new Request("https://relay.ovis.invalid/api/usage/peer", {
      method: "POST", headers: { "content-type": "application/json", "x-herdr-machine": "1" }, body: pushBody,
    }), listedCtx);
    expect(listedPush?.status).toBe(403);
    expect(await listedPush?.json()).toMatchObject({ error: { code: "forbidden" } });

    // 6. Managed SSH / hc bridge (`bridgeOnly: true`) requires explicit `showUsage: true` opt-in before collecting or accepting pushes
    const managedToken = "managed-ssh-descriptor-token";
    let managedReads = 0;
    const managedUsage = new UsageService({
      home: "/unused", env: {}, platform: "linux", now: () => now - 10 * MINUTE,
      async fetch() { throw new Error("unexpected"); },
      async run() { return null; },
      async keychain() { return { status: "missing" }; },
      has: () => false,
    }, [{
      id: "claude",
      async signIns() { managedReads++; return [{ source: "default", token: "tok", expiresAt: null, account: { id: "acct-1", label: "me@example.com" }, plan: "max" }]; },
      async read() { return { plan: "max", windows: [win(20)] }; },
    }]);
    const managedBridge = createServer({
      port: 0, hostname: "127.0.0.1", stateDir: dirManaged, token: managedToken,
      machines: false, bridgeOnly: true, sidecar: false, usage: managedUsage,
    });
    servers.push(managedBridge);
    // Fresh bridge preferences (showUsage unset): MUST return enabled=false with ZERO credential discovery or reads
    const managedFresh = await fetch(`http://127.0.0.1:${managedBridge.port}/api/usage/peer`, {
      method: "POST",
      headers: { authorization: `Bearer ${managedToken}`, "content-type": "application/json", "x-herdr-machine": "1" },
      body: discoveryBody,
    });
    expect(managedFresh.status).toBe(200);
    expect(await managedFresh.json()).toMatchObject({ enabled: false, matched: [], accepted: [], readings: [] });
    expect(managedReads).toBe(0);
    // Once Plan limits is explicitly enabled on the managed bridge, full bidirectional publish succeeds
    managedBridge.context.services.preferences.set({ settings: { showUsage: true } });
    const managedPush = await fetch(`http://127.0.0.1:${managedBridge.port}/api/usage/peer`, {
      method: "POST",
      headers: { authorization: `Bearer ${managedToken}`, "content-type": "application/json", "x-herdr-machine": "1" },
      body: pushBody,
    });
    expect(managedPush.status).toBe(200);
    expect(await managedPush.json()).toMatchObject({ enabled: true, matched: [hash], accepted: [hash] });

    // 7. Vouched peer PC (relay row: role "watch", relay_public_key, member_approved_in, origin.how "digits") -> full bidirectional publish (200)
    const vouchedKeyPair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
    const vouchedSpki = Buffer.from(await crypto.subtle.exportKey("spki", vouchedKeyPair.publicKey)).toString("base64url");
    writeFileSync(join(dirVouched, "devices.json"), JSON.stringify({
      gate_closed_at: new Date(now).toISOString(),
      devices: [{
        id: "aaaaaaaaaaaaaaaa",
        label: "Vouched PC",
        role: "watch",
        kind: "computer",
        token_hash: createHash("sha256").update("unused-relay-row-token").digest("hex"),
        relay_public_key: vouchedSpki,
        created_at: new Date(now).toISOString(),
        last_seen_at: null,
        member_approved_in: "acct_1",
        origin: { admit_no: 1, from: "remote", how: "digits", by: null, at: new Date(now).toISOString() },
      }],
    }), { mode: 0o600 });
    const vouchedServer = createServer({
      port: 0, hostname: "127.0.0.1", stateDir: dirVouched, token: "",
      machines: false, sidecar: false, usage: fakeUsage(20, now - 10 * MINUTE),
    });
    servers.push(vouchedServer);
    vouchedServer.context.services.preferences.set({ settings: { showUsage: true } });
    const vouchedCtx: ServerContext = {
      ...vouchedServer.context,
      peer: { kind: "relay", device: { id: "aaaaaaaaaaaaaaaa", label: "Vouched PC", role: "watch" }, key: vouchedSpki, sessionId: "vouched-sess", serverId: "s".repeat(64) },
      timeout() {}, requestIP: () => null, upgrade: () => false,
    };
    const vouchedPush = await handleRequest(new Request("https://relay.ovis.invalid/api/usage/peer", {
      method: "POST",
      headers: { "content-type": "application/json", "x-herdr-machine": "1" },
      body: pushBody,
    }), vouchedCtx);
    expect(vouchedPush?.status).toBe(200);
    expect(await vouchedPush?.json()).toMatchObject({ enabled: true, matched: [hash], accepted: [hash] });

    // 8. Unproved generic digit-comparison session referencing the same vouched row (`key: ""`) or a mismatched key -> REFUSED 403
    for (const unprovedKey of ["", "wrong-spki-not-matching-row"]) {
      const unprovedCtx: ServerContext = {
        ...vouchedServer.context,
        peer: { kind: "relay", device: { id: "aaaaaaaaaaaaaaaa", label: "Vouched PC", role: "watch" }, key: unprovedKey, sessionId: "unproved-sess", serverId: "s".repeat(64) },
        timeout() {}, requestIP: () => null, upgrade: () => false,
      };
      const unprovedDiscovery = await handleRequest(new Request("https://relay.ovis.invalid/api/usage/peer", {
        method: "POST",
        headers: { "content-type": "application/json", "x-herdr-machine": "1" },
        body: discoveryBody,
      }), unprovedCtx);
      expect(unprovedDiscovery?.status).toBe(403);
      const unprovedPush = await handleRequest(new Request("https://relay.ovis.invalid/api/usage/peer", {
        method: "POST",
        headers: { "content-type": "application/json", "x-herdr-machine": "1" },
        body: pushBody,
      }), unprovedCtx);
      expect(unprovedPush?.status).toBe(403);
    }
  });

  it("preserves hidden legacy grok:default slots across upgrade, migrates usageHidden, and never shares them with peers", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ovis-peer-usage-grok-"));
    const home = join(dir, "home");
    const stateDir = join(dir, "state");
    dirs.push(dir);
    mkdirSync(join(home, ".grok"), { recursive: true });
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(join(home, ".grok", "auth.json"), JSON.stringify({ default: { key: "tok-g" } }));
    writeFileSync(join(stateDir, "preferences.json"), JSON.stringify({ revision: 1, settings: { showUsage: true, usageHidden: ["grok:default"] } }));

    let grokCalls = 0;
    let peerCalls = 0;
    const grokProvider = USAGE_PROVIDERS.find((p) => p.id === "grok")!;
    const ctx: UsageContext = {
      home, env: {}, platform: "linux", now: () => START,
      async fetch() { grokCalls++; return Response.json({ config: { creditUsagePercent: 99, currentPeriod: { type: "USAGE_PERIOD_TYPE_WEEKLY" } } }); },
      async run() { return null; },
      async keychain() { return { status: "missing" }; },
      has: () => false,
    };
    const peerSync = new PeerUsageSync({
      peers: () => [{ id: "peer-1", name: "Peer", endpoint: { url: "http://127.0.0.1:41998", token: "tok" }, windowOnly: false }],
      knownPeerIds: () => new Set(["peer-1"]),
      localName: () => "Host",
      fetch: async () => { peerCalls++; return new Response(null, { status: 200 }); },
    });
    const server = createServer({
      port: 0, hostname: "127.0.0.1", stateDir, token: "",
      machines: false, sidecar: false, usage: new UsageService(ctx, [grokProvider]), peerUsageSync: peerSync,
    });
    servers.push(server);

    const res = await fetch(`http://127.0.0.1:${server.port}/api/usage?providers=grok`);
    expect(res.status).toBe(200);
    const report = (await res.json()) as UsageReport;
    const expectedKey = legacyGrokPlaceKey("grok:default")!;
    expect(grokCalls).toBe(0);
    expect(peerCalls).toBe(0);
    expect(report.providers).toEqual([{ id: "grok", key: expectedKey, account: null, plan: null, windows: [], problem: null, checked_at: null }]);
    expect(server.context.services.preferences.get().settings.usageHidden).toEqual([expectedKey]);
  });

  it("preserves legacy workspace-only codex:<workspace> hiding across sibling and later homes while allowing per-home un-hide", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ovis-peer-usage-codex-legacy-"));
    const home = join(dir, "home");
    const stateDir = join(dir, "state");
    dirs.push(dir);
    mkdirSync(join(home, ".codex-a"), { recursive: true });
    mkdirSync(join(home, ".codex-b"), { recursive: true });
    mkdirSync(stateDir, { recursive: true });
    let now = START;
    const makeJwt = (subTag: string) => ["e30", Buffer.from(JSON.stringify({ exp: START / 1000 + 3600, jti: subTag, "https://api.openai.com/auth": { chatgpt_plan_type: "team", chatgpt_account_id: "ws-shared" } })).toString("base64url"), "sig"].join(".");
    const tokA = makeJwt("tok-a");
    const tokB = makeJwt("tok-b");
    const tokC = makeJwt("tok-c");
    writeFileSync(join(home, ".codex-a", "auth.json"), JSON.stringify({ tokens: { access_token: tokA, account_id: "ws-shared" } }));
    writeFileSync(join(home, ".codex-b", "auth.json"), JSON.stringify({ tokens: { access_token: tokB, account_id: "ws-shared" } }));
    writeFileSync(join(stateDir, "preferences.json"), JSON.stringify({ revision: 1, settings: { showUsage: true, usageHidden: ["codex:ws-shared"] } }));

    const askedTokens: string[] = [];
    let peerCalls = 0;
    const codexProvider = USAGE_PROVIDERS.find((p) => p.id === "codex")!;
    const ctx: UsageContext = {
      home, env: {}, platform: "linux", now: () => now,
      async fetch(_url, init) {
        askedTokens.push(new Headers(init.headers).get("authorization") ?? "");
        return Response.json({ plan_type: "team", rate_limit: { primary_window: { used_percent: 33, limit_window_seconds: 18_000, reset_at: START / 1000 + 3600 } } });
      },
      async run() { return null; },
      async keychain() { return { status: "missing" }; },
      has: () => false,
    };
    const peerSync = new PeerUsageSync({
      peers: () => [{ id: "peer-1", name: "Peer", endpoint: { url: "http://127.0.0.1:41997", token: "tok" }, windowOnly: false }],
      knownPeerIds: () => new Set(["peer-1"]),
      localName: () => "Host",
      fetch: async () => { peerCalls++; return new Response(null, { status: 200 }); },
    });
    const server = createServer({
      port: 0, hostname: "127.0.0.1", stateDir, token: "",
      machines: false, sidecar: false, usage: new UsageService(ctx, [codexProvider]), peerUsageSync: peerSync,
    });
    servers.push(server);

    // 1. Initial read: BOTH sibling homes are skipped (0 API calls), legacy key is preserved, and BOTH places are added to usageHidden
    const res1 = await fetch(`http://127.0.0.1:${server.port}/api/usage?providers=codex`);
    expect(res1.status).toBe(200);
    const report1 = (await res1.json()) as UsageReport;
    expect(askedTokens).toEqual([]);
    expect(peerCalls).toBe(0);
    expect(report1.providers).toHaveLength(2);
    const [placeA, placeB] = report1.providers.map((p) => p.key);
    expect(placeA).toMatch(/^codex@[0-9a-f]{12}$/);
    expect(placeB).toMatch(/^codex@[0-9a-f]{12}$/);
    expect(placeA).not.toBe(placeB);
    expect(server.context.services.preferences.get().settings.usageHidden).toEqual(["codex:ws-shared", placeA!, placeB!]);

    // 2. Follow-up read after migration STILL queries neither sibling
    now += 60_000;
    expect((await fetch(`http://127.0.0.1:${server.port}/api/usage?providers=codex&refresh=1`)).status).toBe(200);
    expect(askedTokens).toEqual([]);

    // 3. Add a THIRD Codex home in the same workspace later and un-hide ONLY placeA:
    // PUT /api/preferences immediately reads ONLY placeA (1 API call), skipping BOTH sibling placeB AND newly-discovered placeC,
    // and GET /api/usage expands placeC into usageHidden while leaving placeA un-hidden!
    mkdirSync(join(home, ".codex-c"), { recursive: true });
    writeFileSync(join(home, ".codex-c", "auth.json"), JSON.stringify({ tokens: { access_token: tokC, account_id: "ws-shared" } }));
    const unhideRes = await fetch(`http://127.0.0.1:${server.port}/api/preferences`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ settings: { usageHidden: ["codex:ws-shared", placeB!] } }),
    });
    expect(unhideRes.status).toBe(200);
    const res3 = await fetch(`http://127.0.0.1:${server.port}/api/usage?providers=codex`);
    expect(res3.status).toBe(200);
    const report3 = (await res3.json()) as UsageReport;
    const placeC = report3.providers.map((p) => p.key).find((k) => k !== placeA && k !== placeB)!;
    expect(placeC).toMatch(/^codex@[0-9a-f]{12}$/);
    expect(askedTokens).toEqual([`Bearer ${tokA}`]);
    expect(report3.providers.find((p) => p.key === placeA)?.windows.length).toBeGreaterThan(0);
    expect(report3.providers.find((p) => p.key === placeB)?.windows).toEqual([]);
    expect(report3.providers.find((p) => p.key === placeC)?.windows).toEqual([]);
    expect(server.context.services.preferences.get().settings.usageHidden).toEqual(["codex:ws-shared", placeB!, placeC]);

    // 4. Cold server restart: on the VERY FIRST report before aliases are populated, placeA is still polled
    // while placeB and placeC stay skipped (0 API calls for B or C)!
    askedTokens.length = 0;
    const restarted = createServer({
      port: 0, hostname: "127.0.0.1", stateDir, token: "",
      machines: false, sidecar: false, usage: new UsageService(ctx, [codexProvider]), peerUsageSync: peerSync,
    });
    servers.push(restarted);
    const res4 = await fetch(`http://127.0.0.1:${restarted.port}/api/usage?providers=codex`);
    expect(res4.status).toBe(200);
    const report4 = (await res4.json()) as UsageReport;
    expect(askedTokens).toEqual([`Bearer ${tokA}`]);
    expect(report4.providers.find((p) => p.key === placeA)?.windows.length).toBeGreaterThan(0);
    expect(report4.providers.find((p) => p.key === placeB)?.windows).toEqual([]);
    expect(report4.providers.find((p) => p.key === placeC)?.windows).toEqual([]);
  });
});
