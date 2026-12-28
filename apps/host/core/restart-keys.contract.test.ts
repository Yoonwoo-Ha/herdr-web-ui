/**
 * The SDK sends a write again after a restart of Ovis only where the host takes its key once (packages/sdk/calls.ts). Each
 * such write is taken here by one host, whose answer is lost, and sent again to the next host over the same state folder:
 * it answers with the first one, and nothing is done a second time. No host is stopped in an orderly way: a restart can
 * end it at any moment after it took the write.
 */
import { expect, it } from "bun:test";
import type { TerminalRunParams } from "../../../packages/hc/hc-api.generated.ts";
import { withTempDir } from "../../../packages/protocol/fs-test-helpers.ts";
import { SDK_CALLS } from "../../../packages/sdk/calls.ts";
import { DelegationBook } from "./delegations.ts";
import { MachineJobs, type JobConnection } from "./machine-jobs.ts";
import { NativeTasks } from "./native-tasks.ts";

/** Takes the write on a host of its own over `dir`. `did` is called for each time it is really done. */
type Take = (dir: string, did: () => void) => Promise<unknown>;

const worker = { binding: "b", place: "p", conversation: "c", run: "r" };
const start = { from: "A", agent: "claude", key: "k1", label: "Review", prompt: "Review it" } as const;
const assign = { from: "A", agent: "claude", key: "k1", to: "B", target: "b", prompt: "Review it" } as const;
const report = { outcome: "completed", summary: "done", artifacts: [] } as const;
const task = (input: typeof start | typeof assign): Take => async (dir, did) =>
  new NativeTasks(dir).start("local", input, () => { did(); return new Promise(() => {}); }).id;

const taken: Record<string, Take> = {
  "tasks.start": task(start),
  "tasks.assign": task(assign),
  "tasks.report": async (dir, did) => {
    const tasks = new NativeTasks(dir);
    if (tasks.list().length === 0) {
      const { id } = tasks.start("local", start, () => new Promise(() => {}));
      tasks.attach(id, worker, { id: "d1", from: "A", to: "B", from_agent: "claude", to_agent: "claude", state: "working", created_at: 1, updated_at: 1 } as never, "Review it");
    }
    const [open] = tasks.list();
    if (!open!.report) did();
    return tasks.report(open!.id, "B", worker, report as never).report;
  },
  "jobs.start": async (dir, did) => {
    const connection: JobConnection = { core: "desk", check: () => {}, hc: { call: async (method: string, params: TerminalRunParams) => {
      if (method === "terminal.run") did();
      return { ...params, address: "t1", state: "live", created_ms: 1, cols: 90, rows: 32, screen: "main", identity: "first" };
    } } as never };
    return (await new MachineJobs(dir).start(connection, { key: "k1", argv: ["echo"], cwd: "/tmp" })).id;
  },
};

const keyed = Object.entries(SDK_CALLS).filter(([, call]) => call.repeat === "keyed").map(([name]) => name);

it("has a proof for each write the SDK sends again", () => {
  expect(Object.keys(taken).sort()).toEqual(keyed.sort());
});

it.each(keyed)("takes %s once under its key, also over a restart", (name) => withTempDir("restart-keys-", async (dir) => {
  let done = 0;
  const did = () => { done += 1; };
  const first = await taken[name]!(dir, did);
  expect(await taken[name]!(dir, did)).toEqual(first);
  expect(done).toBe(1);
}));

it("forgets the key of a delegation, which the SDK therefore never sends again", () => {
  const sent: string[] = [];
  const host = () => new DelegationBook({
    waiting: () => false, send: (order) => { sent.push(order.text); return { abort: () => {}, done: new Promise(() => {}), scope: "s" }; },
    publish: () => {}, now: () => 1_000, newId: () => crypto.randomUUID(), running: () => true, successor: async () => null, schedule: () => () => {},
  });
  const send = (book: DelegationBook) => book.delegate({ pane: "A", terminal: "term-A" }, "B", "Review it", "k1", ["B"],
    { from: "claude", to: "claude", status: "idle" }, { binding: "b", terminal: "term-B", agent: "claude", pid: 1, start: 1 });
  const before = host();
  expect(send(before).delegation.id).toBe(send(before).delegation.id);
  expect(sent).toHaveLength(1);
  send(host());
  expect(sent).toHaveLength(2);
  expect(SDK_CALLS["sessions.delegate"].repeat).toBe("never");
});
