import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { act, createElement, type ComponentProps } from "react";
import { openPage, type Page } from "../lib/page.fixture.ts";

import type { ConversationResponse } from "../../../../packages/protocol/protocol.ts";
import { currentWaitingSends, forgetWaitingSends, WAITING_STUCK_MS, rememberWaitingSend, waitingKey } from "../lib/sentWaiting.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { ChatView } from "./ChatView.tsx";

const descriptors = new Map<string, PropertyDescriptor | undefined>();
let page: Page;
let answer: ConversationResponse | Promise<ConversationResponse>;
let fetchSpy: ReturnType<typeof spyOn<typeof globalThis, "fetch">>;

beforeEach(() => {
  page = openPage();
  // happy-dom cannot parse CSS.escape() output inside these JSON-key attribute selectors.
  const select = page.window.HTMLElement.prototype.querySelector;
  Object.defineProperty(page.window.HTMLElement.prototype, "querySelector", { configurable: true, value(this: HTMLElement, selector: string) {
    const escaped = /^\[data-chat-row="(.*)"\]$/.exec(selector)?.[1];
    if (escaped === undefined) return select.call(this, selector);
    const key = escaped.replace(/\\(.)/g, "$1");
    return [...this.querySelectorAll("[data-chat-row]")].find((node) => node.getAttribute("data-chat-row") === key) ?? null;
  } });
  const values = {
    Node: page.window.Node, Element: page.window.Element, HTMLElement: page.window.HTMLElement, HTMLDivElement: page.window.HTMLDivElement,
    requestAnimationFrame: () => 1, cancelAnimationFrame() {},
    CSS: page.window.CSS,
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    MutationObserver: page.window.MutationObserver,
  };
  for (const [key, value] of Object.entries(values)) {
    descriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  fetchSpy = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: RequestInfo | URL) =>
    (typeof input === "string" ? input : input instanceof URL ? input.href : input.url).includes("pane/conversation?") ? Response.json(await answer) : Response.json({ commands: [], prompt: null }), { preconnect: globalThis.fetch.preconnect }));
});

async function within(signal: Promise<void>, ms: number, what: string): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`${what} did not come within ${ms} ms`)), ms); });
  try { await Promise.race([signal, late]); } finally { clearTimeout(timer); }
}

afterEach(async () => {
  await page.close();
  fetchSpy.mockRestore();
  for (const [key, descriptor] of descriptors) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
  descriptors.clear();
});

test.each([["working", false], ["idle", true]] as const)(
  "a send waits for the agent's turn while its conversation says it is %s, whatever herdr's idle says",
  async (activity, resting) => {
    const paneId = `waiting-${activity}`;
    answer = { source: "grok-transcript", activity, turns: [{ role: "assistant", ts: new Date(Date.now() - 10_000).toISOString(), parts: [{ kind: "text", text: "earlier" }] }] };
    rememberWaitingSend(waitingKey("local", paneId), "fix the bug", Date.now() - WAITING_STUCK_MS);
    try {
      let applied!: () => void;
      const read = new Promise<void>((resolve) => { applied = resolve; });
      await page.render(createElement(SettingsProvider, null, createElement(ChatView, {
          paneId, refreshKey: 0, connected: true, ended: false, agent: "grok", agentStatus: "idle", onMetadata: () => { applied(); },
      })));
      await act(async () => { await within(read, 5_000, "the conversation read"); });
      expect(page.container.querySelector(".chat-sent-waiting-list") !== null).toBe(resting);
    } finally { act(() => { forgetWaitingSends(waitingKey("local", paneId)); }); }
  },
);

test("a send with pasted tabs leaves no waiting copy once Pi's transcript records them as four spaces", async () => {
  const paneId = "waiting-pi-tabs";
  const key = waitingKey("local", paneId);
  answer = { source: "pi-transcript", activity: "idle", turns: [{ role: "user", ts: new Date(Date.now() - 1_000).toISOString(), parts: [{ kind: "text", text: "compare    Nov 2025    Nov 2024" }] }] };
  rememberWaitingSend(key, "compare\tNov 2025\tNov 2024", Date.now() - 5_000);
  try {
    let applied!: () => void;
    const read = new Promise<void>((resolve) => { applied = resolve; });
    await page.render(createElement(SettingsProvider, null, createElement(ChatView, {
        paneId, refreshKey: 0, connected: true, ended: false, agent: "pi", agentStatus: "idle", onMetadata: () => { applied(); },
    })));
    await act(async () => { await within(read, 5_000, "the conversation read"); });
    expect(currentWaitingSends(key)).toEqual([]);
    expect(page.container.querySelectorAll(".chat-sent-waiting-list")).toHaveLength(0);
  } finally { act(() => { forgetWaitingSends(key); }); }
});

const backgroundLine = "Waiting for background tasks…";
const activityLine = () => page.container.querySelector(".chat-virtual-footer .chat-activity")?.textContent ?? null;

async function mountBackgroundChat(paneId: string, agent: "claude" | "agy" | "pi" | "opencode", initial: Partial<ComponentProps<typeof ChatView>>) {
  const { promise, resolve } = Promise.withResolvers<void>();
  const render = (props: Partial<ComponentProps<typeof ChatView>>) =>
    page.render(createElement(SettingsProvider, null, createElement(ChatView, {
      paneId, refreshKey: 0, connected: true, ended: false, agent, agentStatus: "done", onMetadata: () => resolve(), ...props,
    })));
  await render(initial);
  await act(async () => { await within(promise, 5_000, "the conversation read"); });
  return render;
}

