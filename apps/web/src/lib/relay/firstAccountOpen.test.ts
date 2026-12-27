import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isValidElement, type ReactNode } from "react";
import { startBunRelay } from "../../../../relay/bun.ts";
import { unitHerdrOnly } from "../../../../../scripts/test-herdr.ts";
import { ACCOUNT, pressInto } from "../../../../host/account/listed-pc.test-helpers.ts";
import { loadRelayIdentity } from "../../../../host/relay/identity.ts";
import { RelayService } from "../../../../host/relay/service.ts";
import { RelaySession } from "../../../../host/relay/session.ts";
import { bounded, deferred, relayFixture, TestClock } from "../../../../host/relay/test-helpers.ts";
import { accountDeviceId } from "../../../../../packages/crypto/account-records.ts";
import { FakeAccountService, WEB_REDIRECT } from "../../../../../packages/mux/account-service-fake.ts";
import { decodeFrame, FrameType } from "../../../../../packages/mux/relay-mux.ts";
import type { TelemetryOpenWay } from "../../../../../packages/protocol/telemetry.ts";
import { RelayShell, type RelayShellProps } from "../../components/RelayShell.tsx";
import { beginSignIn } from "../../../../../packages/account/signin.ts";
import { memoryAccountStore } from "../../../../../packages/account/store.ts";
import { openPage } from "../page.fixture.ts";
import { nativeTransport, setTransport } from "../../../../../next/bridge/lib/transport.ts";
import { mountRelayShell, type RelayShellMount } from "./shell.tsx";
import { openRelayTransport, type RelayTransport } from "../../../../../next/bridge/lib/relay/transport.ts";
import { noDevices } from "./accountController.methods.test-helpers.ts";

const SERVICE = "https://account.test";
const APP = "https://app.ovis.sh";
const closes: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const close of closes.splice(0).reverse()) await close(); });

