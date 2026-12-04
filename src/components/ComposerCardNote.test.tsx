import { afterEach, beforeEach, expect, it, mock, spyOn } from "bun:test";
import { act } from "react";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { Composer, type ComposerProps } from "./Composer.tsx";
import * as settingsModule from "../lib/settings.ts";
import * as commandsModule from "../lib/usePaneCommands.ts";
import * as usageModule from "../lib/usage.ts";
import * as voiceModule from "./VoiceInput.tsx";
import * as facesModule from "../lib/fontFaces.ts";
import { composerDrafts } from "../lib/composerDraft.ts";
import { paneLifetimes } from "../lib/paneLifetime.ts";

const pane = "card-note-pane", draftKey = `ovis:composer-draft:${pane}`;
const globals = ["requestAnimationFrame", "cancelAnimationFrame", "ResizeObserver"];
const saved = new Map<string, PropertyDescriptor | undefined>();
const CARD = "Type 1–2 to choose…";
const REFUSAL = "Choose one of the options above: type 1–2.";
let page: Page;

beforeEach(() => {
  page = openPage("https://ovis.test/");
  for (const key of globals) saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  Object.defineProperty(globalThis, "requestAnimationFrame", { configurable: true, value: () => 1 });
  Object.defineProperty(globalThis, "cancelAnimationFrame", { configurable: true, value: () => {} });
  Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: page.window.ResizeObserver });
  const data = new Map<string, string>();
  spyOn(paneLifetimes.paneStorage, "getItem").mockImplementation((key) => data.get(key) ?? null);
  spyOn(paneLifetimes.paneStorage, "setItem").mockImplementation((key, value) => { data.set(key, value); });
  spyOn(paneLifetimes.paneStorage, "removeItem").mockImplementation((key) => { data.delete(key); });
  spyOn(settingsModule, "useSettings").mockImplementation(() => ({ settings: { ...settingsModule.DEFAULT_SETTINGS, showUsage: false }, resolvedLanguage: "en" }) as ReturnType<typeof settingsModule.useSettings>);
  spyOn(commandsModule, "usePaneCommands").mockReturnValue([]);
  spyOn(usageModule, "useUsage").mockReturnValue({ report: null } as ReturnType<typeof usageModule.useUsage>);
  spyOn(facesModule, "useFacesArrived").mockReturnValue(0);
  spyOn(voiceModule, "useDictation").mockReturnValue({ shown: false, voice: { state: "idle" }, forget() {} } as unknown as ReturnType<typeof voiceModule.useDictation>);
  composerDrafts.set(draftKey, "", "replace");
});

afterEach(async () => {
  await page.close();
  composerDrafts.set(draftKey, "", "replace");
  mock.restore();
  for (const [key, descriptor] of saved) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
  saved.clear();
});

const props = (card: string | null, result: ReturnType<ComposerProps["onSend"]>): ComposerProps =>
  ({ paneId: pane, agent: "claude", agentStatus: "blocked", connected: true, autoFocus: false, answerHint: card === null ? null : CARD, card: card === null ? null : { id: card, refusal: REFUSAL }, onSend: () => result, onAbort() {}, onUploadImage: async () => "" });
const shownNote = () => page.container.querySelector(".composer-note-text")?.textContent ?? null;

async function send(value: string): Promise<void> {
  const box = page.one<HTMLTextAreaElement>("textarea.composer-text");
  await page.type(box, value);
  await act(async () => {
    const event = new page.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, keyCode: 13 });
    Reflect.apply(box.dispatchEvent, box, [event]);
  });
}

it("drops the refusal of a reply that was none of a card's options once the card is answered", async () => {
  await page.render(<Composer {...props("card-1", REFUSAL)} />);
  await send("maybe");
  expect(shownNote()).toBe(REFUSAL);
  // the card was answered by pressing it: none is open any more
  await page.render(<Composer {...props(null, REFUSAL)} />);
  expect(shownNote()).toBeNull();
});

it("drops it when another card takes the place of the one it was about, with the same options to type", async () => {
  await page.render(<Composer {...props("card-1", REFUSAL)} />);
  await send("maybe");
  await page.render(<Composer {...props("card-2", REFUSAL)} />);
  expect(shownNote()).toBeNull();
});

it("keeps a refusal that is not the card's own, and its Send it, when the card is answered", async () => {
  const held = { note: "Not sent: Claude Code's input box in the terminal already holds “draft”.", draft: "draft" };
  await page.render(<Composer {...props("card-1", held)} />);
  await send("maybe");
  await page.render(<Composer {...props(null, held)} />);
  expect(shownNote()).toBe(held.note);
  expect(page.container.querySelector(".composer-note-action")?.textContent).toBe("Send it");
});

it("keeps another word of a send while a card was open, such as an answer the agent did not confirm", async () => {
  const unconfirmed = "OpenCode did not confirm the answer. Check the question before sending again.";
  await page.render(<Composer {...props("card-1", unconfirmed)} />);
  await send("1");
  await page.render(<Composer {...props(null, unconfirmed)} />);
  expect(shownNote()).toBe(unconfirmed);
});

it("shows no refusal that comes back after its card was answered", async () => {
  let answer: (result: string) => void = () => {};
  const later = new Promise<string>((done) => { answer = done; });
  await page.render(<Composer {...props("card-1", later)} />);
  await send("maybe");
  await page.render(<Composer {...props(null, later)} />);
  await act(async () => { answer(REFUSAL); await later; });
  expect(shownNote()).toBeNull();
});

it("drops the refusal in the card's language of now, after the page's language changed", async () => {
  const translated = "위 선택지 중 하나를 고르세요: 1–2 입력.";
  const card = (refusal: string | null): ComposerProps => ({ ...props(refusal === null ? null : "card-1", translated), card: refusal === null ? null : { id: "card-1", refusal } });
  await page.render(<Composer {...card(REFUSAL)} />);
  await page.render(<Composer {...card(translated)} />);
  await send("maybe");
  expect(shownNote()).toBe(translated);
  await page.render(<Composer {...card(null)} />);
  expect(shownNote()).toBeNull();
});

it("drops the refusal of a send that waited while the page's language changed", async () => {
  const translated = "위 선택지 중 하나를 고르세요: 1–2 입력.";
  let answer: (result: string) => void = () => {};
  const later = new Promise<string>((done) => { answer = done; });
  const card = (refusal: string | null): ComposerProps => ({ ...props(refusal === null ? null : "card-1", later), card: refusal === null ? null : { id: "card-1", refusal } });
  await page.render(<Composer {...card(REFUSAL)} />);
  await send("maybe");
  await page.render(<Composer {...card(translated)} />);
  await act(async () => { answer(translated); await later; });
  expect(shownNote()).toBe(translated);
  await page.render(<Composer {...card(null)} />);
  expect(shownNote()).toBeNull();
});

it("keeps a note that was there before the card opened when the card goes", async () => {
  await page.render(<Composer {...props(null, "The agent is busy.")} />);
  await send("hello");
  expect(shownNote()).toBe("The agent is busy.");
  await page.render(<Composer {...props("card-1", "The agent is busy.")} />);
  await page.render(<Composer {...props(null, "The agent is busy.")} />);
  expect(shownNote()).toBe("The agent is busy.");
});
