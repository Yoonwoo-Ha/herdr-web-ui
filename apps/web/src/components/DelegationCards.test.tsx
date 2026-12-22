import { afterEach, expect, it, spyOn } from "bun:test";
import { act, createElement, type ReactNode } from "react";
import type { Delegation } from "../../../../packages/protocol/delegation.ts";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import type { ConversationResponse, ConversationTurn, HerdrPane } from "../../../../packages/protocol/protocol.ts";
import { MachineContext } from "../lib/machineContext.tsx";
import type { MachineMessage, MachineSessionRegistry } from "../lib/machineSession.ts";
import { MachineSessionsProvider } from "../lib/machineSessionContext.tsx";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { PaneOpenContext } from "../lib/paneSubmitContext.ts";
import { RosterContext, RosterStore } from "../lib/rosterStore.ts";
import { SettingsProvider, SHOW_DELEGATED_TASKS_STORAGE_KEY, useSettings } from "../lib/settings.ts";
import { ChatView } from "./ChatView.tsx";
import { DelegationCards, lastEndedTurn } from "./DelegationCards.tsx";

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

function shown(registry: MachineSessionRegistry, opened: string[], paneId: string, { machine = "local", interactive = true, roster = new RosterStore(), endedTurn = null as number | null, chat = undefined as ReactNode } = {}): ReactNode {
  return createElement(SettingsProvider, { children: createElement(RosterContext.Provider, { value: roster }, createElement(MachineContext.Provider, { value: machine },
    createElement(MachineSessionsProvider, { machineIds: [machine], sessions: registry, children:
      createElement(PaneOpenContext.Provider, { value: (machineId: string, pane: string) => { opened.push(`${machineId}/${pane}`); } },
        createElement("div", { "data-pane": paneId }, chat ?? createElement(DelegationCards, { paneId, interactive, endedTurn }))) }))) });
}

/** The coordinator (w1:p1) and its workers, each in a workspace of its own but `docs`, a tab beside the coordinator. */
const WORKERS = { payments: "w2", relay: "w3", billing: "w4", docs: "w1" } as const;
type Worker = keyof typeof WORKERS;
const paneOf = (worker: Worker): string => `${WORKERS[worker]}:${worker}`;

const conversation = (value: string, agent = "claude") => ({ agent, agent_session: { agent, source: `herdr:${agent}`, kind: "id", value } }) as Partial<HerdrPane>;

function rosterOf(panes: Partial<Record<Worker, Partial<HerdrPane>>> = {}, lifetime = "herdr-1"): RosterStore {
  const store = new RosterStore();
  const machine = (now: typeof panes): Machine => ({ id: "local", name: "This PC", state: "connected", snapshot: { herdr_lifetime: lifetime,
    workspaces: [{ workspace_id: "w1", label: "ovis" }, { workspace_id: "w2", label: "payments-api" }, { workspace_id: "w3", label: "relay-fix" }, { workspace_id: "w4", label: "billing" }],
    tabs: [{ tab_id: "t1", workspace_id: "w1", label: "1", number: 1 }, { tab_id: "t-docs", workspace_id: "w1", label: "docs sweep", number: 2 },
      ...["w2", "w3", "w4"].map((workspace_id) => ({ tab_id: `t-${workspace_id}`, workspace_id, label: "1", number: 1 }))],
    agents: [],
    panes: [{ pane_id: "w1:p1", workspace_id: "w1", tab_id: "t1", agent: "claude", agent_status: "idle" },
      ...(Object.keys(WORKERS) as Worker[]).map((worker) => ({ pane_id: paneOf(worker), workspace_id: WORKERS[worker], tab_id: worker === "docs" ? "t-docs" : `t-${WORKERS[worker]}`,
        terminal_id: `term-${worker}`, ...conversation(`talk-${worker}`), agent_status: "idle", ...now[worker] }))],
  } }) as unknown as Machine;
  store.setMachines([machine(panes)]);
  return store;
}

/** Tells `tasks` as they stand, after the frame each was first told in: its send on the way, to the conversation its pane holds. */
async function tellSent(tell: (next: readonly Delegation[]) => Promise<void>, tasks: readonly Delegation[]): Promise<void> {
  await tell(tasks.map((task) => ({ ...task, state: "sent" as const })));
  await tell(tasks);
}

