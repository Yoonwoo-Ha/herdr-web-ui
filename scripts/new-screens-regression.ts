/**
 * The way from today's screens to the new ones (next/client) and back, on a PC that opens the new ones first
 * (next/protocol/first.ts) and on one that does not: where `/` and today's links lead, the choice a device keeps, the
 * settings, its alerts, a start without the PC, and letting a device in.
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { ensureBuiltClient } from "./built-client.ts";
import { withLiveBrowser, type LiveBrowserSession } from "./live-browser-harness.ts";

/** Both clients, as `bun run build` leaves them: the lane has built only today's. */
async function bothClients(): Promise<string> {
  const today = await ensureBuiltClient("new-screens-regression");
  if (existsSync(join(today, "next", "index.html"))) return today;
  const dist = join(mkdtempSync(join(tmpdir(), "ovis-both-clients-")), "dist");
  process.on("exit", () => rmSync(join(dist, ".."), { recursive: true, force: true }));
  mkdirSync(dist);
  for (const file of readdirSync(today)) if (file !== "next") symlinkSync(join(today, file), join(dist, file));
  const built = Bun.spawnSync([process.execPath, "--bun", "node_modules/vite/bin/vite.js", "build", "next/client", "--config", "next/bridge/vite.config.ts", "--outDir", join(dist, "next"), "--emptyOutDir", "--bypass-lock"], { cwd: join(import.meta.dir, ".."), stdout: "inherit", stderr: "inherit" });
  assert.equal(built.exitCode, 0, "the new client did not build");
  return dist;
}
const client = await bothClients();

/** Today's sheets slide in for a third of a second. On a busy machine they stand still for their first pictures, which Playwright takes for rest: its press then goes to where the button was. */
const AT_REST = { reducedMotion: "reduce" } as const;
/** `knows`: this phone has seen today's screens before. `serviceWorkers`: a page has its worker, too. */
const phone = (session: LiveBrowserSession, knows: boolean, walk: (page: Page) => Promise<void>, serviceWorkers: "allow" | "block" = "block"): Promise<void> =>
  session.openPage({ contextOptions: { ...AT_REST, serviceWorkers }, url: undefined, phone: true, timeoutMs: 15_000, checkErrors: true, language: "en", ...knows ? { settings: {}, preserveSettings: true, storage: { "ovis:last-viewed-pane": "[]" } } : {} }, ({ page }) => walk(page));
const at = (page: Page, path: string): Promise<void> => page.waitForURL((url) => url.pathname + url.search === path);
// the way to today's settings: the new ones, then "Other settings"
const todays = async (page: Page, origin: string): Promise<void> => {
  // a phone that has looked at a pane begins there and not at the list, whose foot leads here
  await page.goto(`${origin}/next/settings`);
  await page.getByRole("link", { name: "Other settings" }).tap();
};
/** The new screens are drawn: the list, or the pane that this phone looked at last. */
const isNew = async (page: Page): Promise<void> => {
  await page.waitForURL(({ pathname }) => pathname === "/next/" || pathname.startsWith("/next/pane/"));
  await page.getByRole("link", { name: "Settings", exact: true }).or(page.locator("a.back")).first().waitFor();
};
/** Today's app is there, and at this pane, which it has also written down for the next time. */
async function today(page: Page, pane: string): Promise<void> {
  await page.locator(".conn-live").waitFor();
  await page.waitForURL((url) => url.pathname === "/" && url.searchParams.get("pane") === pane);
  await page.waitForFunction((pane) => { try { return localStorage.getItem("ovis:last-viewed-pane")?.includes(JSON.stringify(pane)); } catch { return true; } }, pane);
}

