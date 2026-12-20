import { afterEach, beforeEach, expect, it, mock, spyOn } from "bun:test";
import { act } from "react";
import type { Page } from "../lib/page.fixture.ts";
import { openComposerPage } from "./Composer.fixture.ts";
import { Composer, type ComposerProps } from "./Composer.tsx";
import { type Settings, DEFAULT_SETTINGS } from "../lib/settings-model.ts";
import { composerDrafts } from "../lib/composerDraft.ts";
import { usageCounters } from "../lib/usageCounters.ts";

const pane = "count-pane", draftKey = `ovis:composer-draft:${pane}`;
const otherPane = "count-other", otherKey = `ovis:composer-draft:${otherPane}`;
let page: Page;
let pasteSend = true;
let readText: (() => Promise<string>) | undefined;
let counted: string[];
let countFails: boolean | string = false;
let extraSettings: Partial<Settings> = {};

beforeEach(() => {
  pasteSend = true;
  readText = async () => "from the clipboard";
  page = openComposerPage({
    settings: () => ({ ...DEFAULT_SETTINGS, showUsage: false, composerPasteSend: pasteSend, ...extraSettings }),
  });
  Object.defineProperty(page.window.navigator, "clipboard", { configurable: true, get: () => readText === undefined ? undefined : { readText } });
  composerDrafts.set(draftKey, "", "replace");
  composerDrafts.set(otherKey, "", "replace");
  counted = [];
  countFails = false;
  extraSettings = {};
  spyOn(usageCounters, "paneUse").mockImplementation((name) => {
    if (countFails === name || (countFails === true && name === "chat_send")) throw new Error("storage full");
    counted.push(name);
  });
});

afterEach(async () => {
  await page.close();
  composerDrafts.set(draftKey, "", "replace");
  composerDrafts.set(otherKey, "", "replace");
  mock.restore();
});

function props(sent: unknown[][], result: ReturnType<ComposerProps["onSend"]> = true): ComposerProps {
  return { paneId: pane, agent: "claude", agentStatus: "idle", connected: true, autoFocus: false, onSend: (...args) => { sent.push(args); return result; }, onAbort() {}, onUploadImage: async () => "" };
}

async function press(): Promise<void> {
  await act(async () => { page.one('button[aria-label="Paste and send"]').click(); });
}

it("counts a send once it is taken", async () => {
  const sent: unknown[][] = [];
  await page.render(<Composer {...props(sent)} />);
  await press();
  expect(sent).toHaveLength(1);
  expect(counted.filter((name) => name === "chat_send")).toEqual(["chat_send"]);
});

it("counts no send that is refused", async () => {
  const sent: unknown[][] = [];
  await page.render(<Composer {...props(sent, "The agent is busy.")} />);
  await press();
  expect(sent).toHaveLength(1);
  expect(counted).not.toContain("chat_send");
});

it("releases the draft even when counting fails, so the next send goes", async () => {
  const sent: unknown[][] = [];
  const logged = spyOn(console, "error").mockImplementation(() => {});
  countFails = true;
  await page.render(<Composer {...props(sent)} />);
  await press();
  expect(composerDrafts.read(draftKey).text).toBe("");
  readText = async () => "a second message";
  await press();
  expect(sent.map((call) => call[0])).toEqual(["from the clipboard", "a second message"]);
  expect(logged).toHaveBeenCalled();
});

it("sends through Paste and send even when that button's count fails", async () => {
  const sent: unknown[][] = [];
  const logged = spyOn(console, "error").mockImplementation(() => {});
  countFails = "composer_paste_send";
  await page.render(<Composer {...props(sent)} />);
  await press();
  expect(sent.map((call) => call[0])).toEqual(["from the clipboard"]);
  expect(logged).toHaveBeenCalled();
});

it("stops the agent even when Stop's count fails", async () => {
  const stopped: string[] = [];
  const logged = spyOn(console, "error").mockImplementation(() => {});
  countFails = "composer_stop";
  await page.render(<Composer {...props([])} agentStatus="working" onAbort={() => { stopped.push("stop"); }} />);
  const stop = page.container.querySelector<HTMLButtonElement>('button[aria-label="Stop agent"]');
  expect(stop).not.toBeNull();
  await act(async () => { stop?.click(); });
  expect(stopped).toEqual(["stop"]);
  expect(logged).toHaveBeenCalled();
});

it.each([
  ["a quick reply", "composer_quick_reply"],
  ["the suggestion", "composer_suggestion"],
])("acts on %s even when its count fails", async (_name, failing) => {
  const sent: unknown[][] = [];
  const logged = spyOn(console, "error").mockImplementation(() => {});
  countFails = failing;
  extraSettings = { showQuickReplies: true, quickReplies: ["yes"], suggestionChip: true };
  await page.render(<Composer {...props(sent)} suggestion="run the tests" />);
  const target = failing === "composer_quick_reply" ? "Send “yes”" : "Use the suggestion";
  const button = page.container.querySelector<HTMLButtonElement>(`button[title="${target}"]`);
  expect(button).not.toBeNull();
  await act(async () => { button?.click(); });
  if (failing === "composer_quick_reply") expect(sent.map((call) => call[0])).toEqual(["yes"]);
  else expect(composerDrafts.read(draftKey).text).toBe("run the tests");
  expect(logged).toHaveBeenCalled();
});

it("still draws when telling a control as shown fails", async () => {
  const drawing = spyOn(usageCounters, "draw").mockImplementation(() => { throw new Error("storage full"); });
  const logged = spyOn(console, "error").mockImplementation(() => {});
  await page.render(<Composer {...props([])} />);
  expect(page.container.querySelectorAll("textarea").length).toBeGreaterThan(0);
  expect(logged).toHaveBeenCalled();
  drawing.mockRestore();
});
