import { deepEqual, equal } from "node:assert/strict";
import type { FrameLocator, Locator, Page } from "playwright-core";
import type { Pane, Workspace } from "../protocol/v1.ts";
import { come, entry, held, menuOf, movable, peeking, settles } from "./ways.menus.ts";
import type { ScriptedPc } from "./server.ts";
import { fingers, middle } from "./ways.terminal.ts";
import { gone, see, until, type Ways } from "./ways.ts";

/** What is only shown around the tab in front, while it stays where it is. */
const PC = { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 } };
const agent = (page: Page, key: string): Locator => page.locator(`.agents [data-row="${key}"]`), tab = (page: Page, id: string): Locator => page.locator(`[data-tab="${id}-tab"]`);
const shown = (page: Page, key: string): Locator => page.locator("[data-box='']").filter({ has: page.locator(`[data-agent-box="${key}"]`) }), pane = (page: Page, id: string): Locator => page.locator(`[data-pane="${id}"]`);
/** Where it would go is lit, and what is said where it cannot go is not. */
const light = (page: Page): Locator => page.locator("[role=status][data-lit]");
const away = (on: Locator): Locator => on.getByRole("button", { name: "Take away from here" });
/** Until each has that part of the screen, in hundredths: from the left, from the top, how wide and how high. */
async function stand(page: Page, ...wanted: [on: Locator, ...part: number[]][]): Promise<void> {
  const parts = async (): Promise<string[]> => {
    const all = (await page.locator("[data-around]").boundingBox())!;
    return Promise.all(wanted.map(async ([on]) => { const box = await on.boundingBox(); return box ? [(box.x - all.x) / all.width, (box.y - all.y) / all.height, box.width / all.width, box.height / all.height].map((part) => Math.round(part * 100)).join(" ") : "none"; }));
  };
  const as = wanted.map(([, ...part]) => part.join(" ")).join(", ");
  let is = "";
  try { await until(async () => { is = (await parts()).join(", "); return is === as; }); } catch { equal(is, as); }
}
/** The mouse takes it once it stands still, goes to that point of the screen, both from 0 to 1, and holds it there. */
async function draws(page: Page, what: Locator, x: number, y: number): Promise<void> {
  const all = (await page.locator("[data-around]").boundingBox())!;
  await what.hover();
  await page.mouse.down();
  const to = [all.x + all.width * x, all.y + all.height * y] as const;
  await page.mouse.move(...to, { steps: 6 });
  // what goes with the mouse is never under it
  await until(() => page.evaluate(([x, y]) => { const its = document.querySelector("[data-lifted]")?.getBoundingClientRect(); return !its || x < its.left || x > its.right || y < its.top || y > its.bottom; }, to));
}
const drops = async (page: Page, what: Locator, x: number, y: number): Promise<void> => { await draws(page, what, x, y); await see(light(page)); await page.mouse.up(); };
/** What is drawn, what goes with the mouse, and where it would go. */
const inHand = (page: Page): Locator => page.locator("[data-drawn], [data-lifted], [data-lit]");
/** The part of the page that draws what is in the list. */
const LIST = /\/assets\/list-menu-[^/]+\.js$/;
/** The mouse takes it as it comes to it, without a rest, and goes on to that point of the screen, before the part that draws it is here. */
async function grabs(page: Page, what: Locator, x: number, y: number): Promise<void> {
  await see(what);
  const all = (await page.locator("[data-around]").boundingBox())!, from = await middle(what);
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move(from[0] + 12, from[1] + 4, { steps: 4 });
  await page.mouse.move(all.x + all.width * x, all.y + all.height * y, { steps: 14 });
  await page.waitForTimeout(300);
  equal(await inHand(page).count(), 0);
}
/** `what` leads to the pane `id`, which stays in the workspace of that name, and is shown at the right by a hand that was there before the part that draws it. */
const taken = (watch: boolean, what: (page: Page) => Locator, id: string, workspace: string): Ways[string]["walk"] => async ({ page, pc, open }) => {
  pc.gone("question:q1");
  pc.change("count", { status: "working" });
  pc.watch = watch;
  const comes = await held(page, LIST);
  let isAsked = false;
  page.on("request", (request) => { if (LIST.test(request.url())) isAsked = true; });
  await open("/pane/pay/chat");
  await grabs(page, what(page), .9, .5);
  // it does not wait until it would have come by itself
  equal(isAsked, true);
  // and the mouse goes nowhere any more
  await comes();
  await says(page, "Right of 결제 중복 막기", `Only shown here, it stays in ${workspace}`);
  await page.mouse.up();
  await stand(page, [pane(page, "pay"), 0, 0, 50, 100], [shown(page, `|${id}`), 50, 0, 50, 100]);
  equal(await inHand(page).count(), 0);
  equal(new URL(page.url()).pathname, "/pane/pay/chat");
  deepEqual(pc.layouts, []);
};
/** What was taken is over, by what `ends` it, before the part that draws it is here. */
const givenUp = (ends: (page: Page) => Promise<unknown>): Ways[string]["walk"] => async ({ page, pc, open }) => {
  pc.gone("question:q1");
  pc.change("count", { status: "working" });
  const comes = await held(page, LIST);
  await open("/pane/pay/chat");
  await grabs(page, agent(page, "|count"), .9, .5);
  await ends(page);
  await comes();
  await come(page);
  equal(await inHand(page).count(), 0);
  await page.mouse.move(...await middle(pane(page, "pay")), { steps: 4 });
  await settles(page);
  equal(await inHand(page).count(), 0);
  await page.mouse.up();
  await settles(page);
  equal(await page.locator("[data-box='']").count(), 0);
  equal(new URL(page.url()).pathname, "/pane/pay/chat");
  deepEqual(pc.layouts, []);
};
/** The head of one, beside its buttons. */
const head = (on: Locator): Locator => on.locator("header h2");
/** The light says that, and nobody's hand lies on it, nor what goes along with that. */
async function says(page: Page, ...lines: string[]): Promise<void> {
  await until(async () => (await light(page).locator("p").allTextContents()).join("|") === lines.join("|"));
  await until(() => page.evaluate(() => {
    const [name, ...words] = ["[data-lifted]", "[role=status][data-lit] p"].flatMap((of) => [...document.querySelectorAll(of)]).map((one) => one.getBoundingClientRect());
    return words.length > 0 && words.every((one) => one.bottom < name!.top || one.top > name!.bottom || one.right < name!.left || one.left > name!.right);
  }));
}

