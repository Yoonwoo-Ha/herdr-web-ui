import { afterEach, beforeEach, expect, it, mock, spyOn } from "bun:test";
import { act } from "react";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { Composer, type ComposerProps } from "./Composer.tsx";
import * as settingsModule from "../lib/settings.ts";
import { DEFAULT_SETTINGS } from "../lib/settings-model.ts";
import * as commandsModule from "../lib/usePaneCommands.ts";
import * as usageModule from "../lib/usage.ts";
import * as voiceModule from "./VoiceInput.tsx";
import * as facesModule from "../lib/fontFaces.ts";
import { composerDrafts } from "../lib/composerDraft.ts";
import { paneLifetimes } from "../lib/paneLifetime.ts";
import { MAX_COMPOSER_CHARS } from "../lib/compose.ts";

const pane = "long-paste-pane";
const draftKey = `ovis:composer-draft:${pane}`;
let page: Page;
let optIn: boolean;
const frameGlobals = ["requestAnimationFrame", "cancelAnimationFrame", "ResizeObserver"] as const;
const saved = new Map<string, PropertyDescriptor | undefined>();

beforeEach(() => {
  optIn = true;
  page = openPage("https://ovis.test/");
  for (const key of frameGlobals) saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  Object.defineProperty(globalThis, "requestAnimationFrame", { configurable: true, value: () => 1 });
  Object.defineProperty(globalThis, "cancelAnimationFrame", { configurable: true, value: () => {} });
  Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: page.window.ResizeObserver });
  const data = new Map<string, string>();
  spyOn(paneLifetimes.paneStorage, "getItem").mockImplementation((key) => data.get(key) ?? null);
  spyOn(paneLifetimes.paneStorage, "setItem").mockImplementation((key, value) => { data.set(key, value); });
  spyOn(paneLifetimes.paneStorage, "removeItem").mockImplementation((key) => { data.delete(key); });
  spyOn(settingsModule, "useSettings").mockImplementation(() => ({
    settings: { ...DEFAULT_SETTINGS, showUsage: false, composerAttachLongPaste: optIn },
    resolvedLanguage: "en",
  }) as ReturnType<typeof settingsModule.useSettings>);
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

function pasteEvent(text: string): Event {
  const event = new page.window.Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", {
    value: {
      items: [],
      getData: (type: string) => (type === "text" || type === "text/plain" ? text : ""),
    },
  });
  return event as unknown as Event;
}

it("attaches a long paste as a text file chip and restores inline text when 'Paste as text' is clicked", async () => {
  const uploaded: File[] = [];
  const base: ComposerProps = {
    paneId: pane,
    agent: "claude",
    agentStatus: "idle",
    connected: true,
    autoFocus: false,
    onSend: () => true,
    onAbort() {},
    onUploadImage: async (file) => {
      uploaded.push(file as File);
      return ".ovis/pasted-text-1.txt";
    },
  };
  await page.render(<Composer {...base} />);
  const box = page.one<HTMLTextAreaElement>('textarea[aria-label="Message"]');
  const longLog = Array.from({ length: 30 }, (_, index) => `ERROR line ${index + 1}: stack frame`).join("\n");

  await act(async () => {
    box.dispatchEvent(pasteEvent(longLog));
  });
  await act(async () => { await Promise.resolve(); });

  expect(uploaded).toHaveLength(1);
  expect(uploaded[0]!.name).toBe("pasted-text.txt");
  expect(uploaded[0]!.type.startsWith("text/plain")).toBe(true);
  expect(page.container.querySelector(".composer-attachments")?.textContent).toContain("pasted-text.txt");
  expect(page.container.querySelector(".composer-note.is-info")?.textContent).toContain("Attached 30 lines");

  const inlineBtn = page.one<HTMLButtonElement>(".composer-note-action");
  expect(inlineBtn.textContent).toBe("Paste as text");
  await act(async () => { inlineBtn.click(); });

  expect(page.container.querySelector(".composer-attachments")).toBeNull();
  expect(composerDrafts.read(draftKey).text).toBe(longLog);
});

