import { expect, it, spyOn } from "bun:test";
import type { HerdrPane } from "../../../packages/protocol/protocol.ts";
import * as claudeSessions from "../agents/claude/claude-sessions.ts";
import { foregroundChoice } from "../agents/claude/claude-selection.ts";
import * as herdr from "../herdr/client.ts";
import { PendingInputs } from "../panes/pending-input.ts";
import { claude, collectorSnapshot, handlers, useStatusFixtures } from "./status.fake.ts";

/**
 * What the status hub does at the two places it is cut along (CUTS 8.3 unit 3): the read of herdr's snapshot
 * (rawSnapshot, behind the client, delivery and collector snapshots) and the collector's handlers. A case keeps one run's
 * steps in a single trace, in order, so a step that moves, drops out or reads stale state shows as a changed line. Steps
 * that work started by a read may add later (a tracker's refresh) are not part of a read's trace: only what the read or
 * the event does before it returns is.
 */
const { hub } = useStatusFixtures();

function traced() {
  const trace: string[] = [];
  const pending = new PendingInputs<unknown, unknown>(() => {});
  for (const method of ["baseline", "status", "forget"] as const) {
    const original = (pending[method] as (...args: unknown[]) => unknown).bind(pending);
    spyOn(pending, method).mockImplementation(((...args: unknown[]) => { trace.push(`pending.${method} ${args.slice(0, 3).join(" ")}`); return original(...args); }) as never);
  }
  const h = hub(undefined, pending, (paneId) => { trace.push(`drain ${paneId}`); }, undefined, undefined, {
    observeHookAgent: (paneId, agent) => { trace.push(`hook-agent ${paneId} ${agent}`); },
    paneVacated: (paneId) => { trace.push(`vacated ${paneId}`); },
  });
  const send = h.client.send.bind(h.client);
  spyOn(h.client, "send").mockImplementation((encoded: string) => {
    const frame = JSON.parse(encoded) as { type: string; pane_id?: string; agent_status?: string; from?: string; to?: string };
    trace.push(["frame", frame.type, frame.pane_id ?? frame.from, frame.to, frame.agent_status].filter(Boolean).join(" "));
    return send(encoded);
  });
  // the hub's holds and alerts land in the fixture's lists: each is noted in the trace as it comes
  const held = h.held.push.bind(h.held);
  h.held.push = (...items) => { for (const item of items) trace.push(`held ${item.paneId} ${item.code}`); return held(...items); };
  const alerted = h.alerts.push.bind(h.alerts);
  h.alerts.push = (...items) => { for (const item of items) trace.push(`alert ${item}`); return alerted(...items); };
  const during = (step: () => unknown): string[] => { const from = trace.length; step(); return trace.slice(from); };
  return { h, trace, during };
}

const pane = (id: string, agent: string | null, agent_status: string, terminal = id) =>
  ({ ...claude, pane_id: id, terminal_id: terminal, agent, agent_status, ...(agent === "claude" ? {} : { agent_session: undefined }) });
const shown = (panes: readonly { pane_id: string; agent?: string | null; agent_status: string }[]) => panes.map((read) => [read.pane_id, read.agent, read.agent_status]);

it("learns each pane's agent from every read, client, delivery or collector, and forgets a pane a read no longer shows", async () => {
  const { h, trace, during } = traced();
  h.herdrSays(pane("w1:p1", "codex", "idle"));
  expect(shown((await h.status.clientSnapshot()).panes)).toEqual([["w1:p1", "codex", "idle"]]);
  h.herdrSays(pane("w1:p1", "cmd", "idle"));
  expect(shown((await h.status.deliverySnapshot()).panes)).toEqual([["w1:p1", "cmd", "idle"]]);
  // a known cmd pane hears its mod's turn
  expect(during(() => h.status.hookTurn("w1:p1", "cmd", { turn: "began", prompt: null }))).toEqual(["frame pane-status w1:p1 working", "alert working"]);
  h.herdrSays();
  expect((await h.status.clientSnapshot()).panes).toEqual([]);
  // the read that no longer showed the pane forgot its agent: the mod's next report for that ID is nobody's
  expect(during(() => h.status.hookTurn("w1:p1", "cmd", { turn: "ended", prompt: null }))).toEqual([]);
  h.herdrSays(pane("w1:p2", "codex", "working"));
  expect(shown((await collectorSnapshot()).panes as HerdrPane[])).toEqual([["w1:p2", "codex", "working"]]);
  expect(trace.filter((step) => step.startsWith("hook-agent"))).toEqual(["hook-agent w1:p1 codex", "hook-agent w1:p1 cmd", "hook-agent w1:p2 codex"]);
});

