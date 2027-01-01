import { equal } from "node:assert/strict";
import type { CDPSession, Locator, Page } from "playwright-core";
import { type Device, see, until, type Ways } from "./ways.ts";
import { wordAt } from "./ways.terminal.ts";

/** An edit the browser makes: its type, the text it puts in, and how many characters before the caret that text replaces. */
type Edit = [type: string, data: string, back: number];
/** One recorded key with its edits; Safari makes them before it tells of the key. A keydown the terminal cancels makes none. */
interface Key { key: string; keyCode: number; press?: string; edits: Edit[]; first?: "edits" }
export type Step = string | Key | { edits: Edit[] } | { compose: string[]; commit?: string | null } | { again: string } | { mark: string };

// Safari on a Mac: the edit first, then its keydown 229; no composition events
const safari = (...parts: string[]): Step[] => parts.map((part, at) => ({ key: part, keyCode: 229, first: "edits", edits: [[at === 0 ? "insertText" : "insertReplacementText", part, at === 0 ? 0 : 1]] }));
const safariBack = (left: string): Step => ({ key: "Backspace", keyCode: 229, first: "edits", edits: [left ? ["insertReplacementText", left, 1] : ["deleteContentBackward", "", 1]] });
// iPadOS and iOS: a printable keydown and keypress for each jamo, then delete and insert; no composition events
const CODES: Record<string, number> = { "ㅎ": 71, "ㅏ": 75, "ㄴ": 83, "ㄱ": 82, "ㅡ": 77, "ㄹ": 70 };
const jamo = (keys: string, results: string[], phone: boolean): Step[] => Array.from(keys).map((key, at) => ({ key, keyCode: phone ? 0 : CODES[key]!, press: key,
  edits: at === 0 ? [["insertText", results[0]!, 0]] : [["deleteContentBackward", "", 1], ["insertText", results[at]!, 0]] }));
const HEARD = ["thi", "this", "this is", "this is a test", "This is a test."];
const dictation = (withKey: boolean): Step[] => HEARD.map((text, at) => { const edits: Edit[] = [["insertReplacementText", text, at === 0 ? 0 : HEARD[at - 1]!.length]]; return withKey ? { key: "Unidentified", keyCode: 229, first: "edits", edits } : { edits }; });
const pick = (key: string, keyCode: number, candidate: string): Step => ({ key, keyCode, press: candidate, edits: [["insertText", candidate, 0]] });
const letters = (text: string): Step => ({ edits: Array.from(text).map((letter): Edit => ["insertText", letter, 0]) });
const HAN = ["ㅎ", "하", "한"], GEUL = ["ㄱ", "그", "글"];
const composed: Step[] = [{ compose: HAN, commit: "한" }, { compose: GEUL, commit: "글" }];
const open: Step[] = [{ compose: HAN, commit: "한" }, { compose: GEUL }];

