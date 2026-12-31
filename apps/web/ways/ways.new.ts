import { deepEqual, equal, ok } from "node:assert/strict";
import type { Locator, Page } from "playwright-core";
import type { Pane, Pc, Workspace } from "../../../packages/wire/v1.ts";
import type { ScriptedPc } from "./server.ts";
import { talk } from "./shop.ts";
import { box, gone, leftBelow, openList, picks, see, tap, until, type Ways } from "./ways.ts";
import { entry, menuOf, row, settles, withTrees } from "./ways.menus.ts";
import { fingers } from "./ways.terminal.ts";

/** New work lies over the screen it was asked for from, as today's does. */
const PC = { size: { width: 1440, height: 900 }, device: { platform: "Linux x86_64", touch: 0 } };
const path = (page: Page): string => new URL(page.url()).pathname;
/** A shell in a workspace of its own, which the PC tells of as it answers. */
function shellIn(pc: ScriptedPc): string {
  const now = pc.entities.get("pc") as Pc;
  pc.terminal("fresh").print("$ ");
  pc.put({ ...now, workspaces: [...now.workspaces, "w-fresh"] }, { kind: "workspace", id: "w-fresh", name: "fresh", folder: "/home/me/shop", panes: ["fresh"], tabs: ["fresh"] }, { kind: "pane", id: "fresh", title: "zsh", agent: null, folder: "/home/me/shop", status: "idle" } as Pane, { kind: "tab", id: "fresh", name: null, shape: { pane: "fresh" }, alone: null });
  return "fresh";
}
/** These parts of the page do not come until what this answers is called. */
async function holdsBack(page: Page, parts: RegExp): Promise<() => void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  await page.addInitScript("delete Navigator.prototype.serviceWorker");
  await page.route(parts, async (route) => { await promise; await route.continue(); });
  return resolve;
}
/** Text, a letter taken back, and the keys that lead out of a field or end its line elsewhere. */
async function typesAll(page: Page): Promise<void> {
  await page.keyboard.type("ls sx");
  await page.keyboard.press("Backspace");
  await page.keyboard.type("r");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
}
async function goesInto(page: Page, pc: ScriptedPc): Promise<void> {
  await until(() => path(page) === "/pane/fresh/terminal");
  await until(() => pc.terminal("fresh").typed === "ls sr\t\r").catch(() => equal(pc.terminal("fresh").typed, "ls sr\t\r"));
  equal(pc.terminal("pay").typed, "");
}
const field = (page: Page, name: string): Locator => page.getByRole("textbox", { name, exact: true });
const agent = (page: Page): Locator => page.getByRole("combobox", { name: "Agent", exact: true });
/** The PC has told of its agents, and this one is chosen. */
const does = (page: Page, name: string): Promise<void> => until(async () => await agent(page).innerText() === name);
const keep = (on: Locator): Promise<void> => on.evaluate((el) => { Object.assign(el, { kept: true }); });
const kept = (on: Locator): Promise<boolean> => on.evaluate((el) => (el as unknown as { kept?: boolean }).kept === true);
const active = (on: Locator): Promise<boolean> => on.evaluate((el) => el.contains(el.ownerDocument.activeElement));
/** What is in it scrolls nowhere. */
const whole = (on: Locator): Promise<boolean> => on.evaluate((el) => [...el.querySelectorAll("*")].every((one) => one.tagName === "TEXTAREA" || one.scrollHeight <= one.clientHeight + 1 || !/auto|scroll/.test(getComputedStyle(one).overflowY)));

/** The form of new work takes the keyboard as it comes, also from a field that a way is quicker in than anybody can be. */
const comes = (page: Page): Promise<void> => until(() => page.evaluate<boolean>("document.activeElement?.hasAttribute('data-first') === true"));