it("learns nothing from a read a pane closed under, nor goes on with a read the hub stopped under, and learns the pane again from the next read", async () => {
  const { h, trace } = traced();
  const refreshes = spyOn(h.status.gjc, "refresh");
  h.herdrSays(pane("w1:p2", "codex", "working"));
  const answerClosed = await h.heldSnapshot();
  expect(trace).toEqual([]);
  handlers.onPaneClosed("w1:p2");
  await answerClosed();
  expect(trace).toEqual(["held w1:p2 pane_not_found", "pending.forget w1:p2", "vacated w1:p2"]);
  await collectorSnapshot();
  expect(trace.at(-1)).toBe("hook-agent w1:p2 codex");
  const answerStopped = await h.heldSnapshot();
  const before = { steps: trace.length, refreshes: refreshes.mock.calls.length };
  h.status.collector.stop();
  await answerStopped();
  // the read under way when the hub stopped returns herdr's answer as it is: no tracker is refreshed for it, nothing learned
  expect({ steps: trace.length, refreshes: refreshes.mock.calls.length }).toEqual(before);
});

// one roster serves every pane's checks: a send into Pi was refused as "Claude selection changed"
it("gives the roster of every pane when another read of one Claude overtakes the roster's own", async () => {
  const { h } = traced();
  h.herdrSays(pane("w1:p1", "claude", "idle"), pane("w1:p2", "pi", "idle"));
  spyOn(herdr, "paneProcessInfo").mockImplementation(async (paneId) => ({ pane_id: paneId, shell_pid: 1, foreground_processes: [{ pid: 41001, name: "claude", argv: ["claude"] }] }));
  const reached = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  spyOn(claudeSessions, "claudeForegroundSession").mockResolvedValue("B")
    .mockImplementationOnce(async () => { reached.resolve(); await release.promise; return "A"; });
  const roster = h.status.clientSnapshot();
  await reached.promise;
  expect((await foregroundChoice("w1:p1"))?.value).toBe("B");
  release.resolve();
  expect((await roster).panes.map((read) => [read.pane_id, read.agent_session?.value])).toEqual([["w1:p1", "B"], ["w1:p2", undefined]]);
});

it("answers each collector event with the queue's gate, at the snapshot's own time, before its drain, in the order the events came", async () => {
  const { h, during } = traced();
  const [p1, p2] = [pane("w1:p1", "claude", "idle", "t1"), pane("w1:p2", "codex", "working", "t2")];
  h.herdrSays(p1, p2);
  // a pane whose status came after the snapshot was read: the queue has the newer reading, and nothing is drained
  expect(during(() => handlers.onBaseline([p1, p2], new Set(["w1:p2"]), 1111))).toEqual(["pending.baseline w1:p1 idle 1111", "drain w1:p1"]);
  // the collector tells newly found agents once
  expect([handlers.onReconciled([p1, p2] as never, true), handlers.onReconciled([p1, p2] as never, true)]).toEqual([true, false]);
  expect(during(() => handlers.onStatus("w1:p1", "working", "claude"))).toEqual(["hook-agent w1:p1 claude", "pending.status w1:p1 working", "drain w1:p1", "frame pane-status w1:p1 working", "alert working"]);
  // a resync drains a pane with a newer event too, and gives its gate only the panes without one
  expect(during(() => handlers.onResync([{ ...p1, agent_status: "idle" }, { ...p2, agent_status: "idle" }] as never, new Set(["w1:p2"]), 2222)))
    .toEqual(["pending.baseline w1:p1 done 2222", "drain w1:p1", "drain w1:p2"]);
  expect(during(() => handlers.onPaneMoved("w1:p2", "w1:p3", "idle"))).toEqual(["vacated w1:p2", "frame pane-moved w1:p2 w1:p3"]);
  // one lost holder is told once, however many of its terminals report it
  expect(during(() => { handlers.onHolderLost(); handlers.onHolderLost(); })).toEqual(["frame terminals-lost"]);
  expect(during(() => handlers.onStructureChange())).toEqual(["frame session-changed"]);
  const focus = (handlers as unknown as { onFocus: (paneId: string, passing: boolean) => void }).onFocus;
  expect(during(() => focus("w1:p1", true))).toEqual(["frame session-changed"]);
  expect(during(() => focus("w1:p1", false))).toEqual(["frame session-changed", "frame pane-focused w1:p1", "pending.status w1:p1 idle", "drain w1:p1", "frame pane-status w1:p1 idle", "alert idle"]);
  expect(during(() => handlers.onPaneClosed("w1:p1"))).toEqual(["held w1:p1 pane_not_found", "pending.forget w1:p1", "vacated w1:p1"]);
  expect(during(() => handlers.onPaneEnded("w1:p3"))).toEqual(["held w1:p3 pane_not_found", "pending.forget w1:p3", "vacated w1:p3", "frame pane-exited w1:p3"]);
});
