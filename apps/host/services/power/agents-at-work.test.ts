import { afterEach, expect, it } from "bun:test";
import type { ServerMessage } from "../../../../packages/protocol/protocol.ts";
import { HerdrError } from "../../herdr/channel.ts";
import { agentsAtWork } from "./agents-at-work.ts";

type Row = { pane_id: string; agent_status: "working" | "idle" | "blocked" | "done"; background_tasks?: number; background_wait?: true };
const open: { stop(): void }[] = [];
const until = async (is: () => boolean): Promise<void> => { for (const end = Date.now() + 5_000; !is();) { if (Date.now() > end) throw new Error("It did not come to that"); await Bun.sleep(5); } };
afterEach(() => { for (const one of open.splice(0)) one.stop(); });

function hub(rows: Row[] | Error = [], againMs?: number, knownMs?: number) {
  const at = { rows, reads: 0, waits: undefined as Promise<void> | undefined }, told: number[] = [];
  const agents = agentsAtWork(async () => { at.reads += 1; const { rows } = at; await at.waits; if (rows instanceof Error) throw rows; return { panes: rows as never }; }, (count) => told.push(count), againMs, knownMs);
  open.push(agents);
  return { at, told, agents, says: (pane_id: string, agent_status: Row["agent_status"], more: Partial<Row> = {}) => agents.hear({ type: "pane-status", pane_id, agent_status, ...more } as ServerMessage) };
}

it("counts an agent as at work from the frame that says so, and reads nothing for that", () => {
  const { at, told, says } = hub();
  says("a", "working");
  says("a", "working");
  says("b", "idle", { background_wait: true });
  says("c", "done", { background_tasks: 2 });
  // it waits for its person, however long, or has nothing to do
  says("d", "blocked");
  says("e", "idle");
  expect([told, at.reads]).toEqual([[1, 2, 3], 0]);
});

it("reads the panes where one comes to rest, whose frame does not tell what goes on in its background", async () => {
  const { at, told, says } = hub([{ pane_id: "a", agent_status: "idle", background_tasks: 1 }, { pane_id: "b", agent_status: "idle" }]);
  says("a", "working");
  says("b", "working");
  says("a", "idle");
  says("b", "idle");
  // both come with one change
  expect(at.reads).toBe(0);
  await until(() => told.length === 3);
  expect([told, at.reads]).toEqual([[1, 2, 1], 1]);
});

it("forgets a pane that is gone, and all of them once nobody could read them for long enough", async () => {
  const { at, told, says, agents } = hub([{ pane_id: "b", agent_status: "working" }], undefined, 40);
  says("a", "working");
  agents.hear({ type: "pane-exited", pane_id: "a" });
  agents.hear({ type: "pane-exited", pane_id: "a" });
  expect(told).toEqual([1, 0]);
  await agents.look();
  at.rows = new Error("the runtime is off");
  await agents.look();
  // a busy PC may answer late, and the agent works on
  expect(told).toEqual([1, 0, 1]);
  await until(() => { void agents.look(); return told.length > 3; });
  expect(told).toEqual([1, 0, 1, 0]);
  // whoever speaks is there
  says("c", "working");
  await agents.look();
  expect(told).toEqual([1, 0, 1, 0, 1]);
  agents.hear({ type: "terminals-lost" } as ServerMessage);
  expect(told).toEqual([1, 0, 1, 0, 1, 0]);
});

it("keeps what was known however long herdr answers too late or with what cannot be read, and not where it is gone", async () => {
  for (const gone of ["connect_failed", "closed", "socket_error"]) {
    const { at, told, agents } = hub([{ pane_id: "a", agent_status: "working" }], undefined, 40);
    await agents.look();
    for (const there of ["timeout", "bad_frame"]) {
      at.rows = new HerdrError(there, "It is there");
      for (const end = Date.now() + 100; Date.now() < end;) { await agents.look(); await Bun.sleep(5); }
    }
    expect(told).toEqual([1]);
    at.rows = new HerdrError(gone, "No herdr");
    await until(() => { void agents.look(); return told.length > 1; });
    expect(told).toEqual([1, 0]);
  }
});

it("reads once more where something changed during a reading, and tells nothing after it ended", async () => {
  const { at, told, agents } = hub([{ pane_id: "a", agent_status: "working" }]);
  await Promise.all([agents.look(), agents.look(), agents.look()]);
  expect(at.reads).toBe(2);
  const last = agents.look();
  agents.stop();
  await last;
  agents.hear({ type: "session-changed" });
  expect(told).toEqual([1, 1]);
});

it("misses no reading that is asked for in the very moment one ends", async () => {
  for (let turns = 0; turns < 16; turns += 1) {
    const { at, agents } = hub();
    const first = agents.look();
    for (let n = 0; n < turns; n += 1) await Promise.resolve();
    at.rows = [{ pane_id: "a", agent_status: "working" }];
    const told: number[] = [], before = at.reads;
    await Promise.all([first, agents.look()]);
    told.push(at.reads - before);
    expect([turns, told[0]! >= 1]).toEqual([turns, true]);
  }
});

it("reads again where an agent begins, or a pane ends, while an older answer is on its way", async () => {
  for (const [rows, tells, count] of [[[], { type: "pane-status", pane_id: "a", agent_status: "working" }, 1], [[{ pane_id: "a", agent_status: "working" }], { type: "pane-exited", pane_id: "a" }, 0]] as const) {
    const { at, told, agents } = hub([...rows]), answer = Promise.withResolvers<void>();
    at.waits = answer.promise;
    const look = agents.look();
    await until(() => at.reads === 1);
    // the first answer is from before this
    at.rows = count === 1 ? [{ pane_id: "a", agent_status: "working" }] : [];
    agents.hear(tells as ServerMessage);
    answer.resolve();
    await look;
    expect([at.reads, told.at(-1)]).toEqual([2, count]);
  }
});

it("finds within the next reading what no frame told of: one that began or ended meanwhile, and all again after nobody could say", async () => {
  const { at, told, agents } = hub(new Error("the runtime is off"), 10);
  await agents.look();
  expect(told).toEqual([]);
  at.rows = [{ pane_id: "a", agent_status: "working" }];
  await until(() => told.at(-1) === 1);
  at.rows = [];
  await until(() => told.at(-1) === 0);
  at.rows = [{ pane_id: "b", agent_status: "working" }];
  await until(() => told.at(-1) === 1);
});
