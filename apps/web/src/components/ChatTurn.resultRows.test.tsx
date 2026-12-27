/** The rows of what came back to a chat (an ended task, a teammate's delivery, a notice): what each draws, says and copies. */
import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { act } from "react";

import type { ConversationPart, ConversationTurn, OmoTaskResult } from "../../../../packages/protocol/protocol.ts";
import * as clipboard from "../../../../next/bridge/lib/clipboard.ts";
import { ChatRowMemoryContext, chatRowMemory, type ChatRowMemory } from "../lib/chatRowState.tsx";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { Turn } from "./ChatTurn.tsx";

let page: Page;
beforeEach(() => {
  page = openPage();
  page.setGlobals({ ResizeObserver: page.window.ResizeObserver });
});
afterEach(() => page.close());

const COPY_FAILED = "Couldn't copy. Select the text and copy it manually.";
const TEAMMATE = '<teammate-message teammate_id="reviewer" summary="Checked the build">**Two** notes.</teammate-message>';
const IDLE = '<teammate-message teammate_id="reviewer">{"type":"idle_notification","from":"reviewer"}</teammate-message>';

const task = (over: Partial<OmoTaskResult> = {}): ConversationTurn => ({ role: "assistant", ts: null, parts: [{ kind: "task_result", tasks: [{
  id: "t1", title: "Read the parser", result: "It has **one** bug.\nIn the loop.", status: "completed", agent: "explore", duration_ms: 61_000,
  model: null, turns: null, tool_calls: null, tokens: null, ...over,
}] }] });
const teammate = (text = TEAMMATE): ConversationTurn => ({ role: "user", ts: null, parts: [{ kind: "text", text }] });
const notice = (over: Partial<Extract<ConversationPart, { kind: "notice" }>> = {}, ts: string | null = null): ConversationTurn =>
  ({ role: "assistant", ts, parts: [{ kind: "notice", source: "async-result", text: "The build completed.\nSee the log.", ...over }] });

const COMMAND = { agent: "command", title: "bun test\nbun run lint", status: "failed", result: "Command exited with code 2\nOne test failed." } as const;

const draw = (turn: ConversationTurn, memory: ChatRowMemory | null = null): Promise<void> => page.render(<SettingsProvider>
  <ChatRowMemoryContext.Provider value={memory}><Turn paneId="w1:p1" turn={turn} rowKey="r1" live={false} waiting={false} showThinking={false} /></ChatRowMemoryContext.Provider>
</SettingsProvider>);
const row = (): HTMLElement => page.one(".chat-task-result");
const head = (): HTMLButtonElement => page.one<HTMLButtonElement>(".chat-task-result-head");
const copyButton = (label: string): HTMLButtonElement => page.one<HTMLButtonElement>(`.chat-task-result-copy[aria-label="${label}"]`);
const press = (button: HTMLButtonElement): Promise<void> => act(async () => { button.click(); });

const own = (element: Element): string => [...element.childNodes].filter((node) => node.nodeType === 3).map((node) => node.textContent).join("");
/** The element tree with the names, roles and states it carries; the styling utilities are left out. */
function outline(element: Element, depth = 0): string {
  const icon = [...element.classList].find((name) => name.startsWith("lucide-"));
  const names = icon !== undefined ? [icon] : [...element.classList].filter((name) => /^(?:chat-|markdown$|visually-hidden$)|^is-(?!static|moving)/.test(name)).sort();
  const attributes = ["role", "aria-expanded", "aria-label", "aria-hidden", "title", "type"].flatMap((name) => element.hasAttribute(name) ? [`${name}=${JSON.stringify(element.getAttribute(name))}`] : []);
  const drawnElsewhere = icon !== undefined || names.includes("markdown");
  const text = names.includes("markdown") ? element.textContent : own(element);
  const line = `${"  ".repeat(depth)}${[[element.tagName.toLowerCase(), ...names].join("."), ...attributes, ...(text ? [JSON.stringify(text)] : [])].join(" ")}`;
  return [line, ...(drawnElsewhere ? [] : [...element.children].map((child) => outline(child, depth + 1)))].join("\n");
}
/** What a screen reader has for a button without a label of its own: its text, without what is hidden from it. */
const spoken = (element: Element): string => [...element.childNodes].map((node) => node.nodeType === 3 ? node.textContent ?? ""
  : (node as Element).getAttribute("aria-hidden") === "true" ? "" : spoken(node as Element)).filter(Boolean).join(" ");


