import { afterEach, expect, it } from "bun:test";
import { copyFileSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { heldToPiLookup, piRecord } from "./pi-lookup.fake.ts";
import type { PiTranscriptOptions } from "./pi.ts";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

// The shared stand-in refuses what piTranscriptPath refuses for a confirmed write check, so tests built on it cannot pass
// on a state production would hold.
function lookup(change: string) {
  const real = mkdtempSync(join(tmpdir(), "pi-fake-"));
  const linked = `${real}-alias`;
  symlinkSync(real, linked);
  roots.push(real, linked);
  const path = join(linked, "session.jsonl");
  writeFileSync(path, "{}\n");
  const report = { agent: "pi", source: "herdr:pi", kind: "path", value: change === "report names another file" ? `${path}.other` : path };
  const appears = change === "a matching report appears" || change === "another agent's report appears";
  const record = piRecord("p", { agent_session: appears ? null : report });
  if (change === "the file is gone") unlinkSync(path);
  const options: PiTranscriptOptions = {
    confirmExtensionSession: true, requireBranch: true, agent: record,
    processes: change === "no Pi in front at first" ? [{ pid: 3, argv: ["bash"] }]
      : change === "two Pis in front at first" ? [{ pid: 1, argv: ["pi"] }, { pid: 2, argv: ["pi"] }] : [{ pid: 1, argv: ["pi"] }],
    agentAfter: async () => {
      if (change === "the file is replaced meanwhile") { copyFileSync(path, `${path}.copy`); renameSync(`${path}.copy`, path); }
      if (change === "the file is deleted meanwhile") unlinkSync(path);
      return change === "no record after" ? null
        : change === "terminal after" ? { ...record, terminal_id: "q" }
        : change === "report after" ? { ...record, agent_session: { ...report, value: `${path}.other` } }
        : change === "another agent's report appears" ? { ...record, agent_session: { ...report, agent: "claude" } }
        : change === "a matching report appears" ? { ...record, agent_session: report } : record;
    },
    processesAfter: async () => change === "Pi left the front" ? [{ pid: 2, argv: ["bash"] }]
      : change === "another Pi in front" ? [{ pid: 2, argv: ["pi"] }]
      : change === "two Pis in front" ? [{ pid: 1, argv: ["pi"] }, { pid: 2, argv: ["pi"] }] : [{ pid: 1, argv: ["pi"] }],
  };
  const leaf = change === "empty leaf" ? " " : "A";
  return { path, real, found: heldToPiLookup(options, async () => record, { path, agentDir: null, identity: "1:1", selection: { generation: "g", leaf } }) };
}

it.each(["no record after", "terminal after", "report after", "Pi left the front", "another Pi in front", "two Pis in front", "empty leaf",
  "report names another file", "the file is gone", "the file is replaced meanwhile", "the file is deleted meanwhile", "another agent's report appears",
  "no Pi in front at first", "two Pis in front at first"])(
  "the Pi lookup fake refuses a confirmed lookup when %s", async change => {
    expect(await lookup(change).found).toBeNull();
  },
);

// T10: the fake reads the processes in front the way production does (processInfo first), tells its round's record even
// when the round then fails, and names the file as Pi wrote it.
it.each([
  ["no Pi in processInfo", [{ pid: 3, argv: ["bash"] }]],
  ["two Pis in processInfo", [{ pid: 1, argv: ["pi"] }, { pid: 2, argv: ["pi"] }]],
] as const)("the Pi lookup fake refuses a confirmed lookup when %s, also beside one Pi in processes", async (_case, front) => {
  const { path } = lookup("stable");
  const record = piRecord("p", { agent_session: { agent: "pi", source: "herdr:pi", kind: "path", value: path } });
  expect(await heldToPiLookup({ confirmExtensionSession: true, requireBranch: true, agent: record, agentAfter: async () => record,
    processInfo: { shell_pid: 0, foreground_processes: [...front] }, processes: [{ pid: 1, argv: ["pi"] }] },
  async () => record, { path, agentDir: null, identity: "1:1", selection: { generation: "g", leaf: "A" } })).toBeNull();
});

// as production does: the first record is told also when nothing is found, and a process in front without its argv is
// told by argvOf
it("the Pi lookup fake tells the first record when nothing is found, and counts a Pi only argvOf names", async () => {
  const { path } = lookup("stable");
  const record = piRecord("p", { agent_session: { agent: "pi", source: "herdr:pi", kind: "path", value: path } });
  const told: unknown[] = [];
  expect(await heldToPiLookup({ agent: record, onAgent: agent => { told.push(agent); } }, async () => record, null)).toBeNull();
  expect(told).toEqual([record]);
  expect(await heldToPiLookup({ confirmExtensionSession: true, requireBranch: true, agent: record, agentAfter: async () => record,
    processInfo: { shell_pid: 0, foreground_processes: [{ pid: 1, argv: ["pi"] }, { pid: 2 }] }, argvOf: () => ["pi"] },
  async () => record, { path, agentDir: null, identity: "1:1", selection: { generation: "g", leaf: "A" } })).toBeNull();
});

// Q5: the foreground read again counts a Pi argvOf names, as production does: a second one refuses, one alone passes
it.each([
  ["a second Pi only argvOf names", [{ pid: 1, argv: ["pi"] }, { pid: 2 }], null],
  ["the one Pi, named only by argvOf", [{ pid: 1 }], "found"],
] as const)("the Pi lookup fake reads the processes in front again with argvOf (%s)", async (_case, after, expected) => {
  const { path } = lookup("stable");
  const record = piRecord("p", { agent_session: { agent: "pi", source: "herdr:pi", kind: "path", value: path } });
  const found = await heldToPiLookup({ confirmExtensionSession: true, requireBranch: true, agent: record, agentAfter: async () => record,
    processInfo: { shell_pid: 0, foreground_processes: [{ pid: 1 }] }, argvOf: () => ["pi"], processesAfter: async () => [...after] },
  async () => record, { path, agentDir: null, identity: "1:1", selection: { generation: "g", leaf: "A" } });
  expect(found === null ? null : "found").toBe(expected);
});

it("the Pi lookup fake tells its round's record when the round then fails, and names the file as written", async () => {
  const { path } = lookup("stable");
  const record = piRecord("p", { agent_session: { agent: "pi", source: "herdr:pi", kind: "path", value: path } });
  const told: unknown[] = [];
  let rounds = 0;
  const options = (after: typeof record): PiTranscriptOptions => ({ confirmExtensionSession: true, requireBranch: true, agent: record,
    agentAfter: async () => after, onAgent: agent => { told.push(agent); }, onRound: () => { rounds++; } } as PiTranscriptOptions);
  const found = { path, agentDir: null, identity: "1:1", selection: { generation: "g", leaf: "A" } };
  expect(await heldToPiLookup(options({ ...record, terminal_id: "q" }), async () => record, found)).toBeNull();
  expect([told.length, rounds]).toEqual([2, 1]);
  expect(await heldToPiLookup(options(record), async () => record, found)).toMatchObject({ named: path });
});

it.each(["stable", "a matching report appears"])("the Pi lookup fake returns the file it authorized, symlinks resolved (%s)", async change => {
  const { found, real } = lookup(change);
  expect(await found).toMatchObject({ path: join(realpathSync(real), "session.jsonl") });
});
