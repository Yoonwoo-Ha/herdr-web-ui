import { deepEqual, equal, ok } from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { box, see, tap, until, type Ways } from "./ways.ts";

/** Only the static files a phone carries can answer. There is no route to a test PC here either. */
export const DEMO_WAYS: Ways = {
  "the public demo takes answers and keys without a PC and forgets them on reload": { async walk({ page }) {
    const dir = mkdtempSync(join(tmpdir(), "ovis-demo-")), origin = "https://demo.invalid", outside: string[] = [];
    try {
      const build = Bun.spawn([process.execPath, "apps/web/demo/build.ts", dir, "--site"], { stdout: "inherit", stderr: "inherit" });
      equal(await build.exited, 0);
      page.on("websocket", (socket) => outside.push(socket.url()));
      await page.route("**/*", async (route) => {
        const request = route.request(), { origin: host, pathname, search } = new URL(request.url());
        const name = pathname.slice("/demo/".length) + (pathname.endsWith("/") ? "index.html" : ""), path = join(dir, name);
        if (host === origin && pathname.startsWith("/demo/") && request.method() === "GET" &&
            (!search || name.endsWith("index.html")) && await Bun.file(path).exists()) return route.fulfill({ path });
        outside.push(request.url());
        return route.abort();
      });
      await page.addInitScript(() => {
        if (location.pathname.endsWith("/demo/index.html")) {
          Object.assign(window, { Capacitor: { nativePromise: async (plugin: string, method: string) => { Object.assign(window, { exited: plugin + "." + method }); } } });
        }
        localStorage.setItem("ovis:settings", '{"language":"ja"}');
        const stores = [localStorage, sessionStorage];
        Object.assign(window, { beforeDemo: () => stores.map((store) => JSON.stringify(store)) });
      });
      const saved = () => page.evaluate("beforeDemo()");
      const order = page.locator('.agents a[href$="/pane/order"]');
      await page.goto(origin + "/demo/index.html");
      await see(order);
      equal(await page.locator("#demo select").inputValue(), "en");
      // 62 px above the bar on an iPhone. The list begins below the Ovis header in either case.
      await page.locator("body").evaluate((body) => body.style.setProperty("--top", "100px"));
      const bar = page.getByRole("banner"), logo = page.getByRole("img", { name: "Ovis", exact: true }).first();
      const exit = bar.getByRole("button", { name: "Exit" });
      await see(exit);
      const mark = await logo.boundingBox(), list = await page.locator(".list").first().boundingBox();
      ok(mark && list && mark.y >= 100 && list.y >= mark.y + mark.height);
      await exit.tap();
      equal(await page.evaluate("window.exited"), "HerdrShell.disconnect");
      const before = await saved();
      deepEqual(before, [JSON.stringify({ "ovis:settings": '{"language":"ja"}' }), "{}"]);
      await order.tap();
      const yes = page.locator(".option").first();
      await tap(yes);
      await see(page.getByText(/Pushed .*for review/));
      await box(page).fill("Please continue");
      await tap(page.getByRole("button", { name: "Send", exact: true }));
      await box(page).fill("And check the receipt");
      await box(page).press("Control+Enter");
      await until(async () => (await page.getByRole("log").first().textContent())!.split("This is a scripted reply").length === 3);
      await box(page).fill("see @ord");
      await see(page.getByRole("option").filter({ hasText: "order.ts" }));
      await page.reload();
      await see(yes);
      equal(await page.getByText("Please continue").count(), 0);
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.getByRole("link", { name: "Files", exact: true }).first().click();
      await see(page.getByRole("link", { name: /^README\.md/ }));
      await page.getByRole("link", { name: "Changes", exact: true }).click();
      await see(page.getByText("button.disabled = true;", { exact: false }));
      await page.getByRole("link", { name: "Terminal", exact: true }).first().click();
      const printed = (text: string) => until(async () => (await page.locator("section.terminal:visible").first().textContent())!.includes(text));
      await printed("market $");
      await page.locator(".terminal textarea").first().focus();
      await page.keyboard.type("pwd");
      await page.keyboard.press("Enter");
      await printed("/home/demo/market");
      await page.getByRole("button", { name: "New tab", exact: true }).click();
      await page.waitForURL(/pane\/new\d+\/terminal$/);
      await printed("market $");
      await page.locator("section.terminal:visible textarea").first().focus();
      await page.keyboard.type("bun test");
      await page.keyboard.press("Enter");
      await printed("12 pass");
      await page.locator('a[href$="#/settings"]').first().click();
      const settings = page.getByRole("dialog", { name: "Settings", exact: true });
      const dark = settings.getByRole("radiogroup", { name: "Theme", exact: true }).getByRole("radio", { name: "Dark" });
      await dark.click();
      await Bun.sleep(900); // past the shared settings write
      equal(await dark.getAttribute("aria-checked"), "true");
      equal(await settings.getByRole("alert").count(), 0);
      await settings.getByRole("combobox", { name: "Language" }).click();
      await page.getByRole("listbox").getByRole("option", { name: "日本語" }).click();
      await settings.getByRole("button", { name: "Reload app" }).click();
      await see(page.locator('html[lang="ja"]'));
      deepEqual(await saved(), before);
      for (const width of [1280, 390]) {
        await page.setViewportSize({ width, height: 844 });
        await page.goto(origin + "/demo/app/?lang=ko&other=ignored");
        if (width === 390) await order.tap();
        await see(yes);
        equal(page.url(), origin + "/demo/?lang=ko#/pane/order");
        await page.reload();
        await see(yes);
        equal((await yes.innerText()).includes("예"), true);
      }
      for (const [lang, title] of [["zh", "防止重复下单"], ["ja", "二重注文を防ぐ"]] as const) {
        await page.goto(origin + "/demo/?lang=" + lang);
        await see(page.getByText(title, { exact: true }));
        equal(await page.locator("#demo select").inputValue(), lang);
      }
      ok(!outside.length, outside.join("\n"));
    } finally { rmSync(dir, { recursive: true, force: true }); }
  } },
};
