import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { act } from "react";
import type { HerdrPane } from "../../../../packages/protocol/protocol.ts";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import type { StoppedSessionsOutcome, StoppedSessionsRequest, StoppedSessionsResponse } from "../../../../packages/protocol/stopped-sessions.ts";
import { ApiError } from "@ovis/sdk/host";
import { host } from "../../../../next/bridge/lib/host.ts";
import { MachineContext } from "../lib/machineContext.tsx";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { shownStopped, StoppedSessionsContext, useStoppedSessions, type StoppedOnPc, type StoppedSessionsApi } from "../lib/stoppedSessions.ts";
import { StoppedPaneBanner, StoppedSessionsNotice } from "./StoppedSessionsNotice.tsx";

let page: Page;
let savedMutationObserver: PropertyDescriptor | undefined;

beforeEach(() => {
  savedMutationObserver = Object.getOwnPropertyDescriptor(globalThis, "MutationObserver");
  page = openPage("http://127.0.0.1:7317/");
  Object.defineProperty(globalThis, "MutationObserver", { configurable: true, writable: true, value: page.window.MutationObserver });
  Object.defineProperty(page.window, "matchMedia", { configurable: true, writable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
  page.window.localStorage.setItem("ovis:settings", JSON.stringify({ language: "en" }));
});

afterEach(async () => {
  await page.close();
  if (savedMutationObserver) Object.defineProperty(globalThis, "MutationObserver", savedMutationObserver);
  else Reflect.deleteProperty(globalThis, "MutationObserver");
});

const pcs: StoppedOnPc[] = [{ machineId: "local", restart: "life-2", sessions: [
  { pane_id: "p1", agent: "claude", cwd: "/work/api", last_seen_at: Date.now() - 60_000 },
  { pane_id: "p2", agent: "codex", cwd: "/work/web", last_seen_at: Date.now() - 60_000 },
] }];

function recording(answer: (request: { machineId: string; action: StoppedSessionsRequest["action"]; paneIds: readonly string[] }) => StoppedSessionsOutcome = ({ paneIds }) => ({ results: paneIds.map((pane_id) => ({ pane_id, outcome: "started" })) })) {
  const asked: { machineId: string; action: StoppedSessionsRequest["action"]; paneIds: readonly string[] }[] = [];
  const api: StoppedSessionsApi = {
    pcs,
    entry: (machineId, paneId) => pcs.find((pc) => pc.machineId === machineId)?.sessions.find((session) => session.pane_id === paneId) ?? null,
    act: async (machineId, action, paneIds) => { asked.push({ machineId, action, paneIds }); return answer({ machineId, action, paneIds }); },
  };
  return { api, asked };
}

const button = (label: string): HTMLButtonElement => [...document.querySelectorAll<HTMLButtonElement>("button")].find((candidate) => candidate.textContent === label)!;

describe("the notice of agents a restart stopped", () => {
  it("says how many stopped and starts nothing until Restore all is pressed, then asks for every pane at once", async () => {
    const { api, asked } = recording();
    await page.render(<SettingsProvider><StoppedSessionsNotice api={api} pcName={() => "Desk"} /></SettingsProvider>);
    expect(page.one("[data-testid=stopped-sessions]").textContent).toContain("2 agent sessions were stopped by the restart.");
    expect(asked).toEqual([]);
    await act(async () => { button("Restore all").click(); });
    expect(asked).toEqual([{ machineId: "local", action: "restore", paneIds: ["p1", "p2"] }]);
  });

  it("lists each one under Choose…, each starting new, with Earlier sessions for its folder, and restores the one pressed alone", async () => {
    const { api, asked } = recording();
    const opened: unknown[] = [];
    await page.render(<SettingsProvider><StoppedSessionsNotice api={{ ...api, openHistory: (...args) => { opened.push(args); } }} pcName={() => "Desk"} /></SettingsProvider>);
    await act(async () => { button("Choose…").click(); });
    const rows = [...document.querySelectorAll("li")];
    expect(rows.map((row) => row.textContent?.split(" · ")[0])).toEqual(["Claude Code in api", "Codex in web"]);
    expect(rows.every((row) => row.textContent?.includes("Starts new"))).toBe(true);
    await act(async () => { rows[0]!.querySelector<HTMLButtonElement>("button")!.click(); });
    expect(opened).toEqual([["local", "p1", "claude"]]);
    await act(async () => { [...rows[1]!.querySelectorAll<HTMLButtonElement>("button")].find((candidate) => candidate.textContent === "Restore")!.click(); });
    expect(asked).toEqual([{ machineId: "local", action: "restore", paneIds: ["p2"] }]);
  });

  it("sets them aside on Not now", async () => {
    const { api, asked } = recording(({ paneIds }) => ({ results: paneIds.map((pane_id) => ({ pane_id, outcome: "dismissed" })) }));
    await page.render(<SettingsProvider><StoppedSessionsNotice api={api} pcName={() => "Desk"} /></SettingsProvider>);
    await act(async () => { button("Not now").click(); });
    expect(asked).toEqual([{ machineId: "local", action: "dismiss", paneIds: ["p1", "p2"] }]);
  });

  it("says why a pane was not restored", async () => {
    const { api } = recording(({ paneIds }) => ({ results: paneIds.map((pane_id) => ({ pane_id, outcome: "refused", error: { code: "session_in_use", message: "A live pane already runs this session." } })) }));
    await page.render(<SettingsProvider><StoppedSessionsNotice api={api} pcName={() => "Desk"} /></SettingsProvider>);
    await act(async () => { button("Restore all").click(); });
    expect(page.one("[role=alert]").textContent).toBe("Not restored: 2. A live pane already runs this session.");
  });

  it("counts the panes not restored on every PC, not the first PC's alone", async () => {
    const two: StoppedOnPc[] = [{ ...pcs[0]!, sessions: [pcs[0]!.sessions[0]!] }, { machineId: "desk", restart: "life-9", sessions: [pcs[0]!.sessions[1]!] }];
    const refused = (pane_id: string) => ({ pane_id, outcome: "refused" as const, error: { code: "pane_busy", message: "Something runs in the pane now: nothing was started." } });
    const api: StoppedSessionsApi = { pcs: two, entry: () => null, act: async (_machine, _action, paneIds) => ({ results: paneIds.map(refused) }) };
    await page.render(<SettingsProvider><StoppedSessionsNotice api={api} pcName={(id) => id} /></SettingsProvider>);
    await act(async () => { button("Restore all").click(); });
    expect(page.one("[role=alert]").textContent).toBe("Not restored: 2. Something runs in the pane now: nothing was started.");
  });

  it("says over the pane why its restore was refused while the pane is still offered", async () => {
    const message = "Ovis cannot tell whether the pane's shell is free: start the agent from its terminal.";
    const { api } = recording(({ paneIds }) => ({ results: paneIds.map((pane_id) => ({ pane_id, outcome: "refused", error: { code: "pane_unknown", message } })) }));
    await page.render(<SettingsProvider><StoppedSessionsContext.Provider value={api}><MachineContext.Provider value="local">
      <StoppedPaneBanner paneId="p1" />
    </MachineContext.Provider></StoppedSessionsContext.Provider></SettingsProvider>);
    await act(async () => { button("Restore").click(); });
    expect(page.one("[data-testid=stopped-pane] [role=alert]").textContent).toBe(`Not restored: 1. ${message}`);
  });

  it("puts Restore over the pane that offers one, for that pane alone", async () => {
    const { api, asked } = recording();
    await page.render(<SettingsProvider><StoppedSessionsContext.Provider value={api}><MachineContext.Provider value="local">
      <StoppedPaneBanner paneId="p1" /><StoppedPaneBanner paneId="p3" />
    </MachineContext.Provider></StoppedSessionsContext.Provider></SettingsProvider>);
    expect([...document.querySelectorAll("[data-testid=stopped-pane]")]).toHaveLength(1);
    await act(async () => { button("Restore").click(); });
    expect(asked).toEqual([{ machineId: "local", action: "restore", paneIds: ["p1"] }]);
  });
});

describe("what a PC's answer offers now", () => {
  const roster = (lifetime: string, panes: Partial<HerdrPane>[]) => ({ id: "local", snapshot: { herdr_lifetime: lifetime, panes } as never });
  const read = { local: { lifetime: "life-2", restart: "life-2", sessions: pcs[0]!.sessions } };

  it("drops a pane that has an agent again or is gone, and everything once the roster names another runtime", () => {
    expect(shownStopped(read, [roster("life-2", [{ pane_id: "p1", agent: null }, { pane_id: "p3", agent: null }])])[0]?.sessions.map((session) => session.pane_id)).toEqual(["p1"]);
    expect(shownStopped(read, [roster("life-2", [{ pane_id: "p1", agent: "claude" }, { pane_id: "p2", agent: null }])])[0]?.sessions.map((session) => session.pane_id)).toEqual(["p2"]);
    expect(shownStopped(read, [roster("life-3", [{ pane_id: "p1", agent: null }])])).toEqual([]);
  });
});

describe("asking a PC what its restart stopped", () => {
  const pc = (state: Machine["state"]) => ({ id: "local", state, snapshot: { herdr_lifetime: "life-2", panes: [{ pane_id: "p1", agent: null }] } }) as unknown as Machine;
  const offer: StoppedSessionsResponse = { restart: "life-2", sessions: [pcs[0]!.sessions[0]!] };

  async function asking(answers: (() => Promise<StoppedSessionsResponse>)[]) {
    const calls = spyOn(host.workspaces, "fetchStoppedSessions").mockImplementation(() => answers.shift()!());
    const seen: { api: StoppedSessionsApi | null } = { api: null };
    function Probe({ machines }: { machines: Machine[] }) { seen.api = useStoppedSessions(machines, () => true); return null; }
    const show = (state: Machine["state"]) => act(async () => { await page.render(<Probe machines={[pc(state)]} />); });
    return { calls, seen, show };
  }

  it("asks again once the PC reconnects after a read that failed", async () => {
    const { calls, seen, show } = await asking([() => Promise.reject(new Error("the connection closed")), async () => offer]);
    try {
      await show("connected");
      await show("disconnected");
      await show("connected");
      expect(calls).toHaveBeenCalledTimes(2);
      expect(seen.api?.pcs.map((entry) => entry.sessions.map((session) => session.pane_id))).toEqual([["p1"]]);
    } finally { calls.mockRestore(); }
  });

  it("asks a PC from before the route no more for that runtime", async () => {
    const { calls, show } = await asking([() => Promise.reject(new ApiError("/api/sessions/stopped", 404, "no such route", "not_found")), async () => offer]);
    try {
      await show("connected");
      await show("disconnected");
      await show("connected");
      expect(calls).toHaveBeenCalledTimes(1);
    } finally { calls.mockRestore(); }
  });
});