test("Chat keeps the last-seen warning visible when OpenCode is working or asking for input", async () => {
  answer = { source: "opencode-transcript", turns: [{ role: "user", ts: null, parts: [{ kind: "text", text: "Hi" }] }] };
  const render = await mountBackgroundChat("opencode-twin", "opencode", { agentSessionLastSeen: true });
  for (const agentStatus of ["idle", "working", "blocked"] as const) {
    await render({ agentSessionLastSeen: true, agentStatus });
    expect(page.container.querySelector(".chat-last-seen")?.textContent ?? "").toContain("OpenCode may show another one now.");
  }
  await render({ agentSessionLastSeen: false });
  expect(page.container.querySelector(".chat-last-seen")).toBeNull();
});

test("the last OpenCode session stays labelled until the newly selected conversation arrives", async () => {
  answer = { source: "opencode-transcript", history_id: "old", turns: [{ role: "user", ts: null, parts: [{ kind: "text", text: "Earlier" }] }] };
  const render = await mountBackgroundChat("opencode-switch", "opencode", { agentSessionLastSeen: true, agentSession: "old" });
  const next = Promise.withResolvers<ConversationResponse>();
  const read = Promise.withResolvers<void>();
  answer = next.promise;
  await render({ agentSession: "new", onMetadata: () => read.resolve() });
  expect(page.container.querySelector(".chat-last-seen")).not.toBeNull();
  await act(async () => {
    next.resolve({ source: "opencode-transcript", history_id: "new", turns: [{ role: "user", ts: null, parts: [{ kind: "text", text: "Later" }] }] });
    await within(read.promise, 5_000, "the new session");
  });
  expect(page.container.querySelector(".chat-last-seen")).toBeNull();
});

test("a resting pane waiting on background tasks shows no blocking activity line above the composer", async () => {
  answer = { source: "claude-transcript", turns: [{ role: "assistant", ts: "2026-11-09T11:36:00.000Z", parts: [{ kind: "text", text: "The build is running.", phase: "final_answer" }] }] };
  const render = await mountBackgroundChat("claude-background-wait", "claude", {});
  expect(activityLine()).toBeNull();
  await render({ backgroundWait: true });
  expect(activityLine()).toBeNull();
  await render({ backgroundWait: false });
  expect(activityLine()).toBeNull();
});

test("with no composer under the chat (an observed pane), the transcript's last line says the turn waits on background tasks, and clears with the wait", async () => {
  answer = { source: "claude-transcript", turns: [{ role: "assistant", ts: "2026-11-09T11:36:00.000Z", parts: [{ kind: "text", text: "The build is running.", phase: "final_answer" }] }] };
  const render = await mountBackgroundChat("claude-observed-wait", "claude", { backgroundWaitLine: true });
  expect(activityLine()).toBeNull();
  await render({ backgroundWait: true, backgroundWaitLine: true });
  expect(activityLine()).toBe(backgroundLine);
  expect(page.one(".chat-virtual-footer .chat-activity").getAttribute("role")).toBe("status");
  await render({ backgroundWait: false, backgroundWaitLine: true });
  expect(activityLine()).toBeNull();
});

test("a turn stays at work until the read that holds its answer, so the chat does not shrink under the sent message first", async () => {
  // herdr's status rests before the answer's read, for any harness: the Working line under the message goes with the answer
  answer = { source: "pi-transcript", turns: [{ role: "user", ts: "2026-11-09T11:36:00.000Z", parts: [{ kind: "text", text: "Check this" }] }] };
  const render = await mountBackgroundChat("answer-wait", "pi", { agentStatus: "working" });
  expect(activityLine()).toBe("Working…");
  await render({ agentStatus: "done" });
  expect(activityLine()).toBe("Working…");
});

test("a settled Antigravity turn waiting in the background no longer looks like foreground work", async () => {
  // A background command with no final answer can leave only the user turn and `working` in the read.
  answer = { source: "agy-transcript", activity: "working", turns: [{ role: "user", ts: "2026-11-09T11:36:00.000Z", parts: [{ kind: "text", text: "Run the build" }] }] };
  const render = await mountBackgroundChat("agy-background-wait", "agy", { backgroundWait: true });
  expect(activityLine()).toBeNull();

  await render({ backgroundWait: true, agentStatus: "working" });
  expect(activityLine()).toBe("Working…");
  await render({ backgroundWait: true, agentStatus: "blocked" });
  expect(activityLine()).toBeNull();
  await render({ backgroundWait: false });
  expect(activityLine()).toBe("Working…");
});

test("a disconnected empty Chat keeps its empty message even if the last pane snapshot was waiting", async () => {
  answer = { source: "agy-transcript", activity: "idle", turns: [] };
  const render = await mountBackgroundChat("empty-background-wait", "agy", { backgroundWait: true });
  await render({ backgroundWait: true, connected: false });
  expect(activityLine()).toBeNull();
  expect(page.one(".chat-empty").textContent).toBe("No conversation yet — say something below");
});

test.each([true, false])("native thinking shows elapsed in its status only without a work block (work block: %s)", async (withWork) => {
  answer = { source: "claude-transcript", activity: "thinking", turns: [{ role: "assistant", ts: new Date(Date.now() - 5_000).toISOString(), parts: [
    ...(withWork ? [{ kind: "tool" as const, name: "Bash", summary: "cat result.txt", input: "", output: "" }] : []),
    { kind: "text", text: "A partial answer" },
  ] }] };
  await mountBackgroundChat(`live-elapsed-${withWork}`, "claude", { agentStatus: "working" });
  const footer = page.one(".chat-virtual-footer .chat-activity-line");
  expect(footer.querySelector(".chat-activity-text")?.textContent).toBe("Thinking…");
  if (withWork) expect(footer.textContent).toBe("Thinking…");
  else expect(footer.textContent).toMatch(/Thinking…· [1-9]\d*s/);
});
