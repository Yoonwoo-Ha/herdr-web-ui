import { expect, it } from "bun:test";
import type { Machine } from "../../shared/machines.ts";
import type { ServerMessage } from "../../shared/protocol.ts";
import { RosterLedger } from "./rosterLedger.ts";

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
