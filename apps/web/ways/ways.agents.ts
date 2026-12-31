import { deepEqual, equal, match, ok } from "node:assert/strict";
import type { Locator, Page } from "playwright-core";
import { projectNextSettings } from "../../../packages/wire/preferences.ts";
import type { Pane, Pc, Workspace } from "../../../packages/wire/v1.ts";
import type { Way } from "./run.ts";
import type { ScriptedPc } from "./server.ts";
import { talk } from "./shop.ts";
import { come, entry, menuOf, rest, row } from "./ways.menus.ts";
import { box, enters, gone, picks, ringsOf, see, tap, until, type Ways } from "./ways.ts";

const DESK = { size: { width: 1300, height: 900 }, device: { platform: "Linux x86_64", touch: 0 } };
/** What the page writes next to its PC's settings is on its way for half a second. */
const slowOnce = (page: Page): Promise<void> => page.evaluate(() => {
  const real = globalThis.fetch;
  globalThis.fetch = Object.assign(async (...given: Parameters<typeof fetch>) => {
    if (given[0] === "/api/preferences" && given[1]?.method === "PUT") { globalThis.fetch = real; await new Promise((done) => setTimeout(done, 500)); }
    return real(...given);
  }, real);
});
const sheet = (page: Page): Locator => page.getByRole("dialog", { name: "Settings", exact: true });
/** Opens the folds of a page of the settings, where a row may wait. */
const unfolded = async (page: Page): Promise<void> => {
  await see(sheet(page).locator("details").first());
  await sheet(page).locator("details").evaluateAll((all) => { for (const one of all) one.setAttribute("open", ""); });
};
const rowOf = (page: Page, title: string): Locator => page.locator(".agents li > div").filter({ has: page.locator(".title", { hasText: title }) });
const leftOf = (row: Locator): Locator => row.getByRole("img", { name: /^Context / });
/** Whether it is drawn in the colour that has this name. */
const inked = (what: Locator, name: string): Promise<boolean> => what.evaluate((one, name) => {
  const probe = Object.assign(document.createElement("i"), { className: name }), same = (one.append(probe), getComputedStyle(one.parentElement!).color !== "" && getComputedStyle(one).color === getComputedStyle(probe).color);
  probe.remove();
  return same;
}, name);

/** Another device, or today's Ovis, changes what the PC keeps for all of them. `told`: the pages have not heard of it yet. */
function shares(pc: ScriptedPc, settings: Record<string, unknown>, told = true): void {
  pc.preferencesRev++;
  Object.assign(pc.preferences, settings);
  if (told) pc.put({ ...pc.entities.get("pc") as Pc, settings: projectNextSettings(pc.preferences) });
}
const GROUPS = { agentNamedGroups: true, agentGroupNames: ["Tasks", "Replies"], agentGroupOf: { "local:refund": "Tasks" } };
/** Under which heads of the list who stands, from above. */
const heads = (page: Page): Promise<string[]> => page.locator(".agents section").evaluateAll((all) => all.map((one) => `${one.getAttribute("aria-label")}: ${[...one.querySelectorAll(".title")].map((title) => title.textContent).join(", ")}`));
const stand = async (page: Page, ...wanted: string[]): Promise<void> => { let now: string[] = []; await until(async () => { now = await heads(page); return now.join("\n") === wanted.join("\n"); }).catch(() => deepEqual(now, wanted)); };

/** The workspaces with what stands under each, one step in for each, with the number of its pull request and its sign. */
const grown = (page: Page): Promise<string[]> => page.locator(".pc .workspace").evaluateAll((all) => {
  const linesOf = (li: Element, step: number): string[] => {
    const row = li.firstElementChild!, signs = [...row.querySelectorAll("[role=img]")].map((one) => one.getAttribute("aria-label")!).filter((label) => ["Working", "Background", "Done", "Question"].includes(label));
    return [`${"- ".repeat(step)}${[row.querySelector(".title")!.textContent, [...row.querySelectorAll("small .sr-only")].map((one) => one.previousElementSibling?.textContent).find((text) => /^[#+]\d+$/.test(text ?? "")), ...signs].filter(Boolean).join(" ")}`, ...[...li.children].slice(1).flatMap((ul) => [...ul.children].flatMap((one) => linesOf(one, step + 1)))];
  };
  return all.flatMap((one) => linesOf(one, 0));
});
const grows = async (page: Page, ...wanted: string[]): Promise<void> => { let now: string[] = []; await until(async () => { now = await grown(page); return now.join("\n") === wanted.join("\n"); }).catch(() => deepEqual(now, wanted)); };
/** The agents stand under their workspaces on this device, `alone` without the list of all of them. */
const planted = async (page: Page, alone: boolean): Promise<void> => { await page.addInitScript((alone) => { if (localStorage.getItem("ovis:sidebar-agent-tree") === null) { localStorage.setItem("ovis:sidebar-agent-tree", "true"); if (alone) localStorage.setItem("ovis:sidebar-hide-agents-list", "true"); } }, alone); };
/** Two agents more in a worktree that has one, one of them a helper of the other. */
function crowd(pc: ScriptedPc): void {
  const stock = pc.entities.get("workspace:stock") as Workspace, count = pc.entities.get("pane:count") as Pane;
  pc.put({ ...count, id: "bolts", title: "나사 세기", parent: "count", status: "done" }, { kind: "tab", id: "bolts-tab", name: null, shape: { pane: "bolts" }, alone: null }, { ...count, id: "report", title: "재고 보고서" }, { kind: "tab", id: "report-tab", name: null, shape: { pane: "report" }, alone: null },
    { ...stock, panes: ["count", "log", "bolts", "report"], tabs: ["count-tab", "log-tab", "bolts-tab", "report-tab"] });
}

const SIGNS = { classic: "Classic", earlier: "Earlier Ovis", herdr: "Herdr app", dots: "Dots", symbols: "Symbols" } as const;
/** Until the Latin letters of the screens are here, which come behind them: what is measured before is as wide as the device's own. WebKit does not ask again for those that a reload cut off. */
const latin = (page: Page): Promise<void> => until(() => page.evaluate<boolean>(`[...document.fonts].some(({ family, status, unicodeRange }) => family.includes("Ovis Sans") && status === "loaded" && /^U\\+(?:0+-|0*20)/i.test(unicodeRange))`));
const signList = (page: Page): Locator => sheet(page).getByRole("combobox", { name: "Status indicators" });
/** Chooses how the signs are drawn, in the settings that are open. */
async function chooses(page: Page, name: string): Promise<void> {
  await signList(page).click();
  await page.getByRole("option", { name, exact: true }).click();
  await until(async () => (await signList(page).textContent())!.startsWith(name));
}
/** The same from wherever the page is, and what is there of them afterwards behind the settings. */
async function signed(page: Page, name: string): Promise<void> {
  await page.goto(`${new URL(page.url()).origin}/settings/appearance`);
  await unfolded(page);
  await chooses(page, name);
}
/** Each sign in `within`: what is heard of it, and what is seen: its letters, or its colour and whether it is full. */
const drawn = (within: Locator): Promise<string[]> => within.locator("i, svg[role=img]").evaluateAll((all) => all.flatMap((one) => {
  const { width } = one.getBoundingClientRect(), { backgroundColor, borderTopColor, borderTopWidth } = getComputedStyle(one), says = one.getAttribute("aria-label");
  // the mark of an agent, and the colour of a workspace
  if (one.closest(".mark") || one.hasAttribute("style") || width === 0 || (!says && !one.hasAttribute("aria-hidden"))) return [];
  const colour = (name: string): string => { const probe = document.createElement("b"); probe.style.color = `var(--${name})`; one.parentElement!.append(probe); const is = getComputedStyle(probe).color; probe.remove(); return is; };
  const named = (is: string): string => ["behind", "faint", "working"].find((name) => colour(name) === is) ?? is;
  const look = one.textContent || (one.matches(".turns") ? "turns" : one.matches(".breathes") ? "breathes" : one.tagName === "svg" ? "icon" : parseFloat(borderTopWidth) > 0 ? `ring ${named(borderTopColor)}` : `point ${named(backgroundColor)}`);
  return [`${says ?? "-"}: ${look}`];
}));
const draws = async (within: Locator, wanted: string[], why = ""): Promise<void> => { let now: string[] = []; await until(async () => { now = await drawn(within); return now.join("\n") === wanted.join("\n"); }).catch(() => deepEqual(now, wanted, why)); };

/** Who needs somebody, of whom one has stopped; what is done; who works, one of them with only a command left. */
const LOOKS = {
  herdr: { blocked: "!", failed: "icon", done: "point behind", working: "turns", background: "ring behind" }, classic: { blocked: "?", failed: "icon", done: "icon", working: "turns", background: "ring behind" }, earlier: { blocked: "?", failed: "icon", done: "icon", working: "breathes", background: "ring behind" },
  dots: { blocked: "●", failed: "!", done: "●", working: "●", background: "●" }, symbols: { blocked: "×", failed: "!", done: "✓", working: "◐", background: "◐" },
} as const;
/** An agent in each of these ways, with a plain terminal beside one of them, and where their signs stand. */
function eachWay(page: Page, pc: ScriptedPc): Record<"agents" | "tabs" | "head", Locator> {
  pc.gone("question:q1");
  pc.change("retry", { background: true });
  pc.change("count", { failed: true });
  pc.put({ kind: "pane", id: "sh", title: "sh", folder: "/home/me/shop", agent: null, status: "idle", since: 1, failed: false },
    { kind: "workspace", id: "checkout", name: "checkout-api", panes: ["pay", "sh", "export", "retry"], tabs: ["pay-tab", "export-tab", "retry-tab"] },
    { kind: "tab", id: "pay-tab", name: null, shape: { split: "right", share: 0.5, first: { pane: "pay" }, second: { pane: "sh" } }, alone: null });
  return { agents: page.locator(".agents section").first().locator("xpath=.."), tabs: page.getByRole("navigation", { name: "checkout-api" }), head: page.locator("[data-pane='pay'] header") };
}

