import { afterEach, beforeEach, describe, expect, it, jest, spyOn } from "bun:test";
import { readFileSync } from "node:fs";
import { act, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { openPage, type Page } from "../lib/page.fixture.ts";
import * as clipboard from "../lib/clipboard.ts";
import * as diff from "../lib/diff.ts";

import type { ConversationPart, ConversationTurn } from "../../../../packages/protocol/protocol.ts";
import { ChatRowMemoryContext, type ChatRowMemory } from "../lib/chatRowState.tsx";
import { SettingsProvider } from "../lib/settings.ts";
import { VISIBLE_ANIMATION_VAR } from "../lib/visibleAnimation.ts";
import { imageMention } from "../lib/compose.ts";
import { ImageViewerContext, PendingWorkHead } from "./ChatWork.tsx";
import { OpenFileContext } from "../lib/filePaths.ts";
import { Turn } from "./ChatTurn.tsx";

describe("live elapsed time", () => {
  it("counts in the pending work header without adding the ticks to its live announcement", async () => {
    const page = openPage();
    jest.useFakeTimers();
    let now = 0;
    const clock = spyOn(Date, "now").mockImplementation(() => now);
    try {
      await page.render(createElement(SettingsProvider, { children: createElement(PendingWorkHead, { title: "Working…" }) }));
      const status = page.one('[role="status"]');
      now = 2000;
      await act(async () => { jest.advanceTimersByTime(1000); });
      const elapsed = status.querySelector(".work-block-elapsed");
      expect(elapsed?.textContent).toBe("· 2s");
      expect(elapsed?.getAttribute("aria-hidden")).toBe("true");
      expect(status.querySelector(".work-block-title")?.textContent).toBe("Working…");
      now = 3000;
      await act(async () => { jest.advanceTimersByTime(1000); });
      expect(elapsed?.textContent).toBe("· 3s");
    } finally {
      clock.mockRestore();
      jest.useRealTimers();
      await page.close();
    }
  });
});

const text = (value: string): ConversationPart => ({ kind: "text", text: value });
const tool = (command: string): ConversationPart => ({ kind: "tool", name: "Bash", summary: command, input: JSON.stringify({ command }), output: "" });

type Folds = { agent?: string; showThinking?: boolean; expandThinking?: boolean; foldWork?: boolean; foldUpdates?: boolean; requestDetails?: boolean };

const render = (parts: ConversationPart[], state: { live: boolean; waiting?: boolean; arrived?: boolean }, role: ConversationTurn["role"] = "assistant", folds: Folds = {}, memory?: ChatRowMemory): string => {
  const turn: ConversationTurn = { role, ts: "2026-01-01T12:00:00Z", end_ts: "2026-01-01T12:01:00Z", parts };
  const languages = Object.getOwnPropertyDescriptor(navigator, "languages");
  Object.defineProperty(navigator, "languages", { configurable: true, value: ["en"] });
  try {
    const chat = createElement(SettingsProvider, { children: createElement(Turn, {
      paneId: "w1:p1", turn, rowKey: "turn:1", live: state.live, waiting: state.waiting ?? false, arrived: state.arrived ?? false, showThinking: false, ...folds,
    }) });
    return renderToStaticMarkup(memory === undefined ? chat : createElement(ChatRowMemoryContext.Provider, { value: memory, children: chat }));
  } finally {
    if (languages) Object.defineProperty(navigator, "languages", languages);
    else Reflect.deleteProperty(navigator, "languages");
  }
};

const titles = (html: string) => [...html.matchAll(/class="work-block-title-text">([^<]*)</g)].map((match) => match[1]);
const expanded = (html: string) => [...html.matchAll(/class="work-block-head[^"]*" aria-expanded="(true|false)"/g)].map((match) => match[1] === "true");
const thoughtsOpen = (html: string) => [...html.matchAll(/class="work-row work-row-thinking[^"]*"><button type="button" class="work-row-head[^"]*" aria-expanded="(true|false)"/g)].map((match) => match[1] === "true");
const reasoning: ConversationPart = { kind: "thinking", text: "Weighing it." };

describe("a bash-mode command", () => {
  it("shows the command, then what it printed, and the output of a failed one as an error", () => {
    const html = render([{ kind: "shell", command: "ls missing", stdout: "", stderr: "ls: missing: No such file or directory" }], { live: false }, "user");
    expect(html).toContain('<code>ls missing</code>');
    const stderrMatch = /<pre class="([^"]*)">ls: missing: No such file or directory<\/pre>/.exec(html);
    expect(stderrMatch).not.toBeNull();
    const stderrClasses = (stderrMatch?.[1] ?? "").split(/\s+/);
    expect(stderrClasses).toContain("chat-tool-io");
    expect(stderrClasses).toContain("chat-shell-stderr");
    expect(stderrClasses).toContain("text-status-blocked");
    expect(stderrClasses).not.toContain("text-text");
    expect(render([{ kind: "shell", command: "true" }], { live: false }, "user")).not.toContain("<pre");
    expect(render([{ kind: "shell", command: "true", stdout: "", stderr: "" }], { live: false }, "user")).not.toContain("<pre");
  });
});

describe("an agent turn's work blocks", () => {
  it("shows a structured edit once and preserves its separate completion output", () => {
    const edit = { path: "note.txt", before: "old note", after: "new note" };
    const memory: ChatRowMemory = { toggles: new Map([["tool:0", true]]), outputs: new Map(), runs: new Map(), dormant: new Map() };
    const legacy = "--- note.txt\nold note\n+++ note.txt\nnew note";
    for (const result of ["", "\ncompleted"]) {
      const html = render([{ kind: "tool", name: "edit", input: "", output: legacy + result, summary: "", edits: [edit] }], { live: true }, "assistant", {}, memory);
      expect(html.match(/new note/g)).toHaveLength(1);
      expect(html.includes("chat-tool-output")).toBe(result !== "");
      if (result) expect(html).toContain("completed");
    }
  });
  it("says Working… for a running turn that has written no work or words yet", () => {
    for (const parts of [[], [text("\n\n")]]) {
      const html = render(parts, { live: true });
      expect(html).toContain("work-block is-live is-pending");
      expect(html).toContain('class="work-block-wool"');
      expect(html).toContain('class="work-block-spark"');
      expect(titles(html)).toEqual(["Working…"]);
      expect(titles(render(parts, { live: false }))).toEqual([]);
    }
  });

  it("draws each run where the agent ran it, with the turn's state and duration on the last", () => {
    const parts = [text("Checking first."), tool("ls"), text("Now the loans."), tool("cat loans"), text("No book is on loan.")];
    const settled = render(parts, { live: false });
    const order = ["Checking first.", "Worked<", "Now the loans.", "Worked for 1m", "No book is on loan."].map((needle) => settled.indexOf(needle));
    expect(order.every((at, index) => at >= 0 && (index === 0 || at > order[index - 1]!))).toBe(true);
    expect(titles(settled)).toEqual(["Worked", "Worked for 1m"]);
    expect(expanded(settled)).toEqual([false, false]);
    const live = render(parts, { live: true });
    expect(titles(live)).toEqual(["Worked", "Working…"]);
    expect(expanded(live)).toEqual([false, true]);
    expect(titles(render(parts, { live: true, waiting: true }))).toEqual(["Worked", "Needs you"]);
  });

  it("names an MCP tool's row by its server and tool, keeping its id in the title (#3875)", () => {
    const id = "mcp__claude_ai_HomeAssistant__get_entity_state";
    const part: ConversationPart = { kind: "tool", name: id, summary: "light.kitchen", input: JSON.stringify({ entity_id: "light.kitchen" }), output: "on" };
    const html = render([part], { live: true });
    expect(html).toMatch(/<span class="work-row-name[^"]*">HomeAssistant get_entity_state<\/span>/);
    expect(html).toContain(`title="${id} · light.kitchen"`);
    expect(html).not.toContain(`>${id}<`);
    const memory: ChatRowMemory = { toggles: new Map([["tool:0", true]]), outputs: new Map(), runs: new Map(), dormant: new Map() };
    expect(render([part], { live: true }, "assistant", {}, memory)).toMatch(new RegExp(`<p class="work-row-tool[^"]*">${id}</p>`));
  });

  it("keeps one block for tools followed by the answer", () => {
    const html = render([tool("ls"), tool("cat a"), text("Done.")], { live: false });
    expect(titles(html)).toEqual(["Worked for 1m"]);
    expect(html.indexOf("Worked for 1m")).toBeLessThan(html.indexOf("Done."));
  });
});

