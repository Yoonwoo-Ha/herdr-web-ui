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
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { startBunRelay } from "../apps/relay/bun.ts";
import { createServer } from "../apps/host/index.ts";
import { RelayService } from "../apps/host/relay/service.ts";
import { bounded, deferred } from "../apps/host/relay/test-helpers.ts";
import { UsageService } from "../apps/host/services/usage/usage.ts";
import { FakeAccountService } from "../packages/mux/account-service-fake.ts";
import { importPublicKey } from "../packages/mux/relay-e2ee.ts";
import { decodeOffer } from "../packages/mux/relay-offer.ts";
import { ensureEvidenceDir, launchBrowser, saveEvidence, waitUntil } from "./browser-page.ts";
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
type Way = "address" | "row" | "launch" | "sidebar" | "code";
const evidence = ensureEvidenceDir();
const cleanup: (() => unknown)[] = [];
const fake = new FakeAccountService();
// The service's PC list says how new each PC is (new_until).
fake.opensAll = true;

const shot = (page: Page, name: string): Promise<void> => saveEvidence(page, evidence, `relay-new-pc-press-${name}.png`);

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
    relayPcSocket: url => new WebSocket(relayUrl(url)), relay: relayService, accountService: { url: ACCOUNT_SERVICE, fetch: (request) => fake.fetch(request) }, usage: new UsageService(undefined, []),
    tailnetPcs: { readStatus: async () => null }, sshCandidates: { sshDir: join(dir, "no-ssh"), readStatus: async () => null } });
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
  const joins = async (): Promise<unknown[]> => {
    const answer = await own("/api/relay/joins");
    assert.equal(answer.status, 200, "the PC's own window lists its joins");
    return (await answer.json() as { joins: unknown[] }).joins;
  };
  return { id: identity.server_id, origin, joins, stop, own, offer: { server_id: identity.server_id, server_public_key: identity.public_key, name: label, relay: RELAY },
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
  const host = way === "sidebar" || way === "code" ? await newPc(account, "Host PC") : null;
  // Only the exact 127.0.0.1 redirect gets a local sign-in. localhost uses a code, like a tailnet URL.
  const origin = way === "code" ? host!.origin.replace("127.0.0.1", "localhost") : host?.origin ?? APP;
  const pc = await newPc(account);
  // the provider's sign-in is that account's
  fake.signInAs("github", account);
  const mobile = size.width < 600;
  const context = await browser.newContext({ viewport: size, deviceScaleFactor: mobile ? 3 : 1, isMobile: mobile, hasTouch: mobile, serviceWorkers: "block", locale: "en-US" });
  cleanup.push(() => closeMarked(context));
  await context.addInitScript(compact => {
    if (localStorage.getItem("ovis:settings") === null) localStorage.setItem("ovis:settings", JSON.stringify({
      language: "en", ...(compact ? { theme: "dark", sidebarRows: "one" } : {}),
    }));
  }, way === "code" && !mobile);
  await context.route(/^https:\/\/app\.ovis\.sh\//, whileOpen(context, (route) => fulfillFromPages(route, site)));
  const keys: string[] = [];
  let admissionPosts = 0, codeChallenges = 0;
  await context.route(/^https:\/\/account\.ovis\.sh\//, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const clientOrigin = request.headers()["origin"] === APP ? APP : origin;
    const cors = { "access-control-allow-origin": clientOrigin, "access-control-allow-headers": "authorization, content-type", "access-control-allow-methods": "GET, POST, PUT, DELETE" };
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    if (path === "/v1/admissions" && request.method() === "POST") admissionPosts++;
    if (way === "code" && clientOrigin === origin && path === "/v1/devices/challenge") {
      codeChallenges++;
      return route.fulfill({ status: 403, headers: cors, json: { error: { code: "own_sign_in_required" } } });
    }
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
  const where = async (): Promise<string> => `at ${page.url()}, relay state ${await page.locator("main[data-relay-state]").first().getAttribute("data-relay-state").catch(() => "none")}, sheet ${await page.locator("[data-add-pc-phase]").first().getAttribute("data-add-pc-phase").catch(() => "none")}; went ${went.join(" -> ")}; console ${said.join(" | ") || "quiet"}`;

  if (host) {
    // A PC-served browser has a sign-in and no key yet. Only the account service is a fixture.
    const registration = deferred<void>();
    page.on("response", response => {
      if (response.url() === `${ACCOUNT_SERVICE}/v1/devices` && response.request().method() === "POST" && response.ok()) registration.resolve();
    });
    const pairRequests: string[] = [];
    page.on("request", request => {
      const path = new URL(request.url()).pathname;
      if (/^\/api\/machines\/relay\/account\/(start|pair)$/.test(path)) pairRequests.push(path);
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
    }), { service: ACCOUNT_SERVICE, account, token: fake.issueToken(account, { device: way === "code" }) });
    try {
      if (way === "code") {
        // Seed an existing watch link. A directory-only peer and a saved PC share one row style.
        const watched = await newPc(account, "Long-standing workstation");
        const driver = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
        fake.registerDevice(account, Buffer.from(await crypto.subtle.exportKey("spki", driver.publicKey)).toString("base64url"), "Owner");
        await watched.mailbox.readSnapshot();
        const asking = await host.own("/api/machines/relay/account/start", { pc: watched.offer });
        assert.equal(asking.status, 200);
        const { key, ticket } = await asking.json() as { key: string; ticket: string };
        const admit = await fake.fetch(new Request(`${ACCOUNT_SERVICE}/v1/admissions`, { method: "POST",
          headers: { authorization: `Bearer ${fake.issueToken(account)}`, "content-type": "application/json" },
          body: JSON.stringify({ server_id: watched.id, label: "Browser test host", key }) }));
        assert.equal(admit.status, 200);
        const pairing = await host.own("/api/machines/relay/account/pair", { ticket });
        assert.match(await pairing.text(), /"view_only":true/);
        await page.goto(origin, { waitUntil: "domcontentloaded" });
        const showSidebar = async () => {
          await page.locator(".conn-live").waitFor({ state: "attached" });
          if (mobile && !await page.locator("#workspace-drawer.is-open").count()) await page.locator("#drawer-toggle").tap();
        };
        await showSidebar();
        const request = page.getByRole("button", { name: "Request access to Desk", exact: true });
        const watch = page.getByRole("button", { name: "Request access to Long-standing workstation", exact: true });
        await request.waitFor({ timeout: 12_000 });
        await watch.waitFor({ timeout: 12_000 });
        assert.equal(await page.locator(".machine-list a[target=_blank]").count(), 0);
        assert.equal(await page.getByText("Sign in again", { exact: true }).count(), 0);
        assert.equal(await page.getByText("View only", { exact: true }).count(), 1);
        const measure = () => page.locator(".machine-list .machine-header").evaluateAll(headers => headers.map(header => {
          const name = header.querySelector(".machine-name")!;
          const style = getComputedStyle(name);
          return { name: name.textContent, height: header.getBoundingClientRect().height, size: style.fontSize, weight: style.fontWeight };
        }));
        const before = await measure();
        assert.equal(before.length, 3);
        assert.equal(new Set(before.map(row => row.height)).size, 1);
        assert.equal(new Set(before.map(row => row.size)).size, 1);
        assert.equal(before[1]!.weight, before[2]!.weight);
        assert.equal(await page.locator(".machine-list .machine-header").evaluateAll(rows => rows.every(row => row.scrollWidth <= row.clientWidth)), true);
        await saveEvidence(page.locator(".machine-list").first(), evidence, `code-sidebar-${size.width}.png`);
        await page.getByRole("button", { name: "Expand Long-standing workstation", exact: true }).click();
        const expanded = page.getByRole("button", { name: "Collapse Long-standing workstation", exact: true });
        await expanded.waitFor();
        await page.reload({ waitUntil: "domcontentloaded" });
        await showSidebar();
        await request.waitFor();
        await watch.waitFor();
        await expanded.waitFor({ timeout: 5_000 });
        assert.deepEqual(await measure(), before);
        const beforeOpen = page.url();
        assert.equal(admissionPosts, 0, "reload and a watch fold never ask to pair");
        const pending = page.getByTestId("browser-pair");
        const ask = async (target: typeof pc, button: typeof request) => {
          await button.click();
          await pending.locator("[dir=ltr]").waitFor({ timeout: 25_000 });
          await waitUntil(async () => (await target.joins()).length === 1, "destination has a comparison");
          const [join] = await target.joins() as { id: string; digits?: string }[];
          assert.ok(join);
          const digits = (await pending.locator("[dir=ltr]").innerText()).replace(/\s/g, "");
          assert.match(digits, /^\d{6}$/);
          assert.equal(join.digits, digits);
          assert.equal(context.pages().length, 1);
          assert.equal(new URL(page.url()).origin, origin);
          return join.id;
        };
        const reject = await ask(watched, watch);
        assert.equal(await page.getByText("View only", { exact: true }).count(), 1);
        assert.equal((await watched.own("/api/relay/join", { id: reject, decision: "decline" })).status, 200);
        await pending.getByRole("button", { name: "Dismiss" }).click();
        assert.equal(await page.getByText("View only", { exact: true }).count(), 1);
        await ask(pc, request);
        await pending.getByRole("button", { name: "Cancel" }).click();
        await waitUntil(async () => (await pc.joins()).length === 0, "cancel withdraws only this browser request");
        const approved = await ask(pc, request);
        assert.equal(await pending.evaluate(node => node.scrollWidth <= node.clientWidth), true, "approval fits the sidebar");
        await saveEvidence(page.locator(".machine-list").first(), evidence, `inline-approval-${size.width}.png`);
        assert.equal((await pc.own("/api/relay/join", { id: approved, decision: "approve" })).status, 200);
        const tree = page.locator('.machine-group[aria-label="PC Desk"]');
        const workspace = tree.locator(".workspace-group[data-workspace]").first();
        await workspace.waitFor({ state: "attached", timeout: 12_000 });
        assert.equal(await tree.getByText("View only").count(), 0);
        assert.equal(await tree.getByRole("button", { name: "New workspace · Desk" }).count(), 1);
        await page.reload({ waitUntil: "domcontentloaded" });
        await showSidebar();
        await workspace.waitFor({ state: "attached", timeout: 12_000 });
        assert.equal((await pc.joins()).length, 0);
        assert.equal(page.url(), beforeOpen);
        assert.equal(context.pages().length, 1);
        assert.equal(await expanded.count(), 1);
        assert.equal(codeChallenges, 0);
        assert.deepEqual(pairRequests, []);
        assert.equal(admissionPosts, 3);
        if (!mobile) {
          const workspace = await workspaceCreate({ cwd: tmpdir(), label: "inline-paired-terminal" });
          cleanup.push(() => workspaceClose(workspace.workspace.workspace_id));
          await verifyTerminal(page, pc.id, workspace);
          const selected = page.url();
          // Grant the browser a connection to the saved watch PC. The host itself still only watches.
          const control = await ask(watched, watch);
          assert.equal((await watched.own("/api/relay/join", { id: control, decision: "approve" })).status, 200);
          await page.getByRole("button", { name: "New workspace · Long-standing workstation" }).waitFor({ state: "attached" });
          assert.equal(await page.getByText("View only", { exact: true }).count(), 0);
          assert.equal(context.pages().length, 1);
          assert.equal(page.url(), selected);
          const deskDevices = pc.devices.list(null).filter(device => device.via_relay);
          assert.equal(deskDevices.length, 1);
          assert.equal(pc.devices.revoke(deskDevices[0]!.id), true);
          await request.waitFor({ timeout: 12_000 });
          await page.reload({ waitUntil: "domcontentloaded" });
          await showSidebar();
          await request.waitFor({ timeout: 12_000 });
          const controlled = page.getByRole("button", { name: "New workspace · Long-standing workstation" });
          await controlled.waitFor({ state: "attached" });
          assert.equal(admissionPosts, 4, "revocation never starts another comparison");
          assert.equal((await pc.joins()).length, 0);
          // Leave the first page open. Signing out in another window must close both browser sessions.
          const second = await context.newPage();
          await second.goto(origin, { waitUntil: "domcontentloaded" });
          await second.getByRole("button", { name: "New workspace · Long-standing workstation" }).waitFor({ state: "attached" });
          await waitUntil(() => watched.sessions() === 3, "both windows control the PC alongside the saved watch link");
          await second.keyboard.press("ControlOrMeta+Shift+Comma");
          await openSettingsPage(second, "PCs & devices");
          await second.getByRole("button", { name: "Sign out of GitHub", exact: true }).click();
          await controlled.waitFor({ state: "detached", timeout: 8_000 });
          await request.waitFor({ state: "detached", timeout: 8_000 });
          await page.locator('.machine-group[aria-label="PC Long-standing workstation"]').getByText("View only", { exact: true }).waitFor({ state: "attached" });
          await waitUntil(() => pc.sessions() === 0 && watched.sessions() === 1, "only the host watch connection remains after sign-out");
          console.log("PASS revoking one browser pairing, keeping the other and signing out across windows");
        }
        assert.deepEqual(errors, []);
        await closeMarked(context);
        await watched.stop();
        await pc.stop();
        await host.stop();
        console.log("PASS code sign-in sidebar: inline approval, denial, cancellation and reload in one tab");
        return;
      }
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
      assert.deepEqual(pairRequests, []);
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
  const joinsBefore = (await pc.joins()).length;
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
    assert.equal(await page.locator("[data-add-pc-phase]").count(), 0, `${name}: no pairing sheet`);
    assert.equal(admissionPosts, 0, `${name}: the tab did not request account approval`);
    assert.equal((await pc.joins()).length - joinsBefore, 0, `${name}: no join reached the PC`);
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

const shellDir = join(import.meta.dir, "..", "dist-shell");
let code = 0;
try {
  if (!existsSync(join(shellDir, "index.html"))) throw new Error("no dist-shell/: run bun run build:shell first");
  const site = loadPagesSite(shellDir);
  const browser = await launchBrowser();
  cleanup.push(() => closeMarked(browser));
  for (const [size, way] of [[PHONE, "address"], [DESK, "address"], [PHONE, "row"], [DESK, "row"], [PHONE, "launch"], [DESK, "launch"]] as const) await device(browser, site, size, way);
  process.env["OVIS_RELAY_URL"] = RELAY;
  process.env["OVIS_ACCOUNT_SERVICE_URL"] = ACCOUNT_SERVICE;
  await device(browser, site, DESK, "sidebar");
  for (const size of [DESK, PHONE]) await device(browser, site, size, "code");
  console.log("PASS relay account-key open: at 390 and 1440, the address, My PCs row, launch and reload open without pressing or asking for approval");
} catch (error) {
  code = 1;
  console.error("FAIL relay account-key open:", error);
} finally {
  for (const close of cleanup.reverse()) {
    try { await close(); } catch { /* the run's own result stands */ }
  }
}
process.exit(code);
