import { deepEqual, equal, ok } from "node:assert/strict";
import type { Locator, Page } from "playwright-core";
import type { Pane, Shape, Tab, Workspace } from "../../../packages/wire/v1.ts";
import type { Way } from "./run.ts";
import type { ScriptedPc } from "./server.ts";
import { chosen, keyboard } from "./ways.terminal.ts";
import { push } from "./shop.ts";
import { box, gone, openList, see, until, type Ways } from "./ways.ts";

/** What the list finds, holds and says, and the panes of a split tab. */
const DESK = { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 } }, NARROW = { ...DESK, size: { width: 700, height: 800 } };
const IPAD = { size: { width: 1024, height: 768 }, device: { platform: "MacIntel", touch: 5, userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Safari/605.1.15" } };
const path = (page: Page): string => new URL(page.url()).pathname;
const press = (page: Page, what: Locator): Promise<void> => page.viewportSize()!.width < 700 ? what.tap() : what.click();

/** Terminals more in a workspace, each in a tab of its own. */
function runs(pc: ScriptedPc, workspace: string, terminals: Record<string, string>): void {
  const space = pc.entities.get(`workspace:${workspace}`) as Workspace, ids = Object.keys(terminals);
  pc.put(...ids.flatMap((id): [Pane, Tab] => [{ kind: "pane", id, agent: null, status: "unknown", title: terminals[id]!, folder: "/home/me/shop" }, { kind: "tab", id: `${id}-tab`, name: null, shape: { pane: id }, alone: null }]), { ...space, panes: [...space.panes, ...ids], tabs: [...space.tabs, ...ids.map((id) => `${id}-tab`)] });
}
/** These panes in one tab of their workspace, every second one under the one before it; `share` of the room is the first one's. */
function split(pc: ScriptedPc, panes: readonly string[], share = .5, turned = false): void {
  const space = pc.entities.get("workspace:checkout") as Workspace, all = [...new Set([...space.panes, ...panes])];
  const shape = (left: readonly string[], down: boolean): Shape => left.length === 1 ? { pane: left[0]! } : { split: down ? "down" : "right", share, first: { pane: left[0]! }, second: shape(left.slice(1), !down) };
  for (const id of panes.slice(1)) pc.gone(`tab:${id}-tab`);
  pc.put({ kind: "tab", id: `${panes[0]!}-tab`, name: null, shape: shape(panes, turned), alone: null }, { ...space, panes: all, tabs: all.filter((id) => !panes.slice(1).includes(id)).map((id) => `${id}-tab`) });
}

/** Each terminal by some letters of its name, large or small, and by all of a name that stands in another one too. */
async function finds({ page, pc, pcs, open }: Way): Promise<void> {
  const field = page.locator(".list").getByRole("searchbox"), narrow = page.viewportSize()!.width < 700;
  pc.gone("question:q1");
  runs(pc, "checkout", { logs: "서버 로그", serve: "bun run Server" });
  runs(pcs.get("mini")!, "cli", { db: "DB console" });
  await open("/pane/pay/chat");
  if (narrow) await openList(page, open);
  /** The row of a workspace, which stands beside the one of the terminal. */
  const spaceOf = (name: string): Locator => page.locator(".workspace a", { has: page.locator(".title", { hasText: name }) }).first();
  for (const [words, address, title, space] of [["서버", "/pane/logs", "서버 로그", "checkout-api"], ["로그", "/pane/log", "로그", "brave-valley"], ["RUN SER", "/pane/serve", "bun run Server", "checkout-api"], ["conso", "/pc/mini/pane/db", "DB console", "cli-tools"]] as const) {
    for (const by of ["its own row", "the row of its workspace", "Enter"]) {
      if (narrow && path(page) !== "/") { await page.locator("a.back").tap(); await until(() => path(page) === "/"); }
      await field.fill(words);
      const own = page.locator(".agents a", { has: page.getByText(title, { exact: true }) });
      await see(own);
      equal(await own.count(), 1);
      if (by === "Enter") await field.press("Enter"); else await press(page, by === "its own row" ? own : spaceOf(space));
      await until(() => path(page).startsWith(address)).catch(() => { throw new Error(`${by} leads whoever looks for "${words}" to ${path(page)} and not to ${address}`); });
      // from another one the next time
      if (narrow) { await page.locator("a.back").tap(); await until(() => path(page) === "/"); }
      await field.fill("");
      await press(page, page.locator('.agents [data-row="|retry"] a'));
      await until(() => path(page).startsWith("/pane/retry"));
    }
  }
  if (narrow) await page.locator("a.back").tap();
  // and once nobody looks for one any more the list has only agents
  await field.fill("");
  await gone(page.locator(".agents").getByText("서버 로그"));
}

/** Of the buttons in the heads of the panes, those that have not each of their edges for themselves. */
const covered = (page: Page): Promise<string[]> => page.locator("[data-pane] header :is(button, a:not(.flex-1))").evaluateAll((all) => all.flatMap((one) => {
  const { left, right, top, bottom, width, height } = one.getBoundingClientRect(), [x, y] = [left + width / 2, top + height / 2];
  if (!width || !height) return [];
  const lost = ([["top", x, top + 1], ["bottom", x, bottom - 1], ["left", left + 1, y], ["right", right - 1, y]] as const).filter(([, x, y]) => !one.contains(document.elementFromPoint(x, y))).map(([edge]) => edge);
  return lost.length > 0 ? [`${one.getAttribute("aria-label")}: ${lost.join()}`] : [];
}));

/** Somebody writes in one pane of a tab, and chooses the other one there, which only its terminal can answer: that has nowhere to write until the question is gone. `all`: what they press until then, and whether they go on writing there. "late": a slow phone hands the keyboard back to the button only then. */
const goesOn = (...all: (readonly [keys: readonly string[], stays: boolean])[]) => async ({ page, pc, open }: Way): Promise<void> => {
  const writes = (pane: string): Promise<boolean> => page.evaluate((pane) => document.activeElement!.matches(`[data-pane="${pane}"] textarea`), pane), has = (): Promise<string> => page.evaluate(() => document.activeElement!.outerHTML.slice(0, 160));
  const menu = page.getByRole("menu").or(page.getByRole("dialog").filter({ hasText: "Cancel" })), other = menu.locator('a[href*="/pane/pay"]'), narrow = page.viewportSize()!.width < 700;
  split(pc, ["retry", "pay"]);
  await chosen(page, { settings: { defaultView: "chat" } });
  for (const [keys, stays] of all) {
    pc.put({ ...push(), options: [] });
    await open("/pane/retry/chat");
    await until(async () => { await box(page).focus(); return writes("retry"); });
    // it comes behind the page, and with it the key that looks for something
    await page.locator(".list").first().waitFor({ state: "attached" });
    await press(page, page.locator('[data-tab="retry-tab"] a'));
    await see(other);
    // what comes up from below chooses nothing under a finger that is still on its way
    if (narrow) await page.waitForTimeout(650);
    await press(page, other);
    await see(page.getByText("Answer it in the terminal."));
    await gone(menu);
    for (const key of keys) if (key === "late") { await page.waitForTimeout(600); await page.locator("[data-tab] button").first().evaluate((button) => { (button as HTMLElement).focus(); }); } else await page.keyboard.press(key);
    if (!stays) await until(async () => !(await has()).startsWith("<body"));
    await page.waitForTimeout(200);
    const had = await has();
    pc.gone("question:q1");
    if (stays) await until(() => writes("pay")).catch(async () => { throw new Error(`after ${keys.join()} the keyboard is with ${await has()}`); }); else { await page.waitForTimeout(400); deepEqual([keys, await has()], [keys, had]); }
  }
};

export const LIST_WAYS: Ways = {
  "whoever finds a terminal by its name in the list is in that one after a press on its row, on that of its workspace and after Enter (#5483)": { ...DESK, walk: finds },
  "on a phone a tap on a terminal that was found, or on its workspace, leads into that one too, and so does Enter (#5483)": { walk: finds },

  "an agent that somebody started in a terminal stands by how it does and is counted while both are found, in the list and under its workspace (#8891)": { ...DESK, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    runs(pc, "checkout", { shell: "build shell", worker: "build worker" });
    pc.change("worker", { agent: { id: "claude", name: "Claude Code" }, status: "working", since: Date.now(), parent: "shell" });
    const row = (id: string): Locator => page.locator(`.list [data-row="|${id}"]`), field = page.locator(".list").getByRole("searchbox");
    await open("/pane/pay/chat");
    await field.fill("build");
    await see(row("shell"));
    deepEqual(await page.locator(".agents section").evaluateAll((all) => all.map((one) => [one.getAttribute("aria-label"), ...[...one.querySelectorAll(".title")].map((title) => title.textContent)])), [["Working", "build worker"], ["Terminal", "build shell"]]);
    equal((await page.getByRole("button", { name: /^Agents/ }).innerText()).replace(/\s+/g, " ").trim(), "Agents 1");
    await chosen(page, { "sidebar-agent-tree": true, "sidebar-hide-agents-list": true });
    await page.reload();
    await field.fill("build");
    await see(row("shell"));
    // one stands beside the other, and not a step further in as a helper does
    equal((await row("worker").boundingBox())!.x, (await row("shell").boundingBox())!.x);
  } },

  "an agent that pauses between two steps keeps its place in the list, however often, and stands at rest once that has taken 15 seconds; what needs somebody or is done is there at once (#6994)": { ...DESK, async walk({ page, pc, open }) {
    await page.clock.install();
    pc.gone("question:q1");
    await open("/pane/count/chat");
    const heads = (): Promise<string[]> => page.locator(".agents section").evaluateAll((all) => all.map((one) => `${one.getAttribute("aria-label")}: ${[...one.querySelectorAll(".title")].map((title) => title.textContent).join(", ")}`));
    // by the clock of the page, which goes on in leaps
    const tells = async (status: Pane["status"], more: Partial<Pane> = {}): Promise<void> => { pc.change("retry", { status, since: await page.evaluate("Date.now()"), ...more }); };
    await see(page.locator('.agents [data-row="|retry"]'));
    await page.mouse.move(800, 400);
    const before = await heads(), stays = async (when: string): Promise<void> => { await page.waitForTimeout(150); deepEqual([when, await heads()], [when, before]); };
    ok(before.some((head) => /^Working: .*재시도 테스트/.test(head)));
    for (const ms of [100, 3_000, 14_000]) {
      await tells("idle");
      await stays(`it pauses for ${ms} ms`);
      await page.clock.fastForward(ms);
      await stays(`it has paused for ${ms} ms`);
      await tells("working");
      await stays(`it goes on after ${ms} ms`);
    }
    // folded to its marks in the middle of a pause, and unfolded again
    const mark = page.getByRole("navigation", { name: "Workspaces" }).getByRole("link", { name: "재시도 테스트" });
    await tells("idle");
    await page.getByRole("button", { name: "Hide workspace list" }).click();
    await see(mark.getByRole("img", { name: "Working" }));
    await page.getByRole("button", { name: "Show workspace list" }).click();
    await see(page.locator('.agents [data-row="|retry"]'));
    await stays("it was folded meanwhile");
    await page.clock.fastForward(16_000);
    const isUnder = (group: string): Promise<boolean> => page.locator(`.agents section[aria-label="${group}"]`).getByText("재시도 테스트").isVisible();
    await until(async () => !(await heads()).some((head) => /^Working: .*재시도 테스트/.test(head)));
    for (const [status, group] of [["done", "Done"], ["blocked", "Needs you"]] as const) { await tells("working"); await until(() => isUnder("Working")); await tells(status); await until(() => isUnder(group)); }
    await tells("working");
    await until(() => isUnder("Working"));
    await tells("idle", { failed: true });
    await until(() => isUnder("Needs you"));
    // the marks tell the end of a pause as well
    await tells("working", { failed: undefined });
    await page.getByRole("button", { name: "Hide workspace list" }).click();
    await see(mark.getByRole("img", { name: "Working" }));
    await tells("idle");
    await page.waitForTimeout(150);
    ok(await mark.getByRole("img", { name: "Working" }).isVisible());
    await page.clock.fastForward(16_000);
    await gone(mark.getByRole("img", { name: "Working" }));
  } },

  "a pause of an agent is over also where somebody sets the clock of the device back meanwhile, and nothing else happens (#8891)": { ...DESK, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await page.addInitScript("{ const now = Date.now; globalThis.back = 0; Date.now = () => now() - back; }");
    await open("/pane/count/chat");
    const works = page.locator('.agents section[aria-label="Working"]').getByText("재시도 테스트");
    await see(works);
    // it has rested for most of the time already, as its PC says
    pc.change("retry", { status: "idle", since: await page.evaluate<number>("Date.now()") - 14_000 });
    await page.waitForTimeout(200);
    await page.evaluate("back = 1_500");
    await gone(works).catch(() => { throw new Error("it works for good"); });
  } },

  "the open tab of a phone is called by the pane that it shows, a tap on it lists all of its panes, and whoever wrote goes on writing in the one they choose (#4127, #4145)": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    runs(pc, "checkout", { shell: "bun run dev", notes: "메모" });
    for (const id of ["shell", "notes"]) pc.terminal(id).print("$ ");
    const titles: Record<string, string> = { pay: "결제 중복 막기", retry: "재시도 테스트", export: "내보내기 버튼", shell: "bun run dev", notes: "메모" };
    const writes = (id: string): Promise<boolean> => page.evaluate((id) => document.activeElement?.matches(`[data-pane="${id}"] :is(textarea, input)`) === true, id);
    let up = false;
    // the menu of a tab comes behind the page, and a simple one stands in for it until then
    const comes = pc.hold(/\/pane-menu-/), sheet = page.getByRole("dialog").filter({ hasText: "Cancel" });
    for (const [panes, picks, menu] of [[["pay", "shell"], ["shell", "pay"], "button:not([data-asks])"], [["shell", "retry", "notes"], ["notes", "retry"], "button[data-asks]"], [["export", "pay", "shell", "retry"], ["retry", "shell", "pay"], "button[data-asks]"]] as const) {
      split(pc, panes);
      if (menu === "button[data-asks]") comes();
      await open(`/pane/${panes[0]}`);
      const tab = page.locator(`[data-tab="${panes[0]}-tab"]`);
      await see(tab.locator(menu));
      for (const [i, pane] of picks.entries()) {
        const was = i > 0 ? picks[i - 1]! : panes[0];
        await until(async () => (await tab.locator("a").innerText()).startsWith(titles[was]!));
        // somebody writes there or not, one after the other
        const wrote = i % 2 === 0;
        if (wrote) await until(async () => { await page.locator(`[data-pane="${was}"] textarea`).first().focus(); return writes(was); }); else await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
        if (wrote !== up) await keyboard(page, up = wrote);
        await tab.locator("a").tap();
        for (const id of panes) await see(sheet.getByRole("button", { name: titles[id]! }).or(sheet.getByRole("link", { name: titles[id]! })));
        // what comes up from below chooses nothing under a finger that is still on its way
        await page.waitForTimeout(650);
        // a sheet that is gone in the very moment in which the pane takes the keyboard hands that back to its button right after
        await page.evaluate((pane) => {
          let pressed = Infinity;
          const over = new AbortController(), { signal } = over;
          addEventListener("click", () => { pressed = performance.now(); }, { capture: true, signal });
          addEventListener("focusin", ({ target }) => {
            if (!(target as Element).matches(`[data-pane="${pane}"] :is(textarea, input)`)) return;
            over.abort();
            if (performance.now() - pressed < 400) queueMicrotask(() => { document.querySelector<HTMLElement>("[data-tab] button[aria-haspopup]")!.focus(); });
          }, { signal });
        }, pane);
        await sheet.locator(`a[href*="/pane/${pane}"]`).tap();
        await until(() => path(page).startsWith(`/pane/${pane}`));
        await gone(sheet);
        await until(async () => (await tab.locator("a").innerText()).startsWith(titles[pane]!));
        if (wrote) await until(() => writes(pane)).catch(async () => { throw new Error(`${pane} beside ${was} does not take the keyboard along: ${await page.evaluate<string>("document.activeElement?.outerHTML.slice(0, 200)")}`); }); else equal(await writes(pane), false);
      }
      for (const id of panes.slice(1)) pc.put({ kind: "tab", id: `${id}-tab`, name: null, shape: { pane: id }, alone: null });
    }
    // but not whoever closes that again, and goes to the other one by the list
    split(pc, ["pay", "retry"]);
    await open("/pane/pay");
    await until(async () => { await box(page).focus(); return writes("pay"); });
    await page.locator('[data-tab="pay-tab"] a').tap();
    await page.waitForTimeout(650);
    await sheet.getByText("Cancel").tap();
    await gone(sheet);
    await page.locator("a.back").tap();
    await page.locator('.agents [data-row="|retry"] a').tap();
    await until(() => path(page).startsWith("/pane/retry"));
    await see(box(page));
    await page.waitForTimeout(300);
    equal(await writes("retry"), false);
    // nor does it come up later on for who chose one that has no place to write, over the dialog they want to see
    await until(async () => { await box(page).focus(); return writes("retry"); });
    await page.locator('[data-tab="pay-tab"] a').tap();
    await page.waitForTimeout(650);
    pc.put({ ...push(), options: [] });
    await sheet.locator('a[href*="/pane/pay"]').tap();
    await page.getByRole("link", { name: "See the terminal" }).tap();
    await until(() => path(page) === "/pane/pay/terminal");
    await see(page.locator('[data-pane="pay"] .terminal'));
    await page.waitForTimeout(500);
    equal(await writes("pay"), false);
  } },

  "whoever wrote and chose another pane of the tab has the keyboard there once it has a place to write, whatever they typed until then, but not where they went on to something else with a key (#8891)": { ...NARROW, walk: goesOn([["late", "Space", "l"], true], [["Control+Shift+K"], false]) },
  "so it is on a phone with a keyboard of its own (#8891)": { walk: goesOn([["l", "Space", "Shift+I", "Backspace", "ArrowUp"], true], [["Tab", "Tab"], false]) },

  "whoever wrote on a phone that is too low for the row of the only tab goes on writing in the pane that they choose by the menu of the page (#4145, #8924)": { size: { width: 390, height: 600 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const space = pc.entities.get("workspace:checkout") as Workspace, sheet = page.getByRole("dialog").filter({ hasText: "Cancel" }), entry = (name: string | RegExp): Locator => sheet.getByRole("button", { name }).or(sheet.getByRole("link", { name })).first();
    const writes = (id: string): Promise<boolean> => page.evaluate((id) => document.activeElement!.matches(`[data-pane="${id}"] textarea`), id);
    split(pc, ["pay", "retry"]);
    pc.put({ ...space, panes: ["pay", "retry"], tabs: ["pay-tab"] });
    await open("/pane/pay/chat");
    for (const [from, to, name] of [["pay", "retry", "재시도 테스트"], ["retry", "pay", "결제 중복 막기"]] as const) {
      await until(async () => { await box(page).focus(); return writes(from); });
      equal(await page.getByRole("navigation", { name: space.name }).count(), 0);
      await page.locator("main > header").getByRole("button", { name: "More" }).tap();
      await see(entry("Copy link"));
      // what comes up from below chooses nothing under a finger that is still on its way
      await page.waitForTimeout(650);
      await entry(/^Tab 1/).tap();
      await see(entry(name));
      await page.waitForTimeout(650);
      await entry(name).tap();
      await until(() => path(page).startsWith(`/pane/${to}`));
      await gone(sheet);
      await until(() => writes(to)).catch(async () => { throw new Error(`${to} does not take the keyboard along: ${await page.evaluate<string>("document.activeElement.outerHTML.slice(0, 160)")}`); });
    }
  } },

  "a click on a tab with a key held is left to the browser, which opens it in a tab or a window of its own, also on the open split tab of a narrow window, where one without lists its panes (#8891)": { ...NARROW, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    split(pc, ["pay", "retry"]);
    await open("/pane/pay/chat");
    const tab = (id: string): Locator => page.locator(`[data-tab="${id}-tab"] a`), other = page.getByRole("menu").or(page.getByRole("dialog").filter({ hasText: "Cancel" })).locator('a[href*="/pane/retry"]');
    await see(tab("pay"));
    // here it has nothing to do with what is left to it
    await page.evaluate("globalThis.left = []; addEventListener('click', (event) => { left.push(!event.defaultPrevented); event.preventDefault(); })");
    for (const id of ["pay", "export"]) for (const held of ["Control", "Meta", "Shift", "Alt"] as const) {
      await tab(id).click({ modifiers: [held] });
      deepEqual([id, held, await page.evaluate("left.splice(0)")], [id, held, [true]]);
    }
    deepEqual([await other.count(), path(page)], [0, "/pane/pay/chat"]);
    await tab("pay").click();
    await see(other);
  } },

  "the line of a split leaves a finger every button in the heads beside it, whole, wherever it stands (#3704)": { ...IPAD, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    split(pc, ["pay", "retry"]);
    await open("/pane/pay/chat");
    const lines = page.getByRole("separator", { name: "Resize split" });
    await see(lines);
    for (const [panes, share, turned] of [[["pay", "retry"], .5, false], [["pay", "retry"], .3, true], [["pay", "retry"], .62, true], [["pay", "retry", "export"], .45, false], [["pay", "retry", "export"], .55, true]] as const) {
      split(pc, panes, share, turned);
      await until(async () => await lines.count() === panes.length - 1 && await page.locator("main [data-pane] header").count() === panes.length);
      // the panes go to their places, and on a computer with much to do that takes longer
      await page.waitForTimeout(350);
      let lost = await covered(page);
      for (let looks = 0; lost.length > 0 && looks < 100; looks++) { await page.waitForTimeout(50); lost = await covered(page); }
      deepEqual([panes.length, share, turned, lost], [panes.length, share, turned, []]);
    }
  } },

  "what somebody looks for in the changed lines is in sight however long its line is, wherever it stands in that and however wide the window (#2156)": { ...DESK, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const lines = [[1, 0], [40, 1], [700, .5], [700, 1], [1_600, .1], [1_600, .98]].map(([words, at], nth) => { const all = Array.from({ length: words! }, (_, i) => `word${i}`); all.splice(Math.round(words! * at!), 0, `needle${nth}`); return all.join(" "); });
    pc.patches.set("src/routes/payments.ts", `diff --git a/src/routes/payments.ts b/src/routes/payments.ts\n--- a/src/routes/payments.ts\n+++ b/src/routes/payments.ts\n@@ -1,2 +1,${lines.length + 2} @@\n const one = 1;\n${lines.map((line) => `+${line}\n`).join("")} const two = 2;\n`);
    const button = (name: string): Locator => page.getByRole("button", { name, exact: true }), field = page.getByRole("searchbox", { name: "Find in these lines" });
    for (const [width, height] of [[1200, 800], [700, 500], [390, 844]] as const) {
      await page.setViewportSize({ width, height });
      await open("/pane/pay/changes");
      await button("src/routes/payments.ts").click();
      await button("Find in these lines").click();
      for (const nth of lines.keys()) {
        await field.fill(`needle${nth}`);
        await see(page.getByText("1 of 1", { exact: true }));
        const inSight = (): Promise<boolean> => page.locator(".lines").evaluate((box) => { const { top, bottom } = box.getBoundingClientRect(), found = box.querySelector("[data-mark] mark")?.getBoundingClientRect(); return found !== undefined && found.height > 0 && found.top >= top - 1 && found.bottom <= bottom + 1; });
        await until(inSight).catch(() => { throw new Error(`the ${nth + 1}. line at ${width}x${height} keeps its word out of sight`); });
      }
    }
  } },

  "PCs that are all folded leave no empty room above the agents, whatever height somebody gave them, and what stands at the foot stays there (#780)": { ...DESK, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    for (let i = 0; i < 24; i++) pc.put({ kind: "pane", id: `more${i}`, title: `agent ${i}`, folder: "/work", agent: { id: "claude", name: "Claude Code" }, status: "working", since: Date.now() });
    pc.put({ ...pc.entities.get("workspace:checkout") as Workspace, panes: ["pay", "export", "retry", ...Array.from({ length: 24 }, (_, i) => `more${i}`)] });
    const names = [/^쓰래드리퍼/, /^맥미니/, /^호스트해치/], of = (name: RegExp): Locator => page.locator(".pc h3").getByRole("button", { name }).first();
    /** Where the agents begin, how far under the last PC that is, and how far above the lower edge the foot ends. */
    const stands = (): Promise<{ top: number; gap: number; foot: number }> => page.evaluate(() => { const bottom = (one: Element): number => one.getBoundingClientRect().bottom, { top } = document.querySelector(".agents")!.getBoundingClientRect(); return { top: Math.round(top), gap: Math.round(top - Math.max(...[...document.querySelectorAll(".pc h3")].map(bottom))), foot: Math.round(innerHeight - bottom(document.querySelector(".list > footer")!)) }; });
    for (const [height, drawn] of [[800, null], [600, "420"], [1000, "150"]] as const) {
      await page.setViewportSize({ width: 1200, height });
      await open("/pane/pay/chat");
      await page.evaluate((drawn) => { localStorage.removeItem("ovis:next-folds"); if (drawn) localStorage.setItem("ovis:next-folders-height", drawn); else localStorage.removeItem("ovis:next-folders-height"); }, drawn);
      await page.reload();
      for (const name of names) await see(of(name));
      await see(page.locator(".workspace").getByText("landing"));
      const wide = await stands();
      for (const name of names) await of(name).click();
      await until(async () => (await stands()).gap < 20).catch(async () => { throw new Error(`${height} px high, ${drawn ?? "none"} given: ${JSON.stringify(await stands())}`); });
      equal((await stands()).foot, 0);
      // folded as well, the agents leave the foot where it is
      await page.getByRole("button", { name: /^Agents/ }).click();
      await until(async () => await page.locator(".agents .scrolls").count() === 0);
      deepEqual([(await stands()).foot, (await stands()).gap < 20], [0, true]);
      await page.getByRole("button", { name: /^Agents/ }).click();
      // and it has its room again as soon as something stands there
      for (const name of names) await of(name).click();
      await until(async () => { const now = await stands(); return now.top === wide.top && now.foot === 0; }).catch(async () => deepEqual([height, drawn, await stands()], [height, drawn, wide]));
    }
  } },

  "whoever asks for more contrast sees the lines, and with the colours of the system what is open has a bar, in a light theme, a dark one and another (#5416)": { ...DESK, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    for (const settings of [{ theme: "light" }, { theme: "dark" }, { theme: "light", lightTheme: "amber" }]) {
      await open("/pane/retry/chat");
      await page.evaluate((settings) => localStorage.setItem("ovis:settings", JSON.stringify(settings)), settings);
      await page.reload();
      await see(page.locator(".agents [aria-current]"));
      // a line of the page itself, against the ground beside it
      const seen = (): Promise<number> => page.evaluate(() => {
        const ink = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!, edge = document.querySelector(".list > footer")!, parts = (colour: string): number[] => { ink.fillStyle = colour; ink.fillRect(0, 0, 1, 1); return [...ink.getImageData(0, 0, 1, 1).data.slice(0, 3)]; };
        const light = (colour: number[]): number => [.2126, .7152, .0722].reduce((sum, share, i) => { const part = colour[i]! / 255; return sum + share * (part <= .04045 ? part / 12.92 : ((part + .055) / 1.055) ** 2.4); }, .05);
        const [a, b] = [parts(getComputedStyle(document.querySelector(".list")!).backgroundColor), parts(getComputedStyle(edge).borderTopColor)].map(light) as [number, number];
        return Math.max(a, b) / Math.min(a, b);
      });
      const usual = await seen();
      await page.emulateMedia({ contrast: "more" });
      await until(async () => await seen() >= 3).catch(async () => { throw new Error(`${JSON.stringify(settings)}: ${await seen()} to 1, and ${usual} without`); });
      ok(usual < 3);
      await page.emulateMedia({ contrast: "no-preference", forcedColors: "active" });
      const bar = (what: Locator): Promise<number> => what.first().evaluate((one) => parseFloat(getComputedStyle(one).borderLeftWidth));
      for (const part of [".agents a", ".workspace a", "[data-tab] a"]) deepEqual([part, await bar(page.locator(`${part}[aria-current]`)) > 1, await bar(page.locator(`${part}:not([aria-current])`))], [part, true, 0]);
      await page.emulateMedia({ forcedColors: "none" });
    }
  } },

  "the key that holds a message is turned off in the settings, stays so, and is there again once somebody wants it (#4793)": { ...DESK, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const row = page.locator("[data-row]").filter({ hasText: "Hold message in chat" }), held = page.locator(".mine", { hasText: "Then the tests" });
    const chooses = async (option: string): Promise<void> => { await open("/settings/shortcuts"); await see(row); await row.getByRole("combobox", { name: "Hold message in chat" }).click(); await page.getByRole("option", { name: option, exact: true }).click(); await see(row.getByRole("combobox").getByText(option, { exact: true })); };
    const tries = async (): Promise<string> => { await open("/pane/export/chat"); await box(page).fill("Then the tests"); await box(page).press("Alt+Enter"); await page.waitForTimeout(400); return (await box(page).inputValue()).trim(); };
    await chooses("Off");
    equal(await page.evaluate("JSON.parse(localStorage.getItem('ovis:settings')).shortcutOverrides['hold-message']"), null);
    // it stands there as it was written, and is not kept back
    equal(await tries(), "Then the tests");
    equal(await held.count(), 0);
    await box(page).fill("");
    await chooses("Alt+Enter");
    equal(await page.evaluate("'hold-message' in (JSON.parse(localStorage.getItem('ovis:settings')).shortcutOverrides ?? {})"), false);
    equal(await tries(), "");
    await see(held);
  } },

  "what plugins of herdr attached to a pane stands under its name in the list, for as long as they say it and its PC is there, and an agent that nobody knows has a letter for a sign (#817, #1341, #1402)": { ...DESK, async walk({ page, pc, pcs, open }) {
    pc.gone("question:q1");
    const row = (key: string): Locator => page.locator(`.agents [data-row="${key}"]`), mini = pcs.get("mini")!;
    pc.change("retry", { notes: ["5h 95% · Wk 67%", "3/7"] });
    pc.change("count", { agent: { id: "\uf489 custom", name: "\uf489 custom" }, status: "working" });
    mini.change("flag", { notes: ["<b>needs a login</b>"] });
    await open("/pane/pay/chat");
    await see(row("|retry").getByText("5h 95% · Wk 67% · 3/7", { exact: true }));
    // as it is written, and no more than a line of the row however long
    await see(row("/pc/mini|flag").getByText("<b>needs a login</b>", { exact: true }));
    equal(await row("|pay").locator("> small").count(), 0);
    await until(async () => await row("|count").locator(".mark").innerText() === "C");
    const { height } = (await row("|retry").boundingBox())!;
    pc.change("retry", { notes: ["much more than there is room for ".repeat(12)] });
    await see(row("|retry").getByText(/^much more/));
    const long = (await row("|retry").boundingBox())!;
    deepEqual([long.height, await row("|retry").evaluate((one) => one.scrollWidth <= one.clientWidth)], [height, true]);
    ok((await row("|retry").locator("a").getAttribute("title"))!.includes("room for much more"));
    // a press on that line is one on the row
    const line = (await row("|retry").locator("> small").boundingBox())!;
    await page.mouse.click(line.x + 60, line.y + line.height / 2);
    await until(() => path(page).startsWith("/pane/retry"));
    pc.change("retry", { notes: undefined });
    await until(async () => await row("|retry").locator("> small").count() === 0);
    mini.off = true;
    mini.cut();
    await gone(row("/pc/mini|flag").getByText("needs a login"));
  } },

  "on a phone the menu of an agent has all that plugins of herdr say of its pane, with what there is to do in reach however much that is (#1402)": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("retry", { notes: Array.from({ length: 60 }, (_, i) => `limit ${i} at ${i * 7 % 100}%`) });
    await open("/");
    await page.locator('.agents [data-row="|retry"]').getByRole("button", { name: /^Actions for/ }).tap();
    const sheet = page.getByRole("dialog", { name: "재시도 테스트" }), notes = sheet.getByText(/^limit 0 at 0%/), mute = sheet.getByRole("button", { name: "Mute alerts" });
    await see(mute);
    ok((await notes.innerText()).endsWith("limit 59 at 13%"));
    // it comes up from below
    await until(async () => { const box = await mute.boundingBox(); return box !== null && box.y + box.height <= 844; });
    ok(await notes.evaluate((one) => one.scrollHeight > one.clientHeight && one.clientHeight <= innerHeight / 3 + 1 && one.scrollWidth <= one.clientWidth));
    // and as they change they do there too
    pc.change("retry", { notes: ["3/7"] });
    await see(sheet.getByText("3/7", { exact: true }));
    pc.change("retry", { notes: undefined });
    await gone(sheet.getByText("3/7", { exact: true }));
  } },

  "the tab of the browser has a sign while the agent works that one looks at, but none once its PC is off (#2571)": { ...DESK, async walk({ page, pc, pcs, open }) {
    pc.gone("question:q1");
    for (const id of ["pay", "export"]) pc.change(id, { status: "idle" });
    await open("/pane/retry/chat");
    for (const [status, title] of [["working", "◐ 재시도 테스트 · Ovis"], ["idle", "재시도 테스트 · Ovis"], ["working", "◐ 재시도 테스트 · Ovis"], ["blocked", "(1) 재시도 테스트 · Ovis"]] as const) { pc.change("retry", { status }); await until(async () => await page.title() === title).catch(async () => equal(await page.title(), title)); }
    const mini = pcs.get("mini")!, isSaid = async (): Promise<boolean> => (await page.title()).includes("◐ ");
    mini.change("flag", { status: "working" });
    await open("/pc/mini/pane/flag/chat");
    await until(isSaid);
    mini.off = true;
    mini.cut();
    await until(async () => !(await isSaid()));
  } },

  "whoever has the agents under their workspaces has them there as soon as the list is, and sees no other before": { ...DESK, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await chosen(page, { "sidebar-agent-tree": true });
    // how each workspace stands in the first picture that has any
    await page.addInitScript(() => {
      const first = (): void => { const all = document.querySelectorAll(".workspace"); if (all.length === 0) return void requestAnimationFrame(first); Object.assign(globalThis, { first: [...all].map((one) => one.querySelectorAll("[data-row]").length) }); };
      requestAnimationFrame(first);
    });
    await open("/pane/pay/chat");
    await until(() => page.evaluate("globalThis.first !== undefined"));
    ok((await page.evaluate<number[]>("first"))[0]! >= 3, JSON.stringify(await page.evaluate("first")));
  } },
};