it.each([
  [true, "short snippet\nsecond line"],
  [false, "x".repeat(1_500)],
] as const)("leaves paste to the browser with the setting %s for this input", async (enabled, text) => {
  optIn = enabled;
  const uploaded: File[] = [];
  await page.render(
    <Composer
      paneId={pane}
      agent="claude"
      agentStatus="idle"
      connected={true}
      autoFocus={false}
      onSend={() => true}
      onAbort={() => {}}
      onUploadImage={async (file) => { uploaded.push(file as File); return ".ovis/file.txt"; }}
    />,
  );
  const box = page.one<HTMLTextAreaElement>('textarea[aria-label="Message"]');
  const event = pasteEvent(text);
  await act(async () => { box.dispatchEvent(event); });
  expect(event.defaultPrevented).toBe(false);
  expect(uploaded).toHaveLength(0);
});

it("replaces selected draft text on long paste and keeps 'Paste as text' free of the replaced selection", async () => {
  const uploaded: File[] = [];
  await page.render(
    <Composer
      paneId={pane}
      agent="claude"
      agentStatus="idle"
      connected={true}
      autoFocus={false}
      onSend={() => true}
      onAbort={() => {}}
      onUploadImage={async (file) => {
        uploaded.push(file as File);
        return ".ovis/paste.txt";
      }}
    />,
  );
  const box = page.one<HTMLTextAreaElement>('textarea[aria-label="Message"]');
  await act(async () => {
    composerDrafts.set(draftKey, "Before REMOVE after", "replace");
  });
  box.focus();
  box.setSelectionRange(7, 13); // "REMOVE"
  const longText = "x".repeat(1500);

  await act(async () => {
    box.dispatchEvent(pasteEvent(longText));
  });
  await act(async () => { await Promise.resolve(); });

  expect(uploaded).toHaveLength(1);
  expect(page.container.querySelector(".composer-note.is-info")?.textContent).toContain("Attached 1 line (");
  expect(composerDrafts.read(draftKey).text).not.toContain("REMOVE");
  expect(composerDrafts.read(draftKey).text).toContain("@.ovis/paste.txt");

  const inlineBtn = page.one<HTMLButtonElement>(".composer-note-action");
  expect(inlineBtn.textContent).toBe("Paste as text");
  await act(async () => { inlineBtn.click(); });

  expect(composerDrafts.read(draftKey).text).toBe(`Before ${longText} after`);
  expect(composerDrafts.read(draftKey).text).not.toContain("REMOVE");
});

it("keeps long-pasted text recoverable via 'Paste as text' when upload fails", async () => {
  await page.render(
    <Composer
      paneId={pane}
      agent="claude"
      agentStatus="idle"
      connected={true}
      autoFocus={false}
      onSend={() => true}
      onAbort={() => {}}
      onUploadImage={async () => { throw new Error("upload interrupted"); }}
    />,
  );
  const box = page.one<HTMLTextAreaElement>('textarea[aria-label="Message"]');
  await act(async () => {
    composerDrafts.set(draftKey, "REMOVE", "replace");
  });
  box.focus();
  box.setSelectionRange(0, 6);
  const longText = "y".repeat(1500);

  await act(async () => {
    box.dispatchEvent(pasteEvent(longText));
  });
  expect(composerDrafts.read(draftKey).text).toBe("");
  expect(page.container.querySelector('.composer-note[role="alert"]')).not.toBeNull();
  const buttons = [...page.container.querySelectorAll<HTMLButtonElement>(".composer-note-action")];
  const labels = buttons.map((button) => button.textContent);
  expect(labels).toContain("Try again");
  expect(labels).toContain("Paste as text");

  const pasteBtn = buttons.find((button) => button.textContent === "Paste as text")!;
  await act(async () => { pasteBtn.click(); });

  expect(composerDrafts.read(draftKey).text).toBe(longText);
  expect(page.container.querySelector(".composer-attachments")).toBeNull();
});

// a phone keyboard's clipboard panel or suggestion chip puts its text in with no paste event
function composer(uploaded: File[], extra: Partial<ComposerProps> = {}) {
  return (
    <Composer paneId={pane} agent="claude" agentStatus="idle" connected={true} autoFocus={false} onSend={() => true} onAbort={() => {}}
      onUploadImage={async (file) => { uploaded.push(file as File); return ".ovis/paste.txt"; }} {...extra} />
  );
}

/**
 * What Chrome's textarea keeps of an insertion with `room` UTF-16 code units left
 * (HTMLTextAreaElement::SanitizeUserInputValue): a cut never splits a surrogate pair.
 */
function chromeKeeps(data: string, room: number): string {
  if (room <= 0) return "";
  if (data.length <= room) return data;
  const lead = data.charCodeAt(room - 1);
  return data.slice(0, lead >= 0xd800 && lead <= 0xdbff ? room - 1 : room);
}

