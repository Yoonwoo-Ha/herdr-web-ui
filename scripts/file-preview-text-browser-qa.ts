import assert from "node:assert/strict";
import { serveStatic } from "../server/static.ts";
import { withViteFixtureBrowser } from "./fixture-browser-harness.ts";

const policy = (await serveStatic("/")).headers.get("content-security-policy");
assert.ok(policy, "build the app before its enforcing CSP regression");
const timers = new Set<ReturnType<typeof setTimeout>>();
const delayed = (fn: () => void, ms: number) => { const timer = setTimeout(() => { timers.delete(timer); fn(); }, ms); timers.add(timer); };

try {
  await withViteFixtureBrowser({
    tempPrefix: "herdr-text-preview-",
    fixture: "scripts/file-preview-text-fixture.tsx",
    headers: { "content-security-policy": policy },
    fetch(_request, url) {
      const path = url.searchParams.get("path");
      if (url.pathname === "/api/fs/stat") return Response.json({ path, name: path, kind: "text", size: 3, mime: "text/plain", modified: "2026-01-01T00:00:00Z" });
      if (url.pathname === "/api/fs/file") {
        if (path === "error") return new Response("PRIVATE ERROR BODY", { status: 401 });
        if (path === "large") return new Response("x".repeat(300_000));
        if (path === "headers") return new Promise<Response>((resolve) => delayed(() => resolve(new Response("LATE HEADER")), 7_000));
        if (path === "body" || path === "close") return new Response(new ReadableStream({ start(controller) {
          controller.enqueue(new TextEncoder().encode("partial"));
          delayed(() => { try { controller.enqueue(new TextEncoder().encode("LATE BODY")); controller.close(); } catch {} }, 7_000);
        } }));
        return new Response("한글 complete");
      }
      return null;
    },
  }, async ({ evidence, openPage, shot }) => {
    const cancelled: string[] = [];
    await openPage({
      language: "en", timeoutMs: 10_000, checkErrors: true,
      beforeGoto: async (page) => { page.on("requestfailed", (request) => cancelled.push(request.url())); },
    }, async ({ page }) => {
      const open = async (path: string) => { await page.evaluate((path) => window.previewQA.open(path), path); await page.getByRole("dialog").waitFor(); };
      await open("error");
      // a 401 says what to do about it (lib/fileFailure.ts), never the body it came with
      await page.getByRole("alert").filter({ hasText: "Pair this browser again to open the file." }).waitFor();
      assert.equal(await page.locator(".file-viewer-text").count(), 0);
      assert.ok(!(await page.locator("body").innerText()).includes("PRIVATE ERROR BODY"));
      await open("large"); await page.locator(".file-viewer-text").waitFor();
      assert.equal((await page.locator(".file-viewer-text").textContent())?.length, 256 * 1024);
      await page.getByText("Only part of this file is shown. Download it to read the rest.", { exact: true }).waitFor();
      if (evidence) {
        await page.setViewportSize({ width: 390, height: 844 });
        await page.getByText("Only part of this file is shown. Download it to read the rest.", { exact: true }).scrollIntoViewIfNeeded();
        await shot(page, "text-preview-mobile.png");
      }
      {
        const start = performance.now(); await open("headers");
        await page.getByRole("alert").filter({ hasText: "The file request timed out. Reopen it to try again." }).waitFor();
        assert.ok(performance.now() - start < 6_500, "headers has a bounded deadline");
        assert.equal(await page.locator(".file-viewer-text").count(), 0);
      }
      {
        const start = performance.now(); await open("body");
        await page.getByText("Only part of this file is shown. Download it to read the rest.", { exact: true }).waitFor();
        assert.ok(performance.now() - start < 6_500, "body has a bounded deadline");
        assert.equal(await page.locator(".file-viewer-text").textContent(), "partial");
        assert.ok(!(await page.locator("body").innerText()).includes("LATE BODY"));
      }
      const closingResponse = page.waitForResponse((response) => new URL(response.url()).searchParams.get("path") === "close");
      await open("close");
      await closingResponse;
      await page.getByRole("button", { name: "Close file", exact: true }).click();
      await page.getByRole("dialog").waitFor({ state: "detached" });
      await open("good"); await page.getByText("한글 complete", { exact: true }).waitFor();
      await page.waitForFunction(() => document.querySelector(".file-viewer-text")?.textContent === "한글 complete");
      assert.ok(cancelled.some((url) => new URL(url).searchParams.get("path") === "close"), "closing aborts the active response");
      console.log("text preview: browser OK (HTTP errors, ignored Range and stale stat, UTF-8, header deadline, stalled body kept as a cut prefix, close-abort and recovery)");
    });
  });
} finally {
  for (const timer of timers) clearTimeout(timer);
}
