import { deepEqual, equal, ok } from "node:assert/strict";
import type { Locator, Page } from "playwright-core";
import type { Change, Pc, Tab } from "../../../packages/wire/v1.ts";
import { projectNextSettings } from "../../../packages/wire/preferences.ts";
import { movesOn } from "./moves.ts";
import type { ScriptedPc } from "./server.ts";
import { come, held, movable, settles } from "./ways.menus.ts";
import { middle } from "./ways.terminal.ts";
import { gone, see, until, type Ways } from "./ways.ts";

/** A program that is drawn by its own head really moves, for everybody who looks at that PC. */
const DESK = { size: { width: 1300, height: 860 }, device: { platform: "Linux x86_64", touch: 0 } };
const pane = (page: Page, id: string): Locator => page.locator(`[data-pane="${id}"]`), head = (page: Page, id: string): Locator => pane(page, id).locator("header a").first(), tab = (page: Page, id: string): Locator => page.locator(`[data-tab="${id}-tab"]`);
const light = (page: Page): Locator => page.locator("[role=status][data-lit]"), line = (page: Page): Locator => page.locator("[data-moved]"), row = (page: Page, workspace: string): Locator => page.locator(`[data-menu="workspace:${workspace}"]`).first();
const words = async (page: Page, ...lines: string[]): Promise<void> => { await until(async () => (await light(page).locator("p").allTextContents()).join("|") === lines.join("|")); };
const moves = (pc: ScriptedPc): Change[] => pc.layouts.filter(({ do: what }) => what === "put" || what === "own_tab" || what === "swap" || what === "to_workspace");
/** pay beside export in one tab, and retry in the next. */
function two(pc: ScriptedPc): ReturnType<typeof movesOn> {
  pc.gone("question:q1", "tab:export-tab");
  pc.put({ kind: "tab", id: "pay-tab", name: null, shape: { split: "right", share: .5, first: { pane: "pay" }, second: { pane: "export" } }, alone: null }, { ...pc.entities.get("workspace:checkout") as Extract<ReturnType<typeof pc.entities.get>, { kind: "workspace" }>, tabs: ["pay-tab", "retry-tab"] });
  return movesOn(pc);
}
async function begins(page: Page, open: (path: string) => Promise<unknown>): Promise<void> { await open("/pane/pay/chat"); await movable(page); await come(page); }
/** The mouse takes it, goes to that point of `on`, both from 0 to 1, and holds it there. */
async function draws(page: Page, what: Locator, on: Locator, x: number, y: number): Promise<void> {
  await what.hover();
  await page.mouse.down();
  const box = (await on.boundingBox())!;
  await page.mouse.move(box.x + box.width * x, box.y + box.height * y, { steps: 8 });
}
const shape = (pc: ScriptedPc, id: string): string => JSON.stringify((pc.entities.get(`tab:${id}`) as Tab | undefined)?.shape ?? null);
const inHand = (page: Page): Locator => page.locator("[data-drawn], [data-lifted], [data-lit], [data-onto], [data-line]");

