import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HealthAuth } from "../../../../packages/protocol/protocol.ts";
import type { TailnetNodesAnswer } from "../../../../packages/protocol/tailnet-nodes.ts";
import { exportAccountKey, newRecordId } from "../../../../packages/crypto/account-records.ts";
import { PcAccountState } from "../../account/pc-binding.ts";
import { bounded, deferred } from "../../relay/test-helpers.ts";
import { DeviceStore } from "./devices.ts";
import { createServer } from "../../index.ts";
import { privateStateFs } from "../../platform/private-state.ts";
import { handleTailnetNodeRequest, mergeTailnetNodes, TAILNET_NODES_FILE, tailnetNodeGate, TailnetNodes } from "./tailnet-nodes.ts";
import { parseWhois, TailnetIdentitySource } from "./tailscale.ts";

const OWNER = "owner@example.com";
const STATUS = JSON.stringify({ BackendState: "Running", Self: { DNSName: "pc.example.ts.net.", UserID: 7, TailscaleIPs: ["100.100.100.100"] }, User: { "7": { LoginName: OWNER } } });
/** the owner's nodes as `tailscale whois --json` names them, by tailnet address: never the real CLI */
const NODES: Record<string, { id: string; name: string; login: string }> = {
  "100.64.0.9": { id: "nPhone1CNTRL", name: "pixel", login: OWNER },
  "100.64.0.10": { id: "nTablet2CNTRL", name: "ipad", login: OWNER },
  "100.64.0.11": { id: "nLaptop3CNTRL", name: "laptop", login: OWNER },
  // a node that carries an ACL tag: whois names no user, and Serve sends no Tailscale-User-Login
  "100.64.0.12": { id: "nTagged4CNTRL", name: "tagged-phone", login: "tagged-devices" },
};
const whoisJson = (address: string) => {
  const node = NODES[address];
  return node === undefined ? null : JSON.stringify({ Node: { StableID: node.id, ComputedName: node.name, Name: `${node.name}.example.ts.net.` }, UserProfile: { LoginName: node.login } });
};
const guard = { "content-type": "application/json", "x-herdr-machine": "1" };
type Over = (address: string, extra?: Record<string, string>) => Record<string, string>;
const over: Over = (address, extra = {}) => ({ "x-forwarded-for": address, "tailscale-user-login": OWNER, ...extra });
const tagged: Over = (address, extra = {}) => ({ "x-forwarded-for": address, ...extra });

const dirs: string[] = [];
const servers: ReturnType<typeof createServer>[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await server.stop();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const stateDir = (name: string) => { const dir = mkdtempSync(join(tmpdir(), `ovis-tailnet-${name}-`)); dirs.push(dir); return dir; };

function start(dir: string) {
  const server = createServer({ port: 0, stateDir: dir, tailscaleOwner: OWNER, tailnet: new TailnetIdentitySource(async () => STATUS, async (address) => whoisJson(address)) });
  servers.push(server);
  const base = `http://127.0.0.1:${server.port}`;
  const auth = async (headers: Record<string, string> = {}) => ((await (await fetch(`${base}/api/health?scope=bridge`, { headers })).json()) as { auth: HealthAuth }).auth;
  const nodes = async (headers: Record<string, string> = {}) => fetch(`${base}/api/devices/tailnet-nodes`, { headers });
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) => fetch(`${base}${path}`, { method: "POST", headers: { ...guard, ...headers }, body: JSON.stringify(body) });
  /** a device paired with a code from this PC; its own credential then arrives over the tailnet from `address` */
  const pair = async (address: string, via = over) => {
    const { code } = (await (await post("/api/devices/pair/start", {})).json()) as { code: string };
    const paired = await fetch(`${base}/api/devices/pair`, { method: "POST", headers: { ...guard, accept: "application/json" }, body: JSON.stringify({ code, label: "Phone" }) });
    const { token } = (await paired.json()) as { token: string };
    const credential = { authorization: `Device ${token}` };
    expect(await auth(via(address, credential))).toMatchObject({ authenticated: true, via: "device" });
    const list = (await (await fetch(`${base}/api/devices`)).json()) as { devices: { id: string }[] };
    return { id: list.devices.at(-1)!.id, credential };
  };
  return { server, base, auth, nodes, post, pair };
}

