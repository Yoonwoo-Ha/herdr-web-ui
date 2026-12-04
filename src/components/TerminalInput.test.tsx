import { afterEach, beforeEach, expect, it, mock, spyOn } from "bun:test";
import { act } from "react";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { TerminalInput } from "./TerminalInput.tsx";
import * as settingsModule from "../lib/settings.ts";
import * as voiceModule from "./VoiceInput.tsx";
import { paneLifetimes } from "../lib/paneLifetime.ts";
import { readTerminalDraft, writeTerminalDraft } from "../lib/terminalDraft.ts";

const owner = "masked-line-pane";
let page: Page;

beforeEach(() => {
  page = openPage("https://ovis.test/");
  const data = new Map<string, string>();
  spyOn(paneLifetimes.paneStorage, "getItem").mockImplementation((key) => data.get(key) ?? null);
  spyOn(paneLifetimes.paneStorage, "setItem").mockImplementation((key, value) => { data.set(key, value); });
  spyOn(paneLifetimes.paneStorage, "removeItem").mockImplementation((key) => { data.delete(key); });
  spyOn(settingsModule, "useSettings").mockImplementation(() => ({ settings: settingsModule.DEFAULT_SETTINGS, resolvedLanguage: "en" }) as ReturnType<typeof settingsModule.useSettings>);
  spyOn(voiceModule, "useDictation").mockReturnValue({ shown: false, voice: { state: "idle" }, forget() {} } as unknown as ReturnType<typeof voiceModule.useDictation>);
  writeTerminalDraft(owner, "");
});

afterEach(async () => {
  await page.close();
  writeTerminalDraft(owner, "");
  mock.restore();
});

// #5285: the prompt's frame is parsed before React swaps the row for the masked field
it("keeps out of the draft what the keyboard commits once a masked prompt is on screen", async () => {
  let masked = false;
  await page.render(<TerminalInput owner={owner} connected onSend={() => false} onEnter={() => true} onInsert={() => false} secretUp={() => masked} />);
  const box = page.one<HTMLTextAreaElement>("textarea.terminal-input-text");
  await page.type(box, "sudo ");
  expect(readTerminalDraft(owner)).toBe("sudo ");
  masked = true;
  await act(async () => {
    box.dispatchEvent(new page.window.CompositionEvent("compositionstart", { bubbles: true }) as unknown as Event);
    box.value = "sudo 비밀번호";
    box.dispatchEvent(new page.window.CompositionEvent("compositionend", { bubbles: true }) as unknown as Event);
  });
  expect(readTerminalDraft(owner)).toBe("sudo ");
  expect(box.value).toBe("sudo ");
});