describe("the folds Settings → Chat starts a turn with", () => {
  const commentary = (value: string): ConversationPart => ({ kind: "text", text: value, phase: "commentary" });

  describe("Codex's words still arriving with no phase", () => {
    const text = (value: string): ConversationPart => ({ kind: "text", text: value });
    const before = (html: string, first: string, second: string) => {
      const at = html.indexOf(first), then = html.lastIndexOf(second);
      expect(at, first).toBeGreaterThanOrEqual(0);
      expect(then, second).toBeGreaterThanOrEqual(0);
      return at < then;
    };
    const working = (html: string) => html.match(/Working…/g)?.length ?? 0;

    it("keeps the work under way below them, drawn once", () => {
      const html = render([commentary("Starting."), tool("ls"), text("Next step arriving")], { live: true }, "assistant", { agent: "codex" });
      expect(before(html, "Next step arriving", "Working…")).toBe(true);
      expect(working(html)).toBe(1);
    });

    it("keeps the work under way below them when preceded only by commentary", () => {
      const html = render([commentary("Starting."), text("Next step arriving")], { live: true }, "assistant", { agent: "codex" });
      expect(before(html, "Next step arriving", "Working…")).toBe(true);
      expect(working(html)).toBe(1);
    });

    it("defers to ChatView's footer when the turn has no visible work yet", () => {
      const html = render([text("First words arriving")], { live: true }, "assistant", { agent: "codex" });
      expect(html).toContain("First words arriving");
      expect(working(html)).toBe(0);
    });

    it("defers to ChatView's footer when thinking is hidden, and owns Working… below them when thinking is shown", () => {
      const hidden = render([reasoning, text("First words arriving")], { live: true }, "assistant", { agent: "codex", showThinking: false });
      expect(hidden).toContain("First words arriving");
      expect(working(hidden)).toBe(0);
      const shown = render([reasoning, text("First words arriving")], { live: true }, "assistant", { agent: "codex", showThinking: true });
      expect(before(shown, "First words arriving", "Working…")).toBe(true);
      expect(working(shown)).toBe(1);
    });

    it("keeps it there once they are recorded as a report", () => {
      const html = render([commentary("Starting."), tool("ls"), commentary("Next step arriving")], { live: true }, "assistant", { agent: "codex" });
      expect(before(html, "Next step arriving", "Working…")).toBe(true);
      expect(working(html)).toBe(1);
    });

    it("draws none below them once they are the final answer of a turn that ended", () => {
      const html = render([commentary("Starting."), tool("ls"), { kind: "text", text: "All done.", phase: "final_answer" }], { live: false }, "assistant", { agent: "codex" });
      expect(html).toContain("All done.");
      expect(working(html)).toBe(0);
    });

    it("leaves a final answer Codex has recorded where it was while the turn still runs: the work above it", () => {
      const html = render([commentary("Starting."), tool("ls"), { kind: "text", text: "All done.", phase: "final_answer" }], { live: true }, "assistant", { agent: "codex" });
      expect(before(html, "Working…", "All done.")).toBe(true);
      expect(working(html)).toBe(1);
    });

    it("leaves a turn waiting on the person with its run as the head that says so", () => {
      const html = render([commentary("Starting."), tool("ls"), text("A question for you")], { live: true, waiting: true }, "assistant", { agent: "codex" });
      expect(html).toContain("A question for you");
      expect(working(html)).toBe(0);
      expect(html).toContain("Needs you");
    });

    it("leaves other agents as they were: the work above their streaming words", () => {
      const html = render([tool("ls"), text("Streaming words")], { live: true }, "assistant", { agent: "claude" });
      expect(before(html, "Working…", "Streaming words")).toBe(true);
      expect(working(html)).toBe(1);
    });
  });

  const agents = ["codex", "claude", "copilot", "muse", "another-agent"];
  it.each(agents)("shows %s updates between command groups during and after a turn", (agent) => {
    const parts = [commentary("Checking **inputs**."), tool("ls"), tool("pwd"), commentary("Testing next."), tool("bun test")];
    const running = render(parts, { live: true }, "assistant", { agent });
    expect(titles(running)).toEqual(["Worked", "Working…"]);
    expect(expanded(running)).toEqual([false, true]);
    expect(running).toContain("2 commands");
    expect(running).not.toContain("chat-agent-meta");
    const folded = render(parts, { live: true }, "assistant", { agent, foldWork: true });
    expect(expanded(folded)).toEqual([false, false]);
    expect(expanded(render(parts, { live: false }, "assistant", { agent }))).toEqual([false, false]);
    const settled = render([...parts, text("Done.")], { live: false }, "assistant", { agent });
    for (const html of [running, folded, settled]) {
      const order = ["Checking ", "2 commands", "Testing next.", "1 command"].map(word => html.indexOf(word));
      expect(order.every((pos, i) => pos >= 0 && (!i || pos > order[i - 1]!))).toBe(true);
      expect(html).not.toContain("work-narration");
    }
    expect(titles(settled)).toEqual(["Worked", "Worked for 1m"]);
    expect(expanded(settled)).toEqual([false, false]);
  });

  it.each(agents)("folds %s updates with their commands without folding the final answer", (agent) => {
    const parts = [tool("ls"), commentary("Checking inputs."), tool("pwd"), commentary("Running tests.")];
    const folds = { agent, foldWork: true, foldUpdates: true };
    const running = render(parts, { live: true }, "assistant", folds);
    const settled = render([...parts, text("All tests passed.")], { live: false }, "assistant", folds);
    for (const html of [running, settled]) {
      expect(expanded(html)).toEqual([false]);
      expect(html).toContain("2 commands · 2 progress updates");
      expect(html).not.toContain("Checking inputs.");
      expect(html).not.toContain("Running tests.");
    }
    expect(settled).toContain("All tests passed.");
    expect(settled).toContain("chat-agent-meta");
    expect(render(parts, { live: true }, "assistant", { ...folds, foldWork: false })).toContain("Checking inputs.");
  });

  it("keeps ordinary text between commands visible even when updates are folded", () => {
    const parts = [tool("ls"), text("Save the current folder."), tool("pwd"), { ...text("Done."), phase: "final_answer" as const }];
    const html = render(parts, { live: false }, "assistant", { agent: "gemini", foldWork: true, foldUpdates: true });
    expect(expanded(html)).toEqual([false, false]);
    expect(html).toContain("Save the current folder.");
    expect(html).toContain("Done.");
  });

  it("moves the activity indicator below the latest Codex update when no new tool has started", () => {
    const parts = [tool("ls"), commentary("Next step.")];
    for (const tail of [[], [reasoning]]) {
      const html = render([...parts, ...tail], { live: true }, "assistant", { agent: "codex" });
      expect(titles(html)).toEqual(["Worked", "Working…"]);
      expect(expanded(html)).toEqual([false]);
      expect(html.indexOf("Next step.")).toBeLessThan(html.indexOf("Working…"));
    }
    const shown = render([...parts, reasoning], { live: true }, "assistant", { agent: "codex", showThinking: true });
    expect(titles(shown)).toEqual(["Worked", "Working…"]);
    expect(expanded(shown)).toEqual([false, true]);
  });

  it("leaves a standalone Codex update visible without an empty work group or answer controls", () => {
    const html = render([commentary("Still looking.")], { live: false }, "assistant", { agent: "codex", foldWork: true });
    expect(html).toContain("Still looking.");
    expect(titles(html)).toEqual([]);
    expect(html).not.toContain("chat-agent-meta");
  });

  it("keeps the wait visible below a Codex update before the next call appears", () => {
    for (const previous of [[], [tool("ls")]]) {
      const html = render([...previous, commentary("I need your approval.")], { live: true, waiting: true }, "assistant", { agent: "codex" });
      expect(titles(html)).toEqual(previous.length ? ["Worked", "Needs you"] : ["Needs you"]);
      expect(html.indexOf("Needs you")).toBeGreaterThan(html.indexOf("I need your approval."));
      expect(html).not.toContain("work-block-wool");
    }
  });

  it("starts every work block folded with Collapse work on, including running and waiting ones", () => {
    const parts = [tool("ls"), tool("cat a")];
    const running = render(parts, { live: true }, "assistant", { foldWork: true });
    expect(titles(running)).toEqual(["Working…"]);
    expect(expanded(running)).toEqual([false]);
    expect(running).toContain("2 commands");
    expect(expanded(render(parts, { live: true, waiting: true }, "assistant", { foldWork: true }))).toEqual([false]);
    expect(expanded(render([...parts, commentary("Still looking.")], { live: false }, "assistant", { foldWork: true }))).toEqual([false]);
    expect(expanded(render(parts, { live: true }))).toEqual([true]);
    const done = render([...parts, commentary("Still looking.")], { live: false });
    expect(expanded(done)).toEqual([false]);
    expect(done).toContain("Still looking.");
  });

  it("starts the agent's reasoning open with Expand thinking on, and folded otherwise (#2346)", () => {
    const parts = [reasoning, tool("ls")];
    const open = render(parts, { live: true }, "assistant", { showThinking: true, expandThinking: true });
    expect(thoughtsOpen(open)).toEqual([true]);
    expect(open).toContain("Weighing it.");
    const folded = render(parts, { live: true }, "assistant", { showThinking: true });
    expect(thoughtsOpen(folded)).toEqual([false]);
    expect(folded).not.toContain("Weighing it.");
    expect(thoughtsOpen(render(parts, { live: true }, "assistant", { expandThinking: true }))).toEqual([]);
  });
});