async function omoEffort({ page, pc, open }: Way): Promise<void> {
  pc.gone("question:q1");
  pc.change("pay", { status: "idle", agent: { id: "omo", name: "OmO" } });
  shares(pc, { showThinking: true });
  pc.chats.set("pay", talk({ type: "user", text: "Compare them" }, { type: "thinking", text: "Weigh the apples." }, { type: "text", text: "The green one." }));
  pc.models.set("pay", { models: ["stub", "other"].map((provider) => ({ id: `${provider}/stub-large`, name: "Stub Large", efforts: ["off", "medium", "high"], usual: null })) });
  pc.runs.set("pay", { model: { id: "stub/stub-large", name: "stub-large" }, effort: "medium" });
  await open();
  const log = page.getByRole("log"), pill = page.locator(".composer [aria-haspopup=dialog]").filter({ hasText: "stub-large" }), sheet = page.getByRole("dialog", { name: "Model and reasoning" });
  const check = async (level: string): Promise<void> => {
    await see(pill.getByText(level, { exact: true }));
    await pill.click();
    await see(sheet.locator('[data-part=model] [aria-checked=true][title$="stub/stub-large"]'));
    await see(sheet.locator("[data-part=effort] [aria-checked=true]").getByText(level, { exact: true }));
  };
  await log.locator(".work [aria-expanded=false]").first().click();
  await log.locator("details summary").first().click();
  await see(log.getByText("Weigh the apples."));
  await check("medium");
  await sheet.getByRole("radio", { name: "high" }).click();
  await check("high");
  await page.reload();
  await check("high");
  await sheet.getByRole("radio", { name: "high" }).click();
  await gone(sheet);
  // The other provider has the same name. Its record changes before the terminal draws its level.
  const model = { id: "other/stub-large", name: "stub-large" };
  pc.runs.set("pay", { model });
  pc.change("pay", { chat: "switched" });
  await see(pill.locator('[title="other/stub-large"]'));
  await gone(pill.getByText("high", { exact: true }));
  pc.runs.set("pay", { model, effort: "medium" });
  pc.change("pay", { chat: "redrawn" });
  await see(pill.getByText("medium", { exact: true }));
  deepEqual(pc.typed, ["pay takes high"]);
}

