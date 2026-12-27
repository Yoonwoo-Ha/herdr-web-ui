/**
 * The new screens (next/client) at the root of a PC, with the earlier page behind them for what only that has: where `/`,
 * links of before and `/next` lead, the settings, alerts, a start without the PC, and letting a device in.
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page, Request } from "playwright-core";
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
  await page.goto(`${origin}/settings`);
  await page.getByRole("link", { name: "Other settings" }).tap();
};
/** The new screens are drawn: the list, or the pane that this phone looked at last. */
const isNew = async (page: Page): Promise<void> => {
  await page.waitForURL(({ pathname }) => pathname === "/" || pathname.startsWith("/pane/"));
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
  });

  // Exercise the same default as an installation, including when the lane asked for the earlier screens.
  delete process.env["OVIS_NEW_FIRST"];
  await phone(session, true, async (page) => {
    const sockets: string[] = [];
    page.on("websocket", (socket) => sockets.push(new URL(socket.url()).pathname));
    await page.goto(`${origin}/`);
    await at(page, "/");
    await page.getByRole("link", { name: "Settings", exact: true }).waitFor();
    await session.shot(page, "new-screens-list.png");
    assert.deepEqual([...new Set(sockets)], ["/v1/events"], "today's app does not start on the way");
    assert.equal(await page.evaluate(() => sessionStorage.getItem("ovis:client")), "next");
    const earlier: string[] = [], hears = (request: Request): void => { const { pathname } = new URL(request.url()); if (pathname.startsWith("/assets/")) earlier.push(pathname); };
    page.on("request", hears);
    for (const [link, screen] of [/* it has no agent to chat with */ [`${old}&view=chat`, `/pane/${name}/terminal`], [`${old}&view=terminal`, `/pane/${name}/terminal`], [`/?pane=${name}`, `/pane/${name}/terminal`], /* the pane looked at last */ ["/?sidebar=shown", `/pane/${name}/terminal`], [`${old}&file=notes%2Fa.md`, `/pane/${name}/file/`], [`/next/pane/${name}/terminal`, `/pane/${name}/terminal`]]) {
      await page.goto(origin + link!);
      // the file's whole path comes into the address once the PC has told it
      if (link!.includes("&file=")) await page.waitForURL(({ pathname }) => pathname.startsWith(screen!) && pathname.endsWith("notes%2Fa.md"));
      else await at(page, screen!);
    }
    page.off("request", hears);
    assert.deepEqual(earlier, [], "a saved link loads nothing of today's app");

    await page.goto(`${origin}/?settings=environments`);
    await at(page, "/settings/devices");
    await page.getByRole("heading", { name: "PCs & devices", level: 1 }).waitFor();
    await page.goto(`${origin}${old}&view=terminal&settings=alerts`);
    await at(page, "/settings/alerts");
    await page.getByRole("button", { name: "Close settings" }).tap();
    await at(page, `/pane/${name}/terminal`);
    await page.goto(`${origin}/?new=workspace`);
    await at(page, "/new");
    await page.getByRole("heading", { name: "New workspace" }).waitFor();

    // the new screens have settings of their own; today's, for what these lack, are opened from there and lead back there, by their button and by the phone's Back
    for (const close of [() => page.getByRole("button", { name: "Close settings" }).tap(), async () => { await page.goBack(); }]) {
      await todays(page, origin);
      await page.locator(".settings-dialog").waitFor();
      await page.getByRole("tab", { name: "Appearance" }).waitFor();
      await close();
      await at(page, "/settings");
      await page.getByRole("link", { name: "Other settings" }).waitFor();
    }
    // a reload in them closes them, and the setup guide is opened from them in today's, whose end leads back
    await todays(page, origin);
    await page.getByRole("tab", { name: "Appearance" }).waitFor();
    // they have an entry of their own by then, and the one under it no longer asks for them
    await page.waitForFunction(() => (history.state as Record<string, unknown> | null)?.["ovis:settings"] !== undefined && !location.search.includes("settings="));
    await page.reload();
    await at(page, "/settings");
    await todays(page, origin);
    await page.getByRole("tab", { name: "Agents" }).tap();
    await page.getByRole("button", { name: "Setup guide" }).tap();
    await page.getByRole("button", { name: "Close setup" }).tap();
    await at(page, "/settings");
    await page.getByRole("link", { name: "Other settings" }).waitFor();
    // whoever chose the earlier screens before they went has the new ones too
    await page.evaluate(() => localStorage.setItem("ovis:screens", "today"));
    await page.goto(`${origin}/`);
    await isNew(page);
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
      await page.goto(`${origin}/pane/${name}/terminal`);
      await page.getByRole("button", { name: "More", exact: true }).tap();
      const bell = page.getByRole("button", { name: `Alerts on this device ${now}` });
      await bell.waitFor();
      return bell;
    };
    // today's, as it was before the update: its alerts are on
    await page.goto(`${origin}/?today=1`);
    await alerted({ today: 1, next: 0 });
    await page.goto(`${origin}/`);
    await alerted({ today: 1, next: 1 });
    await alerts("On");
    await page.goto(`${origin}/`);
    assert.deepEqual(await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).map(({ scope }) => new URL(scope).pathname)), ["/"]);
    // who only looks into the settings changes nothing of who tells them
    const [heard] = await Promise.all([page.waitForResponse((answer) => answer.url().endsWith("/api/push/subscribe")), todays(page, origin)]);
    assert.equal(heard.status(), 204);
    await alerted({ today: 1, next: 1 });
    await page.getByRole("button", { name: "Close settings" }).tap();
    await at(page, "/settings");
    await page.goto(`${origin}/`);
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
    await page.goto(`${origin}/`);
    await alerted({ today: 1, next: 1 });

    // without the PC both ways lead to the page that was kept
    await page.waitForFunction(async () => (await (await caches.open("ovis-next")).match("/~screens")) !== undefined);
    await page.goto(`${origin}/`);
    await isNew(page);
    await page.context().setOffline(true);
    for (const path of ["/", `/pane/${name}/terminal`, "/next/"]) {
      await page.goto(`${origin}${path}`);
      await isNew(page);
    }
    await page.context().setOffline(false);
  }, "allow");

  // in a browser that keeps nothing, today's screens stay for the page that asked for them and lead back
  await session.openPage({ contextOptions: AT_REST, url: undefined, phone: true, timeoutMs: 15_000, checkErrors: false }, async ({ page }) => {
    await page.addInitScript(() => { for (const name of ["localStorage", "sessionStorage"]) Object.defineProperty(window, name, { get() { throw new DOMException("denied", "SecurityError"); } }); });
    await todays(page, origin);
    await page.getByRole("button", { name: "Close settings" }).tap();
    await at(page, "/settings");
  });
  // a pairing code is used once, and the destination stays
  await phone(session, true, async (page) => {
    await page.goto(`${origin}/?pair=000000`);
    await page.waitForURL(({ search }) => !search.includes("pair="));
    await isNew(page);
    const [tried] = await Promise.all([page.waitForResponse((answer) => answer.url().endsWith("/api/devices/pair")), page.goto(`${origin}/?pair=000000&settings=alerts`)]);
    await tried.finished();
    await at(page, "/settings/alerts");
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
  });
  // A proxy can hide /v1 while the PC still hands out both pages. Only then does the fallback need a visit marker.
  for (const rollback of [false, true]) await phone(session, true, async (page) => {
    await page.route("**/v1/events*", (route) => {
      if (rollback) process.env["OVIS_NEW_FIRST"] = "0";
      return route.fulfill({ contentType: "text/html", body: "<!doctype html>" });
    }, { times: 1 });
    await page.addInitScript(() => { window.WebSocket = class extends WebSocket { constructor(url: string | URL, of?: string | string[]) { if (String(url).includes("/v1/events")) throw new Error("no such socket"); super(url, of); } }; });
    try {
      await page.goto(`${origin}/pane/${name}/terminal`);
      // The new page has to hand off first. Check that navigation separately from the earlier client's connection.
      await page.waitForURL((url) => url.pathname === "/" && url.searchParams.get("pane") === pane);
      await today(page, pane);
      assert.equal(new URL(page.url()).searchParams.get("view"), "terminal");
      assert.equal(await page.evaluate(() => sessionStorage.getItem("ovis:next-stay")), rollback ? null : "1");
    } finally { delete process.env["OVIS_NEW_FIRST"]; }
    if (rollback) {
      await page.reload();
      await at(page, `/pane/${name}/terminal`);
    }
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
    await page.getByText("Have an access token instead?").tap();
    await page.getByLabel("Access token").fill("new-screens-token");
    await page.getByLabel("Access token").press("Enter");
    await page.getByLabel("Access token").waitFor({ state: "detached" });
  };
  await phone(session, false, async (page) => {
    // of a link's workspace and pane the workspace counts, as in today's
    await letIn(page, `/?ws=${other.workspace.workspace_id}-ovis-test-new-screens-other&pane=${name}`);
    await at(page, `/pane/${encodeURIComponent(other.root_pane.pane_id)}/terminal`);
    await page.goto(`${origin}/?ws=${workspace}`);
    await at(page, `/pane/${name}/terminal`);
    await page.goto(`${origin}/?pane=${name}`);
    await at(page, `/pane/${name}`);
  });
  // A page of the new settings, through the door.
  await phone(session, false, async (page) => {
    await letIn(page, "/?settings=alerts");
    await at(page, "/settings/alerts");
    await page.getByRole("heading", { name: "Alerts", level: 1 }).waitFor();
  });
  // The same page over a pane keeps the pane too.
  await phone(session, false, async (page) => {
    await letIn(page, `/?pane=${name}&ws=${workspace}&view=terminal&settings=alerts`);
    await at(page, "/settings/alerts");
    await page.getByRole("heading", { name: "Alerts", level: 1 }).waitFor();
    await page.getByRole("button", { name: "Close settings" }).tap();
    await at(page, `/pane/${name}/terminal`);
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
    await at(page, `/pane/${name}/terminal`);
  });
});
console.log("The new screens stand at the root of a PC, and lead to the earlier page and back for what only that has.");
