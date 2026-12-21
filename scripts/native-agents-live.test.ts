import { expect, it } from "bun:test";
import { readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withTempDir } from "../packages/protocol/fs-test-helpers.ts";
import type { LiveSession, NativeTask } from "../packages/sdk/core.ts";
import { runMatrix, type MatrixPorts } from "./native-agents-live.ts";

const url = "http://127.0.0.1:7421";
const pair = ["--caller", "codex", "--worker", "agy"];
const forbidden = "do-not-print";
const task: NativeTask = {
  id: "id", agent: "agy", from: "source", to: "worker", workspaceId: "w1", state: "done", createdAt: 0, updatedAt: 1,
};

function session(id: string, agent: string): LiveSession {
  return {
    paneId: id, terminalId: id + "-terminal", workspaceId: "w1", tabId: id + "-tab", agent,
    status: "idle", label: null, session: null, targetRefusal: null,
    target: { machineId: "local", paneId: id, binding: forbidden },
  };
}

function fixture(root: string, mode = "") {
  const rows: object[] = [];
  const events: string[] = [];
  let caller = session("source", "codex");
  let worker = session("worker", "agy");
  let cwd = "";
  let sent = false;
  let selected = false;
  let value = "";
  const ports: MatrixPorts = {
    installed: agent => agent !== "claude" || mode !== "missing",
    emit: row => rows.push(row),
    createRoot: () => root,
    connect(origin) {
      events.push("connect");
      if (origin !== url || mode === "bad_host") throw new Error(forbidden);
      return {
        terminals: { list: async () => [] },
        workspaces: { async create(input) {
          events.push("launch");
          selected = false;
          cwd = input!.cwd!;
          const agent = input!.agent!;
          if (mode === "launch_failed") return { workspace_id: "w1", pane_id: "source", agent_started: false };
          if (mode === "all") {
            sent = false;
            caller = session("source", agent.kind);
            worker = session("worker", input?.label?.split(" ").at(-1) ?? "");
          } else expect(agent).toEqual({ kind: "codex" });
          return { workspace_id: "w1", pane_id: "source", agent_started: true };
        }, async createTab(id, input) {
          events.push("prepare");
          expect(id).toBe("w1");
          expect(input!.cwd).toBe(cwd);
          expect(input!.agent).toEqual({ kind: "agy" });
          selected = true;
          return { workspace_id: id, pane_id: mode === "self" ? "source" : "worker", agent_started: mode !== "tab_failed" };
        } },
        sessions: {
          async list() {
            if (mode === "wrong_target") return [{ ...caller, target: { ...caller.target!, paneId: "other" } }];
            if (mode === "ambiguous") return [caller, caller];
            if (mode === "caller_blocked") return [{ ...caller, status: "blocked" }];
            if (!sent && selected) {
              if (mode === "busy") return [caller, { ...worker, status: "working" }];
              if (mode === "duplicate") return [caller, worker, worker];
              if (mode === "unrelated") return [caller, { ...worker, workspaceId: "elsewhere" }];
              return [caller, worker];
            }
            if (!sent) return [caller];
            if (mode === "replaced") return [caller, { ...worker, terminalId: "replacement" }];
            if (mode === "worker_blocked") return [caller, { ...worker, status: "blocked" }];
            if (mode === "unbound_caller") return [{ ...caller, target: null }, worker];
            if (mode === "lost_caller") return [{ ...caller, terminalId: "changed" }, worker];
            if (mode === "lost_worker") return [caller, { ...worker, target: null }];
            return [caller, worker];
          },
          get: id => ({
            async send(message, options) {
              events.push("send");
              expect(message).toContain(selected ? "tasks.assign" : "tasks.start");
              expect(message).not.toContain(forbidden);
              if (selected) expect(message).toContain("pane worker");
              expect(id).toBe("source");
              expect(options?.target).toEqual(caller.target!);
              if (mode === "lost_send") throw new Error(forbidden);
              sent = true;
              const challenge = join(cwd, "challenge.txt");
              const received = join(cwd, "received.txt");
              value = readFileSync(challenge, "utf8").trim();
              if (mode === "link") symlinkSync(challenge, received);
              else writeFileSync(received, mode === "wrong_result" ? "wrong" : value);
              return { ok: true };
            },
          }),
        },
        tasks: { async list() {
          if (mode === "unbound_caller") return [];
          if (!sent) return mode === "dirty" ? [task] : [];
          const result: NativeTask = {
            ...task, agent: worker.agent as NativeTask["agent"], waiting: mode === "waiting", ...(mode === "other_backend" && { backend: "external" }),
            ...(mode === "redirected" && { to: "elsewhere" }),
            ...(mode === "failed" && { state: "failed" }),
            report: { outcome: "completed", summary: mode === "wrong_report" ? "wrong" : value, artifacts: [] },
          };
          return mode === "multiple" ? [result, result] : [result];
        } },
      };
    },
  };
  return { run: (args: string[], endpoint: string | undefined = url) => runMatrix(args, endpoint, ports), rows, events };
}

it("plans all nine ordered handoffs by default and requires both selectors with one explicit live flag", async () => {
  const { run, rows, events } = fixture("unused");
  expect(await run([])).toBe(0);
  const agents = ["claude", "codex", "agy"];
  expect(rows[0]).toMatchObject({ pairsRun: 0, pairs: agents.flatMap(from => agents.map(to => ({ caller: from, worker: to }))) });
  expect(await run(pair)).toBe(0);
  expect(rows[1]).toMatchObject({ pairsRun: 0, pairs: [{ caller: "codex", worker: "agy" }] });
  for (const args of [["--live", "--caller", "codex"], ["--live", "--worker", "agy"], ["--live", ...pair, "--live"],
    ["--live", ...pair, "--worker", "claude"], ["--live", "--caller", "unknown", "--worker", "agy"]]) {
    expect(await run(args)).toBe(2);
  }
  expect(events).toEqual([]);
});