export const TILES_WAYS: Ways = {
  "an agent of the list is shown at the side of the screen where it is let go of, and the light says before where that is and that it stays where it was": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    // one that rests is folded away
    pc.change("count", { status: "working" });
    await open("/pane/pay/chat");
    await come(page);
    const count = shown(page, "|count"), pay = pane(page, "pay");
    for (const [x, y, words, its, rest] of [[.1, .5, "Left of", [0, 0, 50, 100], [50, 0, 50, 100]], [.6, .5, "Right of", [50, 0, 50, 100], [0, 0, 50, 100]], [.5, .1, "Above", [0, 0, 100, 50], [0, 50, 100, 50]], [.5, .9, "Under", [0, 50, 100, 50], [0, 0, 100, 50]]] as const) {
      await draws(page, agent(page, "|count"), x, y);
      await says(page, `${words} 결제 중복 막기`, "Only shown here, it stays in brave-valley");
      // nothing moves before it is let go of
      await stand(page, [light(page), ...its], [pay, 0, 0, 100, 100]);
      await page.mouse.up();
      await see(count.locator("section.terminal"));
      await stand(page, [count, ...its], [pay, ...rest]);
      equal(await page.locator("[role=status][data-lit], [data-lifted], [data-drawn]").count(), 0);
      // to take it away ends nothing, and it says so
      await away(count).click();
      await gone(count);
      await stand(page, [pay, 0, 0, 100, 100]);
    }
    deepEqual(pc.layouts, []);
    equal(new URL(page.url()).pathname, "/pane/pay/chat");
    await see(agent(page, "|count"));
  } },

  "in the middle of one that is shown another takes its place, and the way back leads to it; by its head it goes elsewhere, and changes places": { ...PC, size: { width: 1500, height: 900 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("count", { status: "working" });
    await open("/pane/pay/chat");
    await come(page);
    const count = shown(page, "|count"), refund = shown(page, "|refund"), retry = shown(page, "|retry"), pay = pane(page, "pay");
    await drops(page, agent(page, "|count"), .9, .5);
    await see(count);
    await draws(page, agent(page, "|refund"), .75, .5);
    await says(page, "In place of 재고 세기", "Only shown here, it stays in 환불 화면");
    await page.mouse.up();
    await see(refund);
    equal(await count.count(), 0);
    await refund.getByRole("button", { name: "Back", exact: true }).click();
    await see(count);
    equal(await refund.count(), 0);
    // half of its room goes to one at its side
    await drops(page, agent(page, "|refund"), .75, .95);
    await stand(page, [pay, 0, 0, 50, 100], [count, 50, 0, 50, 50], [refund, 50, 50, 50, 50]);
    // by its head it goes to the other side of all, and leaves its room behind
    await draws(page, head(refund), .05, .5);
    await says(page, "Left of 결제 중복 막기", "Only shown here, it stays in 환불 화면");
    await page.mouse.up();
    await stand(page, [refund, 0, 0, 25, 100], [pay, 25, 0, 25, 100], [count, 50, 0, 50, 100]);
    await draws(page, head(count), .12, .5);
    await says(page, "Change places with 환불 단추 만들기", "Only shown here, it stays in brave-valley");
    await page.mouse.up();
    await stand(page, [count, 0, 0, 25, 100], [pay, 25, 0, 25, 100], [refund, 50, 0, 50, 100]);
    // three are shown at most, and none of them goes for a fourth that is let go of beside it
    await movable(page);
    await drops(page, tab(page, "retry"), .75, .95);
    await stand(page, [retry, 50, 50, 50, 50]);
    pc.change("export", { status: "working" });
    await draws(page, agent(page, "|export"), .37, .1);
    await see(page.getByText("Three are shown already. Let go on one of them to take its place."));
    equal(await light(page).count(), 0);
    await page.mouse.up();
    await settles(page);
    equal(await page.locator("[data-box='']").count(), 3);
    deepEqual(pc.layouts, []);
  } },

  "the lines between what is shown and the tab are drawn aside, and stand there after a reload and with one of them gone": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("count", { status: "working" });
    await open("/pane/pay/chat");
    await come(page);
    const count = shown(page, "|count"), refund = shown(page, "|refund"), pay = pane(page, "pay"), all = (await page.locator("[data-around]").boundingBox())!;
    await drops(page, agent(page, "|count"), .9, .5);
    await drops(page, agent(page, "|refund"), .75, .95);
    await stand(page, [count, 50, 0, 50, 50], [refund, 50, 50, 50, 50]);
    const lines = page.getByRole("separator", { name: "Resize split" });
    await until(async () => await lines.count() === 2);
    await page.mouse.move(all.x + all.width / 2, all.y + all.height * .3);
    await page.mouse.down();
    await page.mouse.move(all.x + all.width * .7, all.y + all.height * .3, { steps: 5 });
    await stand(page, [pay, 0, 0, 70, 100]);
    await page.mouse.up();
    // and by the keys, one step for each press
    const low = page.locator("[role=separator][aria-orientation=horizontal]").last();
    await low.focus();
    for (const at of [55, 60]) { await page.keyboard.press("ArrowDown"); await stand(page, [count, 70, 0, 30, at], [refund, 70, at, 30, 100 - at]); }
    await page.waitForTimeout(400);
    await page.reload();
    await stand(page, [pay, 0, 0, 70, 100], [count, 70, 0, 30, 60], [refund, 70, 60, 30, 40]);
    await away(count).click();
    await stand(page, [pay, 0, 0, 70, 100], [refund, 70, 0, 30, 100]);
    // one stays in the hand of who has it while something beside it leaves
    await drops(page, agent(page, "|count"), .3, .95);
    await stand(page, [pay, 0, 0, 70, 50], [count, 0, 50, 70, 50], [refund, 70, 0, 30, 100]);
    await page.mouse.move(all.x + all.width * .3, all.y + all.height * .5);
    await page.mouse.down();
    await page.mouse.move(all.x + all.width * .3, all.y + all.height * .6, { steps: 3 });
    await stand(page, [count, 0, 60, 70, 40]);
    pc.gone("pane:refund", "tab:refund-tab", "workspace:refund");
    await gone(refund);
    await page.mouse.move(all.x + all.width * .3, all.y + all.height * .7, { steps: 3 });
    await stand(page, [pay, 0, 0, 100, 70], [count, 0, 70, 100, 30]);
    await page.mouse.up();
    await settles(page);
    await stand(page, [pay, 0, 0, 100, 70], [count, 0, 70, 100, 30]);
    deepEqual(pc.layouts, []);
  } },

  "a tab that is let go of on the screen is shown there and stays in its row, once where it is opened itself, and a device that may only watch does so too": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.watch = true;
    await open("/pane/pay/chat");
    await movable(page);
    await come(page);
    const other = shown(page, "|export"), pay = pane(page, "pay");
    // over its own row it goes to no other place there, and nothing is lit
    await page.mouse.move(...await middle(tab(page, "export")));
    await page.mouse.down();
    await page.mouse.move(...await middle(tab(page, "retry")), { steps: 4 });
    await see(page.locator("[data-tab='export-tab'][data-drawn]"));
    await settles(page);
    equal(await page.locator("[data-line], [data-lit], [data-lifted]").count(), 0);
    const all = (await page.locator("[data-around]").boundingBox())!;
    await page.mouse.move(all.x + all.width / 2, all.y + all.height * .9, { steps: 4 });
    await says(page, "Under 결제 중복 막기", "Only shown here, its tab stays");
    equal((await page.locator("[data-lifted]").textContent())!, "내보내기 버튼");
    await page.mouse.up();
    await stand(page, [pay, 0, 0, 100, 50], [other, 0, 50, 100, 50]);
    // it was not opened with that
    equal(new URL(page.url()).pathname, "/pane/pay/chat");
    equal(await page.locator("[data-tab]").count(), 3);
    await tab(page, "export").getByRole("link").click();
    await see(pane(page, "export"));
    await gone(other);
    await stand(page, [pane(page, "export"), 0, 0, 100, 100]);
    await tab(page, "pay").getByRole("link").click();
    await stand(page, [pay, 0, 0, 100, 50], [other, 0, 50, 100, 50]);
    // a workspace shows what a press on it opens
    await drops(page, page.locator(".workspace a", { hasText: "환불 화면" }).first(), .9, .2);
    await see(shown(page, "|refund"));
    // who had the keyboard as a tab was pressed has it again, unless somebody else has got it by then
    const search = page.locator(".list").getByRole("searchbox"), link = agent(page, "|refund").getByRole("link"), has = (on: Locator): Promise<boolean> => on.evaluate((one) => one === document.activeElement);
    await search.focus();
    await draws(page, tab(page, "export"), .5, 1.2);
    await link.focus();
    await page.mouse.up();
    await settles(page);
    equal(await has(link), true);
    // and so where they have got it before the mouse goes anywhere
    await search.focus();
    await tab(page, "export").hover();
    await page.mouse.down();
    await settles(page);
    await link.focus();
    await page.mouse.move(all.x + all.width / 2, all.y + all.height * 1.2, { steps: 4 });
    await see(page.locator("[data-drawn]"));
    await page.mouse.up();
    await settles(page);
    equal(await has(link), true);
    // and with that it is over: what becomes of the row of tabs later gives it to nobody
    await link.blur();
    pc.watch = false;
    pc.cut();
    await see(page.locator("[data-pane='pay'] .composer textarea"));
    await settles(page);
    equal(await has(search), false);
    deepEqual(pc.layouts, []);
  } },

  "an agent that is taken in the list before the part that draws it is here, as at the first visit, is in the hand once that comes, where the mouse is by then": { ...PC, walk: taken(false, (page) => agent(page, "|count"), "count", "brave-valley") },
  // its link is one that the browser itself would draw, as it has no menu there
  "a workspace that a device that may only watch takes before the part that draws it is here is in the hand once that comes": { ...PC, walk: taken(true, (page) => page.locator(".workspace a", { hasText: "환불 화면" }).first(), "refund", "환불 화면") },

  "a tab that is taken before the part that draws it is here is in the hand once that comes": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const comes = await held(page, /\/assets\/order-[^/]+\.js$/);
    await open("/pane/pay/chat");
    const all = (await page.locator("[data-around]").boundingBox())!;
    await tab(page, "export").hover();
    await page.mouse.down();
    await comes();
    await until(() => page.evaluate<boolean>("performance.getEntriesByType('resource').some(({ name, responseEnd }) => name.includes('/order-') && responseEnd > 0)"));
    await page.waitForTimeout(300);
    // it is lifted only once it goes anywhere
    equal(await inHand(page).count(), 0);
    await page.mouse.move(all.x + all.width / 2, all.y + all.height * .9, { steps: 14 });
    await says(page, "Under 결제 중복 막기", "Only shown here, its tab stays");
    await page.mouse.up();
    await stand(page, [pane(page, "pay"), 0, 0, 100, 50], [shown(page, "|export"), 0, 50, 100, 50]);
    equal(new URL(page.url()).pathname, "/pane/pay/chat");
    deepEqual(pc.layouts, []);
  } },

  "what was let go of before the part that draws it is here is shown nowhere as that comes": { ...PC, walk: givenUp((page) => page.mouse.up()) },
  "what was given up with Escape before the part that draws it is here is shown nowhere as that comes": { ...PC, walk: givenUp((page) => page.keyboard.press("Escape")) },

  "a press on an agent that begins before the part that draws it is here, and ends after that, opens it": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const comes = await held(page, LIST);
    await open("/pane/pay/chat");
    await agent(page, "|refund").hover();
    await page.mouse.down();
    await comes();
    await come(page);
    await page.mouse.up();
    await until(() => new URL(page.url()).pathname.startsWith("/pane/refund"));
    equal(await inHand(page).count(), 0);
    // and that press is over
    await page.mouse.move(...await middle(pane(page, "refund")), { steps: 4 });
    await settles(page);
    equal(await inHand(page).count(), 0);
  } },

  "what another PC has is shown with the name of that PC, takes words there, and leaves once it has ended": { ...PC, async walk({ page, pc, pcs, open }) {
    pc.gone("question:q1");
    const mini = pcs.get("mini")!;
    await open("/pane/pay/chat");
    await come(page);
    const flag = shown(page, "/pc/mini|flag");
    await draws(page, agent(page, "/pc/mini|flag"), .9, .5);
    await says(page, "Right of 결제 중복 막기", "Only shown here, it stays in cli-tools · 맥미니");
    await page.mouse.up();
    await see(flag.locator("header").getByText("cli-tools · 맥미니"));
    await flag.getByRole("button", { name: "Switch to the chat" }).click();
    await flag.getByRole("combobox").fill("Try it again");
    await flag.getByRole("combobox").press("Enter");
    await until(() => mini.typed.join() === "flag gets Try it again");
    deepEqual(pc.typed, []);
    mini.gone("pane:flag", "tab:flag-tab", "workspace:cli");
    await gone(flag);
    await stand(page, [pane(page, "pay"), 0, 0, 100, 100]);
    deepEqual([pc.layouts, mini.layouts], [[], []]);
  } },

  "who types in a terminal goes on in it as something is shown beside it, and it is told one new size, and none before that": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("count", { status: "working" });
    const terminal = pc.terminal("pay"), other = pc.terminal("count");
    terminal.print("$ ");
    await open("/pane/pay/terminal");
    await come(page);
    await page.locator("[data-pane='pay'] .pane-canvas").click();
    await page.keyboard.type("one ");
    await until(() => terminal.typed === "one ");
    await page.waitForTimeout(300);
    const had = terminal.sizes.length;
    await draws(page, agent(page, "|count"), .5, .9);
    await see(light(page));
    await page.waitForTimeout(300);
    equal(terminal.sizes.length, had);
    await page.mouse.up();
    await see(shown(page, "|count").locator("section.terminal"));
    await page.keyboard.type("two");
    await until(() => terminal.typed === "one two");
    equal(other.typed, "");
    await until(() => terminal.sizes.length > had);
    await page.waitForTimeout(400);
    equal(terminal.sizes.length, had + 1, terminal.sizes.join());
    // it is taken elsewhere by its head, and the keyboard stays as well
    const opened = other.opened;
    await drops(page, head(shown(page, "|count")), .9, .2);
    await stand(page, [shown(page, "|count"), 50, 0, 50, 100]);
    await page.keyboard.type(" three");
    await until(() => terminal.typed === "one two three");
    // nor does a press on that take it
    await head(shown(page, "|count")).click();
    await page.keyboard.type("!");
    await until(() => terminal.typed === "one two three!");
    deepEqual([other.typed, other.opened], ["", opened]);
  } },

  "nothing begins anew as something is shown beside it, goes elsewhere or is taken away: a form keeps its words, and a chat its place": { ...PC, size: { width: 1500, height: 900 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("count", { status: "working" });
    await withForm(page, pc);
    pc.say("count", ...Array.from({ length: 60 }, (_, i) => ({ type: "text" as const, id: `line${i}`, at: Date.now(), text: `Line ${i}` })));
    await open("/pane/pay/chat");
    await come(page);
    const field = formOf(page).locator("input"), count = shown(page, "|count"), refund = shown(page, "|refund");
    await field.fill("half");
    await drops(page, agent(page, "|count"), .5, .95);
    await count.getByRole("button", { name: "Switch to the chat" }).click();
    await see(count.getByText("Line 59", { exact: true }));
    const chat = count.locator(".chat .scroller"), /** The first line of it that is in sight. */ top = (): Promise<string> => chat.evaluate((box) => { const { top } = box.getBoundingClientRect(); return [...box.querySelectorAll("p")].find((line) => line.getBoundingClientRect().bottom > top + 1)?.textContent ?? ""; }), at = async (): Promise<string> => `${await field.inputValue()} ${await top()}`;
    await chat.hover();
    await page.mouse.wheel(0, -900);
    await until(async () => !/^Line 5/.test(await top()));
    await page.waitForTimeout(400);
    const was = await at();
    // one that is taken out of the page and put there again begins anew, whatever it holds
    await page.evaluate("globalThis.moved = 0; new MutationObserver((all) => { for (const { removedNodes } of all) for (const one of removedNodes) if (one.matches('[data-pane]') || one.querySelector('[data-box]')) moved += 1; }).observe(document.querySelector('[data-around]'), { childList: true }), 0");
    await drops(page, agent(page, "|refund"), .1, .3);
    await see(refund);
    equal(await at(), was);
    await drops(page, head(refund), .95, .3);
    await stand(page, [refund, 50, 0, 50, 50]);
    equal(await at(), was);
    // behind the other and before it again, in whatever order they are read
    await drops(page, head(refund), .95, .75);
    await stand(page, [count, 0, 50, 50, 50], [refund, 50, 50, 50, 50]);
    await drops(page, head(refund), .5, .03);
    await stand(page, [refund, 0, 0, 100, 25], [count, 0, 50, 100, 50]);
    deepEqual([await at(), await page.evaluate("moved")], [was, 0]);
    await away(refund).click();
    await gone(refund);
    await settles(page);
    equal(await at(), was);
  } },

  // Chromium tells of a mouse that was pressed in the page also where it is over another page in it
  "a mouse that is let go of over a page in a box before anybody heard of its way there has nothing with it as it comes back": { ...PC, on: "webkit", async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("count", { status: "working" });
    await withForm(page, pc);
    await open("/pane/pay/chat");
    await movable(page);
    await come(page);
    await formOf(page).locator("input").waitFor();
    const form = await middle(page.locator("[data-box='1'] iframe"));
    for (const what of [agent(page, "|count"), tab(page, "export")]) {
      await what.hover();
      await page.mouse.down();
      await page.mouse.move(...form);
      await page.mouse.up();
      for (const x of [500, 520, 540]) await page.mouse.move(x, 400);
      await settles(page);
      equal(await page.locator("[data-lifted], [data-drawn], [data-lit]").count(), 0);
    }
    // the head of what is shown is for nothing else, and is heard from the first
    const count = shown(page, "|count");
    await drops(page, agent(page, "|count"), .1, .5);
    await head(count).hover();
    await page.mouse.down();
    await page.mouse.move(...await middle(page.locator("[data-box='1'] iframe")));
    await see(light(page));
    await page.mouse.up();
    await stand(page, [count, 50, 0, 50, 100]);
  } },

  "what is let go of nowhere, or was lost, is shown nowhere, who typed goes on where they were, and the next click is a click": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("count", { status: "working" });
    await open("/pane/pay/chat");
    await movable(page);
    await come(page);
    const typed = page.locator("[data-pane='pay']").getByRole("combobox"), spaces = page.locator(".workspace a");
    const over: [string, () => Promise<unknown>][] = [
      ["Escape", () => page.keyboard.press("Escape")], ["the window loses the focus", () => page.evaluate("window.dispatchEvent(new Event('blur'))")], ["back over the list", async () => page.mouse.move(...await middle(agent(page, "|refund")))],
    ];
    for (const [, ends] of over) {
      await draws(page, agent(page, "|count"), .9, .5);
      await see(light(page));
      await ends();
      await gone(light(page));
      await page.mouse.up();
      await until(async () => await page.locator("[data-lifted], [data-drawn]").count() === 0);
      equal(await page.locator("[data-box='']").count(), 0);
      equal(new URL(page.url()).pathname, "/pane/pay/chat");
      await page.keyboard.type("on");
    }
    equal(await typed.inputValue(), "ononon");
    // the tab in front has it itself: nothing is lit
    await draws(page, agent(page, "|pay"), .9, .5);
    await see(page.locator("[data-drawn]"));
    await settles(page);
    equal(await light(page).count(), 0);
    await page.mouse.up();
    // it goes to another part of the list meanwhile, and is still held; and it ends
    await draws(page, agent(page, "|refund"), .9, .5);
    await see(light(page));
    pc.change("refund", { status: "done" });
    await page.waitForTimeout(400);
    await see(light(page));
    const lost = async (...of: string[]): Promise<void> => { pc.gone(...of); await gone(light(page)); };
    const none = async (): Promise<void> => { await page.mouse.up(); await settles(page); equal(await page.locator("[data-box='']").count(), 0); };
    await lost("tab:refund-tab", "pane:refund", "workspace:refund");
    await none();
    // so does a tab, and what the row of a workspace leads to while that row stays
    await draws(page, tab(page, "export"), .9, .5);
    await see(light(page));
    await lost("tab:export-tab", "pane:export");
    await none();
    // and the pane that a tab would be shown by, while that goes on with the other one in it
    const both = (...panes: string[]): void => pc.put({ ...pc.entities.get("workspace:checkout") as Workspace, panes: ["pay", ...panes], tabs: ["pay-tab", "retry-tab"] }, { kind: "tab", id: "retry-tab", name: null, shape: panes[1] ? { split: "right", share: .5, first: { pane: panes[0]! }, second: { pane: panes[1] } } : { pane: panes[0]! }, alone: null });
    pc.put({ ...pc.entities.get("pane:retry") as Pane, id: "help", title: "도움말" });
    both("help", "retry");
    await see(tab(page, "retry").getByText("1/2"));
    await draws(page, tab(page, "retry"), .9, .5);
    await see(light(page));
    both("retry");
    await lost("pane:help");
    await see(tab(page, "retry"));
    await none();
    await draws(page, spaces.filter({ hasText: "brave-valley" }).first(), .9, .5);
    await see(light(page));
    pc.put({ ...pc.entities.get("workspace:stock") as Workspace, panes: ["log"], tabs: ["log-tab"], front: "log" });
    await lost("tab:count-tab", "pane:count");
    equal(await page.locator("[data-lifted]").count(), 1);
    await none();
    await agent(page, "|retry").getByRole("link").click();
    await until(() => new URL(page.url()).pathname.startsWith("/pane/retry"));
    deepEqual(pc.layouts, []);
  } },

  "over the list that is folded away and has come for a moment nothing is lit, and what is taken out of it is shown as ever": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("count", { status: "working" });
    await page.addInitScript(() => { localStorage.setItem("ovis:next-list-folded", "1"); localStorage.setItem("ovis:settings", JSON.stringify({ sidebarPeek: true })); });
    await open("/pane/pay/chat");
    const { list, onButton, away: leaves, ready } = peeking(page);
    await ready();
    await leaves();
    await onButton();
    await see(list);
    await come(page);
    const [x, y] = await middle(agent(page, "|count")), all = (await page.locator("[data-around]").boundingBox())!;
    await agent(page, "|count").hover();
    await page.mouse.down();
    await page.mouse.move(x + 40, y + 60, { steps: 4 });
    await see(page.locator("[data-lifted]"));
    await settles(page);
    equal(await light(page).count(), 0);
    await page.mouse.move(all.x + all.width * .9, all.y + all.height / 2, { steps: 6 });
    await says(page, "Right of 결제 중복 막기", "Only shown here, it stays in brave-valley");
    await page.mouse.up();
    await see(shown(page, "|count"));
    await gone(list);
  } },

  "what an earlier page had put beside the pane stands at its right as it did, and the menu puts the next one under it": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("count", { status: "working" });
    await page.addInitScript(() => { if (!localStorage.getItem("ovis:next-boxes-agents")) localStorage.setItem("ovis:next-boxes-agents", JSON.stringify([["|checkout", [{ pane: "pay", at: "agent/%7Ccount", run: "first", id: 2, was: [], nth: 0 }]]])); });
    const boxes = await held(page, /\/assets\/boxes-[^/]+\.js$/);
    await open("/pane/pay/chat");
    const count = shown(page, "|count"), refund = shown(page, "|refund"), pay = pane(page, "pay"), line = page.getByRole("separator", { name: "Resize split" });
    await line.waitFor();
    await stand(page, [pay, 0, 0, 50, 100]);
    // the line may be here before what is shown: where it is drawn aside then it stands as well
    const all = (await page.locator("[data-around]").boundingBox())!;
    await page.mouse.move(all.x + all.width * .5, all.y + all.height * .3);
    await page.mouse.down();
    await page.mouse.move(all.x + all.width * .6, all.y + all.height * .3, { steps: 5 });
    await page.mouse.up();
    equal(await count.count(), 0);
    await boxes();
    await see(count);
    await page.reload();
    await come(page);
    await stand(page, [pay, 0, 0, 60, 100], [count, 60, 0, 40, 100]);
    await menuOf(page, agent(page, "|refund"));
    await entry(page, "Open beside").click();
    await stand(page, [pay, 0, 0, 60, 100], [count, 60, 0, 40, 50], [refund, 60, 50, 40, 50]);
    // one that is there already is not offered again
    equal((await menuOf(page, agent(page, "|refund"))).includes("Open beside"), false);
  } },

  "on a tablet a finger that has rested on an agent shows it on the screen, and one that only rests has its menu": { size: { width: 1180, height: 820 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("count", { status: "working" });
    await open("/pane/pay/chat");
    await come(page);
    const all = (await page.locator("[data-around]").boundingBox())!, count = shown(page, "|count"), sheet = page.getByRole("menu");
    await agent(page, "|count").scrollIntoViewIfNeeded();
    const lifts = finger(page, await middle(agent(page, "|count")), 650, [all.x + all.width * .85, all.y + all.height / 2], 1200);
    await says(page, "Right of 결제 중복 막기", "Only shown here, it stays in brave-valley");
    await see(page.locator("[data-lifted]"));
    await lifts;
    await see(count);
    await stand(page, [count, 50, 0, 50, 100]);
    equal(await sheet.count(), 0);
    equal(new URL(page.url()).pathname, "/pane/pay/chat");
    // the words are to be read also where there is no room for them above the finger
    await agent(page, "|refund").scrollIntoViewIfNeeded();
    const [x, y] = await middle(agent(page, "|refund")), above = finger(page, [x, y], 650, [all.x + all.width * .25, all.y + all.height * .13], 1200);
    await says(page, "Above 결제 중복 막기", "Only shown here, it stays in 환불 화면");
    await above;
    await stand(page, [shown(page, "|refund"), 0, 0, 50, 50], [count, 50, 0, 50, 100]);
    await away(shown(page, "|refund")).tap();
    await gone(shown(page, "|refund"));
    await finger(page, [x, y], 650, [x, y]);
    await see(sheet.getByText("Open beside"));
    await until(async () => await page.locator("[data-lifted], [data-drawn]").count() === 0);
    deepEqual(pc.layouts, []);
  } },

  "a phone that is held on its side shows one pane, and a finger that rests on an agent has its menu at once": { size: { width: 844, height: 390 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open("/pane/pay/chat");
    await come(page);
    await agent(page, "|refund").scrollIntoViewIfNeeded();
    const all = (await page.locator("main").boundingBox())!, lifts = finger(page, await middle(agent(page, "|refund")), 650, [all.x + all.width * .8, all.y + all.height / 2], 500);
    await see(page.getByRole("menu"));
    equal(await page.locator("[data-lifted], [data-lit]").count(), 0);
    await lifts;
    equal(await page.locator("[data-box='']").count(), 0);
  } },
};

