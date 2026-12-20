import { afterEach, beforeEach, expect, it, mock } from "bun:test";
import { act } from "react";
import type { Page } from "../lib/page.fixture.ts";
import { openComposerPage } from "./Composer.fixture.ts";
import { Composer, type ComposerProps } from "./Composer.tsx";
import { composerDrafts } from "../lib/composerDraft.ts";

const pane = "ring-pane", draftKey = `ovis:composer-draft:${pane}`;
const NUMBER = "Context 42% left\u00a0· 116k of 200k tokens";
let page: Page;
let touch = true;

beforeEach(() => {
  touch = true;
  page = openComposerPage({ dictation: "real" });
  const matchMedia = page.window.matchMedia.bind(page.window);
  Object.defineProperty(page.window, "matchMedia", { configurable: true, value: (query: string) => {
    const media = matchMedia(query);
    Object.defineProperty(media, "matches", { value: touch && query.includes("(pointer: coarse)") });
    return media;
  } });
  composerDrafts.set(draftKey, "", "replace");
});

afterEach(async () => {
  await page.close();
  composerDrafts.set(draftKey, "", "replace");
  mock.restore();
});

async function ring(over: Partial<ComposerProps> = {}): Promise<HTMLElement> {
  const props: ComposerProps = {
    paneId: pane, agent: "claude", agentStatus: "idle", connected: true, autoFocus: false,
    metadata: { model: "claude-opus-5-5", reasoning_effort: null, context: { used: 116_000, window: 200_000 } },
    onSend: () => true, onAbort() {}, onUploadImage: async () => "", ...over,
  };
  await page.render(<Composer {...props} />);
  return page.one(".composer-context");
}

async function tap(element: HTMLElement): Promise<{ readonly focusKept: boolean }> {
  const down = new window.PointerEvent("pointerdown", { bubbles: true, cancelable: true, pointerType: "touch" });
  await act(async () => { element.dispatchEvent(down); element.click(); });
  return { focusKept: down.defaultPrevented };
}

const labelledBy = (button: HTMLElement): string | null => document.getElementById(button.getAttribute("aria-labelledby") ?? "")?.textContent ?? null;

it("a touch screen's ring is a button named by its number, and a tap opens that number over it (#5020)", async () => {
  const button = await ring();
  expect([button.tagName, labelledBy(button), button.getAttribute("aria-expanded")]).toEqual(["BUTTON", NUMBER, "false"]);

  await tap(button);

  expect([button.getAttribute("aria-expanded"), button.getAttribute("data-tooltip"), labelledBy(button)]).toEqual(["true", NUMBER, NUMBER]);
});

it("the tap leaves the focus where it is, so the message box keeps the keyboard", async () => {
  expect((await tap(await ring())).focusKept).toBe(true);
});

for (const [how, close] of [
  ["a second tap", (button: HTMLElement) => tap(button)],
  ["a press outside it", () => act(async () => { page.container.dispatchEvent(new window.PointerEvent("pointerdown", { bubbles: true })); })],
  ["typing in the message box", () => page.type(page.one<HTMLTextAreaElement>("textarea.composer-text"), "next")],
] as const) {
  it(`${how} closes the number`, async () => {
    const button = await ring();
    await tap(button);

    await close(button);

    expect(button.getAttribute("aria-expanded")).toBe("false");
  });
}

it("a press outside that closed the number does nothing else: its click goes no further, and the next press works", async () => {
  const sent = mock(() => true);
  composerDrafts.set(draftKey, "a follow-up", "replace");
  const button = await ring({ onSend: sent });
  const send = page.one<HTMLButtonElement>("button.composer-send");
  await tap(button);

  await tap(send);

  expect([button.getAttribute("aria-expanded"), sent.mock.calls.length]).toEqual(["false", 0]);

  await tap(send);

  expect(sent.mock.calls.length).toBe(1);
});

it("a press outside that ended in no click leaves nothing behind for the next press", async () => {
  const sent = mock(() => true);
  composerDrafts.set(draftKey, "a follow-up", "replace");
  const button = await ring({ onSend: sent });
  await tap(button);
  await act(async () => { page.container.dispatchEvent(new window.PointerEvent("pointerdown", { bubbles: true })); });

  await tap(page.one<HTMLButtonElement>("button.composer-send"));

  expect(sent.mock.calls.length).toBe(1);
});

it("the focus moving to another control closes the number, though the tap had left it in the message box", async () => {
  composerDrafts.set(draftKey, "a follow-up", "replace");
  const button = await ring();
  await act(async () => { page.one<HTMLTextAreaElement>("textarea.composer-text").focus(); });
  await tap(button);

  await act(async () => { page.one<HTMLButtonElement>("button.composer-send").focus(); });

  expect(button.getAttribute("aria-expanded")).toBe("false");
});

it("the focus coming to the message box keeps the number open", async () => {
  const button = await ring();
  await tap(button);

  await act(async () => { page.one<HTMLTextAreaElement>("textarea.composer-text").focus(); });

  expect(button.getAttribute("aria-expanded")).toBe("true");
});

it("the Escape that closed the number goes no further, nor do its repeats while it is held; a fresh press is the message box's, which stops the agent's turn", async () => {
  const stopped = mock(() => {});
  composerDrafts.set(draftKey, "a follow-up", "replace");
  const button = await ring({ agentStatus: "working", onAbort: stopped });
  const box = page.one<HTMLTextAreaElement>("textarea.composer-text");
  const key = (type: "keydown" | "keyup", name: string, repeat = false) => act(async () => { box.dispatchEvent(new window.KeyboardEvent(type, { key: name, repeat, bubbles: true, cancelable: true })); });
  const escape = (type: "keydown" | "keyup", repeat = false) => key(type, "Escape", repeat);
  await tap(button);

  await escape("keydown");
  await escape("keydown", true);
  // another key pressed while Escape is still held does not let its later repeats through
  await key("keydown", "Shift");
  await escape("keydown", true);

  expect([button.getAttribute("aria-expanded"), stopped.mock.calls.length]).toEqual(["false", 0]);

  await escape("keyup");
  await escape("keydown");

  expect(stopped.mock.calls.length).toBe(1);
});

it("Escape under a dialog that came up over the app closes the number and stays the dialog's", async () => {
  const button = await ring();
  await tap(button);
  const dialog = document.body.appendChild(document.createElement("div"));
  dialog.setAttribute("aria-modal", "true");
  const heard = mock(() => {});
  dialog.addEventListener("keydown", heard);

  await act(async () => { dialog.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });

  expect([button.getAttribute("aria-expanded"), heard.mock.calls.length]).toEqual(["false", 1]);
});

it("a desktop keeps the ring a keyboard reaches, which a press does not open", async () => {
  touch = false;
  const shown = await ring();
  expect([shown.tagName, shown.getAttribute("tabindex"), shown.getAttribute("title"), shown.hasAttribute("aria-expanded")]).toEqual(["SPAN", "0", NUMBER, false]);

  await tap(shown);

  expect(shown.hasAttribute("aria-expanded")).toBe(false);
});
