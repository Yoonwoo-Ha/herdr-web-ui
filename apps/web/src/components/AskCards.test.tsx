import { afterEach, expect, it, spyOn } from "bun:test";
import { act, createElement } from "react";
import { askAnswerText, watchedAsk, type Ask } from "../../../../packages/protocol/ask.ts";
import { observePaneSessions } from "../lib/liveSessions.ts";
import { MachineContext } from "../lib/machineContext.tsx";
import type { MachineMessage, MachineSessionRegistry } from "../lib/machineSession.ts";
import { MachineSessionsProvider } from "../lib/machineSessionContext.tsx";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { AskCards, AsksOnContext } from "./AskCards.tsx";
import { Turn } from "./ChatTurn.tsx";

function fakeSessions() {
  const handlers = new Set<(message: MachineMessage, sent: boolean) => void>();
  let asks: readonly Ask[] = [];
  const session = {
    get asks() { return asks; },
    on(handler: (message: MachineMessage, sent: boolean) => void) { handlers.add(handler); return () => { handlers.delete(handler); }; },
  };
  const registry = { peek: () => session, get: () => session, retainMachines() {}, closeAll() {} } as unknown as MachineSessionRegistry;
  const tell = (...next: readonly Ask[]) => act(async () => {
    asks = next;
    for (const handler of handlers) handler({ type: "asks", asks: next }, false);
  });
  /** a connection's first frame, from a PC that keeps no question */
  const anew = () => act(async () => {
    asks = [];
    for (const handler of handlers) handler({ type: "features", features: [], connection: "c2" }, false);
  });
  return { registry, tell, anew };
}

const id = "6f0c7a52-8d0e-4f7e-9b5a-111111111111";
const ask = (over: Partial<Ask> = {}): Ask => ({ id, rev: 1, from: "w1:p1", agent: "claude", state: "open", question: "Merge the worker list?",
  why: "It hides the chat today.", choices: [{ label: "Merge it" }, { label: "Not yet" }], createdAt: 1, updatedAt: 1, ...over });

let page: Page | undefined;
afterEach(async () => { await page?.close(); page = undefined; });

const shown = (registry: MachineSessionRegistry, { machine = "local", interactive = true, answered = "", on = true } = {}) =>
  createElement(SettingsProvider, { children: createElement(MachineContext.Provider, { value: machine },
    createElement(MachineSessionsProvider, { machineIds: [machine], sessions: registry, children:
      createElement(AsksOnContext.Provider, { value: on }, createElement(AskCards, { paneId: "w1:p1", interactive, answered })) })) });
const buttons = () => [...page!.container.querySelectorAll("button")];
const press = (label: string) => act(async () => { buttons().find((button) => button.textContent === label)!.click(); });

it("draws the card of its own pane, answers with the rev it showed, and closes to a line until the turn is there", async () => {
  const { registry, tell } = fakeSessions();
  const posted: { url: string; body: unknown }[] = [];
  const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (input: RequestInfo | URL, init?: RequestInit) => {
    posted.push({ url: String(input instanceof Request ? input.url : input), body: JSON.parse(typeof init?.body === "string" ? init.body : "null") });
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch);
  try {
    page = openPage();
    await page.render(shown(registry));
    expect(page.container.querySelector(".chat-ask")).toBeNull();
    await tell(ask(), ask({ id: "other", from: "w1:p2", question: "Another pane's" }));
    expect(page.container.querySelectorAll(".chat-ask")).toHaveLength(1);
    expect(page.one(".chat-ask").textContent).toContain("It hides the chat today.");
    expect(buttons().map((button) => button.textContent)).toEqual(["1Merge itRecommended", "2Not yet"]);
    await press("1Merge itRecommended");
    expect(posted).toEqual([{ url: expect.stringMatching(/\/api\/asks\/answer$/), body: { id, rev: 1, choice: 0 } }]);
    for (const state of ["sending", "delivered"] as const) {
      await tell(ask({ state, rev: 2, choice: 0 }));
      expect(page.container.querySelector(".chat-ask")).toBeNull();
      expect(page.one(".chat-ask-answer").textContent).toBe("Merge it · Merge the worker list?");
    }
    await page.render(shown(registry, { answered: id }));
    expect(page.container.querySelector(".chat-ask-answer")).toBeNull();
  } finally { fetchSpy.mockRestore(); }
});

it("says what became of an answer that did not arrive, and sends it only on a press", async () => {
  const { registry, tell } = fakeSessions();
  page = openPage();
  await page.render(shown(registry));
  await tell(ask({ state: "undelivered", reason: "conversation_changed", rev: 2, choice: 1 }));
  expect(buttons().map((button) => button.textContent)).toEqual(["Send to this conversation", "Not needed"]);
  await tell(ask({ state: "undelivered", reason: "agent_waiting", rev: 3, choice: 1 }));
  expect(buttons().map((button) => button.textContent)).toEqual(["Send again", "Not needed"]);
  await tell(ask({ state: "unknown", rev: 4, choice: 1 }));
  expect(page.container.textContent).toContain("It may not have arrived");
  expect(buttons()).toEqual([]);
  await tell(ask({ state: "withdrawn", rev: 5 }));
  expect(page.container.textContent).toBe("");
});