/**
 * The keyboard's insertion as the browser makes it: its beforeinput, then (unless cancelled) the text put in at the
 * selection as Chrome clips it at the box's maxLength, then input and change for that one edit. Nothing kept, nothing
 * changes and no input event follows.
 */
async function keyboardPut(box: HTMLTextAreaElement, data: string, options: { cancelable?: boolean; inputType?: string; isComposing?: boolean } = {}): Promise<Event> {
  const { cancelable = true, inputType = "insertText", isComposing = false } = options;
  const before = new page.window.InputEvent("beforeinput", { bubbles: true, cancelable, inputType, data, isComposing }) as unknown as Event;
  await act(async () => {
    box.dispatchEvent(before);
    if (before.defaultPrevented) return;
    const { selectionStart: start, selectionEnd: end, value } = box;
    const put = chromeKeeps(data, box.maxLength - (value.length - (end - start)));
    if (put === "") return;
    box.value = value.slice(0, start) + put + value.slice(end);
    box.setSelectionRange(start + put.length, start + put.length);
    box.dispatchEvent(new page.window.InputEvent("input", { bubbles: true, inputType, data, isComposing }) as unknown as Event);
    box.dispatchEvent(new page.window.Event("change", { bubbles: true }) as unknown as Event);
  });
  await act(async () => { await Promise.resolve(); });
  return before;
}

const longLines = Array.from({ length: 30 }, (_, index) => `ERROR line ${index + 1}: stack frame`).join("\n");

it.each([true, false])("attaches a long text a phone keyboard puts in (beforeinput cancelable: %s) once, as a paste", async (cancelable) => {
  const uploaded: File[] = [];
  await page.render(composer(uploaded));
  const box = page.one<HTMLTextAreaElement>('textarea[aria-label="Message"]');
  box.focus();
  const before = await keyboardPut(box, longLines, { cancelable });
  expect(before.defaultPrevented).toBe(cancelable);
  expect(uploaded).toHaveLength(1);
  expect(await uploaded[0]!.text()).toBe(longLines);
  expect(box.value).not.toContain("ERROR line");
  expect(page.container.querySelector(".composer-note.is-info")?.textContent).toContain("Attached 30 lines");
  await act(async () => { page.one<HTMLButtonElement>(".composer-note-action").click(); });
  expect(composerDrafts.read(draftKey).text).toBe(longLines);
});

it.each([true, false])("replaces a selection inside a draft with the keyboard's long text, whole past the box's length (cancelable: %s)", async (cancelable) => {
  const uploaded: File[] = [];
  await page.render(composer(uploaded));
  const box = page.one<HTMLTextAreaElement>('textarea[aria-label="Message"]');
  await act(async () => { composerDrafts.set(draftKey, "Before REMOVE after", "replace"); });
  box.focus();
  box.setSelectionRange(7, 13);
  const huge = "z".repeat(MAX_COMPOSER_CHARS + 5_000);
  await keyboardPut(box, huge, { cancelable });
  expect(uploaded).toHaveLength(1);
  // the file holds the whole text, never the box's clipped copy
  expect((await uploaded[0]!.text()).length).toBe(huge.length);
  const draft = composerDrafts.read(draftKey).text;
  expect(draft.startsWith("Before ")).toBe(true);
  expect(draft.endsWith(" after")).toBe(true);
  expect(draft).not.toContain("REMOVE");
  expect(draft).not.toContain("zzz");
  expect(draft).toContain("@.ovis/paste.txt");
});

it.each([true, false])("replaces a selection the box clips the keyboard's long text back to, the draft unchanged by it (cancelable: %s)", async (cancelable) => {
  const uploaded: File[] = [];
  await page.render(composer(uploaded));
  const box = page.one<HTMLTextAreaElement>('textarea[aria-label="Message"]');
  const full = "a".repeat(MAX_COMPOSER_CHARS);
  await act(async () => { composerDrafts.set(draftKey, full, "replace"); });
  box.focus();
  // the last character selected: the box keeps one character of the insertion, the same one, and its value is as it was
  box.setSelectionRange(full.length - 1, full.length);
  const long = "a".repeat(1_600);
  await keyboardPut(box, long, { cancelable });
  expect(uploaded).toHaveLength(1);
  expect(await uploaded[0]!.text()).toBe(long);
  // the selected character went with the selection: the file stands in its place
  const draft = composerDrafts.read(draftKey).text;
  expect(draft.slice(0, full.length - 1)).toBe("a".repeat(full.length - 1));
  expect(draft.charAt(full.length - 1)).not.toBe("a");
  // nothing left pending: the next edit is the box's own
  await keyboardPut(box, "b", { cancelable: false });
  expect(uploaded).toHaveLength(1);
});

