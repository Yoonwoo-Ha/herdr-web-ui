/**
 * The first door of the new screens (apps/web/bridge/first.ts) end to end: the hosted shell at https://app.ovis.sh, which
 * this browser alone is given from a folder, two PCs, one relay between them, and a stand-in of the account's service.
 * Nothing here reaches the real ones.
 *
 *   bun scripts/next-first-door-trial.ts
 *
 * It builds that shell for itself. FIRST_DOOR_SHELL=<dir> takes one that is built already.
 *
 * It fetches the shell of v0.5.19 (before-shell.ts): what that has kept opens here, and the other way round.
 * SHOTS=1 writes pictures into the output, as base64.
 */
import "./test-herdr.ts";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type BrowserContext, type Page } from "playwright-core";
import { startBunRelay } from "../apps/relay/bun.ts";
import { FakeAccountService } from "../packages/mux/account-service-fake.ts";
import { encodeOffer, decodeOffer, type RelayOffer } from "../packages/mux/relay-offer.ts";
import { appContext } from "./app-context.ts";
import { BEFORE, unpackBefore } from "./before-shell.ts";
import { chromePath } from "./chrome-path.ts";
import { servePagesSite } from "./pages-static.ts";
import { relayBrowserSocket, relayServerTree } from "./relay-browser-bridge.ts";

const APP = "https://app.ovis.sh", ACCOUNT = "https://account.ovis.sh", RELAY = "wss://relay.test", repo = join(import.meta.dir, "..");
const { createServer, RelayService } = await relayServerTree(repo);
let relay = startBunRelay({ port: 0, limits: { perAddressPerMinute: 10_000, globalPerMinute: 10_000 } });
const relayAt = (url: string): string => { const { pathname, search } = new URL(url); return `ws://127.0.0.1:${relay.port}${pathname}${search}`; };
const root = mkdtempSync(join(tmpdir(), "ovis-first-door-"));
const fake = new FakeAccountService();
Object.assign(fake, { opensAll: true, deviceRemoval: true });
fake.signInAs("github", "acct_mine");

async function startPc(name: string, versions: { readonly serverVersion?: string; readonly minSupportedClient?: string } = {}) {
  const stateDir = mkdtempSync(join(root, "state-")), synced = Promise.withResolvers<void>();
  const service = new RelayService({ ...versions, stateDir, relay: RELAY, accountService: ACCOUNT, accountFetch: fake.fetch, connect: (url) => {
    const socket = new WebSocket(relayAt(url));
    socket.addEventListener("message", ({ data }) => { if (typeof data === "string" && data.includes('"sync"')) synced.resolve(); });
    return socket;
  } });
  const app = createServer({ port: 0, hostname: "127.0.0.1", stateDir, token: "", tailscaleOwner: null, relay: service, pushLoopbackHttp: true, accountOpensAll: false, accountService: { url: ACCOUNT, fetch: fake.fetch } });
  const base = `http://127.0.0.1:${app.port}`, post = (path: string) => fetch(`${base}/api/relay${path}`, { method: "POST", headers: { origin: base, "x-herdr-update": "1", "x-ovis-pairing": "new" } });
  assert.equal((await post("/start")).status, 200);
  await synced.promise;
  const offer = async (): Promise<RelayOffer> => ({ ...decodeOffer((await (await post("/offer")).json() as { url: string }).url)!, name });
  /** As the relay page of a PC in no account makes it, once an account was named there: it takes a device only as one of that account. */
  const marked = async (account: string): Promise<RelayOffer> => {
    const named = await fetch(`${base}/api/account/relay-account`, { method: "POST", headers: { origin: base, "x-herdr-machine": "1", "content-type": "application/json" }, body: JSON.stringify({ account, provider: "github" }) });
    assert.ok(named.ok, await named.text());
    const made = await fetch(`${base}/api/relay/offer`, { method: "POST", headers: { origin: base, "x-herdr-update": "1", "x-ovis-no-account-only": "1" } }), said = await made.text();
    assert.equal(made.status, 200, said);
    return { ...decodeOffer((JSON.parse(said) as { url: string }).url)!, name };
  };
  /** From now on it answers as one with 0.5.19, which has its own page for whatever it does not know. */
  const growsOld = (): void => {
    const services = app.context.services as { dispatch: typeof app.context.services.dispatch }, { dispatch } = services;
    services.dispatch = async (request, ...rest) => new URL(request.url).pathname.startsWith("/v1/") ? new Response("<!doctype html>", { headers: { "content-type": "text/html" } }) : dispatch(request, ...rest);
  };
  return { name, app, offer, marked, growsOld, devices: app.context.services.devices, off: () => post("/stop") };
}
const [desk, laptop] = [await startPc("Desk"), await startPc("Laptop")], running = [desk, laptop];
let shell = process.env["FIRST_DOOR_SHELL"];
if (!shell) {
  shell = join(root, "shell");
  const built = Bun.spawnSync([process.execPath, "--bun", join(repo, "node_modules/.bin/vite"), "build", "apps/web/client", "--config", "apps/web/bridge/shell.vite.config.ts", "--outDir", shell, "--emptyOutDir", "--bypass-lock", "--logLevel", "warn"], { cwd: repo, stdout: "inherit", stderr: "inherit" });
  if (built.exitCode !== 0) throw new Error(`the shell did not build (exit ${built.exitCode})`);
}
/** The shell of v0.5.19 as it was published; three tries, as the network of a runner may fail once. */
async function oldShell(): Promise<string> {
  const archive = join(root, "dist-shell.tar.gz"), into = join(root, "old");
  mkdirSync(into);
  for (let left = 2; ; left -= 1) {
    try {
      const answer = await fetch(`https://github.com/ovis-sh/ovis/releases/download/${BEFORE.tag}/dist-shell.tar.gz`, { signal: AbortSignal.timeout(60_000) });
      if (!answer.ok) throw new Error(`the shell of ${BEFORE.tag}: ${answer.status}`);
      await Bun.write(archive, await answer.arrayBuffer());
      break;
    } catch (error) { if (left === 0) throw error; console.warn(error); }
  }
  unpackBefore(archive, into);
  return into;
}
const now = servePagesSite(shell, 0), old = servePagesSite(await oldShell(), 0);
let site = now, carries = false, edits = false, changed = 0;
/** The addresses at which the relay was asked for a PC, each of which names it. */
const dialled: string[] = [];
// what a route below does not answer finds no address: a browser asks for where it was sent on to by itself
const browser = await chromium.launch({ executablePath: chromePath(), headless: true, args: ["--no-sandbox", "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1"] });
const faults: string[] = [], sent: string[] = [], logged: string[] = [];