let made = 0;
/** A task the coordinator handed to `worker`, whose agent is Claude: the PC names no turn of it. */
const handed = (worker: Worker, over: Partial<Delegation> = {}): Delegation => task({
  id: `task-${++made}`, to: paneOf(worker), to_agent: "claude", summary: "Read the file .omo/run/brief.md in this folder", created_at: made, updated_at: 1000, ...over,
});

const line = () => page!.one<HTMLButtonElement>(".chat-delegations-line");
const rows = () => [...page!.container.querySelectorAll<HTMLElement>(".chat-delegation")];
const nameOf = (row: Element) => row.querySelector(".chat-delegation-name")?.textContent;
const open = (row: Element) => row.querySelector<HTMLButtonElement>(".chat-delegation-open")!;
const menuItems = () => [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
const press = (button: HTMLButtonElement) => act(async () => { button.click(); });
/** Base UI's menu needs these of a browser. */
function withMenus(): Page {
  const opened = openPage();
  opened.setGlobals({ MutationObserver: opened.window.MutationObserver, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
  return opened;
}
async function pressMenu(row: Element, item: string): Promise<void> {
  await press(row.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!);
  await press(menuItems().find((button) => button.textContent === item)!);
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

it("folds two or more tasks into one line that counts them and names who needs the person, and keeps one task as it was", async () => {
  const { registry, tell } = fakeSessions();
  page = openPage();
  await page.render(shown(registry, [], "w1:p1", { roster: rosterOf() }));
  await tell([handed("relay", { state: "working" })]);
  expect(page.container.querySelector(".chat-delegations-line")).toBeNull();
  expect(rows()).toHaveLength(1);
  await tell([handed("relay"), handed("billing"), handed("payments", { waiting: true }), handed("docs", { state: "done" })]);
  expect(rows()).toHaveLength(0);
  expect(line().getAttribute("aria-expanded")).toBe("false");
  expect(line().textContent).toContain("Needs you: payments-api");
  expect(line().textContent).toContain("2 working · 1 finished");
  await press(line());
  expect(line().getAttribute("aria-expanded")).toBe("true");
  expect(document.getElementById(line().getAttribute("aria-controls")!)?.tagName).toBe("UL");
  expect(rows()).toHaveLength(4);
  await press(line());
  expect(rows()).toHaveLength(0);
});

it("names the first two of several that need the person, and says a failure is one", async () => {
  const { registry, tell } = fakeSessions();
  page = openPage();
  await page.render(shown(registry, [], "w1:p1", { roster: rosterOf() }));
  await tell([handed("payments", { waiting: true }), handed("relay", { waiting: true }), handed("docs", { waiting: true }), handed("billing", { state: "failed" })]);
  expect(line().textContent).toContain("3 need you: payments-api, relay-fix, …");
  expect(line().textContent).toContain("1 failed");
  expect(line().textContent).not.toContain("finished");
});

it("titles a row by the worker's workspace, or its tab beside the coordinator, with the agent's mark, and the prompt second", async () => {
  const { registry, tell } = fakeSessions();
  page = openPage();
  await page.render(shown(registry, [], "w1:p1", { roster: rosterOf() }));
  await tell([handed("payments"), handed("docs"), handed("relay", { to: "gone:p9", to_agent: "codex" })]);
  await press(line());
  // a worker whose pane this window no longer lists is named by its agent
  expect(rows().map(nameOf)).toEqual(["payments-api", "docs sweep", "Codex"]);
  for (const row of rows()) {
    expect(row.textContent).not.toContain("Delegated to");
    expect(row.querySelector(".chat-delegation-summary")!.textContent).toBe("Read the file .omo/run/brief.md in this folder");
  }
  expect(rows()[0]!.querySelector('[aria-label="claude"]')).not.toBeNull();
  // what a screen reader says of the row: whose it is, which agent, how it goes, and what it was told
  expect(open(rows()[0]!).textContent).toBe("payments-apiWorkingRead the file .omo/run/brief.md in this folder");
});

it("lists what needs the person first, then what works, then what failed and what finished", async () => {
  const { registry, tell } = fakeSessions();
  page = openPage();
  await page.render(shown(registry, [], "w1:p1", { roster: rosterOf() }));
  await tell([handed("docs", { state: "done" }), handed("billing", { state: "failed" }), handed("relay"), handed("payments", { waiting: true })]);
  await press(line());
  expect(rows().map(nameOf)).toEqual(["payments-api", "relay-fix", "billing", "docs sweep"]);
  expect(rows().map((row) => row.dataset["state"])).toEqual(["waiting", "working", "failed", "done"]);
});

it("drops a finished row once the coordinator's next turn ended, and nothing else", async () => {
  const { registry, tell } = fakeSessions();
  page = openPage();
  const tasks = [handed("payments", { state: "done", updated_at: 1000 }), handed("relay", { state: "unknown", updated_at: 3000 }), handed("billing", { updated_at: 500 }), handed("docs", { waiting: true, updated_at: 500 })];
  const at = (endedTurn: number | null) => page!.render(shown(registry, [], "w1:p1", { roster, endedTurn }));
  const roster = rosterOf({ relay: { changed_at: 2500 } });
  await at(null);
  await tellSent(tell, tasks);
  await press(line());
  expect(rows()).toHaveLength(4);
  // the turn that was running as the task finished is not the next one
  await at(900);
  expect(rows()).toHaveLength(4);
  await at(2000);
  expect(rows().map(nameOf)).toEqual(["docs sweep", "billing", "relay-fix"]);
  await at(4000);
  expect(rows().map(nameOf)).toEqual(["docs sweep", "billing"]);
});

it("reads a worker whose delivery was not confirmed by what its pane does now", async () => {
  const { registry, tell } = fakeSessions();
  page = openPage();
  const roster = rosterOf({ payments: { agent_status: "working" }, relay: { agent_status: "idle", background_wait: true }, billing: { agent_status: "blocked" }, docs: { agent_status: "idle" } });
  await page.render(shown(registry, [], "w1:p1", { roster, endedTurn: 5000 }));
  await tellSent(tell, (["payments", "relay", "billing", "docs"] as const).map((worker) => handed(worker, { state: "unknown", updated_at: worker === "docs" ? 9000 : 1000 })));
  expect(line().textContent).toContain("Needs you: billing");
  expect(line().textContent).toContain("2 working · 1 finished");
  await press(line());
  expect(rows().map((row) => row.dataset["state"])).toEqual(["waiting", "working", "working", "unknown"]);
  expect(rows()[1]!.textContent).toContain("Working");
  expect(rows()[1]!.textContent).not.toContain("check its reply");
  expect(rows()[3]!.textContent).toContain("Ended · check its reply");
  // it rests: finished since then, and there until the coordinator's next turn
  await act(async () => { roster.setMachines(rosterOf({ payments: { agent_status: "idle", changed_at: 6000 }, relay: { agent_status: "idle", changed_at: 4000 }, billing: { agent_status: "working" }, docs: {} }).roster); });
  expect(rows().map((row) => [nameOf(row), row.dataset["state"]])).toEqual([["billing", "working"], ["payments-api", "unknown"], ["docs sweep", "unknown"]]);
  // an older PC says no time of that rest: nothing tells whether the coordinator read it
  await act(async () => { roster.setMachines(rosterOf({ billing: {}, payments: { changed_at: 4000 }, relay: { changed_at: 4000 } }).roster); });
  expect(rows().map(nameOf)).toEqual(["billing", "docs sweep"]);
});

it("says the same of a turn resting on its background work, whether the PC still calls it working or lost sight of it", async () => {
  const roster = rosterOf({ payments: { agent_status: "idle", background_wait: true } });
  for (const state of ["working", "unknown"] as const) {
    const { registry, tell } = fakeSessions();
    page = openPage();
    await page.render(shown(registry, [], "w1:p1", { roster }));
    await tellSent(tell, [handed("payments", { state })]);
    expect(page.one(".chat-delegation").dataset["state"]).toBe("working");
    expect(page.one(".chat-delegation").textContent).toContain("Working");
    await page.close();
  }
  page = undefined;
});

it("takes a pane's work for no task but the last one handed to that agent", async () => {
  const { registry, tell } = fakeSessions();
  page = openPage();
  const roster = rosterOf({ payments: { agent_status: "working" }, relay: { agent_status: "working", ...conversation("talk-relay") }, billing: { agent_status: "working" } });
  await page.render(shown(registry, [], "w1:p1", { roster }));
  await tellSent(tell, [
    // the pane works on a later task, another coordinator's one included
    handed("payments", { state: "unknown" }), handed("payments", { state: "working" }),
    handed("billing", { state: "unknown" }), handed("billing", { state: "working", from: "w9:p9" }),
    handed("relay", { state: "unknown" }),
  ]);
  // another agent runs there now
  await act(async () => { roster.setMachines(rosterOf({ payments: { agent_status: "working" }, relay: { agent_status: "working", ...conversation("talk-relay", "codex") }, billing: { agent_status: "working" } }).roster); });
  await press(line());
  expect(rows().map((row) => [nameOf(row), row.dataset["state"]])).toEqual([["payments-api", "working"], ["payments-api", "unknown"], ["billing", "unknown"], ["relay-fix", "unknown"]]);
  // a task refused before anything was typed never got to the pane
  await tellSent(tell, [handed("payments", { state: "unknown" }), handed("payments", { state: "failed", refused: { code: "busy", message: "busy" } })]);
  expect(rows().map((row) => row.dataset["state"])).toEqual(["working", "failed"]);
});

it("takes a pane's work for a task only while the pane holds the conversation the task was sent to", async () => {
  const { registry, tell } = fakeSessions();
  page = openPage();
  const working = { payments: { agent_status: "working" }, relay: { agent_status: "blocked" } } as const;
  const roster = rosterOf(working);
  const states = () => rows().map((row) => row.dataset["state"]);
  const now = (panes: Parameters<typeof rosterOf>[0], lifetime?: string) => act(async () => { roster.setMachines(rosterOf(panes, lifetime).roster); });
  await page.render(shown(registry, [], "w1:p1", { roster }));
  const tasks = [handed("payments", { state: "unknown" }), handed("relay", { state: "unknown" })];
  await tellSent(tell, tasks);
  await press(line());
  expect(states()).toEqual(["waiting", "working"]);
  // the same agent in the same pane, started anew
  await now({ payments: { ...working.payments, ...conversation("talk-new") }, relay: { ...working.relay, ...conversation("talk-new") } });
  expect(states()).toEqual(["unknown", "unknown"]);
  expect(line().textContent).toContain("2 finished");
  expect(line().textContent).not.toContain("Needs you");
  expect(rows()[0]!.textContent).toContain("Ended · check its reply");
  // the same conversation in another terminal, one the roster cannot name, and a runtime that gave the pane's ID out again
  await now({ payments: { ...working.payments, terminal_id: "term-new" }, relay: { ...working.relay, agent_session: null } });
  expect(states()).toEqual(["unconfirmed", "unknown"]);
  await now(working, "herdr-2");
  expect(states()).toEqual(["unknown", "unknown"]);
  await now(working);
  expect(states()).toEqual(["waiting", "working"]);
});

it("keeps a task it met after its send, whose worker may still need the person, through the coordinator's later turns", async () => {
  // loaded anew after the sends: no page before told this one which conversation each task went to
  const { registry, tell } = fakeSessions();
  page = openPage();
  const roster = rosterOf({ payments: { agent_status: "blocked" }, relay: { agent_status: "working" }, billing: { agent_status: "idle", changed_at: 2000 }, docs: { agent_status: "idle", background_wait: true } });
  const at = (endedTurn: number | null) => page!.render(shown(registry, [], "w1:p1", { roster, endedTurn }));
  const states = () => rows().map((row) => [nameOf(row), row.dataset["state"]]);
  await at(null);
  await tell((["payments", "relay", "billing", "docs"] as const).map((worker) => handed(worker, { state: "unknown", updated_at: 1000 })));
  await at(9000);
  // whether its pane is busy with this task is not known: neither finished, nor working, nor waiting for the person
  expect(line().textContent).toContain("3 not confirmed · 1 finished");
  expect(line().textContent).not.toContain("Needs you");
  expect(line().textContent).not.toContain("working");
  await press(line());
  const all = [["payments-api", "unconfirmed"], ["relay-fix", "unconfirmed"], ["docs sweep", "unconfirmed"], ["billing", "unknown"]];
  expect(states()).toEqual(all);
  expect(rows()[0]!.textContent).toContain("Not confirmed · check its pane");
  // a pane at rest runs no task: that one ended, and stays, for nothing tells when
  expect(rows()[3]!.textContent).toContain("Ended · check its reply");
  // only the PC drops them
  await tell([]);
  expect(page.container.querySelectorAll(".chat-delegation")).toHaveLength(0);
});

it("keeps the only task it met after its send, on its one line", async () => {
  const { registry, tell } = fakeSessions();
  page = openPage();
  await page.render(shown(registry, [], "w1:p1", { roster: rosterOf({ payments: { agent_status: "blocked" } }), endedTurn: 9000 }));
  await tell([handed("payments", { state: "unknown", updated_at: 1000 })]);
  expect(page.one(".chat-delegation").textContent).toContain("Not confirmed · check its pane");
  // no roster to ask yet
  await page.render(shown(registry, [], "w1:p1", { roster: new RosterStore(), endedTurn: 9000 }));
  expect(page.one(".chat-delegation").textContent).toContain("Not confirmed · check its pane");
});

it("opens the worker by its row, and keeps Cancel and the report in the row's menu", async () => {
  const { registry, tell } = fakeSessions();
  const opened: string[] = [];
  const posted: string[] = [];
  const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.includes("/api/native-tasks")) { posted.push(`${url} ${typeof init?.body === "string" ? init.body : ""}`); return Response.json({}); }
    return Response.json({ id: "worker-id", delegationId: running.id, report: { outcome: "completed", summary: "All green", artifacts: [] } });
  }) as typeof fetch);
  const running = handed("payments", { task_id: "worker-id" });
  try {
    page = withMenus();
    await page.render(shown(registry, opened, "w1:p1", { roster: rosterOf({ relay: { agent_status: "working" } }) }));
    await tellSent(tell, [running, handed("relay", { state: "unknown" }), handed("docs", { state: "done" })]);
    await press(line());
    expect(rows().flatMap(buttons).filter((text) => text?.includes("Cancel") || text?.includes("Open pane"))).toEqual([]);
    await press(open(rows()[0]!));
    expect(opened).toEqual(["local/w2:payments"]);
    expect(rows()[0]!.querySelector('[aria-haspopup="menu"]')!.getAttribute("aria-label")).toBe("Actions for payments-api");
    await pressMenu(rows()[0]!, "View worker report");
    expect(rows()[0]!.textContent).toContain("All green");
    await pressMenu(rows()[0]!, "Hide worker report");
    expect(rows()[0]!.textContent).not.toContain("All green");
    await pressMenu(rows()[0]!, "Cancel task");
    expect(posted).toEqual([expect.stringMatching(/\/api\/delegations\/cancel /)]);
    expect(posted[0]).toEndWith(JSON.stringify({ id: running.id }));
    // the PC cancels no task it calls over, one whose worker works on included
    await press(rows()[1]!.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!);
    expect(menuItems().map((button) => button.textContent)).toEqual(["Open pane"]);
  } finally { fetchSpy.mockRestore(); }
});

