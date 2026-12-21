/**
 * A herdr-core server's terminal history (#2663): its `terminal-history` feature keeps the scrollback in
 * the terminal, so the wheel and a phone's swipe scroll back through the history its attach replays first, a
 * replay erases the last one's instead of doubling it, and nothing is typed to the program. herdr's
 * own server keeps none (its TUI does).
 */
import assert from "node:assert/strict";
import { join } from "node:path";
import type { Page } from "playwright-core";
import panes from "../apps/web/site/demo/fixtures/panes.json";
import { withDemoBrowser } from "./demo-browser.ts";
import { appFaces } from "./app-faces.ts";
import { CLEAR_HISTORY } from "../apps/host/herdr-core/attach-session.ts";
import { SUPPORTED_ENTRIES } from "../apps/web/src/lib/themes.generated.ts";
import { openLens } from "./header-lens.ts";

interface Frame { type: string; pane_id?: string; data?: string; features?: string[] }
interface HistoryFixture {
  inputs: Frame[];
  replay(): void;
  /** the pty taken to another device's grid, as the server tells a viewer that does not drive it */
  geometry(cols: number, rows: number): void;
  output(data: string): void;
}
declare global { interface Window { historyFixture: HistoryFixture } }

function installHistoryFixture(clearHistory: string): void {
  const query = new URL(location.href).searchParams;
  const core = query.get("server") === "core";
  const copy = query.get("copy");
  if (copy !== null) {
    const fetch = window.fetch.bind(window);
    window.fetch = Object.assign((input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href);
      return url.pathname === "/api/herdr-ui" ? Promise.resolve(Response.json({ copy_on_select: copy === "on" })) : fetch(input, init);
    }, fetch);
  }
  const lines = Array.from({ length: 300 }, (_, index) => `HIST-${String(index + 1).padStart(3, "0")}${index === 298 ? " 한글ABC" : ""}`);
  const stream = `${clearHistory}${lines.join("\r\n")}`;
  const sockets: Array<WebSocket & { push(frame: Record<string, unknown>): void }> = [];
  let pane: string | null = null;
  // a server lists its features before any pane's bytes; the demo lists them in its snapshot, after
  let featured = false;
  let waiting: (() => void) | null = null;
  const state: HistoryFixture = {
    inputs: [],
    replay: () => { for (const socket of sockets) if (pane) socket.push({ type: "pty-data", fixture: "history", pane_id: pane, data: stream }); },
    geometry: (cols, rows) => { for (const socket of sockets) if (pane) socket.push({ type: "pane-geometry", pane_id: pane, cols, rows }); },
    output: (data) => { for (const socket of sockets) if (pane) socket.push({ type: "pty-data", fixture: "history", pane_id: pane, data }); },
  };
  window.historyFixture = state;
  const Demo = window.WebSocket;
  const Recorded = function (url: string | URL, protocols?: string | string[]) {
    const socket = new Demo(url, protocols) as (typeof sockets)[number];
    sockets.push(socket);
    const push = socket.push.bind(socket);
    socket.push = (frame) => {
      if ((frame.type === "snapshot" || frame.type === "features") && Array.isArray(frame.features) && core) {
        push({ ...frame, features: [...(frame.features as string[]), "terminal-history"] });
      } else if (frame.type === "snapshot" || frame.type === "features") push(frame);
      else if (frame.type === "pty-data") {
        // the demo's own recording would move the screen under the test
        if (frame.fixture !== "history") return;
        const { fixture: _, ...output } = frame;
        push(output);
      } else push(frame);
      if (frame.type === "snapshot" || frame.type === "features") {
        featured = true;
        waiting?.();
        waiting = null;
      }
    };
    const send = socket.send.bind(socket);
    socket.send = (raw) => {
      const frame = JSON.parse(String(raw)) as Frame;
      if (["input", "keys", "submit"].includes(frame.type)) state.inputs.push(frame);
      send(raw);
      if (frame.type === "attach" && frame.pane_id) {
        pane = frame.pane_id;
        const paint = () => socket.push({ type: "pty-data", fixture: "history", pane_id: frame.pane_id, data: stream });
        if (featured) paint();
        else waiting = paint;
      }
    };
    return socket;
  };
  for (const name of ["CONNECTING", "OPEN", "CLOSING", "CLOSED"] as const) Object.defineProperty(Recorded, name, { value: Demo[name] });
  window.WebSocket = Recorded as unknown as typeof WebSocket;
}

/** the rows libghostty draws for the pane */
const drawn = (page: Page) => page.evaluate(() => {
  const host = document.querySelector<HTMLElement>(".pane-frame.is-current .pane-terminal");
  const rows = host?.querySelectorAll(".ghostty-row") ?? [];
  return [...rows].map((row) => row.textContent ?? "");
});
const topShown = async (page: Page) => Math.min(...(await drawn(page)).flatMap((row) => /HIST-(\d{3})/.exec(row)?.[1] ?? []).map(Number));
const showsNewest = (page: Page) => page.waitForFunction(() => {
  const host = document.querySelector<HTMLElement>(".pane-frame.is-current .pane-terminal");
  const rows = host?.querySelectorAll(".ghostty-row") ?? [];
  return [...rows].some((row) => row.textContent?.includes("HIST-300"));
});
const settled = (page: Page) => page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
interface History { scrollback: number; length: number; viewportY: number; baseY: number }
const history = (page: Page) => page.evaluate(() => {
  const host = document.querySelector(".pane-frame.is-current .pane-terminal") as (HTMLElement & { outputProbe?: () => { history: History } }) | null;
  return host?.outputProbe?.().history ?? null;
});
const scrolledAbove = async (page: Page, viewportY: number, at: { x: number; y: number }, step: string): Promise<void> => {
  try {
    await page.waitForFunction((last) => {
      const host = document.querySelector(".pane-frame.is-current .pane-terminal") as (HTMLElement & { outputProbe?: () => { history: History } }) | null;
      const now = host?.outputProbe?.().history;
      return now !== undefined && now.viewportY < last;
    }, viewportY, { timeout: 5000 });
  } catch (cause) {
    const seen = await page.evaluate(({ x, y }) => {
      const under = document.elementFromPoint(x, y);
      const host = document.querySelector<HTMLElement>(".pane-frame.is-current .pane-terminal");
      return { under: under ? `${under.tagName}.${[...under.classList].join(".")}` : null, path: under?.closest(".pane-terminal") ? "inside the pane" : "outside the pane",
        folded: host?.hasAttribute("data-folded"), adopted: host?.hasAttribute("data-adopted-grid"), hostScroll: host?.scrollTop, dropped: host?.dataset["touchWheelDropped"], inputs: window.historyFixture.inputs.length };
    }, at);
    throw new Error(`${step}: the view stayed at row ${viewportY}; history=${JSON.stringify(await history(page))} under=${JSON.stringify(seen)}`, { cause });
  }
};
const inputs = (page: Page) => page.evaluate(() => window.historyFixture.inputs);
const atBottom = (page: Page) => page.waitForFunction(() => {
  const host = document.querySelector(".pane-frame.is-current .pane-terminal") as (HTMLElement & { outputProbe?: () => { history: History } }) | null;
  const now = host?.outputProbe?.().history;
  return now !== undefined && now.viewportY === now.baseY;
});
const evidence = process.env["UI_EVIDENCE_DIR"];
const holdTouch = async (page: Page): Promise<void> => {
  await page.waitForFunction((at) => performance.now() - at > 600, await page.evaluate(() => performance.now()));
};

