import { deepEqual, equal, match, ok } from "node:assert/strict";
import type { Locator, Page } from "playwright-core";
import type { Change, Pane, Pc, Tab, Workspace } from "../../../packages/wire/v1.ts";
import { projectNextSettings } from "../../../packages/wire/preferences.ts";
import type { ScriptedPc } from "./server.ts";
import { acts, enters, gone, openList, picks, see, tap, until, type Ways } from "./ways.ts";
import { chosen, fingers, middle, typing } from "./ways.terminal.ts";

const PC = { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 } };
/** As wide as a PC, and used by fingers. */
const TABLET = { size: PC.size };
const menu = (page: Page): Locator => page.getByRole("menu");
/** Presses the three dots of a tab, which stand there under a finger, or with the focus in it. */
const tapsDots = async (tab: Locator): Promise<void> => {
  const dots = tab.getByRole("button", { name: /^Actions for/ });
  await dots.focus();
  await dots.tap();
};
/** Its terminals begin anew, and count from the first again; undefined: nobody knows which run it is. It is over once the page shows what came with it. */
const beginsAnew = async (page: Page, pc: ScriptedPc, run: string | undefined): Promise<void> => {
  const name = `anew ${++begun}`;
  pc.put({ ...pc.entities.get("pc") as Pc, run }, { ...pc.entities.get("workspace:stock") as Workspace, name });
  await see(page.locator(".list").getByText(name, { exact: true }));
  await page.evaluate("new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))");
};
let begun = 0;
export const entry = (page: Page, name: string): Locator => menu(page).getByRole("menuitem").filter({ has: page.getByText(name, { exact: true }) });
export const row = (page: Page, kind: string, id: string): Locator => page.locator(`[data-menu="${kind}:${id}"]`).first();
const asks = (page: Page): Locator => page.getByRole("alertdialog");
/** What is pressed goes there. */
const has = async (on: Locator): Promise<void> => { await see(on); await until(() => on.evaluate((on) => on.contains(document.activeElement))); };

/** The Enter with which an input method ends the syllable that somebody writes there: to the field it is none. */
async function endsSyllable(field: Locator): Promise<void> {
  equal(await enters(field, { isComposing: true, keyCode: 229 }), false);
  // Safari tells it by the number alone, once the syllable is written
  equal(await enters(field, { keyCode: 229 }, true), false);
  // but a keyboard of Android may give a plain one that number
  await Bun.sleep(150);
  equal(await enters(field, { keyCode: 229 }), true);
}
/** Writes "한글" there and presses Enter once, in Chromium as Gboard does it: with the last syllable still open, and with the number of a plain Enter. */
async function sendsKorean(page: Page, field: Locator): Promise<void> {
  const isOpen = page.context().browser()!.browserType().name() === "chromium";
  await field.fill(isOpen ? "한" : "한글");
  if (isOpen) await (await page.context().newCDPSession(page)).send("Input.imeSetComposition", { text: "글", selectionStart: 1, selectionEnd: 1 });
  await page.keyboard.press("Enter");
}

/** Asks for the menu of `of` while `part` of the page, that has it, is still on its way. `anew`: its terminals begin anew meanwhile, and that menu is asked for again. */
const early = (part: string, of: (page: Page) => Locator, says: string, anew = false): Ways[string]["walk"] => async ({ page, pc, open }) => {
  pc.gone("question:q1");
  const letGo = await held(page, new RegExp(`/assets/${part}-[^/]+\\.js$`));
  await open("/pane/pay/terminal");
  await see(page.locator("section.terminal .pane-canvas"));
  await of(page).click({ button: "right" });
  await page.waitForTimeout(200);
  equal(await menu(page).count(), 0);
  // what was pressed is drawn anew meanwhile, as a list or a row of tabs may be
  await of(page).evaluate((on) => { const row = on.closest<HTMLElement>("[data-menu]")!; if (row.matches("[data-tab]")) row.replaceWith(row.cloneNode(true)); });
  if (anew) await beginsAnew(page, pc, "second");
  await letGo();
  if (anew) {
    await come(page);
    await page.waitForTimeout(300);
    equal(await menu(page).count(), 0);
    await of(page).click({ button: "right" });
  }
  await see(entry(page, says));
};
/** Holds back a part of the page, that which draws a chat without `part`, until what it gives is called, which is over once the page has asked for it. */
export async function held(page: Page, part = /\/assets\/face-[^/]+\.js$/): Promise<() => Promise<void>> {
  const asked = Promise.withResolvers<void>(), given = Promise.withResolvers<void>();
  // the worker of the page would give the part past this
  await page.addInitScript(() => { Reflect.deleteProperty(Navigator.prototype, "serviceWorker"); });
  await page.context().route(part, async (route) => { asked.resolve(); await given.promise; await route.continue(); });
  return async () => { await asked.promise; given.resolve(); };
}
/** The menus come after the first picture. */
export const come = async (page: Page): Promise<void> => {
  await until(() => page.evaluate<boolean>("['list-menu', 'pane-menu', 'menu'].every((part) => performance.getEntriesByType('resource').some(({ name, responseEnd }) => name.includes(`/${part}-`) && responseEnd > 0))"));
  await Bun.sleep(200);
};
/** Whether the page listens to the right button where `on` is, which a busy machine may do long after the part has come. It is asked beside it, so that nothing else hears of that. */
const listens = (on: Locator): Promise<boolean> => on.evaluate((on) => {
  const probe = document.body.appendChild(document.createElement("i"));
  probe.dataset["menu"] = on.closest<HTMLElement>("[data-menu]")?.dataset["menu"] ?? "";
  const heard = !probe.dispatchEvent(new MouseEvent("mousedown", { button: 2, bubbles: true, cancelable: true }));
  probe.remove();
  return heard;
});
/** `checkout` is closed and nothing under it: `press` presses that entry of its menu. */
async function closesAlone(page: Page, pc: ScriptedPc, press: (name: string) => Promise<void>): Promise<void> {
  await press("Close workspace");
  await see(asks(page).getByText("The workspaces of its 2 worktrees stay open."));
  await asks(page).getByRole("button", { name: "Close workspace", exact: true }).click();
  await gone(asks(page));
  deepEqual(pc.layouts, [{ do: "close_workspace", workspace: "checkout", run: "first" }]);
  await gone(row(page, "workspace", "|checkout"));
  await see(row(page, "workspace", "|stock"));
  await see(row(page, "workspace", "|refund"));
}
/** Out of what lies over the screen. */
const out = async (page: Page): Promise<void> => { await page.keyboard.press("Escape"); await gone(page.getByRole("dialog")); };
/** What is in the menu of `on`. */
export async function menuOf(page: Page, on: Locator): Promise<string[]> {
  await see(on);
  await come(page);
  await until(() => listens(on));
  await on.click({ button: "right" });
  await has(menu(page));
  return menu(page).getByRole("menuitem").locator("span").allInnerTexts();
}
/** Until one is there. */
const stands = (page: Page, path: string): Promise<void> => until(() => new URL(page.url()).pathname === path);
/** Until a phone has this pane behind its list, or none. */
const remembers = (page: Page, path: string | null): Promise<void> => until(async () => await page.evaluate("localStorage.getItem('ovis:next-last')") === path);
async function removes(page: Page, pc: Locator): Promise<void> {
  await menuOf(page, pc);
  await entry(page, "Remove PC…").click();
  await asks(page).getByRole("button", { name: "Remove PC" }).click();
  await gone(asks(page));
}
/** The list is told that this one is no more. */
function without(own: ScriptedPc, id: string): void {
  const pc = own.entities.get("pc") as Pc;
  own.put({ ...pc, others: pc.others!.filter((other) => other.id !== id) });
}
/** Hears the next one that asks for a menu before the page does: of what it was, and whether the page has taken it. It listens once this is over; what it gives waits for that one. */
const hears = async (page: Page): Promise<() => Promise<unknown>> => {
  await page.evaluate("globalThis.asked = null; addEventListener('contextmenu', (event) => { const of = event.target.closest('[data-menu]')?.dataset.menu ?? null; setTimeout(() => { globalThis.asked = [of, event.defaultPrevented]; }); }, { capture: true, once: true });");
  return async () => { await until(async () => await page.evaluate("asked !== null") === true); return page.evaluate("asked"); };
};

/** A finger that rests somewhere for so long, and is lifted. In Chromium it is one of the browser's own; WebKit has none for a script. */
export async function rest(page: Page, on: Locator, ms: number, by = 0): Promise<void> {
  const { x, y, width, height } = (await on.boundingBox())!, at = { x: x + width / 2, y: y + height / 2 }, to = { ...at, y: at.y + by };
  if (page.context().browser()!.browserType().name() === "webkit") return fingers(page, [{ 1: [at.x, at.y] }, { 1: [to.x, to.y] }], ms / 2);
  const own = await page.context().newCDPSession(page);
  await own.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [at] });
  if (by) await own.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [to] });
  await Bun.sleep(ms);
  await own.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

const FOLDER = "/home/me/.herdr/worktrees/shop/feat-refund-page";
const SHOP = { kind: "workspace" as const, id: "checkout", name: "checkout-api", panes: ["pay", "export", "retry"], tabs: ["pay-tab", "export-tab", "retry-tab"], folder: "/home/me/shop", repo: { id: "/home/me/shop/.git", linked: false, told: true as const }, worktrees: "starts" as const };
/** A repository with a worktree that is open and others that are not. */
/** Three workspaces with a pull request of four digits, one of five, and twelve of them. */
function marked(pc: ScriptedPc): void {
  type Pull = NonNullable<Workspace["pulls"]>[number];
  const pull = (number: number): Pull => ({ number, url: `https://github.com/me/shop/pull/${number}`, title: `Change ${number}`, state: "open" });
  const has: Record<string, Pull[]> = { checkout: [pull(8458)], stock: [pull(12345)], refund: Array.from({ length: 12 }, (_, i) => pull(100 + i)) };
  for (const [id, pulls] of Object.entries(has)) pc.put({ ...pc.entities.get(`workspace:${id}`) as Workspace, pulls });
}
/** Their marks at each of these `widths` of the list, with names of 8 to 30 letters: those that are `cut`, by a second line or by the end of their ground, how many are the sign `alone` and how many `whole`, and the narrowest name. */
async function marksIn(page: Page, widths: number[]): Promise<{ cut: string[]; alone: number; whole: number; least: number }> {
  for (const [id, text] of [["checkout", "#8458"], ["stock", "#12345"], ["refund", "+12"]] as const) await row(page, "workspace", `|${id}`).getByText(text, { exact: true }).waitFor({ state: "attached" });
  return page.evaluate(sweep, widths);
}
async function sweep(widths: number[]): Promise<{ cut: string[]; alone: number; whole: number; least: number }> {
  await document.fonts.ready;
  const list = document.querySelector<HTMLElement>(".list")!, cut: string[] = [], range = document.createRange(), at = (one: Element | Range): DOMRect => one.getBoundingClientRect();
  const marks = [...list.querySelectorAll("a small")].filter((one) => /^[#+](?:8458|12345|12)/.test(one.textContent!)).map((mark) => ({ mark, ground: mark.firstElementChild!, letters: mark.querySelector("span > span")!, title: mark.closest("a")!.querySelector(".title")! }));
  let alone = 0, whole = 0, least = Infinity;
  if (marks.length !== 3) throw new Error(`${marks.length} marks`);
  // no task runs between, so that nothing is drawn anew by the page itself
  for (const [i, width] of widths.entries()) {
    list.style.width = `${width}px`;
    // every other length, and the others at the next width: WebKit takes its time
    for (let long = 8 + i % 2; long <= 30; long += 2) {
      for (const { title } of marks) title.textContent = "채팅 T3 비교 (omo) and what else is in it".slice(0, long);
      for (const { mark, ground, letters, title } of marks) {
        range.selectNodeContents(letters);
        const text = at(range), box = at(ground), row = at(mark.closest("a")!);
        least = Math.min(least, at(title).width);
        if (box.width < 19.5 && text.left >= box.right - .1) alone += 1;
        else if (text.height <= box.height + 1 && range.getClientRects().length === 1 && text.left > box.left && text.right <= box.right - 2 && box.right <= row.right) whole += 1;
        else cut.push(`${letters.textContent} at ${width} behind ${long} letters: ${text.width.toFixed(2)} x ${text.height} in ${box.width.toFixed(2)}`);
      }
    }
  }
  list.style.width = "";
  return { cut: cut.slice(0, 12), alone, whole, least };
}

export function withTrees(pc: ScriptedPc): void {
  pc.put(SHOP, { kind: "workspace", id: "refund", name: "환불 화면", panes: ["refund"], tabs: ["refund-tab"], folder: `${FOLDER}/web`, checkout: FOLDER, repo: { id: "/home/me/shop/.git", linked: true, told: true }, worktrees: "deletes" });
  pc.trees = [{ path: "/home/me/shop", branch: "main", open: "checkout" }, { path: FOLDER, branch: "feat/refund-page", open: "refund" }, { path: "/home/me/old", branch: null, detached: true }, { path: "/home/me/lost", branch: "lost", gone: true }];
}
const make = (page: Page): Locator => page.getByRole("button", { name: "Create worktree" });
const field = (page: Page, name: string): Locator => page.getByRole("textbox", { name, exact: true });

/** The page has drawn what came of all that was done until now, and its PC has heard what it asked for by then. */
export const settles = (page: Page): Promise<unknown> => page.evaluate("new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => fetch('/v1/load').then(done, done))))");
/** What moves the tabs has come. */
export const movable = async (page: Page): Promise<void> => {
  await page.locator("[data-tab]").first().hover();
  // the first one takes the key that would lead further to the left, and stays where it is
  await until(() => page.evaluate<boolean>("!document.querySelector('[data-tab] a').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }))"));
};
/** A tab goes where it is asked to. */
function places(pc: ScriptedPc): void {
  pc.onChange = (change) => {
    const shop = pc.entities.get("workspace:checkout") as Workspace;
    if (change.do === "place_tab") pc.put({ ...shop, tabs: shop.tabs!.flatMap((tab) => tab === change.tab ? [] : tab === change.before ? [change.tab, tab] : [tab]).concat(change.before === null ? [change.tab] : []) });
    return null;
  };
}

/** What was drawn stands in its place, and the others in theirs. */
const settled = (page: Page): Promise<void> => until(() => page.locator(".list").first().evaluate((list) => !list.ownerDocument.querySelector("[data-lifted], [data-drawn], [data-line]") && list.getAnimations({ subtree: true }).every((one) => one.effect?.getTiming().iterations === Infinity || one.playState === "finished")));
/** The list of a PC with two workspaces more, and what moves a row of it. */
async function toOrder({ page, pc, open }: Parameters<Ways[string]["walk"]>[0]) {
  for (const id of ["blog", "tools"]) pc.put({ kind: "workspace", id, name: id, panes: [`${id}-p`], tabs: [`${id}-tab`], folder: `/home/me/${id}` }, { ...pc.entities.get("pane:log") as Pane, id: `${id}-p`, title: id }, { kind: "tab", id: `${id}-tab`, name: null, shape: { pane: `${id}-p` }, alone: null });
  const now = (): Pc => pc.entities.get("pc") as Pc;
  pc.put({ ...now(), workspaces: [...now().workspaces, "blog", "tools"], pins: [] });
  const told = { answers: true };
  pc.onChange = (change) => { if (change.do === "order_workspaces" && told.answers) pc.put({ ...now(), workspaces: change.workspaces }); return null; };
  await open("/pane/pay");
  const line = (id: string): Locator => row(page, "workspace", `|${id}`), shows = async (wanted: string): Promise<void> => {
    await until(async () => (await page.locator(".pc").first().locator("a[data-menu^='workspace:']").evaluateAll((rows) => rows.map((row) => (row as HTMLElement).dataset["menu"]!.split("|")[1]))).join(" ") === wanted);
  };
  const orders = (): string[] => (pc.layouts as Extract<Change, { do: "order_workspaces" }>[]).map(({ workspaces }) => workspaces.join(" "));
  await shows("checkout stock refund blog tools");
  await come(page);
  await until(() => listens(line("tools")));
  /** The mouse goes with it to `part` of the height of another row, and holds it there. */
  const draw = async (from: string, onto: string, part: number): Promise<void> => {
    await settled(page);
    const box = (await line(onto).boundingBox())!;
    await page.mouse.move(...await middle(line(from)));
    await page.mouse.down();
    await page.mouse.move(box.x + 60, box.y + box.height * part, { steps: 5 });
  };
  return { now, line, shows, orders, draw, told };
}

/** A phone's list that is longer than what is seen, and a finger on it. */
async function byFinger({ page, pc, open }: Parameters<Ways[string]["walk"]>[0]) {
  const more = ["blog", "tools", "docs", "infra", "mobile", "relay", ...Array.from({ length: 12 }, (_, i) => `more-${i}`)], chromium = page.context().browser()!.browserType().name() === "chromium";
  for (const id of more) pc.put({ kind: "workspace", id, name: id, panes: [`${id}-p`], tabs: [`${id}-tab`], folder: `/home/me/${id}` }, { ...pc.entities.get("pane:log") as Pane, id: `${id}-p`, title: id }, { kind: "tab", id: `${id}-tab`, name: null, shape: { pane: `${id}-p` }, alone: null });
  const now = (): Pc => pc.entities.get("pc") as Pc, all = [...now().workspaces, ...more];
  pc.put({ ...now(), workspaces: all, pins: [] });
  pc.onChange = (change) => { if (change.do === "order_workspaces") pc.put({ ...now(), workspaces: change.workspaces }); return null; };
  await open("/");
  await come(page);
  const line = (id: string): Locator => row(page, "workspace", `|${id}`), scrolled = (): Promise<number> => line("blog").evaluate((one) => one.closest(".scrolls")!.scrollTop), sheet = page.getByRole("dialog", { name: "blog", exact: true });
  await until(() => listens(line("blog")));
  await line("blog").scrollIntoViewIfNeeded();
  /** A finger comes down on one, rests there for so long, goes on to `y` and is lifted. */
  const goes = async (id: string, ms: number, y: number, stays = 0): Promise<void> => {
    await settled(page);
    const [x, from] = await middle(line(id)), steps = Array.from({ length: 12 }, (_, i): [number, number] => [x, from + (y - from) * (i + 1) / 12]);
    if (!chromium) return fingers(page, [...Array.from({ length: Math.ceil(ms / 30) + 1 }, () => ({ 1: [x, from] as [number, number] })), ...steps.map((at) => ({ 1: at })), ...Array.from({ length: Math.ceil(stays / 30) }, () => ({ 1: [x, y] as [number, number] }))], 30);
    const own = await page.context().newCDPSession(page), tell = (type: "touchStart" | "touchMove" | "touchEnd", at?: [number, number]) => own.send("Input.dispatchTouchEvent", { type, touchPoints: at ? [{ x: at[0], y: at[1] }] : [] });
    await tell("touchStart", [x, from]);
    await Bun.sleep(ms);
    for (const at of steps) { await tell("touchMove", at); await Bun.sleep(16); }
    await Bun.sleep(stays);
    await tell("touchEnd");
  };
  return { now, all, chromium, line, scrolled, sheet, goes };
}

/** Two open pull requests that have no worktree here, and their addresses. */
function twoPulls(pc: ScriptedPc): string[] {
  const urls = [1, 2].map((number) => `https://github.com/me/shop/pull/${number}`), item = { repo: "me/shop", repo_name: "shop", host: "github", base_ref: "main", state: "open", draft: false, author: "mina", checks_state: "none", checks_label: "", review_decision: null, pane_id: null, workspace_id: null, repo_workspace_id: null };
  pc.agents = pc.agents.map((one) => one.id === "claude" ? { ...one, first: true } : one);
  pc.pulls.set("prs", { items: urls.map((url, at) => ({ ...item, url, number: at + 1, title: `Number ${at + 1}`, head_ref: `b${at + 1}` })), repos_checked: 1, cli_warning: null });
  urls.forEach((url, at) => pc.gits.set(url, { kind: "pr", host: "github", host_name: "github.com", repo: "me/shop", repo_name: "shop", clone_url: "https://github.com/me/shop.git", ssh_url: null, suggested_dir: "~/work/shop", existing: { workspace_id: "checkout", label: "checkout-api", cwd: "~/shop" }, number: at + 1, title: `Number ${at + 1}`, url, branch: `b${at + 1}`, base_branch: "main", fetch_ref: `refs/pull/${at + 1}/head`, author: "mina", checks_state: "none", cli_warning: null }));
  return urls;
}
/** Opens new work for a pull request, and is done once it is read: the form grows then, and a list that is pressed just then closes, as the button is let go of beside it. */
const beginsPull = async (page: Page, title: string): Promise<void> => {
  await page.locator("main > header").getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: "Pull requests" }).click();
  await page.getByRole("listitem").filter({ hasText: title }).getByRole("button", { name: "Start in worktree", exact: true }).click();
  await see(page.getByLabel("Repository, issue, or PR URL"));
  await see(page.getByText(new RegExp(`a worktree of ${title.replace("Number ", "b")}\\b`)));
};

/** Writes the first message over what stands there, once the one that is proposed has come: it would come between the two steps of a `fill`. */
const writesFirst = async (page: Page, text: string): Promise<void> => {
  const words = page.getByLabel("First message (optional)");
  await until(async () => await words.inputValue() !== "");
  await words.fill(text);
};

/** A pull request is cloned, and `ends` so while somebody writes for other work. */
async function clonesBeside(other: "pull" | "folder", ends: "begins" | "refused" | "lost", { page, pc, open }: Parameters<Ways[string]["walk"]>[0]): Promise<void> {
  const urls = twoPulls(pc), popup = page.getByRole("dialog", { name: /^New workspace/ }), address = page.getByLabel("Repository, issue, or PR URL"), folder = page.getByLabel("Directory", { exact: true }), words = page.getByLabel("First message (optional)"), may = page.getByRole("combobox", { name: "Permissions" }), one = pc.gits.get(urls[0]!)!;
  const there = one["existing"], leaves = async (): Promise<void> => { await page.keyboard.press("Escape"); await gone(popup); };
  pc.agents = pc.agents.map((one) => one.id === "codex" ? { ...one, first: true } : one.id === "claude" ? { ...one, permissions: ["plan"] } : one);
  const refused = ends === "refused";
  let over = (): void => {};
  pc.cloning = new Promise((done) => { over = done; });
  pc.noClone = refused ? "clone_denied" : null;
  pc.gits.set(urls[0]!, { ...one, existing: null });
  await open("/pane/pay");
  await page.evaluate("sessionStorage.clear()");
  await open("/pane/pay");
  await beginsPull(page, "Number 1");
  await see(page.getByText(/Then a worktree of b1 is made/));
  await picks(page, "Claude Code");
  await writesFirst(page, "About 1");
  await may.selectOption("plan");
  const cloned = pc.cloned.length, at = pc.layouts.length;
  await popup.getByRole("button", { name: "Clone & start", exact: true }).click();
  await until(() => pc.cloned.length > cloned);
  // its address does not outlast the page, only that something was begun
  const stored = await page.evaluate<string>("sessionStorage.getItem('ovis:next-new-work') ?? ''");
  ok(stored.includes('"goes"') && !/About 1|me\/shop/.test(stored), stored);
  await page.goBack();
  await gone(popup);
  /** Opens the other work, of a pull request or in a folder. */
  const opens = async (): Promise<void> => {
    if (other === "pull") return beginsPull(page, "Number 2");
    await page.getByRole("button", { name: /^PCs:/ }).click();
    await entry(page, "New work").click();
    await popup.getByRole("button", { name: "Folder on PC", exact: true }).click();
    await see(folder);
  };
  await opens();
  if (other === "folder") await folder.fill("/home/me/other");
  await picks(page, "Codex");
  await (other === "pull" ? writesFirst(page, "About 2") : words.fill("About 2"));
  // the repository is opened before its worktree is made
  if (ends === "lost") pc.loseNext = 2;
  const answer = page.waitForResponse(/workspace\/clone$/);
  pc.gits.set(urls[0]!, { ...one, existing: there });
  over();
  await (await answer).finished();
  if (refused) await Bun.sleep(500);
  else {
    await until(() => pc.layouts.some((asked, i) => i >= at && asked.do === "new_worktree"));
    const { branch, start } = pc.layouts.find((asked, i) => i >= at && asked.do === "new_worktree") as { branch: string; start: { first: { text: string } } };
    deepEqual([branch, start.first.text], ["b1", "About 1"]);
    await until(async () => !await page.evaluate<boolean>("/\"goes\"/.test(sessionStorage.getItem('ovis:next-new-work') ?? '')"));
  }
  // it stands there as it was, also for whoever leaves it and comes back
  for (const again of [false, true]) {
    if (again) { await leaves(); await opens(); }
    await until(async () => await words.inputValue() === "About 2");
    ok(/Codex/.test(await page.getByLabel("Agent", { exact: true }).innerText()));
    equal(await (other === "pull" ? address : folder).inputValue(), other === "pull" ? urls[1] : "/home/me/other");
  }
  await leaves();
  // whoever writes the address by hand has all of it back too, and so has whoever is done with the other work
  if (refused) {
    await opens();
    if (other === "pull") {
      await words.fill("");
      await address.fill(urls[0]!);
    } else {
      await popup.getByRole("button", { name: "Cancel", exact: true }).click();
      await gone(popup);
      await page.getByRole("button", { name: /^PCs:/ }).click();
      await entry(page, "New work").click();
    }
    await until(async () => await words.inputValue() === "About 1");
    deepEqual([await address.inputValue(), await may.inputValue()], [urls[0], "plan"]);
    ok(/Claude Code/.test(await page.getByLabel("Agent", { exact: true }).innerText()));
    await leaves();
  }
  // what was refused is where it was asked for, and what was begun is over
  await beginsPull(page, "Number 1");
  await see(words);
  if (ends === "lost") await see(page.getByText(/^No answer from the PC/));
  if (ends !== "begins") await until(async () => await words.inputValue() === "About 1");
  else ok(!(await words.inputValue()).includes("About 1"));
  await leaves();
}

/** Two pull requests are cloned at once, and end in each order: the first is refused, or nobody answers for its start, and the second is refused. */
async function clonesTwo(lost: boolean, { page, pc, open }: Parameters<Ways[string]["walk"]>[0]): Promise<void> {
  const urls = twoPulls(pc), popup = page.getByRole("dialog", { name: /^New workspace/ }), address = page.getByLabel("Repository, issue, or PR URL"), words = page.getByLabel("First message (optional)"), may = page.getByRole("combobox", { name: "Permissions" }), agent = page.getByLabel("Agent", { exact: true }), of = page.getByText(/^No answer from the PC/), there = pc.gits.get(urls[0]!)!["existing"];
  const names = ["Claude Code", "Codex"], modes = ["plan", "readOnly"], leaves = async (): Promise<void> => { await page.keyboard.press("Escape"); await gone(popup); };
  pc.agents = pc.agents.map((one) => one.id === "claude" || one.id === "codex" ? { ...one, first: true, permissions: [one.id === "claude" ? "plan" : "readOnly"] } : one);
  for (const order of [[0, 1], [1, 0]]) {
    for (const url of urls) pc.gits.set(url, { ...pc.gits.get(url)!, existing: null });
    await open("/pane/pay");
    await page.evaluate("sessionStorage.clear()");
    await open("/pane/pay");
    const overs: (() => void)[] = [];
    for (const at of [0, 1]) {
      pc.cloning = new Promise((done) => { overs[at] = done; });
      await beginsPull(page, `Number ${at + 1}`);
      await see(page.getByText(new RegExp(`Then a worktree of b${at + 1} is made`)));
      await picks(page, names[at]!);
      await writesFirst(page, `About ${at + 1}`);
      await may.selectOption(modes[at]!);
      const cloned = pc.cloned.length;
      await popup.getByRole("button", { name: "Clone & start", exact: true }).click();
      await until(() => pc.cloned.length > cloned);
      await page.goBack();
      await gone(popup);
    }
    for (const at of order) {
      const loses = lost && at === 0;
      pc.noClone = loses ? null : "clone_denied";
      if (loses) { pc.gits.set(urls[0]!, { ...pc.gits.get(urls[0]!)!, existing: there }); pc.loseNext = 2; }
      const answer = page.waitForResponse(/workspace\/clone$/);
      overs[at]!();
      await (await answer).finished();
      if (loses) await until(() => pc.loseNext === 0);
      await Bun.sleep(300);
    }
    for (const at of [0, 1, 0]) {
      await beginsPull(page, `Number ${at + 1}`);
      await until(async () => await words.inputValue() === `About ${at + 1}`);
      deepEqual([await address.inputValue(), await may.inputValue(), (await agent.innerText()).trim(), await of.count()], [urls[at], modes[at], names[at], lost && at === 0 ? 1 : 0]);
      await leaves();
    }
  }
}

/** A pull request is begun whose start nobody answers for: its answer `comes` late or was lost before. Another one is begun meanwhile. */
async function unanswered(comes: "late, and well" | "late, and lost" | "lost before", { page, pc, open }: Parameters<Ways[string]["walk"]>[0]): Promise<void> {
  const urls = twoPulls(pc), popup = page.getByRole("dialog", { name: /^New workspace/ }), address = page.getByLabel("Repository, issue, or PR URL"), of = page.getByText(/^No answer from the PC/), start = popup.getByRole("button", { name: "Start", exact: true }), words = page.getByLabel("First message (optional)");
  const answered = (): Promise<void> => until(async () => !await page.evaluate<boolean>("/\"goes\"/.test(sessionStorage.getItem('ovis:next-new-work') ?? '')"));
  const starts = async (number: number): Promise<void> => {
    const at = pc.layouts.length;
    await see(page.getByText(new RegExp(`^Makes a worktree of b${number}`)));
    await start.click();
    await until(() => pc.layouts.length > at);
  };
  const leaves = async (): Promise<void> => { await page.keyboard.press("Escape"); await gone(popup); };
  const { promise, resolve } = Promise.withResolvers<string>();
  await open("/pane/pay");
  await beginsPull(page, "Number 1");
  await picks(page, "Claude Code");
  await writesFirst(page, "About 1");
  if (comes === "lost before") pc.loseNext = 1; else pc.onChange = () => promise;
  await starts(1);
  pc.onChange = null;
  if (comes === "lost before") { await see(of); await leaves(); } else { await page.goBack(); await gone(popup); }
  // the other one is answered at once, and leaves nothing in the form
  await beginsPull(page, "Number 2");
  await writesFirst(page, "About 2");
  await starts(2);
  await gone(popup);
  if (comes === "late, and well") {
    await beginsPull(page, "Number 1");
    await see(of);
    await leaves();
    resolve("pay");
    await answered();
    await beginsPull(page, "Number 1");
    await see(address);
    equal(await of.count(), 0);
    await leaves();
    return;
  }
  if (comes === "late, and lost") { pc.loseNext = 1; resolve("pay"); }
  await answered();
  // also by somebody who writes its address there
  if (comes === "lost before") {
    await beginsPull(page, "Number 2");
    await address.fill(urls[0]!);
    await see(of);
    await leaves();
  }
  await beginsPull(page, "Number 1");
  await see(of);
  deepEqual([await address.inputValue(), await words.inputValue()], [urls[0], "About 1"]);
  await leaves();
}

/** The list that is folded away, and the mouse that brings it. */
export function peeking(page: Page) {
  const button = page.getByRole("button", { name: "Show workspace list" }), list = page.locator("[data-peek]");
  return {
    button, list,
    onButton: async (): Promise<void> => page.mouse.move(...await middle(button), { steps: 3 }),
    away: (): Promise<void> => page.mouse.move(900, 400, { steps: 3 }),
    /** Longer than it takes to come or to go. */
    stays: async (is: number): Promise<void> => { await Bun.sleep(600); equal(await list.count(), is); },
    /** It is fetched only for who has chosen it, and hears the mouse once it stands beside the strip. */
    ready: async (): Promise<void> => { await page.locator("nav:has([data-unfolds]) + span[hidden]").waitFor({ state: "attached" }); await settles(page); },
  };
}