it("keeps a report open as the only task becomes one of several, and one again", async () => {
  const { registry, tell } = fakeSessions();
  const first = handed("payments", { task_id: "worker-id" });
  const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async () =>
    Response.json({ id: "worker-id", delegationId: first.id, report: { outcome: "completed", summary: "All green", artifacts: [] } })) as unknown as typeof fetch);
  try {
    page = openPage();
    await page.render(shown(registry, [], "w1:p1", { roster: rosterOf() }));
    await tell([first]);
    await press([...page.one(".chat-delegation").querySelectorAll("button")].find((button) => button.textContent === "View worker report")!);
    expect(page.container.textContent).toContain("All green");
    await tell([first, handed("relay")]);
    expect(rows()).toHaveLength(2);
    expect(page.container.textContent).toContain("All green");
    await tell([first]);
    expect(page.container.textContent).toContain("All green");
  } finally { fetchSpy.mockRestore(); }
});

it("keeps the tasks a pane was given apart from those it handed over", async () => {
  const { registry, tell } = fakeSessions();
  page = openPage();
  await page.render(shown(registry, [], "w1:p1", { roster: rosterOf() }));
  await tell([task({ from: "w9:p1", to: "w1:p1" }), handed("payments"), handed("relay")]);
  expect(rows()).toHaveLength(1);
  expect(rows()[0]!.textContent).toContain("Task from Claude");
  expect(line().textContent).toContain("2 working");
});

