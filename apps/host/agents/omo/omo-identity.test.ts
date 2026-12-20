import { expect, it } from "bun:test";
import { withTempDir } from "../../../../packages/protocol/fs-test-helpers.ts";
import { readlinkSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { HerdrPane } from "../../../../packages/protocol/protocol.ts";
import { heldRuntime, omoProcessIdentity, omoSessionFolder, omoTranscriptsOfCwd, selectOmoTranscript } from "./omo.ts";
import { holdSession, writeSession } from "./session.fixture.ts";

const info = (processes: { pid: number; argv?: string[]; cwd?: string }[]) => ({ process_info: { foreground_processes: processes } });
const NEUTRAL = ["/opt/team-ai/bin/run"];

it.skipIf(process.platform !== "linux")("prefers the OS cwd over stale pane directories for a held custom session", () => withTempDir("herdr-omo-proc-cwd-", (rawFolder) => {
  const root = realpathSync(rawFolder);
  const home = join(root, "home");
  const pid = process.pid;
  const cwd = readlinkSync(`/proc/${pid}/cwd`);
  const agentDir = join(root, "agent");
  const dir = join(agentDir, "sessions", omoSessionFolder(cwd));
  holdSession(dir, "held", pid, cwd);
  const written = writeSession(dir, "held", cwd);
  writeSession(dir, "unheld", cwd);
  const pane = { pane_id: "w:p1", cwd: join(root, "stale-pane"), foreground_cwd: join(root, "stale-foreground") } as HerdrPane;
  const infos = new Map([[pane.pane_id, info([{ pid, argv: NEUTRAL }])]]);
  const resolved = omoTranscriptsOfCwd(cwd, [pane], infos, home, () => [`OMO_CODING_AGENT_DIR=${agentDir}`]).get(pane.pane_id);
  expect(resolved?.path).toBe(realpathSync(written));
  expect(resolved?.pending).toBeNull();
}));

it.each(["unreadable", "not written"] as const)("never takes another store's same-id session when the held file is %s", (state) => withTempDir("herdr-omo-scope-", (rawFolder) => {
  const root = realpathSync(rawFolder);
  const home = join(root, "home");
  const cwd = join(root, "project");
  const storeA = join(root, "a", "agent");
  const dirA = join(storeA, "sessions", omoSessionFolder(cwd));
  const dirB = join(home, ".omo", "agent", "sessions", omoSessionFolder(cwd));
  const pid = process.pid;
  holdSession(dirA, "sess-x", pid, cwd);
  if (state === "unreadable") writeFileSync(join(dirA, "2026-10-02T16-47-10-905Z_sess-x.jsonl"), "{");
  writeSession(dirB, "sess-x", cwd);
  const pane = { pane_id: "w:p1", cwd } as HerdrPane;
  const infos = new Map([[pane.pane_id, info([{ pid, argv: NEUTRAL, cwd }, { pid: process.ppid, argv: ["node", "/opt/omo/bin/omo.js"], cwd }])]]);
  const envOf = (pid: number) => pid === process.pid ? [`OMO_CODING_AGENT_DIR=${storeA}`] : ["PATH=/bin"];
  const out = omoTranscriptsOfCwd(cwd, [pane], infos, home, envOf).get(pane.pane_id);
  expect(out?.path).toBeNull();
  expect(out?.pending).toBe(state === "unreadable" ? null : "sess-x");
}));

it("binds a structured claim to its store and a legacy string claim to none", () => {
  const a = { path: "/a/s.jsonl", id: "same", createdAt: 100, store: "/store-a" };
  const b = { path: "/b/s.jsonl", id: "same", createdAt: 100, store: "/store-b" };
  const runtime = { paneId: "p", startedAt: 10, paths: [] as string[], ids: [] as string[] };
  const scoped = heldRuntime(runtime, [{ id: "same", store: "/store-b" }], [a, b]);
  expect(selectOmoTranscript("p", [a, b], [scoped])).toBe("/b/s.jsonl");
  expect(selectOmoTranscript("p", [a], [heldRuntime(runtime, [{ id: "same", store: "/store-b" }], [a])])).toBeNull();
  // a claim whose file is gone still binds: it never resolves to another store's file
  expect(selectOmoTranscript("p", [a], [heldRuntime(runtime, [{ id: "same", store: "/store-b" }], [a, b])])).toBeNull();
  const unscoped = heldRuntime(runtime, ["same"], [a]);
  expect(selectOmoTranscript("p", [a], [unscoped])).toBe("/a/s.jsonl");
});

it("fails closed when one pane holds two different sessions", () => withTempDir("herdr-omo-ambiguous-", (rawFolder) => {
  const root = realpathSync(rawFolder);
  const home = join(root, "home");
  const cwd = join(root, "project");
  const storeA = join(root, "a", "agent");
  const dirA = join(storeA, "sessions", omoSessionFolder(cwd));
  const pid = process.pid;
  holdSession(dirA, "sess-1", pid, cwd);
  holdSession(dirA, "sess-2", pid, cwd);
  writeSession(dirA, "sess-1", cwd);
  writeSession(dirA, "sess-2", cwd);
  const pane = { pane_id: "w:p1", cwd } as HerdrPane;
  const infos = new Map([[pane.pane_id, info([{ pid, argv: NEUTRAL, cwd }])]]);
  const out = omoTranscriptsOfCwd(cwd, [pane], infos, home, () => [`OMO_CODING_AGENT_DIR=${storeA}`]).get(pane.pane_id);
  expect(out?.path).toBeNull();
  expect(out?.pending).toBeNull();
}));

it.each(["shared", "moved", "ambiguous peer"] as const)("rejects two claims to one session file with %s ownership", (mode) => withTempDir("herdr-omo-conflict-", (rawFolder) => {
  const root = realpathSync(rawFolder);
  const home = join(root, "home");
  const cwd = join(root, "project");
  const store = join(root, "agent");
  const dir = join(store, "sessions", omoSessionFolder(cwd));
  const first = { pane_id: "w:p1", cwd: mode === "moved" ? join(root, "earlier") : cwd } as HerdrPane;
  const second = { pane_id: "w:p2", cwd } as HerdrPane;
  const argv = mode === "shared" ? ["/opt/team-ai/run"] : NEUTRAL;
  const infos = new Map([
    [first.pane_id, info([{ pid: process.pid, argv, cwd }])],
    [second.pane_id, info([{ pid: process.ppid, argv, cwd }])],
  ]);
  holdSession(dir, "shared", process.pid, cwd);
  const path = writeSession(dir, "shared", cwd);
  const read = () => omoTranscriptsOfCwd(cwd, [first, second], infos, home, () => [`OMO_CODING_AGENT_DIR=${store}`]);
  // Establish the unique owner before the second holder makes the result ambiguous.
  expect(read().get(first.pane_id)?.path).toBe(realpathSync(path));
  holdSession(dir, "shared", process.ppid, cwd);
  if (mode === "ambiguous peer") {
    holdSession(dir, "other", process.ppid, cwd);
    writeSession(dir, "other", cwd);
  }
  const out = read();
  expect(out.get(first.pane_id)?.path).toBeNull();
  expect(out.get(second.pane_id)?.path).toBeNull();
}));

it("rejects a holder the pane's cwd names when the process runs elsewhere", () => withTempDir("herdr-omo-cwd-win-", (rawFolder) => {
  const root = realpathSync(rawFolder);
  const home = join(root, "home");
  const cwd = join(root, "project");
  const other = join(root, "other");
  const storeA = join(root, "a", "agent");
  const dirA = join(storeA, "sessions", omoSessionFolder(cwd));
  const pid = process.pid;
  const env = [`OMO_CODING_AGENT_DIR=${storeA}`];
  holdSession(dirA, "stale", pid, cwd);
  expect(omoProcessIdentity({ pid, argv: NEUTRAL, cwd: other }, cwd, home, () => env)).toBeNull();
  holdSession(join(storeA, "sessions", omoSessionFolder(other)), "moved", pid, other);
  expect(omoProcessIdentity({ pid, argv: NEUTRAL, cwd: other }, cwd, home, () => env))
    .toEqual({ agentDir: storeA, heldIds: ["moved"], custom: true, held: true });
}));

it("binds the folder a moved process runs in and resolves the session it holds there", () => withTempDir("herdr-omo-moved-", (rawFolder) => {
  const root = realpathSync(rawFolder);
  const home = join(root, "home");
  const cwd = join(root, "project");
  const other = join(root, "other");
  const storeA = join(root, "a", "agent");
  const dirOther = join(storeA, "sessions", omoSessionFolder(other));
  const pid = process.pid;
  holdSession(dirOther, "moved", pid, other);
  const file = writeSession(dirOther, "moved", other);
  const env = () => [`OMO_CODING_AGENT_DIR=${storeA}`];
  const pane = { pane_id: "w:p1", cwd } as HerdrPane;
  const infos = new Map([[pane.pane_id, info([{ pid, argv: NEUTRAL, cwd: other }])]]);
  expect(omoTranscriptsOfCwd(other, [pane], infos, home, env).get(pane.pane_id)?.path).toBe(realpathSync(file));
  expect(omoTranscriptsOfCwd(cwd, [pane], infos, home, env).has(pane.pane_id)).toBeFalse();
  const moved = { pane_id: "w:p1", cwd, foreground_cwd: other } as HerdrPane;
  const processCwd = new Map([[moved.pane_id, info([{ pid, argv: NEUTRAL, cwd: other }])]]);
  expect(omoTranscriptsOfCwd(other, [moved], processCwd, home, env).get(moved.pane_id)?.path).toBe(realpathSync(file));
}));
