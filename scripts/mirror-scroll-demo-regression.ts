import assert from "node:assert/strict";
import type { Page } from "playwright-core";
import panes from "../apps/web/site/demo/fixtures/panes.json";
import { gotoFirstLoad, waitForFirstLoad } from "./browser-page.ts";
import { withDemoBrowser } from "./demo-browser.ts";
import { appFaces } from "./app-faces.ts";
import { installClock } from "./app-context.ts";
import { shownRows } from "./shown-rows.ts";
import { FLING_STOPPED_MS } from "../apps/web/src/lib/touchFling.ts";

interface Frame { type: string; pane_id?: string; text?: string; mode?: string }
interface MirrorFixture {
  inputs: Frame[];
  offsets: number[];
  reads: number;
  readGate: "armed" | (() => void) | null;
  offset: number;
  sockets: Array<WebSocket & { push(frame: Record<string, unknown>): void }>;
}
declare global { interface Window { mirrorFixture: MirrorFixture } }
type FixtureWindow = Window;

function installMirrorFixture(): void {
  const state: MirrorFixture = { inputs: [], offsets: [], reads: 0, readGate: null, offset: 0, sockets: [] };
  (window as FixtureWindow).mirrorFixture = state;
  const nativeHistory = new URL(location.href).searchParams.get("history") === "native";
  const max = nativeHistory ? 200 : 0;
  const fetchDemo = window.fetch.bind(window);
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.href);
    if (url.pathname !== "/api/pane/scroll") return fetchDemo(input, init);
    if (init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as { offset_from_bottom: number };
      state.offset = Math.max(0, Math.min(max, body.offset_from_bottom));
      state.offsets.push(state.offset);
    } else {
      state.reads++;
      if (state.readGate === "armed") await new Promise<void>((resolve) => { state.readGate = resolve; });
    }
    return new Response(JSON.stringify({ scroll: { offset_from_bottom: state.offset, max_offset_from_bottom: max, viewport_rows: 40 } }), { headers: { "content-type": "application/json" } });
  }) as typeof window.fetch;
  const Demo = window.WebSocket;
  const Recorded = function (url: string | URL, protocols?: string | string[]) {
    const socket = new Demo(url, protocols) as MirrorFixture["sockets"][number];
    state.sockets.push(socket);
    const push = socket.push.bind(socket);
    socket.push = (frame) => {
      if (frame.type === "pane-geometry") push({ ...frame, fixed: true });
      else if (frame.type === "pty-data" && typeof frame.data === "string") {
        if (frame.fixture !== "mirror") return;
        const { fixture: _, ...output } = frame;
        push({ ...output, data: frame.data.replace(/\x1b\[\?(?:1000|1002|1003|1006)[hl]/g, "") });
      }
      else push(frame);
    };
    const send = socket.send.bind(socket);
    socket.send = (raw) => {
      const frame = JSON.parse(String(raw)) as Frame;
      if (["input", "keys", "submit"].includes(frame.type)) state.inputs.push(frame);
      send(raw);
      if (frame.type === "attach") {
        socket.push({ type: "pane-geometry", pane_id: frame.pane_id, cols: 120, rows: 40, fixed: true });
        socket.push({ type: "pty-data", fixture: "mirror", pane_id: frame.pane_id, data: "\x1b[2J\x1b[HMirror transcript fixture\r\n" });
      }
    };
    return socket;
  };
  for (const name of ["CONNECTING", "OPEN", "CLOSING", "CLOSED"] as const) Object.defineProperty(Recorded, name, { value: Demo[name] });
  window.WebSocket = Recorded as unknown as typeof WebSocket;
}

const settled = (page: Page) => page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
const state = (page: Page) => page.evaluate(() => {
  const { inputs, offsets, reads, offset } = (window as FixtureWindow).mirrorFixture;
  return { inputs, offsets, reads, offset };
});