/** Chat over a fake PC whose conversation answers `answer`, for the pane that hands tasks over. */
async function withChat(run: (chat: { answer: (response: ConversationResponse) => void; draw: (registry: MachineSessionRegistry, refreshKey: number, beside?: ReactNode) => Promise<void>; asked: string[]; roster: RosterStore }) => Promise<void>): Promise<void> {
  let answer: ConversationResponse;
  const asked: string[] = [];
  const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (input: RequestInfo | URL) => {
    asked.push(String(input instanceof Request ? input.url : input));
    return asked.at(-1)!.includes("pane/conversation?") ? Response.json(answer) : Response.json({ commands: [], prompt: null });
  }) as typeof fetch);
  try {
    page = withMenus();
    // happy-dom cannot parse CSS.escape() output inside ChatView's row selectors
    page.setGlobals({ HTMLDivElement: page.window.HTMLDivElement, CSS: { escape: (key: string) => key.replaceAll('"', "'") }, requestAnimationFrame: () => 1, cancelAnimationFrame() {} });
    const roster = rosterOf();
    await run({ asked, roster, answer: (response) => { answer = response; }, draw: async (registry, refreshKey, beside = null) => {
      const read = Promise.withResolvers<void>();
      await page!.render(shown(registry, [], "w1:p1", { roster, chat: [createElement(ChatView, { key: "chat",
        paneId: "w1:p1", refreshKey, connected: true, ended: false, agent: "claude", agentStatus: "idle", interactive: true, onMetadata: () => read.resolve() }), beside] }));
      await act(async () => { await read.promise; });
    } });
  } finally { fetchSpy.mockRestore(); }
}
const chatTurns = (...at: number[]): ConversationTurn[] => at.flatMap((ms) => [
  { role: "user", ts: new Date(ms).toISOString(), parts: [{ kind: "text", text: `ask ${ms}` }] }, { role: "assistant", ts: new Date(ms + 100).toISOString(), parts: [{ kind: "text", text: `answer ${ms}`, phase: "final_answer" }] }]);

