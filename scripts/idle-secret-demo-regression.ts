/**
 * A password typed at a masked prompt on a tab that let its pane go while idle (Settings → Use alongside herdr's own
 * window) is never held for review: not in a draft on screen, not in the browser's storage. Either the key takes the
 * pane back with an attach that another app's hold keeps from taking input, or the connection drops first and the key
 * is typed while it is down; either way what it carried is told as not sent. The prompt comes in a watched frame whose parse is done but whose callback has not run yet (the
 * test-hook build's holdParsed): on a slow device that is the moment a key can come. Runs the real client on the
 * demo's fixture transport: no herdr, no user state, loopback only.
 */
import assert from "node:assert/strict";
import panes from "../apps/web/site/demo/fixtures/panes.json";
import { gotoFirstLoad } from "./browser-page.ts";
import { withDemoBrowser } from "./demo-browser.ts";
import { shownRows } from "./shown-rows.ts";

interface Frame { type: string; pane_id?: string; [key: string]: unknown }
interface IdleQa { sent: Frame[]; sockets: Array<WebSocket & { push(frame: Frame): void }>; keepWatch: boolean; holdAttach: boolean }
declare global { interface Window { idleQa: IdleQa } }

const PANE = panes.shell;
const SECRET = "hunter2";

// the demo's bridge offers no watch, ends one at once and answers an attach with the pane: here it offers one, the
// page keeps watching, and an attach while holdAttach is set stays unanswered for the test to answer as another
// app's hold does
const RECORDER = `<script>(() => {
  const Demo = window.WebSocket;
  const qa = window.idleQa = { sent: [], sockets: [], keepWatch: false, holdAttach: false };
  const Recorded = function (url, protocols) {
    const socket = new Demo(url, protocols);
    qa.sockets.push(socket);
    const push = socket.push.bind(socket);
    socket.push = (frame) => {
      if (qa.keepWatch && frame.type === "watch-end") return;
      push(frame.type === "snapshot" && Array.isArray(frame.features) ? { ...frame, features: [...frame.features, "watch"] } : frame);
    };
    const send = socket.send.bind(socket);
    socket.send = (raw) => {
      let frame = null;
      try { frame = JSON.parse(String(raw)); } catch {}
      if (frame !== null) qa.sent.push(frame);
      if (frame !== null && frame.type === "attach" && qa.holdAttach) return;
      send(raw);
    };
    return socket;
  };
  for (const name of ["CONNECTING", "OPEN", "CLOSING", "CLOSED"]) Object.defineProperty(Recorded, name, { value: Demo[name] });
  window.WebSocket = Recorded;
})();</script>`;