await withLiveBrowser({ tempPrefix: "ovis-new-screens-", ensureClient: () => Promise.resolve(client) }, async (session) => {
  const { origin, root } = session;
  const { root_pane: { pane_id: pane }, workspace: { workspace_id: workspace } } = await session.createWorkspace({ cwd: root, label: "ovis-test-new-screens" });
  const name = encodeURIComponent(pane), old = `/?machine=local&ws=${workspace}-ovis-test-new-screens&pane=${name}`;

  process.env["OVIS_NEW_FIRST"] = "0";
  await phone(session, true, async (page) => {
    await page.goto(`${origin}${old}&view=terminal`);
    await today(page, pane);
    await page.locator("#drawer-toggle").tap();
    await page.locator(".sidebar-footer-settings").waitFor();
    assert.equal(await page.getByRole("button", { name: "Open the new screens" }).count(), 0, "off: today's screens offer no other ones");
    await page.goto(`${origin}/next/settings`);
    await page.getByRole("button", { name: "Close settings" }).tap();
    await page.getByRole("link", { name: "Settings", exact: true }).waitFor();
    assert.equal(await page.getByText("New screens.").count(), 0, "off: the new screens say nothing of today's");
  });

  // Exercise the same default as an installation, including when the lane asked for the earlier screens.
  delete process.env["OVIS_NEW_FIRST"];
  await phone(session, true, async (page) => {
    const sockets: string[] = [];
    page.on("websocket", (socket) => sockets.push(new URL(socket.url()).pathname));
    await page.goto(`${origin}/`);
    await at(page, "/next/");
    await page.getByText("New screens.").waitFor();
    await session.shot(page, "new-screens-list.png");
    assert.deepEqual([...new Set(sockets)], ["/v1/events"], "today's app does not start on the way");
    assert.equal(await page.evaluate(() => sessionStorage.getItem("ovis:client")), "next");
    // it stood there long enough to be read
    await page.waitForFunction(() => localStorage.getItem("ovis:next-told") === "1");
    for (const [link, screen] of [/* it has no agent to chat with */ [`${old}&view=chat`, `/next/pane/${name}/terminal`], [`${old}&view=terminal`, `/next/pane/${name}/terminal`], [`/?pane=${name}`, `/next/pane/${name}/terminal`], /* the pane looked at last */ ["/?sidebar=shown", `/next/pane/${name}/terminal`], [`${old}&file=notes%2Fa.md`, `/next/pane/${name}/file/`]]) {
      await page.goto(origin + link!);
      // the file's whole path comes into the address once the PC has told it
      if (link!.includes("&file=")) await page.waitForURL(({ pathname }) => pathname.startsWith(screen!) && pathname.endsWith("notes%2Fa.md"));
      else await at(page, screen!);
    }
    assert.equal(await page.getByText("New screens.").count(), 0, "it is said once");

    await page.goto(`${origin}/?settings=environments`);
    await at(page, "/next/settings/devices");
    await page.getByRole("heading", { name: "PCs & devices", level: 1 }).waitFor();
    await page.goto(`${origin}${old}&view=terminal&settings=alerts`);
    await at(page, "/next/settings/alerts");
    await page.getByRole("button", { name: "Close settings" }).tap();
    await at(page, `/next/pane/${name}/terminal`);
    await page.goto(`${origin}/?new=workspace`);
    await at(page, "/next/new");
    await page.getByRole("heading", { name: "New workspace" }).waitFor();

    // the new screens have settings of their own; today's, for what these lack, are opened from there and lead back there, by their button and by the phone's Back
    for (const close of [() => page.getByRole("button", { name: "Close settings" }).tap(), async () => { await page.goBack(); }]) {
      await todays(page, origin);
      await page.locator(".settings-dialog").waitFor();
      await page.getByRole("tab", { name: "Appearance" }).waitFor();
      await close();
      await at(page, "/next/settings");
      await page.getByRole("link", { name: "Other settings" }).waitFor();
    }
    // a reload in them closes them, and the setup guide is opened from them in today's, whose end leads back
    await todays(page, origin);
    await page.getByRole("tab", { name: "Appearance" }).waitFor();
    // they have an entry of their own by then, and the one under it no longer asks for them
    await page.waitForFunction(() => (history.state as Record<string, unknown> | null)?.["ovis:settings"] !== undefined && !location.search.includes("settings="));
    await page.reload();
    await at(page, "/next/settings");
    await todays(page, origin);
    await page.getByRole("tab", { name: "Agents" }).tap();
    await page.getByRole("button", { name: "Setup guide" }).tap();
    await page.getByRole("button", { name: "Close setup" }).tap();
    await at(page, "/next/settings");
    await page.getByRole("link", { name: "Other settings" }).waitFor();
    assert.equal(await page.evaluate(() => localStorage.getItem("ovis:screens")), null, "the settings are no choice of today's screens");

    // today's by choice, from then on, and the new ones again
    await page.goto(`${origin}/next/pane/${name}/terminal`);
    await page.getByRole("button", { name: "More", exact: true }).tap();
    await page.getByRole("button", { name: "Back to the earlier screens" }).or(page.getByRole("menuitem", { name: "Back to the earlier screens" })).tap();
    await today(page, pane);
    await page.goto(`${origin}/`);
    await today(page, pane);
    await page.locator("#drawer-toggle").tap();
    await page.getByRole("button", { name: "Open the new screens" }).waitFor();
    await session.shot(page, "todays-list.png");
    await page.getByRole("button", { name: "Open the new screens" }).tap();
    await page.waitForURL((url) => url.pathname.startsWith(`/next/pane/${name}`));
    await page.goto(`${origin}/`);
    await at(page, `/next/pane/${name}/terminal`);
  });
  // one worker for both, one address at the push service, and the PC alerts it for the screens that were opened last
  await phone(session, true, async (page) => {
    await page.context().grantPermissions(["notifications"], { origin });
    await page.addInitScript((keys) => {
      // the push service of a browser is not to be had here; it gives a new address each time
      const kept = "test:subscription", held = (said: string): object => {
        const [key, at] = said.split(" "), endpoint = `https://push.example/phone/${at}`;
        return { endpoint, options: { applicationServerKey: Uint8Array.from(atob(key!.replace(/-/g, "+").replace(/_/g, "/")), (sign) => sign.charCodeAt(0)).buffer }, toJSON: () => ({ endpoint, keys }), unsubscribe: async () => { localStorage.removeItem(kept); return true; } };
      };
      PushManager.prototype.getSubscription = async () => { const key = localStorage.getItem(kept); return key === null ? null : held(key) as PushSubscription; };
      PushManager.prototype.subscribe = async (options) => { const key = options!.applicationServerKey, text = typeof key === "string" ? key : btoa(String.fromCharCode(...new Uint8Array(key as ArrayBuffer))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); const said = `${text} ${Date.now()}`; localStorage.setItem(kept, said); return held(said) as PushSubscription; };
    }, { p256dh: Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 1)]).toString("base64url"), auth: Buffer.alloc(16, 1).toString("base64url") });
    const told = (file: string): number => { try { return (JSON.parse(readFileSync(join(root, "state", file), "utf8")) as { endpoint: string }[]).filter(({ endpoint }) => endpoint.startsWith("https://push.example/phone/")).length; } catch { return 0; } };
    const alerted = async (wanted: { today: number; next: number }): Promise<void> => {
      const now = (): { today: number; next: number } => ({ today: told("push-subscriptions.json"), next: told("next-alerts.json") });
      for (let i = 0; i < 100 && JSON.stringify(now()) !== JSON.stringify(wanted); i++) await Bun.sleep(100);
      assert.deepEqual(now(), wanted);
    };
    /** The bell of a phone, in the menu of a pane. */
    const alerts = async (now: "On" | "Off") => {
      await page.goto(`${origin}/next/pane/${name}/terminal`);
      await page.getByRole("button", { name: "More", exact: true }).tap();
      const bell = page.getByRole("button", { name: `Alerts on this device ${now}` });
      await bell.waitFor();
      return bell;
    };
    // today's, as it was before the update: its alerts are on
    await page.goto(`${origin}/?today=1`);
    await alerted({ today: 1, next: 0 });
    await page.goto(`${origin}/next/`);
    await alerted({ today: 1, next: 1 });
    await alerts("On");
    await page.goto(`${origin}/next/`);
    assert.deepEqual(await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).map(({ scope }) => new URL(scope).pathname)), ["/"]);
    // who only looks into the settings changes nothing of who tells them
    const [heard] = await Promise.all([page.waitForResponse((answer) => answer.url().endsWith("/api/push/subscribe")), todays(page, origin)]);
    assert.equal(heard.status(), 204);
    await alerted({ today: 1, next: 1 });
    await page.getByRole("button", { name: "Close settings" }).tap();
    await at(page, "/next/settings");
    await page.goto(`${origin}/next/`);
    // off in one is off in both
    await (await alerts("On")).tap();
    await page.getByText("Alerts are off.").waitFor();
    await page.goto(`${origin}/?today=1`);
    await page.locator(".conn-live").waitFor();
    assert.equal(await page.evaluate(() => localStorage.getItem("test:subscription")), null, "today's screens do not turn the alerts on again");
    await alerted({ today: 0, next: 0 });
    await (await alerts("Off")).tap();
    await page.getByText("Alerts are on.").waitFor();
    // who goes back to an Ovis without these screens has their alerts
    await alerted({ today: 1, next: 1 });
    await page.goto(`${origin}/?today=1`);
    await alerted({ today: 1, next: 0 });
    await page.goto(`${origin}/next/`);
    await alerted({ today: 1, next: 1 });

    // without the PC both ways lead to the page that was kept
    await page.waitForFunction(async () => (await (await caches.open("ovis-next")).match("/next/")) !== undefined);
    await page.goto(`${origin}/`);
    await isNew(page);
    await page.context().setOffline(true);
    for (const path of ["/next/", "/"]) {
      await page.goto(`${origin}${path}`);
      await isNew(page);
    }
    await page.context().setOffline(false);
  }, "allow");

  // in a browser that keeps nothing, today's screens stay for the page that asked for them and lead back
  await session.openPage({ contextOptions: AT_REST, url: undefined, phone: true, timeoutMs: 15_000, checkErrors: false }, async ({ page }) => {
    await page.addInitScript(() => { for (const name of ["localStorage", "sessionStorage"]) Object.defineProperty(window, name, { get() { throw new DOMException("denied", "SecurityError"); } }); });
    await page.goto(`${origin}/next/pane/${name}/terminal`);
    await page.getByRole("button", { name: "More", exact: true }).tap();
    await page.getByRole("button", { name: "Back to the earlier screens" }).or(page.getByRole("menuitem", { name: "Back to the earlier screens" })).tap();
    await today(page, pane);
    await todays(page, origin);
    await page.getByRole("button", { name: "Close settings" }).tap();
    await at(page, "/next/settings");
  });
  // Today's page consumes a pairing code once and passes on the destination alone.
  await phone(session, true, async (page) => {
    await page.goto(`${origin}/?pair=000000`);
    await page.waitForURL(({ pathname }) => pathname.startsWith("/next/"));
    const [tried] = await Promise.all([page.waitForResponse((answer) => answer.url().endsWith("/api/devices/pair")), page.goto(`${origin}/?pair=000000&settings=alerts`)]);
    await tried.finished();
    await at(page, "/next/settings/alerts");
    await page.goto(`${origin}/?pair=000000&settings=environments&section=account`);
    await page.locator(".settings-dialog").waitFor();
    assert.equal(new URL(page.url()).pathname, "/");
  });
  // sent here for the guide of the first run: back again where it sees no need, and once it is closed
  await session.openPage({ contextOptions: AT_REST, settings: false, url: undefined, phone: true, timeoutMs: 15_000, checkErrors: true }, async ({ page }) => {
    for (const guide of [false, true]) {
      if (guide) await page.evaluate(() => localStorage.setItem("ovis:setup-guide", '{"status":"open","state":{"step":"setup"}}'));
      await page.goto(`${origin}/?today=%2F`);
      if (guide) await page.getByRole("button", { name: "Close setup" }).tap();
      await isNew(page);
    }
    // a link that is opened there meanwhile stays
    await page.evaluate(() => { localStorage.removeItem("ovis:setup-guide"); sessionStorage.setItem("ovis:next-stay", "/"); });
    await page.goto(origin + old);
    await today(page, pane);
    await page.waitForLoadState("networkidle");
    await today(page, pane);
  });
  // A proxy can hide /v1 while the PC still hands out both pages. Only then does the fallback need a visit marker.
  for (const rollback of [false, true]) await phone(session, true, async (page) => {
    await page.route("**/v1/events*", (route) => {
      if (rollback) process.env["OVIS_NEW_FIRST"] = "0";
      return route.fulfill({ contentType: "text/html", body: "<!doctype html>" });
    }, { times: 1 });
    await page.addInitScript(() => { window.WebSocket = class extends WebSocket { constructor(url: string | URL, of?: string | string[]) { if (String(url).includes("/v1/events")) throw new Error("no such socket"); super(url, of); } }; });
    try {
      await page.goto(`${origin}/next/pane/${name}/terminal`);
      // The new page has to hand off first. Check that navigation separately from the earlier client's connection.
      await page.waitForURL((url) => url.pathname === "/" && url.searchParams.get("pane") === pane);
      await today(page, pane);
      assert.equal(new URL(page.url()).searchParams.get("view"), "terminal");
      assert.equal(await page.evaluate(() => sessionStorage.getItem("ovis:next-stay")), rollback ? null : "1");
    } finally { delete process.env["OVIS_NEW_FIRST"]; }
    if (rollback) {
      await page.reload();
      await at(page, `/next/pane/${name}/terminal`);
    }
  });
  // Switching back to the new screens replaces the entry that would immediately forward to them again.
  for (const narrow of [false, true]) await session.openPage({ contextOptions: AT_REST, url: undefined, ...narrow ? { phone: true } : { viewport: { width: 1280, height: 860 } }, timeoutMs: 15_000, checkErrors: true }, async ({ page }) => {
    await page.goto(`${origin}/build.json`);
    await page.goto(`${origin}${old}&today=1`);
    await today(page, pane);
    const open = page.getByRole("button", { name: "Open the new screens" });
    if (narrow) { await page.locator("#drawer-toggle").tap(); await open.tap(); }
    else await open.click();
    await isNew(page);
    await page.goBack();
    await at(page, "/build.json");
  });
  // whoever never saw the earlier screens hears nothing of them
  await phone(session, false, async (page) => {
    await page.goto(`${origin}/`);
    await at(page, "/next/");
    await page.getByRole("link", { name: "Settings", exact: true }).waitFor();
    assert.equal(await page.getByText("New screens.").count(), 0);
  });
});