let update: ReturnType<typeof useSettings>["update"];
const Switch = () => { ({ update } = useSettings()); return null; };
const besideSwitch = createElement(Switch, { key: "switch" });
const choose = (showDelegatedTasks: boolean) => act(async () => { update({ showDelegatedTasks }); });

it("shows no running task in Chat until Show delegated tasks is on, and then the ones that run already", () => withChat(async ({ answer, draw, asked, roster }) => {
  const { registry, tell } = fakeSessions();
  const followed = spyOn(roster, "subscribeAttention");
  answer({ source: "claude-transcript", activity: "idle", turns: chatTurns(1000) });
  await draw(registry, 0, besideSwitch);
  await tell([handed("payments", { task_id: "worker-id" }), handed("relay"), task({ from: "w9:p1", to: "w1:p1" })]);
  expect(page!.container.querySelector(".chat-delegations")).toBeNull();
  expect(followed).not.toHaveBeenCalled();
  await choose(true);
  expect(followed).toHaveBeenCalled();
  expect(line().textContent).toContain("2 working");
  expect(rows()).toHaveLength(1);
  expect(rows()[0]!.textContent).toContain("Task from Claude");
  await choose(false);
  expect(page!.container.querySelector(".chat-delegations")).toBeNull();
  expect(asked.filter((url) => url.includes("task"))).toEqual([]);
}));

