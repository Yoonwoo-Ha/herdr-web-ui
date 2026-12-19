import { afterEach, expect, it, spyOn } from "bun:test";
import { act, createElement, type ReactNode } from "react";
import type { Delegation } from "../../../../packages/protocol/delegation.ts";
import { MachineContext } from "../lib/machineContext.tsx";
import type { MachineMessage, MachineSessionRegistry } from "../lib/machineSession.ts";
import { MachineSessionsProvider } from "../lib/machineSessionContext.tsx";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { PaneOpenContext } from "../lib/paneSubmitContext.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { DelegationCards } from "./DelegationCards.tsx";

/** One PC's session as the cards read it: the tasks it was last told, and its messages. */
function fakeSessions() {
  const handlers = new Set<(message: MachineMessage, sent: boolean) => void>();
  let tasks: readonly Delegation[] = [];
  const session = {
    get delegations() { return tasks; },
    on(handler: (message: MachineMessage, sent: boolean) => void) { handlers.add(handler); return () => { handlers.delete(handler); }; },
  };
  const registry = { peek: () => session, get: () => session, retainMachines() {}, closeAll() {} } as unknown as MachineSessionRegistry;
  const tell = (next: readonly Delegation[]) => act(async () => {
    tasks = next;
    for (const handler of handlers) handler({ type: "delegations", delegations: next }, false);
  });
  return { registry, tell, listening: () => handlers.size };
}

const task = (over: Partial<Delegation> = {}): Delegation => ({
  id: "00000000-0000-4000-8000-000000000001", from: "w1:p1", from_agent: "claude", to: "w1:p2", to_agent: "codex",
  summary: "Add a test for parse()", state: "working", created_at: 1, updated_at: 2, ...over,
});

let page: Page | undefined;
afterEach(async () => {
  await page?.close();
  page = undefined;
});

function shown(registry: MachineSessionRegistry, opened: string[], paneId: string, { machine = "local", interactive = true } = {}): ReactNode {
  return createElement(SettingsProvider, { children: createElement(MachineContext.Provider, { value: machine },
    createElement(MachineSessionsProvider, { machineIds: [machine], sessions: registry, children:
      createElement(PaneOpenContext.Provider, { value: (machineId: string, pane: string) => { opened.push(`${machineId}/${pane}`); } },
        createElement("div", { "data-pane": paneId }, createElement(DelegationCards, { paneId, interactive }))) })) });
}

const buttons = (root: Element) => [...root.querySelectorAll("button")].map((button) => button.textContent);

it("shows nothing while the PC tells no task, and a card on both panes of one it tells", async () => {
  const { registry, tell, listening } = fakeSessions();
  const opened: string[] = [];
  page = openPage();
  await page.render(createElement("div", null, shown(registry, opened, "w1:p1"), shown(registry, opened, "w1:p2"), shown(registry, opened, "w1:p3")));
  expect(page.container.querySelectorAll(".chat-delegation")).toHaveLength(0);
  expect(listening()).toBe(3);
  await tell([task()]);
  const from = page.one('[data-pane="w1:p1"] .chat-delegation');
  const to = page.one('[data-pane="w1:p2"] .chat-delegation');
  expect(from.textContent).toContain("Delegated to Codex");
  expect(to.textContent).toContain("Task from Claude");
  expect(from.textContent).toContain("Add a test for parse()");
  expect(page.container.querySelectorAll('[data-pane="w1:p3"] .chat-delegation')).toHaveLength(0);
  await act(async () => { [...from.querySelectorAll("button")].find((button) => button.textContent?.startsWith("Open pane"))!.click(); });
  expect(opened).toEqual(["local/w1:p2"]);
});

it("cancels the task it shows from Chat, and offers no Cancel once it ended or was taken back", async () => {
  const { registry, tell } = fakeSessions();
  const posted: { url: string; body: unknown }[] = [];
  const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (input: RequestInfo | URL, init?: RequestInit) => {
    posted.push({ url: String(input instanceof Request ? input.url : input), body: JSON.parse(typeof init?.body === "string" ? init.body : "null") });
    return new Response(JSON.stringify({ delegation: task({ state: "cancelled" }) }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch);
  try {
    page = openPage();
    await page.render(shown(registry, [], "w1:p2"));
    await tell([task({ waiting: true })]);
    expect(page.one(".chat-delegation").textContent).toContain("Waiting for approval");
    await act(async () => { [...page!.one(".chat-delegation").querySelectorAll("button")].find((button) => button.textContent === "Cancel")!.click(); });
    expect(posted).toHaveLength(1);
    expect(posted[0]!.url).toEndWith("/api/delegations/cancel");
    expect(posted[0]!.body).toEqual({ id: task().id });
    await tell([task({ state: "done" })]);
    expect([...page.one(".chat-delegation").querySelectorAll("button")].map((button) => button.textContent)).not.toContain("Cancel");
    await tell([task({ state: "done", taken_back: true })]);
    expect(page.container.querySelectorAll(".chat-delegation")).toHaveLength(0);
  } finally {
    fetchSpy.mockRestore();
  }
});

it("offers no Cancel in a pane the page only watches, nor for a PC reached through this one, where a cancel is refused", async () => {
  const { registry, tell } = fakeSessions();
  page = openPage();
  await page.render(createElement("div", null,
    createElement("section", { "data-case": "watching" }, shown(registry, [], "w1:p2", { interactive: false })),
    createElement("section", { "data-case": "other-pc" }, shown(registry, [], "w1:p2", { machine: "worker" })),
    createElement("section", { "data-case": "own" }, shown(registry, [], "w1:p2"))));
  await tell([task()]);
  expect(buttons(page.one('[data-case="watching"] .chat-delegation'))).not.toContain("Cancel");
  expect(buttons(page.one('[data-case="other-pc"] .chat-delegation'))).not.toContain("Cancel");
  expect(buttons(page.one('[data-case="own"] .chat-delegation'))).toContain("Cancel");
});

it("loads a worker report on demand for the local driver, with untrusted paths displayed as text", async () => {
  const { registry, tell } = fakeSessions();
  const requests: string[] = [];
  const row = task({ task_id: "worker-id" });
  const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (input: RequestInfo | URL) => {
    requests.push(String(input instanceof Request ? input.url : input));
    return Response.json({ id: row.task_id, delegationId: row.id, report: {
      outcome: "completed", summary: "<strong>worker output</strong>", artifacts: ["report.txt"],
    } });
  }) as typeof fetch);
  try {
    page = openPage();
    await page.render(createElement("div", null, shown(registry, [], "w1:p1"),
      shown(registry, [], "w1:p2", { interactive: false }), shown(registry, [], "w1:p2", { machine: "other" })));
    await tell([row]);
    const all = [...page.container.querySelectorAll("button")].filter(button => button.textContent === "View worker report");
    expect(all).toHaveLength(1);
    expect(requests).toEqual([]);
    await act(async () => { all[0]!.click(); });
    expect(requests[0]).toEndWith("/api/native-tasks?id=worker-id");
    const card = page.one('[data-pane="w1:p1"] .chat-delegation');
    expect(card.textContent).toContain("Reported complete");
    expect(card.textContent).toContain("<strong>worker output</strong>");
    expect(card.textContent).toContain("report.txt");
    expect(card.querySelectorAll("a")).toHaveLength(0);
    await act(async () => { all[0]!.click(); });
    expect(card.textContent).not.toContain("report.txt");
  } finally { fetchSpy.mockRestore(); }
});
