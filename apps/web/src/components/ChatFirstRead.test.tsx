import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { act, createElement, Fragment, type ComponentProps } from "react";
import { openPage, type Page } from "../lib/page.fixture.ts";

import type { ConversationResponse } from "../../../../packages/protocol/protocol.ts";
import type { ConversationDeltaFrame } from "../lib/conversationStream.ts";
import { SettingsProvider } from "../lib/settings.ts";
import type { ChatTimelineProps, ChatTimelineRow } from "./ChatTimeline.tsx";
import * as timelineLoader from "./chatTimelineLoader.ts";
import { ChatView } from "./ChatView.tsx";

let page: Page;
/** Every conversation read so far; `answer` is what each one gets, and none is answered before it is set. A read given up rejects, as fetch does. */
let reads: ((response: Response | Promise<Response>) => void)[];
let answer: (() => Response | Promise<Response>) | null;
let dropped: number;
let frames: FrameRequestCallback[];
let fetchSpy: ReturnType<typeof spyOn<typeof globalThis, "fetch">>;

beforeEach(() => {
  page = openPage();
  reads = [];
  answer = null;
  dropped = 0;
  frames = [];
  const requestFrame = (run: FrameRequestCallback) => frames.push(run);
  Object.defineProperty(page.window, "requestAnimationFrame", { configurable: true, value: requestFrame });
  page.setGlobals({
    HTMLDivElement: page.window.HTMLDivElement,
    requestAnimationFrame: requestFrame, cancelAnimationFrame() {},
    // happy-dom cannot parse an escaped JSON key in the selector a row is found by; no test here looks for a row
    CSS: { escape: () => "row" },
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    MutationObserver: page.window.MutationObserver,
  });
  fetchSpy = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: RequestInfo | URL, init?: RequestInit) =>
    (typeof input === "string" ? input : input instanceof URL ? input.href : input.url).includes("pane/conversation?")
      ? await new Promise<Response>((resolve, reject) => {
        reads.push(resolve);
        init?.signal?.addEventListener("abort", () => { dropped += 1; reject(init.signal!.reason); });
        if (answer) resolve(answer());
      })
      : Response.json({ commands: [], prompt: null }), { preconnect: () => {} }));
});

afterEach(async () => {
  await page.close();
  fetchSpy.mockRestore();
});

const mount = (props: Partial<ComponentProps<typeof ChatView>> = {}) => page.render(createElement(SettingsProvider, null, createElement(ChatView, {
  paneId: "first", refreshKey: 0, connected: true, ended: false, agent: "claude", agentStatus: "idle", ...props,
})));
const until = async (seen: () => boolean, what: string) => {
  for (let tries = 0; tries < 200 && !seen(); tries += 1) await act(async () => {
    for (const run of frames.splice(0)) run(performance.now());
    await new Promise((resolve) => { setTimeout(resolve, 5); });
  });
  if (!seen()) throw new Error(`${what} did not come`);
};
const answerWith = (next: () => Response | Promise<Response>) => act(async () => { answer = next; for (const read of reads) read(next()); });
const find = (selector: string) => page.container.querySelector<HTMLElement>(selector);
const words = () => [...page.container.querySelectorAll('[role="status"]')].map((node) => node.textContent).filter(Boolean);
const refused = () => Response.json({ error: { code: "internal", message: "transcript store is locked" } }, { status: 500 });
const conversation: ConversationResponse = { source: "claude-transcript", history_id: "h", turns: [{ role: "assistant", ts: null, parts: [{ kind: "text", text: "All green." }] }] };

/** Draws every row between the header and the footer: happy-dom has no layout for the real timeline to measure. */
function drawRows<Row extends ChatTimelineRow>(props: ChatTimelineProps<Row>) {
  return <>{props.header}{props.rows.map((row, index) => <Fragment key={row.key}>{props.renderRow(row, index)}</Fragment>)}{props.footer}</>;
}

test("a first read on its way draws the conversation's shape and tells a screen reader it is loading", async () => {
  await mount();
  await until(() => words().includes("Loading conversation…"), "the status line");
  expect(find(".chat-loading")?.getAttribute("aria-hidden")).toBe("true");
  expect(find(".chat-inline-state")).toBeNull();
  await until(() => reads.length > 0, "the read");
  await answerWith(() => Response.json(conversation));
  await until(() => find(".chat-loading") === null, "the end of the loading shape");
  expect(words()).not.toContain("Loading conversation…");
});