describe("owner decision #13: a device removed on the PC stays out over Tailscale", () => {
  it.each([["named", "100.64.0.9"], ["that cannot be named", "100.64.0.99"]])("pairs no node %s by its login when a block lands while its request is on the way", async (_, address) => {
    const pc = start(stateDir("late-block"));
    const { tailnetNodes, devices } = pc.server.context.services;
    const headers = over(address, { ...guard, accept: "application/json" });
    const admitted = deferred<void>(), body = deferred<void>();
    // the handler reads the body only once the request was let in
    using reads = spyOn(Request.prototype, "json").mockImplementation(async () => { admitted.resolve(); await body.promise; return { label: "Laptop" }; });
    const asked = fetch(`${pc.base}/api/devices/pair`, { method: "POST", headers, body: "{}" });
    await bounded(admitted.promise);
    devices.keepOutTailnetNodes([{ id: "nPhone1CNTRL" }]);
    body.resolve();
    expect((await asked).status).toBe(400);
    expect(reads).toHaveBeenCalledTimes(1);
    expect(devices.list(null)).toEqual([]);
    expect(tailnetNodes.isBlocked("nPhone1CNTRL")).toBe(true);
  });

  it("keeps a removed row's node out, asks this PC's own window, and Allow lets it in again; another node is in as today", async () => {
    const dir = stateDir("remove");
    const pc = start(dir);
    const phone = await pc.pair("100.64.0.9");
    // the row recorded the node its own credential came from
    expect(JSON.parse(readFileSync(join(dir, "devices.json"), "utf8")).devices[0].tailnet_nodes).toEqual(["nPhone1CNTRL"]);
    expect((await fetch(`${pc.base}/api/devices/${phone.id}`, { method: "DELETE", headers: guard })).status).toBe(204);

    // the same node, by the owner's login alone: no grant, and the card names it
    expect(await pc.auth(over("100.64.0.9"))).toMatchObject({ authenticated: false, reason: "tailnet_blocked" });
    expect((await fetch(`${pc.base}/api/session`, { headers: over("100.64.0.9") })).status).toBe(401);
    const card = (await (await pc.nodes()).json()) as TailnetNodesAnswer;
    expect(card.pending).toMatchObject({ id: "nPhone1CNTRL", hostname: "pixel", login: OWNER });
    expect(card.nodes.find((node) => node.id === "nPhone1CNTRL")).toMatchObject({ blocked: true, rows: [] });

    // a different node of the owner gets in as today, but is no own window: it neither reads nor answers the card
    expect(await pc.auth(over("100.64.0.10"))).toMatchObject({ authenticated: true, via: "tailscale" });
    expect((await pc.nodes(over("100.64.0.10"))).status).toBe(403);
    // the new screens tell of it in the same window alone
    const told = async (headers: Record<string, string> = {}) => ((await (await fetch(`${pc.base}/v1/notices`, { headers })).json()) as { waits?: unknown }).waits;
    expect([await told(), await told(over("100.64.0.10"))]).toEqual([{ id: "nPhone1CNTRL", name: "pixel" }, undefined]);
    const fromTablet = await pc.post("/api/devices/tailnet-nodes/answer", { id: "nPhone1CNTRL", decision: "allow" }, over("100.64.0.10"));
    expect([fromTablet.status, ((await fromTablet.json()) as { error: { code: string } }).error.code]).toEqual([403, "local_required"]);
    expect(await pc.auth(over("100.64.0.9"))).toMatchObject({ authenticated: false, reason: "tailnet_blocked" });

    // Allow, on this PC's own window: in again
    expect((await pc.post("/api/devices/tailnet-nodes/answer", { id: "nPhone1CNTRL", decision: "allow" })).status).toBe(200);
    expect(await pc.auth(over("100.64.0.9"))).toMatchObject({ authenticated: true, via: "tailscale" });
  });

  it("Decline keeps the node out, and the block survives a restart", async () => {
    const dir = stateDir("restart");
    const first = start(dir);
    const phone = await first.pair("100.64.0.9");
    expect((await fetch(`${first.base}/api/devices/${phone.id}`, { method: "DELETE", headers: guard })).status).toBe(204);
    expect(await first.auth(over("100.64.0.9"))).toMatchObject({ authenticated: false, reason: "tailnet_blocked" });
    expect((await first.post("/api/devices/tailnet-nodes/answer", { id: "nPhone1CNTRL", decision: "decline" })).status).toBe(200);
    expect(await first.auth(over("100.64.0.9"))).toMatchObject({ authenticated: false, reason: "tailnet_blocked" });
    await first.server.stop();

    const again = start(dir);
    expect(await again.auth(over("100.64.0.9"))).toMatchObject({ authenticated: false, reason: "tailnet_blocked" });
    expect(await again.auth(over("100.64.0.10"))).toMatchObject({ authenticated: true, via: "tailscale" });
  });

  it("Revoke all keeps every node seen so far out; a node never seen gets in as before", async () => {
    const pc = start(stateDir("revoke-all"));
    await pc.pair("100.64.0.9");
    expect(await pc.auth(over("100.64.0.10"))).toMatchObject({ authenticated: true, via: "tailscale" });
    expect((await pc.post("/api/devices/revoke-all", {})).status).toBe(200);
    expect(await pc.auth(over("100.64.0.9"))).toMatchObject({ authenticated: false, reason: "tailnet_blocked" });
    expect(await pc.auth(over("100.64.0.10"))).toMatchObject({ authenticated: false, reason: "tailnet_blocked" });
    expect(await pc.auth(over("100.64.0.11"))).toMatchObject({ authenticated: true, via: "tailscale" });
  });

  it("closes a live tailnet socket the moment its node is blocked from the dialog, and no other node's", async () => {
    const pc = start(stateDir("live"));
    const open = async (address: string) => {
      expect(await pc.auth(over(address))).toMatchObject({ authenticated: true, via: "tailscale" });
      const socket = new WebSocket(`${pc.base.replace("http", "ws")}/ws`, { headers: over(address) } as unknown as string[]);
      await bounded(new Promise((resolve, reject) => { socket.addEventListener("open", resolve, { once: true }); socket.addEventListener("close", reject, { once: true }); }), 5000);
      return socket;
    };
    const tablet = await open("100.64.0.10");
    const laptop = await open("100.64.0.11");
    const closed = new Promise<CloseEvent>((resolve) => tablet.addEventListener("close", resolve, { once: true }));
    try {
      expect((await pc.post("/api/devices/tailnet-nodes/block", { ids: ["nTablet2CNTRL"] })).status).toBe(200);
      const event = await bounded(closed, 5000);
      expect([event.code, event.reason]).toEqual([1008, "Device access revoked"]);
      expect(laptop.readyState).toBe(WebSocket.OPEN);
    } finally { tablet.close(); laptop.close(); }
  });

  it.each([["by the owner's login", over], ["tagged", tagged]] as const)("pairing a removed device again with a code lets its node (%s) back in after restart (#5022)", async (_, via) => {
    const dir = stateDir("repair");
    const pc = start(dir);
    const address = via === over ? "100.64.0.9" : "100.64.0.12";
    const id = NODES[address]!.id;
    const removed = await pc.pair(address, via);
    const earlier = await pc.pair(address, via);
    expect((await fetch(`${pc.base}/api/devices/${removed.id}`, { method: "DELETE", headers: guard })).status).toBe(204);
    // the block is stamped before the answer: a pairing in its millisecond counts as before it, so the next one comes later
    const blockedBy = Date.now();

    // a row of that node paired before the removal stays out, on HTTP and on its stream alike, and the card asks
    expect(await pc.auth(via(address, earlier.credential))).toMatchObject({ authenticated: false, reason: "tailnet_blocked" });
    expect((await fetch(`${pc.base}/ws`, { headers: via(address, earlier.credential) })).status).toBe(401);
    expect(((await (await pc.nodes()).json()) as TailnetNodesAnswer).pending).toMatchObject({ id });

    // paired again with a code, after the block's millisecond: the node's block is lifted and its stream stays open
    const deadline = performance.now() + 1000;
    while (Date.now() <= blockedBy && performance.now() < deadline) { /* the clock reaches the next millisecond */ }
    const again = await pc.pair(address, via);
    const socket = new WebSocket(`${pc.base.replace("http", "ws")}/ws`, { headers: via(address, again.credential) } as unknown as string[]);
    try {
      const first = await bounded(new Promise<string>((resolve) => {
        socket.addEventListener("message", () => resolve("message"), { once: true });
        socket.addEventListener("close", (event) => resolve(`closed ${event.code}`), { once: true });
      }), 5000);
      expect(first).toBe("message");
    } finally { socket.close(); }
    const view = (await (await pc.nodes()).json()) as TailnetNodesAnswer;
    expect([view.pending, view.nodes.find((node) => node.id === id)?.blocked]).toEqual([null, false]);
    expect(await pc.auth(via(address, earlier.credential))).toMatchObject({ authenticated: true, via: "device" });
    await pc.server.stop();
    expect(await start(dir).auth(via(address, again.credential))).toMatchObject({ authenticated: true, via: "device" });
  });

  it("the removal dialog blocks a node that never had a row, and only a node this PC has seen", async () => {
    const pc = start(stateDir("dialog"));
    expect(await pc.auth(over("100.64.0.10"))).toMatchObject({ authenticated: true, via: "tailscale" });
    expect((await pc.post("/api/devices/tailnet-nodes/block", { ids: ["nUnknown9CNTRL"] })).status).toBe(404);
    expect((await pc.post("/api/devices/tailnet-nodes/block", { ids: ["nTablet2CNTRL"] }, over("100.64.0.11"))).status).toBe(403);
    expect((await pc.post("/api/devices/tailnet-nodes/block", { ids: ["nTablet2CNTRL"] })).status).toBe(200);
    expect(await pc.auth(over("100.64.0.10"))).toMatchObject({ authenticated: false, reason: "tailnet_blocked" });
  });
});

