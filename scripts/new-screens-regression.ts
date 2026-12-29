/**
 * The page of a PC against a real host and herdr, for whoever had an Ovis of before on this device: where `/`, their links and
 * `/next` lead, their alerts, a start without the PC, and letting a device in.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { ensureBuiltClient } from "./built-client.ts";
import { withLiveBrowser, type LiveBrowserSession } from "./live-browser-harness.ts";

const client = await ensureBuiltClient("new-screens-regression");

/** `knows`: this phone has seen an Ovis of before. `serviceWorkers`: a page has its worker, too. */
const phone = (session: LiveBrowserSession, knows: boolean, walk: (page: Page) => Promise<void>, serviceWorkers: "allow" | "block" = "block"): Promise<void> =>
  session.openPage({ contextOptions: { reducedMotion: "reduce", serviceWorkers }, url: undefined, phone: true, timeoutMs: 15_000, checkErrors: true, language: "en", ...knows ? { settings: {}, preserveSettings: true, storage: { "ovis:last-viewed-pane": "[]" } } : {} }, ({ page }) => walk(page));
const at = (page: Page, path: string): Promise<void> => page.waitForURL((url) => url.pathname + url.search === path);
/** It is drawn: the list, or the pane that this phone looked at last. */
const isDrawn = async (page: Page): Promise<void> => {
  await page.waitForURL(({ pathname }) => pathname === "/" || pathname.startsWith("/pane/"));
  await page.getByRole("link", { name: "Settings", exact: true }).or(page.locator("a.back")).first().waitFor();
};

