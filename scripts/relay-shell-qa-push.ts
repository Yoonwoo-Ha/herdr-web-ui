/**
 * Parts (l), (l2), (m) and the version checks of scripts/relay-shell-browser-qa.ts: push alerts for two PCs in one
 * shell origin, another PC as a tree on a PC's page, a subscription rotated with no window open, and PCs and shells of
 * other versions.
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { BrowserContext, Page } from "playwright-core";
import { workspaceClose, workspaceCreate } from "../apps/host/herdr/client.ts";
import { startFakePushService } from "../apps/host/services/notify/push.fake.ts";
import type { FakePushService } from "../apps/host/services/notify/push.fake.ts";
import type { UpdateService } from "../apps/host/services/updates/update-api.ts";
import { MIN_SERVER_VERSION } from "../packages/mux/relay-mux.ts";
import { noInstalledNotes, noUpdateNotes, INSTALL_ID } from "../packages/protocol/update.ts";
import type { UpdateRequest, UpdateStatus } from "../packages/protocol/update.ts";
import { version as shellVersion } from "../package.json";
import { decodeOffer } from "../packages/mux/relay-offer.ts";
import { watchCsp } from "./csp-violations.ts";
import { closeMarked } from "./relay-qa-teardown.ts";
import { relayShellQaVersions } from "./relay-shell-qa-versions.ts";
import { deferred, bounded } from "./relay-shell-qa-harness.ts";
import type { RelayShellHarness } from "./relay-shell-qa-harness.ts";

// A service worker's own globals, which the DOM library leaves out: rotate() runs in PC A's worker (worker.evaluate).
declare const ExtendableEvent: { new (type: string): Event };
interface ServiceWorkerGlobalScope { clients: { matchAll(options: { type: string; includeUncontrolled: boolean }): Promise<readonly unknown[]> } }

export async function pushQa(h: RelayShellHarness): Promise<void> {
  const { createServer, RelayService, repo, evidence, keep, RELAY, relayUrl, service, pcConnections, app,
    base, devices, origin, serverOffer, scopeOf, stateDir2, app2, base2, fakes, fakePushManager, csp, note, saved,
    open, state, inApp, pairedStraightIn, pairFrom, tree } = h;
  // (l) push alerts: two PCs paired in one shell origin, each subscribed in its own scope, each
  // PC's test push reaching only its own device's (fake) push service
  const push: string[] = [];
  const say = (line: string): void => { push.push(line); note(line); };
  const pushOf = (server: typeof app) => server.context.services.core.push;
  const pushA = pushOf(app);
  const pushB = pushOf(app2);
  {
    h.synced2 = deferred<void>();
    const started2 = await fetch(`${base2}/api/relay/start`, { method: "POST", headers: { origin: base2, "x-herdr-update": "1" } });
    assert.equal(started2.status, 200, `second PC relay start: ${await started2.text()}`);
    await bounded(h.synced2.promise, "the second PC's control socket synced with the relay");
    const offerB2 = await fetch(`${base2}/api/relay/offer`, { method: "POST", headers: { origin: base2, "x-herdr-update": "1" } });
    const offerB = { ...decodeOffer((JSON.parse(await offerB2.text()) as { url: string }).url)!, name: "Laptop" };
    const offerA = await serverOffer();
    const A = offerA.server_id;
    const B = offerB.server_id;
    assert.notEqual(A, B);
    const fakeA = await startFakePushService();
    const fakeB = await startFakePushService();
    fakes.push(fakeA, fakeB);
    const { context, page: pageA, bridge: bridgeA } = await open({ width: 1440, height: 900, theme: "light" });
    await context.grantPermissions(["notifications"], { origin });
    await fakePushManager(context, { [A]: fakeA.subscription, [B]: fakeB.subscription });
    const requests: string[] = [];
    context.on("request", (request) => requests.push(`${request.method()} ${request.url()}`));
    const registered = (server: ReturnType<typeof pushOf>, fake: FakePushService, owner: string | null) =>
      server.status({ endpoint: fake.subscription.endpoint, keys: fake.subscription.keys }, owner);

    const subscribedTo = (server: ReturnType<typeof pushOf>, fake: FakePushService): Promise<void> => {
      const done = deferred<void>();
      const subscribe = server.subscribe.bind(server);
      server.subscribe = (subscription, ...rest) => { subscribe(subscription, ...rest); if (subscription.endpoint === fake.subscription.endpoint) done.resolve(); };
      return done.promise;
    };
    const subscribedA = subscribedTo(pushA, fakeA);
    const subscribedB = subscribedTo(pushB, fakeB);
    await pairFrom(pageA, offerA);
    await pairedStraightIn(pageA);
    await inApp(pageA);
    const pageB = await context.newPage();
    csp.push(await watchCsp(pageB));
    await pairFrom(pageB, offerB);
    await pairedStraightIn(pageB);
    await inApp(pageB);
    const deviceA = (await saved(pageA, A))!.device_id!;
    const deviceB = (await saved(pageB, B))!.device_id!;
    assert.ok(devices.list(null).some((device) => device.id === deviceA && device.via_relay), "PC A enrolled the phone via the relay");
    assert.ok(app2.context.services.devices.list(null).some((device) => device.id === deviceB && device.via_relay), "PC B enrolled the phone via the relay");
    await bounded(subscribedA, "PC A registered the phone's subscription over the relay");
    await bounded(subscribedB, "PC B registered the phone's subscription over the relay");
    assert.notEqual(registered(pushA, fakeA, deviceA), null, "PC A holds the phone's subscription for its relay device");
    assert.notEqual(registered(pushB, fakeB, deviceB), null, "PC B holds the phone's subscription for its relay device");
    assert.equal(registered(pushA, fakeB, deviceA), null, "PC A never got PC B's subscription");
    assert.equal(registered(pushB, fakeA, deviceB), null, "PC B never got PC A's subscription");
    const scopes = await pageA.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).map((registration) => new URL(registration.scope).pathname).sort());
    assert.deepEqual(scopes, [`/s/${A}/`, `/s/${B}/`].sort(), "one worker per PC scope");
    say(`push: two PCs paired in one shell origin ${origin}; workers ${scopes.join(", ")}`);
    say(`push: PC A ${A} holds ${fakeA.subscription.endpoint} for relay device ${deviceA}; PC B ${B} holds ${fakeB.subscription.endpoint} for relay device ${deviceB}; neither holds the other's`);

    for (const [page, scope, fake, other, server, name] of [[pageA, scopeOf(A), fakeA, fakeB, pushA, "A"], [pageB, scopeOf(B), fakeB, fakeA, pushB, "B"]] as const) {
      const before = other.received.length;
      await page.goto(`${scope}?settings=alerts`);
      await page.locator(".app").waitFor();
      await page.getByRole("button", { name: "Send test", exact: true }).click();
      const received = await fake.waitFor((push) => push.payload.body === "Alerts are on for this device", `PC ${name}'s test push`, 20_000);
      await page.getByTestId("push-health-hint").getByText("Test notification sent.", { exact: false }).waitFor();
      assert.ok(received.vapidValid, `PC ${name}'s push carries a valid VAPID signature`);
      assert.equal(received.vapidKey, server.publicKey(), `PC ${name}'s push is signed with PC ${name}'s own VAPID key`);
      assert.equal(other.received.length, before, `PC ${name}'s test push reached no other device`);
      say(`push: PC ${name} Send test -> its fake push service decrypted (RFC 8291 aes128gcm) ${JSON.stringify(received.payload)}; urgency ${received.urgency}; VAPID valid, k = PC ${name}'s key ${received.vapidKey.slice(0, 16)}…`);
    }
    assert.equal(fakeA.received.length, 1);
    assert.equal(fakeB.received.length, 1);
    assert.notEqual(pushA.publicKey(), pushB.publicKey(), "each PC its own VAPID key");
    const direct = requests.filter((line) => line.includes(`127.0.0.1:${app.port}`) || line.includes(`127.0.0.1:${app2.port}`));
    assert.deepEqual(direct, [], "the page never reached either PC except through the relay");
    say(`push: fake A received ${fakeA.received.length}, fake B received ${fakeB.received.length}; ${requests.length} page requests, none to either PC's own address (${base}, ${base2})`);
    keep("task-18-push.txt", `# relay-shell-browser-qa (l): push alerts over the relay, two PCs in one shell origin\n${push.join("\n")}\n`);

    // (l2) the sidebar's other PCs (apps/web/src/lib/relay/otherPcs.ts): on PC A's page, Laptop (PC B) is a fold-able tree of its
    // own, reached on a relay session the page opens while it is unfolded and drops while the page is hidden
    {
      const trees: string[] = [];
      const tellTree = (line: string): void => { trees.push(line); note(line); };
      await closeMarked(pageB);
      const workspace = await workspaceCreate({ cwd: stateDir2, label: "Laptop tree" });
      try {
        const toB = () => bridgeA.sockets.filter((socket) => socket.url.includes(B));
        const openToB = () => toB().filter((socket) => !socket.ended).length;
        const shotTree = async (name: string): Promise<void> => { if (evidence) await pageA.screenshot({ path: join(evidence, `task-18-tree-${name}.png`), animations: "disabled" }); };
        const setHidden = (hidden: boolean) => pageA.evaluate((hidden) => {
          Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (hidden ? "hidden" : "visible") });
          Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
          document.dispatchEvent(new Event("visibilitychange"));
        }, hidden);
        await pageA.setViewportSize({ width: 1280, height: 800 });
        await pageA.goto(scopeOf(A));
        await inApp(pageA);
        const laptop = pageA.locator('.machine-group[aria-label="PC Laptop"]');
        const fold = laptop.locator("button.machine-title[aria-expanded]");
        await fold.waitFor();
        // the page's own PC folded, so the shots show the other PC's tree
        const own = pageA.locator(".machine-group").first().locator("button.machine-title[aria-expanded]");
        if (await own.getAttribute("aria-expanded") === "true") await own.click();
        // a pane of Laptop drawn from Laptop's own session: connected, its output shown
        const drawn = pageA.locator(`.terminal-stack[data-pane-owner*="shell-pc-${B}"][data-pane-content]`);
        const sessionsBefore = toB().length;
        assert.equal(await pageA.locator(`a[href="/s/${B}/"]`).count(), 0, "Laptop is no link to its own page any more");
        assert.equal(await fold.getAttribute("aria-expanded"), "false", "another PC starts folded");
        assert.equal(openToB(), 0, "a folded PC is not connected");
        await fold.click();
        const row = laptop.locator(".workspace-select", { hasText: "Laptop tree" });
        await row.waitFor();
        assert.equal(openToB(), 1, "one relay session for the unfolded PC");
        tellTree(`tree: Laptop listed folded on PC A's page with no /s/ link and no session to it (${sessionsBefore} before); unfolded -> its workspace "Laptop tree" under it over 1 session of its own`);
        const path = new URL(pageA.url()).pathname;
        await row.click();
        await pageA.waitForFunction(() => document.querySelector('.machine-group[aria-label="PC Laptop"] .workspace-select[aria-current="true"]') !== null);
        assert.equal(new URL(pageA.url()).pathname, path, "picking Laptop's workspace keeps PC A's page");
        await drawn.waitFor();
        // Laptop's herdr read from Laptop's own /api/health: no "herdr offline" for its pane
        await pageA.locator(".pill-offline").waitFor({ state: "detached" });
        await shotTree("1280");
        await setHidden(true);
        await bounded(bridgeA.until(() => openToB() === 0), "Laptop's session ended while the page is hidden");
        await setHidden(false);
        await bounded(bridgeA.until(() => openToB() === 1), "Laptop's session opened again when the page showed");
        await row.waitFor();
        await drawn.waitFor();
        tellTree(`tree: picked Laptop's workspace -> still on ${path}, its terminal drawn from Laptop's session; page hidden -> that session closed; shown -> one session again and the terminal back`);
        await pageA.setViewportSize({ width: 390, height: 844 });
        await pageA.locator(".drawer-toggle").click();
        await pageA.locator(".sidebar.is-open").waitFor();
        await row.waitFor();
        await shotTree("390");
        keep("task-18-tree.txt", `# relay-shell-browser-qa (l2): another PC as a tree on a PC's page\n${trees.join("\n")}\n`);
      } finally {
        await workspaceClose(workspace.workspace.workspace_id);
      }
    }

    const pending: string[] = [];
    const tell = (line: string): void => { pending.push(line); note(line); };
    const worker = context.serviceWorkers().find((candidate) => candidate.url() === `${scopeOf(A)}sw.js`);
    assert.ok(worker, "PC A's worker is running");
    const fakeA2 = await startFakePushService();
    const fakeA3 = await startFakePushService();
    fakes.push(fakeA2, fakeA3);
    await closeMarked(pageA);
    await closeMarked(pageB);
    assert.equal(context.pages().length, 0);
    const registrations = new Map<string, number>();
    const firstOf = new Map<string, ReturnType<typeof deferred<void>>>([[fakeA2.subscription.endpoint, deferred<void>()], [fakeA3.subscription.endpoint, deferred<void>()]]);
    const removedOf = new Map<string, ReturnType<typeof deferred<void>>>([[fakeA.subscription.endpoint, deferred<void>()], [fakeA2.subscription.endpoint, deferred<void>()]]);
    const statusOf = new Map<string, ReturnType<typeof deferred<void>>>([[fakeA2.subscription.endpoint, deferred<void>()]]);
    const subscribe = pushA.subscribe.bind(pushA);
    const unsubscribe = pushA.unsubscribe.bind(pushA);
    const status = pushA.status.bind(pushA);
    pushA.subscribe = (subscription, ...rest) => {
      registrations.set(subscription.endpoint, (registrations.get(subscription.endpoint) ?? 0) + 1);
      firstOf.get(subscription.endpoint)?.resolve();
      subscribe(subscription, ...rest);
    };
    pushA.unsubscribe = (endpoint) => { removedOf.get(endpoint)?.resolve(); unsubscribe(endpoint); };
    pushA.status = (subscription, owner) => { statusOf.get(subscription.endpoint)?.resolve(); return status(subscription, owner); };
    const countOf = (fake: FakePushService): number => registrations.get(fake.subscription.endpoint) ?? 0;
    const rotate = (fresh: FakePushService, old: FakePushService) => worker.evaluate(async ({ fresh, old }) => {
      const as = (json: { endpoint: string }) => ({ endpoint: json.endpoint, options: { applicationServerKey: null }, toJSON: () => json });
      const event = new ExtendableEvent("pushsubscriptionchange");
      const waits: Promise<unknown>[] = [];
      Object.defineProperties(event, {
        newSubscription: { value: as(fresh) }, oldSubscription: { value: as({ endpoint: old }) },
        waitUntil: { value: (work: Promise<unknown>) => { waits.push(work); } },
      });
      const windows = (await (self as unknown as ServiceWorkerGlobalScope).clients.matchAll({ type: "window", includeUncontrolled: true })).length;
      self.dispatchEvent(event);
      await Promise.all(waits);
      const db = await new Promise<IDBDatabase>((resolve, reject) => { const request = indexedDB.open("ovis-relay", 2); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
      const record = await new Promise<unknown>((resolve) => { const request = db.transaction("pending-push").objectStore("pending-push").getAll(); request.onsuccess = () => resolve(request.result); });
      db.close();
      return { windows, record };
    }, { fresh: { endpoint: fresh.subscription.endpoint, expirationTime: null, keys: fresh.subscription.keys }, old: old.subscription.endpoint });
    const browserHolds = (fake: FakePushService) => context.addInitScript(({ id, json }) => { localStorage.setItem(`qa-push-json:${id}`, JSON.stringify(json)); }, { id: A, json: fake.subscription });
    const pendingCleared = (page: Page) => page.waitForFunction(async () => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => { const request = indexedDB.open("ovis-relay", 2); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
      const count = await new Promise<number>((resolve) => { const request = db.transaction("pending-push").objectStore("pending-push").count(); request.onsuccess = () => resolve(request.result); });
      db.close();
      return count === 0;
    }, undefined, { polling: 100, timeout: 20_000 });

    const first = await rotate(fakeA2, fakeA);
    assert.equal(first.windows, 0, "no window client was open");
    assert.deepEqual(first.record, [{ server_id: A, subscription: { endpoint: fakeA2.subscription.endpoint, expirationTime: null, keys: fakeA2.subscription.keys }, old_endpoint: fakeA.subscription.endpoint }]);
    assert.equal(countOf(fakeA2), 0, "the worker could not and did not reach the PC");
    tell(`pending (permission granted): pushsubscriptionchange in PC A's worker (${scopeOf(A)}sw.js) with ${first.windows} window clients -> IndexedDB ovis-relay/pending-push = ${JSON.stringify(first.record)}`);
    await browserHolds(fakeA2);
    const granted = await context.newPage();
    csp.push(await watchCsp(granted));
    await granted.goto(scopeOf(A));
    await inApp(granted);
    assert.equal(await granted.evaluate(() => Notification.permission), "granted", "notification permission stays granted for this start");
    await bounded(firstOf.get(fakeA2.subscription.endpoint)!.promise, "the start registered the kept subscription");
    await bounded(removedOf.get(fakeA.subscription.endpoint)!.promise, "the start dropped the old endpoint");
    await bounded(statusOf.get(fakeA2.subscription.endpoint)!.promise, "the app's load-time registration finished and asked after the subscription");
    await pendingCleared(granted);
    assert.equal(countOf(fakeA2), 1, "one start, with alerts allowed, registered the kept subscription exactly once");
    assert.notEqual(registered(pushA, fakeA2, deviceA), null, "PC A holds the new subscription for the relay device");
    assert.equal(registered(pushA, fakeA, deviceA), null, "PC A dropped the old one");
    assert.equal(registered(pushB, fakeA2, deviceB), null, "PC B never heard of PC A's new subscription");
    assert.notEqual(registered(pushB, fakeB, deviceB), null, "PC B keeps its own subscription");
    tell(`pending (permission granted): next start of ${scopeOf(A)} with Notification.permission "granted" and the browser holding ${fakeA2.subscription.endpoint} -> POST /api/push/subscribe once and DELETE ${fakeA.subscription.endpoint} over the relay, owner ${deviceA}; the app's load-time registration finished (POST /api/push/status reached PC A) with registrations of the kept subscription = ${countOf(fakeA2)}; record cleared; PC B untouched`);
    await closeMarked(granted);

    const second = await rotate(fakeA3, fakeA2);
    assert.equal(second.windows, 0, "no window client was open");
    assert.equal(countOf(fakeA3), 0);
    tell(`pending (permission cleared): second rotation with ${second.windows} window clients -> record ${JSON.stringify(second.record)}`);
    await browserHolds(fakeA3);
    await context.clearPermissions();
    const boot = await context.newPage();
    csp.push(await watchCsp(boot));
    await boot.goto(scopeOf(A));
    await inApp(boot);
    await bounded(firstOf.get(fakeA3.subscription.endpoint)!.promise, "the next start registered the kept subscription");
    await bounded(removedOf.get(fakeA2.subscription.endpoint)!.promise, "the next start dropped the old endpoint");
    await pendingCleared(boot);
    assert.notEqual(registered(pushA, fakeA3, deviceA), null, "PC A holds the newest subscription for the relay device");
    assert.equal(registered(pushA, fakeA2, deviceA), null, "PC A dropped the one before");
    assert.equal(registered(pushB, fakeA3, deviceB), null, "PC B never heard of it");
    tell(`pending (permission cleared): next start -> POST /api/push/subscribe ${fakeA3.subscription.endpoint} and DELETE ${fakeA2.subscription.endpoint} over the relay, owner ${deviceA}; record cleared`);
    await boot.reload();
    await inApp(boot);
    await pcConnections(1, "the reloaded page's earlier connection closed");
    assert.equal(service.status().sessions, 1, "the PC counts the reloaded relay session");
    const answered = await pushA.sendTest(fakeA3.subscription.endpoint);
    assert.ok(answered?.ok, "the new subscription receives PC A's pushes");
    await fakeA3.waitFor((push) => push.payload.body === "Alerts are on for this device", "a push to the new subscription", 20_000);
    assert.equal(countOf(fakeA3), 1, "registered exactly once across two starts");
    assert.equal(countOf(fakeA2), 1, "the earlier one was not registered again");
    tell(`pending (permission cleared): second start registered nothing more; registrations A2 = ${countOf(fakeA2)}, A3 = ${countOf(fakeA3)}; a push to A3 reached its fake (VAPID valid ${fakeA3.received[0]!.vapidValid})`);
    keep("task-18-pending.txt", `# relay-shell-browser-qa (m): a subscription rotated with no window open, registered on the next start once\n${pending.join("\n")}\n`);
    await closeMarked(context);
  }

  {
    const shot19 = async (page: Page, name: string): Promise<void> => { if (evidence) await page.screenshot({ path: join(evidence, `task-19-${name}.png`) }); };
    /** `floor`: the oldest client it says it supports in WELCOME (apps/host/relay/client-floor.ts), this checkout's servers only */
    const skewPc = async (version: string, updates?: UpdateService, floor?: string) => {
      const dir = mkdtempSync(join(tmpdir(), "ovis-relay-skew-qa-"));
      const ready = deferred<void>();
      const pcRelay = new RelayService({ stateDir: dir, relay: RELAY, serverVersion: version, ...(floor ? { minSupportedClient: floor } : {}), connect: (url) => {
        const socket = new WebSocket(relayUrl(url));
        socket.addEventListener("message", (event) => { if (typeof event.data === "string" && event.data.includes('"sync"')) ready.resolve(); });
        return socket;
      } });
      const pc = createServer({ port: 0, hostname: "127.0.0.1", stateDir: dir, token: "", tailscaleOwner: null, sidecar: false, relay: pcRelay, ...(updates ? { updates } : {}) });
      const at = `http://127.0.0.1:${pc.port}`;
      const post = (path: string) => fetch(`${at}/api/relay${path}`, { method: "POST", headers: { origin: at, "x-herdr-update": "1" } });
      assert.equal((await post("/start")).status, 200);
      await bounded(ready.promise, `the PC reporting ${version} synced with the relay`);
      const offer = decodeOffer((JSON.parse(await (await post("/offer")).text()) as { url: string }).url);
      if (!offer) throw new Error("the skew PC gave no offer");
      return { offer: { ...offer, name: `PC ${version}` }, devices: pc.context.services.devices, stop: async () => { await pcRelay.shutdown(); await pc.stop(); rmSync(dir, { recursive: true, force: true }); } };
    };
    const { below, newer } = relayShellQaVersions(shellVersion, MIN_SERVER_VERSION);
    const fakeUpdates = () => {
      const requests: UpdateRequest[] = [];
      const installed = deferred<void>();
      let phase: UpdateStatus["phase"] = "idle";
      const service: UpdateService = {
        status: () => ({ managed: true, auto_update: false, phase, current_revision: "a".repeat(40), latest_revision: "b".repeat(40),
          current_version: below, latest_version: MIN_SERVER_VERSION, available: true, checked_at: new Date().toISOString(),
          blocked_reason: null, error: null, step: phase === "building" ? "build" : null, revision_bound_install: true }),
        notes: () => noUpdateNotes(), installed: () => noInstalledNotes(),
        request: (request) => { requests.push(request); if (request.command === "install") { phase = "building"; installed.resolve(); } },
      };
      return { service, requests, installed: installed.promise };
    };
    const lines: string[] = [`# shell ${shellVersion} (package.json), MIN_SERVER_VERSION ${MIN_SERVER_VERSION}`];

    {
      const updates = fakeUpdates();
      const pc = await skewPc(below, updates.service);
      try {
        const { context, page } = await open();
        await pairFrom(page, pc.offer);
        await state(page, "pc-outdated").waitFor();
        await page.getByRole("heading", { name: `Update Ovis on PC ${below}` }).waitFor();
        assert.equal(await page.locator(".app").count(), 0, "no app for a PC below the minimum");
        assert.equal(await page.locator(".relay-shell-command").count(), 0, "a managed PC shows no steps by hand");
        assert.deepEqual(updates.requests, [], "nothing is installed before the tap");
        await page.getByRole("button", { name: "Update now" }).click();
        await bounded(updates.installed, "the PC's update service received the install");
        assert.equal(updates.requests.length, 1, "one install of the release on offer, no check first");
        const [asked] = updates.requests as { command?: string; expected_revision?: string; install_id?: string }[];
        assert.deepEqual([asked?.command, asked?.expected_revision], ["install", "b".repeat(40)], "one install of the release on offer, no check first");
        assert.match(asked?.install_id ?? "", INSTALL_ID, "the install carries the id its 202 gave");
        await page.locator(".relay-shell-detail", { hasText: "Step 4 of 5: Building the app" }).waitFor();
        await page.getByRole("status").filter({ hasText: "Step 4 of 5: Building the app" }).waitFor({ state: "attached" });
        await shot19(page, "update");
        note(`pc-outdated (managed): WELCOME ${below} < ${MIN_SERVER_VERSION} -> update screen; Update now -> POST /api/updates/install over the relay -> fake service recorded ${JSON.stringify(updates.requests)}; progress from GET /api/updates`);
        await closeMarked(context);
      } finally { await pc.stop(); }
    }

    {
      const pc = await skewPc(below);
      try {
        const { context, page, bridge } = await open();
        await pairFrom(page, pc.offer);
        await state(page, "pc-outdated").waitFor();
        await page.locator(".relay-shell-command").first().waitFor();
        assert.equal(await page.getByRole("button", { name: "Update now" }).count(), 0, "no Update button for an unmanaged install");
        assert.match(await page.locator(".relay-shell-command").first().innerText(), /curl -fsSL https:\/\/ovis\.sh\/install\.sh \| sh/);
        assert.match(await page.locator(".relay-shell-command").nth(1).innerText(), /herdr plugin install ovis-sh\/ovis/);
        await shot19(page, "instructions");
        note(`pc-outdated (unmanaged): WELCOME ${below}, GET /api/updates managed=false -> installer one-liner and plugin steps, no Update button`);
        const enrolled = pc.devices.list(null).map((device) => device.id);
        assert.equal(enrolled.length, 1, "the pairing enrolled one device");
        await bounded(bridge.next(), "the pairing socket");
        await page.getByRole("button", { name: "Try again" }).click();
        await bounded(bridge.next(), "Try again opened a new relay socket");
        await page.locator('main[data-relay-state="pc-outdated"] .relay-shell-command, main[data-relay-state="code-expired"]').first().waitFor();
        assert.equal(await state(page, "code-expired").count(), 0, "Try again never re-sends the spent pairing code");
        assert.equal(await state(page, "pc-outdated").count(), 1, "Try again lands on the instructions again while the PC is still old");
        assert.deepEqual(pc.devices.list(null).map((device) => device.id), enrolled, "the same device, still enrolled, signed in again");
        const retried = (await saved(page, pc.offer.server_id))?.device_id;
        assert.equal(retried, enrolled[0], "the phone kept the device id it was given");
        await shot19(page, "retry");
        keep("task-19-retry.txt", `# unmanaged PC at ${below}: instructions -> Try again\nsockets: ${bridge.sockets.length}\nstate after retry: pc-outdated (code-expired count 0)\nenrolled devices before: ${JSON.stringify(enrolled)}\nenrolled devices after: ${JSON.stringify(pc.devices.list(null).map((device) => device.id))}\nphone's saved device_id: ${retried}\n`);
        note(`pc-outdated retry: Try again -> AUTH with the saved key -> instructions again; device ${enrolled[0]} still enrolled, no code-expired`);
        await closeMarked(context);
      } finally { await pc.stop(); }
    }

    {
      const pc = await skewPc(newer);
      try {
        const { context, page } = await open();
        const loads: string[] = [];
        page.on("load", () => loads.push(page.url()));
        await pairFrom(page, pc.offer);
        await pairedStraightIn(page);
        await inApp(page);
        lines.push(`server ${newer}: paired, then straight to the app across the reload`);
        assert.equal(loads.length, 2, `the pairing load and exactly one reload (loads: ${JSON.stringify(loads)})`);
        await page.reload();
        await inApp(page);
        assert.equal(loads.length, 3, `a later visit on the same stale shell connects without reloading again (loads: ${JSON.stringify(loads)})`);
        lines.push(`server ${newer} (newer than shell ${shellVersion}): paired, reloaded once (service worker update), then the app; page loads ${String(loads.length)} = pairing + one automatic reload + one manual reload; no loop`);
        note(`server-newer: ${newer} > shell ${shellVersion} -> one reload -> app; a manual reload connects without another`);
        await closeMarked(context);
      } finally { await pc.stop(); }
    }
    {
      const { context, page } = await open();
      const loads: string[] = [];
      page.on("load", () => loads.push(page.url()));
      await pairFrom(page, await serverOffer("Same PC"));
      await pairedStraightIn(page);
      await inApp(page);
      assert.equal(loads.length, 1, `no reload for a server at the shell's own version (loads: ${JSON.stringify(loads)})`);
      lines.push(`server ${shellVersion} (the shell's own version): paired -> app, ${loads.length} page load, no reload, no update screen`);
      note(`same version: ${shellVersion} -> app directly`);
      await closeMarked(context);
    }
    if (resolve(tree.dir) === resolve(repo)) {
      // the phone app's own copy of the client: what the app sets at document start (next/bridge/lib/appShell.ts)
      const bundled = (context: BrowserContext) => context.addInitScript(() => {
        Object.defineProperty(window, "__ovisAppShell", { value: { bundled: true, platform: "android", appVersion: "1.1.0", build: 15 } });
      });
      {
        const pc = await skewPc(newer, undefined, newer);
        try {
          const { context, page } = await open({ theme: "light" });
          await bundled(context);
          const loads: string[] = [];
          page.on("load", () => loads.push(page.url()));
          await pairFrom(page, pc.offer);
          await state(page, "app-outdated").waitFor();
          await page.getByRole("heading", { name: "Update the app" }).waitFor();
          await page.getByText(`PC ${newer} needs a newer version of this app.`).waitFor();
          const store = page.getByRole("link", { name: "Open the store" });
          assert.equal(await store.getAttribute("href"), "https://play.google.com/store/apps/details?id=sh.ovis.app", "the store page of the app's platform");
          assert.equal(await page.locator(".app").count(), 0, "no app for a PC that no longer supports this copy");
          assert.equal(loads.length, 1, `the app's own copy never reloads for a newer PC (loads: ${JSON.stringify(loads)})`);
          assert.equal(pc.devices.list(null).length, 1, "the pairing itself was made: the updated app opens the PC by it");
          await shot19(page, "app-outdated-en");
          await page.evaluate(() => sessionStorage.setItem("qa-language", "ko"));
          await page.reload();
          await state(page, "app-outdated").waitFor();
          await page.getByRole("heading", { name: "앱을 업데이트하세요" }).waitFor();
          await page.getByRole("link", { name: "스토어 열기" }).waitFor();
          assert.equal(await page.locator(".app").count(), 0, "opened again, the PC is still held behind the update");
          await shot19(page, "app-outdated-ko");
          assert.equal(loads.length, 2, `only the reload this test made (loads: ${JSON.stringify(loads)})`);
          await page.evaluate(() => sessionStorage.removeItem("qa-language"));
          lines.push(`server ${newer} with floor ${newer}, the app's own copy at ${shellVersion}: paired, then Update the app (store link, Back), no app and no reload; again after a reload, in Korean`);
          note(`app-outdated: WELCOME min_supported_client ${newer} > the app's own copy ${shellVersion} -> Update the app with the Google Play page; no app, no reload`);

          const other = await skewPc(newer);
          try {
            await page.getByRole("button", { name: "뒤로" }).click();
            await state(page, "app-outdated").waitFor({ state: "detached" });
            const before = loads.length;
            await pairFrom(page, other.offer);
            await pairedStraightIn(page);
            await inApp(page);
            assert.equal(loads.length, before + 1, `a newer PC that still supports this copy opens with no reload (loads: ${JSON.stringify(loads)})`);
            lines.push(`server ${newer} with the default floor, the same app copy: paired -> app, no reload`);
            note(`app copy, newer PC: ${newer} > ${shellVersion} with the floor below it -> the app opens in this copy, no reload`);
          } finally { await other.stop(); }
          await closeMarked(context);
        } finally { await pc.stop(); }
      }
      {
        const { context, page } = await open();
        const offer = await serverOffer("Same PC");
        await pairFrom(page, offer);
        await pairedStraightIn(page);
        const scope = await page.evaluate(async () => (await navigator.serviceWorker.ready).scope);
        assert.equal(scope, scopeOf(offer.server_id), "the hosted page registered its PC's worker");
        await page.reload();
        await inApp(page);
        assert.ok(await page.evaluate(() => navigator.serviceWorker.controller !== null), "the hosted page is now served by its worker");
        assert.ok((await page.evaluate(() => caches.keys())).length > 0, "the worker kept caches");
        const marker = `kept-${randomBytes(4).toString("hex")}`;
        await page.evaluate((marker) => localStorage.setItem("qa-retire-marker", marker), marker);
        await bundled(context);
        // the app opens the PC's page anew, a navigation: a page that is itself a reload never reloads (next/bridge/lib/shellMode.ts)
        await page.goto("about:blank");
        const loads: string[] = [];
        page.on("load", () => loads.push(page.url()));
        await page.goto(scopeOf(offer.server_id));
        await inApp(page);
        for (const deadline = Date.now() + 20_000; loads.length < 2;) {
          if (Date.now() > deadline) throw new Error(`the page a worker served did not load again from the app (loads: ${JSON.stringify(loads)})`);
          await Bun.sleep(50);
        }
        await inApp(page);
        const after = await page.evaluate(async () => ({
          registrations: (await navigator.serviceWorker.getRegistrations()).length,
          controlled: navigator.serviceWorker.controller !== null,
          marker: localStorage.getItem("qa-retire-marker"),
        }));
        assert.deepEqual(after, { registrations: 0, controlled: false, marker }, "no worker; web storage kept, the value written before it untouched");
        assert.ok((await saved(page, offer.server_id))?.device_id, "the pairing in IndexedDB stays");
        await page.reload();
        await inApp(page);
        assert.equal(loads.length, 3, `once gone, a later load loads once (loads: ${JSON.stringify(loads)})`);
        assert.equal(await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length), 0, "the app's own copy registers none");
        const left = await page.evaluate(async () => (await caches.keys()).filter((name) => name !== "ovis-files-v1"));
        assert.deepEqual(left, [], "no worker's cache is left");
        lines.push("the app's own copy over a hosted page's worker: unregistered, caches deleted, the page loaded once more without it; pairing and settings kept; none registered after");
        note("app copy: the hosted page's worker and caches removed on its first load, one more load from the app, the pairing kept, no worker registered again");
        await closeMarked(context);
      }
    } else note("the app's own copy: skipped against another server tree");
    keep("task-19-prev.txt", `${lines.join("\n")}\n`);
  }
}