async function device(more: Parameters<typeof browser.newContext>[0] = {}): Promise<{ context: BrowserContext; page: Page }> {
  const context = await appContext(browser, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, ...more });
  await context.route(`${APP}/**`, async (route) => {
    const { pathname, search } = new URL(route.request().url());
    sent.push(pathname + search);
    // the client of the release stands beside this one, as a build carries it
    const isBefore = carries && (/^\/s\/[^/]+\/before\/$/.test(pathname) || !(await fetch(`http://127.0.0.1:${site.port}${pathname}`, { method: "HEAD" })).ok);
    const answer = await fetch(`http://127.0.0.1:${isBefore ? old.port : site.port}${isBefore ? pathname.replace("/before/", "/") : pathname}${search}`, { redirect: "manual" });
    const bytes = Buffer.from(await answer.arrayBuffer()), isPage = answer.headers.get("content-type")?.includes("text/html");
    await route.fulfill({ status: answer.status, headers: Object.fromEntries(answer.headers), body: carries && isPage && !isBefore ? bytes.toString().replace("<head>", '<head><meta name="ovis-before" content="1">') : bytes });
  });
  await context.route(`${ACCOUNT}/**`, async (route) => {
    const request = route.request(), body = request.postDataBuffer();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: { "access-control-allow-origin": APP, "access-control-allow-headers": "authorization, content-type", "access-control-allow-methods": "GET, POST, PUT, DELETE" } });
    const answer = await fake.fetch(new Request(request.url(), { method: request.method(), headers: await request.allHeaders(), ...body && { body: new Uint8Array(body) } }));
    const on = answer.headers.get("location");
    if (on) return route.fulfill({ contentType: "text/html", body: `<script>location.replace(${JSON.stringify(on)})</script>` });
    await route.fulfill({ status: answer.status, headers: { ...Object.fromEntries(answer.headers), "access-control-allow-origin": APP }, body: Buffer.from(await answer.arrayBuffer()) });
  });
  await context.routeWebSocket(/^wss:\/\/relay\.test\//, (ws) => {
    dialled.push(ws.url());
    // as a relay does that writes into what the two agree on: the PC reads the same, and has got other bytes
    const edited = new Proxy(ws, { get: (from, key) => key !== "onMessage" ? Reflect.get(from, key, from).bind(from) : (hears: (message: string | Buffer) => void) => { from.onMessage((message) => {
      const text = message.toString();
      if (!edits || !text.startsWith("{") || !text.includes("hello")) return hears(message);
      changed += 1;
      hears(typeof message === "string" ? text.replace("{", "{ ") : Buffer.from(text.replace("{", "{ ")));
    }); } });
    relayBrowserSocket(edited, () => relayAt(ws.url()));
  });
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  page.on("pageerror", (error) => { faults.push(String(error)); });
  page.on("console", (line) => { logged.push(line.text()); });
  return { context, page };
}
const shot = async (page: Page, name: string): Promise<void> => { if (process.env["SHOTS"]) console.log(`SHOT ${name} ${(await page.screenshot({ type: "jpeg", quality: 82 })).toString("base64")}`); };
const note = (line: string): void => { console.log(`ok   ${line}`); };
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const inNew = async (page: Page, id: string): Promise<void> => { await page.waitForURL((url) => url.href.startsWith(`${APP}/s/${id}/next/#/`)); await page.locator(".list, .pane").first().waitFor(); };
/** Nobody presses faster than they can read (useMeant). */
const read = async (page: Page): Promise<void> => { await button(page, "Connect").waitFor(); await page.waitForFunction((from) => performance.now() - from > 900, await page.evaluate(() => performance.now())); };
const until = async (said: Promise<void>, what: string): Promise<void> => { let late: ReturnType<typeof setTimeout> | undefined; try { await Promise.race([said, new Promise<never>((_, fail) => { late = setTimeout(() => { fail(new Error(`${what} did not come`)); }, 20_000); })]); } finally { clearTimeout(late); } };
/** The field for a link or an address waits in a sheet, behind the last button of the page, and stays with what is said of it. */
const field = (page: Page) => page.getByRole("dialog").getByRole("textbox", { name: "Link or address of a PC" });
const opensField = async (page: Page): Promise<void> => { if (await field(page).count() === 0) await button(page, "Add PC").or(button(page, "Address · Link")).tap(); await field(page).waitFor(); };
const types = async (page: Page, text: string): Promise<void> => { await opensField(page); await field(page).fill(text); await page.getByRole("dialog").getByRole("button", { name: "Connect", exact: true }).tap(); };
/** What comes up from below chooses nothing under a finger until it has stood for half a second. */
const stands = async (of: ReturnType<Page["getByRole"]>): Promise<void> => { await of.waitFor(); await of.evaluate(() => new Promise<void>((done) => { requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 650))); })); };
/** A PC is forgotten from the menu behind its three points. */
const forgetting = async (page: Page, name: string): Promise<void> => { await button(page, `Actions for ${name}`).tap(); const menu = page.getByRole("dialog", { name: `Actions for ${name}` }); await stands(menu); await menu.getByRole("button", { name: "Forget", exact: true }).tap(); };
/** Somebody is signed in: beside a list of PCs that is one small button, which leads to the account. */
const signedIn = (page: Page): Promise<void> => button(page, "Manage account").waitFor();
const signsOut = async (page: Page): Promise<void> => {
  await signedIn(page);
  if (await page.getByRole("heading", { name: "Your PCs" }).count() === 0) return button(page, "Sign out").tap();
  await button(page, "Manage account").tap();
  await button(page, "Sign out").tap();
  const sure = page.getByRole("alertdialog", { name: "Sign out on this device?" });
  await stands(sure);
  await sure.getByRole("button", { name: "Sign out" }).tap();
};
const links = (offer: RelayOffer): string => encodeOffer(offer, APP);
const enrolled = (pc: typeof desk): number => pc.devices.list(null).length;

