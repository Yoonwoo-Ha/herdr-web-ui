/**
 * Per case the entry module is held by a request gate, as a slow link holds it: a loading status
 * must show in the page (index.html's own markup, under the app's Content-Security-Policy), turn
 * once a step, keep still under reduced motion, and be gone once the app has drawn. No herdr
 * session and no user state: the demo build on a loopback server on port 0 and a temporary
 * directory, removed at the end.
 */
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { devices, type BrowserContextOptions } from "playwright-core";
import { CONTENT_SECURITY_POLICY } from "../apps/host/routes/static.ts";
import panes from "../apps/web/site/demo/fixtures/panes.json";
import { withDemoBrowser } from "./demo-browser.ts";

const PREFIX = "/herdr-web-ui/demo/app/";
const CHAT_VIEW = /\/ChatView-[\w-]+\.js$/;
const CHAT_TIMELINE = /\/ChatTimeline-[\w-]+\.js$/;
const evidence = process.env["UI_EVIDENCE_DIR"] || null;

interface Case { name: string; context: BrowserContextOptions; reducedMotion?: boolean; settings?: Record<string, string> }
// an unsaved device boots on the OS scheme: the phone on a dark one, the desktop and the reduced-motion
// phone on Playwright's light default; a saved light theme on a dark OS boots light all the same
const CASES: Case[] = [
  { name: "phone", context: { ...devices["iPhone 14"], colorScheme: "dark" } },
  { name: "desktop", context: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 } },
  { name: "phone, reduced motion", context: { ...devices["iPhone 14"] }, reducedMotion: true },
  { name: "phone, saved light theme", context: { ...devices["iPhone 14"], colorScheme: "dark" }, settings: { theme: "light" } },
];
const themeOf = (item: Case): "dark" | "light" => item.settings?.["theme"] === "light" ? "light" : item.settings?.["theme"] === "dark" || item.context.colorScheme === "dark" ? "dark" : "light";

const rings = new Map<string, string>();
const serve = (app: string) => Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
  const csp = { "content-security-policy": CONTENT_SECURITY_POLICY };
  const path = new URL(request.url).pathname;
  if (!path.startsWith(PREFIX)) return new Response("not found", { status: 404, headers: csp });
  let file = decodeURIComponent(path.slice(PREFIX.length));
  if (!file || file.endsWith("/")) file += "index.html";
  if (file.split("/").includes("..") || file.includes("\\")) return new Response("bad path", { status: 400, headers: csp });
  const body = Bun.file(join(app, file));
  return (await body.exists()) ? new Response(body, { headers: { ...csp, "content-type": body.type } }) : new Response("not found", { status: 404, headers: csp });
} });