await withDemoBrowser({ tempPrefix: "herdr-mirror-scroll-demo-", afterTransport: `\n<script>(${installMirrorFixture.toString()})()</script>` }, async ({ newContext, baseUrl }) => {
  for (const kind of ["native", "pi", "other"] as const) {
    const pane = kind === "pi" ? panes.cli : kind === "native" ? panes.shell : panes.web;
    const context = await newContext({ viewport: { width: 1280, height: 1200 }, hasTouch: true });
    try {
      await context.addInitScript(() => localStorage.setItem("ovis:settings", JSON.stringify({ language: "en", defaultView: "terminal", terminalInputMode: "direct", terminalWheelSpeed: 2, alertsOn: false })));
      const page = await context.newPage();
      if (kind === "native") await installClock(page);
      page.setDefaultTimeout(10000);
      const waitForStep = async (step: string, action: () => Promise<unknown>): Promise<void> => {
        try { await action(); }
        catch (cause) {
          const diagnosticsMs = 1000;
          let timer: ReturnType<typeof setTimeout> | undefined;
          // This deadline runs outside the renderer: the timed-out page may not answer.
          const deadline = new Promise<string>((resolve) => {
            timer = setTimeout(() => resolve(`unavailable (page did not answer within ${diagnosticsMs} ms)`), diagnosticsMs);
          });
          const snapshot = page.evaluate(() => {
            const fixture = window.mirrorFixture;
            return {
              connected: !!document.querySelector(".conn-live"),
              viewport: { width: innerWidth, height: innerHeight },
              fonts: { status: document.fonts.status, loaded: [...document.fonts].filter(face => face.status === "loaded").map(face => face.family) },
              drawer: { open: document.getElementById("workspace-drawer")?.classList.contains("is-open"), modal: document.getElementById("workspace-drawer")?.getAttribute("aria-modal") },
              fixture: fixture ? { reads: fixture.reads, offset: fixture.offset, offsets: fixture.offsets, inputs: fixture.inputs,
                sockets: fixture.sockets.map(socket => ({ readyState: socket.readyState, url: socket.url })) } : null,
              panes: [...document.querySelectorAll<HTMLElement>(".pane-terminal")].map(host => ({
                pane: host.closest("[data-layout-pane]")?.getAttribute("data-layout-pane"),
                current: !!host.closest(".pane-frame.is-current"),
                adopted: host.hasAttribute("data-adopted-grid"),
                overflow: { x: getComputedStyle(host).overflowX, y: getComputedStyle(host).overflowY, inlineX: host.style.overflowX, inlineY: host.style.overflowY },
                inert: host.closest("[inert]") !== null,
                wheelHit: (() => {
                  const box = host.getBoundingClientRect();
                  const hit = document.elementFromPoint(box.x + box.width / 2, box.y + 100);
                  return { inside: hit !== null && host.contains(hit), tag: hit?.tagName, className: hit?.className };
                })(),
                scrollTop: host.scrollTop, scrollLeft: host.scrollLeft,
                scrollHeight: host.scrollHeight, clientHeight: host.clientHeight,
                localPanStart: host.textContent?.includes("LOCAL-PAN-START"),
                localPanChanged: host.textContent?.includes("LOCAL-PAN-CHANGED"),
              })),
            };
          }).then(value => JSON.stringify(value))
            .catch(error => JSON.stringify({ diagnosticsError: error instanceof Error ? error.message : String(error) }));
          const observed = await Promise.race([snapshot, deadline]).finally(() => clearTimeout(timer));
          const error = new Error(
            `${kind}: ${step}: ${cause instanceof Error ? cause.message : String(cause)}; observed=${observed}`,
            { cause },
          );
          // The browser lane recognizes TimeoutError when extracting its failure summary.
          if (cause instanceof Error) error.name = cause.name;
          throw error;
        }
      };
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await gotoFirstLoad(page, `${baseUrl}?pane=${encodeURIComponent(pane)}&view=terminal&history=${kind}`);
      await waitForStep("connection live", () => waitForFirstLoad(page));
      await waitForStep("app fonts loaded", () => appFaces(page));
      await waitForStep("initial scroll metrics read", () => page.waitForFunction(() => (window as FixtureWindow).mirrorFixture.reads > 0));
      await waitForStep("fixed grid adopted", () => page.locator(".pane-frame.is-current .pane-terminal[data-adopted-grid]").waitFor());
      await settled(page);
      const terminal = page.locator(".pane-frame.is-current .pane-terminal");
      const box = await terminal.boundingBox();
      assert.ok(box);
      // the 40-row grid must fit its pane here, or the wheel pans it locally instead (taller fonts need the height)
      assert.ok(await terminal.evaluate((node) => node.scrollHeight <= node.clientHeight + 1), "the desktop grid fits its pane");
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 3);
      await page.mouse.wheel(0, -120);
      if (kind === "native") {
        await waitForStep("native wheel up reaches offset 6", () => page.waitForFunction(() => (window as FixtureWindow).mirrorFixture.offset === 6));
        assert.deepEqual((await state(page)).inputs, [], "native history never sends typing");
        await page.mouse.wheel(0, 120);
        await waitForStep("native wheel down reaches offset 0", () => page.waitForFunction(() => (window as FixtureWindow).mirrorFixture.offset === 0));
      } else {
        // a mirror carries no mouse modes: nothing says the program reads wheel reports, Pi's included
        await settled(page);
        assert.deepEqual((await state(page)).inputs, [], `${kind}: a program's own screen receives no guessed input`);
      }

      await page.setViewportSize({ width: 390, height: 1200 });
      await settled(page);
      assert.ok(await terminal.evaluate((node) => node.scrollHeight <= node.clientHeight + 1), "the phone-width grid fits vertically for native touch history");
      const phoneBox = await terminal.boundingBox();
      assert.ok(phoneBox);
      const cdp = await context.newCDPSession(page);
      const x = phoneBox.x + phoneBox.width / 2, y = phoneBox.y + phoneBox.height / 3;
      if (kind === "native") {
        // Hold a read that started before new output. The first read eligible to answer the swipe
        // then starts late, as when the renderer or its bridge stalls after a phone-width re-attach.
        await page.evaluate(() => { window.mirrorFixture.readGate = "armed"; });
        await waitForStep("pre-output scroll read is in flight", () => page.waitForFunction(() => typeof window.mirrorFixture.readGate === "function"));
        await page.evaluate((paneId) => window.mirrorFixture.sockets.at(-1)?.push({
          type: "pty-data", fixture: "mirror", pane_id: paneId, data: "\x1b[HOutput overtook scroll metrics\r\n",
        }), pane);
        await waitForStep("new output is rendered", () => page.waitForFunction((rows) => document.querySelector(rows)?.textContent?.includes("Output overtook scroll metrics"), shownRows()));
        await page.clock.setSystemTime(await page.evaluate(() => Date.now()) + 1_500);
      }
      const beforeTouch = await state(page);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y + 150 }] });
      if (kind === "native") {
        assert.deepEqual((await state(page)).offsets, beforeTouch.offsets, "stale metrics do not move history");
        await page.clock.setSystemTime(await page.evaluate(() => Date.now()) + 1_500);
        await page.evaluate(() => {
          const fixture = window.mirrorFixture;
          const release = fixture.readGate;
          if (typeof release !== "function") throw new Error("no pending scroll read to release");
          fixture.readGate = null;
          release();
        });
        await waitForStep(`native phone touch increases offset from ${beforeTouch.offset}`, () => page.waitForFunction((offset) => (window as FixtureWindow).mirrorFixture.offset > offset, beforeTouch.offset));
      }
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      if (kind === "native") {
        assert.ok((await state(page)).offset > beforeTouch.offset, "positive vertical touch still scrolls native history");
        assert.deepEqual((await state(page)).inputs, beforeTouch.inputs, "touch on native history never sends typing");
      } else {
        await settled(page);
        assert.deepEqual((await state(page)).inputs, [], "touch also leaves unknown applications alone");
      }
      await page.waitForFunction(() => document.querySelector("[data-touch-fling]") === null, undefined, { polling: 50, timeout: 15_000 });
      await settled(page);

      const touchGesture = async (dx: number, dy: number): Promise<void> => {
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
        if (dx !== 0 || dy !== 0) {
          await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x + dx, y: y + dy }] });
          const moved = await page.evaluate(() => performance.now());
          await page.waitForFunction(([at, still]) => performance.now() - at > still, [moved, FLING_STOPPED_MS * 2] as const, { polling: 10 });
        }
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        await settled(page);
      };
      const assertNoTouchScroll = async (dx: number, dy: number, label: string): Promise<void> => {
        const before = await state(page);
        await touchGesture(dx, dy);
        const after = await state(page);
        assert.deepEqual(after.offsets, before.offsets, `${label} sends no scroll POST`);
        assert.deepEqual(after.inputs, before.inputs, `${label} sends no application input`);
      };
      const shortMove = await terminal.evaluate((node) => node.querySelector<HTMLElement>(".xterm-screen")!.getBoundingClientRect().height / 40 * 1.5 - 1);
      assert.ok(shortMove > 0, "the touch fixture has a measurable sub-half-step drag");
      await assertNoTouchScroll(0, 0, "unmoved touch");
      const originalOverflow = await terminal.evaluate((node) => ["overflow-x", "overflow-y"].map((property) => [
        (node as HTMLElement).style.getPropertyValue(property), (node as HTMLElement).style.getPropertyPriority(property),
      ]));
      await assertNoTouchScroll(80, 0, "horizontal swipe");
      // Interior horizontal strokes now open the phone drawer. Finish that independent
      // gesture before testing terminal pans: an open modal correctly makes its pane inert.
      assert.equal(await page.locator("#workspace-drawer").getAttribute("aria-modal"), "true", "the horizontal stroke opens the phone drawer without terminal input");
      assert.deepEqual(await terminal.evaluate((node) => ["overflow-x", "overflow-y"].map((property) => [
        (node as HTMLElement).style.getPropertyValue(property), (node as HTMLElement).style.getPropertyPriority(property),
      ])), originalOverflow, "lifting the drawer stroke restores the terminal's inline overflow");
      await page.keyboard.press("Escape");
      await waitForStep("horizontal drawer closed before terminal pans", () => page.waitForFunction(() => {
        const drawer = document.getElementById("workspace-drawer")!;
        return !drawer.classList.contains("is-open") && drawer.getBoundingClientRect().right <= 0.5;
      }));
      assert.equal(await terminal.evaluate((node) => node.closest("[inert]") !== null), false, "the terminal is interactive again after closing the drawer");
      await assertNoTouchScroll(0, shortMove, "below-half-step vertical move");
      if (kind === "native") {
        // A quick swipe with its own timestamps, so its lift always lands in time to glide.
        const glide = (direction: 1 | -1) => terminal.evaluate((node, { x, y, direction }) => {
          const origin = document.elementFromPoint(x, y);
          if (!origin || !node.contains(origin)) throw new Error("no touch origin on the mirror");
          let at = performance.now();
          const emit = (type: string, dy: number) => {
            const touch = new Touch({ identifier: 2, target: origin, clientX: x, clientY: y + dy });
            const event = new TouchEvent(type, { bubbles: true, cancelable: true, touches: type === "touchend" ? [] : [touch], changedTouches: [touch] });
            Object.defineProperty(event, "timeStamp", { value: at });
            origin.dispatchEvent(event);
          };
          emit("touchstart", 0);
          for (let n = 1; n <= 10; n++) { at += 8; emit("touchmove", direction * n * 25); }
          at += 4;
          emit("touchend", direction * 250);
          return node.hasAttribute("data-touch-fling");
        }, { x, y: direction > 0 ? y : y + 250, direction });
        const clicks = () => terminal.evaluate((node) => Number(node.dataset["testClicks"] ?? 0));
        const handledEnds = () => terminal.evaluate((node) => Number(node.dataset["testHandledEnds"] ?? 0));
        await terminal.evaluate((node) => {
          node.addEventListener("click", () => { node.dataset["testClicks"] = String(Number(node.dataset["testClicks"] ?? 0) + 1); }, true);
          // a handled touchend counts even where a listener also stops it before it reaches the page
          const prevent = TouchEvent.prototype.preventDefault;
          TouchEvent.prototype.preventDefault = function (this: TouchEvent) {
            if (this.type === "touchend") node.dataset["testHandledEnds"] = String(Number(node.dataset["testHandledEnds"] ?? 0) + 1);
            prevent.call(this);
          };
          (document.activeElement as HTMLElement | null)?.blur();
        });
        assert.ok(await glide(1), "a quick swipe on the mirror glides");
        const focused = await page.evaluate(() => document.activeElement?.className ?? null);
        const endsBefore = await handledEnds();
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        await settled(page);
        assert.equal(await terminal.evaluate((node) => node.hasAttribute("data-touch-fling")), false, "a tap stops the glide");
        assert.equal(await clicks(), 0, "the tap that stops a glide is not a click on the terminal");
        assert.equal(await page.evaluate(() => document.activeElement?.className ?? null), focused, "the tap that stops a glide does not focus the terminal");
        // Chrome on Android raises the keyboard of a focused field (the terminal's, kept after Back put the keyboard
        // away) for every touchend a page handles: the stopping touch is taken at its start
        assert.equal(await handledEnds(), endsBefore, "the tap that stops a glide leaves its touchend to the browser");
        await waitForStep("stopped glide's writes settle", () => page.waitForFunction(() => !document.querySelector("[data-touch-fling]")));
        // the next swipe started while the text still glides (scrolling on and on) is the browser's at its end too
        assert.ok(await glide(-1), "a quick swipe back glides");
        const endsBeforeSwipe = await handledEnds();
        assert.ok(await glide(-1), "a swipe started mid-glide glides on");
        assert.equal(await handledEnds(), endsBeforeSwipe, "a swipe started mid-glide leaves its touchend to the browser");
        await waitForStep("swipe over a glide settles", () => page.waitForFunction(() => !document.querySelector("[data-touch-fling]")));

        // A page put away mid-glide, then shown again, does not glide on.
        assert.ok(await glide(-1), "a quick swipe back glides");
        await page.evaluate(() => {
          Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
          Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
          document.dispatchEvent(new Event("visibilitychange"));
        });
        await cdp.send("Page.setWebLifecycleState", { state: "frozen" });
        await cdp.send("Page.setWebLifecycleState", { state: "active" });
        // the writes already sent before the page went away land while it is still hidden
        for (let n = 0; n < 5; n++) await settled(page);
        const shownOffsets = await page.evaluate(() => {
          delete (document as { visibilityState?: unknown }).visibilityState;
          delete (document as { hidden?: unknown }).hidden;
          document.dispatchEvent(new Event("visibilitychange"));
          return (window as FixtureWindow).mirrorFixture.offsets.length;
        });
        for (let n = 0; n < 10; n++) await settled(page);
        assert.equal(await terminal.evaluate((node) => node.hasAttribute("data-touch-fling")), false, "hiding the page ends the glide");
        assert.equal((await state(page)).offsets.length, shownOffsets, "a glide does not scroll on after the page is shown again");
        console.log("PASS a tap that stops a mirror glide is not a click, and a page put away mid-glide does not glide on");
      }
      await cdp.detach();

      await page.evaluate((paneId) => (window as FixtureWindow).mirrorFixture.sockets.at(-1)!.push({
        type: "pty-data", fixture: "mirror", pane_id: paneId, data: "\x1b[40;1H\x1b[2KLOCAL-PAN-START",
      }), pane);
      await waitForStep("local pan start frame rendered", () => page.waitForFunction((rows) => document.querySelector(rows)?.textContent?.includes("LOCAL-PAN-START"), shownRows()));
      await terminal.evaluate((node: HTMLElement) => { node.style.height = "200px"; node.style.maxHeight = "200px"; node.style.flex = "none"; node.scrollTop = 80; });
      // ResizeObserver follows the cursor after its resize debounce, not after two paint frames.
      // Wait for that adjustment before placing the grid between its local edges for the wheel.
      await waitForStep("resize follows cursor away from scrollTop 80", () => page.waitForFunction(() => document.querySelector<HTMLElement>(".pane-frame.is-current .pane-terminal")!.scrollTop !== 80));
      await terminal.evaluate((node) => { node.scrollTop = 80; });
      assert.equal(await terminal.evaluate((node) => node.scrollTop), 80, "the oversized grid starts between its local edges");
      const beforePan = await state(page);
      const panBox = await terminal.boundingBox();
      assert.ok(panBox);
      const panPoint = { x: panBox.x + panBox.width / 2, y: panBox.y + 100 };
      assert.equal(await terminal.evaluate((node, point) => {
        const hit = document.elementFromPoint(point.x, point.y);
        return hit !== null && node.contains(hit);
      }, panPoint), true, "the local-pan wheel point hits the terminal, not a covering drawer");
      await page.mouse.move(panPoint.x, panPoint.y);
      await page.mouse.wheel(0, -30);
      await waitForStep("local wheel pans above scrollTop 80", () => page.waitForFunction(() => document.querySelector<HTMLElement>(".pane-frame.is-current .pane-terminal")!.scrollTop < 80));
      assert.deepEqual((await state(page)).inputs, beforePan.inputs, "local wheel pan sends no application input");
      assert.deepEqual((await state(page)).offsets, beforePan.offsets, "local wheel pan leaves shared history alone");
      const pannedTop = await terminal.evaluate((node) => node.scrollTop);
      await page.evaluate((paneId) => (window as FixtureWindow).mirrorFixture.sockets.at(-1)!.push({
        type: "pty-data", fixture: "mirror", pane_id: paneId, data: "\x1b[40;1H\x1b[2KLOCAL-PAN-CHANGED",
      }), pane);
      await waitForStep("local pan changed frame rendered", () => page.waitForFunction((rows) => document.querySelector(rows)?.textContent?.includes("LOCAL-PAN-CHANGED"), shownRows()));
      assert.equal(await terminal.evaluate((node) => node.scrollTop), pannedTop, "new output at the last row preserves the locally panned grid");
      assert.deepEqual((await state(page)).inputs, beforePan.inputs, "new mirror output sends no application input");
      assert.deepEqual((await state(page)).offsets, beforePan.offsets, "new mirror output does not request shared history scrolling");

      if (kind === "native") {
        // Keep a single finger down: history → local pan → history again. The last two history
        // movements are fast, but together cover less than the 8 CSS px needed for a fling.
        const result = await terminal.evaluate((node) => {
          const rect = node.getBoundingClientRect();
          const x = rect.left + rect.width / 2;
          const y = rect.top + 40;
          const origin = document.elementFromPoint(x, y);
          if (!origin || !node.contains(origin)) throw new Error("no touch origin on the mirror");
          node.scrollTop = 0;
          const emit = (type: string, dy: number, timestamp: number) => {
            const touch = new Touch({ identifier: 1, target: origin, clientX: x, clientY: y + dy });
            const touches = type === "touchend" ? [] : [touch];
            const event = new TouchEvent(type, { bubbles: true, cancelable: true, touches, changedTouches: [touch] });
            Object.defineProperty(event, "timeStamp", { value: timestamp });
            origin.dispatchEvent(event);
          };
          emit("touchstart", 0, 100);
          emit("touchmove", 60, 115); // at the top, scroll shared history
          emit("touchmove", 0, 130); // pan down into the fixed grid
          const panned = node.scrollTop;
          emit("touchmove", 60, 145); // pan back to the top
          const edge = node.scrollTop;
          emit("touchmove", 63, 150);
          emit("touchmove", 66, 155);
          emit("touchend", 66, 160);
          return { panned, edge, gliding: node.hasAttribute("data-touch-fling") };
        });
        assert.ok(result.panned > 0 && result.edge === 0, `the stroke panned and reached its edge (${JSON.stringify(result)})`);
        assert.equal(result.gliding, false, "pre-pan history travel does not turn post-pan jitter into a fling");
        console.log("PASS a mirror stroke that pans then returns to history earns its own fling");
      }

      // A mirrored observer can pan its grid, but never changes the shared viewport or types.
      await page.evaluate(() => (window as FixtureWindow).mirrorFixture.sockets.at(-1)!.send(JSON.stringify({ type: "role", mode: "observe" })));
      await settled(page);
      const beforeObserve = await state(page);
      await terminal.dispatchEvent("wheel", { deltaY: -120, bubbles: true, cancelable: true });
      await settled(page);
      const observed = await state(page);
      assert.deepEqual(observed.inputs, beforeObserve.inputs, "observe wheel cannot send input");
      assert.deepEqual(observed.offsets, beforeObserve.offsets, "observe wheel cannot scroll the shared pane");
      assert.deepEqual(errors, []);
      console.log(`PASS mirror scroll: ${kind}, desktop wheel, phone touch, observe gate`);
    } finally { await context.close(); }
  }
});