const COPY_OUTPUT = `button.chat-cmd-copy.chat-task-result-copy aria-label="Copy output" title="Copy output" type="button"
            svg.lucide-copy aria-hidden="true"`;

describe("a result row", () => {
  it("draws an ended command, closed and open", async () => {
    await draw(task(COMMAND));
    expect(outline(row())).toBe(`div.chat-task-result.is-command.is-failed
  button.chat-task-result-head aria-expanded="false" title="bun test\\nbun run lint" type="button"
    span.chat-task-result-icon aria-hidden="true"
      svg.lucide-circle-exclamation-point aria-hidden="true"
    span.chat-task-result-main
      span.chat-task-result-title "bun test\\nbun run lint"
      span.chat-task-result-preview "One test failed."
    span.chat-task-result-exit "exit 2"
    span.chat-task-result-status "failed"
    span.chat-task-result-time "1m 1s"
    svg.lucide-chevron-right aria-hidden="true"
  div
    div`);
    await press(head());
    expect(outline(row())).toBe(`div.chat-task-result.is-command.is-failed.is-open
  button.chat-task-result-head aria-expanded="true" title="bun test\\nbun run lint" type="button"
    span.chat-task-result-icon aria-hidden="true"
      svg.lucide-circle-exclamation-point aria-hidden="true"
    span.chat-task-result-main
      span.chat-task-result-title "bun test\\nbun run lint"
    span.chat-task-result-exit "exit 2"
    span.chat-task-result-status "failed"
    span.chat-task-result-time "1m 1s"
    svg.lucide-chevron-right aria-hidden="true"
  div
    div
      div.chat-task-result-body
        div.chat-task-result-cmd
          span.chat-cmd-prompt aria-hidden="true" "$"
          pre.chat-cmd-line "bun test\\nbun run lint"
          button.chat-cmd-copy.chat-task-result-copy aria-label="Copy command" title="Copy command" type="button"
            svg.lucide-copy aria-hidden="true"
        div.chat-task-result-body-head
          span.chat-task-result-body-label "Error"
          ${COPY_OUTPUT}
        pre.chat-task-result-output.chat-tool-io "Command exited with code 2\\nOne test failed."`);
  });

  it("draws a teammate's message, closed and open", async () => {
    await draw(teammate());
    expect(outline(row())).toBe(`div.chat-task-result.chat-teammate-message.is-completed
  button.chat-task-result-head aria-expanded="false" title="reviewer" type="button"
    span.chat-task-result-icon aria-hidden="true"
      svg.lucide-users aria-hidden="true"
    span.chat-task-result-main
      span.chat-task-result-title "reviewer"
      span.chat-task-result-preview.chat-teammate-preview "Checked the build"
    span.chat-task-result-status "Teammate message"
    svg.lucide-chevron-right aria-hidden="true"
  div
    div`);
    await press(head());
    expect(outline(row())).toBe(`div.chat-task-result.chat-teammate-message.is-completed.is-open
  button.chat-task-result-head aria-expanded="true" title="reviewer" type="button"
    span.chat-task-result-icon aria-hidden="true"
      svg.lucide-users aria-hidden="true"
    span.chat-task-result-main
      span.chat-task-result-title "reviewer"
    span.chat-task-result-status "Teammate message"
    svg.lucide-chevron-right aria-hidden="true"
  div
    div
      div.chat-task-result-body
        div.chat-task-result-body-head
          span.chat-task-result-body-label "Output"
          ${COPY_OUTPUT}
        div.markdown "Two notes."
        details.chat-teammate-raw
          summary "Original delivery"
          pre ${JSON.stringify(TEAMMATE)}`);
  });

  it("draws a notice as a named region, closed and open", async () => {
    await draw(notice());
    expect(outline(row())).toBe(`section.chat-notice.chat-task-result aria-label="Background result delivered"
  button.chat-task-result-head aria-expanded="false" title="Background result delivered" type="button"
    span.chat-task-result-icon aria-hidden="true"
      svg.lucide-bell aria-hidden="true"
    span.chat-task-result-main
      span.chat-notice-label.chat-task-result-title "Background result delivered"
      span.chat-task-result-preview "The build completed."
    svg.lucide-chevron-right aria-hidden="true"
  div
    div`);
    await press(head());
    expect(outline(row())).toBe(`section.chat-notice.chat-task-result.is-open aria-label="Background result delivered"
  button.chat-task-result-head aria-expanded="true" title="Background result delivered" type="button"
    span.chat-task-result-icon aria-hidden="true"
      svg.lucide-bell aria-hidden="true"
    span.chat-task-result-main
      span.chat-notice-label.chat-task-result-title "Background result delivered"
    svg.lucide-chevron-right aria-hidden="true"
  div
    div
      div.chat-task-result-body
        div.chat-task-result-body-head
          span.chat-task-result-body-label "Output"
          ${COPY_OUTPUT}
        pre.chat-notice-text.chat-tool-io "The build completed.\\nSee the log."`);
  });

  it("opens to a note where there is nothing to copy or the result is cut", async () => {
    await draw(task({ status: "cancelled", result: "", result_cut: true }));
    await press(head());
    expect(row().querySelectorAll(".chat-task-result-copy")).toHaveLength(0);
    expect([...row().querySelectorAll(".chat-task-result-note")].map((note) => note.textContent)).toEqual(["The task reported no result", "This is the first part of a longer result"]);
    await draw(teammate(IDLE));
    await press(head());
    expect(page.one(".chat-task-result-note").textContent).toBe("The teammate is available; no result was included");
  });

  for (const [kind, turn, name, icon] of [
    ["a finished task", task(), "Read the parser It has one bug. done explore · 1m 1s", "git-branch"],
    ["a cancelled task", task({ status: "cancelled", result: "", model: "gpt-5", turns: 2 }), "Read the parser explore · GPT-5 · 2 turns cancelled 1m 1s", "git-branch"],
    ["a failed command", task(COMMAND), "bun test\nbun run lint One test failed. exit 2 failed 1m 1s", "circle-exclamation-point"],
    ["a teammate's message", teammate(), "reviewer Checked the build Teammate message", "users"],
    ["an idle teammate", teammate(IDLE), "reviewer Teammate idle", "users"],
    ["a delivered result", notice(), "Background result delivered The build completed.", "bell"],
    ["an error notice", notice({ source: "error" }), "The build completed. See the log.", "circle-exclamation-point"],
    ["a shell notice", notice({ source: "shell" }), "The build completed. See the log.", "square-terminal"],
  ] as const) it(`names the button of ${kind}`, async () => {
    await draw(turn);
    expect(spoken(head())).toBe(name);
    expect(page.one(".chat-task-result-icon > svg").classList.contains(`lucide-${icon}`)).toBe(true);
  });

  it("puts a notice's time in its head", async () => {
    await draw(notice({}, "2026-01-01T12:00:00Z"));
    expect(head().querySelectorAll(".chat-task-result-time > time")).toHaveLength(1);
  });

  for (const [kind, turn, label, text, after] of [
    ["a task's result", task(), "Copy output", "It has **one** bug.\nIn the loop.", "chat-task-result-body-head"],
    ["a command's output", task(COMMAND), "Copy output", COMMAND.result, "chat-task-result-body-head"],
    ["a command", task(COMMAND), "Copy command", COMMAND.title, "chat-task-result-body-head"],
    ["a command that reported nothing", task({ ...COMMAND, result: "" }), "Copy command", COMMAND.title, "chat-task-result-cmd"],
    ["a teammate's message", teammate(), "Copy output", "**Two** notes.", "chat-task-result-body-head"],
    ["an idle teammate's delivery", teammate(IDLE), "Copy output", IDLE, "chat-task-result-body-head"],
    ["a notice", notice(), "Copy output", "The build completed.\nSee the log.", "chat-task-result-body-head"],
  ] as const) it(`copies ${kind}, and says when it could not`, async () => {
    using write = spyOn(clipboard, "copyText").mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await draw(turn);
    await press(head());
    const copy = copyButton(label);
    await press(copy);
    expect(write).toHaveBeenLastCalledWith(text);
    expect(page.one('[role="alert"]').textContent).toBe(COPY_FAILED);
    expect(page.one('[role="alert"]').previousElementSibling?.classList.contains(after)).toBe(true);
    expect(copy.getAttribute("aria-label")).toBe(label);
    await press(copy);
    expect(page.container.querySelector('[role="alert"]')).toBeNull();
    expect(copy.getAttribute("aria-label")).toBe("Copied");
    expect(copy.title).toBe("Copied");
  });

  for (const [kind, turn, key] of [["task", task(), "task:t1"], ["teammate", teammate(), "teammate:0"], ["notice", notice(), "notice"]] as const) it(`keeps a ${kind} row open when the list draws it again`, async () => {
    const memory = chatRowMemory(new Map(), "r1");
    await draw(turn, memory);
    await press(head());
    expect(memory.toggles.get(key)).toBe(true);
    await page.render(null);
    await draw(turn, memory);
    expect(head().getAttribute("aria-expanded")).toBe("true");
    await press(head());
    expect(memory.toggles.get(key)).toBe(false);
  });

  it("repeats a short command in full only when its head cut it as it opened", async () => {
    for (const width of [100, 40]) {
      await page.render(null);
      await draw(task({ ...COMMAND, title: "bun test" }));
      const title = page.one(".chat-task-result-title");
      Object.defineProperties(title, { scrollWidth: { configurable: true, value: 100 }, clientWidth: { configurable: true, value: width } });
      await press(head());
      expect(page.container.querySelector(".chat-task-result-cmd > pre")?.textContent ?? null).toBe(width < 100 ? "bun test" : null);
    }
  });

  it("tells the list of ended tasks when a row opens and closes", async () => {
    await draw(task());
    const settled = () => page.one(".chat-task-results").classList.contains("is-settled");
    expect(settled()).toBe(true);
    await press(head());
    expect(settled()).toBe(false);
    await press(head());
    expect(settled()).toBe(true);
  });

  it("keeps the looks that differ between the rows", async () => {
    const look = async (turn: ConversationTurn) => {
      await draw(turn);
      const has = (selector: string, name: string) => page.container.querySelector(selector)?.classList.contains(name) ?? false;
      return {
        mono: has(".chat-task-result-title", "font-mono"), monoPreview: has(".chat-task-result-preview", "font-mono"),
        preview: has(".chat-task-result-preview", "text-xs") ? "xs" : has(".chat-task-result-preview", "text-meta") ? "meta" : null,
        icon: has(".chat-task-result-icon", "text-status-blocked") ? "blocked" : has(".chat-task-result-icon", "text-text-dim") ? "dim" : "done",
        dot: has(".chat-task-result-icon", "after:bg-status-done"), rigidTitle: has(".chat-task-result-title", "flex-none"), spaced: has(".chat-task-result", "my-[var(--space-2)]"),
      };
    };
    const plain = { mono: false, monoPreview: false, preview: "meta", icon: "dim", dot: false, rigidTitle: false, spaced: false };
    const command = { mono: true, monoPreview: true };
    expect(await look(task())).toEqual({ ...plain, icon: "done" });
    expect(await look(task({ status: "cancelled" }))).toEqual(plain);
    expect(await look(task(COMMAND))).toEqual({ ...plain, ...command, icon: "blocked" });
    expect(await look(task({ ...COMMAND, status: "completed" }))).toEqual({ ...plain, ...command });
    expect(await look(teammate())).toEqual({ ...plain, preview: "xs", icon: "done", dot: true });
    expect(await look(teammate(IDLE))).toEqual({ ...plain, preview: null });
    expect(await look(notice())).toEqual({ ...plain, rigidTitle: true, spaced: true });
    expect(await look(notice({ source: "error" }))).toEqual({ ...plain, icon: "blocked", rigidTitle: true, spaced: true });
    expect(await look(notice({ source: "shell" }))).toEqual({ ...plain, ...command, rigidTitle: true, spaced: true });
  });
});