/** A device that is let in first, by a token typed or in the link, ends at the pane it asked for. */
await withLiveBrowser({ tempPrefix: "ovis-new-screens-token-", ensureClient: () => Promise.resolve(client), server: { token: "new-screens-token" } }, async (session) => {
  const { origin, root } = session;
  const { root_pane: { pane_id: pane }, workspace: { workspace_id: workspace } } = await session.createWorkspace({ cwd: root, label: "ovis-test-new-screens-token" });
  const other = await session.createWorkspace({ cwd: root, label: "ovis-test-new-screens-other" });
  const name = encodeURIComponent(pane);
  const letIn = async (page: Page, address: string): Promise<void> => {
    await page.goto(origin + address);
    await page.getByTestId("token-gate").waitFor();
    await page.getByText("Have an access token instead?").tap();
    await page.getByLabel("Access token").fill("new-screens-token");
    await page.getByLabel("Access token").press("Enter");
    await page.getByTestId("token-gate").waitFor({ state: "detached" });
  };
  await phone(session, false, async (page) => {
    // of a link's workspace and pane the workspace counts, as in today's
    await letIn(page, `/?ws=${other.workspace.workspace_id}-ovis-test-new-screens-other&pane=${name}`);
    await at(page, `/next/pane/${encodeURIComponent(other.root_pane.pane_id)}/terminal`);
    await page.goto(`${origin}/?ws=${workspace}`);
    await at(page, `/next/pane/${name}/terminal`);
    await page.goto(`${origin}/?pane=${name}`);
    await at(page, `/next/pane/${name}`);
  });
  // A page of the new settings, through the earlier access gate.
  await phone(session, false, async (page) => {
    await letIn(page, "/?settings=alerts");
    await at(page, "/next/settings/alerts");
    await page.getByRole("heading", { name: "Alerts", level: 1 }).waitFor();
  });
  // The same page over a pane keeps the pane too.
  await phone(session, false, async (page) => {
    await letIn(page, `/?pane=${name}&ws=${workspace}&view=terminal&settings=alerts`);
    await at(page, "/next/settings/alerts");
    await page.getByRole("heading", { name: "Alerts", level: 1 }).waitFor();
    await page.getByRole("button", { name: "Close settings" }).tap();
    await at(page, `/next/pane/${name}/terminal`);
  });
  // what only today's screens have is there once it is let in
  await phone(session, false, async (page) => {
    await letIn(page, "/?settings=environments&section=account");
    await page.locator(".settings-dialog").waitFor();
    assert.equal(new URL(page.url()).pathname, "/");
  });
  // and so is what somebody opened in them
  await phone(session, false, async (page) => {
    await letIn(page, `/?today=1&pane=${name}`);
    await today(page, pane);
  });
  await phone(session, false, async (page) => {
    await page.goto(`${origin}/#auth=new-screens-token`);
    await isNew(page);
    assert.equal(new URL(page.url()).hash, "");
    await page.goto(`${origin}/?pane=${name}#auth=new-screens-token`);
    await at(page, `/next/pane/${name}/terminal`);
  });
});
console.log("The new screens and today's lead to each other, and only where the PC opens the new ones first.");
