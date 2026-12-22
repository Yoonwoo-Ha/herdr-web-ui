import { expect, it } from "bun:test";
import type { PendingMessage } from "../../../packages/protocol/protocol.ts";
import type { TaskOutcome, TaskReceipt } from "../../../packages/protocol/session-turn.ts";
import { connectionData, send, type Client } from "./connections.ts";
import { taskKey, TaskReceipts } from "./task-receipts.ts";

const KEEP_MS = 600_000;

function receipts(limit = 8) {
  let now = 0;
  const clients = new Set<Client>(), scopes = new Map<Client, string>(), told = new Map<Client, TaskReceipt[]>();
  const tasks = new TaskReceipts(clients, (client) => scopes.get(client), () => now, KEEP_MS, limit, () => {}, send);
  const page = (scope: string): Client => {
    const frames: TaskReceipt[] = [];
    const client = { data: connectionData({ deviceId: "device", readOnly: false }), getBufferedAmount: () => 0,
      send: (raw: string) => { frames.push(JSON.parse(raw)); return 1; } } as Client;
    clients.add(client); scopes.set(client, scope); told.set(client, frames);
    return client;
  };
  return {
    tasks, page, scopes,
    states: (client: Client): string[] => told.get(client)!.map((frame) => frame.state),
    asked: (client: Client, id: string): TaskReceipt => { tasks.lookup(client, "p", id); return told.get(client)!.at(-1)!; },
    pass: (ms: number): void => { now += ms; },
  };
}

const key = (id: string): string => taskKey("browser", "p", id);
const turn = (id: string) => {
  const { promise, resolve, reject } = Promise.withResolvers<TaskOutcome>();
  return { task: { id, outcome: promise }, end: resolve, lose: reject };
};
const row = (id: string, state: PendingMessage["state"]): PendingMessage => ({ id, request_id: 1, text: "follow-up", state, created_at: "2026-12-16T00:00:00.000Z" });

it("tells a send's states in order to the page that asked, and none to another browser or a page that lost the right to type", async () => {
  const { tasks, page, scopes, states, asked } = receipts();
  const sender = page("browser"), other = page("another browser"), revoked = page("browser");
  tasks.begin(key("a"), "p", "a");
  for (const client of [sender, other, revoked]) tasks.lookup(client, "p", "a");
  scopes.delete(revoked);
  const codex = turn("turn-1");
  tasks.started(key("a"), codex.task);
  codex.end("finished");
  await codex.task.outcome;
  expect(states(sender)).toEqual(["sent", "accepted", "started", "finished"]);
  expect(asked(sender, "a")).toMatchObject({ pane_id: "p", request_id: "a", turn_id: "turn-1", accepted_at: expect.any(Number), started_at: expect.any(Number), reported_at: expect.any(Number) });
  expect(states(other)).toEqual(["outcome_unknown"]);
  expect(states(revoked)).toEqual(["sent"]);
  expect(asked(revoked, "a")).toEqual({ type: "task-receipt", pane_id: "p", request_id: "a", state: "outcome_unknown" });
});

it("counts the first start and the first end told, and takes an end that never says how as unknown", async () => {
  const { tasks, page, states, asked } = receipts();
  const sender = page("browser");
  tasks.begin(key("a"), "p", "a");
  tasks.lookup(sender, "p", "a");
  const first = turn("turn-1"), again = turn("turn-2");
  tasks.started(key("a"), first.task);
  tasks.started(key("a"), again.task);
  first.end("failed");
  await first.task.outcome;
  again.end("finished");
  await again.task.outcome;
  tasks.report(key("a"), "cancelled");
  expect(states(sender)).toEqual(["sent", "accepted", "started", "failed"]);
  expect(asked(sender, "a")).toMatchObject({ state: "failed", turn_id: "turn-1" });

  tasks.begin(key("b"), "p", "b");
  const lost = turn("turn-3");
  tasks.started(key("b"), lost.task);
  lost.lose(new Error("the agent's server went away"));
  await lost.task.outcome.catch(() => {});
  expect(asked(sender, "b")).toMatchObject({ state: "outcome_unknown", turn_id: "turn-3" });
});

it("ends a queued send as its row does: cancelled when discarded before it went, as the turn it went as, unknown when only typed or unconfirmed", async () => {
  const { tasks, page, asked } = receipts();
  const sender = page("browser");
  for (const id of ["a", "b", "c", "d"]) {
    tasks.begin(key(id), "p", id);
    tasks.accepted(key(id), row(`row-${id}`, "queued"));
  }
  tasks.queue([row("row-b", "queued"), row("row-c", "queued"), row("row-d", "queued")], [{ id: "row-a", outcome: "discarded" }]);
  expect(asked(sender, "a")).toMatchObject({ state: "cancelled", accepted_at: expect.any(Number) });
  expect(asked(sender, "a")).not.toHaveProperty("turn_id");

  const codex = turn("turn-b");
  tasks.dispatched("row-b", codex.task);
  tasks.queue([row("row-c", "queued"), row("row-d", "queued")], [{ id: "row-b", outcome: "sent" }]);
  expect(asked(sender, "b")).toMatchObject({ state: "started", turn_id: "turn-b" });
  codex.end("finished");
  await codex.task.outcome;
  expect(asked(sender, "b")).toMatchObject({ state: "finished", turn_id: "turn-b" });

  tasks.queue([row("row-d", "uncertain")], [{ id: "row-c", outcome: "sent" }]);
  expect(asked(sender, "c")).toMatchObject({ state: "outcome_unknown", accepted_at: expect.any(Number) });
  expect(asked(sender, "d")).toMatchObject({ state: "outcome_unknown", accepted_at: expect.any(Number) });
});

