/** Usage: bun scripts/sidebar-heads-demo-regression.ts [--only=<words in a check's name>] */
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Page } from "playwright-core";
import { appContext } from "./app-context.ts";
import { withDemoBrowser } from "./demo-browser.ts";
import { drawsNoDroplet } from "./draws-no-droplet.ts";
import { chromePath } from "./chrome-path.ts";
import { openPcMenu as openMenu, pcHeaderOf, pcMenuItems } from "./pc-menu.ts";
import { partUnits } from "./script-parts.ts";

// the demo's one PC as two, each with the demo's own roster: only this disposable fixture rewrites it (as
// scripts/sidebar-spacing-demo-regression.ts does)
const TWO_PCS = String.raw`(() => {
  if (localStorage.getItem("heads-fixture:two-pcs") !== "1") return;
  const fetchDemo = window.fetch.bind(window), EventSourceDemo = window.EventSource;
  const json = (value) => new Response(JSON.stringify(value), { headers: { "content-type": "application/json" } });
  let last = null;
  const roster = (original) => ["local", "work"].map((id) => {
    const machine = structuredClone(original.find((item) => item.id === "local"));
    machine.id = id; machine.kind = id === "local" ? "local" : "ssh";
    machine.name = id === "local" ? "Laptop" : "Work PC";
    machine.runtime = id === "local" ? "herdr" : "herdr-core";
    machine.state = id === "work" && localStorage.getItem("heads-fixture:work-offline") === "1" ? "disconnected" : "connected";
    return machine;
  });
  window.EventSource = class extends EventTarget {
    constructor(url, options) {
      super(); this.inner = new EventSourceDemo(url, options); this.readyState = 1;
      this.inner.onmessage = (event) => {
        const message = JSON.parse(event.data);
        if (message.type === "machines") { last = message.machines; message.machines = roster(last); }
        this.onmessage?.(new MessageEvent("message", { data: JSON.stringify(message) }));
      };
      this.inner.onerror = (event) => this.onerror?.(event);
      this.inner.onopen = (event) => this.onopen?.(event);
    }
    close() { this.inner.close(); this.readyState = 2; }
  };
  window.fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.href);
    if (url.pathname.endsWith("/api/machines")) { const value = await (await fetchDemo(input, init)).json(); last = value.machines; return json({ ...value, machines: roster(last) }); }
    const match = url.pathname.match(/\/api\/machines\/([^/]+)(\/.*)$/);
    const machine = match ? decodeURIComponent(match[1]) : "local";
    const path = match ? "/api" + match[2] : url.pathname;
    if (match && path === "/api/session" && last) return json({ snapshot: roster(last).find((item) => item.id === machine).snapshot });
    if (match) return fetchDemo(path + url.search, init);
    return fetchDemo(input, init);
  };
})();`;

interface Scene {
  width: number;
  mode: "light" | "dark";
  twoPcs?: boolean;
  workOffline?: boolean;
  grouped?: boolean;
  height?: number;
  forcedColors?: boolean;
  hybrid?: boolean;
  storage?: Record<string, string>;
}

/** Chromium's own pointer and hover media for a hybrid device, so its stylesheet answers as on one (Blink's
 *  pointer types: coarse 2, fine 4; hover types: none 1, hover 2). Playwright's hasTouch would make the primary
 *  pointer coarse instead. */
const HYBRID = "--blink-settings=primaryPointerType=4,availablePointerTypes=6,primaryHoverType=2,availableHoverTypes=3";

const evidence = process.env["UI_EVIDENCE_DIR"];
const only = process.argv.find((arg) => arg.startsWith("--only="))?.slice("--only=".length);
const part = partUnits();

const heads = (page: Page) => page.evaluate(() => {
  const shown = (element: Element | null) => element !== null && element.getClientRects().length > 0 && getComputedStyle(element).visibility !== "hidden" && Number(getComputedStyle(element).opacity) > 0.99;
  const number = (count: Element | null) => shown(count) ? (count!.querySelector('[aria-hidden="true"]') ?? count)!.textContent!.trim() : null;
  const pcs = document.querySelector(".pcs-sidebar")!, agents = document.querySelector(".agents-sidebar")!;
  return {
    pcsHead: pcs.querySelectorAll(":scope > :not(.machine-list)").length,
    agentsFolded: agents.classList.contains("is-collapsed"),
    agentsCaret: shown(agents.querySelector(".agent-section-toggle .agent-section-caret")),
    agentsCount: number(agents.querySelector(".agent-section-toggle .agent-section-count")),
    machines: document.querySelectorAll(".machine-list .machine-group:not([hidden])").length,
    agentRows: document.querySelectorAll(".agents-sidebar .agent-item").length,
  };
});

