import { deepEqual, equal, ok } from "node:assert/strict";
import type { Locator, Page } from "playwright-core";
import { talk } from "./shop.ts";
import { box, gone, leftBelow, picks, see, tap, until, type Ways } from "./ways.ts";
import { entry, menuOf, row, withTrees } from "./ways.menus.ts";
import { fingers } from "./ways.terminal.ts";

/** New work lies over the screen it was asked for from, as today's does. */
const PC = { size: { width: 1440, height: 900 }, device: { platform: "Linux x86_64", touch: 0 } };
const path = (page: Page): string => new URL(page.url()).pathname;
const field = (page: Page, name: string): Locator => page.getByRole("textbox", { name, exact: true });
const agent = (page: Page): Locator => page.getByRole("combobox", { name: "Agent", exact: true });
const keep = (on: Locator): Promise<void> => on.evaluate((el) => { Object.assign(el, { kept: true }); });
const kept = (on: Locator): Promise<boolean> => on.evaluate((el) => (el as unknown as { kept?: boolean }).kept === true);
const active = (on: Locator): Promise<boolean> => on.evaluate((el) => el.contains(el.ownerDocument.activeElement));
/** What is in it scrolls nowhere. */
const whole = (on: Locator): Promise<boolean> => on.evaluate((el) => [...el.querySelectorAll("*")].every((one) => one.tagName === "TEXTAREA" || one.scrollHeight <= one.clientHeight + 1 || !/auto|scroll/.test(getComputedStyle(one).overflowY)));