export const MOVE_WAYS: Ways = {
  "a pane goes under another one by its head: where is lit and said before, the light waits for the PC, what is typed stays where it was, and Undo leads back": { ...DESK, async walk({ page, pc, open }) {
    const does = two(pc), before = shape(pc, "pay-tab");
    await begins(page, open);
    // somebody looks at it on another device
    const other = await page.context().newPage(), stands = async (how: "beside" | "under"): Promise<void> => { await until(async () => {
      const [pay, it] = await Promise.all([pane(other, "pay").boundingBox(), pane(other, "export").boundingBox()]);
      return pay !== null && it !== null && (how === "under" ? it.y >= pay.y + pay.height - 2 && Math.abs(it.x - pay.x) < 2 : it.x >= pay.x + pay.width - 2 && Math.abs(it.y - pay.y) < 2);
    }); };
    await other.goto(new URL("/pane/export/chat", page.url()).href);
    await stands("beside");
    await page.bringToFront();
    const answers = Promise.withResolvers<void>(), box = pane(page, "pay").locator(".composer textarea");
    await box.click();
    await page.keyboard.type("one ");
    pc.onChange = async (change) => { await answers.promise; return does(change); };
    await draws(page, head(page, "export"), pane(page, "pay"), .5, .9);
    await words(page, "Under 결제 중복 막기", "Moves on all your devices");
    await see(page.locator("[data-lifted]"));
    const half = (await light(page).boundingBox())!, whole = (await pane(page, "pay").boundingBox())!;
    ok(Math.abs(half.height - whole.height / 2) < 2 && Math.abs(half.y - whole.y - whole.height / 2) < 2 && Math.abs(half.width - whole.width) < 2);
    await page.mouse.up();
    // it is drawn elsewhere, and no press on it: whoever types goes on
    equal(new URL(page.url()).pathname, "/pane/pay/chat");
    await page.keyboard.type("two ");
    await see(page.locator("[data-lit][data-waits]"));
    equal(shape(pc, "pay-tab"), before);
    answers.resolve();
    await gone(light(page));
    await page.keyboard.type("three");
    equal(await box.inputValue(), "one two three");
    deepEqual(moves(pc), [{ do: "put", pane: "export", beside: "pay", side: "down", from: "pay-tab", in: "pay-tab", run: "first" }]);
    equal(shape(pc, "pay-tab"), JSON.stringify({ split: "down", share: .5, first: { pane: "pay" }, second: { pane: "export" } }));
    await see(line(page).getByText("내보내기 버튼 was moved"));
    await stands("under");
    pc.onChange = does;
    await line(page).getByRole("button", { name: "Undo" }).click();
    await until(() => shape(pc, "pay-tab") === before);
    await gone(line(page));
    await stands("beside");
    await page.keyboard.type("!");
    equal(await box.inputValue(), "one two three!");
  } },

  "in the middle of its tab a pane changes places, on a tab it joins that, and between two it has a tab of its own": { ...DESK, async walk({ page, pc, open }) {
    const does = two(pc);
    // the PC may tell of it before it answers
    pc.onChange = async (change) => { const made = does(change); await Bun.sleep(500); return made; };
    await begins(page, open);
    await draws(page, head(page, "pay"), pane(page, "export"), .5, .5);
    await words(page, "Change places with 내보내기 버튼", "Moves on all your devices");
    await page.mouse.up();
    await until(() => shape(pc, "pay-tab").startsWith('{"split":"right","share":0.5,"first":{"pane":"export"}'));
    await line(page).getByRole("button", { name: "Undo" }).waitFor({ timeout: 2_500 });
    pc.onChange = does;
    await draws(page, head(page, "export"), tab(page, "retry"), .5, .5);
    await see(page.locator("[data-tab='retry-tab'][data-onto]"));
    await see(page.getByText("Right of 재시도 테스트, in this tab"));
    equal(await page.locator("[data-line]").count(), 0);
    // what is lit waits for the PC here too
    let answers = Promise.withResolvers<void>();
    pc.onChange = async (change) => { await answers.promise; return does(change); };
    await page.mouse.up();
    await until(() => moves(pc).length === 2);
    await see(page.locator("[data-tab='retry-tab'][data-onto]"));
    answers.resolve();
    await until(() => shape(pc, "retry-tab") === JSON.stringify({ split: "right", share: .5, first: { pane: "retry" }, second: { pane: "export" } }));
    await see(line(page).getByText("내보내기 버튼 is in checkout-api now"));
    await line(page).getByRole("button", { name: "Go there" }).click();
    await page.waitForURL("**/pane/export/**");
    await settles(page);
    await draws(page, head(page, "export"), tab(page, "pay"), .05, .5);
    await see(page.locator("[data-tab='pay-tab'][data-line=before]"));
    await see(page.getByText("A tab of its own", { exact: true }));
    answers = Promise.withResolvers<void>();
    await page.mouse.up();
    await until(() => moves(pc).length === 3);
    await see(page.locator("[data-tab='pay-tab'][data-line=before]"));
    answers.resolve();
    deepEqual(moves(pc).at(-1), { do: "own_tab", pane: "export", workspace: "checkout", before: "pay-tab", from: "retry-tab", run: "first" });
    await see(page.locator("[data-tab^='made'] >> nth=0"));
    // who is in it goes along
    equal(new URL(page.url()).pathname.startsWith("/pane/export/"), true);
    // The new tab can be drawn before the move's acknowledgement clears the drag indicators.
    await until(async () => await inHand(page).count() === 0);
  } },

  "a tab with a name joins a pane on the screen, its pane is called so from then on, and Undo gives it back its tab and its name": { ...DESK, async walk({ page, pc, open }) {
    two(pc);
    pc.put({ kind: "tab", id: "retry-tab", name: "야간 점검", shape: { pane: "retry" }, alone: null });
    await begins(page, open);
    await draws(page, page.locator(".agents [data-row='|refund']"), page.locator("[data-around]"), .95, .5);
    await see(light(page));
    await page.mouse.up();
    const other = page.locator("[data-box='']");
    await see(other);
    await draws(page, tab(page, "retry").getByRole("link"), other, .5, .9);
    await words(page, "Under 환불 단추 만들기", "Only shown here, its tab stays");
    equal(await page.locator("[data-lifted]").count(), 1);
    const to = (await pane(page, "export").boundingBox())!;
    await page.mouse.move(to.x + to.width * .5, to.y + to.height * .06, { steps: 6 });
    await words(page, "Above 내보내기 버튼", "Moves on all your devices");
    // on what is only shown it is shown too, and stays; one likeness goes with the mouse either way, and stands beside it
    equal(await page.locator("[data-lifted]").count(), 1);
    const at = (await page.locator("[data-lifted]").boundingBox())!, over = (await pane(page, "export").boundingBox())!;
    ok(Math.abs(at.x - over.x - over.width / 2) < 60, JSON.stringify(at));
    await page.mouse.up();
    await see(pane(page, "retry"));
    await until(() => pc.layouts.length === 2);
    deepEqual(pc.layouts, [{ do: "put", pane: "retry", beside: "export", side: "up", from: "retry-tab", in: "pay-tab", run: "first" }, { do: "name", pane: "retry", name: "야간 점검" }]);
    equal(await page.locator("[data-tab]").count(), 1);
    await line(page).getByRole("button", { name: "Undo" }).click();
    await until(() => pc.layouts.length === 5);
    await until(async () => await page.locator("[data-tab]").count() === 2);
    deepEqual(pc.layouts.slice(2), [{ do: "own_tab", pane: "retry", workspace: "checkout", before: null, from: "pay-tab", run: "first" }, { do: "name_tab", tab: "made1-tab", name: "야간 점검" }, { do: "name", pane: "retry", name: "" }]);
    // what somebody has called it since, it is called
    const again = (await pane(page, "export").boundingBox())!;
    await tab(page, "made1").getByRole("link").hover();
    await page.mouse.down();
    await page.mouse.move(again.x + again.width * .5, again.y + again.height * .06, { steps: 8 });
    await words(page, "Above 내보내기 버튼", "Moves on all your devices");
    await page.mouse.up();
    await until(() => pc.layouts.length === 7);
    await see(line(page).getByRole("button", { name: "Undo" }));
    pc.change("retry", { title: "아침 점검" });
    await see(line(page).getByText("아침 점검"));
    await line(page).getByRole("button", { name: "Undo" }).click();
    await until(async () => await page.locator("[data-tab]").count() === 2);
    await page.waitForTimeout(600);
    deepEqual(pc.layouts.slice(7).map(({ do: what }) => what), ["own_tab"]);
  } },

  "a pane with a name of its own keeps it, its tab has its name back, and Undo goes once the tab that it stood before is gone or another run began": { ...DESK, async walk({ page, pc, open }) {
    const does = two(pc), checkout = (): Extract<ReturnType<typeof pc.entities.get>, { kind: "workspace" }> => pc.entities.get("workspace:checkout") as ReturnType<typeof checkout>;
    pc.change("retry", { named: true });
    pc.put({ kind: "tab", id: "retry-tab", name: "야간 점검", shape: { pane: "retry" }, alone: null }, { ...checkout(), tabs: ["retry-tab", "pay-tab"] });
    await begins(page, open);
    const joins = async (which: Locator): Promise<void> => {
      await which.hover();
      await page.mouse.down();
      const to = (await pane(page, "export").boundingBox())!;
      await page.mouse.move(to.x + to.width * .5, to.y + to.height * .06, { steps: 8 });
      await see(light(page));
      await page.mouse.up();
    }, undo = line(page).getByRole("button", { name: "Undo" });
    await joins(tab(page, "retry").getByRole("link"));
    await undo.click();
    await until(() => pc.layouts.length === 3);
    deepEqual(pc.layouts.map(({ do: what }) => what), ["put", "own_tab", "name_tab"]);
    await see(page.locator("[data-tab='made1-tab']"));
    await joins(tab(page, "made1").getByRole("link"));
    await see(undo);
    // the tab that it stood before goes elsewhere, and nothing in it changes
    const { tabs, panes } = checkout();
    pc.put({ ...checkout(), tabs: [], panes: [] }, { ...pc.entities.get("workspace:refund") as ReturnType<typeof checkout>, tabs: [...(pc.entities.get("workspace:refund") as ReturnType<typeof checkout>).tabs, ...tabs], panes: [...(pc.entities.get("workspace:refund") as ReturnType<typeof checkout>).panes, ...panes] });
    await gone(undo);
    // nor where somebody took it on before it was seen where it went
    const refund = (pc.entities.get("workspace:refund") as ReturnType<typeof checkout>).tabs[0]!;
    pc.onChange = (change) => { const made = does(change); if (change.do === "put") does({ do: "put", pane: "export", beside: "refund", side: "right", from: change.in, in: refund }); return made; };
    await draws(page, head(page, "export"), pane(page, "retry"), .5, .06);
    await page.mouse.up();
    await see(line(page).getByRole("button", { name: "Go there" }));
    await page.waitForTimeout(600);
    equal(await undo.count(), 0);
    does({ do: "put", pane: "export", beside: "pay", side: "right", from: refund, in: "pay-tab" });
    await see(pane(page, "export"));
    const before = moves(pc).length;
    // nor is there one to what another run did, where the same ids are other panes
    const answers = Promise.withResolvers<void>();
    pc.onChange = async (change) => { const made = does(change); await answers.promise; return made; };
    await draws(page, head(page, "export"), pane(page, "pay"), .1, .5);
    await page.mouse.up();
    await until(() => moves(pc).length === before + 1);
    pc.put({ ...pc.entities.get("pc") as Pc, run: "second" });
    await settles(page);
    answers.resolve();
    await gone(light(page));
    await page.waitForTimeout(600);
    equal(await undo.count(), 0);
  } },

  "a pinned tab that joins another one does not pin that, and Undo pins it again": { ...DESK, async walk({ page, pc, open }) {
    two(pc);
    for (const id of ["pay", "export", "retry"]) pc.change(id, { term: `term_${id}` });
    Object.assign(pc.preferences, { pinnedTabs: ["local||term_retry"] });
    pc.put({ ...pc.entities.get("pc") as Pc, settings: projectNextSettings(pc.preferences) });
    await begins(page, open);
    await see(page.locator("[data-tab='retry-tab'][data-pinned]"));
    await draws(page, tab(page, "retry").getByRole("link"), pane(page, "export"), .5, .06);
    await page.mouse.up();
    await see(pane(page, "retry"));
    await until(() => (pc.preferences["pinnedTabs"] as string[]).length === 0);
    await gone(page.locator("[data-pinned]"));
    await line(page).getByRole("button", { name: "Undo" }).click();
    await see(page.locator("[data-tab^='made'][data-pinned]"));
    deepEqual(pc.preferences["pinnedTabs"], ["local||term_retry"]);
    // also of a tab that has its pin by the very pane that goes
    Object.assign(pc.preferences, { pinnedTabs: ["local||term_export"] });
    pc.put({ ...pc.entities.get("pc") as Pc, settings: projectNextSettings(pc.preferences) });
    await see(page.locator("[data-tab='pay-tab'][data-pinned]"));
    await draws(page, head(page, "export"), page.locator("[data-tab^='made']"), .5, .5);
    await page.mouse.up();
    await until(() => (pc.preferences["pinnedTabs"] as string[]).length === 0);
    await line(page).getByRole("button", { name: "Undo" }).click();
    await see(page.locator("[data-tab='pay-tab'][data-pinned]"));
    // also where the PC that keeps the pins is slow to take it away
    Object.assign(pc.preferences, { pinnedTabs: ["local||term_export"] });
    pc.put({ ...pc.entities.get("pc") as Pc, settings: projectNextSettings(pc.preferences) });
    const writes = (): number => pc.parts.filter((path) => path.includes("preferences")).length, had = writes(), done = pc.preferencesPuts.length, answers = pc.hold(/preferences/);
    await draws(page, head(page, "export"), page.locator("[data-tab^='made']"), .5, .5);
    await page.mouse.up();
    await until(() => writes() === had + 1);
    await line(page).getByRole("button", { name: "Undo" }).click();
    await until(() => shape(pc, "pay-tab").includes("export"));
    await page.waitForTimeout(600);
    equal(writes(), had + 1);
    answers();
    await until(() => pc.preferencesPuts.length === done + 2);
    ok((pc.preferences["pinnedTabs"] as string[]).includes("local||term_export"));
  } },

  "into a workspace of the list goes a pane by its head and an agent by its row, with where it works on; and nothing goes to another PC": { ...DESK, async walk({ page, pc, open }) {
    const does = two(pc);
    pc.change("export", { folder: "/home/me/shop" });
    await begins(page, open);
    await draws(page, head(page, "export"), row(page, "/pc/mini|cli"), .5, .5);
    await see(page.getByText("A running program stays on its PC"));
    equal(await page.locator("[data-onto]").count(), 0);
    await page.mouse.up();
    equal(pc.layouts.length, 0);
    await draws(page, head(page, "export"), row(page, "|refund"), .5, .5);
    await see(row(page, "|refund").and(page.locator("[data-onto]")));
    await see(page.getByText("A tab of its own in 환불 화면"));
    await page.mouse.up();
    await until(() => moves(pc).length === 1);
    deepEqual(moves(pc)[0], { do: "own_tab", pane: "export", workspace: "refund", before: null, from: "pay-tab", run: "first" });
    await see(line(page).getByText("내보내기 버튼 is in 환불 화면 now"));
    // the screen stays where it is
    equal(new URL(page.url()).pathname, "/pane/pay/chat");
    await line(page).getByRole("button", { name: "Undo" }).click();
    await until(() => shape(pc, "pay-tab") === JSON.stringify({ split: "right", share: .5, first: { pane: "pay" }, second: { pane: "export" } }));
    // one that somebody took to another tab while it was in the hand stays there
    await draws(page, page.locator(".agents [data-row='|export']"), row(page, "|refund"), .5, .5);
    await see(page.getByText("A tab of its own in 환불 화면"));
    does({ do: "own_tab", pane: "export", workspace: "checkout", before: null, from: "pay-tab" });
    await gone(page.getByText("A tab of its own in 환불 화면"));
    await page.mouse.up();
    equal(moves(pc).length, 2);
    // to the terminals that are in no workspace one goes too, and back
    const refund = pc.entities.get("workspace:refund") as Extract<ReturnType<typeof pc.entities.get>, { kind: "workspace" }>;
    pc.put({ ...refund, loose: true });
    await settles(page);
    await draws(page, tab(page, "retry").getByRole("link"), row(page, "|refund"), .5, .5);
    await see(row(page, "|refund").and(page.locator("[data-onto]")));
    await page.mouse.up();
    await until(() => moves(pc).length === 3);
    deepEqual(moves(pc).pop(), { do: "to_workspace", pane: "retry", workspace: "refund" });
    pc.layouts.pop();
    await line(page).getByRole("button", { name: "Undo" }).click();
    await until(() => (pc.entities.get("workspace:checkout") as typeof refund).panes.includes("retry"));
    pc.layouts.pop();
    pc.put({ ...pc.entities.get("workspace:refund") as typeof refund, loose: undefined });
    await gone(line(page));
    // in the list one arranges the list
    await draws(page, page.locator(".agents [data-row='|retry']"), row(page, "|refund"), .5, .5);
    await see(page.getByText("A tab of its own in 환불 화면"));
    const { id: from } = [...pc.entities.values()].find((one): one is Tab => one.kind === "tab" && JSON.stringify(one.shape) === '{"pane":"retry"}')!;
    await page.mouse.up();
    await until(() => moves(pc).length === 3);
    deepEqual(moves(pc)[2], { do: "own_tab", pane: "retry", workspace: "refund", before: null, from, run: "first" });
  } },

  "nothing is asked for where a pane is let go of on nothing, on itself or with Escape, and a press on its head is a press": { ...DESK, async walk({ page, pc, open }) {
    two(pc);
    await begins(page, open);
    await draws(page, head(page, "export"), pane(page, "pay"), .1, .5);
    await see(light(page));
    await page.keyboard.press("Escape");
    equal(await inHand(page).count(), 0);
    await page.mouse.up();
    for (const [on, x, y] of [[pane(page, "export"), .5, .5], [pane(page, "pay"), .9, .5]] as const) {
      // on itself, and where it stands
      await draws(page, head(page, "export"), on, x, y);
      await settles(page);
      equal(await light(page).count(), 0);
      await page.mouse.up();
    }
    equal(pc.layouts.length, 0);
    equal(new URL(page.url()).pathname, "/pane/pay/chat");
    await head(page, "export").click();
    await page.waitForURL("**/pane/export/**");
    // beside its name too
    await pane(page, "pay").locator("header > :first-child").click();
    await page.waitForURL("**/pane/pay/**");
    // it ends while somebody has it
    await settles(page);
    await draws(page, head(page, "export"), pane(page, "pay"), .1, .5);
    await see(light(page));
    pc.put({ ...pc.entities.get("tab:pay-tab") as Tab, shape: { pane: "pay" } });
    pc.gone("pane:export");
    await gone(light(page));
    await page.mouse.up();
    equal(pc.layouts.length, 0);
  } },

  "on a device that may only watch and on an older PC no head is a handle, and a tab is only shown there as ever": { ...DESK, async walk({ page, pc, open }) {
    two(pc);
    pc.put({ ...pc.entities.get("pc") as Pc, puts: undefined });
    await begins(page, open);
    await draws(page, head(page, "export"), pane(page, "pay"), .1, .5);
    await settles(page);
    equal(await inHand(page).count(), 0);
    await page.mouse.up();
    await draws(page, tab(page, "retry").getByRole("link"), pane(page, "pay"), .1, .5);
    await words(page, "Left of 결제 중복 막기", "Only shown here, its tab stays");
    await page.keyboard.press("Escape");
    await page.mouse.up();
    pc.put({ ...pc.entities.get("pc") as Pc, puts: true });
    pc.watch = true;
    await page.reload();
    await movable(page);
    await draws(page, head(page, "export"), pane(page, "pay"), .1, .5);
    await settles(page);
    equal(await inHand(page).count(), 0);
    await page.mouse.up();
    equal(pc.layouts.length, 0);
  } },

  "a move whose answer was lost is asked for again by the same number, one that was refused says why, and Undo goes once somebody moved something": { ...DESK, async walk({ page, pc, open }) {
    const does = two(pc);
    await begins(page, open);
    pc.loseNext = 1;
    await draws(page, head(page, "export"), pane(page, "pay"), .5, .1);
    await page.mouse.up();
    await until(() => pc.numbers.length === 2);
    ok(pc.numbers[0] !== undefined && pc.numbers[0] === pc.numbers[1]);
    equal(moves(pc).length, 1);
    ok(shape(pc, "pay-tab").startsWith('{"split":"down"'));
    await see(line(page).getByRole("button", { name: "Undo" }));
    does({ do: "swap", pane: "pay", with: "export" });
    await gone(line(page).getByRole("button", { name: "Undo" }));
    pc.refuses = "Somebody moved it meanwhile";
    await draws(page, head(page, "export"), pane(page, "pay"), .1, .5);
    await page.mouse.up();
    await see(line(page).getByRole("alert").getByText("Not done. Somebody moved it meanwhile"));
    equal(await inHand(page).count(), 0);
  } },

  "a hand that was there before the part that draws it has the pane by its head all the same": { ...DESK, async walk({ page, pc, open }) {
    two(pc);
    const comes = await held(page, /\/assets\/order-[^/]+\.js$/);
    await open("/pane/pay/chat");
    await see(head(page, "export"));
    await page.mouse.move(...await middle(head(page, "export")));
    await page.mouse.down();
    const box = (await pane(page, "pay").boundingBox())!;
    await page.mouse.move(box.x + box.width * .5, box.y + box.height * .9, { steps: 8 });
    equal(await inHand(page).count(), 0);
    await comes();
    await words(page, "Under 결제 중복 막기", "Moves on all your devices");
    await page.mouse.up();
    await until(() => moves(pc).length === 1);
  } },
};