/** A page with a form stands in a box beside the pane: it is a page of its own, and hears what the mouse does over it. */
async function withForm(page: Page, pc: ScriptedPc): Promise<void> {
  pc.files.set("/home/me/shop/form.html", "<h1>Order</h1><input>");
  await page.addInitScript(() => { if (window === top) localStorage.setItem("ovis:next-boxes", JSON.stringify([["|checkout", [{ id: 1, pane: "pay", at: "file/form.html", was: [] }]]])); });
}
const formOf = (page: Page): FrameLocator => page.locator("[data-box='1']").frameLocator("iframe").frameLocator("iframe");

/** A finger comes down there, rests for so long, goes on to the other point, stays and is lifted. In Chromium it is one of the browser's own; WebKit has none for a script. */
async function finger(page: Page, from: [x: number, y: number], ms: number, to: [x: number, y: number], stays = 0): Promise<void> {
  const steps = Array.from({ length: 12 }, (_, i) => from.map((at, way) => at + (to[way]! - at) * (i + 1) / 12) as [number, number]), long = (ms: number, at: [number, number]) => Array.from({ length: Math.ceil(ms / 30) + 1 }, () => ({ 1: at }));
  if (page.context().browser()!.browserType().name() === "webkit") return fingers(page, [...long(ms, from), ...steps.map((at) => ({ 1: at })), ...long(stays, to)], 30);
  const own = await page.context().newCDPSession(page), tell = (type: "touchStart" | "touchMove" | "touchEnd", at?: [number, number]) => own.send("Input.dispatchTouchEvent", { type, touchPoints: at ? [{ x: at[0], y: at[1] }] : [] });
  await tell("touchStart", from);
  await Bun.sleep(ms);
  for (const at of steps) { await tell("touchMove", at); await Bun.sleep(16); }
  await Bun.sleep(stays);
  await tell("touchEnd");
}
