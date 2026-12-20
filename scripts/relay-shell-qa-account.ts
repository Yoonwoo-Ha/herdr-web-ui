/**
 * Part (n) of scripts/relay-shell-browser-qa.ts: the sign-in screen and Add a PC on app.ovis.sh, routed to the built
 * shell, with the in-memory account service its PCs use too. Run from relayShellQa against this checkout only.
 */
import { visitPcList } from "./relay-qa-list.ts";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BrowserContext, Locator, Page } from "playwright-core";
import { decodeOffer, encodeOffer } from "../packages/mux/relay-offer.ts";
import type { RelayOffer } from "../packages/mux/relay-offer.ts";
import { importPublicKey } from "../packages/mux/relay-e2ee.ts";
import { watchCsp } from "./csp-violations.ts";
import { fulfillFromPages } from "./pages-static.ts";
import { closeMarked, whileOpen } from "./relay-qa-teardown.ts";
import { deferred, bounded, Bridge } from "./relay-shell-qa-harness.ts";
import type { RelayShellHarness } from "./relay-shell-qa-harness.ts";

export async function accountQa(h: RelayShellHarness): Promise<void> {
  const { createServer, RelayService, evidence, keep, RELAY, relayUrl, pages, restartRelay,
    origin, bridgeRelay, csp, note, seed, saved, state, inApp, pairedStraightIn } = h;
  const APP = "https://app.ovis.sh";
  const ACCOUNT_SERVICE = "https://account.ovis.sh";
  const ACCT = "acct_github";
  const { FakeAccountService } = await import("../packages/mux/account-service-fake.ts");
  const fake = new FakeAccountService();
  fake.opensAll = true;
  const lines: string[] = [];
  const log9 = (line: string): void => { lines.push(line); note(`account: ${line}`); };
  const shot9 = async (page: Page, name: string): Promise<void> => { if (evidence) await page.screenshot({ path: join(evidence, `task-9-${name}.png`) }); };
  const until = async (check: () => boolean | Promise<boolean>, what: string, ms = 20_000): Promise<void> => {
    for (const deadline = Date.now() + ms; !(await check());) {
      if (Date.now() > deadline) throw new Error(`${what}: not within ${ms} ms`);
      await Bun.sleep(50);
    }
  };
  const accountSeen = new EventTarget();
  const accountRequest = (line: string, what: string): Promise<void> => bounded(new Promise<void>((resolve) => {
    const hear = (event: Event): void => {
      if ((event as CustomEvent<string>).detail !== line) return;
      accountSeen.removeEventListener("request", hear);
      resolve();
    };
    accountSeen.addEventListener("request", hear);
  }), what);
  const capture = async (page: Page, name: string): Promise<void> => {
    const size = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth, inner: window.innerWidth }));
    assert.ok(size.scroll <= size.client && size.inner === size.client, `${name}: no horizontal overflow (${JSON.stringify(size)})`);
    await shot9(page, name);
    log9(`capture ${name}: scrollWidth ${size.scroll} <= clientWidth ${size.client}, innerWidth ${size.inner}`);
  };

  const pcs9: { stop: () => Promise<void> }[] = [];
  const accountPc = async (name: string) => {
    const dir = mkdtempSync(join(tmpdir(), "ovis-relay-account-qa-"));
    let ready = deferred<void>();
    const pcRelay = new RelayService({ stateDir: dir, relay: RELAY, connect: (url) => {
      const socket = new WebSocket(relayUrl(url));
      socket.addEventListener("message", (event) => { if (typeof event.data === "string" && event.data.includes('"sync"')) ready.resolve(); });
      return socket;
    } });
    const pcHerdrConfig = join(dir, "config.toml");
    writeFileSync(pcHerdrConfig, "[ui]\ncopy_on_select = true\n");
    const pc = createServer({ port: 0, hostname: "127.0.0.1", stateDir: dir, token: "", tailscaleOwner: null, sidecar: false, relay: pcRelay, herdrConfigPath: pcHerdrConfig,
      platform: "linux", accountService: { url: ACCOUNT_SERVICE, fetch: (request) => fake.fetch(request) } });
    const stop = async (): Promise<void> => { await pcRelay.shutdown(); await pc.stop(); rmSync(dir, { recursive: true, force: true }); };
    pcs9.push({ stop });
    const at = `http://127.0.0.1:${pc.port}`;
    const local = (path: string, options: { body?: unknown; headers?: Record<string, string> } = {}) => fetch(`${at}${path}`, {
      method: "POST", headers: { origin: at, "x-herdr-machine": "1", "x-herdr-update": "1", "content-type": "application/json", ...options.headers },
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    });
    assert.equal((await local("/api/relay/start")).status, 200);
    await bounded(ready.promise, `${name} synced with the relay`);
    const response = await local("/api/relay/offer");
    const body = await response.text();
    assert.equal(response.status, 200, `${name} offer: ${body}`);
    const offer: RelayOffer = { ...decodeOffer((JSON.parse(body) as { url: string }).url)!, name };
    const services = pc.context.services;
    return {
      offer, id: offer.server_id, local, mailbox: services.accountMailbox,
      joined: (): boolean => services.devices.account() === ACCT && !services.accountHolds.enrolling(),
      resync: (): Promise<void> => { ready = deferred<void>(); return ready.promise; },
      lastSeen: (): string | null => fake.pcs(ACCT).find((entry) => entry.server_id === offer.server_id)?.last_seen_at ?? null,
    };
  };

  const contexts: BrowserContext[] = [];
  const consoleLines: string[] = [];
  const hosted = async (options: { width: number; height: number; theme: "dark" | "light" }) => {
    const browser = h.browser;
    if (!browser) throw new Error("no browser");
    const mobile = options.width < 600;
    // the worker would fetch past these routes; the shell runs without one
    const context = await browser.newContext({ viewport: { width: options.width, height: options.height }, colorScheme: options.theme, deviceScaleFactor: mobile ? 3 : 1, isMobile: mobile, hasTouch: mobile, serviceWorkers: "block" });
    contexts.push(context);
    const bridge = new Bridge();
    await bridgeRelay(context, bridge);
    await context.route(/^https:\/\/app\.ovis\.sh\//, whileOpen(context, (route) => fulfillFromPages(route, pages)));
    await context.route(/^https:\/\/account\.ovis\.sh\//, async (route) => {
      const request = route.request();
      const cors = { "access-control-allow-origin": APP, "access-control-allow-headers": "authorization, content-type", "access-control-allow-methods": "GET, POST, PUT, DELETE" };
      if (request.method() === "OPTIONS") { await route.fulfill({ status: 204, headers: cors }); return; }
      const path = new URL(request.url()).pathname;
      if (request.method() === "POST" && path === "/v1/devices/challenge") {
        return route.fulfill({ status: 200, headers: cors, json: { challenge_id: "12".repeat(16), challenge: "register-this-sign-in" } });
      }
      if (request.method() === "POST" && path === "/v1/devices") {
        const { key, label } = request.postDataJSON() as { key: string; label?: string };
        const token = (await request.headerValue("authorization"))?.replace(/^Bearer /, "");
        assert.ok(token, "device registration belongs to a sign-in");
        return route.fulfill({ status: 200, headers: cors, json: { key, no: fake.registerSessionKey(token, key, label ?? "Phone") } });
      }
      const body = request.postDataBuffer();
      const answer = await fake.fetch(new Request(request.url(), { method: request.method(), headers: request.headers(), ...(body === null ? {} : { body: new Uint8Array(body) }) }));
      // a redirect fulfilled here is followed on the network, past these routes (to the real app.ovis.sh): the sign-in's
      // way back is a new navigation instead, which the app.ovis.sh route serves
      const location = answer.headers.get("location");
      if (answer.status === 302 && location !== null && location.startsWith(`${APP}/`)) {
        await route.fulfill({ status: 200, contentType: "text/html", body: `<!doctype html><meta http-equiv="refresh" content="0;url=${location.replaceAll("&", "&amp;").replaceAll('"', "&quot;")}">` });
        accountSeen.dispatchEvent(new CustomEvent("request", { detail: `${request.method()} ${new URL(request.url()).pathname}` }));
        return;
      }
      await route.fulfill({ status: answer.status, headers: { ...Object.fromEntries(answer.headers), ...cors }, body: Buffer.from(await answer.arrayBuffer()) });
      accountSeen.dispatchEvent(new CustomEvent("request", { detail: `${request.method()} ${new URL(request.url()).pathname}` }));
    });
    const page = await context.newPage();
    page.setDefaultTimeout(20_000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => { if (message.type() === "warning" || message.type() === "error") consoleLines.push(`${options.width}: ${message.text()}`); });
    await page.addInitScript((theme) => {
      if (localStorage.getItem("ovis:settings") === null) localStorage.setItem("ovis:settings", JSON.stringify({ language: "en", theme }));
    }, options.theme);
    csp.push(await watchCsp(page));
    return { context, page, bridge, errors };
  };
  const setTheme = async (page: Page, theme: "dark" | "light"): Promise<void> => {
    await page.evaluate((theme) => {
      localStorage.setItem("ovis:settings", JSON.stringify({ ...JSON.parse(localStorage.getItem("ovis:settings") ?? "{}") as object, theme }));
    }, theme);
    await page.emulateMedia({ colorScheme: theme });
    await page.reload();
    await page.waitForFunction((theme) => document.documentElement.dataset["theme"] === theme, theme);
  };
  const front = (page: Page) => page.locator('main.relay-add-screen[data-account-state="signed-in"]');
  const pcLink = (page: Page, name: string) => front(page).locator(".relay-add-saved-pc", { hasText: name });
  // signed out with nothing saved here, the front page is Connect a PC: the connect tabs (the desktop's Add a connection
  // order), the relay's sign-in inside the first
  const signInScreen = async (page: Page): Promise<void> => {
    await page.getByRole("heading", { name: "Connect a PC" }).waitFor();
    assert.deepEqual(await page.locator(".connect-start-tabs > button").evaluateAll((tabs) => tabs.map((tab) => [tab.textContent, tab.getAttribute("aria-pressed")])),
      [["Ovis relay", "true"], ["Tailscale", "false"], ["SSH", "false"]], "the three tabs, Ovis relay chosen");
    assert.equal(await page.locator('[data-tab-panel="relay"]').getByRole("button", { name: "Continue with GitHub" }).count(), 1, "the sign-in is inside the relay tab");
    assert.equal(await page.getByRole("heading", { name: /Sign in to your Ovis account/ }).count(), 0, "no sign-in screen first");
    assert.equal(await page.getByRole("button", { name: "Start without signing in" }).count(), 0);
    assert.equal(await page.locator(".relay-shell-pcs, input").count(), 0, "no code field on the relay tab");
  };
  // Tailscale and SSH (behind Add by address): a PC's address in one field with Connect, no sign-in
  const addressTabs = async (page: Page): Promise<void> => {
    for (const tab of ["tailscale", "ssh"] as const) {
      await page.locator(`.connect-start-tabs > [data-tab="${tab}"]`).click();
      const panel = page.locator(`[data-tab-panel="${tab}"]`);
      await panel.waitFor();
      // a browser has no SSH: its tab is Add by address alone, a text link to the field
      if (tab === "ssh") {
        assert.equal(await panel.locator("input").count(), 0, "ssh: no field before Add by address");
        await panel.getByRole("button", { name: "Add by address", exact: true }).click();
      }
      assert.equal(await panel.locator("input").count(), 1, `${tab}: one address field`);
      assert.equal(await panel.getByRole("button", { name: "Connect", exact: true }).count(), 1, `${tab}: Connect`);
      assert.equal(await panel.locator(".account-provider").count(), 0, `${tab}: no sign-in`);
    }
    await page.locator('.connect-start-tabs > [data-tab="relay"]').click();
  };

  try {
    for (const [width, height] of [[390, 844], [1440, 900]] as const) {
      for (const theme of ["dark", "light"] as const) {
        const { context, page } = await hosted({ width, height, theme });
        await page.goto(`${APP}/`);
        await signInScreen(page);
        assert.equal(await page.getByRole("button", { name: /Continue without an account/ }).count(), 0);
        await capture(page, `signin-${width}-${theme}`);
        await addressTabs(page);
        await closeMarked(context);
      }
    }
    log9("connect tabs: Connect a PC, Ovis relay (chosen, Continue with GitHub inside) / Tailscale / SSH (one address field + Connect each); no sign-in screen first, no Start without signing in");

    const pc1 = await accountPc("Desk PC");
    const A = await hosted({ width: 1440, height: 900, theme: "dark" });
    const a = A.page;
    await a.goto(`${APP}/`);
    await signInScreen(a);
    assert.equal(await a.locator('[data-view="my-pcs"], .relay-add-saved-pc').count(), 0, "no list of PCs before a pairing");

    await a.goto(encodeOffer(pc1.offer, APP));
    await state(a, "confirm").waitFor();
    await a.getByRole("button", { name: "Pair", exact: true }).click();
    await pairedStraightIn(a);
    await inApp(a);
    await a.goto(`${APP}/`);
    // signed out with a PC saved here, the front page is My PCs; the sign-in is on its Add a PC, which a wide screen keeps
    // open beside the list (no Add PC button there)
    await a.locator('main.relay-add-screen[data-account-state="signed-out"] [data-view="my-pcs"]').waitFor();
    assert.equal(await a.locator(".relay-add-saved-pc").getAttribute("href"), `/s/${pc1.id}/`, "My PCs lists the PC this device paired, by its page");
    assert.equal(await a.locator('[data-view="my-pcs"]').getByRole("button", { name: "Continue with GitHub" }).count(), 0, "no sign-in on My PCs itself");
    assert.equal(await a.locator('[data-action="add-pc"]').count(), 0, "at 1440 Add a PC stands open beside My PCs, with no Add PC button");
    await capture(a, "local-1440-dark");
    await a.getByRole("heading", { name: "Add PC" }).waitFor();
    assert.equal(await a.locator('[data-tab-panel="relay"]').getByRole("button", { name: "Continue with GitHub" }).count(), 1, "Add PC's relay tab holds the sign-in");
    log9(`local: paired Desk PC ${pc1.id} by QR through the Bun relay, opened it, back on / (the tab's launch is past, so it stays) -> My PCs lists Desk PC at /s/${pc1.id}/, Add a PC beside it at 1440 holding the sign-in`);

    // the sign-in's return opens the PC this device paired, as a launch does: no list of PCs first. Opening it lists it in
    // the account, as Open on its row did
    assert.deepEqual(fake.pcs(ACCT), [], "the directory is empty before the PC is opened");
    const listed = accountRequest(`PUT /v1/pcs/${pc1.id}`, "the shell listed Desk PC in the account");
    await a.getByRole("button", { name: "Continue with GitHub" }).click();
    await inApp(a);
    assert.equal(new URL(a.url()).pathname, `/s/${pc1.id}/`, "the sign-in's return opened Desk PC");
    await listed;
    log9(`account: GitHub sign-in at the fake service -> back on / -> straight into Desk PC (/s/${pc1.id}/), no list first -> PUT /v1/pcs/${pc1.id}`);
    await until(async () => {
      const row = await saved(a, pc1.id);
      if (row?.enrollment === "failed") throw new Error(`Desk PC enrollment failed (bound=${pc1.joined()}): ${consoleLines.slice(-4).join("; ")}`);
      return pc1.joined() && row?.enrollment === "complete";
    }, "Desk PC joined the account and this device recorded completion", 75_000);
    await pc1.mailbox.pull();
    const seenDesk = fake.pcs(ACCT).find((entry) => entry.server_id === pc1.id);
    assert.ok(seenDesk, "Desk PC is listed in the account");
    seenDesk.last_seen_at = new Date(Date.now() - 5 * 60_000).toISOString();
    const seenFirst = pc1.lastSeen();
    assert.equal(seenFirst, seenDesk.last_seen_at, "Desk PC's last_seen_at is five minutes ago");
    // A second bare visit in this tab is My PCs, not another launch.
    await a.goto(`${APP}/`);
    await pcLink(a, "Desk PC").waitFor();
    await capture(a, "front-signed-in-1440-dark");
    // the old control page's address lands on the app as its bare address does: the hash dropped, the front page drawn
    await a.goto(`${APP}/#overview`);
    await pcLink(a, "Desk PC").waitFor();
    await a.waitForURL(`${APP}/#my-pcs`);
    // Reload the old bookmark as a fresh entry in this same tab; the tab already launched.
    await a.evaluate(() => { history.replaceState(null, "", "/#overview"); });
    await a.reload();
    await pcLink(a, "Desk PC").waitFor();
    await a.waitForURL(`${APP}/#my-pcs`);
    log9(`account: PC joined ${ACCT}, mailbox pull -> last_seen_at ${seenFirst}; a second / visit, opening #overview on the list and reloading that bookmark all show My PCs at /#my-pcs`);

    await h.relay!.stop();
    h.relay = null;
    await pc1.mailbox.pull();
    const seenDown = pc1.lastSeen();
    assert.ok(seenDown !== null && Date.parse(seenDown) > Date.parse(seenFirst), `last_seen_at moved on with the relay down (${seenFirst} -> ${seenDown})`);
    assert.deepEqual(A.errors, [], "no page error with the relay gone");
    await capture(a, "relay-stopped-1440-dark");
    await pcLink(a, "Desk PC").click();
    await state(a, "relay-unreachable").waitFor();
    await a.getByRole("heading", { name: "Could not reach this machine" }).waitFor();
    await capture(a, "relay-stopped-open-1440-dark");
    const back = pc1.resync();
    await restartRelay();
    await bounded(back, "Desk PC reconnected to the restarted relay", 45_000);
    await a.getByRole("button", { name: "Check again" }).click();
    await inApp(a);
    log9(`relay stopped: PC pulled again (last_seen_at ${seenDown}), no page error; Desk PC on Add a PC -> relay-unreachable "Could not reach this machine"; relay back -> Check again -> app`);

    const pc2 = await accountPc("Mac mini");
    assert.equal((await pc2.local("/api/account/relay-account", { body: { account: ACCT } })).status, 204, "Mac mini named its account");
    const own = fake.issueToken(ACCT);
    const put = await fake.fetch(new Request(`${ACCOUNT_SERVICE}/v1/pcs/${pc2.id}`, {
      method: "PUT", headers: { authorization: `Bearer ${own}`, "content-type": "application/json" },
      body: JSON.stringify({ label: "Mac mini", public_key: Buffer.from(importPublicKey(pc2.offer.server_public_key)).toString("hex"), relay: RELAY }),
    }));
    assert.equal(put.status, 200, `Mac mini listed itself: ${await put.text()}`);
    const admitted = await fake.fetch(new Request(`${ACCOUNT_SERVICE}/v1/pcs/${pc2.id}/admit`, {
      method: "POST", headers: { authorization: `Bearer ${own}`, "content-type": "application/json" }, body: JSON.stringify({}),
    }));
    assert.equal(admitted.status, 200, `Mac mini admitted: ${await admitted.text()}`);
    assert.equal((await pc2.local("/api/account/one-press", { body: { account: ACCT } })).status, 200, "Mac mini completed one-press add");
    await pc2.mailbox.readSnapshot();
    // #27 (the owner's word): My PCs also lists the account's PCs this device can open (Mac mini listed its key and relay), once each
    await visitPcList(a);
    await pcLink(a, "Desk PC").waitFor();
    // the account's read landing draws its row: waited for, not timed
    await pcLink(a, "Mac mini").waitFor();
    assert.equal(await pcLink(a, "Mac mini").count(), 1, "the front page lists an account PC this device can open, once");
    assert.equal(await pcLink(a, "Mac mini").locator(".phone-pc-tag").textContent(), "Relay", "tagged as a relay PC");
    // Reloading during the first probe drops its answer, but the one-minute check budget survives navigation.
    const macWord = pcLink(a, "Mac mini").locator(".my-pc-state");
    const settled = () => until(async () => (await macWord.allTextContents())[0] !== "Checking…", "Mac mini's status check settled");
    await settled();
    // A return to My PCs still launches nothing and shows the completed check.
    await visitPcList(a);
    await a.locator('[data-view="my-pcs"]').waitFor();
    await pcLink(a, "Mac mini").waitFor();
    await settled();
    const said = (await macWord.allTextContents())[0] ?? null;
    assert.ok(said === null || said === "Seen recently" || said === "On", `Mac mini's word on My PCs: ${said}`);
    assert.equal(await front(a).getByText("Needs approval").count(), 0, "My PCs never says Needs approval");
    await pcLink(a, "Mac mini").click();
    await inApp(a);
    assert.equal(new URL(a.url()).pathname, `/s/${pc2.id}/`, "Mac mini opened directly with the account key");
    await pc2.mailbox.pull();
    await visitPcList(a);
    await pcLink(a, "Mac mini").waitFor();
    assert.equal(await pcLink(a, "Mac mini").count(), 1, "Mac mini is listed once");
    log9(`new PC: Mac mini ${pc2.id} joined ${ACCT} via one-press -> My PCs listed it once -> opened directly via account key`);

    await a.goto(`${APP}/s/${pc1.id}/`);
    await inApp(a);
    const B = await hosted({ width: 390, height: 844, theme: "dark" });
    const b = B.page;
    // Give the phone its own Desk PC pairing before testing its signed-in My PCs menu and Forget controls.
    const phoneOffer = await pc1.local("/api/relay/offer", { headers: { "x-ovis-pairing": "new" } });
    assert.equal(phoneOffer.status, 200, `Desk PC's phone offer: ${await phoneOffer.clone().text()}`);
    const { url } = await phoneOffer.json() as { url: string };
    const phoneLink = decodeOffer(url);
    assert.ok(phoneLink, "Desk PC made a local pairing offer");
    await b.goto(encodeOffer({ ...phoneLink, name: "Desk PC" }, APP));
    await state(b, "confirm").waitFor();
    await b.getByRole("button", { name: "Pair", exact: true }).click();
    await pairedStraightIn(b);
    await inApp(b);
    const provedPhone = await saved(b, pc1.id);
    assert.ok(provedPhone?.device_id, "the signed-out phone saved its local pairing");
    await visitPcList(b);
    await b.locator('[data-action="add-pc"]').click();
    await b.getByRole("button", { name: "Continue with GitHub" }).click();
    await inApp(b);
    // Signing in preserves the existing local pairing on Desk PC.
    await b.reload();
    await inApp(b);
    assert.equal((await saved(b, pc1.id))?.device_id, provedPhone.device_id, "account sign-in preserved the independent local pairing");
    log9("phone: paired Desk PC locally and signed in, then launched the paired PC");

    // The second signed-in browser has no saved pairing for Mac mini: its row opens with the account key.
    assert.equal(await saved(b, pc2.id), null, "the phone has no saved Mac mini pairing before opening it");
    await visitPcList(b);
    const macMini = pcLink(b, "Mac mini");
    assert.equal(await macMini.getAttribute("href"), `/s/${pc2.id}/`, "the Mac mini row links to its page without a pairing offer");
    await macMini.click();
    await inApp(b);
    assert.equal(new URL(b.url()).pathname, `/s/${pc2.id}/`);
    assert.equal(decodeOffer(b.url()), null, "account-key open leaves no pairing offer in the app URL");
    assert.equal(await saved(b, pc2.id), null, "opening with the account key does not persist a local Mac mini pairing");

    // the signed-in front page (My PCs) at both widths and themes, and the pairing link field in its Add a PC's relay tab
    for (const [page, width] of [[a, 1440], [b, 390]] as const) {
      for (const theme of ["dark", "light"] as const) {
        await visitPcList(page);
        await setTheme(page, theme);
        await pcLink(page, "Desk PC").waitFor();
        await capture(page, `front-${width}-${theme}`);
        // a wide screen keeps Add a PC open beside My PCs; a phone opens it from Add PC
        const desk = width >= 1024;
        if (desk) assert.equal(await front(page).locator('[data-view="add-pc"]').count(), 1, "Add a PC stands open beside My PCs at 1440");
        else await front(page).locator('[data-action="add-pc"]').click();
        // Paste pairing link opens its field in place: a bad link says so there and stays to correct
        const linkToggle = front(page).locator('[data-tab-panel="relay"] [data-action="add-link"]');
        await linkToggle.click();
        const linkField = front(page).locator('[data-tab-panel="relay"] input');
        await linkField.fill("not-a-pairing-link");
        await front(page).locator('[data-tab-panel="relay"] button[type="submit"]').click();
        await front(page).locator('[data-tab-panel="relay"] [role="alert"]').waitFor();
        assert.equal(await linkField.inputValue(), "not-a-pairing-link", `a link that does not read stays in its field to correct (${width}px)`);
        await capture(page, `link-field-${width}-${theme}`);
        await linkToggle.click();
        await linkField.waitFor({ state: "detached" });
        // back to My PCs: on a phone Add a PC's Back (and with it goes its own history entry); beside it at 1440 there is none
        if (!desk) await front(page).locator('[data-view="add-pc"] .relay-add-back').click();
        await pcLink(page, "Desk PC").waitFor();
        await page.waitForFunction(() => !Object.keys(history.state ?? {}).includes("ovis:sheet"));
        // the account is in the ⋮ menu at the top of My PCs: who is signed in, Manage account and Sign out, after
        // Forget PCs (Desk PC is this device's own); a row carries no Forget of its own
        assert.equal(await front(page).locator('[data-action="manage-account"]').count(), 0, "no Manage account link on My PCs");
        assert.equal(await front(page).locator('[data-action="forget-pc"]').count(), 0, `no row carries Forget (${width}px)`);
        await front(page).locator('[data-action="account-menu"]').click();
        const menu = page.locator(".row-menu, .row-sheet");
        await menu.getByText("Signed in with GitHub").waitFor();
        assert.deepEqual(await menu.locator("[data-item]").evaluateAll((items) => items.map((item) => item.getAttribute("data-item"))), ["forget-pcs", "manage-account", "sign-out"], `the account menu holds Forget PCs, Manage account and Sign out (${width}px)`);
        await capture(page, `account-menu-${width}-${theme}`);
        await page.keyboard.press("Escape");
        await menu.waitFor({ state: "detached" });
        // a phone's menu is a sheet with a history entry: its Escape goes back, and the next goto must not cut that short
        await page.waitForFunction(() => !Object.keys(history.state ?? {}).includes("ovis:sheet"));
        // Forget PCs: Forget in the chevron's place on Desk PC, whose row opens nothing, until Done
        await front(page).locator('[data-action="account-menu"]').click();
        await menu.locator('[data-item="forget-pcs"]').click();
        await menu.waitFor({ state: "detached" });
        await front(page).locator("li.my-pc", { hasText: "Desk PC" }).locator('[data-action="forget-pc"]').waitFor();
        assert.equal(await front(page).locator("li.my-pc", { hasText: "Desk PC" }).locator("a.relay-add-saved-pc, .relay-shell-pc-glyph").count(), 0, `Desk PC opens nothing while PCs are being forgotten (${width}px)`);
        await capture(page, `forget-pcs-${width}-${theme}`);
        await front(page).locator('[data-action="forget-done"]').click();
        await front(page).locator("li.my-pc", { hasText: "Desk PC" }).locator("a.relay-add-saved-pc").waitFor();
        await page.waitForFunction(() => !Object.keys(history.state ?? {}).includes("ovis:sheet"));
      }
    }
    // a short desktop window with more PCs than it can hold: each pane scrolls on its own under a mouse wheel, so Connect
    // under an opened pairing link field and the last PC stay within reach of a pointer
    const extra = Array.from({ length: 14 }, (_, index) => ({ server_id: (index + 16).toString(16).repeat(16), server_public_key: "qa-extra-key", name: `QA PC ${index + 1}` }));
    await a.setViewportSize({ width: 1024, height: 400 });
    await seed(a, extra);
    await visitPcList(a);
    await pcLink(a, "Desk PC").waitFor();
    await pcLink(a, "QA PC 14").waitFor();
    const listPane = front(a).locator('[data-view="my-pcs"]');
    assert.ok(await listPane.evaluate((pane) => pane.scrollHeight > pane.clientHeight + 100), "My PCs is taller than the 1024x400 window, so its own pane has to scroll");
    await front(a).locator('[data-tab-panel="relay"] [data-action="add-link"]').click();
    const reachable = async (pane: Locator, target: Locator, what: string): Promise<void> => {
      const box = await pane.boundingBox();
      assert.ok(box !== null, `${what}: its pane is drawn`);
      await a.mouse.move(box.x + box.width / 2, box.y + Math.min(box.height / 2, 120));
      await a.mouse.wheel(0, 4_000);
      await a.waitForFunction((element) => { const rect = element!.getBoundingClientRect(); return rect.top >= 0 && rect.bottom <= innerHeight; }, await target.elementHandle(), { timeout: 5_000 })
        .catch(() => assert.fail(`${what} is out of reach at 1024x400: the wheel does not bring it into the window`));
      await target.click({ trial: true });
    };
    await reachable(front(a).locator('[data-view="add-pc"]'), front(a).locator('[data-tab-panel="relay"] button[type="submit"]'), "Connect under the opened pairing link field");
    await reachable(listPane, front(a).locator(".relay-add-saved-pc").last(), "the last PC of 16 in My PCs");
    assert.ok(await listPane.evaluate((pane) => pane.scrollTop > 0), "the wheel scrolled My PCs' own pane");
    await capture(a, "short-window-1024x400");
    await a.evaluate(async (ids) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => { const request = indexedDB.open("ovis-relay", 2); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
      await new Promise<void>((resolve, reject) => { const tx = db.transaction("devices", "readwrite"); for (const id of ids) tx.objectStore("devices").delete(id); tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error); });
      db.close();
    }, extra.map((pc) => pc.server_id));
    await a.setViewportSize({ width: 1440, height: 900 });
    assert.deepEqual([...A.errors, ...B.errors], [], "no page error on either device");
    log9("front page: My PCs, its Add a PC's pairing link field (a bad link stays to correct, toggle closes it), the account menu (Forget PCs first) and Forget PCs' edit state at 1440 and 390, dark and light; at 1024x400 with 16 PCs My PCs scrolls on its own, and Connect and the last PC are reached with the wheel; page errors on both devices: none");
    keep("task-9-account.txt", `# relay-shell-browser-qa (n): the sign-in screen and Add a PC on ${APP} (routed to ${origin}), account service ${ACCOUNT_SERVICE} (packages/mux/account-service-fake.ts), PCs on the Bun relay as ${RELAY}\n${lines.join("\n")}\n`);
  } finally {
    keep("task-9-console.txt", `${consoleLines.join("\n")}\n`);
    for (const context of contexts) await closeMarked(context).catch(() => undefined);
    for (const pc of pcs9) await pc.stop();
  }
}