export const AGENT_WAYS: Ways = {
  "OmO shows its thoughts and keeps the chosen effort at the box and in the picker on a phone": { walk: omoEffort },
  "OmO shows its thoughts and keeps the chosen effort at the box and in the picker on a PC": { ...DESK, walk: omoEffort },
  "an agent at rest whose jobs go on in the background has the ring of those and no count, and no Stop until it wakes; that it is done or has stopped comes first": { ...DESK, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.another("pay", [{ type: "user", id: "ask", at: Date.now(), text: "Watch the build", files: [] }]);
    pc.change("pay", { agent: { id: "omo", name: "OmO" }, status: "working", since: Date.now() });
    await open();
    const row = rowOf(page, "결제 중복 막기"), tabs = page.getByRole("navigation", { name: "checkout-api" });
    const stop = page.getByRole("button", { name: "Stop", exact: true }), line = page.getByText("Working…");
    await see(stop);
    await see(line);
    pc.change("pay", { status: "idle", since: Date.now(), backgroundCount: 2 });
    await gone(stop);
    await gone(line);
    await draws(row, ["Background: ring behind"]);
    await see(tabs.getByRole("img", { name: "Background" }));
    // but not how many
    equal(await row.getByText("2", { exact: true }).count(), 0);
    equal(await tabs.getByText("2", { exact: true }).count(), 0);
    await gone(page.locator('.agents section[aria-label="Working"]').getByText("결제 중복 막기"));
    // what nobody has looked at yet is done first of all, and an error is no rest
    pc.change("export", { backgroundCount: 1 });
    pc.change("pay", { failed: true });
    await draws(row, ["Stopped on an error: icon"]);
    await draws(rowOf(page, "내보내기 버튼"), ["Done: point behind"]);
    pc.change("pay", { status: "working", failed: undefined, since: Date.now(), backgroundCount: 1 });
    await see(stop);
    await see(line);
    await draws(row, ["Working: turns"]);
    pc.change("pay", { status: "idle", since: Date.now() });
    await draws(row, ["Background: ring behind"]);
    // the last of them has ended
    pc.change("pay", { backgroundCount: undefined });
    await draws(row, ["-: ring faint"]);
    // the list folded to its marks has the ring too
    pc.change("pay", { backgroundCount: 1 });
    await page.getByRole("button", { name: "Hide workspace list" }).click();
    await draws(page.getByRole("navigation", { name: "Workspaces" }).getByRole("link", { name: "결제 중복 막기" }), ["Background: ring behind"]);
  } },

  "on a phone Antigravity reports its finish once across a watch, and still reports an error": { async walk({ page, pc, open }) {
    const agent = { id: "agy", name: "Antigravity" }, title = "Watch the build";
    pc.change("retry", { agent, title, status: "working", since: Date.now() - 120_000 });
    await open("/pane/count");
    await see(page.getByRole("heading", { name: "재고 세기" }));
    const news = page.getByRole("region", { name: "News from other panes" });
    pc.change("retry", { status: "done", backgroundCount: 2, since: Date.now() });
    await see(news.getByText(title));
    pc.change("retry", { status: "working", since: Date.now() - 90_000 });
    await gone(news);
    pc.change("retry", { status: "done", continued: true, backgroundCount: 1, since: Date.now() });
    pc.change("count", { title: "Checks" });
    await see(page.getByRole("heading", { name: "Checks" }));
    equal(await news.count(), 0);
    pc.change("retry", { failed: true });
    await see(news.getByText("Stopped on an error"));
  } },

  // each by itself: all of them one after the other take longer than a way may on a busy runner
  ...Object.fromEntries((Object.keys(LOOKS) as (keyof typeof LOOKS)[]).map((signs): [string, Ways[string]] => [`the signs of the agents are drawn as somebody chose in the list, on the tabs and in the head, at once and after a reload, and are heard as the same words: ${SIGNS[signs]}`, { ...DESK, async walk({ page, pc, open }) {
    const is = LOOKS[signs], { agents, tabs, head } = eachWay(page, pc);
    const all = async (): Promise<void> => {
      const wanted = [`Question: ${is.blocked}`, `Stopped on an error: ${is.failed}`, `Done: ${is.done}`, `Working: ${is.working}`, `Working: ${is.working}`, `Background: ${is.background}`].sort();
      let now: string[] = [];
      await until(async () => { now = (await drawn(agents)).sort(); return now.join("\n") === wanted.join("\n"); }).catch(() => deepEqual(now, wanted, signs));
      await draws(tabs, [`Question: ${is.blocked}`, `Done: ${is.done}`, `Background: ${is.background}`], signs);
    };
    await open("/pane/pay");
    await see(tabs);
    if (signs !== "herdr") {
      await signed(page, SIGNS[signs]);
      // the list behind the settings has them at once
      await until(async () => { const now = await drawn(agents); return [`Done: ${is.done}`, `Question: ${is.blocked}`, `Working: ${is.working}`].every((one) => now.includes(one)); });
      await open("/pane/pay");
    }
    await all();
    await draws(head, [`Question: ${is.blocked}`], signs);
    await page.reload();
    await all();
  } }])),

  "an agent at rest whose jobs go on has the sign of those, one at rest is seen and not heard, and a terminal has no sign": { ...DESK, async walk({ page, pc, open }) {
    const { tabs } = eachWay(page, pc);
    await open("/pane/pay");
    await signed(page, SIGNS.symbols);
    await open("/pane/pay");
    await draws(tabs, ["Question: ×", "Done: ✓", "Background: ◐"]);
    // one at rest whose jobs go on has the sign of those
    pc.change("retry", { status: "idle", background: undefined, backgroundCount: 1 });
    await draws(tabs, ["Question: ×", "Done: ✓", "Background: ◐"]);
    // at rest one is seen and not heard, and a terminal has none
    pc.change("retry", { backgroundCount: undefined });
    pc.put({ ...pc.entities.get("pane:export") as Pane, agent: null, status: "unknown" });
    await draws(tabs, ["Question: ×", "-: ○"]);
    await signed(page, SIGNS.herdr);
    await open("/pane/pay");
    await draws(tabs, ["Question: !", "-: ring faint"]);
    await signed(page, SIGNS.classic);
    await open("/pane/pay");
    await draws(tabs, ["Question: ?"]);
  } },

  ...Object.fromEntries((["dark", "light", "own"] as const).map((theme): [string, Ways[string]] => [`with the signs of earlier Ovis an agent at work has a point that grows lighter and darker, all of them as one and in the colour of the theme, stands where less is to move, and is told from the ring of work in the background: ${{ dark: "a dark one", light: "a light one", own: "one that somebody brought along" }[theme]}`, { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const names = "bg bg-panel bg-elevated bg-hover bg-input border border-strong text text-dim text-strong accent accent-tint primary primary-text notice scrim shadow-card shadow-drawer status-working status-working-tint status-blocked status-blocked-tint status-done status-done-tint syntax-function syntax-keyword syntax-string syntax-number syntax-type syntax-variable syntax-meta".split(" ");
    const row = { id: "custom:0123abcd", mode: "dark", vars: { ...Object.fromEntries(names.map((name) => [name, "#aabbcc"])), bg: "#102030", "bg-panel": "#203040", "bg-hover": "#304050", "status-working": "#ff00c8" }, terminal: { background: "#112233", foreground: "#ddeeff" } };
    await page.addInitScript(({ row, theme }) => {
      localStorage.setItem("ovis:herdr-signs", '"earlier:classic"');
      localStorage.setItem("ovis:settings", JSON.stringify({ theme: theme === "light" ? "light" : "dark", darkTheme: "codex", lightTheme: "codex" }));
      if (theme === "own") { localStorage.setItem("ovis:custom-theme-rows", JSON.stringify({ dark: row })); localStorage.setItem("ovis:custom-themes", JSON.stringify({ themes: [], dark: "0123abcd", light: null })); }
    }, { row, theme });
    const list = page.locator(".list"), working = list.getByRole("img", { name: "Working" }), background = list.getByRole("img", { name: "Background" }), { looks } = ringsOf(page);
    const strong = async (signs: Locator): Promise<number[]> => (await looks(signs, "--behind")).map(({ middle }) => middle);
    const seen: number[] = [];
    await open("/");
    if (theme === "own") await see(page.locator('html[data-palette="own-dark"]'));
    // in rows that have their places
    await until(async () => (await strong(working)).length > 1);
    // over more than one breath
    for (const end = performance.now() + 2_400; performance.now() < end; await Bun.sleep(70)) {
      const now = await strong(working);
      ok(now.length > 1 && Math.max(...now) - Math.min(...now) < .06, `not as one: ${now.join()}`);
      seen.push(now[0]!);
    }
    ok(Math.abs(Math.max(...seen) - 1) < .05 && Math.abs(Math.min(...seen) - .68) < .05, seen.join());
    await page.emulateMedia({ reducedMotion: "reduce" });
    const still: number[] = [];
    for (let i = 0; i < 6; i += 1) { still.push(...await strong(working)); await Bun.sleep(170); }
    ok(still.length >= 12 && still.every((one) => Math.abs(one - 1) < .02), `with less motion: ${still.join()}`);
    // of those that stand high enough to be seen
    for (const id of ["pay", "export", "count"]) pc.change(id, { status: "working", background: true });
    await until(async () => (await strong(background)).length > 0);
    const rings = await strong(background);
    ok(rings.every((one) => Math.abs(one) < .3), `the ring is full: ${rings.join()}`);
  } }])),

  "the signs of earlier Ovis are one of five choices that nothing cuts off on a phone 360 px wide, each with what it does, and hold as those of the Herdr app do": { size: { width: 360, height: 780 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    for (const [language, label, wanted] of [["en", "Status indicators", [SIGNS.herdr, SIGNS.classic, SIGNS.earlier, SIGNS.dots, SIGNS.symbols]], ["ko", "상태 표시", ["Herdr 앱", "클래식", "이전 Ovis", "점", "기호"]]] as const) {
      await open("/settings/appearance");
      await latin(page);
      await page.evaluate((language) => localStorage.setItem("ovis:settings", JSON.stringify({ ...JSON.parse(localStorage.getItem("ovis:settings") ?? "{}"), language })), language);
      await page.reload();
      await latin(page);
      const list = page.getByRole("combobox", { name: label }), all = page.getByRole("option");
      await see(page.locator("details").first());
      await page.locator("details").evaluateAll((all) => { for (const one of all) one.setAttribute("open", ""); });
      await list.scrollIntoViewIfNeeded();
      await list.tap();
      await see(all.first());
      deepEqual(await Promise.all(wanted.map((name) => page.getByRole("option", { name, exact: true }).count())), wanted.map(() => 1));
      const cut = await all.evaluateAll((all) => all.filter((one) => one.scrollWidth > one.clientWidth + 1 || one.getBoundingClientRect().left < 0 || one.getBoundingClientRect().right > innerWidth || !one.getAttribute("aria-describedby")).map((one) => one.textContent));
      deepEqual(cut, []);
      if (language === "ko") await page.getByRole("option", { name: "이전 Ovis", exact: true }).tap(); else await page.keyboard.press("Escape");
      await gone(all.first());
    }
    deepEqual(await page.evaluate(() => [localStorage.getItem("ovis:herdr-signs"), JSON.parse(localStorage.getItem("ovis:settings")!).statusIndicators ?? "classic"]), ['"earlier:classic"', "classic"]);
    await page.reload();
    // its row lies in a fold again
    await until(async () => (await page.getByRole("combobox", { name: "상태 표시", includeHidden: true }).textContent())!.startsWith("이전 Ovis"));
  } },

  "with the signs of the Herdr app a workspace leaves it to the list of the agents to say how they stand, and says it itself where there is none; a row says that it needs somebody where no heading does": { ...DESK, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open("/pane/export");
    const pay = rowOf(page, "결제 중복 막기"), checkout = page.locator(".workspace").first().locator("div").first(), heading = page.locator(".agents h3").filter({ hasText: /^Done/ });
    const needs = page.locator(".agents").getByRole("img", { name: "Question" });
    await draws(pay, ["Question: !"]);
    equal(await page.locator(".pc .workspace").getByRole("img", { name: /^(?:Question|Working|Done)$/ }).count(), 0);
    pc.change("count", { status: "done" });
    await see(heading);
    ok(await inked(heading, "text-behind"));
    // state section headers fold and unfold like the Herdr app
    await page.locator(".agents h3 button", { hasText: /^Needs you/ }).click();
    await gone(pay);
    await page.locator(".agents h3 button", { hasText: /^Needs you/ }).click();
    await see(pay);
    // folded away, the list says nothing of them
    const fold = page.locator(".agents").getByRole("button", { name: /^Agents/ });
    await fold.click();
    await draws(checkout, ["Question: Needs you"]);
    await fold.click();
    await draws(checkout, []);
    // in another order no heading says it
    await page.locator(".agents").getByRole("button", { name: /^Sort agents/ }).click();
    await page.getByRole("menuitemradio", { name: "Grouped by workspace" }).or(page.getByRole("menuitem", { name: "Grouped by workspace" })).click();
    await draws(pay, ["Question: Needs you"]);
    equal(await needs.count(), 1);
    // without the list the agents stand under their workspaces, each with its sign, and one folded away is told
    await page.evaluate(() => { for (const key of ["ovis:sidebar-agent-tree", "ovis:sidebar-hide-agents-list"]) localStorage.setItem(key, "true"); });
    await page.reload();
    await gone(page.locator(".agents"));
    const row = page.locator(".pc li > div").filter({ hasText: "결제 중복 막기" });
    await draws(row.last(), ["Question: Needs you"]);
    await page.getByRole("button", { name: "Agents of checkout-api" }).click();
    await draws(checkout, ["Question: Needs you"]);
  } },

  "with the signs of the Herdr app a workspace still says that a message to one of its agents is not sent or not delivered, also where that one is folded away": { ...DESK, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open("/pane/count");
    await see(box(page));
    pc.off = true;
    pc.cut();
    await box(page).fill("Count them again");
    await box(page).press("Enter");
    await rowOf(page, "내보내기 버튼").getByRole("link").click();
    // the rows stand still under the pointer
    await page.mouse.move(800, 400);
    await gone(rowOf(page, "재고 세기"));
    const worktree = page.locator(".pc a").filter({ hasText: "brave-valley" });
    await see(worktree.getByText("Not sent yet"));
    // somebody has a view open in its terminal, which takes no message
    pc.viewing.add("count");
    pc.off = false;
    await see(worktree.getByText("Not delivered"));
    equal(await rowOf(page, "재고 세기").count(), 0);
    equal(await page.locator(".pc .workspace").getByRole("img", { name: /^(?:Question|Working|Done)$/ }).count(), 0);
  } },

  "the signs of the Herdr app hold until the page is closed where the browser stores nothing": { ...DESK, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await page.addInitScript(() => { Storage.prototype.setItem = () => { throw new DOMException("full", "QuotaExceededError"); }; });
    await open("/pane/export");
    const pay = rowOf(page, "결제 중복 막기");
    await draws(pay, ["Question: !"]);
    await signed(page, SIGNS.classic);
    await draws(pay, ["Question: ?"]);
    await chooses(page, SIGNS.herdr);
    await draws(pay, ["Question: !"]);
    await chooses(page, SIGNS.symbols);
    await draws(pay, ["Question: ×"]);
    // and the page tells itself that texts have left their panes, as the terminals of the PC are started anew
    await page.evaluate("for (const type of ['storage', 'ovis:texts-moved']) addEventListener(type, ({ storageArea }) => { if (!storageArea) globalThis.moved = true; })");
    pc.put({ ...pc.entities.get("pc") as Pc, run: "second" });
    await until(() => page.evaluate<boolean>("globalThis.moved === true"));
    await draws(pay, ["Question: ×"]);
    ok((await signList(page).textContent())!.startsWith(SIGNS.symbols));
  } },

  "the signs of the Herdr app stay when today's Ovis writes its settings down, and go once somebody chooses others there": { ...DESK, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open("/pane/export");
    await signed(page, SIGNS.classic);
    await signed(page, SIGNS.herdr);
    await signed(page, SIGNS.herdr);
    // it knows nothing of that choice: with each setting it writes all of them, and those it does not know as they are by themselves
    const writes = (signs: string): Promise<void> => page.evaluate((signs) => localStorage.setItem("ovis:settings", JSON.stringify({ ...JSON.parse(localStorage.getItem("ovis:settings") ?? "{}"), statusIndicators: signs })), signs);
    await writes("classic");
    await open("/pane/export");
    const pay = rowOf(page, "결제 중복 막기");
    await draws(pay, ["Question: !"]);
    await writes("symbols");
    await page.reload();
    await draws(pay, ["Question: ×"]);
  } },

  "each agent's row has how much of its context is left once somebody turned that on, in red where that is little": { ...DESK, async walk({ page, pc, pcs, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "working", context: { used: 124_000, window: 200_000 } });
    pc.change("export", { context: { used: 160_000, window: 200_000 } });
    pc.change("refund", { context: { used: 158_000, window: 200_000 }, title: "환불 단추를 만들고 그 단추가 하는 일을 적기" });
    pc.change("count", { status: "working", title: "영수증과 재고를 함께 세는 작업" });
    pcs.get("mini")!.change("flag", { context: { used: 40_000, window: 1_000_000 } });
    await open("/pane/pay");
    const pay = rowOf(page, "결제 중복 막기"), retry = rowOf(page, "재시도 테스트"), all = page.locator(".agents").getByRole("img", { name: /^Context / });
    await see(pay);
    equal(await all.count(), 0);
    const widths = (): Promise<number[]> => page.locator(".agents .title").evaluateAll((all) => all.map((one) => one.getBoundingClientRect().width)), before = await widths();
    await open("/settings/appearance");
    await unfolded(page);
    const turn = sheet(page).getByRole("switch", { name: "Context left on agent rows" });
    equal(await turn.getAttribute("aria-checked"), "false");
    await turn.click();
    equal(await page.evaluate("localStorage.getItem('ovis:sidebar-context')"), "true");
    // the list behind the settings has them at once
    await until(async () => await page.locator(".agents [aria-label^='Context ']").count() === 4);
    await open("/pane/pay");
    await see(leftOf(pay));
    equal(await leftOf(pay).getAttribute("aria-label"), "Context 38% left · 124k of 200k tokens");
    // so does whoever rests on the row, and a screen reader with the name of the agent
    match((await pay.getByRole("link").getAttribute("title"))!, /\nContext 38% left · 124k of 200k tokens/);
    await see(page.locator(".agents").getByRole("link", { name: /^결제 중복 막기.*Context 38% left/ }));
    equal(await leftOf(rowOf(page, "--retry 옵션")).getAttribute("aria-label"), "Context 96% left · 40k of 1M tokens");
    // 20% is little, 21% is not yet
    ok(await inked(leftOf(rowOf(page, "내보내기 버튼")), "text-blocked"));
    deepEqual([await leftOf(rowOf(page, "내보내기 버튼")).textContent(), await leftOf(rowOf(page, "환불 단추를")).textContent()], ["20%", "21%"]);
    ok(await inked(leftOf(rowOf(page, "환불 단추를")), "text-dim"));
    ok(await inked(leftOf(pay), "text-dim"));
    // of one whose size nobody knows there is none, and its row moves nothing as it is known
    equal(await leftOf(retry).count(), 0);
    // up to where the time goes: its beginning is another one as soon as a minute is over, for a 4 is wider than a 3
    const time = retry.getByText(/^\d+m$/), end = async (): Promise<number> => { const { x, width } = (await time.boundingBox())!; return x + width; }, stood = await end();
    pc.change("retry", { context: { used: 10_000, window: 200_000 } });
    await see(leftOf(retry));
    equal(await end(), stood);
    pc.change("retry", { context: undefined });
    await gone(leftOf(retry));
    // in a row with little room the name of the place goes first and then the time, so that the name of the agent loses less than two letters
    const isSeen = (what: Locator): Promise<boolean> => what.evaluate((one) => { const { top } = one.getBoundingClientRect(), box = one.parentElement!.getBoundingClientRect(); return top < box.bottom - 4; });
    ok(await isSeen(time));
    ok(!await isSeen(rowOf(page, "환불 단추를").locator("small").first()));
    (await widths()).forEach((width, i) => { ok(width > before[i]! - 20, `${width} of ${before[i]}`); });
    // another window of this browser turned it off
    await page.evaluate(() => { localStorage.setItem("ovis:sidebar-context", "false"); dispatchEvent(new StorageEvent("storage", { key: "ovis:sidebar-context" })); });
    await until(async () => await all.count() === 0);
  } },

  "a phone's list has the context left as well, and says none of a PC that is away": { async walk({ page, pc, pcs, open }) {
    await page.addInitScript(() => localStorage.setItem("ovis:sidebar-context", "true"));
    pc.gone("question:q1");
    pc.change("pay", { context: { used: 170_000, window: 200_000 } });
    pcs.get("mini")!.change("flag", { context: { used: 3_000, window: 1_000_000 } });
    await open("/");
    const all = page.locator(".agents").getByRole("img", { name: /^Context / });
    await until(async () => await all.count() === 2);
    // all of it is one number, which takes no more room than another
    deepEqual((await all.allTextContents()).sort(), ["100%", "15%"]);
    const [one, other] = await all.evaluateAll((every) => every.map((number) => number.getBoundingClientRect().width));
    equal(one, other);
    // nothing of the row is wider than the phone
    ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    pcs.get("mini")!.off = true;
    pcs.get("mini")!.cut();
    await until(async () => await all.count() === 1);
  } },

  "agents stand in the groups of today's Ovis, go to another one by their menu, and fold away with it": { ...DESK, async walk({ page, pc, pcs, open }) {
    pc.gone("question:q1");
    pc.change("count", { parent: "retry" });
    shares(pc, GROUPS);
    const groups = (): unknown => pc.preferences["agentGroupOf"], pick = async (id: string, does: string): Promise<void> => { await menuOf(page, row(page, "agent", id)); await entry(page, does).click(); };
    await open("/pane/pay");
    // within a group the order is the one that was chosen: who waits for somebody first, and a helper stands under its agent
    await stand(page, "Tasks: 환불 단추 만들기", "No group: 결제 중복 막기, 내보내기 버튼, --retry 옵션, 재시도 테스트, 재고 세기, 첫 화면 문구");
    ok((await menuOf(page, row(page, "agent", "|pay"))).join().includes("Move to Tasks,Move to Replies,Mute alerts"));
    await entry(page, "Move to Replies").click();
    await stand(page, "Tasks: 환불 단추 만들기", "Replies: 결제 중복 막기", "No group: 내보내기 버튼, --retry 옵션, 재시도 테스트, 재고 세기, 첫 화면 문구");
    // one of another PC is kept where all the others are
    await pick("/pc/mini|flag", "Move to Tasks");
    await until(() => JSON.stringify(groups()) === JSON.stringify({ "local:refund": "Tasks", "local:pay": "Replies", "mini:flag": "Tasks" }));
    equal(pcs.get("mini")!.preferencesPuts.length, 0);
    // a helper goes where its agent goes
    await pick("|retry", "Move to Replies");
    await stand(page, "Tasks: --retry 옵션, 환불 단추 만들기", "Replies: 결제 중복 막기, 재시도 테스트, 재고 세기", "No group: 내보내기 버튼, 첫 화면 문구");
    equal((await menuOf(page, row(page, "agent", "|count"))).filter((one) => /^(?:Move to|Remove from) (?:Tasks|Replies)$/.test(one)).length, 0);
    await page.keyboard.press("Escape");
    deepEqual((await menuOf(page, row(page, "agent", "|pay"))).filter((one) => /^(?:Move to|Remove from) (?:Tasks|Replies)$/.test(one)), ["Move to Tasks", "Remove from Replies"]);
    await entry(page, "Remove from Replies").click();
    await stand(page, "Tasks: --retry 옵션, 환불 단추 만들기", "Replies: 재시도 테스트, 재고 세기", "No group: 결제 중복 막기, 내보내기 버튼, 첫 화면 문구");

    // whoever leaves a group is seen to go, where those in none were folded away too
    await pick("|pay", "Move to Tasks");
    const none = page.locator(".agents").getByRole("region", { name: "No group" });
    await none.getByRole("button", { name: /^No group/ }).click();
    await stand(page, "Tasks: 결제 중복 막기, --retry 옵션, 환불 단추 만들기", "Replies: 재시도 테스트, 재고 세기", "No group: ");
    await pick("|pay", "Remove from Tasks");
    await stand(page, "Tasks: --retry 옵션, 환불 단추 만들기", "Replies: 재시도 테스트, 재고 세기", "No group: 결제 중복 막기, 내보내기 버튼, 첫 화면 문구");

    // folded, it says how the one stands that most needs somebody, and whoever goes there is seen
    const tasks = page.locator(".agents").getByRole("region", { name: "Tasks" }), head = tasks.getByRole("button", { name: /^Tasks/ });
    await head.click();
    equal(await head.getAttribute("aria-expanded"), "false");
    await stand(page, "Tasks: ", "Replies: 재시도 테스트, 재고 세기", "No group: 결제 중복 막기, 내보내기 버튼, 첫 화면 문구");
    equal(await page.evaluate("localStorage.getItem('ovis:agent-group-folds')"), '["Tasks"]');
    await page.reload();
    await see(tasks);
    equal(await tasks.locator(".title").count(), 0);
    await pick("|export", "Move to Tasks");
    await stand(page, "Tasks: 내보내기 버튼, --retry 옵션, 환불 단추 만들기", "Replies: 재시도 테스트, 재고 세기", "No group: 결제 중복 막기, 첫 화면 문구");

    // what another device did a moment before stays
    shares(pc, { agentGroupOf: { ...groups() as object, "hatch:copy": "Replies" } }, false);
    await pick("|pay", "Move to Tasks");
    await until(() => JSON.stringify(groups()) === JSON.stringify({ "local:refund": "Tasks", "mini:flag": "Tasks", "local:retry": "Replies", "local:export": "Tasks", "hatch:copy": "Replies", "local:pay": "Tasks" }));
    await stand(page, "Tasks: 결제 중복 막기, 내보내기 버튼, --retry 옵션, 환불 단추 만들기", "Replies: 재시도 테스트, 재고 세기, 첫 화면 문구");
    // what the PC did not do is said, and nothing has moved
    pc.preferencesFail = true;
    await pick("|pay", "Move to Replies");
    await see(page.getByText("Replies: Not done. save failed"));
    pc.preferencesFail = false;
    await stand(page, "Tasks: 결제 중복 막기, 내보내기 버튼, --retry 옵션, 환불 단추 만들기", "Replies: 재시도 테스트, 재고 세기, 첫 화면 문구");

    // no row goes from under the pointer as another device moves it, and a group that is no more leaves its agents
    const pay = row(page, "agent", "|pay"), { y } = (await pay.boundingBox())!;
    await pay.hover();
    shares(pc, { agentGroupNames: ["Replies"], agentGroupOf: { "local:retry": "Replies", "hatch:copy": "Replies" } });
    await page.waitForTimeout(600);
    equal((await pay.boundingBox())!.y, y);
    await page.mouse.move(900, 400);
    await stand(page, "Replies: 재시도 테스트, 재고 세기, 첫 화면 문구", "No group: 결제 중복 막기, 내보내기 버튼, --retry 옵션, 환불 단추 만들기");
    // whoever wants none of them has the order as it was
    shares(pc, { agentNamedGroups: false });
    await until(async () => (await heads(page)).every((one) => !/^(?:Replies|No group)/.test(one)));
  } },

  "the groups of agents are named, put in order and deleted in the settings, by the keyboard too, and their agents stay": { ...DESK, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.preferences = { agentNamedGroups: false };
    await page.addInitScript(() => { if (!localStorage.getItem("ovis:agent-group-by-folder")) localStorage.setItem("ovis:agent-group-by-folder", JSON.stringify({ "local\n/home/me/shop": "Tasks" })); });
    await open("/settings/experimental");
    const own = sheet(page), names = own.getByRole("textbox", { name: /^Group name: / }), fresh = own.getByRole("textbox", { name: "New group" }), kept = (): unknown => pc.preferences["agentGroupNames"];
    const turn = own.getByRole("switch", { name: "Named agent groups" }), listed = async (...wanted: string[]): Promise<void> => { await until(async () => JSON.stringify(await names.evaluateAll((all) => all.map((one) => (one as HTMLInputElement).value))) === JSON.stringify(wanted) && JSON.stringify(kept()) === JSON.stringify(wanted)); };
    const at = (name: string): Promise<void> => until(() => own.getByRole("button", { name, exact: true }).evaluate((one) => one === document.activeElement));
    await see(turn);
    equal(await fresh.count(), 0);
    await turn.click();
    await see(fresh);
    // it is sent a moment later, and would go back with what fails below
    await until(() => pc.preferences["agentNamedGroups"] === true);
    for (const name of ["Tasks", "  Replies ", "Watch"]) { await fresh.fill(name); await fresh.press("Enter"); await until(async () => await fresh.inputValue() === ""); }
    await listed("Tasks", "Replies", "Watch");
    ok(await fresh.evaluate((one) => one === document.activeElement));
    // a name that is there already is not added
    await fresh.fill("Tasks");
    await fresh.press("Enter");
    await fresh.fill("");
    await listed("Tasks", "Replies", "Watch");
    // the keyboard goes along with the one it moves, and on to the other way at the end
    await own.getByRole("button", { name: "Move group Watch up" }).focus();
    await page.keyboard.press("Enter");
    await listed("Tasks", "Watch", "Replies");
    await at("Move group Watch up");
    await page.keyboard.press("Enter");
    await listed("Watch", "Tasks", "Replies");
    await at("Move group Watch down");
    // the agents of one stay in it by its new name, also those another device put there a moment before, and so does what this device keeps of it
    shares(pc, { agentGroupOf: { "local:pay": "Tasks", "local:export": "Tasks", "local:refund": "Replies" } }, false);
    const tasks = own.getByRole("textbox", { name: "Group name: Tasks" });
    await tasks.fill("Work");
    // the Enter that picks a character of an input method ends no name. Safari tells it by the number alone
    await enters(tasks, { isComposing: true });
    await enters(tasks, { keyCode: 229 }, true);
    ok(await tasks.evaluate((one) => one === document.activeElement));
    await tasks.press("Enter");
    await listed("Watch", "Work", "Replies");
    deepEqual(pc.preferences["agentGroupOf"], { "local:pay": "Work", "local:export": "Work", "local:refund": "Replies" });
    await until(async () => await page.evaluate("localStorage.getItem('ovis:agent-group-by-folder')") === JSON.stringify({ "local\n/home/me/shop": "Work" }));
    // one that stands there already is not taken, nor none at all
    const replies = own.getByRole("textbox", { name: "Group name: Replies" });
    for (const name of ["Work", "  "]) { await replies.fill(name); await replies.press("Enter"); await until(async () => await replies.inputValue() === "Replies"); }
    // what was not kept is said, and stands as it was
    pc.preferencesFail = true;
    await replies.fill("Answers");
    await replies.press("Enter");
    await see(own.getByRole("alert").getByText("Not done. save failed"));
    await until(async () => await replies.inputValue() === "Replies");
    pc.preferencesFail = false;
    // of two that get the same name before the PC has answered the first has it, and the keyboard is where it was
    const answers = pc.hold(/preferences/), watch = own.getByRole("textbox", { name: "Group name: Watch" });
    await watch.fill("Later");
    await page.keyboard.press("Tab");
    await replies.fill("Later");
    await page.keyboard.press("Shift+Tab");
    answers();
    await until(async () => JSON.stringify(kept()) === JSON.stringify(["Later", "Work", "Replies"]) && await replies.inputValue() === "Replies");
    await listed("Later", "Work", "Replies");
    await until(() => own.getByRole("button", { name: "Remove group Work" }).evaluate((one) => one === document.activeElement));
    await own.getByRole("textbox", { name: "Group name: Later" }).fill("Watch");
    await page.keyboard.press("Tab");
    await listed("Watch", "Work", "Replies");
    // the row is the same one, so the keyboard stays in it
    await at("Move group Watch down");
    // whoever writes another name and goes straight to a button of that row does it to the one with the new name
    const held = pc.hold(/preferences/);
    await watch.fill("Seen");
    await own.getByRole("button", { name: "Move group Watch down" }).click();
    await page.waitForTimeout(200);
    held();
    await listed("Work", "Seen", "Replies");
    await at("Move group Seen down");
    // moved and then named anew: that is done in this order, also where the line brings the first of the two later
    await slowOnce(page);
    await own.getByRole("button", { name: "Move group Seen up" }).click();
    await own.getByRole("textbox", { name: "Group name: Seen" }).fill("Watch");
    await page.keyboard.press("Tab");
    await listed("Watch", "Work", "Replies");
    // what is half written stays, and so does the keyboard, where another window or device gives that one a name meanwhile
    // also a name that another one had, which is gone
    for (const names of [["Watch", "Work", "Replies", "Answers"], ["Watch", "Work", "Replies"]]) { shares(pc, { agentGroupNames: names }); await listed(...names); }
    await replies.fill("Repl");
    shares(pc, { agentGroupNames: ["Watch", "Work", "Answers"], agentGroupOf: { "local:pay": "Work", "local:export": "Work", "local:refund": "Answers" } });
    const answered = own.getByRole("textbox", { name: "Group name: Answers" });
    await see(answered);
    equal(await answered.inputValue(), "Repl");
    ok(await answered.evaluate((one) => one === document.activeElement));
    await page.keyboard.type("ies");
    await page.keyboard.press("Enter");
    await listed("Watch", "Work", "Replies");
    // the list behind has them already, and the agents of a deleted one stand there with the others
    await stand(page, "Work: 결제 중복 막기, 내보내기 버튼", "Replies: 환불 단추 만들기", "No group: --retry 옵션, 재시도 테스트, 재고 세기, 첫 화면 문구");
    await own.getByRole("button", { name: "Remove group Work" }).focus();
    await page.keyboard.press("Enter");
    await listed("Watch", "Replies");
    await at("Remove group Replies");
    deepEqual(pc.preferences["agentGroupOf"], { "local:refund": "Replies" });
    await stand(page, "Replies: 환불 단추 만들기", "No group: 결제 중복 막기, 내보내기 버튼, --retry 옵션, 재시도 테스트, 재고 세기, 첫 화면 문구");
    // they are found by what they are called
    await own.getByRole("searchbox").fill("agent groups");
    await see(own.getByRole("region", { name: "Search results" }).getByRole("switch", { name: "Named agent groups" }));
  } },

  "new work begins in the group of the last one in its folder, or in another one that somebody chooses": { ...DESK, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    shares(pc, GROUPS);
    const group = page.getByRole("combobox", { name: "Group", exact: true }), folder = page.getByRole("textbox", { name: "Directory", exact: true }), groups = (): Record<string, string> => pc.preferences["agentGroupOf"] as Record<string, string>;
    const start = async (): Promise<string> => {
      const { length } = pc.typed;
      await page.getByRole("button", { name: "Start", exact: true }).click();
      await until(() => pc.typed.length > length && /^\/pane\/[^/]+/.test(new URL(page.url()).pathname));
      return decodeURIComponent(new URL(page.url()).pathname.split("/")[2]!);
    };
    await open("/new");
    await folder.fill("/home/me/shop");
    deepEqual(await group.locator("option").allTextContents(), ["No group", "Tasks", "Replies"]);
    equal(await group.inputValue(), "");
    await group.selectOption("Replies");
    await picks(page, "Claude Code");
    const first = await start();
    await until(() => groups()[`local:${first}`] === "Replies");
    await until(async () => (await heads(page)).some((one) => /^Replies: \S/.test(one)));
    await open("/new");
    // of another folder nothing is known, and that of this one is chosen
    await folder.fill("/home/me/shop/src");
    equal(await group.inputValue(), "");
    await folder.fill("/home/me/shop/");
    equal(await group.inputValue(), "Replies");
    // a new tab goes the same way
    await open("/new/checkout");
    await until(async () => await group.inputValue() === "Replies");
    await group.selectOption("");
    const second = await start();
    await open("/new/checkout");
    await see(group);
    equal(await group.inputValue(), "");
    equal(groups()[`local:${second}`], undefined);
    equal(groups()[`local:${first}`], "Replies");
    // what the PC did not keep is said as soon as there is a list again
    pc.preferencesFail = true;
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Hide workspace list" }).click();
    await open("/new/checkout");
    await group.selectOption("Tasks");
    await start();
    await page.waitForTimeout(500);
    await page.getByRole("button", { name: "Show workspace list" }).click();
    await see(page.getByRole("alert").getByText("Tasks: Not done. save failed"));
    pc.preferencesFail = false;
    await open("/new/checkout");
    await see(group);
    // where nobody splits them there is nothing to choose
    shares(pc, { agentNamedGroups: false });
    await gone(group);
  } },

  "what somebody chose for all devices holds here also where the part that takes it in did not come at first": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    shares(pc, GROUPS);
    let refused = 0;
    // what the worker of the page fetches goes past a route in WebKit, and on a slow day it has the page before the PC says anything
    await page.addInitScript("delete Navigator.prototype.serviceWorker");
    await page.context().route(/\/taken[^/]*\.js/, (route) => { if (refused >= 2) return route.continue(); refused += 1; return route.abort(); });
    await open("/");
    // the PC says nothing more
    await stand(page, "Tasks: 환불 단추 만들기", "No group: 결제 중복 막기, 내보내기 버튼, --retry 옵션, 재시도 테스트, 재고 세기, 첫 화면 문구");
    ok(refused > 0, "the part has another name now, so nothing is shown");
  } },

  "the groups that the PC tells of between the first picture of the list and its first effect are there": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    shares(pc, GROUPS);
    // a picture is made in steps, each begun by a message to itself: as on a busy machine none goes on, from where the list has read its groups until the settings were taken in
    await page.addInitScript(`{ const { postMessage } = MessagePort.prototype, { getItem } = Storage.prototype, held = []; let taken = false;
      Storage.prototype.getItem = function (key) { if (key === "ovis:agent-group-folds" && !taken) globalThis.holds = true; return getItem.call(this, key); };
      MessagePort.prototype.postMessage = function (...all) { if (!globalThis.holds || taken) return postMessage.apply(this, all); held.push(() => postMessage.apply(this, all)); };
      addEventListener("ovis:took", () => { taken = true; for (const goes of held.splice(0)) goes(); }); }`);
    await page.addInitScript("delete Navigator.prototype.serviceWorker");
    const { promise, resolve } = Promise.withResolvers<void>();
    await page.route(/\/taken-[^/]*\.js/, async (route) => { await promise; await route.continue(); });
    await open("/");
    await until(() => page.evaluate<boolean>("globalThis.holds === true"));
    resolve();
    await stand(page, "Tasks: 환불 단추 만들기", "No group: 결제 중복 막기, 내보내기 버튼, --retry 옵션, 재시도 테스트, 재고 세기, 첫 화면 문구");
  } },

  "a phone has the groups as well, and moves an agent by a finger that rests on it": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    shares(pc, GROUPS);
    await open("/");
    await stand(page, "Tasks: 환불 단추 만들기", "No group: 결제 중복 막기, 내보내기 버튼, --retry 옵션, 재시도 테스트, 재고 세기, 첫 화면 문구");
    ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await come(page);
    await rest(page, row(page, "agent", "|pay"), 700);
    const asked = page.getByRole("dialog", { name: "결제 중복 막기" });
    await tap(asked.getByRole("button", { name: "Move to Replies" }));
    await stand(page, "Tasks: 환불 단추 만들기", "Replies: 결제 중복 막기", "No group: 내보내기 버튼, --retry 옵션, 재시도 테스트, 재고 세기, 첫 화면 문구");
    equal((pc.preferences["agentGroupOf"] as Record<string, string>)["local:pay"], "Replies");
  } },

  "a device that may only watch sees the groups and changes none of them": { ...DESK, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.watch = true;
    shares(pc, GROUPS);
    await open("/pane/pay");
    await stand(page, "Tasks: 환불 단추 만들기", "No group: 결제 중복 막기, 내보내기 버튼, --retry 옵션, 재시도 테스트, 재고 세기, 첫 화면 문구");
    // what is folded is its own affair
    await page.locator(".agents").getByRole("button", { name: /^Tasks/ }).click();
    await stand(page, "Tasks: ", "No group: 결제 중복 막기, 내보내기 버튼, --retry 옵션, 재시도 테스트, 재고 세기, 첫 화면 문구");
    await come(page);
    equal(await page.locator(".agents [data-menu]").count(), 0);
    await open("/settings/experimental");
    await see(sheet(page).getByRole("textbox", { name: "Group name: Tasks" }));
    deepEqual(await sheet(page).locator("ol").first().locator("input, button").evaluateAll((all) => all.filter((one) => !one.matches(":disabled")).length), 0);
    ok(await sheet(page).getByRole("textbox", { name: "New group" }).isDisabled());
    equal(pc.preferencesPuts.length, 0);
  } },

  "the agents stand under their workspaces once somebody wants that, and the list of all of them goes where they want it hidden": { ...DESK, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    crowd(pc);
    const all = page.locator(".agents"), own = sheet(page), under = own.getByRole("switch", { name: "Agents under workspaces" }), hides = own.getByRole("switch", { name: "Hide the Agents list" });
    await open("/settings/appearance");
    await unfolded(page);
    equal(await under.getAttribute("aria-checked"), "false");
    equal(await hides.count(), 0);
    equal(await page.locator(".workspace").getByText("결제 중복 막기").count(), 0);
    await under.click();
    await see(hides);
    // of a worktree the only agent stands in its row, which keeps the number of the pull request; of one with several it has their rows under it
    const tree = ["checkout-api +2", "- 결제 중복 막기 Question", "- 내보내기 버튼 Done", "- 재시도 테스트 Working", "- brave-valley #471", "- - 재고 세기", "- - - 나사 세기 Done", "- - 재고 보고서", "- 환불 단추 만들기 #482 Working", "cli-tools", "- --retry 옵션 Working", "landing", "- 첫 화면 문구"];
    await grows(page, ...tree);
    equal(await all.count(), 1);
    await hides.click();
    await gone(all);
    deepEqual(await page.evaluate("[localStorage.getItem('ovis:sidebar-agent-tree'), localStorage.getItem('ovis:sidebar-hide-agents-list')]"), ["true", "true"]);
    await open("/pane/export");
    await grows(page, ...tree);
    equal(await page.getByRole("separator", { name: "Height of the agents" }).count(), 0);
    // one row is lit: that of the agent, and of a plain terminal that of its worktree
    const lit = page.locator(".pc [aria-current=page] .title");
    deepEqual(await lit.allTextContents(), ["내보내기 버튼"]);
    await open("/pane/log");
    await until(async () => (await lit.allTextContents()).join() === "brave-valley");
    // the row of a worktree tells its name behind that of its agent, which it opens
    const refund = page.locator(".pc").getByRole("link", { name: /^환불 단추 만들기/ });
    match((await refund.getAttribute("title"))!, /^환불 단추 만들기 · 환불 화면 · refund-page/);
    await refund.click();
    await until(() => page.url().includes("/pane/refund"));
    // folded away, the workspace speaks for them and keeps the one that is open
    await page.getByRole("button", { name: "Agents of checkout-api" }).click();
    await grows(page, "checkout-api +2 Question", "- 환불 단추 만들기 #482 Working", "cli-tools", "- --retry 옵션 Working", "landing", "- 첫 화면 문구");
    await see(page.locator(".workspace").first().getByText("+6", { exact: true }));
    pc.change("pay", { status: "idle" });
    pc.change("retry", { status: "idle" });
    await grows(page, "checkout-api +2 Done", "- 환불 단추 만들기 #482 Working", "cli-tools", "- --retry 옵션 Working", "landing", "- 첫 화면 문구");
    await page.reload();
    await see(page.getByRole("button", { name: "Agents of checkout-api", expanded: false }));
    await page.getByRole("button", { name: "Agents of checkout-api" }).click();
    // so does a worktree, and an agent whose helper asks
    await page.getByRole("button", { name: "Agents of brave-valley" }).click();
    await page.getByRole("button", { name: "Agents of cli-tools" }).click();
    await grows(page, "checkout-api +2", "- 결제 중복 막기", "- 내보내기 버튼 Done", "- 재시도 테스트", "- brave-valley #471 Done", "- 환불 단추 만들기 #482 Working", "cli-tools Working", "landing", "- 첫 화면 문구");
    await page.getByRole("button", { name: "Agents of brave-valley" }).click();
    await page.getByRole("button", { name: "Helpers of 재고 세기" }).click();
    await until(async () => !(await grown(page)).some((line) => line.includes("나사 세기")));
    await page.mouse.move(900, 500);
    pc.change("bolts", { status: "blocked" });
    await until(async () => (await grown(page)).includes("- - - 나사 세기 Question"));
    // what is looked for shows also where it is folded away
    await page.getByRole("searchbox", { name: "Search" }).fill("--retry");
    await grows(page, "cli-tools", "- --retry 옵션 Working");
  } },

  "what somebody folded away under a workspace in today's Ovis is folded here, until they unfold it": { ...DESK, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await planted(page, true);
    await page.addInitScript(() => { localStorage.setItem("ovis:workspace-agents-folded:local", JSON.stringify(["checkout"])); });
    await open("/pane/export");
    await see(page.getByRole("button", { name: "Agents of checkout-api", expanded: false }));
    await grows(page, "checkout-api +2 Question", "- 내보내기 버튼 Done", "cli-tools", "- --retry 옵션 Working", "landing", "- 첫 화면 문구");
    await page.getByRole("button", { name: "Agents of checkout-api" }).click();
    await page.reload();
    await see(page.getByRole("button", { name: "Agents of checkout-api", expanded: true }));
  } },

  "an agent under its workspace has the menu that it has in the list, and in the row of a worktree that of the worktree too": { ...DESK, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.put({ ...pc.entities.get("pc") as Pc, pins: [] });
    shares(pc, GROUPS);
    await planted(page, false);
    await open("/pane/pay");
    const tree = page.locator(".pc"), within = (part: Locator, menu: string): Locator => part.locator(`[data-menu="${menu}"]`).first();
    const listed = await menuOf(page, within(page.locator(".agents"), "agent:|export"));
    await page.keyboard.press("Escape");
    deepEqual(await menuOf(page, within(tree, "agent:|export")), listed);
    await page.keyboard.press("Escape");
    // the menu key has it too
    await within(tree, "agent:|retry").getByRole("link").focus();
    await page.keyboard.press("Shift+F10");
    await entry(page, "Move to Replies").click();
    await until(() => (pc.preferences["agentGroupOf"] as Record<string, string>)["local:retry"] === "Replies");
    // a worktree and its only agent have one row, and one menu
    const refund = within(tree, "workspace:|refund"), both = await menuOf(page, refund);
    ok(["Pin agent", "Remove from Tasks", "Mute alerts", "Rename tab", "Pin workspace", "Rename workspace", "Close workspace"].every((one) => both.includes(one)));
    await see(refund.and(page.locator("[data-asked]")));
    // nor what its tabs have, what Alt and an arrow do, and what its mark shows
    ok(!both.some((one) => /^(?:New tab with agent…|Move up|Move down|Earlier sessions…|#\d+ .*)$/.test(one)));
    await entry(page, "Mute alerts").click();
    await until(() => (pc.entities.get("pane:refund") as Pane).quiet === true);
    equal(await page.locator("[data-asked]").count(), 0);
    // its place among the worktrees is changed as before
    await refund.getByRole("link").first().focus();
    await page.keyboard.press("Alt+ArrowUp");
    await until(() => pc.layouts.length === 1);
    deepEqual(pc.layouts, [{ do: "order_workspaces", workspaces: ["checkout", "refund", "stock"] }]);
    // folding stays on the row's toggle, not duplicated in the context menu
    ok(!(await menuOf(page, within(tree, "workspace:|landing").or(within(tree, "workspace:/pc/hatch|landing")))).includes("Collapse"));
    await page.keyboard.press("Escape");
    await tree.getByRole("button", { name: "Agents of landing" }).click();
    await gone(tree.getByText("첫 화면 문구"));
  } },

  "where the list of all agents is hidden their order and who waits stay in reach, and no row goes from under the pointer": { ...DESK, async walk({ page, pc, open }) {
    pc.put({ ...pc.entities.get("pc") as Pc, pins: [] });
    await planted(page, true);
    await open("/pane/export");
    const shop = async (...wanted: string[]): Promise<void> => { let now: string[] = []; await until(async () => { now = (await page.locator(".workspace").first().locator("ul .title").allTextContents()); return now.join() === wanted.join(); }).catch(() => deepEqual(now, wanted)); };
    const sorts = async (name: string, more = name): Promise<void> => { await page.getByRole("button", { name: /^Sort agents/ }).click(); await page.getByRole("menuitemradio", { name, exact: true }).or(page.getByRole("menuitem", { name, exact: true })).click(); await see(page.getByRole("button", { name: `Sort agents: ${more}` })); };
    await shop("결제 중복 막기", "내보내기 버튼", "재시도 테스트", "재고 세기", "환불 단추 만들기");
    // who waits: a press lists them, and leads there
    await page.getByRole("button", { name: "1 needs you", exact: true }).click();
    await page.getByRole("menuitem", { name: /결제 중복 막기/ }).click();
    await until(() => page.url().includes("/pane/pay"));
    // an order that somebody chooses holds under each workspace, for a worktree by its agent
    await sorts("Name");
    await shop("결제 중복 막기", "내보내기 버튼", "재고 세기", "재시도 테스트", "환불 단추 만들기");
    await sorts("Priority");
    await shop("결제 중복 막기", "환불 단추 만들기", "재시도 테스트", "내보내기 버튼", "재고 세기");
    // where a worktree stands by what its agent does nobody puts it elsewhere
    ok(!(await menuOf(page, page.locator('.pc [data-menu="workspace:|refund"]').first())).some((one) => /^Move (?:up|down)$/.test(one)));
    await page.keyboard.press("Escape");
    const last = page.locator('.pc [data-menu="workspace:|stock"]').first(), { y } = (await last.boundingBox())!, below = page.locator(".pc").nth(1), { y: far } = (await below.boundingBox())!;
    await last.hover();
    // one begins to wait, one ends, and one comes: the workspace tells of that one at once
    pc.change("retry", { status: "blocked" });
    pc.change("count", { status: "working" });
    const shopNow = pc.entities.get("workspace:checkout") as Workspace;
    pc.put({ ...pc.entities.get("pane:export") as Pane, id: "fresh", title: "가격표", status: "blocked" }, { kind: "tab", id: "fresh-tab", name: null, shape: { pane: "fresh" }, alone: null }, { ...shopNow, panes: [...shopNow.panes, "fresh"], tabs: [...shopNow.tabs, "fresh-tab"] });
    await see(page.locator(".workspace").first().locator("> div").getByRole("img", { name: "Question" }));
    deepEqual([(await last.boundingBox())!.y, (await below.boundingBox())!.y], [y, far]);
    await shop("결제 중복 막기", "환불 단추 만들기", "재시도 테스트", "내보내기 버튼", "재고 세기");
    await page.mouse.move(900, 500);
    await until(async () => (await page.locator(".workspace").first().locator("ul .title").allTextContents()).slice(0, 3).toSorted().join() === ["가격표", "결제 중복 막기", "재시도 테스트"].toSorted().join());
    await see(page.getByRole("button", { name: "3 need you", exact: true }));
    // one that is pinned stands first in its workspace, and says so
    await menuOf(page, page.locator('.pc [data-menu="agent:|export"]').first());
    await entry(page, "Pin agent").click();
    await until(async () => (await page.locator(".workspace").first().locator("ul .title").first().textContent()) === "내보내기 버튼");
    await see(page.locator('.pc [data-menu="agent:|export"]').getByRole("img", { name: "Pinned" }));
  } },

  "the row of a worktree has the menu of the agent that it shows, and a worktree or a helper that is pinned stands by itself": { ...DESK, async walk({ page, pc, open }) {
    const pinned = (...pins: Pc["pins"] & object): void => pc.put({ ...pc.entities.get("pc") as Pc, pins }), stock = page.locator('.pc [data-menu="workspace:|stock"]').first(), menu = (title: string): Locator => page.getByRole("menu", { name: title, exact: true });
    pc.gone("question:q1");
    pinned();
    crowd(pc);
    pc.ends("report");
    pc.change("export", { status: "idle" });
    await planted(page, true);
    await open("/pane/export");
    const rest = ["- 환불 단추 만들기 #482 Working", "cli-tools", "- --retry 옵션 Working", "landing", "- 첫 화면 문구"], shop = ["checkout-api +2", "- 결제 중복 막기 Question", "- 내보내기 버튼", "- 재시도 테스트 Working"];
    await grows(page, ...shop, "- 재고 세기 #471", "- - 나사 세기 Done", ...rest);
    await menuOf(page, stock);
    await see(menu("재고 세기"));
    await see(stock.and(page.locator("[data-asked]")));
    // if the parent agent returns to a shell while its helper stays active, the merged row switches to the helper and drops the stale menu
    const countPane = pc.entities.get("pane:count") as Pane;
    pc.put({ ...countPane, agent: null, status: "idle" });
    await gone(menu("재고 세기"));
    equal(await page.locator("[data-asked]").count(), 0);
    await grows(page, ...shop, "- 나사 세기 #471 Done", ...rest);
    await menuOf(page, stock);
    await see(menu("나사 세기"));
    await see(stock.and(page.locator("[data-asked]")));
    await page.keyboard.press("Escape");
    pc.put(countPane);
    await grows(page, ...shop, "- 재고 세기 #471", "- - 나사 세기 Done", ...rest);
    // where only its helper is found that one has the row, and what the menu does is done to it
    const search = page.getByRole("searchbox", { name: "Search" });
    await search.fill("나사 세기");
    await grows(page, "checkout-api +2", "- 나사 세기 #471 Done");
    await menuOf(page, stock);
    await see(menu("나사 세기"));
    await entry(page, "Rename tab").click();
    const name = page.getByRole("dialog").getByRole("textbox", { name: "Tab name" });
    equal(await name.inputValue(), "나사 세기");
    await name.fill("Bolts");
    await page.keyboard.press("Enter");
    await until(() => pc.layouts.length === 1);
    deepEqual(pc.layouts, [{ do: "name_tab", tab: "bolts-tab", name: "Bolts" }]);
    await search.fill("");
    await search.press("Escape");
    // a helper that is pinned does not go with those that somebody folded away
    await page.getByRole("button", { name: "Helpers of 재고 세기" }).click();
    await grows(page, ...shop, "- 재고 세기 #471", ...rest);
    await page.mouse.move(900, 500);
    pinned({ kind: "pane", id: "bolts" });
    await grows(page, shop[0]!, "- brave-valley #471", "- - 나사 세기 Done", "- - 재고 세기", ...shop.slice(1), ...rest);
    await see(row(page, "agent", "|bolts").getByRole("img", { name: "Pinned" }));
    // a worktree that is pinned stands above all with a row of its own, folded by its row button
    pc.ends("bolts");
    pinned({ kind: "workspace", id: "stock" });
    await grows(page, "brave-valley #471", "- 재고 세기", ...shop, ...rest);
    ok(!(await menuOf(page, stock)).includes("Collapse"));
    await see(menu("brave-valley"));
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Agents of brave-valley" }).click();
    await grows(page, "brave-valley #471", ...shop, ...rest);
    ok(!(await menuOf(page, stock)).includes("Expand"));
  } },

  "while the pointer is over the agents under their workspaces a new workspace moves no row, and nobody who was there is lost": { ...DESK, async walk({ page, pc, pcs, open }) {
    const mini = pcs.get("mini")!, far = mini.entities.get("pc") as Pc, own = page.locator(".pc").first(), heads = own.locator(".workspace > div .title"), now = (): Pc => pc.entities.get("pc") as Pc, shop = (): Workspace => pc.entities.get("workspace:checkout") as Workspace;
    const without = (pane: string): Workspace => ({ ...shop(), panes: shop().panes.filter((one) => one !== pane), tabs: shop().tabs.filter((one) => one !== `${pane}-tab`) });
    const stand = async (...wanted: string[]): Promise<void> => { let now: string[] = []; await until(async () => { now = await heads.allTextContents(); return now.join() === wanted.join(); }).catch(() => deepEqual(now, wanted)); };
    pc.gone("question:q1");
    pc.put({ ...now(), pins: [] });
    mini.put({ ...far, workspaces: [] });
    await planted(page, true);
    await open("/pane/export");
    await stand("checkout-api");
    const last = page.locator('.pc [data-menu="workspace:|refund"]').first(), below = page.locator(".pc").last(), places = async (): Promise<number[]> => [(await last.boundingBox())!.y, (await below.boundingBox())!.y];
    await see(below.getByText("첫 화면 문구"));
    await last.hover();
    const before = await places();
    pc.put({ ...pc.entities.get("pane:count") as Pane, id: "price", title: "가격표" }, { kind: "tab", id: "price-tab", name: null, shape: { pane: "price" }, alone: null }, { kind: "workspace", id: "prices", name: "prices", panes: ["price"], tabs: ["price-tab"] }, { ...now(), workspaces: ["prices", ...now().workspaces] });
    pc.change("pay", { title: "결제 한 번만" });
    await see(own.getByText("결제 한 번만"));
    await stand("checkout-api");
    deepEqual(await places(), before);
    // an agent that goes into a new worktree is counted with its workspace, and one that goes into a new workspace is seen there, below the others
    pc.put(without("retry"), { ...pc.entities.get("workspace:refund") as Workspace, id: "again", name: "again", branch: "feat/again", pulls: [], panes: ["retry"], tabs: ["retry-tab"] }, { ...now(), workspaces: ["prices", "checkout", "again", "stock", "refund"] });
    await see(own.locator(".workspace > div").getByText("+1", { exact: true }));
    await see(own.locator(".workspace > div").getByRole("img", { name: "Working" }));
    pc.put(without("pay"), { kind: "workspace", id: "apart", name: "apart", panes: ["pay"], tabs: ["pay-tab"] }, { ...now(), workspaces: ["prices", "apart", "checkout", "again", "stock", "refund"] });
    await stand("checkout-api", "apart");
    await see(own.getByText("결제 한 번만"));
    // a PC that had nothing yet has all its rows at once
    mini.put(far);
    const cli = page.locator(".pc", { hasText: "cli-tools" });
    await see(cli.getByText("--retry 옵션"));
    await page.mouse.move(900, 500);
    await stand("prices", "apart", "checkout-api");
    await see(page.locator('.pc [data-menu="workspace:|again"]').getByText("재시도 테스트"));
    await gone(own.locator(".workspace > div").getByText("+1", { exact: true }));
    // so has one that answers again, and has an agent more by now
    mini.off = true;
    mini.cut();
    await see(cli.getByRole("img", { name: "No connection", exact: true }));
    await last.hover();
    const tools = mini.entities.get("workspace:cli") as Workspace;
    mini.put({ ...mini.entities.get("pane:flag") as Pane, id: "help", title: "도움말" }, { kind: "tab", id: "help-tab", name: null, shape: { pane: "help" }, alone: null }, { ...tools, panes: ["flag", "help"], tabs: ["flag-tab", "help-tab"] });
    mini.off = false;
    await see(cli.getByText("도움말"));
  } },

  "once a search ends all agents have their rows again, also under a pointer that came while somebody looked for one": { ...DESK, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.put({ ...pc.entities.get("pc") as Pc, pins: [] });
    pc.change("export", { status: "idle" });
    crowd(pc);
    await planted(page, false);
    await open("/pane/export");
    const tree = ["checkout-api +2", "- 결제 중복 막기 Question", "- 내보내기 버튼", "- 재시도 테스트 Working", "- brave-valley #471", "- - 재고 세기", "- - - 나사 세기 Done", "- - 재고 보고서", "- 환불 단추 만들기 #482 Working", "cli-tools", "- --retry 옵션 Working", "landing", "- 첫 화면 문구"];
    await grows(page, ...tree);
    const listed = await heads(page), search = page.getByRole("searchbox", { name: "Search" });
    for (const part of [page.locator('.pc [data-menu="workspace:|stock"]').first(), page.locator('.agents [data-menu="agent:|bolts"]')]) {
      await page.mouse.move(900, 500);
      await search.fill("나사 세기");
      await grows(page, "checkout-api +2", "- 나사 세기 #471 Done");
      await part.hover();
      await Bun.sleep(100);
      await search.press("Escape");
      await grows(page, ...tree);
      await stand(page, ...listed);
    }
  } },

  "the keys that lead to the next workspace pass over no worktree whose row is that of its agent": { ...DESK, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await planted(page, true);
    await page.addInitScript(() => { localStorage.setItem("ovis:settings", JSON.stringify({ shortcutOverrides: { "next-workspace": "ctrl+alt+j" } })); });
    await open("/pane/export");
    await see(page.locator('.pc [data-menu="workspace:|stock"]').getByText("재고 세기"));
    const pane = (): string => new URL(page.url()).pathname.split("/")[2]!;
    // what the key does comes a moment after the pane
    await until(async () => { if (pane() === "export") await page.keyboard.press("Control+Alt+KeyJ"); await Bun.sleep(100); return pane() !== "export"; });
    equal(pane(), "count");
    await page.keyboard.press("Control+Alt+KeyJ");
    await until(() => pane() === "refund");
  } },

  "a phone has the agents under their workspaces, their menus for a finger that rests, and their order without the list": { async walk({ page, pc, open }) {
    await planted(page, true);
    crowd(pc);
    await open("/");
    await grows(page, "checkout-api +2", "- 결제 중복 막기 Question", "- 내보내기 버튼 Done", "- 재시도 테스트 Working", "- brave-valley #471", "- - 재고 세기", "- - - 나사 세기 Done", "- - 재고 보고서", "- 환불 단추 만들기 #482 Working", "cli-tools", "- --retry 옵션 Working", "landing", "- 첫 화면 문구");
    equal(await page.locator(".agents").count(), 0);
    ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    // each is as high as a finger needs
    ok((await page.locator(".pc [data-menu^='agent:']").evaluateAll((all) => all.map((one) => one.getBoundingClientRect().height))).every((height) => height >= 44));
    await come(page);
    await rest(page, row(page, "agent", "|report"), 700);
    const asked = page.getByRole("dialog", { name: "재고 보고서" });
    await see(asked.getByRole("button", { name: "Mute alerts" }));
    await tap(asked.getByRole("button", { name: "Cancel" }));
    await gone(asked);
    await tap(page.getByRole("button", { name: /^Sort agents/ }));
    const orders = page.getByRole("dialog", { name: /^Sort agents/ });
    await see(orders);
    deepEqual((await orders.locator("button > span:first-of-type").allInnerTexts()).slice(0, 5), ["Waiting first", "Grouped by workspace", "Activity", "Name", "Priority"]);
    await tap(page.getByRole("dialog", { name: /^Sort agents/ }).getByText("Name", { exact: true }));
    // a worktree with several goes by its own name
    await grows(page, "checkout-api +2", "- brave-valley #471", "- - 재고 보고서", "- - 재고 세기", "- - - 나사 세기 Done", "- 결제 중복 막기 Question", "- 내보내기 버튼 Done", "- 재시도 테스트 Working", "- 환불 단추 만들기 #482 Working", "cli-tools", "- --retry 옵션 Working", "landing", "- 첫 화면 문구");
    await tap(page.getByRole("button", { name: "1 needs you", exact: true }));
    await tap(page.getByRole("dialog", { name: "1 needs you" }).getByText("결제 중복 막기"));
    await until(() => page.url().includes("/pane/pay"));
  } },

  "agents of one name that come to ask while a phone lists those who do have a row each, over the one that was there": { async walk({ page, pc, open }) {
    await planted(page, true);
    crowd(pc);
    await open("/");
    await tap(page.getByRole("button", { name: "1 needs you", exact: true }));
    const menu = page.getByRole("dialog", { name: /needs? you$/ }), rows = (): Promise<string[]> => menu.locator("a").evaluateAll((all) => all.map((one) => one.getAttribute("href")!.split("/").at(-1)!));
    await until(async () => (await rows()).join() === "pay");
    // on a busy machine it stands still for a moment on its way up, too
    await until(() => menu.evaluate((one) => !one.hasAttribute("data-starting-style") && one.getAnimations().length === 0));
    const top = (): Promise<number> => menu.locator("a[href$='/pay']").evaluate((one) => Math.round(one.getBoundingClientRect().top)), before = await top();
    // two have the name of the one that is there
    for (const [n, id] of ["export", "retry"].entries()) {
      pc.change(id, { status: "blocked", title: "결제 중복 막기" });
      await until(async () => (await rows()).length === n + 2);
      equal((await rows()).at(-1), "pay");
      equal(await top(), before);
    }
    deepEqual((await rows()).toSorted(), ["export", "pay", "retry"]);
    await tap(menu.locator("a[href$='/retry']"));
    await until(() => page.url().includes("/pane/retry"));
  } },

  "a pull request that gets another title keeps its row in a phone's open menu": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open();
    await tap(page.getByRole("button", { name: "More", exact: true }));
    const menu = page.getByRole("dialog", { name: "More" }), row = menu.getByRole("button", { name: /#484 / });
    await row.waitFor({ state: "attached" });
    const all = (): Promise<string[]> => menu.locator("a, button").evaluateAll((all) => all.map((one) => /#\d+/.exec(one.textContent)?.[0] ?? one.textContent)), before = await until(async () => { const one = await all(); await Bun.sleep(200); return one.join() === (await all()).join(); }).then(all);
    await row.evaluate((one) => { one.focus(); one.dataset["was"] = ""; });
    const shop = pc.entities.get("workspace:checkout") as Workspace;
    pc.put({ ...shop, pulls: shop.pulls!.map((pull) => pull.number === 484 ? { ...pull, title: "Another title" } : pull) });
    await menu.getByRole("button", { name: /#484 Another title/ }).waitFor({ state: "attached" });
    deepEqual(await all(), before);
    ok(await menu.getByRole("button", { name: /#484 Another title/ }).evaluate((one) => one.dataset["was"] === "" && one === document.activeElement), "it is another row by now");
  } },
};