const pcHeader = (page: Page, pc: string) => page.evaluate((pc) => {
  const group = document.querySelector<HTMLElement>(`section.machine-group[aria-label="PC ${pc}"]`)!;
  const header = group.querySelector(".machine-header")!;
  const box = (element: Element | null) => { const r = element?.getBoundingClientRect(); return r ? { left: r.left, right: r.right, top: r.top, width: r.width, height: r.height } : null; };
  const title = header.querySelector<HTMLElement>(".machine-title")!;
  const titleBox = title.getBoundingClientRect();
  const way = header.querySelector(".machine-kind[data-way]");
  return {
    // the header counts nothing: past the PC's name, its relay ID tail and its labels, no number is painted or read out
    number: (() => {
      const rest = header.cloneNode(true) as HTMLElement;
      for (const named of rest.querySelectorAll(".machine-name, .machine-kind, .machine-menu-reader")) named.remove();
      return /\d/.test(rest.textContent ?? "");
    })(),
    plusBox: box(header.querySelector(".machine-new")),
    // every control in the header: only the title is one now, its menu opens on the header itself
    controls: [...header.querySelectorAll(":is(button, a[href], input, select, [role='button'], [tabindex]):not(.visually-hidden)")].map((element) => element.classList[0] ?? element.tagName),
    contentRight: header.getBoundingClientRect().right - (parseFloat(getComputedStyle(header).paddingRight) || 0),
    name: box(header.querySelector(".machine-name")),
    title: box(title)!,
    titleTakesTap: title.contains(document.elementFromPoint(titleBox.left + titleBox.width / 2, titleBox.top + titleBox.height / 2)),
    way: way?.getAttribute("data-way") ?? null,
    wayWord: way?.textContent ?? null,
    drawerRight: document.querySelector(".sidebar")!.getBoundingClientRect().right,
    expanded: title.getAttribute("aria-expanded") === "true",
  };
}, pc);

const openPcMenu = (page: Page, pc: string, finger: boolean) => openMenu(pcHeaderOf(page, pc), finger ? "hold" : "right-click");

const menuItems = (page: Page) => pcMenuItems(page.locator(".row-menu, .row-sheet"));

const settled = (page: Page) => page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));

const agentRowsOn = (page: Page, machine: string) => page.locator(`.agents-sidebar .agent-item[data-machine="${machine}"]`).count();

const fades = (page: Page, list: string) => page.locator(list).evaluate((element) => {
  const style = getComputedStyle(element);
  const masked = style.maskImage !== "none" && style.maskImage !== "";
  return {
    top: masked ? parseFloat(style.getPropertyValue("--fade-top")) || 0 : 0,
    bottom: masked ? parseFloat(style.getPropertyValue("--fade-bottom")) || 0 : 0,
    scroll: element.scrollTop,
    max: element.scrollHeight - element.clientHeight,
  };
});

async function expectFades(page: Page, list: string, at: number | null, want: { top: boolean; bottom: boolean }, message: string): Promise<void> {
  if (at !== null) await page.locator(list).evaluate((element, at) => { element.scrollTop = (element.scrollHeight - element.clientHeight) * at; }, at);
  try {
    await page.waitForFunction(({ list, want }) => {
      const element = document.querySelector(list)!;
      const style = getComputedStyle(element);
      const edge = (name: string) => style.maskImage !== "none" && (parseFloat(style.getPropertyValue(name)) || 0) > 0;
      return edge("--fade-top") === want.top && edge("--fade-bottom") === want.bottom;
    }, { list, want }, { timeout: 2_000 });
  } catch {
    assert.fail(`${message}: wanted ${JSON.stringify(want)}, painted ${JSON.stringify(await fades(page, list))}`);
  }
}