it.each([
  ["a short insertion", "short words from the keyboard", {}],
  ["whitespace only", " ".repeat(2_000), {}],
  ["a Korean composition", "가".repeat(1_600), { inputType: "insertCompositionText", isComposing: true }],
  ["an insertText inside a composition", "가".repeat(1_600), { isComposing: true }],
  ["autocorrect", "w".repeat(1_600), { inputType: "insertReplacementText" }],
  ["an undo", "u".repeat(1_600), { inputType: "historyUndo" }],
  ["a drop", "d".repeat(1_600), { inputType: "insertFromDrop" }],
] as const)("leaves %s to the box", async (_name, data, options) => {
  const uploaded: File[] = [];
  await page.render(composer(uploaded));
  const box = page.one<HTMLTextAreaElement>('textarea[aria-label="Message"]');
  box.focus();
  const before = await keyboardPut(box, data, { cancelable: true, ...options });
  expect(before.defaultPrevented).toBe(false);
  expect(uploaded).toHaveLength(0);
  expect(box.value).toBe(data);
});

it("leaves the keyboard's long text to the box while a composition is open, with the setting off, and under a secret prompt", async () => {
  const uploaded: File[] = [];
  await page.render(composer(uploaded));
  let box = page.one<HTMLTextAreaElement>('textarea[aria-label="Message"]');
  box.focus();
  await act(async () => { box.dispatchEvent(new page.window.CompositionEvent("compositionstart", { bubbles: true }) as unknown as Event); });
  expect((await keyboardPut(box, longLines)).defaultPrevented).toBe(false);
  await act(async () => { box.dispatchEvent(new page.window.CompositionEvent("compositionend", { bubbles: true }) as unknown as Event); });
  expect(uploaded).toHaveLength(0);

  for (const extra of [{ setting: false }, { secret: true }]) {
    optIn = !("setting" in extra);
    await page.render(composer(uploaded, "secret" in extra ? { secretUp: () => true } : {}));
    await act(async () => { composerDrafts.set(draftKey, "", "replace"); });
    box = page.one<HTMLTextAreaElement>('textarea[aria-label="Message"]');
    box.focus();
    expect((await keyboardPut(box, longLines)).defaultPrevented).toBe(false);
  }
  expect(uploaded).toHaveLength(0);
});

it("takes back no later change for a keyboard insertion that did not arrive as announced, nor a draft the composer fills", async () => {
  const uploaded: File[] = [];
  await page.render(composer(uploaded));
  const box = page.one<HTMLTextAreaElement>('textarea[aria-label="Message"]');
  box.focus();
  // an uncancellable insertText whose input never matches it: the next typed letter stays a letter
  await act(async () => {
    box.dispatchEvent(new page.window.InputEvent("beforeinput", { bubbles: true, cancelable: false, inputType: "insertText", data: longLines }) as unknown as Event);
    box.value = "E";
    box.setSelectionRange(1, 1);
    box.dispatchEvent(new page.window.InputEvent("input", { bubbles: true, inputType: "insertText", data: "E" }) as unknown as Event);
  });
  expect(box.value).toBe("E");
  expect(composerDrafts.read(draftKey).text).toBe("E");
  // a restored draft, however long, is the composer's own fill
  await act(async () => { composerDrafts.set(draftKey, longLines, "replace"); });
  await act(async () => { await Promise.resolve(); });
  expect(uploaded).toHaveLength(0);
  expect(composerDrafts.read(draftKey).text).toBe(longLines);
});

