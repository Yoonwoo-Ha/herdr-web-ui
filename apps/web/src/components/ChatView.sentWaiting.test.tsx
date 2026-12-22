import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { act, createElement, useSyncExternalStore, type ComponentProps } from "react";
import { actUntil, openPage, type Page } from "../lib/page.fixture.ts";

import { askAnswerText, type Ask } from "../../../../packages/protocol/ask.ts";
import type { ConversationResponse } from "../../../../packages/protocol/protocol.ts";
import { paneStorageId } from "../../../../packages/protocol/machines.ts";
import type { MachineMessage, MachineSessionRegistry } from "../lib/machineSession.ts";
import { MachineSessionsProvider } from "../lib/machineSessionContext.tsx";
import { paneLifetimes } from "../lib/paneLifetime.ts";
import { pendingMessages } from "../lib/pendingMessages.ts";
import { currentWaitingSends, forgetWaitingSends, WAITING_STUCK_MS, rememberWaitingSend, waitingKey } from "../lib/sentWaiting.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { ChatView } from "./ChatView.tsx";

let page: Page;
let answer: ConversationResponse | Promise<ConversationResponse>;
/** What the page before `answer` holds, by the cursor that asks for it. */
let earlier: Record<string, ConversationResponse>;
let fetchSpy: ReturnType<typeof spyOn<typeof globalThis, "fetch">>;

beforeEach(() => {
  page = openPage(); earlier = {};
  // happy-dom cannot parse CSS.escape() output inside these JSON-key attribute selectors.
  const select = page.window.HTMLElement.prototype.querySelector;
  Object.defineProperty(page.window.HTMLElement.prototype, "querySelector", { configurable: true, value(this: HTMLElement, selector: string) {
    const escaped = /^\[data-chat-row="(.*)"\]$/.exec(selector)?.[1];
    if (escaped === undefined) return select.call(this, selector);
    const key = escaped.replace(/\\(.)/g, "$1");
    return [...this.querySelectorAll("[data-chat-row]")].find((node) => node.getAttribute("data-chat-row") === key) ?? null;
  } });
  const values = {
    HTMLDivElement: page.window.HTMLDivElement,
    requestAnimationFrame: () => 1, cancelAnimationFrame() {},
    CSS: page.window.CSS,
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    MutationObserver: page.window.MutationObserver,
  };
  page.setGlobals(values);
  fetchSpy = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: RequestInfo | URL) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, "http://localhost/");
    if (!url.pathname.endsWith("pane/conversation")) return Response.json({ commands: [], prompt: null });
    return Response.json(earlier[url.searchParams.get("before") ?? ""] ?? await answer);
  }, { preconnect: globalThis.fetch.preconnect }));
});

async function within(signal: Promise<void>, ms: number, what: string): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`${what} did not come within ${ms} ms`)), ms); });
  try { await Promise.race([signal, late]); } finally { clearTimeout(timer); }
}