it("names the conversation on show when it sends an answer to it", async () => {
  const { registry, tell } = fakeSessions();
  const posted: unknown[] = [];
  const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (_input: RequestInfo | URL, init?: RequestInit) => {
    posted.push(JSON.parse(typeof init?.body === "string" ? init.body : "null"));
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch);
  const show = (value: string | null) => { observePaneSessions([{ id: "local", snapshot: { herdr_lifetime: "r1", panes: value === null ? [] : [{ pane_id: "w1:p1", terminal_id: "term-1", agent: "claude", cwd: "/", foreground_cwd: "/",
    agent_session: { agent: "claude", kind: "id", source: "ovis:claude", value, selection: "s1" } }] } }]); };
  try {
    page = openPage();
    await page.render(shown(registry));
    await tell(ask({ state: "undelivered", reason: "conversation_changed", rev: 2, choice: 1 }));
    show("talk-2");
    await press("Send to this conversation");
    // an agent the page has no target for: the card's own conversation is meant
    show(null);
    await press("Send to this conversation");
    expect(posted).toEqual([{ id, rev: 2, target: expect.stringContaining("talk-2") }, { id, rev: 2 }]);
  } finally { show(null); fetchSpy.mockRestore(); }
});

it("shows a watching device, and a PC reached through this one, the question and its state alone", async () => {
  for (const options of [{ interactive: false }, { machine: "mac" }]) {
    const { registry, tell } = fakeSessions();
    page = openPage();
    await page.render(shown(registry, options));
    await tell(watchedAsk(ask()));
    expect(page.one(".chat-ask").textContent).toBe("Merge the worker list?");
    await tell(watchedAsk(ask({ state: "delivered", rev: 3, choice: 0, answeredBy: "Phone" })));
    expect(page.one(".chat-ask-answer").textContent).toBe("Answered · Merge the worker list?");
    await tell(watchedAsk(ask({ state: "undelivered", reason: "conversation_changed", rev: 3, choice: 0 })));
    expect(page.container.textContent).toBe("Answered · Merge the worker list?Not delivered yet");
    // a check would say that it went
    expect(page.container.querySelector(".chat-ask-answer svg")).toBeNull();
    expect(buttons()).toEqual([]);
    await page.close();
    page = undefined;
  }
});

it("draws nothing on a device with the switch off, whatever the PC tells", async () => {
  const { registry, tell } = fakeSessions();
  page = openPage();
  await page.render(shown(registry, { on: false }));
  for (const state of ["open", "sending", "undelivered", "unknown"] as const) {
    await tell(ask({ state, ...(state !== "open" && { choice: 0 }) }));
    expect(page.container.innerHTML).toBe("");
  }
  await page.render(shown(registry));
  expect(page.container.textContent).toContain("Merge the worker list?");
});

it("drops its cards when the PC comes back without them", async () => {
  const { registry, tell, anew } = fakeSessions();
  page = openPage();
  await page.render(shown(registry));
  await tell(ask());
  expect(page.container.querySelectorAll(".chat-ask")).toHaveLength(1);
  await anew();
  expect(page.container.textContent).toBe("");
});

it("draws an answer's turn as one line only on a device with the switch on", async () => {
  page = openPage();
  const text = askAnswerText(ask(), "Merge it");
  const turn = { role: "user" as const, ts: null, parts: [{ kind: "text" as const, text }] };
  const drawn = (on: boolean) => createElement(SettingsProvider, { children: createElement(AsksOnContext.Provider, { value: on },
    createElement(Turn, { paneId: "w1:p1", turn, live: false, waiting: false, showThinking: false } as never)) });
  await page.render(drawn(true));
  expect(page.one(".chat-ask-answer").textContent).toBe("Merge it · Merge the worker list?");
  await page.render(drawn(false));
  expect(page.container.querySelector(".chat-ask-answer")).toBeNull();
  expect(page.container.textContent).toContain("the person chose this answer");
});

it("does not bring an answer's line back when its turn is on an older page by now", async () => {
  const { registry, tell } = fakeSessions();
  page = openPage();
  await page.render(shown(registry));
  await tell(ask());
  for (const state of ["delivered", "unknown"] as const) {
    await page.render(shown(registry));
    await tell(ask({ state, rev: 2, choice: 0 }));
    await page.render(shown(registry, { answered: id }));
    await page.render(shown(registry));
    expect(page.container.textContent).toBe("");
  }
});

it("closes on the PC's answer to the press, also while no connection brings the news", async () => {
  const { registry, tell } = fakeSessions();
  const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async () => Response.json(ask({ state: "sending", rev: 2, choice: 1 }))) as unknown as typeof fetch);
  try {
    page = openPage();
    await page.render(shown(registry));
    await tell(ask());
    await press("2Not yet");
    expect(buttons()).toEqual([]);
    expect(page.one(".chat-ask-answer").textContent).toBe("Not yet · Merge the worker list?");
    // what the PC tells later is newer
    await tell(ask({ state: "undelivered", reason: "agent_waiting", rev: 3, choice: 1 }));
    expect(buttons().map((button) => button.textContent)).toEqual(["Send again", "Not needed"]);
  } finally { fetchSpy.mockRestore(); }
});
