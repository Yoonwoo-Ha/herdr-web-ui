import { deepEqual, equal, ok } from "node:assert/strict";
import type { Page } from "playwright-core";
import type { AgentCatalogResponse } from "../protocol/settings-agents.ts";
import type { Pane, Workspace } from "../protocol/v1.ts";
import type { Way } from "./run.ts";
import { gone, see, until, type Ways } from "./ways.ts";

/** Whether the words of the app have room: each language at the width of a folded phone, a phone and a PC. What somebody named themselves may be cut, so all names here are short. */

/** What is wrong with the words that stand in `root` now: cut with an ellipsis, broken within a word, or beyond the window. */
const wrong = (page: Page, root: string): Promise<string[]> => page.locator(root).filter({ visible: true }).last().evaluate((all) => {
  const found: string[] = [], words = all.ownerDocument.createTreeWalker(all, 4), range = all.ownerDocument.createRange(), wide = all.ownerDocument.documentElement.clientWidth;
  for (let text = words.nextNode(); text; text = words.nextNode()) {
    const own = text.parentElement!, said = text.textContent!, box = own.getBoundingClientRect();
    if (!said.trim() || !own.checkVisibility({ opacityProperty: true, visibilityProperty: true }) || own.closest(".sr-only, option, [data-sideways]") || box.width < 2) continue;
    range.selectNodeContents(text);
    for (let at: Element | null = own; at && at !== all.parentElement; at = at.parentElement) {
      const { textOverflow, webkitLineClamp } = getComputedStyle(at);
      if ((textOverflow === "ellipsis" && at.scrollWidth > at.clientWidth) || (webkitLineClamp !== "none" && at.scrollHeight > at.clientHeight + 1)) { found.push(`cut: ${said}`); break; }
    }
    if (range.getBoundingClientRect().right > wide + 1 && !own.closest("pre, .overflow-x-auto, [aria-hidden=true]")) found.push(`outside: ${said}`);
    for (const { 0: word, index } of said.matchAll(/(?<![\w/.])[A-Za-z]{2,}/g)) {
      range.setStart(text, index);
      range.setEnd(text, index + word.length);
      if (new Set([...range.getClientRects()].map(({ top }) => Math.round(top))).size > 1) found.push(`broken: ${word}`);
    }
  }
  return found;
});

const LARGE = { en: "Make the terminal as large as this window", ko: "터미널을 이 창 크기로 맞추기", ja: "ターミナルをこのウィンドウの大きさに合わせる", zh: "使终端适应此窗口大小" };
const LANGUAGES = ["en", "ko", "ja", "zh"] as const, DIALOG = "[role=dialog]";
const NONE = { platform: "linux", agents: [["claude", "Claude Code"], ["opencode", "OpenCode"], ["agy", "Antigravity"], ["codex", "Codex"]].map(([id, name]) => ({
  id: id!, name: name!, detect: { binaries: [id!] }, sign_in: null, install: { primary: { command: `install ${id}` } }, no_install: null, min_version: null, state: { installed: false, binary: null, on_path: false, version: null, version_ok: null },
})) } as unknown as AgentCatalogResponse;

