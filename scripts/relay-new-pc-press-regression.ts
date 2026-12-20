import { ensureBuiltClient, runClientDir } from "./built-client.ts";
import { paneRead, workspaceClose, workspaceCreate } from "../apps/host/herdr/client.ts";
import { paneStorageId } from "../packages/protocol/machines.ts";
import { shownRow } from "./shown-rows.ts";
import { openSettingsPage } from "./settings-page.ts";
import { visitPcList } from "./relay-qa-list.ts";
/**
 * A signed-in device opening a PC newly admitted by an old account service, in a real
 * browser at a phone's width (390, touch) and a PC's (1440). The hosted shell is dist-shell/, served as Cloudflare Pages
 * serves it and routed in for https://app.ovis.sh; the PC is a real one (createServer) behind a local Bun relay, which
 * the page's relay sockets are bridged to; the account service is the in-memory fake (packages/mux/account-service-fake.ts),
 * routed in for https://account.ovis.sh. Nothing leaves this machine.
 *
 * From the PC's own address, its row in My PCs and a fresh launch, without a Pair press or a join request.
 *
 *   bun run build:shell && bun run check run --build -- bun scripts/relay-new-pc-press-regression.ts
 *
 * UI_EVIDENCE_DIR=<dir> keeps a screenshot of each screen; without it the checks still run.
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { startBunRelay } from "../apps/relay/bun.ts";
import { createServer } from "../apps/host/index.ts";
import { RelayService } from "../apps/host/relay/service.ts";
import { bounded, deferred } from "../apps/host/relay/test-helpers.ts";
import { UsageService } from "../apps/host/services/usage/usage.ts";
import { toBase64Url } from "../packages/crypto/base64url.ts";
import { FakeAccountService } from "../packages/mux/account-service-fake.ts";
import { importPublicKey } from "../packages/mux/relay-e2ee.ts";
import { decodeOffer } from "../packages/mux/relay-offer.ts";
import { ensureEvidenceDir, launchBrowser, saveEvidence } from "./browser-page.ts";
import { appContext } from "./app-context.ts";
import { assertCspClean, watchCsp } from "./csp-violations.ts";
import { fulfillFromPages, loadPagesSite, type PagesSite } from "./pages-static.ts";
import { relayBrowserSocket } from "./relay-browser-bridge.ts";
import { closeMarked, whileOpen } from "./relay-qa-teardown.ts";

await ensureBuiltClient("relay-new-pc-press-regression");
await import("./test-herdr.ts");

const APP = "https://app.ovis.sh";
const ACCOUNT_SERVICE = "https://account.ovis.sh";
const RELAY = "wss://relay.test";
const PHONE = { width: 390, height: 844 } as const;
const DESK = { width: 1440, height: 900 } as const;
type Size = typeof PHONE | typeof DESK;
type Way = "address" | "row" | "launch" | "sidebar";
const evidence = ensureEvidenceDir();
const cleanup: (() => unknown)[] = [];
const fake = new FakeAccountService();
// The service's PC list says how new each PC is (new_until).
fake.opensAll = true;

const shot = (page: Page, name: string): Promise<void> => saveEvidence(page, evidence, `relay-new-pc-press-${name}.png`);

async function checkSidebarMap(page: Page, serverId: string, name: string): Promise<void> {
  const map = page.getByTestId("relay-orbit-map");
  const edge = map.locator('[data-orbit-tie^="viewer:"][data-route="relay"]');
  await edge.waitFor({ timeout: 10_000 });
  const source = await edge.getAttribute("data-from");
  const target = await edge.getAttribute("data-to");
  assert.ok(source && source !== "center" && target?.endsWith(serverId), "the device connects to the sidebar PC");
  assert.equal(await map.locator(`[data-orbit-node="${source}"]`).count(), 1);
  const label = map.locator(`[data-orbit-node="${target}"]`);
  await label.locator(".relay-orbit-sub").filter({ hasText: /Relay · [1-9]\d* ms/ }).waitFor({ timeout: 10_000 });
  await shot(page, `sidebar-map-${name}`);
}

const relay = startBunRelay({ port: 0, limits: { perAddressPerMinute: 10_000, globalPerMinute: 10_000 } });
cleanup.push(() => relay.stop());
const relayUrl = (url: string): string => { const target = new URL(url); return `ws://127.0.0.1:${relay.port}${target.pathname}${target.search}`; };

/**
 * A PC of `account` of its own: its relay on, then added to that account in one press, as `ovis add` and the Mac app's
 * add over SSH end. One a device, so no join or row of another device is in its way (a PC asks the account service about
 * a join at most once in 10 seconds).
 */