export const NEW_WAYS: Ways = {
  "new work lies over a chat, which stays as it is, and every way out leads back there with what was written kept": { ...PC, async walk({ page, pc, open }) {
    withTrees(pc);
    pc.gone("question:q1");
    pc.chats.set("pay", talk(...Array.from({ length: 120 }, (_, i) => ({ type: "text" as const, text: `Turn line ${i} with enough words to take space.` }))));
    await open("/pane/pay");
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
    equal(path(page), "/new/checkout/worktree");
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
      equal(path(page), "/pane/pay", name);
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
    equal(path(page), "/pane/pay");
    await opens();
    ok(/^worktree\//.test(await field(page, "Branch").inputValue()));
    equal(pc.layouts.length, 0);
  } },

  "a workspace whose folder only holds repositories has a worktree made of the one that is chosen, and says where there is none (#8933)": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const { repo: _, branch: __, ...plain } = pc.entities.get("workspace:checkout") as Workspace;
    pc.put({ ...plain, folder: "/home/me/daily", worktrees: "inside" });
    await open("/pane/pay");
    const popup = page.getByRole("dialog", { name: /worktree · checkout-api/ }), create = popup.getByRole("button", { name: "Create worktree" }), one = (name: string): Locator => popup.getByRole("group", { name: "Repository" }).getByRole("button", { name });
    const opens = async (name: string): Promise<void> => { await menuOf(page, row(page, "workspace", "|checkout")); await entry(page, name).click(); await see(popup); };
    const leaves = async (): Promise<void> => { await popup.getByRole("button", { name: "Cancel", exact: true }).click(); await gone(popup); };
    await opens("New worktree");
    await see(popup.getByText("This folder is not a Git repository, and none was found inside it."));
    equal(await create.isDisabled(), true);
    equal(await field(page, "Branch").count(), 0);
    await leaves();

    // the only one goes without saying
    pc.repositories = [{ path: "/home/me/daily/app", branch: "main" }];
    await opens("New worktree");
    await until(async () => await one("app").getAttribute("aria-pressed") === "true");
    await until(() => create.isEnabled());
    await leaves();

    // of several nobody guesses which
    pc.repositories = [...pc.repositories, { path: "/home/me/daily/group/site", branch: "next" }];
    await opens("New worktree");
    await see(popup.getByText("Choose a repository first."));
    equal(await create.isDisabled(), true);
    await one("group/site").click();
    await field(page, "Branch").fill("fix/cart");
    await create.click();
    await until(() => pc.layouts.length === 1);
    const { do: what, workspace, branch, repository } = pc.layouts.at(-1) as unknown as Record<string, string>;
    deepEqual([what, workspace, branch, repository], ["new_worktree", "checkout", "fix/cart", "/home/me/daily/group/site"]);
    await gone(popup);

    pc.trees = [{ path: "/home/me/daily/app", branch: "main" }, { path: "/home/me/.herdr/worktrees/app/fix-pay", branch: "fix/pay" }];
    await opens("Open worktree…");
    await one("app").click();
    await popup.getByRole("button", { name: /fix\/pay/ }).click();
    await until(() => pc.layouts.length === 2);
    deepEqual(pc.layouts.at(-1), { do: "open_worktree", workspace: "checkout", path: "/home/me/.herdr/worktrees/app/fix-pay", repository: "/home/me/daily/app" });
  } },

  "new work lies over a terminal, which goes on, and leads to what was begun, whose Back is the pane before": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const terminal = pc.terminal("pay");
    await open("/");
    await open("/pane/pay/terminal");
    const screen = page.locator("section.terminal").first(), popup = page.getByRole("dialog", { name: /^New tab/ });
    await until(() => terminal.sizes.length > 0);
    await Bun.sleep(500);
    await keep(screen);
    const before = [terminal.opened, terminal.sizes.join()];
    await menuOf(page, row(page, "tab", "pay-tab"));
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
    await until(() => path(page) === "/pane/pay/terminal");
    equal(await popup.count(), 0);
    // who was started last is there the next time
    await menuOf(page, row(page, "tab", "pay-tab"));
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
      await open("/new/checkout");
      await picks(page, "Codex");
      await page.getByRole("button", { name: "Start", exact: true }).tap();
      await until(() => path(page) === `/pane/${one}`);
    }, chat = page.getByRole("link", { name: "Chat", exact: true }), terminal = page.locator("section.terminal");
    await starts("brief");
    // they leave before the PC tells of the agent, which ends before they are back
    await page.locator("a.back").tap();
    await until(() => path(page) === "/");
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

  "a press on the choice of the agent opens it though its words are drawn anew in that moment": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const choice = page.getByRole("combobox", { name: "Agent", exact: true });
    await open("/new/checkout");
    await until(async () => (await choice.innerText()).trim() === "Shell");
    // as when the agents come right then, between the two signs that a browser gives of one press
    await choice.evaluate((choice) => { choice.addEventListener("pointerdown", () => { for (const words of choice.children) words.replaceWith(words.cloneNode(true)); }, { once: true }); });
    await choice.click();
    await see(page.getByRole("option", { name: "Codex", exact: true }));
    equal(await choice.getAttribute("aria-expanded"), "true");
  } },

  "a link fills the form of new work, says so, and begins nothing": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const popup = page.getByRole("dialog", { name: /^New workspace/ }), name = field(page, "Optional workspace label"), folder = field(page, "Directory"), told = popup.getByRole("status"), begun = (): number => pc.layouts.length;
    await open("/new");
    await name.fill("shelf");
    await page.keyboard.press("Escape");
    await gone(popup);
    const before = begun();
    pc.agents = pc.agents.map((one) => ({ ...one, first: true }));
    await open("/new?cwd=%2Fhome%2Fme%2Fshop&name=Fix+backup&agent=codex&first=Look+at+the+backup");
    await see(told.filter({ hasText: "Filled in by a link." }));
    await does(page, "Codex");
    deepEqual([await folder.inputValue(), await name.inputValue(), await agent(page).innerText(), await field(page, "First message (optional)").inputValue()], ["/home/me/shop", "Fix backup", "Codex", "Look at the backup"]);
    equal(new URL(page.url()).search, "");
    // an Enter that was meant for the page before begins nothing
    await name.press("Enter");
    await see(popup);
    equal(begun(), before);
    // it is the person's from then on, also after the page was loaded again, and then Enter begins it
    await name.fill("Fix the nightly backup");
    await page.reload();
    await see(popup);
    equal(await name.inputValue(), "Fix the nightly backup");
    await does(page, "Codex");
    equal(begun(), before);
    await name.fill("Fix it tonight");
    await name.press("Enter");
    await until(() => begun() === before + 1);
    // so does what they choose
    await open("/new?name=Chosen");
    await see(told.filter({ hasText: "Filled in by a link." }));
    await until(async () => !(await agent(page).innerText()).startsWith("Looking"));
    await name.press("Enter");
    equal(begun(), before + 1);
    await picks(page, "Codex");
    await name.press("Enter");
    await until(() => begun() === before + 2);
  } },
  "a link to a PC that is not set up here says so, opens no pane and no work of another one, and leads on": { size: { width: 1280, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pcs, open }) {
    const id = "0".repeat(32), says = page.getByText("This link's PC is not set up here."), last = page.getByRole("link", { name: "Open the last one" });
    await open("/pane/export");
    await until(() => page.url().endsWith("/pane/export"));
    await see(page.locator("section.terminal, .composer").first());
    for (const [link, path] of [
      [`/?machine=shell-pc-${id}&ws=w1&pane=pay&view=terminal`, `/pc/${id}/pane/pay/terminal`], ["/?machine=nobody&pane=pay", "/pc/nobody/pane/pay"], ["/pc/nobody/pane/pay/chat", "/pc/nobody/pane/pay/chat"],
      ["/pc/nobody/file/%2Fsrv%2Fnotes.md", "/pc/nobody/file/%2Fsrv%2Fnotes.md"], ["/?machine=nobody&ws=w1", "/pc/nobody/"], ["/pc/nobody/", "/pc/nobody/"], ["/pc/nobody", "/pc/nobody"], [`/?machine=shell-pc-${id}`, `/pc/${id}/`],
      ["/?machine=nobody&new=workspace&cwd=%2Fsrv", "/pc/nobody/new"], ["/pc/nobody/new", "/pc/nobody/new"],
    ] as const) {
      await open(link);
      await see(says);
      // nor a moment later, as what was looked at last might come
      await page.waitForTimeout(400);
      equal(new URL(page.url()).pathname, path);
      // new work lies over the pane that was looked at last, and offers no other PC
      if (path.endsWith("/new")) equal(await page.getByRole("dialog").getByRole("group", { name: "PC" }).count(), 0);
      else equal(await page.locator("section.terminal, .composer").count(), 0);
    }
    deepEqual([...pcs.values()].map((pc) => [pc.typed, pc.layouts]), [...pcs.values()].map(() => [[], []]));
    await open("/pc/nobody/pane/pay");
    await last.click();
    await until(() => new URL(page.url()).pathname.startsWith("/pane/export"));
    // nor does a phone, whose list would lie over it, and from which one goes back to that
    await page.setViewportSize({ width: 390, height: 800 });
    for (const link of ["/pc/nobody/", "/pc/nobody/pane/pay", "/?machine=nobody&ws=w1"]) {
      await open(link);
      await see(says);
      // nothing lies over it
      await until(() => says.evaluate((says) => { const { left, top, width, height } = says.getBoundingClientRect(); return says.contains(document.elementFromPoint(left + width / 2, top + height / 2)); }));
      equal(await page.locator("section.terminal, .composer").count(), 0);
    }
    await page.locator("a.back").click();
    await until(() => new URL(page.url()).pathname === "/");
    // nothing of it is kept as looked at
    equal(await page.evaluate("Object.entries(localStorage).filter((one) => /nobody|0{32}/.test(one.join(' '))).map(([key]) => key).join()"), "");
    await page.setViewportSize({ width: 1280, height: 800 });
    // the first page, which names no PC, says nothing of the kind
    await open("/");
    await until(() => new URL(page.url()).pathname.startsWith("/pane/"));
    equal(await says.count(), 0);
  } },

  "a link for new work says what does not fit this PC": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const popup = page.getByRole("dialog", { name: /^New workspace/ }), name = field(page, "Optional workspace label"), folder = field(page, "Directory"), told = popup.getByRole("status"), begun = (): number => pc.layouts.length, before = begun();
    // an agent that takes no first message: the words of the link are not dropped in silence
    pc.agents = pc.agents.map(({ id, name }) => ({ id, name }));
    await open("/new?agent=codex&first=Look");
    await see(told.filter({ hasText: "was left out" }));
    // a folder that is not there, an agent that is not, and a folder of another host
    await open("/new?cwd=%2Fgone&agent=nope");
    await see(told.filter({ hasText: "The link's folder cannot be opened on this PC." }).filter({ hasText: "The link asks for nope, which is not on this PC." }));
    await open(`/new?cwd=${encodeURIComponent("//host/share")}`);
    await see(told.filter({ hasText: "was left out" }));
    ok(!(await folder.inputValue()).includes("host"));
    // one that says nothing opens the form alone, and an Enter begins there what somebody has written
    for (const _ of ["the link's", "what stood there before it"]) {
      await popup.getByRole("button", { name: "Cancel", exact: true }).click();
      await gone(popup);
      await open("/new");
      await see(popup);
    }
    await until(async () => !(await agent(page).innerText()).startsWith("Looking"));
    await name.press("Enter");
    await see(popup);
    equal(begun(), before);
    // one for a PC that is not set up opens no form for another one
    await open("/pc/removed/new?agent=codex");
    await see(popup.getByText("This link's PC is not set up here."));
    equal(await popup.getByRole("button", { name: "Start", exact: true }).count(), 0);
  } },
  "a link that begins work on another PC asks that one for its agents and begins there alone, with the folder and the words of the link": { ...PC, async walk({ page, pc, pcs, open }) {
    pc.gone("question:q1");
    const mini = pcs.get("mini")!, popup = page.getByRole("dialog", { name: /^New workspace/ }), on = popup.getByRole("group", { name: "PC", exact: true }).getByRole("button", { pressed: true });
    // pi is here and not there, and Codex is there
    const codex = pc.agents.find(({ id }) => id === "codex")!;
    mini.agents = [{ ...codex, first: true }];
    await open("/pc/mini/new?cwd=%2Fhome%2Fme%2Fshop&name=Backup&agent=codex&first=Look");
    await does(page, "Codex");
    equal((await on.innerText()).trim(), "맥미니");
    await agent(page).click();
    const offered = page.getByRole("option");
    await see(offered.first());
    equal((await offered.allInnerTexts()).some((name) => /Pi/.test(name)), false);
    await page.keyboard.press("Escape");
    await see(popup);
    deepEqual([pc.layouts.length, mini.layouts.length], [0, 0]);
    await popup.getByRole("button", { name: "Start", exact: true }).click();
    // the form goes once that PC has answered
    await gone(popup);
    await settles(page);
    deepEqual([pc.layouts.length, mini.layouts.length], [0, 1]);
    const { do: change, folder, name, start } = mini.layouts[0] as { do: string; folder: string; name?: string; start?: { agent: string; first?: { text: string } } };
    deepEqual([change, folder, name, start?.agent, start?.first?.text], ["new_workspace", "/home/me/shop", "Backup", "codex", "Look"]);
    // words that the agent there cannot be begun with are not dropped without a word
    mini.agents = [codex];
    await open("/pc/mini/new?cwd=%2Fhome%2Fme%2Fshop&agent=codex&first=Look");
    await does(page, "Codex");
    await see(popup.getByRole("status").filter({ hasText: "Some of what the link says does not fit here" }));
    deepEqual([pc.layouts.length, mini.layouts.length], [0, 1]);
  } },

  "a link for new work hides nothing that somebody had written, and begins on the PC they choose": { ...PC, async walk({ page, pc, pcs, open }) {
    pc.gone("question:q1");
    const popup = page.getByRole("dialog", { name: /^New workspace/ }), name = field(page, "Optional workspace label"), folder = field(page, "Directory"), told = popup.getByRole("status");
    await open("/new");
    await see(popup);
    // what somebody had written for the same folder is there again once they put the link away
    await name.fill("Mine");
    await page.keyboard.press("Escape");
    await gone(popup);
    await open("/new?name=Theirs&first=Look");
    await see(told.filter({ hasText: "Filled in by a link." }));
    // also after the form was closed and the page loaded again
    await page.keyboard.press("Escape");
    await gone(popup);
    await page.reload();
    await open("/new");
    await see(popup);
    equal(await name.inputValue(), "Theirs");
    await popup.getByRole("button", { name: "Cancel", exact: true }).click();
    await gone(popup);
    await open("/new");
    await see(popup);
    equal(await name.inputValue(), "Mine");
    await popup.getByRole("button", { name: "Cancel", exact: true }).click();
    await gone(popup);
    await open("/new");
    await see(popup);
    equal(await name.inputValue(), "");
    // whoever chooses another PC has chosen something: an Enter begins there
    await open("/new?name=Logs");
    await see(told.filter({ hasText: "Filled in by a link." }));
    await popup.getByRole("group", { name: "PC", exact: true }).getByRole("button", { pressed: false }).first().click();
    await gone(told.filter({ hasText: "Filled in by a link." }));
    await until(async () => !(await agent(page).innerText()).startsWith("Looking"));
    const all = (): number => [...pcs.values()].reduce((sum, one) => sum + one.layouts.length, 0), were = all();
    await folder.focus();
    await folder.press("Enter");
    await until(() => all() === were + 1);
  } },
  "a link for a new tab opens it in the workspace it names": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const begun = (): number => pc.layouts.length, before = begun();
    await open("/");
    const { id, name: called } = [...pc.entities.values()].find((one) => one.kind === "workspace") as Workspace;
    // a tab in the workspace it names, by its number and its name
    await open(`/new/${encodeURIComponent(id)}?name=Logs&agent=shell`);
    await see(page.getByRole("dialog", { name: `New tab \u00b7 ${called}` }));
    equal(await field(page, "Tab name (optional)").inputValue(), "Logs");
    equal(begun(), before);
    await page.getByRole("button", { name: "Start", exact: true }).click();
    await until(() => begun() === before + 1);
    deepEqual(pc.layouts.at(-1), { do: "new_tab", workspace: id, ...pc.layouts.at(-1)!.do === "new_tab" && "folder" in pc.layouts.at(-1)! ? { folder: (pc.layouts.at(-1) as { folder: string }).folder } : {}, name: "Logs" });
  } },

  "new work opened by its address lies over the list, and leads out to it": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const popup = page.getByRole("dialog", { name: /^New workspace/ });
    await open("/new");
    await see(popup);
    await see(page.locator(".list"));
    ok(await whole(popup));
    await field(page, "Optional workspace label").fill("shelf");
    await page.keyboard.press("Escape");
    await gone(popup);
    // beside the list a wide window shows what was looked at last
    await until(() => path(page).startsWith("/pane/"));
    await open("/new");
    equal(await field(page, "Optional workspace label").inputValue(), "shelf");
    // the terminal under it ends, and it stays
    await open("/pane/retry");
    await see(page.locator("[role=log], section.terminal"));
    await page.keyboard.press("Control+Shift+O");
    await see(popup);
    pc.gone("pane:retry");
    await Bun.sleep(500);
    equal(path(page), "/new");
    ok(await active(popup));
    await page.keyboard.press("Escape");
    await gone(popup);
    ok(path(page).startsWith("/pane/") && path(page) !== "/pane/retry", path(page));
  } },

  "new work on a phone is a sheet from below that is pulled down, and its Back closes the list of agents first": { size: { width: 390, height: 844 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open("/pane/pay");
    await tap(page.locator("a.back"));
    const list = page.locator(".list"), popup = page.getByRole("dialog", { name: /^New workspace/ });
    await see(list);
    await keep(list);
    const opens = async (): Promise<void> => { await tap(page.getByRole("button", { name: /^PCs:/ })); await tap(page.getByRole("dialog", { name: /^PCs:/ }).getByRole("button", { name: "New work", exact: true })); await see(popup); await until(async () => { const { x, y, width, height } = (await popup.boundingBox())!; return x === 0 && width === 390 && height <= 776.5 && Math.abs(y + height - 844) <= 1; }); };
    await opens();
    for (const one of [agent(page), field(page, "Directory"), popup.getByRole("button", { name: "Cancel", exact: true }), popup.getByRole("button", { name: "Start", exact: true })]) ok((await one.boundingBox())!.height >= 44, "as large as a finger");
    await agent(page).tap();
    await see(page.getByRole("option", { name: "Codex" }));
    await page.goBack();
    await gone(page.getByRole("option", { name: "Codex" }));
    equal(path(page), "/new");
    await picks(page, "Claude Code");
    await field(page, "Optional workspace label").fill("shelf");
    // the list of the agents gives its place in the history back a moment after it has gone
    await until(() => page.evaluate<boolean>("!history.state.over"));
    await page.goBack();
    await gone(popup);
    equal(path(page), "/");
    ok(await kept(list), "the list was made anew");
    await opens();
    equal(await field(page, "Optional workspace label").inputValue(), "shelf");
    // an alert leads out of it, and Back in again: over the list, which comes back with it
    await page.evaluate("navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { open: '/pane/count' } }))");
    await until(() => path(page) === "/pane/count");
    await page.goBack();
    await see(popup);
    await until(() => active(popup));
    await until(() => popup.evaluate((el) => el.contains(el.ownerDocument.elementFromPoint(195, 800))));
    equal(await field(page, "Optional workspace label").inputValue(), "shelf");
    const { y } = (await popup.boundingBox())!;
    await fingers(page, Array.from({ length: 12 }, (_, i) => ({ 1: [195, y + 14 + i * 40] as [number, number] })));
    await gone(popup);
    equal(path(page), "/");
    await page.goBack();
    await until(() => path(page) === "/pane/pay");
  } },

  "that new work may have begun is told again to whoever closes its form and comes back, whatever was written there": { ...PC, async walk({ page, pc, open }) {
    withTrees(pc);
    pc.gone("question:q1");
    await open("/pane/pay");
    const popup = page.getByRole("dialog").filter({ has: page.getByRole("heading", { level: 1 }) }), warned = popup.getByText(/It may have started all the same/), start = popup.getByRole("button", { name: "Start", exact: true });
    const opens = async (name: string): Promise<void> => { await menuOf(page, name === "New worktree" ? row(page, "workspace", "|checkout") : row(page, "tab", "pay-tab")); await entry(page, name).click(); await see(popup); };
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
    await open("/new");
    pc.delayMs = 3_000;
    await page.getByRole("button", { name: "Start", exact: true }).click();
    await see(page.getByText("Starting…"));
    await until(() => pc.came.includes("/v1/layout"));
    pc.delayMs = 0;
    await open("/new");
    await see(page.getByText(/It may have started all the same/));
  } },

  "whoever leaves new work before the PC answers is told of it when they come back, until it does": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open("/pane/pay");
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
    await open("/");
    const list = page.locator(".list");
    await tap(page.getByRole("button", { name: /^PCs:/ }));
    const link = page.getByRole("dialog", { name: /^PCs:/ }).getByRole("button", { name: "New work", exact: true });
    await see(link);
    await tap(link);
    await until(() => page.evaluate<boolean>("document.activeElement?.getAttribute('aria-label') === 'New work'"));
    for (const key of ["Shift+Tab", "Shift+Tab", "Tab", "Tab"]) { await page.keyboard.press(key); ok(!await active(list), key); }
    bring();
    await see(agent(page));
    // and it is to be used again once that has gone
    await page.goBack();
    await gone(agent(page));
    await tap(page.getByRole("button", { name: /^PCs:/ }));
    await tap(link);
    await see(agent(page));
  } },

  "that an earlier conversation can be gone on with stays in sight on a phone, however many fields an agent has": { size: { width: 390, height: 640 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.agents = pc.agents.map((one) => one.id === "claude" ? { ...one, first: true } : one);
    for (const path of ["/new/checkout", "/new"]) {
      await open(path);
      if (path === "/new") await field(page, "Directory").fill("/home/me/shop");
      await picks(page, "Claude Code");
      const line = page.getByRole("button", { name: "Go on with an earlier conversation" });
      await see(field(page, "First message (optional)"));
      await see(line);
      // whole, above what starts it, and nothing lies over it
      ok(await line.evaluate((line) => { const { left, top, bottom } = line.getBoundingClientRect(); return top > 0 && [top + 4, bottom - 4].every((y) => line.contains(document.elementFromPoint(left + 40, y))); }));
      ok((await line.boundingBox())!.height >= 44);
      // the last field can be read whole above it
      const last = field(page, "First message (optional)");
      await last.evaluate((last) => last.scrollIntoView({ block: "end" }));
      ok((await last.boundingBox())!.y + (await last.boundingBox())!.height <= (await line.boundingBox())!.y + 1);
      await tap(line);
      await see(page.getByRole("button", { name: /환불 메일 문구/ }));
    }
  } },

  "an earlier session says how it began and when, and goes on with one press": { size: { width: 390, height: 844 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open("/new/checkout/earlier");
    const popup = page.getByRole("dialog", { name: /^Earlier sessions/ }), mail = popup.getByRole("button", { name: /환불 메일 문구/ });
    await see(mail.getByText("환불이 끝났을 때 보내는 메일의 말을 더 짧게 고쳐 줘."));
    ok(/\d{1,2}:\d{2}/.test((await mail.locator("time").textContent())!));
    ok((await mail.boundingBox())!.height >= 44);
    // it is where it is open already
    await see(popup.getByRole("link", { name: /결제 중복 막기/ }).getByText("open now"));
    // nothing beside them begins something else
    equal(await popup.getByRole("button", { name: /^Start/ }).count(), 0);
    await tap(mail);
    await until(() => pc.typed.some((one) => one.includes('"resume":"a2b4"')));
  } },

  "the earlier sessions are those of one agent for who picks it": { size: { width: 390, height: 844 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open("/new/checkout/earlier");
    const popup = page.getByRole("dialog", { name: /^Earlier sessions/ }), rows = popup.locator("li");
    await see(rows.first());
    equal(await rows.count(), 3);
    await popup.getByRole("button", { name: "Codex", exact: true }).tap();
    equal(await rows.count(), 1);
    await see(rows.getByText("환불 메일 문구"));
    await popup.getByRole("button", { name: "All", exact: true }).tap();
    equal(await rows.count(), 3);
    equal(pc.typed.length, 0);
  } },

  "whoever looks for a folder on a phone sees the end of a long path, finds one by its name and takes it": { size: { width: 390, height: 844 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const deep = `/home/me/${"projects/customers/northern-region/".repeat(2)}checkout`;
    pc.files.set(`${deep}/src/a.ts`, "a");
    pc.files.set(`${deep}/docs/a.md`, "a");
    await open("/new");
    const folder = field(page, "Directory"), find = page.getByRole("searchbox", { name: "Filter folders" }), use = page.getByRole("button", { name: "Use this folder" }), one = (name: string): Locator => page.getByRole("button", { name, exact: true });
    const atEnd = (): Promise<boolean> => folder.evaluate((el) => el.scrollWidth > el.clientWidth && el.scrollLeft >= el.scrollWidth - el.clientWidth - 2);
    await folder.fill(deep);
    await tap(one("Browse"));
    await until(atEnd);
    await see(one("src"));
    // the end of where one is stands in sight too
    ok(await page.locator("fieldset").getByTitle(deep, { exact: true }).evaluate((el) => { const range = el.ownerDocument.createRange(), text = el.firstChild!.firstChild!, all = el.getBoundingClientRect(); range.setStart(text, text.textContent!.length - 8); range.setEnd(text, text.textContent!.length); const end = range.getBoundingClientRect(); return end.left >= all.left - 1 && end.right <= all.right + 1; }));
    await find.fill("DOC");
    await gone(one("src"));
    await see(one("docs"));
    // Enter begins nothing, and Escape takes only the words
    await find.press("Enter");
    await find.press("Escape");
    equal(await find.inputValue(), "");
    await see(one("src"));
    await find.fill("nowhere");
    await see(page.getByText("No folder here has “nowhere” in its name."));
    await find.fill("src");
    await tap(one("src"));
    equal(await folder.inputValue(), `${deep}/src`);
    await until(async () => await find.inputValue() === "");
    for (const button of [one("Folder above"), one("Home folder"), use, find]) ok((await button.boundingBox())!.height >= 44);
    await tap(use);
    await gone(find);
    equal(await folder.inputValue(), `${deep}/src`);
    equal(pc.layouts.length, 0);
    await tap(one("Browse"));
    await tap(one("Home folder"));
    await until(async () => await folder.inputValue() === "~");
  } },

  "whoever looks for a folder on a computer types at once, and Enter begins nothing": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open("/new");
    const find = page.getByRole("searchbox", { name: "Filter folders" }), popup = page.getByRole("dialog", { name: /^New workspace/ });
    await field(page, "Directory").fill("/home/me/shop");
    await page.getByRole("button", { name: "Browse", exact: true }).click();
    await until(() => active(find));
    await see(page.getByRole("button", { name: "src", exact: true }));
    await page.keyboard.type("nowhere");
    await see(page.getByText("No folder here has “nowhere” in its name."));
    await page.keyboard.press("Enter");
    await page.keyboard.press("Escape");
    equal(await find.inputValue(), "");
    await see(popup);
    await page.getByRole("button", { name: "Use this folder" }).click();
    await gone(find);
    equal(await field(page, "Directory").inputValue(), "/home/me/shop");
    equal(pc.layouts.length, 0);
  } },

  "an agent that is not there yet is added from the list of agents, and what was written waits": { size: { width: 390, height: 844 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open("/pane/pay");
    await see(page.locator("[role=log]"));
    await open("/new/checkout");
    const name = field(page, "Tab name (optional)");
    await see(name);
    // what it is called without one
    equal(await name.getAttribute("placeholder"), "Tab 4");
    await name.fill("refunds");
    const before = await agent(page).textContent();
    await tap(agent(page));
    await tap(page.getByRole("option", { name: "Add another agent…" }));
    await until(() => path(page) === "/settings/agents");
    await gone(name);
    await page.goBack();
    await until(async () => path(page) === "/new/checkout" && await name.inputValue() === "refunds");
    equal(await agent(page).textContent(), before);
    equal(pc.layouts.length, 0);
  } },

  "whoever comes back from adding an agent finds it there, and the PC and all that was chosen for this launch": { size: { width: 390, height: 844 }, async walk({ page, pc, pcs, open }) {
    pc.gone("question:q1");
    const [address, other] = [...pcs].find(([at]) => at !== "")!, claude = pc.agents.find(({ id }) => id === "claude")!;
    other.agents = [{ ...claude, first: true, permissions: ["acceptEdits", "plan"], efforts: ["low", "high"], models: true }];
    other.offers.set("claude", { models: [{ id: "opus", name: "Opus 5.6", efforts: ["low", "high"], usual: "high" }] });
    await open("/new");
    const name = page.getByRole("group", { name: "PC", exact: true }).getByRole("button", { name: (other.entities.get("pc") as { name: string }).name, exact: true });
    await tap(name);
    await picks(page, "Claude Code");
    await field(page, "First message (optional)").fill("Fix the login");
    const may = page.getByRole("combobox", { name: "Permissions" });
    await may.selectOption("plan");
    const effort = page.getByRole("combobox", { name: "Effort" });
    await effort.selectOption("low");
    await tap(agent(page));
    await tap(page.getByRole("option", { name: "Add another agent…" }));
    await until(() => path(page) === "/settings/agents");
    other.agents = [...other.agents, { id: "pi", name: "Pi" }];
    pc.came.length = 0;
    await page.goBack();
    await until(async () => await may.count() === 1 && await may.inputValue() === "plan");
    equal(await name.getAttribute("aria-pressed"), "true");
    equal(await field(page, "First message (optional)").inputValue(), "Fix the login");
    ok(pc.came.some((one) => one.includes(address) && one.endsWith("/v1/agents?fresh=1")), pc.came.join());
    await tap(agent(page));
    await see(page.getByRole("option", { name: "Pi", exact: true }));
    await page.keyboard.press("Escape");
    await gone(page.getByRole("option"));
    // the draft is as it was also where the page was loaded anew, in the settings or in the form, and where it was closed
    const stands = async (): Promise<void> => {
      await until(async () => await may.count() === 1 && await may.inputValue() === "plan");
      equal(await name.getAttribute("aria-pressed"), "true");
      equal(await effort.inputValue(), "low");
      equal(await field(page, "First message (optional)").inputValue(), "Fix the login");
    };
    await tap(agent(page));
    await tap(page.getByRole("option", { name: "Add another agent…" }));
    await until(() => path(page) === "/settings/agents");
    await page.reload();
    await see(page.getByRole("dialog"));
    pc.came.length = 0;
    await page.goBack();
    await stands();
    ok(pc.came.some((one) => one.endsWith("/v1/agents?fresh=1")), pc.came.join());
    await page.reload();
    await stands();
    await tap(page.getByRole("button", { name: "Close", exact: true }));
    await gone(may);
    await open("/new");
    await stands();
    // only who throws it away is without it
    await tap(page.getByRole("button", { name: "Cancel", exact: true }));
    await gone(may);
    await open("/new");
    await see(agent(page));
    equal(await name.getAttribute("aria-pressed"), "false");
    await tap(name);
    await picks(page, "Claude Code");
    await see(may);
    equal(await may.inputValue(), "");
    // nor does it come back with more where nobody could say what became of it
    await may.selectOption("plan");
    other.loseNext = 1;
    await tap(page.getByRole("button", { name: "Start", exact: true }));
    await see(page.getByRole("button", { name: "Start all the same" }));
    await page.reload();
    await until(async () => await may.count() === 1 && await may.inputValue() === "plan");
    await see(page.getByText(/It may have started all the same/));
    // and it begins as it was, after another page too
    await field(page, "First message (optional)").fill("Fix the login");
    await may.selectOption("plan");
    await effort.selectOption("low");
    await page.reload();
    await stands();
    await tap(page.getByRole("button", { name: /^Start/ }));
    await until(() => other.typed.some((one) => one.includes('"permission":"plan"') && one.includes('"effort":"low"') && one.includes("Fix the login")));
  } },

  "the folder that is seen is the one that is used, and there is a way out of one that cannot be read": { size: { width: 390, height: 844 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    // an answer that comes though nobody waits for it any more
    await page.addInitScript(`(() => { const ask = window.fetch; window.fetch = (url, init) => String(url?.url ?? url).includes("late-one") ? new Promise((go) => setTimeout(go, 1500)).then(() => { window.late = true; return ask(typeof url === "string" ? url : url.url, { ...init, signal: undefined }); }) : ask(url, init); })()`);
    // the home folder, as a PC says where it is
    pc.files.set("/~/shop/a.ts", "a");
    pc.files.set("/home/me/late-one/inside/a.ts", "a");
    await open("/new");
    const folder = field(page, "Directory"), use = page.getByRole("button", { name: "Use this folder" }), one = (name: string): Locator => page.getByRole("button", { name, exact: true });
    await folder.fill("");
    await tap(one("Browse"));
    await see(one("shop"));
    await tap(use);
    await gone(use);
    ok(/^\/.*~$/.test(await folder.inputValue()), await folder.inputValue());
    ok(await one("Start").isEnabled());
    // the first look finds nothing, nor what it would be in
    await folder.fill("/nowhere/at/all");
    await tap(one("Browse"));
    await see(page.getByText("There is no such file."));
    await tap(one("Folder above"));
    await until(async () => await folder.inputValue() === "/nowhere/at");
    await tap(one("Home folder"));
    await until(async () => await folder.inputValue() === "~");
    await folder.fill("/home/me/late-one");
    await Bun.sleep(400);
    await folder.fill("/home/me/shop");
    await see(one("src"));
    await until(() => page.evaluate<boolean>("window.late === true"));
    await Bun.sleep(400);
    ok(await one("src").isEnabled());
    equal(await one("inside").count(), 0);
    await tap(use);
    equal(await folder.inputValue(), "/home/me/shop");
  } },

  "new work begins at the address of a pull request, which is cloned first, and a clone that is refused keeps what was written": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const url = "https://github.com/acme/web/pull/42", dir = "~/work/web", said = "<img src=x onerror=alert(1)> cart";
    const found = { kind: "pr", host: "github", host_name: "github.com", repo: "acme/web", repo_name: "web", clone_url: "https://github.com/acme/web.git", ssh_url: null, suggested_dir: dir, existing: null as object | null, number: 42, title: said, url, branch: "fix/cart", base_branch: "main", fetch_ref: "refs/pull/42/head", author: "mina", checks_state: "fail", cli_warning: null };
    pc.gits.set(url, found);
    pc.agents = pc.agents.map((one) => one.id === "claude" ? { ...one, first: true } : one);
    await open("/new");
    const popup = page.getByRole("dialog", { name: /^New workspace/ }), begin = popup.getByRole("button", { name: "Clone & start", exact: true }), address = field(page, "Repository, issue, or PR URL");
    // an address in the field of the folder is taken for one
    await comes(page);
    await field(page, "Directory").fill(url);
    await see(address);
    equal(await address.inputValue(), url);
    // what others wrote is text
    await see(popup.getByText(said, { exact: true }));
    equal(await popup.locator("img[src=x]").count(), 0);
    await see(popup.getByText("fix/cart → main"));
    equal(await field(page, "Clone into").inputValue(), dir);
    await picks(page, "Claude Code");
    const words = field(page, "First message (optional)");
    ok((await words.inputValue()).endsWith(url) && !(await words.inputValue()).includes(said));
    await words.fill("Finish it");
    let over = (): void => {};
    pc.cloning = new Promise((done) => { over = done; });
    pc.noClone = "clone_denied";
    await begin.click();
    await see(popup.getByText(/^Cloning acme\/web/));
    // that stands there at once, and the PC hears of it a moment later
    await until(() => pc.cloned.length > 0);
    deepEqual(pc.cloned, [{ clone_url: found.clone_url, ssh_url: null, target_dir: dir }]);
    // it is looked up once more after a failure: some of it may be done
    pc.gits.set(url, { ...found, existing: { workspace_id: "checkout", label: "checkout-api", cwd: "~/shop" } });
    over();
    await see(popup.getByText(/this PC's git sign-in may not read it/));
    equal(await address.inputValue(), url);
    equal(await words.inputValue(), "Finish it");
    // now that it is there, the worktree is made from it
    pc.noClone = null;
    const at = pc.layouts.length, makes = popup.getByText(/^Makes a worktree of fix\/cart from checkout-api/);
    withTrees(pc);
    pc.put({ ...pc.entities.get("workspace:checkout") as Workspace, repo: { id: "/home/me/shop/.git", linked: false } });
    await see(makes);
    pc.delayMs = 1_500;
    pc.came.length = 0;
    await popup.getByRole("button", { name: "Start", exact: true }).click();
    await until(() => pc.came.includes("/v1/layout"));
    pc.delayMs = 0;
    // the worktree comes to be in the list, and it was not there before
    pc.put({ ...pc.entities.get("workspace:refund") as Workspace, branch: "fix/cart" });
    await Bun.sleep(300);
    equal(await makes.count(), 1);
    await until(() => pc.layouts.length > at);
    const { start, ...tree } = pc.layouts.at(-1) as { start: { agent: string; first: { text: string } } };
    deepEqual([tree, start.agent, start.first.text], [{ do: "new_worktree", workspace: "checkout", branch: "fix/cart", base: "refs/pull/42/head" }, "claude", "Finish it"]);
    // what was begun comes back with a page that is loaded before its message has gone
    await until(async () => path(page).startsWith("/pane/") && !await page.evaluate<boolean>("/\"goes\"/.test(sessionStorage.getItem('ovis:next-new-work') ?? '')"));
    // whose branch is open already gets a tab there: git makes no second checkout of it
    await open("/new");
    await comes(page);
    await field(page, "Directory").fill(url);
    await see(popup.getByText(/^fix\/cart is open here already/));
    await popup.getByRole("button", { name: "Start", exact: true }).click();
    await until(() => (pc.layouts.at(-1) as { workspace?: string }).workspace === "refund");
    // the PC sees whether it is that pull request, or is only called the same
    deepEqual([pc.layouts.at(-1)!.do, (pc.layouts.at(-1) as { base?: string }).base], ["new_tab", "refs/pull/42/head"]);
  } },

  "without git on the PC new work at an address and the changes say so": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const url = "https://github.com/acme/web", none = "git is not installed on this PC.";
    pc.gits.set(url, { kind: "repo", host: "github", host_name: "github.com", repo: "acme/web", repo_name: "web", clone_url: `${url}.git`, ssh_url: null, suggested_dir: "~/work/web", existing: null, cli_warning: null });
    await open("/new");
    const popup = page.getByRole("dialog", { name: /^New workspace/ }), begin = popup.getByRole("button", { name: "Clone & start", exact: true });
    await comes(page);
    await field(page, "Directory").fill(url);
    await see(begin);
    // it went after the address was looked up
    pc.noGit = true;
    await begin.click();
    // by the form itself: what the address leads to is looked up anew then, and says it too
    await see(popup.locator("[role=status]:not(#git-address)").getByText(none, { exact: true }));
    // and before that nobody has to press anything to hear of it
    await open("/new");
    await comes(page);
    await field(page, "Directory").fill(url);
    await see(popup.getByText(none, { exact: true }));
    await open("/pane/pay/changes");
    await see(page.getByText(none, { exact: true }));
  } },

  "on a machine of herdr-core no work begins at an address, and the page says so before anything is asked": { ...PC, async walk({ page, pc, pcs, open }) {
    pc.gone("question:q1");
    const { others = [], ...desk } = pc.entities.get("pc") as Pc, url = "https://github.com/acme/web", mini = pcs.get("mini")!;
    pc.put({ ...desk, others: others.map((other) => other.id === "mini" ? { ...other, way: "hc" } : other) });
    mini.gits.set(url, { kind: "repo", host: "github", host_name: "github.com", repo: "acme/web", repo_name: "web", clone_url: `${url}.git`, ssh_url: null, suggested_dir: "~/web", existing: null, cli_warning: null });
    await open("/new");
    const popup = page.getByRole("dialog", { name: /^New workspace/ }), address = popup.getByRole("button", { name: "Git / Issue / PR", exact: true });
    await see(address);
    await popup.getByRole("button", { name: "맥미니", exact: true }).click();
    await see(popup.getByRole("button", { name: "맥미니", exact: true, pressed: true }));
    await until(async () => await address.count() === 0);
    // one that is given for a folder all the same
    await field(page, "Directory").fill(url);
    await see(page.locator("#git-address", { hasText: "Work cannot begin at an address on this PC yet" }));
    equal(await popup.locator("button[type=submit]").isDisabled(), true);
    await popup.getByRole("button", { name: "Folder on PC", exact: true }).click();
    await see(field(page, "Directory"));
    deepEqual([mini.gitsAsked, pc.gitsAsked, mini.cloned.length], [[], [], 0]);
  } },

  "what begins at an address stays described as it was sent, also where the PC is looked at anew meanwhile": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const [one, other] = [7, 8].map((number) => `https://github.com/acme/web/pull/${number}`) as [string, string], there = { workspace_id: "checkout", label: "checkout-api", cwd: "~/shop" };
    const found = (number: number, existing: typeof there | null) => ({ kind: "pr", host: "github", host_name: "github.com", repo: "acme/web", repo_name: "web", clone_url: "https://github.com/acme/web.git", ssh_url: null, suggested_dir: "~/web", existing, number, title: `Number ${number}`, url: one, branch: `b${number}`, base_branch: "main", fetch_ref: `refs/pull/${number}/head`, author: "mina", checks_state: "none", cli_warning: null });
    pc.gits.set(one, found(7, there));
    pc.gits.set(other, found(8, null));
    await open("/new");
    const popup = page.getByRole("dialog", { name: /^New workspace/ }), address = field(page, "Repository, issue, or PR URL");
    await popup.getByRole("button", { name: "Git / Issue / PR", exact: true }).click();
    await address.fill(one);
    await see(popup.getByText(/^Makes a worktree of b7/));
    await address.fill(other);
    await see(popup.getByText(/Then a worktree of b8 is made/));
    // it is cloned, and the worktree takes its time
    pc.onChange = () => new Promise(() => {});
    let over = (): void => {};
    pc.cloning = new Promise((done) => { over = done; });
    await popup.getByRole("button", { name: "Clone & start", exact: true }).click();
    await until(() => pc.cloned.length > 0);
    pc.gits.set(other, found(8, there));
    pc.put({ ...pc.entities.get("workspace:checkout") as Workspace, repo: { id: "/home/me/shop/.git", linked: false } });
    over();
    await until(() => pc.layouts.length > 0);
    const asked = pc.gitsAsked.length;
    pc.cut();
    await until(() => pc.gitsAsked.length > asked);
    await Bun.sleep(300);
    equal(await popup.getByText(/Then a worktree of b8 is made/).count(), 1);
    equal(await popup.getByText(/b7|is open here already/).count(), 0);
  } },

  "a finger begins new work at the address of a repository, and what gh may not read is told": { size: { width: 390, height: 844 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const repo = { kind: "repo", host: "github", host_name: "github.com", repo: "acme/web", repo_name: "web", clone_url: "https://github.com/acme/web.git", ssh_url: null, suggested_dir: "~/web", existing: null };
    pc.gits.set("acme/web", repo);
    pc.gits.set("acme/web#7", { ...repo, kind: "issue", number: 7, title: "Issue #7", url: "https://github.com/acme/web/issues/7", branch: "issue-7", cli_warning: { code: "gh_signed_out", message: "" } });
    await open("/new");
    await tap(page.getByRole("button", { name: "Git / Issue / PR", exact: true }));
    const address = field(page, "Repository, issue, or PR URL"), begin = page.getByRole("button", { name: "Clone & start", exact: true });
    ok((await address.boundingBox())!.height >= 44);
    await address.fill("not/an/address");
    await see(page.getByText("This is no address of a repository, an issue or a pull request."));
    await address.fill("acme/web#7");
    // right below the address, where a keyboard leaves it in sight; and what the PC calls it, which could not read it, is no title
    await see(page.locator("#git-address", { hasText: /gh on this PC is not signed in.*only the repository is opened/ }));
    equal(await page.getByText("Issue #7", { exact: true }).count(), 0);
    // no address is written down, as any may hold a secret: a page that is loaded anew has none
    ok(!(await page.evaluate<string>("JSON.stringify({ ...sessionStorage })")).includes("acme/web"));
    await page.reload();
    await tap(page.getByRole("button", { name: "Git / Issue / PR", exact: true }));
    equal(await address.inputValue(), "");
    await address.fill("acme/web");
    await see(begin);
    await field(page, "Clone into").fill("~/work/web");
    await tap(begin);
    await until(() => pc.layouts.length > 0);
    const { do: what, folder } = pc.layouts.at(-1) as { do: string; folder: string };
    deepEqual([what, folder], ["new_workspace", "/home/me/work/web"]);
    await until(() => path(page).startsWith("/pane/"));
  } },

  "the address of a repository that holds a name and a password is refused at once, and nothing of it stays": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open("/new");
    const address = field(page, "Repository, issue, or PR URL"), held = (): Promise<string> => page.evaluate<string>("JSON.stringify([{ ...sessionStorage }, { ...localStorage }, document.body.innerHTML, [...document.querySelectorAll('input, textarea')].map((one) => one.value)])");
    const refuses = async (): Promise<void> => { await see(page.getByText("An address with a name or a password in it is not taken.", { exact: false })); equal(await address.inputValue(), ""); ok(!/s3cret|alice/.test(await held())); };
    await comes(page);
    await field(page, "Directory").fill("https://alice:s3cret@github.com/acme/app");
    await refuses();
    // nor while it is typed, before its @ tells what it is
    await address.pressSequentially("https://alice:s3cret");
    ok(!/s3cret/.test(await page.evaluate<string>("JSON.stringify({ ...sessionStorage })")));
    await address.pressSequentially("@");
    await refuses();
    await page.reload();
    await see(page.getByRole("dialog", { name: /^New workspace/ }));
    ok(!/s3cret|alice/.test(await held()));
    equal(pc.gitsAsked.some((asked) => /s3cret/.test(asked)), false);
    // whatever of an address stands in the field of the folder
    for (const [typed, rest] of [["ssh://alice:s3cret", "@"], ["ssh://forge.test/acme?token=s3cret", ""]] as const) {
      await comes(page);
      await field(page, "Directory").fill("");
      await field(page, "Directory").pressSequentially(typed);
      ok(!/s3cret/.test(await page.evaluate<string>("JSON.stringify({ ...sessionStorage })")), typed);
      if (!rest) continue;
      await page.keyboard.type(rest);
      await refuses();
      await page.reload();
      await see(field(page, "Directory"));
      ok(!/s3cret|alice/.test(await held()));
    }
    await page.reload();
    await comes(page);
    ok(!/s3cret/.test(await held()));
    // one that signs in with a key has no secret in it
    await page.getByRole("button", { name: "Git / Issue / PR", exact: true }).click();
    await address.fill("git@github.com:acme/app.git");
    equal(await address.inputValue(), "git@github.com:acme/app.git");
  } },

  "the left sidebar plus button opens a new shell workspace immediately like the Herdr app, inheriting the focused pane folder or home": { ...PC, async walk({ page, pc, pcs, open }) {
    pc.gone("question:q1");
    await open("/pane/pay");
    await page.getByRole("button", { name: "New workspace", exact: true }).click();
    await until(() => /\/pane\/new\d+\/terminal$/.test(path(page)));
    equal(await page.getByRole("dialog", { name: /^New workspace/ }).count(), 0);
    deepEqual(pc.layouts.at(-1), { do: "new_workspace", folder: "/home/me/shop" });

    // Per-PC plus button on another PC starts in that PC's home when focus is on a different PC.
    const mini = pcs.get("mini")!;
    await page.getByRole("button", { name: "New workspace · 맥미니" }).click();
    await until(() => /\/pc\/mini\/pane\/new\d+\/terminal$/.test(path(page)));
    deepEqual(mini.layouts.at(-1), { do: "new_workspace", folder: "~" });

    // Collapsed sidebar rail plus button also creates a shell workspace immediately.
    await page.getByRole("button", { name: "Hide workspace list" }).click();
    await page.getByRole("button", { name: "New workspace", exact: true }).click();
    await until(() => mini.layouts.length === 2);
    deepEqual(mini.layouts.at(-1), { do: "new_workspace", folder: "~" });

    // Refusal shows an error banner without leaving a stale modal.
    mini.refuses = "The Herdr app arranges the tabs on this PC";
    await page.getByRole("button", { name: "New workspace", exact: true }).click();
    await see(page.getByRole("alert").filter({ hasText: "The Herdr app arranges the tabs on this PC" }));
    mini.refuses = null;

    // Delayed pane events: plus stays disabled across the HTTP-to-event gap AND across folding the sidebar, blocking duplicate clicks until the pane arrives.
    // Also verifies that a newer failing start on another PC does NOT suppress opening the first PC's valid shell when its event arrives.
    await page.getByRole("button", { name: "Show workspace list" }).click();
    await open("/pane/pay");
    const delayedBefore = pc.layouts.length;
    pc.onChange = () => "delayed1";
    const topPlus = page.getByRole("button", { name: "New workspace", exact: true });
    await topPlus.click();
    await until(() => pc.layouts.length === delayedBefore + 1);
    await until(() => topPlus.isDisabled());
    // Newer start on another PC fails while local PC is still waiting for its pane event.
    mini.refuses = "The Herdr app arranges the tabs on this PC";
    await page.getByRole("button", { name: "New workspace · 맥미니" }).click();
    await see(page.getByRole("alert").filter({ hasText: "The Herdr app arranges the tabs on this PC" }));
    mini.refuses = null;
    // Folding the list preserves pending state on the collapsed rail without allowing a duplicate create.
    await page.getByRole("button", { name: "Hide workspace list" }).click();
    await until(() => page.getByRole("button", { name: "New workspace", exact: true }).isDisabled());
    equal(pc.layouts.length, delayedBefore + 1);
    // Delivering the delayed pane event still opens the first PC's new terminal and re-enables the button.
    const hostPc = pc.entities.get("pc") as Pc;
    pc.put(
      { ...hostPc, workspaces: [...hostPc.workspaces, "w-delayed1"] },
      { kind: "workspace", id: "w-delayed1", name: "delayed1", folder: "/home/me/shop", panes: ["delayed1"], tabs: ["delayed1"] },
      { kind: "pane", id: "delayed1", title: "zsh", agent: null, folder: "/home/me/shop", status: "idle" },
    );
    await until(() => path(page) === "/pane/delayed1/terminal");
    await until(async () => !(await page.getByRole("button", { name: "New workspace", exact: true }).isDisabled()));
    pc.onChange = null;

    // Lost response: retains ambiguity (does not hijack an unrelated concurrent shell), survives folding and switching PCs, and blocks duplicates until dismissed.
    await page.getByRole("button", { name: "Show workspace list" }).click();
    await open("/pane/pay");
    const beforeCount = pc.layouts.length;
    pc.onChange = () => null;
    pc.loseNext = 1;
    await page.getByRole("button", { name: "New workspace", exact: true }).click();
    await see(page.getByRole("alert").filter({ hasText: "No answer from the PC" }));
    equal(pc.layouts.length, beforeCount + 1);

    // Concurrent shell created by another device must NOT be selected as reconciliation or clear the warning.
    const pcNow = pc.entities.get("pc") as Pc;
    pc.put(
      { ...pcNow, workspaces: [...pcNow.workspaces, "w-other-dev"] },
      { kind: "workspace", id: "w-other-dev", name: "other-dev", folder: "/home/me/shop", panes: ["other-shell"], tabs: ["other-shell"] },
      { kind: "pane", id: "other-shell", title: "zsh", agent: null, folder: "/home/me/shop", status: "idle" },
    );
    equal(path(page), "/pane/pay");
    await see(page.getByRole("alert").filter({ hasText: "No answer from the PC" }));

    // Folding the list while uncertain keeps the warning and duplicate guard on the collapsed rail.
    await page.getByRole("button", { name: "Hide workspace list" }).click();
    await see(page.getByRole("alert").filter({ hasText: "No answer from the PC" }));
    await page.getByRole("button", { name: "New workspace", exact: true }).click();
    equal(pc.layouts.length, beforeCount + 1);

    // Starting on another PC works independently while preserving the uncertain guard for the first PC.
    await page.getByRole("button", { name: "Show workspace list" }).click();
    const miniBefore = mini.layouts.length;
    await page.getByRole("button", { name: "New workspace · 맥미니" }).click();
    await until(() => mini.layouts.length === miniBefore + 1 && /\/pc\/mini\/pane\/new\d+\/terminal$/.test(path(page)));
    await page.locator('a[href="/pane/pay"]').first().click();
    await until(() => path(page) === "/pane/pay");
    await page.getByRole("button", { name: "New workspace", exact: true }).click();
    await see(page.getByRole("alert").filter({ hasText: "No answer from the PC" }));
    equal(pc.layouts.length, beforeCount + 1);

    // Dismissing the warning for this PC allows a fresh attempt.
    await page.getByRole("button", { name: "Dismiss", exact: true }).click();
    pc.onChange = null;
    await page.getByRole("button", { name: "New workspace", exact: true }).click();
    await until(() => /\/pane\/new\d+\/terminal$/.test(path(page)));
    equal(pc.layouts.length, beforeCount + 2);
  } },

  "what is typed right after the plus goes into the new shell and nowhere else, and a folder that is gone is said": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.terminal("pay").print("$ pay");
    pc.terminal("fresh").print("$ ");
    await open("/pane/pay/terminal");
    await until(() => page.evaluate<boolean>("document.activeElement?.closest('.terminal') !== null"));
    const typed = Promise.withResolvers<void>(), plus = page.getByRole("button", { name: "New workspace", exact: true });
    pc.onChange = async () => {
      await typed.promise;
      const now = pc.entities.get("pc") as Pc;
      pc.put({ ...now, workspaces: [...now.workspaces, "w-fresh"] }, { kind: "workspace", id: "w-fresh", name: "fresh", folder: "/home/me/shop", panes: ["fresh"], tabs: ["fresh"] }, { kind: "pane", id: "fresh", title: "zsh", agent: null, folder: "/home/me/shop", status: "idle" });
      return "fresh";
    };
    await plus.click();
    await until(() => pc.layouts.length === 1);
    await page.keyboard.type("ls -l");
    typed.resolve();
    await until(() => pc.terminal("fresh").typed === "ls -l");
    equal(path(page), "/pane/fresh/terminal");
    equal(pc.terminal("pay").typed, "");
    pc.onChange = null;
    // whoever is refused stays where they are, and is told why
    pc.refuses = "This folder is not there any more";
    await plus.click();
    await see(page.getByRole("alert").filter({ hasText: "This folder is not there any more" }));
    equal(path(page), "/pane/fresh/terminal");
    ok(!await plus.isDisabled());
    pc.refuses = null;
  } },

  "a plus that is pressed before what makes the workspace has come makes it then, once": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const { promise, resolve } = Promise.withResolvers<void>();
    // the worker of the page fetches it ahead, and gives it from there past this
    await page.addInitScript("delete Navigator.prototype.serviceWorker");
    await page.route(/\/new-space-[^/]*\.js/, async (route) => { await promise; await route.continue(); });
    const plus = page.getByRole("button", { name: "New workspace", exact: true });
    await open("/pane/pay");
    await plus.click();
    await until(() => plus.isDisabled());
    equal(pc.layouts.length, 0);
    resolve();
    await until(() => /\/pane\/new\d+\/terminal$/.test(path(page)));
    equal(pc.layouts.length, 1);
  } },

  "a plus that is pressed before what makes the workspace has come leads nobody away who has left, and makes none for them": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const { promise, resolve } = Promise.withResolvers<void>();
    // the worker of the page fetches it ahead, and gives it from there past this
    await page.addInitScript("delete Navigator.prototype.serviceWorker");
    await page.route(/\/new-space-[^/]*\.js/, async (route) => { await promise; await route.continue(); });
    const plus = page.getByRole("button", { name: "New workspace", exact: true });
    await open("/pane/pay");
    await plus.click();
    await until(() => plus.isDisabled());
    await page.locator(".agents a", { hasText: "내보내기 버튼" }).click();
    await until(() => path(page).startsWith("/pane/export"));
    resolve();
    await until(async () => !await plus.isDisabled());
    equal(pc.layouts.length, 0);
    ok(path(page).startsWith("/pane/export"));
  } },

  "what is typed after the plus goes into the new shell also where the part that takes it was still on its way as somebody pressed": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.onChange = () => shellIn(pc);
    await page.addInitScript("delete Navigator.prototype.serviceWorker");
    const asked = Promise.withResolvers<void>(), comes = Promise.withResolvers<void>();
    await page.route(/\/typed-ahead-[^/]*\.js/, async (route) => { asked.resolve(); await comes.promise; await route.continue(); });
    await openList(page, open);
    const plus = page.locator(".list").getByRole("button", { name: "New workspace", exact: true });
    await see(plus);
    await asked.promise;
    await tap(plus);
    comes.resolve();
    await until(() => pc.layouts.length === 1);
    await page.keyboard.type("ls -l");
    await until(() => pc.terminal("fresh").typed === "ls -l");
    equal(path(page), "/pane/fresh/terminal");
  } },

  "what is typed from the press of a plus on goes into the new shell, though nothing that makes it or takes the keys has come yet": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.onChange = () => shellIn(pc);
    const comes = await holdsBack(page, /\/(?:typed-ahead|new-space)-[^/]*\.js/);
    await openList(page, open);
    await tap(page.locator(".list").getByRole("button", { name: "New workspace", exact: true }));
    await typesAll(page);
    comes();
    await goesInto(page, pc);
  } },

  "what is typed from the press of the plus of the tabs on goes into the new tab, though what takes the keys has not come yet": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const comes = await holdsBack(page, /\/typed-ahead-[^/]*\.js/), answers = Promise.withResolvers<void>();
    pc.onChange = async () => { await answers.promise; return shellIn(pc); };
    await open("/pane/pay");
    await page.getByRole("button", { name: "New tab", exact: true }).click();
    await typesAll(page);
    comes();
    answers.resolve();
    await goesInto(page, pc);
    equal(pc.layouts.length, 1);
  } },

  "new work: what is typed from the press of Start on goes into the shell, though what takes the keys has not come yet": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const comes = await holdsBack(page, /\/typed-ahead-[^/]*\.js/), answers = Promise.withResolvers<void>();
    pc.onChange = async () => { await answers.promise; return shellIn(pc); };
    await open("/new");
    await picks(page, "Shell");
    const start = page.getByRole("button", { name: "Start", exact: true });
    await until(() => start.isEnabled());
    await start.click();
    await typesAll(page);
    comes();
    answers.resolve();
    await goesInto(page, pc);
  } },

  ...Object.fromEntries(["is made first", "is refused"].map((how): [string, Ways[string]] => [`what is typed for a new tab goes into that, though a workspace that was asked for before it ${how}`, { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const answers = Promise.withResolvers<void>(), tab = Promise.withResolvers<void>();
    pc.onChange = async ({ do: what }) => {
      if (what === "new_tab") { await tab.promise; return shellIn(pc); }
      await answers.promise;
      if (how === "is refused") return null;
      pc.terminal("early").print("$ ");
      const now = pc.entities.get("pc") as Pc;
      pc.put({ ...now, workspaces: [...now.workspaces, "w-early"] }, { kind: "workspace", id: "w-early", name: "early", folder: "/srv", panes: ["early"], tabs: ["early"] }, { kind: "pane", id: "early", title: "bash", agent: null, folder: "/srv", status: "idle" } as Pane, { kind: "tab", id: "early", name: null, shape: { pane: "early" }, alone: null });
      return "early";
    };
    await open("/pane/pay/terminal");
    await until(() => page.evaluate<boolean>("document.activeElement?.closest('.terminal') !== null"));
    const plus = page.getByRole("button", { name: "New workspace", exact: true });
    await plus.click();
    await page.getByRole("button", { name: "New tab", exact: true }).click();
    await until(() => pc.layouts.length === 2);
    await typesAll(page);
    answers.resolve();
    // it is through with that one
    await until(async () => !await plus.isDisabled());
    tab.resolve();
    await goesInto(page, pc);
    equal(pc.terminal("early").typed, "");
  } }])),

  "where what takes the keys never comes, nothing holds the keyboard once somebody has left the new tab, and nothing they typed goes elsewhere": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.onChange = () => shellIn(pc);
    const comes = await holdsBack(page, /\/typed-ahead-[^/]*\.js/), field = page.locator("body > textarea");
    await open("/pane/pay");
    await see(box(page));
    await page.getByRole("button", { name: "New tab", exact: true }).click();
    await typesAll(page);
    await until(() => path(page) === "/pane/fresh/terminal");
    // it waits there with what was typed
    await page.keyboard.type("x");
    equal(await field.inputValue(), "ls sr\t\nx");
    await row(page, "agent", "|pay").click();
    await until(() => path(page).startsWith("/pane/pay"));
    await until(async () => await field.count() === 0);
    await see(box(page));
    comes();
    await box(page).click();
    await page.keyboard.type("for the agent");
    await until(async () => await box(page).inputValue() === "for the agent");
    deepEqual([pc.terminal("fresh").typed, pc.terminal("pay").typed, pc.typed], ["", "", []]);
  } },

  "what is typed for a new tab goes into that, though the answer to one that was asked for before it comes later": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const first = Promise.withResolvers<void>(), second = Promise.withResolvers<void>();
    let asked = 0;
    pc.onChange = async () => {
      if ((asked += 1) === 1) { await first.promise; return "early"; }
      await second.promise;
      return "fresh";
    };
    let answered = 0;
    page.on("requestfinished", (request) => { if (request.method() === "POST" && request.url().includes("/layout")) answered += 1; });
    await open("/pane/pay");
    const plus = page.getByRole("button", { name: "New tab", exact: true });
    await plus.click();
    await until(() => pc.layouts.length === 1);
    await plus.click();
    await until(() => pc.layouts.length === 2);
    await typesAll(page);
    second.resolve();
    await until(() => answered === 1);
    first.resolve();
    await until(() => answered === 2);
    // the PC tells of it after both answers
    await page.evaluate("new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))");
    shellIn(pc);
    await goesInto(page, pc);
  } },

  "a plus that is pressed before what makes the workspace has come holds the keyboard no more once somebody goes back by the keyboard": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const comes = await holdsBack(page, /\/new-space-[^/]*\.js/), field = page.locator("body > textarea");
    await open("/pane/count/terminal");
    await row(page, "agent", "|pay").click();
    await until(() => path(page).startsWith("/pane/pay"));
    await page.getByRole("button", { name: "New workspace", exact: true }).click();
    await until(async () => await field.count() === 1);
    await page.goBack();
    await until(() => path(page).startsWith("/pane/count"));
    await until(async () => await field.count() === 0);
    comes();
    await until(async () => !await page.getByRole("button", { name: "New workspace", exact: true }).isDisabled());
    deepEqual(pc.layouts, []);
  } },

  "a Tab in the middle of a word that is composed is left to what composes it, also before what takes the keys has come": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.onChange = () => new Promise(() => {});
    await holdsBack(page, /\/typed-ahead-[^/]*\.js/);
    await open("/pane/pay");
    await page.getByRole("button", { name: "New tab", exact: true }).click();
    const field = page.locator("body > textarea");
    await until(async () => await field.count() === 1);
    deepEqual(await field.evaluate((field: HTMLTextAreaElement) => [field.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", isComposing: true, bubbles: true, cancelable: true })), field.value]), [true, ""]);
  } },

  "what takes the keys and comes just as somebody has left the new tab holds the keyboard no more either": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.onChange = () => shellIn(pc);
    // nobody looks where one is by now until this is over
    await page.addInitScript("{ const { setInterval } = globalThis; globalThis.setInterval = (does, ms, ...rest) => setInterval((...all) => { if (!globalThis.holdsLooks) does(...all); }, ms, ...rest); }");
    let part = "";
    page.on("request", (request) => { if (/\/typed-ahead-[^/]*\.js/.test(request.url())) part = request.url(); });
    const comes = await holdsBack(page, /\/typed-ahead-[^/]*\.js/), field = page.locator("body > textarea");
    await open("/pane/pay");
    await see(box(page));
    await page.getByRole("button", { name: "New tab", exact: true }).click();
    await typesAll(page);
    await until(() => path(page) === "/pane/fresh/terminal");
    await page.evaluate("globalThis.holdsLooks = true");
    await row(page, "agent", "|pay").click();
    await until(() => path(page).startsWith("/pane/pay"));
    comes();
    // it has run by then
    await page.evaluate(`import(${JSON.stringify(part)}).then(() => {})`);
    await page.evaluate("globalThis.holdsLooks = false");
    await until(async () => await field.count() === 0);
    await box(page).click();
    await page.keyboard.type("for the agent");
    await until(async () => await box(page).inputValue() === "for the agent");
    deepEqual([pc.terminal("fresh").typed, pc.terminal("pay").typed, pc.typed], ["", "", []]);
  } },

  "a finger has the plus too, and a device that only watches has none": { async walk({ page, pc, pcs, open }) {
    pc.gone("question:q1");
    pcs.get("mini")!.watch = true;
    await openList(page, open);
    const plus = page.locator(".list").getByRole("button", { name: /^New workspace/ });
    // the one at the top, and that of each PC where somebody may begin, once that answers
    await see(page.locator(".list").getByText("cli-tools"));
    await until(async () => (await plus.evaluateAll((all) => all.map((one) => one.getAttribute("aria-label")))).join() === "New workspace,New workspace · 쓰래드리퍼,New workspace · 호스트해치");
    for (const { width, height } of await Promise.all((await plus.all()).map(async (one) => (await one.boundingBox())!))) ok(width >= 44 && height >= 44);
    await tap(plus.first());
    await until(() => /\/pane\/new\d+\/terminal$/.test(path(page)));
    deepEqual(pc.layouts.map(({ do: what }) => what), ["new_workspace"]);
    pc.watch = true;
    await openList(page, open);
    for (const workspace of ["checkout-api", "cli-tools", "landing"]) await see(page.locator(".list").getByText(workspace, { exact: true }).first());
    equal(await plus.count(), 0);
  } },

  "a new workspace by the plus leads nobody there who has left meanwhile, though they came back, nor to a pane of a later run with the same id": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open("/pane/pay");
    const plus = page.getByRole("button", { name: "New workspace", exact: true }), shell = (id: string): void => {
      const now = pc.entities.get("pc") as Pc;
      pc.put({ ...now, workspaces: [...now.workspaces, `w-${id}`] }, { kind: "workspace", id: `w-${id}`, name: id, folder: "/home/me/shop", panes: [id], tabs: [id] }, { kind: "pane", id, title: "zsh", agent: null, folder: "/home/me/shop", status: "idle" });
    };
    // the PC takes its time to answer, and they look elsewhere
    const { promise, resolve } = Promise.withResolvers<string>();
    pc.onChange = () => promise;
    await plus.click();
    await until(() => pc.layouts.length === 1);
    await page.locator(".agents a", { hasText: "내보내기 버튼" }).click();
    await until(() => path(page).startsWith("/pane/export"));
    await page.goBack();
    await until(() => path(page) === "/pane/pay");
    ok(await plus.isDisabled());
    shell("made1");
    resolve("made1");
    // it is there and can be asked for again, and they are where they were
    await until(async () => !await plus.isDisabled());
    equal(path(page), "/pane/pay");
    // pressed twice it is made once
    pc.onChange = () => "made2";
    await plus.dblclick();
    await until(() => pc.layouts.length === 2);
    await until(() => plus.isDisabled());
    // before the PC tells of it, it starts its terminals anew, and one of those has that id
    pc.put({ ...pc.entities.get("pc") as Pc, run: "second" });
    shell("made2");
    await until(async () => !await plus.isDisabled());
    equal(path(page), "/pane/pay");
    equal(pc.layouts.length, 2);
    pc.onChange = null;
  } },

  "the plus of the tabs opens a terminal, the form, or the agent that was started last, as somebody chose": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const button = (name: string): Locator => page.getByRole("button", { name, exact: true }), choices = page.getByRole("radiogroup", { name: "Tab row + button" });
    const chooses = async (name: string): Promise<void> => { await open("/settings/chat"); await choices.getByRole("radio", { name, exact: true }).click(); await until(async () => await choices.getByRole("radio", { name, exact: true }).getAttribute("aria-checked") === "true"); await open("/pane/pay"); };
    // nobody chose: a terminal, at once
    await open("/pane/pay");
    await button("New tab").click();
    await until(() => /^\/pane\/new\d+\/terminal$/.test(path(page)));
    deepEqual(pc.layouts, [{ do: "new_tab", workspace: "checkout" }]);
    // the form, which starts nothing by itself
    await chooses("Choose agent");
    await button("New tab with agent…").click();
    const form = page.getByRole("dialog", { name: /^New tab/ });
    await see(form);
    equal(pc.layouts.length, 1);
    await page.keyboard.press("Escape");
    await gone(form);
    // none was started here yet: the same form, and the button says so
    await chooses("Last agent");
    await button("New tab with agent…").click();
    await see(form);
    await agent(page).click();
    await page.getByRole("option", { name: "Codex" }).click();
    await form.getByRole("button", { name: "Start", exact: true }).click();
    await until(() => pc.layouts.length === 2);
    await gone(form);
    await open("/pane/pay");
    // a second press while it starts makes no second one
    pc.delayMs = 500;
    const plus = button("New tab with the last agent");
    await plus.dblclick();
    await until(async () => await plus.isDisabled());
    await until(() => /^\/pane\/new\d+/.test(path(page)));
    pc.delayMs = 0;
    await until(async () => !await plus.isDisabled());
    equal(pc.layouts.length, 3);
    deepEqual(pc.layouts.at(-1), { do: "new_tab", workspace: "checkout", start: { agent: "codex" } });
    // what the PC refuses is said
    await open("/pane/pay");
    pc.refuses = "There is no room";
    await plus.click();
    await see(page.getByRole("alert").getByText("Not done. There is no room"));
    equal(path(page), "/pane/pay");
    pc.refuses = null;
    // and where it has that agent no more, somebody chooses another one
    pc.agents = pc.agents.filter(({ id }) => id !== "codex");
    const count = pc.layouts.length;
    await plus.click();
    await see(form);
    equal(pc.layouts.length, count);
  } },
};
