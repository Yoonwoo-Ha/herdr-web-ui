import { afterEach, expect, test } from "bun:test";
import { FakeAccountService } from "../../shared/account-service-fake.ts";
import { channelBinding } from "../../shared/relay-e2ee.ts";
import { FrameType, PAIR_INTENT_PC, PAIR_SAS_FEATURE } from "../../shared/relay-mux.ts";
import { fromBase64Url, pairCommitment, pairDigits, randomPairNonce, toBase64Url } from "../../shared/relay-pair-sas.ts";
import { ask, phone, type Link } from "../account/pairing.test-helpers.ts";
import { registerSnapshotPc } from "../account/listed-pc.test-helpers.ts";
import { bounded, deferred, relayAccountFixture, relayConnection, relayFixture } from "./test-helpers.ts";

type Fixture = ReturnType<typeof relayFixture>;
const fixtures: Fixture[] = [];
afterEach(() => { for (const f of fixtures.splice(0)) f.close(); });

function pc() {
  const f = relayFixture();
  fixtures.push(f);
  f.app.context.services.relay.approvals.openWindow();
  return f;
}

function connection(f: Fixture) {
  return relayConnection(f, { websocket: f.app.context.services.core.socketHandlers });
}

async function comparison(f: Fixture, link: Link) {
  const { spki } = await phone();
  const nonce = randomPairNonce();
  const binding = channelBinding(link.channel);
  if (!binding) throw new Error("Expected a protected channel");
  const challenge = deferred<string>();
  const admitted = deferred<string>();
  link.onFrame = (frame) => {
    if (frame.type === FrameType.PAIR_CHALLENGE) challenge.resolve(frame.payload.nonce);
    if (frame.type === FrameType.AUTH_OK) admitted.resolve(frame.payload.device_id);
  };
  await link.hello([PAIR_SAS_FEATURE, PAIR_INTENT_PC]);
  link.mux.sendSession({ type: FrameType.PAIR_REQUEST, flags: 0, stream_id: 0, payload: {
    label: "New browser", public_key: spki, commitment: toBase64Url(pairCommitment(binding, spki, nonce)),
  } });
  const digits = pairDigits(binding, spki, nonce, fromBase64Url(await bounded(challenge.promise)));
  link.mux.sendSession({ type: FrameType.PAIR_REVEAL, flags: 0, stream_id: 0, payload: { nonce: toBase64Url(nonce) } });
  await link.flush();
  const [request] = f.app.context.services.relay.approvals.list();
  if (!request) throw new Error("The PC did not receive the comparison");
  expect(request.digits).toBe(digits);
  return { id: request.id, digits, spki, confirm() {
    link.mux.sendSession({ type: FrameType.PAIR_CONFIRM, flags: 0, stream_id: 0, payload: { confirmed: true } });
    return bounded(Promise.race([admitted.promise, link.serverError]));
  } };
}

async function listen(link: Link) {
  const socket = link.openSocket();
  await socket.opened;
  socket.send({ type: "machine-events", enabled: true });
  // This snapshot follows registration even when the device has no remote approval subscription.
  await socket.until(m => m.type === "machine-event" && m.event.type === "relay-pairings");
  return socket;
}

async function delivered(socket: Awaited<ReturnType<typeof listen>>) {
  // Registration and publication are synchronous on the PC. This reply follows any queued prompt
  // on the very same socket, so absence is observable without waiting for a timeout.
  socket.send({ type: "ping", id: 1 });
  await socket.until(m => m.type === "pong" && m.id === 1);
  return socket.messages.flatMap(m => m.type === "machine-event" && m.event.type === "remote-pairings" ? m.event.pairings : []);
}