it("attaches a browser paste once: its own beforeinput (insertFromPaste) and input never attach it again", async () => {
  const uploaded: File[] = [];
  await page.render(composer(uploaded));
  let box = page.one<HTMLTextAreaElement>('textarea[aria-label="Message"]');
  box.focus();
  const paste = pasteEvent(longLines);
  await act(async () => { box.dispatchEvent(paste); });
  expect(paste.defaultPrevented).toBe(true);
  const after = new page.window.InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertFromPaste", data: longLines }) as unknown as Event;
  await act(async () => { box.dispatchEvent(after); });
  expect(after.defaultPrevented).toBe(false);
  expect(uploaded).toHaveLength(1);

  // with the setting off the browser pastes, and its insertFromPaste stays text
  optIn = false;
  await page.render(composer(uploaded));
  await act(async () => { composerDrafts.set(draftKey, "", "replace"); });
  box = page.one<HTMLTextAreaElement>('textarea[aria-label="Message"]');
  box.focus();
  const left = pasteEvent(longLines);
  await act(async () => { box.dispatchEvent(left); });
  expect(left.defaultPrevented).toBe(false);
  await keyboardPut(box, longLines, { inputType: "insertFromPaste" });
  expect(uploaded).toHaveLength(1);
  expect(composerDrafts.read(draftKey).text).toBe(longLines);
});

it.each([true, false])("attaches the whole text where the box keeps one code unit short of its length, not to split an emoji (draft: %s)", async (withDraft) => {
  const uploaded: File[] = [];
  await page.render(composer(uploaded));
  const box = page.one<HTMLTextAreaElement>('textarea[aria-label="Message"]');
  const draft = withDraft ? "Before REMOVE after" : "";
  await act(async () => { composerDrafts.set(draftKey, draft, "replace"); });
  box.focus();
  if (withDraft) box.setSelectionRange(7, 13);
  const room = MAX_COMPOSER_CHARS - (draft.length - (withDraft ? 6 : 0));
  // the room ends inside the first emoji: the box keeps one code unit less than it has room for
  const text = "a".repeat(room - 1) + "😀".repeat(2_500);
  expect(chromeKeeps(text, room).length).toBe(room - 1);
  await keyboardPut(box, text, { cancelable: false });
  expect(uploaded).toHaveLength(1);
  expect(await uploaded[0]!.text()).toBe(text);
  const now = composerDrafts.read(draftKey).text;
  expect(now).not.toContain("aaaa");
  expect(now).not.toContain("REMOVE");
  if (withDraft) expect([now.startsWith("Before "), now.endsWith(" after")]).toEqual([true, true]);
});

it("attaches the keyboard's long text at once where the box is full and keeps none of it, and leaves the next edit alone", async () => {
  const uploaded: File[] = [];
  await page.render(composer(uploaded));
  const box = page.one<HTMLTextAreaElement>('textarea[aria-label="Message"]');
  const full = "f".repeat(MAX_COMPOSER_CHARS);
  await act(async () => { composerDrafts.set(draftKey, full, "replace"); });
  box.focus();
  box.setSelectionRange(full.length, full.length);
  // no room: the box keeps nothing and sends no input event
  await keyboardPut(box, longLines, { cancelable: false });
  expect(uploaded).toHaveLength(1);
  expect(await uploaded[0]!.text()).toBe(longLines);
  // the next edit, a deletion, is the box's own
  const before = composerDrafts.read(draftKey).text;
  await act(async () => {
    box.value = before.slice(0, -1);
    box.setSelectionRange(box.value.length, box.value.length);
    box.dispatchEvent(new page.window.InputEvent("input", { bubbles: true, inputType: "deleteContentBackward" }) as unknown as Event);
  });
  expect(uploaded).toHaveLength(1);
  expect(composerDrafts.read(draftKey).text).toBe(before.slice(0, -1));
});

it("leaves no keyboard insertion pending past an edit that is not it: the next insertion of that text is the box's own", async () => {
  const uploaded: File[] = [];
  await page.render(composer(uploaded));
  const box = page.one<HTMLTextAreaElement>('textarea[aria-label="Message"]');
  box.focus();
  // an uncancellable long insertText that never arrives, then a typed letter
  await act(async () => {
    box.dispatchEvent(new page.window.InputEvent("beforeinput", { bubbles: true, cancelable: false, inputType: "insertText", data: longLines }) as unknown as Event);
    box.value = "x";
    box.setSelectionRange(1, 1);
    box.dispatchEvent(new page.window.InputEvent("input", { bubbles: true, inputType: "insertText", data: "x" }) as unknown as Event);
  });
  // the same text put in later with no beforeinput of its own (a script, a restored value): not taken
  await act(async () => {
    box.value = "x" + longLines;
    box.setSelectionRange(box.value.length, box.value.length);
    box.dispatchEvent(new page.window.Event("input", { bubbles: true }) as unknown as Event);
  });
  expect(uploaded).toHaveLength(0);
  expect(composerDrafts.read(draftKey).text).toBe("x" + longLines);
});