await withLiveBrowser({ tempPrefix: "ovis-new-screens-", ensureClient: () => Promise.resolve(client) }, async (session) => {
  const { origin, root } = session;
  const { root_pane: { pane_id: pane }, workspace: { workspace_id: workspace } } = await session.createWorkspace({ cwd: root, label: "ovis-test-new-screens" });
  const name = encodeURIComponent(pane), old = `/?machine=local&ws=${workspace}-ovis-test-new-screens&pane=${name}`;

  await phone(session, true, async (page) => {
    const sockets: string[] = [];
    page.on("websocket", (socket) => sockets.push(new URL(socket.url()).pathname));
    await page.goto(`${origin}/`);
    await at(page, "/");
    await page.getByRole("link", { name: "Settings", exact: true }).waitFor();
    await session.shot(page, "new-screens-list.png");
    assert.deepEqual([...new Set(sockets)], ["/v1/events"]);
    for (const [link, screen] of [/* it has no agent to chat with */ [`${old}&view=chat`, `/pane/${name}/terminal`], [`${old}&view=terminal`, `/pane/${name}/terminal`], [`/?pane=${name}`, `/pane/${name}/terminal`], /* the pane looked at last */ ["/?sidebar=shown", `/pane/${name}/terminal`], [`${old}&file=notes%2Fa.md`, `/pane/${name}/file/`], [`/next/pane/${name}/terminal`, `/pane/${name}/terminal`]]) {
      await page.goto(origin + link!);
      // the file's whole path comes into the address once the PC has told it
      if (link!.includes("&file=")) await page.waitForURL(({ pathname }) => pathname.startsWith(screen!) && pathname.endsWith("notes%2Fa.md"));
      else await at(page, screen!);
    }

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
    // whoever chose the earlier screens before they went has these too
    await page.evaluate(() => localStorage.setItem("ovis:screens", "today"));
    await page.goto(`${origin}/`);
    await isDrawn(page);
  });

  // a phone that 0.5.19 alerted: it goes on by itself, with one worker and one address at the push service
  await phone(session, true, async (page) => {
    await page.context().grantPermissions(["notifications"], { origin });
    const keys = { p256dh: Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 1)]).toString("base64url"), auth: Buffer.alloc(16, 1).toString("base64url") };
    const { public_key: key } = await (await fetch(`${origin}/api/push`)).json() as { public_key: string }, endpoint = "https://push.example/phone/1";
    // as 0.5.19 told the PC of it (v0.5.19:apps/host/services/notify/push-requests.ts)
    const heard = await fetch(`${origin}/api/push/subscribe`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ subscription: { endpoint, keys } }) });
    assert.equal(heard.status, 204);
    await page.addInitScript(({ keys, first }) => {
      if (localStorage.getItem("test:seeded") === null) { localStorage.setItem("test:seeded", "1"); localStorage.setItem("test:subscription", first); }
      // the push service of a browser is not to be had here; it gives a new address each time
      const kept = "test:subscription", held = (said: string): object => {
        const [key, at] = said.split(" "), endpoint = `https://push.example/phone/${at}`;
        return { endpoint, options: { applicationServerKey: Uint8Array.from(atob(key!.replace(/-/g, "+").replace(/_/g, "/")), (sign) => sign.charCodeAt(0)).buffer }, toJSON: () => ({ endpoint, keys }), unsubscribe: async () => { localStorage.removeItem(kept); return true; } };
      };
      PushManager.prototype.getSubscription = async () => { const key = localStorage.getItem(kept); return key === null ? null : held(key) as PushSubscription; };
      PushManager.prototype.subscribe = async (options) => { const key = options!.applicationServerKey, text = typeof key === "string" ? key : btoa(String.fromCharCode(...new Uint8Array(key as ArrayBuffer))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); const said = `${text} ${Date.now()}`; localStorage.setItem(kept, said); return held(said) as PushSubscription; };
    }, { keys, first: `${key} 1` });
    const told = (file: string): number => { try { return (JSON.parse(readFileSync(join(root, "state", file), "utf8")) as { endpoint: string }[]).filter(({ endpoint }) => endpoint.startsWith("https://push.example/phone/")).length; } catch { return 0; } };
    const alerted = async (wanted: { today: number; next: number }): Promise<void> => {
      const now = (): { today: number; next: number } => ({ today: told("push-subscriptions.json"), next: told("next-alerts.json") });
      for (let i = 0; i < 100 && JSON.stringify(now()) !== JSON.stringify(wanted); i++) await Bun.sleep(100);
      assert.deepEqual(now(), wanted);
    };
    /** The bell of a phone, in the menu of a pane. That comes up from below, and chooses nothing under a finger until it has stood for half a second (apps/web/client/sheet.tsx), which it counts from its second picture. */
    const alerts = async (now: "On" | "Off") => {
      await page.goto(`${origin}/pane/${name}/terminal`);
      await page.getByRole("button", { name: "More", exact: true }).tap();
      const bell = page.getByRole("button", { name: `Alerts on this device ${now}` });
      await bell.waitFor();
      await bell.evaluate(() => new Promise<void>((done) => { requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 650))); }));
      return bell;
    };
    await alerted({ today: 1, next: 0 });
    await page.goto(`${origin}/`);
    // and whoever goes back to that has its alerts still
    await alerted({ today: 1, next: 1 });
    assert.match((await page.evaluate(() => localStorage.getItem("test:subscription")))!, / 1$/, "it keeps the address it had");
    await alerts("On");
    assert.deepEqual(await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).map(({ scope }) => new URL(scope).pathname)), ["/"]);
    await (await alerts("On")).tap();
    await page.getByText("Alerts are off.").waitFor();
    await alerted({ today: 0, next: 0 });
    await page.goto(`${origin}/`);
    await isDrawn(page);
    assert.equal(await page.evaluate(() => localStorage.getItem("test:subscription")), null, "a new start does not turn them on again");
    await (await alerts("Off")).tap();
    await page.getByText("Alerts are on.").waitFor();
    await alerted({ today: 1, next: 1 });

    // without the PC both ways lead to the page that was kept
    await page.waitForFunction(async () => (await (await caches.open("ovis-next")).match("/~screens")) !== undefined);
    await page.goto(`${origin}/`);
    await isDrawn(page);
    await page.context().setOffline(true);
    for (const path of ["/", `/pane/${name}/terminal`, "/next/"]) {
      await page.goto(`${origin}${path}`);
      await isDrawn(page);
    }
    await page.context().setOffline(false);
  }, "allow");

  // a pairing code is used once, and the destination stays
  await phone(session, true, async (page) => {
    await page.goto(`${origin}/?pair=000000`);
    await page.waitForURL(({ search }) => !search.includes("pair="));
    await isDrawn(page);
    const [tried] = await Promise.all([page.waitForResponse((answer) => answer.url().endsWith("/api/devices/pair")), page.goto(`${origin}/?pair=000000&settings=alerts`)]);
    await tried.finished();
    await at(page, "/settings/alerts");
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
    // of a link's workspace and pane the workspace counts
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
  await phone(session, false, async (page) => {
    await page.goto(`${origin}/#auth=new-screens-token`);
    await isDrawn(page);
    assert.equal(new URL(page.url()).hash, "");
    await page.goto(`${origin}/?pane=${name}#auth=new-screens-token`);
    await at(page, `/pane/${name}/terminal`);
  });
});
console.log("The page of a PC takes over what an Ovis of before left on a device.");
