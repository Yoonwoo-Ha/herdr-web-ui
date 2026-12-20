import { expect, it } from "bun:test";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import type { ServerMessage } from "../../../../packages/protocol/protocol.ts";
import { RosterLedger } from "./rosterLedger.ts";
import { PaneStatusBuffer } from "./snapshot.ts";

const pc = (id: string, state: Machine["state"], agent_status = "idle"): Machine => ({
  id, name: id, kind: id === "local" ? "local" : "ssh", enabled: true, state, error: null,
  snapshot: { workspaces: [], tabs: [], agents: [], focused_pane_id: null, panes: [{ pane_id: "p1", agent_status }] } as unknown as Machine["snapshot"],
});
const status = (agent_status: string) => ({ type: "pane-status", pane_id: "p1", agent_status }) as Extract<ServerMessage, { type: "pane-status" }>;
const view = (rows: Machine[]) => rows.map((row) => `${row.id}:${row.state}:${row.snapshot?.panes[0]?.agent_status}`);

it("drops a read answered after a newer roster was applied, whichever way that one came", () => {
  const ledger = new RosterLedger();
  const notice = ledger.begin();
  const backstop = ledger.begin();
  let shown = ledger.answer([pc("local", "connected")], backstop)!.over([]);
  expect(ledger.answer([pc("local", "disconnected")], notice)).toBeNull();
  const read = ledger.begin();
  shown = ledger.answer([pc("local", "connected", "working")])!.over(shown);
  expect(ledger.answer([pc("local", "disconnected")], read)).toBeNull();
  expect(view(shown)).toEqual(["local:connected:working"]);
});

it("puts the statuses heard after a read began on top of its answer, and not the ones heard before", () => {
  const ledger = new RosterLedger();
  const first = ledger.begin();
  ledger.status("local", status("working"));
  const second = ledger.begin();
  ledger.status("local", status("done"));
  expect(view(ledger.answer([pc("local", "connected", "idle")], first)!.over([]))).toEqual(["local:connected:done"]);
  ledger.end(second);
  const third = ledger.begin();
  expect(view(ledger.answer([pc("local", "connected", "blocked")], third)!.over([]))).toEqual(["local:connected:blocked"]);
});

it("leaves a row the roster could not give as shown, for a later read to give", () => {
  const ledger = new RosterLedger();
  let shown = ledger.answer([pc("local", "connected"), pc("away", "connected", "working")])!.over([]);
  const full = ledger.begin();
  shown = ledger.answer([pc("local", "connected"), pc("away", "connected", "idle")], undefined, new Set(["away"]))!.over(shown);
  expect(view(shown)).toEqual(["local:connected:idle", "away:connected:working"]);
  const recovered = ledger.answer([pc("local", "disconnected"), pc("away", "connected", "done")], full)!;
  shown = recovered.over(shown);
  expect(view(shown)).toEqual(["local:connected:idle", "away:connected:done"]);
  // what the full read says goes on only for the row it gave: its older `local` row reaches nothing
  expect(view([...recovered.rows])).toEqual(["away:connected:done"]);
});

it("shows an empty roster, which no row is newer than", () => {
  const ledger = new RosterLedger();
  expect(ledger.answer([])!.over([])).toEqual([]);
});

it("never lists again a row a newer roster removed, nor drops one a newer roster added", () => {
  const ledger = new RosterLedger();
  let shown = ledger.answer([pc("local", "connected"), pc("away", "connected")])!.over([]);
  const old = ledger.begin();
  shown = ledger.answer([pc("local", "connected"), pc("new", "connected")])!.over(shown);
  expect(view(shown)).toEqual(["local:connected:idle", "new:connected:idle"]);
  expect(ledger.answer([pc("local", "connected"), pc("away", "connected")], old)).toBeNull();
  expect(view(shown)).toEqual(["local:connected:idle", "new:connected:idle"]);
});

it("does not replay an earlier bridge's statuses over a new roster reusing the pane ID", () => {
  const ledger = new RosterLedger();
  const row = (epoch: string) => {
    const machine = pc("local", "connected");
    machine.snapshot!.finish_epoch = epoch;
    return machine;
  };
  ledger.answer([row("before")]);
  const open = ledger.begin();
  ledger.status("local", { ...status("blocked"), finish_epoch: "before", finish_id: 10 });
  const next = ledger.answer([row("after")], open)!.rows[0]!;
  expect(next.snapshot!.panes[0]?.agent_status).toBe("idle");
  expect(next.snapshot!.finish_epoch).toBe("after");
  const second = ledger.begin();
  ledger.status("local", { ...status("working"), finish_epoch: "after", finish_id: 0 });
  ledger.status("local", { ...status("done"), finish_epoch: "new", finish_id: 1 });
  const seen = ledger.answer([row("new")], second)!.rows[0]!;
  expect(seen.snapshot!.panes[0]?.agent_status).toBe("done");
  expect(seen.snapshot!.finish_epoch).toBe("new");
});

it.each(["terminal", "agent", "thread", "selection", "lifetime", "same"] as const)(
  "rechecks the occupant before applying statuses held during a read or paint (next observation: %s)", change => {
    const ledger = new RosterLedger();
    const first = pc("local", "connected");
    const snapshot = first.snapshot!;
    snapshot.herdr_lifetime = "original";
    snapshot.finish_epoch = "one";
    Object.assign(snapshot.panes[0]!, {
      terminal_id: "t", agent: "codex",
      agent_session: { agent: "codex", kind: "id", value: "thread", selection: "one", source: "hook" },
    });
    snapshot.panes.push({ ...snapshot.panes[0]!, pane_id: "p2", terminal_id: "other", agent_session: null });
    ledger.answer([first]);
    const ticket = ledger.begin();
    const batch = new PaneStatusBuffer(snapshot);
    for (const pane_id of ["p1", "p2"]) {
      const frame = { ...status("blocked"), pane_id, finish_epoch: "one", finish_id: 4 };
      ledger.status("local", frame);
      batch.add(frame);
    }
    const replacement = structuredClone(first);
    const next = replacement.snapshot!.panes[0]!;
    if (change === "terminal") next.terminal_id = "replacement";
    if (change === "agent") next.agent = "pi";
    if (change === "thread") next.agent_session!.value = "other";
    if (change === "selection") next.agent_session!.selection = "two";
    if (change === "lifetime") replacement.snapshot!.herdr_lifetime = "next";
    if (change === "same") next.agent_session!.source = "foreground";
    const answer = ledger.answer([replacement], ticket)!.rows[0]!;
    const expected = [change === "same" ? "blocked" : "idle", change === "lifetime" ? "idle" : "blocked"];
    expect(answer.snapshot!.panes.map(row => row.agent_status)).toEqual(expected);
    expect(batch.apply(replacement).snapshot!.panes.map(row => row.agent_status)).toEqual(expected);
  });