it("knows a task sent while the switch was off: its worker waits for the person", () => withChat(async ({ answer, draw, roster }) => {
  const { registry, tell } = fakeSessions();
  answer({ source: "claude-transcript", activity: "idle", turns: chatTurns(1000) });
  await draw(registry, 0, besideSwitch);
  await tellSent(tell, [handed("payments", { state: "unknown" }), handed("relay", { state: "unknown" })]);
  // relay's pane holds another conversation by the time the switch goes on: its wait is not this task's
  await act(async () => { roster.setMachines(rosterOf({ payments: { agent_status: "blocked" }, relay: { agent_status: "blocked", ...conversation("talk-new") } }).roster); });
  await choose(true);
  expect(line().textContent).toContain("Needs you: payments-api");
  await press(line());
  expect(rows().map((row) => [nameOf(row), row.dataset["state"]])).toEqual([["payments-api", "waiting"], ["relay-fix", "unknown"]]);
}));

it("drops a task sent while the switch was off once it ended and the coordinator had its next turn", () => withChat(async ({ answer, draw, roster }) => {
  const { registry, tell } = fakeSessions();
  answer({ source: "claude-transcript", activity: "idle", turns: chatTurns(500) });
  await draw(registry, 0, besideSwitch);
  const sent = handed("payments", { state: "working" });
  await tellSent(tell, [sent]);
  await choose(true);
  expect(rows().map((row) => row.dataset["state"])).toEqual(["working"]);
  await act(async () => { roster.setMachines(rosterOf({ payments: { agent_status: "idle", changed_at: 2000 } }).roster); });
  await tell([{ ...sent, state: "unknown", updated_at: 2000 }]);
  expect(rows().map((row) => row.dataset["state"])).toEqual(["unknown"]);
  answer({ source: "claude-transcript", activity: "idle", turns: chatTurns(500, 3000) });
  await draw(registry, 1, besideSwitch);
  expect(rows()).toHaveLength(0);
}));