it("keeps the turn of a row whose page left while it was on its way, and calls a row unknown only once its try settled with no turn", async () => {
  const { tasks, page, asked } = receipts();
  const sender = page("browser");
  for (const id of ["a", "b", "c"]) {
    tasks.begin(key(id), "p", id);
    tasks.accepted(key(id), row(`row-${id}`, "queued"));
  }
  tasks.queue([row("row-a", "sending"), row("row-b", "queued"), row("row-c", "queued")]);
  tasks.queue([row("row-a", "uncertain"), row("row-b", "queued"), row("row-c", "queued")]);
  expect(asked(sender, "a").state).toBe("accepted");
  const codex = turn("turn-a");
  tasks.dispatched("row-a", codex.task);
  tasks.queue([row("row-b", "queued"), row("row-c", "queued")], [{ id: "row-a", outcome: "sent" }]);
  tasks.settled("row-a");
  expect(asked(sender, "a")).toMatchObject({ state: "started", turn_id: "turn-a" });
  codex.end("finished");
  await codex.task.outcome;
  expect(asked(sender, "a")).toMatchObject({ state: "finished", turn_id: "turn-a" });

  tasks.queue([row("row-b", "sending"), row("row-c", "queued")]);
  tasks.queue([row("row-b", "uncertain"), row("row-c", "queued")]);
  expect(asked(sender, "b").state).toBe("accepted");
  tasks.settled("row-b");
  expect(asked(sender, "b")).toMatchObject({ state: "outcome_unknown", accepted_at: expect.any(Number) });

  // a held copy its page typed again went with no turn to follow
  tasks.gone("row-c");
  expect(asked(sender, "c")).toMatchObject({ state: "outcome_unknown", accepted_at: expect.any(Number) });
});

it("keeps a send while the PC works on it, and forgets an ended or held one once its window passed or room is needed", () => {
  const { tasks, page, asked, pass } = receipts(3);
  const sender = page("browser");
  tasks.begin(key("running"), "p", "running");
  tasks.started(key("running"), turn("turn-1").task);
  tasks.begin(key("queued"), "p", "queued");
  tasks.accepted(key("queued"), row("row-q", "queued"));
  tasks.begin(key("held"), "p", "held");
  tasks.accepted(key("held"), row("row-h", "held"));
  expect(["running", "queued", "held"].map((id) => tasks.active(key(id)))).toEqual([true, true, false]);
  pass(KEEP_MS);
  expect(["running", "queued", "held"].map((id) => asked(sender, id).state)).toEqual(["started", "accepted", "outcome_unknown"]);

  // a queued row held since is no longer the PC's to send by itself, until it is queued again
  tasks.queue([row("row-q", "held")]);
  expect(tasks.active(key("queued"))).toBe(false);
  tasks.queue([row("row-q", "queued")]);
  expect(tasks.active(key("queued"))).toBe(true);

  tasks.begin(key("refused"), "p", "refused");
  tasks.report(key("refused"), "failed");
  tasks.begin(key("next"), "p", "next");
  expect(["running", "queued", "refused"].map((id) => asked(sender, id).state)).toEqual(["started", "accepted", "outcome_unknown"]);
  tasks.begin(key("last"), "p", "last");
  expect(["running", "queued", "next"].map((id) => asked(sender, id).state)).toEqual(["outcome_unknown", "accepted", "sent"]);
});

it("follows a row that was on its way before its send was answered to the turn it becomes, though its page left", async () => {
  for (const listed of ["sending", "uncertain"] as const) {
    const { tasks, page, states } = receipts();
    const sender = page("browser"), codex = turn("turn-1");
    tasks.begin(key("a"), "p", "a");
    tasks.lookup(sender, "p", "a");
    tasks.queue([row("row-a", listed)]);
    tasks.accepted(key("a"), row("row-a", listed), true);
    tasks.queue([row("row-a", "uncertain")]);
    tasks.dispatched("row-a", codex.task);
    tasks.settled("row-a");
    codex.end("finished");
    await codex.task.outcome;
    expect(states(sender)).toEqual(["sent", "accepted", "started", "finished"]);
  }
});

it("ends a send asked for again under a row whose try is over and left it uncertain", async () => {
  const { tasks, page, states } = receipts();
  const sender = page("browser");
  tasks.begin(key("again"), "p", "again");
  tasks.lookup(sender, "p", "again");
  tasks.accepted(key("again"), row("row-a", "uncertain"), false);
  expect(states(sender)).toEqual(["sent", "accepted", "outcome_unknown"]);
  expect(tasks.active(key("again"))).toBe(false);
});