// The fake has the device registry but not the sign-in key registration routes.
function appAccountFetch(service: FakeAccountService): NonNullable<RelayShellMount["accountFetch"]> {
  return async (input, init) => {
    const request = new Request(input, init);
    if (request.method === "POST") {
      const path = new URL(request.url).pathname;
      if (path === "/v1/devices/challenge") return Response.json({ challenge_id: "12".repeat(16), challenge: "register-this-sign-in" });
      if (path === "/v1/devices") {
        const body: unknown = await request.json();
        const token = /^Bearer (\S+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
        if (token === undefined || typeof body !== "object" || body === null || !("key" in body) || typeof body.key !== "string") {
          return new Response(null, { status: 400 });
        }
        const label = "label" in body && typeof body.label === "string" ? body.label : "Phone";
        return Response.json({ no: service.registerSessionKey(token, body.key, label), key: body.key });
      }
    }
    return service.fetch(request);
  };
}

test("the first account-key open reaches a listed PC before its first periodic mailbox pull", async () => {
  closes.push(unitHerdrOnly());
  const clock = new TestClock();
  const epoch = Date.now();
  const now = () => epoch + clock.now();
  const time = spyOn(Date, "now").mockImplementation(now);
  closes.push(() => time.mockRestore());
  const service = new FakeAccountService(now);
  service.signInAs("github", ACCOUNT);
  const relay = startBunRelay({ port: 0, hostname: "127.0.0.1" });
  closes.push(() => relay.stop());
  const synced = deferred<void>();
  const local = (url: string): WebSocket => {
    const target = new URL(url);
    const socket = new WebSocket(`ws://127.0.0.1:${relay.port}${target.pathname}${target.search}`);
    if (target.searchParams.get("role") === "server" && !target.searchParams.has("connection_id")) {
      socket.addEventListener("message", (event) => {
        if (typeof event.data === "string" && JSON.parse(event.data).type === "sync") synced.resolve();
      });
    }
    return socket;
  };
  const stateDir = mkdtempSync(join(tmpdir(), "ovis-first-account-open-"));
  closes.push(() => rmSync(stateDir, { recursive: true, force: true }));
  const pcLink = new RelayService({ stateDir, relay: `wss://127.0.0.1:${relay.port}`, connect: local, serverVersion: "1.0.0" });
  const pc = relayFixture(false, {
    stateDir, accountOpensAll: true, accountService: { url: SERVICE, fetch: service.fetch }, relay: pcLink,
  });
  closes.push(() => pc.close(), () => pcLink.shutdown());
  const { devices } = pc.app.context.services;
  devices.useClock(clock);
  const { server_id: serverId } = loadRelayIdentity(stateDir);
  await pressInto(service, pc.app.context.services);
  const [listed] = service.pcs(ACCOUNT);
  if (listed === undefined) throw new Error("The account did not list the PC");
  // The service no longer exposes a new-PC window. Keep the actual last_seen_at from the fake.
  listed.new_until = null;
  pcLink.start();
  await bounded(synced.promise);

  const page = openPage(WEB_REDIRECT);
  // Keep the shell's global listeners with this page, on a target that accepts Bun's Event.
  const pageEvents = new EventTarget();
  const events = ["addEventListener", "removeEventListener", "dispatchEvent"] as const;
  const original = events.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  for (const key of events) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: pageEvents[key].bind(pageEvents) });
  closes.push(async () => {
    try {
      Object.defineProperty(page.window.document, "visibilityState", { value: "hidden" });
      page.window.document.dispatchEvent(new page.window.Event("visibilitychange"));
      page.window.dispatchEvent(new page.window.Event("pagehide"));
      pageEvents.dispatchEvent(new Event("pagehide"));
    } finally {
      try { await page.close(); } finally {
        for (const [key, descriptor] of original) {
          if (descriptor) Object.defineProperty(globalThis, key, descriptor);
          else Reflect.deleteProperty(globalThis, key);
        }
      }
    }
  }, () => setTransport(nativeTransport));
  const accountStore = memoryAccountStore();
  const screens: RelayShellProps[] = [];
  const render = (node: ReactNode): void => {
    if (!isValidElement<{ readonly children?: ReactNode }>(node)) throw new TypeError("Missing shell");
    if (node.type === RelayShell && isValidElement<RelayShellProps>(node)) screens.push(node.props);
    else render(node.props.children);
  };
  const openedBy: TelemetryOpenWay[] = [];
  let mountedApp = false;
  let transport: RelayTransport | undefined;
  closes.push(() => transport?.close());
  const mount: Omit<RelayShellMount, "entryUrl"> = {
    container: page.container, accountStore, accountService: SERVICE, accountFetch: appAccountFetch(service),
    shellVersion: "1.0.0", store: noDevices, accountProviders: ["github"], navigatedSinceEntry: () => true,
    createRoot: () => ({ render, unmount() {} }),
    renderApp: () => { mountedApp = true; return { render() {}, unmount() {} }; },
    pendingPush: { get: async () => undefined, clear: async () => {} },
    checkPc: async () => ({ kind: "offline", reason: "relay" }),
    countOpen: (way) => { openedBy.push(way); },
    open: async (offer, options) => transport = await openRelayTransport(offer, { ...options, clock, socket: local }),
  };
  const started = await beginSignIn("github", { store: accountStore, service: SERVICE, redirectUri: WEB_REDIRECT });
  const returned = (await service.fetch(started)).headers.get("location");
  if (returned === null) throw new Error("Missing account sign-in return");
  await bounded(mountRelayShell({ ...mount, entryUrl: returned }));
  const publicKey = (await accountStore.get("signin_key"))?.key.public_spki;
  if (publicKey === undefined) throw new Error("The app did not register its sign-in key");
  const deviceId = accountDeviceId(serverId, publicKey);
  const mailboxReads = () => service.requests.filter((request) => request === "POST /v1/pc/mailbox");
  expect({ lastSeen: listed.last_seen_at, mailboxReads: mailboxReads(), row: devices.sessionRow(deviceId) }).toEqual({
    lastSeen: null, mailboxReads: [], row: null,
  });

  const authFrames: number[] = [];
  const receive = RelaySession.prototype.receive;
  const observed = spyOn(RelaySession.prototype, "receive").mockImplementation(function (this: RelaySession, data) {
    if (data instanceof ArrayBuffer) {
      const { type } = decodeFrame(new Uint8Array(data));
      if (type === FrameType.AUTH || type === FrameType.PAIR) authFrames.push(type);
    }
    receive.call(this, data);
  });
  closes.push(() => observed.mockRestore());
  screens.length = 0;
  const entryUrl = `${APP}/s/${serverId}/`;
  page.window.history.replaceState(null, "", entryUrl);
  // Follow the account listing's scoped URL. The first refused sign-in has no previous read to wait behind, and the
  // test clock never moves: the open can only finish through the PC's own reread, within this 6 s bound.
  await bounded(mountRelayShell({ ...mount, entryUrl }), 6_000);
  const state = screens.at(-1)?.state;
  const retryAfter = state?.kind === "connecting" && state.unseenRetryAt !== undefined ? state.unseenRetryAt - now() : null;
  expect({ mountedApp, retryAfter, mailboxReads: mailboxReads().length }).toEqual({ mountedApp: true, retryAfter: null, mailboxReads: 1 });
  expect(openedBy).toEqual(["account_key"]);
  expect(transport?.deviceId).toBe(deviceId);
  expect(devices.accountOnly(deviceId)).toBe(true);
  expect(devices.sessionRow(deviceId)?.role).toBe("drive");
  expect(authFrames).toEqual([FrameType.AUTH]);
  expect(screens.some(({ state }) => state.kind === "confirm")).toBe(false);
});