test.each(["code", "comparison"])("a fresh %s session receives and approves the next PC comparison without reconnecting", async (method) => {
  const f = pc();
  const { devices, relay: { approvals } } = f.app.context.services;
  const link = await connection(f);
  if (method === "code") {
    expect((await link.pair(devices.startPairing().code, (await phone()).spki)).role).toBe("drive");
  } else {
    const first = await comparison(f, link);
    expect(approvals.decide(first.id, true)).toBe(true);
    expect(await first.confirm()).toMatch(/^[0-9a-f]{16}$/);
  }

  const socket = await listen(link);
  const next = await comparison(f, await connection(f));
  expect(await delivered(socket)).toMatchObject([{ id: next.id, choices: expect.arrayContaining([next.digits]) }]);
  const result = await ask(link, "/api/relay/pairing", { method: "POST", body: { id: next.id, decision: "approve", digits: next.digits } });
  expect(result.status).toBe(200);
  expect(result.body.device_id).toBe(await next.confirm());
});

test("a fresh view-only code pairing cannot open the prompt stream or list the next comparison", async () => {
  const f = pc();
  const { devices } = f.app.context.services;
  const link = await connection(f);
  // A first-link code admits the device as a watcher until it completes its account link.
  expect((await link.pair(devices.pairingForNoAccount().code, (await phone()).spki)).role).toBe("watch");
  await comparison(f, await connection(f));
  const socket = link.mux.openWs({ target: "/ws", headers: [], protocols: [] });
  await link.flush();
  expect(socket.rejection?.response?.status).toBe(403);
  expect((await ask(link, "/api/relay/pairings")).status).toBe(403);
});

test("a fresh pairing on an account PC has no account prompts even when its row is a driving member", async () => {
  const service = new FakeAccountService();
  service.opensAll = true;
  const { fixture: f } = await relayAccountFixture("drive", "acct_1", { platform: "darwin", accountService: { url: "https://account.test", fetch: service.fetch } });
  fixtures.push(f);
  const { devices, relay: { approvals } } = f.app.context.services;
  const link = await connection(f);
  const key = await phone();
  await registerSnapshotPc(service, f);
  service.registerDevice("acct_1", key.spki, "Phone");
  expect(await f.app.context.services.accountMailbox.readSnapshot()).toMatchObject({ committed: true });
  const paired = await link.pair(devices.startPairing().code, key.spki);
  devices.linkAccountKey(paired.device_id, key.spki, key.spki, "acct_1", paired.session_id);
  expect(devices.isAccountApprover(paired.device_id)).toBe(true);
  const socket = await listen(link);
  approvals.openWindow();
  const next = approvals.ask("Tablet", "123456", Date.now() + 90_000, { intent: "account", key: (await phone()).spki, deviceId: "0011223344556677" });
  expect(approvals.remoteList("account")).toHaveLength(1);
  // The request is pending and the signed-in control can see it; no wall-clock absence check.
  const signed = await connection(f);
  await signed.auth({ id: paired.device_id, keys: key.keys, publicKey: key.spki });
  expect((await ask(signed, "/api/relay/pairings")).body.pairings).toMatchObject([{ label: "Tablet" }]);
  expect((await ask(link, "/api/relay/pairings")).status).toBe(403);
  expect(await delivered(socket)).toEqual([]);
  next?.withdraw();
});

test("a PC-only approval cannot become an account approval while the new browser waits to confirm", async () => {
  const service = new FakeAccountService();
  service.opensAll = true;
  const f = relayFixture(false, { accountService: { url: "https://account.test", fetch: service.fetch } });
  fixtures.push(f);
  const { devices, relay: { approvals }, accountMailbox } = f.app.context.services;
  const serverId = await registerSnapshotPc(service, f);
  approvals.openWindow();
  const link = await connection(f);
  const key = await phone();
  const paired = await link.pair(devices.startPairing().code, key.spki);
  const next = await comparison(f, await relayConnection(f, { serverId }));
  expect((await ask(link, "/api/relay/pairing", { method: "POST", body: { id: next.id, decision: "approve", digits: next.digits } })).status).toBe(200);

  // Even when both devices are now listed, the earlier decision was for this PC alone.
  service.registerDevice("acct_1", key.spki, "Phone");
  service.registerDevice("acct_1", next.spki, "Browser");
  devices.linkAccountKey(paired.device_id, key.spki, key.spki, "acct_1", paired.session_id);
  expect(await accountMailbox.readSnapshot()).toMatchObject({ committed: true });
  expect(devices.isAccountApprover(paired.device_id)).toBe(true);
  expect(await next.confirm()).toBe("auth_failed");
});