describe("Compaction and failed requests (#901)", () => {
  const failed = (error: string): ConversationPart => ({ kind: "text", text: `Error: ${error}`, failed: true });
  const rows = (html: string) => [...html.matchAll(/class="chat-skill(?: is-error)? chat-failed-requests[^"]*"(?: open="")?><summary[^>]*>.*?<span class="chat-skill-name[^"]*">([^<]*)</g)].map((match) => match[1]);
  const opened = (html: string) => [...html.matchAll(/class="chat-skill(?: is-error)? chat-failed-requests[^"]*"( open="")?>/g)].map((match) => match[1] !== undefined);
  const alerting = (html: string) => [...html.matchAll(/class="chat-skill( is-error)? chat-failed-requests/g)].map((match) => match[1] !== undefined);

  it("draws each failed request as its error line while off, as before", () => {
    const html = render([failed("503 overloaded"), failed("Connection error."), text("hello")], { live: false });
    expect(rows(html)).toEqual([]);
    expect(html).toContain("Error: 503 overloaded");
    expect(html).toContain("Error: Connection error.");
  });

  it("gathers a run of failed requests into one row, saying whether another request followed", () => {
    const on = { requestDetails: true };
    const retried = render([failed("503 overloaded"), failed("Connection error."), text("hello")], { live: false }, "assistant", on);
    expect(rows(retried)).toEqual(["2 requests failed, then tried again"]);
    expect(alerting(retried)).toEqual([false]);
    expect(retried).toContain("<li>503 overloaded</li><li>Connection error.</li>");
    expect(retried).not.toContain("Error: 503");
    expect(retried).toContain("hello");
    const alone = render([failed("401 unauthorized")], { live: false }, "assistant", on);
    expect(rows(alone)).toEqual(["Request failed"]);
    expect(alerting(alone)).toEqual([true]);
    const apart = render([failed("a"), text("partial"), failed("b")], { live: false }, "assistant", on);
    expect(rows(apart)).toEqual(["Request failed, then tried again", "Request failed"]);
    expect(alerting(apart)).toEqual([false, true]);
    expect(opened(alone)).toEqual([true]);
    expect(opened(retried)).toEqual([false]);
    expect(opened(apart)).toEqual([false, true]);
    expect(opened(render([failed("401 unauthorized")], { live: true }, "assistant", on))).toEqual([false]);
  });

  it("names the token counts a compaction recorded only while on", () => {
    const card: ConversationPart = { kind: "compact", text: "folded", tokens_before: 761969, tokens_saved: 493241 };
    const summary = (html: string) => html.match(/<summary[^>]*>(.*?)<\/summary>/)?.[1] ?? "";
    expect(summary(render([card], { live: false }, "user", { requestDetails: true }))).toContain("Conversation compacted · 762k tokens before · 493k tokens saved");
    expect(summary(render([card], { live: false }, "user"))).not.toContain("tokens");
    expect(summary(render([{ kind: "compact", text: "folded" }], { live: false }, "user", { requestDetails: true }))).not.toContain("tokens");
  });
});

describe("a run of todo updates, opened", () => {
  const LIST = ["Read the fixture", "Patch the parser"];
  const todo = (id: string, ops: unknown[], done: number): ConversationPart => ({
    kind: "tool", name: "todo", summary: "todo", input: JSON.stringify({ ops }), call_id: id,
    output: `Overall: ${done}/${LIST.length} done.\n  Fix:\n${LIST.map((item, index) => `    - [${index < done ? "X" : " "}] ${item}`).join("\n")}`,
  });

  it("shows each update's own input and output, not only the list it left (#1601)", () => {
    const parts = [todo("t1", [{ op: "init", list: [{ phase: "Fix", items: LIST }] }], 0), todo("t2", [{ op: "done", task: LIST[0] }], 1)];
    const memory: ChatRowMemory = { toggles: new Map([["tool:0", true], ["tool:1", true]]), outputs: new Map(), runs: new Map(), dormant: new Map() };
    const languages = Object.getOwnPropertyDescriptor(navigator, "languages");
    Object.defineProperty(navigator, "languages", { configurable: true, value: ["en"] });
    let html: string;
    try {
      html = renderToStaticMarkup(createElement(ChatRowMemoryContext.Provider, { value: memory, children: createElement(SettingsProvider, { children: createElement(Turn, {
        paneId: "w1:p1", turn: { role: "assistant", ts: "2026-01-01T12:00:00Z", parts }, rowKey: "turn:1", live: true, waiting: false, showThinking: false,
      }) }) }));
    } finally {
      if (languages) Object.defineProperty(navigator, "languages", languages);
      else Reflect.deleteProperty(navigator, "languages");
    }
    const attempts = html.slice(html.indexOf("work-todo-attempts"));
    expect(html).toContain("work-todo-attempts");
    expect(attempts.match(/aria-expanded="true"/g)?.length).toBe(2);
    for (const [op, done] of [["init", 0], ["done", 1]] as const) {
      expect(attempts).toContain(`&quot;op&quot;: &quot;${op}&quot;`);
      expect(attempts).toContain(`Overall: ${done}/2 done.`);
    }
  });

  it("shows a lone whole-list update opened as its list by status, a cancelled item as dropped", () => {
    // one opencode `todowrite`, as opencode 2.2.2 stored it: the list is the input, the answer only counts
    const part: ConversationPart = {
      kind: "tool", name: "todowrite", summary: "todowrite", call_id: "call_todo_1", state: "ok",
      input: JSON.stringify({ todos: [{ content: "Reproduce", status: "completed" }, { content: "Fix", status: "in_progress" }, { content: "Add a test", status: "cancelled" }] }, null, 2),
      output: "Todos updated: 1/3 completed, 1 in progress, 1 cancelled. In progress: \"Fix\"",
    };
    const memory: ChatRowMemory = { toggles: new Map([["tool:0", true]]), outputs: new Map(), runs: new Map(), dormant: new Map() };
    const languages = Object.getOwnPropertyDescriptor(navigator, "languages");
    Object.defineProperty(navigator, "languages", { configurable: true, value: ["en"] });
    let html: string;
    try {
      html = renderToStaticMarkup(createElement(ChatRowMemoryContext.Provider, { value: memory, children: createElement(SettingsProvider, { children: createElement(Turn, {
        paneId: "w1:p1", turn: { role: "assistant", ts: "2026-01-01T12:00:00Z", parts: [part] }, rowKey: "turn:1", live: true, waiting: false, showThinking: false,
      }) }) }));
    } finally {
      if (languages) Object.defineProperty(navigator, "languages", languages);
      else Reflect.deleteProperty(navigator, "languages");
    }
    expect([...html.matchAll(/class="todo-item is-([a-z_]+)\b/g)].map((match) => match[1])).toEqual(["completed", "in_progress", "dropped"]);
  });
});

describe("an agent turn's folded work, drawn again", () => {
  const commentary = (value: string): ConversationPart => ({ kind: "text", text: value, phase: "commentary" });
  const answer = (value: string): ConversationPart => ({ kind: "text", text: value, phase: "final_answer" });
  let memory: ChatRowMemory;
  let page: Page;
  let resizeObserver: PropertyDescriptor | undefined;

  const view = (parts: ConversationPart[], folds: Folds = {}) => createElement(ChatRowMemoryContext.Provider, { value: memory, children: createElement(SettingsProvider, { children: createElement(Turn, {
    paneId: "w1:p1", turn: { role: "assistant", ts: "2026-01-01T12:00:00Z", parts }, rowKey: "turn:1", live: true, waiting: false, showThinking: false, ...folds,
  }) }) });
  const draw = async (parts: ConversationPart[], folds: Folds = {}) => {
    await page.render(view(parts, folds));
  };
  const heads = () => [...page.container.querySelectorAll<HTMLButtonElement>("button.work-block-head")];
  const opened = () => heads().map((node) => node.getAttribute("aria-expanded"));
  const toggle = async (index: number) => { await act(async () => { heads()[index]!.click(); }); };
  const thoughts = () => [...page.container.querySelectorAll<HTMLButtonElement>("div.work-row.work-row-thinking button")];
  const thoughtOpened = () => thoughts().map((node) => node.getAttribute("aria-expanded"));
  const remount = async (parts: ConversationPart[], folds: Folds = {}) => {
    await page.render(null);
    await draw(parts, folds);
  };
  const nextMessage = async (parts: ConversationPart[], folds: Folds = {}) => {
    memory = { toggles: new Map(), outputs: new Map(), runs: new Map(), dormant: new Map() };
    await remount(parts, folds);
  };

  it("keeps a work block as the reader opened or closed it for its message, whatever Collapse work says", async () => {
    const fold = { foldWork: true };
    await draw([tool("ls")], fold);
    expect(opened()).toEqual(["false"]);
    await toggle(0);
    expect(opened()).toEqual(["true"]);
    await draw([tool("ls"), tool("cat a")], fold);
    expect(opened()).toEqual(["true"]);
    await remount([tool("ls"), tool("cat a")], fold);
    expect(opened()).toEqual(["true"]);
    await draw([tool("ls"), tool("cat a")]);
    await toggle(0);
    await draw([tool("ls"), tool("cat a")], fold);
    await draw([tool("ls"), tool("cat a")]);
    expect(opened()).toEqual(["false"]);
    await nextMessage([tool("ls")], fold);
    expect(opened()).toEqual(["false"]);
    await draw([tool("ls")]);
    expect(opened()).toEqual(["true"]);
  });

  it("keeps reasoning as the reader opened or closed it for its message, whatever Expand thinking says", async () => {
    const expand = { showThinking: true, expandThinking: true };
    await draw([reasoning, tool("ls")], expand);
    expect(thoughtOpened()).toEqual(["true"]);
    await act(async () => { thoughts()[0]!.click(); });
    expect(thoughtOpened()).toEqual(["false"]);
    await draw([reasoning, tool("ls"), tool("cat a")], expand);
    expect(thoughtOpened()).toEqual(["false"]);
    await remount([reasoning, tool("ls"), tool("cat a")], expand);
    expect(thoughtOpened()).toEqual(["false"]);
    await nextMessage([reasoning, tool("ls")], expand);
    expect(thoughtOpened()).toEqual(["true"]);
    await draw([reasoning, tool("ls")], { showThinking: true });
    expect(thoughtOpened()).toEqual(["false"]);
  });

  it("keeps the rows of a block that waits on the user under the off-screen pause", async () => {
    const pending: ConversationPart = { kind: "tool", name: "Bash", summary: "bun test", input: JSON.stringify({ command: "bun test" }), output: "", state: "pending" };
    await page.render(createElement(SettingsProvider, { children: createElement(Turn, {
      paneId: "w1:p1", turn: { role: "assistant", ts: "2026-01-01T12:00:00Z", parts: [pending] }, rowKey: "turn:1", live: true, waiting: true, showThinking: false,
    }) }));
    expect(page.one(".work-row-spinner").closest<HTMLElement>(".work-block")!.style.getPropertyValue(VISIBLE_ANIMATION_VAR)).toBe("running");
  });

  beforeEach(() => {
    page = openPage();
    resizeObserver = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
    Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: page.window.ResizeObserver });
    memory = { toggles: new Map(), outputs: new Map(), runs: new Map(), dormant: new Map() };
  });

  afterEach(async () => {
    await page.close();
    if (resizeObserver) Object.defineProperty(globalThis, "ResizeObserver", resizeObserver);
    else Reflect.deleteProperty(globalThis, "ResizeObserver");
  });

  const withUpdates = { foldWork: true, foldUpdates: true };

  it("can read a folded update and switch back to showing updates separately", async () => {
    const parts = [tool("ls"), commentary("Checking inputs."), tool("pwd"), answer("Done.")];
    await draw(parts, { agent: "claude", ...withUpdates });
    expect(opened()).toEqual(["false"]);
    expect(page.container.textContent).not.toContain("Checking inputs.");
    await toggle(0);
    expect(page.one(".work-narration").textContent).toContain("Checking inputs.");
    await toggle(0);
    await draw(parts, { agent: "claude", foldWork: true });
    expect(opened()).toEqual(["false", "false"]);
    expect(page.container.textContent).toContain("Checking inputs.");
    expect(page.container.textContent).toContain("Done.");
  });

  it("keeps a block folded when the words before its tools join it (#2063)", async () => {
    for (const [before, after] of [[text("Checking."), commentary("Checking.")], [commentary(""), commentary("Checking.")]] as const) {
      memory = { toggles: new Map(), outputs: new Map(), runs: new Map(), dormant: new Map() };
      await draw([before, tool("ls")]);
      await toggle(0);
      expect(opened()).toEqual(["false"]);
      await draw([after, tool("ls")], withUpdates);
      expect(opened()).toEqual(["false"]);
      await remount([after, tool("ls")], withUpdates);
      expect(opened()).toEqual(["false"]);
      await page.render(null);
    }
  });

  it("keeps a block folded when it merges with reasoning the chat does not show (#2111)", async () => {
    const reasoning: ConversationPart = { kind: "thinking", text: "Weighing it." };
    await draw([reasoning, text("Checking."), tool("ls")]);
    expect(opened()).toEqual(["true"]);
    await toggle(0);
    expect(opened()).toEqual(["false"]);
    await draw([reasoning, commentary("Checking."), tool("ls")], withUpdates);
    expect(opened()).toEqual(["false"]);
    await remount([reasoning, commentary("Checking."), tool("ls")], withUpdates);
    expect(opened()).toEqual(["false"]);
    await draw([reasoning, answer("Checking."), tool("ls")]);
    expect(opened()).toEqual(["false"]);
    await remount([reasoning, answer("Checking."), tool("ls")]);
    expect(opened()).toEqual(["false"]);
  });

  it("keeps a block's fold while its run is hidden reasoning alone, until it draws again", async () => {
    const reasoning: ConversationPart = { kind: "thinking", text: "Weighing it." };
    await draw([commentary("Checking."), reasoning], withUpdates);
    await toggle(0);
    expect(opened()).toEqual(["true"]);
    await toggle(0);
    expect(opened()).toEqual(["false"]);
    await draw([answer("Checking."), reasoning]);
    expect(opened()).toEqual([]);
    await draw([answer("Checking."), { ...reasoning, text: "Weighing it again." }]);
    expect(opened()).toEqual([]);
    await draw([answer("Checking."), { ...reasoning, text: "Weighing it again." }, tool("ls")]);
    expect(opened()).toEqual(["false"]);
    await remount([answer("Checking."), { ...reasoning, text: "Weighing it again." }, tool("ls")]);
    expect(opened()).toEqual(["false"]);
  });

  it("keeps a merged block's fold when a part leaves it", async () => {
    await draw([tool("ls"), text("One shelf."), commentary("Checking it.")], withUpdates);
    expect(opened()).toEqual(["false", "false"]);
    await toggle(0);
    expect(opened()).toEqual(["true", "false"]);
    await draw([tool("ls"), commentary("One shelf."), commentary("Checking it.")], withUpdates);
    expect(opened()).toEqual(["true"]);
    await toggle(0);
    expect(opened()).toEqual(["false"]);
    await draw([tool("ls"), commentary("One shelf."), answer("Checking it.")], withUpdates);
    expect(opened()).toEqual(["false"]);
    await remount([tool("ls"), commentary("One shelf."), answer("Checking it.")]);
    expect(opened()).toEqual(["false"]);
  });

  it("marks an answer as arriving once: the row the list draws again is not marked", async () => {
    const arrived = () => createElement(ChatRowMemoryContext.Provider, { value: memory, children: createElement(SettingsProvider, { children: createElement(Turn, {
      paneId: "w1:p1", turn: { role: "assistant", ts: "2026-01-01T12:00:00Z", parts: [text("Done.")] }, rowKey: "turn:1", live: false, waiting: false, arrived: true, showThinking: false,
    }) }) });
    await page.render(arrived());
    expect(page.one(".chat-turn-agent").getAttribute("data-fresh")).toBe("true");
    await page.render(null);
    await page.render(arrived());
    expect(page.one(".chat-turn-agent").getAttribute("data-fresh")).toBeNull();
  });

  it("keeps a streaming reply the list draws again still until more of it streams in", async () => {
    const streaming = (words: string) => createElement(ChatRowMemoryContext.Provider, { value: memory, children: createElement(SettingsProvider, { children: createElement(Turn, {
      paneId: "w1:p1", turn: { role: "assistant", ts: "2026-01-01T12:00:00Z", parts: [text(words)] }, rowKey: "turn:1", live: true, waiting: false, arrived: true, showThinking: false,
    }) }) });
    await page.render(streaming("First words."));
    expect(page.one(".markdown").getAttribute("data-streaming")).toBe("true");
    await page.render(null);
    await page.render(streaming("First words.\n\nWritten while the reader was away."));
    expect(page.one(".markdown").getAttribute("data-streaming")).toBeNull();
    await page.render(streaming("First words.\n\nWritten while the reader was away.\n\nWritten now."));
    expect(page.one(".markdown").getAttribute("data-streaming")).toBe("true");
  });
});

describe("a user message's images", () => {
  const shot = "/work/My App/.ovis/paste-20261202-080000-0a1b2c3d.png";
  const other = "/work/.ovis/shot-20261202-080100-0a1b2c3e.png";
  const chips = (html: string) => [...html.matchAll(/class="markdown-image-chip[^"]*"[^>]*>([^<]*)</g)].map((match) => match[1]);
  const numbers = (html: string) => [...html.matchAll(/class="chat-user-image-number[^"]*"[^>]*>([^<]*)</g)].map((match) => match[1]);
  const bubble = (html: string) => (/class="chat-bubble-body[^"]*">(.*?)<\/div><\/div>/s.exec(html)?.[1] ?? "").replace(/<[^>]*>/g, "");

  it("draws each image the words name as a numbered chip in its place, its thumbnail numbered the same, other paths as typed", () => {
    const html = render([text(`${imageMention(shot)}why does this differ from ${imageMention(other)}in @src/app.ts?`)], { live: false }, "user");
    expect(chips(html)).toEqual(["[Image #1]", "[Image #2]"]);
    expect(numbers(html)).toEqual(["[Image #1]", "[Image #2]"]);
    expect(bubble(html)).toBe("[Image #1] why does this differ from [Image #2] in @src/app.ts?");
  });

  it("keeps an image path the user typed as typed, beside its thumbnail: only an upload becomes a chip", () => {
    const html = render([text(`compare @/home/me/new.png with ${imageMention(shot)}please`)], { live: false }, "user");
    expect(numbers(html)).toEqual(["[Image #1]", "[Image #2]"]);
    expect(chips(html)).toEqual(["[Image #2]"]);
    expect(bubble(html)).toBe("compare @/home/me/new.png with [Image #2] please");
  });

  it("numbers the images the words name after the message's attachments", () => {
    const html = render([{ kind: "image", ref: "r", media_type: "image/png" }, text(`see ${imageMention(shot)}`)], { live: false }, "user");
    expect(numbers(html)).toEqual(["[Image #1]", "[Image #2]"]);
    expect(chips(html)).toEqual(["[Image #2]"]);
  });

  it("draws an image whose path holds Markdown's delimiters as its chip, in code too, and keeps them in the words around it", () => {
    const odd = "/home/__tests__/.ovis/paste-20261103-065352-8f69b25b.png";
    const html = render([text(`Explain ${imageMention(odd)}please, **really** and \` @${odd} \` or \`npm test\``)], { live: false }, "user");
    expect(chips(html)).toEqual(["[Image #1]", "[Image #1]"]);
    expect(html).toContain("<strong><span>really</span></strong>");
    expect(html).toContain("<code>npm test</code>");
    expect(bubble(html)).toBe("Explain [Image #1] please, really and  [Image #1]  or npm test");
  });

  it("draws an image named in a code block or display math as its chip too, the rest of the block as typed", () => {
    const html = render([text(`run\n\n\`\`\`sh\nopen @${shot} now\n\`\`\`\n\n$$\nx = @${other}\n$$`)], { live: false }, "user");
    expect(chips(html)).toEqual(["[Image #1]", "[Image #2]"]);
    const blocks = [...html.matchAll(/<pre class="hl-code"><code>(.*?)<\/code><\/pre>/gs)].map((match) => match[1]!.replace(/<[^>]*>/g, ""));
    expect(blocks).toEqual(["open [Image #1] now", "x = [Image #2]"]);
  });

  it("shows a message that is only an image as its thumbnail, with no empty bubble", () => {
    const html = render([text(imageMention(shot))], { live: false }, "user");
    expect(numbers(html)).toEqual(["[Image #1]"]);
    expect(html).not.toContain("chat-bubble");
  });

  describe("mounted", () => {
    let page: Page;
    beforeEach(() => { page = openPage(); });
    afterEach(async () => { await page.close(); });

    it("opens the chip's own image in the viewer the thumbnails open", async () => {
      const opened: [string[], number][] = [];
      const turn: ConversationTurn = { role: "user", ts: null, parts: [text(`${imageMention(shot)}and ${imageMention(other)}`)] };
      await page.render(createElement(SettingsProvider, { children: createElement(ImageViewerContext.Provider, {
        value: (images, index) => { opened.push([images.map((image) => image.name), index]); },
        children: createElement(Turn, { paneId: "w1:p1", turn, rowKey: "turn:1", live: false, waiting: false, showThinking: false }),
      }) }));
      const chip = [...page.container.querySelectorAll<HTMLButtonElement>(".markdown-image-chip")][1]!;
      await act(async () => { chip.click(); });
      expect(opened).toEqual([[[shot, other], 1]]);
    });

    it("keeps the other file paths of a plain code block naming an image openable", async () => {
      const files: string[] = [];
      const turn: ConversationTurn = { role: "user", ts: null, parts: [text(`see\n\n\`\`\`text\nsee /work/src/app.ts and @${shot}\n\`\`\``)] };
      await page.render(createElement(SettingsProvider, { children: createElement(OpenFileContext.Provider, { value: (path: string) => { files.push(path); },
        children: createElement(Turn, { paneId: "w1:p1", turn, rowKey: "turn:1", live: false, waiting: false, showThinking: false }) }) }));
      const code = page.container.querySelector("pre")!;
      expect(code.querySelector(".markdown-image-chip")?.textContent).toBe("[Image #1]");
      await act(async () => { code.querySelector<HTMLButtonElement>(".markdown-file")!.click(); });
      expect(files).toEqual(["/work/src/app.ts"]);
    });

    it("opens an image named in a link's words as its own chip, beside the link, not the link", async () => {
      const opened: number[] = [];
      const turn: ConversationTurn = { role: "user", ts: null, parts: [text(`check [ see @${shot} here ](https://example.com) and [**bold @${shot} too**](/work/a.ts)`)] };
      await page.render(createElement(SettingsProvider, { children: createElement(ImageViewerContext.Provider, {
        value: (_images, index) => { opened.push(index); },
        children: createElement(OpenFileContext.Provider, { value: () => {},
          children: createElement(Turn, { paneId: "w1:p1", turn, rowKey: "turn:1", live: false, waiting: false, showThinking: false }) }),
      }) }));
      const chips = [...page.container.querySelectorAll<HTMLButtonElement>(".markdown-image-chip")];
      expect(chips.map((chip) => chip.closest("a, .markdown-file") === null)).toEqual([true, true]);
      expect([...page.container.querySelectorAll("a")].map((link) => link.textContent?.trim())).toEqual(["see", "here"]);
      expect([...page.container.querySelectorAll(".markdown-file strong")].map((label) => label.textContent?.trim())).toEqual(["bold", "too"]);
      const chip = chips[0]!;
      await act(async () => { chip.click(); });
      expect(opened).toEqual([0]);
    });

    it("copies a code block naming an image with its path as typed", async () => {
      using copied = spyOn(clipboard, "copyText").mockImplementation(() => Promise.resolve(true));
      const turn: ConversationTurn = { role: "user", ts: null, parts: [text(`see\n\n\`\`\`\nopen @${shot}\n\`\`\``)] };
      await page.render(createElement(SettingsProvider, { children: createElement(Turn, { paneId: "w1:p1", turn, rowKey: "turn:1", live: false, waiting: false, showThinking: false }) }));
      await act(async () => { page.container.querySelector<HTMLButtonElement>(".markdown-code-copy")!.click(); });
      expect(copied).toHaveBeenCalledWith(`open @${shot}`);
    });
  });
});

describe("work log disclosure", () => {
  let page: Page;
  let resizeObserver: PropertyDescriptor | undefined;
  beforeEach(() => {
    page = openPage();
    resizeObserver = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
    Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: page.window.ResizeObserver });
  });
  afterEach(async () => {
    try { await page.close(); }
    finally {
      if (resizeObserver) Object.defineProperty(globalThis, "ResizeObserver", resizeObserver);
      else Reflect.deleteProperty(globalThis, "ResizeObserver");
    }
  });

  const notice: ConversationTurn = { role: "assistant", ts: null, parts: [{ kind: "notice", source: "async-result", text: "The build completed.\nSee the full output." }] };
  const draw = (turn: ConversationTurn = notice) => page.render(createElement(SettingsProvider, { children: createElement("section", null,
    createElement("p", { id: "outside" }, "Selected text outside the row"),
    createElement(Turn, { paneId: "w1:p1", turn, rowKey: "work-log", live: false, waiting: false, showThinking: false }),
  ) }));
  const select = (selector: string) => {
    const node = page.window.document.querySelector(selector);
    if (!node) throw new Error(`No selection target: ${selector}`);
    const selection = page.window.getSelection()!;
    selection.selectAllChildren(node);
    expect(selection.isCollapsed).toBe(false);
  };
  const click = (button: HTMLButtonElement, detail: number) => {
    button.dispatchEvent(new page.window.MouseEvent("click", { bubbles: true, detail }) as unknown as Event);
  };
  const pointerDown = (button: HTMLButtonElement) => {
    button.dispatchEvent(new page.window.PointerEvent("pointerdown", { bubbles: true }) as unknown as Event);
  };

  it("allows keyboard activation with an unrelated text selection", async () => {
    await draw();
    select("#outside");
    const head = page.one<HTMLButtonElement>(".chat-notice > button");
    head.focus();
    await act(async () => { click(head, 0); });
    expect(head.getAttribute("aria-expanded")).toBe("true");
    expect(page.container.querySelector("pre")?.textContent).toContain("See the full output.");
    await act(async () => { click(head, 0); });
    expect(head.getAttribute("aria-expanded")).toBe("false");
  });

  it("keeps a head drag selected but opens on the first pointer click with selection elsewhere", async () => {
    await draw();
    const head = page.one<HTMLButtonElement>(".chat-notice > button");
    await act(async () => { pointerDown(head); select(".chat-task-result-title"); click(head, 1); });
    expect(head.getAttribute("aria-expanded")).toBe("false");
    expect(page.window.getSelection()?.toString()).toBe("Background result delivered");
    select("#outside");
    await act(async () => { pointerDown(head); page.window.getSelection()?.removeAllRanges(); click(head, 1); });
    expect(head.getAttribute("aria-expanded")).toBe("true");
  });
  it("shows full task output on demand and reports a failed copy without losing the row", async () => {
    const result = "Command exited with code 1.\nCommand output:\nFixture failure.\nMore details.";
    const task: ConversationTurn = { role: "assistant", ts: null, parts: [{ kind: "task_result", tasks: [{
      id: "copy", title: "bun test", result, status: "failed", agent: "command", duration_ms: 1000,
      model: null, turns: null, tool_calls: null, tokens: null,
    }] }] };
    using write = spyOn(clipboard, "copyText").mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await draw(task);
    const head = page.one<HTMLButtonElement>(".chat-task-result-head");
    expect(head.textContent).toContain("Fixture failure.");
    expect(page.container.textContent).not.toContain("More details.");
    await act(async () => { click(head, 0); });
    expect(head.getAttribute("aria-expanded")).toBe("true");
    expect(page.container.querySelector("pre")?.textContent).toContain("More details.");
    const copy = page.one<HTMLButtonElement>('[aria-label="Copy output"]');
    await act(async () => { copy.click(); });
    expect(write).toHaveBeenLastCalledWith(result);
    expect(page.one('[role="alert"]').textContent).toContain("Couldn't copy");
    await act(async () => { copy.click(); });
    expect(page.container.querySelector('[role="alert"]')).toBeNull();
    await act(async () => { click(head, 0); });
    expect(head.getAttribute("aria-expanded")).toBe("false");
  });

  it("shows a compact notice and teammate preview before their full delivery is opened", async () => {
    await draw();
    expect(page.one(".chat-notice .chat-task-result-preview").textContent).toBe("The build completed.");
    expect(page.container.textContent).not.toContain("See the full output.");
    await draw({ role: "user", ts: null, parts: [{ kind: "text", text: '<teammate-message teammate_id="reviewer" summary="Checked the build">Full teammate reply</teammate-message>' }] });
    expect(page.one(".chat-teammate-preview").textContent).toBe("Checked the build");
    expect(page.container.textContent).not.toContain("Full teammate reply");
    await act(async () => { click(page.one(".chat-teammate-message > button"), 0); });
    expect(page.one(".chat-teammate-message .markdown").textContent).toContain("Full teammate reply");
  });
});

describe("completed background work", () => {
  it("summarizes a mixed batch and previews a failed command without its boilerplate", () => {
    const failed = {
      id: "cmd", title: "bun test", agent: "command", status: "failed" as const,
      result: "Command exited with code 1.\nCommand output:\nA regression failed.\nStack trace details.",
      duration_ms: 1000, model: null, turns: null, tool_calls: null, tokens: null,
    };
    const done = { ...failed, id: "agent", title: "Review the diff", agent: "reviewer", status: "completed" as const, result: "Two checks passed.", duration_ms: 2000 };
    const html = render([{ kind: "task_result", tasks: [failed, done] }], { live: false }).replaceAll("<!-- -->", "");
    expect(html).toContain("A regression failed.");
    expect(html).not.toContain("Stack trace details.");
    expect(html).toContain("exit 1");
    expect(html).toContain("1 done");
    expect(html).toContain("1 failed");
    expect(html).toContain("3s");
  });
});

describe("turn changed-files summary and patch stats", () => {
  it("prefixes every line in a run, including blank lines and repeated context", () => {
    const edit = { path: "note.txt", before: "keep\na\nb\nkeep\n", after: "keep\nc\n\nd\nkeep\n" };
    const memory: ChatRowMemory = { toggles: new Map([["tool:0", true]]), outputs: new Map(), runs: new Map(), dormant: new Map() };
    const html = render([{ kind: "tool", name: "edit", input: "", output: "", summary: "", edits: [edit] }], { live: true }, "assistant", {}, memory);
    const diffText = html.match(/<pre class="chat-diff [^"]*">([\s\S]*?)<\/pre>/)?.[1]?.replace(/<[^>]+>/g, "");
    expect(diffText).toBe("  keep\n- a\n- b\n+ c\n+ \n+ d\n  keep\n  \n");
    expect(html).toContain("+3");
    expect(html).toContain("-2");
  });

  it("avoids running lineDiff on live turns or turns without an answer, and computes it once settled", () => {
    const editTool: ConversationPart = {
      kind: "tool", name: "Edit", summary: "apps/web/src/app.ts",
      input: JSON.stringify({ file_path: "apps/web/src/app.ts", old_string: "a\nb", new_string: "a\nc\nd" }),
      output: "",
    };
    using spy = spyOn(diff, "lineDiff");
    render([editTool, text("Streaming…")], { live: true }, "assistant", { foldWork: true });
    render([editTool], { live: false }, "assistant", { foldWork: true });
    expect(spy).not.toHaveBeenCalled();

    const settled = render([editTool, text("Done.")], { live: false }, "assistant", { foldWork: true });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(settled).toContain("chat-turn-files-head");
    expect(settled).toContain("+2");
    expect(settled).toContain("-1");
  });

  it("counts +++ and --- body lines inside PatchView diff cards", () => {
    const patch = "*** Begin Patch\n*** Update File: apps/web/src/x.ts\n@@\n-a\n---b\n----\n+a\n+++b\n++++\n*** End Patch";
    const part: ConversationPart = { kind: "tool", name: "apply_patch", summary: "apps/web/src/x.ts", input: patch, output: "" };
    const memory: ChatRowMemory = { toggles: new Map([["tool:0", true]]), outputs: new Map(), runs: new Map(), dormant: new Map() };
    const html = render([part], { live: true }, "assistant", {}, memory);
    expect(html).toMatch(/<span class="diffstat-add[^"]*">\+3<\/span>/);
    expect(html).toMatch(/<span class="diffstat-del[^"]*">-3<\/span>/);
  });

  it("keeps .chat-turn-files-head at var(--touch-target) on coarse pointers", () => {
    const css = readFileSync(new URL("./ChatView.css", import.meta.url), "utf8");
    const coarseBlocks = [...css.matchAll(/@media\s*\(pointer:\s*coarse\)\s*\{([\s\S]*?\n)\}/g)].map((m) => m[1]!);
    expect(coarseBlocks.some((block) => /\.chat-turn-files-head\b[^}]*min-height:\s*var\(--touch-target\)/.test(block))).toBe(true);
  });

  it("marks what is new to the reader, and leaves still what was there when the chat opened", () => {
    // an answer that landed whole after the chat opened fades in as one; one that was there does not
    expect(render([text("Done.")], { live: false, arrived: true })).toContain('data-fresh="true"');
    expect(render([text("Done.")], { live: false })).not.toContain('data-fresh="true"');
    // a reply still streaming fades block by block, never as a whole when it ends
    const streaming = render([text("Working on it.")], { live: true, arrived: true });
    expect(streaming).not.toContain('data-fresh="true"');
    expect(streaming).toContain('data-streaming="true"');
    // a chat opened mid-reply: the blocks already there stay still
    expect(render([text("Working on it.")], { live: true })).not.toContain('data-streaming="true"');
  });

  const opened = (part: ConversationPart) => render([part], { live: true }, "assistant", {}, { toggles: new Map([["tool:0", true]]), outputs: new Map(), runs: new Map(), dormant: new Map() });
  const card = (html: string) => html.slice(html.indexOf("work-step-card"));

  it("opens a step as one card: no part of it draws an edge of its own", () => {
    const parts: ConversationPart[] = [
      { kind: "tool", name: "exec", summary: "git status", input: 'text(await tools.exec_command({cmd:"git status"}))', output: "clean" },
      { kind: "tool", name: "Bash", summary: "bun test", input: JSON.stringify({ command: "bun test" }), output: "1 pass" },
      { kind: "tool", name: "Edit", summary: "src/a.ts", input: JSON.stringify({ file_path: "src/a.ts", old_string: "a", new_string: "b" }), output: "Updated src/a.ts" },
      { kind: "tool", name: "Write", summary: "src/b.ts", input: JSON.stringify({ file_path: "src/b.ts", content: "b" }), output: "" },
      { kind: "tool", name: "apply_patch", summary: "src/c.ts", input: "*** Begin Patch\n*** Update File: src/c.ts\n@@\n-a\n+b\n*** End Patch", output: "Done" },
    ];
    for (const part of parts) {
      const html = opened(part);
      expect(html.match(/work-step-card/g)).toHaveLength(1);
      const inner = [...card(html).slice(card(html).indexOf(">")).matchAll(/class="([^"]*)"/g)].map((match) => (match[1] ?? "").split(/\s+/));
      const edges = inner.filter((names) => names.includes("shadow-highlight") || (names.includes("border") && !names.includes("border-transparent")));
      expect(edges).toEqual([]);
    }
  });

  it("says a command or a file once when its row is open, and still names the row by it", () => {
    const command = opened({ kind: "tool", name: "Bash", summary: "bun test", input: JSON.stringify({ command: "bun test" }), output: "1 pass" });
    expect(command).toMatch(/<span class="visually-hidden">bun test<\/span>/);
    expect(command).toMatch(/<pre class="chat-cmd-line[^"]*">bun test<\/pre>/);
    expect(command).toMatch(/<span class="work-row-tool[^"]*" aria-hidden="true">Bash<\/span>/);
    expect(command).toContain('<section class="chat-tool-output relative" aria-label="Output">');
    const file = opened({ kind: "tool", name: "Edit", summary: "src/a.ts", input: JSON.stringify({ file_path: "src/a.ts", old_string: "a", new_string: "b" }), output: "" });
    expect(file.match(/<span class="work-row-diffstat/g)).toHaveLength(1);
    // the card does not say it: the row keeps it in sight
    const script = opened({ kind: "tool", name: "exec", summary: "git status", input: 'text(await tools.exec_command({cmd:"git status"}))', output: "clean" });
    expect(script).toMatch(/<span class="work-row-summary[^"]*">git status<\/span>/);
    const narrated = opened({ kind: "tool", name: "Bash", summary: "Run the tests", input: JSON.stringify({ command: "bun test", description: "Run the tests" }), output: "1 pass" });
    expect(narrated.match(/Run the tests</g)).toHaveLength(1);
  });

  it("marks a failed step on its card and names what came back an error", () => {
    const html = opened({ kind: "tool", name: "Bash", summary: "bun test", input: JSON.stringify({ command: "bun test" }), output: "1 fail", error: true });
    expect(html).toMatch(/class="work-step-card [^"]* is-error /);
    expect(html).toContain('aria-label="Error"');
  });

  it("leaves out the bare mark a patch's first hunk starts with, and keeps the ones between hunks", () => {
    const html = opened({ kind: "tool", name: "apply_patch", summary: "src/c.ts", input: "*** Begin Patch\n*** Update File: src/c.ts\n@@\n-a\n+b\n@@\n-c\n+d\n*** End Patch", output: "" });
    expect(html.match(/@@/g)).toHaveLength(1);
  });
});
