import { afterEach, beforeEach, expect, it, jest, mock } from "bun:test";
import { act } from "react";
import type { Page } from "../lib/page.fixture.ts";
import { openComposerPage } from "./Composer.fixture.ts";
import { Composer, type ComposerProps } from "./Composer.tsx";
import { DEFAULT_SETTINGS } from "../lib/settings-model.ts";
import { composerDrafts } from "../lib/composerDraft.ts";
import { ApiError } from "@ovis/sdk/host";

const pane = "send-after-upload-pane";
const draftKey = `ovis:composer-draft:${pane}`;
const LONG = Array.from({ length: 30 }, (_, index) => `line ${index + 1}`).join("\n");
let page: Page;
let uploads: { resolve: (path: string) => void; reject: (error: Error) => void }[];
let sent: unknown[][];
let aborted: number;
let props: ComposerProps;

beforeEach(async () => {
  page = openComposerPage({ frames: "immediate", settings: () => ({ ...DEFAULT_SETTINGS, showUsage: false, showQuickReplies: true, composerAttachLongPaste: true }) });
  composerDrafts.set(draftKey, "", "replace");
  uploads = [];
  sent = [];
  aborted = 0;
  props = {
    paneId: pane, agent: "claude", agentStatus: "idle", connected: true, autoFocus: false,
    onSend: (...args) => { if (args[0] === "yes") return "an older refusal"; sent.push(args); return true; },
    onAbort() { aborted++; },
    onUploadImage: () => { const { promise, resolve, reject } = Promise.withResolvers<string>(); uploads.push({ resolve, reject }); return promise; },
  };
  await page.render(<Composer {...props} />);
});

afterEach(async () => {
  await page.close();
  composerDrafts.set(draftKey, "", "replace");
  mock.restore();
});

const box = () => page.one<HTMLTextAreaElement>('textarea[aria-label="Message"]');
const note = () => page.container.querySelector(".composer-note")?.textContent ?? "";
const settle = () => act(async () => { for (let turn = 0; turn < 5; turn++) await Promise.resolve(); });

async function paste(text = LONG): Promise<void> {
  const event = new page.window.Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: { items: [], getData: (type: string) => (type.startsWith("text") ? text : "") } });
  await act(async () => { box().dispatchEvent(event as unknown as Event); });
  await settle();
}

async function press(key: string, more: KeyboardEventInit = {}): Promise<void> {
  const event = new page.window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...more } as never);
  await act(async () => { box().dispatchEvent(event as unknown as Event); });
}

async function typeInBox(text: string): Promise<void> {
  await act(async () => {
    const element = box();
    element.value += text;
    element.setSelectionRange(element.value.length, element.value.length);
    element.dispatchEvent(new page.window.InputEvent("input", { bubbles: true, inputType: "insertText", data: text }) as unknown as Event);
  });
}

async function type(text: string): Promise<void> {
  await act(async () => { composerDrafts.set(draftKey, (previous) => previous + text, "box"); });
}

