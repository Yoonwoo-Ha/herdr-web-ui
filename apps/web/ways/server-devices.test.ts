import { expect, it } from "bun:test";
import { ScriptedPc, serve } from "./server.ts";
import { handleDevicesApi } from "./server-devices.ts";

const makePcs = () => {
  const own = new ScriptedPc(), mini = new ScriptedPc();
  own.put({ kind: "pc", name: "workstation", runtime: "herdr", version: "0.9", problem: null, workspaces: [], others: [{ id: "mini", name: "macmini", way: "address" }] });
  mini.put({ kind: "pc", name: "macmini", runtime: "herdr-core", version: "1.0", problem: null, workspaces: [] });
  return { own, mini, pcs: new Map<string, ScriptedPc>([["", own], ["mini", mini]]) };
};

const ask = async (pcs: Map<string, ScriptedPc>, path: string, init?: RequestInit) => {
  const url = new URL(`http://127.0.0.1${path}`);
  const res = await handleDevicesApi(new Request(url, init), url.pathname, url.searchParams, pcs);
  expect(res).not.toBeNull();
  return res!;
};

it("enforces real host headers, watch-only refusals, device ID format, and error shapes in server-devices", async () => {
  const { own, mini, pcs } = makePcs();
  own.dev.devices = [{ id: "0123456789abcdef", label: "iPhone", role: "drive", created_at: "2026-01-01T00:00:00Z", last_seen_at: "2026-01-01T00:00:00Z", current: false, via_relay: true, connection: { route: "lan", rtt_ms: 8, since: "2026-01-01T00:00:00Z" } }];

  // Missing mutation headers are refused like the real host
  expect((await ask(pcs, "/api/devices/pair/start", { method: "POST", body: "{}" })).status).toBe(403);
  expect((await ask(pcs, "/api/relay/start", { method: "POST" })).status).toBe(403);
  expect((await ask(pcs, "/api/machines/address", { method: "POST", headers: { "x-herdr-machine": "1" }, body: JSON.stringify({ address: "https://a.example", code: "123456" }) })).status).toBe(403);

  // Invalid device ID format returns 400 invalid_device
  const badId = await ask(pcs, "/api/devices/not-hex", { method: "DELETE", headers: { "x-herdr-machine": "1" } });
  expect(badId.status).toBe(400);
  expect(((await badId.json()) as { error: { code: string } }).error.code).toBe("invalid_device");

  // Watch-only refuses mutations, account status, github status/sign-in, and strips device connections
  own.watch = true;
  const devList = await (await ask(pcs, "/api/devices?check=1")).json() as { devices: { connection?: unknown }[] };
  expect(devList.devices[0]?.connection).toBeUndefined();
  expect(own.dev.deviceChecks).toBe(0);
  expect((await ask(pcs, "/api/account/status")).status).toBe(403);
  expect((await ask(pcs, "/api/devices/pair/start", { method: "POST", headers: { "x-herdr-machine": "1" }, body: "{}" })).status).toBe(403);
  expect((await ask(pcs, "/api/workspace/github/status")).status).toBe(403);
  expect((await ask(pcs, "/api/machines/mini/workspace/github/status")).status).toBe(403);
  own.watch = false;

  // Cross-site GitHub read refused; gh missing returns 409 gh_missing
  expect((await ask(pcs, "/api/workspace/github/status", { headers: { "sec-fetch-site": "cross-site" } })).status).toBe(403);
  mini.dev.githubStatus = { gh: "missing" };
  const ghMissing = await ask(pcs, "/api/machines/mini/workspace/github/sign-in", { method: "POST", headers: { "x-herdr-machine": "1" }, body: "{}" });
  expect(ghMissing.status).toBe(409);
  expect(((await ghMissing.json()) as { error: { code: string } }).error.code).toBe("gh_missing");

  // Relay caller cannot sign out via /api/auth, cannot add PC by address, and non-ownWindow cannot read /api/audit
  own.dev.authVia = "relay";
  own.dev.ownWindow = false;
  expect(((await (await ask(pcs, "/api/auth", { method: "DELETE" })).json()) as { error: { code: string } }).error.code).toBe("device_key_required");
  expect((await ask(pcs, "/api/machines/address", { method: "POST", headers: { "x-herdr-machine": "1", "x-herdr-update": "1" }, body: JSON.stringify({ address: "https://a.example", code: "123456" }) })).status).toBe(403);
  expect((await ask(pcs, "/api/audit")).status).toBe(403);
});