const mac = (version: string): string => `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/${version} Safari/605.1.15`;
export const DEVICES: Record<string, { on: "chromium" | "webkit"; device: Device; size: { width: number; height: number }; types: Record<string, [steps: Step[], line: string, /** Where a letter that came and was taken back would hide in the line. */ sent?: string]> }> = {
  "Mac Safari": { on: "webkit", device: { platform: "MacIntel", touch: 0, userAgent: mac("26.6.2") }, size: { width: 1000, height: 640 }, types: {
    "한글, space": [[...safari(...HAN), ...safari(...GEUL), "Space"], "한글 "],
    "값 becomes 갑사": [[...safari("ㄱ", "가", "갑", "값"), safariBack("갑"), ...safari("사"), "Space"], "갑사 "],
    "한, Enter": [[...safari(...HAN), "Enter"], "한⏎"],
    "Backspace inside a syllable": [[...safari(...HAN), safariBack("하"), safariBack("ㅎ"), safariBack(""), "a"], "a"],
    "dictation corrects itself": [[...dictation(true), "Enter"], "This is a test.⏎"],
    "전환, the key to the chat": [[...safari("ㅈ", "저", "전"), ...safari("ㅎ", "호", "화", "환"), "Shift+Meta+J"], "전환"],
    // the syllable goes in before the key that ends it, whatever that is for the program
    "한, Shift+Enter": [[...safari(...HAN), "Shift+Enter", "a"], "한\x1b⏎a"],
    "한, Cmd+Backspace": [[...safari(...HAN), "Meta+Backspace", "a"], "한\x15a"],
    "Backspace past a syllable that is gone": [["a", "b", ...safari("ㅎ"), safariBack(""), "Backspace", "c"], "ac"],
    // Safari 27: the input method puts the letter in once more, unchanged, and the key itself takes it out, by its own number
    "Backspace on a single letter, as Safari 27 does it": [["a", ...safari("ㅎ"), { edits: [["insertReplacementText", "ㅎ", 1]] }, { key: "Backspace", keyCode: 8, edits: [["deleteContentBackward", "", 1]] }, "b"], "ab", "ab"],
  } },
  "iPad Safari": { on: "webkit", device: { platform: "MacIntel", touch: 5, userAgent: mac("27.2") }, size: { width: 1000, height: 700 }, types: {
    "abc한글, space": [["a", "b", "c", ...jamo("ㅎㅏㄴ", HAN, false), ...jamo("ㄱㅡㄹ", GEUL, false), "Space"], "abc한글 "],
    "한, Enter": [[...jamo("ㅎㅏㄴ", HAN, false), "Enter"], "한⏎"],
    "dictation corrects itself": [[...dictation(false), "Enter"], "This is a test.⏎"],
  } },
  "iPhone Safari": { on: "webkit", device: { platform: "iPhone", touch: 5, userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Mobile/15E148 Safari/604.1" }, size: { width: 390, height: 760 }, types: {
    "한글, space": [[...jamo("ㅎㅏㄴ", HAN, true), ...jamo("ㄱㅡㄹ", GEUL, true), "Space"], "한글 "],
    "한, Enter": [[...jamo("ㅎㅏㄴ", HAN, true), "Enter"], "한⏎"],
    "dictation corrects itself": [[...dictation(false), "Enter"], "This is a test.⏎"],
    "a keyboard puts in a whole sentence": [[pick("안녕하세요", 0, "안녕하세요"), "Enter"], "안녕하세요⏎"],
  } },
  "Android Chrome": { on: "chromium", device: { platform: "Linux armv81", touch: 5, userAgent: "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Mobile Safari/537.36" }, size: { width: 390, height: 760 }, types: {
    "한글, space": [[...composed, "Space"], "한글 "],
    "한글, Enter with the syllable open": [[...open, "Enter"], "한글⏎"],
    "a suggestion replaces the word typed": [[{ compose: ["t", "te", "teh"], commit: "the" }, "Space"], "the "],
    "SwiftKey: tes, test, test, space": [[letters("tes"), { again: "test" }, { again: "test" }, letters(" ")], "test "],
  } },
  "Desktop Chrome": { on: "chromium", device: { platform: "Linux x86_64", touch: 0 }, size: { width: 1000, height: 640 }, types: {
    "한글, Enter with the syllable open": [[...open, "Enter"], "한글⏎"],
    "Japanese: にほんご to 日本語": [[{ compose: ["に", "にほ", "にほんご", "日本語"], commit: "日本語" }, "Enter"], "日本語⏎"],
    "Chinese: nihao to 你好": [[{ compose: ["n", "ni", "ni h", "ni hao"], commit: "你好" }, "Enter"], "你好⏎"],
    "a composition given up": [[{ compose: ["ㅎ", "하"], commit: null }, "a"], "a"],
    "Linux: a digit picks a candidate": [[pick("2", 50, "地"), pick("1", 49, "的")], "地的"],
    "Linux: Space picks a candidate, and a digit a word, which no key is told for": [[pick(" ", 32, "的"), { key: "3", keyCode: 51, edits: [["insertText", "的地", 0]] }, "1", "a", "Space"], "的的地1a "],
    // a word that is marked stands in the terminal's hidden field, for Linux to paste
    "한글 after a word was marked": [["a", { mark: "deploy" }, ...composed, "Enter"], "a한글⏎"],
    "Linux: a period from an input method after a word was marked": [["a", "b", { mark: "deploy" }, { key: "Process", keyCode: 229, edits: [["insertText", ".", 0]] }, "Enter"], "ab.⏎"],
    "a word is marked with a syllable open": [[...open, { mark: "deploy" }, "Enter"], "한글⏎"],
  } },
};