describe("the tailnet node list", () => {
  const view = (nodes: TailnetNodes) => nodes.list(() => []).map(({ id, blocked }) => [id, blocked]);

  it("refuses an Allow while the lock stands, and any request from a window that is not this PC's own", async () => {
    const dir = stateDir("guards");
    const nodes = new TailnetNodes(dir);
    nodes.block([{ id: "nPhone1CNTRL", hostname: "pixel" }]);
    nodes.ask({ id: "nPhone1CNTRL", hostname: "pixel", login: OWNER });
    const allowed: string[] = [];
    const rows = { noteTailnetNode() {}, tailnetRowsOf: () => [], keepOutTailnetNodes: () => [], allowTailnetNode: (id: string) => { allowed.push(id); nodes.allow(id); } };
    const answer = (input: { ownWindow: boolean; locked: boolean }) => handleTailnetNodeRequest(new Request("http://127.0.0.1/api/devices/tailnet-nodes/answer", {
      method: "POST", headers: guard, body: JSON.stringify({ id: "nPhone1CNTRL", decision: "allow" }),
    }), "/api/devices/tailnet-nodes/answer", { nodes, rows, ...input });
    expect((await answer({ ownWindow: true, locked: true })).status).toBe(423);
    expect((await answer({ ownWindow: false, locked: false })).status).toBe(403);
    expect(allowed).toEqual([]);
    expect((await answer({ ownWindow: true, locked: false })).status).toBe(200);
    expect(allowed).toEqual(["nPhone1CNTRL"]);
  });

  it("takes an answer for the ask that the card showed alone, and one of an earlier page, which names none, as before", async () => {
    let at = Date.parse("2026-12-28T00:00:00Z");
    const nodes = new TailnetNodes(stateDir("ask"), null, () => at), allowed: string[] = [];
    const rows = { noteTailnetNode() {}, tailnetRowsOf: () => [], keepOutTailnetNodes: () => [], allowTailnetNode: (id: string) => { allowed.push(id); nodes.allow(id); } };
    const answer = async (body: object) => { const said = await handleTailnetNodeRequest(new Request("http://127.0.0.1/api/devices/tailnet-nodes/answer", { method: "POST", headers: guard, body: JSON.stringify({ id: "nPhone1CNTRL", ...body }) }), "/api/devices/tailnet-nodes/answer", { nodes, rows, ownWindow: true, locked: false }); return said.status; };
    const asks = (): string => { nodes.ask({ id: "nPhone1CNTRL", hostname: "pixel", login: OWNER }); return nodes.prompt()!.asked_at; };
    nodes.block([{ id: "nPhone1CNTRL", hostname: "pixel" }]);
    const first = asks();
    nodes.settle("nPhone1CNTRL");
    at += 1_000;
    const second = asks();
    for (const asked_at of [first, null, 1]) expect(await answer({ decision: "allow", asked_at })).toBe(404);
    expect(await answer({ decision: "decline", asked_at: first })).toBe(404);
    expect([allowed, nodes.prompt()?.asked_at]).toEqual([[], second]);
    expect(await answer({ decision: "allow", asked_at: second })).toBe(200);
    nodes.block([{ id: "nPhone1CNTRL", hostname: "pixel" }]);
    asks();
    expect(await answer({ decision: "allow" })).toBe(200);
    expect(allowed).toEqual(["nPhone1CNTRL", "nPhone1CNTRL"]);
  });

  it("asks about one node at a time", () => {
    const nodes = new TailnetNodes(stateDir("one"));
    nodes.block([{ id: "nPhone1CNTRL" }, { id: "nTablet2CNTRL" }]);
    nodes.ask({ id: "nPhone1CNTRL", hostname: "pixel", login: OWNER });
    nodes.ask({ id: "nTablet2CNTRL", hostname: "ipad", login: OWNER });
    expect(nodes.prompt()?.id).toBe("nPhone1CNTRL");
  });

  it("merges a sibling folder like a tombstone: a block in either stands, unless an Allow came after it", () => {
    const [a, b] = [stateDir("merge-a"), stateDir("merge-b")];
    let at = Date.parse("2026-11-01T00:00:00Z");
    const clock = () => at;
    new TailnetNodes(a, null, clock).block([{ id: "nPhone1CNTRL" }]);
    at += 60_000;
    const sibling = new TailnetNodes(b, null, clock);
    sibling.block([{ id: "nTablet2CNTRL" }, { id: "nPhone1CNTRL" }]);
    at += 60_000;
    sibling.allow("nPhone1CNTRL");
    expect(mergeTailnetNodes(a, b)).toBeNull();
    for (const dir of [a, b]) expect(view(new TailnetNodes(dir)).sort()).toEqual([["nPhone1CNTRL", false], ["nTablet2CNTRL", true]]);
  });

  it("keeps every node out while its file cannot be read", () => {
    const dir = stateDir("bad");
    writeFileSync(join(dir, TAILNET_NODES_FILE), "not json", { mode: 0o600 });
    const nodes = new TailnetNodes(dir);
    expect(nodes.problem).not.toBeNull();
    expect(nodes.isBlocked("nAnything1CNTRL")).toBe(true);
  });

  it("names a node by its StableID from tailscale whois, and nothing that is not one", () => {
    expect(parseWhois(whoisJson("100.64.0.9"))).toEqual({ id: "nPhone1CNTRL", hostname: "pixel", login: OWNER });
    expect(parseWhois(JSON.stringify({ Node: { StableID: "../x" } }))).toBeNull();
    expect(parseWhois(null)).toBeNull();
  });

  it("a member's account remove keeps the row's tailnet node out", async () => {
    const key = async () => { const keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]); return { keys, spki: await exportAccountKey(keys.publicKey) }; };
    const how = "remove";
    const dir = stateDir(`record-${how}`);
    const store = new DeviceStore(dir, null, null, { pc: PcAccountState.open(dir) });
    const nodes = new TailnetNodes(dir);
    store.attachTailnetNodes(nodes);
    const member = async () => {
      const k = await key();
      const id = store.pairRelay(store.startPairing().code, "Phone", k.spki)!.device.id;
      store.linkAccountKey(id, k.spki, k.spki, "acct_1");
      return { ...k, id };
    };
    const signer = await member();
    const target = await member();
    store.noteTailnetNode(target.id, "nPhone1CNTRL");
    const ended: string[] = [];
    nodes.onBlocked("nPhone1CNTRL", () => ended.push(how));
    expect(store.removeAccountKey(target.spki, "acct_1", { id: newRecordId(), issuedAt: new Date().toISOString(), by: { device_id: signer.id, label: "Phone" } })).toBe(true);
    expect(store.has(target.id)).toBe(false);
    // the same node, by the owner's login, is refused next
    const next = await tailnetNodeGate({ level: "full", via: "tailscale", role: "drive", login: OWNER }, {
      address: "100.64.0.9", owner: OWNER, nodes, rows: store, whois: async (address) => parseWhois(whoisJson(address)),
    });
    expect([next.access, ended]).toEqual([{ level: "none", reason: "tailnet_blocked" }, [how]]);
  });

  it("a member's account remove with the node-list write failing still drops the row and keeps the node out", async () => {
    const key = async () => { const keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]); return { keys, spki: await exportAccountKey(keys.publicKey) }; };
    const dir = stateDir("record-write-fails");
    const store = new DeviceStore(dir, null, null, { pc: PcAccountState.open(dir) });
    const nodes = new TailnetNodes(dir);
    store.attachTailnetNodes(nodes);
    const member = async () => {
      const k = await key();
      const id = store.pairRelay(store.startPairing().code, "Phone", k.spki)!.device.id;
      store.linkAccountKey(id, k.spki, k.spki, "acct_1");
      return { ...k, id };
    };
    const signer = await member();
    const target = await member();
    store.noteTailnetNode(target.id, "nPhone1CNTRL");
    const rename = privateStateFs.renameSync;
    const failing = spyOn(privateStateFs, "renameSync").mockImplementation(((from: string, to: string) => {
      if (String(to).endsWith(TAILNET_NODES_FILE)) throw new Error("simulated EIO");
      return rename(from, to);
    }) as typeof rename);
    try { expect(store.removeAccountKey(target.spki, "acct_1", { id: newRecordId(), issuedAt: new Date().toISOString(), by: { device_id: signer.id, label: "Phone" } })).toBe(true); }
    finally { failing.mockRestore(); }
    const gate = await tailnetNodeGate({ level: "full", via: "tailscale", role: "drive", login: OWNER }, {
      address: "100.64.0.9", owner: OWNER, nodes, rows: store, whois: async (address) => parseWhois(whoisJson(address)),
    });
    expect([store.has(target.id), nodes.problem !== null, gate.access]).toEqual([false, true, { level: "none", reason: "tailnet_blocked" }]);
  });

  it("a row paired after the block lifts it only while no lock stands, its times parse, and the Allow is written", async () => {
    const setup = (name: string) => {
      const dir = stateDir(name);
      const store = new DeviceStore(dir);
      // the row is paired a millisecond after the block: one in the block's own millisecond stays out
      const at = Date.now();
      const nodes = new TailnetNodes(dir, null, () => at);
      store.attachTailnetNodes(nodes);
      nodes.block([{ id: "nPhone1CNTRL", hostname: "pixel" }]);
      const row = store.match(store.pair(store.startPairing(at + 1).code, "Phone", "drive", at + 1, [], false)!.token)!;
      return { dir, store, nodes, row };
    };
    const gate = (input: ReturnType<typeof setup>, extra: { locked?: () => boolean; whois?: () => Promise<{ id: string; hostname: string; login: string | null } | null> } = {}) =>
      tailnetNodeGate({ level: "full", via: "device", role: "drive", device: input.row }, {
        address: "100.64.0.9", owner: OWNER, nodes: input.nodes, rows: input.store, whois: async (at) => parseWhois(whoisJson(at)), ...extra,
      }).then(({ access }) => access.level);

    // a lock that comes while the node is looked up is the one that decides
    const locking = setup("repair-lock");
    let locked = false;
    const lookup = Promise.withResolvers<null>();
    const pending = gate(locking, { locked: () => locked, whois: () => lookup.promise.then(() => parseWhois(whoisJson("100.64.0.9"))) });
    locked = true;
    lookup.resolve(null);
    expect([await pending, locking.nodes.isBlocked("nPhone1CNTRL"), locking.nodes.prompt()?.id]).toEqual(["none", true, "nPhone1CNTRL"]);
    locked = false;
    expect([await gate(locking, { locked: () => locked }), locking.nodes.isBlocked("nPhone1CNTRL")]).toEqual(["full", false]);

    // a block time that does not parse is never before the pairing
    const garbled = setup("repair-garbled");
    const file = join(garbled.dir, TAILNET_NODES_FILE);
    const saved = JSON.parse(readFileSync(file, "utf8")) as { nodes: { changed_at: string }[] };
    saved.nodes[0]!.changed_at = "not a time";
    writeFileSync(file, JSON.stringify(saved), { mode: 0o600 });
    const reread = new TailnetNodes(garbled.dir);
    garbled.store.attachTailnetNodes(reread);
    expect([await gate({ ...garbled, nodes: reread }), reread.isBlocked("nPhone1CNTRL")]).toEqual(["none", true]);

    // an Allow that cannot be written keeps the node out and asks this PC's window instead
    const failing = setup("repair-write");
    const rename = privateStateFs.renameSync;
    const refuse = spyOn(privateStateFs, "renameSync").mockImplementation(((from: string, to: string) => {
      if (String(to).endsWith(TAILNET_NODES_FILE)) throw new Error("simulated EIO");
      return rename(from, to);
    }) as typeof rename);
    try { expect(await gate(failing)).toBe("none"); } finally { refuse.mockRestore(); }
    expect([failing.nodes.isBlocked("nPhone1CNTRL"), failing.nodes.prompt()?.id]).toEqual([true, "nPhone1CNTRL"]);
  });

  it("keeps out a row paired in its node's block millisecond, before the removal or after it, and lets in one paired later (#5022)", async () => {
    const dir = stateDir("same-ms");
    // one millisecond for a pairing, a removal and a pairing again, as on a fast PC: it cannot tell before from after
    let clock = Date.now();
    const store = new DeviceStore(dir);
    const nodes = new TailnetNodes(dir, null, () => clock);
    store.attachTailnetNodes(nodes);
    const pair = () => store.match(store.pair(store.startPairing(clock).code, "Phone", "drive", clock, [], false)!.token)!;
    const gate = (row: ReturnType<typeof pair>) => tailnetNodeGate({ level: "full", via: "device", role: "drive", device: row }, {
      address: "100.64.0.9", owner: OWNER, nodes, rows: store, whois: async (address) => parseWhois(whoisJson(address)),
    }).then(({ access }) => access);
    const removed = pair();
    const earlier = pair();
    for (const row of [removed, earlier]) store.noteTailnetNode(row.id, "nPhone1CNTRL");
    expect(store.revoke(removed.id)).toBe(true);
    expect(await gate(earlier)).toEqual({ level: "none", reason: "tailnet_blocked" });
    expect(await gate(pair())).toEqual({ level: "none", reason: "tailnet_blocked" });
    clock += 1;
    expect([(await gate(pair())).level, nodes.isBlocked("nPhone1CNTRL")]).toEqual(["full", false]);
  });

  it("blocks a removal's node before the row goes, and an Allow lets it back in", () => {
    const dir = stateDir("journal");
    const store = new DeviceStore(dir);
    const nodes = new TailnetNodes(dir);
    store.attachTailnetNodes(nodes);
    const { code } = store.startPairing();
    const paired = store.pair(code, "Phone", "drive", Date.now(), [], false)!;
    const row = store.match(paired.token)!;
    store.noteTailnetNode(row.id, "nPhone1CNTRL");
    expect(store.revoke(row.id)).toBe(true);
    expect(nodes.isBlocked("nPhone1CNTRL")).toBe(true);
    store.allowTailnetNode("nPhone1CNTRL");
    expect(nodes.isBlocked("nPhone1CNTRL")).toBe(false);
  });
});