it("takes only the addresses that the real host takes, ends the named code alone, and lets a revoked or signed-out browser in no more", async () => {
  const { own, pcs } = makePcs(), machine = { "x-herdr-machine": "1" }, update = { ...machine, "x-herdr-update": "1" };
  const said = async (path: string, headers: Record<string, string>, body: object = {}): Promise<[number, string | undefined]> => { const answer = await ask(pcs, path, { method: "POST", headers, body: JSON.stringify(body) }); return [answer.status, ((await answer.json()) as { error?: { code: string } }).error?.code]; };
  for (const [address, why] of [["https://169.254.169.254", "target"], ["https://[fe80::1]", "target"], ["https://lab.example.com/ovis", "address"], ["https://me:pw@lab.example.com", "address"], ["http://lab.example.com", "address"]] as const) {
    expect(await said("/api/machines/address", update, { address, code: "123456" })).toEqual([400, `address_pc_${why}`]);
  }
  expect(own.dev.addressPcAdds).toEqual([]);

  // the code of another window stays, whether this one names its own by the digits or by the name of its link
  own.dev.relayStatus = { phase: "online", blocked: null, error: null, sessions: 0 };
  const start = async () => await (await ask(pcs, "/api/devices/pair/start", { method: "POST", headers: machine, body: "{}" })).json() as { code: string };
  const link = async (headers = {}) => await (await ask(pcs, "/api/relay/offer", { method: "POST", headers: { ...update, ...headers } })).json() as { url: string; pairing: { id: string } };
  const cancelled = async (body: object) => ((await (await ask(pcs, "/api/devices/pair/cancel", { method: "POST", headers: machine, body: JSON.stringify(body) })).json()) as { cancelled: boolean }).cancelled;
  /** The code that a link carries, as whoever scans it reads it. */
  const inLink = (url: string): string => (JSON.parse(Buffer.from(url.split("#offer=")[1]!, "base64url").toString()) as { code: string }).code;
  const { code } = await start(), carried = await link(), fresh = await link({ "x-ovis-pairing": "new" });
  expect(inLink(carried.url)).toBe(code);
  expect(inLink(fresh.url)).not.toBe(code);
  expect([await cancelled({ code }), await cancelled({ id: carried.pairing.id }), await cancelled({ id: fresh.pairing.id }), own.dev.pendingCode]).toEqual([false, false, true, null]);

  own.dev.machineProfile = true;
  expect(await said("/api/relay/offer", update)).toEqual([409, "machine_profile"]);
  expect(await said("/api/devices/pair/start", machine)).toEqual([409, "machine_profile"]);
  own.dev.machineProfile = false;

  own.dev.authVia = "device";
  own.dev.devices = [{ id: "0123456789abcdef", label: "Mac", role: "drive", created_at: "2026-01-01T00:00:00Z", last_seen_at: null, current: true }];
  expect((await ask(pcs, "/api/devices/0123456789abcdef", { method: "DELETE", headers: machine })).status).toBe(204);
  expect([(await ask(pcs, "/api/devices")).status, (await ask(pcs, "/api/account/status")).status]).toEqual([401, 401]);
});

it("refuses a browser that was signed out every way to every PC, the terminals too, until it is in again with a code", async () => {
  const { own, pcs } = makePcs(), server = serve(() => pcs, "."), at = `http://127.0.0.1:${server.port}`;
  const LOOKS = "/v1/panes/w1:p1/terminal?viewer=one&columns=80&rows=24&wish=0", opens = (path: string) => new Promise<boolean>((done) => { const socket = new WebSocket(`${at.replace("http", "ws")}${path}`); socket.onopen = () => { socket.close(); done(true); }; socket.onerror = () => done(false); });
  const statuses = async () => [(await fetch(`${at}/api/devices`)).status, (await fetch(`${at}/v1/panes/w1:p1/terminal`)).status, (await fetch(`${at}/pc/mini/v1/panes/w1:p1/terminal`)).status];
  try {
    expect([await opens(LOOKS), await opens(`/pc/mini${LOOKS}`)]).toEqual([true, true]);
    own.dev.signedOut = true;
    expect(await statuses()).toEqual([401, 401, 401]);
    expect([await opens(LOOKS), await opens(`/pc/mini${LOOKS}`)]).toEqual([false, false]);
    own.dev.pendingCode = { code: "123456", id: "one", expiresAt: Date.now() + 60_000 };
    expect((await fetch(`${at}/api/devices/pair`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: "123456", label: "Phone" }) })).status).toBe(204);
    expect([own.dev.signedOut, (await statuses())[0], await opens(LOOKS)]).toEqual([false, 200, true]);
  } finally { await server.stop(true); }
});

it("starts its relay as the host does: off with the reason where it cannot, and out goes whoever was let in without a device", async () => {
  const { own, pcs } = makePcs(), update = { "x-herdr-update": "1" };
  const start = async () => { const r = await ask(pcs, "/api/relay/start", { method: "POST", headers: update }); return [r.status, ((await r.json()) as { phase: string }).phase, own.dev.relayStatus?.error]; };
  own.dev.authVia = "open";
  own.dev.relayStartError = "no key store";
  expect(await start()).toEqual([500, "off", "no key store"]);
  expect(own.dev.signedOut).toBe(false);
  own.dev.relayStartError = null;
  own.dev.relayWaits = true;
  expect(await start()).toEqual([200, "connecting", null]);
  expect([own.dev.signedOut, own.dev.gateClosed]).toEqual([true, true]);
  own.dev.relayWaits = false;
  own.dev.signedOut = false;
  expect(await (await ask(pcs, "/api/relay")).json()).toMatchObject({ phase: "online" });
});
