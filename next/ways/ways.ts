import { deepEqual, doesNotMatch, equal, match, ok } from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Locator, Page } from "playwright-core";
import type { Answer, Entry, Limit, Pane, Pc, Question, Shape, Start, Step, Tab, Task, Workspace } from "../protocol/v1.ts";
import type { Way } from "./run.ts";
import type { ScriptedPc } from "./server.ts";
import { push, talk } from "./shop.ts";

/** The ways people use the client. Each stands for a promise somebody relies on; the faults they once met are in the names. */
/** `device`: what the page takes itself to be on, over a phone; `on`: the one browser that has it; `both`: something in it differs where the PC opens today's screens and not these `first`; `noise`: faults that are not Ovis's. */
export type Ways = Record<string, { size?: { width: number; height: number }; on?: "chromium" | "webkit"; device?: Device; noise?: RegExp; /** It is about noon where the page is: a time some minutes from now is of the same day. */ noon?: true } & ({ both?: never; walk(way: Way): Promise<void> } | { both: true; walk(way: Way & { first: boolean }): Promise<void> })>;
export interface Device { userAgent?: string; platform: string; touch: number }
/** The last words of a chat, looked at after every frame: before it is drawn they may still be put back. */
async function still({ page, pc, open }: Way): Promise<void> {
  pc.gone("question:q1");
  pc.change("pay", { status: "working", since: Date.now() - 600_000 });
  const words = (i: number): string => `Line ${i}. ${"More words of it. ".repeat(i % 9)}`, news = (i: number): void => pc.say("pay", { type: "text", id: `new${i}`, at: Date.now(), text: `News ${i}\n\nand more\n\nand more` });
  pc.chats.set("pay", talk(...Array.from({ length: 40 }, (_, i) => ({ type: "text" as const, text: words(i) }))));
  await open();
  await see(page.getByText("Working…"));
  const up = (by: number): Promise<void> => page.locator(".chat .scroller").evaluate((box, by) => { (box as unknown as { scrollBy(x: number, y: number): void }).scrollBy(0, by); }, by);
  const last = page.getByRole("log").getByText("Line 39.");
  // the row that comes into sight above has its own height only then, and takes nobody back. The browser may round then
  const first = await rest(last);
  for (let by = 7; by <= 126; by += 7) { await up(-7); await Bun.sleep(60); const off = (await last.boundingBox())!.y - first - by; ok(Math.abs(off) <= 2, `${by} px up, and ${off} px more`); }
  await up(10_000);
  const looks = async (what: Locator, change: () => Promise<void>): Promise<number> => {
    const before = await rest(what);
    await what.evaluate((element) => { const all: number[] = [], after = new MessageChannel(), look = (): void => { requestAnimationFrame(() => { after.port2.postMessage(0); }); };
      after.port1.onmessage = () => { all.push(element.getBoundingClientRect().top); look(); };
      look();
      Object.assign(globalThis, { tops: all }); });
    await change();
    await rest(what);
    // one look may come between what came in and the frame that shows it
    const off = (await page.evaluate<number[]>("tops")).map((top) => Math.abs(top - before));
    return Math.max(...off.map((by, i) => Math.min(by, off[i + 1] ?? by)));
  };
  const drops = await looks(last, async () => { pc.change("pay", { status: "idle", since: Date.now() }); await gone(page.getByText("Working…")); });
  // nor when it works again, but for the line with the copies: with a mouse it has room of its own
  const rises = await looks(last, async () => { pc.change("pay", { status: "working", since: Date.now() }); await see(page.getByText("Working…")); });
  ok(drops <= 1 && rises <= (page.viewportSize()!.width > 1_000 ? 33 : 1), `They moved by ${drops} and ${rises} px`);
  await up(-12);
  const moved = await looks(last, async () => { for (let i = 0; i < 4; i++) { news(i); await page.getByText(`News ${i}`).waitFor({ state: "attached" }); if (i === 0) await see(page.getByRole("button", { name: "New below" })); } });
  ok(moved <= 2, `It was taken along by ${moved} px`);
  // at the very end it goes on
  await up(10_000);
  news(4);
  await until(() => inView(page.getByText("News 4")));
}

/** Seven languages, wherever code is shown. */
async function colours({ page, pc, open }: Way): Promise<void> {
  const codes = [["csharp", "Pay.cs", "return", "//"], ["php", "pay.php", "return", "//"], ["ruby", "pay.rb", "return", "#"], ["scala", "Pay.scala", "return", "//"], ["dart", "pay.dart", "return", "//"], ["groovy", "build.gradle", "return", "//"], ["powershell", "Pay.ps1", "return", "#"]] as const;
  const written = (word: string, sign: string): string => `${word} 42 ${sign} as it was paid`;
  const seen = async (where: Locator, word: string): Promise<void> => { await see(where.locator(".c-kwd", { hasText: word })); await see(where.locator(".c-num", { hasText: "42" })); await see(where.locator(".c-cmnt", { hasText: "as it was paid" })); };
  pc.gone("question:q1");
  pc.chats.set("pay", talk({ type: "text", text: codes.map(([language, , word, sign]) => `\`\`\`${language}\n${written(word, sign)}\n\`\`\``).join("\n\n") }));
  await open();
  for (const [i, [, , word]] of codes.entries()) await seen(page.getByRole("log").locator("figure").nth(i), word);
  pc.changes = { ...pc.changes!, files: codes.map(([, path]) => ({ path, was: null, what: "changed", added: 1, removed: 1 })) };
  for (const [, path, word, sign] of codes) {
    pc.files.set(`/home/me/shop/${path}`, `${written(word, sign)}\n`);
    pc.patches.set(path, `--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-old\n+${written(word, sign)}\n`);
  }
  // as a link does: to load the page anew each time takes a busy machine too long
  const goes = (to: string): Promise<void> => page.evaluate((to) => { history.pushState(null, "", to); dispatchEvent(new PopStateEvent("popstate")); }, to);
  for (const [, path, word] of codes) {
    await goes(`/next/pane/pay/file/${path}`);
    await seen(page.locator(".lines"), word);
  }
  await goes("/next/pane/pay/changes");
  for (const [, path, word] of codes) {
    await page.locator(`button[aria-label="${path}"]`).tap();
    await seen(page.getByLabel(path, { exact: true }).locator('[data-s="+"]'), word);
  }
}

/** What a PC says of the runtime it is on, where it has both. */
const runsOn = (serving: "herdr" | "herdr-core"): NonNullable<ScriptedPc["runtimeHealth"]> => ({ runtime: serving, herdr: serving === "herdr-core" ? { version: "0.1.24", runtime: "herdr-core", restore_screen: true } : { version: "0.9.3" }, herdr_core: { version: "0.1.24", session: "default", running: true }, herdr_runtime: { serving, source: "saved", tui: { installed: true, running: true }, app_installed: true, switch_to: serving === "herdr" ? "herdr-core" : "herdr", locked: null, default_runtime: "herdr-core" } });
/** The next request of the page to `path` is lost on its way, and the page's `data-lost` says so. WebKit takes no word of the ways' own over a request of a page that is open. */
const loseOnce = (page: Page, path: string): Promise<void> => page.evaluate((path) => {
  const real = globalThis.fetch;
  globalThis.fetch = Object.assign((...given: Parameters<typeof fetch>) => { if (given[0] !== path) return real(...given); globalThis.fetch = real; document.documentElement.dataset["lost"] = path; return Promise.reject(new TypeError("gone")); }, real);
}, path);

/** What the rings of agents at work look like, by the pixels of the page: neither engine tells which step of a moving picture it shows. */
export function ringsOf(page: Page) {
  /** Of each sign that nothing lies over, which of its pixels are rather of the theme's colour for it than of the ground, how far the nearest is from that, and how strong it stands in the middle, where 1 is the colour itself and 0 the ground. */
  const looks = async (signs: Locator, name = "--working"): Promise<{ shape: string; off: number; colour: number[]; middle: number }[]> => {
    const places = () => signs.evaluateAll((all) => all.flatMap((sign) => { const { x, y, width, height } = sign.getBoundingClientRect(); return document.elementFromPoint(x + width / 2, y + height / 2) === sign ? [{ x, y, width, height }] : []; }));
    let boxes = await places(), png = "";
    // a row may just go to another place
    await until(async () => { const had = JSON.stringify(boxes); png = (await page.screenshot()).toString("base64"); boxes = await places(); return JSON.stringify(boxes) === had; });
    return page.evaluate(async ({ png, boxes, name }) => {
      const image = new Image(), canvas = document.createElement("canvas"), ink = canvas.getContext("2d", { willReadFrequently: true })!;
      image.src = `data:image/png;base64,${png}`;
      await image.decode();
      [canvas.width, canvas.height] = [image.width, image.height];
      ink.drawImage(image, 0, 0);
      ink.fillStyle = getComputedStyle(document.documentElement).getPropertyValue(name);
      ink.fillRect(0, 0, 1, 1);
      const own = [...ink.getImageData(0, 0, 1, 1).data.slice(0, 3)];
      return boxes.map(({ x, y, width, height }) => {
        const { data } = ink.getImageData(Math.round(x), Math.round(y), Math.round(width), Math.round(height)), pixels = Array.from({ length: data.length / 4 }, (_, i) => [...data.slice(4 * i, 4 * i + 3)]);
        const off = (one: number[], other: number[]): number => Math.max(...one.map((part, i) => Math.abs(part - other[i]!)));
        // of the parts of the colour the one that is furthest from the ground tells it best
        const ground = pixels[0]!, centre = pixels[Math.floor(height / 2) * Math.round(width) + Math.floor(width / 2)]!, best = own.map((part, i) => Math.abs(part - ground[i]!)).reduce((most, one, i, all) => one > all[most]! ? i : most, 0);
        return { middle: (centre[best]! - ground[best]!) / (own[best]! - ground[best]!), shape: pixels.map((one) => off(one, own) < off(one, pixels[0]!) ? "#" : ".").join(""), off: Math.min(...pixels.map((one) => off(one, own))), colour: own };
      });
    }, { png, boxes, name });
  };
  /** What they look like in more than a turn: at no even distance, which could meet the same step each time. */
  const pictures = async (signs: Locator, name?: string): Promise<Set<string>> => {
    const seen = new Set<string>();
    for (let i = 0; i < 8; i += 1) {
      const now = await looks(signs, name);
      ok(now.length > 0 && now.every(({ off }) => off < 30), `not all in the colour of the theme: ${now.map(({ off }) => off).join()}`);
      equal(new Set(now.map(({ shape }) => shape)).size, 1, `not as one: ${now.map(({ shape }) => shape).join(" ")}`);
      seen.add(now[0]!.shape);
      await Bun.sleep(30 + 17 * i);
    }
    return seen;
  };
  /** So many are seen, their rows have their places, and the theme is there. */
  const settled = (signs: Locator, many: number): Promise<void> => until(async () => { const now = await looks(signs); return now.length >= many && now.every(({ off }) => off < 30); });
  return { looks, pictures, settled };
}

export const WAYS: Ways = {
  "from an alert to an answer": { async walk({ page, pc, open }) {
    await open();
    await tap(option(page, 1));
    await gone(card(page));
    const yes = page.getByText("Yes · git push origin feat/idempotency");
    await see(yes);
    deepEqual(pc.typed, ["pay answers q1: 1"]);
    // what the agent writes then comes after it
    pc.change("pay", { status: "working" });
    pc.writes("pay", "It is pushed.");
    const words = page.getByText("It is pushed.");
    await see(words);
    ok((await words.boundingBox())!.y > (await yes.boundingBox())!.y);
  } },

  "opened at a chat, a page asks for the menus once what draws it is here": { async walk({ page, pc, open }) {
    const asked = (file: RegExp): boolean => pc.parts.some((path) => file.test(path));
    // from the second visit on they come at once after that
    await page.addInitScript("Object.defineProperty(navigator.serviceWorker, 'controller', { value: {} })");
    const chat = pc.hold(/\/markdown-.*\.js$/), opened = open();
    await until(() => asked(/\/markdown-/));
    await Bun.sleep(500);
    equal(asked(/\/(?:count|note|pane-menu)-/), false);
    chat();
    await opened;
    await until(() => asked(/\/pane-menu-/));
  } },

  "a tap on a card nobody can have read yet does nothing": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open();
    await see(box(page));
    // pressed as it comes: a busy runner is too slow for a tap from outside
    await page.evaluate(`globalThis.pressed = new Promise((done) => { const comes = new MutationObserver(() => { const yes = document.querySelector(".option"); if (!yes) return; comes.disconnect(); yes.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })); yes.click(); done(); }); comes.observe(document.body, { childList: true, subtree: true }); }), 0`);
    pc.put(push());
    await page.evaluate("pressed");
    await Bun.sleep(300);
    deepEqual(pc.typed, []);
    await tap(option(page, 1));
    await gone(card(page));
    deepEqual(pc.typed, ["pay answers q1: 1"]);
  } },

  "a double tap does not answer the next question": { async walk({ page, pc, open }) {
    pc.onAnswer = () => { pc.gone("question:q1"); if (pc.typed.length === 1) pc.put({ ...push("q2"), text: "Delete everything?" }); };
    await open();
    await ready(option(page, 1));
    const { x, y } = (await option(page, 1).boundingBox())!;
    await page.evaluate("globalThis.downs = []; addEventListener('pointerdown', ({ timeStamp }) => downs.push(timeStamp), true)");
    for (let i = 0; i < 4; i++) { await page.touchscreen.tap(x + 20, y + 20); await Bun.sleep(50); }
    await see(page.getByText("Delete everything?"));
    await Bun.sleep(300);
    // on a busy runner they are no double tap: one that comes long after the one before it may be meant
    const downs = await page.evaluate<number[]>("downs");
    if (downs.every((at, i) => i === 0 || at - downs[i - 1]! < 600)) deepEqual(pc.typed, ["pay answers q1: 1"]);
  } },

  "a press counts by when the finger or the key came down, and only a moment after the question was drawn": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open();
    await see(box(page));
    // a slow device: it takes long to draw the card, and hears of each press late. Every one comes 400 ms after the card or the press before it
    const presses = async (what: string, type: string): Promise<void> => {
      await page.evaluate(`globalThis.pressed = new Promise((done) => {
        const comes = new MutationObserver(() => { if (!document.querySelector(".option")) return; comes.disconnect(); requestAnimationFrame(async () => {
          let last = performance.now() + 500; while (performance.now() < last);
          for (let i = 0; i < 3; i++) {
            const field = document.querySelector("${what}"); while (performance.now() < last + 700 || field?.value === "") await new Promise((go) => setTimeout(go, 20));
            if (!field) break;
            for (const type of ${type}) { const event = type === "keydown" ? new KeyboardEvent(type, { key: "Enter", ctrlKey: true, bubbles: true, cancelable: true }) : new PointerEvent(type, { bubbles: true, cancelable: true }); Object.defineProperty(event, "timeStamp", { value: last + 400 }); field.dispatchEvent(event); }
            last = performance.now();
          }
          done();
        }); });
        comes.observe(document.body, { childList: true, subtree: true });
      }), 0`);
    };
    await presses(".option span", '["pointerdown", "click"]');
    pc.put(push());
    await page.evaluate("pressed");
    await Bun.sleep(300);
    deepEqual(pc.typed, []);
    await tap(option(page, 1));
    await gone(card(page));
    await presses(".composer textarea", '["keydown"]');
    pc.put(inWords({ id: "q2" }));
    await see(card(page));
    await box(page).fill("1");
    await page.evaluate("pressed");
    await Bun.sleep(300);
    deepEqual(pc.typed, ["pay answers q1: 1"]);
    await Bun.sleep(1_000);
    await box(page).press("Control+Enter");
    await gone(card(page));
    deepEqual(pc.typed, ["pay answers q1: 1", "pay answers q2: 1"]);
  } },

  "the card says which answer was pressed while it is on its way": { async walk({ page, pc, open }) {
    pc.delayMs = 6_000;
    await open();
    await tap(option(page, 2));
    await see(card(page).getByText("Sending…"));
    equal(await option(page, 2).getAttribute("aria-pressed"), "true");
    // also after somebody looked elsewhere
    await page.getByRole("link", { name: "Terminal", exact: true }).tap();
    await page.getByRole("link", { name: "Chat", exact: true }).tap();
    equal(await option(page, 2).getAttribute("aria-pressed"), "true");
  } },

  "an answer whose receipt was lost is typed once": { async walk({ page, pc, open }) {
    pc.loseNext = 1;
    pc.onAnswer = () => {};
    await open();
    await tap(option(page, 1));
    await until(() => [...pc.asked.values()][0] === 2);
    pc.gone("question:q1");
    await see(page.locator(".answered", { hasText: "Yes · git push origin feat/idempotency" }));
    deepEqual(pc.typed, ["pay answers q1: 1"]);
    // what allows nothing is known by what it asked, and not by the last that was said about it
    pc.put({ kind: "question", id: "q2", pane: "pay", asked: Date.now(), text: "Auto mode can't check actions", about: "The check isn't getting through.\n\nTo fix this, use a Claude model.", options: [{ id: "1", label: "Stay in auto mode", detail: null }, { id: "2", label: "Leave it and stop", detail: null }], many: false, write: false });
    await tap(option(page, 2));
    await until(() => pc.typed.length === 2);
    pc.gone("question:q2");
    await see(page.locator(".answered", { hasText: "Leave it and stop · Auto mode can't check actions" }));
    // of a file the last line says nothing
    for (const [id, text, about, told] of [["q3", "Do you want to create Makefile?", "Create file\nMakefile\n\n1 all:\n2   bun run build", "Do you want to create Makefile?"], ["q4", "Accept this file edit?", "~/shop/notes.txt  +1 -1\n  1  -  hi\n  1  +  bye", "~/shop/notes.txt +1 -1"]] as const) {
      const before = pc.typed.length;
      pc.put({ ...push(), id, text, about });
      await tap(option(page, 1));
      await until(() => pc.typed.length > before);
      pc.gone(`question:${id}`);
      await see(page.locator(".answered").getByText(`Yes · ${told}`, { exact: true }));
    }
  } },

  "a command that waits for a yes stands first on its card and alone in the row of the answer, with all else that was said under it": { async walk({ page, pc, open }) {
    // what for is the agent's word, and may have the command in it, as the program's rule may
    const command = "cat > notes.txt <<EOF\nFirst part\n\nSecond part\nEOF", what = `Write notes\n\n${command}\n\nIt was checked`, why = `Rule Bash(${command}:*) says to ask.`;
    pc.put({ ...push(), text: "Do you want to proceed?", about: `${what}\n\n${command}\n\n${why}`, command, ends: new Date().setHours(23, 58) });
    pc.onAnswer = () => {};
    await open();
    await see(page.locator(".card pre"));
    deepEqual([await page.locator(".card pre").innerText(), await page.locator(".card pre ~ p").allInnerTexts(), await page.locator(".card pre").locator("xpath=../../following-sibling::*[1]").innerText()], [command, [what], why]);
    await see(page.locator(".card").getByText("Without an answer it is denied at 11:58 PM."));
    await tap(option(page, 1));
    await until(() => pc.typed.length === 1);
    pc.gone("question:q1");
    await see(page.locator(".answered", { hasText: "Yes · cat > notes.txt" }));
  } },

  "the quick replies stay while one writes, attaches and quotes, a finger high, and whoever was at the end of the chat is there still": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.put({ ...pc.entities.get("pc") as Pc, settings: { showQuickReplies: true } });
    pc.chats.set("pay", talk(...Array.from({ length: 30 }, (_, i) => ({ type: "text" as const, text: `Line ${i}. More words of it.` }))));
    await open();
    const reply = page.getByRole("button", { name: "continue", exact: true }), log = page.locator(".scroller"), stands = async (): Promise<void> => {
      ok((await reply.boundingBox())!.height >= 44);
      await until(async () => await leftBelow(log) < 4);
      equal(await page.getByRole("button", { name: "To the newest" }).count(), 0);
    };
    await see(page.getByText("Line 29."));
    await stands();
    await page.evaluate(`{ const all = document.createTreeWalker(document.querySelector(".scroller"), NodeFilter.SHOW_TEXT); while (all.nextNode() && !all.currentNode.data.includes("Line 29.")); getSelection().setBaseAndExtent(all.currentNode, 0, all.currentNode, 8); }`);
    await page.getByRole("button", { name: "Quote", exact: true }).tap();
    equal(await box(page).inputValue(), "> Line 29.\n\n");
    await Bun.sleep(300);
    await stands();
    await page.locator("input[type=file]").setInputFiles({ name: "shot.png", mimeType: "image/png", buffer: Buffer.from("12345") });
    await see(page.getByText("shot.png"));
    await stands();
    // a file that is dragged over the box shows there while somebody writes in it, too
    await box(page).focus();
    const form = page.locator(".composer form"), ring = (): Promise<string> => form.evaluate((form) => getComputedStyle(form).boxShadow), before = await ring();
    await form.evaluate((form) => { const event = new Event("dragover", { bubbles: true, cancelable: true }); Object.assign(event, { dataTransfer: { types: ["Files"], files: [] } }); form.dispatchEvent(event); });
    await until(async () => await ring() !== before);
    // it goes at once, and what is written waits
    await reply.tap();
    await until(() => pc.typed.length === 1);
    deepEqual([pc.typed, await box(page).inputValue()], [["pay gets continue"], "> Line 29.\n\n"]);
    // the list of commands lies over them, with its heading and the way to close it over the first row
    await box(page).fill("/");
    const list = page.getByRole("listbox", { name: "Commands" }), shut = page.getByRole("button", { name: "Close the list" });
    await see(list);
    const [first, close, field, menu] = await Promise.all([list.getByRole("option").first(), shut, form, list].map(async (one) => (await one.boundingBox())!)) as [DOMRect, DOMRect, DOMRect, DOMRect];
    ok(close.y + close.height <= first.y + 1 && field.y - menu.y - menu.height < 16 && field.y - menu.y - menu.height >= -1);
  } },

  "the app opens on a phone in the chat one was in last, and the list one goes to stays, with that chat lit": { async walk({ page, open }) {
    const list = page.locator(".list"), at = (): string => new URL(page.url()).pathname;
    // nobody has looked at anything on this device
    await open("/next/");
    await see(list);
    await Bun.sleep(300);
    equal(at(), "/next/");
    // the list that somebody has gone back to is there when it is loaded again
    await tap(page.locator(".agents").getByRole("link", { name: "결제 중복 막기" }));
    await until(() => at().startsWith("/next/pane/pay"));
    await page.goBack();
    await until(() => at() === "/next/");
    await page.reload();
    await see(list);
    await Bun.sleep(500);
    equal(at(), "/next/");
    await open("/next/pane/export");
    await see(box(page));
    await open("/next/");
    await until(() => at() === "/next/pane/export");
    await see(box(page));
    await page.locator("a.back").tap();
    await see(list.locator("[aria-current]").first());
    equal(at(), "/next/");
    await page.reload();
    await see(list);
    await Bun.sleep(500);
    equal(at(), "/next/");
  } },

  "what an agent asks in its own words stands under what it is about, and the line of its step does not say it again": { async walk({ page, pc, open }) {
    pc.another("pay", talk({ type: "user", text: "Ship it" }, { type: "tool", name: "AskUserQuestion", summary: "Which parts?", ok: null }));
    pc.gone("question:q1");
    asks(pc, "pay", inWords({ topic: "Scope", place: "1/2" }));
    await open();
    const [topic, asked] = await Promise.all([card(page).getByText("Scope", { exact: true }), card(page).getByRole("heading", { name: "Which parts?" })].map(async (one) => { await see(one); return (await one.boundingBox())!; }));
    ok(topic!.y + topic!.height <= asked!.y + 1);
    await until(async () => await page.locator(".work").textContent() === "Needs you ·Question");
    // down to one line, that is the question
    await card(page).getByRole("button", { name: "Whole question" }).tap();
    await gone(card(page).getByText("Scope", { exact: true }));
    ok(await card(page).getByRole("heading", { name: "Which parts?" }).isVisible());
    // where no card has it, as in what a helper did, the line does
    pc.gone("question:q1");
    await until(async () => (await page.locator(".work").textContent())!.includes("Which parts?"));
  } },

  "a pane without an agent is a terminal by any address, and stays one when somebody starts an agent in it": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const agent = (pc.entities.get("pane:pay") as Pane).agent!, terminal = page.locator("section.terminal"), at = (): string => new URL(page.url()).pathname;
    pc.change("pay", { agent: null, status: "unknown", folder: "/home/me/shop" });
    await open();
    await see(terminal);
    await until(() => at() === "/next/pane/pay/terminal");
    // the bar says its folder, and offers no chat that would lead back here
    await see(page.getByRole("heading", { name: "shop", exact: true }));
    equal(await page.getByRole("link", { name: "Chat", exact: true }).count(), 0);
    pc.change("pay", { agent, status: "idle" });
    await see(page.getByRole("link", { name: "Chat", exact: true }));
    ok(await terminal.isVisible());
    // an agent that ends under its chat leaves the terminal, and one that is back its chat
    await page.getByRole("link", { name: "Chat", exact: true }).tap();
    await see(box(page));
    pc.change("pay", { agent: null });
    await see(terminal);
    pc.change("pay", { agent });
    await see(box(page));
  } },

  "a plan is read on its card as it was written, and named in the row of the answer": { async walk({ page, pc, open }) {
    pc.put({ ...push(), text: "Would you like to proceed?", about: `# Faster **builds**\n\n1. Read \`src/shop/app.ts\`\n2. Take [the usual one](https://example.com/other) and https://example.com/told\n3. Delete [the old rows](~/shop/orders.csv)\n\n| Step | Time | Where | Needs | Then | Undone by |\n| --- | ---: | --- | --- | --- | --- |\n| Install | 12 s | packages/storefront | a-lock-file-that-is-there | drop_the_old_orders_table | restore_the_backup |\n\n\`\`\`sh\n${"echo one\n".repeat(40)}rm -rf ${"a-long-folder/".repeat(12)}\n\`\`\`\n`, plan: true });
    pc.onAnswer = () => {};
    await open();
    const card = page.locator(".card");
    await Promise.all([card.getByText("Ready to code?"), card.getByRole("heading", { name: "Faster builds" }), card.getByRole("cell", { name: "12 s" })].map(see));
    // the whole of what somebody says yes to can be read: folders, where a link leads, each line of code to its end and each table to its right side
    equal(await card.locator(".file .whole").first().evaluate((part) => part.getBoundingClientRect().width > 40), true);
    deepEqual(await card.locator("[data-to]").evaluateAll((links) => links.map((link) => getComputedStyle(link, "::after").content.replaceAll('" "', ""))), ['" (https://example.com/other)"', '" (~/shop/orders.csv)"']);
    equal(await card.locator("table").evaluate((table) => table.parentElement!.scrollWidth <= table.parentElement!.clientWidth), true);
    deepEqual(await card.locator("pre").evaluate((code) => [code.scrollWidth > code.clientWidth, code.textContent!.split("\n").length > 40]), [false, true]);
    await tap(option(page, 1));
    await until(() => pc.typed.length === 1);
    pc.gone("question:q1");
    await see(page.locator(".answered", { hasText: /Yes · Faster builds$/ }));
  } },

  "a late answer says that it was too late": { async walk({ page, pc, open }) {
    pc.next = (request) => { pc.gone("question:q1"); return { request, result: "gone", now: null }; };
    await open();
    await tap(option(page, 1));
    await see(page.getByText("Too late: the question was gone. Nothing was typed."));
    await page.getByRole("button", { name: "Dismiss" }).tap();
    await gone(page.locator(".answered"));
    deepEqual(pc.typed, []);
  } },

  "an answer without a connection waits, and goes out with it": { async walk({ page, pc, open }) {
    await open();
    await see(card(page));
    pc.off = true;
    pc.cut();
    await tap(option(page, 1));
    await see(card(page).getByText("No connection. Goes out as soon as there is one"));
    pc.off = false;
    await gone(card(page));
    deepEqual(pc.typed, ["pay answers q1: 1"]);
  } },

  "an answer that found no connection for 15 minutes is dropped and says so": { async walk({ page, pc, open }) {
    await page.clock.install();
    await open();
    await see(card(page));
    await page.clock.runFor(700);
    pc.off = true;
    pc.cut();
    await option(page, 1).tap();
    await see(card(page).getByText("No connection. Goes out"));
    await page.clock.fastForward("16:00");
    await see(card(page).getByText("this answer was dropped"));
    pc.off = false;
    await page.clock.fastForward("00:10");
    await Bun.sleep(300);
    deepEqual(pc.typed, []);
  } },

  "a message to a screen-only chat that waits 10 minutes is not sent by itself, and can be sent or taken back": { async walk({ page, pc, open }) {
    await page.clock.install();
    pc.gone("question:q1");
    pc.unread.add("pay");
    await open();
    await see(page.getByText("No record of this conversation was found."));
    pc.off = true;
    pc.cut();
    await write(page, "Wait for me");
    const first = page.locator(".mine", { hasText: "Wait for me" });
    await see(first.getByText("No connection. Goes out as soon as there is one. Stops trying after 10 minutes."));
    await page.clock.fastForward("11:00");
    await see(first.getByText("No connection for 10 minutes, so this message was not sent."));
    await see(first.getByRole("button", { name: "Send", exact: true }));
    await see(first.getByRole("button", { name: "Edit", exact: true }));
    // once the PC is back, and even after a reload, it is never sent by itself
    pc.off = false;
    await page.clock.fastForward("00:15");
    await Bun.sleep(300);
    deepEqual(pc.typed, []);
    await page.reload();
    await see(first.getByText("No connection for 10 minutes, so this message was not sent."));
    await page.clock.fastForward("00:10");
    await Bun.sleep(300);
    deepEqual(pc.typed, []);
    // take back puts the words into the box without sending
    await first.getByRole("button", { name: "Edit", exact: true }).tap();
    await gone(first);
    equal(await box(page).inputValue(), "Wait for me");
    deepEqual(pc.typed, []);
    // a second expired message can be sent once by a press
    await box(page).fill("");
    pc.off = true;
    pc.cut();
    await write(page, "Send me now");
    const second = page.locator(".mine", { hasText: "Send me now" });
    await see(second.getByText("No connection. Goes out as soon as there is one. Stops trying after 10 minutes."));
    await page.clock.fastForward("11:00");
    await see(second.getByText("No connection for 10 minutes, so this message was not sent."));
    pc.off = false;
    await page.clock.fastForward("00:15");
    await Bun.sleep(300);
    deepEqual(pc.typed, []);
    await second.getByRole("button", { name: "Send", exact: true }).tap();
    await until(() => pc.typed.length === 1);
    await Bun.sleep(300);
    deepEqual(pc.typed, ["pay gets Send me now"]);
    // when the first message expires, a younger one behind it does not go alone and says so
    pc.off = true;
    pc.cut();
    await write(page, "Copy the backup");
    const m1 = page.locator(".mine", { hasText: "Copy the backup" });
    await see(m1.getByText("No connection. Goes out as soon as there is one. Stops trying after 10 minutes."));
    await page.clock.fastForward("08:00");
    await write(page, "and then delete it");
    const m2 = page.locator(".mine", { hasText: "and then delete it" });
    await see(m2);
    await page.clock.fastForward("03:00");
    await see(m1.getByText("No connection for 10 minutes, so this message was not sent."));
    await see(m2.getByText("Not sent — the message before it did not finish."));
    await see(m2.getByRole("button", { name: "Send", exact: true }));
    pc.off = false;
    await page.clock.fastForward("00:15");
    await Bun.sleep(300);
    deepEqual(pc.typed, ["pay gets Send me now"]);
  } },

  "a message whose receipt was lost before reload after 10 minutes is told as unsure, with no Send button": { async walk({ page, pc, open }) {
    await page.clock.install();
    pc.gone("question:q1");
    pc.unread.add("pay");
    const fetch = pc.fetch.bind(pc);
    let dropReceipt = true;
    const held: (() => void)[] = [];
    pc.fetch = async (request, path, query, behind) => {
      const answer = await fetch(request, path, query, behind);
      if (dropReceipt && path.endsWith("/message")) {
        await new Promise<void>((done) => { held.push(done); request.signal.addEventListener("abort", () => done(), { once: true }); });
        return new Response("", { status: 504 });
      }
      return answer;
    };
    await open();
    await see(page.getByText("No record of this conversation was found."));
    await write(page, "Already typed");
    await until(() => pc.typed.length === 1);
    // the PC typed it, and the phone ends the page before any receipt arrives, then returns 11 minutes later
    dropReceipt = false;
    await page.clock.setSystemTime(await page.evaluate(() => Date.now()) + 11 * 60_000);
    await page.reload();
    for (const done of held.splice(0)) done();
    const row = page.locator(".mine", { hasText: "Already typed" });
    await see(row.getByText("No answer for 10 minutes. It may have arrived already. Look at the terminal."));
    equal(await row.getByRole("button", { name: "Send", exact: true }).count(), 0);
    await see(row.getByRole("button", { name: "Edit", exact: true }));
    await see(row.getByRole("button", { name: "Dismiss", exact: true }));
    await page.clock.fastForward("00:15");
    await Bun.sleep(300);
    // never typed a second time
    deepEqual(pc.typed, ["pay gets Already typed"]);
    // whereas one that surely failed offline persisted "waiting" and still offers Send after reload >10m
    pc.off = true;
    pc.cut();
    await write(page, "Surely offline");
    const offline = page.locator(".mine", { hasText: "Surely offline" });
    await see(offline.getByText("No connection. Goes out as soon as there is one. Stops trying after 10 minutes."));
    await page.clock.setSystemTime(await page.evaluate(() => Date.now()) + 11 * 60_000);
    pc.off = false;
    await page.reload();
    await see(offline.getByText("No connection for 10 minutes, so this message was not sent."));
    await see(offline.getByRole("button", { name: "Send", exact: true }));
    deepEqual(pc.typed, ["pay gets Already typed"]);
  } },

  "a message that surely did not arrive at first, and whose next try the page did not live to hear of, may have arrived": { async walk({ page, pc, open }) {
    await page.clock.install();
    pc.gone("question:q1");
    pc.unread.add("pay");
    const does = withMessages(pc), row = page.locator(".mine", { hasText: "Only once" });
    does("away");
    await open();
    await see(page.getByText("No record of this conversation was found."));
    await write(page, "Only once");
    await see(row.getByText("No connection. Goes out as soon as there is one. Stops trying after 10 minutes."));
    does("silent");
    await page.clock.fastForward("00:04");
    await until(() => pc.typed.length === 1);
    await page.clock.setSystemTime(await page.evaluate(() => Date.now()) + 11 * 60_000);
    await page.reload();
    does("usual");
    await see(row.getByText("No answer for 10 minutes. It may have arrived already. Look at the terminal."));
    equal(await row.getByRole("button", { name: "Send", exact: true }).count(), 0);
    deepEqual(pc.typed, ["pay gets Only once"]);
  } },

  "a message that went while the store of the device was late may have arrived, also for a page that was loaded again before the store had that": { async walk({ page, pc, open }) {
    await page.clock.install();
    pc.gone("question:q1");
    pc.unread.add("pay");
    const does = withMessages(pc), other = await page.context().newPage(), row = page.locator(".mine", { hasText: "Only once" });
    does("away");
    await open();
    await see(page.getByText("No record of this conversation was found."));
    await write(page, "Only once");
    await see(row.getByText("No connection."));
    await blocks(other);
    does("silent");
    await page.clock.fastForward("00:04");
    await until(() => pc.typed.length === 1);
    await page.clock.setSystemTime(await page.evaluate(() => Date.now()) + 11 * 60_000);
    await page.reload();
    await letsGo(other);
    does("usual");
    await see(row.getByText("No answer for 10 minutes. It may have arrived already. Look at the terminal."));
    equal(await row.getByRole("button", { name: "Send", exact: true }).count(), 0);
    deepEqual(pc.typed, ["pay gets Only once"]);
  } },

  "a message that runs out of time while the store of the device is late may have arrived until that says whether another tab had it go": { async walk({ page, pc, open }) {
    await page.clock.install();
    pc.gone("question:q1");
    pc.unread.add("pay");
    withMessages(pc)("away");
    await open();
    await see(page.getByText("No record of this conversation was found."));
    const second = await page.context().newPage(), other = await page.context().newPage(), row = (on: Page, words: string): Locator => on.locator(".mine", { hasText: words });
    // nobody knows what became of what this one sends
    await second.addInitScript(`{ const { fetch } = window; window.fetch = (url, init) => String(url).endsWith("/message") ? Promise.reject(new TypeError("Lost on its way")) : fetch(url, init); }`);
    await second.goto(page.url());
    await see(second.getByText("No record of this conversation was found."));
    await write(page, "From both");
    await see(row(second, "From both").getByText("It may have arrived already."));
    await second.close();
    await see(row(page, "From both").getByText("No connection."));
    await blocks(other);
    await page.clock.fastForward("11:00");
    await see(row(page, "From both").getByText("No answer for 10 minutes. It may have arrived already."));
    await letsGo(other);
    await written(page);
    await Bun.sleep(300);
    equal(await row(page, "From both").getByRole("button", { name: "Send", exact: true }).count(), 0);
    // of one that no tab had go it is told once that is known
    await write(page, "From nobody");
    await see(row(page, "From nobody").getByText("No connection."));
    await blocks(other);
    await page.clock.fastForward("11:00");
    await see(row(page, "From nobody").getByText("It may have arrived already."));
    equal(await row(page, "From nobody").getByRole("button", { name: "Send", exact: true }).count(), 0);
    await letsGo(other);
    await see(row(page, "From nobody").getByText("so this message was not sent."));
    await see(row(page, "From nobody").getByRole("button", { name: "Send", exact: true }));
  } },

  "words that went while the store of the device was late may have arrived, though another tab had them run out of time before": { async walk({ page, pc, open }) {
    await page.clock.install();
    pc.gone("question:q1");
    pc.unread.add("pay");
    const does = withMessages(pc), other = await page.context().newPage(), row = page.locator(".mine", { hasText: "Only once" });
    does("away");
    await open();
    await see(page.getByText("No record of this conversation was found."));
    await write(page, "Only once");
    await see(row.getByText("No connection."));
    await other.goto(new URL("/v1/load", page.url()).href);
    // which this tab has not heard of yet
    await changes(other, "Only once", { state: "expired", settled: Date.now() });
    await blocks(other);
    does("silent");
    await page.clock.fastForward("00:04");
    await until(() => pc.typed.length === 1);
    await letsGo(other);
    await see(row.getByText("No answer for 10 minutes. It may have arrived already."));
    await page.reload();
    await see(row.getByText("No answer for 10 minutes. It may have arrived already."));
    equal(await row.getByRole("button", { name: "Send", exact: true }).count(), 0);
  } },

  "a message that was taken back in one tab stays so, though another one hears after that that it arrived": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.unread.add("pay");
    pc.change("pay", { status: "working" });
    await open();
    await see(box(page));
    const second = await page.context().newPage(), other = await page.context().newPage(), mine = (on: Page): Locator => on.locator(".mine", { hasText: "take me back" }), { promise, resolve } = Promise.withResolvers<void>();
    const fetch = pc.fetch.bind(pc);
    pc.fetch = async (request, path, query, behind) => { const answer = await fetch(request, path, query, behind); if (path.endsWith("/message")) await promise; return answer; };
    await second.addInitScript(`{ const { fetch } = window; window.fetch = (url, init) => String(url).endsWith("/message") ? Promise.resolve(new Response("", { status: 503 })) : fetch(url, init); }`);
    await second.goto(page.url());
    await see(box(second));
    await write(page, "take me back");
    await until(() => pc.typed.length === 1);
    await see(mine(second).getByRole("button", { name: "Cancel" }));
    await blocks(other);
    await mine(second).getByRole("button", { name: "Cancel" }).tap();
    await until(async () => await box(second).inputValue() === "take me back");
    resolve();
    await gone(mine(page).getByText("Sending…"));
    await Bun.sleep(300);
    await letsGo(other);
    await gone(mine(page));
    equal((await keptSent(page)).length, 0);
    await page.reload();
    await see(box(page));
    await Bun.sleep(300);
    equal(await mine(page).count(), 0);
  } },

  "a page that ends in the moment in which a message ran out of time leaves none that goes without it": { async walk({ page, pc, open }) {
    await page.clock.install();
    pc.gone("question:q1");
    pc.unread.add("pay");
    // nothing is written down any more once the first one that ran out of time is
    await page.addInitScript(`{
      let ended = false;
      const { put } = IDBObjectStore.prototype;
      IDBObjectStore.prototype.put = function (value, key) {
        if (ended) return this.count();
        if (value?.state === "expired") this.transaction.addEventListener("complete", () => { ended = true; });
        return put.call(this, value, key);
      };
    }`);
    await open();
    await see(page.getByText("No record of this conversation was found."));
    pc.off = true;
    pc.cut();
    await write(page, "Copy the backup");
    await see(page.locator(".mine", { hasText: "Copy the backup" }).getByText("No connection."));
    await page.clock.fastForward("08:00");
    await write(page, "and then delete it");
    await holds(page, "sent:", "and then delete it");
    await page.clock.fastForward("03:00");
    await see(page.locator(".mine", { hasText: "Copy the backup" }).getByText("so this message was not sent."));
    const at = page.url(), next = await page.context().newPage();
    await page.goto("about:blank");
    pc.off = false;
    await next.goto(at);
    await see(next.locator(".mine", { hasText: "and then delete it" }).getByText("Not sent — the message before it did not finish."));
    await Bun.sleep(500);
    deepEqual(pc.typed, []);
  } },

  "a message to a PC that left the list waits 10 minutes, is never sent by itself, and is kept for recovery": { async walk({ page, pc, pcs, open }) {
    await page.clock.install();
    const mini = pcs.get("mini")!;
    await open("/next/pc/mini/pane/flag");
    await see(box(page));
    mini.off = true;
    mini.cut();
    await write(page, "Save this note");
    await see(page.locator(".mine", { hasText: "Save this note" }).getByText("No connection."));
    // remove mini from the list of PCs and move back to a pane on the own PC
    const own = pc.entities.get("pc") as Pc;
    pc.put({ ...own, others: (own.others ?? []).filter(({ id }) => id !== "mini") });
    await open("/next/pane/pay");
    await see(card(page));
    await page.clock.fastForward("11:00");
    // even if mini answers again, the message is never sent by itself
    mini.off = false;
    await page.clock.fastForward("00:15");
    await Bun.sleep(300);
    deepEqual(mini.typed, []);
    // kept where unsent texts are recovered, and told in /next
    await see(page.getByRole("status").filter({ hasText: "Recover unsent text" }));
    const kept = await page.evaluate("Object.entries(localStorage).filter(([k]) => k.startsWith('ovis:unsent:')).map(([, v]) => JSON.parse(v))") as { machine_id: string; pane_id: string; text: string; copy?: true }[];
    deepEqual(kept.map(({ machine_id, pane_id, text, copy }) => ({ machine_id, pane_id, text, copy })), [{ machine_id: "mini", pane_id: "flag", text: "Save this note", copy: true }]);
  } },

  "the notice for a PC that left the list survives a reload until dismissed, and tells unsure messages and file names apart": { async walk({ page, pc, pcs, open }) {
    await page.clock.install();
    const mini = pcs.get("mini")!;
    const miniFetch = mini.fetch.bind(mini);
    let failReceipt = true;
    mini.fetch = async (request, path, query, behind) => {
      const answer = await miniFetch(request, path, query, behind);
      if (failReceipt && path.endsWith("/message")) return new Response("", { status: 504 });
      return answer;
    };
    await open("/next/pc/mini/pane/flag");
    await see(box(page));
    await page.locator("input[type=file]").setInputFiles({ name: "notes.pdf", mimeType: "application/pdf", buffer: Buffer.alloc(16) });
    await write(page, "Check this");
    await until(() => mini.typed.length === 1);
    await see(page.locator(".mine", { hasText: "Check this" }).getByText("It may have arrived already."));
    // remove mini from the list while offline, go to the list screen, and expire the message there before reloading
    mini.off = true;
    mini.cut();
    failReceipt = false;
    await page.getByRole("link", { name: /^Back/ }).tap();
    await see(page.locator(".agents"));
    const own = pc.entities.get("pc") as Pc;
    pc.put({ ...own, others: (own.others ?? []).filter(({ id }) => id !== "mini") });
    await page.clock.fastForward("11:00");
    await until(() => page.evaluate(() => Object.entries(localStorage).some(([k, v]) => k.startsWith("ovis:unsent:") && (JSON.parse(v as string) as { unsure?: true }).unsure === true)));
    // close/reload after expiring on the list screen, then open a pane: the notice must still be shown
    await open("/next/pane/pay");
    const notice = page.getByRole("status").filter({ hasText: "Recover unsent text" });
    await see(notice);
    ok((await notice.textContent())!.includes("may already have arrived"), `expected unsure notice, got: ${await notice.textContent()}`);
    ok(!(await notice.textContent())!.includes("was not sent"), `must not say 'was not sent', got: ${await notice.textContent()}`);
    ok((await notice.textContent())!.includes("only by name"), `expected file-name note, got: ${await notice.textContent()}`);
    // dismissing clears the persisted notice across reloads
    await notice.getByRole("button", { name: "Dismiss", exact: true }).tap();
    await gone(notice);
    await page.reload();
    await see(card(page));
    equal(await notice.count(), 0);
  } },

  "a message to a PC that left the list which ran out of time in another tab is kept, and what that tab says of others stays": { async walk({ page, pc, open }) {
    const own = pc.entities.get("pc") as Pc;
    await open("/next/pc/mini/pane/flag");
    await see(box(page));
    pc.put({ ...own, others: (own.others ?? []).filter(({ id }) => id !== "mini") });
    await gone(box(page));
    await expires(page, "one", "From another tab");
    await until(() => page.evaluate<boolean>("Object.entries(localStorage).some(([key, one]) => key.startsWith('ovis:unsent:') && JSON.parse(one).text === 'From another tab')"));
    await see(page.getByRole("status").getByText("was not sent"));
    // it has kept the next one already, and says that another may have arrived, which this tab has not heard of yet
    await page.evaluate(`localStorage["ovis:unsent:two"] = JSON.stringify({ machine_id: "mini", pane_id: "flag", at: Date.now(), kind: "pending", text: "The next one", message_id: "two", copy: true }); localStorage["ovis:next-gone-pc"] = "u"`);
    await expires(page, "two", "The next one");
    await until(() => page.evaluate<boolean>("localStorage['ovis:next-gone-pc'] === 'su'"));
    await see(page.getByRole("status").getByText("one may already have arrived"));
  } },

  "a message to a PC that left the list which another tab knows to have arrived stays so, while this one keeps its words": { async walk({ page, pc, open }) {
    const own = pc.entities.get("pc") as Pc;
    await open("/next/pc/mini/pane/flag");
    await see(box(page));
    pc.put({ ...own, others: (own.others ?? []).filter(({ id }) => id !== "mini") });
    await gone(box(page));
    const other = await page.context().newPage();
    await other.goto(new URL("/v1/load", page.url()).href);
    // whoever keeps words for recovery waits for another tab that does
    await other.evaluate(`new Promise((has) => { void navigator.locks.request("ovis-earlier", () => new Promise((done) => { window.ends = done; has(); })); })`);
    await expires(page, "one", "Both know of it");
    await until(() => other.evaluate<boolean>("navigator.locks.query().then(({ pending }) => pending.some(({ name }) => name === 'ovis-earlier'))"));
    await changes(other, "Both know of it", { state: "delivered", settled: Date.now() });
    await other.evaluate("window.ends()");
    await until(() => page.evaluate<boolean>("Object.keys(localStorage).some((key) => key.startsWith('ovis:unsent:'))"));
    await Bun.sleep(300);
    deepEqual((await keptSent(page)).map(({ state, left }) => ({ state, left })), [{ state: "delivered", left: undefined }]);
  } },

  "every tab says of a message to a PC that left the list that it was not sent, and none that terminals were restarted": { async walk({ page, pc, pcs, open }) {
    await page.clock.install();
    const mini = pcs.get("mini")!, own = pc.entities.get("pc") as Pc;
    await open("/next/pc/mini/pane/flag");
    await see(box(page));
    const other = await page.context().newPage();
    await other.goto(page.url());
    await see(box(other));
    mini.off = true;
    mini.cut();
    await write(page, "Save this note");
    await see(page.locator(".mine", { hasText: "Save this note" }).getByText("No connection."));
    pc.put({ ...own, others: (own.others ?? []).filter(({ id }) => id !== "mini") });
    await page.clock.fastForward("11:00");
    for (const tab of [page, other]) {
      await see(tab.getByRole("status").filter({ hasText: "Recover unsent text" }));
      await Bun.sleep(300);
      ok((await tab.getByRole("status").filter({ hasText: "Recover unsent text" }).textContent())!.startsWith("A message to a PC that is no longer in the list"));
    }
  } },

  "a message older than 10 minutes to a directly reached PC goes out while the page's own PC is off": { async walk({ page, pc, pcs, open }) {
    await page.clock.install();
    const mini = pcs.get("mini")!;
    await page.addInitScript(`{
      const now = [{ address: "/pc/own", id: null, name: "Desk" }, { address: "/pc/mini", id: "phone-mini", name: "Server" }];
      globalThis.ovisWay = {
        home: "/next/app/#", served: false, page: null, openSocket: () => { throw new Error("none here"); },
        fetch: (url, init) => fetch(url.replace(/^\\/pc\\/own/, ""), init),
        openAlone: () => {}, today: () => "/today", pcs: { list: () => now, follow: () => {} },
      };
    }`);
    await open("/next/app/#/pc/mini/pane/flag");
    await see(box(page));
    // both the own laptop and the server go offline, then only the server comes back after 11 minutes
    pc.off = true;
    pc.cut();
    mini.off = true;
    mini.cut();
    await write(page, "Keep going");
    await see(page.locator(".mine", { hasText: "Keep going" }).getByText("No connection. Goes out as soon as there is one."));
    await page.clock.fastForward("11:00");
    mini.off = false;
    await page.clock.fastForward("00:15");
    await until(() => mini.typed.length === 1);
    deepEqual(mini.typed, ["flag gets Keep going"]);
  } },

  "a long question folds, and keeps what was ticked": { async walk({ page, pc, open }) {
    pc.put({ ...push(), many: true, about: Array.from({ length: 80 }, (_, i) => `rm -rf build/part-${i}`).join("\n") });
    await open();
    await tap(option(page, 1));
    const fold = card(page).getByRole("button", { name: "Whole question" });
    await fold.click();
    await gone(option(page, 1));
    ok((await card(page).boundingBox())!.height < 90);
    await fold.click();
    // it comes back under the finger, so it takes no tap at first
    const { x, y } = (await option(page, 1).boundingBox())!;
    await page.touchscreen.tap(x + 20, y + 20);
    equal(await option(page, 1).getAttribute("aria-pressed"), "true");
    deepEqual(pc.typed, []);
  } },

  "what is asked about scrolls on its card, and all of its answers stay in sight": { size: { width: 360, height: 660 }, async walk({ page, pc, open }) {
    const four = ["Yes", "Yes, and don't ask again for touch probe-7 * and npm test * commands in /home/mina/work/shop/packages/checkout", "Yes, and switch to auto mode · auto mode handles these prompts for you", "No"].map((label, i) => ({ id: String(i + 1), label, detail: null }));
    /** All of it is seen, on the screen and in what scrolls around it. */
    const seen = (what: Locator): Promise<boolean> => what.evaluate((element) => {
      const { top, bottom } = element.getBoundingClientRect();
      for (let at = element.parentElement; at; at = at.parentElement) { const { top: from, bottom: to } = at.getBoundingClientRect(); if (getComputedStyle(at).overflowY !== "visible" && (top < from - 1 || bottom > to + 1)) return false; }
      return top >= 0 && bottom <= innerHeight;
    });
    /** What goes on below the edge of a frame fades there. */
    const fades = (what: Locator): Promise<boolean> => what.evaluate((element) => getComputedStyle(element.closest(".goes-on")!).maskImage !== "none");
    const answers = async (): Promise<void> => { for (let n = 1; n <= 4; n++) { await rest(option(page, n)); ok(await seen(option(page, n)), `answer ${n}`); } equal(await fades(option(page, 1)), false); };
    pc.put({ ...push(), text: "Do you want to proceed?", about: "Bash command\nRun the tests\n\ntouch probe-7 && npm test --silent", command: "touch probe-7 && npm test --silent", options: four });
    await open();
    await answers();
    ok(await seen(card(page).getByText("Run the tests")), "all of a short one");
    // a long one goes on in its frame, and what the program warns of stands outside of that
    const command = Array.from({ length: 80 }, (_, i) => `rm -rf build/part-${i}`).join("\n");
    pc.gone("question:q1");
    pc.put({ ...push("q2"), text: "Do you want to proceed?", about: `Bash command\nRemove what was built\n\n${command}\n\nThis removes files.`, command, options: four });
    await see(card(page).getByText("This removes files."));
    await answers();
    ok(await seen(card(page).getByText("This removes files.")), "the warning");
    const words = card(page).locator(".goes-on:has(pre)");
    const { height, more } = await words.evaluate(({ clientHeight, scrollHeight }) => ({ height: clientHeight, more: scrollHeight - clientHeight }));
    ok(height >= 50 && more > 1_000, `${height} px of the command, and ${more} below`);
    await words.evaluate((element) => element.scrollTo(0, element.scrollHeight));
    ok(await seen(card(page).getByText("Remove what was built")), "to the last word of it");
    await answers();
    // nor does a warning of many lines push an answer away
    pc.gone("question:q2");
    pc.put({ ...push("q4"), text: "Do you want to proceed?", about: `Bash command\nRemove what was built\n\n${command}\n\n${"The hook of the shop says why it asks. ".repeat(12)}`, command, options: four.filter(({ id }) => id !== "2") });
    await see(card(page).getByText("The hook of the shop"));
    for (let n = 1; n <= 3; n++) { await rest(option(page, n)); ok(await seen(option(page, n)), `answer ${n} beside a long warning`); }
    // the agent's own words from their beginning, however long, and one's own beside the answers
    pc.gone("question:q4");
    pc.put({ ...push("q3"), text: Array.from({ length: 14 }, (_, i) => `Sentence ${i + 1} tells why the shop needs an answer now.`).join("\n\n"), about: null, prose: true, write: true, options: Array.from({ length: 12 }, (_, i) => ({ id: String(i + 1), label: `Way ${i + 1}`, detail: "What it means for the shop." })) });
    const first = card(page).getByText("Sentence 1 tells"), own = card(page).getByRole("textbox");
    await see(first);
    await rest(option(page, 1));
    deepEqual([await seen(first), await seen(option(page, 1)), await seen(option(page, 12)), await seen(own)], [true, true, false, true]);
    await own.fill("none of them");
    const send = card(page).getByRole("button", { name: "Send answer" });
    await see(send);
    deepEqual([await seen(own), await seen(send)], [true, true]);
    await option(page, 12).evaluate((element) => element.scrollIntoView());
    ok(await seen(option(page, 12)));
    await option(page, 12).tap();
    await gone(card(page));
    deepEqual(pc.typed, ["pay answers q3: 12"]);
  } },

  "several answers and one's own words": { async walk({ page, pc, open }) {
    const choice: Question = { ...push(), text: "Which checks?", about: null, many: true, write: true, options: ["Lint (Recommended)", "Types", "Unit"].map((label, i) => ({ id: String(i + 1), label, detail: null })) };
    pc.put(choice);
    pc.onAnswer = () => { pc.gone("question:q1"); if (pc.typed.length === 1) pc.put({ ...choice, id: "q2", many: false }); };
    await open();
    await see(card(page).getByText("Recommended", { exact: true }));
    await tap(option(page, 3));
    await option(page, 1).tap();
    await page.getByRole("button", { name: "Send answer (2)" }).tap();
    await until(() => pc.typed.length === 1);
    await Bun.sleep(1_000);
    await card(page).getByRole("textbox").fill("none of them");
    await page.getByRole("button", { name: "Send answer" }).tap();
    await until(() => pc.typed.length === 2);
    deepEqual(pc.typed, ["pay answers q1: 3 1", "pay answers q2: none of them"]);
  } },

  "with a keyboard Enter sends one's own words from the card too, and Shift with it makes a line": { device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.put({ ...push(), write: true });
    await open();
    const own = card(page).getByRole("textbox");
    await see(own);
    await Bun.sleep(1_000);
    // an empty one hands nothing in
    await own.press("Enter");
    await own.pressSequentially("Put it");
    await own.press("Shift+Enter");
    await own.pressSequentially("in a file");
    await ready(card(page).getByRole("button", { name: "Send answer" }));
    await own.press("Enter");
    await gone(card(page));
    deepEqual(pc.typed, ["pay answers q1: Put it\nin a file"]);
  } },

  "an answer can also be typed, by its number": { async walk({ page, pc, open }) {
    pc.put(inWords());
    await open();
    await see(card(page));
    await ready(option(page, 1));
    // words where the question takes none are not sent to anybody
    await write(page, "go on");
    await see(page.getByText("Choose one of the options above: type 1–3."));
    deepEqual(pc.typed, []);
    // half an answer is still one after looking elsewhere
    await box(page).fill("2");
    await Bun.sleep(300);
    await page.reload();
    await see(card(page));
    await ready(option(page, 1));
    await page.getByRole("button", { name: "Send", exact: true }).tap();
    await gone(card(page));
    deepEqual(pc.typed, ["pay answers q1: 2"]);
    // the card shows what is on its way, wherever it was given
    pc.put(inWords({ id: "q2", many: true }));
    pc.delayMs = 1_000;
    await see(card(page));
    await ready(option(page, 1));
    await write(page, "1 2");
    await see(card(page).locator(".option[aria-pressed=true]").nth(1));
  } },

  "nothing typed in the box allows an agent anything": { async walk({ page, pc, open }) {
    await open();
    await ready(option(page, 1));
    for (const words of ["1", "go on"]) {
      await write(page, words);
      await see(page.getByText("Not sent: nothing typed here allows anything. Answer on the card above."));
      equal(await box(page).inputValue(), words);
      await box(page).fill("");
      await gone(page.getByText("Not sent: nothing typed here allows anything."));
    }
    // nor where it takes other words than yes and no
    pc.gone("question:q1");
    pc.put({ ...push("q2"), write: true });
    await see(card(page).getByRole("textbox"));
    await ready(option(page, 1));
    await write(page, "1");
    await see(page.getByText("Not sent: nothing typed here allows anything."));
    deepEqual(pc.typed, []);
    await write(page, "only on a branch");
    await gone(card(page));
    deepEqual(pc.typed, ["pay answers q2: only on a branch"]);
  } },

  "a question that an agent asks in its own words is shown as those are": { async walk({ page, pc, open }) {
    pc.put(inWords({ text: "Which **database** should it use?\n\n- It must run on *one* machine\n- It must keep `backups`", options: [{ id: "1", label: "Postgres (Recommended)", detail: "The one the **rest** runs." }, { id: "2", label: "`SQLite`", detail: null }] }));
    await open();
    await see(card(page).locator("strong", { hasText: "database" }));
    deepEqual(await card(page).locator("li").allInnerTexts(), ["It must run on one machine", "It must keep backups"]);
    await see(option(page, 1).locator("strong", { hasText: "rest" }));
    await see(option(page, 2).locator("code", { hasText: "SQLite" }));
    doesNotMatch(await card(page).innerText(), /[*`]/);
    // folded it is its first line
    await card(page).getByRole("button", { name: "Whole question" }).tap();
    ok((await card(page).boundingBox())!.height < 90);
    // a command is what it is, to the letter
    pc.gone("question:q1");
    pc.put({ ...push("q2"), about: "rm -rf **/*.log `pwd`" });
    await see(card(page).getByText("rm -rf **/*.log `pwd`"));
  } },

  "what was begun on a card is there after a look elsewhere, and goes into the box once the question is gone": { size: { width: 1280, height: 800 }, async walk({ page, pc, open }) {
    pc.put(inWords({ write: true, many: true }));
    await open();
    const own = card(page).getByRole("textbox");
    await tap(option(page, 2));
    await own.fill("and the invoices");
    await beside(page);
    equal(await own.inputValue(), "and the invoices");
    equal(await option(page, 2).getAttribute("aria-pressed"), "true");
    await written(page);
    await page.reload();
    await see(card(page));
    equal(await own.inputValue(), "and the invoices");
    equal(await box(page).inputValue(), "");
    // it is not gone while it is only not drawn
    pc.gone("question:q1");
    pc.put(inWords({ write: true, many: true }));
    await Bun.sleep(1_300);
    equal(await own.inputValue(), "and the invoices");
    // another one: what was written for the last is no answer to it
    pc.gone("question:q1");
    pc.put(inWords({ id: "q2", write: true }));
    await until(async () => await box(page).inputValue() === "and the invoices");
    equal(await own.inputValue(), "");
    await ready(option(page, 1));
    await page.getByRole("button", { name: "Send", exact: true }).tap();
    await see(page.getByText("Not sent: a question waits for an answer."));
    deepEqual(pc.typed, []);
    // what was sent is not there twice
    await box(page).fill("");
    await own.fill("the small one");
    await tap(card(page).getByRole("button", { name: "Send answer" }));
    await gone(card(page));
    await Bun.sleep(1_500);
    equal(await box(page).inputValue(), "");
    deepEqual(pc.typed, ["pay answers q2: the small one"]);
  } },

  "of several questions the card says which one it is, and one button sends all their answers": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.put(inWords({ place: "1/2" }));
    pc.onAnswer = ({ id }) => {
      pc.gone(`question:${id}`);
      if (id === "q1") pc.put(inWords({ id: "q2", place: "2/2", back: "left" }));
      if (id === "q2") pc.put({ ...push(), id: "q3", text: "Submit these answers?", about: "Parts:  Cart\nFirst:  Search", sends: true, back: "left", options: [{ id: "1", label: "Submit answers", detail: null }] });
    };
    await open();
    for (const place of ["1/2", "2/2"]) {
      await see(card(page).getByText(place, { exact: true }));
      await tap(option(page, 1));
      await gone(card(page).getByText(place, { exact: true }));
    }
    await see(card(page).getByText("Send these answers?"));
    await see(card(page).getByText("First: Search"));
    equal(await card(page).locator(".option").count(), 0);
    await tap(card(page).getByRole("button", { name: "Send answer" }));
    await until(() => pc.typed.at(-1) === "pay answers q3: 1");
    await gone(card(page));
    await see(page.locator(".answered", { hasText: /^Send answer$/ }));
  } },

  "one goes back to the question before, which shows what it was answered with": { size: { width: 1280, height: 800 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.put(inWords({ id: "q2", write: true, back: "left" }));
    let over: Answer["over"];
    pc.onAnswer = (question, answer) => {
      over = answer.over;
      pc.gone(`question:${question.id}`);
      if (answer.back) pc.put(inWords({ write: true, given: { options: ["2"], text: null } }));
    };
    await open();
    const own = card(page).getByRole("textbox"), back = card(page).getByRole("button", { name: "Back" });
    await own.fill("half a thought");
    await tap(back);
    await until(async () => await option(page, 2).getAttribute("aria-pressed") === "true");
    deepEqual(pc.typed, ["pay answers q2: back"]);
    equal(await back.count(), 0);
    // that was for the other one
    equal(await own.inputValue(), "");
    await until(async () => await box(page).inputValue() === "half a thought");
    await tap(option(page, 3));
    await gone(card(page));
    await gone(page.getByText("Sending…"));
    // an Ovis that has begun anew meanwhile no longer knows that it was answered, and calls it as it did then
    pc.put(inWords({ write: true, given: { options: ["3"], text: null } }));
    await ready(option(page, 1));
    equal(await option(page, 3).getAttribute("aria-pressed"), "true");
    // the message box answers it too, once it is empty
    for (const words of ["", "1"]) await box(page).fill(words);
    await page.getByRole("button", { name: "Send", exact: true }).tap();
    await gone(card(page));
    // own words are there to be changed, also where the way back leads nowhere
    pc.put(inWords({ id: "q3", write: true, back: "left", given: { options: [], text: "the small one" } }));
    await see(card(page));
    await page.context().setOffline(true);
    await tap(back);
    await see(card(page).getByText("No connection", { exact: true }));
    await page.context().setOffline(false);
    pc.next = (request) => ({ request, result: "unclear" });
    await tap(back);
    await see(card(page).getByText("The question before did not come. Look at the terminal."));
    equal(await own.inputValue(), "the small one");
    // who took them out does not find them there again
    await own.fill("");
    await beside(page);
    equal(await own.inputValue(), "");
    await own.fill("the large one");
    await tap(card(page).getByRole("button", { name: "Send answer" }));
    await gone(card(page));
    deepEqual(pc.typed, ["pay answers q2: back", "pay answers q1: 3", "pay answers q1: 1", "pay answers q3: the large one"]);
    deepEqual(over, { options: [], text: "the small one" });
  } },

  "what comes from a card into the box takes no syllable that is being composed there, nor is taken by it": { on: "chromium", async walk({ page, pc, open }) {
    pc.put(inWords({ write: true }));
    await open();
    await card(page).getByRole("textbox").fill("and the invoices");
    pc.gone("question:q1");
    await gone(card(page));
    await box(page).focus();
    const keys = await page.context().newCDPSession(page);
    await keys.send("Input.imeSetComposition", { text: "하", selectionStart: 1, selectionEnd: 1 });
    await until(async () => await box(page).inputValue() === "하\nand the invoices");
    await box(page).press("End");
    await page.keyboard.type("!");
    equal((await box(page).inputValue()).replace("!", ""), "하\nand the invoices");
  } },

  "words for a dialog that nobody can read, which may be a password, are there after a look elsewhere and on no disk": { size: { width: 1280, height: 800 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open();
    pc.put({ ...push("q3"), text: "", about: null, options: [], screen: { id: "s1", text: "Password:" } });
    const line = card(page).getByRole("textbox");
    await see(line);
    await line.fill("hunter2");
    await beside(page);
    equal(await line.inputValue(), "hunter2");
    await written(page);
    await page.reload();
    await see(line);
    equal(await line.inputValue(), "");
  } },

  "an answer that came too late goes as a message, with its question, or is copied": { async walk({ page, pc, open }) {
    await page.addInitScript("Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text) => { globalThis.taken = text; } } })");
    pc.put(inWords({ text: "Which parts?\n\n- first", write: true, many: true }));
    pc.next = (request) => { pc.gone("question:q1"); return { request, result: "gone", now: null }; };
    await open();
    await tap(option(page, 1));
    await card(page).getByRole("textbox").fill("and the invoices");
    await card(page).getByRole("button", { name: "Send answer" }).tap();
    const late = page.locator(".answered");
    await see(late.getByText("Too late: the question was gone. Nothing was typed."));
    await late.getByRole("button", { name: "Copy" }).tap();
    await until(async () => await page.evaluate("globalThis.taken") === "Cart, and the invoices");
    await late.getByRole("button", { name: "Send as a message" }).tap();
    await until(() => pc.typed.length === 1);
    deepEqual(pc.typed, ["pay gets > Which parts?\n> \n> - first\n\nCart, and the invoices"]);
    await gone(late);
    await Bun.sleep(1_500);
    equal(await box(page).inputValue(), "");
    // a yes that was meant for something else is none to what the agent does now
    pc.next = (request) => { pc.gone("question:q2"); return { request, result: "gone", now: null }; };
    pc.put(push("q2"));
    await tap(option(page, 1));
    await see(late.getByRole("button", { name: "Dismiss" }));
    equal(await late.getByRole("button").count(), 1);
    await late.getByRole("button", { name: "Dismiss" }).tap();
    // what may have been typed all the same is not sent once more
    pc.next = (request) => { pc.gone("question:q3"); return { request, result: "unclear" }; };
    pc.put(inWords({ id: "q3" }));
    await tap(option(page, 1));
    await see(late.getByRole("button", { name: "Copy" }));
    equal(await late.getByRole("button", { name: "Send as a message" }).count(), 0);
  } },

  "a message begun before the question is no answer to it, nor an answer a message once the question is gone": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open();
    await box(page).fill("1");
    await page.locator("input[type=file]").setInputFiles({ name: "a.txt", mimeType: "text/plain", buffer: Buffer.from("a") });
    await gone(page.locator(".composer li .animate-spin"));
    pc.put(inWords({ write: true }));
    await see(card(page));
    await ready(option(page, 1));
    await page.getByRole("button", { name: "Send", exact: true }).tap();
    await see(page.getByText("Not sent: a question waits for an answer."));
    equal(await box(page).inputValue(), "1");
    deepEqual(pc.typed, []);
    // an emptied box begins anew, under the question; the file in it goes with no answer
    await box(page).fill("");
    await write(page, "2");
    await gone(card(page));
    deepEqual(pc.typed, ["pay answers q1: 2"]);
    pc.put(inWords({ id: "q2", write: true }));
    await see(card(page));
    await box(page).fill("the second one");
    pc.gone("question:q2");
    await gone(card(page));
    await Bun.sleep(1_000);
    // the second tap of two comes before anybody could read what the first came to
    await page.getByRole("button", { name: "Send", exact: true }).evaluate((send: HTMLElement) => { send.click(); send.click(); });
    await see(page.getByText("Too late: the question was gone."));
    await Bun.sleep(1_000);
    equal(pc.typed.length, 1);
    await page.getByRole("button", { name: "Send", exact: true }).tap();
    await until(() => pc.typed.length === 2);
    deepEqual(pc.typed[1], "pay gets the second one /shop/.ovis/a.txt");
  } },

  "a device that may only watch is told so once, and has nothing to press that would fail": { async walk({ page, pc, open }) {
    pc.watch = true;
    await open();
    await see(card(page).getByText("git push origin feat/idempotency"));
    await see(page.getByText("This device can only watch."));
    equal(await page.getByText("This device can only watch.").count(), 1);
    equal(await option(page, 1).isEnabled(), false);
    equal(await box(page).count(), 0);
    // a note on top has no yes and no either, and what ended is read here alone
    pc.put({ kind: "question", id: "q9", pane: "retry", asked: Date.now(), text: "Do you want to proceed?", about: "rm -rf build", options: [{ id: "1", label: "Yes", detail: null }, { id: "2", label: "No", detail: null }], many: false, write: false });
    pc.change("retry", { status: "blocked" });
    await see(page.locator(".note").getByRole("link", { name: "View", exact: true }));
    equal(await page.locator(".note").getByRole("button", { name: "Yes", exact: true }).count(), 0);
    pc.queue("export", ["Then push it"], true);
    await open("/next/pane/export");
    await see(page.getByText("This device can only watch."));
    // it sees what the agent has not read yet
    await see(page.getByText("has not read this yet"));
    equal(await page.getByRole("button", { name: "Read now", exact: true }).count(), 0);
    // nor does new work begin on any PC
    await page.getByRole("button", { name: "More" }).tap();
    await see(page.getByText("Copy link"));
    deepEqual([await page.getByText("New tab here").count(), await page.getByText("Close workspace").count()], [0, 0]);
    await open("/next/new");
    await see(page.getByText("This device can only watch."));
    equal(await page.getByRole("button", { name: "Start" }).count(), 0);
    await open("/next/pane/export");
    await see(page.getByText("This device can only watch."));
    await Bun.sleep(500);
    equal(pc.forbidden, 0);
    // and it may again
    pc.watch = false;
    pc.cut();
    await see(box(page));
    // what waited for a connection is not tried for ever where it may no more
    pc.off = true;
    pc.cut();
    await write(page, "Ship it");
    await see(page.getByText("No connection. Goes out as soon as there is one."));
    Object.assign(pc, { off: false, watch: true });
    await see(page.getByText("Not sent."));
    await see(page.getByText("This device can only watch."));
    equal(await page.getByRole("button", { name: "Try again" }).count(), 0);
    equal(pc.forbidden, 1);
    // what was open beside is not asked for either, nor does a name lead to a file
    pc.watch = false;
    pc.cut();
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.locator("main > header").getByRole("button", { name: "More", exact: true }).click();
    await page.getByRole("menuitem", { name: /^Changed files/ }).click();
    await see(page.locator("[data-box]"));
    pc.watch = true;
    pc.cut();
    await gone(page.locator("[data-box]"));
    equal(await page.locator("a.file").count(), 0);
  } },

  "a dialog Ovis cannot read leads to the terminal": { async walk({ page, pc, open }) {
    pc.put({ ...push(), options: [] });
    await open();
    await see(page.getByText("Answer it in the terminal."));
    equal(await box(page).count(), 0);
    await page.getByRole("link", { name: "See the terminal" }).tap();
    await page.waitForURL("**/pane/pay/terminal");
  } },

  "a dialog Ovis cannot read is answered from the chat with the keys of a terminal, one at a time": { async walk({ page, pc, open }) {
    const key = (name: string): Locator => card(page).getByRole("button", { name: `Press ${name}`, exact: true });
    const shows = (id: string, text: string): void => pc.put({ ...push(), text: "", about: null, options: [], screen: { id, text } });
    const rows = (at: number): string => ["Which database should the shop use?", "", ...["Postgres", "SQLite", "None"].map((name, i) => `${i === at ? "❯" : " "} ${i + 1}. ${name}`), "", "↑/↓: Navigate | Enter: Select | Esc: Cancel"].join("\n");
    shows("s0", rows(0));
    let at = 0;
    pc.onAnswer = (_, { options: [pressed] }) => { if (pressed === "down") shows(`s${++at}`, rows(at)); };
    await open();
    await see(card(page).getByText("❯ 1. Postgres"));
    equal(await box(page).count(), 0);
    deepEqual(await card(page).getByRole("group", { name: "Terminal keys" }).getByRole("button").allInnerTexts(), ["1", "2", "3", "↑", "↓", "Esc", "Enter"]);
    // moving goes on without a wait
    await tap(key("↓"));
    await see(card(page).getByText("❯ 2. SQLite"));
    await key("↓").tap();
    await see(card(page).getByText("❯ 3. None"));
    // what chooses something waits until somebody can have read the screen
    await key("Enter").tap({ force: true });
    await Bun.sleep(300);
    deepEqual(pc.typed, ["pay answers q1: down", "pay answers q1: down"]);
    // the terminal shows something else by the time a key arrives
    pc.next = (request) => ({ request, result: "gone", now: null });
    await tap(key("Enter"));
    await see(card(page).getByText("Too late: the question was gone. Nothing was typed."));
    // words go in without Enter, and stay where they did not go in
    const words = card(page).getByRole("textbox", { name: "Type into it, without Enter" });
    await words.fill("MariaDB");
    pc.next = (request) => ({ request, result: "gone", now: null });
    await tap(card(page).getByRole("button", { name: "Type", exact: true }));
    await until(async () => pc.next === null && await words.inputValue() === "MariaDB");
    pc.onAnswer = (_, { text }) => shows("own", `Which database?\n> ${text}\nEnter: Select`);
    await tap(card(page).getByRole("button", { name: "Type", exact: true }));
    await see(card(page).getByText("> MariaDB"));
    equal(await words.inputValue(), "");
    pc.onAnswer = () => { pc.gone("question:q1"); pc.change("pay", { status: "working" }); };
    await tap(key("Enter"));
    await gone(card(page));
    deepEqual(pc.typed.slice(2), ["pay answers q1: MariaDB", "pay answers q1: enter"]);
    // no key of it is told in the chat as an answer
    equal(await page.locator(".answered").count(), 0);
  } },

  "a long list in a dialog Ovis cannot read stays where somebody scrolled it to, while they move in it": { async walk({ page, pc, open }) {
    const text = card(page).getByLabel("What the terminal shows"), place = (): Promise<number[]> => text.evaluate(({ scrollTop, clientHeight, scrollHeight }) => [Math.round(scrollTop), Math.round(scrollHeight - clientHeight - scrollTop)]);
    let at = 0;
    const shows = (): void => pc.put({ ...push(), text: "", about: null, options: [], screen: { id: `s${at}`, text: [...Array.from({ length: 60 }, (_, i) => `${i === at ? "❯" : " "} Setting ${i}`), "", "enter to change · esc to close"].join("\n") } });
    pc.onAnswer = () => { at++; shows(); };
    shows();
    await open();
    const down = async (): Promise<void> => { await tap(card(page).getByRole("button", { name: "Press ↓" })); await until(async () => (await text.innerText()).includes(`❯ Setting ${at}\n`) && at > 0); };
    // it begins at its keys, and stays there for who has not scrolled
    await until(async () => (await place())[1]! <= 1);
    await down();
    ok((await place())[1]! <= 1);
    await text.evaluate((pre) => { pre.scrollTop = 40; });
    await until(async () => (await place())[0] === 40);
    await Bun.sleep(100);
    await down();
    equal((await place())[0], 40);
  } },

  "the list lies over the chat, and a tap beside it goes back there": { async walk({ page, pc, open }) {
    await open();
    await see(card(page));
    await page.getByRole("link", { name: /^Back/ }).tap();
    await see(page.locator(".agents"));
    // what finishes behind the list has not been looked at
    pc.gone("question:q1");
    pc.change("pay", { status: "done" });
    await Bun.sleep(400);
    equal((pc.entities.get("pane:pay") as { status: string }).status, "done");
    const entries = await page.evaluate<number>("history.length");
    await page.touchscreen.tap(370, 500);
    await gone(page.locator(".agents"));
    await page.waitForURL("**/pane/pay");
    // two quick taps on the way back are one step
    await page.getByRole("link", { name: /^Back/ }).tap();
    await see(page.locator(".agents"));
    await Bun.sleep(400);
    await page.locator(".workspace a[aria-current=page]").evaluate((row) => { for (let taps = 0; taps < 2; taps += 1) (row as unknown as { click(): void }).click(); });
    await Bun.sleep(300);
    equal(new URL(page.url()).pathname, "/next/pane/pay");
    // a phone's own back leads out of the pane and not through the list again
    equal(await page.evaluate<number>("history.length"), entries);
  } },

  ...Object.fromEntries((["modulepreload", "preload"] as const).map((rel) => [`a page opened at a chat asks for its words and for what draws them beside its own start${rel === "preload" ? ", also in an old browser" : ""}`, { async walk({ page, open }: Way) {
    // Safari has the one only from 16 on, and the other from 17 on
    if (rel === "preload") await page.addInitScript(`{
      delete AbortSignal.timeout;
      const { supports } = DOMTokenList.prototype;
      DOMTokenList.prototype.supports = function (name) { return name !== "modulepreload" && supports.call(this, name); };
    }`);
    // what the page asks for by itself. The worker of a first visit takes it over while it starts, and WebKit then asks once more for what is on its way
    await page.addInitScript("delete Navigator.prototype.serviceWorker");
    const asked: string[] = [];
    for (const what of ["request", "websocket"] as const) page.on(what as "request", (asks: { url(): string }) => { asked.push(new URL(asks.url()).pathname); });
    await open();
    await see(card(page));
    await see(page.locator(".chat .row"));
    const [words, list] = ["/v1/panes/pay/chat", "/v1/events"].map((path) => asked.indexOf(path)) as [number, number];
    ok(words >= 0 && words < list);
    ok(await page.locator(`link[rel=${rel}][href*='/face-']`).count() > 0);
    // the chat's and not the terminal's, each once
    equal(asked.filter((path) => /\/(?:face|markdown)-.*\.js$/.test(path)).length, 2);
  } }])),

  "a page opened at a chat asks for what the device kept of it before what draws it is here": { async walk({ page, pc, open }) {
    await page.addInitScript(`{
      const { get } = IDBObjectStore.prototype;
      globalThis.askedFor = [];
      // what is kept anew looks first at what stands there, as part of its writing
      IDBObjectStore.prototype.get = function (key) { if (this.transaction.mode === "readonly") askedFor.push(key); return get.call(this, key); };
    }`);
    const face = pc.hold(/\/face-/), opened = open();
    await until(() => page.evaluate<boolean>("globalThis.askedFor?.includes('chat:|pay') === true").catch(() => false));
    face();
    await opened;
    await see(page.locator(".chat .row"));
    // and it is asked for once
    equal(await page.evaluate("askedFor.filter((key) => key === 'chat:|pay').length"), 1);
  } },

  "a part that an update took away is said to be missing, and comes with the new page": { async walk({ page, pc, open }) {
    pc.lacks = /\/face-/;
    await open();
    const again = page.getByRole("alert").getByRole("button", { name: "Try again" });
    await see(again);
    page.once("framenavigated", () => { pc.lacks = null; });
    await again.tap();
    await see(card(page));
    await see(box(page));
  } },

  "what draws a terminal is asked for as somebody begins to press what leads to one, and no word in the chat moves meanwhile": { size: { width: 1280, height: 700 }, async walk({ page, pc, open }) {
    let asked = false;
    const scripts: string[] = [];
    page.on("request", (request) => { const { pathname } = new URL(request.url()); asked ||= pathname.endsWith(".wasm"); if (pathname.endsWith(".js")) scripts.push(pathname); });
    pc.gone("question:q1");
    pc.chats.set("pay", talk({ type: "text", text: "It **reads `idempotency-key` first**." }));
    await open("/next/pane/pay");
    const link = page.getByRole("link", { name: "Terminal", exact: true }), code = page.locator("strong > code"), wide = async (): Promise<number> => (await code.boundingBox())!.width;
    await see(code);
    await page.evaluate("document.fonts.ready.then(() => {})");
    const before = await wide(), comes = pc.hold(/\/JetBrainsMono-Bold/);
    await link.hover();
    equal(asked, false);
    // nor does what comes after the first picture bring its code along, by the event that only the engine tells
    await until(() => scripts.some((path) => path.includes("/with-old-")));
    // what is here as the press begins, before the page itself hears of it
    await page.evaluate(`addEventListener("pointerdown", () => { globalThis.had = performance.getEntriesByType("resource").map(({ name }) => new URL(name).pathname); }, { capture: true, once: true })`);
    const came = [...scripts];
    equal(asked, false);
    await page.mouse.down();
    const had = [...new Set([...came, ...await page.evaluate<string[]>("had")])], run = had.filter((path) => path.endsWith(".js"));
    deepEqual(had.filter((path) => path.endsWith(".wasm")), []);
    const texts = await Promise.all(run.map(async (path) => (await fetch(new URL(path, page.url()))).text()));
    ok(texts.length > 0 && texts.every((text) => text !== ""));
    deepEqual(run.filter((_, i) => texts[i]!.includes("ovis-ghostty-drew")), []);
    // a terminal's bold letters are those of bold code too
    await until(() => asked && pc.parts.some((path) => path.includes("/JetBrainsMono-Bold")));
    equal(await wide(), before);
    comes();
    await until(() => page.evaluate<boolean>("[...document.fonts].some(({ family, weight, status }) => family.includes('Ovis Mono') && weight === '700' && status === 'loaded')"));
    equal(await wide(), before);
    equal(await link.getAttribute("aria-current"), null);
    await page.mouse.up();
    await see(page.locator(".pane-terminal"));
  } },

  "a message is typed once and stands in the chat once": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.onMessage = (pane, { text }) => setTimeout(() => pc.say(pane, { type: "user", id: "new", at: Date.now(), text, files: [] }), 300);
    await open();
    await box(page).tap();
    await page.keyboard.type("one");
    // on a phone Enter is a new line
    await page.keyboard.press("Enter");
    await page.keyboard.type("two");
    await page.getByRole("button", { name: "Send", exact: true }).tap();
    equal(await box(page).inputValue(), "");
    await until(() => pc.typed.length === 1);
    await gone(page.locator(".mine"));
    equal(await page.locator(".me", { hasText: "onetwo" }).count(), 1);
    deepEqual(pc.typed, ["pay gets one\ntwo"]);
  } },

  "a message without a connection waits, also through a reload": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open();
    await see(box(page));
    await written(page);
    pc.off = true;
    pc.cut();
    await write(page, "later");
    await see(page.getByText("No connection. Goes out as soon as there is one."));
    await page.reload();
    await see(page.locator(".mine", { hasText: "later" }));
    pc.off = false;
    await until(() => pc.typed.length === 1);
    deepEqual(pc.typed, ["pay gets later"]);
  } },

  "a file on a slow line says how far it is, loses one piece with a cut or a reload, and is taken back on its way": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open();
    await see(box(page));
    const from: number[] = [], bytes = 5 * 16 * 1024, buffer = Buffer.alloc(bytes), goOn: ((arrives: boolean) => void)[] = [], mine = page.locator(".mine", { hasText: "read this" });
    pc.takes = (at) => new Promise((resolve) => { from.push(at); goOn.push(resolve); });
    const next = async (arrives: boolean): Promise<void> => { const { length } = from; goOn.at(-1)!(arrives); await until(() => from.length > length); };
    const sends = async (): Promise<void> => { await page.locator("input[type=file]").setInputFiles({ name: "report.pdf", mimeType: "application/pdf", buffer }); await write(page, "read this"); };
    await sends();
    await until(() => from.length === 1);
    await next(true);
    await see(mine.getByText(/^Sending… \d\d %/));
    const [, second] = from as [number, number];
    await next(false);
    equal(from.at(-1), second);
    await see(mine.getByText(/^Sending… \d\d %/));
    // a private window of WebKit, as this one, keeps no file for the next page
    if (page.context().browser()!.browserType().name() !== "webkit") {
      await page.reload();
      // it asks how much is there
      await until(() => from.length === 4);
      equal(from.at(-1), second);
    }
    pc.takes = async () => true;
    goOn.at(-1)!(true);
    await until(() => pc.typed.length === 1);
    deepEqual([pc.typed, pc.uploads], [["pay gets read this /shop/.ovis/report.pdf"], [{ name: "report.pdf", size: bytes }]]);
    pc.takes = (at) => new Promise((resolve) => { from.push(at); goOn.push(resolve); });
    const { length } = from;
    await sends();
    await until(() => from.length === length + 1);
    await next(true);
    await mine.last().getByRole("button", { name: "Cancel" }).tap();
    goOn.at(-1)!(true);
    equal(await box(page).inputValue(), "read this");
    equal(pc.typed.length, 1);
  } },

  // a private window of WebKit, as in these ways, keeps no file for another one
  "with two windows open a file goes over the line once, and where the one that sends it is closed the other goes on": { on: "chromium", async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open();
    await see(box(page));
    const other = await page.context().newPage(), from: number[] = [], sends: Page[] = [], bytes = 10 * 16 * 1024;
    await other.goto(page.url());
    await see(box(other));
    for (const one of [page, other]) one.on("request", (request) => { if (/\/pieces\?.*\bat=/.test(request.url())) sends.push(one); });
    pc.takes = async (at) => { from.push(at); return from.length < 3 || new Promise(() => {}); };
    await page.locator("input[type=file]").setInputFiles({ name: "report.pdf", mimeType: "application/pdf", buffer: Buffer.alloc(bytes) });
    await write(page, "read this");
    await until(() => from.length === 3);
    const [first] = sends, second = first === page ? other : page;
    deepEqual([new Set(sends).size, new Set(from).size], [1, 3]);
    // the one that waits says how far it is, too
    await see(second.locator(".mine", { hasText: "read this" }).getByText(/^Sending… [1-9]\d %/));
    pc.takes = async (at) => { from.push(at); return true; };
    await first!.close();
    await until(() => pc.typed.length === 1);
    deepEqual([pc.typed, pc.uploads], [["pay gets read this /shop/.ovis/report.pdf"], [{ name: "report.pdf", size: bytes }]]);
    // nothing went twice but the piece that was on its way
    equal(new Set(from).size, from.length - 1);
  } },

  "a message written for a conversation that is over goes nowhere, until it is sent again": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open();
    await see(page.getByText("원인은 재시도였습니다."));
    pc.off = true;
    pc.cut();
    await write(page, "go on");
    pc.another("pay", talk({ type: "text", text: "A new beginning" }));
    pc.off = false;
    await see(page.getByText("the terminal went on to another conversation"));
    deepEqual(pc.typed, []);
    await see(page.getByText("A new beginning"));
    await page.getByRole("button", { name: "Try again", exact: true }).tap();
    await until(() => pc.typed.length === 1);
    deepEqual(pc.typed, ["pay gets go on"]);
  } },

  "a refused message says why and can be mended": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.next = (request) => ({ request, result: "refused", why: "draft" });
    await open();
    await write(page, "hello");
    await see(page.getByText("somebody's words stand in the terminal's input line"));
    await page.getByRole("button", { name: "Edit", exact: true }).tap();
    equal(await box(page).inputValue(), "hello");
    await gone(page.locator(".mine"));
    deepEqual(pc.typed, []);
  } },

  "a refused message stays at the end, where it is seen, until somebody says something more from there": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const long = Array.from({ length: 40 }, (_, i) => `Line ${i} of it.`).join("\n\n"), rows = page.locator(".row"), refused = page.getByText("somebody's words stand in the terminal's input line");
    const order = async (...words: string[]): Promise<boolean> => { const said = await rows.allTextContents(), at = words.map((word) => said.findIndex((text) => text.includes(word))); return at[0]! >= 0 && at.every((i, n) => n === 0 || i > at[n - 1]!); };
    await open();
    // one that the agent has not read yet
    await write(page, "Look at the log");
    await until(() => pc.typed.length === 1);
    pc.next = (request) => ({ request, result: "refused", why: "draft" });
    await write(page, "First the refunds");
    await see(refused);
    pc.say("pay", { type: "user", id: "log", at: Date.now(), text: "Look at the log", files: [] }, { type: "text", id: "read", at: Date.now(), text: `${long}\n\nThe log is clean.`, ends: true });
    await until(() => order("Look at the log", "The log is clean.", "First the refunds"));
    ok(await refused.evaluate((element) => { const { top, bottom } = element.getBoundingClientRect(); return top >= 0 && bottom <= innerHeight; }));
    pc.onMessage = (pane, { text }) => pc.say(pane, { type: "user", id: "sent", at: Date.now(), text, files: [] }, { type: "text", id: "answer", at: Date.now(), text: "I do that next.", ends: true });
    await write(page, "Then the invoices");
    await until(() => order("The log is clean.", "First the refunds", "Then the invoices", "I do that next."));
    // there it can still be sent, and what is sent is new
    pc.onMessage = () => {};
    await page.getByRole("button", { name: "Clear and send", exact: true }).or(page.getByRole("button", { name: "Try again", exact: true })).tap();
    await until(() => order("Then the invoices", "I do that next.", "First the refunds"));
    equal(await page.getByText("First the refunds").count(), 1);
    await until(() => pc.typed.length === 3);
    deepEqual(pc.typed, ["pay gets Look at the log", "pay gets Then the invoices", "pay gets First the refunds"]);
  } },

  "what goes wrong at the end while somebody reads further up is told as new, once": { async walk({ page, pc, open }) {
    const down = page.getByRole("button", { name: "To the newest" }), news = page.getByRole("button", { name: "New below" }), late = page.getByText("Too late: the question was gone. Nothing was typed.");
    pc.chats.set("pay", talk(...Array.from({ length: 60 }, (_, i) => ({ type: "text" as const, text: `Line ${i}. ${"More words of it. ".repeat(i % 9)}` }))));
    pc.next = (request) => { pc.gone("question:q1"); return { request, result: "gone", now: null }; };
    await open();
    await see(page.getByText("Line 59."));
    await show(page.getByText("Line 30."));
    await see(down);
    await tap(option(page, 1));
    await see(news);
    await news.tap();
    await until(() => inView(late));
    await show(page.getByText("Line 30."));
    await see(down);
    equal(await news.count(), 0);
  } },

  "the button to the end does not lie over the pane's head where a card fills the pane": { size: { width: 960, height: 700 }, device: { platform: "MacIntel", touch: 0 }, async walk({ page, pc, open }) {
    const down = page.getByRole("button", { name: "To the newest" }), news = page.getByRole("button", { name: "New below" });
    pc.chats.set("pay", talk(...Array.from({ length: 60 }, (_, i) => ({ type: "text" as const, text: `Line ${i}. ${"More words of it. ".repeat(i % 9)}` }))));
    await open();
    await see(page.getByText("Line 59."));
    await show(page.getByText("Line 10."));
    await see(down);
    pc.say("pay", { type: "text", id: "n1", at: Date.now(), text: "Fresh line.", ends: true });
    await see(news);
    // in a low window the question card and composer leave too little room for the button: it must not rise over the head
    await page.setViewportSize({ width: 960, height: 340 });
    await until(() => page.locator(".chat").evaluate((chat) => chat.clientHeight < 56));
    await gone(news);
    // folding the card gives the chat room again, and the button comes back inside it
    await page.getByRole("button", { name: "Whole question" }).click();
    await see(news);
    const inside = await page.locator(".chat").evaluate((chat) => {
      const box = chat.getBoundingClientRect(), button = chat.querySelector<HTMLElement>("button[aria-label='New below']")!.getBoundingClientRect();
      return button.top >= box.top && button.bottom <= box.bottom;
    });
    ok(inside);
  } },

  "a usage limit is told in plain words with the time it opens, and an agent goes on after it once, where somebody asked for that": { noon: true, async walk({ page, pc, open }) {
    const { card, button, says, reached } = limitOf(page, pc);
    reached(Date.now() + 170_000);
    await open();
    // a question that waits comes first
    await says(/^Resets at .+ · in 3m$/, "Go on when it resets", "Another model");
    equal(await button("Go on when it resets").getAttribute("aria-disabled"), "true");
    equal(await page.getByText("Request failed").count(), 0);
    pc.gone("question:q1");
    // the only thing that the other button does is to open the choice there is
    await until(async () => await button("Another model").getAttribute("aria-disabled") === "false");
    await Bun.sleep(700);
    await button("Another model").tap();
    await see(page.getByRole("radio", { name: /Sonnet 5.6/ }));
    await page.keyboard.press("Escape");
    await gone(page.getByRole("radio", { name: /Sonnet 5.6/ }));
    deepEqual(pc.typed, []);
    await button("Go on when it resets").tap();
    await says(/^Goes on at .+, once it has reset$/, "Cancel");
    // the PC keeps it, and one press takes it back
    await page.reload();
    await says(/^Goes on at .+, once it has reset$/, "Cancel");
    await Bun.sleep(700);
    await button("Cancel").tap();
    await says(/^Resets at .+ · in 3m$/, "Go on when it resets", "Another model");
    // its program says that it goes on by itself, and can be kept from it
    pc.later.set("pay", null);
    pc.change("pay", { chat: "itself" });
    await says(/^Goes on by itself once it resets at /, "Don't go on by itself", "Another model");
    await Bun.sleep(700);
    await button("Don't go on by itself").tap();
    await says(/^Resets at .+ · in 3m$/, "Go on when it resets", "Another model");
    deepEqual(pc.typed, ["pay is told later: continue", "pay is not told", "pay is not told"]);
    // a week's limit has its day too; where nothing tells the time there is only what the program says
    reached(Date.now() + 100 * 3_600_000);
    await says(/^Resets \w{3}, \w{3} \d+, .+ · in 4d 4h$/, "Go on when it resets", "Another model");
    reached(null);
    await says(/^You've hit your 5-hour limit$/);
    // it is over, and nobody asked for anything
    reached(Date.now() - 60_000);
    await says(/^Reset at /, "Go on");
    pc.onMessage = (pane, { text }) => pc.say(pane, { type: "user", id: "on", at: Date.now(), text, files: [] }, { type: "text", id: "more", at: Date.now(), text: "I go on with the login.", ends: true });
    await Bun.sleep(700);
    await button("Go on").tap();
    await see(page.getByText("I go on with the login."));
    // what is past is a line
    await gone(card);
    await see(page.getByText(/^Usage limit reached/));
    deepEqual(pc.typed.slice(3), ["pay gets continue"]);
  } },

  "of the card of a usage limit no press is taken for another one, and what did not come of one is told until it is known": { noon: true, async walk({ page, pc, open }) {
    const { card, button, says, reached } = limitOf(page, pc), alert = card.getByRole("alert"), click = (name: string): Promise<void> => button(name).evaluate((element) => { (element as unknown as { click(): void }).click(); });
    pc.gone("question:q1");
    reached(Date.now() + 170_000);
    await open();
    await says(/^Resets at /, "Go on when it resets", "Another model");
    // while the agent works, whatever its chat says
    pc.change("pay", { status: "working", since: Date.now() });
    await until(async () => await button("Another model").getAttribute("aria-disabled") === "true");
    await Bun.sleep(700);
    for (const name of ["Go on when it resets", "Another model"]) await click(name);
    equal(await page.getByRole("radio").count(), 0);
    // nor does a command wait for anything
    pc.change("pay", { status: "idle" });
    await write(page, "/status");
    await until(async () => pc.typed.length === 1 && await button("Another model").getAttribute("aria-disabled") === "false");
    // a finger that taps again as the other button comes
    await page.evaluate(`{ const all = document.querySelector("[role=log]"), look = new MutationObserver(() => { const it = [...all.querySelectorAll("button")].find((one) => one.textContent === "Cancel"); if (it) { look.disconnect(); it.click(); } }); look.observe(all, { subtree: true, childList: true, characterData: true }); }`);
    await button("Go on when it resets").tap();
    await until(async () => await button("Cancel").getAttribute("aria-disabled").catch(() => null) === "false");
    // a held key presses it once
    await button("Cancel").focus();
    for (let i = 0; i < 12; i++) { await page.keyboard.down("Enter"); await Bun.sleep(150); }
    await page.keyboard.up("Enter");
    await says(/^Resets at /, "Go on when it resets", "Another model");
    deepEqual(pc.typed.slice(1), ["pay is told later: continue", "pay is not told"]);
    // what did not come of it is told, until it is so; and while the PC takes long, a second tap is none
    await Bun.sleep(700);
    pc.next = (request) => ({ request, result: "refused", why: "failed" });
    pc.delayMs = 500;
    await button("Go on when it resets").tap();
    await click("Go on when it resets");
    await see(alert.getByText("Not done. Try again."));
    pc.delayMs = 0;
    // so it is with one that never came there, once that is known
    await until(async () => await button("Go on when it resets").getAttribute("aria-disabled") === "false");
    pc.off = true;
    await button("Go on when it resets").tap();
    await see(alert.getByText("No connection"));
    pc.off = false;
    pc.change("pay", { chat: "read" });
    await see(alert.getByText("Not done. Try again."));
    pc.later.set("pay", Date.now() + 290_000);
    pc.change("pay", { chat: "kept" });
    await says(/^Goes on at /, "Cancel");
    equal(await alert.count(), 0);
    // of a chat that nobody can read now nothing is said that may be past, and nothing can be pressed
    reached(Date.now() - 20_000);
    await says(/^Goes on at /, "Cancel");
    pc.off = true;
    pc.cut();
    await until(async () => await button("Cancel").getAttribute("aria-disabled") === "true");
    await says(/^Goes on at /, "Cancel");
    pc.off = false;
    await until(async () => await button("Cancel").getAttribute("aria-disabled") === "false");
    pc.later.set("pay", Date.now() - 20_000);
    pc.change("pay", { chat: "due" });
    await Bun.sleep(300);
    await says(/^Goes on at /, "Cancel");
    pc.off = true;
    pc.cut();
    await says(/^Reset at /, "Go on");
    await Bun.sleep(700);
    await click("Go on");
    pc.off = false;
    await says(/^Goes on at /, "Cancel");
    // it went on somewhere else, and this page has not read that yet
    reached(Date.now() - 20_000);
    pc.later.delete("pay");
    pc.change("pay", { chat: "reset" });
    await says(/^Reset at /, "Go on");
    await until(async () => await button("Go on").getAttribute("aria-disabled") === "false");
    pc.chats.get("pay")!.push({ type: "user", id: "there", at: Date.now(), text: "Go on with the logout", files: [] });
    await button("Go on").tap();
    await see(page.getByText("Go on with the logout"));
    await gone(card);
    await Bun.sleep(300);
    equal(pc.typed.length, 3);
  } },

  "a device that may only watch sees how a usage limit stands, and no button": { noon: true, async walk({ page, pc, open }) {
    pc.watch = true;
    pc.gone("question:q1");
    const { card, reached } = limitOf(page, pc);
    reached(Date.now() + 170_000);
    pc.later.set("pay", Date.now() + 290_000);
    // where this part of the page does not come, there is what was there before it
    pc.lacks = /\/limit-/;
    await open();
    await see(page.getByText("Request failed"));
    await see(page.getByText("You've hit your 5-hour limit"));
    pc.lacks = null;
    await page.reload();
    await see(card.getByText(/^Goes on at .+, once it has reset$/));
    equal(await card.getByRole("button").count(), 0);
  } },

  "a draft stays with its pane": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open();
    await box(page).fill("half a thought");
    await page.getByRole("link", { name: /^Back/ }).tap();
    await page.locator(".agents").getByRole("link", { name: /재시도 테스트/ }).tap();
    await page.waitForURL("**/pane/retry");
    equal(await box(page).inputValue(), "");
    await open();
    equal(await box(page).inputValue(), "half a thought");
  } },

  // Safari 26 on a Mac tells the page of nothing else of that press; it was seen there, and no browser of a test does so
  "a press that ends a Korean syllable sends in desktop Safari, holds count, and a fresh card or held press is not clicked twice": { on: "webkit", size: { width: 1280, height: 800 }, device: { platform: "MacIntel", touch: 0, userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.6.2 Safari/605.1.15" }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const loaded = page.waitForResponse((response) => /\/lost-press-[^/]+\.js$/.test(response.url()) && response.ok());
    await open();
    await (await loaded).finished();
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    const send = page.getByRole("button", { name: "Send", exact: true }), attach = page.getByRole("button", { name: "Attach files" });
    // one press after the file is here, with mouse click detail 1
    await page.evaluate("{ details = []; addEventListener('click', (e) => { details.push(e.detail); }, true); }");
    await box(page).fill("한글");
    await send.hover();
    await box(page).dispatchEvent("compositionend");
    await send.dispatchEvent("mouseup");
    await until(() => pc.typed.length === 1);
    deepEqual(pc.typed, ["pay gets 한글"]);
    deepEqual(await page.evaluate("details"), [1]);
    // a press held past half a second still counts, and mousemove with buttons 0 or a stopped context-menu mouseup clears held state
    await box(page).fill("길게");
    await send.hover();
    await box(page).dispatchEvent("compositionend");
    await Bun.sleep(600);
    await send.dispatchEvent("mouseup");
    await until(() => pc.typed.length === 2);
    await send.dispatchEvent("mousedown");
    await send.hover();
    await box(page).fill("다시");
    await box(page).dispatchEvent("compositionend");
    await send.dispatchEvent("mouseup");
    await until(() => pc.typed.length === 3);
    const workspace = page.locator('[data-menu^="workspace:"]').first();
    await box(page).fill("문맥");
    await send.hover();
    await workspace.dispatchEvent("mousedown", { button: 2 });
    await workspace.dispatchEvent("mouseup", { button: 2 });
    await box(page).dispatchEvent("compositionend");
    await send.dispatchEvent("mouseup");
    await until(() => pc.typed.length === 4);
    deepEqual(pc.typed, ["pay gets 한글", "pay gets 길게", "pay gets 다시", "pay gets 문맥"]);
    // holding the mouse while a syllable begins and ends must click once, not twice
    await page.evaluate("{ clicks = []; addEventListener('click', (e) => { clicks.push(e.isTrusted); }, true); }");
    await box(page).fill("하나");
    await send.hover();
    await page.mouse.down();
    await box(page).dispatchEvent("compositionstart");
    await box(page).dispatchEvent("compositionend");
    await page.mouse.up();
    await until(() => pc.typed.length === 5);
    deepEqual(await page.evaluate("clicks"), [true]);
    // dragging off Send onto another control or empty space, right-click, or a key after compositionend clicks nothing
    await page.evaluate("clicks.length = 0");
    await box(page).fill("안 보냄");
    await send.hover();
    await box(page).dispatchEvent("compositionend");
    await attach.dispatchEvent("mouseup");
    await send.hover();
    await box(page).dispatchEvent("compositionend");
    await box(page).dispatchEvent("mouseup");
    await send.dispatchEvent("mouseup", { button: 2 });
    await send.hover();
    await box(page).dispatchEvent("compositionend");
    await box(page).dispatchEvent("keydown", { key: " " });
    await send.dispatchEvent("mouseup");
    deepEqual(await page.evaluate("clicks"), []);
    // a hold that began while a new question card was still fresh is refused, as a normal press is
    pc.put({ kind: "question", id: "q2", pane: "pay", asked: Date.now(), text: "Run rm -rf?", about: null, options: [{ id: "1", label: "Yes", detail: null }, { id: "2", label: "No", detail: null }], many: false, write: false });
    const yes = card(page).getByRole("button", { name: /Yes/ });
    await see(yes);
    await yes.hover();
    await Bun.sleep(150);
    await box(page).dispatchEvent("compositionend");
    await Bun.sleep(700);
    await yes.dispatchEvent("mouseup");
    await Bun.sleep(150);
    equal(pc.typed.length, 5);
    // once the card has stood past its fresh window after the refusal, a lost press answers it
    await Bun.sleep(650);
    await yes.hover();
    await box(page).dispatchEvent("compositionend");
    await yes.dispatchEvent("mouseup");
    await until(() => pc.typed.length === 6);
    equal(pc.typed.at(-1), "pay answers q2: 1");
  } },

  "a press that ends a Korean syllable does nothing in Chromium": { on: "chromium", size: { width: 1280, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    let loaded = false;
    page.on("request", (request) => { if (/\/lost-press-/.test(request.url())) loaded = true; });
    await open();
    await see(box(page));
    await Bun.sleep(300);
    equal(loaded, false);
    const send = page.getByRole("button", { name: "Send", exact: true });
    await box(page).fill("한글");
    await send.hover();
    await box(page).dispatchEvent("compositionend");
    await send.dispatchEvent("mouseup");
    await Bun.sleep(200);
    deepEqual(pc.typed, []);
  } },

  "a press that ends a Korean syllable does nothing on iPad Safari": { on: "webkit", size: { width: 1000, height: 700 }, device: { platform: "MacIntel", touch: 5, userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Safari/605.1.15" }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    let loaded = false;
    page.on("request", (request) => { if (/\/lost-press-/.test(request.url())) loaded = true; });
    await open();
    await see(box(page));
    await Bun.sleep(300);
    equal(loaded, false);
    const send = page.getByRole("button", { name: "Send", exact: true });
    await box(page).fill("한글");
    await box(page).dispatchEvent("compositionend");
    await send.dispatchEvent("mouseup");
    await Bun.sleep(200);
    deepEqual(pc.typed, []);
  } },

  "Enter that ends a Korean syllable sends nothing": { size: { width: 1200, height: 800 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await page.addInitScript(() => { localStorage.setItem("ovis:enter-sends", "true"); });
    await open();
    await box(page).fill("안녕");
    const enter = (how: object): Promise<void> => box(page).dispatchEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...how });
    await enter({ isComposing: true });
    // Safari ends the syllable first, and tells of the Enter by its number alone
    await enter({ keyCode: 229 });
    await Bun.sleep(200);
    deepEqual(pc.typed, []);
    await box(page).press("Enter");
    await until(() => pc.typed.length === 1);
    deepEqual(pc.typed, ["pay gets 안녕"]);
  } },

  "chips, the menu behind a slash, files and stop": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "idle", suggestion: "run the load test" });
    await offers(page);
    await open();
    // what the agent proposes is somebody's only once they send it; what they wrote themselves goes at once, and once
    await page.getByRole("button", { name: "run the load test" }).tap();
    equal(await box(page).inputValue(), "run the load test");
    await box(page).fill("");
    const { x, y } = (await page.getByRole("button", { name: "continue" }).boundingBox())!;
    for (let i = 0; i < 2; i++) await page.touchscreen.tap(x + 20, y + 10);
    await until(() => pc.typed.length === 1);
    await box(page).fill("/mo");
    await page.getByRole("option", { name: /model/ }).tap();
    equal(await box(page).inputValue(), "/model ");
    await box(page).fill("look");
    await page.locator("input[type=file]").setInputFiles({ name: "shot.png", mimeType: "image/png", buffer: Buffer.from("12345") });
    await see(page.getByText("shot.png"));
    await page.getByRole("button", { name: "Send", exact: true }).tap();
    await until(() => pc.typed.length === 2);
    pc.change("pay", { status: "working" });
    // the way to stop comes where the one to send was, and a second tap on that one is none on this
    await see(page.getByRole("button", { name: "Stop" }));
    await Bun.sleep(1_100);
    await page.getByRole("button", { name: "Stop" }).tap();
    await until(() => pc.typed.length === 3);
    deepEqual(pc.typed, ["pay gets continue", "pay gets look /shop/.ovis/shot.png", "pay stops"]);
    deepEqual(pc.uploads, [{ name: "shot.png", size: 5 }]);
    // its turn is over, and only what it started goes on
    pc.change("pay", { background: true });
    await gone(page.getByRole("button", { name: "Stop" }));
  } },

  "a message that went is told to a screen reader alone, and stands as it does once the record has it": { size: { width: 700, height: 844 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    // longer than the window, so that whatever grows moves the others
    pc.another("pay", talk({ type: "user", text: "hello" }, ...Array.from({ length: 30 }, (_, i) => ({ type: "text" as const, text: `Hello to you, ${i}` }))));
    pc.change("pay", { status: "idle" });
    await open();
    await see(page.getByText("Hello to you, 29"));
    const send = async (text: string): Promise<void> => { await box(page).fill(text); await box(page).press("Enter"); };
    await send("Fix it");
    await said(page, "Sent");
    const words = page.getByText("Fix it"), before = await rest(words);
    await Bun.sleep(1_000);
    equal(await page.locator(".mine").getByRole("status").textContent(), "");
    pc.say("pay", { type: "user", id: "fix", at: Date.now(), text: "Fix it", files: [] });
    await gone(page.locator(".mine"));
    equal(await rest(words), before);
    // one that goes while nobody sees the page is told once somebody does
    const hide = (hidden: boolean): Promise<unknown> => page.evaluate(`Object.defineProperty(document, "hidden", { configurable: true, value: ${hidden} }); document.dispatchEvent(new Event("visibilitychange"));`);
    pc.delayMs = 500;
    await send("And this");
    await hide(true);
    await Bun.sleep(1_000);
    equal(await page.locator("[aria-live=polite]").getByText("Sent", { exact: true }).count(), 1);
    await hide(false);
    await said(page, "Sent", 2);
  } },

  "of what was sent only that waits its turn which the agent is not at yet": { async walk({ page, pc, open }) {
    // there is no record before its first words
    pc.another("count", []);
    await open("/next/pane/count");
    const tells = (...all: string[]): Promise<void> => until(async () => JSON.stringify(await page.locator(".mine").getByRole("status").allTextContents()) === JSON.stringify(all));
    await write(page, "Count the bolts");
    const at = Date.now();
    pc.change("count", { status: "working", since: at });
    // a command is carried out at once
    for (const words of ["/status", "And the nuts", "And the screws"]) await write(page, words);
    await tells("", "", "", "2 messages wait their turn");
    // the next one is its own as soon as a turn ends, and between two it rests for a moment
    await page.evaluate(`{ globalThis.lines = []; new MutationObserver(() => lines.push([...document.querySelectorAll(".mine [role=status]")].at(-1)?.textContent)).observe(document.querySelector("[role=log]"), { subtree: true, childList: true, characterData: true }); }`);
    pc.say("count", { type: "user", id: "bolts", at, text: "Count the bolts", files: [] }, { type: "text", id: "forty", at: Date.now(), text: "There are 40.", ends: true });
    await tells("", "", "Waits its turn");
    pc.change("count", { status: "idle" });
    await Bun.sleep(500);
    pc.change("count", { status: "working", since: Date.now() });
    await Bun.sleep(500);
    await tells("", "", "Waits its turn");
    equal((await page.evaluate<(string | undefined)[]>("lines")).includes(""), false);
    // nobody knows how far it is while the PC cannot be reached
    pc.off = true;
    pc.cut();
    await tells("", "", "");
  } },

  "what waits for an agent stands as one quiet block, not read yet, and can be read at once only while a command runs": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "working", since: Date.now() });
    await open();
    const block = page.getByRole("log"), press = page.getByRole("button", { name: "Read now", exact: true }), line = page.getByRole("status").filter({ hasText: "has not read" }), alert = page.getByRole("alert"), bubble = (words: string) => block.getByText(words, { exact: true });
    const says = (words: string): Promise<void> => until(async () => (await line.allTextContents()).join() === words);
    await write(page, "Run the tests too");
    pc.queue("pay", ["Run the tests too"]);
    await says("Claude has not read this yet");
    equal(await press.count(), 0);
    // the button comes and goes with each command, and moves nothing
    await Bun.sleep(300);
    const top = (await bubble("Run the tests too").boundingBox())!.y;
    pc.queue("pay", ["Run the tests too"], true);
    await see(press);
    equal((await bubble("Run the tests too").boundingBox())!.y, top);
    pc.queue("pay", ["Run the tests too"]);
    await gone(press);
    // others wait too, one from another device before the last of this one
    await write(page, "And the linter");
    pc.queue("pay", ["Run the tests too", "Look at the log", "And the linter"], true);
    await says("Claude has not read 3 messages yet");
    const said = await block.innerText(), at = ["Run the tests too", "Look at the log", "And the linter", "Claude has not read 3 messages yet", "Read now"].map((words) => said.indexOf(words));
    ok(at[0]! >= 0 && at.every((i, n) => n === 0 || i > at[n - 1]!) && said.indexOf("Look at the log") === said.lastIndexOf("Look at the log"));
    // somebody types at the terminal: nothing is pressed, and that is said, also when another message comes
    await until(() => pc.typed.at(-1) === "pay gets And the linter"); // else that message is what is refused
    pc.next = (request) => ({ request, result: "refused", why: "draft" });
    await press.tap();
    await see(alert.getByText("Not done: somebody's words stand in the terminal's input line."));
    await see(alert.getByRole("link", { name: "See the terminal" }));
    pc.queue("pay", ["From the PC", "Run the tests too", "Look at the log", "And the linter"], true);
    await says("Claude has not read 4 messages yet");
    equal(await alert.count(), 1);
    // the command ends: nothing is there to press, and nothing is said of a press
    pc.queue("pay", ["From the PC", "Run the tests too", "Look at the log", "And the linter"]);
    await gone(alert);
    pc.queue("pay", ["From the PC", "Run the tests too", "Look at the log", "And the linter"], true);
    await see(press);
    equal(await alert.count(), 0);
    // its answer is lost on the way: nobody knows whether it was done
    pc.next = (request) => { pc.loseNext = 1; return { request, result: "delivered" }; };
    await press.tap();
    await see(alert.getByText("Not sure that was done."));
    deepEqual(pc.typed, ["pay gets Run the tests too", "pay gets And the linter"]);
    // one press is one, however long it takes and whatever comes meanwhile
    pc.delayMs = 2_000;
    pc.came.length = 0;
    await press.tap();
    // only a press that has come there takes that long
    await until(() => pc.came.includes("/v1/panes/pay/now"));
    pc.delayMs = 0;
    pc.queue("pay", ["Run the tests too", "Look at the log", "And the linter"]);
    await says("Claude has not read 3 messages yet");
    equal(await press.getAttribute("aria-disabled"), "true");
    await press.tap({ force: true });
    await Bun.sleep(300);
    equal(pc.typed.length, 2);
    await until(() => pc.typed.at(-1) === "pay reads now");
    pc.say("pay", ...["Run the tests too", "Look at the log", "And the linter"].map((text, i): Entry => ({ type: "user", id: `read${i}`, at: Date.now(), text, files: [] })));
    await gone(line);
    for (const words of ["Run the tests too", "Look at the log", "And the linter"]) await until(async () => await bubble(words).count() === 1);
    // an answer is being written: it would be cut off
    pc.queue("pay", ["Then push it"]);
    await see(line);
    equal(await press.count(), 0);
    equal(pc.typed.length, 3);
  } },

  "nothing is said of what waits for an agent while nobody knows what became of it": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "working", since: Date.now() });
    const all = ["From the PC", "Run the tests too"], line = page.getByRole("status").filter({ hasText: "has not read" }), bubble = page.getByRole("log").getByText("From the PC", { exact: true });
    const says = (words: string): Promise<void> => until(async () => (await line.allTextContents()).join() === words);
    pc.queue("pay", all, true);
    await open();
    await says("Claude has not read 2 messages yet");
    pc.off = true;
    pc.cut();
    await gone(line);
    await see(bubble);
    // one was read meanwhile: what stood there before is not said again
    pc.queue("pay", ["From the PC"]);
    pc.delayMs = 1_500;
    pc.off = false;
    await see(line);
    equal((await line.allTextContents()).join(), "Claude has not read this yet");
    pc.delayMs = 0;
    pc.queue("pay", all, true);
    await says("Claude has not read 2 messages yet");
  } },

  "nothing is said of what the device kept of the messages that wait, before the PC has told": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "working", since: Date.now() });
    const press = page.getByRole("button", { name: "Read now", exact: true }), line = page.getByRole("status").filter({ hasText: "has not read" }), bubble = page.getByRole("log").getByText("From the PC", { exact: true });
    const says = (words: string): Promise<void> => until(async () => (await line.allTextContents()).join() === words);
    pc.queue("pay", ["From the PC", "Run the tests too"], true);
    await open();
    await says("Claude has not read 2 messages yet");
    await written(page);
    pc.off = true;
    pc.cut();
    await page.reload();
    await see(bubble);
    await Bun.sleep(500);
    equal(await line.count() + await press.count(), 0);
    pc.off = false;
    await says("Claude has not read 2 messages yet");
    pc.delayMs = 1_500;
    await page.reload();
    await see(bubble);
    await Bun.sleep(300);
    equal(await line.count() + await press.count(), 0);
    pc.delayMs = 0;
    await says("Claude has not read 2 messages yet");
    await see(press);
  } },

  "a message that somebody took back at the terminal is told to who sent it, unless it was said with something else": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "working", since: Date.now() });
    await open();
    const line = page.getByRole("status").filter({ hasText: "has not read" }), missing = page.getByText("Not in the conversation."), turn = page.getByText(/its turn/), bubble = (words: string) => page.getByRole("log").getByText(words, { exact: true });
    const says = (words: string): Promise<void> => until(async () => (await line.allTextContents()).join() === words);
    // one is said with something more at once: there is nothing to tell
    await write(page, "And tag it");
    pc.queue("pay", ["Then push it", "And tag it"]);
    await says("Claude has not read 2 messages yet");
    pc.queue("pay", ["Then push it\nAnd tag it now"]);
    await says("Claude has not read this yet");
    await see(bubble("And tag it"));
    pc.queue("pay", ["Then push it\nAnd tag it"]);
    await gone(bubble("And tag it"));
    equal(await missing.count(), 0);
    // several are taken back and not said: who sent them is told of all at once, while the agent works on. Till then nothing is said of them
    await write(page, "Call it 2.1");
    await write(page, "And tell the others");
    pc.queue("pay", ["Call it 2.1", "And tell the others"]);
    await says("Claude has not read 2 messages yet");
    pc.queue("pay", []);
    await gone(line);
    await until(async () => { equal(await turn.count(), 0); return await missing.count() > 0; });
    equal(await missing.count(), 2);
    // they stay until all their lines are said with something else
    pc.say("pay", { type: "user", id: "like", at: Date.now(), text: "Call it 2.1 or 3", files: [] });
    await see(bubble("Call it 2.1 or 3"));
    await Bun.sleep(300);
    equal(await missing.count(), 2);
    pc.say("pay", { type: "user", id: "both", at: Date.now(), text: "Call it 2.1\nAnd tell the others", files: [] });
    await gone(missing);
  } },

  "a message says when it takes long and what it waits for, and the last of those that wait for the agent how many they are": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "working", since: Date.now() });
    await open();
    await see(box(page));
    const row = page.locator(".mine"), tells = (...all: string[]): Promise<void> => until(async () => JSON.stringify(await row.getByRole("status").allTextContents()) === JSON.stringify(all));
    pc.delayMs = 5_000;
    await write(page, "Fix it");
    await tells("");
    await write(page, "And this");
    // what has not left yet can be taken back
    await tells("Sending…", "Waits for the one before itCancel");
    pc.delayMs = 0;
    await tells("", "2 messages wait their turn");
    pc.say("pay", { type: "user", id: "fix", at: Date.now(), text: "Fix it", files: [] });
    await tells("Waits its turn");
    pc.say("pay", { type: "user", id: "this", at: Date.now(), text: "And this", files: [] });
    await gone(row);
  } },

  "an agent works no longer once its record says so, though its PC sees that later, and still does with an answer it may go on after": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const since = Date.now() - 60_000, over = (is: boolean): void => { pc.runs.set("pay", { over: is }); pc.change("pay", { chat: `${Math.random()}` }); };
    pc.another("pay", [{ type: "user", id: "ask", at: since, text: "Look into the refunds", files: [] }, { type: "tool", id: "look", at: since + 1_000, name: "Bash", summary: "make test", ok: true, detail: true }]);
    pc.change("pay", { status: "working", since });
    over(false);
    await open();
    const works = page.getByText("Working…"), stop = page.getByRole("button", { name: "Stop" }), ends = (id: string, text: string): void => pc.say("pay", { type: "text", id, at: Date.now(), text, ends: true });
    await see(works);
    await see(stop);
    ends("first", "Three were paid twice.");
    await see(page.getByText("Three were paid twice."));
    await Bun.sleep(300);
    await see(works);
    await see(stop);
    over(true);
    await gone(works);
    await gone(stop);
    // nobody has said a word, and yet it goes on
    over(false);
    await see(works);
    await see(stop);
    // that somebody stopped it any record tells
    pc.say("pay", { type: "note", id: "stop", at: Date.now(), text: "", of: "stop" });
    await gone(works);
    // a PC that says for longer that it works is right
    await see(works);
    // with a message that waits it goes on at once
    pc.say("pay", { type: "user", id: "again", at: Date.now(), text: "All but the last", files: [] });
    await write(page, "And tell them");
    await until(() => pc.typed.length === 1);
    await said(page, "Sent");
    pc.runs.set("pay", { over: true });
    ends("second", "Two are paid back.");
    await see(page.getByText("Two are paid back."));
    await Bun.sleep(300);
    await see(works);
  } },

  "a message refused for words in the terminal's line shows them, and takes their place once somebody says so": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.lines.set("pay", "half a thou");
    await open();
    await write(page, "Fix it");
    const row = page.locator(".mine", { hasText: "Fix it" });
    await see(row.locator("q", { hasText: "half a thou" }));
    await see(row.getByRole("link", { name: "See the terminal" }));
    deepEqual(pc.typed, []);
    // somebody went on with it meanwhile: that is another one to be asked about
    pc.lines.set("pay", "half a thought");
    await row.getByRole("button", { name: "Clear it and send" }).tap();
    await see(row.locator("q", { hasText: "half a thought" }));
    deepEqual(pc.typed, []);
    await row.getByRole("button", { name: "Clear it and send" }).tap();
    await until(() => pc.typed.length === 2);
    deepEqual(pc.typed, ["pay clears half a thought", "pay gets Fix it"]);
  } },

  "what a stop in another tab gave back goes from the line of the agent only once somebody here says so": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "working" });
    pc.back.push({ request: crypto.randomUUID(), text: "Theirs" });
    await open();
    const other = await page.context().newPage();
    await other.goto(page.url());
    await see(box(other));
    await page.getByRole("button", { name: "Stop" }).tap();
    await until(async () => await box(page).inputValue() === "Theirs");
    // that tab may not have taken those words into its box yet, as while somebody composes there
    const before = pc.typed.length;
    await write(other, "Mine");
    const clears = other.locator(".mine", { hasText: "Mine" }).getByRole("button", { name: "Clear it and send" });
    await see(clears);
    deepEqual(pc.typed.slice(before), []);
    await clears.tap();
    await until(() => pc.typed.length === before + 2);
    deepEqual(pc.typed.slice(before), ["pay clears Theirs", "pay gets Mine"]);
  } },

  "what a stop gave back goes from the box also once the page was loaded again": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "working" });
    pc.back.push({ request: crypto.randomUUID(), text: "Theirs" });
    await open();
    await page.getByRole("button", { name: "Stop" }).tap();
    await until(async () => await box(page).inputValue() === "Theirs");
    const before = pc.typed.length;
    await page.reload();
    await until(async () => await box(page).inputValue() === "Theirs");
    await page.getByRole("button", { name: "Send", exact: true }).tap();
    await until(() => pc.typed.length === before + 2);
    deepEqual(pc.typed.slice(before), ["pay clears Theirs", "pay gets Theirs"]);
  } },

  "what a stop gives back is in the box again with its files, before what was begun since": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "working" });
    pc.onMessage = (_, { request, text, files }) => { pc.back.push({ request, text: [text, ...files].join("\n") }); };
    await open();
    await write(page, "The first one");
    await until(() => pc.typed.length === 1);
    await box(page).fill("And this");
    await page.locator("input[type=file]").setInputFiles({ name: "shot.png", mimeType: "image/png", buffer: Buffer.from("12345") });
    await page.getByRole("button", { name: "Send", exact: true }).tap();
    await until(() => pc.typed.length === 2);
    // and one from another device
    pc.back.push({ request: crypto.randomUUID(), text: "Theirs" });
    await Bun.sleep(1_000);
    pc.delayMs = 1_000;
    await page.getByRole("button", { name: "Stop" }).tap();
    // begun while it stops, with a syllable that is still being put together. Only Chromium lets a test do so
    const keys = page.context().browser()!.browserType().name() === "chromium" ? await page.context().newCDPSession(page) : null;
    await box(page).tap();
    await page.keyboard.type("Or ");
    if (keys) await keys.send("Input.imeSetComposition", { text: "한", selectionStart: 1, selectionEnd: 1 }); else await page.keyboard.type("한");
    await until(async () => await box(page).inputValue() === "The first one\nAnd this\nTheirs\nOr 한");
    await page.keyboard.type("글");
    equal(await box(page).inputValue(), "The first one\nAnd this\nTheirs\nOr 한글");
    await see(page.locator("form").getByText("shot.png"));
    equal(await page.locator(".mine", { hasText: "The first one" }).count(), 0);
    // a second one, that gives nothing back, leaves them theirs, also for what is sent before that is known. With words in the box it is Escape
    pc.change("pay", { status: "working" });
    await see(page.getByText("Working…").first());
    await box(page).press("Escape");
    await Bun.sleep(1_000);
    pc.delayMs = 0;
    await page.getByRole("button", { name: "Send", exact: true }).tap();
    await until(() => pc.typed.length === 6);
    deepEqual(pc.typed.slice(2), ["pay stops", "pay stops", "pay clears The first one And this\n/shop/.ovis/shot.png Theirs", "pay gets The first one\nAnd this\nTheirs\nOr 한글 /shop/.ovis/shot.png"]);
  } },

  "words of a stop whose answer was lost are not taken out of the terminal before somebody saw them": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "working" });
    pc.back.push({ request: crypto.randomUUID(), text: "Theirs" });
    await open();
    // the connection ends, and what is written while it stops goes only with the next one
    pc.loseNext = 1;
    pc.delayMs = 1_500;
    await page.getByRole("button", { name: "Stop" }).tap();
    await write(page, "At once");
    await Bun.sleep(300);
    pc.off = true;
    await write(page, "Another one");
    await until(() => pc.loseNext === 0);
    await Bun.sleep(300);
    pc.delayMs = 0;
    pc.off = false;
    for (const text of ["At once", "Another one"]) await see(page.locator(".mine", { hasText: text }).locator("q", { hasText: "Theirs" }));
    deepEqual(pc.typed, ["pay stops"]);
  } },

  "what was said in a long turn stands where it was said, and never comes back at the end": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const step = (n: number): Entry => ({ type: "tool", id: `step${n}`, at: Date.now(), name: "Bash", summary: `Step ${n}`, ok: true, detail: true });
    pc.chats.set("pay", talk({ type: "user", text: "Go through all of it" }, ...Array.from({ length: 80 }, (_, i) => ({ type: "text" as const, text: `Part ${i}.` }))));
    pc.change("pay", { status: "working" });
    let steps = 0;
    // it comes to each of them after a while, and goes on for longer than a page; to these two not yet
    const last = ["Not yet", "Nor to this"];
    pc.onMessage = (pane, { text }) => {
      if (!last.includes(text)) setTimeout(() => pc.say(pane, { type: "user", id: text, at: Date.now(), text, files: [] }, ...Array.from({ length: 24 }, () => step(++steps))), 100);
    };
    await open();
    for (let n = 1; n <= 5; n++) { await write(page, `Word ${n}`); await until(() => steps === 24 * n); }
    await write(page, "Not yet");
    const waits = page.locator(".mine");
    const alone = async (): Promise<void> => { await see(page.locator(".mine", { hasText: "Not yet" })); await until(async () => await waits.count() === 1); };
    await alone();
    await page.reload();
    await alone();
    // one that it comes to while nobody looks stands further up than what is read then: the record is read back to there, and tells it from the one that waits
    await write(page, "Nor to this");
    await until(async () => await waits.count() === 2);
    // the device keeps one page of a chat, and what goes on after that only while no more of it was read
    pc.say("pay", { type: "text", id: "more", at: Date.now(), text: "Still at it." });
    await see(page.getByText("Still at it."));
    await Bun.sleep(300);
    await page.goto("about:blank");
    pc.say("pay", { type: "user", id: "unseen", at: Date.now(), text: "Not yet", files: [] }, ...Array.from({ length: 120 }, (_, i): Entry => ({ type: "text", id: `on${i}`, at: Date.now(), text: `On ${i}.` })));
    await open();
    await see(page.locator(".mine", { hasText: "Nor to this" }));
    await until(async () => await waits.count() === 1);
    pc.say("pay", { type: "user", id: "last", at: Date.now(), text: "Nor to this", files: [] });
    await until(async () => await waits.count() === 0);
    for (const status of ["done", "working"] as const) { pc.change("pay", { status }); await Bun.sleep(300); equal(await waits.count(), 0); }
    await page.reload();
    await see(page.getByText("Nor to this"));
    equal(await waits.count(), 0);
  } },

  "a file that is too large says so where it is chosen, and those beside it go": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open();
    await see(box(page));
    // made there, as that many bytes take long on the way into a browser
    await page.evaluate(`(() => { const picker = document.querySelector("input[type=file]"), all = new DataTransfer(); for (const [name, size] of [["whole.mov", 33 * 2 ** 20], ["half.mov", 16]]) all.items.add(new File([new Uint8Array(size)], name, { type: "video/quicktime" })); picker.files = all.files; picker.dispatchEvent(new Event("change", { bubbles: true })); })()`);
    const why = page.getByText("Too large to attach: whole.mov (33 MB). A file can have 32 MB.");
    await see(why);
    await write(page, "Look at this");
    await until(() => pc.typed.length === 1);
    deepEqual([pc.typed, pc.uploads], [["pay gets Look at this /shop/.ovis/half.mov"], [{ name: "half.mov", size: 16 }]]);
    await gone(why);
  } },

  "a store of the device that never ends a write holds up no message, no chat and no start of these screens": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open();
    await see(page.getByText("원인은 재시도였습니다."));
    await blocks(page);
    await page.locator("input[type=file]").setInputFiles({ name: "report.pdf", mimeType: "application/pdf", buffer: Buffer.alloc(16) });
    await write(page, "Look at this");
    await write(page, "And tell me");
    await until(() => pc.typed.length === 2);
    deepEqual(pc.typed, ["pay gets Look at this /shop/.ovis/report.pdf", "pay gets And tell me"]);
    pc.say("pay", { type: "text", id: "news", at: Date.now(), text: "It says nothing." });
    await see(page.getByText("It says nothing."));
    // the PC says so in its log, and once for all that waited
    deepEqual(pc.late, [{ what: "store", ms: 3_000 }]);
    // another window starts without it
    const other = await page.context().newPage();
    await other.goto(page.url());
    await see(other.getByText("It says nothing."));
    await other.close();
    // and once it goes on all is there, and nothing goes twice
    await letsGo(page);
    await write(page, "And then rest");
    await until(() => pc.typed.length === 3);
    // it went before the device had written it down, as those before it were late
    await holds(page, "sent:", "And then rest");
    await page.reload();
    await see(page.locator(".mine", { hasText: "And then rest" }));
    await Bun.sleep(500);
    equal(pc.typed.length, 3);
  } },

  "a message that waits is taken back in another window for good, however late the store had it": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open();
    await see(box(page));
    const other = await page.context().newPage(), mine = (on: Page): Locator => on.locator(".mine", { hasText: "take me back" });
    await other.goto(page.url());
    await see(box(other));
    await other.evaluate(`localStorage["ovis:reply-comments:pay"] = JSON.stringify([{ id: "one", quote: "a word", comment: "This one" }])`);
    await see(page.getByRole("button", { name: /1 comment / }));
    pc.off = true;
    pc.cut();
    await blocks(other);
    await write(page, "take me back");
    await see(mine(page).getByText("No connection. Goes out as soon as there is one."));
    await letsGo(other);
    // written down with its comment, which goes with no other one from then on
    await until(() => page.evaluate<boolean>("localStorage.getItem('ovis:reply-comments:pay') === null"));
    await mine(other).getByRole("button", { name: "Cancel" }).tap();
    await gone(mine(page));
    pc.off = false;
    await write(page, "but not this");
    await until(() => pc.typed.length > 0);
    await Bun.sleep(300);
    deepEqual(pc.typed, ["pay gets but not this"]);
  } },

  "a message that the store tells of only after the start stands before one that went meanwhile, which nobody takes back": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open();
    await see(box(page));
    const at = page.url(), other = await page.context().newPage(), mine = (words: string): Locator => page.locator(".mine", { hasText: words }), cancel = (words: string): Locator => mine(words).getByRole("button", { name: "Cancel" });
    await other.goto(new URL("/v1/load", at).href);
    pc.off = true;
    pc.cut();
    await write(page, "before");
    await see(cancel("before"));
    // that page is gone before its PC is back
    await page.goto("about:blank");
    pc.off = false;
    await blocks(other);
    pc.delayMs = 5_000;
    await page.goto(at);
    await write(page, "meanwhile");
    await see(mine("meanwhile").getByText("Sending…"));
    // it can be taken back until it goes
    await gone(cancel("meanwhile"));
    await letsGo(other);
    await see(mine("before").getByText("Waits for the one before it"));
    await see(cancel("before"));
    equal(await cancel("meanwhile").count(), 0);
    pc.delayMs = 0;
    for (const n of [1, 2]) await until(() => pc.typed.length >= n);
    deepEqual(pc.typed, ["pay gets meanwhile", "pay gets before"]);
  } },

  "a file opens while the store is late, and nobody writes over what they wrote in it before": { async walk({ page, open }) {
    await open("/next/pane/pay/file/README.md");
    const other = await page.context().newPage(), field = page.getByRole("textbox", { name: "README.md" }), edit = page.getByRole("button", { name: "Edit", exact: true });
    await edit.tap();
    await field.fill("the work of an hour");
    await written(page);
    await blocks(other);
    await page.reload();
    await see(page.getByText("결제를 받는 서버입니다"));
    equal(await edit.count(), 0);
    await letsGo(other);
    await see(field);
    equal(await field.inputValue(), "the work of an hour");
  } },

  // a private window of WebKit, as in these ways, keeps no file
  "a file that was chosen before the start stands in the box with one that was chosen before the store said so": { on: "chromium", async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open();
    const other = await page.context().newPage(), picks = (name: string): Promise<void> => page.locator("input[type=file]").setInputFiles({ name, mimeType: "application/pdf", buffer: Buffer.from(name) }), chips = page.locator(".composer form li");
    await picks("first.pdf");
    await written(page);
    await blocks(other);
    await page.reload();
    await picks("second.pdf");
    await see(page.getByText("second.pdf"));
    await letsGo(other);
    await until(async () => (await chips.allTextContents()).join() === "first.pdf,second.pdf");
    await written(page);
    await page.reload();
    await until(async () => (await chips.allTextContents()).join() === "first.pdf,second.pdf");
  } },

  "a file that was chosen before the start stays kept where another one goes before the store said so": { on: "chromium", async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open();
    const other = await page.context().newPage(), picks = (name: string): Promise<void> => page.locator("input[type=file]").setInputFiles({ name, mimeType: "application/pdf", buffer: Buffer.from(name) }), chips = page.locator(".composer form li");
    await picks("first.pdf");
    await written(page);
    await blocks(other);
    await page.reload();
    await picks("second.pdf");
    await write(page, "Read it");
    await until(() => pc.typed.length === 1);
    await letsGo(other);
    await until(async () => (await chips.allTextContents()).join() === "first.pdf");
    await written(page);
    await page.reload();
    await until(async () => (await chips.allTextContents()).join() === "first.pdf");
    deepEqual(pc.typed, ["pay gets Read it /shop/.ovis/second.pdf"]);
  } },

  "words from before a PC said what it runs come into their box also where the store tells of them late": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open();
    await written(page);
    await box(page).fill("this");
    const other = await page.context().newPage();
    await other.goto(new URL("/v1/load", page.url()).href);
    // by its pane alone, and with words of its own, as where the old client could not take them
    await other.evaluate(`new Promise((done) => { indexedDB.open("ovis-next").onsuccess = ({ target }) => { const all = target.result.transaction("kept", "readwrite"); all.objectStore("kept").put({ files: [], text: "from long ago" }, "draft:|pay"); all.oncomplete = () => done(null); }; })`);
    await blocks(other);
    await page.reload();
    await see(box(page));
    await Bun.sleep(3_500);
    equal(await box(page).inputValue(), "this");
    await letsGo(other);
    await until(async () => await box(page).inputValue() === "from long ago\n\nthis");
  } },

  "words that are typed before the store said so stand in the box with an answer that was begun before the start": { async walk({ page, pc, open }) {
    await open();
    const other = await page.context().newPage();
    await box(page).fill("an old answer");
    await written(page);
    pc.gone("question:q1");
    await blocks(other);
    await page.reload();
    await box(page).fill("new words");
    await letsGo(other);
    await until(async () => await box(page).inputValue() === "an old answer\n\nnew words");
    await page.getByRole("button", { name: "Send", exact: true }).tap();
    await until(() => pc.typed.length === 1);
    deepEqual(pc.typed, ["pay gets an old answer\n\nnew words"]);
  } },

  // a private window of WebKit, as in these ways, writes no file down
  "a message whose words went after its files is not taken back, though the store tells of it as it was before": { on: "chromium", async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open();
    const { promise, resolve } = Promise.withResolvers<boolean>(), other = await page.context().newPage(), mine = page.locator(".mine", { hasText: "read this" }), cancel = mine.getByRole("button", { name: "Cancel" });
    pc.takes = () => promise;
    await page.locator("input[type=file]").setInputFiles({ name: "report.pdf", mimeType: "application/pdf", buffer: Buffer.alloc(16) });
    await write(page, "read this");
    await see(cancel);
    await blocks(other);
    // another window keeps something: this one reads all of it once more, when the store lets it
    await other.evaluate(`new BroadcastChannel("ovis-next").postMessage("sent:other")`);
    const went = page.waitForRequest(/\/message$/);
    pc.delayMs = 2_500;
    resolve(true);
    await went;
    await gone(cancel);
    await letsGo(other);
    await Bun.sleep(1_000);
    equal(pc.typed.length, 0);
    equal(await cancel.count(), 0);
    await see(mine.getByText("Sending…"));
    await until(() => pc.typed.length === 1);
    await gone(mine.getByText("Sending…"));
    deepEqual(pc.typed, ["pay gets read this /shop/.ovis/report.pdf"]);
  } },

  "a message that waited since the last visit goes also where the store of the device opens late": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open();
    await see(box(page));
    pc.off = true;
    pc.cut();
    await write(page, "later");
    await see(page.getByText("No connection. Goes out as soon as there is one."));
    await page.addInitScript(`{ const { open } = IDBFactory.prototype; IDBFactory.prototype.open = function (...of) { const asked = open.apply(this, of); return Object.defineProperty(asked, "onsuccess", { set(then) { asked.addEventListener("success", () => setTimeout(then, 4_000)); } }); }; }`);
    // that page is gone before its PC is back
    const at = page.url();
    await page.goto("about:blank");
    pc.off = false;
    await page.goto(at);
    await see(box(page));
    equal(pc.typed.length, 0);
    await until(() => pc.typed.length === 1);
    await see(page.locator(".mine", { hasText: "later" }));
    deepEqual(pc.typed, ["pay gets later"]);
  } },

  "a file is in the page once it is chosen: what becomes of it where it came from changes nothing": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open();
    const folder = mkdtempSync(`${tmpdir()}/ovis-way-`), at = `${folder}/notes.txt`;
    try {
      writeFileSync(at, "as it was");
      await page.locator("input[type=file]").setInputFiles(at);
      await see(page.getByRole("button", { name: "Remove notes.txt" }));
      await gone(page.locator(".composer li .animate-spin"));
      rmSync(at);
      await write(page, "Read this");
      await until(() => pc.typed.length === 1);
      deepEqual([pc.typed, pc.uploads], [["pay gets Read this /shop/.ovis/notes.txt"], [{ name: "notes.txt", size: 9 }]]);
    } finally { rmSync(folder, { recursive: true }); }
  } },

  "a message waits for a file that is still read, goes without it once that is taken away, and says which one could not be read": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await page.addInitScript(sleepy);
    await open();
    const picker = page.locator("input[type=file]"), file = (name: string): { name: string; mimeType: string; buffer: Buffer } => ({ name, mimeType: "text/plain", buffer: Buffer.from(name) });
    const without = page.getByText("Left out, as it could not be read: gone.txt"), waits = page.getByText("Goes once its files are read"), awake = page.getByRole("button", { name: "Remove asleep.txt" });
    await picker.setInputFiles([file("a.txt"), file("gone.txt"), file("asleep.txt"), file("b.txt")]);
    await see(without);
    // whoever could read that sends without it
    await Bun.sleep(1_100);
    await write(page, "Read these");
    await see(waits);
    equal(await without.count(), 0);
    // whoever writes on has not finished, nor who adds a file
    await picker.setInputFiles(file("c.txt"));
    await gone(waits);
    await page.getByRole("button", { name: "Remove c.txt" }).tap();
    await box(page).fill("Read these two");
    await page.getByRole("button", { name: "Send", exact: true }).tap();
    await see(waits);
    equal(pc.typed.length, 0);
    await awake.tap();
    await until(() => pc.typed.length === 1);
    deepEqual(pc.typed, ["pay gets Read these two /shop/.ovis/a.txt /shop/.ovis/b.txt"]);
    equal(await box(page).inputValue(), "");
    // of one that could not be read only after the press it is said until somebody has read it
    await picker.setInputFiles([file("asleep.txt"), file("gone.txt")]);
    await write(page, "And tell me");
    await see(waits);
    await awake.tap();
    await until(() => pc.typed.length === 2);
    equal(pc.typed[1], "pay gets And tell me");
    await see(without);
    await page.getByRole("button", { name: "Remove gone.txt" }).tap();
    await gone(without);
  } },

  "a message goes on waiting for its file whatever comes up elsewhere, and takes along no comment that was written since": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await page.addInitScript(sleepy);
    await open();
    const other = await page.context().newPage(), waits = page.getByText("Goes once its files are read"), comment = page.getByRole("button", { name: /1 comment / });
    await other.goto(new URL("/next/pane/export", page.url()).href);
    await see(box(other));
    // the words first, so that the file is chosen for a box that has some
    await box(page).fill("Look at this");
    await page.locator("input[type=file]").setInputFiles({ name: "slow.txt", mimeType: "text/plain", buffer: Buffer.from("slow") });
    await page.getByRole("button", { name: "Send", exact: true }).tap();
    await see(waits);
    await box(other).fill("words for another pane");
    await other.evaluate(`localStorage["ovis:reply-comments:pay"] = JSON.stringify([{ id: "late", quote: "a word", comment: "Not yet" }])`);
    await see(comment);
    equal(await waits.count(), 1);
    await page.evaluate("wake()");
    await until(() => pc.typed.length === 1);
    deepEqual(pc.typed, ["pay gets Look at this /shop/.ovis/slow.txt"]);
    equal(await box(page).inputValue(), "");
    await see(comment);
  } },

  "a message that waits for its file goes also while somebody looks elsewhere, but with nothing that came into the box from there": { size: { width: 1280, height: 800 }, async walk({ page, pc, open }) {
    await page.addInitScript(sleepy);
    await elsewhere(page, open);
    await page.locator("a[href$='/pane/export']").first().click();
    const waits = page.getByText("Goes once its files are read"), mine = page.locator(".mine", { hasText: "before" }), picks = (name: string): Promise<void> => page.locator("input[type=file]").setInputFiles({ name, mimeType: "text/plain", buffer: Buffer.from(name) });
    await see(box(page));
    await picks("slow.txt");
    await write(page, "Read this");
    await see(waits);
    await page.locator("a[href$='/pane/count']").first().click();
    await see(page.getByRole("heading", { name: "재고 세기" }));
    equal(pc.typed.length, 0);
    await page.evaluate("wake()");
    await until(() => pc.typed.length === 1);
    deepEqual(pc.typed, ["export gets Read this /shop/.ovis/slow.txt"]);
    await page.locator("a[href$='/pane/export']").first().click();
    await gone(page.getByRole("heading", { name: "재고 세기" }));
    equal(await box(page).inputValue(), "");
    equal(await page.locator(".composer form li").count(), 0);
    // what is taken back stands behind what waits, which somebody has to look at anew then
    pc.off = true;
    pc.cut();
    await write(page, "before");
    await see(mine.getByRole("button", { name: "Cancel" }));
    await picks("slow 2.txt");
    await write(page, "after");
    await see(waits);
    await mine.getByRole("button", { name: "Cancel" }).click();
    await gone(waits);
    pc.off = false;
    await page.evaluate("wake()");
    await gone(page.locator(".composer li .animate-spin"));
    await Bun.sleep(500);
    deepEqual([await box(page).inputValue(), pc.typed.length], ["after\nbefore", 1]);
    await page.getByRole("button", { name: "Send", exact: true }).tap();
    await until(() => pc.typed.length === 2);
    equal(pc.typed[1], "export gets after\nbefore /shop/.ovis/slow 2.txt");
  } },

  "a photo that the browser never finishes drawing is taken back at once, or goes as it is but for the place it was taken at": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await page.addInitScript("HTMLCanvasElement.prototype.toBlob = () => {}");
    await open();
    const plain = Buffer.from(await page.evaluate<string>(`(() => { const canvas = document.createElement("canvas"); canvas.width = 24; canvas.height = 8; return canvas.toDataURL("image/jpeg").split(",")[1]; })()`), "base64");
    // held upright, and with its place
    const told = Buffer.concat([Buffer.from("Exif\0\0MM\0*\0\0\0\x08\0\x01\x01\x12\0\x03\0\0\0\x01\0\x06\0\0\0\0\0\0", "latin1"), Buffer.from("taken at 37.5665 N")]), photo = Buffer.concat([plain.subarray(0, 2), Buffer.from([0xff, 0xe1, 0, told.length + 2]), told, plain.subarray(2)]);
    const picks = (): Promise<void> => page.locator("input[type=file]").setInputFiles({ name: "photo.jpg", mimeType: "image/jpeg", buffer: photo }), mine = (words: string): Locator => page.locator(".mine", { hasText: words }), cancel = (words: string): Locator => mine(words).getByRole("button", { name: "Cancel" });
    await picks();
    await write(page, "Look at this");
    await write(page, "And tell me");
    await see(mine("And tell me").getByText("Waits for the one before it"));
    await see(cancel("And tell me"));
    await cancel("Look at this").tap();
    // what came after it goes at once
    await until(() => pc.typed.length === 1);
    equal(await box(page).inputValue(), "Look at this");
    await see(page.getByRole("button", { name: "Remove photo.jpg" }));
    await page.getByRole("button", { name: "Send", exact: true }).tap();
    // so long it may take
    await Bun.sleep(6_000);
    await until(() => pc.typed.length === 2);
    deepEqual([pc.typed, pc.uploads.length], [["pay gets And tell me", "pay gets Look at this /shop/.ovis/photo.jpg"], 1]);
    ok(!pc.uploaded.includes("taken at"));
    equal(await page.evaluate<string>(sizeOf(pc.uploaded)), "8 x 24");
    deepEqual(pc.late, [{ what: "draw", ms: 10_000 }]);
  } },

  "a photo goes as a JPEG of a size to look at, without the place it was taken at, and several pictures have numbers": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open();
    const plain = Buffer.from(await page.evaluate<string>(`(() => { const canvas = document.createElement("canvas"); canvas.width = 3000; canvas.height = 1500; canvas.getContext("2d").fillRect(0, 0, 3000, 1500); return canvas.toDataURL("image/jpeg").split(",")[1]; })()`), "base64");
    const told = Buffer.from("Exif\0\0taken at 37.5665 N"), photo = Buffer.concat([plain.subarray(0, 2), Buffer.from([0xff, 0xe1, 0, told.length + 2]), told, plain.subarray(2)]);
    const picker = page.locator("input[type=file]"), number = (n: number): Locator => page.getByText(`Image ${n}`, { exact: true });
    await picker.setInputFiles({ name: "shot.png", mimeType: "image/png", buffer: Buffer.from("12345") });
    await see(page.getByText("shot.png"));
    equal(await number(1).count(), 0);
    // what an iPhone calls so; that it can be drawn is up to the browser
    await picker.setInputFiles([{ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("notes") }, { name: "IMG_2034.HEIC", mimeType: "image/heic", buffer: photo }]);
    for (const [n, name] of [[1, "shot.png"], [2, "IMG_2034.HEIC"]] as const) await see(page.locator("li").filter({ has: number(n) }).filter({ hasText: name }));
    await write(page, "Look");
    await until(() => pc.typed.length === 1);
    deepEqual(pc.typed, ["pay gets Look Image 1: /shop/.ovis/shot.png /shop/.ovis/notes.txt Image 2: /shop/.ovis/IMG_2034.jpg"]);
    ok(!pc.uploaded.includes("taken at"));
    equal(await page.evaluate<string>(sizeOf(pc.uploaded)), "2048 x 1024");
    // Android may say neither that it is one nor how it is called
    await picker.setInputFiles({ name: "image:1234", mimeType: "application/octet-stream", buffer: photo });
    await write(page, "And this");
    await until(() => pc.typed.length === 2);
    deepEqual([pc.typed[1], pc.uploaded.includes("taken at")], ["pay gets And this /shop/.ovis/image:1234.jpg", false]);
    // one that this browser cannot draw goes with all that is in it: that is said before it goes, also where Send was pressed first
    await page.evaluate(sleepy);
    await picker.setInputFiles({ name: "slow.HEIC", mimeType: "", buffer: told });
    await write(page, "And that");
    await see(page.getByText("Goes once its files are read"));
    await page.evaluate("wake()");
    await see(page.getByText("Goes unchanged, as this browser cannot turn HEIC into JPEG: slow.HEIC."));
    equal(pc.typed.length, 2);
    await page.getByRole("button", { name: "Send", exact: true }).tap();
    await until(() => pc.typed.length === 3);
    equal(pc.typed[2], "pay gets And that /shop/.ovis/slow.HEIC");
    await picker.setInputFiles({ name: "IMG_2035.HEIC", mimeType: "", buffer: told });
    const same = page.getByText("Goes unchanged, as this browser cannot turn HEIC into JPEG: IMG_2035.HEIC. The place a photo was taken at may still be in it.");
    await see(same);
    await page.getByRole("button", { name: "Remove IMG_2035.HEIC" }).tap();
    await gone(same);
  } },

  "one ~ is written and two strike out, wherever an answer has them, also while it comes in": { async walk({ page, pc, open }) {
    const said = [
      "## 3~6개를 300~800줄", "PR은 3~6개를 300~800줄로 묶고 ~~하나씩~~ 올려요.", "- 1~2일, **3~4일**, 5~6일", "| 언제 | 얼마 |\n| --- | --- |\n| 3~6시 | 10~20줄, ~~30줄~~ |", "> 平日は 9~18時、土曜は 10~15時です。", "It took ~5 s and then ~3 s, in ~/shop~ or so.",
    ];
    const chat = page.getByRole("log"), struck = (): Promise<string[]> => chat.locator("del, s").allTextContents();
    await page.addInitScript(() => { Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => { (globalThis as { took?: string }).took = text; } } }); });
    pc.another("count", talk({ type: "user", text: "How much is in one?" }, { type: "text", text: said.join("\n\n") }));
    await open("/next/pane/count");
    await see(chat.getByRole("heading", { name: "3~6개를 300~800줄", exact: true }));
    for (const words of ["PR은 3~6개를 300~800줄로 묶고 하나씩 올려요.", "1~2일, 3~4일, 5~6일", "平日は 9~18時、土曜は 10~15時です。", "It took ~5 s and then ~3 s, in ~/shop~ or so."]) await see(chat.getByText(words, { exact: true }).first());
    await see(chat.getByRole("cell", { name: "3~6시", exact: true }));
    deepEqual(await struck(), ["하나씩", "30줄"]);
    await chat.getByRole("button", { name: "Copy as plain text" }).last().press("Enter");
    await until(() => page.evaluate(() => (globalThis as { took?: string }).took?.includes("PR은 3~6개를 300~800줄로") ?? false));
    // and so while it is written
    pc.gone("question:q1");
    pc.change("pay", { status: "working" });
    await open("/next/pane/pay");
    await see(page.getByText("원인은 재시도였습니다."));
    pc.writes("pay", "모두 3~6개를 300~800줄");
    await see(chat.getByText("모두 3~6개를 300~800줄"));
    deepEqual(await struck(), []);
  } },

  "what a newer PC tells in words of its own stands in the list and the chat, and its question is answered in the terminal": { async walk({ page, pc, open }) {
    const newer = (what: object): never => what as never;
    pc.change("count", newer({ status: "dancing", finish: "danced" }));
    pc.put(newer({ ...pc.entities.get("pc"), pins: [{ kind: "file", id: "f" }] }), newer({ kind: "question", id: "loud", pane: "count", asked: Date.now(), text: "How loud?", about: null, options: { from: 0, to: 10 }, many: false, write: true }));
    pc.another("count", [newer({ type: "sound", id: "s", at: Date.now() }), ...talk({ type: "text", text: "Counted." })]);
    await open("/next");
    await page.getByRole("link", { name: /재고 세기/ }).first().tap();
    for (const words of ["Counted.", "This version of Ovis cannot show this entry. See the terminal.", "How loud?", "Ovis cannot read this dialog. Answer it in the terminal."]) await see(page.getByText(words));
    equal(await page.getByRole("button", { name: "Send answer" }).count(), 0);
  } },

  "many files stand in one row on a phone, the last one in sight, and the way to send stays where it is": { size: { width: 360, height: 480 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open();
    const many = (n: number, from = 0) => Array.from({ length: n }, (_, i) => ({ name: `Screenshot of the till ${from + i}.png`, mimeType: "image/png", buffer: Buffer.from("12345") }));
    const picker = page.locator("input[type=file]"), rows = page.locator("li").filter({ hasText: "Screenshot of the till" }), send = page.getByRole("button", { name: "Send", exact: true });
    const seen = (one: Locator): Promise<boolean> => one.evaluate((it) => { const { left, right, top, bottom } = (it as unknown as { getBoundingClientRect(): { left: number; right: number; top: number; bottom: number } }).getBoundingClientRect(), view = globalThis as unknown as { innerWidth: number; innerHeight: number }; return left >= 0 && top >= 0 && right <= view.innerWidth && bottom <= view.innerHeight; });
    await picker.setInputFiles(many(2));
    await until(async () => await rows.count() === 2);
    const before = (await send.boundingBox())!;
    await picker.setInputFiles(many(18, 2));
    await until(async () => await rows.count() === 20);
    deepEqual(await send.boundingBox(), before);
    // read, they are drawn anew
    await gone(page.locator(".composer li .animate-spin"));
    ok(await seen(send));
    equal(new Set(await rows.evaluateAll((all) => all.map((one) => (one as unknown as { offsetTop: number }).offsetTop))).size, 1);
    await until(() => seen(rows.last()));
    // the first one is a swipe away, and can be taken out there
    await page.getByRole("button", { name: "Remove Screenshot of the till 0.png" }).tap();
    await until(async () => await rows.count() === 19);
    await write(page, "Look");
    await until(() => pc.typed.length === 1);
    equal(pc.uploads.length, 19);
    // also where they are the first pictures of all, and their names are short
    await page.reload();
    await picker.setInputFiles(Array.from({ length: 12 }, (_, i) => ({ name: `a${i}.png`, mimeType: "image/png", buffer: Buffer.from("12345") })));
    const short = page.locator("form li").filter({ hasText: /a\d+\.png/ });
    await until(async () => await short.locator("img").count() === 12);
    await until(() => seen(short.last()));
  } },

  "many files take a part of a PC's window, or of a low pane, and the way to send stays in sight": { size: { width: 1200, height: 600 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open("/next/pane/pay");
    await page.locator("input[type=file]").first().setInputFiles(Array.from({ length: 60 }, (_, i) => ({ name: `Screenshot of the till ${i}.png`, mimeType: "image/png", buffer: Buffer.from("12345") })));
    const rows = page.locator("li").filter({ hasText: "Screenshot of the till" });
    await until(async () => await rows.count() === 60);
    const send = (await page.getByRole("button", { name: "Send", exact: true }).first().boundingBox())!, list = (await rows.first().locator("xpath=..").boundingBox())!;
    ok(send.y + send.height <= 600 && list.height <= 181 && list.y >= 0, JSON.stringify([send, list]));
    pc.gone("tab:pay-tab", "tab:export-tab");
    pc.put({ kind: "workspace", id: "checkout", name: "checkout-api", panes: ["pay", "export"], tabs: ["both-tab"] }, { kind: "tab", id: "both-tab", name: "Both", shape: { split: "down", share: 0.5, first: { pane: "pay" }, second: { pane: "export" } }, alone: null });
    const part = page.getByRole("region", { name: "결제 중복 막기", exact: true });
    await see(page.getByRole("region").nth(1));
    await until(async () => { const pane = (await part.boundingBox())!; return pane.height < 320 && await part.locator("form li").count() === 60; });
    const pane = (await part.boundingBox())!, low = (await part.getByRole("button", { name: "Send", exact: true }).boundingBox())!, files = (await part.locator("form ul").first().boundingBox())!;
    ok(low.y + low.height <= pane.y + pane.height && files.y >= pane.y && files.height >= 40, JSON.stringify([pane, low, files]));
  } },

  "a picture somebody sent stands over their words, in its room before it is there, and a press makes it large": { async walk({ page, pc, open }) {
    const sent = (name: string): string => `/home/me/shop/.ovis/${name}`;
    let come = (): void => {};
    pc.reading = new Promise((done) => { come = done; });
    for (const name of ["2a1b2c3d-door.svg", "3a1b2c3d-one.svg"]) pc.files.set(sent(name), '<svg xmlns="http://www.w3.org/2000/svg" width="900" height="300"/>');
    await open("/next/pane/count");
    pc.another("count", talk({ type: "user", text: `And this?\n${sent("3a1b2c3d-one.svg")}` }, { type: "text", text: "Neither." },
      { type: "user", text: `Which one?\nImage 1: ${sent("0a1b2c3d-till.HEIC")}\n${sent("1a1b2c3d-notes.txt")}\nImage 2: ${sent("2a1b2c3d-door.svg")}` }, { type: "text", text: "The left one." },
      { type: "user", text: `/review ${sent("2a1b2c3d-door.svg")}` }));
    const chat = page.getByRole("log"), pictures = ["one.svg", "Image 2: door.svg"].map((name) => chat.getByRole("button", { name, exact: true }));
    // one that the browser cannot draw has its room and its number too, and leads to the file as any other
    const all = [chat.getByText("Neither.", { exact: true }), chat.getByText("Which one?", { exact: true }), ...["Image 1: till.HEIC", "notes.txt"].map((name) => chat.getByRole("link", { name, exact: true })), ...pictures];
    for (const one of all) await see(one);
    // these are words, and not a file alone
    await see(chat.getByText("/review /home/me/shop/.ovis"));
    const places = async (): Promise<number[]> => Promise.all(all.map(async (one) => (await one.boundingBox())!.y)), before = await places();
    come();
    for (const one of pictures) await until(() => one.locator("img").evaluate((image) => { const { naturalWidth, clientHeight } = image as unknown as { naturalWidth: number; clientHeight: number }; return naturalWidth === 900 && clientHeight === 142; }));
    deepEqual(await places(), before);
    await pictures[1]!.tap();
    await see(page.getByRole("dialog", { name: "Image 2: door.svg" }));
  } },

  "a picture that was sent from today's screens is drawn, and one without words has no bubble beside it": { async walk({ page, pc, open }) {
    const sent = (name: string): string => `/home/me/my shop/.ovis/${name}`, one = sent("paste-20261225-050324-ca3ed08f.png"), two = sent("paste-20261225-050325-0a3ed08f.png");
    for (const name of [one, two]) pc.files.set(name, '<svg xmlns="http://www.w3.org/2000/svg" width="900" height="300"/>');
    await open("/next/pane/count");
    pc.another("count", talk({ type: "user", text: `Make @${one} look like @${two}` }, { type: "text", text: "It does now." }, { type: "user", text: `@${one}` }, { type: "text", text: "Seen." },
      { type: "user", text: "[Image #1]", pictures: 1 }, { type: "text", text: "Seen too." }));
    const chat = page.getByRole("log");
    await see(chat.getByText("Seen too."));
    await see(chat.getByText("Make Image 1 look like Image 2", { exact: true }));
    for (const name of ["Image 1: paste.png", "Image 2: paste.png", "paste.png"]) await see(chat.getByLabel(name, { exact: true }).or(chat.getByRole("link", { name, exact: true })));
    equal(await chat.locator(".me").count(), 1);
  } },

  "a picture somebody sends stays drawn in every frame as the record takes its message over": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const name = "0a1b2c3d-shot.svg", path = `/shop/.ovis/${name}`, picture = '<svg xmlns="http://www.w3.org/2000/svg" width="900" height="300"/>', drawn = page.getByRole("log").locator("img");
    let come = (): void => {};
    pc.reading = new Promise((done) => { come = done; });
    pc.files.set(path, picture);
    await open();
    await page.locator("input[type=file]").setInputFiles({ name, mimeType: "image/svg+xml", buffer: Buffer.from(picture) });
    await write(page, "Look at this");
    await until(() => pc.typed.length === 1);
    const isWhole = (): Promise<boolean> => drawn.evaluate((image) => (image as unknown as { naturalWidth: number }).naturalWidth === 900);
    await until(isWhole);
    await page.evaluate(`window.blank = 0; (function look() { const image = document.querySelector("[role=log] img"); if (!image?.complete || image.naturalWidth !== 900) blank += 1; requestAnimationFrame(look); })()`);
    pc.say("pay", { type: "user", id: "look", at: Date.now(), text: `Look at this\n${path}`, files: [] });
    await see(page.getByRole("button", { name: "shot.svg", exact: true }));
    await Bun.sleep(300);
    // large too, though the PC does not give it yet
    const large = page.getByRole("dialog", { name: "shot.svg" });
    await drawn.tap();
    await see(large.locator("img"));
    await page.keyboard.press("Escape");
    await gone(large);
    come();
    await until(() => drawn.evaluate((image) => (image as unknown as { src: string }).src.includes("/v1/files")));
    await Bun.sleep(100);
    deepEqual([await isWhole(), await page.evaluate("blank")], [true, 0]);
  } },

  "a command that opens a view of its own leads to the terminal, and back": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.opens.add("/config");
    await page.clock.install();
    await open();
    await write(page, "/config");
    await page.waitForURL("**/pane/pay/terminal");
    await see(page.getByText("Opened for /config"));
    await page.getByRole("link", { name: "Back to chat" }).tap();
    await page.waitForURL("**/pane/pay");
    equal(await page.locator(".mine", { hasText: "/config" }).count(), 0);
    // it is open still: what is written now says so, and shows the way there
    await write(page, "Fix it");
    const row = page.locator(".mine", { hasText: "Fix it" });
    await see(row.getByText("Not sent: the terminal shows another view."));
    await row.getByRole("link", { name: "See the terminal" }).tap();
    await page.waitForURL("**/pane/pay/terminal");
    pc.viewing.clear();
    await page.getByRole("link", { name: "Chat", exact: true }).tap();
    await row.getByRole("button", { name: "Try again" }).tap();
    await until(() => pc.typed.length === 2);
    deepEqual(pc.typed, ["pay gets /config", "pay gets Fix it"]);
    // somebody who went elsewhere meanwhile stays there
    pc.viewing.clear();
    pc.delayMs = 600;
    await write(page, "/config");
    await page.locator("a.back").tap();
    await until(() => pc.typed.length === 3);
    await Bun.sleep(700);
    ok(!page.url().includes("terminal"));
  } },

  "a message that the agent took and never wrote down says so, and gives its words back, also where it went before the conversation was here": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const here = Promise.withResolvers<void>(), fetch = pc.fetch.bind(pc);
    pc.fetch = async (request, path, query, behind) => { if (path.endsWith("/chat")) await here.promise; return fetch(request, path, query, behind); };
    await page.clock.install();
    await open();
    await write(page, "Look into the refunds");
    await until(() => pc.typed.length === 1);
    here.resolve();
    await see(page.getByRole("log").getByText("브랜치를 올리겠습니다"));
    await write(page, "/compact");
    await until(() => pc.typed.length === 2);
    pc.change("pay", { status: "working" });
    await page.clock.fastForward("00:30");
    const row = page.locator(".mine", { hasText: "Look into the refunds" }), waits = row.getByText("Waits its turn");
    // while it works, it may still come to it, also where its record is not found for a moment
    await see(waits);
    pc.unread.add("pay");
    pc.change("pay", { chat: "unread" });
    const screen = page.locator("pre", { hasText: "Only the terminal" });
    await see(screen);
    ok(await screen.evaluate((box) => box.scrollWidth <= box.clientWidth && box.scrollHeight <= box.clientHeight && box.getBoundingClientRect().height > 30));
    await Bun.sleep(300);
    pc.unread.delete("pay");
    pc.change("pay", { chat: "read" });
    await see(waits);
    // it makes its conversation shorter at rest, and keeps what is said meanwhile
    pc.waits.add("pay");
    pc.change("pay", { status: "done" });
    await Bun.sleep(300);
    const reads = async (fails = false): Promise<void> => {
      pc.off = fails;
      const asked = page.waitForRequest(/\/panes\/pay\/chat/);
      await page.clock.fastForward("00:21");
      await (await asked).response();
      await Bun.sleep(300);
      pc.off = false;
    };
    await reads();
    await see(waits);
    pc.waits.delete("pay");
    await reads(true);
    await see(waits);
    // the connection comes back too, and the agent has to rest from then on
    const missing = row.getByText("Not in the conversation. If the agent showed an error, it is in the terminal.");
    await until(async () => { await page.clock.fastForward("00:21"); await Bun.sleep(300); return missing.isVisible(); });
    await see(row.getByRole("link", { name: "See the terminal" }));
    await gone(page.locator(".mine", { hasText: "/compact" }));
    await page.reload();
    await row.getByRole("button", { name: "Edit" }).tap();
    equal(await box(page).inputValue(), "Look into the refunds");
    await gone(row);
  } },

  "a message that was in the conversation once is not called missing again, also after somebody took it back": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "done" });
    // the call that has no answer yet stands last
    pc.chats.get("pay")!.pop();
    await page.clock.install();
    await open();
    await write(page, "Look into the refunds");
    // the time it has to come counts from when the device heard that it arrived
    await said(page, "Sent");
    await page.clock.fastForward("00:20");
    await Bun.sleep(300);
    await page.clock.fastForward("00:03");
    const missing = page.getByText("Not in the conversation."), undelivered = page.getByText("Not delivered");
    await see(missing);
    await page.locator("a.back").tap();
    await see(undelivered);
    // somebody gives it to the agent in the terminal
    const before = [...pc.chats.get("pay")!];
    pc.say("pay", { type: "user", id: "again", at: Date.now(), text: "Look into the refunds", files: [] }, { type: "text", id: "done", at: Date.now(), text: "Three of them were paid twice." });
    await page.goBack();
    await gone(missing);
    await see(page.getByText("Look into the refunds"));
    pc.chats.set("pay", before);
    pc.say("pay", { type: "text", id: "undone", at: Date.now(), text: "I took that back." });
    await page.reload();
    await see(page.getByText("I took that back."));
    await gone(page.getByText("Look into the refunds"));
    await page.clock.fastForward("00:30");
    await Bun.sleep(300);
    await gone(missing);
    await page.locator("a.back").tap();
    await see(page.locator(".agents"));
    await gone(undelivered);
  } },

  "a message that the agent went on without while nobody looked is found out in older entries": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "done" });
    pc.chats.get("pay")!.pop();
    await page.clock.install();
    await open();
    await see(page.getByRole("log").getByText("브랜치를 올리겠습니다"));
    for (const [i, text] of ["Look into the refunds", "And into the invoices"].entries()) {
      await write(page, text);
      await until(() => pc.typed.length === i + 1);
    }
    await said(page, "Sent", 2);
    await page.goto("about:blank");
    pc.say("pay", { type: "user", id: "invoices", at: Date.now(), text: "And into the invoices", files: [] }, ...Array.from({ length: 2 * pc.page }, (_, i): Entry => ({ type: "text", id: `more${i}`, at: Date.now(), text: `Invoice ${i} is right.` })));
    await open();
    await see(page.getByText(`Invoice ${2 * pc.page - 1} is right.`));
    await Bun.sleep(300);
    for (let i = 0; i < 2; i++) {
      await page.clock.fastForward("00:21");
      await Bun.sleep(300);
    }
    await see(page.locator(".mine", { hasText: "Look into the refunds" }).getByText("Not in the conversation."));
    await gone(page.locator(".mine", { hasText: "invoices" }));
  } },

  "a command is found by its letters and its description, /resume opens the list here, and what one printed stands below it": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "done" });
    pc.commands = [{ name: "autocompact", about: "When it does so by itself" }, { name: "compact", about: "Summarize the conversation" }, { name: "review", about: "Look at a pull request" }, { name: "simplify", about: "Review the changed code" }, { name: "resume", about: "Go on with an earlier one" }];
    await open();
    const rows = page.getByRole("option"), names = async (): Promise<string[]> => (await rows.allInnerTexts()).map((row) => row.split(/\s/)[0]!);
    for (const [typed, found] of [["/cmpt", ["/compact", "/autocompact"]], ["/rev", ["/review", "/simplify"]], ["/pull", ["/review"]]] as const) {
      await box(page).fill(typed);
      await until(async () => JSON.stringify(await names()) === JSON.stringify(found));
    }
    // none of mere guesses looks chosen, for Enter sends what was typed; the first arrow leads to the first
    await box(page).fill("/cpt");
    await until(async () => await rows.count() === 2);
    equal(await page.getByRole("option", { selected: true }).count(), 0);
    await page.keyboard.press("ArrowDown");
    await see(page.getByRole("option", { selected: true, name: "/compact" }));
    await page.keyboard.press("Enter");
    match(await box(page).inputValue(), /^\/compact/);
    // in the middle of a sentence nothing is guessed
    await box(page).fill("see /cmpt");
    await Bun.sleep(200);
    equal(await rows.count(), 0);
    await write(page, "/cost");
    const command = page.locator(".mine", { hasText: "/cost" });
    await see(command.getByText("Its answer is in the terminal."));
    await see(command.getByRole("link", { name: "See the terminal" }));
    pc.say("pay", { type: "note", id: "printed", at: Date.now(), of: "output", text: "Total cost: $0.12" });
    const output = page.getByText("Total cost: $0.12");
    await see(output);
    await gone(command.getByText("Its answer is in the terminal."));
    ok((await command.boundingBox())!.y < (await output.boundingBox())!.y);
    const typed = pc.typed.length;
    await write(page, "/resume");
    await until(() => new URL(page.url()).pathname.endsWith("/earlier"));
    equal(pc.typed.length, typed);
    // of a program that this list has nothing of, the words go to it
    pc.earlier.delete("/home/me/shop");
    await open();
    await write(page, "/resume");
    await until(() => pc.typed.length === typed + 1);
  } },

  "whoever was led to the view of a command is led back once it is closed there": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "done" });
    pc.opens.add("/config");
    await open();
    await write(page, "/config");
    await see(page.getByText("Opened for /config"));
    await Bun.sleep(2_500);
    await see(page.getByText("Opened for /config"));
    pc.viewing.clear();
    await until(() => !page.url().endsWith("/terminal"));
    await see(box(page));
    equal(await page.getByText("Opened for /config").count(), 0);
    // nobody is taken away from words they began there
    await write(page, "/config");
    await see(page.getByText("Opened for /config"));
    pc.lines.set("pay", "and th");
    pc.viewing.clear();
    await Bun.sleep(3_500);
    ok(page.url().endsWith("/terminal"));
    pc.lines.clear();
  } },

  "nobody who has gone on writing, or waited for a connection, is led away for a command": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "done" });
    pc.opens.add("/config");
    pc.delayMs = 600;
    await page.clock.install();
    await open();
    await write(page, "/config");
    await box(page).fill("And then");
    const row = page.locator(".mine", { hasText: "/config" }), way = row.getByRole("link", { name: "See the terminal" });
    await see(row.getByText("It goes on in the terminal."));
    // it still says so to who looks at it later, and is done once they have been there
    await page.clock.fastForward("01:00");
    await page.reload();
    await see(way);
    await page.getByRole("button", { name: "Send", exact: true }).tap();
    const next = page.locator(".mine", { hasText: "And then" });
    await next.getByRole("link", { name: "See the terminal" }).tap();
    await see(page.getByText("Opened for /config"));
    pc.viewing.clear();
    await page.getByRole("link", { name: "Chat", exact: true }).tap();
    await gone(row);
    await next.getByRole("button", { name: "Try again" }).tap();
    await until(() => pc.typed.length === 2);
    pc.off = true;
    await write(page, "/config");
    await see(row.getByText("No connection. Goes out as soon as there is one."));
    pc.off = false;
    await page.clock.fastForward("00:10");
    await see(way);
    await Bun.sleep(700);
    ok(!page.url().includes("terminal"));
  } },

  "a key that is held sends no command it took from the list, and stops nobody": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.commands = [{ name: "clear", about: "Start anew" }, { name: "logs", about: "Login and what came after it" }];
    pc.change("pay", { status: "working" });
    await open();
    const hold = async (key: string): Promise<void> => { for (let i = 0; i < 4; i++) await page.keyboard.down(key); await page.keyboard.up(key); };
    const row = page.getByRole("option", { name: /clear/ });
    await box(page).fill("/cl");
    await see(row);
    await hold("Enter");
    equal(await box(page).inputValue(), "/clear ");
    await box(page).fill("/cl");
    await see(row);
    await hold("Escape");
    await gone(row);
    await Bun.sleep(300);
    deepEqual(pc.typed, []);
    await box(page).fill("/clear");
    await hold("Enter");
    await until(() => pc.typed.length === 1);
    deepEqual(pc.typed, ["pay gets /clear"]);
    // nor does Enter take what is only a guess in the place of a command that no list has, unless somebody chose it
    const guess = page.getByRole("option", { name: /logs/ });
    await box(page).fill("/login");
    await see(guess);
    await page.keyboard.press("Enter");
    await until(() => pc.typed.at(-1) === "pay gets /login");
    await box(page).fill("/login");
    await see(guess);
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    equal(await box(page).inputValue(), "/logs ");
    // nor does the Escape that gives up a search go on in the terminal, which has the keyboard again after it
    const terminal = pc.terminal("retry"), types = (): Promise<void> => until(() => page.evaluate("document.activeElement?.matches('.terminal textarea') === true"));
    await open("/next/pane/retry/terminal");
    await types();
    await page.keyboard.press("ControlOrMeta+Shift+KeyK");
    await see(search(page));
    await hold("Escape");
    await types();
    await page.keyboard.type("ls");
    await until(() => terminal.typed === "ls");
  } },

  "what sends no message leaves no way to stop under the second tap, and a held button is pressed once": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.another("pay", talk({ type: "user", text: "왜 두 번?" }, { type: "text", text: "고쳤습니다." }));
    pc.change("pay", { status: "working" });
    pc.aside = { answer: "세 번." };
    await offers(page);
    await open();
    await see(page.getByText("고쳤습니다."));
    // the part that asks is there from here on
    await write(page, "/btw");
    await see(page.getByText("Write your question after /btw."));
    await box(page).fill("/btw 몇 번?");
    const stop = page.getByRole("button", { name: "Stop" }), { x, y } = (await page.getByRole("button", { name: "Send", exact: true }).boundingBox())!;
    for (let i = 0; i < 2; i++) await page.touchscreen.tap(x + 20, y + 20);
    await see(page.getByText("세 번."));
    // it came under that tap
    await see(stop);
    deepEqual(pc.typed, []);
    await box(page).fill("고마워");
    for (let i = 0; i < 2; i++) await page.touchscreen.tap(x + 20, y + 20);
    await until(() => pc.typed.length === 1);
    await Bun.sleep(300);
    deepEqual(pc.typed.splice(0), ["pay gets 고마워"]);
    await page.getByRole("button", { name: "continue" }).focus();
    await page.keyboard.down("Enter");
    await until(() => pc.typed.length === 1);
    await Bun.sleep(1_100);
    await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
    await stop.tap();
    await until(() => pc.typed.length > 1);
    deepEqual(pc.typed, ["pay gets continue", "pay stops"]);
    // sending with Enter after an earlier tap on Send does not hold back the next Stop
    pc.typed.length = 0;
    pc.change("pay", { status: "idle" });
    await box(page).fill("첫째");
    await page.getByRole("button", { name: "Send", exact: true }).tap();
    await until(() => pc.typed.length === 1);
    await box(page).fill("둘째");
    await box(page).press("Control+Enter");
    await until(() => pc.typed.length === 2);
    pc.change("pay", { status: "working" });
    await see(stop);
    await stop.tap();
    await until(() => pc.typed.length === 3);
    deepEqual(pc.typed, ["pay gets 첫째", "pay gets 둘째", "pay stops"]);
  } },

  "a file is found behind @ by a few letters, anywhere in a message": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open();
    const rows = page.getByRole("option");
    await box(page).fill("이 파일@idem");
    await see(rows.filter({ hasText: "idempotency.ts" }));
    await rows.filter({ hasText: "idempotency.ts" }).tap();
    equal(await box(page).inputValue(), "이 파일@src/lib/idempotency.ts ");
    equal(await rows.count(), 0);
    await box(page).fill("mail me@idem");
    await Bun.sleep(300);
    equal(await rows.count(), 0);
    await box(page).fill("see @pay");
    await see(rows.filter({ hasText: "payments.ts" }));
    await box(page).press("Enter");
    equal(await box(page).inputValue(), "see @src/routes/payments.ts ");
    deepEqual(pc.typed, []);
  } },

  "a long paste comes as a file, Escape stops, and Tab takes the suggestion": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "idle", suggestion: "run the load test" });
    await open();
    const paste = (text: string): Promise<void> => box(page).evaluate((field, text) => {
      const { DataTransfer, ClipboardEvent } = globalThis as unknown as { DataTransfer: new () => { setData(type: string, text: string): void }; ClipboardEvent: new (type: string, init: object) => unknown };
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", text);
      (field as unknown as { dispatchEvent(event: unknown): void }).dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
    }, text);
    await box(page).press("Tab");
    equal(await box(page).inputValue(), "run the load test");
    const long = Array.from({ length: 30 }, (_, i) => `line ${i}`).join("\n");
    await paste(long);
    await paste(long);
    await see(page.getByText("pasted-text-2.txt"));
    equal(await box(page).inputValue(), "run the load test");
    await page.getByRole("button", { name: "Paste as text" }).first().tap();
    await until(async () => await box(page).inputValue() === `run the load test${long}`);
    equal(await page.getByText("pasted-text.txt").count(), 0);
    // what the keyboard of a phone kept comes as if it was typed; it takes the place of what is selected
    await box(page).selectText();
    await page.keyboard.insertText(long);
    await see(page.getByText("pasted-text-3.txt"));
    equal(await box(page).inputValue(), "");
    for (const n of [2, 3]) await page.getByRole("button", { name: `Remove pasted-text-${n}.txt` }).tap();
    await box(page).focus();
    for (let i = 0; i < 14; i++) await page.keyboard.insertText("x".repeat(1_425));
    await see(page.getByText("50 characters left"));
    await box(page).fill("/nosuch");
    await see(page.getByText("No command matches."));
    // each change is waited for: Escape is for an agent of which the page knows that it works
    const works = page.getByText("Working…");
    pc.change("pay", { status: "working" });
    await see(works);
    await box(page).press("Escape");
    await gone(page.getByText("No command matches."));
    pc.change("pay", { status: "idle" });
    await gone(works);
    await box(page).fill("");
    pc.change("pay", { status: "working" });
    await see(page.getByRole("button", { name: "Stop" }));
    await box(page).fill("wait");
    await box(page).press("Escape");
    await until(() => pc.typed.length === 1);
    deepEqual(pc.typed, ["pay stops"]);
    equal(await box(page).inputValue(), "wait");
  } },

  "one tap too many neither stops who was just asked nor sends what a stop gave back": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "idle" });
    await open();
    const stop = page.getByRole("button", { name: "Stop" }), send = page.getByRole("button", { name: "Send", exact: true });
    const { x, y } = (await send.boundingBox())!, tap = () => page.touchscreen.tap(x + 20, y + 20);
    await box(page).fill("Look at the till");
    await tap();
    await until(() => pc.typed.length === 1);
    // an agent that begins later than a second tap would come
    await Bun.sleep(1_200);
    pc.change("pay", { status: "working" });
    await see(stop);
    await tap();
    await Bun.sleep(300);
    deepEqual(pc.typed.splice(0), ["pay gets Look at the till"]);
    await Bun.sleep(1_000);
    pc.back.push({ request: crypto.randomUUID(), text: "Theirs" });
    await tap();
    await until(async () => await box(page).inputValue() === "Theirs");
    await see(send);
    await tap();
    await Bun.sleep(300);
    deepEqual(pc.typed, ["pay stops"]);
    await Bun.sleep(1_000);
    await tap();
    await until(() => pc.typed.some((one) => one === "pay gets Theirs"));
  } },

  "one button turns into the other under the keyboard, and Enter pressed once more does nothing": { size: { width: 720, height: 844 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "working" });
    await open();
    const stop = page.getByRole("button", { name: "Stop" }), send = page.getByRole("button", { name: "Send", exact: true });
    const to = async (button: typeof stop): Promise<void> => { do await page.keyboard.press("Tab"); while (!await button.evaluate((button) => button === document.activeElement)); };
    await box(page).focus();
    await to(stop);
    await page.keyboard.press("Enter");
    await gone(stop);
    await page.keyboard.press("Enter");
    await Bun.sleep(300);
    deepEqual(pc.typed.splice(0), ["pay stops"]);
    // also when that gives words back, and longer than a moment later
    pc.change("pay", { status: "working" });
    pc.back.push({ request: crypto.randomUUID(), text: "Theirs" });
    await see(stop);
    await box(page).focus();
    await to(stop);
    await page.keyboard.press("Enter");
    await until(async () => await box(page).inputValue() === "Theirs");
    await Bun.sleep(700);
    await page.keyboard.press("Enter");
    await Bun.sleep(100);
    deepEqual(pc.typed.splice(0), ["pay stops"]);
    // nor where Escape stopped it and Enter was for what stood there
    await box(page).fill("mine");
    pc.change("pay", { status: "working" });
    pc.back.push({ request: crypto.randomUUID(), text: "Theirs" });
    await Bun.sleep(700);
    await page.keyboard.press("Escape");
    await until(async () => await box(page).inputValue() === "Theirs\nmine");
    await page.keyboard.press("Enter");
    await Bun.sleep(300);
    deepEqual(pc.typed.splice(0), ["pay stops"]);
    await box(page).fill("");
    // what is typed next goes into the box
    await page.keyboard.type("half a thought");
    equal(await box(page).inputValue(), "half a thought");
    pc.change("pay", { status: "working" });
    await Bun.sleep(700);
    await to(send);
    await page.keyboard.press("Enter");
    await see(stop);
    await page.keyboard.press("Enter");
    await Bun.sleep(300);
    equal(pc.typed.splice(0).at(-1), "pay gets half a thought");
    await page.keyboard.type("more");
    equal(await box(page).inputValue(), "more");
    // who sent with Enter in the box had no finger on the button, and may stop at once
    await page.keyboard.press("Enter");
    await stop.click();
    await until(() => pc.typed.length === 2);
    deepEqual(pc.typed, ["pay gets more", "pay stops"]);
  } },

  "one button stops while nothing is written and sends once something is, and nothing moves for that": { size: { width: 360, height: 740 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.runs.set("pay", { model: { id: "claude-opus-5-6", name: "Opus 5.6" }, effort: "medium", context: { used: 42_000, window: 258_000 } });
    pc.change("pay", { status: "idle" });
    await open();
    const stop = page.getByRole("button", { name: "Stop" }), send = page.getByRole("button", { name: "Send", exact: true }), model = page.locator(".composer").getByRole("button", { name: /Opus/ }), chip = page.locator(".composer").getByRole("button", { name: "1 background task" });
    const all = [chip, model, page.getByRole("button", { name: /^Context/ }), page.locator(".composer form")];
    const places = async () => Promise.all([stop.or(send), ...all].map((one) => one.boundingBox()));
    await rest(all[2]!);
    ok(await page.getByText("medium", { exact: true }).evaluate((effort) => { const { bottom } = effort.getBoundingClientRect(); return bottom <= effort.parentElement!.getBoundingClientRect().bottom; }), "how hard it thinks has its place too");
    // nor on the narrowest, where that has none and a background task runs. The maker's sign goes nowhere, and the name keeps its letters as long as it can
    pc.work.set("pay", { tasks: [{ id: "t1", title: "bun test --watch", state: "runs", began: Date.now() - 5_000, ended: null }], plan: [] });
    let before: Awaited<ReturnType<typeof places>> = [];
    for (const width of [320, 360]) {
      await page.setViewportSize({ width, height: 740 });
      pc.change("pay", { status: "working", background: true });
      await see(chip);
      await gone(stop);
      await rest(all[2]!);
      before = await places();
      pc.change("pay", { status: "working", background: false });
      await see(stop);
      deepEqual(await places(), before);
      await see(model.locator(".mark svg"));
      const [button, task, words, ring] = before.map((box) => box!);
      ok(task!.x + task!.width <= words!.x && words!.x + words!.width <= ring!.x && ring!.x + ring!.width <= button!.x, "the background, the model, the ring and the button, from left to right");
      ok(Math.min(button!.width, button!.height) >= 44, "as large as a finger");
      const last = await model.locator("span span").evaluateAll((words, foot) => Math.max(...words.map((word) => word.getBoundingClientRect()).filter(({ top }) => top < foot).map(({ right }) => right)), words!.y + words!.height / 2);
      ok(ring!.x - last < 12, `no empty stretch before the ring: ${ring!.x - last}`);
    }
    ok(await model.getByText("Opus 5.6").evaluate((name) => name.scrollWidth <= name.clientWidth), "the whole name");
    await box(page).fill("wait");
    await see(send);
    await gone(stop);
    deepEqual(await places(), before);
    // a file is something to send too
    await box(page).fill("");
    await see(stop);
    await page.locator("input[type=file]").setInputFiles({ name: "shot.png", mimeType: "image/png", buffer: Buffer.from("12345") });
    await see(send);
    await gone(stop);
    await page.getByRole("button", { name: "Remove shot.png" }).tap();
    // what came of it is said where there is room for the words
    pc.goesOn = 1;
    await stop.tap();
    const trouble = page.getByText("It may still be working. Look at the terminal.");
    await see(trouble);
    const said = (await trouble.boundingBox())!;
    ok(said.y + said.height <= before[4]!.y && await trouble.evaluate((words: HTMLElement) => words.scrollWidth <= words.clientWidth), "all of it above the box");
    deepEqual(await places(), before);
    // nor while it stops, which a screen reader hears, and which stands there in words where there is room. The keyboard stays away
    pc.delayMs = 400;
    await box(page).evaluate((field) => field.blur());
    for (const width of [360, 900]) {
      await page.setViewportSize({ width, height: 740 });
      pc.change("pay", { status: "working", background: false });
      await see(stop);
      await rest(all[2]!);
      before = await places();
      await stop.tap();
      const stopping = page.locator("[role=status]", { hasText: "Stopping…" });
      await stopping.waitFor({ state: "attached" });
      equal((await stopping.boundingBox())!.width > 40, width === 900);
      deepEqual(await places(), before);
      await gone(stop);
      await gone(trouble);
      deepEqual(await places(), before);
    }
    deepEqual(pc.typed, ["pay stops", "pay stops", "pay stops"]);
    ok(await box(page).evaluate((field) => field !== document.activeElement), "nobody asked for the keyboard");
  } },

  "what is counted is said before anything is, where somebody can read it, and then only names are told": { async walk({ page, pc, open }) {
    pc.counting = { untold: true, since: null };
    pc.gone("question:q1");
    pc.change("pay", { status: "idle", suggestion: "run the load test" });
    await offers(page);
    await open();
    await page.locator("main > header").getByRole("button", { name: "More" }).tap();
    const notice = page.getByRole("status", { name: "Anonymous usage counts" }), used = (): string[] => pc.told.flatMap(({ used }) => used ?? []), shown = (): string[] => pc.told.flatMap(({ shown }) => shown ?? []);
    await until(() => pc.told.length > 0);
    // under the open menu nobody reads it
    await Bun.sleep(1_500);
    deepEqual(pc.told, [{ opened: "browser", width: "narrow" }]);
    await page.getByRole("button", { name: "Cancel" }).tap();
    await see(notice);
    await until(() => pc.told.some(({ seen }) => seen === 7));
    deepEqual(used(), []);
    // it hides no word of what somebody is asked
    asks(pc, "refund");
    await see(note(page));
    await gone(notice);
    pc.gone("question:refund?");
    pc.change("refund", { status: "idle" });
    await see(notice);
    await notice.getByRole("button", { name: "Dismiss" }).tap();
    await gone(notice);
    await page.getByRole("button", { name: "run the load test" }).tap();
    await page.getByRole("link", { name: "Terminal", exact: true }).tap();
    // a name somebody gave their agent goes nowhere, and what was done in the narrow window stays that
    pc.change("pay", { agent: { id: "acme-bot", name: "Acme" } });
    await page.setViewportSize({ width: 900, height: 700 });
    await until(() => used().length > 0);
    deepEqual([used(), pc.told.at(-1)!.width], [["composer_suggestion", "view_terminal_by_header", "view_terminal_claude"], "narrow"]);
    ok(shown().includes("composer_suggestion"));
    // with the list beside it the bar has one sign for both faces
    await page.locator(".pane > header").getByRole("link", { name: "Switch to the chat" }).tap();
    // as somebody leaves
    await page.evaluate("document.dispatchEvent(new Event('visibilitychange'))");
    await until(() => used().length > 3);
    deepEqual([used().slice(3), pc.told.at(-1)!.width], [["view_chat_by_header", "view_chat_other"], "wide"]);
    ok(!/load test|acme/i.test(JSON.stringify(pc.told)));
  } },

  "the counts are turned off where they are told of, and a pane of another PC is not counted": { async walk({ page, pc, open }) {
    pc.counting = { untold: true, since: null };
    await open("/next/pc/mini/pane/flag");
    const notice = page.getByRole("status", { name: "Anonymous usage counts" });
    await see(notice);
    await page.getByRole("link", { name: "Terminal", exact: true }).tap();
    await until(() => pc.told.some(({ seen }) => seen === 7));
    await notice.getByRole("button", { name: "Turn off" }).tap();
    await gone(notice);
    equal(pc.told.at(-1)!.off, true);
    deepEqual(pc.told.flatMap(({ used }) => used ?? []), []);
  } },

  "the model at the message box keeps all of its words where the letters become larger meanwhile": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open("/next/pane/pay");
    const line = page.locator(".composer span.flex-wrap"), wide = async (): Promise<number> => (await line.boundingBox())!.width;
    await see(line);
    /** What fell to the second line, which nobody sees. */
    const hidden = (): Promise<number> => line.evaluate((line) => [...line.children].filter((one) => one.getBoundingClientRect().top > line.getBoundingClientRect().top + 10).length);
    await until(async () => await hidden() === 0);
    const was = await wide();
    // as another window of this device changes it
    const other = await page.context().newPage();
    await other.goto(page.url());
    await until(async () => {
      await other.evaluate(`localStorage.setItem("ovis:settings", JSON.stringify({ uiFontSize: 18, chatFontSize: 18, at: ${Date.now()} }))`);
      return await page.evaluate<string>("document.documentElement.style.getPropertyValue('--ui')") !== "";
    });
    await page.bringToFront();
    await until(async () => await wide() > was);
    equal(await hidden(), 0);
  } },

  "the model at the message box is measured anew where a letter goes over from its name to how hard it thinks": { async walk({ page, pc, open }) {
    const runs = (name: string, effort: string): void => { pc.runs.set("pay", { model: { id: name, name }, effort }); pc.change("pay", { chat: `${name} ${effort}` }); };
    pc.gone("question:q1");
    runs("codex", "high");
    await open("/next/pane/pay");
    const line = page.locator(".composer span.flex-wrap");
    await see(line.getByText("codex", { exact: true }));
    runs("code", "xhigh");
    await see(line.getByText("code", { exact: true }));
    // as wide as its words by now, and none of them on the second line, which nobody sees
    await until(() => line.evaluate((line) => {
      const { left, right, top } = line.getBoundingClientRect(), all = [...line.children].map((one) => one.getBoundingClientRect());
      return all.every((one) => one.top < top + 10) && Math.abs(Math.max(...all.map((one) => one.right)) - left - (right - left)) <= 1;
    }));
  } },

  "the model at the message box is not measured anew for each letter, but for another model": { async walk({ page, pc, open }) {
    await page.addInitScript(`{ const real = Element.prototype.getBoundingClientRect; globalThis.fits = 0;
      Element.prototype.getBoundingClientRect = function () { if (this.matches(".composer span.flex-wrap")) fits += 1; return real.call(this); }; }`);
    pc.gone("question:q1");
    await open("/next/pane/pay");
    const words = page.locator(".composer").getByText("Opus 5.6").first(), fits = (): Promise<number> => page.evaluate<number>("fits");
    await see(words);
    await box(page).tap();
    // a font that came since is measured once, with the first letter
    await page.keyboard.type("L");
    let before = -1, same = 0;
    await until(async () => { const now = await fits(); same = now === before ? same + 1 : 0; before = now; return same >= 8; });
    ok(before > 0);
    await page.keyboard.type("ook at it");
    equal(await box(page).inputValue(), "Look at it");
    equal(await fits(), before);
    // other words are measured, and the ground is theirs
    const wide = async (): Promise<number> => (await page.locator(".composer span.flex-wrap").boundingBox())!.width, was = await wide();
    pc.runs.set("pay", { ...pc.runs.get("pay"), model: { id: "claude-opus-5-6-of-a-long-name", name: "Opus 5.6 of a long name" } });
    pc.change("pay", { chat: "another model" });
    await see(page.locator(".composer").getByText("Opus 5.6 of a long name"));
    await until(async () => await wide() > was);
    ok(await fits() > before);
  } },

  "the model and how hard it thinks are changed at the box, and what was not confirmed is not said to be done": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "idle" });
    await open();
    const pill = page.locator(".composer").getByRole("button", { name: /Opus|Sonnet/ }), choice = page.getByRole("dialog", { name: "Model and reasoning" });
    await see(pill.getByText("high", { exact: true }));
    await pill.getByText("Opus 5.6").click();
    equal(await choice.getByRole("radio", { name: "Opus 5.6" }).getAttribute("aria-checked"), "true");
    // how hard it thinks is a word, here and there, with no bars beside it
    equal(await page.locator(".composer [aria-haspopup=dialog] [title$=high]").innerHTML(), "high");
    deepEqual(await choice.locator("[data-part=effort] [role=radio] > :first-child").allTextContents(), ["low", "medium", "high", "xhigh", "max"]);
    await see(choice.getByText("Claude Code may also keep what you pick as its default for new sessions."));
    // the program asks whether to switch, which its PC answers: nobody here has to
    const done = Promise.withResolvers<void>();
    pc.changing = done.promise;
    await choice.getByRole("radio", { name: "Sonnet 5.6" }).click();
    await see(pill.getByText("Changing the model…"));
    // it asks once it was told to: one that is there before is somebody's to answer, and nothing is changed
    await until(() => pc.typed.length === 1);
    pc.put({ kind: "question", id: "q9", pane: "pay", asked: Date.now(), text: "Switch model?", about: null, options: [{ id: "1", label: "Yes, switch to Sonnet 5.6", detail: null }, { id: "2", label: "No, go back", detail: null }], many: false, write: false });
    await Bun.sleep(300);
    equal(await card(page).count(), 0);
    // unless it stays: then it is another one
    await see(card(page));
    pc.gone("question:q9");
    done.resolve();
    await see(pill.getByText("Sonnet 5.6"));
    await until(async () => await pill.getAttribute("aria-disabled") === "false");
    // a box that has just changed from an answer to a message takes no press meant for the other
    await Bun.sleep(1_000);
    // with the keys, from the command that opens the program's own choice
    await box(page).fill("/effort");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await see(choice);
    await until(async () => await choice.locator(":focus").textContent() === "high");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await see(pill.getByText("xhigh"));
    equal(await box(page).inputValue(), "");
    deepEqual(pc.typed, ["pay takes claude-sonnet-5-6", "pay takes xhigh"]);

    pc.next = (request) => ({ request, result: "refused", why: "draft" });
    await pill.click();
    await choice.getByRole("radio", { name: "low" }).click();
    await see(page.locator(".composer").getByText("Not changed: somebody's words stand in the terminal's input line."));
    pc.next = (request) => ({ request, result: "unclear" });
    await pill.click();
    await choice.getByRole("radio", { name: "low" }).click();
    await see(page.locator(".composer").getByText("The agent has not confirmed the change. Check its terminal."));
    await see(pill.getByText("xhigh"));
    equal(pc.typed.length, 2);
  } },

  "the message box says how full the agent's memory is and that it only plans, for as long as its PC knows": { async walk({ page, pc, open }) {
    const model = { id: "claude-opus-5-6", name: "Opus 5.6" }, ring = page.getByRole("button", { name: /^Context/ }), plans = page.getByRole("img", { name: "Plan mode" });
    const runs = (now: object): void => { pc.runs.set("pay", { model, effort: "high", ...now }); pc.change("pay", { chat: `${Math.random()}` }); };
    pc.gone("question:q1");
    runs({ context: { used: 42_000, window: 258_000 }, plans: true });
    await open();
    await see(plans);
    equal(await ring.getAttribute("aria-label"), "Context 84% left · 42k of 258k tokens");
    // a finger has nothing that hovers: a press tells the number, and takes the keyboard from nobody
    await box(page).tap();
    await ring.tap();
    await see(page.getByText("Context 84% left · 42k of 258k tokens"));
    ok(await box(page).evaluate((element) => element === document.activeElement));
    await page.locator(".scroller").first().tap({ position: { x: 3, y: 40 } });
    await gone(page.getByText("Context 84% left · 42k of 258k tokens"));
    // what somebody writes is not covered by it, and Escape stops no agent as long as it is open
    const number = page.getByText("Context 84% left · 42k of 258k tokens");
    pc.change("pay", { status: "working" });
    await ring.tap();
    await see(number);
    await box(page).pressSequentially("wait");
    await gone(number);
    await ring.tap();
    await see(number);
    await box(page).press("Escape");
    await gone(number);
    deepEqual(pc.typed, []);
    runs({ context: { used: 1_100_000, window: 1_000_000 }, plans: false });
    await see(page.getByRole("button", { name: "Context 0% left · 1.1M of 1M tokens" }));
    await gone(plans);
    runs({ context: null });
    await gone(ring);
  } },

  "the box says how far the plan is and what runs beside the answer, and a press shows all of it with what failed": { async walk({ page, pc, open }) {
    const now = Date.now(), step = (title: string, state: Step["state"]): Step => ({ title, state, began: state === "open" ? null : now - 150_000, ended: state === "done" ? now - 90_000 : null });
    const task = (id: string, title: string, state: Task["state"]): Task => ({ id, title, state, began: now - 125_000, ended: state === "runs" ? null : now - 60_000 });
    const tasks = [task("t1", "bun test --watch", "runs"), task("t2", "Read how the till rounds", "runs"), task("t3", "bun run lint", "failed"), task("t4", "Look at the receipts", "done")];
    pc.gone("question:q1");
    pc.change("pay", { status: "working" });
    pc.work.set("pay", { tasks, plan: [step("Keep the first answer", "done"), step("Refuse another body", "now"), step("Write it down", "open")] });
    await open();
    const chip = page.locator(".composer").getByRole("button", { name: "Plan: 1 of 3 done · Refuse another body · 2 background tasks" }), all = page.getByRole("dialog", { name: "Plan and background tasks" });
    await tap(chip);
    await see(all.getByText(/^running · 2m \d+s$/));
    await see(all.getByText("done · 1m"));
    equal(await all.getByText("bun run lint").count(), 0);
    await all.getByRole("button", { name: "2 recently ended · 1 failed" }).tap();
    await see(all.getByText("failed · 1m 5s"));
    await page.keyboard.press("Escape");
    await gone(all);
    // an agent at work writes all the time: it is asked now and then, and once more for the last of it
    const asked = pc.worked;
    for (let i = 0; i < 10; i++) { pc.say("pay", ...talk({ type: "text", id: `more${i}`, text: `Line ${i}` })); await Bun.sleep(100); }
    pc.work.set("pay", { tasks: tasks.slice(2), plan: [] });
    pc.change("pay", { status: "done" });
    await see(page.locator(".composer").getByRole("button", { name: "Background tasks", exact: true }));
    ok(pc.worked - asked <= 3, `It was asked ${pc.worked - asked} times`);
    // another chat has its own, and one with nothing has none
    await open("/next/pane/count");
    await see(box(page));
    await until(() => pc.worked > asked + 1);
    equal(await page.locator(".composer").getByRole("button", { name: /Background|Plan/ }).count(), 0);
  } },

  "on a PC what runs beside the answer opens over the box and goes with Escape": { size: { width: 1280, height: 800 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "working", background: true });
    pc.work.set("pay", { tasks: [{ id: "t1", title: "bun test --watch", state: "runs", began: Date.now() - 5_000, ended: null }], plan: [] });
    await open();
    const chip = page.locator(".composer").getByRole("button", { name: "1 background task" }).filter({ hasText: "1 background task" }), all = page.getByRole("dialog", { name: "Background tasks" });
    await chip.click();
    await see(all.getByText("bun test --watch"));
    // as wide as the box, and over it
    await until(async () => { const over = (await all.boundingBox())!, under = (await page.locator(".composer form").boundingBox())!; return over.y + over.height <= under.y && Math.abs(over.width - under.width) < 2; });
    // a connection that is lost for a moment closes nothing
    pc.cut();
    await Bun.sleep(400);
    equal(await all.count(), 1);
    await page.keyboard.press("Escape");
    await gone(all);
    // Escape was for the list, and not to stop the agent
    deepEqual(pc.typed, []);
    // nobody asks for it behind the terminal
    await page.getByRole("link", { name: "Terminal", exact: true }).click();
    const asked = pc.worked;
    pc.say("pay", ...talk({ type: "text", id: "more", text: "Still on it" }));
    pc.work.set("pay", { tasks: [], plan: [{ title: "Sweep", state: "now", began: null, ended: null }, { title: "Lock up", state: "open", began: null, ended: null }] });
    await Bun.sleep(2_500);
    equal(pc.worked, asked);
    await page.getByRole("link", { name: "Chat", exact: true }).click();
    await see(page.locator(".composer").getByRole("button", { name: "Plan: 0 of 2 done · Sweep" }).getByText("· Sweep"));
    // nor behind another tab of the browser
    const hide = (hidden: boolean): Promise<unknown> => page.evaluate(`Object.defineProperty(document, "hidden", { value: ${hidden}, configurable: true }); document.dispatchEvent(new Event("visibilitychange"))`);
    await Bun.sleep(2_100);
    await hide(true);
    const before = pc.worked;
    pc.work.set("pay", { tasks: [], plan: [{ title: "Sweep", state: "done", began: null, ended: null }, { title: "Lock up", state: "now", began: null, ended: null }] });
    pc.say("pay", ...talk({ type: "text", id: "last", text: "Swept" }));
    await Bun.sleep(1_000);
    equal(pc.worked, before);
    await hide(false);
    await see(page.locator(".composer").getByRole("button", { name: "Plan: 1 of 2 done · Lock up" }));
  } },

  "a helper in the list says what it does now, and a press opens what it was told and does, as it goes on": { async walk({ page, pc, open }) {
    const began = Date.now() - 65_000, helper = (more: object): Task => ({ id: "/root/till", title: "Read how the till rounds", state: "runs", began, ended: null, talks: true, ...more });
    const works = (more: object): void => { pc.work.set("pay", { tasks: [helper(more), { id: "t1", title: "bun test --watch", state: "runs", began, ended: null }], plan: [] }); };
    pc.gone("question:q1");
    pc.change("pay", { status: "working", background: true });
    works({ step: "src/till.ts" });
    pc.chats.set("pay//root/till", talk({ type: "user", id: "h0", text: "Find out how the till rounds" }, { type: "tool", id: "h1", name: "Read", kind: "read", summary: "src/till.ts" }));
    await open();
    await tap(page.locator(".composer").getByRole("button", { name: "2 background tasks" }));
    const all = page.getByRole("dialog", { name: "Background tasks" }), link = all.getByRole("link", { name: /Read how the till rounds/ });
    await see(link.getByText("· src/till.ts"));
    // nothing says that it does something else: the open list looks
    works({ step: "src/tax.ts" });
    await see(link.getByText("· src/tax.ts"));
    equal(await all.getByRole("link").count(), 1);
    await link.tap();
    await gone(all);
    const its = page.getByRole("region", { name: "Read how the till rounds" });
    await see(its.getByText("Find out how the till rounds"));
    await see(its.getByText(/^running · 1m \d+s$/));
    equal(new URL(page.url()).pathname, "/next/pane/pay/helper/%2Froot%2Ftill");
    // it goes on, though nothing says so either; and nobody writes to it here
    pc.chats.get("pay//root/till")!.push(...talk({ type: "text", id: "h2", text: "It rounds each line." }));
    works({ state: "done", ended: began + 70_000 });
    await see(its.getByText("It rounds each line."));
    await see(its.getByText("done · 1m 10s"));
    equal(await page.getByRole("textbox").count(), 0);
    // one that has ended is not asked for again and again
    await Bun.sleep(300);
    const asked = pc.helped;
    await Bun.sleep(2_500);
    equal(pc.helped, asked);
    await page.getByRole("link", { name: "Back" }).tap();
    await see(box(page));
  } },

  "on a PC what a helper says stands beside the pane, and the next one takes its place": { size: { width: 1280, height: 800 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "working" });
    const helper = (id: string, title: string, ends: Pick<Task, "state" | "ended">): Task => ({ id, title, began: Date.now() - 65_000, talks: true, ...ends });
    pc.work.set("pay", { tasks: [helper("/root/till", "Read the till", { state: "runs", ended: null }), helper("h2", "Read the tax", { state: "done", ended: Date.now() - 5_000 })], plan: [] });
    for (const [id, text] of [["/root/till", "It rounds each line."], ["h2", "It rounds the sum in `src/tax.ts`."]] as const) pc.chats.set(`pay/${id}`, talk({ type: "user", text: "How does it round?" }, { type: "text", text }));
    await open();
    const chip = page.locator(".composer").getByRole("button", { name: "1 background task" }), all = page.getByRole("dialog", { name: "Background tasks" }), beside = page.locator("[data-box]");
    for (const [title, text] of [["Read the till", "It rounds each line."], ["Read the tax", /It rounds the sum/]] as const) {
      await chip.click();
      if (title === "Read the tax") await all.getByRole("button", { name: "1 recently ended" }).click();
      await all.getByRole("link", { name: title }).click();
      await gone(all);
      await see(beside.getByRole("region", { name: title }).getByText(text));
      equal(await beside.count(), 1);
    }
    await see(box(page));
    await beside.getByRole("button", { name: "Back" }).click();
    await see(beside.getByText("It rounds each line."));
    await see(beside.getByText(/^running · /));
    // the pane goes on to another conversation, whose agent has no such helper: what is here stays, says that it is not read any more, and nobody asks again and again
    pc.chats.delete("pay//root/till");
    pc.another("pay", talk({ type: "user", text: "Something else" }));
    await see(beside.getByRole("alert"));
    await see(beside.getByText("It rounds each line."));
    await gone(beside.getByText(/^running · /));
    await Bun.sleep(300);
    const asked = pc.helped;
    await Bun.sleep(2_500);
    equal(pc.helped, asked);
    // beside another pane it stays until its own is closed, and is not taken for one of that
    await page.getByRole("link", { name: /내보내기 버튼/ }).first().click();
    await see(beside.getByText("It rounds each line."));
    pc.ends("pay");
    await gone(beside);
  } },

  "the pages Claude put on the web are a button of the box for who turned that on, and each opens in a tab of its own": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.work.set("pay", { tasks: [], plan: [], pages: [{ url: "https://claude.ai/code/artifact/a-1", title: "The plan", at: Date.now() - 3.5 * 3_600_000 }, { url: "https://claude.ai/artifact/b_2", title: null, at: null }] });
    await open();
    await see(box(page));
    const chip = page.locator(".composer").getByRole("button", { name: "2 artifacts" }), all = page.getByRole("dialog", { name: "Artifacts" });
    await until(() => pc.worked > 0);
    await Bun.sleep(300);
    equal(await chip.count(), 0);
    await page.addInitScript(`localStorage["ovis:composer-artifacts"] = "true"`);
    await page.reload();
    await tap(chip);
    await see(all.getByText("3h ago"));
    const link = all.getByRole("link", { name: "The plan" });
    deepEqual([await link.getAttribute("href"), await link.getAttribute("target")], ["https://claude.ai/code/artifact/a-1", "_blank"]);
    await see(all.getByRole("link", { name: "https://claude.ai/artifact/b_2" }));
    await page.keyboard.press("Escape");
    await gone(all);
    // with something beside the answer there are two
    pc.work.set("pay", { tasks: [], plan: [{ title: "Sweep", state: "now", began: null, ended: null }], pages: [{ url: "https://claude.ai/artifact/b_2", title: "The till", at: null }] });
    pc.change("pay", { status: "working" });
    await see(page.locator(".composer").getByRole("button", { name: "Plan: 0 of 1 done · Sweep" }));
    await tap(page.locator(".composer").getByRole("button", { name: "1 artifact" }));
    await see(all.getByRole("link", { name: "The till" }));
  } },

  "many models are found by a word, and those with a star are the old client's": { size: { width: 1280, height: 800 }, async walk({ page, pc, open }) {
    const names = ["gpt-6.3-astra", "gpt-6.2-astra", "gpt-5.6-luna", "gpt-5.6", "gpt-5.5", "gpt-5.4", "gpt-5.3", "anthropic/claude-opus-5-6"], models = names.map((id) => ({ id, name: id, efforts: ["low", "high"], usual: null }));
    pc.gone("question:q1");
    pc.runs.set("pay", { model: { id: names[0]!, name: names[0]! } });
    pc.models.delete("pay");
    pc.models.set("count", { models });
    pc.runs.set("count", { model: { id: names[0]!, name: names[0]! } });
    await page.addInitScript(`localStorage.getItem("ovis:model-favorites:v1:[null,\\"local\\",\\"codex\\"]") ?? localStorage.setItem("ovis:model-favorites:v1:[null,\\"local\\",\\"codex\\"]", '["gpt-5.4"]')`);
    await open("/next/pane/count");
    const pill = page.locator(".composer").getByRole("button", { name: /gpt-/ }), choice = page.getByRole("dialog", { name: "Model and reasoning" });
    await pill.click();
    await see(choice.getByRole("searchbox"));
    equal(await choice.getByRole("radio", { name: /gpt|claude/ }).count(), 6);
    await see(choice.getByRole("button", { name: "Show more +2" }));
    await choice.getByRole("button", { name: "Favorites", exact: true }).click();
    equal(await choice.getByRole("radio", { name: /gpt|claude/ }).count(), 1);
    await choice.getByRole("button", { name: "OpenAI", exact: true }).click();
    equal(await choice.getByRole("radio", { name: /gpt|claude/ }).count(), 7);
    await choice.getByRole("button", { name: "Add gpt-5.3 to favorites" }).click();
    deepEqual(await page.evaluate(`JSON.parse(localStorage.getItem('ovis:model-favorites:v1:[null,"local","codex"]'))`), ["gpt-5.4", "gpt-5.3"]);
    // the search reaches all of them, and Enter takes the first
    await choice.getByRole("searchbox").fill("opus anthropic");
    await page.keyboard.press("Enter");
    await gone(choice);
    await until(() => pc.typed.at(-1) === "count takes anthropic/claude-opus-5-6");
    await page.keyboard.press("Escape");
    // where nothing can be changed from here it only says what runs
    await open("/next/pane/pay");
    await see(page.locator(".composer").getByText("gpt-6.3-astra"));
    equal(await pill.count(), 0);
  } },

  "what is selected in a reply is quoted, or commented on for the next message": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.another("pay", talk({ type: "user", text: "왜 두 번?" }, { type: "text", text: "원인은 재시도였습니다.\n\n한 번 더 보냅니다." }, { type: "text", text: "고쳤습니다." }));
    // left waiting by the old client
    await page.addInitScript(`localStorage["ovis:pane-lifetime:local"] = "first"; localStorage.seeded ??= localStorage["ovis:reply-comments:pay"] = JSON.stringify([{ id: "a", quote: "an old one", comment: "still there" }])`);
    await open();
    const chip = page.getByRole("button", { name: /comments? / }), select = (from: string, to = from): Promise<void> => page.evaluate(`{
      const [from, to] = ${JSON.stringify([from, to])}.map((text) => { const all = document.createTreeWalker(document.querySelector(".scroller"), NodeFilter.SHOW_TEXT); while (all.nextNode()) if (all.currentNode.data.includes(text)) return all.currentNode; });
      getSelection().setBaseAndExtent(from, 0, to, to.length);
    }`);
    await see(chip.filter({ hasText: "1 comment on the reply" }));
    const comment = page.getByRole("button", { name: "Comment", exact: true });
    // what the PC tells may be drawn over what was selected
    const offered = (): Promise<void> => until(async () => { await select("원인은", "한 번 더"); await Bun.sleep(100); return comment.isVisible(); });
    await see(page.getByText("고쳤습니다."));
    // the words of two replies have no one place to be quoted from, and a person's own are none
    for (const [from, to] of [["한 번 더 보냅니다.", "고쳤습니다."], ["왜 두 번?"]] as const) { await select(from, to); await Bun.sleep(100); equal(await comment.count(), 0); }
    await offered();
    await comment.tap();
    await page.getByRole("textbox", { name: "Comment" }).fill("왜 재시도?");
    // what is not saved yet outlives the page
    await page.reload();
    await see(page.getByText("고쳤습니다."));
    await offered();
    await comment.tap();
    equal(await page.getByRole("textbox", { name: "Comment" }).inputValue(), "왜 재시도?");
    await page.getByRole("button", { name: "Save", exact: true }).tap();
    await see(chip.filter({ hasText: "2 comments on the reply" }));
    // a command goes without them
    await write(page, "/clear");
    await until(() => pc.typed.length === 1);
    await see(chip.filter({ hasText: "2 comments on the reply" }));
    await chip.first().tap();
    await page.getByRole("button", { name: /^Remove comment: / }).first().tap();
    await see(chip.filter({ hasText: "1 comment on the reply" }));
    await page.keyboard.press("Escape");
    // what an agent wrote is not put behind a command, which would run it
    await box(page).fill("!ls");
    await select("고쳤습니다.");
    equal(await page.getByRole("button", { name: "Quote", exact: true }).getAttribute("aria-disabled"), "true");
    await box(page).fill("하나 더");
    // the old client is sending it: it goes out once
    const sending = "localStorage['ovis:composer-sending:ovis:composer-draft:pay']";
    await page.evaluate(`${sending} = JSON.stringify({ sent: "", at: Date.now() })`);
    await box(page).fill("하나");
    await see(page.getByText("1 comment waiting"));
    await page.evaluate(`delete ${sending}`);
    await box(page).fill("하나 더");
    await select("고쳤습니다.");
    await page.getByRole("button", { name: "Quote", exact: true }).tap();
    equal(await box(page).inputValue(), "하나 더\n\n> 고쳤습니다.\n\n");
    await page.getByRole("button", { name: "Send", exact: true }).tap();
    await until(() => pc.typed.length === 2);
    // WebKit leaves no empty line between two paragraphs
    deepEqual(pc.typed.map((typed) => typed.replace("\n>\n", "\n")), ["pay gets /clear", "pay gets > 원인은 재시도였습니다.\n> 한 번 더 보냅니다.\n왜 재시도?\n\n하나 더\n\n> 고쳤습니다.\n\n"]);
    equal(await chip.count(), 0);
  } },

  "a side question is asked beside the conversation, which hears nothing of it": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.another("pay", talk({ type: "user", text: "왜 두 번?" }, { type: "text", text: "고쳤습니다." }));
    await open();
    await see(page.getByText("고쳤습니다."));
    await write(page, "/btw");
    await see(page.getByText("Write your question after /btw."));
    const answered = Promise.withResolvers<void>(), card = page.getByRole("region", { name: "Side question" });
    pc.answering = answered.promise;
    await write(page, "/btw 재시도는 몇 번?");
    await see(card.getByText("Asking the agent…"));
    equal(await box(page).inputValue(), "");
    pc.aside = { answer: "세 번, **5초**마다.\n\n그 뒤에는 멈춥니다." };
    answered.resolve();
    await see(card.locator("strong", { hasText: "5초" }));
    pc.aside = { answer: "설정 파일에." };
    await card.getByRole("textbox", { name: "Ask a follow-up…" }).fill("어디에 있어?");
    await page.keyboard.press("Enter");
    await see(card.getByText("설정 파일에."));
    deepEqual(pc.asides.map(({ question, before }) => [question, before.map(({ question }) => question)]), [["재시도는 몇 번?", []], ["어디에 있어?", ["재시도는 몇 번?"]]]);
    await card.getByRole("textbox", { name: "Ask a follow-up…" }).fill("그리고");
    // another one folds it, and what found no answer says why and gives the words back
    pc.aside = { failed: "no_conversation" };
    await write(page, "/btw 또?");
    await see(card.getByText("There's no saved conversation to ask about yet."));
    equal(await box(page).inputValue(), "/btw 또?");
    // unless something else is written by then: they stay on the card, also behind the next one
    const refused = Promise.withResolvers<void>();
    pc.answering = refused.promise;
    await write(page, "/btw 셋째");
    await box(page).fill("다른 말");
    refused.resolve();
    await see(card.getByText("There's no saved conversation to ask about yet."));
    equal(await box(page).inputValue(), "다른 말");
    await box(page).fill("");
    await write(page, "/btw 넷째");
    await until(async () => await box(page).inputValue() === "/btw 넷째");
    await box(page).fill("");
    await see(page.getByRole("button", { name: "Open side question: 셋째" }));
    await card.getByRole("button", { name: "Close" }).tap();
    await page.getByRole("button", { name: "Open side question: 재시도는 몇 번?" }).tap();
    equal(await card.getByRole("textbox", { name: "Ask a follow-up…" }).inputValue(), "그리고");
    await card.getByRole("button", { name: "More actions" }).tap();
    await page.getByRole("menuitem", { name: "Add to message" }).or(page.getByRole("button", { name: "Add to message" })).tap();
    equal(await box(page).inputValue(), "> /btw 재시도는 몇 번?\n> 세 번, **5초**마다.\n>\n> 그 뒤에는 멈춥니다.\n> /btw 어디에 있어?\n> 설정 파일에.");
    deepEqual(pc.typed, []);
  } },

  "pictures somebody sent, a tool answered with, the agent drew or a reply names are shown, and a press makes them large": { async walk({ page, pc, open }) {
    const dot = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    pc.files.set("/home/me/shop/shots/new.svg", '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="60"/>');
    const said = talk({ type: "user", text: "what is on this?", pictures: 2 }, { type: "tool", name: "Read", summary: "shots/old.png", pictures: 1 }, { type: "text", text: "Now it is ![the new page](shots/new.svg) and not ![gone](shots/gone.png) nor ![elsewhere](https://pictures.invalid/a.png)" });
    for (const at of ["0/0", "0/1", "1/0"]) pc.pictures.set(said[Number(at[0])]!.id + at.slice(1), dot);
    const asked: string[] = [];
    page.on("request", (request) => { if (request.url().includes("pictures.invalid")) asked.push(request.url()); });
    await open("/next/pane/count");
    pc.another("count", said);
    const chat = page.getByRole("log"), wide = (image: Locator): Promise<number> => image.evaluate((one) => (one as unknown as { naturalWidth: number }).naturalWidth);
    for (const n of [1, 2]) await until(async () => await wide(chat.getByRole("button", { name: `Picture ${n} of 2` }).locator("img")) === 1);
    await until(async () => await wide(chat.getByRole("button", { name: "the new page" }).locator("img")) === 80);
    // one that is not there, and one that would tell another server who reads, are links
    await see(chat.getByRole("link", { name: "gone" }));
    equal(await chat.getByRole("link", { name: "elsewhere" }).getAttribute("href"), "https://pictures.invalid/a.png");
    await chat.getByRole("button", { name: /old\.png/ }).tap();
    await until(async () => await wide(chat.getByRole("button", { name: "Picture", exact: true }).locator("img")) === 1);
    await chat.getByRole("button", { name: "Picture 2 of 2" }).tap();
    const large = page.getByRole("dialog", { name: "Picture 2 of 2" });
    await see(large);
    await page.goBack();
    await large.waitFor({ state: "hidden" });
    // what the agent drew stands among its words
    const drawn = talk({ type: "user", text: "draw a till" }, { type: "text", text: "", pictures: 1 }, { type: "text", text: "There it is." });
    pc.pictures.set(`${drawn[1]!.id}/0`, dot);
    pc.another("count", drawn);
    await see(chat.getByText("There it is."));
    await until(async () => await wide(chat.getByRole("button", { name: "Picture", exact: true }).locator("img")) === 1);
    deepEqual(asked, []);
  } },

  "what a tool saw stands below its folded line, requests that were tried again are one line, and a chart of Codex is a card": { /* all of it is on the screen, so nobody leaves it in the middle of a turn, which then stays open */ size: { width: 390, height: 1600 }, async walk({ page, pc, open }) {
    const dot = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    pc.files.set("/home/me/shop/chart.html", "<h1>Sales</h1>");
    const failed = { type: "note" as const, text: "API Error: 529 Overloaded", failed: true };
    const said = talk({ type: "user", text: "look at the shop" }, { type: "tool", name: "browser_take_screenshot", summary: "home", pictures: 1 }, { type: "tool", name: "Bash", summary: "ls" }, { type: "tool", name: "browser_take_screenshot", summary: "cart", pictures: 1 },
      failed, failed, failed, { type: "text", text: 'Here it is.\n\uE200visualize\uE202{"path": "/home/me/shop/chart.html", "title": "Sales by month"}\uE201\nMore soon.' });
    for (const n of [1, 3]) pc.pictures.set(`${said[n]!.id}/0`, dot);
    await open("/next/pane/count");
    pc.another("count", said);
    const chat = page.getByRole("log"), pictures = chat.getByRole("button", { name: /^Picture \d of 2$/ });
    await until(async () => await pictures.count() === 2);
    await until(async () => await pictures.last().locator("img").evaluate((one) => (one as unknown as { naturalWidth: number }).naturalWidth) === 1);
    // open they stand at their own steps, and nobody has to press again
    const own = chat.getByRole("button", { name: /^Picture/ });
    await chat.getByRole("button", { name: /command/ }).first().tap();
    await until(async () => await pictures.count() === 0 && await own.count() === 2);
    const tries = chat.getByText("3 requests failed, then it was tried again");
    await see(tries);
    equal(await chat.getByText("API Error: 529 Overloaded").first().isVisible(), false);
    await tries.tap();
    await until(async () => await chat.locator("li").getByText("API Error: 529 Overloaded").count() === 3);
    const chart = chat.getByRole("link", { name: /Sales by month/ });
    await see(chart);
    await see(chat.getByText("More soon."));
    equal(await chat.getByText("visualize").count(), 0);
    // the same under the one line of a turn that was over before somebody came
    await page.reload();
    await until(async () => await pictures.count() === 2);
    equal(await tries.count(), 0);
    await chat.getByRole("button", { name: /3 failed/ }).tap();
    await until(async () => await pictures.count() === 0 && await own.count() === 2);
    await see(tries);
    equal(await chart.evaluate((one) => getComputedStyle(one as unknown as Element).textDecorationLine), "none");
    await chart.tap();
    await until(() => decodeURIComponent(page.url()).includes("chart.html"));
    await open("/next/pane/count");
    // the last one says itself what went wrong
    pc.another("count", talk({ type: "user", text: "again" }, failed, failed));
    await see(chat.getByText("Request failed"));
    await see(chat.getByText("A request failed, then it was tried again"));
    // of many the last ones, and how many more there are
    const many = talk({ type: "user", text: "all of them" }, { type: "tool", name: "browser_take_screenshot", summary: "all", pictures: 10 }, { type: "text", text: "Seen." });
    for (let n = 0; n < 10; n++) pc.pictures.set(`${many[1]!.id}/${n}`, dot);
    pc.another("count", many);
    await see(chat.getByText("+4", { exact: true }));
    // that stands there before what draws them has come
    await until(async () => await own.count() === 6);
  } },

  "the words under a picture in an answer stay where they are as it comes again": { /* a picture out of sight is not fetched */ size: { width: 1280, height: 1400 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    // `shape` has no size of its own, and `broad` stands in a table
    const drawings = { wide: 'width="1600" height="900"', tall: 'width="300" height="400"', broad: 'width="1280" height="720"', shape: 'viewBox="0 0 80 40"' }, names = Object.keys(drawings);
    for (const [name, size] of Object.entries(drawings)) pc.files.set(`/home/me/shop/${name}.svg`, `<svg xmlns="http://www.w3.org/2000/svg" ${size}/>`);
    pc.another("count", talk({ type: "text", text: "First\n\n![wide](wide.svg)\n\nSecond\n\n![tall](tall.svg)\n\nThird\n\n| Before | After |\n|---|---|\n| ![broad](broad.svg) | ![shape](shape.svg) |\n\nFourth" }));
    // an app that reaches the PC by itself has to bring them again each time; the browser may still have them
    await page.addInitScript(`globalThis.ovisWay = (near) => ({ ...near, address: async (url, over) => {
      const made = URL.createObjectURL(await (await near.fetch(url, { signal: over })).blob());
      over.addEventListener("abort", () => URL.revokeObjectURL(made));
      return made;
    } });`);
    const picture = (name: string): Locator => page.getByRole("log").getByRole("button", { name, exact: true }), goes = (to: RegExp): Promise<void> => page.locator(".agents").getByRole("link", { name: to }).click();
    /** How far the words stand from each other in every frame since it was asked last. */
    const rooms = (): Promise<string[]> => page.evaluate<string[]>("[...rooms.splice(0)]");
    const areDrawn = (): Promise<void> => until(async () => (await Promise.all(names.map((name) => picture(name).locator("img").evaluate((one) => {
      const { currentSrc, naturalWidth, style } = one as unknown as { currentSrc: string; naturalWidth: number; style: { width: string } };
      // it is given its room a moment after it came
      return currentSrc.startsWith("blob:") && style.width !== "" && naturalWidth;
    })))).join() === "1600,300,1280,300");
    await open("/next/pane/count");
    await areDrawn();
    await page.evaluate(`rooms = []; (function look() {
      const tops = ["First", "Second", "Third", "Fourth"].map((words) => [...document.querySelectorAll("[role=log] p")].find((one) => one.textContent === words)?.getBoundingClientRect().top), room = tops.slice(1).map((top, i) => Math.round(top - tops[i])).join();
      if (tops.at(-1) && rooms.at(-1) !== room) rooms.push(room);
      requestAnimationFrame(look);
    })();`);
    await until(async () => await page.evaluate("rooms.length") !== 0);
    const [room] = await rooms();
    await goes(/재시도 테스트/);
    await gone(picture("tall"));
    const { promise, resolve } = Promise.withResolvers<void>();
    pc.reading = promise;
    await goes(/재고 세기/);
    await see(picture("tall"));
    await Bun.sleep(300);
    resolve();
    await areDrawn();
    await Bun.sleep(300);
    deepEqual(await rooms(), [room]);
    // the file is another one by now, and shown again: the one that stands there keeps its shape, also where it is drawn anew
    pc.files.set("/home/me/shop/tall.svg", `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="300"/>`);
    pc.say("count", { type: "text", id: "later", at: Date.now(), text: "Fifth\n\n![later](tall.svg)" });
    await until(async () => await picture("later").locator("img").evaluate((one) => (one as unknown as { naturalWidth: number }).naturalWidth) === 1200);
    await picture("tall").click();
    await see(page.getByRole("dialog"));
    await page.keyboard.press("Escape");
    await gone(page.getByRole("dialog"));
    await Bun.sleep(300);
    deepEqual(await rooms(), [room]);
  } },
  "a diagram, a formula and a drawing are drawn, and nothing in them reaches the page or another server": { async walk({ page, pc, open }) {
    const away: string[] = [], evil = "<img src='https://away.example/a.png' onerror='document.title=1'>";
    page.on("request", (request) => { if (request.url().includes("away.example")) away.push(request.url()); });
    const fence = (language: string, code: string): string => `\`\`\`${language}\n${code}\n\`\`\``;
    pc.another("pay", talk({ type: "text", text: [
      fence("mermaid", `%%{init: {"securityLevel": "loose"}}%%\nflowchart LR\n  title["${evil}주문"] --> B\n  click B "javascript:document.title=1"`),
      fence("mermaid", "flowchart LR\n  이건 -->|"),
      fence("mermaid", `flowchart LR\n  A@{ img: "https://away.example/shape.png", label: "그림" }`),
      fence("mermaid", `---\nconfig:\n  arrowMarkerAbsolute: true\n---\nflowchart LR\n  C[열기] --> D`),
      fence("svg", `<svg viewBox="0 0 40 20"><title>재고</title><rect width="40" height="20" fill="var(--accent)" onclick="document.title=1"/><script>document.title=1</script><image href="https://away.example/b.png"/></svg>`),
      "질량은 $E = mc^2$ 이고, 값은 $5 와 $10. $\\href{https://away.example}{x}$",
      "$$\\nosuchthing$$",
    ].join("\n\n") }));
    await open();
    const drawn = page.locator(".says img");
    await see(page.getByRole("img", { name: "재고" }));
    await until(async () => await drawn.count() === 3);
    for (const image of await drawn.all()) equal(await image.evaluate(async (one) => { const image = one as unknown as { decode(): Promise<void>; naturalWidth: number; src: string }; await image.decode(); return image.naturalWidth > 20 && image.src.startsWith("data:image/svg+xml,"); }), true);
    // what cannot be drawn stays as it was written
    await see(page.locator("code", { hasText: "이건 -->|" }));
    await see(page.locator("code", { hasText: "shape.png" }));
    await see(page.getByText("$$\\nosuchthing$$"));
    await see(page.locator(".katex", { hasText: "mc" }));
    await see(page.getByText("값은 $5 와 $10."));
    equal(await page.locator(".says svg:not(.lucide), .says .katex a").count(), 0);
    // quoted, it is what was written: its signs alone say something else
    await page.evaluate(`{ const line = [...document.querySelectorAll(".says p")].find((one) => one.textContent.includes("질량은")); getSelection().setBaseAndExtent(line.firstChild, 0, line.querySelector(".katex-html").lastChild, 0); }`);
    await page.getByRole("button", { name: "Quote", exact: true }).tap();
    equal(await box(page).inputValue(), "> 질량은 $E = mc^2$\n\n");
    // over the whole window, and back
    await page.getByRole("button", { name: "Enlarge diagram" }).first().tap();
    const whole = page.getByRole("dialog");
    await whole.getByRole("button", { name: "Zoom in" }).tap();
    await see(whole.getByText(/^(?:1[1-9]\d|[2-9]\d\d)%$/));
    await whole.getByRole("button", { name: "Close" }).tap();
    await until(async () => await whole.count() === 0);
    // a phone's own back closes it too, and leads nowhere else
    const { pathname } = new URL(page.url());
    await page.getByRole("button", { name: "Enlarge diagram" }).first().tap();
    await see(whole);
    await page.goBack();
    await until(async () => await whole.count() === 0);
    equal(new URL(page.url()).pathname, pathname);
    deepEqual(away, []);
    equal(await page.title() === "1", false);
  } },

  "an answer with a formula in it is copied with its lines, its table and the formula as it was written": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.another("count", talk({ type: "user", text: "Why?" }, { type: "text", text: "## What I found\n\nTwo things.\n\nThe area is $a^2$ here.\n\nSee [the guide](https://example.com/b), `https://example.com/a` and `src/pay.ts` for $x$.\n\n- one\n- two\n\n| Step | Before |\n| --- | --- |\n| Install | 41 s |\n\n$$E = mc^2$$\n\nThe end." }));
    await open("/next/pane/count");
    await until(async () => await page.locator(".katex").count() === 3);
    await page.evaluate(`addEventListener("copy", ({ clipboardData }) => { globalThis.took = clipboardData.getData("text/plain"); });
      { const says = document.querySelector(".says:has(.katex)"); getSelection().setBaseAndExtent(says, 0, says, says.childNodes.length); }`);
    await page.keyboard.press("Control+c");
    const took = await page.evaluate("globalThis.took") as string, lines = took.split(/\n+/).map((line) => line.trim());
    for (const line of ["What I found", "Two things.", "The area is $a^2$ here.", "See the guide, https://example.com/a and src/pay.ts for $x$.", "one", "two", "Step\tBefore", "Install\t41 s", "$$E = mc^2$$", "The end."]) ok(lines.includes(line), `${line} in ${JSON.stringify(took)}`);
    equal(/MD|CSV/.test(took), false);
    // nothing of it stays on the page, and what is marked stays marked
    equal(await page.locator(".katex").count(), 3);
    ok((await page.evaluate("getSelection().toString()") as string).includes("The end."));
    // from one message into the next: those out of sight are not laid out
    await page.evaluate(`{ const all = document.querySelector("[role=log]"); getSelection().selectAllChildren(all); }`);
    await page.keyboard.press("Control+c");
    const both = await page.evaluate("globalThis.took") as string;
    for (const line of ["Why?", "The area is $a^2$ here.", "$$E = mc^2$$", "The end."]) ok(both.includes(line), `${line} in ${JSON.stringify(both)}`);
    // a formula alone keeps both its signs
    await page.evaluate(`{ const maths = document.querySelector(".katex-display .katex-html"); getSelection().selectAllChildren(maths); }`);
    await page.keyboard.press("Control+c");
    equal(await page.evaluate("globalThis.took"), "$$E = mc^2$$");
  } },

  "a screenshot opens as a whole, can be kept, and a press beside it closes it": { async walk({ page, pc, open }) {
    const path = "/home/me/shop/.ovis/2a1b2c3d-phone.svg";
    pc.files.set(path, '<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="2340"><rect width="1080" height="2340" fill="teal"/></svg>');
    pc.another("count", talk({ type: "user", text: `What is this?\n${path}` }, { type: "text", text: "A phone." }));
    await open("/next/pane/count");
    await page.getByRole("log").getByRole("button", { name: "phone.svg" }).tap();
    const whole = page.getByRole("dialog", { name: "phone.svg" }), image = whole.getByRole("img"), room = page.viewportSize()!;
    await see(image);
    const { x, y, width, height } = (await image.boundingBox())!;
    ok(x >= 0 && y >= 0 && x + width <= room.width && y + height <= room.height, JSON.stringify([x, y, width, height]));
    // a link, or a button in a client that a PC serves; the PC gives the file its name
    const [file] = await Promise.all([page.waitForEvent("download"), whole.getByLabel("Download", { exact: true }).click()]);
    equal(file.suggestedFilename().endsWith("phone.svg"), true);
    // on the picture a press does nothing, beside it one is done with it
    await page.touchscreen.tap(room.width / 2, room.height / 2);
    await Bun.sleep(400);
    await see(whole);
    await page.touchscreen.tap(4, room.height / 2);
    await until(async () => await whole.count() === 0);
  } },

  "of pictures that stand together one leads to the next, and each can be copied": { async walk({ page, pc, open }) {
    const paths = ["one", "two", "three"].map((name) => `/home/me/shop/.ovis/2a1b2c3d-${name}.svg`);
    for (const [i, path] of paths.entries()) if (i !== 1) pc.files.set(path, `<svg xmlns="http://www.w3.org/2000/svg" width="${200 + i}" height="100"><rect width="300" height="100" fill="teal"/></svg>`);
    pc.another("count", talk({ type: "user", text: `Which one?\n${paths.join("\n")}` }, { type: "text", text: "The first." }));
    await open("/next/pane/count");
    // the second one is not on the PC any more, and is passed over
    await see(page.getByRole("log").getByText("two.svg"));
    await page.getByRole("log").getByRole("button", { name: /one\.svg/ }).tap();
    const large = page.getByRole("dialog"), wide = (): Promise<number> => large.getByRole("img").evaluate((image) => (image as unknown as { naturalWidth: number }).naturalWidth);
    await see(large.getByText("1 / 2"));
    await large.getByRole("button", { name: "Next image" }).tap();
    await see(large.getByText("2 / 2"));
    await until(async () => await wide() === 202);
    await page.keyboard.press("ArrowRight");
    await until(async () => await wide() === 200);
    if (page.context().browser()!.browserType().name() === "chromium") {
      await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
      // all pages share the clipboard, and another one may copy at any time: what the browser took from this one is looked at
      await page.evaluate("{ const { clipboard } = navigator, { write } = clipboard; clipboard.write = async (all) => { await write.call(clipboard, all); globalThis.took = all; }; }");
      await large.getByRole("button", { name: "Copy image" }).tap();
      await see(large.getByText("Image copied."));
      equal(await page.evaluate(`took[0].getType("image/png").then(createImageBitmap).then(({ width }) => width)`), 200);
    }
    // back closes it once, however many were seen
    await page.goBack();
    await until(async () => await large.count() === 0);
    ok(page.url().endsWith("/pane/count"));
  } },

  "on a phone the page an agent opened is in reach, and an address written as code is a link": { async walk({ page, pc, open }) {
    pc.another("count", talk({ type: "user", text: "Where?" }, { type: "text", text: "At `https://example.com/a?b=c` and `https://example.com/find?tags[]=chat`, not at `https://…`, `https://example.com/v1/:id`, `https://example.com/$ID` or `npm test`." }));
    pc.change("count", { page: { url: "https://example.com/docs", at: Date.now() } });
    await open("/next/pane/count");
    const link = page.getByRole("link", { name: "example.com/docs", exact: true });
    await see(link);
    for (const one of [link, page.getByRole("button", { name: "Dismiss" })]) equal(await one.evaluate((at) => { const { left, top, width, height } = (at as unknown as Element).getBoundingClientRect(), hit = document.elementFromPoint(left + width / 2, top + height / 2); return hit !== null && (at as unknown as Element).contains(hit); }), true);
    // as wide as the box for messages
    const [line, message] = await Promise.all([page.locator(".opened > p"), page.locator(".composer form")].map(async (one) => (await one.boundingBox())!));
    ok(Math.abs(line!.x - message!.x) < 2 && Math.abs(line!.width - message!.width) < 4, JSON.stringify([line, message]));
    equal(await page.getByRole("log").getByRole("link", { name: "https://example.com/a?b=c", exact: true }).getAttribute("href"), "https://example.com/a?b=c");
    equal(await page.getByRole("log").getByRole("link").count(), 2);
    pc.change("count", { page: undefined });
  } },

  "what an agent does by a name is picked from a list, at the start of a message and within one": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.commands = [{ name: "compact", about: "Summarize" }, { name: "deploy", about: "Ship it", sign: "$", inside: true }, { name: "review", about: "Look it over", inside: true }];
    await open();
    const rows = page.getByRole("option");
    await box(page).fill("/om");
    await see(rows.filter({ hasText: "/compact" }));
    equal(await rows.count(), 1);
    await page.keyboard.press("Enter");
    equal(await box(page).inputValue(), "/compact ");
    // in the middle of one only what counts there, and only from its beginning
    await box(page).fill("고친 뒤 /c");
    equal(await rows.count(), 0);
    // what stands before and after it stays, down to the end of the line
    const back = async (steps: number): Promise<void> => { for (let i = 0; i < steps; i++) await page.keyboard.press("ArrowLeft"); };
    await box(page).fill("고친 뒤 /rev\n그리고 끝");
    await back(6);
    await see(rows.filter({ hasText: "/review" }));
    equal(await rows.count(), 1);
    await page.keyboard.press("Escape");
    equal(await rows.count(), 0);
    await box(page).fill("고친 뒤 /rev 그리고");
    await back(5);
    await see(rows.filter({ hasText: "/review" }));
    await page.keyboard.press("Tab");
    equal(await box(page).inputValue(), "고친 뒤 /review 그리고");
    // a path and a price are none
    await box(page).fill("/usr/bin");
    await back(7);
    equal(await rows.count(), 0);
    await box(page).fill("값은 $5");
    equal(await rows.count(), 0);
    await box(page).fill("$");
    await rows.filter({ hasText: "$deploy" }).tap();
    equal(await box(page).inputValue(), "$deploy ");
    equal(await rows.count(), 0);
    deepEqual(pc.typed, []);
  } },

  "work is one line, and all of it on demand": { async walk({ page, pc, open }) {
    pc.details.set("e1", { given: { file_path: "src/routes/payments.ts" }, answer: "the whole file" });
    await open();
    const work = page.getByRole("button", { name: /2 files edited, 1 read · 3 commands/ });
    await show(work);
    await Bun.sleep(300);
    await work.tap();
    await page.getByRole("button", { name: /src\/routes\/payments.ts/ }).first().tap();
    await see(page.getByText("the whole file"));

    // a change by its lines, a command as one types it, a plan by its steps
    pc.another("pay", talk({ type: "tool", name: "Edit", summary: "src/a.ts" }, { type: "tool", name: "Bash", summary: "Run the tests" }, { type: "tool", name: "TodoWrite", summary: "Plan" }, { type: "tool", name: "exec", summary: "git status" }));
    pc.details.set("e0", { given: { file_path: "src/a.ts", old_string: "one\ntwo\nthree", new_string: "one\n2\nthree" }, answer: "The file was updated" });
    pc.details.set("e1", { given: { command: "bun test\nbun run lint", description: "Run the tests" }, answer: Array.from({ length: 40 }, (_, i) => `test ${i + 1}`).join("\n") });
    pc.details.set("e2", { given: { todos: [{ content: "Look", status: "completed" }, { content: "Write", status: "in_progress" }] }, answer: null });
    pc.details.set("e3", { given: { command: "git status", script: "await run('git status');\nawait run('rm -rf build');", cwd: "/home/me/shop" }, answer: null });
    await page.getByRole("button", { name: /1 file edited · 2 commands/ }).tap();
    for (const name of [/src\/a.ts/, /Run the tests/, /^Updated the plan$/, /git status/]) await page.getByRole("button", { name }).tap();
    const lines = async (): Promise<string[]> => (await page.locator(".work pre").first().locator("div div").allTextContents()).map((line) => line.trimEnd());
    await until(async () => JSON.stringify(await lines()) === JSON.stringify(["  one", "- two", "+ 2", "  three"]));
    equal(await page.getByText("The file was updated").count(), 0);
    await see(page.getByText("bun run lint"));
    // a script by all of it, and not by the first command in it alone
    await see(page.getByText("rm -rf build"));
    await see(page.getByText("cwd: /home/me/shop"));
    equal(await page.getByText("description").count(), 0);
    equal(await page.getByText("test 20").count(), 0);
    await page.getByRole("button", { name: "Show all 40 lines" }).tap();
    await see(page.getByText("test 20"));
    await see(page.getByRole("listitem").filter({ hasText: "Write" }).last());
  } },

  "a folded line counts files and not calls, and tells how long just that took; a single step stands there itself": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "working", since: Date.now() - 3_600_000 });
    const step = (name: string, summary = name, ok = true): { type: "tool"; name: string; summary: string; ok: boolean } => ({ type: "tool", name, summary, ok });
    // a minute lies between each of them and the next
    const all = talk({ type: "user", text: "Fix it" }, step("Read", "/home/me/shop/src/a.ts"), step("Read", "src/a.ts"), step("Read", "src/b.ts"), step("Edit", "src/a.ts"), step("Edit", "src/a.ts"), step("Grep", "total"), step("Bash", "bun test"), { type: "text", text: "Found it." },
      step("mcp__brave__navigate_page", "http://localhost:3000"), step("mcp__brave__click"), step("apply_patch", "src/b.ts, src/c.ts"), step("Skill", "review"), step("TaskUpdate"), { type: "text", text: "Once more." }, step("Bash", "bun run build", false), { type: "text", text: "It does not build.", ends: true });
    pc.another("pay", all.slice(0, -1));
    pc.details.set("e15", { given: { command: "bun run build" }, answer: "no such module" });
    await open();
    const lines = page.locator(".work > button");
    await until(async () => await lines.count() === 3);
    // a turn that somebody saw at work is not folded at its end
    pc.say("pay", all.at(-1)!);
    await see(page.getByText("It does not build."));
    pc.change("pay", { status: "idle" });
    await until(async () => (await lines.last().textContent())!.endsWith("in all)"));
    deepEqual(await lines.allTextContents(), ["1 file edited, 2 read · 1 search · 1 command · 8m", "2 files edited · Updated the plan · brave ×2 · Skill · 6m", "Ran bun run build· failed · 2m (16m in all)"]);
    await lines.nth(1).tap();
    deepEqual(await page.locator(".work li").allTextContents(), ["brave: navigate_page http://localhost:3000", "brave: click", "Edited src/b.ts, src/c.ts", "Skill review", "Updated the plan"]);
    // what it was given and answered, by one press, and nothing says its name twice
    await lines.nth(2).tap();
    await see(page.getByText("no such module"));
    equal(await page.getByRole("button", { name: /bun run build/ }).count(), 1);
    await lines.nth(2).tap();
    await gone(page.getByText("no such module"));
    // on the narrowest phone too all of it is there, with what failed and how long it took
    await page.setViewportSize({ width: 320, height: 700 });
    await show(lines.nth(0));
    deepEqual(await lines.evaluateAll((all) => all.slice(0, 2).map((line) => { const text = line.querySelector("span")!; return text.scrollHeight <= text.clientHeight + 1 && line.scrollHeight <= line.clientHeight + 1; })), [true, true]);
  } },

  "a step that somebody opened stays open when a question or another step follows, and a file that waits for a yes is not changed yet": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "working", since: Date.now() - 600_000 });
    const [go, look, test] = talk({ type: "user", text: "Fix it" }, { type: "text", text: "I look.", update: true }, { type: "tool", name: "Bash", summary: "bun test", ok: null });
    pc.another("pay", [go!, look!, test!]);
    pc.details.set("e2", { given: { command: "bun test" }, answer: "all 12 pass" });
    await open();
    const work = page.locator(".work"), line = work.locator("> button"), answer = work.getByText("all 12 pass");
    // what it is at stands in the line, and one press opens that
    await line.tap();
    await see(answer);
    equal(await work.locator("li button[aria-expanded]").count(), 0);
    asks(pc, "pay");
    await until(async () => await line.textContent() === "Needs you ·Command bun test");
    ok(await answer.isVisible());
    // it runs, ends, and the next one waits for a yes: now each has a line of its own
    pc.say("pay", { ...test!, ok: true } as Entry, { type: "tool", id: "next", at: Date.now(), name: "Edit", summary: "/home/me/shop/src/a.ts", ok: null, detail: true });
    await until(async () => await line.textContent() === "Needs you · 1 command");
    deepEqual([await answer.isVisible(), await work.locator("li button[aria-expanded]").allTextContents()], [true, ["Ran bun test", "Edit /home/me/shop/src/a.ts"]]);
    pc.say("pay", { type: "tool", id: "next", at: Date.now(), name: "Edit", summary: "/home/me/shop/src/a.ts", ok: true, detail: true });
    await until(async () => await line.textContent() === "Needs you · 1 file edited · 1 command");
    ok(await answer.isVisible());
  } },

  "no word of a table is dropped, an address in brackets ends with them, a task has a box, and three clicks take a last paragraph": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.another("count", talk({ type: "user", text: "How?" }, { type: "text", text: "| Step | Command |\n| --- | --- |\n| one | git log | head |\n| two | `cat a | wc -l` |\n| three | a \\| b | |\n| four | `grep -E \"foo|bar\" a` |\n| five | make || true |\n\nSee (https://ko.wikipedia.org/wiki/대한민국)에서.\n\n- [x] done\n\n- [ ] open\n\nThis is the end." }));
    await open("/next/pane/count");
    const says = page.locator(".says").last();
    await see(says.getByRole("cell", { name: "git log | head", exact: true }));
    deepEqual(await says.getByRole("cell").allInnerTexts(), ["one", "git log | head", "two", "cat a | wc -l", "three", "a | b", "four", 'grep -E "foo|bar" a', "five", "make || true"]);
    equal(await says.locator("td code").first().innerText(), "cat a | wc -l");
    equal(decodeURI((await says.getByRole("link").getAttribute("href"))!), "https://ko.wikipedia.org/wiki/대한민국");
    ok((await says.locator("p", { hasText: "wikipedia" }).innerText()).endsWith(")에서."));
    const boxes = await says.getByRole("checkbox").all();
    deepEqual(await Promise.all(boxes.map((one) => one.isChecked())), [true, false]);
    // each has a look of its own, and a gap to the words beside it
    for (const [i, words] of ["done", "open"].entries()) {
      const [square, text] = await Promise.all([boxes[i]!.boundingBox(), says.locator(".task").getByText(words).evaluate((one) => { const range = document.createRange(); range.selectNodeContents(one as unknown as Node); const { x, y, height } = range.getBoundingClientRect(); return { x, y, height }; })]);
      ok(text.x - square!.x - square!.width >= 5 && square!.y > text.y - 4 && square!.y < text.y + text.height, JSON.stringify([square, text]));
      equal(await boxes[i]!.evaluate((one) => getComputedStyle(one as unknown as Element).appearance), "none");
      equal(await boxes[i]!.getAttribute("aria-label"), words);
    }
    await says.getByText("This is the end.").click({ clickCount: 3 });
    await see(page.getByRole("button", { name: "Quote" }));
    await page.getByRole("button", { name: "Quote" }).click();
    ok((await box(page).inputValue()).startsWith("> This is the end.\n"), await box(page).inputValue());
  } },

  "what led to the last words of a turn is one line once it is over, and a press brings all of it back in its order": { size: { width: 1100, height: 800 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "idle" });
    const step = (name: string, summary: string, ok = true) => ({ type: "tool" as const, name, summary, ok }), a = "/home/me/shop/src/a.ts";
    pc.another("pay", talk({ type: "user", text: "Fix it" }, { type: "text", text: "I look first." }, step("Read", a), step("Edit", a), { type: "note", text: "Two remarks", of: "session", title: "review" }, { type: "note", text: "", of: "task", title: "bun run build", ended: "failed" }, { type: "note", text: "Overloaded", failed: true },
      { type: "text", text: "Found it." }, step("Bash", "bun test", false), step("Bash", "bun run fix"), { type: "text", text: "It is done." },
      { type: "files", changed: [a] }, { type: "user", text: "And the docs?" }, step("Bash", "bun run docs"), { type: "text", text: "They are fine." }));
    await page.addInitScript("Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text) => { globalThis.taken = text; } } })");
    await open();
    const log = page.getByRole("log"), line = log.getByRole("button", { name: /^Worked/ }), steps = log.locator("[data-within] li");
    const ids = (): Promise<(string | null)[]> => log.locator(".row:not(.ends)").evaluateAll((rows) => rows.map((row) => row.getAttribute("data-id"))), folded = ["e0", "turn:e9", "e10", "e11", "e12", "e13", "e14"];
    const copy = log.locator("[data-id='foot:e1']").getByRole("button", { name: "Copy as markdown" }), copies = async (words: string): Promise<void> => { await show(copy); await copy.click(); await until(async () => await page.evaluate("globalThis.taken") === words); };
    await see(line);
    // what went wrong on the way counts, also a request that it got over, and what came from others; and a single step stands there itself
    deepEqual([await line.allTextContents(), await ids()], [["Worked 10m · 1 file edited, 1 read · 2 commands · 1 message received · 1 background task ended · 3 failed"], folded]);
    for (const words of ["I look first.", "Two remarks", "Overloaded", "Found it."]) equal(await log.getByText(words).filter({ visible: true }).count(), 0);
    await log.getByText("It is done.").tap();
    await copies("It is done.");
    await line.tap();
    await until(async () => (await ids()).join() === ["e0", "turn:e9", "e1", "e2", "e4", "e5", "e6", "e7", "e8", "e10", ...folded.slice(3)].join());
    for (const words of ["I look first.", "Two remarks", "A request failed, then it was tried again", "Found it."]) await see(log.getByText(words));
    deepEqual([await steps.count(), (await steps.last().textContent())!], [4, "Ran bun run fix"]);
    await copies("I look first.\n\nFound it.\n\nIt is done.");
    await line.tap();
    await until(async () => (await ids()).join() === folded.join());
  } },

  "a turn that one saw at work stays as it is at its end, and is one line from the next word on, but for one in which they opened something": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "working", since: Date.now() - 600_000 });
    const step = (name: string, summary: string) => ({ type: "tool" as const, name, summary, ok: true });
    pc.another("pay", talk({ type: "user", text: "Fix it" }, { type: "text", text: "I look first.", update: true }, step("Read", "src/a.ts"), step("Edit", "src/a.ts"), step("Bash", "bun test")));
    await open();
    const log = page.getByRole("log"), line = log.getByRole("button", { name: /^Worked/ }), first = log.getByText("I look first.");
    await see(first);
    // what is told while they look comes before their eyes
    pc.say("pay", { type: "tool", id: "more", at: Date.now(), name: "Bash", summary: "bun lint", ok: true, detail: true });
    await see(log.getByText("bun lint"));
    const ends = async (id: string, text: string): Promise<void> => { pc.say("pay", { type: "text", id, at: Date.now(), text, ends: true }); pc.change("pay", { status: "idle" }); await see(log.getByText(text)); };
    await ends("done", "It is done.");
    await Bun.sleep(800);
    deepEqual([await line.count(), await first.isVisible()], [0, true]);
    // what one reads last stands right above what one says next
    await write(page, "And the docs?");
    await see(line);
    await until(async () => !await first.isVisible());
    ok(await inView(log.getByText("It is done.")));
    pc.say("pay", { type: "user", id: "next", at: Date.now(), text: "And the docs?", files: [] });
    pc.change("pay", { status: "working", since: Date.now() });
    for (const [i, name] of ["Read", "Edit"].entries()) pc.say("pay", { type: "tool", id: `docs${i}`, at: Date.now(), name, summary: "docs/a.md", ok: true, detail: true });
    const work = log.locator(".work:not([data-turn]) > button").last();
    await until(async () => await work.textContent().then((text) => text!.includes("1 file edited")));
    await work.tap();
    await until(async () => await log.locator(".work li").count() === 2);
    await ends("written", "They are written.");
    await write(page, "Thanks");
    await see(log.getByText("Thanks"));
    await Bun.sleep(800);
    deepEqual([await line.count(), await log.locator(".work li").count()], [1, 2]);
  } },

  "steps that come in before their PC says that the agent works are not folded, and what ended while nobody looked is": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "idle" });
    const step = (name: string) => ({ type: "tool" as const, name, summary: "src/a.ts", ok: true }), says = (text: string, more = {}) => ({ type: "text" as const, text, ...more });
    pc.another("pay", talk({ type: "user", text: "Fix it" }, step("Read"), step("Edit"), says("It is done.", { ends: true })));
    await open();
    const log = page.getByRole("log"), lines = log.locator("[data-turn]");
    await until(async () => await lines.count() === 1);
    await log.evaluate((log) => { const seen = Object.assign(globalThis, { most: 1 }); new MutationObserver(() => { seen.most = Math.max(seen.most, log.querySelectorAll("[data-turn]").length); }).observe(log, { childList: true, subtree: true }); });
    const say = async (id: string, what: object): Promise<void> => { pc.say("pay", { id, at: Date.now(), files: [], detail: true, ...what } as unknown as Entry); await Bun.sleep(120); };
    for (const [i, what] of [{ type: "user", text: "And the docs?" }, says("I look at them.", { update: true }), step("Read"), step("Edit"), says("One is left.", { update: true }), step("Bash")].entries()) await say(`n${i}`, what);
    pc.change("pay", { status: "working", since: Date.now() });
    await see(log.getByText("I look at them."));
    await Bun.sleep(300);
    deepEqual([await page.evaluate("most"), await log.getByText("I look at them.").isVisible()], [1, true]);
    const hide = (hidden: boolean): Promise<unknown> => page.evaluate(`Object.defineProperty(document, "hidden", { configurable: true, value: ${hidden} }); document.dispatchEvent(new Event("visibilitychange"));`);
    await hide(true);
    await say("written", says("They are written.", { ends: true }));
    pc.change("pay", { status: "idle" });
    await hide(false);
    await until(async () => await lines.count() === 2 && !await log.getByText("I look at them.").isVisible());
    ok(await inView(log.getByText("They are written.")));
    // whoever is back sees what comes from then on come
    await Bun.sleep(300);
    for (const [i, what] of [{ type: "user", text: "And the tests?" }, says("I run them.", { update: true }), step("Read"), step("Bash"), says("They pass.", { ends: true })].entries()) await say(`m${i}`, what);
    await see(log.getByText("They pass."));
    await Bun.sleep(300);
    const stands = async (): Promise<unknown[]> => [await lines.count(), await log.getByText("I run them.").isVisible()];
    deepEqual(await stands(), [2, true]);
    // and what they saw to its end stays so over a look elsewhere
    await hide(true);
    await Bun.sleep(300);
    await hide(false);
    await Bun.sleep(500);
    deepEqual(await stands(), [2, true]);
    // what the PC tells only a while after they are back, nobody saw come
    await hide(true);
    pc.delayMs = 700;
    for (const [i, what] of [{ type: "user", text: "Thanks" }, says("I tidy up.", { update: true }), step("Read"), step("Edit"), says("All is tidy.", { ends: true })].entries()) await say(`l${i}`, what);
    await hide(false);
    await see(log.getByText("All is tidy."));
    await Bun.sleep(300);
    deepEqual([await lines.count(), await log.getByText("I tidy up.").filter({ visible: true }).count()], [4, 0]);
  } },

  "a message that was sent while the agent worked folds the turn before it as soon as it is its turn": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "idle" });
    pc.another("pay", talk({ type: "user", text: "Hello" }, { type: "text", text: "What is to be done?", ends: true }));
    await open();
    const log = page.getByRole("log"), first = log.getByText("I look first."), step = (name: string) => ({ type: "tool", name, summary: "src/a.ts", ok: true });
    await see(log.getByText("What is to be done?"));
    // its PC sees only on the way that it works
    for (const [i, what] of [{ type: "user", text: "Fix it" }, step("Read"), { type: "text", text: "I look first." }, step("Edit"), { type: "text", text: "Found it." }, step("Bash")].entries()) {
      if (i === 5) pc.change("pay", { status: "working", since: Date.now() });
      pc.say("pay", { id: `n${i}`, at: Date.now(), files: [], detail: true, ...what } as unknown as Entry);
      await Bun.sleep(150);
    }
    await see(first);
    const stands = async (): Promise<unknown[]> => [await log.locator("[data-turn]").count(), await first.isVisible()];
    await write(page, "And the docs?");
    await see(log.getByText("And the docs?"));
    await Bun.sleep(300);
    deepEqual(await stands(), [0, true]);
    pc.say("pay", { type: "text", id: "done", at: Date.now(), text: "It is done." });
    await see(log.getByText("It is done."));
    await Bun.sleep(300);
    deepEqual(await stands(), [0, true]);
    // the record has it by an id of its own
    pc.say("pay", { type: "user", id: "next", at: Date.now(), text: "And the docs?", files: [] });
    await until(async () => JSON.stringify(await stands()) === "[1,false]");
    ok(await inView(log.getByText("It is done.")));
  } },

  "an agent that goes on without a word says that it works, and what was over before stays one line": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "idle" });
    const step = (summary: string) => ({ type: "tool" as const, name: "Bash", summary, ok: true }), log = page.getByRole("log"), lines = log.locator("[data-turn] > button"), works = log.getByText("Working…");
    // its last words stand above its last steps: it was stopped, or a command goes on
    pc.another("pay", talk({ type: "user", text: "Fix it" }, step("bun install"), step("bun lint"), { type: "text", text: "One is left." }, step("bun test"), step("bun run build")));
    await open();
    await see(log.getByText("One is left."));
    deepEqual([await lines.allTextContents(), await works.count()], [["Worked · 4 commands"], 0]);
    pc.change("pay", { status: "working", since: Date.now() });
    await see(works);
    deepEqual(await lines.allTextContents(), ["Worked · 4 commands"]);
    for (const [i, what] of [{ type: "text", text: "I look once more." }, step("bun run fix")].entries()) pc.say("pay", { id: `on${i}`, at: Date.now(), detail: true, ...what } as unknown as Entry);
    await see(log.getByText("I look once more."));
    await until(async () => await works.count() === 1 && await log.locator(".work", { hasText: "bun run fix" }).isVisible());
    deepEqual([await lines.count(), await lines.getAttribute("aria-expanded"), await log.getByText("One is left.").isVisible()], [1, "false", true]);
  } },

  "a question that stands out of a closed turn is opened and left there, and its turn stays closed": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "idle" });
    const turn = (i: number) => [{ type: "user" as const, text: `Order ${i}` }, { type: "tool" as const, name: "Read", summary: `src/${i}.ts` }, { type: "tool" as const, name: "Edit", summary: `src/${i}.ts` }, { type: "tool" as const, name: "AskUserQuestion", summary: `Which one of ${i}?` }, { type: "tool" as const, name: "Bash", summary: `bun test ${i}` }, { type: "text" as const, text: `Order ${i} is done. ${"More words of it. ".repeat(60)}` }];
    pc.another("pay", talk(...Array.from({ length: 6 }, (_, i) => turn(i)).flat()));
    pc.details.set("e21", { given: {}, answer: "The second one." });
    await open();
    const log = page.getByRole("log"), row = log.locator("[data-id=e21]"), line = log.locator("[data-turn='turn:e22'] > button"), told = row.getByText("The second one.");
    await see(log.getByText("Order 5 is done."));
    await show(row);
    await row.getByRole("button").first().tap();
    await see(told);
    pc.say("pay", { type: "text", id: "more", at: Date.now(), text: "One thing more." });
    await log.getByText("One thing more.").waitFor({ state: "attached" });
    await Bun.sleep(300);
    deepEqual([await line.getAttribute("aria-expanded"), await told.isVisible()], ["false", true]);
    // the first that one sees when they go
    await row.evaluate((row) => { row.closest(".scroller")!.scrollTop += row.getBoundingClientRect().top - row.closest(".scroller")!.getBoundingClientRect().top + 8; });
    const at = await rest(row);
    await page.reload();
    await until(async () => await row.count() === 1 && Math.abs(await rest(row) - at) <= 2);
    equal(await line.getAttribute("aria-expanded"), "false");
  } },

  "the last words of a chat stand still while older ones come in, and by itself it reads only so far back": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "idle" });
    pc.page = 40;
    // many steps in few lines: what is here fills no screen for long
    const turns = 12;
    pc.another("pay", talk(...Array.from({ length: turns }, (_, i) => [{ type: "user" as const, text: `Order ${i}` }, ...Array.from({ length: 240 }, (_, n) => n % 2 ? { type: "tool" as const, name: "Bash", summary: `bun test ${n}` } : { type: "text" as const, text: `Look ${i}, ${n}.`, update: true as const }), { type: "text" as const, text: `Order ${i} is done.` }]).flat()));
    let pages = 0;
    const fetch = pc.fetch.bind(pc);
    pc.fetch = async (request, path, query, behind) => { if (path.endsWith("/chat") && query.has("before")) pages += 1; return fetch(request, path, query, behind); };
    // how far it stands above the lower end of the chat, in every frame
    await page.addInitScript((last) => {
      const seen = Object.assign(globalThis, { places: [] as number[] }).places, look = (): void => {
        const row = document.querySelector(`[data-id='${last}']`);
        if (row) seen.push(Math.round(row.closest(".scroller")!.getBoundingClientRect().bottom - row.getBoundingClientRect().bottom));
        requestAnimationFrame(look);
      };
      look();
    }, `e${turns * 242 - 1}`);
    await open();
    const more = page.getByRole("button", { name: "Show earlier messages" }), places = (): Promise<number[]> => page.evaluate<number[]>("[...new Set(places)]");
    await see(page.getByText(`Order ${turns - 1} is done.`));
    // until there is something to scroll, though that is more than 400 entries: from there on it goes on as somebody does
    await until(() => page.getByRole("log").evaluate((log) => log.scrollHeight > log.clientHeight));
    await Bun.sleep(1000);
    const by = pages, stood = await places();
    deepEqual([by > 12 && by < 22 || by, await more.isEnabled(), Math.max(...stood) - Math.min(...stood) <= 2 || stood], [true, true, true]);
    await more.tap();
    await until(() => pages >= by + 10);
  } },

  "a PC that cannot give the older entries of a chat is left alone for a while, whatever is new, and a press still asks it": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.chats.set("pay", talk(...Array.from({ length: 120 }, (_, i) => ({ type: "text" as const, text: `Line ${i}.` }))));
    let asked = 0, gives = false;
    const fetch = pc.fetch.bind(pc);
    pc.fetch = async (request, path, query, behind) => {
      if (!path.endsWith("/chat") || !query.has("before") || gives) return fetch(request, path, query, behind);
      asked += 1;
      return Response.json({ error: { code: "failed", message: "It cannot be read" } }, { status: 500 });
    };
    await open();
    await see(page.getByText("Line 119."));
    await until(() => asked === 2);
    for (let i = 0; i < 6; i += 1) {
      pc.say("pay", ...talk({ type: "text", text: `News ${i}.` }).map((entry) => ({ ...entry, id: `news${i}` })));
      await see(page.getByText(`News ${i}.`));
    }
    ok(asked <= 4, `asked ${asked} times while six pieces of news came`);
    gives = true;
    await page.getByRole("button", { name: "Show earlier messages" }).evaluate((button) => { (button as HTMLElement).click(); });
    await page.getByText("Line 20.").waitFor({ state: "attached" });
  } },

  "a PC that cannot give the older entries is left alone for a while also where the place that somebody left is looked for": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.chats.set("pay", talk(...Array.from({ length: 120 }, (_, i) => ({ type: "text" as const, text: `Line ${i}.` }))));
    let asked = 0;
    const fetch = pc.fetch.bind(pc);
    pc.fetch = async (request, path, query, behind) => {
      if (!path.endsWith("/chat") || !query.has("before")) return fetch(request, path, query, behind);
      asked += 1;
      return Response.json({ error: { code: "failed", message: "It cannot be read" } }, { status: 500 });
    };
    await open();
    await see(page.getByText("Line 119."));
    await page.locator(".scroller").evaluate((box) => { box.scrollTop -= 600; });
    let places = "";
    await until(async () => (places = await page.evaluate(() => sessionStorage.getItem("ovis:next-places")) ?? "") !== "");
    // the row they left is further up than what the PC still tells
    await page.addInitScript((places) => { sessionStorage.setItem("ovis:next-places", places); }, places.replace(/"row":"[^"]*"/, '"row":"e3"'));
    asked = 0;
    await page.reload();
    await see(page.getByText("Line 119."));
    await until(() => asked >= 2);
    for (let i = 0; i < 8; i += 1) {
      pc.say("pay", ...talk({ type: "text", text: `News ${i}.` }).map((entry) => ({ ...entry, id: `news${i}` })));
      await page.getByText(`News ${i}.`).waitFor({ state: "attached" });
      await Bun.sleep(100);
    }
    // twice and once more for the place, each time with a second try, and on a busy PC again after a while; not for each piece of news
    ok(asked <= 8, `asked ${asked} times while eight pieces of news came`);
  } },

  "whoever goes up to where a chat begins is shown what is before that, however much an agent did in between": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "idle" });
    pc.page = 100;
    let pages = 0;
    const fetch = pc.fetch.bind(pc), all = Array.from({ length: 2_400 }, (_, i) => ({ type: "tool" as const, name: "Bash", summary: `bun test ${i}` })), more = page.getByRole("button", { name: "Show earlier messages" });
    pc.fetch = async (request, path, query, behind) => { if (path.endsWith("/chat") && query.has("before")) pages += 1; return fetch(request, path, query, behind); };
    pc.another("pay", talk({ type: "user", text: "What is it for?" }, { type: "text", text: "It sells cups." }, { type: "user", text: "Look at all of it" }, ...all, { type: "text", text: "It is done." }, { type: "user", text: "And now?" }, { type: "text", text: `Nothing. ${"More words of it. ".repeat(200)}` }));
    await open();
    await see(page.getByText("Nothing. More words of it."));
    await page.locator(".scroller").evaluate((box) => { box.scrollTop = -box.scrollHeight; });
    await see(page.getByText("It sells cups."));
    // where there is nothing to scroll nobody went anywhere: only so much, until somebody presses
    pages = 0;
    pc.another("pay", talk({ type: "user", text: "Look at all of it again" }, ...all, { type: "text", text: "It is done again." }));
    await see(page.getByText("It is done again."));
    await until(() => pages >= 15);
    await Bun.sleep(1000);
    deepEqual([pages, await more.isEnabled()], [15, true]);
    await more.tap();
    await see(page.getByText("Look at all of it again"));
  } },

  "a stretch of work stays the same one while earlier steps of it come in: what is open in it, and what is read below it": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "working", since: Date.now() - 600_000 });
    pc.page = 40;
    const steps = Array.from({ length: 300 }, (_, i) => ({ type: "tool" as const, name: "Bash", summary: `bun test ${i}.` })), log = page.getByRole("log"), work = log.locator(".work > button"), fetch = pc.fetch.bind(pc);
    let held = Promise.withResolvers<void>();
    pc.fetch = async (request, path, query, behind) => { if (path.endsWith("/chat") && query.has("before")) await held.promise; return fetch(request, path, query, behind); };
    /** The next page comes in, and all after it. */
    const come = async (): Promise<void> => { held.resolve(); await until(async () => /^300 commands/.test(await work.textContent() ?? "")); };
    pc.another("pay", talk({ type: "user", text: "Look at all of it" }, ...steps, { type: "text", text: Array.from({ length: 60 }, (_, i) => `It goes on ${i}.`).join("\n\n"), update: true }));
    // as on a slow phone, which paints between any two steps
    await page.addInitScript("{ const soon = setTimeout; window.setTimeout = (act, ms = 0, ...given) => soon(act, Math.max(ms, 40), ...given); }");
    await open();
    await see(log.getByText("It goes on 59."));
    equal(await work.textContent(), "39 commands");
    // at the beginning of what is here, in each picture that is painted
    const words = log.getByText("It goes on 0.");
    await until(async () => { await page.locator(".scroller").evaluate((box) => { box.scrollBy(0, -box.scrollHeight); }); return inView(words); });
    const at = await rest(words);
    await words.evaluate((words) => {
      const stood: number[] = [], drawn = new MessageChannel(), next = (): number => requestAnimationFrame(() => drawn.port2.postMessage(0));
      drawn.port1.onmessage = () => { stood.push(Math.round(words.getBoundingClientRect().top)); next(); };
      Object.assign(globalThis, { stood });
      next();
    });
    await come();
    await rest(words);
    deepEqual([...new Set((await page.evaluate<number[]>("stood")).map((top) => Math.abs(top - at) > 1))], [false]);
    // what somebody opened in it stays open
    held = Promise.withResolvers();
    pc.another("pay", talk({ type: "user", text: "Look at it again" }, ...steps, { type: "text", text: "It goes on.", update: true }));
    await until(async () => await work.textContent() === "39 commands");
    await work.tap();
    await see(log.getByText("bun test 299."));
    await come();
    equal(await work.getAttribute("aria-expanded"), "true");
  } },

  "a turn of very many steps stands below what was asked, and tells how long all of it took": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "idle" });
    pc.page = 40;
    // its answer alone is longer than the screen
    pc.another("pay", talk({ type: "user", text: "Look at all of it" }, ...Array.from({ length: 900 }, (_, i) => ({ type: "tool" as const, name: "Bash", summary: `bun test ${i}` })), { type: "text", text: `It is done. ${"More words of it. ".repeat(200)}` }));
    await open();
    await see(page.getByText("It is done."));
    await until(async () => /^Worked 15h.* · 900 commands$/.test(await page.locator("[data-turn] > button").textContent() ?? ""));
    await show(page.getByText("Look at all of it"));
  } },

  "older steps of a turn that somebody has opened move nothing of what they read there": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "idle" });
    pc.page = 40;
    pc.another("pay", talk({ type: "user", text: "Fix it" }, ...Array.from({ length: 200 }, (_, i) => i % 2 ? { type: "tool" as const, name: "Bash", summary: `bun test ${i}` } : { type: "text" as const, text: `Step ${i}. ${"More words of it. ".repeat(i % 5)}`, update: true as const }), { type: "text", text: `It is done. ${"More words of it. ".repeat(120)}` }));
    const { promise: gate, resolve: go } = Promise.withResolvers<void>(), fetch = pc.fetch.bind(pc);
    pc.fetch = async (request, path, query, behind) => { if (path.endsWith("/chat") && query.has("before")) await gate; return fetch(request, path, query, behind); };
    await open();
    const log = page.getByRole("log"), line = log.locator("[data-turn] > button"), read = log.getByText("Step 166.").filter({ visible: true });
    await see(log.getByText("It is done."));
    await line.tap();
    await see(read);
    const at = await rest(read);
    ok(await inView(read));
    go();
    await log.getByText("Step 0.").waitFor({ state: "attached" });
    ok(Math.abs(await rest(read) - at) <= 2);
    // the line stands above all of them now, and closes them where it is
    await line.evaluate((line) => { const box = line.closest(".scroller")!; box.scrollTop += line.getBoundingClientRect().top - box.getBoundingClientRect().top; });
    const there = await rest(line);
    await line.tap();
    await until(async () => await read.count() === 0);
    ok(Math.abs(await rest(line) - there) <= 2);
  } },

  "a long turn that somebody opens comes from its line downwards, some of it at a time": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "idle" });
    pc.page = 1_000;
    const turn = (i: number, n: number) => [{ type: "user" as const, text: `Order ${i}` }, ...Array.from({ length: n }, (_, n) => n % 2 ? { type: "tool" as const, name: "Bash", summary: `bun test ${n}` } : { type: "text" as const, text: `Look ${i}, ${n}.`, update: true as const }), { type: "text" as const, text: `Order ${i} is done. ${"More words of it. ".repeat(60)}` }];
    pc.another("pay", talk(...turn(0, 40), ...turn(1, 400), ...turn(2, 4), ...turn(3, 4)));
    await open();
    const log = page.getByRole("log"), line = log.locator("[data-turn='turn:e442'] > button");
    await see(log.getByText("Order 3 is done."));
    await show(line);
    const at = await rest(line);
    await log.evaluate((log) => {
      const seen = Object.assign(globalThis, { counts: [] as number[], tops: [] as number[] }), look = (): void => { seen.tops.push(Math.round(log.querySelector("[data-turn='turn:e442']")!.getBoundingClientRect().top)); requestAnimationFrame(look); };
      new MutationObserver(() => { seen.counts.push(log.querySelectorAll("[data-within]").length); }).observe(log, { childList: true, subtree: true });
      look();
    });
    await line.tap();
    await until(() => page.evaluate<boolean>("counts.at(-1) === 400"));
    const [counts, tops] = await page.evaluate<[number[], number[]]>("[[...new Set(counts)], [...new Set(tops)]]"), up = await rest(line);
    deepEqual([counts[0]! <= 60, counts.length > 5, await log.locator("[data-within]").first().textContent()], [true, true, "Look 1, 0."]);
    // it goes up once, for what it opened to be seen, and stands still from then on
    ok(up < at && tops.every((top) => Math.min(Math.abs(top - at), Math.abs(top - up)) <= 2), `${at}, then ${up}: ${tops.join(" ")}`);
  } },

  "the line of a turn stands still under the finger in every picture, as it opens and as it closes": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "idle" });
    const turn = (i: number, n: number) => [{ type: "user" as const, text: `Order ${i}` }, ...Array.from({ length: n }, (_, n) => n % 2 ? { type: "tool" as const, name: "Bash", summary: `bun test ${n}`, ok: true } : { type: "text" as const, text: `Look ${i}, ${n}.`, update: true as const }), { type: "text" as const, text: `Order ${i} is done.` }];
    pc.page = 300;
    // the last one has only a few steps more than are drawn at once: those come while the chat still finds its place
    pc.another("pay", talk(...turn(0, 6), ...turn(1, 60), ...Array.from({ length: 12 }, (_, i) => turn(2 + i, 6)).flat(), ...turn(14, 48)));
    await open();
    const log = page.getByRole("log"), lines = log.locator("[data-turn] > button"), moves: string[] = [];
    await see(log.getByText("Order 14 is done."));
    await until(async () => await lines.count() === 15);
    for (const i of [1, 14]) {
      const line = lines.nth(i);
      // so far down it comes up as it opens, and then rows are below it that nobody has seen. Above the button that leads to the end, and the last one at the end itself
      await line.evaluate((line, by) => { line.scrollIntoView({ block: "end" }); line.closest(".scroller")!.scrollBy(0, by); }, i === 1 ? 90 : 10_000);
      for (const what of ["opens", "closes"]) {
        const at = await rest(line);
        await line.evaluate((line) => {
          const stood: number[] = [], drawn = new MessageChannel(), next = (): number => requestAnimationFrame(() => drawn.port2.postMessage(0));
          drawn.port1.onmessage = () => { stood.push(line.getBoundingClientRect().top); next(); };
          Object.assign(globalThis, { stood });
          next();
        });
        await line.tap();
        await until(async () => await page.evaluate("stood.length") as number > 40);
        // what it opens may have to come up for it to be seen, and that in one go
        const stood = await page.evaluate<number[]>("stood"), to = stood.at(-1)!, between = stood.filter((top) => Math.min(Math.abs(top - at), Math.abs(top - to)) > 2);
        if (between.length) moves.push(`${i} ${what} at ${at}, then ${to}: ${between.join(" ")}`);
      }
    }
    deepEqual(moves, []);
  } },

  "nothing folds or moves for whoever reads further up, whatever is said meanwhile": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "working", since: Date.now() - 3_600_000 });
    pc.another("pay", talk({ type: "user", text: "Fix it" }, ...Array.from({ length: 40 }, (_, i) => i % 2 ? { type: "tool" as const, name: "Bash", summary: `bun test ${i}`, ok: true } : { type: "text" as const, text: `Step ${i}. ${"More words of it. ".repeat(i % 7)}`, update: true as const })));
    await open();
    const log = page.getByRole("log"), line = log.getByRole("button", { name: /^Worked/ }), at = log.getByText("Step 8.");
    await see(log.getByText("Step 38."));
    await show(at);
    const before = await rest(at);
    const now = (): number => Date.now(), ends = (id: string, text: string): void => { pc.say("pay", { type: "text", id, at: now(), text, ends: true }); pc.change("pay", { status: "idle" }); };
    ends("done", "It is done.");
    pc.say("pay", { type: "user", id: "next", at: now(), text: "And the docs?", files: [] });
    pc.change("pay", { status: "working", since: now() });
    pc.say("pay", { type: "text", id: "on", at: now(), text: "I look at the docs.", update: true });
    await log.getByText("I look at the docs.").waitFor({ state: "attached" });
    ok(Math.abs(await rest(at) - before) <= 2);
    equal(await line.count(), 0);
    // at the end again they may still go back to it
    await page.getByRole("button", { name: "New below" }).tap();
    await see(log.getByText("I look at the docs."));
    await Bun.sleep(300);
    equal(await line.count(), 0);
    ends("fine", "They are fine.");
    await see(log.getByText("They are fine."));
    await write(page, "Thanks");
    await until(async () => await line.count() === 1 && await log.getByText("Step 38.").filter({ visible: true }).count() === 0);
    ok(await inView(log.getByText("They are fine.")));
  } },

  "the search opens the turn that it leads to, and that stays open": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "idle" });
    const turn = (i: number) => [{ type: "user" as const, text: `Order ${i}` }, { type: "text" as const, text: i === 3 ? "A retry was the cause of it." : `I look at ${i}.` }, { type: "tool" as const, name: "Read", summary: `src/${i}.ts` }, { type: "tool" as const, name: "Edit", summary: `src/${i}.ts` }, { type: "text" as const, text: `Order ${i} is done.` }];
    pc.another("pay", talk(...Array.from({ length: 30 }, (_, i) => turn(i)).flat()));
    await open();
    const log = page.getByRole("log"), found = log.getByText("A retry was the cause of it.").filter({ visible: true }), opened = log.locator("button[aria-expanded=true]", { hasText: "Worked" });
    await see(log.getByText("Order 29 is done."));
    equal(await opened.count(), 0);
    await page.keyboard.press("ControlOrMeta+Shift+KeyF");
    const field = page.getByRole("combobox", { name: "Search conversation" });
    await field.fill("the cause");
    await see(page.getByRole("option"));
    await field.press("Enter");
    await gone(field);
    await until(() => inView(found));
    deepEqual([await log.locator("[data-found]").textContent(), await opened.count()], ["A retry was the cause of it.", 1]);
    const before = await rest(found);
    for (let i = 0; i < 3; i++) pc.say("pay", { type: "text", id: `new${i}`, at: Date.now(), text: `News ${i}` });
    await log.getByText("News 2").waitFor({ state: "attached" });
    await Bun.sleep(300);
    ok(Math.abs(await rest(found) - before) <= 2);
    // the line above it closes it, and is where it was
    await show(opened);
    const at = await rest(opened), closed = log.locator("[data-turn='turn:e18'] > button");
    await opened.tap();
    await until(async () => await found.count() === 0);
    ok(Math.abs(await rest(closed) - at) <= 2);
  } },

  "the browser's own search finds what is folded, and opens its turn there": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "idle" });
    const turn = (i: number) => [{ type: "user" as const, text: `Order ${i}` }, ...Array.from({ length: 12 }, (_, n) => n % 2 ? { type: "tool" as const, name: "Bash", summary: `bun test ${i}` } : { type: "text" as const, text: `Look ${i}, ${n}.`, update: true as const }), { type: "text" as const, text: `Order ${i} is done. ${"More words of it. ".repeat(60)}` }];
    pc.another("pay", talk(...Array.from({ length: 8 }, (_, i) => turn(i)).flat()));
    await open();
    const log = page.getByRole("log");
    await see(log.getByText("Order 7 is done."));
    // a browser without this shows nothing of it, and has nothing of it in the page either
    if (!await page.evaluate("'onbeforematch' in document.body")) { equal(await log.getByText("Look 5, 6.").count(), 0); return; }
    const folded = log.locator("[data-said]", { hasText: "Look 5, 6." }), found = log.locator("[data-within] .says", { hasText: "Look 5, 6." });
    deepEqual([await folded.count(), await folded.isVisible(), await folded.getAttribute("hidden")], [1, false, "until-found"]);
    // as the browser tells of it before it shows what it found
    await folded.evaluate((words) => { words.dispatchEvent(new Event("beforematch", { bubbles: true })); });
    await until(() => inView(found));
    equal(await folded.count(), 0);
  } },

  "where a chat was left holds over a reload, also in a turn that one opened": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "idle" });
    const turn = (i: number) => [{ type: "user" as const, text: `Order ${i}` }, ...Array.from({ length: 12 }, (_, n) => n % 2 ? { type: "tool" as const, name: "Bash", summary: `bun test ${i}` } : { type: "text" as const, text: `Look ${i}, ${n}.`, update: true as const }), { type: "text" as const, text: `Order ${i} is done. ${"More words of it. ".repeat(60)}` }];
    pc.another("pay", talk(...Array.from({ length: 8 }, (_, i) => turn(i)).flat()));
    await open();
    // one on the screen: of those above it WebKit only guesses how high they are
    const log = page.getByRole("log"), left = log.getByText("Look 5, 10.").filter({ visible: true }), line = log.locator(".row", { has: page.locator("[data-turn]") }).filter({ hasText: "Worked" }).nth(-3).getByRole("button");
    await see(log.getByText("Order 7 is done."));
    await show(line);
    await line.tap();
    await see(log.getByText("Look 5, 0.").filter({ visible: true }));
    await log.getByText("Look 5, 4.").filter({ visible: true }).evaluate((row) => row.scrollIntoView());
    const at = await rest(left);
    ok(await inView(left));
    await page.reload();
    await until(async () => await left.count() === 1 && Math.abs(await rest(left) - at) <= 2);
  } },

  "how a command ended and why a tool failed is seen at once, however long the rest is, and a file from its beginning": { async walk({ page, pc, open }) {
    const said = (what: string, n = 130): string => Array.from({ length: n }, (_, i) => `${what} ${i + 1};`).join("\n");
    pc.another("pay", talk({ type: "tool", name: "Bash", summary: "Run the tests", ok: false }, { type: "tool", name: "mcp__shop__orders", summary: "orders", ok: false }, { type: "tool", name: "Read", summary: "src/a.ts" }, { type: "tool", name: "Bash", summary: "Build it" }));
    pc.details.set("e0", { given: { command: "bun test" }, answer: `${said("test")}\nwrong at src/cart.ts\r\n  \r\n\r\n` });
    // of so long lines only a few have room
    pc.details.set("e1", { given: { store: "a" }, answer: Array.from({ length: 40 }, (_, i) => `order ${i + 1} ${"took 30ms ".repeat(28)}${i === 39 ? "└ the last" : ""}`).join("\n") });
    pc.details.set("e2", { given: { file_path: "src/a.ts" }, answer: said("line") });
    // one line, and in it an address that begins in what is left out
    pc.details.set("e3", { given: { command: "bun run build" }, answer: `begins ${"b".repeat(5_000)} https://example.com/${"c".repeat(1_700)}/www.example.com see https://example.com/log` });
    await open();
    await page.getByRole("button", { name: /1 file read · 2 commands/ }).tap();
    const step = (name: string): Locator => page.getByRole("listitem").filter({ has: page.getByRole("button", { name }) });
    const shown = async (name: string, ...which: string[]): Promise<boolean[]> => { const text = (await step(name).locator("pre").allTextContents()).join("\n"); return which.map((part) => text.includes(part)); };
    const press = async (name: string): Promise<void> => { await step(name).getByRole("button", { name }).tap(); await step(name).locator("pre").last().waitFor(); };
    /** What the last part of it begins with, after the sign that it is one. */
    const ends = async (name: string): Promise<string> => (await step(name).locator("pre").last().textContent())!.slice(2, 12);
    await press("Run the tests");
    deepEqual(await shown("Run the tests", "test 1;", "test 6;", "test 7;", "test 117;", "test 118;", "wrong at src/cart.ts"), [true, true, false, false, true, true]);
    // the part between them stands where one asks for it, and whoever copies over it is told, also with the look of it
    const copied = await step("Run the tests").evaluate((row) => { const all = [...row.querySelectorAll("pre")].slice(-2), chosen = getSelection()!; chosen.setBaseAndExtent(all[0]!, 0, all[1]!, all[1]!.childNodes.length); const text = chosen.toString(); chosen.removeAllRanges(); return text; });
    deepEqual(copied.split("\n").map((line) => line.trim()).filter(Boolean).slice(5, 8), ["test 6;", "…", "test 118;"]);
    const heights = await step("Run the tests").locator("pre > span").filter({ hasText: "…" }).evaluate((sign) => { const { classList } = document.documentElement, height = (): number => sign.getBoundingClientRect().height, before = height(); classList.add("copying"); const copying = height(); classList.remove("copying"); return [before, copying]; });
    ok(heights[0]! <= 1 && heights[1]! > 10, heights.join(" and "));
    await step("Run the tests").getByRole("button", { name: "Show all 131 lines" }).tap();
    deepEqual(await shown("Run the tests", "test 6;\ntest 7;", "test 117;\ntest 118;", "…"), [true, true, false]);
    await step("Run the tests").getByRole("button", { name: "Show less" }).tap();
    deepEqual(await shown("Run the tests", "test 6;", "test 7;", "test 130;"), [true, false, true]);
    // from a whole line on, and what is drawn in the one part leaves the lines of the other as they are
    await press("orders");
    deepEqual([await shown("orders", "order 2 ", "order 30 ", "order 40 "), (await ends("orders")).slice(0, 7)], [[true, false, true], "order 3"]);
    deepEqual(await step("orders").locator("pre").evaluateAll((all) => all.slice(-2).map((pre) => pre.scrollWidth > pre.clientWidth)), [false, true]);
    await press("src/a.ts");
    deepEqual(await shown("src/a.ts", "line 20;", "line 21;", "line 130;"), [true, false, false]);
    await press("Build it");
    deepEqual([await shown("Build it", "begins"), await ends("Build it")], [[true], "see https:"]);
    deepEqual(await step("Build it").getByRole("link").evaluateAll((all) => all.map((one) => one.getAttribute("href"))), ["https://example.com/log"]);
  } },

  "what a press opens at the end of a chat opens under the finger, comes into sight as far as its line has room, and a second press closes it": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const said = (lines: number): string => Array.from({ length: lines }, (_, i) => `line ${i + 1};`).join("\n");
    pc.chats.set("pay", talk(...Array.from({ length: 8 }, (_, i) => ({ type: "text" as const, text: `Before ${i}.` })), { type: "user", text: "Go on" }, { type: "tool", name: "Bash", summary: "Look around" }, { type: "tool", name: "Read", summary: "src/a.ts" }, { type: "tool", name: "Read", summary: "src/b.ts" }, { type: "text", text: "It is done.\n\nBoth files are read.\n\nThey are as they were.\n\nNothing else is left.", ends: true }));
    pc.details.set("e10", { given: { file_path: "src/a.ts" }, answer: said(15) });
    pc.details.set("e11", { given: { file_path: "src/b.ts" }, answer: said(40) });
    await open();
    const log = page.getByRole("log"), work = log.getByRole("button", { name: /2 files read · 1 command/ }), end = (): Promise<number> => leftBelow(log);
    await see(page.getByText("Nothing else is left."));
    const top = async (of: Locator): Promise<number> => (await of.boundingBox())!.y;
    /** Presses it, and says by how much it moved at most while the next thirty frames were drawn. */
    const press = async (of: Locator): Promise<number> => {
      const { x, y, height } = (await of.boundingBox())!;
      await of.evaluate((one) => {
        const stood: number[] = [], drawn = new MessageChannel(), next = (): number => requestAnimationFrame(() => drawn.port2.postMessage(0));
        drawn.port1.onmessage = () => { stood.push(one.getBoundingClientRect().top); next(); };
        Object.assign(globalThis, { stood });
        next();
      });
      await page.touchscreen.tap(x + 60, y + height / 2);
      await until(async () => await page.evaluate("stood.length") as number > 30);
      // one look may come between the press and the frame that shows what it opened
      const off = (await page.evaluate<number[]>("stood")).map((at) => Math.abs(at - y));
      return Math.max(...off.map((by, i) => Math.min(by, off[i + 1] ?? by)));
    };
    // WebKit scrolls by whole pixels
    const stays = (moved: number): string => moved < 2 ? "stays" : `moved by ${moved}`;
    deepEqual([stays(await press(work)), await log.getByRole("listitem").count(), await end() > 40], ["stays", 3, true]);
    // the same place again
    deepEqual([stays(await press(work)), await log.getByRole("listitem").count(), await end()], ["stays", 0, 0]);
    // more than has room below its line: all of it is seen, and the line goes up no further than that takes
    await press(work);
    const step = (name: string): Locator => log.getByRole("listitem").filter({ hasText: name }), short = step("src/a.ts"), long = step("src/b.ts"), was = await top(short);
    await press(short.getByRole("button").first());
    const { y, height } = (await short.boundingBox())!, foot = await top(page.getByRole("button", { name: "To the newest" }));
    ok(y < was && y + height <= foot && y + height > foot - 20, `${was} ${y} ${height} ${foot}`);
    // the rest of a text goes on where the button for it stood
    await press(long.getByRole("button").first());
    const first = await top(long), all = long.getByRole("button", { name: "Show all 40 lines" }), stood = await top(all);
    await press(all);
    await see(long.getByText("line 21;"));
    const next = await long.locator("pre").last().evaluate((pre) => { const text = document.createTreeWalker(pre, NodeFilter.SHOW_TEXT).nextNode()!, range = document.createRange(), from = text.textContent!.indexOf("line 21;"); range.setStart(text, from); range.setEnd(text, from + 8); return range.getBoundingClientRect().top; });
    ok(Math.abs(await top(long) - first) < 2 && Math.abs(next - stood) < 12, `${first} ${await top(long)}, ${stood} ${next}`);
    // more than a screen: its line goes up only so far that one sees what it stands under
    pc.another("pay", talk(...Array.from({ length: 8 }, (_, i) => ({ type: "text" as const, text: `Before ${i}.` })), { type: "user", text: "All of it" }, ...Array.from({ length: 30 }, (_, i) => ({ type: "tool" as const, name: "Bash", summary: `Step ${i}` })), { type: "text", text: "All is done.", ends: true }));
    await see(page.getByText("All is done."));
    const many = log.getByRole("button", { name: /30 commands/ }), edge = await top(log);
    await press(many);
    ok(Math.abs(await top(many) - edge - 80) < 2, `${await top(many)} ${edge}`);
    // a PC that takes its time
    pc.another("pay", talk(...Array.from({ length: 12 }, (_, i) => ({ type: "text" as const, text: `Before ${i}.` })), { type: "user", text: "Look" }, { type: "tool", name: "Bash", summary: "Look around" }, { type: "tool", name: "Read", summary: "src/c.ts" }, { type: "text", text: "It is there.\n\nIt is as it was.", ends: true }));
    pc.details.set("e14", { given: { file_path: "src/c.ts" }, answer: said(12) });
    await press(log.getByRole("button", { name: /1 file read · 1 command/ }));
    pc.delayMs = 1_700;
    await press(step("src/c.ts").getByRole("button").first());
    await see(page.getByText("line 12;"));
    await until(() => inView(page.getByText("line 12;")));
  } },

  "a key and a line of the menu lead to what one said above, from there to the one before, and past what others said": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    // only the last of it is here at first
    pc.page = 12;
    const long = (name: string): { type: "text"; text: string }[] => Array.from({ length: 8 }, (_, i) => ({ type: "text", text: `${name} ${i}. ${"many words ".repeat(30)}` }));
    pc.another("pay", talk({ type: "user", text: "The first" }, ...long("One"), { type: "user", text: "The second" }, ...long("Two"), { type: "note", of: "session", text: "From another" }, ...long("Three"), { type: "user", text: "The third" }, ...long("Four")));
    await open();
    const log = page.getByRole("log"), row = (said: string): Locator => log.locator(".row", { hasText: said }), below = (said: string): Promise<number> => row(said).evaluate((row) => row.getBoundingClientRect().top - row.closest(".scroller")!.getBoundingClientRect().top);
    await see(page.getByText("Four 7."));
    await tap(page.getByRole("button", { name: "More", exact: true }));
    await tap(page.getByText("To my message above"));
    await until(async () => Math.abs(await below("The third") - 80) < 2);
    // where it is not here yet a press leads to where that begins, and on from there
    await until(async () => { if (await row("The second").count() === 1 && Math.abs(await below("The second") - 80) < 2) return true; await page.keyboard.press("ControlOrMeta+Shift+KeyM"); await Bun.sleep(150); return false; });
    await until(async () => { if (await row("The first").count() === 1 && await inView(page.getByText("The first"))) return true; await page.keyboard.press("ControlOrMeta+Shift+KeyM"); await Bun.sleep(150); return false; });
    // nothing stands above that
    const at = await rest(page.getByText("The first"));
    await page.keyboard.press("ControlOrMeta+Shift+KeyM");
    await Bun.sleep(300);
    ok(Math.abs(await rest(page.getByText("The first")) - at) < 2);
  } },

  "a button beside the one to the end leads to the last that one sent, also from further up and where that is not here yet, and not to what others said": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.page = 12;
    const long = (name: string, n: number): { type: "text"; text: string }[] => Array.from({ length: n }, (_, i) => ({ type: "text", text: `${name} ${i}. ${"many words ".repeat(30)}` }));
    pc.another("pay", talk({ type: "user", text: "The first" }, ...long("One", 20), { type: "user", text: "The last" }, ...long("Two", 30), { type: "note", of: "session", text: "From another" }, ...long("Three", 4), { type: "note", of: "summary", text: "All of it in short" }, ...long("Four", 8)));
    // what is further up comes only when it is let
    let gate = Promise.withResolvers<void>();
    const fetch = pc.fetch.bind(pc);
    pc.fetch = async (request, path, query, behind) => { if (path.endsWith("/chat") && query.has("before")) await gate.promise; return fetch(request, path, query, behind); };
    await open();
    const log = page.getByRole("log"), mine = page.getByRole("button", { name: "To my last message" }), end = page.getByRole("button", { name: "To the newest" }), last = page.getByText("The last", { exact: true });
    const below = (): Promise<number> => log.locator(".row", { hasText: "The last" }).evaluate((row) => row.getBoundingClientRect().top - row.closest(".scroller")!.getBoundingClientRect().top);
    const stands = (): Promise<void> => until(async () => await last.count() === 1 && Math.abs(await below() - 80) < 2);
    const by = (y: number): Promise<void> => log.evaluate((box, y) => { box.scrollBy(0, y); }, y);
    await see(page.getByText("Four 7."));
    equal(await mine.count(), 0);
    await by(-600);
    await see(mine);
    const [one, other] = [(await mine.boundingBox())!, (await end.boundingBox())!];
    deepEqual([one.y === other.y, one.width, one.height, one.x + one.width < other.x], [true, 44, 44, true]);
    // it is fetched, and meanwhile they stay where they are. Whoever reads on is not led there any more
    const read = page.getByText("Four 4."), at = await rest(read);
    await mine.tap();
    await until(async () => await mine.getAttribute("aria-busy") === "true");
    await Bun.sleep(300);
    ok(Math.abs(await rest(read) - at) < 2);
    await page.mouse.move(200, 300);
    await log.dispatchEvent("wheel", { deltaY: -1 });
    await until(async () => await mine.getAttribute("aria-busy") === "false");
    await mine.tap();
    gate.resolve();
    await stands();
    equal(await mine.getAttribute("aria-busy"), "false");
    // once more it stays there
    await mine.tap();
    await Bun.sleep(400);
    await stands();
    // from further up it leads down to it
    await until(async () => { await by(-900); return await page.getByText("The first", { exact: true }).count() === 1; });
    await show(page.getByText("The first", { exact: true }));
    await mine.tap();
    await stands();
    await end.tap();
    await gone(mine);
    equal(await leftBelow(log), 0);
    // where nobody has said anything there is none
    pc.another("pay", talk({ type: "note", of: "session", text: "From another" }, ...long("Alone", 11)));
    await see(page.getByText("Alone 10."));
    await by(-600);
    await see(end);
    equal(await mine.count(), 0);
    // nor is one there before the agent has it
    const sends = Promise.withResolvers<void>(), answers = pc.fetch.bind(pc);
    pc.fetch = async (request, path, query, behind) => { if (path.endsWith("/message")) await sends.promise; return answers(request, path, query, behind); };
    await write(page, "And now this");
    await until(() => inView(log.getByText("And now this")));
    await by(-600);
    await see(end);
    equal(await mine.count(), 0);
    sends.resolve();
    await see(mine);
  } },

  "after a search the button to the last that one sent leads to that: the one that was found, or a later one in what is left out": { async walk({ page, pc, open }) {
    const { mine, find, stands } = await searched(page, pc, open, [["Paint it grey", 20], ["Paint it green", 60]]);
    await find("paint it green");
    await mine.tap();
    await stands("Paint it green");
    pc.another("pay", shed(["Paint it white", 20], ["Paint it red", 60], ["Paint it blue", 60]));
    await see(page.getByText("blue 59."));
    await find("paint it red");
    await mine.tap();
    await stands("Paint it blue");
  } },

  "after a search the button to the last that one sent leads to the one that is here where the rest cannot be read": { async walk({ page, pc, open }) {
    const { mine, find, stands, breaks } = await searched(page, pc, open, [["Paint it grey", 20], ["Paint it green", 60]]);
    await find("paint it green");
    breaks();
    await mine.tap();
    await stands("Paint it green");
    // and so each time
    await page.getByRole("log").evaluate((box) => { box.scrollBy(0, 300); });
    await mine.tap();
    await stands("Paint it green");
  } },

  "a chat that is behind its PC says so after a while, and for how long, until it has caught up; not at a short wait, nor under a busy agent": { async walk({ page, pc, open }) {
    const { late, times, says, reads, watched } = behind(page, pc), busy = async (name: string, times: number): Promise<void> => { for (let i = 0; i < times; i++) { reads(() => Bun.sleep(400)); says(`${name} ${i}`); await Bun.sleep(250); } };
    await watched;
    await open();
    await see(page.getByText("Line 29."));
    await busy("quick", 24);
    await see(page.getByText("News quick 23."));
    equal(times(), 0);
    const held = Promise.withResolvers<void>(), line = page.getByText("News quick 23."), at = await rest(line), since = Date.now();
    reads(() => held.promise);
    says("late");
    await see(late);
    ok(Date.now() - since >= 4_900, `after ${Date.now() - since} ms`);
    match((await late.textContent())!, /^The chat is behind· [4-9]s$/);
    // nothing moved for it, and it is over nothing
    ok(Math.abs(await rest(line) - at) < 2);
    ok(await late.evaluate((late) => { const { left, top, height } = late.getBoundingClientRect(); return late.contains(document.elementFromPoint(left + 40, top + height / 2)); }));
    // once it has caught up that is over, though there is always more to come
    held.resolve();
    await busy("again", 8);
    equal(await late.count(), 0);
    await see(page.getByText("News again 7."));
    equal(times(), 1);
  } },

  "a chat that is behind its PC says nothing of that where the PC is gone, or could not tell it": { async walk({ page, pc, open }) {
    const { late, times, says, reads, watched } = behind(page, pc), held = Promise.withResolvers<void>();
    await watched;
    await open();
    await see(page.getByText("Line 29."));
    reads(() => held.promise);
    says("held");
    await see(late);
    pc.off = true;
    pc.cut();
    await gone(late);
    pc.off = false;
    reads(async () => {});
    held.resolve();
    await see(page.getByText("News held."));
    equal(await late.count(), 0);
    reads(async () => new Response(null, { status: 500 }));
    says("lost");
    await page.getByText("The conversation could not be read.").waitFor({ state: "attached" });
    await Bun.sleep(5_500);
    equal(times(), 1);
  } },

  "the key to what one said above is there with the first that comes in, also where that stands in the middle of the screen": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "working", since: Date.now() - 600_000 });
    pc.page = 40;
    pc.another("pay", talk(...Array.from({ length: 20 }, (_, i) => [{ type: "user" as const, text: `Order ${i}` }, { type: "text" as const, text: `Order ${i} is done. ${"many words ".repeat(60)}` }]).flat(), { type: "user", text: "The long one" }, ...Array.from({ length: 600 }, (_, i) => ({ type: "tool" as const, name: "Bash", summary: `bun test ${i}` })), { type: "text", text: "It goes on.", update: true }));
    // what is further up comes in by itself too, as this chat fills no screen: the key is pressed before that
    pc.delayMs = 300;
    await open();
    await see(page.getByText("It goes on."));
    const own = page.getByText("The long one"), log = page.getByRole("log");
    // held for a moment, it is still the same press
    for (const key of ["ControlOrMeta", "Shift", "KeyM", "KeyM"]) await page.keyboard.down(key);
    for (const key of ["KeyM", "Shift", "ControlOrMeta"]) await page.keyboard.up(key);
    pc.delayMs = 0;
    await until(async () => await own.count() === 1);
    await rest(own);
    deepEqual([await inView(own), await leftBelow(log) < 4], [true, true]);
  } },

  "the key to what one said above reads on until that is there: over a turn of many steps, what a command printed, and what is left out": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "working", since: Date.now() - 600_000 });
    pc.page = 40;
    // with its full stop, for the time stands right behind it
    const order = (i: number) => [{ type: "user" as const, text: `Order ${i}.` }, { type: "text" as const, text: `Order ${i} is done. ${"many words ".repeat(60)}` }];
    pc.another("pay", talk(...Array.from({ length: 160 }, (_, i) => order(i)).flat(), { type: "user", text: "/model opus" }, { type: "note", of: "output", text: "Set model to Opus" }, { type: "user", text: "The long one" }, ...Array.from({ length: 700 }, (_, i) => ({ type: "tool" as const, name: "Bash", summary: `bun test ${i}` })), { type: "text", text: Array.from({ length: 40 }, (_, i) => `It goes on ${i}.`).join("\n\n"), update: true }));
    const soon = Promise.withResolvers<void>(), fetch = pc.fetch.bind(pc), log = page.getByRole("log");
    let gate = soon.promise;
    pc.fetch = async (request, path, query, behind) => { if (path.endsWith("/chat") && query.has("before")) await gate; return fetch(request, path, query, behind); };
    await open();
    await see(page.getByText("It goes on 39."));
    /** What stands where a found one does. */
    const at = (): Promise<string> => log.evaluate((log) => { const row = Array.from(log.querySelectorAll(".row")).find((row) => Math.abs(row.getBoundingClientRect().top - log.getBoundingClientRect().top - 80) < 16); return /^(?:Order \d+\.|The long one|\/model opus)/.exec(row?.textContent ?? "")?.[0] ?? ""; });
    const leads = async (to: string): Promise<void> => { let last = ""; await until(async () => (last = await at()) === to).catch(async () => { throw new Error(`At "${last}" and not at "${to}" after ${pressed}: ${await log.evaluate((log) => Array.from(log.querySelectorAll(".row")).map((row) => [Math.round(row.getBoundingClientRect().top - log.getBoundingClientRect().top), row.textContent!.slice(0, 14)]).filter(([top]) => Math.abs(top as number) < 700).join(" | "))}`); }); }, up = (): Promise<void> => { pressed += 1; return page.keyboard.press("ControlOrMeta+Shift+KeyM"); };
    let pressed = 0;
    // whoever does something else before it comes is not led there
    await page.keyboard.down("PageUp");
    await up();
    await page.keyboard.down("PageUp");
    soon.resolve();
    // the chat reads the turn it is at from its beginning, and so that comes all the same
    await until(async () => await page.getByText("The long one").count() === 1);
    await Bun.sleep(300);
    ok(await at() !== "The long one", "led there");
    await page.keyboard.up("PageUp");
    for (const said of ["The long one", "/model opus", "Order 159.", "Order 158."]) { await up(); await leads(said); }
    // far above that something was found: what is left out between comes late
    await page.keyboard.press("ControlOrMeta+Shift+KeyF");
    const field = page.getByRole("combobox", { name: "Search conversation" }), later = Promise.withResolvers<void>();
    await field.fill("order 30 is");
    await see(page.getByRole("option"));
    await field.press("Enter");
    await gone(field);
    await until(() => inView(page.getByText("Order 30 is done.")));
    gate = later.promise;
    await page.keyboard.press("Escape");
    // whoever reads right below it is led to the first one that is here, and from there to the one before
    let first = 0;
    await until(async () => {
      const [order, off] = await log.evaluate((log): [number, number] => {
        const row = log.querySelector("[data-gap]")!.nextElementSibling!, own = row.querySelector(".me") ? row : row.nextElementSibling!, below = own.nextElementSibling!.getBoundingClientRect().top - log.getBoundingClientRect().top;
        log.scrollBy(0, below);
        return [Number(/^Order (\d+)\./.exec(own.textContent!)![1]), below];
      });
      first = order;
      await Bun.sleep(100);
      return Math.abs(off) < 2;
    });
    await up();
    await leads(`Order ${first}.`);
    await up();
    await Bun.sleep(400);
    equal(await at(), `Order ${first}.`);
    later.resolve();
    await leads(`Order ${first - 1}.`);
    // the button leads past all that to the last of them
    await page.getByRole("button", { name: "To my last message" }).tap();
    await leads("The long one");
  } },

  "what is opened at the end of a chat is seen clear of the button that leads there, or the chat is at its end with it": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open();
    const log = page.getByRole("log"), button = page.getByRole("button", { name: "To the newest" }), top = async (of: Locator): Promise<number> => (await of.boundingBox())!.y;
    const drawn = (): Promise<unknown> => page.evaluate("new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 50))))");
    // so many steps, and so many lines below them
    for (const [steps, lines] of [[3, 1], [3, 2], [3, 4], [8, 1], [12, 0], [13, 0]] as const) {
      pc.another("pay", talk(...Array.from({ length: 14 }, (_, i) => ({ type: "text" as const, text: `Before ${i}.` })), { type: "user", text: `${steps} and ${lines}` }, ...Array.from({ length: steps }, (_, i) => ({ type: "tool" as const, name: "Bash", summary: `Step ${i}` })), ...lines ? [{ type: "text" as const, text: Array.from({ length: lines }, (_, i) => `Said ${i}.`).join("\n\n"), ends: true }] : []));
      await see(page.getByText(`${steps} and ${lines}`));
      const work = log.getByRole("button", { name: new RegExp(`${steps} commands`) });
      await see(work);
      await drawn();
      const stood = await top(work);
      await work.tap();
      await until(async () => await log.getByRole("listitem").count() === steps);
      await drawn();
      const now = await top(work), line = now - await top(log), left = await leftBelow(log), last = (await log.getByRole("listitem").last().boundingBox())!, how = `${steps} and ${lines}: from ${stood} to ${now}, ${line} below the edge, ${left} px left`;
      // the line is still seen
      if (left <= 1) { ok(line >= 0, how); continue; }
      const over = last.y + last.height - await top(button);
      // the line stays where all has room below it. Else it goes up as far as that takes, and there is more below, or as far as a line goes that is not to be lost
      if (Math.abs(now - stood) < 2) ok(over <= 40, how); else if (Math.abs(line - 80) < 2) ok(line < left, how); else ok(over <= 0 && left >= 80, `${how}, ${over} px under the button`);
    }
  } },

  "whoever opens something at the end of a chat belongs there until they scroll: it goes on once that is closed, and they come back to it": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.chats.set("pay", talk(...Array.from({ length: 14 }, (_, i) => ({ type: "text" as const, text: `Before ${i}.` })), { type: "user", text: "Go on" }, { type: "tool", name: "Bash", summary: "Look around" }, { type: "tool", name: "Read", summary: "src/a.ts" }, { type: "text", text: "It is done.\n\nThe file is read.\n\nIt is as it was.\n\nNothing else is left.", ends: true }));
    pc.details.set("e16", { given: { file_path: "src/a.ts" }, answer: "line 1;\nline 2;\nline 3;" });
    await open();
    const log = page.getByRole("log"), work = log.getByRole("button", { name: /1 file read · 1 command/ }), step = log.getByRole("listitem").getByRole("button", { name: /a\.ts/ }), left = (): Promise<number> => leftBelow(log);
    const news = (text: string): void => pc.say("pay", { type: "text", id: text, at: Date.now(), text, ends: true }), atEnd = async (text: string): Promise<void> => until(async () => await inView(page.getByText(text)) && await left() <= 1);
    await rest(work);
    // closed again at once
    await work.tap();
    await see(step);
    await work.tap();
    await gone(step);
    news("The first news.");
    await atEnd("The first news.");
    // more has come below what is open
    await work.tap();
    await see(step);
    news("The second news.\n\nThere are more.");
    await see(page.getByRole("button", { name: "New below" }));
    await work.tap();
    await atEnd("There are more.");
    // one thing in the other, and a box that becomes higher
    await work.tap();
    await step.tap();
    await see(page.getByText("line 3;"));
    await box(page).fill("one\ntwo\nthree");
    ok(await left() > 32);
    for (const pane of ["export", "pay"]) { await page.getByRole("link", { name: /^Back/ }).tap(); await page.locator(`.agents a[href='/next/pane/${pane}']`).first().tap(); await page.waitForURL(`**/pane/${pane}`); if (pane === "export") news("The third news."); }
    await atEnd("The third news.");
    // whoever scrolls reads there
    await work.tap();
    await see(step);
    await log.evaluate((log) => (log as unknown as { scrollBy(x: number, y: number): void }).scrollBy(0, -60));
    const line = page.getByText("Before 13."), stood = await rest(line);
    await page.reload();
    await until(async () => await line.count() === 1 && Math.abs(await rest(line) - stood) <= 2);
  } },

  "what somebody opened at the end of a chat and is so small that no button leads there does not keep it from what is new": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.chats.set("pay", talk(...Array.from({ length: 30 }, (_, i) => ({ type: "text" as const, text: `Before ${i}.` })), { type: "user", text: "Go on" }, { type: "tool", name: "Bash", summary: "Look around" }, { type: "tool", name: "Bash", summary: "Wait for it" }, { type: "text", text: "It is done.\n\nNothing is left.", ends: true }));
    pc.details.set("e31", { given: {}, answer: null });
    await open();
    const log = page.getByRole("log"), step = log.getByRole("listitem").getByRole("button", { name: /Look around/ }), left = (): Promise<number> => leftBelow(log);
    await log.getByRole("button", { name: /2 commands/ }).tap();
    const stood = await rest(step);
    ok(await left() <= 1);
    await step.tap();
    await see(page.getByText("There is nothing more."));
    const now = await rest(step), had = await left();
    ok(Math.abs(now - stood) < 2 && had > 4 && had < 32, `${stood}, ${now}, ${had} px left`);
    pc.say("pay", { type: "text", id: "more", at: Date.now(), text: "One thing more.", ends: true });
    await see(page.getByText("One thing more."));
    await until(async () => await left() <= 1);
    // words that are marked then stay under the finger, and it goes on once they are not any more
    await step.tap();
    await gone(page.getByText("There is nothing more."));
    await step.tap();
    await see(page.getByText("There is nothing more."));
    const said = log.getByText("It is done."), at = await rest(said);
    ok(await left() > 4 && await left() < 32);
    await said.evaluate((words) => { getSelection()!.selectAllChildren(words); });
    pc.say("pay", { type: "text", id: "last", at: Date.now(), text: "The last thing.", ends: true });
    await log.getByText("The last thing.").waitFor({ state: "attached" });
    ok(Math.abs(await rest(said) - at) < 2, `${at}, and with more below ${await rest(said)}`);
    await page.evaluate(() => getSelection()!.removeAllRanges());
    await until(async () => await left() <= 1);
  } },

  "a step opened again at the end of a chat shows also what it has to tell since it was closed": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.chats.set("pay", talk(...Array.from({ length: 14 }, (_, i) => ({ type: "text" as const, text: `Before ${i}.` })), { type: "user", text: "Go on" }, { type: "tool", name: "Bash", summary: "Look around" }, { type: "tool", name: "Bash", summary: "Build it" }, { type: "text", text: "It is built.\n\nNothing had to be changed.\n\nThe tests can run now.\n\nThey take a while.\n\nAsk for them.", ends: true }));
    pc.details.set("e16", { given: { command: "make" }, answer: "begun" });
    await open();
    const log = page.getByRole("log"), step = log.getByRole("listitem").getByRole("button", { name: /Build it/ }), last = log.getByText("made 14");
    await log.getByRole("button", { name: /2 commands/ }).tap();
    await step.tap();
    await see(log.getByText("begun"));
    await step.tap();
    await gone(log.getByText("begun"));
    pc.details.set("e16", { given: { command: "make" }, answer: Array.from({ length: 15 }, (_, i) => `made ${i}`).join("\n") });
    pc.delayMs = 300;
    await step.tap();
    await see(last);
    await until(async () => { const line = (await last.boundingBox())!, box = (await log.boundingBox())!; return line.y + line.height <= box.y + box.height; });
  } },

  "a turn opened again at the end of a chat shows also what a step that is open in it has to tell since": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.chats.set("pay", talk(...Array.from({ length: 14 }, (_, i) => ({ type: "text" as const, text: `Before ${i}.` })), { type: "user", text: "Go on" }, { type: "tool", name: "Bash", summary: "Look around", ok: true }, { type: "tool", name: "Bash", summary: "Build it", ok: true }, { type: "text", text: "It is built.\n\nNothing had to be changed.\n\nThe tests can run now.\n\nThey take a while.\n\nAsk for them." }));
    pc.details.set("e16", { given: { command: "make" }, answer: "begun" });
    await open();
    const log = page.getByRole("log"), line = log.getByRole("button", { name: /2 commands/ }), last = log.getByText("made 14");
    await line.tap();
    await log.getByRole("listitem").getByRole("button", { name: /Build it/ }).tap();
    await see(log.getByText("begun"));
    await line.tap();
    await gone(log.getByText("begun"));
    pc.details.set("e16", { given: { command: "make" }, answer: Array.from({ length: 15 }, (_, i) => `made ${i}`).join("\n") });
    pc.delayMs = 600;
    await line.tap();
    await see(log.getByText("begun"));
    await see(last);
    await until(async () => { const row = (await last.boundingBox())!, box = (await log.boundingBox())!; return row.y + row.height <= box.y + box.height; });
  } },

  "a step whose part of the page does not come keeps nobody from what is new": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.lacks = /\/step-/;
    pc.chats.set("pay", talk(...Array.from({ length: 14 }, (_, i) => ({ type: "text" as const, text: `Before ${i}.` })), { type: "user", text: "Go on" }, { type: "tool", name: "Bash", summary: "Look around" }, { type: "tool", name: "Bash", summary: "Build it" }));
    pc.details.set("e16", { given: { command: "make" }, answer: "begun" });
    await open();
    const log = page.getByRole("log"), step = log.getByRole("listitem").getByRole("button", { name: /Build it/ }), left = (): Promise<number> => leftBelow(log);
    await log.getByRole("button", { name: /2 commands/ }).tap();
    await step.tap();
    await until(() => pc.parts.some((path) => /\/step-/.test(path)));
    await rest(step);
    pc.say("pay", { type: "text", id: "more", at: Date.now(), text: "One thing more.\n\nAnd another.", ends: true });
    await see(page.getByText("And another."));
    await until(async () => await left() <= 1);
  } },

  "of an agent at work the steps that one opened at the end of the chat go on in sight": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "working", since: Date.now() });
    pc.chats.set("pay", talk(...Array.from({ length: 12 }, (_, i) => ({ type: "text" as const, text: `Before ${i}.` })), { type: "user", text: "Go on" }, { type: "tool", name: "Bash", summary: "step 0", ok: null }));
    await open();
    const log = page.getByRole("log"), works = log.getByRole("button", { name: /Working…/ });
    // the only step is named in the line already, and is one of the list from the second on
    await works.tap();
    await until(async () => await page.getByRole("listitem").count() === 1);
    for (let i = 1; i < 5; i++) {
      await Bun.sleep(i === 1 ? 100 : 400);
      pc.say("pay", { type: "tool", id: `step${i}`, name: "Bash", summary: `step ${i}`, ok: null, detail: true, at: Date.now() });
      await until(() => inView(page.getByRole("listitem").filter({ hasText: `step ${i}` })));
      equal(await leftBelow(log), 0);
    }
    // and what it says right after such a press
    for (const count of [0, 5]) { await works.tap(); await until(async () => await page.getByRole("listitem").count() === count); }
    pc.say("pay", { type: "text", id: "words", at: Date.now(), text: "One is left.\n\nI go on with it." });
    await see(page.getByText("I go on with it."));
    await until(async () => await leftBelow(log) === 0);
  } },

  "a question and its answer, opened again, are words and choices": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const store = { question: "Which store?", header: "Store", multiSelect: false, options: [{ label: "Redis", description: "Fast" }, { label: "Postgres", description: "One thing less to run" }] };
    pc.another("pay", talk({ type: "tool", name: "AskUserQuestion", summary: "Which store?" }, { type: "tool", name: "request_user_input", summary: "Which colour?" }, { type: "tool", name: "AskUserQuestion", summary: "Which way?" }));
    pc.details.set("e0", { given: { questions: [store, { question: "Which checks?", header: "Checks", multiSelect: true, options: [{ label: "Lint" }, { label: "Types" }, { label: "Unit" }] }] }, answer: 'Your questions have been answered: "Which store?"="Postgres", "Which checks?"="Lint, Unit, and one by hand". You can now continue with these answers in mind.' });
    pc.details.set("e1", { given: { questions: [{ id: "colour", header: "Colour", question: "Which colour?", options: [{ label: "Red", description: "Warm" }, { label: "Blue", description: "Cold" }] }] }, answer: '{"answers":{"colour":{"answers":["Blue"]}}}' });
    pc.details.set("e2", { given: { questions: [{ question: "Which way?", options: [{ label: "Left" }, { label: "Right" }] }] }, answer: "The user doesn't want to proceed with this tool use." });
    await open();
    await page.getByRole("button", { name: /Asked you$/ }).tap();
    for (const name of [/Which store/, /Which colour/, /Which way/]) await page.getByRole("button", { name }).tap();
    await see(page.getByText("Left"));
    const chosen = async (): Promise<string[]> => (await page.locator(".work li ul li").filter({ hasText: "Answer:" }).allInnerTexts()).map((text) => text.replace(/^Answer:\s*/, "").split("\n")[0]!.trim());
    await until(async () => JSON.stringify(await chosen()) === JSON.stringify(["Postgres", "Lint", "Unit", "and one by hand", "Blue"]));
    await see(page.getByText("One thing less to run"));
    // no code, and what is no answer is not taken for one
    equal(await page.getByText(/"answers"|multiSelect|You can now continue/).count(), 0);
    await see(page.getByText("The user doesn't want to proceed with this tool use."));
  } },

  "of a long path the name of the file is seen on a phone": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const folders = "/home/me/work/checkout-api/.claude/worktrees/payments/src/routes/", name = "payments.retry.ts";
    pc.another("pay", talk({ type: "tool", name: "Read", summary: `${folders}${name}` }, { type: "tool", name: "Edit", summary: "src/a.ts" }));
    await open();
    await page.getByRole("button", { name: /1 file edited, 1 read/ }).tap();
    // who hears it is told all of it
    const line = page.getByRole("button", { name: `Read ${folders}${name}` }), file = line.locator(".file");
    await see(file);
    deepEqual(await bare(file), [name]);
    const at = (await file.boundingBox())!, room = (await line.boundingBox())!;
    ok(at.x > room.x && at.x + at.width < room.x + room.width, `${at.x} and ${at.width} wide in ${room.x} and ${room.width}`);
  } },

  "words that are marked stand still while the answer grows, and then the end is followed again": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.chats.set("pay", talk(...Array.from({ length: 30 }, (_, i) => ({ type: "text" as const, text: `Line ${i}. ${"More words of it. ".repeat(i % 5)}` }))));
    await open();
    const line = page.getByText("Line 28."), more = async (from: number): Promise<void> => { for (let i = from; i < from + 4; i++) { pc.say("pay", { type: "text", id: `new${i}`, at: Date.now(), text: `News ${i}\n\nand more\n\nand more` }); await page.getByText(`News ${i}`).waitFor({ state: "attached" }); } };
    await see(line);
    const mark = (): Promise<void> => line.evaluate((element) => { getSelection()!.selectAllChildren(element); }), before = await rest(line);
    await mark();
    await more(0);
    const after = await rest(line);
    ok(Math.abs(after - before) <= 2, `${before}, and after the news ${after}`);
    ok((await page.evaluate(() => String(getSelection()))).startsWith("Line 28."));
    await see(page.getByRole("button", { name: "New below" }));
    await page.evaluate(() => getSelection()!.removeAllRanges());
    await until(() => inView(page.getByText("News 3")));
    await more(4);
    await until(() => inView(page.getByText("News 7")));
    // the way down is one, though the words stay marked
    await page.getByText("News 7").evaluate((element) => { getSelection()!.selectAllChildren(element); });
    await more(20);
    await page.getByRole("button", { name: "New below" }).evaluate((button) => { (button as unknown as { click(): void }).click(); });
    await until(() => inView(page.getByText("News 23")));
    await more(24);
    await until(() => inView(page.getByText("News 27")));
    // whoever goes away with words marked at the end comes back to it
    await page.getByText("News 27").evaluate((element) => { getSelection()!.selectAllChildren(element); });
    for (const pane of ["export", "pay"]) { await page.getByRole("link", { name: /^Back/ }).tap(); await page.locator(`.agents a[href='/next/pane/${pane}']`).first().tap(); await page.waitForURL(`**/pane/${pane}`); }
    await more(28);
    await until(() => inView(page.getByText("News 31")));
    await page.evaluate(() => getSelection()!.removeAllRanges());
    // who went elsewhere meanwhile stays there
    const other = page.getByText("News 30");
    await other.evaluate((element) => { getSelection()!.selectAllChildren(element); });
    await show(page.getByText("Line 20."));
    const there = await rest(page.getByText("Line 20."));
    await page.evaluate(() => getSelection()!.removeAllRanges());
    await more(32);
    const still = await rest(page.getByText("Line 20."));
    ok(Math.abs(still - there) <= 2, `${there}, and after the news ${still}`);
  } },

  "a message has its time, and can be copied": { size: { width: 1100, height: 800 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "idle" });
    const long = Array.from({ length: 30 }, (_, i) => `${i + 1}. order ${i + 1}`).join("\n");
    pc.another("pay", talk({ type: "user", text: long }, { type: "text", text: "I look first.", update: true }, { type: "tool", name: "Bash", summary: "bun test", ok: false }, { type: "text", text: "**Two** orders, __all__ of src/__tests__/a.ts, [docs/](https://example.com/a)__now__\n\n```sh\n# __init__\n```" }, { type: "user", text: "1. yes\n3. no" }));
    await page.addInitScript("Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text) => { globalThis.taken = text; } } })");
    await open();
    await page.getByRole("button", { name: "Worked 3m · 1 command · 1 failed" }).tap();
    await see(page.getByText("failed", { exact: true }));
    const taken = (): Promise<unknown> => page.evaluate("globalThis.taken"), foot = page.locator(".foot"), shown = (at: number): Promise<string> => foot.nth(at).evaluate((one) => (globalThis as unknown as { getComputedStyle(one: unknown): { opacity: string } }).getComputedStyle(one).opacity);
    equal(await foot.count(), 3);
    await page.getByText("I look first.").tap();
    await until(async () => await shown(1) === "1" && await shown(2) === "0");
    await page.getByRole("button", { name: "Copy as markdown" }).click();
    await until(async () => await taken() === "**Two** orders, __all__ of src/__tests__/a.ts, [docs/](https://example.com/a)__now__\n\n```sh\n# __init__\n```");
    await page.getByRole("button", { name: "Copy as plain text" }).click();
    await until(async () => await taken() === "Two orders, all of src/__tests__/a.ts, docs/now\n\n# __init__");
    equal(await page.locator(".me li[value='3']").last().textContent(), "no");
    // a long message of one's own is folded, and copied whole
    await show(page.getByRole("button", { name: "Show full message" }));
    await page.getByText("order 1", { exact: true }).tap();
    await page.getByRole("button", { name: "Copy message" }).first().click();
    await until(async () => await taken() === long);
    const height = async (): Promise<number> => (await page.locator(".me").first().boundingBox())!.height, folded = await height();
    await page.getByRole("button", { name: "Show full message" }).click();
    await until(async () => await height() > folded + 200);
    await page.getByRole("button", { name: "Show less" }).click();
    await until(async () => await inView(page.getByText("order 1", { exact: true })) && await height() === folded);
  } },

  "what code is written in is told by the sign of its language, or by its word where others have the same sign": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    // an agent names the file now and then where the language belongs
    const boxes = { "src/app/page.tsx": "src/app/page.tsx", 'java title="Example"': "java Example", toml: "toml", "c++": "c++", bash: "" };
    pc.another("pay", talk({ type: "text", text: Object.keys(boxes).map((said) => `\`\`\`${said}\nx\n\`\`\``).join("\n\n") }));
    await open();
    const heads = page.locator("figure figcaption");
    await until(async () => await heads.locator(".kind svg").count() === 2);
    deepEqual((await heads.allInnerTexts()).map((said) => said.replace(/\s+/g, " ").trim()), Object.values(boxes));
    deepEqual(await heads.getByRole("img").evaluateAll((all) => all.map((one) => one.getAttribute("aria-label"))), ["java", "toml", "c++", "bash"]);
  } },

  "tables, long code, boxes and links of a reply are as they were": { size: { width: 1100, height: 800 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const code = Array.from({ length: 120 }, (_, i) => `const n${i} = ${i};`).join("\n"), table = '| name | value |\n|---|---|\n| **a** | **1<br>2** |\n| b, c | "3" |\n| =1+1 | -5 |';
    pc.another("pay", talk({ type: "text", text: `> [!WARNING]\n> Not [deployed][1].\n>\n> At all.\n\n[1]: https://example.com/\n\n> [!OTHER]\n> A quote.\n\nIt is in docs/plan.md로 and \`notes.md\`.\n\n${table}\n\n\`\`\`ts title="src/n.ts"\n${code}\n\`\`\`\n\nhttps://github.com/ovis-sh/ovis/pull/7825 and [the issue](https://github.com/ovis-sh/ovis/issues/1), 5 <br> 6` }));
    await page.addInitScript("Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text) => { globalThis.taken = text; } } })");
    await open();
    const taken = (): Promise<unknown> => page.evaluate("globalThis.taken");
    await show(page.getByRole("note"));
    await see(page.getByRole("note").getByRole("link", { name: "deployed" }));
    equal(await page.getByRole("note").innerText().then((said) => said.replace(/\s+/g, " ").trim()), "Warning Not deployed. At all.");
    await see(page.locator("blockquote", { hasText: "[!OTHER]" }));
    // what only says where a link leads
    equal(await page.getByText("[1]:").count(), 0);
    await page.getByRole("button", { name: "Copy table as CSV" }).tap();
    await until(async () => await taken() === 'name,value\na,"1\n2"\n"b, c","""3"""\n\'=1+1,-5');
    await page.getByRole("button", { name: "Copy table as Markdown" }).tap();
    await until(async () => await taken() === table);
    const listing = page.locator("figure"), last = listing.getByText("n119");
    await see(listing.getByText(/^src\/n\.ts/));
    // the kind of the file stands before its name, as a sign
    await see(listing.locator(".kind svg"));
    await rest(listing);
    equal(await last.count(), 0);
    await listing.getByRole("button", { name: "Copy" }).tap();
    await until(async () => await taken() === code);
    await see(listing.getByRole("button", { name: "Copied" }));
    // opened at the end of the chat, its beginning stays in sight
    await listing.getByRole("button", { name: "Show all 120 lines" }).tap();
    await last.waitFor({ state: "attached" });
    await until(() => inView(listing.getByText(/^src\/n\.ts/)));
    await listing.getByRole("button", { name: "Show less" }).tap();
    equal(await last.count(), 0);
    equal(await page.getByRole("link", { name: "ovis-sh/ovis#7825" }).getAttribute("href"), "https://github.com/ovis-sh/ovis/pull/7825");
    await see(page.getByRole("link", { name: "the issue" }));
    await see(page.getByText("5 <br> 6"));
    equal(await page.getByRole("link", { name: "docs/plan.md", exact: true }).getAttribute("href"), "/next/pane/pay/file/docs%2Fplan.md;docs%2Fplan.md");
    await see(page.getByRole("link", { name: "notes.md", exact: true }));
  } },

  "an address in a reply ends before the Korean or Japanese right behind it, and one of this PC opens without its http": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const its = (address: string): string => `/next/pane/pay/web/${encodeURIComponent(address)}`, github = "https://github.com/ovis-sh/ovis/pull/7907", wiki = "https://ko.wikipedia.org/wiki/한글";
    pc.another("pay", talk({ type: "text", text: `${github}에서 봅니다.\n\nhttp://localhost:3000/에서 봅니다.\n\nhttps://example.com/guide。次に\n\n${wiki}\n\nhttps://namu.wiki/w/C언어\n\n[페이지](localhost:17994), [기록](0/out.log)` }));
    await open();
    const link = (name: string): Locator => page.getByRole("link", { name });
    await see(link("페이지"));
    for (const [name, to] of [["ovis-sh/ovis#7907", github], ["localhost:3000", its("http://localhost:3000/")], ["guide", "https://example.com/guide"], ["wikipedia", wiki], ["namu", "https://namu.wiki/w/C언어"], ["페이지", its("http://localhost:17994")]] as const)
      equal(await link(name).getAttribute("href"), to);
    // the short name is only its look: what is copied is the address
    await see(page.locator("p", { hasText: `${github}에서 봅니다.` }));
    ok(!(await page.getByRole("link", { name: "기록" }).getAttribute("href"))!.includes("/web/"));
  } },

  "a file named in an answer is the sign of its kind and its bare name, and a copy has the whole path": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.another("pay", talk({ type: "text", text: "Look at `src/api/index.ts:12`, src/web/index.ts and docs/plan.md로, also `next/client/`.\n\nThen src/__tests__/cart.test.ts:42와 pkg/__init__.py, web/__init__.py, app/(auth)/__tests__/page.tsx in https://example.com/__tests__/b.html now.\n\n[plan.md](/work/docs/plan.md:3) and [what comes next](docs/plan.md), [`cart.ts`](https://example.com/cart.ts)" },
      // what only begins as a file keeps all its words, and so does the middle that Markdown takes for strong ones
      { type: "text", text: "Run `vendor/bin/phpunit tests/a.php` on **src**/pay/a.ts, a `res.json` of TypeScript/Node.js, __all__ of it in src/__mocks__. __Then__.so" },
      { type: "text", text: Array.from({ length: 24 }, (_, n) => `${"x".repeat(n % 9)} src/some-folder/a${n}.ts`).join(" ") }));
    await open();
    const files = page.locator(".says").first().locator(".file");
    await until(async () => await files.count() === 10);
    // two that are called the same are told apart, also by what stands between lines
    deepEqual(await bare(files), ["api/index.ts:12", "web/index.ts", "plan.md", "client/", "cart.test.ts:42", "pkg/__init__.py", "web/__init__.py", "page.tsx", "plan.md:3", "what comes next"]);
    await show(page.locator(".says").nth(1));
    equal(await page.locator(".says").nth(1).innerText(), "Run vendor/bin/phpunit tests/a.php on src/pay/a.ts, a res.json of TypeScript/Node.js, all of it in src/__mocks__. Then.so");
    // wherever a line ends, the sign stands on the one its name begins on
    const rows = page.locator(".says").nth(2).locator(".name");
    equal(await rows.count(), 24);
    deepEqual(await rows.evaluateAll((names) => names.filter((name) => { const range = name.ownerDocument.createRange(); range.setStart(name.firstChild!, 0); range.setEnd(name.firstChild!, 1); const letter = range.getBoundingClientRect(), sign = name.lastElementChild!.getBoundingClientRect(); return sign.right > letter.left || Math.abs(sign.top - letter.top) > 8; }).length), 0);
    deepEqual(await Promise.all((await files.all()).map((one) => one.getAttribute("title"))), ["src/api/index.ts:12", "src/web/index.ts", "docs/plan.md", "next/client/", "src/__tests__/cart.test.ts:42", "pkg/__init__.py", "web/__init__.py", "app/(auth)/__tests__/page.tsx", "/work/docs/plan.md:3", "docs/plan.md"]);
    // nothing of the folder has any room, and each has its sign
    for (const whole of await page.locator(".says .file .whole").all()) equal(await whole.evaluate((folder) => folder.getBoundingClientRect().width), 0);
    await until(async () => await files.locator(".kind svg").count() === 10);
    // who hears it hears the whole path, and a link says its own words
    for (const [name, to] of [["src/api/index.ts:12", "src%2Fapi%2Findex.ts%3A12"], ["what comes next", "docs%2Fplan.md"]] as const) ok((await page.getByRole("link", { name, exact: true }).getAttribute("href"))!.startsWith(`/next/pane/pay/file/${to}`));
    equal(await page.getByRole("link", { name: "cart.ts", exact: true }).getAttribute("href"), "https://example.com/cart.ts");
    equal(await page.getByRole("link", { name: "https://example.com/__tests__/b.html" }).getAttribute("href"), "https://example.com/__tests__/b.html");
    equal(await page.evaluate(`{ const all = getSelection(); all.selectAllChildren(document.querySelector(".says p")); const said = all.toString(); all.removeAllRanges(); said; }`), "Look at src/api/index.ts:12, src/web/index.ts and docs/plan.md로, also next/client/.");
    await page.getByRole("link", { name: "src/web/index.ts" }).tap();
    await until(() => /\/file\/.*src%2Fweb%2Findex\.ts$/.test(page.url()));
  } },

  "a step, the changed files, a message and the list behind an @ name a file as an answer does": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const at = Date.now(), step = (name: string, summary: string): Entry => ({ type: "tool", id: summary, at, name, summary, ok: true, detail: true });
    pc.another("pay", [
      { type: "user", id: "go", at, text: "Look at @src/web/index.ts", files: [] }, step("Read", "/work/src/api/index.ts"), step("Edit", "/work/src/web/index.ts"), step("Read", "/work/docs/a plan.md"), step("Edit", "/work/app/(auth)/[id]/page.tsx"), step("Bash", "cat docs/plan.md"), step("Grep", "/api/users"), { ...step("Bash", "Count the orders of today"), says: true } as Entry,
      { type: "text", id: "done", at, text: "Done" }, { type: "files", id: "changed", at, changed: ["src/web/index.ts", "docs/a plan.md", "old.py"], added: ["docs/a plan.md"], deleted: ["old.py"], lines: [{ added: 4, removed: 1 }, { added: 7, removed: 0 }, { added: 0, removed: 12 }] },
      { type: "user", id: "more", at, text: "And the rest", files: [] }, { type: "text", id: "rest", at, text: "Done too" }, { type: "files", id: "too", at, changed: ["src/web/index.ts", "src/way.ts"], lines: [{ added: 1, removed: 1 }, null] },
    ]);
    await open();
    await see(page.locator(".me .file"));
    deepEqual(await bare(page.locator(".me .file")), ["index.ts"]);
    await page.locator(".work").getByRole("button").tap();
    // a command and what is looked for are told as they were given, and the two that are called the same are told apart
    const steps = page.locator(".work li");
    await until(async () => await steps.count() === 7);
    deepEqual(await bare(steps.locator(".file")), ["api/index.ts", "web/index.ts", "a plan.md", "page.tsx"]);
    // and what the agent says that a command is for has the letters of words, not those of code
    const letters = (said: string): Promise<string> => steps.getByText(said, { exact: true }).evaluate((said) => getComputedStyle(said).fontFamily), words = await steps.first().evaluate((step) => getComputedStyle(step).fontFamily);
    deepEqual([await letters("Count the orders of today") === words, await letters("cat docs/plan.md") === words, await letters("/api/users") === words], [true, false, false]);
    await see(page.getByRole("button", { name: "Read /work/src/api/index.ts" }));
    // what became of a file stands before its sign; one that is gone opens nothing
    const changed = page.getByText("3 files changed").locator("xpath=..");
    deepEqual(await bare(changed.locator(".file")), ["index.ts", "a plan.md", "old.py"]);
    deepEqual(await changed.locator("b[title]").allTextContents(), ["A", "D"]);
    // how many lines came and went, of all and of each; of all only where that is known of each
    equal(await changed.textContent(), "3 files changed+11 −13src/web/index.ts+4 −1Adocs/a plan.md+7 −0Dold.py+0 −12");
    equal(await page.getByText("2 files changed").locator("xpath=..").textContent(), "2 files changedsrc/web/index.ts+1 −1src/way.ts");
    deepEqual(await changed.getByRole("link").evaluateAll((all) => all.map((link) => link.getAttribute("aria-label"))), ["src/web/index.ts", "docs/a plan.md"]);
    await box(page).fill("see @pay");
    const offered = page.getByRole("option").filter({ hasText: "payments.ts" });
    await see(offered);
    await until(async () => await offered.locator(".kind svg").count() === 1);
  } },

  "a copy out of a file that is read as a page has the whole path of what is named by its end": { async walk({ page, pc, open }) {
    pc.files.set("/home/me/shop/notes.md", "See `src/api/index.ts` first");
    await page.addInitScript(`addEventListener("copy", () => { globalThis.wide = document.querySelector(".whole").getBoundingClientRect().width; })`);
    await open(`/next/pane/pay/file/${encodeURIComponent("/home/me/shop/notes.md")}`);
    const whole = page.locator("article .whole"), wide = (): Promise<number> => whole.evaluate((folder) => folder.getBoundingClientRect().width);
    await until(async () => await whole.count() === 1);
    equal(await wide(), 0);
    await page.evaluate(`getSelection().selectAllChildren(document.querySelector("article p"))`);
    await page.keyboard.press("ControlOrMeta+KeyC");
    // the browser takes the look along: with no size the folder would be pasted unseen
    await until(async () => await page.evaluate("globalThis.wide > 20"));
    await until(async () => await wide() === 0);
  } },

  "a tap on a message shows its time, and a second hides it": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "idle" });
    pc.another("pay", talk({ type: "user", text: "hello" }, { type: "text", text: "Hello to you" }));
    await open();
    const time = page.locator(".foot time"), seen = async (): Promise<number[]> => Promise.all((await time.all()).map(async (one) => (await one.locator("xpath=..").boundingBox())!.width > 2 ? 1 : 0));
    await see(page.getByText("Hello to you"));
    await until(async () => String(await seen()) === "0,0");
    await page.getByText("Hello to you").tap();
    await until(async () => String(await seen()) === "0,1");
    await page.getByText("Hello to you").tap();
    await until(async () => String(await seen()) === "0,0");
  } },

  "what nobody typed is one line that opens to all of it, and says whose it is": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const at = Date.now(), report = "## Prices\n\nThe rounding was right.\n\n- one\n- two";
    pc.say("pay",
      { type: "note", id: "n1", at, of: "session", title: "ovis-refactor 10-boxes", text: "#7803 is in main.\nPlease merge it before you go on.\nNothing else changed." },
      { type: "note", id: "n2", at, of: "task", title: "Check the prices", text: report },
      { type: "note", id: "n3", at, of: "task", title: "Read the old code", text: "It hit its limit.", ended: "failed" },
      { type: "note", id: "n4", at, of: "stop", text: "Conversation interrupted" },
      { type: "note", id: "n5", at, of: "summary", text: "## The work so far\n\nAll of it." });
    await open();
    const peer = page.locator(".told", { hasText: "Message from another session: ovis-refactor 10-boxes" }), last = peer.getByText("Nothing else changed.");
    await see(peer.getByText("#7803 is in main.").first());
    equal(await last.isVisible(), false);
    await peer.locator("summary").tap();
    await see(last);
    // a chat has many of these, and some are longer than all else in it: what nobody opened is not drawn, but its words are there for the browser's own search
    equal(await page.locator(".row :is(h3, h4)").count(), 0);
    ok((await page.locator("details", { hasText: "Show summary" }).textContent())!.includes("All of it."));
    // that search opens one without a press, and so do tools
    await page.locator("details", { hasText: "Check the prices" }).evaluate((one) => { (one as HTMLDetailsElement).open = true; });
    await see(page.getByRole("heading", { name: "Prices" }));
    const summary = page.getByRole("heading", { name: "The work so far" });
    await page.getByText("Show summary").tap();
    await see(summary);
    await page.getByText("Hide summary").tap();
    await gone(summary);
    await see(page.locator(".told", { hasText: "Read the old code" }).getByText("failed"));
    await see(page.getByText(/^Stopped/));
  } },

  "what is read stays where it is while the chat grows above and below": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.chats.set("pay", talk(...Array.from({ length: 200 }, (_, i) => ({ type: i === 180 ? "user" as const : "text" as const, text: `Line ${i}. ${"More words of it. ".repeat(i % 9)}` }))));
    await open();
    await see(page.getByText("Line 199."));
    const line = page.getByText("Line 170.");
    await show(line);
    const before = await rest(line);
    for (let i = 0; i < 5; i++) { pc.say("pay", { type: "text", id: `new${i}`, at: Date.now(), text: `News ${i}\n\nand more\n\nand more` }); await Bun.sleep(60); }
    await see(page.getByRole("button", { name: "New below" }));
    await page.getByText("News 4").waitFor({ state: "attached" });
    // between two frames it may stand elsewhere for a moment, which nobody sees; and no finger jumps from there
    const after = await rest(line);
    ok(Math.abs(after - before) <= 2, `${before}, and after the news ${after}`);
    // and it is there again after a look at the terminal
    await page.getByRole("link", { name: "Terminal", exact: true }).tap();
    await gone(line);
    await page.getByRole("link", { name: "Chat", exact: true }).tap();
    await see(line);
    const back = await rest(line);
    ok(Math.abs(back - before) <= 2, `${before}, and after the terminal ${back}`);

    // near the beginning it reads on by itself
    const oldest = page.getByText("Line 151."), at = await oldest.evaluate((line) => { line.scrollIntoView(); return line.getBoundingClientRect().y; });
    await page.getByText("Line 101.").waitFor({ state: "attached" });
    const then = await rest(oldest);
    ok(Math.abs(then - at) <= 2, `${at}, and after the older ones ${then}`);

    await page.getByRole("button", { name: "New below" }).tap();
    await see(page.getByText("News 4"));
    pc.say("pay", { type: "text", id: "last", at: Date.now(), text: "The very last" });
    await until(() => inView(page.getByText("The very last")));
  } },

  "whoever comes down to the end of a chat has seen all of it, and follows it again, also where something is written as they come": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.chats.set("pay", talk(...Array.from({ length: 60 }, (_, i) => ({ type: "text" as const, text: `Line ${i}.` }))));
    await open();
    await see(page.getByText("Line 59."));
    const log = page.getByRole("log"), news = page.getByRole("button", { name: "New below" }), below = page.getByRole("button", { name: "To the newest" });
    const by = async (y: number): Promise<void> => { await log.evaluate((box, y) => new Promise((done) => { box.scrollBy(0, y); requestAnimationFrame(() => requestAnimationFrame(done)); }), y); };
    await by(-500);
    await see(below);
    pc.say("pay", { type: "text", id: "new1", at: Date.now(), text: "News one." });
    await see(news);
    // as a wheel comes down: not in one go
    await by(await leftBelow(log) - 16);
    await gone(news);
    await by(16);
    equal(await leftBelow(log), 0);
    await by(-500);
    await see(below);
    // the last row grows in the very moment in which they come to the end
    await log.evaluate((box) => {
      const row = [...box.querySelectorAll<HTMLElement>("[data-id]")].at(-1)!;
      box.scrollBy(0, box.scrollHeight);
      row.style.paddingBottom = "300px";
    });
    await gone(below);
    await until(async () => await leftBelow(log) === 0);
    pc.say("pay", { type: "text", id: "new2", at: Date.now(), text: "News two." });
    await until(() => inView(page.getByText("News two.")));
  } },

  "a chat comes onto the screen from its end upwards, some rows at a time, and so does what is further up in it": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.chats.set("pay", talk(...Array.from({ length: 150 }, (_, i) => ({ type: i % 5 ? "text" as const : "user" as const, text: `Line ${i}. ${"More words of it. ".repeat(90)}` }))));
    // each change of the page, by how many rows came with it, and after how many pictures
    await page.addInitScript(() => {
      const came: { rows: number; after: number }[] = (window as unknown as { came: object[] }).came = [];
      let after = 0;
      requestAnimationFrame(function next() { after++; requestAnimationFrame(next); });
      new MutationObserver((changes) => {
        const rows = changes.flatMap(({ addedNodes }) => Array.from(addedNodes)).reduce((sum, node) => sum + (node instanceof Element ? node.matches(".row") ? 1 : node.querySelectorAll(".row").length : 0), 0);
        if (rows > 0) came.push({ rows, after });
      }).observe(document, { childList: true, subtree: true });
    });
    await open();
    const lines = async (): Promise<number[]> => (await page.locator(".row").allTextContents()).flatMap((text) => /Line (\d+)\./.exec(text)?.[1] ?? []).map(Number), from = async (first: number): Promise<void> => until(async () => (await lines()).join() === Array.from({ length: 150 - first }, (_, i) => first + i).join());
    await from(100);
    const steps = (): Promise<{ rows: number; after: number }[]> => page.evaluate(() => (window as unknown as { came: { rows: number; after: number }[] }).came), opened = (await steps()).length;
    await page.locator(".scroller").evaluate((box) => { box.scrollTop = -box.scrollHeight; });
    await from(50);
    const came = await steps(), told = came.map(({ rows, after }) => `${rows} after ${after}`).join();
    ok(Math.max(...came.map(({ rows }) => rows)) < 20, `so many rows at a time: ${told}`);
    // and in Chrome, which by itself draws several of them at once, somebody who scrolls sees each
    if (page.context().browser()!.browserType().name() === "chromium") equal(new Set(came.slice(opened).map(({ after }) => after)).size, came.length - opened, told);
  } },

  "who sends something from further up is with it at the end, and what another window sends moves nobody": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.chats.set("pay", talk(...Array.from({ length: 40 }, (_, i) => ({ type: i === 30 ? "user" as const : "text" as const, text: `Line ${i}. ${"More words of it. ".repeat(i % 9)}` }))));
    await open();
    await see(page.getByText("Line 39."));
    const line = page.getByText("Line 10.");
    await show(line);
    await rest(line);
    await page.getByRole("combobox").fill("And from me");
    await page.getByRole("button", { name: "Send" }).tap();
    await until(() => inView(page.locator(".mine", { hasText: "And from me" })));
    await show(line);
    const mine = await rest(line), other = await page.context().newPage();
    await other.goto(page.url());
    await other.getByRole("combobox").fill("From over there");
    await other.getByRole("button", { name: "Send" }).tap();
    await page.locator(".mine", { hasText: "From over there" }).waitFor({ state: "attached" });
    // WebKit draws nothing in a window behind another
    await page.bringToFront();
    const still = await rest(line);
    ok(Math.abs(still - mine) <= 2, `${mine}, and after the other window ${still}`);
  } },

  "on a phone the tabs are not measured, nor an open menu looked for, for the news of another pane": { async walk({ page, pc, open }) {
    await page.addInitScript(`{ globalThis.looks = 0; const { getBoundingClientRect } = Element.prototype, { querySelector } = Document.prototype;
      Element.prototype.getBoundingClientRect = function () { if (this.querySelector(":scope > [data-tab]")) looks += 1; return getBoundingClientRect.call(this); };
      Document.prototype.querySelector = function (what) { if (what.includes("aria-expanded=true")) looks += 1; return querySelector.call(this, what); }; }`);
    pc.gone("question:q1");
    await open("/next/pane/pay");
    await see(box(page));
    // what its own pane is called is told after it, so that has come once this is seen
    const looks = (): Promise<number> => page.evaluate<number>("looks"), told = async (title: string): Promise<void> => {
      pc.change("retry", { title });
      pc.change("pay", { title: `${title} here` });
      await see(page.getByText(`${title} here`, { exact: true }).first());
    };
    // the menu of a tab has come: only then an open one is looked for
    await see(page.locator("[data-asks]"));
    let before = -1, same = 0, all = 0;
    await until(async () => { await told(`Early ${all++}`); const now = await looks(); same = now === before ? same + 1 : 0; before = now; return same >= 4; });
    for (let i = 0; i < 5; i++) await told(`News ${i}`);
    equal(await looks(), before);
  } },

  "a chat is not drawn anew for what the PC tells of another pane, but for what it tells of its own": { size: { width: 1280, height: 700 }, async walk({ page, pc, open }) {
    // it asks what is marked each time that it is drawn
    await page.addInitScript(`{ const real = getSelection; globalThis.drawn = 0; globalThis.getSelection = () => { drawn += 1; return real.call(globalThis); }; }`);
    pc.gone("question:q1");
    await open("/next/pane/pay");
    await see(page.locator(".chat .row"));
    const drawn = (): Promise<number> => page.evaluate<number>("drawn"), title = async (pane: string, words: string): Promise<void> => { pc.change(pane, { title: words }); await see(page.locator(".list").getByText(words).first()); };
    // what comes after the first picture is over
    let before = -1, same = 0, times = 0;
    await until(async () => { await title("export", `Still ${times++}`); const now = await drawn(); same = now === before ? same + 1 : 0; before = now; return same >= 8; });
    for (const words of ["One", "Two", "Three"]) await title("retry", words);
    equal(await drawn(), before);
    pc.say("pay", { type: "text", id: "news", at: Date.now(), text: "News of its own" });
    await see(page.getByText("News of its own"));
    ok(await drawn() > before);
    // and it says that the PC is gone
    pc.off = true;
    pc.cut();
    await see(page.locator(".chat").getByRole("status"));
  } },

  "an agent that its own work woke is at it since then, and not since its status is the same": { async walk({ page, pc, open }) {
    const MINUTE = 60_000, ago = (minutes: number): number => Date.now() - minutes * MINUTE;
    pc.gone("question:q1");
    pc.change("pay", { status: "working", since: ago(18 * 60) });
    pc.chats.set("pay", talk({ type: "user", text: "Watch the build", at: ago(18 * 60) }, { type: "tool", name: "Bash", summary: "bun run build", ok: true, at: ago(18 * 60 - 1) }, { type: "text", text: "I watch it.", ends: true, at: ago(17 * 60) }));
    await open();
    // nothing tells yet when the end of a command woke it, nor that it did
    await see(page.getByText("Working…"));
    const clock = page.getByText("Working…").locator("~ .tabular-nums");
    equal(await clock.count(), 0);
    pc.say("pay", { type: "tool", id: "woken", name: "Bash", summary: "cat log", ok: true, detail: true, at: ago(3.5) }, { type: "tool", id: "then", name: "Bash", summary: "bun test", ok: null, detail: true, at: ago(2) });
    await see(clock);
    await until(async () => /^· 3m/.test(await clock.innerText()));
    // the turn before is told by itself
    await see(page.getByRole("button", { name: /^Ran bun run build · 1h/ }));
    // what was sent just now is not in the record yet, and what stands there is over
    pc.say("pay", { type: "text", id: "said", at: ago(1), text: "It passed." });
    pc.change("pay", { status: "working", since: ago(0) });
    await until(async () => /^· \d+s$/.test(await clock.innerText().catch(() => "")));
  } },

  "the time of the turn before goes away once an agent was woken, also where only other panes have news then": { size: { width: 1280, height: 700 }, async walk({ page, pc, open }) {
    const ago = (seconds: number): number => Date.now() - seconds * 1_000;
    await page.clock.install();
    pc.gone("question:q1");
    pc.change("pay", { status: "working", since: ago(18 * 3_600) });
    pc.chats.set("pay", talk({ type: "user", text: "Watch the build", at: ago(18 * 3_600) }, { type: "text", text: "I watch it.", ends: true, at: ago(-10) }));
    await open();
    const clock = page.locator(".chat").getByText("Working…").locator("~ .tabular-nums");
    await see(clock);
    // their news keeps the line: one that is silent is asked for anew after some seconds, and that would draw the chat
    for (let i = 0; i < 23; i++) {
      await page.clock.runFor(1_000);
      pc.change("retry", { title: `News ${i}` });
      await see(page.locator(".list").getByText(`News ${i}`, { exact: true }).first());
    }
    await gone(clock);
    await see(page.locator(".chat").getByText("Working…"));
  } },

  "from when a watch wakes the agent until its first step nothing but that it works is seen": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "idle" });
    pc.chats.set("pay", talk({ type: "user", text: "Watch the build" }, { type: "text", text: "I wait for it.", ends: true }));
    await open();
    await see(page.getByText("I wait for it."));
    // all that stands under what was said, after each frame is drawn
    await page.evaluate(`{ window.frames = []; const drawn = new MessageChannel(), look = () => requestAnimationFrame(() => drawn.port2.postMessage(0));
      drawn.port1.onmessage = () => { const now = document.querySelector("[role=log]").innerText.split("I wait for it.").at(-1).replace(/^\\s*MD\\s+TXT\\s+\\d+:\\d+ [AP]M|\\d+s/g, "").replace(/[\\s·]+/g, " ").trim(); if (now !== frames.at(-1)) frames.push(now); look(); };
      look(); }`);
    pc.change("pay", { status: "working" });
    // what the PC reads off the real screen, from the look before it to the one with the step
    const looks = (JSON.parse(readFileSync(new URL("../agents/claude/recordings/2.1.357-writes-woken.json", import.meta.url), "utf8")) as ({ text: string } | null)[]).slice(0, 3);
    for (const look of looks) { pc.writes("pay", look?.text ?? ""); await Bun.sleep(300); }
    await see(page.getByText("Working…"));
    pc.writes("pay", "");
    pc.say("pay", { type: "tool", id: "step", at: Date.now(), name: "Bash", summary: "cat log", ok: null, detail: true });
    const frames = (): Promise<string[]> => page.evaluate("frames");
    await until(async () => (await frames()).at(-1)!.endsWith("cat log"));
    // from its first word on never nothing, not for one frame
    const all = await frames();
    deepEqual([...new Set(all.slice(all.indexOf("Working…")))], ["Working…", "Working… Running cat log"]);
  } },

  "what comes into a chat is drawn at once, and the line that says that the agent works stays in its place": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "working", since: Date.now() });
    pc.chats.set("pay", talk({ type: "user", text: "Go on" }));
    await open();
    const works = page.getByRole("log").getByText("Working…");
    await see(works);
    // after each frame: how many rows on the screen are left out, and where it says that the agent works
    await page.evaluate(`{ const log = document.querySelector("[role=log]"), drawn = new MessageChannel(), look = () => requestAnimationFrame(() => drawn.port2.postMessage(0)); window.frames = [];
      drawn.port1.onmessage = () => { const edge = log.getBoundingClientRect(), line = [...log.querySelectorAll("b")].find((b) => b.textContent === "Working…");
        frames.push({ out: [...log.querySelectorAll(".row")].filter((row) => { const { top, bottom } = row.getBoundingClientRect(); return bottom > edge.top && top < edge.bottom && row.firstElementChild?.checkVisibility({ contentVisibilityAuto: true }) === false; }).length, at: line && Math.round(line.getBoundingClientRect().left) });
        look(); };
      look(); }`);
    const down = (): Promise<number> => works.evaluate((line) => Math.round(line.getBoundingClientRect().top)), first = await down();
    for (let i = 0; i < 12; i++) {
      pc.say("pay", i % 2 ? { type: "text", id: `said${i}`, at: Date.now(), text: `Step ${i} is done.` } : { type: "tool", id: `step${i}`, name: "Bash", summary: `make step${i}`, ok: null, detail: true, at: Date.now() });
      await page.getByText(i % 2 ? `Step ${i} is done.` : `make step${i}`).waitFor({ state: "attached" });
      await Bun.sleep(80);
      // the first step takes the line over where it stands, under the name of the agent
      if (i === 0) equal(await down(), first);
    }
    const frames = await page.evaluate<{ out: number; at?: number }[]>("frames");
    deepEqual({ out: frames.filter(({ out }) => out > 0).length, gone: frames.filter(({ at }) => at === undefined).length, places: new Set(frames.map(({ at }) => at)).size }, { out: 0, gone: 0, places: 1 });
  } },

  "an agent that is done a moment before its answer is there keeps its name and its place, and nothing drops": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "working", since: Date.now() });
    pc.chats.set("pay", talk(...Array.from({ length: 14 }, (_, i) => ({ type: "text" as const, text: `Before ${i}.` })), { type: "user", text: "How much is it?" }));
    await open();
    const log = page.getByRole("log"), works = log.getByText("Working…"), names = log.getByText("Claude", { exact: true }), where = async (): Promise<number[]> => [await rest(page.getByText("How much is it?")), await rest(names.last()), await names.count()];
    await see(works);
    const before = await where();
    pc.change("pay", { status: "idle", since: Date.now() });
    await gone(works);
    deepEqual(await where(), before);
    pc.say("pay", { type: "text", id: "answer", at: Date.now(), text: "4,000 won.", ends: true });
    const answer = log.getByText("4,000 won.");
    await see(answer);
    // right under that name
    const [asked, name, count] = await where();
    ok(count === before[2] && asked! <= before[0]! && await rest(answer) - name! < 40, `${asked}, ${name}, ${await rest(answer)}`);
    // and not under what nobody answers: what a command printed, and a message that never got there
    pc.say("pay", { type: "user", id: "model", at: Date.now(), text: "/model sonnet", files: [] });
    pc.say("pay", { type: "note", id: "set", at: Date.now(), of: "output", text: "Set model to Sonnet 5.6" });
    await see(log.getByText("Set model to Sonnet 5.6"));
    equal(await names.count(), count!);
    pc.next = (request) => ({ request, result: "refused", why: "draft" });
    await box(page).fill("And two of them?");
    await page.getByRole("button", { name: "Send" }).tap();
    await see(log.getByText(/^Not sent/));
    equal(await names.count(), count!);
  } },

  "nothing in a chat moves where its PC is gone while the agent is at what somebody just said": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "working", since: Date.now() });
    pc.chats.set("pay", talk(...Array.from({ length: 14 }, (_, i) => ({ type: "text" as const, text: `Before ${i}.` })), { type: "user", text: "How much is it?" }));
    await open();
    const log = page.getByRole("log"), works = log.getByText("Working…"), where = async (): Promise<number[]> => [await rest(page.getByText("How much is it?")), await rest(log.getByText("Claude", { exact: true }).last())];
    await see(works);
    const before = await where();
    pc.off = true;
    pc.cut();
    await see(log.getByText("Can't reach the PC. Reconnecting…"));
    deepEqual(await where(), before);
    pc.off = false;
    await see(works);
    deepEqual(await where(), before);
  } },

  "what is marked stays so while much comes in, and what comes far below somebody who reads further up is not drawn for them": { size: { width: 1100, height: 800 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "working", since: Date.now() });
    pc.chats.set("pay", talk({ type: "user", text: "Go on" }));
    await open();
    await see(page.getByRole("log").getByText("Working…"));
    let come = 0;
    const row = (n: number): Locator => page.locator(`[data-id="n${n}"]`), say = async (many: number): Promise<void> => {
      for (let i = 0; i < many; i++) { come++; pc.say("pay", { type: "text", id: `n${come}`, at: Date.now(), text: `Row ${come}. ${"More of its words. ".repeat(1 + come % 9)}` }); await row(come).waitFor({ state: "attached" }); await Bun.sleep(20); }
    };
    // of the rows that came so far those the browser looks after again are the older ones, and none is lost to whoever goes up
    await say(45);
    const isDrawn = (n: number): Promise<boolean> => row(n).evaluate((one) => one.firstElementChild!.checkVisibility({ contentVisibilityAuto: true }));
    deepEqual([await isDrawn(1), await isDrawn(45)], [false, true]);
    const scroll = async (by: number, until: () => Promise<boolean>): Promise<void> => { for (let i = 0; i < 100 && !await until(); i++) { await page.getByRole("log").evaluate((log, by) => log.scrollBy(0, by), by); await Bun.sleep(30); } };
    const isAbove = async (n: number, y: number): Promise<boolean> => (await row(n).boundingBox())!.y > y;
    await scroll(-200, () => isAbove(10, 80));
    const top = (await row(12).boundingBox())!.y;
    await say(4);
    deepEqual([await isDrawn(46), await isDrawn(49), Math.abs((await row(12).boundingBox())!.y - top) < 0.05], [false, false, true]);
    // marked with the mouse, off the screen again, and then more than a few screens of it come in
    const at = async (n: number): Promise<{ x: number; y: number }> => { const { x, y } = (await row(n).locator(".says p").boundingBox())!; return { x: x + 3, y: y + 10 }; }, from = await at(11), to = await at(15);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x + 90, to.y, { steps: 10 });
    await page.mouse.up();
    const rows = (): Promise<string> => page.evaluate("(getSelection().toString().match(/Row \\d+/g) ?? []).join()"), marked = "Row 11,Row 12,Row 13,Row 14,Row 15";
    equal(await rows(), marked);
    // whoever goes on to the end by the button follows it, with the words still marked
    await page.getByRole("button", { name: "New below" }).click();
    await say(50);
    deepEqual([await rows(), await leftBelow(page.getByRole("log")) < 1], [marked, true]);
  } },

  "an address in code can be pressed, also across its colours, and the code is copied as it is": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const code = "// see https://example.com/guide에서\nconst at = 'https://example.com/a?b=1';\nopen(`https://${host}/`);";
    pc.say("pay", { type: "text", id: "code", at: Date.now(), text: `Open this:\n\n\`\`\`\nhttps://home-server.example.net:17421/next\n\`\`\`\n\n\`\`\`ts\n${code}\n\`\`\`\n\nAnd http://localhost:5173 here:\n\n\`\`\`\n┌ 화면 ┐ http://localhost:5173/ 열기\n\`\`\`` });
    await open();
    const plain = page.locator("figure a", { hasText: "home-server" });
    await see(plain);
    deepEqual([await plain.getAttribute("href"), await plain.getAttribute("target")], ["https://home-server.example.net:17421/next", "_blank"]);
    // its look is that of the code around it
    equal(await plain.evaluate((link) => getComputedStyle(link).color === getComputedStyle(link.parentElement!).color), true);
    const listing = page.locator("figure", { hasText: "const at" });
    await until(async () => await listing.locator("a [class^=c-]").count() > 0);
    deepEqual(await listing.locator("a").evaluateAll((links) => links.map((link) => [link.getAttribute("href"), link.textContent])), [["https://example.com/guide", "https://example.com/guide"], ["https://example.com/a?b=1", "https://example.com/a?b=1"]]);
    equal(await listing.locator("pre").textContent(), code);
    // a page of the PC opens in the box beside the chat, and what is drawn keeps its columns
    const drawn = page.locator("figure", { hasText: "화면" });
    match((await drawn.locator("a").getAttribute("href"))!, /^\/next\/pane\/pay\//);
    equal(await drawn.locator(".wide").count(), 4);
  } },

  "from one place that was found one goes to the next, to the words themselves wherever they are folded, until the search is closed": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "idle" });
    const lines = (n: number, last: string): string => [...Array.from({ length: n }, (_, i) => `Look ${i} at it.`), last].join("\n\n");
    pc.another("pay", talk(...Array.from({ length: 160 }, (_, i) => i === 4 ? { type: "text" as const, text: lines(60, "A retry was **the** cause, says `src/pay.ts`.") } : i === 40 ? { type: "user" as const, text: lines(30, "Is THE CAUSE known?") }
      : i === 20 ? { type: "text" as const, text: `${lines(3, "")}\`\`\`sh\n${Array.from({ length: 50 }, (_, n) => n === 45 ? "echo the cause" : `echo ${n}`).join("\n")}\n\`\`\`` } : i === 90 ? { type: "note" as const, of: "session" as const, title: "docs", text: lines(9, "I wrote down the\ncause of it.") } : { type: "text" as const, text: i === 158 ? "That was the cause." : `Line ${i}.` })));
    await open();
    await see(page.getByText("Line 159."));
    await page.keyboard.press("ControlOrMeta+Shift+KeyF");
    const field = page.getByRole("combobox", { name: "Search conversation" }), bar = page.getByRole("search", { name: "Search conversation" }), older = bar.getByRole("button", { name: "Previous match" }), newer = bar.getByRole("button", { name: "Next match" });
    const stands = async (n: number, words: string): Promise<void> => { await see(bar.getByText(`${n}/5`, { exact: true })); await until(async () => JSON.stringify(await marked(page)) === JSON.stringify([[words, true]])); };
    await field.fill("the cause");
    await see(page.getByRole("option").nth(4));
    await field.press("Enter");
    await gone(field);
    await see(bar.getByText("1/5", { exact: true }));
    deepEqual((await marked(page)).map(([words]) => words), ["the cause"]);
    // and on with the same key, which goes further up
    await until(() => bar.evaluate((bar) => bar.contains(document.activeElement)));
    await page.keyboard.press("Enter");
    await stands(2, "the cause");
    await older.tap();
    await stands(3, "THE CAUSE");
    await page.keyboard.press("ArrowUp");
    await stands(4, "the cause");
    await page.keyboard.press("ArrowUp");
    await stands(5, "the cause");
    ok(!await inView(page.getByText("Look 0 at it.").first()));
    // the newest comes after the oldest
    await older.tap();
    await see(bar.getByText("1/5", { exact: true }));
    await newer.tap();
    await stands(5, "the cause");
    await newer.tap();
    await stands(4, "the cause");
    await page.keyboard.press("Shift+Enter");
    await stands(3, "THE CAUSE");
    // all of them are there again, with the one that the chat stands at, and whoever only looked goes on from that
    await bar.getByRole("button", { name: "All matches" }).tap();
    await see(field);
    deepEqual([await field.inputValue(), await page.getByRole("option").count(), await page.getByRole("option", { selected: true }).textContent().then((text) => text!.includes("THE CAUSE"))], ["the cause", 5, true]);
    await field.press("ArrowDown");
    await field.press("Escape");
    await gone(field);
    await stands(3, "THE CAUSE");
    const before = await rest(page.getByText("Is THE CAUSE known?"));
    await bar.getByRole("button", { name: "Close" }).tap();
    await gone(bar);
    deepEqual(await marked(page), []);
    ok(Math.abs(await rest(page.getByText("Is THE CAUSE known?")) - before) < 2);
    await until(() => page.getByRole("log").evaluate((log) => log === document.activeElement));
  } },

  "what was found is seen wherever it stands: in a note's first line, a path that stands there short, long code of one's own, a wide drawing, and over two lines": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "idle" });
    const long = Array.from({ length: 40 }, (_, i) => `Look ${i} at it.`).join("\n\n"), wide = "─".repeat(200), told: Record<number, Parameters<typeof talk>[0]> = {
      6: { type: "note", of: "session", title: "docs", text: `┌${wide}┐\n│${" ".repeat(185)}retries${" ".repeat(8)}│\n└${wide}┘` },
      26: { type: "user", text: `${long}\n\n\`\`\`sh\n${Array.from({ length: 50 }, (_, i) => i === 45 ? "echo retries" : `echo ${i}`).join("\n")}\n\`\`\`` },
      46: { type: "text", text: `${long}\n\nIt is in \`src/retries/pay.ts\` now.` },
      66: { type: "note", of: "session", title: "docs", text: `The retries are the cause.\n\n${long}` },
      // and there the name of who speaks stands over it
      85: { type: "user", text: "And then?" }, 86: { type: "text", text: `${long}\n\nIt is tried once\nmore, says Claude.` },
    };
    pc.another("pay", talk(...Array.from({ length: 100 }, (_, i) => told[i] ?? { type: "text" as const, text: `Line ${i}.` })));
    await open();
    await see(page.getByText("Line 99."));
    const field = page.getByRole("combobox", { name: "Search conversation" }), bar = page.getByRole("search", { name: "Search conversation" });
    for (const [words, seen] of [["retries", ["retries", "retries/pay.ts", "retries", "retries"]], ["once more", ["oncemore"]], ["claude", ["Claude"]]] as const) {
      await page.keyboard.press("ControlOrMeta+Shift+KeyF");
      await field.fill(words);
      await see(page.getByRole("option").nth(seen.length - 1));
      await field.press("Enter");
      await gone(field);
      for (const [i, said] of seen.entries()) {
        if (i > 0) await page.keyboard.press("ArrowUp");
        await see(bar.getByText(`${i + 1}/${seen.length}`, { exact: true }));
        let last: unknown;
        await until(async () => JSON.stringify(last = await marked(page)) === JSON.stringify([[said, true]])).catch(() => { throw new Error(`${words}, ${i + 1}: ${JSON.stringify(last)}`); });
      }
    }
  } },

  "the bar of a search leaves the chat its keys, is left for the list of all, and stands in the way of no command": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "idle" });
    pc.opens.add("/config");
    pc.page = 40;
    pc.another("pay", talk(...Array.from({ length: 300 }, (_, i) => ({ type: "text" as const, text: `Line ${i}. ${i === 40 || i === 280 ? "It was the cause. " : ""}${"More words of it. ".repeat(1 + i % 5)}` }))));
    const { promise: gate, resolve: come } = Promise.withResolvers<void>(), fetch = pc.fetch.bind(pc);
    pc.fetch = async (request, path, query, behind) => { if (path.endsWith("/chat") && query.has("before")) await gate; return fetch(request, path, query, behind); };
    await open();
    await see(page.getByText("Line 299."));
    await page.keyboard.press("ControlOrMeta+Shift+KeyF");
    const field = page.getByRole("combobox", { name: "Search conversation" }), bar = page.getByRole("search", { name: "Search conversation" }), log = page.getByRole("log");
    await field.fill("the cause");
    await see(page.getByRole("option").nth(1));
    await field.press("Enter");
    await see(bar.getByText("1/2", { exact: true }));
    await until(() => bar.evaluate((bar) => bar.contains(document.activeElement)));
    // up and down by the page, to the end and to the beginning
    const found = page.getByText("Line 280."), before = await rest(found), high = await log.evaluate((log) => log.clientHeight);
    await page.keyboard.press("PageUp");
    ok(Math.abs(await rest(found) - before - high + 48) < 40, `${await rest(found) - before} of ${high}`);
    await page.keyboard.press("End");
    await until(async () => await leftBelow(log) < 2);
    await page.keyboard.press("Home");
    await until(() => inView(page.getByText("Line 260.")));
    // the other one is still to come: whoever asks for the list again meanwhile keeps it
    await page.keyboard.press("ArrowUp");
    await see(bar.getByText("2/2", { exact: true }));
    await bar.getByRole("button", { name: "All matches" }).tap();
    await see(field);
    come();
    await Bun.sleep(800);
    ok(await field.isVisible());
    await field.press("Escape");
    await gone(field);
    await see(bar);
    await write(page, "/config");
    await page.waitForURL("**/pane/pay/terminal");
  } },

  "a search goes on in the conversation that comes after, which says nothing of a match that was looked for in the one before": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "idle" });
    pc.page = 40;
    const lines = (cause: number) => talk(...Array.from({ length: 200 }, (_, i) => ({ type: "text" as const, text: `Line ${i}. ${i === cause ? "It was the cause." : ""}` })));
    pc.another("pay", lines(20));
    const { promise: gate, resolve: come } = Promise.withResolvers<void>(), fetch = pc.fetch.bind(pc);
    pc.fetch = async (request, path, query, behind) => { if (path.endsWith("/chat") && query.has("before")) await gate; return fetch(request, path, query, behind); };
    await open();
    await see(page.getByText("Line 199."));
    await page.keyboard.press("ControlOrMeta+Shift+KeyF");
    const field = page.getByRole("combobox", { name: "Search conversation" });
    await field.fill("the cause");
    await see(page.getByRole("option"));
    await field.press("Enter");
    await see(page.getByText("Loading earlier messages…"));
    pc.another("pay", lines(190));
    come();
    await see(page.getByRole("option", { name: "Line 190." }));
    await Bun.sleep(700);
    deepEqual([await page.getByText("This message is no longer in the conversation.").count(), await page.getByText("Searched the whole conversation.").count()], [0, 1]);
    await field.press("Enter");
    await see(page.getByRole("search", { name: "Search conversation" }).getByText("1/1", { exact: true }));
    ok(await inView(page.getByRole("log").getByText("Line 190.")));
  } },

  "words are found in the whole conversation, and the chat goes there, also with an Enter that comes before they are found": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.chats.set("pay", talk(...Array.from({ length: 200 }, (_, i) => ({ type: i === 180 ? "user" as const : "text" as const, text: `Line ${i}. ${i === 12 ? "A retry **was the cause** of it." : "More words of it."}` }))));
    await open();
    await see(page.getByText("Line 199."));
    await tap(page.getByRole("button", { name: "More", exact: true }));
    await tap(page.getByText("Search conversation"));
    const field = page.getByRole("combobox", { name: "Search conversation" });
    await field.fill("nobody said this");
    await see(page.getByText("No message or answer holds this."));
    await field.fill("the cause");
    await see(page.getByRole("option"));
    equal(await page.getByRole("option").count(), 1);
    await field.press("Enter");
    await gone(field);
    await until(() => inView(page.getByText("Line 12.")));
    await see(page.getByRole("button", { name: "To the newest" }));
    // the key that finds in the terminal
    await page.keyboard.press("ControlOrMeta+Shift+KeyF");
    await see(field);
    // whoever only looked goes on where they were
    await page.keyboard.press("Escape");
    await gone(field);
    await page.getByRole("combobox").focus();
    await page.keyboard.press("ControlOrMeta+Shift+KeyF");
    await see(field);
    await page.keyboard.press("Escape");
    await gone(field);
    await page.keyboard.type("on I go");
    equal(await page.getByRole("combobox").inputValue(), "on I go");
    for (const line of ["Line 100.", "Line 20."]) {
      await page.keyboard.press("ControlOrMeta+Shift+KeyF");
      await field.fill(line);
      await field.press("Enter");
      await gone(field);
      await until(() => inView(page.getByRole("log").getByText(line)));
    }
    // not for whoever types on
    await page.keyboard.press("ControlOrMeta+Shift+KeyF");
    await field.fill("Line 5");
    await field.press("Enter");
    await field.fill("Line 50.");
    await see(page.getByRole("option"));
    await Bun.sleep(300);
    ok(await field.isVisible() && await inView(page.getByRole("log").getByText("Line 20.")));
  } },

  "what was found far up is there at once, and what is left out in between comes from both sides": { async walk({ page, pc, open }) {
    const { line, all, holes, find, held, read } = await farUp(page, pc, open);
    await find();
    await see(page.getByRole("button", { name: /left out/ }).or(page.locator("[data-gap]").getByText("Loading…")));
    // the line was cut once, and not all of the nine pages on the way were read
    ok(read.pages >= 2 && read.pages <= 5, `${read.pages} pages`);
    equal(holes(await all()), 1);
    pc.say("pay", { type: "text", id: "news", at: Date.now(), text: "Said meanwhile" });
    await until(async () => await page.getByText("Said meanwhile").count() === 1);
    ok(await inView(line(312)));
    // down from what was found, and up from the end, more comes in without a jump
    for (const side of ["above", "below"]) {
      const release = held();
      // what was on its way
      for (let had = NaN; had !== (had = (await all()).length);) await Bun.sleep(500);
      const lines = await all(), hole = lines.findIndex((line, i) => i > 0 && line !== lines[i - 1]! + 1);
      ok(hole >= 0, "they met already");
      const at = line(side === "above" ? lines[hole - 1]! : lines[hole]!);
      // from the end, or from what was found
      await show(line(side === "above" ? 312 : 799));
      await Bun.sleep(100);
      await show(at);
      const before = await rest(at);
      equal((await all()).length, lines.length);
      release();
      await until(async () => (await all()).length > lines.length);
      const then = await rest(at);
      ok(Math.abs(then - before) <= 2, `from ${side} ${before}, and then ${then}`);
    }
  } },

  "what was found far up is one with the rest once all in between was read, and is left behind by who goes to the newest": { async walk({ page, pc, open }) {
    const { line, all, holes, find, held, read } = await farUp(page, pc, open);
    await find();
    // left while a page before that part is on its way: one that was asked for by then may come first
    const release = held(), { pages } = read;
    await until(async () => { await page.evaluate("document.querySelector('.row').scrollIntoView()"); return read.pages > pages; });
    await page.getByRole("button", { name: "To the newest" }).tap();
    await until(() => inView(line(799)));
    release();
    await Bun.sleep(500);
    deepEqual([holes(await all()), await line(312).count()], [0, 0]);
    await find();
    await until(() => page.evaluate<boolean>("(() => { const gap = document.querySelector('[data-gap]'); gap?.scrollIntoView({ block: 'center' }); return !gap; })()"));
    const lines = await all();
    deepEqual([holes(lines), lines.at(-1)], [0, 799]);
  } },

  "what was found far up keeps its place over a reload": { async walk({ page, pc, open }) {
    const { line, find } = await farUp(page, pc, open);
    await find();
    await until(() => page.evaluate(() => (sessionStorage.getItem("ovis:next-places") ?? "").includes("pay|")));
    await until(() => page.evaluate(() => new Promise<boolean>((done) => {
      indexedDB.open("ovis-next").onsuccess = ({ target }) => {
        const db = (target as IDBOpenDBRequest).result, got = db.transaction("kept").objectStore("kept").get("chat:|pay|left");
        got.onsuccess = () => { db.close(); done(Boolean(got.result?.view?.apart?.entries?.some((entry: { text?: string }) => entry.text?.includes("Line 312.")))); };
      };
    })));
    await page.reload();
    await see(line(312));
    await until(() => inView(line(312)));
    equal(await inView(line(312)), true);
  } },

  "while an agent makes its conversation shorter the chat says that and names no step, and says after it that it works": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.chats.set("pay", talk({ type: "user", text: "Fix it" }, { type: "tool", name: "Bash", summary: "bun test", ok: true }));
    pc.change("pay", { status: "working", since: Date.now() });
    await open();
    const log = page.getByRole("log"), works = log.getByText("Working…"), step = log.locator(".work").getByText("bun test").filter({ visible: true }), shorter = log.getByText("Compacting the conversation…");
    await see(works);
    await see(step);
    pc.compacts("pay", true);
    await see(shorter);
    deepEqual([await works.count(), await step.count()], [0, 0]);
    pc.compacts("pay", false);
    await see(works);
    await see(step);
    // and long after a turn, where no step stands yet and nobody knows since when: the record has the command only at the end, after what came of it
    const ago = Date.now() - 3_600_000;
    pc.say("pay", { type: "text", id: "e2", at: ago, text: "Done.", ends: true });
    pc.change("pay", { status: "idle", since: undefined });
    await gone(works);
    pc.change("pay", { status: "working", since: undefined });
    pc.compacts("pay", true);
    await see(shorter);
    deepEqual([await works.count(), await shorter.locator("..").textContent()], [0, "Compacting the conversation…"]);
    pc.say("pay", { type: "note", of: "summary", id: "e3", at: Date.now(), text: "The gist of it." }, { type: "user", id: "e4", at: Date.now() - 9_000, text: "/compact", files: [] }, { type: "note", of: "output", id: "e5", at: Date.now(), text: "Compacted (ctrl+o to see full summary)" });
    pc.compacts("pay", false);
    await see(log.getByText("Conversation compacted"));
    // who goes on after it has its name, before it says anything
    await see(works);
    equal(await works.evaluate((works) => works.closest("div")!.querySelectorAll("[data-who]").length), 1);
    pc.change("pay", { status: "idle", since: undefined });
    await gone(shorter);
    await gone(works);
    match((await log.locator(".row").allTextContents()).slice(-2).join(" | "), /^\/compact.* \| Conversation compacted/);
    equal(await log.getByText("ctrl+o").count(), 0);
  } },

  "an answer is seen while it is written, and the record's takes its place without a jump or a line twice": { async walk({ page, pc, pcs, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "working" });
    await open();
    await see(page.getByText("원인은 재시도였습니다."));
    const first = "먼저 **영수증**을 봅니다.", whole = `${first}\n\n1. \`receipts.ts\`에 영수증을 남깁니다.\n2. 같은 번호가 오면 그것으로 답합니다.`;
    pc.writes("pay", first);
    await see(page.locator(".says strong", { hasText: "영수증" }));
    // at every frame, how often its first line stands there
    await page.evaluate(`{ window.written = [...document.querySelectorAll(".says")].at(-1); window.frames = []; const look = () => { frames.push([...document.querySelectorAll(".says p")].filter((p) => p.textContent.startsWith("먼저 영수증")).length); requestAnimationFrame(look); }; look(); }`);
    for (const end of [40, 60, whole.length]) { pc.writes("pay", whole.slice(0, end)); await Bun.sleep(60); }
    await see(page.locator(".says li", { hasText: "그것으로 답합니다" }));
    // the record has it now, and the way there takes its time
    pc.delayMs = 400;
    pc.say("pay", { type: "text", id: "whole", at: Date.now(), text: `${whole}\n3. 끝.` });
    pc.writes("pay", "");
    await see(page.locator(".says li", { hasText: "끝." }));
    pc.delayMs = 0;
    pc.writes("pay", "그리고 테스트를 돌립니다.");
    await see(page.getByText("그리고 테스트를 돌립니다."));
    const frames = await page.evaluate("frames") as number[];
    ok(frames.length > 10 && frames.every((times) => times === 1), `the line was there ${[...new Set(frames)].join(" and ")} times`);
    equal(await page.evaluate(`document.contains(window.written) && window.written.textContent.includes("끝.")`), true);
    deepEqual(pc.seen, ["|pay"]);

    // a link leads to all of its address, which comes after it
    for (const address of ["https://example.com/des", "https://example.com/design"]) {
      pc.writes("pay", `See [the design][d].\n\n[d]: ${address}`);
      await until(async () => await page.getByRole("link", { name: "the design" }).getAttribute("href") === address);
    }

    // stopped: the agent took it back, and no record has it
    pc.writes("pay", "");
    await gone(page.getByText("See the design."));
    // and in another conversation nothing of this one is written
    pc.writes("pay", "Words of the old one");
    await see(page.getByText("Words of the old one"));
    pc.another("pay", [{ type: "text", id: "whole", at: Date.now(), text: "A new beginning" }]);
    await see(page.getByText("A new beginning"));
    await gone(page.getByText("Words of the old one"));
    // whose entries may have the same ids: each answer is still one of its own, and long code is there to its end
    const code = Array.from({ length: 40 }, (_, i) => `const n${i} = ${i};`).join("\n");
    pc.writes("pay", `Some code:\n\n\`\`\`ts\n${code}`);
    await see(page.getByText("const n39 = 39;"));
    await see(page.getByRole("img", { name: "ts", exact: true }).locator("svg"));
    pc.say("pay", { type: "text", id: "code", at: Date.now(), text: `Some code:\n\n\`\`\`ts\n${code}\n\`\`\`` });
    pc.writes("pay", "And more of it");
    await see(page.getByText("And more of it"));
    await see(page.getByText("const n39 = 39;"));
    pc.another("pay", [{ type: "text", id: "code", at: Date.now(), text: "The third one" }]);
    await gone(page.getByText("A new beginning"));
    equal(await page.locator(".says").count(), 1);

    // the list over it, another chat, and one of another PC
    await page.getByRole("link", { name: /^Back/ }).tap();
    await until(() => pc.seen.length === 0);
    await page.locator(".agents").getByRole("link", { name: /재시도 테스트/ }).tap();
    await until(() => pc.seen.join() === "|retry");
    await open("/next/pc/mini/pane/flag");
    await until(() => pc.seen.join() === "mini|flag");
    pcs.get("mini")!.writes("flag", "From the other PC");
    await see(page.getByText("From the other PC"));
  } },

  "somebody who reads further up stays there while an answer is written": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "working" });
    pc.chats.set("pay", talk(...Array.from({ length: 60 }, (_, i) => ({ type: "text" as const, text: `Line ${i}. ${"More words of it. ".repeat(i % 9)}` }))));
    await open();
    await see(page.getByText("Line 59."));
    const lines = Array.from({ length: 60 }, (_, i) => `Written ${i}. ${"And some more words. ".repeat(i % 5)}`), stays = async (what: Locator, change: () => Promise<void>): Promise<void> => {
      await show(what);
      const top = async (): Promise<number> => (await what.boundingBox())!.y, before = await rest(what);
      await change();
      await until(async () => Math.abs(await top() - before) <= 2);
    };
    // in the conversation over it
    await stays(page.getByText("Line 40."), async () => { for (let i = 1; i <= 30; i += 3) { pc.writes("pay", lines.slice(0, i).join("\n\n")); await Bun.sleep(40); } });
    await see(page.getByRole("button", { name: "New below" }));
    // and in the answer itself, also when the record's takes its place
    await stays(page.getByText("Written 4."), async () => {
      for (let i = 30; i <= 60; i += 5) { pc.writes("pay", lines.slice(0, i).join("\n\n")); await Bun.sleep(40); }
      pc.say("pay", { type: "text", id: "whole", at: Date.now(), text: lines.join("\n\n") });
      pc.writes("pay", "");
      await until(async () => await page.getByText("Written 59.").count() === 1);
    });
    await page.getByRole("button", { name: "New below" }).tap();
    await until(() => inView(page.getByText("Written 59.")));
  } },

  "a chat that is scrolled up goes as far as the wheel is turned and no further, whatever comes in above and below meanwhile": { on: "chromium", size: { width: 1100, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "working" });
    pc.chats.set("pay", talk(...Array.from({ length: 300 }, (_, i) => ({ type: i % 5 ? "text" as const : "user" as const, text: `Line ${i}. ${"More words of it. ".repeat(i * 7 % 60)}` }))));
    await open();
    await see(page.getByText("Line 299."));
    const goes = await watched(page);
    const rows = (): Promise<number> => page.locator(".row").count(), before = await rows();
    await page.mouse.move(550, 400);
    let turned = 0;
    for (; turned < 12_000; turned += 160) {
      await page.mouse.wheel(0, -160);
      if (turned % 800 === 0) pc.writes("pay", "Something is said. ".repeat(turned / 80));
      await Bun.sleep(10);
    }
    await Bun.sleep(300);
    const went = await goes(), all = went.reduce((sum, one) => sum + one, 0), came = await rows() - before;
    ok(came >= 50, `${came} rows came`);
    // the browser rounds each time something comes
    ok(Math.abs(all - turned) <= 100 && Math.min(...went) >= -2, `turned by ${turned} px, and it went ${all}: ${went.filter((one) => one).join()}`);
  } },

  "a chat goes up evenly for whoever marks words over its upper edge, though all rows above that get their own height at once": { on: "chromium", size: { width: 1100, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    // most are lower than they are taken for, so there is less to scroll of a sudden
    pc.chats.set("pay", talk(...Array.from({ length: 300 }, (_, i) => ({ type: i % 5 ? "text" as const : "user" as const, text: `Line ${i}. ${"More words of it. ".repeat(i * 7 % 6)}` }))));
    await open();
    const last = page.getByText("Line 299.");
    await see(last);
    await rest(last);
    const { x, y } = (await last.boundingBox())!, goes = await watched(page);
    await page.mouse.move(x + 60, y + 10);
    await page.mouse.down();
    for (const up of [y - 100, y - 300, 5]) { await page.mouse.move(x + 100, up); await Bun.sleep(50); }
    await Bun.sleep(600);
    await page.mouse.up();
    const went = await goes();
    ok(went.some((one) => one > 0) && Math.max(...went.map(Math.abs)) <= 400, went.filter((one) => one).join());
  } },

  "whoever is at the end of a chat stays there whatever becomes of its box and of what stands in it, and leaves it as slowly as they like": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.chats.set("pay", talk(...Array.from({ length: 60 }, (_, i) => ({ type: "text" as const, text: `Line ${i}. ${"More words of it. ".repeat(i % 9)}` }))));
    pc.onMessage = (pane, { text }) => { pc.change(pane, { status: "working", since: Date.now() }); pc.say(pane, { type: "user", id: "asked", at: Date.now(), text, files: [] }); };
    const fetch = pc.fetch.bind(pc);
    let isLost = false;
    pc.fetch = async (request, path, query, behind) => isLost && path.endsWith("/chat") ? new Response(null, { status: 502 }) : fetch(request, path, query, behind);
    await open();
    await see(page.getByText("Line 59."));
    const log = page.getByRole("log");
    /** What it led to is drawn, and whatever comes of that. */
    const isAtEnd = async (why: string): Promise<void> => { await Bun.sleep(300); equal(await leftBelow(log), 0, why); };
    await page.locator("input[type=file]").setInputFiles({ name: "shot.png", mimeType: "image/png", buffer: Buffer.from("12345") });
    await see(page.getByText("shot.png"));
    await isAtEnd("a file is chosen");
    await page.getByRole("button", { name: "Remove shot.png" }).tap();
    await isAtEnd("and taken out again");
    // the box for a message is lower again as it is sent, and the chat higher
    await box(page).fill(Array.from({ length: 8 }, (_, i) => `Wish ${i}`).join("\n"));
    await isAtEnd("a message of several lines is written");
    await page.getByRole("button", { name: "Send", exact: true }).tap();
    await see(log.getByText("Wish 7"));
    await isAtEnd("it is sent");
    pc.writes("pay", Array.from({ length: 30 }, (_, i) => `Answer ${i}.`).join("\n\n"));
    await until(async () => await log.getByText("Answer 29.").count() === 1);
    await isAtEnd("it is answered");
    // an edit takes out the words that it replaces before the new ones are there
    for (const words of ["One\nTwo\nThree", "Four\nFive\nSix"]) { await box(page).fill(words); await isAtEnd(`three lines are written: ${words}`); }
    // the last of those that wait says how many they are, a moment after the one before it no longer does. Other parts of the page read where everything stands meanwhile
    await page.evaluate("new MutationObserver(() => document.body.offsetHeight).observe(document.body, { subtree: true, childList: true, characterData: true })");
    pc.onMessage = () => {};
    for (const [words, told] of [["And this", "Waits its turn"], ["And that", "2 messages wait their turn"], ["And more", "3 messages wait their turn"]] as const) {
      await write(page, words);
      await see(log.getByText(told));
      await isAtEnd(`${told}: ${words}`);
    }
    const { width, height } = page.viewportSize()!;
    for (const size of [{ width: height, height: width }, { width, height }]) {
      await page.setViewportSize(size);
      await isAtEnd(`the phone is turned to ${size.width}x${size.height}`);
    }
    // what is told above all rows
    const failed = page.getByText("The conversation could not be read.");
    isLost = true;
    pc.say("pay", { type: "note", id: "note", at: Date.now(), text: "Something else" });
    await failed.waitFor({ state: "attached" });
    await isAtEnd("it could not be read");
    isLost = false;
    pc.say("pay", { type: "note", id: "another", at: Date.now(), text: "Something more" });
    await until(async () => await failed.count() === 0 && await log.getByText("Something more").count() === 1);
    await isAtEnd("it is read again");
    // by a pixel for each frame or two, after a key that changes nothing
    await box(page).press("Backspace");
    for (let i = 0; i < 40; i++) { await log.evaluate((box) => { box.scrollTop -= 1; }); await Bun.sleep(20); }
    const left = await leftBelow(log);
    ok(left >= 30, `${left} px left below`);
    await page.locator("input[type=file]").setInputFiles({ name: "shot.png", mimeType: "image/png", buffer: Buffer.from("12345") });
    await see(page.getByText("shot.png"));
    await Bun.sleep(300);
    ok(Math.abs(await leftBelow(log) - left) <= 2, "nor does a file take them along");
    const line = log.getByText("Answer 25."), at = await rest(line);
    pc.writes("pay", Array.from({ length: 60 }, (_, i) => `Answer ${i}.`).join("\n\n"));
    await until(async () => await log.getByText("Answer 59.").count() === 1);
    ok(Math.abs(await rest(line) - at) <= 2, "whoever went up that slowly is not taken along");
    isLost = true;
    pc.say("pay", { type: "note", id: "last", at: Date.now(), text: "The last" });
    await failed.waitFor({ state: "attached" });
    ok(Math.abs(await rest(line) - at) <= 2, "nor by what is told above all rows");
  } },

  "a short chat that was left at its very beginning is followed again once all of it is seen": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.chats.set("pay", talk(...Array.from({ length: 12 }, (_, i) => ({ type: "text" as const, text: `Line ${i}.` }))));
    const { width, height } = page.viewportSize()!, log = page.getByRole("log");
    // as with the keyboard
    await page.setViewportSize({ width, height: height / 2 });
    await open();
    await see(page.getByText("Line 11."));
    await log.evaluate((box) => { box.scrollTop -= box.scrollHeight; });
    await see(page.getByRole("button", { name: "To the newest" }));
    await page.reload();
    await see(page.getByText("Line 0."));
    ok(await leftBelow(log) > 100, "it is found where it was left");
    await page.setViewportSize({ width, height });
    await gone(page.getByRole("button", { name: "To the newest" }));
    pc.writes("pay", Array.from({ length: 60 }, (_, i) => `Answer ${i}.`).join("\n\n"));
    await until(async () => await log.getByText("Answer 59.").count() === 1);
    await Bun.sleep(300);
    equal(await leftBelow(log), 0);
  } },

  "the block read in the middle of a long answer stays at the upper edge when the phone turns, the window narrows, or a file box opens beside it": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const long = Array.from({ length: 60 }, (_, i) => `Line ${i + 1}. This is a moderately long sentence with enough words so that it wraps across multiple lines when the chat box gets narrower or wider.`).join("\n\n");
    pc.chats.set("pay", talk({ type: "user", text: "Explain everything" }, { type: "text", text: long, ends: true }));
    await open();
    const log = page.getByRole("log"), target = log.locator(".says p", { hasText: /^Line 30\./ });
    await see(log.getByText(/^Line 60\./));
    const offsetOf = (): Promise<number> => target.evaluate((el) => Math.round(el.getBoundingClientRect().top - el.closest(".scroller")!.getBoundingClientRect().top));
    const widthOf = (): Promise<number> => log.evaluate((box) => box.clientWidth);
    const settled = (): Promise<void> => page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    const toTarget = async (): Promise<void> => {
      await target.evaluate((el) => { const box = el.closest(".scroller")!; box.scrollTop += el.getBoundingClientRect().top - box.getBoundingClientRect().top; });
      await see(page.getByRole("button", { name: /To the newest|New below/ }));
    };
    const stays = async (label: string): Promise<void> => {
      await until(async () => Math.abs(await offsetOf()) <= 6).catch(async () => { throw new Error(`${label}: Line 30 stood at ${await offsetOf()} px`); });
    };
    // turned phone: 390x844 -> 844x390 -> 390x844
    await toTarget();
    await stays("phone start");
    const wPhone = await widthOf();
    await page.setViewportSize({ width: 844, height: 390 });
    await until(async () => await widthOf() > wPhone);
    await settled();
    const wLand = await widthOf();
    await stays("phone turned landscape");
    await page.setViewportSize({ width: 390, height: 844 });
    await until(async () => await widthOf() === wPhone);
    await settled();
    await stays("phone turned back");
    // while an answer grows below, nothing jumps
    const beforeGrow = await offsetOf();
    pc.writes("pay", Array.from({ length: 25 }, (_, i) => `Streaming ${i}.`).join("\n\n"));
    await until(async () => await log.getByText("Streaming 24.").count() === 1);
    ok(Math.abs(await offsetOf() - beforeGrow) <= 2, `jumped while growing: ${await offsetOf()} vs ${beforeGrow}`);
    // at the end of the chat it stays at the end across wider and narrower sizes
    await page.getByRole("button", { name: /To the newest|New below/ }).tap();
    await until(async () => await leftBelow(log) <= 1);
    await page.setViewportSize({ width: 844, height: 390 });
    await until(async () => await widthOf() === wLand);
    await settled();
    await until(async () => await leftBelow(log) <= 1);
    await page.setViewportSize({ width: 390, height: 844 });
    await until(async () => await widthOf() === wPhone);
    await settled();
    await until(async () => await leftBelow(log) <= 1);
    await page.setViewportSize({ width: 1280, height: 800 });
    await until(async () => await widthOf() > wLand);
    await settled();
    await until(async () => await leftBelow(log) <= 1);
    // PC window narrowed (1280 -> 780 -> 1280) and file box opened beside the chat
    const wPc = await widthOf();
    await toTarget();
    await stays("pc start");
    await page.setViewportSize({ width: 780, height: 800 });
    await until(async () => await widthOf() < wPc);
    await settled();
    await stays("pc narrowed");
    await page.setViewportSize({ width: 1280, height: 800 });
    await until(async () => await widthOf() === wPc);
    await settled();
    await stays("pc widened back");
    await page.locator("main > header").getByRole("link", { name: "Files", exact: true }).click();
    await see(page.locator("[data-box]"));
    await until(async () => await widthOf() < wPc);
    await settled();
    await stays("file box opened beside chat");
  } },

  "a phone turned over the words of a point that has points of its own keeps these at the upper edge, whichever of its sizes comes first": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const words = "and more words that need several lines on a phone held upright, and fewer on one that lies on its side ".repeat(5).trim();
    pc.chats.set("pay", talk({ type: "user", text: "Explain everything" }, { type: "text", text: Array.from({ length: 30 }, (_, i) => `- Point ${i + 1}, ${words}\n  - Part ${i + 1}, ${words}`).join("\n"), ends: true }));
    await open();
    const log = page.getByRole("log"), point = log.locator("li", { hasText: /^\s*Point 15,/ });
    await see(log.getByText(/^\s*Part 30,/));
    const offsetOf = (): Promise<number> => point.evaluate((el) => Math.round(el.getBoundingClientRect().top - el.closest(".scroller")!.getBoundingClientRect().top)), widthOf = (): Promise<number> => log.evaluate((box) => box.clientWidth);
    await point.evaluate((el) => { const box = el.closest(".scroller")!; box.scrollTop += el.getBoundingClientRect().top - box.getBoundingClientRect().top; });
    await see(page.getByRole("button", { name: /To the newest|New below/ }));
    await until(async () => Math.abs(await offsetOf()) <= 2);
    const upright = await widthOf();
    for (const [width, height] of [[844, 390], [390, 844]] as const) {
      await page.setViewportSize({ width, height });
      await until(async () => (await widthOf() === upright) === (width === 390));
      await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
      await until(async () => Math.abs(await offsetOf()) <= 6).catch(async () => { throw new Error(`Point 15 stood at ${await offsetOf()} px, ${width} px wide`); });
    }
    /** The page gets these sizes some pictures after each other, as a busy browser tells of them. `beside`: so much narrower is the chat alone. */
    const gets = (...sizes: { width?: number; height?: number; beside?: number }[]): Promise<void> => page.evaluate(async (sizes) => {
      for (const { width, height, beside } of sizes) {
        const { style } = document.getElementById("root")!;
        if (width) style.width = `${width}px`;
        if (height) style.height = `${height}px`;
        if (beside !== undefined) document.querySelector<HTMLElement>(".chat")!.style.marginRight = `${beside}px`;
        for (let i = 0; i < 3; i += 1) await new Promise(requestAnimationFrame);
      }
    }, sizes);
    const stays = (after: string): Promise<void> => until(async () => Math.abs(await offsetOf()) <= 6).catch(async () => { throw new Error(`Point 15 stood at ${await offsetOf()} px after ${after}`); });
    for (const [width, height] of [[600, 390], [390, 844]] as const) { await gets({ height }, { width }); await stays(`a height of ${height} and then a width of ${width}`); }
    for (const [width, height] of [[600, 390], [390, 844]] as const) { await gets({ width }, { height }); await stays(`a width of ${width} and then a height of ${height}`); }
    // a keyboard that comes right before a turn or after it is no part of it
    await gets({ height: 544 }, { width: 600 }, { height: 300 });
    await stays("a keyboard and then a turn");
    await gets({ width: 390 }, { height: 844 }, { height: 544 });
    await Bun.sleep(1_200);
    await gets({ height: 844 });
    await stays("a turn and then a keyboard");
    // what opens beside the chat is no turn, so that a keyboard after it is a keyboard
    await gets({ beside: 100 }, { height: 544 });
    await Bun.sleep(1_200);
    await gets({ height: 844 });
    await stays("a box beside the chat and then a keyboard");
    await gets({ beside: 0 });
    await stays("a box beside the chat that closed");
    // nor is one that has just gone
    await gets({ width: 600, height: 390 });
    await stays("a keyboard that went and then a turn");
    // and whoever goes elsewhere meanwhile is not led back
    const own = log.getByText("Explain everything");
    await gets({ height: 300 });
    await page.keyboard.press("ControlOrMeta+Shift+KeyM");
    await until(() => inView(own));
    await gets({ width: 390 });
    ok(await inView(own), "led back to Point 15");
  } },

  "a phone turned there and back shows the line that was read, with a keyboard that came before and goes after it, and close to the end of the chat": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const words = "and more words that need several lines on a phone held upright, and fewer on one that lies on its side ".repeat(5).trim();
    pc.chats.set("pay", talk({ type: "user", text: "Explain everything" }, { type: "text", text: Array.from({ length: 30 }, (_, i) => `- Point ${i + 1}, ${words}`).join("\n"), ends: true }));
    await open();
    const log = page.getByRole("log"), scroller = page.locator(".chat .scroller");
    await see(log.getByText(/^\s*Point 30,/));
    /** The page gets these sizes some pictures after each other, as a busy browser tells of them. */
    const gets = (...sizes: { width?: number; height?: number }[]): Promise<void> => page.evaluate(async (sizes) => {
      for (const { width, height } of sizes) {
        const { style } = document.getElementById("root")!;
        if (width) style.width = `${width}px`;
        if (height) style.height = `${height}px`;
        for (let i = 0; i < 3; i += 1) await new Promise(requestAnimationFrame);
      }
    }, sizes);
    const pause = (): Promise<void> => Bun.sleep(1_100);
    for (const name of ["Point 15,", "Point 28,"]) {
      const point = log.locator("li", { hasText: new RegExp(`^\\s*${name}`) }), offsetOf = (): Promise<number> => point.evaluate((el) => Math.round(el.getBoundingClientRect().top - el.closest(".scroller")!.getBoundingClientRect().top));
      await point.evaluate((el) => { const box = el.closest(".scroller")!; box.scrollTop += el.getBoundingClientRect().top - box.getBoundingClientRect().top; });
      await until(async () => Math.abs(await offsetOf()) <= 2);
      // the browser tells of a scroll in the next picture
      await gets({});
      const stays = (after: string): Promise<void> => until(async () => Math.abs(await offsetOf()) <= 2).catch(async () => { throw new Error(`${name} stood at ${await offsetOf()} px after ${after}`); });
      await gets({ height: 544 });
      await pause();
      await gets({ width: 700, height: 190 });
      await pause();
      await gets({ width: 390, height: 544 });
      await pause();
      await gets({ height: 844 });
      await stays("a turn there and back under a keyboard");
      if (name === "Point 28,") {
        await gets({ width: 700 }, { height: 390 });
        await pause();
        await gets({ width: 390 }, { height: 844 });
        await stays("a turn there and back, the width first");
        // a wide page holds all that is left. Whoever follows there what is written goes on with it
        await gets({ width: 700 });
        await pause();
        pc.change("pay", { status: "working" });
        pc.writes("pay", Array.from({ length: 12 }, (_, i) => `New ${i + 1}, ${words}`).join("\n\n"));
        await see(log.getByText(/^New 12,/));
        await gets({ width: 390 });
        await pause();
        const rest = await scroller.evaluate((box) => Math.round(Math.min(Math.abs(box.scrollTop), Math.abs(box.scrollHeight - box.clientHeight - box.scrollTop))));
        ok(rest < 4, `${rest} px above the end that was followed`);
        return;
      }
      await gets({ height: 544 }, { height: 390 }, { width: 700 }, { height: 190 });
      await pause();
      await gets({ height: 390 }, { height: 844 }, { width: 390 }, { height: 544 });
      await pause();
      await gets({ height: 844 });
      await stays("a keyboard that goes and comes again with each turn");
      // Safari tells of these at each turn with a keyboard that stays, and has no room for the chat in between
      await gets({ height: 384 });
      await pause();
      const under = await offsetOf();
      for (const time of ["first", "second", "third"]) {
        await gets({ width: 874, height: 292 }, { height: 526 });
        await pause();
        await gets({ width: 390, height: 60 }, { height: 384 });
        await pause();
        ok(Math.abs(await offsetOf() - under) <= 2, `${name} stood at ${await offsetOf()} px and not at ${under} after the ${time} turn under a keyboard`);
      }
      await gets({ height: 844 });
      await stays("three turns under a keyboard");
      // whoever goes on meanwhile is not led back
      await gets({ width: 700, height: 390 });
      await scroller.evaluate((box) => { box.scrollTop -= 200; });
      await pause();
      const on = await offsetOf();
      await gets({ width: 390, height: 844 });
      ok(on > 100 && await offsetOf() > 60, `led back to ${await offsetOf()} px from ${on}`);
    }
  } },

  "a chat that still rolls after a finger stands as the keyboard comes, and can be scrolled right after it; a finger that puts the keyboard away goes on": { async walk({ page, pc, open }) {
    // no other lays a chat from its end. No browser here rolls after a finger, so this sees only that the box is stopped: that an iPhone stands then was seen in its simulator
    if (page.context().browser()!.browserType().name() !== "webkit") return;
    pc.gone("question:q1");
    pc.chats.set("pay", talk({ type: "user", text: "Explain everything" }, ...Array.from({ length: 60 }, (_, i) => ({ type: "text" as const, text: `Point ${i + 1}. ${"More words of it. ".repeat(12)}` }))));
    await open();
    const log = page.getByRole("log"), box = page.locator(".chat .scroller"), line = log.getByText(/^Point 40\./);
    await see(log.getByText(/^Point 60\./));
    await line.evaluate((el) => { const box = el.closest(".scroller")!; box.scrollTop += el.getBoundingClientRect().top - box.getBoundingClientRect().top - 40; });
    await Bun.sleep(1_200);
    const above = (): Promise<number> => line.evaluate((el) => Math.round(el.closest(".scroller")!.getBoundingClientRect().bottom - el.getBoundingClientRect().bottom)), before = await above();
    /** What the box may do in each change of that as the page becomes so high. */
    const gets = (height: number): Promise<string[]> => box.evaluate(async (box, height) => {
      const seen: string[] = [], watch = new MutationObserver(() => seen.push(getComputedStyle(box).overflowY));
      watch.observe(box, { attributes: true, attributeFilter: ["style"] });
      document.getElementById("root")!.style.height = `${height}px`;
      for (let i = 0; i < 8; i += 1) await new Promise(requestAnimationFrame);
      watch.disconnect();
      return seen;
    }, height);
    deepEqual(await gets(514), ["hidden", "auto"]);
    ok(Math.abs(await above() - before) <= 2, `${await above()} px over the lower edge and not ${before}`);
    await box.evaluate((box) => { box.scrollTop -= 200; });
    await until(async () => Math.abs(await above() - before + 200) <= 2);
    deepEqual(await gets(844), []);
    // a line more in the message box is no keyboard
    deepEqual(await gets(820), []);
  } },

  "whoever goes to the end or to their last message while the chat still rolls after a finger gets there": { async walk({ page, pc, open }) {
    // no browser here rolls after a finger, as above: that an iPhone stands where it was led was seen in its simulator
    if (page.context().browser()!.browserType().name() !== "webkit") return;
    pc.gone("question:q1");
    pc.chats.set("pay", talk({ type: "user", text: "Explain everything" }, ...Array.from({ length: 40 }, (_, i) => ({ type: "text" as const, text: `Point ${i + 1}. ${"More words of it. ".repeat(12)}` }))));
    await open();
    const log = page.getByRole("log"), box = page.locator(".chat .scroller");
    await see(log.getByText(/^Point 40\./));
    await box.evaluate((box) => { const seen = (globalThis as unknown as { seen: string[] }).seen = []; new MutationObserver(() => (seen as string[]).push(getComputedStyle(box).overflowY)).observe(box, { attributes: true, attributeFilter: ["style"] }); box.scrollTop -= 1_500; });
    for (const [name, there] of [["To my last message", "Explain everything"], ["To the newest", "Point 40."]] as const) {
      await page.getByRole("button", { name, exact: true }).tap();
      await see(log.getByText(there));
      // the box is stopped, and rolls again for the next finger
      await until(async () => await page.evaluate("globalThis.seen.join()") === "hidden,auto");
      await page.evaluate("void globalThis.seen.splice(0)");
      ok(await inView(log.getByText(there)), `${there} is not in the chat's box`);
    }
  } },

  "of two thoughts with the same words only the one that was opened is open for whoever comes back": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.put({ ...pc.entities.get("pc") as Pc, settings: { showThinking: true } });
    pc.chats.set("export", talk({ type: "text", text: "All of export." }));
    pc.chats.set("pay", talk({ type: "user", text: "Test it" }, { type: "thinking", text: "Let me see" }, { type: "tool", name: "Bash", summary: "bun test", ok: true }, { type: "thinking", text: "Let me see" }));
    await open();
    const thoughts = page.getByRole("log").locator("details"), tab = (pane: string): Locator => page.locator(`.pane nav a[href$="/pane/${pane}"]`), opened = (): Promise<boolean[]> => thoughts.evaluateAll((all) => all.map((one) => (one as HTMLDetailsElement).open));
    await page.getByRole("log").locator(".work [aria-expanded=false]").first().tap();
    await until(async () => await thoughts.count() === 2);
    await thoughts.last().locator("summary").tap();
    await until(async () => (await opened())[1] === true);
    await tab("export").tap();
    await see(page.getByText("All of export."));
    await tab("pay").tap();
    await until(async () => await thoughts.count() === 2);
    deepEqual(await opened(), [false, true]);
  } },

  "whoever scrolls on where a step that they had open could not be read stays where they went": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const lines = (what: string, many: number, between = "\n"): string => Array.from({ length: many }, (_, i) => `${what} ${i + 1}`).join(between);
    pc.chats.set("pay", talk({ type: "user", text: `Ask at length\n${lines("row", 40)}` }, { type: "tool", name: "Bash", summary: "bun test", ok: true }, { type: "text", text: "It runs.", ends: true }, { type: "user", text: "And now?" }, { type: "text", text: lines("Point", 30, "\n\n"), ends: true }));
    pc.details.set("e1", { given: { command: "bun test" }, answer: lines("test", 60) });
    await open();
    const log = page.getByRole("log"), box = page.locator(".chat .scroller"), top = (): Promise<number> => box.evaluate((box) => Math.round(box.scrollTop));
    await see(log.getByText("Point 30"));
    await log.getByRole("button", { name: "bun test" }).tap();
    await log.getByRole("button", { name: "Show all 60 lines" }).tap();
    await log.locator("pre", { hasText: "test 60" }).evaluate((el) => { const box = el.closest(".scroller")!; box.scrollTop += el.getBoundingClientRect().top - box.getBoundingClientRect().top + 400; });
    await until(async () => (await page.evaluate(() => sessionStorage.getItem("ovis:next-places")) ?? "[]") !== "[]");
    const fetch = pc.fetch.bind(pc);
    let asked = false;
    pc.fetch = async (request, path, query, behind) => {
      if (!path.endsWith("/chat/e1")) return fetch(request, path, query, behind);
      await Bun.sleep(500);
      asked = true;
      return Response.json({ error: { code: "failed", message: "It cannot be read" } }, { status: 500 });
    };
    await page.reload();
    await until(() => asked);
    await see(log.getByText("The conversation could not be read."));
    await Bun.sleep(200);
    const before = await top();
    await box.evaluate((box) => { box.scrollTop += 150; });
    await Bun.sleep(400);
    equal(await top() - before, 150);
  } },

  "a phone turned while the code block being read still grows keeps its lines at the upper edge": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "working" });
    pc.chats.set("pay", talk({ type: "user", text: "Write a long script" }));
    await open();
    const log = page.getByRole("log");
    const lines = (n: number): string => `\`\`\`js\n${Array.from({ length: n }, (_, i) => `const line_${String(i + 1).padStart(3, "0")} = ${i + 1};`).join("\n")}\n\`\`\``;
    pc.writes("pay", lines(100));
    const pre = log.locator("pre").first();
    await see(pre);
    // scroll to the middle of the 100-line code block (line 50 near the upper edge)
    await pre.evaluate((el) => { const box = el.closest(".scroller")!, { top, height } = el.getBoundingClientRect(); box.scrollTop += top - box.getBoundingClientRect().top + height * 0.5; });
    await see(page.getByRole("button", { name: /To the newest|New below/ }));
    const preTop = (): Promise<number> => pre.evaluate((el) => Math.round(el.getBoundingClientRect().top - el.closest(".scroller")!.getBoundingClientRect().top));
    const before = await preTop();
    // grow the SAME code block from 100 lines to 400 lines without scrolling
    pc.writes("pay", lines(400));
    await until(async () => await pre.evaluate((el) => el.textContent?.includes("line_400") ?? false));
    await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    const afterGrow = await preTop();
    ok(Math.abs(afterGrow - before) <= 4, `shifted while growing: ${afterGrow} vs ${before}`);
    // turn the phone: line 50 must stay at the upper edge instead of jumping to line 200
    const wPhone = await log.evaluate((box) => box.clientWidth);
    await page.setViewportSize({ width: 844, height: 390 });
    await until(async () => await log.evaluate((box) => box.clientWidth) > wPhone);
    await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    const afterTurn = await preTop();
    ok(Math.abs(afterTurn - afterGrow) <= 24, `jumped after turning while code block grew: ${afterTurn} vs ${afterGrow}`);
    // nor does it go while a window is drawn narrower step by step and the block goes on
    for (let step = 1; step <= 4; step += 1) {
      pc.writes("pay", lines(400 + 40 * step));
      await page.setViewportSize({ width: 844 - 10 * step, height: 390 });
      await until(async () => await pre.evaluate((el, last) => el.textContent?.includes(last) ?? false, `line_${400 + 40 * step}`));
    }
    await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    const afterSteps = await preTop();
    ok(Math.abs(afterSteps - afterTurn) <= 24, `jumped while the window got narrower and the code block grew: ${afterSteps} vs ${afterTurn}`);
  } },

  "reopening a chat left mid-answer and turning the phone within 5 seconds keeps its place": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const fetch = pc.fetch.bind(pc);
    const older = Promise.withResolvers<void>();
    pc.chats.set("pay", talk(...Array.from({ length: 160 }, (_, i) => ({ type: "text" as const, text: `Line ${i}. ${"More words of it. ".repeat(40)}` }))));
    await page.addInitScript(() => { sessionStorage.setItem("ovis:next-places", '[["|pay|c0",{"row":"e110","below":380}]]'); });
    pc.fetch = async (request, path, query, behind) => { if (path.endsWith("/chat") && query.has("before")) await older.promise; return fetch(request, path, query, behind); };
    await open();
    const log = page.getByRole("log"), line = page.getByText("Line 110.").first();
    await see(line);
    const below = async (): Promise<number> => Math.round(await rest(line) - (await log.boundingBox())!.y);
    ok(await below() < 100, `expected short start near top, got ${await below()}`);
    // turn the phone within 5 seconds while older rows are still on their way
    const wPhone = await log.evaluate((box) => box.clientWidth);
    await page.setViewportSize({ width: 844, height: 390 });
    await until(async () => await log.evaluate((box) => box.clientWidth) > wPhone);
    await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    const afterTurn = await below();
    // once older rows arrive, left.current must not yank the row back to its pre-turn below (380 px)
    older.resolve();
    await page.getByText("Line 100.").first().waitFor({ state: "attached" });
    await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    const afterOlder = await below();
    ok(Math.abs(afterOlder - afterTurn) <= 24, `yanked after older rows arrived: ${afterOlder} vs ${afterTurn}`);
  } },

  "what is read stays where it is as the work before it goes on further up than the page that was here": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.page = 60;
    const entries = talk(...Array.from({ length: 60 }, (_, i) => ({ type: "text" as const, text: `Before ${i}.` })), ...Array.from({ length: 40 }, (_, i) => ({ type: "tool" as const, name: "Bash", summary: `Step ${i}` })), ...Array.from({ length: 40 }, (_, i) => ({ type: "text" as const, text: `Line ${i}. ${"More words of it. ".repeat(i % 9)}` })));
    const fetch = pc.fetch.bind(pc), work = page.getByRole("log").getByRole("button", { name: /20 commands/ }), line = page.getByText("Line 2.");
    // one line of a turn that is over, and a row of its own while the agent is at it
    for (const status of ["idle", "working"] as const) {
      pc.another("pay", entries);
      const { promise: comes, resolve: come } = Promise.withResolvers<void>();
      pc.fetch = async (request, path, query, behind) => { if (query.has("before")) await comes; return fetch(request, path, query, behind); };
      pc.change("pay", { status });
      await open();
      await see(work);
      // the work is the first row on the screen
      await work.evaluate((element) => { element.scrollIntoView({ block: "start" }); });
      const at = await rest(line);
      come();
      await page.getByText("Before 59.").waitFor({ state: "attached" });
      ok(Math.abs(await rest(line) - at) <= 2, `${status}: from ${at} to ${await rest(line)}`);
    }
  } },

  "nobody's words move when a turn ends, and who goes up a little is not taken along": { walk: still },
  "nobody's words move when a turn ends, and who goes up a little is not taken along, on a PC": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, walk: still },

  "a page that nobody sees asks for no words, and has them all when it is seen again": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "working" });
    await open();
    await until(() => pc.seen.length === 1);
    pc.writes("pay", "One.");
    await see(page.getByText("One."));
    const hide = (hidden: boolean): Promise<unknown> => page.evaluate(`Object.defineProperty(document, "hidden", { configurable: true, value: ${hidden} }); document.dispatchEvent(new Event("visibilitychange"));`);
    await hide(true);
    await until(() => pc.seen.length === 0);
    pc.writes("pay", "One. Two.");
    await hide(false);
    await see(page.getByText("One. Two."));
    // after a longer while the PC cannot tell the beginning again: what was seen stays, until the agent rests or the record has it
    pc.forgets("pay");
    pc.say("pay", { type: "note", id: "note", at: Date.now(), text: "Something else" });
    await see(page.getByText("Something else"));
    equal(await page.getByText("One. Two.").count(), 1);
    pc.change("pay", { status: "idle" });
    await gone(page.getByText("One. Two."));
    // and is not what it writes when it works again
    pc.change("pay", { status: "working" });
    await see(page.getByText("Working…"));
    equal(await page.getByText("One. Two.").count(), 0);
    // a connection that was cut begins anew
    pc.cut();
    pc.writes("pay", "One. Two. Three.");
    await see(page.getByText("One. Two. Three."));
  } },

  "what is read at the beginning stays where it is when a row below turns out lower": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.chats.set("pay", talk(...Array.from({ length: 20 }, (_, i) => ({ type: "text" as const, text: `Line ${i}.` })), { type: "text", text: "Much to say.\n\n".repeat(12) }));
    await open();
    await see(page.getByText("Much to say.").last());
    const line = page.getByText("Line 0.");
    await show(line);
    await page.locator(".scroller").evaluate((box) => { box.scrollTop = -box.scrollHeight; });
    const before = await rest(line);
    // there is less to scroll then than up to here, and the browser goes back to where that ends
    await page.locator(".row", { hasText: "Much to say." }).evaluate((row) => { (row as HTMLElement).style.height = "2rem"; });
    const after = await rest(line);
    ok(Math.abs(after - before) <= 2, `${before}, and after it got lower ${after}`);
  } },

  "what is read at the beginning is back in its place with the older ones, when there was no room for it meanwhile": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.chats.set("pay", talk(...Array.from({ length: 120 }, (_, i) => ({ type: "text" as const, text: `Line ${i}.` }))));
    // the older ones are asked for as soon as the first are here, which begin with line 70
    const older = Promise.withResolvers<void>(), fetch = pc.fetch.bind(pc);
    pc.fetch = async (request, path, query, behind) => { if (query.has("before")) await older.promise; return fetch(request, path, query, behind); };
    await open();
    await see(page.getByText("Line 119."));
    await page.getByText("Line 70.").waitFor({ state: "attached" });
    await page.locator(".scroller").evaluate((box) => { box.scrollTop = -box.scrollHeight; });
    const line = page.getByText("Line 72."), before = await rest(line);
    ok(before > 0, `went to the beginning, and was thrown off it: ${before}`);
    await page.locator(".scroller button").first().evaluate((above) => { (above as HTMLElement).style.display = "none"; });
    older.resolve();
    await page.getByText("Line 20.").waitFor({ state: "attached" });
    const after = await rest(line);
    ok(Math.abs(after - before) <= 2, `${before}, and with the older ones ${after}`);
  } },

  // a browser that goes there smoothly counts from the top, where rows that nobody has seen are as high as the page says
  "each PageUp in a long chat goes up by a part of a screen, and in no frame back": { size: { width: 1280, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.chats.set("pay", talk(...Array.from({ length: 400 }, (_, i) => ({ type: i % 5 ? "text" as const : "user" as const, text: `Line ${i}.` }))));
    await open();
    await see(page.getByText("Line 399."));
    const log = page.getByRole("log"), high = await log.evaluate((box) => box.clientHeight);
    // how far the row in the middle went from one frame to the next
    await page.evaluate(`went = []; (function look(row, top) {
      if (row?.isConnected) went.push(row.getBoundingClientRect().top - top);
      const box = document.querySelector("[role=log]").getBoundingClientRect(), next = [...document.querySelectorAll("[role=log] .row")].find((one) => one.getBoundingClientRect().bottom > box.top + box.height / 2), at = next.getBoundingClientRect().top;
      requestAnimationFrame(() => look(next, at));
    })();`);
    await log.focus();
    const steps: number[] = [];
    for (let i = 0; i < 12; i++) {
      await page.evaluate("went.length = 0");
      await page.keyboard.press("PageUp");
      await until(() => page.evaluate<boolean>("went.some((by) => by > 0) && went.length > 12 && went.slice(-12).every((by) => by === 0)"));
      const went = await page.evaluate<number[]>("went"), far = went.reduce((all, by) => all + by, 0);
      steps.push(far);
      // one in which older rows come in ends there: it may be short
      ok(went.every((by) => by > -4) && far < high, `${i}: ${far} of ${high}: ${went.filter((by) => by !== 0).map(Math.round).join(" ")}`);
    }
    ok(steps.filter((far) => far > high / 2).length >= 9, `steps of ${high}: ${steps.map(Math.round).join(" ")}`);
  } },

  "a chat one comes back to is there in the first frame": { size: { width: 1280, height: 800 }, async walk({ page, pc, open }) {
    const tab = (pane: string): Locator => page.locator(`.pane nav a[href$="/pane/${pane}"]`);
    pc.gone("question:q1");
    for (const pane of ["pay", "export"]) pc.chats.set(pane, talk({ type: "text", text: `All of ${pane}.` }));
    await open();
    await see(page.getByText("All of pay."));
    await tab("export").click();
    await see(page.getByText("All of export."));
    const frames = page.evaluate(() => new Promise<string[]>((done) => {
      const all: string[] = [], look = (): void => {
        const text = document.querySelector(".chat .scroller")?.textContent ?? "";
        all.push(text);
        if (text.includes("All of pay.")) done(all); else requestAnimationFrame(look);
      };
      look();
    }));
    await tab("pay").click();
    deepEqual((await frames).filter((text) => !text.includes("All of ")), []);
  } },
  "where a chat was left holds over a reload, also further up than what comes first": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    // the last word of a person comes at once: nothing but the place asks for what is older
    pc.chats.set("pay", talk(...Array.from({ length: 120 }, (_, i) => i === 110 ? { type: "user" as const, text: "Go on." } : { type: "text" as const, text: `Line ${i}.` })));
    // Safari keeps nothing that is written as somebody goes on to an address they have typed
    await page.addInitScript(`for (const over of ["pagehide", "visibilitychange"]) addEventListener(over, () => { Storage.prototype.setItem = () => {}; }, true);`);
    const isNoted = (): Promise<boolean> => page.evaluate<boolean>(`(sessionStorage.getItem("ovis:next-places") ?? "").includes("|pay|")`);
    await open();
    await see(page.getByText("Line 119."));
    // the first of what comes at once, and with that the older ones are read
    await page.getByText("Line 70.").evaluate((line) => line.scrollIntoView());
    const left = page.getByText("Line 40.", { exact: true });
    await left.waitFor({ state: "attached" });
    await left.evaluate((line) => line.scrollIntoView());
    // one on the screen: of those above it WebKit only guesses how high they are
    const line = page.getByText("Line 46.", { exact: true }), at = await rest(line);
    ok(await inView(line));
    await until(isNoted);
    // and over the next one too, where nobody scrolled meanwhile
    for (let times = 0; times < 2; times += 1) {
      await page.reload();
      await until(async () => await line.count() === 1 && Math.abs(await rest(line) - at) <= 2);
    }
    // who went to the end is there again
    await page.getByRole("button", { name: "To the newest" }).tap();
    await until(async () => await inView(page.getByText("Line 119.")) && !await isNoted());
    await page.reload();
    await see(page.getByText("Line 119."));
    await Bun.sleep(1_000);
    ok(await inView(page.getByText("Line 119.")));
  } },

  "where a chat was left holds where its PC tells the newest page anew, and that begins further down than what the device kept": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.page = 45;
    pc.chats.set("pay", talk(...Array.from({ length: 120 }, (_, i) => ({ type: "text" as const, text: `Line ${i}. ${"More words of it. ".repeat(20)}` }))));
    await open();
    await page.getByText("Line 76.").waitFor({ state: "attached" });
    await page.getByText("Line 76.").evaluate((line) => line.scrollIntoView());
    await page.getByText("Line 35.").waitFor({ state: "attached" });
    pc.say("pay", { type: "text", id: "more", at: Date.now(), text: "One more." });
    await page.getByText("One more.").waitFor({ state: "attached" });
    const line = page.getByText("Line 90.");
    await line.evaluate((line) => line.scrollIntoView());
    const at = await rest(line);
    // the last fifty of them, without a word of what came before those (as a cut-short cache with after: null)
    await page.evaluate(() => { window.dispatchEvent(new Event("pagehide")); });
    await until(() => page.evaluate(() => new Promise<boolean>((done) => {
      indexedDB.open("ovis-next").onsuccess = ({ target }) => {
        const db = (target as IDBOpenDBRequest).result, got = db.transaction("kept").objectStore("kept").get("chat:|pay");
        got.onsuccess = () => { db.close(); done(got.result?.view?.entries?.at(-1)?.id === "more"); };
      };
    })));
    await page.evaluate(() => new Promise<void>((done) => {
      indexedDB.open("ovis-next").onsuccess = ({ target }) => {
        const db = (target as IDBOpenDBRequest).result, store = db.transaction("kept", "readwrite").objectStore("kept"), got = store.get("chat:|pay");
        got.onsuccess = () => {
          const { view } = got.result;
          store.put({ at: Date.now() + 10_000, form: got.result.form, view: { ...view, entries: view.entries.slice(-50), before: null, after: null } }, "chat:|pay");
          store.delete("chat:|pay|left");
          store.transaction.oncomplete = () => { db.close(); done(); };
        };
      };
    }));
    await page.reload();
    await line.waitFor({ state: "attached" });
    await until(async () => await page.getByText("Line 35.").count() === 1);
    ok(Math.abs(await rest(line) - at) <= 2);
  } },

  "a chat that somebody left further up is as they left it when they come back from another tab, and what was said since is new": { size: { width: 1280, height: 800 }, async walk({ page, pc, open }) {
    const tab = (pane: string): Locator => page.locator(`.pane nav a[href$="/pane/${pane}"]`), news = page.getByRole("button", { name: "New below" });
    pc.gone("question:q1");
    // turns that are one line each, and their answers
    pc.chats.set("pay", talk(...Array.from({ length: 40 }, (_, i) => [{ type: "user" as const, text: `Ask ${i}.` }, { type: "tool" as const, name: "Bash", summary: `Step ${i}` }, { type: "text" as const, text: `Between ${i}.` }, { type: "text" as const, text: `Answer ${i}. ${"More words of it. ".repeat(i % 7 * 9)}` }]).flat()));
    pc.chats.set("export", talk({ type: "text", text: "All of export." }));
    await open();
    await see(page.getByText("Answer 39."));
    const line = page.getByText("Answer 12.");
    // older ones come as one goes up
    await until(async () => { await page.getByRole("log").evaluate((box) => { box.scrollBy(0, -3_000); }); return await line.count() === 1; });
    // with much of what is above it on the screen
    await line.evaluate((line) => line.scrollIntoView({ block: "end" }));
    const at = await rest(line), asked: string[] = [], fetch = pc.fetch.bind(pc);
    await gone(news);
    pc.fetch = (request, path, query, behind) => { if (path === "/v1/panes/pay/chat") asked.push(query.has("after") ? "what came since" : `${query}`); return fetch(request, path, query, behind); };
    const since = (what: string, many: number): { type: "text"; id: string; at: number; text: string }[] => Array.from({ length: many }, (_, i) => ({ type: "text", id: `${what}${i}`, at: Date.now(), text: `${what} ${i}. ${"More words of it. ".repeat(20)}` }));
    /** Goes to the other tab, and back once something was said here: where the line stands in every frame, from the first in which there is a chat until these words are. */
    const back = async (meanwhile: () => void, words: string): Promise<{ gone: number; tops: number[] }> => {
      pc.delayMs = 0;
      await tab("export").click();
      await see(page.getByText("All of export."));
      meanwhile();
      pc.delayMs = 300;
      const seen = page.evaluate((words) => new Promise<{ gone: number; tops: number[] }>((done) => {
        const all = { gone: 0, tops: new Array<number>() };
        let end = 0;
        const look = (): void => {
          const chat = document.querySelector(".chat .scroller");
          if (chat && !chat.textContent!.includes("All of export.")) {
            const line = [...chat.querySelectorAll("p")].find((one) => one.textContent!.startsWith("Answer 12."));
            if (line) all.tops.push(line.getBoundingClientRect().top); else all.gone += 1;
            if (chat.textContent!.includes(words)) end ||= performance.now() + 500;
            if (end && performance.now() >= end) return done(all);
          }
          requestAnimationFrame(look);
        };
        look();
      }), words);
      await tab("pay").click();
      return seen;
    };
    const isThere = ({ gone, tops }: { gone: number; tops: number[] }): void => { equal(gone, 0); ok(tops.length > 0 && tops.every((top) => Math.abs(top - at) <= 2), `${tops.length} frames: ${at}, and then ${[...new Set(tops.map(Math.round))].join(", ")}`); };
    isThere(await back(() => pc.say("pay", ...since("Since", 60)), "Since 59."));
    await see(news);
    deepEqual([...new Set(asked)], ["what came since"]);
    // somebody took back what was said last, and the PC tells the newest page anew
    isThere(await back(() => { pc.chats.get("pay")!.splice(-20); pc.say("pay", ...since("Right", 2)); }, "Right 1."));
    equal(await page.getByText("Since 59.").count(), 0);
    // also where so much was said after that, that nothing in it was here before
    await back(() => { pc.chats.get("pay")!.splice(100); pc.say("pay", ...since("Later", 50)); }, "Later 49.");
    await until(async () => await line.count() === 1 && Math.abs(await rest(line) - at) <= 2);
    await see(news);
    // of a long answer no more is in sight than was
    const next = page.getByText("Ask 14.");
    await page.getByText("Answer 13.").evaluate((line) => { const box = line.closest(".scroller")!; box.scrollBy(0, line.closest(".row")!.getBoundingClientRect().bottom - box.getBoundingClientRect().top - 18); });
    const stood = await rest(next);
    await back(() => {}, "Later 49.");
    ok(Math.abs(await rest(next) - stood) <= 2);
  } },

  "a line that stood low on the screen is there again once there is room above it, but not under a finger or who marks words, nor long after; and who finds it gone has seen what stands at the end": { size: { width: 1280, height: 800 }, async walk({ page, pc, open }) {
    const tab = (pane: string): Locator => page.locator(`.pane nav a[href$="/pane/${pane}"]`), log = page.getByRole("log"), line = page.getByText("Line 110."), fetch = pc.fetch.bind(pc);
    let older = Promise.withResolvers<void>(), isAway = false;
    pc.gone("question:q1");
    pc.chats.set("pay", talk(...Array.from({ length: 160 }, (_, i) => ({ type: "text" as const, text: `Line ${i}. ${"More words of it. ".repeat(60)}` }))));
    pc.chats.set("export", talk({ type: "text", text: "All of export." }));
    // the first of those that come at once: there is nothing above it until the PC has told what was before
    await page.addInitScript(() => { sessionStorage.setItem("ovis:next-places", '[["|pay|c0",{"row":"e110","below":380}]]'); });
    pc.fetch = async (request, path, query, behind) => { if (path.endsWith("/chat") && (isAway || query.has("before"))) await older.promise; return fetch(request, path, query, behind); };
    const below = async (): Promise<number> => await rest(line) - (await log.boundingBox())!.y;
    await open();
    await see(line);
    ok(await below() < 200);
    older.resolve();
    await until(async () => Math.abs(await below() - 380) < 24);

    for (const does of ["touches", "marks", "waits"] as const) {
      older = Promise.withResolvers();
      isAway = does === "waits";
      await page.reload();
      await see(line);
      const at = await rest(line), { x, y } = (await line.boundingBox())!;
      if (does === "touches") await line.dispatchEvent("pointerdown", { pointerType: "touch", bubbles: true });
      else if (does === "marks") { await page.mouse.move(x + 10, y + 10); await page.mouse.down(); await page.mouse.move(x + 200, y + 12, { steps: 5 }); }
      else await page.evaluate("{ const now = Date.now.bind(Date); Date.now = () => now() + 6_000; }");
      older.resolve();
      await page.getByText("Line 100.").waitFor({ state: "attached" });
      await Bun.sleep(300);
      ok(Math.abs(await rest(line) - at) <= 2, does);
      await page.mouse.up();
      // there it is from now on
      await tab("export").click();
      await see(page.getByText("All of export."));
      await tab("pay").click();
      await until(async () => Math.abs(await rest(line) - at) <= 2);
    }

    // somebody took all of that back and went on from further up
    await tab("export").click();
    await see(page.getByText("All of export."));
    pc.chats.get("pay")!.splice(20);
    pc.say("pay", ...Array.from({ length: 70 }, (_, i) => ({ type: "text" as const, id: `other${i}`, at: Date.now(), text: `Other ${i}. ${"More words of it. ".repeat(20)}` })));
    await tab("pay").click();
    await see(page.getByText("Other 69."));
    await page.getByText("Line 0.").waitFor({ state: "attached" });
    await log.evaluate((log) => { log.scrollBy(0, -500); });
    await see(page.getByRole("button", { name: "To the newest" }));
    equal(await page.getByRole("button", { name: "New below" }).count(), 0);
  } },

  "a line that stood low on a phone's screen stays where it is once somebody writes, though there is room above it by then": { async walk({ page, pc, open }) {
    const log = page.getByRole("log"), line = page.getByText("Line 110."), fetch = pc.fetch.bind(pc), older = Promise.withResolvers<void>();
    pc.gone("question:q1");
    pc.chats.set("pay", talk(...Array.from({ length: 160 }, (_, i) => ({ type: "text" as const, text: `Line ${i}. ${"More words of it. ".repeat(30)}` }))));
    // the first of those that come at once: there is nothing above it until the PC has told what was before
    await page.addInitScript(() => { sessionStorage.setItem("ovis:next-places", '[["|pay|c0",{"row":"e110","below":380}]]'); });
    pc.fetch = async (request, path, query, behind) => { if (path.endsWith("/chat") && query.has("before")) await older.promise; return fetch(request, path, query, behind); };
    await open();
    await see(line);
    const below = async (): Promise<number> => await rest(line) - (await log.boundingBox())!.y;
    ok(await below() < 200);
    await box(page).pressSequentially("And");
    const at = await rest(line);
    older.resolve();
    await page.getByText("Line 100.").waitFor({ state: "attached" });
    await Bun.sleep(300);
    const now = await rest(line);
    ok(Math.abs(now - at) <= 2, `the line went from ${at} to ${now} px`);
  } },

  "whoever goes to another tab right after a scroll comes back to where that led, also where rows became higher in the same moment": { size: { width: 1280, height: 800 }, async walk({ page, pc, open }) {
    const tab = (pane: string): Locator => page.locator(`.pane nav a[href$="/pane/${pane}"]`), line = page.getByText("Line 30.");
    pc.gone("question:q1");
    pc.chats.set("pay", talk(...Array.from({ length: 50 }, (_, i) => ({ type: "text" as const, text: `Line ${i}. ${"More words of it. ".repeat(60)}` }))));
    pc.chats.set("export", talk({ type: "text", text: "All of export." }));
    await open();
    await see(page.getByText("Line 49."));
    await page.getByText("Line 40.").evaluate((line) => line.scrollIntoView());
    await rest(page.getByText("Line 40."));
    // the page sees that by the heights already, and the browser tells of the scroll only in the next frame
    await line.evaluate((line) => new Promise((done) => { requestAnimationFrame(() => {
      const rows = document.querySelectorAll<HTMLElement>(".scroller .row");
      line.scrollIntoView();
      for (const row of [rows[0]!, rows[rows.length - 1]!]) row.style.paddingBlock = "20px";
      setTimeout(done, 200);
    }); }));
    const at = await rest(line);
    await tab("export").click();
    await see(page.getByText("All of export."));
    await tab("pay").click();
    await until(async () => await line.count() === 1 && Math.abs(await rest(line) - at) <= 2);
  } },

  "a chat left in a window that became lower stands as it was left, and as before that once the window is as high again": { size: { width: 1280, height: 800 }, async walk({ page, pc, open }) {
    const tab = (pane: string): Locator => page.locator(`.pane nav a[href$="/pane/${pane}"]`), line = page.getByText("Line 30.");
    pc.gone("question:q1");
    pc.chats.set("pay", talk(...Array.from({ length: 50 }, (_, i) => ({ type: "text" as const, text: `Line ${i}. ${"More words of it. ".repeat(60)}` }))));
    pc.chats.set("export", talk({ type: "text", text: "All of export." }));
    await open();
    await see(page.getByText("Line 49."));
    await line.evaluate((line) => line.scrollIntoView({ block: "center" }));
    const high = await rest(line);
    await page.setViewportSize({ width: 1280, height: 640 });
    const low = await rest(line);
    ok(high - low > 100, `${high} and then ${low}`);
    for (const [height, left] of [[640, low], [800, high]] as const) {
      await tab("export").click();
      await see(page.getByText("All of export."));
      await page.setViewportSize({ width: 1280, height });
      await tab("pay").click();
      const at = await rest(line);
      ok(Math.abs(at - left) <= 2, `left at ${left}, and then at ${at} with a window of ${height}`);
    }
  } },

  "whoever leaves in the middle of an answer that is written finds their line where it was, also once that is finished, and the end of the chat where it was never said": { size: { width: 1280, height: 800 }, async walk({ page, pc, open }) {
    const link = (name: string): Locator => page.getByRole("link", { name, exact: true }), tab = (pane: string): Locator => page.locator(`.pane nav a[href$="/pane/${pane}"]`), row = page.locator(".row"), toNewest = page.getByRole("button", { name: "To the newest" });
    // of code that is as long as this only the beginning is shown, unless somebody saw it being written
    const code = `\`\`\`\n${Array.from({ length: 40 }, (_, i) => `row ${i}`).join("\n")}\n\`\`\``;
    const lines = (what: string, many: number): string => [code, ...Array.from({ length: many }, (_, i) => `${what} ${i}.`)].join("\n\n");
    let line = page.getByText("Step 10.", { exact: true }), at = 0;
    const reads = async (): Promise<void> => { await line.waitFor({ state: "attached" }); await line.evaluate((line) => line.scrollIntoView()); at = await rest(line); };
    const stays = async (last: string): Promise<void> => { await page.getByText(last, { exact: true }).waitFor({ state: "attached" }); ok(Math.abs(await rest(line) - at) <= 2, last); };
    /** To another tab, or to the terminal, behind which the chat stays, and back: their line is there before the PC has said anything. */
    const goes = async (by: "tab" | "terminal", meanwhile: () => void): Promise<void> => {
      await (by === "tab" ? tab("export") : link("Terminal")).click();
      await see(by === "tab" ? page.getByText("All of export.") : page.locator(".pane-terminal"));
      meanwhile();
      pc.delayMs = 400;
      await (by === "tab" ? tab("pay") : link("Chat")).click();
      await line.waitFor({ timeout: 300 });
      ok(Math.abs((await line.boundingBox())!.y - at) <= 2, by);
      pc.delayMs = 0;
    };
    /** The page is loaded anew, and told what is written only after the rest. */
    const reloads = async (many: number): Promise<void> => {
      pc.forgets("pay");
      await page.reload();
      await see(page.getByText("Go on."));
      await Bun.sleep(300);
      pc.writes("pay", lines("Step", many));
      await until(async () => await line.count() === 1 && Math.abs((await line.boundingBox())!.y - at) <= 2);
      await stays(`Step ${many - 1}.`);
    };
    pc.gone("question:q1");
    pc.change("pay", { status: "working" });
    pc.chats.set("export", talk({ type: "text", text: "All of export." }));
    pc.chats.set("pay", talk({ type: "user", text: "Go on." }));
    await open();
    await see(page.getByText("Go on."));
    pc.writes("pay", lines("Step", 60));
    await reads();
    await goes("tab", () => {});
    await stays("Step 59.");
    // and nothing is new
    await see(toNewest);
    await reloads(60);
    const many = await row.count();
    pc.say("pay", ...talk(...["first", "second", "third"].map((id) => ({ type: "tool" as const, id, name: "Bash", summary: `bun test ${id}` }))));
    await until(async () => await row.count() > many);
    await stays("Step 59.");
    // what they opened above it is closed when they come back
    await page.locator(".work > button").last().click();
    await reads();
    await goes("tab", () => { pc.writes("pay", lines("Step", 70)); });
    await stays("Step 69.");
    await reloads(70);
    await goes("terminal", () => { pc.say("pay", ...talk({ type: "text", id: "whole", text: lines("Step", 80) })); pc.writes("pay", ""); pc.change("pay", { status: "idle" }); });
    await stays("Step 79.");

    const begins = async (what: string): Promise<void> => { line = page.getByText(`${what} 10.`, { exact: true }); pc.change("pay", { status: "working" }); pc.writes("pay", lines(what, 60)); await reads(); };
    // its record gets the answer only a moment after it came to rest
    await begins("Late");
    pc.forgets("pay");
    pc.change("pay", { status: "idle" });
    await Bun.sleep(700);
    pc.say("pay", ...talk({ type: "text", id: "late", text: lines("Late", 60) }));
    await until(async () => await page.locator("[data-id=late]").count() === 1);
    await stays("Late 59.");
    await goes("tab", () => {});
    // also where they folded that code themselves
    await page.locator("[data-id=late]").getByRole("button", { name: "Show less" }).click();
    await reads();
    await goes("tab", () => {});

    const ends = async (): Promise<void> => {
      await until(async () => await line.count() === 0 && await inView(page.getByText("Late 59.", { exact: true })));
      equal(await page.locator(".chat > button").count(), 0);
    };
    await begins("Never");
    // folded while it is still written it stays so too, and the same code in the answers before it is as it was there
    const folds = page.locator("figure > button");
    await folds.last().click();
    await reads();
    await goes("tab", () => {});
    await until(async () => (await folds.evaluateAll((all) => all.map((one) => one.getAttribute("aria-expanded")))).join() === "true,false,false");
    await goes("terminal", () => { pc.forgets("pay"); pc.change("pay", { status: "idle" }); });
    await ends();
    // also for whoever stays there
    await begins("Never");
    pc.writes("pay", "");
    pc.change("pay", { status: "idle" });
    await ends();
  } },

  "a chat read deep in a long answer beside a box keeps its place and width over a reload while the box comes late": { size: { width: 1000, height: 800 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const longAnswer = Array.from({ length: 90 }, (_, i) => `Line ${i + 1}: ${"long wrapped words in a narrow chat beside a box ".repeat(2)}`).join("\n\n");
    pc.chats.set("pay", talk({ type: "user", text: "Explain everything." }, { type: "text", text: longAnswer }, { type: "user", text: "Thanks." }, { type: "text", text: "Done." }));
    await page.addInitScript(() => {
      const frames: { top: number; width: number }[] = [];
      Object.assign(globalThis, { frames });
      const look = (): void => {
        const box = document.querySelector(".chat .scroller");
        const p = box && [...box.querySelectorAll("p")].find((el) => el.textContent?.startsWith("Line 49:"));
        if (box && p) frames.push({ top: p.getBoundingClientRect().top, width: Math.round(box.clientWidth) });
        requestAnimationFrame(look);
      };
      look();
    });
    await open("/next/pane/pay/file/README.md");
    await see(page.locator("[data-box]").getByText("checkout-api"));
    const line = page.locator(".chat").getByText(/^Line 49:/), scroller = page.locator(".chat .scroller");
    const widthOf = (): Promise<number> => scroller.evaluate((el) => Math.round(el.clientWidth));
    const checkReload = async (): Promise<number> => {
      await line.evaluate((el) => el.scrollIntoView({ block: "start" }));
      const at = await rest(line), wide = await widthOf();
      await until(async () => (await page.evaluate<string>("sessionStorage.getItem('ovis:next-places') ?? ''")).includes("below"));
      // clear SW cache so boxes-*.js is fetched from pc and held 200 ms after the chat rows arrive
      await page.evaluate(async () => {
        for (const one of await navigator.serviceWorker.getRegistrations()) await one.unregister();
        for (const name of await caches.keys()) await caches.delete(name);
      });
      const before = pc.parts.filter((p) => /\/boxes-/.test(p)).length;
      const release = pc.hold(/\/boxes-/), reloaded = page.reload();
      await until(() => pc.parts.filter((p) => /\/boxes-/.test(p)).length > before);
      await see(line);
      await Bun.sleep(200);
      release();
      await reloaded;
      await see(page.locator("[data-box]").getByText("checkout-api"));
      await Bun.sleep(300);
      const frames = await page.evaluate<{ top: number; width: number }[]>("frames");
      const now = await rest(line);
      ok(frames.length > 0, "no frames recorded");
      ok(Math.abs(now - at) <= 2, `ended at ${Math.round(now)}, expected ${Math.round(at)}; widths=${[...new Set(frames.map((f) => f.width))].join(", ")}; tops=${[...new Set(frames.map((f) => Math.round(f.top)))].join(", ")}`);
      ok(frames.every((f) => Math.abs(f.top - at) <= 2), `top jumped from ${Math.round(at)}: ${[...new Set(frames.map((f) => Math.round(f.top)))].join(", ")}`);
      ok(frames.every((f) => Math.abs(f.width - wide) <= 1), `width jumped from ${wide}: ${[...new Set(frames.map((f) => f.width))].join(", ")}`);
      return wide;
    };
    const initialWidth = await checkReload();
    // also after dragging the box edge to another saved width
    const edge = (await page.getByRole("separator", { name: /^Width of the boxes/ }).boundingBox())!;
    await page.mouse.move(edge.x, 400);
    await page.mouse.down();
    await page.mouse.move(edge.x + 80, 400);
    await page.mouse.up();
    await until(async () => await widthOf() >= initialWidth + 70);
    const draggedWidth = await checkReload();
    // if the boxes chunk fails to load, the chat takes all the width
    await page.evaluate(async () => {
      for (const one of await navigator.serviceWorker.getRegistrations()) await one.unregister();
      for (const name of await caches.keys()) await caches.delete(name);
    });
    pc.lacks = /\/boxes-/;
    await page.reload();
    await see(line);
    await until(async () => await widthOf() > draggedWidth + 150);
  } },
  "a place further up is found also where the PC is slow, and the window becomes another one meanwhile": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.chats.set("pay", talk(...Array.from({ length: 120 }, (_, i) => i === 110 ? { type: "user" as const, text: "Go on." } : { type: "text" as const, text: `Line ${i}.` })));
    await page.addInitScript(() => { sessionStorage.setItem("ovis:next-places", '[["|pay|c0",{"row":"e40","below":8}]]'); });
    pc.delayMs = 500;
    await open();
    await see(page.getByText("Line 119."));
    const { width, height } = page.viewportSize()!, line = page.getByText("Line 40.", { exact: true });
    await page.setViewportSize({ width, height: height - 60 });
    await page.setViewportSize({ width, height });
    await line.waitFor();
    await until(() => inView(line));
  } },

  "an answer that was read while it was written is where it was after a reload": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "working" });
    const lines = Array.from({ length: 80 }, (_, i) => `Step ${i}.`).join("\n\n");
    await open();
    await see(page.getByText("원인은 재시도였습니다."));
    pc.writes("pay", lines);
    const line = page.getByText("Step 40.", { exact: true });
    await line.waitFor({ state: "attached" });
    await line.evaluate((line) => line.scrollIntoView());
    const at = await rest(line);
    // the record has it now
    pc.say("pay", { type: "text", id: "whole", at: Date.now(), text: lines });
    pc.writes("pay", "");
    pc.change("pay", { status: "idle" });
    await until(async () => await page.locator(".row[data-id=whole]").count() === 1);
    await Bun.sleep(300);
    await page.reload();
    await until(async () => await line.count() === 1 && Math.abs(await rest(line) - at) <= 2);
  } },

  "what is read in a chat stays where it is when the pane above it goes": { size: { width: 1200, height: 800 }, async walk({ page, pc, open }) {
    pc.gone("question:q1", "tab:export-tab");
    const tab = (shape: Shape) => ({ kind: "tab" as const, id: "pay-tab", name: "Both", shape, alone: null });
    pc.put({ kind: "workspace", id: "checkout", name: "checkout-api", panes: ["export", "pay", "retry"], tabs: ["pay-tab", "retry-tab"] }, tab({ split: "down", share: 0.5, first: { pane: "export" }, second: { pane: "pay" } }));
    pc.chats.set("pay", talk(...Array.from({ length: 90 }, (_, i) => ({ type: "text" as const, text: `Line ${i}.` }))));
    await open("/next/pane/pay/chat");
    await see(page.getByText("Line 89."));
    const line = page.getByText("Line 60.");
    await line.evaluate((line) => line.scrollIntoView());
    await rest(line);
    pc.put(tab({ pane: "pay" }));
    await gone(page.getByRole("region", { name: "내보내기 버튼", exact: true }));
    // with more room above, WebKit keeps the first row on the screen in its place and the others keep the last one
    const before = await rest(line);
    ok(await inView(line));
    pc.say("pay", { type: "text", id: "new", at: Date.now(), text: "News\n\nand more\n\nand more" });
    await page.getByText("News").waitFor({ state: "attached" });
    const after = await rest(line);
    ok(Math.abs(after - before) <= 2, `${before}, and after the news ${after}`);
  } },

  "the chat follows the terminal to another conversation": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open();
    await see(page.getByText("원인은 재시도였습니다."));
    pc.another("pay", talk({ type: "text", text: "A new beginning" }));
    await see(page.getByText("A new beginning"));
    await gone(page.getByText("원인은 재시도였습니다."));
  } },

  "nothing an agent writes runs in the page": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.chats.set("pay", talk({ type: "text", text: `<img src=x onerror="document.title='run'"> [a](javascript:document.title='run') **중요(important)**은 굵게` }));
    await open();
    await see(page.locator("strong", { hasText: "중요(important)" }));
    equal(await page.locator(".says img, .says a").count(), 0);
  } },

  "a part of a chat that cannot be drawn takes no other with it, and its words can be read": { async walk({ page, pc, open }) {
    // no calendar has that day
    pc.say("pay", { type: "user", id: "bad", at: 9e15, text: "Words of **that** day", files: [] }, { type: "text", id: "good", at: Date.now(), text: "And what came after" });
    await open();
    await see(page.getByText("Words of **that** day", { exact: true }));
    await see(page.getByText("This part could not be shown."));
    await see(page.getByText("And what came after"));
    // it is drawn anew once it is another one
    pc.say("pay", { type: "user", id: "bad", at: Date.now(), text: "Words of **today**", files: [] });
    await see(page.locator(".me strong", { hasText: "today" }));
    await gone(page.getByText("This part could not be shown."));
  } },

  "a chat or a box that breaks leaves all else to work with, and a press draws it anew": { size: { width: 1200, height: 800 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.page = 3;
    // the older messages and a long file ask for one
    pc.files.set("/home/me/shop/long.txt", "line\n".repeat(30_000));
    await page.addInitScript("globalThis.Watch = globalThis.IntersectionObserver; globalThis.IntersectionObserver = class { constructor() { throw new Error('no watch'); } }");
    await open("/next/pane/pay/file/long.txt");
    await see(page.locator("[data-box]").getByText("no watch"));
    await until(async () => await page.getByText("no watch").count() === 2);
    await box(page).fill("Go on");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await until(() => pc.typed.includes("pay gets Go on"));
    // and what did not go is seen
    pc.next = (request) => ({ request, result: "refused", why: "draft" });
    await box(page).fill("And then");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await see(page.getByText("somebody's words stand in the terminal's input line"));
    await page.getByRole("link", { name: "Terminal", exact: true }).click();
    await see(page.locator(".pane-terminal"));
    await page.getByRole("link", { name: "Chat", exact: true }).click();
    await page.evaluate("globalThis.IntersectionObserver = globalThis.Watch");
    await page.getByRole("button", { name: "Try again" }).first().click();
    await see(page.getByRole("log", { name: "Chat" }));
    await page.locator("[data-box]").getByRole("button", { name: "Close" }).click();
    await gone(page.locator("[data-box]"));
  } },

  "a page that breaks as a whole says so, and is loaded anew": { async walk({ page, pc, open }) {
    await open();
    await see(box(page).or(card(page)));
    // only what is drawn breaks: whatever fetches the other parts, three seconds after the page has come, makes addresses too
    await page.evaluate("{ const Whole = URL; globalThis.URL = function (of, by) { if (of === location.href) throw new Error('no address'); return new Whole(of, by); }; }");
    pc.change("pay", { status: "working" });
    await see(page.getByText("Ovis stopped on a mistake of its own."));
    await see(page.getByRole("link", { name: "Open in the old Ovis" }));
    // whoever reports it has something to send along, and nobody fears for the agents
    await see(page.getByText("Your agents and terminals keep running."));
    await page.evaluate("Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text) => { globalThis.taken = text; } } })");
    await page.getByRole("button", { name: "Copy details" }).tap();
    await see(page.getByRole("button", { name: "Copied" }));
    match(await page.evaluate<string>("taken"), /^Error: no address\n[\s\S]+\nPath: \/next\/[^\n]*\nBrowser: Mozilla/);
    equal(await page.evaluate("taken.includes(location.host)"), false);
    await page.getByRole("button", { name: "Load again" }).tap();
    await see(page.getByRole("log", { name: "Chat" }));
    // or before anything of it is drawn. The small script before it, which is a `currentScript`, may ask
    await page.addInitScript("const media = matchMedia; globalThis.matchMedia = (of) => { if (of.includes('scheme') && !document.currentScript) throw new Error('no theme'); return media(of); }");
    await page.reload();
    await see(page.getByText("Ovis stopped on a mistake of its own."));
    await see(page.getByText("no theme"));
  } },

  "the list: the folders of every PC, found by what is in them": { async walk({ page, open }) {
    await open("/next/");
    await see(page.getByRole("link", { name: /landing/ }));
    await see(page.getByRole("link", { name: /cli-tools/ }));
    const names = (): Promise<string[]> => page.locator(".workspace .title").allTextContents(), all = ["checkout-api", "brave-valley", "환불 화면", "cli-tools", "landing"];
    deepEqual(await names(), all);
    // by its name, its branch, and the agents in it; a worktree is found below its folder
    for (const [word, found] of [["landing", ["landing"]], ["refund-page", ["checkout-api", "환불 화면"]], ["재고", ["checkout-api", "brave-valley"]], ["재시도", ["checkout-api"]], ["backoff", ["checkout-api"]], ["영수증", ["checkout-api", "환불 화면"]]] as const) {
      await page.getByRole("searchbox").fill(word);
      deepEqual(await names(), found);
    }
    // a folder found by its own name brings its worktrees along, and their agents
    await page.getByRole("searchbox").fill("checkout");
    deepEqual(await names(), ["checkout-api", "brave-valley", "환불 화면"]);
    ok((await page.locator(".agents .title").allTextContents()).includes("환불 단추 만들기"));
    await page.keyboard.press("Escape");
    deepEqual([await page.getByRole("searchbox").inputValue(), await names()], ["", all]);
    // nothing is folded that nobody folded, and what somebody did fold stays so
    await page.reload();
    await see(page.getByText("landing"));
    deepEqual(await names(), all);
    await page.getByRole("button", { name: /^쓰래드리퍼/ }).tap();
    deepEqual(await names(), ["cli-tools", "landing"]);
    await page.reload();
    await see(page.getByText("landing"));
    deepEqual(await names(), ["cli-tools", "landing"]);
    // what is looked for is found there too
    await page.getByRole("searchbox").fill("재시도");
    deepEqual(await names(), ["checkout-api"]);
    await page.keyboard.press("Escape");
    // what was looked at is at rest
    const agents = page.locator(".agents");
    // what a person called it comes first, then what the agent calls it
    await see(agents.getByRole("link", { name: /^재시도 테스트\s*checkout-api · Backoff in the payment client/ }));
    await see(rowOf(agents, "내보내기 버튼").getByRole("img", { name: "Done" }));
    await agents.getByText("내보내기 버튼").tap();
    await see(page.getByRole("heading", { name: "내보내기 버튼" }));
    await page.getByRole("link", { name: /^Back/ }).tap();
    await see(agents.getByRole("button", { name: /^Ready\s*3/ }));
    equal(await page.getByRole("img", { name: "Done" }).count(), 0);
  } },

  "what was read here is read on every device, also when its PC was away then": { async walk({ page, pc, open }) {
    const status = (): string => (pc.entities.get("pane:export") as { status: string }).status;
    await open("/next/pane/pay");
    await written(page);
    equal(status(), "done");
    pc.off = true;
    pc.cut();
    await open("/next/pane/export");
    await see(page.getByText("내보내기 버튼"));
    await page.keyboard.press("Shift");
    await Bun.sleep(500);
    pc.off = false;
    await until(() => status() === "idle");
    // a word that was lost is said again, though nothing else happens there
    pc.loseNext = 1;
    pc.change("export", { status: "done", since: Date.now() });
    await until(async () => { await page.keyboard.press("Shift"); return status() === "idle"; });
    equal(pc.loseNext, 0);
    // one that never arrives is not said with every word of the PC
    pc.loseNext = Infinity;
    pc.looked = 0;
    pc.change("export", { status: "done", since: Date.now() });
    await until(async () => { await page.keyboard.press("Shift"); return pc.looked === 1; });
    for (let i = 0; i < 20; i++) { await Bun.sleep(100); pc.change("retry", { said: `Step ${i}` }); }
    equal(pc.looked, 1);
  } },

  "what finishes in a pane that merely stands open is read only once somebody is there": { size: { width: 1280, height: 800 }, async walk({ page, pc, open }) {
    const status = (): string => (pc.entities.get("pane:export") as { status: string }).status, row = rowOf(page.locator(".agents"), "내보내기 버튼");
    // a page that loads by itself, as after an update, is nobody
    await open("/next/pane/export");
    await see(row.getByRole("img", { name: "Done" }));
    await Bun.sleep(1_000);
    equal(pc.looked, 0);
    await page.mouse.move(600, 300);
    await page.mouse.move(610, 310);
    await until(() => status() === "idle");
    // who came a while ago may have gone: only what they do after it finished says that they saw it
    await page.evaluate("{ const now = Date.now; Date.now = () => now() + 15_000; }");
    pc.change("export", { status: "working", since: Date.now() });
    await gone(row.getByRole("img", { name: "Done" }));
    pc.change("export", { status: "done", since: Date.now() });
    await see(row.getByRole("img", { name: "Done" }));
    await Bun.sleep(1_000);
    equal(status(), "done");
    await page.keyboard.press("Shift");
    await until(() => status() === "idle");
    await gone(row.getByRole("img", { name: "Done" }));
    // and who comes to one that has finished sees it at once
    await rowOf(page.locator(".agents"), "결제 중복 막기").click();
    pc.change("export", { status: "done", since: Date.now() });
    await see(row.getByRole("img", { name: "Done" }));
    equal(status(), "done");
    await row.click();
    await until(() => status() === "idle");
    // also where a phone that was asleep hears of it a moment later
    await rowOf(page.locator(".agents"), "결제 중복 막기").click();
    pc.change("export", { status: "working", since: Date.now() });
    await gone(row.getByRole("img", { name: "Done" }));
    await row.click();
    await see(page.locator("main > header").getByText("내보내기 버튼").first());
    await Bun.sleep(500);
    pc.change("export", { status: "done", since: Date.now() });
    await until(() => status() === "idle");
  } },

  "a light page is light from its first picture on": { async walk({ page, open }) {
    // the page without what draws it
    await page.route(/\/assets\/index-[^/]*\.js$/, (route) => route.abort());
    const colour = (): Promise<string> => page.evaluate("getComputedStyle(document.documentElement).getPropertyValue('--bg').trim()"), [light, dark] = ["#fbfcfd", "#15171b"];
    await page.emulateMedia({ colorScheme: "light" });
    await open();
    equal(await colour(), light);
    await page.emulateMedia({ colorScheme: "dark" });
    await page.reload();
    equal(await colour(), dark);
    // and not where somebody has a dark theme for the light side, their own or one of ours
    for (const [kept, wanted] of [[{ settings: { theme: "light" } }, light], [{ themes: { lightTheme: "tokyo-night" } }, dark], [{ "custom-themes": { light: "a" }, "custom-theme-rows": { light: { id: "custom:a", mode: "dark" } } }, dark], [{ themes: {}, "custom-themes": {} }, light]] as const) {
      await page.evaluate((kept) => { for (const [name, value] of Object.entries(kept)) localStorage.setItem(`ovis:${name}`, JSON.stringify(value)); }, kept);
      await page.reload();
      equal(await colour(), wanted);
    }
  } },

  "whoever asks for more contrast writes on plain ground, not on frosted glass": { async walk({ page, open }) {
    await open("/next/pane/export");
    const box = page.locator("form", { has: page.getByRole("combobox") });
    await box.waitFor();
    const isGlass = (): Promise<boolean> => box.evaluate((form) => getComputedStyle(form).backdropFilter.startsWith("blur"));
    equal(await isGlass(), true);
    await page.emulateMedia({ contrast: "more" });
    equal(await isGlass(), false);
  } },

  "a theme that somebody brought to the old client is here as well, also in the terminal": { async walk({ page, pc, open }) {
    const names = "bg bg-panel bg-elevated bg-hover bg-input border border-strong text text-dim text-strong accent accent-tint primary primary-text notice scrim shadow-card shadow-drawer status-working status-working-tint status-blocked status-blocked-tint status-done status-done-tint syntax-function syntax-keyword syntax-string syntax-number syntax-type syntax-variable syntax-meta".split(" ");
    const vars = { ...Object.fromEntries(names.map((name) => [name, "#aabbcc"])), bg: "#102030", "bg-panel": "#203040", "shadow-card": "0 0 0 1px var(--border)" }, terminal = { background: "#112233", foreground: "#ddeeff", cursor: "#ddeeff", selectionBackground: "#33445580" };
    const rows = (more: object): string => JSON.stringify({ dark: { id: "custom:0123abcd", mode: "dark", vars: { ...vars, ...more }, terminal } });
    await page.addInitScript(([themes, rows]) => { localStorage.setItem("ovis:settings", '{"theme":"dark","darkTheme":"codex"}'); localStorage.setItem("ovis:custom-themes", themes!); if (!localStorage.getItem("ovis:custom-theme-rows")) localStorage.setItem("ovis:custom-theme-rows", rows!); }, [JSON.stringify({ themes: [], dark: "0123abcd", light: null }), rows({})]);
    await open("/next/pane/pay/terminal");
    const terminalIs = (color: string): Promise<void> => until(async () => await page.locator("section.terminal").evaluate((box) => getComputedStyle(box).backgroundColor) === color);
    await terminalIs("rgb(17, 34, 51)");
    equal(await page.evaluate("getComputedStyle(document.querySelector('.pane')).backgroundColor"), "rgb(32, 48, 64)");
    equal(await page.locator('meta[name="theme-color"]').getAttribute("content"), "#0d1a27");
    // until another is chosen, on whichever device
    const kept = pc.entities.get("pc") as Pc;
    pc.put({ ...kept, settings: { darkTheme: "tokyo-night", customThemes: { dark: null, light: null } } });
    await see(page.locator('html[data-palette="tokyo-night"]'));
    await until(async () => await page.locator("section.terminal").evaluate((box) => getComputedStyle(box).backgroundColor) !== "rgb(17, 34, 51)");
    pc.put(kept);
    // one with something else than a colour in it is not drawn at all
    await page.evaluate((rows) => { localStorage.setItem("ovis:custom-theme-rows", rows); }, rows({ text: "url(https://example.invalid/)" }));
    await page.reload();
    await see(page.locator("section.terminal"));
    await Bun.sleep(300);
    equal(await page.locator("html").getAttribute("data-palette"), "codex");
    equal(await page.evaluate("document.documentElement.style.getPropertyValue('--own-bg')"), "");
  } },

  "on a PC where nothing is open, what a first start needs stands in the list": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, both: true, async walk({ page, pc, open }) {
    pc.gone(...[...pc.entities.keys()].filter((key) => !key.startsWith("pc")));
    // a first start knows of no other PC yet
    pc.put({ ...pc.entities.get("pc") as Pc, workspaces: [], others: [] });
    const settings = page.getByRole("dialog", { name: "Settings", exact: true });
    await open("/next/");
    await see(page.getByText("Nothing is open on this PC."));
    for (const [step, heading] of [["Install an agent", "Agents"], ["Connect your phone", "PCs & devices"]] as const) {
      await page.getByRole("link", { name: step }).click();
      await see(settings.getByRole("heading", { name: heading, level: 1 }));
      await page.keyboard.press("Escape");
      await gone(settings);
    }
    await page.locator(".list").getByText("New work", { exact: true }).click();
    await see(page.getByRole("heading", { name: "New workspace" }));
  } },

  "a PC that went back to an Ovis from before these screens opens its own, with what still waits here in the message box": { async walk({ page, pc, open }) {
    await page.context().route(/\/\?machine=/, (route) => route.fulfill({ contentType: "text/html", body: "The earlier screens" }));
    await page.context().addInitScript(`globalThis.databases = []; const open = IDBFactory.prototype.open; IDBFactory.prototype.open = function (...of) { const asked = open.apply(this, of); asked.addEventListener("success", () => { databases.push(asked.result); }); return asked; };`);
    await open("/next/pane/export");
    await see(box(page));
    await until(() => page.evaluate<boolean>("localStorage['ovis:pane-lifetime:local'] === 'first'"));
    const other = await page.context().newPage(), words = "sent while it was away\n\n[shot.png]\n\na long paste\nand more\n\n[pasted-text.txt]";
    await other.goto(new URL("/next/pane/retry", page.url()).href);
    await see(box(other));
    pc.off = true;
    pc.cut();
    await page.locator("input[type=file]").setInputFiles([{ name: "shot.png", mimeType: "image/png", buffer: Buffer.from("12345") }, { name: "pasted-text.txt", mimeType: "text/plain", buffer: Buffer.from("a long paste") }]);
    await write(page, "sent while it was away");
    await see(page.getByText("sent while it was away"));
    // more than the box of the earlier ones sends stays a file
    await page.locator("input[type=file]").setInputFiles([{ name: "pasted-text.txt", mimeType: "text/plain", buffer: Buffer.from("long".repeat(5_000)) }]);
    await write(page, "and more");
    await see(page.getByText("and more"));
    await write(other, "from the other window");
    await see(other.getByText("from the other window"));
    // as Safari does under a page that slept
    for (const tab of [page, other]) await tab.evaluate("for (const one of databases) one.close()");
    pc.old = true;
    // once, though both windows hear of it
    for (const tab of [page, other]) await see(tab.getByText("The earlier screens"));
    equal(new URL(page.url()).searchParams.get("pane"), "export");
    deepEqual(await page.evaluate("[localStorage['ovis:composer-draft:export'], localStorage['ovis:composer-draft:retry']]"), [words, "from the other window"]);
    // brought up to date again, it does not send that by itself
    pc.old = false;
    pc.off = false;
    await open("/next/pane/export");
    await until(async () => await box(page).inputValue() === words);
    // these windows of WebKit are private ones, whose disk takes no files
    if (page.context().browser()!.browserType().name() === "chromium") await see(page.getByRole("button", { name: /shot\.png/ }));
    await Bun.sleep(500);
    deepEqual(pc.typed, []);
  } },

  "a PC that went back to an Ovis from before these screens opens its own also where the store of the device never answers": { async walk({ page, pc, open }) {
    await page.context().route(/\/\?machine=/, (route) => route.fulfill({ contentType: "text/html", body: "The earlier screens" }));
    await page.context().addInitScript("IDBFactory.prototype.open = () => ({});");
    await open("/next/pane/export");
    await see(box(page));
    pc.off = true;
    pc.cut();
    await write(page, "sent while it was away");
    await see(page.getByText("No connection. Goes out as soon as there is one."));
    pc.old = true;
    await see(page.getByText("The earlier screens"));
    equal(await page.evaluate("localStorage['ovis:composer-draft:export']"), "sent while it was away");
  } },

  "a PC that went back to an Ovis from before these screens opens its own also where the store of the device goes silent after a message was written down": { async walk({ page, pc, open }) {
    await page.context().route(/\/\?machine=/, (route) => route.fulfill({ contentType: "text/html", body: "The earlier screens" }));
    await open("/next/pane/export");
    await written(page);
    const second = await page.context().newPage(), other = await page.context().newPage();
    await second.goto(new URL("/next/pane/retry", page.url()).href);
    await see(box(second));
    await other.goto(new URL("/v1/load", page.url()).href);
    pc.off = true;
    pc.cut();
    await write(page, "sent while it was away");
    await see(page.getByText("No connection. Goes out as soon as there is one."));
    await blocks(other);
    await write(page, "sent once it was silent");
    await write(second, "from the other window");
    await see(second.getByText("from the other window"));
    pc.old = true;
    for (const tab of [page, second]) await see(tab.getByText("The earlier screens"));
    // only the store knows whether the first is still to go: it stays there, and goes once with these screens. The others only their pages had
    deepEqual(await page.evaluate("[localStorage['ovis:composer-draft:export'], localStorage['ovis:composer-draft:retry']]"), ["sent once it was silent", "from the other window"]);
    await letsGo(other);
    pc.off = pc.old = false;
    await open("/next/pane/export");
    await until(() => pc.typed.length > 0);
    await Bun.sleep(500);
    deepEqual([pc.typed, await box(page).inputValue()], [["export gets sent while it was away"], "sent once it was silent"]);
  } },

  "a PC that went back to an Ovis from before these screens leaves in its box what waits there for a file that is read just then": { async walk({ page, pc, open }) {
    await page.context().route(/\/\?machine=/, (route) => route.fulfill({ contentType: "text/html", body: "The earlier screens" }));
    await page.addInitScript(sleepy);
    await open("/next/pane/export");
    await written(page);
    const other = await page.context().newPage();
    await other.goto(new URL("/v1/load", page.url()).href);
    pc.off = true;
    pc.cut();
    await write(page, "sent while it was away");
    await see(page.getByText("No connection. Goes out as soon as there is one."));
    await page.locator("input[type=file]").setInputFiles({ name: "slow.txt", mimeType: "text/plain", buffer: Buffer.from("12345") });
    await write(page, "look at this");
    await see(page.getByText("Goes once its files are read"));
    // for what the store has the page waits before it goes
    await blocks(other);
    pc.old = true;
    await see(page.getByText("Connecting…", { exact: true }));
    await Bun.sleep(500);
    await page.evaluate("wake()");
    await Bun.sleep(1_000);
    equal(await other.evaluate("localStorage['ovis:composer-draft:export'] ?? null"), "look at this");
    await letsGo(other);
  } },

  "a PC that went back to an Ovis from before these screens loses and doubles nothing where the store of the device is slow": { async walk({ page, pc, open }) {
    await page.context().route(/\/\?machine=/, (route) => route.fulfill({ contentType: "text/html", body: "The earlier screens" }));
    // each write is over at once, and the page hears of it later
    await page.addInitScript(`{ const { set } = Object.getOwnPropertyDescriptor(IDBTransaction.prototype, "oncomplete"); Object.defineProperty(IDBTransaction.prototype, "oncomplete", { set(then) { set.call(this, (event) => { if (window.slow && this.mode === "readwrite") setTimeout(then, 2_000, event); else then(event); }); } }); }`);
    await open("/next/pane/export");
    await written(page);
    pc.off = true;
    pc.cut();
    for (const words of ["one", "two", "three"]) { await write(page, words); await see(page.getByText(words, { exact: true })); }
    await Bun.sleep(500);
    await page.evaluate("window.slow = true");
    pc.old = true;
    await see(page.getByText("The earlier screens"));
    pc.off = pc.old = false;
    await open("/next/pane/export");
    await until(() => pc.typed.length > 0);
    await Bun.sleep(1_000);
    // each of them once, in the box or, where there was no time for it, typed now as it was meant to be
    deepEqual([...(await box(page).inputValue()).split("\n"), ...pc.typed.map((typed) => typed.replace("export gets ", ""))].sort(), ["one", "three", "two"]);
  } },

  "a link of the old client to a PC with an Ovis from before these screens opens it there": { async walk({ page, pcs, open }) {
    pcs.get("hatch")!.old = true;
    await page.context().route(/\/\?machine=/, (route) => route.fulfill({ contentType: "text/html", body: "The earlier screens" }));
    await open("/next/pc/hatch/pane/flag/terminal?ws=landing");
    await see(page.getByText("The earlier screens"));
    const { searchParams } = new URL(page.url());
    deepEqual(["machine", "pane", "view"].map((name) => searchParams.get(name)), ["hatch", "flag", "terminal"]);
  } },

  "what somebody left in the old client goes on here, and what they leave here goes on there": { async walk({ page, open }) {
    await page.addInitScript(`if (!localStorage.seeded) Object.assign(localStorage, { seeded: "1", "ovis:pane-lifetime:local": "first", "ovis:pane-lifetime:hatch": "first", "ovis:composer-draft:pay": "half a", "ovis:composer-thread:ovis:composer-draft:pay": "x:y", "ovis:composer-draft:remote:hatch:copy": "of the other PC", "ovis:pending:pay": JSON.stringify({ version: 1, messages: [{ id: "a", text: "did it arrive?" }] }), "ovis:view:pay": "terminal", "ovis:worktree-group-collapsed:local:/home/me/shop/.git": "1", "ovis:new-session-agent": "pi" })`);
    await open("/next/");
    await see(page.getByRole("link", { name: /checkout-api/ }));
    equal(await page.locator(".workspace").filter({ hasText: "환불 화면" }).count(), 0);
    equal(await page.getByRole("link", { name: /checkout-api/ }).first().getAttribute("href"), "/next/pane/pay/terminal");
    await open("/next/pc/hatch/pane/copy");
    equal(await box(page).inputValue(), "of the other PC");
    await open("/next/pane/export");
    await write(page, "sent at once");
    await open("/next/pane/pay");
    await tap(option(page, 1));
    await gone(card(page));
    equal(await box(page).inputValue(), "half a");
    ok((await page.locator("p", { hasText: "may not have arrived" }).getByRole("link", { name: "Look there" }).getAttribute("href"))!.includes("pane=pay"));
    const kept = (): Promise<unknown> => page.evaluate("[localStorage['ovis:composer-draft:pay'], localStorage['ovis:composer-thread:ovis:composer-draft:pay'], localStorage['ovis:composer-draft:export'], localStorage['ovis:view:pay']].map((text) => text ?? null)");
    await box(page).fill("half a sentence");
    deepEqual(await kept(), ["half a sentence", null, null, "terminal"]);
    // a tab of the old client writes on, and sends
    const other = await page.context().newPage();
    await other.goto(page.url());
    await see(box(other));
    await other.evaluate("localStorage['ovis:composer-draft:pay'] = 'a whole sentence'");
    await until(async () => await box(page).inputValue() === "a whole sentence");
    await other.evaluate("localStorage.removeItem('ovis:composer-draft:pay')");
    await until(async () => await box(page).inputValue() === "");
    // the other face, chosen here
    await page.goto(new URL("/next/pane/pay/terminal", page.url()).href);
    await page.getByRole("link", { name: "Chat", exact: true }).tap();
    await until(async () => (await kept() as unknown[])[3] === "chat");
    await open("/next/new");
    await until(async () => await chosenAgent(page) === "Pi");
  } },

  "a folder has its worktrees under it and no agents, and speaks for those that are folded away": { async walk({ page, pc, open }) {
    await open("/next/");
    // with nothing open below it the list of a phone takes all the width
    await until(async () => (await page.locator(".list").boundingBox())?.width === 390);
    const row = (name: string): Locator => page.locator(".workspace a", { hasText: name });
    await see(row("brave-valley"));
    equal(await page.locator(".workspace").getByText(/재고 세기|로그|환불 단추/).count(), 0);
    // it opens what stands in front there, or where one was last on this device
    equal(await row("brave-valley").getAttribute("href"), "/next/pane/count");
    // and has the mark of the agent there
    equal(await row("brave-valley").locator(".mark").count(), 1);
    await open("/next/pane/log");
    await see(page.locator(".pane-terminal"));
    await page.locator("a.back").tap();
    await see(row("brave-valley"));
    equal(await row("brave-valley").getAttribute("href"), "/next/pane/log/terminal");
    equal(await row("brave-valley").locator(".mark").count(), 0);
    pc.gone("question:q1");
    pc.change("pay", { status: "idle" });
    pc.change("export", { status: "idle" });
    pc.change("retry", { status: "idle" });
    await until(async () => await row("checkout-api").getByRole("img").count() === 0);
    // the one that is open behind the list stays in sight
    await page.getByRole("button", { name: "Worktrees of checkout-api" }).tap();
    await see(row("checkout-api").getByText("+1"));
    equal(await row("brave-valley").count(), 1);
    await open("/next/pane/pay");
    await see(page.getByRole("heading", { name: "결제 중복 막기" }));
    await page.locator("a.back").tap();
    await see(row("checkout-api").getByText("+2"));
    equal(await row("brave-valley").count(), 0);
    const working = row("checkout-api").getByRole("img", { name: "Working" });
    await see(working);
    pc.change("count", { status: "blocked" });
    await see(row("checkout-api").getByRole("img", { name: "Question" }));
  } },

  "an agent that asks and goes on working says so in the list, at its tab and in the count, and its chat goes on": { size: { width: 1280, height: 800 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "working" });
    await open("/next/pane/pay");
    const foot = page.locator("main > footer"), tab = page.locator(".pane").getByRole("img", { name: "Question" });
    await see(page.locator(".list").getByRole("img", { name: "Working" }).first());
    const before = await foot.getByText(/needs? you/).count();
    equal(await tab.count(), 0);
    pc.change("pay", { status: "working", asks: 1 });
    await see(page.locator(".list").getByRole("img", { name: "Question" }).first());
    await see(foot.getByText(/needs? you/));
    await see(tab.first());
    equal(before, 0);
    // it still works, and takes a message, which is the answer
    await see(page.getByRole("button", { name: "Stop" }).first());
    await see(box(page));
    pc.change("pay", { status: "working", asks: undefined });
    await gone(foot.getByText(/needs? you/));
  } },

  "the ring of an agent at work turns, all of them as one and in the colour of the theme, that of one with only a command left is whole and stands, and where less is to move the first stands too, and is told from it": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await page.addInitScript(() => { localStorage.setItem("ovis:settings", '{"theme":"dark","darkTheme":"codex"}'); });
    await open("/next/");
    const list = page.locator(".list"), background = list.getByRole("img", { name: "Background" }), working = list.getByRole("img", { name: "Working" });
    const { looks, pictures, settled } = ringsOf(page);
    await settled(working, 2);
    ok((await pictures(working)).size > 2);
    // one that comes later falls in
    const had = (await looks(working)).length;
    pc.change("count", { status: "working" });
    await settled(working, had + 1);
    ok((await pictures(working)).size > 2);
    equal(await working.first().evaluate((sign) => getComputedStyle(sign).maskImage), "none");
    pc.put({ ...pc.entities.get("pc") as Pc, settings: { theme: "light", lightTheme: "catppuccin" } });
    await see(page.locator('html[data-palette="catppuccin"]'));
    await settled(working, had + 1);
    ok((await pictures(working)).size > 2);
    await page.emulateMedia({ reducedMotion: "reduce" });
    let stands = new Set<string>();
    await until(async () => (stands = await pictures(working)).size === 1);
    for (const id of ["pay", "export", "count"]) pc.change(id, { status: "working", background: true });
    await until(async () => await background.count() > 2);
    const whole = await pictures(background, "--behind");
    equal(whole.size, 1);
    ok(![...whole].some((one) => stands.has(one)));
    await page.emulateMedia({ reducedMotion: "no-preference" });
    deepEqual(await pictures(background, "--behind"), whole);
  } },

  "the ring of an agent at work turns in the colour of a theme that somebody brought along too, however that is written, and as no mask, which costs WebKit twice as much": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const names = "bg bg-panel bg-elevated bg-hover bg-input border border-strong text text-dim text-strong accent accent-tint primary primary-text notice scrim shadow-card shadow-drawer status-working status-working-tint status-blocked status-blocked-tint status-done status-done-tint syntax-function syntax-keyword syntax-string syntax-number syntax-type syntax-variable syntax-meta".split(" ");
    const row = (id: string, notice: string): object => ({ id: `custom:${id}`, mode: "dark", vars: { ...Object.fromEntries(names.map((name) => [name, "#aabbcc"])), bg: "#102030", "bg-panel": "#203040", "bg-hover": "#304050", notice }, terminal: { background: "#112233", foreground: "#ddeeff" } });
    const working = page.locator(".list").getByRole("img", { name: "Working" }), { looks, pictures, settled } = ringsOf(page);
    for (const [id, notice, seen] of [["0123abcd", "#ffb86c", [255, 184, 108]], ["4567abcd", "rgb(255 0 200)", [255, 0, 200]]] as const) {
      await page.addInitScript(([themes, rows]) => { localStorage.setItem("ovis:settings", '{"theme":"dark","darkTheme":"codex"}'); localStorage.setItem("ovis:custom-themes", themes!); localStorage.setItem("ovis:custom-theme-rows", rows!); }, [JSON.stringify({ themes: [], dark: id, light: null }), JSON.stringify({ dark: row(id, notice) })]);
      await open("/next/");
      await see(page.locator('html[data-palette="own-dark"]'));
      await settled(working, 2);
      deepEqual((await looks(working))[0]!.colour, [...seen]);
      ok((await pictures(working)).size > 2);
      equal(await working.first().evaluate((sign) => getComputedStyle(sign).maskImage), "none");
    }
  } },

  ...Object.fromEntries([["", null], [", also with those of the Herdr app", '"classic"'], [", also with those of earlier Ovis", '"earlier:classic"']].map(([how, signs]): [string, Ways[string]] => [`however many agents work, the browser has no more layers to put together for each frame, and the page nothing to do for their signs${how}`, { on: "chromium", size: { width: 1200, height: 800 }, async walk({ page, pc, open }) {
    if (signs) await page.addInitScript((signs) => localStorage.setItem("ovis:herdr-signs", signs), signs);
    pc.gone("question:q1");
    await open("/next/pane/pay");
    const cdp = await page.context().newCDPSession(page), working = page.getByRole("img", { name: "Working" });
    let layers = 0;
    cdp.on("LayerTree.layerTreeDidChange", ({ layers: now }) => { layers = now?.filter(({ drawsContent }) => drawsContent).length ?? layers; });
    await cdp.send("LayerTree.enable");
    const ids = Array.from({ length: 12 }, (_, i) => `w${i}`), all = (status: Pane["status"]): void => { for (const id of ids) pc.change(id, { status }); };
    pc.put({ ...pc.entities.get("pc") as Pc, workspaces: [...(pc.entities.get("pc") as Pc).workspaces, "many"] }, { kind: "workspace", id: "many", name: "many", panes: ids, tabs: ids },
      ...ids.map((id): Pane => ({ kind: "pane", id, agent: { id: "claude", name: "Claude Code" }, status: "done", title: id, folder: "/home/me/shop" })), ...ids.map((id): Tab => ({ kind: "tab", id, name: null, shape: { pane: id }, alone: null })));
    await see(page.getByText("w11").first());
    await see(page.getByRole("combobox"));
    await see(page.getByText("원인은 재시도였습니다."));
    const before = await working.count();
    await until(async () => { const had = layers; await Bun.sleep(500); return had > 0 && layers === had; });
    const quiet = layers;
    all("working");
    await until(async () => await working.count() >= before + ids.length);
    // over two whole turns; rows that change their places have one each until they are there
    let least = Infinity;
    for (let i = 0; i < 10; i += 1) { await Bun.sleep(200); least = Math.min(least, layers); }
    ok(least <= quiet + 2, `${least} layers, and ${quiet} while they rested`);
    // nobody asks for a picture of the page here, which is work too
    await cdp.send("LayerTree.disable");
    await cdp.send("Performance.enable");
    const styled = async (): Promise<number> => (await cdp.send("Performance.getMetrics")).metrics.find(({ name }) => name === "RecalcStyleCount")!.value, had = await styled();
    await Bun.sleep(1_800);
    const times = await styled() - had;
    ok(times <= 4, `the page was styled ${times} times in two turns`);
  } }])),

  "all agents stand below the folders: who asks first, the ready ones folded, and a number while all are": { async walk({ page, pc, pcs, open }) {
    await open("/next/");
    const agents = page.locator(".agents"), names = (): Promise<string[]> => agents.locator(".title").allTextContents();
    const head = agents.getByRole("button", { name: /^Agents/ });
    await head.tap();
    // a question may stand far down among the folders: the folded head tells of it on the first screen
    await see(agents.locator("h2 b", { hasText: "1" }));
    deepEqual(await names(), []);
    await head.tap();
    deepEqual(await names(), ["결제 중복 막기", "내보내기 버튼", "--retry 옵션", "환불 단추 만들기", "재시도 테스트"]);
    equal(await agents.locator("h2 b").count(), 0);
    // a turn that ended while its command goes on is not finished
    pc.change("retry", { background: true, since: undefined });
    await see(rowOf(agents, "재시도 테스트").getByRole("img", { name: "Background" }));
    pcs.get("mini")!.change("flag", { status: "blocked" });
    await until(async () => (await names())[1] === "--retry 옵션");
    const ready = agents.getByRole("button", { name: /^Ready\s*2/ });
    // also while the pointer is there: whom a tap brings out stands under the head that was tapped
    await ready.hover();
    await ready.tap();
    deepEqual((await names()).slice(-2), ["재고 세기", "첫 화면 문구"]);
    ok((await ready.boundingBox())!.y < (await agents.getByText("재고 세기").boundingBox())!.y);
    // no row moves away under the pointer; once that has left, who asks goes up
    const before = await names();
    await agents.getByText("재고 세기").hover();
    pc.change("count", { status: "blocked" });
    await see(rowOf(agents, "재고 세기").getByRole("img", { name: "Question" }));
    deepEqual(await names(), before);
    await page.locator(".workspace").first().hover();
    await until(async () => (await names())[2] === "재고 세기");
    // the head of the ready ones stays under the pointer too, though the last of them has begun to work
    const closed = agents.getByRole("button", { name: /^Ready/ });
    await closed.tap();
    await page.locator(".workspace").first().hover();
    await closed.hover();
    const { y } = (await closed.boundingBox())!;
    pcs.get("hatch")!.change("copy", { status: "working" });
    await see(agents.getByText("첫 화면 문구"));
    equal((await closed.boundingBox())!.y, y);
    await page.locator(".workspace").first().hover();
    await gone(closed);
    pcs.get("hatch")!.change("copy", { status: "idle" });
    await closed.tap();
    // the keyboard stays with an agent that goes to another group, and its state belongs to its name
    const copy = agents.getByRole("link", { name: /^첫 화면 문구/ });
    await copy.focus();
    pcs.get("hatch")!.change("copy", { status: "blocked" });
    await see(agents.getByRole("link", { name: /^첫 화면 문구.*Question/ }));
    ok(await copy.evaluate((link) => link === document.activeElement));
  } },

  "the agents stand as somebody orders them, and at first as they had them in the old client": { size: { width: 1280, height: 900 }, async walk({ page, pc, open }) {
    await page.addInitScript(`localStorage.setItem("ovis:agent-sort", '{"by":"name"}')`);
    await open("/next/pane/pay");
    const agents = page.locator(".agents"), names = (): Promise<string[]> => agents.locator(".title").allTextContents(), order = (name: string): Locator => agents.getByRole("button", { name: `Sort agents: ${name}` });
    const pick = async (now: string, wanted: string): Promise<void> => { await order(now).click(); await page.getByRole("menuitem", { name: wanted }).click(); await page.mouse.move(900, 400); };
    await see(order("Name"));
    await until(async () => (await names()).join() === ["--retry 옵션", "결제 중복 막기", "내보내기 버튼", "재고 세기", "재시도 테스트", "첫 화면 문구", "환불 단추 만들기"].join());
    await pick("Name", "Grouped by workspace");
    await see(order("Grouped by workspace"));
    deepEqual(await agents.locator("h3 .truncate").allTextContents(), ["checkout-api", "brave-valley", "환불 화면", "cli-tools", "landing"]);
    await agents.getByRole("button", { name: /^brave-valley/ }).click();
    await gone(agents.getByText("재고 세기"));
    await pick("Grouped by workspace", "Priority");
    const working = async (): Promise<string[]> => (await names()).slice(2);
    await until(async () => (await working()).join() === ["--retry 옵션", "환불 단추 만들기", "재시도 테스트"].join());
    await pick("Priority", "Longest wait");
    await until(async () => (await working()).join() === ["재시도 테스트", "환불 단추 만들기", "--retry 옵션"].join());
    // out through the menu the pointer has left the agents as well
    await order("Priority").click();
    const entry = page.getByRole("menuitem", { name: "Grouped by workspace" });
    await entry.hover();
    await page.mouse.move(900, 400);
    await page.keyboard.press("Escape");
    await gone(entry);
    await page.mouse.move(900, 420);
    pc.change("retry", { status: "blocked" });
    await until(async () => (await names()).indexOf("재시도 테스트") < 2);
    pc.change("retry", { status: "working" });
    // it is kept, whatever the old client's order is
    await page.reload();
    await see(order("Priority"));
    await until(async () => (await working()).join() === ["재시도 테스트", "환불 단추 만들기", "--retry 옵션"].join());
  } },

  "a press on the clock over the agents counts though its orders come later": { size: { width: 1280, height: 900 }, async walk({ page, pc, open }) {
    await page.addInitScript(`localStorage.setItem("ovis:agent-sort", '{"by":"name"}')`);
    await ordersLate(page, pc, () => open("/next/pane/pay"), "Name", "menu");
  } },

  "a press on the clock over the agents counts though its orders come later, on a phone too": { async walk({ page, pc, open }) {
    await ordersLate(page, pc, () => open("/next/"), "Priority", "sheet");
  } },

  "the helpers of an agent stand under it, and where they are folded away one that asks comes out": { async walk({ page, pc, open }) {
    pc.change("refund", { parent: "retry" });
    // a helper's own helper stands with the others
    pc.change("count", { parent: "refund" });
    await open("/next/");
    const agents = page.locator(".agents"), names = (): Promise<string[]> => agents.locator(".title").allTextContents(), under = agents.locator("li li .title");
    await see(agents.getByRole("button", { name: /^Agents\s*5/ }));
    deepEqual(await names(), ["결제 중복 막기", "내보내기 버튼", "--retry 옵션", "재시도 테스트", "재고 세기", "환불 단추 만들기"]);
    deepEqual(await under.allTextContents(), ["재고 세기", "환불 단추 만들기"]);
    await agents.getByRole("button", { name: "Helpers of 재시도 테스트" }).tap();
    equal(await under.count(), 0);
    // its agent stands among those that ask then
    pc.change("count", { status: "blocked" });
    await until(async () => (await names()).slice(0, 3).join() === ["결제 중복 막기", "재시도 테스트", "재고 세기"].join());
    deepEqual(await under.allTextContents(), ["재고 세기"]);
    // one whose agent is gone stands by itself
    pc.gone("pane:retry");
    await until(async () => (await names()).includes("환불 단추 만들기") && !(await names()).includes("재시도 테스트"));
  } },

  "the button of the PCs leads back to where one was on each, and new work begins on the one that is open": { size: { width: 1280, height: 800 }, async walk({ page, pcs: all, open }) {
    all.get("hatch")!.off = true;
    await open("/next/pane/export");
    const pcs = (name: string): Locator => page.getByRole("button", { name: `PCs: ${name}` }), begin = page.getByRole("link", { name: "New work", exact: true });
    equal(await begin.getAttribute("href"), "/next/new");
    await pcs("쓰래드리퍼").click();
    // of one that was off all the time nothing is known, and there is nothing to go to
    await see(page.getByRole("menuitem", { name: /^호스트해치/, disabled: true }));
    // where one never was on a PC, it is what stands in front there
    await page.getByRole("menuitem", { name: "맥미니" }).click();
    await see(page.getByRole("heading", { name: "--retry 옵션" }));
    const there = new URL(page.url()).pathname;
    equal(await begin.getAttribute("href"), await page.getByRole("link", { name: "New work · 맥미니" }).getAttribute("href"));
    await pcs("맥미니").click();
    await see(page.getByRole("menuitem", { name: /^쓰래드리퍼.*1 needs you/ }));
    for (const name of ["Add a PC", "Manage PCs"]) equal(await page.getByRole("menuitem", { name }).getAttribute("href"), "/next/settings/devices");
    await page.getByRole("menuitem", { name: "쓰래드리퍼" }).click();
    await see(page.getByRole("heading", { name: "내보내기 버튼" }));
    // one that is hidden is the one that is open all the same
    await page.evaluate(() => { localStorage.setItem("ovis:hidden-pcs", '["mini"]'); });
    await open(there);
    await see(pcs("맥미니"));
    ok((await begin.getAttribute("href"))!.includes("mini"));
  } },

  "an agent that an error stopped keeps its sign, also once it was looked at": { async walk({ page, pcs, open }) {
    const landing = pcs.get("hatch")!, sign = page.getByRole("img", { name: "Stopped on an error" }), marked = page.locator(".workspace a", { has: sign });
    landing.change("copy", { status: "done", failed: true, since: Date.now(), said: "API Error: 529 Overloaded" });
    await open("/next/");
    await see(marked);
    const agent = page.locator(".agents li", { has: sign, hasText: "첫 화면 문구" });
    await see(agent);
    landing.change("copy", { status: "idle" });
    await see(page.locator(".agents a", { hasText: "재시도 테스트" }));
    await Bun.sleep(200);
    deepEqual([await marked.count(), await agent.count()], [1, 1]);
  } },

  "a file: from its folder, edited, and nobody's change is lost when an agent wrote it meanwhile": { async walk({ page, pc, open }) {
    const path = "/home/me/shop/src/lib/idempotency.ts", text = pc.files.get(path)!;
    await open("/next/pane/pay");
    await page.getByRole("button", { name: "More" }).tap();
    await page.getByText("Files", { exact: true }).tap();
    await page.getByRole("button", { name: "src" }).tap();
    await page.getByRole("button", { name: "lib" }).tap();
    await page.getByRole("link", { name: "idempotency.ts" }).tap();
    await see(page.getByText("// Keep the first answer for 24 hours."));
    await page.getByRole("button", { name: "Edit" }).tap();
    const box = page.getByRole("textbox", { name: "idempotency.ts" });
    await box.fill(text.replace("24 hours", "48 hours"));
    // what was not saved is still there after the page was gone
    await written(page);
    await page.reload();
    equal(await box.inputValue(), text.replace("24 hours", "48 hours"));
    pc.files.set(path, text.replace("24 hours", "12 hours"));
    await page.getByRole("button", { name: "Save" }).tap();
    await see(page.getByRole("alertdialog").getByText(/48 hours/));
    await see(page.getByRole("alertdialog").getByText(/12 hours/));
    ok(pc.files.get(path)!.includes("12 hours"));
    await page.getByRole("button", { name: "Save mine over it" }).tap();
    await see(page.getByRole("button", { name: "Edit" }));
    equal(pc.files.get(path), text.replace("24 hours", "48 hours"));
    // what is typed while a slow connection still saves stays an edit
    const sent = Promise.withResolvers<void>();
    pc.saving = sent.promise;
    await page.getByRole("button", { name: "Edit" }).tap();
    await box.fill("saved");
    await page.getByRole("button", { name: "Save" }).tap();
    await box.fill("saved, and more");
    sent.resolve();
    await page.getByRole("button", { name: "Save", exact: true }).tap();
    await see(page.getByRole("button", { name: "Edit" }));
    equal(pc.files.get(path), "saved, and more");
    // the arrow goes where it was opened from, and then to the pane
    await page.getByRole("link", { name: "Back", exact: true }).tap();
    await see(page.getByRole("link", { name: "README.md" }));
    await page.getByRole("link", { name: "Back", exact: true }).tap();
    await see(page.getByRole("heading", { name: "결제 중복 막기" }));
  } },

  "files: what a plain terminal makes comes into the folders that stand open, and a file is read again": { async walk({ page, pc, open }) {
    const shop = "/home/me/shop", sent = () => [shop, `${shop}/src`].map((path) => pc.sent.get(path)), comesBack = () => page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await open(`/next/pane/pay/file/${encodeURIComponent(shop)}`);
    await page.getByRole("button", { name: "src" }).tap();
    await see(page.getByRole("button", { name: "lib" }));
    pc.files.set(`${shop}/built.txt`, "one");
    pc.files.set(`${shop}/src/made.ts`, "one");
    pc.files.delete(`${shop}/README.md`);
    await see(page.getByRole("link", { name: "built.txt" }));
    await see(page.getByRole("link", { name: "made.ts" }));
    await gone(page.getByRole("link", { name: "README.md" }));
    // it is sent no folder again while nothing is new in it
    const before = sent(), same = pc.same;
    await until(async () => { await comesBack(); return pc.same >= same + 6; });
    deepEqual(sent(), before);
    // a moment without an answer takes nothing away
    let without = 0;
    pc.unanswered = () => ++without > 0;
    await until(async () => { await comesBack(); return without > 2; });
    pc.unanswered = null;
    await Bun.sleep(100);
    await see(page.getByRole("link", { name: "made.ts" }));
    pc.files.set(`${shop}/src/later.ts`, "one");
    await comesBack();
    await see(page.getByRole("link", { name: "later.ts" }));
    // a file as somebody comes back to the window, or as they say
    await page.getByRole("link", { name: "made.ts" }).tap();
    await see(page.getByText("one", { exact: true }));
    pc.files.set(`${shop}/src/made.ts`, "two");
    await comesBack();
    await see(page.getByText("two", { exact: true }));
    pc.files.set(`${shop}/src/made.ts`, "three");
    await page.getByRole("button", { name: "More" }).tap();
    await page.getByText("Load again", { exact: true }).tap();
    await see(page.getByText("three", { exact: true }));
    // the end of a turn sends it again only where it is another
    const file = `${shop}/src/made.ts`, times = pc.sent.get(file)!, asked = pc.same;
    for (const status of ["working", "idle"] as const) { const { same } = pc; pc.change("pay", { status }); await until(() => pc.same > same); }
    equal(pc.sent.get(file), times);
    ok(pc.same > asked + 1);
    // who writes nothing after all sees what stands there by now
    await page.getByRole("button", { name: "Edit" }).tap();
    pc.files.set(file, "three and a half");
    await comesBack();
    await until(() => pc.sent.get(file) === times + 1);
    await page.getByRole("button", { name: "Cancel" }).tap();
    await see(page.getByText("three and a half", { exact: true }));
    // nobody loses what they write to one who writes there too
    await page.getByRole("button", { name: "Edit" }).tap();
    await page.getByRole("textbox", { name: "made.ts" }).fill("mine");
    pc.files.set(`${shop}/src/made.ts`, "four");
    await comesBack();
    equal(await page.getByRole("textbox", { name: "made.ts" }).inputValue(), "mine");
    await page.getByRole("button", { name: "Save" }).tap();
    await see(page.getByRole("alertdialog").getByText("four"));
  } },

  "files: a phone shows every page of a PDF, with its words to select and its links": { async walk({ page, pc, open }) {
    const count = 12, at = (n: number): number => 4 + 2 * n, korean = at(count), file = "/home/me/shop/guide.pdf", comesBack = () => page.evaluate(() => window.dispatchEvent(new Event("focus")));
    const link = (more: string, y: number): string => `<</Type/Annot/Subtype/Link/Border[0 0 0]/Rect[40 ${y} 200 ${y + 30}]${more}>>`, content = (shows: string): string => { const all = `BT ${shows} Tj ET\n`; return `<</Length ${all.length}>>stream\n${all}endstream`; };
    // the second page is turned, and the third names a Korean font and does not bring it
    const written = (words: string): string => {
      const parts = ["<</Type/Catalog/Pages 2 0 R>>", `<</Type/Pages/Count ${count}/Kids[${Array.from({ length: count }, (_, n) => `${at(n)} 0 R`).join(" ")}]>>`, "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>", ...Array.from({ length: count }, (_, n) => [
        `<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 400]${n === 1 ? "/Rotate 90" : ""}/Resources<</Font<</F 3 0 R/K ${korean} 0 R>>>>/Contents ${at(n) + 1} 0 R${n === 0 ? `/Annots[${link(`/Dest[${at(count - 1)} 0 R/Fit]`, 200)}${link("/A<</S/URI/URI(https://ovis.sh/)>>", 100)}]` : ""}>>`,
        content(n === 2 ? "/K 24 Tf 40 300 Td <D55CAD6DC5B4>" : `/F 24 Tf 40 300 Td (${words} ${n + 1})`),
      ]).flat(), `<</Type/Font/Subtype/Type0/BaseFont/HYSMyeongJo-Medium/Encoding/UniKS-UCS2-H/DescendantFonts[${korean + 1} 0 R]>>`, `<</Type/Font/Subtype/CIDFontType0/BaseFont/HYSMyeongJo-Medium/CIDSystemInfo<</Registry(Adobe)/Ordering(Korea1)/Supplement 1>>/FontDescriptor ${korean + 2} 0 R>>`,
      "<</Type/FontDescriptor/FontName/HYSMyeongJo-Medium/Flags 6/FontBBox[0 -148 1001 880]/ItalicAngle 0/Ascent 880/Descent -148/CapHeight 880/StemV 80>>"];
      return pdfOf(parts);
    };
    pc.files.set(file, written("This is page"));
    pc.files.set("/home/me/shop/broken.pdf", "this is none");
    const document = page.getByRole("document", { name: "guide.pdf" }), sheet = (n: number) => document.getByRole("group", { name: `Page ${n} of ${count}`, exact: true });
    const drawn = () => page.evaluate<number[]>("[...document.querySelectorAll('[role=document] canvas')].flatMap((canvas) => canvas.width > 0 ? [Number(canvas.parentElement.dataset.n) + 1] : [])");
    /** Where something stands on a page's paper, in parts of the page: its left, top, right and bottom. Null where all is white. */
    const ink = (n: number) => page.evaluate<number[] | null>(`(() => {
      const canvas = document.querySelector("[role=document] [data-n='${n - 1}'] canvas"), { width, height } = canvas ?? {};
      if (!width) return null;
      const { data } = canvas.getContext("2d").getImageData(0, 0, width, height), found = [];
      for (let i = 0; i < data.length; i += 4) if (data[i + 3] > 128 && data[i] < 128) found.push([i / 4 % width / width, Math.floor(i / 4 / width) / height]);
      const [x, y] = [0, 1].map((side) => found.map((at) => at[side]).sort((a, b) => a - b));
      return found.length ? [x[0], y[0], x.at(-1), y.at(-1)] : null;
    })()`);
    // while the PC cannot be reached nothing is said of the file, and it is there when somebody asks again
    pc.unanswered = (asked) => asked.has("v");
    await open(`/next/pane/pay/file/${encodeURIComponent(file)}`);
    await see(page.getByText("No connection."));
    pc.unanswered = null;
    await page.getByRole("button", { name: "More" }).tap();
    await page.getByText("Load again", { exact: true }).tap();
    await see(sheet(1).getByText("This is page 1"));
    equal(await document.getByRole("group").count(), count);
    // only what is near what is in sight has a picture
    await until(async () => await ink(1) !== null);
    ok(!(await drawn()).includes(count));
    // the words of a page lie where they are seen, also on one that is turned
    for (const [n, words] of [[1, "This is page 1"], [2, "This is page 2"], [3, "한국어"]] as const) {
      await sheet(n).evaluate((sheet) => { sheet.scrollIntoView(); });
      await until(async () => await ink(n) !== null);
      const paper = (await sheet(n).boundingBox())!, { x, y, width, height } = (await sheet(n).getByText(words).boundingBox())!, [left, top, right, bottom] = (await ink(n))! as [number, number, number, number];
      const over = [(x - paper.x) / paper.width - left, (y - paper.y) / paper.height - top, (x + width - paper.x) / paper.width - right, (y + height - paper.y) / paper.height - bottom];
      ok(over.every((far) => Math.abs(far) < .06), `Page ${n}: ${over.map((far) => far.toFixed(3)).join(" ")}`);
    }
    await sheet(1).evaluate((sheet) => { sheet.scrollIntoView(); });
    equal(await sheet(1).getByRole("link", { name: "https://ovis.sh/" }).getAttribute("href"), "https://ovis.sh/");
    await sheet(1).getByRole("button", { name: `Go to page ${count}` }).tap();
    await see(sheet(count).getByText(`This is page ${count}`));
    ok(await sheet(count).evaluate((sheet) => sheet === sheet.ownerDocument.activeElement));
    await until(async () => { const now = await drawn(); return now.includes(count) && !now.includes(1); });
    // one that is written anew is shown where somebody reads
    pc.files.set(file, written("Now page"));
    await comesBack();
    await see(sheet(count).getByText(`Now page ${count}`));
    ok(!(await drawn()).includes(1));
    // one that is none says so, and can be had all the same
    await open(`/next/pane/pay/file/${encodeURIComponent("/home/me/shop/broken.pdf")}`);
    await see(page.getByText("Ovis cannot show this file."));
    await see(page.getByText("Download", { exact: true }));
  } },

  "files: a PDF that asks for more than there is says so": { async walk({ page, pc, open }) {
    const document = page.getByRole("document", { name: /\.pdf$/ }), { file, put, sheet, stream } = pdfsOf(pc);
    // the first page and the last one are there, and none of those that it says are between them
    put("endless", 1_000_000_000, "4 0 R 5 0 R", "", "<</Type/Pages/Parent 2 0 R/Count 999999998/Kids[]>>", `${sheet}>>`);
    put("none", -5, "", "");
    // a line that is a page, and one below it that anybody can look at
    put("tall", 2, "4 0 R", "/MediaBox[0 0 1 900]", `${sheet}>>`);
    // a picture that no phone could hold
    put("huge", 1, "", "/Resources<</XObject<</I 5 0 R>>>>/Contents 4 0 R", stream("", "300 0 0 400 0 0 cm /I Do"), stream("/Type/XObject/Subtype/Image/Width 30000/Height 40000/ColorSpace/DeviceGray/BitsPerComponent 1/Filter/ASCIIHexDecode", "00>"));
    // after an update of the PC the page that is open lacks a part: that is no fault of the file, and is asked for again
    pc.lacks = /\/pdf-(?:reads|draws)-/;
    await open(file("endless"));
    await see(page.getByText("This part of Ovis did not load."));
    pc.lacks = null;
    await page.getByRole("button", { name: "Try again" }).tap();
    // nobody can look at so many pages, nor can a phone hold them
    await see(page.getByText("Only the first 2000 pages are shown."));
    await see(page.getByText("Download", { exact: true }));
    equal(await document.getByRole("group").count(), 2_000);
    ok(await document.locator("canvas").count() < 10);
    await open(file("huge"));
    await see(page.getByText("A picture on this page is too large to be shown."));
    await open(file("tall"));
    await see(document.getByRole("group", { name: "Page 1 of 2" }).getByText("This page cannot be shown."));
    equal(await page.getByText("This page cannot be shown.").count(), 1);
    await open(file("none"));
    await see(page.getByText("Ovis cannot show this file."));
  } },

  "files: a PDF full of small words holds up nobody, and they are marked from the first to the last": { async walk({ page, pc, open }) {
    const { file, put, stream } = pdfsOf(pc), lines = Array.from({ length: 200 }, (_, line) => `1 0 0 1 5 ${395 - 1.9 * line} Tm [${Array.from({ length: 30 }, (_, n) => `(w${line}n${n}) -900`).join(" ")}] TJ`);
    put("full", 1, "", "/Resources<</Font<</F<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>>>>>/Contents 4 0 R", stream("", `BT /F 12 Tf 1 0 0 1 200 380 Tm (first) Tj /F 1 Tf ${lines.join(" ")} /F 12 Tf 1 0 0 1 200 100 Tm (last) Tj ET`));
    await open("/next/pane/pay/chat");
    await see(page.getByRole("combobox"));
    const answers = await goAndWatch(page, file("full"));
    await until(async () => await page.locator(".pdf-words span", { hasText: "last" }).count() === 1);
    await answers();
    // and on to where there are no words
    const over = async (word: string, further = 0): Promise<void> => { const [x, y] = await page.evaluate<[number, number]>(`{ const { x, y, width, height } = [...document.querySelectorAll(".pdf-words span")].find((one) => one.textContent === "${word}").getBoundingClientRect(); [x + width / 2, y + height / 2]; }`); await page.mouse.move(x, y + further, { steps: 3 }); };
    await over("first");
    await page.mouse.down();
    await over("last");
    await over("last", 60);
    await page.mouse.up();
    match(await page.evaluate<string>("getSelection().toString()"), /^\w{2,3}\s+w0n0 [^]* w199n29\s+\w{1,2}$/);
  } },

  "files: a PDF that takes long to draw holds up nobody, and all that works on it goes with its box": { async walk({ page, pc, open }) {
    // thousands of triangles over one another, each as large as the page
    const { file, put, stream } = pdfsOf(pc), triangles = "00000000ff00ff00000ff0000080ffff00ff".repeat(4_000), shaded = "/ShadingType 4/ColorSpace/DeviceRGB/BitsPerCoordinate 8/BitsPerComponent 8/BitsPerFlag 8/Decode[0 300 0 400 0 1 0 1 0 1]/Filter/ASCIIHexDecode";
    put("slow", 1, "", "/Resources<</Shading<</S 5 0 R>>>>/Contents 4 0 R", stream("", "/S sh"), stream(shaded, `${triangles}>`));
    await open("/next/pane/pay/chat");
    await see(page.getByRole("combobox"));
    const answers = await goAndWatch(page, file("slow")), document = page.getByRole("document", { name: "slow.pdf" });
    await see(document.getByRole("group"));
    await Bun.sleep(1_500);
    await answers();
    // it is still being drawn
    equal(page.workers().length, 2);
    await page.evaluate("history.back()");
    await gone(document);
    await until(() => page.workers().length === 0);
  } },

  "files: a folder that is made anew comes back, and whoever writes in a file that goes loses nothing": { async walk({ page, pc, open }) {
    const dist = "/home/me/shop/dist", file = "/home/me/shop/plan.txt", field = page.getByRole("textbox", { name: "plan.txt" }), comesBack = () => page.evaluate(() => window.dispatchEvent(new Event("focus")));
    pc.files.set(`${dist}/first.js`, "1");
    pc.files.set(file, "one\r\ntwo\r\n");
    await open(`/next/pane/pay/file/${encodeURIComponent(dist)}`);
    await see(page.getByRole("link", { name: "first.js" }));
    pc.files.delete(`${dist}/first.js`);
    await see(page.getByText("There is no such file."));
    pc.files.set(`${dist}/second.js`, "2");
    await see(page.getByRole("link", { name: "second.js" }));
    // another branch has not got the file somebody writes in
    await open(`/next/pane/pay/file/${encodeURIComponent(file)}`);
    await page.getByRole("button", { name: "Edit" }).tap();
    await field.fill("mine\n");
    pc.files.delete(file);
    await until(async () => { await comesBack(); return await page.getByText("There is no such file.").isVisible(); });
    equal(await field.inputValue(), "mine\n");
    await page.getByRole("button", { name: "Save" }).tap();
    await see(page.getByRole("alert").getByText("Not saved. There is no such file."));
    equal(await field.inputValue(), "mine\n");
    ok(!pc.files.has(file));
    // also where the page was gone meanwhile. Nobody knows then how its lines ended, and it is not saved
    await written(page);
    await page.reload();
    equal(await field.inputValue(), "mine\n");
    ok(await page.getByRole("button", { name: "Save" }).isDisabled());
    pc.files.set(file, "one\r\nthree\r\n");
    await until(async () => { await comesBack(); return await page.getByRole("button", { name: "Save" }).isEnabled(); });
    await page.getByRole("button", { name: "Save" }).tap();
    await page.getByRole("button", { name: "Save mine over it" }).tap();
    await until(() => pc.files.get(file) === "mine\r\n");
    // whoever cancels sees what stands there by now, though nobody has said that it is another
    await page.getByRole("button", { name: "Edit" }).tap();
    pc.files.set(file, "written beside it");
    await page.getByRole("button", { name: "Cancel" }).tap();
    await see(page.getByText("written beside it", { exact: true }));
  } },

  "files: of a text that is very long its beginning is shown, and how much that is": { async walk({ page, pc, open }) {
    pc.files.set("/home/me/shop/build.log", Array.from({ length: 200_000 }, (_, i) => `${String(i + 1).padStart(6, "0")} ${"built ".repeat(8)}\n`).join(""));
    await open(`/next/pane/pay/file/${encodeURIComponent("/home/me/shop/build.log")}`);
    await see(page.getByText("Only the first 8 MB of 10.7 MB are shown. Download the file to read all of it."));
    await see(page.getByText(/^000001 built/));
    await page.locator("pre.lines").evaluate((lines) => { lines.scrollTop = lines.scrollHeight; });
    // the last line that came whole
    await see(page.getByText(/^149796 built/));
    equal(await page.getByText(/^149797/).count(), 0);
    // of a part nobody is offered a copy as if it were all
    await page.getByRole("button", { name: "More" }).tap();
    await see(page.getByText("Download", { exact: true }));
    equal(await page.getByText("Copy all of it", { exact: true }).count(), 0);
    // a log grows all the time: the whole of it comes again only when somebody says so
    const log = "/home/me/shop/build.log", times = pc.sent.get(log)!;
    pc.files.set(log, `${pc.files.get(log)!}more\n`);
    pc.change("pay", { status: "working" });
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await Bun.sleep(500);
    equal(pc.sent.get(log), times);
    await page.getByText("Load again", { exact: true }).tap();
    await until(() => pc.sent.get(log) === times + 1);
    // nobody knows how many lines it has
    await open(`/next/pane/pay/file/${encodeURIComponent(`${log}#L199999`)}`);
    await see(page.getByText("Line 199999 is not in the part shown here."));
  } },

  "files: found by a part of the name in all folders, and a new file or folder where one was opened": { async walk({ page, pc, open }) {
    pc.files.set("/home/me/shop/.env.example", "A=1");
    await open(`/next/pane/pay/file/${encodeURIComponent("/home/me/shop")}`);
    const find = page.getByRole("searchbox", { name: "Find a file by its name" }), menu = async (name: string) => { await page.getByRole("button", { name: "More" }).tap(); await page.getByText(name, { exact: true }).tap(); };
    await find.fill("idemp");
    await see(page.getByRole("link", { name: /idempotency\.ts.*src\/lib/ }));
    equal(await page.getByRole("button", { name: "src" }).count(), 0);
    await find.press("Enter");
    await see(page.getByText("// Keep the first answer for 24 hours."));
    // it was left with these words, and is found with them again
    await page.getByRole("link", { name: "Back", exact: true }).tap();
    await see(page.getByRole("link", { name: /idempotency/ }));
    equal(await find.inputValue(), "idemp");
    // a finger empties it, and goes on writing
    const clear = page.getByRole("button", { name: "Clear search" }), room = (await clear.boundingBox())!;
    deepEqual([room.width, room.height], [44, 44]);
    await clear.tap();
    equal(await find.inputValue(), "");
    equal(await find.evaluate((field) => field === field.ownerDocument.activeElement), true);
    await gone(clear);
    // Enter means the words that stand there, not what was found for those before
    await find.fill("readme");
    await find.press("Enter");
    await see(page.getByRole("heading", { name: "README.md" }));
    await page.getByRole("link", { name: "Back", exact: true }).tap();
    await find.fill("nothing like it");
    await see(page.getByText("No matching files."));
    // it finds no hidden one while those are not shown
    await find.fill("env.ex");
    await see(page.getByText("No matching files."));
    // nor does an Enter that found nothing open what comes later
    await find.press("Enter");
    await menu("Show hidden files");
    await see(page.getByRole("link", { name: ".env.example" }));
    await menu("Hide hidden files");
    await see(page.getByText("No matching files."));

    // what begins with a dot stands there only when it is asked for
    await find.fill("");
    await see(page.getByRole("link", { name: "README.md" }));
    equal(await page.getByText(".env.example").count(), 0);
    await menu("Show hidden files");
    await see(page.getByRole("link", { name: ".env.example" }));
    await menu("Hide hidden files");
    await gone(page.getByText(".env.example"));

    await page.getByRole("button", { name: "src" }).tap();
    await see(page.getByRole("button", { name: "lib" }));
    await menu("New folder");
    const folder = page.getByRole("textbox", { name: "New folder" });
    equal(await folder.inputValue(), "src/");
    // the menu that closes leaves the keys to it
    await until(() => folder.evaluate((field) => field === document.activeElement));
    await folder.fill("src/lib");
    await folder.press("Enter");
    await see(page.getByRole("alert").getByText("Something of this name is there already."));
    await folder.fill("src/plans");
    await folder.press("Enter");
    await see(page.getByRole("button", { name: "plans" }));
    await gone(folder);
    await menu("New file");
    const file = page.getByRole("textbox", { name: "New file" });
    equal(await file.inputValue(), "src/plans/");
    await file.fill("src/plans/next.md");
    await file.press("Enter");
    // it is there to be written at once
    await page.getByRole("textbox", { name: "next.md" }).fill("# Next");
    await page.getByRole("button", { name: "Save" }).tap();
    await until(() => pc.files.get("/home/me/shop/src/plans/next.md") === "# Next");
    await page.getByRole("link", { name: "Back", exact: true }).tap();
    await see(page.getByRole("link", { name: "next.md" }));
    // one that is left untouched is no edit that waits: what an agent writes there is what stands there
    await menu("New file");
    await file.fill("src/plans/later.md");
    await file.press("Enter");
    await see(page.getByRole("textbox", { name: "later.md" }));
    await page.getByRole("link", { name: "Back", exact: true }).tap();
    pc.files.set("/home/me/shop/src/plans/later.md", "by an agent");
    await page.getByRole("link", { name: "later.md" }).tap();
    await see(page.getByText("by an agent"));
    await see(page.getByRole("button", { name: "Edit" }));
    // on a PC it opens in the box, beside the chat
    await page.setViewportSize({ width: 1280, height: 800 });
    await open("/next/pane/pay");
    await page.getByRole("link", { name: "Files", exact: true }).click();
    const box = page.locator("[data-box]:not([hidden])");
    await box.getByRole("button", { name: "More" }).click();
    await page.getByText("New file", { exact: true }).click();
    await file.fill("wide.md");
    await file.press("Enter");
    await see(box.getByRole("textbox", { name: "wide.md" }));
    equal(await box.count(), 1);
    ok(page.url().endsWith("/next/pane/pay"));
    // what an agent writes there before anybody typed is what stands there
    pc.files.set("/home/me/shop/wide.md", "by an agent");
    pc.change("pay", { status: "working" });
    await until(async () => await box.getByRole("textbox", { name: "wide.md" }).inputValue() === "by an agent");
    // also where a look between found nothing
    pc.files.delete("/home/me/shop/wide.md");
    pc.change("pay", { status: "idle" });
    await gone(box.getByRole("textbox", { name: "wide.md" }));
    pc.files.set("/home/me/shop/wide.md", "once more");
    pc.change("pay", { status: "working" });
    await until(async () => await box.getByRole("textbox", { name: "wide.md" }).inputValue() === "once more");
  } },

  "a README with HTML in it reads as a page and not as tags, nothing of it runs or is loaded, and no tag takes the words after it": { async walk({ page, pc, open }) {
    const box = page.locator("article"), away: string[] = [], file = (text: string): unknown => pc.files.set("/home/me/shop/README.md", text);
    page.on("request", (request) => { if (request.url().includes(".example")) away.push(request.url()); });
    pc.files.set("/home/me/shop/docs/logo.svg", '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 60"/>');
    file(`<h1 align="center">
  <img src="docs/logo.svg" width="120" alt="Logo"><br>checkout-api <img src="docs/logo.svg" height="20" alt="Small">
</h1>
<img src="docs/logo.svg" width="49.5%" alt="Half">

<!-- nobody reads this -->
<div align="center">

**Takes** the money.

<a href="https://badges.example/ci"><img src="https://badges.example/ci.svg" alt="CI passes"></a>
</div>

<details>
<summary>How it <em>works</em></summary>

- One answer for each key

</details>

<table><tr><th>Kept for</th><td align="right" colspan="2">24&nbsp;h</td></tr></table>

Press <kbd>Ctrl</kbd> + <kbd>C</kbd> to stop it.

<script>document.title = "ran";</script><style>article { display: none }</style>
<img src="https://away.example/a.png" alt="far" onerror="document.title = 'ran'"><iframe src="https://away.example/"></iframe>
<p id="root" class="fixed" style="position: fixed" onclick="document.title = 'ran'"><a href="javascript:document.title='ran'">Sign in</a></p>
`);
    await open("/next/pane/pay/file/README.md");
    const align = (what: Locator): Promise<string> => what.evaluate((element) => getComputedStyle(element).textAlign), logo = box.getByRole("button", { name: "Logo" });
    await see(logo.locator("img"));
    equal((await logo.boundingBox())!.width, 120);
    deepEqual([await align(box.getByRole("heading", { name: "checkout-api" })), await align(box.getByText("Takes", { exact: true })), await align(box.getByRole("cell", { name: "24" }))], ["center", "center", "right"]);
    deepEqual([await box.getByRole("cell", { name: "24" }).getAttribute("colspan"), await box.locator("kbd").allInnerTexts(), await box.locator("a a").count()], ["2", ["Ctrl", "C"], 0]);
    equal(await box.getByRole("link", { name: "CI passes" }).getAttribute("href"), "https://badges.example/ci");
    const folded = box.getByText("One answer for each key");
    equal(await folded.isVisible(), false);
    // its line is text of the document: a finger marks it as any other
    ok(await box.locator("summary").first().evaluate((line) => getComputedStyle(line).webkitUserSelect !== "none"));
    await box.getByText("How it works").tap();
    await see(folded);
    await box.getByText("Sign in").tap();
    doesNotMatch(await box.innerText(), /[<>]|nobody|ran/);
    deepEqual([await box.locator("script, style, iframe, #root, .fixed, [onclick], [href^=javascript]").count(), away], [0, []]);
    doesNotMatch(await page.title(), /ran/);
    const small = (await box.getByRole("button", { name: "Small" }).locator("img").boundingBox())!;
    deepEqual([small.width, small.height], [80, 20]);
    ok((await box.getByRole("button", { name: "Half" }).boundingBox())!.width > 100);

    // a tag that would take what follows it for its own, or all of the page
    file("A page has a <title> of its own.\n\n<b>Bold</b> it is.\n");
    await open("/next/pane/pay/file/README.md");
    await see(box.getByText("A page has a <title> of its own."));
    await see(box.locator("b", { hasText: "Bold" }));
    file('<div title="open>\n\nThe end of it.\n');
    await open("/next/pane/pay/file/README.md");
    await see(box.getByText("The end of it."));
    await see(box.getByText('<div title="open>'));
    file('Run `ovis` add <name>, it gives a Promise<void>.\n\n<a href="https://x.example">\n\nSee [the docs](docs/a.md). <img src="https://x.example/py.svg" width="16" alt="Python">\n\nNever put\n<script> tags there.\n\nThe last of it.\n');
    await open("/next/pane/pay/file/README.md");
    await see(box.getByText("add <name>, it gives a Promise<void>."));
    await see(box.getByText("The last of it."));
    ok((await box.getByRole("link", { name: "the docs" }).getAttribute("href"))!.includes("/file/"));
    ok((await box.getByRole("link", { name: "Python" }).boundingBox())!.width > 40);
    deepEqual(away, []);
    // in a chat they are what the words are about
    pc.chats.set("pay", talk({ type: "text", text: "Put <b>it</b> in\n\n<details>\n\nthere" }));
    await open("/next/pane/pay");
    await see(page.getByText("Put <b>it</b> in"));
    await see(page.getByText("<details>"));
  } },

  "a file by its address is the one that was asked for, though its pane goes to another folder before the box is here": { size: { width: 1280, height: 780 }, async walk({ page, pc, open }) {
    pc.files.set("/home/me/shop/README.md", "the first folder").set("/home/me/shop/src/README.md", "the second folder");
    const known = pc.entities.get("pane:pay") as Pane, give = pc.hold(/\/boxes-/), asked = page.waitForRequest(/\/boxes-/);
    await open("/next/pane/pay/file/README.md");
    await asked;
    await Bun.sleep(300);
    pc.put({ ...known, folder: "/home/me/shop/src" });
    await Bun.sleep(300);
    give();
    await see(page.getByText("the first folder"));
    equal(await page.getByText("the second folder").count(), 0);
  } },

  "an edit stays with its file: the pane goes to another folder, and a second box on it saves first": { async walk({ page, pc, open }) {
    const path = "/home/me/shop/README.md", below = "/home/me/shop/src/README.md", text = pc.files.get(path)!, field = page.getByRole("textbox", { name: "README.md" });
    const known = pc.entities.get("pane:pay") as Pane;
    pc.files.set(below, text);
    pc.put({ ...known, folder: "/home/me/shop/src" });
    await open("/next/pane/pay/file/README.md");
    await page.getByRole("button", { name: "Edit" }).tap();
    await field.fill("mine");
    pc.put(known);
    // the box tells the folder of its file once that is another than the pane's
    await see(page.locator("header").getByText(/^\d+ B · src$/));
    // what was not finished meanwhile is no reason to close it
    const sent = Promise.withResolvers<void>();
    pc.saving = sent.promise;
    await page.getByRole("button", { name: "Save" }).tap();
    page.once("dialog", (asked) => void asked.accept());
    await page.getByRole("button", { name: "Cancel" }).tap();
    await page.getByRole("button", { name: "Edit" }).tap();
    await field.fill("mine, again");
    sent.resolve();
    await Bun.sleep(300);
    equal(await field.inputValue(), "mine, again");
    deepEqual([pc.files.get(below), pc.files.get(path)], ["mine", text]);

    await page.setViewportSize({ width: 1280, height: 800 });
    const boxes = page.locator("[data-box]:not([hidden])"), at = (line: string): string => `/next/pane/pay/file/${encodeURIComponent(path + line)}`;
    await see(boxes);
    await open(at(""));
    await page.getByRole("button", { name: "Keep it here" }).click();
    await boxes.getByRole("button", { name: "Edit" }).click();
    // the other file of that name, which somebody still writes in, has kept its tab
    await field.nth(1).fill("first");
    await written(page);
    await open(at("#L1"));
    await field.nth(1).fill("second");
    await written(page);
    await boxes.first().getByRole("button", { name: "Save" }).click();
    await see(boxes.first().getByRole("button", { name: "Edit" }));
    equal(pc.files.get(path), "first");
    await page.reload();
    await until(async () => await field.last().inputValue() === "second");
  } },

  "a file that is not there is named, and looked for again": { size: { width: 360, height: 780 }, async walk({ page, pc, open }) {
    const gone = `/home/me/shop/${"a/long/way/".repeat(6)}gone.ts`;
    const none = page.getByRole("alert").filter({ hasText: "There is no such file." }), again = page.getByRole("button", { name: "Try again" });
    for (const width of [360, 1280]) {
      await page.setViewportSize({ width, height: 780 });
      pc.files.delete(gone);
      // on a PC, a late boxes chunk must not let the box slide in from outside the window after the pane has already stood at full width
      const hold = width > 768 ? pc.hold(/\/boxes-/) : null;
      if (hold) {
        await page.addInitScript(`{ const own = Element.prototype.animate; Element.prototype.animate = function (...given) { const move = own.apply(this, given); if (this.hasAttribute("data-box")) move.pause(); return move; }; }`);
        void page.waitForRequest(/\/boxes-/).then(() => setTimeout(hold, 200));
      }
      await open(`/next/pane/pay/file/${encodeURIComponent(gone)}`);
      await see(none.getByText(gone));
      // the words themselves: a path in one line leaves the box as wide as it was
      ok(await none.evaluate((words) => { const all = document.createRange(); all.selectNodeContents(words); const { left, right } = all.getBoundingClientRect(); return left >= 0 && right <= innerWidth; }));
      ok(await inView(again));
      // still nothing there: it is looked for, and says so once more
      await Promise.all([page.waitForRequest((request) => request.url().includes("/v1/files?")), tap(again)]);
      await see(none.getByText(gone));
      // in a low window, as in a box of three, one can still get to it
      await page.setViewportSize({ width, height: 200 });
      await again.scrollIntoViewIfNeeded();
      ok(await inView(again));
      await page.setViewportSize({ width, height: 780 });
      pc.files.set(gone, "it is back");
      await tap(again);
      await see(page.getByText("it is back"));
    }
  } },

  "a line past the end of a file is told": { size: { width: 360, height: 780 }, async walk({ page, pc, open }) {
    const short = "/home/me/shop/src/short.ts", at = (line: number): string => `/next/pane/pay/file/${encodeURIComponent(`${short}#L${line}`)}`;
    pc.files.set(short, "const a = 1;\n".repeat(24));
    for (const width of [360, 1280]) {
      await page.setViewportSize({ width, height: 780 });
      await open(at(999));
      await see(page.getByText("This file has 24 lines; there is no line 999."));
      await see(page.locator('[data-n="24"]'));
      await open(at(24));
      await see(page.locator('[data-n="24"]'));
      equal(await page.getByText("there is no line").count(), 0);
    }
  } },

  "a folded line longer than its view opens at its beginning": { size: { width: 360, height: 420 }, async walk({ page, pc, open }) {
    const notes = "/home/me/shop/notes.txt", long = `START_HERE ${"longword ".repeat(300)}END_HERE`;
    const lines = [...Array.from({ length: 39 }, (_, i) => `row ${i + 1}`), long, ...Array.from({ length: 210 }, (_, i) => `row ${i + 41}`), long];
    pc.files.set(notes, `${lines.join("\n")}\n`);
    const at = (line: number): string => `/next/pane/pay/file/${encodeURIComponent(`${notes}#L${line}`)}`;
    const place = (line: number) => page.locator("pre.lines").evaluate((box, n) => {
      const row = box.querySelector<HTMLElement>(`[data-n="${n}"]`)!, b = box.getBoundingClientRect(), r = row.getBoundingClientRect();
      return { top: r.top - b.top, height: r.height, box: box.clientHeight };
    }, line);
    // both on the first part and on a later part behind content-visibility: auto
    for (const line of [40, 251]) {
      await open(at(line));
      await see(page.locator(`[data-n="${line}"]`));
      await until(async () => { const p = await place(line); return p.height > p.box && p.top >= -2 && p.top <= 24; }).catch(async () => {
        const p = await place(line);
        ok(false, `line ${line}: top=${p.top} height=${p.height} box=${p.box}`);
      });
    }
    // a short line still opens near the middle of the box
    await open(at(100));
    await see(page.locator('[data-n="100"]'));
    await until(async () => { const p = await place(100); return p.top > p.box / 4 && p.top < p.box * 3 / 4; });
  } },

  "code in C#, PHP, Ruby, Scala, Dart, Groovy and PowerShell has its colours in the chat, in a file and in what changed": { size: { width: 360, height: 780 }, walk: colours },
  "code in C#, PHP, Ruby, Scala, Dart, Groovy and PowerShell has its colours in the chat, in a file and in what changed, also on a PC": { size: { width: 1280, height: 780 }, walk: colours },

  "what changed: each file with what Git says of it, and a link in a text on the PC opens its file": { async walk({ page, open }) {
    await open("/next/pane/pay/changes");
    await see(page.getByRole("heading", { name: /Changed files 3/ }));
    await page.getByRole("button", { name: /payments\.ts/ }).tap();
    await see(page.locator('[data-s="+"]').getByText("if (cached) return cached.response;"));
    await page.getByRole("link", { name: "Back", exact: true }).tap();
    await page.getByRole("button", { name: "More" }).tap();
    await page.getByText("Files", { exact: true }).tap();
    await page.getByRole("link", { name: "README.md" }).tap();
    await page.getByRole("link", { name: "처음 답" }).tap();
    await see(page.getByText("const KEEP_MS"));
  } },

  "in an app that reaches the PC its own way, all that is asked of a PC and every screen goes that way": { async walk({ page, pc, pcs, open }) {
    const past: string[] = [], asked: string[] = [];
    page.on("request", (request) => {
      const { pathname, search } = new URL(request.url());
      asked.push(pathname);
      if (/\/(?:v1|api|sw\.js)(?:\/|$)/.test(pathname) && !search.includes("handed")) past.push(pathname);
    });
    await page.addInitScript(`{
      const handed = (url, init) => fetch(url + (url.includes("?") ? "&" : "?") + "handed", init), told = globalThis.told = [];
      globalThis.ovisWay = {
        home: "/next/app/#", served: false, fetch: handed, openSocket: () => { throw new Error("none here"); },
        address: async (url, over) => { if (told.push("address " + url) === 1) throw new Error("no way just now"); const made = URL.createObjectURL(await (await handed(url)).blob()); over.addEventListener("abort", () => URL.revokeObjectURL(made)); return made; },
        openAlone: (url) => { told.push("alone " + url); }, download: async (url) => { told.push("download " + url); return null; }, today: (pc = "", pane = "") => "/today" + pc + "/" + pane,
      };
    }`);
    pc.files.set("/home/me/shop/logo.svg", '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"/>');
    const before = "data:text/html,before";
    await page.goto(before);
    await open("/next/app/");
    await page.getByRole("link", { name: /^landing/ }).tap();
    await page.getByRole("link", { name: /^Back/ }).tap();
    await until(() => !page.url().includes("/pane/"));
    // that is the list the app began with, and no second one: one step back from it is out of the app
    await page.goBack();
    equal(page.url(), before);
    await page.goForward();
    await page.getByRole("link", { name: /^landing/ }).tap();
    await write(page, "이어서 해줘");
    // that folder is on another PC
    await until(() => [...pcs.values()].some((other) => other !== pc && other.typed.length === 1));
    await open("/next/app/#/pane/pay");
    await page.reload();
    await tap(option(page, 1));
    await gone(card(page));
    equal(pc.typed.length, 1);
    const links = await page.evaluate<string[]>(`[...document.querySelectorAll("a[href^='/']")].map((link) => link.getAttribute("href"))`);
    deepEqual(links.filter((link) => !/^\/(?:next\/app\/#|today)\//.test(link)), []);
    await page.getByRole("button", { name: "More" }).tap();
    await page.getByText("Files", { exact: true }).tap();
    await page.getByRole("link", { name: "logo.svg" }).tap();
    // a picture there was no way to comes with the connection
    await see(page.locator("main").getByText("No connection"));
    pc.cut();
    await until(() => page.evaluate<boolean>(`document.querySelector("img[alt='logo.svg']")?.naturalWidth === 40`));
    for (const name of ["Open in a tab of its own", "Download"]) {
      await page.getByRole("button", { name: "More" }).tap();
      await page.getByText(name, { exact: true }).tap();
    }
    await until(() => page.evaluate<boolean>("told.filter((one) => !one.startsWith('address ')).length === 2"));
    // for the picture it may be asked once more, as the connection comes back
    ok(await page.evaluate<number>("told.length") <= 5);
    // the way back leads out of the file and not past it
    await page.getByRole("link", { name: "Back", exact: true }).tap();
    await see(page.getByRole("link", { name: "README.md" }));
    // what panes and files are called stays behind the hash
    deepEqual([past, asked.filter((path) => /pane|\.svg/.test(path) && !/\/v1\/|^\/next\/assets\//.test(path))], [[], []]);
  } },

  "a device that reaches several PCs by itself shows each once and by the name it has for it, and asks the one that is meant": { async walk({ page, pc, pcs, open }) {
    const own = pc.entities.get("pc") as Pc;
    // the page's PC passes on to the Mac mini as well, and alone to the other
    pc.put({ ...own, server: "s-own", others: [{ id: "mini", name: "맥미니", server: "s-mini" }, { id: "hatch", name: "호스트해치", server: "s-hatch" }] });
    // what this device does not know of it yet, it says itself
    const mini = pcs.get("mini")!;
    mini.put({ ...mini.entities.get("pc") as Pc, server: "s-mini" });
    await page.addInitScript(`{
      const list = (mini) => [{ address: "/pc/own", id: null, name: "Desk", server: "s-own" }, { address: "/pc/mini", id: "phone-mini", name: mini }];
      let now = list("Kitchen"), changed = [];
      globalThis.rename = (mini) => { now = list(mini); for (const one of changed) one(); };
      globalThis.ovisWay = {
        home: "/next/app/#", served: false, page: null, openSocket: () => { throw new Error("none here"); },
        // the PC of the page is asked at no address, as an Ovis serves it
        fetch: async (url, init) => sessionStorage.closed && url.startsWith("/pc/mini/") ? new Response("{}", { status: 503 }) : fetch(url.replace(/^\\/pc\\/own/, ""), init),
        openAlone: () => {}, today: () => "/today", pcs: { list: () => now, follow: (one) => { changed.push(one); } },
      };
    }`);
    await open("/next/app/");
    const names = (): Promise<string[]> => page.evaluate<string[]>(`["Desk", "Kitchen", "Attic", "맥미니", "호스트해치", "쓰래드리퍼"].filter((name) => [...document.querySelectorAll("button, h2, h3, span")].some((at) => at.childElementCount === 0 && at.textContent.trim() === name))`);
    await see(page.getByRole("link", { name: /^cli-tools/ }));
    await see(page.getByRole("link", { name: /^landing/ }));
    await until(async () => (await names()).join() === "Desk,Kitchen,호스트해치");
    equal(await page.getByRole("link", { name: /^cli-tools/ }).count(), 1);
    await page.evaluate("rename('Attic')");
    await see(page.getByText("Attic", { exact: true }));
    await page.getByRole("link", { name: /^cli-tools/ }).tap();
    await write(page, "이어서 해줘");
    await until(() => mini.typed.length === 1);
    equal(pc.typed.length, 0);
    // and it alone tells what its agent writes
    await until(() => mini.seen.join() === "|flag");
    mini.writes("flag", "From the attic");
    await see(page.getByText("From the attic"));
    deepEqual(pc.seen, []);
    // what was kept of it says later on which PC it is
    await until(() => page.evaluate<boolean>(`new Promise((done) => { indexedDB.open("ovis-next").onsuccess = ({ target }) => {
      const [store] = target.result.objectStoreNames, asked = target.result.transaction(store).objectStore(store).getKey("pc:/pc/mini");
      asked.onsuccess = () => { target.result.close(); done(asked.result !== undefined); };
    }; })`));
    // its own way is gone. The list shows it by that all the same, and an address through the page's PC still opens it
    await page.evaluate("sessionStorage.closed = '1'");
    pcs.get("mini")!.cut();
    await open("/next/app/");
    await see(page.getByText("Kitchen", { exact: true }));
    await see(page.getByRole("link", { name: /^landing/ }));
    await until(async () => (await names()).join() === "Desk,Kitchen,호스트해치");
    await open("/next/app/#/pc/own/pc/mini/pane/flag");
    await write(page, "다른 길로");
    await until(() => pcs.get("mini")!.typed.length === 2);
    equal(pc.typed.length, 0);
  } },

  "on an origin of several PCs, what waits for an agent of one goes to no pane of another that is called the same": { async walk({ page, pc, pcs, open }) {
    pc.put({ ...pcs.get("hatch")!.entities.get("pane:copy") as Pane, title: "책상의 문구" });
    await page.addInitScript(`{
      const list = [{ address: "/pc/own", id: null, name: "Desk" }];
      globalThis.ovisWay = {
        home: "/next/app/#", served: false, page: "own", fetch: (url, init) => fetch(url.replace(/^\\/pc\\/own/, ""), init), openSocket: () => { throw new Error("none here"); },
        openAlone: () => {}, today: () => "/today", pcs: { list: () => list, follow: () => {} },
      };
      if (!localStorage.seeded) {
        localStorage.seeded = "1";
        for (const [of, comment] of [["copy", "of some page"], ["remote:own:copy", "for the desk"], ["remote:hatch:copy", "for the hatch"]])
          localStorage["ovis:reply-comments:" + of] = JSON.stringify([{ id: of, quote: "a word", comment }]);
        for (const pc of ["own", "hatch"]) localStorage["ovis:pane-lifetime:" + pc] = "first";
      }
    }`);
    for (const [at, to, said] of [["/pc/own/pc/hatch", pcs.get("hatch")!, "for the hatch"], ["/pc/own", pc, "for the desk"]] as const) {
      await open("/next/app/");
      await open(`/next/app/#${at}/pane/copy`);
      await see(page.getByRole("button", { name: /1 comment / }));
      await write(page, "이것도");
      await until(() => to.typed.length === 1);
      deepEqual(["of some page", "for the desk", "for the hatch"].filter((words) => to.typed[0]!.includes(words)), [said]);
    }
  } },

  "a file the chat names opens beside it on a PC, and on a phone in its place": { async walk({ page, open }) {
    await open("/next/pane/pay");
    const chat = page.getByRole("log"), named = chat.getByRole("link", { name: "idempotency.ts" });
    await see(named);
    await show(named);
    await tap(named);
    await see(page.getByText('import { db } from "./db";'));
    await page.getByRole("link", { name: "Back", exact: true }).click();
    await see(named);
    await page.setViewportSize({ width: 1280, height: 800 });
    await see(named);
    await show(named);
    await tap(named);
    await see(page.locator("[data-box]").getByText('import { db } from "./db";'));
    await see(named);
  } },
  "a file that an agent named without its folders opens where it is, and of several somebody chooses": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    for (const path of ["src/orders/refund.ts", "web/total.ts", "api/total.ts", "문서/정산.md".normalize("NFD"), "archive/old.md"]) pc.files.set(`/home/me/shop/${path}`, `// this is ${path.normalize("NFC")}\n// and more\n`);
    pc.files.set("/home/me/shop/web/shots/first.svg", "<svg xmlns='http://www.w3.org/2000/svg' width='40' height='30'/>");
    // a text in a folder names files from there, or as the agent does elsewhere
    pc.files.set("/home/me/shop/docs/plan.md", "Begin with `refund.ts`.");
    pc.writes("pay", "It is in `refund.ts:2` and `total.ts`, the talk in [the notes](문서/정산.md), the way in `docs/plan.md`, and `/home/me/shop/old.md` is gone.\n\n![The page](first.svg)");
    const chat = page.getByRole("log"), box = page.locator(".box"), back = page.getByRole("link", { name: "Back", exact: true }), named = (name: string): Locator => chat.getByRole("link", { name });
    await open("/next/pane/pay/chat");
    // a picture shows itself
    await until(() => chat.getByRole("button", { name: "The page" }).locator("img").evaluate((picture) => (picture as unknown as { naturalWidth: number }).naturalWidth === 40));
    await tap(named("refund.ts"));
    await see(box.getByText("// this is src/orders/refund.ts"));
    await see(box.getByText(/^\d+ B · src\/orders$/));
    ok(decodeURIComponent(page.url()).endsWith("/file//home/me/shop/src/orders/refund.ts#L2"));
    // back is the chat, and not the place where nothing was
    await tap(back);
    await tap(named("the notes"));
    await see(box.getByText("this is 문서/정산.md"));
    await tap(back);
    await tap(named("total.ts"));
    await see(box.getByText("Several files are named total.ts:"));
    await tap(box.getByRole("button", { name: "web/total.ts" }));
    await see(box.getByText("// this is web/total.ts"));
    await see(box.getByRole("button", { name: "Edit" }));
    await tap(back);
    await tap(named("docs/plan.md"));
    await tap(box.getByRole("link", { name: "refund.ts" }));
    await see(box.getByText("// this is src/orders/refund.ts"));
    await page.goBack();
    await see(box.getByText("Begin with"));
    await page.goBack();
    // one whose whole path is told is that one or none
    await tap(named("old.md"));
    await see(box.getByText("There is no such file."));
    await tap(back);
    // of very many it tells some
    for (let n = 0; n < 11; n++) pc.files.set(`/home/me/shop/old/${n}/refund.ts`, "");
    await tap(named("refund.ts"));
    await see(box.getByText("There are more."));
  } },

  "a folder that an agent named without the ones above it opens where it is, and of several somebody chooses": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    for (const path of ["src/orders/refund.ts", "web/shots/first.svg", "api/shots/second.svg"]) pc.files.set(`/home/me/shop/${path}`, "");
    pc.writes("pay", "All of it lies in `orders/`, the pictures in `shots/`.");
    const chat = page.getByRole("log"), box = page.locator(".box");
    await open("/next/pane/pay/chat");
    await tap(chat.getByRole("link", { name: "orders/" }));
    await see(box.getByRole("link", { name: "refund.ts" }));
    ok(decodeURIComponent(page.url()).includes("/file//home/me/shop/src/orders"));
    await tap(page.getByRole("link", { name: "Back", exact: true }));
    await tap(chat.getByRole("link", { name: "shots/" }));
    await see(box.getByText("Several folders are named shots:"));
    await tap(box.getByRole("button", { name: "web/shots" }));
    await see(box.getByRole("link", { name: "first.svg" }));
  } },

  "a file found by its short name is one box however often it is pressed, and no other takes its place while it is away": { size: { width: 1280, height: 800 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const root = "/home/me/shop/notes.md", other = "/home/me/shop/docs/notes.md", deep = "/home/me/shop/src/orders/refund.ts";
    for (const path of [root, other, deep]) pc.files.set(path, `this is ${path}`);
    pc.writes("pay", "See `refund.ts` and `notes.md`.");
    await open("/next/pane/pay/chat");
    const chat = page.getByRole("log"), boxes = page.locator("[data-box]:not([hidden])"), refund = chat.getByRole("link", { name: "refund.ts" }), notes = chat.getByRole("link", { name: "notes.md" });
    for (let n = 0; n < 2; n++) { await tap(refund); await see(boxes.getByText(`this is ${deep}`)); await Bun.sleep(200); }
    deepEqual([await boxes.count(), await boxes.getByRole("button", { name: "Back" }).count()], [1, 0]);
    await tap(boxes.getByRole("button", { name: "Keep it here" }));
    await tap(refund);
    await Bun.sleep(500);
    equal(await boxes.count(), 1);
    await see(boxes.getByText(`this is ${deep}`));
    // the one that stands where it says is meant, and what somebody writes there stays in sight while it is away
    await tap(notes);
    const second = boxes.nth(1), field = second.getByRole("textbox", { name: "notes.md" });
    await see(second.getByText(`this is ${root}`));
    // the box is that file's, also after the page was loaded anew
    pc.files.delete(root);
    pc.change("pay", { status: "working" });
    await see(second.getByText("There is no such file."));
    await page.reload();
    await see(second.getByText("There is no such file."));
    // pressed again it is looked for
    await tap(notes);
    await see(second.getByText(`this is ${other}`));
    pc.files.set(root, `this is ${root}`);
    await tap(notes);
    await see(second.getByText(`this is ${root}`));
    await tap(second.getByRole("button", { name: "Edit" }));
    await field.fill("mine");
    await written(page);
    pc.files.delete(root);
    pc.change("pay", { status: "idle" });
    await see(second.getByText("There is no such file."));
    await tap(notes);
    await Bun.sleep(300);
    equal(await second.getByText(other).count(), 0);
    pc.files.set(root, `this is ${root}`);
    pc.change("pay", { status: "working" });
    await until(async () => await field.inputValue() === "mine");
  } },
  "boxes beside a pane on a PC: each file has a tab, a pinned one a place of its own, and all stand there after a reload": { size: { width: 1280, height: 800 }, async walk({ page, open }) {
    const boxes = page.locator("[data-box]:not([hidden])"), names = () => boxes.locator("h2 > span").allTextContents(), stand = (...wanted: string[]) => until(async () => String(await names()) === String(wanted));
    const tabs = boxes.getByRole("navigation", { name: "Open files" }), files = (...wanted: string[]) => until(async () => String(await tabs.locator("button:not([aria-label])").allTextContents()) === String(wanted)), tab = (name: string) => tabs.getByRole("button", { name, exact: true });
    const openChanges = async (): Promise<void> => { await page.locator("main > header").getByRole("button", { name: "More", exact: true }).click(); await page.getByRole("menuitem", { name: /^Changed files/ }).click(); };
    using served = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("<h1>Payments</h1><input aria-label=note>", { headers: { "content-type": "text/html" } }) });
    await open("/next/pane/pay");
    await page.getByRole("link", { name: "Files", exact: true }).click();
    // a single one needs no tabs
    await stand("shop");
    equal(await tabs.count(), 0);
    await boxes.getByRole("link", { name: "README.md" }).click();
    await stand("README.md");
    await files("shop", "README.md");
    ok(page.url().endsWith("/next/pane/pay"));
    // pinned it stands beside the others, and what is opened from it is one of them
    await boxes.getByRole("button", { name: "Keep it here" }).click();
    await stand("shop", "README.md");
    await boxes.getByRole("link", { name: "처음 답" }).click();
    await stand("README.md", "idempotency.ts");
    await openChanges();
    await stand("README.md", "Changed files 3");
    await files("shop", "idempotency.ts", "Changes");
    // from one to the other nothing is lost
    await tab("idempotency.ts").click();
    await stand("README.md", "idempotency.ts");
    await boxes.nth(1).getByRole("button", { name: "Edit" }).click();
    await boxes.getByRole("textbox", { name: "idempotency.ts" }).fill("half a thought");
    await openChanges();
    await stand("README.md", "Changed files 3");
    await tab("idempotency.ts").click();
    equal(await boxes.getByRole("textbox", { name: "idempotency.ts" }).inputValue(), "half a thought");
    // the one that was looked at before comes once this one is closed
    await tabs.getByRole("button", { name: "Close idempotency.ts" }).click();
    await stand("README.md", "Changed files 3");
    await tabs.getByRole("button", { name: "Close shop" }).click();
    await until(async () => await tabs.count() === 0);
    // a page the PC serves, which is not loaded anew because another box closes
    await page.getByRole("button", { name: "More" }).first().click();
    await page.getByText("Web page").click();
    await page.getByRole("textbox", { name: "Address on this PC" }).fill(String(served.port));
    await page.keyboard.press("Enter");
    const frame = page.frameLocator("iframe");
    await frame.getByRole("textbox", { name: "note" }).fill("kept");
    await boxes.nth(1).getByRole("button", { name: "Close", exact: true }).click();
    equal(await frame.getByRole("textbox", { name: "note" }).inputValue(), "kept");
    await stand("README.md", `localhost:${served.port}`);
    // their edge follows the mouse over the page too, which would keep the mouse for itself
    const width = async (): Promise<number> => Math.round((await boxes.first().boundingBox())!.width), before = await width(), edge = (await page.getByRole("separator", { name: /^Width of the boxes/ }).boundingBox())!;
    await page.mouse.move(edge.x, 700);
    await page.mouse.down();
    await page.mouse.move(edge.x + 40, 700);
    await page.mouse.move(edge.x + 90, 700);
    await page.mouse.up();
    await until(async () => await width() === before - 90);
    await page.reload();
    await see(frame.getByRole("heading", { name: "Payments" }));
    await stand("README.md", `localhost:${served.port}`);
    equal(await width(), before - 90);
    // each pane opens its own changes box from More, and pressing it again leaves it open
    await openChanges();
    await page.locator("main > header").getByRole("link", { name: "내보내기 버튼" }).click();
    await openChanges();
    await stand("README.md", `localhost:${served.port}`, "Changed files 3");
    await files("Changes", "Changes");
    await openChanges();
    await files("Changes", "Changes");
    // after a reload the tabs are there, and one of them is read once somebody looks at it
    await page.reload();
    await files("Changes", "Changes");
    await tabs.getByRole("button", { name: "Changes", exact: true }).first().click();
    await stand("README.md", `localhost:${served.port}`, "Changed files 3");
    for (const left of [1, 0]) { await boxes.nth(2).getByRole("button", { name: "Close", exact: true }).click(); await until(async () => await page.locator("[data-box] h2", { hasText: "Changed files" }).count() === left); }
    await stand("README.md", `localhost:${served.port}`);
    // the list of the files that stands there already becomes that of the documents, where what changed leads to those
    await page.locator("main > header").getByRole("link", { name: "Files", exact: true }).click();
    const list = boxes.filter({ has: page.locator("h2", { hasText: "shop" }) }), face = (name: string) => list.getByRole("button", { name, exact: true });
    await list.getByRole("button", { name: "Keep it here" }).click();
    equal(await face("Files").getAttribute("aria-pressed"), "true");
    await openChanges();
    await boxes.getByRole("link", { name: "Documents", exact: true }).click();
    await until(async () => await face("Documents").getAttribute("aria-pressed") === "true");
  } },

  "what changed: also what is staged and what lies between two commits, without the tests, found, copied and side by side": { size: { width: 1700, height: 900 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1", "tab:export-tab");
    const box = page.locator("[data-box]"), button = (name: string | RegExp): Locator => box.getByRole("button", { name, exact: typeof name === "string" }), all = pc.changes!;
    pc.changes = { ...all, files: [...all.files, { path: "tests/payments.test.ts", was: null, what: "changed", added: 1, removed: 1, now: "t1" }] };
    pc.files.set("/home/me/shop/src/lib/idempotency.ts", "export const one = 1;\r\nexport const two = 2;\r\n");
    await page.addInitScript("navigator.clipboard.writeText = async (text) => { globalThis.copied = text; };");
    await open("/next/pane/pay");
    await page.locator("main > header").getByRole("button", { name: "More", exact: true }).click();
    await page.getByRole("menuitem", { name: /^Changed files/ }).click();
    await see(box.getByRole("heading", { name: /^Changed files 4/ }));
    await see(box.getByText("feat/idempotency", { exact: true }));
    // the files stand under their folders
    await button(/^routes 2$/).click();
    await gone(button("src/routes/payments.ts"));
    await button("Open all folders").click();
    await see(button("src/routes/payments.ts"));
    await button("Hide test files").click();
    await see(box.getByRole("heading", { name: /^Changed files 3/ }));
    await see(box.getByText("1 test file hidden"));
    equal(await button("tests/payments.test.ts").count(), 0);
    // what is looked for is shown, one after the other
    await button("src/routes/payments.ts").click();
    await box.locator(".lines").focus();
    await page.keyboard.press("Control+f");
    await page.keyboard.type("cached");
    await see(box.getByText(/^1 of \d$/));
    equal(await box.locator("[data-mark] mark").textContent(), "cached");
    await page.keyboard.press("Enter");
    await see(box.getByText(/^2 of \d$/));
    await page.keyboard.press("Escape");
    equal(await box.getByRole("search").count(), 0);
    await button("Copy patch").click();
    await until(async () => await page.evaluate("globalThis.copied") === pc.patches.get("src/routes/payments.ts"));
    // of a new file with the ends its lines have on the PC, which nobody sees
    await button("src/lib/idempotency.ts").click();
    await see(box.getByText("export const two"));
    await button("Copy patch").click();
    await until(async () => (await page.evaluate<string>("globalThis.copied")).endsWith("@@ -0,0 +1,2 @@\n+export const one = 1;\r\n+export const two = 2;\r\n"));
    await button("src/routes/payments.ts").click();
    // what went stands left of what came, with the numbers of then and now
    await page.getByRole("separator", { name: /^Width of the boxes/ }).press("ArrowLeft");
    await button("Side by side").click();
    const [was, now] = [await box.locator('.beside [data-s="-"]').first().boundingBox(), await box.locator('.beside [data-s="+"]').first().boundingBox()];
    ok(was!.x + was!.width <= now!.x + 1);
    await see(box.locator("[data-old]").first());
    await page.reload();
    await see(box.locator(".beside").first());
    // an older PC would answer with the files as they are
    await button("Staged").click();
    await see(box.getByText("The Ovis on this PC is too old to compare these. Update it there first."));
    pc.compared.set("staged", { ...all, to: "staged", files: [all.files[1]!] });
    await button("Read the list again").click();
    await see(box.getByRole("heading", { name: /^Changed files 1/ }));
    pc.compared.set("commits HEAD~2", { ...all, to: "77aa", files: all.files.slice(1) });
    await button("Commits").click();
    await box.getByRole("textbox", { name: "From commit" }).fill("HEAD~2");
    await page.keyboard.press("Enter");
    await see(box.getByRole("heading", { name: /^Changed files 2/ }));
  } },

  "what is looked for in the changed lines is in sight beside a phone's keyboard": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open("/next/pane/pay/changes");
    const button = (name: string): Locator => page.getByRole("button", { name, exact: true }), files = page.getByRole("list", { name: "Changed files" });
    await button("src/routes/payments.ts").tap();
    await button("Find in these lines").tap();
    // what the keyboard of an iPhone leaves of the page
    await page.setViewportSize({ width: 390, height: 411 });
    await page.keyboard.type("cached");
    await see(page.getByText(/^1 of \d$/));
    const [lines, found] = [await page.locator(".lines").boundingBox(), await page.locator("[data-mark] mark").boundingBox()];
    ok(lines!.height >= 100, `${lines!.height} px for the lines`);
    ok(found!.y >= lines!.y && found!.y + found!.height <= lines!.y + lines!.height);
    // one tap picks a line at the lower edge, though the field loses the keyboard by it
    await page.touchscreen.tap(lines!.x + lines!.width / 2, lines!.y + lines!.height - 12);
    await see(button("Add a note"));
    ok(await button("Add a note").isEnabled());
    await page.setViewportSize({ width: 390, height: 844 });
    await button("Close the search").tap();
    await see(files);
  } },

  "files: the documents alone, how large each is, the folder above and that of the person": { async walk({ page, pc, open }) {
    pc.files.set("/home/me/shop/docs/refunds.md", "# Refunds");
    pc.files.set("/home/me/todo.md", "later");
    await open(`/next/pane/pay/file/${encodeURIComponent("/home/me/shop")}`);
    await see(page.getByRole("link", { name: /^README\.md ?\d+ B$/ }));
    await page.getByRole("button", { name: "Documents", exact: true }).tap();
    await see(page.getByRole("link", { name: /^refunds\.md/ }));
    equal(await page.getByRole("link", { name: /\.ts/ }).count(), 0);
    await page.getByRole("searchbox", { name: "Find a file by its name" }).fill("read");
    await gone(page.getByRole("link", { name: /^refunds\.md/ }));
    await see(page.getByRole("link", { name: /^README\.md/ }));
    // from what changed back to the documents, by the same row
    await page.getByRole("link", { name: "Changes", exact: true }).tap();
    await see(page.getByRole("heading", { name: /^Changed files 3/ }));
    await page.getByRole("link", { name: "Files", exact: true }).tap();
    await see(page.getByRole("button", { name: "src" }));
    await page.getByRole("link", { name: "Folder above" }).tap();
    await see(page.getByRole("link", { name: /^todo\.md/ }));
    await page.getByRole("link", { name: "Back", exact: true }).tap();
    await see(page.getByRole("button", { name: "src" }));
    await see(page.getByRole("link", { name: "Home folder" }));
  } },

  "a file is written in the colours it is read in, and each letter stands on its own": { async walk({ page, pc, open }) {
    const path = "/home/me/shop/src/long.ts", text = Array.from({ length: 300 }, (_, i) => `const line${i} = "${"가나 abc ".repeat(i % 7)}";`).join("\n");
    pc.files.set(path, text);
    await open(`/next/pane/pay/file/${encodeURIComponent(path)}`);
    await page.getByRole("button", { name: "Edit" }).tap();
    const field = page.getByRole("textbox", { name: "long.ts" }), drawn = field.locator("xpath=preceding-sibling::div");
    await see(drawn.locator(".c-kwd").first());
    // lines that go on below do so at the same letter in both: they are as high to the pixel
    const highs = (): Promise<[number, number]> => field.evaluate((field: HTMLTextAreaElement) => { const { height } = field.previousElementSibling!.getBoundingClientRect(); const own = field.style.height; field.style.height = "0"; const high = field.scrollHeight; field.style.height = own; return [Math.round(height), high] as [number, number]; });
    const [one, other] = await highs();
    ok(Math.abs(one - other) <= 1, `${one} ${other}`);
    await field.evaluate((field: HTMLTextAreaElement) => { field.focus(); field.setSelectionRange(field.value.length, field.value.length); });
    await page.keyboard.type("\nlet last = 1;");
    await until(async () => (await drawn.textContent())!.endsWith("\nlet last = 1;\n"));
    await until(async () => (await drawn.locator(".c-kwd").last().textContent()) === "let");
    // where somebody writes stays in sight
    ok(await field.evaluate((field) => { const box = field.parentElement!.parentElement!; return box.scrollHeight - box.scrollTop - box.clientHeight; }) < 30);
    // grown too long for its colours it shows its own letters, in the same field, and scrolls by itself; and has them again once it is short
    const looks = (): Promise<unknown> => field.evaluate((field: HTMLTextAreaElement) => [document.activeElement === field, getComputedStyle(field).webkitTextFillColor === getComputedStyle(field).color, field.scrollHeight > field.clientHeight + 1]);
    await field.fill(`${"word ".repeat(50)}\n`.repeat(260));
    await until(async () => await drawn.count() === 0);
    deepEqual(await looks(), [true, true, true]);
    await field.fill("let short = 1;");
    await see(drawn.locator(".c-kwd"));
    deepEqual(await looks(), [true, false, false]);
  } },

  "files on a PC: they share the room of their pane alone, a name can be typed at once, and what changed has a dot": { size: { width: 1440, height: 900 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1", "tab:export-tab");
    pc.put({ kind: "workspace", id: "checkout", name: "checkout-api", panes: ["pay", "export", "retry"], tabs: ["pay-tab", "retry-tab"] },
      { kind: "tab", id: "pay-tab", name: "Both", shape: { split: "right", share: 0.6, first: { pane: "pay" }, second: { pane: "export" } }, alone: null });
    await open("/next/pane/pay");
    const wide = async (what: Locator): Promise<number> => (await what.boundingBox())!.width, pane = (name: string): Locator => page.locator(`section[data-menu='pane:${name}']`), box = page.locator("[data-box]");
    await see(pane("export"));
    const [own, other] = [await wide(pane("pay")), await wide(pane("export"))], files = page.getByRole("link", { name: "Files", exact: true });
    await files.click();
    const find = box.getByRole("searchbox", { name: "Find a file by its name" }), stands = async (): Promise<void> => {
      ok(Math.abs(await wide(pane("export")) - other) < 1, "the other pane keeps its width");
      ok(Math.abs(await wide(pane("pay")) - own / 2) < 1 && Math.abs(await wide(box) - own / 2) < 1, "and its own shares with it");
    };
    await until(() => find.evaluate((field) => field === document.activeElement));
    await stands();
    // nor does it go to the other one with who works there
    await pane("export").getByRole("textbox").first().click();
    await page.waitForURL(/\/pane\/export(\/|$)/);
    await stands();
    // what is new and what changed, in the folders and among what was found
    await box.getByRole("button", { name: "src" }).click();
    await box.getByRole("button", { name: "lib" }).click();
    await see(box.getByRole("link", { name: "idempotency.ts" }).getByRole("img", { name: "New file" }));
    equal(await box.getByRole("link", { name: "README.md" }).getByRole("img").count(), 0);
    await find.fill("payments");
    await see(box.getByRole("link", { name: /payments\.ts/ }).getByRole("img", { name: "Changed since the last commit" }));
    await box.getByRole("button", { name: "Clear search" }).click();
    equal(await find.inputValue(), "");
    ok(await find.evaluate((field) => field === document.activeElement));
    await box.getByRole("link", { name: "README.md" }).click();
    await see(box.getByRole("heading", { name: /^README\.md ?\d+ B$/ }));
    // one that stands there from before takes the keys from nobody
    await box.getByRole("button", { name: "Close README.md" }).click();
    await page.reload();
    await see(find);
    equal(await find.evaluate((field) => field === document.activeElement), false);
  } },

  "a file that did not come while the PC is there is not said to have no connection": { async walk({ page, open }) {
    // in the page itself: what its worker asks for in Safari no route of Playwright meets
    await page.addInitScript(`{ const { fetch } = window; window.lost = true; window.fetch = (...of) => window.lost && /\\/v1\\/files/.test(of[0].url ?? of[0]) ? Promise.reject(new TypeError("Load failed")) : fetch(...of); }`);
    await open("/next/pane/pay/file/README.md");
    await see(page.getByText("This could not be read."));
    equal(await page.getByText("No connection").count(), 0);
    await page.evaluate("window.lost = false");
    await page.getByRole("button", { name: "Try again" }).tap();
    await see(page.getByRole("heading", { name: "checkout-api" }));
  } },

  "files: what is new in a folder that stands there has its dot, a file has the size it has on the PC, and a search that a cut ended says so": { async walk({ page, pc, open }) {
    const shop = "/home/me/shop", text = `${shop}/ends.txt`;
    pc.change("pay", { status: "idle" });
    pc.files.set(text, "old\r\n");
    pc.files.set(`${shop}/a\\b.txt`, "one");
    pc.changes = { ...pc.changes!, files: [...pc.changes!.files, { path: "a/b.txt", was: null, what: "changed", added: 1, removed: 1 }] };
    await page.addInitScript(`{ const { fetch } = window; window.fetch = (...of) => window.lost && /[?&]named=/.test(of[0].url ?? of[0]) ? Promise.reject(new TypeError("Load failed")) : fetch(...of); }`);
    await open(`/next/pane/pay/file/${encodeURIComponent(shop)}`);
    await see(page.getByRole("link", { name: "a\\b.txt" }));
    pc.files.set(`${shop}/built.txt`, "one");
    pc.changes = { ...pc.changes, files: [...pc.changes.files, { path: "built.txt", was: null, what: "new", added: null, removed: null }] };
    await see(page.getByRole("link", { name: "built.txt" }).getByRole("img", { name: "New file" }));
    // another file by that name on Linux
    equal(await page.getByRole("link", { name: "a\\b.txt" }).getByRole("img").count(), 0);
    // somebody else has saved the same words meanwhile, with other ends of the lines
    await page.getByRole("link", { name: "ends.txt" }).tap();
    await page.getByRole("button", { name: "Edit" }).tap();
    await page.getByRole("textbox", { name: "ends.txt" }).fill("new\n");
    pc.files.set(text, "new\n");
    await page.getByRole("button", { name: "Save" }).tap();
    await see(page.getByRole("button", { name: "Edit" }));
    await see(page.getByRole("heading", { name: /^ends\.txt ?4 B$/ }));
    await page.getByRole("link", { name: "Back", exact: true }).tap();
    // the request fails before anybody knows that the connection is gone
    await page.evaluate("window.lost = true");
    await page.getByRole("searchbox", { name: "Find a file by its name" }).fill("read");
    await see(page.getByText("This could not be read."));
    pc.off = true;
    pc.cut();
    await gone(page.getByText("This could not be read."));
    await see(page.getByText("No connection").first());
  } },

  "who followed links in the box of a web page gets out of it at once, and everything still leads somewhere": { async walk({ page, open }) {
    using served = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: ({ url }) => new Response(`<h1>${new URL(url).pathname}</h1><a href=/two>On</a><a href=/three>Further</a>`, { headers: { "content-type": "text/html" } }) });
    const frame = page.frameLocator("iframe"), chat = card(page), head = page.locator("main > header");
    await open("/next/pane/pay");
    await see(chat);
    for (const steps of [["On"], ["On", "Further"], ["Further", "On"]]) {
      // an older browser does not say which of the places are these screens' own
      if (steps[0] === "Further") await page.evaluate("Object.defineProperty(window, 'navigation', { value: undefined, configurable: true })");
      await tap(page.getByRole("button", { name: "More" }).first());
      await tap(page.getByText("Web page"));
      await page.getByRole("textbox", { name: "Address on this PC" }).fill(String(served.port));
      await page.keyboard.press("Enter");
      await see(frame.getByRole("heading", { name: "/", exact: true }));
      for (const step of steps) { await frame.getByRole("link", { name: step }).tap(); await see(frame.getByRole("heading", { name: step === "On" ? "/two" : "/three" })); }
      await tap(page.getByRole("link", { name: "Back", exact: true }));
      await see(chat);
    }
    await tap(head.getByRole("link", { name: /^Back/ }));
    await see(page.getByRole("heading", { name: "Agents" }).or(page.locator(".list")).first());
    ok(page.url().endsWith("/next/"));
  } },

  "a page the agent opened is told in one line over the message, which a press opens, and not again once somebody knows of it": { size: { width: 1400, height: 800 }, async walk({ page, pc, open }) {
    using served = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("<h1>Payments</h1>", { headers: { "content-type": "text/html" } }) });
    const url = `http://localhost:${served.port}/shop`, line = page.getByText("Opened a page"), link = page.getByRole("link", { name: `localhost:${served.port}/shop`, exact: true }), opens = (page: string): void => pc.change("export", { page: { url: page, at: Date.now() } });
    await open("/next/pane/export");
    await see(box(page));
    equal(await line.count(), 0);
    opens(url);
    await see(line);
    await link.click();
    await see(page.frameLocator("iframe").getByRole("heading", { name: "Payments" }));
    await until(async () => await line.count() === 0);
    await page.reload();
    await see(page.frameLocator("iframe").getByRole("heading", { name: "Payments" }));
    equal(await line.count(), 0);
    // it opened that page once more: a site goes to this device's own browser, and the line can be put away
    opens(url);
    await see(line);
    opens("https://example.com/docs");
    const site = page.getByRole("link", { name: "example.com/docs", exact: true });
    await see(site);
    deepEqual([await site.getAttribute("href"), await site.getAttribute("target"), await line.count()], ["https://example.com/docs", "_blank", 1]);
    await page.getByRole("button", { name: "Dismiss" }).click();
    await until(async () => await line.count() === 0);
    await page.context().route("https://example.com/**", (route) => route.fulfill({ contentType: "text/html", body: "<h1>Docs</h1>" }));
    opens("https://example.com/docs");
    const [tab] = await Promise.all([page.waitForEvent("popup"), site.click()]);
    await see(tab.getByRole("heading", { name: "Docs" }));
    await until(async () => await line.count() === 0);
    pc.change("export", { page: undefined });
  } },

  "an agent that uses a browser is told in one line, which leads to its pane in today's screens, where that is seen": { size: { width: 1000, height: 740 }, async walk({ page, pc, open }) {
    const line = page.getByText("Using a browser"), shows = page.getByRole("link", { name: "Show in the old Ovis" }), url = "http://localhost:5173/";
    // beside which pane it stands there the PC knows
    pc.change("export", { page: { url, at: 1, driven: "retry" } });
    await open("/next/pane/export");
    await see(line);
    const { pathname, searchParams } = new URL((await shows.getAttribute("href"))!, page.url());
    deepEqual([pathname, searchParams.get("machine"), searchParams.get("pane"), searchParams.get("view")], ["/", "local", "retry", "chat"]);
    // without room there for both the page itself is one press away, as one that was only opened
    for (const width of [979, 360]) {
      await page.setViewportSize({ width, height: 740 });
      await until(async () => await shows.count() === 0);
      await see(line);
      await see(page.getByRole("link", { name: "localhost:5173" }));
      equal(await page.evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
    }
    // whoever has looked at the page is still told that the agent uses it
    await page.getByRole("link", { name: "localhost:5173" }).click();
    await until(() => new URL(page.url()).pathname !== "/next/pane/export");
    await page.goBack();
    await see(line);
    // it is through with that: what it opened is told as before, and once that was put away the next browser is told again
    pc.change("export", { page: { url, at: 2 } });
    await see(page.getByText("Opened a page"));
    equal(await line.count(), 0);
    pc.change("export", { page: { url, at: 3, driven: "export" } });
    await see(line);
    await page.getByRole("button", { name: "Dismiss" }).click();
    await until(async () => await line.count() === 0);
    // nor is it news then that this page had been opened before
    pc.change("export", { page: { url, at: 2 } });
    await Bun.sleep(300);
    equal(await page.locator(".opened").count(), 0);
    pc.change("export", { page: { url, at: 4, driven: "export" } });
    await see(line);
    // one of three panes side by side has room for no more than the link, and the line can be put away there too
    pc.gone("question:q1", "tab:export-tab", "tab:retry-tab");
    pc.put({ kind: "workspace", id: "checkout", name: "checkout-api", panes: ["pay", "export", "retry"], tabs: ["pay-tab"] }, { kind: "tab", id: "pay-tab", name: "Three", shape: { split: "right", share: 0.34, first: { pane: "pay" }, second: { split: "right", share: 0.5, first: { pane: "export" }, second: { pane: "retry" } } }, alone: null });
    await page.setViewportSize({ width: 1000, height: 740 });
    const pane = page.getByRole("region", { name: "내보내기 버튼", exact: true }), away = pane.getByRole("button", { name: "Dismiss" });
    await see(pane);
    const right = async (what: Locator): Promise<number> => { const { x, width } = (await what.boundingBox())!; return x + width; };
    await until(async () => await right(away) <= await right(pane) && await right(pane.getByRole("link", { name: "Show in the old Ovis" })) <= await right(pane) - 36);
    await away.click();
    await until(async () => await line.count() === 0);
  } },

  "a device that may only look is led to no browser of an agent, which today's screens do not show it": { size: { width: 1280, height: 800 }, async walk({ page, pc, open }) {
    pc.watch = true;
    pc.change("export", { page: { url: "http://localhost:5173/", at: 1, driven: "export" } });
    await open("/next/pane/export");
    await see(page.getByText("Using a browser"));
    await see(page.getByRole("link", { name: "localhost:5173" }));
    equal(await page.getByRole("link", { name: "Show in the old Ovis" }).count(), 0);
  } },

  "what is left of the accounts: the short of it below the list, all of it on a press": { async walk({ page, pc, open }) {
    await open("/next/");
    const strip = page.getByRole("button", { name: /^Subscription usage/ }), usage = page.getByRole("dialog", { name: "Subscription usage" }), list = page.getByRole("dialog", { name: "Workspaces" });
    await see(strip.getByText("62%"));
    await strip.tap();
    await until(async () => await usage.getByRole("listitem").count() === 5);
    // an account that two PCs have is there once, with what was read last
    deepEqual(await usage.getByRole("listitem").evaluateAll((cards) => cards.map((card) => card.getAttribute("aria-label"))), ["Claude · sam@example.com", "Codex · sam@work.example", "Codex · sam@example.com", "Cursor · sam@example.com", "Antigravity · sam@example.com"]);
    const claude = usage.getByRole("listitem", { name: "Claude" }), agy = usage.getByRole("listitem", { name: "Antigravity" });
    equal(await claude.getByRole("meter", { name: "Weekly" }).getAttribute("aria-valuetext"), "39% left");
    await see(claude.getByText(/^2h 2[345]m$/));
    await see(claude.getByText("$12.19 / $15.39"));
    await claude.getByRole("button", { name: "Model limits" }).tap();
    equal(await claude.getByRole("meter", { name: "Sonnet" }).getAttribute("aria-valuetext"), "88% left");
    await see(agy.getByText("Sign-in expired. Open Antigravity to renew it."));
    // read before it started anew: nobody knows what is left of it now
    await see(agy.getByText("Reset since last read"));
    await usage.getByRole("button", { name: "Most left" }).tap();
    await until(async () => await usage.getByRole("listitem", { name: "Codex" }).first().getAttribute("aria-label") === "Codex · sam@example.com");
    await usage.getByRole("button", { name: "Remaining" }).tap();
    equal(await claude.getByRole("meter", { name: "Weekly" }).getAttribute("aria-valuetext"), "61%");
    pc.onRead = () => { const known = pc.entities.get("limit:claude|sam@example.com|") as Limit; pc.put({ ...known, windows: known.windows.map((window) => ({ ...window, used: .9 })) }); };
    await usage.getByRole("button", { name: "Refresh" }).tap();
    await see(strip.getByText("90%"));
    await page.keyboard.press("Escape");
    await until(async () => await usage.count() === 0);
    ok(await list.isVisible());
    // what somebody chose stays chosen
    await page.reload();
    await see(strip.getByText("90%"));
  } },

  "resting, hub sign-in, hub down, and slow-down limits say the same in the strip and on the card": { size: { width: 1280, height: 800 }, async walk({ page, pc, pcs, open }) {
    const now = Math.floor(Date.now() / 60_000) * 60_000, min = 60_000, hour = 60 * min, mini = pcs.get("mini")!;
    await page.addInitScript((fixed) => { Date.now = () => fixed; }, now);
    // replace default limits across all PCs with one of each state: resting (>10m old), fresh slow_down (<1h), old slow_down (>=1h), hub_signed_out + expired
    for (const one of pcs.values()) for (const [key] of [...one.entities]) if (key.startsWith("limit:")) one.gone(key);
    const putStates = (): void => pc.put(
      { kind: "limit", id: "claude|rest@example.com|", agent: "claude", account: "rest@example.com", plan: "max", place: 0, read: now - 25 * min - 35_000, windows: [{ span: "session", of: null, used: 1, resets: now + 2 * hour + 10 * min }, { span: "week", of: null, used: .72, resets: now + 48 * hour }], extra: null, problem: "resting", until: now + 2 * hour + 10 * min },
      { kind: "limit", id: "codex|fresh@example.com|", agent: "codex", account: "fresh@example.com", plan: "pro", place: 1, read: now - 12 * min - 35_000, windows: [{ span: "session", of: null, used: .38, resets: now + 3 * hour }], extra: null, problem: "slow_down", until: now + 10 * min },
      { kind: "limit", id: "cursor|old@example.com|", agent: "cursor", account: "old@example.com", plan: "pro", place: 2, read: now - 2 * hour - 35_000, windows: [{ span: "session", of: null, used: .25, resets: now + 3 * hour }], extra: null, problem: "slow_down", until: now + 15 * min },
      { kind: "limit", id: "copilot|auth@example.com|", agent: "copilot", account: "auth@example.com", plan: null, place: 3, read: now - 40 * min - 35_000, windows: [{ span: "session", of: null, used: .45, resets: now - 5 * min }], extra: null, problem: "hub_signed_out" },
    );
    putStates();
    const putMini = (cut: boolean): void => {
      mini.off = cut;
      const own = pc.entities.get("pc") as Pc;
      pc.put({ ...own, others: own.others?.map((other) => { const next = { ...other }; delete next.cut; return other.id === "mini" && cut ? { ...next, cut: true } : next; }) });
    };
    mini.put(
      { kind: "limit", id: "agy|off-ok@example.com|", agent: "agy", account: "off-ok@example.com", plan: null, place: 0, read: now - 25 * min - 35_000, windows: [{ span: "session", of: null, used: .2, resets: now + 3 * hour }], extra: null, problem: null },
      { kind: "limit", id: "grok|off-slow@example.com|", agent: "grok", account: "off-slow@example.com", plan: null, place: 1, read: now - 12 * min - 35_000, windows: [{ span: "session", of: null, used: .3, resets: now + 3 * hour }], extra: null, problem: "slow_down", until: now + 10 * min },
    );

    const check = async (ko: boolean): Promise<void> => {
      putMini(false);
      if (ko) await page.addInitScript(`localStorage.setItem("ovis:settings", JSON.stringify({ language: "ko" }))`);
      await open("/next/");
      const strip = page.getByRole("button", { name: ko ? /^구독 사용량/ : /^Subscription usage/ });
      const usage = page.getByRole("dialog", { name: ko ? "구독 사용량" : "Subscription usage" });
      await see(strip.getByText("0%"));
      await until(async () => ((await strip.getAttribute("aria-label")) ?? "").includes("off-ok@example.com"));
      putMini(true);
      const offReadText = ko ? "맥미니에서 읽음, 25분 전" : "Read on 맥미니, 25m ago";
      await until(async () => ((await strip.getAttribute("aria-label")) ?? "").includes(offReadText));
      const label = (await strip.getAttribute("aria-label")) ?? "";
      const restText = ko ? /한도를 다 써서 쉬는 중 · 2시간 (?:9|10|11)분 후 다시 · 25분 전/ : /Resting: its limit is used up · Again in 2h (?:9|10|11)m · 25m ago/;
      const freshAge = ko ? "12분 전" : "12m ago";
      const oldSlowText = ko ? /방금 많이 물어봐서 1[456]분 뒤에 다시 읽어요/ : /Asked too often; reading again in 1[456]m/;
      const hubAuthText = ko ? "허브에서 다시 로그인해야 해요" : "Sign in again in the hub.";
      const authAge = ko ? "40분 전" : "40m ago";
      const resetText = ko ? "마지막 확인 뒤 초기화됨" : "Reset since last read";

      // strip aria-label carries the same words and ages as the cards (including disconnected PCs without duplicating slow_down age)
      ok(restText.test(label), label);
      ok(label.includes(freshAge), label);
      ok(oldSlowText.test(label), label);
      ok(label.includes(hubAuthText), label);
      ok(label.includes(authAge), label);
      ok(label.includes(resetText), label);
      ok(!label.includes(ko ? "맥미니에서 읽음, 12분 전" : "Read on 맥미니, 12m ago"), label);
      const offSlowPart = label.slice(label.indexOf("off-slow@example.com"));
      equal(offSlowPart.split(freshAge).length - 1, 1, offSlowPart);
      // resting and fresh slow_down (<1h) are NOT dimmed on the strip; old slow_down, hub_signed_out, and off PCs ARE dimmed
      const dimmed = await strip.locator("> span > span").evaluateAll((els) => els.map((el) => el.className.includes("opacity-55")));
      deepEqual(dimmed, [false, false, true, true, true, true]);

      await strip.click();
      await see(usage);
      const restCard = usage.getByRole("listitem", { name: "Claude · rest@example.com" });
      const freshCard = usage.getByRole("listitem", { name: "Codex · fresh@example.com" });
      const oldCard = usage.getByRole("listitem", { name: "Cursor · old@example.com" });
      const authCard = usage.getByRole("listitem", { name: "GitHub Copilot · auth@example.com" });

      await see(restCard.getByText(restText));
      ok((await restCard.getByText(restText).getAttribute("class"))!.includes("text-dim"));
      equal(await restCard.getByRole("meter", { name: ko ? "세션" : "Session" }).getAttribute("aria-valuetext"), ko ? "0% 남음" : "0% left");

      // fresh slow_down (<1h): only age, quiet colour, nothing red
      await see(freshCard.getByText(freshAge, { exact: true }));
      equal(await freshCard.locator(".text-blocked").count(), 0);
      // older slow_down (>=1h): quiet wording with wait time, nothing red
      await see(oldCard.getByText(oldSlowText));
      equal(await oldCard.locator(".text-blocked").count(), 0);
      // hub sign-in refused + age (>10m) + expired window
      await see(authCard.getByText(hubAuthText));
      await see(authCard.getByText(authAge, { exact: true }));
      await see(authCard.getByText(resetText));

      // hub down at startup (neutral account name "") + hub_down >10m old: ONE line for the hub, neutral name + age on card and strip
      pc.put(
        { kind: "limit", id: "claude|rest@example.com|", agent: "claude", account: "", plan: "max", place: 0, read: now - 25 * min - 35_000, windows: [{ span: "session", of: null, used: .4, resets: now + 2 * hour }], extra: null, problem: "hub_down" },
        { kind: "limit", id: "codex|fresh@example.com|", agent: "codex", account: "fresh@example.com", plan: "pro", place: 1, read: now - 25 * min - 35_000, windows: [{ span: "session", of: null, used: .38, resets: now + 3 * hour }], extra: null, problem: "hub_down" },
      );
      const hubDownText = ko ? "허브에 연결하지 못했어요" : "Could not reach the hub.", hubAccount = ko ? "허브 계정" : "Hub account", staleAge = ko ? "25분 전" : "25m ago";
      await see(usage.getByText(hubDownText));
      equal(await usage.getByText(hubDownText).count(), 1);
      const neutralCard = usage.getByRole("listitem", { name: `Claude · ${hubAccount}` });
      await see(neutralCard.getByText(staleAge, { exact: true }));
      equal(await neutralCard.getByRole("meter", { name: ko ? "세션" : "Session" }).getAttribute("aria-valuetext"), ko ? "60% 남음" : "60% left");
      equal(await freshCard.getByRole("meter", { name: ko ? "세션" : "Session" }).getAttribute("aria-valuetext"), ko ? "62% 남음" : "62% left");
      const downLabel = (await strip.getAttribute("aria-label")) ?? "";
      equal(downLabel.split(hubDownText).length - 1, 1);
      ok(downLabel.includes(hubAccount), downLabel);
      ok(downLabel.includes(staleAge), downLabel);

      // refused hub management key has its own single line, distinct from hub_down
      pc.put(
        { kind: "limit", id: "claude|rest@example.com|", agent: "claude", account: "", plan: "max", place: 0, read: now - 25 * min - 35_000, windows: [{ span: "session", of: null, used: .4, resets: now + 2 * hour }], extra: null, problem: "hub_refused" },
        { kind: "limit", id: "codex|fresh@example.com|", agent: "codex", account: "fresh@example.com", plan: "pro", place: 1, read: now - 25 * min - 35_000, windows: [{ span: "session", of: null, used: .38, resets: now + 3 * hour }], extra: null, problem: "hub_refused" },
      );
      const hubRefusedText = ko ? "허브 키가 거부되었어요" : "The hub refused the key.";
      await see(usage.getByText(hubRefusedText));
      equal(await usage.getByText(hubRefusedText).count(), 1);
      equal(await usage.getByText(hubDownText).count(), 0);
      const refusedLabel = (await strip.getAttribute("aria-label")) ?? "";
      equal(refusedLabel.split(hubRefusedText).length - 1, 1);
    };

    await check(false);
    putStates();
    await check(true);
  } },

  "an agent nobody has said anything to asks what to do, until somebody says it": { async walk({ page, pc, open }) {
    const asks = page.getByRole("log").getByText("What should Claude do in stock?"), replies = page.getByRole("button", { name: "commit and push" });
    pc.change("count", { agent: { id: "claude", name: "Claude Code" }, folder: "/home/me/stock" });
    pc.another("count", talk({ type: "user", text: "count them" }, { type: "text", text: "There are 12." }));
    await offers(page);
    await open("/next/pane/count");
    await see(replies);
    equal(await asks.count(), 0);
    pc.onMessage = () => pc.another("count", []);
    await page.getByRole("combobox").fill("/clear");
    await page.getByRole("button", { name: "Send" }).tap();
    await see(asks);
    await see(page.getByText("/home/me/stock"));
    equal(await replies.count(), 0);
    // while it asks something itself, that comes first
    pc.change("count", { status: "blocked" });
    await gone(asks);
    pc.change("count", { status: "idle" });
    await see(asks);
    const send = async (text: string, then: Entry[]): Promise<void> => {
      pc.onMessage = () => pc.another("count", then);
      await page.getByRole("combobox").fill(text);
      await page.getByRole("button", { name: "Send" }).tap();
    };
    await send("count the bolts", []);
    await see(page.getByRole("log").getByText("count the bolts"));
    equal(await asks.count(), 0);
    // the "/clear" before it was told too
    await said(page, "Sent", 2);
    // answered and emptied at once, that goes with the conversation it began
    pc.another("count", talk({ type: "user", text: "count the bolts" }, { type: "text", text: "There are 40." }));
    await see(page.getByText("There are 40."));
    await send("/clear", []);
    await see(asks);
    equal(await page.getByRole("log").getByText("count the bolts").count(), 0);
  } },

  "what a PC says went wrong is read in Korean, but for the words of herdr and Git": { async walk({ page, pc, open }) {
    await page.addInitScript(`localStorage.setItem("ovis:settings", JSON.stringify({ language: "ko" }))`);
    await open("/next/new");
    const start = page.getByRole("button", { name: "시작", exact: true });
    for (const [said, read] of [["There is no folder /home/me/shop", "폴더가 없어요: /home/me/shop"], ["workspace.create: too many", "workspace.create: too many"]] as const) {
      pc.refuses = said;
      await start.tap();
      await see(page.getByText(read, { exact: true }));
    }
  } },

  "a link and a path that are copied from a menu are told of, and what could not be copied": { async walk({ page, open }) {
    await page.addInitScript("globalThis.taken = []; Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text) => { if (globalThis.forbids) throw new Error(); taken.push(text); } } })");
    await open("/next/pane/pay");
    const said = page.locator("body > p[role=status]"), copy = async (what: string): Promise<void> => {
      await page.getByRole("button", { name: "More", exact: true }).tap();
      await page.getByText(what, { exact: true }).tap();
    };
    await copy("Copy link");
    await see(said.getByText("Link copied", { exact: true }));
    // it goes by itself
    await until(async () => await said.textContent() === "");
    await page.evaluate("globalThis.forbids = true; document.execCommand = () => false");
    await copy("Copy link");
    await see(said.getByText("Not copied: the browser did not allow it"));
    await page.evaluate("globalThis.forbids = false");
    await open(`/next/pane/pay/file/${encodeURIComponent("/home/me/shop")}`);
    await see(page.getByRole("searchbox", { name: "Find a file by its name" }));
    await copy("Copy path");
    await see(said.getByText("Path copied", { exact: true }));
    deepEqual(await page.evaluate("taken"), ["/home/me/shop"]);
  } },

  "new work: an agent in a folder, an earlier conversation in a new tab, and all of it closed again": { async walk({ page, pc, open }) {
    await open("/next/");
    await page.getByRole("link", { name: "New work · 쓰래드리퍼" }).tap();
    await see(page.getByRole("heading", { name: "New workspace" }));
    // the folder is found by going into the ones above it
    await page.getByRole("button", { name: "Browse" }).tap();
    await page.getByRole("button", { name: "src", exact: true }).tap();
    equal(await page.getByRole("textbox", { name: "Directory" }).inputValue(), "/home/me/shop/src");
    await picks(page, "Codex");
    // what the PC says went wrong is read here, and nothing that was chosen is lost
    pc.refuses = "There is no folder /home/me/shop/src";
    await page.getByRole("button", { name: "Start", exact: true }).tap();
    await see(page.getByText("There is no folder /home/me/shop/src"));
    pc.refuses = null;
    await page.getByRole("button", { name: "Start", exact: true }).tap();
    await see(page.getByRole("heading", { name: "Codex" }));
    equal(pc.typed.at(-1), JSON.stringify({ do: "new_workspace", folder: "/home/me/shop/src", start: { agent: "codex" } }));
    // a phone shows the chat of an agent, also of one that the PC did not know yet
    ok(!page.url().endsWith("/terminal"));
    // a phone's own back leads to where one was, and not to the form that is done with
    await page.goBack();
    equal(new URL(page.url()).pathname, "/next/");

    await open("/next/pane/pay");
    await tap(page.locator("[data-on] [data-asks]"));
    await tap(page.getByRole("button", { name: "New tab with agent…" }).or(page.getByRole("link", { name: "New tab with agent…" })));
    await see(page.getByRole("heading", { name: "New tab · checkout-api" }));
    await page.getByRole("button", { name: "Go on with an earlier conversation" }).tap();
    // one that is open now is gone to, not opened twice
    equal(await page.getByRole("link", { name: /결제 중복 막기/ }).last().getAttribute("href"), "/next/pane/pay");
    await page.getByRole("button", { name: /환불 메일 문구/ }).tap();
    await see(page.getByRole("heading", { name: "Codex" }));
    equal(pc.typed.at(-1), JSON.stringify({ do: "new_tab", workspace: "checkout", folder: "/home/me/shop", start: { agent: "codex", resume: "a2b4" } }));

    await page.getByRole("button", { name: "More" }).tap();
    await page.getByRole("button", { name: "Close workspace" }).tap();
    await see(page.getByText(/All 4 terminals in it end/));
    await page.getByRole("alertdialog").getByRole("button", { name: "Close workspace" }).tap();
    await see(page.getByRole("link", { name: /cli-tools/ }));
    equal(await page.getByRole("link", { name: /checkout-api/ }).count(), 0);
  } },

  "new work: a half typed path shows the folders it may become, and what was written waits for who looks something up": { async walk({ page, pc, open }) {
    await open("/next/");
    await page.getByRole("link", { name: "New work · 쓰래드리퍼" }).tap();
    const folder = page.getByRole("textbox", { name: "Directory", exact: true }), name = page.getByRole("textbox", { name: /workspace label/ });
    await page.getByRole("button", { name: "Browse" }).tap();
    await see(page.getByRole("button", { name: "src", exact: true }));
    await folder.fill("/home/me/SHO");
    await see(page.getByRole("button", { name: "shop", exact: true }));
    equal(await page.getByText("There is no such file.").count(), 0);
    await folder.fill("/home/me/xyz");
    await see(page.getByText("No folder here has “xyz” in its name."));
    // the way back to all of them
    await page.getByRole("button", { name: "Folder above" }).tap();
    equal(await folder.inputValue(), "/home/me");
    await page.getByRole("button", { name: "shop", exact: true }).tap();
    equal(await folder.inputValue(), "/home/me/shop");
    await folder.fill("/home/me/shop/src");
    await name.fill("refunds");
    await page.goBack();
    await see(page.getByRole("link", { name: /checkout-api/ }));
    await page.getByRole("link", { name: "New work · 쓰래드리퍼" }).tap();
    await until(async () => await name.inputValue() === "refunds");
    await page.reload();
    await until(async () => await name.inputValue() === "refunds" && await folder.inputValue() === "/home/me/shop/src");
    // what was begun does not wait any more
    await page.getByRole("button", { name: "Start", exact: true }).tap();
    await until(() => pc.typed.at(-1)?.includes('"refunds"') === true);
    // whoever goes before the page has heard of it finds the words again, as nobody could say what came of them
    await until(() => new URL(page.url()).pathname.startsWith("/next/pane/"));
    await open("/next/new");
    await see(name);
    equal(await name.inputValue(), "");
    // what was refused is there to be mended, and what may have begun is not begun twice by who comes back
    await name.fill("returns");
    pc.refuses = "No";
    await page.getByRole("button", { name: "Start", exact: true }).tap();
    await see(page.getByText("No", { exact: true }));
    await open("/next/new");
    await until(async () => await name.inputValue() === "returns");
    pc.refuses = null;
    pc.loseNext = 1;
    await page.getByRole("button", { name: "Start", exact: true }).tap();
    await see(page.getByRole("button", { name: "Start all the same" }));
    await open("/next/new");
    await see(name);
    equal(await name.inputValue(), "");
  } },

  "a link to a terminal that was closed says that it shows another one, and what a finger holds is paler": { async walk({ page, pc, open }) {
    await open("/next/pane/w9:p9?ws=checkout-checkout-api");
    const said = page.getByRole("button", { name: /^The terminal of this link is closed\./ });
    await see(said);
    ok(new URL(page.url()).pathname !== "/next/pane/w9:p9");
    // it goes with the screen it is about
    await page.evaluate("navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { open: '/next/pane/count' } }))");
    await gone(said);
    // an alert of one that has ended leads there too, in a window that is open
    await page.evaluate("navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { open: '/next/pane/w9:p9?ws=checkout-checkout-api' } }))");
    await see(said);
    await said.tap();
    await gone(said);
    // also to whoever looks at that other one already, and with something open over it
    for (const over of [false, true]) {
      if (over) await page.getByRole("button", { name: "More", exact: true }).tap();
      if (over) await see(page.getByRole("dialog"));
      await page.evaluate("navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { open: '/next/pane/w9:p9?ws=checkout-checkout-api' } }))");
      await see(said);
      // longer than it takes to see that the screen is another one
      await page.waitForTimeout(700);
      equal(await said.count(), 1);
      await said.tap();
      await gone(said);
    }
    // one that went to another workspace is found by the id it had and by the one it has now
    const count = pc.entities.get("pane:count") as Pane;
    pc.put({ ...count, own: "w7:p2" });
    for (const link of ["count", "w7:p2"]) {
      await open(`/next/pane/${link}?ws=checkout-checkout-api`);
      await until(() => page.url().endsWith("/next/pane/count"));
      equal(await said.count(), 0);
    }
    // one that is there is just shown
    await open("/next/pane/pay?ws=checkout-checkout-api");
    await see(page.getByRole("button", { name: "More" }));
    await until(() => new URL(page.url()).search === "");
    equal(await said.count(), 0);
    const more = page.getByRole("button", { name: "More" }), pale = (): Promise<string> => more.evaluate((one) => getComputedStyle(one).opacity);
    // the button may be drawn anew while the rest of the page comes
    await until(async () => await pale() === "1");
    await more.hover();
    await page.mouse.down();
    await until(async () => await pale() === "0.55");
    await page.mouse.up();
  } },

  "a note lies over the hint for an old link to a closed terminal": { async walk({ page, pc, open }) {
    await open("/next/pane/w9:p9?ws=checkout-checkout-api");
    const said = page.getByRole("button", { name: /^The terminal of this link is closed\./ });
    await see(said);
    asks(pc, "refund");
    const who = note(page).getByRole("link", { name: /환불 단추 만들기/ });
    await see(who);
    const top = await who.evaluate((link) => {
      const { left, top, width, height } = link.getBoundingClientRect();
      return document.elementFromPoint(left + width / 2, top + height / 2)?.closest("[aria-label='News from other panes']") !== null;
    });
    equal(top, true);
    await tap(who);
    await see(page.getByRole("heading", { name: "환불 단추 만들기" }));
    await gone(said);
  } },

  "a message sent after somebody went back at the terminal stands once": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "idle" });
    pc.chats.set("pay", talk(
      { type: "user", text: "First step" }, { type: "text", text: "First answer." },
      { type: "user", text: "Second step" }, { type: "text", text: "Second answer." },
      { type: "user", text: "Third step" }, { type: "text", text: "Third answer." },
    ));
    await open();
    await see(page.getByText("Third answer."));
    // somebody went back at the terminal, taking back the last two turns before this page read that
    pc.chats.get("pay")!.splice(2);
    await box(page).fill("Try from the first");
    await page.getByRole("button", { name: "Send" }).tap();
    await until(() => pc.typed.some((line) => line.includes("Try from the first")));
    const now = Date.now();
    pc.chats.get("pay")!.push(
      { type: "user", id: "rewound-u", at: now, text: "Try from the first", files: [] },
      { type: "text", id: "rewound-a", at: now + 10, text: "Done from the first." },
    );
    pc.change("pay", { chat: "rewound" });
    await see(page.getByText("Done from the first."));
    equal(await page.getByRole("log").getByText("Try from the first", { exact: true }).count(), 1);
  } },
  "of two files in one answer that begin with the same lines the one that was opened is open for whoever comes back, and the other is not": { size: { width: 1280, height: 800 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const file = (lines: number, change = ""): string => `\`\`\`js\n${Array.from({ length: lines }, (_, i) => `const line_${i + 1} = ${i + 1};${i === 24 ? change : ""}`).join("\n")}\n\`\`\``;
    pc.chats.set("export", talk({ type: "text", text: "All of export." }));
    pc.chats.set("pay", talk({ type: "user", text: "What changes?" }, { type: "text", text: `Before:\n\n${file(34)}\n\nAfter:\n\n${file(34, " // new")}`, ends: true }));
    await open();
    const folds = page.locator("figure > button"), are = (...all: string[]): Promise<void> => until(async () => JSON.stringify(await folds.allTextContents()) === JSON.stringify(all)).catch(async () => { throw new Error(`${(await folds.allTextContents()).join(", ")} and not ${all.join(", ")}`); });
    const tab = (pane: string): Locator => page.locator(`.pane nav a[href$="/pane/${pane}"]`), returns = async (): Promise<void> => { await tab("export").click(); await see(page.getByText("All of export.")); await tab("pay").click(); await see(page.getByText("After:")); };
    await are("Show all 34 lines", "Show all 34 lines");
    await folds.first().click();
    await are("Show less", "Show all 34 lines");
    await returns();
    await are("Show less", "Show all 34 lines");
    await folds.last().click();
    await folds.first().click();
    await returns();
    await are("Show all 34 lines", "Show less");
    await page.reload();
    await are("Show all 34 lines", "Show less");
    // while they are written both are open: the one that was folded stays so as the other grows
    pc.change("pay", { status: "working" });
    const writes = (lines: number): void => { pc.writes("pay", `First:\n\n${file(34)}\n\nThen:\n\n${file(lines)}`); };
    writes(36);
    await are("Show all 34 lines", "Show less", "Show less", "Show less");
    await folds.nth(2).click();
    await are("Show all 34 lines", "Show less", "Show all 34 lines", "Show less");
    writes(39);
    await see(page.getByText("const line_39"));
    await returns();
    await until(async () => await folds.count() === 4);
    equal(await folds.nth(2).textContent(), "Show all 34 lines");
    // what was open as it was written is so once the record has it, where it has another name for whoever loads the page anew
    const one = `Only:\n\n${file(36).replaceAll("line", "row")}`;
    pc.say("pay", { type: "text", id: "both", at: Date.now(), text: "Both are there.", ends: true }, { type: "user", id: "more", at: Date.now(), text: "And that one?", files: [] });
    await see(page.getByText("And that one?"));
    pc.writes("pay", one);
    await are("Show all 34 lines", "Show less", "Show less");
    pc.say("pay", { type: "text", id: "written", at: Date.now(), text: one, ends: true });
    pc.change("pay", { status: "idle" });
    await gone(page.getByRole("button", { name: "Stop" }));
    await are("Show all 34 lines", "Show less", "Show less");
    await page.reload();
    await are("Show all 34 lines", "Show less", "Show less");
  } },

  "a step that answers what it was given has only that open which was opened, and what it told while it ran is not kept over its end": { size: { width: 1280, height: 800 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const text = Array.from({ length: 40 }, (_, i) => `row ${i + 1}`).join("\n"), runs = { type: "tool", id: "runs", at: Date.now(), name: "Bash", summary: "bun test", ok: null, detail: true } as const;
    pc.chats.set("export", talk({ type: "text", text: "All of export." }));
    pc.chats.set("pay", [...talk({ type: "user", text: "Say it again" }, { type: "tool", name: "Echo", summary: "all of it", ok: true }, { type: "text", text: "It did." }), runs]);
    pc.change("pay", { status: "working" });
    pc.details.set("e1", { given: { content: text }, answer: text });
    pc.details.set("runs", { given: { command: "bun test" }, answer: "it has begun" });
    await open();
    const log = page.getByRole("log"), folds = log.getByRole("button", { name: /^Show (?:all|less)/ }), tab = (pane: string): Locator => page.locator(`.pane nav a[href$="/pane/${pane}"]`);
    const returns = async (): Promise<void> => { await tab("export").click(); await see(page.getByText("All of export.")); await tab("pay").click(); await see(log.getByText("It did.")); };
    await log.getByRole("button", { name: "all of it" }).click();
    await until(async () => await folds.count() === 2);
    await folds.first().click();
    await returns();
    await until(async () => await folds.count() === 2);
    deepEqual(await folds.allTextContents(), ["Show less", "Show all 40 lines"]);
    // the first answer comes after the one that was asked for once it had ended; not in Chromium, which asks one address only once at a time
    const first = Promise.withResolvers<void>(), fetch = pc.fetch.bind(pc);
    let asked = 0;
    pc.fetch = async (request, path, query, behind) => {
      const answer = await fetch(request, path, query, behind);
      if (path.endsWith("/chat/runs") && ++asked === 1) await Promise.race([first.promise, Bun.sleep(3_000)]);
      return answer;
    };
    await log.getByRole("button", { name: "bun test" }).click();
    await until(() => asked === 1);
    pc.details.set("runs", { given: { command: "bun test" }, answer: "all 12 pass" });
    pc.say("pay", { ...runs, ok: true });
    await see(log.getByText("all 12 pass"));
    first.resolve();
    await Bun.sleep(300);
    await see(log.getByText("all 12 pass"));
    pc.delayMs = 1_500;
    await returns();
    // at once, as the PC is slow to tell it again
    await see(log.getByText(/all 12 pass|it has begun/));
    equal(await log.getByText("it has begun").count(), 0);
    pc.delayMs = 0;
  } },

  "what somebody opened in a chat is as they left it when they come back from another tab or the page is loaded anew, and the line they read in it stays": { size: { width: 390, height: 844 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const lines = (what: string, many: number): string => Array.from({ length: many }, (_, i) => `${what} ${i + 1}`).join("\n");
    pc.chats.set("export", talk({ type: "text", text: "All of export." }));
    pc.chats.set("pay", talk({ type: "user", text: `Ask at length\n${lines("row", 40)}` }, { type: "tool", name: "Bash", summary: "bun test", ok: true }, { type: "text", text: "It runs.", ends: true },
      { type: "user", text: "And now?" }, { type: "note", of: "task", title: "Look for the fault", text: `It is found.\n\n${lines("- place", 5)}` }, { type: "text", text: lines("Point", 30).replaceAll("\n", "\n\n"), ends: true }));
    pc.details.set("e1", { given: { command: "bun test" }, answer: lines("test", 60) });
    await open();
    const log = page.getByRole("log"), tab = (pane: string): Locator => page.locator(`.pane nav a[href$="/pane/${pane}"]`), step = log.getByRole("button", { name: "bun test" });
    const are = (...all: string[]): Promise<void> => { const now = (): Promise<string[]> => log.locator("[aria-expanded=true], details[open] > summary").evaluateAll((all) => all.map((one) => one.textContent!)); return until(async () => JSON.stringify((await now()).map((words, i) => all[i] && words.includes(all[i]) ? all[i] : words)) === JSON.stringify(all)).catch(async () => { throw new Error(`open are ${JSON.stringify(await now())}`); }); };
    const returns = async (): Promise<void> => { await tab("export").tap(); await see(page.getByText("All of export.")); await tab("pay").tap(); await see(log.getByText("Point 30")); };
    await see(log.getByText("Point 30"));
    await step.tap();
    await log.getByRole("button", { name: "Show all 60 lines" }).tap();
    await log.getByRole("button", { name: "Show full message" }).tap();
    await log.getByText("Look for the fault").tap();
    await see(log.getByText("place 5"));
    // within the answer of the step, which the PC is slow to tell again
    await log.locator("pre", { hasText: "test 60" }).evaluate((el) => { const box = el.closest(".scroller")!; box.scrollTop += el.getBoundingClientRect().top - box.getBoundingClientRect().top + 400; });
    await Bun.sleep(300);
    const at = async (): Promise<number> => log.locator("pre", { hasText: "test 60" }).evaluate((el) => Math.round(el.getBoundingClientRect().top)), before = await at();
    pc.delayMs = 400;
    await returns();
    const all = ["Show less", "bun test", "Show less", "Look for the fault"];
    await are(...all);
    ok(Math.abs(await at() - before) <= 2, `${await at()} px and not ${before}`);
    await Bun.sleep(900);
    ok(Math.abs(await at() - before) <= 2, `${await at()} px and not ${before} once the PC has answered`);
    pc.delayMs = 0;
    // a phone drops a page that is out of sight, and loads it anew
    pc.delayMs = 400;
    await page.reload();
    await see(log.getByText("test 60"));
    pc.delayMs = 0;
    await are(...all);
    await until(async () => Math.abs(await at() - before) <= 2).catch(async () => { throw new Error(`${await at()} px and not ${before} after a reload`); });
    // and what is folded again stays so
    await step.tap();
    await log.getByText("Look for the fault").tap();
    await returns();
    await are("Show less");
  } },

  "what was opened in a chat is open in that pane of that PC alone, of two changes that are the same only the one that was opened is, and no word of it is written down": { size: { width: 1280, height: 800 }, async walk({ page, pc, pcs, open }) {
    pc.gone("question:q1");
    const mini = pcs.get("mini")!, lines = Array.from({ length: 34 }, (_, i) => `+const line_${i + 1} = ${i + 1};`).join("\n");
    // the same record in two panes, and at the same place on another PC
    const record = (): Entry[] => talk({ type: "user", text: "Change both" }, { type: "tool", name: "Bash", summary: "cat secret", ok: true }, { type: "text", text: "On the way." }, { type: "tool", name: "apply_patch", summary: "a.ts, b.ts", ok: true });
    for (const pane of ["pay", "export"]) { pc.chats.set(pane, record()); pc.change(pane, { status: "working" }); }
    mini.chats.set("flag", record());
    mini.change("flag", { status: "working" });
    for (const [one, said] of [[pc, "of the first PC"], [mini, "of the second PC"]] as const) {
      one.details.set("e1", { given: { command: "cat secret" }, answer: said });
      one.details.set("e3", { given: { patch: `*** Begin Patch\n*** Add File: src/a.ts\n${lines}\n*** Add File: src/b.ts\n${lines}\n*** End Patch` }, answer: null });
    }
    await open();
    const log = page.getByRole("log"), tab = (pane: string): Locator => page.locator(`.pane nav a[href$="/pane/${pane}"]`), secret = log.getByRole("button", { name: "cat secret" }), folds = log.getByRole("button", { name: /^Show (?:all|less)/ }), opened = log.locator("[aria-expanded=true]");
    await secret.click();
    await see(log.getByText("of the first PC"));
    await log.getByRole("button", { name: "a.ts" }).click();
    await until(async () => await folds.count() === 2);
    await folds.first().click();
    await until(async () => await opened.count() === 3);
    await tab("export").click();
    await until(() => page.url().includes("/pane/export"));
    await see(log.getByText("On the way."));
    // the step is there, as in the other pane, and closed
    equal(await secret.getAttribute("aria-expanded"), "false");
    await tab("pay").click();
    await until(async () => await opened.count() === 3);
    deepEqual(await folds.allTextContents(), ["Show less", "Show all 34 lines"]);
    mini.delayMs = 400;
    await page.evaluate(() => { history.pushState(null, "", "/next/pc/mini/pane/flag/chat"); dispatchEvent(new PopStateEvent("popstate")); });
    await until(() => page.url().includes("/pc/mini/"));
    await see(log.getByText("On the way."));
    equal(await secret.getAttribute("aria-expanded"), "false");
    await secret.click();
    await until(async () => await opened.count() === 1);
    equal(await log.getByText("of the first PC").count(), 0);
    await see(log.getByText("of the second PC"));
    // what waits in the queue of the agent is named by its words
    await page.goBack();
    await see(tab("pay"));
    pc.queue("pay", [`Tell nobody this\n${Array.from({ length: 20 }, (_, i) => `row ${i + 1}`).join("\n")}`]);
    await log.getByRole("button", { name: "Show full message" }).click();
    const written = await page.evaluate(() => { document.dispatchEvent(new Event("visibilitychange")); return JSON.stringify(sessionStorage); });
    ok(written.includes("ovis:next-opened"), written);
    ok(!/Tell nobody|secret|const line|Change both/.test(written.slice(written.indexOf("ovis:next-opened"))), written);
  } },

  "words that an agent said on its way stand where they were read when somebody comes back after it has ended": { size: { width: 390, height: 844 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "working" });
    const says = (what: string): { type: "text"; text: string; update: true } => ({ type: "text", text: `${what} ${"More words of it. ".repeat(20)}`, update: true });
    pc.chats.set("export", talk({ type: "text", text: "All of export." }));
    pc.chats.set("pay", talk({ type: "user", text: "Look at it" }, ...Array.from({ length: 8 }, (_, i) => [says(`Way ${i + 1}.`), { type: "tool" as const, name: "Bash", summary: `bun test ${i}`, ok: true }]).flat(), says("Way 9.")));
    await open();
    const log = page.getByRole("log"), line = log.getByText(/^Way 5\./), tab = (pane: string): Locator => page.locator(`.pane nav a[href$="/pane/${pane}"]`), top = (): Promise<number> => line.evaluate((el) => Math.round(el.getBoundingClientRect().top));
    await see(log.getByText(/^Way 9\./));
    await line.evaluate((el) => { const box = el.closest(".scroller")!; box.scrollTop += el.getBoundingClientRect().top - box.getBoundingClientRect().top - 2; });
    await Bun.sleep(500);
    const before = await top();
    await tab("export").tap();
    await see(page.getByText("All of export."));
    pc.say("pay", ...talk({ type: "text", text: `Done. ${"More words of it. ".repeat(60)}`, ends: true }).map((entry) => ({ ...entry, id: "over" })));
    pc.change("pay", { status: "done" });
    await tab("pay").tap();
    await see(line);
    await until(async () => await line.evaluate((el) => el.closest<HTMLElement>(".row")!.dataset["within"] !== undefined));
    await Bun.sleep(300);
    ok(Math.abs(await top() - before) <= 1, `${await top()} px and not ${before}`);
  } },

  "a stretch of work opened after returning to the end of a chat stays open once the PC answers": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "working" });
    pc.page = 80;
    pc.chats.set("pay", talk(
      { type: "user", text: "Check every file" },
      ...Array.from({ length: 55 }, (_, i) => ({ type: "tool" as const, name: "Read", summary: `src/f${i}.ts`, ok: true, detail: false })),
    ));
    await open();
    await see(page.getByText("Check every file"));
    await page.evaluate("navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { open: '/next/pane/count' } }))");
    await see(page.getByRole("heading", { name: "재고 세기" }));
    pc.off = true;
    await page.evaluate("navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { open: '/next/pane/pay' } }))");
    const fold = page.getByRole("log").locator("button[aria-expanded]");
    await see(fold);
    await see(page.getByRole("button", { name: "Try again" }));
    equal(await page.getByText("Check every file").count(), 0);
    await fold.tap();
    await see(page.getByText("src/f50.ts"));
    pc.off = false;
    await page.getByRole("button", { name: "Try again" }).tap();
    await see(page.getByText("Check every file"));
    equal(await fold.getAttribute("aria-expanded"), "true");
    await see(page.getByText("src/f50.ts"));
  } },
  "a chat somebody went up in and back to the end of is kept with its newest words again": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "idle" });
    pc.chats.set("pay", talk(...Array.from({ length: 120 }, (_, i) => ({ type: "text" as const, text: `Turn ${i}. ${"Details for reading. ".repeat(5)}` }))));
    const log = page.getByRole("log"), mark = log.getByText(/^Turn 20\./);
    const kept = async (is: (entries: { id: string }[]) => boolean, key?: string): Promise<void> => {
      await page.evaluate(() => { window.dispatchEvent(new Event("pagehide")); });
      await until(async () => is(await keptOf(page, key)));
    };
    await open();
    await see(log.getByText(/^Turn 119\./));
    await until(async () => {
      await log.evaluate((el) => { el.scrollBy(0, -el.scrollHeight); });
      return await mark.count() > 0;
    });
    await mark.evaluate((el) => el.scrollIntoView());
    await kept((entries) => entries.length >= 100, "chat:|pay|left");
    await page.getByRole("button", { name: "To the newest" }).click();
    await until(() => inView(log.getByText(/^Turn 119\./)));
    for (let i = 0; i < 60; i += 1) pc.say("pay", { type: "text", id: `later-${i}`, at: Date.now() + i, text: `Later ${i}.` });
    await see(log.getByText("Later 59."));
    await kept((entries) => entries.at(-1)?.id === "later-59" && entries.length === 50);
  } },

  "returning to the end of a chat saves entries received while scrolled up, both by button and by scrolling": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "idle" });
    pc.chats.set("pay", talk(...Array.from({ length: 120 }, (_, i) => ({ type: "text" as const, text: `Turn ${i}. ${"Details for reading. ".repeat(5)}` }))));
    await page.addInitScript(() => {
      const store = window as unknown as { __chatPuts?: number };
      store.__chatPuts = 0;
      const put = Object.getOwnPropertyDescriptor(IDBObjectStore.prototype, "put")!.value as (this: IDBObjectStore, value: unknown, key?: IDBValidKey) => IDBRequest<IDBValidKey>;
      IDBObjectStore.prototype.put = function (value: unknown, key?: IDBValidKey) {
        if (key === "chat:|pay") store.__chatPuts = (store.__chatPuts ?? 0) + 1;
        return put.call(this, value, key);
      };
    });
    const fetch = pc.fetch.bind(pc);
    let offline = false;
    pc.fetch = async (request, path, query, behind) => offline && path.endsWith("/chat") ? new Response("offline", { status: 503 }) : fetch(request, path, query, behind);
    const log = page.getByRole("log"), mark = log.getByText(/^Turn 20\./);
    const scrollUp = async (): Promise<void> => {
      await until(async () => {
        await log.evaluate((el) => { el.scrollBy(0, -el.scrollHeight); });
        return await mark.count() > 0;
      });
      await mark.evaluate((el) => el.scrollIntoView());
      await until(() => inView(mark));
      await until(async () => (await keptOf(page, "chat:|pay|left")).length >= 100);
    };
    await open();
    await see(log.getByText(/^Turn 119\./));
    // 1. return via "New below" button after scrolled-up reads
    await scrollUp();
    const putsBeforeButton = await page.evaluate(() => (window as unknown as { __chatPuts: number }).__chatPuts);
    for (let i = 0; i < 5; i += 1) pc.say("pay", { type: "text", id: `btn-${i}`, at: Date.now() + i, text: `Button ${i}.` });
    await until(async () => await log.getByText("Button 4.").count() === 1);
    await Bun.sleep(100);
    equal(await page.evaluate(() => (window as unknown as { __chatPuts: number }).__chatPuts), putsBeforeButton);
    await page.getByRole("button", { name: /New below|To the newest/ }).click();
    await until(async () => { const all = await keptOf(page); return all.at(-1)?.id === "btn-4" && all.length === 50; });
    offline = true;
    await page.reload();
    await see(log.getByText("Button 4."));
    // 2. return via manual scroll after scrolled-up reads
    offline = false;
    await page.reload();
    await see(log.getByText("Button 4."));
    await scrollUp();
    const putsBeforeManual = await page.evaluate(() => (window as unknown as { __chatPuts: number }).__chatPuts);
    for (let i = 0; i < 5; i += 1) pc.say("pay", { type: "text", id: `man-${i}`, at: Date.now() + 100 + i, text: `Manual ${i}.` });
    await until(async () => await log.getByText("Manual 4.").count() === 1);
    await Bun.sleep(100);
    equal(await page.evaluate(() => (window as unknown as { __chatPuts: number }).__chatPuts), putsBeforeManual);
    await log.evaluate((el) => { el.scrollBy(0, el.scrollHeight); });
    await until(async () => { const all = await keptOf(page); return all.at(-1)?.id === "man-4" && all.length === 50; });
    offline = true;
    await page.reload();
    await see(log.getByText("Manual 4."));
  } },

  "a chat left further up keeps its place over a reload even when more than 50 entries came since": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "idle" });
    pc.chats.set("pay", talk(...Array.from({ length: 120 }, (_, i) => ({ type: "text" as const, text: `Turn ${i}. ${"Details for reading. ".repeat(5)}` }))));
    await page.addInitScript(() => {
      const store = window as unknown as { __chatPuts?: number };
      store.__chatPuts = 0;
      const put = Object.getOwnPropertyDescriptor(IDBObjectStore.prototype, "put")!.value as (this: IDBObjectStore, value: unknown, key?: IDBValidKey) => IDBRequest<IDBValidKey>;
      IDBObjectStore.prototype.put = function (value: unknown, key?: IDBValidKey) {
        if (key === "chat:|pay") store.__chatPuts = (store.__chatPuts ?? 0) + 1;
        return put.call(this, value, key);
      };
    });
    await open();
    const log = page.getByRole("log"), mark = log.getByText(/^Turn 20\./);
    await see(log.getByText(/^Turn 119\./));
    // scroll up past more than 50 entries until Turn 20 is in view
    await until(async () => {
      await log.evaluate((el) => { el.scrollBy(0, -el.scrollHeight); });
      return await mark.count() > 0;
    });
    await mark.evaluate((el) => el.scrollIntoView());
    await until(() => inView(mark));
    await until(() => page.evaluate(() => (sessionStorage.getItem("ovis:next-places") ?? "").includes("pay|")));
    await until(() => page.evaluate(() => new Promise<boolean>((done) => {
      indexedDB.open("ovis-next").onsuccess = ({ target }) => {
        const db = (target as IDBOpenDBRequest).result, got = db.transaction("kept").objectStore("kept").get("chat:|pay|left");
        got.onsuccess = () => { db.close(); done((got.result?.view?.entries?.length ?? 0) >= 120); };
      };
    })));
    // hundreds of new entries arrive before a reload (past both the old 50-entry cache and the 400-entry backfill)
    const extra = talk(...Array.from({ length: 420 }, (_, i) => ({ type: "text" as const, text: `Turn ${120 + i}. ${"Details for reading. ".repeat(5)}` }))).map((entry, i) => ({ ...entry, id: `extra-${i}` }));
    pc.chats.get("pay")!.push(...extra);
    await page.reload();
    await see(mark);
    await until(async () => await log.getByText(/^Turn 539\./).count() > 0);
    await until(() => inView(mark));
    equal(await inView(mark), true);
    // live incremental reads while scrolled up do not rewrite IndexedDB
    for (let i = 0; i < 5; i += 1) {
      pc.say("pay", { type: "text", id: `live-${i}`, at: Date.now() + i, text: `Turn ${540 + i}. ${"Details for reading. ".repeat(5)}` });
      await until(async () => await log.getByText(new RegExp(`^Turn ${540 + i}\\.`)).count() > 0);
    }
    await Bun.sleep(100);
    equal(await page.evaluate(() => (window as unknown as { __chatPuts: number }).__chatPuts), 0);
    // going out of sight keeps all 545 entries with `after`, so a second reload still stays at Turn 20
    await page.evaluate(() => { window.dispatchEvent(new Event("pagehide")); });
    await until(() => page.evaluate(() => new Promise<boolean>((done) => {
      indexedDB.open("ovis-next").onsuccess = ({ target }) => {
        const db = (target as IDBOpenDBRequest).result, got = db.transaction("kept").objectStore("kept").get("chat:|pay|left");
        got.onsuccess = () => { db.close(); done((got.result?.view?.entries?.length ?? 0) >= 545 && got.result?.view?.after != null); };
      };
    })));
    equal(await page.evaluate(() => (window as unknown as { __chatPuts: number }).__chatPuts), 1);
    const more = talk(...Array.from({ length: 10 }, (_, i) => ({ type: "text" as const, text: `Turn ${545 + i}. ${"Details for reading. ".repeat(5)}` }))).map((entry, i) => ({ ...entry, id: `more-${i}` }));
    pc.chats.get("pay")!.push(...more);
    await page.reload();
    await see(mark);
    await until(async () => await log.getByText(/^Turn 554\./).count() > 0);
    await until(() => inView(mark));
    equal(await inView(mark), true);
    await Bun.sleep(100);
    equal(await page.evaluate(() => (window as unknown as { __chatPuts: number }).__chatPuts), 0);
  } },

  "a page that is left holds nothing open in the store, or Safari freezes it so and every page after it waits, and keeps what it began once somebody comes back": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "idle" });
    pc.chats.set("pay", talk(...Array.from({ length: 60 }, (_, i) => ({ type: "text" as const, text: `Turn ${i}. ${"Details for reading. ".repeat(5)}` }))));
    await page.addInitScript(`{
      const { transaction } = IDBDatabase.prototype, { commit, abort } = IDBTransaction.prototype;
      globalThis.going = new Set();
      IDBDatabase.prototype.transaction = function (...asked) {
        const all = transaction.apply(this, asked);
        going.add(all);
        all.addEventListener("complete", () => going.delete(all));
        return all;
      };
      IDBTransaction.prototype.commit = function () { going.delete(this); commit.call(this); };
      IDBTransaction.prototype.abort = function () { abort.call(this); going.delete(this); };
    }`);
    await open();
    const log = page.getByRole("log"), has = (): Promise<boolean> => page.evaluate(() => new Promise<boolean>((done) => {
      indexedDB.open("ovis-next").onsuccess = ({ target }) => {
        const db = (target as IDBOpenDBRequest).result, got = db.transaction("kept").objectStore("kept").get("chat:|pay|left");
        got.onsuccess = () => { db.close(); done(got.result !== undefined); };
      };
    }));
    await see(log.getByText(/^Turn 59\./));
    await log.evaluate((el) => { el.scrollBy(0, -1_000); });
    await until(has);
    await until(() => page.evaluate<boolean>("going.size === 0"));
    // it goes out of sight and is left before the store has answered: no task runs between, as in a page that is frozen
    const [before, after] = await page.evaluate<[number, number]>(`new Promise((done) => { indexedDB.open("ovis-next").onsuccess = async ({ target }) => {
      const all = target.result.transaction("kept", "readwrite");
      all.objectStore("kept").delete("chat:|pay|left");
      all.commit();
      const turn = async () => { for (let i = 0; i < 50; i += 1) await null; };
      Object.defineProperty(document, "hidden", { value: true, configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
      await turn();
      const before = going.size;
      dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
      await turn();
      done([before, going.size]);
    }; })`);
    ok(before > 0);
    equal(after, 0);
    equal(await has(), false);
    await page.evaluate(`delete document.hidden; dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }))`);
    await until(has);
  } },

  "what somebody wrote as they left the page is kept where a browser knows no commit, and never goes over what another tab wrote since": { async walk({ page, open }) {
    // Safari 14. And what the store says to a page that was left reaches it only once somebody is back
    await page.addInitScript(`{
      delete IDBTransaction.prototype.commit;
      let left = false;
      const waiting = [];
      addEventListener("pagehide", () => { left = true; }, true);
      addEventListener("pageshow", () => { left = false; for (const say of waiting.splice(0)) say(); });
      for (const what of ["complete", "abort"]) Object.defineProperty(IDBTransaction.prototype, "on" + what, { set(then) { this.addEventListener(what, (event) => { if (left) waiting.push(() => then.call(this, event)); else then.call(this, event); }); } });
    }`);
    const at = "/next/pane/pay/changes", field = (tab: Page): Locator => tab.getByRole("textbox", { name: "Note" });
    await open(at);
    await page.getByRole("button", { name: "payments.ts" }).tap();
    await page.locator('[data-s="+"]').first().tap();
    await page.getByRole("button", { name: "Add a note" }).tap();
    await field(page).fill("one");
    await holds(page, "note:|pay", "one");
    const other = await page.context().newPage();
    await other.goto(new URL(at, page.url()).href);
    await until(async () => await field(other).inputValue() === "one");
    // the last letters and the leaving, with no task between
    await field(page).evaluate(async (box: HTMLTextAreaElement) => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box, "one, two");
      box.dispatchEvent(new Event("input", { bubbles: true }));
      for (let i = 0; i < 50; i += 1) await Promise.resolve();
      dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
    });
    await holds(other, "note:|pay", "one, two");
    await field(other).fill("three");
    await holds(other, "note:|pay", "three");
    await page.evaluate(() => { dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })); });
    await holds(page, "note:|pay", "three");
    await until(async () => await field(page).inputValue() === "three");
    equal(await field(other).inputValue(), "three");
  } },

  "a chat left further up keeps its place over a reload though another tab kept its end meanwhile": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "idle" });
    const turns = (from: number, to: number): Entry[] => talk(...Array.from({ length: to - from }, (_, i) => ({ type: "text" as const, text: `Turn ${from + i}. ${"Details for reading. ".repeat(5)}` }))).map((entry, i) => ({ ...entry, id: `turn-${from + i}` }));
    pc.chats.set("pay", turns(0, 120));
    await open();
    const log = page.getByRole("log"), mark = log.getByText(/^Turn 20\./);
    await see(log.getByText(/^Turn 119\./));
    await until(async () => { await log.evaluate((el) => { el.scrollBy(0, -el.scrollHeight); }); return await mark.count() > 0; });
    await mark.evaluate((el) => el.scrollIntoView());
    await until(() => page.evaluate(() => (sessionStorage.getItem("ovis:next-places") ?? "").includes("pay|")));
    pc.say("pay", ...turns(120, 121));
    await log.getByText(/^Turn 120\./).waitFor({ state: "attached" });
    // that one is told of it last
    const other = await page.context().newPage();
    await other.goto(page.url());
    await see(other.getByRole("log").getByText(/^Turn 120\./));
    await until(async () => (await keptOf(page)).at(-1)?.id === "turn-120");
    // more than is read to find a place that is not here
    pc.chats.get("pay")!.push(...turns(121, 540));
    await page.reload();
    await see(mark);
    await log.getByText(/^Turn 539\./).waitFor({ state: "attached" });
    await until(() => inView(mark));
  } },

  "what came while the store of a device was late is kept once that has caught up": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open();
    await see(page.getByText("원인은 재시도였습니다."));
    const other = await page.context().newPage(), says = async (text: string): Promise<void> => { pc.say("pay", { type: "text", id: text, at: Date.now(), text }); await see(page.getByText(text)); };
    await blocks(other);
    await says("Said before it is late.");
    await until(() => pc.late.length > 0);
    await says("Said while it is late.");
    await letsGo(other);
    await until(async () => (await keptOf(page)).at(-1)?.id === "Said while it is late.");
  } },

  "an old tab with a scrolled-up chat does not overwrite a newer one or push used chats out of the store": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "idle" });
    const long = (prefix: string) => talk(...Array.from({ length: 120 }, (_, i) => ({ type: "text" as const, text: `${prefix} ${i}. ${"Details for reading. ".repeat(5)}` })));
    pc.chats.set("export", long("Export"));
    pc.chats.set("pay", long("Pay"));
    pc.chats.set("retry", talk({ type: "text", text: "Retry fresh." }));
    const scrollUp = async (pane: string, prefix: string, first: boolean): Promise<void> => {
      if (first) await open(`/next/pane/${pane}`);
      else await page.evaluate((id) => navigator.serviceWorker.dispatchEvent(new MessageEvent("message", { data: { open: `/next/pane/${id}` } })), pane);
      const log = page.getByRole("log"), mark = log.getByText(new RegExp(`^${prefix} 20\\.`));
      await see(log.getByText(new RegExp(`^${prefix} 119\\.`)));
      await until(async () => { await log.evaluate((el) => { el.scrollBy(0, -el.scrollHeight); }); return await mark.count() > 0; });
      await mark.evaluate((el) => el.scrollIntoView());
      await until(() => inView(mark));
      await until(() => page.evaluate((id) => new Promise<boolean>((done) => {
        indexedDB.open("ovis-next").onsuccess = ({ target }) => {
          const db = (target as IDBOpenDBRequest).result, got = db.transaction("kept").objectStore("kept").get(`chat:|${id}|left`);
          got.onsuccess = () => { db.close(); done((got.result?.view?.entries?.length ?? 0) >= 120); };
        };
      }), pane));
    };
    await scrollUp("export", "Export", true);
    await scrollUp("pay", "Pay", false);
    // simulate another tab saving a newer copy of `pay` plus 18 newer used chats (evicting `export`), all strictly older than `pagehide`
    const newerAt = await page.evaluate(() => new Promise<number>((done) => {
      indexedDB.open("ovis-next").onsuccess = ({ target }) => {
        const db = (target as IDBOpenDBRequest).result, store = db.transaction("kept", "readwrite").objectStore("kept");
        const g1 = store.get("chat:|pay"), g2 = store.get("chat:|export");
        g2.onsuccess = () => {
          const base = Math.max(g1.result?.at ?? 0, g2.result?.at ?? 0) + 20, payAt = base + 100;
          store.put({ at: payAt, form: 8, view: { from: "record", conversation: "newer", entries: [{ type: "text", id: "fresh", at: payAt, text: "From newer tab" }], before: null, after: "fresh" } }, "chat:|pay");
          for (let i = 0; i < 18; i += 1) store.put({ at: base + 1 + i, form: 8, view: { from: "record", conversation: `used-${i}`, entries: [], before: null, after: null } }, `chat:|used-${i}`);
          store.delete("chat:|export");
          store.transaction.oncomplete = () => { db.close(); done(payAt); };
        };
      };
    }));
    await until(() => page.evaluate((t) => Date.now() > t + 30, newerAt));
    await page.evaluate(() => { window.dispatchEvent(new Event("pagehide")); });
    await Bun.sleep(150);
    // open one more chat so the 20-chat trim runs
    await open("/next/pane/retry");
    await see(page.getByText("Retry fresh."));
    await until(() => page.evaluate(() => new Promise<boolean>((done) => {
      indexedDB.open("ovis-next").onsuccess = ({ target }) => {
        const db = (target as IDBOpenDBRequest).result, range = IDBKeyRange.bound("chat:", "chat:\uffff");
        const keys = db.transaction("kept").objectStore("kept").getAllKeys(range);
        keys.onsuccess = () => { db.close(); done(keys.result.includes("chat:|retry") && keys.result.length <= 20); };
      };
    })));
    const stored = await page.evaluate(() => new Promise<{ pay: { at: number; conversation: string } | null; keys: string[] }>((done) => {
      indexedDB.open("ovis-next").onsuccess = ({ target }) => {
        const db = (target as IDBOpenDBRequest).result, tx = db.transaction("kept").objectStore("kept"), range = IDBKeyRange.bound("chat:", "chat:\uffff");
        const pay = tx.get("chat:|pay"), keys = tx.getAllKeys(range);
        tx.transaction.oncomplete = () => { db.close(); done({ pay: pay.result ? { at: pay.result.at, conversation: pay.result.view?.conversation } : null, keys: keys.result.map(String) }); };
      };
    }));
    deepEqual(stored.pay, { at: newerAt, conversation: "newer" });
    for (let i = 0; i < 18; i += 1) ok(stored.keys.includes(`chat:|used-${i}`), `missing chat:|used-${i} in ${stored.keys.join(", ")}`);
    equal(stored.keys.includes("chat:|export"), false);
  } },

  "reading an already kept chat does not load every kept chat to trim the store": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "idle" });
    pc.chats.set("pay", talk({ type: "text", text: "Start." }));
    pc.chats.set("export", talk({ type: "text", text: "Export ready." }));
    await page.addInitScript(() => {
      const store = window as unknown as { __chatScans?: number };
      store.__chatScans = 0;
      const getAll = Object.getOwnPropertyDescriptor(IDBObjectStore.prototype, "getAll")!.value as (this: IDBObjectStore, query?: IDBValidKey | IDBKeyRange | null, count?: number) => IDBRequest<unknown[]>;
      IDBObjectStore.prototype.getAll = function (query?: IDBValidKey | IDBKeyRange | null, count?: number) {
        if (query instanceof IDBKeyRange && query.lower === "chat:") store.__chatScans = (store.__chatScans ?? 0) + 1;
        return getAll.call(this, query, count);
      };
    });
    const hasEntry = (pane: string, id: string): Promise<boolean> => page.evaluate(([p, entryId]) => new Promise<boolean>((done) => {
      indexedDB.open("ovis-next").onsuccess = ({ target }) => {
        const db = (target as IDBOpenDBRequest).result, got = db.transaction("kept").objectStore("kept").get(`chat:|${p}`);
        got.onsuccess = () => { db.close(); done(got.result?.view?.entries?.some((entry: { id: string }) => entry.id === entryId) === true); };
      };
    }), [pane, id] as const);
    await open();
    await see(page.getByText("Start."));
    await until(() => page.evaluate(() => (window as unknown as { __chatScans: number }).__chatScans >= 1));
    const afterFirst = await page.evaluate(() => (window as unknown as { __chatScans: number }).__chatScans);
    equal(afterFirst, 1);
    // three more reads of the same kept chat update it without scanning every kept chat again
    for (let i = 1; i <= 3; i += 1) {
      pc.chats.get("pay")!.push({ type: "text", id: `step-${i}`, at: Date.now() + i, text: `Step ${i}.` });
      pc.change("pay", { chat: `v${i}` });
      await see(page.getByText(`Step ${i}.`));
      await until(() => hasEntry("pay", `step-${i}`));
    }
    await Bun.sleep(100);
    equal(await page.evaluate(() => (window as unknown as { __chatScans: number }).__chatScans), 1);
    // adding a 21st key still trims the oldest kept chat
    await page.evaluate(() => new Promise<void>((done) => {
      indexedDB.open("ovis-next").onsuccess = ({ target }) => {
        const db = (target as IDBOpenDBRequest).result, tx = db.transaction("kept", "readwrite").objectStore("kept");
        for (let i = 0; i < 19; i += 1) tx.put({ at: i + 1, form: 8, view: { from: "record", conversation: `old-${i}`, entries: [], before: null, after: null } }, `chat:|old-${i}`);
        tx.transaction.oncomplete = () => { db.close(); done(); };
      };
    }));
    await page.evaluate(() => navigator.serviceWorker.dispatchEvent(new MessageEvent("message", { data: { open: "/next/pane/export" } })));
    await see(page.getByText("Export ready."));
    await until(() => page.evaluate(() => new Promise<boolean>((done) => {
      indexedDB.open("ovis-next").onsuccess = ({ target }) => {
        const db = (target as IDBOpenDBRequest).result, range = IDBKeyRange.bound("chat:", "chat:\uffff");
        const keys = db.transaction("kept").objectStore("kept").getAllKeys(range);
        keys.onsuccess = () => { db.close(); done(keys.result.includes("chat:|export") && !keys.result.includes("chat:|old-0") && keys.result.length === 20); };
      };
    })));
    equal(await page.evaluate(() => (window as unknown as { __chatScans: number }).__chatScans), 2);
  } },
  "an agent starts with its first message, the model and the effort that somebody chose, and an old PC is not asked for them": { async walk({ page, pc, open }) {
    const [claude, ...others] = pc.agents, start = page.getByRole("button", { name: "Start", exact: true }), startOf = () => (pc.layouts.at(-1) as { start?: Start } | undefined)?.start;
    pc.agents = [{ ...claude!, efforts: ["low", "high", "max"], models: true, first: true }, ...others];
    pc.offers.set("claude", { models: [{ id: "opus", name: "Opus 5.6", efforts: ["low", "high", "max"], usual: "high" }, { id: "haiku", name: "Haiku 5.5", efforts: ["low"], usual: null }] });
    await open("/next/new");
    const model = page.getByRole("combobox", { name: "Model" }), effort = page.getByRole("combobox", { name: "Effort" }), first = page.getByRole("textbox", { name: "First message (optional)" });
    await picks(page, "Claude Code");
    await model.selectOption("Opus 5.6");
    await effort.selectOption("max");
    // an effort that the next model does not have does not go along
    await model.selectOption("Haiku 5.5");
    equal(await effort.inputValue(), "");
    deepEqual(await effort.getByRole("option").allTextContents(), ["Agent default", "low"]);
    await effort.selectOption("low");
    await first.fill("Fix the login\nand its tests");
    // it waits here for whoever looks something up in between
    await open("/next/");
    await open("/next/new");
    equal(await first.inputValue(), "Fix the login\nand its tests");
    await model.selectOption("Haiku 5.5");
    await effort.selectOption("low");
    await start.tap();
    await until(() => pc.typed.some((line) => line.endsWith("gets Fix the login\nand its tests")));
    const { first: told, ...how } = startOf()!;
    deepEqual([how, told?.text], [{ agent: "claude", model: "haiku", effort: "low" }, "Fix the login\nand its tests"]);
    // it is one message, though the page and the PC both send it
    await see(page.getByRole("heading", { name: "Claude Code" }));
    await until(() => (pc.asked.get(told!.request) ?? 0) > 1);
    equal(pc.typed.filter((line) => line.includes("Fix the login\nand its tests") && line.includes(" gets ")).length, 1);
    await open("/next/new");
    equal(await first.inputValue(), "");
    // more than a message holds is not cut, and does not go
    await first.fill("x".repeat(20_001));
    await see(page.getByText(/a message has 20,000 characters at most/));
    equal(await start.isDisabled(), true);
    /** Presses Start, and is back once that has come to the PC, which takes three seconds for it. */
    const starts = async (): Promise<void> => {
      pc.delayMs = 3_000;
      pc.came.length = 0;
      await start.tap();
      await see(page.getByText("Starting…"));
      await until(() => pc.came.includes("/v1/layout"));
      pc.delayMs = 0;
    };
    // whoever comes back while it starts, and writes only a name, finds the message again where it was refused
    await first.fill("And the footer");
    pc.refuses = "No";
    await starts();
    await page.evaluate("navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { open: '/next/pane/count' } }))");
    await until(() => page.url().endsWith("/next/pane/count"));
    await page.goBack();
    const name = page.getByRole("textbox", { name: "Optional workspace label" });
    await name.fill("footer");
    equal(await first.inputValue(), "");
    await until(async () => (await page.evaluate<string>("sessionStorage.getItem('ovis:next-new-work') ?? ''")).includes("And the footer") && !(await page.evaluate<string>("sessionStorage.getItem('ovis:next-new-work') ?? ''")).includes("going:"));
    pc.refuses = null;
    await open("/next/new");
    deepEqual([await name.inputValue(), await first.inputValue()], ["footer", "And the footer"]);
    // a phone throws the page away while the PC starts it: nobody knows what came of it, and the folder and words stay without the name
    const folder = page.getByRole("textbox", { name: "Directory", exact: true });
    await folder.fill("/home/me/notes");
    await first.fill("And the logout");
    await starts();
    const withFirst = await page.evaluate<string>("sessionStorage.getItem('ovis:next-new-work') ?? ''");
    ok(withFirst.includes("going:") && withFirst.includes("/home/me/notes") && withFirst.includes("And the logout") && !withFirst.includes("footer"), withFirst);
    await open("/next/new");
    await see(page.getByText(/It may have started all the same/));
    deepEqual([await folder.inputValue(), await name.inputValue(), await first.inputValue()], ["/home/me/notes", "", "And the logout"]);
    // also where the page died before the request could reject, leaving the going entry in storage
    await page.evaluate((kept) => { sessionStorage.setItem("ovis:next-new-work", kept); }, withFirst);
    await open("/next/new");
    await see(page.getByText(/It may have started all the same/));
    deepEqual([await folder.inputValue(), await name.inputValue(), await first.inputValue()], ["/home/me/notes", "", "And the logout"]);
    equal((await page.evaluate<string>("sessionStorage.getItem('ovis:next-new-work') ?? ''")).includes("going:"), false);
    // without a first message, a changed folder still stays with the warning while the name does not leak
    await first.fill("");
    await name.fill("Diary");
    await starts();
    const onlyFolder = await page.evaluate<string>("sessionStorage.getItem('ovis:next-new-work') ?? ''");
    ok(onlyFolder.includes("going:") && onlyFolder.includes("/home/me/notes") && !onlyFolder.includes("Diary"), onlyFolder);
    await open("/next/new");
    await see(page.getByText(/It may have started all the same/));
    deepEqual([await folder.inputValue(), await name.inputValue()], ["/home/me/notes", ""]);
    await page.evaluate((kept) => { sessionStorage.setItem("ovis:next-new-work", kept); }, onlyFolder);
    await open("/next/new");
    await see(page.getByText(/It may have started all the same/));
    deepEqual([await folder.inputValue(), await name.inputValue()], ["/home/me/notes", ""]);
    equal((await page.evaluate<string>("sessionStorage.getItem('ovis:next-new-work') ?? ''")).includes("going:"), false);
    // and starting then runs in the restored folder without the old name
    await start.tap();
    // each start above comes to the PC as late as this one, also those of a page that is gone: the last of them is not always this one
    await until(() => (pc.layouts as { folder?: string; name?: string }[]).some(({ folder, name }) => folder === "/home/me/notes" && name === undefined));
    await see(page.getByRole("heading", { name: "Claude Code" }));
    await open("/next/new");
    // a plain terminal hears nothing
    await picks(page, "Shell");
    equal(await first.count() + await model.count(), 0);
  } },

  "what an agent was started with is there in its terminal once it ended before anybody saw it take that": { async walk({ page, pc, open }) {
    const [claude, ...others] = pc.agents;
    pc.agents = [{ ...claude!, first: true }, ...others];
    await page.clock.install();
    await open("/next/new");
    await picks(page, "Claude Code");
    await page.getByRole("textbox", { name: "First message (optional)" }).fill("Fix the login");
    await page.getByRole("button", { name: "Start", exact: true }).tap();
    await see(page.getByRole("heading", { name: "Claude Code" }));
    const pane = decodeURIComponent(new URL(page.url()).pathname.split("/").at(-1)!);
    await see(page.getByText("Fix the login"));
    await page.clock.fastForward("01:00");
    await see(page.getByText("Fix the login"));
    pc.change(pane, { agent: null, title: "sh" });
    await open(`/next/pane/${encodeURIComponent(pane)}/terminal`);
    await page.clock.fastForward("01:00");
    const line = page.getByRole("status").filter({ hasText: "It was started with: Fix the login" });
    await see(line);
    await line.getByRole("button", { name: "Dismiss" }).tap();
    await gone(line);
  } },

  "what an agent was started with is there in its terminal at once also where the PC was slow to say that it has it": { async walk({ page, pc, open }) {
    const [claude, ...others] = pc.agents;
    pc.agents = [{ ...claude!, first: true }, ...others];
    // no answer comes for it until the page is left
    const held = Promise.withResolvers<void>();
    await page.route(/\/v1\/panes\/[^/]+\/message/, async (route) => { await held.promise; await route.continue().catch(() => {}); });
    await page.clock.install();
    await open("/next/new");
    await picks(page, "Claude Code");
    await page.getByRole("textbox", { name: "First message (optional)" }).fill("Fix the login");
    await page.getByRole("button", { name: "Start", exact: true }).tap();
    await see(page.getByRole("heading", { name: "Claude Code" }));
    const pane = decodeURIComponent(new URL(page.url()).pathname.split("/").at(-1)!);
    await see(page.getByText("Fix the login"));
    await page.clock.fastForward("01:00");
    await see(page.getByText("Fix the login"));
    held.resolve();
    pc.change(pane, { agent: null, title: "sh" });
    await open(`/next/pane/${encodeURIComponent(pane)}/terminal`);
    const line = page.getByRole("status").filter({ hasText: "It was started with: Fix the login" });
    await see(line);
    await line.getByRole("button", { name: "Dismiss" }).tap();
    await gone(line);
  } },

  "an agent starts as the settings of today's client say, unless somebody chooses otherwise this once": { async walk({ page, pc, open }) {
    const folder = "/home/me/notes", begins = async (more: object) => {
      await until(() => pc.typed.at(-1) === JSON.stringify({ do: "new_workspace", folder, ...more }));
      await until(() => new URL(page.url()).pathname.startsWith("/next/pane/"));
    };
    await page.addInitScript(`localStorage.setItem("ovis:settings", '{"claudeLaunchMode":"bypassPermissions","claudeLaunchModel":"opus[1m]","claudeLaunchEffort":"high","codexLaunchMode":"fullAccess"}'); localStorage.setItem("ovis:recent-directories:local", '["${folder}","${folder}/","/tmp/once"]')`);
    await open("/next/new");
    await page.getByRole("button", { name: "notes", exact: true }).tap();
    equal(await page.getByRole("button", { name: "once" }).count(), 0);
    await picks(page, "Claude Code");
    await see(page.getByText("Starts with opus[1m] · high, as in your settings."));
    const may = page.getByRole("combobox", { name: "Permissions" }), start = page.getByRole("button", { name: "Start", exact: true });
    // but for what it may do without asking: of that the PC has nothing, and this browser alone does not say it
    equal(await may.inputValue(), "");
    await start.tap();
    await begins({ start: { agent: "claude", model: "opus[1m]", effort: "high" } });

    await open("/next/new");
    await page.getByRole("button", { name: "notes", exact: true }).tap();
    await may.selectOption("Accept edits");
    await start.tap();
    await begins({ start: { agent: "claude", permission: "acceptEdits", model: "opus[1m]", effort: "high" } });

    await open("/next/new");
    await page.getByRole("button", { name: "notes", exact: true }).tap();
    equal(await may.inputValue(), "");
    await page.getByRole("textbox", { name: "Optional workspace label" }).fill("Diary");
    await start.tap();
    await begins({ name: "Diary", start: { agent: "claude", model: "opus[1m]", effort: "high" } });

    // nothing goes along that this PC does not know of it
    await open("/next/new");
    equal(await page.getByText(/It may have started all the same/).count(), 0);
    await page.getByRole("button", { name: "notes", exact: true }).tap();
    await picks(page, "Codex");
    equal(await may.count(), 0);
    await start.tap();
    await begins({ start: { agent: "codex" } });

    // an earlier conversation goes on as it was, whatever the settings say, but for what is chosen on the form
    await open("/next/new/checkout/earlier");
    const talks = page.getByRole("button", { name: /환불 메일 문구/ }), goesOn = async (more: object) => { await talks.tap(); await until(() => pc.typed.at(-1) === JSON.stringify({ do: "new_tab", workspace: "checkout", folder: "/home/me/shop", start: { agent: "codex", resume: "a2b4", ...more } })); };
    await goesOn({});
  } },

  "an agent starts as it was chosen on the PC, on a phone that never saw those settings and on one that has others": { async walk({ page, pc, pcs, open }) {
    const mini = pcs.get("mini")!, may = page.getByRole("combobox", { name: "Permissions" }), start = page.getByRole("button", { name: "Start", exact: true }), claude = { tap: () => picks(page, "Claude Code") }, codex = { tap: () => picks(page, "Codex") }, agy = { tap: () => picks(page, "Antigravity") };
    const chosen = (of: ScriptedPc, settings: NonNullable<Pc["settings"]>): void => { of.put({ ...of.entities.get("pc") as Pc, settings }); }, startOf = (change: unknown) => (change as { start?: Start } | undefined)?.start;
    const starts = async (of: ScriptedPc, start: Start) => { await until(() => startOf(of.layouts.at(-1))?.agent === start.agent); deepEqual(startOf(of.layouts.at(-1)), start); of.layouts.length = 0; };
    const [first, second, third, ...others] = pc.agents;
    pc.agents = mini.agents = [first!, { ...second!, permissions: ["readOnly", "fullAccess"] }, { ...third!, permissions: ["on"] }, ...others];
    chosen(pc, { claudeLaunchMode: "plan", claudeLaunchModel: "haiku", codexLaunchMode: "readOnly" });
    await open("/next/new");
    await claude.tap();
    await see(page.getByText("Starts with haiku, as in your settings."));
    equal(await may.inputValue(), "plan");
    // what may have begun is not begun once more as the settings said before
    pc.loseNext = 1;
    await start.tap();
    await see(page.getByRole("button", { name: "Start all the same" }));
    chosen(pc, { claudeLaunchMode: "acceptEdits", claudeLaunchModel: "", codexLaunchMode: "readOnly" });
    await until(async () => await may.inputValue() === "acceptEdits");
    pc.layouts.length = 0;
    await start.tap();
    await starts(pc, { agent: "claude", permission: "acceptEdits" });

    // what is chosen this once for an agent goes with its conversation, whatever another one starts with
    await open("/next/new/checkout");
    await claude.tap();
    await may.selectOption("Plan");
    await codex.tap();
    equal(await may.inputValue(), "readOnly");
    await page.getByRole("button", { name: "Go on with an earlier conversation" }).tap();
    await page.getByRole("button", { name: /결제 화면의 느린 첫 그림/ }).tap();
    await starts(pc, { agent: "claude", resume: "c3d9", permission: "plan" });

    // what this phone kept of them, in today's client, may be older or another PC's
    await page.evaluate(`localStorage.setItem("ovis:settings", JSON.stringify({ claudeLaunchMode: "bypassPermissions", claudeLaunchModel: "opus", codexLaunchMode: "fullAccess", agentPermissions: { agy: "on" } }))`);
    chosen(pc, { claudeLaunchMode: "default", claudeLaunchModel: "", agentPermissions: {} });
    await open("/next/new");
    for (const [agent, permission] of [[claude, ""], [agy, ""], [codex, ""]] as const) {
      await agent.tap();
      await see(may);
      equal(await may.inputValue(), permission);
    }
    equal(await page.getByText(/^Starts with/).count(), 0);
    // but one that lets the agent do less than it does by itself counts, also where only this phone has it
    await page.evaluate(`localStorage.setItem("ovis:settings", JSON.stringify({ codexLaunchMode: "readOnly" }))`);
    await open("/next/new");
    await codex.tap();
    await see(may);
    equal(await may.inputValue(), "readOnly");
    chosen(pc, { claudeLaunchMode: "default", claudeLaunchModel: "", codexLaunchMode: "readOnly", agentPermissions: { pi: "on" }, agentModels: {} });
    await until(async () => await may.inputValue() === "readOnly");
    await claude.tap();

    // on another PC the settings of this one hold, and what nobody chose in them is as that one was told
    chosen(mini, { claudeLaunchMode: "bypassPermissions", claudeLaunchModel: "opus", claudeLaunchEffort: "high", codexLaunchMode: "fullAccess", codexLaunchModel: "gpt", agentPermissions: { agy: "on" }, agentModels: { agy: { model: "flash", effort: "" } } });
    await page.getByRole("button", { name: "맥미니" }).tap();
    await see(may);
    equal(await may.inputValue(), "");
    // also what was put back to what the agent does by itself, which stands nowhere
    await agy.tap();
    equal(await may.inputValue(), "");
    equal(await page.getByText(/^Starts with/).count(), 0);
    await codex.tap();
    await see(page.getByText("Starts with gpt, as in your settings."));
    equal(await may.inputValue(), "readOnly");
    await start.tap();
    await starts(mini, { agent: "codex", permission: "readOnly", model: "gpt" });
  } },

  "new work: on a phone a long name among the recent folders leaves the short ones to be read": { async walk({ page, open }) {
    await open("/next/");
    await page.evaluate("localStorage.setItem('ovis:recent-directories:local', JSON.stringify(['/srv/feature-payment-retry-with-the-same-key', '/srv/fix-login', '/srv/feat-refunds']))");
    await page.getByRole("link", { name: "New work · 쓰래드리퍼" }).tap();
    const recent = page.getByRole("list", { name: "Recent folders" });
    await see(recent);
    for (const name of ["shop", "fix-login", "feat-refunds"]) ok(await recent.getByText(name, { exact: true }).evaluate((one) => one.scrollWidth <= one.clientWidth), `${name} is cut off`);
    ok(await page.evaluate("document.documentElement.scrollWidth <= innerWidth"));
  } },

  "new work: a new project gets its folder from a phone, a hidden folder is found, and so is every recent one": { async walk({ page, pc, open }) {
    pc.files.set("/home/me/.config/app/a.md", "");
    pc.files.set("/home/me/shop/old/a.md", "");
    pc.locked.add("/home/me");
    await open("/next/");
    // today's Ovis keeps them too
    await page.evaluate("localStorage.setItem('ovis:recent-directories:local', JSON.stringify(Array.from({ length: 9 }, (_, n) => `/srv/work${n}`)))");
    await page.getByRole("link", { name: "New work · 쓰래드리퍼" }).tap();
    const folder = page.getByRole("textbox", { name: "Directory", exact: true }), recent = page.getByRole("list", { name: "Recent folders" }).getByRole("button"), name = page.getByRole("textbox", { name: "New folder" });
    await see(recent);
    const shown = await recent.count();
    await page.getByRole("button", { name: /^Show more \+/ }).tap();
    await page.getByRole("button", { name: "work8" }).tap();
    equal(await folder.inputValue(), "/srv/work8");
    ok(await recent.count() > shown);
    await folder.fill("/home/me/shop");
    await page.getByRole("button", { name: "Browse" }).tap();
    await page.getByRole("button", { name: "Folder above" }).tap();
    await see(page.getByRole("button", { name: "shop", exact: true }));
    ok(!await page.getByRole("button", { name: ".config" }).isVisible());
    // this one takes nothing
    equal(await page.getByRole("button", { name: "New folder" }).count(), 0);
    await page.getByRole("button", { name: "Show hidden files" }).tap();
    await see(page.getByRole("button", { name: ".config" }));
    await page.getByRole("button", { name: "shop", exact: true }).tap();
    await see(page.getByRole("button", { name: "old", exact: true }));
    await page.getByRole("button", { name: "New folder" }).tap();
    await name.fill("old");
    await name.press("Enter");
    await see(page.getByText("Something of this name is there already."));
    // nothing begins beside a folder that has only its name yet
    const begin = page.getByRole("button", { name: "Start", exact: true });
    ok(await begin.isDisabled());
    await see(page.getByText("Make the new folder first, or cancel it."));
    // whoever thinks better of it while it is made stays where they are, and so does who goes elsewhere
    const { promise: slow, resolve: answer } = Promise.withResolvers<void>();
    pc.making = slow;
    for (const leave of [() => name.press("Escape"), () => page.getByTitle("Cancel").tap(), () => page.getByRole("button", { name: "Browse" }).tap()]) {
      if (await name.count() === 0) await page.getByRole("button", { name: "New folder" }).tap();
      await name.fill(`left${pc.made}`);
      await page.getByRole("button", { name: "Make", exact: true }).tap();
      await until(() => page.getByRole("button", { name: "Make", exact: true }).isDisabled());
      ok(await begin.isDisabled());
      await leave();
      await gone(name);
    }
    ok(await begin.isEnabled());
    await page.getByRole("button", { name: "Browse" }).tap();
    await page.getByRole("button", { name: "New folder" }).tap();
    await name.fill("left4");
    await page.getByRole("button", { name: "Make", exact: true }).tap();
    await until(() => pc.made === 5);
    await page.getByRole("button", { name: "old", exact: true }).tap();
    answer();
    await page.waitForTimeout(300);
    equal(await folder.inputValue(), "/home/me/shop/old");
    await page.getByRole("button", { name: "Folder above" }).tap();
    await see(page.getByRole("button", { name: "left4", exact: true }));
    // Enter there begins nothing, and what was made is the folder that is meant
    await name.fill("새 가게/api");
    await name.press("Enter");
    await until(async () => await folder.inputValue() === "/home/me/shop/새 가게/api");
    ok(pc.files.has("/home/me/shop/새 가게/api/.made"));
    await see(page.getByText("No folders here."));
    equal(pc.layouts.length, 0);
    await picks(page, "Codex");
    await page.getByRole("button", { name: "Start", exact: true }).tap();
    await until(() => pc.typed.at(-1) === JSON.stringify({ do: "new_workspace", folder: "/home/me/shop/새 가게/api", start: { agent: "codex" } }));
  } },

  "the theme, the language and the quick replies chosen on another device are here on a new phone, and later ones come too": { async walk({ page, pc, open }) {
    const chosen = (settings: NonNullable<Pc["settings"]>): void => { pc.put({ ...pc.entities.get("pc") as Pc, settings }); }, looks = (lang: string, theme: string, palette: string) => see(page.locator(`html[lang="${lang}"][data-theme="${theme}"][data-palette="${palette}"]`));
    const here = { theme: "light", darkTheme: "tokyo-night", lightTheme: "catppuccin-latte", language: "ko", showQuickReplies: true, quickReplies: ["continue", "yes", "no", "commit and push", "retry"] };
    pc.gone("question:q1");
    pc.change("pay", { status: "idle" });
    chosen(here);
    // whatever Playwright asks a page counts as somebody's touch of it
    await page.addInitScript(`{ let touched = false; for (const kind of ["pointerdown", "keydown"]) addEventListener(kind, () => { touched = true; }, true); Object.defineProperty(navigator, "userActivation", { value: { get hasBeenActive() { return touched; } } }); }`);
    await open();
    await looks("ko", "light", "catppuccin");
    // five in English that nobody chose stand in every record of today's client
    await see(page.getByRole("button", { name: "계속", exact: true }));
    // the next page has them from the first thing it draws, also while the PC is away
    await page.addInitScript(`new MutationObserver((_, seen) => { if (document.getElementById("root")?.firstChild) { const { lang, dataset } = document.documentElement; window.first = [lang, dataset.theme, dataset.palette].join(" "); seen.disconnect(); } }).observe(document, { childList: true, subtree: true })`);
    await page.reload();
    await see(page.getByRole("button", { name: "계속", exact: true }));
    equal(await page.evaluate("window.first"), "ko light catppuccin");

    // what this phone kept holds until the PC answers, whatever that said the last time; then its word does
    const keeps = (theme: string) => page.evaluate(`localStorage.setItem("ovis:settings", JSON.stringify({ ...JSON.parse(localStorage.getItem("ovis:settings")), theme: "${theme}" }))`);
    await written(page);
    pc.off = true;
    for (const does of [() => keeps("dark"), () => looks("ko", "dark", "tokyo-night")]) {
      await page.reload();
      await page.getByText(/^대답이 없어요/).first().waitFor({ state: "attached" });
      await does();
    }
    pc.off = false;
    await looks("ko", "light", "catppuccin");
    // another window of this phone may have kept it before this one hears of it
    await keeps("dark");
    chosen({ ...here, theme: "dark" });
    await looks("ko", "dark", "tokyo-night");

    // one is chosen elsewhere while somebody writes here: nothing of theirs is lost to it
    await box(page).fill("반쯤 쓴 말");
    await box(page).tap();
    await page.evaluate("window.same = true");
    chosen({ ...here, theme: "light", lightTheme: "amber", language: "en", quickReplies: ["ship it"] });
    await looks("ko", "light", "amber");
    await box(page).fill("");
    await see(page.getByRole("button", { name: "ship it" }));
    equal(await page.evaluate("window.same"), true);
    await page.reload();
    await looks("en", "light", "amber");
  } },

  "over the message box stands only what somebody turned on, and it comes and goes while the page is open": { async walk({ page, pc, open }) {
    const chosen = (showQuickReplies: boolean): void => { pc.put({ ...pc.entities.get("pc") as Pc, settings: { showQuickReplies } }); };
    const reply = page.getByRole("button", { name: "continue" }), suggested = page.getByRole("button", { name: "run the load test" });
    pc.gone("question:q1");
    pc.change("pay", { status: "idle", suggestion: "run the load test" });
    // what its service worker fetches cannot be held back
    await page.context().addInitScript("delete Navigator.prototype.serviceWorker");
    await open();
    // what the agent suggests stands in the empty box as before, where it takes no room
    await until(async () => await box(page).getAttribute("placeholder") === "run the load test");
    deepEqual([await reply.count(), await suggested.count()], [0, 0]);
    await page.evaluate("window.same = true");
    chosen(true);
    await see(reply);
    equal(await suggested.count(), 0);
    // another window of this device hears of others while it still loads what takes them over, and goes by the last
    const other = await page.context().newPage(), loaded = Promise.withResolvers<void>(), asked = other.waitForRequest(/\/assets\/taken-/);
    await other.route(/\/assets\/taken-/, async (route) => { await loaded.promise; await route.continue(); });
    await other.goto(page.url());
    await asked;
    for (let left = 19; left >= 0; left--) { chosen(left === 0); await Bun.sleep(20); }
    loaded.resolve();
    await see(other.getByRole("button", { name: "continue" }));
    await see(reply);
    // this one is each device's own: that window has today's settings open
    await other.evaluate(`localStorage.setItem("ovis:settings", JSON.stringify({ ...JSON.parse(localStorage.getItem("ovis:settings")), suggestionChip: true }))`);
    await see(suggested);
    chosen(false);
    await gone(reply);
    ok(await suggested.isVisible());
    equal(await page.evaluate("window.same"), true);
    // and where no box was there yet to hear of it
    await page.goto(new URL("/next/pane/pay/terminal", page.url()).href);
    const toChat = page.getByRole("link", { name: "Chat", exact: true });
    await see(toChat);
    equal(await box(page).count(), 0);
    await other.evaluate(`localStorage.setItem("ovis:settings", JSON.stringify({ ...JSON.parse(localStorage.getItem("ovis:settings")), suggestionChip: false }))`);
    await toChat.tap();
    await until(async () => await box(page).getAttribute("placeholder") === "run the load test");
    // what another window writes is here a moment later
    await gone(suggested);
  } },

  "a phone keeps the colours it has where only something else was chosen for all devices": { async walk({ page, pc, open }) {
    pc.put({ ...pc.entities.get("pc") as Pc, settings: { showThinking: true } });
    await open();
    await until(() => page.evaluate<boolean>(`!!JSON.parse(localStorage.getItem("ovis:settings") ?? "{}").showThinking`));
    await page.emulateMedia({ colorScheme: "dark" });
    await see(page.locator('html[data-theme="dark"][data-palette="codex"]'));
  } },

  "new work that nobody answered for is not called a failure, and whoever left it stays where they went": { async walk({ page, pc, open }) {
    await open("/next/");
    await page.getByRole("link", { name: "New work · 쓰래드리퍼" }).tap();
    pc.loseNext = 1;
    await page.getByRole("button", { name: "Start", exact: true }).tap();
    await see(page.getByText(/It may have started all the same/));
    pc.delayMs = 400;
    await page.getByRole("button", { name: "Start all the same" }).tap();
    await page.goBack();
    await until(() => pc.typed.length === 2);
    await Bun.sleep(500);
    equal(new URL(page.url()).pathname, "/next/");
    // nor does it lead away from the next work somebody begins
    await page.getByRole("link", { name: "New work · 쓰래드리퍼" }).tap();
    await Bun.sleep(300);
    await see(page.getByRole("button", { name: "Start", exact: true }));
    equal(new URL(page.url()).pathname, "/next/new");
  } },

  "what a restart stopped is offered again: all of it, one by one, or in its own terminal": { async walk({ page, pc, pcs, open }) {
    const stop = (where: ScriptedPc, ...names: string[]): void => {
      const panes = names.map((pane) => ({ pane, agent: (where.entities.get(`pane:${pane}`) as Pane).agent!, at: Date.now() - 60_000 }));
      for (const { pane } of panes) { where.gone(`question:q1`); where.change(pane, { agent: null, status: "unknown" }); }
      where.put({ ...where.entities.get("pc") as Pc, stopped: { restart: "r1", panes } });
    };
    stop(pc, "pay", "count");
    await open("/next/");
    await see(page.getByText("2 agent sessions were stopped by the restart."));
    pc.busy.add("count");
    await page.getByRole("button", { name: "Restore all" }).tap();
    // what could not be started says why, and stays offered
    await see(page.getByText("Not restored: 1. Something runs in the pane now: nothing was started."));
    await see(page.getByText("1 agent session was stopped by the restart."));
    await page.getByRole("button", { name: "Choose…" }).tap();
    pc.busy.clear();
    await page.getByRole("button", { name: "Restore", exact: true }).tap();
    await gone(page.getByText(/stopped by the restart/));
    deepEqual(pc.typed, ["start pay", "start count", "start count"]);

    // of another PC too, and nothing comes back that somebody let be
    const mini = pcs.get("mini")!, other = [...mini.entities.values()].find((one): one is Pane => one.kind === "pane" && one.agent !== null)!;
    stop(mini, other.id);
    await see(page.getByText("1 agent session was stopped by the restart."));
    await page.getByRole("button", { name: "Not now" }).tap();
    await gone(page.getByText(/stopped by the restart/));
    deepEqual(mini.typed, [`leave ${other.id}`]);

    stop(pc, "pay");
    await open("/next/pane/pay");
    await see(page.getByText(/^Claude Code ran here until the restart/));
    equal(await page.getByRole("link", { name: "Earlier sessions…" }).last().getAttribute("href"), "/next/new/checkout/earlier");
    // it is of this terminal alone
    await page.locator("main a[href='/next/pane/export']").first().tap();
    await see(page.getByRole("heading", { name: "내보내기 버튼" }));
    await gone(page.getByText(/ran here until the restart/));
    // whose agent had a chat, and has it again when it is back
    await page.locator("main a[href='/next/pane/pay']").first().tap();
    // and stays in sight while it starts
    pc.delayMs = 1_500;
    await page.getByRole("button", { name: "Restore", exact: true }).tap();
    await see(page.getByRole("button", { name: "Restoring…" }));
    await gone(page.getByText(/ran here until the restart/));
    equal(pc.typed.at(-1), "start pay");
    await see(page.getByRole("combobox", { name: "Message Claude…" }));
    equal(new URL(page.url()).pathname, "/next/pane/pay");
  } },

  "new work says where it starts, also when only one PC of several can be reached": { async walk({ page, pcs, open }) {
    pcs.get("hatch")!.old = true;
    await page.addInitScript(`localStorage.setItem("ovis:pc-order", '["mini","local","hatch"]')`);
    await open("/next/");
    await page.getByRole("link", { name: "New work · 맥미니" }).tap();
    const choice = page.getByRole("group", { name: "PC", exact: true }).getByRole("button");
    await see(choice.first());
    equal(await page.getByRole("button", { name: "맥미니", pressed: true }).count(), 1);
    await page.goBack();
    pcs.get("mini")!.off = true;
    pcs.get("mini")!.cut();
    await see(page.getByRole("region", { name: "맥미니" }).getByText(/^No answer\./));
    await page.getByRole("link", { name: "New work · 쓰래드리퍼" }).tap();
    await see(choice);
    deepEqual([await choice.allTextContents(), await choice.getAttribute("aria-pressed")], [["쓰래드리퍼"], "true"]);
  } },

  "a file that was open last stands behind the list of a phone as it was left": { async walk({ page, open }) {
    await open("/next/pane/pay/changes");
    await see(page.getByText("payments.ts").first());
    await openList(page, open);
    await see(page.getByRole("dialog"));
    await see(page.getByText("payments.ts").first());
    equal(await page.getByText("This terminal is not open any more.").count(), 0);
  } },

  "an earlier conversation is not opened twice, and what may have begun is begun once more only as it was": { async walk({ page, pc, open }) {
    await open("/next/new/checkout/earlier");
    const talk = page.getByRole("button", { name: /환불 메일 문구/ }), wanted = JSON.stringify({ do: "new_tab", workspace: "checkout", folder: "/home/me/shop", start: { agent: "codex", resume: "a2b4" } });
    pc.loseNext = 1;
    pc.delayMs = 400;
    await talk.tap();
    // a phone that is turned meanwhile keeps what was begun
    await page.setViewportSize({ width: 844, height: 390 });
    await see(page.getByText(/It may have started all the same/));
    equal(await talk.isDisabled(), true);
    pc.delayMs = 0;
    await page.getByRole("button", { name: "Start all the same" }).tap();
    await see(page.getByRole("heading", { name: "Codex" }));
    deepEqual(pc.typed, [wanted, wanted]);

    // an agent changes to another conversation, which no list tells
    await open("/next/new/checkout/earlier");
    await see(talk);
    const all = pc.earlier.get("/home/me/shop")!;
    pc.earlier.set("/home/me/shop", all.map((one) => one.resume === "a2b4" ? { ...one, pane: "pay" } : one));
    await talk.tap();
    await until(() => new URL(page.url()).pathname === "/next/pane/pay");
    equal(pc.typed.length, 2);
  } },

  "the question before a workspace is closed goes away with the workspace it asks about": { async walk({ page, pc, open }) {
    await open("/next/pane/pay");
    await page.getByRole("button", { name: "More" }).tap();
    await page.getByRole("button", { name: "Close workspace" }).tap();
    await see(page.getByText(/terminals in it end/));
    // as a tapped alert does
    await page.evaluate("navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { open: '/next/pane/count' } }))");
    await gone(page.getByText(/terminals in it end/));
    deepEqual(pc.typed, []);
  } },

  "whoever looks at a pane that ends goes to the one beside it, and from the last of a workspace to the list": { async walk({ page, pc, open }) {
    const stands = (path: string): Promise<void> => page.waitForURL(`**${path}`), over = page.getByText("This terminal is not open any more.");
    pc.gone("question:q1");
    await open("/next/");
    await page.getByRole("link", { name: /brave-valley/ }).first().tap();
    await stands("/next/pane/count");
    pc.ends("count");
    await stands("/next/pane/log/terminal");
    // which is there in place of it: a phone's own back does not lead to what has ended
    await page.goBack();
    await stands("/next/");
    // the list of a phone stays open, and has the one beside it behind it
    await page.getByRole("link", { name: /checkout-api/ }).first().tap();
    await stands("/next/pane/pay");
    await page.getByRole("link", { name: "Back", exact: true }).tap();
    await see(page.getByRole("dialog"));
    pc.ends("pay");
    await see(page.getByRole("heading", { name: "내보내기 버튼", includeHidden: true }));
    await stands("/next/");
    await page.touchscreen.tap(380, 500);
    await stands("/next/pane/export");
    // or nothing, where nothing is left
    await page.getByRole("link", { name: "Back", exact: true }).tap();
    await stands("/next/");
    await page.getByRole("link", { name: /환불 화면/ }).first().tap();
    await stands("/next/pane/refund");
    pc.ends("refund");
    await stands("/next/");
    await see(page.getByRole("dialog"));
    await until(async () => await over.count() === 0);
    // an address of what was not there is not answered with something else
    await open("/next/pane/refund");
    await see(over);
    await stands("/next/pane/refund");
    await page.getByRole("link", { name: "Open the last one" }).tap();
    await stands("/next/pane/export");
  } },

  "what comes in while a phone goes back from a pane that ended does not leave that behind its list": { async walk({ page, pc, open }) {
    // a phone takes a moment for it
    await page.addInitScript(() => {
      const go = history.go.bind(history), { navigation } = window as unknown as { navigation?: { traverseTo(key: string): unknown } }, to = navigation?.traverseTo.bind(navigation);
      history.go = (by) => { setTimeout(go, 500, by); };
      if (navigation) navigation.traverseTo = (key) => { const committed = new Promise<void>((done) => { setTimeout(() => { to!(key); done(); }, 500); }); return { committed, finished: committed }; };
    });
    pc.gone("question:q1");
    await open("/next/");
    await page.getByRole("link", { name: /환불 화면/ }).first().tap();
    await until(() => new URL(page.url()).pathname === "/next/pane/refund");
    pc.ends("refund");
    await Bun.sleep(100);
    pc.change("count", { title: "another name" });
    await Bun.sleep(100);
    equal(await page.getByText("This terminal is not open any more.").count(), 0);
    await until(() => new URL(page.url()).pathname === "/next/");
    await see(page.getByRole("dialog"));
    await Bun.sleep(200);
    equal(await page.getByText("This terminal is not open any more.").count(), 0);
  } },

  "a wide window opens at what was looked at last, here or before that in today's screens": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, pcs, open }) {
    const stands = (path: string): Promise<void> => until(() => new URL(page.url()).pathname === path);
    pc.gone("question:q1");
    // these screens were never open here: the pane that today's showed last
    await page.addInitScript(`if (location.protocol !== "about:") localStorage.setItem("ovis:selection", '{"machine_id":"mini","pane_id":"flag"}')`);
    await open("/next/");
    await stands("/next/pc/mini/pane/flag/terminal");
    await see(page.getByRole("heading", { name: "--retry 옵션" }));
    await page.getByRole("link", { name: /brave-valley/ }).first().click();
    await stands("/next/pane/count/terminal");
    await written(page);
    await open("/next/");
    await stands("/next/pane/count/terminal");
    // it ended while nobody was here: what was looked at before that
    await page.goto("about:blank");
    pc.ends("count");
    await open("/next/");
    await stands("/next/pc/mini/pane/flag/terminal");
    // so it is with the last one of a workspace
    pcs.get("mini")!.ends("flag");
    await stands("/next/pane/pay/terminal");
  } },

  "what was begun in a pane that is not there any more does not go on in the one that is opened instead": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, pcs, open }) {
    const stands = (path: string): Promise<void> => until(() => new URL(page.url()).pathname === path), mini = pcs.get("mini")!;
    pc.gone("question:q1");
    for (const [one, id] of [[pc, "log"], [pc, "count"], [mini, "flag"]] as const) one.terminal(id).print(`$ ${id}`);
    await open("/next/pc/mini/pane/flag/terminal");
    await see(page.getByRole("heading", { name: "--retry 옵션" }));
    await page.getByRole("link", { name: /brave-valley/ }).first().click();
    await stands("/next/pane/count/terminal");
    await written(page);
    await page.goto("about:blank");
    // it is drawn as it was kept, and the PC says a moment later that it has ended
    pc.ends("count");
    pc.off = true;
    await open("/next/");
    await stands("/next/pane/count/terminal");
    await until(() => page.evaluate(() => document.activeElement?.matches(".terminal textarea") === true));
    await page.keyboard.type("make cl");
    pc.off = false;
    await stands("/next/pc/mini/pane/flag/terminal");
    await see(page.getByRole("heading", { name: "--retry 옵션" }));
    await Bun.sleep(500);
    await page.keyboard.type("ean");
    await Bun.sleep(300);
    equal(mini.terminal("flag").typed, "");
  } },

  "today's last pane on another PC is waited for, and a PC that is off is passed over": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, pcs, open }) {
    const stands = (path: string): Promise<void> => until(() => new URL(page.url()).pathname === path), mini = pcs.get("mini")!;
    await page.addInitScript(`if (location.protocol !== "about:") localStorage.setItem("ovis:selection", '{"machine_id":"mini","pane_id":"flag"}')`);
    mini.delayMs = 1_000;
    await open("/next/");
    await stands("/next/pc/mini/pane/flag/terminal");
    await see(page.getByRole("heading", { name: "--retry 옵션" }));
    await page.getByRole("link", { name: /brave-valley/ }).first().click();
    await stands("/next/pane/count/terminal");
    await page.getByRole("link", { name: /--retry 옵션/ }).first().click();
    await stands("/next/pc/mini/pane/flag/terminal");
    // who looks at a pane when its PC goes stays there
    mini.off = true;
    mini.cut();
    await Bun.sleep(5_000);
    await stands("/next/pc/mini/pane/flag/terminal");
    await open("/next/");
    await stands("/next/pane/count/terminal");
    for (const id of ["count", "log"]) pc.ends(id);
    await until(() => /^\/next\/pane\//.test(new URL(page.url()).pathname) && !page.url().includes("/count/") && !page.url().includes("/log/"));
  } },

  "the last pane looked at on another PC is waited for while that PC is still connecting, and passed over if it never answers": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pcs, open }) {
    const stands = (path: string): Promise<void> => until(() => new URL(page.url()).pathname === path), mini = pcs.get("mini")!, hatch = pcs.get("hatch")!;
    await page.addInitScript(`if (location.protocol !== "about:") localStorage.setItem("ovis:next-viewed", '["/pc/mini|flag","|count"]')`);
    mini.delayMs = 1_000;
    hatch.delayMs = 30_000;
    await open("/next/");
    await stands("/next/pc/mini/pane/flag/terminal");
    await see(page.getByRole("heading", { name: "--retry 옵션" }));
    // a connecting PC that never answers is not waited for forever
    await page.addInitScript(`if (location.protocol !== "about:") localStorage.setItem("ovis:next-viewed", '["/pc/hatch|copy","|count"]')`);
    await open("/next/");
    await stands("/next/pane/count/terminal");
  } },

  "a PC with nothing open says how to begin, also where a pane was open the last time": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, pcs, open }) {
    await open("/next/pane/count/terminal");
    await see(page.getByRole("link", { name: /landing/ }).first());
    await written(page);
    await page.goto("about:blank");
    for (const [one, panes] of [[pc, ["pay", "export", "retry", "count", "log", "refund"]], [pcs.get("mini")!, ["flag"]], [pcs.get("hatch")!, ["copy"]]] as const) for (const pane of panes) one.ends(pane);
    await open("/next/");
    const begins = page.getByRole("main").getByRole("link", { name: "New work" });
    await see(begins);
    await see(page.getByRole("main").getByText("Nothing is open on this PC."));
    // a connection that is gone only just now has closed nothing
    pc.off = true;
    pc.cut();
    for (let i = 0; i < 15; i += 1) { await Bun.sleep(100); equal(await begins.count(), 1); }
    pc.off = false;
    await begins.click();
    await see(page.getByRole("heading", { name: "New workspace" }));
  } },

  "what lies over a pane that ends goes with it, and leads nobody back to it": { async walk({ page, pc, open }) {
    const dot = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", path = (): string => new URL(page.url()).pathname;
    const said = talk({ type: "user", text: "what is on this?", pictures: 1 });
    pc.pictures.set(`${said[0]!.id}/0`, dot);
    await open("/next/");
    await page.getByRole("link", { name: /brave-valley/ }).first().tap();
    pc.another("count", said);
    await page.getByRole("log").getByRole("button", { name: "Picture 1 of 1" }).or(page.getByRole("log").getByRole("button", { name: "Picture", exact: true })).tap();
    await see(page.getByRole("dialog", { name: /^Picture/ }));
    pc.ends("count");
    await until(() => path() === "/next/pane/log/terminal");
    await see(page.getByRole("button", { name: "More" }));
    pc.put({ ...pc.entities.get("workspace:stock") as Workspace, panes: ["log", "retry"], tabs: ["log-tab", "retry-tab"] }, { ...pc.entities.get("workspace:checkout") as Workspace, panes: ["pay", "export"], tabs: ["pay-tab", "export-tab"] });
    await page.getByRole("button", { name: "More" }).tap();
    await page.getByText("Find in terminal").tap();
    await see(page.getByRole("search"));
    pc.ends("log");
    await until(() => path() === "/next/pane/retry");
    await Bun.sleep(300);
    equal(path(), "/next/pane/retry");
    await page.goBack();
    await until(() => path() === "/next/");
  } },

  "a pane that ends leads on once, however long the browser takes and whatever is told or done meanwhile": { async walk({ page, pc, open }) {
    await slowBack(page);
    const over = page.getByText("This terminal is not open any more."), search = page.getByRole("search"), lost: string[] = [];
    page.on("websocket", (socket) => { if (socket.url().includes("/v1/events")) socket.on("close", () => { lost.push(socket.url()); }); });
    const arrives = async (path: string): Promise<void> => {
      equal(await over.count(), 0);
      await page.evaluate("ways.shift()()");
      await until(() => new URL(page.url()).pathname === path);
      await until(async () => await search.count() === 0);
      equal(await page.evaluate("ways.length"), 0);
      equal(await over.count(), 0);
    };
    const waits = (): Promise<void> => until(() => page.evaluate<boolean>("ways.length === 1"));
    const ends = async (pane: string, meanwhile: () => Promise<void>, path: string): Promise<void> => { pc.ends(pane); await waits(); await meanwhile(); await arrives(path); };
    const tells = async (change: () => void): Promise<void> => { const title = await page.title(); change(); await until(async () => await page.title() !== title); };
    const finds = async (pane: string): Promise<void> => {
      await open(`/next/pane/${pane}/terminal`);
      await page.getByRole("button", { name: "More" }).tap();
      await page.getByText("Find in terminal").tap();
      await see(search);
    };
    await open("/next/");
    await page.getByRole("link", { name: /환불 화면/ }).first().tap();
    await page.waitForURL("**/next/pane/refund");
    await ends("refund", () => tells(() => pc.change("retry", { status: "blocked" })), "/next/");
    // what lies over it is closed by somebody too
    await finds("log");
    await ends("log", async () => { await tells(() => pc.change("export", { status: "blocked" })); await search.getByRole("button", { name: "Close" }).tap(); }, "/next/pane/count");
    // the one beside it ends as well
    await finds("export");
    await ends("export", () => tells(() => { pc.ends("retry"); }), "/next/pane/pay");
    pc.put({ ...pc.entities.get("workspace:checkout") as Workspace, panes: ["pay", "late", "later"], tabs: ["pay-tab", "late-tab", "later-tab"] }, ...["late", "later"].flatMap((id) => [{ ...pc.entities.get("pane:pay") as Pane, id, title: id, status: "blocked" as const }, { kind: "tab" as const, id: `${id}-tab`, name: null, shape: { pane: id }, alone: null }]));
    // somebody was on their way to its chat
    await finds("later");
    await page.locator("a[data-replace][href='/next/pane/later']").tap();
    await waits();
    await tells(() => { pc.ends("later"); });
    await arrives("/next/pane/late");
    // and the connection is lost
    await finds("late");
    lost.length = 0;
    await ends("late", async () => { pc.off = true; pc.cut(); await until(() => lost.length > 0); }, "/next/pane/pay");
  } },

  "whoever ends a terminal and presses once more, as the browser takes long, does not end the next one": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    await slowBack(page);
    const [count, log] = ["count", "log"].map((pane) => { const terminal = pc.terminal(pane); terminal.print("$ "); return terminal; });
    const types = (pane: string): Promise<void> => until(async () => page.url().endsWith(`/pane/${pane}/terminal`) && await page.evaluate<boolean>("document.activeElement?.matches('.terminal textarea') === true"));
    await open("/next/pane/count/terminal");
    await types("count");
    await page.evaluate("document.body.append(Object.assign(document.createElement('a'), { id: 'to', href: '/next/pane/log/terminal' })); document.getElementById('to').click()");
    await types("log");
    await until(() => log!.opened === 1);
    await page.keyboard.press("Control+D");
    pc.ends("log");
    await until(() => page.evaluate<boolean>("ways.length === 1"));
    // later than what is pressed at once with the first, and held until they see it
    await Bun.sleep(600);
    await page.keyboard.down("Control");
    await page.keyboard.down("d");
    await page.evaluate("ways.shift()()");
    await types("count");
    await page.keyboard.down("d");
    await page.keyboard.up("d");
    await page.keyboard.up("Control");
    await Bun.sleep(600);
    await page.keyboard.type("ls");
    await until(() => count!.typed.includes("ls"));
    equal(count!.typed, "ls");
  } },

  "the keyboard goes along with who ended a terminal, and with nobody who types elsewhere": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1", "tab:export-tab", "tab:retry-tab");
    pc.put({ ...pc.entities.get("workspace:stock") as Workspace, panes: ["count"], tabs: ["count-tab"] }, { ...pc.entities.get("workspace:checkout") as Workspace, panes: ["pay", "export", "retry", "log", "late"], tabs: ["pay-tab", "log-tab", "late-tab"] }, { ...pc.entities.get("pane:log") as Pane, id: "late", title: "late" }, { kind: "tab", id: "late-tab", name: null, shape: { pane: "late" }, alone: null }, { kind: "tab", id: "pay-tab", name: null, shape: { split: "right", share: .3, first: { pane: "pay" }, second: { split: "right", share: .5, first: { pane: "export" }, second: { pane: "retry" } } }, alone: null });
    const [pay, , retry] = ["pay", "export", "retry"].map((pane) => { const terminal = pc.terminal(pane); terminal.print("$ "); return terminal; }), at = (pane: string): Promise<void> => until(() => page.url().endsWith(`/pane/${pane}/terminal`));
    const types = (): Promise<void> => until(() => page.evaluate("document.activeElement?.matches('.terminal textarea') === true"));
    await open("/next/pane/export/terminal");
    await types();
    await until(() => [pay!, retry!].every(({ opened }) => opened === 1));
    await page.keyboard.type("exit");
    // whoever holds the key until they see it, or presses it once more, does not end the next one with it
    await page.keyboard.down("Enter");
    const now = (): Promise<number> => page.evaluate("performance.now()"), since = await now();
    pc.ends("export");
    await at("pay");
    await types();
    await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
    await page.keyboard.press("Control+D");
    const soon = await now() - since < 500;
    await Bun.sleep(600);
    // a busy box may press it later than anybody does who has not seen it yet
    equal(pay!.typed.replace(soon ? "" : "\x04", ""), "");
    const before = pay!.typed;
    await page.keyboard.type("on");
    await until(() => pay!.typed === `${before}on`);
    // and the ones beside it have gone on as they were
    deepEqual([pay!.opened, retry!.opened], [1, 1]);
    // in the middle of a line that somebody else ends: the rest of it goes nowhere
    pc.ends("pay");
    await at("retry");
    await page.keyboard.type(" and on\n");
    // nor does it leave the field where somebody searches
    await page.locator(".list input").click();
    await page.keyboard.type("lo");
    pc.terminal("log").print("$ ");
    pc.ends("retry");
    await at("log");
    await until(() => pc.terminal("log").opened === 1);
    await Bun.sleep(500);
    await page.keyboard.type("g");
    equal(await search(page).inputValue(), "log");
    deepEqual([retry!.typed, pc.terminal("log").typed], ["", ""]);
    // nor does an Enter that looks for the next place in a terminal end it
    await page.getByRole("button", { name: "More" }).click();
    await page.getByText("Find in terminal").click();
    await see(page.getByRole("search"));
    await page.keyboard.type("$\n");
    pc.ends("log");
    await at("late");
    await until(() => pc.terminal("late").opened === 1);
    await page.keyboard.type("exit\n");
    equal(pc.terminal("late").typed, "");
  } },

  "a note on a changed line is there again after a reload, until it goes with the message": { async walk({ page, pc, open }) {
    const note = page.getByRole("textbox", { name: "Note" });
    pc.gone("question:q1");
    await open("/next/pane/pay/changes");
    await page.getByRole("button", { name: /payments\.ts/ }).tap();
    await page.locator('[data-s="+"]').first().tap();
    await see(page.getByText("Added line 13"));
    await page.getByRole("button", { name: "Add a note" }).tap();
    await note.fill("drop expired answers here");
    await written(page);
    await page.reload();
    await page.getByRole("button", { name: /payments\.ts/ }).tap();
    await until(async () => await note.inputValue() === "drop expired answers here");
    await page.getByRole("button", { name: "Add to next message" }).tap();
    await gone(note);
    await see(page.getByText(/^Note added/));
    await page.getByRole("link", { name: "Back", exact: true }).tap();
    await write(page, "and test it");
    await until(() => pc.typed.length === 1);
    ok(pc.typed[0]!.startsWith('pay gets > Diff note on "src/routes/payments.ts", additions side, line 13 (added)\n> PC "쓰래드리퍼", repository "/home/me/shop"\n'), pc.typed[0]);
    ok(pc.typed[0]!.endsWith("\n> ```\n>   const cached = await lookup(client.id, key, body);\n> ```\ndrop expired answers here\n\nand test it"), pc.typed[0]);
  } },

  "what is written about a line stands against what another tab wrote before, and nothing of that one is written over unseen": { async walk({ page, open }) {
    const other = await page.context().newPage(), at = "/next/pane/pay/changes", field = (tab: Page): Locator => tab.getByRole("textbox", { name: "Note" }), press = (tab: Page, name: string): Promise<void> => tab.getByRole("button", { name }).tap();
    await other.addInitScript(`const { transaction } = IDBDatabase.prototype;
      let held, go;
      globalThis.asked = 0;
      globalThis.hold = () => { held = new Promise((done) => { go = done; }); };
      globalThis.letGo = () => go();
      IDBDatabase.prototype.transaction = function (name, mode) {
        const all = transaction.call(this, name, mode);
        if (mode === "readonly") Object.defineProperty(all, "oncomplete", { set(done) { all.addEventListener("complete", () => { asked += 1; if (held) void held.then(done); else done(); }); } });
        return all;
      };`);
    /** Written here, and read by the other tab, which is told of it only once it is let go. */
    const writes = async (words: string): Promise<void> => {
      await other.evaluate("asked = 0; hold()");
      await field(page).fill(words);
      await holds(page, "note:|pay", words);
      await until(() => other.evaluate<boolean>("asked > 0"));
    }, begin = async (tab: Page, nth: number): Promise<void> => { await tab.locator('[data-s="+"]').nth(nth).tap(); await press(tab, "Add a note"); };
    await open(at);
    await press(page, "payments.ts");
    await begin(page, 0);
    await field(page).fill("one");
    await holds(page, "note:|pay", "one");
    await other.goto(new URL(at, page.url()).href);
    await until(async () => await field(other).inputValue() === "one");
    await press(other, "payments.ts");
    await writes("one, two");
    await field(other).fill("three");
    await other.evaluate("letGo()");
    await until(async () => await field(page).inputValue() === "three");
    equal(await field(other).inputValue(), "three");
    // it was added there while more was written here
    await writes("three, four");
    await press(other, "Add to next message");
    await gone(field(other));
    await other.evaluate("letGo()");
    await until(async () => await field(other).inputValue() === "three, four");
    // and begun there while one was written here
    await press(page, "Cancel");
    await gone(field(other));
    await begin(page, 0);
    await writes("five");
    await begin(other, 1);
    equal(await field(other).inputValue(), "");
    await other.evaluate("letGo()");
    await until(async () => await field(other).inputValue() === "five");
  } },

  "of what changed the words are marked and the branch is named it is compared with, and what was read is so until it changes": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.patches.set("src/routes/payments.ts", "@@ -1,2 +1,2 @@\n import x;\n-const price = count * 2;\n+const price = amount * 2;\n");
    await open("/next/pane/pay/changes");
    const file = (name: string): Locator => page.getByRole("button", { name: new RegExp(name) }).first(), tick = (name: string): Locator => page.getByRole("checkbox", { name: new RegExp(`^Viewed: .*${name}$`) });
    await file("payments\\.ts").tap();
    await until(async () => (await page.locator(".lines mark").allTextContents()).join() === "count,amount");
    // the scroll bar of a Mac, which comes with each scroll, has a place beside the signs and not over them
    equal(await page.getByRole("list", { name: "Changed files" }).evaluate((list) => getComputedStyle(list, "::-webkit-scrollbar").width), "8px");
    await tick("payments.ts").tap();
    await see(page.getByText("1 of 3 viewed"));
    // the next one is there to be read
    await until(async () => await file("refund-old").getAttribute("aria-current") === "true");
    pc.changes = { ...pc.changes!, main: "origin/release/2" };
    await page.reload();
    await see(page.getByText("Compared with origin/release/2"));
    equal(await tick("payments.ts").getAttribute("aria-checked"), "false");
    pc.changes = { ...pc.changes, main: null };
    await page.reload();
    await see(page.getByText("1 of 3 viewed"));
    equal(await tick("payments.ts").getAttribute("aria-checked"), "true");
    // the agent goes on with it
    pc.changes = { ...pc.changes, files: pc.changes.files.map((one) => one.now === "b1" ? { ...one, now: "b2" } : one) };
    await page.reload();
    await see(tick("payments.ts"));
    equal(await tick("payments.ts").getAttribute("aria-checked"), "false");
  } },

  "a line that the agent moves is no longer picked: the note would be about another one": { async walk({ page, pc, open }) {
    const file = "src/routes/payments.ts", mark = page.locator("[data-picked]");
    pc.gone("question:q1");
    await open("/next/pane/pay/changes");
    await page.getByRole("button", { name: /payments\.ts/ }).tap();
    await page.locator('[data-s="+"]').first().tap();
    await until(async () => (await mark.allTextContents()).join() === "  const cached = await lookup(client.id, key, body);\n");
    pc.patches.set(file, pc.patches.get(file)!.replace("\n+  const cached", "\n+  // the same key again\n+  const cached"));
    pc.change("pay", { status: "working" });
    await see(page.getByText("the same key again"));
    await see(page.getByText("Pick a line to add a note."));
    equal(await mark.count(), 0);
  } },

  "an account whose sign-in is over: to sign in again on this device, or in a terminal": { async walk({ page, pc, open }) {
    const claude = pc.entities.get("limit:claude|sam@example.com|") as Limit;
    pc.put({ ...claude, problem: "signed_out", renew: "claude:one" });
    await open("/next/");
    const strip = page.getByRole("button", { name: /^Subscription usage/ }), again = page.getByRole("button", { name: "Sign in again to Claude · sam@example.com" }), dialog = page.getByRole("dialog", { name: "Sign in to Claude Code" });
    await strip.tap();
    await again.tap();
    await see(dialog.getByText("Waiting for Claude Code to show its sign-in page…"));
    pc.signIn = { ...pc.signIn, url: "https://claude.ai/oauth?code=1", wants_code: true };
    equal(await dialog.getByRole("link", { name: "Open sign-in page" }).getAttribute("href"), "https://claude.ai/oauth?code=1");
    const code = dialog.getByRole("textbox", { name: "Paste the code the page shows" }), answer = pc.hold(/^usage\/login\/code$/);
    await code.fill(" abc#state ");
    await dialog.getByRole("button", { name: "Send code" }).tap();
    // it counts once: its field is empty before anybody has answered
    await until(() => pc.parts.includes("usage/login/code"));
    equal(await code.inputValue(), "");
    answer();
    await see(dialog.getByText("Finishing the sign-in…"));
    pc.onRead = () => { pc.put(claude); };
    pc.signIn = { ...pc.signIn, wants_code: false, ended: true, succeeded: true, account: "sam@example.com" };
    await see(dialog.getByText("Signed in as sam@example.com."));
    await dialog.getByRole("button", { name: "Done" }).tap();
    await gone(dialog);
    deepEqual(pc.signIns, ["claude claude:one true", "/code one abc#state"]);
    // the numbers are read at once
    await strip.tap();
    await see(page.getByRole("dialog", { name: "Subscription usage" }));
    await until(async () => await again.count() === 0);
    // whoever closes it ends it; and a terminal does it too
    pc.signIn = { ...pc.signIn, url: null, ended: false };
    pc.put({ ...claude, problem: "signed_out", renew: "claude:one" });
    await again.tap();
    await see(dialog.getByText("Waiting for Claude Code to show its sign-in page…"));
    await dialog.getByRole("button", { name: "Close" }).tap();
    await gone(dialog);
    await until(() => pc.signIns.at(-1) === "/cancel one");
    await strip.tap();
    await again.tap();
    await dialog.getByRole("button", { name: "Open terminal" }).tap();
    await page.waitForURL(/\/next\/pane\/pay\/terminal$/);
    deepEqual(pc.signIns.slice(-3), ["claude claude:one true", "/cancel one", "claude claude:one"]);
  } },

  "a PC that is off stays readable, with the time it was seen": { async walk({ page, pcs, open }) {
    await open("/next/");
    await see(page.getByText("cli-tools"));
    await see(page.getByText("landing"));
    await written(page);
    const lost: string[] = [];
    page.on("response", (answer) => { if (answer.url().includes("/next/assets/") && !answer.url().endsWith(".woff2") && !answer.ok()) lost.push(answer.url()); });
    for (const pc of pcs.values()) { pc.off = true; pc.cut(); }
    await page.reload();
    await see(page.getByText("cli-tools"));
    ok(await page.locator(".list img[src*=sheep]").evaluate((logo) => (logo as unknown as { decode(): Promise<void> }).decode().then(() => true, () => false)));
    await see(page.locator(".connection").getByText(/^No answer\..* · Last seen/));
    // the parts that come after the first picture are here too; letters it never showed are not
    deepEqual(lost, []);
    pcs.get("")!.off = false;
    for (const name of ["맥미니", "호스트해치"]) await see(page.getByRole("region", { name }).getByText(/^No answer\..* · Last seen/));
  } },

  "that herdr has stopped stands at the foot of a wide window too, where the list is folded away": { size: { width: 1280, height: 800 }, async walk({ page, pc, open }) {
    const desk = pc.entities.get("pc") as Pc, foot = page.locator("main > footer");
    await open("/next/pane/pay");
    await see(foot.getByText("Connected", { exact: true }));
    await page.getByRole("button", { name: "Hide workspace list" }).click();
    pc.put({ ...desk, problem: "session.snapshot: Failed to connect", off: true });
    await see(foot.getByText("herdr is not running. Start it on the PC."));
    equal(await foot.getByText("Connected", { exact: true }).count(), 0);
    pc.put(desk);
    await see(foot.getByText("Connected", { exact: true }));
  } },

  "why a PC is not reached stands over a pane on a phone and in the list, with what helps": { async walk({ page, pc, open }) {
    const desk = pc.entities.get("pc") as Pc, says = page.locator("main p[role=status]"), foot = page.locator(".connection");
    // as in the apps, whose way to a PC goes by a relay and waits longer after each try
    await page.addInitScript(`{
      let changed = () => {}, own = { address: "", id: null, name: "", again: () => { globalThis.tries = (globalThis.tries ?? 0) + 1; } };
      globalThis.because = (cause) => { own = { ...own, cause }; changed(); };
      globalThis.ovisWay = (near) => ({ ...near, served: false, pcs: { list: () => [own], follow: (call) => { changed = call; } } });
    }`);
    await open("/next/pane/pay");
    await see(page.getByRole("log", { name: "Chat" }));
    equal(await says.filter({ hasText: /\S/ }).count(), 0);
    // an Ovis that was started anew asks for all that is open, which takes a while where that is much
    pc.put({ ...desk, version: null, problem: "no answer yet", reads: true });
    await page.waitForTimeout(300);
    equal(await says.filter({ hasText: /\S/ }).count(), 0);
    await see(page.getByRole("log", { name: "Chat" }));
    pc.put({ ...desk, problem: "session.snapshot: Failed to connect", off: true });
    await see(says.filter({ hasText: "herdr is not running. Start it on the PC." }));
    pc.put({ ...desk, runtime: "herdr-core", problem: "server.status: no answer in 10000 ms" });
    await see(says.filter({ hasText: "herdr-core does not answer. Trying again." }));
    pc.put(desk);
    await gone(says.filter({ hasText: /\S/ }));
    pc.off = true;
    pc.cut();
    await see(says.filter({ hasText: /^No answer\. Is the PC awake and Ovis on\? · Last seen/ }));
    await page.evaluate("because('other')");
    await see(says.filter({ hasText: /^It cannot be opened from here just now\./ }));
    equal(await page.getByRole("link", { name: "See why" }).count(), 1);
    await page.evaluate("because('relay')");
    await see(says.filter({ hasText: /^Relay not reached\. Check your network\./ }));
    await page.evaluate("because('places')");
    await see(says.filter({ hasText: /^Open in too many windows\./ }));
    // two quick presses are one try
    await page.getByRole("button", { name: "Check again" }).tap();
    await page.getByRole("button", { name: "Checking…" }).tap({ force: true });
    equal(await page.evaluate("tries"), 1);
    // that a relay or the PC has answered is known better than what a phone says of its network
    await page.context().setOffline(true);
    await see(says.filter({ hasText: /^Open in too many windows\./ }));
    await page.evaluate("because()");
    await see(says.filter({ hasText: /^This device seems to have no network\./ }));
    await page.context().setOffline(false);
    // beside the list a pane says it no second time
    await page.setViewportSize({ width: 1280, height: 800 });
    await see(foot.getByText(/^No answer\. Is the PC awake and Ovis on\? · Last seen/));
    equal(await says.filter({ hasText: /\S/ }).count(), 0);
    await foot.getByRole("button").tap();
    equal(await page.evaluate("tries"), 2);
    pc.off = false;
    await gone(foot);
  } },

  "a terminal that herdr could not bring back says so, and why": { async walk({ page, pc, open }) {
    pc.change("log", { folder: "/home/me/gone (deleted)", unrestored: "Saved directory is unavailable. Restore the directory and restart this session." });
    await open("/next/pane/log/terminal");
    const main = page.locator("main");
    await see(main.getByText("herdr could not restore this terminal"));
    await see(main.getByText("Its folder is not there: /home/me/gone. Close this terminal, or bring the folder back and restart herdr, which ends everything that runs in it."));
    pc.change("log", { unrestored: "Could not start the saved shell: no such file" });
    await see(main.getByText("Could not start the saved shell: no such file"));
  } },

  "one connection tells of every PC, also why one is away, and an old Ovis there is updated from here": { both: true, async walk({ page, pc, pcs, first, open }) {
    const asked: string[] = [], hatch = pcs.get("hatch")!, desk = pc.entities.get("pc") as Pc;
    page.on("websocket", (socket) => { if (socket.url().includes("/v1/events")) asked.push(socket.url()); });
    hatch.old = true;
    const others = (update: "offered" | "runs"): void => pc.put({ ...desk, others: desk.others!.map((other) => other.id === "hatch" ? { ...other, update } : other) });
    others("offered");
    await open("/next/");
    await see(page.getByText("cli-tools"));
    const row = page.getByRole("region", { name: "호스트해치" });
    await see(row.getByText("Update Ovis there to see it here"));
    // the old Ovis shows that PC still: with its list, or with the pane somebody had open there last. It must not lead back here at once
    const stays = first ? "&today=1" : "";
    const old = row.getByRole("link", { name: "Open in the old Ovis" });
    equal(await old.getAttribute("href"), `/?machine=hatch&sidebar=shown${stays}`);
    await page.evaluate(() => localStorage.setItem("ovis:last-viewed-pane", JSON.stringify([["pc:hatch:hatch", "w1:p2"]])));
    await page.reload();
    await see(old);
    equal(await old.getAttribute("href"), `/?machine=hatch&ws=w1&pane=w1%3Ap2&view=${stays}`);
    await row.getByRole("button", { name: "Update Ovis", exact: true }).tap();
    await until(() => hatch.updates === 1);
    others("runs");
    await see(row.getByText("Updating Ovis there…"));
    pcs.get("mini")!.off = true;
    pcs.get("mini")!.cut();
    await see(page.getByRole("region", { name: "맥미니" }).getByText(/^No answer\..* · Last seen/));
    hatch.old = false;
    await see(page.getByText("landing"));
    equal(await row.getByText(/Update|Updating|answer|old Ovis/).count(), 0);
    // one for each time that it was opened
    equal(asked.length, 2);
  } },

  "the PCs stand as somebody put them in the old client, and one that is off asks for nobody": { async walk({ page, pc, pcs, open }) {
    const desk = pc.entities.get("pc") as Pc, mini = pcs.get("mini")!;
    pc.put({ ...desk, server: "0105aa", others: [...desk.others!, { id: "spare", name: "쓰래드리퍼", server: "0105bb" }, { id: "attic", name: "다락" }] });
    pcs.set("spare", mini);
    mini.change("flag", { status: "blocked" });
    await page.addInitScript(`localStorage.setItem("ovis:pc-order", '["mini","gone","local"]'); localStorage.setItem("ovis:hidden-pcs", '["attic"]'); localStorage.setItem("ovis:pc-collapsed:hatch", "1")`);
    await open("/next/");
    await see(page.getByText("cli-tools").first());
    deepEqual(await page.locator(".pc h3 button .truncate").allTextContents(), ["맥미니", "쓰래드리퍼 · 0105a", "호스트해치", "쓰래드리퍼 · 0105b"]);
    equal(await page.getByText("landing").count(), 0);
    // its own question, and one on each of the other two
    await until(async () => await page.title() === "(3) Ovis");
    mini.off = true;
    mini.cut();
    await until(async () => await page.title() === "(1) Ovis");
    // nor again when this device has no connection either
    pc.off = true;
    pc.cut();
    await see(page.locator(".connection").getByText(/^No answer\./));
    await until(async () => await page.title() === "(1) Ovis");
    await see(page.getByText("cli-tools").first());
  } },

  "what the old client sends, and an answer, stand in no second box": { async walk({ page, pc, open }) {
    await page.addInitScript(`if (!localStorage.seeded) Object.assign(localStorage, { seeded: "1", "ovis:pane-lifetime:local": "first", "ovis:composer-draft:export": "did it go?", "ovis:composer-command:ovis:composer-draft:export": "x:1", "ovis:composer-draft:retry": "on its way", "ovis:composer-sending:ovis:composer-draft:retry": JSON.stringify({ sent: "on its way", at: Date.now() }) })`);
    const old = (pane: string): Promise<unknown> => page.evaluate(`localStorage["ovis:composer-draft:${pane}"] ?? null`);
    for (const [pane, words] of [["export", "did it go?"], ["retry", "on its way"]] as const) {
      await open(`/next/pane/${pane}`);
      await see(page.getByText("may not have arrived"));
      equal(await box(page).inputValue(), "");
      await box(page).fill("and this");
      equal(await old(pane), words);
      await holds(page, `draft:|${pane}|run first`, "and this");
      await page.reload();
      await until(async () => await box(page).inputValue() === "and this");
    }
    // it has arrived there
    const other = await page.context().newPage();
    await other.goto(new URL("/next/", page.url()).href);
    await other.evaluate("localStorage.removeItem('ovis:composer-draft:retry'); localStorage.removeItem('ovis:composer-sending:ovis:composer-draft:retry')");
    await gone(page.getByText("may not have arrived"));
    await until(async () => { await box(page).fill("and this too"); return await old("retry") === "and this too"; });
    pc.put(inWords());
    await open("/next/pane/pay");
    await box(page).fill("an answer");
    equal(await old("pay"), null);
    await holds(page, "draft:|pay|run first", "an answer");
    await page.reload();
    await until(async () => await box(page).inputValue() === "an answer");
    // what is begun there meanwhile waits until that is given
    await other.evaluate("localStorage['ovis:composer-draft:pay'] = 'from there'");
    await ready(option(page, 1));
    await write(page, "1");
    await until(async () => await box(page).inputValue() === "from there");
    equal(await old("pay"), "from there");
  } },

  "words for terminals of an earlier run leave them, and stand where the old client keeps such": { async walk({ page, pc, open }) {
    await page.addInitScript(`if (!localStorage.seeded) Object.assign(localStorage, { seeded: "1", "ovis:pane-lifetime:local": "zeroth", "ovis:pane-lifetime:hatch": "first", "ovis:composer-draft:export": "> a quote\\n\\nof before", "ovis:composer-agent-only:export": "1", "ovis:terminal-line:log": "npm test", "ovis:view:export": "terminal", "ovis:composer-draft:remote:hatch:copy": "of the other PC", "ovis:pending:retry": JSON.stringify({ version: 1, messages: [{ id: "a", text: "did it arrive?" }, { id: "b", text: "put away" }], dismissed: ["b"] }), "ovis:queue:log": "a message, as it was kept long ago" })`);
    const kept = async (): Promise<unknown[]> => (await page.evaluate("Object.entries(localStorage).filter(([key]) => key.startsWith('ovis:unsent:')).map(([, text]) => JSON.parse(text))") as { at?: number; text: string }[])
      .map(({ at, ...rest }) => { equal(typeof at, "number"); return rest; }).sort((a, b) => a.text < b.text ? -1 : 1);
    await open("/next/pane/export");
    const line = page.getByText(/Recover unsent text/);
    await see(line);
    equal(await box(page).inputValue(), "");
    const before = [
      { machine_id: "local", pane_id: "export", kind: "message", text: "> a quote\n\nof before", agent_only: true },
      { machine_id: "local", pane_id: "log", kind: "pending", text: "a message, as it was kept long ago" },
      { machine_id: "local", pane_id: "retry", kind: "pending", text: "did it arrive?", message_id: "a" },
      { machine_id: "local", pane_id: "log", kind: "line", text: "npm test" },
    ];
    deepEqual(await kept(), before);
    deepEqual(await page.evaluate("['ovis:pane-lifetime:local', 'ovis:pane-lifetimes-retired:local', 'ovis:composer-draft:export', 'ovis:view:export', 'ovis:composer-draft:remote:hatch:copy'].map((key) => localStorage[key] ?? null)"), ["first", '["zeroth"]', null, null, "of the other PC"]);
    await page.getByRole("button", { name: "Dismiss" }).tap();
    await gone(line);
    // and so do those that were written here
    await box(page).fill("of now");
    equal(await page.evaluate("localStorage['ovis:composer-draft:export']"), "of now");
    await open("/next/pane/pay");
    await box(page).fill("an answer of now");
    await holds(page, "draft:|pay|run first", "an answer of now");
    const other = await page.context().newPage();
    await other.goto(page.url());
    await until(async () => await box(other).inputValue() === "an answer of now");
    pc.put({ ...pc.entities.get("pc") as Pc, run: "second" });
    // once, however many tabs there are, and each of them says so
    for (const tab of [page, other]) {
      await see(tab.getByText(/Recover unsent text/));
      equal(await box(tab).inputValue(), "");
    }
    deepEqual(await kept(), [before[0], before[1], { machine_id: "local", pane_id: "pay", pane_title: "결제 중복 막기", kind: "message", text: "an answer of now" }, before[2], before[3], { machine_id: "local", pane_id: "export", pane_title: "내보내기 버튼", kind: "message", text: "of now" }]);
    // one that nothing can take waits on this device's disk, also beside what is written for the later pane of that name
    await other.close();
    await box(page).fill("an answer of the second");
    await holds(page, "draft:|pay|run second", "an answer of the second");
    await page.evaluate("{ const set = Storage.prototype.setItem; Storage.prototype.setItem = function (key, value) { if (key.startsWith('ovis:unsent:')) throw new DOMException('', 'QuotaExceededError'); set.call(this, key, value); }; }");
    pc.put({ ...pc.entities.get("pc") as Pc, run: "third" });
    await until(async () => await box(page).inputValue() === "");
    await box(page).fill("an answer of the third");
    await holds(page, "draft:|pay|run third", "an answer of the third");
    await holds(page, "draft:|pay|run second", "an answer of the second");
    await page.reload();
    await until(async () => (await kept()).length === 7);
    equal(await box(page).inputValue(), "an answer of the third");
    // and a long paste, which became a file, is its text again
    await open("/next/pane/export");
    await page.locator("input[type=file]").first().setInputFiles({ name: "pasted-text.txt", mimeType: "text/plain", buffer: Buffer.from("a long paste") });
    await see(page.getByText("pasted-text.txt"));
    pc.put({ ...pc.entities.get("pc") as Pc, run: "fourth" });
    await until(async () => (await kept() as { text: string }[]).some(({ text }) => text === "a long paste"));
    await gone(page.getByText("pasted-text.txt"));
    // switching from herdr to herdr-core and back to the same running herdr clears retired runs so words written in between leave their panes
    pc.put({ ...pc.entities.get("pc") as Pc, runtime: "herdr-core", run: "core-1" });
    await until(() => page.evaluate<boolean>("localStorage['ovis:pane-lifetime:local'] === 'core-1'"));
    await box(page).fill("written on core");
    equal(await page.evaluate("localStorage['ovis:composer-draft:export']"), "written on core");
    pc.put({ ...pc.entities.get("pc") as Pc, runtime: "herdr", run: "fourth" });
    await until(async () => (await kept() as { text: string }[]).some(({ text }) => text === "written on core"));
    equal(await box(page).inputValue(), "");
    deepEqual(await page.evaluate("['ovis:pane-lifetime:local', 'ovis:pane-lifetimes-retired:local', 'ovis:composer-draft:export'].map((key) => localStorage[key] ?? null)"), ["fourth", '["core-1"]', null]);
    // also where the switch back happened while this page was closed
    pc.put({ ...pc.entities.get("pc") as Pc, runtime: "herdr-core", run: "core-2" });
    await until(() => page.evaluate<boolean>("localStorage['ovis:pane-lifetime:local'] === 'core-2'"));
    await box(page).fill("written on core while away");
    await page.evaluate(() => { window.dispatchEvent(new Event("pagehide")); });
    await until(() => page.evaluate<boolean>(`new Promise((done) => { const asked = indexedDB.open("ovis-next"); asked.onsuccess = () => { const got = asked.result.transaction("kept").objectStore("kept").get("pc:"); got.onsuccess = () => { asked.result.close(); done(JSON.stringify(got.result).includes('"core-2"')); }; }; })`));
    pc.off = true;
    pc.cut();
    pc.put({ ...pc.entities.get("pc") as Pc, runtime: "herdr", run: "fourth" });
    pc.off = false;
    await page.reload();
    await until(async () => (await kept() as { text: string }[]).some(({ text }) => text === "written on core while away"));
    equal(await box(page).inputValue(), "");
    deepEqual(await page.evaluate("['ovis:pane-lifetime:local', 'ovis:pane-lifetimes-retired:local', 'ovis:composer-draft:export'].map((key) => localStorage[key] ?? null)"), ["fourth", '["core-2"]', null]);
  } },

  "with one PC as well, the title and the icon of the app say how many agents need somebody: that ask, or whose turn failed": { async walk({ page, pc, open }) {
    pc.put({ ...pc.entities.get("pc") as Pc, others: [] });
    await page.addInitScript(() => {
      const put = (count: number) => async (): Promise<void> => { document.documentElement.dataset["badge"] = String(count); };
      Object.assign(navigator, { setAppBadge: (count: number) => put(count)(), clearAppBadge: put(0) });
    });
    const says = (count: number): Promise<void> => until(async () => await page.locator("html").getAttribute("data-badge") === String(count) && await page.title() === (count ? `(${count}) Ovis` : "Ovis"));
    await open("/next/");
    await says(1);
    // each of several windows is known by what it shows
    await page.locator(".workspace a", { hasText: "checkout-api" }).first().tap();
    await until(async () => /^\(1\) .+ · Ovis$/.test(await page.title()));
    // also where one of its files lies over it
    await open("/next/pane/pay/file/README.md");
    await until(async () => await page.title() === "(1) 결제 중복 막기 · Ovis");
    await openList(page, open);
    await says(1);
    pc.change("count", { failed: true });
    await says(2);
    pc.change("pay", { status: "working" });
    pc.change("count", { failed: false });
    await says(0);
  } },

  "a browser that lets the page store nothing shows the list all the same": { async walk({ page, open }) {
    await page.addInitScript(() => { for (const name of ["localStorage", "indexedDB"]) Object.defineProperty(globalThis, name, { get() { throw new DOMException("denied", "SecurityError"); } }); });
    await open("/next/");
    await page.getByRole("button", { name: /^쓰래드리퍼/ }).tap();
    deepEqual(await page.locator(".workspace .title").allTextContents(), ["cli-tools", "landing"]);
  } },

  "where the browser keeps no message, the comments it takes along stay until it is there": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await page.addInitScript(`Object.defineProperty(globalThis, "indexedDB", { get() { throw new Error("denied"); } }); localStorage["ovis:pane-lifetime:local"] = "first"; localStorage.seeded ??= localStorage["ovis:reply-comments:pay"] = JSON.stringify([{ id: "a", quote: "a passage", comment: "why?" }])`);
    await open();
    await see(page.getByText("1 comment on the reply"));
    pc.loseNext = Infinity;
    await write(page, "and more");
    await gone(page.getByText("1 comment on the reply"));
    await Bun.sleep(500);
    const waits = (): Promise<unknown> => page.evaluate("localStorage['ovis:reply-comments:pay'] ?? null");
    ok(await waits());
    pc.loseNext = 0;
    await until(async () => pc.typed.length === 1 && await waits() === null);
    deepEqual(pc.typed, ["pay gets > a passage\nwhy?\n\nand more"]);
  } },

  "a chat whose PC is gone says so where it said that the agent works, and a short cut says nothing": { async walk({ page, pc, open }) {
    const log = page.getByRole("log"), works = log.getByText("Working…"), cut = log.getByText("Can't reach the PC. Reconnecting…");
    pc.chats.set("count", [{ type: "user", id: "m1", at: null, text: "Count the files", files: [] }]);
    pc.change("count", { status: "working" });
    await open("/next/pane/count");
    await see(works);
    pc.cut();
    await Bun.sleep(1_500);
    await see(works);
    equal(await cut.count(), 0);
    pc.off = true;
    pc.cut();
    await see(cut);
    equal(await works.count(), 0);
    pc.off = false;
    await see(works);
    equal(await cut.count(), 0);
  } },

  "the row of the work says that the PC is gone, and why, and nothing in the chat moves": { async walk({ page, pc, pcs, open }) {
    const log = page.getByRole("log"), mini = pcs.get("mini")!, work = talk({ type: "user", text: "Count the files" }, { type: "tool", name: "Bash", summary: "ls | wc -l", ok: null });
    for (const [one, pane] of [[pc, "count"], [mini, "flag"]] as const) { one.chats.set(pane, work); one.change(pane, { status: "working" }); }
    await open("/next/pane/count");
    await see(log.getByText("Working…"));
    const at = async (): Promise<number> => (await log.getByText("Count the files").boundingBox())!.y, before = await at();
    // also where the chat was being read just then, which comes to nothing
    const { promise: over, resolve: cut } = Promise.withResolvers<void>(), fetch = pc.fetch.bind(pc);
    pc.fetch = async (request, path, query, behind) => { if (path.endsWith("/chat")) await over; return fetch(request, path, query, behind); };
    const asked = page.waitForRequest(/\/panes\/count\/chat/);
    pc.change("count", { chat: "more" });
    await asked;
    pc.off = true;
    pc.cut();
    cut();
    await until(async () => (await log.locator(".work").textContent())!.startsWith("Can't reach the PC. Reconnecting… ·"));
    equal(await at(), before);
    pc.off = false;
    await see(log.getByText("Working…"));
    equal(await at(), before);
    await page.goto(new URL("/next/pc/mini/pane/flag", page.url()).href);
    await see(log.getByText("Working…"));
    mini.old = true;
    await until(async () => (await log.locator(".work").textContent())!.startsWith("맥미니 · Update Ovis there to see it here ·"));
  } },

  "a cut says nothing while it is short, and never moves a row": { async walk({ page, pcs, open }) {
    await open("/next/");
    await see(page.getByText("landing"));
    const top = async (): Promise<number> => (await page.locator(".workspace a").first().boundingBox())!.y, before = await top();
    for (const pc of pcs.values()) pc.cut();
    await Bun.sleep(1_500);
    equal(await page.locator(".connection").textContent(), "");
    for (const pc of pcs.values()) { pc.off = true; pc.cut(); }
    await see(page.locator(".connection").getByText(/No answer/));
    equal(await top(), before);
  } },

  "the line at the bottom and the row of a PC stay as they are while a cut is short": { size: { width: 1280, height: 800 }, async walk({ page, pcs, open }) {
    await open("/next/pane/refund");
    const line = page.locator("main footer"), row = page.getByRole("region", { name: "맥미니" }), sign = (said: string) => row.getByRole("img", { name: said }), begins = row.getByRole("link", { name: /· 맥미니$/ });
    await see(line.getByText("Connected"));
    await see(line.getByText("CPU 12%"));
    await see(sign("Connected"));
    equal(await begins.count(), 1);
    // what comes and goes in between counts, too
    await line.evaluate((line) => { new MutationObserver(() => { line.setAttribute("data-moved", ""); }).observe(line, { subtree: true, childList: true, characterData: true }); });
    // first the one behind the PC of the page, then all
    for (const some of [[pcs.get("mini")!], pcs.values()]) {
      for (const pc of some) { pc.off = true; pc.cut(); }
      await Bun.sleep(700);
      deepEqual([await line.getAttribute("data-moved"), await sign("Connected").count(), await begins.count()], [null, 1, 1]);
    }
    await see(line.getByText("No connection"));
    await see(sign("No connection"));
  } },

  "a wide window has the list beside the chat": { size: { width: 1280, height: 420 }, async walk({ page, open }) {
    await open("/next/");
    await page.locator(".agents").getByRole("link", { name: /재시도 테스트/ }).click();
    await see(page.getByRole("heading", { name: "재시도 테스트" }));
    await see(page.locator(".agents a[aria-current=page]", { hasText: "재시도 테스트" }));
    await see(page.locator(".workspace a[aria-current=page]", { hasText: "checkout-api" }));
    // also in a low one
    ok(await inView(box(page)));
    // whoever gives up looking for something goes on where they typed
    await box(page).fill("한 번");
    await page.keyboard.press("ControlOrMeta+Shift+KeyK");
    await search(page).fill("landing");
    await page.keyboard.press("Escape");
    await page.keyboard.type(" 더");
    equal(await box(page).inputValue(), "한 번 더");
    // the line at the bottom leads to the one that waits
    await page.getByRole("link", { name: "1 needs you" }).click();
    await see(page.getByRole("heading", { name: "결제 중복 막기" }));
  } },

  "what is open comes into sight in the list once, and only where it is not": { size: { width: 1280, height: 420 }, async walk({ page, pc, pcs, open }) {
    const halves = page.locator(".list .scrolls"), at = (): Promise<number[]> => halves.evaluateAll((all) => all.map(({ scrollTop }) => scrollTop));
    const inSight = (): Promise<boolean> => halves.evaluateAll((all) => all.length === 2 && all.every((half) => {
      const row = half.querySelector("[aria-current]")?.getBoundingClientRect(), { top, bottom } = half.getBoundingClientRect();
      return row !== undefined && row.top >= top && row.bottom <= bottom;
    }));
    // by herdr's own id for it, as an old alert has it
    pcs.get("hatch")!.change("copy", { own: "w3:p1" });
    await open("/next/pc/hatch/pane/w3:p1");
    await until(inSight);
    ok((await at()).every((top) => top > 0));
    // what is found is read from the top
    await page.getByRole("searchbox").fill("checkout");
    await until(async () => (await at()).every((top) => top === 0));
    // whoever scrolled or pressed something is left there, whatever comes and though a PC is still waited for
    const { others = [], ...desk } = pc.entities.get("pc") as Pc;
    pc.put({ ...desk, others: [...others, { id: "slow", name: "slow", way: "address" }] });
    await open("/next/pc/hatch/pane/copy");
    await until(inSight);
    await halves.evaluateAll((all) => { for (const half of all) half.scrollTop = 0; });
    pcs.get("hatch")!.change("copy", { title: "첫 화면 그림" });
    await see(page.locator(".agents").getByText("첫 화면 그림"));
    deepEqual(await at(), [0, 0]);
    await open("/next/pane/pay");
    await until(inSight);
    deepEqual(await at(), [0, 0]);
    await page.locator(".workspace a", { hasText: "brave-valley" }).click();
    await see(page.getByRole("heading", { name: "재고 세기" }));
    ok(!await inSight());
    deepEqual(await at(), [0, 0]);
  } },

  "the pull requests and the load of the PC stand in the status line, and a pull request is found by its number": { size: { width: 1280, height: 800 }, async walk({ page, open }) {
    using served = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("<h1>Shop</h1>", { headers: { "content-type": "text/html" } }) });
    await open(`/next/pane/refund/web/${encodeURIComponent(`http://localhost:${served.port}/`)}`);
    const line = page.locator("main footer"), numbers = page.getByText("71 GB / 184 GB"), load = line.getByRole("button", { name: /CPU 12%.*Memory 39%.*Disk 90%/ });
    await see(page.frameLocator("iframe").getByRole("heading", { name: "Shop" }));
    equal(await line.getByRole("link", { name: /#482/ }).getAttribute("href"), "https://github.com/me/shop/pull/482");
    await load.click();
    await see(numbers);
    await see(page.getByText("up for 5d"));
    // a press over a web page in the box beside it closes the load too
    const spot = (await page.locator("iframe").boundingBox())!;
    await page.mouse.click(spot.x + spot.width / 2, spot.y + spot.height / 2);
    await gone(numbers);
    await load.click();
    await see(numbers);
    await page.keyboard.press("Escape");
    await gone(numbers);
    await page.getByRole("searchbox").fill("#482");
    await see(page.locator(".workspace a").filter({ hasText: "환불 화면" }));
    equal(await page.locator(".pc").count(), 1);
    // several are one mark, which tells how many there are, and a press on it lists them
    await open("/next/pane/pay");
    await line.getByRole("button", { name: "2 pull requests, first: Checks are running" }).click();
    equal(await page.getByRole("dialog", { name: "2 pull requests, first: Checks are running" }).getByRole("link", { name: "#479 A retry waits longer each time Merged" }).getAttribute("href"), "https://github.com/me/shop/pull/479");
  } },

  "back closes the numbers of a PC on a tablet, and they stay closed when it was away": { size: { width: 1024, height: 768 }, async walk({ page, pc, open }) {
    await open("/next/pane/refund");
    const button = page.locator("main footer").getByRole("button", { name: /CPU 12%/ }), numbers = page.getByText("71 GB / 184 GB");
    await button.tap();
    await see(numbers);
    await page.goBack();
    await gone(numbers);
    equal(new URL(page.url()).pathname, "/next/pane/refund");
    await button.tap();
    await see(numbers);
    pc.off = true;
    pc.cut();
    await gone(button);
    pc.off = false;
    await page.evaluate(() => { dispatchEvent(new Event("online")); });
    await see(button);
    await Bun.sleep(300);
    equal(await numbers.count(), 0);
  } },

  "a list that was folded while Ovis was updated has what is left of the accounts": { size: { width: 1280, height: 700 }, async walk({ page, pc, open }) {
    await page.addInitScript(() => { localStorage.setItem("ovis:next-list-folded", "1"); });
    // no worker keeps the files, as at an address without https, and what nobody waits for comes without the wait of a first visit
    await page.addInitScript("Object.defineProperty(navigator, 'serviceWorker', { value: { controller: {}, addEventListener() {}, register: () => new Promise(() => {}) } })");
    await open();
    // it is listed there once it has come
    await until(() => page.evaluate(() => performance.getEntriesByType("resource").some(({ name }) => name.includes("/usage-"))));
    pc.lacks = /\/usage-/;
    await page.getByRole("button", { name: "Show workspace list" }).click();
    await page.getByRole("button", { name: /^Subscription usage/ }).click();
    await see(page.getByRole("dialog", { name: "Subscription usage" }));
  } },

  "the list beside the chat keeps the sizes it was drawn to, and folds to a strip": { size: { width: 1280, height: 700 }, async walk({ page, open }) {
    await page.addInitScript(() => { localStorage.setItem("ovis:sidebar-width", "400"); });
    await open("/next/pane/pay");
    const width = async (): Promise<number> => Math.round((await page.locator(".list").boundingBox())!.width) + 1, edge = page.getByRole("separator", { name: /^Width/ });
    // the last step of a drag may be drawn a moment after the mouse has let go
    const becomes = (wide: number): Promise<void> => until(async () => await width() === wide);
    await becomes(400);
    const drag = async (by: number): Promise<void> => {
      const at = await width() + 2;
      await page.mouse.move(at, 300);
      await page.mouse.down();
      await page.mouse.move(at + by, 300, { steps: 4 });
      await page.mouse.up();
    };
    await drag(-80);
    await becomes(320);
    await drag(-300);
    await becomes(240);
    await edge.press("ArrowRight");
    const height = async (): Promise<number> => Math.round((await page.locator(".agents").boundingBox())!.height), low = await height();
    await page.getByRole("separator", { name: /^Height/ }).press("ArrowUp");
    await page.reload();
    await see(page.locator(".list"));
    equal(await width(), 256);
    equal(await height(), low + 16);
    // in a lower window they stay above what is at the foot, however high the workspaces were drawn
    await page.setViewportSize({ width: 1280, height: 360 });
    await until(async () => await height() >= 90 && await page.locator(".agents").evaluate((agents) => agents.getBoundingClientRect().bottom <= agents.parentElement!.querySelector(".list > footer")!.getBoundingClientRect().top + 1));
    await page.setViewportSize({ width: 1280, height: 700 });
    await page.getByRole("button", { name: "Hide workspace list" }).click();
    await until(async () => await page.locator(".list").count() === 0);
    await page.reload();
    await page.getByRole("navigation", { name: "Workspaces" }).getByRole("link", { name: /^내보내기 버튼/ }).click();
    await see(page.getByRole("heading", { name: "내보내기 버튼" }));
    // who waits elsewhere is said once, at the foot
    await see(page.locator("footer").getByRole("link", { name: /1/ }));
    equal(await page.getByRole("button", { name: "More" }).locator("b").count(), 0);
    await page.getByRole("button", { name: "Show workspace list" }).click();
    equal(await width(), 256);
  } },

  "a question of another pane is answered on top while somebody writes here": { async walk({ page, pc, open }) {
    await elsewhere(page, open);
    await box(page).click();
    await page.keyboard.type("half a sen");
    asks(pc, "refund");
    await see(note(page).getByText("환불 단추 만들기"));
    await see(note(page).getByText("git push origin feat/idempotency"));
    await tap(note(page).getByRole("button", { name: "Yes" }));
    await gone(note(page));
    deepEqual(pc.typed, ["refund answers refund?: 1"]);
    await page.keyboard.type("tence");
    equal(await box(page).inputValue(), "half a sentence");
  } },

  "a screen reader says each question, the end of the answer and what other agents ask or finish once, and no step on the way": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "idle" });
    pc.say("pay", { type: "text", id: "old", at: Date.now(), text: "Said before" });
    const heard = await listens(page), begin = (): void => {
      pc.say("pay", { type: "user", id: `asked ${Date.now()}`, at: Date.now(), text: "Go on", files: [] });
      pc.change("pay", { status: "working", since: Date.now() });
    };
    await open("/next/pane/pay");
    await see(page.getByText("Said before"));
    await Bun.sleep(1_500);
    equal((await heard()).filter((words) => words.includes("before")).length, 0);
    const hears = async (words: RegExp): Promise<void> => {
      let all: string[] = [];
      await until(async () => (all = [...all, ...await heard()]).length > 0);
      // and not once more
      await Bun.sleep(1_300);
      all.push(...await heard());
      equal(all.length, 1, JSON.stringify(all));
      ok(words.test(all[0]!), all[0]);
    };
    begin();
    for (const ok of [null, true]) { pc.say("pay", { type: "tool", id: "step", at: Date.now(), name: "Bash", summary: "bun test", ok, detail: true }); await Bun.sleep(300); }
    pc.writes("pay", "All 14");
    await see(page.getByText("All 14"));
    // the time it works goes on meanwhile
    await Bun.sleep(1_500);
    deepEqual(await heard(), []);
    pc.say("pay", { type: "text", id: "answer", at: Date.now(), text: "All 14 **tests** pass." });
    pc.forgets("pay");
    pc.change("pay", { status: "done", since: Date.now() });
    await hears(/^All 14 tests pass\.$/);
    // words on the way to what somebody stopped are no answer
    begin();
    pc.say("pay", { type: "text", id: "way", at: Date.now(), text: "I will push it" }, { type: "note", id: "stop", at: Date.now(), text: "", of: "stop" });
    pc.change("pay", { status: "idle", since: Date.now() });
    await see(page.getByText("I will push it"));
    await Bun.sleep(1_500);
    deepEqual(await heard(), []);
    // what comes while nobody sees the page is said when somebody does
    const hide = (hidden: boolean): Promise<unknown> => page.evaluate(`Object.defineProperty(document, "hidden", { configurable: true, value: ${hidden} }); document.dispatchEvent(new Event("visibilitychange"));`);
    await hide(true);
    pc.change("pay", { status: "blocked", since: Date.now() });
    pc.put(push("q2"));
    await see(card(page));
    await Bun.sleep(500);
    deepEqual(await heard(), []);
    await hide(false);
    await hears(/^Question: Do you want to proceed\? git push origin/);
    asks(pc, "refund");
    await hears(/^환불 단추 만들기 needs an answer in /);
    pc.gone("question:refund?");
    pc.change("refund", { status: "working", since: Date.now() });
    pc.change("refund", { status: "done", since: Date.now() });
    await hears(/^환불 단추 만들기 finished in .+ · 쓰래드리퍼\.$/);
  } },

  "a screen reader says no answer from before somebody came back, though the device knew only the ones before it": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.change("pay", { status: "working", since: Date.now() });
    const heard = await listens(page);
    await open("/next/pane/pay");
    await see(page.getByText("원인은 재시도였습니다."));
    await written(page);
    await open("/next/pane/count");
    await see(page.getByRole("heading", { name: "재고 세기" }));
    pc.say("pay", { type: "text", id: "later", at: Date.now(), text: "Said meanwhile" });
    pc.change("pay", { status: "idle", since: Date.now() });
    await open("/next/pane/pay");
    await see(page.getByText("Said meanwhile"));
    await Bun.sleep(1_500);
    equal((await heard()).filter((words) => words.includes("meanwhile")).length, 0);
  } },

  "a word that is being composed stays whole when a question comes on top": { async walk({ page, pc, open }) {
    await elsewhere(page, open);
    await box(page).click();
    // only Chromium lets a test compose; the focus is what both must leave alone
    const keys = page.context().browser()!.browserType().name() === "chromium" ? await page.context().newCDPSession(page) : null;
    await keys?.send("Input.imeSetComposition", { text: "하", selectionStart: 1, selectionEnd: 1 });
    asks(pc, "refund");
    await see(note(page).getByRole("button", { name: "No" }));
    await keys?.send("Input.imeSetComposition", { text: "한", selectionStart: 1, selectionEnd: 1 });
    await tap(note(page).getByRole("button", { name: "No" }));
    await gone(note(page));
    await see(page.locator(".composer textarea:focus"));
    if (keys) { await keys.send("Input.insertText", { text: "한" }); equal(await box(page).inputValue(), "한"); }
    deepEqual(pc.typed, ["refund answers refund?: 3"]);
  } },

  "a tap on a note nobody can have read yet does nothing": { async walk({ page, pc, open }) {
    await elsewhere(page, open);
    // pressed in the frame it comes in: a busy runner is too slow for a tap from outside
    const pressed = page.evaluate(`new Promise((done) => { const look = () => { const all = document.querySelectorAll(".note a, .note button"); if (!all.length) return requestAnimationFrame(look); for (const one of all) one.click(); done(all.length); }; look(); })`);
    asks(pc, "refund");
    equal(await pressed, 5);
    await Bun.sleep(300);
    deepEqual(pc.typed, []);
    await see(note(page));
    equal(new URL(page.url()).pathname, "/next/pane/count");
  } },

  "a note covers what stands in the page, but not what somebody chooses from or writes in, and is pressed in its very middle": { size: { width: 1280, height: 800 }, async walk({ page, pc, open }) {
    pc.gone("question:q1", "tab:export-tab");
    pc.put({ kind: "workspace", id: "checkout", name: "checkout-api", panes: ["pay", "export", "retry"], tabs: ["pay-tab", "retry-tab"] },
      { kind: "tab", id: "pay-tab", name: "Both", shape: { split: "right", share: 0.5, first: { pane: "pay" }, second: { pane: "export" } }, alone: null });
    const middle = async (what: Locator): Promise<number> => { const { x, width } = (await what.boundingBox())!; return x + width / 2; };
    // the line beside a box of files, and that between two panes in one tab
    for (const [pane, divides] of [["count", /^Width of the boxes/], ["pay", "Resize split"]] as const) {
      await open(`/next/pane/${pane}`);
      if (pane === "count") await page.getByRole("link", { name: "Files", exact: true }).click();
      const line = page.getByRole("separator", { name: divides }), view = note(page).getByRole("link", { name: "View", exact: true });
      // that of the boxes has no width of its own, so none is seen
      await line.waitFor({ state: "attached" });
      asks(pc, "refund", { id: `beside ${pane}`, text: "", about: null, options: [] });
      await see(view);
      const apart = Math.abs(await middle(view) - await middle(line));
      ok(apart < 3, `${apart} px`);
      await tap(view);
      await see(page.getByRole("heading", { name: "환불 단추 만들기" }));
    }
    // what a program wants to copy, over the first lines of a terminal: the words of a question are read there
    const terminal = pc.terminal("retry"), copies = page.getByText("The program wants to copy"), words = note(page).getByText("Delete the refunds?");
    terminal.print("$ ");
    // a browser lets a page copy only after a tap, but for the Safari of these ways
    await page.addInitScript(() => { navigator.clipboard.writeText = () => Promise.reject(new Error("no tap")); });
    await open("/next/pane/retry/terminal");
    await until(async () => (await page.locator("section.terminal").textContent())!.includes("$"));
    terminal.print(`\x1b]52;c;${btoa("some words")}\x07`);
    await see(copies);
    asks(pc, "refund", { id: "over a line", text: "Delete the refunds?" });
    await words.click({ trial: true });
    await tap(note(page).getByRole("button", { name: "Dismiss", exact: true }));
    await gone(note(page));
    await see(copies);
    // over a phone's keyboard there is no room for both
    await page.setViewportSize({ width: 390, height: 480 });
    await open("/next/pane/count");
    await box(page).fill("/");
    asks(pc, "refund", { id: "under a list", text: "Delete the refunds?" });
    await see(words);
    await page.getByRole("option").first().click({ trial: true });
    pc.another("pay", talk({ type: "user", text: "why twice?" }, { type: "text", text: "It was tried again." }));
    await open("/next/pane/pay");
    const comment = page.getByRole("button", { name: "Comment", exact: true }), field = page.getByRole("textbox", { name: "Comment" });
    // what the PC tells may be drawn over what was selected
    await until(async () => { await page.evaluate(() => { const reply = document.querySelector(".row > .says"); if (reply) getSelection()!.selectAllChildren(reply); }); await Bun.sleep(100); return comment.isVisible(); });
    await comment.tap();
    await field.fill("and why?");
    asks(pc, "refund", { id: "under a comment", text: "Delete the refunds?" });
    await see(words);
    // where its first words stand
    await field.click({ trial: true, position: { x: 20, y: 16 } });
  } },

  "a press on a note counts for what stood there when it began": { size: { width: 1280, height: 800 }, async walk({ page, pc, open }) {
    await elsewhere(page, open);
    asks(pc, "refund");
    pc.next = (request) => ({ request, result: "refused", why: "failed" });
    pc.delayMs = 800;
    await tap(note(page).getByRole("button", { name: "Yes" }));
    // held while the first answer is on its way, and let go long after that was refused
    await note(page).getByRole("button", { name: "No" }).hover();
    await page.mouse.down();
    await see(note(page).getByText("Not answered"));
    await Bun.sleep(900);
    await page.mouse.up();
    await Bun.sleep(700);
    deepEqual(pc.typed, []);
    await tap(note(page).getByRole("button", { name: "No" }));
    await gone(note(page));
    deepEqual(pc.typed, ["refund answers refund?: 3"]);
  } },

  "what is asked elsewhere while the page still fetches what finds out the news is told once that is here": { async walk({ page, pc, open }) {
    let come = (): void => {};
    const here = new Promise<void>((resolve) => { come = resolve; });
    // what the page's own worker fetches goes by no route of a test
    await page.addInitScript("delete Navigator.prototype.serviceWorker");
    await page.route(/\/news-[^/]+\.js$/, async (route) => { await here; await route.continue(); });
    await elsewhere(page, open);
    // the title counts it: the page has heard of it, and there is no note yet
    const title = await page.title();
    asks(pc, "refund", { id: "early", text: "Asked early" });
    await until(async () => await page.title() !== title);
    equal(await note(page).getByText("Asked early").count(), 0);
    come();
    await see(note(page).getByText("Asked early"));
  } },

  "a note has a yes and a no only where all that is asked can be seen": { async walk({ page, pc, open }) {
    await elsewhere(page, open);
    const only = async (more: Partial<Question>): Promise<void> => {
      asks(pc, "refund", { id: JSON.stringify(more), ...more });
      await see(note(page).getByText(more.text!));
      await see(note(page).getByRole("link", { name: "View", exact: true }));
      equal(await note(page).getByRole("button").count(), 1);
    };
    await only({ text: "A long one", about: "echo one line of it\n".repeat(40) });
    await only({ text: "No command", about: null });
    await only({ text: "Which ones", many: true });
    await only({ text: "Own words", write: true });
    await only({ text: "Not a yes", options: ["Red", "Blue"].map((label, i) => ({ id: String(i), label, detail: null })) });
    asks(pc, "refund", { id: "cut", text: "", about: null, options: [] });
    await see(note(page).getByText("Ovis cannot read this dialog"));
    await tap(note(page).getByRole("link", { name: "View", exact: true }));
    await see(page.getByRole("heading", { name: "환불 단추 만들기" }));
    await gone(note(page));
  } },

  "a note goes away when its question is answered elsewhere or its pane is muted, and the next one comes": { async walk({ page, pc, pcs, open }) {
    await elsewhere(page, open);
    asks(pc, "refund");
    await see(note(page).getByText("환불 단추 만들기"));
    asks(pcs.get("mini")!, "flag");
    await see(note(page).getByText("1 more"));
    await see(note(page).getByText("환불 단추 만들기"));
    pc.gone("question:refund?");
    await see(note(page).getByText("--retry 옵션"));
    pcs.get("mini")!.gone("question:flag?");
    await gone(note(page));
    asks(pc, "refund", { id: "q3" });
    await see(note(page));
    pc.change("refund", { quiet: true });
    await gone(note(page));
  } },

  "the list says of an agent that its alerts are muted, and of a checkout that it is on no branch": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const workspace = pc.entities.get("workspace:checkout") as Workspace, { branch: _, ...without } = workspace;
    await open("/next/");
    await see(page.locator(".list"));
    equal(await page.locator(".list").getByRole("img", { name: "Alerts muted" }).count(), 0);
    pc.change("refund", { quiet: true });
    pc.put({ ...without, detached: true });
    await see(page.locator(".list").getByRole("img", { name: "Alerts muted" }));
    await see(page.locator(".list").getByText("Detached HEAD"));
  } },

  "the letters of a file have the size somebody chose for files, and its long lines go on below where they asked for that": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.files.set("/home/me/shop/long.ts", `const one = "${"word ".repeat(80)}";\n`);
    // as today's settings keep them: the size for files by itself
    const kept = ({ fileFontSize = null, ...others }: { fileFontSize?: number | null }): Promise<unknown> => page.addInitScript(([settings, size]) => { localStorage.setItem("ovis:settings", settings!); localStorage.setItem("ovis:file-font-size", size!); }, [JSON.stringify(others), JSON.stringify(fileFontSize)]);
    const measure = async (settings: object): Promise<{ letters: number; lead: number; wraps: boolean }> => {
      await kept(settings);
      await open(`/next/pane/pay/file/${encodeURIComponent("/home/me/shop/long.ts")}`);
      const lines = page.locator("pre.lines");
      await see(lines);
      return await lines.evaluate((box) => ({ letters: parseFloat(getComputedStyle(box).fontSize), lead: parseFloat(getComputedStyle(box).lineHeight), wraps: box.classList.contains("wraps") }));
    };
    const usual = await measure({}), larger = await measure({ uiFontSize: 16 }), chosen = await measure({ fileFontSize: 21, wrapCode: true });
    equal(usual.wraps, false);
    // the lines stand as far apart as before where nobody chose a size for files
    deepEqual([usual.lead, larger.lead], [20, 20]);
    deepEqual({ ...chosen, letters: Math.round(chosen.letters / usual.letters * 100) }, { letters: 150, lead: 30, wraps: true });
    // a text as it is read, with its headings; and the name of a file keeps its colour
    pc.files.set("/home/me/shop/read.md", "# Shop\n\nIt sells `src/app.ts`.\n");
    const read = async (settings: object): Promise<{ sizes: number[]; colour: boolean }> => {
      await kept(settings);
      await open(`/next/pane/pay/file/${encodeURIComponent("/home/me/shop/read.md")}`);
      await see(page.getByText("It sells"));
      return await page.locator("article.says").evaluate((text) => ({
        sizes: [...text.querySelectorAll("p, h3")].map((one) => parseFloat(getComputedStyle(one).fontSize)), colour: CSS.supports("color", getComputedStyle(text).getPropertyValue("--file").trim()),
      }));
    };
    const plain = await read({}), large = await read({ fileFontSize: 21 });
    deepEqual([plain.sizes.length, plain.colour, large.colour, ...large.sizes.map((size, i) => Math.round(size / plain.sizes[i]! * 10))], [2, true, true, 15, 15]);
  } },

  "an answer from a note that came too late says so": { async walk({ page, pc, open }) {
    await elsewhere(page, open);
    asks(pc, "refund");
    pc.next = (request) => { pc.gone("question:refund?"); return { request, result: "gone", now: null }; };
    await tap(note(page).getByRole("button", { name: "Yes" }));
    await see(note(page).getByText("Too late"));
    await tap(note(page).getByRole("button", { name: "Dismiss" }));
    await gone(note(page));
    deepEqual(pc.typed, []);
  } },

  "a question that came while the list of a phone was open waits for that, and the next one is told beside an answer too late": { async walk({ page, pc, open }) {
    await elsewhere(page, open);
    await page.getByRole("link", { name: /^Back/ }).tap();
    await page.waitForURL("**/next/");
    asks(pc, "refund");
    await see(page.locator(".agents h3", { hasText: /^Needs you\s*2/ }));
    equal(await note(page).count(), 0);
    await page.locator(".workspace").getByRole("link", { name: "brave-valley" }).tap();
    await see(note(page).getByText("환불 단추 만들기"));
    pc.next = (request) => { asks(pc, "refund", { id: "q2" }); return { request, result: "gone", now: null }; };
    await tap(note(page).getByRole("button", { name: "Yes" }));
    await see(note(page).getByText("Too late"));
    equal(await note(page).getByRole("button", { name: "Yes" }).count(), 0);
    await tap(note(page).getByRole("button", { name: "Dismiss" }));
    await see(note(page).getByRole("button", { name: "Yes" }));
    deepEqual(pc.typed, []);
  } },

  "long work that ends elsewhere is one line that leaves by itself": { async walk({ page, pc, open }) {
    await elsewhere(page, open);
    pc.change("export", { status: "working", since: Date.now() });
    pc.change("export", { status: "done", since: Date.now() + 5_000 });
    await Bun.sleep(300);
    await gone(note(page));
    pc.change("retry", { status: "done", since: Date.now() });
    await see(note(page).getByText("재시도 테스트"));
    await gone(note(page));
    // a slow first frame must not burn the note's time before it is drawn and tappable
    await page.evaluate(() => {
      const own = window.requestAnimationFrame.bind(window);
      window.requestAnimationFrame = (cb) => {
        if (!document.querySelector("[aria-label='News from other panes']")) return own(cb);
        window.requestAnimationFrame = own;
        return window.setTimeout(() => own(cb), 3_100);
      };
    });
    pc.change("refund", { status: "done", since: Date.now() });
    await tap(note(page).getByRole("link"));
    await see(page.getByRole("heading", { name: "환불 단추 만들기" }));
  } },

  "what ended while a question was on top is told after it, and an error learned of late is told too": { async walk({ page, pc, open }) {
    await elsewhere(page, open);
    asks(pc, "refund");
    await see(note(page).getByText("환불 단추 만들기"));
    pc.change("retry", { status: "done", since: Date.now() });
    await see(note(page).getByText("1 more"));
    // the PC learns when it really ended
    pc.change("retry", { since: Date.now() - 2_000 });
    await Bun.sleep(300);
    await tap(note(page).getByRole("button", { name: "Dismiss" }));
    await see(note(page).getByText("재시도 테스트"));
    pc.change("retry", { failed: true });
    await see(note(page).getByText("Stopped on an error"));
    await gone(note(page));
    // of what had ended before somebody came nothing is news, however late it is learned
    pc.change("export", { failed: true });
    pc.change("count", { title: "재고 세기 2" });
    await see(page.getByRole("heading", { name: "재고 세기 2" }));
    equal(await note(page).count(), 0);
  } },

  "a note leaves the question that is open and the message box alone": { size: { width: 390, height: 480 }, async walk({ page, pc, open }) {
    await open();
    await see(card(page));
    asks(pc, "refund");
    await see(page.getByRole("button", { name: "More" }).getByText("1"));
    const over = async (what: Locator): Promise<boolean> => {
      const on = await note(page).count() ? await note(page).boundingBox() : null;
      return on !== null && on.y + on.height > (await what.boundingBox())!.y;
    };
    equal(await over(card(page)), false);
    await page.setViewportSize({ width: 390, height: 844 });
    await see(note(page));
    equal(await over(card(page)), false);
  } },

  "seven windows of one browser are all told and all send, though it opens six connections to a PC without https": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    // the first WebSocket of each does not open, as where its PC or the network was away for a moment, and what takes its place for 6 s goes at once here
    await page.context().addInitScript(() => {
      const wait = globalThis.setTimeout;
      let first = true;
      globalThis.setTimeout = ((done: () => void, ms?: number) => wait(done, ms === 6_000 ? 100 : ms)) as typeof setTimeout;
      globalThis.WebSocket = class extends WebSocket { constructor(url: string) { super(first ? url.replace("/v1/", "/none/") : url); first = false; } } as typeof WebSocket;
    });
    await open();
    const windows = [page, ...await Promise.all(Array.from({ length: 6 }, async () => {
      const next = await page.context().newPage();
      await next.goto(page.url(), { waitUntil: "commit" });
      return next;
    }))];
    for (const [i, one] of windows.entries()) await write(one, `from ${i}`);
    await until(() => windows.every((_, i) => pc.typed.includes(`pay gets from ${i}`)));
    pc.change("pay", { status: "blocked" });
    await until(async () => (await Promise.all(windows.map((one) => one.title()))).every((title) => title === "(1) 결제 중복 막기 · Ovis"));
  } },

  "while its PC is off a page opens no WebSocket for nothing, also when somebody comes back to it": { async walk({ page, pc, open }) {
    await open();
    await see(card(page));
    let opened = 0, asked = 0;
    page.on("websocket", () => { opened += 1; });
    page.on("response", (answer) => { if (answer.status() === 502 && answer.url().includes("/api/health")) asked += 1; });
    pc.off = true;
    pc.cut();
    await until(() => asked > 0);
    for (const before of [asked, asked + 1]) {
      await page.evaluate("document.dispatchEvent(new Event('visibilitychange'))");
      await until(() => asked > before);
    }
    equal(opened, 0);
    pc.off = false;
    pc.gone("question:q1");
    await gone(card(page));
    ok(opened > 0);
  } },

  "where no WebSocket opens, what a PC tells comes over a request": { async walk({ page, pc, open }) {
    pc.requests = true;
    await open();
    await see(card(page));
    pc.cut();
    pc.gone("question:q1");
    await gone(card(page));
    pc.writes("pay", "Words as they come.");
    await see(page.getByText("Words as they come."));
    // nor where the browser allows none
    await page.addInitScript("globalThis.WebSocket = class { constructor() { throw new Error('SecurityError'); } }");
    await page.reload();
    await see(page.getByText("Words as they come."));
  } },

  "of two windows one sounds, also where nobody looks, and none where somebody has the pane open": { async walk({ page, pc, pcs, open }) {
    const context = page.context();
    // a browser with much to do is slow to hand on what one window tells another
    await context.addInitScript(() => {
      globalThis.BroadcastChannel = class extends BroadcastChannel { override postMessage(said: unknown): void { setTimeout(() => super.postMessage(said), 1_000); } };
    });
    await context.addInitScript(played);
    await open("/next/pane/export");
    const other = await context.newPage();
    await other.goto(new URL("/next/", page.url()).href);
    for (const each of [page, other]) { await see(each.locator("body")); await wakes(each); }
    // it opens in the chat of the first one, and somebody goes to the list there
    await other.locator("a.back").click();
    await see(other.getByText("landing"));
    asks(pcs.get("mini")!, "flag");
    await until(async () => (await heard(page, other)).length > 0);
    await Bun.sleep(1_500);
    deepEqual(await heard(page, other), [660, 880]);
    pc.change("export", { status: "working", since: Date.now() - 1_000 });
    await Bun.sleep(200);
    pc.change("export", { status: "done", since: Date.now() });
    await Bun.sleep(2_500);
    deepEqual(await heard(page, other), [660, 880]);
  } },

  "a window that was open before sounds were turned on in another one sounds after the next press": { async walk({ page, pcs, open }) {
    const context = page.context();
    await context.addInitScript(played);
    await context.addInitScript(() => { localStorage.setItem("ovis:settings", '{"alertDone":"always"}'); });
    await open("/next/pane/export");
    await see(page.locator("[role=log]"));
    const other = await context.newPage();
    await other.goto(new URL("/next/settings/alerts", page.url()).href);
    await other.getByRole("switch", { name: "Play sounds" }).click();
    await until(async () => (await heard(other)).length === 2);
    await other.close();
    await until(() => page.evaluate<boolean>(`performance.getEntriesByType("resource").some(({ name, responseEnd }) => /\\/assets\\/sound-/.test(name) && responseEnd > 0)`));
    await wakes(page);
    asks(pcs.get("mini")!, "flag");
    await until(async () => (await heard(page)).length > 0);
    deepEqual(await heard(page), [660, 880]);
  } },

  "sounds that did not load at first are fetched again with the next news": { async walk({ page, pc, pcs, open }) {
    await page.addInitScript(played);
    pc.lacks = /\/sound-/;
    await open("/next/pane/export");
    await until(() => pc.came.some((path) => /\/sound-/.test(path)));
    await see(page.locator("[role=log]"));
    await Bun.sleep(300);
    pc.lacks = null;
    // news that comes before the page has heard of the failure asks for nothing: then the next does
    let news = 0;
    await until(async () => {
      if (await page.evaluate<boolean>(`performance.getEntriesByType("resource").some(({ name, responseEnd, decodedBodySize }) => /\\/assets\\/sound-/.test(name) && responseEnd > 0 && decodedBodySize > 500)`)) return true;
      if (news++ % 20 === 0) asks(pcs.get("mini")!, "flag", { id: `news ${news}` });
      return false;
    });
    await wakes(page);
    asks(pcs.get("mini")!, "flag", { id: "again?" });
    await until(async () => (await heard(page)).length > 0);
    deepEqual(await heard(page), [660, 880]);
  } },

  "of two windows one sounds also where the browser keeps nothing": { async walk({ page, pcs, open }) {
    const context = page.context();
    await context.addInitScript(`Object.defineProperty(globalThis, "indexedDB", { get() { throw new Error("denied"); } })`);
    await context.addInitScript(played);
    await context.addInitScript(`globalThis.said = 0; new BroadcastChannel("ovis-next-sound").onmessage = () => { said += 1; }`);
    // each waits until both have said a word, however long that takes here
    await page.clock.install();
    await open("/next/");
    const other = await context.newPage();
    await other.goto(page.url());
    for (const each of [page, other]) { await see(each.getByText("landing")); await wakes(each); }
    await page.clock.pauseAt(Date.now() + 60_000);
    asks(pcs.get("mini")!, "flag");
    for (const each of [page, other]) await until(async () => { await page.clock.runFor(1); return await each.evaluate<number>("said") > 0; });
    deepEqual(await heard(page, other), []);
    await page.clock.runFor(1_000);
    await until(async () => (await heard(page, other)).length > 0);
    await page.clock.runFor(2_000);
    deepEqual(await heard(page, other), [660, 880]);
  } },

  "a window that still asks what the browser keeps is silent once another one sounded": { async walk({ page, pc, pcs, open }) {
    // it takes for ever to write
    await page.addInitScript(`const { transaction } = IDBDatabase.prototype; IDBDatabase.prototype.transaction = function (name, mode) { return mode === "readwrite" ? { objectStore: () => ({ get: () => ({}), put: () => ({}), delete: () => ({}) }) } : transaction.call(this, name, mode); }`);
    await page.addInitScript(played);
    await page.addInitScript(`globalThis.others = new BroadcastChannel("ovis-next-sound"); others.onmessage = ({ data }) => { others.said = data; }`);
    await page.clock.install();
    await open("/next/");
    await see(page.getByText("landing"));
    await wakes(page);
    await page.clock.pauseAt(Date.now() + 60_000);
    for (const [one, pane, isOther] of [[pcs.get("mini")!, "flag", true], [pc, "export", false]] as const) {
      await page.evaluate("others.said = undefined");
      asks(one, pane);
      await until(async () => { await page.clock.runFor(1); return await page.evaluate("others.said !== undefined"); });
      await page.clock.runFor(1_000);
      if (isOther) await page.evaluate("others.postMessage([others.said[0], -1])");
      // what is told between windows comes when it comes
      await Bun.sleep(300);
      await page.clock.runFor(5_500);
      await Bun.sleep(100);
      deepEqual(await heard(page), isOther ? [] : [660, 880]);
    }
  } },

  "work that does not say when it ended is heard each time": { async walk({ page, pc, open }) {
    await page.clock.install();
    await page.addInitScript(played);
    await open("/next/");
    await see(page.getByText("landing"));
    await wakes(page);
    for (const times of [1, 2]) {
      pc.change("export", { status: "working", since: undefined });
      await Bun.sleep(300);
      pc.change("export", { status: "done", since: undefined });
      await until(async () => { await page.clock.runFor(200); return (await heard(page)).length === times * 2; });
      // the other one comes later than what may still be the same
      await page.clock.fastForward("01:05");
      await see(page.getByText("landing"));
    }
  } },

  "the alerts of the device are turned on in the bar of a pane, and in its menu on a phone": { async walk({ page, open }) {
    await page.addInitScript(() => {
      class Notification { static permission = "default"; static requestPermission = async (): Promise<string> => "denied"; }
      Object.assign(globalThis, { Notification, PushManager: class {} });
    });
    const said = page.locator(".pane header").getByText("This browser does not allow alerts from Ovis.");
    await open();
    await page.getByRole("button", { name: "More", exact: true }).tap();
    await tap(page.getByRole("button", { name: "Alerts on this device On in the app" }));
    await see(said);
    // on an iPad held upright it would leave the tabs no room
    await page.setViewportSize({ width: 820, height: 1180 });
    await page.getByRole("button", { name: "More", exact: true }).tap();
    await see(page.getByRole("menuitem", { name: "Alerts on this device On in the app" }));
    await page.keyboard.press("Escape");
    await page.setViewportSize({ width: 1280, height: 800 });
    await gone(said);
    await page.locator(".pane header").getByRole("button", { name: "Alerts on this device" }).click();
    await see(said);
    equal(await page.locator(".list").getByRole("button", { name: "Alerts" }).count(), 0);
  } },

  "that the sign-in to the account is over is told until somebody puts it away": { async walk({ page, open }) {
    await page.addInitScript(`globalThis.ovisWay = (near) => ({ ...near, ended: async () => localStorage.getItem("ovis:desktop-sign-in-again:a:1") ? null : { id: "ovis:desktop-sign-in-again:a:1", removed: localStorage.getItem("removed") !== null } })`);
    await open("/next");
    const line = page.getByRole("status").filter({ has: page.getByRole("button", { name: "Dismiss" }) });
    await see(line.getByText("Your sign-in ended. Sign in again to see every PC of your account."));
    match((await line.getByRole("link", { name: "Sign in" }).getAttribute("href"))!, /settings=environments&section=account/);
    await page.evaluate(() => { localStorage.setItem("removed", "1"); });
    await page.reload();
    await see(line.getByText("This device was removed from your account."));
    // a press right as a line comes is not meant for it
    await Bun.sleep(600);
    await line.getByRole("button", { name: "Dismiss" }).tap();
    await gone(line.getByText("This device was removed from your account."));
    // today's screens do not tell of it again either
    equal(await page.evaluate(`localStorage.getItem("ovis:desktop-sign-in-again:a:1")`), "1");
  } },

  "a phone's browser is told once how alerts come to it": { device: { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 Version/26.1 Safari/604.1", platform: "iPhone", touch: 5 }, async walk({ page, pc, open }) {
    pc.notices = { devices: [] };
    await open("/next/");
    const line = page.getByRole("status").filter({ has: page.getByRole("button", { name: "Dismiss" }) }), hint = line.getByText("add Ovis to its Home Screen: Share > Add to Home Screen");
    await see(hint);
    while (await hint.count() > 0) { await line.getByRole("button", { name: "Dismiss" }).tap(); await Bun.sleep(100); }
    equal(await page.evaluate("localStorage.getItem('ovis:install-hint-dismissed')"), "1");
    const asked = page.waitForResponse(/\/v1\/notices/);
    await page.reload();
    await asked;
    await Bun.sleep(300);
    equal(await line.count(), 0);
  } },

  "a PC that waits to be added, a device that asks to be let in and a relay that stopped are told, and lead to where one answers": { both: true, async walk({ page, pc, first, open }) {
    await page.addInitScript(`globalThis.ovisWay = (near) => ({ ...near, joins: async () => localStorage.getItem("ovis:unconfirmed-pc:a") ? [] : [{ id: "ovis:unconfirmed-pc:a", name: "attic" }] })`);
    pc.notices = { devices: [], waits: { id: "n1", name: "old-pixel" }, relay: { why: "sign_in" } };
    await open("/next");
    const line = page.getByRole("status").filter({ has: page.getByRole("button", { name: "Dismiss" }) }), away = line.getByRole("button", { name: "Dismiss" });
    await see(line.getByText("old-pixel, a device that was removed here, asks to be let in again."));
    // for this once: today's Ovis keeps the screen to come back to, and is not what this device opens from then on
    equal(await line.getByRole("link", { name: "Answer" }).getAttribute("href"), first ? "/?today=%2F" : "/");
    // a press right as a line comes is not meant for it, and a busy browser is long at drawing one
    const putAway = async (words: string): Promise<void> => { await until(async () => { await Bun.sleep(600); if (await line.getByText(words).count() > 0) await away.tap(); return await line.getByText(words).count() === 0; }); };
    await putAway("old-pixel");
    await see(line.getByText("A PC that calls itself “attic” waits to be added to your account."));
    await putAway("attic");
    await see(line.getByText("The Ovis relay needs an Ovis account"));
    // today's screens do not tell of that PC again either
    equal(await page.evaluate(`localStorage.getItem("ovis:unconfirmed-pc:a")`), "1");
    match((await line.getByRole("link", { name: "Sign in" }).getAttribute("href"))!, /settings=environments&section=account/);
    // that it will be so is another thing, and one this version does not know says nothing
    await putAway("Ovis relay");
    const soon = new Date(Date.now() + 12 * 86_400_000);
    pc.notices = { devices: [], relay: { why: "sign_in", from: soon.getTime() } };
    await page.evaluate(() => { document.dispatchEvent(new Event("visibilitychange")); });
    await see(line.getByText(`From ${await page.evaluate((at) => new Date(at).toLocaleDateString("en", { month: "long", day: "numeric" }), soon.getTime())} on the Ovis relay needs an Ovis account.`));
    // a day that went by is told as such
    pc.notices = { devices: [], relay: { why: "sign_in", from: Date.parse("2026-01-05T12:00:00Z") } };
    await page.evaluate(() => { document.dispatchEvent(new Event("visibilitychange")); });
    await see(line.getByText("needs an Ovis account by now"));
    pc.notices = { devices: [], relay: { why: "moon" as "other" } };
    await page.evaluate(() => { document.dispatchEvent(new Event("visibilitychange")); });
    await gone(line.getByText("Ovis relay"));
  } },

  "a device that may only watch is told as well, and a line that was put away is so when the list is opened again": { both: true, async walk({ page, pc, first, open }) {
    pc.watch = true;
    pc.notices = { open: "192.168.0.7", devices: [] };
    await page.addInitScript(() => { localStorage.setItem("ovis:last-viewed-pane", "[]"); });
    await open("/next/");
    const line = page.getByRole("status").filter({ has: page.getByRole("button", { name: "Dismiss" }) });
    const stays = page.getByRole("status").getByText("Anyone who can reach 192.168.0.7 on your network");
    await see(stays);
    if (first) while (await line.count() > 0) { await line.getByRole("button", { name: "Dismiss" }).tap(); await Bun.sleep(100); }
    await page.getByRole("link", { name: /brave-valley/ }).first().tap();
    await gone(page.locator(".agents"));
    const asked = page.waitForResponse(/\/v1\/notices/);
    await page.getByRole("link", { name: /^Back/ }).tap();
    await see(page.locator(".agents"));
    await asked;
    await Bun.sleep(300);
    equal(await line.count(), 0);
    await see(stays);
  } },

  "a page that goes out of sight tells the PC that nobody uses it any more, and that somebody does once it is back": { async walk({ page, pc, open }) {
    const told: string[] = [];
    // each once the PC has answered it: the one that it is to refuse is still to come
    page.on("requestfinished", (request) => { const { pathname, search } = new URL(request.url()); if (pathname === "/v1/here") told.push(`${request.method()} ${search}`); });
    await open("/next/");
    await page.locator(".list").tap({ position: { x: 5, y: 5 } });
    await until(async () => told.length === 1);
    const hide = async (hidden: boolean): Promise<void> => { await page.evaluate((is) => { Object.defineProperty(document, "hidden", { value: is, configurable: true }); document.dispatchEvent(new Event("visibilitychange")); }, hidden); };
    await hide(true);
    await until(async () => told.length === 2);
    await hide(false);
    await until(async () => told.length === 3);
    const name = told[0]!.slice("POST ".length);
    equal(/^\?page=\w+$/.test(name), true);
    deepEqual(told, [`POST ${name}`, `DELETE ${name}`, `POST ${name}`]);
    // where that word does not reach the PC it is told soon again, and not only after half a minute
    pc.hereFails = 1;
    let posts = 0;
    const again = page.waitForRequest((request) => request.method() === "POST" && new URL(request.url()).pathname === "/v1/here" && ++posts === 2);
    await hide(true);
    await hide(false);
    await again;
    await until(async () => told.length === 6);
    deepEqual(told.slice(3), [`DELETE ${name}`, `POST ${name}`, `POST ${name}`]);
  } },

  "who went to see the device that a line told of finds the next line as they come back": { async walk({ page, pc, open }) {
    pc.notices = { devices: [{ id: "j1", name: "Pixel", at: Date.now() - 60_000, by: "iPhone" }], version: { id: "r6", name: "0.6.1" } };
    await page.addInitScript(() => localStorage.setItem("ovis:last-viewed-pane", "[]"));
    await open("/next/");
    const line = page.getByRole("status").filter({ has: page.getByRole("button", { name: "Dismiss" }) });
    // a press in the moment that the line comes is not meant for it
    await until(async () => { await line.getByRole("link", { name: "Connect devices" }).tap(); return page.url().endsWith("/next/settings/devices"); });
    await see(page.getByRole("dialog", { name: "Settings" }).getByRole("heading", { name: "PCs & devices", level: 1 }));
    await page.goBack();
    await see(line.getByText("Ovis v0.6.1 is available."));
    equal(await line.getByText("Pixel").count(), 0);
  } },

  "one line at the foot of the list tells what somebody ought to know, the weightiest first, until it is put away": { both: true, async walk({ page, pc, first, open }) {
    pc.notices = { open: "192.168.0.7", devices: [{ id: "j1", name: "Pixel", at: Date.now() - 60_000, by: "iPhone" }], version: { id: "r6", name: "0.6.1" } };
    await page.addInitScript(() => {
      Object.assign(globalThis, { Notification: class { static permission = "granted"; }, PushManager: class {} });
      if (sessionStorage.getItem("told")) return;
      sessionStorage.setItem("told", "1");
      localStorage.setItem("ovis:next-alerts", "failed");
      localStorage.setItem("ovis:last-viewed-pane", "[]");
    });
    await open("/next/");
    const line = page.getByRole("status").filter({ has: page.getByRole("button", { name: "Dismiss" }) });
    const back = first ? "&today=%2F" : "";
    const putAway = async (text: string | RegExp, action?: string, href?: string): Promise<void> => {
      await see(line.getByText(text));
      equal(await line.count(), 1);
      if (href) equal(await line.getByRole("link", { name: action! }).getAttribute("href"), href);
      else if (action) await see(line.getByRole("button", { name: action }));
      // the second tap of two lands on the line that comes in its place, which nobody has read; after the last one it is meant for the list
      const last = first ? text === "New screens." : href?.includes("about"), dismiss = line.getByRole("button", { name: "Dismiss" });
      while (await line.getByText(text).count() > 0) { await (last ? dismiss.tap() : dismiss.dblclick()); await Bun.sleep(100); }
    };
    // that everybody in the network may type is told above it for as long as it is so, and nobody can put that away
    const stays = page.getByRole("status").filter({ hasText: "Anyone who can reach 192.168.0.7 on your network" });
    await see(stays);
    equal([await stays.getByRole("link", { name: "Connect devices" }).getAttribute("href"), await stays.getByRole("button").count()].join(), "/next/settings/devices,0");
    await putAway(/A new device joined at .+: Pixel, approved on iPhone\./, "Connect devices", "/next/settings/devices");
    await putAway(/Alerts come only while this page is open|The alerts could not be turned on/, "Turn alerts on again");
    // who was looked at here is looked at on every device
    equal(pc.notices.devices.length, 0);
    await putAway("Ovis v0.6.1 is available.", "What's new", `/?settings=about${back}`);
    if (first) await putAway("New screens.");
    equal(await line.count(), 0);
    const told = page.waitForResponse(/\/v1\/notices/);
    await page.reload();
    await told;
    await see(page.getByText("landing"));
    equal(await line.count(), 0);
    await see(stays);
    // it goes once that is over
    const ask = async (): Promise<void> => { const answer = page.waitForResponse(/\/v1\/notices/); await page.evaluate(() => { document.dispatchEvent(new Event("visibilitychange")); }); await answer; };
    const { open: address, ...others } = pc.notices;
    pc.notices = others;
    await ask();
    await gone(stays);
    // a look for a newer version may fail, and what was put away of it stays so
    pc.notices = { devices: [], open: address! };
    await Bun.sleep(300);
    await ask();
    await see(stays);
    pc.notices = others;
    await ask();
    await gone(stays);
    await Bun.sleep(300);
    equal(await line.count(), 0);
  } },

  "a page from before its Ovis was updated says so, also where its list was not open until then, and a press brings the new one, on a slow line too": { async walk({ page, pc, open }) {
    const line = olderLine(page), press = line.getByRole("button", { name: "Load again" });
    pc.before = true;
    const fetched = page.waitForResponse(/\/notice-/);
    await open("/next/pane/pay");
    await fetched;
    await written(page);
    // from now on it is gone, as after an update
    pc.lacks = /\/notice-/;
    await page.getByRole("link", { name: "Back" }).tap();
    await see(page.getByText("landing"));
    await looksAgain(page);
    equal(await line.count(), 0);
    pc.before = false;
    await looksAgain(page);
    await see(line);
    pc.lacks = null;
    // the worker shows the page it keeps after 1.5 s
    const part = pc.part.bind(pc), begins = (): Promise<string | null> => page.locator("script[type=module]").getAttribute("src");
    pc.part = async (path) => { if (path === "page") await Bun.sleep(2_000); await part(path); };
    equal(await begins(), "/next/assets/before.js");
    // a press right after it came counts for nothing
    while (await press.count() > 0) { await press.tap({ timeout: 1_000 }).catch(() => {}); await Bun.sleep(100); }
    await page.waitForFunction(() => /index/.test(document.querySelector("script[type=module]")?.getAttribute("src") ?? ""));
    await see(page.getByText("landing"));
    equal(await line.count(), 0);
  } },

  "that a page is from before stays put away where its PC did not say once which page it has, and is not told while that is away": { async walk({ page, pc, open }) {
    const line = olderLine(page), dismiss = line.getByRole("button", { name: "Dismiss" });
    pc.before = true;
    await open("/next/");
    await see(page.getByText("landing"));
    pc.before = false;
    await looksAgain(page);
    await see(line);
    pc.off = true;
    pc.cut();
    await gone(line);
    pc.off = false;
    await see(line);
    while (await dismiss.count() > 0) { await dismiss.tap({ timeout: 1_000 }).catch(() => {}); await Bun.sleep(100); }
    pc.halfPage = true;
    await looksAgain(page);
    pc.halfPage = false;
    for (let i = 0; i < 2; i++) { await looksAgain(page); equal(await line.count(), 0); }
  } },

  // a file that a part needs, and the part itself: Safari and older Chromes remember of a module that it did not come
  ...Object.fromEntries((["the part itself", "a file that it needs"] as const).map((which): [string, Ways[string]] => [`a part that did not come once is there at the next press, without the page being loaded anew: ${which}`, { async walk({ page, pc, open }) {
    const from = join(import.meta.dirname, "../../dist/next"), [part] = [...new Bun.Glob("settings-dialog-*.js").scanSync(join(from, "assets"))];
    const needs = [...(await Bun.file(join(from, "assets", part!)).text()).matchAll(/from\s*["'`]\.\/([\w.-]+)/g)].map(([, name]) => name!).find((name) => name.startsWith("settings-sync-"));
    const file = which === "the part itself" ? part! : needs!;
    pc.gone("question:q1");
    // before the worker keeps it
    pc.lacks = new RegExp(RegExp.escape(file));
    await open("/next/pane/pay");
    await see(box(page));
    await page.evaluate(() => { (window as { same?: true }).same = true; history.pushState(null, "", "/next/settings"); dispatchEvent(new PopStateEvent("popstate")); });
    const again = page.getByRole("button", { name: "Try again" });
    await see(again);
    pc.lacks = null;
    await again.tap();
    await see(page.getByRole("heading", { name: "Settings", level: 1 }));
    equal(await page.evaluate(() => (window as { same?: true }).same), true);
  } }])),

  "what moves the cards and did not come once is asked for again by the next one, and nothing goes wrong unheard": { size: { width: 1280, height: 800 }, async walk({ page, pc, open }) {
    const asked = (): number => pc.parts.filter((path) => path.includes("/moving-")).length;
    pc.gone("question:q1");
    pc.lacks = /\/moving-/;
    await open("/next/pane/pay");
    await until(() => asked() > 0);
    await Bun.sleep(300);
    const before = asked();
    pc.lacks = null;
    const came = page.waitForResponse((response) => response.url().includes("/moving-") && response.ok());
    await page.locator('.pane nav a[href$="/pane/retry"]').click();
    await page.getByRole("link", { name: "Files" }).first().click();
    await came;
    ok(asked() > before);
  } },

  "a part that did not come is asked for again, but not once an update took it away": { async walk({ page, pc, open }) {
    const asked = (): number => pc.parts.filter((path) => path.includes("/usage-")).length;
    const passes = async (): Promise<void> => { await page.clock.fastForward(10_500); await Bun.sleep(300); };
    const isAskedAgain = async (): Promise<void> => { const before = asked(); await until(async () => { await passes(); return asked() > before; }); };
    pc.before = true;
    pc.lacks = /\/usage-/;
    await page.clock.install();
    await open("/next/");
    await until(async () => { await page.clock.runFor(500); return asked() > 0; });
    await isAskedAgain();
    // also where the PC does not say whether it was updated
    pc.halfPage = true;
    await isAskedAgain();
    await isAskedAgain();
    pc.halfPage = false;
    pc.before = false;
    // one more may have been on its way already
    const most = asked() + 1;
    for (let i = 0; i < 4; i++) await passes();
    ok(asked() <= most, `${asked()} of ${most}`);
  } },

  "the worker keeps the page only once its fonts have come": { async walk({ page, open }) {
    await page.addInitScript(() => {
      const kept: unknown[] = [];
      Object.assign(globalThis, { kept });
      const one = { scope: "", active: { postMessage: (message: unknown) => { kept.push(message); } }, update: () => Promise.resolve() };
      for (const name of ["getRegistration", "register"]) Object.defineProperty(navigator.serviceWorker, name, { value: () => Promise.resolve(one) });
    });
    let release!: () => void, fontsAsked = 0;
    const hold = new Promise<void>((resolve) => { release = resolve; });
    await page.route(/\/next\/assets\/.*\.woff2$/, async (route) => {
      fontsAsked += 1;
      await hold;
      await route.continue();
    });
    await open("/next/pane/pay");
    await see(page.getByText("결제 중복 막기"));
    await until(() => fontsAsked > 0);
    await page.waitForTimeout(300);
    deepEqual(await page.evaluate("kept"), []);
    release();
    await until(async () => (await page.evaluate<unknown[]>("kept")).length === 1);
    deepEqual(await page.evaluate("kept"), [{ keep: "/next/" }]);
  } },

  "the worker still keeps the page when the fonts sheet hangs": { async walk({ page, open }) {
    await page.addInitScript(() => {
      const kept: unknown[] = [];
      Object.assign(globalThis, { kept });
      const one = { scope: "", active: { postMessage: (message: unknown) => { kept.push(message); } }, update: () => Promise.resolve() };
      for (const name of ["getRegistration", "register"]) Object.defineProperty(navigator.serviceWorker, name, { value: () => Promise.resolve(one) });
    });
    await page.clock.install();
    // a hanging font sheet does not stop the worker from keeping the page after 10 s
    let sheetAsked = 0;
    await page.route(/\/next\/assets\/font-.*\.css$/, async () => { sheetAsked += 1; await new Promise(() => {}); });
    await open("/next/pane/pay");
    await see(page.getByText("결제 중복 막기"));
    await until(() => sheetAsked > 0);
    deepEqual(await page.evaluate("kept"), []);
    await page.clock.fastForward(10_500);
    await until(async () => (await page.evaluate<unknown[]>("kept")).length === 1);
    deepEqual(await page.evaluate("kept"), [{ keep: "/next/" }]);
  } },

  "where the browser refuses the service worker, the page asks only once": { async walk({ page, pc, open }) {
    await page.addInitScript(() => {
      const registered: number[] = [];
      Object.assign(globalThis, { registered });
      Object.defineProperty(navigator.serviceWorker, "register", { value: () => { registered.push(Date.now()); return Promise.reject(new DOMException("ServiceWorker refused", "SecurityError")); } });
    });
    await page.clock.install();
    await open("/next/pane/pay");
    await see(page.getByText("결제 중복 막기"));
    for (let i = 0; i < 7; i++) { await page.clock.fastForward(5_000); await Bun.sleep(50); }
    equal(await page.evaluate<number>("registered.length"), 1);
    equal(pc.parts.filter((part) => part === "page").length, 1);
  } },

  "terminals that stopped all at once are told of for a day, and that they would with the last login, each until it is put away": { async walk({ page, pc, pcs, open }) {
    const tell = (where: typeof pc, more: Partial<Pc>): void => where.put({ ...where.entities.get("pc") as Pc, ...more });
    await page.addInitScript(() => { localStorage.setItem("ovis:next-told", "1"); });
    tell(pc, { logout: { user: "me" }, lost: Date.now() - 25 * 3_600_000 });
    tell(pcs.get("mini")!, { lost: Date.now() - 60_000, logout: { user: "a b" } });
    await open("/next/");
    const line = page.getByRole("status").filter({ has: page.getByRole("button", { name: "Dismiss" }) }), dismiss = line.getByRole("button", { name: "Dismiss" });
    // a press right after it came counts for nothing
    const putAway = async (text: RegExp): Promise<void> => { while (await line.getByText(text).count() > 0) { await dismiss.tap(); await Bun.sleep(100); } };
    for (const text of [/^맥미니: Terminals stopped all at once at .+, likely out of memory\.$/, /^쓰래드리퍼: Agents and terminals stop when .+: sudo loginctl enable-linger -- me$/, /^맥미니: Agents and terminals stop when .+ -- 'a b'$/]) {
      await see(line.getByText(text));
      equal(await line.count(), 1);
      await putAway(text);
    }
    equal(await line.count(), 0);
    // another time is another matter, and what was put away stays so over a reload
    tell(pc, { lost: Date.now() });
    const again = /^쓰래드리퍼: Terminals stopped all at once at/;
    await see(line.getByText(again));
    await page.reload();
    await see(line.getByText(again));
    await putAway(again);
    equal(await line.count(), 0);
    // it was mended, and is so again
    tell(pc, { logout: undefined });
    await until(async () => !String(await page.evaluate(() => localStorage.getItem("ovis:next-put-away"))).includes("logout:\""));
    tell(pc, { logout: { user: "me" } });
    await see(line.getByText(/^쓰래드리퍼: Agents and terminals stop when/));
    await putAway(/^쓰래드리퍼: Agents and terminals/);
    // a PC that is not in the list is not told of
    await page.evaluate(() => { localStorage.setItem("ovis:hidden-pcs", '["mini"]'); });
    tell(pcs.get("mini")!, { lost: Date.now() });
    await page.reload();
    tell(pc, { lost: Date.now() + 1 });
    await see(line.getByText(again));
    await putAway(again);
    equal(await line.count(), 0);
    // that it was mended there counts all the same
    const kept = async (): Promise<boolean> => String(await page.evaluate(() => localStorage.getItem("ovis:next-put-away"))).includes("logout:/pc/mini\"");
    equal(await kept(), true);
    tell(pcs.get("mini")!, { logout: undefined });
    await until(async () => !await kept());
  } },

  "a device whose last alert was refused says so, and gets another address where they are turned on again": { async walk({ page, pc, open }) {
    pc.refusedAlert = "https://push.example/1";
    await page.addInitScript(() => {
      let made = 0;
      const subscribe = () => { const endpoint = `https://push.example/${made += 1}`; return subscription = { endpoint, options: { applicationServerKey: null }, toJSON: () => ({ endpoint, keys: { p256dh: "", auth: "" } }), unsubscribe: () => { subscription = null; return Promise.resolve(true); } }; };
      let subscription: object | null = null;
      subscribe();
      const one = { scope: "", active: {}, update: () => Promise.resolve(), pushManager: { getSubscription: () => Promise.resolve(subscription), subscribe: () => Promise.resolve(subscribe()) } };
      Object.assign(globalThis, { Notification: class { static permission = "granted"; static requestPermission = () => Promise.resolve("granted"); }, PushManager: class {} });
      for (const name of ["getRegistration", "register"]) Object.defineProperty(navigator.serviceWorker, name, { value: () => Promise.resolve(one) });
    });
    const told: string[] = [];
    page.on("request", (request) => { if (request.method() !== "GET" && request.url().includes("/v1/alerts")) told.push(`${request.method()} ${request.method() === "PUT" ? (request.postDataJSON() as { endpoint: string }).endpoint : new URL(request.url()).searchParams.get("endpoint")}`); });
    // the bell does not say that they come, wherever the page was opened
    await open("/next/pane/count");
    await page.getByRole("button", { name: "More", exact: true }).tap();
    await see(page.getByRole("button", { name: "Alerts on this device On in the app" }));
    told.length = 0;
    await openList(page, open);
    const line = page.getByRole("status").getByText("The push service refused the last alert to this device.");
    await see(line);
    deepEqual(told, ["PUT https://push.example/1"]);
    // put away it stays so where the PC cannot say how it is, until it was over
    while (await line.count() > 0) { await page.getByRole("status").getByRole("button", { name: "Dismiss" }).tap({ timeout: 1_000 }).catch(() => {}); await Bun.sleep(200); }
    const look = async (): Promise<void> => { const answer = page.waitForResponse(/\/v1\/alerts\?/); await page.evaluate(() => { document.dispatchEvent(new Event("visibilitychange")); }); await answer; await Bun.sleep(200); };
    pc.alertsFail = true;
    await look();
    pc.alertsFail = false;
    await look();
    equal(await line.count(), 0);
    pc.refusedAlert = "https://push.example/0";
    await look();
    pc.refusedAlert = "https://push.example/1";
    await look();
    await see(line);
    // a tap in the moment it comes is meant for what stood there
    while (await line.count() > 0) { await line.getByRole("button", { name: /^Turn/ }).tap({ timeout: 1_000 }).catch(() => {}); await Bun.sleep(200); }
    deepEqual(told.slice(1), ["DELETE https://push.example/1", "PUT https://push.example/2"]);
    equal(await page.getByRole("button", { name: "Turn alerts on again" }).count(), 0);
  } },

  "a press on a button counts though its menu comes in the middle of it": { size: { width: 1280, height: 800 }, async walk({ page, open }) {
    let bring = (): void => {}, hold = (): void => {};
    const asked = new Promise<void>((done) => { bring = done; }), held = new Promise<void>((done) => { hold = done; });
    // what the service worker fetches cannot be held back in WebKit, and it may be there before the menu is asked for
    await page.addInitScript("delete Navigator.prototype.serviceWorker");
    await page.context().route(({ pathname }) => /\/assets\/menu-(?!words)/.test(pathname), async (route) => { hold(); await asked; await route.continue(); });
    // the page is not all there before its menu is
    const opened = open("/next/pane/export");
    await held;
    const pcs = page.getByRole("button", { name: "PCs: 쓰래드리퍼" });
    // one that ended elsewhere just before counts for nothing
    await pcs.hover();
    await page.mouse.down();
    await page.mouse.move(700, 300);
    await page.mouse.up();
    await pcs.hover();
    await page.mouse.down();
    bring();
    await opened;
    await until(() => page.evaluate<boolean>(`performance.getEntriesByType("resource").some(({ name, responseEnd }) => /\\/assets\\/menu-(?!words)/.test(name) && responseEnd > 0)`));
    await Bun.sleep(600);
    await page.mouse.up();
    await see(page.getByRole("menuitem", { name: "맥미니" }));
    // and one that comes later opens and closes it as ever
    await page.keyboard.press("Escape");
    await gone(page.getByRole("menuitem", { name: "맥미니" }));
    await pcs.click();
    await see(page.getByRole("menuitem", { name: "맥미니" }));
  } },

  "a link that somebody presses the moment it is there leads on, and the page does not load anew": { size: { width: 1280, height: 800 }, async walk({ page, open }) {
    await open("/next/");
    await written(page);
    await page.addInitScript(() => {
      sessionStorage["loads"] = Number(sessionStorage["loads"] ?? 0) + 1;
      new MutationObserver((_, watch) => {
        const link = document.querySelector<HTMLElement>("a[href='/next/pane/count']");
        if (link) { watch.disconnect(); link.click(); }
      }).observe(document, { childList: true, subtree: true });
    });
    await page.reload();
    await see(page.getByRole("heading", { name: "재고 세기" }));
    equal(await page.evaluate("sessionStorage.loads"), "1");
  } },

  "a press in the head of a box counts though its file comes in the middle of it": { size: { width: 1280, height: 800 }, async walk({ page, pc, open }) {
    let read = Promise.withResolvers<void>();
    const fetch = pc.fetch.bind(pc);
    pc.fetch = async (request, path, query, behind) => { const file = await fetch(request, path, query, behind); if (path === "/v1/files") await read.promise; return file; };
    const settled = async (): Promise<void> => {
      const card = page.locator("[data-box]");
      await see(card);
      await until(() => card.evaluate((one) => one.getAnimations().length === 0));
    };
    await open("/next/pane/pay/file/README.md");
    await settled();
    await page.getByRole("button", { name: "Keep it here" }).hover();
    await page.mouse.down();
    const here = page.waitForResponse(/\/v1\/files\?/);
    read.resolve();
    await (await here).finished();
    await Bun.sleep(300);
    await page.mouse.up();
    await see(page.getByRole("button", { name: "Do not keep it here" }));
    await see(page.getByRole("heading", { name: "checkout-api" }));
    // where nothing tells of its end, as over a page within this one, the file comes all the same
    read = Promise.withResolvers();
    await page.reload();
    await settled();
    await page.getByText("Opening…").hover();
    await page.mouse.down();
    read.resolve();
    await see(page.getByRole("heading", { name: "checkout-api" }));
  } },

  "a file for which its PC gave no answer once is there a moment later": { size: { width: 1280, height: 800 }, async walk({ page, pc, open }) {
    pc.unanswered = () => true;
    await open("/next/pane/pay/file/README.md");
    // the PC is there all along
    await see(page.getByText("원인은 재시도였습니다."));
    await see(page.getByText("No connection."));
    await Bun.sleep(500);
    pc.unanswered = null;
    await see(page.getByRole("heading", { name: "checkout-api" }));
  } },

  "where no alert can come the bell says why, and what helps": { size: { width: 1280, height: 800 }, device: { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15", platform: "iPhone", touch: 5 }, async walk({ page, open }) {
    await page.addInitScript(() => {
      delete (globalThis as { PushManager?: unknown }).PushManager;
      if (sessionStorage.getItem("http")) Object.defineProperty(globalThis, "isSecureContext", { value: false });
      if (sessionStorage.getItem("app")) Object.assign(globalThis, { Capacitor: {} });
    });
    const bell = page.locator(".pane header").getByRole("button", { name: "Alerts on this device" }), said = page.locator(".pane header").getByRole("status");
    await open("/next/pane/count");
    await bell.tap();
    await see(said.getByText("only to the app on the Home Screen: Share > Add to Home Screen"));
    equal(await bell.getAttribute("aria-pressed"), "mixed");
    // the open page has its own, which are turned off by one press more, and on again
    await see(said.getByText("Press again to turn off those in the app too."));
    await bell.tap();
    await see(said.getByText("Alerts are off."));
    equal(await bell.getAttribute("aria-pressed"), "false");
    await bell.tap();
    await see(said.getByText("Press again to turn off those in the app too."));
    equal(await bell.getAttribute("aria-pressed"), "mixed");
    await page.evaluate("sessionStorage.setItem('http', '1')");
    await page.reload();
    await bell.tap();
    await see(said.getByText("Alerts need an address with https"));
    // an app that shows this page has alerts of its own
    await page.evaluate("sessionStorage.setItem('app', '1')");
    await page.reload();
    await see(page.getByRole("heading", { name: "재고 세기" }));
    equal(await bell.count(), 0);
  } },

  "where another page looks after the alerts, what is wrong with them is not told of this one": { async walk({ page, open }) {
    // as in the apps and on app.ovis.sh
    await page.addInitScript(`globalThis.ovisWay = (near) => ({ ...near, served: false, troubled: () => Promise.resolve("unmade") });`);
    await open("/next/");
    await see(page.getByText("This device gets no alerts: its push subscription could not be made."));
    await page.getByRole("link", { name: /^landing/ }).tap();
    await see(page.getByRole("button", { name: "More", exact: true }));
    equal(await page.getByRole("button", { name: "Alerts on this device" }).count(), 0);
  } },

  "a page that is open shows its alerts by itself where no push brings them, and takes them back": { size: { width: 1280, height: 800 }, async walk({ page, pc, pcs, open }) {
    const mini = pcs.get("mini")!, context = page.context();
    await context.addInitScript(() => {
      let up: { title: string; body: string; tag: string; data: object; close(): void }[] = [{ title: "of a page that is gone", body: "", tag: "alone |gone", data: {}, close: () => { up = up.slice(1); } }];
      Object.assign(globalThis, { Notification: class { static permission = "granted"; static requestPermission = () => Promise.resolve("granted"); }, PushManager: class {} });
      const one = { scope: "", active: { postMessage() {} }, update: () => Promise.resolve(),
        // as in Brave until somebody allows it there, which says so after the list has asked how it is with the alerts
        pushManager: { getSubscription: () => Promise.resolve(null), subscribe: () => new Promise((_, no) => { setTimeout(() => no(new DOMException("Registration failed", "AbortError")), 1_000); }) },
        getNotifications: ({ tag }: { tag?: string } = {}) => Promise.resolve(up.filter((shown) => tag === undefined || shown.tag === tag)),
        showNotification: (title: string, given: { body: string; tag: string; data: object }) => { const shown = { title, ...given, close: () => { up = up.filter((other) => other !== shown); } }; up = [...up.filter(({ tag }) => tag !== given.tag), shown]; return Promise.resolve(); },
      };
      for (const name of ["getRegistration", "register"]) Object.defineProperty(navigator.serviceWorker, name, { value: () => Promise.resolve(one) });
    });
    await page.clock.install();
    // what the list asked at first, before that was known, is answered last
    const { promise: isKnown, resolve: answer } = Promise.withResolvers<void>();
    let asked = 0;
    await page.route(/\/v1\/notices/, async (route) => { if (asked++ === 0) await isKnown; await route.continue(); });
    await elsewhere(page, open);
    const shown = (): Promise<unknown[]> => page.evaluate("navigator.serviceWorker.getRegistration('/').then((one) => one.getNotifications()).then((all) => all.map(({ title, body, data }) => [title, body, data.pc ?? '', data.pane]))");
    const hide = (hidden: boolean): Promise<void> => page.evaluate(`Object.defineProperty(document, "hidden", { configurable: true, value: ${hidden} }); document.dispatchEvent(new Event("visibilitychange"));`);
    // the time that whoever sits there has to answer it
    const wait = async (): Promise<void> => { await Bun.sleep(300); await page.clock.fastForward(10_500); await Bun.sleep(300); };
    await until(async () => await page.evaluate("localStorage.getItem('ovis:next-alerts')") === "push");
    await until(async () => (await shown()).length === 0);
    // and it says so, and the bell is not lit
    const bell = page.locator(".pane header").getByRole("button", { name: "Alerts on this device" }), said = page.locator(".pane header").getByRole("status");
    const line = page.locator(".list").getByText("Alerts come only while this page is open");
    await see(line);
    const late = page.waitForResponse(/\/v1\/notices/);
    answer();
    await (await late).finished();
    await Bun.sleep(200);
    equal(await line.isVisible(), true);
    equal(await bell.getAttribute("aria-pressed"), "mixed");
    // while somebody sees the page its own note tells them
    asks(pc, "refund");
    await see(note(page));
    await wait();
    deepEqual(await shown(), []);
    pc.gone("question:refund?");
    await gone(note(page));
    // or sees another window of Ovis
    const other = await context.newPage();
    await other.goto(new URL("/next/", page.url()).href);
    await see(other.getByText("landing"));
    await until(async () => await other.evaluate("navigator.locks.query().then(({ held }) => held.filter(({ name }) => name === 'ovis-next-seen').length)") === 2);
    await hide(true);
    asks(mini, "flag");
    await wait();
    deepEqual(await shown(), []);
    await other.close();
    // one that is answered at once calls nobody
    asks(mini, "flag", { id: "at once" });
    await Bun.sleep(300);
    mini.gone("question:at once");
    await wait();
    deepEqual(await shown(), []);
    asks(mini, "flag", { id: "later" });
    await Bun.sleep(300);
    deepEqual(await shown(), []);
    await wait();
    deepEqual(await shown(), [["맥미니 · --retry 옵션", "Do you want to proceed?\ngit push origin feat/idempotency", "mini", "flag"]]);
    // its PC is away for a while, and it still waits there
    mini.off = true;
    mini.cut();
    await wait();
    equal((await shown()).length, 1);
    mini.off = false;
    await wait();
    equal((await shown()).length, 1);
    mini.gone("question:later");
    await until(async () => (await shown()).length === 0);
    // a press turns them off, and the next one tries again and says what is in the way
    await hide(false);
    await bell.click();
    await see(said.getByText("Alerts are off."));
    equal(await bell.getAttribute("aria-pressed"), "false");
    await bell.click();
    await see(said.getByText("Check that push messaging is allowed"));
    equal(await bell.getAttribute("aria-pressed"), "mixed");
    // where only the PC does not answer, that is not the browser's fault
    await bell.click();
    pc.alertsFail = true;
    await bell.click();
    await see(said.getByText("The alerts could not be turned on."));
    equal(await bell.getAttribute("aria-pressed"), "mixed");
  } },

  "what somebody turned off is not told": { async walk({ page, pc, open }) {
    await page.addInitScript(`localStorage.setItem("ovis:settings", JSON.stringify({ alertInput: false, alertDone: "off" }))`);
    await elsewhere(page, open);
    asks(pc, "refund");
    pc.change("retry", { status: "done", since: Date.now() });
    await see(page.getByRole("button", { name: "More" }).getByText("2"));
    equal(await note(page).count(), 0);
  } },

  "keys go to who waits one after the other, to the search, and between chat and terminal": { size: { width: 1280, height: 800 }, async walk({ page, pc, open }) {
    pc.change("refund", { status: "blocked" });
    await open("/next/pane/count");
    await see(page.locator(".pane nav a"));
    const at = async (path: string): Promise<void> => { await page.waitForURL(`**${path}`); };
    // in the order of the list, and round again
    for (const pane of ["refund", "pay", "refund"]) { await page.keyboard.press("ControlOrMeta+Shift+Digit1"); await at(`/pane/${pane}`); await see(page.locator(`.pane nav a[href$="/pane/${pane}"][aria-current]`).first()); }
    await page.keyboard.press("ControlOrMeta+Shift+KeyJ");
    await at("/pane/refund/terminal");
    await page.keyboard.press("ControlOrMeta+Shift+KeyJ");
    await at("/pane/refund");
    // as a Korean keyboard says it, with the list folded
    await page.getByRole("button", { name: "Hide workspace list" }).click();
    await page.evaluate(`dispatchEvent(new KeyboardEvent("keydown", { key: "ㅏ", code: "KeyK", shiftKey: true, [/Mac/.test(navigator.platform) ? "metaKey" : "ctrlKey"]: true, cancelable: true }))`);
    await see(search(page));
    await page.keyboard.type("재고");
    await page.keyboard.press("Enter");
    await at("/pane/count");
    await page.getByRole("button", { name: "More" }).click();
    await see(page.getByRole("menuitem", { name: "Open the next one that waits" }).getByText(/^(Ctrl\+Shift\+|⇧⌘)1$/));
    await page.keyboard.press("Escape");
    await page.getByRole("searchbox", { name: "Search", exact: true }).click();
    await see(search(page));
  } },

  "More leaves out controls already in sight on a PC, brings Search back while the list is folded, puts changed files first, and buttons carry their shortcuts": { size: { width: 1280, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open("/next/pane/pay");
    const head = page.locator(".pane > header"), more = head.getByRole("button", { name: "More", exact: true });
    await see(more);
    // Changed files is out of the head, and stands first in More with its count; list open leaves out switch and Search, while New tab with agent stays
    equal(await head.getByRole("link", { name: /^Changed files/ }).count(), 0);
    await more.click();
    const changed = page.getByRole("menuitem", { name: "Changed files 3", exact: true });
    await see(changed);
    equal((await page.getByRole("menuitem").first().textContent())?.trim(), "Changed files 3");
    await see(page.getByRole("menuitem", { name: /^Search conversation/ }));
    await see(page.getByRole("menuitem", { name: /^To my message above/ }));
    await see(page.getByRole("menuitem", { name: "New tab with agent…", exact: true }));
    for (const goneItem of [/^Switch to /, /^Search (?!conversation)/, /^New tab here$/]) equal(await page.getByRole("menuitem", { name: goneItem }).count(), 0);
    // pressing it opens the changes box beside the pane, which closes with its own Close button
    await changed.click();
    const box = page.locator("[data-box]");
    await see(box.getByRole("heading", { name: "Changed files 3" }));
    await box.getByRole("button", { name: "Close", exact: true }).click();
    await gone(box);
    // hints carry the shortcuts while accessible names stay plain
    const toTerminal = head.locator("nav").getByRole("link", { name: "Terminal", exact: true });
    equal(await toTerminal.getAttribute("aria-label"), "Terminal");
    equal(await toTerminal.getAttribute("title"), "Switch to the terminal Ctrl+Shift+J");
    const searchBox = page.getByRole("searchbox", { name: "Search", exact: true });
    equal(await searchBox.getAttribute("aria-label"), "Search");
    equal(await searchBox.getAttribute("title"), "Search Ctrl+Shift+K");
    const plus = head.getByRole("button", { name: "New tab", exact: true });
    equal(await plus.getAttribute("aria-label"), "New tab");
    equal(await plus.getAttribute("title"), "New tab");
    await toTerminal.click();
    await page.waitForURL("**/pane/pay/terminal");
    const toChat = head.locator("nav").getByRole("link", { name: "Chat", exact: true });
    equal(await toChat.getAttribute("aria-label"), "Chat");
    equal(await toChat.getAttribute("title"), "Switch to the chat Ctrl+Shift+J");
    // compact header (< 38rem) replaces the segmented switch with one icon link carrying the same shortcut hint, and still has no Changed files button
    await page.setViewportSize({ width: 820, height: 800 });
    const compact = head.getByRole("link", { name: "Switch to the chat", exact: true });
    await see(compact);
    equal(await compact.getAttribute("title"), "Switch to the chat Ctrl+Shift+J");
    equal(await head.getByRole("link", { name: /^Changed files/ }).count(), 0);
    await page.setViewportSize({ width: 1280, height: 800 });
    // list folded: Search comes back to More and unfolds the list on click; switch and New tab here stay out
    await page.getByRole("button", { name: "Hide workspace list" }).click();
    await more.click();
    const searchRow = page.getByRole("menuitem", { name: /^Search (?!conversation)/ });
    await see(searchRow);
    await see(searchRow.getByText("Ctrl+Shift+K"));
    for (const goneItem of [/^Switch to /, /^New tab here$/]) equal(await page.getByRole("menuitem", { name: goneItem }).count(), 0);
    await searchRow.click();
    await see(search(page));
    // a custom shortcut for New tab stands in the + button's hint while its accessible name stays plain, and does not appear beside New tab with agent
    await page.evaluate(() => localStorage.setItem("ovis:settings", JSON.stringify({ shortcutOverrides: { "new-tab": "y" } })));
    await page.reload();
    await see(plus);
    equal(await plus.getAttribute("aria-label"), "New tab");
    equal(await plus.getAttribute("title"), "New tab Ctrl+Shift+Y");
    await more.click();
    const agentTab = page.getByRole("menuitem", { name: "New tab with agent…", exact: true });
    await see(agentTab);
    equal((await agentTab.textContent())?.trim(), "New tab with agent…");
    await agentTab.click();
    await see(page.getByRole("heading", { name: "New tab · checkout-api" }));
    await page.goBack();
    await see(more);
    // nothing uncommitted: Changed files stays without a count, and leads to where the whole branch is compared
    const had = pc.changes!;
    pc.changes = { ...had, files: [] };
    await page.reload();
    await more.click();
    await page.getByRole("menuitem", { name: "Changed files", exact: true }).click();
    await see(box.getByRole("heading", { name: "Changed files", exact: true }));
    await see(box.getByRole("button", { name: "Branch", exact: true }));
    await box.getByRole("button", { name: "Close", exact: true }).click();
    await gone(box);
    // watch-only has neither + nor New tab with agent nor Changed files
    pc.changes = had;
    pc.watch = true;
    pc.cut();
    await gone(plus);
    await more.click();
    await see(page.getByRole("menuitem", { name: "Copy link" }));
    for (const goneItem of [/^New tab with agent…$/, /^New tab here$/, /^Changed files/]) equal(await page.getByRole("menuitem", { name: goneItem }).count(), 0);
  } },

  "on a phone More shows New tab with agent and changed files first with its count, and keeps rows without a button": { async walk({ page, pc, open }) {
    pc.gone("question:q1", "tab:export-tab", "tab:retry-tab");
    pc.put({ kind: "workspace", id: "checkout", name: "checkout-api", panes: ["pay"], tabs: ["pay-tab"] });
    await open("/next/pane/pay");
    await see(page.getByRole("button", { name: "New tab", exact: true }));
    equal(await page.locator(".pane > header").getByRole("link", { name: /^Changed files/ }).count(), 0);
    await page.getByRole("button", { name: "More", exact: true }).tap();
    const sheet = page.getByRole("dialog", { name: "More" });
    await see(sheet);
    await see(sheet.getByText("Changed files 3", { exact: true }));
    // one Changed files row, first in the sheet, with its count
    equal((await sheet.getByRole("button").first().textContent())?.trim(), "Changed files 3");
    equal(await sheet.getByText(/^Changed files/).count(), 1);
    for (const kept of ["Search conversation", "To my message above", "Files", "Web page", "New tab with agent…", "Copy link", "Close workspace"]) await see(sheet.getByText(kept, { exact: true }));
    equal(await sheet.getByText("New tab here", { exact: true }).count(), 0);
    // tapping Changed files opens the changes screen, whose Back button returns to the pane
    await tap(sheet.getByRole("button", { name: "Changed files 3", exact: true }));
    await see(page.getByRole("heading", { name: "Changed files 3" }));
    await tap(page.getByRole("link", { name: "Back", exact: true }));
    await see(page.getByRole("button", { name: "More", exact: true }));
    // tapping New tab with agent opens the new-tab screen for this workspace
    await tap(page.getByRole("button", { name: "More", exact: true }));
    await see(sheet);
    await tap(sheet.getByRole("button", { name: "New tab with agent…", exact: true }));
    await see(page.getByRole("heading", { name: "New tab · checkout-api" }));
    await page.goBack();
    await see(page.getByRole("button", { name: "More", exact: true }));
    // nothing uncommitted: Changed files stays on a phone too, without a count
    const had = pc.changes!;
    pc.changes = { ...had, files: [] };
    await page.reload();
    await tap(page.getByRole("button", { name: "More", exact: true }));
    await see(sheet);
    await see(sheet.getByText("Files", { exact: true }));
    await see(sheet.getByText("Changed files", { exact: true }));
    await tap(sheet.getByRole("button", { name: "Cancel", exact: true }));
    await gone(sheet);
    // watch-only hides New tab with agent on a phone as well
    pc.changes = had;
    pc.watch = true;
    pc.cut();
    await tap(page.getByRole("button", { name: "More", exact: true }));
    await see(sheet);
    await see(sheet.getByText("Copy link", { exact: true }));
    for (const goneItem of ["New tab with agent…", "Changed files 3"]) equal(await sheet.getByText(goneItem, { exact: true }).count(), 0);
  } },

  "the keys of today's Ovis lead to the next tab and pane, turn a page, fold the list, and go to the message box, to new work and to the settings": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1", "tab:export-tab");
    pc.put({ kind: "workspace", id: "checkout", name: "checkout-api", panes: ["pay", "export", "retry"], tabs: ["pay-tab", "retry-tab"] },
      { kind: "tab", id: "pay-tab", name: "Payments", shape: { split: "right", share: 0.5, first: { pane: "pay" }, second: { pane: "export" } }, alone: null }, { kind: "tab", id: "retry-tab", name: "Again", shape: { pane: "retry" }, alone: null });
    pc.chats.set("pay", talk(...Array.from({ length: 60 }, (_, i) => ({ type: "text" as const, text: `Before ${i}.` }))));
    const at = (pane: string): Promise<void> => page.waitForURL((url) => url.pathname.replace(/\/terminal$/, "") === `/next/pane/${pane}`), press = (key: string): Promise<void> => page.keyboard.press(`Control+Shift+${key}`);
    await open("/next/pane/pay");
    const part = page.getByRole("region", { name: "결제 중복 막기", exact: true }), mine = part.getByRole("combobox"), log = part.getByRole("log"), from = (): Promise<number> => leftBelow(log);
    await see(log.getByText("Before 59."));
    await until(async () => { await press("KeyE"); return await mine.evaluate((box) => box === box.ownerDocument.activeElement); });
    await page.keyboard.type("two words");
    // there it marks what was written, and once nothing is left to mark it leads on
    await press("ArrowUp");
    ok(new URL(page.url()).pathname === "/next/pane/pay");
    equal(await mine.evaluate((box) => { const { selectionStart, selectionEnd } = box as unknown as { selectionStart: number; selectionEnd: number }; return selectionEnd - selectionStart; }), 9);
    await press("PageUp");
    await until(async () => await from() > 300);
    const once = await from();
    await press("PageUp");
    await until(async () => await from() > once);
    await until(async () => { await press("PageDown"); return await from() === 0; });
    await mine.fill("");
    await press("BracketRight");
    await at("retry");
    await press("BracketRight");
    await at("pay");
    await press("ArrowDown");
    await at("export");
    await press("ArrowUp");
    await at("pay");
    await press("BracketLeft");
    await at("retry");
    await press("KeyB");
    await see(page.getByRole("button", { name: "Show workspace list" }));
    await press("KeyB");
    await see(page.getByRole("button", { name: "Hide workspace list" }));
    await press("KeyO");
    await page.waitForURL("**/next/new");
    // what those keys do is not for now
    await press("Comma");
    await see(page.getByRole("combobox", { name: "Agent", exact: true }));
    await page.keyboard.press("Escape");
    await gone(page.getByRole("dialog"));
    await at("retry");
    await press("Comma");
    await page.waitForURL("**/next/settings");
  } },

  "a browser on a Mac keeps the usual keys of tabs for its own, and there Control does it": { size: { width: 1200, height: 800 }, device: { platform: "MacIntel", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open("/next/pane/pay");
    await see(page.getByRole("button", { name: "More", exact: true }).last());
    const path = (): string => new URL(page.url()).pathname;
    // what the key does comes a moment after the pane
    await until(async () => { if (path() === "/next/pane/pay") await page.keyboard.press("Control+Shift+BracketRight"); return path() !== "/next/pane/pay"; });
    const next = path();
    await page.keyboard.press("Control+Shift+BracketLeft");
    await until(async () => path() === "/next/pane/pay");
    // where it does reach the page, as in an app of its own, it goes on doing it
    await page.keyboard.press("Meta+Shift+BracketRight");
    await until(async () => path() === next);
  } },

  "a key somebody gave to splitting, closing, agents or workspaces does that, and none while a menu is open": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await page.addInitScript(`localStorage.setItem("ovis:settings", JSON.stringify({ shortcutOverrides: { "split-right": "ctrl+alt+d", "zoom-pane": "u", "new-tab": "y", "close-tab": "ctrl+alt+w", "next-workspace": "ctrl+alt+j", "next-agent": "ctrl+alt+l", "next-tab": null } }))`);
    pc.onChange = () => null;
    await open("/next/pane/pay");
    await see(page.getByRole("button", { name: "More", exact: true }).last());
    const done = (): unknown[] => pc.layouts.map((change) => change.do);
    // what the key does comes a moment after the pane
    await until(async () => { if (pc.layouts.length === 0) await page.keyboard.press("Control+Alt+KeyD"); await Bun.sleep(300); return pc.layouts.length > 0; });
    deepEqual(pc.layouts[0], { do: "split", pane: "pay", to: "right" });
    pc.layouts.length = 0;
    await page.getByRole("button", { name: "More", exact: true }).last().click();
    await see(page.getByRole("menuitem", { name: "Copy link" }));
    await page.keyboard.press("Control+Shift+KeyY");
    await page.keyboard.press("Escape");
    await gone(page.getByRole("menuitem", { name: "Copy link" }));
    await page.keyboard.press("Control+Shift+BracketRight");
    deepEqual(done(), []);
    await page.keyboard.press("Control+Shift+KeyY");
    await until(() => pc.layouts.length === 1);
    deepEqual(done(), ["new_tab"]);
    const pane = (): string => new URL(page.url()).pathname, seen = new Set([pane()]), agents = await page.locator(".agents a[href*='/pane/']").count();
    ok(agents > 2);
    for (let i = 1; i < agents; i++) { const before = pane(); await page.keyboard.press("Control+Alt+KeyL"); await until(() => pane() !== before); seen.add(pane()); }
    equal(seen.size, agents);
    const from = pane();
    await page.keyboard.press("Control+Alt+KeyJ");
    await until(() => pane() !== from);
  } },

  "a key somebody chose is not typed into the program while it has nothing to do, and a page key of the app is none for a shell": { size: { width: 1200, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1", "tab:export-tab");
    pc.change("pay", { status: "working" });
    pc.put({ kind: "workspace", id: "checkout", name: "checkout-api", panes: ["pay"], tabs: ["pay-tab"] }, { kind: "tab", id: "pay-tab", name: "Payments", shape: { pane: "pay" }, alone: null, fixed: true });
    pc.onChange = () => null;
    await page.addInitScript(`localStorage.setItem("ovis:settings", JSON.stringify({ shortcutOverrides: { "split-right": "ctrl+d", "zoom-pane": "ctrl+g", "reopen-panel": "ctrl+t" } }))`);
    const terminal = pc.terminal("pay"), desk = [...pc.entities.values()].find((one): one is Pc => one.kind === "pc" && one.workspaces.includes("checkout"))!;
    pc.put({ ...desk, runtime: "herdr-core" });
    terminal.print("$ ");
    await open("/next/pane/pay/terminal");
    await until(async () => { if (!terminal.typed.includes("a")) await page.locator(".terminal .pane-canvas").first().click(); await page.keyboard.type("a"); await Bun.sleep(100); return terminal.typed.includes("a"); });
    for (const key of ["Control+KeyD", "Control+KeyG", "Control+KeyT", "Control+KeyB"]) await page.keyboard.press(key);
    // the last one is nobody's here, so it goes to the program
    await until(() => terminal.typed.includes("\x02"));
    equal(["\x04", "\x07", "\x14"].some((sign) => terminal.typed.includes(sign)), false);
    deepEqual(pc.layouts, []);
    // a shell with less than a screen of lines has none to turn, a pager has
    const typed = terminal.typed;
    await page.keyboard.press("Control+Shift+PageUp");
    await Bun.sleep(200);
    equal(terminal.typed, typed);
    terminal.print("\x1b[?1049h(END)");
    await until(async () => { await page.keyboard.press("Control+Shift+PageUp"); return terminal.typed.endsWith("\x1b[5~"); });
  } },

  "the clock of the rows rests while the list of a phone is away, and they tell the right age as it comes": { async walk({ page, pc, open }) {
    await page.clock.install();
    pc.gone("question:q1");
    pc.change("retry", { status: "idle", since: Date.now() - 5 * 60_000 - 5_000 });
    await open("/next/pane/pay");
    await see(box(page));
    const turn = (): Promise<void> => page.keyboard.press("ControlOrMeta+Shift+KeyB"), row = page.locator(".agents a[href*='/pane/retry']").locator(".."), age = async (): Promise<string> => /\b\d+m\b/.exec(await row.innerText())?.[0] ?? "";
    await page.locator(".list").waitFor({ state: "attached" });
    await turn();
    await page.waitForURL("**/next/");
    // those at rest are folded away
    await page.locator(".agents").getByRole("button", { name: /^Ready/ }).click();
    await see(row);
    await until(async () => await age() === "5m");
    // in sight it goes on
    await page.clock.runFor(60_000);
    await until(async () => await age() === "6m");
    await turn();
    await page.waitForURL("**/next/pane/pay");
    await page.locator(".list").waitFor({ state: "hidden" });
    const hidden = (): Promise<string> => row.evaluate((row) => /\d+m/.exec(row.textContent ?? "")?.[0] ?? ""), was = await hidden();
    await page.clock.runFor(180_000);
    equal(await hidden(), was);
    await turn();
    await see(row);
    // at once, and not only with the next turn of its clock
    equal(await age(), "9m");
  } },

  "the list of a phone is not drawn anew while it is away, and has all that was told meanwhile once it comes": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open("/next/pane/pay");
    await see(box(page));
    const list = page.locator(".list"), turn = (): Promise<void> => page.keyboard.press("ControlOrMeta+Shift+KeyB"), has = async (words: string): Promise<boolean> => (await list.textContent())!.includes(words);
    const tells = async (words: string): Promise<void> => {
      pc.change("retry", { title: words });
      pc.change("pay", { title: `After ${words}` });
      await until(async () => (await page.title()).endsWith(`After ${words} · Ovis`));
    };
    await list.waitFor({ state: "attached" });
    await tells("First news");
    equal(await has("First news"), false);
    await turn();
    await see(list.getByText("First news").first());
    // in sight it hears all
    pc.change("retry", { title: "Second news" });
    await see(list.getByText("Second news").first());
    await turn();
    await page.waitForURL("**/next/pane/pay");
    await list.waitFor({ state: "hidden" });
    await tells("Third news");
    equal(await has("Third news"), false);
    await turn();
    await see(list.getByText("Third news").first());
  } },

  "in a narrow window the key to the next agent goes by the list as it is by now, and passes over one that was closed while that was away": { size: { width: 700, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await page.addInitScript(`localStorage.setItem("ovis:settings", JSON.stringify({ shortcutOverrides: { "next-agent": "ctrl+alt+l" } }))`);
    await open("/next/pane/pay");
    await see(box(page));
    const links = page.locator(".agents a[href*='/pane/']"), turn = (): Promise<void> => page.keyboard.press("ControlOrMeta+Shift+KeyB");
    const paneIn = (path: string): string => /\/pane\/([^/]+)/.exec(path)![1]!, here = (): string => paneIn(new URL(page.url()).pathname);
    await page.locator(".list").waitFor({ state: "attached" });
    await turn();
    await page.waitForURL("**/next/");
    if (await links.count() === 0) await page.locator(".agents h2 button").click();
    await see(links);
    await turn();
    await page.waitForURL("**/next/pane/pay");
    await page.locator(".list").waitFor({ state: "hidden" });
    const rows = [...new Set(await links.evaluateAll((all) => all.map((row) => row.getAttribute("href")!)))], own = (at: number): boolean => rows[at % rows.length]!.startsWith("/next/pane/");
    // two of this PC that stand one after the other
    const at = rows.findIndex((_, i) => i > 0 && own(i) && own(i + 1)), from = paneIn(rows[at]!), next = paneIn(rows[(at + 1) % rows.length]!), after = paneIn(rows[(at + 2) % rows.length]!);
    ok(at > 0 && rows.length > 3);
    // the key does it once its part is here
    await until(async () => { if (here() !== from) await page.keyboard.press("Control+Alt+KeyL"); return here() === from; });
    pc.gone(`pane:${next}`);
    pc.change(from, { title: "One is closed" });
    await until(async () => (await page.title()).includes("One is closed"));
    await page.keyboard.press("Control+Alt+KeyL");
    await until(() => here() !== from);
    equal(here(), after);
  } },

  "from the list of a small window the keys lead to new work and back to the pane": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open("/next/pane/pay");
    await see(box(page));
    // the list behind the pane is made ready once that stands
    await page.locator(".list").waitFor({ state: "attached" });
    await page.keyboard.press("ControlOrMeta+Shift+KeyB");
    await page.waitForURL("**/next/");
    await see(page.locator(".list input[type=search]"));
    await page.keyboard.press("ControlOrMeta+Shift+KeyB");
    await page.waitForURL("**/next/pane/pay");
    await page.keyboard.press("ControlOrMeta+Shift+KeyB");
    await page.waitForURL("**/next/");
    await see(page.locator(".list input[type=search]"));
    await page.keyboard.press("ControlOrMeta+Shift+KeyO");
    await page.waitForURL("**/next/new");
  } },

  "the search has a key on one narrow window too, and a key somebody chose is theirs": { async walk({ page, open }) {
    await page.addInitScript(`localStorage.setItem("ovis:settings", JSON.stringify({ shortcutOverrides: { palette: ",", "toggle-view": null } }))`);
    await open("/next/pane/count");
    // the list behind the pane is made ready once that stands
    await page.locator(".list").waitFor({ state: "attached" });
    await page.keyboard.press("ControlOrMeta+Shift+KeyJ");
    await page.keyboard.press("ControlOrMeta+Shift+Comma");
    await page.waitForURL("**/next/");
    await see(search(page));
  } },

  // until the last of them was here Safari on a Mac or an iPhone would draw no frame of the page, which WebKit does not do on a CI runner
  "what comes after the first picture brings no file of style, and letters that were lost on their way come with a terminal": { async walk({ page, pc, open }) {
    await page.route(/\/font-[^/]+\.css$/, (route) => route.abort(), { times: 1 });
    const lost = page.waitForEvent("requestfailed", (request) => request.url().includes("/font-"));
    await open();
    await lost;
    equal(pc.parts.some((path) => path.includes("/font-")), false);
    await tap(page.getByRole("link", { name: "Terminal" }));
    await until(() => page.evaluate(() => [...document.fonts].some(({ family }) => family.includes("Ovis Korean"))));
    equal(await page.locator("link[rel=stylesheet]").count(), 1);
  } },

  "the sizes, the font and the width somebody chose for their chats hold here too": { async walk({ page, open }) {
    const measure = async (): Promise<{ said: number; app: number; font: string; wide: string }> => {
      await page.locator(".says").first().waitFor();
      return page.evaluate(`(() => {
        const of = (what) => getComputedStyle(document.querySelector(what)), box = of(".composer");
        return { said: parseFloat(of(".says").fontSize), app: parseFloat(of("body").fontSize), font: box.fontFamily, wide: box.maxWidth };
      })()`);
    };
    await open("/next/pane/pay");
    const usual = await measure();
    equal(usual.app, 14);
    await page.addInitScript(`localStorage.setItem("ovis:settings", JSON.stringify({ uiFontSize: 21, chatFontSize: 28, chatWidth: "wide", chatFontFamily: "Georgia, Pretendard Variable, 'Pretendard Variable Own'" }))`);
    await page.reload();
    const chosen = await measure();
    // larger than the largest there is
    equal(chosen.app, 20);
    equal(Math.round(chosen.said * 10), Math.round(usual.said * 240 / 14));
    // the old client knows our font by the name it came with
    ok(chosen.font.replaceAll('"', "").startsWith("Georgia, Ovis Sans, Pretendard Variable Own, "), chosen.font);
    ok(chosen.wide !== usual.wide, chosen.wide);
  } },

  "a PC that falls silent is told of though nothing closed": { async walk({ page, pcs, open }) {
    await open("/next/");
    await see(page.getByText("landing"));
    pcs.get("")!.hung = true;
    await page.locator(".connection").getByText(/No answer/).waitFor({ timeout: 15_000 });
  } },

  "agent updates: nothing to update stays quiet": { size: { width: 1200, height: 800 }, async walk({ page, pc, open }) {
    pc.agentUpdates = [];
    await open("/next/pane/pay");
    await see(page.locator("main footer").getByText("Connected"));
    await until(() => pc.agentUpdatesAsked.length >= 1);
    equal(await page.locator("main footer").getByRole("button", { name: /update/i }).count(), 0);
  } },

  "agent updates: a watching device asks nothing and sees no update pill": { size: { width: 1200, height: 800 }, async walk({ page, pc, open }) {
    pc.watch = true;
    pc.agentUpdates = [{ id: "claude", name: "Claude Code", installed: "2.1.350", latest: "2.1.357" }];
    await open("/next/pane/pay");
    await see(page.locator("main footer").getByText("Connected"));
    await Bun.sleep(400);
    equal(pc.agentUpdatesAsked.length, 0);
    equal(pc.forbidden, 0);
    equal(await page.locator("main footer").getByRole("button", { name: /update/i }).count(), 0);
  } },

  "agent updates: two updates open from the bottom line, run one to done, and show failure with tail and retry": { size: { width: 1200, height: 800 }, async walk({ page, pc, open }) {
    pc.agentUpdates = [
      { id: "claude", name: "Claude Code", installed: "2.1.350", latest: "2.1.357" },
      { id: "codex", name: "Codex", installed: "0.178.0", latest: "0.179.0" },
    ];
    let codexTries = 0;
    pc.onAgentUpdate = (agent) => {
      if (agent === "claude") {
        pc.agentUpdates = pc.agentUpdates.map((row) => row.id === "claude" ? { ...row, state: "running" } : row);
        setTimeout(() => { pc.agentUpdates = pc.agentUpdates.map((row) => row.id === "claude" ? { ...row, state: "done", installed: "2.1.357" } : row); }, 350);
      } else if (agent === "codex") {
        codexTries += 1;
        pc.agentUpdates = pc.agentUpdates.map((row) => row.id === "codex"
          ? codexTries === 1 ? { ...row, state: "failed", error: "Update exited with code 1.", tail: "error: ETIMEDOUT\nretrying failed" } : { ...row, state: "done", installed: "0.179.0", error: undefined, tail: undefined }
          : row);
      }
    };
    await open("/next/pane/pay");
    const foot = page.locator("main footer"), pill = foot.getByRole("button", { name: "2 updates" }), conn = foot.getByText("Connected");
    await see(pill);
    // pill stands in the bottom line left of connection, never in the sidebar
    ok((await pill.boundingBox())!.x < (await conn.boundingBox())!.x);
    equal(await page.locator(".list").getByRole("button", { name: /2 updates/ }).count(), 0);
    await pill.click();
    await see(page.getByText("Agent updates"));
    await until(() => pc.agentUpdatesAsked.includes(true));
    await see(page.getByRole("button", { name: "Update all" }));
    await see(page.getByText("2.1.350 → 2.1.357"));
    await see(page.getByText("0.178.0 → 0.179.0"));
    await see(page.getByText("Open agents keep using the old version until you restart them."));
    // run Claude: spinner, then green check + new version
    const claudeRow = page.locator("li", { hasText: "Claude Code" });
    await claudeRow.getByRole("button", { name: "Update" }).click();
    await see(claudeRow.getByText("Updating…"));
    await see(claudeRow.getByText("2.1.357", { exact: true }));
    // run Codex: fails with plain message + expandable tail, then retries cleanly
    const codexRow = page.locator("li", { hasText: "Codex" });
    await codexRow.getByRole("button", { name: "Update" }).click();
    await see(codexRow.getByText("Update exited with code 1."));
    await codexRow.getByRole("button", { name: "Output" }).click();
    await see(codexRow.getByText(/error: ETIMEDOUT/));
    await codexRow.getByRole("button", { name: "Again" }).click();
    await see(codexRow.getByText("0.179.0", { exact: true }));
    // closing the card clears finished updates and hides the pill
    await page.keyboard.press("Escape");
    await gone(pill);
  } },

  "agent updates: unwritable or unknown installs say so without a command, known managers offer a copyable command, and PCs group by name": { size: { width: 1200, height: 800 }, async walk({ page, pc, pcs, open }) {
    pc.agentUpdates = [
      { id: "claude", name: "Claude Code", installed: "2.1.350", latest: "2.1.357", why: "no_rights" },
      { id: "codex", name: "Codex", installed: "0.178.0", latest: "0.179.0", command: "brew upgrade --cask codex", why: "managed" },
    ];
    pcs.get("mini")!.agentUpdates = [{ id: "agy", name: "Antigravity", installed: "1.6.3", latest: "1.6.4" }];
    await open("/next/pane/pay");
    const pill = page.locator("main footer").getByRole("button", { name: "3 updates" });
    await see(pill);
    await pill.click();
    await see(page.getByRole("heading", { name: "쓰래드리퍼" }));
    await see(page.getByRole("heading", { name: "맥미니" }));
    equal(await page.getByRole("button", { name: "Update all" }).count(), 0);
    const claudeRow = page.locator("li", { hasText: "Claude Code" });
    await see(claudeRow.getByText("Update with what installed it."));
    equal(await claudeRow.getByRole("button", { name: "Update" }).count(), 0);
    equal(await claudeRow.getByRole("button", { name: "Copy" }).count(), 0);
    const codexRow = page.locator("li", { hasText: "Codex" });
    await see(codexRow.getByText("brew upgrade --cask codex"));
    equal(await codexRow.getByRole("button", { name: "Update" }).count(), 0);
    await codexRow.getByRole("button", { name: "Copy" }).click();
    await see(codexRow.getByRole("button", { name: "Copied" }));
    deepEqual(pc.agentUpdatesRun, []);
  } },

  "agent updates: hidden PCs stay out of the list and Update all, unless looked at directly": { size: { width: 1200, height: 800 }, async walk({ page, pc, pcs, open }) {
    pc.agentUpdates = [
      { id: "claude", name: "Claude Code", installed: "2.1.350", latest: "2.1.357" },
      { id: "codex", name: "Codex", installed: "0.178.0", latest: "0.179.0" },
    ];
    const mini = pcs.get("mini")!;
    mini.agentUpdates = [{ id: "agy", name: "Antigravity", installed: "1.6.3", latest: "1.6.4" }];
    await page.addInitScript(() => { localStorage.setItem("ovis:hidden-pcs", '["mini"]'); });
    await open("/next/pane/pay");
    const pill = page.locator("main footer").getByRole("button", { name: "2 updates" });
    await see(pill);
    await pill.click();
    equal(await page.getByRole("heading", { name: "맥미니" }).count(), 0);
    equal(mini.agentUpdatesAsked.length, 0);
    await page.getByRole("button", { name: "Update all" }).click();
    await until(() => pc.agentUpdatesRun.includes("claude"));
    deepEqual(mini.agentUpdatesRun, []);
    // navigating directly to a pane on the hidden PC still shows its updates
    await open("/next/pc/mini/pane/flag");
    await see(page.locator("main footer").getByRole("button", { name: "3 updates" }));
    ok(mini.agentUpdatesAsked.length >= 1);
  } },

  "agent updates: Update all posts every runnable agent at once and shows waiting rows without a button": { size: { width: 1200, height: 800 }, async walk({ page, pc, pcs, open }) {
    pc.agentUpdates = [
      { id: "claude", name: "Claude Code", installed: "2.1.350", latest: "2.1.357" },
      { id: "codex", name: "Codex", installed: "0.178.0", latest: "0.179.0" },
    ];
    const mini = pcs.get("mini")!;
    mini.agentUpdates = [{ id: "agy", name: "Antigravity", installed: "1.6.3", latest: "1.6.4" }];
    pc.onAgentUpdate = (agent) => {
      const busy = pc.agentUpdates.some((row) => row.state === "running" || row.state === "waiting");
      pc.agentUpdates = pc.agentUpdates.map((row) => row.id === agent ? { ...row, state: busy ? "waiting" : "running" } : row);
    };
    mini.onAgentUpdate = (agent) => {
      mini.agentUpdates = mini.agentUpdates.map((row) => row.id === agent ? { ...row, state: "running" } : row);
    };
    await open("/next/pane/pay");
    const pill = page.locator("main footer").getByRole("button", { name: "3 updates" });
    await see(pill);
    await pill.click();
    await page.getByRole("button", { name: "Update all" }).click();
    // all runnable ids are posted at once so the PC's server-side queue runs even when the page is locked
    await until(() => pc.agentUpdatesRun.includes("claude") && pc.agentUpdatesRun.includes("codex") && mini.agentUpdatesRun.includes("agy"));
    const [first, second] = pc.agentUpdatesRun as [string, string];
    const labelOf = (id: string) => id === "claude" ? "Claude Code" : "Codex";
    const doneVer = (id: string) => id === "claude" ? "2.1.357" : "0.179.0";
    const firstRow = page.locator("li", { hasText: labelOf(first) }), secondRow = page.locator("li", { hasText: labelOf(second) });
    await see(firstRow.getByText("Updating…"));
    await see(secondRow.getByText("Waiting…"));
    equal(await secondRow.getByRole("button").count(), 0);
    equal(await page.getByRole("button", { name: "Update all" }).count(), 0);
    // once the server finishes the first and starts the waiting one, polling picks up the transition
    pc.agentUpdates = pc.agentUpdates.map((row) => row.id === first ? { ...row, state: "done", installed: doneVer(first) } : row.id === second ? { ...row, state: "running" } : row);
    await see(firstRow.getByText(doneVer(first), { exact: true }));
    await see(secondRow.getByText("Updating…"));
    pc.agentUpdates = pc.agentUpdates.map((row) => row.id === second ? { ...row, state: "done", installed: doneVer(second) } : row);
    await see(secondRow.getByText(doneVer(second), { exact: true }));
  } },

  "agent updates: failed and stale answers retry, and a visible window checks again while resting when hidden": { size: { width: 1200, height: 800 }, async walk({ page, pc, open }) {
    pc.agentUpdatesFail = true;
    pc.agentUpdates = [{ id: "claude", name: "Claude Code", installed: "2.1.350", latest: "2.1.357" }];
    await page.addInitScript(() => {
      const w = window as unknown as { __clockOffset?: number; __hidden?: boolean };
      w.__clockOffset = 0;
      w.__hidden = false;
      const realNow = Date.now.bind(Date), realSetInterval = window.setInterval.bind(window);
      Date.now = () => realNow() + (w.__clockOffset ?? 0);
      window.setInterval = ((handler: TimerHandler, timeout?: number, ...args: unknown[]) => realSetInterval(handler, typeof timeout === "number" && timeout >= 60_000 ? 150 : timeout, ...args)) as typeof window.setInterval;
      Object.defineProperty(document, "hidden", { configurable: true, get: () => Boolean(w.__hidden) });
    });
    await open("/next/pane/pay");
    await see(page.locator("main footer").getByText("Connected"));
    await until(() => pc.agentUpdatesAsked.length >= 1);
    equal(await page.locator("main footer").getByRole("button", { name: /update/i }).count(), 0);
    // once the PC answers with a stale snapshot, becoming visible retries immediately and then re-asks shortly after for the fresh result
    pc.agentUpdatesFail = false;
    pc.agentUpdatesStale = true;
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    const pill = page.locator("main footer").getByRole("button", { name: "1 update" });
    await see(pill);
    pc.agentUpdatesStale = false;
    pc.agentUpdates = [
      { id: "claude", name: "Claude Code", installed: "2.1.350", latest: "2.1.357" },
      { id: "codex", name: "Codex", installed: "0.178.0", latest: "0.179.0" },
    ];
    await see(page.locator("main footer").getByRole("button", { name: "2 updates" }));
    // while hidden, the slow timer rests even past six hours
    await page.evaluate(() => {
      const w = window as unknown as { __clockOffset: number; __hidden: boolean };
      w.__hidden = true;
      document.dispatchEvent(new Event("visibilitychange"));
      w.__clockOffset = 15 * 60_000;
    });
    const whileHidden = pc.agentUpdatesAsked.length;
    await Bun.sleep(400);
    equal(pc.agentUpdatesAsked.length, whileHidden);
    // once visible again after 15 minutes (well under 6 hours), it asks right away
    pc.agentUpdates = [
      { id: "claude", name: "Claude Code", installed: "2.1.350", latest: "2.1.357" },
      { id: "codex", name: "Codex", installed: "0.178.0", latest: "0.179.0" },
      { id: "agy", name: "Antigravity", installed: "1.6.3", latest: "1.6.4" },
    ];
    await page.evaluate(() => {
      const w = window as unknown as { __hidden: boolean };
      w.__hidden = false;
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await see(page.locator("main footer").getByRole("button", { name: "3 updates" }));
    // staying visible, each beat of the slow timer asks again without waiting 6 hours (so a server 10-minute feed retry is picked up)
    const afterWake = pc.agentUpdatesAsked.length;
    pc.agentUpdates = [
      { id: "claude", name: "Claude Code", installed: "2.1.350", latest: "2.1.357" },
      { id: "codex", name: "Codex", installed: "0.178.0", latest: "0.179.0" },
      { id: "agy", name: "Antigravity", installed: "1.6.3", latest: "1.6.4" },
      { id: "opencode", name: "OpenCode", installed: "2.0.1", latest: "2.1.0" },
    ];
    await until(() => pc.agentUpdatesAsked.length > afterWake);
    await see(page.locator("main footer").getByRole("button", { name: "4 updates" }));
  } },

  "agent updates: a fresh look asked while an ordinary one is under way runs afterwards": { size: { width: 1200, height: 800 }, async walk({ page, pc, open }) {
    pc.agentUpdates = [{ id: "claude", name: "Claude Code", installed: "2.1.350", latest: "2.1.357" }];
    let ordinarySeen = 0, releaseOrdinary!: () => void;
    const ordinaryGate = new Promise<void>((r) => { releaseOrdinary = r; });
    pc.onAgentUpdatesGet = async (fresh) => {
      if (!fresh) {
        ordinarySeen += 1;
        if (ordinarySeen === 2) await ordinaryGate;
      } else {
        pc.agentUpdates = [
          { id: "claude", name: "Claude Code", installed: "2.1.350", latest: "2.1.357" },
          { id: "codex", name: "Codex", installed: "0.178.0", latest: "0.179.0" },
        ];
      }
    };
    await page.addInitScript(() => {
      const realSetInterval = window.setInterval.bind(window);
      window.setInterval = ((handler: TimerHandler, timeout?: number, ...args: unknown[]) => realSetInterval(handler, typeof timeout === "number" && timeout >= 60_000 ? 150 : timeout, ...args)) as typeof window.setInterval;
    });
    await open("/next/pane/pay");
    const pill = page.locator("main footer").getByRole("button", { name: "1 update" });
    await see(pill);
    // wait until the second ordinary GET is held in flight
    await until(() => ordinarySeen >= 2);
    // opening the card asks for ?fresh=1 while the ordinary GET is still under way
    await pill.click();
    await see(page.getByText("Agent updates"));
    await Bun.sleep(100);
    equal(pc.agentUpdatesAsked.includes(true), false);
    // releasing the ordinary GET triggers the deferred ?fresh=1 look right afterwards
    releaseOrdinary();
    await until(() => pc.agentUpdatesAsked.includes(true));
    await see(page.getByText("0.178.0 → 0.179.0"));
  } },

  "a phone says nothing of updates of the agents, and its list of them goes away when drawn down": { size: { width: 390, height: 844 }, async walk({ page, pc, open }) {
    pc.agentUpdates = [{ id: "claude", name: "Claude Code", installed: "2.1.350", latest: "2.1.357" }];
    await open("/next/");
    const part = page.locator(".agents"), edge = page.getByRole("separator", { name: /^Height of the agents/ }), rows = part.locator("li");
    await see(rows.first());
    const drawn = async (to: number): Promise<void> => {
      const { x, y, width } = (await edge.boundingBox())!, at = { x: x + width / 2, y };
      await page.mouse.move(at.x, at.y);
      await page.mouse.down();
      await page.mouse.move(at.x, (at.y + to) / 2, { steps: 5 });
      await page.mouse.move(at.x, to, { steps: 5 });
      await page.mouse.up();
    };
    await drawn(840);
    await until(async () => await rows.count() === 0);
    await see(part.getByRole("button", { name: /^Agents/ }));
    await page.reload();
    await see(part.getByRole("button", { name: /^Agents/ }));
    equal(await rows.count(), 0);
    await drawn(400);
    await see(rows.first());
    equal(Math.abs((await edge.boundingBox())!.y - 400) < 12, true);
    equal(await page.getByRole("button", { name: /update/ }).count(), 0);
    equal(pc.agentUpdatesAsked.length, 0);
  } },

  "the mark of a rarer agent has its room before it comes": { async walk({ page, pc, open }) {
    pc.change("export", { agent: { id: "grok", name: "Grok" } });
    const bring = pc.hold(/\/marks-.*\.js$/), opened = open("/next/");
    const row = page.locator(".agents li > div", { hasText: "내보내기 버튼" });
    const mark = row.locator(".mark"), title = row.locator(".title");
    await see(row);
    await until(() => pc.parts.some((path) => /\/marks-/.test(path)));
    equal(await mark.locator("svg").count(), 0);
    const beforeMark = (await mark.boundingBox())!, beforeTitle = (await title.boundingBox())!;
    deepEqual([Math.round(beforeMark.width), Math.round(beforeMark.height)], [16, 16]);
    bring();
    await opened;
    await see(mark.locator("svg"));
    const afterTitle = (await title.boundingBox())!;
    deepEqual([Math.round(afterTitle.x), Math.round(afterTitle.y), Math.round(afterTitle.width)], [Math.round(beforeTitle.x), Math.round(beforeTitle.y), Math.round(beforeTitle.width)]);
    await row.locator("a").tap();
    await page.waitForURL("**/next/pane/export");
  } },

  "settings open from the list, by address and by key, keep the chat place on return, and lead to other settings": { size: { width: 1300, height: 900 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.chats.set("pay", talk(...Array.from({ length: 120 }, (_, i) => ({ type: i % 8 === 0 ? "user" as const : "text" as const, text: `Turn line ${i} with enough words to take space.` }))));
    await open("/next/pane/pay");
    const log = page.locator("[role=log]");
    await see(log.getByText("Turn line 119"));
    await log.evaluate((el) => { el.scrollTop = getComputedStyle(el).flexDirection === "column-reverse" ? -800 : 800; });
    const beforeScroll = await leftBelow(log);
    ok(beforeScroll > 200);
    await page.getByRole("link", { name: "Settings" }).click();
    await page.waitForURL("**/next/settings");
    await see(page.getByRole("heading", { name: "Appearance", level: 1 }));
    // the workspace list stays beside settings on a PC
    await see(page.locator(".list"));
    await page.getByRole("link", { name: "Chat", exact: true }).click();
    await page.waitForURL("**/next/settings/chat");
    await see(page.getByRole("heading", { name: "Chat", level: 1 }));
    await page.getByRole("link", { name: "About" }).click();
    await see(page.getByText("Running v0.5.19"));
    equal(await page.getByText("new client").count(), 0);
    const otherHref = await page.getByRole("navigation", { name: "Settings" }).getByRole("link", { name: "Other settings" }).getAttribute("href");
    match(otherHref ?? "", /\/\?settings=menu|\/$/);
    await page.getByRole("button", { name: "Close settings" }).click();
    await page.waitForURL("**/next/pane/pay");
    await see(log);
    await until(async () => Math.abs((await leftBelow(log)) - beforeScroll) < 80);
    // direct address opens that group, and Escape returns
    await open("/next/settings/shortcuts");
    await see(page.getByRole("heading", { name: "Shortcuts", level: 1 }));
    await see(page.getByText("Command palette"));
    await page.keyboard.press("Escape");
    await until(() => !new URL(page.url()).pathname.startsWith("/next/settings"));
  } },

  "settings change live, persist across reload, and write the old client's storage keys": { size: { width: 1280, height: 860 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    // Point 7: PC already turned showUsage on from another device while this browser has no local value
    const ownPc = pc.entities.get("pc") as Pc;
    pc.put({ ...ownPc, usage: true });
    await open("/next/settings/usage");
    // Point 7: Plan limits reflects PC's true and turns off in one press
    const usage = page.getByRole("radiogroup", { name: "Plan limits" }).getByRole("radio", { name: "Off" });
    await see(usage);
    equal(await usage.getAttribute("aria-checked"), "false");
    await usage.click();
    equal(await usage.getAttribute("aria-checked"), "true");
    await until(() => pc.preferencesPut.some((p) => p["showUsage"] === false));
    await page.getByRole("link", { name: "Appearance" }).click();
    await see(page.getByRole("heading", { name: "Appearance", level: 1 }));

    await page.getByRole("radiogroup", { name: "Theme" }).getByRole("radio", { name: "Light" }).click();
    await see(page.locator('html[data-theme="light"]'));
    await until(() => pc.preferencesPut.some((p) => p["theme"] === "light"));
    // Point 1: non-list shared saves omit expected_revision
    equal(pc.preferencesPuts.find((p) => p.settings["theme"] === "light")?.expected_revision, undefined);

    await page.getByRole("radiogroup", { name: "Light theme" }).getByRole("radio", { name: "Amber" }).click();
    await see(page.locator('html[data-palette="amber"]'));
    await page.getByRole("button", { name: "Increase Interface font size" }).click();
    // Point 11: switching custom UI fonts does not pile up --font-ui
    await page.getByRole("combobox", { name: "Interface font" }).click();
    await page.getByRole("option", { name: "Custom" }).click();
    const customInput = page.getByRole("textbox", { name: "Custom interface font" });
    await customInput.fill('"FontA"');
    await customInput.press("Enter");
    await customInput.fill('"FontB"');
    await customInput.press("Enter");
    const fontUi = await page.evaluate(() => document.documentElement.style.getPropertyValue("--font-ui"));
    ok(fontUi.startsWith('"FontB", '));
    ok(!fontUi.includes("FontA"));
    await page.getByRole("combobox", { name: "Interface font" }).click();
    await page.getByRole("option", { name: "Noto Sans" }).click();

    await page.getByRole("link", { name: "Chat", exact: true }).click();
    await page.getByRole("radiogroup", { name: "Chat width" }).getByRole("radio", { name: "Wide" }).click();
    await see(page.locator('html[data-chat="wide"]'));
    const quick = page.getByRole("switch", { name: "Show above the message box" });
    await quick.click();
    equal(await quick.getAttribute("aria-checked"), "true");
    // Point 17: quick replies allow up to 200 chars (past 80)
    const longReply = "x".repeat(120);
    const firstReply = page.getByRole("textbox", { name: "Quick reply 1" });
    await firstReply.fill(longReply);
    equal(await firstReply.inputValue(), longReply);

    await page.getByRole("link", { name: "Alerts" }).click();
    const putsBeforeAlerts = pc.preferencesPut.length;
    // toggling Long turn / Any turn must never clear alertInput and must never PUT /api/preferences (Point 5)
    const needsInput = page.getByRole("button", { name: "Needs input" });
    const anyTurn = page.getByRole("button", { name: "Any turn finished" });
    equal(await needsInput.getAttribute("aria-pressed"), "true");
    await anyTurn.click();
    equal(await anyTurn.getAttribute("aria-pressed"), "true");
    equal(await needsInput.getAttribute("aria-pressed"), "true");
    const sound = page.getByRole("switch", { name: "Play sounds" });
    await sound.click();
    equal(await sound.getAttribute("aria-checked"), "true");
    ok(await sound.locator("[data-checked]").count() > 0);
    // Point 10: zero telemetry POSTs from Settings, and wait past debounce for quickReplies PUT
    await until(() => pc.preferencesPut.some((p) => Array.isArray(p["quickReplies"])));
    equal(pc.telemetryReadings.length, 0);
    // Point 5: alertInput/alertDone never sent to /api/preferences
    ok(!pc.preferencesPut.slice(putsBeforeAlerts).some((p) => "alertDone" in p || "alertInput" in p));

    // old client's storage keys hold the exact values and persist after reload
    const stored = await page.evaluate(() => ({
      settings: JSON.parse(localStorage.getItem("ovis:settings") ?? "{}"),
      uiFont: JSON.parse(localStorage.getItem("ovis:ui-font") ?? "null"),
      themes: JSON.parse(localStorage.getItem("ovis:themes") ?? "{}"),
    }));
    equal(stored.settings.theme, "light");
    equal(stored.settings.chatWidth, "wide");
    equal(stored.settings.alertInput, undefined);
    equal(stored.settings.alertDone, "always");
    equal(stored.uiFont, '"Noto Sans"');
    equal(stored.themes.lightTheme, "amber");
    await page.reload();
    await see(page.locator('html[data-theme="light"][data-palette="amber"][data-chat="wide"]'));
    equal(await page.getByRole("button", { name: "Any turn finished" }).getAttribute("aria-pressed"), "true");
    equal(await page.getByRole("button", { name: "Needs input" }).getAttribute("aria-pressed"), "true");
  } },

  "settings block shared edits on a watch-only device, roll back on 403, and retry failed saves": { size: { width: 1280, height: 860 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.watch = true;
    // Point 16: with showThinking on, watching device can still switch Folded / Expanded (expandThinking is device-only)
    const ownPc = pc.entities.get("pc") as Pc;
    pc.put({ ...ownPc, settings: { showThinking: true } });
    await open("/next/settings/appearance");
    await see(page.getByText("This device can only watch."));
    equal(await page.getByRole("radiogroup", { name: "Theme" }).getByRole("radio", { name: "Light" }).isDisabled(), true);
    await page.getByRole("radiogroup", { name: "Density" }).getByRole("radio", { name: "Compact" }).click();
    equal(pc.preferencesPut.length, 0);
    await page.getByRole("link", { name: "Chat", exact: true }).click();
    const thinking = page.getByRole("radiogroup", { name: "Show thinking" });
    equal(await thinking.getByRole("radio", { name: "Hidden" }).isDisabled(), true);
    equal(await thinking.getByRole("radio", { name: "Expanded" }).isDisabled(), false);
    await thinking.getByRole("radio", { name: "Expanded" }).click();
    equal(await thinking.getByRole("radio", { name: "Expanded" }).getAttribute("aria-checked"), "true");
    // Point 5: alert chips stay enabled on a watch-only device
    await page.getByRole("link", { name: "Alerts" }).click();
    const anyTurn = page.getByRole("button", { name: "Any turn finished" });
    equal(await anyTurn.isDisabled(), false);
    await anyTurn.click();
    equal(await anyTurn.getAttribute("aria-pressed"), "true");
    equal(pc.preferencesPut.length, 0);

    // Point 12: PC newly becomes read-only (403 on PUT) -> rolls back local theme and shows watch-only banner
    pc.watch = false;
    pc.preferences403 = true;
    await open("/next/settings/appearance");
    await see(page.getByRole("heading", { name: "Appearance", level: 1 }));
    await page.getByRole("radiogroup", { name: "Theme" }).getByRole("radio", { name: "Dark" }).click();
    await see(page.locator('html[data-theme="dark"]'));
    await see(page.getByText("This device can only watch."));
    await see(page.locator('html[data-theme="light"]'));
    equal(await page.getByRole("radiogroup", { name: "Theme" }).getByRole("radio", { name: "System" }).getAttribute("aria-checked"), "true");

    // Now writable, but saving fails 500 first then succeeds on Retry
    pc.preferences403 = false;
    pc.preferencesFail = true;
    await open("/next/settings/appearance");
    await page.getByRole("radiogroup", { name: "Theme" }).getByRole("radio", { name: "Light" }).click();
    const alert = page.getByRole("alert");
    await see(alert);
    pc.preferencesFail = false;
    await alert.getByRole("button", { name: "Retry" }).click();
    await gone(alert);
    equal(pc.preferences["theme"], "light");
  } },

  "settings merge 409 conflicts, clear imported themes, sync two windows, handle multi-PC options, and step radios by key": { size: { width: 1280, height: 860 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, pcs, open }) {
    pc.gone("question:q1");
    // Point 15: a second PC runs herdr-core while this PC runs herdr
    const mini = pcs.get("mini")!;
    mini.put({ ...(mini.entities.get("pc") as Pc), runtime: "herdr-core" });
    // Point 3: PC and browser hold an imported dark theme
    const imported = { themes: [{ id: "imp1", name: "Mine" }], dark: "imp1", light: null };
    pc.preferencesRev = 1;
    pc.preferences = { customThemes: imported, showQuickReplies: true, quickReplies: ["one", "two"] };
    pc.put({ ...(pc.entities.get("pc") as Pc), settings: { customThemes: { dark: "imp1", light: null }, showQuickReplies: true, quickReplies: ["one", "two"] } });
    await page.addInitScript((custom) => {
      localStorage.setItem("ovis:custom-themes", JSON.stringify(custom));
      localStorage.setItem("ovis:settings", JSON.stringify({ theme: "dark", darkTheme: "codex", releasePaneAway: true, followHerdrFocus: true }));
    }, imported);

    await open("/next/settings/appearance");
    await see(page.getByRole("heading", { name: "Appearance", level: 1 }));
    // Point 3: no built-in card marked checked while imported theme is drawn
    const strip = page.getByRole("radiogroup", { name: "Dark theme" });
    equal(await strip.locator('[role="radio"][aria-checked="true"]').count(), 0);
    // Point 18: roving tabIndex (single tab stop) and arrow keys step radio groups
    const themeGroup = page.getByRole("radiogroup", { name: "Theme", exact: true });
    equal(await themeGroup.locator('[role="radio"][tabindex="0"]').count(), 1);
    equal(await strip.locator('[role="radio"][tabindex="0"]').count(), 1);
    const darkRadio = themeGroup.getByRole("radio", { name: "Dark" });
    await darkRadio.focus();
    await page.keyboard.press("ArrowRight");
    await see(page.locator('html[data-theme="light"]'));
    await page.keyboard.press("Home");
    await see(page.locator('html[data-theme="dark"]'));

    // Point 3: picking built-in Amber clears dark imported theme on PC while keeping themes list
    await strip.getByRole("radio", { name: "Amber" }).click();
    await until(() => pc.preferencesPut.some((p) => p["darkTheme"] === "amber"));
    deepEqual(pc.preferences["customThemes"], { themes: [{ id: "imp1", name: "Mine" }], dark: null, light: null });
    await see(page.locator('html[data-palette="amber"]'));

    // Point 1 & 2: debounced typing ignores stale echoes and merges remote + local quickReplies on 409 revision_conflict
    await page.getByRole("link", { name: "Chat", exact: true }).click();
    await page.getByRole("button", { name: "Add reply" }).click();
    const third = page.getByRole("textbox", { name: "Quick reply 3" });
    await third.fill("local-add");
    // Stale PC echo while unsent must not clobber typed text
    pc.put({ ...(pc.entities.get("pc") as Pc), settings: { ...(pc.entities.get("pc") as Pc).settings, quickReplies: ["one", "two"] } });
    equal(await third.inputValue(), "local-add");
    // Another device bumps revision and adds a reply before our debounced PUT lands
    pc.preferencesRev++;
    pc.preferences = { ...pc.preferences, quickReplies: ["one", "two", "remote-add"] };
    await until(() => Array.isArray(pc.preferences["quickReplies"]) && (pc.preferences["quickReplies"] as string[]).includes("local-add") && (pc.preferences["quickReplies"] as string[]).includes("remote-add"));
    deepEqual(pc.preferences["quickReplies"], ["one", "two", "remote-add", "local-add"]);

    // Point 8, 13, 15: Terminal shows Scrollback & Pictures (from mac herdr-core) AND herdr window (from own herdr), hides Bar style for Lean bar, and clears followHerdrFocus
    await page.getByRole("link", { name: "Terminal" }).click();
    await see(page.getByRole("combobox", { name: "Scrollback" }));
    await page.getByText("More settings").click();
    await see(page.getByRole("switch", { name: "Show pictures in the terminal" }));
    equal(await page.getByRole("radiogroup", { name: "Bar style" }).count(), 0);
    const herdr = page.getByRole("radiogroup", { name: "herdr window" });
    // what today's follows besides is not offered here
    equal(await herdr.getByRole("radio", { name: "Use alongside" }).getAttribute("aria-checked"), "true");
    await herdr.getByRole("radio", { name: "Separate" }).click();
    equal(await page.evaluate(() => JSON.parse(localStorage.getItem("ovis:settings") ?? "{}").followHerdrFocus), false);

    // Point 4: another window edits ovis:alert-filters, toggling another chip here preserves it
    await page.getByRole("link", { name: "Alerts" }).click();
    await page.evaluate(() => {
      localStorage.setItem("ovis:alert-filters", JSON.stringify({ permission: false }));
      window.dispatchEvent(new StorageEvent("storage", { key: "ovis:alert-filters", newValue: JSON.stringify({ permission: false }) }));
    });
    await page.getByRole("button", { name: "Stopped on an error" }).click();
    const filters = await page.evaluate(() => JSON.parse(localStorage.getItem("ovis:alert-filters") ?? "{}"));
    equal(filters.permission, false);
    equal(filters.error, false);
  } },

  "settings keep edits across two windows, a second device's theme or reply, and watch-only recovery, and save what failed only once somebody tries it again": { size: { width: 1280, height: 860 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    // 60e A & B: PC starts at rev 1 with one imported theme and one quick reply
    const imported1 = { themes: [{ id: "imp1", name: "One" }], dark: "imp1", light: null };
    pc.preferencesRev = 1;
    pc.preferences = { customThemes: imported1, showQuickReplies: true, quickReplies: ["alpha"] };
    pc.put({ ...(pc.entities.get("pc") as Pc), settings: { customThemes: { dark: "imp1", light: null }, showQuickReplies: true, quickReplies: ["alpha"] } });
    await page.addInitScript((custom) => {
      localStorage.setItem("ovis:custom-themes", JSON.stringify(custom));
      localStorage.setItem("ovis:settings", JSON.stringify({ theme: "dark", darkTheme: "codex" }));
    }, imported1);

    await open("/next/settings/appearance");
    await see(page.getByRole("heading", { name: "Appearance", level: 1 }));
    // Wait for initial GET /api/preferences so client caches rev 1 & imported1
    await until(() => pc.came.some((p) => p === "/api/preferences"));

    // 60e A: second device imports imp2 on PC; picking Amber here must NOT delete imp2
    pc.preferencesRev = 2;
    pc.preferences = { ...pc.preferences, customThemes: { themes: [{ id: "imp1", name: "One" }, { id: "imp2", name: "Two" }], dark: "imp1", light: null } };
    await page.getByRole("radiogroup", { name: "Dark theme" }).getByRole("radio", { name: "Amber" }).click();
    await until(() => pc.preferences["darkTheme"] === "amber");
    deepEqual(pc.preferences["customThemes"], { themes: [{ id: "imp1", name: "One" }, { id: "imp2", name: "Two" }], dark: null, light: null });

    // 60e B: second device adds "gamma" and pushes it; removing "gamma" here must NOT bring it back on 409
    await page.getByRole("link", { name: "Chat", exact: true }).click();
    await see(page.getByRole("textbox", { name: "Quick reply 1" }));
    pc.preferencesRev++;
    pc.preferences = { ...pc.preferences, quickReplies: ["alpha", "gamma"] };
    pc.put({ ...(pc.entities.get("pc") as Pc), settings: { ...(pc.entities.get("pc") as Pc).settings, quickReplies: ["alpha", "gamma"] } });
    await see(page.getByRole("textbox", { name: "Quick reply 2" }));
    await page.getByRole("button", { name: "Remove quick reply 2" }).click();
    await until(() => Array.isArray(pc.preferences["quickReplies"]) && (pc.preferences["quickReplies"] as string[]).length === 1);
    deepEqual(pc.preferences["quickReplies"], ["alpha"]);

    // 60e C: two real browser windows — typing in window A while window B receives an older echo does not lose letters
    const other = await page.context().newPage();
    await other.goto(new URL("/next/pane/pay", page.url()).href);
    await see(other.locator("[role=log]"));
    const firstBox = page.getByRole("textbox", { name: "Quick reply 1" });
    await firstBox.fill("hello");
    await until(() => (pc.preferences["quickReplies"] as string[] | undefined)?.[0] === "hello");
    const holdSecond = pc.hold(/\/api\/preferences/);
    await firstBox.fill("hello world");
    // PC echoes older "hello" (from before "hello world"); window B has nothing pending and writes it to storage
    pc.put({ ...(pc.entities.get("pc") as Pc), settings: { ...(pc.entities.get("pc") as Pc).settings, quickReplies: ["hello"] } });
    await until(async () => (await other.evaluate(() => JSON.parse(localStorage.getItem("ovis:settings") ?? "{}").quickReplies?.[0])) === "hello");
    equal(await firstBox.inputValue(), "hello world");
    holdSecond();
    await until(() => (pc.preferences["quickReplies"] as string[] | undefined)?.[0] === "hello world");
    await other.close();

    // 60e F: 403 block clears when PC reconnects writable
    await page.getByRole("link", { name: "Appearance" }).click();
    pc.preferences403 = true;
    await page.getByRole("radiogroup", { name: "Theme", exact: true }).getByRole("radio", { name: "Light" }).click();
    await see(page.getByText("This device can only watch."));
    pc.preferences403 = false;
    pc.off = true; pc.cut();
    await Bun.sleep(200);
    pc.off = false;
    await gone(page.getByText("This device can only watch."));

    pc.preferencesFail = true;
    await page.getByRole("radiogroup", { name: "Theme", exact: true }).getByRole("radio", { name: "Light" }).click();
    await see(page.getByRole("alert"));
    // what was not saved is not saved by itself once the PC is there again: only who chose it knows whether they still want it
    const unsaved = pc.preferences["theme"], reads = pc.came.filter((path) => path === "/api/preferences").length;
    pc.preferencesFail = false;
    pc.off = true; pc.cut();
    await Bun.sleep(200);
    pc.off = false;
    await until(() => pc.came.filter((path) => path === "/api/preferences").length > reads);
    await Bun.sleep(300);
    equal(pc.preferences["theme"], unsaved);
    await page.getByRole("alert").getByRole("button", { name: "Retry" }).click();
    await until(() => pc.preferences["theme"] === "light");
    await gone(page.getByRole("alert"));
  } },

  "settings list their pages in the order and under the headings of today's, on a phone too": { size: { width: 1280, height: 860 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const list = (within: string): Promise<string[]> => page.evaluate((within) => [...document.querySelectorAll(`${within} :is(a, p, h2)`)].map((one) => one.textContent.trim()), within);
    const pages = ["Appearance", "Chat", "Terminal", "Alerts", "Shortcuts", "Agents", "Agents", "Permissions", "Models", "Usage", "Connections", "Runtime", "PCs & devices", "GitHub", "Experimental", "About", "Other settings"];
    await open("/next/settings/chat");
    await see(page.getByRole("heading", { name: "Chat", level: 1 }));
    deepEqual(await list("nav[aria-label=Settings]"), pages);
    await page.setViewportSize({ width: 390, height: 844 });
    await open("/next/settings");
    await see(page.getByRole("heading", { name: "Settings", level: 1 }));
    deepEqual(await list("[role=dialog][aria-label=Settings]"), pages);
  } },

  "the settings lie over a chat or a terminal, which stays as it is, and every way out leads back to what opened them": { size: { width: 1300, height: 900 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.chats.set("pay", talk(...Array.from({ length: 120 }, (_, i) => ({ type: "text" as const, text: `Turn line ${i} with enough words to take space.` }))));
    await open("/next/pane/pay");
    const log = page.locator("[role=log]"), settings = page.getByRole("dialog", { name: "Settings" }), path = (): string => new URL(page.url()).pathname, link = page.locator("a[href='/next/settings']");
    await see(log.getByText("Turn line 119"));
    await box(page).fill("half a message");
    await log.evaluate((el) => { el.scrollTop = getComputedStyle(el).flexDirection === "column-reverse" ? -800 : 800; Object.assign(el, { kept: true }); });
    // what stands around it has its own height once it was in sight
    let place = -1;
    await until(async () => { const was = place; await Bun.sleep(400); place = await leftBelow(log); return place === was; });
    const stays = async (): Promise<void> => {
      equal(await log.evaluate((el) => (el as unknown as { kept?: boolean }).kept), true, "the chat was made anew");
      equal(Math.round(await leftBelow(log)), Math.round(place));
      equal(await box(page).inputValue(), "half a message");
    };
    const opens = async (): Promise<void> => { await link.click(); await see(settings); await see(settings.getByRole("heading", { name: "Appearance", level: 1 })); };
    await opens();
    equal(path(), "/next/settings");
    await stays();
    // in the middle, as large as today's, over all of the page
    await until(async () => (await settings.boundingBox())!.width === 1025);
    const { x, y, width, height } = (await settings.boundingBox())!;
    deepEqual([width, height, Math.abs(x + width / 2 - 650) <= 1, Math.abs(y + height / 2 - 450) <= 1], [1025, 720, true, true]);
    // nobody gets under them, neither with Tab nor with a screen reader
    equal(await log.evaluate((el) => el.closest("[inert]") !== null), true);
    const inside = (): Promise<boolean> => settings.evaluate((el) => el.contains(el.ownerDocument.activeElement));
    await until(inside);
    // at the end it goes over a guard and begins again
    for (let i = 0; i < 40; i++) { await page.keyboard.press("Tab"); await until(inside); }
    const outs: Record<string, () => Promise<unknown>> = { "the button": () => settings.getByRole("button", { name: "Close settings" }).click(), Escape: () => page.keyboard.press("Escape"), "a press beside them": () => page.mouse.click(8, 450), Back: () => page.goBack() };
    for (const [name, out] of Object.entries(outs)) {
      if (!await settings.count()) await opens();
      await settings.getByRole("link", { name: "Chat", exact: true }).click();
      await see(settings.getByRole("heading", { name: "Chat", level: 1 }));
      await out();
      await gone(settings);
      equal(path(), "/next/pane/pay", name);
      await stays();
      await until(() => link.evaluate((link) => link === link.ownerDocument.activeElement));
    }
    // opened by its key, it goes back into the box
    await box(page).focus();
    await page.keyboard.press("Control+Shift+Comma");
    await see(settings);
    // what those keys do to the pane is not for now
    await page.keyboard.press("Control+Shift+J");
    await page.keyboard.press("Escape");
    await gone(settings);
    equal(path(), "/next/pane/pay");
    await until(() => box(page).evaluate((field) => field === field.ownerDocument.activeElement));
    await stays();

    const terminal = pc.terminal("pay");
    await open("/next/pane/pay/terminal");
    const screen = page.locator("section.terminal").first();
    await until(() => terminal.sizes.length > 0);
    await Bun.sleep(500);
    await screen.evaluate((el) => { Object.assign(el, { kept: true }); });
    const before = [terminal.opened, terminal.sizes.join()];
    await opens();
    terminal.print("said meanwhile\r\n");
    await until(async () => (await screen.textContent())!.includes("said meanwhile"));
    await page.keyboard.press("Escape");
    await gone(settings);
    await Bun.sleep(300);
    deepEqual([terminal.opened, terminal.sizes.join()], before);
    equal(await screen.evaluate((el) => (el as unknown as { kept?: boolean }).kept), true);
  } },

  "Escape is first for a field somebody typed into and for an open menu in the settings": { size: { width: 1300, height: 900 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open("/next/pane/pay");
    await see(page.locator("[role=log]"));
    await page.locator("a[href='/next/settings']").click();
    const settings = page.getByRole("dialog", { name: "Settings" }), stays = async (): Promise<void> => { await Bun.sleep(200); equal(await settings.isVisible(), true); equal(new URL(page.url()).pathname.startsWith("/next/settings"), true); };
    await settings.getByRole("combobox", { name: "Language" }).click();
    await see(page.getByRole("option", { name: "English" }));
    await page.keyboard.press("Escape");
    await gone(page.getByRole("option", { name: "English" }));
    await stays();
    // a name half typed is given up, and not kept
    const font = settings.getByRole("textbox", { name: "Chat font", exact: true });
    await font.fill("Half a na");
    await page.keyboard.press("Escape");
    await stays();
    equal(await font.inputValue(), "");
    // what is kept with each letter stays, and the field is left
    await settings.getByRole("link", { name: "Chat", exact: true }).click();
    await settings.getByRole("switch", { name: "Show above the message box" }).click();
    await settings.getByRole("textbox", { name: "Quick reply 1" }).fill("go on");
    await page.keyboard.press("Escape");
    await stays();
    equal(await settings.getByRole("textbox", { name: "Quick reply 1" }).inputValue(), "go on");
    await page.keyboard.press("Escape");
    await gone(settings);
    equal(new URL(page.url()).pathname, "/next/pane/pay");
  } },

  "the settings opened by their address lie over the list, and loaded again over what they were opened from": { size: { width: 1300, height: 900 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const settings = page.getByRole("dialog", { name: "Settings" }), path = (): string => new URL(page.url()).pathname, close = settings.getByRole("button", { name: "Close settings" });
    await open("/next/settings/terminal");
    await see(settings.getByRole("heading", { name: "Terminal", level: 1 }));
    await see(page.locator(".list"));
    await page.keyboard.press("Escape");
    await gone(settings);
    // beside the list a wide window shows what was looked at last
    await until(() => path().startsWith("/next/pane/"));
    await open("/next/pane/export");
    await see(page.locator("[role=log]"));
    await page.locator("a[href='/next/settings']").click();
    await settings.getByRole("link", { name: "About" }).click();
    await see(settings.getByRole("heading", { name: "About", level: 1 }));
    await page.reload();
    await see(settings.getByRole("heading", { name: "About", level: 1 }));
    await see(page.locator("[role=log]"));
    await close.click();
    await gone(settings);
    equal(path(), "/next/pane/export");
    // as today's they have the list beside the page also where the panes are as on a phone
    await page.setViewportSize({ width: 700, height: 844 });
    await open("/next/settings/about");
    await see(settings.getByRole("heading", { name: "About", level: 1 }));
    await see(settings.getByRole("link", { name: "Appearance" }));
    await until(async () => { const { x, y, width, height } = (await settings.boundingBox())!; return x === 16 && width === 668 && y === 62 && height === 720; });
    await page.setViewportSize({ width: 390, height: 844 });
    await open("/next/settings/chat");
    await see(settings.getByRole("heading", { name: "Chat", level: 1 }));
    await see(page.locator(".list"));
    await settings.getByRole("link", { name: "Back to settings" }).click();
    await see(settings.getByRole("heading", { name: "Settings", level: 1 }));
    await close.click();
    await gone(settings);
    equal(path(), "/next/");
  } },

  "the settings stay where the pane under them ends, and lead to the one beside it": { size: { width: 1300, height: 900 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const settings = page.getByRole("dialog", { name: "Settings" }), path = (): string => new URL(page.url()).pathname;
    for (const [pane, out] of [["pay", () => page.keyboard.press("Escape")], ["retry", () => page.goBack()]] as const) {
      await open(`/next/pane/${pane}`);
      await see(page.locator("[role=log]"));
      await page.locator("a[href='/next/settings']").click();
      await see(settings.getByRole("heading", { name: "Appearance", level: 1 }));
      pc.gone(`pane:${pane}`);
      await Bun.sleep(500);
      equal(path(), "/next/settings");
      equal(await settings.evaluate((el) => el.contains(el.ownerDocument.activeElement)), true, "the pane that came took the keyboard");
      await out();
      await gone(settings);
      ok(path().startsWith("/next/pane/") && path() !== `/next/pane/${pane}`, path());
      // it can be used again
      equal(await page.locator("main").evaluate((el) => el.closest("[inert], [aria-hidden=true]")), null);
    }
  } },

  "the settings loaded again after the pane under them ended lead to the one beside it": { size: { width: 1300, height: 900 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const settings = page.getByRole("dialog", { name: "Settings" }), path = (): string => new URL(page.url()).pathname, shows = (group: string): Promise<void> => see(settings.getByRole("heading", { name: group, level: 1 }));
    // on a phone each page of them has a place to go back over, which is from before the pane ended
    const steps = async (): Promise<void> => { await page.goBack(); await shows("Settings"); await page.reload(); await shows("Settings"); await page.goBack(); };
    for (const [pane, width, out] of [["pay", 1300, () => page.keyboard.press("Escape")], ["retry", 390, steps]] as const) {
      await open(`/next/pane/${pane}`);
      await see(page.locator("[role=log]"));
      await page.locator("a[href='/next/settings']").click();
      await shows("Appearance");
      await page.setViewportSize({ width, height: 844 });
      await settings.getByRole("link", { name: "About" }).click();
      await shows("About");
      pc.gone(`pane:${pane}`);
      await Bun.sleep(500);
      await page.reload();
      await shows("About");
      await out();
      await gone(settings);
      ok(path().startsWith("/next/pane/") && path() !== `/next/pane/${pane}`, path());
    }
  } },

  "who opens the settings from the message box and leaves before they have come writes on in it": { size: { width: 1300, height: 900 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    let come = (): void => {};
    const held = new Promise<void>((done) => { come = done; });
    await page.route(/\/settings-dialog-[^/]+\.js$/, async (route) => { await held; await route.continue(); });
    await open("/next/pane/pay");
    const settings = page.getByRole("dialog", { name: "Settings" }), writes = (): Promise<boolean> => box(page).evaluate((field) => field === field.ownerDocument.activeElement), opens = async (): Promise<void> => { await page.keyboard.press("Control+Shift+Comma"); await see(settings); };
    await box(page).focus();
    await opens();
    await page.keyboard.press("Escape");
    await gone(settings);
    await until(writes);
    await page.keyboard.type("and on");
    equal(await box(page).inputValue(), "and on");
    // who waits for them has the keyboard in them
    await opens();
    await box(page).evaluate((field) => { field.addEventListener("focus", () => { Object.assign(field, { taken: true }); }); });
    come();
    await see(settings.getByRole("heading", { name: "Appearance", level: 1 }));
    await until(() => settings.evaluate((el) => el.contains(el.ownerDocument.activeElement)));
    equal(await box(page).evaluate((field) => (field as unknown as { taken?: boolean }).taken), undefined, "the box took the keyboard");
  } },

  "settings let the keyboard reach the themes also with one that only the old Ovis draws, and keep a language that only that one has": { size: { width: 1280, height: 860 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await page.addInitScript(() => { localStorage.setItem("ovis:settings", JSON.stringify({ theme: "dark", darkTheme: "gruvbox", lightTheme: "codex", language: "ja" })); });
    await open("/next/settings/appearance");
    const strip = page.getByRole("radiogroup", { name: "Dark theme" });
    await see(strip);
    equal(await strip.locator('[role="radio"][aria-checked="true"]').count(), 0);
    equal(await strip.locator('[role="radio"][tabindex="0"]').count(), 1);
    await strip.locator('[role="radio"][tabindex="0"]').focus();
    await page.keyboard.press("ArrowRight");
    await see(strip.locator('[role="radio"][aria-checked="true"][tabindex="0"]:focus'));
    await see(page.locator('html[data-palette="charcoal"]'));
    const language = page.getByRole("combobox", { name: "Language" });
    await language.click();
    await see(page.getByRole("option", { name: "한국어" }));
    deepEqual(await page.getByRole("option").allTextContents(), ["System", "English", "한국어"]);
    // Japanese, as today's screens have it, is not offered; this page is in English, and what was chosen there stays, also once another setting was saved
    await see(language.getByText("English"));
    equal(await page.evaluate("JSON.parse(localStorage.getItem('ovis:settings')).language"), "ja");
  } },

  "settings are found by a word of their name or of what they are for, on every page, and the way leads to where they stand": { size: { width: 1280, height: 860 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open("/next/settings/alerts");
    const dialog = page.getByRole("dialog", { name: "Settings" }), field = dialog.getByRole("searchbox", { name: "Search settings" }), found = dialog.getByRole("region", { name: "Search results" });
    const rows = (): Promise<string[]> => found.locator("[data-row]").evaluateAll((all) => all.filter((row) => row.getClientRects().length > 0).map((row) => row.querySelector("span span:not([aria-hidden])")!.textContent!));
    // "vim" stands only in what the row is for, and the row lies in a fold; the words may stand apart, and in any case
    await field.fill("vim CLIPBOARD");
    await see(dialog.getByRole("heading", { name: "Search results", level: 1 }));
    await until(async () => (await rows()).join() === "Clipboard from a pane");
    equal(await dialog.locator("nav [aria-current]").count(), 0);
    // the heading of a group brings all of it
    await field.fill("typography");
    await until(async () => (await rows()).includes("Terminal line height") && (await rows()).includes("File text size"));
    // what the PC tells is found as well
    await field.fill("github pull request");
    await until(async () => (await rows()).join() === "Show pull requests");
    await field.fill("clipboard zebra");
    await see(found.getByText("No settings match."));
    equal((await rows()).length, 0);
    // Escape ends the search first, and then the settings
    await field.press("Escape");
    await see(dialog.getByRole("heading", { name: "Alerts", level: 1 }));
    equal(await field.inputValue(), "");
    await see(dialog.locator("input:focus"));
    await field.fill("clipboard");
    await found.getByRole("link", { name: "Open Terminal" }).click();
    await see(dialog.getByRole("heading", { name: "Terminal", level: 1 }));
    equal(await field.inputValue(), "");
    // the fold it lies in is open, and it is in sight
    const row = dialog.getByRole("switch", { name: "Clipboard from a pane" });
    await see(row);
    await until(() => row.evaluate((one) => { const { top, bottom } = one.getBoundingClientRect(), box = one.closest(".scrolls")!.getBoundingClientRect(); return top >= box.top && bottom <= box.bottom; }));
    await page.keyboard.press("Escape");
    await gone(dialog);
  } },
  "settings on a phone are searched from their list, without a zoom, and Back leads from what was found to the list": { size: { width: 390, height: 844 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open("/next/settings");
    const dialog = page.getByRole("dialog", { name: "Settings" }), field = dialog.getByRole("searchbox", { name: "Search settings" });
    await field.tap();
    ok(await field.evaluate((one) => parseFloat(getComputedStyle(one).fontSize)) >= 16);
    await page.keyboard.type("haptic");
    await gone(dialog.getByRole("link", { name: "Chat", exact: true }));
    await see(dialog.getByText("No settings match."));
    await field.fill("attach files");
    await see(dialog.getByRole("switch", { name: "Attach files button" }));
    equal(await page.evaluate(() => document.activeElement?.getAttribute("type")), "search");
    await dialog.getByRole("link", { name: "Open Terminal" }).tap();
    await see(dialog.getByRole("heading", { name: "Terminal", level: 1 }));
    equal(await field.count(), 0);
    await page.goBack();
    await see(dialog.getByRole("link", { name: "Chat", exact: true }));
    equal(await field.inputValue(), "");
  } },
  "settings say what a row is for to a mouse that rests on it and to a finger that taps it, and take a change back": { size: { width: 1280, height: 860 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    await open("/next/settings/chat");
    const dialog = page.getByRole("dialog", { name: "Settings" }), help = page.getByText("How wide the conversation and the message box may run on a large screen.", { exact: false });
    const says = (): Promise<boolean> => help.evaluateAll((all) => all.some((one) => one.getBoundingClientRect().width > 100));
    equal(await says(), false);
    await dialog.getByText("Chat width").hover();
    await until(says);
    await dialog.getByText("Chat width").click();
    await page.mouse.move(5, 5);
    await until(async () => await help.count() === 1 && await says());
    await dialog.getByRole("radiogroup", { name: "Chat width" }).getByRole("radio", { name: "Wide" }).click();
    const back = dialog.getByRole("button", { name: "Restore defaults: Chat width" });
    await back.click();
    equal(await dialog.getByRole("radiogroup", { name: "Chat width" }).getByRole("radio", { name: "Default" }).getAttribute("aria-checked"), "true");
    await gone(back);
  } },
  "settings on a phone go down to the last row of each page": { size: { width: 390, height: 640 }, async walk({ page, open }) {
    for (const each of ["appearance", "chat", "terminal", "alerts"]) {
      await open(`/next/settings/${each}`);
      const dialog = page.getByRole("dialog", { name: "Settings" }), row = dialog.locator("section").last();
      await see(dialog.locator("section").first());
      for (const fold of await dialog.locator("summary").all()) await fold.tap();
      await see(row);
      // what is cut off below the screen lies in something a finger can move; `overflow: hidden` moves for a script only
      deepEqual(await row.evaluate((last) => {
        let box = last.parentElement;
        while (box && !["auto", "scroll"].includes(getComputedStyle(box).overflowY)) box = box.parentElement;
        if (!box) return "nothing moves";
        box.scrollTop = box.scrollHeight;
        return last.getBoundingClientRect().bottom <= innerHeight + 1;
      }), true, each);
    }
  } },
  "settings on a phone fill the screen without sideways scroll and retry when the chunk fails": { size: { width: 390, height: 844 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.lacks = /settings-dialog-/;
    await open("/next/settings");
    const retry = page.getByRole("button", { name: "Try again" });
    await see(retry);
    pc.lacks = null;
    await retry.tap();
    await see(page.getByRole("heading", { name: "Settings", level: 1 }));
    // Shortcuts is hidden on a touch phone
    equal(await page.getByRole("link", { name: "Shortcuts" }).count(), 0);
    for (const group of ["Appearance", "Chat", "Terminal", "Alerts", "Agents", "Permissions", "Models", "Usage", "Runtime", "Experimental", "About"]) {
      await page.getByRole("link", { name: group }).tap();
      await see(page.getByRole("heading", { name: group, level: 1 }));
      equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true);
      // a phone has no "Fit to screen", and keeps the other two
      if (group === "Terminal") {
        const display = page.getByRole("radiogroup", { name: "Terminal display mode" });
        equal(await display.getByRole("radio").count(), 2);
        await display.getByRole("radio", { name: "Original width" }).tap();
        equal(await display.getByRole("radio", { name: "Original width" }).getAttribute("aria-checked"), "true");
      }
      await page.getByRole("link", { name: "Back to settings" }).tap();
      await see(page.getByRole("heading", { name: "Settings", level: 1 }));
    }
    await page.getByRole("button", { name: "Close settings" }).tap();
    await until(() => !new URL(page.url()).pathname.startsWith("/next/settings"));
  } },

  "a model that is half typed stays while another device saves one for the same agent, and is what is saved": { size: { width: 1280, height: 860 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.preferencesRev = 1;
    const told = (settings: Record<string, unknown>): void => {
      pc.preferences = settings;
      pc.preferencesRev += 1;
      const itself = pc.entities.get("pc");
      if (itself?.kind === "pc") pc.put({ ...itself, settings });
    };
    told({ codexLaunchModel: "", codexLaunchEffort: "" });
    // without a list of models there is a field to write in
    pc.agentModels.set("codex", "not_installed");
    await open("/next/settings/models");
    const model = page.getByRole("textbox", { name: "Codex · Model", exact: true }), effort = page.getByRole("combobox", { name: "Codex · Effort" });
    await model.pressSequentially("gpt-");
    // both come at once, so the model is here when the effort shows
    told({ codexLaunchModel: "other-1", codexLaunchEffort: "high" });
    await until(async () => (await effort.textContent())?.trim() === "high");
    equal(await model.inputValue(), "gpt-");
    const saved = page.waitForResponse((answer) => answer.request().method() === "PUT" && answer.url().endsWith("/api/preferences"));
    await model.pressSequentially("6");
    await model.press("Enter");
    // the answer to that is here too, or the next news would come before it
    await saved;
    equal(pc.preferences["codexLaunchModel"], "gpt-6");
    // nobody types any more: what another device saves shows
    told({ codexLaunchModel: "other-2", codexLaunchEffort: "low" });
    await until(async () => await model.inputValue() === "other-2");
    // the name from before is typed again on purpose, though another device saved one meanwhile
    await model.fill("other-");
    told({ codexLaunchModel: "other-3", codexLaunchEffort: "high" });
    await until(async () => (await effort.textContent())?.trim() === "high");
    await model.fill("other-2");
    const again = page.waitForResponse((answer) => answer.request().method() === "PUT" && answer.url().endsWith("/api/preferences"));
    await model.press("Enter");
    await again;
    equal(pc.preferences["codexLaunchModel"], "other-2");
    equal(await model.inputValue(), "other-2");
    // but who takes back what they typed and leaves has chosen nothing
    await model.fill("other-22");
    await model.fill("other-2");
    told({ codexLaunchModel: "other-4", codexLaunchEffort: "low" });
    await until(async () => (await effort.textContent())?.trim() === "low");
    equal(await model.inputValue(), "other-2");
    await model.blur();
    equal(await model.inputValue(), "other-4");
    equal(pc.preferences["codexLaunchModel"], "other-4");
    // and what somebody gives up is that again
    await model.fill("never");
    await model.press("Escape");
    equal(await model.inputValue(), "other-4");
  } },

  "a field for a model that somebody opens and leaves as it is saves nothing over what another device saved meanwhile": { size: { width: 1280, height: 860 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.preferencesRev = 1;
    const told = (settings: Record<string, unknown>): void => {
      pc.preferences = settings;
      pc.preferencesRev += 1;
      const itself = pc.entities.get("pc");
      if (itself?.kind === "pc") pc.put({ ...itself, settings });
    };
    told({ claudeLaunchModel: "sonnet", claudeLaunchEffort: "" });
    pc.agentModels.set("claude", { models: [{ id: "sonnet", label: "Sonnet", efforts: [{ id: "high", label: "high" }] }], efforts: [{ id: "high", label: "high" }] });
    const puts: string[] = [];
    page.on("request", (request) => { if (request.method() === "PUT" && request.url().endsWith("/api/preferences")) puts.push(request.postData() ?? ""); });
    await open("/next/settings/models");
    const list = page.getByRole("combobox", { name: "Claude Code · Model" }), model = page.getByRole("textbox", { name: "Claude Code · Model", exact: true }), effort = page.getByRole("combobox", { name: "Claude Code · Effort" });
    await list.click();
    await page.getByRole("option", { name: "Custom" }).click();
    await model.focus();
    told({ claudeLaunchModel: "other-1", claudeLaunchEffort: "high" });
    await until(async () => (await effort.textContent())?.trim() === "high");
    await model.press("Enter");
    // what the other device saved stands there, and a change made after it is the first that is sent
    await until(async () => (await list.textContent())?.trim() === "other-1");
    await effort.click();
    await page.getByRole("option", { name: "Default" }).click();
    await until(() => puts.length > 0);
    equal(puts.some((put) => put.includes("LaunchModel")), false);
    equal(pc.preferences["claudeLaunchModel"], "other-1");
  } },

  "settings permissions and models preserve unknown values, never look saved on failure, merge 409 conflicts, and work across watch-only, offline and two windows": { size: { width: 1280, height: 860 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.preferencesRev = 1;
    pc.preferences = {
      claudeLaunchMode: "futureMode",
      codexLaunchMode: "default",
      piApprovals: true,
      agentPermissions: { agy: "strict", omp: "custom-mode", futureAgent: "allow-x" },
      claudeLaunchModel: "future-claude-9",
      claudeLaunchEffort: "turbo",
      agentModels: { agy: { model: "gemini-future", effort: "hyper", futureOption: "keep-me" } },
    };
    pc.put({ ...(pc.entities.get("pc") as Pc), settings: { claudeLaunchMode: "futureMode", codexLaunchMode: "default", agentPermissions: pc.preferences["agentPermissions"], claudeLaunchModel: "future-claude-9", claudeLaunchEffort: "turbo", agentModels: pc.preferences["agentModels"] } });
    pc.catalog = {
      platform: "linux",
      agents: (["claude", "codex", "grok", "agy", "omp", "omo", "pi", "opencode"] as const).map((id) => ({
        id, name: id === "claude" ? "Claude Code" : id === "codex" ? "Codex" : id === "grok" ? "Grok Build" : id === "agy" ? "Antigravity" : id === "omp" ? "Oh My Pi" : id === "omo" ? "OmO" : id === "opencode" ? "OpenCode" : "pi",
        detect: { binaries: [id] }, sign_in: null, install: null, no_install: null, min_version: null,
        state: { installed: id !== "codex", binary: id === "codex" ? null : `/usr/local/bin/${id}`, on_path: id !== "codex", version: id === "codex" ? null : "1.0.0", version_error: null, meets_min_version: true },
      })),
    };
    pc.agentModels.set("claude", { models: [{ id: "claude-sonnet-4-6", label: "Sonnet 4.6", efforts: [{ id: "low", label: "low" }, { id: "high", label: "high" }] }], efforts: [{ id: "low", label: "low" }, { id: "high", label: "high" }] });
    pc.agentModels.set("codex", "not_installed");
    pc.agentModels.set("grok", "signed_out");
    pc.agentModels.set("omp", "fails");

    // Permissions: unknown values are shown verbatim and preserved when editing another agent
    await open("/next/settings/permissions");
    await see(page.getByText(/Applies to new sessions started from Ovis/));
    const claudeSelect = page.getByRole("combobox", { name: "Claude Code" });
    await see(claudeSelect);
    equal((await claudeSelect.textContent())?.trim(), "futureMode");
    equal((await page.getByRole("combobox", { name: "Antigravity · Run without asking" }).textContent())?.trim(), "strict");
    equal((await page.getByRole("combobox", { name: "Oh My Pi" }).textContent())?.trim(), "custom-mode");
    equal((await page.getByRole("combobox", { name: "futureAgent" }).textContent())?.trim(), "allow-x");

    // Failed save (500) immediately rolls back — NEVER looks saved; Discard clears it; Retry saves on recovery
    pc.preferencesFail = true;
    const codexSelect = page.getByRole("combobox", { name: "Codex" });
    await codexSelect.click();
    await page.getByRole("option", { name: "Full access" }).click();
    const alert = page.getByRole("alert");
    await see(alert);
    equal((await codexSelect.textContent())?.trim(), "Agent default");
    equal(await page.evaluate(() => JSON.parse(localStorage.getItem("ovis:settings") ?? "{}").codexLaunchMode), undefined);
    pc.preferencesFail = false;
    await alert.getByRole("button", { name: "Retry" }).click();
    await gone(alert);
    equal((await codexSelect.textContent())?.trim(), "Full access");
    equal(pc.preferences["codexLaunchMode"], "fullAccess");
    // Unknown values untouched on server
    equal(pc.preferences["claudeLaunchMode"], "futureMode");
    deepEqual(pc.preferences["agentPermissions"], { agy: "strict", omp: "custom-mode", futureAgent: "allow-x" });

    // 409 conflict on agentPermissions merges concurrent edits on two different agents
    pc.preferencesRev++;
    pc.preferences = { ...pc.preferences, agentPermissions: { ...(pc.preferences["agentPermissions"] as Record<string, unknown>), grok: "plan" } };
    await page.getByRole("switch", { name: "OpenCode · Run without asking" }).click();
    await until(() => (pc.preferences["agentPermissions"] as Record<string, unknown>)?.["opencode"] === "on");
    deepEqual(pc.preferences["agentPermissions"], { agy: "strict", omp: "custom-mode", futureAgent: "allow-x", grok: "plan", opencode: "on" });

    // Skip confirmations for every agent requires confirmation with exact warning and preserves extra unknown keys
    await page.getByRole("button", { name: /Skip confirmations for every agent/ }).click();
    const dialog = page.getByRole("alertdialog");
    await see(dialog.getByText("Every agent started from Ovis will run commands without asking. Each row's reset puts it back."));
    await dialog.getByRole("button", { name: "Apply" }).click();
    await until(() => pc.preferences["claudeLaunchMode"] === "bypassPermissions" && pc.preferences["piApprovals"] === false);
    equal((pc.preferences["agentPermissions"] as Record<string, unknown>)?.["futureAgent"], "allow-x");

    // Two windows: editing in window A syncs to window B
    const other = await page.context().newPage();
    await other.goto(new URL("/next/settings/permissions", page.url()).href);
    await see(other.getByRole("combobox", { name: "Claude Code" }));
    await claudeSelect.click();
    await page.getByRole("option", { name: "Plan" }).click();
    await until(() => pc.preferences["claudeLaunchMode"] === "plan");
    await until(async () => (await other.getByRole("combobox", { name: "Claude Code" }).textContent())?.trim() === "Plan");
    // and so does whether pi asks
    const pi = { name: "pi · Run without asking" };
    equal(await other.getByRole("switch", pi).getAttribute("aria-checked"), "true");
    await page.getByRole("switch", pi).click();
    await until(() => pc.preferences["piApprovals"] === true);
    await until(async () => (await other.getByRole("switch", pi).getAttribute("aria-checked")) === "false");
    await other.close();

    // Models page: unknown model/effort shown as-is, probe missing notes shown, validation rejects spaces, valid save works
    await page.getByRole("link", { name: "Models" }).click();
    await see(page.getByRole("heading", { name: "Models", level: 1 }));
    equal((await page.getByRole("combobox", { name: "Claude Code · Model" }).textContent())?.trim(), "future-claude-9");
    match((await page.getByRole("combobox", { name: "Claude Code · Effort" }).textContent()) ?? "", /turbo/);
    await see(page.getByText("Not installed"));
    await see(page.getByText("Sign in to Grok Build to see its models"));
    const piModel = page.getByRole("textbox", { name: "pi · Model", exact: true });
    await piModel.fill("bad model");
    await see(page.getByText("One model name, without spaces."));
    await piModel.fill("pi-fast");
    await piModel.press("Enter");
    await until(() => ((pc.preferences["agentModels"] as Record<string, { model?: string }> | undefined)?.["pi"]?.model) === "pi-fast");
    // Unknown agy model & effort untouched
    const agyKept = (): unknown => (pc.preferences["agentModels"] as Record<string, unknown> | undefined)?.["agy"], agyModel = page.getByRole("textbox", { name: "Antigravity · Model", exact: true });
    deepEqual(agyKept(), { model: "gemini-future", effort: "hyper", futureOption: "keep-me" });
    // and so is what else a newer Ovis keeps of an agent whose model is changed or put back
    await agyModel.fill("gemini-4");
    await agyModel.press("Enter");
    await until(() => JSON.stringify(agyKept()).includes("gemini-4"));
    deepEqual(agyKept(), { model: "gemini-4", effort: "hyper", futureOption: "keep-me" });
    // an agent that did not tell its models once is asked again when somebody comes back to the page
    await see(page.getByRole("textbox", { name: "Oh My Pi · Model", exact: true }));
    pc.agentModels.set("omp", { models: [{ id: "omp-big", label: "Big" }], efforts: [] });
    await page.getByRole("link", { name: "Permissions" }).click();
    await see(page.getByRole("heading", { name: "Permissions", level: 1 }));
    await page.getByRole("link", { name: "Models" }).click();
    await page.getByRole("combobox", { name: "Oh My Pi · Model" }).click();
    await see(page.getByRole("option", { name: "Big" }));
    await page.keyboard.press("Escape");

    // PC away shows offline notice and disables controls
    pc.off = true; pc.cut();
    await see(page.getByText(/Cannot reach .* offline/));
    equal(await page.getByRole("combobox", { name: "Claude Code · Model" }).isDisabled(), true);
    pc.off = false;
    await gone(page.getByText(/Cannot reach .* offline/));

    // Watch-only hides skip-all, disables controls, and never probes /api/agents/models
    pc.watch = true;
    await open("/next/settings/permissions");
    await see(page.getByText("This device can only watch."));
    // the pane under the settings asks for its changed files before the page knows that it may only watch
    pc.forbidden = 0;
    equal(await page.getByRole("button", { name: /Skip confirmations for every agent/ }).count(), 0);
    equal(await page.getByRole("combobox", { name: "Claude Code" }).isDisabled(), true);
    await page.getByRole("link", { name: "Models" }).click();
    await see(page.getByRole("heading", { name: "Models", level: 1 }));
    equal(await page.getByRole("combobox", { name: "Claude Code · Model" }).isDisabled(), true);
    equal(pc.forbidden, 0);
  } },

  "what an agent may do without asking is as the PC has it in the settings, whatever a browser kept of it": { size: { width: 1280, height: 860 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.preferences = { theme: "light" };
    await page.addInitScript(() => { if (localStorage.getItem("ovis:settings") === null) localStorage.setItem("ovis:settings", JSON.stringify({ claudeLaunchMode: "bypassPermissions", codexLaunchMode: "fullAccess", agentPermissions: { omp: "yolo" } })); });
    await open("/next/settings/permissions");
    const claude = page.getByRole("combobox", { name: "Claude Code" }), codex = page.getByRole("combobox", { name: "Codex" }), says = async (): Promise<(string | undefined)[]> => [(await claude.textContent())?.trim(), (await codex.textContent())?.trim()];
    await see(claude);
    deepEqual(await says(), ["Agent default", "Agent default"]);
    // what is chosen here is the PC's from then on, and the next agent starts so
    await codex.click();
    await page.getByRole("option", { name: "Read only" }).click();
    await until(() => pc.preferences["codexLaunchMode"] === "readOnly");
    deepEqual(pc.preferences, { theme: "light", codexLaunchMode: "readOnly" });
    deepEqual(await says(), ["Agent default", "Read only"]);
  } },

  "a device that was refused a change of the settings makes one again once the PC lets it, without the connection ever having gone": { size: { width: 1280, height: 860 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.preferences = { theme: "light" };
    await open("/next/settings/appearance");
    const only = page.getByText("This device can only watch."), to = (name: string): Promise<void> => page.getByRole("link", { name, exact: true }).click(), themes = page.getByRole("radiogroup", { name: "Theme", exact: true });
    pc.preferences403 = true;
    await themes.getByRole("radio", { name: "Dark" }).click();
    await see(only);
    await to("Chat");
    await see(page.getByRole("heading", { name: "Chat", level: 1 }));
    await until(() => pc.came.filter((path) => path === "/api/health?scope=bridge").length >= 2);
    await see(only);
    pc.preferences403 = false;
    await to("Appearance");
    await gone(only);
    equal(pc.preferences["theme"], "light");
    await themes.getByRole("radio", { name: "Dark" }).click();
    await until(() => pc.preferences["theme"] === "dark");
    equal(await only.count(), 0);
  } },

  "the settings' page about the agents says that it could not read them, and reads them again for whoever asks": { size: { width: 1280, height: 860 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.catalogFail = true;
    pc.integrationsFail = true;
    await open("/next/settings/agents");
    const main = page.getByRole("dialog", { name: "Settings", exact: true }), again = main.getByRole("button", { name: "Try again" });
    await see(again);
    equal(await main.getByText("Loading…").count(), 0);
    pc.catalogFail = pc.integrationsFail = false;
    await again.click();
    await see(main.getByText("Claude Code"));
    await gone(again);
  } },

  "the settings' page about the agents says of no failure where the PC has no integrations of agents": { async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const failed = page.getByText("Could not read agent integrations.");
    pc.integrationsFail = true;
    await open("/next/settings/agents");
    await see(failed);
    pc.integrationsFail = 404;
    const answered = page.waitForResponse((answer) => answer.url().endsWith("/integrations") && answer.status() === 404);
    await page.reload();
    await (await answered).finished();
    // what the page makes of the answer comes after it
    await Bun.sleep(200);
    await see(page.getByText("Claude Code"));
    equal(await failed.count(), 0);
  } },

  "a switch of the runtime in the settings that the PC did not answer may have been done, as it says there": { size: { width: 1280, height: 860 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.runtimeHealth = runsOn("herdr-core");
    await open("/next/settings/runtime");
    const sure = page.getByRole("alertdialog").getByRole("button", { name: "Switch and restart" });
    await see(page.getByRole("button", { name: "Use this" }));
    await loseOnce(page, "/api/runtime");
    await page.getByRole("button", { name: "Use this" }).click();
    await sure.click();
    await see(page.getByRole("alert").filter({ hasText: "No answer from the PC. It may have been done all the same." }));
    await gone(sure);
    equal(await page.getByText("Restarting Ovis on herdr TUI…").count(), 0);
  } },

  "the settings tell of a restart of the PC on its other runtime until it is back, and not any longer": { size: { width: 1280, height: 860 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.runtimeHealth = runsOn("herdr-core");
    await open("/next/settings/runtime");
    await page.getByRole("button", { name: "Use this" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Switch and restart" }).click();
    const restarts = page.getByText("Restarting Ovis on herdr TUI…");
    await see(restarts);
    pc.off = true; pc.cut();
    await see(page.getByText(/Cannot reach .* offline/));
    await see(restarts);
    // it is back, and does not answer the first time
    pc.runtimeHealth = runsOn("herdr");
    await loseOnce(page, "/api/health");
    pc.off = false;
    await gone(restarts);
    equal(await page.locator("html").getAttribute("data-lost"), "/api/health");
    await see(page.getByText("In use · 0.9.3"));
  } },

  "settings agents, usage, runtime and experimental pages handle right paths, refusals, watch-only and multiple PCs": { size: { width: 1280, height: 860 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, pcs, open }) {
    pc.gone("question:q1");
    const mini = pcs.get("mini")!;
    mini.put({ ...(mini.entities.get("pc") as Pc), runtime: "herdr-core", version: "0.1.24" });
    pc.catalog = {
      platform: "linux",
      agents: [
        { id: "claude", name: "Claude Code", detect: { binaries: ["claude"] }, sign_in: { provider: "claude", in_agent: "/login" }, install: null, no_install: null, min_version: null, state: { installed: true, binary: "/usr/local/bin/claude", on_path: true, version: "2.1.311", version_error: null, meets_min_version: true } },
        { id: "codex", name: "Codex", detect: { binaries: ["codex"] }, sign_in: { provider: "codex", in_agent: null }, install: null, no_install: null, min_version: null, state: { installed: true, binary: "/usr/local/bin/codex", on_path: true, version: "0.163.0", version_error: null, meets_min_version: true } },
        { id: "grok", name: "Grok Build", detect: { binaries: ["grok"] }, sign_in: null, install: { primary: { command: "npm i -g @xai/grok" } }, no_install: null, min_version: null, state: { installed: false, binary: null, on_path: false, version: null, version_error: null, meets_min_version: null } },
      ],
    };
    mini.catalog = { platform: "macos", agents: [{ id: "pi", name: "pi", detect: { binaries: ["pi"] }, sign_in: null, install: null, no_install: null, min_version: null, state: { installed: true, binary: "/opt/homebrew/bin/pi", on_path: true, version: "0.9.1", version_error: null, meets_min_version: true } }] };
    pc.integrations = { integrations: [{ target: "claude", label: "claude", command: "claude", available: true, state: "current" }, { target: "codex", label: "codex", command: "codex", available: true, state: "outdated" }, { target: "gemini", label: "gemini", command: "gemini", available: true, state: "not_installed" }] };
    pc.skills = { app_version: "0.5.19", removed: false, outdated: true, skills: [{ name: "ovis-workspace", copies: [{ place: "agents", path: "~/.agents/skills/ovis-workspace", state: "installed", version: "0.5.18" }] }] };
    pc.statusline = { supported: true, installed: true };
    pc.runtimeHealth = { runtime: "herdr-core", herdr: { version: "0.1.24", runtime: "herdr-core", restore_screen: true }, herdr_core: { version: "0.1.24", session: "default", running: true }, herdr_runtime: { serving: "herdr-core", source: "saved", tui: { installed: true, running: true }, app_installed: true, switch_to: "herdr", locked: null, default_runtime: "herdr-core" } };
    pc.preferences = { showUsage: true, usageCount: "left", usageGlance: "session", usageSort: "manual", usageSource: "removed-pc" };
    pc.put({ ...(pc.entities.get("pc") as Pc), usage: true });

    // Agents: catalog, expandable details, recheck, skills refusal + install, multi-PC switcher
    await open("/next/settings/agents");
    const main = page.getByRole("dialog", { name: "Settings" });
    await see(main.getByText("Claude Code"));
    await main.getByRole("button", { name: /^Claude Code/ }).click();
    await see(main.getByText("/usr/local/bin/claude"));
    await see(main.getByText("Installed"));
    await main.getByRole("button", { name: /^Codex/ }).click();
    await see(main.getByText("herdr integration install codex"));
    await page.getByRole("button", { name: "Check again" }).click();
    await until(() => pc.catalogRechecks >= 1);
    pc.skillsFail = true;
    await page.getByRole("button", { name: "Update to 0.5.19" }).click();
    await see(page.getByRole("alert").filter({ hasText: "skills unwritable" }));
    pc.skillsFail = false;
    await page.getByRole("button", { name: "Update to 0.5.19" }).click();
    await until(() => pc.skillsActions.includes("install"));
    await page.getByRole("group", { name: "PC" }).getByRole("button", { name: "맥미니" }).click();
    await see(page.getByText("0.9.1"));

    // Usage: shared controls, unknown saved source preserved, statusline refusal then off
    await page.getByRole("link", { name: "Usage" }).click();
    await see(page.getByRole("heading", { name: "Usage", level: 1 }));
    equal((await page.getByRole("combobox", { name: "Read usage from" }).textContent())?.trim(), "removed-pc · Offline");
    await page.getByRole("radiogroup", { name: "Limit shown" }).getByRole("radio", { name: "Weekly" }).click();
    await until(() => pc.preferences["usageGlance"] === "week");
    await page.getByRole("radiogroup", { name: "Sort accounts" }).getByRole("radio", { name: "Most left" }).click();
    await until(() => pc.preferences["usageSort"] === "remaining");
    pc.statuslineFail = true;
    await page.getByRole("switch", { name: "Read Claude's limits from its status line" }).click();
    await see(page.getByRole("alert"));
    pc.statuslineFail = false;
    await page.getByRole("switch", { name: "Read Claude's limits from its status line" }).click();
    await until(() => pc.statusline.installed === false);
    // it can be turned on again here, and the PC of these ways takes no more than the real one does
    await page.getByRole("switch", { name: "Read Claude's limits from its status line", checked: false }).click();
    await until(() => pc.statusline.installed);
    deepEqual(await page.evaluate(async () => {
      const ask = async (method: string, body: unknown): Promise<number> => (await fetch("/api/usage/statusline", { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).status;
      return [await ask("PUT", { enabled: false }), await ask("POST", { enabled: false, extra: 1 })];
    }), [405, 400]);
    equal(pc.statusline.installed, true);

    // Runtime: Keep the last screen, other PCs read-only, switch refusal then accepted 202
    await page.getByRole("link", { name: "Runtime" }).click();
    await see(page.getByRole("heading", { name: "Runtime", level: 1 }));
    await see(page.getByText("herdr-core 0.1.24"));
    await page.getByRole("switch", { name: "Keep the last screen" }).click();
    await until(() => pc.preferences["restoreLostScreen"] === true);
    pc.runtimeSwitchRefusal = { status: 409, code: "runtime_locked", message: "this server cannot switch its runtime" };
    await page.getByRole("button", { name: "Use this" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Switch and restart" }).click();
    await see(page.getByRole("alert").filter({ hasText: "this server cannot switch its runtime" }));
    pc.runtimeSwitchRefusal = null;
    await page.getByRole("button", { name: "Use this" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Switch and restart" }).click();
    await see(page.getByText("Restarting Ovis on herdr TUI…"));
    deepEqual(pc.runtimeSwitches, ["herdr"]);

    // Experimental: the 3 host-read toggles and this device's codexDrag, no unread rows, rollback on failure
    await page.getByRole("link", { name: "Experimental" }).click();
    await see(page.getByRole("heading", { name: "Experimental", level: 1 }));
    await see(page.getByRole("switch", { name: "Codex panes: let Codex select and scroll" }));
    const lockSwitch = page.getByRole("switch", { name: "Lock pinned agents" });
    pc.preferencesFail = true;
    await lockSwitch.click();
    await see(page.getByRole("alert"));
    equal(await lockSwitch.getAttribute("aria-checked"), "false");
    pc.preferencesFail = false;
    await page.getByRole("alert").getByRole("button", { name: "Retry" }).click();
    await until(() => pc.preferences["agentLocks"] === true);
    await until(async () => (await lockSwitch.getAttribute("aria-checked")) === "true");
    await gone(page.getByRole("alert"));

    // Watch-only: hides Use this / skills actions and disables Experimental toggles
    pc.watch = true;
    await open("/next/settings/runtime");
    await see(page.getByText("This device can only watch."));
    equal(await page.getByRole("button", { name: "Use this" }).count(), 0);
    await page.getByRole("link", { name: "Experimental" }).click();
    equal(await page.getByRole("switch", { name: "Lock pinned agents" }).isDisabled(), true);
  } },
};

/** The row of an agent below the workspaces. */
/** The orders of the agents are held back until somebody has pressed their button, whose menu is here. */
async function ordersLate(page: Page, pc: ScriptedPc, open: () => Promise<void>, order: string, menu: "menu" | "sheet"): Promise<void> {
  const bring = pc.hold(/\/arrange-.*\.js$/), opened = open(), clock = page.getByRole("button", { name: `Sort agents: ${order}` });
  await clock.click();
  await until(() => page.evaluate<boolean>(`performance.getEntriesByType("resource").some(({ name, responseEnd }) => /\\/assets\\/${menu}-(?!words)/.test(name) && responseEnd > 0)`));
  await until(() => pc.parts.some((path) => /\/arrange-/.test(path)));
  await Bun.sleep(300);
  // nothing opens that is empty. The clock is there from the start; the sign of another order comes with them
  equal(await page.getByRole("menu").or(page.getByRole("dialog", { name: `Sort agents: ${order}` })).count(), 0);
  equal(await clock.locator("svg").count(), order === "Priority" ? 1 : 0);
  const { x, y } = (await clock.boundingBox())!;
  bring();
  await opened;
  const entry = page.getByText("Grouped by workspace", { exact: true });
  await see(entry);
  const { x: left, y: top } = (await page.locator(`[aria-label="Sort agents: ${order}"]`).boundingBox())!;
  deepEqual([left, top], [x, y]);
  await entry.click();
  await see(page.getByRole("button", { name: "Sort agents: Grouped by workspace" }).locator("svg"));
}
const rowOf = (agents: Locator, name: string): Locator => agents.locator("li > div", { hasText: name });
/** The field of the search, while one types into it. */
const search = (page: Page): Locator => page.locator("input[type=search]:focus");
/** The browser goes back in its history once it is let: `ways` has each step that waits. */
const slowBack = (page: Page): Promise<unknown> => page.addInitScript(`window.ways = []; for (const name of ["back", "go"]) { const own = History.prototype[name]; History.prototype[name] = function (...to) { ways.push(() => own.apply(this, to)); }; }
  if (window.Navigation) { const own = Navigation.prototype.traverseTo; Navigation.prototype.traverseTo = function (key) { const committed = new Promise((done) => { ways.push(() => { own.call(this, key).committed.then(done); }); }); return { committed, finished: committed }; }; }`);

/** Goes to `address` as a link here does. What comes back says whether the page answered all the while. */
async function goAndWatch(page: Page, address: string): Promise<() => Promise<void>> {
  await page.evaluate(`window.longest = 0; { let last = performance.now(); setInterval(() => { const now = performance.now(); window.longest = Math.max(window.longest, now - last); last = now; }, 10); const link = Object.assign(document.createElement("a"), { href: ${JSON.stringify(address)} }); document.body.append(link); link.click(); }`);
  return async () => { const longest = await page.evaluate<number>("window.longest"); ok(longest < 3_000, `The page stood still for ${Math.round(longest)} ms`); };
}

/** Opens a pane at rest, and waits until what is there already is no news. */
async function elsewhere(page: Page, open: Way["open"]): Promise<void> {
  await open("/next/pane/count");
  await see(page.getByRole("heading", { name: "재고 세기" }));
}
/** To another pane by its row in the list, and back. */
async function beside(page: Page): Promise<void> {
  await page.locator("a[href$='/pane/count']").first().tap();
  await gone(card(page));
  await page.goBack();
  await see(card(page));
}
/** Presses a key until the page may sound: a press before what sounds is there, as on a busy machine, does nothing. */
const wakes = (page: Page): Promise<void> => until(async () => { await page.keyboard.press("Shift"); return page.evaluate<boolean>("globalThis.woken === true"); });
/** Runs in a page before its own scripts: sounds are on, and what would be played is written down instead. */
function played(): void {
  localStorage.setItem("ovis:settings", JSON.stringify({ alertSound: true, alertDone: "always" }));
  const all: number[] = [], param = { setValueAtTime() {}, exponentialRampToValueAtTime() {} };
  const node = { connect: (next: unknown) => next, gain: param };
  Object.assign(globalThis, { heard: all, AudioContext: class {
    constructor() { Object.assign(globalThis, { woken: true }); }
    state = "running"; get currentTime() { return Date.now() / 1_000; } destination = node;
    async resume() {}
    createGain() { return node; }
    createOscillator() { const tone = { ...node, frequency: { value: 0 }, start() { all.push(tone.frequency.value); }, stop() {} }; return tone; }
  } });
}
const heard = async (...pages: Page[]): Promise<number[]> => (await Promise.all(pages.map((each) => each.evaluate<number[]>("heard")))).flat();
/** A PDF of these objects, the first one its catalog. */
const pdfOf = (objects: readonly string[]): string => `%PDF-1.4\n${objects.map((object, n) => `${n + 1} 0 obj\n${object}\nendobj\n`).join("")}trailer<</Root 1 0 R>>\n%%EOF`;
/** Puts PDFs on the PC, that say they have `count` pages: the first one with what `page` adds to it, the others as `kids` says. */
function pdfsOf(pc: ScriptedPc) {
  const path = (name: string): string => `/home/me/shop/${name}.pdf`, sheet = "<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 400]";
  return {
    sheet, file: (name: string): string => `/next/pane/pay/file/${encodeURIComponent(path(name))}`,
    stream: (more: string, shows: string): string => `<<${more}/Length ${shows.length}>>stream\n${shows}\nendstream`,
    put: (name: string, count: number, kids: string, page: string, ...more: string[]): void => { pc.files.set(path(name), pdfOf(["<</Type/Catalog/Pages 2 0 R>>", `<</Type/Pages/Count ${count}/Kids[3 0 R ${kids}]>>`, `${sheet}${page}>>`, ...more])); },
  };
}
const olderLine = (page: Page): Locator => page.getByRole("status").filter({ hasText: "This page is still the old version" });
/** The page comes into sight, and has heard what its PC says to that. */
async function looksAgain(page: Page): Promise<void> {
  const answer = page.waitForResponse(/\/v1\/notices/);
  await page.evaluate(() => { document.dispatchEvent(new Event("visibilitychange")); });
  await answer;
  await Bun.sleep(300);
}
const note = (page: Page): Locator => page.getByRole("region", { name: "News from other panes" });
/** The agent of `pane` asks something, with the id of the pane and a `?`. */
function asks(pc: ScriptedPc, pane: string, more: Partial<Question> = {}): void {
  pc.change(pane, { status: "blocked", since: Date.now() });
  const { id } = { id: `${pane}?`, ...more };
  pc.gone(...[...pc.entities].flatMap(([key, entity]) => entity.kind === "question" && entity.pane === pane ? [key] : []));
  pc.put({ ...push(id), pane, ...more });
}
/** What an agent asks in words of its own; `push` is what it wants to be allowed. */
const inWords = (more: Partial<Question> = {}): Question => ({ ...push(), text: "Which parts?", about: null, prose: true, options: ["Cart", "Search", "Checkout"].map((label, at) => ({ id: String(at + 1), label, detail: null })), ...more });
const card = (page: Page): Locator => page.getByRole("region", { name: "Question" });
/** The card of a limit, with which the chat of "pay" ends once it is `reached`: its last turn had changed a file. */
function limitOf(page: Page, pc: ScriptedPc) {
  const card = page.getByRole("region", { name: "Usage limit reached" }), button = (name: string): Locator => card.getByRole("button", { name, exact: true });
  const says = async (words: RegExp, ...buttons: string[]): Promise<void> => { await see(card.getByText(words)); await until(async () => JSON.stringify(await card.getByRole("button").allTextContents()) === JSON.stringify(buttons)); };
  const reached = (opens: number | null): void => { pc.another("pay", talk({ type: "user", text: "Mend the login" }, { type: "note", id: "limit", text: "You've hit your 5-hour limit", failed: true, limit: { opens } }, { type: "files", changed: ["src/login.ts"] })); };
  return { card, button, says, reached };
}
const option = (page: Page, nth: number): Locator => card(page).locator(".option").nth(nth - 1);
/** Opens the app as on a device that has looked at nothing yet: a phone begins at its list there, and else in the chat one was in last. */
export async function openList(page: Page, open: Way["open"]): Promise<void> {
  // the page that is left may still write down what it shows
  await page.addInitScript(() => { if (window.name === "anew") { window.name = ""; localStorage.removeItem("ovis:next-viewed"); } });
  await page.evaluate(() => { window.name = "anew"; });
  await open("/next/");
}
export const box = (page: Page): Locator => page.locator(".composer textarea");
/** As if somebody had turned on in today's settings what stands over the message box. */
const offers = (page: Page): Promise<unknown> => page.addInitScript(`localStorage.setItem("ovis:settings", '{"showQuickReplies":true,"suggestionChip":true}')`);
export const see = (what: Locator): Promise<void> => what.first().waitFor({ state: "visible" });
export const gone = (what: Locator): Promise<void> => what.first().waitFor({ state: "hidden" });
/** Who is to work there, chosen from the list of the form of new work. */
export const picks = async (page: Page, agent: string): Promise<void> => { await page.getByRole("combobox", { name: "Agent", exact: true }).click(); await page.getByRole("option", { name: agent, exact: true }).click(); };
const chosenAgent = (page: Page): Promise<string | null> => page.getByRole("combobox", { name: "Agent", exact: true }).textContent();

/** What somebody said each time, and so many answers to it, which begin with its last word. In the end another session wakes the agent: so far the chat reads its newest turn by itself. */
const shed = (...said: [words: string, answers: number][]): Entry[] => talk(...said.flatMap(([words, answers]) => [{ type: "user" as const, text: words }, ...Array.from({ length: answers }, (_, i) => ({ type: "text" as const, text: `${words.split(" ").at(-1)} ${i}. ${"many words ".repeat(20)}` }))]), { type: "note", of: "session", text: "From another" }, ...Array.from({ length: 8 }, (_, i) => ({ type: "text" as const, text: `Woken ${i}. ${"many words ".repeat(20)}` })));
/** A long chat of which only the end is here, with none of one's own messages. `find` goes to one, and a little on from there; `stands`: it was brought to the reader; `breaks`: from now on its PC gives no older entries. */
async function searched(page: Page, pc: ScriptedPc, open: Way["open"], said: [string, number][]) {
  pc.gone("question:q1");
  pc.page = 12;
  pc.another("pay", shed(...said));
  const fetch = pc.fetch.bind(pc), log = page.getByRole("log");
  let isBroken = false;
  pc.fetch = async (request, path, query, behind) => isBroken && path.endsWith("/chat") && query.has("before") ? new Response(null, { status: 502 }) : fetch(request, path, query, behind);
  await open();
  await see(page.getByText("Woken 7."));
  return {
    mine: page.getByRole("button", { name: "To my last message" }), breaks: (): void => { isBroken = true; },
    find: async (words: string): Promise<void> => {
      await page.keyboard.press("ControlOrMeta+Shift+KeyF");
      const field = page.getByRole("combobox", { name: "Search conversation" });
      await field.fill(words);
      await see(page.getByRole("option"));
      await field.press("Enter");
      await gone(field);
      await page.keyboard.press("Escape");
      await until(async () => await page.locator("[data-gap]").count() === 1);
      await log.evaluate((box) => { box.scrollBy(0, 300); });
    },
    stands: async (words: string): Promise<void> => {
      let tops: string[] = [];
      await until(async () => (tops = await log.evaluate((log) => [...log.querySelectorAll(".row")].flatMap((row) => { const own = row.querySelector(".me")?.textContent; return own ? [`${Math.round(row.getBoundingClientRect().top - log.getBoundingClientRect().top)} ${own.slice(0, 14)}`] : []; }))).some((top) => Math.abs(parseInt(top) - 80) < 3 && top.includes(words))).catch(() => { throw new Error(`"${words}" does not stand there: ${tops.join(", ")}`); });
    },
  };
}

/** The chat of an agent at work, whose PC answers for it only after what `reads` was given last, or with that. `times`: how often it was said that it is behind, however short. */
function behind(page: Page, pc: ScriptedPc) {
  pc.gone("question:q1");
  pc.change("pay", { status: "working", since: Date.now() - 600_000 });
  pc.chats.set("pay", talk({ type: "user", text: "Go" }, ...Array.from({ length: 30 }, (_, i) => ({ type: "text" as const, text: `Line ${i}.` }))));
  const fetch = pc.fetch.bind(pc), late = page.locator("[data-late]");
  let first: () => Promise<Response | void> = async () => {}, times = 0;
  pc.fetch = async (request, path, query, behind) => (path.endsWith("/chat") && await first()) || fetch(request, path, query, behind);
  const watched = page.exposeFunction("isLate", () => { times += 1; }).then(() => page.addInitScript(() => {
    new MutationObserver((changes) => { for (const { addedNodes } of changes) for (const node of addedNodes) if (node instanceof Element && (node.matches("[data-late]") || node.querySelector("[data-late]"))) (window as unknown as { isLate(): void }).isLate(); }).observe(document, { subtree: true, childList: true });
  }));
  return { late, watched, times: () => times, reads: (now: typeof first): void => { first = now; }, says: (id: string): void => pc.say("pay", { type: "text", id, at: Date.now(), text: `News ${id}.`, update: true }) };
}

/** Until a screen reader was told this, `times` times. */
const said = (page: Page, words: string, times = 1): Promise<void> => page.locator("[aria-live=polite]").getByText(words, { exact: true }).nth(times - 1).waitFor({ state: "attached" });

/** Until the device has kept the page itself with all of its parts, and what it shows. While parts are missing a blank stands at the end of the kept page (next/client/sw.js). */
async function written(page: Page): Promise<void> {
  await until(() => page.evaluate<boolean>(`caches.open("ovis-next").then((all) => all.match("/next/")).then((kept) => kept?.text()).then((html) => html !== undefined && !html.endsWith(" "))`));
  await Bun.sleep(1_200);
}

/** Where a line is once it stays: the rows around it are drawn as they come into view, which may take a slow machine a while. */
async function rest(line: Locator): Promise<number> {
  const top = async (): Promise<number> => Math.round((await line.boundingBox())!.y);
  // with the font of the screens, which comes behind them, a line ends elsewhere
  await until(() => line.page().evaluate<boolean>(`[...document.fonts].some(({ family, status }) => family.includes("Ovis Sans") && status === "loaded")`));
  let at = NaN;
  await until(async () => { const was = at; at = await top(); await Bun.sleep(300); return was === at && at === await top(); });
  return at;
}

/** A chat of 800 lines with "The cause" in line 312. The first page before the newest is not answered; `held` keeps all of them back until its answer is called. */
async function farUp(page: Page, pc: ScriptedPc, open: Way["open"]) {
  pc.gone("question:q1");
  pc.chats.set("pay", talk(...Array.from({ length: 800 }, (_, i) => ({ type: i % 10 === 0 ? "user" as const : "text" as const, text: `Line ${i}. ${i === 312 ? "The cause of it." : "More words of it. ".repeat(1 + i % 5)}` }))));
  const read = { pages: 0 }, fetch = pc.fetch.bind(pc);
  let gate = Promise.resolve();
  pc.fetch = async (request, path, query, behind) => {
    if (!path.endsWith("/chat") || !query.has("before")) return fetch(request, path, query, behind);
    const first = (read.pages += 1) === 1;
    await gate;
    return first ? new Response(null, { status: 502 }) : fetch(request, path, query, behind);
  };
  await open();
  const line = (i: number): Locator => page.getByText(`Line ${i}.`, { exact: false }).first();
  await see(line(799));
  return {
    read, line,
    held: (): (() => void) => { const { promise, resolve } = Promise.withResolvers<void>(); gate = promise; return resolve; },
    all: async (): Promise<number[]> => (await page.locator(".row").allTextContents()).flatMap((text) => /Line (\d+)\./.exec(text)?.slice(1).map(Number) ?? []),
    holes: (lines: readonly number[]): number => lines.filter((line, i) => i > 0 && line !== lines[i - 1]! + 1).length,
    find: async (): Promise<void> => {
      await page.keyboard.press("ControlOrMeta+Shift+KeyF");
      const field = page.getByRole("combobox", { name: "Search conversation" });
      await field.fill("the cause");
      await see(page.getByRole("option"));
      await field.press("Enter");
      await gone(field);
      await until(() => inView(line(312)));
    },
  };
}

/** Until the device has kept something whose name begins so and that has all these words. */
const holds = (page: Page, key: string, words: string): Promise<void> => until(() => page.evaluate<boolean>(`new Promise((done) => {
  const asked = indexedDB.open("ovis-next");
  asked.onsuccess = () => { const got = asked.result.transaction("kept").objectStore("kept").getAll(IDBKeyRange.bound(${JSON.stringify(key)}, ${JSON.stringify(`${key}\uffff`)})); got.onsuccess = () => { asked.result.close(); done(got.result.some((one) => (one.what ?? one).text === ${JSON.stringify(words)})); }; };
})`));

/** Another tab, which did not know yet that a PC left the list, had a message to that run out of time. */
const expires = (page: Page, request: string, text: string): Promise<unknown> => page.evaluate(`new Promise((done) => { indexedDB.open("ovis-next").onsuccess = ({ target }) => {
  const all = target.result.transaction("kept", "readwrite");
  all.objectStore("kept").put({ request: "${request}", address: "/pc/mini", pane: "flag", made: Date.now() - 660000, what: { kind: "message", text: "${text}", files: [], conversation: null, after: null }, state: "expired", settled: Date.now(), noted: true }, "sent:${request}");
  all.oncomplete = () => { target.result.close(); const tabs = new BroadcastChannel("ovis-next"); tabs.postMessage("sent:${request}"); tabs.close(); done(); };
}; })`);
/** What the device has kept of the messages from here. */
const keptSent = (page: Page): Promise<{ state: string; left?: true }[]> => page.evaluate(`new Promise((done) => { indexedDB.open("ovis-next").onsuccess = ({ target }) => {
  const got = target.result.transaction("kept").objectStore("kept").getAll(IDBKeyRange.bound("sent:", "sent:\uffff"));
  got.onsuccess = () => { target.result.close(); done(got.result.map(({ state, left }) => ({ state, left }))); };
}; })`);
/** Another tab writes this of the message with these words, and no tab has heard of it yet. */
const changes = (on: Page, words: string, how: { state: string; settled: number }): Promise<unknown> => on.evaluate(`new Promise((done) => { indexedDB.open("ovis-next").onsuccess = ({ target }) => {
  const all = target.result.transaction("kept", "readwrite"), store = all.objectStore("kept"), got = store.getAll(IDBKeyRange.bound("sent:", "sent:\uffff"));
  got.onsuccess = () => { for (const one of got.result) if (one.what.text === ${JSON.stringify(words)}) store.put({ ...one, ...${JSON.stringify(how)} }, "sent:" + one.request); };
  all.oncomplete = () => { target.result.close(); done(); };
}; })`);
/** What becomes of each message at this PC from then on: it is not reached, it types and its answer never comes, or all goes as always. */
function withMessages(pc: ScriptedPc): (now: "away" | "silent" | "usual") => void {
  const fetch = pc.fetch.bind(pc);
  let does = "usual";
  pc.fetch = async (request, path, query, behind) => {
    if (!path.endsWith("/message")) return fetch(request, path, query, behind);
    if (does === "away") return new Response(null, { status: 503 });
    const answer = await fetch(request, path, query, behind);
    if (does === "silent") await new Promise<void>((done) => { request.signal.addEventListener("abort", () => done(), { once: true }); });
    return answer;
  };
  return (now) => { does = now; };
}

/** What the device has kept of a chat: its end, or by "chat:|pay|left" the part that somebody left further up. */
const keptOf = (page: Page, key = "chat:|pay"): Promise<{ id: string }[]> => page.evaluate((key) => new Promise<{ id: string }[]>((done) => {
  indexedDB.open("ovis-next").onsuccess = ({ target }) => {
    const db = (target as IDBOpenDBRequest).result, got = db.transaction("kept").objectStore("kept").get(key);
    got.onsuccess = () => { db.close(); done(got.result?.view?.entries ?? []); };
  };
}), key);

/** Tells what came into a part of the page that is read by itself, as screen readers find it. */
async function listens(page: Page): Promise<() => Promise<string[]>> {
  await page.addInitScript(`window.heard = []; new MutationObserver((all) => { for (const { target, addedNodes } of all) {
    const at = target.nodeType === 1 ? target : target.parentElement, live = at?.closest("[aria-live], [role=log], [role=status], [role=alert]");
    if (live && live.getAttribute("aria-live") !== "off") heard.push(...addedNodes.length ? [...addedNodes].map((one) => one.textContent) : [target.textContent]);
  } }).observe(document, { subtree: true, childList: true, characterData: true })`);
  return async () => (await page.evaluate("heard.splice(0)") as string[]).filter(Boolean);
}

/** Asked later, by how much what stood in the middle of a chat went down from each frame to the next since. */
async function watched(page: Page): Promise<() => Promise<number[]>> {
  await page.evaluate(() => {
    const box = document.querySelector(".scroller")!, went: number[] = (window as unknown as { went: number[] }).went = [], middle = box.getBoundingClientRect().top + box.clientHeight / 2;
    let row: Element | undefined, top = 0;
    const look = (): void => {
      if (row?.isConnected) went.push(row.getBoundingClientRect().top - top);
      row = Array.from(box.querySelectorAll(".row")).find((row) => row.getBoundingClientRect().bottom > middle);
      top = row?.getBoundingClientRect().top ?? 0;
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
  return () => page.evaluate(() => (window as unknown as { went: number[] }).went.map(Math.round));
}

/** What is marked as found, and whether it is seen: below the bar of the search, above what lies over the end of the chat, and at no side out of it. */
const marked = (page: Page): Promise<[words: string, seen: boolean][]> => page.evaluate(`(() => { const box = document.querySelector("[role=log]").getBoundingClientRect(); return [...CSS.highlights.get("found")].map((place) => { const at = place.getBoundingClientRect(); return [place.toString().replace(/\\s+/g, " "), at.height > 0 && at.top > box.top + 60 && at.bottom < box.bottom - 50 && at.left >= box.left && at.right <= box.right]; }); })()`);

/** How much of a chat is left below what is seen: its box hangs on its end, but in Chrome. In WebKit it can stand a pixel further on than that. */
export const leftBelow = (log: Locator): Promise<number> => log.evaluate((box) => Math.max(0, Math.round(getComputedStyle(box).flexDirection === "column-reverse" ? -box.scrollTop : box.scrollHeight - box.clientHeight - box.scrollTop)));
/** Scrolls there as the page itself can: Playwright's own way does nothing in WebKit's `column-reverse`. */
export const show = (what: Locator): Promise<void> => what.evaluate((element) => { element.scrollIntoView({ block: "center" }); });

/** A card takes no press until it has been there long enough to be read, which a slow machine counts from later on. */
async function ready(what: Locator): Promise<void> {
  await see(what);
  await until(async () => await what.getAttribute("aria-disabled") !== "true");
}

/** Taps once the card has been there long enough to be read: it counts that from the second picture on, which a slow machine draws late. */
export async function tap(what: Locator): Promise<void> {
  await see(what);
  await what.evaluate(() => new Promise<void>((done) => { requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 650))); }));
  await ready(what);
  await what.tap();
}

/** What is to be read of each file: its name, without its sign and the folder that is there for a copy. */
const bare = (files: Locator): Promise<string[]> => files.locator(".name").allTextContents();

/** What asks a page how large it draws a JPEG. */
const sizeOf = (jpeg: Buffer): string => `createImageBitmap(new Blob([Uint8Array.from(atob("${jpeg.toString("base64")}"), (sign) => sign.charCodeAt(0))], { type: "image/jpeg" })).then(({ width, height }) => width + " x " + height)`;
/** In a page: files that cannot be read, by their name: `gone`, never, as `asleep`, or not before `wake()`, as each `slow` one. */
export const sleepy = `{ const { arrayBuffer } = Blob.prototype, woken = new Set(), asleep = []; window.wake = () => { for (const { name, go } of asleep.splice(0)) { woken.add(name); go(); } };
  Blob.prototype.arrayBuffer = function () { const { name = "" } = this, read = () => arrayBuffer.call(this); return name.startsWith("gone") ? Promise.reject(new Error("gone")) : name.startsWith("asleep") ? new Promise(() => {}) : name.startsWith("slow") && !woken.has(name) ? new Promise((done) => asleep.push({ name, go: () => done(read()) })) : read(); }; }`;
/** One transaction that goes on and on: whatever the store is asked after it waits, as after the copy of a file whose app sleeps. Until `letsGo`. An empty page does so without anything of Ovis in it. */
const blocks = async (on: Page): Promise<unknown> => (on.url() === "about:blank" && await on.goto(new URL("/v1/load", on.context().pages()[0]!.url()).href), on.evaluate(`new Promise((begun) => { ends = false; indexedDB.open("ovis-next").onsuccess = ({ target }) => {
  const all = target.result.transaction("kept", "readwrite").objectStore("kept"), more = () => { begun(); if (!ends) all.get("none").onsuccess = more; };
  more();
}; })`)), letsGo = (on: Page): Promise<unknown> => on.evaluate("ends = true");
async function write(page: Page, text: string): Promise<void> {
  await box(page).fill(text);
  await page.getByRole("button", { name: "Send", exact: true }).tap();
}

/** For 10 s, as the browser looks for what is to be pressed or seen: a busy machine stands still for some of them. */
export async function until(done: () => boolean | Promise<boolean>): Promise<void> {
  for (let i = 0; i < 200; i++) { if (await done()) return; await Bun.sleep(50); }
  throw new Error(`Never came true: ${done.toString()}`);
}

async function inView(what: Locator): Promise<boolean> {
  const size = what.page().viewportSize()!, place = await what.boundingBox();
  return place !== null && place.y >= 0 && place.y + place.height <= size.height;
}
