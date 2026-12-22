import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { contentSecurityPolicy } from "../apps/host/routes/static.ts";
import { withBrowser, withBrowserPage } from "./browser-page.ts";
import { buildFixtureCss } from "./fixture-css.ts";
import { sheetRisen } from "./settings-page.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "ovis-web-panel-")));
const repo = realpathSync(join(import.meta.dir, ".."));
const entry = join(root, "entry.ts");
const react = fileURLToPath(import.meta.resolve("react"));
const reactDom = fileURLToPath(import.meta.resolve("react-dom/client"));
writeFileSync(entry, `
  import React from ${JSON.stringify(react)};
  import { createRoot } from ${JSON.stringify(reactDom)};
  import { WebPanel } from ${JSON.stringify(join(repo, "apps", "web", "src", "components", "WebPanel.tsx"))};
  import { MachineContext } from ${JSON.stringify(join(repo, "apps", "web", "src", "lib", "machineContext.tsx"))};
  import { shouldOpenWebPage, WebPanelContext } from ${JSON.stringify(join(repo, "apps", "web", "src", "lib", "webPanel.ts"))};
  import { SettingsProvider, useSettings } from ${JSON.stringify(join(repo, "apps", "web", "src", "lib", "settings.ts"))};
  import { useWebPanel } from ${JSON.stringify(join(repo, "apps", "web", "src", "lib", "useWebPanel.ts"))};

  function WebLink({ href, label }) {
    const openWebPage = React.useContext(WebPanelContext);
    return React.createElement("a", {
      href, target: "_blank", rel: "noopener noreferrer",
      onClick: (event) => { if (shouldOpenWebPage(event, href, openWebPage, "local")) event.preventDefault(); },
    }, label);
  }

  function Demo() {
    const { settings } = useSettings();
    const panels = useWebPanel(settings.webLinks);
    const report = new URLSearchParams(location.search).get("report") ?? "";
    return React.createElement(MachineContext.Provider, { value: "local" },
      React.createElement(WebPanelContext.Provider, { value: panels.openWebPage },
        React.createElement("main", { id: "conversation" },
          React.createElement("p", { id: "conversation-state" }, "Conversation remains open"),
          React.createElement(WebLink, { href: report, label: "same-host report" }),
          React.createElement(WebLink, { href: "https://external.example/report", label: "external page" }),
          React.createElement("button", { id: "unsafe", onClick: () => { (window as any).__unsafeOpened = panels.openWebPage("javascript:alert(1)", false, "local"); } }, "Try unsafe URL")),
        panels.webPage === null ? null : React.createElement(WebPanel, { key: panels.webPage, url: panels.webPage, onClose: panels.closeWebPage })));
  }
  createRoot(document.getElementById("root")!).render(React.createElement(SettingsProvider, null, React.createElement(Demo)));
`);

let appServer: ReturnType<typeof Bun.serve> | undefined;
let reportServer: ReturnType<typeof Bun.serve> | undefined;

