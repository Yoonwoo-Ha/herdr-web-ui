import { deepEqual, equal, ok } from "node:assert/strict";
import type { Locator, Page } from "playwright-core";
import type { BrowserInput, Pane, Pc, Workspace } from "../../../packages/wire/v1.ts";
import type { ScriptedBrowser } from "./browser.ts";
import type { Way } from "./run.ts";
import type { ScriptedPc } from "./server.ts";
import { push } from "./shop.ts";
import { box, gone, see, tap, until, type Ways } from "./ways.ts";
import { DEVICES, type } from "./ways.typing.ts";

const PC = { size: { width: 1440, height: 900 }, device: { platform: "Linux x86_64", touch: 0 } };
const SITE = "https://jobs.example.com/apply", PLACE = "/pane/pay/web/-";

/** The keys that go to the page, and what shows it. */
const field = (page: Page): Locator => page.getByRole("textbox", { name: /^The page\. What you type goes there/ });
const picture = (page: Page): Locator => page.locator("canvas[role=img]");
const button = (page: Page, name: string): Locator => page.getByRole("button", { name, exact: true });
const address = (page: Page): Locator => page.getByRole("textbox", { name: "Address", exact: true });
/** The boxes in sight beside the tab. */
const boxes = (page: Page): Locator => page.locator("[data-box]:not([hidden])").filter({ visible: true });
/** What is typed goes to the page. */
const typesThere = async (page: Page): Promise<void> => { await until(async () => await field(page).evaluate((field) => field === field.ownerDocument.activeElement)); };

/** This PC shows its web pages, as each does whose Ovis is not older. */
const browses = (pc: ScriptedPc): void => pc.put({ ...pc.entities.get("pc") as Pc, browses: true });
/** A picture of a page, as large as that, as the PC sends one. */
async function shot(page: Page, { width, height, colour = "#2f6f4e", written = false }: { width: number; height: number; colour?: string; /** All of it is full of words. */ written?: boolean }): Promise<Buffer> {
  const other = await page.context().newPage();
  await other.setViewportSize({ width, height });
  await other.setContent(`<body style="margin:0;height:100vh;background:${colour};color:#fff;font:600 32px sans-serif"><p style="margin:0;padding:24px;word-break:break-all">${written ? "Apply".repeat(400) : "Apply here"}</p></body>`);
  const jpeg = await other.screenshot({ type: "jpeg", quality: 90 });
  await other.close();
  return jpeg;
}
/** A window that the page opened stands in front of it. */
const LOGIN = { front: "login", window: true } as const;
/** Pastes what a way says, and not what all pages of the machine share. */
async function clipboard(page: Page): Promise<(text: string) => Promise<void>> {
  await page.evaluate(`addEventListener("paste", (event) => { Object.defineProperty(event, "clipboardData", { value: data }); }, true)`);
  return async (text) => {
    await page.evaluate((text) => { const data = new DataTransfer(); data.setData("text/plain", text); Object.assign(globalThis, { data }); }, text);
    await page.keyboard.press("Control+v");
  };
}
/** What an input method says as somebody writes a word with it. */
const composes = (page: Page, what: "start" | "update" | "end", data: string): Promise<void> => field(page).evaluate((field, [what, data]) => { field.dispatchEvent(new CompositionEvent(`composition${what}`, { bubbles: true, data: data! })); }, [what, data]);
/** Opens the box while there is no page, beside a terminal that has the keyboard by then: as that comes, it takes it also from whoever has begun to write an address. */
async function opensEmpty({ page, pc, open }: Pick<Way, "page" | "pc" | "open">): Promise<void> {
  const comes = pc.hold(/\/browser-/);
  await open(PLACE);
  await until(() => page.getByRole("textbox", { name: "Terminal input" }).evaluateAll(([field]) => field !== undefined && field === field.ownerDocument.activeElement));
  comes();
  await see(page.getByText("No page is open here yet"));
}
/** The agent of a pane has a page there, and is at work on it. */
async function atWork(page: Page, pc: ScriptedPc, pane = "pay"): Promise<ScriptedBrowser> {
  const browser = pc.browser(pane);
  browses(pc);
  pc.gone("question:q1");
  browser.put({ url: SITE, title: "Apply for the job", driven: true, back: true });
  browser.draw(await shot(page, { width: 600, height: 800 }));
  pc.change(pane, { status: "working", since: Date.now(), page: { url: SITE, at: Date.now(), driven: pane } });
  return browser;
}
/** That agent hands its page over, and says why; and has it back. */
function handsOver(pc: ScriptedPc, browser: ScriptedBrowser, reason: string, pane = "pay"): void {
  const at = Date.now();
  browser.put({ taken: true, reason });
  pc.change(pane, { status: "blocked", since: at, handed: { at, reason } });
}
function hasBack(pc: ScriptedPc, browser: ScriptedBrowser, pane = "pay"): void {
  browser.put({ taken: false, reason: undefined });
  pc.change(pane, { status: "working", since: Date.now(), handed: undefined });
}
const REASON = "Check it, then press Apply", quoted = `“${REASON}”`, AT_COMPUTER = "You can do this at a computer.";
/** What a pane that nobody looks at says over the one that is there, and what a chat says of its web page. */
const note = (page: Page): Locator => page.getByRole("region", { name: "News from other panes" }), line = (page: Page): Locator => page.locator(".opened");
/** Goes with the mouse where that note leads, once it takes a press: it takes none before it can have been read. */
async function view(page: Page): Promise<void> {
  await until(async () => await note(page).locator("a[aria-disabled]").count() === 0);
  await note(page).getByRole("link", { name: "View", exact: true }).click();
}
const waits = (page: Page): Locator => page.locator(".agents h3", { hasText: /^Needs you\s*1/ });

/** It is drawn in the room that somebody has for it, as soon as that stays the same. */
async function fills(page: Page, browser: ScriptedBrowser, colour?: string): Promise<Room> {
  let room = "";
  await until(async () => { const was = room; room = browser.rooms.at(-1) ?? ""; await Bun.sleep(150); return room !== "" && room === was; });
  const [width, height, sharpness] = room.split(/[x@]/).map(Number) as [number, number, number], round = (side: number): number => Math.round(side * sharpness);
  browser.draw(await shot(page, { width: round(width), height: round(height), ...colour && { colour } }));
  // the one before may have had the same size, and is hidden once another window is there
  await until(() => browser.seen === browser.sent);
  await see(picture(page));
  return { width, height, sharpness };
}
interface Room { width: number; height: number; sharpness: number }
/** Where a part of the picture is, from its left and its top. */
async function within(page: Page): Promise<(across: number, down: number) => [number, number]> {
  const { x, y, width, height } = (await picture(page).boundingBox())!;
  return (across, down) => [x + across * width, y + down * height];
}
const middle = async (what: Locator): Promise<[number, number]> => { const { x, y, width, height } = (await what.boundingBox())!; return [x + width / 2, y + height / 2]; };
/** Whether this was done there since it was asked last, in short, and nothing else. */
function news(browser: ScriptedBrowser): (...all: string[]) => Promise<void> {
  let from = 0;
  const short = (word: BrowserInput): string => {
    const held = "held" in word && word.held?.length ? `${word.held.join("+")}+` : "";
    if (word.type === "key") return `${word.do} ${word.mac ? "mac " : ""}${held}${word.key}`;
    if (word.type === "pointer") return `${word.do} ${held}${word.x.toFixed(2)},${word.y.toFixed(2)} ${word.button} of ${word.buttons} x${word.clicks}`;
    if (word.type === "wheel") return `wheel ${held}${word.across},${word.down}`;
    if (word.type === "text" || word.type === "composing") return `${word.type} ${word.text}`;
    if (word.type === "answer") return `answer ${word.dialog} ${word.accept}${word.text === undefined ? "" : ` ${word.text}`}`;
    if (word.type === "pick") return `pick ${word.pick}${word.value === undefined ? "" : ` ${word.value}`}`;
    if (word.type === "files") return ["files", word.file, ...word.files].join(" ");
    if (word.type === "read") return `read ${word.note}`;
    return word.type === "close_window" ? `${word.type} ${word.window}` : word.type;
  };
  return async (...all) => {
    await until(() => browser.did.length >= from + all.length).catch(() => {});
    deepEqual(browser.did.slice(from).map(short), all);
    from = browser.did.length;
  };
}

/** What was begun there since it was asked last, each with what it says that it was meant for, and nothing else. */
function meant(browser: ScriptedBrowser): (...all: string[]) => Promise<void> {
  let from = 0;
  const short = (word: BrowserInput): string[] => {
    return "front" in word ? [`${word.front}: ${word.type === "text" ? word.text : word.type === "composing" ? `${word.text}…` : word.type === "pointer" ? `${word.do}${word.document ? ` on ${word.document}` : ""}` : word.type}`] : [];
  };
  return async (...all) => {
    const now = (): string[] => browser.did.slice(from).flatMap(short);
    await until(() => now().length >= all.length).catch(() => {});
    deepEqual(now(), all);
    from = browser.did.length;
  };
}

/** What a field of the page has in the end, as its browser writes there what comes. */
function lineOf(did: ScriptedBrowser["did"]): string {
  let line = "", open = "";
  for (const word of did) {
    if (word.type === "composing") open = word.text;
    if (word.type === "text") { line += word.text; open = ""; }
    if (word.type !== "key" || word.do === "up") continue;
    // in the midst of a word it would be written where nobody meant it
    if (open) throw new Error(`${word.key} came while ${open} was still being written`);
    line = word.key === "Backspace" ? Array.from(line).slice(0, -1).join("") : line + (word.key === "Enter" ? "⏎" : /^.$/u.test(word.key) ? word.key : "");
  }
  return line + open;
}

/** The lines between the boxes beside a pane, and how high those are that are in sight, from the top down. */
const lines = (page: Page): Locator => page.getByRole("separator", { name: /^Height of these two boxes/ });
const heights = async (page: Page): Promise<number[]> => (await Promise.all((await page.locator("[data-box]:not([hidden])").all()).map(async (one) => (await one.boundingBox())!))).sort((one, other) => one.y - other.y).map(({ height }) => height);
/** They come to stand so high. */
const stand = (page: Page) => (...want: number[]): Promise<void> => until(async () => { const now = await heights(page); return now.length === want.length && now.every((height, i) => Math.abs(height - want[i]!) < 2); });
/** Draws one of the lines with the mouse, the first being the one on top. */
async function draws(page: Page, at: number, by: number): Promise<void> {
  const [x, y] = (await Promise.all((await lines(page).all()).map(middle))).sort((one, other) => one[1] - other[1])[at]!;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + by, { steps: 4 });
  await page.mouse.up();
}

