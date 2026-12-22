/**
 * A PC that wakes or starts before its network is up: its read of the account fails, and a device disconnected from the
 * account meanwhile must not get in until the next periodic read, five minutes later (docs/account.md, "What this does
 * not protect against").
 */
import { afterEach, expect, test } from "bun:test";
import { serverChallenge } from "../../../packages/crypto/relay-server-proof.ts";
import { importPublicKey } from "../../../packages/mux/relay-e2ee.ts";
import { loadRelayIdentity } from "../relay/identity.ts";
import { RelayLink } from "../relay/link.ts";
import { bounded, relayConnection, TestClock } from "../relay/test-helpers.ts";
import { ACCOUNT, createListedPc } from "./listed-pc.test-helpers.ts";
import { MAILBOX_PULL_MS } from "./mailbox.ts";

const closes: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const close of closes.splice(0).reverse()) await close(); });

async function pcWithDevice() {
  const network = { up: true, status: 0, retryAfter: "", asked: 0, breaksOnce: "" };
  const clock = new TestClock();
  const pc = await createListedPc((close) => closes.push(close), clock, (request) => {
    network.asked++;
    if (new URL(request.url).pathname === network.breaksOnce) {
      network.breaksOnce = "";
      throw new TypeError("Unable to connect");
    }
    if (!network.up) throw new TypeError("Unable to connect");
    return network.status === 0 ? undefined : new Response("{}", { status: network.status, ...(network.retryAfter ? { headers: { "retry-after": network.retryAfter } } : {}) });
  });
  const { accountMailbox: mailbox, devices } = pc.fixture.app.context.services;
  await mailbox.pull();
  expect(devices.sessionRow(pc.device.id)?.role).toBe("drive");
  /** Lets `ms` pass, with every read that starts in it ended. */
  const pass = async (ms: number) => {
    for (let left = ms; left > 0; left -= 500) { clock.advance(Math.min(500, left)); await bounded(mailbox.settle()); }
  };
  const signsIn = async () => {
    const link = await relayConnection(pc.fixture, { serverId: pc.serverId });
    return await link.auth(pc.device).then(() => "admitted", () => bounded(link.serverError));
  };
  return { ...pc, network, clock, mailbox, devices, pass, signsIn };
}

test("a read that found no network is made again within seconds: a device disconnected meanwhile is out", async () => {
  const pc = await pcWithDevice();
  pc.network.up = false;
  pc.service.removeDevice(ACCOUNT, pc.device.publicKey);
  await pc.mailbox.pull();
  expect(pc.mailbox.error).not.toBeNull();
  await pc.pass(2_000);
  pc.network.up = true;
  await pc.pass(10_000);
  expect(pc.mailbox.error).toBeNull();
  expect(pc.devices.sessionRow(pc.device.id)).toBeNull();
  expect(await pc.signsIn()).toBe("auth_failed");
});

test("a whole read that broke off after the mailbox is made again too", async () => {
  const pc = await pcWithDevice();
  pc.service.removeDevice(ACCOUNT, pc.device.publicKey);
  pc.network.breaksOnce = "/v1/pc/snapshot";
  await pc.mailbox.pull();
  expect(pc.mailbox.error).toBeNull();
  expect(pc.devices.sessionRow(pc.device.id)?.role).toBe("drive");
  await pc.pass(4_000);
  expect(pc.devices.sessionRow(pc.device.id)).toBeNull();
});

test("a service that stays away is asked less and less, and then by the periodic read alone", async () => {
  const pc = await pcWithDevice();
  pc.network.up = false;
  pc.network.asked = 0;
  await pc.mailbox.pull();
  await pc.pass(60_000);
  // two calls a read, the first of the mailbox and the first of the snapshot: at 0, about 2, 6, 14, 30 and 62 s
  expect(pc.network.asked).toBeGreaterThanOrEqual(2 * 4);
  expect(pc.network.asked).toBeLessThanOrEqual(2 * 7);
  await pc.pass(3 * MAILBOX_PULL_MS);
  const asked = pc.network.asked;
  expect(asked).toBe(2 * 9);
  await pc.pass(MAILBOX_PULL_MS);
  expect(pc.network.asked).toBe(asked);
});

test("a Retry-After of the account service holds the next read back", async () => {
  const pc = await pcWithDevice();
  pc.network.status = 503;
  pc.network.retryAfter = "30";
  pc.network.asked = 0;
  await pc.mailbox.pull();
  const asked = pc.network.asked;
  pc.network.status = 0;
  await pc.pass(29_500);
  expect(pc.network.asked).toBe(asked);
  await pc.pass(1_000);
  expect(pc.network.asked).toBeGreaterThan(asked);
  expect(pc.mailbox.error).toBeNull();
});

test("a refusal of the account service is an answer: nothing is asked again before the periodic read", async () => {
  const pc = await pcWithDevice();
  pc.network.status = 403;
  pc.network.asked = 0;
  await pc.mailbox.pull();
  const asked = pc.network.asked;
  await pc.pass(60_000);
  expect(pc.network.asked).toBe(asked);
});

test("a stopped mailbox asks nothing more", async () => {
  const pc = await pcWithDevice();
  pc.network.up = false;
  await pc.mailbox.pull();
  pc.mailbox.stop();
  const asked = pc.network.asked;
  await pc.pass(60_000);
  expect(pc.network.asked).toBe(asked);
});

test("the relay link's return after a loss brings a read of its own: a device disconnected meanwhile is out", async () => {
  const pc = await pcWithDevice();
  const identity = loadRelayIdentity(pc.fixture.stateDir);
  const controls: WebSocket[] = [];
  const link = new RelayLink({
    relay: "wss://relay.example", identity, services: pc.fixture.app.context.services, port: pc.fixture.app.port, clock: pc.clock, random: () => 0.5, onState: () => {},
    connect: () => {
      const socket = { send() {}, close() { socket.onclose?.(new CloseEvent("close", { code: 1000 })); } } as unknown as WebSocket;
      controls.push(socket);
      return socket;
    },
  });
  closes.push(async () => { await link.stop(); });
  const online = () => {
    const socket = controls.at(-1)!;
    const receive = (data: string) => socket.onmessage?.(new MessageEvent("message", { data }));
    socket.onopen?.(new Event("open"));
    receive(serverChallenge(importPublicKey(identity.public_key), { server_id: identity.server_id, role: "control", connection_id: null }).frame);
    receive(JSON.stringify({ type: "sync", connection_ids: [] }));
    return socket;
  };
  link.start();
  pc.network.asked = 0;
  const first = online();
  await pc.pass(5_000);
  expect(pc.network.asked).toBe(0);

  first.onclose?.(new CloseEvent("close", { code: 1006 }));
  pc.service.removeDevice(ACCOUNT, pc.device.publicKey);
  await pc.pass(1_000);
  expect(controls).toHaveLength(2);
  expect(pc.devices.sessionRow(pc.device.id)?.role).toBe("drive");
  online();
  await pc.pass(3_000);
  expect(pc.devices.sessionRow(pc.device.id)).toBeNull();
  expect(await pc.signsIn()).toBe("auth_failed");
});