/** What a shell has of it: a terminal may correct what it typed with Backspace. */
const lineOf = (typed: string): string => Array.from(typed).reduce((line, char) => char === "\x7f" ? Array.from(line).slice(0, -1).join("") : line + (char === "\r" ? "⏎" : char), "");

const field = (page: Page) => page.locator("textarea.xterm-helper-textarea");
const frame = (page: Page): Promise<void> => page.evaluate("new Promise((done) => requestAnimationFrame(() => done()))");

/** The events of one recorded key, in the order the device sent them. */
const replay = (into: Locator, step: Partial<Key> & { edits: Edit[] }): Promise<void> => into.evaluate((element, { key, keyCode, press, edits, first }) => {
  const box = element as HTMLTextAreaElement, all = { bubbles: true, cancelable: true, composed: true };
  const edit = ([inputType, data, back]: Edit): void => {
    const end = box.selectionEnd, start = Math.max(0, box.selectionStart - back);
    if (back > 0) box.setSelectionRange(start, end);
    if (!box.dispatchEvent(new InputEvent("beforeinput", { ...all, inputType, data: data || null }))) return;
    box.setRangeText(data, start, end, "end");
    box.dispatchEvent(new InputEvent("input", { ...all, inputType, data: data || null }));
  };
  if (key === undefined) return edits.forEach(edit);
  const down = (): boolean => box.dispatchEvent(new KeyboardEvent("keydown", { ...all, key, keyCode: keyCode! }));
  const pressed = (): boolean => !press || box.dispatchEvent(new KeyboardEvent("keypress", { ...all, key: press, keyCode: press.codePointAt(0)!, charCode: press.codePointAt(0)! }));
  if (first) { edits.forEach(edit); down(); } else if (down() && pressed()) edits.forEach(edit);
  box.dispatchEvent(new KeyboardEvent("keyup", { ...all, key, keyCode: keyCode! }));
}, step);

/** SwiftKey composes the word before the caret again, over what it already put in. */
async function composeAgain(page: Page, data: string): Promise<void> {
  await field(page).evaluate((element, data) => {
    const box = element as HTMLTextAreaElement, from = box.value.length - /\S*$/.exec(box.value)![0].length, all = { bubbles: true, composed: true };
    box.setSelectionRange(from, box.value.length);
    box.dispatchEvent(new CompositionEvent("compositionstart", { ...all, data: "" }));
    box.dispatchEvent(new InputEvent("beforeinput", { ...all, inputType: "insertCompositionText", data, isComposing: true }));
    box.setRangeText(data, from, box.value.length, "end");
    box.dispatchEvent(new CompositionEvent("compositionupdate", { ...all, data }));
    box.dispatchEvent(new InputEvent("input", { ...all, inputType: "insertCompositionText", data, isComposing: true }));
  }, data);
  await frame(page);
  await field(page).evaluate((box, data) => { box.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, composed: true, data })); }, data);
}