async function newPc(account: string, label = "Desk") {
  const dir = mkdtempSync(join(tmpdir(), "ovis-relay-new-pc-press-"));
  const synced = deferred<void>();
  const relayService = new RelayService({ stateDir: dir, relay: RELAY, connect: (url) => {
    const socket = new WebSocket(relayUrl(url));
    socket.addEventListener("message", (event) => { if (typeof event.data === "string" && event.data.includes('"sync"')) synced.resolve(); });
    return socket;
  } });
  const pc = createServer({ distDir: runClientDir(), port: 0, hostname: "127.0.0.1", stateDir: dir, token: "", tailscaleOwner: null, sidecar: false, registerBridge: false,
    relay: relayService, accountService: { url: ACCOUNT_SERVICE, fetch: (request) => fake.fetch(request) }, usage: new UsageService(undefined, []),
    sshCandidates: { sshDir: join(dir, "no-ssh"), readStatus: async () => null } });
  let stopped = false;
  const stop = async (): Promise<void> => { if (stopped) return; stopped = true; await relayService.shutdown(); await pc.stop(); rmSync(dir, { recursive: true, force: true }); };
  cleanup.push(stop);
  const origin = `http://127.0.0.1:${pc.port}`;
  const own = (path: string, body?: unknown) => fetch(`${origin}${path}`, {
    method: body === undefined ? "GET" : "POST", headers: { origin, "x-herdr-machine": "1", "x-herdr-update": "1", "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  assert.equal((await own("/api/relay/start", {})).status, 200, "the PC's relay starts");
  await bounded(synced.promise, 15_000);
  assert.equal((await own("/api/account/relay-account", { account })).status, 204, "the account is named for the PC");
  const identity = pc.context.services.relay.currentIdentity();
  assert.ok(identity, "the PC has a relay identity");
  // the owner's fresh sign-in lists the PC and admits it, and the PC takes the admission on its own key's proof
  const owner = fake.issueToken(account);
  const call = (path: string, method: string, body: unknown) => fake.fetch(new Request(`${ACCOUNT_SERVICE}${path}`, {
    method, headers: { authorization: `Bearer ${owner}`, "content-type": "application/json" }, body: JSON.stringify(body),
  }));
  const listed = await call(`/v1/pcs/${identity.server_id}`, "PUT", { label, public_key: Buffer.from(importPublicKey(identity.public_key)).toString("hex"), relay: RELAY });
  assert.ok(listed.ok, `the PC is listed: ${listed.status} ${await listed.text()}`);
  const admitted = await call(`/v1/pcs/${identity.server_id}/admit`, "POST", {});
  assert.ok(admitted.ok, `the PC is admitted: ${admitted.status} ${await admitted.text()}`);
  const pressed = await own("/api/account/one-press", { account });
  assert.equal(pressed.status, 200, `the PC takes the one press: ${await pressed.text()}`);
  const entry = fake.pcs(account).find((row) => row.server_id === identity.server_id);
  assert.ok(entry?.new_until != null && Date.parse(entry.new_until) > Date.now(), "the account lists the PC as new");
  return { id: identity.server_id, origin, stop, own, offer: { server_id: identity.server_id, server_public_key: identity.public_key, name: label, relay: RELAY },
    sessions: () => relayService.status().sessions, mailbox: pc.context.services.accountMailbox, devices: pc.context.services.devices };
}

async function verifyTerminal(page: Page, serverId: string, workspace: Awaited<ReturnType<typeof workspaceCreate>>): Promise<void> {
  const group = page.locator('.machine-group[aria-label="PC Desk"]');
  await group.locator(`.workspace-group[data-workspace=${JSON.stringify(workspace.workspace.workspace_id)}] .workspace-select`).first().click();
  const paneId = workspace.root_pane.pane_id;
  const terminal = `.terminal-stack[data-pane-owner=${JSON.stringify(paneStorageId(`shell-pc-${serverId}`, paneId))}]`;
  const rows = shownRow(terminal);
  await page.waitForFunction(rows => [...document.querySelectorAll(rows)].some(el => el.textContent?.trim()), rows);
  await page.locator(`${terminal} .xterm-screen`).click();
  await page.keyboard.type("echo device-tree-ok");
  await page.keyboard.press("Enter");
  await page.waitForFunction(rows => [...document.querySelectorAll(rows)].some(el => el.textContent?.trim() === "device-tree-ok"), rows);
  assert.match((await paneRead({ paneId })).text, /^device-tree-ok\s*$/m);
}

/**
 * A device signs in and reaches its account's new PC by `way`, without a pairing press.
 */
async function device(browser: Browser, site: PagesSite, size: Size, way: Way): Promise<void> {
  const name = `${size.width}-${way}`;
  const account = `acct_${name.replaceAll("-", "_")}`;
  const host = way === "sidebar" ? await newPc(account, "Host PC") : null;
  const origin = host?.origin ?? APP;
  const pc = await newPc(account);
  // the provider's sign-in is that account's
  fake.signInAs("github", account);
  const mobile = size.width < 600;
  const context = await browser.newContext({ viewport: size, deviceScaleFactor: mobile ? 3 : 1, isMobile: mobile, hasTouch: mobile, serviceWorkers: "block", locale: "en-US" });
  cleanup.push(() => closeMarked(context));
  await context.addInitScript(() => {
    if (localStorage.getItem("ovis:settings") === null) localStorage.setItem("ovis:settings", JSON.stringify({ language: "en" }));
  });
  await context.route(/^https:\/\/app\.ovis\.sh\//, whileOpen(context, (route) => fulfillFromPages(route, site)));
  const keys: string[] = [];
  let admissionPosts = 0;
  await context.route(/^https:\/\/account\.ovis\.sh\//, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const clientOrigin = request.headers()["origin"] === APP ? APP : origin;
    const cors = { "access-control-allow-origin": clientOrigin, "access-control-allow-headers": "authorization, content-type", "access-control-allow-methods": "GET, POST, PUT, DELETE" };
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    if (path === "/v1/admissions" && request.method() === "POST") admissionPosts++;
    // The sign-in's key goes in the account's device list.
    if (path === "/v1/devices/challenge") return route.fulfill({ status: 200, headers: cors, json: { challenge_id: "12".repeat(16), challenge: "register-this-sign-in" } });
    if (path === "/v1/devices" && request.method() === "POST") {
      const { key, label } = JSON.parse(request.postData() ?? "{}") as { key: string; label?: string };
      keys.push(key);
      return route.fulfill({ status: 200, headers: cors, json: { no: fake.registerDevice(account, key, label ?? "Phone"), key } });
    }
    const body = request.postDataBuffer();
    const answer = await fake.fetch(new Request(request.url(), { method: request.method(), headers: request.headers(), ...(body === null ? {} : { body: new Uint8Array(body) }) }));
    // the provider's way back to the app is a new navigation, which the app.ovis.sh route serves
    const location = answer.headers.get("location");
    if (answer.status === 302 && location?.startsWith(`${APP}/`)) {
      return route.fulfill({ status: 200, contentType: "text/html", body: `<!doctype html><meta http-equiv="refresh" content="0;url=${location.replaceAll("&", "&amp;").replaceAll('"', "&quot;")}">` });
    }
    return route.fulfill({ status: answer.status, headers: { ...Object.fromEntries(answer.headers), ...cors }, body: Buffer.from(await answer.arrayBuffer()) });
  });
  const closed = deferred<void>();
  await context.routeWebSocket(/^wss:\/\/relay\.test\//, (ws) => relayBrowserSocket(ws, () => relayUrl(ws.url()), undefined, undefined, undefined, () => closed.resolve()));
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  const errors: string[] = [], said: string[] = [], went: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => { if (message.type() === "warning" || message.type() === "error") said.push(message.text()); });
  page.on("framenavigated", (frame) => { if (frame === page.mainFrame()) went.push(frame.url()); });
  const where = async (): Promise<string> => `at ${page.url()}, relay state ${await page.locator("main[data-relay-state]").first().getAttribute("data-relay-state").catch(() => "none")}; went ${went.join(" -> ")}; console ${said.join(" | ") || "quiet"}`;

  if (host) {
    // A PC-served browser has a sign-in and no key yet. Only the account service is a fixture.
    const registration = deferred<void>();
    page.on("response", response => {
      if (response.url() === `${ACCOUNT_SERVICE}/v1/devices` && response.request().method() === "POST" && response.ok()) registration.resolve();
    });
    await page.goto(`${origin}/api/health`);
    await page.evaluate(({ service, account, token }) => new Promise<void>((resolve, reject) => {
      const request = indexedDB.open("ovis-account", 1);
      request.onupgradeneeded = () => { request.result.createObjectStore("account"); };
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const tx = request.result.transaction("account", "readwrite");
        tx.objectStore("account").put({ service, account, sign_in_id: "fixture", provider: "github", access_token: token,
          refresh_token: "fixture-refresh", expires_at: Date.now() + 3_600_000 }, "session");
        tx.oncomplete = () => { request.result.close(); resolve(); };
        tx.onabort = () => reject(tx.error);
      };
    }), { service: ACCOUNT_SERVICE, account, token: fake.issueToken(account) });
    try {
      await page.goto(origin, { waitUntil: "domcontentloaded" });
      await bounded(registration.promise, 12_000, "browser sign-in key registration");
      await pc.mailbox.readSnapshot();
      const header = page.getByRole("button", { name: "Expand Desk", exact: true });
      await header.waitFor({ timeout: 12_000 });
      assert.equal(pc.sessions(), 0);
      assert.equal(await page.getByText("Add to this PC", { exact: true }).count(), 0);
      const workspace = await workspaceCreate({ cwd: tmpdir(), label: "browser-pc-account" });
      cleanup.push(() => workspaceClose(workspace.workspace.workspace_id));
      await header.click();
      const opened = page.getByRole("button", { name: "Collapse Desk", exact: true });
      const group = page.locator(".machine-group").filter({ has: opened });
      const workspaceRow = group.locator(`.workspace-group[data-workspace=${JSON.stringify(workspace.workspace.workspace_id)}] .workspace-select`).first();
      await workspaceRow.waitFor({ timeout: 15_000 });
      assert.equal(pc.sessions(), 1);
      assert.equal(await group.getByText("View only", { exact: true }).count(), 0);
      assert.equal(await group.getByRole("button", { name: "New workspace · Desk" }).count(), 1);
      assert.equal(admissionPosts, 0);
      assert.deepEqual(errors, []);
      await opened.click();
      await header.waitFor();
      await header.click();
      await opened.waitFor();
      assert.equal(pc.sessions(), 1);
      await verifyTerminal(page, pc.id, workspace);
      await page.keyboard.press("ControlOrMeta+Shift+Comma");
      await openSettingsPage(page, "PCs & devices");
      await checkSidebarMap(page, pc.id, "account");
      await page.getByRole("button", { name: "Sign out of GitHub", exact: true }).click();
      await bounded(closed.promise, 5_000, "peer session close after sign-out");
      await page.locator('.machine-group[aria-label="PC Desk"]').waitFor({ state: "detached", timeout: 5_000 });
      assert.deepEqual(errors, []);
      console.log("PASS browser account tree: expand, type in the peer terminal, reuse the session and close on sign-out");
    } catch (error) {
      console.error("Browser tree state", await page.locator(".machine-list").innerText({ timeout: 1_000 }).catch(() => "no sidebar"), errors, said.slice(-6));
      throw error;
    }
    await closeMarked(context);
    await pc.stop();
    await host.stop();
    return;
  }

  // a new tab signs in, which registers its key; its sign-in's launch is the launch this runs `way` "launch" by
  await page.goto(`${APP}/`, { waitUntil: "domcontentloaded" });
  await page.locator(".account-provider").first().click();
  await page.locator(".conn-live").waitFor({ state: "attached", timeout: 45_000 });
  if (keys.length !== 1) assert.equal(keys.length, 1, `${name}: the sign-in registered one key (${await where()})`);

  if (way === "address") await page.goto(`${APP}/s/${pc.id}/`, { waitUntil: "domcontentloaded" });
  else if (way === "row") {
    // My PCs, the front page a PC was left for (Back or Cancel), which launches nothing
    await visitPcList(page);
    await page.locator('main.relay-add-screen[data-account-state="signed-in"] a.relay-add-saved-pc').filter({ hasText: "Desk" }).click();
  }
  const verifyOpen = async (): Promise<void> => {
    try { await page.locator(".conn-live").waitFor({ state: "attached", timeout: 45_000 }); }
    catch (error) { throw new Error(`${name}: no account-key open (${await where()})`, { cause: error }); }
    assert.equal(new URL(page.url()).pathname, `/s/${pc.id}/`, `${name}: the app is on the PC's page`);
    assert.ok(went.every((url) => decodeOffer(url) === null), `${name}: none of the navigations used a pairing offer`);
    assert.equal(admissionPosts, 0, `${name}: the tab did not request account approval`);
  };
  await verifyOpen();
  await page.reload({ waitUntil: "domcontentloaded" });
  await verifyOpen();
  await shot(page, `${name}-after`);
  assert.deepEqual(errors, [], `${name}: no page error`);
  await closeMarked(context);
  await pc.stop();
  console.log(`ok ${name}`);
}

/**
 * Account-disabled browser deployment (`OVIS_ACCOUNT_SERVICE_URL=off`):
 * 1. Verifies real Chromium CSP enforcement allows built-in and configured `wss:` relay origins while blocking foreign origins.
 * 2. Verifies a legacy host-stored relay PC credential migrates into IndexedDB, deletes its disk file, and opens the peer
 *    PC's live terminal over the relay with zero CSP violations.
 */
async function accountDisabledBrowserMigration(browser: Browser): Promise<void> {
  const prevAccount = process.env["OVIS_ACCOUNT_SERVICE_URL"];
  const prevRelay = process.env["OVIS_RELAY_URL"];
  const prevCsp = process.env["OVIS_CSP"];
  process.env["OVIS_ACCOUNT_SERVICE_URL"] = "off";
  process.env["OVIS_RELAY_URL"] = RELAY;
  delete process.env["OVIS_CSP"];
  const peerDir = mkdtempSync(join(tmpdir(), "ovis-relay-off-peer-"));
  const hostDir = mkdtempSync(join(tmpdir(), "ovis-relay-off-host-"));
  const synced = deferred<void>();
  const peerRelay = new RelayService({ stateDir: peerDir, relay: RELAY, connect: (url) => {
    const socket = new WebSocket(relayUrl(url));
    socket.addEventListener("message", (event) => { if (typeof event.data === "string" && event.data.includes('"sync"')) synced.resolve(); });
    return socket;
  } });
  const peer = createServer({ distDir: runClientDir(), port: 0, hostname: "127.0.0.1", stateDir: peerDir, token: "", tailscaleOwner: null, sidecar: false, registerBridge: false,
    relay: peerRelay, usage: new UsageService(undefined, []), sshCandidates: { sshDir: join(peerDir, "no-ssh"), readStatus: async () => null } });
  const host = createServer({ distDir: runClientDir(), port: 0, hostname: "127.0.0.1", stateDir: hostDir, token: "", tailscaleOwner: null, sidecar: false, registerBridge: false,
    usage: new UsageService(undefined, []), sshCandidates: { sshDir: join(hostDir, "no-ssh"), readStatus: async () => null } });
  const hostOrigin = `http://127.0.0.1:${host.port}`;
  const peerOrigin = `http://127.0.0.1:${peer.port}`;
  try {
    // Part 1: Real Chromium CSP enforcement without WebSocket monkey-patching (no routeWebSocket).
    const cspContext = await appContext(browser, { viewport: DESK });
    cleanup.push(() => closeMarked(cspContext));
    const cspPage = await cspContext.newPage();
    cspPage.setDefaultTimeout(30_000);
    const response = await cspPage.goto(hostOrigin, { waitUntil: "domcontentloaded" });
    const header = response?.headers()["content-security-policy"] ?? "";
    assert.ok(header.includes(`connect-src 'self' wss://relay.ovis.sh wss://relay-ap.ovis.sh ${RELAY}`), `enforced CSP must allow relay origins with account off: ${header}`);
    assert.ok(!header.includes("account.ovis.sh"), `account origin must stay excluded when OVIS_ACCOUNT_SERVICE_URL=off: ${header}`);
    await cspContext.setOffline(true);
    const blockedUris = await cspPage.evaluate((allowed) => new Promise<string[]>((resolve) => {
      const blocked: string[] = [];
      document.addEventListener("securitypolicyviolation", (event) => {
        const v = event as SecurityPolicyViolationEvent;
        blocked.push(`${v.effectiveDirective || v.violatedDirective}:${v.blockedURI}`);
        if (v.blockedURI.includes("blocked.example")) resolve(blocked);
      });
      // Queue allowed relay origins before the forbidden sentinel so any violation on an allowed origin fires first.
      for (const url of [...allowed, "wss://blocked.example/v1/ws"]) {
        try {
          const ws = new WebSocket(url);
          ws.close();
        } catch { /* synchronous CSP throw or offline close */ }
      }
    }), ["wss://relay.ovis.sh/v1/ws", "wss://relay-ap.ovis.sh/v1/ws", `${RELAY}/v1/ws`]);
    assert.ok(blockedUris.some((entry) => entry.includes("connect-src") && entry.includes("blocked.example")), `CSP enforcement must block foreign wss origin: ${blockedUris.join(", ")}`);
    assert.ok(!blockedUris.some((entry) => entry.includes("relay.ovis.sh") || entry.includes("relay-ap.ovis.sh") || entry.includes("relay.test")), `CSP must allow built-in and configured relay origins: ${blockedUris.join(", ")}`);
    await closeMarked(cspContext);

    // Part 2: Seed a legacy host relay PC credential for `peer`, open `host` with OVIS_ACCOUNT_SERVICE_URL=off,
    // verify automatic migration, disk cleanup, live terminal connection, and zero CSP violations.
    const startRes = await fetch(`${peerOrigin}/api/relay/start`, {
      method: "POST", headers: { origin: peerOrigin, "x-herdr-machine": "1", "x-herdr-update": "1", "content-type": "application/json" }, body: "{}",
    });
    assert.equal(startRes.status, 200, "peer relay starts");
    await bounded(synced.promise, 15_000, "peer synced to relay");
    const identity = peer.context.services.relay.currentIdentity();
    assert.ok(identity, "peer has relay identity");
    const keyPair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
    const spki = toBase64Url(new Uint8Array(await crypto.subtle.exportKey("spki", keyPair.publicKey)));
    const pkcs8 = toBase64Url(new Uint8Array(await crypto.subtle.exportKey("pkcs8", keyPair.privateKey)));
    const offerCode = peer.context.services.devices.pairingForOffer().code;
    const paired = peer.context.services.devices.pairRelay(offerCode, "Legacy host", spki);
    assert.ok(paired, "peer enrolled legacy relay key");
    const legacyDir = join(hostDir, "relay-pcs");
    mkdirSync(legacyDir, { recursive: true, mode: 0o700 });
    writeFileSync(join(legacyDir, "legacy-desk.json"), JSON.stringify({
      v: 1,
      offer: { v: 1, server_id: identity.server_id, server_public_key: identity.public_key, relay: RELAY, name: "Desk" },
      device_id: paired.device.id,
      label: "Legacy host",
      public_spki: spki,
      private_pkcs8: pkcs8,
    }), { mode: 0o600 });
    writeFileSync(join(hostDir, "relay-pcs.json"), JSON.stringify([
      { id: "legacy-desk", name: "Desk", kind: "relay", relay: { server_id: identity.server_id, relay: RELAY }, enabled: true, snapshot: null },
    ]), { mode: 0o600 });

    const context = await appContext(browser, { viewport: DESK });
    cleanup.push(() => closeMarked(context));
    await context.addInitScript(() => {
      if (localStorage.getItem("ovis:settings") === null) localStorage.setItem("ovis:settings", JSON.stringify({ language: "en" }));
    });
    await context.routeWebSocket(/^wss:\/\/relay\.test\//, (ws) => relayBrowserSocket(ws, () => relayUrl(ws.url())));
    const page = await context.newPage();
    page.setDefaultTimeout(30_000);
    const cspWatch = await watchCsp(page);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(hostOrigin, { waitUntil: "domcontentloaded" });
    const headerBtn = page.getByRole("button", { name: "Expand Desk", exact: true });
    await headerBtn.waitFor({ timeout: 15_000 });
    const legacyAfter = await (await fetch(`${hostOrigin}/api/machines/legacy-relay`, { headers: { origin: hostOrigin } })).json() as { pcs: unknown[] };
    assert.deepEqual(legacyAfter.pcs, [], "migrated legacy relay PC was deleted from disk");
    const workspace = await workspaceCreate({ cwd: tmpdir(), label: "browser-pc-account-off" });
    cleanup.push(() => workspaceClose(workspace.workspace.workspace_id));
    await headerBtn.click();
    const opened = page.getByRole("button", { name: "Collapse Desk", exact: true });
    const group = page.locator(".machine-group").filter({ has: opened });
    await group.locator(`.workspace-group[data-workspace=${JSON.stringify(workspace.workspace.workspace_id)}] .workspace-select`).first().waitFor({ timeout: 15_000 });
    await verifyTerminal(page, identity.server_id, workspace);
    await page.keyboard.press("ControlOrMeta+Shift+Comma");
    await openSettingsPage(page, "PCs & devices");
    await checkSidebarMap(page, identity.server_id, "saved");
    assert.deepEqual(errors, [], "no page errors during account-disabled migration");
    assertCspClean([cspWatch], "account-disabled browser migration under enforcing CSP");
    await closeMarked(context);
    console.log("PASS account-disabled browser migration: enforced CSP allows relay wss origins, migrates legacy PC, and runs peer terminal");
  } finally {
    if (prevAccount === undefined) delete process.env["OVIS_ACCOUNT_SERVICE_URL"]; else process.env["OVIS_ACCOUNT_SERVICE_URL"] = prevAccount;
    if (prevRelay === undefined) delete process.env["OVIS_RELAY_URL"]; else process.env["OVIS_RELAY_URL"] = prevRelay;
    if (prevCsp === undefined) delete process.env["OVIS_CSP"]; else process.env["OVIS_CSP"] = prevCsp;
    await peerRelay.shutdown();
    await peer.stop();
    await host.stop();
    rmSync(peerDir, { recursive: true, force: true });
    rmSync(hostDir, { recursive: true, force: true });
  }
}

const shellDir = join(import.meta.dir, "..", "dist-shell");
let code = 0;
try {
  if (!existsSync(join(shellDir, "index.html"))) throw new Error("no dist-shell/: run bun run build:shell first");
  const site = loadPagesSite(shellDir);
  const browser = await launchBrowser();
  cleanup.push(() => closeMarked(browser));
  for (const [size, way] of [[PHONE, "address"], [DESK, "address"], [PHONE, "row"], [DESK, "row"], [PHONE, "launch"], [DESK, "launch"]] as const) await device(browser, site, size, way);
  process.env["OVIS_ACCOUNT_SERVICE_URL"] = ACCOUNT_SERVICE;
  await device(browser, site, DESK, "sidebar");
  await accountDisabledBrowserMigration(browser);
  console.log("PASS relay account-key open: at 390 and 1440, the address, My PCs row, launch, reload and sidebar open without pressing or asking for approval");
} catch (error) {
  code = 1;
  console.error("FAIL relay account-key open:", error);
} finally {
  for (const close of cleanup.reverse()) {
    try { await close(); } catch { /* the run's own result stands */ }
  }
}
process.exit(code);