async function look({ page, open }: Way, wide: number, language: keyof typeof LARGE): Promise<string[]> {
  const faults: string[] = [], add = (where: string, all: readonly string[]): void => { faults.push(...all.map((one) => `${where}, ${wide}: ${one}`)); }, narrow = wide < 700;
  const at = async (where: string, path: string, root = DIALOG, least = 60): Promise<void> => { await open(path); await see(page.locator(root)); await until(async () => (await page.locator(root).filter({ visible: true }).last().innerText()).length > least); await Bun.sleep(150); add(where, await wrong(page, root)); };
  await at("new work", "/next/new");
  // it asks there where the work begins
  equal(await page.getByRole("dialog").getByRole("group").filter({ has: page.locator("button:nth-child(3):last-child") }).count() > 0, true);
  // the part of the path that says where one is
  add("new work", await page.getByRole("dialog").locator("input.font-mono").evaluate((field: HTMLInputElement) => field.scrollLeft >= field.scrollWidth - field.clientWidth - 2) ? [] : ["the end of the folder"]);
  await at("key bar", "/next/settings/key-bar");
  await at("agents", "/next/settings/agents");
  await page.locator("[data-agent=opencode]").waitFor({ state: "attached" });
  await page.locator("details").evaluateAll((all) => { for (const one of all) (one as HTMLDetailsElement).open = true; });
  await see(page.locator("[data-agent=opencode]"));
  add("agents", await wrong(page, DIALOG));
  await at("devices", "/next/settings/devices");
  // beside a button the text is no narrow column
  add("devices", await page.getByRole("dialog").locator("[data-row]").evaluateAll((rows) => rows.flatMap((row) => { const note = row.firstElementChild!, { width, height } = note.getBoundingClientRect(); return width < 150 && height > 90 ? [`squeezed: ${note.textContent}`] : []; })));
  await at("about", "/next/settings/about");
  await page.locator("details summary").click();
  await see(page.locator("details pre"));
  add("about", [...await wrong(page, DIALOG), ...await page.locator("details pre").evaluate((all) => all.getBoundingClientRect().right <= document.documentElement.clientWidth) ? [] : ["outside: what is sent"]]);
  if (narrow) {
    await at("a file", "/next/pane/pay/file/README.md", ".box header", 8);
    await at("the changes", "/next/pane/pay/changes", ".box");
    add("the changes", await page.locator(".box div:has(> nav)").first().evaluate((row) => {
      const lines = [...row.querySelectorAll("button")].filter((one) => !one.closest("nav")).map((one) => Math.round(one.getBoundingClientRect().y));
      return lines.length === 3 && new Set(lines).size === 1;
    }) ? [] : ["one of the three signs alone in a line"]);
    await open("/next/pane/retry/terminal");
    await see(page.locator("canvas, .ghostty-row, .pane-terminal"));
    const all = page.locator("main.pane > header button[aria-haspopup]").last();
    // it is among them once the PC has said how large the terminal is
    await until(async () => {
      await all.tap();
      await Bun.sleep(400);
      if (await page.getByRole("dialog").getByText(LARGE[language], { exact: true }).count() > 0) return true;
      await page.keyboard.press("Escape");
      await Bun.sleep(400);
      return false;
    });
    add("more of a terminal", await wrong(page, DIALOG));
  }
  return faults;
}
async function ready({ page, pc }: Way, language: string): Promise<void> {
  pc.gone("question:q1");
  pc.catalog = NONE;
  pc.countsBlocked = true;
  pc.countsSent = { opened_in_the_new_screens_and_begun_from_the_overview: ["pull_requests_of_all_pcs", "a_worktree"] };
  // its window is on the PC, and larger than a phone
  pc.terminal("retry").grid = { columns: 140, rows: 40 };
  pc.put({ ...pc.entities.get("workspace:checkout") as Workspace, worktrees: "starts" });
  await page.addInitScript((language) => {
    localStorage.setItem("ovis:settings", JSON.stringify({ language }));
    localStorage.setItem("ovis:recent-directories:local", JSON.stringify(["/srv/shop-cart", "/srv/shop-coupon", "/srv/payments", "/srv/landing", "/home/me/a-rather-long-place/for-the-customers/of-the-north/shop"]));
  }, language);
}

/** Every page of the settings, and what of it is folded, on the smallest phone. */
async function lookThrough({ page, open }: Way): Promise<string[]> {
  const faults: string[] = [];
  await open("/next/settings");
  await see(page.locator(`${DIALOG} nav a[href*='/settings/']`));
  const paths = await page.locator(`${DIALOG} nav a[href*='/settings/']`).evaluateAll((all) => all.map((one) => new URL((one as HTMLAnchorElement).href).pathname));
  ok(paths.length >= 12, `only ${paths.length} pages`);
  for (const path of [...paths, "/next/settings/key-bar"]) {
    await open(path);
    await until(async () => (await page.locator(DIALOG).filter({ visible: true }).last().innerText()).length > 60);
    await page.locator(`${DIALOG} details`).evaluateAll((all) => { for (const one of all) (one as HTMLDetailsElement).open = true; });
    await Bun.sleep(150);
    // a row that goes past the edge moves the page sideways under a finger
    const wide = await page.locator(DIALOG).filter({ visible: true }).last().evaluate((one) => [one.ownerDocument.documentElement, one, ...one.querySelectorAll(".overflow-y-auto")].filter((at) => at.scrollWidth > at.clientWidth + 1).map((at) => `sideways: ${at.tagName} ${at.className.toString().slice(0, 60)}`));
    // the name of a field stands over it: from the top they take turns
    if (path.endsWith("/models")) wide.push(...await page.locator(DIALOG).filter({ visible: true }).last().evaluate((all) => {
      const tops = (row: Element, what: string): number[] => [...row.querySelectorAll<HTMLElement>(what)].filter((one) => one.getClientRects().length > 0).map((one) => one.getBoundingClientRect().top).sort((a, b) => a - b);
      const rows = [...all.querySelectorAll("[data-row]")].map((row) => [tops(row, ".grid > span[aria-hidden]"), tops(row, ".grid button, .grid input:not([aria-hidden])")] as const).filter(([names]) => names.length > 0);
      return [...rows.length > 0 ? [] : ["no names of fields"], ...rows.flatMap(([names, fields], n) => names.length === fields.length && names.every((top, i) => top < fields[i]! && (i === 0 || top > fields[i - 1]!)) ? [] : [`a name away from its field in row ${n}`])];
    }));
    faults.push(...[...wide, ...await wrong(page, DIALOG)].map((one) => `${path}: ${one}`));
  }
  return faults;
}