await withDemoBrowser({ tempPrefix: "herdr-core-history-demo-", afterTransport: `\n<script>(${installHistoryFixture.toString()})(${JSON.stringify(CLEAR_HISTORY)})</script>` }, async ({ newContext, baseUrl }) => {
  {
    const context = await newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    try {
      await context.addInitScript(() => localStorage.setItem("ovis:settings", JSON.stringify({ language: "en", defaultView: "terminal", terminalInputMode: "direct" })));
      const page = await context.newPage();
      await page.goto(`${baseUrl}?pane=${encodeURIComponent(panes.shell)}&view=terminal&server=core`);
      await appFaces(page);
      await showsNewest(page);
      const scroller = page.locator(".pane-frame.is-current .pane-terminal[data-native-scroll] .ghostty-text");
      const box = await scroller.boundingBox();
      assert.ok(box, "local history uses the native scroller on a phone");
      const point = { x: box.x + box.width / 2, y: box.y + box.height / 3 };
      const input = page.locator(".pane-frame.is-current .xterm-helper-textarea");
      await input.evaluate((node: HTMLTextAreaElement) => {
        node.focus();
        const focus = node.focus.bind(node);
        node.dataset["testRefocus"] = "0";
        node.dataset["testHandledEnds"] = "0";
        node.focus = (options) => {
          node.dataset["testRefocus"] = String(Number(node.dataset["testRefocus"]) + 1);
          focus(options);
        };
        const prevent = TouchEvent.prototype.preventDefault;
        TouchEvent.prototype.preventDefault = function (this: TouchEvent) {
          if (this.type === "touchend") node.dataset["testHandledEnds"] = String(Number(node.dataset["testHandledEnds"]) + 1);
          prevent.call(this);
        };
      });
      const cdp = await context.newCDPSession(page);
      const down = () => cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
      const up = () => cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      // Deliver the last compositor offset just before the stopping touch reaches the scroller.
      await scroller.evaluate((node) => {
        node.addEventListener("touchstart", () => {
          node.scrollTop -= 80;
          node.dispatchEvent(new Event("scroll"));
        }, { capture: true, once: true });
      });
      await down();
      await up();
      await settled(page);
      assert.equal(await input.getAttribute("data-test-refocus"), "0", "a tap that stops native scrolling on contact must not refocus the hidden input");
      assert.equal(await input.getAttribute("data-test-handled-ends"), "0", "the fling-stopping tap still leaves touchend to the browser");

      await input.evaluate((node) => node.blur());
      await down();
      await up();
      assert.equal(await input.evaluate((node) => document.activeElement === node), true, "a plain tap after history settles still focuses the input");
      console.log("PASS a tap over a moving native scroller does not reopen terminal input");

      // A second swipe begun while the first one still glides scrolls as well: its touch was once taken as
      // the stop of the glide and the stroke scrolled nothing, so every other swipe of a quick series died.
      const scrollTop = () => scroller.evaluate((node) => node.scrollTop);
      const swipe = async () => {
        const at = Date.now() / 1000;
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point], timestamp: at });
        for (let step = 1; step <= 8; step++) {
          await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: point.x, y: point.y + step * 30 }], timestamp: at + step * 0.012 });
        }
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [], timestamp: at + 0.1 });
      };
      await input.evaluate((node) => node.focus());
      await swipe();
      const lifted = await scrollTop();
      await page.waitForFunction((from) => (document.querySelector(".pane-frame.is-current .pane-terminal[data-native-scroll] .ghostty-text") as HTMLElement).scrollTop !== from, lifted, { timeout: 5000 });
      // Where the second touch lands (the glide moves on until it does) and where its stroke comes to rest: the
      // scrollend after its touchend, not the one of the glide that the touch stops. The listeners are in place
      // before that touch is sent: the touch does not wait for a script still on its way to the page.
      await scroller.evaluate((node) => {
        node.addEventListener("touchstart", () => {
          node.dataset["testTouchedAt"] = String(node.scrollTop);
          node.addEventListener("touchend", () => {
            node.addEventListener("scrollend", () => { node.dataset["testRestedAt"] = String(node.scrollTop); }, { once: true });
          }, { capture: true, once: true });
        }, { capture: true, once: true });
      });
      await swipe();
      await page.waitForFunction(() => document.querySelector<HTMLElement>(".pane-frame.is-current .pane-terminal[data-native-scroll] .ghostty-text")?.dataset["testRestedAt"] !== undefined, null, { timeout: 10000 }).catch(async (cause: unknown) => {
        const seen = await scroller.evaluate((node) => ({ touchedAt: node.dataset["testTouchedAt"] ?? null, scrollTop: node.scrollTop }));
        throw new Error(`a swipe during the last one's glide did not come to rest: ${JSON.stringify(seen)}`, { cause });
      });
      const touchedAt = Number(await scroller.getAttribute("data-test-touched-at"));
      const second = touchedAt - Number(await scroller.getAttribute("data-test-rested-at"));
      assert.ok(second > 150, `a swipe during the last one's glide scrolls the history (it moved ${second}px from ${touchedAt})`);
      assert.equal(await input.evaluate((node) => document.activeElement === node), true, "a swipe that stops a glide keeps the input's focus (a hardware keyboard types on)");
      console.log(`PASS a second swipe during a glide scrolls ${second}px`);

      // The demo advertises terminal-history over the socket, without changing its roster identity.
      await page.locator(".pane-frame.is-current .terminal-jump-bottom").tap();
      await atBottom(page);
      const before = (await inputs(page)).length;
      await page.keyboard.press("ControlOrMeta+Shift+F");
      const find = page.getByRole("searchbox", { name: "Find in terminal" });
      await find.fill("HIST-01");
      await page.getByRole("button", { name: "Previous match" }).tap();
      await page.locator(".find-bar-count", { hasText: "10 of 10" }).waitFor();
      await page.locator(".terminal-find-hit.is-current").waitFor();
      assert.ok((await drawn(page)).some(row => row.includes("HIST-019")), "the phone shows the older matching row");
      await page.getByRole("button", { name: "Next match" }).tap();
      await page.locator(".find-bar-count", { hasText: "1 of 10" }).waitFor();
      assert.ok((await drawn(page)).some(row => row.includes("HIST-010")), "Next wraps to the first match");
      await page.getByRole("button", { name: "Close search" }).tap();
      await page.locator(".pane-frame.is-current .terminal-jump-bottom").tap();
      await atBottom(page);
      assert.equal((await inputs(page)).length, before, "search and jump send nothing to the terminal");
      console.log("PASS core: a phone finds older output, wraps and jumps back locally");
    } finally {
      await context.close();
    }
  }
  for (const kind of ["core", "herdr"] as const) {
    const context = await newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true });
    try {
      await context.addInitScript(() => localStorage.setItem("ovis:settings", JSON.stringify({ language: "en", defaultView: "terminal", terminalInputMode: "direct", alertsOn: false })));
      const page = await context.newPage();
      page.setDefaultTimeout(10000);
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.goto(`${baseUrl}?pane=${encodeURIComponent(panes.shell)}&view=terminal&server=${kind}&copy=on`);
      await page.locator(".conn-live").waitFor();
      await appFaces(page);
      await showsNewest(page);
      await settled(page);
      const shown = await history(page);
      assert.ok(shown, `${kind}: the test build's output probe answers`);
      if (kind === "core") {
        assert.ok(shown.scrollback > 0, "core: the browser keeps the scrollback");
        assert.ok(shown.baseY > 0 && shown.viewportY === shown.baseY, `core: the history sits above the screen, which shows the newest rows (${JSON.stringify(shown)})`);
        assert.ok(shown.length >= 300, `core: the buffer keeps all 300 replayed lines (${JSON.stringify(shown)})`);
      } else {
        assert.equal(shown.scrollback, 0, "herdr: its TUI keeps the scrollback, not the browser");
        assert.equal(shown.baseY, 0, "herdr: nothing is kept above the screen");
      }
      const terminal = page.locator(".pane-frame.is-current .pane-terminal");
      const box = await terminal.boundingBox();
      assert.ok(box);
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 3);
      const topBefore = await topShown(page);
      if (kind === "core") {
        // a trackpad's few pixels move the rows that far, between whole rows, as Ghostty's own view follows a trackpad,
        // and a moment after the view comes to rest on a whole row again
        const firstRowTop = () => page.evaluate(() => {
          const host = document.querySelector<HTMLElement>(".pane-frame.is-current .pane-terminal")!;
          return host.querySelector(".ghostty-row")!.getBoundingClientRect().top - host.querySelector(".xterm-screen")!.getBoundingClientRect().top;
        });
        const resting = await firstRowTop();
        await page.mouse.wheel(0, -5);
        await page.waitForFunction((rest) => {
          const host = document.querySelector<HTMLElement>(".pane-frame.is-current .pane-terminal")!;
          const top = host.querySelector(".ghostty-row")!.getBoundingClientRect().top - host.querySelector(".xterm-screen")!.getBoundingClientRect().top;
          return Math.abs(top - rest - 5) < 0.5;
        }, resting, { timeout: 5000 }).catch(async (cause: unknown) => {
          throw new Error(`core: a 5px trackpad scroll left the rows at ${await firstRowTop()}px, not 5px under ${resting}px`, { cause });
        });
        await page.waitForFunction((rest) => {
          const host = document.querySelector<HTMLElement>(".pane-frame.is-current .pane-terminal")!;
          return host.querySelector(".ghostty-row")!.getBoundingClientRect().top - host.querySelector(".xterm-screen")!.getBoundingClientRect().top === rest;
        }, resting, { timeout: 5000 });
        assert.equal(await topShown(page), topBefore, "core: under half a row comes back to the rows it left");
        // a program that opens the alternate screen while the view is part of a row up is drawn on whole rows
        await page.mouse.wheel(0, -5);
        await page.waitForFunction(() => document.querySelector<HTMLElement>(".pane-frame.is-current .ghostty-text")?.style.transform !== "", undefined, { timeout: 5000 });
        await page.evaluate(() => window.historyFixture.output("\x1b[?1049h"));
        await page.waitForFunction(() => document.querySelector<HTMLElement>(".pane-frame.is-current .ghostty-text")?.style.transform === "", undefined, { timeout: 5000 })
          .catch((cause: unknown) => { throw new Error("core: the alternate screen opened part of a row down", { cause }); });
        await page.locator(".pane-frame.is-current .pane-terminal .terminal[data-scrolling]").waitFor({ state: "detached" });
        await page.evaluate(() => window.historyFixture.output("\x1b[?1049l"));
        await showsNewest(page);
      }
      await page.mouse.wheel(0, -600);
      await settled(page);
      if (kind === "core") {
        await scrolledAbove(page, shown.viewportY, { x: box.x + box.width / 2, y: box.y + box.height / 3 }, "core: the wheel scrolls back");
        await page.waitForFunction((before) => {
          const host = document.querySelector<HTMLElement>(".pane-frame.is-current .pane-terminal");
          const rows = host?.querySelectorAll(".ghostty-row") ?? [];
          return [...rows].some((row) => Number(/HIST-(\d{3})/.exec(row.textContent ?? "")?.[1] ?? Infinity) < before);
        }, topBefore, { timeout: 5000 }).catch(async (cause: unknown) => {
          throw new Error(`core: the wheel moved the view but the rows drawn still start at HIST-${topBefore}:`, { cause });
        });
        const jump = page.locator(".pane-frame.is-current .terminal-jump-bottom");
        await jump.waitFor();
        await jump.click();
        await page.waitForFunction(() => {
          const host = document.querySelector(".pane-frame.is-current .pane-terminal") as (HTMLElement & { outputProbe?: () => { history: History } }) | null;
          const now = host?.outputProbe?.().history;
          return now !== undefined && now.viewportY === now.baseY;
        });
        await jump.waitFor({ state: "detached" });
        await page.mouse.wheel(0, -600);
        await jump.waitFor();
        await jump.focus();
        const sentBefore = (await inputs(page)).length;
        await page.keyboard.press("Enter");
        await jump.waitFor({ state: "detached" });
        assert.equal(await page.evaluate(() => document.activeElement?.classList.contains("xterm-helper-textarea") ?? false), false, "core: the press leaves the terminal unfocused");
        assert.equal((await inputs(page)).length, sentBefore, "core: the press types nothing");
        await page.mouse.wheel(0, 20000);
        await page.waitForFunction(() => {
          const host = document.querySelector(".pane-frame.is-current .pane-terminal") as (HTMLElement & { outputProbe?: () => { history: History } }) | null;
          const now = host?.outputProbe?.().history;
          return now !== undefined && now.viewportY === now.baseY;
        });
        await page.evaluate(() => window.historyFixture.replay());
        await showsNewest(page);
        await settled(page);
        const replayed = await history(page);
        assert.equal(replayed?.length, shown.length, `core: a replayed history keeps its length (${JSON.stringify(shown)} -> ${JSON.stringify(replayed)})`);
      } else {
        assert.equal((await history(page))?.viewportY, 0, "herdr: the wheel moves no local history");
      }

      await page.setViewportSize({ width: 390, height: 844 });
      let phone: History | null = null;
      for (let tries = 0; tries < 20; tries++) {
        await page.waitForTimeout(100);
        const now = await history(page);
        if (now && phone && JSON.stringify(now) === JSON.stringify(phone)) break;
        phone = now;
      }
      assert.ok(phone);
      const phoneBox = await terminal.boundingBox();
      assert.ok(phoneBox);
      const cdp = await context.newCDPSession(page);
      const x = phoneBox.x + phoneBox.width / 2, y = phoneBox.y + phoneBox.height / 4;
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
      for (let step = 1; step <= 6; step++) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y + step * 40 }] });
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await settled(page);
      if (kind === "core") await scrolledAbove(page, phone.viewportY, { x, y }, "core: a swipe scrolls back");
      else assert.equal((await history(page))?.viewportY, 0, "herdr: a swipe moves no local history");
      // xterm types arrow keys for a wheel it cannot scroll: scrolling the history never does
      const arrows = ["\x1b[A", "\x1b[B", "\x1bOA", "\x1bOB"];
      const typed = (await inputs(page)).filter((frame) => arrows.some((arrow) => JSON.stringify(frame).includes(JSON.stringify(arrow).slice(1, -1))));
      if (kind === "core") assert.deepEqual(typed, [], "core: scrolling the history types nothing");
      if (kind === "core") {
        await page.locator(".pane-frame.is-current .terminal-jump-bottom").tap();
        await atBottom(page);
        await context.grantPermissions(["clipboard-read", "clipboard-write"]);
        await page.evaluate(() => navigator.clipboard.writeText("not copied"));
        const points = await page.locator(".pane-frame.is-current .ghostty-row", { hasText: "HIST-300" }).evaluate((row) => {
          const text = document.createTreeWalker(row, NodeFilter.SHOW_TEXT).nextNode()!;
          const at = (index: number) => {
            const range = document.createRange();
            range.setStart(text, index);
            range.setEnd(text, index + 1);
            const bounds = range.getBoundingClientRect();
            return { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
          };
          const first = at(0), last = at(7);
          return [first, { x: last.x + 30, y: last.y }] as const;
        });
        const beforeHold = await history(page);
        const beforeInput = await inputs(page);
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [points[0]] });
        // An actual stationary hold precedes a horizontal drag long enough to open the drawer.
        await holdTouch(page);
        await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [points[1]] });
        await settled(page);
        if (evidence) await page.screenshot({ path: join(evidence, "terminal-touch-selection-drag.png") });
        const highlighted = await page.locator(".pane-frame.is-current .xterm-selection div").count();
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        assert.ok(highlighted > 0, "a long press and drag highlights the visible terminal cells");
        await page.waitForFunction(async () => await navigator.clipboard.readText() === "HIST-300", undefined, { timeout: 5000 });
        assert.deepEqual(await history(page), beforeHold, "a selecting drag does not scroll history");
        assert.deepEqual(await inputs(page), beforeInput, "a selecting drag sends no input to the pane");
        assert.notEqual(await page.locator("#workspace-drawer").getAttribute("aria-modal"), "true", "the drawer does not take the selecting drag");
        if (evidence) await page.screenshot({ path: join(evidence, "terminal-touch-selection-copied.png") });
        await page.evaluate(() => navigator.clipboard.writeText("not copied again"));
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [points[0]] });
        await holdTouch(page);
        await cdp.send("Input.dispatchTouchEvent", { type: "touchCancel", touchPoints: [] });
        await page.locator(".pane-frame.is-current .xterm-selection div").first().waitFor({ state: "detached" });
        assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "not copied again", "a canceled selection does not copy");
        assert.ok(points[0].x < 24, "the drawer check starts at its left edge");
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [points[0]] });
        await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: points[0].x + 20, y: points[0].y }] });
        await holdTouch(page);
        assert.equal(await page.locator(".pane-frame.is-current .xterm-selection div").count(), 0, "a drawer drag that pauses does not start selecting");
        await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [points[1]] });
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "not copied again", "a drawer drag does not copy");
        await page.keyboard.press("Escape");
        await page.waitForFunction(() => (document.getElementById("workspace-drawer")?.getBoundingClientRect().right ?? 0) <= 0.5);
        const wide = await page.locator(".pane-frame.is-current .ghostty-row", { hasText: "HIST-299 한글ABC" }).evaluate((row) => {
          const rect = row.getBoundingClientRect();
          const width = Number.parseFloat(getComputedStyle(row).getPropertyValue("--ghostty-cw"));
          return { x: rect.left + 9.5 * width, y: rect.top + rect.height / 2 };
        });
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [wide] });
        await holdTouch(page);
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        await page.waitForFunction(async () => await navigator.clipboard.readText() === "한글ABC", undefined, { timeout: 5000 });
        assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "한글ABC");
        await page.locator(".pane-frame.is-current .terminal-surface").getByRole("button", { name: "Copy", exact: true }).waitFor();
        // Stopped a fraction of a row above bottom, a long press still maps to the visually shifted row under the finger.
        await page.evaluate(() => {
          const scroller = document.querySelector<HTMLElement>(".pane-frame.is-current .ghostty-text")!;
          const rowH = Number.parseFloat(getComputedStyle(scroller).getPropertyValue("--ghostty-ch")) || 17;
          scroller.scrollTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight - Math.round(rowH * 0.65));
          scroller.dispatchEvent(new Event("scroll"));
        });
        await settled(page);
        await page.evaluate(() => navigator.clipboard.writeText("not fractional"));
        const shiftedWide = await page.locator(".pane-frame.is-current .ghostty-row", { hasText: "HIST-299 한글ABC" }).evaluate((row) => {
          const rect = row.getBoundingClientRect();
          const width = Number.parseFloat(getComputedStyle(row).getPropertyValue("--ghostty-cw"));
          return { x: rect.left + 10.5 * width, y: rect.top + rect.height / 2 };
        });
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [shiftedWide] });
        await holdTouch(page);
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        await page.waitForFunction(async () => await navigator.clipboard.readText() === "한글ABC", undefined, { timeout: 5000 });
        assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "한글ABC");
        console.log("PASS a phone long press on either half of a wide cell copies the word, even between rows");
      }
      assert.deepEqual(errors, [], `${kind}: no page errors`);
      console.log(`PASS ${kind}: ${kind === "core" ? "wheel, swipe and a replay keep the browser's history" : "no local history"}`);
    } finally {
      await context.close();
    }
  }
  {
    const context = await newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    try {
      await context.grantPermissions(["clipboard-read", "clipboard-write"]);
      const page = await context.newPage();
      await page.addInitScript(() => localStorage.setItem("ovis:settings", JSON.stringify({
        language: "en", terminalInputMode: "direct", keyBarItems: [{ type: "control", control: "paste" }],
      })));
      await page.goto(`${baseUrl}?pane=${encodeURIComponent(panes.shell)}&view=terminal&server=core&copy=off`);
      await page.locator(".conn-live").waitFor();
      await appFaces(page);
      await showsNewest(page);
      const row = await page.locator(".pane-frame.is-current .ghostty-row", { hasText: "HIST-300" }).boundingBox();
      assert.ok(row);
      const point = { x: row.x + 25, y: row.y + row.height / 2 };
      const cdp = await context.newCDPSession(page);
      const holdWord = async (at = point) => {
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [at] });
        await holdTouch(page);
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      };
      await page.evaluate(() => navigator.clipboard.writeText("keep this"));
      await holdWord();
      const copy = page.locator(".pane-frame.is-current").getByRole("button", { name: "Copy", exact: true });
      await copy.waitFor({ timeout: 5000 });
      const startHandle = page.locator(".pane-frame.is-current .terminal-selection-handle.is-start");
      const endHandle = page.locator(".pane-frame.is-current .terminal-selection-handle.is-end");
      await startHandle.waitFor({ timeout: 5000 });
      await endHandle.waitFor({ timeout: 5000 });
      assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "keep this", "copy_on_select off keeps the clipboard until Copy is tapped");
      const strip = page.locator(".pane-frame.is-current .terminal-surface").getByRole("group", { name: "Select text", exact: true });
      const menu = await strip.boundingBox({ timeout: 5000 });
      const surface = await page.locator(".pane-frame.is-current .terminal-surface").boundingBox();
      assert.ok(menu && surface && menu.y >= surface.y && menu.y + menu.height <= row.y, "the menu floats above the selected word in its pane");
      assert.ok(menu.x >= surface.x && menu.x + menu.width <= surface.x + surface.width, "all actions fit the phone viewport");
      if (evidence) await page.screenshot({ path: join(evidence, "terminal-touch-selection-copy-action.png") });
      await copy.tap();
      await page.waitForFunction(async () => await navigator.clipboard.readText() === "HIST-300", undefined, { timeout: 5000 });
      assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "HIST-300");
      await page.evaluate(() => navigator.clipboard.writeText("paste-from-selection"));
      const menuPaste = strip.getByRole("button", { name: "Paste", exact: true });
      assert.match(await menuPaste.innerText(), /Terminal/);
      await menuPaste.tap();
      await page.waitForFunction(() => JSON.stringify(window.historyFixture.inputs).includes("paste-from-selection"), undefined, { timeout: 5000 });
      await strip.waitFor({ state: "detached" });
      await holdWord();
      await copy.waitFor();
      // Drag the end handle leftward to shrink the selection from "HIST-300" to "HIST"
      const endBox = await endHandle.boundingBox();
      assert.ok(endBox);
      const shrinkTo = await page.locator(".pane-frame.is-current .ghostty-row", { hasText: "HIST-300" }).evaluate((el) => {
        const text = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode()!;
        const range = document.createRange();
        range.setStart(text, 3);
        range.setEnd(text, 4);
        const bounds = range.getBoundingClientRect();
        return { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
      });
      await page.mouse.move(endBox.x + endBox.width / 2, endBox.y + endBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(shrinkTo.x, shrinkTo.y, { steps: 4 });
      await page.mouse.up();
      await copy.tap();
      await page.waitForFunction(async () => await navigator.clipboard.readText() === "HIST", undefined, { timeout: 5000 });
      // A finger drags the end handle far to the right and back: the stroke is the selection's, never the drawer's
      const drawerShut = () => page.evaluate(() => {
        const drawer = document.getElementById("workspace-drawer");
        return drawer?.getAttribute("aria-modal") !== "true" && (drawer?.getBoundingClientRect().right ?? 0) <= 0.5;
      });
      const growFrom = await endHandle.boundingBox();
      assert.ok(growFrom);
      const growTo = await page.locator(".pane-frame.is-current .ghostty-row", { hasText: "HIST-300" }).evaluate((el) => {
        // the selected cells are drawn as a text node of their own: find the node holding the row's 8th character
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        let offset = 7;
        let text = walker.nextNode()!;
        while ((text.textContent ?? "").length <= offset) {
          offset -= (text.textContent ?? "").length;
          text = walker.nextNode()!;
        }
        const range = document.createRange();
        range.setStart(text, offset);
        range.setEnd(text, offset + 1);
        const bounds = range.getBoundingClientRect();
        return { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
      });
      const handleAt = { x: growFrom.x + growFrom.width / 2, y: growFrom.y + growFrom.height / 2 };
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [handleAt] });
      for (let step = 1; step <= 8; step++) {
        await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: handleAt.x + step * 20, y: handleAt.y }] });
      }
      await settled(page);
      const shutWhileDragging = await drawerShut();
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [growTo] });
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await settled(page);
      assert.ok(shutWhileDragging, "a handle dragged to the right does not pull the drawer open");
      assert.ok(await drawerShut(), "the drawer stays closed after the handle is let go");
      await copy.tap();
      await page.waitForFunction(async () => await navigator.clipboard.readText() === "HIST-300", undefined, { timeout: 5000 });
      // Open the frozen native browser selection overlay and verify OS-style DOM selection + Copy
      const selectText = page.locator(".pane-frame.is-current").getByRole("button", { name: "Select text", exact: true });
      const pasteKey = page.locator('.pane-frame.is-current .key-bar [data-key="paste"]');
      assert.ok(await pasteKey.isEnabled(), "the live pane accepts a paste before the sheet opens");
      await selectText.tap();
      const overlay = page.locator(".pane-frame.is-current .terminal-select-overlay");
      await overlay.waitFor({ timeout: 5000 });
      assert.ok(await pasteKey.isDisabled(), "the read-only selection sheet disables the terminal paste key");
      const selectable = await overlay.locator(".terminal-select-text").evaluate((el) => ({
        userSelect: getComputedStyle(el).userSelect,
        hasRow: (el.textContent ?? "").includes("HIST-300"),
      }));
      assert.equal(selectable.userSelect, "text", "native selection overlay enables browser user-select: text");
      assert.ok(selectable.hasRow, "native selection overlay contains the frozen terminal rows");
      await overlay.getByRole("button", { name: "Copy all", exact: true }).waitFor({ timeout: 5000 });
      await overlay.locator(".terminal-select-text").evaluate((el) => {
        const node = el.firstChild!;
        const content = node.textContent ?? "";
        const at = content.indexOf("HIST-300");
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + "HIST-300".length);
        const selection = window.getSelection()!;
        selection.removeAllRanges();
        selection.addRange(range);
        document.dispatchEvent(new Event("selectionchange"));
      });
      const overlayCopy = overlay.getByRole("button", { name: "Copy", exact: true });
      await overlayCopy.waitFor({ timeout: 5000 });
      await overlayCopy.tap();
      await page.waitForFunction(async () => await navigator.clipboard.readText() === "HIST-300", undefined, { timeout: 5000 });
      await overlay.getByRole("button", { name: "Done", exact: true }).tap();
      await overlay.waitFor({ state: "detached", timeout: 5000 });
      await page.evaluate(() => window.historyFixture.output("\x1b[?2004l"));
      await settled(page);
      await page.evaluate(() => navigator.clipboard.writeText("review-this\n"));
      await pasteKey.tap();
      const review = page.getByRole("alertdialog", { name: "Paste text with line breaks?" });
      await review.waitFor({ timeout: 5000 });
      await page.evaluate(() => window.historyFixture.output("\x1b[?2004h\x1b[8;1Hrollback"));
      const upper = page.locator(".pane-frame.is-current .ghostty-row", { hasText: "rollback" });
      const upperBox = await upper.boundingBox({ timeout: 5000 });
      assert.ok(upperBox);
      await review.getByRole("button", { name: "Paste", exact: true }).tap();
      const warning = page.locator(".terminal-banners .terminal-banner", { hasText: "Not pasted" });
      await warning.waitFor({ timeout: 5000 });
      assert.ok(!JSON.stringify(await inputs(page)).includes("review-this"), "a paste cannot outlive a change in bracketed paste mode");
      await holdWord({ x: upperBox.x + 25, y: upperBox.y + upperBox.height / 2 });
      await copy.waitFor({ timeout: 5000 });
      const notice = await warning.boundingBox();
      const actions = await strip.boundingBox();
      assert.ok(notice && actions && actions.y >= notice.y + notice.height, "the paste warning leaves the selection menu clear");
      await copy.tap({ timeout: 5000 });
      await page.waitForFunction(async () => await navigator.clipboard.readText() === "rollback", undefined, { timeout: 5000 });
      await warning.getByRole("button").tap();
      await page.evaluate(() => window.historyFixture.output("\x1b[?2004l"));
      await settled(page);
      // with no long press first, the same flat stroke across the terminal still opens the drawer
      const swipeFrom = { x: row.x + 80, y: row.y + row.height / 2 };
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [swipeFrom] });
      for (let step = 1; step <= 8; step++) {
        await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: swipeFrom.x + step * 20, y: swipeFrom.y }] });
      }
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await page.waitForFunction(() => document.getElementById("workspace-drawer")?.getAttribute("aria-modal") === "true", undefined, { timeout: 5000 });
      console.log("PASS copy_on_select off offers draggable handles, Copy, and native browser Select text overlay");
    } finally {
      await context.close();
    }
  }
  {
    const context = await newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    try {
      const page = await context.newPage();
      await page.addInitScript(() => {
        localStorage.setItem("ovis:terminal-double-tap-paste", "true");
        localStorage.setItem("ovis:settings", JSON.stringify({ terminalInputMode: "direct", keyBarItems: [{ type: "control", control: "paste" }] }));
        const reads: string[] = [];
        Object.assign(window, {
          nativeClipboardReads: reads,
          Capacitor: {
            isNativePlatform: () => true, getPlatform: () => "android",
            PluginHeaders: [{ name: "OvisClipboard", methods: [{ name: "readText" }, { name: "read" }] }],
            nativePromise: async (plugin: string, method: string) => {
              if (plugin === "OvisClipboard") reads.push(method);
              return { text: "gesture-fixture" };
            },
          },
        });
      });
      await page.goto(`${baseUrl}?pane=${encodeURIComponent(panes.shell)}&view=terminal&server=core`);
      await showsNewest(page);
      const reads = () => page.evaluate(() => Reflect.get(window, "nativeClipboardReads") as string[]);
      await page.evaluate(() => window.historyFixture.output("\x1b]52;c;?\x07"));
      await settled(page);
      assert.deepEqual(await reads(), [], "mount and terminal clipboard queries never read");
      await page.locator('.pane-frame.is-current [data-key="paste"]').tap();
      assert.deepEqual(await reads(), ["read"]);
      const row = await page.locator(".pane-frame.is-current .ghostty-row", { hasText: "HIST-300" }).boundingBox();
      assert.ok(row);
      await page.touchscreen.tap(row.x + 10, row.y + row.height / 2);
      assert.deepEqual(await reads(), ["read"], "a single terminal tap does not paste");
      await page.touchscreen.tap(row.x + 10, row.y + row.height / 2);
      assert.deepEqual(await reads(), ["read", "read"], "the completed double-tap reads once");
      console.log("PASS only Paste and the completed terminal double-tap reach the native clipboard reader");
    } finally {
      await context.close();
    }
  }
  {
    // a phone browser's own clipboard behind the key bar's Paste: read in the tap; a refusal is a passing note, not a banner over the output
    const context = await newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    try {
      await context.grantPermissions(["clipboard-read", "clipboard-write"]);
      const page = await context.newPage();
      await page.addInitScript(() => localStorage.setItem("ovis:settings", JSON.stringify({
        language: "en", terminalInputMode: "direct", keyBarItems: [{ type: "control", control: "paste" }],
      })));
      await page.goto(`${baseUrl}?pane=${encodeURIComponent(panes.shell)}&view=terminal&server=core`);
      await page.locator(".conn-live").waitFor();
      await showsNewest(page);
      const pasteKey = page.locator('.pane-frame.is-current [data-key="paste"]');
      await page.evaluate(() => navigator.clipboard.writeText("web-paste-fixture"));
      await pasteKey.tap();
      await page.waitForFunction(() => JSON.stringify(window.historyFixture.inputs).includes("web-paste-fixture"), undefined, { timeout: 5000 });
      await context.clearPermissions();
      const sent = (await inputs(page)).length;
      await pasteKey.tap();
      const note = page.locator(".pane-frame.is-current .terminal-banners .terminal-banner", { hasText: /keyboard's own paste|this site's settings/ });
      await note.waitFor({ timeout: 5000 });
      assert.equal(await note.locator("button").count(), 0, "a refused read asks for no tap to go away");
      assert.equal(await note.evaluate((el) => getComputedStyle(el).pointerEvents), "none", "a tap on the terminal under the note reaches the terminal");
      await note.waitFor({ state: "detached", timeout: 5000 });
      assert.equal((await inputs(page)).length, sent, "a refused read types nothing");
      console.log("PASS the key bar's Paste reads a phone browser's clipboard in the tap, and a refused read only passes a note");
    } finally {
      await context.close();
    }
  }
  for (const theme of ["dark", "light"] as const) {
    const context = await newContext({ viewport: { width: 1440, height: 900 }, colorScheme: theme });
    try {
      await context.addInitScript((value) => localStorage.setItem("ovis:settings", JSON.stringify({ language: "en", theme: value, alertsOn: false })), theme);
      const page = await context.newPage();
      page.setDefaultTimeout(10000);
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.goto(`${baseUrl}?pane=${encodeURIComponent(panes.api)}&view=terminal&server=core`);
      await page.locator(".conn-live").waitFor();
      await appFaces(page);
      await showsNewest(page);
      await settled(page);
      const box = (await page.locator(".pane-frame.is-current .pane-terminal").boundingBox())!;
      const at = { x: box.x + box.width / 2, y: box.y + box.height / 3 };
      await page.mouse.move(at.x, at.y);
      const start = (await history(page))!;
      await page.mouse.wheel(0, -600);
      await scrolledAbove(page, start.viewportY, at, `${theme}: read up before the switch`);
      const jump = page.locator(".pane-frame.is-current .terminal-jump-bottom");
      await jump.waitFor();
      const still = await page.addStyleTag({ content: "*, *::before, *::after { transition: none !important; }" });
      const measure = () => page.evaluate(async ({ entries, mode }) => {
        const root = document.documentElement;
        const was = { theme: root.dataset["theme"], palette: root.dataset["palette"] };
        const rgb = (color: string): number[] => {
          const probe = document.createElement("canvas").getContext("2d")!;
          probe.fillStyle = color;
          probe.fillRect(0, 0, 1, 1);
          return [...probe.getImageData(0, 0, 1, 1).data].slice(0, 3);
        };
        const lum = (c: number[]): number => { const [r, g, b] = c.map((v) => v / 255).map((v) => v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!; };
        const ratio = (a: string, b: string): number => { const [x, y] = [lum(rgb(a)), lum(rgb(b))].sort((p, q) => q - p); return (x! + 0.05) / (y! + 0.05); };
        const jump = document.querySelector(".pane-frame.is-current .terminal-jump-bottom")!;
        const found: { entry: string; edge: number }[] = [];
        for (const entry of entries.filter((each) => each.mode === mode)) {
          root.dataset["theme"] = entry.mode;
          root.dataset["palette"] = entry.id;
          const edge = getComputedStyle(jump).borderTopColor;
          const ground = getComputedStyle(root).getPropertyValue("--term-bg").trim();
          found.push({ entry: `${entry.id} ${entry.mode}`, edge: Math.round(ratio(edge, ground) * 100) / 100 });
        }
        root.dataset["theme"] = was.theme;
        if (was.palette === undefined) delete root.dataset["palette"]; else root.dataset["palette"] = was.palette;
        return found;
      }, { entries: SUPPORTED_ENTRIES.map((entry) => ({ id: entry.id, mode: entry.mode })), mode: theme });
      const resting = await measure();
      await jump.hover();
      const hovered = await measure();
      await page.mouse.move(at.x, at.y);
      await still.evaluate((node) => node.remove());
      const contrasts = resting.map((each, index) => ({ entry: each.entry, edge: Math.min(each.edge, hovered[index]!.edge), rest: each.edge, hover: hovered[index]!.edge }));
      if (evidence) await page.screenshot({ path: join(evidence, `terminal-jump-bottom-1440-${theme}.png`) });
      await page.locator(".view-switch .lens-option.is-chat").click();
      await page.locator('.view-switch .lens-option.is-chat[aria-pressed="true"]').waitFor();
      await page.locator(".view-switch .lens-option.is-terminal").click();
      await page.locator('.view-switch .lens-option.is-terminal[aria-pressed="true"]').waitFor();
      await atBottom(page).catch(async (cause: unknown) => { throw new Error(`${theme}: back on the terminal the view is not at its newest rows: ${JSON.stringify(await history(page))}`, { cause }); });
      await jump.waitFor({ state: "detached" });
      const landed = (await history(page))!;
      await page.mouse.move(at.x, at.y);
      await page.mouse.wheel(0, -600);
      await scrolledAbove(page, landed.viewportY, at, `${theme}: read up after the switch`);
      // the wheel's long scroll glides there and settles on a whole row: the reader's scroll is where it ends
      await page.locator(".pane-frame.is-current .pane-terminal .terminal[data-scrolling]").waitFor({ state: "detached" });
      const readUp = (await history(page))!;
      await settled(page);
      assert.equal((await history(page))!.viewportY, readUp.viewportY, `${theme}: after the switch the reader's own scroll stands`);
      await page.mouse.move(box.x + 40, box.y + box.height / 4);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 4 + 60, { steps: 6 });
      await page.mouse.up();
      const selectionRows = () => page.evaluate(() => document.querySelectorAll(".pane-frame.is-current .xterm-selection div").length);
      assert.ok(await selectionRows() > 0, `${theme}: a drag selects rows of the history`);
      await page.locator(".view-switch .lens-option.is-chat").click();
      await page.locator('.view-switch .lens-option.is-chat[aria-pressed="true"]').waitFor();
      await page.locator(".view-switch .lens-option.is-terminal").click();
      await page.locator('.view-switch .lens-option.is-terminal[aria-pressed="true"]').waitFor();
      await settled(page);
      assert.ok(await selectionRows() > 0, `${theme}: the selection is still there back on the terminal`);
      assert.equal((await history(page))!.viewportY, readUp.viewportY, `${theme}: a switch with a selection being made leaves the view on its rows`);
      const faint = contrasts.filter((each) => each.edge < 3);
      assert.deepEqual(faint, [], `${theme}: the way to the bottom stands out from the terminal in every theme, at rest and hovered (edge contrast ${JSON.stringify(contrasts)})`);
      assert.deepEqual(errors, [], `${theme}: no page errors`);
      console.log(`PASS ${theme}: from the chat back to the terminal shows its newest rows once (not under a selection being made), and the way to the bottom stands out over every theme's terminal (${contrasts.map((each) => `${each.entry} ${each.edge}`).join(", ")})`);
    } finally {
      await context.close();
    }
  }
  {
    // another device drives the pty at its own grid while the chat covers this one: back on the terminal, the
    // grid fitted to this page lands at the newest rows and output that follows keeps it there
    const context = await newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 });
    try {
      await context.addInitScript(() => localStorage.setItem("ovis:settings", JSON.stringify({ language: "en", alertsOn: false })));
      const page = await context.newPage();
      page.setDefaultTimeout(10000);
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.goto(`${baseUrl}?pane=${encodeURIComponent(panes.shell)}&view=terminal&server=core`);
      await page.locator(".conn-live").waitFor();
      await appFaces(page);
      await showsNewest(page);
      await settled(page);
      // a long session (#4688: 50k lines, the scrollback full), then rows longer than the phone's grid: the desktop's
      // wide grid holds each on one row, the phone's wraps it
      await page.evaluate(() => window.historyFixture.output(Array.from({ length: 50_000 }, (_, line) => `\r\nLONG-${line + 1}`).join("")));
      await settled(page);
      await page.evaluate(() => window.historyFixture.output(Array.from({ length: 200 }, (_, line) => `\r\nWIDE-${String(line + 1).padStart(3, "0")} ${"w".repeat(70)}`).join("")));
      await settled(page);
      for (let round = 1; round <= 10; round++) {
        await openLens(page, "chat", "tap");
        await page.locator('.app-header .lens-toggle[data-view="chat"]').waitFor();
        await page.evaluate(() => window.historyFixture.geometry(120, 42));
        await settled(page);
        await openLens(page, "terminal", "tap");
        await page.locator('.app-header .lens-toggle[data-view="terminal"]').waitFor();
        await settled(page);
        await page.evaluate((n) => window.historyFixture.output(Array.from({ length: 5 }, (_, line) => `\r\nNEW-${n}-${line + 1}`).join("")), round);
        await page.waitForFunction((last) => {
          const host = document.querySelector<HTMLElement>(".pane-frame.is-current .pane-terminal");
          const rows = host?.querySelectorAll(".ghostty-row") ?? [];
          return [...rows].some((row) => row.textContent?.trim() === last);
        }, `NEW-${round}-5`).catch(async (cause: unknown) => {
          throw new Error(`round ${round}: the newest output is not in view after the switch: ${JSON.stringify(await history(page))} ${JSON.stringify(await drawn(page))}`, { cause });
        });
        await settled(page);
        const now = (await history(page))!;
        assert.equal(now.viewportY, now.baseY, `round ${round}: after a switch back from another device's grid the view stays at the newest rows (${JSON.stringify(now)})`);
        assert.equal(await page.locator(".pane-frame.is-current .terminal-jump-bottom").count(), 0, `round ${round}: no Jump to bottom at the newest rows`);
      }
      assert.deepEqual(errors, [], "no page errors");
      console.log("PASS core: back from the chat to a grid another device sized, the terminal lands at its newest rows and follows the output after it");
    } finally {
      await context.close();
    }
  }
});