try {
  const phone = await device(), { page } = phone;
  await page.goto(`${APP}/`);
  await page.getByRole("heading", { name: "Connect a PC" }).waitFor();
  const html = await (await fetch(`http://127.0.0.1:${now.port}/`)).text();
  assert.match(html, /<div id="root"><div class="boot">.*<\/div><\/div>/, "the phone apps cover the page until that is gone");
  assert.ok(html.includes('<meta name="ovis-next" content="1" />'), "the worker keeps the screens of a PC only where the first page says that there are some");
  assert.equal(await page.locator("#root > .boot").count(), 0);
  await shot(page, "first");
  note("nobody is signed in and no PC is known: the door says what to do");

  const first = await desk.offer();
  await page.goto(links(first));
  await page.getByRole("heading", { name: "Connect this device to “Desk”?" }).waitFor();
  assert.equal(new URL(page.url()).hash, "", "the code has left the address");
  assert.ok(await page.getByText(`PC ID: ${first.server_id.slice(0, 8)}`).isVisible());
  await shot(page, "asks");
  assert.equal(enrolled(desk), 0, "nothing is paired before somebody says so");
  await button(page, "Cancel").tap();
  await page.getByRole("heading", { name: "Connect a PC" }).waitFor();
  assert.equal(enrolled(desk), 0);
  await page.goto(links(first));
  await read(page);
  await button(page, "Connect").tap();
  await inNew(page, first.server_id);
  assert.equal(enrolled(desk), 1);
  note("a link asks first, pairs by one press, and leads into the new screens");

  await page.goto(`${APP}/s/${first.server_id}/next/#/`);
  await inNew(page, first.server_id);
  assert.equal(enrolled(desk), 1, "a later start pairs nothing");
  await page.goto(links(first));
  await read(page);
  await button(page, "Connect").tap();
  await page.getByRole("alert").getByText("The code is used up or expired.").waitFor();
  assert.equal(enrolled(desk), 1);
  note("a code counts once");
  const launched = await phone.context.newPage();
  await launched.goto(`${APP}/`);
  await inNew(launched, first.server_id);
  await launched.goto(`${APP}/`);
  await button(launched, "Desk").waitFor();
  await launched.close();
  note("Ovis opens at the PC that was open last, once in a tab, and at the list after that");

  const second = await laptop.offer();
  await page.goto(`${APP}/#pcs`);
  await button(page, "Desk").waitFor();
  for (const [text, words] of [["not an address", "That is no address or link of a PC."], ["http://pc.example.com/?pair=123456", "That address is not encrypted"], [links(second).replace(APP, "https://app.0vis.example"), "This pairing link is not on Ovis's own address"], [`${APP}/s/${second.server_id}/#offer=xx`, "This link cannot be read."]] as const) {
    await types(page, text);
    await page.getByRole("alert").getByText(words).waitFor();
  }
  const forged = { ...second, server_public_key: first.server_public_key };
  /** The list looks whether the PCs that are known answer, but for nobody else. */
  const isDialled = (): boolean => dialled.some((url) => url.includes(second.server_id));
  await types(page, links(forged));
  await read(page);
  await button(page, "Connect").tap();
  await page.getByRole("alert").getByText("The key in this link is not that PC's.").waitFor();
  assert.deepEqual([enrolled(laptop), isDialled()], [0, false], "nothing is paired, nor is anybody asked");
  await button(page, "Cancel").tap();
  await types(page, links(second));
  await page.getByRole("heading", { name: "Connect this device to “Laptop”?" }).waitFor();
  await read(page);
  await button(page, "Connect").tap();
  await inNew(page, second.server_id);
  assert.deepEqual([enrolled(laptop), isDialled()], [1, true]);
  note("a pasted link pairs the second PC, and what is no such link, is damaged or forged pairs nothing");

  await page.goto(`${APP}/#pcs`);
  await button(page, "Laptop").waitFor();
  /** What the list says of one, beside its name. */
  const isSaid = (name: string, word: string) => page.getByRole("listitem").filter({ hasText: name }).getByRole("status").filter({ hasText: word });
  for (const name of ["Desk", "Laptop"]) await isSaid(name, "On").waitFor({ timeout: 30_000 });
  await shot(page, "pcs");
  await laptop.off();
  // a PC is asked once in a minute, whichever page of this browser asks
  await page.evaluate(() => { for (const key of Object.keys(localStorage)) if (/^ovis:first-on:|^ovis-pc-check-opened$/.test(key)) localStorage.removeItem(key); });
  await page.reload();
  await isSaid("Laptop", "Off").waitFor({ timeout: 60_000 });
  await isSaid("Desk", "On").waitFor({ timeout: 30_000 });
  await shot(page, "pcs-one-off");
  note("the list says which PC is on");
  await button(page, "Laptop").tap();
  await page.getByRole("alert").getByText("The PC does not answer.").waitFor({ timeout: 60_000 });
  await shot(page, "off");
  note("a PC that is off is told as such");
  for (const { id } of desk.devices.list(null)) desk.devices.revoke(id);
  await button(page, "Desk").tap();
  await page.getByRole("alert").getByText("That PC has removed this device.").waitFor();
  await page.reload();
  await button(page, "Laptop").waitFor();
  assert.equal(await button(page, "Desk").count(), 0, "what is left of it is gone");
  note("a PC that removed this device says so, and is not offered again");

  await page.goto(links(await desk.offer()));
  await read(page);
  const had = enrolled(desk), warns = async (name: string): Promise<void> => {
    await page.getByRole("heading", { name: "Connection blocked: the relay changed the security offer" }).waitFor();
    await page.getByRole("alert").getByText(`This device did not connect to ${name}: the relay edited the security offer on its way`).waitFor();
    assert.equal(await page.locator("[data-offer-changed]").getAttribute("data-offer-changed"), "relay");
  };
  edits = true;
  await button(page, "Connect").tap();
  await warns("Desk");
  await shot(page, "blocked");
  assert.ok(changed > 0);
  assert.equal(enrolled(desk), had, "nothing was opened");
  const tries = changed;
  // somebody signs in and out on another device meanwhile
  const other = await device();
  await other.page.goto(`${APP}/`);
  await button(other.page, "Sign in with GitHub").tap();
  await signedIn(other.page);
  assert.equal(new URL(other.page.url()).hash, "", "what the sign-in came back with has left the address");
  await shot(other.page, "signed-in");
  await other.page.reload();
  await signedIn(other.page);
  await signsOut(other.page);
  await button(other.page, "Sign in with GitHub").waitFor();
  assert.equal(changed, tries, "it is tried again by nobody but a person");
  edits = false;
  await button(page, "Try again").tap();
  await inNew(page, first.server_id);
  edits = true;
  await page.goto(`${APP}/#pcs`);
  await button(page, "Desk").tap();
  await warns("Desk");
  await button(page, "Other PCs").tap();
  await button(page, "Desk").waitFor();
  edits = false;
  edits = true;
  await page.goto(`${APP}/s/${first.server_id}/next/#/`);
  await page.waitForURL((url) => url.pathname === `/s/${first.server_id}/`, { waitUntil: "commit" });
  const before = changed;
  await warns("Desk");
  await other.page.goto(`${APP}/#code=${"a".repeat(32)}&state=${"b".repeat(22)}`);
  await other.page.getByRole("alert").getByText("The sign-in did not finish.").waitFor();
  assert.equal(await other.page.getByText("Signed in with GitHub").count() + await button(other.page, "Manage account").count(), 0, "a return that nobody began signs nobody in");
  note("somebody signs in and out, and a return that was not begun here does nothing");
  assert.equal(changed, before, "nor by the page that tells it");
  edits = false;
  await button(page, "Try again").tap();
  await inNew(page, first.server_id);
  note("a changed security offer is told on a page of its own, opens nothing, and is tried again by a person alone");

  // it had a pairing of its own with that PC before
  await other.page.goto(links(await desk.offer()));
  await read(other.page);
  await button(other.page, "Connect").tap();
  await inNew(other.page, first.server_id);
  const wants = await desk.marked("acct_mine");
  assert.equal(wants.admission, 1);
  await other.page.goto(links(wants));
  await other.page.getByText("This PC joins an Ovis account with it. Sign in first.").waitFor();
  assert.equal(await button(other.page, "Connect").count(), 0);
  await button(other.page, "Sign in with GitHub").tap();
  await other.page.getByRole("heading", { name: "Connect this device to “Desk”?" }).waitFor();
  await other.page.getByText("The PC and this device join your account: GitHub, acct_mine.").waitFor();
  assert.equal(fake.pcs("acct_mine").length, 0, "nothing goes to the account before somebody says so");
  await shot(other.page, "asks-account");
  note("a code for a PC in no account wants a sign-in first, and asks again after it");
  await read(other.page);
  await button(other.page, "Connect").tap();
  await inNew(other.page, wants.server_id);
  assert.deepEqual(fake.pcs("acct_mine").map(({ server_id }) => server_id), [wants.server_id]);
  assert.equal(desk.devices.account(), "acct_mine", "the PC itself is in the account");
  note("one press then brings the PC and this device into the account, and opens the new screens");

  const returns = await device(), known = new Set(desk.devices.list(null).map(({ id }) => id));
  await returns.page.goto(links(await desk.offer()));
  await read(returns.page);
  await button(returns.page, "Connect").tap();
  await inNew(returns.page, wants.server_id);
  for (const { id } of desk.devices.list(null)) if (!known.has(id)) desk.devices.revoke(id);
  await returns.page.getByRole("alert").getByText("That PC has removed this device.").waitFor();
  assert.equal(await button(returns.page, "Desk").count(), 0, "it is not offered to who is not signed in");
  // the stand-in of the service takes the key of a sign-in here alone, by which the PC tells it from the pairing that it ended
  const cors = { "access-control-allow-origin": APP };
  await returns.context.route(`${ACCOUNT}/v1/devices/challenge`, (route) => route.request().method() === "POST" ? route.fulfill({ headers: cors, json: { challenge_id: "12".repeat(16), challenge: "register-this-sign-in" } }) : route.fallback());
  await returns.context.route(`${ACCOUNT}/v1/devices`, async (route) => {
    const request = route.request();
    if (request.method() !== "POST") return route.fallback();
    const { key } = request.postDataJSON() as { key: string }, token = (await request.headerValue("authorization"))!.replace(/^Bearer /, "");
    await route.fulfill({ headers: cors, json: { key, no: fake.registerSessionKey(token, key, "Phone") } });
  });
  // the PC tells its account that it is there, as it does every five minutes. That it asks for a key that it does not know brings nothing just now
  const { accountMailbox } = desk.app.context.services, readsFor = accountMailbox.pullForRefusedSignIn.bind(accountMailbox);
  await accountMailbox.pull();
  accountMailbox.pullForRefusedSignIn = async () => {};
  await button(returns.page, "Sign in with GitHub").tap();
  await returns.page.getByText("That PC cannot confirm your sign-in yet. This page tries again by itself.").waitFor();
  accountMailbox.pullForRefusedSignIn = readsFor;
  await accountMailbox.pull();
  await inNew(returns.page, wants.server_id);
  await returns.context.close();
  note("a device that a PC has removed comes in again once it signs in to its account, by itself as soon as the PC has read of that, and not before");

  for (const [at, leads] of [["/#pcs", "/manifest.webmanifest"], [`/s/${wants.server_id}/next/#/`, `/s/${wants.server_id}/manifest.webmanifest`]] as const) {
    const named = await other.context.newPage();
    await named.goto(APP + at);
    assert.deepEqual(await named.locator("link[rel=manifest]").evaluateAll((all) => all.map((one) => new URL((one as HTMLLinkElement).href).pathname)), [leads]);
    await named.close();
  }
  note("an icon is made for the PC whose page is open, and on the first page for none");

  const shut = await device();
  await shut.context.route(`${ACCOUNT}/v1/devices/challenge`, (route) => route.fulfill({ status: 503, headers: { "access-control-allow-origin": APP }, body: "{}" }));
  await shut.page.goto(`${APP}/`);
  await button(shut.page, "Sign in with GitHub").tap();
  await shut.page.getByText("Your account has PCs, but this device cannot open them yet.").waitFor();
  assert.equal(await shut.page.getByText("No PC is in this account yet.").count(), 0);
  await signsOut(shut.page);
  await button(shut.page, "Sign in with GitHub").waitFor();
  await shut.context.route(`${ACCOUNT}/**`, (route) => route.abort());
  await button(shut.page, "Sign in with GitHub").tap();
  await shut.page.getByRole("alert").getByText("The account service cannot be reached just now.").waitFor();
  assert.ok(shut.page.url().startsWith(APP), "nobody is led to a page that is not there");
  note("PCs that this device cannot open, and a service that is away, are told as such");

  const leaves = await device();
  await leaves.page.goto(`${APP}/`);
  await button(leaves.page, "Sign in with GitHub").tap();
  await signedIn(leaves.page);
  await leaves.context.route(`${ACCOUNT}/**`, (route) => route.abort());
  await signsOut(leaves.page);
  await button(leaves.page, "Sign in with GitHub").waitFor();
  assert.equal(await leaves.page.getByRole("alert").count(), 0, "whoever is out is told of no failure");
  await leaves.page.reload();
  await button(leaves.page, "Sign in with GitHub").waitFor();
  assert.equal(await button(leaves.page, "Manage account").count(), 0, "it is not signed in again");
  note("somebody signs out here also while the service is away");

  const app = await device();
  await app.context.addInitScript(() => { Object.assign(window, { Capacitor: { isNativePlatform: () => true, getPlatform: () => "ios", PluginHeaders: [{ name: "OvisAuth", methods: [{ name: "authenticate" }] }], nativePromise: async (plugin: string) => { if (plugin === "OvisAuth") { (window as { asked?: number }).asked = 1; throw Object.assign(new Error("The sign-in was cancelled"), { code: "cancelled" }); } return {}; } } }); });
  await app.page.goto(`${APP}/`);
  await button(app.page, "Sign in with GitHub").tap();
  await app.page.waitForFunction(() => (window as { asked?: number }).asked === 1);
  await button(app.page, "Sign in with GitHub").waitFor();
  assert.equal(await app.page.getByRole("alert").count(), 0, "whoever calls it off themselves is told of no failure");
  note("a sign-in that somebody calls off in the app is no failure");

  const handset = await device(), overSsh = (of: Page) => of.getByRole("dialog").getByRole("button", { name: "Add a PC over SSH", exact: true });
  await handset.context.addInitScript(() => {
    const targets: unknown[] = [];
    Object.assign(window, { targets, Capacitor: {
      isNativePlatform: () => true, getPlatform: () => "android", PluginHeaders: [{ name: "OvisSsh", methods: [{ name: "add" }] }, { name: "HerdrShell", methods: [{ name: "open" }, { name: "openSshSetup" }] }],
      nativePromise: async (_plugin: string, method: string, given?: { target?: string }) => { if (method === "openSshSetup") targets.push(given?.target); return {}; },
    } });
  });
  await handset.page.goto(`${APP}/`);
  await opensField(handset.page);
  await stands(overSsh(handset.page));
  await overSsh(handset.page).tap();
  await overSsh(handset.page).waitFor({ state: "hidden" });
  await types(handset.page, "me@box.local:2222");
  await handset.page.waitForFunction(() => (window as { targets?: unknown[] }).targets?.length === 2);
  assert.deepEqual(await handset.page.evaluate(() => (window as { targets?: unknown[] }).targets), ["", "me@box.local:2222"]);
  await opensField(leaves.page);
  assert.equal(await overSsh(leaves.page).count(), 0, "a browser has no SSH");
  note("a PC over SSH is added in the app's own screen, by a button or by a login that is typed, and never in a browser");

  // the relay goes away, and the account's service does not
  const listed = fake.pcs("acct_mine")[0]!, fiveAgo = new Date(Date.now() - 300_000).toISOString();
  listed.last_seen_at = fiveAgo;
  await relay.stop();
  await desk.app.context.services.accountMailbox.pull();
  assert.ok(Date.parse(listed.last_seen_at) > Date.parse(fiveAgo), "a PC without its relay is no longer heard of by its account");
  await other.page.goto(`${APP}/s/${wants.server_id}/next/#/`);
  await other.page.reload();
  const says = other.page.getByText("Relay not reached. Check your network.").first();
  await says.waitFor();
  relay = startBunRelay({ port: 0, limits: { perAddressPerMinute: 10_000, globalPerMinute: 10_000 } });
  const isBack = Date.now() + 45_000;
  while (desk.app.context.services.relay.status().phase !== "online") { assert.ok(Date.now() < isBack, "the PC did not come back to its relay"); await Bun.sleep(100); }
  await button(other.page, "Check again").first().tap();
  // nothing else is wrong with it now, and the PC has somebody there
  await other.page.waitForFunction(() => !/Relay not reached|No answer\. Is the PC awake|Connecting…/.test(document.body.innerText));
  await inNew(other.page, wants.server_id);
  assert.ok(desk.app.context.services.relay.status().sessions > 0, "the PC has no page of this device");
  assert.equal(desk.devices.account(), "acct_mine");
  note("a PC whose relay is gone is still heard of by its account, a page says that the relay is not reached, and one press brings the PC once it is back");

  const waits = await other.context.newPage();
  await waits.route(`${ACCOUNT}/v1/providers`, () => { /* it never answers */ });
  await waits.goto(`${APP}/#pcs`);
  await button(waits, "Desk").waitFor();
  await waits.goto(links(await desk.offer()));
  await button(waits, "Connect").waitFor();
  await waits.close();
  note("a service that does not answer keeps nobody from the PCs that are known, nor from a usual code");
  await inNew(other.page, wants.server_id);
  await other.page.getByRole("button", { name: /^PCs: / }).tap();
  const adds = other.page.getByText("Add a PC", { exact: true });
  await adds.waitFor();
  // what comes up from below chooses nothing under a finger until it has stood for half a second (apps/web/client/sheet.tsx), which it counts from its second picture
  await adds.evaluate(() => new Promise<void>((done) => { requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 650))); }));
  await adds.tap();
  await other.page.waitForURL(`${APP}/#pcs`);
  await button(other.page, "Desk").waitFor();
  note("another PC is connected on the first page, also from the list of the new screens");
  await page.goto(`${APP}/#pcs`);
  await types(page, "https://pc.example.com/?pair=123456");
  await page.getByRole("heading", { name: "Connect this device to “pc.example.com”?" }).waitFor();
  assert.ok(page.url().startsWith(APP), "nothing is opened before somebody says so");
  await button(page, "Cancel").tap();
  note("an address that brings a code asks first too");

  // a PC of its own: each gives only so many codes in a while
  const attic = await startPc("Attic"), keeps = await device();
  running.push(attic);
  let asks = 0;
  await keeps.context.exposeFunction("asksToKeep", () => { asks += 1; });
  await keeps.context.addInitScript(() => { if (!isSecureContext) return; StorageManager.prototype.persisted = async () => false; StorageManager.prototype.persist = async () => { await (window as unknown as { asksToKeep: () => Promise<void> }).asksToKeep(); return true; }; });
  const isMarked = async (): Promise<boolean> => (await keeps.context.cookies(APP)).some(({ name }) => name === "ovis-kept"), comesTo = async (what: string, holds: () => Promise<boolean>): Promise<void> => {
    const end = Date.now() + 20_000;
    while (!await holds()) { assert.ok(Date.now() < end, what); await Bun.sleep(25); }
  };
  const cleared = keeps.page.getByText("This browser no longer has your Ovis sign-in or pairings"), stays = "Add to Home Screen to stay paired: Safari may clear this page's storage after a week without a visit.";
  const pairs = async (): Promise<string> => {
    const offer = await attic.offer();
    await keeps.page.goto(links(offer));
    await read(keeps.page);
    assert.equal(await keeps.page.getByText(stays).count(), 0, "that is for Safari alone");
    await button(keeps.page, "Connect").tap();
    await inNew(keeps.page, offer.server_id);
    await comesTo("the browser holds no mark of what was saved", isMarked);
    return offer.server_id;
  };
  await keeps.page.goto(`${APP}/`);
  await button(keeps.page, "Sign in with GitHub").waitFor();
  assert.deepEqual([asks, await isMarked(), await cleared.count()], [0, false, 0], "nothing is saved yet");
  await pairs();
  await comesTo("the browser was not asked to keep the pairing", async () => asks > 0);
  note("the browser is asked to keep what this device saved, as soon as there is something");
  // as a browser does that is short of room, or Safari after a week
  await keeps.page.goto("about:blank");
  const stuck = await device();
  await stuck.context.addInitScript(() => { const open = indexedDB.open.bind(indexedDB); indexedDB.open = (name, version) => name.includes("relay") ? {} as IDBOpenDBRequest : open(name, version); });
  await stuck.page.goto(links(await attic.offer()));
  await button(stuck.page, "Connect").waitFor();
  const clears = await keeps.context.newCDPSession(keeps.page);
  await clears.send("Storage.clearDataForOrigin", { origin: APP, storageTypes: "indexeddb,local_storage" });
  await keeps.page.goto(`${APP}/`);
  await cleared.waitFor();
  await shot(keeps.page, "cleared");
  const askedOnce = asks;
  await button(keeps.page, "Sign in with GitHub").tap();
  await signedIn(keeps.page);
  await comesTo("the browser was not asked to keep the sign-in", async () => asks > askedOnce);
  await signsOut(keeps.page);
  await button(keeps.page, "Sign in with GitHub").waitFor();
  assert.equal(await cleared.count(), 0, "they signed out themselves");
  await comesTo("the mark outlives a sign-out", async () => !await isMarked());
  const paired = attic.devices.list(null).map(({ id }) => id);
  await pairs();
  for (const { id } of attic.devices.list(null)) if (!paired.includes(id)) attic.devices.revoke(id);
  await comesTo("the mark outlives a pairing that the PC ended", async () => !await isMarked());
  await keeps.page.goto(`${APP}/`);
  await button(keeps.page, "Sign in with GitHub").waitFor();
  assert.equal(await cleared.count(), 0, "the PC took it away and no browser");
  note("a browser that cleared it by itself is told as that, and nobody who took it away themselves");

  for (const [standalone, count] of [[false, 1], [true, 0]] as const) {
    const iphone = await device({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1" });
    await iphone.context.addInitScript((is) => { Object.defineProperty(Navigator.prototype, "standalone", { get: () => is }); }, standalone);
    await iphone.page.goto(links(await attic.offer()));
    await button(iphone.page, "Connect").waitFor();
    assert.equal(await iphone.page.getByText(stays, { exact: true }).count(), count);
    if (count) await shot(iphone.page, "stays-paired");
    // iOS gives a new app on the Home Screen the cookies of Safari, and nothing else of what was saved there
    await iphone.context.addCookies([{ name: "ovis-kept", value: "1", url: APP, secure: true }]);
    await iphone.page.goto(`${APP}/`);
    await button(iphone.page, "Sign in with GitHub").waitFor();
    assert.equal(await iphone.page.getByText("This browser no longer has your Ovis sign-in or pairings").count(), count, "nothing was cleared in an app that is new");
  }
  note("in a tab of Safari on an iPhone the question to pair says how the pairing stays, and not in the app on the Home Screen, which is not told of a clearing either");

  const later = await startPc("Later", { serverVersion: "99.0.0", minSupportedClient: "99.0.0" });
  for (const bundled of [false, true]) {
    const { context: own, page: at } = await device(), offer = await later.offer(), inPage = `/s/${offer.server_id}/next/`;
    if (bundled) await own.addInitScript(() => { (window as { __ovisAppShell?: unknown }).__ovisAppShell = { bundled: true, platform: "android" }; });
    let loads = 0;
    const anew = Promise.withResolvers<void>();
    at.on("request", (request) => { if (request.isNavigationRequest() && new URL(request.url()).pathname === inPage && (loads += 1) === 2) anew.resolve(); });
    await at.goto(links(offer));
    await read(at);
    await button(at, "Connect").tap();
    if (bundled) {
      const says = at.getByRole("alert").getByText("Update the app.");
      await says.waitFor();
      assert.equal(loads, 0, "the first page says it before it leads on");
      await at.goto(`${APP}${inPage}#/`);
      await at.waitForURL((url) => url.pathname === `/s/${offer.server_id}/`);
      await says.waitFor();
      assert.equal(await at.getByRole("link", { name: "Open the store" }).getAttribute("href"), "https://play.google.com/store/apps/details?id=sh.ovis.app");
      await shot(at, "app-old");
    } else {
      await until(anew.promise, "the page of now");
      await inNew(at, offer.server_id);
      await at.getByText("Connecting…").waitFor({ state: "hidden" });
      assert.ok(await at.getByRole("alert").count() === 0);
    }
    assert.equal(loads, bundled ? 1 : 2, "a page is loaded anew once, and an app's leads back to those words once");
    await own.close();
  }
  await later.app.stop();
  note("a page of app.ovis.sh older than a PC goes for the page of now once, and an app that the PC takes no more is told to be updated");

  {
    const kept = await device({ viewport: { width: 1300, height: 900 }, isMobile: false, hasTouch: false }), offer = await desk.offer();
    site = old;
    await kept.page.goto(links(offer));
    await button(kept.page, "Pair").click();
    await kept.page.locator(".app").waitFor();
    const before = enrolled(desk);
    site = now;
    await kept.page.goto(`${APP}/#pcs`);
    await button(kept.page, "Desk").click();
    await inNew(kept.page, offer.server_id);
    assert.equal(enrolled(desk), before, "nothing was paired anew");
    note("what the release paired opens in the new screens");
    const back = await device({ viewport: { width: 1300, height: 900 }, isMobile: false, hasTouch: false }), fresh = await desk.offer();
    await back.page.goto(links(fresh));
    await read(back.page);
    await button(back.page, "Connect").click();
    await inNew(back.page, fresh.server_id);
    await back.page.goto(`${APP}/#pcs`);
    await button(back.page, "Sign in").click();
    await button(back.page, "Sign in with GitHub").click();
    await signedIn(back.page);
    const paired = enrolled(desk);
    site = old;
    await back.page.goto(`${APP}/s/${fresh.server_id}/`);
    await back.page.locator(".app").waitFor();
    assert.equal(enrolled(desk), paired);
    assert.equal(await back.page.evaluate(async () => new Promise((done) => { const opening = indexedDB.open("ovis-account"); opening.onsuccess = () => { const got = opening.result.transaction("account").objectStore("account").get("session"); got.onsuccess = () => done((got.result as { account?: string } | undefined)?.account); }; })), "acct_mine");
    note("what is paired and signed in here stays so in the release");
    site = now;
    const aged = await device({ viewport: { width: 1300, height: 900 }, isMobile: false, hasTouch: false });
    await aged.page.goto(links(await desk.offer()));
    await read(aged.page);
    await button(aged.page, "Connect").click();
    await inNew(aged.page, fresh.server_id);
    const rows = enrolled(desk);
    desk.growsOld();
    await aged.page.goto(`${APP}/#pcs`);
    await button(aged.page, "Desk").click();
    await aged.page.getByRole("alert").getByText("Ovis on that PC is too old for these screens.").waitFor();
    note("a PC with an Ovis from before the new screens is told as such by a build that has nothing else for it");
    carries = true;
    await aged.page.reload();
    await button(aged.page, "Desk").click();
    await aged.page.waitForURL((url) => url.pathname === `/s/${fresh.server_id}/before/`);
    await aged.page.locator(".app").waitFor();
    assert.equal(enrolled(desk), rows, "it opens with the key that this device has");
    await aged.page.goto(`${APP}/s/${fresh.server_id}/next/#/`);
    await aged.page.waitForURL((url) => url.pathname === `/s/${fresh.server_id}/before/`);
    await aged.page.locator(".app").waitFor();
    note("and by one that carries the client of 0.5.19 it is opened in that, also from the address of the new screens");
  }

  const barn = await startPc("Barn"), shed = await startPc("Shed"), forgets = await device(), ids: string[] = [];
  running.push(barn, shed);
  for (const pc of [barn, shed]) {
    const offer = await pc.offer();
    await forgets.page.goto(links(offer));
    await read(forgets.page);
    await button(forgets.page, "Connect").tap();
    await inNew(forgets.page, offer.server_id);
    ids.push(offer.server_id);
  }
  await forgets.page.goto(`${APP}/#pcs`);
  // it goes also where that PC is gone for good
  await barn.off();
  const goes = forgets.page.getByRole("alertdialog", { name: "Forget Barn?" });
  await forgetting(forgets.page, "Barn");
  await goes.getByText("the PC keeps listing this device until it is removed there").waitFor();
  await goes.evaluate(() => new Promise<void>((done) => { requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 650))); }));
  await shot(forgets.page, "forget");
  await goes.getByRole("button", { name: "Cancel" }).tap();
  await goes.waitFor({ state: "hidden" });
  await shot(forgets.page, "forget-list");
  await button(forgets.page, "Barn").waitFor();
  await forgetting(forgets.page, "Barn");
  await goes.waitFor();
  await goes.evaluate(() => new Promise<void>((done) => { requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 650))); }));
  await goes.getByRole("button", { name: "Forget" }).tap();
  // what lies under the question has no name for anybody as long as that stands
  await goes.waitFor({ state: "hidden" });
  await button(forgets.page, "Actions for Shed").waitFor();
  assert.equal(await forgets.page.getByText("Barn", { exact: true }).count(), 0, "it stands there still");
  await forgets.page.reload();
  await button(forgets.page, "Actions for Shed").waitFor();
  assert.equal(await button(forgets.page, "Barn").count(), 0, "it came back");
  assert.equal(enrolled(barn), 1, "the PC lists this device until it is removed there");
  await button(forgets.page, "Shed").tap();
  await inNew(forgets.page, ids[1]!);
  note("a PC is forgotten by a second answer, also one that is off, and the others stay");

  // the other one that is called so is told from it by the beginning of its id, and each leads to itself
  const long = "The cloud machine that builds the shop at night", alike = [await startPc(long), await startPc(long)], both: string[] = [];
  running.push(...alike);
  for (const pc of alike) {
    const offer = await pc.offer();
    await forgets.page.goto(links(offer));
    await read(forgets.page);
    await button(forgets.page, "Connect").tap();
    await inNew(forgets.page, offer.server_id);
    both.push(offer.server_id);
  }
  // four signs of it, or as many as it takes
  const signs = [4, 5, 6, 7, 8, 9, 10, 11, 12].find((many) => new Set(both.map((id) => id.slice(0, many))).size === 2)!, told = both.map((id) => `${long} · ${id.slice(0, signs)}`);
  await forgets.page.goto(`${APP}/#pcs`);
  for (const name of told) await button(forgets.page, `Actions for ${name}`).waitFor();
  assert.equal(await button(forgets.page, long).count(), 0, "one of them stands there as if it were the only one");
  // a phone has no room for such a name, and what tells the two apart is seen all the same: within its button, and not under what it says at its end
  for (const id of both) {
    const tail = forgets.page.getByText(`· ${id.slice(0, signs)}`), seen = await tail.evaluate((tail) => { const { left, right } = tail.getBoundingClientRect(), row = tail.closest("li")!, says = row.querySelector("[role=status]")!.getBoundingClientRect(), button = tail.closest("button")!.getBoundingClientRect(); return { left, right, from: button.left, to: Math.min(button.right, says.width > 0 ? says.left : button.right), cut: tail.scrollWidth > tail.clientWidth }; });
    assert.ok(seen.left > seen.from && seen.right <= seen.to && !seen.cut, `what tells it apart is not in sight: ${JSON.stringify(seen)}`);
  }
  await shot(forgets.page, "twins");
  await forgetting(forgets.page, told[0]!);
  const which = forgets.page.getByRole("alertdialog", { name: `Forget ${told[0]!}?` });
  await which.waitFor();
  await which.evaluate(() => new Promise<void>((done) => { requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 650))); }));
  await which.getByRole("button", { name: "Cancel" }).tap();
  await which.waitFor({ state: "hidden" });
  await button(forgets.page, told[1]!).tap();
  await inNew(forgets.page, both[1]!);
  note("two PCs of one name are told apart on the first page");

  // no PC is on, and none is needed for it
  const last = await device();
  await last.page.goto(`${APP}/`);
  await button(last.page, "Sign in with GitHub").waitFor();
  // small, or on its side: a tap of Playwright scrolls even what no finger can, so it is a finger that brings each into sight
  const size = last.page.viewportSize()!, finger = await last.context.newCDPSession(last.page);
  const reaches = async (what: string, width: number, height: number): Promise<void> => {
    await last.page.setViewportSize({ width, height });
    const isSeen = (): Promise<boolean> => button(last.page, what).evaluate((one) => { const { top, bottom } = one.getBoundingClientRect(); return top >= 0 && bottom <= innerHeight; });
    await button(last.page, what).waitFor();
    assert.equal(await isSeen(), false, `${what} is in sight without a swipe at ${width} x ${height}, which shows nothing`);
    // down near the lower edge, up along the window, off again: until it is in sight, or for longer than either page is
    for (let swipes = 0; swipes < 12 && !await isSeen(); swipes += 1) {
      const x = width - 12, touch = (type: "touchStart" | "touchMove" | "touchEnd", y?: number) => finger.send("Input.dispatchTouchEvent", { type, touchPoints: y === undefined ? [] : [{ x, y }] });
      await touch("touchStart", height - 40);
      for (let y = height - 60; y > 60; y -= 20) await touch("touchMove", y);
      await touch("touchEnd");
      await last.page.evaluate(() => new Promise<void>((done) => { requestAnimationFrame(() => requestAnimationFrame(() => done())); }));
    }
    assert.equal(await isSeen(), true, `no finger brings ${what} into sight at ${width} x ${height}`);
    // it runs on for a while after the finger, and a tap would only stop it
    await last.page.evaluate(() => new Promise<void>((done) => {
      const page = document.querySelector("main")!;
      let at = page.scrollTop, still = 0;
      const looks = (): void => { still = page.scrollTop === at ? still + 1 : 0; at = page.scrollTop; if (still > 12) done(); else requestAnimationFrame(looks); };
      looks();
    }));
  };
  await reaches("Address · Link", 667, 375);
  await button(last.page, "Sign in with GitHub").tap();
  await signedIn(last.page);
  await opensField(last.page);
  // a keyboard lies over the page and tells of it by the visual viewport alone (Safari), or makes the page itself lower (the apps)
  await last.page.setViewportSize({ width: 375, height: 667 });
  const line = field(last.page), opens = last.page.getByRole("dialog").getByRole("button", { name: "Connect", exact: true }), keys = (up: boolean): Promise<void> => last.page.evaluate((up) => {
    Object.defineProperty(visualViewport, "height", { configurable: true, get: () => innerHeight - (up ? 234 : 0) });
    visualViewport!.dispatchEvent(new Event("resize"));
  }, up);
  const ends = async (): Promise<number[]> => Promise.all([line, opens].map((one) => one.evaluate((of) => of.getBoundingClientRect().bottom)));
  await line.focus();
  assert.ok((await ends()).every((end) => end > 433), "the keyboard would hide nothing, which shows nothing");
  await keys(true);
  assert.ok((await ends()).every((end) => end <= 433 && end > 60), "the field for an address is behind the keyboard");
  const seen = (all: Partial<Record<"scale" | "width" | "height", number>>): Promise<void> => last.page.evaluate((all) => {
    for (const [key, is] of Object.entries(all)) Object.defineProperty(visualViewport, key, { configurable: true, get: () => is });
    visualViewport!.dispatchEvent(new Event("resize"));
  }, all);
  // Safari's own zoom of the page is told as a scale too, and leaves what is seen as wide as the page
  await seen({ scale: 1.15 });
  assert.ok((await ends()).every((end) => end <= 433 && end > 60), "the field for an address is behind the keyboard where Safari zooms the page");
  // somebody looks closer, and the keyboard goes meanwhile
  await seen({ scale: 2, width: 187.5, height: 333.5 });
  assert.equal(await last.page.locator("#root").evaluate((root) => root.clientHeight), 667, "to look closer is taken for a keyboard");
  await last.page.evaluate(() => { for (const key of ["scale", "width"]) Reflect.deleteProperty(visualViewport!, key); });
  await keys(true);
  await keys(false);
  assert.equal(await last.page.locator("#root").evaluate((root) => root.clientHeight), 667, "the page stays low once the keyboard is gone");
  // the apps make the page itself lower
  await last.page.setViewportSize({ width: 375, height: 300 });
  await last.page.evaluate(() => { visualViewport!.dispatchEvent(new Event("resize")); });
  assert.ok((await ends()).every((end) => end <= 300 && end > 60), `the field for an address is behind the keyboard that makes the page lower: ${(await ends()).join()}`);
  await last.page.setViewportSize({ width: 375, height: 667 });
  await last.page.getByRole("dialog").getByRole("button", { name: "Close" }).tap();
  await line.waitFor({ state: "hidden" });
  await button(last.page, "Manage account").tap();
  await reaches("Delete account", 667, 375);
  await last.page.setViewportSize(size);
  note("a small screen is swiped to the end of the first page and of the account");
  await button(last.page, "Delete account").tap();
  const sure = last.page.getByRole("alertdialog", { name: "Delete account for good?" });
  await sure.getByText("It cannot be undone.").waitFor();
  // what stands here longer than a finger is quick
  const stood = (of: ReturnType<Page["getByRole"]>): Promise<void> => of.evaluate(() => new Promise<void>((done) => { requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 650))); }));
  await stood(sure);
  await shot(last.page, "delete");
  await sure.getByRole("button", { name: "Cancel" }).tap();
  await sure.waitFor({ state: "hidden" });
  await shot(last.page, "manage");
  assert.ok(fake.pcs("acct_mine").length > 0, "nothing is deleted by the first press");
  await button(last.page, "Back").tap();
  note("the account is looked after on the first page too, and nothing is deleted without a second answer");
  await button(last.page, "Manage account").tap();
  // one that is another account's is refused as that, with the way out of it
  fake.signInAs("google", "acct_by_google");
  const theirs = await device();
  await theirs.page.goto(`${APP}/`);
  await button(theirs.page, "Sign in with Google").tap();
  await signedIn(theirs.page);
  await button(last.page, "Add Google").tap();
  await last.page.getByRole("alert").getByText("That sign-in is linked to another Ovis account.").waitFor();
  await last.page.getByRole("link", { name: "See how" }).waitFor();
  // and is nothing to somebody who signs in here while the browser is away
  await button(last.page, "Add Google").waitFor();
  const back = Promise.withResolvers<void>();
  let left = 0;
  await last.context.route(`${ACCOUNT}/v1/signin/google**`, async (route) => { left += 1; await back.promise; await route.fallback(); });
  await button(last.page, "Add Google").tap();
  await until(new Promise<void>((there) => { const looks = setInterval(() => { if (left > 0) { clearInterval(looks); there(); } }, 25); }), "the way to the provider");
  const beside = await last.context.newPage();
  await beside.goto(`${APP}/`);
  await signsOut(beside);
  fake.signInAs("github", "acct_beside");
  await button(beside, "Sign in with GitHub").tap();
  await signedIn(beside);
  back.resolve();
  await last.page.waitForURL(`${APP}/`);
  await last.page.getByText("Account ID: acct_beside").waitFor();
  assert.equal(await last.page.getByText("linked to another Ovis account").count() + await last.page.getByRole("alert").count(), 0, "it is told to somebody else");
  await signsOut(beside);
  fake.signInAs("github", "acct_mine");
  await button(beside, "Sign in with GitHub").tap();
  await button(beside, "Manage account").waitFor();
  await beside.close();
  await last.page.reload();
  await button(last.page, "Manage account").tap();
  fake.signInAs("google", "acct_new_by_google");
  await button(last.page, "Add Google").tap();
  // the provider sends the browser back, to the account, and this device is signed in by that way from then on
  await button(last.page, "Remove GitHub").waitFor();
  assert.equal(await button(last.page, "Remove Google").count(), 0, "the way of this very sign-in stays");
  assert.equal(new URL(last.page.url()).hash, "", "the sign-in's return has left the address");
  await shot(last.page, "ways");
  await button(last.page, "Remove GitHub").tap();
  const without = last.page.getByRole("alertdialog", { name: "Remove GitHub from your account?" });
  await without.waitFor();
  await stood(without);
  await without.getByRole("button", { name: "Remove" }).tap();
  await button(last.page, "Add GitHub").waitFor();
  note("another way to sign in is added at the provider's own page, and removed by a second answer");
  await button(last.page, "Delete account").tap();
  await sure.waitFor();
  await stood(sure);
  await sure.getByRole("button", { name: "Delete account" }).tap();
  await last.page.getByText("Your account was deleted.").waitFor();
  await button(last.page, "Sign in with GitHub").waitFor();
  assert.deepEqual(fake.pcs("acct_mine"), [], "the service has it still");
  await last.page.reload();
  await button(last.page, "Sign in with GitHub").waitFor();
  assert.equal(await button(last.page, "Manage account").count(), 0, "this device is still signed in to it");
  assert.equal(await last.page.getByText("This browser no longer has your Ovis sign-in or pairings").count(), 0, "no browser cleared it");
  note("the account is deleted at its service and forgotten here");

  if (process.env["SHOTS"]) {
    // for whoever looks at them, in their language, on a phone and on a PC
    const shown = await device({ locale: "ko-KR" }), looks = async (name: string): Promise<void> => {
      await shown.page.locator("h1").waitFor();
      await shot(shown.page, `first-phone-${name}`);
      await shown.page.setViewportSize({ width: 1300, height: 900 });
      await shot(shown.page, `first-desk-${name}`);
      await shown.page.setViewportSize({ width: 390, height: 844 });
    };
    await shown.page.goto(`${APP}/`);
    await looks("out");
    await shown.page.goto(links(await laptop.offer().catch(() => first)));
    await looks("asks");
  }

  const secrets = [first, second, wants].map(({ code }) => code!);
  for (const line of [...sent, ...logged]) assert.ok(!secrets.some((code) => line.includes(code)) && !/offer=|[?&]code=/.test(line), `something secret went out: ${line.slice(0, 80)}`);
  assert.deepEqual(faults, []);
  note("no code, link or sign-in was asked of the host or written into the log");
} catch (error) {
  // where it stood, without what stands behind the address
  for (const context of browser.contexts()) for (const page of context.pages()) console.log(`AT ${new URL(page.url()).pathname} ${JSON.stringify(await page.locator("body").innerText({ timeout: 2_000 }).catch(() => "?"))}`);
  console.log("SAID", logged.slice(-12).map((line) => line.slice(0, 200)), "FAULTS", faults);
  throw error;
} finally {
  await browser.close();
  for (const pc of running) await pc.app.stop();
  await relay.stop();
  await now.stop(true);
  await old.stop(true);
  rmSync(root, { recursive: true, force: true });
}
process.exit(0);