afterEach(async () => {
  await page.close();
  fetchSpy.mockRestore();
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

/** ChatView with its pane's rows, as PaneTerminal gives them to it. */
const WithRows = ({ paneId, onMetadata }: { paneId: string; onMetadata: () => void }) => createElement(ChatView, {
  paneId, refreshKey: 0, connected: true, ended: false, agent: "claude", agentStatus: "idle", onMetadata,
  pendingRows: useSyncExternalStore(pendingMessages.subscribe, () => pendingMessages.read(paneStorageId("local", paneId))),
});
/** That chat, once its conversation is read. */
async function chatWithRows(paneId: string): Promise<void> {
  const applied = Promise.withResolvers<void>();
  await page.render(createElement(SettingsProvider, null, createElement(WithRows, { paneId, onMetadata: () => { applied.resolve(); } })));
  await act(async () => { await within(applied.promise, 5_000, "the conversation read"); });
}
const LONG = ["please deploy the fix to the staging machine", "then tell me which of the checks were slow"] as const;

test("messages whose connection ends after the chat showed them leave no \"Not confirmed\" row", async () => {
  const paneId = "rows-after-turns", owner = paneStorageId("local", paneId), went = Date.now() - 5_000;
  answer = { source: "claude-transcript", activity: "idle", turns: LONG.map((text, at) => ({ role: "user", ts: new Date(went + 400 + at).toISOString(), parts: [{ kind: "text", text }] })) };
  const stamp = new Date(went).toISOString();
  pendingMessages.publish(owner, LONG.map((text, at) => ({ id: `went-${at}`, request_id: at, text, state: "sending", created_at: stamp, sending_at: stamp })), [], "first");
  try {
    await chatWithRows(paneId);
    expect(pendingMessages.read(owner)).toMatchObject([{ state: "sending" }, { state: "sending" }]);
    act(() => { pendingMessages.suspend(owner, "first"); });
    expect(pendingMessages.read(owner)).toEqual([]);
  } finally { act(() => { for (const { id } of pendingMessages.read(owner)) pendingMessages.removeCopy(owner, id); }); }
});

/** One message not confirmed in `rowPane`, and a chat of `paneId` that has it on the page before its newest turns. */
async function chatWithEarlier(paneId: string, rowPane = paneId): Promise<() => string[]> {
  const went = Date.now() - 60_000, stamp = new Date(went).toISOString(), owner = paneStorageId("local", rowPane);
  const turns = (text: string, at: number): ConversationResponse["turns"] => [{ role: "user", ts: new Date(went + at).toISOString(), parts: [{ kind: "text", text }] }];
  answer = { source: "claude-transcript", history_id: "one", activity: "idle", cursor: "c1", turns: turns("and what came of it?", 30_000) };
  earlier = { c1: { source: "claude-transcript", history_id: "one", activity: "idle", cursor: null, turns: turns(LONG[0], 400) } };
  pendingMessages.publish(owner, [{ id: "went", request_id: 1, text: LONG[0], state: "sending", created_at: stamp, sending_at: stamp }], [], "first");
  pendingMessages.suspend(owner, "first");
  await chatWithRows(paneId);
  return () => pendingMessages.read(owner).map(({ id, state }) => `${id}:${state}`);
}
const pressEarlier = async (): Promise<void> => {
  await act(async () => { page.one<HTMLButtonElement>(".chat-older").click(); });
  await actUntil(() => page.container.querySelector(".chat-older") === null);
};

test("a \"Not confirmed\" row goes once \"Earlier messages\" shows its message", async () => {
  const paneId = "row-earlier", left = await chatWithEarlier(paneId);
  try {
    expect(left()).toEqual(["went:uncertain"]);
    await pressEarlier();
    expect(left()).toEqual([]);
  } finally { act(() => { pendingMessages.removeCopy(paneStorageId("local", paneId), "went"); }); }
});

test("a chat given another pane keeps that pane's row, though the pane before showed the same words", async () => {
  const left = await chatWithEarlier("row-pane-before", "row-pane-after");
  try {
    await pressEarlier();
    answer = { source: "claude-transcript", history_id: "two", activity: "idle", turns: [] };
    await chatWithRows("row-pane-after");
    expect(left()).toEqual(["went:uncertain"]);
  } finally { act(() => { pendingMessages.removeCopy(paneStorageId("local", "row-pane-after"), "went"); }); }
});

test("the line of an answer to a Collie goes once \"Earlier messages\" shows its message", async () => {
  const paneId = "ask-earlier", handlers = new Set<(message: MachineMessage) => void>();
  const ask: Ask = { id: "6f0c7a52-8d0e-4f7e-9b5a-111111111111", rev: 1, from: paneId, agent: "claude", state: "open", question: "Merge the worker list?", choices: [{ label: "Merge it" }, { label: "Not yet" }], createdAt: 1, updatedAt: 1 };
  const session = { asks: [ask], delegations: [], on(handler: (message: MachineMessage) => void) { handlers.add(handler); return () => { handlers.delete(handler); }; } };
  const turns = (text: string): ConversationResponse["turns"] => [{ role: "user", ts: new Date().toISOString(), parts: [{ kind: "text", text }] }];
  answer = { source: "claude-transcript", history_id: "one", activity: "idle", cursor: "c1", turns: turns("and what came of it?") };
  earlier = { c1: { source: "claude-transcript", history_id: "one", activity: "idle", cursor: null, turns: turns(askAnswerText(ask, "Merge it")) } };
  page.window.localStorage.setItem("ovis:collie", "true");
  const applied = Promise.withResolvers<void>();
  await page.render(createElement(SettingsProvider, null, createElement(MachineSessionsProvider, {
    machineIds: ["local"], sessions: { peek: () => session, get: () => session, retainMachines() {}, closeAll() {} } as unknown as MachineSessionRegistry,
    children: createElement(WithRows, { paneId, onMetadata: () => { applied.resolve(); } }),
  })));
  await act(async () => { await within(applied.promise, 5_000, "the conversation read"); });
  expect(page.container.querySelectorAll(".chat-ask")).toHaveLength(1);
  const waiting = () => page.container.querySelectorAll(".chat-virtual-footer .chat-ask-answer").length;
  await act(async () => { session.asks = [{ ...ask, state: "delivered", rev: 3, choice: 0 }]; for (const handler of handlers) handler({ type: "asks", asks: session.asks }); });
  expect(waiting()).toBe(1);
  await pressEarlier();
  expect(waiting()).toBe(0);
});

test("a chat of a pane without rows reads their storage once and tells nobody", async () => {
  const paneId = "no-rows", stored = spyOn(paneLifetimes.paneStorage, "getItem"), told = { times: 0 };
  const off = pendingMessages.subscribe(() => { told.times++; });
  answer = { source: "claude-transcript", activity: "idle", turns: [{ role: "user", ts: new Date().toISOString(), parts: [{ kind: "text", text: LONG[0] }] }] };
  try {
    await chatWithRows(paneId);
    // each of these settles the chat again
    for (let send = 0; send < 3; send++) act(() => { rememberWaitingSend(waitingKey("local", paneId), `${LONG[1]} ${send}`); });
    expect(stored.mock.calls.filter(([key]) => key === `ovis:pending:${paneStorageId("local", paneId)}`)).toHaveLength(1);
    expect(told.times).toBe(0);
  } finally { off(); stored.mockRestore(); act(() => { forgetWaitingSends(waitingKey("local", paneId)); }); }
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