export const NEW_WAYS: Ways = {
  "new work lies over a chat, which stays as it is, and every way out leads back there with what was written kept": { ...PC, async walk({ page, pc, open }) {
    withTrees(pc);
    pc.gone("question:q1");
    pc.chats.set("pay", talk(...Array.from({ length: 120 }, (_, i) => ({ type: "text" as const, text: `Turn line ${i} with enough words to take space.` }))));
    await open("/next/pane/pay");
    const log = page.locator("[role=log]"), popup = page.getByRole("dialog", { name: /^New worktree/ });
    await see(log.getByText("Turn line 119"));
    await box(page).fill("half a message");
    await log.evaluate((el) => { el.scrollTop = getComputedStyle(el).flexDirection === "column-reverse" ? -800 : 800; });
    await keep(log);
    let place = -1;
    await until(async () => { const was = place; await Bun.sleep(400); place = await leftBelow(log); return place === was; });
    const stays = async (): Promise<void> => { equal(await kept(log), true, "the chat was made anew"); equal(await leftBelow(log), place); equal(await box(page).inputValue(), "half a message"); };
    const opens = async (): Promise<void> => { await menuOf(page, row(page, "workspace", "|checkout")); await entry(page, "New worktree").click(); await see(popup); await until(() => active(field(page, "Branch"))); };
    await opens();
    equal(path(page), "/next/new/checkout/worktree");
    await see(popup.getByRole("heading", { name: /^New worktree · checkout-api/ }));
    await stays();
    // in the middle, as wide as today's
    await until(async () => (await popup.boundingBox())!.width === 525);
    const { x, y, height } = (await popup.boundingBox())!;
    ok(Math.abs(x + 262.5 - 720) <= 1 && Math.abs(y + height / 2 - 450) <= 1);
    ok(await whole(popup));
    equal(await log.evaluate((el) => el.closest("[inert]") !== null), true);
    for (let i = 0; i < 20; i++) { await page.keyboard.press("Tab"); await until(() => active(popup)); }
    const outs: Record<string, () => Promise<unknown>> = { "the button": () => popup.getByRole("button", { name: "Close", exact: true }).click(), Escape: () => page.keyboard.press("Escape"), "a press beside it": () => page.mouse.click(8, 450), Back: () => page.goBack() };
    for (const [name, out] of Object.entries(outs)) {
      if (!await popup.count()) await opens();
      await field(page, "Branch").fill(`fix/${name.replace(/\W/g, "-")}`);
      await out();
      await gone(popup);
      equal(path(page), "/next/pane/pay", name);
      await stays();
      await opens();
      equal(await field(page, "Branch").inputValue(), `fix/${name.replace(/\W/g, "-")}`, name);
    }
    // nor does it go with the page
    await page.reload();
    equal(await field(page, "Branch").inputValue(), "fix/Back");
    await see(log);
    // only who says so is without it
    await popup.getByRole("button", { name: "Cancel", exact: true }).click();
    await gone(popup);
    equal(path(page), "/next/pane/pay");
    await opens();
    ok(/^worktree\//.test(await field(page, "Branch").inputValue()));
    equal(pc.layouts.length, 0);
  } },

  "new work lies over a terminal, which goes on, and leads to what was begun, whose Back is the pane before": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const terminal = pc.terminal("pay");
    await open("/next/");
    await open("/next/pane/pay/terminal");
    const screen = page.locator("section.terminal").first(), popup = page.getByRole("dialog", { name: /^New tab/ });
    await until(() => terminal.sizes.length > 0);
    await Bun.sleep(500);
    await keep(screen);
    const before = [terminal.opened, terminal.sizes.join()];
    await menuOf(page, row(page, "workspace", "|checkout"));
    await entry(page, "New tab with agent…").click();
    await see(popup);
    terminal.print("said meanwhile\r\n");
    await until(async () => (await screen.textContent())!.includes("said meanwhile"));
    await until(() => active(agent(page)));
    // Escape is first for the list of the agents
    await agent(page).click();
    await see(page.getByRole("option", { name: "Codex" }));
    await page.keyboard.press("Escape");
    await gone(page.getByRole("option", { name: "Codex" }));
    await Bun.sleep(200);
    ok(await popup.isVisible());
    // and with the keys alone somebody is chosen
    await page.keyboard.press("Enter");
    await see(page.getByRole("option", { name: "Codex" }));
    await until(() => active(page.getByRole("listbox")));
    await page.keyboard.type("Cod");
    await see(page.locator("[role=option][data-highlighted]", { hasText: "Codex" }));
    await page.keyboard.press("Enter");
    await until(async () => await agent(page).textContent() === "Codex");
    deepEqual([terminal.opened, terminal.sizes.join(), await kept(screen)], [...before, true]);
    // nobody gets out of it by a stray press while it starts
    pc.delayMs = 1_500;
    await popup.getByRole("button", { name: "Start", exact: true }).click();
    await see(popup.getByText("Starting…"));
    await page.keyboard.press("Escape");
    await page.mouse.click(8, 450);
    ok(await popup.isVisible());
    pc.delayMs = 0;
    await until(() => /\/pane\/new\d+/.test(path(page)));
    await gone(popup);
    deepEqual(pc.layouts.at(-1), { do: "new_tab", workspace: "checkout", folder: "/home/me/shop", start: { agent: "codex" } });
    await page.goBack();
    await until(() => path(page) === "/next/pane/pay/terminal");
    equal(await popup.count(), 0);
    // who was started last is there the next time
    await menuOf(page, row(page, "workspace", "|checkout"));
    await entry(page, "New tab with agent…").click();
    await until(async () => await agent(page).textContent() === "Codex");
  } },

  "an agent that was started and ended while nobody looked leaves a terminal, and so does one that never came": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const home = { kind: "workspace" as const, id: "checkout", name: "checkout-api", panes: ["pay", "export", "retry"], tabs: ["pay-tab", "export-tab", "retry-tab"] };
    let id = "";
    const shell = (): void => { pc.put({ kind: "pane", id, title: "sh", folder: "/work", agent: null, status: "idle" }); };
    pc.onChange = (change) => {
      if (change.do !== "new_tab") return null;
      home.panes = [...home.panes, id];
      home.tabs = [...home.tabs, `${id}-tab`];
      shell();
      pc.put({ kind: "tab", id: `${id}-tab`, name: null, shape: { pane: id }, alone: null }, home);
      return id;
    };
    const starts = async (one: string): Promise<void> => {
      id = one;
      await open("/next/new/checkout");
      await picks(page, "Codex");
      await page.getByRole("button", { name: "Start", exact: true }).tap();
      await until(() => path(page) === `/next/pane/${one}`);
    }, chat = page.getByRole("link", { name: "Chat", exact: true }), terminal = page.locator("section.terminal");
    await starts("brief");
    // they leave before the PC tells of the agent, which ends before they are back
    await page.locator("a.back").tap();
    await until(() => path(page) === "/next/");
    pc.put({ kind: "pane", id, title: "Codex", folder: "/work", agent: { id: "codex", name: "Codex" }, status: "idle" });
    await see(page.locator(".agents").getByRole("link", { name: "Codex" }));
    shell();
    await gone(page.locator(".agents").getByRole("link", { name: "Codex" }));
    await page.goBack();
    // at once, and not when the time for one that never comes is over
    await terminal.waitFor({ timeout: 3_000 });
    equal(await chat.count(), 0);
    // of one that the PC never tells of nobody waits for longer than this
    await starts("never");
    await terminal.waitFor({ timeout: 15_000 });
    equal(await chat.count(), 0);
  } },

  "new work opened by its address lies over the list, and leads out to it": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const popup = page.getByRole("dialog", { name: /^New workspace/ });
    await open("/next/new");
    await see(popup);
    await see(page.locator(".list"));
    ok(await whole(popup));
    await field(page, "Optional workspace label").fill("shelf");
    await page.keyboard.press("Escape");
    await gone(popup);
    // beside the list a wide window shows what was looked at last
    await until(() => path(page).startsWith("/next/pane/"));
    await open("/next/new");
    equal(await field(page, "Optional workspace label").inputValue(), "shelf");
    // the terminal under it ends, and it stays
    await open("/next/pane/retry");
    await see(page.locator("[role=log], section.terminal"));
    await page.keyboard.press("Control+Shift+O");
    await see(popup);
    pc.gone("pane:retry");
    await Bun.sleep(500);
    equal(path(page), "/next/new");
    ok(await active(popup));
    await page.keyboard.press("Escape");
    await gone(popup);
    ok(path(page).startsWith("/next/pane/") && path(page) !== "/next/pane/retry", path(page));
  } },

  "new work on a phone is a sheet from below that is pulled down, and its Back closes the list of agents first": { size: { width: 390, height: 844 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open("/next/pane/pay");
    await tap(page.locator("a.back"));
    const list = page.locator(".list"), popup = page.getByRole("dialog", { name: /^New workspace/ });
    await see(list);
    await keep(list);
    const opens = async (): Promise<void> => { await tap(page.getByRole("link", { name: "New work · 쓰래드리퍼" })); await see(popup); await until(async () => { const { x, y, width, height } = (await popup.boundingBox())!; return x === 0 && width === 390 && height <= 776.5 && Math.abs(y + height - 844) <= 1; }); };
    await opens();
    for (const one of [agent(page), field(page, "Directory"), popup.getByRole("button", { name: "Cancel", exact: true }), popup.getByRole("button", { name: "Start", exact: true })]) ok((await one.boundingBox())!.height >= 44, "as large as a finger");
    await agent(page).tap();
    await see(page.getByRole("option", { name: "Codex" }));
    await page.goBack();
    await gone(page.getByRole("option", { name: "Codex" }));
    equal(path(page), "/next/new");
    await picks(page, "Claude Code");
    await field(page, "Optional workspace label").fill("shelf");
    // the list of the agents gives its place in the history back a moment after it has gone
    await until(() => page.evaluate<boolean>("!history.state.over"));
    await page.goBack();
    await gone(popup);
    equal(path(page), "/next/");
    ok(await kept(list), "the list was made anew");
    await opens();
    equal(await field(page, "Optional workspace label").inputValue(), "shelf");
    // an alert leads out of it, and Back in again: over the list, which comes back with it
    await page.evaluate("navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { open: '/next/pane/count' } }))");
    await until(() => path(page) === "/next/pane/count");
    await page.goBack();
    await see(popup);
    await until(() => active(popup));
    await until(() => popup.evaluate((el) => el.contains(el.ownerDocument.elementFromPoint(195, 800))));
    equal(await field(page, "Optional workspace label").inputValue(), "shelf");
    const { y } = (await popup.boundingBox())!;
    await fingers(page, Array.from({ length: 12 }, (_, i) => ({ 1: [195, y + 14 + i * 40] as [number, number] })));
    await gone(popup);
    equal(path(page), "/next/");
    await page.goBack();
    await until(() => path(page) === "/next/pane/pay");
  } },

  "that new work may have begun is told again to whoever closes its form and comes back, whatever was written there": { ...PC, async walk({ page, pc, open }) {
    withTrees(pc);
    pc.gone("question:q1");
    await open("/next/pane/pay");
    const popup = page.getByRole("dialog").filter({ has: page.getByRole("heading", { level: 1 }) }), warned = popup.getByText(/It may have started all the same/), start = popup.getByRole("button", { name: "Start", exact: true });
    const opens = async (name: string): Promise<void> => { await menuOf(page, row(page, "workspace", "|checkout")); await entry(page, name).click(); await see(popup); };
    const loses = async (button: Locator): Promise<void> => { pc.loseNext = 1; await button.click(); await see(popup.getByRole("button", { name: "Start all the same" })); await see(warned); };
    const away = async (): Promise<void> => { await page.keyboard.press("Escape"); await gone(popup); };
    // a form that nobody touched
    await opens("New tab with agent…");
    await loses(start);
    await away();
    await opens("New tab with agent…");
    await see(warned);
    // neither a word more, nor what is thrown away, nor a page that is loaded again says what came of it
    await field(page, "Tab name (optional)").fill("Again");
    await see(warned);
    await popup.getByRole("button", { name: "Cancel", exact: true }).click();
    await gone(popup);
    await opens("New tab with agent…");
    await see(warned);
    equal(await field(page, "Tab name (optional)").inputValue(), "");
    await page.reload();
    await see(warned);
    // nor does a refusal
    pc.refuses = "No";
    await start.click();
    await see(popup.getByText("No", { exact: true }));
    pc.refuses = null;
    await away();
    await opens("New tab with agent…");
    await see(warned);
    // who begins once more was told
    const before = pc.layouts.length;
    await start.click();
    await gone(popup);
    equal(pc.layouts.length, before + 1);
    await opens("New tab with agent…");
    await see(start);
    equal(await warned.count(), 0);
    // with only a branch
    await away();
    await opens("New worktree");
    await field(page, "Branch").fill("fix/twice");
    await loses(popup.getByRole("button", { name: "Create worktree" }));
    await away();
    await opens("New worktree");
    await see(warned);
    equal(await field(page, "Branch").inputValue(), "fix/twice");
  } },

  "that new work may have begun is told after the page was thrown away while an untouched form began": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open("/next/new");
    pc.delayMs = 3_000;
    await page.getByRole("button", { name: "Start", exact: true }).click();
    await see(page.getByText("Starting…"));
    await until(() => pc.came.includes("/v1/layout"));
    pc.delayMs = 0;
    await open("/next/new");
    await see(page.getByText(/It may have started all the same/));
  } },

  "whoever leaves new work before the PC answers is told of it when they come back, until it does": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open("/next/pane/pay");
    const popup = page.getByRole("dialog").filter({ has: page.getByRole("heading", { level: 1 }) }), warned = popup.getByText(/It may have started all the same/), start = popup.getByRole("button", { name: "Start", exact: true }), first = field(page, "First message (optional)");
    const opens = async (): Promise<void> => { await page.keyboard.press("Control+Shift+O"); await see(popup); await see(start); };
    /** Presses `button`, and is out again with Back while the PC takes its time. */
    const leaves = async (button: Locator): Promise<void> => {
      pc.delayMs = 3_000;
      pc.came.length = 0;
      await button.click();
      await until(() => pc.came.includes("/v1/layout"));
      pc.delayMs = 0;
      await page.goBack();
      await gone(popup);
    };
    await see(page.locator("[role=log]"));
    // it goes once the PC says that it is there
    await opens();
    await leaves(start);
    await opens();
    await see(warned);
    await gone(warned);
    equal(pc.layouts.length, 1);
    // one that nobody answered for is tried again: also meanwhile
    pc.loseNext = 1;
    await start.click();
    await see(popup.getByRole("button", { name: "Start all the same" }));
    await leaves(popup.getByRole("button", { name: "Start all the same" }));
    await opens();
    await see(warned);
    await gone(warned);
    // what was thrown away does not come back with a late refusal
    const [claude, ...others] = pc.agents;
    pc.agents = [{ ...claude!, first: true }, ...others];
    await page.reload();
    await picks(page, "Claude Code");
    await first.fill("Fix the login");
    pc.refuses = "No";
    await leaves(start);
    await opens();
    await see(warned);
    await popup.getByRole("button", { name: "Cancel", exact: true }).click();
    await gone(popup);
    await opens();
    await see(warned);
    await gone(warned);
    await page.reload();
    await see(first);
    equal(await first.inputValue(), "");
  } },

  "the keyboard does not get into the list of a phone while new work still loads over it": { size: { width: 390, height: 844 }, async walk({ page, pc, open }) {
    const bring = pc.hold(/\/new-.*\.js$/);
    await open("/next/");
    const list = page.locator(".list"), link = page.getByRole("link", { name: "New work · 쓰래드리퍼" });
    await see(link);
    await tap(link);
    await until(() => page.evaluate<boolean>("document.activeElement?.getAttribute('aria-label') === 'New work'"));
    for (const key of ["Shift+Tab", "Shift+Tab", "Tab", "Tab"]) { await page.keyboard.press(key); ok(!await active(list), key); }
    bring();
    await see(agent(page));
    // and it is to be used again once that has gone
    await page.goBack();
    await gone(agent(page));
    await tap(link);
    await see(agent(page));
  } },
};