async function compose(phase: "start" | "end"): Promise<void> {
  if (phase === "end") jest.useFakeTimers({ doNotFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
  try {
    await act(async () => {
      const field = box();
      field.dispatchEvent(new page.window.CompositionEvent(`composition${phase}`, { bubbles: true }) as unknown as Event);
      // React may load before happy-dom exists and listen for the legacy IME keys instead.
      const key = phase === "start" ? { type: "keydown", key: "Process", keyCode: 229 } : { type: "keyup", key: "Enter", keyCode: 13 };
      field.dispatchEvent(new page.window.KeyboardEvent(key.type, { ...key, bubbles: true }) as unknown as Event);
      if (phase === "end") jest.runOnlyPendingTimers();
    });
  } finally {
    if (phase === "end") jest.useRealTimers();
  }
}

async function finish(index = 0, path = ".ovis/pasted-text.txt"): Promise<void> {
  await act(async () => { uploads[index]!.resolve(path); });
  await settle();
}

it("sends once, with the file's path, when the upload ends after Enter was pressed twice", async () => {
  await paste();
  await type("read this");
  await press("Enter");
  await press("Enter");
  expect(sent).toHaveLength(0);
  expect(note()).toContain("Sends when the upload finishes.");
  await finish();
  expect(sent).toHaveLength(1);
  expect(sent[0]![0]).toContain("@.ovis/pasted-text.txt");
  expect(sent[0]![0]).toContain("read this");
  expect(composerDrafts.read(draftKey).text).toBe("");
  expect(note()).toBe("");
});

it("sends a pasted file alone, from the Send button too", async () => {
  await paste();
  await act(async () => { page.one<HTMLButtonElement>('button[aria-label="Send message"]').click(); });
  await finish();
  expect(sent.map(([message]) => String(message).trim())).toEqual(["@.ovis/pasted-text.txt"]);
});

it("waits for every file of the message", async () => {
  await paste();
  await paste(`${LONG}\nsecond`);
  await press("Enter");
  await finish(0, ".ovis/one.txt");
  expect(sent).toHaveLength(0);
  expect(note()).toContain("Sends when the upload finishes.");
  await finish(1, ".ovis/two.txt");
  expect(sent).toHaveLength(1);
  expect(sent[0]![0]).toContain("@.ovis/one.txt");
  expect(sent[0]![0]).toContain("@.ovis/two.txt");
});

it("keeps Ctrl+Enter a Send now", async () => {
  await paste();
  await press("Enter", { ctrlKey: true });
  await finish();
  expect(sent).toHaveLength(1);
  expect(sent[0]![4]).toBe(true);
});

it("does not send a paste no Send was pressed on", async () => {
  await paste();
  await finish();
  expect(sent).toHaveLength(0);
});

const withdrawals: [string, () => Promise<void>, string][] = [
  ["the person types on", () => typeInBox("more"), ""],
  ["the text changes some other way", () => type(" more"), "Not sent. Send it again."],
  ["another file is added", () => paste(`${LONG}\nanother`), ""],
  ["the file is removed", () => act(async () => { page.one<HTMLButtonElement>(".composer-attachment button[aria-label^='Remove']").click(); }), "Not sent. Send it again."],
  ["Cancel is pressed", () => act(async () => { page.one<HTMLButtonElement>(".composer-note-action").click(); }), ""],
  ["Escape is pressed", () => press("Escape"), ""],
  ["the PC disconnects and is back", async () => {
    await page.render(<Composer {...props} connected={false} />);
    await page.render(<Composer {...props} connected />);
  }, "Not sent: the terminal is disconnected."],
  ["the agent asks a question, which the message would answer", () => page.render(<Composer {...props} card={{ id: "q1", refusal: "" }} />), "Not sent. Send it again."],
  ["another tab writes the same text over the draft", () => act(async () => { composerDrafts.set(draftKey, composerDrafts.read(draftKey).text, "replace"); }), "Not sent. Send it again."],
];

it.each(withdrawals)("does not send after the upload when %s", async (_, withdraw, said) => {
  await type("read this ");
  await paste();
  await press("Enter");
  await withdraw();
  expect(note()).not.toContain("Sends when the upload finishes.");
  if (said !== "") expect(note()).toContain(said);
  for (const [index] of uploads.entries()) await finish(index, `.ovis/${index}.txt`);
  expect(sent).toHaveLength(0);
  expect(composerDrafts.read(draftKey).text).toContain("read this");
});

it("does not send after a failed upload, says why, and leaves a retry for the next Send", async () => {
  await type("read this");
  await paste();
  await press("Enter");
  await act(async () => { uploads[0]!.reject(new ApiError("/api/pane/image", 502, "", null)); });
  await settle();
  expect(note()).toContain("could not be attached");
  expect(sent).toHaveLength(0);
  const again = [...page.container.querySelectorAll<HTMLButtonElement>(".composer-note-action")].find((button) => button.textContent === "Try again");
  await act(async () => { again!.click(); });
  await settle();
  await finish(1);
  expect(sent).toHaveLength(0);
  await press("Enter");
  expect(sent).toHaveLength(1);
});

it("takes Escape for the wait alone while the agent works", async () => {
  await page.render(<Composer {...props} agentStatus="working" />);
  await type("read this");
  await paste();
  await press("Enter");
  await press("Escape");
  expect(aborted).toBe(0);
  await press("Escape");
  expect(aborted).toBe(1);
});

it("does not send as a message what was pressed as the answer of a question since gone", async () => {
  await page.render(<Composer {...props} card={{ id: "q1", refusal: "" }} />);
  await paste();
  await press("Enter");
  await page.render(<Composer {...props} card={null} />);
  await finish();
  expect(sent).toHaveLength(0);
  expect(note()).toContain("Not sent. Send it again.");
});

it("answers the same question it was pressed on", async () => {
  await page.render(<Composer {...props} card={{ id: "q1", refusal: "" }} />);
  await paste();
  await press("Enter");
  await page.render(<Composer {...props} card={{ id: "q1", refusal: "" }} />);
  await finish();
  expect(sent).toHaveLength(1);
});

it("holds the message while a word is composed, and sends it once the composition ends unchanged", async () => {
  await paste();
  await press("Enter");
  await compose("start");
  await finish();
  expect(sent).toHaveLength(0);
  await compose("end");
  expect(sent).toHaveLength(1);
  expect(sent[0]![0]).toContain("@.ovis/pasted-text.txt");
});

it("promises nothing for a lone /command, whose file waits for more text", async () => {
  await paste();
  await act(async () => { composerDrafts.set(draftKey, "/foo", "box"); });
  await press("Escape");
  await press("Enter");
  expect(note()).not.toContain("Sends when the upload finishes.");
  await finish();
  expect(sent).toHaveLength(0);
});

it("says a message another send kept back was not sent, over a note from before", async () => {
  await type("read this ");
  await paste();
  await press("Enter");
  const reply = [...page.container.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "yes")!;
  await act(async () => { reply.click(); });
  await settle();
  expect(note()).toContain("an older refusal");
  await act(async () => { composerDrafts.begin(draftKey); });
  await finish();
  expect(sent).toHaveLength(0);
  expect(note()).toContain("Not sent. Send it again.");
});

it("sends nothing when the pane is left before the upload ends", async () => {
  await paste();
  await press("Enter");
  await page.render(<div />);
  await finish();
  expect(sent).toHaveLength(0);
});