await withDemoBrowser({ tempPrefix: "herdr-boot-loading-", serve }, async ({ newContext, baseUrl: url }) => {
  for (const item of CASES) {
    const context = await newContext({ ...item.context, reducedMotion: item.reducedMotion ? "reduce" : "no-preference" });
    try {
      await context.addInitScript((settings) => {
        localStorage.setItem("ovis:settings", JSON.stringify({ language: "en", ...settings }));
        const seen = { violations: [] as string[] };
        (window as unknown as { __seen: typeof seen }).__seen = seen;
        document.addEventListener("securitypolicyviolation", (event) => seen.violations.push(`${event.violatedDirective} ${event.blockedURI}`));
      }, item.settings ?? {});
      const page = await context.newPage();
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      let release = (): void => undefined;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      await page.route((address) => /\/assets\/index-[\w-]+\.js$/.test(address.pathname), async (route) => { await gate; await route.continue(); });
      const heldFonts: string[] = [];
      let held = true;
      page.on("request", (request) => { if (held && request.resourceType() === "font") heldFonts.push(request.url()); });
      const terminal = item.name === "desktop";
      const assets: string[] = [];
      if (terminal) page.on("request", (request) => { assets.push(new URL(request.url()).pathname); });
      await page.goto(terminal ? `${url}?pane=${encodeURIComponent(panes.api)}&view=terminal` : url, { waitUntil: "commit" });

      const status = page.locator("#root > [role='status']");
      await status.waitFor({ state: "attached", timeout: 10_000 }).catch(() => {
        throw new Error(`${item.name}: nothing on the page says it is loading while the app's script is on its way`);
      });
      await page.waitForFunction(() => {
        const node = document.querySelector("#root > [role='status']");
        if (!node) return false;
        const box = node.getBoundingClientRect();
        return getComputedStyle(node).opacity === "1" && box.width > 0 && box.height > 0;
      }, undefined, { timeout: 10_000 });
      assert.equal((await status.textContent())?.trim(), "Loading Ovis", `${item.name}: the status says what is loading`);
      assert.equal(await status.locator(".boot-spinner").getAttribute("aria-hidden"), "true", `${item.name}: the ring is hidden from screen readers`);
      const shown = await page.evaluate(() => {
        const node = document.querySelector("#root > [role='status']")!;
        const spinner = node.querySelector(".boot-spinner");
        const outer = getComputedStyle(node);
        const style = spinner ? getComputedStyle(spinner) : null;
        const box = spinner?.getBoundingClientRect();
        return { window: [innerWidth, innerHeight], show: { name: outer.animationName, delay: parseFloat(outer.animationDelay) * (outer.animationDelay.endsWith("ms") ? 1 : 1000) },
          spinner: style && box ? { center: [box.left + box.width / 2, box.top + box.height / 2], width: box.width, animation: style.animationName, iterations: style.animationIterationCount, border: style.borderTopColor } : null };
      });
      assert.ok(shown.spinner, `${item.name}: the status draws a spinner`);
      assert.ok(shown.spinner.width > 0, `${item.name}: the spinner has a size`);
      assert.ok(Math.abs(shown.spinner.center[0]! - shown.window[0]! / 2) <= 2 && Math.abs(shown.spinner.center[1]! - shown.window[1]! / 2) <= 2, `${item.name}: the spinner sits in the middle of the window (${shown.spinner.center.join(",")} in ${shown.window.join("x")})`);
      assert.equal(shown.show.name, "boot-show", `${item.name}: the status waits before it shows`);
      assert.ok(shown.show.delay >= 300 && shown.show.delay <= 1000, `${item.name}: the status shows after a moment, and within a second (${shown.show.delay} ms)`);
      assert.equal(await page.evaluate(() => document.documentElement.dataset["theme"]), themeOf(item), `${item.name}: the page boots on the ${themeOf(item)} theme`);
      rings.set(item.name, shown.spinner.border);
      if (item.reducedMotion) assert.equal(shown.spinner.animation, "none", `${item.name}: under reduced motion the spinner keeps still`);
      else {
        assert.notEqual(shown.spinner.animation, "none", `${item.name}: the spinner turns`);
        assert.equal(shown.spinner.iterations, "infinite", `${item.name}: the spinner turns until the app comes`);
      }
      if (evidence) {
        mkdirSync(evidence, { recursive: true });
        await page.screenshot({ path: join(evidence, `boot-loading-${item.name.replace(/\W+/g, "-")}.png`) });
      }

      assert.deepEqual(heldFonts, [], `${item.name}: the status asks for no font while the app's script is on its way`);

      held = false;
      release();
      await page.locator(".app").first().waitFor({ timeout: 30_000 });
      assert.equal(await page.locator("#root > [role='status']").count(), 0, `${item.name}: the loading status is gone once the app draws`);
      if (terminal) {
        await page.locator(".pane-frame.is-current .ghostty-row").first().waitFor();
        const requests = (asset: RegExp) => assets.filter((path) => asset.test(path)).length;
        assert.equal(assets.filter((path) => path.endsWith(".wasm")).length, 1, "one terminal engine download");
        assert.equal(requests(CHAT_VIEW), 0, "a terminal link does not download Chat");
        assert.equal(requests(CHAT_TIMELINE), 0, "a terminal link does not download the chat timeline");
        await page.evaluate((pane) => {
          const demoFetch = window.fetch;
          window.fetch = Object.assign((input: RequestInfo | URL, init?: RequestInit) => {
            const url = new URL(input instanceof Request ? input.url : String(input), location.href);
            if (url.pathname === "/api/pane/conversation" && url.searchParams.get("pane_id") === pane) performance.mark("chat-read");
            return demoFetch(input, init);
          }, demoFetch);
        }, panes.api);
        const reads = () => page.evaluate(() => performance.getEntriesByName("chat-read").length);
        const view = Promise.withResolvers<void>();
        await page.route(CHAT_VIEW, async (route) => { await view.promise; await route.continue(); });
        const chat = page.locator(".pane-frame.is-current .chat-view");
        const requestSearch = async () => {
          await chat.click({ button: "right", position: { x: 300, y: 200 } });
          await page.getByText("Search conversation", { exact: true }).click();
        };
        try {
          const chatButton = page.locator(".view-switch .lens-option.is-chat");
          await Promise.all([
            page.waitForRequest(CHAT_TIMELINE, { timeout: 10_000 }),
            chatButton.hover(),
          ]);
          assert.equal(await reads(), 0, "hovering does not read the transcript");
          await chatButton.click();
          await chat.getByRole("status").filter({ hasText: "Opening…" }).waitFor({ timeout: 10_000 });
          assert.equal(await reads(), 1, "choosing Chat starts the transcript read while the view is downloading");
          await requestSearch();
        } finally {
          view.resolve();
        }
        await page.locator(".pane-frame.is-current [data-chat-row]").first().waitFor();
        const search = page.getByRole("dialog", { name: "Search conversation" });
        await search.getByRole("searchbox").waitFor({ timeout: 10_000 });
        await page.keyboard.press("Escape");
        await search.waitFor({ state: "detached" });
        await requestSearch();
        await search.getByRole("searchbox").waitFor({ timeout: 10_000 });
        await page.keyboard.press("Escape");
        await search.waitFor({ state: "detached" });
        await page.locator(".view-switch .lens-option.is-terminal").click();
        await page.locator(".pane-frame.is-current .ghostty-row").first().waitFor();
        await page.locator(".view-switch .lens-option.is-chat").click();
        await page.locator(".pane-frame.is-current [data-chat-row]").first().waitFor();
        assert.equal(await search.count(), 0, "returning to Chat does not replay a dismissed search");
        assert.equal(requests(CHAT_VIEW), 1, "opening Chat downloads the view once");
        assert.equal(requests(CHAT_TIMELINE), 1, "the timeline loads alongside the view");
      }
      const seen = await page.evaluate(() => (window as unknown as { __seen: { violations: string[] } }).__seen);
      assert.deepEqual(seen.violations, [], `${item.name}: no CSP violation`);
      assert.deepEqual(errors, [], `${item.name}: no page error`);
      console.log(`PASS ${item.name}: a loading status while the app's script is held, gone once the app draws`);
    } finally {
      await context.close();
    }
  }

  const context = await newContext({ viewport: { width: 1440, height: 900 } });
  try {
    await context.addInitScript((pane) => localStorage.setItem(`ovis:view:${pane}`, "terminal"), panes.api);
    const page = await context.newPage();
    let blocked = false;
    await page.route(CHAT_VIEW, (route) => { blocked = true; return route.abort(); });
    await page.goto(`${url}?pane=${encodeURIComponent(panes.api)}`);
    const terminal = page.locator(".pane-frame.is-current .ghostty-row").first();
    await terminal.waitFor();
    assert.equal(blocked, false, "restoring a desktop terminal does not download Chat");
    await page.locator(".view-switch .lens-option.is-chat").click();
    const fallback = page.locator(".pane-frame.is-current .chat-view");
    await fallback.getByRole("button", { name: "Open Terminal" }).waitFor();
    assert.equal(blocked, true, "the Chat request was blocked");
    assert.equal(await fallback.getByRole("button", { name: "Reload app" }).count(), 0, "the pane cannot reload other tabs");
    await page.locator(".update-notice").filter({ hasText: "Save unsent drafts" }).getByRole("button", { name: "Reload app" }).waitFor();
    await fallback.getByRole("button", { name: "Open Terminal" }).click();
    await terminal.waitFor();
    console.log("PASS a failed Chat download leaves Terminal available");
  } finally {
    await context.close();
  }
});
assert.notEqual(rings.get("phone, saved light theme"), rings.get("phone"), "the ring takes the saved theme's colors, not the OS scheme's");
console.log(`boot loading: ${CASES.length} cases`);
