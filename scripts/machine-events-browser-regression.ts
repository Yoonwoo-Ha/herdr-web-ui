/** More tabs than a browser's HTTP/1.1 connections per host take machine events over their terminal socket; tests use isolated app state. */
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withLiveBrowser } from "./live-browser-harness.ts";

const TABS = 8;
const previous = process.env["OVIS_MACHINE_EVENTS_WS"];
delete process.env["OVIS_MACHINE_EVENTS_WS"];
try {
  await withLiveBrowser({ tempPrefix: "ovis-machine-browser-", server: { sidecar: false } }, async ({ browser, origin: base }) => {
    const context = await browser.newContext();
    try {
      let sse = 0;
      context.on("request", (request) => { if (new URL(request.url()).pathname === "/api/machines/events") sse++; });
      await context.addInitScript(() => {
        const status = { documents: 0, preference: -1 };
        Object.assign(window, { machineEventTest: status });
        const NativeSocket = window.WebSocket;
        window.WebSocket = class extends NativeSocket {
          constructor(url: string | URL, protocols?: string | string[]) {
            super(url, protocols);
            this.addEventListener("message", (event) => {
              const frame = JSON.parse(String(event.data));
              // a PC that offers notice tells the roster's revision, which the page then reads (machine-events-notify)
              if (frame.type === "machines-changed") status.documents++;
              if (frame.type !== "machine-event") return;
              if (frame.event.type === "machines") status.documents++;
              if (frame.event.type === "preferences") status.preference = frame.event.preferences.revision;
            });
          }
        };
      });
      const pages = [];
      for (let i = 0; i < TABS; i++) {
        const page = await context.newPage(); pages.push(page);
        await page.goto(base, { waitUntil: "domcontentloaded" });
        await page.waitForFunction(() => (window as unknown as { machineEventTest: { documents: number } }).machineEventTest.documents > 0);
      }
      assert.equal(sse, 0, "machine events must not open any HTTP event stream");
      const latencies = await Promise.all(pages.map((page) => page.evaluate(async () => {
        const start = performance.now();
        const response = await fetch("/api/health", { signal: AbortSignal.timeout(10_000) });
        if (!response.ok) throw new Error(`health answered ${response.status}`);
        return performance.now() - start;
      })));
      const change = await context.request.put(base + "/api/preferences", { data: { settings: { language: "ko" } }, headers: { origin: base } });
      assert.equal(change.status(), 200);
      const revision = (await change.json()).revision;
      await Promise.all(pages.map((page) => page.waitForFunction((revision) =>
        (window as unknown as { machineEventTest: { preference: number } }).machineEventTest.preference === revision, revision)));
      const report = { tabs: pages.length, sseRequests: sse, preferenceRevisionDeliveredToAll: revision, healthMaxMs: Math.round(Math.max(...latencies)) };
      console.log(JSON.stringify(report));
      writeFileSync(process.env["MACHINE_EVENTS_REPORT"] ?? join(tmpdir(), "ovis-machine-events-browser-report.json"), JSON.stringify(report, null, 2));
    } finally {
      await context.close();
    }
  });
} finally {
  if (previous === undefined) delete process.env["OVIS_MACHINE_EVENTS_WS"]; else process.env["OVIS_MACHINE_EVENTS_WS"] = previous;
}