await withDemoBrowser({ tempPrefix: "ovis-sidebar-heads-", prefix: "/", afterTransport: '<script src="./two-pcs.js"></script>', ignoreDefaultArgs: ["--hide-scrollbars"] }, async ({ app, browser, baseUrl }) => {
  writeFileSync(join(app, "two-pcs.js"), TWO_PCS);
  let hybridBrowser: Awaited<ReturnType<typeof chromium.launch>> | null = null;
  try {
    const check = async (name: string, scene: Scene, run: (page: Page, label: string) => Promise<void>) => {
      if (!part.next()) return;
      if (only !== undefined && !name.includes(only)) return;
      const phone = scene.width <= 768;
      const label = `${name} ${scene.width}/${scene.mode}${scene.twoPcs ? "/two-pcs" : ""}${scene.grouped ? "/agents-first" : ""}${scene.forcedColors ? "/forced-colors" : ""}${scene.hybrid ? "/hybrid" : ""}`;
      if (scene.hybrid) hybridBrowser ??= await chromium.launch({ executablePath: chromePath(), headless: true, args: ["--no-sandbox", HYBRID] });
      const context = await appContext(scene.hybrid ? hybridBrowser! : browser, { viewport: { width: scene.width, height: scene.height ?? 844 }, colorScheme: scene.mode, hasTouch: phone && !scene.hybrid, isMobile: phone && !scene.hybrid, deviceScaleFactor: 1, forcedColors: scene.forcedColors ? "active" : "none" });
      try {
        // the demo's opening turn stays at work, and no droplet is drawn: a droplet drops over the open drawer's first
        // PC, where a press or a tap on that PC's header would land on it instead
        await context.addInitScript(() => Reflect.set(window, "__ovisDemoHoldTurn", true));
        await drawsNoDroplet(context);
        await context.addInitScript((scene) => {
          if (localStorage.getItem("heads-fixture:ready") === "1") return;
          localStorage.setItem("ovis:settings", JSON.stringify({ language: "en", theme: scene.mode, palette: "codex", defaultView: "chat" }));
          localStorage.setItem("ovis:agents-collapsed", "0");
          localStorage.setItem("ovis:agent-groups", String(scene.grouped === true));
          if (scene.twoPcs) localStorage.setItem("heads-fixture:two-pcs", "1");
          if (scene.workOffline) localStorage.setItem("heads-fixture:work-offline", "1");
          for (const [key, value] of Object.entries(scene.storage ?? {})) localStorage.setItem(key, value);
          localStorage.setItem("heads-fixture:ready", "1");
        }, scene);
        const page = await context.newPage();
        page.setDefaultTimeout(10_000);
        const errors: string[] = [];
        page.on("pageerror", (error) => errors.push(error.message));
        await page.goto(`${baseUrl}`);
        await page.locator(".agents-sidebar .agent-item").first().waitFor({ state: "attached" });
        if (phone) {
          await page.getByRole("button", { name: "Open workspace list", exact: true }).click();
          // CDP touch dispatch has no actionability wait: wait for the drawer's slide to reach the screen
          await page.waitForFunction(() => (document.querySelector(".sidebar.is-open")?.getBoundingClientRect().left ?? -1) >= -0.5);
        }
        if (scene.twoPcs) await page.waitForFunction((offline) => document.querySelectorAll(".machine-list .machine-group .machine-workspaces").length === 2 && document.querySelectorAll(".machine-list .machine-group.is-offline").length === offline, scene.workOffline ? 1 : 0);
        await page.evaluate(() => document.fonts.ready);
        await run(page, label);
        assert.deepEqual(errors, [], `${label}: no browser errors`);
        console.log(`PASS ${label}`);
      } finally { await context.close(); }
    };
    const shot = async (page: Page, name: string, scene: Scene) => {
      if (!evidence) return;
      mkdirSync(evidence, { recursive: true });
      await page.screenshot({ path: join(evidence, `heads-${scene.width}-${scene.mode}-${name}.png`), animations: "disabled" });
    };

    for (const width of [1280, 390]) for (const mode of ["light", "dark"] as const) {
      for (const grouped of [false, true]) {
        const scene: Scene = { width, mode, twoPcs: true, grouped };
        await check("section heads show their carets, with no count", scene, async (page, label) => {
          const agentsToggle = page.locator(".agent-section-toggle");
          if (await agentsToggle.getAttribute("aria-expanded") !== "true") await agentsToggle.click();
          const open = await heads(page);
          assert.ok(open.agentRows > 0 && open.machines === 2, `${label}: the fixture shows two PCs and agents`);
          assert.equal(open.pcsHead, 0, `${label}: the PCs have no head, no caret and no count`);
          assert.equal(open.agentsCaret, true, `${label}: the open Agents head shows its caret at rest`);
          assert.equal(open.agentsCount, null, `${label}: the open Agents head says no count`);
          if (!grouped) await shot(page, "open", scene);
          await agentsToggle.click();
          const folded = await heads(page);
          assert.ok(folded.agentsFolded, `${label}: the Agents head folds`);
          assert.equal(folded.machines, 2, `${label}: the PCs stay listed`);
          assert.equal(folded.agentsCaret, true, `${label}: the folded Agents head shows its caret`);
          assert.equal(folded.agentsCount, null, `${label}: the folded Agents head says no count either`);
        });
      }
      await check("a PC header holds its title and no count, its menu opens on it", { width, mode, twoPcs: true }, async (page, label) => {
        const phone = width <= 768;
        const agentsOnWork = await agentRowsOn(page, "work");
        assert.ok(agentsOnWork > 0, `${label}: Work PC runs agents`);
        await page.locator('section.machine-group[aria-label="PC Work PC"] .machine-header').scrollIntoViewIfNeeded();
        if (!phone) await page.mouse.move(width - 8, 600);
        const rest = await pcHeader(page, "Work PC");
        assert.deepEqual(rest.controls, ["machine-title", "machine-new"], `${label}: the header's controls are its title and its New workspace + (${rest.controls.join(", ")})`);
        assert.equal(rest.number, false, `${label}: the header draws no agent count`);
        // a phone always shows the PC's +, which ends the row; a pointer's + waits over the title's end for a hover
        const rowEnd = phone ? rest.plusBox! : rest.title;
        assert.ok(Math.abs(rowEnd.right - rest.contentRight) <= 1, `${label}: ${phone ? "the +" : "the title"} ends the row (${rowEnd.right} vs ${rest.contentRight})`);
        if (phone) assert.ok(rest.title.right <= rest.plusBox!.left + 0.5, `${label}: the title stops where the + starts (${rest.title.right} vs ${rest.plusBox!.left})`);
        assert.deepEqual([rest.way, rest.wayWord], ["ssh", "SSH"], `${label}: the SSH PC says beside its name how it is reached`);
        assert.equal((await pcHeader(page, "Laptop")).way, null, `${label}: this PC names no way`);
        if (phone) {
          assert.equal(await page.locator(".app-header .new-workspace-button").count(), 0, `${label}: the top row over the drawer draws no +`);
        } else {
          await page.locator('section.machine-group[aria-label="PC Work PC"] .machine-name').hover();
          const hovered = await pcHeader(page, "Work PC");
          assert.deepEqual(hovered.controls, ["machine-title", "machine-new"], `${label}: a hover shows no other control than the +`);
          assert.ok(hovered.title.right <= hovered.plusBox!.left + 0.5, `${label}: a hover makes the title stop where the + starts (${hovered.title.right} vs ${hovered.plusBox!.left})`);
          assert.deepEqual(hovered.name, rest.name, `${label}: the name never moves`);
          await page.mouse.move(width - 8, 600);
          await page.locator('section.machine-group[aria-label="PC Laptop"] .machine-title').focus();
          await shot(page, "pc-header-focus", { width, mode });
          // the keyboard's way to the menu: Shift+F10 in the header, Escape gives the focus back to the title
          await page.keyboard.press("Shift+F10");
          await page.locator(".row-menu").waitFor();
          assert.deepEqual(await menuItems(page), ["new", "sort-workspaces"], `${label}: this PC's menu holds New workspace and Sort workspaces by name`);
          await page.keyboard.press("Escape");
          await page.locator(".row-menu").waitFor({ state: "detached" });
          assert.equal(await page.evaluate(() => document.activeElement?.classList.contains("machine-title") && document.activeElement.closest("section.machine-group")?.getAttribute("aria-label")), "PC Laptop", `${label}: closing the menu gives the focus back to the title`);
        }
        await page.locator('section.machine-group[aria-label="PC Work PC"] .machine-name').click();
        assert.equal((await pcHeader(page, "Work PC")).expanded, false, `${label}: a press on the name folds the PC`);
        await page.locator('section.machine-group[aria-label="PC Work PC"] .machine-name').click();
        assert.equal((await pcHeader(page, "Work PC")).expanded, true, `${label}: a second press opens it again`);
        await openPcMenu(page, "Work PC", phone);
        await settled(page);
        assert.equal((await pcHeader(page, "Work PC")).expanded, true, `${label}: opening the menu ${phone ? "with a held press" : "with a right click"} folds nothing`);
        const items = await menuItems(page);
        assert.equal(items[0], "new", `${label}: the menu starts with New workspace (${items.join(", ")})`);
        assert.ok(items.includes("rename") && items.includes("remove"), `${label}: and goes on with the PC's own actions (${items.join(", ")})`);
        assert.equal(await page.locator('.row-menu [data-item="new"], .row-sheet [data-item="new"]').getAttribute("aria-disabled"), null, `${label}: a connected PC's New workspace is on`);
        await page.locator('.row-menu [data-item="new"], .row-sheet [data-item="new"]').click();
        const dialog = page.locator(".new-session-modal");
        await dialog.waitFor();
        assert.ok((await dialog.getByRole("heading").first().innerText()).includes("Work PC"), `${label}: the menu's New workspace opens New workspace for Work PC`);
      });
      await check("a folded PC is one row, an open one ends with a short gap", { width, mode, twoPcs: true }, async (page, label) => {
        const rows = () => page.evaluate(() => {
          const box = (element: Element) => element.getBoundingClientRect();
          const [laptop, work] = [...document.querySelectorAll(".machine-list section.machine-group")];
          const lastRow = laptop!.querySelector(".machine-workspaces");
          return {
            head: box(document.querySelector(".machine-list")!).top,
            first: box(laptop!).top,
            laptop: { top: box(laptop!).top, bottom: box(laptop!).bottom, header: box(laptop!.querySelector(".machine-header")!).height, lastRow: lastRow ? box(lastRow).bottom : null },
            work: { top: box(work!).top, bottom: box(work!).bottom, header: box(work!.querySelector(".machine-header")!).height },
            clippedState: Math.max(...[...document.querySelectorAll(".machine-list .machine-state.visually-hidden")].map((line) => box(line).height)),
          };
        });
        const open = await rows();
        assert.ok(Math.abs(open.first - open.head) <= 1, `${label}: the first PC starts the list, with no PCs head above it (${open.first - open.head}px)`);
        assert.ok(open.clippedState <= 1, `${label}: a clipped state line is ${open.clippedState}px tall`);
        assert.ok(open.laptop.lastRow !== null && Math.abs(open.work.top - open.laptop.lastRow - 8) <= 1, `${label}: an open PC ends a --space-2 gap before the next PC (${open.laptop.lastRow === null ? "no rows" : open.work.top - open.laptop.lastRow}px)`);
        for (const pc of ["Laptop", "Work PC"]) await page.getByRole("button", { name: `Collapse ${pc}`, exact: true }).click();
        await page.waitForFunction(() => !document.querySelector(".machine-list .machine-workspaces"));
        const folded = await rows();
        assert.ok(Math.abs(folded.laptop.bottom - folded.laptop.top - folded.laptop.header) <= 1, `${label}: a folded PC is one row (${folded.laptop.bottom - folded.laptop.top}px for a ${folded.laptop.header}px header)`);
        assert.ok(Math.abs(folded.work.top - folded.laptop.bottom) <= 1, `${label}: no gap between folded PCs (${folded.work.top - folded.laptop.bottom}px)`);
        await shot(page, "pcs-folded", { width, mode });
      });
      await check("each list fades only at an edge with rows past it", { width, mode, twoPcs: true, height: 640 }, async (page, label) => {
        const agentsToggle = page.locator(".agent-section-toggle");
        if (await agentsToggle.getAttribute("aria-expanded") !== "true") await agentsToggle.click();
        await page.locator(".agent-resting-label button").click();
        assert.equal(await page.locator(".agent-resting-label button").getAttribute("aria-expanded"), "true");
        for (const list of [".machine-list", ".agent-list-contents"]) {
          const start = await fades(page, list);
          assert.ok(start.max > 40, `${label}: ${list} holds more rows than it shows (${start.max}px to scroll)`);
          await expectFades(page, list, 0, { top: false, bottom: true }, `${label}: ${list} at its top fades its foot alone`);
          await expectFades(page, list, 0.5, { top: true, bottom: true }, `${label}: ${list} in its middle fades both edges`);
          if (list === ".agent-list-contents") await shot(page, "fades-middle", { width, mode });
          await expectFades(page, list, 1, { top: true, bottom: false }, `${label}: ${list} at its end fades its head alone`);
        }
        await page.locator(".machine-list").evaluate((element) => { element.scrollTop = 0; });
        for (const pc of ["Laptop", "Work PC"]) await page.getByRole("button", { name: `Collapse ${pc}`, exact: true }).click();
        await page.waitForFunction(() => !document.querySelector(".machine-list .machine-workspaces"));
        await page.setViewportSize({ width, height: 900 });
        await page.waitForFunction(() => { const list = document.querySelector(".machine-list")!; return list.scrollHeight - list.clientHeight <= 1; });
        await expectFades(page, ".machine-list", null, { top: false, bottom: false }, `${label}: a PC list that holds all its rows fades neither edge`);
      });
      await check("a short Agents list fades neither edge", { width, mode, height: 1000 }, async (page, label) => {
        const agentsToggle = page.locator(".agent-section-toggle");
        if (await agentsToggle.getAttribute("aria-expanded") !== "true") await agentsToggle.click();
        assert.ok((await fades(page, ".agent-list-contents")).max <= 1, `${label}: the demo's agents fit their list`);
        await expectFades(page, ".agent-list-contents", null, { top: false, bottom: false }, `${label}: an Agents list that holds all its rows fades neither edge`);
        if (width <= 768) {
          for (const list of [".machine-list", ".agent-list-contents"]) {
            const bar = await page.locator(list).evaluate((element) => {
              const style = getComputedStyle(element);
              return { width: style.scrollbarWidth, gutter: style.scrollbarGutter };
            });
            assert.deepEqual(bar, { width: "auto", gutter: "auto" }, `${label}: phone ${list} keeps native scrollbars`);
          }
        }
      });
      await check("a disconnected PC's menu keeps New workspace, off", { width, mode, twoPcs: true, workOffline: true }, async (page, label) => {
        const phone = width <= 768;
        const at = await pcHeader(page, "Work PC");
        assert.equal(at.number, false, `${label}: a disconnected PC's header draws no count`);
        assert.deepEqual(at.controls, ["machine-title"], `${label}: the disconnected PC's header has no control but its title`);
        await openPcMenu(page, "Work PC", phone);
        const add = page.locator('.row-menu [data-item="new"], .row-sheet [data-item="new"]');
        assert.equal((await menuItems(page))[0], "new", `${label}: the menu still starts with New workspace`);
        assert.equal(await add.getAttribute("aria-disabled"), "true", `${label}: the offline PC's New workspace is off`);
        // Playwright counts aria-disabled as disabled: the press is forced to prove the item does nothing
        await add.click({ force: true });
        await settled(page);
        assert.equal(await page.locator(".new-session-modal").count(), 0, `${label}: New workspace that is off opens nothing`);
      });
      await check("a lone Host has no head at all", { width, mode }, async (page, label) => {
        const lone = await heads(page);
        assert.equal(await page.locator(".machine-group .machine-header").count(), 0, `${label}: the lone Host has no header`);
        assert.equal(lone.pcsHead, 0, `${label}: and no PCs head above it`);
      });
    }
    for (const width of [360, 390]) for (const mode of ["light", "dark"] as const) await check("a phone's drawer opens each PC's menu with a held press", { width, mode, twoPcs: true }, async (page, label) => {
      const header = (pc: string) => page.locator(`section.machine-group[aria-label="PC ${pc}"] .machine-header`);
      assert.equal(await page.locator(".app-header .new-workspace-button").count(), 0, `${label}: the top row over the drawer draws no +`);
      const open: Record<string, Awaited<ReturnType<typeof pcHeader>>> = {};
      for (const pc of ["Laptop", "Work PC"]) {
        await header(pc).scrollIntoViewIfNeeded();
        const at = open[pc] = await pcHeader(page, pc);
        assert.deepEqual(at.controls, ["machine-title", "machine-new"], `${label}: ${pc}'s header has no control but its title and its + (${at.controls.join(", ")})`);
        assert.equal(at.number, false, `${label}: ${pc}'s header draws no agent count`);
        assert.ok(at.title.height >= 44, `${label}: ${pc}'s title, which folds it, is a finger's 44 px tall (${at.title.height})`);
        assert.ok(at.titleTakesTap, `${label}: a tap on the middle of ${pc}'s title lands on it`);
        assert.ok(at.plusBox!.left + at.plusBox!.width <= at.drawerRight + 0.5, `${label}: ${pc}'s + ends inside the drawer`);
      }
      for (const pc of ["Laptop", "Work PC"]) await page.getByRole("button", { name: `Collapse ${pc}`, exact: true }).click();
      await page.waitForFunction(() => !document.querySelector(".machine-list .machine-workspaces"));
      for (const pc of ["Laptop", "Work PC"]) {
        await header(pc).scrollIntoViewIfNeeded();
        const folded = await pcHeader(page, pc);
        assert.ok(Math.abs(folded.title.right - open[pc]!.title.right) <= 0.5, `${label}: folding ${pc} keeps its name's room`);
      }
      for (const pc of ["Work PC", "Laptop"]) {
        await openPcMenu(page, pc, true);
        await settled(page);
        assert.equal(await page.locator(".row-sheet").count(), 1, `${label}: ${pc}'s menu is a sheet on a phone`);
        assert.equal((await pcHeader(page, pc)).expanded, false, `${label}: the held press leaves ${pc} folded`);
        const items = await menuItems(page);
        if (pc === "Laptop") assert.deepEqual(items, ["new", "sort-workspaces"], `${label}: this PC's menu holds New workspace and Sort workspaces by name`);
        else assert.equal(items[0], "new", `${label}: ${pc}'s menu starts with New workspace (${items.join(", ")})`);
        await page.locator('.row-sheet [data-item="new"]').tap();
        const dialog = page.locator(".new-session-modal");
        await dialog.waitFor();
        assert.ok((await dialog.getByRole("heading").first().innerText()).includes(pc), `${label}: ${pc}'s menu opens New workspace for ${pc}`);
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "detached" });
        await page.getByRole("button", { name: "Open workspace list", exact: true }).click();
        await page.waitForFunction(() => (document.querySelector(".sidebar.is-open")?.getBoundingClientRect().left ?? -1) >= -0.5);
      }
    });
    for (const mode of ["light", "dark"] as const) await check("a hybrid device opens a PC's menu on a right click", { width: 1280, mode, twoPcs: true, hybrid: true }, async (page, label) => {
      assert.deepEqual(await page.evaluate(() => [matchMedia("(hover: hover) and (pointer: fine)").matches, matchMedia("(any-pointer: coarse)").matches]), [true, true], `${label}: the browser answers as a hybrid device`);
      await page.locator('section.machine-group[aria-label="PC Work PC"] .machine-header').scrollIntoViewIfNeeded();
      await page.mouse.move(1272, 600);
      const rest = await pcHeader(page, "Work PC");
      assert.deepEqual(rest.controls, ["machine-title", "machine-new"], `${label}: the header has no control but its title and its +`);
      assert.equal(rest.number, false, `${label}: the header draws no agent count`);
      await openPcMenu(page, "Work PC", false);
      assert.equal(await page.locator(".row-menu").count(), 1, `${label}: the menu is a popover at this width`);
      assert.equal((await menuItems(page))[0], "new", `${label}: the menu starts with New workspace`);
    });
    for (const mode of ["light", "dark"] as const) await check("sidebar lists keep a quiet stable scrollbar that drags under the resize grip", { width: 1280, mode, twoPcs: true, height: 640 }, async (page, label) => {
      const agentsToggle = page.locator(".agent-section-toggle");
      if (await agentsToggle.getAttribute("aria-expanded") !== "true") await agentsToggle.click();
      const resting = page.locator(".agent-resting-label button");
      if (await resting.getAttribute("aria-expanded") !== "true") await resting.click();
      await page.waitForFunction(() => {
        const pcs = document.querySelector<HTMLElement>(".machine-list");
        const agents = document.querySelector<HTMLElement>(".agent-list-contents");
        return pcs !== null && agents !== null && pcs.scrollHeight > pcs.clientHeight + 20 && agents.scrollHeight > agents.clientHeight + 20;
      });

      const readBar = (selector: string) => page.locator(selector).evaluate((element: HTMLElement) => {
        const style = getComputedStyle(element);
        const border = parseFloat(style.borderRightWidth) || 0;
        const box = element.getBoundingClientRect();
        return {
          scrollbarWidth: style.scrollbarWidth,
          scrollbarGutter: style.scrollbarGutter,
          scrollbarColor: style.scrollbarColor,
          bar: element.offsetWidth - element.clientWidth - element.clientLeft - border,
          overflow: element.scrollHeight - element.clientHeight,
          top: box.top,
          right: box.right - border,
        };
      });
      const rowWidths = () => page.evaluate(() => ({
        workspace: document.querySelector<HTMLElement>(".machine-list .workspace-header")!.getBoundingClientRect().width,
        agent: document.querySelector<HTMLElement>(".agent-list-contents .agent-item")!.getBoundingClientRect().width,
      }));
      const isTransparentThumb = (color: string) => color.startsWith("rgba(0, 0, 0, 0)");

      // At rest: pointer outside the sidebar and no keyboard focus inside -> thin stable gutter, invisible thumb
      await page.mouse.move(900, 400);
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
      await settled(page);
      for (const list of [".machine-list", ".agent-list-contents"]) {
        const rest = await readBar(list);
        assert.equal(rest.scrollbarWidth, "thin", `${label}: ${list} uses a thin scrollbar`);
        assert.equal(rest.scrollbarGutter, "stable", `${label}: ${list} reserves a stable scrollbar gutter`);
        assert.ok(isTransparentThumb(rest.scrollbarColor), `${label}: ${list} hides its scrollbar at rest (${rest.scrollbarColor})`);
        assert.ok(rest.bar > 0 && rest.bar < 15, `${label}: ${list} thin bar is narrower than the 15 px classic bar (${rest.bar}px)`);
      }
      const overflowWidths = await rowWidths();

      // Pointer over the sidebar: thin thumb appears for both lists and rows do not shift
      const listBox = (await page.locator(".machine-list").boundingBox())!;
      await page.mouse.move(listBox.x + listBox.width / 2, listBox.y + 60, { steps: 4 });
      await settled(page);
      for (const list of [".machine-list", ".agent-list-contents"]) {
        const hovered = await readBar(list);
        assert.ok(!isTransparentThumb(hovered.scrollbarColor), `${label}: ${list} shows its scrollbar while the pointer is over the sidebar (${hovered.scrollbarColor})`);
      }
      const hoveredWidths = await rowWidths();
      assert.ok(Math.abs(hoveredWidths.workspace - overflowWidths.workspace) <= 0.5, `${label}: hovering keeps workspace row width (${overflowWidths.workspace} -> ${hoveredWidths.workspace})`);
      assert.ok(Math.abs(hoveredWidths.agent - overflowWidths.agent) <= 0.5, `${label}: hovering keeps agent row width (${overflowWidths.agent} -> ${hoveredWidths.agent})`);

      // Keyboard focus inside the list reveals the scrollbar while the pointer rests outside
      await page.mouse.move(900, 400);
      await page.locator(".machine-list .workspace-select").first().focus();
      await page.keyboard.press("ArrowDown");
      await settled(page);
      const focused = await readBar(".machine-list");
      assert.ok(!isTransparentThumb(focused.scrollbarColor), `${label}: keyboard focus inside .machine-list shows its scrollbar (${focused.scrollbarColor})`);
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
      await settled(page);
      assert.ok(isTransparentThumb((await readBar(".machine-list")).scrollbarColor), `${label}: blurring keyboard focus hides the scrollbar again`);

      // High contrast (prefers-contrast: more) always keeps a visible scrollbar even at rest
      await page.emulateMedia({ contrast: "more" });
      await settled(page);
      for (const list of [".machine-list", ".agent-list-contents"]) {
        const high = await readBar(list);
        assert.ok(!isTransparentThumb(high.scrollbarColor), `${label}: prefers-contrast: more keeps ${list} scrollbar visible at rest (${high.scrollbarColor})`);
      }
      await page.emulateMedia({ contrast: "no-preference" });
      await settled(page);

      // Dragging the thin scrollbar under the resize grip scrolls the list without resizing; the strip beside it still resizes
      const startList = await readBar(".machine-list");
      const startSidebar = await page.evaluate(() => {
        const grip = document.querySelector<HTMLElement>(".sidebar-resizer")!.getBoundingClientRect();
        return {
          width: Math.round(document.querySelector<HTMLElement>(".sidebar")!.getBoundingClientRect().width),
          gripLeft: grip.left,
          gripRight: grip.right,
        };
      });
      const barX = startList.right - startList.bar / 2;
      const barY = startList.top + startList.bar + 16;
      const HIT = (x: number, y: number) => page.evaluate(([px, py]) => {
        const element = document.elementFromPoint(px!, py!);
        return element?.closest(".sidebar-resizer") ? "grip" : element?.closest(".machine-list") ? "list" : String(element?.className ?? "nothing");
      }, [x, y]);
      await page.mouse.move(barX - 40, barY);
      await page.mouse.move(barX, barY, { steps: 4 });
      await page.waitForFunction(([px, py]) => document.elementFromPoint(px!, py!)?.closest(".machine-list") !== null, [barX, barY], { timeout: 5_000 });
      await page.mouse.down();
      await page.mouse.move(barX, barY + 80, { steps: 6 });
      await page.mouse.up();
      await page.waitForFunction(() => document.querySelector<HTMLElement>(".machine-list")!.scrollTop > 0, undefined, { timeout: 5_000 });
      const afterDragWidth = await page.evaluate(() => Math.round(document.querySelector<HTMLElement>(".sidebar")!.getBoundingClientRect().width));
      assert.equal(afterDragWidth, startSidebar.width, `${label}: dragging the thin scrollbar leaves sidebar width at ${startSidebar.width}px`);

      const stripX = startList.right + (startSidebar.gripRight - startList.right) / 2;
      await page.mouse.move(stripX, barY, { steps: 3 });
      await page.waitForFunction(([px, py]) => document.elementFromPoint(px!, py!)?.closest(".sidebar-resizer") !== null, [stripX, barY], { timeout: 5_000 });
      assert.equal(await HIT(stripX, barY), "grip", `${label}: the strip beside the thin scrollbar still hits the resize grip`);
      await page.mouse.down();
      await page.mouse.move(stripX + 30, barY, { steps: 3 });
      await page.mouse.up();
      await page.waitForFunction((was) => Math.round(document.querySelector<HTMLElement>(".sidebar")!.getBoundingClientRect().width) !== was, startSidebar.width, { timeout: 5_000 });
      const resizedWidth = await page.evaluate(() => Math.round(document.querySelector<HTMLElement>(".sidebar")!.getBoundingClientRect().width));
      assert.equal(resizedWidth, startSidebar.width + 30, `${label}: dragging the strip beside the thin scrollbar resizes the sidebar`);

      // Reset sidebar width, then grow viewport and fold Work PC + resting agents so neither list overflows: row width must not change
      await page.locator(".sidebar-resizer").dblclick({ force: true });
      await page.waitForFunction((want) => Math.round(document.querySelector<HTMLElement>(".sidebar")!.getBoundingClientRect().width) === want, startSidebar.width, { timeout: 5_000 });
      await page.locator(".machine-list").evaluate((element) => { element.scrollTop = 0; });
      await page.getByRole("button", { name: "Collapse Work PC", exact: true }).click();
      await resting.click();
      await page.setViewportSize({ width: 1280, height: 1200 });
      await page.waitForFunction(() => {
        const pcs = document.querySelector<HTMLElement>(".machine-list")!;
        const agents = document.querySelector<HTMLElement>(".agent-list-contents")!;
        return pcs.scrollHeight <= pcs.clientHeight + 1 && agents.scrollHeight <= agents.clientHeight + 1;
      });
      await settled(page);
      const fitWidths = await rowWidths();
      assert.ok(Math.abs(fitWidths.workspace - overflowWidths.workspace) <= 0.5, `${label}: workspace row width stays identical without overflow (${overflowWidths.workspace} -> ${fitWidths.workspace})`);
      assert.ok(Math.abs(fitWidths.agent - overflowWidths.agent) <= 0.5, `${label}: agent row width stays identical without overflow (${overflowWidths.agent} -> ${fitWidths.agent})`);
    });
    await check("forced colors fade no edge", { width: 1280, mode: "dark", twoPcs: true, height: 640, forcedColors: true }, async (page, label) => {
      await page.mouse.move(900, 400);
      await page.locator(".machine-list").evaluate((element) => { element.scrollTop = (element.scrollHeight - element.clientHeight) / 2; });
      await page.waitForFunction(() => document.querySelector(".machine-list")!.scrollTop > 0);
      for (const list of [".machine-list", ".agent-list-contents"]) {
        const styles = await page.locator(list).evaluate((element) => {
          const style = getComputedStyle(element);
          return { maskImage: style.maskImage, scrollbarColor: style.scrollbarColor };
        });
        assert.equal(styles.maskImage, "none", `${label}: ${list} has no mask`);
        assert.ok(!styles.scrollbarColor.startsWith("rgba(0, 0, 0, 0)"), `${label}: ${list} keeps a visible scrollbar in forced colors (${styles.scrollbarColor})`);
      }
    });
  } finally { await (hybridBrowser as Awaited<ReturnType<typeof chromium.launch>> | null)?.close(); }
});