it("drops a finished row in Chat once the conversation holds the coordinator's next turn", () => withChat(async ({ answer, draw }) => {
  const { registry, tell } = fakeSessions();
  page!.window.localStorage.setItem(SHOW_DELEGATED_TASKS_STORAGE_KEY, "true");
  answer({ source: "claude-transcript", activity: "idle", turns: chatTurns(1000) });
  await draw(registry, 0);
  await tell([handed("payments", { state: "done", updated_at: 1500 }), handed("relay")]);
  expect(line().textContent).toContain("1 working · 1 finished");
  answer({ source: "claude-transcript", activity: "idle", turns: chatTurns(1000, 2000) });
  await draw(registry, 1);
  expect(rows()).toHaveLength(1);
  expect(rows()[0]!.dataset["state"]).toBe("working");
}));

it("finds when the last ended turn began", () => {
  const turn = (role: "user" | "assistant", ts: number | null): ConversationTurn => ({ role, ts: ts === null ? null : new Date(ts).toISOString(), parts: [] });
  const two = [turn("user", 1000), turn("assistant", 1100), turn("user", 2000), turn("assistant", 2100)];
  expect(lastEndedTurn(two, true)).toBe(2000);
  expect(lastEndedTurn(two, false)).toBe(1000);
  // sent, and not begun: its agent still reads as resting
  expect(lastEndedTurn(two.slice(0, 3), true)).toBe(1000);
  expect(lastEndedTurn([turn("user", 1000)], true)).toBeNull();
  // a store that keeps no times drops nothing
  expect(lastEndedTurn([turn("user", null), turn("assistant", null)], true)).toBeNull();
  expect(lastEndedTurn([], true)).toBeNull();
});

it("takes no notice, result or unanswered message for a turn", () => {
  const at = (ts: number) => new Date(ts).toISOString();
  const row = (ts: number, part: ConversationTurn["parts"][number]): ConversationTurn => ({ role: "user", ts: at(ts), parts: [part] });
  const ask = (ts: number) => row(ts, { kind: "text", text: "ask" });
  const answer = (ts: number): ConversationTurn => ({ role: "assistant", ts: at(ts), parts: [{ kind: "text", text: "answer" }] });
  const result = (ts: number) => row(ts, { kind: "task_result", tasks: [] });
  // a background result that came while the agent worked stands before the reply it came into
  expect(lastEndedTurn([ask(1000), result(2000), answer(1100)], true)).toBe(1000);
  // the one that woke a resting agent began a turn
  expect(lastEndedTurn([ask(1000), answer(1100), result(2000), answer(2100)], true)).toBe(2000);
  expect(lastEndedTurn([ask(1000), answer(1100), result(2000)], true)).toBe(1000);
  // compacting splits a turn and ends none
  const compacted = [ask(1000), answer(1100), row(1500, { kind: "compact", text: "" }), answer(1600)];
  expect(lastEndedTurn(compacted, false)).toBeNull();
  expect(lastEndedTurn(compacted, true)).toBe(1000);
  // a stop ends the turn it cut short
  expect(lastEndedTurn([ask(1000), answer(1100), row(1200, { kind: "notice", text: "Stopped", source: "stopped" }), ask(2000), answer(2100)], false)).toBe(1000);
  expect(lastEndedTurn([ask(1000), answer(1100), ask(2000), ask(3000)], false)).toBe(1000);
});
