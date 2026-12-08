import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { handleRequest, type ServerContext } from "../dispatch.ts";
import { writePrivateState } from "../private-state.ts";
import { ACCOUNT, createListedPc } from "./listed-pc.test-helpers.ts";
import { RELAY_CONTROLS, TAILSCALE_CONTROLS } from "../dispatch-routes.ts";
import { relayConnection, relayFixture } from "../relay/test-helpers.ts";
import { ask, phone } from "./pairing.test-helpers.ts";

const closes: (() => void)[] = [];
afterEach(() => { for (const close of closes.splice(0)) close(); });

test("R1/T37: a signed-in listed row can Revoke both a newer listing and an older member of its account", async () => {
  const { fixture, device, member, serverId, service } = await createListedPc(close => closes.push(close));
  const { accountRows, accountMailbox } = fixture.app.context.services;
  const newer = await phone();
  service.registerDevice(ACCOUNT, newer.spki, "Newer");
  expect(await accountMailbox.readSnapshot()).toMatchObject({ committed: true });
  const [target] = accountRows?.rowsByKey(newer.spki) ?? [];
  if (!target) throw new Error("Missing newer listing");
  const link = await relayConnection(fixture, { serverId });
  await link.auth(device);
  const revoke = (id: string) => ask(link, `/api/devices/${id}`, { method: "DELETE", body: {} });
  expect((await revoke(target.id)).status).toBe(204);
  expect(accountRows?.row(target.id)).toBeNull();
  expect((await revoke(member.id)).status).toBe(204);
  expect(fixture.app.context.services.devices.has(member.id)).toBe(false);
});

/** The context dispatch gets for each request of a relay session that signed in as row `id` with `key`. */
function relaySession(app: ReturnType<typeof relayFixture>["app"], id: string, key: string, serverId: string): ServerContext {
  return {
    ...app.context,
    peer: { kind: "relay", device: { id, label: "Laptop", role: "drive" }, key, sessionId: "test", serverId },
    timeout() {}, requestIP: () => null, upgrade: () => false,
  };
}

async function listedDispatcher() {
  const { fixture, device, serverId } = await createListedPc(close => closes.push(close));
  const ctx = relaySession(fixture.app, device.id, device.publicKey, serverId);
  const request = (method: string, path: string) => handleRequest(new Request(`https://relay.ovis.invalid${path}`, {
    method, headers: { "x-herdr-machine": "1", "x-herdr-update": "1" }, ...(method === "POST" ? { body: "{}" } : {}),
  }), ctx);
  const rows = ctx.services.accountRows?.store();
  if (!rows) throw new Error("Listed PC has no account store");
  return { rows, device, request, fixture, serverId, ctx };
}

async function preferences(ctx: ServerContext) {
  const response = await handleRequest(new Request("https://relay.ovis.invalid/api/preferences"), ctx);
  return { status: response?.status, code: response?.status === 200 ? undefined : (await response?.json())?.error?.code };
}

// relay/session.ts checks a row's standing for each new stream but compares no keys: dispatch's membership check does
test("membership: a session whose proven key is not the listed row's key is refused not_listed on its next request", async () => {
  const { fixture, device, serverId } = await createListedPc(close => closes.push(close));
  expect(await preferences(relaySession(fixture.app, device.id, device.publicKey, serverId))).toEqual({ status: 200, code: undefined });
  // a row's id comes from its key, so the row cannot take another key in place: this session proved one the row does not name
  const other = await phone();
  expect(await preferences(relaySession(fixture.app, device.id, other.spki, serverId))).toEqual({ status: 403, code: "not_listed" });
});

test.each(["hold", "expired"] as const)("membership: a listed row in state %s is refused not_listed on its next request", async (state) => {
  const { fixture, device, serverId } = await createListedPc(close => closes.push(close));
  expect(await preferences(relaySession(fixture.app, device.id, device.publicKey, serverId))).toEqual({ status: 200, code: undefined });
  fixture.app.stop();
  const file = join(fixture.stateDir, "account-devices.json");
  const cached = JSON.parse(readFileSync(file, "utf8"));
  // an older release's cache holds the row in that state until a whole read replaces it
  writePrivateState(file, { ...cached, v: 1, devices: cached.devices.map((row: object) => ({ ...row, state, hold_until: null })) });
  // the account service never answers, so no whole read makes the row live again while the request is made
  const reopened = relayFixture(false, { stateDir: fixture.stateDir, accountOpensAll: true,
    accountService: { url: "https://account.test", fetch: () => new Promise<Response>(() => {}) } });
  closes.unshift(() => reopened.app.stop());
  expect(reopened.app.context.services.accountRows?.row(device.id)).toMatchObject({ key: device.publicKey, state });
  expect(await preferences(relaySession(reopened.app, device.id, device.publicKey, serverId))).toEqual({ status: 403, code: "not_listed" });
});

