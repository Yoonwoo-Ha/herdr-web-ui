import { deepEqual, equal, match, ok } from "node:assert/strict";
import type { Locator, Page } from "playwright-core";
import type { Way } from "./run.ts";
import type { Pane, Workspace } from "../../../packages/wire/v1.ts";
import { talk } from "./shop.ts";
import { held } from "./ways.menus.ts";
import { gone, see, tap, until, type Ways } from "./ways.ts";

/** What a person does with one file: reads a long one, goes to a heading in it, takes a picture along. */
const SHOP = "/home/me/shop", PC = { size: { width: 1280, height: 800 }, device: { platform: "Linux x86_64", touch: 0 } } as const;
const part = (i: number): string => `## Part ${i}\n\nWords with \`src/a.ts:${i}\` and **strong** ones, [a link](docs/b.md).\n\n- one\n- two\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n`;
const parts = (count: number): string => Array.from({ length: count }, (_, i) => part(i)).join("");
/** The end of a long text comes last of all, and late where the machine has much else to do: it is drawn when nothing else is. */
const DRAWN_MS = 30_000, drawn = (last: Locator): Promise<void> => last.waitFor({ timeout: DRAWN_MS });
/** Writes down how many blocks came to the text in each turn of the page. */
const watched = "{ let there = 0; window.turns = []; new MutationObserver(() => { const now = document.querySelectorAll('article > .some > *').length; if (now > there) window.turns.push(now - there); there = now; }).observe(document, { childList: true, subtree: true }); }";
const top = (page: Page, name: string): Promise<number> => page.locator("article").getByRole("heading", { name, exact: true }).evaluate((heading) => { const one = heading as unknown as Element; return one.getBoundingClientRect().top - one.closest("article")!.parentElement!.getBoundingClientRect().top; });

/** Two pictures in tabs beside a pane, of which the first is opened, and what is done with these. */
const pictures = async ({ page, pc, open }: Way): Promise<{ box: Locator; tab: (name: string) => Promise<void>; goes: (name: string) => Promise<void> }> => {
  for (const name of ["a", "b"]) pc.files.set(`${SHOP}/${name}.svg`, '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><rect width="200" height="100" fill="teal"/></svg>');
  const box = page.locator("[data-box]:not([hidden])");
  await open("/pane/pay/file/a.svg");
  await see(box.getByRole("img", { name: "a.svg" }));
  return {
    box, tab: (name) => box.getByRole("navigation", { name: "Open files" }).getByRole("button", { name, exact: true }).click(),
    goes: (name) => page.evaluate((to) => { history.pushState(null, "", to); dispatchEvent(new PopStateEvent("popstate")); }, `/pane/pay/file/${name}`),
  };
};
/**
 * Two fingers that go `far` to the side on a trackpad, and wait for no answer. A busy page may take some of their turns for a swipe of its own, which leads on as well:
 * so they go to an end. And over less than half of what they are on it may have seen too little of them once they have left. It gets the first turn by itself, and
 * may get all others as one, of which 700 count.
 */
const swipe = async (page: Page, far: number): Promise<void> => { await Promise.all([.3, .25, .2, .15, .07, .03].map((part) => page.mouse.wheel(far * part, 0))); };
/** What they moved stands again. */
const rests = (page: Page): Promise<void> => until(async () => await page.locator("[data-way], [data-moves], [data-card][style*=translate]").count() === 0);

const contents = async ({ page, pc, open }: Way): Promise<void> => {
  pc.files.set(`${SHOP}/plan.md`, `<p align="center">A plan</p>\n\n# <img src="logo.svg" alt=""> The \`plan\` & more <name>\n\n## Use <time> or <b>not</b>\n\n> ## Not one of them\n\n${parts(100)}<details><summary>Folded</summary>\n\n### Part 7\n\nThe end.\n\n</details>\n\nBehind it.\n`);
  pc.files.set(`${SHOP}/note.md`, "# Alone\n\nWords.");
  await open("/pane/pay/file/plan.md");
  const button = page.getByRole("button", { name: "Contents" }), row = page.getByRole("menu").or(page.getByRole("dialog"));
  await see(page.locator("article").getByRole("heading", { name: "Use <time> or not" }));
  await button.click();
  await see(row.getByText("The plan & more <name>", { exact: true }));
  equal(await row.getByText("Not one of them").count(), 0);
  // as the page has it: a tag that nothing closes stands there as it was written
  await see(row.getByText("Use <time> or not", { exact: true }));
  await row.getByText("Part 90", { exact: true }).click();
  await until(async () => { const at = await top(page, "Part 90"); return at >= 0 && at < 60; });
  await gone(row);
  // of two with one name each leads to its own
  await button.click();
  await row.getByText("Part 7", { exact: true }).last().click();
  await see(page.getByText("The end."));
  await until(() => page.getByText("The end.").evaluate((end) => { const { bottom } = (end as unknown as Element).getBoundingClientRect(); return bottom <= innerHeight; }));
  // a phone's back closes the list, and the file stays; a mouse has no such step
  await button.click();
  await see(row.getByText("Part 3", { exact: true }));
  if (page.viewportSize()!.width < 768) await page.goBack(); else await page.keyboard.press("Escape");
  await gone(row);
  await see(page.getByText("The end."));
  // its source has none, nor has a file with one heading
  await page.getByRole("button", { name: "Source" }).click();
  equal(await button.count(), 0);
  await open("/pane/pay/file/note.md");
  await see(page.getByRole("heading", { name: "Alone" }));
  equal(await button.count(), 0);
};