try {
  const bundle = await Bun.build({
    entrypoints: [entry],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("development") },
    plugins: [{ name: "fixture-styles", setup(build) { build.onLoad({ filter: /\.css$/ }, () => ({ contents: "", loader: "css" })); } }],
  });
  assert.ok(bundle.success, String(bundle.logs));
  const js = bundle.outputs.find((output) => output.path.endsWith(".js"));
  assert.ok(js, "fixture bundle contains JavaScript");
  const css = await buildFixtureCss({
    files: ["apps/web/src/components/WebPanel.tsx", "apps/web/src/components/FileViewer.tsx", "apps/web/src/components/chatClasses.ts"],
    legacyCssFiles: ["apps/web/src/styles.css", "apps/web/src/components/FileViewer.css", "apps/web/src/components/ChatView.css"],
  });
  const script = await js.text();
  reportServer = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(
    `<!doctype html><html><body><h1>Report ready</h1><a href="#details">Details</a><section id="details">Report section</section></body></html>`,
    { headers: { "content-type": "text/html; charset=utf-8" } },
  ) });
  appServer = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (request) => {
    const url = new URL(request.url);
    const headers = { "content-security-policy": contentSecurityPolicy(url.origin) };
    if (url.pathname === "/entry.js") return new Response(script, { headers: { ...headers, "content-type": "text/javascript; charset=utf-8" } });
    if (url.pathname === "/styles.css") return new Response(css, { headers: { ...headers, "content-type": "text/css; charset=utf-8" } });
    return new Response(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><link rel="stylesheet" href="/styles.css"></head><body><div id="root"></div><script type="module" src="/entry.js"></script></body></html>`,
      { headers: { ...headers, "content-type": "text/html; charset=utf-8" } },
    );
  } });
  const reportUrl = `http://127.0.0.1:${reportServer.port}/report`;
  const appUrl = `http://127.0.0.1:${appServer.port}/?report=${encodeURIComponent(reportUrl)}`;

  await withBrowser(undefined, async (browser) => {
    await withBrowserPage(browser, { url: appUrl, width: 393, height: 852, phone: true, language: "en" }, async ({ page }) => {
      const popupPromise = page.waitForEvent("popup");
      await page.getByRole("link", { name: "same-host report" }).tap();
      const popup = await popupPromise;
      await popup.waitForURL(reportUrl);
      await popup.getByRole("heading", { name: "Report ready" }).waitFor();
      assert.equal(await page.getByRole("dialog").count(), 0, "the in-app popup requires opting in");
      await popup.close();
      console.log("PASS mobile default: web links remain in a new tab until the In the app option is chosen");
    });

    await withBrowserPage(browser, {
      url: appUrl, width: 393, height: 852, phone: true, language: "en", settings: { webLinks: "panel" },
      timeoutMs: 10_000, checkErrors: "mobile fixture has no page errors",
      beforeGoto: async (_page, context) => {
        await context.route("https://external.example/**", (route) => route.fulfill({ body: "<p>External page</p>", contentType: "text/html" }));
      },
    }, async ({ page }) => {
      const reportLink = page.getByRole("link", { name: "same-host report" });
      // armed before the tap: the popup's frame is attached before its report commits, later on a busy machine
      const popupReport = page.waitForEvent("framenavigated", { predicate: (navigated) => navigated !== page.mainFrame() && navigated.url() === reportUrl });
      // a step failing before the await leaves this wait to end with the page: its error is that step's, not this one
      popupReport.catch(() => undefined);
      await reportLink.tap();
      const dialog = page.getByRole("dialog");
      await dialog.waitFor();
      await page.waitForFunction(() => document.activeElement?.classList.contains("web-panel-body"));
      assert.ok(await page.evaluate(() => document.activeElement?.classList.contains("web-panel-body")), "opening focuses the page content");
      const reportFrame = await popupReport;
      assert.equal(reportFrame.parentFrame(), page.mainFrame(), "the report is loaded inside the popup frame");
      await reportFrame.getByRole("heading", { name: "Report ready" }).waitFor();
      // The popup rises from the bottom edge carrying the frame, while the link stands still within the frame:
      // a tap aimed at it during the rise lands below it, and the report never navigates.
      await sheetRisen(page, ".web-panel-popup");
      await reportFrame.getByRole("link", { name: "Details" }).tap();
      await reportFrame.waitForURL(`${reportUrl}#details`);
      assert.equal(await page.getByRole("button", { name: "Close page" }).count(), 1, "mobile popup has a named close button");
      assert.equal(await page.locator("#conversation-state").innerText(), "Conversation remains open", "conversation stays mounted under the popup");
      await page.getByRole("button", { name: "Close page" }).tap();
      await dialog.waitFor({ state: "detached" });
      await page.waitForFunction(() => document.activeElement?.textContent?.trim() === "same-host report" && history.state?.["ovis:web-panel"] === undefined);
      assert.equal(await reportLink.evaluate((link) => document.activeElement === link), true, "closing returns focus to the report link");
      assert.equal(await page.locator("#conversation-state").innerText(), "Conversation remains open", "closing leaves the conversation intact");

      await reportLink.tap();
      await dialog.waitFor();
      await page.waitForFunction(() => history.state?.["ovis:web-panel"] !== undefined);
      await page.goBack();
      await dialog.waitFor({ state: "detached" });
      assert.equal(await page.locator("#conversation-state").count(), 1, "mobile browser Back closes the popup without navigating away");

      await page.evaluate(() => {
        const under = document.createElement("div");
        under.id = "under-dialog";
        under.setAttribute("role", "dialog");
        document.querySelector("#conversation")!.append(under);
      });
      await reportLink.tap();
      await page.locator(".web-panel-popup").waitFor();
      await page.keyboard.press("Escape");
      await page.locator(".web-panel-popup").waitFor({ state: "detached" });
      assert.equal(await page.locator("#under-dialog").count(), 1, "Escape closes the top report even with a dialog beneath it");
      await page.locator("#under-dialog").evaluate((node) => node.remove());

      const externalPopupPromise = page.waitForEvent("popup");
      await page.getByRole("link", { name: "external page" }).tap();
      const externalPopup = await externalPopupPromise;
      await externalPopup.getByText("External page").waitFor();
      assert.equal(new URL(externalPopup.url()).hostname, "external.example", "other hosts still open in a new tab");
      await externalPopup.close();

      await page.getByRole("button", { name: "Try unsafe URL" }).tap();
      assert.equal(await page.evaluate(() => (window as any).__unsafeOpened), false, "unsafe schemes are refused by the in-app target gate");
      assert.equal(await page.getByRole("dialog").count(), 0, "unsafe schemes do not open an in-app popup");
      console.log("PASS mobile: same-host report opens in a modal, closes with focus/history return, and leaves conversation mounted");
      console.log("PASS mobile: external and unsafe links retain their existing boundaries");
    });

    await withBrowserPage(browser, {
      url: appUrl, width: 1280, height: 800, language: "en", settings: { webLinks: "panel" },
      timeoutMs: 10_000, checkErrors: "desktop fixture has no page errors",
    }, async ({ context: desktop, page }) => {
      // where no pane is in front (scripts/web-panel-split-regression.ts has the page beside one) a wide window shows the popup too
      await page.evaluate(() => history.pushState({ conversation: "kept" }, "", "#conversation"));
      const conversationUrl = page.url();
      const popup = page.getByRole("dialog");
      // armed before the click: the popup's frame is attached before its report commits, later on a busy machine
      const framed = page.waitForEvent("framenavigated", { predicate: (navigated) => navigated !== page.mainFrame() && navigated.url() === reportUrl });
      framed.catch(() => undefined);
      await page.getByRole("link", { name: "same-host report" }).click();
      await popup.waitFor();
      await page.waitForFunction(() => history.state?.["ovis:web-panel"] !== undefined);
      const frame = await framed;
      await frame.getByRole("link", { name: "Details" }).click();
      await frame.waitForURL(`${reportUrl}#details`);
      const entries = await page.evaluate(() => history.length);
      for (const width of [393, 1280, 900, 1280]) {
        await page.setViewportSize({ width, height: 800 });
        await page.evaluate(() => new Promise<void>((resolve) => { requestAnimationFrame(() => requestAnimationFrame(() => resolve())); }));
        assert.equal(await popup.count(), 1, `the popup stays one at ${width}px`);
        assert.equal(frame.url(), `${reportUrl}#details`, `${width}px keeps the same frame and its navigation`);
      }
      assert.equal(await page.evaluate(() => history.length), entries, "a window's width adds no entry");
      await page.getByRole("button", { name: "Close page" }).click();
      await popup.waitFor({ state: "detached" });
      await page.waitForFunction(() => history.state?.conversation === "kept" && history.state?.["ovis:web-panel"] === undefined);
      assert.equal(page.url(), conversationUrl, "Close page goes back to the conversation, past the frame's own entry");
      await page.getByRole("link", { name: "same-host report" }).click();
      await popup.waitFor();
      await page.goBack();
      await popup.waitFor({ state: "detached" });
      assert.equal(page.url(), conversationUrl, "Back closes only the report");
      assert.equal(await page.evaluate(() => history.state?.conversation), "kept", "the existing conversation state is preserved");
      assert.equal(await page.locator("#conversation-state").innerText(), "Conversation remains open", "the conversation survives the popup");

      const reportLink = page.getByRole("link", { name: "same-host report" });
      // Browser-native modifier openings have no page opener; observe the context's new page.
      for (const [modifier, label] of [["Shift", "Shift-click"], ["Control", "Ctrl-click"]] as const) {
        const popupPromise = desktop.waitForEvent("page");
        await reportLink.click({ modifiers: [modifier] });
        const popup = await popupPromise;
        await popup.waitForURL(reportUrl);
        await popup.getByRole("heading", { name: "Report ready" }).waitFor();
        assert.equal(await page.getByRole("dialog").count(), 0, `desktop ${label} opens no popup`);
        await popup.close();
      }
      console.log("PASS desktop: the popup keeps its frame and one entry at any width, closes back to the conversation, and leaves modifier-clicks to the browser");
    });
  });
} finally {
  await appServer?.stop(true);
  await reportServer?.stop(true);
  rmSync(root, { recursive: true, force: true });
}