test("R3: a signed-in account row renames devices on this PC as a paired device does", async () => {
  const { fixture, device, member, serverId } = await createListedPc(close => closes.push(close));
  const link = await relayConnection(fixture, { serverId });
  await link.auth(device);
  const rename = (id: string) => ask(link, `/api/devices/${id}`, { method: "PATCH", body: { label: "Work laptop" } });
  const other = await rename(member.id);
  expect(other.status).toBe(200);
  expect(other.body).toMatchObject({ id: member.id, label: "Work laptop" });
  const own = await rename(device.id);
  expect(own.status).toBe(200);
  expect(own.body).toMatchObject({ id: device.id, label: "Work laptop", role: "drive" });
  const { accountMailbox, accountRows } = fixture.app.context.services;
  expect(await accountMailbox.readSnapshot()).toMatchObject({ committed: true });
  expect(accountRows?.row(device.id)?.label).toBe("Work laptop");
});

test("P5: an account device sees the browser this PC runs for its agents as it sees a pane, and gives files to a tab it holds", async () => {
  const { rows, device, request } = await listedDispatcher();
  expect(rows.access(device.id)).toEqual({ ok: true });
  for (const [method, path] of [
    ["GET", "/api/browser/tabs"], ["GET", "/api/machines/local/browser/tabs"], ["GET", "/api/browser/tabs/T1/picture"],
    ["GET", "/api/browser/results"], ["GET", "/api/browser/results/R1"], ["POST", "/api/browser/tabs/T1/files"], ["PUT", "/api/browser/tabs/T1/files/0"],
  ] as const) {
    // this PC answers it runs no browser of its own
    const response = await request(method, path);
    expect({ method, path, code: (await response?.json())?.error?.code }).toEqual({ method, path, code: "no_server_browser" });
  }
  expect((await request("GET", "/api/browser/live"))?.status).not.toBe(403);
  // what the agents did in a browser, told by a PC whatever browser it drives for them
  for (const path of ["/api/browser/steps", "/api/machines/local/browser/steps"]) expect(await (await request("GET", path))?.json()).toEqual({ panes: [] });
});

test("R5, R6, R8: registered relay controls, the confirm page and the Tailscale controls refuse relayed callers at their handler guards", async () => {
  const { rows, device, request, ctx } = await listedDispatcher();
  expect(rows.access(device.id)).toEqual({ ok: true });
  for (const path of [...Object.values(RELAY_CONTROLS), "/api/account/confirm-page", ...Object.values(TAILSCALE_CONTROLS)]) {
    const response = await request("POST", path);
    expect(response?.status, path).toBe(403);
    const code = path === RELAY_CONTROLS.pairing ? "account_required" : "local_required";
    expect(await response?.json(), path).toMatchObject({ error: { code } });
  }
  const peerPush = await handleRequest(new Request("https://relay.ovis.invalid/api/usage/peer", {
    method: "POST",
    headers: { "content-type": "application/json", "x-herdr-machine": "1" },
    body: JSON.stringify({
      pc: "Phone",
      accounts: [{ id: "claude", key_hash: "a".repeat(64), reading: { obs_id: "obs-phone-push", origin_pc: "Phone", age_ms: 1000, plan: null, windows: [{ kind: "session", scope: null, used_percent: 99, resets_at: null, starts_at: null }] } }],
    }),
  }), ctx);
  expect(peerPush?.status).toBe(403);
  expect(await peerPush?.json()).toMatchObject({ error: { code: "forbidden" } });
});

test("a listed account device can read the empty introduction but cannot write an introduction receipt", async () => {
  const { request } = await listedDispatcher();
  const receipt = await request("POST", "/api/account/introduce");
  expect(receipt?.status).toBe(403);
  expect(await receipt?.json()).toMatchObject({ error: { code: "account_required" } });
  const introduction = await request("GET", "/api/account/introduction");
  expect(introduction?.status).toBe(404);
  expect(await introduction?.json()).toMatchObject({ error: { code: "introduction_none" } });
});