test("a first read that failed says so in the middle, with another try and the terminal", async () => {
  let terminals = 0;
  await mount({ onOpenTerminal: () => { terminals += 1; } });
  await until(() => reads.length > 0, "the read");
  await answerWith(refused);
  await until(() => find(".chat-first-failure") !== null, "the failure");
  const failure = find(".chat-first-failure")!;
  expect(failure.getAttribute("role")).toBe("alert");
  expect(page.container.querySelectorAll('[role="alert"]')).toHaveLength(1);
  expect(find(".chat-failure-line")?.textContent).toBe("Couldn't load the conversation");
  expect(failure.querySelector("details")?.open).toBe(false);
  expect(failure.querySelector("code")?.textContent).toContain("transcript store is locked");
  const [again, terminal] = [...failure.querySelectorAll("button")];
  expect([again?.textContent, terminal?.textContent]).toEqual(["Try again", "Open Terminal"]);
  await act(async () => { terminal!.click(); });
  expect(terminals).toBe(1);
  const asked = reads.length;
  await act(async () => { again!.click(); });
  await until(() => reads.length > asked, "another read");
});

test("a first read that cannot reach the PC offers the other try its advice asks for", async () => {
  await mount();
  await until(() => reads.length > 0, "the read");
  await answerWith(() => Promise.reject(new TypeError("Failed to fetch")));
  await until(() => find(".chat-first-failure") !== null, "the failure");
  expect(find(".chat-first-failure")?.textContent).toContain("Check your connection, then try again.");
  const asked = reads.length;
  await act(async () => { find(".chat-first-failure .chat-failure-retry")!.click(); });
  await until(() => reads.length > asked, "another read");
});

test("Try again shows the loading shape until its read settles, a second failure after it included", async () => {
  await mount();
  await until(() => reads.length > 0, "the read");
  await answerWith(refused);
  await until(() => find(".chat-first-failure") !== null, "the failure");
  answer = null;
  const asked = reads.length;
  await act(async () => { find(".chat-first-failure .chat-failure-retry")!.click(); });
  await until(() => reads.length > asked, "another read");
  expect(find(".chat-first-failure")).toBeNull();
  expect(find('[role="alert"]')).toBeNull();
  expect(find(".chat-loading")).not.toBeNull();
  await until(() => words().includes("Loading conversation…"), "the status line");
  await answerWith(refused);
  await until(() => find(".chat-first-failure") !== null, "the second failure");
  expect(find(".chat-loading")).toBeNull();
});

test("Try again while a read is on its way gives that one up: one read runs, and the loading shape stays until it settles", async () => {
  await mount();
  await until(() => reads.length > 0, "the read");
  await answerWith(refused);
  await until(() => find(".chat-first-failure") !== null, "the failure");
  answer = null;
  const settled = reads.length;
  await mount({ refreshKey: 1 });
  await until(() => reads.length === settled + 1, "a read of the chat's own");
  const before = dropped;
  await act(async () => { find(".chat-first-failure .chat-failure-retry")!.click(); });
  await until(() => reads.length === settled + 2, "the press's read");
  expect(dropped - before).toBe(1);
  expect(find(".chat-loading")).not.toBeNull();
  expect(find(".chat-first-failure")).toBeNull();
  await answerWith(() => Response.json(conversation));
  await until(() => find(".chat-loading") === null, "the conversation");
  expect(reads).toHaveLength(settled + 2);
  expect(find(".chat-first-failure")).toBeNull();
});

test("a reply that streams in before the first read answers takes the loading shape's place, and that read's failure is one line", async () => {
  using _timeline = spyOn(timelineLoader, "useChatTimeline").mockReturnValue(drawRows);
  let stream: ((frame: ConversationDeltaFrame) => void) | null = null;
  await mount({ agentStatus: "working", onConversationDelta: (listener) => { stream = listener; } });
  await until(() => reads.length > 0 && stream !== null && find(".chat-loading") !== null, "the loading shape");
  await act(async () => { stream!({ type: "conversation-delta", pane_id: "first", kind: "text", delta: "Live reply" }); });
  await until(() => find(".chat-loading") === null, "the end of the loading shape");
  await answerWith(refused);
  await until(() => find(".chat-inline-error") !== null, "the inline failure");
  expect(page.container.textContent).toContain("Live reply");
  expect(find(".chat-first-failure")).toBeNull();
});

test("a later read that fails keeps the turns and its one line under them", async () => {
  using _timeline = spyOn(timelineLoader, "useChatTimeline").mockReturnValue(drawRows);
  await mount();
  await until(() => reads.length > 0, "the read");
  await answerWith(() => Response.json(conversation));
  await until(() => page.container.textContent?.includes("All green.") === true, "the conversation");
  const before = reads.length;
  answer = refused;
  await mount({ refreshKey: 1 });
  await until(() => reads.length > before, "the second read");
  await until(() => find(".chat-inline-error") !== null, "the inline failure");
  expect(page.container.textContent).toContain("All green.");
  expect(find(".chat-first-failure")).toBeNull();
  expect(find(".chat-loading")).toBeNull();
});