export const FILE_WAYS: Ways = {
  "reading a folder again updates sizes even when the names stay the same (#8997)": { async walk({ page, pc, open }) {
    const path = `${SHOP}/growing.txt`, size = page.getByRole("link", { name: /growing\.txt/ }).locator("small");
    pc.files.set(path, "abc");
    await open(`/pane/pay/file/${encodeURIComponent(SHOP)}`);
    await see(size.filter({ hasText: /^3 B$/ }));
    for (const [text, bytes] of [["x".repeat(3072), "3 KB"], ["", "0 B"]] as const) {
      pc.files.set(path, text);
      await page.getByRole("button", { name: "More", exact: true }).last().tap();
      await tap(page.getByRole("button", { name: "Read the list again", exact: true }));
      await until(async () => await size.innerText() === bytes);
    }
  } },

  "a link in a Markdown file opens and saves the named file even with an encoded line suffix or ampersand (#8997)": { async walk({ page, pc, open }) {
    for (const [href, file, other] of [["report.txt%23L2", "report.txt#L2", "report.txt"], ["log%3A2026", "log:2026", "log"], ["A&amp;B.txt", "A&B.txt", "A&amp;B.txt"]] as const) {
      const path = `${SHOP}/docs/${file}`, beside = `${SHOP}/docs/${other}`;
      pc.files.set(`${SHOP}/docs/index.md`, `[Read document](${href})`);
      pc.files.set(path, "The intended text");
      pc.files.set(beside, "Other text");
      await open("/pane/pay/file/docs%2Findex.md");
      await page.getByRole("link", { name: "Read document" }).tap();
      await page.getByRole("button", { name: "Edit", exact: true }).tap();
      const field = page.getByRole("textbox", { name: file, exact: true });
      equal(await field.inputValue(), "The intended text");
      await field.fill("Saved");
      await page.getByRole("button", { name: "Save", exact: true }).tap();
      await see(page.getByRole("button", { name: "Edit", exact: true }));
      deepEqual([pc.files.get(path), pc.files.get(beside)], ["Saved", "Other text"]);
    }
  } },

  "a link to a file in a tab of its own opens a page with it, whose links stay there and whose way back is the pane it belongs to": { async walk({ page, pc, open }) {
    pc.files.set(`${SHOP}/docs/a.md`, "# Guide\n\nSee [the next one](b.md) and [the code](../src/shop/app.ts#L2).");
    pc.files.set(`${SHOP}/docs/b.md`, "# Second");
    pc.files.set(`${SHOP}/src/shop/app.ts`, "one\ntwo\nthree\n");
    const path = (): string => decodeURIComponent(new URL(page.url()).pathname), title = (name: string): Promise<void> => see(page.locator("[data-title]").getByText(name, { exact: true }));
    await open(`/?read=${encodeURIComponent(`${SHOP}/docs/a.md`)}&machine=local`);
    await title("a.md");
    await see(page.getByRole("heading", { name: "Guide" }));
    equal(path(), `/file/${SHOP}/docs/a.md`);
    await until(async () => /(?:^|\) )a\.md · Ovis$/.test(await page.title()));
    await page.getByRole("link", { name: "the next one" }).click();
    await see(page.getByRole("heading", { name: "Second" }));
    ok(path().startsWith(`/file/${SHOP}/docs/b.md`));
    await page.goBack();
    await see(page.getByRole("heading", { name: "Guide" }));
    // with a line, and loaded again
    await open(`/?read=${encodeURIComponent(`${SHOP}/src/shop/app.ts#L2`)}&machine=local`);
    await see(page.getByText("three"));
    await page.reload();
    await title("app.ts");
    await page.getByRole("link", { name: "Back", exact: true }).click();
    await until(() => /^\/pane\/[^/]+(?:\/terminal)?$/.test(path()));
    const { folder } = pc.entities.get(`pane:${path().split("/")[2]!}`) as Pane;
    ok(`${SHOP}/`.startsWith(`${folder}/`), folder);
    // a link to a file of another folder leads back from there to the pane of that one
    const [far, near] = [...pc.entities.values()].filter((one): one is Pane => one.kind === "pane");
    pc.change(far!.id, { folder: "/srv/far" });
    pc.change(near!.id, { folder: SHOP });
    pc.files.set("/srv/far/there.md", "# Far\n\n[home](/home/me/shop/docs/b.md)");
    await open("/?read=%2Fsrv%2Ffar%2Fthere.md&machine=local");
    const leads = (): Promise<string | null> => page.getByRole("link", { name: "Back", exact: true }).getAttribute("href");
    await see(page.getByRole("heading", { name: "Far" }));
    ok((await leads())!.startsWith(`/pane/${encodeURIComponent(far!.id)}`));
    // that one is asked for through a pane of its own folder, in which it can be edited
    const [asked] = await Promise.all([page.waitForRequest((request) => request.url().includes("/v1/files?") && request.url().includes("b.md")), page.getByRole("link", { name: "home" }).click()]);
    equal((pc.entities.get(`pane:${new URL(asked.url()).searchParams.get("pane")}`) as Pane).folder, SHOP);
    await see(page.getByRole("heading", { name: "Second" }));
    // one that is not there says so
    await open("/?read=%2Fnowhere%2Fa.md&machine=local");
    await see(page.getByText("There is no such file."));
    // and without a pane that PC still gives it
    for (const { panes } of [...pc.entities.values()].filter((one): one is Workspace => one.kind === "workspace")) for (const pane of panes) pc.gone(`pane:${pane}`);
    await open(`/?read=${encodeURIComponent(`${SHOP}/docs/b.md`)}&machine=local`);
    await see(page.getByRole("heading", { name: "Second" }));
  } },
  "a file with many headings has a list of them, and a press goes there": { size: { width: 360, height: 780 }, walk: contents },
  "a file with many headings has a list of them, and a press goes there, also on a PC": { ...PC, walk: contents },
  "the documents come with the one that was written last first, and say when": { size: { width: 1280, height: 800 }, async walk({ page, pc, open }) {
    for (const [name, ago] of [["docs/a-plan.md", 3 * 86_400_000], ["docs/report.md", 10 * 60_000], ["docs/z.md", 0]] as const) { pc.files.set(`${SHOP}/${name}`, "# One"); pc.written.set(`${SHOP}/${name}`, Date.now() - ago); }
    await open("/pane/pay/terminal");
    await open(`/pane/pay/file/${encodeURIComponent(SHOP)}`);
    const box = page.locator("[data-box]"), rows = box.locator("li a").filter({ hasText: /^(?:z|report|a-plan)\.md/ });
    await box.getByRole("button", { name: "Documents", exact: true }).click();
    await until(async () => JSON.stringify((await rows.allInnerTexts()).map((row) => row.split("\n")[0])) === JSON.stringify(["z.md", "report.md", "a-plan.md"]));
    // a long name leaves room for it, on a phone too
    pc.files.set(`${SHOP}/docs/${"long-".repeat(20)}.md`, "# One");
    await page.setViewportSize({ width: 360, height: 780 });
    await open(`/pane/pay/file/${encodeURIComponent(SHOP)}`);
    await page.getByRole("button", { name: "Documents", exact: true }).click();
    await see(page.locator("li a", { hasText: "long-" }));
    for (const time of await page.locator("li time").all()) { const at = (await time.boundingBox())!; ok(at.x + at.width <= 360, `a time ends at ${at.x + at.width}`); }
    await page.setViewportSize({ width: 1280, height: 800 });
    await open(`/pane/pay/file/${encodeURIComponent(SHOP)}`);
    await box.getByRole("button", { name: "Documents", exact: true }).click();
    await see(box.locator("time").first());
    ok(/10m/.test(await rows.nth(1).innerText()) && /3d/.test(await rows.nth(2).innerText()), (await rows.allInnerTexts()).join(" | "));
  } },
  "a document opens to be read in a tab of its own, and as it was written by its other row": { size: { width: 1280, height: 800 }, async walk({ page, pc, open }) {
    pc.files.set(`${SHOP}/docs/a.md`, "# Guide\n\nWords");
    await open(`/pane/pay/file/${encodeURIComponent(`${SHOP}/docs/a.md`)}`);
    const box = page.locator("[data-box]"), press = async (name: string): Promise<Page> => { await box.getByRole("button", { name: "More" }).click(); const [tab] = await Promise.all([page.context().waitForEvent("page"), page.getByText(name, { exact: true }).click()]); return tab; };
    await see(box.getByRole("heading", { name: "Guide" }));
    const own = await press("Open in a tab of its own");
    await see(own.getByRole("heading", { name: "Guide" }));
    equal(decodeURIComponent(new URL(own.url()).pathname), `/file/${SHOP}/docs/a.md`);
    await own.close();
    const raw = await press("Open raw file");
    await until(async () => (await raw.locator("body").innerText()).startsWith("# Guide"));
    await raw.close();
    // one that is too long to be read here has both rows still
    pc.files.set(`${SHOP}/docs/long.md`, "words of it\n".repeat(30_000));
    await open(`/pane/pay/file/${encodeURIComponent(`${SHOP}/docs/long.md`)}`);
    await see(box.getByText("words of it").first());
    const long = await press("Open in a tab of its own");
    await until(() => decodeURIComponent(new URL(long.url()).pathname) === `/file/${SHOP}/docs/long.md`);
    await long.close();
    await (await press("Open raw file")).close();
  } },
  "the app that somebody installed copies the link to any file, where a tab would be another window": { size: { width: 1280, height: 800 }, async walk({ page, pc, open }) {
    pc.files.set(`${SHOP}/docs/a.md`, "# Guide");
    pc.files.set(`${SHOP}/logo.svg`, '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"/>');
    await page.addInitScript(() => {
      const real = matchMedia.bind(globalThis);
      globalThis.matchMedia = (query) => query === "(display-mode: tabbed)" ? Object.defineProperty(real(query), "matches", { value: true }) : real(query);
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => { (globalThis as { took?: string }).took = text; } } });
    });
    const box = page.locator("[data-box]:not([hidden])");
    // Ovis cannot show it
    pc.files.set(`${SHOP}/shop.zip`, "PK");
    for (const name of ["docs/a.md", "logo.svg", "shop.zip"]) {
      await open(`/pane/pay/file/${encodeURIComponent(`${SHOP}/${name}`)}`);
      await see(name.endsWith(".md") ? box.getByRole("heading", { name: "Guide" }) : name.endsWith(".svg") ? box.getByRole("img", { name: "logo.svg" }) : box.getByText("Ovis cannot show this file."));
      await box.getByRole("button", { name: "More" }).click();
      equal(await page.getByText("Open in a tab of its own", { exact: true }).count(), 0);
      await page.getByText("Copy link", { exact: true }).click();
      await until(async () => await page.evaluate(() => (globalThis as { took?: string }).took) === `${new URL(page.url()).origin}/file/${encodeURIComponent(`${SHOP}/${name}`)}`);
    }
  } },
  "a file goes on the whole page and back beside its pane, and opens there where somebody chose that": { size: { width: 1280, height: 800 }, async walk({ page, pc, open }) {
    pc.files.set(`${SHOP}/docs/a.md`, "# Guide\n\nSee [the next one](b.md).");
    pc.files.set(`${SHOP}/docs/b.md`, "# Second");
    const box = page.locator("[data-box]"), path = (): string => decodeURIComponent(new URL(page.url()).pathname);
    await open(`/pane/pay/file/${encodeURIComponent(`${SHOP}/docs/a.md`)}`);
    await box.getByRole("button", { name: "More" }).click();
    await page.getByText("Show on the whole page", { exact: true }).click();
    await until(() => path() === `/file/${SHOP}/docs/a.md`);
    await see(page.getByRole("heading", { name: "Guide" }));
    equal(await box.count(), 0);
    await page.goBack();
    // where a box is as narrow as may be its cross is in reach still
    await page.setViewportSize({ width: 900, height: 700 });
    await see(box.getByRole("heading", { name: "Guide" }));
    const cross = (await box.getByRole("button", { name: "Close", exact: true }).boundingBox())!;
    ok(cross.x + cross.width <= 900, `the cross ends at ${cross.x + cross.width}`);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goForward();
    await see(page.getByRole("heading", { name: "Guide" }));
    await page.getByRole("button", { name: "Show beside the pane" }).click();
    await see(box.getByRole("heading", { name: "Guide" }));
    // others work in that folder too: it is the one that was in front before
    ok(path().startsWith("/pane/pay"), path());
    // what the old client wrote for everybody is no choice, its own key is
    await page.evaluate(() => { localStorage.setItem("ovis:settings", JSON.stringify({ ...JSON.parse(localStorage.getItem("ovis:settings") ?? "{}"), fileOpen: "popup" })); });
    await page.reload();
    await box.getByRole("link", { name: "the next one" }).click();
    await see(box.getByRole("heading", { name: "Second" }));
    await open("/settings/chat?at=file-viewer");
    await page.getByRole("radio", { name: "On the whole page" }).or(page.getByRole("button", { name: "On the whole page" })).first().click();
    equal(await page.evaluate(() => localStorage.getItem("ovis:file-open")), '"popup"');
    await open(`/pane/pay/file/${encodeURIComponent(`${SHOP}/docs/a.md`)}`);
    await until(() => path() === `/file/${SHOP}/docs/a.md`);
    await page.getByRole("link", { name: "the next one" }).click();
    await until(() => path().startsWith(`/file/${SHOP}/docs/b.md`));
  } },
  "the header folder link toggles the visible folder and brings it back from behind a file": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.files.set(`${SHOP}/guide.md`, "# Guide");
    await open("/pane/pay/chat");
    const files = page.getByRole("link", { name: "Files", exact: true }), box = page.locator("[data-box]:not([hidden])");
    const guide = box.getByRole("link", { name: "guide.md" }), heading = box.getByRole("heading", { name: "Guide", exact: true });
    await files.click();
    await see(guide);
    await files.click();
    await gone(box);
    await files.click();
    await guide.click();
    await see(heading);
    await files.click();
    await see(guide);
    await files.click();
    await see(heading);
  } },
  "whoever closes with the keys what they opened beside a chat goes on where they opened it, at a link or at the button of a menu, and at the tab in its place where that is gone": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.files.set(`${SHOP}/README.md`, "# Read me");
    pc.files.set(`${SHOP}/plan.md`, "# A plan");
    pc.chats.set("pay", talk({ type: "user", text: "Where?" }, { type: "text", text: "In [README.md](README.md), and in [plan.md](plan.md)." }));
    await open("/pane/pay/chat");
    const has = (on: Locator): Promise<void> => until(() => on.evaluate((one) => one === document.activeElement)), files = page.getByRole("navigation", { name: "Open files" });
    const link = (name: string): Locator => page.getByRole("log").getByRole("link", { name }), title = (name: string): Locator => files.getByRole("button", { name, exact: true }), closes = async (): Promise<void> => { await files.getByRole("button", { name: "Close", exact: true }).press("Enter"); };
    await link("README.md").press("Enter");
    await see(title("README.md"));
    await closes();
    await gone(files);
    await has(link("README.md"));
    const more = page.getByRole("main").getByRole("button", { name: "More", exact: true }).first();
    await more.press("Enter");
    await page.getByRole("menuitem", { name: /^Changed files/ }).press("Enter");
    await see(files.getByRole("button", { name: /^Changed files/ }));
    await closes();
    await gone(files);
    await has(more);
    // the words that had the link are gone by then
    await link("README.md").press("Enter");
    await see(title("README.md"));
    await link("plan.md").press("Enter");
    await see(title("plan.md"));
    pc.another("pay", talk({ type: "user", text: "Something else" }));
    await gone(link("plan.md"));
    await closes();
    await gone(title("plan.md"));
    await has(title("README.md"));
  } },
  "whoever has come to the button that closes a file goes on there as the file comes, which another part draws (#8956)": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.files.set(`${SHOP}/README.md`, "# Read me");
    pc.chats.set("pay", talk({ type: "user", text: "Where?" }, { type: "text", text: "In [README.md](README.md)." }));
    const comes = await held(page, /\/v1\/files\?/), link = page.getByRole("log").getByRole("link", { name: "README.md" }), closes = page.getByRole("navigation", { name: "Open files" }).getByRole("button", { name: "Close", exact: true });
    const has = (on: Locator): Promise<boolean> => on.evaluate((one) => one === document.activeElement);
    await open("/pane/pay/chat");
    await link.press("Enter");
    await closes.focus();
    await comes();
    await see(page.locator("[data-box]").getByRole("heading", { name: "Read me" }));
    ok(await has(closes), "the button has lost the keyboard");
    await page.keyboard.press("Enter");
    await gone(closes);
    await until(() => has(link));
  } },
  "a folder that is asked for before what draws it is here has its room at once, and on the whole page nobody waits for that": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    const comes = await held(page, /\/assets\/boxes-[^/]+\.js$/), files = page.getByRole("link", { name: "Files", exact: true }), path = (): string => decodeURIComponent(new URL(page.url()).pathname);
    const large = (is: boolean): Promise<void> => page.evaluate((is) => { localStorage.setItem("ovis:file-open", is ? '"popup"' : '"split"'); }, is), wide = async (of = "pay"): Promise<number> => (await page.locator(`[data-pane="${of}"]`).boundingBox())!.width;
    await open("/pane/pay/chat");
    const whole = await wide();
    await large(true);
    await files.click();
    await until(() => path() === `/file/${SHOP}`);
    await page.goBack();
    await see(files);
    equal(await wide(), whole);
    // what changed is no file, and comes beside its pane whatever was chosen
    await page.locator("main > header").getByRole("button", { name: "More", exact: true }).click();
    await page.getByRole("menuitem", { name: /^Changed files/ }).click();
    await until(async () => await wide() < whole * .6);
    ok(path().startsWith("/pane/pay"), path());
    // another workspace has none of it
    await page.evaluate(() => { history.pushState(null, "", "/pane/count"); dispatchEvent(new PopStateEvent("popstate")); });
    await until(async () => await page.locator('[data-pane="count"]').count() === 1 && await wide("count") === whole);
    await page.goBack();
    await until(async () => await page.locator('[data-pane="pay"]').count() === 1 && await wide() < whole * .6);
    // where it goes was chosen as it was pressed
    await large(false);
    await files.click();
    await large(true);
    await comes();
    const box = page.locator("[data-box]:not([hidden])");
    await see(box.getByRole("searchbox", { name: "Find a file by its name" }));
    // and so it stays there from one folder to the next
    await box.getByRole("link", { name: "Folder above" }).click();
    await see(box.locator("header").getByText("me", { exact: true }));
    ok(path().startsWith("/pane/pay"), path());
    await box.getByRole("button", { name: "Close", exact: true }).click();
    await see(box.locator("header").getByText("Changed files 3"));
    await box.getByRole("button", { name: "Close", exact: true }).click();
    await until(async () => await wide() === whole);
    await files.click();
    await until(() => path() === `/file/${SHOP}`);
  } },
  "a folder has its address say that what draws it does not come, for who still waits for it, and opens beside its pane once it does": { ...PC, noise: /boxes-|Failed to (?:load|fetch)|did not come/, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.lacks = /\/boxes-/;
    const comes = await held(page, /\/assets\/boxes-[^/]+\.js$/), files = page.getByRole("link", { name: "Files", exact: true }), failed = page.waitForResponse((answer) => /\/boxes-/.test(answer.url()) && !answer.ok()), path = (): string => new URL(page.url()).pathname;
    await open("/pane/pay/chat");
    await files.click();
    await page.locator("[data-tab]").filter({ hasText: "내보내기 버튼" }).getByRole("link").click();
    await until(() => path().startsWith("/pane/export"));
    await comes();
    await failed;
    await Bun.sleep(300);
    match(path(), /^\/pane\/export(?:\/(?:chat|terminal))?$/);
    await files.click();
    await see(page.getByText("This part of Ovis did not load."));
    match(path(), /^\/pane\/export\/file\//);
    pc.lacks = null;
    // the page asks for it again by itself too, and may have it before that is pressed
    await page.getByRole("button", { name: "Try again" }).click({ timeout: 1_000 }).catch(() => {});
    await see(page.locator("[data-box]").getByRole("searchbox", { name: "Find a file by its name" }));
    match(path(), /^\/pane\/export(?:\/(?:chat|terminal))?$/);
  } },
  "of two things that were pressed before what draws them fails to come, the address is that of the later one": { ...PC, noise: /boxes-|Failed to (?:load|fetch)|did not come/, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.lacks = /\/boxes-/;
    pc.files.set(`${SHOP}/docs/a.md`, "# Guide");
    pc.chats.set("pay", talk({ type: "text", text: "See [the guide](docs/a.md)." }));
    const comes = await held(page, /\/assets\/boxes-[^/]+\.js$/);
    await open("/pane/pay/chat");
    await page.getByRole("log").getByRole("link", { name: "the guide" }).click();
    await page.getByRole("link", { name: "Files", exact: true }).click();
    await comes();
    await see(page.getByText("This part of Ovis did not load."));
    match(new URL(page.url()).pathname, /^\/pane\/pay\/file\/(?!.*a\.md)/);
  } },
  "whoever writes in a file goes on, wherever a link leads in it": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.files.set(`${SHOP}/docs/a.md`, "# Guide\n\nOne\n\nTwo").set(`${SHOP}/docs/b.md`, "# Second");
    pc.chats.set("pay", talk({ type: "text", text: "See [the guide](docs/a.md), [its end](docs/a.md#L5) and [the other](docs/b.md)." }));
    await open("/pane/pay/chat");
    const box = page.locator("[data-box]:not([hidden])"), field = box.getByRole("textbox", { name: "a.md" }), press = (name: string): Promise<void> => page.getByRole("log").getByRole("link", { name }).click();
    await press("the guide");
    await box.getByRole("button", { name: "Edit", exact: true }).click();
    await field.fill("half a thought");
    await field.evaluate((field) => { (field as unknown as Element).setAttribute("data-mine", ""); });
    await press("the other");
    await see(box.getByRole("heading", { name: "Second" }));
    await press("its end");
    // the very same, with its cursor and what can be undone
    await see(box.locator("[data-mine]"));
    equal(await field.inputValue(), "half a thought");
    equal(await page.locator("[data-box]").count(), 2);
  } },
  "what was closed last opens again by its key, and from the menu of the files": { size: { width: 1280, height: 800 }, async walk({ page, pc, open }) {
    pc.files.set(`${SHOP}/docs/a.md`, "# Guide");
    await page.addInitScript(`localStorage.setItem("ovis:settings", JSON.stringify({ shortcutOverrides: { "reopen-panel": "ctrl+alt+r" } }))`);
    await open(`/pane/pay/file/${encodeURIComponent(`${SHOP}/docs/a.md`)}`);
    const box = page.locator("[data-box]"), guide = box.getByRole("heading", { name: "Guide" }), shut = async (): Promise<void> => { await box.filter({ has: page.getByRole("heading", { name: "Guide" }) }).getByRole("button", { name: "Close", exact: true }).click(); await gone(guide); };
    await see(guide);
    await shut();
    await page.keyboard.press("Control+Alt+KeyR");
    await see(guide);
    await shut();
    await page.getByRole("link", { name: "Files", exact: true }).first().click();
    await box.getByRole("button", { name: "More" }).click();
    await page.getByText("Reopen what was closed last", { exact: true }).click();
    await see(guide);
    // from the page of another file it opens beside the pane that somebody came from: one step back, and that page is one on
    pc.files.set(`${SHOP}/docs/b.md`, "# Second");
    await shut();
    await page.evaluate(() => { (globalThis as { stays?: boolean }).stays = true; });
    await page.evaluate((to) => { const link = document.createElement("a"); link.href = to; document.querySelector("main")!.append(link); link.click(); link.remove(); }, `/file/${encodeURIComponent(`${SHOP}/docs/b.md`)}`);
    await see(page.getByRole("heading", { name: "Second" }));
    // a link to it is one of these screens: the page is not loaded anew
    equal(await page.evaluate(() => (globalThis as { stays?: boolean }).stays), true);
    await page.keyboard.press("Control+Alt+KeyR");
    await see(guide);
    await page.goForward();
    await see(page.getByRole("heading", { name: "Second" }));
  } },

  "the headings of a document stand beside it where there is room, and the one somebody reads is marked": { size: { width: 1600, height: 800 }, async walk({ page, pc, open }) {
    pc.files.set(`${SHOP}/docs/plan.md`, Array.from({ length: 12 }, (_, i) => `${i % 3 ? "###" : "##"} Part ${i}\n\n${"Words of it. ".repeat(120)}`).join("\n\n"));
    await open(`/file/${encodeURIComponent(`${SHOP}/docs/plan.md`)}`);
    const list = page.getByRole("navigation", { name: "Contents" }), row = (n: number) => list.getByRole("button", { name: `Part ${n}`, exact: true }), now = async (): Promise<string> => (await list.locator("[aria-current]").allInnerTexts()).join();
    await until(async () => await now() === "Part 0");
    await row(4).click();
    await until(async () => await now() === "Part 4");
    const top = async (): Promise<number> => (await page.getByRole("heading", { name: "Part 4", exact: true }).boundingBox())!.y;
    await until(async () => await top() < 100);
    await page.locator("article").evaluate((text) => { text.parentElement!.scrollTop += 1_400; });
    await until(async () => !["Part 0", "Part 4", ""].includes(await now()));
    // the last one cannot come up to the edge, and is the one all the same
    await row(10).click();
    await until(async () => await now() === "Part 10");
    // read anew with one more heading, nobody is at the one of the number that was pressed any more: in a short text nothing else moves
    pc.files.set(`${SHOP}/docs/short.md`, "## One\n\n## Two\n\n## Three");
    await open(`/file/${encodeURIComponent(`${SHOP}/docs/short.md`)}`);
    await list.getByRole("button", { name: "Three", exact: true }).click();
    await until(async () => await now() === "Three");
    pc.files.set(`${SHOP}/docs/short.md`, "# Begun\n\n## One\n\n## Two\n\n## Three");
    await page.getByRole("button", { name: "More" }).last().click();
    await page.getByText("Load again", { exact: true }).click();
    await until(async () => await now() === "Begun");
    await open(`/file/${encodeURIComponent(`${SHOP}/docs/plan.md`)}`);
    await until(async () => await now() === "Part 0");
    await page.getByRole("button", { name: "Contents", exact: true }).click();
    await gone(list);
    // in a narrow window it is the menu, as it was
    await page.setViewportSize({ width: 900, height: 800 });
    const menu = page.getByRole("button", { name: "Contents", exact: true });
    await until(async () => await menu.getAttribute("aria-haspopup") !== null);
    await menu.click();
    await page.getByRole("menuitem", { name: "Part 2", exact: true }).click();
    await until(async () => (await page.getByRole("heading", { name: "Part 2", exact: true }).boundingBox())!.y < 100);
  } },
  "a file of 120,000 lines never holds the page for a second, and is copied whole also where the browser gives no clipboard": { size: { width: 1280, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    const path = `${SHOP}/long.log`, text = `${Array.from({ length: 120_000 }, (_, i) => `line ${i + 1}`).join("\n")}\n`;
    pc.files.set(path, text);
    await page.addInitScript(`{
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: () => Promise.reject(new Error("refused")), write: () => Promise.reject(new Error("refused")) } });
      const { setData } = DataTransfer.prototype;
      DataTransfer.prototype.setData = function (type, text) { if (type === "text/plain") globalThis.copied = text; return setData.call(this, type, text); };
      let last = performance.now(); globalThis.longest = 0;
      const beat = () => { const now = performance.now(); longest = Math.max(longest, now - last); last = now; requestAnimationFrame(beat); };
      requestAnimationFrame(beat);
    }`);
    await open(`/pane/pay/file/${encodeURIComponent(path)}`);
    const lines = page.locator("pre.lines");
    await see(lines.locator("[data-n='1']"));
    await page.evaluate("longest = 0");
    for (const part of [0.25, 0.5, 0.75, 1]) {
      await lines.evaluate((box, part) => { box.scrollTop = (box.scrollHeight - box.clientHeight) * part; }, part);
      await page.waitForTimeout(250);
    }
    await until(() => lines.evaluate((box) => { const last = box.querySelector("[data-n='120000']"); return last !== null && last.getBoundingClientRect().top < box.getBoundingClientRect().bottom; }));
    await page.getByRole("button", { name: "More" }).last().click();
    await page.getByRole("menuitem", { name: "Copy all of it", exact: true }).click();
    await until(async () => await page.evaluate("globalThis.copied?.length ?? 0") !== 0);
    ok(await page.evaluate<string>("copied") === text, "something else was copied");
    await see(page.getByText("Copied").first());
    await page.waitForTimeout(100);
    const longest = await page.evaluate<number>("longest");
    ok(longest < 1_000, `the page stood still for ${Math.round(longest)} ms`);
  } },
  "the files of a folder are gone through by the keys of a tree": { size: { width: 1280, height: 800 }, async walk({ page, pc, open }) {
    pc.files.set(`${SHOP}/tree/deep/b.ts`, "b"); pc.files.set(`${SHOP}/tree/zz.ts`, "z");
    await open(`/pane/pay/file/${encodeURIComponent(SHOP)}`);
    const src = page.locator("[data-box]").getByRole("button", { name: "tree", exact: true }), at = async (): Promise<string> => page.evaluate(() => document.activeElement?.querySelector("span")?.textContent ?? ""), press = (key: string): Promise<void> => page.keyboard.press(key);
    await see(src);
    await page.getByRole("searchbox", { name: "Find a file by its name" }).click();
    await press("ArrowDown");
    const first = await at();
    ok(first !== "", "a row has the keyboard");
    await src.focus();
    await press("ArrowRight");
    await see(page.getByRole("button", { name: "deep", exact: true }));
    equal(await at(), "tree");
    await press("ArrowRight");
    equal(await at(), "deep");
    await press("ArrowDown");
    equal(await at(), "zz.ts");
    await press("ArrowLeft");
    equal(await at(), "tree");
    await press("ArrowLeft");
    await gone(page.getByRole("button", { name: "deep", exact: true }));
    equal(await at(), "tree");
    await press("Home");
    equal(await at(), first);
    await press("End");
    const last = await at();
    ok(last !== first);
    await press("ArrowDown");
    equal(await at(), last);
    // Enter opens it, and so does the space bar the next one
    await press("Enter");
    await see(page.locator(`[data-box]:not([hidden]) section[aria-label="${last}"]`));
    await page.getByRole("button", { name: "shop", exact: true }).click();
    await src.focus();
    await press("ArrowRight");
    await see(page.getByRole("link", { name: /^zz\.ts/ }));
    await page.getByRole("link", { name: /^zz\.ts/ }).focus();
    await press("Space");
    await see(page.locator('[data-box]:not([hidden]) section[aria-label="zz.ts"]'));
  } },
  "a branch is compared with the one somebody names, and long lines of nothing new fold to one": { size: { width: 1280, height: 800 }, async walk({ page, pc, open }) {
    const file = pc.changes!.files[1]!, all = pc.changes = { ...pc.changes!, files: [file] }, lines = ["one", "two", "three", "-four", "+FOUR", "five", "six", "seven"];
    pc.branches = ["main", "origin/next"];
    pc.compared.set("branch", { ...all, main: "main" });
    pc.compared.set("branch origin/next", { ...all, main: "origin/next" });
    pc.patches.set(file.path, `@@ -1,7 +1,7 @@\n${lines.map((line) => /^[-+]/.test(line) ? line : ` ${line}`).join("\n")}\n`);
    await open("/pane/pay/changes");
    const box = page.locator("[data-box]"), one = box.getByText("two", { exact: true });
    await see(one);
    await box.getByRole("button", { name: "One line around each change" }).click();
    await gone(one);
    await see(box.getByText("three", { exact: true }));
    // whoever looks for words finds them all the same
    await box.getByRole("button", { name: "Find in these lines" }).click();
    await page.keyboard.type("two");
    await see(box.getByText("1 of 1"));
    await page.keyboard.press("Escape");
    await box.getByRole("button", { name: "Branch", exact: true }).click();
    await see(box.getByText("Compared with main"));
    await box.getByRole("combobox", { name: "Compare with branch" }).fill("origin/next");
    await see(box.getByText("Compared with origin/next"));
    // an older PC knows the main one alone
    pc.branches = null;
    await page.reload();
    await box.getByRole("button", { name: "Branch", exact: true }).click();
    await see(box.getByText("Compared with main"));
    equal(await box.getByRole("combobox", { name: "Compare with branch" }).count(), 0);
  } },

  "the list of files has a sign for each kind, and tells which stand open and which one is in sight": { size: { width: 1900, height: 800 }, async walk({ page, pc, open }) {
    for (const name of ["one.md", "two.md"]) pc.files.set(`${SHOP}/docs/${name}`, `# ${name}`);
    pc.files.set(`${SHOP}/logo.svg`, "<svg/>"); pc.files.set(`${SHOP}/.env.local`, "A=1");
    await open(`/pane/pay/file/${encodeURIComponent(`${SHOP}/docs/one.md`)}`);
    await see(page.locator("[data-box]").getByRole("heading", { name: "one.md" }));
    const at = (name: string) => page.locator("[data-box]:not([hidden]) li a", { hasText: name }).first();
    await open(`/pane/pay/file/${encodeURIComponent(SHOP)}`);
    await page.locator("[data-box]:not([hidden])").getByRole("button", { name: "More" }).click();
    await page.getByText("Show on its own below", { exact: true }).click();
    await see(at("logo.svg"));
    // which one each has is told in kinds.test.ts
    equal(new Set(await Promise.all(["logo.svg", "package.json", "README.md"].map((name) => at(name).locator("svg").first().innerHTML()))).size, 3);
    await page.getByRole("button", { name: "docs", exact: true }).click();
    await until(async () => await at("one.md").getAttribute("aria-current") === "true");
    equal(await at("two.md").getAttribute("data-open"), null);
    await at("two.md").click();
    await until(async () => await at("two.md").getAttribute("aria-current") === "true");
    deepEqual([await at("one.md").getAttribute("aria-current"), await at("one.md").getAttribute("data-open")], [null, ""]);
    // however its path is written, and at whichever line
    await open(`/pane/pay/file/${encodeURIComponent("~/shop/src/../README.md#L1")}`);
    await until(async () => await at("README.md").getAttribute("aria-current") === "true");
    // the same file for another pane stands there twice: it is in sight in whichever of the two is
    await open(`/pane/export/file/${encodeURIComponent(`${SHOP}/README.md`)}`);
    await until(async () => await page.getByRole("navigation", { name: "Open files" }).getByRole("button", { name: "README.md", exact: true }).count() === 2);
    for (const nth of [0, 1]) { await page.getByRole("navigation", { name: "Open files" }).getByRole("button", { name: "README.md", exact: true }).nth(nth).click(); await until(async () => await at("README.md").getAttribute("aria-current") === "true"); }
  } },
  "files stand in one row of tabs with their tools: those without room are in a list, one can stand on its own below, and all close at once": { ...PC, async walk({ page, pc, open }) {
    const names = Array.from({ length: 8 }, (_, i) => `a-report-with-a-long-name-${i}.md`), box = page.locator("[data-box]:not([hidden])"), tabs = box.getByRole("navigation", { name: "Open files" }), more = (): Promise<void> => box.first().getByRole("button", { name: "More", exact: true }).click();
    const inSight = (name: string): Promise<void> => see(box.getByRole("heading", { name: `Words of ${name}` }));
    for (const name of names) pc.files.set(`${SHOP}/${name}`, `# Words of ${name}`);
    for (const name of names) { await open(`/pane/pay/file/${name}`); await inSight(name); }
    // its name stands there once, with one cross, and nothing of the row is out of the box
    equal(await box.locator("header").count(), 1);
    equal(await box.getByRole("button", { name: "Close", exact: true }).count(), 1);
    equal(await box.getByRole("button", { name: "Keep it here" }).count(), 0);
    ok(await box.locator("header").evaluate((head) => { const one = head as unknown as Element, { right } = one.getBoundingClientRect(); return [...one.querySelectorAll("button")].every((button) => button.getBoundingClientRect().right <= right + 1); }));
    await tabs.getByRole("button", { name: /^\d more tabs$/ }).click();
    await page.getByRole("menuitem", { name: names[0]! }).click();
    await inSight(names[0]!);
    // its size and its path are in the menu
    await more();
    await see(page.getByRole("menu").getByText(`${SHOP}/${names[0]}`));
    await page.getByText("Show on its own below", { exact: true }).click();
    await until(async () => await box.count() === 2);
    const own = box.filter({ has: page.getByRole("button", { name: "Do not keep it here" }) }), other = box.filter({ hasNot: page.getByRole("button", { name: "Do not keep it here" }) });
    await see(own.getByRole("heading", { name: `Words of ${names[0]}` }));
    ok((await own.boundingBox())!.y > (await other.boundingBox())!.y);
    // in the narrowest box the list is still to be pressed, and while somebody writes the menu is there too
    await page.setViewportSize({ width: 800, height: 800 });
    await other.getByRole("button", { name: /^\d more tabs$/ }).click();
    await page.getByRole("menuitem", { name: names[3]! }).click();
    await see(other.getByRole("heading", { name: `Words of ${names[3]}` }));
    await other.getByRole("button", { name: "Edit" }).click();
    await other.getByRole("button", { name: "More", exact: true }).click();
    await page.getByText("Close all", { exact: true }).click();
    await until(async () => await page.locator("[data-box]").count() === 1);
    await own.getByRole("button", { name: "Close", exact: true }).click();
    await until(async () => await page.locator("[data-box]").count() === 0);
  } },
  "a text that is too long for its colours says so": { async walk({ page, pc, open }) {
    pc.files.set(`${SHOP}/long.ts`, "const a = 1;\n".repeat(6_000)); pc.files.set(`${SHOP}/short.ts`, "const a = 1;\n");
    const said = page.getByText("This is too long to be shown in colours."), go = async (name: string, words: string): Promise<void> => { await open(`/pane/pay/file/${encodeURIComponent(`${SHOP}/${name}`)}`); await see(page.getByText(words).first()); };
    await go("long.ts", "const a = 1;");
    await see(said);
    await go("short.ts", "const");
    await see(page.locator(".c-kwd").first());
    equal(await said.count(), 0);
  } },

  "a link to a file in a tab of its own leads to the page of its PC where that has an Ovis from before these screens, and says where it opens where there is none": { async walk({ page, pc, pcs, open }) {
    pcs.get("hatch")!.old = true;
    pc.dev.addresses = { hatch: "https://hatch.example" };
    const asked: string[] = [], link = page.getByRole("main").getByRole("link", { name: "Open its own page" });
    await page.context().route("https://hatch.example/**", (route) => { asked.push(route.request().url()); return route.fulfill({ contentType: "text/html", body: "<title>Hatch itself</title>" }); });
    await open("/?read=%2Fsrv%2Fa%20b.md%23L3&machine=hatch");
    const [there] = await Promise.all([page.context().waitForEvent("page"), link.tap()]);
    await until(async () => await there.title() === "Hatch itself");
    const { origin, pathname, searchParams } = new URL(there.url());
    deepEqual([origin, pathname, [...searchParams]], ["https://hatch.example", "/", [["read", "/srv/a b.md#L3"]]]);
    equal(asked.length, 1);
    await there.close();
    pc.dev.addresses = {};
    await page.reload();
    await see(page.getByRole("main").getByText("Until then it opens on that PC itself, or at app.ovis.sh and in the app where you added it."));
    equal(await link.count(), 0);
  } },

  "a long Markdown file is drawn part by part, all of it and in its order": { async walk({ page, pc, open }) {
    // with tags at both of its ends, as a README has them
    pc.files.set(`${SHOP}/long.md`, `<p align="center"><b>Logo</b></p>\n\n<p align="center">\n\n**In the middle**\n\n</p>\n\n<div>\n\nIt grew.[^1]\n\n${parts(200)}See [the source][here].\n\n[^1]: From the office\n\n<details><summary>More</summary>\n\nWithin\n\n</details>\n\nLast words.\n\n[here]: https://example.com/\n`);
    await page.addInitScript(watched);
    await open("/pane/pay/file/long.md");
    await see(page.getByRole("heading", { name: "Part 0", exact: true }));
    await drawn(page.getByText("Last words."));
    equal(await page.getByText("In the middle").evaluate((words) => getComputedStyle(words as unknown as Element).textAlign), "center");
    // where one part ends and the next begins nothing is seen
    deepEqual(await page.locator("article h4").evaluateAll((all) => { const gaps = (all as unknown as Element[]).slice(1).map((one) => Math.round(one.getBoundingClientRect().top - (one.previousElementSibling ?? one.parentElement!.previousElementSibling!.lastElementChild!).getBoundingClientRect().bottom)); return [...new Set(gaps)]; }), [20]);
    const names = await page.locator("article h4").allTextContents();
    deepEqual(names, Array.from({ length: 200 }, (_, i) => `Part ${i}`));
    equal(await page.getByRole("link", { name: "the source" }).getAttribute("href"), "https://example.com/");
    equal(await page.getByText("Within", { exact: true }).isVisible(), false);
    // a footnote leads from the first part to the last one, and back
    const note = page.locator(".footnote"), inView = (one: typeof note): Promise<boolean> => one.evaluate((one) => { const { top, bottom } = (one as unknown as Element).getBoundingClientRect(); return top >= 0 && bottom <= innerHeight; });
    await page.getByLabel("Footnote 1", { exact: true }).press("Enter");
    await until(() => inView(note));
    await page.getByLabel("Back to footnote 1 in the text").press("Enter");
    await until(() => inView(page.getByLabel("Footnote 1", { exact: true })));
    // the page is free for whoever scrolls or presses between two of them
    const turns = await page.evaluate("window.turns") as number[];
    ok(turns.length > 8 && Math.max(...turns) <= 200, `so many blocks came at once: ${turns.join()}`);
  } },
  "a long Markdown file that is written anew is read on until its new parts have come, one after the other": { async walk({ page, pc, open }) {
    pc.files.set(`${SHOP}/long.md`, `${parts(200)}Last words.`);
    await open("/pane/pay/file/long.md");
    await drawn(page.getByText("Last words."));
    await page.evaluate("{ let before = 0; window.anew = []; window.least = Infinity; new MutationObserver(() => { const all = [...document.querySelectorAll('article h4')], now = all.filter((one) => one.textContent.startsWith('Step')).length; window.least = Math.min(window.least, all.length); if (now > before) window.anew.push(now - before); before = now; }).observe(document.querySelector('article'), { childList: true, subtree: true, characterData: true }); }");
    pc.files.set(`${SHOP}/long.md`, `# New\n\n${parts(200).replaceAll("## Part", "## Step")}`);
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await see(page.getByRole("heading", { name: "New", exact: true }));
    await page.getByText("Last words.").waitFor({ state: "detached", timeout: DRAWN_MS });
    deepEqual(await page.locator("article h4").allTextContents(), Array.from({ length: 200 }, (_, i) => `Step ${i}`));
    // that comes part by part too, and the text gets no shorter meanwhile, which would take the reader's place from them
    const anew = await page.evaluate("window.anew") as number[];
    ok(anew.length > 8 && Math.max(...anew) <= 60, `so many came at once: ${anew.join()}`);
    ok(await page.evaluate("window.least") as number >= 190);
  } },
  "a footnote of a long file leads to its other end also before that is drawn, and never into the text that stood there before": { async walk({ page, pc, open }) {
    // pressed in the turn in which it comes, when the other end cannot be there yet
    await page.addInitScript(`{ window.press = null; window.early = []; new MutationObserver(() => {
      const one = window.press && document.querySelector(window.press.what);
      if (!one) return;
      window.early.push(document.querySelector(window.press.lacks) === null);
      window.press = null;
      one.click();
    }).observe(document, { childList: true, subtree: true, characterData: true, attributes: true }); window.press = { what: ".footnote-ref[data-note]", lacks: ".footnote" }; }`);
    const at = (what: string): Promise<boolean> => page.evaluate(`(() => { const one = document.activeElement, { top, bottom } = one.getBoundingClientRect(); return one.matches(${JSON.stringify(what)}) && !one.closest("[data-was]") && top >= 0 && bottom <= innerHeight; })()`);
    pc.files.set(`${SHOP}/long.md`, `It grew.[^1]\n\n${parts(300)}[^1]: From the office`);
    await open("/pane/pay/file/long.md");
    await until(() => at(".footnote"));
    await page.getByLabel("Back to footnote 1 in the text").press("Enter");
    await until(() => at(".footnote-ref"));
    // the note stands first here, and its number last: whoever goes back while the text is replaced comes to the new one
    pc.files.set(`${SHOP}/note.md`, `[^1]: The old office\n\n${parts(300)}It grew.[^1]`);
    await open("/pane/pay/file/note.md");
    await page.getByLabel("Footnote 1", { exact: true }).press("Enter");
    await until(() => at(".footnote"));
    await page.evaluate("window.early = []; window.gone = []; document.addEventListener('focusin', ({ target }) => { window.gone.push(target.closest('[data-was]') !== null); }); new MutationObserver(() => { if (window.press === null && window.early.length === 0 && document.querySelector('.footnote')?.textContent.includes('new office')) window.press = { what: '.footnote-back', lacks: '.some:not([data-was]) .footnote-ref' }; }).observe(document.querySelector('article'), { childList: true, subtree: true, characterData: true }); undefined");
    pc.files.set(`${SHOP}/note.md`, `[^1]: The new office\n\n${parts(300).replaceAll("## Part", "## Step")}It grew again.[^1]`);
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await see(page.getByText("It grew again."));
    await until(() => at(".footnote-ref"));
    deepEqual(await page.evaluate("[window.early, window.gone.includes(true)]"), [[true], false]);
    // and what was wanted in a text that is gone leads nowhere in the ones after it: its last number is pressed as its note is gone already
    await page.evaluate("window.early = []; document.activeElement.blur(); window.press = { what: '[data-was] .footnote-ref', lacks: '[data-was] .footnote' }; undefined");
    for (const name of ["Third", "Fourth"]) {
      pc.files.set(`${SHOP}/note.md`, `It grew.[^1]\n\n${parts(300).replaceAll("## Part", `## ${name}`)}[^1]: The ${name} office`);
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await see(page.getByText(`The ${name} office`));
      await until(async () => await page.locator("[data-was]").count() === 0);
    }
    deepEqual(await page.evaluate("[window.early, document.activeElement.matches('.footnote')]"), [[true], false]);
  } },
  "whoever goes on in the chat is not brought back to the footnote of a file that comes only then": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    pc.chats.set("pay", talk({ type: "user", text: "Why?" }, { type: "text", text: "It fell.[^1] See docs/long.md.\n\n[^1]: From the shop" }));
    await open();
    await see(page.getByText("From the shop"));
    // both are pressed as a screen reader does it, in the turn in which the file's number comes
    await page.evaluate("window.both = false; new MutationObserver(() => { const one = document.querySelector('.of-file .footnote-ref[data-note]'); if (!one || window.both) return; window.both = document.querySelector('.of-file .footnote') === null; one.click(); document.querySelector('.chat .footnote-ref').click(); }).observe(document, { childList: true, subtree: true }); undefined");
    pc.files.set(`${SHOP}/docs/long.md`, `It grew.[^1]\n\n${parts(300)}[^1]: From the office`);
    await page.getByRole("log").getByRole("link", { name: "long.md" }).click();
    await see(page.locator(".of-file").getByText("From the office"));
    deepEqual(await page.evaluate("[window.both, document.activeElement.matches('.chat .footnote')]"), [true, true]);
  } },
  "a Markdown file that takes too long to read shows its source, and the page goes on": { async walk({ page, pc, open }) {
    // the reader needs half a minute for the first, and the second is one paragraph
    pc.files.set(`${SHOP}/sums.md`, "$$ a\n".repeat(20_000));
    pc.files.set(`${SHOP}/log.md`, "2026-12-28 01:02:03 [info] src/server/a.ts:12 did _y_\n".repeat(1_500));
    for (const [name, line] of [["sums.md", "$$ a"], ["log.md", /^2026-12-28/]] as const) {
      await open(`/pane/pay/file/${name}`);
      await see(page.getByText("This text takes too long to lay out, so its source is shown."));
      await see(page.getByText(line));
      equal(await page.getByRole("button", { name: "Source" }).getAttribute("aria-pressed"), "true");
    }
    // whoever wants it all the same has it
    await page.getByRole("button", { name: "Read" }).tap();
    await see(page.locator("article").getByText("2026-12-28"));
  } },
  "a picture in a file box is made larger and smaller with its buttons, the wheel and two presses, and fits again": { size: { width: 1280, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk({ page, pc, open }) {
    pc.files.set(`${SHOP}/chart.svg`, '<svg xmlns="http://www.w3.org/2000/svg" width="2000" height="1000"><rect width="2000" height="1000" fill="teal"/></svg>');
    await open("/pane/pay/file/chart.svg");
    const image = page.getByRole("img", { name: "chart.svg" }), press = (name: string): Promise<void> => page.getByRole("button", { name, exact: true }).click(), wide = async (): Promise<number> => (await image.boundingBox())!.width;
    await see(image);
    const fits = await wide(), { x, y, height } = (await image.boundingBox())!, room = page.viewportSize()!;
    ok(x >= 0 && y >= 0 && x + fits <= room.width && y + height <= room.height, JSON.stringify([x, y, fits, height]));
    await press("Zoom in");
    await until(async () => Math.abs(await wide() / fits - 1.5) < .01);
    await press("Zoom out");
    await until(async () => Math.abs(await wide() / fits - 1) < .01);
    // with Ctrl a browser would draw the whole page larger
    await page.evaluate("addEventListener('wheel', (event) => { globalThis.stopped = event.defaultPrevented; })");
    await page.mouse.move(x + fits / 2, y + height / 2);
    await page.keyboard.down("Control"); await page.mouse.wheel(0, -100); await page.keyboard.up("Control");
    await until(async () => await wide() > fits * 1.2);
    equal(await page.evaluate("stopped"), true);
    // larger than its place it is moved
    const from = (await image.boundingBox())!;
    await page.mouse.down(); await page.mouse.move(x + fits / 2 + 60, y + height / 2 + 40, { steps: 4 }); await page.mouse.up();
    await until(async () => { const now = (await image.boundingBox())!; return Math.abs(now.x - from.x - 60) < 2 && Math.abs(now.y - from.y - 40) < 2; });
    await press("Fit to screen");
    await until(async () => Math.abs(await wide() - fits) < 1);
    // it goes along with its place while all of it is seen
    await page.setViewportSize({ width: room.width - 300, height: room.height });
    await until(async () => { const now = (await image.boundingBox())!; return now.width < fits && now.x + now.width <= room.width - 300; });
    await image.dblclick();
    await until(async () => await wide() > fits);
  } },
  "a picture beside a pane is shown over the whole window as one of a chat is, and another tab stands there at once": { size: { width: 1700, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk(given) {
    const { page, pc } = given;
    // the worker of the page may fetch the parts of the client ahead, past a route
    pc.lacks = /\/enlarged-/;
    const { box, tab, goes } = await pictures(given);
    await Bun.sleep(400);
    // whatever moves a card from here on is written down
    await page.evaluate("{ globalThis.moved = 0; const animate = Element.prototype.animate; Element.prototype.animate = function (...given) { if (this.matches('[data-box], [data-pane]')) globalThis.moved++; return animate.apply(this, given); }; }");
    await goes("b.svg");
    await see(box.getByRole("img", { name: "b.svg" }));
    await tab("a.svg");
    await see(box.getByRole("img", { name: "a.svg" }));
    // one that nobody has looked at since the page came is drawn only now
    await Bun.sleep(300);
    equal(await page.evaluate("moved"), 0);
    // where the part did not come it says so, and is asked for again by a press
    await box.getByRole("button", { name: "View larger" }).click();
    const again = box.getByRole("alert").getByRole("button");
    await see(again);
    pc.lacks = null;
    await again.click();
    const large = page.getByRole("dialog", { name: "a.svg" });
    await see(large.getByRole("img", { name: "a.svg" }));
    deepEqual([(await large.boundingBox())!.width, await large.getByLabel("Download").count()], [1700, 1]);
    // from one picture to those of the other tabs, whose tab is in sight once it is closed; a text among them is passed over
    await page.keyboard.press("Escape");
    await gone(large);
    pc.files.set(`${SHOP}/c.md`, "# Words");
    await goes("c.md");
    await see(box.getByRole("heading", { name: "Words" }));
    await tab("a.svg");
    await box.getByRole("button", { name: "View larger" }).click();
    await see(large.getByText("1 / 2"));
    await until(() => large.evaluate((one) => (one as unknown as Element).contains(document.activeElement)));
    await page.keyboard.press("ArrowRight");
    const other = page.getByRole("dialog", { name: "b.svg" });
    await see(other.getByText("2 / 2"));
    await page.mouse.move(640, 400);
    await swipe(page, -1_000);
    await see(large.getByText("1 / 2"));
    await rests(page);
    await swipe(page, 1_000);
    await see(other);
    await rests(page);
    await page.keyboard.press("Escape");
    await see(box.getByRole("img", { name: "b.svg" }));
  } },
  "a swipe with two fingers leads from one file beside a pane to the next, which goes along with them, and the browser goes back a page by none": { size: { width: 1700, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk(given) {
    const { page, pc } = given, { box, tab, goes } = await pictures(given);
    pc.files.set(`${SHOP}/c.md`, "# Words");
    await goes("b.svg");
    await see(box.getByRole("img", { name: "b.svg" }));
    await goes("c.md");
    await see(box.getByRole("heading", { name: "Words" }));
    await tab("b.svg");
    await see(box.getByRole("img", { name: "b.svg" }));
    const at = (await box.boundingBox())!, { x } = (await box.locator("[data-card]").boundingBox())!;
    await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
    // it may have come to rest before anybody has looked twice, so the page writes down where the files are put
    await page.evaluate("{ globalThis.way = []; new MutationObserver(() => { const all = [...document.querySelectorAll('[data-box]:not([hidden]) [data-card]')].filter((card) => card.style.transform).map((card) => card.getBoundingClientRect().x); if (all.length > 0) way.push(all); }).observe(document.body, { subtree: true, attributeFilter: ['style'] }); }");
    /** Where they were on the way of a swipe, once that is over. */
    const wayOf = async (swipes: () => Promise<void>): Promise<number[][]> => {
      await swipes();
      await until(() => page.evaluate<boolean>("way.length > 0"));
      await rests(page);
      return page.evaluate<number[][]>("way.splice(0)");
    };
    // it goes with the fingers, about as far as these, and not there at once when they have left. After so short a way it goes back
    const way = await wayOf(() => page.mouse.wheel(60, 0)), all = way.filter(({ length }) => length === 3), its = [x, ...way.flatMap(([one, next]) => next ?? one ?? [])], far = Math.min(...its);
    // both beside it are seen meanwhile, side by side
    ok(all.length > 0 && all.every(([before, one, behind]) => Math.abs(one! - before! - at.width) < 2 && Math.abs(behind! - one! - at.width) < 2), JSON.stringify([at.width, way]));
    ok(x - far > 20 && x - far < 80 && its.slice(1, its.indexOf(far) + 1).every((one, i) => its[i]! - one < 50), JSON.stringify(its));
    await see(box.getByRole("img", { name: "b.svg" }));
    await wayOf(() => swipe(page, 500));
    await see(box.getByRole("heading", { name: "Words" }));
    // the browser is left no turn of it, and goes back to no page over the box
    const keeps = (): Promise<unknown> => page.evaluate("getComputedStyle(document.documentElement).overscrollBehaviorX");
    equal(await keeps(), "none");
    await page.evaluate("{ globalThis.left = 0; addEventListener('wheel', (event) => { if (!event.defaultPrevented) globalThis.left++; }); }");
    // there is none behind the last one, and nobody leaves the page by that
    const url = page.url();
    await swipe(page, 500);
    // it may move nothing at all, and is over 400 ms after its last turn, by the page's own clock
    await page.evaluate("new Promise((done) => setTimeout(done, 600))");
    await rests(page);
    await see(box.getByRole("heading", { name: "Words" }));
    // a gentle one leads on as well, though it goes over less than half of the way
    await page.evaluate("way.splice(0)");
    await wayOf(() => page.mouse.wheel(-150, 0));
    await see(box.getByRole("img", { name: "b.svg" }));
    equal(page.url(), url);
    equal(await page.evaluate("left"), 0);
    await page.mouse.move(200, 400);
    await until(async () => await keeps() !== "none");
  } },
  "a swipe leads on by how far the fingers went, also where a busy page draws nothing of it until they have left (#8965)": { size: { width: 1700, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk(given) {
    const { page } = given, { box, goes } = await pictures(given);
    await goes("b.svg");
    await see(box.getByRole("img", { name: "b.svg" }));
    const at = (await box.boundingBox())!;
    await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
    await page.evaluate(() => {
      const frame = requestAnimationFrame;
      let busy = true;
      globalThis.requestAnimationFrame = (next) => frame((now) => { if (busy) requestAnimationFrame(next); else next(now); });
      // the carousel is told of the fingers as of a mouse
      addEventListener("mouseup", () => { busy = false; document.body.dataset["left"] = ""; }, { once: true });
    });
    await page.mouse.wheel(-150, 0);
    await page.locator("[data-left]").waitFor({ state: "attached" });
    await rests(page);
    await see(box.getByRole("img", { name: "a.svg" }));
  } },
  "a picture in a file box that is none says so, and a very long one is seen whole": { async walk({ page, pc, open }) {
    pc.files.set(`${SHOP}/broken.png`, "no picture");
    pc.files.set(`${SHOP}/long.svg`, '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100000"><rect width="100" height="100000" fill="teal"/></svg>');
    await open("/pane/pay/file/broken.png");
    await see(page.getByText("Ovis cannot show this file."));
    equal(await page.getByRole("button", { name: "Zoom in" }).count(), 0);
    await open("/pane/pay/file/long.svg");
    const image = page.getByRole("img", { name: "long.svg" }), room = page.viewportSize()!;
    await see(image);
    const { y, height } = (await image.boundingBox())!;
    ok(y >= 0 && y + height <= room.height, JSON.stringify([y, height]));
  } },
  "whatever a swipe led to is seen alone once it has come to rest, and the one beside it lies over it in no picture (#8955)": { size: { width: 1700, height: 800 }, device: { platform: "Linux x86_64", touch: 0 }, async walk(given) {
    const { page } = given, { box, tab, goes } = await pictures(given);
    await goes("b.svg");
    await see(box.getByRole("img", { name: "b.svg" }));
    // where each of them is as a picture is drawn: a new observer is told after all else of that frame. While a picture lies over the whole window the box under it rests, and one of these may pass the place of its card
    await page.evaluate(() => {
      const drawn: number[][] = [];
      const frame = (): void => {
        requestAnimationFrame(frame);
        const last = new ResizeObserver(() => { last.disconnect(); const slides = [...document.querySelectorAll("[data-slide]")]; drawn.push((slides.length > 0 ? slides : [...document.querySelectorAll("[data-box]:not([hidden]) [data-card]")]).filter((one) => getComputedStyle(one).visibility === "visible").map((one) => Math.round(one.getBoundingClientRect().x))); });
        last.observe(document.body);
      };
      Object.assign(globalThis, { drawn });
      requestAnimationFrame(frame);
    });
    /** Both are seen on the way of a swipe, and in no picture two of them in one place. */
    const swipes = async (far: number, to: Locator): Promise<void> => {
      await page.evaluate("drawn.splice(0)");
      await swipe(page, far);
      await until(() => page.evaluate<boolean>("drawn.some((all) => all.length > 1)"));
      await rests(page);
      await see(to);
      deepEqual((await page.evaluate<number[][]>("drawn")).filter((all) => new Set(all).size < all.length), []);
    };
    const at = (await box.boundingBox())!, large = (name: string): Locator => page.getByRole("dialog", { name });
    await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
    await swipes(-500, box.getByRole("img", { name: "a.svg" }));
    // one that is stopped on its way, by the next one or by a press on a tab, leaves none of them moved, also not one that is out of sight again
    const stops: [string, () => Promise<void>][] = [["the next one", () => swipe(page, -500)], ["a press on the tab it came from", () => tab("a.svg")], ["a press on the tab it goes to", () => tab("b.svg")], ["a very short one", () => page.mouse.wheel(-20, 0)]];
    for (const [by, stop] of stops) {
      await tab("a.svg");
      await see(box.getByRole("img", { name: "a.svg" }));
      await swipe(page, 500);
      await until(() => page.evaluate<boolean>("[...document.querySelectorAll('[data-card]')].some((card) => card.style.transform)"));
      await stop();
      await rests(page);
      deepEqual([by, await box.count(), await page.evaluate("[...document.querySelectorAll('[data-card]')].filter((card) => card.style.transform).length")], [by, 1, 0]);
    }
    await tab("a.svg");
    await see(box.getByRole("img", { name: "a.svg" }));
    // and so it is over the whole window
    await box.getByRole("button", { name: "View larger" }).click();
    await see(large("a.svg").getByText("1 / 2"));
    await swipes(1_000, large("b.svg").getByText("2 / 2"));
  } },
  "a picture in a file box is copied with one press": { on: "chromium", async walk({ page, pc, open }) {
    pc.files.set(`${SHOP}/chart.svg`, '<svg xmlns="http://www.w3.org/2000/svg" width="210" height="100"><rect width="210" height="100" fill="teal"/></svg>');
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await open("/pane/pay/file/chart.svg");
    await until(() => page.getByRole("img", { name: "chart.svg" }).evaluate((image) => (image as unknown as HTMLImageElement).naturalWidth === 210));
    // all pages share the clipboard, and another one may copy at any time: what the browser took from this one is looked at
    await page.evaluate("{ const { clipboard } = navigator, { write } = clipboard; clipboard.write = async (all) => { if (globalThis.refuses) throw new Error('no'); await write.call(clipboard, all); globalThis.took = all; }; }");
    const image = page.getByRole("img", { name: "chart.svg" }), before = await image.boundingBox();
    await page.getByRole("button", { name: "Copy image" }).tap();
    await see(page.locator("[data-toast=done]", { hasText: "Image copied" }));
    // it lies over the page and moves nothing there
    deepEqual(await image.boundingBox(), before);
    equal(await page.evaluate(`took[0].getType("image/png").then(createImageBitmap).then(({ width }) => width)`), 210);
    await page.evaluate("globalThis.refuses = true");
    await page.getByRole("button", { name: "Copy image" }).tap();
    await see(page.locator("[data-toast=failed]", { hasText: "The image could not be copied" }));
    // a text has no such button
    await open("/pane/pay/file/README.md");
    await see(page.getByRole("button", { name: "Edit", exact: true }));
    equal(await page.getByRole("button", { name: "Copy image" }).count(), 0);
  } },
  "a link to a session leads there in the same window, on the PC where it was written, and a dev server's page stays a page": { ...PC, async walk({ page, pc, pcs, open }) {
    using dev = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("<h1>Dev server</h1>", { headers: { "content-type": "text/html" } }) });
    const mini = pcs.get("mini")!, chat = page.getByRole("log"), at = (): string => { const { pathname, search } = new URL(page.url()); return pathname + search; }, windows: string[] = [];
    page.context().on("page", (other) => windows.push(other.url()));
    const link = (words: string): ReturnType<typeof chat.getByRole> => chat.getByRole("link", { name: words, exact: true });
    pc.another("count", talk({ type: "user", text: "Who needs me?" }, { type: "text", text: `[pay](http://127.0.0.1:7317/?machine=local&pane=pay), [flag](http://127.0.0.1:7317/?machine=mini&pane=flag), [gone](http://127.0.0.1:7317/?pane=w9%3Ap9), [moved](http://127.0.0.1:7317/?ws=refund&pane=log&view=chat), [dev](http://localhost:${dev.port}/?pane=left)\n\n\`\`\`\nhttp://127.0.0.1:7317/?pane=pay\n\`\`\`` }));
    mini.another("flag", talk({ type: "user", text: "And here?" }, { type: "text", text: "[here](http://127.0.0.1:7317/?machine=local&pane=flag&view=terminal)" }));
    await open("/pane/count");
    await page.evaluate("window.stays = true");
    for (const [words, to] of [["pay", "/pane/pay"], ["http://127.0.0.1:7317/?pane=pay", "/pane/pay"], ["moved", "/pane/refund/terminal"]] as const) {
      await link(words).click();
      await until(() => at() === to);
      await page.goBack();
      await see(link("pay"));
    }
    // one that is closed is told of, and opens no page of Ovis in a box
    await link("gone").click();
    await until(() => at().startsWith("/pane/w9%3Ap9"));
    equal(await page.locator("iframe").count(), 0);
    await page.goBack();
    // on another PC, whose own words say `local` for it
    await link("flag").click();
    await until(() => at() === "/pc/mini/pane/flag");
    await link("here").click();
    await until(() => at() === "/pc/mini/pane/flag/terminal");
    await open("/pane/count");
    await link("dev").click();
    await see(page.frameLocator("iframe").getByRole("heading", { name: "Dev server" }));
    deepEqual(windows, []);
    // with Ctrl it is the browser's
    await open("/pane/count");
    const [other] = await Promise.all([page.context().waitForEvent("page"), link("pay").click({ modifiers: ["ControlOrMeta"] })]);
    await until(() => new URL(other.url()).pathname === "/pane/pay");
    equal(at(), "/pane/count");
    await other.close();
  } },
};