/** What it leaves in the field that has the keyboard. */
export async function type(page: Page, steps: readonly Step[], into = field(page)): Promise<void> {
  // Chromium composes by itself when it is told what an input method does
  const composes = steps.some((step) => typeof step === "object" && "compose" in step) ? await page.context().newCDPSession(page) : null;
  for (const step of steps) {
    if (typeof step === "string") await page.keyboard.press(step);
    else if ("mark" in step) await page.mouse.dblclick(...await wordAt(page, step.mark));
    else if ("compose" in step) {
      for (const text of step.compose) {
        // the key itself: an input method's keydown carries 229
        await composes!.send("Input.dispatchKeyEvent", { type: "rawKeyDown", windowsVirtualKeyCode: 229, key: "Process" });
        await composes!.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
        await page.waitForTimeout(20);
      }
      if (step.commit === null) await composes!.send("Input.imeSetComposition", { text: "", selectionStart: 0, selectionEnd: 0 });
      else if (step.commit !== undefined) await composes!.send("Input.insertText", { text: step.commit });
      await page.waitForTimeout(20);
    } else {
      if ("again" in step) await composeAgain(page, step.again); else for (const one of "key" in step ? [step] : step.edits.map((edit) => ({ edits: [edit] }))) { await replay(into, one); await frame(page); }
      await frame(page);
    }
  }
}

/**
 * What a keyboard sends for a line, played again: the shell has to get that line. Korean on a Mac and an iPad was recorded
 * on them, and on an iPhone in its simulator; dictation and SwiftKey are as others have found them (THIRD_PARTY_NOTICES.md).
 * What is composed on Android and on a PC goes through the browser's own input.
 */
