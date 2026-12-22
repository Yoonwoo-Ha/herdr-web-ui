import { afterEach, beforeEach, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInThisContext } from "node:vm";

import type { AlertPrefs } from "../../../../packages/protocol/notify-policy.ts";
import { startFakePushService, type FakePushService } from "./push.fake.ts";
import type { PushService, PushSubscriptionRecord } from "./push-payload.ts";
import { handlePushRequest } from "./push-requests.ts";
import { createPushService } from "./push.ts";

/** The browser replaces a device's subscription with no Ovis window open: the real service worker
 * (apps/web/public/sw.js) tells the real push routes. */

const WORKER_FILE = join(import.meta.dir, "..", "..", "..", "web", "public", "sw.js");
const startWorker = runInThisContext(`(function (self, fetch) {${readFileSync(WORKER_FILE, "utf8")}\n})`, { filename: WORKER_FILE }) as
  (self: unknown, fetch: (path: string, init: RequestInit) => Promise<Response>) => void;
const OLD_KEY = "0".repeat(32);
const NEW_KEY = "1".repeat(32);
const CHOSEN: AlertPrefs = { input: false, done: "off", language: "ko" };

let stateDir: string;
let fake: FakePushService;
let push: PushService;

beforeEach(async () => {
  stateDir = mkdtempSync(join(tmpdir(), "ovis-push-rotation-"));
  fake = await startFakePushService();
  push = createPushService({ loopbackHttp: true, stateDir });
  push.subscribe(fake.subscription, CHOSEN, "phone", [OLD_KEY]);
});

afterEach(async () => {
  await fake.stop();
  rmSync(stateDir, { recursive: true, force: true });
});

const stored = (): PushSubscriptionRecord[] => JSON.parse(readFileSync(join(stateDir, "push-subscriptions.json"), "utf8"));
const inBrowser = (subscription: { endpoint: string; keys: unknown }) => ({ endpoint: subscription.endpoint, options: { applicationServerKey: null }, toJSON: () => subscription });

async function rotate(next: { endpoint: string; keys: unknown }, { answer, ...by }: { device?: string | null | undefined; answer?: (path: string) => Response } = {}): Promise<unknown> {
  const device = "device" in by ? by.device : "phone";
  const pc = Bun.serve({ port: 0, hostname: "127.0.0.1", async fetch(request) {
    const { pathname } = new URL(request.url);
    return answer?.(pathname) ?? (await handlePushRequest(request, pathname, push, device, [NEW_KEY])) ?? new Response(null, { status: 404 });
  } });
  const listeners = new Map<string, (event: unknown) => void>();
  const self = {
    registration: { scope: pc.url.href },
    addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener),
  };
  startWorker(self, (path, init) => fetch(new URL(path, pc.url), init));
  let work: Promise<unknown> = Promise.resolve();
  listeners.get("pushsubscriptionchange")!({
    oldSubscription: inBrowser(fake.subscription), newSubscription: inBrowser(next), waitUntil: (done: Promise<unknown>) => { work = done; },
  });
  try {
    return await work.then(() => null, (error: unknown) => error);
  } finally {
    await pc.stop(true);
  }
}

const replacement = () => ({ ...fake.subscription, endpoint: `${fake.subscription.endpoint}-next` });

it("moves the device's alert choices and stream keys to the subscription that replaces its old one", async () => {
  expect(await rotate(replacement())).toBeNull();
  expect(stored()).toEqual([{ ...replacement(), alerts: CHOSEN, device_id: "phone", browser_keys: [OLD_KEY, NEW_KEY] }]);
});

it.each<[string, (path: string) => Response]>([
  ["is refused", () => new Response(null, { status: 502 })],
  ["is answered by a sign-in page", () => new Response("<title>Sign in</title>", { headers: { "content-type": "text/html" } })],
  ["is sent to another address", (path) => path === "/signed-out" ? new Response(null, { status: 204 }) : Response.redirect("/signed-out", 302)],
])("fails, and keeps the old subscription, when the new one %s", async (_, answer) => {
  const before = stored();
  expect(await rotate(replacement(), { answer })).toBeInstanceOf(Error);
  expect(stored()).toEqual(before);
});

it("keeps a subscription whose keys changed at the same endpoint", async () => {
  const renewed = { ...fake.subscription, keys: { ...fake.subscription.keys, auth: Buffer.alloc(16, 9).toString("base64url") } };
  expect(await rotate(renewed)).toBeNull();
  expect(stored()).toEqual([{ ...renewed, alerts: CHOSEN, device_id: "phone", browser_keys: [OLD_KEY, NEW_KEY] }]);
});

it("moves the choices of a browser on the open LAN, where nobody signs in", async () => {
  push.unsubscribe(fake.subscription.endpoint);
  push.subscribe(fake.subscription, CHOSEN, undefined, [OLD_KEY]);
  expect(await rotate(replacement(), { device: undefined })).toBeNull();
  expect(stored()).toEqual([{ ...replacement(), alerts: CHOSEN, browser_keys: [OLD_KEY, NEW_KEY] }]);
});

it.each([["another device's", "phone"], ["the PC's own", null], ["an unknown owner's", undefined]])("takes nothing from %s subscription", async (_, owner) => {
  push.unsubscribe(fake.subscription.endpoint);
  push.subscribe(fake.subscription, CHOSEN, owner, [OLD_KEY]);
  const before = stored();
  expect(await rotate(replacement(), { device: "watch" })).toBeNull();
  expect(stored()).toEqual([...before, { ...replacement(), device_id: "watch", browser_keys: [NEW_KEY] }]);
});