await withDemoBrowser({ tempPrefix: "ovis-idle-secret-", prefix: "/", afterTransport: RECORDER }, async ({ newContext, baseUrl }) => {
  for (const ending of ["held attach", "connection lost"] as const) {
    const context = await newContext({ viewport: { width: 1000, height: 700 } });
    try {
      await context.addInitScript((pane) => {
        localStorage.setItem("ovis:settings", JSON.stringify({ language: "en", defaultView: "terminal", releasePaneAway: true }));
        localStorage.setItem(`ovis:view:${pane}`, "terminal");
        Object.defineProperty(document, "hasFocus", { configurable: true, value: () => true });
      }, PANE);
      const page = await context.newPage();
      page.setDefaultTimeout(10_000);
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.clock.install();
      await gotoFirstLoad(page, `${baseUrl}?pane=${encodeURIComponent(PANE)}&view=terminal`, { waitFor: ".conn-live", state: "attached" });
      await page.locator(shownRows(".pane-frame.is-current")).waitFor();
      await page.waitForFunction((pane) => window.idleQa.sent.some((frame) => frame.type === "attach" && frame.pane_id === pane), PANE);
      const sentOf = (type: string): Promise<number> => page.evaluate((kind) => window.idleQa.sent.filter((frame) => frame.type === kind).length, type);
      const holdParsed = (hold: boolean): Promise<void> => page.locator(".pane-frame.is-current .pane-terminal")
        .evaluate((host, on) => (host as HTMLElement & { holdParsed(hold: boolean): void }).holdParsed(on), hold);

      // 10 s with no key or click in the pane: the tab lets the pane go and watches it
      await page.evaluate(() => { window.idleQa.keepWatch = true; window.idleQa.holdAttach = true; });
      await page.clock.pauseAt(await page.evaluate(() => Date.now()) + 1_000);
      await page.clock.runFor(11_000);
      await page.waitForFunction(() => window.idleQa.sent.some((frame) => frame.type === "watch"));
      await page.getByText("View only while you are not typing here", { exact: false }).waitFor();

      // the masked prompt arrives in a watched frame; its parse is done (on screen) while its callback is held
      await holdParsed(true);
      await page.evaluate((pane) => window.idleQa.sockets.at(-1)!.push({ type: "watch-data", pane_id: pane, data: "\r\nPassword: " }), PANE);
      const drawn = (): Promise<boolean> => page.evaluate((rows) => document.querySelector(rows)?.textContent?.includes("Password:") ?? false, shownRows(".pane-frame.is-current"));
      const deadline = Date.now() + 10_000;
      while (!(await drawn()) && Date.now() < deadline) await page.clock.runFor(100);
      assert.ok(await drawn(), `${ending}: the masked prompt is on the watched screen`);

      const typedFrom = await page.evaluate(() => window.idleQa.sent.length);
      if (ending === "held attach") {
        const attaches = await sentOf("attach");
        await page.locator(".pane-frame.is-current .xterm-helper-textarea").focus();
        await page.keyboard.type(SECRET);
        await page.waitForFunction((before) => window.idleQa.sent.filter((frame) => frame.type === "attach").length > before, attaches);
        await page.evaluate((pane) => window.idleQa.sockets.at(-1)!.push({ type: "error", code: "attach_held", pane_id: pane, message: "Another app has this pane open." }), PANE);
        await page.getByText("Another app has this pane open.", { exact: false }).first().waitFor();
        // the keys' wait for the attach (RESUME_INPUT_WAIT_MS) runs out: whatever they were held as is decided now
        await page.clock.runFor(5_100);
      } else {
        // the connection drops while the frame's callback is pending; the clock holds its reconnect back while the key is typed
        await page.evaluate(() => window.idleQa.sockets.at(-1)!.close());
        await page.waitForFunction(() => window.idleQa.sockets.at(-1)!.readyState === WebSocket.CLOSED);
        await page.locator(".pane-frame.is-current .xterm-helper-textarea").focus();
        await page.keyboard.type(SECRET);
      }
      const held = page.locator(".draft-text");
      await held.or(page.getByText("a password is never held for later", { exact: false })).first().waitFor();
      assert.equal(await held.count(), 0, `${ending}: a key typed at the masked prompt is never held for review`);
      await page.getByText("a password is never held for later", { exact: false }).first().waitFor();
      assert.equal(await page.evaluate((secret) => document.body.innerText.includes(secret), SECRET), false, `${ending}: the password is nowhere on screen`);
      assert.deepEqual(await page.evaluate((secret) => Object.keys(localStorage).filter((key) => (localStorage.getItem(key) ?? "").includes(secret)), SECRET), [],
        `${ending}: the password is in no stored record`);
      assert.deepEqual(await page.evaluate((from) => window.idleQa.sent.slice(from).filter((frame) => frame.type === "input" || frame.type === "keys" || frame.type === "secret").map((frame) => frame.type), typedFrom), [],
        `${ending}: no key of the password went out`);
      await holdParsed(false);
      assert.deepEqual(errors, []);
      console.log(`PASS ${ending}: a password typed at a masked prompt on an idle tab, while its frame's callback is pending, is never held or stored`);
    } finally { await context.close(); }
  }
});