export const BROWSER_WAYS: Ways = {
  // the keyboards of computers, as they were recorded: the page gets the line that a terminal gets
  ...Object.fromEntries(["Mac Safari", "Desktop Chrome"].flatMap((name) => {
    const { types, on, device } = DEVICES[name]!;
    return Object.entries(types).filter(([, [steps]]) => !steps.some((step) => typeof step === "string" ? step.includes("+") : "mark" in step)).map(([what, [steps, line]]) => [`a web page beside a chat: typed there on ${name}: ${what}`, {
      on, device, size: PC.size,
      walk: async ({ page, pc, open }) => {
        const browser = await atWork(page, pc);
        browser.put({ taken: true });
        await open(PLACE);
        await see(picture(page));
        await page.mouse.click(...(await within(page))(0.5, 0.5));
        await typesThere(page);
        const { length } = browser.did;
        await type(page, steps, field(page));
        await until(() => lineOf(browser.did.slice(length)) === line).catch(() => {});
        // nothing more comes after it, also once the keyboard goes elsewhere
        await page.waitForTimeout(200);
        await address(page).focus();
        await page.waitForTimeout(50);
        equal(lineOf(browser.did.slice(length)), line);
      },
    } satisfies Ways[string]]);
  })),

  "a web page beside a chat: a person joins its agent there with a press, what they press and type goes there, and it goes on as they leave it alone": { ...PC, async walk({ page, pc, open }) {
    const browser = await atWork(page, pc), did = news(browser);
    await open();
    await see(page.getByText("Using a browser"));
    await page.getByRole("link", { name: "Show it" }).click();
    await see(picture(page));
    await see(page.getByText("Claude Code is using it"));
    // the chat stays beside it, and has nothing more to say of that until the box is closed: then the line leads there again
    await see(box(page));
    equal(new URL(page.url()).pathname, "/pane/pay");
    await until(async () => await page.getByText("Using a browser").count() === 0);
    await button(page, "Close").last().click();
    await page.getByRole("link", { name: "Show it" }).click();
    await see(picture(page));
    // a mouse that only goes over it is nothing to an agent at work there
    await fills(page, browser);
    await page.mouse.move(...(await within(page))(0.75, 0.5));
    await did();
    // the first press is the page's, and nobody has to ask for it before
    browser.act({ n: 1, at: Date.now(), kind: "click", front: "page", ends: "done" });
    await page.mouse.click(...(await within(page))(0.25, 0.5));
    await did("down 0.25,0.50 0 of 1 x1", "up 0.25,0.50 0 of 0 x1");
    await see(page.getByText("You are using it"));
    await see(page.getByText(/^Claude Code cannot see it meanwhile, and goes on once you leave/));
    await gone(page.getByText("Claude Code is using it"));
    await typesThere(page);
    const room = await fills(page, browser), at = await within(page);
    // it has had this size from the beginning: for another one a page may close what is open there
    equal(new Set(browser.rooms).size, 1);
    // it is drawn dot by dot, over all of its box
    deepEqual(await picture(page).evaluate((canvas) => { const { width, height } = canvas.getBoundingClientRect(), box = canvas.parentElement!; return [width, height, box.clientWidth, box.clientHeight]; }), [room.width, room.height, room.width, room.height]);
    await page.mouse.move(...at(0.25, 0.25));
    await page.mouse.click(...at(0.25, 0.5));
    await did("move 0.25,0.25 0 of 0 x0", "move 0.25,0.50 0 of 0 x0", "down 0.25,0.50 0 of 1 x1", "up 0.25,0.50 0 of 0 x1");
    // the field that has the keyboard is where the mouse was pressed, and takes nothing from it
    await page.mouse.dblclick(...at(0.25, 0.5));
    await did("move 0.25,0.50 0 of 0 x0", "down 0.25,0.50 0 of 1 x1", "up 0.25,0.50 0 of 0 x1", "down 0.25,0.50 0 of 1 x2", "up 0.25,0.50 0 of 0 x2");
    await page.keyboard.type("a 1");
    for (const key of ["Shift+B", "Enter", "Control+a"]) await page.keyboard.press(key);
    await did("down a", "up a", "down  ", "up  ", "down 1", "up 1", "down shift+Shift", "down shift+B", "up shift+B", "up Shift", "down Enter", "up Enter", "down command+Control", "down command+a", "up command+a", "up Control");
    await page.mouse.wheel(0, 240);
    await did("wheel 0,240");
    browser.put({ shape: "pointer" });
    await until(async () => await picture(page).evaluate((canvas) => getComputedStyle(canvas).cursor) === "pointer");
    // they have left it alone, and its agent goes on. The keyboard is where they left it: the next key joins that again
    const goesOn = button(page, "Hand it to Claude Code");
    equal(await goesOn.count(), 0);
    browser.put({ taken: false });
    await see(page.getByText("Claude Code is using it"));
    // what it did before they joined, and what it only looks at, leaves it there
    const step = (n: number, kind: "click" | "read"): void => browser.act({ n, at: Date.now(), kind, front: "page", ends: "done" });
    step(2, "read");
    await see(page.getByText("Read the page"));
    await typesThere(page);
    await page.keyboard.type("y");
    await did("down y", "up y");
    await see(page.getByText("You are using it"));
    // but once it has pressed something there, what they type on would go wherever that has put the caret
    browser.put({ taken: false });
    step(3, "click");
    await until(async () => !await field(page).evaluate((field) => field === field.ownerDocument.activeElement));
    await page.keyboard.type("z");
    await did();
    await page.mouse.click(...at(0.25, 0.5));
    await did("down 0.25,0.50 0 of 1 x1", "up 0.25,0.50 0 of 0 x1");
    await typesThere(page);
    // nor do they have to wait where it waits for them
    browser.put({ waits: true });
    await goesOn.click();
    await did("give");
    await see(page.getByText("Claude Code is using it"));
    await gone(goesOn);
    // what stands over the page is the page's too
    await button(page, "Previous page").click();
    await did("back");
    await see(page.getByText("You are using it"));
    browser.put({ taken: false });
    await address(page).fill("example.com/other");
    await did();
    await page.keyboard.press("Enter");
    await did("use", "open");
    await until(async () => await address(page).inputValue() === "example.com/other");
  } },

  "a web page beside a chat: on a tablet the shortcut for the address has its field come, also where that says what an agent does there": { size: { width: 1000, height: 1300 }, device: { platform: "iPhone", touch: 5 }, async walk({ page, pc, open }) {
    const browser = await atWork(page, pc), did = news(browser);
    pc.put({ ...pc.entities.get("pc") as Pc, browses: true, glances: true });
    browser.put({ taken: true });
    await open(PLACE);
    await see(picture(page));
    await button(page, "Keyboard").click();
    await typesThere(page);
    // its agent goes on, and has done nothing yet: the keyboard is where it was
    browser.put({ taken: false });
    await see(page.getByText("Claude Code is using it"));
    await gone(address(page));
    await typesThere(page);
    await page.keyboard.press("Meta+l");
    await until(async () => await address(page).evaluate((field) => field === field.ownerDocument.activeElement));
    await page.keyboard.press("Escape");
    await see(page.getByText("Claude Code is using it"));
    await gone(address(page));
    await did();
  } },

  "a web page beside a chat: on a PC with an older Ovis the first press takes the page over, which is theirs until they give it back": { ...PC, async walk({ page, pc, open }) {
    const browser = await atWork(page, pc), did = news(browser);
    browser.put({ shared: undefined });
    await open(PLACE);
    await fills(page, browser);
    await see(page.getByText("Claude Code is using it"));
    await page.mouse.click(...(await within(page))(0.5, 0.5));
    await did("take", "down 0.50,0.50 0 of 1 x1", "up 0.50,0.50 0 of 0 x1");
    await see(page.getByText("You are using it"));
    await see(page.getByText("Claude Code cannot see it meanwhile", { exact: true }));
    await typesThere(page);
    await page.keyboard.type("a");
    await did("down a", "up a");
    await button(page, "Give back").click();
    await did("give");
    await see(page.getByText("Claude Code is using it"));
    equal(await button(page, "Give back").count(), 0);
  } },

  "a web page beside a chat: what is marked there comes into the clipboard, and a text goes there only as a key pastes it": { ...PC, async walk({ page, pc, open }) {
    // where a page may write there at once, as over https, and where only a press lets it
    await page.addInitScript(() => {
      const took: string[] = [];
      Object.assign(globalThis, { took });
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
        write: async ([item]: ClipboardItem[]) => { took.push(await (await item!.getType("text/plain")).text()); }, writeText: async (text: string) => { took.push(text); },
      } });
    });
    const took = (): Promise<string[]> => page.evaluate("took"), browser = await atWork(page, pc), did = news(browser);
    browser.put({ taken: true });
    await open(PLACE);
    await fills(page, browser);
    await page.mouse.click(...(await within(page))(0.5, 0.5));
    await typesThere(page);
    await did("move 0.50,0.50 0 of 0 x0", "down 0.50,0.50 0 of 1 x1", "up 0.50,0.50 0 of 0 x1");
    browser.marked = "한빛소프트\nPayments";
    await page.keyboard.press("Control+c");
    await until(async () => (await took()).length === 1);
    // it is read before the page is told of the key, which may take it away
    await did("down command+Control", "copy", "down command+c", "up command+c", "up Control");
    browser.marked = "cut";
    await page.keyboard.press("Control+x");
    await until(async () => (await took()).length === 2);
    await did("down command+Control", "copy", "down command+x", "up command+x", "up Control");
    // with nothing marked the clipboard keeps what it has, as in any browser
    browser.marked = "";
    await page.keyboard.press("Control+c");
    await did("down command+Control", "copy", "down command+c", "up command+c", "up Control");
    browser.marked = null;
    await page.keyboard.press("Control+c");
    await see(page.getByText("Not copied: too long, or in a part of another site"));
    await did("down command+Control", "copy", "down command+c", "up command+c", "up Control");
    deepEqual(await took(), ["한빛소프트\nPayments", "cut"]);
    const pastes = await clipboard(page);
    await pastes("여러 줄\n둘째 줄");
    await did("down command+Control", "text 여러 줄\n둘째 줄", "up Control");
    // it goes nowhere by itself: Linux pastes with the middle button of a mouse too
    await page.evaluate(`document.activeElement.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true }))`);
    await page.keyboard.press("a");
    await did("down a", "up a");
    await pastes("가".repeat(500_001));
    await see(page.getByText("Too long to paste"));
    await did("down command+Control", "up Control");
  } },

  "a web page beside a chat: a Mac's keys go there as such, and lead back, on and to the address as in its own browsers": { size: PC.size, device: { platform: "MacIntel", touch: 0 }, async walk({ page, pc, open }) {
    const browser = await atWork(page, pc), did = news(browser);
    browser.put({ taken: true, forward: true });
    await open(PLACE);
    await fills(page, browser);
    await page.mouse.click(...(await within(page))(0.5, 0.5));
    await typesThere(page);
    await did("move 0.50,0.50 0 of 0 x0", "down 0.50,0.50 0 of 1 x1", "up 0.50,0.50 0 of 0 x1");
    await page.keyboard.press("Alt+Backspace");
    await did("down mac alt+Alt", "down mac alt+Backspace", "up alt+Backspace", "up Alt");
    // it says nothing of a key that comes up while ⌘ is down
    await page.keyboard.down("Meta");
    await page.keyboard.down("ArrowLeft");
    await page.keyboard.up("Meta");
    await did("down mac command+ArrowLeft", "up ArrowLeft");
    await page.keyboard.up("ArrowLeft");
    for (const [key, what] of [["Meta+[", "back"], ["Meta+]", "forward"], ["Meta+r", "reload"]] as const) {
      await page.keyboard.press(key);
      await did(what);
    }
    await page.keyboard.press("Meta+l");
    await until(() => address(page).evaluate((field) => field === field.ownerDocument.activeElement));
    await did();
  } },

  "a web page beside a chat: what its agent asks there hangs from the agent's sign, beside the site that it is on, until they go on in the page": { ...PC, async walk({ page, pc, open }) {
    const browser = await atWork(page, pc), did = news(browser), field = address(page), reason = "Sign in with the account of the company, and then type the code that comes to your phone. The form is there after that.";
    await open(PLACE);
    await see(picture(page));
    await until(async () => await field.inputValue() === "jobs.example.com/apply");
    const now = (): Promise<number[]> => picture(page).evaluate((canvas) => { const { x, y, width, height } = canvas.parentElement!.parentElement!.getBoundingClientRect(); return [x, y, width, height]; });
    const before = await now(), sign = button(page, "Waits for you"), asks = page.getByText(`“${reason}”`, { exact: true });
    // a web page is not pinned
    equal(await page.locator("[data-box]").getByRole("button", { name: "Keep it here" }).count(), 0);
    handsOver(pc, browser, reason);
    await see(asks);
    await see(page.getByText("When you are done, press this or just tell Claude Code. It cannot see the page until then"));
    await until(async () => await sign.getAttribute("aria-expanded") === "true");
    // a long name of a site loses its beginning: its end says whose it is, and nothing hangs over that
    browser.put({ url: "https://accounts.google.com.sign-in.example/login" });
    await until(async () => await field.inputValue() === "accounts.google.com.sign-in.example");
    equal(await field.evaluate((field) => getComputedStyle(field).direction), "rtl");
    const site = (await field.boundingBox())!;
    ok(await page.evaluate(({ x, y, width, height }) => document.elementFromPoint(x + width - 2, y + height / 2)?.tagName, site) === "INPUT");
    // it is folded away, and is there again by the sign
    await button(page, "Fold away").click();
    await gone(asks);
    await until(async () => await sign.getAttribute("aria-expanded") === "false");
    await sign.click();
    await see(asks);
    // whoever goes on in the page has read it, and that press is the page's
    await fills(page, browser);
    await page.mouse.click(...(await within(page))(0.25, 0.75));
    await gone(asks);
    await did("move 0.25,0.75 0 of 0 x0", "down 0.25,0.75 0 of 1 x1", "up 0.25,0.75 0 of 0 x1");
    // the whole address is there for whoever goes to it
    await sign.click();
    await field.click();
    equal(await field.inputValue(), "https://accounts.google.com.sign-in.example/login");
    await gone(asks);
    await page.keyboard.press("Escape");
    await sign.click();
    await button(page, "Hand it to Claude Code").click();
    await did("give");
    deepEqual(await now(), before);
  } },

  "a web page beside a chat: words that are no address are looked for, and one more page opens beside those that are there, as a tab of its own": { ...PC, async walk({ page, pc, open }) {
    const browser = pc.browser("pay"), did = news(browser), field = address(page), tabs = page.getByRole("navigation", { name: "Open pages" }), tab = (name: string) => tabs.getByRole("button", { name, exact: true }), agents = "An agent has it Apply for the job";
    browses(pc);
    pc.gone("question:q1");
    browser.tabs = [];
    await opensEmpty({ page, pc, open });
    browser.tabs = [{ id: "one", url: "https://duckduckgo.com/?q=aside", title: "aside at DuckDuckGo", on: true }, { id: "two", url: SITE, title: "Apply for the job", agent: true }];
    await field.fill("aside");
    await page.keyboard.press("Enter");
    await did("open");
    deepEqual(browser.did.at(-1), { type: "open", url: "https://duckduckgo.com/?q=aside" });
    await until(async () => await tab("aside at DuckDuckGo").getAttribute("aria-current") === "true");
    // what an agent works in is not closed from here
    equal(await button(page, "Close aside at DuckDuckGo").count(), 1);
    equal(await button(page, "Close Apply for the job").count(), 0);
    await see(page.getByText("You are using it"));
    await until(async () => browser.rooms.at(-1) === await field.evaluate((field) => { const { clientWidth, clientHeight } = field.closest("section")!.querySelector("canvas")!.parentElement!.parentElement!; return `${clientWidth}x${clientHeight}@1`; }));
    const rooms = [...browser.rooms];
    // one more: nothing goes anywhere before it has an address, and Escape leads back
    await button(page, "Open a new tab").click();
    await until(() => field.evaluate((field) => field === field.ownerDocument.activeElement));
    equal(await field.inputValue(), "");
    await until(async () => await tab("New tab").getAttribute("aria-current") === "true");
    await page.keyboard.press("Escape");
    await gone(tab("New tab"));
    await did();
    await typesThere(page);
    await button(page, "Open a new tab").click();
    await field.fill("example.com/second");
    // where there is no room for one more it is one more still that they try again
    browser.stands = true;
    await page.keyboard.press("Enter");
    await did("open");
    browser.say({ type: "failed", why: "full" });
    await see(page.getByText("That PC has as many pages open as it can. Close one first."));
    await until(async () => await tab("New tab").getAttribute("aria-current") === "true");
    equal(await field.inputValue(), "example.com/second");
    browser.stands = false;
    await field.click();
    await page.keyboard.press("Enter");
    await did("open");
    deepEqual(browser.did.at(-1), { type: "open", url: "https://example.com/second", chrome: null, tab: "new" });
    await until(async () => await tab("example.com").getAttribute("aria-current") === "true");
    await typesThere(page);
    pc.change("pay", { status: "working", since: Date.now() });
    await tab(agents).click();
    await did("show");
    await see(page.getByText("Claude Code is using it"));
    await tab("aside at DuckDuckGo").click();
    await did("show");
    await see(page.getByText("You are using it"));
    await button(page, "Close example.com").click();
    await did("close_tab");
    await gone(tab("example.com"));
    await see(tab(agents));
    // over an agent's stands a row that says what it does; one of theirs has none, and the same size again
    await until(() => browser.rooms.at(-1) === rooms.at(-1));
  } },

  "a web page beside a chat: where none is open the box asks where to go, and shows a site in the browser of the PC and a page that PC serves as it is": { ...PC, async walk({ page, pc, open }) {
    using served = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("<h1>Payments</h1>", { headers: { "content-type": "text/html" } }) });
    const browser = pc.browser("pay"), did = news(browser), field = address(page);
    browses(pc);
    pc.gone("question:q1");
    await opensEmpty({ page, pc, open });
    await see(page.getByText("A page that Claude Code opens shows here, too."));
    // nothing to press but where to write
    equal(await button(page, "Previous page").count() + await button(page, "Load again").count(), 0);
    await field.fill("file:///etc/passwd");
    await page.keyboard.press("Enter");
    await see(page.getByText("This address does not open here. One that does is example.com."));
    await did();
    await field.fill("example.com/apply");
    await page.keyboard.press("Enter");
    await did("open");
    deepEqual(browser.did[0], { type: "open", url: "https://example.com/apply" });
    // it is theirs from its beginning, and what they type goes there
    await see(page.getByText("You are using it"));
    await typesThere(page);
    equal(await field.inputValue(), "example.com/apply");
    browser.put({ title: "Apply", back: true });
    await see(page.getByRole("heading", { name: "Apply" }));
    await fills(page, browser);
    await button(page, "Previous page").click();
    await did("back");
    await typesThere(page);
    equal(await button(page, "Next page").isDisabled(), true);
    // the address again, all of it marked
    await page.keyboard.press("Control+l");
    await until(() => field.evaluate((field) => { const { selectionStart, selectionEnd, value } = field as unknown as { selectionStart: number; selectionEnd: number; value: string }; return value === "https://example.com/apply" && selectionStart === 0 && selectionEnd === value.length; }));
    await page.keyboard.press("Escape");
    await typesThere(page);
    await did("down command+Control", "up Control");
    // the PC could not do it
    browser.stands = true;
    for (const [why, words] of [["address", "This address does not open here. One that does is example.com."], ["full", "That PC has as many pages open as it can. Close one first."], ["stuck", "The page does not answer, so nothing more is sent to it just now."]] as const) {
      browser.say({ type: "failed", why });
      await see(page.getByText(words));
    }
    // what they named was a file, and the page stays: so does its address, but not before it has begun to go, also where it still loaded what was there
    for (const loading of [false, true]) {
      browser.put({ loading });
      // the page has heard of that by then: what it is told only after they named theirs is the beginning of that one
      await until(async () => await button(page, "Load again").locator(".animate-spin").count() === Number(loading));
      await field.fill("example.com/cv.zip");
      await page.keyboard.press("Enter");
      await did("open");
      browser.put({ loading: false });
      await page.waitForTimeout(100);
      equal(await field.inputValue(), "example.com/cv.zip");
      for (const loading of [true, false]) browser.put({ loading });
      await until(async () => await field.inputValue() === "example.com/apply");
    }
    // nothing has to be pressed for its agent to have it: it is there for that once they have said something to it
    browser.stands = false;
    equal(await button(page, "Hand it to Claude Code").count(), 0);
    browser.put({ taken: false });
    await see(page.getByText("Ask in the chat, and Claude Code goes on with it"));
    // another agent left it there: the one in the pane would begin in a page of its own
    browser.put({ other: true });
    await gone(page.getByText("Ask in the chat"));
    await button(page, "Close page").click();
    await see(page.getByText("No page is open here yet"));
    await field.fill(`localhost:${served.port}`);
    await page.keyboard.press("Enter");
    await see(page.frameLocator("iframe").getByRole("heading", { name: "Payments" }));
  } },

  "a web page beside a chat: whoever writes an address keeps the keyboard as the terminal beside it comes later, which hears nothing of that (#8956)": { ...PC, async walk({ page, pc, open }) {
    const field = address(page), terminal = page.getByRole("textbox", { name: "Terminal input" }), has = (one: Locator): Promise<boolean> => one.evaluate((one) => one === one.ownerDocument.activeElement);
    pc.browser("pay");
    browses(pc);
    pc.gone("question:q1");
    const comes = pc.hold(/\/face-/);
    await open(PLACE);
    await until(() => has(field));
    await page.keyboard.type("example.com/");
    comes();
    await until(async () => await terminal.count() > 0);
    // it would take it a moment later
    await Bun.sleep(500);
    await page.keyboard.type("apply");
    deepEqual([await field.inputValue(), pc.terminal("pay").typed], ["example.com/apply", ""]);
    // whoever goes to another pane from there types in that one
    await page.locator(".agents").getByRole("link", { name: "내보내기 버튼" }).click();
    await until(async () => new URL(page.url()).pathname.startsWith("/pane/export") && await terminal.count() === 1 && await has(terminal));
  } },

  "a web page beside a chat: what its agent does there is shown over it, of a secret field only that, and nothing of it stays as a person takes the page": { ...PC, async walk({ page, pc, open }) {
    const browser = await atWork(page, pc), at = { front: "page", document: "d1" }, step = (n: number, more: object): void => { browser.act({ n, at: Date.now(), kind: "click", ...at, ...more } as Parameters<typeof browser.act>[0]); };
    browser.put({ document: "d1" });
    await open(PLACE);
    await see(picture(page));
    const says = page.locator(".group\\/says"), opacity = (of: Locator): Promise<number> => of.evaluate((one) => Number(getComputedStyle(one).opacity));
    const room = await picture(page).boundingBox();
    /** What was said before that has come. */
    const hears = async (title: string): Promise<void> => { browser.put({ title }); await see(page.getByRole("img", { name: title, exact: true })); };
    step(1, { name: "Next", box: { x: .1, y: .5, width: .2, height: .05 } });
    await until(async () => await opacity(says) === 1);
    equal(await says.innerText(), "Press “Next”");
    // beside the button, once they have come there from the pointer, and in the row over the page for whoever does not see that
    await until(() => says.evaluate((one) => one.getAnimations().length === 0));
    const words = (await says.boundingBox())!, pressed = { x: room!.x + room!.width * .1, y: room!.y + room!.height * .5, width: room!.width * .2, height: room!.height * .05 };
    ok(words.x > pressed.x + pressed.width || words.x + words.width < pressed.x || words.y > pressed.y + pressed.height || words.y + words.height < pressed.y);
    await see(page.getByRole("status").getByText("Press “Next”"));
    // it takes no room of the page
    deepEqual(await picture(page).boundingBox(), room);
    step(1, { name: "Next", box: { x: .1, y: .5, width: .2, height: .05 }, ends: "failed", why: "covered" });
    await until(async () => await says.innerText() === "Press “Next”: something covers it");
    step(2, { kind: "type", name: "Password", secret: true, box: { x: .1, y: .7, width: .4, height: .05 }, ends: "done" });
    await until(async () => await says.innerText() === "Fill in a protected field");
    const full = await shot(page, { width: 600, height: 800, written: true }), empty = await shot(page, { width: 600, height: 800 }), hand = says.locator("xpath=following-sibling::div[1]");
    step(3, { name: "Go", box: { x: .1, y: .3, width: .2, height: .05 } });
    await until(async () => await opacity(says) === 1);
    // nor over what has come there since on the same page: they go, and the hand stays
    browser.draw(full);
    await until(async () => await opacity(says) === 0 && await opacity(hand) === 1);
    const { seen } = browser;
    browser.draw(empty);
    await until(() => browser.seen > seen);
    step(4, { name: "Back", box: { x: .1, y: .3, width: .2, height: .05 } });
    await until(async () => await opacity(says) === 1);
    // words that stood where nothing was do not lie over another page
    browser.put({ document: "d2" });
    browser.draw(await shot(page, { width: 600, height: 800, colour: "#123456" }));
    await until(async () => await opacity(says) === 0);
    step(5, { name: "On", document: "d2", box: { x: .1, y: .3, width: .2, height: .05 } });
    await until(async () => await opacity(says) === 1);
    // its agent leaves the page to nobody: nothing stands over it, also of what comes late
    browser.put({ driven: false });
    await until(async () => await opacity(says) === 0 && await opacity(hand) === 0);
    step(6, { name: "Late", document: "d2", box: { x: .1, y: .5, width: .2, height: .05 } });
    await hears("Left");
    await see(page.getByText("Ask in the chat, and Claude Code goes on with it"));
    deepEqual([await opacity(says), await opacity(hand)], [0, 0]);
    browser.put({ driven: true });
    step(7, { name: "Again", document: "d2", box: { x: .1, y: .3, width: .2, height: .05 } });
    await until(async () => await opacity(says) === 1 && await says.innerText() === "Press “Again”");
    await page.mouse.click(...(await within(page))(0.9, 0.9));
    await until(async () => await opacity(says) === 0);
    step(8, { name: "Never", document: "d2", box: { x: .1, y: .3, width: .2, height: .05 } });
    await hears("Taken");
    equal(await opacity(says), 0);
  } },

  "a web page beside a chat: an agent that hands its page over waits for an answer wherever somebody is, until they are done there": { ...PC, async walk({ page, pc, open }) {
    const browser = await atWork(page, pc), did = news(browser);
    await open("/pane/export");
    await see(page.locator(".agents").getByRole("link", { name: "결제 중복 막기" }));
    equal(await waits(page).count(), 0);
    handsOver(pc, browser, REASON);
    await see(waits(page));
    await see(note(page).getByText(quoted));
    equal(await note(page).getByText(AT_COMPUTER).count(), 0);
    await see(page.locator(".agents").getByRole("link", { name: /결제 중복 막기/ }).and(page.locator(`[title*="${quoted}"]`)));
    // what its screen asks comes first, and then the page is told again, which waits still
    pc.put(push("q2"));
    await see(note(page).getByText("Do you want to proceed?"));
    await gone(note(page).getByText(quoted));
    pc.gone("question:q2");
    await see(note(page).getByText(quoted));
    // it leads into the page, which stands beside its chat and says all of it by itself
    await view(page);
    await see(picture(page));
    const box = page.getByRole("region", { name: "Apply for the job" });
    await see(box.getByRole("status").getByText(quoted));
    await see(box.getByText(/^When you are done, press this or just tell Claude Code/));
    equal(await line(page).count(), 0);
    await gone(note(page));
    // without the box the terminal says so, and the chat, as long as it waits
    await button(page, "Close").last().click();
    await see(page.getByRole("status").getByText(quoted));
    equal(await line(page).count(), 0);
    await page.getByRole("link", { name: "Chat", exact: true }).first().click();
    await see(line(page).getByText(quoted));
    // it works on what somebody says to it meanwhile, and the page is told of all the while (#8250)
    const says = page.locator(".chat").getByText(/^Needs you/);
    await see(says);
    pc.change("pay", { status: "working", since: Date.now() });
    await gone(waits(page));
    await gone(says);
    await see(line(page).getByText(quoted));
    pc.change("pay", { status: "blocked" });
    await see(waits(page));
    await see(says);
    equal(await line(page).getByRole("button").count(), 0);
    await line(page).getByRole("link", { name: "Show it" }).click();
    await see(picture(page));
    await did();
    await button(page, "Hand it to Claude Code").click();
    await did("give");
    await gone(box.getByText(quoted));
    hasBack(pc, browser);
    await see(box.getByText("Claude Code is using it"));
    await gone(waits(page));
    // one that somebody uses by themselves has nobody's reason
    await page.mouse.click(...(await within(page))(0.5, 0.5));
    await see(box.getByText("You are using it"));
    equal(await button(page, "Hand it to Claude Code").count(), 0);
    equal(await waits(page).count(), 0);
  } },

  "a web page beside a chat: a window that the page opens stands in its place until it closes, and whoever has the page closes it": { ...PC, async walk({ page, pc, open }) {
    const browser = await atWork(page, pc), did = news(browser), closes = button(page, "Close window"), boxOf = (name: string): Locator => page.getByRole("region", { name });
    handsOver(pc, browser, REASON);
    await open(PLACE);
    await fills(page, browser);
    await see(boxOf("Apply for the job").getByRole("status").getByText(quoted));
    equal(await closes.count(), 0);
    const before = { url: SITE, title: "Apply for the job", back: true, loading: false, front: "page", window: undefined, blank: undefined }, site = async (): Promise<string> => (await address(page).inputValue()).split("/")[0]!, its = await site();
    // it can be closed as soon as it comes. What is still to be seen of the one behind it has the name and the address of that
    browser.put({ url: "https://accounts.example.com/login", title: "", back: false, loading: true, ...LOGIN });
    await see(closes);
    await see(boxOf("Apply for the job"));
    equal(await site(), its);
    // its page takes long to come: nothing of the one behind it is shown any more
    browser.put({ blank: true });
    await gone(picture(page));
    await see(page.getByText("Opening…"));
    equal(await site(), "accounts.example.com");
    browser.put({ title: "Sign in", loading: false, blank: undefined });
    await fills(page, browser, "#3d4f9f");
    // what the agent asked for stands there still
    await see(boxOf("Sign in").getByRole("status").getByText(quoted));
    await page.mouse.click(...(await within(page))(0.25, 0.5));
    await page.keyboard.type("k");
    await did("move 0.25,0.50 0 of 0 x0", "down 0.25,0.50 0 of 1 x1", "up 0.25,0.50 0 of 0 x1", "down k", "up k");
    await closes.click();
    await did("close_window login");
    // once it has closed, what is still to be seen is it
    browser.put(before);
    await gone(closes);
    equal(await site(), "accounts.example.com");
    await fills(page, browser);
    await see(boxOf("Apply for the job").getByRole("status").getByText(quoted));
    equal(await site(), its);
    // the keys go on there
    await typesThere(page);
    // while the agent has it, its windows are the agent's
    hasBack(pc, browser);
    browser.put({ url: "https://accounts.example.com/login", title: "Sign in", ...LOGIN });
    await fills(page, browser, "#3d4f9f");
    await see(boxOf("Sign in").getByText("Claude Code is using it"));
    equal(await closes.count(), 0);
  } },

  "a web page beside a chat: what a script of the page says or asks stands over it as the page's words, and whoever has the page answers": { ...PC, async walk({ page, pc, open }) {
    const browser = await atWork(page, pc), did = news(browser), asked = page.getByRole("alertdialog");
    /** the buttons and the words of what is asked, whose first line says who asks */
    const says = async (...all: string[]): Promise<void> => { await until(async () => (await asked.locator("p, button").allTextContents()).join("|") === all.join("|")).catch(async () => deepEqual(await asked.locator("p, button").allTextContents(), all)); };
    const has = (name: string): Promise<void> => until(() => button(page, name).evaluate((button) => button === button.ownerDocument.activeElement));
    await open();
    await page.getByRole("link", { name: "Show it" }).click();
    await fills(page, browser);
    // its agent is at work there, and may answer: so may they, but it takes the keyboard from nobody who has not been in the page
    browser.put({ dialog: { id: "1", kind: "confirm", from: "jobs.example.com", says: "Send it now?\nNobody can take it back." } });
    await says("jobs.example.com says", "Send it now?\nNobody can take it back.", "Cancel", "OK");
    equal(await button(page, "OK").evaluate((button) => button === button.ownerDocument.activeElement), false);
    await button(page, "OK").click();
    await did("answer 1 true");
    await gone(asked);
    await typesThere(page);

    // what they write in it goes nowhere else, and the page has the keyboard again after it
    browser.put({ dialog: { id: "2", kind: "prompt", from: "", says: "Your name?", value: "Kim" } });
    await says("This page says", "Your name?", "Cancel", "OK");
    await until(() => page.getByRole("textbox", { name: "Your answer" }).evaluate((field) => field === field.ownerDocument.activeElement));
    await page.keyboard.type("lee");
    await page.keyboard.press("Enter");
    await did("answer 2 true lee");
    await typesThere(page);
    // a key that they hold down there since before it came answers nothing, and Escape says no
    for (const [id, key] of [["3", "Enter"], ["7", "Escape"]] as const) {
      await page.keyboard.down(key);
      browser.put({ dialog: { id, kind: "confirm", from: "jobs.example.com", says: "Once more?" } });
      await has("OK");
      await page.keyboard.down(key);
      await page.keyboard.up(key);
      await page.keyboard.press("Escape");
      await did(`down ${key}`, `up ${key}`, `answer ${id} false`);
      await typesThere(page);
    }
    // it may go without them, as where they have answered it on another device
    browser.put({ dialog: { id: "8", kind: "confirm", from: "jobs.example.com", says: "Once more?" } });
    await has("OK");
    browser.put({ dialog: undefined });
    await gone(asked);
    await typesThere(page);
    // given back there too, and theirs again later, it takes the keyboard from nobody who writes elsewhere by then
    browser.put({ dialog: { id: "9", kind: "confirm", from: "jobs.example.com", says: "Once more?" } });
    await has("OK");
    browser.put({ taken: false, dialog: undefined });
    await gone(asked);
    await box(page).click();
    browser.put({ taken: true });
    await see(page.getByText("You are using it"));
    await page.keyboard.type("wait");
    equal(await box(page).inputValue(), "wait");
    await box(page).fill("");
    await did();
    await page.mouse.click(...(await within(page))(0.5, 0.5));
    await did("move 0.50,0.50 0 of 0 x0", "down 0.50,0.50 0 of 1 x1", "up 0.50,0.50 0 of 0 x1");
    // the page's own words are not asked where it may be left
    browser.put({ dialog: { id: "4", kind: "leave", from: "jobs.example.com", says: "" } });
    await says("jobs.example.com", "Leave this page?\nWhat you wrote there may be lost.", "Stay", "Leave");
    await button(page, "Stay").click();
    await did("answer 4 false");
    await typesThere(page);

    // whoever writes to the agent goes on with that, and a page that asks again and again can be left
    await box(page).click();
    browser.stands = true;
    browser.put({ dialog: { id: "5", kind: "alert", from: "jobs.example.com", says: "Hello" } });
    await says("jobs.example.com says", "Hello", "OK");
    await page.keyboard.type("go on");
    equal(await box(page).inputValue(), "go on");
    await did();
    await button(page, "OK").click();
    await did("answer 5 true");
    // whoever has gone elsewhere by the time the page hears them again stays there too, and else it has the keyboard
    await address(page).click();
    await page.keyboard.type("example");
    browser.put({ dialog: undefined });
    await gone(asked);
    await page.keyboard.type(".org");
    equal(await address(page).inputValue(), "example.org");
    await did();
    await page.keyboard.press("Escape");
    await typesThere(page);
    browser.put({ dialog: { id: "6", kind: "alert", from: "jobs.example.com", says: "Hello again" } });
    await says("jobs.example.com says", "Hello again", "OK");
    await address(page).fill("example.com");
    await page.keyboard.press("Enter");
    await did("open");
  } },

  "a web page beside a chat: what a list or a date of the page has to choose from stands where that field is, for keys and mouse alike, and closes as in any browser": { ...PC, async walk({ page, pc, open }) {
    const browser = await atWork(page, pc), did = news(browser), list = page.getByRole("listbox", { name: "Your choice" }), option = (name: string): Locator => list.getByRole("option", { name, exact: true });
    /** the options as they stand there, with the one that the keys are at */
    const says = async (...all: string[]): Promise<void> => { const now = (): Promise<string[]> => list.locator("li").evaluateAll((rows) => rows.map((row) => `${row.hasAttribute("data-at") ? "> " : ""}${row.textContent}`)); await until(async () => (await now()).join() === all.join()).catch(async () => deepEqual(await now(), all)); };
    const has = (what: Locator): Promise<void> => until(() => what.evaluate((one) => one === one.ownerDocument.activeElement));
    /** What they do while there is no connection. */
    const without = async (does: () => Promise<void>): Promise<void> => {
      const lost = page.getByText("Connection lost. Coming back…");
      pc.off = true;
      pc.cut();
      await see(lost);
      await does();
      pc.off = false;
      await gone(lost);
    };
    browser.put({ taken: true });
    await open();
    await page.getByRole("link", { name: "Show it" }).click();
    await fills(page, browser);
    const at = await within(page), place = { x: 0.1, y: 0.2, width: 0.4, height: 0.05 }, press = async (down: number): Promise<void> => { await page.mouse.click(...at(0.3, down)); };
    const options = [{ label: "Where to" }, { label: "Seoul", group: "Near" }, { label: "Suwon", group: "Near" }, { label: "Busan", group: "Far" }, { label: "Jeju", group: "Far", off: true as const }, { label: "Sokcho", group: "Far" }], where = { ...place, kind: "list" as const, value: "1", options };
    await press(0.225);
    await did("move 0.30,0.22 0 of 0 x0", "down 0.30,0.22 0 of 1 x1", "up 0.30,0.22 0 of 0 x1");
    browser.put({ pick: { id: "1", ...where } });
    await says("Where to", "Near", "> Seoul", "Suwon", "Far", "Busan", "Jeju", "Sokcho");
    await has(list);
    // as wide as the field at least, and right under it
    const under = (await list.boundingBox())!, [left, top] = at(0.1, 0.25), [right] = at(0.5, 0.25);
    ok(Math.abs(under.x - left) < 1.5 && Math.abs(under.y - top) < 1.5 && under.width > right - left - 1.5, JSON.stringify([under, left, top, right]));
    // the keys go past what cannot be had, and letters to what begins with them
    for (const [keys, ...rows] of [["End ArrowUp", "Where to", "Near", "Seoul", "Suwon", "Far", "> Busan", "Jeju", "Sokcho"], ["s", "Where to", "Near", "Seoul", "Suwon", "Far", "Busan", "Jeju", "> Sokcho"], ["u", "Where to", "Near", "Seoul", "> Suwon", "Far", "Busan", "Jeju", "Sokcho"], ["Home ArrowDown", "Where to", "Near", "> Seoul", "Suwon", "Far", "Busan", "Jeju", "Sokcho"]] as const) {
      for (const key of keys.split(" ")) await page.keyboard.press(key);
      await says(...rows);
    }
    await page.keyboard.press("PageDown");
    await page.keyboard.press("Enter");
    // it is gone at once, and the page has the keyboard
    await gone(list);
    await typesThere(page);
    await did("pick 1 5");
    // nothing is chosen anew, by the key that opened it neither, which is down still
    await page.keyboard.down("Enter");
    browser.put({ pick: { id: "2", ...where } });
    await has(list);
    await page.keyboard.down("Enter");
    await see(list);
    await page.keyboard.up("Enter");
    await page.keyboard.press("Enter");
    await gone(list);
    await did("down Enter", "up Enter", "pick 2");
    // what the page is not told of is not chosen
    browser.put({ pick: { id: "9", ...where } });
    await has(list);
    await without(async () => { for (const key of ["ArrowDown", "Enter"]) await page.keyboard.press(key); });
    await says("Where to", "Near", "Seoul", "> Suwon", "Far", "Busan", "Jeju", "Sokcho");
    await page.keyboard.press("Enter");
    await gone(list);
    await typesThere(page);
    await did("pick 9 2");

    // with the mouse: what cannot be had stays, and one press is a choice
    browser.put({ pick: { id: "3", ...where } });
    await page.mouse.click(...await middle(option("Jeju")));
    await see(list);
    await page.mouse.click(...await middle(option("Busan")));
    await gone(list);
    await typesThere(page);
    await did("pick 3 3");
    // a press on the field closes it, and one elsewhere is the page's too
    browser.put({ pick: { id: "4", ...where } });
    await has(list);
    await press(0.225);
    await gone(list);
    await did("pick 4");
    browser.put({ pick: { id: "5", ...where } });
    await has(list);
    await press(0.1);
    await gone(list);
    await did("move 0.30,0.10 0 of 0 x0", "pick 5", "down 0.30,0.10 0 of 1 x1", "up 0.30,0.10 0 of 0 x1");
    // it opens where there is room for it, and says what it does not hold; it goes where the page has it no more
    browser.put({ pick: { id: "6", ...where, y: 0.9, options: Array.from({ length: 100 }, (_, n) => ({ label: `Town ${n}` })), value: "50", more: 20 } });
    await see(option("Town 50"));
    const above = (await list.boundingBox())!;
    ok(Math.abs(above.y + above.height - at(0, 0.9)[1]) < 1.5 && above.y >= at(0, 0)[1] - 1.5, JSON.stringify(above));
    await see(list.getByText("20 more do not fit here."));
    browser.put({ pick: undefined });
    await gone(list);
    await typesThere(page);
    await did();

    // a date has the field of this browser, which shows its calendar where it has one. As Safari it shows none over a field that has no place yet
    const date = page.locator("input[aria-label='Your choice']"), shown = await page.evaluateHandle(() => {
      interface Field { type: string; getBoundingClientRect: (this: Field) => unknown; showPicker?: (this: Field) => void }
      const shown: string[] = [], placed = new Set<Field>(), { prototype } = (globalThis as unknown as { HTMLInputElement: { prototype: Field } }).HTMLInputElement, { getBoundingClientRect } = prototype;
      prototype.getBoundingClientRect = function () { placed.add(this); return getBoundingClientRect.call(this); };
      prototype.showPicker = function () { if (placed.has(this)) shown.push(this.type); };
      return shown;
    });
    browser.put({ pick: { id: "7", ...place, kind: "date", value: "2026-12-27", min: "2026-12-01" } });
    await has(date);
    deepEqual([await date.getAttribute("type"), await date.inputValue(), await date.getAttribute("min"), await shown.jsonValue()], ["date", "2026-12-27", "2026-12-01", ["date"]]);
    await date.fill("2026-12-31");
    await did("pick 7 2026-12-31");
    await without(() => date.fill("2026-12-30"));
    equal(await date.inputValue(), "2026-12-31");
    await page.keyboard.press("Enter");
    await gone(date);
    await typesThere(page);
    await did("pick 7");
    // whoever writes to the agent goes on with that
    await box(page).click();
    browser.put({ pick: { id: "8", ...where } });
    await see(list);
    await page.keyboard.type("go on");
    equal(await box(page).inputValue(), "go on");
    await did();
  } },

  "a web page beside a chat: a file that the page asks for is picked on this device or found on its PC, and goes there as it is, or none does": { ...PC, async walk({ page, pc, open }) {
    const browser = await atWork(page, pc), did = news(browser), card = page.getByRole("dialog", { name: "jobs.example.com" }), picker = card.locator("input[type=file]"), search = card.getByRole("combobox");
    const has = (what: Locator): Promise<void> => until(() => what.evaluate((one) => one === one.ownerDocument.activeElement)), asks = (id: string, more: object = {}): void => browser.put({ file: { id, from: "jobs.example.com", ...more } });
    /** the files of the PC that are named there, with the one that the keys are at */
    const says = async (...all: string[]): Promise<void> => { const now = (): Promise<string[]> => card.getByRole("option").evaluateAll((rows) => rows.map((row) => `${row.hasAttribute("data-at") ? "> " : ""}${[...row.children].map(({ textContent }) => textContent).filter(Boolean).join(" ")}`)); await until(async () => (await now()).join() === all.join()).catch(async () => deepEqual(await now(), all)); };
    /** the next piece is on its way until this is called */
    const holds = (): () => void => { const { promise, resolve } = Promise.withResolvers<boolean>(); pc.takes = () => promise; return () => { pc.takes = async () => true; resolve(true); }; };
    const chooses = (...files: (readonly [name: string, size: number])[]): Promise<void> => picker.evaluate((input, files) => {
      const all = new DataTransfer();
      for (const [name, size] of files) all.items.add(new File([new Uint8Array(size)], name));
      Object.assign(input, { files: all.files }).dispatchEvent(new Event("change", { bubbles: true }));
    }, files);
    for (const name of ["cv.pdf", "old/cv.pdf", "cover.pdf"]) pc.files.set(`/home/me/shop/docs/${name}`, "");
    browser.put({ taken: true });
    await open();
    await page.getByRole("link", { name: "Show it" }).click();
    await fills(page, browser);

    asks("1", { takes: ".pdf,image/*", many: true });
    await see(card.getByText("Choose files", { exact: true }));
    await has(button(page, "From this device…"));
    deepEqual(await picker.evaluate((input) => { const { accept, multiple } = input as unknown as { accept: string; multiple: boolean }; return [accept, multiple]; }), [".pdf,image/*", true]);
    // a picture stays as it is, of which an agent would get a smaller one
    const photo = await shot(page, { width: 900, height: 600 });
    let goesOn = holds();
    await picker.setInputFiles([{ name: "cv.pdf", mimeType: "application/pdf", buffer: Buffer.from("12345") }, { name: "me.jpg", mimeType: "image/jpeg", buffer: photo }]);
    await see(card.getByText("Uploading… 0 %"));
    await has(button(page, "Cancel"));
    goesOn();
    await did("files 1 /lent/cv.pdf /lent/me.jpg");
    deepEqual(pc.uploads, [{ name: "cv.pdf", size: 5 }, { name: "me.jpg", size: photo.length }]);
    await gone(card);
    await typesThere(page);

    // all of them or none
    asks("2", { many: true });
    await see(card);
    await chooses(["a.txt", 1], ["film.mov", 33 * 1024 * 1024]);
    await see(card.getByText("Too large: film.mov (33 MB). A file may have 32 MB."));
    await chooses(...Array.from({ length: 21 }, (_, n) => [`${n}.txt`, 1] as const));
    await see(card.getByText("A page can be given 20 files at a time."));
    // of those on the PC none goes that nobody has read here yet
    pc.delayMs = 1_500;
    await search.fill("cv");
    await page.keyboard.press("Enter");
    pc.delayMs = 0;
    await says("> cv.pdf docs", "cv.pdf docs/old");
    await did();
    await page.keyboard.press("ArrowDown");
    await says("cv.pdf docs", "> cv.pdf docs/old");
    await page.keyboard.press("Enter");
    await did("files 2 /home/me/shop/docs/old/cv.pdf");
    await gone(card);
    await typesThere(page);

    // the PC could not give it: they may pick another one, also by a path of what nobody lists
    browser.stands = true;
    asks("3");
    await see(card.getByText("Choose a file", { exact: true }));
    await chooses(["film.mov", 33 * 1024 * 1024]);
    await see(card.getByText("Too large: film.mov (33 MB). A file may have 32 MB."));
    await search.fill("cover");
    await card.getByRole("option", { name: /cover\.pdf/ }).click();
    await did("files 3 /home/me/shop/docs/cover.pdf");
    // a dialog that has come meanwhile hides the card, and not what became of the file
    browser.put({ dialog: { id: "1", kind: "alert", from: "jobs.example.com", says: "Only PDF" } });
    await see(page.getByRole("alertdialog"));
    browser.say({ type: "failed", why: "file" });
    await see(page.getByRole("status").getByText("The page did not get that file."));
    browser.put({ dialog: undefined });
    await see(card.getByText("The page did not get that file."));
    await search.fill("nothing");
    await see(card.getByText("No matching files."));
    await search.fill("~/Downloads/cv 2.pdf");
    await says("> cv 2.pdf ~/Downloads");
    await page.keyboard.press("Enter");
    await did("files 3 ~/Downloads/cv 2.pdf");
    browser.stands = false;
    browser.put({ file: undefined });
    await gone(card);

    // the connection is lost as they are handed in, and the PC may have none of them: they are once more, and where that fails too others can be picked
    browser.stands = true;
    asks("9");
    await see(card);
    await chooses(["a.txt", 1]);
    await did("files 9 /lent/a.txt");
    browser.cut();
    await did("files 9 /lent/a.txt");
    await see(card.getByText("Uploading… 100 %"));
    browser.say({ type: "failed", why: "file" });
    await see(card.getByText("The page did not get that file."));
    await see(button(page, "From this device…"));

    // another field asks before that is told of the one before: it is not told so of the new one, and what they send there goes on. What is told of a field is gone with it
    const failed = page.getByText("The page did not get that file.");
    asks("11");
    await gone(failed);
    await chooses(["a.txt", 1]);
    await did("files 11 /lent/a.txt");
    asks("12");
    await see(button(page, "From this device…"));
    goesOn = holds();
    await chooses(["b.txt", 1]);
    await see(card.getByText("Uploading… 0 %"));
    browser.say({ type: "failed", why: "file", file: "11" });
    browser.put({ title: "Second step" });
    await see(page.getByRole("img", { name: "Second step" }));
    await see(card.getByText("Uploading… 0 %"));
    equal(await failed.count(), 0);
    goesOn();
    await did("files 12 /lent/b.txt");
    browser.say({ type: "failed", why: "file", file: "12" });
    await see(card.getByText("The page did not get that file."));
    asks("13", { many: true });
    await see(card.getByText("Choose files", { exact: true }));
    equal(await failed.count(), 0);
    browser.stands = false;
    browser.put({ file: undefined });
    await gone(card);

    // nobody waits for the rest of one once they want none
    asks("4");
    await see(card);
    goesOn = holds();
    await chooses(["a.txt", 1]);
    await see(card.getByText("Uploading… 0 %"));
    await page.keyboard.press("Escape");
    await did("files 4");
    await gone(card);
    goesOn();
    asks("5", { folder: true });
    await see(card.getByText("The page wants a whole folder, which Ovis cannot give it."));
    equal(await picker.count(), 0);
    await has(button(page, "Cancel"));
    await page.keyboard.press("Enter");
    await did("files 5");
    await typesThere(page);

    // what a script says there comes first, and what they chose goes on its way behind that, as behind a window
    asks("6");
    await see(card);
    goesOn = holds();
    await chooses(["a.txt", 1]);
    await see(card.getByText("Uploading… 0 %"));
    browser.put({ front: "window", window: true, dialog: { id: "7", kind: "alert", from: "jobs.example.com", says: "Only PDF" } });
    await see(page.getByRole("alertdialog"));
    equal(await card.count(), 0);
    await button(page, "OK").click();
    await did("answer 7 true");
    await see(card.getByText("Uploading… 0 %"));
    await has(button(page, "Cancel"));
    // the two are numbered each by itself, and nothing of the one that goes first is left
    browser.put({ dialog: { id: "6", kind: "alert", from: "jobs.example.com", says: "Really" } });
    await see(page.getByRole("alertdialog"));
    goesOn();
    await did("files 6 /lent/a.txt");
    await button(page, "OK").click();
    await did("answer 6 true");
    await typesThere(page);
    equal(await page.locator(".box [role=dialog]").count(), 0);
    // it may go without them, with the page that asked
    asks("8");
    await search.fill("cover");
    browser.put({ file: undefined });
    await gone(card);
    await typesThere(page);

    // whoever presses one twice, as in a list of files, presses nothing in the page that it lay over
    asks("9");
    await search.fill("cover");
    await card.getByRole("option", { name: /cover\.pdf/ }).click();
    await did("files 9 /home/me/shop/docs/cover.pdf");
    await gone(card);
    await page.mouse.move(...(await within(page))(0.5, 0.5));
    for (const clickCount of [2, 1]) { await page.mouse.down({ clickCount }); await page.mouse.up({ clickCount }); }
    await did("move 0.50,0.50 0 of 0 x0", "down 0.50,0.50 0 of 1 x1", "up 0.50,0.50 0 of 0 x1");
    await box(page).click();
    asks("10");
    await see(card);
    await page.keyboard.type("go on");
    equal(await box(page).inputValue(), "go on");
    await did();
  } },

  "a web page beside a chat: where a file went that the page saved, or why it saved none, is said over the end of it until somebody has read that": { ...PC, async walk({ page, pc, open }) {
    const browser = await atWork(page, pc), did = news(browser), read = page.locator(".box").getByRole("button", { name: "Dismiss" });
    let last = 0;
    const says = async (note: Omit<NonNullable<NonNullable<ScriptedBrowser["page"]>["note"]>, "id">, words: string): Promise<void> => {
      browser.put({ note: { id: `${++last}`, ...note } });
      await see(page.getByText(words, { exact: true }));
    };
    await open(PLACE);
    await fills(page, browser);
    equal(await read.count(), 0);
    // its agent has the page, and goes on with it
    await says({ kind: "saving", name: "report.pdf" }, "Saving report.pdf…");
    await says({ kind: "saved", name: "report.pdf", folder: "~/Downloads" }, "report.pdf is saved in ~/Downloads on 쓰래드리퍼");
    await read.click();
    await gone(read);
    await did("read 2");
    await see(page.getByText("Claude Code is using it"));

    // whoever writes there goes on writing, and the last row of the page is under it only until then
    browser.put({ taken: true });
    const at = await within(page);
    await page.mouse.click(...at(0.5, 0.5));
    await typesThere(page);
    await did("move 0.50,0.50 0 of 0 x0", "down 0.50,0.50 0 of 1 x1", "up 0.50,0.50 0 of 0 x1");
    const long = `${"a very long name ".repeat(12)}(final).tar.gz`;
    await says({ kind: "saved", name: long, folder: "~/Downloads" }, `${long} is saved in ~/Downloads on 쓰래드리퍼`);
    equal(await read.locator("..").evaluate(({ scrollWidth, clientWidth }) => scrollWidth <= clientWidth), true);
    await read.click();
    await gone(read);
    await did("read 3");
    await typesThere(page);
    await page.mouse.click(...at(0.5, 0.99));
    await did("move 0.50,0.99 0 of 0 x0", "down 0.50,0.99 0 of 1 x1", "up 0.50,0.99 0 of 0 x1");
    await says({ kind: "unsaved", name: "report.pdf" }, "report.pdf could not be saved on 쓰래드리퍼");
    await says({ kind: "large", name: "film.iso", most: 2 * 1024 ** 3 }, "film.iso is larger than 2 GB and was not saved");
    await says({ kind: "many", name: "11.txt", most: 10 }, "A page may save 10 files at a time. For more, press there again");
    await says({ kind: "windows", most: 5 }, "A page may have 5 windows open. Close one before it opens another");
    await says({ kind: "anew" }, "The Ovis browser on 쓰래드리퍼 has a new profile. Sign in to your sites once more");
    await says({ kind: "near" }, "A window was closed: in your own Chrome Ovis does not open itself");
    await says({ kind: "warned" }, "A window was closed: the Chrome on 쓰래드리퍼 warns of its site. Only you can go on there, in that Chrome itself");
    // what only a newer PC has words for
    browser.put({ note: { id: "9", kind: "moved" as "saved", name: "report.pdf" } });
    await gone(read);
    equal(await page.getByText("report.pdf").count(), 0);
  } },

  "a web page beside a chat: what somebody does there is meant for the window whose picture is before them, and a press for the page, also where the connection is lost, and a word for the one that they began it in": { ...PC, async walk({ page, pc, open }) {
    const browser = await atWork(page, pc), text = "hunter2", closes = button(page, "Close window");
    browser.put({ taken: true });
    await open(PLACE);
    await fills(page, browser);
    const at = await within(page), did = meant(browser), pastes = await clipboard(page);
    /** The connection is lost, and another one follows, on which no picture has come yet. */
    const comesBack = async (): Promise<void> => {
      const { length } = browser.viewers;
      browser.draw(null);
      browser.cut();
      await until(() => browser.viewers.length > length);
    };
    await page.mouse.click(...at(0.5, 0.5));
    await typesThere(page);
    await page.mouse.wheel(0, 100);
    await page.keyboard.press("a");
    await did("page: down", "page: wheel", "page: key");
    // they write a word as the window comes, which has it end where they began it, whatever they see by then
    await composes(page, "start", "");
    await composes(page, "update", "ㅎ");
    browser.put(LOGIN);
    await composes(page, "update", "하");
    await fills(page, browser, "#3d4f9f");
    await comesBack();
    browser.put({ title: "Sign in" });
    await see(page.getByRole("heading", { name: "Sign in" }));
    await composes(page, "end", "한");
    await composes(page, "start", "");
    await composes(page, "update", "ㄱ");
    await composes(page, "end", "글");
    await did("page: ㅎ…", "page: 하…", "page: 한", "login: ㄱ…", "login: 글");
    // the window has closed since, and there is no picture yet of what is behind it: they see it still
    await comesBack();
    browser.put({ front: "page", window: undefined });
    await gone(closes);
    await pastes(text);
    await page.mouse.click(...at(0.5, 0.5));
    await did("login: key", `login: ${text}`, "login: down");
    await fills(page, browser);
    await pastes(text);
    await did("page: key", `page: ${text}`);
    // where nothing is to be seen there is nothing to paste it into
    browser.put({ ...LOGIN, blank: true });
    await gone(picture(page));
    await pastes(text);
    browser.put({ blank: undefined, document: "first" });
    await fills(page, browser, "#3d4f9f");
    await page.mouse.click(...at(0.5, 0.5));
    // another page has come there, which they do not see yet: they type on in that one, and press none but the one that they see
    browser.put({ document: "next", title: "Welcome back" });
    await see(page.getByRole("heading", { name: "Welcome back" }));
    await page.keyboard.press("a");
    await page.mouse.click(...at(0.5, 0.5));
    const { seen } = browser;
    await fills(page, browser);
    await until(() => browser.seen > seen);
    await page.mouse.click(...at(0.5, 0.5));
    await did("login: down on first", "login: key", "login: down on first", "login: down on next");
  } },

  "a web page beside a chat: over the terminal of its agent it says so too, and what is typed there goes to the terminal": { ...PC, async walk({ page, pc, open }) {
    const browser = await atWork(page, pc), terminal = pc.terminal("pay"), reason = page.getByRole("status").getByText(quoted);
    terminal.print("$ ");
    await open("/pane/pay/terminal");
    await until(() => terminal.opened > 0);
    handsOver(pc, browser, REASON);
    // the page comes beside the terminal by itself and says it there
    await see(picture(page));
    await see(reason);
    equal(await page.getByRole("link", { name: "Show it" }).count(), 0);
    // its screen asks nothing: an Enter goes there as ever
    await page.locator(".face, main").first().waitFor();
    await page.keyboard.type("go on");
    await page.keyboard.press("Enter");
    await until(() => terminal.typed === "go on\r");
    // whoever closes that is told over the terminal, and not shown it again
    await button(page, "Close").last().click();
    await see(page.getByRole("link", { name: "Show it" }));
    await see(reason);
    await page.getByRole("button", { name: "Dismiss", exact: true }).click();
    await gone(reason);
    equal(await picture(page).count(), 0);
    // the next one is another
    hasBack(pc, browser);
    await Bun.sleep(5);
    handsOver(pc, browser, "And sign here");
    await see(picture(page));
    await see(page.getByText("“And sign here”"));
    await gone(page.getByRole("link", { name: "Show it" }));
  } },

  "a web page under a file beside a chat: the line between them is drawn up, and the page gets that height, also once it is loaded or opened again; a double click makes both even": { ...PC, async walk({ page, pc, open }) {
    pc.files.set("/home/me/shop/plan.md", `# A plan\n\n${"One more line.\n\n".repeat(80)}`);
    await open("/pane/pay/file/plan.md");
    await see(page.getByRole("heading", { name: "A plan" }));
    const line = page.getByRole("separator", { name: /^Height of these two boxes/ }), file = page.locator("[data-box]", { has: page.getByRole("heading", { name: "A plan" }) }), web = page.locator("[data-box]", { has: picture(page) });
    // one alone has all of it, and there is nothing to draw
    equal(await line.count(), 0);
    const browser = await atWork(page, pc), heights = async (): Promise<[number, number]> => [(await file.boundingBox())!.height, (await web.boundingBox())!.height];
    browser.put({ taken: true });
    const before = await fills(page, browser), even = await heights(), is = (...want: [number, number]): Promise<void> => until(async () => (await heights()).every((height, i) => Math.abs(height - want[i]!) < 2));
    ok(Math.abs(even[0] - even[1]) < 2, even.join(" and "));
    const draws = async (by: number): Promise<void> => {
      const [x, y] = await middle(line);
      await page.mouse.move(x, y);
      const pressed = browser.did.length;
      await page.mouse.down();
      await page.mouse.move(x, y + by, { steps: 8 });
      // the mouse is the line's all the way, also over the page
      equal(browser.did.length, pressed);
      await page.mouse.up();
    };
    await draws(-150);
    await is(even[0] - 150, even[1] + 150);
    // the line goes by whole pixels, and a half of one may have been there before
    const { height } = await fills(page, browser);
    ok(Math.abs(height - before.height - 150) <= 1, `${before.height} to ${height}`);
    // neither goes away, however far it is drawn
    await draws(-2_000);
    await is(192, even[0] + even[1] - 192);
    await draws(2_000);
    await is(even[0] + even[1] - 192, 192);
    await page.mouse.dblclick(...await middle(line));
    await is(...even);
    // the keys move it as well
    await line.focus();
    for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowUp");
    await is(even[0] - 80, even[1] + 80);
    await page.reload();
    await see(picture(page));
    await is(even[0] - 80, even[1] + 80);
    await web.getByRole("button", { name: "Close", exact: true }).click();
    await until(async () => await line.count() === 0 && Math.abs((await file.boundingBox())!.height - even[0] - even[1]) < 2);
    await button(page, "More").first().click();
    await page.getByRole("menuitem", { name: "Web page" }).click();
    await until(async () => await line.count() === 1 && Math.abs((await file.boundingBox())!.height - even[0] + 80) < 2);
  } },

  "a web page under two files beside a chat: a line that is drawn moves the two beside it alone, also where the window leaves one of them no more than the least": { size: { width: 1440, height: 1000 }, device: PC.device, async walk({ page, pc, open }) {
    const line = lines(page), goes = (to: string): Promise<void> => page.evaluate((to) => { history.pushState(null, "", to); dispatchEvent(new PopStateEvent("popstate")); }, to);
    for (const name of ["a", "b"]) pc.files.set(`/home/me/shop/${name}.md`, `# Plan ${name}`);
    browses(pc);
    await open("/pane/pay/file/a.md");
    await see(page.getByRole("heading", { name: "Plan a" }));
    await page.locator("[data-box]").getByRole("button", { name: "More" }).click();
    await page.getByRole("menuitem", { name: "Show on its own below" }).click();
    await goes("/pane/pay/file/b.md");
    await see(page.getByRole("heading", { name: "Plan b" }));
    await goes(PLACE);
    await until(async () => await line.count() === 2);
    const is = stand(page), even = (await heights(page))[0]!;
    await is(even, even, even);
    await draws(page, 0, -100);
    await is(even - 100, even + 100, even);
    await draws(page, 1, -30);
    await is(even - 100, even + 70, even + 30);
    // a lower window leaves the first one the least there may be, which is more than its part
    await page.setViewportSize({ width: 1440, height: 800 });
    await until(async () => Math.abs((await heights(page))[0]! - 192) < 1);
    const [first, second, third] = await heights(page) as [number, number, number];
    await draws(page, 0, 30);
    await is(first + 30, second - 30, third);
  } },

  "a web page under a file beside a chat: each tab has its heights as they were left, whatever is drawn in another one": { ...PC, async walk({ page, pc, open }) {
    const goes = async (pane: string): Promise<void> => { await page.locator(`[data-tab="${pane}-tab"] a`).first().click(); await see(page.locator(`[data-pane="${pane}"]`)); };
    /** The page comes from below, and the file stays where it is meanwhile, in every frame. */
    const web = async (): Promise<void> => {
      await page.evaluate(`{ const file = document.querySelector("[data-box]:not([hidden])"), { y } = file.getBoundingClientRect(); globalThis.leaps = []; globalThis.looks = true; const look = () => { const now = file.getBoundingClientRect().y; if (Math.abs(now - y) > 1) leaps.push(now - y); if (looks) requestAnimationFrame(look); }; look(); }`);
      await page.locator("header").getByRole("button", { name: "More", exact: true }).first().click();
      await page.getByRole("menuitem", { name: "Web page" }).click();
      await until(async () => await lines(page).count() === 1);
      await until(() => page.evaluate("document.getAnimations().every((one) => !one.effect?.target?.matches('[data-box]'))"));
      deepEqual(await page.evaluate("(looks = false, leaps)"), []);
    };
    pc.files.set("/home/me/shop/plan.md", "# A plan");
    pc.gone("question:q1");
    browses(pc);
    await open("/pane/pay/file/plan.md");
    await see(page.getByRole("heading", { name: "A plan" }));
    const is = stand(page), [all] = await heights(page) as [number];
    await web();
    await is(all / 2, all / 2);
    await draws(page, 0, -150);
    await is(all / 2 - 150, all / 2 + 150);
    // the file stands beside every tab, and has all of the room where there is no page
    await goes("export");
    await is(all);
    equal(await lines(page).count(), 0);
    // the next page is as high as the one before it
    await web();
    await is(all / 2 - 150, all / 2 + 150);
    await draws(page, 0, 250);
    await is(all / 2 + 100, all / 2 - 100);
    await goes("pay");
    await is(all / 2 - 150, all / 2 + 150);
    await goes("export");
    await is(all / 2 + 100, all / 2 - 100);
  } },

  "a web page beside a chat: once Ovis was started again it comes back into the box that stayed, whoever had it, and says so until somebody has read that (#9007)": { ...PC, async walk({ page, pc, open }) {
    const boxes = page.locator("[data-box]"), said = page.getByText("Reopened after Ovis restarted. What was typed here is gone");
    for (const taken of [false, true]) {
      const browser = await atWork(page, pc);
      browser.put({ taken, note: undefined });
      await open(PLACE);
      await see(picture(page));
      equal(await said.count(), 0);
      // the server is another one: it has the same panes, and no agent drives a page there
      pc.off = true;
      pc.cut();
      await see(page.locator("section.box").getByText("Connection lost. Coming back…"));
      browser.page = null;
      browser.draw(null);
      browser.put({ url: SITE, title: "Apply for the job", taken, note: { id: "1", kind: "reopened" } });
      pc.change("pay", { page: undefined });
      pc.off = false;
      await see(said);
      equal(await boxes.count(), 1);
      equal(await page.getByText("No page is open here yet").count(), 0);
      browser.draw(await shot(page, { width: 600, height: 800 }));
      await see(picture(page));
      await see(page.getByText(taken ? "You are using it" : "Ask in the chat, and Claude Code goes on with it"));
      await said.locator("..").getByRole("button", { name: "Dismiss", exact: true }).click();
      await gone(said);
      deepEqual(browser.did.at(-1), { type: "read", note: "1" });
    }
  } },

  "a web page beside a chat: one that a person has goes on with what they send there while another tab is open, whose agent has a page of its own": { ...PC, async walk({ page, pc, open }) {
    const browser = await atWork(page, pc), did = news(browser), uploads = page.getByText("Uploading… 0 %"), docs = page.getByRole("region", { name: "Docs" }), { promise, resolve } = Promise.withResolvers<boolean>();
    const other = pc.browser("export"), url = "https://docs.example.com/";
    browser.put({ taken: true });
    await open(PLACE);
    await fills(page, browser);
    browser.put({ file: { id: "1", from: "jobs.example.com" } });
    pc.takes = () => promise;
    await page.getByRole("dialog", { name: "jobs.example.com" }).locator("input[type=file]").setInputFiles([{ name: "cv.pdf", mimeType: "application/pdf", buffer: Buffer.from("12345") }]);
    await see(uploads);
    await page.locator(".agents").getByRole("link", { name: "내보내기 버튼" }).click();
    await until(() => new URL(page.url()).pathname.startsWith("/pane/export"));
    await gone(uploads);
    equal(await boxes(page).count(), 0);
    other.put({ url, title: "Docs", driven: true });
    pc.change("export", { page: { url, at: Date.now(), driven: "export" } });
    await see(docs);
    equal(await boxes(page).count(), 1);
    // nobody sees the other one, and no picture of it is sent for that long
    await until(() => browser.hidden && !other.hidden);
    resolve(true);
    await did("files 1 /lent/cv.pdf");
    equal(browser.viewers.length, 1);
    await page.locator(".agents").getByRole("link", { name: "결제 중복 막기" }).click();
    await see(page.getByText("You are using it"));
    await gone(docs);
    equal(await boxes(page).count(), 1);
    await until(() => !browser.hidden && other.hidden);
  } },

  "a web page beside a chat: each tab has its own, and it is there as it was left once that is open again": { ...PC, async walk({ page, pc, open }) {
    let asked = 0;
    using served = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: ({ url }) => { if (new URL(url).pathname === "/") asked += 1; return new Response(`<title>Shop</title><body style="height:4000px"><input aria-label="Name" style="margin-top:1500px">`, { headers: { "content-type": "text/html" } }); } });
    const site = `http://localhost:${served.port}/`, frame = page.frameLocator("[data-box]:not([hidden]) iframe"), name = frame.getByRole("textbox", { name: "Name" }), chat = page.locator("[data-pane]");
    pc.gone("question:q1");
    await page.addInitScript(`localStorage.setItem("ovis:settings", JSON.stringify({ shortcutOverrides: { "reopen-panel": "ctrl+alt+r" } }))`);
    browses(pc);
    const goes = async (pane: string): Promise<void> => { await page.locator(`[data-tab="${pane}-tab"] a`).first().click(); await see(page.locator(`[data-pane="${pane}"]`)); };
    const wide = async (): Promise<number> => (await chat.first().boundingBox())!.width;
    await open("/pane/retry");
    await see(chat);
    const all = await wide();
    await open(`/pane/pay/web/${encodeURIComponent(site)}`);
    // a terminal that comes meanwhile would take what is typed
    await until(async () => { await name.fill("Sam"); return await name.inputValue() === "Sam"; });
    await name.evaluate((field) => field.scrollIntoView({ block: "center" }));
    const at = (): Promise<number> => name.evaluate((field) => Math.round(field.ownerDocument.defaultView!.scrollY)), left = await at();
    ok(left > 0);
    // another tab has all of its room, and no page before somebody opens one there
    await goes("export");
    await until(async () => await boxes(page).count() === 0 && await wide() === all);
    const other = pc.browser("export");
    other.put({ url: SITE, title: "Apply for the job" });
    await page.getByRole("button", { name: "More", exact: true }).first().click();
    await page.getByRole("menuitem", { name: "Web page" }).click();
    await see(page.getByRole("region", { name: "Apply for the job" }));
    equal(await boxes(page).count(), 1);
    ok(await wide() < all);
    await goes("retry");
    await until(async () => await boxes(page).count() === 0 && await wide() === all);
    await goes("pay");
    await see(name);
    deepEqual([await name.inputValue(), await at(), asked, await boxes(page).count()], ["Sam", left, 1, 1]);
    // each is there once the window is loaded again as well
    await page.reload();
    await see(name);
    await goes("export");
    await see(page.getByRole("region", { name: "Apply for the job" }));
    equal(await boxes(page).count(), 1);
    // one that is closed is opened again beside its own tab alone
    await boxes(page).getByRole("button", { name: "Close", exact: true }).click();
    await until(async () => await boxes(page).count() === 0);
    await goes("pay");
    await see(name);
    await page.keyboard.press("Control+Alt+r");
    await goes("export");
    equal(await boxes(page).count(), 0);
    await page.keyboard.press("Control+Alt+r");
    await see(page.getByRole("region", { name: "Apply for the job" }));
  } },

  "a web page beside a chat: one that an agent of another tab begins to use changes nothing in sight, and stands there once that is open, until somebody closes it": { ...PC, async walk({ page, pc, pcs, open }) {
    const title = "Apply for the job", its = page.getByRole("region", { name: title }), goes = async (name: string, pane: string): Promise<void> => { await page.locator(".agents").getByRole("link", { name }).click(); await see(page.locator(`[data-pane="${pane}"]`)); };
    const mini = pcs.get("mini")!;
    browses(pc);
    browses(mini);
    await open("/pane/pay/changes");
    await see(boxes(page));
    for (const [on, pane, name] of [[pc, "export", "내보내기 버튼"], [pc, "refund", "환불 단추 만들기"], [mini, "flag", "--retry 옵션"]] as const) {
      on.browser(pane).put({ url: SITE, title, driven: true });
      on.change(pane, { page: { url: SITE, at: Date.now(), driven: pane } });
      // what an agent does next is told after that
      pc.change("pay", { title: `결제 ${pane}` });
      await see(page.getByRole("heading", { name: `결제 ${pane}` }));
      deepEqual([await boxes(page).count(), await its.count(), on.browser(pane).viewers.length], [1, 0, 0]);
      await goes(name, pane);
      await see(its);
      // what changed stands beside every tab of its workspace
      equal(await boxes(page).count(), pane === "export" ? 2 : 1);
      await boxes(page).filter({ has: its }).getByRole("button", { name: "Close", exact: true }).click();
      await gone(its);
      await goes("결제", "pay");
      await see(boxes(page));
      await goes(name, pane);
      equal(await its.count(), 0);
      await goes("결제", "pay");
    }
  } },

  "a web page beside a chat: the pages of a split tab stand there together, and one pane that has all the room has its own alone": { ...PC, async walk({ page, pc, open }) {
    const tab = { kind: "tab", id: "pay-tab", name: null, shape: { split: "right", share: 0.5, first: { pane: "pay" }, second: { pane: "export" } }, alone: null } as const, named = (name: string): Locator => page.getByRole("region", { name });
    await atWork(page, pc);
    pc.gone("tab:export-tab");
    pc.put(tab, { ...pc.entities.get("workspace:checkout") as Workspace, tabs: ["pay-tab", "retry-tab"] });
    const other = pc.browser("export");
    other.put({ url: "https://docs.example.com/", title: "Docs" });
    await open(PLACE);
    await see(named("Apply for the job"));
    // the agent of the pane beside it begins to use one
    pc.change("export", { page: { url: "https://docs.example.com/", at: Date.now(), driven: "export" } });
    await see(named("Docs"));
    await see(named("Apply for the job"));
    equal(await boxes(page).count(), 2);
    pc.put({ ...tab, alone: "pay" });
    await gone(named("Docs"));
    await see(named("Apply for the job"));
    pc.put(tab);
    await see(named("Docs"));
    await page.locator(".agents").getByRole("link", { name: "재시도 테스트" }).click();
    await until(async () => await boxes(page).count() === 0);
  } },

  "a web page beside a chat: what an agent asks in a second page is told as long as the first one that a person has stands there": { ...PC, async walk({ page, pc, open }) {
    const browser = await atWork(page, pc), terminal = pc.terminal("pay"), first = page.getByText("It is in another tab of the page beside this."), shows = page.getByRole("link", { name: "Show it" });
    terminal.print("$ ");
    browser.put({ taken: true });
    await open("/pane/pay");
    await see(line(page));
    // the PC shows the one that they had first, and tells of the other
    pc.change("pay", { status: "blocked", handed: { at: Date.now(), reason: REASON } });
    await see(page.getByText("You are using it"));
    await see(line(page).getByText(quoted));
    await see(line(page).getByText(await first.innerText()));
    equal(await shows.count(), 0);
    await page.getByRole("link", { name: "Terminal", exact: true }).first().click();
    await until(() => terminal.opened > 0);
    await see(page.getByText(quoted).filter({ visible: true }));
    await see(first.filter({ visible: true }));
    equal(await shows.count(), 0);
    browser.put({ waits: true });
    await button(page, "Hand it to Claude Code").click();
    await until(() => browser.did.at(-1)?.type === "give");
    browser.put({ url: "https://sign.example.com/", title: "Sign here", driven: true, taken: true, reason: REASON });
    await see(page.getByRole("region", { name: "Sign here" }).getByText(quoted));
    await gone(first);
    equal(await page.getByText(quoted).count(), 1);
    await page.getByRole("link", { name: "Chat", exact: true }).first().click();
    await see(page.locator(".composer"));
    equal(await line(page).count(), 0);
  } },

  "a web page beside a chat: a phone says that one which waits does so at a computer, and leads to nothing it cannot show": { size: { width: 390, height: 760 }, device: { platform: "iPhone", touch: 5 }, async walk({ page, pc, open }) {
    const browser = await atWork(page, pc);
    await open("/pane/export");
    await see(page.getByRole("heading", { name: "내보내기 버튼" }));
    handsOver(pc, browser, REASON);
    await see(note(page).getByText(quoted));
    await see(note(page).getByText(AT_COMPUTER));
    await tap(note(page).getByRole("link", { name: "View", exact: true }));
    await until(() => new URL(page.url()).pathname === "/pane/pay");
    await see(line(page).getByText(quoted));
    await see(line(page).getByText(AT_COMPUTER));
    equal(await page.getByRole("link", { name: "Show it" }).count(), 0);
    equal(await page.evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
    await page.getByRole("link", { name: /^Back/ }).tap();
    await see(waits(page));
    // somebody did it at a computer
    hasBack(pc, browser);
    await gone(waits(page));
    equal(browser.viewers.length, 0);
  } },

  "a web page beside a chat: on a phone one looks on, makes the page larger with two fingers, moves it with one, and goes back to the chat with a swipe": { size: { width: 390, height: 760 }, device: { platform: "iPhone", touch: 5 }, async walk({ page, pc, open }) {
    const browser = await atWork(page, pc);
    pc.put({ ...pc.entities.get("pc") as Pc, browses: true, glances: true });
    browser.put({ front: "page", document: "d1" });
    browser.draw(await shot(page, { width: 1280, height: 800, written: true }));
    await open();
    await tap(line(page).getByRole("link", { name: "Show it" }));
    await see(picture(page));
    /** Where that part of the page is on the screen. */
    const at = async (x: number, y: number): Promise<{ x: number; y: number; width: number }> => { const { x: left, y: top, width, height } = (await picture(page).boundingBox())!; return { x: left + x * width, y: top + y * height, width }; };
    await until(async () => Math.abs((await at(0, 0)).width - 390) < 4);
    // it keeps its size
    deepEqual([browser.rooms, await address(page).count()], [[], 0]);
    const press = (n: number, x: number, y: number): void => {
      const act = { n, at: Date.now(), kind: "click", name: `Go ${n}`, front: "page", document: "d1", box: { x, y, width: .08, height: .05 } } as const;
      browser.act(act);
      browser.act({ ...act, ends: "done" });
    };
    press(1, .8, .7);
    await see(page.getByText("Press “Go 1”"));
    // by itself it stays as it is
    const whole = await at(0, 0);
    ok(Math.abs(whole.width - 390) < 4);
    equal(await page.evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
    /** Each finger goes from the first to the last of its places, one after another. */
    const drags = (...fingers: (readonly [x: number, y: number])[][]): Promise<void> => picture(page).evaluate((canvas, fingers) => {
      const says = (type: string, id: number, [x, y]: readonly [x: number, y: number]): void => void canvas.dispatchEvent(new PointerEvent(type, { pointerId: id + 7, pointerType: "touch", clientX: x, clientY: y, bubbles: true }));
      fingers.forEach((all, id) => says("pointerdown", id, all[0]!));
      for (let step = 1; step < fingers[0]!.length; step++) fingers.forEach((all, id) => says("pointermove", id, all[step]!));
      fingers.forEach((all, id) => says("pointerup", id, all.at(-1)!));
    }, fingers);
    // what lies between two fingers stays there as they go apart
    const y = Math.round(whole.y) + 80, spot = { x: (200 - whole.x) / whole.width, y: (y - whole.y) / (whole.width * 800 / 1280) };
    await drags([[180, y], [160, y], [140, y]], [[220, y], [240, y], [260, y]]);
    const near = await at(spot.x, spot.y);
    deepEqual([Math.round(near.width / whole.width), Math.abs(near.x - 200) < 2, Math.abs(near.y - y) < 2], [3, true, true]);
    await drags([[100, 300], [130, 300], [160, 300]]);
    const moved = await at(spot.x, spot.y);
    deepEqual([Math.round(moved.x - near.x), Math.round(moved.y - near.y)], [60, 0]);
    // nor does the agent take it elsewhere
    press(2, .1, .1);
    await see(page.getByText("Press “Go 2”"));
    deepEqual(await at(spot.x, spot.y), moved);
    await drags([[60, y], [100, y], [180, y]], [[340, y], [300, y], [200, y]]);
    ok(Math.abs((await at(0, 0)).width - 390) < 4);
    // a page that becomes theirs under the finger keeps them there
    const finger = (type: string, x: number): Promise<void> => picture(page).evaluate((canvas, [type, x]) => { canvas.dispatchEvent(new PointerEvent(type, { pointerId: 7, pointerType: "touch", clientX: x, clientY: 300, bubbles: true })); }, [type, x] as const);
    await finger("pointerdown", 100);
    await finger("pointermove", 220);
    browser.put({ taken: true });
    await see(page.getByText("You are using it"));
    await finger("pointerup", 220);
    ok(Math.abs((await at(0, 0)).x - whole.x) < 2);
    equal(new URL(page.url()).pathname, "/pane/pay/web/-");
    browser.put({ taken: false });
    await gone(page.getByText("You are using it"));
    // where all of it is seen one finger leads back to the chat
    await drags([[100, 300], [160, 300], [220, 300]]);
    await until(() => new URL(page.url()).pathname === "/pane/pay");
    deepEqual([browser.did, browser.rooms], [[], []]);
  } },

  "a web page beside a chat: on a phone somebody joins its agent with a tap, presses, scrolls and writes with their fingers, and has it go on": { size: { width: 390, height: 760 }, device: { platform: "iPhone", touch: 5 }, async walk({ page, pc, open }) {
    const browser = await atWork(page, pc);
    pc.put({ ...pc.entities.get("pc") as Pc, browses: true, glances: true });
    browser.put({ front: "page", document: "d1", wide: 1280 });
    browser.draw(await shot(page, { width: 1280, height: 800 }));
    await open("/pane/pay/web/-");
    await see(picture(page));
    await see(page.getByText("Press or type in the page to use it yourself"));
    const did = (type: string): object[] => browser.did.filter((one) => one.type === type), { x, y, width, height } = (await picture(page).boundingBox())!, keys = button(page, "Keyboard");
    // a tap presses what is there, and has it be theirs; it brings no keyboard
    await page.touchscreen.tap(x + width / 4, y + height / 2);
    await see(page.getByText("You are using it"));
    // nothing moves under the finger as the address comes in place of what the agent does
    equal((await picture(page).boundingBox())!.y, y);
    await until(() => did("pointer").some((one) => "do" in one && one.do === "up"));
    const [press] = browser.did.filter((one) => one.type === "pointer" && one.do === "down");
    ok(press?.type === "pointer" && Math.abs(press.x - .25) < .01 && Math.abs(press.y - .5) < .02 && press.document === "d1");
    equal(await field(page).evaluate((field) => field === field.ownerDocument.activeElement), false);
    // one that goes up turns the page, as far as it went there
    const drag = (...all: number[]): Promise<void> => picture(page).evaluate((canvas, all) => {
      const says = (type: string, y: number): void => void canvas.dispatchEvent(new PointerEvent(type, { pointerId: 7, pointerType: "touch", clientX: 200, clientY: y, bubbles: true }));
      says("pointerdown", all[0]!);
      for (const y of all.slice(1)) says("pointermove", y);
      says("pointerup", all.at(-1)!);
    }, all);
    await drag(y + 200, y + 150, y + 100);
    await until(() => Math.abs(browser.did.reduce((sum, one) => one.type === "wheel" ? sum + one.down : sum, 0) - 100 * 1280 / width) < 2);
    // a mouse beside such a screen drags what is in the page
    const turned = did("wheel").length, before = did("pointer").length;
    await page.mouse.move(x + 40, y + 40);
    await page.mouse.down();
    await page.mouse.move(x + 100, y + 60, { steps: 3 });
    await page.mouse.up();
    await until(() => did("pointer").slice(before).some((one) => "do" in one && one.do === "up"));
    equal(did("wheel").length, turned);
    // Safari makes a press of two fingers that are lifted together
    const { length } = did("pointer");
    await picture(page).evaluate((canvas) => {
      const says = (type: string, pointerId: number, clientX: number): void => void canvas.dispatchEvent(new PointerEvent(type, { pointerId, pointerType: "touch", clientX, clientY: 200, bubbles: true }));
      for (const id of [7, 8]) says("pointerdown", id, 180 + (id - 7) * 40);
      for (const id of [7, 8]) says("pointerup", id, 180 + (id - 7) * 40);
      for (const type of ["mousemove", "mousedown", "mouseup", "click"]) canvas.dispatchEvent(new MouseEvent(type, { clientX: 200, clientY: 200, detail: 1, bubbles: true, cancelable: true }));
    });
    equal(did("pointer").length, length);
    // letters under 16 pixels have Safari enlarge all of the screen
    ok(await address(page).evaluate((one) => parseFloat(getComputedStyle(one).fontSize)) >= 16);
    // and across it does not lead away from what they do there
    equal(new URL(page.url()).pathname, "/pane/pay/web/-");
    await keys.tap();
    await typesThere(page);
    await page.keyboard.type("hi");
    await until(() => browser.did.filter((one) => one.type === "key" && one.do === "down").map((one) => "key" in one ? one.key : "").join("") === "hi");
    /** What stands in the page by all that it was told since. */
    const wrote = (from: number): string => {
      let text = "", open = "";
      for (const one of browser.did.slice(from)) {
        if (one.type === "composing") open = one.text;
        if (one.type === "text") { text += one.text; open = ""; }
        if (one.type === "key" && one.do === "down") text = one.key === "Backspace" ? text.slice(0, -1) : text + one.key;
      }
      return text + open;
    };
    /** As an iPhone tells of each key: it says of no letter that a syllable is written, and takes that back to put the next one there. It keeps the last one of a field, and puts it there again where that was emptied. */
    const strikes = (...keys: (readonly [key: string, takes: number, puts: string])[]): Promise<void> => page.evaluate((keys) => {
      const all = globalThis as { kept?: { field: Element; last: string } | undefined };
      for (const [key, takes, puts] of keys) {
        const field = document.activeElement as HTMLTextAreaElement, input = (inputType: string, value: string): void => { field.value = value; field.dispatchEvent(new InputEvent("input", { inputType, bubbles: true })); };
        const hears = (type: string): boolean => document.activeElement!.dispatchEvent(new KeyboardEvent(type, { key, bubbles: true, cancelable: true }));
        const { kept } = all, lost = kept?.field === field && !field.value.endsWith(kept.last) && /[ㄱ-힣]/.test(key) ? kept.last : "";
        if (hears("keydown") && (key === "Backspace" || hears("keypress"))) {
          if (takes || lost) input("deleteContentBackward", field.value.slice(0, -(takes || 1)));
          if (puts) input("insertText", field.value + lost + puts);
          all.kept = /[ㄱ-힣]$/.test(field.value) ? { field, last: field.value.slice(-1) } : undefined;
        }
        hears("keyup");
      }
    }, keys);
    const korean = browser.did.length;
    await strikes(["ㅇ", 0, "ㅇ"], ["ㅏ", 1, "아"], ["ㄴ", 1, "안"], ["ㄴ", 0, "ㄴ"], ["ㅕ", 1, "녀"], ["ㅇ", 1, "녕"]);
    await until(() => wrote(korean) === "안녕");
    // a letter of the last syllable, that syllable, and one that the page has for good
    await strikes(["Backspace", 1, "녀"]);
    await until(() => wrote(korean) === "안녀");
    await strikes(["Backspace", 1, "ㄴ"], ["Backspace", 1, ""], ["Backspace", 1, "아"]);
    await until(() => wrote(korean) === "아");
    await strikes(["ㅁ", 1, "암"], [" ", 0, " "], ["ㄱ", 0, "ㄱ"], ["ㅡ", 1, "그"]);
    await until(() => wrote(korean) === "암 그");
    // a tap elsewhere, or Enter: nothing of the last syllable comes along
    for (const ends of [() => page.touchscreen.tap(x + width / 2, y + height / 4), () => page.keyboard.press("Enter")]) {
      const ended = browser.did.length, over = (): boolean => browser.did.slice(ended).some((one) => (one.type === "pointer" || one.type === "key" && one.key === "Enter") && one.do === "up");
      await ends();
      await until(over);
      await until(async () => await page.evaluate(() => (document.activeElement as HTMLTextAreaElement).value) === " ");
      const from = browser.did.length;
      await strikes(["ㄴ", 0, "ㄴ"], ["ㅏ", 1, "나"]);
      await until(() => wrote(from) === "나");
      equal(browser.did.slice(from).some((one) => one.type === "key" && one.key === "Backspace"), false);
    }
    await typesThere(page);
    // the keyboard takes half of the room: what was pressed low on an enlarged page is seen over it
    await picture(page).evaluate((canvas, y) => {
      const says = (type: string, pointerId: number, clientX: number): void => void canvas.dispatchEvent(new PointerEvent(type, { pointerId, pointerType: "touch", clientX, clientY: y, bubbles: true }));
      for (const [type, by] of [["pointerdown", 20], ["pointermove", 60], ["pointerup", 60]] as const) for (const id of [7, 8]) says(type, id, 200 + (id === 7 ? -by : by));
    }, y + 200);
    await page.touchscreen.tap(200, y + 300);
    const low = async (): Promise<number> => { const now = (await picture(page).boundingBox())!; return now.y + now.height * place; }, large = (await picture(page).boundingBox())!, place = (y + 300 - large.y) / large.height;
    ok(large.width > 1_000);
    await page.setViewportSize({ width: 390, height: 420 });
    await until(async () => await low() < 400 && await low() > y);
    await page.setViewportSize({ width: 390, height: 760 });
    // the one of the two fields that has not the keys is nobody's to come to
    deepEqual(await page.locator("textarea[aria-hidden=true]").evaluateAll((all) => all.map((one) => (one as HTMLElement).tabIndex)), [-1]);
    // the keyboard of an Android phone tells of no key, but of what became of the field
    const taken = browser.did.length;
    await field(page).evaluate((field) => { (field as HTMLTextAreaElement).value = ""; field.dispatchEvent(new InputEvent("input", { inputType: "deleteContentBackward", bubbles: true })); });
    await until(() => ["down", "up"].every((what) => browser.did.slice(taken).some((one) => one.type === "key" && one.do === what && one.key === "Backspace")));
    await keys.tap();
    await until(async () => await field(page).evaluate((field) => field !== field.ownerDocument.activeElement));
    browser.put({ pick: { id: "p1", kind: "list", x: .1, y: .1, width: .1, height: .03, value: "0", options: [{ label: "One" }, { label: "Two" }] } });
    const two = page.getByRole("option", { name: "Two" });
    ok((await two.boundingBox())!.height >= 44);
    await two.tap();
    await until(() => browser.did.some((one) => one.type === "pick" && one.value === "1"));
    equal(await page.evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
    browser.put({ waits: true });
    await button(page, "Hand it to Claude Code").tap();
    await see(page.getByText("Claude Code is using it"));
    // where the agent asks for something there, all of the button that hands it back is on the screen
    handsOver(pc, browser, REASON);
    const hands = button(page, "Hand it to Claude Code");
    await see(hands);
    const all = (await hands.boundingBox())!;
    ok(all.x >= 0 && all.x + all.width <= 390, JSON.stringify(all));
    // the last thing done there is a "give" already, by the button before
    const given = did("give").length;
    await hands.tap();
    await until(() => did("give").length > given);
    hasBack(pc, browser);
    // of a terminal without an agent nobody would have it back, and they write there all the same
    browser.put({ taken: true, driven: false });
    pc.put({ ...pc.entities.get("pane:pay") as Pane, agent: null });
    await gone(button(page, "Hand it to Claude Code"));
    await keys.tap();
    await typesThere(page);
    // it had the size that it has all the while
    deepEqual(browser.rooms, []);
  } },

  "a web page beside a chat: who may only watch reads what an agent asks for there, and is sent nowhere for it": { ...PC, async walk({ page, pc, open }) {
    const browser = await atWork(page, pc);
    pc.watch = true;
    await open("/pane/export");
    await see(page.locator(".agents").getByRole("link", { name: "결제 중복 막기" }));
    handsOver(pc, browser, REASON);
    await see(note(page).getByText(quoted));
    await view(page);
    await see(line(page).getByText(quoted));
    equal(await line(page).getByRole("link").count(), 0);
    equal(await page.getByText(AT_COMPUTER).count(), 0);
  } },

  "a web page beside a chat: what only another PC reaches opens in the browser of that PC, unless a page is there": { ...PC, async walk({ page, pcs, open }) {
    const mini = pcs.get("mini")!, browser = mini.browser("flag"), url = "http://localhost:5173/", at = `/pc/mini/pane/flag/web/${encodeURIComponent(url)}`, opens = button(page, "Open it in the browser of 맥미니"), only = page.getByText("Only 맥미니 itself reaches this page.");
    await open(at);
    await see(only);
    // the Ovis there is older
    equal(await opens.count(), 0);
    browses(mini);
    await opens.click();
    await until(() => browser.did.length > 0);
    deepEqual(browser.did, [{ type: "open", url }]);
    await until(async () => await address(page).inputValue() === "localhost:5173");
    // it is asked for once: whoever closes that page is asked where to go
    browser.put(null);
    await see(page.getByText("No page is open here yet"));
    await button(page, "Close").last().click();
    await gone(address(page));
    await open("/pc/mini/pane/flag/web/-");
    await see(page.getByText("No page is open here yet"));
    // one that somebody has there is not sent away
    browser.put({ url: SITE, title: "Mine", taken: true });
    await open(at);
    await opens.click();
    await until(async () => await address(page).inputValue() === "jobs.example.com/apply");
    equal(browser.did.length, 1);
    // one that nobody has any more holds nobody up
    browser.put({ taken: false });
    await open(at);
    await opens.click();
    await until(() => browser.did.length > 1);
    // it stays as it was left, beside this one
    deepEqual(browser.did.slice(1), [{ type: "open", url, tab: "new" }]);
    await until(async () => await address(page).inputValue() === "localhost:5173");
    // but where it is that very page it is shown as it was left
    browser.put({ taken: false });
    await open(at);
    await opens.click();
    await until(async () => await address(page).inputValue() === "localhost:5173");
    await button(page, "Load again").click();
    await until(() => browser.did.length > 2);
    deepEqual(browser.did.slice(2), [{ type: "reload" }]);
    // nor does it say so where the agent has a page
    mini.change("flag", { page: { url: SITE, at: 1, driven: "flag" } });
    await open(at);
    await see(only);
    equal(await opens.count(), 0);
  } },

  "the last press on a web page is the agent's until its person keeps it for themselves in the settings, of a PC that shows such a page": { ...PC, async walk({ page, pc, open }) {
    const row = page.getByRole("switch", { name: "I press the last button myself" }), here = page.getByRole("radiogroup", { name: "Agents on a web page" });
    pc.gone("question:q1");
    await open("/settings/browser");
    await see(here);
    equal(await row.count(), 0);
    browses(pc);
    await see(row);
    equal(await row.isChecked(), false);
    // in sight at all times, and not only beside the mouse
    ok((await page.getByText("This is a rule the agents are told, not a lock.").boundingBox())!.width > 100);
    await row.click();
    await until(() => pc.preferences["pressLastMyself"] === true);
    equal(await row.isChecked(), true);
    // another device turns it off again, and it stands here as it is while these settings are open
    await fetch(new URL("/api/preferences", page.url()), { method: "PUT", body: JSON.stringify({ settings: { pressLastMyself: false } }) });
    await until(async () => !await row.isChecked());
    // who may only watch changes nothing
    pc.watch = true;
    await page.reload();
    await see(row);
    equal(await row.isDisabled(), true);
  } },

  "a web page beside a chat: its box says whether the agent is at work there, and to close it ends no page but one's own": { ...PC, async walk({ page, pc, open }) {
    const browser = await atWork(page, pc), did = news(browser), status = page.getByRole("region", { name: "Apply for the job" }).getByRole("status");
    await open(PLACE);
    await see(status.getByText("Claude Code is using it"));
    // its turn is over: nothing happens there, and the page is as any, whose mouse is nothing to anybody
    pc.change("pay", { status: "idle" });
    await gone(status.getByText("Claude Code is using it"));
    await see(status.getByText("Ask in the chat, and Claude Code goes on with it"));
    equal(await page.locator(".agent-edge").count(), 0);
    await fills(page, browser);
    browser.put({ shape: "pointer" });
    const at = await within(page);
    await page.mouse.move(...at(0.5, 0.25));
    await did("move 0.50,0.25 0 of 0 x0");
    equal(await picture(page).evaluate((canvas) => getComputedStyle(canvas).cursor), "pointer");
    await page.mouse.click(...at(0.5, 0.25));
    await did("move 0.50,0.25 0 of 0 x0", "down 0.50,0.25 0 of 1 x1", "up 0.50,0.25 0 of 0 x1");
    await see(status.getByText("You are using it"));
    await button(page, "Close").last().click();
    await gone(picture(page));
    await did();
    // of a terminal without an agent nobody would have it back
    const own = pc.browser("log"), done = news(own);
    own.put({ url: SITE, title: "Mine", taken: true });
    own.draw(await shot(page, { width: 600, height: 800 }));
    await open("/pane/log/web/-");
    await see(picture(page));
    await button(page, "Close").last().click();
    await done("close");
  } },

  "a web page beside a chat: without a connection the box says so and sends nothing, and then it goes on in the same place": { ...PC, async walk({ page, pc, open }) {
    const browser = await atWork(page, pc), did = news(browser);
    // a terminal beside it says the same in the same words, and is not back at the same moment
    const lost = page.locator("section.box").getByText("Connection lost. Coming back…");
    browser.put({ taken: true });
    await open(PLACE);
    await fills(page, browser);
    await page.mouse.click(...(await within(page))(0.5, 0.5));
    await did("move 0.50,0.50 0 of 0 x0", "down 0.50,0.50 0 of 1 x1", "up 0.50,0.50 0 of 0 x1");
    equal(await lost.count(), 0);
    pc.off = true;
    pc.cut();
    await see(lost);
    // what it looked like last stays, and what is done now would come late
    await see(picture(page));
    await page.keyboard.type("late");
    equal(await button(page, "Load again").isDisabled(), true);
    pc.off = false;
    await gone(lost);
    await page.keyboard.type("x");
    await did("down x", "up x");
    // an address may have gone with the connection: the box names the page that it shows. One that is typed now goes out once there is another
    const goesTo = async (to: string): Promise<void> => { await address(page).fill(to); await page.keyboard.press("Enter"); };
    browser.stands = true;
    await goesTo("example.com/gone");
    await did("open");
    equal(await address(page).inputValue(), "example.com/gone");
    pc.off = true;
    pc.cut();
    await see(lost);
    equal(await address(page).inputValue(), "jobs.example.com/apply");
    await goesTo("example.com/waits");
    equal(await address(page).inputValue(), "example.com/waits");
    pc.off = browser.stands = false;
    await did("open");
    deepEqual(browser.did.at(-1), { type: "open", url: "https://example.com/waits" });
    await gone(lost);
    equal(await address(page).inputValue(), "example.com/waits");
    // nor does it name another page that has come since, and that it was shown nothing of
    await fills(page, browser);
    browser.put({ url: `${SITE}/sent`, title: "Sent" });
    await until(async () => await address(page).inputValue() === "jobs.example.com/apply/sent");
    pc.off = true;
    pc.cut();
    await see(lost);
    equal(await address(page).inputValue(), "example.com/waits");
    equal(await page.getByRole("heading", { name: "Sent" }).count(), 0);
    pc.off = false;
    await see(page.getByRole("heading", { name: "Sent" }));
    // the PC knows who comes back, and the page keeps its size
    equal(new Set(browser.viewers).size, 1);
    equal(new Set(browser.rooms).size, 1);
    // of what comes, all is said to be shown, and nothing twice
    await fills(page, browser, "#7a2f2f");
    await until(() => browser.seen === 2);
  } },

  "a web page beside a chat: one that a person has once its terminal is closed is named in the list, and leads to it from any device": { ...PC, async walk({ page, pc, open }) {
    const browser = pc.browser("page1"), did = news(browser);
    browser.put({ url: SITE, title: "Apply for the job", driven: true, taken: true });
    browser.draw(await shot(page, { width: 600, height: 800 }));
    pc.held = [{ id: "page1", url: SITE, title: "Apply for the job" }];
    pc.put({ ...pc.entities.get("pc") as Pc, browses: true, pages: [{ id: "page1", pane: "gone" }] });
    await open("/pane/pay");
    const row = page.getByRole("link", { name: "Apply for the job" });
    await see(row);
    await see(row.getByText("jobs.example.com"));
    await row.click();
    const its = async (): Promise<void> => {
      await see(picture(page));
      await see(page.getByText("The terminal it was opened from is closed"));
      equal(new URL(page.url()).pathname, "/pane/page1/web/-");
      // there is no agent any more to give it back to
      equal(await button(page, "Give back").count(), 0);
    };
    await its();
    await page.reload();
    await its();
    await page.mouse.click(...(await within(page))(0.5, 0.5));
    await page.keyboard.type("a");
    await did("move 0.50,0.50 0 of 0 x0", "down 0.50,0.50 0 of 1 x1", "up 0.50,0.50 0 of 0 x1", "down a", "up a");
    // what hung over it was folded away as they went on in the page
    await button(page, "The terminal it was opened from is closed").click();
    await button(page, "Close page").click();
    await did("close");
    pc.put({ ...pc.entities.get("pc") as Pc, pages: undefined });
    await see(page.getByText("This page is closed."));
    equal(await address(page).count(), 0);
    await gone(row);
    // who only watches is told of none
    pc.watch = true;
    pc.put({ ...pc.entities.get("pc") as Pc, pages: [{ id: "page1", pane: "gone" }] });
    await open("/pane/pay");
    await see(page.locator(".agents").getByRole("link", { name: "결제 중복 막기" }));
    equal(await page.getByRole("link", { name: /Apply|jobs|Web page/ }).count(), 0);
  } },

  "a web page beside a chat: what a page is that a person has still is told in the list once its PC is there, and anew as they come from it": { ...PC, async walk({ page, pcs, open }) {
    const mini = pcs.get("mini")!, row = (name: string): Locator => page.getByRole("link", { name });
    mini.held = [{ id: "page1", url: SITE, title: "Apply for the job" }];
    mini.put({ ...mini.entities.get("pc") as Pc, browses: true, pages: [{ id: "page1", pane: "gone" }] });
    await open("/pane/pay");
    await see(row("Apply for the job"));
    // what a PC told is written up to a second later, and as a page goes only where its browser lets it
    await until(() => page.evaluate<boolean>(`new Promise((done) => { indexedDB.open("ovis-next").onsuccess = ({ target }) => {
      const asked = target.result.transaction("kept").objectStore("kept").get("pc:/pc/mini");
      asked.onsuccess = () => { target.result.close(); done(JSON.stringify(asked.result ?? null).includes('"page1"')); };
    }; })`));
    mini.off = true;
    mini.cut();
    await page.reload();
    await see(row("Web page"));
    mini.off = false;
    await see(row("Apply for the job"));
    await row("Apply for the job").click();
    await until(() => new URL(page.url()).pathname === "/pc/mini/pane/page1/web/-");
    mini.held = [{ id: "page1", url: "https://jobs.example.com/thanks", title: "Thank you" }];
    await page.locator(".agents").getByRole("link", { name: "결제 중복 막기" }).click();
    await see(row("Thank you"));
  } },

  "a web page beside a chat: a menu that somebody opens before the page has come stays open, and the address has the keyboard once that is closed": { ...PC, async walk({ page, pc, open }) {
    pc.gone("question:q1");
    browses(pc);
    const browser = pc.browser("pay"), opens = browser.open.bind(browser), late: (() => void)[] = [], menu = page.getByRole("menu"), has = (one: Locator): Promise<void> => until(() => one.evaluate((one) => one.contains(one.ownerDocument.activeElement)));
    browser.open = (wire) => { late.push(() => opens(wire)); };
    for (const goes of ["by Escape", "to its row"]) {
      late.length = 0;
      await open(PLACE);
      await until(() => late.length > 0);
      await page.getByRole("button", { name: "More", exact: true }).first().click();
      await has(menu);
      for (const one of late) one();
      await see(page.getByText("No page is open here yet"));
      // the address would have the keyboard some frames later
      await page.evaluate("new Promise((done) => { let n = 0; const next = () => { if (++n > 15) done(); else requestAnimationFrame(next); }; next(); })");
      await has(menu);
      if (goes === "by Escape") await page.keyboard.press("Escape"); else await menu.getByRole("menuitem", { name: "Web page" }).click();
      await gone(menu);
      await has(address(page));
    }
  } },

  "a web page beside a chat: a PC with an older Ovis says that it shows none, and a device that only watches keeps what it had": { ...PC, async walk({ page, pc, open }) {
    const asks = page.getByRole("textbox", { name: "Address on this PC" }), menu = async (): Promise<void> => {
      await page.getByRole("button", { name: "More", exact: true }).first().click();
      await page.getByRole("menuitem", { name: "Web page" }).click();
    };
    pc.gone("question:q1");
    await open("/pc/mini/pane/flag");
    await menu();
    await see(page.getByText("The Ovis of 맥미니 is too old to show web pages here. Update it there first."));
    // this one still shows what it serves itself
    await open("/pane/pay");
    await menu();
    await see(asks);
    browses(pc);
    await see(page.getByText("No page is open here yet"));
    // whoever opened it is about to say where to go. The message box takes the keyboard as it comes, and has it back from the menu
    await open("/pane/export");
    await until(() => box(page).evaluate((field) => field === field.ownerDocument.activeElement));
    await menu();
    await until(() => address(page).evaluate((field) => field === field.ownerDocument.activeElement));
    pc.watch = true;
    await open("/pane/export/web/-");
    await see(asks);
    equal(pc.browser("export").did.length, 0);
  } },

  "a web page beside a chat: a site has room to stand in a narrow box, and the page follows the box and the screen": { ...PC, on: "chromium", async walk({ page, pc, open }) {
    // Chromium tells no page that its screen is another one where that is only played
    await page.addInitScript(`{ const real = matchMedia; globalThis.matchMedia = (query) => query.includes("resolution") ? globalThis.screened = Object.assign(new EventTarget(), { media: query }) : real(query); }`);
    const browser = await atWork(page, pc), last = async (what: RegExp): Promise<void> => { await until(() => what.test(browser.rooms.at(-1)!)); };
    browser.put({ taken: true });
    await open(PLACE);
    const wide = await fills(page, browser);
    ok(wide.width > 500 && wide.sharpness === 1);
    // so narrow that it is shown smaller, and not made narrower
    await page.setViewportSize({ width: 1060, height: 900 });
    await last(/^500x/);
    const narrow = await fills(page, browser), side = await picture(page).evaluate((canvas) => canvas.parentElement!.clientWidth);
    ok(side < 500 && Math.abs(narrow.sharpness - side / 500) < 0.001);
    const { width } = (await picture(page).boundingBox())!;
    ok(Math.abs(width - side) <= 1, `${width} of ${side}`);
    // where it was pressed, the page is told as a part of it, however large it is shown; and a wheel goes as far there as on the screen
    const did = news(browser);
    await page.mouse.click(...(await within(page))(0.5, 0.25));
    await did("move 0.50,0.25 0 of 0 x0", "down 0.50,0.25 0 of 1 x1", "up 0.50,0.25 0 of 0 x1");
    await page.mouse.wheel(0, 100);
    await until(() => browser.did.at(-1)?.type === "wheel");
    equal(Math.round((browser.did.at(-1) as { down: number }).down), Math.round(100 * 500 / side));
    // as sharp as the screen, and no sharper than anybody sees
    const screen = await page.context().newCDPSession(page), goes = async (deviceScaleFactor: number): Promise<void> => { await screen.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor, mobile: false }); await page.evaluate("screened.dispatchEvent(new Event('change'))"); };
    for (const [dots, sharpness] of [[1.5, 1.5], [3, 2], [1, 1]] as const) {
      await goes(dots);
      await last(new RegExp(`^${wide.width}x${wide.height}@${sharpness}$`));
    }
  } },

  "a web page beside a chat: through a relay it comes no sharper than it is quick, and sharp again once the PC is reached directly": { ...PC, on: "chromium", async walk({ page, pc, open }) {
    await page.addInitScript(`{ let own = { address: "", id: null, name: "", relayed: true }, tell = () => {};
      globalThis.ovisWay = (near) => ({ ...near, pcs: { list: () => [own], follow: (changed) => { tell = changed; } } });
      globalThis.reached = () => { own = { ...own, relayed: undefined }; tell(); }; }`);
    const browser = await atWork(page, pc), screen = await page.context().newCDPSession(page);
    await screen.send("Emulation.setDeviceMetricsOverride", { ...PC.size, deviceScaleFactor: 2, mobile: false });
    await open(PLACE);
    await see(picture(page));
    deepEqual(browser.rooms.map((room) => room.split("@")[1]), ["1"]);
    await page.evaluate("reached()");
    await until(() => browser.rooms.at(-1)!.endsWith("@2"));
  } },
};
