import { afterAll, describe, expect, it, mock } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempFolders } from "../packages/protocol/fs-test-helpers.ts";
import { OvisError, type LiveSession, type NativeTask, type TaskAgent } from "../packages/sdk/core.ts";
import { withTerminalCommand } from "../apps/host/herdr-core/terminal-env.ts";
import { codexOptIns, folderProblem, hostEnv, neverAsks, signInGap, startRuntime } from "./native-matrix-host.ts";
import { planCells, runTaskMatrix, SCENARIOS, type MatrixClient, type MatrixHost, type Runtime, type TaskMatrixPorts } from "./native-matrix.ts";

const folder = tempFolders("matrix-");
afterAll(folder.removeAll);
/** Lets a cell's own time limit pass between two of its reads. */
const poll = () => Bun.sleep(1);
const SECRET = "do-not-print";

interface Pane { id: string; workspace: string; agent: TaskAgent | null }
interface Row { mode: string; agent?: string; scenario?: string; runtime?: string; result?: string; ok?: boolean | null; state?: string | null; reason?: string; [key: string]: unknown }

/** A host whose workers do what their prompt asks, except for the one fault a test names. */
function fakeHost(events: string[], fault: string): MatrixHost {
  const panes: Pane[] = [];
  const tasks: NativeTask[] = [];
  const keys = new Map<string, string>();
  const prompts = new Map<string, string>();
  const uploads = new Map<string, string>();
  const remembered = new Map<string, string>();
  let made = 0;
  let restarted = false;
  let closedTab: string | undefined;
  const update = (id: string, patch: Partial<NativeTask>): NativeTask => {
    const at = tasks.findIndex(task => task.id === id);
    if (at < 0) throw new OvisError({ kind: "not_found", code: "task_missing", message: SECRET });
    return tasks[at] = { ...tasks[at]!, ...patch };
  };
  const pane = (workspace: string, agent: TaskAgent | null) => {
    const row = { id: "p" + ++made, workspace, agent };
    panes.push(row);
    return row;
  };
  const scratch = join(folder(), fault === "spaced" ? "Test User" : "home");
  mkdirSync(scratch);
  /** The worker's turn. */
  const act = (id: string): NativeTask => {
    const task = update(id, {});
    const prompt = prompts.get(id)!;
    if (task.state !== "opening" && task.state !== "working") return task;
    if (fault === "trust") return update(id, { state: "needs_terminal", reason: "task_folder_trust" });
    if (fault === "held") return update(id, { state: "sent", delegationId: "d-" + id, waiting: true, reason: "codex_target_off" });
    if (fault === "slow_start") return update(id, { state: "needs_terminal", reason: "task_target_unconfirmed" });
    if (fault === "secret") return update(id, { state: "needs_terminal", reason: "Bearer " + SECRET });
    const live = { state: "working" as const, delegationId: "d-" + id };
    if (fault === "silent") return update(id, live);
    const command = /touch '([^']+)'/.exec(prompt)?.[1];
    if (command) {
      if (fault !== "no_question") return update(id, { ...live, waiting: true });
      writeFileSync(command, "");
      return update(id, { ...live, state: "done" });
    }
    if (prompt.includes("whole numbers")) return update(id, fault === "quick" ? { ...live, state: "done" } : live);
    if (fault === "asks") return update(id, { ...live, waiting: true });
    const report = (summary: string, outcome: "completed" | "blocked" | "failed" = "completed") =>
      update(id, { ...live, state: "done", report: { outcome, summary: fault === "wrong_report" ? "other" : summary, artifacts: [] } });
    const kept = /Remember the code (\S+)/.exec(prompt)?.[1];
    if (kept) { remembered.set(task.to!, kept); return report("kept", fault === "first_failed" ? "failed" : "completed"); }
    if (prompt.includes("previous request")) return report(fault === "forgot" ? "I do not know" : remembered.get(task.to!)!);
    const code = /exactly this summary: (\S+)/.exec(prompt)![1]!;
    const base64 = /"base64":"([^"]+)"/.exec(prompt)?.[1];
    if (!base64) return report(code);
    uploads.set(id, base64);
    const bytes = Buffer.from(base64, "base64");
    const done = report(code, "blocked");
    return update(id, { report: { ...done.report!, artifacts: ["matrix.txt"],
      uploads: [{ path: "matrix.txt", bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") }] } });
  };
  const begin = (input: { from: string; key: string; agent: TaskAgent; prompt: string; to?: string }): NativeTask => {
    const known = keys.get(input.key);
    if (known && fault !== "replays") return update(known, {});
    const from = panes.find(row => row.id === input.from)!;
    const to = input.to ?? pane(from.workspace, input.agent).id;
    const id = crypto.randomUUID();
    tasks.push({ id, from: input.from, to, agent: input.agent, workspaceId: from.workspace, state: "opening", createdAt: 1, updatedAt: 1 });
    keys.set(input.key, id);
    prompts.set(id, input.prompt);
    return update(id, {});
  };
  const client: MatrixClient = {
    terminals: { list: async () => {
      if (fault === "dirty") return [{ pane_id: "theirs", workspace_id: "theirs" }] as never;
      return panes.filter(row => row.id !== closedTab).map(row => ({ pane_id: row.id, workspace_id: row.workspace })) as never;
    } },
    workspaces: {
      async create(options) {
        expect(options).toMatchObject({ agent: null });
        const workspace = "w" + ++made;
        events.push("create " + workspace);
        return { workspace_id: workspace, pane_id: pane(workspace, null).id, agent_started: false };
      },
      async createTab(workspace, options) {
        expect(Object.keys(options!.agent!)).toEqual(["kind"]);
        const opened = pane(workspace, options!.agent!.kind as TaskAgent);
        return { workspace_id: workspace, pane_id: opened.id, agent_started: true } as never;
      },
      async close(workspace) {
        events.push("close " + workspace);
        if (fault === "close_fails") throw new Error(SECRET);
        for (const row of panes.filter(item => item.workspace === workspace)) panes.splice(panes.indexOf(row), 1);
        return { ok: true };
      },
    },
    sessions: {
      list: async () => panes.filter(row => row.agent).map((row): LiveSession => ({
        paneId: row.id, terminalId: "t-" + row.id, workspaceId: row.workspace, tabId: row.id, agent: row.agent, label: null, session: null, targetRefusal: null,
        status: fault === "blocked" ? "blocked" : "idle", target: { machineId: "local", paneId: row.id, binding: SECRET },
      })),
      get: id => ({
        async read() {
          if (fault.startsWith("unread")) throw new Error(SECRET);
          const text = prompts.get(tasks.find(task => task.to === id)!.id)!;
          const turn = { role: "user" as const, ts: null, parts: [{ kind: "text" as const, text }] };
          return { source: fault === "screen_only" ? "scrollback" : "codex-transcript", turns: fault === "sent_twice" ? [turn, turn] : [turn] };
        },
        async prompt() {
          if (fault === "card_error") throw new OvisError({ kind: "internal", code: "unavailable", message: SECRET });
          const command = /touch '[^']+'/.exec(prompts.get(tasks.find(task => task.to === id)!.id)!)?.[0] ?? "";
          // a task that needs the terminal was never delivered, so no card can be about its command
          if (fault === "no_card" || fault === "held" || tasks.find(task => task.to === id)!.state === "needs_terminal") return { prompt: null };
          // the terminal wraps the path inside its box
          const body = fault === "other_card" || fault === "blind_card" ? "Which colour?" : "Command: $ " + command.replace("approval-", "appro │\n│ val-");
          return { prompt: { id: "c", agent: "codex", kind: "approval", title: "Permission required", question: "Run it?", body, options: [],
            multi_select: false, custom_option_index: null, ...(fault === "blind_card" && { fallback: true as const }) } };
        },
      }),
      async delegations() {
        if (fault === "unread_all") throw new Error(SECRET);
        if (!restarted) throw new Error("only a restarted host's record is a proof");
        return fault === "unread_resent" ? [{ id: "again", from: "other", from_agent: null, to: tasks.at(-1)!.to!, to_agent: null, summary: SECRET, state: "sent", created_at: 1, updated_at: 1 }] : [];
      },
    },
    tasks: {
      async start(input) {
        events.push("start " + input.key);
        if (fault === "lost_start") throw new OvisError({ kind: "outcome_unknown", code: "unreachable", message: SECRET });
        return begin(input);
      },
      async assign(input) { events.push("assign " + input.key); return begin(input); },
      list: async () => [...tasks],
      read: async id => act(id),
      wait: async (id, options) => { options?.signal?.throwIfAborted(); return act(id); },
      async cancel(id, { by }) {
        const task = update(id, {});
        expect(by).toBe(task.from);
        if (task.state === "opening" && fault.startsWith("early")) {
          if (fault === "early_worker_gone") closedTab = task.to;
          return update(id, { state: fault === "early_failed" ? "failed" : "released", ...(fault !== "early_no_record" && { delegationId: "d-" + id }) });
        }
        return update(id, { state: task.state === "opening" ? "cancelled" : fault === "cancel_lies" ? "cancelled" : "released" });
      },
      artifact: async (id, path) => ({ path, base64: fault === "wrong_artifact" ? "b2sK" : uploads.get(id)! }),
      report: async () => { throw new Error("the runner never reports for a worker"); },
    },
  };
  return {
    client, folder: "/work", scratch, runtime: async () => fault === "wrong_runtime" ? "other" : undefined,
    async restart() {
      events.push("restart");
      restarted = true;
      for (const task of tasks) if (["opening", "working"].includes(task.state)) update(task.id, { state: "unknown", reason: fault === "restart_lies" ? "done" : "host_restarted" });
    },
    async close() { events.push("close host"); return fault === "leaves" ? "kept folder" : null; },
  };
}

async function matrix(args: string[], fault = "", options: Partial<TaskMatrixPorts> & { stop?: AbortController } = {}) {
  const { stop = new AbortController(), ...ports } = options;
  const rows: Row[] = [];
  const events: string[] = [];
  let waits = 0;
  const code = await runTaskMatrix(args, {
    gap: async () => null, neverAsks: () => false, folderProblem: () => null, runtimeInstalled: () => true,
    pause: async () => { if (++waits > 200) throw new Error("too many waits"); },
    open: async (runtime: Runtime) => {
      events.push("open " + runtime);
      if (fault === "no_host") throw new Error(SECRET);
      const host = fakeHost(events, fault);
      return { ...host, runtime: async signal => await host.runtime(signal) ?? runtime };
    },
    emit: row => rows.push(row as Row),
    ...ports,
  }, stop.signal);
  expect(JSON.stringify(rows)).not.toContain(SECRET);
  return { code, rows, events, cells: rows.filter(row => row.mode === "cell"), summary: rows.at(-1)! };
}
const one = (scenario: string, agent = "codex", runtime = "herdr") => ["--live", "--agent", agent, "--scenario", scenario, "--runtime", runtime];

describe("the plan", () => {
  it("is 48 cells by default, opens nothing without --live and takes any subset once", async () => {
    const all = await matrix([]);
    expect([all.code, all.events, all.cells]).toEqual([0, [], []]);
    expect(all.rows).toEqual([expect.objectContaining({ mode: "preflight", cells: 48, cellsRun: 0 })]);
    expect(planCells(["--scenario", "cancel,start", "--agent", "pi,agy", "--runtime", "herdr-core"])?.cells).toEqual([
      { agent: "agy", scenario: "start", runtime: "herdr-core" }, { agent: "agy", scenario: "cancel", runtime: "herdr-core" },
      { agent: "pi", scenario: "start", runtime: "herdr-core" }, { agent: "pi", scenario: "cancel", runtime: "herdr-core" }]);
    for (const args of [["--agent"], ["--agent", "gemini"], ["--agent", "pi,pi"], ["--agent", ""], ["--live", "--live"],
      ["--agent", "pi", "--agent", "agy"], ["--runtime", "hc"], ["--yolo"], ["pi"]]) {
      const refused = await matrix(["--live", ...args]);
      expect([refused.code, refused.events]).toEqual([2, []]);
    }
  });

  it("opens nothing when the workers' folder is refused", async () => {
    const { code, rows, events } = await matrix(["--live"], "", { folderProblem: () => "folder_not_empty" });
    expect([code, rows.length, rows[0]!.reason, events]).toEqual([1, 1, "folder_not_empty", []]);
  });
});

describe("a live run", () => {
  it("passes all 48 cells, each in a workspace of its own that it closes, and closes each host", async () => {
    const { code, cells, summary, events } = await matrix(["--live"]);
    expect(cells.filter(cell => !cell.ok)).toEqual([]);
    expect([code, cells.length, summary["passed"], summary["skipped"]]).toEqual([0, 48, 48, 0]);
    expect(new Set(cells.map(cell => [cell.agent, cell.scenario, cell.runtime].join())).size).toBe(48);
    const names = (word: string) => events.filter(event => event.startsWith(word + " w"));
    expect(names("close").map(name => name.slice(6))).toEqual(names("create").map(name => name.slice(7)));
    expect(events.filter(event => /^(open|close host)/.test(event))).toEqual(["open herdr", "close host", "open herdr-core", "close host"]);
    expect(summary["table"]).toMatchObject({ "herdr-core": { pi: { restart: "pass" } } });
    const last = (scenario: string) => cells.find(cell => cell.scenario === scenario);
    expect(last("cancel")).toMatchObject({ state: "released", before: "cancelled", after: "released" });
    expect(last("restart")).toMatchObject({ state: "unknown", proof: "conversation" });
    expect(last("approval")).toMatchObject({ state: "waiting", ok: true });
    expect(typeof last("start")!["durationMs"]).toBe("number");
  });

  it("names each broken promise and still runs the cells after it", async () => {
    const cases: [scenario: string, fault: string, reason: string][] = [
      ["start", "wrong_report", "wrong_report"], ["start", "asks", "waiting_for_person"], ["start", "trust", "task_folder_trust"],
      ["assign", "forgot", "conversation_lost"], ["assign", "blocked", "waiting_for_person"], ["assign", "first_failed", "wrong_first_report"],
      ["approval", "other_card", "other_question"], ["approval", "trust", "task_folder_trust"], ["approval", "slow_start", "task_target_unconfirmed"],
      // a task held before its prompt went: the cell gives the host's own reason, and at once
      ...["start", "approval", "report", "cancel", "restart"].map((scenario): [string, string, string] => [scenario, "held", "codex_target_off"]),
      ["report", "wrong_artifact", "wrong_artifact"], ["cancel", "cancel_lies", "wrong_state_after_delivery"], ["cancel", "quick", "task_done"],
      ["restart", "restart_lies", "wrong_state_after_restart"], ["restart", "replays", "replayed"], ["restart", "sent_twice", "replayed"], ["restart", "unread_resent", "replayed"],
    ];
    const results = await Promise.all(cases.map(async ([scenario, fault]) => (await matrix(one(scenario, "codex,agy"), fault))));
    expect(results.map(({ code, cells }) => [code, cells.length, cells[0]!.reason, cells[1]!.reason])).toEqual(cases.map(([, , reason]) => [1, 2, reason, reason]));
  });

  it("passes an approval only on a card about the command itself, and says when it could read none", async () => {
    expect((await matrix(one("approval"))).cells[0]).toMatchObject({ result: "pass", state: "waiting" });
    for (const fault of ["no_card", "blind_card", "card_error"]) {
      const { code, cells, summary } = await matrix(one("approval"), fault);
      expect([fault, code, summary["unproven"]]).toEqual([fault, 1, 1]);
      expect(cells[0]).toMatchObject({ result: "unproven", ok: null, reason: "card_unreadable", state: "waiting" });
    }
  });

  it("finds the command on its card when the path holds a space", async () => {
    expect((await matrix(one("approval"), "spaced")).cells[0]).toMatchObject({ result: "pass", state: "waiting" });
  });

  it("takes a prompt that went before the first cancel as unproven, and any other early state as a defect", async () => {
    const early = async (fault: string) => (await matrix(one("cancel"), fault)).cells[0];
    expect(await Promise.all(["early_sent", "early_no_record", "early_failed", "early_worker_gone"].map(early))).toEqual([
      expect.objectContaining({ result: "unproven", ok: null, reason: "cancel_before_delivery_not_reached", before: "released", after: "released" }),
      expect.objectContaining({ result: "fail", reason: "wrong_state_before_delivery", before: "released" }),
      expect.objectContaining({ result: "fail", reason: "wrong_state_before_delivery", before: "failed" }),
      expect.objectContaining({ result: "fail", reason: "cancel_closed_tab", before: "released" })]);
  });

  it("calls approval unsupported for an agent that never asks, by its settings or by what it did", async () => {
    const known = await matrix(one("approval,start"), "", { neverAsks: () => true });
    expect(known.cells.map(cell => [cell.scenario, cell.result, cell.reason])).toEqual([["approval", "unsupported", "approvals_never_asked"], ["start", "pass", undefined]]);
    expect(known.events.filter(event => event.startsWith("start "))).toHaveLength(1);
    const seen = await matrix(one("approval"), "no_question");
    expect([seen.code, seen.cells[0]]).toEqual([0, expect.objectContaining({ result: "unsupported", reason: "approvals_never_asked" })]);
  });

  it("proves a restart by the saved conversation or by the host's own record, and never passes on neither", async () => {
    const proof = async (fault: string) => (await matrix(one("restart"), fault)).cells[0];
    expect(await Promise.all(["", "screen_only", "unread", "unread_all"].map(proof))).toEqual([
      expect.objectContaining({ result: "pass", proof: "conversation" }), expect.objectContaining({ result: "pass", proof: "delegations" }),
      expect.objectContaining({ result: "pass", proof: "delegations" }), expect.objectContaining({ result: "unproven", ok: null, reason: "replay_unproven" })]);
  });

  it("tells a host's reason only when it is a plain code word", async () => {
    // matrix() itself checks that no row holds the secret
    const cells = await Promise.all(["start", "approval", "cancel"].map(async scenario => (await matrix(one(scenario), "secret")).cells[0]!.reason));
    expect(cells).toEqual(["needs_terminal", "needs_terminal", "needs_terminal"]);
  });

  it("tells a silent hang apart from other timeouts", async () => {
    const hang = async (scenario: string) => (await matrix(one(scenario), "silent", { cellMs: 30, pause: poll })).cells[0];
    expect(await Promise.all(["approval", "start"].map(hang))).toEqual([
      expect.objectContaining({ reason: "silent_hang", state: "working", ok: false }), expect.objectContaining({ reason: "timeout", state: "working", ok: false })]);
  });

  it("never sends an unconfirmed start again and goes on to the next cell", async () => {
    const { cells, events } = await matrix(one("start,report"), "lost_start");
    expect(cells.map(cell => cell.reason)).toEqual(["start_unconfirmed", "start_unconfirmed"]);
    const starts = events.filter(event => event.startsWith("start "));
    expect([starts.length, new Set(starts).size]).toEqual([2, 2]);
  });

  it("keeps an agent this PC cannot run apart from a failure and a pass", async () => {
    for (const why of ["not_signed_in", "agent_too_old", "missing_command", "pi_extension_missing"]) {
      const { code, cells, events, summary } = await matrix(one("start", "codex,pi"), "", { gap: async agent => agent === "pi" ? why : null });
      expect(cells.find(cell => cell.agent === "pi")).toMatchObject({ result: "unsupported", ok: null, reason: why });
      expect([code, summary["passed"], summary["failed"], summary["unsupported"]]).toEqual([0, 1, 0, 1]);
      expect(events.filter(event => event.startsWith("start "))).toHaveLength(1);
    }
  });

  it("fails only the cells whose runtime or host is missing, and starts nothing on a host that is in use", async () => {
    const runtime = await matrix(one("start", "codex", "herdr,herdr-core"), "", { runtimeInstalled: name => name === "herdr-core" });
    expect(runtime.cells.map(cell => cell.reason ?? "pass")).toEqual(["missing_runtime", "pass"]);
    for (const [fault, reason] of [["no_host", "host_unavailable"], ["dirty", "host_not_empty"], ["wrong_runtime", "wrong_runtime"]] as const) {
      const { code, cells, events } = await matrix(one("start,cancel"), fault);
      expect([code, cells.map(cell => cell.reason)]).toEqual([1, [reason, reason]]);
      expect(events).toEqual(fault === "no_host" ? ["open herdr"] : ["open herdr", "close host"]);
    }
  });

  it("fails a cell whose workspace stays open and a run whose host does", async () => {
    const workspace = await matrix(one("start"), "close_fails");
    expect([workspace.code, workspace.cells[0]]).toEqual([1, expect.objectContaining({ result: "fail", reason: "workspace_left", cleanup: "workspace_left" })]);
    const host = await matrix(one("start"), "leaves");
    expect([host.code, host.rows.find(row => row.mode === "cleanup")]).toEqual([1, { mode: "cleanup", runtime: "herdr", clean: false, reason: "kept folder" }]);
  });

  it("stops at an interrupt after closing what it opened", async () => {
    const stop = new AbortController();
    const { code, cells, events, summary } = await matrix(["--live"], "silent", { stop, pause: async () => stop.abort() });
    expect([code, cells.length, cells[0]!.reason, summary["skipped"]]).toEqual([1, 1, "interrupted", 47]);
    expect(events.slice(-2)).toEqual([expect.stringMatching(/^close w/), "close host"]);
  });
});

it("ends a host start that is still waiting when the run is interrupted", async () => {
  const stop = new AbortController();
  const { code, cells, summary } = await matrix(one("start"), "", { stop, open: (_runtime, abort) => new Promise((_, reject) => {
    abort.addEventListener("abort", () => reject(new Error(SECRET)));
    stop.abort();
  }) });
  expect([code, cells.length, summary["skipped"]]).toEqual([1, 0, 1]);
});

describe.skipIf(process.platform === "win32")("a herdr-core start command that never ends", () => {
  const stalled = () => {
    const root = folder();
    const pid = join(root, "pid"), bin = join(root, "hc");
    writeFileSync(bin, `#!/bin/sh\necho $$ > '${pid}.new'\nmv '${pid}.new' '${pid}'\nexec sleep 300\n`, { mode: 0o700 });
    const gone = () => { try { process.kill(Number(readFileSync(pid, "utf8")), 0); return false; } catch (error) { return (error as NodeJS.ErrnoException).code === "ESRCH"; } };
    return { root, bin, pid, gone, env: hostEnv("herdr-core", root, 4000) };
  };

  it("is given up at the deadline and gone before the start answers", async () => {
    const { root, bin, env, gone } = stalled();
    await expect(startRuntime("herdr-core", bin, root, env, new AbortController().signal, 2_000)).rejects.toThrow("did not start in 2 s");
    expect(gone()).toBe(true);
  });

  it("is given up at an interrupt and gone before the start answers", async () => {
    const { root, bin, env, pid, gone } = stalled();
    const stop = new AbortController();
    const started = expect(startRuntime("herdr-core", bin, root, env, stop.signal)).rejects.toThrow("interrupted");
    for (const deadline = Date.now() + 4_000; !existsSync(pid) && Date.now() < deadline;) await poll();
    stop.abort();
    await started;
    expect(existsSync(pid)).toBe(true);
    expect(gone()).toBe(true);
  });
});

it("lets an attended person answer before the cell ends", async () => {
  const pause = mock(poll);
  const { cells } = await matrix([...one("start"), "--attended"], "asks", { cellMs: 30, pause });
  expect(pause.mock.calls.length).toBeGreaterThan(1);
  expect(cells[0]).toMatchObject({ reason: "timeout", state: "waiting" });
});

it("gives a disposable host's shells only its own address and sockets, whatever the runner's shell holds", () => {
  const base = { PATH: "/bin", HOME: "/home/me", CODEX_HOME: "/home/me/codex", HERDR_SOCKET: SECRET, HERDR_PANE_ID: SECRET, HC_SOCKET: SECRET, HC_SESSION: SECRET,
    HC_TERMINAL_ID: SECRET, OVIS_URL: SECRET, OVIS_TOKEN: SECRET, OVIS_STATE_DIR: SECRET, OVIS_TERMINAL_COMMAND_DIR: SECRET, ANTHROPIC_API_KEY: SECRET, CLAUDECODE: SECRET, XDG_RUNTIME_DIR: SECRET };
  for (const runtime of ["herdr", "herdr-core"] as const) {
    const env = hostEnv(runtime, "/scratch", 4000, base);
    expect(Object.values(env)).not.toContain(SECRET);
    expect(env).toMatchObject({ HOME: "/home/me", CODEX_HOME: "/home/me/codex", OVIS_URL: "http://127.0.0.1:4000", PATH: "/scratch/bin:/bin" });
    const socket = env[runtime === "herdr" ? "HERDR_SOCKET_PATH" : "HC_SOCKET"];
    expect(socket?.startsWith("/scratch/run/")).toBe(true);
    // on herdr-core the host itself names the command of each terminal: the scratch one, never the person's installed one
    expect(withTerminalCommand({}, env)).toMatchObject({ OVIS_CLI: "/scratch/bin/ovis" });
  }
  expect(SCENARIOS).toHaveLength(6);
  // the opt-ins are the host's: a worker's shell gets them from the host's own hook, never from the runner
  expect(codexOptIns({ ...base, OVIS_CODEX_SHELL: "1" })).toEqual({ OVIS_CODEX_SHELL: "1" });
});

it("takes only an empty folder, apart from the agents' own settings", () => {
  const root = folder();
  expect([folderProblem(undefined), folderProblem(root), folderProblem("work"), folderProblem(join(root, "none"))])
    .toEqual([null, null, "folder_not_absolute", "folder_unreadable"]);
  for (const name of [".claude", ".codex", ".gemini", ".pi"]) mkdirSync(join(root, name));
  expect(folderProblem(root)).toBeNull();
  const refused = (add: (path: string) => void) => { const other = folder(); add(other); return folderProblem(other); };
  expect([refused(path => mkdirSync(join(path, ".git"))), refused(path => writeFileSync(join(path, "notes.txt"), "")), refused(path => writeFileSync(join(path, ".claude"), "")),
    ...(process.platform === "win32" ? [] : [refused(path => symlinkSync(root, join(path, ".codex")))])].every(problem => problem === "folder_not_empty")).toBe(true);
});

it("reads from Codex's and Claude Code's settings whether they never ask", () => {
  const home = folder(), work = folder();
  const write = (path: string, text: string) => { mkdirSync(join(path, ".."), { recursive: true }); writeFileSync(path, text); };
  const both = () => [neverAsks("codex", work, {}, home), neverAsks("claude", work, {}, home)];
  expect(both()).toEqual([false, false]);
  write(join(home, ".codex/config.toml"), 'approval_policy = "never"\n');
  write(join(home, ".claude/settings.json"), '{"permissions":{"defaultMode":"bypassPermissions"}}');
  expect(both()).toEqual([true, true]);
  write(join(home, ".codex/config.toml"), 'approval_policy = "on-request"\nprofile = "p"\n[profiles.p]\napproval_policy = "never"\n');
  expect(both()).toEqual([true, true]);
  // the folder's own settings win
  write(join(work, ".codex/config.toml"), 'approval_policy = "on-request"\n');
  write(join(work, ".claude/settings.json"), '{"permissions":{"defaultMode":"default"}}');
  expect(both()).toEqual([false, false]);
  expect([neverAsks("agy", work, {}, home), neverAsks("pi", work, {}, home)]).toEqual([false, false]);
});

it("calls an agent signed out only on its own clear word", async () => {
  const pi = folder();
  const says = (out: string) => async (argv: string[]) => ({ code: 0, out: argv.includes("--version") ? "1.6.1" : out });
  const out = (agent: TaskAgent, text: string) => signInGap(agent, pi, says(text));
  expect(await Promise.all([out("codex", "Not logged in"), out("claude", '{\n  "loggedIn": false\n}'), out("agy", "Error: not signed in; run 'agy login' to sign in"), out("pi", "")])).toEqual(["not_signed_in", "not_signed_in", "not_signed_in", "not_signed_in"]);
  expect(await Promise.all([out("codex", "Logged in using ChatGPT"), out("claude", '{"loggedIn": true}'), out("agy", "Signed in as a@example.com (Google OAuth)."), out("codex", "")])).toEqual([null, null, null, null]);
  const asked: string[] = [];
  expect(await signInGap("agy", pi, async argv => { asked.push(argv.join(" ")); return { code: 0, out: "1.5.0" }; })).toBe("agent_too_old");
  expect(asked).toEqual(["agy --version"]);
  writeFileSync(join(pi, "auth.json"), "{}");
  expect(await out("pi", "")).toBe("not_signed_in");
  writeFileSync(join(pi, "auth.json"), '{"openai":{}}');
  expect(await out("pi", "")).toBeNull();
});