export const TYPING_WAYS: Ways = {
  "Command-Z restores just the removed image in WebKit and redo leaves the words alone (#8997)": {
    on: "webkit", device: { platform: "MacIntel", touch: 0 }, size: { width: 1200, height: 800 },
    async walk({ page, pc, open }) {
      pc.gone("question:q1");
      await open();
      const box = page.locator(".composer textarea"), picture = page.getByRole("button", { name: "Remove a.png", exact: true });
      const has = async (text: string, attached: boolean): Promise<void> => {
        await until(async () => await box.inputValue() === text && await picture.count() === Number(attached));
      };
      await box.click();
      await page.keyboard.type("Make like this");
      const [picker] = await Promise.all([page.waitForEvent("filechooser"), page.getByRole("button", { name: "Attach files", exact: true }).click()]);
      await picker.setFiles({ name: "a.png", mimeType: "image/png", buffer: Buffer.from("picture") });
      const words = "Make like this ", withPicture = `${words}[Image #1] `;
      await has(withPicture, true);
      await box.press("Backspace");
      await has(words, false);
      await box.press("Meta+z");
      await has(withPicture, true);
      await box.press("Meta+Shift+z");
      await has(words, false);
      await box.press("Meta+z");
      await page.keyboard.type("more");
      await has(withPicture + "more", true);
      await box.press("Meta+Shift+z");
      await has(withPicture + "more", true);
      // A completed syllable takes one undo, even though the keyboard rewrote it twice.
      await box.evaluate((field) => field.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true })));
      await type(page, [{ edits: HAN.map((part, i): Edit => ["insertCompositionText", part, i ? 1 : 0]) }], box);
      await box.evaluate((field) => field.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "한" })));
      await has(withPicture + "more한", true);
      await box.press("Meta+z");
      await has(withPicture + "more", true);
      await page.keyboard.type("now");
      await box.press("Meta+z");
      await has(withPicture + "more", true);
      await box.press("Meta+Shift+z");
      await has(withPicture + "morenow", true);
    },
  },

  ...Object.fromEntries(Object.entries(DEVICES).flatMap(([name, { types, ...on }]) => Object.entries(types).map(([what, [steps, line, sent]]) => [`typed on ${name}: ${what}`, {
    ...on,
    walk: async ({ page, pc, open }) => {
      const terminal = pc.terminal("pay");
      // where a page may not write there, a copy takes the focus for a moment
      await page.addInitScript("Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => {} } })");
      terminal.print("한글 프롬프트 deploy\r\n$ ");
      await open("/pane/pay/terminal");
      // a phone folds the lines, and shows them in place of the terminal's own
      await field(page).waitFor({ state: "attached" });
      await until(async () => await page.locator("section.terminal").innerText().then((text) => text.includes("한글 프롬프트")));
      await field(page).focus();
      await type(page, steps);
      await until(() => lineOf(terminal.typed) === line).catch(() => {});
      // nothing more comes after it
      await page.waitForTimeout(200);
      equal(lineOf(terminal.typed), line);
      if (sent !== undefined) equal(terminal.typed, sent);
    },
  } satisfies Ways[string]]))),

  "typed on Desktop Chrome: the app's own keys act on the first press right after Hangul without losing or doubling what was typed": {
    on: "chromium", device: { platform: "Linux x86_64", touch: 0 }, size: { width: 1000, height: 640 },
    async walk({ page, pc, open }) {
      const terminal = pc.terminal("pay");
      terminal.print("한글 프롬프트\r\n$ ");
      await page.clock.install();
      await open("/pane/pay/terminal");
      await field(page).waitFor({ state: "attached" });
      await until(async () => await page.locator("section.terminal").innerText().then((text) => text.includes("한글 프롬프트")));
      const cdp: CDPSession = await page.context().newCDPSession(page);
      const compose = async (parts: readonly string[], commit?: string): Promise<void> => {
        for (const text of parts) {
          await cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", windowsVirtualKeyCode: 229, key: "Process" });
          await cdp.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
          await page.waitForTimeout(20);
        }
        if (commit !== undefined) {
          await cdp.send("Input.insertText", { text: commit });
          await page.waitForTimeout(20);
        }
      };
      // Ctrl+Shift+<code-key> arriving as keyCode 229 / Process while a syllable is still open. A real Chrome is told of the commit
      // in one go with that key, or before it, or not at all. Here it goes out as a message of its own, for which a busy machine
      // may need longer than the page waits: so the clock of the page stands still until it is there, or goes on by `lateMs` alone
      const chord = async (code: string, commit?: string, lateMs = 0): Promise<void> => {
        if (commit !== undefined) await page.clock.pauseAt(await page.evaluate(() => Date.now()) + 1_000);
        await cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", modifiers: 10, windowsVirtualKeyCode: 229, key: "Process", code });
        if (commit !== undefined && lateMs === 0) await cdp.send("Input.insertText", { text: commit });
        await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", modifiers: 10, windowsVirtualKeyCode: 229, key: "Process", code });
        if (commit !== undefined && lateMs > 0) {
          await page.clock.runFor(lateMs);
          await cdp.send("Input.insertText", { text: commit });
        }
        if (commit !== undefined) await page.clock.resume();
      };

      // 1. Terminal -> Ctrl+Shift+F with IME commit right behind the 229 key (0 ms)
      await field(page).focus();
      await compose(["ㅈ", "저", "전"], "전");
      await compose(["ㅎ", "호", "화", "환"]);
      await chord("KeyF", "환");
      const findBox = page.getByRole("searchbox", { name: "Find in terminal" });
      await see(findBox);
      await page.waitForTimeout(150);
      equal(await findBox.inputValue(), "");
      await until(() => lineOf(terminal.typed) === "전환");
      equal(lineOf(terminal.typed), "전환");
      await page.keyboard.press("Escape");

      // 2. Terminal -> Ctrl+Shift+F with NO IME commit behind the 229 key (fallback timeout moves focus, blur commits once)
      await field(page).focus();
      await compose(HAN);
      await chord("KeyF");
      await see(findBox);
      await page.waitForTimeout(150);
      equal(await findBox.inputValue(), "");
      await until(() => lineOf(terminal.typed) === "전환한");
      equal(lineOf(terminal.typed), "전환한");
      await page.keyboard.press("Escape");

      // 3. Terminal -> Ctrl+Shift+B (focus stays on terminal) with open syllable, then Enter commits once
      await field(page).focus();
      await compose(GEUL);
      await chord("KeyB");
      await see(page.getByRole("button", { name: "Show workspace list" }));
      await page.keyboard.press("Enter");
      await until(() => lineOf(terminal.typed) === "전환한글⏎");
      await page.waitForTimeout(150);
      equal(lineOf(terminal.typed), "전환한글⏎");

      // a second shortcut right behind the first does not take its place: the list is back, and Find is open
      await field(page).focus();
      await compose(GEUL);
      await chord("KeyB");
      await chord("KeyF");
      await see(findBox);
      await see(page.getByRole("button", { name: "Hide workspace list" }));
      await page.keyboard.press("Escape");
      await until(() => lineOf(terminal.typed) === "전환한글⏎글");
      await field(page).focus();
      await page.keyboard.press("Enter");
      await until(() => lineOf(terminal.typed) === "전환한글⏎글⏎");

      // 4. Terminal -> Ctrl+Shift+K with IME commit arriving 15 ms after keydown/keyup (after focus would have moved if un-deferred)
      await field(page).focus();
      await compose(["ㅂ", "보", "봄"]);
      await chord("KeyK", "봄", 15);
      const searchBox = page.locator("input[type=search]:focus");
      await see(searchBox);
      await page.waitForTimeout(150);
      equal(await searchBox.inputValue(), "");
      await until(() => lineOf(terminal.typed) === "전환한글⏎글⏎봄");
      equal(lineOf(terminal.typed), "전환한글⏎글⏎봄");
      await page.keyboard.press("Escape");

      // 5. Terminal -> Ctrl+Shift+K with IME commit BEFORE the 229 key
      await field(page).focus();
      await compose(["ㅂ", "벼", "별"], "별");
      await chord("KeyK");
      await see(searchBox);
      await page.waitForTimeout(150);
      equal(await searchBox.inputValue(), "");
      await until(() => lineOf(terminal.typed) === "전환한글⏎글⏎봄별");
      equal(lineOf(terminal.typed), "전환한글⏎글⏎봄별");
      await page.keyboard.press("Escape");

      // 6. Terminal -> Ctrl+Shift+J (Switch to chat) with IME commit right behind the 229 key
      await field(page).focus();
      await compose(["ㄱ", "그", "긑"]);
      await chord("KeyJ", "긑");
      await page.waitForURL((url) => url.pathname === "/pane/pay");
      const composer = page.locator(".composer textarea");
      await see(composer);
      await page.waitForTimeout(150);
      await until(() => lineOf(terminal.typed) === "전환한글⏎글⏎봄별긑");
      equal(lineOf(terminal.typed), "전환한글⏎글⏎봄별긑");
      equal(await composer.inputValue(), "");

      // 7. Chat message box -> Ctrl+Shift+K (commit right behind 229) and Ctrl+Shift+J (commit 15 ms behind 229)
      await composer.focus();
      await compose(["ㅇ", "아", "안"], "안");
      await compose(["ㄴ", "녀", "녕"]);
      await chord("KeyK", "녕");
      await see(searchBox);
      await page.waitForTimeout(150);
      equal(await searchBox.inputValue(), "");
      await page.keyboard.press("Escape");
      await until(async () => await composer.inputValue() === "안녕");
      await composer.focus();
      await compose(["ㅎ", "하"]);
      await chord("KeyJ", "하", 15);
      await page.waitForURL((url) => url.pathname === "/pane/pay/terminal");
      await page.waitForTimeout(150);
      equal(lineOf(terminal.typed), "전환한글⏎글⏎봄별긑");
      await page.keyboard.press("Control+Shift+KeyJ");
      await page.waitForURL((url) => url.pathname === "/pane/pay");
      equal(await composer.inputValue(), "안녕하");
    },
  },
};