export const ROOM_WAYS: Ways = Object.fromEntries(LANGUAGES.flatMap((language): [string, Ways[string]][] => [
  // one width each: a busy runner takes half a minute for two
  ...([["a phone", 390], ["a folded phone", 344]] as const).map(([what, width]): [string, Ways[string]] => [`the words of the app have room on ${what}, ${language}`, { size: { width, height: 844 }, async walk(way) { await ready(way, language); deepEqual(await look(way, width, language), []); } }]),
  [`every page of the settings has room on the smallest phone, ${language}`, { size: { width: 320, height: 568 }, async walk(way) { await ready(way, language); deepEqual(await lookThrough(way), []); } }],
  [`the words of the app have room on a PC, ${language}`, { size: { width: 1440, height: 900 }, device: { platform: "Linux x86_64", touch: 0 }, async walk(way) { await ready(way, language); deepEqual(await look(way, 1440, language), []); } }],
]).concat([["the end of a long folder stays in sight on a phone as its field gets narrower", { async walk({ page, pc, open }) {
  pc.gone("question:q1");
  const folder = "/srv/projects/northern-region/shop";
  pc.put({ ...pc.entities.get("workspace:checkout") as Workspace, folder }, { ...pc.entities.get("pane:pay") as Pane, folder });
  await open("/next/new");
  const field = page.getByRole("textbox", { name: "Directory" }), atEnd = (): Promise<boolean> => field.evaluate((one: HTMLInputElement) => one.scrollLeft > 0 && one.scrollWidth - one.clientWidth - one.scrollLeft <= 2);
  await see(field);
  equal(await field.inputValue(), folder);
  await until(atEnd);
  await page.setViewportSize({ width: 344, height: 844 });
  await until(atEnd);
} }], ["that something was copied stands on a phone in the place of the title, and the title is there again after it", { async walk({ page, pc, open }) {
  pc.gone("question:q1");
  // Safari has it since 17.4 only
  await page.addInitScript("delete Element.prototype.checkVisibility");
  await open("/next/pane/pay");
  const title = page.getByRole("heading", { level: 1 }), said = page.getByRole("status").filter({ hasText: /^(?:Link copied|Not copied)/ });
  await see(title);
  const { x } = (await title.boundingBox())!;
  await page.getByRole("button", { name: "More" }).first().tap();
  await page.getByRole("button", { name: "Copy link", exact: true }).tap();
  await see(said);
  await gone(title);
  const box = (await said.boundingBox())!, others = await page.locator("main.pane > header a, main.pane > header button").evaluateAll((all) => all.map((one) => one.getBoundingClientRect().toJSON() as DOMRect));
  ok(Math.abs(box.x - x) < 8);
  equal(others.some((one) => one.left < box.x + box.width && one.right > box.x && one.top < box.y + box.height && one.bottom > box.y), false);
  await see(title);
  equal(await said.count(), 0);
  // who unfolds the phone meanwhile sees it where a PC has it, and the title of what is open then
  await page.getByRole("button", { name: "More" }).first().tap();
  await page.getByRole("button", { name: "Copy link", exact: true }).tap();
  await see(said);
  await page.setViewportSize({ width: 1000, height: 844 });
  await until(async () => { const now = await said.boundingBox(); return now !== null && Math.abs(now.x + now.width / 2 - 500) < 2; });
  equal(await page.locator("[data-title]").evaluateAll((all) => all.some((one) => (one as HTMLElement).style.visibility === "hidden")), false);
} }]]));