it("reports missing commands for the selected pairs and never connects to an invalid origin", async () => {
  const missing = fixture("unused", "missing");
  expect(await missing.run(["--live"])).toBe(1);
  expect(missing.rows[0]).toMatchObject({ missing: ["claude"], reason: "missing_commands", pairsRun: 0 });
  expect(missing.events).toEqual([]);
  const { run, rows, events } = fixture("unused");
  for (const value of ["", "not a URL", "file://127.0.0.1:7421", "http://127.1:7421", "http://127.0.0.1",
    "http://127.0.0.1:65536", "http://elsewhere:7421", "http://" + forbidden + "@127.0.0.1:7421", url + "/a/..", url + "?" + forbidden, url + "#x"]) {
    expect(await run(["--live", ...pair], value)).toBe(1);
  }
  expect(events).toEqual([]);
  expect(JSON.stringify(rows)).not.toContain(forbidden);
});

it("requires an empty host and stops a full matrix immediately on the first setup failure", () =>
  withTempDir("matrix-stop-", async root => {
    for (const mode of ["bad_host", "dirty", "launch_failed"]) {
      const { run, rows, events } = fixture(root, mode);
      expect(await run(["--live"])).toBe(1);
      expect(events).toEqual(mode === "launch_failed" ? ["connect", "launch"] : ["connect"]);
      expect(rows.at(-1)).toMatchObject({ mode: "summary", passed: 0, skipped: mode === "launch_failed" ? 8 : 9 });
      expect(JSON.stringify(rows)).not.toContain(forbidden);
    }
  }));

it("uses the selected pair only and requires exactly one verified worker, the correct report and caller output", () =>
  withTempDir("matrix-pair-", async root => {
    const { run, rows, events } = fixture(root, "missing");
    expect(await run([...pair, "--live"])).toBe(0);
    expect(events).toEqual(["connect", "launch", "send"]);
    expect(rows.at(-1)).toMatchObject({ mode: "summary", pairsRun: 1, passed: 1, failed: 0, skipped: 0 });
    expect(JSON.stringify(rows)).not.toContain(forbidden);
  }));

it("can exercise the nine ordered pairs without any network, agent or account", () =>
  withTempDir("matrix-all-", async root => {
    const { run, rows, events } = fixture(root, "all");
    expect(await run(["--live"])).toBe(0);
    expect(events).toEqual(["connect", ...Array.from({ length: 9 }, () => ["launch", "send"]).flat()]);
    expect(rows.at(-1)).toMatchObject({ mode: "summary", pairsRun: 9, passed: 9, failed: 0, skipped: 0 });
  }));

it("prepares only ordinary agy tabs and verifies one handoff per pair without a retry", () =>
  withTempDir("matrix-reuse-", async root => {
    const { run, rows, events } = fixture(root, "all");
    expect(await run(["--reuse-agy"])).toBe(0);
    expect(rows[0]).toMatchObject({ reuseAgy: true, pairsRun: 0 });
    expect(events).toEqual([]);
    expect(await run(["--reuse-agy", "--live"])).toBe(0);
    const group = ["launch", "send", "launch", "send", "launch", "prepare", "send"];
    expect(events).toEqual(["connect", ...group, ...group, ...group]);
    expect(rows.at(-1)).toMatchObject({ pairsRun: 9, passed: 9, failed: 0, skipped: 0 });
  }));

it("stops on the wrong selection, a failed launch or a replacement without opening another worker", () =>
  withTempDir("matrix-selection-", async root => {
    for (const mode of ["self", "tab_failed", "busy", "duplicate", "unrelated", "replaced", "redirected"]) {
      const { run, events } = fixture(root, mode);
      expect(await run(["--live", "--reuse-agy", ...pair]), mode).toBe(1);
      expect(events).toEqual(["connect", "launch", "prepare", ...(["replaced", "redirected"].includes(mode) ? ["send"] : [])]);
    }
    const { run, events } = fixture(root);
    expect(await run(["--live", "--reuse-agy", "--reuse-agy"])).toBe(2);
    expect(await run(["--live", "--reuse-agy", "--caller", "agy", "--worker", "codex"])).toBe(2);
    expect(events).toEqual([]);
  }));

it("holds unverified targets and approvals even when a simulated result appears valid", () =>
  withTempDir("matrix-hold-", async root => {
    for (const mode of ["wrong_target", "ambiguous", "caller_blocked", "worker_blocked", "waiting", "lost_caller", "unbound_caller", "lost_worker",
      "lost_send", "wrong_result", "wrong_report", "multiple", "failed", "other_backend", ...(process.platform === "win32" ? [] : ["link"])]) {
      const { run, rows, events } = fixture(root, mode);
      expect(await run(["--live", ...pair]), mode).toBe(1);
      if (["wrong_target", "ambiguous", "caller_blocked"].includes(mode)) expect(events).not.toContain("send");
      expect(rows.at(-1)).toMatchObject({ mode: "summary", pairsRun: 1, passed: 0, failed: 1, skipped: 0 });
      expect(JSON.stringify(rows)).not.toContain(forbidden);
    }
  }));