export const MENU_WAYS: Ways = {
  "a right click on a workspace has what can be done with it, and a group closes with its worktrees first": { ...PC, async walk({ page, pc, open }) {
    await open("/pane/pay");
    const box = page.locator(".composer textarea"), checkout = row(page, "workspace", "|checkout");
    await come(page);
    await box.focus();
    deepEqual(await menuOf(page, checkout), ["Rename workspace", "Close group"]);
    // desktop workspace menus start directly at actions and highlight the row instead of repeating its name and path
    equal(await menu(page).getByText("checkout-api").count(), 0);
    equal(await menu(page).getByText(/\/home\/me\/shop/).count(), 0);
    await see(checkout.and(page.locator("[data-asked]")));
    // the button that asked for it is let go of over it, and presses nothing there
    await entry(page, "Close group").hover();
    await page.mouse.up({ button: "right" });
    await page.keyboard.press("Escape");
    await gone(menu(page));
    equal(await page.locator("[data-asked]").count(), 0);
    ok(await box.evaluate((box) => box === document.activeElement));
    // a click elsewhere closes it, and is for nothing that stands there; a right click asks there
    await menuOf(page, checkout);
    await page.mouse.click(...await middle(row(page, "agent", "|export")));
    await gone(menu(page));
    ok(page.url().endsWith("/pane/pay"));
    await until(() => box.evaluate((box) => box === document.activeElement));
    await menuOf(page, checkout);
    await page.mouse.click(...await middle(row(page, "agent", "|export")), { button: "right" });
    await see(entry(page, "Rename tab"));
    equal(await page.locator("[data-asked]").count(), 0);
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Worktrees of checkout-api" }).click();
    await gone(row(page, "workspace", "|refund"));
    await page.getByRole("button", { name: "Worktrees of checkout-api" }).click();
    deepEqual(await menuOf(page, row(page, "workspace", "|refund")), ["Rename workspace", "Close workspace"]);
    await see(row(page, "workspace", "|refund").and(page.locator("[data-asked]")));
    await page.keyboard.press("Escape");
    equal(pc.layouts.length, 0);
    await menuOf(page, checkout);
    await entry(page, "Close group").click();
    await see(asks(page).getByText(/2 worktrees close with it.*All 6 terminals/));
    await asks(page).getByRole("button", { name: "Close" }).click();
    await until(() => pc.layouts.length === 3);
    // each says what it is closed with: its PC looks whether it still belongs there
    deepEqual(pc.layouts, ["stock", "refund", "checkout"].map((workspace) => ({ do: "close_workspace", workspace, repo: "/home/me/shop/.git", run: "first" })));
    // nobody stays at a pane that is gone
    await until(() => new URL(page.url()).pathname === "/");
  } },

  "on herdr-core a workspace is closed alone and its worktrees stay, or all of them as a group": { ...PC, async walk({ page, pc, open }) {
    await open("/pane/count");
    await come(page);
    const checkout = row(page, "workspace", "|checkout");
    // herdr closes it alone only where another one stands in the same folder of the repository
    const { repo } = pc.entities.get("workspace:checkout") as Workspace, has = async (): Promise<boolean> => { const has = (await menuOf(page, checkout)).includes("Close workspace"); await page.keyboard.press("Escape"); await gone(menu(page)); return has; };
    equal(await has(), false);
    const own = pc.entities.get("pc") as Pc;
    pc.put({ kind: "workspace", id: "again", name: "again", panes: ["again"], tabs: ["again-tab"], repo: { ...repo!, linked: false } }, { kind: "tab", id: "again-tab", name: null, shape: { pane: "again" }, alone: null },
      { kind: "pane", id: "again", agent: null, status: "idle", title: "sh", folder: "/home/me/shop" }, { ...own, workspaces: [...own.workspaces, "again"] });
    await until(has);
    pc.put(own);
    pc.gone("workspace:again");
    await until(async () => !await has());
    // and where only git knows that the others are its worktrees
    const trees = ["stock", "refund"].map((id) => pc.entities.get(`workspace:${id}`) as Workspace);
    pc.put(...trees.map((tree) => ({ ...tree, repo: { id: tree.repo!.id, linked: true } })));
    await until(has);
    pc.put(...trees);
    await until(async () => !await has());
    pc.put({ ...pc.entities.get("pc") as Pc, runtime: "herdr-core" });
    await until(async () => { const has = (await menuOf(page, checkout)).join(); await page.keyboard.press("Escape"); await gone(menu(page)); return has === "Rename workspace,Close workspace,Close group"; });
    await closesAlone(page, pc, async (name) => { await menuOf(page, checkout); await entry(page, name).click(); });
    equal(new URL(page.url()).pathname.startsWith("/pane/count"), true);
  } },

  "on a phone too a workspace is closed alone on herdr-core, from the list, and its worktrees stay": { async walk({ page, pc, open }) {
    pc.put({ ...pc.entities.get("pc") as Pc, runtime: "herdr-core" });
    await openList(page, open);
    await closesAlone(page, pc, async (name) => { await tap(page.locator(".list").getByRole("button", { name: "Actions for checkout-api" }).first()); await tap(page.getByRole("dialog", { name: "checkout-api" }).getByRole("button", { name, exact: true })); });
  } },

  "a worktree is made and opened from the menu of its workspace, and what was written waits for whoever looks something up": { ...PC, async walk({ page, pc, open }) {
    withTrees(pc);
    await open("/pane/pay");
    const checkout = row(page, "workspace", "|checkout");
    deepEqual(await menuOf(page, checkout), ["New worktree", "Open worktree…", "Rename workspace", "Close group"]);
    equal(await menu(page).getByRole("separator").count(), 2);
    await entry(page, "New worktree").click();
    await see(page.getByRole("heading", { name: "New worktree · checkout-api" }));
    ok(/^worktree\/[a-z]+-[a-z]+-[0-9a-f]{4}$/.test(await field(page, "Branch").inputValue()));
    // the proposed name is typed over
    await has(field(page, "Branch"));
    await page.keyboard.type("fix/pay twice");
    equal(await field(page, "Name").inputValue(), "fix-pay twice");
    pc.refuses = "fatal: 'fix/pay twice' is not a valid branch name";
    pc.because = "bad_branch";
    await make(page).click();
    await see(page.getByText("Git can't use this branch name."));
    pc.refuses = null;
    await field(page, "Branch").fill("fix/pay");
    await field(page, "Start from").fill("v1.2");
    await picks(page, "Claude Code");
    await make(page).click();
    await until(() => /\/pane\/new\d+/.test(page.url()));
    deepEqual(pc.layouts.at(-1), { do: "new_worktree", workspace: "checkout", branch: "fix/pay", base: "v1.2", name: "fix-pay", start: { agent: "claude" } });
    // what was written waits for whoever looks something up in between
    await menuOf(page, checkout);
    await entry(page, "New worktree").click();
    await field(page, "Branch").fill("fix/later");
    await page.keyboard.press("Escape");
    await gone(make(page));
    await row(page, "agent", "|export").click();
    await until(() => page.url().includes("/pane/export"));
    await menuOf(page, checkout);
    await entry(page, "New worktree").click();
    await see(make(page));
    equal(await field(page, "Branch").inputValue(), "fix/later");
    // where that is not to be had for a while, the form stays what it is and begins nothing else
    pc.put({ ...SHOP, worktrees: undefined });
    await see(page.getByText("Worktrees cannot be made or opened here just now."));
    ok(await make(page).isDisabled());
    pc.put(SHOP);
    await until(() => make(page).isEnabled());
    await out(page);
    await menuOf(page, checkout);
    await entry(page, "New worktree").click();
    await see(make(page));
    await out(page);
    await menuOf(page, checkout);
    await entry(page, "Open worktree…").click();
    await gone(make(page));
    ok(await page.getByRole("button", { name: /^lost/ }).isDisabled());
    equal(await page.getByRole("button", { name: /^main/ }).count(), 0);
    await page.getByRole("button", { name: /^Detached HEAD/ }).click();
    await until(() => pc.layouts.length === 3);
    deepEqual(pc.layouts[2], { do: "open_worktree", workspace: "checkout", path: "/home/me/old" });
  } },

  "a worktree form that is opened again has its branch as it was left, there to be typed over, before its PC has told of its agents": { ...PC, async walk({ page, pc, open }) {
    withTrees(pc);
    pc.agents = pc.agents.map((one) => one.id === "claude" ? { ...one, first: true } : one);
    // nobody chooses the agent here: it is the one of the last work
    await page.addInitScript(() => localStorage.setItem("ovis:new-session-agent", "claude"));
    await open("/pane/pay");
    const checkout = row(page, "workspace", "|checkout"), branch = field(page, "Branch"), first = field(page, "First message (optional)");
    const begins = async (): Promise<void> => { await menuOf(page, checkout); await entry(page, "New worktree").click(); await see(make(page)); };
    await begins();
    await first.fill("Fix the login error");
    const left = await branch.inputValue();
    ok(left.startsWith("worktree/fix-login-error-"), left);
    await page.keyboard.press("Escape");
    await gone(make(page));
    const told = Promise.withResolvers<void>();
    pc.agentsWait = told.promise;
    await begins();
    const early = await branch.inputValue();
    told.resolve();
    await until(() => make(page).isEnabled());
    const late = await branch.inputValue();
    await page.keyboard.type("mine");
    deepEqual([early, late, await branch.inputValue()], [left, left, "mine"]);
    // what was thrown away or made is not proposed again
    await page.getByRole("button", { name: "Cancel" }).click();
    await gone(make(page));
    await begins();
    await until(() => make(page).isEnabled());
    const next = await branch.inputValue();
    ok(next.slice(-4) !== left.slice(-4), `${next} after ${left}`);
    await first.fill("Fix the payment");
    await page.keyboard.press("Escape");
    await gone(make(page));
    await begins();
    await until(() => make(page).isEnabled());
    equal(await branch.inputValue(), `worktree/fix-payment-${next.slice(-4)}`);
    await make(page).click();
    await until(() => /\/pane\/new\d+/.test(page.url()));
    await begins();
    await until(() => make(page).isEnabled());
    deepEqual([await first.inputValue(), (await branch.inputValue()).slice(-4) === next.slice(-4)], ["", false]);
  } },

  "a worktree is called by its first message, but for what somebody wrote": { ...PC, async walk({ page, pc, open }) {
    withTrees(pc);
    pc.agents = pc.agents.map((one) => one.id === "claude" ? { ...one, first: true } : one);
    await open("/pane/pay");
    const checkout = row(page, "workspace", "|checkout"), branch = field(page, "Branch"), name = field(page, "Name"), first = field(page, "First message (optional)");
    await menuOf(page, checkout);
    await entry(page, "New worktree").click();
    await picks(page, "Claude Code");
    const proposed = await branch.inputValue(), end = proposed.slice(-4);
    await first.fill("Please fix the login error");
    equal(await branch.inputValue(), `worktree/fix-login-error-${end}`);
    equal(await name.inputValue(), "Please fix the login error");
    await first.fill("로그인 오류 고쳐줘");
    deepEqual([await branch.inputValue(), await name.inputValue()], [`worktree/로그인-오류-고쳐줘-${end}`, "로그인 오류 고쳐줘"]);
    await first.fill("");
    deepEqual([await branch.inputValue(), await name.inputValue()], [proposed, proposed.replace("/", "-")]);
    // a name of one's own stays, and the branch still follows; both wait for whoever looks something up
    await name.fill("Mine");
    await first.fill("Fix the login error");
    await page.keyboard.press("Escape");
    await gone(make(page));
    // until the PC has told which of its agents hear a first message the branch has only its proposal, and nothing is made of that, not with Enter either
    const told = Promise.withResolvers<void>(), before = pc.layouts.length;
    pc.agentsWait = told.promise;
    await menuOf(page, checkout);
    await entry(page, "New worktree").click();
    await see(make(page));
    ok(await make(page).isDisabled());
    for (const one of [branch, name]) await one.press("Enter");
    await Bun.sleep(300);
    deepEqual([pc.layouts.length, await make(page).isVisible()], [before, true]);
    told.resolve();
    await until(() => make(page).isEnabled());
    deepEqual([await branch.inputValue(), await name.inputValue()], [`worktree/fix-login-error-${end}`, "Mine"]);
    await make(page).click();
    await until(() => /\/pane\/new\d+/.test(page.url()));
    const { start, ...made } = pc.layouts.at(-1) as unknown as { start: { agent: string; first: { text: string } } };
    deepEqual([made, start.agent, start.first.text], [{ do: "new_worktree", workspace: "checkout", branch: `worktree/fix-login-error-${end}`, name: "Mine" }, "claude", "Fix the login error"]);
    // the next one begins with a proposal of its own, and a branch of one's own stays
    await menuOf(page, checkout);
    await entry(page, "New worktree").click();
    ok(/^worktree\/[a-z]+-[a-z]+-[0-9a-f]{4}$/.test(await branch.inputValue()));
    await branch.fill("fix/mine");
    await first.fill("Fix the payment");
    deepEqual([await branch.inputValue(), await name.inputValue()], ["fix/mine", "fix-mine"]);
  } },

  "what is typed as a worktree is opened that has an agent in it already goes to no agent": { ...PC, async walk({ page, pc, open }) {
    withTrees(pc);
    pc.gone("question:q1");
    pc.terminal("export").print("> ");
    await open("/pane/pay");
    await menuOf(page, row(page, "workspace", "|checkout"));
    await entry(page, "Open worktree…").click();
    const tree = page.getByRole("button", { name: /^Detached HEAD/ }), goes = Promise.withResolvers<void>();
    await see(tree);
    // the PC names the pane that stands there, as it makes no other
    const fetch = pc.fetch.bind(pc);
    let asked = 0;
    pc.fetch = async (request, path, query, behind) => { if (path !== "/v1/layout") return fetch(request, path, query, behind); asked++; await goes.promise; return Response.json({ pane: "export" }); };
    await tree.click();
    await until(() => asked === 1);
    await page.keyboard.type("y", { delay: 20 });
    const taken = await page.locator("body > textarea.opacity-0").count();
    goes.resolve();
    await until(() => page.url().includes("/pane/export"));
    await Bun.sleep(700);
    deepEqual([taken, pc.terminal("export").typed, pc.terminal("pay").typed, pc.typed], [0, "", "", []]);
  } },

  "whoever chose a worktree in a menu is not asked once more what it is to be, and whoever comes for a new tab still is": { ...PC, async walk({ page, pc, open }) {
    withTrees(pc);
    await open("/pane/pay");
    const checkout = row(page, "workspace", "|checkout"), form = page.getByRole("dialog"), choices = form.getByRole("group", { name: "Worktree" });
    for (const [name, title] of [["New worktree", "New worktree · checkout-api"], ["Open worktree…", "Open worktree · checkout-api"]] as const) {
      await menuOf(page, checkout);
      await entry(page, name).click();
      await see(form.getByRole("heading", { name: title }));
      equal(await choices.count(), 0);
      equal(await form.getByRole("button", { name: "New tab", exact: true }).count(), 0);
      await out(page);
      equal(new URL(page.url()).pathname, "/pane/pay");
    }
    // by a new tab all three are there, also once one of the others was chosen
    await menuOf(page, row(page, "tab", "pay-tab"));
    await entry(page, "New tab with agent…").click();
    for (const name of ["New worktree", "Open worktree…", "New tab"]) {
      await choices.getByRole("button", { name, exact: true }).click();
      await until(async () => await choices.getByRole("button", { name, exact: true }).getAttribute("aria-pressed") === "true");
      deepEqual(await choices.getByRole("button").allInnerTexts(), ["New tab", "New worktree", "Open worktree…"]);
    }
    await out(page);
    // an address that somebody kept opens as before
    await open("/new/checkout/worktree");
    await see(make(page));
    equal(await choices.count(), 0);
  } },

  "new work becomes a worktree of the folder that is typed, and nothing begins but what was meant": { ...PC, async walk({ page, pc, open }) {
    withTrees(pc);
    // a folder whose name goes on after that of an open one is typed to its end
    await open("/new");
    const at = page.getByRole("textbox", { name: "Directory" });
    await at.fill("/home/me/shop");
    await page.getByRole("button", { name: "New worktree" }).click();
    await has(field(page, "Branch"));
    // a shell that goes elsewhere takes nobody's form away
    pc.put({ ...SHOP, folder: "/home/me/shop/web" });
    await Bun.sleep(300);
    ok(await make(page).isEnabled());
    pc.put(SHOP);
    await at.fill("");
    await at.pressSequentially("/home/me/shop-site");
    equal(await at.inputValue(), "/home/me/shop-site");
    // who was chosen for the one is chosen for the other
    await open("/new/checkout");
    await picks(page, "Codex");
    await page.getByRole("button", { name: "New worktree" }).click();
    await see(make(page));
    await until(async () => await page.getByRole("combobox", { name: "Agent", exact: true }).textContent() === "Codex");
    // and what nobody answered for in the one is not begun from the other
    pc.loseNext = 1;
    pc.onChange = () => null;
    await make(page).click();
    await see(page.getByRole("button", { name: "Start all the same" }));
    pc.onChange = null;
    await out(page);
    await menuOf(page, row(page, "tab", "pay-tab"));
    await entry(page, "New tab with agent…").click();
    await see(page.getByRole("button", { name: "Start", exact: true }));
  } },

  "the checkout of a worktree is deleted with its changes only when somebody says so twice": { ...PC, async walk({ page, pc, open }) {
    withTrees(pc);
    await open("/pane/refund");
    pc.dirty.add("refund");
    deepEqual(await menuOf(page, row(page, "workspace", "|refund")), ["Rename workspace", "Close workspace", "Delete worktree checkout…"]);
    await entry(page, "Delete worktree checkout…").click();
    await see(asks(page).getByText(`The folder at ${FOLDER} is deleted`));
    await see(asks(page).getByText(/The agent in it ends\./));
    await asks(page).getByRole("button", { name: "Delete", exact: true }).dblclick();
    await see(asks(page).getByRole("alert"));
    equal(pc.layouts.length, 1);
    await asks(page).getByRole("button", { name: "Delete anyway" }).click();
    await until(() => new URL(page.url()).pathname !== "/pane/refund");
    deepEqual(pc.layouts, [{ do: "delete_worktree", workspace: "refund", folder: FOLDER }, { do: "delete_worktree", workspace: "refund", folder: FOLDER, force: true }]);
  } },

  "an earlier conversation of a workspace is gone on with from the menu of a tab, and new work on another PC is one right click away": { ...PC, async walk({ page, open }) {
    await open("/pane/pay");
    await menuOf(page, row(page, "tab", "pay-tab"));
    await entry(page, "New tab with agent…").click();
    await see(page.getByRole("heading", { name: "New tab · checkout-api" }));
    await page.getByRole("button", { name: "Go on with an earlier conversation" }).click();
    await see(page.getByRole("button", { name: /환불 메일 문구/ }));
    await out(page);
    deepEqual(await menuOf(page, row(page, "pc", "/pc/mini|")), ["New workspace", "Rename…", "Disconnect", "Move up", "Move down", "Hide on this device", "Remove PC…"]);
    // under its name it says whether it runs, how it is reached and with what
    for (const says of ["On · by its address", "Runtime: herdr-core"]) await see(menu(page).getByText(says, { exact: true }));
    await entry(page, "New workspace").click();
    await until(() => new URL(page.url()).pathname === "/pc/mini/new");
  } },

  "a file that the PC does not take is named beside its message, with the reason, and both go once, with another press (#4612)": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const fetch = pc.fetch.bind(pc), box = page.locator(".composer textarea"), mine = page.locator(".mine", { hasText: "read this" });
    let refuses = true, code = "no_room";
    pc.fetch = async (request, path, query, behind) => refuses && path.endsWith("/pieces") ? Response.json({ error: { code, message: "The folder is on a disk that sleeps" } }, { status: 500 }) : fetch(request, path, query, behind);
    await open("/pane/pay/chat");
    await see(box);
    await page.locator("input[type=file]").setInputFiles({ name: "report.pdf", mimeType: "application/pdf", buffer: Buffer.alloc(100) });
    await box.fill("read this");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await see(mine.getByText("Not sent: the PC's disk is full. Make room there, then send this again."));
    await see(mine.getByText("report.pdf"));
    // one for which there are no words here is told in the PC's own
    code = "of a later one";
    await mine.getByRole("button", { name: "Try again" }).click();
    await see(mine.getByText("Not sent: the PC did not take an attached file (The folder is on a disk that sleeps)."));
    deepEqual(pc.typed, []);
    refuses = false;
    await mine.getByRole("button", { name: "Try again" }).click();
    await until(() => pc.typed.length > 0);
    await gone(mine.getByText("Not sent"));
    deepEqual([pc.typed, pc.uploads], [["pay gets read this /shop/.ovis/report.pdf"], [{ name: "report.pdf", size: 100 }]]);
  } },

  "a message whose receipt is lost as the connection breaks is typed once, and stands once in the chat as that is back": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const box = page.locator(".composer textarea"), mine = page.locator(".mine", { hasText: "Only once" });
    await open("/pane/pay/chat");
    await see(box);
    pc.loseNext = 1;
    pc.delayMs = 600;
    await box.fill("Only once");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await until(() => pc.typed.length === 1);
    // it is typed there, and nobody here hears of that
    pc.off = true;
    pc.cut();
    await page.waitForTimeout(1_000);
    pc.delayMs = 0;
    pc.off = false;
    // the page asks after it by the same request
    await until(() => [...pc.asked.values()].some((times) => times > 1));
    await gone(mine.getByText(/Sending|No connection|Not sent/));
    await page.waitForTimeout(1_000);
    deepEqual(pc.typed, ["pay gets Only once"]);
    equal(await mine.count(), 1);
    equal(await box.inputValue(), "");
  } },

  "a device that only watches sees which agent is muted, and has no menu to change that": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("export", { quiet: true });
    pc.watch = true;
    const asked: string[] = [], on = page.locator(".agents").getByRole("link", { name: /내보내기 버튼/ }).first();
    page.on("request", (one) => { if (one.url().endsWith("/v1/mute")) asked.push(one.url()); });
    await open("/pane/pay");
    await see(on);
    await see(page.locator(".agents").getByRole("img", { name: "Alerts muted" }));
    await come(page);
    await on.click({ button: "right" });
    await page.waitForTimeout(500);
    equal(await menu(page).count(), 0);
    deepEqual(asked, []);
  } },

  "an agent is muted from its row, one of another PC too, and heard again": { ...PC, async walk({ page, pcs, open }) {
    await open("/pane/pay");
    for (const [address, pane, pc] of [["", "export", ""], ["/pc/mini", "flag", "mini"]] as const) for (const [does, undoes] of [["Mute alerts", "Unmute alerts"], ["Unmute alerts", "Mute alerts"]] as const) {
      const agent = row(page, "agent", `${address}|${pane}`);
      await menuOf(page, agent);
      await entry(page, does).click();
      await until(() => ((pcs.get(pc)!.entities.get(`pane:${pane}`) as Pane).quiet ?? false) === (does === "Mute alerts"));
      await until(async () => { const said = await menuOf(page, agent); await page.keyboard.press("Escape"); return said[0] === undoes; });
    }
  } },

  "the tab of an agent in the list is renamed and closed from there": { ...PC, async walk({ page, pc, open }) {
    pc.onChange = () => null;
    await open("/pane/pay/terminal");
    await come(page);
    await page.locator("section.terminal .pane-canvas").first().click();
    const agent = row(page, "agent", "|export");
    deepEqual(await menuOf(page, agent), ["Mute alerts", "Open beside", "Move to workspace…", "New tab with agent…", "Rename tab", "Close tab"]);
    // where it is, its name left out as that stands above
    await see(menu(page).getByText("쓰래드리퍼 · checkout-api · Tab 2", { exact: true }));
    await entry(page, "Rename tab").click();
    const name = page.getByRole("dialog").getByRole("textbox", { name: "Tab name" });
    equal(await name.inputValue(), "내보내기 버튼");
    // what is typed goes there at once, in place of the old one
    await page.keyboard.type("Export");
    await page.keyboard.press("Enter");
    await until(() => pc.layouts.length === 1);
    await menuOf(page, agent);
    await entry(page, "Close tab").click();
    await asks(page).getByRole("button", { name: "Close" }).click();
    await until(() => pc.layouts.length === 2);
    deepEqual(pc.layouts, [{ do: "name_tab", tab: "export-tab", name: "Export" }, { do: "close_tab", tab: "export-tab" }]);
    ok(page.url().endsWith("/pane/pay/terminal"));
    equal(pc.terminal("pay").typed, "");
  } },

  "a workspace is renamed, a tab goes one place on, a pane loses the name it was given, and the middle button closes a tab": { ...PC, async walk({ page, pc, open }) {
    pc.onChange = () => null;
    pc.change("retry", { agent: null, title: "Logs", named: true });
    await open("/pane/pay/terminal");
    await menuOf(page, row(page, "workspace", "|checkout"));
    await entry(page, "Rename workspace").click();
    // its name is written where it stands
    const written = page.locator(".list").getByRole("textbox", { name: "Workspace name" });
    await until(() => written.evaluate((field) => field === document.activeElement));
    equal(await written.inputValue(), "checkout-api");
    await written.press("Escape");
    await gone(written);
    await menuOf(page, row(page, "workspace", "|checkout"));
    await entry(page, "Rename workspace").click();
    await written.fill("till");
    await page.keyboard.press("Enter");
    await menuOf(page, row(page, "tab", "pay-tab"));
    await entry(page, "Move tab right").click();
    // the next goes on from there, though this PC has not told of it
    await menuOf(page, row(page, "tab", "retry-tab"));
    await entry(page, "Move tab left").click();
    // a tab that stands beside the one that started it has no place of its own
    pc.put({ kind: "tab", id: "export-tab", name: null, shape: { pane: "export" }, alone: null, fixed: true });
    await until(async () => { const said = await menuOf(page, row(page, "tab", "export-tab")); await page.keyboard.press("Escape"); return !said.includes("Move tab left"); });
    await menuOf(page, row(page, "tab", "pay-tab"));
    await entry(page, "Move tab right").click();
    ok(!(await menuOf(page, row(page, "pane", "pay"))).includes("Clear pane name"));
    await page.keyboard.press("Escape");
    await row(page, "tab", "retry-tab").click();
    await menuOf(page, row(page, "pane", "retry"));
    await entry(page, "Clear pane name").click();
    await until(() => pc.layouts.length === 5);
    // in the field of its name that button pastes
    await row(page, "tab", "retry-tab").getByRole("link").dblclick();
    await row(page, "tab", "retry-tab").getByRole("textbox").click({ button: "middle" });
    await page.keyboard.press("Escape");
    await row(page, "tab", "retry-tab").getByRole("link").click({ button: "middle", clickCount: 2 });
    await until(() => pc.layouts.length === 6);
    deepEqual(pc.layouts, [
      { do: "name_workspace", workspace: "checkout", name: "till" }, { do: "place_tab", tab: "pay-tab", before: "retry-tab" }, { do: "place_tab", tab: "retry-tab", before: "pay-tab" }, { do: "place_tab", tab: "pay-tab", before: null },
      { do: "name", pane: "retry", name: "" }, { do: "close_tab", tab: "retry-tab" },
    ]);
    equal(page.context().pages().length, 1);
  } },

  "tabs that have no room are counted as a narrow window becomes a wide one": { ...PC, size: { width: 600, height: 800 }, async walk({ page, pc, open }) {
    const more = Array.from({ length: 9 }, (_, n) => `more${n}`), ids = ["pay", "export", "retry", ...more];
    pc.put(...more.flatMap((id, n) => [{ kind: "pane" as const, id, agent: null, status: "unknown" as const, title: `Logs ${n}`, folder: "/home/me/shop" }, { kind: "tab" as const, id: `${id}-tab`, name: `Logs ${n}`, shape: { pane: id }, alone: null }]),
      { ...SHOP, panes: ids, tabs: ids.map((id) => `${id}-tab`) });
    await open("/pane/pay/terminal");
    const strip = page.getByRole("navigation", { name: "checkout-api" }), rest = strip.getByRole("button", { name: /more tabs$/ });
    await see(row(page, "tab", "pay-tab"));
    equal(await rest.count(), 0);
    await page.setViewportSize({ width: 1200, height: 800 });
    await see(rest);
    await until(async () => await rest.innerText() === String(await strip.evaluate((strip) => {
      const box = strip.firstElementChild!.getBoundingClientRect();
      return [...strip.querySelectorAll("[data-tab]")].filter((tab) => { const { left, right } = tab.getBoundingClientRect(); return left < box.left - 2 || right > box.right + 2; }).length;
    })));
  } },

  "more tabs than there is room for: each is in reach of a mouse, and + stays": { ...PC, async walk({ page, pc, open }) {
    const more = Array.from({ length: 9 }, (_, n) => `more${n}`), ids = ["pay", "export", "retry", ...more];
    pc.put(...more.flatMap((id, n) => [{ kind: "pane" as const, id, agent: null, status: "unknown" as const, title: `Logs ${n}`, folder: "/home/me/shop" }, { kind: "tab" as const, id: `${id}-tab`, name: `Logs ${n}`, shape: { pane: id }, alone: null }]),
      { ...SHOP, panes: ids, tabs: ids.map((id) => `${id}-tab`) });
    await open("/pane/pay/terminal");
    const strip = page.getByRole("navigation", { name: "checkout-api" }), rest = strip.getByRole("button", { name: /more tabs$/ });
    /** The tabs that stand in the row with the whole of their width, as the row itself counts them: it may be scrolled to 2 px of one. */
    const whole = (): Promise<string[]> => strip.evaluate((strip) => {
      const box = strip.firstElementChild!.getBoundingClientRect();
      return [...strip.querySelectorAll<HTMLElement>("[data-tab]")].filter((tab) => { const { left, right } = tab.getBoundingClientRect(); return left >= box.left - 2 && right <= box.right + 2; }).map((tab) => tab.dataset["tab"]!);
    });
    const counted = (): Promise<boolean> => whole().then(async (tabs) => tabs.length > 0 && await rest.innerText() === String(ids.length - tabs.length));
    const inWindow = async (on: Locator): Promise<boolean> => { const { x, width } = (await on.boundingBox())!; return x > 0 && x + width < 1200; };
    await see(rest);
    await until(counted);
    ok(await inWindow(strip.getByRole("button", { name: "New tab" })));
    ok(!(await whole()).includes("more8-tab"));
    // the row gets its buttons anew as their menus come, and WebKit moves it by the room of those
    await until(async () => await rest.getAttribute("aria-haspopup") !== null);
    await row(page, "tab", "pay-tab").hover();
    await page.mouse.wheel(0, 3000);
    await until(async () => (await whole()).includes("more8-tab") && await counted());
    ok(await inWindow(strip.getByRole("button", { name: "New tab" })));
    // the first ones are in the menu now, and one that is chosen there comes into sight
    await rest.click();
    await entry(page, "결제 중복 막기").click();
    await until(async () => (await whole()).includes("pay-tab"));
    await rest.click();
    await entry(page, "Logs 7").click();
    await page.waitForURL("**/pane/more7/terminal");
    await until(async () => (await whole()).includes("more7-tab"));
    // the open one stays in sight in a smaller window, and one that goes on by the keys does too
    await page.setViewportSize({ width: 1000, height: 800 });
    await until(async () => (await whole()).includes("more7-tab") && await counted());
    places(pc);
    await movable(page);
    await row(page, "tab", "pay-tab").getByRole("link").focus();
    await page.keyboard.press("ArrowRight");
    await until(async () => (await whole()).includes("export-tab"));
    for (const n of [1, 2, 3, 4]) {
      await page.keyboard.press("Alt+Shift+ArrowRight");
      await until(async () => pc.layouts.length === n && (await whole()).includes("export-tab"));
    }
    // the row stays where a mouse is at work, though the focus is on a tab that is out of sight there
    await page.setViewportSize({ width: 1200, height: 800 });
    await page.mouse.wheel(0, 3000);
    await row(page, "tab", "more8-tab").hover();
    await page.mouse.wheel(0, 3000);
    await until(async () => (await whole()).includes("more8-tab") && !(await whole()).includes("export-tab"));
    // what stands beside it takes a little of its room, such as a number of two figures: the last tab is not cut
    await strip.evaluate((strip) => { strip.querySelector<HTMLElement>("[data-rest]")!.style.paddingLeft = "8px"; });
    await until(async () => (await whole()).includes("more8-tab"));
    await strip.evaluate((strip) => { strip.querySelector<HTMLElement>("[data-rest]")!.style.paddingLeft = ""; });
    const before = (await row(page, "tab", "more7-tab").boundingBox())!;
    await page.mouse.move(...await middle(row(page, "tab", "more8-tab")));
    await page.mouse.down();
    await page.mouse.move(before.x + 20, before.y + 10, { steps: 5 });
    await page.mouse.up();
    await until(async () => (await strip.locator("[data-tab]").last().getAttribute("data-tab")) === "more7-tab");
    await Bun.sleep(100);
    ok(!(await whole()).includes("export-tab"));
    // with room for all there is no such button
    pc.put(SHOP);
    await page.setViewportSize({ width: 1500, height: 800 });
    await gone(rest);
  } },

  "a tab goes one place further with each press of the keys, also while a PC is slow to answer": { ...PC, async walk({ page, pc, open }) {
    const more = ["one", "two"], ids = ["pay", "export", "retry", ...more];
    pc.put(...more.flatMap((id) => [{ kind: "pane" as const, id, agent: null, status: "unknown" as const, title: id, folder: "/home/me/shop" }, { kind: "tab" as const, id: `${id}-tab`, name: id, shape: { pane: id }, alone: null }]),
      { ...SHOP, panes: ids, tabs: ids.map((id) => `${id}-tab`) });
    places(pc);
    const hold = () => pc.hold(/^\/v1\/layout$/);
    await open("/pane/pay/terminal");
    const order = (): Promise<string> => page.locator("[data-tab]").evaluateAll((tabs) => tabs.map((tab) => (tab as HTMLElement).dataset["tab"]!.replace("-tab", "")).join(" "));
    await movable(page);
    await row(page, "tab", "pay-tab").getByRole("link").focus();
    let answers = hold();
    for (let n = 0; n < 3; n++) await page.keyboard.press("Alt+Shift+ArrowRight");
    // it stands there at once, and the PC hears of each, one after the other
    await until(async () => await order() === "export retry one pay two");
    equal(pc.layouts.length, 0);
    answers();
    await until(() => pc.layouts.length === 3);
    await Bun.sleep(1_500);
    equal(await order(), "export retry one pay two");
    deepEqual((pc.entities.get("workspace:checkout") as Workspace).tabs, ["export", "retry", "one", "pay", "two"].map((id) => `${id}-tab`));
    // its menu counts them as they stand there, and a tab that comes meanwhile changes nothing
    answers = hold();
    await row(page, "tab", "two-tab").getByRole("link").focus();
    for (let n = 0; n < 2; n++) await page.keyboard.press("Alt+Shift+ArrowLeft");
    await until(async () => await order() === "export retry two one pay");
    pc.put({ kind: "pane", id: "new", agent: null, status: "unknown", title: "new", folder: "/home/me/shop" }, { kind: "tab", id: "new-tab", name: "new", shape: { pane: "new" }, alone: null },
      { ...pc.entities.get("workspace:checkout") as Workspace, panes: [...ids, "new"], tabs: ["export", "retry", "one", "pay", "new", "two"].map((id) => `${id}-tab`) });
    await until(async () => await order() === "export retry two one pay new");
    await menuOf(page, row(page, "tab", "pay-tab"));
    await entry(page, "Close tabs to the right").click();
    await see(asks(page).getByText("Close 1 tab?"));
    await asks(page).getByRole("button", { name: "Cancel" }).click();
    equal(pc.layouts.length, 3);
    answers();
    await until(() => pc.layouts.length === 5);
    // where it is not known to be done, those behind it are not asked for, it is said, and they stand as the PC has them
    pc.loseNext = 1;
    pc.onChange = () => null;
    answers = hold();
    await row(page, "tab", "pay-tab").getByRole("link").focus();
    for (let n = 0; n < 2; n++) await page.keyboard.press("Alt+Shift+ArrowLeft");
    await until(async () => await order() === "export retry pay two one new");
    answers();
    await see(page.getByRole("alert"));
    await until(async () => await order() === "export retry two one pay new");
    equal(pc.layouts.length, 6);
  } },

  "a tab is drawn to another place with a mouse, or goes there by the keys": { ...PC, async walk({ page, pc, open }) {
    places(pc);
    await open("/pane/pay/terminal");
    const tab = (id: string): Locator => page.locator(`[data-tab="${id}-tab"]`), order = (): Promise<string[]> => page.locator("[data-tab]").evaluateAll((tabs) => tabs.map((tab) => (tab as HTMLElement).dataset["tab"]!));
    await movable(page);
    const draw = async (from: string, onto: string, part: number): Promise<void> => {
      const box = (await tab(onto).boundingBox())!;
      await page.mouse.move(...await middle(tab(from)));
      await page.mouse.down();
      await page.mouse.move(box.x + box.width * part, box.y + 10, { steps: 5 });
    };
    await draw("export", "pay", .2);
    await see(page.locator("[data-tab='pay-tab'][data-line=before]"));
    // Escape leaves it where it was, and so does letting go of it somewhere else
    await page.keyboard.press("Escape");
    await until(async () => await page.locator("[data-line]").count() === 0);
    await page.mouse.up();
    await draw("export", "pay", .2);
    await page.mouse.move(600, 500);
    await page.mouse.up();
    deepEqual(pc.layouts, []);
    await draw("export", "pay", .2);
    await page.mouse.up();
    await until(async () => (await order()).join() === "export-tab,pay-tab,retry-tab");
    await draw("export", "retry", .8);
    await see(page.locator("[data-tab='retry-tab'][data-line=after]"));
    await page.mouse.up();
    await until(async () => (await order()).join() === "pay-tab,retry-tab,export-tab");
    // the room after the last one is a place too
    await draw("pay", "export", 1.3);
    await page.mouse.up();
    await until(async () => (await order()).join() === "retry-tab,export-tab,pay-tab");
    await draw("pay", "retry", .2);
    await page.mouse.up();
    await until(async () => (await order()).join() === "pay-tab,retry-tab,export-tab");
    // one that is drawn is not opened, also where it is let go of over itself, and one that is pressed is
    await draw("export", "export", .9);
    await see(page.locator("[data-tab='export-tab'][data-drawn]"));
    await page.mouse.up();
    await Bun.sleep(100);
    ok(page.url().endsWith("/pane/pay/terminal"));
    await tab("export").getByRole("link").click();
    await page.waitForURL("**/pane/export/terminal");
    await tab("export").getByRole("link").focus();
    await page.keyboard.press("Alt+Shift+ArrowLeft");
    await until(async () => (await order()).join() === "pay-tab,export-tab,retry-tab");
    await page.keyboard.press("Alt+Shift+ArrowLeft");
    await until(async () => (await order()).join() === "export-tab,pay-tab,retry-tab");
    await page.keyboard.press("Alt+Shift+ArrowLeft");
    await page.keyboard.press("End");
    ok(await tab("retry").getByRole("link").evaluate((link) => link === document.activeElement));
    await page.keyboard.press("ArrowLeft");
    ok(await tab("pay").getByRole("link").evaluate((link) => link === document.activeElement));
    // it stands there before its PC has heard of it
    await until(() => pc.layouts.length >= 6);
    deepEqual((pc.layouts as Extract<Change, { do: "place_tab" }>[]).map(({ tab, before }) => `${tab} ${before}`), ["export-tab pay-tab", "export-tab null", "pay-tab null", "pay-tab retry-tab", "export-tab retry-tab", "export-tab pay-tab"]);
    // where somebody else gives a tab its place it gets no other in the row, though it may go to a workspace; and on a device that may only watch none does
    pc.put({ kind: "tab", id: "retry-tab", name: null, shape: { pane: "retry" }, alone: null, fixed: true });
    await see(page.locator("[data-tab='retry-tab'][data-fixed]"));
    const had = pc.layouts.length;
    await draw("retry", "pay", .2);
    await see(page.locator("[data-tab='retry-tab'][data-drawn]"));
    await settles(page);
    equal(await page.locator("[data-line]").count(), 0);
    await page.mouse.up();
    equal(pc.layouts.length, had);
    await page.mouse.move(...await middle(tab("retry")));
    await page.mouse.down();
    await page.mouse.move(...await middle(row(page, "workspace", "|stock")), { steps: 6 });
    await see(page.locator("[data-onto]"));
    await page.mouse.up();
    await until(() => pc.layouts.length === had + 1);
    deepEqual(pc.layouts.pop(), { do: "to_workspace", pane: "retry", workspace: "stock" });
    // it stands with the one it belongs to, so that behind all is behind it too
    await draw("export", "pay", .8);
    await see(page.locator("[data-tab='retry-tab'][data-line=after]"));
    await page.keyboard.press("Escape");
    await page.mouse.up();
    pc.watch = true;
    await page.reload();
    await movable(page);
    await draw("export", "pay", .8);
    await see(page.locator("[data-tab='export-tab'][data-drawn]"));
    await settles(page);
    equal(await page.locator("[data-line]").count(), 0);
    await page.mouse.up();
  } },

  "a tab goes to another workspace, with who looks at it and what they wrote, and a pane comes in beside another one": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.onChange = (change) => {
      if (change.do !== "to_workspace") return null;
      pc.put({ kind: "tab", id: "stock-tab", name: null, shape: { split: "right", share: 0.5, first: { pane: "pay" }, second: { pane: "log" } }, alone: null },
        { ...pc.entities.get("workspace:stock") as Workspace, panes: ["count", "pay", "log"], tabs: ["count-tab", "stock-tab"] }, { ...pc.entities.get("workspace:checkout") as Workspace, panes: ["export", "retry"], tabs: ["export-tab", "retry-tab"] });
      pc.gone("tab:pay-tab");
      pc.put({ ...pc.entities.get("pane:pay") as Pane, own: "w4:p1" });
      return null;
    };
    await open("/pane/pay/chat");
    const box = page.locator(".composer textarea");
    await box.fill("then the refund mail");
    await menuOf(page, row(page, "tab", "pay-tab"));
    // by the keys too: the others come in its place, and the first of them is the one Enter takes
    await page.keyboard.press("ArrowDown");
    await until(() => entry(page, "Move tab right").evaluate((first) => first === document.activeElement));
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await see(menu(page).getByText("Move 결제 중복 막기 to"));
    deepEqual(await menu(page).getByRole("menuitem").allInnerTexts(), ["brave-valley", "환불 화면"]);
    await until(() => entry(page, "brave-valley").evaluate((first) => first === document.activeElement));
    await page.keyboard.press("Enter");
    await see(row(page, "tab", "count-tab"));
    equal(new URL(page.url()).pathname, "/pane/pay/chat");
    equal(await box.inputValue(), "then the refund mail");
    // today's Ovis and its alerts have herdr's own id for it
    await open("/pane/w4:p1/chat");
    await until(async () => await box.inputValue() === "then the refund mail");
    equal(new URL(page.url()).pathname, "/pane/pay/chat");
    // each says where it is, those of the same workspace first
    // at the agent's name, where no link has a menu of its own
    await menuOf(page, page.getByRole("log").locator("[data-who]").last());
    await entry(page, "Bring pane here…").click();
    await see(menu(page).getByText("Bring a pane right of 결제 중복 막기"));
    deepEqual((await menu(page).getByRole("menuitem").allInnerTexts()).map((text) => text.replace(/\s*\n\s*/, ": ")), ["재고 세기: Tab 1", "내보내기 버튼: checkout-api · Tab 1", "재시도 테스트: checkout-api · Tab 2", "환불 단추 만들기: 환불 화면"]);
    // a press that comes at once is taken for the second one of a double press, and chooses nothing
    await until(async () => { await entry(page, "내보내기 버튼").click({ timeout: 1_000 }).catch(() => {}); return pc.layouts.length === 2; });
    await menuOf(page, row(page, "pane", "log"));
    await entry(page, "Swap with focused pane").click();
    await until(() => pc.layouts.length === 3);
    deepEqual(pc.layouts, [{ do: "to_workspace", pane: "pay", workspace: "stock" }, { do: "bring", pane: "export", beside: "pay" }, { do: "swap", pane: "pay", with: "log" }]);
  } },

  "who asked for it is led to the pane that herdr's own window has in front, and nobody who types, has something open or made it here": { size: { width: 1300, height: 900 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await chosen(page, { settings: { releasePaneAway: true, followHerdrFocus: true } });
    const at = (): string => new URL(page.url()).pathname.split("/pane/")[1]!.split("/")[0]!, front = (pane: string): Pc => ({ ...pc.entities.get("pc") as Pc, front: pane });
    const rests = (): Promise<void> => page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    let told = 0;
    /** Herdr has `pane` in front, and this page has heard of that. */
    const focus = async (pane: string): Promise<void> => {
      const title = `Heard ${++told}`;
      pc.put(front(pane));
      pc.change("refund", { title });
      // also under what lies open
      await until(async () => await page.locator(".agents").getByText(title).count() > 0);
    };
    pc.put(front("pay"));
    await open("/pane/pay/chat");
    await see(page.locator(".composer"));
    await rests();
    await focus("export");
    await until(() => at() === "export");
    // one that has only just been made
    const home = pc.entities.get("workspace:checkout") as Workspace;
    await rests();
    pc.put({ ...pc.entities.get("pane:log") as Pane, id: "fresh", title: "Fresh" }, { kind: "tab", id: "fresh-tab", name: null, shape: { pane: "fresh" }, alone: null }, { ...home, panes: [...home.panes, "fresh"], tabs: [...home.tabs, "fresh-tab"] }, front("fresh"));
    await until(() => at() === "fresh");
    await focus("retry");
    await until(() => at() === "retry");
    // who types stays, and is not led away later either
    await page.locator(".composer textarea, textarea.xterm-helper-textarea").first().focus();
    await focus("count");
    equal(at(), "retry");
    await rests();
    await focus("count");
    equal(at(), "retry");
    // nor who has something open
    await page.keyboard.press("ControlOrMeta+Shift+Comma");
    await see(page.getByRole("dialog", { name: "Settings", exact: true }));
    await focus("export");
    await page.keyboard.press("Escape");
    await gone(page.getByRole("dialog", { name: "Settings", exact: true }));
    equal(at(), "retry");
    // nor with a PC that has begun anew
    await rests();
    pc.put({ ...front("count"), run: "second" });
    await focus("count");
    equal(at(), "retry");
    // nor where it is seen already, beside that one
    await menuOf(page, page.locator('.agents [data-menu="agent:|refund"]').first());
    await entry(page, "Open beside").click();
    await see(page.locator('[data-agent-box="|refund"]'));
    await rests();
    await focus("refund");
    equal(at(), "retry");
    // herdr goes on by itself from one that ends
    await page.locator(".composer textarea, textarea.xterm-helper-textarea").first().focus();
    await focus("count");
    await rests();
    pc.ends("count");
    await focus("pay");
    equal(at(), "retry");
    // a tab that was made here is opened as one: the keyboard goes there too
    pc.onChange = (change) => {
      if (change.do !== "new_tab") return null;
      const now = pc.entities.get("workspace:checkout") as Workspace;
      pc.put({ ...pc.entities.get("pane:log") as Pane, id: "made", title: "Made" }, { kind: "tab", id: "made-tab", name: null, shape: { pane: "made" }, alone: null }, { ...now, panes: [...now.panes, "made"], tabs: [...now.tabs, "made-tab"] }, front("made"));
      return "made";
    };
    await page.getByRole("button", { name: "New tab", exact: true }).first().click();
    await until(() => at() === "made");
    await until(() => typing(page));
    // nor is anybody led to one whose answer was lost, once the PC has made it after all
    pc.loseNext = 1;
    pc.onChange = () => null;
    await page.getByRole("button", { name: "New tab", exact: true }).first().click();
    await see(page.getByText("No answer from the PC."));
    const last = pc.entities.get("workspace:checkout") as Workspace;
    pc.put({ ...pc.entities.get("pane:log") as Pane, id: "late", title: "Late" }, { kind: "tab", id: "late-tab", name: null, shape: { pane: "late" }, alone: null }, { ...last, panes: [...last.panes, "late"], tabs: [...last.tabs, "late-tab"] });
    await rests();
    await focus("late");
    equal(at(), "made");
  } },

  "a list that is folded away comes over the pane as the mouse rests on its button, where somebody chose that, and goes with it": { size: { width: 1280, height: 700 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await page.addInitScript(() => { localStorage.setItem("ovis:next-list-folded", "1"); });
    await open("/pane/pay/terminal");
    const { button, list, onButton, away, stays, ready } = peeking(page), pane = page.locator("main.pane");
    await see(button);
    // nobody has chosen it
    await away();
    await onButton();
    await stays(0);
    await open("/settings/appearance");
    await page.getByRole("dialog", { name: "Settings", exact: true }).locator("summary").filter({ hasText: "More" }).first().click();
    await page.getByRole("switch", { name: "Show the sidebar on hover" }).click();
    await until(() => page.evaluate(() => JSON.parse(localStorage.getItem("ovis:settings") ?? "{}").sidebarPeek === true));
    await open("/pane/pay/terminal");
    await see(page.locator(".pane-canvas").first());
    await away();
    await page.locator(".pane-canvas").first().click();
    await ready();
    const wide = (await pane.boundingBox())!.width, has = (): Promise<string> => page.evaluate(() => document.activeElement!.className), had = await has();
    await onButton();
    await see(list);
    equal((await pane.boundingBox())!.width, wide);
    equal(await has(), had);
    await away();
    await gone(list);
    // nor does it come at the edge of the window
    await page.mouse.move(2, 400);
    await stays(0);
    // the way from the button into it keeps it, and so does a pane that is chosen in it
    await onButton();
    await see(list);
    const inList = async (): Promise<void> => { const { x, y } = (await list.boundingBox())!; await page.mouse.move(x + 120, y + 8, { steps: 6 }); };
    await inList();
    await stays(1);
    await list.locator('.agents [data-menu="agent:|export"]').getByRole("link").click();
    await until(() => new URL(page.url()).pathname.startsWith("/pane/export"));
    await stays(1);
    // a press on the button keeps it
    await onButton();
    await see(list);
    await button.click();
    await see(page.getByRole("button", { name: "Hide workspace list" }));
    await away();
    await Bun.sleep(500);
    equal(await list.count(), 0);
    ok((await pane.boundingBox())!.width < wide);
  } },

  "a list that came with the mouse stays while somebody has something open or begun in it, and Escape puts it away": { size: { width: 1280, height: 700 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.onChange = () => null;
    for (const id of ["blog", "tools"]) pc.put({ kind: "workspace", id, name: id, panes: [`${id}-p`], tabs: [`${id}-tab`], folder: `/home/me/${id}` }, { ...pc.entities.get("pane:log") as Pane, id: `${id}-p`, title: id }, { kind: "tab", id: `${id}-tab`, name: null, shape: { pane: `${id}-p` }, alone: null });
    const desk = pc.entities.get("pc") as Pc;
    pc.put({ ...desk, workspaces: [...desk.workspaces, "blog", "tools"], pins: [] });
    await page.addInitScript(() => { localStorage.setItem("ovis:next-list-folded", "1"); localStorage.setItem("ovis:settings", JSON.stringify({ sidebarPeek: true })); });
    await open("/pane/pay/terminal");
    const { button, list, onButton, away, stays, ready } = peeking(page);
    await ready();
    await away();
    await onButton();
    await see(list);
    // its menu, and a field somebody writes in, hold it though the mouse has left
    await menuOf(page, list.locator('[data-menu="workspace:|checkout"]').first());
    await page.mouse.move(1200, 650, { steps: 3 });
    await stays(1);
    await page.keyboard.press("Escape");
    await gone(page.getByRole("menu"));
    await gone(list);
    await onButton();
    await see(list);
    const field = list.locator("input[type=search]");
    await field.focus();
    await away();
    await stays(1);
    // Escape puts it away, and the mouse that lies there asks for nothing anew
    await onButton();
    await page.keyboard.press("Escape");
    await gone(list);
    ok(await button.evaluate((button) => button === document.activeElement));
    await stays(0);
    // nor as it moves on the button, from the sign in it to its edge
    const { x: left, y: top } = (await button.boundingBox())!;
    await page.mouse.move(left + 3, top + 3, { steps: 4 });
    await stays(0);
    // with the keyboard in the terminal its program hears that Escape too
    await page.locator(".pane-canvas").first().click();
    await onButton();
    await see(list);
    const before = pc.terminal("pay").typed;
    await page.keyboard.press("Escape");
    await gone(list);
    await until(() => pc.terminal("pay").typed === `${before}\x1b`);
    // whoever draws or marks something as far as the button wants no list
    await away();
    await page.mouse.down();
    await onButton();
    await stays(0);
    await page.mouse.up();
    // a workspace that is drawn in it holds it
    await away();
    await onButton();
    await see(list);
    const tools = list.locator('[data-menu="workspace:|tools"]').first();
    await until(() => listens(tools));
    await page.mouse.move(...await middle(tools), { steps: 4 });
    await page.mouse.down();
    await page.mouse.move(...await middle(list.locator('[data-menu="workspace:|blog"]').first()), { steps: 6 });
    await see(page.locator("[data-lifted]"));
    await page.mouse.move(900, 400, { steps: 4 });
    await stays(1);
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await gone(list);
  } },

  "the Escape that puts away a list that came with the mouse stops no agent, and is first for what is open elsewhere": { size: { width: 1280, height: 700 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "working" });
    await page.addInitScript(() => { localStorage.setItem("ovis:next-list-folded", "1"); localStorage.setItem("ovis:settings", JSON.stringify({ sidebarPeek: true })); });
    await open("/pane/pay/chat");
    const { list, onButton, away, ready } = peeking(page);
    await ready();
    await away();
    await page.locator(".composer textarea").fill("and also");
    const sent = pc.typed.length;
    // also one that comes in the very moment in which the list does
    await page.evaluate(() => { new MutationObserver((_, all) => {
      if (!document.querySelector("[data-peek]")) return;
      all.disconnect();
      document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      document.body.dataset["pressed"] = "";
    }).observe(document.body, { childList: true, subtree: true }); });
    await onButton();
    await page.locator("body[data-pressed]").waitFor();
    await gone(list);
    await away();
    await onButton();
    await see(list);
    await page.keyboard.press("Escape");
    await gone(list);
    // where something else is open, that has the first one, and the list the next
    const model = page.locator(".composer [aria-haspopup=dialog]").first(), choice = page.getByRole("dialog", { name: "Model and reasoning" });
    await away();
    await model.click();
    await see(choice);
    await onButton();
    await see(list);
    await page.keyboard.press("Escape");
    await gone(choice);
    equal(await list.count(), 1);
    await page.keyboard.press("Escape");
    await gone(list);
    await page.locator(".composer textarea").focus();
    await Bun.sleep(300);
    equal(pc.typed.length, sent);
    await page.keyboard.press("Escape");
    await until(() => pc.typed.length === sent + 1);
  } },

  "the row of the tabs stays where it was brought or drawn to though the browser moves it as its buttons are made anew": { ...PC, async walk({ page, pc, open }) {
    const more = Array.from({ length: 12 }, (_, n) => `more${n}`), ids = ["pay", "export", "retry", ...more];
    pc.put(...more.flatMap((id, n) => [{ kind: "pane" as const, id, agent: null, status: "unknown" as const, title: `Logs ${n}`, folder: "/home/me/shop" }, { kind: "tab" as const, id: `${id}-tab`, name: `Logs ${n}`, shape: { pane: id }, alone: null }]),
      { ...SHOP, panes: ids, tabs: ids.map((id) => `${id}-tab`) });
    await open("/pane/more11/terminal");
    const strip = page.getByRole("navigation", { name: "checkout-api" }), on = strip.locator("[data-on]");
    const isIn = (): Promise<boolean> => strip.evaluate((strip) => { const box = strip.firstElementChild!.getBoundingClientRect(), { left, right } = strip.querySelector("[data-on]")!.getBoundingClientRect(); return left >= box.left - 2 && right <= box.right + 2; });
    await until(async () => await strip.getByRole("button", { name: /more tabs$/ }).getAttribute("aria-haspopup") !== null && await isIn());
    // as WebKit does while what stands beside the row is made anew
    const isMoved = (): Promise<void> => strip.evaluate((strip) => new Promise((done, fails) => {
      const beside = strip.querySelector("[data-rest]")!, row = strip.firstElementChild!;
      if (row.scrollLeft < 77) return fails(new Error(`The row stands at ${row.scrollLeft} and cannot be moved back by 77`));
      // the page hears of it first, however late that is
      row.addEventListener("scroll", () => setTimeout(done), { once: true });
      beside.append("");
      row.scrollLeft -= 77;
    }));
    /** What somebody did to the row is a while ago for the page too, which counts frames. */
    const rests = (): Promise<void> => page.evaluate(() => new Promise((done) => { setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => done()))), 300); }));
    await isMoved();
    ok(await isIn());
    await on.hover();
    const left = (): Promise<number> => strip.evaluate((strip) => Math.round(strip.firstElementChild!.scrollLeft)), end = await left();
    await page.mouse.wheel(0, -300);
    await until(async () => await left() === end - 300);
    await rests();
    await isMoved();
    equal(await left(), end - 300);
    ok(!await isIn());
    // under a mouse that has held a tab for a while the row goes where that leads
    const { x, y } = await strip.evaluate((strip) => { const box = strip.firstElementChild!.getBoundingClientRect(); const middle = box.x + box.width / 2;
      // the name of the first tab behind the middle, and not the dots at the end of one
      const name = [...strip.querySelectorAll("a")].map((one) => one.getBoundingClientRect()).find(({ left }) => left > middle)!; return { x: Math.round(name.left + 30), y: Math.round(box.y + box.height / 2) }; });
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 20, y, { steps: 4 });
    await see(strip.locator("[data-drawn]"));
    await rests();
    const from = await left();
    await isMoved();
    equal(await left(), from - 77);
    await page.keyboard.press("Escape");
    await page.mouse.up();
  } },

  "a tab that the middle button closes gives the keyboard to the next one, and the last one to that before it": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.put({ ...pc.entities.get("pc") as Pc, looks: true });
    for (const id of ["pay", "export", "retry"]) pc.change(id, { status: "idle", background: undefined });
    const tabs = ["pay-tab", "export-tab", "retry-tab"], tab = (id: string): Locator => row(page, "tab", `${id}-tab`);
    pc.onChange = (change) => { if (change.do === "close_tab") { tabs.splice(tabs.indexOf(change.tab), 1); pc.put({ kind: "workspace", id: "checkout", name: "checkout-api", panes: tabs.map((id) => id.slice(0, -4)), tabs: [...tabs] }); } return null; };
    await open("/pane/pay/chat");
    await has(page.getByRole("combobox"));
    await tab("export").getByRole("link").click({ button: "middle" });
    await gone(tab("export"));
    await has(tab("retry"));
    await tab("retry").getByRole("link").click({ button: "middle" });
    await gone(tab("retry"));
    await has(tab("pay"));
    equal(new URL(page.url()).pathname, "/pane/pay/chat");
  } },

  "whoever does something else while a tab closes is not brought back to the tabs": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.put({ ...pc.entities.get("pc") as Pc, looks: true });
    pc.change("export", { status: "idle", background: undefined });
    const answer = Promise.withResolvers<void>(), tab = row(page, "tab", "export-tab");
    pc.onChange = () => answer.promise.then(() => { pc.put({ kind: "workspace", id: "checkout", name: "checkout-api", panes: ["pay", "retry"], tabs: ["pay-tab", "retry-tab"] }); return null; });
    await open("/pane/pay/chat");
    await tab.getByRole("link").click({ button: "middle" });
    await until(() => pc.layouts.length === 1);
    await page.getByRole("button", { name: "Hide workspace list" }).click();
    await page.evaluate("document.activeElement?.blur()");
    answer.resolve();
    await gone(tab);
    await Bun.sleep(100);
    equal(await page.locator("[data-tab] a").evaluateAll((links) => links.includes(document.activeElement as HTMLAnchorElement)), false);
  } },

  "a new name that is being written in the head of a pane goes to none of another PC that has the same number": { ...PC, async walk({ page, pc, pcs, open }) {
    pc.gone("question:q1");
    pc.put({ kind: "tab", id: "pay-tab", name: null, shape: { split: "right", share: 0.5, first: { pane: "pay" }, second: { pane: "retry" } }, alone: null }, { kind: "workspace", id: "checkout", name: "checkout-api", panes: ["pay", "retry", "export"], tabs: ["pay-tab", "export-tab"] });
    pc.gone("tab:retry-tab");
    const mini = pcs.get("mini")!, field = page.getByRole("textbox", { name: "Rename pane" });
    mini.put(...["pane:pay", "pane:export", "pane:retry", "tab:pay-tab", "tab:export-tab", "workspace:checkout"].map((key) => pc.entities.get(key)!), { ...mini.entities.get("pc") as Pc, workspaces: ["cli", "checkout"] });
    await open("/pane/pay/chat");
    // where the menu is asked for in the head, the name is written there
    await menuOf(page, page.locator("header").filter({ has: page.getByRole("button", { name: "Pane actions for 결제 중복 막기" }) }).last().locator("b").first());
    await entry(page, "Rename pane").click();
    await see(field);
    await field.fill("for this one");
    await page.evaluate(() => { history.pushState(null, "", "/pc/mini/pane/pay/chat"); dispatchEvent(new PopStateEvent("popstate")); });
    await until(() => page.url().endsWith("/pc/mini/pane/pay/chat"));
    // the page of the other PC is drawn
    await see(page.locator("main[data-away]"));
    await gone(field);
    await Bun.sleep(300);
    deepEqual([pc.layouts, mini.layouts], [[], []]);
  } },

  "what is taken back in a chat is of that one, and not of a pane of another PC that has the same number": { ...PC, async walk({ page, pc, pcs, open }) {
    pc.gone("question:q1");
    const mini = pcs.get("mini")!, field = page.getByRole("combobox");
    mini.put(...["pane:pay", "tab:pay-tab"].map((key) => pc.entities.get(key)!), { kind: "workspace", id: "checkout", name: "checkout-api", panes: ["pay"], tabs: ["pay-tab"] }, { ...mini.entities.get("pc") as Pc, workspaces: ["cli", "checkout"] });
    await open("/pane/pay/chat");
    await see(field);
    await field.click();
    await page.keyboard.type("for this one");
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.press("Delete");
    await page.locator(`.agents [data-row="/pc/mini|pay"]`).getByRole("link").click();
    await see(page.locator("main[data-away]"));
    await page.locator("main > header").getByRole("link", { name: "Chat", exact: true }).click();
    await field.click();
    await page.keyboard.press("ControlOrMeta+z");
    await Bun.sleep(100);
    equal(await field.inputValue(), "");
    // which takes back its own
    await page.keyboard.type("and here");
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.press("Delete");
    await page.keyboard.press("ControlOrMeta+z");
    await until(async () => await field.inputValue() === "and here");
  } },

  "a menu that is open as the chat comes keeps the keyboard, and its rows stand where they stood": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const letGo = await held(page), more = page.getByRole("button", { name: "More", exact: true }), rows = (): Promise<[string | null, number][]> => menu(page).getByRole("menuitem").evaluateAll((all) => all.map((one) => [one.textContent, Math.round(one.getBoundingClientRect().top)]));
    await open("/pane/pay/chat");
    await more.click();
    await see(entry(page, "Web page"));
    // how many there are the PC says in its own time, and only what the chat brings is looked at here
    await see(entry(page, "Changed files 3"));
    await until(() => menu(page).evaluate((menu) => menu.getAnimations({ subtree: true }).length === 0 && menu.contains(document.activeElement)));
    const before = await rows();
    await letGo();
    await see(page.locator(".composer textarea"));
    // the chat brings rows of its own, which come under those
    await see(entry(page, "Search conversation"));
    await until(() => menu(page).evaluate((menu) => menu.getAnimations({ subtree: true }).length === 0));
    const after = await rows();
    deepEqual(after.slice(0, before.length), before);
    ok(after.length > before.length);
    ok(await menu(page).evaluate((menu) => menu.contains(document.activeElement)), "the message box has taken the keyboard");
  } },

  "a row of an open menu that gets other words meanwhile, or is gone, keeps the keyboard, and a press that has begun on it does what was read (#8555, #8956)": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const changes = menu(page).getByRole("menuitem", { name: /^Changed files/ }), has = (): Promise<boolean> => changes.evaluate((row) => row === document.activeElement);
    for (const by of ["keys", "mouse"]) {
      // how many there are the PC says only later
      const comes = pc.hold(/\/changes$/);
      await open("/pane/pay/chat");
      await page.getByRole("button", { name: "More", exact: true }).click();
      await see(entry(page, "Changed files"));
      await until(() => menu(page).evaluate((menu) => menu.getAnimations({ subtree: true }).length === 0 && menu.contains(document.activeElement)));
      const { x, y, width, height } = (await changes.boundingBox())!;
      if (by === "mouse") { await page.mouse.move(x + width / 2, y + height / 2); await page.mouse.down(); }
      else await until(async () => { if (!await has()) await page.keyboard.press("ArrowDown"); return has(); });
      const told = page.waitForResponse(/\/changes$/);
      comes();
      if (by === "mouse") {
        // under a press all rows stand as they were read
        await told;
        await Bun.sleep(300);
        equal(await entry(page, "Changed files").count(), 1);
        await page.mouse.up();
      } else {
        await see(entry(page, "Changed files 3"));
        ok(await has(), "the row has lost the keyboard");
        await page.keyboard.press("Enter");
      }
      await see(page.locator("[data-box]").getByRole("heading", { name: /^Changed files 3/ }));
      await page.locator("[data-box]").getByRole("button", { name: "Close", exact: true }).click();
      await gone(page.locator("[data-box]"));
    }
    // and one that turns round does what was read as the press began, though its agent is muted elsewhere meanwhile
    await menuOf(page, row(page, "agent", "|export"));
    const mute = (await entry(page, "Mute alerts").boundingBox())!, asked = page.waitForRequest(/\/v1\/mute$/);
    await page.mouse.move(mute.x + mute.width / 2, mute.y + mute.height / 2);
    await page.mouse.down();
    pc.change("export", { quiet: true });
    await Bun.sleep(300);
    await page.mouse.up();
    equal(((await asked).postDataJSON() as { on: boolean }).on, true);
    // once the other pane of its split is in a tab of its own there is nothing left to zoom
    const alone = pc.entities.get("tab:pay-tab") as Tab;
    pc.put({ ...alone, shape: { split: "right", share: 0.5, first: { pane: "pay" }, second: { pane: "retry" } } });
    await open("/pane/pay/terminal");
    await menuOf(page, row(page, "pane", "pay"));
    const zoom = entry(page, "Zoom pane"), stays = (): Promise<boolean> => zoom.evaluate((zoom) => zoom === document.activeElement);
    await until(async () => { if (!await stays()) await page.keyboard.press("ArrowDown"); return stays(); });
    pc.put(alone);
    await until(async () => await zoom.getAttribute("aria-disabled") === "true");
    ok(await stays(), "the row that is gone has lost the keyboard");
  } },

  "the message box takes no keyboard as a button was pressed before it came, and has it at once in the next chat": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const letGo = await held(page), box = page.locator(".composer textarea"), has = (): Promise<boolean> => box.evaluate((box) => box === document.activeElement);
    await open("/pane/pay/chat");
    // Safari gives a button no keyboard, so nothing else tells of it
    await page.getByRole("button", { name: "More", exact: true }).dispatchEvent("pointerdown", { button: 0, isPrimary: true, pointerId: 1 });
    await letGo();
    await see(box);
    await page.waitForTimeout(300);
    equal(await has(), false);
    await row(page, "tab", "export-tab").getByRole("link").click();
    // a tab is opened with its terminal
    await page.locator("main > header").getByRole("link", { name: "Chat", exact: true }).click();
    await until(async () => new URL(page.url()).pathname.startsWith("/pane/export") && await has());
  } },

  "what is asked about a tab goes with whoever goes to another PC, and closes none there that has the same name": { ...PC, async walk({ page, pc, pcs, open }) {
    pc.gone("question:q1");
    const mini = pcs.get("mini")!;
    // two PCs count their panes and tabs alike
    mini.put(...["pane:pay", "pane:export", "pane:retry", "tab:pay-tab", "tab:export-tab", "tab:retry-tab", "workspace:checkout"].map((key) => pc.entities.get(key)!), { ...mini.entities.get("pc") as Pc, workspaces: ["cli", "checkout"] });
    for (const one of [pc, mini]) one.change("export", { status: "working" });
    await open("/pane/pay/chat");
    await row(page, "tab", "export-tab").getByRole("link").click({ button: "middle" });
    await see(asks(page));
    // as an alert leads there
    await page.evaluate(() => { history.pushState(null, "", "/pc/mini/pane/pay/chat"); dispatchEvent(new PopStateEvent("popstate")); });
    await until(() => page.url().endsWith("/pc/mini/pane/pay/chat"));
    await Bun.sleep(500);
    const still = await asks(page).count();
    if (still > 0) await asks(page).getByRole("button", { name: "Close tab" }).click();
    await Bun.sleep(500);
    deepEqual([still, pc.layouts, mini.layouts], [0, [], []]);
  } },

  "the menu of a tab and of a pane goes with whoever goes to another PC that counts its tabs alike, and so does the question whether to close several": { ...PC, async walk({ page, pc, pcs, open }) {
    pc.gone("question:q1");
    const mini = pcs.get("mini")!;
    mini.put(...["pane:pay", "pane:export", "pane:retry", "tab:pay-tab", "tab:export-tab", "tab:retry-tab", "workspace:checkout"].map((key) => pc.entities.get(key)!), { ...mini.entities.get("pc") as Pc, workspaces: ["cli", "checkout"] });
    const goes = async (path: string): Promise<void> => { await page.evaluate((path) => { history.pushState(null, "", path); dispatchEvent(new PopStateEvent("popstate")); }, path); await until(() => page.url().endsWith(path)); await Bun.sleep(500); };
    await open("/pane/pay/chat");
    for (const [kind, id] of [["tab", "export-tab"], ["pane", "pay"]] as const) {
      await menuOf(page, row(page, kind, id));
      await goes("/pc/mini/pane/pay/chat");
      equal(await menu(page).count(), 0, kind);
      await goes("/pane/pay/chat");
      equal(await menu(page).count(), 0, kind);
    }
    await menuOf(page, row(page, "tab", "pay-tab"));
    await entry(page, "Close other tabs").click();
    await see(asks(page));
    await goes("/pc/mini/pane/pay/chat");
    equal(await asks(page).count(), 0);
    deepEqual([pc.layouts, mini.layouts], [[], []]);
  } },

  "what is asked about a tab or a workspace, or picked in its menu, is over once the terminals of its PC have begun anew": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("export", { status: "working" });
    const anew = (run: string): Promise<void> => beginsAnew(page, pc, run), left: string[] = [];
    await open("/pane/pay/chat");
    await row(page, "tab", "export-tab").getByRole("link").click({ button: "middle" });
    await see(asks(page));
    await anew("second");
    if (await asks(page).count() > 0) { left.push("the question"); await asks(page).getByRole("button", { name: "Cancel" }).click(); await gone(asks(page)); }
    await menuOf(page, row(page, "tab", "export-tab"));
    await anew("third");
    if (await menu(page).count() > 0) { left.push("the menu"); await page.keyboard.press("Escape"); await gone(menu(page)); }
    await menuOf(page, row(page, "tab", "pay-tab"));
    await entry(page, "Close other tabs").click();
    await see(asks(page));
    await anew("fourth");
    if (await asks(page).count() > 0) { left.push("the question about several"); await asks(page).getByRole("button", { name: "Cancel" }).click(); await gone(asks(page)); }
    await menuOf(page, row(page, "workspace", "|refund"));
    await anew("fifth");
    if (await menu(page).count() > 0) { left.push("the menu of the list"); await page.keyboard.press("Escape"); await gone(menu(page)); }
    await menuOf(page, row(page, "workspace", "|refund"));
    await entry(page, "Close workspace").click();
    await see(asks(page));
    await anew("sixth");
    if (await asks(page).count() > 0) left.push("the question about a workspace");
    // in the same run a menu does what it says
    await gone(asks(page));
    await menuOf(page, row(page, "tab", "export-tab"));
    await entry(page, "Close tab").click();
    await see(asks(page));
    deepEqual([left, pc.layouts], [[], []]);
    await asks(page).getByRole("button", { name: "Close tab" }).click();
    await until(() => pc.layouts.length === 1);
    deepEqual(pc.layouts, [{ do: "close_tab", tab: "export-tab" }]);
  } },

  "a tab that is being named or held as the terminals of its PC begin anew gives its name or its place to none of the new ones": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const field = page.getByRole("textbox", { name: "Rename tab" }), left: string[] = [];
    await open("/pane/pay/chat");
    await menuOf(page, row(page, "tab", "export-tab"));
    await entry(page, "Rename tab").click();
    await see(field);
    await field.fill("for the old one");
    await beginsAnew(page, pc, "second");
    if (await field.count() > 0) { await field.press("Enter"); await gone(field); }
    if (pc.layouts.length > 0) left.push(`a name: ${JSON.stringify(pc.layouts.splice(0))}`);
    const holds = async (): Promise<void> => {
      const [x, y] = await middle(row(page, "tab", "pay-tab")), [to] = await middle(row(page, "tab", "retry-tab"));
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 20, y, { steps: 4 });
      await page.mouse.move(to + 40, y, { steps: 8 });
      await see(page.locator("[data-tab][data-drawn]"));
    };
    await holds();
    await beginsAnew(page, pc, "third");
    await page.mouse.up();
    await beginsAnew(page, pc, "third");
    if (pc.layouts.length > 0) left.push(`a place: ${JSON.stringify(pc.layouts.splice(0))}`);
    deepEqual(left, []);
    // in the same run it goes where it is let go of
    await holds();
    await page.mouse.up();
    await until(() => pc.layouts.length === 1);
  } },

  "a menu of the list and agents that are picked while nobody knows the run of their PC mean nothing once it is known": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const left: string[] = [], picked = page.locator(".agents [data-row]").filter({ hasText: "Picked" }), agent = page.locator(".agents [data-row]").filter({ has: page.locator(".title", { hasText: "내보내기 버튼" }) });
    await open("/pane/pay/chat");
    await come(page);
    let run = 1;
    for (const known of [true, false]) {
      const of = known ? "known before" : "not known before", again = async (): Promise<void> => { await beginsAnew(page, pc, known ? `run ${run++}` : undefined); }, next = async (): Promise<void> => { await beginsAnew(page, pc, undefined); await beginsAnew(page, pc, `run ${run++}`); };
      await again();
      await menuOf(page, row(page, "workspace", "|refund"));
      await next();
      if (await menu(page).count() > 0) { left.push(`the menu, ${of}`); await page.keyboard.press("Escape"); await gone(menu(page)); }
      await again();
      await menuOf(page, row(page, "workspace", "|refund"));
      await entry(page, "Close workspace").click();
      await see(asks(page));
      await next();
      // nor does it come back with the next menu there
      if (await asks(page).count() === 0) { await row(page, "workspace", "|refund").click({ button: "right" }); await until(async () => await menu(page).count() + await asks(page).count() > 0); if (await menu(page).count() > 0) { await page.keyboard.press("Escape"); await gone(menu(page)); } }
      if (await asks(page).count() > 0) { left.push(`the question, ${of}`); await asks(page).getByRole("button", { name: "Cancel" }).click(); await gone(asks(page)); }
      await again();
      await agent.getByRole("link").click({ modifiers: ["Control"] });
      await until(async () => await picked.count() === 1);
      await next();
      if (await picked.count() > 0) { left.push(`what is picked, ${of}`); await agent.getByRole("link").click({ modifiers: ["Control"] }); await until(async () => await picked.count() === 0); }
    }
    deepEqual([left, pc.layouts], [[], []]);
    // herdr-core gives no id out again: there a menu stays
    pc.put({ ...pc.entities.get("pc") as Pc, runtime: "herdr-core" });
    await beginsAnew(page, pc, undefined);
    await menuOf(page, row(page, "tab", "export-tab"));
    await beginsAnew(page, pc, "known by now");
    equal(await menu(page).count(), 1);
  } },

  "a new name that is being written for a tab or a pane goes to none of another PC that has the same number": { ...PC, async walk({ page, pc, pcs, open }) {
    pc.gone("question:q1");
    const mini = pcs.get("mini")!;
    mini.put(...["pane:pay", "pane:export", "pane:retry", "tab:pay-tab", "tab:export-tab", "tab:retry-tab", "workspace:checkout"].map((key) => pc.entities.get(key)!), { ...mini.entities.get("pc") as Pc, workspaces: ["cli", "checkout"] });
    const field = page.getByRole("textbox", { name: "Rename tab" });
    // a message box that comes there may take the keyboard, which closes the field too, and may not
    await page.addInitScript(() => { HTMLTextAreaElement.prototype.focus = () => {}; });
    await open("/pane/pay/chat");
    await menuOf(page, row(page, "tab", "export-tab"));
    await entry(page, "Rename tab").click();
    await see(field);
    await field.fill("for this one");
    await page.evaluate(() => { history.pushState(null, "", "/pc/mini/pane/pay/chat"); dispatchEvent(new PopStateEvent("popstate")); });
    await until(() => page.url().endsWith("/pc/mini/pane/pay/chat"));
    await Bun.sleep(500);
    const still = await field.count();
    // who goes on typing would name the other one
    if (still > 0) { await field.fill("for this one"); await field.press("Enter"); }
    await Bun.sleep(500);
    deepEqual([still, mini.layouts], [0, []]);
  } },

  "the right button on an agent opens its menu also before the part that has it is here, at the first visit": { ...PC, walk: early("list-menu", (page) => page.locator('.agents [data-menu="agent:|refund"]').first(), "Open beside") },
  "the right button on an agent, pressed before the part that has its menu is here, opens none on what has its number in the next run": { ...PC, walk: early("list-menu", (page) => page.locator('.agents [data-menu="agent:|refund"]').first(), "Open beside", true) },
  "the right button on a tab, pressed before the part that has its menu is here, opens none on what has its number in the next run": { ...PC, walk: early("pane-menu", (page) => row(page, "tab", "export-tab"), "Close tab", true) },
  "the right button on a tab opens its menu also before the part that has it is here, at the first visit": { ...PC, walk: early("pane-menu", (page) => row(page, "tab", "export-tab"), "Close tab") },
  "the right button in a terminal opens its menu also before the part that has it is here, at the first visit": { ...PC, walk: early("pane-menu", (page) => page.locator("section[data-menu='pane:pay']").first(), "Rename pane") },

  "a menu that was asked for before its part was here does not come once somebody has pressed elsewhere": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const letGo = await held(page, /\/assets\/list-menu-[^/]+\.js$/);
    await open("/pane/pay/terminal");
    await see(page.locator("section.terminal .pane-canvas"));
    // text that is marked somewhere else keeps nobody from a menu
    await page.evaluate(() => { const range = document.createRange(); range.selectNodeContents(document.querySelector(".pane header, main header")!); getSelection()!.addRange(range); });
    const agent = page.locator('.agents [data-menu="agent:|refund"]').first();
    const canvas = page.locator("section.terminal .pane-canvas").first(), link = agent.getByRole("link").first();
    // what a key asks for is not taken for a press, also right after one
    await canvas.click();
    const key = await hears(page);
    await link.focus();
    await page.keyboard.press("ContextMenu");
    // WebKit on Linux makes none of that key
    await link.dispatchEvent("contextmenu", { bubbles: true, cancelable: true, button: 0 });
    deepEqual(await key(), ["agent:|refund", false]);
    const press = await hears(page);
    await agent.click({ button: "right" });
    deepEqual(await press(), ["agent:|refund", true]);
    // the last thing before the part comes: nothing else takes the place of what was asked for
    await canvas.click();
    await letGo();
    await page.waitForTimeout(700);
    equal(await menu(page).count(), 0);
  } },

  "whoever writes in the search of the list as the chat comes goes on writing there, and nothing of it is in the message box": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const letGo = await held(page), search = page.locator(".list").getByRole("searchbox"), box = page.locator(".composer textarea");
    await open("/pane/pay/chat");
    await search.click();
    await page.keyboard.type("re");
    await letGo();
    await see(box);
    await page.waitForTimeout(300);
    await page.keyboard.type("fund");
    deepEqual([await search.inputValue(), await box.inputValue()], ["refund", ""]);
  } },

  "a folder that is opened beside a pane has the keyboard, though the chat of that comes before it": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const letGo = await held(page), comes = await held(page, /\/assets\/boxes-[^/]+\.js$/), find = page.locator("[data-box]").getByRole("searchbox", { name: "Find a file by its name" });
    await open("/pane/pay/chat");
    await page.getByRole("link", { name: "Files", exact: true }).click();
    // the chat first, and what was asked for only after that
    await letGo();
    await see(page.locator(".composer textarea"));
    await comes();
    await until(() => find.evaluate((find) => find === document.activeElement));
    await page.waitForTimeout(500);
    await page.keyboard.type("pay");
    deepEqual([await find.inputValue(), await page.locator(".composer textarea").inputValue()], ["pay", ""]);
  } },

  "a tab that somebody chose not to close takes the keyboard nowhere when it goes later, and is asked about by the name it has": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.put({ kind: "tab", id: "retry-tab", name: null, shape: { pane: "retry" }, alone: null });
    pc.change("retry", { agent: null, status: "idle", title: "zsh" });
    pc.change("export", { status: "working" });
    await open("/pane/pay/chat");
    const tab = (id: string): Locator => row(page, "tab", `${id}-tab`);
    await tab("export").getByRole("link").click({ button: "middle" });
    await see(asks(page));
    await asks(page).getByRole("button", { name: "Cancel" }).click();
    await gone(asks(page));
    await page.evaluate("document.activeElement?.blur()");
    pc.put({ kind: "workspace", id: "checkout", name: "checkout-api", panes: ["pay", "retry"], tabs: ["pay-tab", "retry-tab"] });
    pc.gone("tab:export-tab");
    await gone(tab("export"));
    await Bun.sleep(100);
    equal(await page.evaluate("document.activeElement === document.body"), true);
    pc.put({ kind: "workspace", id: "checkout", name: "checkout-api", panes: ["retry"], tabs: ["retry-tab"] });
    pc.gone("tab:pay-tab");
    await open("/pane/retry/terminal");
    // what was kept of before has it as the third one still
    const name = "Tab 1";
    await see(tab("retry").getByText(name, { exact: true }));
    await menuOf(page, tab("retry"));
    await entry(page, "Close tab").click();
    await see(asks(page).getByText(`Close ${name}?`));
    await asks(page).getByRole("button", { name: "Cancel" }).click();
    await gone(asks(page));
    // of two agents the row has the name of the one that is open
    pc.put({ kind: "tab", id: "retry-tab", name: null, shape: { split: "right", share: 0.5, first: { pane: "export" }, second: { pane: "pay" } }, alone: null }, { kind: "workspace", id: "checkout", name: "checkout-api", panes: ["export", "pay"], tabs: ["retry-tab"] });
    await open("/pane/pay/chat");
    await see(tab("retry").getByText("결제 중복 막기"));
    await menuOf(page, tab("retry"));
    await see(menu(page).getByText("결제 중복 막기"));
    await entry(page, "Close tab").click();
    await see(asks(page).getByText("Close 결제 중복 막기?"));
  } },

  "the last pane of a workspace is asked about by the word that was pressed, and what ends something is red with its sign": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.put({ kind: "workspace", id: "checkout", name: "checkout-api", panes: ["pay"], tabs: ["pay-tab"] }, { kind: "tab", id: "pay-tab", name: "Payments", shape: { pane: "pay" }, alone: null });
    await open("/pane/pay/chat");
    for (const [kind, id, what, name] of [["pane", "pay", "pane", "결제 중복 막기"], ["tab", "pay-tab", "tab", "Payments"]] as const) {
      await menuOf(page, row(page, kind, id));
      const ends = entry(page, `Close ${what}`), ink = (one: Locator): Promise<string> => one.first().evaluate((one) => getComputedStyle(one).color);
      const red = await page.evaluate<string>("(() => { const one = document.body.appendChild(document.createElement('i')); one.style.color = 'var(--blocked)'; const { color } = getComputedStyle(one); one.remove(); return color; })()");
      deepEqual([await ink(ends.locator("svg")), await ink(ends.locator("span"))], [red, red]);
      await ends.click();
      await see(asks(page).getByText(`Close ${name}?`));
      await see(asks(page).getByRole("button", { name: `Close ${what}`, exact: true }));
      await asks(page).getByRole("button", { name: "Cancel" }).click();
      await gone(asks(page));
    }
  } },

  "More begins with the one that waits, then has what today's Ovis has, and ends no workspace; that is in the list": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open("/pane/export/chat");
    await come(page);
    // some come in their own time, and what comes while it is open stands under the others
    await until(async () => {
      await page.locator("main > header").getByRole("button", { name: "More", exact: true }).click();
      await has(menu(page));
      if (await entry(page, "Changed files 3").count() > 0 && await entry(page, "To my message above").count() > 0) return true;
      await page.keyboard.press("Escape");
      await gone(menu(page));
      return false;
    });
    const rows = (await menu(page).getByRole("menuitem").locator("span:first-of-type").allInnerTexts()).filter(Boolean);
    deepEqual(rows, ["Open the next one that waits", "Search conversation", "Changed files 3", "Pull requests", "Copy link", "To my message above", "Web page", "New tab with agent…"]);
    await page.keyboard.press("Escape");
    ok((await menuOf(page, row(page, "workspace", "|checkout"))).some((name) => /^Close (?:workspace|group)$/.test(name)));
  } },

  "closing the other tabs asks, leaves nobody at one that is gone, and stops where one is not closed": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.onChange = (change) => { if (change.do === "close_tab") pc.put({ kind: "workspace", id: "checkout", name: "checkout-api", panes: ["export", "retry"], tabs: ["export-tab", "retry-tab"] }); pc.loseNext = pc.layouts.length === 2 ? 1 : 0; return null; };
    await open("/pane/pay");
    deepEqual(await menuOf(page, row(page, "tab", "retry-tab")), ["Move tab left", "Move to workspace…", "New tab with agent…", "Rename tab", "Split right", "Split down", "Close tab", "Close other tabs"]);
    await page.keyboard.press("Escape");
    ok((await menuOf(page, row(page, "tab", "pay-tab"))).includes("Close tabs to the right"));
    await page.keyboard.press("Escape");
    await menuOf(page, row(page, "tab", "retry-tab"));
    await entry(page, "Close other tabs").click();
    await see(asks(page).getByText("Close 2 tabs?"));
    await asks(page).getByRole("button", { name: "Close 2 tabs", exact: true }).click();
    await until(() => page.url().includes("/pane/retry"));
    await see(page.getByRole("alert"));
    deepEqual(pc.layouts, [{ do: "close_tab", tab: "pay-tab" }, { do: "close_tab", tab: "export-tab" }]);
  } },

  "a tab is pinned as in today's Ovis: it stands first and small, for every device, and is closed with no other": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    for (const id of ["pay", "export", "retry"]) pc.change(id, { term: `term_${id}`, status: "idle" });
    pc.onChange = (change) => {
      const home = pc.entities.get("workspace:checkout") as Workspace;
      if (change.do === "place_tab") pc.put({ ...home, tabs: [...home.tabs.filter((tab) => tab !== change.tab), change.tab] });
      if (change.do !== "close_tab") return null;
      const id = change.tab.replace("-tab", "");
      pc.put({ ...home, panes: home.panes.filter((pane) => pane !== id), tabs: home.tabs.filter((tab) => tab !== change.tab) });
      pc.gone(`tab:${change.tab}`, `pane:${id}`);
      return null;
    };
    const tabs = async (...ids: string[]): Promise<void> => until(async () => (await page.locator("[data-tab]").evaluateAll((all) => all.map((tab) => `${(tab as HTMLElement).dataset["tab"]}${"pinned" in (tab as HTMLElement).dataset ? "!" : ""}`))).join() === ids.join());
    const tab = (id: string): Locator => row(page, "tab", `${id}-tab`), pins = (): unknown => pc.preferences["pinnedTabs"];
    await open("/pane/pay");
    const wide = (await tab("retry").boundingBox())!.width;
    ok((await menuOf(page, tab("retry"))).join().includes("Rename tab,Pin tab,Split right,Split down,Close tab"));
    await entry(page, "Pin tab").click();
    // under the key today's Ovis has for it, so that it is pinned there too
    await tabs("retry-tab!", "pay-tab", "export-tab");
    deepEqual(pins(), ["local||term_retry"]);
    const small = (await tab("retry").boundingBox())!.width;
    ok(small >= 44 && small < 60 && small < wide, `${wide} ${small}`);
    // it says its name and that it is pinned to who does not see it
    equal(await tab("retry").getByRole("link", { name: "재시도 테스트" }).getAttribute("aria-description"), "Pinned");
    // today's Ovis pins another one
    pc.preferencesRev++;
    Object.assign(pc.preferences, { pinnedTabs: ["local||term_retry", "local||term_export"] });
    pc.put({ ...pc.entities.get("pc") as Pc, settings: projectNextSettings(pc.preferences) });
    await tabs("export-tab!", "retry-tab!", "pay-tab");
    // each goes among its own, and none of them with the others
    ok(!(await menuOf(page, tab("pay"))).some((name) => /^(?:Move tab|Close other|Close tabs)/.test(name)));
    await page.keyboard.press("Escape");
    const its = await menuOf(page, tab("export"));
    deepEqual(its.filter((name) => /^(?:Move tab|Unpin|Close)/.test(name)), ["Move tab right", "Unpin tab", "Close tab", "Close other tabs", "Close tabs to the right"]);
    await entry(page, "Move tab right").click();
    await tabs("retry-tab!", "export-tab!", "pay-tab");
    // the row shows it before the PC has heard of it
    await until(() => pc.layouts.length > 0);
    deepEqual(pc.layouts, [{ do: "place_tab", tab: "export-tab", before: null }]);
    // one that is pinned while somebody is asked stays
    await menuOf(page, tab("retry"));
    await entry(page, "Close other tabs").click();
    await see(asks(page).getByText("Close 1 tab?"));
    pc.preferencesRev++;
    Object.assign(pc.preferences, { pinnedTabs: ["local||term_retry", "local||term_export", "local||term_pay"] });
    pc.put({ ...pc.entities.get("pc") as Pc, settings: projectNextSettings(pc.preferences) });
    await gone(asks(page));
    await menuOf(page, tab("pay"));
    await entry(page, "Unpin tab").click();
    await tabs("retry-tab!", "export-tab!", "pay-tab");
    deepEqual(pins(), ["local||term_retry", "local||term_export"]);
    // itself it is closed only by who says so once more, though nothing works in it, and its pin goes with it
    await tab("export").getByRole("link").click({ button: "middle" });
    await see(asks(page).getByText("It is a pinned tab."));
    await asks(page).getByRole("button", { name: "Close tab", exact: true }).click();
    await tabs("retry-tab!", "pay-tab");
    await until(() => JSON.stringify(pins()) === JSON.stringify(["local||term_retry"]));
    // a PC that does not say which terminal is in it has no pin to give
    pc.change("pay", { term: undefined });
    await until(async () => { const all = await menuOf(page, tab("pay")); await page.keyboard.press("Escape"); return !all.includes("Pin tab"); });
    // but one that today's Ovis gave it by its tab holds: it is closed neither with the others nor without a question
    pc.preferencesRev++;
    Object.assign(pc.preferences, { pinnedTabs: ["local|pay-tab|"] });
    pc.put({ ...pc.entities.get("pc") as Pc, settings: projectNextSettings(pc.preferences) });
    await tabs("pay-tab!", "retry-tab");
    ok(!(await menuOf(page, tab("retry"))).includes("Close other tabs"));
    await page.keyboard.press("Escape");
    ok((await menuOf(page, tab("pay"))).includes("Unpin tab"));
    await page.keyboard.press("Escape");
    await tab("pay").getByRole("link").click({ button: "middle" });
    await see(asks(page).getByText("It is a pinned tab."));
  } },

  "a tab that another device pins while others are being closed is not closed with them": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    for (const id of ["pay", "export", "retry"]) pc.change(id, { term: `term_${id}`, status: "idle" });
    const closed: string[] = [], tab = (id: string): Locator => row(page, "tab", `${id}-tab`);
    pc.onChange = async (change) => {
      if (change.do !== "close_tab") return null;
      closed.push(change.tab);
      if (closed.length > 1) return null;
      const other = change.tab === "export-tab" ? "retry" : "export";
      pc.preferencesRev++;
      Object.assign(pc.preferences, { pinnedTabs: [`local||term_${other}`] });
      pc.put({ ...pc.entities.get("pc") as Pc, settings: projectNextSettings(pc.preferences) });
      await tab(other).and(page.locator("[data-pinned]")).waitFor();
      const home = pc.entities.get("workspace:checkout") as Workspace, id = change.tab.replace("-tab", "");
      pc.put({ ...home, panes: home.panes.filter((pane) => pane !== id), tabs: home.tabs.filter((tab) => tab !== change.tab) });
      pc.gone(`tab:${change.tab}`, `pane:${id}`);
      return null;
    };
    await open("/pane/pay");
    await menuOf(page, tab("pay"));
    await entry(page, "Close other tabs").click();
    await asks(page).getByRole("button", { name: "Close 2 tabs", exact: true }).click();
    await until(async () => await page.locator("[data-tab]").count() === 2);
    await page.waitForTimeout(300);
    equal(closed.length, 1);
  } },

  "the menu of the PC of the page says that it is reached through a relay, once it is": { ...PC, async walk({ page, open }) {
    await page.addInitScript(`globalThis.ovisWay = (near) => ({ ...near, pcs: { list: () => [{ address: "", id: null, name: "", relayed: true }], follow: () => {} } });`);
    await open("/pane/pay");
    await menuOf(page, page.locator('[data-menu^="pc:|"]').first());
    await see(menu(page).getByText("On · through the relay", { exact: true }));
  } },

  "a right click in a terminal is for its menu and not for the program, and where one types the browser has its own": { ...PC, async walk({ page, pc, open }) {
    const terminal = pc.terminal("pay");
    terminal.print("\x1b[?1000h\x1b[?1006h$ here");
    await open("/pane/pay/terminal");
    const canvas = page.locator("section.terminal .pane-canvas").first(), field = page.locator("textarea.xterm-helper-textarea").first();
    await until(async () => (await canvas.textContent())!.includes("here"));
    await canvas.click();
    await until(() => terminal.typed.includes("\x1b[<0;"));
    await canvas.click({ modifiers: ["Control"] });
    // the button is let go of as well, before what is typed from here on counts
    await until(() => /<16;\d+;\d+m/.test(terminal.typed));
    terminal.typed = "";
    deepEqual(await menuOf(page, canvas), ["Find in terminal", "Rename pane", "Split right", "Split down", "Bring pane here…", "Close pane"]);
    await page.keyboard.type("x");
    await page.keyboard.press("Escape");
    await gone(menu(page));
    equal(terminal.typed, "");
    ok(await field.evaluate((field) => field === document.activeElement));
    await page.keyboard.press("ContextMenu");
    await see(menu(page));
    // Enter does what the first one says
    await until(() => entry(page, "Find in terminal").evaluate((first) => first === document.activeElement));
    await page.keyboard.press("Enter");
    await see(page.getByRole("search"));
    await menuOf(page, canvas);
    await entry(page, "Split right").click();
    await until(() => pc.layouts.length === 1);
    deepEqual(pc.layouts, [{ do: "split", pane: "pay", to: "right" }]);
    // the chat: its message box, and words that are marked
    pc.gone("question:q1");
    await open("/pane/pay/chat");
    const says = page.getByText("테스트 14개가 모두 통과했습니다", { exact: false }).last();
    await menuOf(page, says);
    await page.keyboard.press("Escape");
    await gone(menu(page));
    for (const own of [page.locator(".composer textarea"), says]) {
      if (own === says) await says.click({ clickCount: 3 });
      const was = await hears(page);
      await own.click({ button: "right", position: { x: 20, y: 10 } });
      equal((await was() as [string | null, boolean])[1], false);
      equal(await menu(page).count(), 0);
    }
  } },

  "whoever types in one pane still does after the menu of another one, what it asks, and one that went away": { ...PC, async walk({ page, pc, open }) {
    pc.put({ kind: "tab", id: "pay-tab", name: null, shape: { split: "right", share: 0.5, first: { pane: "pay" }, second: { pane: "retry" } }, alone: null });
    pc.onChange = () => null;
    await open("/pane/pay/terminal");
    const typing = page.getByRole("region", { name: "결제 중복 막기" }).locator("textarea.xterm-helper-textarea"), stays = (): Promise<unknown> => until(() => typing.evaluate((field) => field === document.activeElement));
    await stays();
    ok(!(await menuOf(page, row(page, "pane", "retry"))).includes("Find in terminal"));
    await entry(page, "Close pane").click();
    await has(asks(page));
    await page.keyboard.press("Escape");
    await gone(asks(page));
    await stays();
    await page.keyboard.press("ContextMenu");
    await until(() => entry(page, "Find in terminal").evaluate((first) => first === document.activeElement));
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await has(page.getByRole("dialog"));
    await page.keyboard.press("Escape");
    await gone(page.getByRole("dialog"));
    await stays();
    await menuOf(page, row(page, "agent", "|export"));
    pc.gone("pane:export");
    await gone(menu(page));
    await stays();
    ok(page.url().endsWith("/pane/pay/terminal"));
    // the one that gets all of the tab is the one that is shown
    await menuOf(page, row(page, "pane", "retry"));
    await entry(page, "Zoom pane").click();
    await until(() => page.url().includes("/pane/retry"));
    deepEqual(pc.layouts, [{ do: "alone", pane: "retry", on: true }]);
  } },

  "three dots come to a row of the list under the mouse, and open what a right click does": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.onChange = () => null;
    pc.put({ ...pc.entities.get("pane:export") as Pane, plan: { done: 1, total: 3, current: "Write the test" } });
    await open("/pane/pay");
    await come(page);
    const said = (): Promise<string[]> => menu(page).getByRole("menuitem").evaluateAll((all) => all.map((one) => one.textContent));
    for (const [on, around] of [[row(page, "workspace", "|checkout"), ".."], [row(page, "agent", "|export"), "xpath=."], [row(page, "pc", "/pc/mini|"), "xpath=."]] as const) {
      const dots = on.locator(around).locator("[data-asks]"), seen = (): Promise<boolean> => dots.evaluate((dots) => { const { width } = dots.parentElement!.getBoundingClientRect(); return width > 0 && dots.getBoundingClientRect().width > 0 && Number(getComputedStyle(dots).opacity) > .9; });
      await page.mouse.move(900, 500);
      await until(async () => !await seen());
      await menuOf(page, on);
      const whole = await said();
      await page.keyboard.press("Escape");
      await gone(menu(page));
      const box = (await on.boundingBox())!;
      await page.mouse.move(box.x + 50, box.y + box.height / 2);
      await until(seen);
      await dots.click();
      await see(menu(page));
      deepEqual(await said(), whole);
      equal(new URL(page.url()).pathname, "/pane/pay");
      await page.keyboard.press("Escape");
      await gone(menu(page));
    }
    // how it stands stays in sight beside them
    const agent = row(page, "agent", "|export");
    await agent.hover();
    await see(agent.getByRole("img", { name: "Plan: 1 of 3 done" }));
    // and a press on it is one on the row, whose hint says more of it
    ok((await agent.getByRole("link").getAttribute("title"))!.split("\n").includes("Plan: 1 of 3 done · Write the test"));
    await page.mouse.click(...await middle(agent.getByRole("img", { name: "Plan: 1 of 3 done" })));
    await until(() => new URL(page.url()).pathname.startsWith("/pane/export"));
    // the name of a tab is written in the tab
    const tab = row(page, "tab", "export-tab");
    await menuOf(page, tab);
    await entry(page, "Rename tab").click();
    await tab.getByRole("textbox", { name: "Rename tab" }).fill("Export");
    await page.keyboard.press("Enter");
    await until(() => pc.layouts.length === 1);
    deepEqual(pc.layouts, [{ do: "name_tab", tab: "export-tab", name: "Export" }]);
    equal(await page.getByRole("dialog").count(), 0);
  } },

  "the Enter that ends a syllable saves no name that is written in its place": { ...PC, async walk({ page, pc, open }) {
    pc.put({ kind: "tab", id: "pay-tab", name: null, shape: { split: "right", share: 0.5, first: { pane: "pay" }, second: { pane: "retry" } }, alone: null }, { kind: "workspace", id: "checkout", name: "checkout-api", panes: ["pay", "retry", "export"], tabs: ["pay-tab", "export-tab"] });
    pc.gone("tab:retry-tab");
    pc.onChange = () => null;
    await open("/pane/pay");
    const places = [[row(page, "tab", "pay-tab"), "Rename tab"], [row(page, "workspace", "|checkout"), "Rename workspace"], [row(page, "pc", "/pc/mini|"), "Rename…"], [page.locator('[data-menu="pane:pay"] header').first(), "Rename pane"]] as const;
    for (const [on, choice] of places) {
      await menuOf(page, on);
      await entry(page, choice).click();
      const name = page.locator("form.contents input");
      await see(name);
      await name.fill("");
      await endsSyllable(name);
      await Bun.sleep(200);
      equal(await name.count(), 1, choice);
      deepEqual([pc.layouts, pc.keeps], [[], []]);
      await sendsKorean(page, name);
      await until(() => pc.layouts.length + pc.keeps.length === 1);
      ok(JSON.stringify([pc.layouts, pc.keeps]).includes("한글"));
      pc.layouts.length = pc.keeps.length = 0;
    }
  } },

  ...Object.fromEntries(Object.entries({
    "a side question": { at: "/pane/pay", find: async (page: Page, pc: ScriptedPc) => {
      const box = page.locator(".composer textarea");
      pc.aside = { answer: "Three times." };
      await box.fill("/btw how often?");
      await box.press("Enter");
      await see(page.getByText("Three times."));
      return page.getByRole("textbox", { name: "Ask a follow-up…" });
    } },
    "a new file": { size: { width: 390, height: 844 }, at: `/pane/pay/file/${encodeURIComponent("/home/me/shop")}`, find: async (page: Page) => {
      await page.getByRole("button", { name: "More" }).click();
      await page.getByText("New file", { exact: true }).click();
      return page.getByRole("textbox", { name: "New file" });
    } },
    "a device": { at: "/settings/environments", find: async (page: Page) => {
      await acts(page, "Old phone", "Rename");
      return page.getByRole("textbox", { name: "Device name" });
    } },
    "a group of agents": { at: "/settings/experimental", find: async (page: Page) => {
      await page.getByRole("switch", { name: "Named agent groups" }).click();
      return page.getByRole("textbox", { name: "New group" });
    } },
    "a key of the bar": { at: "/settings/key-bar", find: async (page: Page) => {
      await page.getByRole("button", { name: "New key", exact: true }).click();
      return page.getByLabel("Text to type");
    } },
  }).map(([what, { at, find, ...how }]): [string, Ways[string]] => [`the Enter that ends a syllable sends no form with half of it: ${what}`, { ...PC, ...how, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.dev.devices = [{ id: "0000000000000002", label: "Old phone", role: "drive", created_at: "2026-12-20T00:00:00Z", last_seen_at: "2026-12-26T00:00:00Z", current: false }];
    await open(at);
    const field = await find(page, pc), isSent = (): Promise<boolean> => field.evaluateAll((all) => all.every((one) => (one as HTMLInputElement).value === ""));
    await see(field);
    await field.fill("한");
    await endsSyllable(field);
    await Bun.sleep(300);
    equal(await isSent(), false);
    await sendsKorean(page, field);
    await until(isSent);
  } }])),

  "after a name is written in its place the keys go on at that row or tab, and where one typed before": { ...PC, async walk({ page, pc, open }) {
    pc.onChange = () => null;
    await open("/pane/pay");
    await come(page);
    const box = page.locator(".composer textarea"), name = page.locator("form.contents input");
    const places = [["tab", "export-tab", "Rename tab", "a"], ["workspace", "|checkout", "Rename workspace", ""], ["pc", "/pc/mini|", "Rename…", "button"]] as const;
    for (const [kind, id, choice, within] of places) for (const [key, text] of [["Escape", ""], ["Enter", "Shelf"]] as const) {
      const on = within ? row(page, kind, id).locator(within).first() : row(page, kind, id);
      await until(async () => { await on.focus(); return on.evaluate((on) => on === document.activeElement); });
      await page.keyboard.press("Shift+F10");
      // a menu that a key asked for goes to its first entry a moment after it has come
      await has(menu(page).getByRole("menuitem").first());
      await entry(page, choice).press("Enter");
      await has(name);
      if (text) await name.fill(text);
      await page.keyboard.press(key);
      await gone(name);
      await until(() => on.evaluate((on) => on === document.activeElement));
    }
    await box.focus();
    await menuOf(page, row(page, "workspace", "|checkout"));
    await entry(page, "Rename workspace").click();
    await has(name);
    await page.keyboard.press("Escape");
    await gone(name);
    ok(await box.evaluate((box) => box === document.activeElement));
  } },

  "the line at the bottom counts the failed agent that is open, and leads on only where another one waits": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "idle", failed: true });
    await open("/pane/pay");
    const line = page.locator("main footer");
    await see(line.getByText("1 needs you"));
    equal(await line.locator("a", { hasText: "needs you" }).count(), 0);
    equal(await line.getByTitle("Open the next one that waits").count(), 0);
    pc.change("export", { status: "idle", failed: true });
    await line.getByRole("link", { name: "2 need you" }).click();
    await until(() => page.url().includes("/pane/export"));
    await line.getByRole("link", { name: "2 need you" }).click();
    await until(() => page.url().includes("/pane/pay"));
  } },

  "a PC is renamed from its row, and its workspaces are put in order": { ...PC, async walk({ page, pc, open }) {
    pc.onChange = () => null;
    const mini = row(page, "pc", "/pc/mini|");
    await open("/pc/mini/pane/flag");
    deepEqual(await menuOf(page, row(page, "pc", "|")), ["New workspace", "Sort workspaces by name", "Move down"]);
    await entry(page, "Sort workspaces by name").click();
    await until(() => pc.layouts.length === 1);
    // a worktree stays under its repository
    deepEqual(pc.layouts, [{ do: "order_workspaces", workspaces: ["checkout", "stock", "refund"] }]);
    await menuOf(page, mini);
    await entry(page, "Rename…").click();
    // in the row itself, and Escape leaves the old one
    const name = page.locator(".pc").getByRole("textbox", { name: "PC name" });
    await name.fill("Shelf");
    await page.keyboard.press("Escape");
    await gone(name);
    await menuOf(page, mini);
    await entry(page, "Rename…").click();
    await name.fill("Desk");
    await page.keyboard.press("Enter");
    await until(() => pc.keeps.length === 1);
    await gone(name);
    deepEqual(pc.keeps, [["mini", "PATCH", { name: "Desk" }]]);
  } },

  "a PC is disconnected from its row, says so, and is connected again": { ...PC, async walk({ page, pc, pcs, open }) {
    const desk = pc.entities.get("pc") as Pc, mini = row(page, "pc", "/pc/mini|");
    await open("/pc/mini/pane/flag");
    await menuOf(page, mini);
    await entry(page, "Disconnect").click();
    await until(() => pc.keeps.length === 1);
    pcs.get("mini")!.off = true;
    pc.put({ ...desk, others: desk.others!.map((other) => other.id === "mini" ? { ...other, cut: true } : other) });
    await see(page.getByText("Disconnected"));
    await until(async () => (await menuOf(page, mini)).includes("Connect") || (await page.keyboard.press("Escape"), false));
    await entry(page, "Connect").click();
    await until(() => pc.keeps.length === 2);
    deepEqual(pc.keeps, [["mini", "PATCH", { enabled: false }], ["mini", "PATCH", { enabled: true }]]);
  } },

  "a PC goes up and down in the list by its menu, in every window and after a reload, one that is away keeps its place, and a new one comes last": { ...PC, async walk({ page, pc, pcs, open }) {
    // as somebody had arranged them in today's Ovis, with one that is not here now
    await page.addInitScript(`localStorage["ovis:pc-order"] ??= '["mini","gone","local"]'`);
    await open("/pane/pay");
    const other = await page.context().newPage();
    await other.goto(page.url());
    /** Beside a name it says there that its PC is still on its way. */
    const stand = async (...names: string[]): Promise<void> => {
      for (const on of [page, other]) { let now: string[] = []; await until(async () => { now = (await on.locator(".pc h3 button .truncate").allTextContents()).filter((name) => name !== "Connecting…"); return now.join("|") === names.join("|"); }).catch(() => deepEqual(now, names)); }
    };
    const goes = async (address: string, way: "up" | "down"): Promise<void> => { await menuOf(page, row(page, "pc", `${address}|`)); await entry(page, `Move ${way}`).click(); };
    const ways = async (address: string): Promise<string[]> => { const all = (await menuOf(page, row(page, "pc", `${address}|`))).filter((label) => label.startsWith("Move")); await page.keyboard.press("Escape"); await gone(menu(page)); return all; };
    await stand("맥미니", "쓰래드리퍼", "호스트해치");
    deepEqual([await ways("/pc/mini"), await ways(""), await ways("/pc/hatch")], [["Move down"], ["Move up", "Move down"], ["Move up"]]);
    await goes("/pc/mini", "down");
    await stand("쓰래드리퍼", "맥미니", "호스트해치");
    await goes("/pc/hatch", "up");
    await stand("쓰래드리퍼", "호스트해치", "맥미니");
    // the one that was away is back where it stood, and one that nobody has seen before is the last
    const desk = pc.entities.get("pc") as Pc;
    for (const id of ["gone", "spare"]) pcs.set(id, pcs.get("mini")!);
    pc.put({ ...desk, others: [{ id: "spare", name: "새 PC" }, ...desk.others!, { id: "gone", name: "노트북" }] });
    await stand("노트북", "쓰래드리퍼", "호스트해치", "맥미니", "새 PC");
    await page.reload();
    await stand("노트북", "쓰래드리퍼", "호스트해치", "맥미니", "새 PC");
    // this device alone has that order
    deepEqual(pc.keeps, []);
  } },

  "a PC is hidden from its row, nobody stays at it, and it is shown again by today's Ovis": { ...PC, async walk({ page, open }) {
    const mini = row(page, "pc", "/pc/mini|");
    await open("/pc/mini/pane/flag");
    await menuOf(page, mini);
    await entry(page, "Hide on this device").click();
    await gone(mini);
    // nor is one led back to it as what was looked at last
    await stands(page, "/pane/pay/terminal");
    await page.reload();
    await see(row(page, "pc", "/pc/hatch|"));
    equal(await mini.count(), 0);
    // today's Ovis has PCs of its own in what is kept; there, or in another tab, one is shown again
    await page.evaluate("localStorage.setItem('ovis:hidden-pcs', '[\"shell-pc-1\"]'); dispatchEvent(new Event('pageshow'))");
    await see(mini);
  } },

  "whoever removes the PC they look at goes on to what they looked at before, once it is gone from the list": { ...PC, async walk({ page, pc, open }) {
    const hatch = row(page, "pc", "/pc/hatch|"), went: string[] = [];
    await open("/pane/count/terminal");
    await see(hatch);
    // the page notes what is looked at a moment after it stands there, and that is where it goes later
    await until(() => page.evaluate<boolean>(`(localStorage.getItem("ovis:next-viewed") ?? "").includes("|count")`));
    await open("/pc/hatch/pane/copy/terminal");
    page.on("framenavigated", (frame) => { went.push(new URL(frame.url()).pathname); });
    await removes(page, hatch);
    await until(() => pc.keeps.length === 1);
    deepEqual(pc.keeps, [["hatch", "DELETE", null]]);
    // which is a moment later, and until then nobody is led anywhere
    await Bun.sleep(300);
    deepEqual(went, []);
    without(pc, "hatch");
    await gone(hatch);
    await stands(page, "/pane/count/terminal");
    // who opens it later, as from an alert, is told, and by what is so: the PC is gone, whatever its terminals do
    await page.evaluate("document.body.append(Object.assign(document.createElement('a'), { id: 'to', href: '/pc/hatch/pane/copy/terminal' })); document.getElementById('to').click()");
    await see(page.getByText("This link's PC is not set up here."));
    await stands(page, "/pc/hatch/pane/copy/terminal");
  } },

  "a PC that is hidden on a phone takes the pane behind the list with it": { ...PC, size: { width: 390, height: 800 }, async walk({ page, open }) {
    const mini = row(page, "pc", "/pc/mini|");
    await open("/pc/mini/pane/flag/terminal");
    await remembers(page, "/pc/mini/pane/flag/terminal");
    await page.evaluate("localStorage.setItem('ovis:hidden-pcs', '[\"shell-pc-1\"]')");
    await openList(page, open);
    await menuOf(page, mini);
    await entry(page, "Hide on this device").click();
    await gone(mini);
    equal(await page.evaluate("localStorage.getItem('ovis:hidden-pcs')"), '["shell-pc-1","mini"]');
    equal(await page.evaluate("localStorage.getItem('ovis:next-last')"), null);
  } },

  "the list of a phone stays a drawer as the worktree behind it is deleted, and what was looked at before that is under it (#8950)": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    withTrees(pc);
    const list = page.locator(".list"), path = (): string => new URL(page.url()).pathname, width = async (): Promise<number> => (await list.boundingBox())?.width ?? 0, all = page.viewportSize()!.width;
    await open("/pane/pay");
    await see(page.locator("a.back").first());
    await open("/pane/refund");
    await tap(page.locator("a.back").first());
    await until(async () => await list.isVisible() && await width() > 0);
    ok(await width() < all);
    await tap(list.getByRole("button", { name: /^Actions for 환불 화면/ }).first());
    await tap(page.getByRole("dialog").getByRole("button", { name: "Delete worktree checkout…", exact: true }));
    await tap(asks(page).getByRole("button", { name: "Delete", exact: true }));
    await gone(asks(page));
    await gone(list.getByText("환불 화면"));
    equal(path(), "/");
    await Bun.sleep(300);
    ok(await width() < all, `The list takes ${await width()} of ${all} px`);
    await page.touchscreen.tap(all - 10, 500);
    await until(() => path().startsWith("/pane/pay"));
    await gone(list);
  } },

  "a PC that is removed on a phone takes the pane behind the list with it, also from who has closed the list": { ...PC, size: { width: 390, height: 800 }, async walk({ page, pc, open }) {
    const hatch = row(page, "pc", "/pc/hatch|"), desk = pc.entities.get("pc") as Pc;
    for (const closes of [false, true]) {
      pc.put(desk);
      await open("/pc/hatch/pane/copy/terminal");
      await remembers(page, "/pc/hatch/pane/copy/terminal");
      await openList(page, open);
      await removes(page, hatch);
      if (closes) { await page.mouse.click(380, 500); await stands(page, "/pc/hatch/pane/copy/terminal"); }
      without(pc, "hatch");
      await stands(page, "/");
      await gone(hatch);
      await remembers(page, null);
      equal(await page.getByText("This terminal is not open any more.").count(), 0);
    }
  } },

  "a workspace is drawn to another place in the list, with its worktrees": { ...PC, async walk(walk) {
    const { page, pc } = walk, { line, shows, orders, draw } = await toOrder(walk);
    await draw("tools", "checkout", .1);
    await see(page.locator("li[data-line=before]").filter({ has: line("checkout") }));
    // Escape leaves it where it was, and so does letting go of it on the screen, which only shows it
    await page.keyboard.press("Escape");
    await until(async () => await page.locator("[data-line], [data-drawn]").count() === 0);
    await page.mouse.up();
    await draw("tools", "checkout", .1);
    await page.mouse.move(700, 400);
    await page.mouse.up();
    deepEqual(pc.layouts, []);
    await draw("tools", "checkout", .1);
    await page.mouse.up();
    await shows("tools checkout stock refund blog");
    // its worktrees go along, and they go only among themselves
    await draw("checkout", "blog", .9);
    await see(page.locator("li[data-line=after]").filter({ has: line("blog") }));
    await page.mouse.up();
    await shows("tools blog checkout stock refund");
    await draw("stock", "tools", .1);
    equal(await page.locator("[data-line]").count(), 0);
    await page.mouse.up();
    await draw("refund", "stock", .1);
    await page.mouse.up();
    await shows("tools blog checkout refund stock");
    // it was not opened with that
    ok(page.url().endsWith("/pane/pay"));
    await until(() => pc.layouts.length === 3);
    deepEqual(orders(), ["tools checkout stock refund blog", "tools blog checkout stock refund", "tools blog checkout refund stock"]);
  } },

  "what is drawn in the list goes with the pointer as one small row, shows where it would come, and goes back where it cannot stay": { ...PC, async walk(walk) {
    const { page, pc } = walk, { line, shows, orders, draw } = await toOrder(walk), lifted = page.locator("[data-lifted]"), at = async (): Promise<{ x: number; y: number }> => (await lifted.boundingBox())!;
    await draw("checkout", "tools", .9);
    // with how many stand under it, which stay where they are
    equal((await lifted.textContent())!.trim(), "checkout-api+2");
    ok(await line("stock").isVisible() && await line("refund").isVisible());
    await see(page.locator("li[data-line=after]").filter({ has: line("tools") }));
    await until(async () => await lifted.evaluate((one) => one.getAnimations().length) === 0);
    const [x, y] = await middle(line("blog"));
    await page.mouse.move(x, y);
    const first = await at();
    await page.mouse.move(x + 20, y + 5);
    const then = await at();
    deepEqual([Math.round(then.x - first.x), Math.round(then.y - first.y)], [20, 5]);
    // what the others do meanwhile takes nothing from under it
    pc.change("refund", { agent: null });
    pc.change("retry", { agent: null });
    await Bun.sleep(300);
    deepEqual(await at(), then);
    await page.keyboard.press("Escape");
    await settled(page);
    await page.mouse.up();
    // a worktree goes nowhere but among its own
    await draw("stock", "tools", .9);
    await until(async () => await lifted.evaluate((one) => getComputedStyle(one).opacity) === "0.55");
    equal(await page.locator("[data-line]").count(), 0);
    await page.mouse.up();
    await settled(page);
    deepEqual(pc.layouts, []);
    // the PC takes its time, and then refuses: until then it stands there, and goes back by itself
    pc.delayMs = 700;
    pc.refuses = "herdr is gone";
    await draw("tools", "checkout", .1);
    await page.mouse.up();
    await shows("tools checkout stock refund blog");
    await see(page.getByRole("alert").getByText(/herdr is gone/));
    await shows("checkout stock refund blog tools");
    await settled(page);
    pc.delayMs = 0;
    pc.refuses = null;
    // who wants less to move sees it stand there at once
    await page.emulateMedia({ reducedMotion: "reduce" });
    await draw("tools", "checkout", .1);
    await page.mouse.up();
    await shows("tools checkout stock refund blog");
    await gone(lifted);
    await until(() => orders().at(-1) === "tools checkout stock refund blog");
    // none of it opened a row, and a click still does
    equal(new URL(page.url()).pathname, "/pane/pay");
    await line("blog").click();
    await until(() => page.url().includes("blog"));
  } },

  "a window that loses the focus while a row is drawn, and never hears of the release, opens the next one that is clicked": { ...PC, async walk(walk) {
    const { page, pc } = walk, { line, draw } = await toOrder(walk);
    await page.evaluate("window.addEventListener('pointerup', (event) => event.stopImmediatePropagation(), { capture: true, once: true })");
    await draw("tools", "checkout", .1);
    await see(page.locator("li[data-line=before]").filter({ has: line("checkout") }));
    await page.evaluate("window.dispatchEvent(new Event('blur'))");
    await settled(page);
    await page.mouse.up();
    equal(new URL(page.url()).pathname, "/pane/pay");
    await line("blog").click();
    await until(() => page.url().includes("blog"));
    deepEqual(pc.layouts, []);
  } },

  "a finger that has rested on a row draws it to another place, and one that goes at once scrolls the list": { async walk(walk) {
    const { page, pc } = walk, { now, all, chromium, line, scrolled, sheet, goes } = await byFinger(walk);
    const { y, height } = (await line("tools").boundingBox())!, was = await scrolled();
    await goes("blog", 650, y + height * .9);
    await until(() => pc.layouts.length === 1);
    deepEqual(pc.layouts, [{ do: "order_workspaces", workspaces: all.map((id) => id === "blog" ? "tools" : id === "tools" ? "blog" : id) }]);
    await settled(page);
    // with that nothing was scrolled, opened or asked for
    equal(await scrolled(), was);
    equal(await sheet.count(), 0);
    equal(new URL(page.url()).pathname, "/");
    // at the lower end of what is seen the list goes along, to the last of them and no further
    const low = await line("blog").evaluate((one) => { const scrolls = one.closest(".scrolls")!; scrolls.scrollTop = 0; return scrolls.getBoundingClientRect().bottom; });
    await Bun.sleep(100);
    await goes("checkout", 650, low - 12, 2500);
    await until(() => pc.layouts.length === 2);
    equal(now().workspaces.filter((id) => !["stock", "refund"].includes(id)).at(-1), "checkout");
    ok(await scrolled() > 0);
    await settled(page);
    await line("blog").scrollIntoViewIfNeeded();
    await Bun.sleep(100);
    const seen = await scrolled();
    // one that goes at once scrolls, which only Chromium does for a script
    const [, from] = await middle(line("blog"));
    await goes("blog", 0, from + (seen > 0 ? 150 : -150));
    await Bun.sleep(300);
    equal(pc.layouts.length, 2);
    equal(await page.locator("[data-lifted], [data-drawn]").count(), 0);
    if (chromium) ok(await scrolled() !== seen);
    // and one that only rests has the menu, as ever
    await line("blog").scrollIntoViewIfNeeded();
    await Bun.sleep(100);
    await rest(page, line("blog"), 700);
    await see(sheet.getByRole("button", { name: "Rename workspace" }));
    await gone(page.locator("[data-lifted]"));
    equal(new URL(page.url()).pathname, "/");
    await sheet.getByRole("button", { name: "Cancel" }).click();
    await gone(sheet);
    await tap(line("blog"));
    await until(() => page.url().includes("blog"));
  } },

  "a row that a finger draws goes back where the page may not hear of the finger any more, and the next tap opens a row": { async walk(walk) {
    const { page, pc } = walk, { now, all, line, goes } = await byFinger(walk);
    const { height } = (await line("tools").boundingBox())!;
    // Escape puts it back, and so does what may keep the page from hearing of the finger; to lift it later does nothing more
    const asides: Record<string, () => Promise<void>> = {
      escape: () => page.keyboard.press("Escape"),
      blur: () => page.evaluate("window.dispatchEvent(new Event('blur'))"),
      pagehide: () => page.evaluate("window.dispatchEvent(new Event('pagehide'))"),
      hidden: () => page.evaluate("Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true }); document.dispatchEvent(new Event('visibilitychange')); delete document.visibilityState"),
      second: () => page.evaluate("document.body.dispatchEvent(Object.assign(new Event('touchstart', { bubbles: true }), { touches: [{}, {}] }))"),
    };
    for (const aside of Object.values(asides)) {
      const lifts = goes("docs", 650, (await line("blog").boundingBox())!.y + height * .9, 1500);
      await see(page.locator("li[data-line=before]").filter({ has: line("tools") }));
      await aside();
      await lifts;
      await Bun.sleep(200);
      await settled(page);
      deepEqual(pc.layouts, []);
      equal(await page.getByRole("button", { name: "Rename workspace" }).count(), 0);
      equal(new URL(page.url()).pathname, "/");
    }
    // and it is over where the row itself is taken away
    const lifts = goes("docs", 650, (await line("blog").boundingBox())!.y + height * .9, 1500);
    await see(page.locator("li[data-line=before]").filter({ has: line("tools") }));
    pc.put({ ...now(), workspaces: all.filter((id) => id !== "docs") });
    await gone(line("docs"));
    await lifts;
    await settled(page);
    deepEqual(pc.layouts, []);
    await tap(line("blog"));
    await until(() => page.url().includes("blog"));
  } },

  "a workspace goes to another place by the keys and by its menu, and says why where it was not done": { ...PC, async walk(walk) {
    const { page, pc } = walk, { now, line, shows, orders, told } = await toOrder(walk);
    pc.put({ ...now(), workspaces: ["tools", "blog", "checkout", "refund", "stock"] });
    await shows("tools blog checkout refund stock");
    // by the keys it stands there at once, also where the PC takes its time to tell it, and has the keys still
    told.answers = false;
    await line("blog").focus();
    await page.keyboard.press("Alt+ArrowUp");
    await shows("blog tools checkout refund stock");
    await page.keyboard.press("Alt+ArrowDown");
    await page.keyboard.press("Alt+ArrowDown");
    await shows("tools checkout refund stock blog");
    ok(await line("blog").evaluate((row) => row === document.activeElement));
    await until(() => pc.layouts.length === 3);
    deepEqual(orders(), ["blog tools checkout refund stock", "tools blog checkout refund stock", "tools checkout refund stock blog"]);
    // where it was not done it says why, and stands where it was
    told.answers = true;
    pc.put({ ...now(), workspaces: ["tools", "checkout", "refund", "stock", "blog"] });
    deepEqual((await menuOf(page, line("tools"))).slice(0, 2), ["Pin workspace", "Rename workspace"]);
    await page.keyboard.press("Escape");
    pc.refuses = "herdr is gone";
    await line("blog").focus();
    await page.keyboard.press("Alt+ArrowUp");
    await see(page.getByRole("alert").getByText(/herdr is gone/));
    await shows("tools checkout refund stock blog");
    pc.refuses = null;
  } },

  "the pinned workspaces go among each other, and the PC that has their pins is told": { ...PC, async walk(walk) {
    const { page, pc } = walk, { now, line, shows, draw } = await toOrder(walk);
    pc.put({ ...now(), workspaces: ["tools", "blog", "checkout", "refund", "stock"] });
    await shows("tools blog checkout refund stock");
    const pin = (id: string) => ({ kind: "workspace" as const, id }), keeps = pc.layouts.length;
    pc.put({ ...now(), pins: [pin("blog"), { kind: "pane", id: "flag", pc: "mini" }, pin("stock"), pin("tools")] });
    await shows("blog stock tools checkout refund");
    await draw("tools", "blog", .1);
    await page.mouse.up();
    await shows("tools blog stock checkout refund");
    await line("tools").focus();
    await page.keyboard.press("Alt+ArrowDown");
    await shows("blog tools stock checkout refund");
    await until(() => (now().pins ?? []).map(({ id }) => id).join(" ") === "blog flag tools stock");
    equal(pc.layouts.length, keeps);
    // what is looked for stands as it was found
    await page.getByRole("searchbox").fill("o");
    await shows("blog tools stock checkout refund");
    await line("tools").focus();
    await page.keyboard.press("Alt+ArrowDown");
    await draw("tools", "blog", .1);
    await settles(page);
    equal(await page.locator("[data-line]").count(), 0);
    await page.mouse.up();
    deepEqual((now().pins ?? []).map(({ id }) => id), ["blog", "flag", "tools", "stock"]);
  } },

  "a workspace and an agent are pinned from their row and stand first, one of another PC too, until they are not": { ...PC, async walk({ page, pc, open }) {
    const pins = () => (pc.entities.get("pc") as Pc).pins, agents = page.locator(".agents"), pinned = agents.getByRole("region", { name: "Pinned" }).locator(".title");
    const shows = async (names: Locator, wanted: string[]): Promise<void> => { await until(async () => (await names.allTextContents()).slice(0, wanted.length).join() === wanted.join()); };
    pc.put({ ...pc.entities.get("pc") as Pc, pins: [] });
    pc.change("count", { parent: "retry" });
    await open("/pane/pay");
    const pick = async (kind: string, id: string, does: string): Promise<void> => { equal((await menuOf(page, row(page, kind, id)))[0], does); await entry(page, does).click(); };
    await pick("agent", "/pc/mini|flag", "Pin agent");
    await shows(pinned, ["--retry 옵션"]);
    // its helper goes along, and nobody stands there twice
    await pick("agent", "|retry", "Pin agent");
    await shows(pinned, ["--retry 옵션", "재시도 테스트", "재고 세기"]);
    equal(await agents.getByText("재시도 테스트").count(), 1);
    // a worktree stands by itself, a workspace with those that are left
    await pick("workspace", "|stock", "Pin workspace");
    await pick("workspace", "|checkout", "Pin workspace");
    const list = page.locator(".pc").first();
    await shows(list.locator(".title"), ["brave-valley", "checkout-api", "환불 화면"]);
    await until(async () => await list.getByRole("img", { name: "Pinned" }).count() === 2);
    deepEqual(pins(), [{ kind: "pane", id: "flag", pc: "mini" }, { kind: "pane", id: "retry" }, { kind: "workspace", id: "stock" }, { kind: "workspace", id: "checkout" }]);
    await page.evaluate("localStorage.setItem('ovis:next-agent-order', JSON.stringify({ by: 'workspace' }))");
    await page.reload();
    await shows(pinned, ["--retry 옵션", "재시도 테스트", "재고 세기"]);
    await see(pinned.first().locator("..").getByText("cli-tools"));
    await pick("agent", "/pc/mini|flag", "Unpin agent");
    await shows(pinned, ["재시도 테스트", "재고 세기"]);
    await see(agents.getByRole("region", { name: "cli-tools" }).getByText("--retry 옵션"));
    await pick("workspace", "|checkout", "Unpin workspace");
    await until(async () => await list.getByRole("img", { name: "Pinned" }).count() === 1);
    // a lock stands by itself, and is no pin
    pc.put({ ...pc.entities.get("pc") as Pc, pins: [] });
    pc.change("retry", { locked: true });
    await until(async () => await list.getByRole("img", { name: "Pinned" }).count() === 0);
    deepEqual((await menuOf(page, row(page, "agent", "|retry"))).slice(0, 3), ["Pin agent", "Unlock agent", "Mute alerts"]);
  } },

  "a link in a chat has a menu of its own, and that of the pane is beside it": { ...PC, async walk({ page, open }) {
    await open("/pane/pay");
    const link = page.locator(".scroller a[href*=\"/file/\"]").first();
    ok((await menuOf(page, page.getByRole("log").getByText("원인은 재시도였습니다."))).includes("Rename pane"));
    await page.keyboard.press("Escape");
    await gone(menu(page));
    deepEqual(await menuOf(page, link), ["Open link", "Copy link"]);
    await entry(page, "Open link").click();
    await see(page.locator("[data-box]"));
  } },

  "a finger that rests on a row has its menu and does not open the row, and one that scrolls or taps has none": { async walk({ page, pc, open }) {
    await open("/");
    const checkout = row(page, "workspace", "|checkout"), sheet = page.getByRole("dialog", { name: "checkout-api" });
    await come(page);
    await rest(page, checkout, 700);
    await see(sheet.getByRole("button", { name: "Close group" }));
    equal(new URL(page.url()).pathname, "/");
    await tap(sheet.getByRole("button", { name: "Cancel" }));
    await gone(sheet);
    await rest(page, checkout, 700, 40);
    equal(await sheet.count(), 0);
    await tap(checkout);
    await until(() => page.url().includes("/pane/pay"));
    const tab = row(page, "tab", "export-tab"), tabs = page.getByRole("dialog", { name: "내보내기 버튼" });
    await rest(page, tab, 700);
    await tap(tabs.getByRole("button", { name: "Rename tab" }));
    const name = page.getByRole("textbox", { name: "Tab name" });
    await name.fill("Export");
    await tap(page.getByRole("button", { name: "Save" }));
    await until(() => pc.layouts.length === 1);
    deepEqual(pc.layouts, [{ do: "name_tab", tab: "export-tab", name: "Export" }]);
    ok(page.url().includes("/pane/pay"));
  } },

  "nothing can be marked while the finger that asked for a menu still rests, as the menu lies under it": { async walk({ page, open }) {
    await open("/");
    const marks = (): Promise<string> => page.evaluate("getComputedStyle(document.body).webkitUserSelect"), sheet = page.getByRole("dialog", { name: "checkout-api" });
    await come(page);
    const usual = await marks(), rests = rest(page, row(page, "workspace", "|checkout"), 1500);
    await see(sheet);
    equal(await marks(), "none");
    await rests;
    equal(await marks(), usual);
    // a row that is taken away meanwhile hears the end of the finger alone
    await page.keyboard.press("Escape");
    await gone(sheet);
    const again = rest(page, row(page, "workspace", "|checkout"), 1500);
    await see(sheet);
    await row(page, "workspace", "|checkout").evaluate((gone) => gone.remove());
    await again;
    equal(await marks(), usual);
  } },

  "Escape in the field for a name leaves the old one at once, also while the pointer rests on the pull requests of another row (#8960)": { ...PC, async walk({ page, pc, open }) {
    const written = page.locator(".list").getByRole("textbox", { name: "Workspace name" }), card = page.getByRole("link", { name: /^#471 / });
    await open("/pane/pay/terminal");
    await menuOf(page, row(page, "workspace", "|checkout"));
    await entry(page, "Rename workspace").click();
    await until(() => written.evaluate((field) => field === document.activeElement));
    await written.fill("till");
    await row(page, "workspace", "|stock").locator("small").hover();
    await see(card);
    await page.keyboard.press("Escape");
    await gone(written);
    await gone(card);
    // the name is as it was, and the PC was asked for no other one
    await see(row(page, "workspace", "|checkout").getByText("checkout-api"));
    deepEqual(pc.layouts, []);
  } },

  "a pointer that rests on the mark of the pull requests sees each of them, and a press on it lists them": { ...PC, async walk({ page, open }) {
    await open("/pane/refund");
    const mark = row(page, "workspace", "|checkout").locator("small"), foot = page.locator("main footer"), link = (name: string): Locator => page.getByRole("link", { name, exact: true });
    const running = link("#484 Same key, same answer Checks are running"), merged = link("#479 A retry waits longer each time Merged"), fails = link("#482 A page for refunds Checks fail");
    const leaves = async (): Promise<void> => { await page.mouse.move(800, 300, { steps: 4 }); await gone(merged); };
    // the browser's own hint says how they stand until the card has come, and covers it no more then
    await until(async () => await mark.getAttribute("title") === "");
    await mark.hover();
    await see(running);
    equal(await merged.getAttribute("href"), "https://github.com/me/shop/pull/479");
    // it is beside the mark, and stays while the pointer goes over to it
    const { x, width } = (await mark.boundingBox())!, at = (await merged.boundingBox())!;
    ok(at.x > x + width);
    await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2, { steps: 10 });
    await Bun.sleep(400);
    // a press shows one here, and nothing is left over that
    await merged.click();
    await see(page.getByRole("dialog", { name: "Pull request #479" }));
    equal(await merged.count(), 0);
    await out(page);
    // the mark itself lists those of its workspace, which stays where it was
    await mark.hover();
    await see(merged);
    await mark.click();
    const all = page.getByRole("dialog", { name: "Pull requests · checkout-api" });
    await see(all.getByRole("button", { name: /A retry waits longer each time/ }));
    await until(async () => await merged.count() === 0);
    ok(page.url().endsWith("/pane/refund"));
    // from there one is a step to its worktree
    await all.getByRole("link", { name: "Open worktree" }).first().click();
    await until(() => page.url().includes("/pane/pay"));
    await gone(all);
    // at the foot it is a button: a press lists them where the card was, also long after that has come, and they stay until the next one
    const several = foot.getByRole("button", { name: "2 pull requests, first: Checks are running" });
    await several.hover();
    await see(merged);
    await leaves();
    await several.hover();
    await see(merged);
    await Bun.sleep(700);
    await several.click();
    await has(running);
    await page.mouse.move(800, 300, { steps: 4 });
    await several.hover();
    await Bun.sleep(400);
    equal(await merged.count(), 1);
    await several.click();
    await gone(merged);
    // so does a key, also under a pointer that rests there, and Escape gives the keyboard back
    await leaves();
    await several.hover();
    await see(merged);
    await page.evaluate(() => {
      const state = { max: 0 };
      const watch = new MutationObserver(() => { state.max = Math.max(state.max, document.querySelectorAll('a[href="https://github.com/me/shop/pull/484"]').length); });
      watch.observe(document.body, { childList: true, subtree: true });
      Object.assign(globalThis, { pullOverlap: () => { watch.disconnect(); return state.max; } });
    });
    await several.press("Enter");
    await has(running);
    equal(await page.evaluate<number>("pullOverlap()"), 1);
    await page.keyboard.press("Escape");
    await gone(merged);
    await has(several);
    // a press in a web page beside them closes them too, which that page keeps for itself
    await page.setViewportSize({ width: 1500, height: 800 });
    await page.context().route("http://localhost:4173/", (route) => route.fulfill({ contentType: "text/html", body: "<title>Shop</title>" }));
    await open(`/pane/pay/web/${encodeURIComponent("http://localhost:4173/")}`);
    await see(page.locator("iframe"));
    const beside = (await page.locator("iframe").boundingBox())!;
    await several.click();
    await has(running);
    await page.mouse.click(beside.x + beside.width - 60, beside.y + 120);
    await gone(merged);
    // one is a link there, and shows more of itself where the keyboard goes to it
    await open("/pane/refund");
    const one = foot.getByRole("link", { name: "#482 Checks fail" });
    await until(async () => await one.getAttribute("title") === "");
    await page.keyboard.press("Shift");
    await one.focus();
    await see(fails);
    await page.keyboard.press("Escape");
    await gone(fails);
  } },

  "Escape closes the card of the pull requests and stops no agent, and in a terminal it is the program's": { ...PC, async walk({ page, pc, open }) {
    const mark = row(page, "workspace", "|checkout").locator("small"), merged = page.getByRole("link", { name: /^#479/ }), terminal = pc.terminal("pay");
    const rests = async (): Promise<void> => { await until(async () => await mark.getAttribute("title") === ""); await mark.hover(); await see(merged); };
    pc.gone("question:q1");
    pc.change("pay", { status: "working" });
    await open("/pane/pay");
    await page.locator(".composer textarea").fill("and also");
    await rests();
    await page.keyboard.press("Escape");
    await gone(merged);
    await Bun.sleep(300);
    deepEqual(pc.typed, []);
    // the next one is for the agent
    await page.keyboard.press("Escape");
    await until(() => pc.typed.length === 1);
    await open("/pane/pay/terminal");
    await page.locator("section.terminal").click();
    await rests();
    await page.keyboard.press("Escape");
    await until(() => terminal.typed === "\x1b");
    ok(await merged.isVisible());
  } },

  "a press on the mark of the pull requests before their card has come lists them, and they stay": { ...PC, async walk({ page, pc, open }) {
    const comes = pc.hold(/\/pull-card-/), merged = page.getByRole("link", { name: "#479 A retry waits longer each time Merged", exact: true });
    // the page is not all there before that is
    const opened = open("/pane/pay");
    await page.locator("main footer").getByRole("button", { name: "2 pull requests, first: Checks are running" }).click();
    comes();
    await opened;
    await see(merged);
    await page.mouse.move(800, 300, { steps: 4 });
    await Bun.sleep(400);
    ok(await merged.isVisible());
  } },

  "the keyboard stays at the link of a pull request when its card comes": { ...PC, async walk({ page, pc, open }) {
    const comes = pc.hold(/\/pull-card-/), opened = open("/pane/refund"), box = page.locator(".composer textarea");
    const one = page.locator("main footer").getByRole("link", { name: "#482 Checks fail" }), told = await one.getAttribute("title");
    // the box takes it when it comes
    await has(box);
    await one.focus();
    comes();
    await opened;
    await until(async () => await row(page, "workspace", "|checkout").locator("small").getAttribute("title") === "");
    await has(one);
    equal(await one.getAttribute("title"), told);
    // it has its card as soon as the keyboard was elsewhere, by no Tab: in Safari that passes links by
    await page.keyboard.press("Shift");
    await box.focus();
    await until(async () => await one.getAttribute("title") === "");
    await one.focus();
    await see(page.getByRole("link", { name: "#482 A page for refunds Checks fail", exact: true }));
  } },

  "terminals that are in no workspace have no button for a menu that would have nothing": { ...PC, async walk({ page, pc, open }) {
    for (const id of ["blog", "tools"]) pc.put({ kind: "workspace", id, name: id, panes: [`${id}-p`], tabs: [`${id}-tab`], folder: "/home/me", ...id === "tools" && { loose: true as const } }, { ...pc.entities.get("pane:export") as Pane, id: `${id}-p`, title: id, agent: null }, { kind: "tab", id: `${id}-tab`, name: null, shape: { pane: `${id}-p` }, alone: null });
    pc.put({ ...pc.entities.get("pc") as Pc, workspaces: [...(pc.entities.get("pc") as Pc).workspaces, "blog", "tools"] });
    await open("/pane/pay");
    await come(page);
    await see(row(page, "workspace", "|tools"));
    await until(async () => await page.locator(`button[data-asks][data-menu="workspace:|blog"]`).count() === 1);
    equal(await page.locator(`button[data-asks][data-menu="workspace:|tools"]`).count(), 0);
  } },

  "on a phone the number of a pull request is whole in every row, and the name before it gets shorter": { async walk({ page, pc, open }) {
    marked(pc);
    await openList(page, open);
    await page.setViewportSize({ width: 430, height: 844 });
    const { cut, alone, least } = await marksIn(page, Array.from({ length: 111 * 3 }, (_, i) => 320 + i / 3));
    deepEqual([cut, alone], [[], 0]);
    // and one still reads whose it is
    ok(least > 40, `${least} px of a name`);
  } },

  "under a mouse the number of a pull request is whole or not there, however wide the list is and however long the name": { ...PC, async walk({ page, pc, open }) {
    marked(pc);
    await open("/pane/pay");
    // by parts of a pixel too: letters are as wide as such on many screens, and there the row was too small by less than one
    const { cut, alone, whole } = await marksIn(page, Array.from({ length: 181 * 3 }, (_, i) => 240 + i / 3));
    deepEqual(cut, []);
    ok(alone > 100 && whole > 100, `${alone} without and ${whole} with it`);
  } },

  "a finger on the mark of a pull request opens it: how it stands, what failed first with the end of its log, and its worktree": { async walk({ page, pc, open }) {
    pc.pulls.set("pr 482", { title: "A page for <b>refunds</b>", author: "mina", state: "open", draft: false, head_ref: "feat/refund-page", base_ref: "main", checks: [{ name: "unit", workflow: "CI", state: "fail", url: "https://github.com/me/shop/actions/runs/1/job/7", job_id: "7" }, { name: "lint", workflow: "CI", state: "pass", url: null, job_id: null }] });
    pc.pulls.set("pr/log 7", { job_id: "7", text: "expected 3\n<img src=x onerror=alert(1)>\n1 fail", truncated: true });
    await open("/");
    await come(page);
    await tap(row(page, "workspace", "|refund").locator("small"));
    const one = page.getByRole("dialog", { name: "Pull request #482" });
    // what GitHub has is a text, and no page
    await see(one.getByText("A page for <b>refunds</b>"));
    await see(one.getByText("feat/refund-page → main"));
    await see(one.getByText("by @mina"));
    await until(async () => await one.getByLabel("End of the log of unit").textContent() === "expected 3\n<img src=x onerror=alert(1)>\n1 fail");
    deepEqual(await one.getByRole("img").evaluateAll((signs) => signs.map((sign) => sign.getAttribute("aria-label"))), ["Failed", "Passed"]);
    equal(await one.getByRole("link", { name: "Open on GitHub", exact: true }).getAttribute("href"), "https://github.com/me/shop/pull/482");
    ok(pc.pullsAsked[0]!.includes("pane_id=refund") && pc.pullsAsked[0]!.includes("pr_repo=me%2Fshop"));
    // read again is anew, of what the PC kept too, and with the log
    const logs = (): number => pc.pullsAsked.filter((asked) => asked.startsWith("pr/log")).length, before = logs();
    pc.pulls.set("pr/log 7", { job_id: "7", text: "expected 4", truncated: false });
    await tap(one.getByRole("button", { name: "Read again" }));
    await see(one.getByText("expected 4"));
    deepEqual([logs(), pc.pullsAsked.filter((asked) => asked.startsWith("pr?") && asked.includes("refresh=1")).length], [before + 1, 1]);
    // a phone's back closes it, and leaves the list
    await page.goBack();
    await gone(one);
    await see(row(page, "workspace", "|refund"));
    await tap(row(page, "workspace", "|refund").locator("small"));
    await tap(one.getByRole("link", { name: "Open worktree" }));
    await stands(page, "/pane/refund");
    await gone(one);
    // there it is in the menu of the screen
    await tap(page.locator("main > header").getByRole("button", { name: "More", exact: true }));
    await tap(page.getByRole("dialog", { name: "More" }).getByRole("button", { name: /^#482 A page for refunds/ }));
    await see(one);
    await page.goBack();
    await gone(one);
    // among several each is one step in, and back leads out of it first
    await tap(page.getByRole("link", { name: /^Back/ }));
    await tap(row(page, "workspace", "|checkout").locator("small"));
    const all = page.getByRole("dialog", { name: "Pull requests · checkout-api" });
    await tap(all.getByRole("button", { name: /A retry waits longer each time/ }));
    // the PC of a way has gh signed out for whatever it was not told
    await see(page.getByRole("alert").filter({ hasText: "gh on this PC is not signed in to GitHub." }));
    await see(page.getByRole("link", { name: "GitHub in the settings" }));
    await page.goBack();
    await see(all);
    await page.goBack();
    await gone(all);
  } },

  "what somebody said of a pull request, and the log of a check that failed, go into the message box of its agent, and out with nobody's press but there": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const comment = { path: "src/refund.ts", line: 41, outdated: false, author: "joon", body: "This rounds twice.\n<img src=x onerror=alert(1)>", comments: 2, url: "https://github.com/me/shop/pull/482#discussion_r1" };
    pc.pulls.set("pr 482", { number: 482, title: "Refund button for paid orders", author: "mina", url: "https://github.com/me/shop/pull/482", state: "open", draft: false, head_ref: "refund-page", base_ref: "main", head_oid: "a".repeat(40), merge_state: "blocked", merge_queue: false, mergeable: false, merge_method: "squash", threads_truncated: false,
      checks: [{ name: "unit", workflow: "CI", state: "fail", url: "https://github.com/me/shop/actions/runs/1/job/7", job_id: "7" }, { name: "lint", workflow: "CI", state: "pass", url: null, job_id: null }], threads: [comment, { ...comment, path: "src/button.tsx", line: null, outdated: true, author: null, body: "Keep it off", comments: 1, url: null }] });
    pc.pulls.set("pr/log 7", { job_id: "7", text: "expected 3\n```\n1 fail", truncated: true });
    await open("/pane/refund/chat");
    const field = page.locator(".composer textarea"), one = page.getByRole("dialog", { name: "Pull request #482" }), said = (): Promise<string> => field.inputValue();
    await field.fill("Look at this:");
    await come(page);
    await row(page, "workspace", "|refund").locator("small").click();
    // what GitHub has is a text, and no page
    await see(one.getByText("<img src=x onerror=alert(1)>"));
    await see(one.getByText("1 more on GitHub"));
    await see(one.getByText("Outdated"));
    await see(one.getByText("Required checks or reviews have not passed yet."));
    equal(await one.getByRole("button", { name: "Squash and merge" }).isDisabled(), true);
    const sends = one.getByRole("button", { name: /^Put it into the message box of / });
    equal(await sends.count(), 3);
    await sends.nth(1).click();
    await see(one.getByText(/^In the message box of .+ Look at it there, then press Send\./));
    equal(await said(), "Look at this:\n\nReview comment on src/refund.ts:41 in pull request #482 from @joon (https://github.com/me/shop/pull/482#discussion_r1):\n\n> This rounds twice.\n> <img src=x onerror=alert(1)>");
    await sends.first().click();
    await until(async () => (await said()).includes("The check"));
    // in a fence that nothing in the log closes
    ok((await said()).endsWith('The check "CI / unit" failed on pull request #482 (https://github.com/me/shop/actions/runs/1/job/7).\nThe last lines of its log:\n\n````\nexpected 3\n```\n1 fail\n````'), await said());
    // without its log it goes all the same, and that is said
    pc.pulls.delete("pr/log 7");
    await sends.first().click();
    await see(one.getByText(/without its log, which could not be read\./));
    deepEqual([pc.typed, pc.merged], [[], []]);
    await one.getByRole("link", { name: "Show it" }).first().click();
    await gone(one);
    await stands(page, "/pane/refund");
    // nor behind a command, which would run it
    await field.fill("/compact");
    await row(page, "workspace", "|refund").locator("small").click();
    await sends.nth(2).click();
    await see(one.getByText(/A command stands in the message box/));
    equal(await said(), "/compact");
    // herdr begins anew while the log is on its way: whoever has that pane then is told nothing
    await field.evaluate((field) => { field.scrollTop = 0; });
    pc.pulls.set("pr/log 7", { job_id: "7", text: "expected 3", truncated: true });
    const log = Promise.withResolvers<void>();
    pc.logWaits = log.promise;
    await sends.first().click();
    await see(one.getByText("Reading its log…").last());
    await beginsAnew(page, pc, "another");
    log.resolve();
    await see(one.getByText(/ is not there any more, so it went nowhere\.$/));
    equal(await sends.count(), 0);
    ok(!(await page.evaluate<string>("JSON.stringify(localStorage)")).includes("expected 3"));
    // nor does a window that is opened while nobody knows which run is there
    await page.keyboard.press("Escape");
    await gone(one);
    await beginsAnew(page, pc, undefined);
    await row(page, "workspace", "|refund").locator("small").click();
    await see(one.getByText("1 more on GitHub"));
    equal(await sends.count(), 0);
    deepEqual(pc.typed, []);
  } },

  "a pull request is merged only by a yes of its own, as it stands right then, and once however often that is pressed": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const view = { number: 482, title: "Refund button for paid orders", author: "mina", url: "https://github.com/me/shop/pull/482", state: "open", draft: false, head_ref: "refund-page", base_ref: "main", head_oid: "a".repeat(40), merge_state: "clean", merge_queue: false, mergeable: true, merge_method: "squash", threads: [], threads_truncated: false, checks: [{ name: "lint", workflow: "CI", state: "pass", url: null, job_id: null }] };
    pc.pulls.set("pr 482", view);
    await open("/pane/refund/chat");
    await come(page);
    await row(page, "workspace", "|refund").locator("small").click();
    const one = page.getByRole("dialog", { name: "Pull request #482" }), merge = one.getByRole("button", { name: "Squash and merge" }), sure = page.getByRole("alertdialog", { name: "Merge pull request #482?" }), yes = sure.getByRole("button", { name: "Squash and merge" });
    await see(one.getByText("No open review threads."));
    // two quick presses on the first button are no yes, wherever the second one stands
    const { x, y, width, height } = (await merge.boundingBox())!;
    await page.mouse.dblclick(x + width / 2, y + height / 2);
    await see(sure);
    await see(sure.getByText("GitHub merges refund-page into main as it stands now."));
    // nor do they take the question away, where the second one comes as it is just there and lands beside it
    await sure.getByRole("button", { name: "Cancel" }).click();
    await gone(sure);
    // when the question came, and when the press after that began: one that comes later than this step wants shows nothing, and is tried anew
    await page.evaluate(`{
      addEventListener("pointerdown", ({ timeStamp }) => { if (document.querySelector("[role=alertdialog]")) globalThis.pressedAt ??= timeStamp; }, true);
      new MutationObserver(() => { if (document.querySelector("[role=alertdialog]")) globalThis.askedAt ??= performance.now(); }).observe(document.body, { subtree: true, childList: true });
    }`);
    let after = Infinity;
    for (let tries = 0; tries < 8 && after > 300; tries++) {
      if (await sure.isVisible()) { await page.keyboard.press("Escape"); await gone(sure); }
      await page.evaluate("globalThis.askedAt = globalThis.pressedAt = undefined");
      await page.mouse.click(x + width / 2, y + height / 2);
      await sure.waitFor({ state: "attached" });
      await page.mouse.click(x + width / 2, y + height / 2);
      after = await page.evaluate<number>("globalThis.pressedAt - globalThis.askedAt");
    }
    ok(after <= 300, `the second press came ${after} ms after the question each time`);
    await page.waitForTimeout(300);
    ok(await sure.isVisible(), "the question has gone again");
    await has(sure.getByRole("button", { name: "Cancel" }));
    // once it could be read a press beside it is a no, as ever
    await page.waitForTimeout(600);
    await page.mouse.click(x + width / 2, y + height / 2);
    await gone(sure);
    await merge.click();
    await see(sure);
    // it is in order: nothing is said against it
    equal(await sure.getByRole("alert").count(), 0);
    await page.waitForTimeout(400);
    deepEqual(pc.merged, []);
    await has(sure.getByRole("button", { name: "Cancel" }));
    await page.keyboard.press("Enter");
    await gone(sure);
    deepEqual(pc.merged, []);
    // somebody has pushed since it was shown: nobody is asked about what they have not read
    pc.pulls.set("pr 482", { ...view, head_oid: "b".repeat(40), title: "Refund button, and more" });
    await merge.click();
    await see(one.getByText("It has changed since it was shown. Look at it again before you merge."));
    await see(one.getByText("Refund button, and more"));
    equal(await sure.count(), 0);
    // nor where GitHub would not any more
    pc.pulls.set("pr 482", { ...view, head_oid: "b".repeat(40), mergeable: false, merge_state: "dirty" });
    await merge.click();
    await see(one.getByText("The branch has conflicts with its base."));
    pc.pulls.set("pr 482", { ...view, head_oid: "b".repeat(40) });
    await one.getByRole("button", { name: "Read again" }).click();
    await until(() => merge.isEnabled());
    // what is not in order and GitHub lets pass is said with the question, as it is by then
    const check = { name: "unit", workflow: "CI", url: null, job_id: null }, thread = { path: "a.ts", line: 1, outdated: false, author: null, body: "Why?", comments: 1, url: null };
    pc.pulls.set("pr 482", { ...view, head_oid: "b".repeat(40), merge_state: "unstable", checks: [{ ...check, state: "fail" }, { ...check, name: "build", state: "pending" }, { ...check, name: "e2e", state: "pending" }], threads: [thread] });
    await merge.click();
    await see(sure.getByRole("alert").getByText("1 check has failed. 2 checks still run. 1 review thread is open."));
    await sure.getByRole("button", { name: "Cancel" }).click();
    await gone(sure);
    // what the PC says no to stands there
    pc.noMerge = { code: "merge_refused", message: "At least 1 approving review is required" };
    await merge.click();
    await page.waitForTimeout(400);
    await yes.click();
    await see(one.getByText("At least 1 approving review is required"));
    pc.noMerge = null;
    const done = Promise.withResolvers<void>();
    pc.merging = done.promise;
    await until(() => merge.isEnabled());
    await merge.click();
    await see(sure);
    await page.waitForTimeout(400);
    // its pane goes to another folder meanwhile: what was asked about is what goes
    pc.change("refund", { folder: "/elsewhere" });
    await page.waitForTimeout(300);
    await yes.evaluate((yes) => { for (let i = 0; i < 3; i++) (yes as HTMLButtonElement).click(); });
    await until(() => pc.merged.length === 2);
    await page.keyboard.press("Escape");
    await see(sure);
    pc.pulls.set("pr 482", { ...view, state: "merged", mergeable: false, head_oid: "b".repeat(40) });
    done.resolve();
    await gone(sure);
    await see(one.getByText("Merged.", { exact: true }));
    await gone(merge);
    equal(pc.merged.length, 2);
    ok(!JSON.stringify(pc.merged).includes("/elsewhere"));
    const { head_oid, base_ref, method, number, repo } = (pc.merged as readonly unknown[]).at(-1) as Record<string, unknown>;
    deepEqual({ head_oid, base_ref, method, number, repo }, { head_oid: "b".repeat(40), base_ref: "main", method: "squash", number: 482, repo: "me/shop" });
  } },

  "a pull request of a PC behind this one is merged by that one, and where not all threads could be read nobody is told that none is open": { ...PC, async walk({ page, pc, pcs, open }) {
    pc.gone("question:q1");
    const mini = pcs.get("mini")!, url = "https://github.com/me/tools/pull/9";
    mini.put({ ...mini.entities.get("workspace:cli") as Workspace, pulls: [{ number: 9, url, title: "Retry", state: "open" }] });
    mini.pulls.set("pr 9", { number: 9, title: "Retry", author: null, url, state: "open", draft: false, head_ref: "retry", base_ref: "main", head_oid: "c".repeat(40), merge_state: "clean", merge_queue: false, mergeable: true, merge_method: "merge", threads: [], threads_truncated: true, checks: [] });
    await open("/pane/pay/chat");
    await come(page);
    await row(page, "workspace", "/pc/mini|cli").locator("small").click();
    const one = page.getByRole("dialog", { name: "Pull request #9" }), sure = page.getByRole("alertdialog"), unread = "Not all review threads could be read; some may be open.";
    await see(one.getByText(unread));
    equal(await one.getByText("No open review threads.").count(), 0);
    await one.getByRole("button", { name: "Merge pull request" }).click();
    await see(sure.getByRole("alert").getByText(unread));
    await page.waitForTimeout(400);
    await sure.getByRole("button", { name: "Merge pull request" }).click();
    await see(one.getByText("Merged.", { exact: true }));
    deepEqual([mini.merged.length, pc.merged.length], [1, 0]);
  } },

  "a yes merges what the question named, whatever the PC has by then, and a merge under way is of that one alone": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const view = { number: 482, title: "Refund button for paid orders", author: "mina", url: "https://github.com/me/shop/pull/482", state: "open", draft: false, head_ref: "refund-page", base_ref: "main", head_oid: "a".repeat(40), merge_state: "clean", merge_queue: false, mergeable: true, merge_method: "squash", threads: [], threads_truncated: false, checks: [] };
    pc.pulls.set("pr 482", view);
    await open("/pane/refund/chat");
    await come(page);
    await row(page, "workspace", "|refund").locator("small").click();
    const one = page.getByRole("dialog", { name: "Pull request #482" }), merge = one.getByRole("button", { name: "Squash and merge" }), sure = page.getByRole("alertdialog", { name: "Merge pull request #482?" });
    await merge.click();
    await see(sure.getByText("To take it back on GitHub takes a new pull request."));
    // its workspace has another one now, another method is the usual one, and gh is signed in as somebody who may not
    const other = { number: 500, url: "https://github.com/them/other/pull/500", title: "Another one", state: "open" as const };
    pc.put({ ...pc.entities.get("workspace:refund") as Workspace, pulls: [other], name: "changed once" });
    pc.pulls.set("pr 482", { ...view, merge_method: "rebase" }).set("pr 500", { ...view, number: 500, url: other.url, merge_method: "rebase" });
    pc.noMerge = { code: "merge_refused", message: "lee does not have the correct permissions to execute `MergePullRequest`" };
    await see(page.locator(".list").getByText("changed once"));
    await page.waitForTimeout(400);
    const held = Promise.withResolvers<void>();
    pc.merging = held.promise;
    await sure.getByRole("button", { name: "Squash and merge" }).click();
    await until(() => pc.merged.length === 1);
    // and once more while it is under way
    pc.put({ ...pc.entities.get("workspace:refund") as Workspace, pulls: [{ ...other, number: 501 }], name: "changed twice" });
    await see(page.locator(".list").getByText("changed twice"));
    held.resolve();
    await gone(sure);
    await see(one.getByText("lee does not have the correct permissions"));
    const { number, repo, method, head_oid, base_ref } = (pc.merged as readonly unknown[]).at(-1) as Record<string, unknown>;
    deepEqual([pc.merged.length, number, repo, method, head_oid, base_ref], [1, 482, "me/shop", "squash", "a".repeat(40), "main"]);
  } },

  "the question whether to merge is of what the window shows, though that is read again before it comes or behind it": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const view = { number: 482, title: "Refund button for paid orders", author: "mina", url: "https://github.com/me/shop/pull/482", state: "open", draft: false, head_ref: "refund-page", base_ref: "main", head_oid: "a".repeat(40), merge_state: "clean", merge_queue: false, mergeable: true, merge_method: "squash", threads: [], threads_truncated: false, checks: [] };
    const asked = (): number => pc.pullsAsked.filter((one) => one.startsWith("pr?")).length, held = (): (() => void) => { const { promise, resolve } = Promise.withResolvers<void>(); pc.pullWaits = promise; return resolve; };
    /** Whatever comes of an answer is on the screen after it. */
    const settles = (): Promise<unknown> => page.waitForTimeout(400);
    pc.pulls.set("pr 482", view);
    await open("/pane/refund/chat");
    await come(page);
    await row(page, "workspace", "|refund").locator("small").click();
    const one = page.getByRole("dialog", { name: "Pull request #482" }), merge = (how: string): Locator => one.getByRole("button", { name: `${how} and merge` }), again = one.getByRole("button", { name: "Read again" }), sure = page.getByRole("alertdialog");
    await see(merge("Squash"));
    // the press reads it, and before that is answered the window has it as another one
    let before = asked();
    const late = held();
    await merge("Squash").click();
    await until(() => asked() === before + 1);
    pc.pullWaits = Promise.resolve();
    pc.pulls.set("pr 482", { ...view, merge_method: "rebase" });
    await again.click();
    await until(() => asked() === before + 2);
    await settles();
    late();
    await see(one.getByText("It has changed since it was shown. Look at it again before you merge."));
    equal(await sure.count(), 0);
    await until(() => merge("Rebase").isEnabled());
    await settles();
    // what the window reads comes while the question stands
    before = asked();
    const behind = held();
    pc.pulls.set("pr 482", { ...view, merge_method: "rebase", base_ref: "release" });
    await again.click();
    await until(() => asked() === before + 1);
    pc.pullWaits = Promise.resolve();
    pc.pulls.set("pr 482", { ...view, merge_method: "rebase" });
    await merge("Rebase").click();
    await see(sure);
    behind();
    await gone(sure);
    await see(one.getByText("refund-page → release"));
    deepEqual(pc.merged, []);
  } },

  "a finger begins work in a worktree of a pull request that has none, from the list and from the one": { async walk({ page, pc, open }) {
    const url = "https://github.com/me/shop/pull/9";
    pc.pulls.set("prs", { items: [{ repo: "me/shop", repo_name: "shop", host: "github", url, number: 9, title: "Without one", head_ref: "a", base_ref: "main", state: "open", draft: false, author: "mina", checks_state: "none", checks_label: "", review_decision: null, pane_id: null, workspace_id: null, repo_workspace_id: null }], repos_checked: 1, cli_warning: null });
    await open("/pane/pay");
    await come(page);
    const all = page.getByRole("dialog", { name: /^Pull requests/ }), one = page.getByRole("dialog", { name: "Pull request #9" }), address = page.getByLabel("Repository, issue, or PR URL");
    for (const within of [false, true]) {
      await tap(page.locator("main > header").getByRole("button", { name: "More", exact: true }));
      await tap(page.getByRole("dialog", { name: "More" }).getByRole("button", { name: "Pull requests", exact: true }));
      if (within) await tap(all.getByRole("button", { name: /Without one/ }));
      await tap((within ? one : all).getByRole("button", { name: "Start in worktree", exact: true }));
      await see(address);
      equal(await address.inputValue(), url);
      equal(await page.getByRole("dialog").count(), 1);
      // back leads to where the list was opened
      await page.goBack();
      await gone(address);
      await stands(page, "/pane/pay");
    }
  } },

  "a pull request that begins in a worktree is not said to have been started where that was another one before it": { ...PC, async walk({ page, pc, open }) {
    const urls = twoPulls(pc);
    await open("/pane/pay");
    const popup = page.getByRole("dialog", { name: /^New workspace/ }), address = page.getByLabel("Repository, issue, or PR URL"), first = page.getByLabel("First message (optional)"), of = page.getByText(/^No answer from the PC/), before = page.getByText(/^The start before this one got no answer/), start = popup.getByRole("button", { name: "Start", exact: true });
    await beginsPull(page, "Number 1");
    await picks(page, "Claude Code");
    await see(page.getByText(/^Makes a worktree of b1/));
    await writesFirst(page, "Mine");
    pc.loseNext = 1;
    await start.click();
    await see(of);
    await page.keyboard.press("Escape");
    await gone(popup);
    // the same one is that one, also after another was looked at
    for (const [title, says] of [["Number 1", of], ["Number 2", before], ["Number 1", of]] as const) {
      await beginsPull(page, title);
      await see(says);
      await page.keyboard.press("Escape");
      await gone(popup);
    }
    // of another it is said that it was before this, and what was typed is there still
    await beginsPull(page, "Number 2");
    await see(before);
    equal(await of.count(), 0);
    deepEqual([await address.inputValue(), await first.inputValue()], [urls[1], "Mine"]);
    await see(page.getByText(/^Makes a worktree of b2/));
    const at = pc.layouts.length;
    await start.click();
    await until(() => pc.layouts.length > at);
    equal((pc.layouts.at(-1) as { branch?: string }).branch, "b2");
    await gone(popup);
    // and whoever began was told: nothing of it comes back, also with a page that is loaded anew
    await until(async () => !await page.evaluate<boolean>("/\"goes\"/.test(sessionStorage.getItem('ovis:next-new-work') ?? '')"));
    await open("/new");
    await see(start);
    equal(await before.count() + await of.count(), 0);
    equal(await first.count() ? await first.inputValue() : "", "");
  } },

  "a late answer to the start of one pull request says nothing of another one that was begun meanwhile": { ...PC, async walk({ page, pc, open }) {
    const urls = twoPulls(pc), popup = page.getByRole("dialog", { name: /^New workspace/ }), address = page.getByLabel("Repository, issue, or PR URL"), of = page.getByText(/^No answer from the PC/), start = popup.getByRole("button", { name: "Start", exact: true });
    await open("/pane/pay");
    /** Begins it, and is out again with Back before the PC, which will not answer, is given up. */
    const leaves = async (at: number, delay: number): Promise<void> => {
      await beginsPull(page, `Number ${at}`);
      await see(page.getByText(new RegExp(`^Makes a worktree of b${at}`)));
      await picks(page, "Claude Code");
      await writesFirst(page, `About ${at}`);
      pc.came.length = 0;
      pc.delayMs = delay;
      await start.click();
      await until(() => pc.came.includes("/v1/layout"));
      pc.delayMs = 0;
      await page.goBack();
      await gone(popup);
    };
    pc.loseNext = 2;
    await leaves(1, 6_000);
    await leaves(2, 9_000);
    await until(() => pc.loseNext === 0);
    for (const at of [2, 1, 2]) {
      await beginsPull(page, `Number ${at}`);
      await see(of);
      deepEqual([await address.inputValue(), await page.getByLabel("First message (optional)").inputValue()], [urls[at - 1], `About ${at}`]);
      await page.keyboard.press("Escape");
      await gone(popup);
    }
  } },

  "a pull request whose start nobody answered for is forgotten once its late answer is a good one": { ...PC, walk: (tools) => unanswered("late, and well", tools) },
  "a pull request whose start nobody answered for says so again after another one was begun, once its late answer is lost": { ...PC, walk: (tools) => unanswered("late, and lost", tools) },
  "a pull request whose start nobody answered for says so again after another one was begun, also to somebody who writes its address there": { ...PC, walk: (tools) => unanswered("lost before", tools) },

  "a clone that begins changes nothing of what was written meanwhile for another pull request, and gives back only its own": { ...PC, walk: (tools) => clonesBeside("pull", "begins", tools) },
  "a clone that is refused changes nothing of what was written meanwhile for another pull request, and gives back only its own": { ...PC, walk: (tools) => clonesBeside("pull", "refused", tools) },
  "a clone that begins changes nothing of what was written meanwhile for work in a folder, and gives back only its own": { ...PC, walk: (tools) => clonesBeside("folder", "begins", tools) },
  "a clone that is refused changes nothing of what was written meanwhile for work in a folder, and gives back only its own": { ...PC, walk: (tools) => clonesBeside("folder", "refused", tools) },
  "a clone that nobody answered for changes nothing of what was written meanwhile for work in a folder, and gives back only its own": { ...PC, walk: (tools) => clonesBeside("folder", "lost", tools) },

  "two pull requests that are cloned at once and refused each keep what was written and chosen for them, whichever ends first": { ...PC, walk: (tools) => clonesTwo(false, tools) },
  "of two pull requests that are cloned at once only the one that got no answer says so, whichever ends first": { ...PC, walk: (tools) => clonesTwo(true, tools) },

  "a clone that is refused does not turn other work into its own, of which only a name was written": { ...PC, async walk({ page, pc, open }) {
    const [url] = twoPulls(pc), popup = page.getByRole("dialog", { name: /^New workspace/ }), folder = page.getByLabel("Directory", { exact: true }), name = page.getByLabel("Optional workspace label"), opens = async (): Promise<void> => { await page.getByRole("button", { name: /^PCs:/ }).click(); await entry(page, "New work").click(); };
    let over = (): void => {};
    pc.cloning = new Promise((done) => { over = done; });
    pc.noClone = "clone_denied";
    pc.gits.set(url!, { ...pc.gits.get(url!)!, existing: null });
    await open("/pane/pay");
    await beginsPull(page, "Number 1");
    await popup.getByRole("button", { name: "Clone & start", exact: true }).click();
    await until(() => pc.cloned.length > 0);
    await page.goBack();
    await gone(popup);
    await opens();
    await popup.getByRole("button", { name: "Folder on PC", exact: true }).click();
    await name.fill("Mine");
    const answer = page.waitForResponse(/workspace\/clone$/);
    over();
    await (await answer).finished();
    await Bun.sleep(500);
    await page.keyboard.press("Escape");
    await gone(popup);
    await opens();
    await see(folder);
    equal(await name.inputValue(), "Mine");
  } },

  "the pull requests of a workspace can still be read once the last pane of its PC has closed": { ...PC, async walk({ page, pc, open }) {
    pc.pulls.set("pr 484", { title: "Same key, same answer", author: "mina", state: "open", draft: false, head_ref: "same-key", base_ref: "main", checks: [] });
    await open("/");
    await row(page, "workspace", "|checkout").locator("small").click();
    const all = page.getByRole("dialog", { name: "Pull requests · checkout-api" });
    await see(all.getByRole("button", { name: /Same key, same answer/ }));
    const none = { ...pc.entities.get("pc") as Pc, workspaces: [] };
    pc.gone(...[...pc.entities.keys()].filter((key) => /^(?:pane|tab|workspace|question):/.test(key)));
    pc.put(none);
    await gone(row(page, "workspace", "|checkout"));
    await all.getByRole("button", { name: /Same key, same answer/ }).click();
    await see(page.getByText("same-key → main"));
    equal(await page.getByRole("link", { name: "Open worktree" }).count(), 0);
    ok(!pc.pullsAsked.at(-1)!.includes("pane_id=") && pc.pullsAsked.at(-1)!.includes("directory="));
  } },

  "all open pull requests of a PC are found in the menu, by what needs somebody": { ...PC, async walk({ page, pc, open }) {
    const item = { repo: "me/shop", repo_name: "shop", host: "github", head_ref: "a", base_ref: "main", state: "open", draft: false, author: "mina", checks_state: "none", checks_label: "", review_decision: null, pane_id: null, workspace_id: null, repo_workspace_id: null };
    const items = [{ ...item, number: 1, title: "Ready one" }, { ...item, number: 2, title: "Draft one", draft: true }, { ...item, number: 3, title: "Failing one", checks_state: "fail", checks_label: "2 failing", pane_id: "refund" }, { ...item, number: 4, title: "Running one", checks_state: "pending", checks_label: "1 running" }, { ...item, number: 5, title: "Merged one", state: "merged" }];
    pc.pulls.set("prs", { items: items.map((one) => ({ ...one, url: `https://github.com/me/shop/pull/${one.number}` })), repos_checked: 1, cli_warning: null });
    await open("/pane/pay");
    const all = page.getByRole("dialog", { name: /^Pull requests/ }), opens = async (): Promise<void> => { await page.locator("main > header").getByRole("button", { name: "More", exact: true }).click(); await page.getByRole("menuitem", { name: "Pull requests" }).click(); };
    await opens();
    await see(all.getByText("Failing one"));
    deepEqual(await all.getByRole("region").evaluateAll((parts) => parts.map((part) => `${part.getAttribute("aria-label")}: ${part.querySelectorAll("li").length}`)), ["Needs attention: 1", "Ready: 1", "Checks running: 1", "Draft: 1"]);
    await see(all.getByText("shop · 2 failing"));
    await all.getByRole("button", { name: "Read again" }).click();
    await until(() => pc.pullsAsked.some((asked) => asked === "prs?refresh=1"));
    await all.getByRole("link", { name: "Open worktree" }).click();
    await until(() => page.url().includes("/pane/refund"));
    await gone(all);
    // one without a worktree begins in one: its address is in new work, on its PC
    const url = "https://github.com/me/shop/pull/1";
    pc.gits.set(url, { kind: "pr", host: "github", host_name: "github.com", repo: "me/shop", repo_name: "shop", clone_url: "https://github.com/me/shop.git", ssh_url: null, suggested_dir: "~/work/shop", existing: { workspace_id: "checkout", label: "checkout-api", cwd: "~/shop" }, number: 1, title: "Ready one", url, branch: "a", base_branch: "main", fetch_ref: "refs/pull/1/head", author: "mina", checks_state: "none", cli_warning: null });
    const starts = { name: "Start in worktree", exact: true }, address = page.getByLabel("Repository, issue, or PR URL");
    await opens();
    await see(all.getByText("Failing one"));
    equal(await all.getByRole("button", starts).count(), 3);
    await all.getByRole("listitem").filter({ hasText: "Ready one" }).getByRole("button", starts).click();
    await see(address);
    await gone(all);
    equal(await address.inputValue(), url);
    await see(page.getByText(/^Makes a worktree of a from checkout-api/));
    const at = pc.layouts.length;
    await page.getByRole("dialog", { name: /^New workspace/ }).getByRole("button", { name: "Start", exact: true }).click();
    await until(() => pc.layouts.length > at);
    const { workspace, branch, base, do: did } = pc.layouts.at(-1) as Record<string, unknown>;
    deepEqual([did, workspace, branch, base], ["new_worktree", "checkout", "a", "refs/pull/1/head"]);
    await gone(address);
    // also from what is told of it
    await opens();
    await all.getByRole("button", { name: /Draft one/ }).click();
    await page.getByRole("dialog", { name: "Pull request #2" }).getByRole("button", starts).click();
    await see(address);
    equal(await address.inputValue(), "https://github.com/me/shop/pull/2");
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await gone(address);
    // one that has a workspace here without a pane begins in no second one, nor one that is merged by now
    pc.pulls.set("prs", { items: [{ ...item, number: 8, title: "Held one", workspace_id: "gone" }, { ...item, number: 9, title: "Late one" }].map((one) => ({ ...one, url: `https://github.com/me/shop/pull/${one.number}` })), repos_checked: 1, cli_warning: null });
    pc.pulls.set("pr 9", { title: "Late one", author: "mina", state: "merged", draft: false, head_ref: "late", base_ref: "main", checks: [] });
    await opens();
    await see(all.getByText("Held one"));
    equal(await all.getByRole("button", starts).count(), 1);
    await all.getByRole("button", { name: /Late one/ }).click();
    await see(page.getByText("late → main"));
    await gone(page.getByRole("button", starts));
    await out(page);
    // nothing to show is said
    pc.pulls.set("prs", { items: [], repos_checked: 1, cli_warning: null });
    await opens();
    await see(all.getByText("No open pull requests in your open repositories."));
  } },

  "a device that may only watch has no menu that changes something": { ...PC, async walk({ page, pc, open }) {
    pc.watch = true;
    await open("/pane/pay");
    await see(page.getByRole("link", { name: /checkout-api/ }));
    await Bun.sleep(4_000);
    equal(await page.locator("[data-menu]:not([data-menu^='pc:'])").count(), 0);
    // it would be refused what is in a pull request
    await page.locator("main > header").getByRole("button", { name: "More", exact: true }).click();
    await see(page.getByRole("menuitem", { name: "Copy link" }));
    equal(await page.getByRole("menuitem", { name: "Pull requests" }).count(), 0);
    await out(page);
    // which PCs this device lists is its own affair
    deepEqual(await menuOf(page, row(page, "pc", "/pc/mini|")), ["Move up", "Move down", "Hide on this device"]);
    equal(await row(page, "pc", "|").count(), 0);
  } },

  "a tab under the mouse has its close, gets no wider by that, and closes though another one is open": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.put({ ...pc.entities.get("pc") as Pc, looks: true });
    for (const id of ["pay", "export", "retry"]) pc.change(id, { status: "idle", background: undefined });
    pc.onChange = (change) => { if (change.do === "close_tab") pc.put({ kind: "workspace", id: "checkout", name: "checkout-api", panes: ["pay", "retry"], tabs: ["pay-tab", "retry-tab"] }); return null; };
    await open("/pane/pay/chat");
    await come(page);
    const tab = row(page, "tab", "export-tab"), sizes = (): Promise<string> => page.locator("[data-tab]").evaluateAll((tabs) => tabs.map((tab) => { const { left, width } = tab.getBoundingClientRect(); return `${left} ${width}`; }).join());
    await page.mouse.move(600, 500);
    const before = await sizes(), close = tab.locator("button[title='Close tab']");
    // nor does the open one, which would push the next from under the mouse
    await page.mouse.move(...await middle(row(page, "tab", "pay-tab")));
    await settles(page);
    equal(await sizes(), before);
    await page.mouse.move(...await middle(tab));
    await until(async () => (await close.boundingBox())!.width > 20 && await close.evaluate((close) => { const { x, y, width, height } = close.getBoundingClientRect(); return close.contains(document.elementFromPoint(x + width / 2, y + height / 2)); }));
    equal(await sizes(), before);
    await close.click();
    await gone(tab);
    deepEqual(pc.layouts, [{ do: "close_tab", tab: "export-tab", resting: true }]);
    equal(new URL(page.url()).pathname, "/pane/pay/chat");
  } },

  "a tab has no three dots under a mouse, whose right button opens its menu as the keys do, and has them again for a finger": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open("/pane/pay/chat");
    await come(page);
    const tab = row(page, "tab", "export-tab"), dots = page.locator("[data-tab]").getByRole("button", { name: /^Actions for/ });
    for (const id of ["pay-tab", "export-tab"]) { await row(page, "tab", id).hover(); equal(await dots.count(), 0); }
    const whole = await menuOf(page, tab);
    ok(["Rename tab", "Split right", "Split down", "Close tab"].every((name) => whole.includes(name)), whole.join());
    await page.keyboard.press("Escape");
    await gone(menu(page));
    // with the focus on the tab, which a press of the mouse does not give it
    const link = tab.getByRole("link");
    equal(await link.getAttribute("aria-keyshortcuts"), "Shift+F10");
    for (const key of ["Shift+F10", "ContextMenu"]) {
      await link.focus();
      await page.keyboard.press(key);
      await until(async () => (await menu(page).getByRole("menuitem").locator("span").allInnerTexts()).join() === whole.join());
      await page.keyboard.press("Escape");
      await gone(menu(page));
      await until(() => link.evaluate((link) => link === document.activeElement));
    }
    // a computer that is touched as well: no tab moves before the finger has pressed. The mouse lies elsewhere
    await page.mouse.move(700, 500);
    const told = (type: string, by: string): Promise<void> => tab.evaluate((tab, [type, by]) => { tab.dispatchEvent(new PointerEvent(type!, { pointerType: by!, bubbles: true })); }, [type, by]);
    await told("pointerover", "touch");
    await settles(page);
    equal(await dots.count(), 0);
    await told("click", "touch");
    await until(async () => await dots.count() === 3);
    equal(await link.getAttribute("aria-keyshortcuts"), null);
    await told("pointerover", "mouse");
    await gone(dots);
  } },

  "who may only watch goes to another pane of a tab by the right button in a narrow window, and is offered no more there": { size: { width: 700, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1", "tab:export-tab");
    pc.watch = true;
    pc.put({ kind: "workspace", id: "checkout", name: "checkout-api", panes: ["pay", "export", "retry"], tabs: ["pay-tab", "retry-tab"] },
      { kind: "tab", id: "pay-tab", name: "Both", shape: { split: "right", share: 0.5, first: { pane: "pay" }, second: { pane: "export" } }, alone: null });
    await open("/pane/pay/chat");
    const items = await menuOf(page, row(page, "tab", "pay-tab"));
    ok(items.includes("내보내기 버튼") && !items.some((name) => /^(?:Rename|Close|Move|New|Pin|Split)/.test(name)), items.join());
    await entry(page, "내보내기 버튼").click();
    await until(() => new URL(page.url()).pathname.startsWith("/pane/export"));
    // one with a single pane has none
    equal(await page.locator("[data-tab='retry-tab'][data-menu]").count(), 0);
  } },

  "a tab that is let go of on a workspace of the list goes there, and nowhere on its own one or with two panes": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open("/pane/export/chat");
    await movable(page);
    const drawTo = async (from: string, onto: Locator): Promise<void> => {
      await page.mouse.move(...await middle(page.locator(`[data-tab="${from}-tab"]`)));
      await page.mouse.down();
      await page.mouse.move(...await middle(onto), { steps: 6 });
    }, lit = page.locator("[data-onto]"), checkout = row(page, "workspace", "|checkout"), stock = row(page, "workspace", "|stock");
    await drawTo("export", checkout);
    await see(page.locator("[data-drawn]"));
    await settles(page);
    equal(await lit.count(), 0);
    await page.mouse.move(...await middle(stock), { steps: 4 });
    await see(lit);
    // Escape leaves it where it is
    await page.keyboard.press("Escape");
    await gone(lit);
    await page.mouse.up();
    deepEqual(pc.layouts, []);
    pc.put({ kind: "tab", id: "retry-tab", name: "Two", shape: { split: "right", share: 0.5, first: { pane: "retry" }, second: { pane: "pay" } }, alone: null });
    await see(page.locator("[data-tab='retry-tab']").getByText("Two"));
    await drawTo("retry", stock);
    await see(page.locator("[data-drawn]"));
    await settles(page);
    equal(await lit.count(), 0);
    await page.mouse.up();
    deepEqual(pc.layouts, []);
    pc.onChange = () => { pc.put({ ...pc.entities.get("workspace:stock") as Workspace, panes: ["count", "log", "export"], tabs: ["count-tab", "export-tab"] }, { ...pc.entities.get("workspace:checkout") as Workspace, panes: ["pay", "retry"], tabs: ["retry-tab"] }); return null; };
    await drawTo("export", stock);
    await see(lit);
    await page.mouse.up();
    await until(() => pc.layouts.length === 1);
    await see(row(page, "tab", "count-tab"));
    deepEqual(pc.layouts, [{ do: "to_workspace", pane: "export", workspace: "stock" }]);
    equal(await page.locator("[data-onto], [data-drawn]").count(), 0);
    equal(new URL(page.url()).pathname, "/pane/export/chat");
  } },

  "an agent of the list that is let go of on the screen is shown beside the pane, with its chat and its terminal, and is there after a reload": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    // one that rests is folded away
    pc.change("count", { status: "working" });
    await page.addInitScript(`localStorage.setItem("ovis:settings", JSON.stringify({ shortcutOverrides: { "close-pane": "ctrl+alt+k", "close-tab": "ctrl+alt+w" } }))`);
    await open("/pane/pay/chat");
    await come(page);
    const agent = (title: string): Locator => page.locator(".agents [data-row]").filter({ has: page.locator(".title", { hasText: title }) }), boxes = page.locator("[data-box]");
    const drawTo = async (title: string, x: number, y: number): Promise<void> => {
      await page.mouse.move(...await middle(agent(title)));
      await page.mouse.down();
      await page.mouse.move(x, y, { steps: 6 });
    };
    // on itself it goes nowhere
    await drawTo("결제 중복 막기", 800, 400);
    await see(page.locator("[data-drawn]"));
    await settles(page);
    equal(await page.locator("[data-lit]").count(), 0);
    await page.mouse.up();
    await drawTo("재고 세기", 800, 400);
    await see(page.locator("[data-lit]"));
    await page.mouse.up();
    const count = page.getByRole("region", { name: "재고 세기" });
    // as any agent on a PC that nobody has opened yet, at its terminal
    await see(count.locator("section.terminal"));
    await count.getByRole("button", { name: "Switch to the chat" }).click();
    await see(count.getByRole("combobox"));
    equal(new URL(page.url()).pathname, "/pane/pay/chat");
    deepEqual(pc.layouts, []);
    // what is written there goes to that agent
    await count.getByRole("combobox").fill("Count them again");
    await count.getByRole("combobox").press("Enter");
    await until(() => pc.typed.length === 1);
    deepEqual(pc.typed, ["count gets Count them again"]);
    // the keys that close mean the pane, or what is picked, and nobody is at those now
    const other = agent("재시도 테스트").getByRole("link");
    await other.click({ modifiers: ["Control"] });
    const away = (on: Locator): Locator => on.getByRole("button", { name: "Take away from here" });
    for (const at of [count.getByRole("combobox"), away(count)]) for (const key of ["Control+Alt+k", "Control+Alt+w"]) { await at.focus(); await page.keyboard.press(key); }
    await settles(page);
    deepEqual(pc.layouts, []);
    equal(await asks(page).count(), 0);
    await other.click({ modifiers: ["Control"] });
    await see(count.getByText("Count them again").first());
    // a second one stands under it, where it is let go of there
    await drawTo("재시도 테스트", 1100, 760);
    await page.mouse.up();
    await until(async () => await boxes.count() === 2);
    await page.reload();
    await see(count.getByRole("combobox"));
    equal(await boxes.count(), 2);
    await away(boxes.getByRole("region", { name: "재시도 테스트" })).click();
    await until(async () => await boxes.count() === 1);
    await count.getByRole("button", { name: "Switch to the terminal" }).click();
    await see(count.locator("section.terminal"));
    await away(count).click();
    await until(async () => await boxes.count() === 0);
  } },

  "where the agents stand under the workspaces the one row of a worktree and its agent opens that beside the pane, and still takes another place in the list": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await page.addInitScript(() => { for (const key of ["ovis:sidebar-agent-tree", "ovis:sidebar-hide-agents-list"]) localStorage.setItem(key, "true"); });
    await open("/pane/pay/chat");
    await come(page);
    const both = page.locator('[data-row="|refund"][data-menu^="workspace:"]');
    await page.mouse.move(...await middle(both));
    await page.mouse.down();
    await page.mouse.move(700, 400, { steps: 6 });
    await see(page.locator("[data-lit]"));
    await page.mouse.up();
    await see(page.getByRole("region", { name: "환불 단추 만들기" }));
    // the row goes back to its place first
    await until(async () => await page.locator("[data-lit], [data-drawn], [data-lifted]").count() === 0);
    equal(new URL(page.url()).pathname, "/pane/pay/chat");
    // within the list it goes nowhere beside
    await page.mouse.move(...await middle(both));
    await page.mouse.down();
    await page.mouse.move(100, 300, { steps: 6 });
    equal(await page.locator("[data-lit]").count(), 0);
    await page.keyboard.press("Escape");
    await page.mouse.up();
    equal(await page.locator("[data-box]").count(), 1);
    deepEqual(pc.layouts, []);
  } },

  "agents of the list are picked with Ctrl and Shift, let go of with Escape, and closed together after one question": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.onChange = (change) => {
      if (change.do !== "close") return null;
      const id = change.pane, home = [...pc.entities.values()].find((one): one is Workspace => one.kind === "workspace" && one.panes.includes(id))!;
      pc.put({ ...home, panes: home.panes.filter((one) => one !== id), tabs: home.tabs.filter((one) => one !== `${id}-tab`) });
      pc.gone(`tab:${id}-tab`);
      pc.gone(`pane:${id}`);
      return null;
    };
    pc.change("count", { status: "working" });
    await page.addInitScript(`localStorage.setItem("ovis:settings", JSON.stringify({ shortcutOverrides: { "close-pane": "ctrl+alt+k" } }))`);
    await open("/pane/pay/chat");
    await come(page);
    const rows = page.locator(".agents [data-row]"), agent = (title: string): Locator => rows.filter({ has: page.locator(".title", { hasText: title }) }), picked = page.locator(".agents [data-row]").filter({ hasText: "Picked" });
    await agent("내보내기 버튼").getByRole("link").click({ modifiers: ["Control"] });
    await until(async () => await picked.count() === 1);
    equal(new URL(page.url()).pathname, "/pane/pay/chat");
    // up to another one, with all between them
    const drawn = await rows.evaluateAll((rows) => rows.map((row) => (row as HTMLElement).dataset["row"]!)), [from, to] = [drawn.indexOf("|export"), drawn.indexOf("|count")].toSorted((one, other) => one - other) as [number, number];
    ok(to - from > 1);
    await agent("재고 세기").getByRole("link").click({ modifiers: ["Shift"] });
    await until(async () => await picked.count() === to - from + 1);
    deepEqual(await picked.evaluateAll((rows) => rows.map((row) => (row as HTMLElement).dataset["row"]!)), drawn.slice(from, to + 1));
    // nobody sees them any more once the agents are folded away
    await page.locator(".agents h2 button").click();
    await page.locator(".agents h2 button").click();
    await until(async () => await rows.count() === drawn.length && await picked.count() === 0);
    await agent("내보내기 버튼").getByRole("link").click({ modifiers: ["Control"] });
    await until(async () => await picked.count() === 1);
    await page.keyboard.press("Escape");
    await until(async () => await picked.count() === 0);
    for (const title of ["내보내기 버튼", "재시도 테스트"]) { await agent(title).getByRole("link").focus(); await page.keyboard.press("Control+Enter"); }
    await until(async () => await picked.count() === 2);
    // one that is not picked keeps its menu
    equal((await menuOf(page, agent("결제 중복 막기")))[0]!.startsWith("Close 2"), false);
    await page.keyboard.press("Escape");
    await gone(menu(page));
    equal((await menuOf(page, agent("내보내기 버튼")))[0], "Close 2 agents");
    await page.keyboard.press("Escape");
    await gone(menu(page));
    // the key that closes a pane closes them, and not the one that is open
    await page.keyboard.press("Control+Alt+k");
    await see(asks(page).getByText("Close 2 agents?"));
    await see(asks(page).getByText(/^(내보내기 버튼, 재시도 테스트|재시도 테스트, 내보내기 버튼)\. Their panes close/));
    await asks(page).getByRole("button", { name: "Close 2 agents", exact: true }).click();
    await gone(asks(page));
    // each pane by itself: what came into its tab meanwhile stays
    deepEqual(pc.layouts, [{ do: "close", pane: "export" }, { do: "close", pane: "retry" }]);
    await gone(agent("내보내기 버튼"));
    equal(new URL(page.url()).pathname, "/pane/pay/chat");
    // what a search takes out of sight is not closed with what it finds
    const search = page.locator(".list input[type=search]");
    await agent("결제 중복 막기").getByRole("link").click({ modifiers: ["Control"] });
    await search.fill("재고");
    await gone(agent("결제 중복 막기"));
    await agent("재고 세기").getByRole("link").click({ modifiers: ["Control"] });
    equal((await menuOf(page, agent("재고 세기")))[0], "Close 1 agent");
    await entry(page, "Close 1 agent").click();
    await see(asks(page).getByText("Close 재고 세기?"));
    await asks(page).getByRole("button", { name: "Cancel" }).click();
    await gone(asks(page));
    await search.fill("");
    await search.press("Escape");
    await agent("재고 세기").getByRole("link").click({ modifiers: ["Control"] });
    await until(async () => await picked.count() === 0);
    // and a plain press opens one, and lets go of the others
    await agent("재고 세기").getByRole("link").click({ modifiers: ["Control"] });
    await until(async () => await picked.count() === 1);
    await agent("재고 세기").getByRole("link").click();
    await until(() => new URL(page.url()).pathname.startsWith("/pane/count"));
    equal(await picked.count(), 0);
  } },

  "a message that is held stays so however long, over a line that was cut and while the agent goes on, and goes once as somebody sends it": { ...PC, async walk({ page, pc, open }) {
    await page.clock.install();
    pc.gone("question:q1");
    pc.change("pay", { status: "working" });
    await open("/pane/pay");
    const box = page.locator(".composer textarea"), held = page.locator(".mine", { hasText: "Then the tests" }), send = held.getByRole("button", { name: "Send", exact: true });
    await box.fill("Then the tests");
    await box.press("Alt+Enter");
    await see(send);
    pc.off = true;
    pc.cut();
    await see(page.locator(".connection"));
    await page.clock.fastForward("11:00");
    await see(send);
    pc.off = false;
    await page.clock.fastForward("00:30");
    await gone(page.locator(".connection"));
    // its turn is over, by which what only waits for that would go
    pc.change("pay", { status: "idle" });
    await page.clock.fastForward("00:30");
    await see(send);
    await page.waitForTimeout(300);
    deepEqual(pc.typed, []);
    await send.click();
    await until(() => pc.typed.length === 1);
    await page.clock.fastForward("00:30");
    await page.waitForTimeout(300);
    deepEqual(pc.typed, ["pay gets Then the tests"]);
  } },

  "Alt+Enter holds a message in the chat until somebody sends it, also after a reload, and it can be edited or thrown away": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "blocked" });
    await open("/pane/pay/chat");
    const needs = page.getByRole("log").getByText("Needs you"), said = page.locator('.agents [data-row="|pay"]').getByRole("img", { name: /^Question/ });
    const box = page.locator(".composer textarea"), held = (text: string): Locator => page.locator(".mine", { hasText: text }), button = (text: string, name: string): Locator => held(text).getByRole("button", { name, exact: true });
    const holds = async (text: string): Promise<void> => { await box.fill(text); await box.press("Alt+Enter"); await see(held(text).getByText("Held. It goes out when you press Send.")); equal(await box.inputValue(), ""); };
    await see(needs.first());
    await holds("After the tests");
    // what the agent needs is still told, in the chat and in the list
    await see(needs.first());
    await see(said);
    pc.change("pay", { status: "done" });
    await holds("Then the docs");
    // Enter right behind it, before the store has it, sends nothing
    await box.fill("Both at once");
    await box.evaluate((box) => { for (const altKey of [true, false]) box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", altKey, bubbles: true, cancelable: true })); });
    await see(button("Both at once", "Discard"));
    equal(await box.inputValue(), "");
    equal(pc.typed.length, 0);
    await button("Both at once", "Discard").click();
    await gone(held("Both at once"));
    await holds("Never mind");
    // to close the pane would lose them
    await menuOf(page, row(page, "tab", "pay-tab"));
    await entry(page, "Close tab").click();
    await see(asks(page).getByText("Something there is not sent yet and is lost with it."));
    await asks(page).getByRole("button", { name: "Cancel" }).click();
    await gone(asks(page));
    // what is sent meanwhile goes, and takes none of them with it
    await box.fill("Now this");
    await box.press("Enter");
    await until(() => pc.typed.length === 1);
    await page.reload();
    await see(button("After the tests", "Send"));
    equal(pc.typed.length, 1);
    // two windows that press at once send it once
    await holds("Only once");
    const other = await page.context().newPage();
    // however long it was held
    await other.addInitScript("{ const now = Date.now; Date.now = () => now() + 90 * 24 * 3600_000; }");
    await other.goto(page.url());
    const there = other.locator(".mine", { hasText: "Only once" }).getByRole("button", { name: "Send", exact: true });
    await see(there);
    await Promise.all([there, button("Only once", "Send")].map((one) => one.evaluate((one) => { (one as HTMLElement).click(); })));
    await until(() => pc.typed.length > 1);
    for (const one of [there, button("Only once", "Send")]) await gone(one);
    for (const one of [page, other]) await settles(one);
    equal(pc.typed.filter((text) => text.includes("Only once")).length, 1);
    await other.close();
    pc.typed.splice(1);
    await button("Never mind", "Discard").click();
    await gone(held("Never mind"));
    await button("Then the docs", "Edit").click();
    await gone(held("Then the docs"));
    equal(await box.inputValue(), "Then the docs");
    await button("After the tests", "Send").click();
    await until(() => pc.typed.length === 2);
    await gone(held("After the tests").getByText("Held."));
    match(JSON.stringify(pc.typed[1]), /After the tests/);
    // pressed again while its file is still read, it is held all the same
    await page.evaluate("{ const read = Blob.prototype.arrayBuffer; Blob.prototype.arrayBuffer = async function () { await new Promise((done) => { globalThis.reads = done; }); return read.call(this); }; }");
    await page.locator("input[type=file]").first().setInputFiles({ name: "slow.txt", mimeType: "text/plain", buffer: Buffer.from("slow") });
    await until(() => page.evaluate("typeof globalThis.reads === 'function'"));
    await box.fill("With a file");
    await box.press("Alt+Enter");
    await box.press("Enter");
    await page.evaluate("globalThis.reads()");
    // a private window of Safari keeps no file: it says so, and nothing is lost
    const keeps = page.context().browser()!.browserType().name() !== "webkit";
    if (keeps) await see(button("With a file", "Send"));
    else {
      await see(page.getByText("Not held: this device could not keep it."));
      equal(await box.inputValue(), "With a file");
      await see(page.locator(".composer").getByText("slow.txt"));
      equal(await held("With a file").count(), 0);
    }
    equal(pc.typed.length, 2);
    // whoever has turned that key off in the settings holds nothing with it
    await page.evaluate(`localStorage.setItem("ovis:settings", JSON.stringify({ shortcutOverrides: { "hold-message": null } }))`);
    await page.reload();
    if (keeps) await see(button("With a file", "Send"));
    await box.fill("Not held");
    await box.press("Alt+Enter");
    await settles(page);
    match(await box.inputValue(), /^Not held/);
    equal(await held("Not held").count(), 0);
  } },

  "a locked agent is closed from nowhere, each way says why, and its menu locks it and lets go of it": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const own = pc.entities.get("pc") as Pc, name = "내보내기 버튼", why = page.getByRole("alert").getByText(`${name} is locked. Unlock it in its menu first.`);
    pc.preferences = { agentLocks: true, lockedAgents: [] };
    // that it is on this device hears from its PC alone
    pc.put({ ...own, runtime: "herdr-core", looks: true, pins: [{ kind: "pane", id: "export" }], settings: projectNextSettings(pc.preferences) });
    await page.addInitScript(`localStorage.setItem("ovis:settings", JSON.stringify({ shortcutOverrides: { "close-pane": "ctrl+alt+k", "close-tab": "ctrl+alt+w" } }))`);
    await open("/pane/pay/chat");
    await come(page);
    const agent = row(page, "agent", "|export"), tab = row(page, "tab", "export-tab"), checkout = row(page, "workspace", "|checkout");
    // the list tells of it only later: it holds from the press on
    pc.locksLate = true;
    await menuOf(page, agent);
    await entry(page, "Lock agent").click();
    await until(() => pc.lockings.length === 1);
    deepEqual(pc.lockings, [{ pane: "export", on: true }]);
    await see(tab.getByRole("img", { name: /is locked/ }));
    await tab.getByRole("link").click({ button: "middle" });
    await see(why);
    deepEqual(pc.layouts, []);
    await page.getByRole("alert").getByRole("button", { name: "Dismiss" }).click();
    await gone(why);
    pc.locksLate = false;
    pc.change("export", { locked: true });
    // it is locked with a pin and without one
    pc.put({ ...pc.entities.get("pc") as Pc, pins: [] });
    await until(async () => await page.locator('.agents section[aria-label="Pinned"]').count() === 0);
    const has = await menuOf(page, agent);
    deepEqual([has.includes("Unlock agent"), has.includes("Pin agent")], [true, true]);
    /** That is said, and nothing was asked of the PC. */
    const refuses = async (press: () => Promise<unknown>): Promise<void> => {
      await press();
      await see(why);
      equal(await asks(page).count(), 0);
      deepEqual(pc.layouts, []);
      await page.getByRole("alert").getByRole("button", { name: "Dismiss" }).click();
      await gone(why);
    };
    await refuses(() => entry(page, "Close tab").click());
    await refuses(() => tab.getByRole("link").click({ button: "middle" }));
    await refuses(async () => { await menuOf(page, tab); await entry(page, "Close tab").click(); });
    for (const which of ["Close group", "Close workspace"]) await refuses(async () => { await menuOf(page, checkout); await entry(page, which).click(); });
    await refuses(() => page.locator('.agents [data-row="|export"]').getByRole("link").click({ modifiers: ["Control"] }));
    // closing all others passes over it, as over one that is pinned
    await menuOf(page, tab);
    await page.keyboard.press("Escape");
    await gone(menu(page));
    await menuOf(page, row(page, "tab", "pay-tab"));
    await entry(page, "Close other tabs").click();
    await see(asks(page).getByText("Close 1 tab?"));
    await asks(page).getByRole("button", { name: "Cancel" }).click();
    await gone(asks(page));
    // where the cross would be stands a lock
    await tab.hover();
    equal(await tab.locator("button[title='Close tab']").count(), 0);
    await see(tab.getByRole("img", { name: /is locked/ }));
    // nor do the keys close it once it is open
    await tab.getByRole("link").click();
    await until(() => new URL(page.url()).pathname.startsWith("/pane/export"));
    equal(await page.locator("[data-pane='export'] header").getByRole("button", { name: "Close pane" }).count(), 0);
    for (const key of ["Control+Alt+k", "Control+Alt+w"]) await refuses(() => page.keyboard.press(key));
    // it stays so for whoever comes later, and until somebody lets go of it
    await page.reload();
    await come(page);
    await refuses(() => tab.getByRole("link").click({ button: "middle" }));
    await menuOf(page, row(page, "pane", "export"));
    await entry(page, "Unlock agent").click();
    await until(() => pc.lockings.length === 2);
    deepEqual(pc.lockings[1], { pane: "export", on: false });
    await until(async () => await tab.locator("button[title='Close tab']").count() === 1);
    await menuOf(page, tab);
    await entry(page, "Close tab").click();
    await until(() => pc.layouts.length === 1);
    deepEqual(pc.layouts, [{ do: "close_tab", tab: "export-tab", resting: true }]);
  } },

  "a locked agent stays so on a phone, whose menus say why nothing closes it, and lets go of it once its program ended": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { locked: true });
    await openList(page, open);
    await tap(page.locator(".list").getByRole("button", { name: "Actions for checkout-api" }).first());
    await tap(page.getByRole("dialog", { name: "checkout-api" }).getByRole("button", { name: "Close group" }));
    await see(page.getByText("결제 중복 막기 is locked. Unlock it in its menu first."));
    equal(await asks(page).count(), 0);
    deepEqual(pc.layouts, []);
    // its program has ended, and its terminal stands there locked: the menu of the tab lets go of it
    pc.change("pay", { agent: null, status: "idle" });
    await open("/pane/pay/terminal");
    await tap(page.locator("[data-on] [data-asks]"));
    await tap(page.getByRole("dialog").getByRole("button", { name: "Unlock agent" }));
    await until(() => pc.lockings.length === 1);
    deepEqual(pc.lockings, [{ pane: "pay", on: false }]);
  } },

  "what is picked in the list is let go of by whoever works in the pane or goes to another one, and the key closes that": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.put({ ...pc.entities.get("pc") as Pc, looks: true });
    await page.addInitScript(`localStorage.setItem("ovis:settings", JSON.stringify({ shortcutOverrides: { "close-pane": "ctrl+alt+k" } }))`);
    await open("/pane/pay/chat");
    await come(page);
    const box = page.getByRole("combobox"), picked = page.locator(".agents [data-row]").filter({ hasText: "Picked" });
    const pick = async (): Promise<void> => { await page.locator('.agents [data-row="|export"]').getByRole("link").click({ modifiers: ["Control"] }); await until(async () => await picked.count() === 1); };
    await pick();
    await box.click();
    await until(async () => await picked.count() === 0);
    await box.focus();
    await pick();
    await box.focus();
    await page.keyboard.type("a");
    await until(async () => await picked.count() === 0);
    await box.fill("");
    await pick();
    await row(page, "tab", "retry-tab").getByRole("link").click();
    await until(() => new URL(page.url()).pathname.startsWith("/pane/retry"));
    await until(async () => await picked.count() === 0);
    await page.keyboard.press("Control+Alt+k");
    await until(async () => pc.layouts.length === 1 || await asks(page).count() === 1);
    if (await asks(page).count() === 1) await see(asks(page).getByText("Close 재시도 테스트?"));
    else deepEqual(pc.layouts.map((change) => change.do === "close_tab" && change.tab), ["retry-tab"]);
  } },

  "an agent is opened beside the pane from its menu by the keys too, and not beside itself": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open("/pane/pay/chat");
    await come(page);
    // one that rests is folded away
    pc.change("count", { status: "working" });
    const link = page.locator('.agents [data-row="|count"]').getByRole("link");
    await until(async () => { await link.focus(); return link.evaluate((on) => on === document.activeElement); });
    await page.keyboard.press("Shift+F10");
    await see(menu(page));
    await entry(page, "Open beside").press("Enter");
    await see(page.locator("[data-box]").getByRole("region", { name: "재고 세기" }));
    equal(await page.locator("[data-box]").count(), 1);
    equal(new URL(page.url()).pathname, "/pane/pay/chat");
    equal((await menuOf(page, row(page, "agent", "|pay"))).includes("Open beside"), false);
    deepEqual(pc.layouts, []);
  } },

  "the middle button closes a tab wherever on it that is pressed, and pastes nowhere, and a cross that slid under a double click closes no other": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.put({ ...pc.entities.get("pc") as Pc, looks: true });
    pc.change("export", { status: "idle", background: undefined });
    const answer = Promise.withResolvers<null>();
    pc.onChange = () => answer.promise;
    await open("/pane/pay/chat");
    await come(page);
    const tab = row(page, "tab", "export-tab"), box = page.getByRole("combobox");
    await box.fill("mine");
    await tab.hover();
    const pastes = page.evaluate("new Promise((done) => { addEventListener('paste', () => done(true), { once: true }); addEventListener('auxclick', () => setTimeout(() => done(false))); })");
    await tab.locator("button[title='Close tab']").click({ button: "middle" });
    await until(() => pc.layouts.length === 1);
    deepEqual(pc.layouts, [{ do: "close_tab", tab: "export-tab", resting: true }]);
    equal(await pastes, false);
    equal(await box.inputValue(), "mine");
    equal(await box.evaluate((box) => box === document.activeElement), false);
    answer.resolve(null);
    // the open one takes no second press either
    await row(page, "tab", "pay-tab").getByRole("button", { name: "Close tab" }).evaluate((cross) => cross.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 2 })));
    await settles(page);
    equal(pc.layouts.length, 1);
    equal(await asks(page).count(), 0);
  } },

  "a press on the button of a tab opens its menu, also where the whole one comes before the small one it waits for": { ...TABLET, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    // held at the PC: once the worker has the page, what it asks for goes past a route of the browser
    const small = pc.hold(/\/menu-(?!words-)/), whole = pc.hold(/\/pane-menu-/);
    await open("/pane/pay/chat");
    const tab = page.locator("[data-tab='export-tab']"), waits = tab.locator("button[aria-busy=true]");
    await tapsDots(tab);
    await see(waits);
    whole();
    // it is drawn by then, and the press still waits
    await until(() => page.evaluate<boolean>("performance.getEntriesByType('resource').some(({ name, responseEnd }) => name.includes('/pane-menu-') && responseEnd > 0)"));
    await page.waitForTimeout(300);
    small();
    await see(menu(page));
  } },

  "a press on the button of a tab that is called off leaves it to the whole menu, as soon as that is here": { ...TABLET, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const small = pc.hold(/\/menu-(?!words-)/), whole = pc.hold(/\/pane-menu-/);
    await open("/pane/pay/chat");
    const tab = page.locator("[data-tab='export-tab']"), dots = tab.getByRole("button", { name: /^Actions for/ });
    const finger = (on: Locator, type: string): Promise<void> => on.evaluate((on, type) => { on.dispatchEvent(new PointerEvent(type, { pointerType: "touch", pointerId: 7, isPrimary: true, bubbles: true })); }, type);
    await finger(dots, "pointerdown");
    whole();
    await until(() => page.evaluate<boolean>("performance.getEntriesByType('resource').some(({ name, responseEnd }) => name.includes('/pane-menu-') && responseEnd > 0)"));
    // it is let go of elsewhere, or by itself after a while: nothing else is drawn anew here
    await finger(page.locator("body"), "pointerup");
    await until(async () => await tab.locator("[data-asks]").count() === 1);
    equal(await menu(page).count(), 0);
    small();
  } },

  "the middle button on the first small menu of a tab closes nothing": { ...TABLET, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    // the whole menu does not come: held at the PC, as the worker asks past a route of the browser
    pc.hold(/\/pane-menu-/);
    await open("/pane/pay/chat");
    const tab = row(page, "tab", "export-tab");
    // the button that has the menu takes the place of the one before it, and the focus from that
    await see(page.locator("[data-tab='export-tab'] button[aria-haspopup=menu]"));
    await tapsDots(page.locator("[data-tab='export-tab']"));
    await see(menu(page));
    await menu(page).getByRole("menuitem").last().click({ button: "middle" });
    await settles(page);
    deepEqual(pc.layouts, []);
    equal(await asks(page).count(), 0);
    await see(tab.or(page.locator("[data-tab='export-tab']")).first());
  } },

  "a lock that only the PC knows of keeps the agent, which says why and stands there still": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.put({ ...pc.entities.get("pc") as Pc, looks: true });
    pc.change("export", { status: "idle", background: undefined });
    pc.guards.add("export");
    await open("/pane/pay/chat");
    await come(page);
    const tab = row(page, "tab", "export-tab");
    await menuOf(page, tab);
    await entry(page, "Close tab").click();
    await see(page.getByRole("alert").getByText("An agent there is locked. Unlock it in its menu first."));
    await see(tab);
    deepEqual(pc.layouts.map((change) => change.do), ["close_tab"]);
  } },

  "an agent of another PC is locked at that PC, which tells everybody, and at none whose Ovis is older": { ...PC, async walk({ page, pc, pcs, open }) {
    pc.gone("question:q1");
    pc.preferences = { agentLocks: true };
    pc.put({ ...pc.entities.get("pc") as Pc, pins: [{ kind: "pane", pc: "mini", id: "flag" }], settings: projectNextSettings(pc.preferences) });
    const mini = pcs.get("mini")!, flag = row(page, "agent", "/pc/mini|flag"), older = { ...mini.entities.get("pc") as Pc };
    await open("/pane/pay/chat");
    await come(page);
    await menuOf(page, flag);
    await entry(page, "Lock agent").click();
    await until(() => mini.lockings.length === 1);
    deepEqual([mini.lockings, pc.lockings], [[{ pane: "flag", on: true }], []]);
    await menuOf(page, flag);
    await entry(page, "Close tab").click();
    await see(page.getByRole("alert").getByText("--retry 옵션 is locked. Unlock it in its menu first."));
    deepEqual(mini.layouts, []);
    // somebody lets go of it on that PC itself
    mini.guards.clear();
    mini.change("flag", { locked: undefined });
    delete older.locks;
    mini.put(older);
    await until(async () => { const has = await menuOf(page, flag); if (has.includes("Lock agent")) return true; await page.keyboard.press("Escape"); await gone(menu(page)); return false; });
    // the older one would end it all the same, so that it is not offered, and says why
    await see(menu(page).getByText("Update Ovis on that PC first"));
    const lock = menu(page).getByRole("menuitem").filter({ hasText: "Lock agent" });
    equal(await lock.getAttribute("aria-disabled"), "true");
    equal(await lock.evaluate((item) => getComputedStyle(item).cursor), "default");
    equal(mini.lockings.length, 1);
    await page.keyboard.press("Escape");
    await gone(menu(page));
  } },

  "what an older PC tells to be locked by today's Ovis stands locked, and can be let go of": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const older = { ...pc.entities.get("pc") as Pc, pins: [{ kind: "pane" as const, id: "export", locked: true }] };
    delete older.locks;
    pc.preferences = { agentLocks: true, lockedAgents: ["local:retry", "local:export"] };
    pc.put(older);
    await open("/pane/pay/chat");
    await come(page);
    const tab = row(page, "tab", "export-tab");
    await see(tab.getByRole("img", { name: /is locked/ }));
    await tab.getByRole("link").click({ button: "middle" });
    await see(page.getByRole("alert").getByText("내보내기 버튼 is locked. Unlock it in its menu first."));
    await menuOf(page, row(page, "agent", "|export"));
    await entry(page, "Unlock agent").click();
    await until(() => (pc.preferences["lockedAgents"] as string[]).join() === "local:retry");
    equal((pc.entities.get("pc") as Pc).pins?.some(({ locked }) => locked), false);
    await until(async () => await tab.getByRole("img", { name: /is locked/ }).count() === 0);
    deepEqual([pc.lockings, pc.layouts], [[], []]);
  } },

  "messages that are held for two agents each stay with their own while somebody goes from tab to tab and to another workspace, and go to it alone, once, as one of them is sent": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const box = page.locator(".composer textarea"), held = (text: string): Locator => page.locator(".mine", { hasText: text });
    const goes = async (pane: string, press: () => Promise<void>): Promise<void> => { await press(); await until(() => new URL(page.url()).pathname.split("/")[2] === pane); await see(box); };
    const holds = async (text: string): Promise<void> => { await box.fill(text); await box.press("Alt+Enter"); await see(held(text).getByRole("button", { name: "Send", exact: true })); equal(await box.inputValue(), ""); };
    const tab = (id: string): Promise<void> => row(page, "tab", `${id}-tab`).click(), agent = (title: string): Promise<void> => page.locator(".agents").getByRole("link", { name: title }).first().click();
    await page.addInitScript(() => { localStorage.setItem("ovis:settings", JSON.stringify({ ...JSON.parse(localStorage.getItem("ovis:settings") ?? "{}") as object, defaultView: "chat" })); });
    await open("/pane/pay/chat");
    await see(box);
    await holds("One for pay");
    await holds("Two for pay");
    // the next tab, and another workspace
    await goes("export", () => tab("export"));
    equal(await page.locator(".mine", { hasText: "for pay" }).count(), 0);
    await holds("One for export");
    await goes("refund", () => agent("환불 단추 만들기"));
    equal(await page.locator(".mine", { hasText: /for (?:pay|export)/ }).count(), 0);
    equal(pc.typed.length, 0);
    // back at the first by a tab, each has its own, and one goes, once
    await goes("export", () => agent("내보내기 버튼"));
    await see(held("One for export"));
    await goes("pay", () => tab("pay"));
    await see(held("Two for pay"));
    equal(await held("One for export").count(), 0);
    await held("One for pay").getByRole("button", { name: "Send", exact: true }).click();
    await until(() => pc.typed.length === 1);
    // whoever goes on at that very moment sends nothing more
    await goes("export", () => tab("export"));
    await settles(page);
    deepEqual(pc.typed, ["pay gets One for pay"]);
    await see(held("One for export"));
    await held("One for export").getByRole("button", { name: "Send", exact: true }).click();
    await until(() => pc.typed.length === 2);
    await goes("pay", () => tab("pay"));
    await settles(page);
    deepEqual(pc.typed, ["pay gets One for pay", "export gets One for export"]);
    // what went is held no more, there and after a reload, so nobody sends it once more
    for (const again of [false, true]) {
      if (again) await page.reload();
      await see(held("Two for pay").getByRole("button", { name: "Send", exact: true }));
      equal(await page.getByRole("button", { name: "Send", exact: true }).and(page.locator(".mine button")).count(), 1);
    }
    await goes("export", () => tab("export"));
    await settles(page);
    equal(await page.locator(".mine").getByRole("button", { name: "Send", exact: true }).count(), 0);
  } },

  "what an agent proposes to say next stands with that agent alone, is taken by Tab and sent once, and is gone from the box with what one sends": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await page.addInitScript(() => { localStorage.setItem("ovis:settings", JSON.stringify({ ...JSON.parse(localStorage.getItem("ovis:settings") ?? "{}") as object, defaultView: "chat" })); });
    const box = page.locator(".composer textarea"), proposes = (): Promise<string | null> => box.getAttribute("placeholder"), words = "run the tests";
    const goes = async (pane: string): Promise<void> => { await row(page, "tab", `${pane}-tab`).click(); await until(() => new URL(page.url()).pathname.split("/")[2] === pane); await see(box); };
    pc.change("pay", { status: "done", suggestion: words });
    pc.change("export", { status: "done" });
    await open("/pane/pay/chat");
    await until(async () => await proposes() === words);
    // the one beside it has none, and Tab puts none in there
    await goes("export");
    await settles(page);
    ok(await proposes() !== words, "it stands with another agent");
    await box.press("Tab");
    equal(await box.inputValue(), "");
    await goes("pay");
    await until(async () => await proposes() === words);
    // whoever has written something of their own keeps that
    await box.fill("no, wait");
    await box.press("Tab");
    equal(await box.inputValue(), "no, wait");
    await box.fill("");
    await box.press("Tab");
    equal(await box.inputValue(), words);
    equal(pc.typed.length, 0);
    await box.press("Enter");
    await until(() => pc.typed.length === 1);
    // also before the PC has told that its agent is at work, and by Tab no more than by the eye
    await until(async () => await proposes() !== words);
    await box.press("Tab");
    equal(await box.inputValue(), "");
    // an older reading that comes now brings it back no more than a look at another tab
    pc.change("pay", { title: "read before" });
    await goes("export");
    await goes("pay");
    await settles(page);
    ok(await proposes() !== words, "it is there again");
    pc.change("pay", { status: "working", since: Date.now(), suggestion: undefined });
    await settles(page);
    // proposed once more after that turn it is another one, though in the same words and where nobody knows since when it rests
    pc.change("pay", { status: "done", since: undefined, suggestion: words });
    await until(async () => await proposes() === words);
    // one's own words answer it as well, and those that were held until now
    await box.fill("something else");
    await box.press("Alt+Enter");
    await until(async () => await box.inputValue() === "" && await proposes() === words);
    await page.locator(".mine", { hasText: "something else" }).getByRole("button", { name: "Send", exact: true }).click();
    await until(async () => await proposes() !== words);
    // the proposal goes with the press, and the message is still on its way
    await until(() => pc.typed.length === 2);
    pc.change("pay", { status: "working" });
    await settles(page);
    pc.change("pay", { status: "done", suggestion: words });
    await until(async () => await proposes() === words);
    equal(await box.inputValue(), "");
    deepEqual(pc.typed, [`pay gets ${words}`, "pay gets something else"]);
  } },

  "what an agent proposes to say next is taken on a phone by a finger that goes along the empty box, and by nothing else it does there (#4251)": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const words = "run the tests", box = page.locator(".composer textarea");
    pc.change("pay", { status: "done", suggestion: words });
    await open("/pane/pay/chat");
    await until(async () => await box.getAttribute("placeholder") === words);
    /** From its middle, so far along it and down. */
    const goes = async (along: number, down = 0): Promise<string> => {
      const [x, y] = await middle(box);
      await fingers(page, Array.from({ length: 9 }, (_, step) => ({ 1: [x + along * step / 8, y + down * step / 8] as [number, number] })));
      await settles(page);
      return box.inputValue();
    };
    await box.tap();
    deepEqual([await box.inputValue(), await goes(-120), await goes(30), await goes(60, 120)], ["", "", "", ""]);
    equal(await goes(120), words);
    // it waits there for whoever sends it, or writes on
    equal(pc.typed.length, 0);
    await box.fill("no, wait");
    equal(await goes(120), "no, wait");
    await box.fill("");
    equal(await goes(120), words);
    await page.locator(".composer").getByRole("button", { name: "Send", exact: true }).tap();
    await until(() => pc.typed.length === 1);
    deepEqual(pc.typed, [`pay gets ${words}`]);
    // the one that was answered stands there no more for a finger either
    await until(async () => await box.getAttribute("placeholder") !== words);
    equal(await goes(120), "");
  } },

  "a held message that the browser's store does not give out holds up none behind it, and goes once it does": { ...PC, on: "chromium", async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open("/pane/pay/chat");
    const box = page.getByRole("combobox"), held = page.locator(".mine", { hasText: "Held first" });
    await box.fill("Held first");
    await box.press("Alt+Enter");
    const send = held.getByRole("button", { name: "Send", exact: true });
    await see(send);
    // one transaction that never ends keeps all others waiting
    await page.evaluate("new Promise((begun) => { indexedDB.open('ovis-next').onsuccess = ({ target }) => { const all = target.result.transaction('kept', 'readwrite').objectStore('kept'); const on = () => { begun(); if (!globalThis.answers) all.get('none').onsuccess = on; }; on(); }; })");
    await send.click();
    await box.fill("Said behind it");
    await box.press("Enter");
    await until(() => pc.typed.length === 1);
    deepEqual(pc.typed, ["pay gets Said behind it"]);
    await page.evaluate("globalThis.answers = true");
    await until(() => pc.typed.length === 2);
    deepEqual(pc.typed[1], "pay gets Held first");
  } },

  "a held message that is thrown away while the browser's store hangs is not sent once that answers": { ...PC, on: "chromium", async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open("/pane/pay/chat");
    const box = page.getByRole("combobox"), held = page.locator(".mine", { hasText: "Held first" });
    await box.fill("Held first");
    await box.press("Alt+Enter");
    const send = held.getByRole("button", { name: "Send", exact: true });
    await see(send);
    // one transaction that never ends keeps all others waiting
    await page.evaluate("new Promise((begun) => { indexedDB.open('ovis-next').onsuccess = ({ target }) => { const all = target.result.transaction('kept', 'readwrite').objectStore('kept'); const on = () => { begun(); if (!globalThis.answers) all.get('none').onsuccess = on; }; on(); }; })");
    await send.click();
    // it stands there twice while it is sent, and alone again once the store has not answered for a while
    await until(async () => await held.count() === 2);
    await until(async () => await held.count() === 1);
    await held.getByRole("button", { name: "Discard", exact: true }).click();
    await page.evaluate("globalThis.answers = true");
    // whichever of the two the store did first, nothing of it is held any more
    await gone(held.getByRole("button", { name: "Discard", exact: true }));
    await box.fill("Said after it");
    await box.press("Enter");
    await until(() => pc.typed.some((typed) => typed.endsWith("Said after it")));
    await settles(page);
    deepEqual(pc.typed, ["pay gets Said after it"]);
    equal(await held.count(), 0);
  } },

  "a group of which one was locked while it was asked about loses none of its worktrees, and an agent locked meanwhile is left of several": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const locks = (id: string): Promise<void> => { pc.change(id, { locked: true }); /* the question lies over the page */ return see(page.locator(`[data-tab="${id}-tab"] [role=img][aria-label*="is locked"]`)); };
    await open("/pane/export/chat");
    await come(page);
    await menuOf(page, row(page, "workspace", "|checkout"));
    await entry(page, "Close group").click();
    await see(asks(page));
    await locks("pay");
    await asks(page).getByRole("button", { name: "Close group" }).click();
    await see(asks(page).getByText("결제 중복 막기 is locked. Unlock it in its menu first."));
    deepEqual(pc.layouts, []);
    await asks(page).getByRole("button", { name: "Cancel" }).click();
    await gone(asks(page));
    pc.change("pay", { locked: undefined });
    // the second one is locked while the first is closed
    pc.onChange = () => locks("retry").then(() => null);
    for (const id of ["export", "retry"]) await page.locator(`.agents [data-row="|${id}"]`).getByRole("link").click({ modifiers: ["Control"] });
    await menuOf(page, row(page, "agent", "|export"));
    await entry(page, "Close 2 agents").click();
    await asks(page).getByRole("button", { name: "Close 2 agents", exact: true }).click();
    await until(() => pc.layouts.length === 1);
    await gone(asks(page));
    // and whoever asked hears which one stayed
    await see(page.getByRole("alert").getByText("Some were not closed. 재시도 테스트 is locked. Unlock it in its menu first."));
    deepEqual(pc.layouts, [{ do: "close", pane: "export" }]);
  } },

  "one of several that its PC did not close stays picked, and whoever looked at the others is led to it": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.put({ ...pc.entities.get("workspace:checkout") as Workspace, panes: ["export", "retry"], tabs: ["export-tab", "retry-tab"] });
    pc.gone("pane:pay", "tab:pay-tab");
    pc.guards.add("retry");
    pc.onChange = () => { pc.put({ ...pc.entities.get("workspace:checkout") as Workspace, panes: ["retry"], tabs: ["retry-tab"] }); pc.gone("pane:export", "tab:export-tab"); return null; };
    await open("/pane/export/chat");
    await come(page);
    for (const id of ["export", "retry"]) await page.locator(`.agents [data-row="|${id}"]`).getByRole("link").click({ modifiers: ["Control"] });
    await menuOf(page, row(page, "agent", "|export"));
    await entry(page, "Close 2 agents").click();
    await asks(page).getByRole("button", { name: "Close 2 agents", exact: true }).click();
    await see(page.getByRole("alert").getByText(/^Some were not closed\./));
    await until(() => new URL(page.url()).pathname.startsWith("/pane/retry"));
    await settles(page);
    equal((await menuOf(page, row(page, "agent", "|retry")))[0], "Close 1 agent");
  } },
};
