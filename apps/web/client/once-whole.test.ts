import { afterAll, beforeAll, beforeEach, expect, it } from "bun:test";
import { Window } from "happy-dom";
import { onceWhole } from "./once-whole.ts";

const page = new Window(), ANDROID = "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 Chrome/145.0.0.0 Mobile Safari/537.36";
const stands: Record<string, unknown> = { window: page, HTMLInputElement: page.HTMLInputElement, HTMLTextAreaElement: page.HTMLTextAreaElement, KeyboardEvent: page.KeyboardEvent };
let had: (readonly [string, PropertyDescriptor | undefined])[] = [];
const set = (name: string, value: unknown): void => { Object.defineProperty(globalThis, name, { configurable: true, writable: true, value }); };
const on = (userAgent: string): void => set("navigator", { userAgent });
beforeAll(() => {
  had = [...Object.keys(stands), "navigator"].map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
  for (const [name, value] of Object.entries(stands)) set(name, value);
});
afterAll(() => { for (const [name, was] of had) if (was) Object.defineProperty(globalThis, name, was); else Reflect.deleteProperty(globalThis, name); });

/** What the field sent, each time as it does so: like the message box, which is empty then. */
let sent: string[] = [], field: HTMLTextAreaElement;
const tell = (name: string, how: object = {}, to: EventTarget = field): void => { to.dispatchEvent(Object.assign(new page.Event(name, { bubbles: true, cancelable: true }), how) as unknown as Event); };
const key = (name: string, keyCode: number, isComposing = false, more: object = {}): void => tell("keydown", { key: name, keyCode, isComposing, repeat: false, ...more });
/** The Enter of Gboard with the last syllable of `words` open, and what comes right behind it. */
const enter = (more: object = {}): void => key("Enter", 13, true, more), ends = (): void => { key("Unidentified", 229, true); tell("compositionend"); };
const write = (words: string): void => { field.value = words; field.setSelectionRange(words.length, words.length); };
const over = (ms = 20): Promise<void> => Bun.sleep(ms);

beforeEach(async () => {
  // none of the one before waits any more
  await over(320);
  on(ANDROID);
  sent = [];
  page.document.body.innerHTML = "<textarea></textarea><input>";
  field = page.document.querySelector("textarea") as unknown as HTMLTextAreaElement;
  field.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || ((event.isComposing || event.keyCode === 229) && !onceWhole(event))) return;
    event.preventDefault();
    if (event.isComposing || !field.value) return;
    sent.push(field.value);
    field.value = "";
  });
  field.focus();
  write("안녕");
});

it("sends once, and not before the syllable has ended", async () => {
  enter();
  await over();
  expect(sent).toEqual([]);
  ends();
  await over();
  expect(sent).toEqual(["안녕"]);
  expect(field.value).toBe("");
});

it("is the same Enter once more, with what was held", async () => {
  const again: unknown[] = [];
  field.addEventListener("keydown", (event) => { if (event.key === "Enter" && !event.isComposing) again.push(event.keyCode, event.ctrlKey); }, true);
  enter({ ctrlKey: true });
  ends();
  await over();
  expect(again).toEqual([13, true]);
});

it("takes a second Enter, a held one and one in another field for the same while one waits", async () => {
  enter();
  enter();
  enter({ repeat: true });
  const other = page.document.querySelector("input") as unknown as HTMLInputElement;
  other.value = "가";
  expect(onceWhole({ key: "Enter", keyCode: 13, isComposing: true, target: other } as unknown as KeyboardEvent)).toBe(true);
  ends();
  await over();
  expect(sent).toEqual(["안녕"]);
  // and the next one is one of its own
  write("또");
  enter();
  ends();
  await over();
  expect(sent).toEqual(["안녕", "또"]);
});

it("goes once where a plain Enter comes before the one that waits", async () => {
  enter();
  ends();
  key("Enter", 13);
  await over();
  expect(sent).toEqual(["안녕"]);
});

const drops: Record<string, () => void> = {
  "another word is begun": () => tell("compositionstart"),
  "the field loses the keyboard": () => field.blur(),
  "another key comes": () => key("Backspace", 8),
  "somebody presses elsewhere": () => tell("pointerdown", {}, page.document.body as unknown as EventTarget),
  "a button is pressed without a finger": () => tell("click", {}, page.document.body as unknown as EventTarget),
  "the text went another way": () => { field.value = ""; },
  "the text is another one": () => write("안녕하"),
};
for (const [what, act] of Object.entries(drops)) for (const [when, order] of [["before the syllable ends", () => { act(); ends(); }], ["right behind that", () => { ends(); act(); }]] as const) {
  it(`is dropped where ${what}, ${when}`, async () => {
    enter();
    order();
    await over();
    expect(sent).toEqual([]);
  });
}

it("sends nothing where the syllable does not end in time, nor once it does", async () => {
  enter();
  await over(330);
  expect(sent).toEqual([]);
  ends();
  await over();
  expect(sent).toEqual([]);
  expect(field.value).toBe("안녕");
});

it("leaves an Enter that takes a Japanese or Chinese candidate, one with another number and one elsewhere than on Android as it was", async () => {
  for (const words of ["かさ", "傘", "ni"]) { write(words); enter(); ends(); await over(); }
  write("안녕");
  key("Enter", 229, true);
  // as the Japanese and the Chinese Gboard tell of it
  key("Unidentified", 229, true);
  tell("compositionend");
  await over();
  for (const browser of ["Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/145.0.0.0", "Mozilla/5.0 (iPhone; CPU iPhone OS 27_1 like Mac OS X) Safari/604.1"]) { on(browser); enter(); ends(); await over(); }
  expect(sent).toEqual([]);
});
